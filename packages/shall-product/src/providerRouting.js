/**
 * V6.6 / V7 B2 — deterministic provider inventory and routing decisions.
 *
 * This is the pure decision layer for B2.3 (Auto filtering + ranking) and
 * B2.4 (strict selection, failure-class handling, cooldowns/retry limits/
 * spend caps, reconciled-checkpoint handoff, no-candidate explanations).
 * It complements the existing discovery/adapter layers (`shall-providers`)
 * and the runtime router (`shall-router`); it never replaces them.
 *
 * Purity contract:
 *   - no network, filesystem, database, timers, randomness or wall clock;
 *   - the caller supplies `now` (ISO-8601 string or epoch milliseconds) to
 *     every decision; a missing clock is an input error, never Date.now();
 *   - inputs are never mutated; every returned view is deep-frozen;
 *   - identical inputs always produce byte-identical results;
 *   - the module never dispatches work, retries, changes an account or
 *     charges money; it returns decisions and explanations for a caller.
 *
 * Honesty contract (enforced, not merely documented):
 *   - inventory status flags (installed / running / authenticated /
 *     compatible / healthy / offline / rate_limited / exhausted / unknown)
 *     are independent booleans and never collapsed into one "status";
 *   - entitlement is an explicit observation, never inferred from a billing
 *     route or a chat subscription (an API route with `basis:
 *     'chat_subscription'` is rejected as unverified);
 *   - ranking uses measured quality, success rate, availability, latency and
 *     marginal cost only; a candidate with an unmeasured metric is rejected
 *     (`metrics_unmeasured`), never scored with invented values;
 *   - quota exhaustion, expired subscription, temporary failure and invalid
 *     credentials are distinct blockers/options;
 *   - temporary failures obey the provider cooldown and retry limit; spend
 *     is checked against the task budget, the global cap and per-provider
 *     caps before a candidate can be selected;
 *   - local-only policy/sensitivity can never be satisfied by a remote
 *     candidate — the module reports `wait` or `blocked` instead;
 *   - strict mode only ever selects the explicitly requested model; it never
 *     switches to another candidate. `switch_to_auto` is only an owner
 *     option and is not applied here;
 *   - no option ever suggests rotating accounts, retrying before a reset or
 *     otherwise evading subscription/quota limits;
 *   - a handoff needs a checkpoint that is explicitly reconciled (and has no
 *     unresolved attempts, outstanding charges or uncertain external
 *     actions). The handoff summary strips credential-looking fields.
 */

export const PROVIDER_ROUTING_SCHEMA = 'shall.providerRouting.decision.v1';
export const PROVIDER_ROUTING_HANDOFF_SCHEMA = 'shall.providerRouting.handoff.v1';
export const PROVIDER_ROUTING_INVENTORY_SCHEMA = 'shall.providerRouting.inventory.v1';
export const PROVIDER_ROUTING_STATE_SCHEMA = 'shall.providerRouting.state.v1';

/** The independent inventory dimensions. Order is the display order. */
export const INVENTORY_STATUSES = Object.freeze([
  'installed', 'running', 'authenticated', 'compatible', 'healthy',
  'offline', 'rate_limited', 'exhausted', 'unknown',
]);

/** Owner tuning of Auto ranking. Weights for the five measured signals sum to 1. */
export const PREFERENCES = Object.freeze(['quality', 'balanced', 'economy']);
export const PREFERENCE_WEIGHTS = Object.freeze({
  quality: Object.freeze({ quality: 0.55, success: 0.20, availability: 0.15, latency: 0.03, cost: 0.07 }),
  balanced: Object.freeze({ quality: 0.28, success: 0.20, availability: 0.17, latency: 0.15, cost: 0.20 }),
  economy: Object.freeze({ quality: 0.12, success: 0.13, availability: 0.10, latency: 0.15, cost: 0.50 }),
});
export const ROUTING_MODES = Object.freeze(['auto', 'strict']);
export const ROUTING_OUTCOMES = Object.freeze(['selected', 'wait', 'blocked']);

export const SENSITIVITY_LEVELS = Object.freeze([
  'public', 'internal', 'confidential', 'highly_confidential', 'restricted',
]);
/** Same local-only sensitivity set as the existing shall-router failover policy. */
export const LOCAL_ONLY_SENSITIVITIES = Object.freeze([
  'confidential', 'highly_confidential', 'restricted',
]);

export const BILLING_ROUTES = Object.freeze(['local', 'subscription', 'api', 'unknown']);
export const ENTITLEMENT_STATUSES = Object.freeze(['entitled', 'not_entitled', 'unknown']);
export const FAILURE_KINDS = Object.freeze([
  'quota_exhausted', 'subscription_expired', 'temporary_failure',
  'invalid_credentials', 'rate_limited', 'offline',
]);

export const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000;
export const DEFAULT_MAX_RETRIES = 3;

/** Every rejection code this module can put on a candidate / blocker. */
export const REJECTION_CODES = Object.freeze([
  'policy_disabled', 'policy_provider_not_allowed', 'policy_provider_blocked',
  'billing_not_allowed', 'local_only',
  'not_installed', 'not_running', 'not_authenticated', 'incompatible',
  'offline', 'rate_limited', 'exhausted', 'unknown', 'unhealthy',
  'not_entitled', 'entitlement_unverified',
  'missing_capability', 'missing_tool',
  'context_unknown', 'context_exceeded', 'memory_unknown', 'memory_exceeded',
  'metrics_unmeasured', 'below_min_quality',
  'quota_exhausted', 'subscription_expired', 'invalid_credentials',
  'temporary_failure', 'retry_limit',
  'budget_exceeded', 'spend_cap',
  'strict_model_not_found', 'strict_model_ambiguous', 'strict_model_fixed',
  'lower_ranked', 'handoff_checkpoint_unreconciled', 'no_candidates',
]);

/**
 * Owner-actionable options that may be offered when no candidate qualifies.
 * None of them rotate accounts, bypass a quota/subscription limit or apply
 * themselves; `requiresOwner: true` options need an explicit owner decision.
 */
export const OPTION_CODES = Object.freeze([
  'wait', 'wait_for_provider_reset', 'test_connection', 'reauthenticate', 'renew_subscription',
  'start_runtime', 'install_provider', 'enable_local_model', 'enable_provider',
  'review_billing_policy', 'review_entitlement', 'reset_retry_budget',
  'reconcile_checkpoint', 'reduce_context', 'reduce_memory_or_free_memory',
  'adjust_min_quality', 'raise_task_budget', 'raise_spend_cap', 'review_quota',
  'measure_provider', 'choose_capable_provider', 'update_adapter',
  'choose_explicit_model', 'switch_to_auto', 'add_provider',
]);

export class ProviderRoutingError extends Error {
  constructor(code, message, details = {}) {
    super(`${code}: ${message}`);
    this.name = 'ProviderRoutingError';
    this.code = code;
    this.details = details;
  }
}

const METRIC_KEYS = Object.freeze(['quality', 'successRate', 'availability', 'latencyMs', 'marginalCostPer1KMinor']);
const RETRYABLE_FAILURES = new Set(['temporary_failure', 'rate_limited', 'offline']);
const SECRET_KEY_RE = /api[_-]?key|token|secret|password|passwd|credential|authorization|cookie|private[_-]?key|session[_-]?key/i;
const SECRET_VALUE_RE = /\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|Bearer\s+\S+|AKIA[0-9A-Z]{12,})\b/;

const BLOCKER_PRIORITY = Object.freeze([
  'policy_disabled', 'policy_provider_not_allowed', 'policy_provider_blocked',
  'billing_not_allowed', 'local_only',
  'not_installed', 'not_running', 'not_authenticated', 'incompatible',
  'offline', 'rate_limited', 'exhausted', 'unknown', 'unhealthy',
  'not_entitled', 'entitlement_unverified',
  'missing_capability', 'missing_tool',
  'context_unknown', 'context_exceeded', 'memory_unknown', 'memory_exceeded',
  'metrics_unmeasured', 'below_min_quality',
  'quota_exhausted', 'subscription_expired', 'invalid_credentials',
  'temporary_failure', 'retry_limit',
  'budget_exceeded', 'spend_cap',
  'strict_model_not_found', 'strict_model_ambiguous',
  'handoff_checkpoint_unreconciled', 'no_candidates',
]);
const BLOCKER_ORDER = new Map(BLOCKER_PRIORITY.map((code, i) => [code, i]));

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const iso = (ms) => new Date(ms).toISOString();
const round6 = (n) => Math.round(n * 1e6) / 1e6;
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const pct = (n) => `${Math.round(n * 100)}%`;
const truncate = (s, max = 260) => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);

