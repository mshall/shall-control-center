/**
 * V7.1 P0-06 — pure deterministic real provider / agent evidence tier ledger.
 *
 * A data-in/data-out core that records and checks evidence receipts against a
 * seven-rung evidence ladder:
 *
 *   deterministic_module < runtime_fixture < real_local_tool
 *     < authenticated_live_provider < packaged_desktop < physical_device < sustained
 *
 * A receipt is a sealed, frozen record naming the actual provider, model,
 * account alias (never a secret), runtime, revision, a redacted action,
 * artifact hash, evidence hash, reviewer, time, expiry, provenance, scope and
 * the exact source/test/candidate binding. A receipt for a lower tier can
 * never satisfy a criterion that requires a higher tier: a fixture receipt
 * cannot satisfy a live / packaged / physical / sustained criterion, and a
 * local loopback identity provider is not allowed to pose as a live external
 * one.
 *
 * The ledger also verifies an agent handoff: two distinct execution
 * identities backed by their own qualifying receipts, a delivered / accepted
 * handoff over the same artifact, and an approving reviewer who is not one of
 * the agents and who worked in a clean context.
 *
 * Pure-core limits (read them):
 *   - no filesystem, network, database, process, timer or randomness access;
 *     the only import is node:crypto for SHA-256;
 *   - no wall clock — every call needs an injected `now` or `clock()` and
 *     every timestamp is caller data;
 *   - inputs are never mutated and every returned object is deeply frozen;
 *   - hashes are unkeyed SHA-256: tamper-evidence, NOT signatures or
 *     authenticated attestation. Reviewer and agent identities are metadata,
 *     not authenticated accounts. A caller that can fabricate every input can
 *     produce a consistent ledger — this core enforces internal consistency,
 *     tier rules and fail-closed blocking only;
 *   - this module performs no provider call, collects no receipt and writes
 *     nothing. It is NOT runtime wiring and does not claim P0-06 is complete.
 *
 * Directive anchors:
 *   docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md P0-06
 *   docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md §16 (R01/R07/QA-01)
 *   docs/implementation/workstreams/v10-qa01-evidence-gate.md
 *   docs/implementation/workstreams/v71-p006-provider-evidence.md
 */

import { createHash } from 'node:crypto';

export const PROVIDER_EVIDENCE_VERSION = 1;
export const PROVIDER_EVIDENCE_RECEIPT_SCHEMA = 'shall.providerEvidence.receipt.v1';
export const PROVIDER_EVIDENCE_LEDGER_SCHEMA = 'shall.providerEvidence.ledger.v1';
export const PROVIDER_EVIDENCE_HANDOFF_SCHEMA = 'shall.providerEvidence.handoff.v1';
export const PROVIDER_EVIDENCE_HANDOFF_RESULT_SCHEMA = 'shall.providerEvidence.handoffResult.v1';

/** Ascending evidence ladder — index/rank order is the only ordering. */
export const PROVIDER_EVIDENCE_TIERS = Object.freeze([
  'deterministic_module',
  'runtime_fixture',
  'real_local_tool',
  'authenticated_live_provider',
  'packaged_desktop',
  'physical_device',
  'sustained',
]);

export const PROVIDER_EVIDENCE_TIER_RANK = Object.freeze({
  deterministic_module: 0,
  runtime_fixture: 1,
  real_local_tool: 2,
  authenticated_live_provider: 3,
  packaged_desktop: 4,
  physical_device: 5,
  sustained: 6,
});

export const PROVIDER_EVIDENCE_STATUSES = Object.freeze([
  'verified',
  'pending',
  'stale',
  'expired',
  'rejected',
  'invalid',
]);

export const PROVIDER_EVIDENCE_RECEIPT_STATUSES = Object.freeze([
  'valid',
  'expired',
  'stale',
  'rejected',
  'invalid',
]);

export const PROVIDER_EVIDENCE_REVIEW_VERDICTS = Object.freeze(['approved', 'rejected']);
export const PROVIDER_EVIDENCE_IDENTITY_KINDS = Object.freeze(['external', 'loopback', 'stub', 'local', 'fixture']);
export const PROVIDER_EVIDENCE_DEVICE_KINDS = Object.freeze(['physical', 'virtual', 'simulator']);
export const PROVIDER_EVIDENCE_REQUIREMENT_KINDS = Object.freeze(['tier', 'agent_handoff']);

export const PROVIDER_EVIDENCE_BINDING_FIELDS = Object.freeze(['sourceDigest', 'testDigest', 'candidateId']);

export const PROVIDER_EVIDENCE_RECEIPT_KEYS = Object.freeze([
  'schema',
  'version',
  'receiptId',
  'tier',
  'provider',
  'model',
  'accountAlias',
  'runtime',
  'revision',
  'action',
  'artifactHash',
  'evidenceHash',
  'reviewer',
  'observedAt',
  'expiresAt',
  'provenance',
  'scope',
  'binding',
  'agentId',
  'executionId',
  'endpoint',
  'authenticated',
  'identityProvider',
  'package',
  'device',
  'sustained',
  'notes',
  'evidenceRef',
]);

const RECEIPT_BODY_KEYS = Object.freeze(PROVIDER_EVIDENCE_RECEIPT_KEYS.filter((key) => key !== 'evidenceHash'));

const REVIEWER_KEYS = Object.freeze(['id', 'cleanContext', 'verdict', 'reviewedAt', 'notes']);
const PROVENANCE_KEYS = Object.freeze(['source', 'method', 'collectedBy', 'runId', 'host', 'notes']);
const ENDPOINT_KEYS = Object.freeze(['host', 'scheme']);
const IDENTITY_PROVIDER_KEYS = Object.freeze(['id', 'kind']);
const PACKAGE_KEYS = Object.freeze(['buildId', 'digest', 'installed', 'signature']);
const DEVICE_KEYS = Object.freeze(['id', 'kind', 'os', 'arch']);
const SUSTAINED_KEYS = Object.freeze(['windowId', 'startedAt', 'endedAt']);

const HANDOFF_PARTY_KEYS = Object.freeze([
  'agentId',
  'executionId',
  'provider',
  'model',
  'accountAlias',
  'receiptId',
]);
const HANDOFF_REVIEWER_KEYS = Object.freeze(['id', 'cleanContext', 'verdict', 'reviewedAt', 'artifactHash', 'handoffId']);
const HANDOFF_BODY_KEYS = Object.freeze([
  'schema',
  'version',
  'handoffId',
  'tier',
  'scope',
  'from',
  'to',
  'emittedAt',
  'deliveredAt',
  'acceptedAt',
  'artifactHash',
  'delivered',
  'reviewer',
  'binding',
  'notes',
]);
const HANDOFF_KEYS = Object.freeze([...HANDOFF_BODY_KEYS, 'evidenceHash']);

const REQUIREMENT_KEYS = Object.freeze([
  'id',
  'title',
  'kind',
  'tier',
  'provider',
  'model',
  'scope',
  'mandatory',
  'handoffId',
  'minSustainedMs',
  'maxAgeMs',
  'description',
]);

const LEDGER_INPUT_KEYS = Object.freeze(['requirements', 'receipts', 'handoffs', 'binding']);
const HANDOFF_INPUT_KEYS = Object.freeze(['handoff', 'receipts', 'binding']);
const QUERY_FILTER_KEYS = Object.freeze([
  'tier',
  'minTier',
  'provider',
  'model',
  'scope',
  'status',
  'receiptStatus',
  'mandatory',
  'kind',
  'at',
  'expired',
  'expiresBefore',
  'expiresAfter',
]);

const LIVE_RANK = PROVIDER_EVIDENCE_TIER_RANK.authenticated_live_provider;
const PACKAGED_RANK = PROVIDER_EVIDENCE_TIER_RANK.packaged_desktop;
const PHYSICAL_RANK = PROVIDER_EVIDENCE_TIER_RANK.physical_device;
const SUSTAINED_RANK = PROVIDER_EVIDENCE_TIER_RANK.sustained;

const FIXTURE_TIER_NAME = 'runtime_fixture';
const FIXTURE_PROVENANCE_SOURCES = Object.freeze([
  'fixture',
  'runtime_fixture',
  'stub',
  'deterministic',
  'deterministic_module',
  'loopback',
  'synthetic',
  'fake',
  'mock',
  'module_test',
]);

const SECRET_KEY_PATTERN = /(?:^|[-_])(?:api[-_]?key|token|access[-_]?token|refresh[-_]?token|password|passwd|secret|client[-_]?secret|credential|credentials|authorization|cookie)(?:$|[-_])/i;
const SECRET_KEY_COMPACT = new Set([
  'apikey',
  'token',
  'accesstoken',
  'refreshtoken',
  'password',
  'passwd',
  'secret',
  'clientsecret',
  'credential',
  'credentials',
  'authorization',
  'cookie',
]);
const SECRET_VALUE_PATTERNS = Object.freeze([
  /sk-[A-Za-z0-9_-]{20,}/,
  /gh[pousr]_[A-Za-z0-9_]{20,}/,
  /AKIA[0-9A-Z]{16}/,
  /AIza[0-9A-Za-z_-]{30,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /xox[baprs]-[A-Za-z0-9-]{10,}/,
  /Bearer\s+[A-Za-z0-9._-]{20,}/i,
]);

export class ProviderEvidenceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ProviderEvidenceError';
    this.code = code.startsWith('providerEvidence/') ? code : `providerEvidence/${code}`;
  }
}

