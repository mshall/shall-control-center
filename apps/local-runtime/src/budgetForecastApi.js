// W842 WIRE-BUDGET-FORECAST-API — owner-only, read-only budget forecast view
// over the ACTIVE stored budget authority.
//
// The pure forecast contract lives in
// packages/shall-product/src/budgetForecast.js (`forecastBudget`, schema
// shall.budgetForecast.v1). This module is only the HTTP/authority seam:
//   * strict bounded query parsing, one GET route, no-store;
//   * reads the ONE active spending authority — the unified SpendingAuthority
//     state when SHALL_V7_UNIFIED_SPENDING is enabled, otherwise the legacy v7
//     BudgetLedger already loaded by v7Runtime. The two ledgers are never
//     combined;
//   * maps REAL stored effective budget limits + real recorded ledger usage
//     rows into the pure module's inputs, with an explicit provenance/unit
//     mapping. It never invents a limit, price, rate, currency conversion or
//     usage amount;
//   * returns per-budget / per-metric pure `forecastBudget` results for the
//     budget's current daily|monthly window (containing server `now`), plus
//     explicit availability, unsupported-unit reasons, counts and notes.
//
// Hard boundaries:
//  - SELECT/read only. No provider call, network, filesystem, timer or write.
//  - Owner-only (central auth gate + handler recheck) and project-cost authz
//    via the caller-supplied authorizeProject predicate, mirroring the
//    adjacent token-accounting route. Signed-out -> 401 at the auth gate;
//    signed-in non-owner -> 403 authz/route-not-wired.
//  - `projectId` is required. Every usage row counted must carry
//    scope.projectId === that project; budgets are limited to nodes whose
//    scope covers the project. Other projects' rows are never read into a
//    forecast, so a shared ancestor cap is shown only as a project slice.
//  - Units: cost limits map to `costCents` only when the authority currency
//    has exactly two minor-unit digits (USD by default). `tokens` limits map
//    to tokens. timeMs has no budgetForecast unit and is reported unsupported.
//    No unit is converted into another and no currency is converted.
//  - Only ledger usage kind `measured` contributes to totals. `estimated`
//    is passed as estimated provenance and excluded by the pure module;
//    `unknown`/`unpriced` are passed as unavailable provenance and excluded;
//    `included` (subscription-covered, amount 0) is left out of the spend
//    records; a resolved unknown is represented only by its resolution entry.
//  - No enforcement: alerts are fixed advisory thresholds; nothing reserves,
//    blocks or writes to any ledger.
import {
  forecastBudget,
  BUDGET_FORECAST_LIMITATIONS,
} from '../../../packages/shall-product/src/budgetForecast.js';
import {
  BUDGET_SCOPE_ID_KEYS,
  currencyMinorDigits,
  localBudgetWindowKeys,
} from '../../../packages/shall-product/src/budgetLedger.js';

export const BUDGET_FORECAST_API_SCHEMA = 'shall.budgetForecast.api.v1';
export const BUDGET_FORECAST_ROUTE_PATH = '/api/v1/v7/budget/forecast';
export const BUDGET_FORECAST_QUERY_KEYS = Object.freeze([
  'projectId', 'window', 'method', 'rateWindowMs', 'minimumSamples', 'confidenceSampleTarget', 'budgetId',
]);
export const BUDGET_FORECAST_MAX_PROJECT_ID_LENGTH = 200;
export const BUDGET_FORECAST_MAX_BUDGET_ID_LENGTH = 120;
export const BUDGET_FORECAST_MAX_BUDGETS = 100;
export const BUDGET_FORECAST_MAX_FORECASTS = 256;
export const BUDGET_FORECAST_MAX_RATE_WINDOW_MS = 366 * 24 * 60 * 60 * 1000;
export const BUDGET_FORECAST_MAX_SAMPLES = 100;
// Upper bound on (usage view rows) summed across the distinct pure
// forecastBudget evaluations of one request. Budgets that share the same
// scope + period + unit + currency share one pure evaluation, so the common
// "many budgets over one ledger" case stays far below this bound. The bound
// only exists for pathological inputs (e.g. many distinct reset timezones)
// and is reported honestly through source.truncated when it is reached.
export const BUDGET_FORECAST_MAX_USAGE_EVALUATIONS = 200_000;
export const BUDGET_FORECAST_DEFAULT_ALERTS = Object.freeze([
  Object.freeze({ id: 'spent-ratio-80', type: 'ratio', metric: 'spent', thresholdBps: 8000, severity: 'warning' }),
  Object.freeze({ id: 'projected-ratio-100', type: 'ratio', metric: 'projected', thresholdBps: 10000, severity: 'warning' }),
  Object.freeze({ id: 'projected-over-budget', type: 'projected_over_budget', severity: 'critical' }),
  Object.freeze({ id: 'spent-over-budget', type: 'spent_over_budget', severity: 'critical' }),
  Object.freeze({ id: 'exhaustion-before-period-end', type: 'exhaustion_before_period_end', severity: 'warning' }),
]);

export const BUDGET_FORECAST_ERROR_CODES = Object.freeze({
  invalidQuery: 'budget_forecast/invalid_query',
  projectRequired: 'budget_forecast/project_required',
  projectNotFound: 'budget_forecast/project_not_found',
  sourceUnavailable: 'budget_forecast/source_unavailable',
  clockUnavailable: 'budget_forecast/clock_unavailable',
  unavailable: 'budget_forecast/unavailable',
});

export const BUDGET_FORECAST_API_LIMITATIONS = Object.freeze([
  'Read-only owner route (central auth gate + handler recheck, project cost authorization) over the locally stored ACTIVE budget authority; no provider API, network, pricing/rate lookup or write is performed.',
  'Only the active authority is read: unified SpendingAuthority state when SHALL_V7_UNIFIED_SPENDING is enabled, otherwise the legacy v7.runtime budget ledger. The two ledgers are never combined and no duplicate cost ledger is reconciled or merged here.',
  'Every forecast is a project slice: only usage rows whose scope.projectId equals the requested project are counted, and only budgets whose scope covers that project are shown. A shared account/workspace (or broader) cap can be exhausted earlier by other projects whose usage is intentionally not included.',
  'Ledger scope matching is preserved: legacy limit scope key/value must appear on the usage row (BudgetLedger scopeCovers semantics), and a unified budget matches every key in its contiguous hierarchy path. Usage rows lacking the matching scope are not counted for that budget.',
  'Limits are the stored effective caps only (hierarchy min minus reserved headroom). No cap is synthesized: no budget -> availability no_budget with zero forecasts, never a default limit.',
  'Cost limits map to costCents only when the authority currency has 2 minor-unit digits (USD by default); other currencies are reported unsupported rather than rounded or converted. Token limits map to tokens; timeMs budgets have no budgetForecast unit and are reported unsupported.',
  'Forecast periods are the stored budget window containing server now in the budget resetTimezone, expressed as exact UTC instants: daily [local day start, next local day start) or monthly [local month start, next local month start). budgetForecast includes records at periodStart and excludes periodEnd.',
  'Only ledger usage kind measured contributes to totals. estimated is passed as estimated provenance and excluded by budgetForecast; unknown/unpriced are passed as unavailable provenance and excluded; included (subscription-covered, amount 0) is left out; a resolved unknown is represented only by its measured resolution entry. A measured-only total can therefore be lower than a ledger or authority usage snapshot that also counts estimated (or other) kinds.',
  'Ledger usage has no model/provider columns: those breakdowns are unattributed. category and scope.taskId (when present) are the only attribution carried; costBehavior is never inferred.',
  'A budget node\'s effective limits may include caps inherited or clamped from ancestor budget nodes; forecasts are per stored budget node and metric using those effective values. They are not a synthesized project-wide cap and different nodes must not be summed.',
  'This view does not merge the outcome-economics resource_usage ledger or any other cost ledger; duplicate cost ledgers remain a known gap and are not reconciled here.',
  'The response is bounded: at most 100 applicable budget nodes and 256 forecast items are evaluated; source.truncated is true when more exist.',
  'Usage is projected once per project scope and the pure forecastBudget module runs once per distinct (records, period, unit, currency) basis; other budgets on the same basis reuse that pure report and only their identity/limit-dependent fields are derived from it. Total forecast usage-row evaluations are capped at 200,000 per request; reaching the cap omits the remaining forecasts, sets source.truncated=true and reports the reason, never a partial spend total.',
  'Alerts are fixed advisory thresholds (spent >= 80% warning, projected >= 100% warning, projected/spent over budget critical, exhaustion before period end warning); they report only and never reserve, stop or enforce.',
]);

