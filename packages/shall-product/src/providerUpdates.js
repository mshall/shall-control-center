/**
 * V7 B2.2 — pure deterministic provider/component update manager core.
 *
 * This module is the safe decision and state-transition layer for provider
 * updates. It inventories installed components, evaluates pending offers and
 * gates their application, then models a staged update with checksum
 * verification, a smoke-test gate, an explicit switch, a retained previous
 * version and rollback/resume.
 *
 * Purity contract:
 *   - no network, filesystem, database, timers, randomness or wall clock;
 *   - every operation that observes or records time requires caller `now`;
 *   - IDs are caller-injectable or deterministic content hashes (no UUIDs);
 *   - inputs are never mutated; returned views/states/plans are deep-frozen;
 *   - identical inputs always produce byte-identical JSON.
 *
 * Honesty contract:
 *   - the module never downloads, installs, executes or deletes anything;
 *     callers supply the observed free disk, authorization, idle state,
 *     downloaded-artifact checksum and smoke result;
 *   - the active version pointer changes only in `switchProviderUpdate`
 *     (guarded by fresh authorization and idle state) or rollback/resume of an
 *     already-switched update (guarded by idle state);
 *   - a successful checksum is required before smoke tests can start; a
 *     passing smoke result is required before the switch; the previous version
 *     stays retained until an explicit prune after success;
 *   - a failed/crashed smoke test or an interrupted update leaves the previous
 *     version active (or restores it when the switch had already happened).
 */

import { createHash } from 'node:crypto';

export const PROVIDER_UPDATES_INVENTORY_SCHEMA = 'shall.providerUpdates.inventory.v1';
export const PROVIDER_UPDATES_CHECK_SCHEMA = 'shall.providerUpdates.check.v1';
export const PROVIDER_UPDATES_ELIGIBILITY_SCHEMA = 'shall.providerUpdates.eligibility.v1';
export const PROVIDER_UPDATES_PLAN_SCHEMA = 'shall.providerUpdates.plan.v1';
export const PROVIDER_UPDATES_PLAN_RESULT_SCHEMA = 'shall.providerUpdates.planResult.v1';
export const PROVIDER_UPDATES_STATE_SCHEMA = 'shall.providerUpdates.state.v1';

export const UPDATE_CHECK_STATUSES = Object.freeze([
  'current', 'update_available', 'ahead', 'no_offer',
]);

export const UPDATE_PHASES = Object.freeze([
  'staged', 'checksum_verified', 'smoke_testing', 'smoke_passed',
  'switched', 'succeeded', 'rolled_back',
]);

export const SMOKE_TEST_OUTCOMES = Object.freeze(['passed', 'failed', 'crashed']);

/**
 * Every blocker code that can make an offer ineligible, in display order.
 * A failed eligibility check never throws for absent metadata; it returns
 * these structured blockers instead.
 */
export const ELIGIBILITY_BLOCKER_CODES = Object.freeze([
  'not_installed',
  'unauthorized',
  'incompatible',
  'compatibility_unknown',
  'activity_unknown',
  'active_runs',
  'active_models',
  'version_mismatch',
  'digest_mismatch',
  'baseline_digest_missing',
  'target_digest_missing',
  'not_newer',
  'checksum_missing',
  'checksum_invalid',
  'license_metadata_missing',
  'license_not_accepted',
  'download_size_missing',
  'disk_requirement_missing',
  'disk_free_unknown',
  'disk_insufficient',
]);

const BLOCKER_ORDER = new Map(ELIGIBILITY_BLOCKER_CODES.map((code, index) => [code, index]));

export const PROVIDER_UPDATE_STAGES = Object.freeze([
  'stage', 'verify_checksum', 'smoke_test', 'switch_active', 'commit',
]);

export const SHA256_CHECKSUM_FORMAT = 'sha256:<64 lowercase hex characters>';

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const SHA256_RAW_RE = /^[0-9a-fA-F]{64}$/;
const MAX_RELEASE_NOTES = 20_000;
const MAX_TEXT = 500;

