/**
 * V7.1 P0-04 — one deterministic spending authority for every paid call.
 *
 * This module is a pure, in-memory policy/ledger boundary.  The durable
 * runtime adapter owns persistence and serialises writes; callers inject a
 * `clock` and may inject an `idFactory`.  There is no fs, network, timer,
 * process or randomness access here.
 *
 * It composes the tested `BudgetLedger` core (single-currency integer minor
 * units, timezone-aware daily/monthly windows, soft warnings, token/time
 * limits, atomic reservation of the estimated MAXIMUM, reconciliation,
 * overrun acknowledgement, unknown-cost quarantine and paid-API permissions)
 * and adds the pieces P0-04 requires across scheduler, Night Shift, retries,
 * reviews, models, media, tools and plugins:
 *
 *   - a strict hierarchy: account → workspace → project → team → provider
 *     → task → overnight_session.  A budget node inherits its parent's
 *     effective cap per metric and a child can only narrow it (requested
 *     values above the parent are clamped, never allowed to expand it).
 *   - operation identity and idempotency: reserve() accepts a `call` context
 *     (`operationId`, optional `idempotencyKey`, `attempt`, `channel`) and a
 *     duplicate logical attempt returns the original reservation without a
 *     second hold.  A new attempt or an idempotency conflict is explicit.
 *   - measured / estimated / included / unpriced / unknown are distinct.
 *     `unpriced` and `unknown` always carry amountMinor: null (never zero);
 *     snapshots expose them separately and mark the picture incomplete.
 *   - subscriptions: active included usage is settled as `included` (zero
 *     incremental charge); expired, exhausted or unknown subscriptions fail
 *     closed unless the caller explicitly authorised a paid fallback AND the
 *     normal paid permission/ceiling/limit checks pass.
 *   - unpriced paid usage is blocked unless the request supplies an explicit
 *     bounded `ceilingMinor`.  No implicit provider fallback exists.
 *   - interruptions turn an unresolved hold into `unknown` usage with
 *     amountMinor: null.  Paying dispatch in an overlapping scope is blocked
 *     until the unknown is resolved; resolving appends truth and never edits
 *     the original unknown entry.
 *   - receipts bind the operation, idempotency key, attempt, channel,
 *     category, reservation and settlement (amount, tokens, time, released
 *     hold, overrun flags) into a deterministic record.
 *
 * Persistence seam: `serialize()` / `SpendingAuthority.restore(serialized,
 * { clock, idFactory? })`.  The JSON state embeds the BudgetLedger state and
 * is canonical/deterministic for equal histories.  A durable adapter must
 * still serialise concurrent writers (same single-writer rule as the core).
 */

import {
  BudgetLedger,
  BUDGET_DEFAULT_UNATTENDED_PROFILE_ID,
  BUDGET_MAX_RESERVATION_TTL_MS,
  BUDGET_SCOPE_ID_KEYS,
  BUDGET_USAGE_CATEGORIES,
  budgetStableStringify,
  currencyMinorDigits,
  majorToMinor,
  minorToMajor,
  normalizeBudgetLimit,
} from './budgetLedger.js';

export {
  majorToMinor,
  minorToMajor,
  currencyMinorDigits,
  budgetStableStringify,
  BUDGET_DEFAULT_UNATTENDED_PROFILE_ID,
  BUDGET_SCOPE_ID_KEYS,
  BUDGET_USAGE_CATEGORIES,
};

export const SPENDING_AUTHORITY_SCHEMA = 'shall.spendingAuthority.state.v1';
export const SPENDING_SNAPSHOT_SCHEMA = 'shall.spendingAuthority.snapshot.v1';
export const SPENDING_DECISION_SCHEMA = 'shall.spendingAuthority.decision.v1';
export const SPENDING_RECEIPT_SCHEMA = 'shall.spendingAuthority.receipt.v1';

export const SPENDING_SCOPE_TYPES = Object.freeze([
  'account',
  'workspace',
  'project',
  'team',
  'provider',
  'task',
  'overnight_session',
]);

/** Strict hierarchy order: account → workspace → project → team → provider → task → overnight_session. */
export const SPENDING_SCOPE_KEYS = Object.freeze([
  'accountId',
  'workspaceId',
  'projectId',
  'teamId',
  'providerId',
  'taskId',
  'overnightSessionId',
]);

/** Same categories as BudgetLedger so the two cores compose without lossy mapping. */
export const SPENDING_CATEGORIES = Object.freeze([...BUDGET_USAGE_CATEGORIES]);
export const SPENDING_CALL_CHANNELS = Object.freeze([
  'scheduler',
  'night_shift',
  'model',
  'media',
  'tool',
  'plugin',
  'review',
  'retry',
  'manual',
  'other',
]);
export const SPENDING_PRICING_MODES = Object.freeze(['fixed', 'variable', 'unpriced']);
export const SPENDING_USAGE_KINDS = Object.freeze(['measured', 'estimated', 'included', 'unpriced', 'unknown']);
export const SPENDING_SUBSCRIPTION_STATUSES = Object.freeze(['active', 'expired', 'exceeded', 'unknown']);
export const SPENDING_BILLING_MODES = Object.freeze(['paid', 'subscription']);
export const SPENDING_DEFAULT_POLICY = Object.freeze({
  timezone: 'UTC',
  currency: 'USD',
  reservationTtlMs: 24 * 60 * 60 * 1000,
  softWarnRatio: 0.8,
});
export const SPENDING_PAID_FALLBACK = 'disabled';

export const SPENDING_DENIAL_CODES = Object.freeze({
  budgetExceeded: 'budget_exceeded',
  perCallCapExceeded: 'per_call_cap_exceeded',
  currencyMismatch: 'currency_mismatch',
  specificCeilingRequired: 'specific_ceiling_required',
  unpricedChargeBlocked: 'unpriced_charge_blocked',
  paidApiPermissionRequired: 'paid_api_permission_required',
  unresolvedUnknownCost: 'unresolved_unknown_cost',
  unattendedAdditionalPaidDisabled: 'unattended_additional_paid_disabled',
  unattendedPaidBudgetExceeded: 'unattended_paid_budget_exceeded',
  subscriptionExpired: 'subscription_expired',
  subscriptionExceeded: 'subscription_exceeded',
  subscriptionUnknown: 'subscription_unknown',
  subscriptionScopeMismatch: 'subscription_scope_mismatch',
  idempotencyConflict: 'idempotency_conflict',
});

export class SpendingAuthorityError extends Error {
  constructor(code, message, details = {}) {
    super(`${code}: ${message}`);
    this.name = 'SpendingAuthorityError';
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details = {}) {
  throw new SpendingAuthorityError(code, message, details);
}

const MAX_TIMESTAMP = 8_640_000_000_000_000;
const SCOPE_KEYS = SPENDING_SCOPE_KEYS;
const CATEGORY_SET = new Set(SPENDING_CATEGORIES);
const CHANNEL_SET = new Set(SPENDING_CALL_CHANNELS);
const PRICING_SET = new Set(SPENDING_PRICING_MODES);
const USAGE_KIND_SET = new Set(SPENDING_USAGE_KINDS);
const SUBSCRIPTION_STATUS_SET = new Set(SPENDING_SUBSCRIPTION_STATUSES);
const BILLING_MODE_SET = new Set(SPENDING_BILLING_MODES);

const METRIC_DEFINITIONS = Object.freeze([
  { dimension: 'amountMinor', headroom: 'reservedHeadroomMinor', metrics: ['dailyMinor', 'monthlyMinor'] },
  { dimension: 'tokens', headroom: 'reservedHeadroomTokens', metrics: ['dailyTokens', 'monthlyTokens'] },
  { dimension: 'timeMs', headroom: 'reservedHeadroomTimeMs', metrics: ['dailyTimeMs', 'monthlyTimeMs'] },
]);
const METRIC_ORDER = Object.freeze(METRIC_DEFINITIONS.flatMap((group) => group.metrics));
const METRIC_KEYS = new Set(METRIC_ORDER);
const HEADROOM_KEYS = new Set(METRIC_DEFINITIONS.map((group) => group.headroom));

const BUDGET_INPUT_FIELDS = new Set([
  'id',
  'path',
  'currency',
  'resetTimezone',
  'softWarnRatio',
  'label',
  'maxChargeMinor',
  ...METRIC_ORDER,
  ...HEADROOM_KEYS,
]);

const REQUEST_FIELDS = new Set([
  'scope',
  'call',
  'category',
  'currency',
  'pricing',
  'estimatedMaxMinor',
  'ceilingMinor',
  'estimatedMaxTokens',
  'estimatedMaxTimeMs',
  'unattended',
  'profileId',
  'usesPaidApi',
  'billingPermissionId',
  'subscriptionId',
  'fallback',
  'ttlMs',
  'note',
]);

const CALL_CONTEXT_FIELDS = new Set(['operationId', 'idempotencyKey', 'attempt', 'channel']);
const FALLBACK_FIELDS = new Set(['allowPaid']);
const ACTUAL_FIELDS = new Set(['kind', 'amountMinor', 'tokens', 'timeMs', 'includedValueMinor']);
const RECONCILE_OPTION_FIELDS = new Set(['allowOverrun', 'at', 'note', 'receipt']);
const RECEIPT_REF_FIELDS = new Set(['provider', 'providerReceiptId', 'providerRequestId', 'model', 'accountAlias', 'note']);
const INTERRUPT_OPTION_FIELDS = new Set(['at', 'reason', 'note']);
const RESOLUTION_FIELDS = new Set(['kind', 'amountMinor', 'at', 'note', 'receipt']);
const SUBSCRIPTION_FIELDS = new Set([
  'id',
  'scope',
  'status',
  'expiresAt',
  'includedAllowanceMinor',
  'currency',
  'label',
]);

const CALL_RECORD_FIELDS = new Set([
  'reservationId',
  'operationId',
  'idempotencyKey',
  'attempt',
  'channel',
  'category',
  'scope',
  'currency',
  'billing',
  'fallbackUsed',
  'subscriptionId',
  'subscriptionStatusAtReserve',
  'subscriptionHoldMinor',
  'consumedIncludedMinor',
  'requestedPricing',
  'requestedBoundMinor',
  'requestFingerprint',
  'reserveWarnings',
  'receiptId',
  'usageId',
  'usageLabel',
  'settlementFingerprint',
  'resolutionReceiptId',
]);

const SUBSCRIPTION_RECORD_FIELDS = new Set([
  'id',
  'scope',
  'status',
  'expiresAt',
  'includedAllowanceMinor',
  'currency',
  'label',
]);

const AUTHORITY_STATE_FIELDS = new Set([
  'schema',
  'revision',
  'currency',
  'timezone',
  'reservationTtlMs',
  'softWarnRatio',
  'counters',
  'budgets',
  'subscriptions',
  'calls',
  'receipts',
  'ledger',
]);

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clone(value) {
  return structuredClone(value);
}

function iso(at) {
  return new Date(at).toISOString();
}

function assertInteger(value, label, { min = 0, max = Number.MAX_SAFE_INTEGER, code = 'spending/invalid-argument' } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    fail(code, `${label} must be a safe integer between ${min} and ${max}`);
  }
  return value;
}

function assertTimestamp(value, label, code = 'spending/invalid-argument') {
  return assertInteger(value, label, { min: 0, max: MAX_TIMESTAMP, code });
}

function assertBoolean(value, label, code = 'spending/invalid-argument') {
  if (typeof value !== 'boolean') fail(code, `${label} must be a boolean`);
  return value;
}

function assertText(value, label, { max = 200, code = 'spending/invalid-argument' } = {}) {
  if (typeof value !== 'string') fail(code, `${label} must be a non-empty string`);
  const text = value.trim();
  if (text.length === 0) fail(code, `${label} must be a non-empty string`);
  if (text.length > max) fail(code, `${label} must be at most ${max} characters`);
  if (/[\u0000-\u001f\u007f]/.test(text)) fail(code, `${label} must not contain control characters`);
  return text;
}

function optionalText(value, label, opts) {
  if (value === undefined || value === null) return null;
  return assertText(value, label, opts);
}

function rejectUnknownFields(object, allowed, code, label) {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) fail(code, `${label} has unknown field "${key}"`);
  }
}

const validCurrencyCache = new Set(['USD']);
function normalizeCurrencyCode(value, code = 'spending/invalid-argument') {
  if (typeof value !== 'string' || !/^[A-Za-z]{3}$/.test(value.trim())) {
    fail(code, 'currency must be a 3-letter ISO 4217 code');
  }
  const currency = value.trim().toUpperCase();
  if (validCurrencyCache.has(currency)) return currency;
  try {
    currencyMinorDigits(currency);
  } catch {
    fail(code, `unknown currency "${currency}"`);
  }
  validCurrencyCache.add(currency);
  return currency;
}

function normalizeTimezone(value, code = 'spending/invalid-argument') {
  if (typeof value !== 'string' || value.trim().length === 0) {
    fail(code, 'timezone must be a non-empty IANA time zone');
  }
  const timezone = value.trim();
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(0);
  } catch {
    fail(code, `unknown timezone "${timezone}"`);
  }
  return timezone;
}

function normalizeSoftWarnRatio(value, code = 'spending/invalid-argument') {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1) {
    fail(code, 'softWarnRatio must be a finite number in (0, 1]');
  }
  return value;
}

/**
 * Normalize a strict hierarchy prefix.  Keys must follow
 * accountId → workspaceId → projectId → teamId → providerId → taskId →
 * overnightSessionId without gaps; a shorter prefix is an intentionally
 * smaller scope, not a skipped ancestor.
 */