// Local mirror of the pure budgetForecast supported units -> ledger metric.
// `unit: null` means the stored metric cannot be expressed as a
// budgetForecast unit (timeMs has no unit in the pure module).
const METRIC_SPECS = Object.freeze([
  Object.freeze({ metric: 'dailyMinor', window: 'daily', unit: 'costCents', headroom: 'reservedHeadroomMinor' }),
  Object.freeze({ metric: 'monthlyMinor', window: 'monthly', unit: 'costCents', headroom: 'reservedHeadroomMinor' }),
  Object.freeze({ metric: 'dailyTokens', window: 'daily', unit: 'tokens', headroom: 'reservedHeadroomTokens' }),
  Object.freeze({ metric: 'monthlyTokens', window: 'monthly', unit: 'tokens', headroom: 'reservedHeadroomTokens' }),
  Object.freeze({ metric: 'dailyTimeMs', window: 'daily', unit: null, headroom: 'reservedHeadroomTimeMs' }),
  Object.freeze({ metric: 'monthlyTimeMs', window: 'monthly', unit: null, headroom: 'reservedHeadroomTimeMs' }),
]);

const SPENDING_SCOPE_ORDER = Object.freeze([
  'accountId', 'workspaceId', 'projectId', 'teamId', 'providerId', 'taskId', 'overnightSessionId',
]);
const SPENDING_SCOPE_TYPES = Object.freeze([
  'account', 'workspace', 'project', 'team', 'provider', 'task', 'overnight_session',
]);
const SPENDING_SCOPE_TYPE_BY_KEY = Object.freeze(Object.fromEntries(
  SPENDING_SCOPE_ORDER.map((key, index) => [key, SPENDING_SCOPE_TYPES[index]]),
));
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function isSafeNonNegativeInteger(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Strict query parsing (fixed 400 bodies, no raw echo)
// ---------------------------------------------------------------------------

function invalidQuery() {
  return {
    ok: false,
    status: 400,
    code: BUDGET_FORECAST_ERROR_CODES.invalidQuery,
    body: { ok: false, error: 'invalid budget forecast query', code: BUDGET_FORECAST_ERROR_CODES.invalidQuery },
  };
}

function projectRequired() {
  return {
    ok: false,
    status: 400,
    code: BUDGET_FORECAST_ERROR_CODES.projectRequired,
    body: { ok: false, error: 'projectId is required', code: BUDGET_FORECAST_ERROR_CODES.projectRequired },
  };
}

function boundedPositiveInteger(raw, max) {
  if (typeof raw !== 'string' || !/^[1-9][0-9]{0,11}$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) return null;
  return value;
}

/**
 * Parse the strict allowlisted query. Unknown keys, duplicate keys and any
 * malformed value all return the same fixed 400 body; no request value is
 * echoed. `projectId` is required (project-scoped data only).
 */
export function parseBudgetForecastQuery(searchParams) {
  let params;
  try {
    params = searchParams instanceof URLSearchParams
      ? searchParams
      : new URLSearchParams(String(searchParams ?? ''));
  } catch {
    return invalidQuery();
  }
  const seen = new Set();
  const raw = {};
  let rawCount = 0;
  for (const [key, value] of params) {
    rawCount += 1;
    if (!BUDGET_FORECAST_QUERY_KEYS.includes(key) || seen.has(key)) return invalidQuery();
    seen.add(key);
    raw[key] = value;
  }
  if (rawCount === 0 || raw.projectId === undefined) return projectRequired();

  const projectId = raw.projectId.trim();
  if (!projectId || projectId.length > BUDGET_FORECAST_MAX_PROJECT_ID_LENGTH || CONTROL_CHARACTERS.test(projectId)) {
    return invalidQuery();
  }

  let window = 'all';
  if (raw.window !== undefined) {
    if (!['all', 'daily', 'monthly'].includes(raw.window)) return invalidQuery();
    window = raw.window;
  }

  let method = 'elapsed_average';
  if (raw.method !== undefined) {
    if (!['elapsed_average', 'recent_window'].includes(raw.method)) return invalidQuery();
    method = raw.method;
  }

  let rateWindowMs = null;
  if (raw.rateWindowMs !== undefined) {
    if (method !== 'recent_window') return invalidQuery();
    rateWindowMs = boundedPositiveInteger(raw.rateWindowMs, BUDGET_FORECAST_MAX_RATE_WINDOW_MS);
    if (rateWindowMs === null) return invalidQuery();
  }
  if (method === 'recent_window' && rateWindowMs === null) return invalidQuery();

  let minimumSamples = 1;
  if (raw.minimumSamples !== undefined) {
    minimumSamples = boundedPositiveInteger(raw.minimumSamples, BUDGET_FORECAST_MAX_SAMPLES);
    if (minimumSamples === null) return invalidQuery();
  }

  let confidenceSampleTarget = 5;
  if (raw.confidenceSampleTarget !== undefined) {
    confidenceSampleTarget = boundedPositiveInteger(raw.confidenceSampleTarget, BUDGET_FORECAST_MAX_SAMPLES);
    if (confidenceSampleTarget === null) return invalidQuery();
  }

  let budgetId = null;
  if (raw.budgetId !== undefined) {
    const trimmed = raw.budgetId.trim();
    if (!trimmed || trimmed.length > BUDGET_FORECAST_MAX_BUDGET_ID_LENGTH || CONTROL_CHARACTERS.test(trimmed)) {
      return invalidQuery();
    }
    budgetId = trimmed;
  }

  return {
    ok: true,
    query: { projectId, window, method, rateWindowMs, minimumSamples, confidenceSampleTarget, budgetId },
  };
}

// ---------------------------------------------------------------------------
// Window boundaries: exact UTC instants for the ledger's local window keys
// ---------------------------------------------------------------------------

const formatterCache = new Map();

function partsFormatter(timeZone) {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}

function localPartsAt(ms, timeZone) {
  const parts = partsFormatter(timeZone).formatToParts(new Date(ms));
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value);
    else if (part.type === 'month') month = Number(part.value);
    else if (part.type === 'day') day = Number(part.value);
    else if (part.type === 'hour') hour = Number(part.value);
    else if (part.type === 'minute') minute = Number(part.value);
    else if (part.type === 'second') second = Number(part.value);
  }
  return { year, month, day, hour, minute, second };
}

function timeZoneOffsetAt(ms, timeZone) {
  const p = localPartsAt(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, ((ms % 1000) + 1000) % 1000);
  return asUtc - ms;
}

function dateKeyCmp(p, year, month, day) {
  return (p.year - year) || (p.month - month) || (p.day - day);
}

function isSameLocalDate(p, year, month, day) {
  return p.year === year && p.month === month && p.day === day;
}

