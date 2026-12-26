// W853 — bounded, read-only storage inventory scanner.
//
// The scanner turns the trusted storage policy's category roots into logical
// per-category byte counts for the existing storage budget/quota/admission
// core (`packages/shall-product/src/storageBudget.js`).
//
// Hard boundaries encoded here:
//   * roots come ONLY from the expanded, normalized device policy; callers
//     cannot pass a path/root to scan;
//   * protected categories and categories with no roots are never visited;
//   * only lstatSync/readdirSync are used — no file content reads, no writes,
//     no chmod, no rename/remove, no child process, no network, no timers;
//   * a symlink is never followed: a symlink entry is counted and skipped;
//   * every category is bounded by per-category and global entry caps, a
//     directory-depth cap and an explicit monotonic wall-clock budget;
//   * any incomplete category is `measured:false` (never an undercount that
//     could be mistaken for a complete measurement); existing empty dirs can
//     measure 0, missing roots are unmeasured.
//
// Only node built-ins are used. The module has no import-time I/O.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  StoragePolicyError,
  expandPolicyPaths,
  normalizePolicy,
} from '../../../packages/shall-product/src/storageBudget.js';

export const STORAGE_INVENTORY_SCHEMA = 'shall.storageInventory.v1';
export const STORAGE_INVENTORY_SCANNER_NAME = 'storageInventoryScanner';
export const STORAGE_INVENTORY_SCANNER_VERSION = 1;
export const STORAGE_INVENTORY_CACHE_TTL_MS = 15_000;

// Tight defaults for an on-demand GET path inside the local runtime. The
// default policy has large real roots (caches, simulator data, logs), so a
// category that exceeds any bound is reported unmeasured rather than blocking
// the request for an unbounded walk.
export const STORAGE_INVENTORY_LIMITS = Object.freeze({
  maxCategories: 32,
  maxRootsPerCategory: 16,
  maxEntriesPerCategory: 8000,
  maxEntriesTotal: 20000,
  maxDepth: 6,
  maxDurationMs: 200,
});

export const STORAGE_INVENTORY_LIMIT_REASONS = Object.freeze({
  maxCategories: 'limit:max-categories',
  maxRootsPerCategory: 'limit:max-roots',
  maxEntriesPerCategory: 'limit:max-entries-per-category',
  maxEntriesTotal: 'limit:max-entries-total',
  maxDepth: 'limit:max-depth',
  maxDurationMs: 'limit:max-duration',
});

