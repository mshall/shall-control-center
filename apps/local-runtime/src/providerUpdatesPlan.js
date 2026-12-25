// V7 B2 — read-only provider-updates plan/eligibility explanation view.
//
// Route wired in app.js: GET /api/v1/v7/routing/updates/plan
//
// There is no persisted provider-update inventory yet: providerUpdates.js is a
// pure decision core and is not wired to durable state. This module therefore
// accepts owner-supplied, strictly bounded observations on the GET query and
// projects them through the existing pure update functions into a deterministic
// view: per-component update status, eligible five-stage plans and explicit
// per-offer eligibility blockers. It is not a live provider probe and it never
// downloads, installs, switches, rolls back, persists or dispatches anything.
//
// Purity: no database, filesystem, environment, network, randomness or child
// process access. The caller supplies `now` (epoch milliseconds or ISO-8601
// with a zone; the runtime's injected clock when the query omits it). Every
// returned view is deep-frozen, and identical inputs give byte-identical JSON.
//
// Response projection deliberately copies only derived structured metadata:
// free-form inputs (release notes, compatibility notes, license text/labels,
// authorization actor, active model identifiers and checksum error detail) are
// never echoed. Error messages are fixed and content-free so rejected query
// values are never echoed either.

import {
  ProviderUpdatesError,
  buildUpdateInventory,
  normalizeUpdateOffer,
  checkProviderUpdates,
  planProviderUpdate,
} from '../../../packages/shall-product/src/providerUpdates.js';

export const PROVIDER_UPDATES_PLAN_EXPLANATION_SCHEMA = 'shall.providerUpdates.planExplanation.v1';
export const PROVIDER_UPDATES_PLAN_PATH = '/api/v1/v7/routing/updates/plan';

/** Tight transport bounds for the GET query string (not the pure module's). */
export const UPDATE_PLAN_LIMITS = Object.freeze({
  maxQueryLength: 32_768,
  maxQueryPairs: 8,
  maxInventoryEntries: 32,
  maxOffers: 32,
  maxActivityModels: 32,
  maxJsonDepth: 8,
  maxJsonNodes: 4_096,
  maxJsonFieldLength: 24_576,
  maxNowLength: 64,
});

/** Every query parameter accepted by the update plan route. */
export const UPDATE_PLAN_QUERY_FIELDS = Object.freeze([
  'inventory', 'offers', 'authorized', 'activity', 'diskFreeBytes', 'licenseAccepted', 'now',
]);

const QUERY_FIELD_SET = new Set(UPDATE_PLAN_QUERY_FIELDS);
const INVENTORY_ENTRY_KEYS = new Set(['id', 'provider', 'component', 'version', 'digest']);
const OFFER_KEYS = new Set([
  'id', 'componentId', 'provider', 'component', 'fromVersion', 'toVersion',
  'fromDigest', 'toDigest', 'releaseNotes', 'downloadBytes', 'diskRequiredBytes',
  'diskFreeBytes', 'checksum', 'checksumStatus', 'checksumError',
  'license', 'licenseAcceptanceRequired', 'compatibility',
]);
const LICENSE_KEYS = new Set(['name', 'version', 'acceptanceRequired']);
const COMPATIBILITY_KEYS = new Set(['compatible', 'supported', 'notes', 'reason', 'checkedAt']);
const ACTIVITY_KEYS = new Set(['activeRuns', 'activeModels']);

/**
 * Fixed explanation strings for every blocker code the pure update core can
 * return. They are authored here so no blocker message (which may embed
 * caller-supplied identifiers) is copied into the response.
 */