// First UTC instant whose local calendar date in timeZone is (year, month, day).
function zonedDayStartMs(year, month, day, timeZone) {
  const targetUtc = Date.UTC(year, month - 1, day);
  let guess = targetUtc;
  for (let i = 0; i < 6; i += 1) {
    const offset = timeZoneOffsetAt(guess, timeZone);
    const next = targetUtc - offset;
    if (next === guess) break;
    guess = next;
  }
  if (isSameLocalDate(localPartsAt(guess, timeZone), year, month, day)
      && !isSameLocalDate(localPartsAt(guess - 1, timeZone), year, month, day)) {
    return guess;
  }
  // Midnight can be skipped by a DST transition. Search the surrounding 36h
  // in small steps and binary-search the transition instant.
  const step = 5 * 60 * 1000;
  const scanStart = targetUtc - 36 * 3600 * 1000;
  const scanEnd = targetUtc + 36 * 3600 * 1000;
  for (let cursor = scanStart; cursor <= scanEnd; cursor += step) {
    const p = localPartsAt(cursor, timeZone);
    const cmp = dateKeyCmp(p, year, month, day);
    if (cmp !== 0) continue;
    let lo = cursor - step + 1;
    let hi = cursor;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (dateKeyCmp(localPartsAt(mid, timeZone), year, month, day) >= 0) hi = mid;
      else lo = mid + 1;
    }
    if (isSameLocalDate(localPartsAt(lo, timeZone), year, month, day)) return lo;
    return cursor;
  }
  throw new RangeError('unable to resolve the local day boundary');
}

/**
 * Resolve the current budget window strictly in UTC instants. The local window
 * KEY comes from the same localBudgetWindowKeys() the BudgetLedger uses, so
 * the forecast window matches the ledger's window attribution exactly.
 */
export function resolveBudgetWindow({ nowMs, resetTimezone, window }) {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new TypeError('nowMs must be a non-negative safe integer');
  if (window !== 'daily' && window !== 'monthly') throw new TypeError('window must be daily or monthly');
  const timeZone = (typeof resetTimezone === 'string' && resetTimezone.trim()) ? resetTimezone.trim() : 'UTC';
  const keys = localBudgetWindowKeys(nowMs, timeZone);
  if (window === 'daily') {
    const [year, month, day] = keys.day.split('-').map(Number);
    const startMs = zonedDayStartMs(year, month, day, timeZone);
    const next = new Date(Date.UTC(year, month - 1, day + 1));
    const endMs = zonedDayStartMs(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), timeZone);
    return { window, timezone: timeZone, start: iso(startMs), end: iso(endMs), periodMs: endMs - startMs };
  }
  const [year, month] = keys.month.split('-').map(Number);
  const startMs = zonedDayStartMs(year, month, 1, timeZone);
  let nextYear = year;
  let nextMonth = month + 1;
  if (nextMonth > 12) { nextMonth = 1; nextYear += 1; }
  const endMs = zonedDayStartMs(nextYear, nextMonth, 1, timeZone);
  return { window, timezone: timeZone, start: iso(startMs), end: iso(endMs), periodMs: endMs - startMs };
}

// ---------------------------------------------------------------------------
// Active authority snapshot (never combines the two ledgers)
// ---------------------------------------------------------------------------

function unknownResolutionMap(value) {
  return isPlainObject(value) ? value : {};
}

/**
 * Read the ACTIVE authority snapshot from the live runtime objects.
 *  - unifiedSpendingOn === true: v7Spending.authority.exportState() (tamper
 *    checked on load by the runtime) + v7Spending.listBudgets() (computed
 *    effective caps);
 *  - otherwise: v7Runtime.ledger.exportState() (legacy BudgetLedger).
 * Throws a plain Error (no internal message is ever echoed) when unavailable.
 */
export function resolveActiveBudgetAuthority({ unifiedSpendingOn, v7Spending, v7Runtime }) {
  if (unifiedSpendingOn === true) {
    if (!v7Spending || typeof v7Spending.listBudgets !== 'function') {
      throw new Error('unified spending authority unavailable');
    }
    let state;
    let budgetViews;
    try {
      state = v7Spending.authority.exportState();
      budgetViews = v7Spending.listBudgets();
    } catch {
      throw new Error('unified spending authority unavailable');
    }
    if (!isPlainObject(state) || !Array.isArray(budgetViews)) throw new Error('unified spending state malformed');
    const ledger = isPlainObject(state.ledger) ? state.ledger : {};
    return {
      kind: 'unified-spending',
      stateSchema: typeof state.schema === 'string' ? state.schema : null,
      currency: typeof state.currency === 'string' ? state.currency : null,
      timezone: typeof state.timezone === 'string' ? state.timezone : 'UTC',
      budgets: budgetViews,
      totalBudgetRows: Array.isArray(state.budgets) ? state.budgets.length : budgetViews.length,
      usage: Array.isArray(ledger.usage) ? ledger.usage : [],
      unknownResolutions: unknownResolutionMap(ledger.unknownResolutions),
    };
  }
  const ledger = v7Runtime?.ledger;
  if (!ledger || typeof ledger.exportState !== 'function') throw new Error('legacy budget ledger unavailable');
  let state;
  try { state = ledger.exportState(); } catch { throw new Error('legacy budget ledger unavailable'); }
  if (!isPlainObject(state)) throw new Error('legacy budget ledger malformed');
  return {
    kind: 'legacy-budget-ledger',
    stateSchema: typeof state.schema === 'string' ? state.schema : null,
    currency: typeof state.currency === 'string' ? state.currency : null,
    timezone: typeof state.timezone === 'string' ? state.timezone : 'UTC',
    budgets: Array.isArray(state.limits) ? state.limits : [],
    totalBudgetRows: Array.isArray(state.limits) ? state.limits.length : 0,
    usage: Array.isArray(state.usage) ? state.usage : [],
    unknownResolutions: unknownResolutionMap(state.unknownResolutions),
  };
}

// ---------------------------------------------------------------------------
// Usage row normalization (project slice only, malformed rows counted)
// ---------------------------------------------------------------------------

const USAGE_KINDS = Object.freeze(['measured', 'estimated', 'included', 'unknown', 'unpriced']);

function parseProjectUsage(usage, projectId, unknownResolutions, stats) {
  const rows = [];
  const kinds = { measured: 0, estimated: 0, included: 0, unknown: 0, unpriced: 0 };
  let resolvedUnknowns = 0;
  let otherProjectRows = 0;
  let unattributableRows = 0;
  for (const raw of usage) {
    if (!isPlainObject(raw)) { stats.malformedUsageRows += 1; continue; }
    const scope = raw.scope;
    if (!isPlainObject(scope) || !isNonEmptyString(scope.projectId)) { unattributableRows += 1; continue; }
    if (scope.projectId !== projectId) { otherProjectRows += 1; continue; }

    if (!isNonEmptyString(raw.id)) { stats.malformedUsageRows += 1; continue; }
    if (!Number.isSafeInteger(raw.at) || raw.at < 0 || raw.at > 8_640_000_000_000_000) { stats.malformedUsageRows += 1; continue; }
    const kind = raw.kind;
    if (!USAGE_KINDS.includes(kind)) { stats.malformedUsageRows += 1; continue; }
    const tokens = raw.tokens === undefined || raw.tokens === null ? 0 : raw.tokens;
    if (!isSafeNonNegativeInteger(tokens)) { stats.malformedUsageRows += 1; continue; }
    const timeMs = raw.timeMs === undefined || raw.timeMs === null ? 0 : raw.timeMs;
    if (!isSafeNonNegativeInteger(timeMs)) { stats.malformedUsageRows += 1; continue; }
    const amountMinor = raw.amountMinor;
    if (kind === 'unknown' || kind === 'unpriced') {
      if (amountMinor !== undefined && amountMinor !== null) { stats.malformedUsageRows += 1; continue; }
    } else if (kind === 'included') {
      if (amountMinor !== undefined && amountMinor !== null && amountMinor !== 0) { stats.malformedUsageRows += 1; continue; }
    } else if (!isSafeNonNegativeInteger(amountMinor)) {
      stats.malformedUsageRows += 1; continue;
    }

    kinds[kind] += 1;
    const resolved = kind === 'unknown' && typeof unknownResolutions[raw.id] === 'string';
    if (resolved) { resolvedUnknowns += 1; continue; }
    rows.push({
      id: raw.id.trim(),
      at: raw.at,
      kind,
      amountMinor: kind === 'measured' || kind === 'estimated' || kind === 'included' ? amountMinor : null,
      tokens,
      category: typeof raw.category === 'string' && raw.category.trim() ? raw.category.trim() : null,
      scope: {
        projectId: scope.projectId,
        taskId: typeof scope.taskId === 'string' && scope.taskId.trim() ? scope.taskId.trim() : null,
        accountId: typeof scope.accountId === 'string' ? scope.accountId : null,
        workspaceId: typeof scope.workspaceId === 'string' ? scope.workspaceId : null,
        teamId: typeof scope.teamId === 'string' ? scope.teamId : null,
        providerId: typeof scope.providerId === 'string' ? scope.providerId : null,
        overnightSessionId: typeof scope.overnightSessionId === 'string' ? scope.overnightSessionId : null,
        raw: scope,
      },
    });
  }
  return { rows, kinds, resolvedUnknowns, otherProjectRows, unattributableRows };
}

