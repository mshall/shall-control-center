// W845 — owner-only, read-only storage admission API.
//
// Synthetic only: temp directories, an in-memory/temp SQLite runtime and the
// loopback test IdP. No external network, credentials, spend, deletion or
// cleanup is involved. The real route reads the default policy file and a
// read-only fs.statfs snapshot of a temp "runtime data volume".

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  STORAGE_ADMISSION_DEFAULT_POLICY_PATH,
  STORAGE_ADMISSION_ERROR_CODES,
  STORAGE_ADMISSION_LIMITATIONS,
  STORAGE_ADMISSION_MAX_PREVIEW_BYTES,
  STORAGE_ADMISSION_METHOD,
  STORAGE_ADMISSION_NOTES,
  STORAGE_ADMISSION_PATH,
  STORAGE_ADMISSION_SCHEMA,
  STORAGE_ADMISSION_VERSION,
  buildStorageAdmissionReport,
  createStorageAdmissionHandler,
  parseStorageAdmissionQuery,
  readStorageAdmissionSnapshot,
} from '../src/storageAdmissionApi.js';

const GIB = 1024 ** 3;
const T = Date.parse('2026-12-26T06:00:00.000Z');
const iso = (ms = T) => new Date(ms).toISOString();
const DEFAULT_TOTAL_BYTES = 994610155520;

const ROOT_SENTINEL = '/managed-private-ROOT-SENTINEL';
const NOTE_SENTINEL = 'PRIVATE_POLICY_NOTE_SENTINEL';
const INVENTORY_SOURCE_SENTINEL = '/PRIVATE_INVENTORY_SOURCE_SENTINEL';

function makeRawPolicy(deviceOverrides = {}) {
  return {
    schema: 'shall.storagePolicy.v1',
    version: 1,
    defaultDevice: 'device-a',
    notes: NOTE_SENTINEL,
    devices: {
      'device-a': {
        label: 'Synthetic device A',
        role: 'local',
        budgetBytes: 100 * GIB,
        minFreeBytes: 20 * GIB,
        pressure: { warnFreeBytes: 45 * GIB, criticalFreeBytes: 30 * GIB, emergencyFreeBytes: 15 * GIB },
        admissionBlockAtOrAbove: 'warn',
        note: NOTE_SENTINEL,
        categories: {
          caches: {
            label: 'Synthetic caches', capBytes: 10 * GIB, reservedBytes: 2 * GIB,
            evictable: true, roots: [`${ROOT_SENTINEL}/caches`], note: NOTE_SENTINEL,
          },
          'local-ai-models': {
            label: 'Synthetic local models', capBytes: 20 * GIB, reservedBytes: 5 * GIB,
            evictable: true, admissionBlockAtOrAbove: 'critical',
            roots: [`${ROOT_SENTINEL}/models`],
          },
          ci: {
            label: 'Synthetic CI', capBytes: 5 * GIB, reservedBytes: 1 * GIB,
            evictable: true, roots: [`${ROOT_SENTINEL}/ci`],
          },
          worktrees: {
            label: 'Synthetic worktrees', capBytes: 50 * GIB, reservedBytes: 0,
            evictable: true, roots: [`${ROOT_SENTINEL}/worktrees`],
          },
          kiorly: {
            label: 'Synthetic protected category', capBytes: 30 * GIB, reservedBytes: 15 * GIB,
            protected: true, roots: [`${ROOT_SENTINEL}/kiorly`],
          },
        },
        ...deviceOverrides,
      },
    },
  };
}

function baseInventory() {
  return {
    capturedAt: '2026-12-26T05:00:00.000Z',
    categories: {
      caches: { bytes: 3 * GIB, measured: true, source: INVENTORY_SOURCE_SENTINEL },
      'local-ai-models': { bytes: 4 * GIB, measured: true, source: INVENTORY_SOURCE_SENTINEL },
      ci: { bytes: 1 * GIB, measured: true, source: INVENTORY_SOURCE_SENTINEL },
      kiorly: { bytes: 16 * GIB, measured: true, source: INVENTORY_SOURCE_SENTINEL },
    },
  };
}

function reportFor({
  freeGiB = 60,
  totalGiB = 100,
  inventory = null,
  category = null,
  bytes = null,
  policy = makeRawPolicy(),
  now = T,
  volumePath = '/synthetic/runtime-data',
} = {}) {
  return buildStorageAdmissionReport({
    policy,
    snapshot: { totalBytes: totalGiB * GIB, freeBytes: freeGiB * GIB },
    inventory,
    now,
    volumePath,
    category,
    bytes,
  });
}

function admissionFor(overrides = {}) {
  const report = reportFor({
    inventory: baseInventory(),
    category: 'caches',
    bytes: GIB,
    ...overrides,
  });
  return report.admission;
}

const OWNER_AUTH = Object.freeze({
  kind: 'session',
  principal: Object.freeze({ userId: 'u-w845-owner', accountId: 'acct-w845-owner', status: 'active' }),
  session: Object.freeze({ id: 's-w845-owner', accountId: 'acct-w845-owner' }),
});
const OTHER_AUTH = Object.freeze({
  kind: 'session',
  principal: Object.freeze({ userId: 'u-w845-other', accountId: 'acct-w845-other', status: 'active' }),
  session: Object.freeze({ id: 's-w845-other', accountId: 'acct-w845-other' }),
});
const OWNER_HANDLER = (ctx) => ctx?.principal?.accountId === 'acct-w845-owner';

function handlerFor(overrides = {}) {
  const state = { policyCalls: 0, snapshotCalls: 0, inventoryCalls: 0 };
  const handler = createStorageAdmissionHandler({
    readPolicy: () => { state.policyCalls += 1; return makeRawPolicy(); },
    readSnapshot: () => {
      state.snapshotCalls += 1;
      return { totalBytes: 100 * GIB, freeBytes: 60 * GIB };
    },
    volumePath: '/synthetic/runtime-data',
    isOwner: OWNER_HANDLER,
    authGateEnabled: () => true,
    deviceId: null,
    inventory: () => { state.inventoryCalls += 1; return baseInventory(); },
    now: () => T,
    ...overrides,
  });
  return { handler, state };
}

function hcall(handler, { method = 'GET', auth = OWNER_AUTH, query = '' } = {}) {
  return handler({
    method,
    authContext: auth,
    url: `http://localhost${STORAGE_ADMISSION_PATH}${query}`,
  });
}

// ---------------------------------------------------------------------------
// Query parser
// ---------------------------------------------------------------------------