export const UPDATE_PLAN_BLOCKER_EXPLANATIONS = Object.freeze({
  not_installed: 'The offered component is not present in the supplied inventory.',
  unauthorized: 'The update has no explicit authorization.',
  incompatible: 'The offer is marked incompatible with this installation.',
  compatibility_unknown: 'Update compatibility has not been observed.',
  activity_unknown: 'Idle state is unknown; both active runs and active models must be observed.',
  active_runs: 'The update is blocked while runs are active.',
  active_models: 'The update is blocked while models are loaded.',
  version_mismatch: 'The installed version does not match the offer baseline.',
  digest_mismatch: 'The installed digest does not match the offer baseline digest.',
  baseline_digest_missing: 'The offer does not include the installed baseline digest.',
  target_digest_missing: 'The offer does not include the target version digest.',
  not_newer: 'The offer target version is not newer than its baseline.',
  checksum_missing: 'The offer does not include a checksum.',
  checksum_invalid: 'The offer checksum is not a valid sha256 checksum.',
  license_metadata_missing: 'The offer does not state whether license acceptance is required.',
  license_not_accepted: 'The license must be explicitly accepted before applying.',
  download_size_missing: 'The offer does not include the download size.',
  disk_requirement_missing: 'The offer does not include the required disk space.',
  disk_free_unknown: 'Free disk space has not been observed.',
  disk_insufficient: 'Free disk space is lower than the required disk space.',
});

export class ProviderUpdatesPlanError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'ProviderUpdatesPlanError';
    this.code = code;
    this.status = 400;
  }
}

function fail(code, message) {
  throw new ProviderUpdatesPlanError(code, message);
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
  return fail('provider_updates_plan/invalid_boolean', `${field} must be true, false, 1 or 0`);
}

function parseNonNegativeInteger(value, field) {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) {
    fail('provider_updates_plan/invalid_integer', `${field} must be a non-negative base-10 integer`);
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number)) {
    fail('provider_updates_plan/value_out_of_bounds', `${field} must be a safe non-negative integer`);
  }
  return number;
}

function parseNow(value) {
  if (value.length > UPDATE_PLAN_LIMITS.maxNowLength) {
    fail('provider_updates_plan/value_too_long', `now exceeds ${UPDATE_PLAN_LIMITS.maxNowLength} characters`);
  }
  if (/^\d+$/.test(value)) {
    const ms = Number(value);
    if (!Number.isSafeInteger(ms) || !Number.isFinite(new Date(ms).getTime())) {
      fail('provider_updates_plan/invalid_now', 'now must be a valid epoch millisecond timestamp');
    }
    return ms;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    || !Number.isFinite(Date.parse(value))) {
    fail('provider_updates_plan/invalid_now', 'now must be an ISO-8601 timestamp with a zone or epoch milliseconds');
  }
  return value;
}

function entriesFromQuery(query) {
  let entries;
  if (typeof query === 'string') {
    if (query.length > UPDATE_PLAN_LIMITS.maxQueryLength) {
      fail('provider_updates_plan/query_too_large', `query exceeds ${UPDATE_PLAN_LIMITS.maxQueryLength} characters`);
    }
    const params = new URLSearchParams(query.startsWith('?') ? query.slice(1) : query);
    entries = [...params.entries()];
  } else if (query instanceof URLSearchParams) {
    if (query.toString().length > UPDATE_PLAN_LIMITS.maxQueryLength) {
      fail('provider_updates_plan/query_too_large', `query exceeds ${UPDATE_PLAN_LIMITS.maxQueryLength} characters`);
    }
    entries = [...query.entries()];
  } else {
    fail('provider_updates_plan/invalid_query', 'query must be a URLSearchParams or a query string');
  }
  if (entries.length > UPDATE_PLAN_LIMITS.maxQueryPairs) {
    fail('provider_updates_plan/query_too_large',
      `query has more than ${UPDATE_PLAN_LIMITS.maxQueryPairs} parameters`);
  }
  return entries;
}

function parseJsonField(value, field) {
  if (value.length > UPDATE_PLAN_LIMITS.maxJsonFieldLength) {
    fail('provider_updates_plan/value_too_long',
      `${field} exceeds ${UPDATE_PLAN_LIMITS.maxJsonFieldLength} characters`);
  }
  try {
    return JSON.parse(value);
  } catch {
    return fail('provider_updates_plan/invalid_json', `${field} must be valid JSON`);
  }
}

