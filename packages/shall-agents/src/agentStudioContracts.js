// Agent Studio V8.1 G0 — portable, versioned contracts (design only).
//
// This module is a PURE contract layer: schema constants, validators,
// constructors and small pure transition/digest helpers. It performs no
// filesystem, network, database, provider, scheduler or deployment work, and
// it never reads a clock. Callers supply identity and timestamps explicitly.
//
// It is deliberately NOT wired into app.js, routes, dispatch, the scheduler or
// any Agent Studio UI. G0 contracts are not delivery and do not advance a gate.
//
// Portability rule: a portable definition carries stable references to
// secrets (`secret://...`), configuration (`config://...`) and host bindings
// (`hostconfig://...`). Inline credentials, credential-like key names,
// credential-bearing URLs and machine absolute paths are rejected everywhere
// except the separate, explicitly host-local HostConfig record.

import { createHash } from 'node:crypto';

export const AGENT_STUDIO_CONTRACT_VERSION = 1;

/** Stable machine codes carried by AgentStudioContractError. */
export const ERROR_CODES = Object.freeze({
  INVALID_INPUT: 'INVALID_INPUT',
  INVALID_FORMAT: 'INVALID_FORMAT',
  OUT_OF_RANGE: 'OUT_OF_RANGE',
  UNKNOWN_FIELD: 'UNKNOWN_FIELD',
  MISSING_FIELD: 'MISSING_FIELD',
  UNKNOWN_SCHEMA: 'UNKNOWN_SCHEMA',
  SCHEMA_MISMATCH: 'SCHEMA_MISMATCH',
  SCHEMA_VERSION_UNSUPPORTED: 'SCHEMA_VERSION_UNSUPPORTED',
  DIGEST_MISMATCH: 'DIGEST_MISMATCH',
  SCOPE_MISMATCH: 'SCOPE_MISMATCH',
  IMMUTABLE_REVISION: 'IMMUTABLE_REVISION',
  INLINE_SECRET: 'INLINE_SECRET',
  ABSOLUTE_PATH: 'ABSOLUTE_PATH',
  HOST_SPECIFIC_FIELD: 'HOST_SPECIFIC_FIELD',
  LINK_MISMATCH: 'LINK_MISMATCH',
  EXECUTION_OWNER_CONFLICT: 'EXECUTION_OWNER_CONFLICT',
  DUPLICATE_ID: 'DUPLICATE_ID',
  LIFECYCLE_INCONSISTENT: 'LIFECYCLE_INCONSISTENT',
  POLICY_INCONSISTENT: 'POLICY_INCONSISTENT',
  GRAPH_INVALID: 'GRAPH_INVALID',
  UNBOUNDED_CYCLE: 'UNBOUNDED_CYCLE',
  APPROVER_NOT_ALLOWED: 'APPROVER_NOT_ALLOWED',
  APPROVAL_STATE_INVALID: 'APPROVAL_STATE_INVALID',
  APPROVAL_BINDING_MISMATCH: 'APPROVAL_BINDING_MISMATCH',
});

export class AgentStudioContractError extends Error {
  constructor(code, message, { path = '$', details = {}, retryable = false } = {}) {
    super(message);
    this.name = 'AgentStudioContractError';
    this.code = code;
    this.path = path;
    this.details = details;
    this.retryable = retryable;
  }

  toJSON() {
    return { name: this.name, code: this.code, message: this.message, path: this.path, details: this.details, retryable: this.retryable };
  }
}

export function isAgentStudioContractError(error) {
  return error instanceof AgentStudioContractError;
}

function fail(code, message, path = '$', details = {}) {
  throw new AgentStudioContractError(code, message, { path, details });
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Deterministic JSON with sorted object keys. Undefined object members are omitted. */
export function canonicalJson(value) {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return JSON.stringify(value);
  if (type === 'number') {
    if (!Number.isFinite(value)) fail(ERROR_CODES.INVALID_INPUT, 'canonicalJson accepts finite numbers only');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  fail(ERROR_CODES.INVALID_INPUT, 'value is not JSON-serialisable');
}

/** `sha256:<64 lowercase hex>` — matches the existing executionPolicy digest format. */
export function digestOf(value) {
  return `sha256:${createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex')}`;
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Schema names and stable-id prefixes
// ---------------------------------------------------------------------------

export const AGENT_STUDIO_SCHEMAS = Object.freeze({
  agentDefinition: 'shall.agentStudio.agentDefinition.v1',
  agentVersion: 'shall.agentStudio.agentVersion.v1',
  skill: 'shall.agentStudio.skill.v1',
  toolBinding: 'shall.agentStudio.toolBinding.v1',
  workflow: 'shall.agentStudio.workflow.v1',
  team: 'shall.agentStudio.team.v1',
  knowledgeSource: 'shall.agentStudio.knowledgeSource.v1',
  policyDecision: 'shall.agentStudio.policyDecision.v1',
  runtimeContext: 'shall.agentStudio.runtimeContext.v1',
  run: 'shall.agentStudio.run.v1',
  attempt: 'shall.agentStudio.attempt.v1',
  toolReceipt: 'shall.agentStudio.toolReceipt.v1',
  evaluation: 'shall.agentStudio.evaluation.v1',
  approval: 'shall.agentStudio.approval.v1',
  deploymentManifest: 'shall.agentStudio.deploymentManifest.v1',
  usageEvent: 'shall.agentStudio.usageEvent.v1',
  // Host-local, deliberately NOT part of the portable definition set.
  hostConfig: 'shall.agentStudio.hostConfig.v1',
});

export const ID_PREFIX = Object.freeze({
  agentDefinition: 'agf',
  agentVersion: 'agv',
  skill: 'skl',
  toolBinding: 'tlb',
  workflow: 'wfl',
  team: 'tem',
  knowledgeSource: 'kns',
  policyDecision: 'pdc',
  runtimeContext: 'rtc',
  run: 'run',
  attempt: 'att',
  toolReceipt: 'rcp',
  evaluation: 'evl',
  approval: 'apr',
  deploymentManifest: 'dpm',
  usageEvent: 'usg',
  hostConfig: 'hst',
  operation: 'op',
  correlation: 'cor',
  trace: 'trc',
});

/** The 16 portable Agent Studio entity contracts. */
export const PORTABLE_ENTITY_KINDS = Object.freeze([
  'agentDefinition', 'agentVersion', 'skill', 'toolBinding', 'workflow', 'team',
  'knowledgeSource', 'policyDecision', 'runtimeContext', 'run', 'attempt',
  'toolReceipt', 'evaluation', 'approval', 'deploymentManifest', 'usageEvent',
]);

/** Deterministic replacement for random ids: same prefix + material = same id. */
export function newStableId(prefix, material) {
  const known = new Set(Object.values(ID_PREFIX));
  if (!known.has(prefix)) fail(ERROR_CODES.INVALID_INPUT, `unknown id prefix: ${prefix}`);
  if (material === undefined) fail(ERROR_CODES.INVALID_INPUT, 'newStableId needs material');
  const hex = createHash('sha256').update(canonicalJson(material), 'utf8').digest('hex').slice(0, 24);
  return `${prefix}_${hex}`;
}

// ---------------------------------------------------------------------------
// Primitive validators (all throw AgentStudioContractError)
// ---------------------------------------------------------------------------

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SHA256_RE = /^sha256:[0-9a-f]{64}$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const PLAIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
const CAPABILITY_RE = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;
const LOCALE_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const SECRET_REF_RE = /^secret:\/\/[a-z][a-z0-9-]{0,31}\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CONFIG_REF_RE = /^config:\/\/[a-z][a-z0-9-]{0,31}\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const HOST_CONFIG_REF_RE = /^hostconfig:\/\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::\d{1,5})?$/;
const URL_PATH_RE = /^\/[A-Za-z0-9._~%!$&'()*+,;=:@/-]{0,255}$/;

function isSemver(value) { return typeof value === 'string' && SEMVER_RE.test(value); }
function isSha256Digest(value) { return typeof value === 'string' && SHA256_RE.test(value); }
function isPlainId(value) { return typeof value === 'string' && PLAIN_ID_RE.test(value); }
function isSecretRef(value) { return typeof value === 'string' && SECRET_REF_RE.test(value) && !value.includes('..'); }
function isConfigRef(value) { return typeof value === 'string' && CONFIG_REF_RE.test(value) && !value.includes('..'); }

export { isSemver, isSha256Digest, isPlainId, isSecretRef, isConfigRef };

function asString(value, path, { min = 1, max = 4000, pattern = null, label = 'value', name = null } = {}) {
  if (typeof value !== 'string') fail(ERROR_CODES.INVALID_INPUT, `${label} must be a string`, path);
  const length = value.length;
  if (length < min || length > max) fail(ERROR_CODES.OUT_OF_RANGE, `${label} length must be ${min}..${max}`, path);
  if (pattern && !pattern.test(value)) fail(ERROR_CODES.INVALID_FORMAT, `${label} has an invalid format`, path, name ? { name } : {});
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value)) fail(ERROR_CODES.INVALID_FORMAT, `${label} contains control characters`, path);
  return value;
}

const text = (label, { min = 0, max = 4000 } = {}) => (value, path) => asString(value, path, { min, max, label });

const nonEmpty = (label, { max = 4000 } = {}) => (value, path) => asString(value, path, { min: 1, max, label });

const plainId = (label = 'id') => (value, path) => {
  if (typeof value !== 'string' || !PLAIN_ID_RE.test(value)) fail(ERROR_CODES.INVALID_FORMAT, `${label} must be a stable id`, path);
  return value;
};

const idOf = (prefix) => {
  const re = new RegExp(`^${prefix}_[A-Za-z0-9][A-Za-z0-9._:-]{0,55}$`);
  return (value, path) => {
    if (typeof value !== 'string' || !re.test(value)) fail(ERROR_CODES.INVALID_FORMAT, `expected a ${prefix}_ stable id`, path);
    return value;
  };
};

const semver = (value, path) => {
  if (typeof value !== 'string' || !SEMVER_RE.test(value)) fail(ERROR_CODES.INVALID_FORMAT, 'expected a semver string major.minor.patch', path);
  return value;
};

const sha256 = (value, path) => {
  if (typeof value !== 'string' || !SHA256_RE.test(value)) fail(ERROR_CODES.INVALID_FORMAT, 'expected sha256:<64 lowercase hex>', path);
  return value;
};

const isoTime = (value, path) => {
  if (typeof value !== 'string' || !ISO_UTC_RE.test(value)) fail(ERROR_CODES.INVALID_FORMAT, 'expected an ISO-8601 UTC timestamp with milliseconds (YYYY-MM-DDTHH:mm:ss.sssZ)', path);
  // Reject impossible calendar values deterministically (e.g. 2026-13-40).
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const hour = Number(value.slice(11, 13));
  const minute = Number(value.slice(14, 16));
  const second = Number(value.slice(17, 19));
  if (year < 1970 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    fail(ERROR_CODES.INVALID_FORMAT, 'invalid UTC timestamp value', path);
  }
  return value;
};

const boolean = (value, path) => {
  if (typeof value !== 'boolean') fail(ERROR_CODES.INVALID_INPUT, 'expected a boolean', path);
  return value;
};

const finiteNumber = (value, path) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(ERROR_CODES.INVALID_INPUT, 'expected a finite number', path);
  return value;
};

const integer = ({ min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER, label = 'value' } = {}) => (value, path) => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) fail(ERROR_CODES.INVALID_INPUT, `${label} must be a safe integer`, path);
  if (value < min || value > max) fail(ERROR_CODES.OUT_OF_RANGE, `${label} must be ${min}..${max}`, path);
  return value;
};

const oneOf = (values, label = 'value') => (value, path) => {
  if (!values.includes(value)) fail(ERROR_CODES.INVALID_FORMAT, `${label} must be one of: ${values.join(', ')}`, path, { allowed: values });
  return value;
};

const literal = (expected) => (value, path) => {
  if (value !== expected) fail(ERROR_CODES.SCHEMA_MISMATCH, `expected literal ${JSON.stringify(expected)}`, path);
  return value;
};

const nullable = (validator) => (value, path) => {
  if (value === null) return null;
  return validator(value, path);
};

const opt = (validator) => {
  const wrapped = (value, path) => validator(value, path);
  wrapped.optional = true;
  return wrapped;
};

function arrayOf(validator, { min = 0, max = 100 } = {}) {
  return (value, path) => {
    if (!Array.isArray(value)) fail(ERROR_CODES.INVALID_INPUT, 'expected an array', path);
    if (value.length < min || value.length > max) fail(ERROR_CODES.OUT_OF_RANGE, `array length must be ${min}..${max}`, path);
    value.forEach((item, index) => validator(item, `${path}[${index}]`));
    return value;
  };
}

function objectOf(shape) {
  const keys = Object.keys(shape);
  return (value, path = '$') => {
    if (!isRecord(value)) fail(ERROR_CODES.INVALID_INPUT, 'expected an object', path);
    for (const key of Object.keys(value)) {
      if (!(key in shape)) fail(ERROR_CODES.UNKNOWN_FIELD, `unknown field "${key}"`, `${path}.${key}`, { field: key });
    }
    for (const key of keys) {
      const validator = shape[key];
      if (!(key in value) || value[key] === undefined) {
        if (!validator.optional) fail(ERROR_CODES.MISSING_FIELD, `missing required field "${key}"`, `${path}.${key}`, { field: key });
        continue;
      }
      validator(value[key], `${path}.${key}`);
    }
    return value;
  };
}

function uniqueArray(values, path, label) {
  const seen = new Set();
  values.forEach((value, index) => {
    if (seen.has(value)) fail(ERROR_CODES.DUPLICATE_ID, `${label} contains a duplicate value`, `${path}[${index}]`, { value });
    seen.add(value);
  });
}

function assertTimeNotBefore(later, earlier, path, label) {
  if (later < earlier) fail(ERROR_CODES.OUT_OF_RANGE, `${label} must not be earlier than the preceding timestamp`, path);
}

// ---------------------------------------------------------------------------
// Portable-content scanning
// ---------------------------------------------------------------------------

const SECRET_KEY_RE = /^(?:password|passwd|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key|authorization|credentials?)$/i;
const HOST_ONLY_KEYS = new Set([
  'executablePath', 'binaryPath', 'hostPath', 'machinePath', 'localPath', 'workingDirectory',
  'credentialPath', 'engineBinary', 'hostSettings', 'credentialFile', 'secretFile',
]);

