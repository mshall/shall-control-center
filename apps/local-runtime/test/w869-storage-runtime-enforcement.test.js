// W869 — runtime storage-admission enforcement for local AI model installs.
//
// Covers:
//   * the pure request-estimate policy and the createStorageRuntimeAdmission
//     gate (allowed, category-cap, pressure, min-free-floor, unmeasured /
//     scanner failures, config/snapshot unavailable, in-flight estimates);
//   * the real bounded scanner feeding the gate against a synthetic temp root
//     (no writes, truncated/unmeasured stays fail-closed);
//   * both real HTTP install routes through createApp with injected fake
//     spawns, fake Ollama runtime, temp SQLite/dataDir and trusted storage
//     admission seams — no real Ollama process, download, network or host
//     ~/.ollama/models measurement is touched;
//   * auth precedence (401/403 before storage), boundary-gate precedence
//     (403 policy_denied before storage) and the unchanged 202 contracts for
//     allowed installs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { MODEL_MARKETPLACE_CATALOG } from '../src/modelMarketplace.js';
import {
  createStorageRuntimeAdmission,
  resolveModelInstallEstimate,
  buildModelInstallRefusalBody,
  MODEL_INSTALL_STORAGE_CATEGORY,
  MODEL_INSTALL_ESTIMATE_BASIS,
  STORAGE_RUNTIME_ADMISSION_SCHEMA,
  STORAGE_RUNTIME_ADMISSION_CODES,
} from '../src/storageRuntimeAdmission.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const FIXED_NOW = Date.parse('2026-12-26T12:00:00.000Z');
const CAP = 30 * GIB;
const RESERVED = 15 * GIB;
const CATALOG = new Map(MODEL_MARKETPLACE_CATALOG.map((entry) => [entry.name, entry]));
const QWEN_SMALL = CATALOG.get('qwen2.5:0.5b'); // 397 MiB estimate + 128 MiB headroom
const QWEN_MEDIUM = CATALOG.get('qwen2.5:1.5b'); // 986 MiB estimate + 128 MiB headroom
const QWEN_SMALL_ESTIMATE = 525 * MIB; // 550,502,400
const QWEN_MEDIUM_ESTIMATE = 1114 * MIB; // 1,168,113,664

// ---------------------------------------------------------------------------
// Synthetic policy / snapshot / inventory helpers (never host-derived)
// ---------------------------------------------------------------------------
function makePolicy({
  capBytes = CAP,
  reservedBytes = RESERVED,
  minFreeBytes = 80 * GIB,
  warnFreeBytes = 140 * GIB,
  criticalFreeBytes = 80 * GIB,
  emergencyFreeBytes = 40 * GIB,
  budgetBytes = 1000 * GIB,
  modelRoots = ['/nonexistent-w869-model-root'],
  includeModels = true,
} = {}) {
  const categories = {
    kiorly: { label: 'Kiorly (protected)', capBytes: 100 * GIB, reservedBytes: 50 * GIB, protected: true, evictable: false, roots: [] },
    caches: { label: 'Caches', capBytes: 20 * GIB, reservedBytes: 0, evictable: true, roots: [] },
  };
  if (includeModels) {
    categories['local-ai-models'] = {
      label: 'Local AI models (w869 synthetic root)', capBytes, reservedBytes, evictable: true, roots: [...modelRoots],
    };
  }
  return {
    schema: 'shall.storagePolicy.v1',
    version: 1,
    defaultDevice: 'device-a-w869',
    devices: {
      'device-a-w869': {
        label: 'Device A (w869 synthetic policy)',
        role: 'local',
        budgetBytes,
        minFreeBytes,
        pressure: { warnFreeBytes, criticalFreeBytes, emergencyFreeBytes },
        admissionBlockAtOrAbove: 'warn',
        networkProbe: false,
        categories,
      },
    },
  };
}

const snapshot = (freeGiB, totalGiB = 1000) => ({
  totalBytes: Math.round(totalGiB * GIB),
  freeBytes: Math.round(freeGiB * GIB),
});

const inventoryOf = (bytes, measured = true) => ({
  categories: { 'local-ai-models': { bytes, measured } },
});

function makeGate({
  policy = makePolicy(),
  snap = snapshot(500),
  inventory = inventoryOf(1 * GIB),
  scan,
  ...rest
} = {}) {
  return createStorageRuntimeAdmission({
    policy,
    snapshot: snap,
    inventory,
    now: () => FIXED_NOW,
    ...(scan !== undefined ? { scan } : {}),
    ...rest,
  });
}

function preflightCurated(gate, name = 'qwen2.5:0.5b', extra = {}) {
  const entry = CATALOG.get(name);
  return gate.preflightModelInstall({
    route: 'POST /api/v1/settings/models/install',
    source: 'marketplace',
    model: name,
    catalogEntry: entry,
    ...extra,
  });
}

function preflightLegacy(gate, extra = {}) {
  return gate.preflightModelInstall({
    route: 'POST /api/v1/models/install',
    source: 'huggingface',
    model: 'hf.co/w869/model-fixture',
    ...extra,
  });
}

// ---------------------------------------------------------------------------
// Route harness: temp SQLite/dataDir, fake spawns, fake Ollama runtime
// ---------------------------------------------------------------------------
function createFakeRuntime() {
  const state = { installed: [], calls: [] };
  const runtime = {
    endpoint: 'http://127.0.0.1:11434',
    async health() {
      state.calls.push('health');
      return { ok: true, runtimeStatus: 'running', version: '0.0-w869-stub', modelsCount: state.installed.length };
    },
    async listInstalledModels() {
      state.calls.push('list');
      return state.installed;
    },
    async runningModels() {
      state.calls.push('running');
      return [];
    },
  };
  return { state, runtime };
}

function createFakeSpawn() {
  const spawns = [];
  function spawnImpl(bin, args, opts) {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.pid = 6100 + spawns.length;
    spawns.push({ bin, args, opts, child });
    return child;
  }
  return { spawns, spawnImpl };
}

function bootApp({
  policy = makePolicy(),
  snap = snapshot(500),
  inventory = inventoryOf(1 * GIB),
  scan,
  dir = null,
  extra = {},
} = {}) {
  const baseDir = dir ?? mkdtempSync(join(tmpdir(), 'shall-w869-storage-'));
  const marketplaceSpawn = createFakeSpawn();
  const legacySpawn = createFakeSpawn();
  const fake = createFakeRuntime();
  const runtime = createApp({
    dbPath: join(baseDir, 'w869.sqlite'), dataDir: baseDir, autoStartScheduler: false,
    storageAdmissionPolicy: policy,
    storageAdmissionSnapshot: snap,
    storageAdmissionInventory: inventory,
    ...(scan !== undefined ? { storageAdmissionScan: scan } : {}),
    ollamaRuntime: fake.runtime,
    modelInstallerSpawn: marketplaceSpawn.spawnImpl,
    legacyModelInstallerSpawn: legacySpawn.spawnImpl,
    modelMarketplaceHardware: () => ({
      totalMemBytes: 16 * GIB, freeMemBytes: 8 * GIB, freeDiskBytes: 100 * GIB, basis: 'w869 synthetic hardware fixture',
    }),
    v7Now: () => FIXED_NOW,
    ...extra,
  });
  return { ...runtime, dir: baseDir, fake, marketplaceSpawn, legacySpawn };
}

async function closeApp(runtime) {
  try { await runtime.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started */ }
  try { runtime.db.close(); } catch { /* already closed */ }
  try { rmSync(runtime.dir, { recursive: true, force: true }); } catch { /* temp cleanup only */ }
}

async function request(app, method, path, body, headers = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, body: json, text, headers: res.headers };
}