function normalizeSpendingScope(input, label = 'scope', code = 'spending/invalid-scope') {
  if (!isPlainObject(input)) fail(code, `${label} must be an object of hierarchy identifiers`);
  for (const key of Object.keys(input)) {
    if (!SCOPE_KEYS.includes(key)) fail(code, `${label} has unknown scope key "${key}"`);
  }
  const out = {};
  let ended = false;
  for (let index = 0; index < SCOPE_KEYS.length; index += 1) {
    const key = SCOPE_KEYS[index];
    const value = input[key];
    if (value === undefined) {
      if (Object.keys(out).length === 0 && index === 0) {
        // accountId may be the first missing key; error is reported below.
      }
      ended = true;
      continue;
    }
    if (ended) {
      fail(code, `${label} must follow account → workspace → project → team → provider → task → overnight_session without gaps`);
    }
    out[key] = assertText(value, `${label}.${key}`, { max: 200, code });
  }
  if (Object.keys(out).length === 0) fail(code, `${label} must include at least accountId`);
  if (out.accountId === undefined) fail(code, `${label} must start at accountId`);
  return out;
}

function pathDepth(scope) {
  return Object.keys(scope).length;
}

function samePath(a, b) {
  if (pathDepth(a) !== pathDepth(b)) return false;
  for (const key of SCOPE_KEYS) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

function pathIsPrefix(prefix, full) {
  if (pathDepth(prefix) >= pathDepth(full)) return false;
  for (const key of SCOPE_KEYS) {
    if (prefix[key] === undefined) break;
    if (full[key] !== prefix[key]) return false;
  }
  return true;
}

function scopeOverlaps(a, b) {
  for (const key of SCOPE_KEYS) {
    if (a[key] !== undefined && b[key] !== undefined && a[key] === b[key]) return true;
  }
  return false;
}

function scopeCovers(cover, scope) {
  for (const key of SCOPE_KEYS) {
    if (cover[key] !== undefined && cover[key] !== scope[key]) return false;
  }
  return true;
}

/**
 * Reject two budget nodes that reuse a scope identifier under different
 * parent chains.  BudgetLedger limits match by (type, id), so such reuse would
 * let a limit cross-apply; fail closed at configuration time instead.
 */
function assertBudgetPathsCompatible(budgets) {
  for (let i = 0; i < budgets.length; i += 1) {
    for (let j = i + 1; j < budgets.length; j += 1) {
      const a = budgets[i];
      const b = budgets[j];
      const shared = Math.min(pathDepth(a.path), pathDepth(b.path));
      for (let depth = 0; depth < shared; depth += 1) {
        const key = SCOPE_KEYS[depth];
        if (a.path[key] !== b.path[key]) continue;
        for (let prefix = 0; prefix <= depth; prefix += 1) {
          const prior = SCOPE_KEYS[prefix];
          if (a.path[prior] !== b.path[prior]) {
            fail(
              'spending/scope-id-conflict',
              `scope identifier ${key} "${a.path[key]}" is bound to two different hierarchy paths`,
              { scopeKey: key, scopeId: a.path[key] },
            );
          }
        }
      }
    }
  }
}

/** Request scopes must never reuse a budget-bound id under a different parent chain. */
function assertScopeCompatibleWithBudgets(scope, budgets) {
  for (const budget of budgets) {
    const shared = Math.min(pathDepth(scope), pathDepth(budget.path));
    for (let depth = 0; depth < shared; depth += 1) {
      const key = SCOPE_KEYS[depth];
      if (scope[key] !== budget.path[key]) continue;
      for (let prefix = 0; prefix <= depth; prefix += 1) {
        const prior = SCOPE_KEYS[prefix];
        if (scope[prior] !== budget.path[prior]) {
          fail(
            'spending/scope-hierarchy-mismatch',
            `scope ${prior} "${scope[prior]}" conflicts with the budget hierarchy that owns ${key} "${scope[key]}"`,
            { scopeKey: key, scopeId: scope[key], budgetId: budget.id },
          );
        }
      }
    }
  }
}

function normalizeBudgetInput(input, defaults) {
  const code = 'spending/invalid-budget';
  if (!isPlainObject(input)) fail(code, 'budget must be an object');
  rejectUnknownFields(input, BUDGET_INPUT_FIELDS, code, 'budget');
  const path = normalizeSpendingScope(input.path, 'budget.path', code);
  const currency = input.currency === undefined
    ? defaults.currency
    : normalizeCurrencyCode(input.currency, code);
  if (currency !== defaults.currency) {
    fail('spending/currency-mismatch', `budget currency ${currency} must equal the authority currency ${defaults.currency}; there is no implicit FX conversion`);
  }
  const depth = pathDepth(path);
  const ledgerInput = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'path' || key === 'currency') continue;
    ledgerInput[key] = value;
  }
  ledgerInput.currency = currency;
  ledgerInput.scope = SPENDING_SCOPE_TYPES[depth - 1];
  ledgerInput.scopeId = path[SCOPE_KEYS[depth - 1]];
  const normalized = normalizeBudgetLimit(ledgerInput, {
    currency: defaults.currency,
    timezone: defaults.timezone,
    softWarnRatio: defaults.softWarnRatio,
  });
  const { scope: _scope, scopeId: _scopeId, ...rest } = normalized;
  return { ...rest, path };
}

function normalizeSubscriptionInput(input, defaults, { requireId = false } = {}) {
  const code = 'spending/invalid-subscription';
  if (!isPlainObject(input)) fail(code, 'subscription must be an object');
  rejectUnknownFields(input, SUBSCRIPTION_FIELDS, code, 'subscription');
  let id;
  if (input.id === undefined || input.id === null) {
    if (requireId) fail(code, 'subscription.id is required');
  } else {
    id = assertText(input.id, 'subscription.id', { max: 120, code });
  }
  if (input.scope === undefined) fail(code, 'subscription.scope is required');
  const scope = normalizeSpendingScope(input.scope, 'subscription.scope', code);
  const status = input.status === undefined ? 'active' : input.status;
  if (!SUBSCRIPTION_STATUS_SET.has(status)) {
    fail(code, `subscription.status must be one of ${SPENDING_SUBSCRIPTION_STATUSES.join(', ')}`);
  }
  let expiresAt = null;
  if (input.expiresAt !== undefined && input.expiresAt !== null) {
    expiresAt = assertTimestamp(input.expiresAt, 'subscription.expiresAt', code);
  }
  let includedAllowanceMinor = null;
  if (input.includedAllowanceMinor !== undefined && input.includedAllowanceMinor !== null) {
    includedAllowanceMinor = assertInteger(input.includedAllowanceMinor, 'subscription.includedAllowanceMinor', { code });
  }
  const currency = input.currency === undefined
    ? defaults.currency
    : normalizeCurrencyCode(input.currency, code);
  if (currency !== defaults.currency) {
    fail('spending/currency-mismatch', `subscription currency ${currency} must equal the authority currency ${defaults.currency}; there is no implicit FX conversion`);
  }
  const label = optionalText(input.label, 'subscription.label', { max: 200, code });
  return { ...(id === undefined ? {} : { id }), scope, status, expiresAt, includedAllowanceMinor, currency, label };
}

function normalizeReceiptRef(value) {
  if (value === undefined || value === null) return null;
  const code = 'spending/invalid-receipt';
  if (!isPlainObject(value)) fail(code, 'receipt reference must be an object');
  rejectUnknownFields(value, RECEIPT_REF_FIELDS, code, 'receipt reference');
  const out = {};
  for (const key of RECEIPT_REF_FIELDS) {
    if (value[key] === undefined || value[key] === null) continue;
    out[key] = assertText(value[key], `receipt.${key}`, { max: key === 'note' ? 500 : 240, code });
  }
  return Object.keys(out).length === 0 ? null : out;
}

function emptyLabels() {
  return {
    measured: { count: 0, amountMinor: 0 },
    estimated: { count: 0, amountMinor: 0 },
    included: { count: 0, amountMinor: 0 },
    unpriced: { count: 0, amountMinor: null },
    unknown: { count: 0, amountMinor: null },
  };
}

function effectiveEquals(a, b) {
  for (const metric of METRIC_ORDER) {
    if (a.effective[metric] !== b.effective[metric]) return false;
  }
  return a.maxChargeMinor === b.maxChargeMinor;
}

/**
 * Derive every node's effective caps from its own requested values and its
 * nearest configured ancestor.  Pure function used at setBudget() time and
 * snapshot() time.  A child's direct request above the parent's effective
 * value is clamped (reported in clampedMetrics) and can never widen it.
 */
