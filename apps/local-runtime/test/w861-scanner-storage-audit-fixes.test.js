// W861 — regression tests for W857 audit findings F3, F6 and F7.
//
// Synthetic temp trees only: no external network, credentials, spend or
// non-temp writes. The W857 audit test/repro/evidence files are untouched;
// these are separate regression tests for the fixed behaviour.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  STORAGE_INVENTORY_CLOCK_ROLLBACK_REASON,
  STORAGE_INVENTORY_LIMIT_REASONS,
  scanStorageInventory,
} from '../src/storageInventoryScanner.js';
import {
  STORAGE_ADMISSION_ERROR_CODES,
  STORAGE_ADMISSION_PATH,
  STORAGE_ADMISSION_UNSAFE_PROJECTION_REASON,
  buildStorageAdmissionReport,
  createStorageAdmissionHandler,
  parseStorageAdmissionQuery,
} from '../src/storageAdmissionApi.js';
import {
  StoragePolicyError,
  evaluateAdmission,
  normalizePolicy,
  normalizeSnapshot,
} from '../../../packages/shall-product/src/storageBudget.js';

const GIB = 1024 ** 3;
const T = Date.parse('2026-12-26T12:00:00.000Z');
const iso = (ms = T) => new Date(ms).toISOString();

function withTempDir(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'shall-w861-'));
  try {
    return fn(base);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

function writeSized(file, size) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.alloc(size, 7));
}

function category(roots, extra = {}) {
  return { label: 'w861 synthetic category', capBytes: 10 * GIB, reservedBytes: 0, evictable: true, roots, ...extra };
}

function makePolicy(categories) {
  return {
    schema: 'shall.storagePolicy.v1', version: 1, defaultDevice: 'device-a',
    notes: 'W861 synthetic policy; never a user policy',
    devices: {
      'device-a': {
        label: 'W861 synthetic device', role: 'local', budgetBytes: 100 * GIB, minFreeBytes: 20 * GIB,
        pressure: { warnFreeBytes: 45 * GIB, criticalFreeBytes: 30 * GIB, emergencyFreeBytes: 15 * GIB },
        admissionBlockAtOrAbove: 'warn', categories,
      },
    },
  };
}

// A synchronous pause to make the real monotonic clock pass the 1ms budget
// deterministically (no reliance on filesystem speed).
function delayMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function smallTree(base) {
  const root = path.join(base, 'root');
  writeSized(path.join(root, 'one.bin'), 10);
  writeSized(path.join(root, 'sub', 'two.bin'), 20);
  return root;
}

// ---------------------------------------------------------------------------
// F3 — time budget must not depend on how `now` was supplied; rollback is
// latched and never resets elapsed.
// ---------------------------------------------------------------------------

test('W861 F3: numeric and ISO-string `now` keep generatedAt and still enforce maxDurationMs with the default monotonic clock', () => {
  withTempDir((base) => {
    const root = smallTree(base);
    const policy = makePolicy({ caches: category([root]) });
    const limits = { maxEntriesPerCategory: 100, maxEntriesTotal: 100, maxDepth: 4, maxDurationMs: 1 };
    const slowFs = () => ({
      lstatSync: (...args) => fs.lstatSync(...args),
      readdirSync: (...args) => { delayMs(4); return fs.readdirSync(...args); },
    });

    const numeric = scanStorageInventory({ policy, now: T, fs: slowFs(), limits });
    assert.equal(numeric.generatedAt, iso(T), 'numeric now is still the generatedAt display value');
    assert.equal(numeric.categories.caches.measured, false);
    assert.equal(numeric.categories.caches.truncated, true);
    assert.ok(numeric.categories.caches.reasons.includes(STORAGE_INVENTORY_LIMIT_REASONS.maxDurationMs));
    assert.ok(numeric.categories.caches.entries < 3, 'the 1ms budget stopped the walk');

    const isoString = '2026-12-26T12:00:00.000Z';
    const stringNow = scanStorageInventory({ policy, now: isoString, fs: slowFs(), limits });
    assert.equal(stringNow.generatedAt, isoString);
    assert.equal(stringNow.categories.caches.measured, false);
    assert.ok(stringNow.categories.caches.reasons.includes(STORAGE_INVENTORY_LIMIT_REASONS.maxDurationMs));
    assert.ok(stringNow.categories.caches.entries < 3);
  });
});