function fail(code, message, details = {}) {
  throw new ProviderRoutingError(code, message, details);
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function parseTime(value, field, code = 'provider_routing/invalid_input') {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (Number.isFinite(new Date(value).getTime())) return value;
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime();
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  fail(code, `${field} must be an ISO-8601 timestamp or epoch milliseconds`);
}

function optionalTime(value, field, code) {
  if (value === undefined || value === null) return null;
  return iso(parseTime(value, field, code));
}

function requireNow(value) {
  if (value === undefined || value === null) {
    fail('provider_routing/missing_clock', 'now is required; this module has no wall-clock fallback');
  }
  return parseTime(value, 'now', 'provider_routing/invalid_clock');
}

function text(value, field, { required = false, max = 500, code = 'provider_routing/invalid_input' } = {}) {
  if (value === undefined || value === null) {
    if (required) fail(code, `${field} is required`);
    return null;
  }
  if (typeof value !== 'string') fail(code, `${field} must be a string`);
  const s = value.trim();
  if (required && !s) fail(code, `${field} is required`);
  if (s.length > max) fail(code, `${field} exceeds ${max} characters`);
  return s || null;
}

function numberField(value, field, opts = {}) {
  const {
    min = -Infinity, max = Infinity, integer = false,
    nullable = true, code = 'provider_routing/invalid_input',
  } = opts;
  if (value === undefined || value === null) {
    if (nullable) return null;
    fail(code, `${field} is required`);
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(code, `${field} must be a finite number`);
  if (integer && !Number.isInteger(value)) fail(code, `${field} must be an integer`);
  if (value < min || value > max) {
    fail(code, `${field} must be between ${min} and ${max}`);
  }
  return value;
}

function stringList(value, field, code, { optional = false } = {}) {
  if (value === undefined || value === null) {
    if (optional) return null;
    return [];
  }
  if (!Array.isArray(value)) fail(code, `${field} must be an array of strings`);
  if (value.length > 500) fail(code, `${field} has too many entries`);
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim() || item.length > 300) {
      fail(code, `${field} must contain non-empty strings of at most 300 characters`);
    }
    out.push(item.trim());
  }
  return [...new Set(out)].sort(cmp);
}

// ---------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------

function normalizeStatus(input, where) {
  const src = isObject(input.status) ? input.status : input;
  const status = {};
  let anySpecified = false;
  for (const key of INVENTORY_STATUSES) {
    const v = src[key];
    if (v === undefined) { status[key] = false; continue; }
    if (typeof v !== 'boolean') {
      fail('provider_routing/invalid_inventory', `${where}.status.${key} must be a boolean`);
    }
    status[key] = v;
    anySpecified = true;
  }
  // An inventory record with no observed status flags is explicitly unknown,
  // never treated as healthy by default.
  if (!anySpecified) status.unknown = true;
  return status;
}

function normalizeFailure(raw, where, code) {
  if (raw === undefined || raw === null) return null;
  if (!isObject(raw)) fail(code, `${where} must be an object`);
  const kind = text(raw.kind, `${where}.kind`, { required: true, max: 80, code });
  if (!FAILURE_KINDS.includes(kind)) {
    fail(code, `${where}.kind must be one of ${FAILURE_KINDS.join(', ')}`);
  }
  return {
    kind,
    at: optionalTime(raw.at, `${where}.at`, code),
    retryAt: optionalTime(raw.retryAt, `${where}.retryAt`, code),
    retryAfterMs: numberField(raw.retryAfterMs, `${where}.retryAfterMs`, { min: 0, code }),
    message: text(raw.message, `${where}.message`, { max: 500, code }),
  };
}

function normalizeMetrics(input, where) {
  const m = isObject(input.metrics) ? input.metrics : {};
  const pick = (key) => (m[key] !== undefined ? m[key] : input[key]);
  const code = 'provider_routing/invalid_inventory';
  return {
    quality: numberField(pick('quality'), `${where}.metrics.quality`, { min: 0, max: 100, code }),
    successRate: numberField(pick('successRate'), `${where}.metrics.successRate`, { min: 0, max: 1, code }),
    availability: numberField(pick('availability'), `${where}.metrics.availability`, { min: 0, max: 1, code }),
    latencyMs: numberField(pick('latencyMs'), `${where}.metrics.latencyMs`, { min: 0, code }),
    marginalCostPer1KMinor: numberField(pick('marginalCostPer1KMinor'), `${where}.metrics.marginalCostPer1KMinor`, { min: 0, code }),
    measuredAt: optionalTime(m.measuredAt, `${where}.metrics.measuredAt`, code),
    samples: numberField(m.samples, `${where}.metrics.samples`, { min: 0, integer: true, code }),
  };
}

function normalizeEntitlement(input, billingRoute, where) {
  const code = 'provider_routing/invalid_inventory';
  let raw = input.entitlement;
  if (raw === undefined || raw === null) raw = {};
  if (typeof raw === 'string') raw = { status: raw };
  if (!isObject(raw)) fail(code, `${where}.entitlement must be an object or status string`);
  let status = raw.status;
  if (status === undefined) {
    if (typeof input.entitled === 'boolean') status = input.entitled ? 'entitled' : 'not_entitled';
    else status = billingRoute === 'local' ? 'entitled' : 'unknown';
  }
  if (!ENTITLEMENT_STATUSES.includes(status)) {
    fail(code, `${where}.entitlement.status must be one of ${ENTITLEMENT_STATUSES.join(', ')}`);
  }
  return {
    status,
    basis: text(raw.basis, `${where}.entitlement.basis`, { max: 120, code }),
    checkedAt: optionalTime(raw.checkedAt, `${where}.entitlement.checkedAt`, code),
  };
}

/**
 * Normalize one inventory record. Accepts flat status flags or a nested
 * `status` object; omitted flags are false and an entirely absent status is
 * `unknown: true`. Metadata is validated and all derived views are frozen.
 */
export function normalizeInventoryEntry(input, index = null) {
  const where = index === null ? 'inventory entry' : `inventory[${index}]`;
  const code = 'provider_routing/invalid_inventory';
  if (!isObject(input)) fail(code, `${where} must be an object`);
  const id = text(input.id, `${where}.id`, { required: true, max: 200, code });
  const provider = text(input.provider, `${where}.provider`, { required: true, max: 200, code });
  const model = text(input.model, `${where}.model`, { required: true, max: 300, code });
  let locality = input.locality;
  if (locality === undefined || locality === null) {
    locality = input.local === true ? 'local' : input.local === false ? 'remote' : null;
  }
  if (locality !== 'local' && locality !== 'remote') {
    fail(code, `${where}.locality must be "local" or "remote" (never assumed)`);
  }
  let billingRoute = input.billingRoute;
  if (billingRoute === undefined || billingRoute === null) billingRoute = 'unknown';
  if (!BILLING_ROUTES.includes(billingRoute)) {
    fail(code, `${where}.billingRoute must be one of ${BILLING_ROUTES.join(', ')}`);
  }
  const entry = {
    id,
    provider,
    model,
    version: text(input.version, `${where}.version`, { max: 200, code }),
    digest: text(input.digest, `${where}.digest`, { max: 500, code }),
    locality,
    capabilities: stringList(input.capabilities, `${where}.capabilities`, code),
    tools: stringList(input.tools, `${where}.tools`, code),
    contextLimit: numberField(input.contextLimit, `${where}.contextLimit`, { min: 0, integer: true, code }),
    memoryFootprintMb: numberField(input.memoryFootprintMb, `${where}.memoryFootprintMb`, { min: 0, code }),
    billingRoute,
    entitlement: normalizeEntitlement(input, billingRoute, where),
    lastCheckAt: optionalTime(input.lastCheckAt, `${where}.lastCheckAt`, code),
    status: normalizeStatus(input, where),
    failure: normalizeFailure(input.failure, `${where}.failure`, code),
    metrics: normalizeMetrics(input, where),
  };
  return deepFreeze(entry);
}

function statusesOfNormalized(n) {
  return INVENTORY_STATUSES.filter((key) => n.status[key] === true);
}

/** Explicit list of active inventory dimensions for an entry, in display order. */
export function inventoryStatuses(entry) {
  return [...statusesOfNormalized(normalizeInventoryEntry(entry))];
}

/**
 * Inventory view for display: every required field (model, provider, version,
 * digest where available, capabilities, memory footprint, context limit,
 * billing route, last check) plus the explicit status list.
 */
export function describeInventoryEntry(entry) {
  const n = normalizeInventoryEntry(entry);
  return deepFreeze({ ...n, statuses: statusesOfNormalized(n) });
}

