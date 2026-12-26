// W845 — owner-only, read-only storage admission status API.
//
// GET /api/v1/v7/storage/admission
//
// This is a bounded HTTP projection over the existing storage budget core
// (packages/shall-product/src/storageBudget.js) and the same policy file the
// storage manager CLI already uses (scripts/local/vanthor-storage-policy.json).
// It never deletes, never builds/applies a plan and never mints an approval
// token. When no trusted inventory is supplied it may perform a bounded,
// read-only on-demand scan of the policy's own configured category roots (see
// storageInventoryScanner.js): metadata only (lstat/readdir plus, when
// available, a no-follow directory identity anchor), no symlink following, no
// file content reads, no writes.
//
// Hard boundaries
//   * GET only. Non-GET is not registered (404 from the router); the
//     framework-free handler also answers 405 if called directly.
//   * Owner only. The central app auth gate already answers 401 for a
//     signed-out caller and 403 for a signed-in non-owner; this handler
//     re-validates the verified session context and rechecks isOwner(ctx).
//     With the auth gate disabled (legacy single-owner local mode) the
//     local request is the implicit owner.
//   * Read-only. Every response is `cache-control: no-store`. The only I/O is:
//     reading the policy file, reading a storage snapshot via fs.statfsSync
//     on the server-owned runtime data volume, and either an optional injected
//     inventory or a bounded read-only scan of policy-derived roots. No DB, no
//     child process, no network, no timers.
//   * Strict query allowlist: optional `category` plus optional `bytes` (a
//     canonical non-negative integer no larger than MAX_PREVIEW_BYTES). Both
//     must be supplied together. Unknown, duplicate or malformed parameters
//     answer a fixed 400; request data can never select a device, policy,
//     path, root, clock or actor.
//   * No fake fallback: an absent/invalid policy or an unknown configured
//     device is a fixed 503 config_unavailable; a missing/invalid snapshot is
//     a fixed 503 snapshot_unavailable. Errors never echo raw messages.
//   * Per-category usage is measured from a trusted server-side inventory, or
//     (when none is supplied) from the bounded read-only scanner. Unmeasured
//     categories report usedBytes:null and admission previews fail closed
//     (category-usage-unmeasured), so an absent/incomplete measurement can
//     never allow a request past a category cap.
//   * sideEffects:false, deletionPerformed:false, cleanupNotOffered:true.
//     Storage manager planning/cleanup remains a separate explicit owner
//     operation (large deletions need explicit owner approval). This response
//     is not a release claim.

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  StoragePolicyError,
  normalizePolicy,
  snapshotFromStatfs,
  normalizeSnapshot,
  classifyPressure,
  computeQuotas,
  evaluateAdmission,
} from '../../../packages/shall-product/src/storageBudget.js';
import {
  STORAGE_INVENTORY_CACHE_TTL_MS,
  STORAGE_INVENTORY_SCANNER_NAME,
  STORAGE_INVENTORY_SCANNER_VERSION,
  normalizeStorageInventoryLimits,
  scanStorageInventory,
  storageInventoryCacheKey,
} from './storageInventoryScanner.js';

export const STORAGE_ADMISSION_SCHEMA = 'shall.storageAdmission.v1';
export const STORAGE_ADMISSION_VERSION = 1;
export const STORAGE_ADMISSION_PATH = '/api/v1/v7/storage/admission';
export const STORAGE_ADMISSION_METHOD = 'GET';
export const STORAGE_ADMISSION_MAX_PREVIEW_BYTES = Number.MAX_SAFE_INTEGER;
export const STORAGE_ADMISSION_INVENTORY_SOURCES = Object.freeze(['scanner', 'supplied', 'none']);
// W861: emitted projection fields are exact safe integers or null. When an
// integer sum falls outside the IEEE-754 exact-integer range the field is
// null and this reason is added (allowed/blocked are unchanged).
export const STORAGE_ADMISSION_UNSAFE_PROJECTION_REASON = 'projection-unsafe-integer';

// The storage manager CLI default policy path relative to this module. It is
// resolved at import time from the module location (never from request data).
export const STORAGE_ADMISSION_DEFAULT_POLICY_PATH = fileURLToPath(
  new URL('../../../scripts/local/vanthor-storage-policy.json', import.meta.url),
);