function fail(code, message) {
  throw new ProviderEvidenceError(code, message);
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
  return String(value).normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

function requireString(value, label, maxLength = 2000) {
  if (typeof value !== 'string') invalid(`${label} must be a non-empty string.`);
  const trimmed = value.trim();
  if (trimmed.length === 0) invalid(`${label} must be a non-empty string.`);
  if (trimmed.length > maxLength) invalid(`${label} exceeds ${maxLength} characters.`);
  return trimmed;
}

function optionalString(value, label, maxLength = 2000) {
  if (value === undefined || value === null) return undefined;
  return requireString(value, label, maxLength);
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

function requireBoolean(value, label) {
  if (typeof value !== 'boolean') invalid(`${label} must be a boolean.`);
  return value;
}

function requireEnum(value, allowed, label) {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    invalid(`${label} must be one of: ${allowed.join(', ')}.`);
  }
  return value;
}

function requireNonNegativeFinite(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    invalid(`${label} must be a non-negative finite number.`);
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

function isSha256Digest(value) {
  return typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value);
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

function resolveNow(options, allowed = ['now', 'clock']) {
  if (options === undefined) options = {};
  if (!isPlainObject(options)) invalid('options must be a plain object.');
  assertAllowedKeys(options, allowed, 'options');
  if (options.now !== undefined) return normalizeTime(options.now, 'options.now');
  if (typeof options.clock === 'function') return normalizeTime(options.clock(), 'options.clock()');
  fail(
    'missing-clock',
    'An injected clock is required: pass options.now or options.clock. This module never reads the wall clock.',
  );
}

/* ------------------------------------------------------------------------- */
/* Secret hygiene                                                            */
/* ------------------------------------------------------------------------- */

function assertNoSecrets(value, label, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'string') {
      for (const pattern of SECRET_VALUE_PATTERNS) {
        if (pattern.test(value)) {
          fail(
            'secret-like-value',
            `${label} contains a value that looks like a credential (${pattern}). Receipts must carry only redacted actions and account aliases.`,
          );
        }
      }
    }
    return;
  }
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoSecrets(item, `${label}[${index}]`, seen));
    seen.delete(value);
    return;
  }
  for (const key of Object.keys(value)) {
    const compact = key.toLowerCase().replace(/[^a-z]/g, '');
    if (SECRET_KEY_PATTERN.test(key) || SECRET_KEY_COMPACT.has(compact)) {
      fail(
        'secret-field-forbidden',
        `${label}.${key}: credential-like fields are forbidden in receipts — record an account alias, not a secret.`,
      );
    }
    assertNoSecrets(value[key], `${label}.${key}`, seen);
  }
  seen.delete(value);
}

/* ------------------------------------------------------------------------- */
/* Binding                                                                   */
/* ------------------------------------------------------------------------- */

function normalizeBinding(value, label = 'binding') {
  requirePlainObject(value, label);
  assertAllowedKeys(value, PROVIDER_EVIDENCE_BINDING_FIELDS, label);
  const out = {};
  for (const field of PROVIDER_EVIDENCE_BINDING_FIELDS) {
    out[field] = requireString(value[field], `${label}.${field}`, 500);
  }
  return out;
}

export function digestProviderBinding(binding) {
  return digestValue(normalizeBinding(binding, 'binding'));
}

/* ------------------------------------------------------------------------- */
/* Receipt normalization / sealing                                            */
/* ------------------------------------------------------------------------- */

function normalizeReviewer(value) {
  requirePlainObject(value, 'receipt.reviewer');
  assertAllowedKeys(value, REVIEWER_KEYS, 'receipt.reviewer');
  const reviewer = {
    id: requireId(value.id, 'receipt.reviewer.id'),
    cleanContext: requireBoolean(value.cleanContext, 'receipt.reviewer.cleanContext'),
    verdict: requireEnum(value.verdict, PROVIDER_EVIDENCE_REVIEW_VERDICTS, 'receipt.reviewer.verdict'),
    reviewedAt: normalizeTime(value.reviewedAt, 'receipt.reviewer.reviewedAt'),
  };
  if (value.notes !== undefined) reviewer.notes = requireString(value.notes, 'receipt.reviewer.notes', 2000);
  return reviewer;
}

function normalizeProvenance(value) {
  requirePlainObject(value, 'receipt.provenance');
  assertAllowedKeys(value, PROVENANCE_KEYS, 'receipt.provenance');
  const provenance = {
    source: requireString(value.source, 'receipt.provenance.source', 200),
    method: requireString(value.method, 'receipt.provenance.method', 200),
    collectedBy: requireString(value.collectedBy, 'receipt.provenance.collectedBy', 200),
  };
  if (value.runId !== undefined) provenance.runId = requireString(value.runId, 'receipt.provenance.runId', 200);
  if (value.host !== undefined) provenance.host = requireString(value.host, 'receipt.provenance.host', 200);
  if (value.notes !== undefined) provenance.notes = requireString(value.notes, 'receipt.provenance.notes', 2000);
  return provenance;
}

function normalizeEndpoint(value) {
  requirePlainObject(value, 'receipt.endpoint');
  assertAllowedKeys(value, ENDPOINT_KEYS, 'receipt.endpoint');
  const endpoint = { host: requireString(value.host, 'receipt.endpoint.host', 300).toLowerCase() };
  if (value.scheme !== undefined) {
    endpoint.scheme = requireEnum(value.scheme, ['https', 'http'], 'receipt.endpoint.scheme');
  }
  return endpoint;
}

function normalizeIdentityProvider(value) {
  requirePlainObject(value, 'receipt.identityProvider');
  assertAllowedKeys(value, IDENTITY_PROVIDER_KEYS, 'receipt.identityProvider');
  return {
    id: requireString(value.id, 'receipt.identityProvider.id', 200),
    kind: requireEnum(value.kind, PROVIDER_EVIDENCE_IDENTITY_KINDS, 'receipt.identityProvider.kind'),
  };
}

function normalizePackage(value) {
  requirePlainObject(value, 'receipt.package');
  assertAllowedKeys(value, PACKAGE_KEYS, 'receipt.package');
  const pkg = {
    buildId: requireString(value.buildId, 'receipt.package.buildId', 200),
    digest: requireString(value.digest, 'receipt.package.digest', 200),
    installed: requireBoolean(value.installed, 'receipt.package.installed'),
  };
  if (value.signature !== undefined) pkg.signature = requireString(value.signature, 'receipt.package.signature', 500);
  return pkg;
}

function normalizeDevice(value) {
  requirePlainObject(value, 'receipt.device');
  assertAllowedKeys(value, DEVICE_KEYS, 'receipt.device');
  const device = {
    id: requireString(value.id, 'receipt.device.id', 200),
    kind: requireEnum(value.kind, PROVIDER_EVIDENCE_DEVICE_KINDS, 'receipt.device.kind'),
  };
  if (value.os !== undefined) device.os = requireString(value.os, 'receipt.device.os', 100);
  if (value.arch !== undefined) device.arch = requireString(value.arch, 'receipt.device.arch', 100);
  return device;
}

function normalizeSustained(value) {
  requirePlainObject(value, 'receipt.sustained');
  assertAllowedKeys(value, SUSTAINED_KEYS, 'receipt.sustained');
  return {
    windowId: requireString(value.windowId, 'receipt.sustained.windowId', 200),
    startedAt: normalizeTime(value.startedAt, 'receipt.sustained.startedAt'),
    endedAt: normalizeTime(value.endedAt, 'receipt.sustained.endedAt'),
  };
}

