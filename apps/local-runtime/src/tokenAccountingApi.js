// W833 WIRE-TOKEN-ACCOUNTING-API — owner-only, read-only token accounting view
// over the outcome-economics resource_usage ledger.
//
// The pure normalization/aggregation contract lives in
// packages/shall-product/src/tokenAccounting.js. This module is the HTTP/DB
// seam: strict bounded query parsing, one dedicated SELECT (no LIMIT 1000),
// explicit availability/coverage, and fixed error bodies without raw echo.
//
// Hard boundaries:
//  - SELECT only. No provider call, network, filesystem, timer or write.
//  - instance-owner-only when auth is configured (central auth gate fallthrough
//    for this not-yet-per-principal-wired route + handler recheck); the
//    session-free legacy local runtime keeps the adjacent outcome-economics
//    route semantics.
//  - never infers fields the resource_usage schema does not carry: device and
//    overhead are unknown; cached/cache-write/reasoning counts are null.
//  - "measured" is an app-ledger provenance label, never a provider-verified
//    claim.
import {
  aggregateTokenUsage,
  applyMeasurementWindow,
  normalizeMeasurementWindow,
  normalizeResourceUsageRow,
} from '../../../packages/shall-product/src/tokenAccounting.js';

export const TOKEN_ACCOUNTING_API_SCHEMA = 'shall.tokenAccounting.api.v1';
export const TOKEN_ACCOUNTING_ROUTE_PATH = '/api/v1/outcome-economics/token-accounting';
export const TOKEN_ACCOUNTING_DEFAULT_WINDOW_DAYS = 30;
export const TOKEN_ACCOUNTING_MAX_WINDOW_DAYS = 90;
export const TOKEN_ACCOUNTING_QUERY_KEYS = Object.freeze(['projectId', 'windowDays', 'until']);
export const TOKEN_ACCOUNTING_MAX_PROJECT_ID_LENGTH = 200;

export const TOKEN_ACCOUNTING_ERROR_CODES = Object.freeze({
  invalidQuery: 'token_accounting/invalid_query',
  projectRequired: 'token_accounting/project_required',
  projectNotFound: 'token_accounting/project_not_found',
});

const DAY_MS = 86_400_000;
const SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_INTEGER_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const COVERAGE_FIELDS = Object.freeze([
  'inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheWriteInputTokens',
  'reasoningTokens', 'totalTokens', 'expandedTotalTokens',
]);
// These three categories have no resource_usage column today. When no included
// record carries a value we return null (never zero) even for an empty bucket.
const OPTIONAL_COVERAGE_FIELDS = Object.freeze([
  'cachedInputTokens', 'cacheWriteInputTokens', 'reasoningTokens',
]);
const INTEGER_COLUMNS = Object.freeze([
  'tokens_input', 'tokens_output', 'duration_ms', 'retry_count',
]);

// Mirrors aggregateTokenUsage()'s grouping keys exactly so the per-bucket
// coverage is computed over the same records the pure module aggregated.
const GROUP_KEY_FNS = Object.freeze({
  byTask: (record) => record.taskId ?? 'unattributed',
  byStatus: (record) => record.status ?? 'unknown',
  byProvider: (record) => record.provider ?? 'unattributed',
  byModel: (record) => `${record.provider ?? 'unattributed'} / ${record.model ?? 'unattributed'}`,
  byDevice: (record) => record.device,
  byOverhead: (record) => record.overheadKind,
  byTaskType: (record) => record.taskType ?? 'unknown',
  byStage: (record) => record.stage ?? 'unknown',
  byAgent: (record) => record.agent ?? 'unattributed',
  byPeriod: (record) => (record.recordedAt === null ? 'undated' : record.recordedAt.slice(0, 10)),
});