test('W845 query allowlist: one optional category+bytes pair; canonical integer; unknown/duplicate/partial/oversize rejected', () => {
  const ok = (qs) => parseStorageAdmissionQuery(new URLSearchParams(qs));
  assert.deepEqual(ok(''), { ok: true, category: null, bytes: null });
  assert.deepEqual(ok('category=caches&bytes=0'), { ok: true, category: 'caches', bytes: 0 });
  assert.deepEqual(ok('bytes=5&category=ci'), { ok: true, category: 'ci', bytes: 5 });
  assert.deepEqual(ok(`category=caches&bytes=${STORAGE_ADMISSION_MAX_PREVIEW_BYTES}`), {
    ok: true, category: 'caches', bytes: STORAGE_ADMISSION_MAX_PREVIEW_BYTES,
  });

  const invalidQuery = STORAGE_ADMISSION_ERROR_CODES.invalidQuery;
  const invalidCategory = STORAGE_ADMISSION_ERROR_CODES.invalidCategory;
  const invalidBytes = STORAGE_ADMISSION_ERROR_CODES.invalidBytes;
  const cases = [
    ['path=%2Fetc%2Fpasswd', invalidQuery],
    ['policy=%7B%7D', invalidQuery],
    ['category=caches&bytes=1&extra=1', invalidQuery],
    ['category=caches&category=ci&bytes=1', invalidQuery],
    ['category=caches&bytes=1&bytes=1', invalidQuery],
    ['category=caches', invalidQuery],
    ['bytes=1', invalidQuery],
    ['category=&bytes=1', invalidCategory],
    [`category=${'a'.repeat(129)}&bytes=1`, invalidCategory],
    ['category=caches&bytes=-1', invalidBytes],
    ['category=caches&bytes=%2B1', invalidBytes],
    ['category=caches&bytes=1.0', invalidBytes],
    ['category=caches&bytes=1e3', invalidBytes],
    ['category=caches&bytes=01', invalidBytes],
    ['category=caches&bytes=', invalidBytes],
    ['category=caches&bytes=0x10', invalidBytes],
    ['category=caches&bytes=9007199254740992', invalidBytes],
    ['category=caches&bytes=99999999999999999999', invalidBytes],
  ];
  for (const [qs, code] of cases) {
    assert.deepEqual(ok(qs), { ok: false, code }, `query: ${qs}`);
  }
});

// ---------------------------------------------------------------------------
// Report projection: snapshot, pressure, policy, categories and quotas.
// ---------------------------------------------------------------------------

test('W845 report projects normalized policy/snapshot/pressure/quota totals without exposing roots, notes or inventory sources', () => {
  const reportInventory = baseInventory();
  reportInventory.categories.caches = {
    bytes: 12 * GIB, measured: true, source: INVENTORY_SOURCE_SENTINEL,
  };
  const report = reportFor({ inventory: reportInventory });

  assert.equal(report.schema, STORAGE_ADMISSION_SCHEMA);
  assert.equal(report.version, STORAGE_ADMISSION_VERSION);
  assert.deepEqual(report.route, { method: STORAGE_ADMISSION_METHOD, path: STORAGE_ADMISSION_PATH });
  assert.equal(report.readOnly, true);
  assert.equal(report.dryRun, true);
  assert.equal(report.sideEffects, false);
  assert.equal(report.deletionPerformed, false);
  assert.equal(report.cleanupNotOffered, true);
  assert.equal(report.actionsAvailable, false);
  assert.equal(report.approvalToken, null);
  assert.equal(report.releaseClaim, false);
  assert.equal(report.generatedAt, iso(T));
  assert.equal(report.snapshot.capturedAt, iso(T));
  assert.equal(report.snapshot.source, 'fs.statfs');
  assert.equal(report.snapshot.path, '/synthetic/runtime-data');
  assert.equal(report.snapshot.totalBytes, 100 * GIB);
  assert.equal(report.snapshot.freeBytes, 60 * GIB);
  assert.equal(report.snapshot.usedBytes, 40 * GIB);
  assert.equal(report.pressure.level, 'ok');
  assert.deepEqual(report.pressure.reasons, []);
  assert.equal(report.pressure.budgetExceededBytes, 0);

  assert.equal(report.device.id, 'device-a');
  assert.equal(report.device.label, 'Synthetic device A');
  assert.equal(report.device.role, 'local');
  assert.equal(report.device.budgetBytes, 100 * GIB);
  assert.equal(report.device.minFreeBytes, 20 * GIB);
  assert.equal(report.device.admissionBlockAtOrAbove, 'warn');
  assert.deepEqual(report.device.thresholds, {
    warnFreeBytes: 45 * GIB, criticalFreeBytes: 30 * GIB, emergencyFreeBytes: 15 * GIB,
    warnUsedRatio: null, criticalUsedRatio: null, emergencyUsedRatio: null,
  });

  assert.equal(report.admission, null, 'a summary with no category returns no admission verdict');
  assert.equal(report.categories.length, 5);
  const byId = Object.fromEntries(report.categories.map((entry) => [entry.id, entry]));
  assert.equal(byId.caches.usedBytes, 12 * GIB);
  assert.equal(byId.caches.measured, true);
  assert.equal(byId.caches.capBytes, 10 * GIB);
  assert.equal(byId.caches.reservedBytes, 2 * GIB);
  assert.equal(byId.caches.overCapBytes, 2 * GIB);
  assert.equal(byId.caches.remainingToCapBytes, 0);
  assert.equal(byId.caches.reclaimableBytes, 10 * GIB);
  assert.equal(byId.caches.status, 'over-cap');
  assert.equal(byId.caches.admissionBlockAtOrAbove, 'warn');
  assert.equal(byId['local-ai-models'].admissionBlockAtOrAbove, 'critical');
  assert.equal(byId.kiorly.protected, true);
  assert.equal(byId.kiorly.reclaimableBytes, 0);
  assert.equal(byId.worktrees.measured, false);
  assert.equal(byId.worktrees.usedBytes, null);
  assert.equal(byId.worktrees.status, 'unmeasured');
  for (const entry of report.categories) assert.equal(Object.hasOwn(entry, 'roots'), false);

  // Quota sums are exactly computeQuotas' totals over the projected categories.
  assert.equal(report.quotaTotals.categories, 5);
  assert.equal(report.quotaTotals.measuredCategories, 4);
  assert.equal(report.quotaTotals.usedBytes, 33 * GIB);
  assert.equal(report.quotaTotals.capBytes, 115 * GIB);
  assert.equal(report.quotaTotals.reservedBytes, 23 * GIB);
  assert.equal(report.quotaTotals.overCapBytes, 2 * GIB);
  assert.equal(report.quotaTotals.reclaimableBytes, 10 * GIB);
  assert.deepEqual(report.quotaTotals.overCapCategories, ['caches']);
  const sum = (key) => report.categories.reduce((total, entry) => total + (entry[key] ?? 0), 0);
  assert.equal(sum('capBytes'), report.quotaTotals.capBytes);
  assert.equal(sum('reservedBytes'), report.quotaTotals.reservedBytes);
  assert.equal(sum('usedBytes'), report.quotaTotals.usedBytes);
  assert.equal(sum('overCapBytes'), report.quotaTotals.overCapBytes);
  assert.equal(sum('reclaimableBytes'), report.quotaTotals.reclaimableBytes);

  assert.equal(report.inventory.supplied, true);
  assert.equal(report.inventory.capturedAt, '2026-12-26T05:00:00.000Z');
  assert.equal(report.inventory.measuredCategories, 4);
  assert.equal(report.inventory.categoryCount, 5);

  const text = JSON.stringify(report);
  assert.ok(!text.includes(ROOT_SENTINEL), 'managed roots must not be exposed');
  assert.ok(!text.includes(NOTE_SENTINEL), 'policy notes must not be exposed');
  assert.ok(!text.includes(INVENTORY_SOURCE_SENTINEL), 'inventory source paths must not be exposed');
  assert.ok(report.notes.some((line) => line.includes('separate explicit owner operation')));
  assert.ok(report.notes.some((line) => line.includes('owner approval')));
  assert.ok(report.notes.some((line) => line.includes('not a release')));
  assert.deepEqual(report.notes, [...STORAGE_ADMISSION_NOTES]);
  assert.deepEqual(report.limitations, [...STORAGE_ADMISSION_LIMITATIONS]);
});