function normalizeReceiptBody(raw) {
  requirePlainObject(raw, 'receipt');
  assertAllowedKeys(raw, RECEIPT_BODY_KEYS, 'receipt');
  assertNoSecrets(raw, 'receipt');
  if (raw.schema !== undefined && raw.schema !== PROVIDER_EVIDENCE_RECEIPT_SCHEMA) {
    invalid(`receipt.schema must be "${PROVIDER_EVIDENCE_RECEIPT_SCHEMA}".`);
  }
  if (raw.version !== undefined && raw.version !== PROVIDER_EVIDENCE_VERSION) {
    invalid(`receipt.version must be ${PROVIDER_EVIDENCE_VERSION}.`);
  }
  const body = {
    schema: PROVIDER_EVIDENCE_RECEIPT_SCHEMA,
    version: PROVIDER_EVIDENCE_VERSION,
    receiptId: requireId(raw.receiptId, 'receipt.receiptId'),
    tier: requireEnum(raw.tier, PROVIDER_EVIDENCE_TIERS, 'receipt.tier'),
    provider: requireString(raw.provider, 'receipt.provider', 200),
    model: requireString(raw.model, 'receipt.model', 200),
    accountAlias: requireString(raw.accountAlias, 'receipt.accountAlias', 200),
    runtime: requireString(raw.runtime, 'receipt.runtime', 300),
    revision: requireString(raw.revision, 'receipt.revision', 200),
    action: requireString(raw.action, 'receipt.action', 500),
    artifactHash: requireString(raw.artifactHash, 'receipt.artifactHash', 200),
    reviewer: normalizeReviewer(raw.reviewer),
    observedAt: normalizeTime(raw.observedAt, 'receipt.observedAt'),
    expiresAt: normalizeTime(raw.expiresAt, 'receipt.expiresAt'),
    provenance: normalizeProvenance(raw.provenance),
    scope: requireString(raw.scope, 'receipt.scope', 300),
    binding: normalizeBinding(raw.binding, 'receipt.binding'),
  };
  if (body.expiresAt <= body.observedAt) invalid('receipt.expiresAt must be strictly after receipt.observedAt.');
  const agentId = optionalString(raw.agentId, 'receipt.agentId', 200);
  if (agentId !== undefined) body.agentId = agentId;
  const executionId = optionalString(raw.executionId, 'receipt.executionId', 200);
  if (executionId !== undefined) body.executionId = executionId;
  if (raw.endpoint !== undefined) body.endpoint = normalizeEndpoint(raw.endpoint);
  if (raw.authenticated !== undefined) body.authenticated = requireBoolean(raw.authenticated, 'receipt.authenticated');
  if (raw.identityProvider !== undefined) body.identityProvider = normalizeIdentityProvider(raw.identityProvider);
  if (raw.package !== undefined) body.package = normalizePackage(raw.package);
  if (raw.device !== undefined) body.device = normalizeDevice(raw.device);
  if (raw.sustained !== undefined) body.sustained = normalizeSustained(raw.sustained);
  if (raw.notes !== undefined) body.notes = requireString(raw.notes, 'receipt.notes', 2000);
  if (raw.evidenceRef !== undefined) body.evidenceRef = requireString(raw.evidenceRef, 'receipt.evidenceRef', 1000);
  return body;
}

function normalizeSealedReceipt(raw) {
  requirePlainObject(raw, 'receipt');
  assertAllowedKeys(raw, PROVIDER_EVIDENCE_RECEIPT_KEYS, 'receipt');
  if (raw.schema !== PROVIDER_EVIDENCE_RECEIPT_SCHEMA) {
    invalid(`receipt.schema must be "${PROVIDER_EVIDENCE_RECEIPT_SCHEMA}".`);
  }
  if (raw.version !== PROVIDER_EVIDENCE_VERSION) invalid(`receipt.version must be ${PROVIDER_EVIDENCE_VERSION}.`);
  const evidenceHash = requireString(raw.evidenceHash, 'receipt.evidenceHash', 200);
  const { evidenceHash: _ignored, ...rest } = raw;
  const body = normalizeReceiptBody(rest);
  return { body, evidenceHash };
}

/**
 * Seal a receipt: normalize every field, then append the evidence hash over
 * the canonical JSON of the normalized body (everything except evidenceHash).
 * Returns a deeply frozen receipt. Input is never mutated.
 */
export function sealProviderReceipt(input, options = {}) {
  const now = resolveNow(options);
  requirePlainObject(input, 'receipt input');
  if (Object.prototype.hasOwnProperty.call(input, 'evidenceHash')) {
    fail('seal-input-has-evidence-hash', 'sealProviderReceipt computes evidenceHash itself; do not supply one.');
  }
  const candidate = { ...input };
  if (candidate.schema === undefined) candidate.schema = PROVIDER_EVIDENCE_RECEIPT_SCHEMA;
  if (candidate.version === undefined) candidate.version = PROVIDER_EVIDENCE_VERSION;
  if (candidate.observedAt === undefined) candidate.observedAt = now;
  const body = normalizeReceiptBody(candidate);
  if (body.observedAt > now) {
    fail('observed-in-future', 'receipt.observedAt cannot be later than the injected clock at seal time.');
  }
  const evidenceHash = digestValue(body);
  return deepFreeze({ ...body, evidenceHash });
}

/** Digest of a receipt over everything except its evidenceHash field. */
export function digestProviderReceipt(receipt) {
  requirePlainObject(receipt, 'receipt');
  const { evidenceHash: _ignored, ...body } = receipt;
  return digestValue(body);
}

/* ------------------------------------------------------------------------- */
/* Tier qualification                                                        */
/* ------------------------------------------------------------------------- */

function isNonExternalHost(host) {
  let value = String(host).toLowerCase().trim();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    value = end === -1 ? value.slice(1) : value.slice(1, end);
  } else if (value.split(':').length === 2) {
    // Strip a trailing :port for IPv4 / hostnames but keep bare IPv6 intact.
    value = value.split(':')[0];
  }
  if (value === 'localhost' || value === '::1' || value === '0.0.0.0' || value === '::') return true;
  if (value.endsWith('.localhost') || value.endsWith('.local')) return true;
  if (value === 'host.docker.internal') return true;
  if (/^127\./.test(value)) return true;
  if (/^10\./.test(value)) return true;
  if (/^192\.168\./.test(value)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(value)) return true;
  if (value.startsWith('::ffff:127.')) return true;
  return false;
}

function isNonExternalProviderName(provider) {
  const value = String(provider).toLowerCase().trim();
  return /(^|[-_.:/\s])(stub|fake|mock|fixture|deterministic|loopback|simulator|simulated|dummy|local|synthetic)([-_.:/\s]|$)/.test(
    value,
  );
}

function isFixtureProvenanceSource(source) {
  return FIXTURE_PROVENANCE_SOURCES.includes(String(source).toLowerCase().trim());
}

function issue(code, reason, remedy) {
  return { code, reason, remedy };
}

const REJECT_CODES = new Set(['evidence_hash_mismatch', 'reviewer_rejected', 'self_review_rejected']);

function deriveReceiptStatus(issues) {
  const codes = new Set(issues.map((item) => item.code));
  for (const code of REJECT_CODES) if (codes.has(code)) return 'rejected';
  if (codes.has('binding_mismatch')) return 'stale';
  if (codes.has('expired')) return 'expired';
  return issues.length > 0 ? 'invalid' : 'valid';
}

function emptyReceiptResult(raw, error) {
  const pick = (key, max = 300) => (raw && typeof raw[key] === 'string' ? raw[key].slice(0, max) : null);
  return {
    receiptId: pick('receiptId', 200),
    tier: pick('tier', 100),
    provider: pick('provider', 200),
    model: pick('model', 200),
    accountAlias: pick('accountAlias', 200),
    runtime: pick('runtime', 300),
    revision: pick('revision', 200),
    scope: pick('scope', 300),
    observedAt: raw && typeof raw.observedAt === 'number' ? raw.observedAt : null,
    expiresAt: raw && typeof raw.expiresAt === 'number' ? raw.expiresAt : null,
    artifactHash: pick('artifactHash', 200),
    sustainedElapsedMs: null,
    ok: false,
    valid: false,
    status: 'invalid',
    reasonCodes: ['invalid_input'],
    issues: [
      issue(
        'invalid_input',
        `Receipt is not a valid sealed receipt: ${error instanceof Error ? error.message : String(error)}`,
        'Re-create the receipt with sealProviderReceipt using the documented fields and the injected clock.',
      ),
    ],
  };
}

/**
 * Validate one sealed receipt against the injected clock, an optional exact
 * binding and an optional sustained-window minimum. Never throws for a bad
 * receipt (bad options still throw): returns `{ ok, valid, status, issues }`.
 */