export const TOKEN_ACCOUNTING_API_LIMITATIONS = Object.freeze([
  'Read-only: reads local resource_usage rows for the explicit project and window only; no provider API, network, invoice, DSH session log, workspace sweep or write is performed.',
  'resource_usage records only tokens_input and tokens_output. cachedInputTokens, cacheWriteInputTokens and reasoningTokens are not recorded: totals are null (never zero-filled or inferred) and fieldCoverage.recordsWithValue is 0.',
  'device and overheadKind are not recorded columns: every record is reported as device "unknown" and overheadKind "unknown"; no inference from provider, retry_count or task_type is applied.',
  'provider and model are the recorded resource_usage column values only; null becomes the group key "unattributed". They are not verified provider identities.',
  'provenance "measured" is an app-ledger label for recorded numeric counts; it is not provider-reported or provider-verified usage (providerReported:false).',
  'resource_usage has no success/status or task id column, so tokensPerSuccessfulTask is insufficient_data and must not be rendered as 0.',
  'A single dedicated SELECT reads every resource_usage row for the project (no LIMIT 1000) and the pure applyMeasurementWindow runs on those rows. No row cap is applied, so source.truncated is false and includedRows === totalRowsInWindow.',
  'The window is inclusive on normalized recordedAt. Rows whose recorded_at or token values cannot be normalized are excluded from totals and counted in source.invalidRows; rows without a usable timestamp are counted in source.excluded.undated.',
  'SQLite integer columns are read as BigInt and range-checked per row before conversion. A legacy row holding an integer outside the JavaScript safe range is excluded and counted in source.invalidRows instead of failing the whole project view; valid rows keep exact numeric totals.',
  'DSH session usage (for example the 75M turn badge) is not app resource_usage and is never read, imported or presented by this route.',
]);

const BASE_NOTES = Object.freeze([
  'totalTokens = inputTokens + outputTokens (reported_input_plus_output); cached, cache-write and reasoning counts are never added to it.',
  'fieldCoverage.recordsWithValue counts included records with a non-null value for that field; recordsWithValue 0 means the field is not recorded (render "not recorded", not 0).',
  'provenance buckets are separate: measured = counted resource_usage row, estimated = cost_class local_estimated, unavailable = cost_class unavailable or no token counts; combined mixes them for display only.',
]);

const provenanceSemantics = Object.freeze({
  providerReported: false,
  appRecorded: true,
  measured: 'numeric token counts recorded on a resource_usage row; NOT provider-verified',
  estimated: 'row cost_class is local_estimated',
  unavailable: 'row cost_class is unavailable or no token counts were recorded',
  note: 'No provider API, invoice or DSH session log was consulted.',
});

const ISO_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/;