export const STORAGE_ADMISSION_ERROR_CODES = Object.freeze({
  authRequired: 'auth/not-signed-in',
  authInvalid: 'auth/invalid-context',
  notOwner: 'authz/route-not-wired',
  methodNotAllowed: 'storage_admission/method_not_allowed',
  invalidQuery: 'storage_admission/invalid_query',
  invalidCategory: 'storage_admission/invalid_category',
  invalidBytes: 'storage_admission/invalid_bytes',
  configUnavailable: 'storage_admission/config_unavailable',
  snapshotUnavailable: 'storage_admission/snapshot_unavailable',
  internalError: 'storage_admission/internal_error',
});

const STORAGE_ADMISSION_ERROR_MESSAGES = Object.freeze({
  [STORAGE_ADMISSION_ERROR_CODES.authRequired]: 'not signed in',
  [STORAGE_ADMISSION_ERROR_CODES.authInvalid]: 'invalid authentication context',
  [STORAGE_ADMISSION_ERROR_CODES.notOwner]: 'instance owner required',
  [STORAGE_ADMISSION_ERROR_CODES.methodNotAllowed]: 'method not allowed; use GET',
  [STORAGE_ADMISSION_ERROR_CODES.invalidQuery]:
    'query accepts only one optional category and bytes pair; unknown, duplicate or partial parameters are rejected',
  [STORAGE_ADMISSION_ERROR_CODES.invalidCategory]: 'category must name a configured storage category',
  [STORAGE_ADMISSION_ERROR_CODES.invalidBytes]:
    'bytes must be a canonical non-negative integer no greater than the safe integer cap',
  [STORAGE_ADMISSION_ERROR_CODES.configUnavailable]: 'storage admission configuration is unavailable',
  [STORAGE_ADMISSION_ERROR_CODES.snapshotUnavailable]: 'storage snapshot is unavailable',
  [STORAGE_ADMISSION_ERROR_CODES.internalError]: 'storage admission status is unavailable',
});

export const STORAGE_ADMISSION_NOTES = Object.freeze([
  'Read-only storage admission status; no file, directory, branch or database row was changed. Nothing was deleted.',
  'Cleanup is not offered by this endpoint. Storage manager planning and cleanup remain a separate explicit owner operation; large deletions require explicit owner approval.',
  'No action route, approval token or apply operation is exposed; this is not a release or qualification claim.',
]);

export const STORAGE_ADMISSION_LIMITATIONS = Object.freeze([
  'Snapshot numbers are a point-in-time fs.statfs read of the runtime data volume and move between requests.',
  'Per-category usage is measured from a trusted server-side inventory or, when none is supplied, a bounded read-only on-demand scan of policy-derived roots. Unmeasured categories report usedBytes null and admission previews fail closed with category-usage-unmeasured.',
  'The bounded scanner uses metadata reads only, never follows symlinks and never reads file content. Directory identity is re-verified around readdir/lstat; a swap makes the category unmeasured. It enforces per-category/total entry caps, a depth cap and a monotonic time budget; a category that does not complete within those bounds stays unmeasured. Counts are logical regular-file sizes (hard links and overlapping category roots are not de-duplicated).',
  'The scanner result is cached in process memory for a short TTL (15s by default); repeated GETs within that window reuse the same captured measurement. Nothing is persisted or written.',
  'The admission preview is a dry-run evaluation of the storage budget policy. It reserves nothing, performs no write and does not apply or approve any plan.',
  'Preview projections use exact integer arithmetic: a projected value outside the safe-integer range is reported as null with reason projection-unsafe-integer (allowed/blocked are unchanged).',
  'Thresholds, caps and reservations are policy values, not measured facts; the bundled policy is a proposal for owner review.',
  'Request data can select only an existing category id and byte count. It cannot select a device, policy, filesystem path, root, clock or actor.',
  'The separate storage manager CLI remains the only guarded apply path; no cleanup, eviction or download action exists here.',
]);

const NO_STORE_HEADERS = Object.freeze({ 'cache-control': 'no-store' });
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === 'string' && value.length > 0;
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const round = (value, digits = 6) =>
  (isFiniteNumber(value) ? Math.round(value * 10 ** digits) / 10 ** digits : value);

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIGINT = -MAX_SAFE_BIGINT;

/**
 * Exact integer arithmetic for the preview fields. With all-safe-integer
 * operands the sum is computed in BigInt and emitted only when it is a safe
 * integer; otherwise `{ value: null, unsafe: true }`. Non-integer inputs keep
 * the original Number arithmetic (finite, non-exact-integer values pass
 * through as before; an unsafe integer result is nulled).
 */
