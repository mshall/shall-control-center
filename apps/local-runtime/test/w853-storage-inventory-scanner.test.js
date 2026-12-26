// W853 — bounded, read-only storage inventory scanner.
//
// Synthetic temp trees only: no external network, credentials, spend, remote
// calls, deletion of user data or cleanup. Tests clean up only the mkdtemp
// fixture directories they create under os.tmpdir().

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  STORAGE_INVENTORY_CACHE_TTL_MS,
  STORAGE_INVENTORY_LIMITS,
  STORAGE_INVENTORY_LIMIT_REASONS,
  STORAGE_INVENTORY_SCANNER_NAME,
  STORAGE_INVENTORY_SCANNER_VERSION,
  STORAGE_INVENTORY_SCHEMA,
  normalizeStorageInventoryLimits,
  scanStorageInventory,
  storageInventoryCacheKey,
} from '../src/storageInventoryScanner.js';
import {
  StoragePolicyError,
  computeQuotas,
  expandPolicyPaths,
  normalizePolicy,
} from '../../../packages/shall-product/src/storageBudget.js';

const GIB = 1024 ** 3;
const T = Date.parse('2026-12-26T12:00:00.000Z');
const iso = (ms = T) => new Date(ms).toISOString();

function withTempDir(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'shall-w853-scanner-'));
  try {
    return fn(base);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

function category(roots, extra = {}) {
  return {
    label: 'synthetic category',
    capBytes: 10 * GIB,
    reservedBytes: 0,
    evictable: true,
    roots,
    ...extra,
  };
}

function makePolicy(categories, { deviceId = 'device-a', extraDevices = {} } = {}) {
  return {
    schema: 'shall.storagePolicy.v1',
    version: 1,
    defaultDevice: deviceId,
    notes: 'W853 synthetic policy; never a user policy',
    devices: {
      [deviceId]: {
        label: 'W853 synthetic device',
        role: 'local',
        budgetBytes: 100 * GIB,
        minFreeBytes: 20 * GIB,
        pressure: { warnFreeBytes: 45 * GIB, criticalFreeBytes: 30 * GIB, emergencyFreeBytes: 15 * GIB },
        admissionBlockAtOrAbove: 'warn',
        categories,
      },
      ...extraDevices,
    },
  };
}

function writeSized(file, size) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.alloc(size, 7));
}

function spyFs() {
  const calls = { lstat: [], readdir: [] };
  const impl = {
    lstatSync(target, ...rest) {
      calls.lstat.push(target);
      return fs.lstatSync(target, ...rest);
    },
    readdirSync(target, ...rest) {
      calls.readdir.push(target);
      return fs.readdirSync(target, ...rest);
    },
  };
  return { fs: impl, calls };
}

function treeFootprint(root) {
  const out = [];
  const visit = (dir, rel) => {
    const names = fs.readdirSync(dir).sort();
    for (const name of names) {
      const full = path.join(dir, name);
      const relName = rel ? `${rel}/${name}` : name;
      const stat = fs.lstatSync(full);
      out.push({
        rel: relName,
        kind: stat.isSymbolicLink() ? 'symlink' : stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other',
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        ctimeMs: stat.ctimeMs,
        mode: stat.mode,
        content: stat.isFile() ? fs.readFileSync(full, 'utf8').length : null,
      });
      if (stat.isDirectory() && !stat.isSymbolicLink()) visit(full, relName);
    }
  };
  visit(root, '');
  return out;
}

// ---------------------------------------------------------------------------
// Core scan: nested sizes, symlinks, missing/empty/protected, no path leakage.
// ---------------------------------------------------------------------------