export function validateProviderReceipt(receipt, options = {}) {
  const now = resolveNow(options, ['now', 'clock', 'binding', 'minSustainedMs']);
  const expectedBinding =
    options.binding === undefined ? null : normalizeBinding(options.binding, 'options.binding');
  const minSustainedMs =
    options.minSustainedMs === undefined ? 0 : requireNonNegativeFinite(options.minSustainedMs, 'options.minSustainedMs');

  let normalized;
  try {
    normalized = normalizeSealedReceipt(receipt);
  } catch (error) {
    if (!(error instanceof ProviderEvidenceError)) throw error;
    return deepFreeze(emptyReceiptResult(receipt, error));
  }
  const { body, evidenceHash } = normalized;
  const issues = [];

  if (digestValue(body) !== evidenceHash) {
    issues.push(
      issue(
        'evidence_hash_mismatch',
        'Receipt content no longer matches its evidenceHash (tampered or forged receipt).',
        'Reject this receipt; re-create it from the original observed evidence with sealProviderReceipt.',
      ),
    );
  }
  if (!isSha256Digest(body.artifactHash)) {
    issues.push(
      issue(
        'artifact_hash_invalid',
        'artifactHash is not a sha256:<64 hex> digest.',
        'Record the SHA-256 artifact digest produced by the real artifact.',
      ),
    );
  }
  if (body.observedAt > now) {
    issues.push(
      issue('observed_in_future', 'Receipt observedAt is later than the injected clock.', 'Use the real observation time.'),
    );
  }
  if (now >= body.expiresAt) {
    issues.push(
      issue(
        'expired',
        'Receipt has expired at the injected clock (now >= expiresAt).',
        'Recollect fresh evidence for the current candidate and issue a new receipt with a new expiry.',
      ),
    );
  }

  const reviewer = body.reviewer;
  if (reviewer.verdict !== 'approved') {
    issues.push(
      issue('reviewer_rejected', 'Reviewer verdict is not approved.', 'Resolve the review findings, then re-review.'),
    );
  }
  if (reviewer.cleanContext !== true) {
    issues.push(
      issue(
        'reviewer_not_clean_context',
        'Reviewer cleanContext flag is not true.',
        'Have an independent reviewer in a clean context review the evidence and set cleanContext: true.',
      ),
    );
  }
  const reviewerKey = normalizeIdentity(reviewer.id);
  if (
    (body.agentId !== undefined && normalizeIdentity(body.agentId) === reviewerKey) ||
    (body.executionId !== undefined && normalizeIdentity(body.executionId) === reviewerKey)
  ) {
    issues.push(
      issue(
        'self_review_rejected',
        'Reviewer identity equals the executing agent/execution identity (self-review is not independent).',
        'Use a different reviewer identity that did not execute the work; do not self-approve.',
      ),
    );
  }
  if (reviewer.reviewedAt < body.observedAt) {
    issues.push(
      issue('reviewed_before_observed', 'Reviewer reviewedAt is earlier than the receipt observedAt.', 'Record the real review time after observation.'),
    );
  }
  if (reviewer.reviewedAt > now) {
    issues.push(issue('reviewed_in_future', 'Reviewer reviewedAt is later than the injected clock.', 'Use the real review time.'));
  }
  if (expectedBinding !== null) {
    const mismatched = PROVIDER_EVIDENCE_BINDING_FIELDS.filter((field) => body.binding[field] !== expectedBinding[field]);
    if (mismatched.length > 0) {
      issues.push(
        issue(
          'binding_mismatch',
          `Receipt binding differs from the current candidate on: ${mismatched.join(', ')}.`,
          'Rerun against the exact current source/test/candidate and seal a new receipt for that binding.',
        ),
      );
    }
  }

  const rank = PROVIDER_EVIDENCE_TIER_RANK[body.tier];

  if (rank >= LIVE_RANK) {
    if (body.authenticated !== true) {
      issues.push(
        issue('not_authenticated', 'Live provider receipt is not marked authenticated: true.', 'Complete the authenticated provider flow and record the real account alias.'),
      );
    }
    if (body.identityProvider === undefined) {
      issues.push(
        issue('identity_provider_missing', 'Live provider receipt has no identityProvider.', 'Record the external identity provider that issued the authenticated identity.'),
      );
    } else if (body.identityProvider.kind !== 'external') {
      issues.push(
        issue(
          body.identityProvider.kind === 'loopback' ? 'loopback_identity_not_external' : 'identity_provider_not_external',
          `Identity provider kind "${body.identityProvider.kind}" is not external — a local loopback/stub identity is not a live external provider.`,
          'Authenticate through a real external identity provider; loopback fixtures only count as runtime_fixture.',
        ),
      );
    }
    if (body.endpoint === undefined) {
      issues.push(
        issue('endpoint_missing', 'Live provider receipt has no provider endpoint.', 'Record the real external provider endpoint host and scheme.'),
      );
    } else {
      if (body.endpoint.scheme !== 'https') {
        issues.push(issue('insecure_endpoint', 'Live provider endpoint scheme is not https.', 'Use the provider HTTPS endpoint.'));
      }
      if (isNonExternalHost(body.endpoint.host)) {
        issues.push(
          issue(
            'non_external_endpoint',
            `Provider endpoint host "${body.endpoint.host}" is loopback/private — not a live external provider.`,
            'Use the real external provider endpoint; local/loopback endpoints do not count as live.',
          ),
        );
      }
    }
    if (isNonExternalProviderName(body.provider)) {
      issues.push(
        issue(
          'stub_provider_not_external',
          `Provider name "${body.provider}" denotes a local/stub/fixture provider, not a live external provider.`,
          'Record the actual external provider name; stubs and loopback IdPs never count as live.',
        ),
      );
    }
    if (isFixtureProvenanceSource(body.provenance.source)) {
      issues.push(
        issue(
          'fixture_provenance_not_live',
          `Provenance source "${body.provenance.source}" is fixture/deterministic evidence, not a live provider call.`,
          'Collect real authenticated provider evidence; fixture provenance cannot be upgraded to a live tier.',
        ),
      );
    }
  }

  if (rank >= PACKAGED_RANK) {
    if (body.package === undefined) {
      issues.push(
        issue('package_evidence_missing', 'Packaged desktop receipt has no package evidence.', 'Record the installed build id, its SHA-256 digest and installed: true.'),
      );
    } else {
      if (body.package.installed !== true) {
        issues.push(issue('package_not_installed', 'Package evidence does not show installed: true.', 'Run and record evidence from the installed packaged app.'));
      }
      if (!isSha256Digest(body.package.digest)) {
        issues.push(issue('package_digest_invalid', 'package.digest is not a sha256:<64 hex> digest.', 'Record the SHA-256 digest of the installed package.'));
      }
    }
  }

  if (rank >= PHYSICAL_RANK) {
    if (body.device === undefined) {
      issues.push(
        issue('device_evidence_missing', 'Physical-device receipt has no device evidence.', 'Record the physical device id and kind.'),
      );
    } else if (body.device.kind !== 'physical') {
      issues.push(
        issue('device_not_physical', `Device kind "${body.device.kind}" is not a physical device.`, 'Run on a real physical device; virtual devices and simulators do not count.'),
      );
    }
  }

  let sustainedElapsedMs = null;
  if (rank >= SUSTAINED_RANK) {
    if (body.sustained === undefined) {
      issues.push(
        issue('sustained_window_missing', 'Sustained receipt has no elapsed window evidence.', 'Record windowId, startedAt and endedAt for a real elapsed window.'),
      );
    } else {
      sustainedElapsedMs = body.sustained.endedAt - body.sustained.startedAt;
      if (sustainedElapsedMs <= 0) {
        issues.push(issue('sustained_window_invalid', 'Sustained window endedAt must be after startedAt.', 'Record real elapsed time; never compress or restart the clock.'));
      } else if (body.sustained.endedAt > body.observedAt) {
        issues.push(
          issue('sustained_window_after_observation', 'Sustained window ends after the receipt observedAt.', 'Observe the receipt after the window actually completed.'),
        );
      } else if (sustainedElapsedMs < minSustainedMs) {
        issues.push(
          issue(
            'sustained_window_too_short',
            `Sustained window is ${sustainedElapsedMs}ms, shorter than the required ${minSustainedMs}ms.`,
            'Keep the real workload running for the full required window.',
          ),
        );
      }
    }
  }

  const ok = issues.length === 0;
  const status = deriveReceiptStatus(issues);
  return deepFreeze({
    receiptId: body.receiptId,
    tier: body.tier,
    provider: body.provider,
    model: body.model,
    accountAlias: body.accountAlias,
    runtime: body.runtime,
    revision: body.revision,
    scope: body.scope,
    observedAt: body.observedAt,
    expiresAt: body.expiresAt,
    artifactHash: body.artifactHash,
    agentId: body.agentId ?? null,
    executionId: body.executionId ?? null,
    reviewerId: body.reviewer.id,
    sustainedElapsedMs,
    ok,
    valid: ok,
    status,
    reasonCodes: issues.map((item) => item.code),
    issues,
  });
}

/* ------------------------------------------------------------------------- */
/* Handoff normalization, sealing and verification                          */
/* ------------------------------------------------------------------------- */

function normalizeHandoffParty(value, label) {
  requirePlainObject(value, label);
  assertAllowedKeys(value, HANDOFF_PARTY_KEYS, label);
  return {
    agentId: requireId(value.agentId, `${label}.agentId`),
    executionId: requireId(value.executionId, `${label}.executionId`),
    provider: requireString(value.provider, `${label}.provider`, 200),
    model: requireString(value.model, `${label}.model`, 200),
    accountAlias: requireString(value.accountAlias, `${label}.accountAlias`, 200),
    receiptId: requireId(value.receiptId, `${label}.receiptId`),
  };
}

function normalizeHandoffReviewer(value) {
  requirePlainObject(value, 'handoff.reviewer');
  assertAllowedKeys(value, HANDOFF_REVIEWER_KEYS, 'handoff.reviewer');
  return {
    id: requireId(value.id, 'handoff.reviewer.id'),
    cleanContext: requireBoolean(value.cleanContext, 'handoff.reviewer.cleanContext'),
    verdict: requireEnum(value.verdict, PROVIDER_EVIDENCE_REVIEW_VERDICTS, 'handoff.reviewer.verdict'),
    reviewedAt: normalizeTime(value.reviewedAt, 'handoff.reviewer.reviewedAt'),
    artifactHash: requireString(value.artifactHash, 'handoff.reviewer.artifactHash', 200),
    handoffId: requireId(value.handoffId, 'handoff.reviewer.handoffId'),
  };
}