function exactProjection(terms) {
  let allSafeIntegers = true;
  for (const term of terms) {
    if (!Number.isSafeInteger(term)) { allSafeIntegers = false; break; }
  }
  if (allSafeIntegers) {
    let sum = 0n;
    for (const term of terms) sum += BigInt(term);
    if (sum > MAX_SAFE_BIGINT || sum < MIN_SAFE_BIGINT) return { value: null, unsafe: true };
    return { value: Number(sum), unsafe: false };
  }
  let sum = 0;
  for (const term of terms) sum += term;
  if (!Number.isFinite(sum) || (Number.isInteger(sum) && !Number.isSafeInteger(sum))) {
    return { value: null, unsafe: true };
  }
  return { value: sum, unsafe: false };
}

function errorOutcome(status, code, extraHeaders = null) {
  return {
    status,
    headers: extraHeaders ? { ...NO_STORE_HEADERS, ...extraHeaders } : NO_STORE_HEADERS,
    body: { error: STORAGE_ADMISSION_ERROR_MESSAGES[code], code },
  };
}

function isoOrNull(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    try { return new Date(value).toISOString(); } catch { return null; }
  }
  if (typeof value === 'string' && value.length > 0) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      try { return new Date(parsed).toISOString(); } catch { return null; }
    }
  }
  return null;
}

/**
 * Strict query parse. Does not need the policy: callers validate the category
 * id against device.categories after loading the normalized policy.
 *
 * Returns { ok:true, category:string|null, bytes:number|null } or
 * { ok:false, code }. A valid empty query is a status summary only.
 */
export function parseStorageAdmissionQuery(searchParams) {
  let entries;
  try {
    if (!searchParams || typeof searchParams.entries !== 'function') {
      return { ok: false, code: STORAGE_ADMISSION_ERROR_CODES.invalidQuery };
    }
    entries = [...searchParams.entries()];
  } catch {
    return { ok: false, code: STORAGE_ADMISSION_ERROR_CODES.invalidQuery };
  }

  const seen = new Set();
  for (const [key] of entries) {
    if (key !== 'category' && key !== 'bytes') {
      return { ok: false, code: STORAGE_ADMISSION_ERROR_CODES.invalidQuery };
    }
    if (seen.has(key)) {
      return { ok: false, code: STORAGE_ADMISSION_ERROR_CODES.invalidQuery };
    }
    seen.add(key);
  }

  const hasCategory = seen.has('category');
  const hasBytes = seen.has('bytes');
  if (hasCategory !== hasBytes) {
    return { ok: false, code: STORAGE_ADMISSION_ERROR_CODES.invalidQuery };
  }
  if (!hasCategory) return { ok: true, category: null, bytes: null };

  const rawCategory = searchParams.get('category');
  const rawBytes = searchParams.get('bytes');
  if (typeof rawCategory !== 'string' || rawCategory.length === 0 || rawCategory.length > 128) {
    return { ok: false, code: STORAGE_ADMISSION_ERROR_CODES.invalidCategory };
  }
  // Canonical decimal integer only: no sign, whitespace, fraction, exponent,
  // hex or leading zeroes. 16 digits is the longest safe-integer prefix.
  if (typeof rawBytes !== 'string' || rawBytes.length > 16 || !/^(0|[1-9][0-9]*)$/.test(rawBytes)) {
    return { ok: false, code: STORAGE_ADMISSION_ERROR_CODES.invalidBytes };
  }
  const bytes = Number(rawBytes);
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > STORAGE_ADMISSION_MAX_PREVIEW_BYTES) {
    return { ok: false, code: STORAGE_ADMISSION_ERROR_CODES.invalidBytes };
  }
  return { ok: true, category: rawCategory, bytes };
}

function validateSessionContext(authContext) {
  if (authContext === undefined || authContext === null) {
    return { ok: false, code: STORAGE_ADMISSION_ERROR_CODES.authRequired };
  }
  if (!isRecord(authContext) || authContext.kind !== 'session') {
    return { ok: false, code: STORAGE_ADMISSION_ERROR_CODES.authInvalid };
  }
  const principal = authContext.principal;
  const session = authContext.session;
  if (!isRecord(principal) || !isRecord(session)
    || !isNonEmptyString(principal.userId) || !isNonEmptyString(principal.accountId)
    || (principal.status !== undefined && principal.status !== 'active')) {
    return { ok: false, code: STORAGE_ADMISSION_ERROR_CODES.authInvalid };
  }
  if (session.accountId !== undefined && session.accountId !== principal.accountId) {
    return { ok: false, code: STORAGE_ADMISSION_ERROR_CODES.authInvalid };
  }
  if (session.revokedAt !== undefined && session.revokedAt !== null) {
    return { ok: false, code: STORAGE_ADMISSION_ERROR_CODES.authInvalid };
  }
  return { ok: true };
}