function assertJsonBounds(value, field) {
  let nodes = 0;
  const stack = [[value, 1]];
  while (stack.length > 0) {
    const [current, depth] = stack.pop();
    nodes += 1;
    if (nodes > UPDATE_PLAN_LIMITS.maxJsonNodes) {
      fail('provider_updates_plan/json_too_large', `${field} contains too many JSON values`);
    }
    if (depth > UPDATE_PLAN_LIMITS.maxJsonDepth) {
      fail('provider_updates_plan/json_too_deep', `${field} exceeds the JSON nesting bound`);
    }
    if (Array.isArray(current)) {
      for (let index = current.length - 1; index >= 0; index -= 1) stack.push([current[index], depth + 1]);
    } else if (isRecord(current)) {
      for (const child of Object.values(current)) stack.push([child, depth + 1]);
    }
  }
}

function assertOnlyKeys(record, allowed, what) {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      fail('provider_updates_plan/unknown_field', `${what} contains an unsupported field`);
    }
  }
}

function validateInventoryInput(value) {
  if (!Array.isArray(value)) {
    fail('provider_updates_plan/invalid_inventory', 'inventory must be a JSON array of installed components');
  }
  if (value.length > UPDATE_PLAN_LIMITS.maxInventoryEntries) {
    fail('provider_updates_plan/too_many_entries',
      `inventory accepts at most ${UPDATE_PLAN_LIMITS.maxInventoryEntries} entries`);
  }
  for (const entry of value) {
    if (!isRecord(entry)) {
      fail('provider_updates_plan/invalid_inventory', 'each inventory entry must be a JSON object');
    }
    assertOnlyKeys(entry, INVENTORY_ENTRY_KEYS, 'an inventory entry');
  }
  assertJsonBounds(value, 'inventory');
}

function validateOffersInput(value) {
  if (!Array.isArray(value)) {
    fail('provider_updates_plan/invalid_offers', 'offers must be a JSON array of update offers');
  }
  if (value.length > UPDATE_PLAN_LIMITS.maxOffers) {
    fail('provider_updates_plan/too_many_entries',
      `offers accepts at most ${UPDATE_PLAN_LIMITS.maxOffers} entries`);
  }
  for (const offer of value) {
    if (!isRecord(offer)) {
      fail('provider_updates_plan/invalid_offers', 'each offer must be a JSON object');
    }
    assertOnlyKeys(offer, OFFER_KEYS, 'an offer');
    if (isRecord(offer.license)) assertOnlyKeys(offer.license, LICENSE_KEYS, 'an offer license');
    if (isRecord(offer.compatibility)) {
      assertOnlyKeys(offer.compatibility, COMPATIBILITY_KEYS, 'offer compatibility');
    }
  }
  assertJsonBounds(value, 'offers');
}

function validateActivityInput(value) {
  if (!isRecord(value)) {
    fail('provider_updates_plan/invalid_activity', 'activity must be a JSON object with activeRuns and activeModels');
  }
  assertOnlyKeys(value, ACTIVITY_KEYS, 'activity');
  if (value.activeModels !== undefined && value.activeModels !== null) {
    if (!Array.isArray(value.activeModels)) {
      fail('provider_updates_plan/invalid_activity', 'activity.activeModels must be an array');
    }
    if (value.activeModels.length > UPDATE_PLAN_LIMITS.maxActivityModels) {
      fail('provider_updates_plan/too_many_entries',
        `activity.activeModels accepts at most ${UPDATE_PLAN_LIMITS.maxActivityModels} entries`);
    }
  }
  assertJsonBounds(value, 'activity');
}

/**
 * Parse and validate the update-plan GET query into plain explanation inputs.
 * No input value is echoed in an error. `now` is null when the runtime should
 * use its injected clock instead. No state is read or written here.
 */