export function buildProviderInventory(entries) {
  if (!Array.isArray(entries)) fail('provider_routing/invalid_inventory', 'inventory must be an array');
  const seen = new Set();
  const out = entries.map((entry, i) => {
    const n = normalizeInventoryEntry(entry, i);
    if (seen.has(n.id)) fail('provider_routing/invalid_inventory', `duplicate inventory id "${n.id}"`);
    seen.add(n.id);
    return deepFreeze({ ...n, statuses: statusesOfNormalized(n) });
  });
  return deepFreeze({ schema: PROVIDER_ROUTING_INVENTORY_SCHEMA, entries: out, statuses: [...INVENTORY_STATUSES] });
}

// ---------------------------------------------------------------------------
// Routing state (pure; recordRoutingOutcome returns a new frozen state)
// ---------------------------------------------------------------------------

function blankState() {
  return { failures: {}, attempts: {}, spend: { totalMinor: 0, byProvider: {}, byCandidate: {} } };
}

function normalizeRuntime(raw) {
  if (raw === undefined || raw === null) return blankState();
  if (!isObject(raw)) fail('provider_routing/invalid_runtime', 'runtime must be an object');
  const out = blankState();
  const failures = raw.failures === undefined || raw.failures === null ? {} : raw.failures;
  if (!isObject(failures)) fail('provider_routing/invalid_runtime', 'runtime.failures must be an object');
  for (const [id, f] of Object.entries(failures)) {
    out.failures[id] = normalizeFailure(f, `runtime.failures.${id}`, 'provider_routing/invalid_runtime');
  }
  const attempts = raw.attempts === undefined || raw.attempts === null ? {} : raw.attempts;
  if (!isObject(attempts)) fail('provider_routing/invalid_runtime', 'runtime.attempts must be an object');
  for (const [id, n] of Object.entries(attempts)) {
    out.attempts[id] = numberField(n, `runtime.attempts.${id}`, {
      min: 0, integer: true, nullable: false, code: 'provider_routing/invalid_runtime',
    });
  }
  const spend = raw.spend === undefined || raw.spend === null ? {} : raw.spend;
  if (!isObject(spend)) fail('provider_routing/invalid_runtime', 'runtime.spend must be an object');
  const checkMoney = (v, field) => {
    if (v === undefined || v === null) return 0;
    return numberField(v, field, { min: 0, integer: true, nullable: false, code: 'provider_routing/invalid_runtime' });
  };
  out.spend.totalMinor = checkMoney(spend.totalMinor, 'runtime.spend.totalMinor');
  for (const [field, target] of [['byProvider', out.spend.byProvider], ['byCandidate', out.spend.byCandidate]]) {
    const map = spend[field] === undefined || spend[field] === null ? {} : spend[field];
    if (!isObject(map)) fail('provider_routing/invalid_runtime', `runtime.spend.${field} must be an object`);
    for (const [key, v] of Object.entries(map)) target[key] = checkMoney(v, `runtime.spend.${field}.${key}`);
  }
  return out;
}

/** Empty, frozen routing state. */
export function createRoutingState() {
  return deepFreeze({ schema: PROVIDER_ROUTING_STATE_SCHEMA, ...blankState() });
}

/**
 * Pure outcome recorder: returns a new state with a failure recorded (and the
 * attempt counter incremented) or a success clearing the failure/attempts, and
 * optional measured spend added. Input state is never mutated.
 *
 * @param {object|null} runtime previous state
 * @param {{candidateId:string, provider:string, outcome:'success'|'failure',
 *          kind?:string, at:string|number, retryAt?:string|number|null,
 *          retryAfterMs?:number|null, message?:string|null, costMinor?:number}} event
 */
export function recordRoutingOutcome(runtime, event) {
  const code = 'provider_routing/invalid_outcome';
  if (!isObject(event)) fail(code, 'outcome event must be an object');
  const state = normalizeRuntime(runtime);
  const candidateId = text(event.candidateId, 'event.candidateId', { required: true, max: 200, code });
  const provider = text(event.provider, 'event.provider', { required: true, max: 200, code });
  const outcome = event.outcome;
  if (outcome !== 'success' && outcome !== 'failure') fail(code, 'event.outcome must be "success" or "failure"');
  if (event.at === undefined || event.at === null) fail(code, 'event.at is required (deterministic)');
  const at = iso(parseTime(event.at, 'event.at', code));
  const costMinor = numberField(event.costMinor === undefined ? 0 : event.costMinor, 'event.costMinor', {
    min: 0, integer: true, nullable: false, code,
  });

  state.spend.totalMinor += costMinor;
  state.spend.byProvider[provider] = (state.spend.byProvider[provider] ?? 0) + costMinor;
  state.spend.byCandidate[candidateId] = (state.spend.byCandidate[candidateId] ?? 0) + costMinor;

  if (outcome === 'success') {
    delete state.failures[candidateId];
    state.attempts[candidateId] = 0;
  } else {
    const normalized = normalizeFailure({
      kind: event.kind,
      at,
      retryAt: event.retryAt,
      retryAfterMs: event.retryAfterMs,
      message: event.message,
    }, 'event', code);
    state.failures[candidateId] = normalized;
    state.attempts[candidateId] = (state.attempts[candidateId] ?? 0) + 1;
  }
  return deepFreeze({ schema: PROVIDER_ROUTING_STATE_SCHEMA, ...state });
}

// ---------------------------------------------------------------------------
// Policy / request validation
// ---------------------------------------------------------------------------

function normalizePolicy(raw) {
  const code = 'provider_routing/invalid_policy';
  if (raw === undefined || raw === null) raw = {};
  if (!isObject(raw)) fail(code, 'policy must be an object');
  if (raw.localOnly !== undefined && typeof raw.localOnly !== 'boolean') fail(code, 'policy.localOnly must be a boolean');
  const allowedBillingRoutes = stringList(raw.allowedBillingRoutes, 'policy.allowedBillingRoutes', code, { optional: true });
  if (allowedBillingRoutes) {
    for (const route of allowedBillingRoutes) {
      if (!BILLING_ROUTES.includes(route)) fail(code, `policy.allowedBillingRoutes contains unknown route "${route}"`);
    }
  }
  const pref = raw.preference === undefined || raw.preference === null ? null : raw.preference;
  if (pref !== null && !PREFERENCES.includes(pref)) fail(code, `policy.preference must be one of ${PREFERENCES.join(', ')}`);
  const providerSpendCapsMinor = {};
  if (raw.providerSpendCapsMinor !== undefined && raw.providerSpendCapsMinor !== null) {
    if (!isObject(raw.providerSpendCapsMinor)) fail(code, 'policy.providerSpendCapsMinor must be an object');
    for (const [provider, cap] of Object.entries(raw.providerSpendCapsMinor)) {
      providerSpendCapsMinor[provider] = numberField(cap, `policy.providerSpendCapsMinor.${provider}`, {
        min: 0, integer: true, nullable: false, code,
      });
    }
  }
  return {
    enabledCandidateIds: stringList(raw.enabledCandidateIds, 'policy.enabledCandidateIds', code, { optional: true }),
    allowedProviders: stringList(raw.allowedProviders, 'policy.allowedProviders', code, { optional: true }),
    blockedProviders: stringList(raw.blockedProviders, 'policy.blockedProviders', code, { optional: true }),
    allowedBillingRoutes,
    localOnly: raw.localOnly === true,
    minQuality: numberField(raw.minQuality === undefined ? 0 : raw.minQuality, 'policy.minQuality', {
      min: 0, max: 100, nullable: false, code,
    }),
    preference: pref,
    cooldownMs: numberField(raw.cooldownMs === undefined ? DEFAULT_COOLDOWN_MS : raw.cooldownMs, 'policy.cooldownMs', {
      min: 0, nullable: false, code,
    }),
    maxRetries: numberField(raw.maxRetries === undefined ? DEFAULT_MAX_RETRIES : raw.maxRetries, 'policy.maxRetries', {
      min: 0, integer: true, nullable: false, code,
    }),
    spendCapMinor: raw.spendCapMinor === undefined || raw.spendCapMinor === null ? null
      : numberField(raw.spendCapMinor, 'policy.spendCapMinor', { min: 0, integer: true, nullable: false, code }),
    providerSpendCapsMinor,
    taskBudgetMinor: raw.taskBudgetMinor === undefined || raw.taskBudgetMinor === null ? null
      : numberField(raw.taskBudgetMinor, 'policy.taskBudgetMinor', { min: 0, integer: true, nullable: false, code }),
  };
}