test('W861 F3: supplied clock enforces maxDurationMs; a backwards clock is latched unmeasured and never resets elapsed', () => {
  withTempDir((base) => {
    const root = smallTree(base);
    const policy = makePolicy({ caches: category([root]) });
    const limits = { maxEntriesPerCategory: 100, maxEntriesTotal: 100, maxDepth: 4, maxDurationMs: 50 };

    // Supplied clock: advancing only when readdir runs (same model as W853's
    // deterministic clock test) — the budget stops before the first entry.
    let budgetNow = 0;
    const advancingFs = {
      lstatSync: (...args) => fs.lstatSync(...args),
      readdirSync: (...args) => { budgetNow += 100; return fs.readdirSync(...args); },
    };
    const advancing = scanStorageInventory({
      policy, now: T, clock: () => budgetNow, fs: advancingFs, limits,
    });
    assert.equal(advancing.categories.caches.measured, false);
    assert.ok(advancing.categories.caches.reasons.includes(STORAGE_INVENTORY_LIMIT_REASONS.maxDurationMs));
    assert.equal(advancing.categories.caches.entries, 0);
    assert.equal(advancing.scanner.durationMs, 100);

    // Clock that immediately jumps backwards: elapsed must not reset to 0 and
    // the category must never be reported measured.
    let calls = 0;
    const backwards = scanStorageInventory({
      policy, now: T, clock: () => (calls += 1) === 1 ? 1_000_000 : 0, limits,
    });
    assert.equal(backwards.categories.caches.measured, false);
    assert.ok(backwards.categories.caches.reasons.includes(STORAGE_INVENTORY_CLOCK_ROLLBACK_REASON));
    assert.ok(backwards.categories.caches.reasons.includes(STORAGE_INVENTORY_LIMIT_REASONS.maxDurationMs));
    assert.equal(backwards.categories.caches.entries, 0);
    assert.equal(backwards.scanner.durationMs, 0, 'no negative or reset elapsed is reported');

    // Mid-scan rollback: 25ms is accumulated and some entries are counted,
    // then the clock goes backwards. Elapsed stays at 25 (not reset to 0), so
    // the 50ms deadline is hit and the category is unmeasured.
    const clockState = { now: 0 };
    let readdirCalls = 0;
    const rollingFs = {
      lstatSync: (...args) => fs.lstatSync(...args),
      readdirSync: (...args) => {
        readdirCalls += 1;
        clockState.now += 25;
        const entries = fs.readdirSync(...args);
        if (readdirCalls === 2) clockState.now -= 100;
        return entries;
      },
    };
    const midRollback = scanStorageInventory({
      policy, now: T, clock: () => clockState.now, fs: rollingFs, limits,
    });
    assert.equal(midRollback.categories.caches.measured, false);
    assert.ok(midRollback.categories.caches.reasons.includes(STORAGE_INVENTORY_CLOCK_ROLLBACK_REASON));
    assert.equal(midRollback.categories.caches.entries, 2, 'entries before the rollback were counted');
    assert.equal(midRollback.categories.caches.bytes, 10);
    assert.equal(midRollback.scanner.durationMs, 25, 'elapsed is preserved, never reset by a backward clock');
  });
});

// ---------------------------------------------------------------------------
// F6 — directory identity TOCTOU (symlink swap and same-type replacement).
// ---------------------------------------------------------------------------

function racePolicy(root) {
  return makePolicy({ caches: category([root]) });
}