function positiveInt(value, fallback, name) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${name} must be a non-negative safe integer`);
  }
  return value;
}

/**
 * Validate and fill scanner limits. Unknown keys are rejected so a typo in a
 * server-owned configuration never silently widens the default bounds.
 */
export function normalizeStorageInventoryLimits(input = {}) {
  if (input === null || input === undefined) input = {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('storage inventory limits must be an object');
  }
  for (const key of Object.keys(input)) {
    if (!Object.prototype.hasOwnProperty.call(STORAGE_INVENTORY_LIMITS, key)) {
      throw new TypeError(`unknown storage inventory limit: ${key}`);
    }
  }
  const out = {};
  for (const [key, fallback] of Object.entries(STORAGE_INVENTORY_LIMITS)) {
    out[key] = positiveInt(input[key], fallback, `storage inventory limit ${key}`);
  }
  return out;
}

function clockValue(clock, label) {
  const value = clock();
  const ms = value instanceof Date ? value.getTime() : value;
  if (typeof ms !== 'number' || !Number.isFinite(ms)) {
    throw new TypeError(`${label} must return a finite number`);
  }
  return ms;
}

function errorCode(error) {
  const code = error && typeof error.code === 'string' ? error.code : null;
  return code ? code.slice(0, 64) : 'UNKNOWN';
}

function addUnique(list, value) {
  if (!list.includes(value)) list.push(value);
}

/**
 * Read-only, bounded walk of policy-derived category roots.
 *
 * @param {object} input
 * @param {object} input.policy raw or normalized shall.storagePolicy.v1
 * @param {string|null} [input.deviceId] policy device id (never request-derived)
 * @param {number|Function} [input.now] wall time for generatedAt
 * @param {Function} [input.clock] clock used for the duration budget; defaults
 *   to `now` when that is a function (explicit `clock` lets an HTTP handler keep
 *   generatedAt fixed while still enforcing a real time budget)
 * @param {string} [input.home] trusted $HOME/~ expansion value
 * @param {string} [input.tmpdir] trusted $TMPDIR expansion value
 * @param {object} [input.fs] injectable fs exposing ONLY lstatSync/readdirSync
 * @param {object} [input.limits] overrides for STORAGE_INVENTORY_LIMITS
 * @returns {object} shall.storageInventory.v1 (no roots or paths inside)
 */
export function scanStorageInventory({
  policy,
  deviceId = null,
  now = Date.now,
  clock = null,
  home = null,
  tmpdir = null,
  fs: fsImpl = fs,
  limits: limitsInput = {},
} = {}) {
  const limits = normalizeStorageInventoryLimits(limitsInput);
  const fsDeps = fsImpl && typeof fsImpl === 'object' ? fsImpl : null;
  if (!fsDeps || typeof fsDeps.lstatSync !== 'function' || typeof fsDeps.readdirSync !== 'function') {
    throw new TypeError('storage inventory scanner requires lstatSync and readdirSync');
  }

  const resolvedNow = typeof now === 'function' ? () => clockValue(now, 'now') : () => {
    const ms = now instanceof Date ? now.getTime() : now;
    if (typeof ms !== 'number' || !Number.isFinite(ms)) throw new TypeError('now must be a finite number');
    return ms;
  };
  const startedAtMs = resolvedNow();
  const budgetClock = typeof clock === 'function'
    ? () => clockValue(clock, 'clock')
    : (typeof now === 'function' ? () => clockValue(now, 'now') : () => startedAtMs);
  const startedBudgetMs = budgetClock();
  const elapsedMs = () => Math.max(0, budgetClock() - startedBudgetMs);

  const effectiveHome = typeof home === 'string' && home.length > 0 ? home : os.homedir();
  const effectiveTmpdir = typeof tmpdir === 'string' && tmpdir.length > 0 ? tmpdir : os.tmpdir();
  const expanded = expandPolicyPaths(policy, { home: effectiveHome, tmpdir: effectiveTmpdir });
  const normalized = normalizePolicy(expanded);
  const id = typeof deviceId === 'string' && deviceId.length > 0 ? deviceId : normalized.defaultDevice;
  const device = Object.prototype.hasOwnProperty.call(normalized.devices, id) ? normalized.devices[id] : null;
  if (!device) throw new StoragePolicyError(`unknown device ${id}`);

  const totals = {
    entries: 0,
    files: 0,
    directories: 0,
    bytes: 0,
    symlinksSkipped: 0,
    specialEntriesSkipped: 0,
    errors: 0,
  };
  const categories = {};
  let scannedCategories = 0;
  let globalStopReason = null;

  const bumpTotals = (key, by = 1) => { totals[key] += by; };

  const deviceCategoryIds = Object.keys(device.categories);
  for (let categoryIndex = 0; categoryIndex < deviceCategoryIds.length; categoryIndex += 1) {
    const categoryId = deviceCategoryIds[categoryIndex];
    const category = device.categories[categoryId];
    const roots = Array.isArray(category.roots) ? category.roots : [];
    const rec = {
      bytes: 0,
      measured: false,
      truncated: false,
      reasons: [],
      entries: 0,
      files: 0,
      directories: 0,
      symlinksSkipped: 0,
      specialEntriesSkipped: 0,
      errors: 0,
      errorCodes: [],
      rootsTotal: roots.length,
      rootsVisited: 0,
    };
    categories[categoryId] = rec;
    const addReason = (reason) => addUnique(rec.reasons, reason);
    const noteError = (code, reason) => {
      rec.errors += 1;
      bumpTotals('errors');
      addUnique(rec.errorCodes, code);
      addReason(reason);
    };

    if (category.protected === true) {
      addReason('protected-category');
      continue;
    }
    if (roots.length === 0) {
      addReason('no-roots');
      continue;
    }
    if (scannedCategories >= limits.maxCategories) {
      addReason(STORAGE_INVENTORY_LIMIT_REASONS.maxCategories);
      continue;
    }
    scannedCategories += 1;
    if (roots.length > limits.maxRootsPerCategory) {
      addReason(STORAGE_INVENTORY_LIMIT_REASONS.maxRootsPerCategory);
      continue;
    }
    if (globalStopReason !== null) {
      addReason(globalStopReason);
      continue;
    }

    // Give each remaining scannable category a fair slice of the remaining
    // wall-clock budget so one huge early root cannot starve every later
    // category. Unused time automatically rolls forward (the next category
    // recomputes its share from the real remaining budget).
    const elapsedAtCategoryStartMs = elapsedMs();
    if (elapsedAtCategoryStartMs >= limits.maxDurationMs) {
      globalStopReason = STORAGE_INVENTORY_LIMIT_REASONS.maxDurationMs;
      addReason(globalStopReason);
      continue;
    }
    const remainingCandidates = deviceCategoryIds.slice(categoryIndex).filter((otherCategoryId) => {
      const other = device.categories[otherCategoryId];
      return other.protected !== true
        && Array.isArray(other.roots) && other.roots.length > 0
        && other.roots.length <= limits.maxRootsPerCategory;
    }).length;
    const remainingAllowed = Math.max(1, limits.maxCategories - scannedCategories + 1);
    const fairShareCount = Math.max(1, Math.min(remainingCandidates, remainingAllowed));
    const categoryBudgetMs = Math.max(
      1,
      Math.floor((limits.maxDurationMs - elapsedAtCategoryStartMs) / fairShareCount),
    );
    const categoryDeadlineMs = elapsedAtCategoryStartMs + categoryBudgetMs;
    const categoryTimeExceeded = () => elapsedMs() >= categoryDeadlineMs;

    let stopCategory = false;
    const stopGlobally = (reason) => {
      if (globalStopReason === null) globalStopReason = reason;
      addReason(reason);
      stopCategory = true;
    };
    const stopForCategoryTime = () => {
      addReason(STORAGE_INVENTORY_LIMIT_REASONS.maxDurationMs);
      stopCategory = true;
      if (elapsedMs() >= limits.maxDurationMs && globalStopReason === null) {
        globalStopReason = STORAGE_INVENTORY_LIMIT_REASONS.maxDurationMs;
      }
    };

    for (const root of roots) {
      if (stopCategory || globalStopReason !== null) {
        if (globalStopReason !== null) addReason(globalStopReason);
        break;
      }
      if (typeof root !== 'string' || root.length === 0 || root.includes('\0') || !path.isAbsolute(root)) {
        addReason('root-not-absolute');
        continue;
      }
      let rootStat;
      try {
        rootStat = fsDeps.lstatSync(root);
      } catch (error) {
        const code = errorCode(error);
        if (code === 'ENOENT') addReason('root-missing');
        else if (code === 'ENOTDIR') addReason('root-not-directory');
        else noteError(code, 'error:root-lstat');
        continue;
      }
      if (!rootStat || typeof rootStat !== 'object') {
        noteError('INVALID_STAT', 'error:root-lstat');
        continue;
      }
      if (typeof rootStat.isSymbolicLink === 'function' && rootStat.isSymbolicLink()) {
        rec.symlinksSkipped += 1;
        bumpTotals('symlinksSkipped');
        addReason('root-symlink-skipped');
        continue;
      }
      if (typeof rootStat.isDirectory !== 'function' || !rootStat.isDirectory()) {
        addReason('root-not-directory');
        continue;
      }

      rec.rootsVisited += 1;
      const stack = [{ dir: root, depth: 0 }];
      while (stack.length > 0 && !stopCategory && globalStopReason === null) {
        if (categoryTimeExceeded()) {
          stopForCategoryTime();
          break;
        }
        const { dir, depth } = stack.pop();
        let entries;
        try {
          entries = fsDeps.readdirSync(dir, { withFileTypes: true });
        } catch (error) {
          noteError(errorCode(error), 'error:readdir');
          continue;
        }
        if (!Array.isArray(entries)) {
          noteError('INVALID_READDIR', 'error:readdir');
          continue;
        }
        for (const dirent of entries) {
          if (globalStopReason !== null) {
            addReason(globalStopReason);
            stopCategory = true;
            break;
          }
          if (rec.entries >= limits.maxEntriesPerCategory) {
            addReason(STORAGE_INVENTORY_LIMIT_REASONS.maxEntriesPerCategory);
            stopCategory = true;
            break;
          }
          if (totals.entries >= limits.maxEntriesTotal) {
            stopGlobally(STORAGE_INVENTORY_LIMIT_REASONS.maxEntriesTotal);
            break;
          }
          if (categoryTimeExceeded()) {
            stopForCategoryTime();
            break;
          }

          const name = dirent && typeof dirent === 'object' ? dirent.name : dirent;
          if (typeof name !== 'string' || name.length === 0) {
            rec.entries += 1;
            bumpTotals('entries');
            noteError('INVALID_ENTRY', 'error:entry');
            continue;
          }
          rec.entries += 1;
          bumpTotals('entries');
          const child = path.join(dir, name);
          if (dirent && typeof dirent === 'object'
            && typeof dirent.isSymbolicLink === 'function' && dirent.isSymbolicLink()) {
            rec.symlinksSkipped += 1;
            bumpTotals('symlinksSkipped');
            continue;
          }
          let childStat;
          try {
            childStat = fsDeps.lstatSync(child);
          } catch (error) {
            noteError(errorCode(error), 'error:lstat');
            continue;
          }
          if (!childStat || typeof childStat !== 'object') {
            noteError('INVALID_STAT', 'error:lstat');
            continue;
          }
          if (typeof childStat.isSymbolicLink === 'function' && childStat.isSymbolicLink()) {
            rec.symlinksSkipped += 1;
            bumpTotals('symlinksSkipped');
            continue;
          }
          if (typeof childStat.isDirectory === 'function' && childStat.isDirectory()) {
            rec.directories += 1;
            bumpTotals('directories');
            if (depth + 1 > limits.maxDepth) {
              addReason(STORAGE_INVENTORY_LIMIT_REASONS.maxDepth);
              continue;
            }
            stack.push({ dir: child, depth: depth + 1 });
            continue;
          }
          if (typeof childStat.isFile === 'function' && childStat.isFile()) {
            const size = childStat.size;
            if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) {
              noteError('INVALID_SIZE', 'error:size');
              continue;
            }
            rec.files += 1;
            bumpTotals('files');
            rec.bytes += size;
            bumpTotals('bytes', size);
            continue;
          }
          rec.specialEntriesSkipped += 1;
          bumpTotals('specialEntriesSkipped');
        }
      }
    }

  }

  const categoryIds = Object.keys(categories);
  for (const categoryId of categoryIds) {
    const rec = categories[categoryId];
    rec.measured = rec.reasons.length === 0;
    rec.truncated = rec.reasons.some((reason) => reason.startsWith('limit:'));
  }
  const truncatedCategories = categoryIds.filter((categoryId) => categories[categoryId].truncated);
  const measuredCategories = categoryIds.filter((categoryId) => categories[categoryId].measured);
  const anyTruncated = truncatedCategories.length > 0;
  const durationMs = Math.round(elapsedMs());
  const generatedAt = new Date(startedAtMs).toISOString();
  const scanner = {
    name: STORAGE_INVENTORY_SCANNER_NAME,
    version: STORAGE_INVENTORY_SCANNER_VERSION,
    readOnly: true,
    followsSymlinks: false,
    readsFileContent: false,
    startedAt: generatedAt,
    durationMs,
    limits: { ...limits },
    truncated: anyTruncated,
    truncatedCategories: [...truncatedCategories],
    categoriesProcessed: scannedCategories,
    categoriesMeasured: measuredCategories.length,
    entries: totals.entries,
    files: totals.files,
    directories: totals.directories,
    bytes: totals.bytes,
    symlinksSkipped: totals.symlinksSkipped,
    specialEntriesSkipped: totals.specialEntriesSkipped,
    errors: totals.errors,
  };

  return {
    schema: STORAGE_INVENTORY_SCHEMA,
    generatedAt,
    deviceId: id,
    readOnly: true,
    truncated: anyTruncated,
    scanner,
    totals: {
      categories: categoryIds.length,
      measuredCategories: measuredCategories.length,
      unmeasuredCategories: categoryIds.length - measuredCategories.length,
      truncatedCategories: [...truncatedCategories],
      ...totals,
    },
    categories,
  };
}

/**
 * Stable in-memory cache scope for the handler: policy/device/data directory
 * plus the trusted expansion values and limits. The key is never exposed.
 */
export function storageInventoryCacheKey({
  policy,
  deviceId = null,
  dataDir = null,
  home = null,
  tmpdir = null,
  limits = {},
} = {}) {
  const effectiveHome = typeof home === 'string' && home.length > 0 ? home : os.homedir();
  const effectiveTmpdir = typeof tmpdir === 'string' && tmpdir.length > 0 ? tmpdir : os.tmpdir();
  const normalized = normalizePolicy(expandPolicyPaths(policy, { home: effectiveHome, tmpdir: effectiveTmpdir }));
  const id = typeof deviceId === 'string' && deviceId.length > 0 ? deviceId : normalized.defaultDevice;
  const device = Object.prototype.hasOwnProperty.call(normalized.devices, id) ? normalized.devices[id] : null;
  if (!device) throw new StoragePolicyError(`unknown device ${id}`);
  const scope = {
    deviceId: id,
    dataDir: typeof dataDir === 'string' ? dataDir : null,
    home: effectiveHome,
    tmpdir: effectiveTmpdir,
    limits: normalizeStorageInventoryLimits(limits ?? {}),
    device,
  };
  return createHash('sha256').update(JSON.stringify(scope)).digest('hex');
}