function normalizeRequest(raw, policy) {
  const code = 'provider_routing/invalid_request';
  if (!isObject(raw)) fail(code, 'request must be an object');
  const mode = raw.mode === undefined ? 'auto' : raw.mode;
  if (!ROUTING_MODES.includes(mode)) fail(code, `request.mode must be one of ${ROUTING_MODES.join(', ')}`);
  const modelId = text(raw.modelId, 'request.modelId', { max: 300, code });
  const provider = text(raw.provider, 'request.provider', { max: 200, code });
  if (mode === 'strict' && !modelId) {
    fail('provider_routing/missing_explicit_model', 'strict mode requires an explicit request.modelId');
  }
  const preference = raw.preference === undefined || raw.preference === null
    ? (policy.preference ?? 'balanced')
    : raw.preference;
  if (!PREFERENCES.includes(preference)) fail(code, `request.preference must be one of ${PREFERENCES.join(', ')}`);
  const sensitivity = raw.sensitivity === undefined || raw.sensitivity === null ? 'internal' : raw.sensitivity;
  if (!SENSITIVITY_LEVELS.includes(sensitivity)) {
    fail(code, `request.sensitivity must be one of ${SENSITIVITY_LEVELS.join(', ')}`);
  }
  if (raw.localOnly !== undefined && typeof raw.localOnly !== 'boolean') fail(code, 'request.localOnly must be a boolean');
  const minQuality = raw.minQuality === undefined || raw.minQuality === null ? policy.minQuality
    : numberField(raw.minQuality, 'request.minQuality', { min: 0, max: 100, nullable: false, code });
  const budgetLimitMinor = raw.budgetLimitMinor === undefined || raw.budgetLimitMinor === null ? policy.taskBudgetMinor
    : numberField(raw.budgetLimitMinor, 'request.budgetLimitMinor', { min: 0, integer: true, nullable: false, code });
  let continueFrom = null;
  if (raw.continueFrom !== undefined && raw.continueFrom !== null) {
    if (!isObject(raw.continueFrom)) fail(code, 'request.continueFrom must be an object');
    continueFrom = {
      candidateId: text(raw.continueFrom.candidateId, 'request.continueFrom.candidateId', { required: true, max: 200, code }),
      checkpoint: raw.continueFrom.checkpoint === undefined ? null : raw.continueFrom.checkpoint,
    };
  }
  return {
    mode,
    modelId,
    provider,
    preference,
    sensitivity,
    localOnly: raw.localOnly === true,
    requiredCapabilities: stringList(raw.requiredCapabilities, 'request.requiredCapabilities', code),
    requiredTools: stringList(raw.requiredTools, 'request.requiredTools', code),
    contextTokens: numberField(raw.contextTokens === undefined ? 0 : raw.contextTokens, 'request.contextTokens', {
      min: 0, nullable: false, code,
    }),
    memoryBudgetMb: numberField(raw.memoryBudgetMb, 'request.memoryBudgetMb', { min: 0, code }),
    minQuality,
    budgetLimitMinor,
    estimatedTokens: numberField(raw.estimatedTokens === undefined ? 0 : raw.estimatedTokens, 'request.estimatedTokens', {
      min: 0, nullable: false, code,
    }),
    excludeCandidateIds: stringList(raw.excludeCandidateIds, 'request.excludeCandidateIds', code),
    continueFrom,
  };
}

// ---------------------------------------------------------------------------
// Candidate evaluation
// ---------------------------------------------------------------------------

function explicitRetryMs(failure) {
  let ms = null;
  if (failure.retryAt !== null && failure.retryAt !== undefined) {
    ms = parseTime(failure.retryAt, 'failure.retryAt', 'provider_routing/invalid_inventory');
  }
  if (failure.retryAfterMs !== null && failure.retryAfterMs !== undefined && failure.at) {
    const at = parseTime(failure.at, 'failure.at', 'provider_routing/invalid_inventory');
    const candidate = at + failure.retryAfterMs;
    ms = ms === null ? candidate : Math.max(ms, candidate);
  }
  return ms;
}

