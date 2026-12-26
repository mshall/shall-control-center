// W853 — storage admission API wired to the bounded read-only inventory
// scanner. Synthetic temp trees + injected snapshot/clock only; no external
// network, credentials, spend, deletion, cleanup or writes to scanned roots.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../src/app.js';
import {
  STORAGE_ADMISSION_LIMITATIONS,
  STORAGE_ADMISSION_NOTES,
  STORAGE_ADMISSION_PATH,
  buildStorageAdmissionReport,
  createStorageAdmissionHandler,
} from '../src/storageAdmissionApi.js';
import {
  STORAGE_INVENTORY_CACHE_TTL_MS,
  STORAGE_INVENTORY_LIMITS,
  STORAGE_INVENTORY_SCANNER_NAME,
  STORAGE_INVENTORY_SCANNER_VERSION,
  STORAGE_INVENTORY_SCHEMA,
  scanStorageInventory,
} from '../src/storageInventoryScanner.js';
import { normalizePolicy } from '../../../packages/shall-product/src/storageBudget.js';

const GIB = 1024 ** 3;
const T = Date.parse('2026-12-26T12:00:00.000Z');
const iso = (ms = T) => new Date(ms).toISOString();
const SNAPSHOT = Object.freeze({ totalBytes: 100 * GIB, freeBytes: 60 * GIB });

function withTempDir(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'shall-w853-api-'));
  try {
    return fn(base);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

async function withTempDirAsync(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'shall-w853-api-'));
  try {
    return await fn(base);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

function writeSized(file, size) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.alloc(size, 3));
}

function makePolicy(base, cacheBytes = 120) {
  writeSized(path.join(base, 'cache', 'nested', 'cached.bin'), cacheBytes);
  writeSized(path.join(base, 'kiorly-synthetic', 'never-visit.bin'), 999);
  return {
    schema: 'shall.storagePolicy.v1',
    version: 1,
    defaultDevice: 'device-a',
    notes: 'PRIVATE_W853_POLICY_NOTE',
    devices: {
      'device-a': {
        label: 'W853 synthetic device',
        role: 'local',
        budgetBytes: 100 * GIB,
        minFreeBytes: 20 * GIB,
        pressure: {
          warnFreeBytes: 45 * GIB, criticalFreeBytes: 30 * GIB, emergencyFreeBytes: 15 * GIB,
        },
        admissionBlockAtOrAbove: 'warn',
        note: 'PRIVATE_W853_DEVICE_NOTE',
        categories: {
          caches: {
            label: 'W853 synthetic caches', capBytes: 10 * GIB, reservedBytes: 1 * GIB,
            evictable: true, roots: [path.join(base, 'cache')],
          },
          ci: {
            label: 'W853 missing CI root', capBytes: 5 * GIB, reservedBytes: 0,
            evictable: true, roots: [path.join(base, 'missing-ci')],
          },
          kiorly: {
            label: 'W853 synthetic protected category', capBytes: 30 * GIB, reservedBytes: 15 * GIB,
            protected: true, evictable: false, roots: [path.join(base, 'kiorly-synthetic')],
          },
          worktrees: {
            label: 'W853 no roots', capBytes: 20 * GIB, reservedBytes: 0,
            evictable: true, roots: [],
          },
        },
      },
    },
  };
}

function spyFs() {
  const calls = { lstat: [], readdir: [] };
  return {
    calls,
    fs: {
      lstatSync(target, ...rest) {
        calls.lstat.push(String(target));
        return fs.lstatSync(target, ...rest);
      },
      readdirSync(target, ...rest) {
        calls.readdir.push(String(target));
        return fs.readdirSync(target, ...rest);
      },
    },
  };
}

function makeHandler({ base, policyRef, nowRef, fsSpy, scan, extra = {} }) {
  return createStorageAdmissionHandler({
    readPolicy: () => policyRef.policy,
    readSnapshot: () => SNAPSHOT,
    volumePath: base,
    isOwner: () => true,
    authGateEnabled: false,
    now: () => nowRef.now,
    scan: scan === undefined
      ? {
        limits: { maxDurationMs: 60_000 }, ttlMs: STORAGE_INVENTORY_CACHE_TTL_MS,
        fs: fsSpy.fs, home: base, tmpdir: base,
      }
      : scan,
    ...extra,
  });
}