const post = (app, path, body = {}, headers) => request(app, 'POST', path, body, headers);
const get = (app, path, headers) => request(app, 'GET', path, undefined, headers);

function storageRefusalAuditRows(db) {
  return db.prepare("SELECT id, ts, action, user_id, payload_json FROM audit_events WHERE action = 'storage_admission.model_install_blocked' ORDER BY rowid").all()
    .map((row) => ({ ...row, payload: JSON.parse(row.payload_json) }));
}

function boundaryAuditRows(db) {
  return db.prepare("SELECT id, action, payload_json FROM audit_events WHERE action = 'v7.boundary.sink' ORDER BY rowid").all();
}

function treeFingerprint(root) {
  const out = [];
  const walk = (dir, rel) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = join(dir, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      const st = lstatSync(full);
      out.push(`${relPath}|${entry.isDirectory() ? 'd' : 'f'}|${st.size}|${st.mtimeMs}`);
      if (entry.isDirectory()) walk(full, relPath);
    }
  };
  walk(root, '');
  return out;
}

// ===========================================================================
// 1. Pure estimate policy
// ===========================================================================
test('W869 estimate policy: catalog disk requirement for curated models, policy unreserved-headroom reserve for unknown-size legacy pulls', () => {
  const curated = resolveModelInstallEstimate({
    source: 'marketplace', catalogEntry: QWEN_SMALL, categoryPolicy: { capBytes: CAP, reservedBytes: RESERVED },
  });
  assert.equal(curated.ok, true);
  assert.equal(curated.bytes, QWEN_SMALL_ESTIMATE);
  assert.equal(curated.bytes, QWEN_SMALL.sizeEstimateBytes + 128 * MIB);
  assert.equal(curated.basis, MODEL_INSTALL_ESTIMATE_BASIS.catalog);
  assert.equal(curated.approximate, true);
  assert.equal(curated.unknownSizeFallback, false);
  assert.equal(curated.catalogSizeEstimateBytes, QWEN_SMALL.sizeEstimateBytes);

  const mistral = resolveModelInstallEstimate({ source: 'marketplace', catalogEntry: CATALOG.get('mistral:7b'), categoryPolicy: { capBytes: CAP, reservedBytes: RESERVED } });
  assert.equal(mistral.ok, true);
  assert.equal(mistral.bytes, 4110 * MIB + 128 * MIB, 'uses the catalog disk requirement (estimate + 128 MiB), not the bare download size');
  assert.equal(mistral.bytes > CATALOG.get('mistral:7b').sizeEstimateBytes, true);

  const legacy = resolveModelInstallEstimate({ source: 'huggingface', categoryPolicy: { capBytes: CAP, reservedBytes: RESERVED } });
  assert.equal(legacy.ok, true);
  assert.equal(legacy.bytes, CAP - RESERVED);
  assert.equal(legacy.bytes, 15 * GIB);
  assert.equal(legacy.basis, MODEL_INSTALL_ESTIMATE_BASIS.unknownSizeReserve);
  assert.equal(legacy.approximate, true);
  assert.equal(legacy.unknownSizeFallback, true);
  assert.equal(legacy.catalogSizeEstimateBytes, null);

  // Edge cases remain policy-derived, never invented from request data.
  assert.equal(resolveModelInstallEstimate({ source: 'huggingface', categoryPolicy: { capBytes: CAP, reservedBytes: CAP } }).bytes, 0);
  assert.equal(resolveModelInstallEstimate({ source: 'huggingface', categoryPolicy: { capBytes: CAP, reservedBytes: 0 } }).bytes, CAP);
  assert.deepEqual(resolveModelInstallEstimate({ source: 'marketplace', catalogEntry: null, categoryPolicy: { capBytes: CAP, reservedBytes: RESERVED } }), { ok: false, reason: 'estimate-unavailable' });
  assert.deepEqual(resolveModelInstallEstimate({ source: 'huggingface', categoryPolicy: { capBytes: NaN, reservedBytes: 0 } }), { ok: false, reason: 'estimate-unavailable' });
  assert.deepEqual(resolveModelInstallEstimate({ source: 'request', categoryPolicy: { capBytes: CAP, reservedBytes: RESERVED } }), { ok: false, reason: 'estimate-unavailable' });
});

// ===========================================================================
// 2. Gate: allowed decisions and in-flight accounting
// ===========================================================================
test('W869 gate: allowed when measured usage, free space and pressure satisfy policy; in-flight admitted estimates are added to the request', async () => {
  const gate = makeGate();
  const decision = await preflightCurated(gate);
  assert.equal(decision.allowed, true);
  assert.equal(decision.decision, 'allowed');
  assert.equal(decision.status, 200);
  assert.equal(decision.code, null);
  assert.deepEqual(decision.reasons, []);
  assert.equal(decision.schema, STORAGE_RUNTIME_ADMISSION_SCHEMA);
  assert.equal(decision.enforced, true);
  assert.equal(decision.reservation, false, 'never a reservation promise');
  assert.equal(decision.sideEffects, false);
  assert.equal(decision.deletionPerformed, false);
  assert.equal(decision.category, MODEL_INSTALL_STORAGE_CATEGORY);
  assert.equal(decision.category, 'local-ai-models');
  assert.equal(decision.request.estimateBytes, QWEN_SMALL_ESTIMATE);
  assert.equal(decision.request.estimateBasis, MODEL_INSTALL_ESTIMATE_BASIS.catalog);
  assert.equal(decision.request.estimateApproximate, true);
  assert.equal(decision.request.inFlightAdmittedBytes, 0);
  assert.equal(decision.request.evaluatedBytes, QWEN_SMALL_ESTIMATE);
  assert.equal(decision.usage.measured, true);
  assert.equal(decision.usage.categoryUsedBytes, 1 * GIB);
  assert.equal(decision.usage.remainingToCapBytes, CAP - 1 * GIB);
  assert.equal(decision.usage.overCapBytes, 0);
  assert.equal(decision.limits.capBytes, CAP);
  assert.equal(decision.limits.reservedBytes, RESERVED);
  assert.equal(decision.limits.minFreeBytes, 80 * GIB);
  assert.equal(decision.limits.admissionBlockAtOrAbove, 'warn');
  assert.equal(decision.snapshot.freeBytes, 500 * GIB);
  assert.equal(decision.snapshot.pressure, 'ok');
  assert.equal(decision.inventory.source, 'supplied');
  assert.equal(decision.inventory.measured, true);
  assert.equal(decision.evaluation.allowed, true);
  assert.equal(decision.evaluation.requestedBytes, QWEN_SMALL_ESTIMATE);
  assert.equal(decision.evaluation.projectedCategoryBytes, 1 * GIB + QWEN_SMALL_ESTIMATE);
  assert.equal(decision.checkedAt, new Date(FIXED_NOW).toISOString());
  assert.equal(decision.route, 'POST /api/v1/settings/models/install');
  assert.equal(decision.source, 'marketplace');
  assert.equal(decision.model, 'qwen2.5:0.5b');
  assert.deepEqual(Object.keys(buildModelInstallRefusalBody({ ...decision, allowed: false, code: 'x', message: 'm' })).sort(), ['code', 'details', 'error']);
  assert.throws(() => buildModelInstallRefusalBody(decision), /requires a refused decision/);

  // In-flight admitted estimates are added to the projected growth.
  const withInFlight = await preflightCurated(gate, 'qwen2.5:0.5b', { inFlightBytes: 29 * GIB });
  assert.equal(withInFlight.allowed, false);
  assert.equal(withInFlight.status, 409);
  assert.equal(withInFlight.code, STORAGE_RUNTIME_ADMISSION_CODES.blocked);
  assert.deepEqual(withInFlight.reasons, ['category-cap']);
  assert.equal(withInFlight.request.inFlightAdmittedBytes, 29 * GIB);
  assert.equal(withInFlight.request.evaluatedBytes, 29 * GIB + QWEN_SMALL_ESTIMATE);
  assert.equal(withInFlight.evaluation.requestedBytes, 29 * GIB + QWEN_SMALL_ESTIMATE);

  // Unsafe/ignored in-flight values can never widen admission.
  for (const bad of [NaN, -1, 1.5, Infinity, undefined, null, '100']) {
    const d = await preflightCurated(gate, 'qwen2.5:0.5b', { inFlightBytes: bad });
    assert.equal(d.allowed, true, `inFlightBytes=${String(bad)} is ignored`);
    assert.equal(d.request.inFlightAdmittedBytes, 0);
  }
});