function evaluateCandidate(entry, ctx) {
  const blockers = [];
  const add = (code, message, extra = {}) => {
    const i = blockers.findIndex((b) => b.code === code);
    if (i >= 0) blockers[i] = { ...blockers[i], ...extra, message };
    else blockers.push({ code, message, ...extra });
  };
  const { policy, request, runtime, nowMs, localOnly } = ctx;
  const s = entry.status;
  const effectiveFailure = runtime.failures[entry.id] ?? entry.failure;

  // 1. Owner policy (provider enablement, allow/block lists, billing route).
  if (policy.enabledCandidateIds && !policy.enabledCandidateIds.includes(entry.id)) {
    add('policy_disabled', 'candidate is not enabled in routing settings');
  }
  if (policy.allowedProviders && !policy.allowedProviders.includes(entry.provider)) {
    add('policy_provider_not_allowed', `provider "${entry.provider}" is not in the allowed provider list`);
  }
  if (policy.blockedProviders && policy.blockedProviders.includes(entry.provider)) {
    add('policy_provider_blocked', `provider "${entry.provider}" is blocked by policy`);
  }
  if (policy.allowedBillingRoutes && !policy.allowedBillingRoutes.includes(entry.billingRoute)) {
    add('billing_not_allowed', `billing route "${entry.billingRoute}" is not allowed by policy`);
  }

  // 2. Sensitivity / local-only: a remote candidate is never eligible.
  if (localOnly && entry.locality !== 'local') {
    add('local_only', 'local-only work cannot be routed to a remote provider');
  }

  // 3. Independent inventory dimensions. They are never collapsed.
  if (!s.installed) {
    add('not_installed', 'provider/model is not installed');
  } else {
    if (!s.running) add('not_running', 'installed but not running');
    if (!s.authenticated) add('not_authenticated', 'not authenticated');
    if (!s.compatible) add('incompatible', 'adapter/model is incompatible');
    if (s.offline && effectiveFailure?.kind !== 'offline') add('offline', 'offline');
    if (s.rate_limited && effectiveFailure?.kind !== 'rate_limited') add('rate_limited', 'rate limited by the provider');
    if (s.exhausted && effectiveFailure?.kind !== 'quota_exhausted') add('exhausted', 'provider reports usage exhausted (reset time unknown)');
    if (s.unknown) add('unknown', 'health is unknown (not verified)');
    if (!s.healthy && !s.offline && !s.rate_limited && !s.exhausted) add('unhealthy', 'provider is unhealthy');
  }

  // 4. Actual entitlement only — never inferred from billing or a chat plan.
  if (entry.entitlement.status === 'not_entitled') {
    add('not_entitled', 'no entitlement for this provider/billing route');
  } else if (entry.entitlement.status !== 'entitled') {
    add('entitlement_unverified', 'entitlement is not verified');
  } else if (entry.billingRoute === 'api' && entry.entitlement.basis === 'chat_subscription') {
    add('entitlement_unverified', 'a chat subscription does not grant API entitlement');
  }

  // 5. Required capabilities and tools.
  const caps = new Set(entry.capabilities);
  const missingCaps = request.requiredCapabilities.filter((c) => !caps.has(c));
  if (missingCaps.length) add('missing_capability', `missing capabilities: ${missingCaps.join(', ')}`, { missing: missingCaps });
  const tools = new Set(entry.tools);
  const missingTools = request.requiredTools.filter((t) => !tools.has(t));
  if (missingTools.length) add('missing_tool', `missing tools: ${missingTools.join(', ')}`, { missing: missingTools });

  // 6. Context window.
  if (request.contextTokens > 0) {
    if (entry.contextLimit === null) {
      add('context_unknown', 'context limit is unknown', { requiredContextTokens: request.contextTokens });
    } else if (entry.contextLimit < request.contextTokens) {
      add('context_exceeded', `context limit ${entry.contextLimit} is below the required ${request.contextTokens} tokens`, {
        contextLimit: entry.contextLimit, requiredContextTokens: request.contextTokens,
      });
    }
  }

  // 7. Available memory.
  if (request.memoryBudgetMb !== null) {
    if (entry.memoryFootprintMb === null) {
      add('memory_unknown', 'memory footprint is unknown', { memoryBudgetMb: request.memoryBudgetMb });
    } else if (entry.memoryFootprintMb > request.memoryBudgetMb) {
      add('memory_exceeded', `memory footprint ${entry.memoryFootprintMb} MB exceeds the available ${request.memoryBudgetMb} MB`, {
        memoryFootprintMb: entry.memoryFootprintMb, memoryBudgetMb: request.memoryBudgetMb,
      });
    }
  }

  // 8. Measured evidence only, then minimum quality.
  const missingMetrics = METRIC_KEYS.filter((key) => entry.metrics[key] === null);
  if (missingMetrics.length) {
    add('metrics_unmeasured', `unmeasured metrics: ${missingMetrics.join(', ')}`, { missing: missingMetrics });
  } else if (entry.metrics.quality < request.minQuality) {
    add('below_min_quality', `quality ${entry.metrics.quality} is below the minimum ${request.minQuality}`, {
      quality: entry.metrics.quality, minQuality: request.minQuality,
    });
  }

  // 9. Observed failures: distinct classes, cooldown and retry budget.
  const failure = effectiveFailure;
  if (failure) {
    const attempts = runtime.attempts[entry.id] ?? 0;
    const maxRetries = policy.maxRetries;
    const explicitMs = explicitRetryMs(failure);
    if (failure.kind === 'quota_exhausted') {
      if (explicitMs === null || explicitMs > nowMs) {
        add(
          'quota_exhausted',
          explicitMs === null
            ? 'quota exhausted; provider reset time unknown'
            : `quota exhausted until ${iso(explicitMs)}`,
          { retryAt: explicitMs === null ? null : iso(explicitMs), waitable: explicitMs !== null && explicitMs > nowMs, failureKind: failure.kind },
        );
      }
    } else if (failure.kind === 'subscription_expired') {
      add('subscription_expired', 'subscription expired; renewal or another authorized route is required', {
        waitable: false, failureKind: failure.kind,
      });
    } else if (failure.kind === 'invalid_credentials') {
      add('invalid_credentials', 'invalid credentials; sign in again', {
        waitable: false, failureKind: failure.kind,
      });
    } else if (RETRYABLE_FAILURES.has(failure.kind)) {
      if (attempts >= maxRetries) {
        add('retry_limit', `retry limit ${maxRetries} reached (${attempts} failed attempts)`, {
          maxRetries, attempts, waitable: false,
        });
      } else {
        const atMs = failure.at ? parseTime(failure.at, 'failure.at', 'provider_routing/invalid_inventory') : null;
        let retryMs = explicitMs;
        if (atMs !== null) {
          const cooled = atMs + policy.cooldownMs;
          retryMs = retryMs === null ? cooled : Math.max(retryMs, cooled);
        }
        const label = failure.kind === 'offline' ? 'offline'
          : failure.kind === 'rate_limited' ? 'rate limited' : 'temporary failure';
        if (retryMs === null) {
          add(failure.kind, failure.kind === 'temporary_failure' ? 'temporary failure; retry time unknown' : label, {
            retryAt: null, waitable: false, failureKind: failure.kind,
          });
        } else if (retryMs > nowMs) {
          add(failure.kind, `${label}; retry after ${iso(retryMs)}`, {
            retryAt: iso(retryMs), waitable: true, failureKind: failure.kind, attempts, maxRetries,
          });
        }
        // Cooldown elapsed and retry budget remains: the candidate is retryable.
      }
    }
  }

  // 10. Budget, then global and per-provider spend caps.
  const cost = entry.metrics.marginalCostPer1KMinor === null
    ? null
    : Math.ceil((entry.metrics.marginalCostPer1KMinor * request.estimatedTokens) / 1000);
  if (cost !== null) {
    if (request.budgetLimitMinor !== null && cost > request.budgetLimitMinor) {
      add('budget_exceeded', `estimated marginal cost ${cost} minor exceeds the task budget ${request.budgetLimitMinor}`, {
        estimatedCostMinor: cost, budgetLimitMinor: request.budgetLimitMinor,
      });
    }
    if (policy.spendCapMinor !== null) {
      const spent = runtime.spend.totalMinor;
      if (spent > policy.spendCapMinor || spent + cost > policy.spendCapMinor) {
        add('spend_cap', `global spend cap ${policy.spendCapMinor} would be exceeded (spent ${spent}, estimated ${cost})`, {
          scope: 'global', capMinor: policy.spendCapMinor, spentMinor: spent,
          estimatedCostMinor: cost, remainingMinor: Math.max(0, policy.spendCapMinor - spent),
        });
      }
    }
    const providerCap = Object.prototype.hasOwnProperty.call(policy.providerSpendCapsMinor, entry.provider)
      ? policy.providerSpendCapsMinor[entry.provider] : null;
    if (providerCap !== null) {
      const spent = runtime.spend.byProvider[entry.provider] ?? 0;
      if (spent > providerCap || spent + cost > providerCap) {
        add('spend_cap', `spend cap for ${entry.provider} is ${providerCap} (spent ${spent}, estimated ${cost})`, {
          scope: 'provider', provider: entry.provider, capMinor: providerCap, spentMinor: spent,
          estimatedCostMinor: cost, remainingMinor: Math.max(0, providerCap - spent),
        });
      }
    }
  }

  blockers.sort((a, b) => {
    const ao = BLOCKER_ORDER.has(a.code) ? BLOCKER_ORDER.get(a.code) : 999;
    const bo = BLOCKER_ORDER.has(b.code) ? BLOCKER_ORDER.get(b.code) : 999;
    return ao - bo || cmp(a.code, b.code);
  });

  let waitUntil = null;
  if (blockers.length > 0 && blockers.every((b) => b.waitable === true && typeof b.retryAt === 'string')) {
    waitUntil = blockers.reduce((max, b) => (Date.parse(b.retryAt) > Date.parse(max) ? b.retryAt : max), blockers[0].retryAt);
  }
  return { blockers, waitUntil, estimatedCostMinor: cost };
}

// ---------------------------------------------------------------------------
// Reconciled checkpoints and handoff
// ---------------------------------------------------------------------------

function sanitizeCheckpoint(value, path, omitted) {
  if (Array.isArray(value)) return value.map((v, i) => sanitizeCheckpoint(v, `${path}[${i}]`, omitted));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      const childPath = path ? `${path}.${key}` : key;
      if (SECRET_KEY_RE.test(key)) { omitted.push(childPath); continue; }
      out[key] = sanitizeCheckpoint(child, childPath, omitted);
    }
    return out;
  }
  if (typeof value === 'string' && SECRET_VALUE_RE.test(value)) {
    omitted.push(path);
    return '[REDACTED]';
  }
  return value;
}

function buildCheckpointSummary(checkpoint) {
  const omitted = [];
  const sanitized = sanitizeCheckpoint(checkpoint, '', omitted);
  const out = { ...sanitized, omittedFields: [...new Set(omitted)].sort(cmp) };
  return out;
}

/**
 * Validate that a checkpoint is explicitly reconciled before any handoff.
 * `reconciled: true`, a valid `reconciledAt`, an id, revision and baseCommit
 * are required; unresolved attempts, outstanding charges or uncertain
 * external actions block the handoff. The returned summary strips
 * credential-looking fields (and reports their paths in omittedFields).
 */
export function validateReconciledCheckpoint(checkpoint, { now } = {}) {
  const blockers = [];
  const push = (code, field, message) => blockers.push({ code, field, message });
  if (!isObject(checkpoint)) {
    push('checkpoint_missing', 'checkpoint', 'a handoff checkpoint is required');
  } else {
    if (typeof checkpoint.id !== 'string' || !checkpoint.id.trim()) {
      push('checkpoint_invalid', 'id', 'checkpoint.id is required');
    }
    if (checkpoint.revision === undefined || checkpoint.revision === null || checkpoint.revision === '') {
      push('checkpoint_invalid', 'revision', 'checkpoint.revision is required');
    }
    if (typeof checkpoint.baseCommit !== 'string' || !checkpoint.baseCommit.trim()) {
      push('checkpoint_invalid', 'baseCommit', 'checkpoint.baseCommit is required');
    }
    if (checkpoint.reconciled !== true) {
      push('checkpoint_not_reconciled', 'reconciled', 'checkpoint is not marked reconciled');
    }
    let reconciledMs = null;
    if (checkpoint.reconciledAt === undefined || checkpoint.reconciledAt === null) {
      push('checkpoint_reconciliation_time_missing', 'reconciledAt', 'checkpoint.reconciledAt is required');
    } else {
      try {
        reconciledMs = parseTime(checkpoint.reconciledAt, 'checkpoint.reconciledAt', 'provider_routing/invalid_checkpoint');
      } catch {
        push('checkpoint_invalid', 'reconciledAt', 'checkpoint.reconciledAt must be an ISO-8601 timestamp');
      }
      if (reconciledMs !== null && now !== undefined && now !== null) {
        const nowMs = parseTime(now, 'now', 'provider_routing/invalid_clock');
        if (reconciledMs > nowMs) {
          push('checkpoint_invalid', 'reconciledAt', 'checkpoint.reconciledAt is in the future');
        }
      }
    }
    for (const field of ['unresolvedAttempts', 'outstandingCharges', 'uncertainExternalActions']) {
      const v = checkpoint[field];
      if (v === undefined) continue;
      if (!Array.isArray(v)) {
        push('checkpoint_invalid', field, `checkpoint.${field} must be an array`);
      } else if (v.length > 0) {
        push('checkpoint_not_reconciled', field, `${v.length} unresolved ${field} block the handoff`);
      }
    }
  }
  const reconciled = blockers.length === 0;
  return deepFreeze({
    reconciled,
    blockers,
    checkpoint: reconciled ? buildCheckpointSummary(checkpoint) : null,
  });
}

