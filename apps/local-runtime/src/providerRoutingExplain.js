// V7 B2 — read-only provider-routing explanation view over the pure routing core.
//
// Route wired in app.js: GET /api/v1/v7/routing/explain
//
// This module is side-effect free: it parses a bounded query into a routing
// request and projects the pure `decideProviderRoute` result as a stable
// `ranked[]` / `excluded[]` explanation. It never reads or writes the database,
// filesystem, environment, network, provider adapters or credentials; it never
// dispatches, probes, retries, charges or mutates persisted state. The caller
// supplies the owner-observed inventory/policy/runtime and the injected clock.
//
// Explanation contract:
//   - query fields are an explicit allow-list with tight lengths and integer
//     bounds (much tighter than the pure module's own array/string maxima);
//     unknown, repeated, empty, malformed or over-bound inputs throw a 400
//     ProviderRoutingExplainError with a fixed, content-free message;
//   - `ranked[]` holds the routes usable under the requested mode in selection
//     order: the selected route (if any), then the `lower_ranked` eligible
//     alternatives with their pure score/cost and a boolean `selectable`;
//   - `excluded[]` holds every other evaluated candidate with a primary
//     `reasonCode`, the full `reasonCodes[]` list and the pure module's short
//     `reason`; request-excluded ids appear with `excluded_by_request`;
//   - `gateEligibleCandidateIds` is the pure module's zero-blocker ranking
//     before strict-mode narrowing (so strict mode can show an eligible route
//     as excluded with `strict_model_fixed` while still listing it there);
//   - the raw inventory, policy, runtime spend internals and stored state are
//     never copied into the response; only derived decision fields are exposed;
//   - no field here is authority to dispatch: a selected route is advisory.

import {
  ROUTING_MODES, PREFERENCES, SENSITIVITY_LEVELS,
  decideProviderRoute, normalizeInventoryEntry,
} from '../../../packages/shall-product/src/providerRouting.js';

export const PROVIDER_ROUTING_EXPLANATION_SCHEMA = 'shall.providerRouting.explanation.v1';
export const PROVIDER_ROUTING_EXPLAIN_PATH = '/api/v1/v7/routing/explain';

/** Tight transport bounds for the GET query string (not the pure module's). */
export const ROUTING_EXPLAIN_LIMITS = Object.freeze({
  maxQueryLength: 4096,
  maxQueryPairs: 64,
  maxListEntries: 32,
  maxListItemLength: 128,
  maxModelIdLength: 200,
  maxProviderLength: 120,
  maxNowLength: 64,
  maxContextTokens: 100_000_000,
  maxMemoryBudgetMb: 10_000_000,
  maxBudgetLimitMinor: 1_000_000_000,
  maxEstimatedTokens: 1_000_000_000,
});

/** Every query parameter accepted by the explain route. */
export const ROUTING_EXPLAIN_QUERY_FIELDS = Object.freeze([
  'mode', 'modelId', 'provider', 'preference', 'sensitivity', 'localOnly',
  'requiredCapabilities', 'requiredTools', 'contextTokens', 'memoryBudgetMb',
  'minQuality', 'budgetLimitMinor', 'estimatedTokens', 'excludeCandidateIds', 'now',
]);

const QUERY_FIELD_SET = new Set(ROUTING_EXPLAIN_QUERY_FIELDS);
const LIST_FIELDS = new Set(['requiredCapabilities', 'requiredTools', 'excludeCandidateIds']);
const INTEGER_FIELDS = new Map([
  ['contextTokens', ROUTING_EXPLAIN_LIMITS.maxContextTokens],
  ['memoryBudgetMb', ROUTING_EXPLAIN_LIMITS.maxMemoryBudgetMb],
  ['minQuality', 100],
  ['budgetLimitMinor', ROUTING_EXPLAIN_LIMITS.maxBudgetLimitMinor],
  ['estimatedTokens', ROUTING_EXPLAIN_LIMITS.maxEstimatedTokens],
]);

export class ProviderRoutingExplainError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'ProviderRoutingExplainError';
    this.code = code;
    this.status = 400;
  }
}

function fail(code, message) {
  throw new ProviderRoutingExplainError(code, message);
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function parseBoolean(value, field) {
  if (value === '1' || value === 'true') return true;
  if (value === '0' || value === 'false') return false;
  return fail('routing_explain/invalid_boolean', `${field} must be true, false, 1 or 0`);
}

function parseEnum(value, field, allowed) {
  if (allowed.includes(value)) return value;
  return fail('routing_explain/invalid_enum', `${field} must be one of ${allowed.join(', ')}`);
}

function parseText(value, field, max) {
  const trimmed = value.trim();
  if (!trimmed) fail('routing_explain/empty_value', `${field} must not be empty`);
  if (trimmed.length > max) {
    fail('routing_explain/value_too_long', `${field} exceeds ${max} characters`);
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    fail('routing_explain/invalid_text', `${field} must not contain control characters`);
  }
  return trimmed;
}

function parseInteger(value, field, max) {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) {
    fail('routing_explain/invalid_integer', `${field} must be a non-negative base-10 integer`);
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number > max) {
    fail('routing_explain/value_out_of_bounds', `${field} must be between 0 and ${max}`);
  }
  return number;
}