function buildAdmissionPreview({ device, snapshot, pressureLevel, quotas, category, bytes }) {
  const quotaCategory = quotas.categories.find((entry) => entry.id === category);
  if (!quotaCategory) throw new StoragePolicyError(`unknown category ${category}`);
  const measured = quotaCategory.measured === true && Number.isFinite(quotaCategory.usedBytes);
  const resolvedBlock = device.categories[category].admissionBlockAtOrAbove ?? device.admissionBlockAtOrAbove;

  // Always evaluate through the existing pure module. When usage is not
  // measured, pass invalid (null) usage so the module itself fails closed;
  // the route adds the explicit category-usage-unmeasured reason below.
  const evaluation = evaluateAdmission({
    device,
    snapshot,
    category,
    bytes,
    categoryUsedBytes: measured ? quotaCategory.usedBytes : null,
  });
  const reasons = measured
    ? [...evaluation.reasons]
    : ['category-usage-unmeasured', ...evaluation.reasons];
  const allowed = evaluation.allowed === true;
  // Compute every projection from the raw operands with exact integer
  // arithmetic so a MAX_SAFE_INTEGER request cannot silently round.
  const projectedFree = exactProjection([snapshot.freeBytes, -bytes]);
  const projectedDeviceUsed = exactProjection([snapshot.usedBytes, bytes]);
  const projectedCategory = measured
    ? exactProjection([quotaCategory.usedBytes, bytes])
    : null;
  const freeAboveMinFloor = exactProjection([snapshot.freeBytes, -bytes, -device.minFreeBytes]);
  const deviceBudgetHeadroom = exactProjection([device.budgetBytes, -snapshot.usedBytes, -bytes]);
  const capBytes = quotaCategory.capBytes;
  const categoryCapHeadroom = measured && isFiniteNumber(capBytes)
    ? exactProjection([capBytes, -quotaCategory.usedBytes, -bytes])
    : null;
  const projectionUnsafe = projectedFree.unsafe
    || projectedDeviceUsed.unsafe
    || (projectedCategory !== null && projectedCategory.unsafe)
    || freeAboveMinFloor.unsafe
    || deviceBudgetHeadroom.unsafe
    || (categoryCapHeadroom !== null && categoryCapHeadroom.unsafe);
  if (projectionUnsafe) reasons.push(STORAGE_ADMISSION_UNSAFE_PROJECTION_REASON);
  const projectedFreeBytes = projectedFree.value;
  const projectedDeviceUsedBytes = projectedDeviceUsed.value;
  const projectedCategoryBytes = projectedCategory === null ? null : projectedCategory.value;

  return {
    dryRun: true,
    sideEffects: false,
    applied: false,
    category,
    requestedBytes: bytes,
    categoryUsageMeasured: measured,
    categoryUsedBytes: measured ? quotaCategory.usedBytes : null,
    projectedCategoryBytes,
    allowed,
    blocked: !allowed,
    reasons,
    pressure: pressureLevel,
    projectedFreeBytes,
    projectedDeviceUsedBytes,
    minFreeBytes: device.minFreeBytes,
    capBytes,
    admissionBlockAtOrAbove: resolvedBlock,
    headroom: {
      freeBytesAfterRequest: projectedFreeBytes,
      minFreeFloorBytes: device.minFreeBytes,
      freeBytesAboveMinFreeFloor: freeAboveMinFloor.value,
      categoryCapHeadroomBytes: categoryCapHeadroom === null ? null : categoryCapHeadroom.value,
      deviceBudgetHeadroomBytes: deviceBudgetHeadroom.value,
    },
  };
}

/**
 * Pure report builder (no I/O, no clock read): normalizes the raw policy via
 * normalizePolicy, normalizes the snapshot with normalizeSnapshot, then calls
 * classifyPressure, computeQuotas and (when a category preview is requested)
 * evaluateAdmission from storageBudget.js.
 *
 * Throws StoragePolicyError for invalid policy/snapshot/admission input. The
 * handler maps those to fixed 503/400 responses instead of exposing messages.
 */