// ===========================================================================
// 3. Gate: policy denials with fixed 409 shape
// ===========================================================================
test('W869 gate: category-cap (already over cap and growth crossing the cap), pressure and min-free-floor deny with a fixed 409 blocked decision', async () => {
  const overCap = await preflightCurated(makeGate({ inventory: inventoryOf(35 * GIB) }));
  assert.equal(overCap.allowed, false);
  assert.equal(overCap.decision, 'blocked');
  assert.equal(overCap.status, 409);
  assert.equal(overCap.code, 'storage_admission/blocked');
  assert.deepEqual(overCap.reasons, ['category-cap']);
  assert.equal(overCap.usage.measured, true);
  assert.equal(overCap.usage.categoryUsedBytes, 35 * GIB);
  assert.equal(overCap.usage.overCapBytes, 5 * GIB);
  assert.equal(overCap.usage.remainingToCapBytes, 0);
  assert.equal(overCap.evaluation.allowed, false);
  assert.equal(overCap.evaluation.projectedCategoryBytes, 35 * GIB + QWEN_SMALL_ESTIMATE);
  assert.match(overCap.message, /category-cap/);
  assert.match(overCap.message, /Nothing was downloaded or started\./);
  assert.equal(overCap.reservation, false);
  assert.equal(overCap.sideEffects, false);
  const refusalBody = buildModelInstallRefusalBody(overCap);
  assert.equal(refusalBody.error, overCap.message);
  assert.equal(refusalBody.code, 'storage_admission/blocked');
  assert.equal(refusalBody.details, overCap);

  // Just under the cap: a curated request whose estimate crosses the cap is denied.
  const nearlyFull = CAP - Math.floor(QWEN_SMALL_ESTIMATE / 2);
  const crossing = await preflightCurated(makeGate({ inventory: inventoryOf(nearlyFull) }));
  assert.equal(crossing.allowed, false);
  assert.equal(crossing.status, 409);
  assert.deepEqual(crossing.reasons, ['category-cap']);
  assert.equal(crossing.usage.remainingToCapBytes < crossing.request.estimateBytes, true);

  // Pressure warn at 130 GiB free (warn threshold 140 GiB): usage is well under cap.
  const pressureWarn = await preflightCurated(makeGate({ snap: snapshot(130), inventory: inventoryOf(1 * GIB) }));
  assert.equal(pressureWarn.allowed, false);
  assert.equal(pressureWarn.status, 409);
  assert.equal(pressureWarn.code, 'storage_admission/blocked');
  assert.deepEqual(pressureWarn.reasons, ['pressure-warn']);
  assert.equal(pressureWarn.snapshot.pressure, 'warn');
  assert.equal(pressureWarn.usage.overCapBytes, 0);

  // Emergency pressure also names the absolute min-free floor when both fire.
  const emergency = await preflightCurated(makeGate({ snap: snapshot(30), inventory: inventoryOf(1 * GIB) }));
  assert.equal(emergency.allowed, false);
  assert.equal(emergency.status, 409);
  assert.ok(emergency.reasons.includes('pressure-emergency'), JSON.stringify(emergency.reasons));
  assert.ok(emergency.reasons.includes('min-free-floor'), JSON.stringify(emergency.reasons));

  // Isolated min-free-floor: pressure is still ok (110 > warn 100) but the
  // projected free space after the legacy policy-reserve estimate falls below
  // minFreeBytes (110 - 15 = 95 < 105). A small curated estimate still fits.
  const floorPolicy = makePolicy({ minFreeBytes: 105 * GIB, warnFreeBytes: 100 * GIB, criticalFreeBytes: 80 * GIB, emergencyFreeBytes: 40 * GIB });
  const floorGate = makeGate({ policy: floorPolicy, snap: snapshot(110), inventory: inventoryOf(1 * GIB) });
  const floorLegacy = await preflightLegacy(floorGate);
  assert.equal(floorLegacy.allowed, false);
  assert.equal(floorLegacy.status, 409);
  assert.deepEqual(floorLegacy.reasons, ['min-free-floor']);
  assert.equal(floorLegacy.request.estimateBytes, 15 * GIB);
  assert.equal(floorLegacy.evaluation.projectedFreeBytes, 95 * GIB);
  assert.equal(floorLegacy.snapshot.pressure, 'ok');
  const floorCurated = await preflightCurated(floorGate);
  assert.equal(floorCurated.allowed, true);
  assert.equal(floorCurated.evaluation.projectedFreeBytes, 110 * GIB - QWEN_SMALL_ESTIMATE);
});