// ---------------------------------------------------------------------------
// Applicable stored budgets -> normalized descriptors
// ---------------------------------------------------------------------------

function normalizeUnifiedPath(rawPath) {
  if (!isPlainObject(rawPath)) return null;
  for (const key of Object.keys(rawPath)) {
    if (!SPENDING_SCOPE_ORDER.includes(key)) return null;
  }
  const path = {};
  let ended = false;
  for (const key of SPENDING_SCOPE_ORDER) {
    if (rawPath[key] !== undefined) {
      if (ended || !isNonEmptyString(rawPath[key])) return null;
      path[key] = rawPath[key].trim();
    } else {
      ended = true;
    }
  }
  if (!path.accountId) return null;
  return path;
}

function unifiedBudgetCoversProject(path, projectPath) {
  const depth = Object.keys(path).length;
  if (depth <= 3) {
    for (const key of SPENDING_SCOPE_ORDER.slice(0, depth)) {
      if (path[key] !== projectPath[key]) return false;
    }
    return true;
  }
  return path.accountId === projectPath.accountId
    && path.workspaceId === projectPath.workspaceId
    && path.projectId === projectPath.projectId;
}

function appendUnsupported(unsupported, entry) {
  unsupported.push({ ...entry, unit: null });
}

function collectApplicableBudgets(authority, {
  projectId, workspaceId, ownerUserId, projectUsage, usageScopeValueSets = null, stats, unsupported,
}) {
  const projectPath = { accountId: ownerUserId, workspaceId, projectId };
  const descriptors = [];
  const usageHasScopeValue = (key, value) => (
    usageScopeValueSets ? Boolean(usageScopeValueSets.get(key)?.has(value)) : undefined
  );

  if (authority.kind === 'unified-spending') {
    for (const view of authority.budgets) {
      if (!isPlainObject(view) || !isNonEmptyString(view.id)) { stats.malformedBudgetRows += 1; continue; }
      const path = normalizeUnifiedPath(view.path);
      if (!path) { stats.malformedBudgetRows += 1; continue; }
      if (!unifiedBudgetCoversProject(path, projectPath)) continue;
      const pathKeys = SPENDING_SCOPE_ORDER.filter((key) => path[key] !== undefined);
      const scopeKey = pathKeys[pathKeys.length - 1];
      const depth = pathKeys.length;
      const effectiveLimits = {};
      if (isPlainObject(view.effective)) {
        for (const spec of METRIC_SPECS) {
          if (view.effective[spec.metric] === undefined) continue;
          if (!isSafeNonNegativeInteger(view.effective[spec.metric])) {
            appendUnsupported(unsupported, { budgetId: view.id.trim(), metric: spec.metric, window: spec.window, reason: 'invalid_limit' });
            continue;
          }
          effectiveLimits[spec.metric] = view.effective[spec.metric];
        }
      }
      descriptors.push({
        id: view.id.trim(),
        label: typeof view.label === 'string' && view.label.trim() ? view.label.trim() : null,
        sourceKind: 'unified-spending',
        path,
        scopeType: SPENDING_SCOPE_TYPE_BY_KEY[scopeKey],
        scopeId: path[scopeKey],
        scopeKey,
        currency: typeof view.currency === 'string' ? view.currency : null,
        resetTimezone: typeof view.resetTimezone === 'string' ? view.resetTimezone : (authority.timezone || 'UTC'),
        effectiveLimits,
        sharedCap: depth <= 2,
        coversProjectAs: depth === 3 ? 'whole_project' : 'project_slice',
      });
    }
  } else {
    for (const limit of authority.budgets) {
      if (!isPlainObject(limit) || !isNonEmptyString(limit.id)
          || !isNonEmptyString(limit.scope)
          || !Object.prototype.hasOwnProperty.call(BUDGET_SCOPE_ID_KEYS, limit.scope)
          || !isNonEmptyString(limit.scopeId)) {
        stats.malformedBudgetRows += 1; continue;
      }
      const scopeType = limit.scope;
      const scopeKey = BUDGET_SCOPE_ID_KEYS[scopeType];
      const scopeId = limit.scopeId.trim();
      let covers;
      if (scopeType === 'project') covers = scopeId === projectId;
      else if (scopeType === 'workspace') covers = scopeId === workspaceId;
      else if (scopeType === 'account') {
        covers = scopeId === ownerUserId
          || (usageHasScopeValue('accountId', scopeId)
            ?? projectUsage.some((row) => row.scope.accountId === scopeId));
      } else {
        covers = usageHasScopeValue(scopeKey, scopeId)
          ?? projectUsage.some((row) => row.scope.raw[scopeKey] === scopeId);
      }
      if (!covers) continue;

      const effectiveLimits = {};
      let invalid = false;
      for (const spec of METRIC_SPECS) {
        if (limit[spec.metric] === undefined) continue;
        if (!isSafeNonNegativeInteger(limit[spec.metric])) { invalid = true; break; }
        const headroomRaw = limit[spec.headroom];
        let headroom = 0;
        if (headroomRaw !== undefined) {
          if (!isSafeNonNegativeInteger(headroomRaw)) { invalid = true; break; }
          headroom = headroomRaw;
        }
        if (headroom > limit[spec.metric]) { invalid = true; break; }
        effectiveLimits[spec.metric] = limit[spec.metric] - headroom;
      }
      if (invalid) { stats.malformedBudgetRows += 1; continue; }

      const currency = typeof limit.currency === 'string' ? limit.currency : null;
      descriptors.push({
        id: limit.id.trim(),
        label: typeof limit.label === 'string' && limit.label.trim() ? limit.label.trim() : null,
        sourceKind: 'legacy-budget-ledger',
        path: null,
        scopeType,
        scopeId,
        scopeKey,
        currency,
        resetTimezone: typeof limit.resetTimezone === 'string' ? limit.resetTimezone : (authority.timezone || 'UTC'),
        effectiveLimits,
        sharedCap: scopeType !== 'project',
        coversProjectAs: scopeType === 'project' ? 'whole_project' : 'project_slice',
      });
    }
  }

  descriptors.sort((a, b) => compareText(a.id, b.id));
  return descriptors;
}

// Descriptor-specific usage membership. Every row already belongs to the
// explicit project (scope.projectId === projectId). Unified budgets use their
// contiguous hierarchy path; the legacy ledger uses its flat scope key.
function usageMatchesBudget(row, descriptor) {
  if (descriptor.sourceKind === 'unified-spending') {
    for (const key of SPENDING_SCOPE_ORDER) {
      if (descriptor.path[key] === undefined) continue;
      if (row.scope.raw[key] !== descriptor.path[key]) return false;
    }
    return true;
  }
  return row.scope.raw[descriptor.scopeKey] === descriptor.scopeId;
}