test('W853 scanner: nested regular-file bytes, empty vs missing roots, protected/no-root never visited, symlinks never followed', () => {
  withTempDir((base) => {
    const cacheRoot = path.join(base, 'cache');
    const emptyRoot = path.join(base, 'empty');
    const protectedRoot = path.join(base, 'kiorly-synthetic');
    const outside = path.join(base, 'outside');
    const missingRoot = path.join(base, 'missing-root');
    const symlinkRoot = path.join(base, 'symlink-root');

    writeSized(path.join(cacheRoot, 'top.bin'), 10);
    writeSized(path.join(cacheRoot, 'nested', 'mid.bin'), 20);
    writeSized(path.join(cacheRoot, 'nested', 'empty.bin'), 0);
    writeSized(path.join(cacheRoot, 'nested', 'deeper', 'deep.bin'), 30);
    writeSized(path.join(outside, 'big.bin'), 1000);
    writeSized(path.join(protectedRoot, 'never-touch.bin'), 5000);
    fs.mkdirSync(emptyRoot, { recursive: true });
    fs.symlinkSync(outside, path.join(cacheRoot, 'link-out'));
    fs.symlinkSync(path.join(outside, 'big.bin'), path.join(cacheRoot, 'nested', 'link-file'));
    fs.symlinkSync(cacheRoot, symlinkRoot);

    const policy = makePolicy({
      caches: category([cacheRoot]),
      empty: category([emptyRoot]),
      missing: category([missingRoot]),
      kiorly: category([protectedRoot], { protected: true, evictable: false }),
      worktrees: category([]),
      'symlink-root': category([symlinkRoot]),
    });
    const { fs: fsSpy, calls } = spyFs();
    const inventory = scanStorageInventory({
      policy,
      now: T,
      home: base,
      tmpdir: base,
      fs: fsSpy,
      limits: { maxDurationMs: 60_000 },
    });

    assert.equal(inventory.schema, STORAGE_INVENTORY_SCHEMA);
    assert.equal(inventory.generatedAt, iso(T));
    assert.equal(inventory.deviceId, 'device-a');
    assert.equal(inventory.readOnly, true);
    assert.equal(inventory.truncated, false);
    assert.equal(inventory.scanner.name, STORAGE_INVENTORY_SCANNER_NAME);
    assert.equal(inventory.scanner.version, STORAGE_INVENTORY_SCANNER_VERSION);
    assert.equal(inventory.scanner.readOnly, true);
    assert.equal(inventory.scanner.followsSymlinks, false);
    assert.equal(inventory.scanner.readsFileContent, false);
    assert.deepEqual(Object.keys(inventory.categories), [
      'caches', 'empty', 'missing', 'kiorly', 'worktrees', 'symlink-root',
    ]);

    const caches = inventory.categories.caches;
    assert.equal(caches.measured, true);
    assert.equal(caches.bytes, 60, 'nested regular files only; symlink target bytes are not counted');
    assert.equal(caches.files, 4);
    assert.equal(caches.directories, 2);
    assert.equal(caches.entries, 8);
    assert.equal(caches.symlinksSkipped, 2);
    assert.equal(caches.reasons.length, 0);
    assert.equal(caches.rootsTotal, 1);
    assert.equal(caches.rootsVisited, 1);

    const empty = inventory.categories.empty;
    assert.equal(empty.measured, true, 'an existing empty directory is a complete measured zero');
    assert.equal(empty.bytes, 0);
    assert.equal(empty.entries, 0);
    assert.deepEqual(empty.reasons, []);

    const missing = inventory.categories.missing;
    assert.equal(missing.measured, false, 'a missing root is unmeasured, never a measured zero');
    assert.equal(missing.bytes, 0);
    assert.deepEqual(missing.reasons, ['root-missing']);
    assert.equal(missing.truncated, false);
    assert.equal(missing.rootsVisited, 0);

    const protectedCat = inventory.categories.kiorly;
    assert.equal(protectedCat.measured, false);
    assert.deepEqual(protectedCat.reasons, ['protected-category']);
    assert.equal(protectedCat.bytes, 0);
    assert.equal(protectedCat.entries, 0);
    assert.equal(protectedCat.rootsVisited, 0);

    const noRoots = inventory.categories.worktrees;
    assert.equal(noRoots.measured, false);
    assert.deepEqual(noRoots.reasons, ['no-roots']);
    assert.equal(noRoots.rootsTotal, 0);

    const symlinkRootCat = inventory.categories['symlink-root'];
    assert.equal(symlinkRootCat.measured, false);
    assert.deepEqual(symlinkRootCat.reasons, ['root-symlink-skipped']);
    assert.equal(symlinkRootCat.bytes, 0);
    assert.equal(symlinkRootCat.entries, 0);
    assert.equal(symlinkRootCat.symlinksSkipped, 1);
    assert.equal(symlinkRootCat.rootsVisited, 0);

    // No lstat/readdir call may touch the protected directory or any symlink
    // target outside the configured roots.
    const forbiddenPrefixes = [protectedRoot + path.sep, outside + path.sep];
    for (const target of [...calls.lstat, ...calls.readdir]) {
      assert.equal(target === protectedRoot || target.startsWith(protectedRoot + path.sep), false, `protected visited: ${target}`);
      assert.equal(target === outside || target.startsWith(outside + path.sep), false, `symlink target visited: ${target}`);
      for (const prefix of forbiddenPrefixes) assert.equal(target.startsWith(prefix), false, `forbidden path: ${target}`);
    }
    assert.equal(calls.readdir.includes(symlinkRoot), false, 'symlink root is never read');
    assert.equal(calls.readdir.includes(protectedRoot), false, 'protected root is never read');
    assert.equal(calls.readdir.includes(outside), false, 'symlink target is never read');
    assert.equal(calls.lstat.includes(path.join(cacheRoot, 'link-out')), false, 'symlink dirent is skipped without an lstat');
    assert.equal(calls.lstat.includes(path.join(cacheRoot, 'nested', 'link-file')), false);

    assert.equal(inventory.totals.categories, 6);
    assert.equal(inventory.totals.measuredCategories, 2);
    assert.equal(inventory.totals.unmeasuredCategories, 4);
    assert.equal(inventory.totals.bytes, 60);
    assert.equal(inventory.totals.entries, 8);
    assert.equal(inventory.totals.files, 4);
    assert.equal(inventory.totals.directories, 2);
    assert.equal(inventory.totals.symlinksSkipped, 3);
    assert.equal(inventory.totals.errors, 0);
    assert.deepEqual(inventory.totals.truncatedCategories, []);
    assert.equal(inventory.scanner.entries, 8);
    assert.equal(inventory.scanner.files, 4);
    assert.equal(inventory.scanner.bytes, 60);
    assert.equal(inventory.scanner.truncated, false);
    assert.equal(inventory.scanner.limits.maxDurationMs, 60_000);

    // The inventory contains no roots/paths (only counts/reasons).
    const serialized = JSON.stringify(inventory);
    assert.equal(serialized.includes(base), false, 'scanner output must not expose absolute paths');
    assert.equal(serialized.includes('kiorly-synthetic'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(caches, 'roots'), false);

    // The existing quota core consumes the inventory directly.
    const normalized = normalizePolicy(expandPolicyPaths(policy, { home: base, tmpdir: base }));
    const quotas = computeQuotas(normalized.devices['device-a'], inventory);
    const byId = Object.fromEntries(quotas.categories.map((entry) => [entry.id, entry]));
    assert.equal(byId.caches.measured, true);
    assert.equal(byId.caches.usedBytes, 60);
    assert.equal(byId.empty.measured, true);
    assert.equal(byId.empty.usedBytes, 0);
    assert.equal(byId.missing.measured, false);
    assert.equal(byId.missing.usedBytes, null);
    assert.equal(byId.kiorly.measured, false);
    assert.equal(byId.kiorly.usedBytes, null);
    assert.equal(byId.worktrees.measured, false);
    assert.equal(quotas.totals.measuredCategories, 2);
    assert.equal(quotas.totals.usedBytes, 60);
  });
});

// ---------------------------------------------------------------------------
// Policy expansion only; no request/argument-supplied roots.
// ---------------------------------------------------------------------------

test('W853 scanner: roots come only from expanded policy paths ($HOME, ~, $TMPDIR); an extra roots argument is ignored', () => {
  withTempDir((base) => {
    const home = path.join(base, 'home');
    const tmp = path.join(base, 'tmp');
    writeSized(path.join(home, '.ollama', 'models', 'blob.bin'), 73);
    writeSized(path.join(tmp, 'staging', 'temp.bin'), 11);
    writeSized(path.join(base, 'forbidden-argument-root', 'other.bin'), 900);
    const policy = makePolicy({
      models: category(['$HOME/.ollama/models']),
      staging: category(['$TMPDIR/staging']),
      homeShort: category(['~/.ollama/models']),
    });
    const inventory = scanStorageInventory({
      policy,
      now: T,
      home,
      tmpdir: tmp,
      roots: [path.join(base, 'forbidden-argument-root')],
      limits: { maxDurationMs: 60_000 },
    });
    assert.equal(inventory.categories.models.bytes, 73);
    assert.equal(inventory.categories.staging.bytes, 11);
    assert.equal(inventory.categories.homeShort.bytes, 73);
    assert.equal(inventory.totals.bytes, 157);
    assert.equal(inventory.totals.measuredCategories, 3);
    assert.equal(JSON.stringify(inventory).includes(base), false);
  });
});

// ---------------------------------------------------------------------------
// Limits: entries, depth, time, categories, roots.
// ---------------------------------------------------------------------------

test('W853 scanner: per-category entry cap makes only that category unmeasured/truncated; other categories still measure', () => {
  withTempDir((base) => {
    const first = path.join(base, 'first');
    const second = path.join(base, 'second');
    for (const [index, name] of ['a.bin', 'b.bin', 'c.bin'].entries()) writeSized(path.join(first, name), 10 + index);
    writeSized(path.join(second, 'only.bin'), 77);
    const inventory = scanStorageInventory({
      policy: makePolicy({ first: category([first]), second: category([second]) }),
      now: T,
      limits: { maxEntriesPerCategory: 2, maxDurationMs: 60_000 },
    });
    assert.equal(inventory.categories.first.measured, false);
    assert.equal(inventory.categories.first.truncated, true);
    assert.deepEqual(inventory.categories.first.reasons, [STORAGE_INVENTORY_LIMIT_REASONS.maxEntriesPerCategory]);
    assert.equal(inventory.categories.first.entries, 2);
    assert.equal(inventory.categories.second.measured, true);
    assert.equal(inventory.categories.second.bytes, 77);
    assert.deepEqual(inventory.categories.second.reasons, []);
    assert.equal(inventory.totals.entries, 3);
    assert.deepEqual(inventory.totals.truncatedCategories, ['first']);
    assert.equal(inventory.scanner.truncated, true);
  });
});

test('W853 scanner: total entry cap leaves the overflowing category unmeasured and marks later scannable categories truncated', () => {
  withTempDir((base) => {
    const first = path.join(base, 'first');
    const second = path.join(base, 'second');
    const third = path.join(base, 'third');
    writeSized(path.join(first, 'one.bin'), 10);
    writeSized(path.join(first, 'two.bin'), 20);
    writeSized(path.join(second, 'overflow.bin'), 40);
    writeSized(path.join(third, 'also-unmeasured.bin'), 50);
    const inventory = scanStorageInventory({
      policy: makePolicy({
        first: category([first]),
        protectedOne: category([base], { protected: true }),
        second: category([second]),
        third: category([third]),
      }),
      now: T,
      limits: { maxEntriesTotal: 2, maxDurationMs: 60_000 },
    });
    assert.equal(inventory.categories.first.measured, true, 'exactly reaching the total cap without further entries is complete');
    assert.equal(inventory.categories.first.bytes, 30);
    assert.equal(inventory.categories.second.measured, false);
    assert.equal(inventory.categories.second.truncated, true);
    assert.deepEqual(inventory.categories.second.reasons, [STORAGE_INVENTORY_LIMIT_REASONS.maxEntriesTotal]);
    assert.equal(inventory.categories.second.entries, 0);
    assert.deepEqual(inventory.categories.third.reasons, [STORAGE_INVENTORY_LIMIT_REASONS.maxEntriesTotal]);
    // Protected categories stay protected, not 'limit' truncated.
    assert.deepEqual(inventory.categories.protectedOne.reasons, ['protected-category']);
    assert.equal(inventory.categories.protectedOne.truncated, false);
    assert.equal(inventory.totals.entries, 2);
    assert.deepEqual(inventory.totals.truncatedCategories, ['second', 'third']);
    assert.equal(inventory.scanner.truncated, true);
    assert.equal(inventory.truncated, true);
  });
});

test('W853 scanner: depth cap reports limit:max-depth and does not descend past maxDepth; a deeper cap measures completely', () => {
  withTempDir((base) => {
    const root = path.join(base, 'root');
    writeSized(path.join(root, 'top.bin'), 5);
    writeSized(path.join(root, 'a', 'b', 'bottom.bin'), 9);
    const policy = makePolicy({ deep: category([root]) });
    const tooShallow = scanStorageInventory({
      policy, now: T, limits: { maxDepth: 1, maxDurationMs: 60_000 },
    });
    assert.equal(tooShallow.categories.deep.measured, false);
    assert.equal(tooShallow.categories.deep.truncated, true);
    assert.ok(tooShallow.categories.deep.reasons.includes(STORAGE_INVENTORY_LIMIT_REASONS.maxDepth));
    assert.equal(tooShallow.categories.deep.bytes, 5, 'bottom.bin below maxDepth is not counted');
    assert.equal(tooShallow.categories.deep.files, 1);
    assert.deepEqual(tooShallow.totals.truncatedCategories, ['deep']);

    const deepEnough = scanStorageInventory({
      policy, now: T, limits: { maxDepth: 2, maxDurationMs: 60_000 },
    });
    assert.equal(deepEnough.categories.deep.measured, true);
    assert.equal(deepEnough.categories.deep.bytes, 14);
    assert.equal(deepEnough.categories.deep.files, 2);
    assert.equal(deepEnough.truncated, false);
  });
});

test('W853 scanner: time budget is enforced via the clock (maxDurationMs 0 short-circuits; advancing clock stops mid-directory)', () => {
  withTempDir((base) => {
    const root = path.join(base, 'root');
    writeSized(path.join(root, 'one.bin'), 10);
    writeSized(path.join(root, 'two.bin'), 20);
    const policy = makePolicy({
      timed: category([root]),
      kiorly: category([root], { protected: true }),
      missing: category([]),
    });

    const zeroBudget = scanStorageInventory({
      policy, now: T, limits: { maxDurationMs: 0 },
    });
    assert.equal(zeroBudget.categories.timed.measured, false);
    assert.equal(zeroBudget.categories.timed.truncated, true);
    assert.deepEqual(zeroBudget.categories.timed.reasons, [STORAGE_INVENTORY_LIMIT_REASONS.maxDurationMs]);
    assert.equal(zeroBudget.categories.timed.entries, 0);
    assert.deepEqual(zeroBudget.categories.kiorly.reasons, ['protected-category']);
    assert.deepEqual(zeroBudget.categories.missing.reasons, ['no-roots']);
    assert.deepEqual(zeroBudget.totals.truncatedCategories, ['timed']);
    assert.equal(zeroBudget.scanner.truncated, true);
    assert.equal(zeroBudget.scanner.durationMs, 0);

    let budgetNow = T;
    const advancingFs = {
      lstatSync: (...args) => fs.lstatSync(...args),
      readdirSync: (...args) => {
        budgetNow += 100;
        return fs.readdirSync(...args);
      },
    };
    const advancing = scanStorageInventory({
      policy: makePolicy({ timed: category([root]) }),
      now: T,
      clock: () => budgetNow,
      fs: advancingFs,
      limits: { maxDurationMs: 50 },
    });
    assert.equal(advancing.categories.timed.measured, false);
    assert.equal(advancing.categories.timed.truncated, true);
    assert.deepEqual(advancing.categories.timed.reasons, [STORAGE_INVENTORY_LIMIT_REASONS.maxDurationMs]);
    assert.equal(advancing.categories.timed.entries, 0, 'clock is checked before the first entry is processed');
    assert.equal(advancing.scanner.durationMs, 100);
    assert.equal(advancing.categories.timed.bytes, 0);

    // Fair slices: a first category that exhausts its slice is unmeasured, but
    // a later category still gets the remaining wall-clock budget and can
    // complete instead of being starved by the huge early root.
    const firstRoot = path.join(base, 'fair-first');
    const secondRoot = path.join(base, 'fair-second');
    writeSized(path.join(firstRoot, 'one.bin'), 10);
    writeSized(path.join(secondRoot, 'two.bin'), 20);
    let fairNow = T;
    const fairFs = {
      lstatSync: (...args) => fs.lstatSync(...args),
      readdirSync: (...args) => {
        fairNow += args[0] === firstRoot ? 60 : 10;
        return fs.readdirSync(...args);
      },
    };
    const fair = scanStorageInventory({
      policy: makePolicy({ first: category([firstRoot]), second: category([secondRoot]) }),
      now: T,
      clock: () => fairNow,
      fs: fairFs,
      limits: { maxDurationMs: 100 },
    });
    assert.equal(fair.categories.first.measured, false);
    assert.deepEqual(fair.categories.first.reasons, [STORAGE_INVENTORY_LIMIT_REASONS.maxDurationMs]);
    assert.equal(fair.categories.second.measured, true);
    assert.equal(fair.categories.second.bytes, 20);
    assert.deepEqual(fair.totals.truncatedCategories, ['first']);
    assert.equal(fair.scanner.durationMs, 70);
    assert.equal(fair.scanner.truncated, true);
  });
});

test('W853 scanner: maxCategories and maxRootsPerCategory bounds fail closed without visiting those roots', () => {
  withTempDir((base) => {
    const first = path.join(base, 'first');
    const second = path.join(base, 'second');
    const extraRoot = path.join(base, 'extra-root');
    writeSized(path.join(first, 'a.bin'), 3);
    writeSized(path.join(second, 'b.bin'), 4);
    writeSized(path.join(extraRoot, 'c.bin'), 5);
    const { fs: spy, calls } = spyFs();

    const capped = scanStorageInventory({
      policy: makePolicy({ first: category([first]), second: category([second]) }),
      now: T,
      fs: spy,
      limits: { maxCategories: 1, maxDurationMs: 60_000 },
    });
    assert.equal(capped.categories.first.measured, true);
    assert.equal(capped.categories.second.measured, false);
    assert.equal(capped.categories.second.truncated, true);
    assert.deepEqual(capped.categories.second.reasons, [STORAGE_INVENTORY_LIMIT_REASONS.maxCategories]);
    assert.equal(capped.scanner.categoriesProcessed, 1);
    assert.equal(calls.readdir.includes(second), false);

    const { fs: spyRoots, calls: rootCalls } = spyFs();
    const manyRoots = scanStorageInventory({
      policy: makePolicy({ multi: category([first, extraRoot]) }),
      now: T,
      fs: spyRoots,
      limits: { maxRootsPerCategory: 1, maxDurationMs: 60_000 },
    });
    assert.equal(manyRoots.categories.multi.measured, false);
    assert.equal(manyRoots.categories.multi.truncated, true);
    assert.deepEqual(manyRoots.categories.multi.reasons, [STORAGE_INVENTORY_LIMIT_REASONS.maxRootsPerCategory]);
    assert.equal(manyRoots.categories.multi.entries, 0);
    assert.equal(manyRoots.categories.multi.rootsVisited, 0);
    assert.equal(rootCalls.readdir.length, 0);
    assert.equal(rootCalls.lstat.length, 0);
  });
});

// ---------------------------------------------------------------------------
// Errors: unreadable directories and failing lstat are honest unmeasured.
// ---------------------------------------------------------------------------

test('W853 scanner: readdir/lstat errors mark the category unmeasured with error codes and no raw paths', () => {
  withTempDir((base) => {
    const root = path.join(base, 'root');
    writeSized(path.join(root, 'good.bin'), 6);
    writeSized(path.join(root, 'bad-dir', 'hidden.bin'), 100);
    writeSized(path.join(root, 'bad-file.bin'), 8);
    const badDir = path.join(root, 'bad-dir');
    const badFile = path.join(root, 'bad-file.bin');
    const failingFs = {
      lstatSync(target, ...rest) {
        if (target === badFile) {
          const error = new Error('synthetic lstat denial');
          error.code = 'EACCES';
          throw error;
        }
        return fs.lstatSync(target, ...rest);
      },
      readdirSync(target, ...rest) {
        if (target === badDir) {
          const error = new Error('synthetic readdir denial');
          error.code = 'EACCES';
          throw error;
        }
        return fs.readdirSync(target, ...rest);
      },
    };
    const inventory = scanStorageInventory({
      policy: makePolicy({ broken: category([root]) }),
      now: T,
      fs: failingFs,
      limits: { maxDurationMs: 60_000 },
    });
    const broken = inventory.categories.broken;
    assert.equal(broken.measured, false);
    assert.equal(broken.truncated, false);
    assert.equal(broken.errors, 2);
    assert.deepEqual(broken.errorCodes, ['EACCES']);
    assert.ok(broken.reasons.includes('error:readdir'));
    assert.ok(broken.reasons.includes('error:lstat'));
    assert.equal(broken.bytes, 6, 'only the readable regular file is counted');
    assert.equal(inventory.totals.errors, 2);
    assert.equal(inventory.scanner.errors, 2);
    const text = JSON.stringify(inventory);
    assert.equal(text.includes(base), false);
    assert.equal(text.includes('synthetic lstat denial'), false);
  });
});

test('W853 scanner: root lstat errors other than ENOENT are errors; non-absolute roots are rejected without I/O', () => {
  withTempDir((base) => {
    const root = path.join(base, 'root');
    writeSized(path.join(root, 'a.bin'), 1);
    const ioFs = {
      lstatSync(target, ...rest) {
        if (target === root) {
          const error = new Error('synthetic root denial');
          error.code = 'EIO';
          throw error;
        }
        return fs.lstatSync(target, ...rest);
      },
      readdirSync: (...args) => fs.readdirSync(...args),
    };
    const inventory = scanStorageInventory({
      policy: makePolicy({
        errored: category([root]),
        relative: category(['relative/path']),
      }),
      now: T,
      fs: ioFs,
      limits: { maxDurationMs: 60_000 },
    });
    assert.equal(inventory.categories.errored.measured, false);
    assert.equal(inventory.categories.errored.errors, 1);
    assert.deepEqual(inventory.categories.errored.errorCodes, ['EIO']);
    assert.deepEqual(inventory.categories.errored.reasons, ['error:root-lstat']);
    assert.equal(inventory.categories.relative.measured, false);
    assert.deepEqual(inventory.categories.relative.reasons, ['root-not-absolute']);
    assert.equal(inventory.categories.relative.entries, 0);
  });
});

// ---------------------------------------------------------------------------
// Read-only proof: only lstat/readdir are available and nothing changes.
// ---------------------------------------------------------------------------

test('W853 scanner: uses only lstat/readdir; tree contents, sizes, mtimes, modes and symlink are unchanged', () => {
  withTempDir((base) => {
    const root = path.join(base, 'root');
    writeSized(path.join(root, 'file.bin'), 42);
    writeSized(path.join(root, 'dir', 'nested.bin'), 84);
    fs.symlinkSync(path.join(root, 'file.bin'), path.join(root, 'link'));
    const before = treeFootprint(root);
    const onlyReadFs = {
      lstatSync: (target, ...rest) => fs.lstatSync(target, ...rest),
      readdirSync: (target, ...rest) => fs.readdirSync(target, ...rest),
    };
    const inventory = scanStorageInventory({
      policy: makePolicy({ caches: category([root]) }),
      now: T,
      fs: onlyReadFs,
      limits: { maxDurationMs: 60_000 },
    });
    assert.equal(inventory.categories.caches.measured, true);
    assert.equal(inventory.categories.caches.bytes, 126);
    assert.deepEqual(treeFootprint(root), before, 'lstat metadata and file contents are unchanged');
    const namesAfter = fs.readdirSync(root).sort();
    assert.deepEqual(namesAfter, ['dir', 'file.bin', 'link']);
  });
});

// ---------------------------------------------------------------------------
// Validation + cache scope helpers.
// ---------------------------------------------------------------------------

test('W853 scanner: limit normalization is strict; missing fs/unknown device throw; cache key is stable and scoped by policy/device/dataDir/limits', () => {
  assert.deepEqual(normalizeStorageInventoryLimits(), { ...STORAGE_INVENTORY_LIMITS });
  assert.equal(normalizeStorageInventoryLimits({ maxDepth: 0 }).maxDepth, 0);
  assert.throws(() => normalizeStorageInventoryLimits({ unknown: 1 }), /unknown storage inventory limit/);
  assert.throws(() => normalizeStorageInventoryLimits({ maxDepth: -1 }), /non-negative/);
  assert.throws(() => normalizeStorageInventoryLimits({ maxDepth: 1.5 }), /non-negative/);
  assert.throws(() => normalizeStorageInventoryLimits('nope'), /must be an object/);
  assert.equal(STORAGE_INVENTORY_CACHE_TTL_MS, 15_000);

  const policy = makePolicy(
    { caches: category(['/synthetic/caches']) },
    {
      extraDevices: {
        'device-b': {
          label: 'other', role: 'local', budgetBytes: 50 * GIB, minFreeBytes: 1 * GIB,
          pressure: { warnFreeBytes: 10 * GIB }, categories: { caches: category(['/synthetic/b']) },
        },
      },
    },
  );
  const base = {
    policy, deviceId: 'device-a', dataDir: '/synthetic/data', home: '/synthetic/home', tmpdir: '/synthetic/tmp',
    limits: { maxDurationMs: 50 },
  };
  const key = storageInventoryCacheKey(base);
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(storageInventoryCacheKey({ ...base }), key);
  assert.notEqual(storageInventoryCacheKey({ ...base, dataDir: '/synthetic/other-data' }), key);
  assert.notEqual(storageInventoryCacheKey({ ...base, deviceId: 'device-b' }), key);
  assert.notEqual(storageInventoryCacheKey({ ...base, home: '/synthetic/other-home' }), key);
  assert.notEqual(storageInventoryCacheKey({ ...base, limits: { maxDurationMs: 51 } }), key);
  const changedPolicy = makePolicy({ caches: category(['/synthetic/other-caches']) });
  assert.notEqual(storageInventoryCacheKey({ ...base, policy: changedPolicy }), key);

  assert.throws(
    () => scanStorageInventory({ policy, fs: { lstatSync: fs.lstatSync }, now: T }),
    /requires lstatSync and readdirSync/,
  );
  assert.throws(
    () => scanStorageInventory({ policy, deviceId: 'no-such-device', now: T }),
    (error) => error instanceof StoragePolicyError,
  );
});