function computeEffective(budgets) {
  const ordered = [...budgets].sort((a, b) => {
    const depthDiff = pathDepth(a.path) - pathDepth(b.path);
    if (depthDiff !== 0) return depthDiff;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const out = new Map();
  for (const node of ordered) {
    let parent = null;
    for (const candidate of ordered) {
      if (candidate.id === node.id) continue;
      if (pathIsPrefix(candidate.path, node.path) && (parent === null || pathDepth(candidate.path) > pathDepth(parent.path))) {
        parent = candidate;
      }
    }
    const parentEff = parent ? out.get(parent.id) : null;
    const effective = {};
    const clamped = [];
    for (const group of METRIC_DEFINITIONS) {
      let anyBase = false;
      for (const metric of group.metrics) {
        const direct = node[metric];
        const inherited = parentEff ? parentEff.effective[metric] : undefined;
        if (direct !== undefined && inherited !== undefined && direct > inherited) clamped.push(metric);
        let base;
        if (direct === undefined) base = inherited;
        else if (inherited === undefined) base = direct;
        else base = Math.min(direct, inherited);
        if (base === undefined) continue;
        anyBase = true;
        const headroom = node[group.headroom] ?? 0;
        if (headroom > base) {
          fail(
            'spending/invalid-budget',
            `${group.headroom} ${headroom} exceeds the effective ${group.dimension} cap ${base} for budget "${node.id}"`,
          );
        }
        effective[metric] = base - headroom;
      }
      if (!anyBase) {
        const headroom = node[group.headroom] ?? 0;
        if (headroom > 0) {
          fail('spending/invalid-budget', `${group.headroom} requires an effective ${group.dimension} cap for budget "${node.id}"`);
        }
      }
    }
    let maxChargeMinor;
    const parentMaxCharge = parentEff ? parentEff.maxChargeMinor : undefined;
    if (node.maxChargeMinor !== undefined || parentMaxCharge !== undefined) {
      if (node.maxChargeMinor === undefined) maxChargeMinor = parentMaxCharge;
      else if (parentMaxCharge === undefined) maxChargeMinor = node.maxChargeMinor;
      else maxChargeMinor = Math.min(node.maxChargeMinor, parentMaxCharge);
    }
    const clampedMetrics = METRIC_ORDER.filter((metric) => clamped.includes(metric));
    out.set(node.id, {
      effective,
      maxChargeMinor,
      parentId: parent ? parent.id : null,
      clampedMetrics,
    });
  }
  return out;
}

function budgetLedgerLimitInput(node, eff) {
  const depth = pathDepth(node.path);
  const scope = SPENDING_SCOPE_TYPES[depth - 1];
  const scopeId = node.path[SCOPE_KEYS[depth - 1]];
  const input = {
    ...(node.ledgerLimitId ? { id: node.ledgerLimitId } : {}),
    scope,
    scopeId,
    currency: node.currency,
    resetTimezone: node.resetTimezone,
    softWarnRatio: node.softWarnRatio,
    label: node.label ?? node.id,
    ...eff.effective,
  };
  if (eff.maxChargeMinor !== undefined) input.maxChargeMinor = eff.maxChargeMinor;
  return input;
}

export function formatSpendingAmount(minor, currency, options = {}) {
  const code = normalizeCurrencyCode(currency, 'spending/invalid-argument');
  const digits = currencyMinorDigits(code);
  const major = minorToMajor(minor, code);
  const locale = typeof options.locale === 'string' && options.locale.length > 0 ? options.locale : 'en-US';
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: code,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Number(major));
}

export function formatSpendingUsageAmount(kind, amountMinor, currency, options = {}) {
  if (kind === 'unknown') return 'Unknown';
  if (kind === 'unpriced') return 'Unpriced';
  if (kind !== 'measured' && kind !== 'estimated' && kind !== 'included') {
    fail('spending/invalid-argument', `kind must be one of ${SPENDING_USAGE_KINDS.join(', ')}`);
  }
  if (amountMinor === null || amountMinor === undefined) return 'Unknown';
  return formatSpendingAmount(amountMinor, currency, options);
}

// ---------------------------------------------------------------------------
// SpendingAuthority
// ---------------------------------------------------------------------------

export class SpendingAuthority {
  #state;
  #ledger;
  #clock;
  #idFactory;

  constructor(options = {}) {
    if (!isPlainObject(options)) fail('spending/invalid-argument', 'options must be an object');
    rejectUnknownFields(
      options,
      new Set(['clock', 'idFactory', 'state', 'currency', 'timezone', 'reservationTtlMs', 'softWarnRatio']),
      'spending/invalid-argument',
      'options',
    );
    if (typeof options.clock !== 'function') {
      fail('spending/invalid-argument', 'clock must be an injected function returning epoch milliseconds');
    }
    if (options.idFactory !== undefined && typeof options.idFactory !== 'function') {
      fail('spending/invalid-argument', 'idFactory must be a function when supplied');
    }
    this.#clock = options.clock;
    this.#idFactory = options.idFactory ?? null;

    if (options.state !== undefined) {
      for (const key of Object.keys(options)) {
        if (key !== 'state' && key !== 'clock' && key !== 'idFactory') {
          fail('spending/invalid-argument', `cannot combine restored state with option "${key}"`);
        }
      }
      this.#restoreIntoState(options.state);
      return;
    }

    const currency = options.currency === undefined
      ? SPENDING_DEFAULT_POLICY.currency
      : normalizeCurrencyCode(options.currency);
    const timezone = options.timezone === undefined
      ? SPENDING_DEFAULT_POLICY.timezone
      : normalizeTimezone(options.timezone);
    const reservationTtlMs = options.reservationTtlMs === undefined
      ? SPENDING_DEFAULT_POLICY.reservationTtlMs
      : assertInteger(options.reservationTtlMs, 'reservationTtlMs', { min: 1, max: BUDGET_MAX_RESERVATION_TTL_MS });
    const softWarnRatio = options.softWarnRatio === undefined
      ? SPENDING_DEFAULT_POLICY.softWarnRatio
      : normalizeSoftWarnRatio(options.softWarnRatio);

    this.#state = {
      schema: SPENDING_AUTHORITY_SCHEMA,
      revision: 0,
      currency,
      timezone,
      reservationTtlMs,
      softWarnRatio,
      counters: { budget: 1, subscription: 1, receipt: 1 },
      budgets: [],
      subscriptions: [],
      calls: [],
      receipts: [],
    };
    this.#ledger = new BudgetLedger({ clock: this.#clock, currency, timezone, reservationTtlMs, softWarnRatio });
  }

  static restore(serialized, options = {}) {
    if (!isPlainObject(options)) fail('spending/invalid-argument', 'restore options must be an object');
    rejectUnknownFields(options, new Set(['clock', 'idFactory']), 'spending/invalid-argument', 'restore options');
    return new SpendingAuthority({ state: serialized, ...options });
  }

  get revision() { return this.#state.revision; }
  get currency() { return this.#state.currency; }
  get timezone() { return this.#state.timezone; }
  get reservationTtlMs() { return this.#state.reservationTtlMs; }
  get softWarnRatio() { return this.#state.softWarnRatio; }
  get stateSchema() { return this.#state.schema; }

  #now(at) {
    const value = at === undefined ? this.#clock() : at;
    if (!Number.isSafeInteger(value) || value < 0 || value > MAX_TIMESTAMP) {
      fail('spending/invalid-argument', 'clock must return a non-negative integer epoch-millisecond value');
    }
    return value;
  }

  #idExists(kind, id) {
    if (kind === 'budget') return this.#state.budgets.some((node) => node.id === id);
    if (kind === 'subscription') return this.#state.subscriptions.some((sub) => sub.id === id);
    if (kind === 'receipt') return this.#state.receipts.some((receipt) => receipt.id === id);
    fail('spending/invalid-state', `unknown id kind ${kind}`);
  }

  #nextId(kind) {
    const prefixes = { budget: 'bsa-b', subscription: 'bsa-sub', receipt: 'bsa-rc' };
    const prefix = prefixes[kind];
    if (prefix === undefined) fail('spending/invalid-state', `unknown id kind ${kind}`);
    for (let tries = 0; tries < 10000; tries += 1) {
      const sequence = this.#state.counters[kind];
      if (!Number.isSafeInteger(sequence) || sequence < 1) fail('spending/invalid-state', `invalid counter for ${kind}`);
      this.#state.counters[kind] = sequence + 1;
      let generated;
      if (this.#idFactory) {
        generated = this.#idFactory(kind, sequence);
        if (typeof generated !== 'string') {
          fail('spending/invalid-id-factory', `idFactory(${kind}, ${sequence}) must return a non-empty string`);
        }
        generated = generated.trim();
        if (generated.length === 0 || generated.length > 120 || /[\u0000-\u001f\u007f]/.test(generated)) {
          fail('spending/invalid-id-factory', `idFactory(${kind}, ${sequence}) returned an invalid id`);
        }
      } else {
        generated = `${prefix}-${String(sequence).padStart(6, '0')}`;
      }
      if (!this.#idExists(kind, generated)) return generated;
    }
    fail('spending/invalid-id-factory', `idFactory could not produce a unique ${kind} id`);
  }

  // ---- budget configuration -------------------------------------------------

  /**
   * Insert or update a budget node.  `path` is a strict hierarchy prefix
   * (accountId first, no gaps).  Matching an existing path updates that node;
   * otherwise a new deterministic id is assigned unless `id` is given.
   */
  setBudget(input) {
    const normalized = normalizeBudgetInput(input, {
      currency: this.#state.currency,
      timezone: this.#state.timezone,
      softWarnRatio: this.#state.softWarnRatio,
    });
    const explicitId = normalized.id;
    const byId = explicitId ? this.#state.budgets.find((node) => node.id === explicitId) : null;
    if (byId && !samePath(byId.path, normalized.path)) {
      fail('spending/budget-path-mismatch', `budget "${explicitId}" cannot change its hierarchy path`);
    }
    let existing = byId;
    if (!existing) {
      const byPath = this.#state.budgets.find((node) => samePath(node.path, normalized.path)) ?? null;
      if (byPath) {
        if (explicitId && explicitId !== byPath.id) {
          fail('spending/budget-id-mismatch', `budget path already exists as "${byPath.id}", not "${explicitId}"`);
        }
        existing = byPath;
      }
    }

    // Validate path ownership against every other budget before computing.
    const candidateForCompatibility = {
      id: existing ? existing.id : (explicitId ?? '__new_budget__'),
      path: normalized.path,
    };
    for (const other of this.#state.budgets) {
      if (existing && other.id === existing.id) continue;
      assertBudgetPathsCompatible([other, candidateForCompatibility]);
    }

    const previousEffective = computeEffective(this.#state.budgets);
    const candidateNode = {
      ...normalized,
      id: existing ? existing.id : (explicitId ?? '__new_budget__'),
      path: normalized.path,
      ledgerLimitId: existing ? existing.ledgerLimitId : null,
    };
    const candidateBudgets = existing
      ? this.#state.budgets.map((node) => (node.id === existing.id ? candidateNode : node))
      : [...this.#state.budgets, candidateNode];
    computeEffective(candidateBudgets);

    let finalId = existing ? existing.id : explicitId;
    if (finalId === undefined) finalId = this.#nextId('budget');
    const finalNode = { ...candidateNode, id: finalId };
    const newBudgets = existing
      ? this.#state.budgets.map((node) => (node.id === existing.id ? finalNode : node))
      : [...this.#state.budgets, finalNode];
    const newEffective = computeEffective(newBudgets);

    // Sync derived effective limits into BudgetLedger.  All validation has
    // already succeeded, so the following setLimit calls cannot invalidate a
    // partially-updated hierarchy.
    const ordered = [...newBudgets].sort((a, b) => {
      const depthDiff = pathDepth(a.path) - pathDepth(b.path);
      if (depthDiff !== 0) return depthDiff;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    for (const node of ordered) {
      const target = newEffective.get(node.id);
      const prior = previousEffective.get(node.id);
      if (!node.ledgerLimitId) {
        const created = this.#ledger.setLimit(budgetLedgerLimitInput(node, target));
        node.ledgerLimitId = created.id;
      } else if (!prior || !effectiveEquals(prior, target)) {
        this.#ledger.setLimit(budgetLedgerLimitInput(node, target));
      }
    }

    this.#state.budgets = newBudgets;
    this.#state.revision += 1;
    return this.#budgetView(finalNode, newEffective.get(finalId));
  }

  listBudgets() {
    const effective = computeEffective(this.#state.budgets);
    return [...this.#state.budgets]
      .sort((a, b) => {
        const depthDiff = pathDepth(a.path) - pathDepth(b.path);
        if (depthDiff !== 0) return depthDiff;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      })
      .map((node) => this.#budgetView(node, effective.get(node.id)));
  }

  #budgetView(node, eff) {
    const requested = {};
    for (const key of ['currency', 'resetTimezone', 'softWarnRatio', 'label', 'maxChargeMinor', ...METRIC_ORDER, ...HEADROOM_KEYS]) {
      if (node[key] !== undefined) requested[key] = node[key];
    }
    return {
      id: node.id,
      path: clone(node.path),
      depth: pathDepth(node.path),
      parentId: eff.parentId,
      ledgerLimitId: node.ledgerLimitId,
      currency: node.currency,
      resetTimezone: node.resetTimezone,
      softWarnRatio: node.softWarnRatio,
      label: node.label ?? null,
      requested,
      effective: clone(eff.effective),
      effectiveMaxChargeMinor: eff.maxChargeMinor === undefined ? null : eff.maxChargeMinor,
      requestedMaxChargeMinor: node.maxChargeMinor ?? null,
      clampedMetrics: [...eff.clampedMetrics],
      clamped: eff.clampedMetrics.length > 0,
    };
  }

  // ---- subscriptions --------------------------------------------------------

  setSubscription(input) {
    if (!isPlainObject(input)) fail('spending/invalid-subscription', 'subscription must be an object');
    const normalized = normalizeSubscriptionInput(
      input,
      { currency: this.#state.currency, timezone: this.#state.timezone },
    );
    const existing = normalized.id ? this.#state.subscriptions.find((sub) => sub.id === normalized.id) : null;
    if (existing && !samePath(existing.scope, normalized.scope)) {
      fail('spending/subscription-scope-mismatch', `subscription "${existing.id}" cannot change its scope`);
    }
    const id = existing ? existing.id : (normalized.id ?? this.#nextId('subscription'));
    const record = {
      id,
      scope: normalized.scope,
      status: normalized.status,
      expiresAt: normalized.expiresAt,
      includedAllowanceMinor: normalized.includedAllowanceMinor,
      currency: normalized.currency,
      label: normalized.label,
    };
    if (existing) {
      const index = this.#state.subscriptions.findIndex((sub) => sub.id === id);
      this.#state.subscriptions[index] = record;
    } else {
      this.#state.subscriptions.push(record);
    }
    this.#state.revision += 1;
    return this.#subscriptionView(record, this.#now(), new Map(this.#ledger.listReservations().map((r) => [r.id, r])));
  }

  listSubscriptions({ at } = {}) {
    const now = this.#now(at);
    const reservations = new Map(this.#ledger.listReservations().map((r) => [r.id, r]));
    return this.#state.subscriptions.map((sub) => this.#subscriptionView(sub, now, reservations));
  }

  #subscriptionAccounting(subscriptionId, reservationById) {
    let usedMinor = 0;
    let outstandingMinor = 0;
    for (const call of this.#state.calls) {
      if (call.subscriptionId !== subscriptionId || call.billing !== 'subscription') continue;
      const reservation = reservationById.get(call.reservationId);
      if (!reservation) continue;
      if (reservation.status === 'reserved') {
        outstandingMinor += call.subscriptionHoldMinor;
      } else if (reservation.status === 'settled') {
        usedMinor += call.consumedIncludedMinor;
      } else if (reservation.status === 'quarantined') {
        // Interrupted included usage is conservatively counted as consumed.
        usedMinor += call.consumedIncludedMinor > 0 ? call.consumedIncludedMinor : call.subscriptionHoldMinor;
      }
    }
    return { usedMinor, outstandingMinor, committedMinor: usedMinor + outstandingMinor };
  }

  #subscriptionEffectiveStatus(subscription, now, accounting) {
    if (subscription.status !== 'active') return subscription.status;
    if (subscription.expiresAt !== null && now >= subscription.expiresAt) return 'expired';
    if (subscription.includedAllowanceMinor !== null && accounting.committedMinor >= subscription.includedAllowanceMinor) {
      return 'exceeded';
    }
    return 'active';
  }

  #subscriptionView(subscription, now, reservationById) {
    const accounting = this.#subscriptionAccounting(subscription.id, reservationById);
    const status = this.#subscriptionEffectiveStatus(subscription, now, accounting);
    const remainingMinor = subscription.includedAllowanceMinor === null
      ? null
      : subscription.includedAllowanceMinor - accounting.committedMinor;
    return {
      id: subscription.id,
      scope: clone(subscription.scope),
      status,
      declaredStatus: subscription.status,
      expiresAt: subscription.expiresAt,
      expiresAtIso: subscription.expiresAt === null ? null : iso(subscription.expiresAt),
      includedAllowanceMinor: subscription.includedAllowanceMinor,
      currency: subscription.currency,
      label: subscription.label ?? null,
      usedMinor: accounting.usedMinor,
      outstandingMinor: accounting.outstandingMinor,
      committedMinor: accounting.committedMinor,
      remainingMinor,
      exhausted: remainingMinor !== null && remainingMinor <= 0,
    };
  }

  #resolveSubscription(subscriptionId, scope, now) {
    const subscription = this.#state.subscriptions.find((sub) => sub.id === subscriptionId) ?? null;
    if (!subscription) {
      return { subscription: null, status: 'unknown', accounting: { usedMinor: 0, outstandingMinor: 0, committedMinor: 0 } };
    }
    const reservationById = new Map(this.#ledger.listReservations().map((r) => [r.id, r]));
    const accounting = this.#subscriptionAccounting(subscription.id, reservationById);
    if (!scopeCovers(subscription.scope, scope)) {
      return { subscription, status: 'scope_mismatch', accounting };
    }
    return {
      subscription,
      status: this.#subscriptionEffectiveStatus(subscription, now, accounting),
      accounting,
    };
  }

  // ---- delegated policy configuration ---------------------------------------

  setUnattendedProfile(id, options = {}) {
    return this.#ledger.setUnattendedProfile(id, options);
  }

  listUnattendedProfiles() {
    return this.#ledger.listUnattendedProfiles();
  }

  grantBillingPermission(input) {
    if (!isPlainObject(input)) fail('spending/invalid-permission', 'billing permission must be an object');
    const normalizedScope = normalizeSpendingScope(input.scope, 'permission.scope', 'spending/invalid-permission');
    return this.#ledger.grantBillingPermission({ ...input, scope: normalizedScope });
  }

  revokeBillingPermission(id, options = {}) {
    return this.#ledger.revokeBillingPermission(id, options);
  }

  listBillingPermissions() {
    return this.#ledger.listBillingPermissions();
  }

  // ---- request normalization / idempotency ---------------------------------

  #normalizeCallContext(raw) {
    const code = 'spending/invalid-request';
    if (!isPlainObject(raw)) fail(code, 'call must be an object carrying operationId, attempt and optional idempotency/channel context');
    rejectUnknownFields(raw, CALL_CONTEXT_FIELDS, code, 'call');
    const operationId = assertText(raw.operationId, 'call.operationId', { max: 200, code });
    const attempt = raw.attempt === undefined ? 1 : assertInteger(raw.attempt, 'call.attempt', { min: 1, max: 1_000_000, code });
    const idempotencyKey = raw.idempotencyKey === undefined || raw.idempotencyKey === null
      ? `${operationId}#attempt:${attempt}`
      : assertText(raw.idempotencyKey, 'call.idempotencyKey', { max: 200, code });
    const channel = raw.channel === undefined ? 'other' : raw.channel;
    if (!CHANNEL_SET.has(channel)) fail(code, `call.channel must be one of ${SPENDING_CALL_CHANNELS.join(', ')}`);
    return { operationId, idempotencyKey, attempt, channel };
  }

  #normalizeRequest(input) {
    const code = 'spending/invalid-request';
    if (!isPlainObject(input)) fail(code, 'reserve request must be an object');
    rejectUnknownFields(input, REQUEST_FIELDS, code, 'reserve request');
    if (Object.prototype.hasOwnProperty.call(input, 'allowPaidFallback')) {
      fail(code, 'allowPaidFallback is not supported; paid fallback is disabled and must be requested through call.fallback.allowPaid plus paid permission');
    }
    if (input.scope === undefined) fail(code, 'request.scope is required');
    const scope = normalizeSpendingScope(input.scope, 'request.scope', code);
    const call = this.#normalizeCallContext(input.call);
    const category = input.category === undefined ? 'other' : input.category;
    if (!CATEGORY_SET.has(category)) fail(code, `category must be one of ${SPENDING_CATEGORIES.join(', ')}`);
    const currency = input.currency === undefined
      ? this.#state.currency
      : normalizeCurrencyCode(input.currency, code);
    let pricing = input.pricing === undefined ? 'unpriced' : input.pricing;
    if (pricing === 'unknown') pricing = 'unpriced';
    if (!PRICING_SET.has(pricing)) fail(code, `pricing must be one of ${SPENDING_PRICING_MODES.join(', ')}`);
    const estimatedMaxMinor = input.estimatedMaxMinor === undefined || input.estimatedMaxMinor === null
      ? null : assertInteger(input.estimatedMaxMinor, 'request.estimatedMaxMinor', { code });
    const ceilingMinor = input.ceilingMinor === undefined || input.ceilingMinor === null
      ? null : assertInteger(input.ceilingMinor, 'request.ceilingMinor', { code });
    if (pricing === 'fixed' && ceilingMinor !== null) {
      fail(code, 'fixed pricing uses estimatedMaxMinor; ceilingMinor applies to variable/unpriced pricing');
    }
    if (pricing === 'variable' || pricing === 'unpriced') {
      if (estimatedMaxMinor !== null && ceilingMinor !== null && estimatedMaxMinor > ceilingMinor) {
        fail(code, 'estimatedMaxMinor cannot exceed ceilingMinor');
      }
    }
    const estimatedMaxTokens = input.estimatedMaxTokens === undefined
      ? 0 : assertInteger(input.estimatedMaxTokens, 'request.estimatedMaxTokens', { code });
    const estimatedMaxTimeMs = input.estimatedMaxTimeMs === undefined
      ? 0 : assertInteger(input.estimatedMaxTimeMs, 'request.estimatedMaxTimeMs', { code });
    const unattended = input.unattended === undefined ? false : assertBoolean(input.unattended, 'request.unattended', code);
    const profileIdInput = optionalText(input.profileId, 'request.profileId', { max: 120, code });
    const profileId = unattended ? (profileIdInput ?? BUDGET_DEFAULT_UNATTENDED_PROFILE_ID) : profileIdInput;
    const usesPaidApi = input.usesPaidApi === undefined ? false : assertBoolean(input.usesPaidApi, 'request.usesPaidApi', code);
    const billingPermissionId = optionalText(input.billingPermissionId, 'request.billingPermissionId', { max: 120, code });
    const subscriptionId = optionalText(input.subscriptionId, 'request.subscriptionId', { max: 120, code });
    let fallback = null;
    if (input.fallback !== undefined && input.fallback !== null) {
      if (!isPlainObject(input.fallback)) fail(code, 'request.fallback must be an object');
      rejectUnknownFields(input.fallback, FALLBACK_FIELDS, code, 'request.fallback');
      fallback = {
        allowPaid: input.fallback.allowPaid === undefined ? false : assertBoolean(input.fallback.allowPaid, 'request.fallback.allowPaid', code),
      };
    }
    const ttlMs = input.ttlMs === undefined
      ? this.#state.reservationTtlMs
      : assertInteger(input.ttlMs, 'request.ttlMs', { min: 1, max: BUDGET_MAX_RESERVATION_TTL_MS, code });
    const note = optionalText(input.note, 'request.note', { max: 500, code });
    return {
      scope,
      call,
      category,
      currency,
      pricing,
      estimatedMaxMinor,
      ceilingMinor,
      estimatedMaxTokens,
      estimatedMaxTimeMs,
      unattended,
      profileId,
      usesPaidApi,
      billingPermissionId,
      subscriptionId,
      fallback,
      ttlMs,
      note,
    };
  }

  #requestFingerprint(request) {
    return budgetStableStringify(request);
  }

  #findCall(request) {
    const opMatch = this.#state.calls.find((call) => (
      call.operationId === request.call.operationId && call.attempt === request.call.attempt
    ));
    const idemMatch = this.#state.calls.find((call) => (
      call.idempotencyKey === request.call.idempotencyKey && call.attempt === request.call.attempt
    ));
    if (!opMatch && !idemMatch) return { existing: null, conflict: false };
    if (opMatch && idemMatch && opMatch.reservationId !== idemMatch.reservationId) {
      return { existing: opMatch, conflict: true };
    }
    return { existing: opMatch ?? idemMatch, conflict: false };
  }

  #makeDenial(request, code, reason, extra = {}, now = this.#now()) {
    return {
      schema: SPENDING_DECISION_SCHEMA,
      at: now,
      atIso: iso(now),
      allowed: false,
      code,
      reason,
      duplicate: false,
      preflight: false,
      shouldDispatch: false,
      operationId: request ? request.call.operationId : null,
      idempotencyKey: request ? request.call.idempotencyKey : null,
      attempt: request ? request.call.attempt : null,
      channel: request ? request.call.channel : null,
      category: request ? request.category : null,
      scope: request ? clone(request.scope) : null,
      currency: request ? request.currency : this.#state.currency,
      pricing: request ? request.pricing : null,
      billing: null,
      fallbackUsed: false,
      checks: [],
      warnings: [],
      request: request ? clone(request) : null,
      ...extra,
    };
  }

  #replayDecision(existing, request, now = this.#now()) {
    const reservation = this.#ledger.listReservations().find((entry) => entry.id === existing.reservationId) ?? null;
    const receipt = existing.receiptId
      ? (this.#state.receipts.find((entry) => entry.id === existing.receiptId) ?? null)
      : null;
    const same = existing.requestFingerprint === this.#requestFingerprint(request);
    if (!same) {
      return {
        ...this.#makeDenial(request, SPENDING_DENIAL_CODES.idempotencyConflict,
          'the same operationId/attempt or idempotencyKey/attempt was already used for a different spending request',
          { conflictWithReservationId: existing.reservationId, existingFingerprint: existing.requestFingerprint }, now),
      };
    }
    return {
      schema: SPENDING_DECISION_SCHEMA,
      at: now,
      atIso: iso(now),
      allowed: true,
      code: 'reserved',
      reason: 'idempotent replay: the original reservation is returned; do not dispatch this attempt again',
      duplicate: true,
      idempotentReplay: true,
      preflight: false,
      shouldDispatch: false,
      operationId: existing.operationId,
      idempotencyKey: existing.idempotencyKey,
      attempt: existing.attempt,
      channel: existing.channel,
      category: existing.category,
      scope: clone(existing.scope),
      currency: existing.currency,
      pricing: existing.requestedPricing,
      billing: existing.billing,
      fallbackUsed: existing.fallbackUsed,
      subscriptionId: existing.subscriptionId,
      reservationId: existing.reservationId,
      reservation: reservation ? clone(reservation) : null,
      warnings: clone(existing.reserveWarnings ?? []),
      receipt: receipt ? clone(receipt) : null,
      request: clone(request),
    };
  }

  #priceIssue(request, { subscriptionAllowance = false } = {}) {
    if (request.pricing === 'fixed') {
      if (request.estimatedMaxMinor === null) {
        return {
          code: SPENDING_DENIAL_CODES.specificCeilingRequired,
          reason: subscriptionAllowance
            ? 'a subscription with a finite included allowance requires an explicit bounded value (estimatedMaxMinor for fixed pricing)'
            : 'fixed pricing requires estimatedMaxMinor, the bounded maximum to reserve',
        };
      }
      return null;
    }
    if (request.ceilingMinor === null) {
      if (request.pricing === 'unpriced') {
        return {
          code: subscriptionAllowance ? SPENDING_DENIAL_CODES.specificCeilingRequired : SPENDING_DENIAL_CODES.unpricedChargeBlocked,
          reason: subscriptionAllowance
            ? 'a subscription with a finite included allowance requires an explicit ceilingMinor to bound the included value'
            : 'unpriced paid usage is blocked without an explicit bounded ceilingMinor; unknown cost is never treated as zero',
        };
      }
      return {
        code: SPENDING_DENIAL_CODES.specificCeilingRequired,
        reason: 'variable pricing requires an explicit ceilingMinor; an unbounded maximum cannot be reserved',
      };
    }
    return null;
  }

  #requestBoundMinor(request) {
    if (request.pricing === 'fixed') return request.estimatedMaxMinor;
    return request.ceilingMinor;
  }

  #reservationFields(request) {
    const ledgerRequest = {
      scope: request.scope,
      category: request.category,
      currency: request.currency,
      pricing: request.pricing === 'unpriced' ? 'unknown' : request.pricing,
      estimatedMaxTokens: request.estimatedMaxTokens,
      estimatedMaxTimeMs: request.estimatedMaxTimeMs,
      unattended: request.unattended,
      profileId: request.profileId,
      usesPaidApi: request.usesPaidApi,
      billingPermissionId: request.billingPermissionId,
      ttlMs: request.ttlMs,
      note: request.note,
    };
    if (request.pricing === 'fixed') {
      ledgerRequest.estimatedMaxMinor = request.estimatedMaxMinor;
    } else {
      ledgerRequest.ceilingMinor = request.ceilingMinor;
      if (request.pricing === 'variable' && request.estimatedMaxMinor !== null) {
        ledgerRequest.estimatedMaxMinor = request.estimatedMaxMinor;
      }
    }
    return ledgerRequest;
  }

  #decorateLedgerDecision(decision, request, metadata = {}) {
    const {
      billing = null,
      fallbackUsed = false,
      subscriptionId = null,
      subscriptionStatus = null,
      duplicate = false,
      preflight = false,
    } = metadata;
    const out = {
      ...decision,
      schema: SPENDING_DECISION_SCHEMA,
      duplicate,
      preflight,
      shouldDispatch: preflight ? false : (decision.allowed === true && duplicate === false),
      operationId: request.call.operationId,
      idempotencyKey: request.call.idempotencyKey,
      attempt: request.call.attempt,
      channel: request.call.channel,
      category: request.category,
      scope: clone(request.scope),
      currency: request.currency,
      pricing: request.pricing,
      ledgerPricing: decision.request ? decision.request.pricing : null,
      request: clone(request),
      billing: decision.allowed ? billing : null,
      attemptedBilling: billing,
      fallbackUsed,
      subscriptionId: subscriptionId ?? null,
      subscriptionStatus: subscriptionStatus ?? null,
    };
    if (decision.allowed && decision.reservation) {
      const reservedMinor = decision.reservation.reserved.amountMinor;
      out.reservedAmountMinor = reservedMinor;
      out.amountDisplay = formatSpendingAmount(reservedMinor, request.currency);
      if (subscriptionStatus === 'active' && billing === 'subscription') {
        const bound = this.#requestBoundMinor(request);
        out.subscriptionHoldMinor = bound === null ? 0 : bound;
      }
    }
    return out;
  }

  #appendCall(request, reservation, metadata) {
    const call = {
      reservationId: reservation.id,
      operationId: request.call.operationId,
      idempotencyKey: request.call.idempotencyKey,
      attempt: request.call.attempt,
      channel: request.call.channel,
      category: request.category,
      scope: clone(request.scope),
      currency: request.currency,
      billing: metadata.billing,
      fallbackUsed: metadata.fallbackUsed,
      subscriptionId: metadata.subscriptionId,
      subscriptionStatusAtReserve: metadata.subscriptionStatus,
      subscriptionHoldMinor: metadata.subscriptionHoldMinor,
      consumedIncludedMinor: 0,
      requestedPricing: request.pricing,
      requestedBoundMinor: this.#requestBoundMinor(request),
      requestFingerprint: this.#requestFingerprint(request),
      reserveWarnings: clone(metadata.warnings ?? []),
      receiptId: null,
      usageId: null,
      usageLabel: null,
      settlementFingerprint: null,
      resolutionReceiptId: null,
    };
    this.#state.calls.push(call);
    return call;
  }

  #unresolvedUnknownIds(scope) {
    const usage = this.#ledger.usageEntries();
    const resolved = new Set();
    for (const entry of usage) {
      if (entry.resolvesUsageId) resolved.add(entry.resolvesUsageId);
    }
    const ids = [];
    for (const entry of usage) {
      if (entry.kind !== 'unknown' || resolved.has(entry.id)) continue;
      if (scopeOverlaps(entry.scope, scope)) ids.push(entry.id);
    }
    return ids;
  }

  #evaluateAndReserve(request, now, { preflight }) {
    const match = this.#findCall(request);
    if (match.existing) {
      if (match.conflict) {
        return this.#makeDenial(request, SPENDING_DENIAL_CODES.idempotencyConflict,
          'operationId and idempotencyKey match different existing attempts', {}, now);
      }
      const replay = this.#replayDecision(match.existing, request, now);
      if (preflight) replay.preflight = true;
      return replay;
    }

    assertScopeCompatibleWithBudgets(request.scope, this.#state.budgets);

    // Subscription intent is evaluated first.  An unavailable subscription
    // never silently switches to paid: fallback.allowPaid AND usesPaidApi
    // must be explicit, then paid permission + ceiling + limits still apply.
    if (request.subscriptionId !== null) {
      const resolved = this.#resolveSubscription(request.subscriptionId, request.scope, now);
      const subscriptionStatus = resolved.status;
      if (subscriptionStatus === 'active') {
        const unknownIds = this.#unresolvedUnknownIds(request.scope);
        if (unknownIds.length > 0) {
          return this.#makeDenial(request, SPENDING_DENIAL_CODES.unresolvedUnknownCost,
            'unknown cost is never zero; resolve outstanding unknown usage before further subscription usage in this scope',
            { unknownUsageIds: unknownIds, subscriptionId: request.subscriptionId, subscriptionStatus }, now);
        }
        const allowance = resolved.subscription.includedAllowanceMinor;
        const bound = this.#requestBoundMinor(request);
        if (allowance !== null) {
          if (bound === null) {
            const issue = this.#priceIssue(request, { subscriptionAllowance: true });
            return this.#makeDenial(request, issue.code, issue.reason,
              { subscriptionId: request.subscriptionId, subscriptionStatus, requiresCeiling: true }, now);
          }
          if (resolved.accounting.committedMinor + bound > allowance) {
            const exceededStatus = 'exceeded';
            if (!(request.fallback && request.fallback.allowPaid)) {
              return this.#makeDenial(request, SPENDING_DENIAL_CODES.subscriptionExceeded,
                `subscription "${request.subscriptionId}" included allowance would be exceeded (${resolved.accounting.committedMinor} + ${bound} > ${allowance}); no paid fallback was authorised`,
                {
                  subscriptionId: request.subscriptionId,
                  subscriptionStatus: exceededStatus,
                  includedAllowanceMinor: allowance,
                  subscriptionCommittedMinor: resolved.accounting.committedMinor,
                  requestedBoundMinor: bound,
                  fallbackUsed: false,
                  requiresExplicitPaidFallback: true,
                }, now);
            }
            if (request.usesPaidApi !== true) {
              return this.#makeDenial(request, SPENDING_DENIAL_CODES.paidApiPermissionRequired,
                'a paid fallback from an exceeded subscription requires explicit usesPaidApi: true and an explicit billing permission; no charge is created implicitly',
                {
                  subscriptionId: request.subscriptionId,
                  subscriptionStatus: exceededStatus,
                  fallbackUsed: false,
                  requiresExplicitPaidConsent: true,
                }, now);
            }
            return this.#reservePaid(request, now, {
              preflight,
              fallbackUsed: true,
              originalSubscriptionStatus: exceededStatus,
            });
          }
        }
        const includedRequest = {
          scope: request.scope,
          category: request.category,
          currency: request.currency,
          pricing: 'fixed',
          estimatedMaxMinor: 0,
          estimatedMaxTokens: request.estimatedMaxTokens,
          estimatedMaxTimeMs: request.estimatedMaxTimeMs,
          unattended: request.unattended,
          profileId: request.profileId,
          usesPaidApi: false,
          ttlMs: request.ttlMs,
          note: request.note,
        };
        const decision = preflight ? this.#ledger.check(includedRequest) : this.#ledger.reserve(includedRequest);
        if (!decision.allowed) {
          return this.#decorateLedgerDecision(decision, request, {
            billing: 'subscription',
            fallbackUsed: false,
            subscriptionId: request.subscriptionId,
            subscriptionStatus,
            preflight,
          });
        }
        const out = this.#decorateLedgerDecision(decision, request, {
          billing: 'subscription',
          fallbackUsed: false,
          subscriptionId: request.subscriptionId,
          subscriptionStatus,
          preflight,
        });
        if (preflight) return out;
        const reservation = decision.reservation ?? this.#ledger.listReservations().find((entry) => entry.id === decision.reservationId);
        this.#appendCall(request, reservation, {
          billing: 'subscription',
          fallbackUsed: false,
          subscriptionId: request.subscriptionId,
          subscriptionStatus,
          subscriptionHoldMinor: bound === null ? 0 : bound,
          warnings: decision.warnings,
        });
        this.#state.revision += 1;
        return out;
      }

      // Subscription is not active / we cannot prove it active.
      if (!(request.fallback && request.fallback.allowPaid)) {
        const codeByStatus = {
          expired: SPENDING_DENIAL_CODES.subscriptionExpired,
          exceeded: SPENDING_DENIAL_CODES.subscriptionExceeded,
          unknown: SPENDING_DENIAL_CODES.subscriptionUnknown,
          scope_mismatch: SPENDING_DENIAL_CODES.subscriptionScopeMismatch,
        };
        const code = codeByStatus[subscriptionStatus] ?? SPENDING_DENIAL_CODES.subscriptionUnknown;
        return this.#makeDenial(request, code,
          `subscription "${request.subscriptionId}" is ${subscriptionStatus.replace('_', ' ')}; no paid fallback was authorised`,
          {
            subscriptionId: request.subscriptionId,
            subscriptionStatus,
            fallbackUsed: false,
            requiresExplicitPaidFallback: true,
            subscriptionDeclaredStatus: resolved.subscription ? resolved.subscription.status : null,
          }, now);
      }
      if (request.usesPaidApi !== true) {
        return this.#makeDenial(request, SPENDING_DENIAL_CODES.paidApiPermissionRequired,
          'a paid fallback from an unavailable subscription requires explicit usesPaidApi: true and an explicit billing permission; no charge is created implicitly',
          {
            subscriptionId: request.subscriptionId,
            subscriptionStatus,
            fallbackUsed: false,
            requiresExplicitPaidConsent: true,
          }, now);
      }
      return this.#reservePaid(request, now, {
        preflight,
        fallbackUsed: true,
        originalSubscriptionStatus: subscriptionStatus,
      });
    }

    return this.#reservePaid(request, now, { preflight, fallbackUsed: false, originalSubscriptionStatus: null });
  }

  #reservePaid(request, now, { preflight, fallbackUsed, originalSubscriptionStatus }) {
    const issue = this.#priceIssue(request);
    if (issue) {
      return this.#makeDenial(request, issue.code, issue.reason, {
        requiresCeiling: true,
        fallbackUsed,
        ...(request.subscriptionId ? {
          subscriptionId: request.subscriptionId,
          subscriptionStatus: originalSubscriptionStatus,
        } : {}),
      }, now);
    }
    const ledgerRequest = this.#reservationFields(request);
    if (fallbackUsed) ledgerRequest.usesPaidApi = true;
    const decision = preflight ? this.#ledger.check(ledgerRequest) : this.#ledger.reserve(ledgerRequest);
    const metadata = {
      billing: 'paid',
      fallbackUsed,
      subscriptionId: request.subscriptionId,
      subscriptionStatus: originalSubscriptionStatus,
      preflight,
    };
    const out = this.#decorateLedgerDecision(decision, request, metadata);
    if (!decision.allowed) return out;
    if (preflight) return out;
    const reservation = decision.reservation ?? this.#ledger.listReservations().find((entry) => entry.id === decision.reservationId);
    this.#appendCall(request, reservation, {
      billing: 'paid',
      fallbackUsed,
      subscriptionId: request.subscriptionId,
      subscriptionStatus: originalSubscriptionStatus,
      subscriptionHoldMinor: 0,
      warnings: decision.warnings,
    });
    this.#state.revision += 1;
    return out;
  }

  /** Pure preflight: same policy path and idempotency view as reserve(), commits nothing. */
  check(requestInput) {
    const request = this.#normalizeRequest(requestInput);
    const now = this.#now();
    const decision = this.#evaluateAndReserve(request, now, { preflight: true });
    decision.preflight = true;
    decision.shouldDispatch = false;
    return decision;
  }

  /**
   * Atomically reserve the request's bounded maximum (money/tokens/time) for
   * one logical attempt.  Either the hold and call context are committed
   * before this synchronous call returns, or a denial leaves state unchanged.
   */
  reserve(requestInput) {
    const request = this.#normalizeRequest(requestInput);
    const now = this.#now();
    return this.#evaluateAndReserve(request, now, { preflight: false });
  }

  // ---- reconciliation / receipts -------------------------------------------

  #callByReservation(reservationId) {
    return this.#state.calls.find((call) => call.reservationId === reservationId) ?? null;
  }

  #callAndReservation(reservationId, { code = 'spending/invalid-reconciliation' } = {}) {
    const id = assertText(reservationId, 'reservationId', { max: 120, code });
    const call = this.#callByReservation(id);
    if (!call) fail(code, `reservation "${id}" has no spending-authority call context`);
    const reservation = this.#ledger.listReservations().find((entry) => entry.id === id) ?? null;
    if (!reservation) fail('budget/unknown-reservation', `reservation "${id}" does not exist`);
    return { id, call, reservation };
  }

  #normalizeActual(actual, kind) {
    if (!isPlainObject(actual)) fail('spending/invalid-reconciliation', 'actual must be an object');
    rejectUnknownFields(actual, ACTUAL_FIELDS, 'spending/invalid-reconciliation', 'actual');
    if (kind === 'measured' || kind === 'estimated') {
      if (actual.amountMinor === undefined || actual.amountMinor === null) {
        fail('spending/invalid-reconciliation', `${kind} reconciliation requires an integer amountMinor`);
      }
      assertInteger(actual.amountMinor, 'actual.amountMinor', { code: 'spending/invalid-reconciliation' });
    }
    if (kind === 'included') {
      if (actual.amountMinor !== undefined && actual.amountMinor !== null && actual.amountMinor !== 0) {
        fail('spending/invalid-reconciliation', 'included reconciliation must have amountMinor 0 (no additional paid charge)');
      }
    }
    if (kind === 'unpriced') {
      if (actual.amountMinor !== undefined && actual.amountMinor !== null) {
        fail('spending/invalid-reconciliation', 'unpriced reconciliation must not carry amountMinor; unpriced cost is never zero');
      }
    }
    const tokens = actual.tokens === undefined ? undefined : assertInteger(actual.tokens, 'actual.tokens', { code: 'spending/invalid-reconciliation' });
    const timeMs = actual.timeMs === undefined ? undefined : assertInteger(actual.timeMs, 'actual.timeMs', { code: 'spending/invalid-reconciliation' });
    let includedValueMinor;
    if (actual.includedValueMinor !== undefined) {
      if (kind !== 'included') fail('spending/invalid-reconciliation', 'includedValueMinor is only valid for included reconciliation');
      includedValueMinor = assertInteger(actual.includedValueMinor, 'actual.includedValueMinor', { code: 'spending/invalid-reconciliation' });
    }
    return { tokens, timeMs, includedValueMinor };
  }

  #normalizeReconcileOptions(options) {
    const code = 'spending/invalid-reconciliation';
    if (!isPlainObject(options)) fail(code, 'reconcile options must be an object');
    rejectUnknownFields(options, RECONCILE_OPTION_FIELDS, code, 'reconcile options');
    const allowOverrun = options.allowOverrun === undefined ? false : assertBoolean(options.allowOverrun, 'options.allowOverrun', code);
    const at = options.at === undefined ? undefined : assertTimestamp(options.at, 'options.at', code);
    const note = optionalText(options.note, 'options.note', { max: 500, code });
    const receipt = normalizeReceiptRef(options.receipt);
    return { allowOverrun, at, note, receipt };
  }

  #usageEntryById(usageId) {
    return this.#ledger.usageEntries().find((entry) => entry.id === usageId) ?? null;
  }

  #makeReceiptBase(call, now, extra) {
    return {
      schema: SPENDING_RECEIPT_SCHEMA,
      id: this.#nextId('receipt'),
      reservationId: call.reservationId,
      usageId: extra.usageId,
      operationId: call.operationId,
      idempotencyKey: call.idempotencyKey,
      attempt: call.attempt,
      channel: call.channel,
      category: call.category,
      scope: clone(call.scope),
      currency: call.currency,
      billing: call.billing,
      fallbackUsed: call.fallbackUsed,
      subscriptionId: call.subscriptionId,
      subscriptionStatusAtReserve: call.subscriptionStatusAtReserve,
      pricing: call.requestedPricing,
      kind: extra.kind,
      amountMinor: extra.amountMinor,
      amountDisplay: formatSpendingUsageAmount(extra.kind, extra.amountMinor, call.currency),
      tokens: extra.tokens,
      timeMs: extra.timeMs,
      complete: extra.kind !== 'unpriced' && extra.kind !== 'unknown',
      reserved: extra.reserved ?? null,
      released: extra.released ?? null,
      overrun: extra.overrun ?? null,
      overrunApproved: extra.overrunApproved === true,
      capBreached: extra.capBreached === true,
      stopDispatch: extra.stopDispatch === true,
      settlement: extra.settlement,
      external: extra.external ?? null,
      reason: extra.reason ?? null,
      warnings: clone(extra.warnings ?? []),
      settledAt: now,
      settledAtIso: iso(now),
      usageAt: extra.usageAt ?? now,
      usageAtIso: iso(extra.usageAt ?? now),
      resolvedUsageId: extra.resolvedUsageId ?? null,
      subscriptionExceeded: extra.subscriptionExceeded === true,
    };
  }

  #storeReceipt(call, now, extra) {
    const receipt = this.#makeReceiptBase(call, now, extra);
    this.#state.receipts.push(receipt);
    if (extra.settlement === 'unknown_resolution') {
      call.resolutionReceiptId = receipt.id;
    } else {
      call.receiptId = receipt.id;
    }
    return receipt;
  }

  #settlementFingerprint(kind, amounts, options) {
    return budgetStableStringify({
      kind,
      amountMinor: amounts.amountMinor,
      tokens: amounts.tokens,
      timeMs: amounts.timeMs,
      includedValueMinor: amounts.includedValueMinor ?? null,
      allowOverrun: options.allowOverrun,
      at: options.at ?? null,
      note: options.note,
      receipt: options.receipt,
    });
  }

  #duplicateSettlement(call, fingerprint) {
    if (!call.receiptId) return null;
    if (call.settlementFingerprint !== fingerprint) {
      fail('spending/already-reconciled', `reservation "${call.reservationId}" was already settled with a different result; receipt ${call.receiptId} is immutable`);
    }
    const receipt = this.#state.receipts.find((entry) => entry.id === call.receiptId);
    if (!receipt) fail('spending/invalid-state', `receipt ${call.receiptId} is missing`);
    return {
      schema: SPENDING_DECISION_SCHEMA,
      at: receipt.settledAt,
      atIso: receipt.settledAtIso,
      reconciled: true,
      duplicate: true,
      code: 'already_reconciled',
      reason: 'idempotent replay: this reservation was already settled with the identical result',
      reservationId: call.reservationId,
      usageId: call.usageId,
      kind: receipt.kind,
      amountDisplay: receipt.amountDisplay,
      receipt: clone(receipt),
      operationId: call.operationId,
      idempotencyKey: call.idempotencyKey,
      attempt: call.attempt,
      channel: call.channel,
      category: call.category,
      billing: call.billing,
      fallbackUsed: call.fallbackUsed,
      subscriptionId: call.subscriptionId,
    };
  }

  /**
   * Settle an outstanding hold with actual usage.
   *
   * actual.kind: measured | estimated | included | unpriced.
   *   - measured/estimated require integer amountMinor.
   *   - included must have amountMinor 0 (or omitted).
   *   - unpriced must NOT carry an amountMinor; its usage entry is recorded as
   *     unknown-cost information labelled "unpriced" (amountMinor: null).
   * Overrun above the reserved maximum is rejected unless
   * options.allowOverrun === true (same semantics as BudgetLedger), so truth is
   * never silently clamped.
   */
  reconcile(reservationId, actual = {}, options = {}) {
    const code = 'spending/invalid-reconciliation';
    const { id, call, reservation } = this.#callAndReservation(reservationId, { code });
    if (!isPlainObject(actual)) fail(code, 'actual must be an object');
    const kind = actual.kind === undefined ? 'measured' : actual.kind;
    if (kind === 'unknown' || kind === 'unpriced_failed') {
      fail(code, 'unknown outcomes cannot be settled here; use markInterrupted()/quarantineExpired() and resolveUnknown()');
    }
    if (!['measured', 'estimated', 'included', 'unpriced'].includes(kind)) {
      fail(code, 'actual.kind must be measured, estimated, included or unpriced');
    }
    const actualShape = this.#normalizeActual(actual, kind);
    const opts = this.#normalizeReconcileOptions(options);
    if (opts.at !== undefined && opts.at < reservation.createdAt) fail(code, 'reconciliation at cannot precede the reservation');
    if (opts.at !== undefined && opts.at > this.#now()) fail(code, 'reconciliation at must not be in the future');

    const defaultTokens = kind === 'unpriced' ? reservation.reserved.tokens : 0;
    const defaultTimeMs = kind === 'unpriced' ? reservation.reserved.timeMs : 0;
    const tokens = actualShape.tokens === undefined ? defaultTokens : actualShape.tokens;
    const timeMs = actualShape.timeMs === undefined ? defaultTimeMs : actualShape.timeMs;
    const includedValueMinor = kind === 'included' && call.billing === 'subscription'
      ? (actualShape.includedValueMinor === undefined ? call.subscriptionHoldMinor : actualShape.includedValueMinor)
      : (actualShape.includedValueMinor ?? 0);

    const fingerprint = this.#settlementFingerprint(kind, {
      amountMinor: kind === 'unpriced' ? null : (kind === 'included' ? 0 : actual.amountMinor),
      tokens,
      timeMs,
      includedValueMinor: kind === 'included' ? includedValueMinor : null,
    }, opts);
    const duplicate = this.#duplicateSettlement(call, fingerprint);
    if (duplicate) return duplicate;

    if (kind === 'unpriced') {
      if (call.receiptId) {
        fail('spending/already-reconciled', `reservation "${id}" already has a settlement receipt ${call.receiptId}`);
      }
      const now = this.#now();
      const released = clone(reservation.reserved);
      const usageAt = opts.at ?? now;
      this.#ledger.releaseReservation(id, { reason: opts.note ?? 'unpriced usage recorded as unknown amount', at: opts.at });
      const recorded = this.#ledger.recordUsage({
        kind: 'unknown',
        scope: reservation.scope,
        category: reservation.category,
        currency: reservation.currency,
        amountMinor: null,
        tokens,
        timeMs,
        at: usageAt,
        reservationId: id,
        profileId: reservation.profileId ?? null,
        note: opts.note ?? 'unpriced usage: amount unknown (never recorded as zero)',
      });
      const usageId = recorded.entry.id;
      call.usageId = usageId;
      call.usageLabel = 'unpriced';
      call.settlementFingerprint = fingerprint;
      if (call.billing === 'subscription' && call.consumedIncludedMinor === 0) {
        // Keep the held included value conservative while the real cost is unknown.
        call.consumedIncludedMinor = call.subscriptionHoldMinor;
      }
      const receipt = this.#storeReceipt(call, now, {
        settlement: 'unpriced',
        kind: 'unpriced',
        usageId,
        amountMinor: null,
        tokens,
        timeMs,
        reserved: clone(reservation.reserved),
        released,
        external: opts.receipt,
        warnings: recorded.warnings,
        usageAt,
        reason: 'unpriced usage recorded as amount unknown; paid dispatch in this scope is blocked until resolved',
      });
      this.#state.revision += 1;
      return {
        schema: SPENDING_DECISION_SCHEMA,
        at: now,
        atIso: iso(now),
        reconciled: true,
        code: 'reconciled',
        reason: receipt.reason,
        duplicate: false,
        reservationId: id,
        usageId,
        kind: 'unpriced',
        reserved: clone(reservation.reserved),
        actual: { amountMinor: null, tokens, timeMs },
        released,
        overrun: null,
        complete: false,
        unpriced: true,
        amountDisplay: 'Unpriced',
        receipt: clone(receipt),
        operationId: call.operationId,
        idempotencyKey: call.idempotencyKey,
        attempt: call.attempt,
        channel: call.channel,
        category: call.category,
        billing: call.billing,
        fallbackUsed: call.fallbackUsed,
        subscriptionId: call.subscriptionId,
        warnings: recorded.warnings,
        checks: recorded.checks,
      };
    }

    const actualForLedger = {
      amountMinor: kind === 'included' ? 0 : actual.amountMinor,
      tokens,
      timeMs,
    };
    const ledgerResult = this.#ledger.reconcile(id, actualForLedger, {
      kind,
      allowOverrun: opts.allowOverrun,
      at: opts.at,
      note: opts.note,
    });
    if (!ledgerResult.reconciled) {
      return {
        ...ledgerResult,
        schema: SPENDING_DECISION_SCHEMA,
        duplicate: false,
        operationId: call.operationId,
        idempotencyKey: call.idempotencyKey,
        attempt: call.attempt,
        channel: call.channel,
        category: call.category,
        billing: call.billing,
        fallbackUsed: call.fallbackUsed,
        subscriptionId: call.subscriptionId,
      };
    }

    const now = this.#now();
    const usageAt = opts.at ?? now;
    if (kind === 'included') {
      call.consumedIncludedMinor = includedValueMinor;
    }
    call.usageId = ledgerResult.usageId;
    call.usageLabel = kind;
    call.settlementFingerprint = fingerprint;

    let subscriptionExceeded = false;
    if (call.billing === 'subscription' && call.subscriptionId) {
      const subscription = this.#state.subscriptions.find((sub) => sub.id === call.subscriptionId);
      if (subscription && subscription.includedAllowanceMinor !== null || (subscription && subscription.status === 'exceeded')) {
        const reservationById = new Map(this.#ledger.listReservations().map((r) => [r.id, r]));
        const accounting = this.#subscriptionAccounting(subscription.id, reservationById);
        subscriptionExceeded = subscription.includedAllowanceMinor !== null
          && accounting.committedMinor > subscription.includedAllowanceMinor;
      }
    }

    const receipt = this.#storeReceipt(call, now, {
      settlement: 'reconcile',
      kind,
      usageId: ledgerResult.usageId,
      amountMinor: actualForLedger.amountMinor,
      tokens,
      timeMs,
      reserved: clone(ledgerResult.reserved),
      released: clone(ledgerResult.released),
      overrun: clone(ledgerResult.overrun),
      overrunApproved: ledgerResult.overrunApproved,
      capBreached: ledgerResult.capBreached,
      stopDispatch: ledgerResult.stopDispatch,
      external: opts.receipt,
      warnings: ledgerResult.warnings,
      usageAt,
      subscriptionExceeded,
    });
    this.#state.revision += 1;
    return {
      ...ledgerResult,
      schema: SPENDING_DECISION_SCHEMA,
      duplicate: false,
      receipt: clone(receipt),
      amountDisplay: receipt.amountDisplay,
      operationId: call.operationId,
      idempotencyKey: call.idempotencyKey,
      attempt: call.attempt,
      channel: call.channel,
      category: call.category,
      billing: call.billing,
      fallbackUsed: call.fallbackUsed,
      subscriptionId: call.subscriptionId,
      subscriptionExceeded,
    };
  }

  reconcileReservation(reservationId, actual = {}, options = {}) {
    return this.reconcile(reservationId, actual, options);
  }

  /** Release a hold when no charge was incurred. */
  releaseReservation(reservationId, options = {}) {
    const code = 'spending/invalid-reconciliation';
    const { call } = this.#callAndReservation(reservationId, { code });
    if (!isPlainObject(options)) fail(code, 'release options must be an object');
    const allowed = new Set(['reason', 'at']);
    rejectUnknownFields(options, allowed, code, 'release options');
    if (options.reason !== undefined && options.reason !== null) assertText(options.reason, 'release.reason', { max: 500, code });
    if (options.at !== undefined) assertTimestamp(options.at, 'release.at', code);
    const result = this.#ledger.releaseReservation(reservationId, options);
    this.#state.revision += 1;
    return {
      ...result,
      schema: SPENDING_DECISION_SCHEMA,
      operationId: call.operationId,
      idempotencyKey: call.idempotencyKey,
      attempt: call.attempt,
      channel: call.channel,
      category: call.category,
      billing: call.billing,
      fallbackUsed: call.fallbackUsed,
      subscriptionId: call.subscriptionId,
    };
  }

  release(reservationId, options = {}) {
    return this.releaseReservation(reservationId, options);
  }

  #interruptionDuplicate(call) {
    if (!call.receiptId) return null;
    const receipt = this.#state.receipts.find((entry) => entry.id === call.receiptId);
    if (!receipt || (receipt.settlement !== 'interrupted' && receipt.settlement !== 'quarantine')) return null;
    return {
      schema: SPENDING_DECISION_SCHEMA,
      at: receipt.settledAt,
      atIso: receipt.settledAtIso,
      marked: true,
      code: 'interrupted_recorded',
      duplicate: true,
      reason: 'this interrupted call was already recorded as unknown usage',
      reservationId: call.reservationId,
      usageId: call.usageId,
      kind: 'unknown',
      amountMinor: null,
      amountDisplay: 'Unknown',
      tokens: receipt.tokens,
      timeMs: receipt.timeMs,
      complete: false,
      receipt: clone(receipt),
      operationId: call.operationId,
      idempotencyKey: call.idempotencyKey,
      attempt: call.attempt,
      channel: call.channel,
      category: call.category,
      billing: call.billing,
      fallbackUsed: call.fallbackUsed,
      subscriptionId: call.subscriptionId,
    };
  }

  /**
   * Explicitly mark an outstanding attempt as interrupted.  Its hold is
   * released and replaced by immutable `unknown` usage with amountMinor null;
   * paid dispatch in overlapping scopes is blocked until resolveUnknown().
   */
  markInterrupted(reservationId, options = {}) {
    const code = 'spending/invalid-reconciliation';
    const { id, call, reservation } = this.#callAndReservation(reservationId, { code });
    if (!isPlainObject(options)) fail(code, 'interruption options must be an object');
    rejectUnknownFields(options, INTERRUPT_OPTION_FIELDS, code, 'interruption options');
    const at = options.at === undefined ? undefined : assertTimestamp(options.at, 'options.at', code);
    const reason = optionalText(options.reason, 'options.reason', { max: 300, code });
    const note = optionalText(options.note, 'options.note', { max: 500, code });
    const duplicate = this.#interruptionDuplicate(call);
    if (duplicate) return duplicate;
    if (reservation.status !== 'reserved') {
      fail('budget/reservation-not-outstanding', `reservation "${id}" is ${reservation.status}, not reserved`, { status: reservation.status });
    }
    const now = this.#now();
    if (at !== undefined && at > now) fail(code, 'interruption at must not be in the future');
    const usageAt = at ?? now;
    const tokens = reservation.reserved.tokens;
    const timeMs = reservation.reserved.timeMs;
    const released = clone(reservation.reserved);
    this.#ledger.releaseReservation(id, { reason: reason ?? 'interrupted call; outcome unknown', at });
    const recorded = this.#ledger.recordUsage({
      kind: 'unknown',
      scope: reservation.scope,
      category: reservation.category,
      currency: reservation.currency,
      amountMinor: null,
      tokens,
      timeMs,
      at: usageAt,
      reservationId: id,
      profileId: reservation.profileId ?? null,
      note: note ?? 'interrupted call; actual cost unknown (never recorded as zero)',
    });
    const usageId = recorded.entry.id;
    call.usageId = usageId;
    call.usageLabel = 'unknown';
    if (call.billing === 'subscription' && call.consumedIncludedMinor === 0) {
      call.consumedIncludedMinor = call.subscriptionHoldMinor;
    }
    const receipt = this.#storeReceipt(call, now, {
      settlement: 'interrupted',
      kind: 'unknown',
      usageId,
      amountMinor: null,
      tokens,
      timeMs,
      reserved: released,
      released,
      external: null,
      warnings: recorded.warnings,
      usageAt,
      reason: reason ?? 'interrupted call; actual cost unknown',
    });
    this.#state.revision += 1;
    return {
      schema: SPENDING_DECISION_SCHEMA,
      at: now,
      atIso: iso(now),
      marked: true,
      duplicate: false,
      code: 'interrupted_recorded',
      reason: receipt.reason,
      reservationId: id,
      usageId,
      kind: 'unknown',
      amountMinor: null,
      amountDisplay: 'Unknown',
      tokens,
      timeMs,
      complete: false,
      receipt: clone(receipt),
      operationId: call.operationId,
      idempotencyKey: call.idempotencyKey,
      attempt: call.attempt,
      channel: call.channel,
      category: call.category,
      billing: call.billing,
      fallbackUsed: call.fallbackUsed,
      subscriptionId: call.subscriptionId,
      warnings: recorded.warnings,
      checks: recorded.checks,
    };
  }

  /** Quarantine every outstanding reservation that has expired / exceeded maxAgeMs as unknown. */
  quarantineExpired(options = {}) {
    if (!isPlainObject(options)) fail('spending/invalid-argument', 'quarantine options must be an object');
    rejectUnknownFields(options, new Set(['at', 'maxAgeMs']), 'spending/invalid-argument', 'quarantine options');
    const result = this.#ledger.quarantineExpiredReservations(options);
    if (result.quarantinedCount === 0) return { ...result, schema: SPENDING_DECISION_SCHEMA, quarantined: [], receipts: [] };
    const now = this.#now(options.at);
    const receipts = [];
    const quarantined = result.quarantined.map((item) => {
      const call = this.#callByReservation(item.reservationId);
      if (!call) fail('spending/invalid-state', `quarantined reservation ${item.reservationId} has no call context`);
      call.usageId = item.usageId;
      call.usageLabel = 'unknown';
      if (call.billing === 'subscription' && call.consumedIncludedMinor === 0) {
        call.consumedIncludedMinor = call.subscriptionHoldMinor;
      }
      const receipt = this.#storeReceipt(call, now, {
        settlement: 'quarantine',
        kind: 'unknown',
        usageId: item.usageId,
        amountMinor: null,
        tokens: item.reserved.tokens,
        timeMs: item.reserved.timeMs,
        reserved: clone(item.reserved),
        released: clone(item.reserved),
        usageAt: result.at,
        reason: 'expired outstanding reservation quarantined as unknown after interruption',
      });
      receipts.push(receipt);
      return {
        ...item,
        kind: 'unknown',
        amountMinor: null,
        amountDisplay: 'Unknown',
        operationId: call.operationId,
        idempotencyKey: call.idempotencyKey,
        attempt: call.attempt,
        channel: call.channel,
        receiptId: receipt.id,
      };
    });
    this.#state.revision += 1;
    return {
      ...result,
      schema: SPENDING_DECISION_SCHEMA,
      quarantined,
      receipts: clone(receipts),
    };
  }

  /**
   * Append a measured/estimated/included resolution for an unknown or
   * unpriced usage entry.  The original unknown entry is immutable; the
   * resolution entry is linked with resolvesUsageId and its receipt records
   * the effective operation context.
   */
  resolveUnknown(usageId, resolution = {}) {
    const code = 'spending/invalid-reconciliation';
    const id = assertText(usageId, 'usageId', { max: 120, code });
    if (!isPlainObject(resolution)) fail(code, 'resolution must be an object');
    rejectUnknownFields(resolution, RESOLUTION_FIELDS, code, 'resolution');
    const kind = resolution.kind === undefined ? 'measured' : resolution.kind;
    if (!['measured', 'estimated', 'included'].includes(kind)) {
      fail(code, 'resolution.kind must be measured, estimated or included');
    }
    if (kind === 'included') {
      if (resolution.amountMinor !== undefined && resolution.amountMinor !== null && resolution.amountMinor !== 0) {
        fail(code, 'included resolution must have amountMinor 0');
      }
    } else if (resolution.amountMinor === undefined || resolution.amountMinor === null) {
      fail(code, `${kind} resolution requires an integer amountMinor`);
    }
    const ledgerResolution = { kind };
    if (kind === 'included') ledgerResolution.amountMinor = 0;
    else ledgerResolution.amountMinor = assertInteger(resolution.amountMinor, 'resolution.amountMinor', { code });
    if (resolution.at !== undefined) ledgerResolution.at = assertTimestamp(resolution.at, 'resolution.at', code);
    if (resolution.note !== undefined && resolution.note !== null) ledgerResolution.note = assertText(resolution.note, 'resolution.note', { max: 500, code });
    const external = normalizeReceiptRef(resolution.receipt);
    const usage = this.#usageEntryById(id);
    if (!usage) fail('budget/unknown-usage', `usage entry "${id}" does not exist`);
    const call = this.#state.calls.find((entry) => entry.usageId === id) ?? null;
    const before = this.#ledger.usageEntries().find((entry) => entry.id === id);
    if (!before) fail('budget/unknown-usage', `usage entry "${id}" does not exist`);
    const result = this.#ledger.resolveUnknown(id, ledgerResolution);
    const now = this.#now();
    const usageAt = ledgerResolution.at ?? now;
    let receipt = null;
    if (call) {
      receipt = this.#storeReceipt(call, now, {
        settlement: 'unknown_resolution',
        kind,
        usageId: result.resolutionUsageId,
        amountMinor: kind === 'included' ? 0 : ledgerResolution.amountMinor,
        tokens: 0,
        timeMs: 0,
        reserved: null,
        released: null,
        external,
        warnings: result.warnings,
        usageAt,
        resolvedUsageId: id,
        reason: `unknown usage ${id} resolved as ${kind}`,
      });
    }
    this.#state.revision += 1;
    return {
      ...result,
      schema: SPENDING_DECISION_SCHEMA,
      receipt: receipt ? clone(receipt) : null,
      amountDisplay: formatSpendingUsageAmount(kind, result.entry.amountMinor, result.entry.currency),
      ...(call ? {
        operationId: call.operationId,
        idempotencyKey: call.idempotencyKey,
        attempt: call.attempt,
        channel: call.channel,
        category: call.category,
        billing: call.billing,
        fallbackUsed: call.fallbackUsed,
        subscriptionId: call.subscriptionId,
        reservationId: call.reservationId,
        scope: clone(call.scope),
        currency: call.currency,
      } : {}),
    };
  }

  listReceipts(filter = {}) {
    if (!isPlainObject(filter)) fail('spending/invalid-argument', 'receipt filter must be an object');
    const { reservationId, operationId } = filter;
    return this.#state.receipts
      .filter((receipt) => reservationId === undefined || receipt.reservationId === reservationId)
      .filter((receipt) => operationId === undefined || receipt.operationId === operationId)
      .map((receipt) => clone(receipt));
  }

  receipts() { return this.listReceipts(); }

  formatAmount(minor, options = {}) {
    return formatSpendingAmount(minor, this.#state.currency, options);
  }

  // ---- usage view -----------------------------------------------------------

  usageEntries() {
    const resolved = new Set();
    const raw = this.#ledger.usageEntries();
    for (const entry of raw) if (entry.resolvesUsageId) resolved.add(entry.resolvesUsageId);
    const callByReservation = new Map(this.#state.calls.map((call) => [call.reservationId, call]));
    const callByUsage = new Map();
    for (const call of this.#state.calls) {
      if (call.usageId) callByUsage.set(call.usageId, call);
    }
    return raw.map((entry) => {
      const call = callByReservation.get(entry.reservationId) ?? callByUsage.get(entry.id)
        ?? (entry.resolvesUsageId ? callByUsage.get(entry.resolvesUsageId) : null);
      let label;
      if (entry.kind === 'unknown') {
        label = call && call.usageLabel === 'unpriced' ? 'unpriced' : 'unknown';
      } else {
        label = entry.kind;
      }
      return {
        ...clone(entry),
        label,
        amountDisplay: formatSpendingUsageAmount(label, entry.amountMinor, entry.currency),
        resolved: entry.kind === 'unknown' ? resolved.has(entry.id) : undefined,
        operationId: call ? call.operationId : null,
        idempotencyKey: call ? call.idempotencyKey : null,
        attempt: call ? call.attempt : null,
        channel: call ? call.channel : null,
        billing: call ? call.billing : null,
        subscriptionId: call ? call.subscriptionId : null,
        requestedPricing: call ? call.requestedPricing : null,
      };
    });
  }

  // ---- snapshot -------------------------------------------------------------

  snapshot({ at } = {}) {
    const now = this.#now(at);
    const base = this.#ledger.snapshot({ at: now });
    const effMap = computeEffective(this.#state.budgets);
    const ledgerLimitsById = new Map();
    for (const scopeView of base.scopes) {
      for (const limit of scopeView.limits) ledgerLimitsById.set(limit.id, limit);
    }
    const budgets = [...this.#state.budgets]
      .sort((a, b) => {
        const depthDiff = pathDepth(a.path) - pathDepth(b.path);
        if (depthDiff !== 0) return depthDiff;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      })
      .map((node) => {
        const eff = effMap.get(node.id);
        const view = this.#budgetView(node, eff);
        const ledgerLimit = ledgerLimitsById.get(node.ledgerLimitId) ?? null;
        view.windows = ledgerLimit ? {
          state: ledgerLimit.state,
          day: ledgerLimit.day,
          month: ledgerLimit.month,
          daily: clone(ledgerLimit.daily),
          monthly: clone(ledgerLimit.monthly),
        } : null;
        return view;
      });

    const usage = this.#ledger.usageEntries();
    const resolvedIds = new Set();
    for (const entry of usage) if (entry.resolvesUsageId) resolvedIds.add(entry.resolvesUsageId);
    const callByReservation = new Map(this.#state.calls.map((call) => [call.reservationId, call]));
    const callByUsage = new Map();
    for (const call of this.#state.calls) if (call.usageId) callByUsage.set(call.usageId, call);
    const labels = emptyLabels();
    const unresolvedCosts = [];
    const byCategory = {};
    for (const category of SPENDING_CATEGORIES) {
      byCategory[category] = { count: 0, amountMinor: 0, tokens: 0, timeMs: 0 };
    }
    let effectiveEntryCount = 0;
    for (const entry of usage) {
      if (entry.kind === 'unknown') {
        if (resolvedIds.has(entry.id)) {
          // The original unknown entry stays immutable and still carries its
          // token/time totals; its linked resolution carries the amount/count.
          const category = byCategory[entry.category];
          category.tokens += entry.tokens;
          category.timeMs += entry.timeMs;
          continue;
        }
        const call = callByReservation.get(entry.reservationId) ?? callByUsage.get(entry.id) ?? null;
        const label = call && call.usageLabel === 'unpriced' ? 'unpriced' : 'unknown';
        labels[label].count += 1;
        effectiveEntryCount += 1;
        const category = byCategory[entry.category];
        category.count += 1;
        category.tokens += entry.tokens;
        category.timeMs += entry.timeMs;
        unresolvedCosts.push({
          usageId: entry.id,
          label,
          amountMinor: null,
          amountDisplay: label === 'unpriced' ? 'Unpriced' : 'Unknown',
          scope: clone(entry.scope),
          category: entry.category,
          currency: entry.currency,
          tokens: entry.tokens,
          timeMs: entry.timeMs,
          at: entry.at,
          atIso: iso(entry.at),
          reservationId: entry.reservationId ?? null,
          profileId: entry.profileId ?? null,
          operationId: call ? call.operationId : null,
          idempotencyKey: call ? call.idempotencyKey : null,
          attempt: call ? call.attempt : null,
          channel: call ? call.channel : null,
          billing: call ? call.billing : null,
          subscriptionId: call ? call.subscriptionId : null,
        });
      } else if (labels[entry.kind]) {
        labels[entry.kind].count += 1;
        labels[entry.kind].amountMinor += entry.amountMinor;
        effectiveEntryCount += 1;
        const category = byCategory[entry.category];
        category.count += 1;
        category.amountMinor += entry.amountMinor;
        category.tokens += entry.tokens;
        category.timeMs += entry.timeMs;
      }
    }
    const totals = {
      ...clone(base.totals),
      byKind: {
        measured: { ...labels.measured },
        estimated: { ...labels.estimated },
        included: { ...labels.included },
        unpriced: { count: labels.unpriced.count, amountMinor: null },
        unknown: { count: labels.unknown.count, amountMinor: null },
      },
      byCategory,
      byLabel: labels,
      entryCount: base.totals.entryCount,
      effectiveEntryCount,
      unresolvedCount: labels.unknown.count + labels.unpriced.count,
      unknownCount: labels.unknown.count,
      unpricedCount: labels.unpriced.count,
      unpricedAmountMinor: null,
      unknownAmountMinor: null,
      complete: labels.unknown.count === 0 && labels.unpriced.count === 0 && base.totals.complete,
    };
    const reservations = this.#ledger.listReservations();
    const reservationById = new Map(reservations.map((entry) => [entry.id, entry]));
    const subscriptions = this.#state.subscriptions.map((sub) => this.#subscriptionView(sub, now, reservationById));
    const outstandingCalls = this.#state.calls
      .filter((call) => reservationById.get(call.reservationId)?.status === 'reserved')
      .map((call) => {
        const reservation = reservationById.get(call.reservationId);
        return {
          reservationId: call.reservationId,
          operationId: call.operationId,
          idempotencyKey: call.idempotencyKey,
          attempt: call.attempt,
          channel: call.channel,
          category: call.category,
          scope: clone(call.scope),
          currency: call.currency,
          billing: call.billing,
          fallbackUsed: call.fallbackUsed,
          subscriptionId: call.subscriptionId,
          reserved: clone(reservation.reserved),
          subscriptionHoldMinor: call.subscriptionHoldMinor,
          createdAt: reservation.createdAt,
          expiresAt: reservation.expiresAt,
          ageMs: now - reservation.createdAt,
          expired: now >= reservation.expiresAt,
        };
      });

    return {
      ...base,
      schema: SPENDING_SNAPSHOT_SCHEMA,
      revision: this.#state.revision,
      ledgerRevision: base.revision,
      currency: this.#state.currency,
      timezone: this.#state.timezone,
      complete: totals.complete,
      totals,
      budgets,
      subscriptions,
      unresolvedCosts,
      outstandingCalls,
      operations: {
        callCount: this.#state.calls.length,
        receiptCount: this.#state.receipts.length,
        outstandingCount: outstandingCalls.length,
        unresolvedCount: unresolvedCosts.length,
      },
    };
  }

  // ---- persistence ----------------------------------------------------------

  exportState() {
    return clone({
      ...this.#state,
      ledger: this.#ledger.exportState(),
    });
  }

  serialize() {
    return budgetStableStringify(this.exportState());
  }

  #stateFromSerialized(rawInput) {
    const code = 'spending/invalid-state';
    let raw = rawInput;
    if (typeof raw === 'string') {
      try {
        raw = JSON.parse(raw);
      } catch {
        fail(code, 'state is not valid JSON');
      }
    }
    if (!isPlainObject(raw)) fail(code, 'state must be an object');
    if (raw.schema !== SPENDING_AUTHORITY_SCHEMA) fail(code, `unsupported state schema "${String(raw.schema)}"`);
    rejectUnknownFields(raw, AUTHORITY_STATE_FIELDS, code, 'state');
    const revision = assertInteger(raw.revision, 'state.revision', { code });
    const currency = normalizeCurrencyCode(raw.currency, code);
    const timezone = normalizeTimezone(raw.timezone, code);
    const reservationTtlMs = assertInteger(raw.reservationTtlMs, 'state.reservationTtlMs', { min: 1, max: BUDGET_MAX_RESERVATION_TTL_MS, code });
    const softWarnRatio = normalizeSoftWarnRatio(raw.softWarnRatio, code);
    if (!isPlainObject(raw.counters)) fail(code, 'state.counters is invalid');
    rejectUnknownFields(raw.counters, new Set(['budget', 'subscription', 'receipt']), code, 'state.counters');
    const counters = {
      budget: assertInteger(raw.counters.budget, 'state.counters.budget', { min: 1, code }),
      subscription: assertInteger(raw.counters.subscription, 'state.counters.subscription', { min: 1, code }),
      receipt: assertInteger(raw.counters.receipt, 'state.counters.receipt', { min: 1, code }),
    };
    for (const field of ['budgets', 'subscriptions', 'calls', 'receipts']) {
      if (!Array.isArray(raw[field])) fail(code, `state.${field} must be an array`);
    }
    if (!isPlainObject(raw.ledger)) fail(code, 'state.ledger is missing');
    let ledger;
    try {
      ledger = BudgetLedger.restore(raw.ledger, { clock: this.#clock });
    } catch (error) {
      fail(code, `embedded ledger state is invalid: ${error.message}`);
    }
    if (ledger.currency !== currency || ledger.timezone !== timezone || ledger.reservationTtlMs !== reservationTtlMs) {
      fail(code, 'authority config does not match the embedded ledger config');
    }

    // Budgets: validate through the same normalizer used by setBudget(),
    // recompute effective caps and prove the embedded ledger limits match.
    const budgets = [];
    const budgetIds = new Set();
    for (const stored of raw.budgets) {
      if (!isPlainObject(stored)) fail(code, 'budget record must be an object');
      const allowedStored = new Set([...BUDGET_INPUT_FIELDS, 'ledgerLimitId']);
      rejectUnknownFields(stored, allowedStored, code, 'stored budget');
      if (stored.id === undefined) fail(code, 'stored budget.id is required');
      const ledgerLimitId = assertText(stored.ledgerLimitId, 'stored budget.ledgerLimitId', { max: 120, code });
      const input = { ...stored };
      delete input.ledgerLimitId;
      let normalized;
      try {
        normalized = normalizeBudgetInput(input, { currency, timezone, softWarnRatio });
      } catch (error) {
        fail(code, `invalid stored budget: ${error.message}`);
      }
      if (budgetIds.has(normalized.id)) fail(code, `duplicate budget id "${normalized.id}"`);
      budgetIds.add(normalized.id);
      for (const other of budgets) {
        if (samePath(other.path, normalized.path)) fail(code, `duplicate budget path for "${normalized.id}"`);
      }
      budgets.push({ ...normalized, path: normalized.path, ledgerLimitId });
    }
    assertBudgetPathsCompatible(budgets);
    const effective = computeEffective(budgets);
    const ledgerLimits = ledger.listLimits();
    if (ledgerLimits.length !== budgets.length) fail(code, 'embedded ledger limit count does not match authority budgets');
    const ledgerLimitById = new Map(ledgerLimits.map((limit) => [limit.id, limit]));
    for (const node of budgets) {
      const actual = ledgerLimitById.get(node.ledgerLimitId);
      if (!actual) fail(code, `embedded ledger limit "${node.ledgerLimitId}" is missing`);
      const expected = budgetLedgerLimitInput(node, effective.get(node.id));
      if (!effectiveEquals({
        effective: Object.fromEntries(METRIC_ORDER.filter((m) => expected[m] !== undefined).map((m) => [m, expected[m]])),
        maxChargeMinor: expected.maxChargeMinor,
      }, {
        effective: Object.fromEntries(METRIC_ORDER.filter((m) => actual[m] !== undefined).map((m) => [m, actual[m]])),
        maxChargeMinor: actual.maxChargeMinor,
      })
        || actual.scope !== expected.scope
        || actual.scopeId !== expected.scopeId
        || actual.resetTimezone !== expected.resetTimezone
        || actual.softWarnRatio !== expected.softWarnRatio
        || actual.currency !== expected.currency
        || (actual.label ?? null) !== (expected.label ?? null)) {
        fail(code, `embedded ledger limit "${node.ledgerLimitId}" does not match the derived budget`);
      }
    }

    // Subscriptions.
    const subscriptions = [];
    const subscriptionIds = new Set();
    for (const stored of raw.subscriptions) {
      if (!isPlainObject(stored)) fail(code, 'subscription record must be an object');
      rejectUnknownFields(stored, SUBSCRIPTION_RECORD_FIELDS, code, 'stored subscription');
      if (stored.id === undefined) fail(code, 'stored subscription.id is required');
      let normalized;
      try {
        normalized = normalizeSubscriptionInput(stored, { currency, timezone }, { requireId: true });
      } catch (error) {
        fail(code, `invalid stored subscription: ${error.message}`);
      }
      if (subscriptionIds.has(normalized.id)) fail(code, `duplicate subscription id "${normalized.id}"`);
      subscriptionIds.add(normalized.id);
      subscriptions.push(normalized);
    }

    // Receipts: validate ids and essential truth fields, then calls can check references.
    const receipts = [];
    const receiptIds = new Set();
    for (const stored of raw.receipts) {
      if (!isPlainObject(stored)) fail(code, 'receipt record must be an object');
      const receiptId = assertText(stored.id, 'receipt.id', { max: 120, code });
      if (receiptIds.has(receiptId)) fail(code, `duplicate receipt id "${receiptId}"`);
      if (stored.schema !== SPENDING_RECEIPT_SCHEMA) fail(code, `receipt "${receiptId}" has an invalid schema`);
      if (!USAGE_KIND_SET.has(stored.kind)) fail(code, `receipt "${receiptId}" has an invalid kind`);
      if (stored.currency !== currency) fail(code, `receipt "${receiptId}" currency does not match authority currency`);
      if (stored.kind === 'unpriced' || stored.kind === 'unknown') {
        if (stored.amountMinor !== null) fail(code, `receipt "${receiptId}" must carry amountMinor null (unknown is never zero)`);
      } else {
        assertInteger(stored.amountMinor, `receipt "${receiptId}".amountMinor`, { code });
      }
      if (stored.complete !== (stored.kind !== 'unpriced' && stored.kind !== 'unknown')) {
        fail(code, `receipt "${receiptId}" has an inconsistent complete flag`);
      }
      receiptIds.add(receiptId);
      receipts.push(clone(stored));
    }

    // Calls: validate operation context and reference the embedded ledger rows.
    const ledgerReservations = new Map(ledger.listReservations().map((entry) => [entry.id, entry]));
    const ledgerUsageIds = new Set(ledger.usageEntries().map((entry) => entry.id));
    const calls = [];
    const reservationIds = new Set();
    const opAttemptKeys = new Set();
    const idemAttemptKeys = new Set();
    for (const stored of raw.calls) {
      if (!isPlainObject(stored)) fail(code, 'call record must be an object');
      rejectUnknownFields(stored, CALL_RECORD_FIELDS, code, 'stored call');
      const reservationId = assertText(stored.reservationId, 'call.reservationId', { max: 120, code });
      if (reservationIds.has(reservationId)) fail(code, `duplicate call for reservation "${reservationId}"`);
      if (!ledgerReservations.has(reservationId)) fail(code, `call references unknown reservation "${reservationId}"`);
      const operationId = assertText(stored.operationId, 'call.operationId', { max: 200, code });
      const idempotencyKey = assertText(stored.idempotencyKey, 'call.idempotencyKey', { max: 200, code });
      const attempt = assertInteger(stored.attempt, 'call.attempt', { min: 1, max: 1_000_000, code });
      const channel = stored.channel;
      if (!CHANNEL_SET.has(channel)) fail(code, `call "${reservationId}" has an invalid channel`);
      if (!CATEGORY_SET.has(stored.category)) fail(code, `call "${reservationId}" has an invalid category`);
      const scope = normalizeSpendingScope(stored.scope, `call "${reservationId}".scope`, code);
      if (stored.currency !== currency) fail(code, `call "${reservationId}" currency does not match authority currency`);
      if (!BILLING_MODE_SET.has(stored.billing)) fail(code, `call "${reservationId}" has an invalid billing mode`);
      if (typeof stored.fallbackUsed !== 'boolean') fail(code, `call "${reservationId}".fallbackUsed must be a boolean`);
      const subscriptionId = optionalText(stored.subscriptionId, `call "${reservationId}".subscriptionId`, { max: 120, code });
      const subscriptionStatusAtReserve = optionalText(stored.subscriptionStatusAtReserve, `call "${reservationId}".subscriptionStatusAtReserve`, { max: 40, code });
      assertInteger(stored.subscriptionHoldMinor, `call "${reservationId}".subscriptionHoldMinor`, { code });
      assertInteger(stored.consumedIncludedMinor, `call "${reservationId}".consumedIncludedMinor`, { code });
      if (!PRICING_SET.has(stored.requestedPricing)) fail(code, `call "${reservationId}" has an invalid requestedPricing`);
      if (stored.requestedBoundMinor !== null) assertInteger(stored.requestedBoundMinor, `call "${reservationId}".requestedBoundMinor`, { code });
      const requestFingerprint = assertText(stored.requestFingerprint, `call "${reservationId}".requestFingerprint`, { max: 20000, code });
      if (!Array.isArray(stored.reserveWarnings)) fail(code, `call "${reservationId}".reserveWarnings must be an array`);
      const receiptId = optionalText(stored.receiptId, `call "${reservationId}".receiptId`, { max: 120, code });
      if (receiptId !== null && !receiptIds.has(receiptId)) fail(code, `call "${reservationId}" references an unknown receipt`);
      const usageId = optionalText(stored.usageId, `call "${reservationId}".usageId`, { max: 120, code });
      if (usageId !== null && !ledgerUsageIds.has(usageId)) fail(code, `call "${reservationId}" references unknown usage "${usageId}"`);
      const usageLabel = optionalText(stored.usageLabel, `call "${reservationId}".usageLabel`, { max: 40, code });
      if (usageLabel !== null && !USAGE_KIND_SET.has(usageLabel)) fail(code, `call "${reservationId}" has an invalid usageLabel`);
      const settlementFingerprint = optionalText(stored.settlementFingerprint, `call "${reservationId}".settlementFingerprint`, { max: 20000, code });
      const resolutionReceiptId = optionalText(stored.resolutionReceiptId, `call "${reservationId}".resolutionReceiptId`, { max: 120, code });
      if (resolutionReceiptId !== null && !receiptIds.has(resolutionReceiptId)) fail(code, `call "${reservationId}" references an unknown resolution receipt`);
      const opKey = `${operationId}\u0000${attempt}`;
      const idemKey = `${idempotencyKey}\u0000${attempt}`;
      if (opAttemptKeys.has(opKey) || idemAttemptKeys.has(idemKey)) fail(code, 'idempotency identity is duplicated in stored calls');
      opAttemptKeys.add(opKey);
      idemAttemptKeys.add(idemKey);
      reservationIds.add(reservationId);
      calls.push({
        reservationId,
        operationId,
        idempotencyKey,
        attempt,
        channel,
        category: stored.category,
        scope,
        currency,
        billing: stored.billing,
        fallbackUsed: stored.fallbackUsed,
        subscriptionId,
        subscriptionStatusAtReserve,
        subscriptionHoldMinor: stored.subscriptionHoldMinor,
        consumedIncludedMinor: stored.consumedIncludedMinor,
        requestedPricing: stored.requestedPricing,
        requestedBoundMinor: stored.requestedBoundMinor,
        requestFingerprint,
        reserveWarnings: clone(stored.reserveWarnings),
        receiptId,
        usageId,
        usageLabel,
        settlementFingerprint,
        resolutionReceiptId,
      });
    }
    if (reservationIds.size !== ledgerReservations.size) {
      fail(code, 'every embedded ledger reservation must have spending-authority call context');
    }

    const state = {
      schema: SPENDING_AUTHORITY_SCHEMA,
      revision,
      currency,
      timezone,
      reservationTtlMs,
      softWarnRatio,
      counters,
      budgets,
      subscriptions,
      calls,
      receipts,
    };
    return { state, ledger };
  }

  #restoreIntoState(rawInput) {
    const { state, ledger } = this.#stateFromSerialized(rawInput);
    this.#state = state;
    this.#ledger = ledger;
  }

  async runExclusive(callback) {
    if (typeof callback !== 'function') fail('spending/invalid-argument', 'runExclusive requires a function');
    return this.#ledger.runExclusive(() => callback(this));
  }
}

export function createSpendingAuthority(options = {}) {
  return new SpendingAuthority(options);
}

export {
  localBudgetWindowKeys,
} from './budgetLedger.js';