// ---------------------------------------------------------------------------
// One-pass usage projection: index rows by scope once per request so each
// applicable budget selects its own rows without rescanning the whole ledger.
// The index preserves parsedUsage.rows order and exact usageMatchesBudget
// equality semantics (legacy flat scope key, unified contiguous path).
// ---------------------------------------------------------------------------

const EMPTY_USAGE_ROWS = Object.freeze([]);

function legacyScopeSignature(scopeKey, scopeId) {
  return `legacy\u0000${scopeKey}\u0000${scopeId}`;
}

function unifiedScopeSignature(path) {
  return `unified\u0000${JSON.stringify(SPENDING_SCOPE_ORDER.map((key) => path[key] ?? null))}`;
}

function descriptorScopeSignature(descriptor) {
  return descriptor.sourceKind === 'unified-spending'
    ? unifiedScopeSignature(descriptor.path)
    : legacyScopeSignature(descriptor.scopeKey, descriptor.scopeId);
}

function buildProjectUsageIndex(rows) {
  const legacy = new Map();
  const unifiedByDepth = Array.from({ length: SPENDING_SCOPE_ORDER.length }, () => new Map());
  for (const row of rows) {
    const raw = row.scope.raw;
    for (const key of SPENDING_SCOPE_ORDER) {
      const value = raw[key];
      if (typeof value !== 'string') continue;
      const indexKey = `${key}\u0000${value}`;
      let list = legacy.get(indexKey);
      if (!list) { list = []; legacy.set(indexKey, list); }
      list.push(row);
    }
    const prefixValues = [];
    for (let depth = 0; depth < SPENDING_SCOPE_ORDER.length; depth += 1) {
      const value = raw[SPENDING_SCOPE_ORDER[depth]];
      if (typeof value !== 'string') break;
      prefixValues.push(value);
      const indexKey = JSON.stringify(prefixValues);
      let list = unifiedByDepth[depth].get(indexKey);
      if (!list) { list = []; unifiedByDepth[depth].set(indexKey, list); }
      list.push(row);
    }
  }
  return { legacy, unifiedByDepth };
}

function candidateRowsForDescriptor(descriptor, usageIndex) {
  if (descriptor.sourceKind === 'unified-spending') {
    const values = SPENDING_SCOPE_ORDER
      .filter((key) => descriptor.path[key] !== undefined)
      .map((key) => descriptor.path[key]);
    return usageIndex.unifiedByDepth[values.length - 1]?.get(JSON.stringify(values)) ?? EMPTY_USAGE_ROWS;
  }
  return usageIndex.legacy.get(`${descriptor.scopeKey}\u0000${descriptor.scopeId}`) ?? EMPTY_USAGE_ROWS;
}

function usageScopeValueSetsFromRows(rows) {
  const sets = new Map();
  for (const row of rows) {
    for (const key of SPENDING_SCOPE_ORDER) {
      const value = row.scope.raw[key];
      if (typeof value !== 'string') continue;
      let set = sets.get(key);
      if (!set) { set = new Set(); sets.set(key, set); }
      set.add(value);
    }
  }
  return sets;
}

// ---------------------------------------------------------------------------
// Derive a budget-specific pure report from a cached pure forecastBudget
// result computed on the same records/period/unit/currency. Only fields that
// depend on the budget id/label/limit are recomputed, using the same exact
// BigInt half-up rounding helpers and alert thresholds as budgetForecast.js.
// The pure module still owns every record-derived number (spend, burn rate,
// confidence, categories, excluded counts, status, reasons, warnings).
// ---------------------------------------------------------------------------

const BPS_FULL_BIGINT = 10000n;
const MAX_INSTANT_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);
const SAFE_MAX_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

function forecastError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function halfUpDivBig(numerator, denominator) {
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  return remainder * 2n >= denominator ? quotient + 1n : quotient;
}

function ceilDivBig(numerator, denominator) {
  return (numerator + denominator - 1n) / denominator;
}

function safeFromBig(big) {
  if (big > SAFE_MAX_BIGINT || big < -SAFE_MAX_BIGINT) {
    throw forecastError('amount_overflow', 'a forecast integer exceeds the safe integer range');
  }
  return Number(big);
}

function safePositiveFromBig(big) {
  if (big < 0n || big > SAFE_MAX_BIGINT) {
    throw forecastError('amount_overflow', 'a forecast integer exceeds the non-negative safe integer range');
  }
  return Number(big);
}

function ratioBpsOrNull(amount, limit) {
  if (limit === 0) return null;
  return safePositiveFromBig(halfUpDivBig(BigInt(amount) * BPS_FULL_BIGINT, BigInt(limit)));
}

