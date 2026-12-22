/**
 * V7 C1 — deterministic, in-memory budget ledger for unattended spending.
 *
 * This module is the money/compute gate for the C1 slice: scope limits,
 * daily/monthly windows, atomic reservation of the estimated MAXIMUM before
 * dispatch, measured reconciliation with explicit overrun acknowledgement,
 * immutable usage entries and scope usage snapshots.
 *
 * It is deliberately pure and self-contained:
 *   - no network, no provider calls, no billing, no timers, no randomness;
 *   - every timestamp comes from the injected `clock` (or an explicit `at`),
 *     so the same call sequence produces the same serialized state;
 *   - no wall-clock fallback when a clock is supplied; IDs are deterministic
 *     counters (never random), so equal histories serialize byte-for-byte;
 *   - persistence is pluggable through `serialize()` / `BudgetLedger.restore()`.
 *     A durable adapter calls reserve()/reconcile() in one process owner.
 *
 * Safety invariants (enforced by construction and exercised by tests):
 *   1. A reservation is committed only after every applicable limit passes.
 *      reserve() is fully synchronous: check + append happen in one JS turn
 *      with no `await`, so concurrent async callers cannot both consume the
 *      same headroom.  `runExclusive(cb)` serializes async callbacks on a
 *      promise chain for callers that want a single-writer section.
 *   2. After every successful reserve, for every applicable limit/window:
 *         settled usage in the window + ALL outstanding holds on that scope
 *         <= effective limit (limit - reserved headroom).
 *      Outstanding holds count against every current window (including after
 *      a day/month reset) until they are settled, released or quarantined.
 *      Only an explicitly acknowledged overrun reconciliation may push usage
 *      above a cap; the ledger then records the truth and denies further
 *      reservations in that scope until the next reset/reconfiguration.
 *   3. Unknown cost is never zero.  `kind: 'unknown'` entries carry
 *      `amountMinor: null` (a numeric amount, including 0, is rejected) and
 *      block further paid reservations in any overlapping scope until a
 *      resolution entry is appended through resolveUnknown().
 *   4. A variable/unknown priced request with no explicit `ceilingMinor` is
 *      denied (attended asks for a ceiling; unattended is blocked).  A new
 *      unattended profile (and the implicit `default` profile) has an
 *      `additionalPaidLimitMinor` of 0 until configured.
 *   5. `usesPaidApi: true` requires an explicit, unexpired, unrevoked,
 *      scope-matching billing permission.  The ledger never chooses,
 *      substitutes or falls back to a provider: it only answers for the
 *      exact requested provider.  BUDGET_PAID_API_FALLBACK is 'disabled'.
 *   6. Usage entries are append-only and frozen; nothing in this module ever
 *      mutates or removes one.  Snapshots are plain derived views and
 *      recordScopeSnapshot() persists an immutable copy in the ledger state.
 *
 * Monetary values are non-negative safe integers in the ledger's single
 * minor-unit currency.  There is no implicit FX conversion: a request in a
 * different currency is denied with `currency_mismatch`, and a limit in a
 * different currency is rejected.  majorToMinor() is an exact decimal helper
 * (string/BigInt based) for callers converting human quotes.
 */

export const BUDGET_LEDGER_SCHEMA = 'shall.budgetLedger.state.v1';
export const BUDGET_LEDGER_SNAPSHOT_SCHEMA = 'shall.budgetLedger.snapshot.v1';
export const BUDGET_LEDGER_DECISION_SCHEMA = 'shall.budgetLedger.decision.v1';

export const BUDGET_SCOPE_TYPES = Object.freeze([
  'account',
  'workspace',
  'project',
  'team',
  'provider',
  'task',
  'overnight_session',
]);

/** Scope type -> request.scope key. */
export const BUDGET_SCOPE_ID_KEYS = Object.freeze({
  account: 'accountId',
  workspace: 'workspaceId',
  project: 'projectId',
  team: 'teamId',
  provider: 'providerId',
  task: 'taskId',
  overnight_session: 'overnightSessionId',
});

export const BUDGET_USAGE_KINDS = Object.freeze(['measured', 'estimated', 'included', 'unknown']);
export const BUDGET_USAGE_CATEGORIES = Object.freeze([
  'prompt',
  'output',
  'retry',
  'review',
  'media_generation',
  'tool_fee',
  'cloud_job',
  'other',
]);
export const BUDGET_PRICING_MODES = Object.freeze(['fixed', 'variable', 'unknown']);
export const BUDGET_ROUNDING_MODES = Object.freeze(['half_up', 'floor', 'ceil', 'reject']);

export const BUDGET_DEFAULT_CONFIG = Object.freeze({
  timezone: 'UTC',
  currency: 'USD',
  reservationTtlMs: 24 * 60 * 60 * 1000,
  softWarnRatio: 0.8,
});

export const BUDGET_MAX_RESERVATION_TTL_MS = 366 * 24 * 60 * 60 * 1000;
export const BUDGET_DEFAULT_UNATTENDED_PROFILE_ID = 'default';
export const BUDGET_PAID_API_FALLBACK = 'disabled';

export const BUDGET_DENIAL_CODES = Object.freeze({
  currencyMismatch: 'currency_mismatch',
  specificCeilingRequired: 'specific_ceiling_required',
  paidApiPermissionRequired: 'paid_api_permission_required',
  unresolvedUnknownCost: 'unresolved_unknown_cost',
  unattendedAdditionalPaidDisabled: 'unattended_additional_paid_disabled',
  unattendedPaidBudgetExceeded: 'unattended_paid_budget_exceeded',
  perCallCapExceeded: 'per_call_cap_exceeded',
  budgetExceeded: 'budget_exceeded',
});

export class BudgetLedgerError extends Error {
  constructor(code, message, details = {}) {
    super(`${code}: ${message}`);
    this.name = 'BudgetLedgerError';
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details = {}) {
  throw new BudgetLedgerError(code, message, details);
}

const SCOPE_KEYS = Object.values(BUDGET_SCOPE_ID_KEYS);
const SCOPE_KEY_SET = new Set(SCOPE_KEYS);
const SCOPE_TYPE_SET = new Set(BUDGET_SCOPE_TYPES);
const KIND_SET = new Set(BUDGET_USAGE_KINDS);
const CATEGORY_SET = new Set(BUDGET_USAGE_CATEGORIES);
const PRICING_SET = new Set(BUDGET_PRICING_MODES);
const ROUNDING_SET = new Set(BUDGET_ROUNDING_MODES);
const MAX_TIMESTAMP = 8_640_000_000_000_000;

const METRICS = Object.freeze([
  { metric: 'dailyMinor', window: 'daily', dimension: 'amountMinor', headroomField: 'reservedHeadroomMinor' },
  { metric: 'monthlyMinor', window: 'monthly', dimension: 'amountMinor', headroomField: 'reservedHeadroomMinor' },
  { metric: 'dailyTokens', window: 'daily', dimension: 'tokens', headroomField: 'reservedHeadroomTokens' },
  { metric: 'monthlyTokens', window: 'monthly', dimension: 'tokens', headroomField: 'reservedHeadroomTokens' },
  { metric: 'dailyTimeMs', window: 'daily', dimension: 'timeMs', headroomField: 'reservedHeadroomTimeMs' },
  { metric: 'monthlyTimeMs', window: 'monthly', dimension: 'timeMs', headroomField: 'reservedHeadroomTimeMs' },
]);

const LIMIT_FIELDS = new Set([
  'id', 'scope', 'scopeId', 'currency', 'resetTimezone', 'softWarnRatio', 'label', 'maxChargeMinor',
  ...METRICS.map((m) => m.metric),
  ...new Set(METRICS.map((m) => m.headroomField)),
]);

const RESERVE_REQUEST_FIELDS = new Set([
  'scope', 'category', 'currency', 'pricing', 'estimatedMaxMinor', 'ceilingMinor',
  'estimatedMaxTokens', 'estimatedMaxTimeMs', 'unattended', 'profileId', 'usesPaidApi',
  'billingPermissionId', 'ttlMs', 'note',
]);

const USAGE_FIELDS = new Set([
  'kind', 'scope', 'category', 'currency', 'amountMinor', 'tokens', 'timeMs', 'at',
  'reservationId', 'profileId', 'note',
]);

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clone(value) {
  return structuredClone(value);
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

function frozenClone(value) {
  return deepFreeze(clone(value));
}

function assertInteger(value, name, { min = 0, code = 'budget/invalid-argument', max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    fail(code, `${name} must be a safe integer between ${min} and ${max}`);
  }
  return value;
}

function assertTimestamp(value, name, code = 'budget/invalid-argument') {
  return assertInteger(value, name, { min: 0, max: MAX_TIMESTAMP, code });
}

function assertText(value, name, { max = 300, code = 'budget/invalid-argument' } = {}) {
  if (typeof value !== 'string') fail(code, `${name} must be a non-empty string`);
  const text = value.trim();
  if (text.length === 0) fail(code, `${name} must be a non-empty string`);
  if (text.length > max) fail(code, `${name} must be at most ${max} characters`);
  if (/[\u0000-\u001f\u007f]/.test(text)) fail(code, `${name} must not contain control characters`);
  return text;
}

function assertBoolean(value, name, code) {
  if (typeof value !== 'boolean') fail(code, `${name} must be a boolean`);
  return value;
}

function assertOptionalText(value, name, opts) {
  if (value === undefined || value === null) return null;
  return assertText(value, name, opts);
}

function rejectUnknownFields(object, allowed, code, label) {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) fail(code, `${label} has unknown field "${key}"`);
  }
}

const validCurrencyCache = new Set(['USD']);

function normalizeCurrency(value, code = 'budget/invalid-argument') {
  if (typeof value !== 'string' || !/^[A-Za-z]{3}$/.test(value.trim())) {
    fail(code, `currency must be a 3-letter ISO 4217 code`);
  }
  const currency = value.trim().toUpperCase();
  if (validCurrencyCache.has(currency)) return currency;
  try {
    new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(0);
  } catch {
    fail(code, `unknown currency "${currency}"`);
  }
  validCurrencyCache.add(currency);
  return currency;
}

const validTimezoneCache = new Set(['UTC']);

function normalizeTimezone(value, code = 'budget/invalid-argument') {
  if (typeof value !== 'string' || value.trim().length === 0) fail(code, 'timezone must be a non-empty IANA time zone');
  const timezone = value.trim();
  if (validTimezoneCache.has(timezone)) return timezone;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(0);
  } catch {
    fail(code, `unknown timezone "${timezone}"`);
  }
  validTimezoneCache.add(timezone);
  return timezone;
}

function normalizeSoftWarnRatio(value, code = 'budget/invalid-argument') {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1) {
    fail(code, 'softWarnRatio must be a finite number in (0, 1]');
  }
  return value;
}