export function parseUpdatePlanQuery(query) {
  const entries = entriesFromQuery(query);
  const seen = new Set();
  const out = {
    inventory: [],
    offers: [],
    authorized: false,
    activity: undefined,
    diskFreeBytes: undefined,
    licenseAccepted: false,
    now: null,
  };

  for (const [field, raw] of entries) {
    if (!QUERY_FIELD_SET.has(field)) {
      fail('provider_updates_plan/unknown_query_field', 'query contains an unsupported parameter');
    }
    if (seen.has(field)) {
      fail('provider_updates_plan/duplicate_query_field', `${field} must not be repeated`);
    }
    seen.add(field);
    const value = raw.trim();
    if (!value) fail('provider_updates_plan/empty_value', `${field} must not be empty`);

    if (field === 'inventory') {
      const parsed = parseJsonField(value, field);
      validateInventoryInput(parsed);
      out.inventory = parsed;
    } else if (field === 'offers') {
      const parsed = parseJsonField(value, field);
      validateOffersInput(parsed);
      out.offers = parsed;
    } else if (field === 'activity') {
      const parsed = parseJsonField(value, field);
      validateActivityInput(parsed);
      out.activity = parsed;
    } else if (field === 'authorized') {
      out.authorized = parseBoolean(value, field);
    } else if (field === 'licenseAccepted') {
      out.licenseAccepted = parseBoolean(value, field);
    } else if (field === 'diskFreeBytes') {
      out.diskFreeBytes = parseNonNegativeInteger(value, field);
    } else if (field === 'now') {
      out.now = parseNow(value);
    }
  }
  return out;
}

function pureCall(fn) {
  try {
    return fn();
  } catch (error) {
    if (error instanceof ProviderUpdatesError || error?.name === 'ProviderUpdatesError') {
      const code = typeof error.code === 'string' && error.code
        ? error.code
        : 'provider_updates_plan/invalid_input';
      // Fixed message only: the pure error message can embed supplied ids.
      throw new ProviderUpdatesPlanError(
        code, 'the supplied observation was rejected by provider updates validation',
      );
    }
    throw error;
  }
}

function projectStage(stage) {
  return {
    order: stage.order,
    id: stage.id,
    label: stage.label,
    requires: [...stage.requires],
    mutatesActive: stage.mutatesActive,
  };
}

function projectPlan(plan) {
  return {
    schema: plan.schema,
    planId: plan.planId,
    offerId: plan.offerId,
    componentId: plan.componentId,
    provider: plan.provider,
    component: plan.component,
    from: { version: plan.from.version, digest: plan.from.digest },
    to: { version: plan.to.version, digest: plan.to.digest },
    checksumSha256: plan.checksumSha256,
    downloadBytes: plan.downloadBytes,
    disk: {
      requiredBytes: plan.disk.requiredBytes,
      freeBytes: plan.disk.freeBytes,
      projectedFreeBytes: plan.disk.projectedFreeBytes,
      shortfallBytes: plan.disk.shortfallBytes,
    },
    license: {
      acceptanceRequired: plan.license.acceptanceRequired,
      accepted: plan.license.accepted,
    },
    compatibility: {
      compatible: plan.compatibility.compatible,
      checkedAt: plan.compatibility.checkedAt,
    },
    rollbackOption: {
      available: plan.rollbackOption.available,
      targetVersion: plan.rollbackOption.targetVersion,
      targetDigest: plan.rollbackOption.targetDigest,
      retention: plan.rollbackOption.retention,
      description: plan.rollbackOption.description,
    },
    createdAt: plan.createdAt,
    stages: plan.stages.map(projectStage),
    invariants: { ...plan.invariants },
  };
}

function projectExclusion(result, offer) {
  const checks = result.eligibility.checks;
  return {
    eligible: false,
    offerId: offer.id,
    componentId: offer.componentId,
    provider: offer.provider,
    component: offer.component,
    fromVersion: offer.fromVersion,
    toVersion: offer.toVersion,
    blockers: result.eligibility.blockers.map((blocker) => ({
      code: blocker.code,
      message: UPDATE_PLAN_BLOCKER_EXPLANATIONS[blocker.code]
        ?? 'The update eligibility gate blocked this offer.',
    })),
    checks: {
      authorized: checks.authorization.authorized,
      compatibility: { compatible: checks.compatibility.compatible },
      activity: {
        known: checks.activity.known,
        idle: checks.activity.idle,
        activeRuns: checks.activity.activeRuns,
        activeModelCount: checks.activity.activeModelCount,
      },
      disk: {
        downloadBytes: checks.disk.downloadBytes,
        requiredBytes: checks.disk.requiredBytes,
        freeBytes: checks.disk.freeBytes,
        sufficient: checks.disk.sufficient,
        shortfallBytes: checks.disk.shortfallBytes,
      },
      license: {
        acceptanceRequired: checks.license.acceptanceRequired,
        accepted: checks.license.accepted,
      },
      checksum: { status: checks.checksum.status },
      baseline: {
        installedVersion: checks.baseline.installedVersion,
        offerFromVersion: checks.baseline.offerFromVersion,
        toVersion: checks.baseline.toVersion,
        versionMatches: checks.baseline.versionMatches,
        digestMatches: checks.baseline.digestMatches,
        newer: checks.baseline.newer,
      },
    },
  };
}