function evaluateRebasedAlerts(alerts, context) {
  const evaluated = alerts.map((alert) => {
    if (alert.type === 'ratio') {
      const value = alert.metric === 'projected' ? context.projected : context.totalSpent;
      const evaluatedFlag = value !== null;
      let triggered = false;
      if (evaluatedFlag) {
        triggered = context.limit === 0
          ? value > 0
          : BigInt(value) * BPS_FULL_BIGINT >= BigInt(alert.thresholdBps) * BigInt(context.limit);
      }
      return {
        id: alert.id, type: alert.type, severity: alert.severity,
        evaluated: evaluatedFlag, triggered,
        metric: alert.metric, thresholdBps: alert.thresholdBps,
        value,
        ratioBps: value === null ? null : ratioBpsOrNull(value, context.limit),
      };
    }
    if (alert.type === 'projected_over_budget' || alert.type === 'spent_over_budget') {
      const value = alert.type === 'projected_over_budget' ? context.projected : context.totalSpent;
      return {
        id: alert.id, type: alert.type, severity: alert.severity,
        evaluated: value !== null,
        triggered: value !== null && value > context.limit,
        value,
        limit: context.limit,
      };
    }
    const evaluatedFlag = context.status === 'ok' && context.remainingMs > 0
      && context.timeToExhaustionMs !== null;
    return {
      id: alert.id, type: alert.type, severity: alert.severity,
      evaluated: evaluatedFlag,
      triggered: evaluatedFlag && context.timeToExhaustionMs <= context.remainingMs,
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

function rebaseForecastReport(base, { id, label, limit, alerts }) {
  const report = structuredClone(base);
  report.budget.id = id ?? null;
  report.budget.label = label ?? null;
  report.budget.limit = limit;
  const limitBig = BigInt(limit);
  const totalSpentBig = BigInt(base.totalSpent);
  report.remainingBudget = safeFromBig(limitBig - totalSpentBig);
  report.usedRatioBps = ratioBpsOrNull(base.totalSpent, limit);
  report.budgetExhausted = base.totalSpent >= limit;
  if (base.projectedPeriodEndSpend !== null) {
    const projectedBig = BigInt(base.projectedPeriodEndSpend);
    report.projectedRemainingBudget = safeFromBig(limitBig - projectedBig);
    report.projectedRatioBps = ratioBpsOrNull(base.projectedPeriodEndSpend, limit);
    report.projectedOverBudget = base.projectedPeriodEndSpend > limit;
    report.projectedOverBudgetAmount = safePositiveFromBig(projectedBig > limitBig ? projectedBig - limitBig : 0n);
    report.projectedUnderBudgetAmount = safePositiveFromBig(projectedBig < limitBig ? limitBig - projectedBig : 0n);
    report.projectedOverUnder = safeFromBig(projectedBig - limitBig);
  }
  if (base.status === 'ok') {
    const nowMs = Date.parse(base.now);
    const remainingMs = base.period.remainingMs;
    let timeToExhaustionMs = null;
    let timeToExhaustionAt = null;
    let timeToExhaustionReason = null;
    let exhaustsBeforePeriodEnd = null;
    if (base.totalSpent >= limit) {
      timeToExhaustionMs = 0;
      timeToExhaustionAt = base.now;
      exhaustsBeforePeriodEnd = true;
    } else if (!base.burnRate || base.burnRate.spend === 0) {
      timeToExhaustionReason = 'zero_burn_rate';
    } else {
      const windowMs = BigInt(base.burnRate.windowMs);
      timeToExhaustionMs = safePositiveFromBig(
        ceilDivBig((limitBig - totalSpentBig) * windowMs, BigInt(base.burnRate.spend)),
      );
      const atMs = nowMs + timeToExhaustionMs;
      timeToExhaustionAt = atMs <= MAX_INSTANT_MS ? iso(atMs) : null;
      exhaustsBeforePeriodEnd = timeToExhaustionMs <= remainingMs;
    }
    report.timeToExhaustionMs = timeToExhaustionMs;
    report.timeToExhaustionAt = timeToExhaustionAt;
    report.timeToExhaustionReason = timeToExhaustionReason;
    report.exhaustsBeforePeriodEnd = exhaustsBeforePeriodEnd;
    report.horizons = base.horizons.map((horizon) => ({
      ...horizon,
      projectedOverBudget: horizon.projectedSpend > limit,
      projectedRemainingBudget: safeFromBig(limitBig - BigInt(horizon.projectedSpend)),
    }));
  }
  report.alerts = evaluateRebasedAlerts(alerts, {
    status: base.status,
    limit,
    totalSpent: base.totalSpent,
    projected: base.projectedPeriodEndSpend,
    timeToExhaustionMs: report.timeToExhaustionMs,
    remainingMs: base.period.remainingMs,
  });
  return report;
}

function recordForUsage(row, descriptor, spec) {
  const base = { id: row.id, timestamp: iso(row.at), category: row.category ?? undefined };
  if (row.scope.taskId) base.taskId = row.scope.taskId;
  if (row.kind === 'measured') {
    if (spec.unit === 'costCents') return { ...base, provenance: 'measured', costCents: row.amountMinor, currency: descriptor.currency };
    return { ...base, provenance: 'measured', tokens: row.tokens };
  }
  if (row.kind === 'estimated') return { ...base, provenance: 'estimated' };
  // unknown / unpriced: carry no amount, reported as unavailable provenance
  return { ...base, provenance: 'unavailable' };
}

function buildPolicy(query) {
  return {
    method: query.method,
    ...(query.method === 'recent_window' ? { rateWindowMs: query.rateWindowMs } : {}),
    minimumSamples: query.minimumSamples,
    confidenceSampleTarget: query.confidenceSampleTarget,
    alerts: BUDGET_FORECAST_DEFAULT_ALERTS,
  };
}

// ---------------------------------------------------------------------------
// Pure view builder
// ---------------------------------------------------------------------------

/**
 * Build the complete read-only forecast view.
 * `authority` is the object returned by resolveActiveBudgetAuthority (or an
 * equivalent plain snapshot in tests). No I/O, no writes, no clock read:
 * `nowMs` is explicit.
 */
export function buildBudgetForecastView({ project, authority, ownerUserId = null, nowMs, query }) {
  if (!isPlainObject(project) || !isNonEmptyString(project.id) || !isNonEmptyString(project.workspaceId)) {
    throw new TypeError('buildBudgetForecastView: project { id, workspaceId } is required');
  }
  if (!isPlainObject(authority) || !Array.isArray(authority.budgets) || !Array.isArray(authority.usage)) {
    throw new TypeError('buildBudgetForecastView: authority snapshot is required');
  }
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new TypeError('buildBudgetForecastView: nowMs must be a non-negative safe integer');
  if (!isPlainObject(query)) throw new TypeError('buildBudgetForecastView: query is required');

  const nowIso = iso(nowMs);
  const projectId = project.id.trim();
  const workspaceId = project.workspaceId.trim();
  const accountId = typeof ownerUserId === 'string' && ownerUserId.trim() ? ownerUserId.trim() : null;
  const authorityCurrency = typeof authority.currency === 'string' ? authority.currency.toUpperCase() : null;

  const stats = { malformedBudgetRows: 0, malformedUsageRows: 0 };
  const unsupported = [];
  const notes = [];

  const parsedUsage = parseProjectUsage(
    authority.usage, projectId, unknownResolutionMap(authority.unknownResolutions), stats,
  );

  const usageScopeValueSets = usageScopeValueSetsFromRows(parsedUsage.rows);
  const descriptors = collectApplicableBudgets(authority, {
    projectId, workspaceId, ownerUserId: accountId, projectUsage: parsedUsage.rows,
    usageScopeValueSets, stats, unsupported,
  });

  let candidateBudgets = descriptors;
  let budgetFilterApplied = false;
  if (query.budgetId) {
    budgetFilterApplied = true;
    candidateBudgets = descriptors.filter((descriptor) => descriptor.id === query.budgetId);
  }

  const truncatedBudgets = candidateBudgets.length > BUDGET_FORECAST_MAX_BUDGETS;
  const selected = truncatedBudgets ? candidateBudgets.slice(0, BUDGET_FORECAST_MAX_BUDGETS) : candidateBudgets;

  const budgets = [];
  const forecasts = [];
  let truncatedForecasts = false;
  let truncatedWork = false;
  let usageEvaluations = 0;
  const policy = buildPolicy(query);
  // One index per request; per-budget candidate selection is then O(1) and no
  // longer rescans every project usage row. Records and pure forecast reports
  // are memoised per scope/basis below, so budgets that share their inputs
  // cost O(1) rebasing instead of another full forecastBudget evaluation.
  const usageIndex = buildProjectUsageIndex(parsedUsage.rows);
  const recordsCache = new Map();
  const forecastBaseCache = new Map();

  const decimals = moneyCurrencySupportsCents(authorityCurrency);

  for (const descriptor of selected) {
    const budgetSummary = {
      id: descriptor.id,
      label: descriptor.label,
      scope: { type: descriptor.scopeType, id: descriptor.scopeId },
      ...(descriptor.path ? { scopePath: { ...descriptor.path } } : {}),
      resetTimezone: descriptor.resetTimezone,
      currency: descriptor.currency,
      sharedCap: descriptor.sharedCap,
      coversProjectAs: descriptor.coversProjectAs,
      effectiveLimits: { ...descriptor.effectiveLimits },
      metrics: { configured: [], forecasted: [], unsupported: [] },
    };
    budgets.push(budgetSummary);

    for (const spec of METRIC_SPECS) {
      const limit = descriptor.effectiveLimits[spec.metric];
      if (limit === undefined) continue;
      budgetSummary.metrics.configured.push(spec.metric);

      if (query.window !== 'all' && query.window !== spec.window) continue;
      if (spec.unit === null) {
        const entry = { budgetId: descriptor.id, metric: spec.metric, window: spec.window, unit: null, reason: 'unit_not_supported' };
        unsupported.push(entry);
        budgetSummary.metrics.unsupported.push({ metric: spec.metric, window: spec.window, reason: 'unit_not_supported' });
        continue;
      }

      if (spec.unit === 'costCents') {
        if (!descriptor.currency || !authorityCurrency || descriptor.currency.toUpperCase() !== authorityCurrency) {
          const entry = { budgetId: descriptor.id, metric: spec.metric, window: spec.window, unit: null, reason: 'budget_currency_mismatch' };
          unsupported.push(entry);
          budgetSummary.metrics.unsupported.push({ metric: spec.metric, window: spec.window, reason: 'budget_currency_mismatch' });
          continue;
        }
        if (!decimals) {
          const entry = { budgetId: descriptor.id, metric: spec.metric, window: spec.window, unit: null, reason: 'currency_minor_units_not_supported' };
          unsupported.push(entry);
          budgetSummary.metrics.unsupported.push({ metric: spec.metric, window: spec.window, reason: 'currency_minor_units_not_supported' });
          continue;
        }
      }

      if (forecasts.length >= BUDGET_FORECAST_MAX_FORECASTS) { truncatedForecasts = true; break; }

      let period;
      try {
        period = resolveBudgetWindow({ nowMs, resetTimezone: descriptor.resetTimezone, window: spec.window });
      } catch {
        const entry = { budgetId: descriptor.id, metric: spec.metric, window: spec.window, unit: null, reason: 'invalid_reset_timezone' };
        unsupported.push(entry);
        budgetSummary.metrics.unsupported.push({ metric: spec.metric, window: spec.window, reason: 'invalid_reset_timezone' });
        continue;
      }

      const scopeSignature = descriptorScopeSignature(descriptor);
      const currencyKey = spec.unit === 'costCents' ? descriptor.currency.toUpperCase() : '';
      const recordsKey = `${scopeSignature}\u0000${spec.unit}\u0000${currencyKey}`;
      let records = recordsCache.get(recordsKey);
      if (records === undefined) {
        records = [];
        for (const row of candidateRowsForDescriptor(descriptor, usageIndex)) {
          if (row.kind === 'included') continue; // subscription-covered zero additional cost (omitted)
          records.push(recordForUsage(row, descriptor, spec));
        }
        recordsCache.set(recordsKey, records);
      }

      const pureBudget = {
        id: descriptor.id,
        label: descriptor.label ?? undefined,
        scope: { type: 'project', id: projectId },
        limit,
        unit: spec.unit,
        ...(spec.unit === 'costCents' ? { currency: descriptor.currency.toUpperCase() } : {}),
        periodStart: period.start,
        periodEnd: period.end,
      };

      let report;
      try {
        const basisKey = `${scopeSignature}\u0000${period.start}\u0000${period.end}\u0000${spec.unit}\u0000${currencyKey}`;
        const cachedBase = forecastBaseCache.get(basisKey);
        if (cachedBase !== undefined) {
          report = rebaseForecastReport(cachedBase, {
            id: descriptor.id, label: descriptor.label, limit, alerts: policy.alerts,
          });
        } else {
          if (usageEvaluations + records.length > BUDGET_FORECAST_MAX_USAGE_EVALUATIONS) {
            truncatedWork = true;
            break;
          }
          usageEvaluations += records.length;
          report = forecastBudget({
            now: nowIso,
            budget: pureBudget,
            records,
            policy,
          });
          forecastBaseCache.set(basisKey, report);
        }
      } catch (error) {
        const code = typeof error?.code === 'string' ? error.code : 'forecast_failed';
        const entry = { budgetId: descriptor.id, metric: spec.metric, window: spec.window, unit: spec.unit, reason: 'forecast_failed', code };
        unsupported.push(entry);
        budgetSummary.metrics.unsupported.push({ metric: spec.metric, window: spec.window, reason: 'forecast_failed', code });
        continue;
      }

      budgetSummary.metrics.forecasted.push(spec.metric);
      forecasts.push({
        budgetId: descriptor.id,
        budgetLabel: descriptor.label,
        budgetScope: { type: descriptor.scopeType, id: descriptor.scopeId },
        window: spec.window,
        metric: spec.metric,
        unit: spec.unit,
        currency: spec.unit === 'costCents' ? descriptor.currency.toUpperCase() : null,
        limit,
        period,
        status: report.status,
        reasons: report.reasons,
        forecast: report,
      });
    }
    if (truncatedWork) break;
    if (truncatedForecasts && forecasts.length >= BUDGET_FORECAST_MAX_FORECASTS) break;
  }

  // Triggered-alert digest (full evaluated alerts stay in each forecast).
  const triggeredAlerts = [];
  let evaluatedAlertCount = 0;
  let triggeredAlertTotal = 0;
  for (const item of forecasts) {
    for (const alert of item.forecast.alerts.evaluated) {
      evaluatedAlertCount += 1;
      if (alert.triggered) {
        triggeredAlertTotal += 1;
        if (triggeredAlerts.length < 100) {
          triggeredAlerts.push({ budgetId: item.budgetId, forecastMetric: item.metric, window: item.window, ...alert });
        }
      }
    }
  }

  const reasons = new Set();
  for (const item of forecasts) for (const reason of item.reasons) reasons.add(reason);
  const forecastCounts = { total: forecasts.length, ok: 0, insufficient_data: 0, period_ended: 0, empty_period: 0 };
  for (const item of forecasts) forecastCounts[item.status] += 1;

  let availabilityStatus;
  if (forecasts.length === 0) {
    availabilityStatus = descriptors.length === 0 ? 'no_budget' : 'unavailable';
    if (descriptors.length === 0) reasons.add('no_budget_for_project');
    else if (budgetFilterApplied && candidateBudgets.length === 0) reasons.add('budget_id_not_found');
    else if (query.window !== 'all') reasons.add('no_matching_limits_for_window');
    else reasons.add('no_forecastable_limits');
  } else if (forecastCounts.ok > 0) {
    availabilityStatus = 'ok';
  } else {
    availabilityStatus = 'insufficient_data';
  }
  if (truncatedWork) reasons.add('usage_evaluation_limit_reached');

  if (parsedUsage.unattributableRows > 0) {
    notes.push(`${parsedUsage.unattributableRows} usage row(s) carry no projectId scope and are not attributable to any project; they were not read into this view.`);
  }
  if (descriptors.length === 0) {
    notes.push(`No stored budget in the active ${authority.kind} authority covers project ${projectId}. No forecast was computed and no spend or limit number was fabricated.`);
  } else if (budgetFilterApplied && candidateBudgets.length === 0) {
    notes.push('The requested budgetId is not among the budgets that cover this project; no forecast was returned.');
  } else if (forecasts.length === 0) {
    notes.push(`No stored limit covering this project can be expressed as a forecast (window=${query.window}); see view.unsupported and view.budgets[].metrics.`);
  }
  if (budgets.some((budget) => budget.sharedCap)) {
    notes.push('At least one displayed budget has a shared/broader scope (e.g. account or workspace). It is shown as a project slice: only usage rows whose scope.projectId equals the requested project are counted; other projects\' usage is never included and may exhaust the shared cap earlier.');
  }
  if (budgets.some((budget) => budget.coversProjectAs === 'project_slice' && !budget.sharedCap)) {
    notes.push('At least one displayed budget has a partial/team/provider/task scope. Only this project\'s usage rows that match the budget scope are counted.');
  }
  const kindSummary = parsedUsage.kinds;
  if (parsedUsage.rows.length > 0 || kindSummary.measured + kindSummary.estimated + kindSummary.included + kindSummary.unknown + kindSummary.unpriced > 0) {
    notes.push(`Project ledger usage by kind: measured=${kindSummary.measured}, estimated=${kindSummary.estimated}, included=${kindSummary.included}, unknown=${kindSummary.unknown}, unpriced=${kindSummary.unpriced}. Only measured rows contribute to spent totals; estimated and unavailable rows are excluded by budgetForecast and counted per forecast.`);
  }
  if (kindSummary.included > 0) {
    notes.push(`${kindSummary.included} included (subscription-covered, zero additional paid amount) usage row(s) were left out of the spend records.`);
  }
  if (parsedUsage.resolvedUnknowns > 0) {
    notes.push(`${parsedUsage.resolvedUnknowns} resolved unknown usage row(s) are represented only by their resolution entry (never double-counted).`);
  }
  if (stats.malformedUsageRows > 0 || stats.malformedBudgetRows > 0) {
    notes.push(`${stats.malformedUsageRows} malformed usage row(s) for this project and ${stats.malformedBudgetRows} malformed budget record(s) were excluded (counted in source; raw values are not echoed).`);
  }
  if (unsupported.length > 0) {
    notes.push(`${unsupported.length} stored limit(s) could not be forecast; see view.unsupported for fixed reasons (timeMs has no budgetForecast unit; cost currencies need 2 minor-unit digits).`);
  }
  if (truncatedBudgets || truncatedForecasts) {
    notes.push(`The response is truncated: at most ${BUDGET_FORECAST_MAX_BUDGETS} applicable budget nodes and ${BUDGET_FORECAST_MAX_FORECASTS} forecast items are evaluated (source.truncated=true).`);
  }
  if (truncatedWork) {
    notes.push(`Forecast evaluation stopped at the ${BUDGET_FORECAST_MAX_USAGE_EVALUATIONS}-row usage-evaluation bound: remaining forecasts are omitted and source.truncated=true. Every returned forecast still uses all applicable project usage rows for its own window; no returned spend total is partial.`);
  }
  if (forecasts.length > 0) {
    notes.push('Each forecast is the pure budgetForecast module\'s advisory linear-to-period-end projection for the stored budget window containing now; no forecast reserves, stops, blocks or writes.');
  }

  const view = {
    schema: BUDGET_FORECAST_API_SCHEMA,
    generatedAt: nowIso,
    now: nowIso,
    authority: {
      kind: authority.kind,
      stateSchema: authority.stateSchema ?? null,
      currency: authorityCurrency,
      timezone: typeof authority.timezone === 'string' ? authority.timezone : 'UTC',
      unifiedSpendingEnabled: authority.kind === 'unified-spending',
    },
    scope: { projectId, workspaceId },
    query: {
      projectId,
      window: query.window,
      method: query.method,
      rateWindowMs: query.rateWindowMs ?? null,
      minimumSamples: query.minimumSamples,
      confidenceSampleTarget: query.confidenceSampleTarget,
      budgetId: query.budgetId ?? null,
    },
    availability: {
      status: availabilityStatus,
      reasons: [...reasons].sort(compareText),
      forecastCounts,
      applicableBudgetCount: descriptors.length,
      hasBudget: descriptors.length > 0,
    },
    source: {
      authorityKind: authority.kind,
      budgetStore: authority.kind === 'unified-spending'
        ? 'workforce_settings:v7.spending.state.v1'
        : 'workforce_settings:v7.runtime.state.v1',
      usageStore: authority.kind === 'unified-spending'
        ? 'workforce_settings:v7.spending.state.v1'
        : 'workforce_settings:v7.runtime.state.v1',
      totalBudgets: authority.totalBudgetRows ?? authority.budgets.length,
      applicableBudgets: descriptors.length,
      forecastedBudgets: new Set(forecasts.map((item) => item.budgetId)).size,
      totalUsageRows: authority.usage.length,
      projectUsageRows: parsedUsage.rows.length,
      otherProjectUsageRowsExcluded: parsedUsage.otherProjectRows,
      unattributableUsageRowsExcluded: parsedUsage.unattributableRows,
      malformedUsageRows: stats.malformedUsageRows,
      malformedBudgetRows: stats.malformedBudgetRows,
      usageKinds: kindSummary,
      resolvedUnknownUsageRows: parsedUsage.resolvedUnknowns,
      truncated: truncatedBudgets || truncatedForecasts || truncatedWork,
      truncatedReasons: [
        ...(truncatedBudgets ? ['budget_limit'] : []),
        ...(truncatedForecasts ? ['forecast_limit'] : []),
        ...(truncatedWork ? ['usage_evaluation_limit'] : []),
      ],
      forecastUsageEvaluations: usageEvaluations,
      maxForecastUsageEvaluations: BUDGET_FORECAST_MAX_USAGE_EVALUATIONS,
    },
    currency: authorityCurrency,
    units: [...new Set(forecasts.map((item) => item.unit))].sort(compareText),
    budgets,
    forecasts,
    alerts: {
      advisoryOnly: true,
      count: evaluatedAlertCount,
      triggeredCount: triggeredAlertTotal,
      triggeredTruncated: triggeredAlertTotal > triggeredAlerts.length,
      triggered: triggeredAlerts,
      policy: {
        thresholds: BUDGET_FORECAST_DEFAULT_ALERTS.map((alert) => ({ ...alert })),
      },
    },
    unsupported,
    limitations: [...BUDGET_FORECAST_API_LIMITATIONS, ...BUDGET_FORECAST_LIMITATIONS],
    notes,
  };
  return view;
}

function moneyCurrencySupportsCents(currency) {
  if (!currency) return false;
  try { return currencyMinorDigits(currency) === 2; } catch { return false; }
}

// ---------------------------------------------------------------------------
// HTTP route (GET only)
// ---------------------------------------------------------------------------

export function registerBudgetForecastRoute(app, deps = {}) {
  const {
    db, now, isInstanceOwner, authorizeProject = null,
    v7Spending = null, v7Runtime = null, unifiedSpendingOn = false, ownerUserId = null,
  } = deps;
  if (!app || typeof app.get !== 'function') throw new TypeError('registerBudgetForecastRoute: app.get is required');
  if (!db || typeof db.prepare !== 'function') throw new TypeError('registerBudgetForecastRoute: db is required');
  if (typeof now !== 'function') throw new TypeError('registerBudgetForecastRoute: now must be a function');
  if (typeof isInstanceOwner !== 'function') throw new TypeError('registerBudgetForecastRoute: isInstanceOwner must be a function');

  app.get(BUDGET_FORECAST_ROUTE_PATH, (c) => {
    c.header('cache-control', 'no-store');
    const ctx = c.get('authContext') ?? null;
    if (ctx && isInstanceOwner(ctx) !== true) {
      return c.json({
        error: 'this route is restricted to the instance owner until per-principal authorization is wired',
        code: 'authz/route-not-wired',
      }, 403);
    }

    let parsed;
    try { parsed = parseBudgetForecastQuery(new URL(c.req.url).searchParams); }
    catch { parsed = invalidQuery(); }
    if (!parsed.ok) return c.json(parsed.body, parsed.status);
    const { projectId } = parsed.query;

    const project = db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(projectId);
    if (!project) {
      return c.json({
        ok: false, error: 'project not found', code: BUDGET_FORECAST_ERROR_CODES.projectNotFound,
      }, 404);
    }
    if (ctx && typeof authorizeProject === 'function') {
      const denied = authorizeProject(c, ctx, project.id);
      if (denied) return denied;
    }

    let nowMs;
    try { nowMs = Number(now()); } catch { nowMs = NaN; }
    if (!Number.isFinite(nowMs)) {
      return c.json({ ok: false, error: 'budget forecast clock unavailable', code: BUDGET_FORECAST_ERROR_CODES.clockUnavailable }, 500);
    }
    nowMs = Math.floor(nowMs);

    let authority;
    try {
      authority = resolveActiveBudgetAuthority({ unifiedSpendingOn, v7Spending, v7Runtime });
    } catch {
      return c.json({ ok: false, error: 'budget forecast source unavailable', code: BUDGET_FORECAST_ERROR_CODES.sourceUnavailable }, 503);
    }

    let view;
    try {
      view = buildBudgetForecastView({
        project: { id: project.id, workspaceId: project.workspace_id },
        authority,
        ownerUserId: typeof ownerUserId === 'string' ? ownerUserId : null,
        nowMs,
        query: parsed.query,
      });
    } catch {
      return c.json({ ok: false, error: 'budget forecast unavailable', code: BUDGET_FORECAST_ERROR_CODES.unavailable }, 500);
    }
    return c.json({ ok: true, schema: BUDGET_FORECAST_API_SCHEMA, view }, 200);
  });
}