function normalizeScope(scope, name = 'scope', code = 'budget/invalid-argument') {
  if (!isPlainObject(scope)) fail(code, `${name} must be an object of scope identifiers`);
  for (const key of Object.keys(scope)) {
    if (!SCOPE_KEY_SET.has(key)) fail(code, `${name} has unknown scope key "${key}"`);
  }
  const out = {};
  for (const type of BUDGET_SCOPE_TYPES) {
    const key = BUDGET_SCOPE_ID_KEYS[type];
    if (scope[key] !== undefined) out[key] = assertText(scope[key], `${name}.${key}`, { max: 200, code });
  }
  if (Object.keys(out).length === 0) {
    fail(code, `${name} must include at least one of ${SCOPE_KEYS.join(', ')}`);
  }
  return out;
}

function scopeOverlaps(a, b) {
  for (const type of BUDGET_SCOPE_TYPES) {
    const key = BUDGET_SCOPE_ID_KEYS[type];
    if (a[key] !== undefined && b[key] !== undefined && a[key] === b[key]) return true;
  }
  return false;
}

function scopeCovers(requiredScope, requestScope) {
  for (const key of Object.keys(requiredScope)) {
    if (requestScope[key] !== requiredScope[key]) return false;
  }
  return true;
}

function normalizeScopeType(value, code = 'budget/invalid-limit') {
  const normalized = value === 'overnight' ? 'overnight_session' : value;
  if (typeof normalized !== 'string' || !SCOPE_TYPE_SET.has(normalized)) {
    fail(code, `scope must be one of ${BUDGET_SCOPE_TYPES.join(', ')}`);
  }
  return normalized;
}

function iso(at) {
  return new Date(at).toISOString();
}

function roundRatio(value) {
  return Math.round(value * 1_000_000) / 1_000_000;
}

// ---------------------------------------------------------------------------
// Currency helpers (exact decimal -> minor units; no floating point maths)
// ---------------------------------------------------------------------------

const currencyDigitsCache = new Map();

/** Number of decimal minor-unit digits for an ISO currency (USD 2, JPY 0, KWD 3). */
export function currencyMinorDigits(currency) {
  const code = normalizeCurrency(currency);
  if (currencyDigitsCache.has(code)) return currencyDigitsCache.get(code);
  const digits = new Intl.NumberFormat('en-US', { style: 'currency', currency: code })
    .resolvedOptions().maximumFractionDigits;
  currencyDigitsCache.set(code, digits);
  return digits;
}

function expandExponential(numberString) {
  if (!/[eE]/.test(numberString)) return numberString;
  const [mantissa, exponentText] = numberString.toLowerCase().split('e');
  const exponent = Number(exponentText);
  const negative = mantissa.startsWith('-');
  const unsigned = negative ? mantissa.slice(1) : mantissa;
  const [intPart, fracPart = ''] = unsigned.split('.');
  const digits = intPart + fracPart;
  let point = intPart.length + exponent;
  let out;
  if (point <= 0) out = `0.${'0'.repeat(-point)}${digits}`;
  else if (point >= digits.length) out = `${digits}${'0'.repeat(point - digits.length)}`;
  else out = `${digits.slice(0, point)}.${digits.slice(point)}`;
  return negative ? `-${out}` : out;
}

/**
 * Convert a major-unit decimal (string or non-negative finite number) into
 * integer minor units using exact BigInt arithmetic.
 *
 * @param {string|number} major
 * @param {string} currency
 * @param {{rounding?: 'half_up'|'floor'|'ceil'|'reject'}} [options]
 */
export function majorToMinor(major, currency, options = {}) {
  const code = normalizeCurrency(currency);
  const rounding = options.rounding ?? 'half_up';
  if (!ROUNDING_SET.has(rounding)) fail('budget/invalid-amount', `rounding must be one of ${BUDGET_ROUNDING_MODES.join(', ')}`);
  let text;
  if (typeof major === 'number') {
    if (!Number.isFinite(major) || major < 0) fail('budget/invalid-amount', 'major amount must be a finite non-negative number');
    text = expandExponential(String(major));
  } else if (typeof major === 'string') {
    text = major.trim();
  } else {
    fail('budget/invalid-amount', 'major amount must be a string or finite number');
  }
  if (!/^\d+(?:\.\d+)?$/.test(text)) {
    fail('budget/invalid-amount', 'major amount must be a non-negative plain decimal string (no sign, exponent or separators)');
  }
  const [intPart, fracPart = ''] = text.split('.');
  const digits = currencyMinorDigits(code);
  const kept = fracPart.slice(0, digits).padEnd(digits, '0');
  let minor = BigInt(intPart) * (10n ** BigInt(digits)) + (kept.length > 0 ? BigInt(kept) : 0n);
  const dropped = fracPart.slice(digits);
  if (dropped.length > 0 && /[1-9]/.test(dropped)) {
    if (rounding === 'reject') {
      fail('budget/invalid-amount', `amount has more than ${digits} fractional digit(s) for ${code}`);
    }
    if (rounding === 'ceil') minor += 1n;
    else if (rounding === 'half_up' && dropped.charCodeAt(0) >= 53) minor += 1n;
  }
  if (minor > BigInt(Number.MAX_SAFE_INTEGER)) fail('budget/invalid-amount', 'minor amount exceeds the safe integer range');
  return Number(minor);
}

/**
 * Exact fixed-scale decimal string for integer minor units
 * (`minorToMajor(101, 'USD') === '1.01'`, `minorToMajor(150, 'JPY') === '150'`).
 */
export function minorToMajor(minor, currency) {
  const code = normalizeCurrency(currency);
  const amount = assertInteger(minor, 'minor amount', { code: 'budget/invalid-amount' });
  const digits = currencyMinorDigits(code);
  if (digits === 0) return String(amount);
  const text = String(amount).padStart(digits + 1, '0');
  return `${text.slice(0, text.length - digits)}.${text.slice(text.length - digits)}`;
}

// ---------------------------------------------------------------------------
// Local day/month window keys (timezone-aware, DST-safe; no epoch arithmetic)
// ---------------------------------------------------------------------------

const dateFormatterCache = new Map();
const windowKeyCache = new Map();

function dateFormatterFor(timezone) {
  let formatter = dateFormatterCache.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    dateFormatterCache.set(timezone, formatter);
  }
  return formatter;
}

/** Local calendar keys at an instant for one reset timezone: { day: 'YYYY-MM-DD', month: 'YYYY-MM' }. */
export function localBudgetWindowKeys(at, timezone) {
  const tz = normalizeTimezone(timezone);
  const ts = assertTimestamp(at, 'at');
  const cacheKey = `${tz}|${ts}`;
  const cached = windowKeyCache.get(cacheKey);
  if (cached) return cached;
  const parts = dateFormatterFor(tz).formatToParts(new Date(ts));
  let year = '';
  let month = '';
  let day = '';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  const keys = Object.freeze({ day: `${year}-${month}-${day}`, month: `${year}-${month}` });
  if (windowKeyCache.size >= 5000) windowKeyCache.clear();
  windowKeyCache.set(cacheKey, keys);
  return keys;
}

// ---------------------------------------------------------------------------
// Deterministic canonical JSON
// ---------------------------------------------------------------------------

/** Canonical JSON (sorted object keys, undefined fields omitted) for deterministic serialization. */
export function budgetStableStringify(value) {
  const seen = new Set();
  const walk = (node) => {
    if (node === null) return 'null';
    const type = typeof node;
    if (type === 'number') {
      if (!Number.isFinite(node)) fail('budget/unserializable', 'non-finite number');
      return JSON.stringify(node === 0 ? 0 : node);
    }
    if (type === 'string' || type === 'boolean') return JSON.stringify(node);
    if (type === 'undefined' || type === 'function' || type === 'symbol') return undefined;
    if (type === 'bigint') fail('budget/unserializable', 'BigInt values are not serializable');
    if (seen.has(node)) fail('budget/unserializable', 'circular reference');
    seen.add(node);
    let out;
    if (Array.isArray(node)) {
      out = `[${node.map((item) => walk(item) ?? 'null').join(',')}]`;
    } else {
      const keys = Object.keys(node).filter((key) => node[key] !== undefined).sort();
      out = `{${keys.map((key) => `${JSON.stringify(key)}:${walk(node[key])}`).join(',')}}`;
    }
    seen.delete(node);
    return out;
  };
  const out = walk(value);
  return out === undefined ? 'null' : out;
}

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

/**
 * Validate + normalize a limit record. `defaults` supplies the ledger's single
 * currency/timezone and default soft warning ratio. The `id` is optional here
 * (setLimit assigns a deterministic one when omitted).
 */
export function normalizeBudgetLimit(input, defaults = BUDGET_DEFAULT_CONFIG) {
  const code = 'budget/invalid-limit';
  if (!isPlainObject(input)) fail(code, 'limit must be an object');
  rejectUnknownFields(input, LIMIT_FIELDS, code, 'limit');
  const out = {};
  if (input.id !== undefined) out.id = assertText(input.id, 'limit.id', { max: 120, code });
  out.scope = normalizeScopeType(input.scope, code);
  out.scopeId = assertText(input.scopeId, 'limit.scopeId', { max: 200, code });
  const ledgerCurrency = normalizeCurrency(defaults.currency, code);
  const currency = input.currency === undefined ? ledgerCurrency : normalizeCurrency(input.currency, code);
  if (currency !== ledgerCurrency) {
    fail('budget/currency-mismatch', `limit currency ${currency} must equal the ledger currency ${ledgerCurrency}; no implicit FX conversion`);
  }
  out.currency = currency;
  out.resetTimezone = input.resetTimezone === undefined
    ? normalizeTimezone(defaults.timezone, code)
    : normalizeTimezone(input.resetTimezone, code);

  let configuredMetrics = 0;
  for (const { metric } of METRICS) {
    if (input[metric] === undefined) continue;
    out[metric] = assertInteger(input[metric], `limit.${metric}`, { code });
    configuredMetrics += 1;
  }
  if (configuredMetrics === 0) {
    fail(code, `limit must configure at least one of ${METRICS.map((m) => m.metric).join(', ')}`);
  }

  out.reservedHeadroomMinor = input.reservedHeadroomMinor === undefined
    ? 0 : assertInteger(input.reservedHeadroomMinor, 'limit.reservedHeadroomMinor', { code });
  out.reservedHeadroomTokens = input.reservedHeadroomTokens === undefined
    ? 0 : assertInteger(input.reservedHeadroomTokens, 'limit.reservedHeadroomTokens', { code });
  out.reservedHeadroomTimeMs = input.reservedHeadroomTimeMs === undefined
    ? 0 : assertInteger(input.reservedHeadroomTimeMs, 'limit.reservedHeadroomTimeMs', { code });

  for (const headroomField of new Set(METRICS.map((m) => m.headroomField))) {
    const headroom = out[headroomField];
    if (headroom === 0) continue;
    const related = METRICS.filter((m) => m.headroomField === headroomField && out[m.metric] !== undefined);
    if (related.length === 0) {
      fail(code, `${headroomField} requires a matching configured limit (${METRICS.filter((m) => m.headroomField === headroomField).map((m) => m.metric).join(', ')})`);
    }
    for (const { metric } of related) {
      if (headroom > out[metric]) fail(code, `${headroomField} (${headroom}) cannot exceed ${metric} (${out[metric]})`);
    }
  }

  if (input.maxChargeMinor !== undefined) {
    out.maxChargeMinor = assertInteger(input.maxChargeMinor, 'limit.maxChargeMinor', { code });
  }
  const softWarnRatio = input.softWarnRatio === undefined
    ? defaults.softWarnRatio
    : normalizeSoftWarnRatio(input.softWarnRatio, code);
  out.softWarnRatio = normalizeSoftWarnRatio(softWarnRatio, code);
  if (input.label !== undefined) out.label = assertText(input.label, 'limit.label', { max: 200, code });
  return out;
}