/**
 * Build the deterministic read-only update-plan explanation from explicit
 * observations. Exported for direct fixture tests; the HTTP route goes through
 * parseUpdatePlanQuery/explainProviderUpdatesPlanFromUrl.
 */
export function explainProviderUpdatesPlan({
  inventory = [],
  offers = [],
  authorized = false,
  activity,
  diskFreeBytes,
  licenseAccepted = false,
  now,
} = {}) {
  if (typeof authorized !== 'boolean') {
    fail('provider_updates_plan/invalid_boolean', 'authorized must be a boolean');
  }
  if (typeof licenseAccepted !== 'boolean') {
    fail('provider_updates_plan/invalid_boolean', 'licenseAccepted must be a boolean');
  }
  if (now === undefined || now === null) {
    fail('provider_updates_plan/missing_clock', 'an explicit clock value is required');
  }
  validateInventoryInput(inventory);
  validateOffersInput(offers);
  if (activity !== undefined && activity !== null) validateActivityInput(activity);

  const inventoryRecord = pureCall(() => buildUpdateInventory(inventory));
  const normalizedOffers = pureCall(() => offers.map((offer) => normalizeUpdateOffer(offer)));
  normalizedOffers.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const check = pureCall(() => checkProviderUpdates({
    inventory: inventoryRecord,
    offers: normalizedOffers,
    now,
    diskFreeBytes,
  }));

  const plans = [];
  const excluded = [];
  for (const offer of normalizedOffers) {
    const result = pureCall(() => planProviderUpdate({
      offer,
      inventory: inventoryRecord,
      authorization: authorized,
      activity,
      diskFreeBytes,
      licenseAccepted,
      now,
    }));
    if (result.eligible) plans.push(projectPlan(result.plan));
    else excluded.push(projectExclusion(result, offer));
  }

  return deepFreeze({
    schema: PROVIDER_UPDATES_PLAN_EXPLANATION_SCHEMA,
    evaluatedAt: check.checkedAt,
    observationSource: 'owner_supplied_query',
    liveInventoryObserved: false,
    advisoryOnly: true,
    readOnly: true,
    counts: {
      inventory: check.counts.components,
      offers: normalizedOffers.length,
      eligible: plans.length,
      excluded: excluded.length,
      unmatchedOffers: check.unmatchedOffers.length,
      current: check.counts.current,
      updateAvailable: check.counts.updateAvailable,
      ahead: check.counts.ahead,
      noOffer: check.counts.noOffer,
    },
    inventoryStatus: check.entries.map((entry) => ({
      componentId: entry.componentId,
      provider: entry.provider,
      component: entry.component,
      installedVersion: entry.installed.version,
      status: entry.status,
      latestVersion: entry.latestVersion,
    })),
    unmatchedOffers: check.unmatchedOffers.map((offer) => ({
      offerId: offer.id,
      componentId: offer.componentId,
      provider: offer.provider,
      component: offer.component,
      toVersion: offer.toVersion,
    })),
    plans,
    excluded,
  });
}

/**
 * Parse the raw request URL's query, then explain with the query `now` or the
 * caller-supplied clock. URL parsing is the only web-standard global used; it
 * performs no I/O.
 */
export function explainProviderUpdatesPlanFromUrl(rawUrl, { now } = {}) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    fail('provider_updates_plan/invalid_url', 'a valid absolute request URL is required');
  }
  const parsed = parseUpdatePlanQuery(url.search);
  return explainProviderUpdatesPlan({
    ...parsed,
    now: parsed.now === null ? now : parsed.now,
  });
}