function get(handler, query = '') {
  return handler({
    method: 'GET',
    authContext: null,
    url: `http://localhost${STORAGE_ADMISSION_PATH}${query}`,
  });
}

// ---------------------------------------------------------------------------
// Scanner inventory => API contract + actual evaluateAdmission verdicts.
// ---------------------------------------------------------------------------

test('W853 handler: default no-inventory path scans policy roots; source/scanner metadata, measured vs unmeasured categories, dry-run allowed vs category-cap blocked', async () => {
  await withTempDirAsync(async (base) => {
    const policyRef = { policy: makePolicy(base) };
    const nowRef = { now: T };
    const fsSpy = spyFs();
    const handler = makeHandler({ base, policyRef, nowRef, fsSpy });
    const before = { lstat: fsSpy.calls.lstat.length, readdir: fsSpy.calls.readdir.length };

    const first = await get(handler);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.headers['cache-control'], 'no-store');
    const body = first.body;
    assert.equal(body.schema, 'shall.storageAdmission.v1');
    assert.equal(body.readOnly, true);
    assert.equal(body.sideEffects, false);
    assert.equal(body.deletionPerformed, false);
    assert.equal(body.cleanupNotOffered, true);
    assert.equal(body.inventory.supplied, true);
    assert.equal(body.inventory.source, 'scanner');
    assert.equal(body.inventory.capturedAt, iso(T));
    assert.equal(body.inventory.measuredCategories, 1);
    assert.equal(body.inventory.categoryCount, 4);
    const meta = body.inventory.scanner;
    assert.equal(meta.name, STORAGE_INVENTORY_SCANNER_NAME);
    assert.equal(meta.version, STORAGE_INVENTORY_SCANNER_VERSION);
    assert.equal(meta.readOnly, true);
    assert.equal(meta.followsSymlinks, false);
    assert.equal(meta.readsFileContent, false);
    assert.deepEqual(meta.limits, { ...STORAGE_INVENTORY_LIMITS, maxDurationMs: 60_000 });
    assert.equal(meta.truncated, false);
    assert.deepEqual(meta.truncatedCategories, []);
    assert.deepEqual(meta.cache, { hit: false, ageMs: 0, ttlMs: STORAGE_INVENTORY_CACHE_TTL_MS });
    assert.equal(meta.errors, 0);
    assert.equal(meta.symlinksSkipped, 0);

    const byId = Object.fromEntries(body.categories.map((entry) => [entry.id, entry]));
    assert.equal(byId.caches.measured, true);
    assert.equal(byId.caches.usedBytes, 120);
    assert.equal(byId.caches.overCap, false);
    assert.equal(byId.caches.status, 'within-cap');
    assert.equal(byId.ci.measured, false);
    assert.equal(byId.ci.usedBytes, null);
    assert.equal(byId.ci.status, 'unmeasured');
    assert.equal(byId.kiorly.measured, false);
    assert.equal(byId.kiorly.usedBytes, null);
    assert.equal(byId.kiorly.protected, true);
    assert.equal(byId.worktrees.measured, false);
    assert.equal(byId.worktrees.usedBytes, null);
    assert.equal(body.quotaTotals.measuredCategories, 1);
    assert.equal(body.quotaTotals.usedBytes, 120);
    assert.equal(body.admission, null);
    assert.deepEqual(body.notes, [...STORAGE_ADMISSION_NOTES]);
    assert.deepEqual(body.limitations, [...STORAGE_ADMISSION_LIMITATIONS]);

    // The scanner metadata / inventory projection never exposes roots or notes.
    const inventoryText = JSON.stringify(body.inventory);
    assert.equal(inventoryText.includes(base), false);
    assert.equal(inventoryText.includes('PRIVATE_W853'), false);
    assert.equal(JSON.stringify(body.categories).includes(base), false);
    assert.equal(JSON.stringify(first.body).includes('PRIVATE_W853'), false);
    assert.equal(Object.hasOwn(byId.caches, 'roots'), false);
    assert.equal(fsSpy.calls.readdir.some((target) => target.startsWith(path.join(base, 'kiorly-synthetic'))), false);
    assert.equal(fsSpy.calls.lstat.some((target) => target.startsWith(path.join(base, 'kiorly-synthetic'))), false);
    assert.ok(fsSpy.calls.readdir.length > before.readdir);

    // Cache hit: same explicit now -> no extra lstat/readdir, same capturedAt.
    const afterFirst = { lstat: fsSpy.calls.lstat.length, readdir: fsSpy.calls.readdir.length };
    const allowed = await get(handler, `?category=caches&bytes=${GIB}`);
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body.inventory.source, 'scanner');
    assert.deepEqual(allowed.body.inventory.scanner.cache, { hit: true, ageMs: 0, ttlMs: 15_000 });
    assert.equal(allowed.body.inventory.capturedAt, iso(T));
    assert.equal(allowed.body.admission.allowed, true);
    assert.equal(allowed.body.admission.blocked, false);
    assert.deepEqual(allowed.body.admission.reasons, [], 'real evaluateAdmission allowed with measured usage');
    assert.equal(allowed.body.admission.categoryUsageMeasured, true);
    assert.equal(allowed.body.admission.categoryUsedBytes, 120);
    assert.equal(allowed.body.admission.projectedCategoryBytes, GIB + 120);
    assert.equal(allowed.body.admission.headroom.categoryCapHeadroomBytes, 10 * GIB - (GIB + 120));
    assert.equal(fsSpy.calls.lstat.length, afterFirst.lstat, 'cache hit must not rescan');
    assert.equal(fsSpy.calls.readdir.length, afterFirst.readdir, 'cache hit must not rescan');

    // Over-cap preview is blocked by the existing pure evaluateAdmission cap rule.
    const blocked = await get(handler, `?category=caches&bytes=${10 * GIB}`);
    assert.equal(blocked.status, 200);
    assert.equal(blocked.body.inventory.scanner.cache.hit, true);
    assert.equal(blocked.body.admission.allowed, false);
    assert.equal(blocked.body.admission.blocked, true);
    assert.deepEqual(blocked.body.admission.reasons, ['category-cap']);
    assert.equal(blocked.body.admission.projectedCategoryBytes, 10 * GIB + 120);
    assert.equal(blocked.body.admission.headroom.categoryCapHeadroomBytes, -120);

    // Missing root and protected category stay unmeasured and fail closed.
    const missing = await get(handler, '?category=ci&bytes=1');
    assert.equal(missing.status, 200);
    assert.equal(missing.body.admission.allowed, false);
    assert.equal(missing.body.admission.categoryUsageMeasured, false);
    assert.equal(missing.body.admission.categoryUsedBytes, null);
    assert.equal(missing.body.admission.projectedCategoryBytes, null);
    assert.ok(missing.body.admission.reasons.includes('category-usage-unmeasured'));
    assert.ok(missing.body.admission.reasons.includes('invalid-category-usage'));
    const protectedPreview = await get(handler, '?category=kiorly&bytes=1');
    assert.equal(protectedPreview.status, 200);
    assert.equal(protectedPreview.body.admission.allowed, false);
    assert.equal(protectedPreview.body.admission.categoryUsageMeasured, false);
    assert.ok(protectedPreview.body.admission.reasons.includes('category-usage-unmeasured'));
    assert.equal(fsSpy.calls.readdir.some((target) => target.startsWith(path.join(base, 'kiorly-synthetic'))), false);
    assert.equal(fsSpy.calls.lstat.some((target) => target.startsWith(path.join(base, 'kiorly-synthetic'))), false);

    // TTL: still cached 1 ms before expiry; exactly at TTL -> rescan; then cache again.
    nowRef.now = T + 14_999;
    const stillCached = await get(handler);
    assert.equal(stillCached.body.inventory.scanner.cache.hit, true);
    assert.deepEqual(stillCached.body.inventory.scanner.cache, { hit: true, ageMs: 14_999, ttlMs: 15_000 });
    assert.equal(stillCached.body.inventory.capturedAt, iso(T));
    assert.equal(fsSpy.calls.lstat.length, afterFirst.lstat);
    assert.equal(fsSpy.calls.readdir.length, afterFirst.readdir);

    nowRef.now = T + 15_000;
    const expired = await get(handler);
    assert.equal(expired.status, 200);
    assert.equal(expired.body.inventory.source, 'scanner');
    assert.deepEqual(expired.body.inventory.scanner.cache, { hit: false, ageMs: 0, ttlMs: 15_000 });
    assert.equal(expired.body.inventory.capturedAt, iso(T + 15_000));
    assert.ok(fsSpy.calls.lstat.length > afterFirst.lstat, 'TTL expiry triggers a fresh scan');
    assert.ok(fsSpy.calls.readdir.length > afterFirst.readdir);
    assert.equal(expired.body.categories.find((entry) => entry.id === 'caches').usedBytes, 120);

    nowRef.now = T + 15_001;
    const recached = await get(handler);
    assert.deepEqual(recached.body.inventory.scanner.cache, { hit: true, ageMs: 1, ttlMs: 15_000 });
    assert.equal(recached.body.inventory.capturedAt, iso(T + 15_000));

    // Policy change -> different cache key -> fresh scan with the new root size.
    const changedPolicy = makePolicy(base);
    const changedRoot = path.join(base, 'cache-changed');
    writeSized(path.join(changedRoot, 'nested', 'changed.bin'), 7);
    changedPolicy.devices['device-a'].categories.caches.roots = [changedRoot];
    policyRef.policy = changedPolicy;
    nowRef.now = T + 20_000;
    const rescanned = await get(handler);
    assert.equal(rescanned.status, 200);
    assert.equal(rescanned.body.inventory.source, 'scanner');
    assert.equal(rescanned.body.inventory.scanner.cache.hit, false);
    assert.equal(rescanned.body.inventory.capturedAt, iso(T + 20_000));
    assert.equal(rescanned.body.categories.find((entry) => entry.id === 'caches').usedBytes, 7);

    // scan-disabled path: source none, no scanner metadata, no filesystem scan.
    const disabledSpy = spyFs();
    const disabled = makeHandler({
      base, policyRef, nowRef, fsSpy: disabledSpy, scan: false,
    });
    const disabledResult = await get(disabled);
    assert.equal(disabledResult.status, 200);
    assert.equal(disabledResult.body.inventory.supplied, false);
    assert.equal(disabledResult.body.inventory.source, 'none');
    assert.equal(disabledResult.body.inventory.scanner, null);
    assert.equal(disabledResult.body.quotaTotals.measuredCategories, 0);
    assert.equal(disabledSpy.calls.lstat.length + disabledSpy.calls.readdir.length, 0);
    const disabledPreview = await get(disabled, '?category=caches&bytes=1');
    assert.equal(disabledPreview.body.admission.allowed, false);
    assert.ok(disabledPreview.body.admission.reasons.includes('category-usage-unmeasured'));

    // Explicit trusted inventory wins over the scanner (no scan).
    const suppliedSpy = spyFs();
    const supplied = makeHandler({
      base, policyRef, nowRef, fsSpy: suppliedSpy,
      extra: { inventory: { categories: { caches: { bytes: 55, measured: true } } } },
    });
    const suppliedResult = await get(supplied);
    assert.equal(suppliedResult.status, 200);
    assert.equal(suppliedResult.body.inventory.source, 'supplied');
    assert.equal(suppliedResult.body.inventory.supplied, true);
    assert.equal(suppliedResult.body.inventory.scanner, null);
    assert.equal(suppliedResult.body.categories.find((entry) => entry.id === 'caches').usedBytes, 55);
    assert.equal(suppliedSpy.calls.lstat.length + suppliedSpy.calls.readdir.length, 0);

    // A failing scanner is reported as an explicit unmeasured, fail-closed result.
    const failed = makeHandler({
      base, policyRef, nowRef, fsSpy: spyFs(),
      scan: {
        limits: { maxDurationMs: 60_000 }, ttlMs: 15_000, home: base, tmpdir: base,
        clock: () => { throw new Error('RAW_SCANNER_FAILURE_SECRET'); },
      },
    });
    const failedResult = await get(failed);
    assert.equal(failedResult.status, 200);
    assert.equal(failedResult.body.inventory.source, 'none');
    assert.equal(failedResult.body.inventory.supplied, false);
    assert.equal(failedResult.body.inventory.measuredCategories, 0);
    assert.equal(failedResult.body.inventory.scanner.failed, true);
    assert.equal(failedResult.body.inventory.scanner.error, 'scan-unavailable');
    assert.equal(JSON.stringify(failedResult.body).includes('RAW_SCANNER_FAILURE_SECRET'), false);
    assert.equal(failedResult.body.categories.every((entry) => entry.usedBytes === null && entry.measured === false), true);
    const failedPreview = await get(failed, '?category=caches&bytes=1');
    assert.equal(failedPreview.body.admission.allowed, false);
    assert.ok(failedPreview.body.admission.reasons.includes('category-usage-unmeasured'));
  });
});