// ---------------------------------------------------------------------------
// Usage aggregation
// ---------------------------------------------------------------------------

function emptySums() {
  return { amountMinor: 0, tokens: 0, timeMs: 0 };
}

function addEntryToSums(sums, entry) {
  sums.tokens += entry.tokens;
  sums.timeMs += entry.timeMs;
  if (entry.kind !== 'unknown') sums.amountMinor += entry.amountMinor;
}

function emptyTotals() {
  const byKind = {};
  for (const kind of BUDGET_USAGE_KINDS) {
    byKind[kind] = { count: 0, amountMinor: kind === 'unknown' ? null : 0 };
  }
  const byCategory = {};
  for (const category of BUDGET_USAGE_CATEGORIES) {
    byCategory[category] = { count: 0, amountMinor: 0, tokens: 0, timeMs: 0 };
  }
  return {
    entryCount: 0,
    amountMinor: 0,
    measuredMinor: 0,
    estimatedMinor: 0,
    includedMinor: 0,
    tokens: 0,
    timeMs: 0,
    unknownCount: 0,
    unknownResolvedCount: 0,
    unknownAmountMinor: null,
    complete: true,
    byKind,
    byCategory,
  };
}

function aggregateUsage(entries, state) {
  const totals = emptyTotals();
  for (const entry of entries) {
    totals.entryCount += 1;
    totals.tokens += entry.tokens;
    totals.timeMs += entry.timeMs;
    const category = totals.byCategory[entry.category];
    category.count += 1;
    category.tokens += entry.tokens;
    category.timeMs += entry.timeMs;
    if (entry.kind === 'unknown') {
      totals.byKind.unknown.count += 1;
      if (state.unknownResolutions[entry.id]) totals.unknownResolvedCount += 1;
      else totals.unknownCount += 1;
      continue;
    }
    totals.byKind[entry.kind].count += 1;
    totals.byKind[entry.kind].amountMinor += entry.amountMinor;
    category.amountMinor += entry.amountMinor;
    totals.amountMinor += entry.amountMinor;
    if (entry.kind === 'measured') totals.measuredMinor += entry.amountMinor;
    else if (entry.kind === 'estimated') totals.estimatedMinor += entry.amountMinor;
    else if (entry.kind === 'included') totals.includedMinor += entry.amountMinor;
  }
  totals.complete = totals.unknownCount === 0;
  return totals;
}

function runningOutstanding(reservations, scopeKey, scopeId, currency) {
  const sums = emptySums();
  let count = 0;
  for (const reservation of reservations) {
    if (reservation.status !== 'reserved') continue;
    if (scopeKey !== undefined && reservation.scope[scopeKey] !== scopeId) continue;
    if (currency !== undefined && reservation.currency !== currency) continue;
    count += 1;
    sums.amountMinor += reservation.reserved.amountMinor;
    sums.tokens += reservation.reserved.tokens;
    sums.timeMs += reservation.reserved.timeMs;
  }
  return { count, ...sums };
}

function profileCommitment(state, profileId) {
  let usedMinor = 0;
  let outstandingMinor = 0;
  for (const entry of state.usage) {
    if (entry.profileId === profileId && entry.kind !== 'unknown') usedMinor += entry.amountMinor;
  }
  for (const reservation of state.reservations) {
    if (reservation.status === 'reserved' && reservation.profileId === profileId) {
      outstandingMinor += reservation.reserved.amountMinor;
    }
  }
  return { usedMinor, outstandingMinor, committedMinor: usedMinor + outstandingMinor };
}

function warningsFromChecks(checks) {
  return checks.filter((check) => check.warning).map((check) => ({
    code: 'soft_limit_warning',
    limitId: check.limitId,
    scope: check.scope,
    scopeId: check.scopeId,
    metric: check.metric,
    window: check.window,
    dimension: check.dimension,
    limit: check.limit,
    headroom: check.headroom,
    effectiveLimit: check.effectiveLimit,
    used: check.used,
    outstanding: check.outstanding,
    requested: check.requested,
    projected: check.projected,
    ratio: check.ratio,
    threshold: check.warnRatio,
  }));
}

function windowFact(limit, headroom, used, outstanding, softWarnRatio) {
  const effectiveLimit = limit - headroom;
  const committed = used + outstanding;
  const remaining = effectiveLimit - committed;
  const ratio = effectiveLimit > 0 ? roundRatio(committed / effectiveLimit) : null;
  return {
    limit,
    headroom,
    effectiveLimit,
    used,
    outstanding,
    committed,
    remaining,
    ratio,
    warning: effectiveLimit > 0 && committed >= effectiveLimit * softWarnRatio,
    exhausted: committed >= effectiveLimit,
    overrun: committed > effectiveLimit,
  };
}

// ---------------------------------------------------------------------------
// Usage input validation
// ---------------------------------------------------------------------------

function normalizeUsageInput(input, { state, now, code = 'budget/invalid-usage' }) {
  if (!isPlainObject(input)) fail(code, 'usage entry must be an object');
  rejectUnknownFields(input, USAGE_FIELDS, code, 'usage entry');
  const kind = input.kind;
  if (!KIND_SET.has(kind)) fail(code, `kind must be one of ${BUDGET_USAGE_KINDS.join(', ')}`);
  const scope = normalizeScope(input.scope, 'usage.scope', code);
  const category = input.category === undefined ? 'other' : input.category;
  if (!CATEGORY_SET.has(category)) fail(code, `category must be one of ${BUDGET_USAGE_CATEGORIES.join(', ')}`);
  const currency = input.currency === undefined ? state.currency : normalizeCurrency(input.currency, code);
  if (currency !== state.currency) {
    fail('budget/currency-mismatch', `usage currency ${currency} must equal the ledger currency ${state.currency}; no implicit FX conversion`);
  }
  let amountMinor = input.amountMinor;
  if (kind === 'unknown') {
    if (amountMinor !== undefined && amountMinor !== null) {
      fail('budget/unknown-cost-not-zero', 'unknown cost must not carry an amountMinor (not even 0); unknown is never zero');
    }
    amountMinor = null;
  } else if (kind === 'included') {
    if (amountMinor === undefined || amountMinor === null) amountMinor = 0;
    if (amountMinor !== 0) fail(code, 'included usage must have amountMinor 0 (no additional paid cost)');
  } else {
    if (amountMinor === undefined || amountMinor === null) {
      fail(code, `${kind} usage requires an integer amountMinor`);
    }
    assertInteger(amountMinor, 'usage.amountMinor', { code });
  }
  const tokens = input.tokens === undefined ? 0 : assertInteger(input.tokens, 'usage.tokens', { code });
  const timeMs = input.timeMs === undefined ? 0 : assertInteger(input.timeMs, 'usage.timeMs', { code });
  const at = input.at === undefined ? now : assertTimestamp(input.at, 'usage.at', code);
  if (at > now) fail(code, 'usage.at must not be in the future');
  const reservationId = assertOptionalText(input.reservationId, 'usage.reservationId', { max: 120, code });
  if (reservationId !== null && !state.reservations.some((r) => r.id === reservationId)) {
    fail(code, `usage.reservationId "${reservationId}" does not exist`);
  }
  const profileId = assertOptionalText(input.profileId, 'usage.profileId', { max: 120, code });
  const note = assertOptionalText(input.note, 'usage.note', { max: 500, code });
  return { kind, scope, category, currency, amountMinor, tokens, timeMs, at, reservationId, profileId, note };
}

function normalizeReserveRequest(input, state) {
  const code = 'budget/invalid-request';
  if (!isPlainObject(input)) fail(code, 'reserve request must be an object');
  rejectUnknownFields(input, RESERVE_REQUEST_FIELDS, code, 'reserve request');
  const scope = normalizeScope(input.scope, 'request.scope', code);
  const category = input.category === undefined ? 'other' : input.category;
  if (!CATEGORY_SET.has(category)) fail(code, `category must be one of ${BUDGET_USAGE_CATEGORIES.join(', ')}`);
  const currency = input.currency === undefined ? state.currency : normalizeCurrency(input.currency, code);
  const pricing = input.pricing;
  if (!PRICING_SET.has(pricing)) fail(code, `pricing must be one of ${BUDGET_PRICING_MODES.join(', ')}`);
  const estimatedMaxMinor = input.estimatedMaxMinor === undefined || input.estimatedMaxMinor === null
    ? null : assertInteger(input.estimatedMaxMinor, 'request.estimatedMaxMinor', { code });
  const ceilingMinor = input.ceilingMinor === undefined || input.ceilingMinor === null
    ? null : assertInteger(input.ceilingMinor, 'request.ceilingMinor', { code });
  if (pricing === 'fixed') {
    if (estimatedMaxMinor === null) fail(code, 'fixed pricing requires estimatedMaxMinor (the reserved maximum)');
    if (ceilingMinor !== null) fail(code, 'fixed pricing uses estimatedMaxMinor; ceilingMinor applies to variable/unknown pricing only');
  } else if (pricing === 'variable') {
    if (estimatedMaxMinor !== null && ceilingMinor !== null && estimatedMaxMinor > ceilingMinor) {
      fail(code, 'estimatedMaxMinor cannot exceed the variable-pricing ceilingMinor');
    }
  } else if (pricing === 'unknown') {
    if (estimatedMaxMinor !== null) fail(code, 'unknown pricing cannot carry estimatedMaxMinor; supply a specific ceilingMinor only');
  }
  const reservedAmountMinor = pricing === 'fixed' ? estimatedMaxMinor : ceilingMinor;
  const estimatedMaxTokens = input.estimatedMaxTokens === undefined
    ? 0 : assertInteger(input.estimatedMaxTokens, 'request.estimatedMaxTokens', { code });
  const estimatedMaxTimeMs = input.estimatedMaxTimeMs === undefined
    ? 0 : assertInteger(input.estimatedMaxTimeMs, 'request.estimatedMaxTimeMs', { code });
  const unattended = input.unattended === undefined ? false : assertBoolean(input.unattended, 'request.unattended', code);
  const usesPaidApi = input.usesPaidApi === undefined ? false : assertBoolean(input.usesPaidApi, 'request.usesPaidApi', code);
  const profileId = assertOptionalText(input.profileId, 'request.profileId', { max: 120, code });
  const billingPermissionId = assertOptionalText(input.billingPermissionId, 'request.billingPermissionId', { max: 120, code });
  const ttlMs = input.ttlMs === undefined
    ? state.reservationTtlMs
    : assertInteger(input.ttlMs, 'request.ttlMs', { code, min: 1, max: BUDGET_MAX_RESERVATION_TTL_MS });
  const note = assertOptionalText(input.note, 'request.note', { max: 500, code });
  const effectiveProfileId = unattended
    ? (profileId ?? BUDGET_DEFAULT_UNATTENDED_PROFILE_ID)
    : profileId;
  return {
    scope, category, currency, pricing, estimatedMaxMinor, ceilingMinor, reservedAmountMinor,
    estimatedMaxTokens, estimatedMaxTimeMs, unattended, usesPaidApi, profileId: effectiveProfileId,
    requestedProfileId: profileId, billingPermissionId, ttlMs, note,
  };
}