export function buildStorageAdmissionReport({
  policy,
  deviceId = null,
  snapshot,
  inventory = null,
  inventorySource = null,
  inventoryScanner = null,
  now,
  volumePath,
  category = null,
  bytes = null,
} = {}) {
  if (!isFiniteNumber(now)) throw new StoragePolicyError('now must be a finite number');
  const normalizedPolicy = normalizePolicy(policy);
  const id = isNonEmptyString(deviceId) ? deviceId : normalizedPolicy.defaultDevice;
  const device = Object.prototype.hasOwnProperty.call(normalizedPolicy.devices, id)
    ? normalizedPolicy.devices[id]
    : null;
  if (!device) throw new StoragePolicyError(`unknown device ${id}`);
  if (!isNonEmptyString(volumePath)) throw new StoragePolicyError('volumePath is required');

  const snap = normalizeSnapshot(snapshot);
  const pressureReport = classifyPressure(snap, device);
  const suppliedInventory = isRecord(inventory) ? inventory : null;
  const source = suppliedInventory === null
    ? 'none'
    : (inventorySource === 'scanner' ? 'scanner' : 'supplied');
  const quotas = computeQuotas(device, suppliedInventory ?? {});
  const categories = quotas.categories.map((entry) => ({
    ...entry,
    admissionBlockAtOrAbove:
      device.categories[entry.id].admissionBlockAtOrAbove ?? device.admissionBlockAtOrAbove,
  }));

  let admission = null;
  if (category !== null) {
    if (!isNonEmptyString(category)) throw new StoragePolicyError('category is required for a preview');
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > STORAGE_ADMISSION_MAX_PREVIEW_BYTES) {
      throw new StoragePolicyError('bytes must be a safe non-negative integer');
    }
    if (!Object.prototype.hasOwnProperty.call(device.categories, category)) {
      throw new StoragePolicyError(`unknown category ${category}`);
    }
    admission = buildAdmissionPreview({
      device, snapshot: snap, pressureLevel: pressureReport.level, quotas, category, bytes,
    });
  }

  const asOf = new Date(now).toISOString();
  return {
    schema: STORAGE_ADMISSION_SCHEMA,
    version: STORAGE_ADMISSION_VERSION,
    route: { method: STORAGE_ADMISSION_METHOD, path: STORAGE_ADMISSION_PATH },
    generatedAt: asOf,
    readOnly: true,
    dryRun: true,
    sideEffects: false,
    deletionPerformed: false,
    cleanupNotOffered: true,
    actionsAvailable: false,
    approvalToken: null,
    releaseClaim: false,
    snapshot: {
      capturedAt: asOf,
      source: 'fs.statfs',
      path: volumePath,
      totalBytes: snap.totalBytes,
      freeBytes: snap.freeBytes,
      usedBytes: snap.usedBytes,
      usedRatio: round(snap.usedRatio, 6),
      freeRatio: round(snap.freeRatio, 6),
    },
    pressure: {
      level: pressureReport.level,
      reasons: [...pressureReport.reasons],
      budgetExceededBytes: pressureReport.budgetExceededBytes,
    },
    device: {
      id: device.id,
      label: device.label,
      role: device.role,
      budgetBytes: device.budgetBytes,
      minFreeBytes: device.minFreeBytes,
      admissionBlockAtOrAbove: device.admissionBlockAtOrAbove,
      thresholds: { ...device.pressure },
    },
    categories,
    quotaTotals: { ...quotas.totals, overCapCategories: [...quotas.totals.overCapCategories] },
    inventory: {
      supplied: suppliedInventory !== null,
      source,
      capturedAt: isoOrNull(suppliedInventory?.capturedAt ?? suppliedInventory?.generatedAt),
      measuredCategories: quotas.totals.measuredCategories,
      categoryCount: quotas.totals.categories,
      scanner: isRecord(inventoryScanner) ? inventoryScanner : null,
    },
    admission,
    notes: [...STORAGE_ADMISSION_NOTES],
    limitations: [...STORAGE_ADMISSION_LIMITATIONS],
  };
}

/**
 * Read one real statfs snapshot for the server-owned runtime data volume.
 * The only filesystem call is fs.statfsSync on `volumePath` (no scan).
 */
export function readStorageAdmissionSnapshot(volumePath, { statfs = fs.statfsSync } = {}) {
  if (!isNonEmptyString(volumePath)) throw new StoragePolicyError('volumePath is required');
  const stats = statfs(volumePath);
  return snapshotFromStatfs(stats);
}

function readPolicyFile(policyPath) {
  return JSON.parse(fs.readFileSync(policyPath, 'utf8'));
}

function normalizeStorageAdmissionScanConfig(scan) {
  if (scan === undefined || scan === null || scan === true) return { enabled: true };
  if (scan === false) return { enabled: false };
  if (!isRecord(scan)) {
    throw new TypeError('storageAdmissionScan must be a boolean or an options object');
  }
  return { ...scan, enabled: scan.enabled !== false };
}