function normalizeHandoffBody(raw) {
  requirePlainObject(raw, 'handoff');
  assertAllowedKeys(raw, HANDOFF_BODY_KEYS, 'handoff');
  assertNoSecrets(raw, 'handoff');
  if (raw.schema !== undefined && raw.schema !== PROVIDER_EVIDENCE_HANDOFF_SCHEMA) {
    invalid(`handoff.schema must be "${PROVIDER_EVIDENCE_HANDOFF_SCHEMA}".`);
  }
  if (raw.version !== undefined && raw.version !== PROVIDER_EVIDENCE_VERSION) {
    invalid(`handoff.version must be ${PROVIDER_EVIDENCE_VERSION}.`);
  }
  const body = {
    schema: PROVIDER_EVIDENCE_HANDOFF_SCHEMA,
    version: PROVIDER_EVIDENCE_VERSION,
    handoffId: requireId(raw.handoffId, 'handoff.handoffId'),
    tier: requireEnum(raw.tier, PROVIDER_EVIDENCE_TIERS, 'handoff.tier'),
    scope: requireString(raw.scope, 'handoff.scope', 300),
    from: normalizeHandoffParty(raw.from, 'handoff.from'),
    to: normalizeHandoffParty(raw.to, 'handoff.to'),
    emittedAt: normalizeTime(raw.emittedAt, 'handoff.emittedAt'),
    deliveredAt: normalizeTime(raw.deliveredAt, 'handoff.deliveredAt'),
    acceptedAt: normalizeTime(raw.acceptedAt, 'handoff.acceptedAt'),
    artifactHash: requireString(raw.artifactHash, 'handoff.artifactHash', 200),
    delivered: requireBoolean(raw.delivered, 'handoff.delivered'),
    reviewer: normalizeHandoffReviewer(raw.reviewer),
    binding: normalizeBinding(raw.binding, 'handoff.binding'),
  };
  if (raw.notes !== undefined) body.notes = requireString(raw.notes, 'handoff.notes', 2000);
  return body;
}

export function sealAgentHandoff(input, options = {}) {
  const now = resolveNow(options);
  requirePlainObject(input, 'handoff input');
  if (Object.prototype.hasOwnProperty.call(input, 'evidenceHash')) {
    fail('seal-input-has-evidence-hash', 'sealAgentHandoff computes evidenceHash itself; do not supply one.');
  }
  const candidate = { ...input };
  if (candidate.schema === undefined) candidate.schema = PROVIDER_EVIDENCE_HANDOFF_SCHEMA;
  if (candidate.version === undefined) candidate.version = PROVIDER_EVIDENCE_VERSION;
  const body = normalizeHandoffBody(candidate);
  if (body.acceptedAt > now) {
    fail('accepted-in-future', 'handoff.acceptedAt cannot be later than the injected clock at seal time.');
  }
  const evidenceHash = digestValue(body);
  return deepFreeze({ ...body, evidenceHash });
}

export function digestAgentHandoff(handoff) {
  requirePlainObject(handoff, 'handoff');
  const { evidenceHash: _ignored, ...body } = handoff;
  return digestValue(body);
}

function emptyHandoffResult(error) {
  return {
    schema: PROVIDER_EVIDENCE_HANDOFF_RESULT_SCHEMA,
    handoffId: null,
    tier: null,
    scope: null,
    verified: false,
    status: 'invalid',
    checks: [],
    reasonCodes: ['invalid_handoff'],
    issues: [
      issue(
        'invalid_handoff',
        `Handoff is not a valid sealed handoff: ${error instanceof Error ? error.message : String(error)}`,
        'Create the handoff with sealAgentHandoff and the documented fields.',
      ),
    ],
    fromAgentId: null,
    toAgentId: null,
    fromProvider: null,
    toProvider: null,
    fromModel: null,
    toModel: null,
    reviewerId: null,
    artifactHash: null,
  };
}

function addCheck(checks, id, ok) {
  checks.push({ id, ok });
}

/**
 * Verify a handoff: two distinct real agents' execution identities, an
 * actually delivered and accepted handoff over the same artifact, and an
 * approving independent reviewer in a clean context.
 *
 * input: { handoff, receipts, binding }
 */
export function verifyAgentHandoff(input, options = {}) {
  const now = resolveNow(options);
  requirePlainObject(input, 'handoff input');
  assertAllowedKeys(input, HANDOFF_INPUT_KEYS, 'handoff input');
  const binding = normalizeBinding(input.binding, 'handoff input.binding');
  const receipts = input.receipts === undefined ? [] : requireArray(input.receipts, 'handoff input.receipts');

  let normalized;
  try {
    requirePlainObject(input.handoff, 'handoff');
    assertAllowedKeys(input.handoff, HANDOFF_KEYS, 'handoff');
    if (input.handoff.schema !== PROVIDER_EVIDENCE_HANDOFF_SCHEMA) invalid('handoff.schema is not a handoff schema.');
    if (input.handoff.version !== PROVIDER_EVIDENCE_VERSION) invalid('handoff.version is not supported.');
    const evidenceHash = requireString(input.handoff.evidenceHash, 'handoff.evidenceHash', 200);
    const { evidenceHash: _ignored, ...rest } = input.handoff;
    const body = normalizeHandoffBody(rest);
    normalized = { body, evidenceHash };
  } catch (error) {
    if (!(error instanceof ProviderEvidenceError)) throw error;
    return deepFreeze(emptyHandoffResult(error));
  }

  const { body, evidenceHash } = normalized;
  const issues = [];
  const checks = [];
  const add = (code, reason, remedy) => issues.push(issue(code, reason, remedy));

  const hashOk = digestValue(body) === evidenceHash;
  addCheck(checks, 'handoff_integrity', hashOk);
  if (!hashOk) {
    add('evidence_hash_mismatch', 'Handoff content no longer matches its evidenceHash.', 'Reject this handoff and re-create it from the original observation.');
  }

  const mismatchedFields = PROVIDER_EVIDENCE_BINDING_FIELDS.filter((field) => body.binding[field] !== binding[field]);
  const bindingOk = mismatchedFields.length === 0;
  addCheck(checks, 'handoff_binding', bindingOk);
  if (!bindingOk) {
    add('binding_mismatch', `Handoff binding differs from the current candidate on: ${mismatchedFields.join(', ')}.`, 'Rerun the handoff against this exact candidate and re-seal.');
  }

  const deliveredOk = body.delivered === true;
  addCheck(checks, 'handoff_delivered', deliveredOk);
  if (!deliveredOk) add('handoff_not_delivered', 'Handoff was not delivered (delivered !== true).', 'Record an actual delivered handoff, not a planned one.');

  const timeOrderOk =
    body.emittedAt <= body.deliveredAt && body.deliveredAt <= body.acceptedAt && body.acceptedAt <= now;
  addCheck(checks, 'handoff_time_order', timeOrderOk);
  if (!timeOrderOk) {
    add('handoff_time_order', 'Handoff needs emittedAt <= deliveredAt <= acceptedAt <= now.', 'Record the real ordered handoff timestamps.');
  }

  const fromKey = normalizeIdentity(body.from.agentId);
  const toKey = normalizeIdentity(body.to.agentId);
  const agentsDistinct = fromKey !== toKey;
  addCheck(checks, 'distinct_agent_identity', agentsDistinct);
  if (!agentsDistinct) add('agents_not_distinct', 'from.agentId and to.agentId are the same identity.', 'Use two distinct real agents.');
  const fromExec = normalizeIdentity(body.from.executionId);
  const toExec = normalizeIdentity(body.to.executionId);
  const execDistinct = fromExec !== toExec;
  addCheck(checks, 'distinct_execution_identity', execDistinct);
  if (!execDistinct) {
    add('execution_identities_not_distinct', 'from.executionId and to.executionId are the same execution identity.', 'Record two genuinely distinct executions for the two real agents.');
  }

  const receiptByIndex = new Map();
  for (const raw of receipts) {
    const result = validateProviderReceipt(raw, { now, binding });
    let normalizedReceipt = null;
    if (result.ok) {
      try {
        normalizedReceipt = normalizeSealedReceipt(raw).body;
      } catch {
        normalizedReceipt = null;
      }
    }
    if (result.receiptId !== null) receiptByIndex.set(result.receiptId, { result, normalizedReceipt });
  }

  let receiptsOk = true;
  const parties = [
    ['from', body.from],
    ['to', body.to],
  ];
  for (const [side, party] of parties) {
    const entry = receiptByIndex.get(party.receiptId);
    if (!entry) {
      receiptsOk = false;
      add('receipt_missing', `${side}.receiptId "${party.receiptId}" does not resolve to a supplied receipt.`, 'Supply the sealed receipt for that execution.');
      continue;
    }
    if (!entry.result.ok) {
      receiptsOk = false;
      add(
        'receipt_not_valid',
        `${side} receipt "${party.receiptId}" is not valid (${entry.result.reasonCodes.join(', ')}).`,
        'Resolve the receipt findings before relying on the handoff.',
      );
    }
    const requiredRank = PROVIDER_EVIDENCE_TIER_RANK[body.tier];
    const receiptRank = PROVIDER_EVIDENCE_TIER_RANK[entry.result.tier];
    if (entry.result.tier === null || receiptRank < requiredRank) {
      receiptsOk = false;
      add('receipt_tier_below_required', `${side} receipt tier is below the handoff tier "${body.tier}".`, 'Provide evidence at the required tier from a real agent.');
    }
    const r = entry.normalizedReceipt;
    if (r === null) {
      receiptsOk = false;
      continue;
    }
    const mismatches = [];
    if (r.agentId !== party.agentId) mismatches.push('agentId');
    if (r.executionId !== party.executionId) mismatches.push('executionId');
    if (normalizeIdentity(r.provider) !== normalizeIdentity(party.provider)) mismatches.push('provider');
    if (normalizeIdentity(r.model) !== normalizeIdentity(party.model)) mismatches.push('model');
    if (normalizeIdentity(r.accountAlias) !== normalizeIdentity(party.accountAlias)) mismatches.push('accountAlias');
    if (r.artifactHash !== body.artifactHash) mismatches.push('artifactHash');
    if (mismatches.length > 0) {
      receiptsOk = false;
      add('receipt_party_mismatch', `${side} receipt does not match the handoff party on: ${mismatches.join(', ')}.`, 'Bind the handoff to the receipts of the actual agents and artifact.');
    }
  }
  addCheck(checks, 'executor_receipts_verified', receiptsOk);

  const reviewer = body.reviewer;
  const agentKeys = new Set([
    fromKey,
    toKey,
    fromExec,
    toExec,
    normalizeIdentity(body.from.accountAlias),
    normalizeIdentity(body.to.accountAlias),
  ]);
  const reviewerDistinct = !agentKeys.has(normalizeIdentity(reviewer.id));
  addCheck(checks, 'reviewer_distinct', reviewerDistinct);
  if (!reviewerDistinct) {
    add('self_review_rejected', 'Reviewer identity equals an executing agent or execution identity.', 'Use an independent reviewer who did not execute the work.');
  }
  const reviewerClean = reviewer.cleanContext === true;
  addCheck(checks, 'reviewer_clean_context', reviewerClean);
  if (!reviewerClean) add('reviewer_not_clean_context', 'Reviewer cleanContext flag is not true.', 'Review in a clean context and set cleanContext: true.');
  const reviewerApproved = reviewer.verdict === 'approved';
  addCheck(checks, 'reviewer_approved', reviewerApproved);
  if (!reviewerApproved) add('reviewer_rejected', 'Reviewer verdict is not approved.', 'Resolve the review findings, then re-review.');
  const reviewerBindingOk = reviewer.artifactHash === body.artifactHash && reviewer.handoffId === body.handoffId;
  addCheck(checks, 'reviewer_binding', reviewerBindingOk);
  if (!reviewerBindingOk) {
    add('reviewer_subject_mismatch', 'Reviewer must bind to this exact handoffId and artifactHash.', 'Re-review this exact handoff and artifact.');
  }
  const reviewerTimeOk = reviewer.reviewedAt >= body.acceptedAt && reviewer.reviewedAt <= now;
  addCheck(checks, 'reviewer_time_order', reviewerTimeOk);
  if (!reviewerTimeOk) {
    add('reviewer_time_order', 'Reviewer reviewedAt must be at or after acceptedAt and not after now.', 'Record the real review time after handoff acceptance.');
  }

  const verified = issues.length === 0;
  const codes = new Set(issues.map((item) => item.code));
  let status = 'verified';
  if (!verified) {
    if (codes.has('evidence_hash_mismatch') || codes.has('self_review_rejected') || codes.has('reviewer_rejected')) {
      status = 'rejected';
    } else if (codes.has('binding_mismatch')) {
      status = 'stale';
    } else if (codes.has('receipt_missing')) {
      status = 'pending';
    } else if (codes.has('expired')) {
      status = 'expired';
    } else {
      status = 'invalid';
    }
  }

  return deepFreeze({
    schema: PROVIDER_EVIDENCE_HANDOFF_RESULT_SCHEMA,
    handoffId: body.handoffId,
    tier: body.tier,
    scope: body.scope,
    verified,
    status,
    checks,
    reasonCodes: issues.map((item) => item.code),
    issues,
    fromAgentId: body.from.agentId,
    toAgentId: body.to.agentId,
    fromProvider: body.from.provider,
    toProvider: body.to.provider,
    fromModel: body.from.model,
    toModel: body.to.model,
    reviewerId: reviewer.id,
    artifactHash: body.artifactHash,
  });
}