const SECRET_VALUE_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bsk-(?:live-|test-|proj-)?[A-Za-z0-9_-]{16,}/,
  /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{20,}/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i,
  /\b(?:password|passwd|api[_-]?key|secret|token)\s*[:=](?!\/\/)\s*\S{4,}/i,
  /^[a-z][a-z0-9+.-]*:\/\/[^/\s@]+:[^/\s@]+@/i,
];

const MACHINE_PATH_RE = /(?:^|[\s"'`=(\[{,;])(?:~[\\/]|\/(?:Users|home|private|var|etc|tmp|opt|mnt|Volumes|Applications|Library|System|bin|sbin|usr|dev|proc)(?:[\\/]|$|[\s"'`)\]}>,;])|[A-Za-z]:[\\/]|\\\\)/;

/** All portable-content violations in a value: inline secrets, host-only keys, machine paths. */
export function findPortableViolations(value, path = '$', out = []) {
  if (typeof value === 'string') {
    if (SECRET_VALUE_PATTERNS.some((re) => re.test(value))) {
      out.push({ code: ERROR_CODES.INLINE_SECRET, path, message: 'inline secret or credential material is not allowed in a portable document' });
    }
    if (/^file:\/\//i.test(value) || MACHINE_PATH_RE.test(value)) {
      out.push({ code: ERROR_CODES.ABSOLUTE_PATH, path, message: 'machine absolute paths are not allowed in a portable document' });
    }
    return out;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => findPortableViolations(item, `${path}[${index}]`, out));
    return out;
  }
  if (isRecord(value)) {
    for (const key of Object.keys(value)) {
      const keyPath = `${path}.${key}`;
      if (SECRET_KEY_RE.test(key)) out.push({ code: ERROR_CODES.INLINE_SECRET, path: keyPath, message: 'inline secret fields are not allowed; use a secret reference' });
      if (HOST_ONLY_KEYS.has(key)) out.push({ code: ERROR_CODES.HOST_SPECIFIC_FIELD, path: keyPath, message: 'host-specific settings belong in a separate HostConfig' });
      findPortableViolations(value[key], keyPath, out);
    }
  }
  return out;
}

/** Throws the first portable-content violation. */
export function assertPortable(value, path = '$') {
  const violations = findPortableViolations(value, path);
  if (violations.length > 0) {
    const first = violations[0];
    fail(first.code, first.message, first.path, { violations: violations.length });
  }
  return value;
}

/** Secret scan without the path rule — used for host-local settings values. */
function assertNoInlineSecret(value, path = '$') {
  if (typeof value === 'string') {
    if (SECRET_VALUE_PATTERNS.some((re) => re.test(value))) fail(ERROR_CODES.INLINE_SECRET, 'inline secret material is not allowed; use a secret reference', path);
    return value;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoInlineSecret(item, `${path}[${index}]`));
    return value;
  }
  if (isRecord(value)) {
    for (const key of Object.keys(value)) {
      if (SECRET_KEY_RE.test(key)) fail(ERROR_CODES.INLINE_SECRET, 'inline secret fields are not allowed; use a secret reference', `${path}.${key}`);
      assertNoInlineSecret(value[key], `${path}.${key}`);
    }
  }
  return value;
}

// ---------------------------------------------------------------------------
// Shared fragments
// ---------------------------------------------------------------------------

const scopeValidator = objectOf({
  tenantId: plainId('tenantId'),
  workspaceId: plainId('workspaceId'),
});

export function isSameScope(a, b) {
  return isRecord(a) && isRecord(b) && a.tenantId === b.tenantId && a.workspaceId === b.workspaceId;
}

/** Tenant + workspace must match exactly; cross-tenant and cross-workspace reads fail closed. */
export function assertScopeMatches(document, expectedScope, { path = '$.scope' } = {}) {
  scopeValidator(expectedScope, path);
  if (!isRecord(document) || !isRecord(document.scope)) fail(ERROR_CODES.SCOPE_MISMATCH, 'document has no scope', path);
  if (document.scope.tenantId !== expectedScope.tenantId || document.scope.workspaceId !== expectedScope.workspaceId) {
    fail(ERROR_CODES.SCOPE_MISMATCH, 'tenant/workspace scope does not match', path, {
      expected: { tenantId: expectedScope.tenantId, workspaceId: expectedScope.workspaceId },
      actual: { tenantId: document.scope.tenantId, workspaceId: document.scope.workspaceId },
    });
  }
  return document;
}

export const LIFECYCLE_AXIS_VALUES = Object.freeze({
  implementation: Object.freeze(['stub', 'implemented']),
  configuration: Object.freeze(['unconfigured', 'configured', 'incomplete']),
  activation: Object.freeze(['inactive', 'active', 'suspended']),
  verification: Object.freeze(['unverified', 'verified', 'failed']),
  release: Object.freeze(['unreleased', 'testing', 'staging', 'canary', 'production', 'rolled_back', 'deprecated']),
});

const lifecycleValidator = objectOf({
  implementation: oneOf(LIFECYCLE_AXIS_VALUES.implementation, 'implementation'),
  configuration: oneOf(LIFECYCLE_AXIS_VALUES.configuration, 'configuration'),
  activation: oneOf(LIFECYCLE_AXIS_VALUES.activation, 'activation'),
  verification: oneOf(LIFECYCLE_AXIS_VALUES.verification, 'verification'),
  release: oneOf(LIFECYCLE_AXIS_VALUES.release, 'release'),
});

/**
 * Five independent axes. Implementation (code exists), configuration (host
 * config exists), activation (running), verification (evidence exists) and
 * release (promoted) MUST NOT be collapsed into one "done" flag.
 */
export function createLifecycleState(input = {}) {
  const state = {
    implementation: input.implementation ?? 'stub',
    configuration: input.configuration ?? 'unconfigured',
    activation: input.activation ?? 'inactive',
    verification: input.verification ?? 'unverified',
    release: input.release ?? 'unreleased',
  };
  validateLifecycleState(state);
  return deepFreeze(state);
}

export function validateLifecycleState(value, path = '$') {
  lifecycleValidator(value, path);
  return value;
}

/** Positive implementation-axis readiness, deliberately NOT a release claim. */
export function releaseReadiness(lifecycle, path = '$') {
  validateLifecycleState(lifecycle, path);
  const blockers = [];
  if (lifecycle.implementation !== 'implemented') blockers.push(`implementation:${lifecycle.implementation}`);
  if (lifecycle.configuration !== 'configured') blockers.push(`configuration:${lifecycle.configuration}`);
  if (lifecycle.activation !== 'active') blockers.push(`activation:${lifecycle.activation}`);
  if (lifecycle.verification !== 'verified') blockers.push(`verification:${lifecycle.verification}`);
  return { ready: blockers.length === 0, blockers, release: lifecycle.release };
}