// ---------------------------------------------------------------------------
// Ranking and options
// ---------------------------------------------------------------------------

function scoreEligible(eligible, preference) {
  if (eligible.length === 0) return new Map();
  const weights = PREFERENCE_WEIGHTS[preference];
  const maxCost = Math.max(...eligible.map((e) => e.estimatedCostMinor));
  const maxLatency = Math.max(...eligible.map((e) => e.entry.metrics.latencyMs));
  const out = new Map();
  for (const e of eligible) {
    const m = e.entry.metrics;
    const components = {
      quality: round6(m.quality / 100),
      success: round6(m.successRate),
      availability: round6(m.availability),
      latency: round6(maxLatency > 0 ? 1 - m.latencyMs / maxLatency : 1),
      cost: round6(maxCost > 0 ? 1 - e.estimatedCostMinor / maxCost : 1),
    };
    const score = round6(
      weights.quality * components.quality
      + weights.success * components.success
      + weights.availability * components.availability
      + weights.latency * components.latency
      + weights.cost * components.cost,
    );
    out.set(e.entry.id, { score, components: Object.freeze(components) });
  }
  return out;
}

function compareRanked(a, b) {
  if (a.ranking.score !== b.ranking.score) return b.ranking.score - a.ranking.score;
  if (a.estimatedCostMinor !== b.estimatedCostMinor) return a.estimatedCostMinor - b.estimatedCostMinor;
  if (a.entry.metrics.latencyMs !== b.entry.metrics.latencyMs) return a.entry.metrics.latencyMs - b.entry.metrics.latencyMs;
  if (a.entry.metrics.quality !== b.entry.metrics.quality) return b.entry.metrics.quality - a.entry.metrics.quality;
  if (a.entry.metrics.successRate !== b.entry.metrics.successRate) return b.entry.metrics.successRate - a.entry.metrics.successRate;
  return cmp(a.entry.id, b.entry.id);
}

function buildOptions({ mode, localOnly, blockers, waitUntil, inventoryCount, evaluatedCount, localityById }) {
  const relevant = localOnly
    ? blockers.filter((b) => !b.candidateId || localityById.get(b.candidateId) === 'local')
    : blockers;
  const codes = new Set(relevant.map((b) => b.code));
  if (evaluatedCount === 0) codes.add('no_candidates');
  const options = [];
  const seen = new Set();
  const push = (code, label, requiresOwner, { fromCodes = [code], retryAt } = {}) => {
    if (seen.has(code)) return;
    seen.add(code);
    const src = new Set(fromCodes);
    const providers = [...new Set(relevant.filter((b) => src.has(b.code)).map((b) => b.provider).filter(Boolean))].sort(cmp);
    const option = { code, label, requiresOwner };
    if (providers.length > 0) option.providers = providers;
    if (retryAt) option.retryAt = retryAt;
    options.push(option);
  };
  const has = (...list) => list.some((c) => codes.has(c));

  if (waitUntil) {
    push('wait', `Wait until ${waitUntil}; no eligible candidate is available before then`, false, { fromCodes: [], retryAt: waitUntil });
  }
  if (!waitUntil && !has('retry_limit') && has('temporary_failure', 'rate_limited')) {
    push('wait_for_provider_reset', 'Wait for the provider cooldown/rate-limit window to end, then test again', false, {
      fromCodes: ['temporary_failure', 'rate_limited'],
    });
  }
  if (has('unknown', 'unhealthy', 'offline')) {
    push('test_connection', 'Run the provider connection/health test again', false, { fromCodes: ['unknown', 'unhealthy', 'offline'] });
  }
  if (has('not_authenticated', 'invalid_credentials')) {
    push('reauthenticate', 'Sign in again or replace the invalid credentials', false, { fromCodes: ['not_authenticated', 'invalid_credentials'] });
  }
  if (has('subscription_expired')) push('renew_subscription', 'Renew the expired subscription', true, { fromCodes: ['subscription_expired'] });
  if (has('not_running')) push('start_runtime', 'Start the provider runtime or service', false, { fromCodes: ['not_running'] });
  if (has('not_installed')) push('install_provider', 'Install the provider or local runtime', true, { fromCodes: ['not_installed'] });
  if (localOnly) push('enable_local_model', 'Enable or install a local model; local-only work stays local', true, { fromCodes: [] });
  if (has('policy_disabled', 'policy_provider_not_allowed', 'policy_provider_blocked')) {
    push('enable_provider', 'Review provider enablement and allow-list settings', true, {
      fromCodes: ['policy_disabled', 'policy_provider_not_allowed', 'policy_provider_blocked'],
    });
  }
  if (has('billing_not_allowed')) push('review_billing_policy', 'Review the allowed billing routes', true, { fromCodes: ['billing_not_allowed'] });
  if (has('not_entitled', 'entitlement_unverified')) {
    push('review_entitlement', 'Verify actual entitlement (a chat subscription never grants API access)', true, {
      fromCodes: ['not_entitled', 'entitlement_unverified'],
    });
  }
  if (has('retry_limit')) push('reset_retry_budget', 'Fix the cause, then explicitly reset the retry budget', true, { fromCodes: ['retry_limit'] });
  if (has('handoff_checkpoint_unreconciled')) {
    push('reconcile_checkpoint', 'Reconcile the checkpoint before handing off', false, { fromCodes: ['handoff_checkpoint_unreconciled'] });
  }
  if (has('context_exceeded')) push('reduce_context', 'Reduce the context below the candidate limit or choose a larger-context candidate', true, { fromCodes: ['context_exceeded'] });
  if (has('memory_exceeded')) push('reduce_memory_or_free_memory', 'Free memory or choose a smaller-memory candidate', true, { fromCodes: ['memory_exceeded'] });
  if (has('below_min_quality')) push('adjust_min_quality', 'Explicitly review the minimum-quality threshold for this task', true, { fromCodes: ['below_min_quality'] });
  if (has('budget_exceeded')) push('raise_task_budget', 'Explicitly approve a larger task budget', true, { fromCodes: ['budget_exceeded'] });
  if (has('spend_cap')) push('raise_spend_cap', 'Explicitly approve a larger spend cap', true, { fromCodes: ['spend_cap'] });
  if (has('quota_exhausted', 'exhausted')) push('review_quota', 'Review quota/reset timing with the provider; never retry before reset or rotate accounts', true, { fromCodes: ['quota_exhausted', 'exhausted'] });
  if (has('metrics_unmeasured', 'context_unknown', 'memory_unknown')) {
    push('measure_provider', 'Run a measured capability check to fill unknown metrics', false, {
      fromCodes: ['metrics_unmeasured', 'context_unknown', 'memory_unknown'],
    });
  }
  if (has('missing_capability', 'missing_tool')) push('choose_capable_provider', 'Choose a candidate that declares the required capabilities/tools', false, { fromCodes: ['missing_capability', 'missing_tool'] });
  if (has('incompatible')) push('update_adapter', 'Update or install a compatible provider adapter', true, { fromCodes: ['incompatible'] });
  if (has('strict_model_not_found', 'strict_model_ambiguous')) push('choose_explicit_model', 'Choose a valid explicit model id', true, { fromCodes: ['strict_model_not_found', 'strict_model_ambiguous'] });
  if (mode === 'strict') push('switch_to_auto', 'Explicitly switch selection mode to Auto (never done automatically)', true, { fromCodes: [] });
  if (evaluatedCount === 0) push('add_provider', `Discover and enable a provider candidate (inventory has ${inventoryCount})`, true, { fromCodes: [] });
  return options;
}

// ---------------------------------------------------------------------------
// Main decision
// ---------------------------------------------------------------------------

function isSatisfiedByAll(blockers, waitUntil) {
  return blockers.length > 0 && waitUntil !== null;
}

function summarizeTopBlockers(topBlockers, evaluated) {
  const result = [];
  for (const b of topBlockers) {
    const entry = evaluated.find((e) => e.entry.id === b.candidateId);
    const out = { ...b };
    if (entry) {
      out.provider = entry.entry.provider;
      out.model = entry.entry.model;
    }
    result.push(out);
  }
  return result;
}