/* ------------------------------------------------------------------------- */
/* Requirements and ledger evaluation                                       */
/* ------------------------------------------------------------------------- */

function normalizeRequirement(raw, index) {
  const label = `requirements[${index}]`;
  requirePlainObject(raw, label);
  assertAllowedKeys(raw, REQUIREMENT_KEYS, label);
  const kind = raw.kind === undefined ? 'tier' : requireEnum(raw.kind, PROVIDER_EVIDENCE_REQUIREMENT_KINDS, `${label}.kind`);
  const requirement = {
    id: requireId(raw.id, `${label}.id`),
    kind,
    title: raw.title === undefined ? null : requireString(raw.title, `${label}.title`, 300),
    tier: raw.tier === undefined ? null : requireEnum(raw.tier, PROVIDER_EVIDENCE_TIERS, `${label}.tier`),
    provider: raw.provider === undefined ? null : requireString(raw.provider, `${label}.provider`, 200),
    model: raw.model === undefined ? null : requireString(raw.model, `${label}.model`, 200),
    scope: raw.scope === undefined ? null : requireString(raw.scope, `${label}.scope`, 300),
    mandatory: raw.mandatory === undefined ? true : requireBoolean(raw.mandatory, `${label}.mandatory`),
    handoffId: raw.handoffId === undefined ? null : requireId(raw.handoffId, `${label}.handoffId`),
    minSustainedMs:
      raw.minSustainedMs === undefined ? null : requireNonNegativeFinite(raw.minSustainedMs, `${label}.minSustainedMs`),
    maxAgeMs: raw.maxAgeMs === undefined ? null : requirePositiveFinite(raw.maxAgeMs, `${label}.maxAgeMs`),
    description: raw.description === undefined ? null : requireString(raw.description, `${label}.description`, 1000),
  };
  if (kind === 'tier' && requirement.tier === null) invalid(`${label}.tier is required for a tier requirement.`);
  if (kind === 'agent_handoff' && requirement.handoffId === null) {
    invalid(`${label}.handoffId is required for an agent_handoff requirement.`);
  }
  return requirement;
}

function requirementPath(requirement) {
  return `providerEvidence/${requirement.kind}/${requirement.tier === null ? 'any' : requirement.tier}/${requirement.id}`;
}

function matchesRequirementFilters(result, requirement) {
  if (requirement.provider !== null) {
    if (result.provider === null || normalizeIdentity(result.provider) !== normalizeIdentity(requirement.provider)) return false;
  }
  if (requirement.model !== null) {
    if (result.model === null || normalizeIdentity(result.model) !== normalizeIdentity(requirement.model)) return false;
  }
  if (requirement.scope !== null) {
    if (result.scope === null || normalizeIdentity(result.scope) !== normalizeIdentity(requirement.scope)) return false;
  }
  return true;
}

function dedupeIssues(issues) {
  const seen = new Set();
  const out = [];
  for (const item of issues) {
    if (seen.has(item.code)) continue;
    seen.add(item.code);
    out.push(item);
  }
  return out;
}

function sortedReceiptResults(results) {
  return [...results].sort((a, b) => {
    const ka = a.receiptId === null ? '\uffff' : a.receiptId;
    const kb = b.receiptId === null ? '\uffff' : b.receiptId;
    return compareStrings(ka, kb);
  });
}

function requirementResultBase(requirement) {
  return {
    id: requirement.id,
    title: requirement.title,
    kind: requirement.kind,
    tier: requirement.tier,
    provider: requirement.provider,
    model: requirement.model,
    scope: requirement.scope,
    mandatory: requirement.mandatory,
    path: requirementPath(requirement),
    verified: false,
    status: 'pending',
    receiptId: null,
    reasonCodes: [],
    issues: [],
    remedy: null,
  };
}

function finalizeRequirement(result, issues, receiptId) {
  const uniq = dedupeIssues(issues);
  result.verified = uniq.length === 0;
  result.status = result.verified ? 'verified' : result.status;
  result.receiptId = result.verified ? receiptId : null;
  result.reasonCodes = uniq.map((item) => item.code);
  result.issues = uniq;
  result.remedy = uniq.length === 0 ? null : uniq[0].remedy;
  return result;
}