test('W845 pressure classification: ok / warn / critical / emergency at exact boundaries and device-budget escalation', () => {
  const ok = reportFor({ freeGiB: 60 });
  assert.equal(ok.pressure.level, 'ok');
  assert.deepEqual(ok.pressure.reasons, []);

  const warn = reportFor({ freeGiB: 45 });
  assert.equal(warn.pressure.level, 'warn');
  assert.deepEqual(warn.pressure.reasons, ['warn-free-bytes']);

  const critical = reportFor({ freeGiB: 30 });
  assert.equal(critical.pressure.level, 'critical');
  assert.deepEqual(critical.pressure.reasons, ['critical-free-bytes', 'warn-free-bytes']);

  const emergency = reportFor({ freeGiB: 15 });
  assert.equal(emergency.pressure.level, 'emergency');
  assert.deepEqual(emergency.pressure.reasons, [
    'emergency-free-bytes', 'critical-free-bytes', 'warn-free-bytes', 'below-min-free-bytes',
  ]);

  const overBudget = reportFor({
    freeGiB: 60,
    policy: makeRawPolicy({ budgetBytes: 30 * GIB }),
  });
  assert.equal(overBudget.pressure.level, 'critical');
  assert.ok(overBudget.pressure.reasons.includes('device-budget-exceeded'));
  assert.equal(overBudget.pressure.budgetExceededBytes, 10 * GIB);
});

// ---------------------------------------------------------------------------
// Admission: actual evaluateAdmission results and boundaries.
// ---------------------------------------------------------------------------

test('W845 admission at ok pressure is allowed only with measured usage and reports projected headroom', () => {
  const admission = admissionFor();
  assert.equal(admission.dryRun, true);
  assert.equal(admission.sideEffects, false);
  assert.equal(admission.applied, false);
  assert.equal(admission.allowed, true);
  assert.equal(admission.blocked, false);
  assert.deepEqual(admission.reasons, []);
  assert.equal(admission.categoryUsageMeasured, true);
  assert.equal(admission.categoryUsedBytes, 3 * GIB);
  assert.equal(admission.requestedBytes, GIB);
  assert.equal(admission.projectedCategoryBytes, 4 * GIB);
  assert.equal(admission.projectedFreeBytes, 59 * GIB);
  assert.equal(admission.projectedDeviceUsedBytes, 41 * GIB);
  assert.equal(admission.pressure, 'ok');
  assert.deepEqual(admission.headroom, {
    freeBytesAfterRequest: 59 * GIB,
    minFreeFloorBytes: 20 * GIB,
    freeBytesAboveMinFreeFloor: 39 * GIB,
    categoryCapHeadroomBytes: 6 * GIB,
    deviceBudgetHeadroomBytes: 59 * GIB,
  });

  const zero = admissionFor({ bytes: 0 });
  assert.equal(zero.allowed, true);
  assert.equal(zero.requestedBytes, 0);
  assert.equal(zero.projectedCategoryBytes, 3 * GIB);
  assert.equal(zero.headroom.categoryCapHeadroomBytes, 7 * GIB);
});

test('W845 admission blocks at warn/critical/emergency pressure with the real evaluateAdmission reasons (never coerced allowed)', () => {
  const warn = admissionFor({ freeGiB: 45 });
  assert.equal(warn.allowed, false);
  assert.equal(warn.blocked, true);
  assert.deepEqual(warn.reasons, ['pressure-warn']);
  assert.equal(warn.pressure, 'warn');

  const critical = admissionFor({ freeGiB: 30 });
  assert.equal(critical.allowed, false);
  assert.deepEqual(critical.reasons, ['pressure-critical']);
  assert.equal(critical.pressure, 'critical');

  const emergency = admissionFor({ freeGiB: 15 });
  assert.equal(emergency.allowed, false);
  assert.deepEqual(emergency.reasons, ['min-free-floor', 'pressure-emergency']);
  assert.ok(emergency.headroom.freeBytesAboveMinFreeFloor < 0);
});

test('W845 admission category-cap boundary: projected usage equal to cap is allowed, one byte over is category-cap blocked', () => {
  const inventory = {
    categories: { caches: { bytes: 6 * GIB, measured: true } },
  };
  const atCap = admissionFor({ inventory, bytes: 4 * GIB });
  assert.equal(atCap.allowed, true);
  assert.deepEqual(atCap.reasons, []);
  assert.equal(atCap.projectedCategoryBytes, 10 * GIB);
  assert.equal(atCap.headroom.categoryCapHeadroomBytes, 0);

  const overCap = admissionFor({ inventory, bytes: 4 * GIB + 1 });
  assert.equal(overCap.allowed, false);
  assert.deepEqual(overCap.reasons, ['category-cap']);
  assert.equal(overCap.projectedCategoryBytes, 10 * GIB + 1);
  assert.equal(overCap.headroom.categoryCapHeadroomBytes, -1);

  const alreadyOver = admissionFor({
    inventory: { categories: { caches: { bytes: 11 * GIB, measured: true } } },
    bytes: 0,
  });
  assert.equal(alreadyOver.allowed, false);
  assert.deepEqual(alreadyOver.reasons, ['category-cap']);
});