// ---------------------------------------------------------------------------
// Pure report accepts a scanner inventory + metadata.
// ---------------------------------------------------------------------------

test('W853 pure report: scanner inventory is projected as source scanner with metadata and quotas; supplied/none sources unchanged', () => {
  withTempDir((base) => {
    const policy = makePolicy(base);
    const inventory = scanStorageInventory({
      policy, now: T, home: base, tmpdir: base, limits: { maxDurationMs: 60_000 },
    });
    assert.equal(inventory.schema, STORAGE_INVENTORY_SCHEMA);
    const report = buildStorageAdmissionReport({
      policy,
      snapshot: SNAPSHOT,
      inventory,
      inventorySource: 'scanner',
      inventoryScanner: inventory.scanner,
      now: T,
      volumePath: '/synthetic/data',
    });
    assert.equal(report.inventory.source, 'scanner');
    assert.equal(report.inventory.supplied, true);
    assert.equal(report.inventory.capturedAt, iso(T));
    assert.equal(report.inventory.measuredCategories, 1);
    assert.equal(report.inventory.categoryCount, 4);
    assert.equal(report.inventory.scanner.name, STORAGE_INVENTORY_SCANNER_NAME);
    assert.equal(report.inventory.scanner.limits.maxDurationMs, 60_000);
    assert.equal(report.categories.find((entry) => entry.id === 'caches').usedBytes, 120);
    assert.equal(report.categories.find((entry) => entry.id === 'ci').usedBytes, null);
    assert.equal(report.quotaTotals.measuredCategories, 1);

    const supplied = buildStorageAdmissionReport({
      policy, snapshot: SNAPSHOT, inventory: { categories: { caches: { bytes: 10, measured: true } } },
      now: T, volumePath: '/synthetic/data',
    });
    assert.equal(supplied.inventory.source, 'supplied');
    assert.equal(supplied.inventory.scanner, null);
    assert.equal(supplied.categories.find((entry) => entry.id === 'caches').usedBytes, 10);

    const none = buildStorageAdmissionReport({
      policy, snapshot: SNAPSHOT, inventory: null, now: T, volumePath: '/synthetic/data',
    });
    assert.equal(none.inventory.source, 'none');
    assert.equal(none.inventory.supplied, false);
    assert.equal(none.inventory.scanner, null);
    assert.equal(none.quotaTotals.measuredCategories, 0);
    assert.equal(normalizePolicy(policy).devices['device-a'].categories.kiorly.protected, true);
  });
});

