/**
 * DEVICE-B-BUDGET-FORECAST (tree tree-5b69afa374319480, IMM-08) — pure,
 * deterministic, advisory budget forecast from actual measured spend records.
 *
 * This module is a NEW, SELF-CONTAINED reader layered on top of the existing
 * budget ledger and token accounting modules; it does not duplicate, mutate or
 * replace either ledger and it never writes anything.
 *
 * Hard boundaries (by construction; see the static purity test):
 *   - zero imports, zero clocks, zero randomness, zero timers, zero filesystem,
 *     zero network and zero subprocess access;
 *   - the caller passes `now` explicitly and every timestamp is parsed into
 *     UTC epoch milliseconds by the local strict ISO-8601 parser below;
 *   - no provider price lookup, pricing rate, subscription assumption, tax,
 *     credit, discount, currency conversion or exchange rate is ever invented;
 *   - only records explicitly marked as MEASURED are counted. Estimated,
 *     unavailable and provenance-unspecified records are excluded and counted;
 *   - the result is a deeply frozen advisory report. It never stops, blocks,
 *     reserves, enforces or performs any automatic action;
 *   - the result is deterministic: reordering `records` does not change it.
 *
 * Units — exactly one budget dimension per call:
 *   - `tokens`     -> limit / measured amount field `tokens`
 *   - `costMicros` -> limit / measured amount field `costMicros` (+ currency)
 *   - `costCents`  -> limit / measured amount field `costCents`  (+ currency)
 *   Cost budgets require an explicit ISO-4217-shaped currency on the budget
 *   and on every measured cost record; a mismatch is rejected (no FX).
 *   There is no way to combine a token limit and a cost limit in one call and
 *   no conversion between them: call forecastBudget once per limit.
 *
 * Inputs:
 *   forecastBudget({
 *     now,        // required ISO-8601 instant with Z or numeric UTC offset
 *     budget: {
 *       id?, label?,
 *       scope?: 'workspace' | 'project' | 'account',   // or { type, id? }
 *       scopeId?, workspaceId?, projectId?, accountId?,
 *       limit,                 // required non-negative safe integer
 *       unit,                  // 'tokens' | 'costMicros' | 'costCents'
 *       currency?,             // required for cost units, e.g. 'USD'
 *       periodStart, periodEnd // (or period: { start, end }) ISO-8601 instants
 *     },
 *     records: [{
 *       id?,                  // optional dedupe key; duplicates collapse
 *       timestamp,            // ISO-8601 (aliases: at, recordedAt); missing = undated
 *       provenance,           // 'measured' | 'estimated' | 'unavailable'
 *                             // (measured:true / providerReported:true also work)
 *       tokens? | costMicros? | costCents?, // the budget unit field, measured only
 *       currency?,            // required for measured cost records
 *       category?, model?, provider?, taskId?,
 *       costBehavior?         // 'fixed' | 'recurring' | 'variable' ONLY if explicit
 *     }],
 *     policy?: {
 *       method?: 'elapsed_average' | 'recent_window',
 *       rateWindowMs?,          // required for recent_window; positive integer
 *       minimumSamples?,        // default 1; below it -> insufficient_data
 *       confidenceSampleTarget?,// default 5 records for full sample credit
 *       horizonBps?,            // default [2500, 5000, 7500, 10000]
 *       alerts?: [{ id?, type, ...severity? }]
 *     }
 *   })
 *
 * Period and record attribution (documented convention):
 *   - period is half-open in UTC: [periodStart, periodEnd);
 *   - a record is included when periodStart <= timestamp < periodEnd AND
 *     timestamp <= now. Records at exactly `now` are included.
 *   - records outside the period, after `now`, or undated are excluded and
 *     counted; duplicate records with the same supplied id collapse to one;
 *   - records with provenance other than 'measured' are excluded and counted.
 *
 * Burn methods:
 *   - elapsed_average: rate = measured spend in [periodStart, effectiveNow) /
 *     elapsed milliseconds. Simple linear projection to periodEnd:
 *       projected = totalSpent + round_half_up(rate * remainingMs)
 *   - recent_window: rate = measured spend in [max(periodStart, effectiveNow -
 *     rateWindowMs), effectiveNow] / that window's actual milliseconds; the
 *     same linear extrapolation is added to ALL measured spend so far.
 *   The chosen method is always reported in `result.burnRate.method` and
 *   `result.method`. No trend, seasonality, machine learning or accuracy
 *   claim is made.
 *
 * Status values:
 *   - ok: a forecast exists (projection + confidence + horizons computed)
 *   - insufficient_data: no defensible rate/projection; projections are null
 *     with machine-readable `reasons`
 *   - period_ended: now >= periodEnd (> periodStart); final actual totals are
 *     reported, projections equal the final actuals and time-to-exhaustion is
 *     not extrapolated
 *   - empty_period: periodStart === periodEnd; no rate, projections null
 *
 * Advisory-only: `advisoryOnly: true`, `sideEffects: false`,
 * `enforcement: 'none'`, `automaticActions: []`. Alerts are informational
 * threshold ratings chosen by the caller; they never enforce or stop work.
 */

export const BUDGET_FORECAST_SCHEMA = 'shall.budgetForecast.v1';
export const BUDGET_FORECAST_UNITS = Object.freeze(['tokens', 'costMicros', 'costCents']);
export const BUDGET_FORECAST_SCOPE_TYPES = Object.freeze(['workspace', 'project', 'account']);
export const BUDGET_FORECAST_METHODS = Object.freeze(['elapsed_average', 'recent_window']);
export const BUDGET_FORECAST_STATUSES = Object.freeze(['ok', 'insufficient_data', 'period_ended', 'empty_period']);
export const BUDGET_FORECAST_COST_BEHAVIORS = Object.freeze(['fixed', 'recurring', 'variable']);
export const BUDGET_FORECAST_DEFAULT_HORIZON_BPS = Object.freeze([2500, 5000, 7500, 10000]);