const evidenceRefValidator = objectOf({
  kind: oneOf(['artifact', 'log', 'receipt', 'test', 'manifest', 'event', 'link'], 'evidence kind'),
  ref: (value, path) => asString(value, path, { min: 1, max: 512, label: 'evidence ref', pattern: /^(?:[a-z][a-z0-9+.-]*:[^\s]{1,500}|[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/ }),
  digest: opt(nullable(sha256)),
});

const secretRefValidator = (value, path) => {
  if (!isSecretRef(value)) fail(ERROR_CODES.INVALID_FORMAT, 'expected a secret://<vault>/<name> reference', path);
  return value;
};
const configRefValidator = (value, path) => {
  if (!isConfigRef(value)) fail(ERROR_CODES.INVALID_FORMAT, 'expected a config://<scope>/<name> reference', path);
  return value;
};
const hostConfigRefValidator = (value, path) => {
  if (typeof value !== 'string' || !HOST_CONFIG_REF_RE.test(value)) fail(ERROR_CODES.INVALID_FORMAT, 'expected a hostconfig://<id> reference', path);
  return value;
};

const capabilityValidator = (value, path) => {
  if (typeof value !== 'string' || !CAPABILITY_RE.test(value)) fail(ERROR_CODES.INVALID_FORMAT, 'expected a dotted capability like crm.read', path);
  return value;
};
const capabilitiesValidator = arrayOf(capabilityValidator, { max: 64 });

const currencyValidator = oneOf(['USD', 'EUR', 'EGP', 'SAR', 'AED'], 'currency');

const moneyValidator = objectOf({
  currency: currencyValidator,
  amountMinor: integer({ min: 0, label: 'amountMinor' }),
});

const costValidator = objectOf({
  currency: currencyValidator,
  amountMinor: nullable(integer({ min: 0, label: 'amountMinor' })),
  basis: oneOf(['measured', 'estimated', 'included', 'unknown'], 'cost basis'),
});

function validateCost(cost, path = '$') {
  costValidator(cost, path);
  if (cost.basis === 'unknown' && cost.amountMinor !== null) {
    fail(ERROR_CODES.POLICY_INCONSISTENT, 'unknown cost basis must carry a null amount, never an invented value', `${path}.amountMinor`);
  }
  if (cost.basis !== 'unknown' && cost.amountMinor === null) {
    fail(ERROR_CODES.POLICY_INCONSISTENT, `${cost.basis} cost requires an amountMinor`, `${path}.amountMinor`);
  }
  return cost;
}

const jsonValueValidator = (value, path) => {
  let serialised;
  try {
    serialised = canonicalJson(value);
  } catch {
    fail(ERROR_CODES.INVALID_INPUT, 'value must be JSON-serialisable', path);
  }
  if (serialised.length > 65536) fail(ERROR_CODES.OUT_OF_RANGE, 'JSON value exceeds 65536 bytes when canonicalised', path);
  return value;
};

const jsonSchemaValidator = (value, path) => {
  if (!isRecord(value)) fail(ERROR_CODES.INVALID_INPUT, 'expected a JSON Schema object', path);
  if (!['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'].includes(value.type)) {
    fail(ERROR_CODES.INVALID_FORMAT, 'JSON Schema requires a supported top-level type', `${path}.type`);
  }
  jsonValueValidator(value, path);
  return value;
};

const modelRefValidator = (value, path) => asString(value, path, { min: 1, max: 160, label: 'model routing reference', pattern: /^[a-z0-9][a-z0-9._:-]{0,63}$/ });

const executionOwnerValidator = objectOf({
  kind: oneOf(['shall', 'standalone-host'], 'execution owner kind'),
  ownerId: plainId('ownerId'),
  ownerEpoch: integer({ min: 1, label: 'ownerEpoch' }),
});

const environmentValidator = oneOf(['design', 'test', 'production'], 'environment');

const sideEffectsValues = ['none', 'read', 'write', 'network', 'messaging', 'financial', 'irreversible'];
const sideEffectsValidator = arrayOf(oneOf(sideEffectsValues, 'side effect'), { min: 1, max: 10 });

function validateSideEffects(effects, path) {
  if (effects.includes('none') && effects.length > 1) {
    fail(ERROR_CODES.POLICY_INCONSISTENT, 'sideEffects "none" must be the only declared effect', path);
  }
}

// ---------------------------------------------------------------------------
// 1. AgentDefinition
// ---------------------------------------------------------------------------

const agentDefinitionValidator = objectOf({
  schema: literal(AGENT_STUDIO_SCHEMAS.agentDefinition),
  schemaVersion: literal(1),
  agentDefinitionId: idOf(ID_PREFIX.agentDefinition),
  scope: scopeValidator,
  profile: oneOf(['personal', 'development', 'production'], 'profile'),
  name: nonEmpty('name', { max: 160 }),
  description: text('description', { max: 4000 }),
  purpose: text('purpose', { max: 4000 }),
  persona: text('persona', { max: 4000 }),
  instructions: text('instructions', { max: 20000 }),
  supportedLanguages: arrayOf((value, path) => {
    if (typeof value !== 'string' || !LOCALE_RE.test(value)) fail(ERROR_CODES.INVALID_FORMAT, 'expected a BCP-47-like locale tag', path);
    return value;
  }, { min: 1, max: 20 }),
  inputSchema: jsonSchemaValidator,
  outputSchema: jsonSchemaValidator,
  modelRouting: objectOf({
    primary: modelRefValidator,
    fallback: nullable(modelRefValidator),
    reviewer: nullable(modelRefValidator),
  }),
  skillRefs: arrayOf(idOf(ID_PREFIX.skill), { max: 50 }),
  toolRefs: arrayOf(idOf(ID_PREFIX.toolBinding), { max: 50 }),
  knowledgeSourceIds: arrayOf(idOf(ID_PREFIX.knowledgeSource), { max: 50 }),
  memory: objectOf({
    mode: oneOf(['none', 'session', 'workspace'], 'memory mode'),
    retentionDays: integer({ min: 0, max: 3650, label: 'retentionDays' }),
  }),
  permissions: objectOf({
    capabilities: capabilitiesValidator,
    approvalRequiredFor: capabilitiesValidator,
  }),
  risk: oneOf(['low', 'medium', 'high', 'critical'], 'risk'),
  budget: objectOf({
    currency: currencyValidator,
    amountMinor: integer({ min: 0, label: 'amountMinor' }),
    period: oneOf(['run', 'day', 'month'], 'budget period'),
  }),
  schedule: objectOf({
    mode: oneOf(['manual', 'scheduled'], 'schedule mode'),
    scheduleRef: nullable(plainId('scheduleRef')),
  }),
  channels: arrayOf(oneOf(['chat', 'api', 'webhook', 'email', 'voice', 'sms'], 'channel'), { min: 1, max: 20 }),
  evaluationSuiteRefs: arrayOf(plainId('evaluationSuiteRef'), { max: 50 }),
  lifecycle: lifecycleValidator,
  owner: plainId('owner'),
  tags: arrayOf((value, path) => asString(value, path, { min: 1, max: 40, label: 'tag', pattern: /^[a-z0-9][a-z0-9._-]{0,39}$/ }), { max: 30 }),
  draftRevision: integer({ min: 1, label: 'draftRevision' }),
});

export function validateAgentDefinition(value, path = '$') {
  agentDefinitionValidator(value, path);
  if (value.memory.mode === 'none' && value.memory.retentionDays !== 0) {
    fail(ERROR_CODES.POLICY_INCONSISTENT, 'memory mode "none" must retain for 0 days', `${path}.memory.retentionDays`);
  }
  if (value.memory.mode !== 'none' && value.memory.retentionDays < 1) {
    fail(ERROR_CODES.POLICY_INCONSISTENT, 'enabled memory needs a retention period of at least 1 day', `${path}.memory.retentionDays`);
  }
  if (value.schedule.mode === 'manual' && value.schedule.scheduleRef !== null) {
    fail(ERROR_CODES.POLICY_INCONSISTENT, 'manual schedule must not carry a scheduleRef', `${path}.schedule.scheduleRef`);
  }
  if (value.schedule.mode === 'scheduled' && value.schedule.scheduleRef === null) {
    fail(ERROR_CODES.POLICY_INCONSISTENT, 'scheduled mode requires a scheduleRef', `${path}.schedule.scheduleRef`);
  }
  uniqueArray(value.skillRefs, `${path}.skillRefs`, 'skillRefs');
  uniqueArray(value.toolRefs, `${path}.toolRefs`, 'toolRefs');
  uniqueArray(value.knowledgeSourceIds, `${path}.knowledgeSourceIds`, 'knowledgeSourceIds');
  uniqueArray(value.channels, `${path}.channels`, 'channels');
  assertPortable(value, path);
  return value;
}

/** Canonical editable Agent Studio draft. Never executes or publishes anything. */
export function createAgentDefinition(input = {}) {
  if (!isRecord(input)) fail(ERROR_CODES.INVALID_INPUT, 'createAgentDefinition expects an object');
  const document = {
    schema: AGENT_STUDIO_SCHEMAS.agentDefinition,
    schemaVersion: 1,
    agentDefinitionId: input.agentDefinitionId,
    scope: input.scope,
    profile: input.profile ?? 'personal',
    name: input.name,
    description: input.description ?? '',
    purpose: input.purpose ?? '',
    persona: input.persona ?? '',
    instructions: input.instructions ?? '',
    supportedLanguages: input.supportedLanguages ?? ['en'],
    inputSchema: input.inputSchema ?? { type: 'object' },
    outputSchema: input.outputSchema ?? { type: 'object' },
    modelRouting: input.modelRouting ?? { primary: 'balanced', fallback: null, reviewer: null },
    skillRefs: input.skillRefs ?? [],
    toolRefs: input.toolRefs ?? [],
    knowledgeSourceIds: input.knowledgeSourceIds ?? [],
    memory: input.memory ?? { mode: 'none', retentionDays: 0 },
    permissions: input.permissions ?? { capabilities: [], approvalRequiredFor: [] },
    risk: input.risk ?? 'low',
    budget: input.budget ?? { currency: 'USD', amountMinor: 0, period: 'run' },
    schedule: input.schedule ?? { mode: 'manual', scheduleRef: null },
    channels: input.channels ?? ['chat'],
    evaluationSuiteRefs: input.evaluationSuiteRefs ?? [],
    lifecycle: input.lifecycle ?? createLifecycleState(),
    owner: input.owner,
    tags: input.tags ?? [],
    draftRevision: input.draftRevision ?? 1,
  };
  validateAgentDefinition(document);
  return deepFreeze(document);
}

// ---------------------------------------------------------------------------
// 2. AgentVersion — an immutable, content-addressed published snapshot
// ---------------------------------------------------------------------------

const agentVersionValidator = objectOf({
  schema: literal(AGENT_STUDIO_SCHEMAS.agentVersion),
  schemaVersion: literal(1),
  agentVersionId: idOf(ID_PREFIX.agentVersion),
  agentDefinitionId: idOf(ID_PREFIX.agentDefinition),
  scope: scopeValidator,
  version: semver,
  definition: validateAgentDefinition,
  contentDigest: sha256,
  publishedAt: isoTime,
  publishedBy: plainId('publishedBy'),
  changeSummary: text('changeSummary', { max: 2000 }),
  previousVersionId: nullable(idOf(ID_PREFIX.agentVersion)),
  provenance: objectOf({
    kind: oneOf(['authoring', 'import', 'template', 'rollback'], 'provenance kind'),
    reference: nullable((value, path) => asString(value, path, { min: 1, max: 300, label: 'provenance reference' })),
  }),
});

function agentVersionDigestInput(value) {
  const withoutDigest = { ...value };
  delete withoutDigest.contentDigest;
  return withoutDigest;
}

export function validateAgentVersion(value, path = '$') {
  agentVersionValidator(value, path);
  if (value.definition.agentDefinitionId !== value.agentDefinitionId) {
    fail(ERROR_CODES.LINK_MISMATCH, 'AgentVersion.agentDefinitionId must match its definition snapshot', `${path}.agentDefinitionId`);
  }
  if (!isSameScope(value.definition.scope, value.scope)) {
    fail(ERROR_CODES.SCOPE_MISMATCH, 'AgentVersion scope must match its definition snapshot scope', `${path}.scope`);
  }
  if (digestOf(agentVersionDigestInput(value)) !== value.contentDigest) {
    fail(ERROR_CODES.DIGEST_MISMATCH, 'AgentVersion contentDigest does not match its content', `${path}.contentDigest`);
  }
  if (value.previousVersionId === value.agentVersionId) {
    fail(ERROR_CODES.LINK_MISMATCH, 'an AgentVersion cannot be its own previous version', `${path}.previousVersionId`);
  }
  assertPortable(value, path);
  return value;
}

/**
 * Publish an immutable AgentVersion snapshot. Publication in this local
 * registry is NOT an external release: no DeploymentManifest state changes.
 */
export function createAgentVersion(input = {}) {
  if (!isRecord(input)) fail(ERROR_CODES.INVALID_INPUT, 'createAgentVersion expects an object');
  const base = {
    schema: AGENT_STUDIO_SCHEMAS.agentVersion,
    schemaVersion: 1,
    agentVersionId: input.agentVersionId,
    agentDefinitionId: input.agentDefinitionId,
    scope: input.scope,
    version: input.version,
    definition: input.definition,
    publishedAt: input.publishedAt,
    publishedBy: input.publishedBy,
    changeSummary: input.changeSummary ?? '',
    previousVersionId: input.previousVersionId ?? null,
    provenance: input.provenance ?? { kind: 'authoring', reference: null },
  };
  if (!isRecord(base.definition)) fail(ERROR_CODES.INVALID_INPUT, 'createAgentVersion needs a validated definition snapshot');
  if (base.agentDefinitionId === undefined) base.agentDefinitionId = base.definition.agentDefinitionId;
  if (base.scope === undefined) base.scope = base.definition.scope;
  const document = { ...base, contentDigest: digestOf(base) };
  validateAgentVersion(document);
  return deepFreeze(document);
}

/**
 * A published (agentDefinitionId, version) pair and an agentVersionId are
 * immutable: the same identity may never be re-published with different
 * content. Returns true for an identical re-validation.
 */
export function assertPublishedRevisionCompatible(existing, candidate) {
  validateAgentVersion(existing);
  validateAgentVersion(candidate);
  if (existing.agentVersionId === candidate.agentVersionId && existing.contentDigest !== candidate.contentDigest) {
    fail(ERROR_CODES.IMMUTABLE_REVISION, 'published agentVersionId cannot be mutated', '$.agentVersionId');
  }
  if (existing.agentDefinitionId === candidate.agentDefinitionId && existing.version === candidate.version && existing.contentDigest !== candidate.contentDigest) {
    fail(ERROR_CODES.IMMUTABLE_REVISION, 'published AgentDefinition version cannot be republished with different content', '$.version');
  }
  return existing.agentVersionId === candidate.agentVersionId && existing.contentDigest === candidate.contentDigest;
}

// ---------------------------------------------------------------------------
// Version compatibility and migration
// ---------------------------------------------------------------------------

/** Pure compatibility decision for a document version against a supported version. */
export function checkSchemaCompatibility(schemaVersion, { currentVersion = 1, migrationAvailable = false } = {}) {
  if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 0) {
    return { compatible: false, action: 'reject', code: ERROR_CODES.SCHEMA_VERSION_UNSUPPORTED };
  }
  if (schemaVersion === currentVersion) return { compatible: true, action: 'accept', code: null };
  if (schemaVersion > currentVersion) return { compatible: false, action: 'reject', code: ERROR_CODES.SCHEMA_VERSION_UNSUPPORTED };
  if (migrationAvailable) return { compatible: true, action: 'migrate', code: null };
  return { compatible: false, action: 'reject', code: ERROR_CODES.SCHEMA_VERSION_UNSUPPORTED };
}

/**
 * Apply caller-supplied migration steps `{ schema, fromVersion, toVersion,
 * migrate }` and return a validated document. Migrations are never implicit
 * and never mutate their input. A missing step fails closed.
 */
export function migrateDocument(document, { migrations = [], currentVersion = 1 } = {}) {
  if (!isRecord(document) || typeof document.schema !== 'string') fail(ERROR_CODES.INVALID_INPUT, 'migrateDocument needs a document with a schema');
  let current = document;
  const applied = [];
  let guard = 0;
  while (current.schemaVersion < currentVersion) {
    if (guard > 100) fail(ERROR_CODES.SCHEMA_VERSION_UNSUPPORTED, 'migration chain is too long');
    const step = migrations.find((candidate) => candidate.schema === current.schema && candidate.fromVersion === current.schemaVersion);
    if (!step) {
      fail(ERROR_CODES.SCHEMA_VERSION_UNSUPPORTED, `no migration registered for ${current.schema} v${current.schemaVersion}`, '$.schemaVersion');
    }
    const next = step.migrate(current);
    if (!isRecord(next)) fail(ERROR_CODES.INVALID_INPUT, 'migration step must return a document');
    if (next.schema !== current.schema || next.schemaVersion !== step.toVersion) {
      fail(ERROR_CODES.SCHEMA_VERSION_UNSUPPORTED, 'migration step must return its declared schema version', '$.schemaVersion');
    }
    applied.push({ schema: current.schema, fromVersion: current.schemaVersion, toVersion: step.toVersion });
    current = next;
    guard += 1;
  }
  validateDocument(current, { expectedVersion: currentVersion });
  return { document: current, applied, migrated: applied.length > 0 };
}

/** Active schemas and their current versions. */
export const SCHEMA_VERSIONS = Object.freeze(Object.fromEntries(Object.values(AGENT_STUDIO_SCHEMAS).map((schema) => [schema, 1])));

// ---------------------------------------------------------------------------
// 3. Skill
// ---------------------------------------------------------------------------

const skillValidator = objectOf({
  schema: literal(AGENT_STUDIO_SCHEMAS.skill),
  schemaVersion: literal(1),
  skillId: idOf(ID_PREFIX.skill),
  scope: scopeValidator,
  name: nonEmpty('name', { max: 160 }),
  description: text('description', { max: 4000 }),
  version: semver,
  lifecycle: lifecycleValidator,
  inputSchema: jsonSchemaValidator,
  outputSchema: jsonSchemaValidator,
  sideEffects: sideEffectsValidator,
  requiredPermissions: capabilitiesValidator,
  testVectors: arrayOf(objectOf({
    name: nonEmpty('test vector name', { max: 160 }),
    input: jsonValueValidator,
    expected: jsonValueValidator,
  }), { min: 1, max: 50 }),
  costModel: objectOf({
    basis: oneOf(['free', 'included', 'metered'], 'cost model basis'),
    currency: currencyValidator,
    estimatedMinor: integer({ min: 0, label: 'estimatedMinor' }),
  }),
  compatibility: objectOf({
    minimumRuntime: semver,
    maximumRuntime: nullable(semver),
  }),
  provenance: objectOf({
    origin: oneOf(['local', 'import', 'template', 'marketplace'], 'provenance origin'),
    reference: nullable((value, path) => asString(value, path, { min: 1, max: 300, label: 'provenance reference' })),
  }),
  dependencyRefs: arrayOf(objectOf({
    skillId: idOf(ID_PREFIX.skill),
    version: semver,
  }), { max: 30 }),
  deprecation: objectOf({
    deprecated: boolean,
    message: nullable(text('deprecation message', { max: 1000 })),
    replacementSkillId: nullable(idOf(ID_PREFIX.skill)),
  }),
  rollbackVersion: nullable(semver),
});

export function validateSkill(value, path = '$') {
  skillValidator(value, path);
  validateSideEffects(value.sideEffects, `${path}.sideEffects`);
  const { minimumRuntime, maximumRuntime } = value.compatibility;
  if (maximumRuntime !== null && compareSemver(maximumRuntime, minimumRuntime) < 0) {
    fail(ERROR_CODES.OUT_OF_RANGE, 'compatibility.maximumRuntime must be >= minimumRuntime', `${path}.compatibility`);
  }
  if (value.deprecation.deprecated && (value.deprecation.message === null || value.deprecation.message.length === 0)) {
    fail(ERROR_CODES.POLICY_INCONSISTENT, 'a deprecated skill needs a deprecation message', `${path}.deprecation.message`);
  }
  if (value.deprecation.replacementSkillId === value.skillId) {
    fail(ERROR_CODES.POLICY_INCONSISTENT, 'a skill cannot replace itself', `${path}.deprecation.replacementSkillId`);
  }
  for (const [index, dependency] of value.dependencyRefs.entries()) {
    if (dependency.skillId === value.skillId) fail(ERROR_CODES.POLICY_INCONSISTENT, 'a skill cannot depend on itself', `${path}.dependencyRefs[${index}].skillId`);
  }
  uniqueArray(value.requiredPermissions, `${path}.requiredPermissions`, 'requiredPermissions');
  assertPortable(value, path);
  return value;
}

export function createSkill(input = {}) {
  if (!isRecord(input)) fail(ERROR_CODES.INVALID_INPUT, 'createSkill expects an object');
  const document = {
    schema: AGENT_STUDIO_SCHEMAS.skill,
    schemaVersion: 1,
    skillId: input.skillId,
    scope: input.scope,
    name: input.name,
    description: input.description ?? '',
    version: input.version,
    lifecycle: input.lifecycle ?? createLifecycleState(),
    inputSchema: input.inputSchema ?? { type: 'object' },
    outputSchema: input.outputSchema ?? { type: 'object' },
    sideEffects: input.sideEffects ?? ['none'],
    requiredPermissions: input.requiredPermissions ?? [],
    testVectors: input.testVectors,
    costModel: input.costModel ?? { basis: 'free', currency: 'USD', estimatedMinor: 0 },
    compatibility: input.compatibility ?? { minimumRuntime: '1.0.0', maximumRuntime: null },
    provenance: input.provenance ?? { origin: 'local', reference: null },
    dependencyRefs: input.dependencyRefs ?? [],
    deprecation: input.deprecation ?? { deprecated: false, message: null, replacementSkillId: null },
    rollbackVersion: input.rollbackVersion ?? null,
  };
  validateSkill(document);
  return deepFreeze(document);
}

export function compareSemver(a, b) {
  const left = typeof a === 'string' ? a.match(SEMVER_RE) : null;
  const right = typeof b === 'string' ? b.match(SEMVER_RE) : null;
  if (!left) fail(ERROR_CODES.INVALID_FORMAT, 'invalid semver for comparison', '$', { value: a });
  if (!right) fail(ERROR_CODES.INVALID_FORMAT, 'invalid semver for comparison', '$', { value: b });
  for (let index = 1; index <= 3; index += 1) {
    const difference = Number(left[index]) - Number(right[index]);
    if (difference !== 0) return difference < 0 ? -1 : 1;
  }
  return 0;
}

/** Pinned skill compatibility against an explicit runtime version (no "latest"). */
export function isSkillCompatible(skill, runtimeVersion) {
  validateSkill(skill);
  semver(runtimeVersion, '$.runtimeVersion');
  const minimumOk = compareSemver(runtimeVersion, skill.compatibility.minimumRuntime) >= 0;
  const maximumOk = skill.compatibility.maximumRuntime === null || compareSemver(runtimeVersion, skill.compatibility.maximumRuntime) <= 0;
  return minimumOk && maximumOk;
}

// ---------------------------------------------------------------------------
// 4. ToolBinding
// ---------------------------------------------------------------------------

const toolBindingValidator = objectOf({
  schema: literal(AGENT_STUDIO_SCHEMAS.toolBinding),
  schemaVersion: literal(1),
  toolBindingId: idOf(ID_PREFIX.toolBinding),
  scope: scopeValidator,
  name: nonEmpty('name', { max: 160 }),
  description: text('description', { max: 4000 }),
  kind: oneOf(['mcp', 'http', 'sdk', 'builtin', 'adapter'], 'tool binding kind'),
  provider: objectOf({
    adapterId: plainId('adapterId'),
    operation: (value, path) => asString(value, path, { min: 1, max: 96, label: 'operation', pattern: /^[A-Za-z][A-Za-z0-9._:-]{0,95}$/ }),
  }),
  inputSchema: jsonSchemaValidator,
  outputSchema: jsonSchemaValidator,
  sideEffects: sideEffectsValidator,
  requiredPermissions: capabilitiesValidator,
  credentialRefs: arrayOf(secretRefValidator, { max: 20 }),
  risk: oneOf(['low', 'medium', 'high', 'critical'], 'risk'),
  idempotent: boolean,
  timeoutMs: integer({ min: 1, max: 600000, label: 'timeoutMs' }),
  destinationAllowlist: arrayOf((value, path) => {
    if (typeof value !== 'string' || !HOSTNAME_RE.test(value)) fail(ERROR_CODES.INVALID_FORMAT, 'expected a lowercase hostname (optional :port)', path);
    return value;
  }, { max: 50 }),
  lifecycle: lifecycleValidator,
});

export function validateToolBinding(value, path = '$') {
  toolBindingValidator(value, path);
  validateSideEffects(value.sideEffects, `${path}.sideEffects`);
  uniqueArray(value.requiredPermissions, `${path}.requiredPermissions`, 'requiredPermissions');
  uniqueArray(value.credentialRefs, `${path}.credentialRefs`, 'credentialRefs');
  assertPortable(value, path);
  return value;
}

export function createToolBinding(input = {}) {
  if (!isRecord(input)) fail(ERROR_CODES.INVALID_INPUT, 'createToolBinding expects an object');
  const document = {
    schema: AGENT_STUDIO_SCHEMAS.toolBinding,
    schemaVersion: 1,
    toolBindingId: input.toolBindingId,
    scope: input.scope,
    name: input.name,
    description: input.description ?? '',
    kind: input.kind,
    provider: input.provider,
    inputSchema: input.inputSchema ?? { type: 'object' },
    outputSchema: input.outputSchema ?? { type: 'object' },
    sideEffects: input.sideEffects ?? ['read'],
    requiredPermissions: input.requiredPermissions ?? [],
    credentialRefs: input.credentialRefs ?? [],
    risk: input.risk ?? 'low',
    idempotent: input.idempotent ?? false,
    timeoutMs: input.timeoutMs ?? 30000,
    destinationAllowlist: input.destinationAllowlist ?? [],
    lifecycle: input.lifecycle ?? createLifecycleState(),
  };
  validateToolBinding(document);
  return deepFreeze(document);
}

// ---------------------------------------------------------------------------
// 5. Workflow
// ---------------------------------------------------------------------------

const WORKFLOW_NODE_KINDS = ['agent', 'skill', 'tool', 'model', 'classification', 'extraction',
  'branch', 'loop', 'parallel', 'join', 'transform', 'validate', 'http', 'mcp', 'queue',
  'database', 'human_review', 'subflow', 'output', 'notification', 'terminal'];

const workflowNodeValidator = objectOf({
  nodeId: plainId('nodeId'),
  kind: oneOf(WORKFLOW_NODE_KINDS, 'workflow node kind'),
  label: text('label', { max: 160 }),
  next: arrayOf(plainId('nodeId'), { max: 30 }),
  agentVersionId: opt(nullable(idOf(ID_PREFIX.agentVersion))),
  skillId: opt(nullable(idOf(ID_PREFIX.skill))),
  toolBindingId: opt(nullable(idOf(ID_PREFIX.toolBinding))),
  subflowWorkflowId: opt(nullable(idOf(ID_PREFIX.workflow))),
  maxIterations: opt(nullable(integer({ min: 1, max: 1000, label: 'maxIterations' }))),
});

const workflowValidator = objectOf({
  schema: literal(AGENT_STUDIO_SCHEMAS.workflow),
  schemaVersion: literal(1),
  workflowId: idOf(ID_PREFIX.workflow),
  scope: scopeValidator,
  name: nonEmpty('name', { max: 160 }),
  description: text('description', { max: 4000 }),
  version: semver,
  lifecycle: lifecycleValidator,
  trigger: objectOf({
    kind: oneOf(['manual', 'api', 'webhook', 'event', 'schedule'], 'trigger kind'),
    reference: nullable(plainId('trigger reference')),
  }),
  inputSchema: jsonSchemaValidator,
  outputSchema: jsonSchemaValidator,
  nodes: arrayOf(workflowNodeValidator, { min: 1, max: 200 }),
  costCeiling: moneyValidator,
  maxSteps: integer({ min: 1, max: 10000, label: 'maxSteps' }),
});

/**
 * Graph validation before a Run may be created: unique ids, existing edges,
 * terminal nodes with no outgoing edges, every node can reach a terminal, and
 * every cycle carries a finite maxIterations bound on at least one node.
 */
export function validateWorkflowGraph(value, path = '$') {
  if (!isRecord(value) || !Array.isArray(value.nodes)) fail(ERROR_CODES.GRAPH_INVALID, 'workflow needs a nodes array', path);
  const nodes = value.nodes;
  const byId = new Map();
  for (const [index, node] of nodes.entries()) {
    if (byId.has(node.nodeId)) fail(ERROR_CODES.DUPLICATE_ID, `duplicate nodeId ${node.nodeId}`, `${path}.nodes[${index}].nodeId`);
    byId.set(node.nodeId, node);
  }
  for (const [index, node] of nodes.entries()) {
    for (const [edgeIndex, target] of node.next.entries()) {
      if (!byId.has(target)) fail(ERROR_CODES.GRAPH_INVALID, `node ${node.nodeId} points to unknown node ${target}`, `${path}.nodes[${index}].next[${edgeIndex}]`);
    }
    if (node.kind === 'terminal' && node.next.length > 0) fail(ERROR_CODES.GRAPH_INVALID, `terminal node ${node.nodeId} must not have outgoing edges`, `${path}.nodes[${index}].next`);
    if (node.kind === 'agent' && !node.agentVersionId) fail(ERROR_CODES.GRAPH_INVALID, `agent node ${node.nodeId} requires agentVersionId`, `${path}.nodes[${index}]`);
    if (node.kind === 'skill' && !node.skillId) fail(ERROR_CODES.GRAPH_INVALID, `skill node ${node.nodeId} requires skillId`, `${path}.nodes[${index}]`);
    if (node.kind === 'tool' && !node.toolBindingId) fail(ERROR_CODES.GRAPH_INVALID, `tool node ${node.nodeId} requires toolBindingId`, `${path}.nodes[${index}]`);
    if (node.kind === 'subflow' && !node.subflowWorkflowId) fail(ERROR_CODES.GRAPH_INVALID, `subflow node ${node.nodeId} requires subflowWorkflowId`, `${path}.nodes[${index}]`);
  }
  const terminals = nodes.filter((node) => node.kind === 'terminal');
  if (terminals.length === 0) fail(ERROR_CODES.GRAPH_INVALID, 'workflow needs at least one reachable terminal node', path);
  // Reverse reachability from all terminals.
  const predecessors = new Map(nodes.map((node) => [node.nodeId, []]));
  for (const node of nodes) for (const target of node.next) predecessors.get(target).push(node.nodeId);
  const canReachTerminal = new Set(terminals.map((node) => node.nodeId));
  const queue = [...canReachTerminal];
  while (queue.length > 0) {
    const id = queue.pop();
    for (const previous of predecessors.get(id)) {
      if (!canReachTerminal.has(previous)) {
        canReachTerminal.add(previous);
        queue.push(previous);
      }
    }
  }
  for (const node of nodes) {
    if (!canReachTerminal.has(node.nodeId)) fail(ERROR_CODES.GRAPH_INVALID, `node ${node.nodeId} cannot reach a terminal state`, `${path}.nodes`);
  }
  // DFS cycle detection; every cycle must include a finite iteration bound.
  const state = new Map(); // 0 unvisited, 1 on stack, 2 done
  const stack = [];
  const visit = (nodeId, edgeLabel) => {
    state.set(nodeId, 1);
    stack.push(nodeId);
    const node = byId.get(nodeId);
    for (const target of node.next) {
      if (state.get(target) === 1) {
        const start = stack.indexOf(target);
        const cycle = stack.slice(start);
        const bounded = cycle.some((id) => Number.isSafeInteger(byId.get(id).maxIterations));
        if (!bounded) fail(ERROR_CODES.UNBOUNDED_CYCLE, `unbounded cycle ${cycle.join(' -> ')} (set maxIterations on a cycle node)`, `${path}.nodes`);
      } else if (state.get(target) !== 2) {
        visit(target, edgeLabel);
      }
    }
    stack.pop();
    state.set(nodeId, 2);
  };
  for (const node of nodes) if (!state.get(node.nodeId)) visit(node.nodeId, node.nodeId);
  return { nodes: nodes.length, terminals: terminals.length };
}

export function validateWorkflow(value, path = '$') {
  workflowValidator(value, path);
  if (value.trigger.kind !== 'manual' && value.trigger.reference === null) {
    fail(ERROR_CODES.POLICY_INCONSISTENT, 'non-manual triggers require a trigger reference', `${path}.trigger.reference`);
  }
  validateWorkflowGraph(value, path);
  assertPortable(value, path);
  return value;
}

export function createWorkflow(input = {}) {
  if (!isRecord(input)) fail(ERROR_CODES.INVALID_INPUT, 'createWorkflow expects an object');
  const document = {
    schema: AGENT_STUDIO_SCHEMAS.workflow,
    schemaVersion: 1,
    workflowId: input.workflowId,
    scope: input.scope,
    name: input.name,
    description: input.description ?? '',
    version: input.version,
    lifecycle: input.lifecycle ?? createLifecycleState(),
    trigger: input.trigger ?? { kind: 'manual', reference: null },
    inputSchema: input.inputSchema ?? { type: 'object' },
    outputSchema: input.outputSchema ?? { type: 'object' },
    nodes: input.nodes,
    costCeiling: input.costCeiling ?? { currency: 'USD', amountMinor: 0 },
    maxSteps: input.maxSteps ?? 100,
  };
  validateWorkflow(document);
  return deepFreeze(document);
}

// ---------------------------------------------------------------------------
// 6. Team
// ---------------------------------------------------------------------------

const teamValidator = objectOf({
  schema: literal(AGENT_STUDIO_SCHEMAS.team),
  schemaVersion: literal(1),
  teamId: idOf(ID_PREFIX.team),
  scope: scopeValidator,
  name: nonEmpty('name', { max: 160 }),
  description: text('description', { max: 4000 }),
  lifecycle: lifecycleValidator,
  supervisorAgentVersionId: idOf(ID_PREFIX.agentVersion),
  members: arrayOf(objectOf({
    agentVersionId: idOf(ID_PREFIX.agentVersion),
    role: (value, path) => asString(value, path, { min: 1, max: 60, label: 'role', pattern: /^[a-z][a-z0-9_-]{0,59}$/ }),
    maxConcurrent: integer({ min: 1, max: 50, label: 'maxConcurrent' }),
  }), { min: 1, max: 50 }),
  delegation: objectOf({
    maxDepth: integer({ min: 1, max: 8, label: 'maxDepth' }),
    maxFanOut: integer({ min: 1, max: 50, label: 'maxFanOut' }),
    timeoutMs: integer({ min: 1000, max: 3600000, label: 'timeoutMs' }),
  }),
  messageProtocol: oneOf(['typed-message'], 'messageProtocol'),
  reviewRequired: boolean,
  sharedBudget: moneyValidator,
});

export function validateTeam(value, path = '$') {
  teamValidator(value, path);
  const memberIds = value.members.map((member) => member.agentVersionId);
  uniqueArray(memberIds, `${path}.members`, 'members');
  if (!memberIds.includes(value.supervisorAgentVersionId)) {
    fail(ERROR_CODES.LINK_MISMATCH, 'supervisorAgentVersionId must be one of the team members', `${path}.supervisorAgentVersionId`);
  }
  assertPortable(value, path);
  return value;
}

export function createTeam(input = {}) {
  if (!isRecord(input)) fail(ERROR_CODES.INVALID_INPUT, 'createTeam expects an object');
  const document = {
    schema: AGENT_STUDIO_SCHEMAS.team,
    schemaVersion: 1,
    teamId: input.teamId,
    scope: input.scope,
    name: input.name,
    description: input.description ?? '',
    lifecycle: input.lifecycle ?? createLifecycleState(),
    supervisorAgentVersionId: input.supervisorAgentVersionId,
    members: input.members,
    delegation: input.delegation,
    messageProtocol: input.messageProtocol ?? 'typed-message',
    reviewRequired: input.reviewRequired ?? true,
    sharedBudget: input.sharedBudget,
  };
  validateTeam(document);
  return deepFreeze(document);
}

// ---------------------------------------------------------------------------
// 7. KnowledgeSource
// ---------------------------------------------------------------------------

const knowledgeSourceValidator = objectOf({
  schema: literal(AGENT_STUDIO_SCHEMAS.knowledgeSource),
  schemaVersion: literal(1),
  knowledgeSourceId: idOf(ID_PREFIX.knowledgeSource),
  scope: scopeValidator,
  name: nonEmpty('name', { max: 160 }),
  description: text('description', { max: 4000 }),
  lifecycle: lifecycleValidator,
  kind: oneOf(['pdf', 'word', 'excel', 'site', 'api', 'database', 'git', 'drive', 'notion', 'sharepoint', 'ocr', 'structured'], 'knowledge source kind'),
  locator: objectOf({
    locatorKind: oneOf(['url', 'repository', 'connector', 'dataset'], 'locator kind'),
    ref: (value, path) => asString(value, path, { min: 1, max: 300, label: 'locator reference', pattern: /^[A-Za-z][A-Za-z0-9+.-]*:[^\s]{1,290}$/ }),
  }),
  credentialRefs: arrayOf(secretRefValidator, { max: 20 }),
  classification: oneOf(['public', 'internal', 'confidential', 'restricted'], 'classification'),
  requiredRoles: arrayOf(plainId('roleId'), { max: 20 }),
  retention: objectOf({
    days: integer({ min: 0, max: 3650, label: 'retention.days' }),
    mode: oneOf(['hard_delete', 'tombstone'], 'retention mode'),
  }),
  freshness: objectOf({
    maxAgeSeconds: integer({ min: 1, max: 315360000, label: 'maxAgeSeconds' }),
  }),
  refresh: objectOf({
    mode: oneOf(['manual', 'scheduled'], 'refresh mode'),
    intervalSeconds: nullable(integer({ min: 60, max: 315360000, label: 'intervalSeconds' })),
  }),
  trainingAllowed: literal(false),
});

export function validateKnowledgeSource(value, path = '$') {
  knowledgeSourceValidator(value, path);
  if (value.refresh.mode === 'scheduled' && value.refresh.intervalSeconds === null) {
    fail(ERROR_CODES.POLICY_INCONSISTENT, 'scheduled refresh requires intervalSeconds', `${path}.refresh.intervalSeconds`);
  }
  if (value.refresh.mode === 'manual' && value.refresh.intervalSeconds !== null) {
    fail(ERROR_CODES.POLICY_INCONSISTENT, 'manual refresh must not set intervalSeconds', `${path}.refresh.intervalSeconds`);
  }
  uniqueArray(value.credentialRefs, `${path}.credentialRefs`, 'credentialRefs');
  uniqueArray(value.requiredRoles, `${path}.requiredRoles`, 'requiredRoles');
  assertPortable(value, path);
  return value;
}

export function createKnowledgeSource(input = {}) {
  if (!isRecord(input)) fail(ERROR_CODES.INVALID_INPUT, 'createKnowledgeSource expects an object');
  const document = {
    schema: AGENT_STUDIO_SCHEMAS.knowledgeSource,
    schemaVersion: 1,
    knowledgeSourceId: input.knowledgeSourceId,
    scope: input.scope,
    name: input.name,
    description: input.description ?? '',
    lifecycle: input.lifecycle ?? createLifecycleState(),
    kind: input.kind,
    locator: input.locator,
    credentialRefs: input.credentialRefs ?? [],
    classification: input.classification ?? 'internal',
    requiredRoles: input.requiredRoles ?? [],
    retention: input.retention,
    freshness: input.freshness,
    refresh: input.refresh ?? { mode: 'manual', intervalSeconds: null },
    trainingAllowed: false,
  };
  validateKnowledgeSource(document);
  return deepFreeze(document);
}

// ---------------------------------------------------------------------------
// 8. PolicyDecision
// ---------------------------------------------------------------------------

const policyDecisionValidator = objectOf({
  schema: literal(AGENT_STUDIO_SCHEMAS.policyDecision),
  schemaVersion: literal(1),
  policyDecisionId: idOf(ID_PREFIX.policyDecision),
  scope: scopeValidator,
  operationId: idOf(ID_PREFIX.operation),
  correlationId: idOf(ID_PREFIX.correlation),
  traceId: nullable(idOf(ID_PREFIX.trace)),
  runtimeContextId: idOf(ID_PREFIX.runtimeContext),
  phase: oneOf(['admission', 'claim', 'side_effect', 'settlement'], 'decision phase'),
  action: capabilityValidator,
  decision: oneOf(['allow', 'requires_approval', 'deny'], 'decision'),
  code: plainId('decision code'),
  reasons: arrayOf(objectOf({
    code: plainId('reason code'),
    message: opt(text('reason message', { max: 1000 })),
  }), { min: 1, max: 20 }),
  obligations: arrayOf(text('obligation', { max: 200 }), { max: 20 }),
  operationDigest: sha256,
  approvalId: nullable(idOf(ID_PREFIX.approval)),
  authority: objectOf({
    name: plainId('authority name'),
    version: semver,
  }),
  decidedBy: plainId('decidedBy'),
  decidedAt: isoTime,
  evidenceRefs: arrayOf(evidenceRefValidator, { max: 20 }),
});

export function validatePolicyDecision(value, path = '$') {
  policyDecisionValidator(value, path);
  assertPortable(value, path);
  return value;
}

export function createPolicyDecision(input = {}) {
  if (!isRecord(input)) fail(ERROR_CODES.INVALID_INPUT, 'createPolicyDecision expects an object');
  const document = {
    schema: AGENT_STUDIO_SCHEMAS.policyDecision,
    schemaVersion: 1,
    policyDecisionId: input.policyDecisionId,
    scope: input.scope,
    operationId: input.operationId,
    correlationId: input.correlationId,
    traceId: input.traceId ?? null,
    runtimeContextId: input.runtimeContextId,
    phase: input.phase,
    action: input.action,
    decision: input.decision,
    code: input.code,
    reasons: input.reasons,
    obligations: input.obligations ?? [],
    operationDigest: input.operationDigest,
    approvalId: input.approvalId ?? null,
    authority: input.authority,
    decidedBy: input.decidedBy,
    decidedAt: input.decidedAt,
    evidenceRefs: input.evidenceRefs ?? [],
  };
  validatePolicyDecision(document);
  return deepFreeze(document);
}

// ---------------------------------------------------------------------------
// 9. RuntimeContext — the single execution owner for one Run
// ---------------------------------------------------------------------------

const runtimeContextValidator = objectOf({
  schema: literal(AGENT_STUDIO_SCHEMAS.runtimeContext),
  schemaVersion: literal(1),
  runtimeContextId: idOf(ID_PREFIX.runtimeContext),
  scope: scopeValidator,
  runId: idOf(ID_PREFIX.run),
  environment: environmentValidator,
  executionOwner: executionOwnerValidator,
  adapter: objectOf({
    id: plainId('adapter id'),
    version: semver,
  }),
  agentVersionId: idOf(ID_PREFIX.agentVersion),
  deploymentManifestId: nullable(idOf(ID_PREFIX.deploymentManifest)),
  traceId: idOf(ID_PREFIX.trace),
  correlationId: idOf(ID_PREFIX.correlation),
  createdAt: isoTime,
  capabilities: capabilitiesValidator,
  hostConfigDigest: nullable(sha256),
});

export function validateRuntimeContext(value, path = '$') {
  runtimeContextValidator(value, path);
  assertPortable(value, path);
  return value;
}

export function createRuntimeContext(input = {}) {
  if (!isRecord(input)) fail(ERROR_CODES.INVALID_INPUT, 'createRuntimeContext expects an object');
  const document = {
    schema: AGENT_STUDIO_SCHEMAS.runtimeContext,
    schemaVersion: 1,
    runtimeContextId: input.runtimeContextId,
    scope: input.scope,
    runId: input.runId,
    environment: input.environment ?? 'design',
    executionOwner: input.executionOwner,
    adapter: input.adapter,
    agentVersionId: input.agentVersionId,
    deploymentManifestId: input.deploymentManifestId ?? null,
    traceId: input.traceId,
    correlationId: input.correlationId,
    createdAt: input.createdAt,
    capabilities: input.capabilities ?? [],
    hostConfigDigest: input.hostConfigDigest ?? null,
  };
  validateRuntimeContext(document);
  return deepFreeze(document);
}

// ---------------------------------------------------------------------------
// 10. Run
// ---------------------------------------------------------------------------

const runTargetValidator = (value, path) => {
  if (!isRecord(value)) fail(ERROR_CODES.INVALID_INPUT, 'run target must be an object', path);
  const keys = Object.keys(value);
  const allowed = ['kind', 'id', 'digest'];
  for (const key of keys) if (!allowed.includes(key)) fail(ERROR_CODES.UNKNOWN_FIELD, `unknown field "${key}"`, `${path}.${key}`);
  for (const key of allowed) if (!(key in value)) fail(ERROR_CODES.MISSING_FIELD, `missing required field "${key}"`, `${path}.${key}`);
  if (value.kind === 'agent') idOf(ID_PREFIX.agentVersion)(value.id, `${path}.id`);
  else if (value.kind === 'workflow') idOf(ID_PREFIX.workflow)(value.id, `${path}.id`);
  else fail(ERROR_CODES.INVALID_FORMAT, 'target kind must be agent or workflow', `${path}.kind`);
  sha256(value.digest, `${path}.digest`);
  return value;
};

const runValidator = objectOf({
  schema: literal(AGENT_STUDIO_SCHEMAS.run),
  schemaVersion: literal(1),
  runId: idOf(ID_PREFIX.run),
  scope: scopeValidator,
  correlationId: idOf(ID_PREFIX.correlation),
  traceId: idOf(ID_PREFIX.trace),
  target: runTargetValidator,
  environment: environmentValidator,
  executionOwner: executionOwnerValidator,
  runtimeContextId: idOf(ID_PREFIX.runtimeContext),
  status: oneOf(['queued', 'running', 'waiting', 'blocked', 'completed', 'failed', 'cancelled'], 'run status'),
  revision: integer({ min: 1, label: 'revision' }),
  createdAt: isoTime,
  updatedAt: isoTime,
  deadlineAt: isoTime,
  costCeiling: moneyValidator,
  operationId: idOf(ID_PREFIX.operation),
  attemptCount: integer({ min: 0, max: 10000, label: 'attemptCount' }),
  currentAttemptId: nullable(idOf(ID_PREFIX.attempt)),
  evidenceRefs: arrayOf(evidenceRefValidator, { max: 50 }),
});

export function validateRun(value, path = '$') {
  runValidator(value, path);
  assertTimeNotBefore(value.updatedAt, value.createdAt, `${path}.updatedAt`, 'updatedAt');
  if (value.deadlineAt <= value.createdAt) fail(ERROR_CODES.OUT_OF_RANGE, 'deadlineAt must be after createdAt', `${path}.deadlineAt`);
  if ((value.attemptCount === 0) !== (value.currentAttemptId === null)) {
    fail(ERROR_CODES.POLICY_INCONSISTENT, 'attemptCount 0 and currentAttemptId null must agree', `${path}.attemptCount`);
  }
  if (value.status === 'running' && value.attemptCount === 0) {
    fail(ERROR_CODES.POLICY_INCONSISTENT, 'a running Run needs an attempt', `${path}.status`);
  }
  assertPortable(value, path);
  return value;
}

export function createRun(input = {}) {
  if (!isRecord(input)) fail(ERROR_CODES.INVALID_INPUT, 'createRun expects an object');
  const document = {
    schema: AGENT_STUDIO_SCHEMAS.run,
    schemaVersion: 1,
    runId: input.runId,
    scope: input.scope,
    correlationId: input.correlationId,
    traceId: input.traceId,
    target: input.target,
    environment: input.environment ?? 'design',
    executionOwner: input.executionOwner,
    runtimeContextId: input.runtimeContextId,
    status: input.status ?? 'queued',
    revision: input.revision ?? 1,
    createdAt: input.createdAt,
    updatedAt: input.updatedAt ?? input.createdAt,
    deadlineAt: input.deadlineAt,
    costCeiling: input.costCeiling ?? { currency: 'USD', amountMinor: 0 },
    operationId: input.operationId,
    attemptCount: input.attemptCount ?? 0,
    currentAttemptId: input.currentAttemptId ?? null,
    evidenceRefs: input.evidenceRefs ?? [],
  };
  validateRun(document);
  return deepFreeze(document);
}

// ---------------------------------------------------------------------------
// 11. Attempt
// ---------------------------------------------------------------------------

const attemptValidator = objectOf({
  schema: literal(AGENT_STUDIO_SCHEMAS.attempt),
  schemaVersion: literal(1),
  attemptId: idOf(ID_PREFIX.attempt),
  runId: idOf(ID_PREFIX.run),
  scope: scopeValidator,
  attemptNumber: integer({ min: 1, max: 100000, label: 'attemptNumber' }),
  operationId: idOf(ID_PREFIX.operation),
  operationDigest: sha256,
  correlationId: idOf(ID_PREFIX.correlation),
  traceId: idOf(ID_PREFIX.trace),
  runtimeContextId: idOf(ID_PREFIX.runtimeContext),
  agentVersionId: idOf(ID_PREFIX.agentVersion),
  status: oneOf(['pending', 'running', 'completed', 'failed', 'cancelled'], 'attempt status'),
  startedAt: isoTime,
  endedAt: nullable(isoTime),
  idempotencyKey: nonEmpty('idempotencyKey', { max: 200 }),
  inputDigest: sha256,
  outcomeDigest: nullable(sha256),
  evidenceRefs: arrayOf(evidenceRefValidator, { max: 50 }),
  error: nullable(objectOf({
    code: plainId('error code'),
    message: text('error message', { max: 1000 }),
    retryable: boolean,
  })),
});

export function validateAttempt(value, path = '$') {
  attemptValidator(value, path);
  const ended = value.status === 'completed' || value.status === 'failed' || value.status === 'cancelled';
  if (ended && value.endedAt === null) fail(ERROR_CODES.POLICY_INCONSISTENT, `status ${value.status} requires endedAt`, `${path}.endedAt`);
  if (!ended && value.endedAt !== null) fail(ERROR_CODES.POLICY_INCONSISTENT, `status ${value.status} must not have endedAt`, `${path}.endedAt`);
  if (value.endedAt !== null) assertTimeNotBefore(value.endedAt, value.startedAt, `${path}.endedAt`, 'endedAt');
  assertPortable(value, path);
  return value;
}

export function createAttempt(input = {}) {
  if (!isRecord(input)) fail(ERROR_CODES.INVALID_INPUT, 'createAttempt expects an object');
  const document = {
    schema: AGENT_STUDIO_SCHEMAS.attempt,
    schemaVersion: 1,
    attemptId: input.attemptId,
    runId: input.runId,
    scope: input.scope,
    attemptNumber: input.attemptNumber,
    operationId: input.operationId,
    operationDigest: input.operationDigest,
    correlationId: input.correlationId,
    traceId: input.traceId,
    runtimeContextId: input.runtimeContextId,
    agentVersionId: input.agentVersionId,
    status: input.status ?? 'running',
    startedAt: input.startedAt,
    endedAt: input.endedAt ?? null,
    idempotencyKey: input.idempotencyKey,
    inputDigest: input.inputDigest,
    outcomeDigest: input.outcomeDigest ?? null,
    evidenceRefs: input.evidenceRefs ?? [],
    error: input.error ?? null,
  };
  validateAttempt(document);
  return deepFreeze(document);
}

// ---------------------------------------------------------------------------
// 12. ToolReceipt
// ---------------------------------------------------------------------------

const toolReceiptValidator = objectOf({
  schema: literal(AGENT_STUDIO_SCHEMAS.toolReceipt),
  schemaVersion: literal(1),
  toolReceiptId: idOf(ID_PREFIX.toolReceipt),
  scope: scopeValidator,
  runId: idOf(ID_PREFIX.run),
  attemptId: idOf(ID_PREFIX.attempt),
  operationId: idOf(ID_PREFIX.operation),
  correlationId: idOf(ID_PREFIX.correlation),
  toolBindingId: idOf(ID_PREFIX.toolBinding),
  status: oneOf(['succeeded', 'failed', 'unknown'], 'tool receipt status'),
  startedAt: isoTime,
  completedAt: isoTime,
  inputDigest: sha256,
  outputDigest: nullable(sha256),
  idempotencyKey: nonEmpty('idempotencyKey', { max: 200 }),
  cost: costValidator,
  evidenceRefs: arrayOf(evidenceRefValidator, { max: 50 }),
});

export function validateToolReceipt(value, path = '$') {
  toolReceiptValidator(value, path);
  validateCost(value.cost, `${path}.cost`);
  assertTimeNotBefore(value.completedAt, value.startedAt, `${path}.completedAt`, 'completedAt');
  if (value.status === 'unknown' && value.outputDigest !== null) {
    fail(ERROR_CODES.POLICY_INCONSISTENT, 'an unknown effect must not claim an output digest', `${path}.outputDigest`);
  }
  assertPortable(value, path);
  return value;
}

export function createToolReceipt(input = {}) {
  if (!isRecord(input)) fail(ERROR_CODES.INVALID_INPUT, 'createToolReceipt expects an object');
  const document = {
    schema: AGENT_STUDIO_SCHEMAS.toolReceipt,
    schemaVersion: 1,
    toolReceiptId: input.toolReceiptId,
    scope: input.scope,
    runId: input.runId,
    attemptId: input.attemptId,
    operationId: input.operationId,
    correlationId: input.correlationId,
    toolBindingId: input.toolBindingId,
    status: input.status,
    startedAt: input.startedAt,
    completedAt: input.completedAt ?? input.startedAt,
    inputDigest: input.inputDigest,
    outputDigest: input.outputDigest ?? null,
    idempotencyKey: input.idempotencyKey,
    cost: input.cost ?? { currency: 'USD', amountMinor: null, basis: 'unknown' },
    evidenceRefs: input.evidenceRefs ?? [],
  };
  validateToolReceipt(document);
  return deepFreeze(document);
}

// ---------------------------------------------------------------------------
// 13. Evaluation
// ---------------------------------------------------------------------------

const evaluationValidator = objectOf({
  schema: literal(AGENT_STUDIO_SCHEMAS.evaluation),
  schemaVersion: literal(1),
  evaluationId: idOf(ID_PREFIX.evaluation),
  scope: scopeValidator,
  subject: objectOf({
    kind: oneOf(['agentVersion', 'workflow', 'skill', 'deployment'], 'evaluation subject kind'),
    id: plainId('subject id'),
  }),
  suite: objectOf({
    suiteId: plainId('suiteId'),
    suiteVersion: semver,
    rubricId: plainId('rubricId'),
    rubricVersion: semver,
  }),
  datasetSplit: oneOf(['development', 'validation', 'held_out'], 'dataset split'),
  locale: (value, path) => {
    if (typeof value !== 'string' || !LOCALE_RE.test(value)) fail(ERROR_CODES.INVALID_FORMAT, 'expected a locale tag like ar-EG', path);
    return value;
  },
  sampleSize: integer({ min: 1, max: 1000000, label: 'sampleSize' }),
  thresholdsPredeclared: boolean,
  metrics: arrayOf(objectOf({
    name: plainId('metric name'),
    value: finiteNumber,
    unit: nullable(text('metric unit', { max: 40 })),
    thresholdMet: nullable(boolean),
  }), { max: 50 }),
  criticalFailures: arrayOf(objectOf({
    code: plainId('critical failure code'),
    count: integer({ min: 1, label: 'critical failure count' }),
    message: opt(text('critical failure message', { max: 500 })),
  }), { max: 50 }),
  outcome: oneOf(['passed', 'failed', 'inconclusive'], 'evaluation outcome'),
  runId: nullable(idOf(ID_PREFIX.run)),
  attemptId: nullable(idOf(ID_PREFIX.attempt)),
  evaluator: plainId('evaluator'),
  evaluatedAt: isoTime,
  evidenceRefs: arrayOf(evidenceRefValidator, { max: 50 }),
});

export function validateEvaluation(value, path = '$') {
  evaluationValidator(value, path);
  const expectedPrefix = { agentVersion: ID_PREFIX.agentVersion, workflow: ID_PREFIX.workflow, skill: ID_PREFIX.skill, deployment: ID_PREFIX.deploymentManifest }[value.subject.kind];
  if (!value.subject.id.startsWith(`${expectedPrefix}_`)) {
    fail(ERROR_CODES.LINK_MISMATCH, `subject id must be a ${expectedPrefix}_ stable id`, `${path}.subject.id`);
  }
  if (value.attemptId !== null && value.runId === null) {
    fail(ERROR_CODES.LINK_MISMATCH, 'attemptId requires runId', `${path}.attemptId`);
  }
  if (value.outcome === 'passed') {
    if (!value.thresholdsPredeclared) fail(ERROR_CODES.POLICY_INCONSISTENT, 'a passed evaluation requires predeclared thresholds', `${path}.thresholdsPredeclared`);
    if (value.criticalFailures.length > 0) fail(ERROR_CODES.POLICY_INCONSISTENT, 'a critical failure cannot be hidden by an aggregate pass', `${path}.criticalFailures`);
  }
  assertPortable(value, path);
  return value;
}

export function createEvaluation(input = {}) {
  if (!isRecord(input)) fail(ERROR_CODES.INVALID_INPUT, 'createEvaluation expects an object');
  const document = {
    schema: AGENT_STUDIO_SCHEMAS.evaluation,
    schemaVersion: 1,
    evaluationId: input.evaluationId,
    scope: input.scope,
    subject: input.subject,
    suite: input.suite,
    datasetSplit: input.datasetSplit,
    locale: input.locale,
    sampleSize: input.sampleSize,
    thresholdsPredeclared: input.thresholdsPredeclared ?? false,
    metrics: input.metrics ?? [],
    criticalFailures: input.criticalFailures ?? [],
    outcome: input.outcome ?? 'inconclusive',
    runId: input.runId ?? null,
    attemptId: input.attemptId ?? null,
    evaluator: input.evaluator,
    evaluatedAt: input.evaluatedAt,
    evidenceRefs: input.evidenceRefs ?? [],
  };
  validateEvaluation(document);
  return deepFreeze(document);
}

// ---------------------------------------------------------------------------
// 14. Approval — exact action/revision digest, single-use, approver-bound
// ---------------------------------------------------------------------------

const approvalValidator = objectOf({
  schema: literal(AGENT_STUDIO_SCHEMAS.approval),
  schemaVersion: literal(1),
  approvalId: idOf(ID_PREFIX.approval),
  scope: scopeValidator,
  runId: idOf(ID_PREFIX.run),
  attemptId: nullable(idOf(ID_PREFIX.attempt)),
  operationId: idOf(ID_PREFIX.operation),
  operationRevision: integer({ min: 1, label: 'operationRevision' }),
  operationDigest: sha256,
  correlationId: idOf(ID_PREFIX.correlation),
  action: capabilityValidator,
  requestedBy: plainId('requestedBy'),
  requestedAt: isoTime,
  expiresAt: isoTime,
  approverIds: arrayOf(plainId('approverId'), { min: 1, max: 20 }),
  status: oneOf(['pending', 'approved', 'rejected', 'revoked', 'expired', 'consumed'], 'approval status'),
  decidedBy: nullable(plainId('decidedBy')),
  decidedAt: nullable(isoTime),
  consumedAt: nullable(isoTime),
  singleUse: literal(true),
  reason: nullable(text('reason', { max: 1000 })),
  evidenceRefs: arrayOf(evidenceRefValidator, { max: 50 }),
});

export function validateApproval(value, path = '$') {
  approvalValidator(value, path);
  if (value.expiresAt <= value.requestedAt) fail(ERROR_CODES.OUT_OF_RANGE, 'expiresAt must be after requestedAt', `${path}.expiresAt`);
  uniqueArray(value.approverIds, `${path}.approverIds`, 'approverIds');
  if (value.decidedBy !== null && (value.status === 'approved' || value.status === 'rejected' || value.status === 'consumed')
    && !value.approverIds.includes(value.decidedBy)) {
    fail(ERROR_CODES.APPROVER_NOT_ALLOWED, 'decidedBy must be one of approverIds', `${path}.decidedBy`);
  }
  const decided = value.status === 'approved' || value.status === 'rejected' || value.status === 'consumed' || value.status === 'revoked';
  if (decided && (value.decidedBy === null || value.decidedAt === null)) {
    fail(ERROR_CODES.APPROVAL_STATE_INVALID, `status ${value.status} requires decidedBy and decidedAt`, `${path}.status`);
  }
  if ((value.status === 'pending' || value.status === 'expired') && value.consumedAt !== null) {
    fail(ERROR_CODES.APPROVAL_STATE_INVALID, `status ${value.status} cannot be consumed`, `${path}.consumedAt`);
  }
  if (value.status === 'pending' && (value.decidedBy !== null || value.decidedAt !== null)) {
    fail(ERROR_CODES.APPROVAL_STATE_INVALID, 'a pending approval has no decision', `${path}.status`);
  }
  if (value.status === 'consumed' && value.consumedAt === null) {
    fail(ERROR_CODES.APPROVAL_STATE_INVALID, 'consumed approval requires consumedAt', `${path}.consumedAt`);
  }
  if (value.status !== 'consumed' && value.consumedAt !== null) {
    fail(ERROR_CODES.APPROVAL_STATE_INVALID, 'only a consumed approval has consumedAt', `${path}.consumedAt`);
  }
  if (value.status === 'approved' && value.decidedBy === value.requestedBy) {
    fail(ERROR_CODES.APPROVER_NOT_ALLOWED, 'the requester cannot approve their own request', `${path}.decidedBy`);
  }
  assertPortable(value, path);
  return value;
}

export function createApproval(input = {}) {
  if (!isRecord(input)) fail(ERROR_CODES.INVALID_INPUT, 'createApproval expects an object');
  const document = {
    schema: AGENT_STUDIO_SCHEMAS.approval,
    schemaVersion: 1,
    approvalId: input.approvalId,
    scope: input.scope,
    runId: input.runId,
    attemptId: input.attemptId ?? null,
    operationId: input.operationId,
    operationRevision: input.operationRevision ?? 1,
    operationDigest: input.operationDigest,
    correlationId: input.correlationId,
    action: input.action,
    requestedBy: input.requestedBy,
    requestedAt: input.requestedAt,
    expiresAt: input.expiresAt,
    approverIds: input.approverIds,
    status: input.status ?? 'pending',
    decidedBy: input.decidedBy ?? null,
    decidedAt: input.decidedAt ?? null,
    consumedAt: input.consumedAt ?? null,
    singleUse: true,
    reason: input.reason ?? null,
    evidenceRefs: input.evidenceRefs ?? [],
  };
  validateApproval(document);
  return deepFreeze(document);
}

export function decideApproval(approval, { decision, decidedBy, at }) {
  validateApproval(approval);
  if (approval.status !== 'pending') fail(ERROR_CODES.APPROVAL_STATE_INVALID, `approval ${approval.approvalId} is not pending`, '$.status');
  if (decision !== 'approved' && decision !== 'rejected') fail(ERROR_CODES.INVALID_INPUT, 'decision must be approved or rejected', '$.decision');
  isoTime(at, '$.at');
  if (at >= approval.expiresAt) fail(ERROR_CODES.APPROVAL_STATE_INVALID, 'approval has expired', '$.expiresAt');
  if (!approval.approverIds.includes(decidedBy)) fail(ERROR_CODES.APPROVER_NOT_ALLOWED, 'decidedBy is not an allowed approver', '$.decidedBy');
  if (decidedBy === approval.requestedBy) fail(ERROR_CODES.APPROVER_NOT_ALLOWED, 'the requester cannot decide their own approval', '$.decidedBy');
  return deepFreeze({ ...approval, status: decision, decidedBy, decidedAt: at });
}

export function consumeApproval(approval, { at, operationDigest } = {}) {
  validateApproval(approval);
  if (approval.status !== 'approved') fail(ERROR_CODES.APPROVAL_STATE_INVALID, 'only an approved approval can be consumed', '$.status');
  isoTime(at, '$.at');
  if (at > approval.expiresAt) fail(ERROR_CODES.APPROVAL_STATE_INVALID, 'approval has expired', '$.expiresAt');
  if (operationDigest !== undefined && operationDigest !== approval.operationDigest) {
    fail(ERROR_CODES.APPROVAL_BINDING_MISMATCH, 'approval is bound to a different operation digest', '$.operationDigest');
  }
  return deepFreeze({ ...approval, status: 'consumed', consumedAt: at });
}

export function revokeApproval(approval, { revokedBy, at, reason = null } = {}) {
  validateApproval(approval);
  if (approval.status === 'consumed' || approval.status === 'revoked' || approval.status === 'expired') {
    fail(ERROR_CODES.APPROVAL_STATE_INVALID, `approval in status ${approval.status} cannot be revoked`, '$.status');
  }
  isoTime(at, '$.at');
  return deepFreeze({ ...approval, status: 'revoked', decidedBy: revokedBy, decidedAt: at, reason });
}

export function expireApproval(approval, { at } = {}) {
  validateApproval(approval);
  if (approval.status !== 'pending' && approval.status !== 'approved') {
    fail(ERROR_CODES.APPROVAL_STATE_INVALID, `approval in status ${approval.status} cannot expire`, '$.status');
  }
  isoTime(at, '$.at');
  if (at < approval.expiresAt) fail(ERROR_CODES.APPROVAL_STATE_INVALID, 'approval expiry time has not been reached', '$.at');
  return deepFreeze({ ...approval, status: 'expired', consumedAt: null });
}

// ---------------------------------------------------------------------------
// 15. DeploymentManifest
// ---------------------------------------------------------------------------

const deploymentManifestValidator = objectOf({
  schema: literal(AGENT_STUDIO_SCHEMAS.deploymentManifest),
  schemaVersion: literal(1),
  deploymentManifestId: idOf(ID_PREFIX.deploymentManifest),
  scope: scopeValidator,
  name: nonEmpty('name', { max: 160 }),
  description: text('description', { max: 4000 }),
  version: semver,
  lifecycle: lifecycleValidator,
  targetStage: oneOf(['draft', 'testing', 'staging', 'canary', 'production'], 'target stage'),
  artifact: objectOf({
    agentVersionId: idOf(ID_PREFIX.agentVersion),
    contentDigest: sha256,
    skillRefs: arrayOf(objectOf({
      skillId: idOf(ID_PREFIX.skill),
      version: semver,
    }), { max: 50 }),
    workflowRef: nullable(objectOf({
      workflowId: idOf(ID_PREFIX.workflow),
      version: semver,
    })),
  }),
  configuration: objectOf({
    configRefs: arrayOf(configRefValidator, { max: 100 }),
    secretRefs: arrayOf(secretRefValidator, { max: 100 }),
  }),
  hostTargets: arrayOf(objectOf({
    hostId: plainId('hostId'),
    hostConfigRef: hostConfigRefValidator,
  }), { max: 50 }),
  rollout: objectOf({
    strategy: oneOf(['all_at_once', 'blue_green', 'gradual'], 'rollout strategy'),
    percent: integer({ min: 0, max: 100, label: 'rollout percent' }),
  }),
  healthCheck: nullable(objectOf({
    path: (value, path) => {
      if (typeof value !== 'string' || !URL_PATH_RE.test(value)) fail(ERROR_CODES.INVALID_FORMAT, 'health check path must be an absolute URL path', path);
      return value;
    },
    timeoutMs: integer({ min: 1, max: 120000, label: 'timeoutMs' }),
    intervalMs: integer({ min: 1, max: 3600000, label: 'intervalMs' }),
    failureThreshold: integer({ min: 1, max: 100, label: 'failureThreshold' }),
  })),
  rollback: objectOf({
    rollbackToVersionId: nullable(idOf(ID_PREFIX.agentVersion)),
    strategy: oneOf(['redeploy_previous', 'suspend', 'manual'], 'rollback strategy'),
    tested: boolean,
  }),
  provenance: objectOf({
    buildId: plainId('buildId'),
    artifactDigest: sha256,
    sourceRef: nullable(sha256),
  }),
  createdAt: isoTime,
  createdBy: plainId('createdBy'),
});

const STAGE_RANK = Object.freeze({ draft: 0, testing: 1, staging: 2, canary: 3, production: 4 });

export function validateDeploymentManifest(value, path = '$') {
  deploymentManifestValidator(value, path);
  const release = value.lifecycle.release;
  if (release in STAGE_RANK && STAGE_RANK[release] > STAGE_RANK[value.targetStage]) {
    fail(ERROR_CODES.LIFECYCLE_INCONSISTENT, `achieved release ${release} exceeds targetStage ${value.targetStage}`, `${path}.lifecycle.release`);
  }
  if (release === 'production') {
    const readiness = releaseReadiness(value.lifecycle, `${path}.lifecycle`);
    if (!readiness.ready) fail(ERROR_CODES.LIFECYCLE_INCONSISTENT, `cannot claim production release: ${readiness.blockers.join(', ')}`, `${path}.lifecycle`);
    if (!value.rollback.tested) fail(ERROR_CODES.LIFECYCLE_INCONSISTENT, 'production release needs a tested rollback path', `${path}.rollback.tested`);
    if (value.hostTargets.length === 0) fail(ERROR_CODES.LIFECYCLE_INCONSISTENT, 'production release needs at least one host target', `${path}.hostTargets`);
    if (value.healthCheck === null) fail(ERROR_CODES.LIFECYCLE_INCONSISTENT, 'production release needs a health check', `${path}.healthCheck`);
  }
  if (value.rollout.strategy === 'gradual' && (value.rollout.percent < 1 || value.rollout.percent > 99)) {
    fail(ERROR_CODES.OUT_OF_RANGE, 'gradual rollout percent must be 1..99', `${path}.rollout.percent`);
  }
  if (value.rollback.rollbackToVersionId === value.artifact.agentVersionId) {
    fail(ERROR_CODES.POLICY_INCONSISTENT, 'rollback target must differ from the deployed agent version', `${path}.rollback.rollbackToVersionId`);
  }
  uniqueArray(value.hostTargets.map((target) => target.hostId), `${path}.hostTargets`, 'hostTargets');
  uniqueArray(value.configuration.configRefs, `${path}.configuration.configRefs`, 'configRefs');
  uniqueArray(value.configuration.secretRefs, `${path}.configuration.secretRefs`, 'secretRefs');
  uniqueArray(value.artifact.skillRefs.map((ref) => `${ref.skillId}@${ref.version}`), `${path}.artifact.skillRefs`, 'skillRefs');
  assertPortable(value, path);
  return value;
}

/**
 * Build a portable manifest only. It never deploys, promotes, signs or calls
 * an external system; "production" is a data state, not an action performed.
 */
export function createDeploymentManifest(input = {}) {
  if (!isRecord(input)) fail(ERROR_CODES.INVALID_INPUT, 'createDeploymentManifest expects an object');
  const document = {
    schema: AGENT_STUDIO_SCHEMAS.deploymentManifest,
    schemaVersion: 1,
    deploymentManifestId: input.deploymentManifestId,
    scope: input.scope,
    name: input.name,
    description: input.description ?? '',
    version: input.version,
    lifecycle: input.lifecycle ?? createLifecycleState(),
    targetStage: input.targetStage ?? 'draft',
    artifact: input.artifact,
    configuration: input.configuration ?? { configRefs: [], secretRefs: [] },
    hostTargets: input.hostTargets ?? [],
    rollout: input.rollout ?? { strategy: 'all_at_once', percent: 100 },
    healthCheck: input.healthCheck ?? null,
    rollback: input.rollback ?? { rollbackToVersionId: null, strategy: 'manual', tested: false },
    provenance: input.provenance,
    createdAt: input.createdAt,
    createdBy: input.createdBy,
  };
  validateDeploymentManifest(document);
  return deepFreeze(document);
}

// ---------------------------------------------------------------------------
// 16. UsageEvent
// ---------------------------------------------------------------------------

const usageEventValidator = objectOf({
  schema: literal(AGENT_STUDIO_SCHEMAS.usageEvent),
  schemaVersion: literal(1),
  usageEventId: idOf(ID_PREFIX.usageEvent),
  scope: scopeValidator,
  runId: nullable(idOf(ID_PREFIX.run)),
  attemptId: nullable(idOf(ID_PREFIX.attempt)),
  operationId: nullable(idOf(ID_PREFIX.operation)),
  correlationId: nullable(idOf(ID_PREFIX.correlation)),
  kind: oneOf(['conversation', 'task', 'outcome', 'model', 'tool', 'retry', 'failure', 'compute', 'storage', 'integration', 'support', 'credit'], 'usage kind'),
  quantity: finiteNumber,
  unit: (value, path) => asString(value, path, { min: 1, max: 40, label: 'unit', pattern: /^[a-z][a-z0-9_.-]{0,39}$/ }),
  cost: costValidator,
  occurredAt: isoTime,
  billingPeriod: (value, path) => {
    if (typeof value !== 'string' || !PERIOD_RE.test(value)) fail(ERROR_CODES.INVALID_FORMAT, 'expected a YYYY-MM billing period', path);
    return value;
  },
  idempotencyKey: nonEmpty('idempotencyKey', { max: 200 }),
  agentVersionId: nullable(idOf(ID_PREFIX.agentVersion)),
  toolBindingId: nullable(idOf(ID_PREFIX.toolBinding)),
  modelId: nullable(plainId('modelId')),
  providerId: nullable(plainId('providerId')),
  refundOf: nullable(idOf(ID_PREFIX.usageEvent)),
  evidenceRefs: arrayOf(evidenceRefValidator, { max: 50 }),
});

export function validateUsageEvent(value, path = '$') {
  usageEventValidator(value, path);
  validateCost(value.cost, `${path}.cost`);
  if (value.quantity < 0) fail(ERROR_CODES.OUT_OF_RANGE, 'quantity must be >= 0', `${path}.quantity`);
  if (value.attemptId !== null && value.runId === null) fail(ERROR_CODES.LINK_MISMATCH, 'attemptId requires runId', `${path}.attemptId`);
  if (value.runId !== null && (value.operationId === null || value.correlationId === null)) {
    fail(ERROR_CODES.LINK_MISMATCH, 'run-bound usage requires operationId and correlationId', `${path}.runId`);
  }
  if (value.refundOf !== null && value.kind !== 'credit') {
    fail(ERROR_CODES.POLICY_INCONSISTENT, 'a refund/credit event must use kind "credit"', `${path}.kind`);
  }
  if (value.refundOf === value.usageEventId) fail(ERROR_CODES.LINK_MISMATCH, 'usage event cannot refund itself', `${path}.refundOf`);
  assertPortable(value, path);
  return value;
}

export function createUsageEvent(input = {}) {
  if (!isRecord(input)) fail(ERROR_CODES.INVALID_INPUT, 'createUsageEvent expects an object');
  const document = {
    schema: AGENT_STUDIO_SCHEMAS.usageEvent,
    schemaVersion: 1,
    usageEventId: input.usageEventId,
    scope: input.scope,
    runId: input.runId ?? null,
    attemptId: input.attemptId ?? null,
    operationId: input.operationId ?? null,
    correlationId: input.correlationId ?? null,
    kind: input.kind,
    quantity: input.quantity,
    unit: input.unit,
    cost: input.cost,
    occurredAt: input.occurredAt,
    billingPeriod: input.billingPeriod,
    idempotencyKey: input.idempotencyKey,
    agentVersionId: input.agentVersionId ?? null,
    toolBindingId: input.toolBindingId ?? null,
    modelId: input.modelId ?? null,
    providerId: input.providerId ?? null,
    refundOf: input.refundOf ?? null,
    evidenceRefs: input.evidenceRefs ?? [],
  };
  validateUsageEvent(document);
  return deepFreeze(document);
}

/** Stable idempotency key for usage deduplication: tenant + workspace + idempotencyKey. */
export function usageDedupeKey(event) {
  validateUsageEvent(event);
  return `${event.scope.tenantId}:${event.scope.workspaceId}:${event.idempotencyKey}`;
}

// ---------------------------------------------------------------------------
// Host-local configuration (separate from portability-checked definitions)
// ---------------------------------------------------------------------------

const absolutePathValidator = (value, path) => {
  if (typeof value !== 'string' || value.length < 1 || value.length > 1000) fail(ERROR_CODES.INVALID_FORMAT, 'expected an absolute host path', path);
  if (!(value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value))) fail(ERROR_CODES.INVALID_FORMAT, 'expected an absolute host path', path);
  return value;
};