/**
 * Decide one provider route.
 *
 * @param {object} input
 * @param {Array} input.inventory candidate inventory records
 * @param {object} [input.request] task requirements / preference / mode
 * @param {object} [input.policy] owner policy (enablement, local-only, budgets, caps, cooldown/retries)
 * @param {object|null} [input.runtime] failure/attempt/spend state from recordRoutingOutcome
 * @param {string|number} input.now deterministic clock (required)
 */
export function decideProviderRoute(input) {
  if (!isObject(input)) fail('provider_routing/invalid_input', 'decideProviderRoute expects an input object');
  const nowMs = requireNow(input.now);
  const nowIso = iso(nowMs);
  const code = 'provider_routing/invalid_inventory';
  if (!Array.isArray(input.inventory)) fail(code, 'inventory must be an array');
  const allEntries = input.inventory.map((e, i) => normalizeInventoryEntry(e, i));
  const seen = new Set();
  for (const e of allEntries) {
    if (seen.has(e.id)) fail(code, `duplicate inventory id "${e.id}"`);
    seen.add(e.id);
  }
  const policy = normalizePolicy(input.policy);
  const request = normalizeRequest(input.request === undefined ? {} : input.request, policy);
  const runtime = normalizeRuntime(input.runtime);
  const localOnly = request.localOnly === true || policy.localOnly === true
    || LOCAL_ONLY_SENSITIVITIES.includes(request.sensitivity);
  const excludeSet = new Set(request.excludeCandidateIds);
  const inventory = allEntries.filter((e) => !excludeSet.has(e.id));
  const ctx = { policy, request, runtime, nowMs, localOnly };

  const evaluated = inventory.map((entry) => {
    const r = evaluateCandidate(entry, ctx);
    return { entry, ...r };
  });
  const eligible = evaluated.filter((e) => e.blockers.length === 0);
  const ranking = scoreEligible(eligible, request.preference);
  for (const e of eligible) e.ranking = ranking.get(e.entry.id);
  const ranked = [...eligible].sort(compareRanked);
  for (let i = 0; i < ranked.length; i += 1) ranked[i].rank = i + 1;
  const waitCandidates = evaluated.filter((e) => e.waitUntil !== null);
  const waitUntil = waitCandidates.length === 0 ? null
    : waitCandidates.map((e) => e.waitUntil).sort(cmp)[0];

  let outcome;
  let chosen = null;
  let strict = null;
  const strictBlockers = [];
  let explicit = null;

  if (request.mode === 'strict') {
    const wanted = request.modelId;
    const matches = inventory.filter((entry) => (
      entry.id === wanted
      || (entry.model === wanted && (request.provider === null || entry.provider === request.provider))
    ));
    strict = {
      requestedModelId: wanted,
      provider: request.provider,
      matchedCandidateIds: matches.map((m) => m.id),
      matchedCandidateId: matches.length === 1 ? matches[0].id : null,
      fixed: true,
    };
    if (matches.length === 0) {
      strictBlockers.push({
        code: 'strict_model_not_found',
        message: `explicit model "${wanted}"${request.provider ? ` for provider "${request.provider}"` : ''} is not in the inventory`,
        modelId: wanted,
        provider: request.provider,
      });
      outcome = 'blocked';
    } else if (matches.length > 1) {
      strictBlockers.push({
        code: 'strict_model_ambiguous',
        message: `explicit model "${wanted}" matches multiple candidates: ${matches.map((m) => m.id).join(', ')}`,
        modelId: wanted,
        candidateIds: matches.map((m) => m.id),
      });
      outcome = 'blocked';
    } else {
      explicit = evaluated.find((e) => e.entry.id === matches[0].id);
      strictBlockers.push(...explicit.blockers);
      if (explicit.blockers.length === 0) { chosen = explicit; outcome = 'selected'; }
      else { outcome = isSatisfiedByAll(explicit.blockers, explicit.waitUntil) ? 'wait' : 'blocked'; }
    }
  } else if (ranked.length > 0) {
    chosen = ranked[0];
    outcome = 'selected';
  } else {
    outcome = waitCandidates.length > 0 ? 'wait' : 'blocked';
  }

  // Optional mid-task switch guard: any move to a different candidate is a
  // handoff and is only authorised from a reconciled checkpoint.
  let handoff = null;
  let handoffBlocked = null;
  if (chosen && request.continueFrom && chosen.entry.id !== request.continueFrom.candidateId) {
    const from = request.continueFrom.candidateId;
    const check = validateReconciledCheckpoint(request.continueFrom.checkpoint, { now: nowMs });
    if (!check.reconciled) {
      handoffBlocked = { fromCandidateId: from, toCandidateId: chosen.entry.id, check };
      handoff = {
        required: true, allowed: false, fromCandidateId: from,
        toCandidateId: chosen.entry.id, checkpoint: null, blockers: check.blockers,
        reason: 'handoff requires a reconciled checkpoint',
      };
      chosen = null;
      outcome = 'blocked';
    } else {
      handoff = {
        required: true, allowed: true, fromCandidateId: from,
        toCandidateId: chosen.entry.id, checkpoint: check.checkpoint,
      };
    }
  }

  // ---- rejected alternatives -------------------------------------------------
  const chosenId = chosen ? chosen.entry.id : null;
  const rejected = [];
  for (const ev of evaluated) {
    if (ev.entry.id === chosenId) continue;
    const base = { candidateId: ev.entry.id, provider: ev.entry.provider, model: ev.entry.model };
    if (request.mode === 'strict') {
      if (explicit && ev.entry.id === explicit.entry.id) {
        const primary = ev.blockers[0];
        rejected.push({
          ...base,
          code: primary.code,
          codes: ev.blockers.map((b) => b.code),
          reason: primary.message,
          blockers: ev.blockers,
          retryAt: ev.waitUntil,
          estimatedCostMinor: ev.estimatedCostMinor,
        });
      } else if (handoffBlocked && ev.entry.id === handoffBlocked.toCandidateId) {
        rejected.push({
          ...base, code: 'handoff_checkpoint_unreconciled',
          codes: ['handoff_checkpoint_unreconciled'],
          reason: 'handoff requires a reconciled checkpoint', retryAt: null,
        });
      } else {
        rejected.push({
          ...base, code: 'strict_model_fixed', codes: ['strict_model_fixed'],
          reason: 'explicit selection is strict; this candidate is never substituted automatically',
          retryAt: null,
        });
      }
      continue;
    }
    if (ev.blockers.length > 0) {
      const primary = ev.blockers[0];
      const reason = ev.blockers.length > 1
        ? `${primary.message}; also ${ev.blockers.slice(1).map((b) => b.code).join(', ')}`
        : primary.message;
      rejected.push({
        ...base,
        code: primary.code,
        codes: ev.blockers.map((b) => b.code),
        reason,
        blockers: ev.blockers,
        retryAt: ev.waitUntil,
        estimatedCostMinor: ev.estimatedCostMinor,
      });
      continue;
    }
    if (handoffBlocked) {
      rejected.push({
        ...base, code: 'handoff_checkpoint_unreconciled',
        codes: ['handoff_checkpoint_unreconciled'],
        reason: 'switching to this candidate requires a reconciled checkpoint', retryAt: null,
      });
      continue;
    }
    const r = ranking.get(ev.entry.id);
    const chosenRanking = chosen ? ranking.get(chosen.entry.id) : null;
    rejected.push({
      ...base,
      code: 'lower_ranked',
      codes: ['lower_ranked'],
      reason: `ranked below the selected candidate (score ${r.score}${chosenRanking ? ` vs ${chosenRanking.score}` : ''})`,
      score: r.score,
      rank: ev.rank ?? null,
      retryAt: null,
      estimatedCostMinor: ev.estimatedCostMinor,
    });
  }

  // ---- top-level blockers ----------------------------------------------------
  let topBlockers = [];
  if (outcome !== 'selected') {
    if (request.mode === 'strict') {
      topBlockers = explicit
        ? explicit.blockers.map((b) => ({ ...b, candidateId: explicit.entry.id }))
        : strictBlockers.map((b) => ({ ...b }));
    } else {
      for (const ev of evaluated) {
        for (const b of ev.blockers) topBlockers.push({ ...b, candidateId: ev.entry.id });
      }
    }
    if (handoffBlocked) {
      topBlockers.push({
        code: 'handoff_checkpoint_unreconciled',
        message: `handoff from "${handoffBlocked.fromCandidateId}" to "${handoffBlocked.toCandidateId}" requires a reconciled checkpoint (${handoffBlocked.check.blockers.map((b) => b.code).join(', ')})`,
        candidateId: handoffBlocked.toCandidateId,
        checkpointBlockers: handoffBlocked.check.blockers,
      });
    }
    if (evaluated.length === 0 && request.mode === 'auto') {
      topBlockers.push({
        code: 'no_candidates',
        message: inventory.length === 0 ? 'the inventory is empty' : 'no candidates remain after exclusions',
      });
    }
    topBlockers.sort((a, b) => {
      const ao = BLOCKER_ORDER.has(a.code) ? BLOCKER_ORDER.get(a.code) : 999;
      const bo = BLOCKER_ORDER.has(b.code) ? BLOCKER_ORDER.get(b.code) : 999;
      return ao - bo || cmp(String(a.candidateId ?? ''), String(b.candidateId ?? ''));
    });
    topBlockers = summarizeTopBlockers(topBlockers, evaluated);
  }

  // ---- selected view ---------------------------------------------------------
  let selected = null;
  if (chosen) {
    const r = ranking.get(chosen.entry.id);
    const m = chosen.entry.metrics;
    selected = {
      candidateId: chosen.entry.id,
      provider: chosen.entry.provider,
      model: chosen.entry.model,
      version: chosen.entry.version,
      digest: chosen.entry.digest,
      locality: chosen.entry.locality,
      capabilities: [...chosen.entry.capabilities],
      tools: [...chosen.entry.tools],
      contextLimit: chosen.entry.contextLimit,
      memoryFootprintMb: chosen.entry.memoryFootprintMb,
      billingRoute: chosen.entry.billingRoute,
      lastCheckAt: chosen.entry.lastCheckAt,
      estimatedTokens: request.estimatedTokens,
      estimatedCostMinor: chosen.estimatedCostMinor,
      preference: request.preference,
      score: r.score,
      components: { ...r.components },
      weights: { ...PREFERENCE_WEIGHTS[request.preference] },
      quality: m.quality,
      successRate: m.successRate,
      availability: m.availability,
      latencyMs: m.latencyMs,
      marginalCostPer1KMinor: m.marginalCostPer1KMinor,
    };
  }

  // ---- options ---------------------------------------------------------------
  let options = [];
  const effectiveWaitUntil = outcome === 'wait'
    ? (request.mode === 'strict' && explicit ? explicit.waitUntil : waitUntil)
    : null;
  if (outcome !== 'selected') {
    const localityById = new Map(evaluated.map((e) => [e.entry.id, e.entry.locality]));
    options = buildOptions({
      mode: request.mode, localOnly, blockers: topBlockers, waitUntil: effectiveWaitUntil,
      inventoryCount: inventory.length, evaluatedCount: evaluated.length, localityById,
    });
  }

  // ---- short reason ----------------------------------------------------------
  let reason;
  if (outcome === 'selected' && selected) {
    if (request.mode === 'strict') {
      reason = `Strict explicit selection "${selected.provider}/${selected.model}" allowed; no substitution performed.`;
    } else {
      reason = `${request.preference[0].toUpperCase()}${request.preference.slice(1)} auto pick "${selected.provider}/${selected.model}": `
        + `score ${selected.score}; quality ${selected.quality}/100; success ${pct(selected.successRate)}; `
        + `est. marginal cost ${selected.estimatedCostMinor} minor; latency ${selected.latencyMs} ms.`;
    }
  } else if (outcome === 'wait') {
    const waiting = waitCandidates
      .filter((e) => e.waitUntil !== null)
      .map((e) => `${e.entry.provider}/${e.entry.model} until ${e.waitUntil}`);
    if (request.mode === 'strict' && explicit) {
      reason = `Strict "${request.modelId}" is temporarily unavailable: ${explicit.blockers[0].message}. No switch performed.`;
    } else {
      reason = `Waiting — no eligible candidate now; ${waiting.slice(0, 2).join('; ')}${waiting.length > 2 ? `; +${waiting.length - 2} more` : ''}`;
    }
  } else if (handoffBlocked) {
    reason = `Blocked: handoff from "${handoffBlocked.fromCandidateId}" to "${handoffBlocked.toCandidateId}" requires a reconciled checkpoint `
      + `(${handoffBlocked.check.blockers.map((b) => b.code).join(', ')}).`;
  } else if (request.mode === 'strict') {
    const primary = topBlockers[0];
    reason = primary
      ? `Strict "${request.modelId}" blocked: ${primary.code} — ${primary.message}.`
      : `Strict "${request.modelId}" blocked.`;
  } else {
    const primary = topBlockers[0];
    reason = primary
      ? `No eligible candidate — ${primary.candidateId ? `${primary.candidateId}: ` : ''}${primary.message}`
        + `${topBlockers.length > 1 ? ` (+${topBlockers.length - 1} more blockers)` : ''}`
      : 'No eligible candidate.';
  }

  return deepFreeze({
    schema: PROVIDER_ROUTING_SCHEMA,
    decidedAt: nowIso,
    mode: request.mode,
    preference: request.preference,
    localOnly,
    outcome,
    selected,
    reason: truncate(reason),
    rejected,
    blockers: topBlockers,
    options,
    waitUntil: effectiveWaitUntil,
    eligibleCandidateIds: ranked.map((e) => e.entry.id),
    strict,
    handoff,
    counts: {
      inventory: allEntries.length,
      evaluated: evaluated.length,
      eligible: eligible.length,
    },
  });
}