// ---------------------------------------------------------------------------
// Real createApp route wiring with default scanner option and temp-policy roots.
// ---------------------------------------------------------------------------

test('W853 createApp real route: default scanner option yields measured usage and actual evaluateAdmission allowed/blocked verdicts; no writes', async () => {
  await withTempDirAsync(async (base) => {
    const policy = makePolicy(base, 64);
    const dataDir = path.join(base, 'runtime-data');
    fs.mkdirSync(dataDir, { recursive: true });
    let runtime = null;
    try {
      runtime = createApp({
        dbPath: ':memory:',
        dataDir,
        autoStartScheduler: false,
        v7Now: () => T,
        storageAdmissionPolicy: policy,
        storageAdmissionSnapshot: SNAPSHOT,
        // Deliberately no storageAdmissionInventory and no storageAdmissionScan:
        // the app-level default (W853 scan enabled) must supply real usage.
      });
      const request = async (suffix = '') => {
        const response = await runtime.app.request(`http://localhost${STORAGE_ADMISSION_PATH}${suffix}`);
        const text = await response.text();
        let body = null;
        try { body = text ? JSON.parse(text) : null; } catch { body = null; }
        return { status: response.status, body, text, headers: response.headers };
      };

      const summary = await request();
      assert.equal(summary.status, 200, summary.text.slice(0, 500));
      assert.equal(summary.headers.get('cache-control'), 'no-store');
      assert.equal(summary.body.inventory.source, 'scanner');
      assert.equal(summary.body.inventory.supplied, true);
      assert.equal(summary.body.inventory.measuredCategories, 1);
      assert.equal(summary.body.inventory.scanner.name, STORAGE_INVENTORY_SCANNER_NAME);
      assert.deepEqual(summary.body.inventory.scanner.limits, { ...STORAGE_INVENTORY_LIMITS });
      assert.equal(summary.body.inventory.scanner.cache.hit, false);
      assert.equal(summary.body.inventory.scanner.cache.ttlMs, STORAGE_INVENTORY_CACHE_TTL_MS);
      const caches = summary.body.categories.find((entry) => entry.id === 'caches');
      assert.equal(caches.measured, true);
      assert.equal(caches.usedBytes, 64);
      assert.equal(summary.body.categories.find((entry) => entry.id === 'ci').usedBytes, null);
      assert.equal(summary.body.categories.find((entry) => entry.id === 'kiorly').usedBytes, null);
      assert.equal(summary.body.sideEffects, false);
      assert.equal(summary.body.deletionPerformed, false);
      assert.equal(summary.body.cleanupNotOffered, true);
      assert.equal(summary.body.actionsAvailable, false);
      assert.equal(summary.body.approvalToken, null);
      assert.equal(Object.hasOwn(caches, 'roots'), false);
      assert.equal(JSON.stringify(summary.body.inventory).includes(base), false);
      assert.equal(JSON.stringify(summary.body.categories).includes(base), false);

      const allowed = await request(`?category=caches&bytes=${GIB}`);
      assert.equal(allowed.status, 200);
      assert.equal(allowed.body.inventory.scanner.cache.hit, true);
      assert.equal(allowed.body.admission.allowed, true);
      assert.deepEqual(allowed.body.admission.reasons, []);
      assert.equal(allowed.body.admission.categoryUsageMeasured, true);
      assert.equal(allowed.body.admission.categoryUsedBytes, 64);

      const blocked = await request(`?category=caches&bytes=${10 * GIB}`);
      assert.equal(blocked.status, 200);
      assert.equal(blocked.body.admission.allowed, false);
      assert.equal(blocked.body.admission.blocked, true);
      assert.deepEqual(blocked.body.admission.reasons, ['category-cap']);
      assert.equal(blocked.body.admission.categoryUsageMeasured, true);

      const ci = await request('?category=ci&bytes=1');
      assert.equal(ci.status, 200);
      assert.equal(ci.body.admission.allowed, false);
      assert.ok(ci.body.admission.reasons.includes('category-usage-unmeasured'));

      // Existing strict query/auth surface remains intact: unknown key -> 400.
      const bad = await request('?path=%2Fetc%2Fpasswd');
      assert.equal(bad.status, 400);
      assert.equal(bad.body.code, 'storage_admission/invalid_query');
      assert.deepEqual(Object.keys(bad.body).sort(), ['code', 'error']);
    } finally {
      try { runtime?.db?.close(); } catch { /* already closed */ }
    }
  });
});

// ---------------------------------------------------------------------------
// Server-owned scanner option validation + source guard.
// ---------------------------------------------------------------------------

test('W853 handler option validation rejects invalid scan config at construction; GET-only route is unchanged', () => {
  const base = '/synthetic/w853';
  const common = {
    readPolicy: () => ({ devices: {} }),
    readSnapshot: () => SNAPSHOT,
    volumePath: base,
    isOwner: () => true,
  };
  assert.throws(
    () => createStorageAdmissionHandler({ ...common, scan: { limits: { unknown: 1 } } }),
    /storageAdmissionScan\.limits is invalid/,
  );
  assert.throws(
    () => createStorageAdmissionHandler({ ...common, scan: { ttlMs: -1 } }),
    /ttlMs/,
  );
  assert.throws(
    () => createStorageAdmissionHandler({ ...common, scan: { fs: { lstatSync() {} } } }),
    /lstatSync and readdirSync/,
  );
  assert.throws(
    () => createStorageAdmissionHandler({ ...common, scan: 'auto' }),
    /boolean or an options object/,
  );
});