// ===========================================================================
// 4. Gate: fail-closed 503 codes
// ===========================================================================
test('W869 gate: missing/unmeasured usage, scanner failures, config problems and snapshot failures all fail closed with fixed 503 codes', async () => {
  // scan disabled and no explicit inventory -> none -> unmeasured.
  const none = await preflightCurated(makeGate({ inventory: null, scan: false }));
  assert.equal(none.allowed, false);
  assert.equal(none.status, 503);
  assert.equal(none.code, 'storage_admission/usage_unmeasured');
  assert.equal(none.reasons[0], 'category-usage-unmeasured');
  assert.ok(none.reasons.includes('invalid-category-usage'));
  assert.equal(none.usage.measured, false);
  assert.equal(none.usage.categoryUsedBytes, null);
  assert.equal(none.inventory.source, 'none');
  assert.equal(none.inventory.measured, false);
  assert.equal(none.evaluation.allowed, false);
  assert.equal(none.reservation, false);
  assert.match(none.message, /could not be measured/);

  // A scanner whose policy root is missing reports the category unmeasured.
  const missingRoot = await preflightCurated(makeGate({ inventory: null }));
  assert.equal(missingRoot.allowed, false);
  assert.equal(missingRoot.status, 503);
  assert.equal(missingRoot.code, 'storage_admission/usage_unmeasured');
  assert.equal(missingRoot.inventory.source, 'scanner');
  assert.equal(missingRoot.inventory.measured, false);

  // Explicit inventory claiming unmeasured / a throwing inventory function.
  const flaggedUnmeasured = await preflightCurated(makeGate({ inventory: inventoryOf(5 * GIB, false) }));
  assert.equal(flaggedUnmeasured.code, 'storage_admission/usage_unmeasured');
  assert.equal(flaggedUnmeasured.allowed, false);
  assert.equal(flaggedUnmeasured.usage.measured, false);
  const inventoryThrows = await preflightCurated(makeGate({ inventory: () => { throw new Error('secret /Users/owner/inventory'); } }));
  assert.equal(inventoryThrows.code, 'storage_admission/usage_unmeasured');
  assert.equal(inventoryThrows.allowed, false);
  assert.equal(JSON.stringify(inventoryThrows).includes('/Users/owner/inventory'), false);

  // Scanner throws (injected duration clock fails) -> scanner-failed -> unmeasured.
  const scannerThrows = await preflightCurated(makeGate({
    inventory: null,
    scan: { clock: () => { throw new Error('clock exploded /Users/owner/secret-clock'); } },
  }));
  assert.equal(scannerThrows.allowed, false);
  assert.equal(scannerThrows.status, 503);
  assert.equal(scannerThrows.code, 'storage_admission/usage_unmeasured');
  assert.equal(scannerThrows.inventory.source, 'scanner-failed');
  assert.equal(scannerThrows.inventory.measured, false);
  assert.equal(JSON.stringify(scannerThrows).includes('/Users/owner/secret-clock'), false);

  // Config problems: invalid policy, unknown device, missing model category,
  // a throwing policy reader and a nonexistent policy path.
  const invalidPolicy = await preflightCurated(makeGate({ policy: { devices: {} } }));
  const unknownDevice = await preflightCurated(makeGate({ deviceId: 'no-such-device' }));
  const noCategory = await preflightCurated(makeGate({ policy: makePolicy({ includeModels: false }) }));
  const policyThrows = await preflightCurated(makeGate({ policy: () => { throw new Error('policy missing /Users/owner/secret-policy'); } }));
  const noPolicyFile = createStorageRuntimeAdmission({
    policyPath: join(tmpdir(), 'w869-no-such-policy-file.json'), snapshot: snapshot(500), inventory: inventoryOf(1 * GIB),
  });
  const policyFileMissing = await preflightCurated(noPolicyFile);
  for (const [label, decision] of Object.entries({ invalidPolicy, unknownDevice, noCategory, policyThrows, policyFileMissing })) {
    assert.equal(decision.allowed, false, label);
    assert.equal(decision.status, 503, label);
    assert.equal(decision.code, 'storage_admission/config_unavailable', label);
    assert.deepEqual(decision.reasons, ['config-unavailable'], label);
    assert.match(decision.message, /policy is unavailable/);
    assert.equal(JSON.stringify(decision).includes('/Users/owner/secret-policy'), false, label);
  }

  // Snapshot failures never leak raw errors and never allow.
  const snapshotThrows = await preflightCurated(makeGate({ snap: () => { throw new Error('statfs failed /Users/owner/secret-snapshot'); } }));
  const snapshotInvalid = await preflightCurated(makeGate({ snap: { totalBytes: 100, freeBytes: 200 } }));
  for (const decision of [snapshotThrows, snapshotInvalid]) {
    assert.equal(decision.allowed, false);
    assert.equal(decision.status, 503);
    assert.equal(decision.code, 'storage_admission/snapshot_unavailable');
    assert.deepEqual(decision.reasons, ['snapshot-unavailable']);
    assert.match(decision.message, /snapshot is unavailable/);
    assert.equal(JSON.stringify(decision).includes('/Users/owner/secret-snapshot'), false);
  }

  // A marketplace request without its server-side catalog entry fails closed.
  const missingEntry = await makeGate().preflightModelInstall({ source: 'marketplace', model: 'qwen2.5:0.5b' });
  assert.equal(missingEntry.allowed, false);
  assert.equal(missingEntry.status, 503);
  assert.deepEqual(missingEntry.reasons, ['estimate-unavailable']);
});