function daysInMonth(year, month) {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/**
 * Strict ISO-8601 timestamp parser for the `until` bound. Date-time only, an
 * explicit Z or ±HH:MM offset, 1-3 fractional digits; rejects calendar
 * rollovers such as 2026-02-31. Returns epoch milliseconds or null.
 */
export function parseUntilTimestamp(value) {
  if (typeof value !== 'string') return null;
  const match = ISO_TIMESTAMP_RE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  if (match[8] !== 'Z') {
    const offsetHour = Number(match[8].slice(1, 3));
    const offsetMinute = Number(match[8].slice(4, 6));
    if (offsetHour > 23 || offsetMinute > 59) return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function invalidQuery() {
  return {
    ok: false, status: 400, code: TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery,
    body: { ok: false, error: 'invalid token accounting query', code: TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery },
  };
}

/**
 * Parse the strict query allowlist. Unknown keys, duplicate keys and malformed
 * values all return the same fixed 400 body; no request value is echoed.
 */
export function parseTokenAccountingQuery(searchParams) {
  let params;
  try {
    params = searchParams instanceof URLSearchParams
      ? searchParams
      : new URLSearchParams(String(searchParams ?? ''));
  } catch {
    return invalidQuery();
  }
  const seen = new Set();
  let projectIdRaw = null;
  let windowDaysRaw = null;
  let untilRaw = null;
  for (const [key, value] of params) {
    if (!TOKEN_ACCOUNTING_QUERY_KEYS.includes(key) || seen.has(key)) return invalidQuery();
    seen.add(key);
    if (key === 'projectId') projectIdRaw = value;
    else if (key === 'windowDays') windowDaysRaw = value;
    else untilRaw = value;
  }
  if (projectIdRaw === null) {
    return {
      ok: false, status: 400, code: TOKEN_ACCOUNTING_ERROR_CODES.projectRequired,
      body: { ok: false, error: 'projectId is required', code: TOKEN_ACCOUNTING_ERROR_CODES.projectRequired },
    };
  }
  const projectId = projectIdRaw.trim();
  if (!projectId || projectId.length > TOKEN_ACCOUNTING_MAX_PROJECT_ID_LENGTH) return invalidQuery();

  let windowDays = TOKEN_ACCOUNTING_DEFAULT_WINDOW_DAYS;
  if (windowDaysRaw !== null) {
    if (!/^(?:[1-9]|[1-8][0-9]|90)$/.test(windowDaysRaw)) return invalidQuery();
    windowDays = Number(windowDaysRaw);
  }
  let untilMs = null;
  if (untilRaw !== null) {
    untilMs = parseUntilTimestamp(untilRaw);
    if (untilMs === null) return invalidQuery();
  }
  return { ok: true, query: { projectId, windowDays, untilMs } };
}

/**
 * Resolve the inclusive [from, to] measurement window ending at `until` (or
 * the explicit server now when `until` is absent). Both boundaries are ISO
 * UTC instants; windowDays stays out of normalizeMeasurementWindow and is
 * added back by the caller.
 */
export function resolveTokenAccountingWindow({ windowDays, untilMs = null, nowMs }) {
  const toMs = untilMs === null ? nowMs : untilMs;
  const fromMs = toMs - windowDays * DAY_MS;
  const normalized = normalizeMeasurementWindow({
    from: new Date(fromMs).toISOString(),
    to: new Date(toMs).toISOString(),
  });
  return {
    from: normalized.from,
    to: normalized.to,
    field: normalized.field,
    bounds: normalized.bounds,
    windowDays,
  };
}

/** Per-field value availability over normalized records. */
export function fieldCoverageFor(records) {
  const coverage = {};
  for (const field of COVERAGE_FIELDS) {
    let recordsWithValue = 0;
    for (const record of records) {
      if (record[field] !== null && record[field] !== undefined) recordsWithValue += 1;
    }
    coverage[field] = {
      recordsWithValue,
      recordsWithoutValue: records.length - recordsWithValue,
      available: recordsWithValue > 0,
    };
  }
  return coverage;
}

// A bucket's numeric sums keep the pure module's values, except that a field
// with zero coverage becomes null instead of a misleading 0 (optional
// cached/reasoning fields always; headline totals only when records exist but
// none carries the field). Empty buckets keep the pure zero totals.
function coverageAwareBucket(bucket, records) {
  const fieldCoverage = fieldCoverageFor(records);
  const out = { ...bucket, fieldCoverage };
  for (const field of COVERAGE_FIELDS) {
    if (fieldCoverage[field].recordsWithValue !== 0) continue;
    if (OPTIONAL_COVERAGE_FIELDS.includes(field) || records.length > 0) out[field] = null;
  }
  return out;
}

function enrichBucketWithProvenance(bucket, records) {
  const out = coverageAwareBucket(bucket, records);
  const measured = records.filter((record) => record.provenance === 'measured');
  const estimated = records.filter((record) => record.provenance === 'estimated');
  const unavailable = records.filter((record) => record.provenance === 'unavailable');
  out.measured = coverageAwareBucket(bucket.measured, measured);
  out.estimated = coverageAwareBucket(bucket.estimated, estimated);
  out.unavailable = coverageAwareBucket(bucket.unavailable, unavailable);
  out.combined = coverageAwareBucket(bucket.combined, records);
  return out;
}

function enrichGroups(groups, included) {
  const enriched = {};
  for (const [name, buckets] of Object.entries(groups)) {
    const keyOf = Object.hasOwn(GROUP_KEY_FNS, name) ? GROUP_KEY_FNS[name] : null;
    if (!keyOf) { enriched[name] = buckets; continue; }
    const members = new Map();
    for (const record of included) {
      const key = keyOf(record);
      if (!members.has(key)) members.set(key, []);
      members.get(key).push(record);
    }
    enriched[name] = buckets.map((bucket) => enrichBucketWithProvenance(bucket, members.get(bucket.key) ?? []));
  }
  return enriched;
}

function buildNotes({ includedRows, recordsWithCounts, recordsWithoutTokenCounts, invalidRows }) {
  const notes = [...BASE_NOTES];
  if (includedRows === 0) {
    notes.push('No provider token usage recorded in the selected window (0 records included).');
  } else if (recordsWithCounts === 0) {
    notes.push(`No provider token usage recorded: ${includedRows} included resource_usage row(s) carry no tokens_input/tokens_output counts.`);
  } else {
    notes.push(`${recordsWithCounts} of ${includedRows} included records carry recorded token counts; ${recordsWithoutTokenCounts} record(s) have no token counts (unavailable).`);
  }
  if (invalidRows > 0) {
    notes.push(`${invalidRows} resource_usage row(s) for this project could not be normalized and are excluded from totals (source.invalidRows); raw values are not echoed.`);
  }
  return notes;
}

/**
 * Read resource_usage rows without letting one legacy unsafe integer brick the
 * project. node:sqlite throws while materialising a row whose INTEGER column
 * is outside the safe JS number range (e.g. tokens_input = 2^53 inserted before
 * the write validator was fixed). Reading integers as BigInt lets us range
 * check each value: representable rows become ordinary numbers, and rows with
 * an out-of-range integer are handed back only as a count so the caller can
 * report them through source.invalidRows. Nothing is clamped or fabricated.
 */
function readResourceUsageRowsTolerantly(db, projectId) {
  const statement = db.prepare(
    'SELECT * FROM resource_usage WHERE project_id = ? ORDER BY recorded_at DESC, rowid DESC',
  );
  if (typeof statement.setReadBigInts !== 'function') {
    // Older drivers: keep the historical all-or-nothing read.
    return { rows: statement.all(projectId), unrepresentableRows: 0 };
  }
  statement.setReadBigInts(true);
  const rawRows = statement.all(projectId);
  const rows = [];
  let unrepresentableRows = 0;
  for (const raw of rawRows) {
    let representable = true;
    const row = {};
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value !== 'bigint') { row[key] = value; continue; }
      if (value > SAFE_INTEGER_BIGINT || value < MIN_SAFE_INTEGER_BIGINT) {
        representable = false;
        break;
      }
      row[key] = Number(value);
    }
    if (!representable) { unrepresentableRows += 1; continue; }
    rows.push(row);
  }
  return { rows, unrepresentableRows };
}

function rowHasNonSafeIntegerColumn(row) {
  // SQLite may hand a huge integral value back as a REAL (not BigInt); a
  // non-safe number here is just as unreadable for exact aggregation.
  for (const column of INTEGER_COLUMNS) {
    const value = row[column];
    if (typeof value === 'number' && !Number.isSafeInteger(value)) return true;
  }
  return false;
}

/**
 * Build the complete view for one existing project. Returns null when the
 * project id is unknown (the route maps that to a fixed 404).
 */
export function buildTokenAccountingView({ db, projectId, windowDays, untilMs = null, nowMs }) {
  const project = db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(projectId);
  if (!project) return null;
  if (!Number.isFinite(nowMs)) throw new TypeError('tokenAccountingApi: nowMs must be a finite epoch millisecond value');
  const window = resolveTokenAccountingWindow({ windowDays, untilMs, nowMs });

  // Dedicated SELECT: every resource_usage row for this explicit project, no
  // LIMIT 1000. The pure module's applyMeasurementWindow (Date.parse based)
  // decides window membership so non-millisecond ISO timestamps at a boundary
  // are not lost to lexicographic SQL comparison.
  const { rows, unrepresentableRows } = readResourceUsageRowsTolerantly(db, projectId);
  const normalized = [];
  let invalidRows = unrepresentableRows;
  for (const row of rows) {
    if (rowHasNonSafeIntegerColumn(row)) {
      invalidRows += 1;
      continue;
    }
    try {
      // The current schema has no device/overhead columns. Override the pure
      // adapter's provider/retry inference with an explicit unknown, keeping
      // deviceInferred/overheadInferred false.
      normalized.push(normalizeResourceUsageRow({ ...row, device: 'unknown', overheadKind: 'unknown' }));
    } catch {
      invalidRows += 1;
    }
  }

  const measurementWindow = { from: window.from, to: window.to };
  const aggregate = aggregateTokenUsage(normalized, { window: measurementWindow });
  const { included } = applyMeasurementWindow(normalized, measurementWindow);

  const totals = enrichBucketWithProvenance(aggregate.totals, included);
  const recordsWithCounts = included.filter((record) => record.totalTokens !== null).length;
  const recordsWithoutTokenCounts = included.length - recordsWithCounts;
  const includedRows = included.length;
  const source = {
    table: 'resource_usage',
    totalRows: rows.length + unrepresentableRows,
    usableRows: normalized.length,
    invalidRows,
    totalRowsInWindow: includedRows,
    includedRows,
    truncated: false,
    rowsOutsideWindow: normalized.length - includedRows,
    excluded: aggregate.excluded,
  };

  const view = {
    schema: TOKEN_ACCOUNTING_API_SCHEMA,
    generatedAt: new Date(nowMs).toISOString(),
    scope: { projectId: project.id, workspaceId: project.workspace_id },
    window,
    source,
    recordsWithCounts,
    recordsWithoutTokenCounts,
    provenance: { ...aggregate.totals.byProvenance },
    provenanceSemantics,
    totals,
    fieldCoverage: fieldCoverageFor(included),
    groups: enrichGroups(aggregate.groups, included),
    tokensPerSuccessfulTask: aggregate.tokensPerSuccessfulTask,
    limitations: [
      ...TOKEN_ACCOUNTING_API_LIMITATIONS,
      ...aggregate.limitations.map((line) => `tokenAccounting module: ${line}`),
    ],
    notes: buildNotes({
      includedRows, recordsWithCounts, recordsWithoutTokenCounts, invalidRows,
    }),
  };
  return view;
}

/**
 * Register the GET-only owner route on an existing Hono app.
 * deps:
 *  - db: SQLite handle (SELECT only here)
 *  - now(): epoch ms clock (app passes v7NowFn; no hidden Date.now fallback)
 *  - isInstanceOwner(authContext): boolean (when auth is configured)
 *  - authorizeProject(c, ctx, projectId): optional adjacent-analytics cost
 *      predicate; returns a denial Response or null
 */
export function registerTokenAccountingRoute(app, deps = {}) {
  const { db, now, isInstanceOwner, authorizeProject = null } = deps;
  if (!app || typeof app.get !== 'function') throw new TypeError('registerTokenAccountingRoute: app.get is required');
  if (!db || typeof db.prepare !== 'function') throw new TypeError('registerTokenAccountingRoute: db is required');
  if (typeof now !== 'function') throw new TypeError('registerTokenAccountingRoute: now must be a function');
  if (typeof isInstanceOwner !== 'function') throw new TypeError('registerTokenAccountingRoute: isInstanceOwner must be a function');

  app.get(TOKEN_ACCOUNTING_ROUTE_PATH, (c) => {
    c.header('cache-control', 'no-store');
    const ctx = c.get('authContext') ?? null;
    if (ctx && isInstanceOwner(ctx) !== true) {
      return c.json({
        error: 'this route is restricted to the instance owner until per-principal authorization is wired',
        code: 'authz/route-not-wired',
      }, 403);
    }
    let parsed;
    try { parsed = parseTokenAccountingQuery(new URL(c.req.url).searchParams); }
    catch { parsed = invalidQuery(); }
    if (!parsed.ok) return c.json(parsed.body, parsed.status);
    const { projectId, windowDays, untilMs } = parsed.query;

    const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
    if (!project) {
      return c.json({
        ok: false, error: 'project not found', code: TOKEN_ACCOUNTING_ERROR_CODES.projectNotFound,
      }, 404);
    }
    if (ctx && typeof authorizeProject === 'function') {
      const denied = authorizeProject(c, ctx, project.id);
      if (denied) return denied;
    }

    let nowMs;
    try { nowMs = Number(now()); } catch { nowMs = NaN; }
    if (!Number.isFinite(nowMs)) {
      return c.json({ ok: false, error: 'token accounting clock unavailable', code: 'token_accounting/clock_unavailable' }, 500);
    }
    let view;
    try {
      view = buildTokenAccountingView({ db, projectId, windowDays, untilMs, nowMs });
    } catch {
      return c.json({ ok: false, error: 'token accounting unavailable', code: 'token_accounting/unavailable' }, 500);
    }
    if (!view) {
      return c.json({
        ok: false, error: 'project not found', code: TOKEN_ACCOUNTING_ERROR_CODES.projectNotFound,
      }, 404);
    }
    return c.json({ ok: true, schema: TOKEN_ACCOUNTING_API_SCHEMA, view }, 200);
  });
}