function evaluateTierRequirement(requirement, receiptResults, now) {
  const base = requirementResultBase(requirement);
  const requiredRank = PROVIDER_EVIDENCE_TIER_RANK[requirement.tier];
  const candidates = receiptResults
    .filter((result) => matchesRequirementFilters(result, requirement))
    .sort((a, b) => {
      const ra = a.tier === null ? -1 : PROVIDER_EVIDENCE_TIER_RANK[a.tier];
      const rb = b.tier === null ? -1 : PROVIDER_EVIDENCE_TIER_RANK[b.tier];
      if (ra !== rb) return rb - ra;
      const oa = a.observedAt === null ? -1 : a.observedAt;
      const ob = b.observedAt === null ? -1 : b.observedAt;
      if (oa !== ob) return ob - oa;
      return compareStrings(a.receiptId === null ? '\uffff' : a.receiptId, b.receiptId === null ? '\uffff' : b.receiptId);
    });

  if (candidates.length === 0) {
    const missing = issue(
      'missing_evidence',
      `No receipt matches requirement "${requirement.id}" (tier ${requirement.tier}${requirement.provider === null ? '' : `, provider ${requirement.provider}`}${requirement.scope === null ? '' : `, scope ${requirement.scope}`}).`,
      'Collect a sealed receipt at the required tier bound to the exact current source/test/candidate.',
    );
    return finalizeRequirement({ ...base, status: 'pending' }, [missing], null);
  }

  let selected = null;
  const allIssues = [];
  for (const candidate of candidates) {
    const issues = [...candidate.issues];
    const candidateRank = candidate.tier === null ? -1 : PROVIDER_EVIDENCE_TIER_RANK[candidate.tier];
    if (candidateRank < requiredRank) {
      issues.push(
        issue(
          'tier_below_required',
          `Receipt "${candidate.receiptId}" is tier "${candidate.tier}" but the requirement needs "${requirement.tier}".`,
          `Produce evidence at tier "${requirement.tier}" or higher; a lower-tier receipt can never be substituted.`,
        ),
      );
      if (
        requiredRank >= LIVE_RANK &&
        (candidate.tier === FIXTURE_TIER_NAME || candidate.tier === 'deterministic_module')
      ) {
        issues.push(
          issue(
            'fixture_cannot_satisfy_tier',
            `A ${candidate.tier} receipt cannot satisfy the "${requirement.tier}" criterion.`,
            'Collect real evidence at the required tier; never substitute a fixture, stub or loopback identity for a live provider.',
          ),
        );
      }
    }
    if (requirement.maxAgeMs !== null && candidate.observedAt !== null) {
      const age = now - candidate.observedAt;
      if (age > requirement.maxAgeMs) {
        issues.push(
          issue(
            'stale_by_age',
            `Receipt "${candidate.receiptId}" is ${age}ms old, above the requirement maxAgeMs ${requirement.maxAgeMs}.`,
            'Recollect fresh evidence for the current candidate.',
          ),
        );
      }
    }
    if (
      requirement.tier === 'sustained' &&
      requirement.minSustainedMs !== null &&
      candidate.sustainedElapsedMs !== null &&
      candidate.sustainedElapsedMs < requirement.minSustainedMs
    ) {
      issues.push(
        issue(
          'sustained_window_too_short',
          `Receipt "${candidate.receiptId}" covers ${candidate.sustainedElapsedMs}ms, below minSustainedMs ${requirement.minSustainedMs}.`,
          'Keep the real workload running for the full required window.',
        ),
      );
    }
    allIssues.push(...issues);
    if (issues.length === 0 && selected === null) selected = candidate;
  }

  if (selected !== null) {
    return finalizeRequirement({ ...base }, [], selected.receiptId);
  }

  const codes = allIssues.map((item) => item.code);
  let status = 'pending';
  if (codes.some((code) => REJECT_CODES.has(code))) status = 'rejected';
  else if (codes.some((code) => code === 'binding_mismatch' || code === 'stale_by_age')) status = 'stale';
  else if (codes.includes('expired')) status = 'expired';
  else if (
    allIssues.some(
      (item) =>
        !['tier_below_required', 'fixture_cannot_satisfy_tier', 'sustained_window_too_short'].includes(item.code),
    )
  ) {
    status = 'invalid';
  }
  return finalizeRequirement({ ...base, status }, allIssues, null);
}

function evaluateHandoffRequirement(requirement, handoffResults, now) {
  const base = requirementResultBase(requirement);
  const result = handoffResults.find((item) => item.handoffId === requirement.handoffId);
  if (result === undefined) {
    const missing = issue(
      'missing_handoff',
      `No handoff "${requirement.handoffId}" was supplied for requirement "${requirement.id}".`,
      'Record the actual agent-to-agent handoff and seal it with sealAgentHandoff.',
    );
    return finalizeRequirement({ ...base, status: 'pending' }, [missing], null);
  }
  const issues = [...result.issues];
  if (requirement.tier !== null && result.tier !== null) {
    if (PROVIDER_EVIDENCE_TIER_RANK[result.tier] < PROVIDER_EVIDENCE_TIER_RANK[requirement.tier]) {
      issues.push(
        issue(
          'tier_below_required',
          `Handoff "${result.handoffId}" is tier "${result.tier}" but the requirement needs "${requirement.tier}".`,
          `Produce handoff evidence at tier "${requirement.tier}" or higher.`,
        ),
      );
    }
  }
  if (requirement.scope !== null && result.scope !== null) {
    if (normalizeIdentity(result.scope) !== normalizeIdentity(requirement.scope)) {
      issues.push(
        issue('scope_mismatch', `Handoff scope "${result.scope}" does not match requirement scope "${requirement.scope}".`, 'Use a handoff from the required scope.'),
      );
    }
  }
  if (requirement.provider !== null) {
    const providers = [result.fromProvider, result.toProvider].filter((value) => value !== null);
    if (!providers.some((value) => normalizeIdentity(value) === normalizeIdentity(requirement.provider))) {
      issues.push(
        issue(
          'provider_mismatch',
          `Handoff parties do not use provider "${requirement.provider}".`,
          'Use a handoff whose executing agent used the required provider.',
        ),
      );
    }
  }
  if (requirement.model !== null) {
    const models = [result.fromModel, result.toModel].filter((value) => value !== null);
    if (!models.some((value) => normalizeIdentity(value) === normalizeIdentity(requirement.model))) {
      issues.push(
        issue(
          'model_mismatch',
          `Handoff parties do not use model "${requirement.model}".`,
          'Use a handoff whose executing agent used the required model.',
        ),
      );
    }
  }
  if (issues.length === 0) {
    return finalizeRequirement({ ...base, status: 'verified' }, [], result.handoffId);
  }
  const codes = issues.map((item) => item.code);
  let status = result.verified ? 'pending' : result.status;
  if (codes.some((code) => REJECT_CODES.has(code))) status = 'rejected';
  else if (codes.includes('binding_mismatch')) status = 'stale';
  else if (status === 'verified') status = 'pending';
  return finalizeRequirement({ ...base, status }, issues, null);
}

function defaultIssueForHandoffMissing() {
  return issue('missing_handoff', 'Handoff missing.', 'Supply a sealed handoff.');
}

/**
 * Evaluate the evidence tier ledger: match sealed receipts against the
 * requirements at the exact current binding and injected clock.
 *
 * input: { requirements, receipts?, handoffs?, binding }
 * returns a deeply frozen report with per-requirement findings, a per-tier
 * summary, missing/unverified paths and a report digest.
 */
export function evaluateProviderEvidence(input, options = {}) {
  const now = resolveNow(options);
  requirePlainObject(input, 'input');
  assertAllowedKeys(input, LEDGER_INPUT_KEYS, 'input');
  const binding = normalizeBinding(input.binding, 'input.binding');
  const rawRequirements = input.requirements === undefined ? [] : requireArray(input.requirements, 'input.requirements');
  const rawReceipts = input.receipts === undefined ? [] : requireArray(input.receipts, 'input.receipts');
  const rawHandoffs = input.handoffs === undefined ? [] : requireArray(input.handoffs, 'input.handoffs');

  const requirements = rawRequirements.map((raw, index) => normalizeRequirement(raw, index));
  const seenRequirementIds = new Set();
  for (const requirement of requirements) {
    if (seenRequirementIds.has(requirement.id)) {
      fail('duplicate-requirement-id', `Requirement id "${requirement.id}" is duplicated.`);
    }
    seenRequirementIds.add(requirement.id);
  }
  requirements.sort((a, b) => compareStrings(a.id, b.id));

  const seenReceiptIds = new Set();
  for (const raw of rawReceipts) {
    if (raw && typeof raw === 'object' && typeof raw.receiptId === 'string') {
      if (seenReceiptIds.has(raw.receiptId)) fail('duplicate-receipt-id', `Receipt id "${raw.receiptId}" is duplicated.`);
      seenReceiptIds.add(raw.receiptId);
    }
  }

  const receiptResults = sortedReceiptResults(
    rawReceipts.map((raw) => validateProviderReceipt(raw, { now, binding })),
  );

  const seenHandoffIds = new Set();
  for (const raw of rawHandoffs) {
    if (raw && typeof raw === 'object' && typeof raw.handoffId === 'string') {
      if (seenHandoffIds.has(raw.handoffId)) fail('duplicate-handoff-id', `Handoff id "${raw.handoffId}" is duplicated.`);
      seenHandoffIds.add(raw.handoffId);
    }
  }
  const handoffResults = rawHandoffs
    .map((handoff) => verifyAgentHandoff({ handoff, receipts: rawReceipts, binding }, { now }))
    .sort((a, b) => compareStrings(a.handoffId === null ? '\uffff' : a.handoffId, b.handoffId === null ? '\uffff' : b.handoffId));

  const requirementResults = requirements.map((requirement) =>
    requirement.kind === 'agent_handoff'
      ? evaluateHandoffRequirement(requirement, handoffResults, now)
      : evaluateTierRequirement(requirement, receiptResults, now),
  );

  const tierLedger = PROVIDER_EVIDENCE_TIERS.map((tier) => {
    const atTier = requirementResults.filter((result) => result.kind === 'tier' && result.tier === tier);
    const verified = atTier.filter((result) => result.verified).length;
    const unverifiedMandatory = atTier.filter((result) => result.mandatory && !result.verified).length;
    const validReceipts = receiptResults.filter((result) => result.ok && result.tier === tier).length;
    const allReceipts = receiptResults.filter((result) => result.tier === tier).length;
    let status;
    if (atTier.length === 0) status = 'not_required';
    else if (unverifiedMandatory === 0) status = 'verified';
    else status = 'pending';
    return {
      tier,
      rank: PROVIDER_EVIDENCE_TIER_RANK[tier],
      requirementCount: atTier.length,
      mandatoryRequirementCount: atTier.filter((result) => result.mandatory).length,
      verifiedCount: verified,
      unverifiedCount: atTier.length - verified,
      validReceiptCount: validReceipts,
      receiptCount: allReceipts,
      status,
    };
  });

  const unverified = requirementResults.filter((result) => !result.verified);
  const missingPaths = unverified.map((result) => ({
    path: result.path,
    requirementId: result.id,
    kind: result.kind,
    tier: result.tier,
    provider: result.provider,
    scope: result.scope,
    mandatory: result.mandatory,
    status: result.status,
    reasonCodes: [...result.reasonCodes],
    remedy: result.remedy,
  }));
  const unverifiedPaths = missingPaths.map((entry) => entry.path);

  const counts = {
    requirements: requirementResults.length,
    mandatoryRequirements: requirementResults.filter((result) => result.mandatory).length,
    optionalRequirements: requirementResults.filter((result) => !result.mandatory).length,
    verifiedRequirements: requirementResults.filter((result) => result.verified).length,
    unverifiedRequirements: unverified.length,
    mandatoryUnverified: unverified.filter((result) => result.mandatory).length,
    receipts: receiptResults.length,
    validReceipts: receiptResults.filter((result) => result.ok).length,
    invalidReceipts: receiptResults.filter((result) => !result.ok).length,
    handoffs: handoffResults.length,
    verifiedHandoffs: handoffResults.filter((result) => result.verified).length,
  };

  const complete =
    requirementResults.length > 0 &&
    requirementResults.every((result) => !result.mandatory || result.verified);

  const report = {
    schema: PROVIDER_EVIDENCE_LEDGER_SCHEMA,
    version: PROVIDER_EVIDENCE_VERSION,
    evaluatedAt: now,
    binding,
    bindingDigest: digestValue(binding),
    verdict: complete ? 'complete' : 'incomplete',
    complete,
    requirements: requirementResults,
    receipts: receiptResults,
    handoffs: handoffResults,
    tiers: tierLedger,
    missingPaths,
    unverifiedPaths,
    counts,
  };
  report.reportDigest = digestValue(report);
  return deepFreeze(report);
}