test('W845 admission min-free boundary: equal to minFreeBytes is allowed, one byte below is min-free-floor blocked; category threshold override works', () => {
  const inventory = {
    categories: { 'local-ai-models': { bytes: 4 * GIB, measured: true } },
  };
  const atFloor = admissionFor({
    freeGiB: 31,
    inventory,
    category: 'local-ai-models',
    bytes: 11 * GIB,
  });
  assert.equal(atFloor.allowed, true, 'free 31 GiB minus 11 GiB == 20 GiB floor');
  assert.deepEqual(atFloor.reasons, []);
  assert.equal(atFloor.pressure, 'warn');
  assert.equal(atFloor.admissionBlockAtOrAbove, 'critical');
  assert.equal(atFloor.headroom.freeBytesAboveMinFreeFloor, 0);

  const belowFloor = admissionFor({
    freeGiB: 31,
    inventory,
    category: 'local-ai-models',
    bytes: 11 * GIB + 1,
  });
  assert.equal(belowFloor.allowed, false);
  assert.deepEqual(belowFloor.reasons, ['min-free-floor']);
  assert.equal(belowFloor.headroom.freeBytesAboveMinFreeFloor, -1);
});

test('W845 protected category is exempt from the pressure gate but never from the absolute floor or its cap', () => {
  const atWarn = admissionFor({
    freeGiB: 40,
    inventory: { categories: { kiorly: { bytes: 16 * GIB, measured: true } } },
    category: 'kiorly',
    bytes: GIB,
  });
  assert.equal(atWarn.allowed, true);
  assert.deepEqual(atWarn.reasons, []);
  assert.equal(atWarn.pressure, 'warn');

  const floor = admissionFor({
    freeGiB: 21,
    inventory: { categories: { kiorly: { bytes: 16 * GIB, measured: true } } },
    category: 'kiorly',
    bytes: 2 * GIB,
  });
  assert.equal(floor.allowed, false);
  assert.deepEqual(floor.reasons, ['min-free-floor']);

  const capInventory = { categories: { kiorly: { bytes: 16 * GIB, measured: true } } };
  const atCap = admissionFor({
    inventory: capInventory,
    category: 'kiorly',
    bytes: 14 * GIB,
  });
  assert.equal(atCap.allowed, true, '16 + 14 GiB equals the 30 GiB cap');
  const overCap = admissionFor({
    inventory: capInventory,
    category: 'kiorly',
    bytes: 14 * GIB + 1,
  });
  assert.equal(overCap.allowed, false);
  assert.deepEqual(overCap.reasons, ['category-cap']);
});

test('W845 unmeasured category usage fails closed (no fake zero usage, no cap headroom); measured usage is required to allow', () => {
  const admission = admissionFor({ inventory: null });
  assert.equal(admission.allowed, false);
  assert.equal(admission.blocked, true);
  assert.equal(admission.categoryUsageMeasured, false);
  assert.equal(admission.categoryUsedBytes, null);
  assert.equal(admission.projectedCategoryBytes, null);
  assert.equal(admission.headroom.categoryCapHeadroomBytes, null);
  assert.deepEqual(admission.reasons, ['category-usage-unmeasured', 'invalid-category-usage']);
  assert.equal(admission.pressure, 'ok');

  const report = reportFor({ inventory: null });
  const caches = report.categories.find((entry) => entry.id === 'caches');
  assert.equal(caches.measured, false);
  assert.equal(caches.usedBytes, null);
  assert.equal(caches.status, 'unmeasured');
  assert.equal(report.quotaTotals.measuredCategories, 0);
  assert.equal(report.inventory.supplied, false);
});

// ---------------------------------------------------------------------------
// Framework-free handler: auth recheck, legacy local, strict query, 503s.
// ---------------------------------------------------------------------------

test('W845 handler auth: signed-out 401, bad context 401, non-owner 403, owner 200, legacy local 200; auth runs before method/query', async () => {
  const { handler, state } = handlerFor();

  let res = await hcall(handler, { auth: null });
  assert.equal(res.status, 401);
  assert.equal(res.body.code, STORAGE_ADMISSION_ERROR_CODES.authRequired);
  assert.deepEqual(Object.keys(res.body).sort(), ['code', 'error']);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(state.policyCalls, 0);
  assert.equal(state.snapshotCalls, 0);

  res = await hcall(handler, { auth: { kind: 'session', principal: {}, session: {} } });
  assert.equal(res.status, 401);
  assert.equal(res.body.code, STORAGE_ADMISSION_ERROR_CODES.authInvalid);

  res = await hcall(handler, { auth: OTHER_AUTH });
  assert.equal(res.status, 403);
  assert.equal(res.body.code, STORAGE_ADMISSION_ERROR_CODES.notOwner);
  assert.equal(res.body.snapshot, undefined);
  assert.equal(res.body.admission, undefined);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(state.policyCalls, 0);

  res = await hcall(handler, { auth: OTHER_AUTH, method: 'POST', query: '?path=%2Fetc%2Fpasswd' });
  assert.equal(res.status, 403, 'auth precedes the method and query checks');
  assert.equal(state.policyCalls, 0);

  res = await hcall(handler, { auth: null, method: 'POST' });
  assert.equal(res.status, 401);

  res = await hcall(handler);
  assert.equal(res.status, 200);
  assert.equal(res.body.schema, STORAGE_ADMISSION_SCHEMA);
  assert.equal(state.policyCalls, 1);
  assert.equal(state.snapshotCalls, 1);
  assert.equal(state.inventoryCalls, 1);

  const legacy = handlerFor({ authGateEnabled: () => false });
  res = await hcall(legacy.handler, { auth: null });
  assert.equal(res.status, 200, 'legacy single-owner local mode with the app auth gate off');
  assert.equal(res.body.schema, STORAGE_ADMISSION_SCHEMA);
  assert.equal(legacy.state.policyCalls, 1);

  res = await hcall(legacy.handler, { auth: OTHER_AUTH });
  assert.equal(res.status, 403, 'a session context is still owner-checked in legacy mode');
});