const hostConfigValidator = objectOf({
  schema: literal(AGENT_STUDIO_SCHEMAS.hostConfig),
  schemaVersion: literal(1),
  hostConfigId: idOf(ID_PREFIX.hostConfig),
  hostId: plainId('hostId'),
  scope: scopeValidator,
  runtime: objectOf({
    adapterId: plainId('runtime adapterId'),
    version: semver,
  }),
  executablePath: nullable(absolutePathValidator),
  workingDirectory: nullable(absolutePathValidator),
  settings: jsonValueValidator,
  environment: arrayOf(objectOf({
    name: (value, path) => asString(value, path, { min: 1, max: 128, label: 'environment name', pattern: /^[A-Za-z_][A-Za-z0-9_]{0,127}$/ }),
    value: opt(text('environment value', { max: 2000 })),
    secretRef: opt(secretRefValidator),
  }), { max: 100 }),
  secretRefs: arrayOf(secretRefValidator, { max: 100 }),
});

export function validateHostConfig(value, path = '$') {
  hostConfigValidator(value, path);
  for (const [index, entry] of value.environment.entries()) {
    const hasValue = 'value' in entry && entry.value !== undefined;
    const hasRef = 'secretRef' in entry && entry.secretRef !== undefined;
    if (hasValue === hasRef) fail(ERROR_CODES.INVALID_INPUT, 'environment entry needs exactly one of value or secretRef', `${path}.environment[${index}]`);
    if (hasValue) assertNoInlineSecret(entry.value, `${path}.environment[${index}].value`);
  }
  assertNoInlineSecret(value.settings, `${path}.settings`);
  uniqueArray(value.secretRefs, `${path}.secretRefs`, 'secretRefs');
  return value;
}