function publicRequest(request) {
  return {
    scope: clone(request.scope),
    category: request.category,
    currency: request.currency,
    pricing: request.pricing,
    estimated: {
      amountMinor: request.estimatedMaxMinor,
      tokens: request.estimatedMaxTokens,
      timeMs: request.estimatedMaxTimeMs,
    },
    ceilingMinor: request.ceilingMinor,
    reserved: {
      amountMinor: request.reservedAmountMinor,
      tokens: request.estimatedMaxTokens,
      timeMs: request.estimatedMaxTimeMs,
    },
    unattended: request.unattended,
    profileId: request.profileId,
    usesPaidApi: request.usesPaidApi,
    billingPermissionId: request.billingPermissionId,
    ttlMs: request.ttlMs,
    note: request.note,
  };
}

// ---------------------------------------------------------------------------
// State validation (restore)
// ---------------------------------------------------------------------------

function validateRestoredUsage(raw, state) {
  const code = 'budget/invalid-state';
  if (!isPlainObject(raw)) fail(code, 'usage entry must be an object');
  const entry = clone(raw);
  entry.id = assertText(entry.id, 'usage.id', { max: 120, code });
  if (!KIND_SET.has(entry.kind)) fail(code, `usage ${entry.id} has an invalid kind`);
  entry.scope = normalizeScope(entry.scope, 'usage.scope', code);
  entry.category = entry.category === undefined ? 'other' : entry.category;
  if (!CATEGORY_SET.has(entry.category)) fail(code, `usage ${entry.id} has an invalid category`);
  entry.currency = normalizeCurrency(entry.currency ?? state.currency, code);
  if (entry.currency !== state.currency) fail(code, `usage ${entry.id} currency does not match the ledger currency`);
  if (entry.kind === 'unknown') {
    if (entry.amountMinor !== null && entry.amountMinor !== undefined) fail(code, `unknown usage ${entry.id} must have amountMinor null`);
    entry.amountMinor = null;
  } else if (entry.kind === 'included') {
    if (entry.amountMinor === undefined) entry.amountMinor = 0;
    if (entry.amountMinor !== 0) fail(code, `included usage ${entry.id} must have amountMinor 0`);
  } else {
    assertInteger(entry.amountMinor, `usage ${entry.id}.amountMinor`, { code });
  }
  entry.tokens = entry.tokens === undefined ? 0 : assertInteger(entry.tokens, `usage ${entry.id}.tokens`, { code });
  entry.timeMs = entry.timeMs === undefined ? 0 : assertInteger(entry.timeMs, `usage ${entry.id}.timeMs`, { code });
  entry.at = assertTimestamp(entry.at, `usage ${entry.id}.at`, code);
  if (entry.recordedAt !== undefined) entry.recordedAt = assertTimestamp(entry.recordedAt, `usage ${entry.id}.recordedAt`, code);
  for (const field of ['reservationId', 'profileId', 'note', 'resolvesUsageId']) {
    if (entry[field] !== undefined && entry[field] !== null) entry[field] = assertText(entry[field], `usage ${entry.id}.${field}`, { max: 500, code });
  }
  return deepFreeze(entry);
}

function validateRestoredReservation(raw, state) {
  const code = 'budget/invalid-state';
  if (!isPlainObject(raw)) fail(code, 'reservation must be an object');
  const reservation = clone(raw);
  reservation.id = assertText(reservation.id, 'reservation.id', { max: 120, code });
  if (!['reserved', 'settled', 'released', 'quarantined'].includes(reservation.status)) {
    fail(code, `reservation ${reservation.id} has an invalid status`);
  }
  assertTimestamp(reservation.createdAt, `reservation ${reservation.id}.createdAt`, code);
  assertTimestamp(reservation.updatedAt, `reservation ${reservation.id}.updatedAt`, code);
  assertTimestamp(reservation.expiresAt, `reservation ${reservation.id}.expiresAt`, code);
  reservation.scope = normalizeScope(reservation.scope, 'reservation.scope', code);
  if (!CATEGORY_SET.has(reservation.category)) fail(code, `reservation ${reservation.id} has an invalid category`);
  reservation.currency = normalizeCurrency(reservation.currency, code);
  if (reservation.currency !== state.currency) fail(code, `reservation ${reservation.id} currency does not match the ledger currency`);
  if (!PRICING_SET.has(reservation.pricing)) fail(code, `reservation ${reservation.id} has invalid pricing`);
  if (!isPlainObject(reservation.reserved)) fail(code, `reservation ${reservation.id} is missing reserved`);
  assertInteger(reservation.reserved.amountMinor, `reservation ${reservation.id}.reserved.amountMinor`, { code });
  assertInteger(reservation.reserved.tokens, `reservation ${reservation.id}.reserved.tokens`, { code });
  assertInteger(reservation.reserved.timeMs, `reservation ${reservation.id}.reserved.timeMs`, { code });
  if (reservation.estimatedMaxMinor !== null && reservation.estimatedMaxMinor !== undefined) {
    assertInteger(reservation.estimatedMaxMinor, `reservation ${reservation.id}.estimatedMaxMinor`, { code });
  }
  return reservation;
}

function restoreState(rawInput) {
  const code = 'budget/invalid-state';
  let parsed;
  if (typeof rawInput === 'string') {
    try {
      parsed = JSON.parse(rawInput);
    } catch {
      fail(code, 'serialized state is not valid JSON');
    }
  } else {
    parsed = rawInput;
  }
  if (!isPlainObject(parsed)) fail(code, 'state must be an object');
  if (parsed.schema !== BUDGET_LEDGER_SCHEMA) fail(code, 'unexpected state schema');
  const state = clone(parsed);

  state.revision = assertInteger(state.revision, 'state.revision', { code });
  state.timezone = normalizeTimezone(state.timezone, code);
  state.currency = normalizeCurrency(state.currency, code);
  state.reservationTtlMs = assertInteger(state.reservationTtlMs, 'state.reservationTtlMs', { code, min: 1, max: BUDGET_MAX_RESERVATION_TTL_MS });
  state.softWarnRatio = normalizeSoftWarnRatio(state.softWarnRatio, code);
  for (const kind of ['limits', 'reservations', 'usage', 'billingPermissions', 'scopeSnapshots']) {
    if (!Array.isArray(state[kind])) fail(code, `state.${kind} must be an array`);
  }
  if (!isPlainObject(state.profiles)) fail(code, 'state.profiles must be an object');
  if (!isPlainObject(state.unknownResolutions)) fail(code, 'state.unknownResolutions must be an object');
  if (!isPlainObject(state.counters)) fail(code, 'state.counters must be an object');
  for (const kind of ['limit', 'reservation', 'usage', 'snapshot', 'permission']) {
    assertInteger(state.counters[kind], `state.counters.${kind}`, { code, min: 1 });
  }

  const defaults = { currency: state.currency, timezone: state.timezone, softWarnRatio: state.softWarnRatio };
  const seenLimitIds = new Set();
  state.limits = state.limits.map((limit) => {
    const normalized = normalizeBudgetLimit(limit, defaults);
    if (normalized.id === undefined) fail(code, 'restored limit is missing an id');
    if (seenLimitIds.has(normalized.id)) fail(code, `duplicate limit id "${normalized.id}"`);
    seenLimitIds.add(normalized.id);
    return normalized;
  });

  const seenUsageIds = new Set();
  state.usage = state.usage.map((entry) => {
    const validated = validateRestoredUsage(entry, state);
    if (seenUsageIds.has(validated.id)) fail(code, `duplicate usage id "${validated.id}"`);
    seenUsageIds.add(validated.id);
    return validated;
  });

  const seenReservationIds = new Set();
  state.reservations = state.reservations.map((entry) => {
    const validated = validateRestoredReservation(entry, state);
    if (seenReservationIds.has(validated.id)) fail(code, `duplicate reservation id "${validated.id}"`);
    seenReservationIds.add(validated.id);
    return validated;
  });

  for (const [unknownId, resolutionId] of Object.entries(state.unknownResolutions)) {
    if (typeof unknownId !== 'string' || typeof resolutionId !== 'string') fail(code, 'unknownResolutions must map usage ids to usage ids');
    const unknown = state.usage.find((entry) => entry.id === unknownId);
    const resolution = state.usage.find((entry) => entry.id === resolutionId);
    if (!unknown || unknown.kind !== 'unknown' || !resolution || resolution.resolvesUsageId !== unknownId) {
      fail(code, `unknown resolution for "${unknownId}" is inconsistent`);
    }
  }

  if (state.profiles[BUDGET_DEFAULT_UNATTENDED_PROFILE_ID] === undefined) {
    state.profiles[BUDGET_DEFAULT_UNATTENDED_PROFILE_ID] = {
      id: BUDGET_DEFAULT_UNATTENDED_PROFILE_ID,
      additionalPaidLimitMinor: 0,
      createdAt: 0,
      updatedAt: 0,
    };
  }
  for (const [id, profile] of Object.entries(state.profiles)) {
    if (!isPlainObject(profile)) fail(code, `profile ${id} must be an object`);
    if (profile.id !== id) fail(code, `profile ${id} id mismatch`);
    assertInteger(profile.additionalPaidLimitMinor, `profile ${id}.additionalPaidLimitMinor`, { code });
    if (profile.createdAt !== undefined) assertTimestamp(profile.createdAt, `profile ${id}.createdAt`, code);
    if (profile.updatedAt !== undefined) assertTimestamp(profile.updatedAt, `profile ${id}.updatedAt`, code);
  }

  const seenPermissionIds = new Set();
  state.billingPermissions = state.billingPermissions.map((permission) => {
    if (!isPlainObject(permission)) fail(code, 'billing permission must be an object');
    permission.id = assertText(permission.id, 'permission.id', { max: 120, code });
    if (seenPermissionIds.has(permission.id)) fail(code, `duplicate permission id "${permission.id}"`);
    seenPermissionIds.add(permission.id);
    permission.scope = normalizeScope(permission.scope, 'permission.scope', code);
    permission.expiresAt = assertTimestamp(permission.expiresAt, `permission ${permission.id}.expiresAt`, code);
    permission.grantedBy = assertText(permission.grantedBy, `permission ${permission.id}.grantedBy`, { max: 200, code });
    if (permission.revokedAt !== null && permission.revokedAt !== undefined) {
      permission.revokedAt = assertTimestamp(permission.revokedAt, `permission ${permission.id}.revokedAt`, code);
    } else {
      permission.revokedAt = null;
    }
    return permission;
  });

  return state;
}