/**
 * Framework-free handler. Accepts only { method, authContext, url } from its
 * caller (url carries the query string); body/headers/params can never supply policy, paths,
 * clock, device or actor. Returns { status, headers, body }.
 *
 * deps:
 *   readPolicy(): raw policy object                 (required)
 *   readSnapshot(): snapshot | Promise<snapshot>    (required)
 *   volumePath: string (reported snapshot source)   (required)
 *   isOwner(authContext): boolean | Promise<boolean> (required)
 *   authGateEnabled?: boolean | (() => boolean)     default true
 *   deviceId?: string | null                        default policy.defaultDevice
 *   inventory?: object | (() => object) | null      trusted server-side usage
 *   scan?: boolean | object                         default true: when no trusted
 *                                                   inventory is supplied, run
 *                                                   the bounded read-only scanner.
 *                                                   Object: { enabled?, limits?,
 *                                                   ttlMs?, home?, tmpdir?,
 *                                                   dataDir?, fs?, clock? } — all
 *                                                   server-owned, never request-derived.
 *   scanDataDir?: string | null                     server-owned cache scope
 *   now?: () => number | Promise<number>            default Date.now
 */
export function createStorageAdmissionHandler(deps = {}) {
  if (!isRecord(deps)) throw new TypeError('storage admission dependencies must be an object');
  const {
    readPolicy,
    readSnapshot,
    volumePath,
    isOwner,
    authGateEnabled = true,
    deviceId = null,
    inventory = null,
    scan = true,
    scanDataDir = null,
    now = () => Date.now(),
  } = deps;
  if (typeof readPolicy !== 'function') throw new TypeError('readPolicy must be a function');
  if (typeof readSnapshot !== 'function') throw new TypeError('readSnapshot must be a function');
  if (typeof isOwner !== 'function') throw new TypeError('isOwner must be a function');
  if (!isNonEmptyString(volumePath)) throw new TypeError('volumePath must be a non-empty string');

  const scanConfig = normalizeStorageAdmissionScanConfig(scan);
  let scanLimits = null;
  let scanTtlMs = STORAGE_INVENTORY_CACHE_TTL_MS;
  if (scanConfig.enabled) {
    try {
      scanLimits = normalizeStorageInventoryLimits(scanConfig.limits ?? {});
    } catch {
      throw new TypeError('storageAdmissionScan.limits is invalid');
    }
    if (scanConfig.ttlMs !== undefined && scanConfig.ttlMs !== null) {
      if (!isFiniteNumber(scanConfig.ttlMs) || scanConfig.ttlMs < 0) {
        throw new TypeError('storageAdmissionScan.ttlMs must be a non-negative finite number');
      }
      scanTtlMs = scanConfig.ttlMs;
    }
    for (const key of ['home', 'tmpdir', 'dataDir']) {
      if (scanConfig[key] !== undefined && scanConfig[key] !== null && typeof scanConfig[key] !== 'string') {
        throw new TypeError(`storageAdmissionScan.${key} must be a string`);
      }
    }
    if (scanConfig.fs !== undefined && scanConfig.fs !== null
      && (typeof scanConfig.fs !== 'object'
        || typeof scanConfig.fs.lstatSync !== 'function'
        || typeof scanConfig.fs.readdirSync !== 'function')) {
      throw new TypeError('storageAdmissionScan.fs must expose lstatSync and readdirSync');
    }
    if (scanConfig.clock !== undefined && scanConfig.clock !== null && typeof scanConfig.clock !== 'function') {
      throw new TypeError('storageAdmissionScan.clock must be a function');
    }
  }

  // Process-memory only, no timers: a Map with explicit-now TTL checks and a
  // small entry cap. Nothing about it is persisted or request-controlled.
  const scanCache = new Map();
  const SCAN_CACHE_MAX_ENTRIES = 4;

  return async function handleStorageAdmissionRequest(request = {}) {
    try {
      const requestRecord = isRecord(request) ? request : {};
      const authContext = requestRecord.authContext ?? null;

      let gateOn = true;
      try {
        const gateValue = typeof authGateEnabled === 'function' ? await authGateEnabled() : authGateEnabled;
        gateOn = gateValue === true;
      } catch {
        return errorOutcome(500, STORAGE_ADMISSION_ERROR_CODES.internalError);
      }

      if (authContext === null) {
        // Legacy single-owner local mode: only while the app auth gate is off.
        if (gateOn) return errorOutcome(401, STORAGE_ADMISSION_ERROR_CODES.authRequired);
      } else {
        const auth = validateSessionContext(authContext);
        if (!auth.ok) return errorOutcome(401, auth.code);
        let owner = false;
        try { owner = (await isOwner(authContext)) === true; } catch {
          return errorOutcome(500, STORAGE_ADMISSION_ERROR_CODES.internalError);
        }
        if (!owner) return errorOutcome(403, STORAGE_ADMISSION_ERROR_CODES.notOwner);
      }

      if (requestRecord.method !== STORAGE_ADMISSION_METHOD) {
        return errorOutcome(405, STORAGE_ADMISSION_ERROR_CODES.methodNotAllowed, { allow: 'GET' });
      }

      let searchParams;
      try { searchParams = new URL(requestRecord.url ?? `http://localhost${STORAGE_ADMISSION_PATH}`).searchParams; } catch {
        return errorOutcome(400, STORAGE_ADMISSION_ERROR_CODES.invalidQuery);
      }
      const parsed = parseStorageAdmissionQuery(searchParams);
      if (!parsed.ok) return errorOutcome(400, parsed.code);

      let rawPolicy;
      let normalizedPolicy;
      let device;
      let selectedDeviceId;
      try {
        rawPolicy = await readPolicy();
        normalizedPolicy = normalizePolicy(rawPolicy);
        selectedDeviceId = isNonEmptyString(deviceId) ? deviceId : normalizedPolicy.defaultDevice;
        device = Object.prototype.hasOwnProperty.call(normalizedPolicy.devices, selectedDeviceId)
          ? normalizedPolicy.devices[selectedDeviceId]
          : null;
        if (!device) throw new StoragePolicyError('unknown device');
      } catch {
        return errorOutcome(503, STORAGE_ADMISSION_ERROR_CODES.configUnavailable);
      }

      if (parsed.category !== null
        && !Object.prototype.hasOwnProperty.call(device.categories, parsed.category)) {
        return errorOutcome(400, STORAGE_ADMISSION_ERROR_CODES.invalidCategory);
      }

      let snapshot;
      try {
        snapshot = await readSnapshot();
        normalizeSnapshot(snapshot);
      } catch {
        return errorOutcome(503, STORAGE_ADMISSION_ERROR_CODES.snapshotUnavailable);
      }

      let rawNow;
      try { rawNow = typeof now === 'function' ? await now() : now; } catch {
        return errorOutcome(500, STORAGE_ADMISSION_ERROR_CODES.internalError);
      }
      const nowMs = rawNow instanceof Date ? rawNow.getTime() : rawNow;
      if (!isFiniteNumber(nowMs)) {
        return errorOutcome(500, STORAGE_ADMISSION_ERROR_CODES.internalError);
      }

      try {
        const explicitInventory = typeof inventory === 'function' ? await inventory() : inventory;
        let suppliedInventory = isRecord(explicitInventory) ? explicitInventory : null;
        let inventorySource = suppliedInventory !== null ? 'supplied' : 'none';
        let inventoryScanner = null;

        if (suppliedInventory === null && scanConfig.enabled) {
          const effectiveDataDir = isNonEmptyString(scanConfig.dataDir)
            ? scanConfig.dataDir
            : (isNonEmptyString(scanDataDir) ? scanDataDir : volumePath);
          let scanResult = null;
          try {
            const cacheKey = storageInventoryCacheKey({
              policy: rawPolicy,
              deviceId: selectedDeviceId,
              dataDir: effectiveDataDir,
              home: scanConfig.home ?? null,
              tmpdir: scanConfig.tmpdir ?? null,
              limits: scanLimits,
            });
            const cached = scanCache.get(cacheKey);
            const ageMs = cached ? nowMs - cached.atMs : null;
            if (cached && ageMs !== null && ageMs >= 0 && ageMs < scanTtlMs) {
              scanResult = { inventory: cached.inventory, cacheHit: true, ageMs };
            } else {
              const scanned = scanStorageInventory({
                policy: rawPolicy,
                deviceId: selectedDeviceId,
                now: () => nowMs,
                // null -> the scanner's monotonic process-clock default; a
                // server-injected clock is passed through for determinism.
                clock: typeof scanConfig.clock === 'function' ? scanConfig.clock : null,
                home: scanConfig.home ?? null,
                tmpdir: scanConfig.tmpdir ?? null,
                fs: scanConfig.fs ?? fs,
                limits: scanLimits,
              });
              if (!isRecord(scanned) || !isRecord(scanned.categories)) {
                throw new TypeError('invalid storage inventory scanner result');
              }
              scanCache.set(cacheKey, { atMs: nowMs, inventory: scanned });
              while (scanCache.size > SCAN_CACHE_MAX_ENTRIES) {
                scanCache.delete(scanCache.keys().next().value);
              }
              scanResult = { inventory: scanned, cacheHit: false, ageMs: 0 };
            }
          } catch {
            // A scanner failure is reported as an explicit, fail-closed
            // unmeasured inventory; it never fabricates usage or leaks a path.
            inventoryScanner = {
              name: STORAGE_INVENTORY_SCANNER_NAME,
              version: STORAGE_INVENTORY_SCANNER_VERSION,
              readOnly: true,
              followsSymlinks: false,
              readsFileContent: false,
              failed: true,
              error: 'scan-unavailable',
            };
          }
          if (scanResult !== null) {
            suppliedInventory = scanResult.inventory;
            inventorySource = 'scanner';
            inventoryScanner = {
              ...(isRecord(scanResult.inventory.scanner) ? scanResult.inventory.scanner : {}),
              cache: { hit: scanResult.cacheHit, ageMs: scanResult.ageMs, ttlMs: scanTtlMs },
            };
          }
        }

        const body = buildStorageAdmissionReport({
          policy: rawPolicy,
          deviceId: selectedDeviceId,
          snapshot,
          inventory: suppliedInventory,
          inventorySource,
          inventoryScanner,
          now: nowMs,
          volumePath,
          category: parsed.category,
          bytes: parsed.bytes,
        });
        return { status: 200, headers: NO_STORE_HEADERS, body };
      } catch {
        return errorOutcome(500, STORAGE_ADMISSION_ERROR_CODES.internalError);
      }
    } catch {
      return errorOutcome(500, STORAGE_ADMISSION_ERROR_CODES.internalError);
    }
  };
}