/** Host-local record: machine paths are allowed here, inline secrets never are. */
export function createHostConfig(input = {}) {
  if (!isRecord(input)) fail(ERROR_CODES.INVALID_INPUT, 'createHostConfig expects an object');
  const document = {
    schema: AGENT_STUDIO_SCHEMAS.hostConfig,
    schemaVersion: 1,
    hostConfigId: input.hostConfigId,
    hostId: input.hostId,
    scope: input.scope,
    runtime: input.runtime,
    executablePath: input.executablePath ?? null,
    workingDirectory: input.workingDirectory ?? null,
    settings: input.settings ?? {},
    environment: input.environment ?? [],
    secretRefs: input.secretRefs ?? [],
  };
  validateHostConfig(document);
  return deepFreeze(document);
}

// ---------------------------------------------------------------------------
// Cross-entity validation and Run evidence graph
// ---------------------------------------------------------------------------

export const SCHEMA_VALIDATORS = Object.freeze({
  [AGENT_STUDIO_SCHEMAS.agentDefinition]: validateAgentDefinition,
  [AGENT_STUDIO_SCHEMAS.agentVersion]: validateAgentVersion,
  [AGENT_STUDIO_SCHEMAS.skill]: validateSkill,
  [AGENT_STUDIO_SCHEMAS.toolBinding]: validateToolBinding,
  [AGENT_STUDIO_SCHEMAS.workflow]: validateWorkflow,
  [AGENT_STUDIO_SCHEMAS.team]: validateTeam,
  [AGENT_STUDIO_SCHEMAS.knowledgeSource]: validateKnowledgeSource,
  [AGENT_STUDIO_SCHEMAS.policyDecision]: validatePolicyDecision,
  [AGENT_STUDIO_SCHEMAS.runtimeContext]: validateRuntimeContext,
  [AGENT_STUDIO_SCHEMAS.run]: validateRun,
  [AGENT_STUDIO_SCHEMAS.attempt]: validateAttempt,
  [AGENT_STUDIO_SCHEMAS.toolReceipt]: validateToolReceipt,
  [AGENT_STUDIO_SCHEMAS.evaluation]: validateEvaluation,
  [AGENT_STUDIO_SCHEMAS.approval]: validateApproval,
  [AGENT_STUDIO_SCHEMAS.deploymentManifest]: validateDeploymentManifest,
  [AGENT_STUDIO_SCHEMAS.usageEvent]: validateUsageEvent,
  [AGENT_STUDIO_SCHEMAS.hostConfig]: validateHostConfig,
});