// ===========================================================================
// 5. Gate: real bounded scanner against a synthetic temp root (no writes)
// ===========================================================================
test('W869 gate: bounded scanner measurement of a synthetic temp model root is enforced read-only, and a truncated scan stays unmeasured/fail-closed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w869-scanner-'));
  try {
    const modelRoot = join(dir, 'models');
    mkdirSync(modelRoot);
    writeFileSync(join(modelRoot, 'weights.gguf'), Buffer.alloc(4096, 7));
    const before = treeFingerprint(modelRoot);
    const scan = { limits: { maxDurationMs: 2000, maxEntriesPerCategory: 100, maxEntriesTotal: 200, maxDepth: 4 } };

    // Measured usage 4096 B against a 2048 B cap -> category-cap via real scanner.
    const tinyCapPolicy = makePolicy({ capBytes: 2048, reservedBytes: 0, modelRoots: [modelRoot] });
    const over = await preflightCurated(makeGate({ policy: tinyCapPolicy, inventory: null, scan }));
    assert.equal(over.allowed, false);
    assert.equal(over.status, 409);
    assert.equal(over.code, 'storage_admission/blocked');
    assert.ok(over.reasons.includes('category-cap'));
    assert.equal(over.usage.measured, true);
    assert.equal(over.usage.categoryUsedBytes, 4096);
    assert.equal(over.inventory.source, 'scanner');
    assert.equal(over.inventory.measured, true);
    assert.equal(over.inventory.name, 'storageInventoryScanner');
    assert.equal(over.inventory.truncated, false);
    assert.deepEqual(treeFingerprint(modelRoot), before, 'gate scan must not modify the scanned tree');

    // Same measurement against a normal cap -> allowed, still from the scanner.
    const normalPolicy = makePolicy({ modelRoots: [modelRoot] });
    const allowed = await preflightCurated(makeGate({ policy: normalPolicy, inventory: null, scan }));
    assert.equal(allowed.allowed, true);
    assert.equal(allowed.usage.categoryUsedBytes, 4096);
    assert.equal(allowed.inventory.source, 'scanner');
    assert.equal(allowed.request.estimateBytes, QWEN_SMALL_ESTIMATE);
    assert.deepEqual(treeFingerprint(modelRoot), before, 'allowed preflight is also read-only');

    // A depth-truncated scan (nested file under maxDepth:0) is unmeasured -> fail closed.
    mkdirSync(join(modelRoot, 'nested'));
    writeFileSync(join(modelRoot, 'nested', 'blob.bin'), Buffer.alloc(2048, 3));
    const beforeTruncated = treeFingerprint(modelRoot);
    const truncated = await preflightCurated(makeGate({
      policy: normalPolicy, inventory: null, scan: { limits: { maxDepth: 0, maxDurationMs: 2000 } },
    }));
    assert.equal(truncated.allowed, false);
    assert.equal(truncated.status, 503);
    assert.equal(truncated.code, 'storage_admission/usage_unmeasured');
    assert.equal(truncated.inventory.source, 'scanner');
    assert.equal(truncated.inventory.measured, false);
    assert.equal(truncated.inventory.truncated, true);
    assert.ok(truncated.reasons.includes('category-usage-unmeasured'));
    assert.deepEqual(treeFingerprint(modelRoot), beforeTruncated, 'truncated scan changed nothing');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// 6. Curated route: blocked no job/no spawn/no file change, allowed after release
// ===========================================================================
test('W869 route curated: over-cap install returns fixed 409 with no spawn, no job and no model-storage write; the same request succeeds with the unchanged 202 contract once measured usage is within policy', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w869-curated-route-'));
  const modelRoot = join(dir, 'synthetic-model-store');
  mkdirSync(modelRoot);
  writeFileSync(join(modelRoot, 'existing.gguf'), Buffer.alloc(8192, 5));
  const treeBefore = treeFingerprint(modelRoot);
  const inventory = inventoryOf(35 * GIB);
  const runtime = bootApp({ dir, policy: makePolicy({ modelRoots: [modelRoot] }), inventory });
  try {
    const blocked = await post(runtime.app, '/api/v1/settings/models/install', { name: 'qwen2.5:0.5b' });
    assert.equal(blocked.status, 409, blocked.text);
    assert.deepEqual(Object.keys(blocked.body).sort(), ['code', 'details', 'error']);
    assert.equal(blocked.body.code, 'storage_admission/blocked');
    assert.match(blocked.body.error, /storage admission/i);
    assert.match(blocked.body.error, /category-cap/);
    assert.match(blocked.body.error, /Nothing was downloaded or started\./);
    assert.equal(blocked.body.jobId, undefined, 'a blocked install allocates no job');
    assert.equal(blocked.body.job, undefined);
    const d = blocked.body.details;
    assert.equal(d.allowed, false);
    assert.equal(d.decision, 'blocked');
    assert.equal(d.status, 409);
    assert.equal(d.code, 'storage_admission/blocked');
    assert.equal(d.schema, STORAGE_RUNTIME_ADMISSION_SCHEMA);
    assert.equal(d.enforced, true);
    assert.equal(d.reservation, false);
    assert.equal(d.sideEffects, false);
    assert.equal(d.deletionPerformed, false);
    assert.equal(d.route, 'POST /api/v1/settings/models/install');
    assert.equal(d.source, 'marketplace');
    assert.equal(d.model, 'qwen2.5:0.5b');
    assert.equal(d.category, 'local-ai-models');
    assert.deepEqual(d.reasons, ['category-cap']);
    assert.equal(d.request.estimateBytes, QWEN_SMALL_ESTIMATE);
    assert.equal(d.request.estimateBasis, 'catalog-approximate-disk-requirement');
    assert.equal(d.request.estimateApproximate, true);
    assert.equal(d.request.inFlightAdmittedBytes, 0);
    assert.equal(d.request.evaluatedBytes, QWEN_SMALL_ESTIMATE);
    assert.equal(d.usage.measured, true);
    assert.equal(d.usage.categoryUsedBytes, 35 * GIB);
    assert.equal(d.usage.overCapBytes, 5 * GIB);
    assert.equal(d.limits.capBytes, CAP);
    assert.equal(d.limits.reservedBytes, RESERVED);
    assert.equal(d.snapshot.pressure, 'ok');
    assert.equal(d.inventory.source, 'supplied');
    assert.equal(d.evaluation.allowed, false);
    assert.equal(d.evaluation.reasons[0], 'category-cap');
    assert.equal(d.checkedAt, new Date(FIXED_NOW).toISOString());
    assert.equal(JSON.stringify(blocked.body).includes(modelRoot), false, 'refusal never contains a filesystem path');
    assert.equal(JSON.stringify(blocked.body).includes(tmpdir()), false, 'refusal never contains a temp path');

    // No spawn on either path; no running job; no model files touched.
    assert.equal(runtime.marketplaceSpawn.spawns.length, 0, 'blocked curated install never reaches the spawn seam');
    assert.equal(runtime.legacySpawn.spawns.length, 0);
    assert.deepEqual(treeFingerprint(modelRoot), treeBefore, 'blocked install wrote nothing into model storage');
    const view = await get(runtime.app, '/api/v1/settings/models');
    assert.equal(view.status, 200, view.text);
    const market = view.body.marketplace.find((m) => m.name === 'qwen2.5:0.5b');
    assert.equal(market.installState, 'idle', 'no running job was allocated');
    assert.equal(market.jobId, null);
    assert.deepEqual(view.body.jobs.filter((j) => j.name === 'qwen2.5:0.5b'), []);
    assert.equal(runtime.db.prepare("SELECT COUNT(*) AS c FROM models WHERE source = 'ollama'").get().c, 0, 'blocked request inserted no model row');

    // One bounded, content-free refusal audit row owned by the local owner.
    let audits = storageRefusalAuditRows(runtime.db);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, 'storage_admission.model_install_blocked');
    assert.equal(audits[0].ts, new Date(FIXED_NOW).toISOString());
    assert.equal(audits[0].user_id, runtime.bootstrap.owner.id);
    assert.equal(audits[0].payload.schema, STORAGE_RUNTIME_ADMISSION_SCHEMA);
    assert.equal(audits[0].payload.code, 'storage_admission/blocked');
    assert.equal(audits[0].payload.route, 'POST /api/v1/settings/models/install');
    assert.equal(audits[0].payload.source, 'marketplace');
    assert.equal(audits[0].payload.model, 'qwen2.5:0.5b');
    assert.equal(audits[0].payload.category, 'local-ai-models');
    assert.deepEqual(audits[0].payload.reasons, ['category-cap']);
    assert.equal(audits[0].payload.estimateBytes, QWEN_SMALL_ESTIMATE);
    assert.equal(audits[0].payload.estimateBasis, 'catalog-approximate-disk-requirement');
    assert.equal(audits[0].payload.estimateApproximate, true);
    assert.equal(audits[0].payload.categoryUsageMeasured, true);
    assert.equal(audits[0].payload.categoryUsedBytes, 35 * GIB);
    assert.equal(audits[0].payload.capBytes, CAP);
    assert.equal(audits[0].payload.pressure, 'ok');
    assert.equal(audits[0].payload.checkedAt, new Date(FIXED_NOW).toISOString());
    assert.ok(audits[0].payload_json.length < 2000, 'refusal audit payload is bounded');
    assert.equal(audits[0].payload_json.includes(modelRoot), false, 'audit payload contains no path');

    // Storage state recovers (e.g. after an owner cleanup elsewhere): the same
    // request is now admitted and keeps the unchanged 202 contract.
    inventory.categories['local-ai-models'].bytes = 1 * GIB;
    const allowed = await post(runtime.app, '/api/v1/settings/models/install', { name: 'qwen2.5:0.5b' });
    assert.equal(allowed.status, 202, allowed.text);
    assert.deepEqual(Object.keys(allowed.body).sort(), ['command', 'jobId', 'name', 'status']);
    assert.equal(allowed.body.name, 'qwen2.5:0.5b');
    assert.equal(allowed.body.status, 'running');
    assert.equal(allowed.body.command, 'ollama pull qwen2.5:0.5b');
    assert.ok(allowed.body.jobId);
    assert.equal(runtime.marketplaceSpawn.spawns.length, 1);
    assert.deepEqual(runtime.marketplaceSpawn.spawns[0].args, ['pull', 'qwen2.5:0.5b']);
    assert.equal(runtime.legacySpawn.spawns.length, 0);
    const running = await get(runtime.app, `/api/v1/models/install/${allowed.body.jobId}`);
    assert.equal(running.status, 200);
    assert.equal(running.body.status, 'running');
    assert.equal(running.body.percent, 0);
    runtime.marketplaceSpawn.spawns[0].child.stdout.emit('data', Buffer.from('pulling abc 45%\r'));
    assert.equal((await get(runtime.app, `/api/v1/models/install/${allowed.body.jobId}`)).body.percent, 45);
    runtime.marketplaceSpawn.spawns[0].child.emit('close', 0);
    const done = await get(runtime.app, `/api/v1/models/install/${allowed.body.jobId}`);
    assert.equal(done.body.status, 'done');
    assert.equal(done.body.percent, 100);
    audits = storageRefusalAuditRows(runtime.db);
    assert.equal(audits.length, 1, 'an allowed install adds no refusal row');
    assert.deepEqual(treeFingerprint(modelRoot), treeBefore, 'the fake spawn wrote nothing into the synthetic model store');
  } finally {
    await closeApp(runtime);
  }
});