test('W845 handler GET-only: owner POST reaches a fixed 405 with Allow: GET; strict query errors are fixed 400s', async () => {
  const { handler } = handlerFor();
  let res = await hcall(handler, { method: 'POST' });
  assert.equal(res.status, 405);
  assert.equal(res.body.code, STORAGE_ADMISSION_ERROR_CODES.methodNotAllowed);
  assert.equal(res.headers.allow, 'GET');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.deepEqual(Object.keys(res.body).sort(), ['code', 'error']);

  const cases = [
    ['?path=%2Fetc%2Fpasswd', STORAGE_ADMISSION_ERROR_CODES.invalidQuery],
    ['?policy=anything', STORAGE_ADMISSION_ERROR_CODES.invalidQuery],
    ['?category=caches', STORAGE_ADMISSION_ERROR_CODES.invalidQuery],
    ['?bytes=1', STORAGE_ADMISSION_ERROR_CODES.invalidQuery],
    ['?category=caches&category=caches&bytes=1', STORAGE_ADMISSION_ERROR_CODES.invalidQuery],
    ['?category=caches&bytes=1&bytes=1', STORAGE_ADMISSION_ERROR_CODES.invalidQuery],
    ['?category=caches&bytes=-1', STORAGE_ADMISSION_ERROR_CODES.invalidBytes],
    ['?category=caches&bytes=1.5', STORAGE_ADMISSION_ERROR_CODES.invalidBytes],
    ['?category=caches&bytes=9007199254740992', STORAGE_ADMISSION_ERROR_CODES.invalidBytes],
    ['?category=caches&bytes=99999999999999999999', STORAGE_ADMISSION_ERROR_CODES.invalidBytes],
    ['?category=not-a-policy-category&bytes=1', STORAGE_ADMISSION_ERROR_CODES.invalidCategory],
    ['?category=__proto__&bytes=1', STORAGE_ADMISSION_ERROR_CODES.invalidCategory],
  ];
  for (const [query, code] of cases) {
    res = await hcall(handler, { query });
    assert.equal(res.status, 400, query);
    assert.equal(res.body.code, code, query);
    assert.deepEqual(Object.keys(res.body).sort(), ['code', 'error'], query);
    assert.equal(res.headers['cache-control'], 'no-store', query);
    assert.ok(!JSON.stringify(res.body).includes(query.replace(/^\?/, '').slice(0, 20)));
  }

  res = await hcall(handler, { query: '?category=caches&bytes=0' });
  assert.equal(res.status, 200);
  assert.equal(res.body.admission.requestedBytes, 0);
  assert.equal(res.body.admission.categoryUsageMeasured, true);
  assert.equal(res.body.admission.allowed, true, '3 GiB measured usage + 0 bytes is within the 10 GiB cap at ok pressure');
});

test('W845 handler 503s are fixed: invalid/empty/missing policy or unknown device -> config_unavailable; throwing/malformed snapshot -> snapshot_unavailable', async () => {
  const configCases = [
    { readPolicy: () => { throw new Error('RAW_CONFIG_SECRET'); } },
    { readPolicy: () => ({}) },
    { readPolicy: () => ({ devices: {} }) },
    { readPolicy: () => makeRawPolicy({ budgetBytes: -1 }) },
    { readPolicy: () => makeRawPolicy(), deviceId: 'no-such-device' },
    { readPolicy: () => makeRawPolicy(), deviceId: '__proto__' },
  ];
  for (const overrides of configCases) {
    const { handler, state } = handlerFor(overrides);
    const res = await hcall(handler);
    assert.equal(res.status, 503);
    assert.equal(res.body.code, STORAGE_ADMISSION_ERROR_CODES.configUnavailable);
    assert.deepEqual(Object.keys(res.body).sort(), ['code', 'error']);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.ok(!JSON.stringify(res.body).includes('RAW_CONFIG_SECRET'));
    assert.equal(state.snapshotCalls, 0, 'no snapshot is read when configuration is unavailable');
  }
  // deviceId 7 is not a string, so the handler falls back to policy.defaultDevice.
  const numericDevice = handlerFor({ deviceId: 7 });
  assert.equal((await hcall(numericDevice.handler)).status, 200);

  const snapshotCases = [
    () => { throw new Error('RAW_SNAPSHOT_SECRET'); },
    () => null,
    () => ({ totalBytes: -1, freeBytes: 2 }),
    () => ({ totalBytes: 100, freeBytes: 101 }),
    () => ({ totalBytes: 0, freeBytes: 0 }),
    () => ({ totalBytes: Number.NaN, freeBytes: 1 }),
  ];
  for (const readSnapshot of snapshotCases) {
    const { handler } = handlerFor({ readSnapshot });
    const res = await hcall(handler);
    assert.equal(res.status, 503);
    assert.equal(res.body.code, STORAGE_ADMISSION_ERROR_CODES.snapshotUnavailable);
    assert.deepEqual(Object.keys(res.body).sort(), ['code', 'error']);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.ok(!JSON.stringify(res.body).includes('RAW_SNAPSHOT_SECRET'));
  }
});

test('W845 readStorageAdmissionSnapshot: pure statfs normalization + real read-only smoke on a current temp volume', () => {
  let calledWith = null;
  const snapshot = readStorageAdmissionSnapshot('/synthetic-volume', {
    statfs: (volume) => {
      calledWith = volume;
      return { bsize: 4096, blocks: 1000, bfree: 250, bavail: 200, files: 100, ffree: 90 };
    },
  });
  assert.equal(calledWith, '/synthetic-volume');
  assert.equal(snapshot.totalBytes, 4096000);
  assert.equal(snapshot.freeBytes, 819200);
  assert.equal(snapshot.usedBytes, 3072000);

  const real = readStorageAdmissionSnapshot(tmpdir());
  assert.ok(Number.isFinite(real.totalBytes) && real.totalBytes > 0);
  assert.ok(Number.isFinite(real.freeBytes) && real.freeBytes >= 0 && real.freeBytes <= real.totalBytes);
  assert.ok(real.usedBytes >= 0);
});

// ---------------------------------------------------------------------------
// Real createApp route: central auth gate + handler recheck, no-store,
// GET-only 404, strict query, deterministic reads, no DB/file writes, no
// secrets. Auth uses the loopback test IdP (synthetic, local only).
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w845test.apps.googleusercontent.com';
// Synthetic, non-live local test IdP secret (assembled from parts).
const CLIENT_SECRET = ['w845', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43189/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-w845', email: 'w845-owner@example.invalid', email_verified: true,
  name: 'W845 Owner', picture: 'https://example.invalid/w845-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-w845', email: 'w845-second@example.invalid', email_verified: true,
  name: 'W845 Second', picture: 'https://example.invalid/w845-second.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
}