function parseList(value, field) {
  const items = value.split(',').map((item) => item.trim());
  if (items.length > ROUTING_EXPLAIN_LIMITS.maxListEntries) {
    fail('routing_explain/list_too_long', `${field} accepts at most ${ROUTING_EXPLAIN_LIMITS.maxListEntries} entries`);
  }
  for (const item of items) {
    if (!item) {
      fail('routing_explain/invalid_list', `${field} must be a comma-separated list of non-empty values`);
    }
    if (item.length > ROUTING_EXPLAIN_LIMITS.maxListItemLength) {
      fail('routing_explain/value_too_long', `${field} entries exceed ${ROUTING_EXPLAIN_LIMITS.maxListItemLength} characters`);
    }
    if (/[\u0000-\u001f\u007f]/.test(item)) {
      fail('routing_explain/invalid_text', `${field} entries must not contain control characters`);
    }
  }
  return items;
}

function parseNow(value) {
  if (value.length > ROUTING_EXPLAIN_LIMITS.maxNowLength) {
    fail('routing_explain/value_too_long', `now exceeds ${ROUTING_EXPLAIN_LIMITS.maxNowLength} characters`);
  }
  if (/^\d+$/.test(value)) {
    const ms = Number(value);
    if (!Number.isSafeInteger(ms) || !Number.isFinite(new Date(ms).getTime())) {
      fail('routing_explain/invalid_now', 'now must be a valid epoch millisecond timestamp');
    }
    return ms;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    || !Number.isFinite(Date.parse(value))) {
    fail('routing_explain/invalid_now', 'now must be an ISO-8601 timestamp with a zone or epoch milliseconds');
  }
  return value;
}

function entriesFromQuery(query) {
  let entries;
  if (typeof query === 'string') {
    if (query.length > ROUTING_EXPLAIN_LIMITS.maxQueryLength) {
      fail('routing_explain/query_too_large', `query exceeds ${ROUTING_EXPLAIN_LIMITS.maxQueryLength} characters`);
    }
    const params = new URLSearchParams(query.startsWith('?') ? query.slice(1) : query);
    entries = [...params.entries()];
  } else if (query instanceof URLSearchParams) {
    if (query.toString().length > ROUTING_EXPLAIN_LIMITS.maxQueryLength) {
      fail('routing_explain/query_too_large', `query exceeds ${ROUTING_EXPLAIN_LIMITS.maxQueryLength} characters`);
    }
    entries = [...query.entries()];
  } else {
    fail('routing_explain/invalid_query', 'query must be a URLSearchParams or a query string');
  }
  if (entries.length > ROUTING_EXPLAIN_LIMITS.maxQueryPairs) {
    fail('routing_explain/query_too_large', `query has more than ${ROUTING_EXPLAIN_LIMITS.maxQueryPairs} parameters`);
  }
  return entries;
}

/**
 * Parse and validate the explain GET query into a pure routing request.
 * Returns `{ request, now }`; `now` is null when the caller should use the
 * injected server clock. Never touches stored state or the environment.
 */
export function parseRoutingExplainQuery(query) {
  const entries = entriesFromQuery(query);
  const seen = new Set();
  const request = {};
  let now = null;

  for (const [field, raw] of entries) {
    if (!QUERY_FIELD_SET.has(field)) {
      fail('routing_explain/unknown_query_field', `unsupported query parameter: ${field.slice(0, 80)}`);
    }
    if (seen.has(field)) {
      fail('routing_explain/duplicate_query_field', `${field} must not be repeated`);
    }
    seen.add(field);
    const value = raw.trim();
    if (!value) fail('routing_explain/empty_value', `${field} must not be empty`);

    if (field === 'mode') request.mode = parseEnum(value, field, ROUTING_MODES);
    else if (field === 'preference') request.preference = parseEnum(value, field, PREFERENCES);
    else if (field === 'sensitivity') request.sensitivity = parseEnum(value, field, SENSITIVITY_LEVELS);
    else if (field === 'modelId') request.modelId = parseText(value, field, ROUTING_EXPLAIN_LIMITS.maxModelIdLength);
    else if (field === 'provider') request.provider = parseText(value, field, ROUTING_EXPLAIN_LIMITS.maxProviderLength);
    else if (field === 'localOnly') request.localOnly = parseBoolean(value, field);
    else if (LIST_FIELDS.has(field)) request[field] = parseList(value, field);
    else if (INTEGER_FIELDS.has(field)) request[field] = parseInteger(value, field, INTEGER_FIELDS.get(field));
    else if (field === 'now') now = parseNow(value);
  }

  return { request, now };
}

function normalizeRequestForMetadata(inventory) {
  return inventory.map((entry) => normalizeInventoryEntry(entry));
}

/**
 * Project a pure decision into a deterministic explanation. Exported for
 * direct fixture tests; the HTTP route goes through explainProviderRouting.
 */