/**
 * Plan a handoff to another provider candidate. The checkpoint is validated
 * first; nothing is routed unless it is explicitly reconciled. The source
 * candidate is excluded from the destination choice and the same Auto/strict
 * filters, local-only rules, caps and cooldowns apply.
 */
export function planProviderHandoff(input) {
  if (!isObject(input)) fail('provider_routing/invalid_input', 'planProviderHandoff expects an input object');
  const nowMs = requireNow(input.now);
  const nowIso = iso(nowMs);
  const code = 'provider_routing/invalid_handoff';
  const fromCandidateId = text(input.fromCandidateId, 'fromCandidateId', { required: true, max: 200, code });
  if (!Array.isArray(input.inventory)) fail('provider_routing/invalid_inventory', 'inventory must be an array');
  const check = validateReconciledCheckpoint(input.checkpoint, { now: nowMs });

  if (!check.reconciled) {
    const details = check.blockers.map((b) => ({ ...b, detail: b.code, code: 'handoff_checkpoint_unreconciled' }));
    return deepFreeze({
      schema: PROVIDER_ROUTING_HANDOFF_SCHEMA,
      decidedAt: nowIso,
      allowed: false,
      outcome: 'blocked',
      code: 'handoff_checkpoint_unreconciled',
      reason: truncate(`Handoff requires a reconciled checkpoint — ${check.blockers.map((b) => b.message).join('; ')}`),
      blockers: details,
      options: [{ code: 'reconcile_checkpoint', label: 'Reconcile the checkpoint before handing off', requiresOwner: false }],
      from: { candidateId: fromCandidateId },
      to: null,
      checkpoint: null,
      route: null,
    });
  }

  const allEntries = input.inventory.map((e, i) => normalizeInventoryEntry(e, i));
  const fromEntry = allEntries.find((e) => e.id === fromCandidateId) ?? null;
  const from = fromEntry
    ? { candidateId: fromEntry.id, provider: fromEntry.provider, model: fromEntry.model, locality: fromEntry.locality }
    : { candidateId: fromCandidateId, provider: null, model: null, locality: null };

  const request = { ...(isObject(input.request) ? input.request : {}) };
  delete request.continueFrom;
  if (request.mode === undefined) request.mode = 'auto';
  request.excludeCandidateIds = [...new Set([...(Array.isArray(request.excludeCandidateIds) ? request.excludeCandidateIds : []), fromCandidateId])];
  const route = decideProviderRoute({
    inventory: input.inventory,
    request,
    policy: input.policy,
    runtime: input.runtime === undefined ? null : input.runtime,
    now: nowMs,
  });

  if (route.outcome !== 'selected') {
    return deepFreeze({
      schema: PROVIDER_ROUTING_HANDOFF_SCHEMA,
      decidedAt: nowIso,
      allowed: false,
      outcome: route.outcome,
      code: 'handoff_no_eligible_destination',
      reason: truncate(`Handoff not allowed: ${route.reason}`),
      blockers: route.blockers,
      options: route.options,
      from,
      to: null,
      checkpoint: check.checkpoint,
      route,
    });
  }
  const to = route.selected;
  return deepFreeze({
    schema: PROVIDER_ROUTING_HANDOFF_SCHEMA,
    decidedAt: nowIso,
    allowed: true,
    outcome: 'selected',
    code: 'handoff_authorized',
    reason: truncate(`Reconciled checkpoint "${check.checkpoint.id}" allows handoff from "${from.provider ?? fromCandidateId}/${from.model ?? '?'}" to "${to.provider}/${to.model}".`),
    blockers: [],
    options: [],
    from,
    to,
    checkpoint: check.checkpoint,
    route,
  });
}