// ===========================================================================
// 7. Curated route: 503 fail-closed behaviours + validation precedence
// ===========================================================================
test('W869 route curated: pressure 409 and unmeasured/scanner/broken-config/snapshot 503 refusals block before any spawn or job, and invalid names keep their 400 with no storage work', async () => {
  // Pressure warn (130 GiB free vs 140 GiB warn threshold).
  {
    const rt = bootApp({ snap: snapshot(130) });
    try {
      const res = await post(rt.app, '/api/v1/settings/models/install', { name: 'qwen2.5:0.5b' });
      assert.equal(res.status, 409, res.text);
      assert.equal(res.body.code, 'storage_admission/blocked');
      assert.deepEqual(res.body.details.reasons, ['pressure-warn']);
      assert.equal(res.body.details.snapshot.pressure, 'warn');
      assert.equal(rt.marketplaceSpawn.spawns.length, 0);
      assert.equal(rt.legacySpawn.spawns.length, 0);
      const view = await get(rt.app, '/api/v1/settings/models');
      assert.deepEqual(view.body.jobs, []);
      assert.equal(storageRefusalAuditRows(rt.db).length, 1);
      assert.equal(storageRefusalAuditRows(rt.db)[0].payload.pressure, 'warn');
    } finally { await closeApp(rt); }
  }

  // Scan disabled + no inventory -> usage_unmeasured 503.
  {
    const rt = bootApp({ inventory: null, scan: false });
    try {
      const res = await post(rt.app, '/api/v1/settings/models/install', { name: 'qwen2.5:0.5b' });
      assert.equal(res.status, 503, res.text);
      assert.equal(res.body.code, 'storage_admission/usage_unmeasured');
      assert.equal(res.body.details.reasons[0], 'category-usage-unmeasured');
      assert.equal(res.body.details.inventory.source, 'none');
      assert.equal(res.body.details.usage.measured, false);
      assert.equal(res.body.details.usage.categoryUsedBytes, null);
      assert.equal(res.body.jobId, undefined);
      assert.equal(rt.marketplaceSpawn.spawns.length, 0);
      assert.deepEqual((await get(rt.app, '/api/v1/settings/models')).body.jobs, []);
      const audits = storageRefusalAuditRows(rt.db);
      assert.equal(audits.length, 1);
      assert.equal(audits[0].payload.code, 'storage_admission/usage_unmeasured');
      assert.equal(audits[0].payload.categoryUsageMeasured, false);
    } finally { await closeApp(rt); }
  }

  // Scanner throws -> scanner-failed -> usage_unmeasured 503; no raw error leak.
  {
    const rt = bootApp({
      inventory: null,
      scan: { clock: () => { throw new Error('w869 scanner clock failure /Users/secret-sentinel'); } },
    });
    try {
      const res = await post(rt.app, '/api/v1/settings/models/install', { name: 'qwen2.5:0.5b' });
      assert.equal(res.status, 503, res.text);
      assert.equal(res.body.code, 'storage_admission/usage_unmeasured');
      assert.equal(res.body.details.inventory.source, 'scanner-failed');
      assert.equal(res.body.details.usage.measured, false);
      assert.equal(res.text.includes('/Users/secret-sentinel'), false, 'raw scanner error text is never echoed');
      assert.equal(rt.marketplaceSpawn.spawns.length, 0);
      assert.equal(storageRefusalAuditRows(rt.db).length, 1);
    } finally { await closeApp(rt); }
  }

  // Policy without the local-ai-models category -> config_unavailable 503.
  {
    const rt = bootApp({ policy: makePolicy({ includeModels: false }) });
    try {
      const res = await post(rt.app, '/api/v1/settings/models/install', { name: 'qwen2.5:0.5b' });
      assert.equal(res.status, 503, res.text);
      assert.equal(res.body.code, 'storage_admission/config_unavailable');
      assert.deepEqual(res.body.details.reasons, ['config-unavailable']);
      assert.equal(rt.marketplaceSpawn.spawns.length, 0);
      assert.deepEqual((await get(rt.app, '/api/v1/settings/models')).body.jobs, []);
      assert.equal(storageRefusalAuditRows(rt.db).length, 1);
    } finally { await closeApp(rt); }
  }

  // Snapshot read throws with a sensitive-looking message -> snapshot_unavailable 503, no leak.
  {
    const rt = bootApp({ snap: () => { throw new Error('w869 statfs failure /Users/secret-snapshot'); } });
    try {
      const res = await post(rt.app, '/api/v1/settings/models/install', { name: 'qwen2.5:0.5b' });
      assert.equal(res.status, 503, res.text);
      assert.equal(res.body.code, 'storage_admission/snapshot_unavailable');
      assert.equal(res.text.includes('/Users/secret-snapshot'), false);
      assert.equal(rt.marketplaceSpawn.spawns.length, 0);
      assert.equal(storageRefusalAuditRows(rt.db).length, 1);
    } finally { await closeApp(rt); }
  }

  // Validation precedence: even with storage blocked, a non-allowlisted name
  // keeps its normal 400 and never reaches storage admission or spawn.
  {
    const rt = bootApp({ inventory: inventoryOf(35 * GIB) });
    try {
      const res = await post(rt.app, '/api/v1/settings/models/install', { name: 'hf.co/evil/not-curated:latest' });
      assert.equal(res.status, 400, res.text);
      assert.equal(res.body.code, 'models/not-allowlisted');
      assert.equal(res.body.jobId, undefined);
      assert.equal(rt.marketplaceSpawn.spawns.length, 0);
      assert.equal(storageRefusalAuditRows(rt.db).length, 0, 'non-allowlisted names never reach the storage gate');
      assert.equal((await get(rt.app, '/api/v1/settings/models')).body.jobs.length, 0);
    } finally { await closeApp(rt); }
  }
});