export function buildProviderRoutingExplanation(decision, inventory) {
  if (!isRecord(decision) || !Array.isArray(decision.rejected)) {
    fail('routing_explain/invalid_decision', 'a pure provider routing decision is required');
  }
  if (!Array.isArray(inventory)) {
    fail('routing_explain/invalid_inventory', 'inventory must be an array');
  }
  const normalized = normalizeRequestForMetadata(inventory);
  const metaById = new Map(normalized.map((entry) => [entry.id, entry]));
  const rejectedById = new Map(decision.rejected.map((entry) => [entry.candidateId, entry]));
  const selectedId = decision.selected?.candidateId ?? null;

  const lowerRanked = decision.rejected
    .filter((entry) => entry.code === 'lower_ranked')
    .sort((a, b) => {
      const ar = Number.isInteger(a.rank) ? a.rank : Number.MAX_SAFE_INTEGER;
      const br = Number.isInteger(b.rank) ? b.rank : Number.MAX_SAFE_INTEGER;
      const ac = String(a.candidateId);
      const bc = String(b.candidateId);
      return ar - br || (ac < bc ? -1 : ac > bc ? 1 : 0);
    });

  const rankedIds = [];
  if (selectedId !== null) rankedIds.push(selectedId);
  for (const entry of lowerRanked) {
    if (!rankedIds.includes(entry.candidateId)) rankedIds.push(entry.candidateId);
  }

  const ranked = rankedIds.map((candidateId, index) => {
    const selected = selectedId === candidateId ? decision.selected : null;
    const rejected = rejectedById.get(candidateId) ?? null;
    const meta = metaById.get(candidateId) ?? null;
    return {
      rank: index + 1,
      candidateId,
      provider: meta?.provider ?? rejected?.provider ?? null,
      model: meta?.model ?? rejected?.model ?? null,
      version: meta?.version ?? null,
      locality: meta?.locality ?? null,
      billingRoute: meta?.billingRoute ?? null,
      selected: Boolean(selected),
      selectable: Boolean(selected) || rejected?.code === 'lower_ranked',
      reasonCode: selected ? 'selected' : (rejected?.code ?? 'eligible'),
      reason: selected ? 'selected by the router' : (rejected?.reason ?? 'eligible route'),
      score: selected ? selected.score : (typeof rejected?.score === 'number' ? rejected.score : null),
      estimatedCostMinor: selected
        ? selected.estimatedCostMinor
        : (typeof rejected?.estimatedCostMinor === 'number' ? rejected.estimatedCostMinor : null),
    };
  });

  const excluded = [];
  for (const rejected of decision.rejected) {
    if (rejected.code === 'lower_ranked') continue;
    excluded.push({
      candidateId: rejected.candidateId,
      provider: rejected.provider ?? null,
      model: rejected.model ?? null,
      reasonCode: rejected.code,
      reasonCodes: [...rejected.codes],
      reason: rejected.reason,
      retryAt: rejected.retryAt ?? null,
      estimatedCostMinor: rejected.estimatedCostMinor ?? null,
    });
  }

  // The pure module filters `request.excludeCandidateIds` before evaluation,
  // so they have no rejected/eligible record. Make those exclusions explicit.
  const evaluatedIds = new Set([
    ...decision.eligibleCandidateIds,
    ...decision.rejected.map((entry) => entry.candidateId),
  ]);
  let excludedByRequest = 0;
  for (const meta of normalized) {
    if (evaluatedIds.has(meta.id)) continue;
    excludedByRequest += 1;
    excluded.push({
      candidateId: meta.id,
      provider: meta.provider,
      model: meta.model,
      reasonCode: 'excluded_by_request',
      reasonCodes: ['excluded_by_request'],
      reason: 'excluded by request.excludeCandidateIds',
      retryAt: null,
      estimatedCostMinor: null,
    });
  }

  return deepFreeze({
    schema: PROVIDER_ROUTING_EXPLANATION_SCHEMA,
    decisionSchema: decision.schema,
    decidedAt: decision.decidedAt,
    mode: decision.mode,
    preference: decision.preference,
    localOnly: decision.localOnly,
    outcome: decision.outcome,
    selected: decision.selected,
    reason: decision.reason,
    ranked,
    excluded,
    gateEligibleCandidateIds: [...decision.eligibleCandidateIds],
    blockers: decision.blockers,
    options: decision.options,
    waitUntil: decision.waitUntil,
    strict: decision.strict,
    counts: {
      ...decision.counts,
      ranked: ranked.length,
      excluded: excluded.length,
      excludedByRequest,
    },
  });
}

/**
 * Validate nothing here beyond delegation: the query is already parsed into a
 * pure request; `decideProviderRoute` owns all policy/inventory/clock
 * validation. No inputs are mutated.
 */
export function explainProviderRouting({ inventory, policy, runtime, request = {}, now } = {}) {
  const decision = decideProviderRoute({ inventory, policy, runtime, request, now });
  return buildProviderRoutingExplanation(decision, inventory);
}