/**
 * Register the GET-only route. The central app auth gate already makes
 * /api/v1/v7/* owner-only (signed-out 401, signed-in non-owner 403); this
 * handler rechecks the same isOwner predicate for defence in depth. No `all`
 * or non-GET method is registered, so an authenticated owner's POST/PUT/
 * PATCH/DELETE reaches the router's 404.
 *
 * deps additions over createStorageAdmissionHandler:
 *   policy?: raw policy object | function
 *   policyPath?: string (default STORAGE_ADMISSION_DEFAULT_POLICY_PATH)
 *   snapshot?: snapshot object | function
 *   scan?: boolean | object (trusted scanner config; default true)
 *   scanDataDir?: string | null (server-owned cache scope)
 *   readPolicy? / readSnapshot? (see above)
 */
export function registerStorageAdmissionRoute(app, deps = {}) {
  if (!app || typeof app.get !== 'function') {
    throw new TypeError('registerStorageAdmissionRoute requires an app with get(path, handler)');
  }
  const {
    policy = null,
    policyPath = null,
    snapshot = null,
    readPolicy: readPolicyDep = null,
    readSnapshot: readSnapshotDep = null,
    volumePath,
    authGateEnabled = true,
    deviceId = null,
    inventory = null,
    scan = true,
    scanDataDir = null,
    now = () => Date.now(),
    isOwner,
  } = isRecord(deps) ? deps : {};

  let readPolicy;
  if (typeof policy === 'function') readPolicy = policy;
  else if (policy !== null && policy !== undefined) readPolicy = () => policy;
  else if (typeof readPolicyDep === 'function') readPolicy = readPolicyDep;
  else {
    const path = isNonEmptyString(policyPath) ? policyPath : STORAGE_ADMISSION_DEFAULT_POLICY_PATH;
    readPolicy = () => readPolicyFile(path);
  }

  let readSnapshot;
  if (typeof snapshot === 'function') readSnapshot = snapshot;
  else if (snapshot !== null && snapshot !== undefined) readSnapshot = () => snapshot;
  else if (typeof readSnapshotDep === 'function') readSnapshot = readSnapshotDep;
  else {
    if (!isNonEmptyString(volumePath)) {
      throw new TypeError('volumePath is required when no snapshot reader is injected');
    }
    readSnapshot = () => readStorageAdmissionSnapshot(volumePath);
  }

  const handler = createStorageAdmissionHandler({
    readPolicy,
    readSnapshot,
    volumePath,
    isOwner,
    authGateEnabled,
    deviceId,
    inventory,
    scan,
    scanDataDir,
    now,
  });

  app.get(STORAGE_ADMISSION_PATH, async (c) => {
    const outcome = await handler({
      method: c.req.method,
      authContext: c.get('authContext') ?? null,
      url: c.req.url,
    });
    for (const [name, value] of Object.entries(outcome.headers)) c.header(name, value);
    return c.json(outcome.body, outcome.status);
  });
  return handler;
}