export const BUDGET_FORECAST_DEFAULT_POLICY = Object.freeze({
  method: 'elapsed_average',
  rateWindowMs: null,
  minimumSamples: 1,
  confidenceSampleTarget: 5,
  horizonBps: BUDGET_FORECAST_DEFAULT_HORIZON_BPS,
  alerts: Object.freeze([]),
});

export const BUDGET_FORECAST_LIMITATIONS = Object.freeze([
  'Linear projection of recorded measured spend only: it assumes the selected historical average continues to period end. It is not a prediction, guarantee, booking or reservation and no accuracy is claimed.',
  'No provider price lookup, pricing rate, subscription, credit, tax, discount or currency conversion is applied; only amounts actually supplied on measured records are summed.',
  'Cost budgets in costMicros or costCents require an explicit currency and accept only matching record currencies; a mismatch is rejected, never converted.',
  'Estimated, unavailable and provenance-unspecified records are excluded and counted; only explicit measured records are used.',
  'Cost behavior (fixed / recurring / variable) is shown only from explicit record.costBehavior values and is never inferred from category, model or provider.',
  'Confidence is a deterministic heuristic from sample count, observed time coverage and recency of the last measured record. It is not a statistical probability or validated accuracy estimate.',
  'One unit per call: tokens, costMicros and costCents are never mixed or converted. Run one call per budget limit.',
  'Period boundaries are [periodStart, periodEnd) UTC and a record must also be at or before now.',
  'Advisory only: this module never stops, blocks, reserves, enforces or writes to the budget ledger; alerts are informational.',
]);

export class BudgetForecastError extends Error {
  constructor(code, message, details = {}) {
    super(`${code}: ${message}`);
    this.name = 'BudgetForecastError';
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details = {}) {
  throw new BudgetForecastError(code, message, details);
}

const SAFE_MAX_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const BPS_FULL = 10000n;
const MS_PER_HOUR = 3600000n;
const MS_PER_DAY = 86400000n;
const INSTANT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/;
const POLICY_FIELDS = Object.freeze(new Set([
  'method', 'rateWindowMs', 'minimumSamples', 'confidenceSampleTarget', 'horizonBps', 'alerts',
]));
const ALERT_FIELDS = Object.freeze(new Set(['id', 'type', 'metric', 'thresholdBps', 'ratioBps', 'severity']));
const ALERT_TYPES = Object.freeze([
  'ratio', 'projected_ratio', 'spent_ratio', 'projected_over_budget', 'spent_over_budget',
  'exhaustion_before_period_end',
]);
const SEVERITIES = Object.freeze(['info', 'warning', 'critical']);
const MAX_ALERT_THRESHOLD_BPS = 1000000;

// ---------------------------------------------------------------------------
// Pure helpers: validation, integer-exact rounding, strict UTC instants
// ---------------------------------------------------------------------------

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function optionalText(value, label, code = 'invalid_record') {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') fail(code, `${label} must be a string`);
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function assertSafeNonNegativeInteger(value, code, label) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail(code, `${label} must be a non-negative safe integer`);
  }
  return value;
}

function roundHalfUpDiv(numerator, denominator) {
  // Exact non-negative BigInt division with round-half-up (0.5 -> 1).
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  return remainder * 2n >= denominator ? quotient + 1n : quotient;
}

function ceilDiv(numerator, denominator) {
  return (numerator + denominator - 1n) / denominator;
}

function bigToSafe(big) {
  if (big > SAFE_MAX_BIGINT || big < -SAFE_MAX_BIGINT) {
    fail('amount_overflow', 'a forecast integer exceeds the safe integer range');
  }
  return Number(big);
}

function bigToSafePositive(big, label) {
  if (big < 0n || big > SAFE_MAX_BIGINT) {
    fail('amount_overflow', `${label} exceeds the non-negative safe integer range`);
  }
  return Number(big);
}

function bpsOrNull(amount, limit) {
  if (limit === 0) return null;
  return bigToSafePositive(roundHalfUpDiv(BigInt(amount) * BPS_FULL, BigInt(limit)), 'ratioBps');
}

// ---------------------------------------------------------------------------
// Strict UTC instants without Date, clocks or implicit timezone/local parsing
// ---------------------------------------------------------------------------

function isLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year, month) {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

// Howard Hinnant's civil-calendar algorithms, integer-only.
function daysFromCivil(year, month, day) {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(days) {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp + (mp < 10 ? 3 : -9);
  const year = y + (month <= 2 ? 1 : 0);
  return { year, month, day };
}

function pad(value, width) {
  return String(value).padStart(width, '0');
}

function maxInstantMs() {
  return daysFromCivil(9999, 12, 31) * 86400000 + 86399999;
}

function formatInstant(ms) {
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > maxInstantMs()) {
    fail('invalid_instant', 'instant is outside the supported UTC range (1970-01-01 .. 9999-12-31)');
  }
  const days = Math.floor(ms / 86400000);
  let rest = ms - days * 86400000;
  const hour = Math.floor(rest / 3600000); rest -= hour * 3600000;
  const minute = Math.floor(rest / 60000); rest -= minute * 60000;
  const second = Math.floor(rest / 1000);
  const millis = rest - second * 1000;
  const { year, month, day } = civilFromDays(days);
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}T${pad(hour, 2)}:${pad(minute, 2)}:${pad(second, 2)}.${pad(millis, 3)}Z`;
}

function parseInstant(value, label, code = 'invalid_instant') {
  if (typeof value !== 'string') fail(code, `${label} must be an ISO-8601 timestamp string with a UTC zone`);
  const text = value.trim();
  const match = INSTANT_PATTERN.exec(text);
  if (!match) fail(code, `${label} must be an ISO-8601 timestamp like 2026-01-01T00:00:00Z`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fraction = match[7] === undefined ? '000' : `${match[7]}000`.slice(0, 3);
  const millis = Number(fraction);
  const zone = match[8];
  if (year < 1970 || year > 9999) fail(code, `${label} year is outside the supported range`);
  if (month < 1 || month > 12) fail(code, `${label} has an invalid month`);
  if (day < 1 || day > daysInMonth(year, month)) fail(code, `${label} has an invalid calendar day`);
  if (hour > 23 || minute > 59 || second > 59) fail(code, `${label} has an invalid time of day`);
  let offsetMinutes = 0;
  if (zone !== 'Z') {
    const offsetHour = Number(zone.slice(1, 3));
    const offsetMinute = Number(zone.slice(4, 6));
    if (offsetHour > 23 || offsetMinute > 59) fail(code, `${label} has an invalid UTC offset`);
    offsetMinutes = (zone[0] === '-' ? -1 : 1) * (offsetHour * 60 + offsetMinute);
  }
  const ms = daysFromCivil(year, month, day) * 86400000
    + hour * 3600000 + minute * 60000 + second * 1000 + millis
    - offsetMinutes * 60000;
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > maxInstantMs()) {
    fail(code, `${label} is outside the supported UTC range (1970-01-01 .. 9999-12-31)`);
  }
  return ms;
}

// ---------------------------------------------------------------------------
// Deep freeze / canonical serialization
// ---------------------------------------------------------------------------

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort(compareText);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

// ---------------------------------------------------------------------------
// Input normalization
// ---------------------------------------------------------------------------

function normalizeBudget(raw) {
  if (!isPlainObject(raw)) fail('invalid_budget', 'budget must be a plain object');
  const unit = raw.unit;
  if (typeof unit !== 'string' || !BUDGET_FORECAST_UNITS.includes(unit)) {
    fail('invalid_unit', `budget.unit must be one of ${BUDGET_FORECAST_UNITS.join(', ')}`);
  }
  const limit = assertSafeNonNegativeInteger(raw.limit, 'invalid_limit', 'budget.limit');

  let currency = null;
  if (unit === 'tokens') {
    currency = null;
  } else {
    if (!isNonEmptyString(raw.currency)) {
      fail('invalid_currency', `budget.currency is required for ${unit} budgets`);
    }
    const normalizedCurrency = raw.currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(normalizedCurrency)) {
      fail('invalid_currency', 'budget.currency must be a three-letter currency code');
    }
    currency = normalizedCurrency;
  }

  const period = isPlainObject(raw.period) ? raw.period : {};
  const startRaw = raw.periodStart ?? period.start ?? period.periodStart;
  const endRaw = raw.periodEnd ?? period.end ?? period.periodEnd;
  if (startRaw === undefined || startRaw === null) fail('invalid_period', 'budget.periodStart is required');
  if (endRaw === undefined || endRaw === null) fail('invalid_period', 'budget.periodEnd is required');
  const periodStartMs = parseInstant(startRaw, 'budget.periodStart', 'invalid_period');
  const periodEndMs = parseInstant(endRaw, 'budget.periodEnd', 'invalid_period');
  if (periodEndMs < periodStartMs) fail('invalid_period', 'budget.periodEnd must not be before budget.periodStart');
  const periodMs = periodEndMs - periodStartMs;
  if (!Number.isSafeInteger(periodMs)) fail('invalid_period', 'budget period exceeds the safe integer range');

  let scopeType = null;
  let scopeId = null;
  if (isPlainObject(raw.scope)) {
    scopeType = raw.scope.type ?? raw.scope.kind ?? null;
    scopeId = raw.scope.id ?? raw.scope.scopeId ?? null;
  } else if (typeof raw.scope === 'string') {
    scopeType = raw.scope;
  } else if (raw.scope !== undefined && raw.scope !== null) {
    fail('invalid_scope', 'budget.scope must be a scope type string or { type, id } object');
  }
  if (scopeType === null) {
    if (raw.projectId !== undefined && raw.projectId !== null) scopeType = 'project';
    else if (raw.workspaceId !== undefined && raw.workspaceId !== null) scopeType = 'workspace';
    else if (raw.accountId !== undefined && raw.accountId !== null) scopeType = 'account';
  }
  if (typeof scopeType !== 'string') fail('invalid_scope', 'budget.scope is required');
  scopeType = scopeType.trim().toLowerCase();
  if (!BUDGET_FORECAST_SCOPE_TYPES.includes(scopeType)) {
    fail('invalid_scope', `budget.scope must be one of ${BUDGET_FORECAST_SCOPE_TYPES.join(', ')}`);
  }
  const workspaceId = optionalText(raw.workspaceId, 'budget.workspaceId', 'invalid_scope');
  const projectId = optionalText(raw.projectId, 'budget.projectId', 'invalid_scope');
  if (scopeId === null) {
    scopeId = raw.scopeId
      ?? (scopeType === 'project' ? projectId : scopeType === 'workspace' ? workspaceId : raw.accountId)
      ?? null;
  }
  if (!isNonEmptyString(scopeId)) fail('invalid_scope', 'budget scope id is required (scopeId / workspaceId / projectId)');

  return {
    id: optionalText(raw.id, 'budget.id', 'invalid_budget'),
    label: optionalText(raw.label, 'budget.label', 'invalid_budget'),
    scope: { type: scopeType, id: scopeId.trim(), workspaceId, projectId },
    limit,
    unit,
    currency,
    periodStartMs,
    periodEndMs,
    periodMs,
  };
}

function normalizeHorizonBps(raw) {
  if (!Array.isArray(raw)) fail('invalid_horizons', 'policy.horizonBps must be an array of basis points');
  let previous = -1;
  return raw.map((value, index) => {
    if (!Number.isSafeInteger(value) || value < 0 || value > 10000) {
      fail('invalid_horizons', `policy.horizonBps[${index}] must be an integer between 0 and 10000`);
    }
    if (value <= previous) {
      fail('invalid_horizons', 'policy.horizonBps must be strictly increasing (no duplicates)');
    }
    previous = value;
    return value;
  });
}

function normalizeAlerts(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) fail('invalid_alerts', 'policy.alerts must be an array');
  const seenIds = new Set();
  return raw.map((entry, index) => {
    if (!isPlainObject(entry)) fail('invalid_alert', `policy.alerts[${index}] must be an object`);
    for (const key of Object.keys(entry)) {
      if (!ALERT_FIELDS.has(key)) fail('invalid_alert', `policy.alerts[${index}] has unknown field "${key}"`);
    }
    const idRaw = entry.id === undefined ? `alert-${index + 1}` : entry.id;
    if (!isNonEmptyString(idRaw)) fail('invalid_alert', `policy.alerts[${index}].id must be a non-empty string`);
    const id = idRaw.trim();
    if (seenIds.has(id)) fail('invalid_alert', `duplicate alert id "${id}"`);
    seenIds.add(id);

    let type = entry.type;
    if (typeof type !== 'string' || !ALERT_TYPES.includes(type)) {
      fail('invalid_alert', `policy.alerts[${index}].type is not supported`);
    }
    let metric = entry.metric ?? null;
    if (type === 'projected_ratio') {
      if (metric !== null && metric !== 'projected') fail('invalid_alert', 'projected_ratio requires metric "projected"');
      type = 'ratio'; metric = 'projected';
    } else if (type === 'spent_ratio') {
      if (metric !== null && metric !== 'spent') fail('invalid_alert', 'spent_ratio requires metric "spent"');
      type = 'ratio'; metric = 'spent';
    }

    let thresholdBps = null;
    if (type === 'ratio') {
      if (metric !== 'projected' && metric !== 'spent') {
        fail('invalid_alert', `policy.alerts[${index}].metric must be "projected" or "spent" for ratio alerts`);
      }
      if (entry.thresholdBps !== undefined && entry.ratioBps !== undefined
        && entry.thresholdBps !== entry.ratioBps) {
        fail('invalid_alert', `policy.alerts[${index}] thresholdBps and ratioBps disagree`);
      }
      const rawThreshold = entry.thresholdBps ?? entry.ratioBps;
      if (rawThreshold === undefined || rawThreshold === null) {
        fail('invalid_alert', `policy.alerts[${index}] ratio alert needs thresholdBps`);
      }
      if (!Number.isSafeInteger(rawThreshold) || rawThreshold < 0 || rawThreshold > MAX_ALERT_THRESHOLD_BPS) {
        fail('invalid_alert', `policy.alerts[${index}].thresholdBps must be an integer 0..${MAX_ALERT_THRESHOLD_BPS}`);
      }
      thresholdBps = rawThreshold;
    } else if (entry.metric !== undefined || entry.thresholdBps !== undefined || entry.ratioBps !== undefined) {
      fail('invalid_alert', `policy.alerts[${index}].${type} does not accept metric/threshold fields`);
    }

    const severity = entry.severity === undefined ? 'warning' : entry.severity;
    if (typeof severity !== 'string' || !SEVERITIES.includes(severity)) {
      fail('invalid_alert', `policy.alerts[${index}].severity must be one of ${SEVERITIES.join(', ')}`);
    }
    return { id, type, severity, metric, thresholdBps };
  });
}

function normalizePolicy(raw) {
  if (raw === undefined || raw === null) raw = {};
  if (!isPlainObject(raw)) fail('invalid_policy', 'policy must be a plain object');
  for (const key of Object.keys(raw)) {
    if (!POLICY_FIELDS.has(key)) fail('invalid_policy', `unknown policy field "${key}"`);
  }
  const method = raw.method === undefined ? 'elapsed_average' : raw.method;
  if (typeof method !== 'string' || !BUDGET_FORECAST_METHODS.includes(method)) {
    fail('invalid_method', `policy.method must be one of ${BUDGET_FORECAST_METHODS.join(', ')}`);
  }

  let rateWindowMs = null;
  if (raw.rateWindowMs !== undefined && raw.rateWindowMs !== null) {
    if (!Number.isSafeInteger(raw.rateWindowMs) || raw.rateWindowMs <= 0) {
      fail('invalid_rate_window', 'policy.rateWindowMs must be a positive safe integer (milliseconds)');
    }
    rateWindowMs = raw.rateWindowMs;
  }
  if (method === 'recent_window' && rateWindowMs === null) {
    fail('invalid_rate_window', 'policy.rateWindowMs is required for the recent_window method');
  }

  const minimumSamples = raw.minimumSamples === undefined ? 1 : raw.minimumSamples;
  if (!Number.isSafeInteger(minimumSamples) || minimumSamples < 1) {
    fail('invalid_policy', 'policy.minimumSamples must be a positive safe integer');
  }
  const confidenceSampleTarget = raw.confidenceSampleTarget === undefined ? 5 : raw.confidenceSampleTarget;
  if (!Number.isSafeInteger(confidenceSampleTarget) || confidenceSampleTarget < 1) {
    fail('invalid_policy', 'policy.confidenceSampleTarget must be a positive safe integer');
  }
  const horizonBps = raw.horizonBps === undefined
    ? [...BUDGET_FORECAST_DEFAULT_HORIZON_BPS]
    : normalizeHorizonBps(raw.horizonBps);
  const alerts = normalizeAlerts(raw.alerts);
  return { method, rateWindowMs, minimumSamples, confidenceSampleTarget, horizonBps, alerts };
}

function normalizeRecord(raw, index, ctx) {
  const where = `records[${index}]`;
  if (!isPlainObject(raw)) fail('invalid_record', `${where} must be a plain object`);
  let id = null;
  if (raw.id !== undefined && raw.id !== null) {
    if (!isNonEmptyString(raw.id)) fail('invalid_record_id', `${where}.id must be a non-empty string`);
    id = raw.id.trim();
  }
  let timestampMs = null;
  const timestampRaw = raw.timestamp ?? raw.at ?? raw.recordedAt;
  if (timestampRaw !== undefined && timestampRaw !== null) {
    timestampMs = parseInstant(timestampRaw, `${where}.timestamp`, 'invalid_instant');
  }

  let provenance = null;
  if (raw.provenance !== undefined && raw.provenance !== null) {
    if (typeof raw.provenance !== 'string') fail('invalid_provenance', `${where}.provenance must be a string`);
    const normalized = raw.provenance.trim().toLowerCase();
    if (!['measured', 'estimated', 'unavailable'].includes(normalized)) {
      fail('invalid_provenance', `${where}.provenance must be measured, estimated or unavailable`);
    }
    provenance = normalized;
  }
  if (raw.measured === true || raw.providerReported === true) {
    if (provenance !== null && provenance !== 'measured') {
      fail('invalid_provenance', `${where} conflicts with its measured/providerReported flag`);
    }
    provenance = 'measured';
  } else if (raw.measured === false) {
    if (provenance === 'measured') fail('invalid_provenance', `${where} conflicts with measured:false`);
    if (provenance === null) provenance = 'unspecified';
  }
  if (provenance === null) provenance = 'unspecified';

  const presentUnitFields = BUDGET_FORECAST_UNITS.filter((unit) => raw[unit] !== undefined && raw[unit] !== null);
  if (presentUnitFields.length > 0 && (presentUnitFields.length > 1 || presentUnitFields[0] !== ctx.unit)) {
    fail('unit_mismatch', `${where} must carry only ${ctx.unit} amounts (found ${presentUnitFields.join(', ')})`);
  }

  let currency = null;
  if (ctx.currency !== null) {
    if (raw.currency !== undefined && raw.currency !== null) {
      if (typeof raw.currency !== 'string' || raw.currency.trim().toUpperCase() !== ctx.currency) {
        fail('currency_mismatch', `${where}.currency does not match budget.currency ${ctx.currency}; no conversion is performed`);
      }
      currency = ctx.currency;
    } else if (provenance === 'measured') {
      fail('currency_mismatch', `${where}.currency is required for measured cost records`);
    }
  }

  let amount = null;
  if (provenance === 'measured') {
    const rawAmount = raw[ctx.unit];
    if (typeof rawAmount !== 'number' || !Number.isSafeInteger(rawAmount) || rawAmount < 0) {
      fail('invalid_amount', `${where}.${ctx.unit} must be a non-negative safe integer for measured records`);
    }
    amount = rawAmount;
  }

  const category = optionalText(raw.category, `${where}.category`);
  const model = optionalText(raw.model, `${where}.model`);
  const provider = optionalText(raw.provider, `${where}.provider`);
  const taskId = optionalText(raw.taskId, `${where}.taskId`);

  let costBehavior = null;
  if (raw.costBehavior !== undefined && raw.costBehavior !== null) {
    if (typeof raw.costBehavior !== 'string') fail('invalid_cost_behavior', `${where}.costBehavior must be a string`);
    const normalized = raw.costBehavior.trim().toLowerCase();
    if (!BUDGET_FORECAST_COST_BEHAVIORS.includes(normalized)) {
      fail('invalid_cost_behavior', `${where}.costBehavior must be fixed, recurring or variable`);
    }
    costBehavior = normalized;
  }

  return { id, timestampMs, provenance, amount, currency, category, model, provider, taskId, costBehavior };
}

// Dedupe supplied ids deterministically: for one id, keep the earliest
// timestamp; ties keep the lexicographically smallest canonical payload. This
// is order-independent; conflicting copies raise a counted warning.
function dedupeRecords(records) {
  const groups = new Map();
  const unique = [];
  for (const record of records) {
    if (record.id === null) { unique.push(record); continue; }
    if (!groups.has(record.id)) groups.set(record.id, []);
    groups.get(record.id).push(record);
  }
  let conflictingIdGroups = 0;
  let identicalIdDuplicates = 0;
  for (const group of groups.values()) {
    if (group.length === 1) { unique.push(group[0]); continue; }
    const decorated = group.map((record) => ({ record, canonical: stableStringify(record) }));
    decorated.sort((a, b) => {
      const left = a.record.timestampMs === null ? -1 : a.record.timestampMs;
      const right = b.record.timestampMs === null ? -1 : b.record.timestampMs;
      if (left !== right) return left - right;
      return compareText(a.canonical, b.canonical);
    });
    const distinct = new Set(decorated.map((item) => item.canonical));
    if (distinct.size > 1) conflictingIdGroups += 1;
    else identicalIdDuplicates += group.length - 1;
    unique.push(decorated[0].record);
  }
  unique.sort((a, b) => {
    const left = a.timestampMs === null ? -1 : a.timestampMs;
    const right = b.timestampMs === null ? -1 : b.timestampMs;
    if (left !== right) return left - right;
    return compareText(stableStringify(a), stableStringify(b));
  });
  return {
    unique,
    duplicatesRemoved: records.length - unique.length,
    conflictingIdGroups,
    identicalIdDuplicates,
  };
}

// ---------------------------------------------------------------------------
// Aggregation helpers
// ---------------------------------------------------------------------------

function groupBreakdown(records, keyOf, fallbackKey, totalSpentBig) {
  const buckets = new Map();
  for (const record of records) {
    const key = keyOf(record) ?? fallbackKey;
    if (!buckets.has(key)) buckets.set(key, { key, amountBig: 0n, records: 0 });
    const bucket = buckets.get(key);
    bucket.amountBig += BigInt(record.amount);
    bucket.records += 1;
  }
  return [...buckets.values()]
    .map((bucket) => ({
      key: bucket.key,
      amount: bigToSafePositive(bucket.amountBig, 'breakdown amount'),
      records: bucket.records,
      shareBps: totalSpentBig === 0n
        ? 0
        : bigToSafePositive(roundHalfUpDiv(bucket.amountBig * BPS_FULL, totalSpentBig), 'breakdown shareBps'),
    }))
    .sort((a, b) => (b.amount - a.amount) || compareText(a.key, b.key));
}

function buildConfidence(rateRecords, elapsedMs, nowMs, sampleTarget) {
  const sampleCount = rateRecords.length;
  let firstAt = rateRecords[0].timestampMs;
  let lastAt = rateRecords[0].timestampMs;
  for (const record of rateRecords) {
    if (record.timestampMs < firstAt) firstAt = record.timestampMs;
    if (record.timestampMs > lastAt) lastAt = record.timestampMs;
  }
  const observedSpanMs = lastAt - firstAt;
  const lastRecordAgeMs = nowMs - lastAt;
  const sampleScoreBps = Math.min(10000, Number(roundHalfUpDiv(BigInt(sampleCount) * BPS_FULL, BigInt(sampleTarget))));
  const coverageScoreBps = elapsedMs > 0
    ? Math.min(10000, Number(roundHalfUpDiv(BigInt(observedSpanMs) * BPS_FULL, BigInt(elapsedMs))))
    : 0;
  const recencyPenaltyBps = elapsedMs > 0
    ? Number(roundHalfUpDiv(BigInt(Math.max(0, lastRecordAgeMs)) * BPS_FULL, BigInt(elapsedMs)))
    : 10000;
  const recencyScoreBps = Math.max(0, 10000 - Math.min(10000, recencyPenaltyBps));
  const weighted = BigInt(sampleScoreBps) * 50n + BigInt(coverageScoreBps) * 30n + BigInt(recencyScoreBps) * 20n;
  const score = Number(roundHalfUpDiv(weighted, BPS_FULL));
  const level = score >= 70 ? 'high' : score >= 40 ? 'medium' : 'low';
  const drivers = [];
  if (sampleScoreBps < 10000) drivers.push('sample_count_below_target');
  if (coverageScoreBps < 5000) drivers.push('sparse_record_coverage');
  if (recencyScoreBps < 5000) drivers.push('last_record_stale');
  return {
    heuristic: true,
    level,
    score,
    sampleCount,
    sampleTarget,
    sampleScoreBps,
    coverageScoreBps,
    recencyScoreBps,
    observedSpanMs,
    lastRecordAgeMs,
    drivers,
  };
}

function evaluateAlerts(alerts, context) {
  const evaluated = alerts.map((alert) => {
    let evaluatedFlag = false;
    let triggered = false;
    let value = null;
    if (alert.type === 'ratio') {
      value = alert.metric === 'projected' ? context.projected : context.totalSpent;
      evaluatedFlag = value !== null;
      if (evaluatedFlag) {
        if (context.limit === 0) triggered = value > 0;
        else triggered = BigInt(value) * BPS_FULL >= BigInt(alert.thresholdBps) * BigInt(context.limit);
      }
      return {
        id: alert.id,
        type: alert.type,
        severity: alert.severity,
        evaluated: evaluatedFlag,
        triggered,
        metric: alert.metric,
        thresholdBps: alert.thresholdBps,
        value,
        ratioBps: value === null ? null : bpsOrNull(value, context.limit),
      };
    }
    if (alert.type === 'projected_over_budget' || alert.type === 'spent_over_budget') {
      value = alert.type === 'projected_over_budget' ? context.projected : context.totalSpent;
      evaluatedFlag = value !== null;
      triggered = evaluatedFlag && value > context.limit;
      return {
        id: alert.id,
        type: alert.type,
        severity: alert.severity,
        evaluated: evaluatedFlag,
        triggered,
        value,
        limit: context.limit,
      };
    }
    // exhaustion_before_period_end
    evaluatedFlag = context.status === 'ok' && context.remainingMs > 0 && context.timeToExhaustionMs !== null;
    triggered = evaluatedFlag && context.timeToExhaustionMs <= context.remainingMs;
    return {
      id: alert.id,
      type: alert.type,
      severity: alert.severity,
      evaluated: evaluatedFlag,
      triggered,
      timeToExhaustionMs: context.timeToExhaustionMs,
      remainingMs: context.remainingMs,
    };
  });
  const triggered = evaluated.filter((entry) => entry.triggered);
  return {
    advisoryOnly: true,
    count: alerts.length,
    triggeredCount: triggered.length,
    triggeredIds: triggered.map((entry) => entry.id),
    evaluated,
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Pure, deterministic advisory budget forecast. Never mutates its input and
 * returns a deeply frozen report. See the module header for the full contract.
 */
export function forecastBudget(input) {
  if (!isPlainObject(input)) fail('invalid_input', 'forecastBudget expects one plain object argument');
  if (input.now === undefined || input.now === null) fail('invalid_now', 'now is required and must be explicit');
  const nowMs = parseInstant(input.now, 'now', 'invalid_now');
  if (input.budget === undefined || input.budget === null) fail('invalid_budget', 'budget is required');
  const budget = normalizeBudget(input.budget);
  const policy = normalizePolicy(input.policy);
  if (!Array.isArray(input.records)) fail('invalid_records', 'records must be an array');
  const normalizedRecords = input.records.map((record, index) => normalizeRecord(record, index, {
    unit: budget.unit,
    currency: budget.currency,
  }));

  const dedupe = dedupeRecords(normalizedRecords);
  const uniqueRecords = dedupe.unique;

  const includedRecords = [];
  const excluded = {
    duplicatesRemoved: dedupe.duplicatesRemoved,
    conflictingDuplicateIds: dedupe.conflictingIdGroups,
    undated: 0,
    beforePeriod: 0,
    atOrAfterPeriodEnd: 0,
    afterNow: 0,
    estimated: 0,
    unavailable: 0,
    unspecified: 0,
  };
  for (const record of uniqueRecords) {
    if (record.timestampMs === null) { excluded.undated += 1; continue; }
    if (record.timestampMs < budget.periodStartMs) { excluded.beforePeriod += 1; continue; }
    if (record.timestampMs >= budget.periodEndMs) { excluded.atOrAfterPeriodEnd += 1; continue; }
    if (record.timestampMs > nowMs) { excluded.afterNow += 1; continue; }
    includedRecords.push(record);
  }
  const byProvenance = { measured: 0, estimated: 0, unavailable: 0, unspecified: 0 };
  for (const record of includedRecords) byProvenance[record.provenance] += 1;
  excluded.estimated = byProvenance.estimated;
  excluded.unavailable = byProvenance.unavailable;
  excluded.unspecified = byProvenance.unspecified;

  const measuredRecords = includedRecords.filter((record) => record.provenance === 'measured');
  const totalSpentBig = measuredRecords.reduce((sum, record) => sum + BigInt(record.amount), 0n);
  const totalSpent = bigToSafePositive(totalSpentBig, 'totalSpent');
  const limitBig = BigInt(budget.limit);
  const remainingBudget = bigToSafe(limitBig - totalSpentBig);
  const usedRatioBps = bpsOrNull(totalSpent, budget.limit);

  const elapsedMs = Math.max(0, Math.min(nowMs, budget.periodEndMs) - budget.periodStartMs);
  const remainingMs = Math.max(0, budget.periodEndMs - Math.max(nowMs, budget.periodStartMs));
  const periodStarted = nowMs >= budget.periodStartMs;
  const periodExpired = nowMs >= budget.periodEndMs;
  const elapsedRatioBps = budget.periodMs > 0
    ? bigToSafePositive(roundHalfUpDiv(BigInt(elapsedMs) * BPS_FULL, BigInt(budget.periodMs)), 'elapsedRatioBps')
    : null;

  // Decide status and compute the burn-rate window from actual measured data.
  let status;
  const reasons = [];
  let burn = null;
  let rateRecords = [];
  let rateAmountBig = 0n;
  let rateWindowStartMs = null;
  let rateWindowEndMs = null;
  let windowMs = 0;

  if (budget.periodMs === 0) {
    status = 'empty_period';
    reasons.push('empty_period');
  } else if (nowMs < budget.periodStartMs) {
    status = 'insufficient_data';
    reasons.push('period_not_started');
  } else if (measuredRecords.length === 0) {
    status = 'insufficient_data';
    reasons.push('no_measured_records');
  } else if (nowMs === budget.periodStartMs) {
    status = 'insufficient_data';
    reasons.push('zero_elapsed_time');
  } else {
    const effectiveNowMs = Math.min(nowMs, budget.periodEndMs);
    rateWindowStartMs = policy.method === 'recent_window'
      ? Math.max(budget.periodStartMs, effectiveNowMs - policy.rateWindowMs)
      : budget.periodStartMs;
    rateWindowEndMs = effectiveNowMs;
    windowMs = rateWindowEndMs - rateWindowStartMs;
    rateRecords = measuredRecords.filter((record) => record.timestampMs >= rateWindowStartMs && record.timestampMs <= rateWindowEndMs);
    rateAmountBig = rateRecords.reduce((sum, record) => sum + BigInt(record.amount), 0n);
    if (windowMs > 0 && rateRecords.length > 0) {
      const spend = bigToSafePositive(rateAmountBig, 'burnRate.spend');
      burn = {
        method: policy.method,
        windowStart: formatInstant(rateWindowStartMs),
        windowEnd: formatInstant(rateWindowEndMs),
        windowMs,
        spend,
        sampleCount: rateRecords.length,
        amountPerHour: bigToSafePositive(roundHalfUpDiv(rateAmountBig * MS_PER_HOUR, BigInt(windowMs)), 'burnRate.amountPerHour'),
        amountPerDay: bigToSafePositive(roundHalfUpDiv(rateAmountBig * MS_PER_DAY, BigInt(windowMs)), 'burnRate.amountPerDay'),
      };
    }
    if (periodExpired) {
      status = 'period_ended';
    } else if (rateRecords.length === 0) {
      status = 'insufficient_data';
      reasons.push('no_records_in_rate_window');
    } else if (rateRecords.length < policy.minimumSamples) {
      status = 'insufficient_data';
      reasons.push('insufficient_samples');
    } else {
      status = 'ok';
    }
  }

  const hasProjection = status === 'ok' || status === 'period_ended';
  let projectedPeriodEndSpend = null;
  let projectedRemainingBudget = null;
  let projectedOverBudget = null;
  let projectedOverBudgetAmount = null;
  let projectedUnderBudgetAmount = null;
  let projectedOverUnder = null;
  let projectedRatioBps = null;
  let timeToExhaustionMs = null;
  let timeToExhaustionAt = null;
  let timeToExhaustionReason = 'no_forecast';
  let exhaustsBeforePeriodEnd = null;
  let confidence = null;
  let horizons = [];

  if (hasProjection) {
    if (status === 'ok') {
      projectedPeriodEndSpend = bigToSafePositive(
        totalSpentBig + roundHalfUpDiv(rateAmountBig * BigInt(remainingMs), BigInt(windowMs)),
        'projectedPeriodEndSpend',
      );
    } else {
      // The period has ended: the period-end amount is the final measured actual.
      projectedPeriodEndSpend = totalSpent;
    }
    const projectedBig = BigInt(projectedPeriodEndSpend);
    projectedRemainingBudget = bigToSafe(limitBig - projectedBig);
    projectedOverBudget = projectedPeriodEndSpend > budget.limit;
    projectedOverBudgetAmount = bigToSafePositive(projectedBig > limitBig ? projectedBig - limitBig : 0n, 'projectedOverBudgetAmount');
    projectedUnderBudgetAmount = bigToSafePositive(projectedBig < limitBig ? limitBig - projectedBig : 0n, 'projectedUnderBudgetAmount');
    projectedOverUnder = bigToSafe(projectedBig - limitBig);
    projectedRatioBps = bpsOrNull(projectedPeriodEndSpend, budget.limit);

    if (status === 'ok') {
      if (totalSpent >= budget.limit) {
        timeToExhaustionMs = 0;
        timeToExhaustionAt = formatInstant(nowMs);
        timeToExhaustionReason = null;
        exhaustsBeforePeriodEnd = true;
      } else if (rateAmountBig === 0n) {
        timeToExhaustionReason = 'zero_burn_rate';
      } else {
        timeToExhaustionMs = bigToSafePositive(
          ceilDiv((limitBig - totalSpentBig) * BigInt(windowMs), rateAmountBig),
          'timeToExhaustionMs',
        );
        timeToExhaustionAt = nowMs + timeToExhaustionMs <= maxInstantMs()
          ? formatInstant(nowMs + timeToExhaustionMs)
          : null;
        timeToExhaustionReason = null;
        exhaustsBeforePeriodEnd = timeToExhaustionMs <= remainingMs;
      }
      confidence = buildConfidence(rateRecords, elapsedMs, nowMs, policy.confidenceSampleTarget);
      horizons = policy.horizonBps.map((fractionBps) => {
        const offsetMs = Number(roundHalfUpDiv(BigInt(remainingMs) * BigInt(fractionBps), BPS_FULL));
        const projectedAtBig = totalSpentBig + roundHalfUpDiv(rateAmountBig * BigInt(offsetMs), BigInt(windowMs));
        const projectedAt = bigToSafePositive(projectedAtBig, 'horizon projectedSpend');
        return {
          fractionBps,
          at: formatInstant(nowMs + offsetMs),
          offsetMs,
          projectedSpend: projectedAt,
          projectedOverBudget: projectedAt > budget.limit,
          projectedRemainingBudget: bigToSafe(limitBig - projectedAtBig),
        };
      });
    } else {
      timeToExhaustionReason = 'period_ended';
    }
  } else if (status === 'empty_period' || status === 'insufficient_data') {
    timeToExhaustionReason = 'no_forecast';
  }

  const categories = groupBreakdown(measuredRecords, (record) => record.category, 'uncategorized', totalSpentBig);
  const breakdowns = {
    category: categories,
    model: groupBreakdown(measuredRecords, (record) => record.model, 'unattributed', totalSpentBig),
    provider: groupBreakdown(measuredRecords, (record) => record.provider, 'unattributed', totalSpentBig),
    taskId: groupBreakdown(measuredRecords, (record) => record.taskId, 'unattributed', totalSpentBig),
  };

  const explicitBehaviorRecords = measuredRecords.filter((record) => record.costBehavior !== null).length;
  const costBehavior = {
    explicit: explicitBehaviorRecords > 0,
    inferred: false,
    complete: measuredRecords.length > 0 && explicitBehaviorRecords === measuredRecords.length,
    explicitRecords: explicitBehaviorRecords,
    unspecifiedRecords: measuredRecords.length - explicitBehaviorRecords,
    breakdown: explicitBehaviorRecords > 0
      ? groupBreakdown(measuredRecords, (record) => record.costBehavior, 'unspecified', totalSpentBig)
      : null,
  };

  const alertResults = evaluateAlerts(policy.alerts, {
    status,
    limit: budget.limit,
    totalSpent,
    projected: projectedPeriodEndSpend,
    timeToExhaustionMs,
    remainingMs,
  });

  const warnings = [];
  if (excluded.conflictingDuplicateIds > 0) warnings.push('duplicate_id_conflict');
  if (excluded.undated > 0) warnings.push('undated_records_excluded');
  if (excluded.beforePeriod > 0 || excluded.atOrAfterPeriodEnd > 0 || excluded.afterNow > 0) {
    warnings.push('out_of_window_records_excluded');
  }
  if (excluded.estimated > 0 || excluded.unavailable > 0 || excluded.unspecified > 0) {
    warnings.push('non_measured_records_excluded');
  }

  const report = {
    schema: BUDGET_FORECAST_SCHEMA,
    advisoryOnly: true,
    sideEffects: false,
    enforcement: 'none',
    automaticActions: [],
    status,
    reasons,
    warnings,
    method: policy.method,
    rounding: 'half_up',
    unit: budget.unit,
    currency: budget.currency,
    now: formatInstant(nowMs),
    budget: {
      id: budget.id,
      label: budget.label,
      scope: budget.scope,
      limit: budget.limit,
      unit: budget.unit,
      currency: budget.currency,
      periodStart: formatInstant(budget.periodStartMs),
      periodEnd: formatInstant(budget.periodEndMs),
    },
    period: {
      start: formatInstant(budget.periodStartMs),
      end: formatInstant(budget.periodEndMs),
      now: formatInstant(nowMs),
      periodMs: budget.periodMs,
      elapsedMs,
      remainingMs,
      elapsedRatioBps,
      started: periodStarted,
      expired: periodExpired,
    },
    totalSpent,
    includedRecords: measuredRecords.length,
    remainingBudget,
    usedRatioBps,
    projectedPeriodEndSpend,
    projectedRemainingBudget,
    projectedRatioBps,
    projectedOverBudget,
    projectedOverBudgetAmount,
    projectedUnderBudgetAmount,
    projectedOverUnder,
    budgetExhausted: totalSpent >= budget.limit,
    timeToExhaustionMs,
    timeToExhaustionAt,
    timeToExhaustionReason,
    exhaustsBeforePeriodEnd,
    confidence,
    horizons,
    burnRate: hasProjection ? burn : null,
    categories,
    breakdowns,
    costBehavior,
    alerts: alertResults,
    counts: {
      inputRecords: input.records.length,
      uniqueRecords: uniqueRecords.length,
      includedRecords: includedRecords.length,
      includedMeasuredRecords: measuredRecords.length,
      rateSampleRecords: rateRecords.length,
      byProvenanceInWindow: byProvenance,
    },
    excluded,
    methodology: {
      burnRateMethod: policy.method,
      projection: status === 'ok' ? 'linear_to_period_end' : status === 'period_ended' ? 'final_actual' : 'none',
      rounding: 'half_up',
      periodBoundary: '[periodStart, periodEnd) UTC; timestamp <= now',
      rateWindowStart: rateWindowStartMs === null ? null : formatInstant(rateWindowStartMs),
      rateWindowEnd: rateWindowEndMs === null ? null : formatInstant(rateWindowEndMs),
      rateWindowMs: windowMs > 0 ? windowMs : null,
      formula: 'projectedPeriodEndSpend = totalSpent + round_half_up(totalSpentInRateWindow * remainingMs / rateWindowMs)',
      confidenceFormula: 'score = round((50*sampleScoreBps + 30*coverageScoreBps + 20*recencyScoreBps) / 10000)',
      costBehavior: 'explicit record.costBehavior only; never inferred',
      currencyConversion: 'none',
      priceLookup: 'none',
    },
    limitations: BUDGET_FORECAST_LIMITATIONS,
  };

  return deepFreeze(report);
}