const RACE_LIMITS = { maxEntriesPerCategory: 100, maxEntriesTotal: 200, maxDepth: 4, maxDurationMs: 60_000 };

test('W861 F6: lstat/readdir-only fs — a directory swapped to an outside symlink is detected, unmeasured, and outside bytes are never counted', () => {
  withTempDir((base) => {
    const root = path.join(base, 'root');
    const sub = path.join(root, 'sub');
    const outside = path.join(base, 'outside');
    fs.mkdirSync(sub, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    writeSized(path.join(root, 'inside.bin'), 4);
    writeSized(path.join(sub, 'inside-sub.bin'), 4);
    writeSized(path.join(outside, 'outside-secret.bin'), 1024);

    const control = scanStorageInventory({ policy: racePolicy(root), now: T, limits: RACE_LIMITS });
    assert.equal(control.categories.caches.measured, true);
    assert.equal(control.categories.caches.bytes, 8);

    const lstatCalls = [];
    const readdirCalls = [];
    let swapped = false;
    const racingFs = {
      lstatSync(target, ...rest) {
        lstatCalls.push(String(target));
        const stat = fs.lstatSync(target, ...rest);
        if (!swapped && target === sub) {
          swapped = true;
          fs.rmSync(sub, { recursive: true, force: true });
          fs.symlinkSync(outside, sub);
        }
        return stat;
      },
      readdirSync(target, ...rest) {
        readdirCalls.push(String(target));
        return fs.readdirSync(target, ...rest);
      },
    };
    const raced = scanStorageInventory({ policy: racePolicy(root), now: T, fs: racingFs, limits: RACE_LIMITS });
    const rec = raced.categories.caches;
    assert.equal(swapped, true);
    assert.equal(rec.measured, false, 'a raced category must never be measured');
    assert.deepEqual(rec.reasons, ['error:directory-changed']);
    assert.equal(rec.errorCodes.includes('ECHANGED'), true);
    assert.equal(rec.errors, 1);
    assert.equal(rec.bytes, 4, 'only the pre-race inside file is counted; the 1024-byte outside file is not');
    assert.equal(rec.files, 1);
    assert.equal(rec.directories, 1, 'the directory entry was counted when its lstat still said directory');
    assert.equal(rec.entries, 2, 'the swapped entry was listed but never descended into');
    assert.equal(rec.symlinksSkipped, 0);
    assert.equal(readdirCalls.includes(sub), false, 'the swapped directory path is never read');
    assert.equal(lstatCalls.some((target) => target === outside || target.startsWith(outside + path.sep)), false,
      'no lstat is ever issued against the outside directory');
    assert.equal(JSON.stringify(raced).includes(outside), false);
  });
});

test('W861 F6: fd-anchored traversal detects a directory→symlink swap fail-closed, closes every anchor fd, and still measures the control tree', () => {
  withTempDir((base) => {
    const root = path.join(base, 'root');
    const sub = path.join(root, 'sub');
    const outside = path.join(base, 'outside');
    fs.mkdirSync(sub, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    writeSized(path.join(root, 'inside.bin'), 4);
    writeSized(path.join(sub, 'inside-sub.bin'), 4);
    writeSized(path.join(outside, 'outside-secret.bin'), 1024);

    const counters = { opens: 0, closes: 0 };

    function makeAnchoredFs(doSwap) {
      let swapped = false;
      return {
        ...fs,
        openSync(target, ...rest) {
          const fd = fs.openSync(target, ...rest);
          counters.opens += 1;
          return fd;
        },
        closeSync(target, ...rest) {
          const result = fs.closeSync(target, ...rest);
          counters.closes += 1;
          return result;
        },
        lstatSync(target, ...rest) {
          const stat = fs.lstatSync(target, ...rest);
          if (doSwap && !swapped && target === sub) {
            swapped = true;
            fs.rmSync(sub, { recursive: true, force: true });
            fs.symlinkSync(outside, sub);
          }
          return stat;
        },
      };
    }

    const control = scanStorageInventory({
      policy: racePolicy(root), now: T, fs: makeAnchoredFs(false), limits: RACE_LIMITS,
    });
    assert.equal(control.categories.caches.measured, true);
    assert.equal(control.categories.caches.bytes, 8);
    assert.ok(counters.opens >= 2, 'the anchored fs path really opened directory fds');
    assert.equal(counters.closes, counters.opens, 'every anchored fd is closed');

    counters.opens = 0; counters.closes = 0;
    const raced = scanStorageInventory({
      policy: racePolicy(root), now: T, fs: makeAnchoredFs(true), limits: RACE_LIMITS,
    });
    const rec = raced.categories.caches;
    assert.equal(rec.measured, false);
    assert.deepEqual(rec.reasons, ['error:directory-changed']);
    assert.equal(rec.errorCodes.includes('ECHANGED'), true);
    assert.equal(rec.bytes, 4);
    assert.equal(rec.files, 1);
    assert.equal(rec.entries, 2);
    assert.ok(counters.opens >= 1, 'the root anchor fd was opened before the swap');
    assert.equal(counters.closes, counters.opens, 'no fd leaks on the race path');
  });
});

test('W861 F6: a same-type directory replacement (different dev/ino) is also detected fail-closed in anchored mode', () => {
  withTempDir((base) => {
    const root = path.join(base, 'root');
    const sub = path.join(root, 'sub');
    fs.mkdirSync(sub, { recursive: true });
    writeSized(path.join(root, 'inside.bin'), 4);
    writeSized(path.join(sub, 'before.bin'), 4);
    // Prepare the replacement directory BEFORE the swap outside the scanned
    // root. Renaming it over the old directory guarantees a distinct inode
    // even on filesystems that eagerly reuse an inode after rmdir+mkdir
    // (e.g. the Linux overlay filesystem used by the L4 container). The old
    // directory stays alive under a sibling name until the rename completes.
    const replacement = path.join(base, 'replacement');
    const displaced = path.join(base, 'displaced-sub');
    fs.mkdirSync(replacement, { recursive: true });
    writeSized(path.join(replacement, 'after-replacement.bin'), 777);

    let replaced = false;
    const replacingFs = {
      ...fs,
      lstatSync(target, ...rest) {
        const stat = fs.lstatSync(target, ...rest);
        if (!replaced && target === sub) {
          replaced = true;
          fs.renameSync(sub, displaced);
          fs.renameSync(replacement, sub);
        }
        return stat;
      },
    };
    const raced = scanStorageInventory({
      policy: racePolicy(root), now: T, fs: replacingFs, limits: RACE_LIMITS,
    });
    const rec = raced.categories.caches;
    assert.equal(replaced, true);
    assert.equal(rec.measured, false);
    assert.deepEqual(rec.reasons, ['error:directory-changed']);
    assert.equal(rec.bytes, 4, 'the replacement directory contents are never counted');
  });
});

// ---------------------------------------------------------------------------
// F7 — MAX_SAFE preview arithmetic must emit exact safe integers or null.
// ---------------------------------------------------------------------------

function previewPolicy(overrides = {}) {
  return {
    schema: 'shall.storagePolicy.v1', version: 1, defaultDevice: 'device-a',
    devices: {
      'device-a': {
        label: 'W861 synthetic device', role: 'local', budgetBytes: 100 * GIB, minFreeBytes: 20 * GIB,
        pressure: { warnFreeBytes: 45 * GIB, criticalFreeBytes: 30 * GIB, emergencyFreeBytes: 15 * GIB },
        admissionBlockAtOrAbove: 'warn',
        categories: {
          caches: { label: 'caches', capBytes: 500, reservedBytes: 0, evictable: true, roots: [] },
        },
        ...overrides,
      },
    },
  };
}

function maxSafeReport(policy = previewPolicy()) {
  const snapshot = { totalBytes: 1_000_000_000_000, freeBytes: 500_000_000_000 };
  return buildStorageAdmissionReport({
    policy, deviceId: 'device-a', snapshot,
    inventory: { categories: { caches: { bytes: 300, measured: true } } },
    inventorySource: 'supplied', now: T, volumePath: '/tmp/w861-volume',
    category: 'caches', bytes: Number.MAX_SAFE_INTEGER,
  });
}

test('W861 F7: MAX_SAFE preview emits only exact safe integers or null with the explicit reason; blocked semantics are unchanged', () => {
  const policy = previewPolicy();
  const report = maxSafeReport(policy);
  const admission = report.admission;

  assert.equal(admission.requestedBytes, Number.MAX_SAFE_INTEGER);
  assert.equal(admission.allowed, false);
  assert.equal(admission.blocked, true);
  assert.ok(admission.reasons.includes(STORAGE_ADMISSION_UNSAFE_PROJECTION_REASON));

  // Exact BigInt check: 500e9 + MAX_SAFE is NOT a safe integer -> null.
  const exactDeviceUsed = 500_000_000_000n + BigInt(Number.MAX_SAFE_INTEGER);
  assert.ok(exactDeviceUsed > BigInt(Number.MAX_SAFE_INTEGER));
  assert.equal(admission.projectedDeviceUsedBytes, null);
  assert.equal(admission.projectedCategoryBytes, null, '300 + MAX_SAFE is not representable either');
  assert.equal(admission.headroom.deviceBudgetHeadroomBytes, null);

  // Everything non-null in the projection/headroom is an exact safe integer.
  for (const [name, value] of Object.entries(admission.headroom)) {
    assert.ok(value === null || Number.isSafeInteger(value), `headroom.${name} must be null or a safe integer (got ${value})`);
  }
  // The safe ones are computed exactly (from BigInt operands), not rounded.
  assert.equal(admission.projectedFreeBytes,
    Number(BigInt(500_000_000_000) - BigInt(Number.MAX_SAFE_INTEGER)));
  assert.equal(admission.headroom.freeBytesAfterRequest, admission.projectedFreeBytes);
  assert.equal(admission.headroom.freeBytesAboveMinFreeFloor,
    Number(BigInt(500_000_000_000) - BigInt(Number.MAX_SAFE_INTEGER) - BigInt(20 * GIB)));
  assert.equal(admission.headroom.categoryCapHeadroomBytes,
    Number(500n - BigInt(300) - BigInt(Number.MAX_SAFE_INTEGER)));

  // The verdict is unchanged: it equals the pure storageBudget evaluation.
  const normalized = normalizePolicy(policy);
  const normalizedSnapshot = normalizeSnapshot({ totalBytes: 1_000_000_000_000, freeBytes: 500_000_000_000 });
  const pure = evaluateAdmission({
    device: normalized.devices['device-a'], snapshot: normalizedSnapshot, category: 'caches',
    bytes: Number.MAX_SAFE_INTEGER, categoryUsedBytes: 300,
  });
  assert.equal(admission.allowed, pure.allowed);
  assert.equal(admission.blocked, !pure.allowed);
  assert.deepEqual(admission.reasons, [...pure.reasons, STORAGE_ADMISSION_UNSAFE_PROJECTION_REASON]);
});

test('W861 F7: a MAX_SAFE preview that stays allowed keeps allowed:true and adds the unsafe-projection reason without blocking', () => {
  // Construct an allowed boundary: free == request, category usage 1, and a
  // cap/budget above the rounded sum. projectedCategoryBytes = MAX_SAFE + 1 is
  // the only unsafe output, yet evaluateAdmission allows the request.
  const policy = {
    schema: 'shall.storagePolicy.v1', version: 1, defaultDevice: 'device-a',
    devices: {
      'device-a': {
        label: 'W861 huge synthetic device', role: 'local',
        budgetBytes: 10_000_000_000_000_000, minFreeBytes: 0,
        pressure: { warnFreeBytes: 0, criticalFreeBytes: 0, emergencyFreeBytes: 0 },
        admissionBlockAtOrAbove: 'warn',
        categories: {
          caches: { label: 'caches', capBytes: 10_000_000_000_000_000, reservedBytes: 0, evictable: true, roots: [] },
        },
      },
    },
  };
  const report = buildStorageAdmissionReport({
    policy, deviceId: 'device-a',
    snapshot: { totalBytes: Number.MAX_SAFE_INTEGER, freeBytes: Number.MAX_SAFE_INTEGER },
    inventory: { categories: { caches: { bytes: 1, measured: true } } },
    inventorySource: 'supplied', now: T, volumePath: '/tmp/w861-volume',
    category: 'caches', bytes: Number.MAX_SAFE_INTEGER,
  });
  const admission = report.admission;
  assert.equal(admission.projectedCategoryBytes, null, 'MAX_SAFE + 1 is not a safe integer');
  assert.ok(admission.reasons.includes(STORAGE_ADMISSION_UNSAFE_PROJECTION_REASON));
  assert.equal(admission.reasons.includes('category-cap'), false);
  assert.equal(admission.allowed, true, 'adding the unsafe-projection reason must not flip allowed to false');
  assert.equal(admission.blocked, false);
  for (const [name, value] of Object.entries(admission.headroom)) {
    assert.ok(value === null || Number.isSafeInteger(value), `headroom.${name} safe or null (got ${value})`);
  }
});

test('W861 F7: MAX_SAFE+1 is rejected by the parser, the report builder and the HTTP handler; MAX_SAFE remains accepted', async () => {
  const tooLarge = '9007199254740992';
  const parsedTooLarge = parseStorageAdmissionQuery(new URLSearchParams(`category=caches&bytes=${tooLarge}`));
  assert.deepEqual(parsedTooLarge, { ok: false, code: STORAGE_ADMISSION_ERROR_CODES.invalidBytes });

  const parsedMax = parseStorageAdmissionQuery(
    new URLSearchParams(`category=caches&bytes=${Number.MAX_SAFE_INTEGER}`),
  );
  assert.equal(parsedMax.ok, true);
  assert.equal(parsedMax.bytes, Number.MAX_SAFE_INTEGER);

  assert.throws(() => buildStorageAdmissionReport({
    policy: previewPolicy(), deviceId: 'device-a',
    snapshot: { totalBytes: 1_000_000_000_000, freeBytes: 500_000_000_000 },
    inventory: { categories: { caches: { bytes: 300, measured: true } } },
    inventorySource: 'supplied', now: T, volumePath: '/tmp/w861-volume',
    category: 'caches', bytes: Number.MAX_SAFE_INTEGER + 1,
  }), StoragePolicyError);

  const handler = createStorageAdmissionHandler({
    readPolicy: () => previewPolicy(),
    readSnapshot: () => ({ totalBytes: 1_000_000_000_000, freeBytes: 500_000_000_000 }),
    volumePath: '/tmp/w861-volume',
    isOwner: () => true,
    authGateEnabled: false,
    inventory: { categories: { caches: { bytes: 300, measured: true } } },
    scan: false,
    now: () => T,
  });
  const call = (bytes) => handler({
    method: 'GET',
    url: `http://localhost${STORAGE_ADMISSION_PATH}?category=caches&bytes=${bytes}`,
    authContext: null,
  });

  const rejected = await call(tooLarge);
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.code, STORAGE_ADMISSION_ERROR_CODES.invalidBytes);

  const accepted = await call(Number.MAX_SAFE_INTEGER);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.admission.requestedBytes, Number.MAX_SAFE_INTEGER);
  assert.equal(accepted.body.admission.projectedDeviceUsedBytes, null);
  assert.ok(accepted.body.admission.reasons.includes(STORAGE_ADMISSION_UNSAFE_PROJECTION_REASON));
});