// ===========================================================================
// 8. Legacy HuggingFace route: unknown-size headroom policy + contract
// ===========================================================================
test('W869 route legacy: over-cap and headroom-exhausted HuggingFace pulls return 409 with no job/spawn; a healthy pull keeps the 202 {jobId, command} contract', async () => {
  // Over cap (35 GiB > 30 GiB).
  {
    const inventory = inventoryOf(35 * GIB);
    const rt = bootApp({ inventory });
    try {
      const res = await post(rt.app, '/api/v1/models/install', { identifier: 'w353/model-fixture' });
      assert.equal(res.status, 409, res.text);
      assert.equal(res.body.code, 'storage_admission/blocked');
      assert.equal(res.body.jobId, undefined, 'blocked legacy install allocates no job');
      const d = res.body.details;
      assert.equal(d.route, 'POST /api/v1/models/install');
      assert.equal(d.source, 'huggingface');
      assert.equal(d.model, 'hf.co/w353/model-fixture');
      assert.equal(d.category, 'local-ai-models');
      assert.deepEqual(d.reasons, ['category-cap']);
      assert.equal(d.request.estimateBytes, 15 * GIB, 'unknown size -> policy unreserved headroom reserve (cap 30 GiB - reserved 15 GiB)');
      assert.equal(d.request.estimateBasis, 'policy-unreserved-headroom-reserve');
      assert.equal(d.request.estimateApproximate, true);
      assert.equal(d.request.unknownSizeFallback, true);
      assert.equal(d.request.evaluatedBytes, 15 * GIB);
      assert.equal(d.request.inFlightAdmittedBytes, 0);
      assert.equal(d.usage.categoryUsedBytes, 35 * GIB);
      assert.equal(d.limits.reservedBytes, RESERVED);
      assert.equal(d.evaluation.projectedCategoryBytes, 35 * GIB + 15 * GIB);
      assert.equal(d.checkedAt, new Date(FIXED_NOW).toISOString());
      assert.equal(rt.legacySpawn.spawns.length, 0, 'blocked legacy install never spawns');
      assert.equal(rt.marketplaceSpawn.spawns.length, 0);
      const audits = storageRefusalAuditRows(rt.db);
      assert.equal(audits.length, 1);
      assert.equal(audits[0].payload.route, 'POST /api/v1/models/install');
      assert.equal(audits[0].payload.source, 'huggingface');
      assert.equal(audits[0].payload.estimateBasis, 'policy-unreserved-headroom-reserve');
      assert.equal(audits[0].payload.inFlightAdmittedBytes, 0);

      // Recovery: the blocked attempt allocated no job slot, so the same
      // request succeeds once measured usage is within the headroom reserve.
      inventory.categories['local-ai-models'].bytes = 1 * GIB;
      const allowed = await post(rt.app, '/api/v1/models/install', { identifier: 'w353/model-fixture' });
      assert.equal(allowed.status, 202, allowed.text);
      assert.deepEqual(Object.keys(allowed.body).sort(), ['command', 'jobId']);
      assert.equal(allowed.body.command, 'ollama pull hf.co/w353/model-fixture');
      assert.ok(allowed.body.jobId);
      assert.equal(rt.legacySpawn.spawns.length, 1);
      assert.deepEqual(rt.legacySpawn.spawns[0].args, ['pull', 'hf.co/w353/model-fixture']);
      assert.equal(rt.marketplaceSpawn.spawns.length, 0, 'legacy route uses its own injected spawn seam only');
      const running = await get(rt.app, `/api/v1/models/install/${allowed.body.jobId}`);
      assert.equal(running.status, 200);
      assert.equal(running.body.status, 'running');
      rt.legacySpawn.spawns[0].child.stdout.emit('data', Buffer.from('pulling a1b2 60%\r'));
      assert.equal((await get(rt.app, `/api/v1/models/install/${allowed.body.jobId}`)).body.percent, 60);
      rt.legacySpawn.spawns[0].child.emit('close', 0);
      const done = await get(rt.app, `/api/v1/models/install/${allowed.body.jobId}`);
      assert.equal(done.body.status, 'done');
      assert.equal(done.body.percent, 100);
      assert.equal(storageRefusalAuditRows(rt.db).length, 1, 'allowed legacy install adds no refusal row');
    } finally { await closeApp(rt); }
  }

  // Within cap but above the reserved baseline (20 GiB used): unknown-size
  // pull needs used + (cap - reserved) <= cap, i.e. usage must be <= reserved.
  {
    const rt = bootApp({ inventory: inventoryOf(20 * GIB) });
    try {
      const res = await post(rt.app, '/api/v1/models/install', { identifier: 'w353/model-fixture' });
      assert.equal(res.status, 409, res.text);
      assert.equal(res.body.code, 'storage_admission/blocked');
      assert.deepEqual(res.body.details.reasons, ['category-cap']);
      assert.equal(res.body.details.request.estimateBytes, 15 * GIB);
      assert.equal(res.body.details.usage.categoryUsedBytes, 20 * GIB);
      assert.equal(rt.legacySpawn.spawns.length, 0);
      // A curated model with a known small estimate still fits the same headroom.
      const curated = await post(rt.app, '/api/v1/settings/models/install', { name: 'qwen2.5:0.5b' });
      assert.equal(curated.status, 202, curated.text);
      assert.equal(rt.marketplaceSpawn.spawns.length, 1);
    } finally { await closeApp(rt); }
  }

  // Invalid identifier keeps its 400 before any storage evaluation/audit/spawn.
  {
    const rt = bootApp({ inventory: inventoryOf(35 * GIB) });
    try {
      const bad = await post(rt.app, '/api/v1/models/install', { identifier: 'not a valid identifier' });
      assert.equal(bad.status, 400);
      assert.match(bad.body.error, /publisher\/repo/);
      assert.equal(bad.body.jobId, undefined);
      assert.equal(rt.legacySpawn.spawns.length, 0);
      assert.equal(rt.marketplaceSpawn.spawns.length, 0);
      assert.equal(storageRefusalAuditRows(rt.db).length, 0);
    } finally { await closeApp(rt); }
  }
});

// ===========================================================================
// 9. Concurrent in-flight admitted estimate accounting
// ===========================================================================
test('W869 route concurrency: an in-flight admitted estimate blocks a second concurrent install that would fit on storage alone, and is released when the first job finishes', async () => {
  // cap 30 GiB, reserved 15 GiB; measured usage 29,506 MiB.
  // first qwen2.5:0.5b estimate 525 MiB -> 30,031 MiB <= 30,720 MiB (allowed)
  // second qwen2.5:1.5b estimate 1,114 MiB:
  //   without in-flight: 29,506 + 1,114 = 30,620 MiB <= 30,720 (would fit)
  //   with in-flight:    29,506 + 1,114 + 525 = 31,145 MiB > 30,720 (blocked)
  const usageBytes = 29506 * MIB;
  const rt = bootApp({ inventory: inventoryOf(usageBytes) });
  try {
    const first = await post(rt.app, '/api/v1/settings/models/install', { name: 'qwen2.5:0.5b' });
    assert.equal(first.status, 202, first.text);
    assert.equal(rt.marketplaceSpawn.spawns.length, 1);
    assert.equal(QWEN_SMALL_ESTIMATE, 525 * MIB);
    assert.equal(QWEN_MEDIUM_ESTIMATE, 1114 * MIB);
    assert.ok(usageBytes + QWEN_MEDIUM_ESTIMATE <= CAP, 'second estimate fits on measured usage alone');
    assert.ok(usageBytes + QWEN_SMALL_ESTIMATE + QWEN_MEDIUM_ESTIMATE > CAP, 'first in-flight estimate pushes it over the cap');

    const second = await post(rt.app, '/api/v1/settings/models/install', { name: 'qwen2.5:1.5b' });
    assert.equal(second.status, 409, second.text);
    assert.equal(second.body.code, 'storage_admission/blocked');
    assert.deepEqual(second.body.details.reasons, ['category-cap']);
    assert.equal(second.body.details.request.estimateBytes, QWEN_MEDIUM_ESTIMATE);
    assert.equal(second.body.details.request.inFlightAdmittedBytes, QWEN_SMALL_ESTIMATE);
    assert.equal(second.body.details.request.evaluatedBytes, QWEN_SMALL_ESTIMATE + QWEN_MEDIUM_ESTIMATE);
    assert.equal(second.body.details.evaluation.projectedCategoryBytes, usageBytes + QWEN_SMALL_ESTIMATE + QWEN_MEDIUM_ESTIMATE);
    assert.equal(second.body.jobId, undefined);
    assert.equal(rt.marketplaceSpawn.spawns.length, 1, 'the second, blocked install spawned nothing');
    assert.equal(rt.legacySpawn.spawns.length, 0);
    assert.equal(storageRefusalAuditRows(rt.db).length, 1);
    const view = await get(rt.app, '/api/v1/settings/models');
    assert.equal(view.body.jobs.filter((j) => j.name === 'qwen2.5:1.5b').length, 0);
    assert.equal(view.body.jobs.filter((j) => j.name === 'qwen2.5:0.5b' && j.status === 'running').length, 1);

    // Finish the first job: its admitted estimate stops counting.
    rt.marketplaceSpawn.spawns[0].child.emit('close', 0);
    const firstJob = await get(rt.app, `/api/v1/models/install/${first.body.jobId}`);
    assert.equal(firstJob.body.status, 'done');
    const retry = await post(rt.app, '/api/v1/settings/models/install', { name: 'qwen2.5:1.5b' });
    assert.equal(retry.status, 202, retry.text);
    assert.equal(rt.marketplaceSpawn.spawns.length, 2);
    assert.deepEqual(rt.marketplaceSpawn.spawns[1].args, ['pull', 'qwen2.5:1.5b']);
    assert.equal(storageRefusalAuditRows(rt.db).length, 1);
  } finally {
    await closeApp(rt);
  }
});