async function httpCall(app, method, path, { cookie, body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await app.request(`http://localhost${path}`, init);
  const text = await response.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  return { status: response.status, body: parsed, text, headers: response.headers };
}

async function signIn(app, { params = {} } = {}) {
  const start = await httpCall(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(start.status, 200, `auth start failed: ${start.text.slice(0, 300)}`);
  const binding = setCookieValue(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const authorizeUrl = new URL(start.body.authorizationUrl);
  for (const [key, value] of Object.entries(params)) authorizeUrl.searchParams.set(key, String(value));
  const response = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize returned ${response.status}`);
  const callback = new URL(response.headers.get('location'));
  const callbackResponse = await app.request(`http://localhost${callback.pathname}${callback.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackResponse.status, 302, `auth callback failed: ${await callbackResponse.clone().text()}`);
  const session = setCookieValue(callbackResponse, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session}`, token: session };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w845-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w845-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w845-synthetic-test-identity' },
  });
}

function activityFootprint(db) {
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name);
  const counts = {};
  for (const name of names) {
    counts[name] = db.prepare(`SELECT COUNT(*) AS c FROM "${name.replace(/"/g, '""')}"`).get().c;
  }
  const settings = db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all();
  const auditEvents = names.includes('audit_events')
    ? db.prepare('SELECT * FROM audit_events ORDER BY rowid').all() : null;
  return JSON.stringify({ names, counts, settings, auditEvents });
}

function nonDatabaseFileFootprint(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => !/^runtime\.sqlite(?:-wal|-shm|-journal)?$/.test(entry.name))
    .map((entry) => {
      const full = join(dir, entry.name);
      const st = statSync(full);
      return {
        name: entry.name,
        directory: entry.isDirectory(),
        size: entry.isDirectory() ? 0 : st.size,
        mtimeMs: st.mtimeMs,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function stripShallEnv() {
  const saved = new Map(
    Object.entries(process.env).filter(([key]) => key.startsWith('SHALL_')),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  return () => {
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of saved) process.env[key] = value;
  };
}

async function withAuthRuntime(run, extraOptions = {}) {
  const restoreEnv = stripShallEnv();
  const previousTestIdp = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider; let dir; let runtime;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    Object.assign(process.env, AUTH_ENV);

    dir = mkdtempSync(join(tmpdir(), 'shall-w845-storage-admission-http-'));
    const clock = { now: T };
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      v7WatchdogTickMs: 0,
      pluginConnectionVaultFactory: () => {
        throw new Error('W845 keychain-free test: plugin credential vault must never be created');
      },
      ...extraOptions,
    });
    const { app, db, bootstrap } = runtime;

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);
    const ownerRow = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
    db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w845_second', ?, 'W845 Second Org')")
      .run(ownerRow.tenant_id);
    db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w845_second', ?, ?, 'W845 Second', 'org_owner', 'active')")
      .run(ownerRow.tenant_id, SECOND_USER.email);
    db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w845_second', 'u_w845_second', 'org_owner')").run();
    db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w845_second', 'o_w845_second', 'W845 Second Workspace')").run();
    await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w845_second' });
    const second = await signIn(app, { params: { test_user: '1' } });

    return await run({ runtime, app, db, bootstrap, dir, clock, owner, second });
  } finally {
    if (runtime) {
      try { await runtime.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started */ }
      try { runtime.db.close(); } catch { /* already closed */ }
    }
    if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
    if (provider) { try { await provider.close(); } catch { /* best effort */ } }
    restoreEnv();
  }
}