/* ------------------------------------------------------------------------- */
/* Ledger queries                                                            */
/* ------------------------------------------------------------------------- */

/**
 * Query a ledger report by tier / provider / scope / expiry (and a few more
 * filters). Requirements are matched against requirement fields; receipts are
 * matched against receipt fields with their expiry evaluated at `at`.
 */
export function queryProviderEvidence(report, filter = {}) {
  requirePlainObject(report, 'report');
  if (report.schema !== PROVIDER_EVIDENCE_LEDGER_SCHEMA) invalid('report is not a provider evidence ledger report.');
  requirePlainObject(filter, 'filter');
  assertAllowedKeys(filter, QUERY_FILTER_KEYS, 'filter');

  const at = filter.at === undefined ? report.evaluatedAt : normalizeTime(filter.at, 'filter.at');
  const tierFilter = filter.tier === undefined ? null : requireEnum(filter.tier, PROVIDER_EVIDENCE_TIERS, 'filter.tier');
  const minTierFilter =
    filter.minTier === undefined ? null : requireEnum(filter.minTier, PROVIDER_EVIDENCE_TIERS, 'filter.minTier');
  const minRank = minTierFilter === null ? null : PROVIDER_EVIDENCE_TIER_RANK[minTierFilter];
  const providerFilter = filter.provider === undefined ? null : normalizeIdentity(requireString(filter.provider, 'filter.provider'));
  const modelFilter = filter.model === undefined ? null : normalizeIdentity(requireString(filter.model, 'filter.model'));
  const scopeFilter = filter.scope === undefined ? null : normalizeIdentity(requireString(filter.scope, 'filter.scope'));
  const statusFilter = filter.status === undefined ? null : requireEnum(filter.status, PROVIDER_EVIDENCE_STATUSES, 'filter.status');
  const receiptStatusFilter =
    filter.receiptStatus === undefined
      ? null
      : requireEnum(filter.receiptStatus, PROVIDER_EVIDENCE_RECEIPT_STATUSES, 'filter.receiptStatus');
  const mandatoryFilter = filter.mandatory === undefined ? null : requireBoolean(filter.mandatory, 'filter.mandatory');
  const kindFilter =
    filter.kind === undefined ? null : requireEnum(filter.kind, PROVIDER_EVIDENCE_REQUIREMENT_KINDS, 'filter.kind');
  const expiredFilter = filter.expired === undefined ? null : requireBoolean(filter.expired, 'filter.expired');
  const expiresBefore = filter.expiresBefore === undefined ? null : normalizeTime(filter.expiresBefore, 'filter.expiresBefore');
  const expiresAfter = filter.expiresAfter === undefined ? null : normalizeTime(filter.expiresAfter, 'filter.expiresAfter');

  const requirements = report.requirements.filter((requirement) => {
    if (tierFilter !== null && requirement.tier !== tierFilter) return false;
    if (minRank !== null && (requirement.tier === null || PROVIDER_EVIDENCE_TIER_RANK[requirement.tier] < minRank)) return false;
    if (providerFilter !== null && (requirement.provider === null || normalizeIdentity(requirement.provider) !== providerFilter)) return false;
    if (modelFilter !== null && (requirement.model === null || normalizeIdentity(requirement.model) !== modelFilter)) return false;
    if (scopeFilter !== null && (requirement.scope === null || normalizeIdentity(requirement.scope) !== scopeFilter)) return false;
    if (statusFilter !== null && requirement.status !== statusFilter) return false;
    if (mandatoryFilter !== null && requirement.mandatory !== mandatoryFilter) return false;
    if (kindFilter !== null && requirement.kind !== kindFilter) return false;
    return true;
  });

  const receipts = report.receipts.filter((receipt) => {
    if (tierFilter !== null && receipt.tier !== tierFilter) return false;
    if (minRank !== null && (receipt.tier === null || PROVIDER_EVIDENCE_TIER_RANK[receipt.tier] < minRank)) return false;
    if (providerFilter !== null && (receipt.provider === null || normalizeIdentity(receipt.provider) !== providerFilter)) return false;
    if (modelFilter !== null && (receipt.model === null || normalizeIdentity(receipt.model) !== modelFilter)) return false;
    if (scopeFilter !== null && (receipt.scope === null || normalizeIdentity(receipt.scope) !== scopeFilter)) return false;
    if (receiptStatusFilter !== null && receipt.status !== receiptStatusFilter) return false;
    if (expiredFilter !== null) {
      const isExpired = receipt.expiresAt !== null && at >= receipt.expiresAt;
      if (isExpired !== expiredFilter) return false;
    }
    if (expiresBefore !== null && (receipt.expiresAt === null || !(receipt.expiresAt <= expiresBefore))) return false;
    if (expiresAfter !== null && (receipt.expiresAt === null || !(receipt.expiresAt > expiresAfter))) return false;
    return true;
  });

  return deepFreeze({
    filter: {
      tier: tierFilter,
      minTier: minTierFilter,
      provider: filter.provider === undefined ? null : requireString(filter.provider, 'filter.provider'),
      model: filter.model === undefined ? null : requireString(filter.model, 'filter.model'),
      scope: filter.scope === undefined ? null : requireString(filter.scope, 'filter.scope'),
      status: statusFilter,
      receiptStatus: receiptStatusFilter,
      mandatory: mandatoryFilter,
      kind: kindFilter,
      at,
      expired: expiredFilter,
      expiresBefore,
      expiresAfter,
    },
    at,
    requirementCount: requirements.length,
    receiptCount: receipts.length,
    requirements,
    receipts,
  });
}

/* ------------------------------------------------------------------------- */
/* Configured convenience wrapper                                           */
/* ------------------------------------------------------------------------- */

/**
 * Stateless convenience wrapper around the pure functions with one injected
 * clock function. Nothing is stored between calls.
 */
export function createProviderEvidenceLedger(options = {}) {
  const value = requirePlainObject(options, 'createProviderEvidenceLedger options');
  assertAllowedKeys(value, ['clock'], 'createProviderEvidenceLedger options');
  if (typeof value.clock !== 'function') {
    fail(
      'missing-clock',
      'createProviderEvidenceLedger requires an injected clock function; this module never reads the wall clock.',
    );
  }
  const { clock } = value;
  return Object.freeze({
    schema: PROVIDER_EVIDENCE_LEDGER_SCHEMA,
    version: PROVIDER_EVIDENCE_VERSION,
    sealReceipt(input) {
      return sealProviderReceipt(input, { clock });
    },
    sealHandoff(input) {
      return sealAgentHandoff(input, { clock });
    },
    validateReceipt(receipt, extra = {}) {
      requirePlainObject(extra, 'validateReceipt options');
      assertAllowedKeys(extra, ['binding', 'minSustainedMs'], 'validateReceipt options');
      return validateProviderReceipt(receipt, { clock, ...extra });
    },
    verifyHandoff(input) {
      return verifyAgentHandoff(input, { clock });
    },
    evaluate(input) {
      return evaluateProviderEvidence(input, { clock });
    },
    query(report, filter) {
      return queryProviderEvidence(report, filter);
    },
  });
}