/** Validate any contract document by its schema field. Newer versions fail closed. */
export function validateDocument(document, { expectedSchema = null, expectedVersion = 1 } = {}) {
  if (!isRecord(document)) fail(ERROR_CODES.INVALID_INPUT, 'validateDocument expects an object');
  const validator = SCHEMA_VALIDATORS[document.schema];
  if (!validator) fail(ERROR_CODES.UNKNOWN_SCHEMA, `unknown schema: ${String(document.schema)}`, '$.schema');
  if (expectedSchema !== null && document.schema !== expectedSchema) {
    fail(ERROR_CODES.SCHEMA_MISMATCH, `expected schema ${expectedSchema}`, '$.schema');
  }
  if (document.schemaVersion !== expectedVersion) {
    if (!Number.isSafeInteger(document.schemaVersion)) fail(ERROR_CODES.INVALID_INPUT, 'schemaVersion must be an integer', '$.schemaVersion');
    fail(ERROR_CODES.SCHEMA_VERSION_UNSUPPORTED, `schemaVersion ${document.schemaVersion} is not supported (expected ${expectedVersion})`, '$.schemaVersion', {
      schema: document.schema,
      received: document.schemaVersion,
      supported: expectedVersion,
    });
  }
  validator(document);
  return document;
}

function assertLinkedScope(child, run, path, label) {
  if (!isSameScope(child.scope, run.scope)) {
    fail(ERROR_CODES.SCOPE_MISMATCH, `${label} belongs to a different tenant/workspace than the Run`, path);
  }
}