test('W845 real app route: central auth 401/403 + owner 200, GET-only 404, strict query, no-store, admission verdict, no DB/file writes, no secrets', async () => {
  let snapshotState = { totalBytes: DEFAULT_TOTAL_BYTES, freeBytes: 60 * GIB };
  const inventory = { categories: { caches: { bytes: 3 * GIB, measured: true } } };
  const path = STORAGE_ADMISSION_PATH;

  await withAuthRuntime(async ({ app, db, dir, owner, second }) => {
    // --- central auth gate + cache headers --------------------------------
    let res = await httpCall(app, 'GET', path);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'auth/not-signed-in');
    assert.equal(res.body.snapshot, undefined);
    assert.equal(res.headers.get('cache-control'), 'no-store');

    res = await httpCall(app, 'GET', path, { cookie: second.cookie });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'authz/route-not-wired');
    assert.equal(res.body.snapshot, undefined);
    assert.equal(res.headers.get('cache-control'), 'no-store');

    res = await httpCall(app, 'GET', `${path}?path=%2Fetc%2Fpasswd`, { cookie: second.cookie });
    assert.equal(res.status, 403, 'non-owner is denied before any query parsing');

    // --- owner summary at critical pressure -------------------------------
    res = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const summary = res.body;
    assert.equal(summary.schema, STORAGE_ADMISSION_SCHEMA);
    assert.equal(summary.version, STORAGE_ADMISSION_VERSION);
    assert.deepEqual(summary.route, { method: 'GET', path });
    assert.equal(summary.generatedAt, iso(T));
    assert.equal(summary.snapshot.capturedAt, iso(T));
    assert.equal(summary.snapshot.path, dir);
    assert.equal(summary.snapshot.totalBytes, DEFAULT_TOTAL_BYTES);
    assert.equal(summary.snapshot.freeBytes, 60 * GIB);
    assert.equal(summary.device.id, 'device-a-m5-local');
    assert.equal(summary.device.label.length > 0, true);
    assert.equal(summary.sideEffects, false);
    assert.equal(summary.deletionPerformed, false);
    assert.equal(summary.cleanupNotOffered, true);
    assert.equal(summary.actionsAvailable, false);
    assert.equal(summary.approvalToken, null);
    assert.equal(summary.releaseClaim, false);
    assert.equal(summary.pressure.level, 'critical');
    assert.ok(summary.pressure.reasons.includes('critical-free-bytes'));
    assert.ok(summary.pressure.reasons.includes('warn-free-bytes'));
    assert.ok(summary.pressure.reasons.includes('below-min-free-bytes'));
    assert.equal(summary.categories.length, 11);
    const caches = summary.categories.find((entry) => entry.id === 'caches');
    assert.equal(caches.measured, true);
    assert.equal(caches.usedBytes, 3 * GIB);
    assert.equal(caches.capBytes, 12 * GIB);
    assert.equal(caches.admissionBlockAtOrAbove, 'warn');
    assert.equal(summary.inventory.supplied, true);
    assert.equal(summary.inventory.measuredCategories, 1);
    assert.equal(summary.admission, null);
    assert.equal(JSON.stringify(summary).includes('"roots"'), false);
    assert.ok(!JSON.stringify(summary).includes('/Users/'));
    assert.ok(!JSON.stringify(summary).includes(CLIENT_SECRET));
    assert.ok(!JSON.stringify(summary).includes(owner.token));

    // --- owner admission preview: critical -> blocked, actual reasons ----
    res = await httpCall(app, 'GET', `${path}?category=caches&bytes=${GIB}`, { cookie: owner.cookie });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.admission.allowed, false);
    assert.equal(res.body.admission.blocked, true);
    assert.deepEqual(res.body.admission.reasons, ['min-free-floor', 'pressure-critical']);
    assert.equal(res.body.admission.categoryUsageMeasured, true);
    assert.equal(res.body.admission.categoryUsedBytes, 3 * GIB);
    assert.equal(res.body.admission.projectedFreeBytes, 59 * GIB);
    assert.equal(res.body.admission.headroom.freeBytesAboveMinFreeFloor, (59 - 80) * GIB);
    assert.equal(res.body.admission.headroom.categoryCapHeadroomBytes, 8 * GIB);

    // --- healthy snapshot: the same preview is allowed --------------------
    snapshotState = { totalBytes: DEFAULT_TOTAL_BYTES, freeBytes: 150 * GIB };
    res = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(res.status, 200);
    assert.equal(res.body.pressure.level, 'ok');
    assert.deepEqual(res.body.pressure.reasons, []);
    res = await httpCall(app, 'GET', `${path}?category=caches&bytes=${GIB}`, { cookie: owner.cookie });
    assert.equal(res.status, 200);
    assert.equal(res.body.admission.allowed, true);
    assert.deepEqual(res.body.admission.reasons, []);
    assert.equal(res.body.admission.projectedFreeBytes, 149 * GIB);
    assert.equal(res.body.admission.headroom.freeBytesAboveMinFreeFloor, 69 * GIB);
    assert.equal(res.body.admission.headroom.categoryCapHeadroomBytes, 8 * GIB);
    assert.equal(res.body.admission.headroom.deviceBudgetHeadroomBytes, 149 * GIB);

    // --- exact warn boundary + unmeasured usage fail closed ---------------
    snapshotState = { totalBytes: DEFAULT_TOTAL_BYTES, freeBytes: 140 * GIB };
    res = await httpCall(app, 'GET', `${path}?category=caches&bytes=${GIB}`, { cookie: owner.cookie });
    assert.equal(res.status, 200);
    assert.equal(res.body.pressure.level, 'warn');
    assert.deepEqual(res.body.admission.reasons, ['pressure-warn']);
    assert.equal(res.body.admission.allowed, false);

    snapshotState = { totalBytes: DEFAULT_TOTAL_BYTES, freeBytes: 150 * GIB };
    res = await httpCall(app, 'GET', `${path}?category=logs&bytes=${GIB}`, { cookie: owner.cookie });
    assert.equal(res.status, 200);
    assert.equal(res.body.admission.allowed, false);
    assert.equal(res.body.admission.categoryUsageMeasured, false);
    assert.ok(res.body.admission.reasons.includes('category-usage-unmeasured'));
    assert.equal(res.body.admission.projectedCategoryBytes, null);
    assert.equal(res.body.admission.headroom.categoryCapHeadroomBytes, null);

    // --- owner non-GET: not registered -> 404 (GET-only) ------------------
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      res = await httpCall(app, method, path, { cookie: owner.cookie, body: {} });
      assert.equal(res.status, 404, `${method} must not be registered`);
    }

    // --- strict query: fixed 400 bodies + no-store ------------------------
    const badQueries = [
      ['?path=%2Fetc%2Fpasswd', STORAGE_ADMISSION_ERROR_CODES.invalidQuery],
      ['?category=caches', STORAGE_ADMISSION_ERROR_CODES.invalidQuery],
      ['?bytes=1', STORAGE_ADMISSION_ERROR_CODES.invalidQuery],
      ['?category=caches&category=caches&bytes=1', STORAGE_ADMISSION_ERROR_CODES.invalidQuery],
      ['?category=caches&bytes=1&bytes=2', STORAGE_ADMISSION_ERROR_CODES.invalidQuery],
      ['?category=caches&bytes=-1', STORAGE_ADMISSION_ERROR_CODES.invalidBytes],
      ['?category=caches&bytes=1.5', STORAGE_ADMISSION_ERROR_CODES.invalidBytes],
      ['?category=caches&bytes=9007199254740992', STORAGE_ADMISSION_ERROR_CODES.invalidBytes],
      ['?category=not-a-policy-category&bytes=1', STORAGE_ADMISSION_ERROR_CODES.invalidCategory],
    ];
    for (const [query, code] of badQueries) {
      res = await httpCall(app, 'GET', `${path}${query}`, { cookie: owner.cookie });
      assert.equal(res.status, 400, query);
      assert.equal(res.body.code, code, query);
      assert.deepEqual(Object.keys(res.body).sort(), ['code', 'error'], query);
      assert.equal(res.headers.get('cache-control'), 'no-store', query);
    }

    // --- deterministic repeat; no DB/file footprint change ----------------
    const beforeFootprint = activityFootprint(db);
    const beforeFiles = JSON.stringify(nonDatabaseFileFootprint(dir));
    const policyHashBefore = createHash('sha256').update(readFileSync(STORAGE_ADMISSION_DEFAULT_POLICY_PATH)).digest('hex');
    const first = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    const repeat = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(first.status, 200);
    assert.equal(repeat.status, 200);
    assert.equal(first.text, repeat.text);
    assert.equal(activityFootprint(db), beforeFootprint);
    assert.equal(JSON.stringify(nonDatabaseFileFootprint(dir)), beforeFiles);
    const policyHashAfter = createHash('sha256').update(readFileSync(STORAGE_ADMISSION_DEFAULT_POLICY_PATH)).digest('hex');
    assert.equal(policyHashAfter, policyHashBefore);
  }, {
    storageAdmissionSnapshot: () => snapshotState,
    storageAdmissionInventory: inventory,
  });
});