export class ProviderUpdatesError extends Error {
  constructor(code, message, details = {}) {
    super(`${code}: ${message}`);
    this.name = 'ProviderUpdatesError';
    this.code = code;
    this.details = details;
  }
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const iso = (ms) => new Date(ms).toISOString();

function fail(code, message, details = {}) {
  throw new ProviderUpdatesError(code, message, details);
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function cloneValue(value) {
  if (Array.isArray(value)) return value.map(cloneValue);
  if (isObject(value)) {
    const out = {};
    for (const [key, child] of Object.entries(value)) out[key] = cloneValue(child);
    return out;
  }
  return value;
}

function parseTime(value, field, code = 'provider_updates/invalid_input') {
  let ms = null;
  if (typeof value === 'number' && Number.isFinite(value)) ms = value;
  else if (value instanceof Date && Number.isFinite(value.getTime())) ms = value.getTime();
  else if (typeof value === 'string' && value.trim()) ms = Date.parse(value);
  if (ms === null || !Number.isFinite(ms)) {
    fail(code, `${field} must be an ISO-8601 timestamp, Date or epoch milliseconds`);
  }
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) fail(code, `${field} is outside the supported date range`);
  return ms;
}

function requireNow(value) {
  if (value === undefined || value === null) {
    fail('provider_updates/missing_clock', 'now is required; this module has no wall-clock fallback');
  }
  return parseTime(value, 'now', 'provider_updates/invalid_clock');
}

function optionalIso(value, field, code = 'provider_updates/invalid_input') {
  if (value === undefined || value === null) return null;
  return iso(parseTime(value, field, code));
}

function text(value, field, { required = false, max = MAX_TEXT, code = 'provider_updates/invalid_input' } = {}) {
  if (value === undefined || value === null) {
    if (required) fail(code, `${field} is required`);
    return null;
  }
  if (typeof value !== 'string') fail(code, `${field} must be a string`);
  const trimmed = value.trim();
  if (required && !trimmed) fail(code, `${field} is required`);
  if (trimmed.length > max) fail(code, `${field} exceeds ${max} characters`);
  return trimmed || null;
}

function nonNegativeInteger(value, field, { nullable = true, code = 'provider_updates/invalid_input' } = {}) {
  if (value === undefined || value === null) {
    if (nullable) return null;
    fail(code, `${field} is required and must be a non-negative integer`);
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail(code, `${field} must be a non-negative integer`);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Versions, digests and checksums
// ---------------------------------------------------------------------------

function parseSemverValue(value) {
  if (typeof value !== 'string') return null;
  const match = SEMVER_RE.exec(value);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

function validVersion(value, field, code = 'provider_updates/invalid_input') {
  if (typeof value !== 'string' || !value.trim()) fail(code, `${field} must be a semantic version`);
  const trimmed = value.trim();
  const parsed = parseSemverValue(trimmed);
  if (!parsed) fail(code, `${field} must be a semantic version (for example 1.2.3 or 1.2.3-rc.1)`);
  return { value: trimmed, parsed };
}

/**
 * Compare two semantic versions without build metadata. Returns -1, 0 or 1 and
 * throws ProviderUpdatesError for invalid input (no best-effort coercion).
 */
export function compareVersions(a, b) {
  const left = validVersion(a, 'version').parsed;
  const right = validVersion(b, 'version').parsed;
  for (const part of ['major', 'minor', 'patch']) {
    if (left[part] !== right[part]) return left[part] < right[part] ? -1 : 1;
  }
  const lp = left.prerelease;
  const rp = right.prerelease;
  if (lp.length === 0 && rp.length === 0) return 0;
  if (lp.length === 0) return 1;
  if (rp.length === 0) return -1;
  const length = Math.max(lp.length, rp.length);
  for (let i = 0; i < length; i += 1) {
    if (i >= lp.length) return -1;
    if (i >= rp.length) return 1;
    const li = lp[i];
    const ri = rp[i];
    if (li === ri) continue;
    const lNum = /^\d+$/.test(li);
    const rNum = /^\d+$/.test(ri);
    if (lNum && rNum) return Number(li) < Number(ri) ? -1 : 1;
    if (lNum) return -1;
    if (rNum) return 1;
    return cmp(li, ri);
  }
  return 0;
}

/**
 * Parse a SHA-256 checksum into canonical `sha256:<64 lowercase hex>` form.
 * Accepts the canonical string or `{ algorithm: 'sha256', value|sha256|hex }`.
 * Returns null when missing or malformed; callers decide whether that blocks.
 */
export function parseSha256Checksum(value) {
  let hex = null;
  if (typeof value === 'string') {
    const match = /^sha256:([0-9a-fA-F]{64})$/i.exec(value.trim());
    if (match) hex = match[1];
  } else if (isObject(value)) {
    const algorithm = typeof value.algorithm === 'string' ? value.algorithm.trim().toLowerCase() : '';
    const candidate = value.value ?? value.sha256 ?? value.hex;
    if (algorithm === 'sha256' && typeof candidate === 'string' && SHA256_RAW_RE.test(candidate.trim())) {
      hex = candidate.trim();
    }
  }
  if (hex === null) return null;
  return `sha256:${hex.toLowerCase()}`;
}

function canonicalDigest(value, field, code = 'provider_updates/invalid_input') {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') fail(code, `${field} must be sha256:<64 hex characters>`);
  const trimmed = value.trim();
  const match = /^sha256:([0-9a-fA-F]{64})$/i.exec(trimmed) || /^([0-9a-fA-F]{64})$/.exec(trimmed);
  if (!match) fail(code, `${field} must be sha256:<64 hex characters>`);
  return `sha256:${match[1].toLowerCase()}`;
}

// ---------------------------------------------------------------------------
// Installed inventory
// ---------------------------------------------------------------------------

function normalizeInstalledEntry(raw, index = null) {
  const where = index === null ? 'installed component' : `inventory[${index}]`;
  const code = 'provider_updates/invalid_inventory';
  if (!isObject(raw)) fail(code, `${where} must be an object`);
  const provider = text(raw.provider, `${where}.provider`, { required: true, max: 200, code });
  const component = text(raw.component, `${where}.component`, { required: true, max: 200, code });
  const id = raw.id === undefined || raw.id === null
    ? `${provider}/${component}`
    : text(raw.id, `${where}.id`, { required: true, max: 300, code });
  const version = validVersion(raw.version, `${where}.version`, code).value;
  const digest = canonicalDigest(raw.digest, `${where}.digest`, code);
  if (digest === null) fail(code, `${where}.digest is required (sha256:<64 hex characters>)`);
  return { id, provider, component, version, digest };
}

/**
 * Normalize and freeze the installed provider/component inventory. Entries are
 * sorted by id so the result is independent of input order. Duplicate ids are
 * invalid. Each entry carries `{ id, provider, component, version, digest }`.
 */
export function buildUpdateInventory(entries) {
  if (!Array.isArray(entries)) {
    fail('provider_updates/invalid_inventory', 'inventory must be an array of installed components');
  }
  const seen = new Set();
  const out = entries.map((entry, index) => {
    const normalized = normalizeInstalledEntry(entry, index);
    if (seen.has(normalized.id)) {
      fail('provider_updates/invalid_inventory', `duplicate inventory id "${normalized.id}"`);
    }
    seen.add(normalized.id);
    return normalized;
  });
  out.sort((a, b) => cmp(a.id, b.id));
  return deepFreeze({ schema: PROVIDER_UPDATES_INVENTORY_SCHEMA, entries: out });
}

function inventoryEntries(input) {
  if (Array.isArray(input)) return buildUpdateInventory(input).entries;
  if (isObject(input) && Array.isArray(input.entries)) return buildUpdateInventory(input.entries).entries;
  fail('provider_updates/invalid_inventory', 'inventory must be an array or { entries: [...] }');
}

// ---------------------------------------------------------------------------
// Update offers
// ---------------------------------------------------------------------------

function normalizeLicense(raw, code) {
  let licenseInput = {};
  if (typeof raw.license === 'string') {
    licenseInput = { name: raw.license };
  } else if (raw.license !== undefined && raw.license !== null) {
    if (!isObject(raw.license)) fail(code, 'offer.license must be a string or object');
    licenseInput = raw.license;
  }
  const requested = licenseInput.acceptanceRequired !== undefined
    ? licenseInput.acceptanceRequired
    : raw.licenseAcceptanceRequired;
  let acceptanceRequired = null;
  if (typeof requested === 'boolean') acceptanceRequired = requested;
  else if (requested !== undefined && requested !== null) {
    fail(code, 'offer license acceptanceRequired must be a boolean');
  }
  return {
    name: text(licenseInput.name, 'offer.license.name', { max: 200, code }),
    version: text(licenseInput.version, 'offer.license.version', { max: 100, code }),
    acceptanceRequired,
  };
}

function normalizeCompatibility(raw, code) {
  let compatible = null;
  let notes = null;
  let checkedAt = null;
  if (raw === undefined || raw === null) {
    return { compatible, notes, checkedAt };
  }
  if (typeof raw === 'boolean') {
    return { compatible: raw, notes: null, checkedAt: null };
  }
  if (!isObject(raw)) fail(code, 'offer.compatibility must be a boolean or object');
  const rawCompatible = raw.compatible !== undefined ? raw.compatible : raw.supported;
  if (rawCompatible !== undefined && rawCompatible !== null) {
    if (typeof rawCompatible !== 'boolean') fail(code, 'offer.compatibility.compatible must be a boolean');
    compatible = rawCompatible;
  }
  notes = text(raw.notes ?? raw.reason, 'offer.compatibility.notes', { max: 1000, code });
  checkedAt = optionalIso(raw.checkedAt, 'offer.compatibility.checkedAt', code);
  return { compatible, notes, checkedAt };
}

/**
 * Normalize and freeze one update offer. Missing optional gate metadata is
 * preserved as null + a checksumStatus, so eligibility can refuse it with a
 * structured blocker instead of guessing. Malformed types still throw.
 */
export function normalizeUpdateOffer(raw) {
  const code = 'provider_updates/invalid_offer';
  if (!isObject(raw)) fail(code, 'offer must be an object');
  const provider = text(raw.provider, 'offer.provider', { required: true, max: 200, code });
  const component = text(raw.component, 'offer.component', { required: true, max: 200, code });
  const componentId = raw.componentId === undefined || raw.componentId === null
    ? `${provider}/${component}`
    : text(raw.componentId, 'offer.componentId', { required: true, max: 300, code });
  const fromVersion = validVersion(raw.fromVersion, 'offer.fromVersion', code).value;
  const toVersion = validVersion(raw.toVersion, 'offer.toVersion', code).value;
  const id = raw.id === undefined || raw.id === null
    ? `${componentId}@${toVersion}`
    : text(raw.id, 'offer.id', { required: true, max: 300, code });

  const releaseNotes = text(raw.releaseNotes, 'offer.releaseNotes', { max: MAX_RELEASE_NOTES, code });
  const downloadBytes = nonNegativeInteger(raw.downloadBytes, 'offer.downloadBytes', { code });
  const diskRequiredBytes = nonNegativeInteger(raw.diskRequiredBytes, 'offer.diskRequiredBytes', { code });
  const diskFreeBytes = nonNegativeInteger(raw.diskFreeBytes, 'offer.diskFreeBytes', { code });
  const fromDigest = canonicalDigest(raw.fromDigest, 'offer.fromDigest', code);
  const toDigest = canonicalDigest(raw.toDigest, 'offer.toDigest', code);

  const checksum = parseSha256Checksum(raw.checksum);
  let checksumStatus;
  let checksumError = null;
  if (checksum !== null) {
    checksumStatus = 'valid';
  } else if (raw.checksum === undefined || raw.checksum === null) {
    if (raw.checksumStatus === 'invalid' || raw.checksumStatus === 'missing') {
      checksumStatus = raw.checksumStatus;
      checksumError = typeof raw.checksumError === 'string' ? raw.checksumError : null;
    } else {
      checksumStatus = 'missing';
      checksumError = 'offer.checksum is missing';
    }
  } else {
    checksumStatus = 'invalid';
    checksumError = `offer.checksum must use the ${SHA256_CHECKSUM_FORMAT} format`;
  }

  const license = normalizeLicense(raw, code);
  const compatibility = normalizeCompatibility(raw.compatibility, code);
  const rollbackOption = {
    available: true,
    targetVersion: fromVersion,
    targetDigest: fromDigest,
    retention: 'until_success',
    description: 'The previous version is retained and can be restored by an idle rollback.',
  };

  return deepFreeze({
    id,
    componentId,
    provider,
    component,
    fromVersion,
    toVersion,
    fromDigest,
    toDigest,
    releaseNotes,
    downloadBytes,
    diskRequiredBytes,
    diskFreeBytes,
    license,
    licenseAcceptanceRequired: license.acceptanceRequired,
    compatibility,
    checksum,
    checksumSha256: checksum === null ? null : checksum.slice(7),
    checksumStatus,
    checksumError,
    rollbackOption,
  });
}

/**
 * Add the local disk-impact view (download size, peak staging requirement,
 * observed free space, sufficiency, shortfall and projected free space).
 */
export function describeUpdateOffer(offer, { diskFreeBytes } = {}) {
  const normalized = normalizeUpdateOffer(offer);
  const rawFree = diskFreeBytes !== undefined ? diskFreeBytes : normalized.diskFreeBytes;
  const freeBytes = nonNegativeInteger(rawFree, 'diskFreeBytes', {
    code: 'provider_updates/invalid_input',
  });
  const requiredBytes = normalized.diskRequiredBytes;
  const sufficient = freeBytes !== null && requiredBytes !== null ? freeBytes >= requiredBytes : null;
  const shortfallBytes = freeBytes !== null && requiredBytes !== null
    ? Math.max(0, requiredBytes - freeBytes)
    : null;
  const projectedFreeBytes = freeBytes !== null && requiredBytes !== null
    ? freeBytes - requiredBytes
    : null;
  return deepFreeze({
    ...normalized,
    diskImpact: {
      downloadBytes: normalized.downloadBytes,
      requiredBytes,
      freeBytes,
      sufficient,
      shortfallBytes,
      projectedFreeBytes,
    },
  });
}

/**
 * Build a pending update offer relative to the installed component. A release
 * feed supplies only the target metadata; baseline version/digest come from
 * the installed record. No freshness, authorization or idle claim is made here.
 */
export function buildPendingUpdateOffer({ installed, release, id, diskFreeBytes } = {}) {
  if (!isObject(release)) fail('provider_updates/invalid_offer', 'release must be an object');
  const current = normalizeInstalledEntry(installed);
  const raw = {
    id: id ?? release.id,
    componentId: current.id,
    provider: current.provider,
    component: current.component,
    fromVersion: current.version,
    fromDigest: current.digest,
    toVersion: release.toVersion ?? release.version,
    toDigest: release.toDigest ?? release.digest,
    releaseNotes: release.releaseNotes,
    downloadBytes: release.downloadBytes,
    diskRequiredBytes: release.diskRequiredBytes,
    diskFreeBytes: diskFreeBytes !== undefined ? diskFreeBytes : release.diskFreeBytes,
    license: release.license,
    licenseAcceptanceRequired: release.licenseAcceptanceRequired,
    compatibility: release.compatibility,
    checksum: release.checksum,
  };
  return describeUpdateOffer(normalizeUpdateOffer(raw), {
    diskFreeBytes: raw.diskFreeBytes,
  });
}

// ---------------------------------------------------------------------------
// Update checks (current / latest / ahead)
// ---------------------------------------------------------------------------

/**
 * Compare every installed component with the latest offered version. Read-only
 * metadata view: no authorization/idle/disk gate is applied here. Use
 * checkUpdateEligibility/planProviderUpdate for gating.
 */
export function checkProviderUpdates({ inventory, offers, now, diskFreeBytes } = {}) {
  const nowMs = requireNow(now);
  const entries = inventoryEntries(inventory);
  if (!Array.isArray(offers)) fail('provider_updates/invalid_offer', 'offers must be an array');
  const normalizedOffers = offers.map((offer) => normalizeUpdateOffer(offer));
  const offerIds = new Set();
  for (const offer of normalizedOffers) {
    if (offerIds.has(offer.id)) {
      fail('provider_updates/invalid_offer', `duplicate offer id "${offer.id}"`);
    }
    offerIds.add(offer.id);
  }
  const freeObservation = diskFreeBytes === undefined
    ? undefined
    : nonNegativeInteger(diskFreeBytes, 'diskFreeBytes', { code: 'provider_updates/invalid_input' });

  const byComponent = new Map();
  for (const offer of normalizedOffers) {
    if (!byComponent.has(offer.componentId)) byComponent.set(offer.componentId, []);
    byComponent.get(offer.componentId).push(offer);
  }
  for (const list of byComponent.values()) {
    list.sort((a, b) => {
      const versionOrder = compareVersions(b.toVersion, a.toVersion);
      return versionOrder !== 0 ? versionOrder : cmp(a.id, b.id);
    });
  }

  const knownComponents = new Set(entries.map((entry) => entry.id));
  const updates = [];
  const checkEntries = entries.map((entry) => {
    const candidates = byComponent.get(entry.id) ?? [];
    const latest = candidates.length > 0 ? candidates[0] : null;
    let status = 'no_offer';
    if (latest !== null) {
      const versionOrder = compareVersions(latest.toVersion, entry.version);
      if (versionOrder > 0) status = 'update_available';
      else if (versionOrder === 0) status = 'current';
      else status = 'ahead';
    }
    const view = latest === null
      ? null
      : describeUpdateOffer(latest, { diskFreeBytes: freeObservation });
    if (status === 'update_available') updates.push(view);
    return {
      componentId: entry.id,
      provider: entry.provider,
      component: entry.component,
      installed: { version: entry.version, digest: entry.digest },
      status,
      latestVersion: latest === null ? null : latest.toVersion,
      latest: view,
      update: status === 'update_available' ? view : null,
      baseline: latest === null ? null : {
        versionMatches: latest.fromVersion === entry.version,
        digestMatches: latest.fromDigest !== null && latest.fromDigest === entry.digest,
        expectedVersion: latest.fromVersion,
        expectedDigest: latest.fromDigest,
      },
    };
  });

  const unmatchedOffers = normalizedOffers
    .filter((offer) => !knownComponents.has(offer.componentId))
    .map((offer) => ({
      id: offer.id,
      componentId: offer.componentId,
      provider: offer.provider,
      component: offer.component,
      toVersion: offer.toVersion,
    }))
    .sort((a, b) => cmp(a.id, b.id));

  const counts = {
    components: checkEntries.length,
    current: checkEntries.filter((entry) => entry.status === 'current').length,
    updateAvailable: checkEntries.filter((entry) => entry.status === 'update_available').length,
    ahead: checkEntries.filter((entry) => entry.status === 'ahead').length,
    noOffer: checkEntries.filter((entry) => entry.status === 'no_offer').length,
    updates: updates.length,
    unmatchedOffers: unmatchedOffers.length,
    totalDownloadBytes: updates.reduce((sum, offer) => sum + (offer.downloadBytes ?? 0), 0),
    totalDiskRequiredBytes: updates.reduce((sum, offer) => sum + (offer.diskRequiredBytes ?? 0), 0),
    diskFreeBytes: freeObservation ?? null,
  };

  return deepFreeze({
    schema: PROVIDER_UPDATES_CHECK_SCHEMA,
    checkedAt: iso(nowMs),
    entries: checkEntries,
    updates,
    unmatchedOffers,
    counts,
  });
}

// ---------------------------------------------------------------------------
// Eligibility gates
// ---------------------------------------------------------------------------

function normalizeAuthorization(raw) {
  if (raw === true) return { authorized: true, actor: null, authorizedAt: null };
  if (raw === undefined || raw === null || raw === false) {
    return { authorized: false, actor: null, authorizedAt: null };
  }
  if (!isObject(raw)) return { authorized: false, actor: null, authorizedAt: null };
  const actor = typeof raw.actor === 'string' && raw.actor.trim() ? raw.actor.trim().slice(0, 200) : null;
  const authorizedAt = raw.authorizedAt === undefined || raw.authorizedAt === null
    ? null
    : optionalIso(raw.authorizedAt, 'authorization.authorizedAt');
  return { authorized: raw.authorized === true, actor, authorizedAt };
}

function normalizeActivity(raw) {
  const code = 'provider_updates/invalid_activity';
  if (raw === undefined || raw === null) {
    return {
      known: false, idle: false, activeRuns: null, activeModels: null, activeModelCount: null,
    };
  }
  if (!isObject(raw)) {
    fail(code, 'activity must be an object with activeRuns and activeModels');
  }
  let activeRuns = null;
  if (raw.activeRuns !== undefined && raw.activeRuns !== null) {
    activeRuns = nonNegativeInteger(raw.activeRuns, 'activity.activeRuns', { nullable: false, code });
  }
  let activeModels = null;
  if (raw.activeModels !== undefined && raw.activeModels !== null) {
    if (!Array.isArray(raw.activeModels)) {
      fail(code, 'activity.activeModels must be an array of identifiers');
    }
    const models = [];
    for (const model of raw.activeModels) {
      if (typeof model !== 'string' || !model.trim() || model.length > 300) {
        fail(code, 'activity.activeModels must contain non-empty strings of at most 300 characters');
      }
      models.push(model.trim());
    }
    activeModels = [...new Set(models)].sort(cmp);
  }
  const known = activeRuns !== null && activeModels !== null;
  const idle = known && activeRuns === 0 && activeModels.length === 0;
  return {
    known,
    idle,
    activeRuns,
    activeModels,
    activeModelCount: activeModels === null ? null : activeModels.length,
  };
}

function makeBlocker(code, message, details = {}) {
  return { code, message, details };
}

function sortBlockers(blockers) {
  const unique = new Map();
  for (const blocker of blockers) {
    if (!unique.has(blocker.code)) unique.set(blocker.code, blocker);
  }
  return [...unique.values()].sort((a, b) => BLOCKER_ORDER.get(a.code) - BLOCKER_ORDER.get(b.code));
}

function activityBlockers(activity) {
  const blockers = [];
  if (!activity.known) {
    blockers.push(makeBlocker(
      'activity_unknown',
      'Idle state is unknown; both activeRuns and activeModels are required (no active runs or models).',
    ));
  }
  if (activity.activeRuns !== null && activity.activeRuns > 0) {
    blockers.push(makeBlocker(
      'active_runs',
      `Cannot apply an update while ${activity.activeRuns} active run(s) exist.`,
      { activeRuns: activity.activeRuns },
    ));
  }
  if (activity.activeModels !== null && activity.activeModels.length > 0) {
    blockers.push(makeBlocker(
      'active_models',
      `Cannot apply an update while active models are loaded (${activity.activeModels.join(', ')}).`,
      { activeModels: [...activity.activeModels], activeModelCount: activity.activeModels.length },
    ));
  }
  return sortBlockers(blockers);
}

/**
 * Full eligibility gate for applying an offer: explicit authorization,
 * verified compatibility, idle activity (zero active runs and active models),
 * exact installed baseline version + digest, a newer target version, a valid
 * SHA-256 checksum, license acceptance when required, download size and enough
 * free disk. Every failed gate is a structured blocker; nothing is thrown for
 * missing gate metadata.
 */
export function checkUpdateEligibility({
  offer,
  inventory,
  authorization,
  activity,
  diskFreeBytes,
  licenseAccepted,
  now,
} = {}) {
  const nowMs = requireNow(now);
  const normalized = normalizeUpdateOffer(offer);
  const entries = inventoryEntries(inventory);
  const installed = entries.find((entry) => entry.id === normalized.componentId) ?? null;
  const auth = normalizeAuthorization(authorization);
  const act = normalizeActivity(activity);
  const rawFree = diskFreeBytes !== undefined ? diskFreeBytes : normalized.diskFreeBytes;
  const free = nonNegativeInteger(rawFree, 'diskFreeBytes', {
    code: 'provider_updates/invalid_input',
  });
  const licenseAcceptedFlag = licenseAccepted === true;
  const blockers = [];
  const add = (code, message, details = {}) => blockers.push(makeBlocker(code, message, details));

  if (!auth.authorized) {
    add('unauthorized', 'The update has no explicit authorization.');
  }
  if (normalized.compatibility.compatible === null) {
    add('compatibility_unknown', 'Update compatibility has not been verified.');
  } else if (normalized.compatibility.compatible === false) {
    add('incompatible', 'The offered update is not compatible with this installation.', {
      notes: normalized.compatibility.notes,
    });
  }
  for (const blocker of activityBlockers(act)) blockers.push(blocker);

  if (installed === null) {
    add('not_installed', `Component "${normalized.componentId}" is not installed.`, {
      componentId: normalized.componentId,
    });
  } else {
    if (normalized.fromVersion !== installed.version) {
      add('version_mismatch',
        `Installed version ${installed.version} does not match the offer baseline ${normalized.fromVersion}.`,
        { installedVersion: installed.version, offerFromVersion: normalized.fromVersion });
    }
    if (normalized.fromDigest === null) {
      add('baseline_digest_missing', 'The offer does not include the baseline digest of the installed version.');
    } else if (normalized.fromDigest !== installed.digest) {
      add('digest_mismatch',
        `Installed digest does not match the offer baseline digest for ${installed.version}.`,
        { installedDigest: installed.digest, offerFromDigest: normalized.fromDigest });
    }
    if (normalized.toDigest === null) {
      add('target_digest_missing', 'The offer does not include the target version digest.');
    }
    if (compareVersions(normalized.toVersion, normalized.fromVersion) <= 0) {
      add('not_newer',
        `Offer target ${normalized.toVersion} is not newer than baseline ${normalized.fromVersion}.`,
        { fromVersion: normalized.fromVersion, toVersion: normalized.toVersion });
    }
  }

  if (normalized.checksumStatus === 'missing') {
    add('checksum_missing', 'The offer does not include a checksum.');
  } else if (normalized.checksumStatus === 'invalid') {
    add('checksum_invalid', `The offer checksum must use the ${SHA256_CHECKSUM_FORMAT} format.`, {
      checksumError: normalized.checksumError,
    });
  }
  if (normalized.license.acceptanceRequired === null) {
    add('license_metadata_missing',
      'The offer does not state whether license acceptance is required.');
  } else if (normalized.license.acceptanceRequired === true && !licenseAcceptedFlag) {
    add('license_not_accepted',
      'The update license must be explicitly accepted before applying.');
  }
  if (normalized.downloadBytes === null) {
    add('download_size_missing', 'The offer does not include the download size.');
  }
  if (normalized.diskRequiredBytes === null) {
    add('disk_requirement_missing', 'The offer does not include the required disk space.');
  }
  if (free === null) {
    add('disk_free_unknown', 'Free disk space is unknown; it must be observed before applying.');
  } else if (normalized.diskRequiredBytes !== null && free < normalized.diskRequiredBytes) {
    add('disk_insufficient',
      `Insufficient disk space: need ${normalized.diskRequiredBytes} bytes, ${free} free.`,
      {
        requiredBytes: normalized.diskRequiredBytes,
        freeBytes: free,
        shortfallBytes: normalized.diskRequiredBytes - free,
      });
  }

  const sortedBlockers = sortBlockers(blockers);
  const diskSufficient = free !== null && normalized.diskRequiredBytes !== null
    ? free >= normalized.diskRequiredBytes
    : null;
  const shortfallBytes = free !== null && normalized.diskRequiredBytes !== null
    ? Math.max(0, normalized.diskRequiredBytes - free)
    : null;
  const offerView = describeUpdateOffer(normalized, { diskFreeBytes: free });

  return deepFreeze({
    schema: PROVIDER_UPDATES_ELIGIBILITY_SCHEMA,
    checkedAt: iso(nowMs),
    offerId: normalized.id,
    componentId: normalized.componentId,
    eligible: sortedBlockers.length === 0,
    blockers: sortedBlockers,
    checks: {
      authorization: auth,
      compatibility: normalized.compatibility,
      activity: act,
      disk: {
        downloadBytes: normalized.downloadBytes,
        requiredBytes: normalized.diskRequiredBytes,
        freeBytes: free,
        sufficient: diskSufficient,
        shortfallBytes,
      },
      license: {
        acceptanceRequired: normalized.license.acceptanceRequired,
        accepted: licenseAcceptedFlag,
      },
      checksum: {
        status: normalized.checksumStatus,
        checksum: normalized.checksum,
        format: SHA256_CHECKSUM_FORMAT,
      },
      baseline: {
        installedVersion: installed === null ? null : installed.version,
        installedDigest: installed === null ? null : installed.digest,
        offerFromVersion: normalized.fromVersion,
        offerFromDigest: normalized.fromDigest,
        toVersion: normalized.toVersion,
        toDigest: normalized.toDigest,
        versionMatches: installed === null ? false : normalized.fromVersion === installed.version,
        digestMatches: installed === null
          ? false
          : normalized.fromDigest !== null && normalized.fromDigest === installed.digest,
        newer: compareVersions(normalized.toVersion, normalized.fromVersion) > 0,
      },
    },
    offer: offerView,
  });
}

// ---------------------------------------------------------------------------
// Update plan
// ---------------------------------------------------------------------------

function buildPlanStages() {
  return [
    {
      order: 1,
      id: 'stage',
      label: 'Stage the new version alongside the retained previous version',
      requires: [],
      mutatesActive: false,
    },
    {
      order: 2,
      id: 'verify_checksum',
      label: 'Verify the downloaded artifact checksum (sha256)',
      requires: ['stage'],
      mutatesActive: false,
    },
    {
      order: 3,
      id: 'smoke_test',
      label: 'Run smoke tests against the staged version before switching',
      requires: ['verify_checksum'],
      mutatesActive: false,
    },
    {
      order: 4,
      id: 'switch_active',
      label: 'Switch the active pointer to the new version while idle and authorized',
      requires: ['smoke_test'],
      mutatesActive: true,
    },
    {
      order: 5,
      id: 'commit',
      label: 'Commit the update after the smoke gate passed',
      requires: ['switch_active'],
      mutatesActive: false,
    },
  ];
}

function defaultPlanId({ offerId, componentId, from, to, checksum }) {
  const identity = JSON.stringify([
    'shall.providerUpdates.plan.v1',
    offerId,
    componentId,
    from.version,
    from.digest,
    to.version,
    to.digest,
    checksum,
  ]);
  return `pu_${createHash('sha256').update(identity, 'utf8').digest('hex').slice(0, 24)}`;
}

/**
 * Plan an update from an eligible offer. Returns a frozen result with
 * `{ eligible, blockers, eligibility, plan|null }`; an ineligible offer never
 * produces a plan. The plan describes the five ordered stages, disk impact,
 * license/compatibility snapshot and the retained-previous rollback option.
 */
export function planProviderUpdate({
  offer,
  inventory,
  authorization,
  activity,
  diskFreeBytes,
  licenseAccepted,
  now,
  planId,
} = {}) {
  const nowMs = requireNow(now);
  const eligibility = checkUpdateEligibility({
    offer, inventory, authorization, activity, diskFreeBytes, licenseAccepted, now: nowMs,
  });
  if (!eligibility.eligible) {
    return deepFreeze({
      schema: PROVIDER_UPDATES_PLAN_RESULT_SCHEMA,
      plannedAt: iso(nowMs),
      eligible: false,
      blockers: eligibility.blockers,
      eligibility,
      plan: null,
    });
  }
  const normalized = normalizeUpdateOffer(offer);
  const from = { version: normalized.fromVersion, digest: normalized.fromDigest };
  const to = { version: normalized.toVersion, digest: normalized.toDigest };
  const freeBytes = eligibility.checks.disk.freeBytes;
  const requiredBytes = normalized.diskRequiredBytes;
  const resolvedPlanId = planId === undefined || planId === null
    ? defaultPlanId({
      offerId: normalized.id,
      componentId: normalized.componentId,
      from,
      to,
      checksum: normalized.checksum,
    })
    : text(planId, 'planId', { required: true, max: 200 });

  const plan = {
    schema: PROVIDER_UPDATES_PLAN_SCHEMA,
    planId: resolvedPlanId,
    offerId: normalized.id,
    componentId: normalized.componentId,
    provider: normalized.provider,
    component: normalized.component,
    from,
    to,
    checksum: normalized.checksum,
    checksumSha256: normalized.checksumSha256,
    downloadBytes: normalized.downloadBytes,
    releaseNotes: normalized.releaseNotes,
    disk: {
      requiredBytes,
      freeBytes,
      projectedFreeBytes: freeBytes - requiredBytes,
      shortfallBytes: 0,
    },
    license: { ...normalized.license, accepted: true },
    compatibility: { ...normalized.compatibility },
    rollbackOption: {
      ...normalized.rollbackOption,
      targetVersion: from.version,
      targetDigest: from.digest,
    },
    offer: eligibility.offer,
    createdAt: iso(nowMs),
    stages: buildPlanStages(),
    invariants: {
      activeMutationsRequireIdle: true,
      previousRetainedUntilSuccess: true,
      smokeTestBeforeSwitch: true,
      checksumBeforeSmoke: true,
    },
  };

  return deepFreeze({
    schema: PROVIDER_UPDATES_PLAN_RESULT_SCHEMA,
    plannedAt: iso(nowMs),
    eligible: true,
    blockers: [],
    eligibility,
    plan,
  });
}

// ---------------------------------------------------------------------------
// Apply state machine
// ---------------------------------------------------------------------------

function validatePlan(planInput) {
  let plan = planInput;
  if (isObject(planInput) && planInput.schema === PROVIDER_UPDATES_PLAN_RESULT_SCHEMA) {
    if (planInput.eligible === false) {
      fail('provider_updates/not_eligible', 'Cannot begin an ineligible update plan.', {
        blockers: planInput.blockers ?? [],
      });
    }
    plan = planInput.plan;
  } else if (isObject(planInput) && isObject(planInput.plan)
    && planInput.plan.schema === PROVIDER_UPDATES_PLAN_SCHEMA) {
    if (planInput.eligible === false) {
      fail('provider_updates/not_eligible', 'Cannot begin an ineligible update plan.', {
        blockers: planInput.blockers ?? [],
      });
    }
    plan = planInput.plan;
  }
  const code = 'provider_updates/invalid_plan';
  if (!isObject(plan) || plan.schema !== PROVIDER_UPDATES_PLAN_SCHEMA) {
    fail(code, 'plan must be a provider update plan result or plan object');
  }
  const planId = text(plan.planId, 'plan.planId', { required: true, max: 200, code });
  const offerId = text(plan.offerId, 'plan.offerId', { required: true, max: 300, code });
  const componentId = text(plan.componentId, 'plan.componentId', { required: true, max: 300, code });
  const provider = text(plan.provider, 'plan.provider', { required: true, max: 200, code });
  const component = text(plan.component, 'plan.component', { required: true, max: 200, code });
  if (!isObject(plan.from) || !isObject(plan.to)) fail(code, 'plan.from and plan.to are required');
  const fromVersion = validVersion(plan.from.version, 'plan.from.version', code).value;
  const toVersion = validVersion(plan.to.version, 'plan.to.version', code).value;
  const fromDigest = canonicalDigest(plan.from.digest, 'plan.from.digest', code);
  const toDigest = canonicalDigest(plan.to.digest, 'plan.to.digest', code);
  if (fromDigest === null || toDigest === null) fail(code, 'plan.from.digest and plan.to.digest are required');
  const checksum = parseSha256Checksum(plan.checksum);
  if (checksum === null) fail(code, 'plan.checksum must be sha256:<64 hex characters>');
  if (!isObject(plan.offer)) fail(code, 'plan.offer is required for apply-time revalidation');
  const offer = normalizeUpdateOffer(plan.offer);
  if (offer.id !== offerId || offer.componentId !== componentId
    || offer.provider !== provider || offer.component !== component
    || offer.fromVersion !== fromVersion || offer.toVersion !== toVersion
    || offer.fromDigest !== fromDigest || offer.toDigest !== toDigest
    || offer.checksum !== checksum) {
    fail(code, 'plan.offer does not match the plan identity');
  }
  return {
    planId,
    offerId,
    componentId,
    provider,
    component,
    from: { version: fromVersion, digest: fromDigest },
    to: { version: toVersion, digest: toDigest },
    checksum,
    checksumSha256: checksum.slice(7),
    downloadBytes: plan.downloadBytes ?? null,
    releaseNotes: plan.releaseNotes ?? null,
    offer: plan.offer,
  };
}

function requireState(state) {
  const code = 'provider_updates/invalid_state';
  if (!isObject(state)) fail(code, 'state must be an object');
  if (state.schema !== PROVIDER_UPDATES_STATE_SCHEMA) fail(code, 'state.schema is not a provider updates state');
  if (!UPDATE_PHASES.includes(state.phase)) fail(code, `unknown state phase "${state.phase}"`);
  if (!Number.isInteger(state.revision) || state.revision < 1) fail(code, 'state.revision must be a positive integer');
  if (!Array.isArray(state.history)) fail(code, 'state.history must be an array');
  for (const key of ['from', 'to', 'active', 'candidate', 'checksum', 'smoke', 'rollback']) {
    if (!isObject(state[key])) fail(code, `state.${key} must be an object`);
  }
  if (state.previous !== null && !isObject(state.previous)) fail(code, 'state.previous must be an object or null');
  // Work on an owned copy so freezes never touch a caller's input object.
  return cloneValue(state);
}

function requirePhase(state, allowed, action) {
  const phases = Array.isArray(allowed) ? allowed : [allowed];
  if (!phases.includes(state.phase)) {
    fail('provider_updates/invalid_transition',
      `Cannot ${action} from phase "${state.phase}"; expected ${phases.join(' or ')}.`,
      { phase: state.phase, expected: phases, action });
  }
}

function advanceState(state, nowMs, patch, event) {
  const revision = state.revision + 1;
  const at = iso(nowMs);
  const next = { ...state, ...patch, revision, updatedAt: at };
  next.history = [
    ...state.history,
    {
      revision,
      at,
      phase: next.phase,
      activeVersion: next.active.version,
      mutatesActive: false,
      ...event,
    },
  ];
  return deepFreeze(next);
}

function assertSwitchable({ authorization, activity }) {
  const auth = normalizeAuthorization(authorization);
  const act = normalizeActivity(activity);
  const blockers = [];
  if (!auth.authorized) {
    blockers.push(makeBlocker('unauthorized', 'The update has no explicit authorization.'));
  }
  blockers.push(...activityBlockers(act));
  if (blockers.length > 0) {
    const sorted = sortBlockers(blockers);
    fail('provider_updates/not_eligible', `Cannot switch the active version: ${sorted[0].message}`, {
      phase: 'switch', blockers: sorted, authorization: auth, activity: act,
    });
  }
  return { auth, act };
}

function assertIdleForMutation(activity, phase, action) {
  const act = normalizeActivity(activity);
  const blockers = activityBlockers(act);
  if (blockers.length > 0) {
    fail('provider_updates/not_idle', `Cannot ${action}: ${blockers[0].message}`, {
      phase, blockers, activity: act,
    });
  }
  return act;
}

/**
 * Begin applying a plan: stage the new version alongside the retained previous
 * version. The active pointer is unchanged. This re-runs the complete
 * eligibility gate against the current inventory, authorization, idle state,
 * disk space and license acceptance; it throws `provider_updates/not_eligible`
 * (with structured blockers) instead of creating a state when any gate fails.
 */
export function beginProviderUpdate({
  plan,
  inventory,
  authorization,
  activity,
  diskFreeBytes,
  licenseAccepted,
  now,
} = {}) {
  const nowMs = requireNow(now);
  const validated = validatePlan(plan);
  const eligibility = checkUpdateEligibility({
    offer: validated.offer,
    inventory,
    authorization,
    activity,
    diskFreeBytes,
    licenseAccepted,
    now: nowMs,
  });
  if (!eligibility.eligible) {
    fail('provider_updates/not_eligible',
      `Cannot apply the update: ${eligibility.blockers[0]?.message ?? 'not eligible'}`,
      { phase: 'begin', blockers: eligibility.blockers, eligibility });
  }
  const at = iso(nowMs);
  const state = {
    schema: PROVIDER_UPDATES_STATE_SCHEMA,
    revision: 1,
    planId: validated.planId,
    offerId: validated.offerId,
    componentId: validated.componentId,
    provider: validated.provider,
    component: validated.component,
    phase: 'staged',
    from: { ...validated.from },
    to: { ...validated.to },
    active: { ...validated.from },
    previous: { ...validated.from },
    candidate: {
      version: validated.to.version,
      digest: validated.to.digest,
      checksum: validated.checksum,
      status: 'staged',
    },
    checksum: {
      expected: validated.checksum,
      expectedSha256: validated.checksumSha256,
      actual: null,
      verified: false,
      checkedAt: null,
    },
    smoke: {
      status: 'not_run',
      outcome: null,
      detail: null,
      startedAt: null,
      finishedAt: null,
    },
    rollback: {
      available: true,
      targetVersion: validated.from.version,
      targetDigest: validated.from.digest,
      performed: false,
      at: null,
      reason: null,
      prunedAt: null,
    },
    downloadBytes: validated.downloadBytes,
    releaseNotes: validated.releaseNotes,
    createdAt: at,
    updatedAt: at,
    history: [{
      revision: 1,
      at,
      event: 'staged',
      phase: 'staged',
      activeVersion: validated.from.version,
      mutatesActive: false,
    }],
  };
  return deepFreeze(state);
}

/**
 * Compare the caller-computed checksum of the downloaded artifact with the
 * plan's expected SHA-256 checksum. A mismatch rolls the attempt back to the
 * still-active previous version and rejects the staged candidate.
 */
export function verifyUpdateChecksum({ state, actualChecksum, now } = {}) {
  const nowMs = requireNow(now);
  const current = requireState(state);
  requirePhase(current, 'staged', 'verify the checksum');
  const actual = parseSha256Checksum(actualChecksum);
  if (actual === null) {
    fail('provider_updates/invalid_checksum',
      `actualChecksum must use the ${SHA256_CHECKSUM_FORMAT} format`);
  }
  const verified = actual === current.checksum.expected;
  const at = iso(nowMs);
  if (verified) {
    return advanceState(current, nowMs, {
      phase: 'checksum_verified',
      checksum: {
        ...current.checksum,
        actual,
        verified: true,
        checkedAt: at,
      },
      candidate: { ...current.candidate, status: 'checksum_verified' },
    }, {
      event: 'checksum_verified',
      mutatesActive: false,
    });
  }
  return advanceState(current, nowMs, {
    phase: 'rolled_back',
    checksum: {
      ...current.checksum,
      actual,
      verified: false,
      checkedAt: at,
    },
    candidate: { ...current.candidate, status: 'rejected' },
    rollback: {
      ...current.rollback,
      available: false,
      performed: true,
      at,
      reason: 'checksum_mismatch',
    },
  }, {
    event: 'rolled_back',
    mutatesActive: false,
    reason: 'checksum_mismatch',
  });
}

/** Start the smoke-test stage after a successful checksum verification. */
export function startUpdateSmokeTest({ state, now } = {}) {
  const nowMs = requireNow(now);
  const current = requireState(state);
  requirePhase(current, 'checksum_verified', 'start the smoke test');
  if (current.checksum.verified !== true) {
    fail('provider_updates/invalid_state', 'checksum must be verified before starting smoke tests');
  }
  const at = iso(nowMs);
  return advanceState(current, nowMs, {
    phase: 'smoke_testing',
    smoke: {
      status: 'running',
      outcome: null,
      detail: null,
      startedAt: at,
      finishedAt: null,
    },
    candidate: { ...current.candidate, status: 'smoke_testing' },
  }, {
    event: 'smoke_started',
    mutatesActive: false,
  });
}

/**
 * Record the smoke-test outcome. `failed` and `crashed` roll the attempt back
 * to the previous version (the active pointer was never switched). `passed`
 * unlocks the explicit switch stage while the previous version stays retained.
 */
export function recordUpdateSmokeResult({ state, outcome, detail, now } = {}) {
  const nowMs = requireNow(now);
  const current = requireState(state);
  requirePhase(current, 'smoke_testing', 'record a smoke-test result');
  if (!SMOKE_TEST_OUTCOMES.includes(outcome)) {
    fail('provider_updates/invalid_input',
      `smoke outcome must be one of ${SMOKE_TEST_OUTCOMES.join(', ')}`);
  }
  const already = current.smoke.status;
  if (already !== 'running') {
    fail('provider_updates/invalid_state', `smoke status is "${already}", expected "running"`);
  }
  const cleanDetail = detail === undefined || detail === null
    ? null
    : text(detail, 'detail', { max: 2000 });
  const at = iso(nowMs);
  if (outcome === 'passed') {
    return advanceState(current, nowMs, {
      phase: 'smoke_passed',
      smoke: {
        ...current.smoke,
        status: 'passed',
        outcome: 'passed',
        detail: cleanDetail,
        finishedAt: at,
      },
      candidate: { ...current.candidate, status: 'smoke_passed' },
    }, {
      event: 'smoke_passed',
      mutatesActive: false,
    });
  }
  const reason = outcome === 'crashed' ? 'smoke_crashed' : 'smoke_failed';
  return advanceState(current, nowMs, {
    phase: 'rolled_back',
    smoke: {
      ...current.smoke,
      status: outcome,
      outcome,
      detail: cleanDetail,
      finishedAt: at,
    },
    candidate: { ...current.candidate, status: 'rejected' },
    rollback: {
      ...current.rollback,
      available: false,
      performed: true,
      at,
      reason,
    },
  }, {
    event: 'rolled_back',
    mutatesActive: false,
    reason,
  });
}

/**
 * Switch the active pointer to the staged version. Requires a passing smoke
 * result and revalidates explicit authorization and idle state immediately
 * before the only ordinary active-pointer mutation. The previous version is
 * retained in `state.previous`.
 */
export function switchProviderUpdate({ state, authorization, activity, now } = {}) {
  const nowMs = requireNow(now);
  const current = requireState(state);
  requirePhase(current, 'smoke_passed', 'switch the active version');
  if (current.checksum.verified !== true || current.smoke.status !== 'passed') {
    fail('provider_updates/invalid_transition',
      'Cannot switch without a verified checksum and a passing smoke test',
      { phase: current.phase });
  }
  const { auth } = assertSwitchable({ authorization, activity });
  return advanceState(current, nowMs, {
    phase: 'switched',
    active: { version: current.to.version, digest: current.to.digest },
    candidate: { ...current.candidate, status: 'active' },
    rollback: {
      ...current.rollback,
      available: true,
      performed: false,
      at: null,
      reason: null,
    },
  }, {
    event: 'switched',
    mutatesActive: true,
    authorizedBy: auth.actor,
  });
}

/**
 * Mark the switched update successful. The previous version remains retained
 * and rollback-able until prunePreviousVersion is explicitly called.
 */
export function commitProviderUpdate({ state, now } = {}) {
  const nowMs = requireNow(now);
  const current = requireState(state);
  requirePhase(current, 'switched', 'commit the update');
  if (current.active.version !== current.to.version || current.active.digest !== current.to.digest) {
    fail('provider_updates/invalid_state', 'active version is not the switched target');
  }
  return advanceState(current, nowMs, {
    phase: 'succeeded',
    candidate: { ...current.candidate, status: 'committed' },
  }, {
    event: 'committed',
    mutatesActive: false,
  });
}

/**
 * Explicitly restore the retained previous version. Works from `switched`
 * (pre-commit) and `succeeded` (post-commit while the previous version is
 * still retained), but only while idle (no active runs/models). Repeated calls
 * after a rollback return an equivalent frozen state without changing it.
 */
export function rollbackProviderUpdate({ state, activity, reason, now } = {}) {
  const nowMs = requireNow(now);
  const current = requireState(state);
  if (current.phase === 'rolled_back') return deepFreeze(current);
  requirePhase(current, ['switched', 'succeeded'], 'roll back the update');
  if (!isObject(current.previous)) {
    fail('provider_updates/rollback_unavailable',
      'No previous version is retained; rollback is unavailable', { phase: current.phase });
  }
  assertIdleForMutation(activity, 'rollback', 'roll back the active version');
  const cleanReason = reason === undefined || reason === null
    ? 'manual_rollback'
    : text(reason, 'reason', { required: true, max: 200 });
  const at = iso(nowMs);
  return advanceState(current, nowMs, {
    phase: 'rolled_back',
    active: { version: current.previous.version, digest: current.previous.digest },
    candidate: { ...current.candidate, status: 'rolled_back' },
    rollback: {
      ...current.rollback,
      available: false,
      performed: true,
      at,
      reason: cleanReason,
    },
  }, {
    event: 'rolled_back',
    mutatesActive: true,
    reason: cleanReason,
  });
}

/**
 * Prune the retained previous version after a successful update. Before
 * success this is refused (the previous version must stay available). After
 * success it is idempotent; once pruned, rollback is unavailable.
 */
export function prunePreviousVersion({ state, now } = {}) {
  const nowMs = requireNow(now);
  const current = requireState(state);
  requirePhase(current, 'succeeded', 'prune the previous version');
  if (current.previous === null) return deepFreeze(current);
  return advanceState(current, nowMs, {
    previous: null,
    rollback: {
      ...current.rollback,
      available: false,
      prunedAt: iso(nowMs),
    },
  }, {
    event: 'previous_pruned',
    mutatesActive: false,
  });
}

/**
 * Recover safely after a crash/interruption from persisted JSON state.
 *
 *   - staged / checksum_verified / smoke_passed: discard candidate, previous
 *     stays active (reason interrupted_before_switch);
 *   - smoke_testing: treat as crashed smoke, discard candidate, previous stays
 *     active (reason smoke_crashed);
 *   - switched (uncommitted): restore the previous version, which requires
 *     idle activity because the active pointer changes (reason
 *     interrupted_after_switch);
 *   - succeeded / rolled_back: no-op, safe and idempotent.
 *
 * Terminal phases do not require activity; only the switched restore does.
 */
export function resumeProviderUpdate({ state, activity, now } = {}) {
  const nowMs = requireNow(now);
  const current = requireState(state);
  if (current.phase === 'succeeded' || current.phase === 'rolled_back') {
    return deepFreeze(current);
  }
  if (current.phase === 'switched') {
    assertIdleForMutation(activity, 'resume', 'restore the previous version after an interrupted switch');
    if (!isObject(current.previous)) {
      fail('provider_updates/rollback_unavailable',
        'No previous version is retained; cannot resume an interrupted switch safely',
        { phase: current.phase });
    }
    const at = iso(nowMs);
    return advanceState(current, nowMs, {
      phase: 'rolled_back',
      active: { version: current.previous.version, digest: current.previous.digest },
      candidate: { ...current.candidate, status: 'rolled_back' },
      rollback: {
        ...current.rollback,
        available: false,
        performed: true,
        at,
        reason: 'interrupted_after_switch',
      },
    }, {
      event: 'rolled_back',
      mutatesActive: true,
      reason: 'interrupted_after_switch',
      cause: 'resume',
    });
  }

  const at = iso(nowMs);
  const crashedSmoke = current.phase === 'smoke_testing';
  const reason = crashedSmoke ? 'smoke_crashed' : 'interrupted_before_switch';
  const smoke = crashedSmoke
    ? {
      ...current.smoke,
      status: 'crashed',
      outcome: 'crashed',
      finishedAt: at,
    }
    : current.smoke;
  return advanceState(current, nowMs, {
    phase: 'rolled_back',
    smoke,
    candidate: { ...current.candidate, status: 'rejected' },
    rollback: {
      ...current.rollback,
      available: false,
      performed: true,
      at,
      reason,
    },
  }, {
    event: 'rolled_back',
    mutatesActive: false,
    reason,
    cause: 'resume',
  });
}