// ===========================================================================
// 10. Boundary gate precedence: deny still wins before storage work
// ===========================================================================
test('W869 boundary precedence: with storage blocked, a boundary deny rule still returns 403 policy_denied and writes no storage refusal row', async () => {
  const rt = bootApp({ inventory: inventoryOf(35 * GIB), extra: { v7BoundaryFacade: true } });
  try {
    const project = await post(rt.app, '/api/v1/projects', { workspaceId: rt.bootstrap.workspaceId, name: 'W869 boundary precedence' });
    assert.equal(project.status, 201, project.text);
    const rule = await post(rt.app, '/api/v1/v7/policy/rules', {
      effect: 'deny', policyId: 'w869-storage-deny', workspaceId: rt.bootstrap.workspaceId, action: 'execute',
    });
    assert.equal(rule.status, 201, rule.text);
    const boundaryBefore = boundaryAuditRows(rt.db).length;

    const curated = await post(rt.app, '/api/v1/settings/models/install', { name: 'qwen2.5:0.5b' });
    assert.equal(curated.status, 403, curated.text);
    assert.equal(curated.body.code, 'policy_denied');
    assert.equal(curated.body.executionBoundary.kind, 'model_install');
    assert.equal(curated.body.jobId, undefined);
    assert.equal(rt.marketplaceSpawn.spawns.length, 0);
    assert.equal(storageRefusalAuditRows(rt.db).length, 0, 'the boundary deny returns before storage admission');
    assert.equal(boundaryAuditRows(rt.db).length, boundaryBefore + 1);

    const legacy = await post(rt.app, '/api/v1/models/install', { identifier: 'w353/model-fixture' });
    assert.equal(legacy.status, 403, legacy.text);
    assert.equal(legacy.body.code, 'policy_denied');
    assert.equal(legacy.body.executionBoundary.kind, 'model_install');
    assert.equal(legacy.body.jobId, undefined);
    assert.equal(rt.legacySpawn.spawns.length, 0);
    assert.equal(storageRefusalAuditRows(rt.db).length, 0);
    assert.equal(boundaryAuditRows(rt.db).length, boundaryBefore + 2);
  } finally {
    await closeApp(rt);
  }
});

// ===========================================================================
// 11. Auth precedence with the real central gate + loopback test IdP
// ===========================================================================
const AUTH_CLIENT_ID = '1234567890-w869storage.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w869-storage-runtime-test-only-client-secret';
const AUTH_REDIRECT_URI = 'http://127.0.0.1:43198/api/v1/auth/google/callback';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w869-storage-owner', email: 'w869-owner@example.invalid', email_verified: true,
  name: 'W869 Owner', picture: 'https://example.invalid/w869-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w869-storage-second', email: 'w869-second@example.invalid', email_verified: true,
  name: 'W869 Second', picture: 'https://example.invalid/w869-second.png',
});
const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined,
});

async function withAuthEnv(overrides, run) {
  const merged = { ...AUTH_ENV_RESET, ...overrides };
  const saved = {};
  for (const key of Object.keys(merged)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(merged)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim() };
  }
  return null;
}

function withCookie(app, method, path, { cookie, body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return app.request(`http://localhost${path}`, init);
}

async function signIn(app, { params = {} } = {}) {
  const startRes = await withCookie(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, `start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding);
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `test IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session);
  return { cookie: `shall_web_session=${session.value}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w869-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: AUTH_ISSUER, subject, idempotencyKey: key ?? `w869-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w869-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w869_storage_second';
  const userId = 'u_w869_storage_second';
  const workspaceId = 'w_w869_storage_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W869 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w869-second@example.invalid', 'W869 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W869 Second Workspace');
  return { orgId, userId, workspaceId };
}

test('W869 auth precedence: signed-out 401 and signed-in non-owner 403 precede storage refusal with zero spawn/audit; the owner then receives the real 409 refusal', async () => {
  const previousFlag = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET, redirectUri: AUTH_REDIRECT_URI,
      users: [OWNER_USER, SECOND_USER], issuer: AUTH_ISSUER,
    });
  } finally {
    if (previousFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousFlag;
  }
  const dir = mkdtempSync(join(tmpdir(), 'shall-w869-auth-'));
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: AUTH_CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: AUTH_CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: AUTH_REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const rt = bootApp({ dir, inventory: inventoryOf(35 * GIB), extra: { authTestIdp: provider } });
      try {
        await linkIdentity(rt, { subject: OWNER_USER.sub });
        const second = createSecondAccount(rt);
        await linkIdentity(rt, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(rt.app);
        const other = await signIn(rt.app, { params: { test_user: '1' } });

        const calls = [
          ['/api/v1/settings/models/install', { name: 'qwen2.5:0.5b' }],
          ['/api/v1/models/install', { identifier: 'w353/model-fixture' }],
        ];
        // Signed out -> 401 before any storage evaluation, audit row or spawn.
        for (const [path, body] of calls) {
          const res = await withCookie(rt.app, 'POST', path, { body });
          assert.equal(res.status, 401, `${path} signed out: ${await res.clone().text()}`);
          const json = await res.json();
          assert.equal(json.code, 'auth/not-signed-in');
          assert.equal(json.details, undefined, 'auth denial never reaches storage details');
        }
        assert.equal(rt.marketplaceSpawn.spawns.length, 0);
        assert.equal(rt.legacySpawn.spawns.length, 0);
        assert.equal(storageRefusalAuditRows(rt.db).length, 0);
        assert.equal(rt.db.prepare("SELECT COUNT(*) AS c FROM models WHERE source = 'ollama'").get().c, 0);

        // Signed-in second account -> 403 before any storage evaluation.
        for (const [path, body] of calls) {
          const res = await withCookie(rt.app, 'POST', path, { cookie: other.cookie, body });
          assert.equal(res.status, 403, `${path} non-owner: ${await res.clone().text()}`);
          const json = await res.json();
          assert.equal(json.code, 'authz/route-not-wired');
          assert.equal(json.details, undefined);
        }
        assert.equal(rt.marketplaceSpawn.spawns.length, 0);
        assert.equal(rt.legacySpawn.spawns.length, 0);
        assert.equal(storageRefusalAuditRows(rt.db).length, 0);

        // Owner -> passes auth and boundary, then gets the real storage refusal.
        const ownerCurated = await withCookie(rt.app, 'POST', '/api/v1/settings/models/install', { cookie: owner.cookie, body: { name: 'qwen2.5:0.5b' } });
        assert.equal(ownerCurated.status, 409, await ownerCurated.clone().text());
        const curatedJson = await ownerCurated.json();
        assert.equal(curatedJson.code, 'storage_admission/blocked');
        assert.deepEqual(curatedJson.details.reasons, ['category-cap']);
        assert.equal(curatedJson.jobId, undefined);
        const ownerLegacy = await withCookie(rt.app, 'POST', '/api/v1/models/install', { cookie: owner.cookie, body: { identifier: 'w353/model-fixture' } });
        assert.equal(ownerLegacy.status, 409, await ownerLegacy.clone().text());
        const legacyJson = await ownerLegacy.json();
        assert.equal(legacyJson.code, 'storage_admission/blocked');
        assert.deepEqual(legacyJson.details.reasons, ['category-cap']);
        assert.equal(legacyJson.jobId, undefined);
        assert.equal(rt.marketplaceSpawn.spawns.length, 0);
        assert.equal(rt.legacySpawn.spawns.length, 0);
        const audits = storageRefusalAuditRows(rt.db);
        assert.equal(audits.length, 2, 'only the two owner attempts recorded bounded refusals');
        assert.equal(audits[0].payload.route, 'POST /api/v1/settings/models/install');
        assert.equal(audits[1].payload.route, 'POST /api/v1/models/install');
        assert.notEqual(audits[0].user_id, null);
        assert.equal(audits[0].user_id, audits[1].user_id, 'both owner refusals are attributed to the same verified principal');
        assert.equal((await get(rt.app, '/api/v1/settings/models', { cookie: owner.cookie }).then((r) => r.status)), 200);
      } finally {
        await closeApp(rt);
      }
    });
  } finally {
    try { await provider?.close?.(); } catch { /* test IdP already closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* temp cleanup only */ }
  }
});