test('W845 legacy local app serves default policy + real fs.statfs; invalid policy/snapshot stay fixed 503 with no-store', async () => {
  const restoreEnv = stripShallEnv();
  let dir;
  const runtimes = [];
  try {
    dir = mkdtempSync(join(tmpdir(), 'shall-w845-storage-admission-legacy-'));
    const legacy = createApp({
      dbPath: ':memory:', dataDir: dir, autoStartScheduler: false, v7Now: () => T,
      storageAdmissionScan: false, // W853: this W845 fixture asserts the no-inventory behaviour explicitly
    });
    runtimes.push(legacy);
    let res = await httpCall(legacy.app, 'GET', STORAGE_ADMISSION_PATH);
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.schema, STORAGE_ADMISSION_SCHEMA);
    assert.equal(res.body.snapshot.path, dir);
    assert.ok(Number.isFinite(res.body.snapshot.totalBytes) && res.body.snapshot.totalBytes > 0);
    assert.ok(res.body.snapshot.freeBytes >= 0 && res.body.snapshot.freeBytes <= res.body.snapshot.totalBytes);
    assert.ok(res.body.snapshot.usedBytes >= 0);
    assert.ok(['ok', 'warn', 'critical', 'emergency'].includes(res.body.pressure.level));
    assert.equal(res.body.snapshot.capturedAt, iso(T));
    assert.equal(res.body.device.id, 'device-a-m5-local');
    assert.equal(res.body.categories.length, 11);

    // Legacy-local admission via the real statfs snapshot: no fake allow.
    res = await httpCall(legacy.app, 'GET', `${STORAGE_ADMISSION_PATH}?category=caches&bytes=1`);
    assert.equal(res.status, 200);
    assert.equal(res.body.admission.categoryUsageMeasured, false);
    assert.equal(res.body.admission.allowed, false);
    assert.ok(res.body.admission.reasons.includes('category-usage-unmeasured'));

    // Empty/invalid policy object -> fixed 503 config_unavailable.
    const badPolicy = createApp({
      dbPath: ':memory:', dataDir: dir, autoStartScheduler: false, v7Now: () => T,
      storageAdmissionPolicy: { devices: {} },
      storageAdmissionSnapshot: { totalBytes: 100 * GIB, freeBytes: 60 * GIB },
    });
    runtimes.push(badPolicy);
    res = await httpCall(badPolicy.app, 'GET', STORAGE_ADMISSION_PATH);
    assert.equal(res.status, 503);
    assert.equal(res.body.code, STORAGE_ADMISSION_ERROR_CODES.configUnavailable);
    assert.deepEqual(Object.keys(res.body).sort(), ['code', 'error']);
    assert.equal(res.headers.get('cache-control'), 'no-store');

    // Unreadable policy path -> fixed 503 config_unavailable.
    const badPath = createApp({
      dbPath: ':memory:', dataDir: dir, autoStartScheduler: false, v7Now: () => T,
      storageAdmissionPolicyPath: join(dir, 'no-such-policy.json'),
      storageAdmissionSnapshot: { totalBytes: 100 * GIB, freeBytes: 60 * GIB },
    });
    runtimes.push(badPath);
    res = await httpCall(badPath.app, 'GET', STORAGE_ADMISSION_PATH);
    assert.equal(res.status, 503);
    assert.equal(res.body.code, STORAGE_ADMISSION_ERROR_CODES.configUnavailable);

    // A malformed JSON policy file -> fixed 503 config_unavailable (no raw parser text).
    const badJsonPath = join(dir, 'bad-policy.json');
    writeFileSync(badJsonPath, '{ not valid json SECRET_POLICY_TEXT');
    const badJson = createApp({
      dbPath: ':memory:', dataDir: dir, autoStartScheduler: false, v7Now: () => T,
      storageAdmissionPolicyPath: badJsonPath,
      storageAdmissionSnapshot: { totalBytes: 100 * GIB, freeBytes: 60 * GIB },
    });
    runtimes.push(badJson);
    res = await httpCall(badJson.app, 'GET', STORAGE_ADMISSION_PATH);
    assert.equal(res.status, 503);
    assert.equal(res.body.code, STORAGE_ADMISSION_ERROR_CODES.configUnavailable);
    assert.ok(!res.text.includes('SECRET_POLICY_TEXT'));

    // Malformed snapshot -> fixed 503 snapshot_unavailable.
    const badSnapshot = createApp({
      dbPath: ':memory:', dataDir: dir, autoStartScheduler: false, v7Now: () => T,
      storageAdmissionPolicy: makeRawPolicy(),
      storageAdmissionSnapshot: { totalBytes: 100, freeBytes: 101 },
    });
    runtimes.push(badSnapshot);
    res = await httpCall(badSnapshot.app, 'GET', STORAGE_ADMISSION_PATH);
    assert.equal(res.status, 503);
    assert.equal(res.body.code, STORAGE_ADMISSION_ERROR_CODES.snapshotUnavailable);
    assert.deepEqual(Object.keys(res.body).sort(), ['code', 'error']);
    assert.equal(res.headers.get('cache-control'), 'no-store');

    // Synthetic policy + deterministic snapshot still works in legacy mode.
    const synthetic = createApp({
      dbPath: ':memory:', dataDir: dir, autoStartScheduler: false, v7Now: () => T,
      storageAdmissionPolicy: makeRawPolicy(),
      storageAdmissionSnapshot: { totalBytes: 100 * GIB, freeBytes: 60 * GIB },
      storageAdmissionInventory: baseInventory(),
    });
    runtimes.push(synthetic);
    res = await httpCall(synthetic.app, 'GET', `${STORAGE_ADMISSION_PATH}?category=caches&bytes=${GIB}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.device.id, 'device-a');
    assert.equal(res.body.admission.allowed, true);
    assert.equal(res.body.pressure.level, 'ok');
  } finally {
    for (const runtime of runtimes) {
      try { runtime.db.close(); } catch { /* already closed */ }
    }
    if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
    restoreEnv();
  }
});

// ---------------------------------------------------------------------------
// Wiring guard (GET-only, no build/apply/approval-token surface).
// ---------------------------------------------------------------------------

test('W845 route wiring is GET-only and the module has no buildPlan/applyPlan/planApprovalToken surface', () => {
  const moduleSource = readFileSync(new URL('../src/storageAdmissionApi.js', import.meta.url), 'utf8');
  const appSource = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');

  assert.ok(moduleSource.includes('app.get(STORAGE_ADMISSION_PATH'));
  assert.ok(!/app\.(?:all|post|put|patch|delete)\(\s*STORAGE_ADMISSION_PATH/.test(moduleSource));
  assert.ok(!/\b(?:buildPlan|applyPlan|planApprovalToken)\b/.test(moduleSource));
  assert.ok(moduleSource.includes('no-store'));
  assert.ok(moduleSource.includes('deletionPerformed: false'));
  assert.ok(moduleSource.includes('cleanupNotOffered: true'));
  assert.ok(moduleSource.includes('sideEffects: false'));

  assert.ok(appSource.includes("import { registerStorageAdmissionRoute } from './storageAdmissionApi.js'"));
  assert.ok(appSource.includes('registerStorageAdmissionRoute(app, {'));
  assert.ok(appSource.includes('volumePath: storageAdmissionVolumePath ?? runtimeDataDir'));
  assert.ok(appSource.includes('authGateEnabled: () => authRouteGateEnabled'));
  assert.ok(appSource.includes('isOwner: authIsInstanceOwner'));
});