// ---------------------------------------------------------------------------
// Ledger
// ---------------------------------------------------------------------------

/**
 * Stateful facade over the deterministic ledger state.  Every mutating method
 * is synchronous and atomic within the JS turn.  For async dispatch workflows
 * use `runExclusive(async (ledger) => { const r = ledger.reserve(...); ... })`.
 */
export class BudgetLedger {
  #state;
  #clock;
  #queue;

  constructor(options = {}) {
    if (!isPlainObject(options)) fail('budget/invalid-argument', 'options must be an object');
    const allowed = new Set(['clock', 'state', 'timezone', 'currency', 'reservationTtlMs', 'softWarnRatio']);
    rejectUnknownFields(options, allowed, 'budget/invalid-argument', 'options');
    if (options.clock !== undefined && typeof options.clock !== 'function') {
      fail('budget/invalid-argument', 'clock must be a function returning epoch milliseconds');
    }
    this.#clock = options.clock ?? (() => Date.now());
    this.#queue = Promise.resolve();
    if (options.state !== undefined) {
      for (const key of Object.keys(options)) {
        if (key !== 'clock' && key !== 'state') {
          fail('budget/invalid-argument', `cannot combine restored state with option "${key}"`);
        }
      }
      this.#state = restoreState(options.state);
      return;
    }
    const timezone = options.timezone === undefined ? BUDGET_DEFAULT_CONFIG.timezone : normalizeTimezone(options.timezone);
    const currency = options.currency === undefined ? BUDGET_DEFAULT_CONFIG.currency : normalizeCurrency(options.currency);
    const reservationTtlMs = options.reservationTtlMs === undefined
      ? BUDGET_DEFAULT_CONFIG.reservationTtlMs
      : assertInteger(options.reservationTtlMs, 'reservationTtlMs', { min: 1, max: BUDGET_MAX_RESERVATION_TTL_MS });
    const softWarnRatio = options.softWarnRatio === undefined
      ? BUDGET_DEFAULT_CONFIG.softWarnRatio
      : normalizeSoftWarnRatio(options.softWarnRatio);
    this.#state = {
      schema: BUDGET_LEDGER_SCHEMA,
      revision: 0,
      timezone,
      currency,
      reservationTtlMs,
      softWarnRatio,
      counters: { limit: 1, reservation: 1, usage: 1, snapshot: 1, permission: 1 },
      limits: [],
      reservations: [],
      usage: [],
      profiles: {
        [BUDGET_DEFAULT_UNATTENDED_PROFILE_ID]: {
          id: BUDGET_DEFAULT_UNATTENDED_PROFILE_ID,
          additionalPaidLimitMinor: 0,
          createdAt: 0,
          updatedAt: 0,
        },
      },
      billingPermissions: [],
      unknownResolutions: {},
      scopeSnapshots: [],
    };
  }

  /** Restore a ledger from serialize() output (string) or an exported state object. */
  static restore(serialized, options = {}) {
    if (!isPlainObject(options)) fail('budget/invalid-argument', 'restore options must be an object');
    rejectUnknownFields(options, new Set(['clock']), 'budget/invalid-argument', 'restore options');
    return new BudgetLedger({ state: serialized, clock: options.clock });
  }

  get revision() { return this.#state.revision; }
  get currency() { return this.#state.currency; }
  get timezone() { return this.#state.timezone; }
  get reservationTtlMs() { return this.#state.reservationTtlMs; }
  get stateSchema() { return this.#state.schema; }

  #now(at) {
    const value = at === undefined ? this.#clock() : at;
    if (!Number.isSafeInteger(value) || value < 0 || value > MAX_TIMESTAMP) {
      fail('budget/invalid-argument', 'clock must return a non-negative integer epoch-millisecond value');
    }
    return value;
  }

  #idExists(kind, id) {
    const state = this.#state;
    if (kind === 'limit') return state.limits.some((limit) => limit.id === id);
    if (kind === 'reservation') return state.reservations.some((reservation) => reservation.id === id);
    if (kind === 'usage') return state.usage.some((entry) => entry.id === id);
    if (kind === 'snapshot') return state.scopeSnapshots.some((record) => record.id === id);
    if (kind === 'permission') return state.billingPermissions.some((permission) => permission.id === id);
    fail('budget/invalid-state', `unknown id kind ${kind}`);
  }

  #nextId(kind) {
    const prefixes = { limit: 'bgl-l', reservation: 'bgl-r', usage: 'bgl-u', snapshot: 'bgl-s', permission: 'bgl-p' };
    if (prefixes[kind] === undefined) fail('budget/invalid-state', `unknown id kind ${kind}`);
    // Skip ids that a caller supplied explicitly so an auto id can never collide.
    for (;;) {
      const counter = this.#state.counters[kind];
      if (!Number.isSafeInteger(counter) || counter < 1) fail('budget/invalid-state', `invalid counter for ${kind}`);
      this.#state.counters[kind] = counter + 1;
      const id = `${prefixes[kind]}-${String(counter).padStart(6, '0')}`;
      if (!this.#idExists(kind, id)) return id;
    }
  }

  #freezeUsage(entry) {
    deepFreeze(entry);
    this.#state.usage.push(entry);
    return entry;
  }

  // ---- configuration -------------------------------------------------------

  listLimits() { return clone(this.#state.limits); }

  /** Insert or replace a limit (same id keeps its scope binding). Returns the normalized limit. */
  setLimit(input) {
    if (!isPlainObject(input)) fail('budget/invalid-limit', 'limit must be an object');
    const defaults = { currency: this.#state.currency, timezone: this.#state.timezone, softWarnRatio: this.#state.softWarnRatio };
    const normalized = normalizeBudgetLimit(input, defaults);
    const existingIndex = normalized.id === undefined
      ? -1
      : this.#state.limits.findIndex((limit) => limit.id === normalized.id);
    if (existingIndex >= 0) {
      const existing = this.#state.limits[existingIndex];
      if (existing.scope !== normalized.scope || existing.scopeId !== normalized.scopeId) {
        fail('budget/limit-scope-mismatch', 'an existing limit id cannot change its scope or scopeId');
      }
      this.#state.limits[existingIndex] = normalized;
    } else {
      if (normalized.id === undefined) normalized.id = this.#nextId('limit');
      this.#state.limits.push(normalized);
    }
    this.#state.revision += 1;
    return clone(normalized);
  }

  /** Remove a limit by id. Returns true when removed; false when absent. */
  removeLimit(id) {
    const index = this.#state.limits.findIndex((limit) => limit.id === id);
    if (index < 0) return false;
    this.#state.limits.splice(index, 1);
    this.#state.revision += 1;
    return true;
  }

  listUnattendedProfiles() { return clone(Object.values(this.#state.profiles)); }

  /**
   * Configure an unattended spend profile. New profiles (and the implicit
   * `default` profile) start at 0 additional paid minor units until this is
   * called with a positive explicit amount. The cap is a lifetime cap on spend
   * tagged with the profile (measured/estimated usage + outstanding holds).
   */
  setUnattendedProfile(id, options = {}) {
    const profileId = assertText(id, 'profileId', { max: 120 });
    if (!isPlainObject(options)) fail('budget/invalid-argument', 'profile options must be an object');
    rejectUnknownFields(options, new Set(['additionalPaidLimitMinor']), 'budget/invalid-argument', 'profile options');
    const now = this.#now();
    const requestedLimit = options.additionalPaidLimitMinor === undefined
      ? undefined
      : assertInteger(options.additionalPaidLimitMinor, 'additionalPaidLimitMinor');
    const existing = this.#state.profiles[profileId];
    if (existing) {
      if (requestedLimit !== undefined) existing.additionalPaidLimitMinor = requestedLimit;
      existing.updatedAt = now;
      this.#state.revision += 1;
      return clone(existing);
    }
    const profile = {
      id: profileId,
      additionalPaidLimitMinor: requestedLimit ?? 0,
      createdAt: now,
      updatedAt: now,
    };
    this.#state.profiles[profileId] = profile;
    this.#state.revision += 1;
    return clone(profile);
  }

  listBillingPermissions() { return clone(this.#state.billingPermissions); }

  /** Explicit, scoped, expiring billing permission for paid API calls (never implicit). */
  grantBillingPermission(input) {
    const code = 'budget/invalid-permission';
    if (!isPlainObject(input)) fail(code, 'billing permission must be an object');
    rejectUnknownFields(input, new Set(['id', 'scope', 'expiresAt', 'grantedBy', 'note']), code, 'billing permission');
    const now = this.#now();
    const scope = normalizeScope(input.scope, 'permission.scope', code);
    const expiresAt = assertTimestamp(input.expiresAt, 'permission.expiresAt', code);
    if (expiresAt <= now) fail(code, 'permission expiresAt must be in the future');
    const grantedBy = assertText(input.grantedBy, 'permission.grantedBy', { max: 200, code });
    const note = assertOptionalText(input.note, 'permission.note', { max: 500, code });
    let id;
    if (input.id === undefined) id = this.#nextId('permission');
    else {
      id = assertText(input.id, 'permission.id', { max: 120, code });
      if (this.#state.billingPermissions.some((permission) => permission.id === id)) {
        fail(code, `billing permission id "${id}" already exists`);
      }
    }
    const permission = { id, scope, expiresAt, grantedBy, note, createdAt: now, revokedAt: null };
    this.#state.billingPermissions.push(permission);
    this.#state.revision += 1;
    return clone(permission);
  }

  revokeBillingPermission(id, { at } = {}) {
    const now = this.#now(at);
    const permission = this.#state.billingPermissions.find((entry) => entry.id === id);
    if (!permission) fail('budget/unknown-permission', `billing permission "${id}" does not exist`);
    if (permission.revokedAt !== null) return clone(permission);
    permission.revokedAt = now;
    this.#state.revision += 1;
    return clone(permission);
  }

  #findValidPermission(scope, permissionId, now) {
    const candidates = permissionId === null
      ? this.#state.billingPermissions
      : this.#state.billingPermissions.filter((permission) => permission.id === permissionId);
    return candidates.find((permission) => (
      permission.revokedAt === null
      && permission.expiresAt > now
      && scopeCovers(permission.scope, scope)
    )) ?? null;
  }

  // ---- limit evaluation -----------------------------------------------------

  #limitFacts(limit, now) {
    const state = this.#state;
    const key = BUDGET_SCOPE_ID_KEYS[limit.scope];
    const nowKeys = localBudgetWindowKeys(now, limit.resetTimezone);
    const daily = emptySums();
    const monthly = emptySums();
    for (const entry of state.usage) {
      if (entry.scope[key] !== limit.scopeId || entry.currency !== limit.currency) continue;
      const keys = localBudgetWindowKeys(entry.at, limit.resetTimezone);
      if (keys.day === nowKeys.day) addEntryToSums(daily, entry);
      if (keys.month === nowKeys.month) addEntryToSums(monthly, entry);
    }
    const outstanding = emptySums();
    for (const reservation of state.reservations) {
      if (reservation.status !== 'reserved') continue;
      if (reservation.scope[key] !== limit.scopeId || reservation.currency !== limit.currency) continue;
      outstanding.amountMinor += reservation.reserved.amountMinor;
      outstanding.tokens += reservation.reserved.tokens;
      outstanding.timeMs += reservation.reserved.timeMs;
    }
    return { nowKeys, daily, monthly, outstanding };
  }

  #limitChecks(scope, requested, now) {
    const checks = [];
    for (const limit of this.#state.limits) {
      const key = BUDGET_SCOPE_ID_KEYS[limit.scope];
      if (scope[key] !== limit.scopeId) continue;
      if (limit.currency !== this.#state.currency) continue;
      const facts = this.#limitFacts(limit, now);
      for (const { metric, window, dimension, headroomField } of METRICS) {
        const limitValue = limit[metric];
        if (limitValue === undefined) continue;
        const headroom = limit[headroomField];
        const effectiveLimit = limitValue - headroom;
        const used = window === 'daily' ? facts.daily[dimension] : facts.monthly[dimension];
        const outstanding = facts.outstanding[dimension];
        const requestValue = requested[dimension];
        const projected = used + outstanding + requestValue;
        const ok = projected <= effectiveLimit;
        const ratio = effectiveLimit > 0 ? roundRatio(projected / effectiveLimit) : null;
        const warning = ok && effectiveLimit > 0 && projected >= effectiveLimit * limit.softWarnRatio;
        checks.push({
          limitId: limit.id,
          scope: limit.scope,
          scopeId: limit.scopeId,
          metric,
          window,
          dimension,
          limit: limitValue,
          headroom,
          effectiveLimit,
          used,
          outstanding,
          requested: requestValue,
          projected,
          ok,
          ratio,
          warnRatio: limit.softWarnRatio,
          warning,
        });
      }
    }
    return checks;
  }

  #maxChargeFailures(scope, amountMinor) {
    const failures = [];
    if (amountMinor === 0) return failures;
    for (const limit of this.#state.limits) {
      const key = BUDGET_SCOPE_ID_KEYS[limit.scope];
      if (scope[key] !== limit.scopeId) continue;
      if (limit.maxChargeMinor !== undefined && amountMinor > limit.maxChargeMinor) {
        failures.push({ limitId: limit.id, scope: limit.scope, scopeId: limit.scopeId, maxChargeMinor: limit.maxChargeMinor, requestedMinor: amountMinor });
      }
    }
    return failures;
  }

  #unresolvedUnknown(scope) {
    const out = [];
    for (const entry of this.#state.usage) {
      if (entry.kind !== 'unknown') continue;
      if (this.#state.unknownResolutions[entry.id] !== undefined) continue;
      if (scopeOverlaps(entry.scope, scope)) out.push(entry.id);
    }
    return out;
  }

  #evaluate(requestRaw, now) {
    const request = normalizeReserveRequest(requestRaw, this.#state);
    const decision = {
      schema: BUDGET_LEDGER_DECISION_SCHEMA,
      at: now,
      atIso: iso(now),
      allowed: false,
      code: '',
      reason: '',
      request: publicRequest(request),
      warnings: [],
      checks: [],
    };
    const denied = (code, reason, extra = {}) => {
      decision.allowed = false;
      decision.code = code;
      decision.reason = reason;
      Object.assign(decision, extra);
      return { decision, request };
    };
    if (request.currency !== this.#state.currency) {
      return denied(BUDGET_DENIAL_CODES.currencyMismatch,
        `request currency ${request.currency} does not match ledger currency ${this.#state.currency}; no implicit FX conversion`);
    }
    if (request.pricing !== 'fixed' && request.ceilingMinor === null) {
      return denied(BUDGET_DENIAL_CODES.specificCeilingRequired,
        `${request.pricing} pricing cannot be bounded without a specific ceilingMinor; ${request.unattended ? 'unattended dispatch is blocked' : 'provide an explicit ceiling'}`,
        { requiresCeiling: true, pricing: request.pricing, unattended: request.unattended });
    }
    if (request.reservedAmountMinor === null) {
      return denied(BUDGET_DENIAL_CODES.specificCeilingRequired,
        'a reservation needs a bounded estimated maximum (estimatedMaxMinor or ceilingMinor)',
        { requiresCeiling: true, pricing: request.pricing, unattended: request.unattended });
    }
    let permissionId = null;
    if (request.usesPaidApi) {
      const permission = this.#findValidPermission(request.scope, request.billingPermissionId, now);
      if (!permission) {
        return denied(BUDGET_DENIAL_CODES.paidApiPermissionRequired,
          'paid API dispatch requires an explicit, unexpired, unrevoked, scope-matching billing permission; the ledger never switches to a paid API implicitly');
      }
      permissionId = permission.id;
      decision.permissionId = permissionId;
    }
    if (request.reservedAmountMinor > 0) {
      const unknownIds = this.#unresolvedUnknown(request.scope);
      if (unknownIds.length > 0) {
        return denied(BUDGET_DENIAL_CODES.unresolvedUnknownCost,
          'unknown cost is never zero; resolve unknown usage entries before further paid dispatch in this scope',
          { unknownUsageIds: unknownIds });
      }
    }
    if (request.unattended) {
      const profileId = request.profileId;
      const profile = this.#state.profiles[profileId];
      const cap = profile ? profile.additionalPaidLimitMinor : 0;
      const commitment = profileCommitment(this.#state, profileId);
      if (commitment.committedMinor + request.reservedAmountMinor > cap) {
        const code = cap === 0
          ? BUDGET_DENIAL_CODES.unattendedAdditionalPaidDisabled
          : BUDGET_DENIAL_CODES.unattendedPaidBudgetExceeded;
        return denied(code,
          cap === 0
            ? `unattended profile "${profileId}" permits zero additional paid spend until configured`
            : `unattended profile "${profileId}" additional paid budget of ${cap} would be exceeded`,
          {
            profileId,
            profileConfigured: profile !== undefined,
            additionalPaidLimitMinor: cap,
            profileCommittedMinor: commitment.committedMinor,
            requestedMinor: request.reservedAmountMinor,
          });
      }
    }
    const requested = {
      amountMinor: request.reservedAmountMinor,
      tokens: request.estimatedMaxTokens,
      timeMs: request.estimatedMaxTimeMs,
    };
    const checks = this.#limitChecks(request.scope, requested, now);
    decision.checks = checks;
    decision.warnings = warningsFromChecks(checks);
    const maxChargeFailures = this.#maxChargeFailures(request.scope, request.reservedAmountMinor);
    if (maxChargeFailures.length > 0) {
      return denied(BUDGET_DENIAL_CODES.perCallCapExceeded,
        `requested ${request.reservedAmountMinor} exceeds maxChargeMinor ${maxChargeFailures[0].maxChargeMinor} on limit ${maxChargeFailures[0].limitId}`,
        { blockedBy: maxChargeFailures[0], maxChargeFailures });
    }
    const failed = checks.filter((check) => !check.ok);
    if (failed.length > 0) {
      const first = failed[0];
      return denied(BUDGET_DENIAL_CODES.budgetExceeded,
        `${first.scope}:${first.scopeId} ${first.metric} would be ${first.projected} (used ${first.used} + outstanding ${first.outstanding} + requested ${first.requested}) against effective limit ${first.effectiveLimit} (limit ${first.limit}, headroom ${first.headroom})`,
        { blockedBy: first, failedChecks: failed });
    }
    decision.allowed = true;
    decision.code = 'allowed';
    decision.reason = 'within applicable limits';
    return { decision, request };
  }

  /** Preflight: same checks as reserve() but commit nothing. Not a reservation. */
  check(requestRaw) {
    const now = this.#now();
    const { decision } = this.#evaluate(requestRaw, now);
    return decision;
  }

  // ---- reservations ---------------------------------------------------------

  /**
   * Atomically reserve the request's estimated MAXIMUM (amount/tokens/time)
   * against every applicable scope limit.  Either the hold is appended before
   * this call returns, or the request is denied and the state is unchanged.
   */
  reserve(requestRaw) {
    const now = this.#now();
    const { decision, request } = this.#evaluate(requestRaw, now);
    if (!decision.allowed) return decision;
    const reservation = {
      id: this.#nextId('reservation'),
      status: 'reserved',
      createdAt: now,
      updatedAt: now,
      expiresAt: now + request.ttlMs,
      scope: request.scope,
      category: request.category,
      currency: request.currency,
      pricing: request.pricing,
      reserved: {
        amountMinor: request.reservedAmountMinor,
        tokens: request.estimatedMaxTokens,
        timeMs: request.estimatedMaxTimeMs,
      },
      estimatedMaxMinor: request.estimatedMaxMinor ?? null,
      usesPaidApi: request.usesPaidApi,
      unattended: request.unattended,
      profileId: request.profileId,
      permissionId: decision.permissionId ?? null,
      note: request.note,
    };
    if (reservation.estimatedMaxMinor === undefined) reservation.estimatedMaxMinor = null;
    this.#state.reservations.push(reservation);
    this.#state.revision += 1;
    decision.code = 'reserved';
    decision.reason = `reserved ${reservation.reserved.amountMinor} minor units (tokens ${reservation.reserved.tokens}, timeMs ${reservation.reserved.timeMs}) until ${iso(reservation.expiresAt)} or reconciliation`;
    decision.reservationId = reservation.id;
    decision.reservation = clone(reservation);
    return decision;
  }

  listReservations(filter = {}) {
    const { status } = filter;
    return clone(this.#state.reservations.filter((reservation) => status === undefined || reservation.status === status));
  }

  /** Outstanding holds (status 'reserved') with age/expiry computed at `at` (or the ledger clock). */
  listOutstandingReservations({ at } = {}) {
    const now = this.#now(at);
    return this.#state.reservations
      .filter((reservation) => reservation.status === 'reserved')
      .map((reservation) => ({
        ...clone(reservation),
        ageMs: now - reservation.createdAt,
        expired: now >= reservation.expiresAt,
      }));
  }

  #reconcileCapChecks(reservation, now) {
    const checks = this.#limitChecks(reservation.scope, { amountMinor: 0, tokens: 0, timeMs: 0 }, now);
    const limitCapBreached = checks.some((check) => check.projected > check.effectiveLimit);
    let profileBreached = false;
    if (reservation.profileId !== null && reservation.profileId !== undefined) {
      const profile = this.#state.profiles[reservation.profileId];
      const cap = profile ? profile.additionalPaidLimitMinor : 0;
      profileBreached = profileCommitment(this.#state, reservation.profileId).committedMinor > cap;
    }
    return { checks, capBreached: limitCapBreached || profileBreached, limitCapBreached, profileBreached };
  }

  /**
   * Settle an outstanding reservation with measured/estimated actuals.
   * If any actual exceeds the reserved maximum, the call returns
   * `{ reconciled: false, code: 'actual_exceeds_reservation', overrun }` and
   * changes nothing unless `allowOverrun: true` is passed.  With that explicit
   * acknowledgement the full measured actual is recorded (never capped to the
   * estimate), the excess is reported as `overrun`, and `capBreached` tells
   * the caller whether applicable caps are now overrun.
   */
  reconcile(reservationId, actual, options = {}) {
    const code = 'budget/invalid-reconciliation';
    const id = assertText(reservationId, 'reservationId', { max: 120, code });
    const reservation = this.#state.reservations.find((entry) => entry.id === id);
    if (!reservation) fail('budget/unknown-reservation', `reservation "${id}" does not exist`);
    if (reservation.status !== 'reserved') {
      fail('budget/reservation-not-outstanding', `reservation "${id}" is ${reservation.status}, not reserved`, { status: reservation.status });
    }
    if (!isPlainObject(actual)) fail(code, 'actual must be an object');
    rejectUnknownFields(actual, new Set(['amountMinor', 'tokens', 'timeMs']), code, 'actual');
    if (actual.amountMinor === undefined) fail(code, 'actual.amountMinor is required for reconciliation');
    const actualAmount = assertInteger(actual.amountMinor, 'actual.amountMinor', { code });
    const actualTokens = actual.tokens === undefined ? 0 : assertInteger(actual.tokens, 'actual.tokens', { code });
    const actualTimeMs = actual.timeMs === undefined ? 0 : assertInteger(actual.timeMs, 'actual.timeMs', { code });
    if (!isPlainObject(options)) fail(code, 'reconciliation options must be an object');
    rejectUnknownFields(options, new Set(['kind', 'allowOverrun', 'at', 'note']), code, 'reconciliation options');
    const kind = options.kind ?? 'measured';
    if (!['measured', 'estimated', 'included'].includes(kind)) {
      fail(code, 'kind must be measured, estimated or included');
    }
    if (kind === 'included' && actualAmount !== 0) fail(code, 'included reconciliation must have amountMinor 0');
    const allowOverrun = options.allowOverrun === undefined ? false : assertBoolean(options.allowOverrun, 'allowOverrun', code);
    const now = this.#now();
    const at = options.at === undefined ? now : assertTimestamp(options.at, 'options.at', code);
    if (at > now) fail(code, 'reconciliation at must not be in the future');
    if (at < reservation.createdAt) fail(code, 'reconciliation at cannot precede the reservation');

    const overrun = {
      amountMinor: Math.max(0, actualAmount - reservation.reserved.amountMinor),
      tokens: Math.max(0, actualTokens - reservation.reserved.tokens),
      timeMs: Math.max(0, actualTimeMs - reservation.reserved.timeMs),
    };
    const hasOverrun = overrun.amountMinor > 0 || overrun.tokens > 0 || overrun.timeMs > 0;
    if (hasOverrun && !allowOverrun) {
      return {
        schema: BUDGET_LEDGER_DECISION_SCHEMA,
        at: now,
        atIso: iso(now),
        reconciled: false,
        code: 'actual_exceeds_reservation',
        reason: 'actual usage exceeds the reserved maximum; re-run with allowOverrun: true to record the measured overrun explicitly',
        reservationId: id,
        reserved: clone(reservation.reserved),
        actual: { amountMinor: actualAmount, tokens: actualTokens, timeMs: actualTimeMs },
        overrun,
      };
    }

    const released = {
      amountMinor: Math.max(0, reservation.reserved.amountMinor - actualAmount),
      tokens: Math.max(0, reservation.reserved.tokens - actualTokens),
      timeMs: Math.max(0, reservation.reserved.timeMs - actualTimeMs),
    };
    const usageEntry = {
      kind,
      scope: clone(reservation.scope),
      category: reservation.category,
      currency: reservation.currency,
      amountMinor: actualAmount,
      tokens: actualTokens,
      timeMs: actualTimeMs,
      at,
      reservationId: reservation.id,
      profileId: reservation.profileId ?? null,
      note: options.note ?? null,
    };
    if (hasOverrun) usageEntry.overrun = { ...overrun };
    const entry = {
      id: this.#nextId('usage'),
      ...usageEntry,
      recordedAt: now,
    };
    deepFreeze(entry);
    this.#state.usage.push(entry);

    reservation.status = 'settled';
    reservation.updatedAt = now;
    reservation.settledAt = now;
    reservation.usageId = entry.id;
    reservation.kind = kind;
    reservation.actual = { amountMinor: actualAmount, tokens: actualTokens, timeMs: actualTimeMs };
    reservation.released = clone(released);
    if (hasOverrun) reservation.overrun = clone(overrun);
    this.#state.revision += 1;

    const { checks, capBreached, limitCapBreached, profileBreached } = this.#reconcileCapChecks(reservation, now);
    return {
      schema: BUDGET_LEDGER_DECISION_SCHEMA,
      at: now,
      atIso: iso(now),
      reconciled: true,
      code: 'reconciled',
      reason: hasOverrun ? 'measured overrun recorded with explicit acknowledgement' : 'reservation reconciled with measured actuals',
      reservationId: reservation.id,
      usageId: entry.id,
      kind,
      reserved: clone(reservation.reserved),
      actual: clone(reservation.actual),
      released,
      overrun,
      overrunApproved: hasOverrun,
      capBreached,
      limitCapBreached,
      profileBreached,
      stopDispatch: capBreached,
      warnings: warningsFromChecks(checks),
      checks,
    };
  }

  /** Alias for reconcile(). */
  reconcileReservation(reservationId, actual, options = {}) {
    return this.reconcile(reservationId, actual, options);
  }

  /** Release an outstanding hold without recording usage (e.g. dispatch never happened). */
  releaseReservation(reservationId, options = {}) {
    const code = 'budget/invalid-reconciliation';
    const id = assertText(reservationId, 'reservationId', { max: 120, code });
    if (!isPlainObject(options)) fail(code, 'release options must be an object');
    rejectUnknownFields(options, new Set(['reason', 'at']), code, 'release options');
    const reservation = this.#state.reservations.find((entry) => entry.id === id);
    if (!reservation) fail('budget/unknown-reservation', `reservation "${id}" does not exist`);
    if (reservation.status !== 'reserved') {
      fail('budget/reservation-not-outstanding', `reservation "${id}" is ${reservation.status}, not reserved`, { status: reservation.status });
    }
    const now = this.#now(options.at);
    const reason = assertOptionalText(options.reason, 'release.reason', { max: 500, code });
    reservation.status = 'released';
    reservation.updatedAt = now;
    reservation.releasedAt = now;
    reservation.releaseReason = reason;
    this.#state.revision += 1;
    return {
      schema: BUDGET_LEDGER_DECISION_SCHEMA,
      at: now,
      atIso: iso(now),
      released: true,
      code: 'released',
      reason: reason ?? 'reservation released; full hold returned',
      reservationId: reservation.id,
      held: clone(reservation.reserved),
      releasedAmount: clone(reservation.reserved),
    };
  }

  /** Alias for releaseReservation(). */
  release(reservationId, options = {}) {
    return this.releaseReservation(reservationId, options);
  }

  /**
   * Interruption recovery: every outstanding reservation whose expiresAt has
   * passed (or whose age >= maxAgeMs) is converted into an immutable
   * `kind: 'unknown'` usage entry and quarantined.  Unknown is never zero, so
   * the scope is now blocked for further paid dispatch until the caller
   * resolves the unknown amount with resolveUnknown() (or has already
   * reconciled/released it explicitly, which should be preferred when actuals
   * are known).
   */
  quarantineExpiredReservations({ at, maxAgeMs } = {}) {
    const now = this.#now(at);
    if (maxAgeMs !== undefined) assertInteger(maxAgeMs, 'maxAgeMs', { min: 0 });
    const quarantined = [];
    for (const reservation of this.#state.reservations) {
      if (reservation.status !== 'reserved') continue;
      const expired = now >= reservation.expiresAt
        || (maxAgeMs !== undefined && now - reservation.createdAt >= maxAgeMs);
      if (!expired) continue;
      reservation.status = 'quarantined';
      reservation.updatedAt = now;
      reservation.quarantinedAt = now;
      const entry = {
        id: this.#nextId('usage'),
        kind: 'unknown',
        scope: clone(reservation.scope),
        category: reservation.category,
        currency: reservation.currency,
        amountMinor: null,
        tokens: reservation.reserved.tokens,
        timeMs: reservation.reserved.timeMs,
        at: now,
        recordedAt: now,
        reservationId: reservation.id,
        profileId: reservation.profileId ?? null,
        note: 'unresolved outstanding reservation after interruption',
      };
      deepFreeze(entry);
      this.#state.usage.push(entry);
      reservation.unknownUsageId = entry.id;
      quarantined.push({ reservationId: reservation.id, usageId: entry.id, reserved: clone(reservation.reserved), expiresAt: reservation.expiresAt });
    }
    if (quarantined.length > 0) this.#state.revision += 1;
    return {
      schema: BUDGET_LEDGER_DECISION_SCHEMA,
      at: now,
      atIso: iso(now),
      quarantinedCount: quarantined.length,
      quarantined,
      note: 'quarantined reservations become unknown usage entries (amountMinor null) and block further paid dispatch until resolveUnknown()',
    };
  }

  // ---- usage ----------------------------------------------------------------

  usageEntries() {
    return Object.freeze(this.#state.usage.map((entry) => frozenClone(entry)));
  }

  /** Append one immutable usage entry (measured / estimated / included / unknown). */
  recordUsage(input) {
    const now = this.#now();
    const normalized = normalizeUsageInput(input, { state: this.#state, now });
    const entry = {
      id: this.#nextId('usage'),
      ...normalized,
      recordedAt: now,
    };
    deepFreeze(entry);
    this.#state.usage.push(entry);
    this.#state.revision += 1;
    const checks = this.#limitChecks(entry.scope, { amountMinor: 0, tokens: 0, timeMs: 0 }, now);
    return {
      schema: BUDGET_LEDGER_DECISION_SCHEMA,
      at: now,
      atIso: iso(now),
      recorded: true,
      code: 'usage_recorded',
      entry: frozenClone(entry),
      warnings: warningsFromChecks(checks),
      checks,
    };
  }

  /**
   * Append a measured/estimated/included resolution for an earlier unknown
   * usage entry. The original unknown entry is never modified (immutable);
   * the resolution entry is linked by `resolvesUsageId` and counted once.
   */
  resolveUnknown(usageId, resolution = {}) {
    const code = 'budget/invalid-reconciliation';
    const id = assertText(usageId, 'usageId', { max: 120, code });
    const now = this.#now();
    const entry = this.#state.usage.find((candidate) => candidate.id === id);
    if (!entry) fail('budget/unknown-usage', `usage entry "${id}" does not exist`);
    if (entry.kind !== 'unknown') fail('budget/not-unknown-usage', `usage entry "${id}" is not an unknown entry`);
    if (this.#state.unknownResolutions[id] !== undefined) {
      fail('budget/unknown-already-resolved', `unknown usage "${id}" is already resolved by ${this.#state.unknownResolutions[id]}`);
    }
    if (!isPlainObject(resolution)) fail(code, 'resolution must be an object');
    rejectUnknownFields(resolution, new Set(['kind', 'amountMinor', 'at', 'note']), code, 'resolution');
    const kind = resolution.kind ?? 'measured';
    if (!['measured', 'estimated', 'included'].includes(kind)) fail(code, 'resolution kind must be measured, estimated or included');
    let amountMinor;
    if (kind === 'included') {
      amountMinor = resolution.amountMinor === undefined ? 0 : resolution.amountMinor;
      if (amountMinor !== 0) fail(code, 'an included resolution must have amountMinor 0');
    } else {
      amountMinor = assertInteger(resolution.amountMinor, 'resolution.amountMinor', { code });
    }
    const at = resolution.at === undefined ? now : assertTimestamp(resolution.at, 'resolution.at', code);
    if (at > now) fail(code, 'resolution at must not be in the future');
    const note = resolution.note === undefined ? null : assertText(resolution.note, 'resolution.note', { max: 500, code });
    const resolutionEntry = {
      id: this.#nextId('usage'),
      kind,
      scope: clone(entry.scope),
      category: entry.category,
      currency: entry.currency,
      amountMinor,
      tokens: 0,
      timeMs: 0,
      at,
      recordedAt: now,
      reservationId: entry.reservationId ?? null,
      profileId: entry.profileId ?? null,
      note,
      resolvesUsageId: id,
    };
    deepFreeze(resolutionEntry);
    this.#state.usage.push(resolutionEntry);
    this.#state.unknownResolutions[id] = resolutionEntry.id;
    this.#state.revision += 1;
    const checks = this.#limitChecks(entry.scope, { amountMinor: 0, tokens: 0, timeMs: 0 }, now);
    return {
      schema: BUDGET_LEDGER_DECISION_SCHEMA,
      at: now,
      atIso: iso(now),
      resolved: true,
      code: 'unknown_resolved',
      usageId: id,
      resolutionUsageId: resolutionEntry.id,
      entry: frozenClone(resolutionEntry),
      warnings: warningsFromChecks(checks),
      checks,
    };
  }

  // ---- snapshots -------------------------------------------------------------

  /**
   * Derived, current view of usage per scope + per-limit window consumption.
   * Unknown amounts are represented as null (never 0) with `complete: false`.
   */
  snapshot({ at } = {}) {
    const now = this.#now(at);
    const state = this.#state;
    const scopeMap = new Map();
    const ensure = (type, id) => {
      const key = `${type}\u0000${id}`;
      if (!scopeMap.has(key)) scopeMap.set(key, { type, id });
    };
    for (const limit of state.limits) ensure(limit.scope, limit.scopeId);
    for (const entry of state.usage) {
      for (const type of BUDGET_SCOPE_TYPES) {
        const value = entry.scope[BUDGET_SCOPE_ID_KEYS[type]];
        if (value !== undefined) ensure(type, value);
      }
    }
    for (const reservation of state.reservations) {
      if (reservation.status !== 'reserved') continue;
      for (const type of BUDGET_SCOPE_TYPES) {
        const value = reservation.scope[BUDGET_SCOPE_ID_KEYS[type]];
        if (value !== undefined) ensure(type, value);
      }
    }
    const scopeOrder = new Map(BUDGET_SCOPE_TYPES.map((type, index) => [type, index]));
    const scopeRefs = [...scopeMap.values()].sort((a, b) => {
      const typeDiff = scopeOrder.get(a.type) - scopeOrder.get(b.type);
      if (typeDiff !== 0) return typeDiff;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

    const scopes = scopeRefs.map(({ type, id }) => {
      const key = BUDGET_SCOPE_ID_KEYS[type];
      const entries = state.usage.filter((entry) => entry.scope[key] === id);
      const reservations = state.reservations.filter((reservation) => reservation.scope[key] === id);
      const limits = state.limits.filter((limit) => limit.scope === type && limit.scopeId === id);
      const usage = aggregateUsage(entries, state);
      const outstanding = runningOutstanding(reservations.filter((r) => r.status === 'reserved'), undefined, undefined, state.currency);
      const limitSnapshots = limits.map((limit) => {
        const facts = this.#limitFacts(limit, now);
        const daily = {};
        const monthly = {};
        let stateLabel = 'ok';
        let exhausted = false;
        let overrun = false;
        let warning = false;
        for (const { metric, window, dimension, headroomField } of METRICS) {
          const limitValue = limit[metric];
          if (limitValue === undefined) continue;
          const source = window === 'daily' ? facts.daily : facts.monthly;
          const fact = windowFact(limitValue, limit[headroomField], source[dimension], facts.outstanding[dimension], limit.softWarnRatio);
          if (window === 'daily') daily[dimension] = fact; else monthly[dimension] = fact;
          if (fact.overrun) overrun = true;
          if (fact.exhausted) exhausted = true;
          if (fact.warning) warning = true;
        }
        if (overrun) stateLabel = 'overrun';
        else if (exhausted) stateLabel = 'exhausted';
        else if (warning) stateLabel = 'warning';
        return {
          id: limit.id,
          scope: limit.scope,
          scopeId: limit.scopeId,
          currency: limit.currency,
          resetTimezone: limit.resetTimezone,
          day: facts.nowKeys.day,
          month: facts.nowKeys.month,
          softWarnRatio: limit.softWarnRatio,
          maxChargeMinor: limit.maxChargeMinor ?? null,
          daily,
          monthly,
          state: stateLabel,
        };
      });
      const unknownUsageIds = entries
        .filter((entry) => entry.kind === 'unknown' && state.unknownResolutions[entry.id] === undefined)
        .map((entry) => entry.id);
      let scopeState = 'ok';
      if (limitSnapshots.some((limit) => limit.state === 'overrun')) scopeState = 'overrun';
      else if (unknownUsageIds.length > 0) scopeState = 'unknown';
      else if (limitSnapshots.some((limit) => limit.state === 'exhausted')) scopeState = 'exhausted';
      else if (limitSnapshots.some((limit) => limit.state === 'warning')) scopeState = 'warning';
      return {
        scope: type,
        scopeId: id,
        usage,
        outstanding,
        unknownBlocked: unknownUsageIds.length > 0,
        unknownUsageIds,
        limits: limitSnapshots,
        state: scopeState,
      };
    });

    const totals = aggregateUsage(state.usage, state);
    const outstanding = runningOutstanding(state.reservations, undefined, undefined, undefined);
    const profiles = Object.values(state.profiles).map((profile) => {
      const commitment = profileCommitment(state, profile.id);
      const remainingMinor = profile.additionalPaidLimitMinor - commitment.committedMinor;
      return {
        id: profile.id,
        additionalPaidLimitMinor: profile.additionalPaidLimitMinor,
        usedMinor: commitment.usedMinor,
        outstandingMinor: commitment.outstandingMinor,
        committedMinor: commitment.committedMinor,
        remainingMinor,
        exhausted: commitment.committedMinor >= profile.additionalPaidLimitMinor,
      };
    });
    return {
      schema: BUDGET_LEDGER_SNAPSHOT_SCHEMA,
      at: now,
      atIso: iso(now),
      revision: state.revision,
      currency: state.currency,
      timezone: state.timezone,
      complete: totals.complete,
      totals,
      outstanding,
      scopes,
      profiles,
    };
  }

  /** Persist an immutable copy of the current snapshot in the ledger state. */
  recordScopeSnapshot({ at, label } = {}) {
    const now = this.#now(at);
    const labelText = label === undefined ? null : assertText(label, 'label', { max: 200 });
    const snapshot = this.snapshot({ at: now });
    const id = this.#nextId('snapshot');
    this.#state.revision += 1;
    snapshot.revision = this.#state.revision;
    const record = { id, at: now, atIso: iso(now), label: labelText, snapshot };
    this.#state.scopeSnapshots.push(deepFreeze(clone(record)));
    return clone(record);
  }

  listScopeSnapshots() { return clone(this.#state.scopeSnapshots); }

  // ---- persistence -----------------------------------------------------------

  /** Deep copy of the JSON-serializable state. */
  exportState() { return clone(this.#state); }

  /** Canonical JSON string (sorted object keys) of the full ledger state. */
  serialize() { return budgetStableStringify(this.#state); }

  /**
   * Serialize async callbacks on a single promise chain.  Use this around
   * reserve -> await dispatch -> reconcile when several async workers share one
   * ledger.  reserve() itself is already atomic; this helper additionally
   * orders multi-step async sections (e.g. so a reconcile is not interleaved
   * between another worker's reserve and dispatch).
   */
  runExclusive(callback) {
    if (typeof callback !== 'function') fail('budget/invalid-argument', 'runExclusive requires a function');
    const next = this.#queue.then(() => callback(this));
    this.#queue = next.then(() => undefined, () => undefined);
    return next;
  }
}

/** Convenience factory with the same options as the BudgetLedger constructor. */
export function createBudgetLedger(options = {}) {
  return new BudgetLedger(options);
}