/**
 * Validate one Run, its single RuntimeContext, and every Attempt, ToolReceipt,
 * Approval, UsageEvent and PolicyDecision linked to it. Every linked record
 * must carry the same scope; every id/operation/correlation link must resolve.
 */
export function validateRunGraph(input) {
  if (!isRecord(input)) fail(ERROR_CODES.INVALID_INPUT, 'validateRunGraph expects an object');
  const { run, runtimeContext } = input;
  validateRun(run);
  validateRuntimeContext(runtimeContext);
  if (runtimeContext.runId !== run.runId) fail(ERROR_CODES.LINK_MISMATCH, 'RuntimeContext.runId must equal Run.runId', '$.runtimeContext.runId');
  assertLinkedScope(runtimeContext, run, '$.runtimeContext.scope', 'RuntimeContext');
  if (runtimeContext.traceId !== run.traceId || runtimeContext.correlationId !== run.correlationId) {
    fail(ERROR_CODES.LINK_MISMATCH, 'RuntimeContext traceId/correlationId must equal the Run values', '$.runtimeContext');
  }
  if (runtimeContext.runtimeContextId !== run.runtimeContextId) fail(ERROR_CODES.LINK_MISMATCH, 'RuntimeContext id must equal Run.runtimeContextId', '$.runtimeContext.runtimeContextId');
  if (runtimeContext.executionOwner.kind !== run.executionOwner.kind
    || runtimeContext.executionOwner.ownerId !== run.executionOwner.ownerId
    || runtimeContext.executionOwner.ownerEpoch !== run.executionOwner.ownerEpoch) {
    fail(ERROR_CODES.EXECUTION_OWNER_CONFLICT, 'Run and RuntimeContext must name the same single execution owner and epoch', '$.runtimeContext.executionOwner');
  }
  if (run.target.kind === 'agent' && runtimeContext.agentVersionId !== run.target.id) {
    fail(ERROR_CODES.LINK_MISMATCH, 'RuntimeContext.agentVersionId must equal an agent Run target', '$.runtimeContext.agentVersionId');
  }

  const attempts = input.attempts ?? [];
  const receipts = input.toolReceipts ?? [];
  const approvals = input.approvals ?? [];
  const usageEvents = input.usageEvents ?? [];
  const decisions = input.policyDecisions ?? [];
  for (const list of [attempts, receipts, approvals, usageEvents, decisions]) if (!Array.isArray(list)) fail(ERROR_CODES.INVALID_INPUT, 'graph collections must be arrays');

  const attemptById = new Map();
  for (const [index, attempt] of attempts.entries()) {
    validateAttempt(attempt);
    const base = `$.attempts[${index}]`;
    assertLinkedScope(attempt, run, `${base}.scope`, 'Attempt');
    if (attempt.runId !== run.runId) fail(ERROR_CODES.LINK_MISMATCH, 'Attempt.runId must equal Run.runId', `${base}.runId`);
    if (attempt.correlationId !== run.correlationId) fail(ERROR_CODES.LINK_MISMATCH, 'Attempt.correlationId must equal the Run correlationId', `${base}.correlationId`);
    if (attempt.traceId !== run.traceId) fail(ERROR_CODES.LINK_MISMATCH, 'Attempt.traceId must equal the Run traceId', `${base}.traceId`);
    if (attempt.runtimeContextId !== run.runtimeContextId) fail(ERROR_CODES.LINK_MISMATCH, 'Attempt.runtimeContextId must equal Run.runtimeContextId', `${base}.runtimeContextId`);
    if (run.target.kind === 'agent' && attempt.agentVersionId !== run.target.id) fail(ERROR_CODES.LINK_MISMATCH, 'Attempt.agentVersionId must equal the Run target', `${base}.agentVersionId`);
    if (attemptById.has(attempt.attemptId)) fail(ERROR_CODES.DUPLICATE_ID, 'duplicate attemptId', `${base}.attemptId`);
    attemptById.set(attempt.attemptId, attempt);
  }
  uniqueArray(attempts.map((attempt) => attempt.attemptNumber), '$.attempts', 'attemptNumber');
  if (run.attemptCount !== attempts.length) fail(ERROR_CODES.LINK_MISMATCH, 'Run.attemptCount must equal the linked Attempt count', '$.attempts');
  if (run.currentAttemptId !== null) {
    const current = attemptById.get(run.currentAttemptId);
    if (!current) fail(ERROR_CODES.LINK_MISMATCH, 'Run.currentAttemptId does not resolve to a linked Attempt', '$.run.currentAttemptId');
    const highest = Math.max(...attempts.map((attempt) => attempt.attemptNumber));
    if (current.attemptNumber !== highest) fail(ERROR_CODES.LINK_MISMATCH, 'Run.currentAttemptId must be the latest attemptNumber', '$.run.currentAttemptId');
  }

  const receiptIds = new Set();
  for (const [index, receipt] of receipts.entries()) {
    validateToolReceipt(receipt);
    const base = `$.toolReceipts[${index}]`;
    assertLinkedScope(receipt, run, `${base}.scope`, 'ToolReceipt');
    if (receipt.runId !== run.runId) fail(ERROR_CODES.LINK_MISMATCH, 'ToolReceipt.runId must equal Run.runId', `${base}.runId`);
    if (receipt.correlationId !== run.correlationId) fail(ERROR_CODES.LINK_MISMATCH, 'ToolReceipt.correlationId must equal the Run correlationId', `${base}.correlationId`);
    const attempt = attemptById.get(receipt.attemptId);
    if (!attempt) fail(ERROR_CODES.LINK_MISMATCH, 'ToolReceipt.attemptId does not resolve to a linked Attempt', `${base}.attemptId`);
    if (receipt.operationId !== attempt.operationId) fail(ERROR_CODES.LINK_MISMATCH, 'ToolReceipt.operationId must equal its Attempt.operationId', `${base}.operationId`);
    if (receiptIds.has(receipt.toolReceiptId)) fail(ERROR_CODES.DUPLICATE_ID, 'duplicate toolReceiptId', `${base}.toolReceiptId`);
    receiptIds.add(receipt.toolReceiptId);
  }

  const approvalIds = new Set();
  for (const [index, approval] of approvals.entries()) {
    validateApproval(approval);
    const base = `$.approvals[${index}]`;
    assertLinkedScope(approval, run, `${base}.scope`, 'Approval');
    if (approval.runId !== run.runId) fail(ERROR_CODES.LINK_MISMATCH, 'Approval.runId must equal Run.runId', `${base}.runId`);
    if (approval.correlationId !== run.correlationId) fail(ERROR_CODES.LINK_MISMATCH, 'Approval.correlationId must equal the Run correlationId', `${base}.correlationId`);
    if (approval.attemptId !== null) {
      const attempt = attemptById.get(approval.attemptId);
      if (!attempt) fail(ERROR_CODES.LINK_MISMATCH, 'Approval.attemptId does not resolve to a linked Attempt', `${base}.attemptId`);
      if (approval.operationId !== attempt.operationId) fail(ERROR_CODES.LINK_MISMATCH, 'Approval.operationId must equal its Attempt.operationId', `${base}.operationId`);
      if (approval.operationDigest !== attempt.operationDigest) fail(ERROR_CODES.APPROVAL_BINDING_MISMATCH, 'Approval.operationDigest must equal its Attempt.operationDigest', `${base}.operationDigest`);
    } else if (approval.operationId !== run.operationId) {
      fail(ERROR_CODES.LINK_MISMATCH, 'a run-level Approval.operationId must equal Run.operationId', `${base}.operationId`);
    }
    if (approvalIds.has(approval.approvalId)) fail(ERROR_CODES.DUPLICATE_ID, 'duplicate approvalId', `${base}.approvalId`);
    approvalIds.add(approval.approvalId);
  }

  const allAttemptOperations = new Set(attempts.map((attempt) => attempt.operationId));
  const usageIds = new Set();
  for (const [index, usage] of usageEvents.entries()) {
    validateUsageEvent(usage);
    const base = `$.usageEvents[${index}]`;
    assertLinkedScope(usage, run, `${base}.scope`, 'UsageEvent');
    if (usage.runId !== run.runId) fail(ERROR_CODES.LINK_MISMATCH, 'UsageEvent.runId must equal Run.runId', `${base}.runId`);
    if (usage.correlationId !== run.correlationId) fail(ERROR_CODES.LINK_MISMATCH, 'UsageEvent.correlationId must equal the Run correlationId', `${base}.correlationId`);
    if (usage.attemptId !== null) {
      const attempt = attemptById.get(usage.attemptId);
      if (!attempt) fail(ERROR_CODES.LINK_MISMATCH, 'UsageEvent.attemptId does not resolve to a linked Attempt', `${base}.attemptId`);
      if (usage.operationId !== attempt.operationId) fail(ERROR_CODES.LINK_MISMATCH, 'UsageEvent.operationId must equal its Attempt.operationId', `${base}.operationId`);
    } else if (usage.operationId !== run.operationId) {
      fail(ERROR_CODES.LINK_MISMATCH, 'a run-level UsageEvent.operationId must equal Run.operationId', `${base}.operationId`);
    }
    if (usageIds.has(usage.usageEventId)) fail(ERROR_CODES.DUPLICATE_ID, 'duplicate usageEventId', `${base}.usageEventId`);
    usageIds.add(usage.usageEventId);
  }

  const decisionIds = new Set();
  for (const [index, decision] of decisions.entries()) {
    validatePolicyDecision(decision);
    const base = `$.policyDecisions[${index}]`;
    assertLinkedScope(decision, run, `${base}.scope`, 'PolicyDecision');
    if (decision.runtimeContextId !== run.runtimeContextId) fail(ERROR_CODES.LINK_MISMATCH, 'PolicyDecision.runtimeContextId must equal Run.runtimeContextId', `${base}.runtimeContextId`);
    if (decision.correlationId !== run.correlationId) fail(ERROR_CODES.LINK_MISMATCH, 'PolicyDecision.correlationId must equal the Run correlationId', `${base}.correlationId`);
    if (decision.operationId !== run.operationId && !allAttemptOperations.has(decision.operationId)) {
      fail(ERROR_CODES.LINK_MISMATCH, 'PolicyDecision.operationId must equal Run.operationId or an Attempt.operationId', `${base}.operationId`);
    }
    if (decisionIds.has(decision.policyDecisionId)) fail(ERROR_CODES.DUPLICATE_ID, 'duplicate policyDecisionId', `${base}.policyDecisionId`);
    decisionIds.add(decision.policyDecisionId);
  }

  return deepFreeze({
    runId: run.runId,
    attempts: attempts.length,
    toolReceipts: receipts.length,
    approvals: approvals.length,
    usageEvents: usageEvents.length,
    policyDecisions: decisions.length,
  });
}

/** Shared validator table: handy for contract tests and future module consumers. */
export const AGENT_STUDIO_VALIDATORS = Object.freeze({
  agentDefinition: validateAgentDefinition,
  agentVersion: validateAgentVersion,
  skill: validateSkill,
  toolBinding: validateToolBinding,
  workflow: validateWorkflow,
  team: validateTeam,
  knowledgeSource: validateKnowledgeSource,
  policyDecision: validatePolicyDecision,
  runtimeContext: validateRuntimeContext,
  run: validateRun,
  attempt: validateAttempt,
  toolReceipt: validateToolReceipt,
  evaluation: validateEvaluation,
  approval: validateApproval,
  deploymentManifest: validateDeploymentManifest,
  usageEvent: validateUsageEvent,
  hostConfig: validateHostConfig,
});
