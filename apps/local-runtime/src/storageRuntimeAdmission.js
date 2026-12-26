// W869 — runtime storage-admission enforcement for local AI model installs.
//
// This module turns the existing read-only storage admission core
// (packages/shall-product/src/storageBudget.js) plus the bounded, read-only
// policy-root scanner (storageInventoryScanner.js) into an actual preflight
// gate for the two runtime routes that write local model storage:
//
//   * POST /api/v1/models/install           legacy HuggingFace installer
//                                           (`ollama pull hf.co/<identifier>`)
//   * POST /api/v1/settings/models/install  curated marketplace installer
//                                           (`ollama pull <allowlisted-name>`)
//
// The gate is evaluated on the server from server-owned inputs only: the same
// authoritative policy (scripts/local/vanthor-storage-policy.json by default,
// or the same trusted createApp storageAdmission* seams the read-only API
// uses), a real fs.statfsSync snapshot of the runtime data volume, and a
// measured per-category usage inventory (explicit trusted inventory, or a
// fresh bounded scan of the policy's own category roots). Request data can
// never select a policy, device, path, root, clock or inventory.
//
// Decision semantics (default ON in app.js; there is no opt-out flag):
//   * allowed: the existing evaluateAdmission() returned allowed:true for
//     category `local-ai-models` with the request estimate below;
//   * blocked (409 storage_admission/blocked): evaluateAdmission returned
//     reasons such as category-cap, pressure-warn/critical/emergency or
//     min-free-floor;
//   * blocked (503 storage_admission/usage_unmeasured): the category could
//     not be measured (no inventory, scanner bound hit, scanner error or
//     invalid inventory). evaluateAdmission is still called with null usage so
//     the core fails closed; the gate never treats "unknown" as zero;
//   * blocked (503 storage_admission/config_unavailable): policy missing,
//     invalid, unknown device or no `local-ai-models` category;
//   * blocked (503 storage_admission/snapshot_unavailable): snapshot read or
//     validation failed.
//
// Request estimate policy (honest, never presented as exact):
//   * curated marketplace model: the server-side catalog's approximate disk
//     requirement (`requirements.diskBytes` = rounded catalog download size +
//     128 MiB partial-blob/manifest headroom). The catalog itself labels the
//     size estimate approximate; it is not registry metadata and may drift.
//   * legacy HuggingFace identifier (no model size is known to the runtime):
//     the policy's unreserved category headroom `capBytes - reservedBytes` is
//     used as a conservative reserve. Requiring the projected growth to fit
//     means an unknown-size pull is admitted only while measured usage plus
//     that reserve still fits the category cap and the device floor. This is
//     a headroom requirement, not an upper bound on the download.
//
// What this gate does NOT do:
//   * it never deletes, moves, evicts, cleans up or writes files;
//   * it does not reserve bytes in the filesystem and does not promise a
//     future reservation; `reservation:false` is reported on every decision;
//   * it does not re-scan after a pull completes, does not cancel an in-flight
//     pull and cannot stop an external process from writing ~/.ollama/models;
//   * the actual pull can be larger than the estimate and concurrent writers
//     outside this process are not accounted for. app.js serializes the
//     preflight + job allocation and passes the sum of in-flight admitted
//     estimates (process-local, from installJobs that are still running) as
//     `inFlightBytes`; that accounting is advisory and disappears on restart;
//   * it enforces only when a runtime route is asked to start an install.
//     Manual `ollama pull` CLI / other tools remain outside this gate.

import fs from 'node:fs';

import {
  StoragePolicyError,
  normalizePolicy,
  normalizeSnapshot,
  classifyPressure,
  computeQuotas,
  evaluateAdmission,
} from '../../../packages/shall-product/src/storageBudget.js';
import {
  STORAGE_INVENTORY_SCANNER_NAME,
  STORAGE_INVENTORY_SCANNER_VERSION,
  normalizeStorageInventoryLimits,
  scanStorageInventory,
} from './storageInventoryScanner.js';
import {
  STORAGE_ADMISSION_DEFAULT_POLICY_PATH,
  readStorageAdmissionSnapshot,
} from './storageAdmissionApi.js';

export const STORAGE_RUNTIME_ADMISSION_SCHEMA = 'shall.storageRuntimeAdmission.v1';
export const STORAGE_RUNTIME_ADMISSION_VERSION = 1;
// The policy category that owns local Ollama model storage. A policy without
// this category fails closed (config_unavailable); request data never selects
// a different category.
export const MODEL_INSTALL_STORAGE_CATEGORY = 'local-ai-models';
export const MODEL_INSTALL_SOURCES = Object.freeze({
  marketplace: 'marketplace',
  huggingface: 'huggingface',
});
export const MODEL_INSTALL_ESTIMATE_BASIS = Object.freeze({
  catalog: 'catalog-approximate-disk-requirement',
  unknownSizeReserve: 'policy-unreserved-headroom-reserve',
});
export const STORAGE_RUNTIME_ADMISSION_CODES = Object.freeze({
  blocked: 'storage_admission/blocked',
  usageUnmeasured: 'storage_admission/usage_unmeasured',
  configUnavailable: 'storage_admission/config_unavailable',
  snapshotUnavailable: 'storage_admission/snapshot_unavailable',
  internalError: 'storage_admission/internal_error',
});
export const STORAGE_RUNTIME_ADMISSION_STATUS = Object.freeze({
  [STORAGE_RUNTIME_ADMISSION_CODES.blocked]: 409,
  [STORAGE_RUNTIME_ADMISSION_CODES.usageUnmeasured]: 503,
  [STORAGE_RUNTIME_ADMISSION_CODES.configUnavailable]: 503,
  [STORAGE_RUNTIME_ADMISSION_CODES.snapshotUnavailable]: 503,
  [STORAGE_RUNTIME_ADMISSION_CODES.internalError]: 503,
});

const MAX_MODEL_LABEL_LENGTH = 200;
const MAX_ROUTE_LABEL_LENGTH = 120;

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === 'string' && value.length > 0;
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const boundedLabel = (value, max) => (typeof value === 'string' ? value.slice(0, max) : null);

function decisionMessage(code, reasons) {
  if (code === STORAGE_RUNTIME_ADMISSION_CODES.blocked) {
    return `Model install blocked by storage admission (${reasons.join(', ')}). Nothing was downloaded or started.`;
  }
  if (code === STORAGE_RUNTIME_ADMISSION_CODES.usageUnmeasured) {
    return 'Model install blocked: storage usage for local AI models could not be measured. Nothing was downloaded or started.';
  }
  if (code === STORAGE_RUNTIME_ADMISSION_CODES.configUnavailable) {
    return 'Model install blocked: storage admission policy is unavailable. Nothing was downloaded or started.';
  }
  if (code === STORAGE_RUNTIME_ADMISSION_CODES.snapshotUnavailable) {
    return 'Model install blocked: the storage snapshot is unavailable. Nothing was downloaded or started.';
  }
  return 'Model install blocked: storage admission is unavailable. Nothing was downloaded or started.';
}

/**
 * Pure estimate resolver. Never reads request data: curated entries come from
 * the server-side marketplace catalog; the legacy path has no known size and
 * falls back to the normalized policy's unreserved headroom reserve.
 *
 * Returns { ok:true, bytes, basis, approximate:true, unknownSizeFallback,
 * catalogSizeEstimateBytes } or { ok:false, reason:'estimate-unavailable' }.
 */
export function resolveModelInstallEstimate({ source, catalogEntry = null, categoryPolicy = null } = {}) {
  if (source === MODEL_INSTALL_SOURCES.marketplace) {
    const diskBytes = catalogEntry?.requirements?.diskBytes;
    if (!isFiniteNumber(diskBytes) || diskBytes < 0) return { ok: false, reason: 'estimate-unavailable' };
    const sizeBytes = isFiniteNumber(catalogEntry?.sizeEstimateBytes) && catalogEntry.sizeEstimateBytes >= 0
      ? catalogEntry.sizeEstimateBytes
      : 0;
    return {
      ok: true,
      // Never estimate below the bare catalog size even if a future catalog
      // entry were to omit the disk headroom from requirements.diskBytes.
      bytes: Math.max(diskBytes, sizeBytes),
      basis: MODEL_INSTALL_ESTIMATE_BASIS.catalog,
      approximate: true,
      unknownSizeFallback: false,
      catalogSizeEstimateBytes: isFiniteNumber(catalogEntry?.sizeEstimateBytes) ? catalogEntry.sizeEstimateBytes : null,
    };
  }
  if (source === MODEL_INSTALL_SOURCES.huggingface) {
    const capBytes = categoryPolicy?.capBytes;
    const reservedBytes = categoryPolicy?.reservedBytes;
    if (!isFiniteNumber(capBytes) || capBytes < 0 || !isFiniteNumber(reservedBytes) || reservedBytes < 0) {
      return { ok: false, reason: 'estimate-unavailable' };
    }
    return {
      ok: true,
      bytes: Math.max(0, capBytes - reservedBytes),
      basis: MODEL_INSTALL_ESTIMATE_BASIS.unknownSizeReserve,
      approximate: true,
      unknownSizeFallback: true,
      catalogSizeEstimateBytes: null,
    };
  }
  return { ok: false, reason: 'estimate-unavailable' };
}

function normalizeScanConfig(scan) {
  if (scan === undefined || scan === null || scan === true) return { enabled: true };
  if (scan === false) return { enabled: false };
  if (!isRecord(scan)) {
    throw new TypeError('storageAdmissionScan must be a boolean or an options object');
  }
  const config = { ...scan, enabled: scan.enabled !== false };
  if (!config.enabled) return config;
  try {
    config.limits = normalizeStorageInventoryLimits(config.limits ?? {});
  } catch {
    throw new TypeError('storageAdmissionScan.limits is invalid');
  }
  for (const key of ['home', 'tmpdir']) {
    if (config[key] !== undefined && config[key] !== null && typeof config[key] !== 'string') {
      throw new TypeError(`storageAdmissionScan.${key} must be a string`);
    }
  }
  if (config.fs !== undefined && config.fs !== null
    && (typeof config.fs !== 'object'
      || typeof config.fs.lstatSync !== 'function'
      || typeof config.fs.readdirSync !== 'function')) {
    throw new TypeError('storageAdmissionScan.fs must expose lstatSync and readdirSync');
  }
  if (config.clock !== undefined && config.clock !== null && typeof config.clock !== 'function') {
    throw new TypeError('storageAdmissionScan.clock must be a function');
  }
  return config;
}

/**
 * Create the runtime admission gate. All inputs are server-owned and mirror
 * the read-only admission route's storageAdmission* seams:
 *
 *   policy / policyPath / readPolicy   raw policy object, function or JSON path
 *                                      (default: shipped storage policy)
 *   snapshot / readSnapshot / volumePath
 *                                      snapshot object/function; default is a
 *                                      real fs.statfsSync(volumePath) read
 *   inventory                          trusted inventory object or function;
 *                                      when absent the bounded scanner runs
 *   deviceId                           policy device (default policy.defaultDevice)
 *   scan                               boolean or trusted options
 *                                      { enabled?, limits?, home?, tmpdir?, fs?, clock? }
 *   now                                server clock for checkedAt/audit only
 *
 * The returned preflightModelInstall() never throws for an ordinary refusal
 * and never performs any filesystem write, child process or network call.
 */
export function createStorageRuntimeAdmission(deps = {}) {
  if (!isRecord(deps)) throw new TypeError('storage runtime admission dependencies must be an object');
  const {
    policy = null,
    policyPath = null,
    readPolicy: readPolicyDep = null,
    snapshot = null,
    readSnapshot: readSnapshotDep = null,
    volumePath = null,
    inventory = null,
    deviceId = null,
    scan = true,
    now = () => Date.now(),
  } = deps;

  let readPolicy;
  if (typeof policy === 'function') readPolicy = policy;
  else if (policy !== null && policy !== undefined) readPolicy = () => policy;
  else if (typeof readPolicyDep === 'function') readPolicy = readPolicyDep;
  else {
    const path = isNonEmptyString(policyPath) ? policyPath : STORAGE_ADMISSION_DEFAULT_POLICY_PATH;
    readPolicy = () => JSON.parse(fs.readFileSync(path, 'utf8'));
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

  const scanConfig = normalizeScanConfig(scan);

  async function resolveNow() {
    try {
      const raw = typeof now === 'function' ? await now() : now;
      const ms = raw instanceof Date ? raw.getTime() : raw;
      // UTC range of Date; anything else could not produce a valid checkedAt.
      if (isFiniteNumber(ms) && Math.abs(ms) <= 8640000000000000) return ms;
    } catch { /* fall through to a non-authoritative display timestamp */ }
    return Date.now();
  }

  /**
   * Evaluate storage admission for one prospective model install. Pure with
   * respect to server-owned inputs: no request fields are read here.
   */
  async function preflightModelInstall({
    route = null,
    source,
    model = null,
    catalogEntry = null,
    inFlightBytes = 0,
  } = {}) {
    const checkedAtMs = await resolveNow();
    const checkedAt = new Date(checkedAtMs).toISOString();
    const category = MODEL_INSTALL_STORAGE_CATEGORY;
    const meta = {
      schema: STORAGE_RUNTIME_ADMISSION_SCHEMA,
      version: STORAGE_RUNTIME_ADMISSION_VERSION,
      enforced: true,
      readOnlyCheck: true,
      applied: false,
      reservation: false,
      sideEffects: false,
      deletionPerformed: false,
      cleanupOffered: false,
      route: boundedLabel(route, MAX_ROUTE_LABEL_LENGTH),
      source: source === MODEL_INSTALL_SOURCES.marketplace || source === MODEL_INSTALL_SOURCES.huggingface
        ? source
        : null,
      model: boundedLabel(model, MAX_MODEL_LABEL_LENGTH),
      category,
      checkedAt,
    };

    const allowedDecision = (fields) => ({
      allowed: true,
      decision: 'allowed',
      status: 200,
      code: null,
      message: null,
      ...meta,
      reasons: [],
      ...fields,
    });
    const refusedDecision = (code, reasons, fields = {}) => ({
      allowed: false,
      decision: 'blocked',
      status: STORAGE_RUNTIME_ADMISSION_STATUS[code] ?? 503,
      code,
      message: decisionMessage(code, reasons),
      ...meta,
      reasons: [...reasons],
      ...fields,
    });

    let rawPolicy;
    let device;
    let categoryPolicy;
    let selectedDeviceId;
    try {
      rawPolicy = await readPolicy();
      const normalized = normalizePolicy(rawPolicy);
      selectedDeviceId = isNonEmptyString(deviceId) ? deviceId : normalized.defaultDevice;
      device = Object.prototype.hasOwnProperty.call(normalized.devices, selectedDeviceId)
        ? normalized.devices[selectedDeviceId]
        : null;
      if (!device) throw new StoragePolicyError('unknown device');
      categoryPolicy = Object.prototype.hasOwnProperty.call(device.categories, category)
        ? device.categories[category]
        : null;
      if (!categoryPolicy) throw new StoragePolicyError('unknown category');
    } catch {
      return refusedDecision(STORAGE_RUNTIME_ADMISSION_CODES.configUnavailable, ['config-unavailable']);
    }

    let snap;
    let pressureReport;
    try {
      snap = normalizeSnapshot(await readSnapshot());
      pressureReport = classifyPressure(snap, device);
    } catch {
      return refusedDecision(STORAGE_RUNTIME_ADMISSION_CODES.snapshotUnavailable, ['snapshot-unavailable']);
    }

    const estimate = resolveModelInstallEstimate({ source, catalogEntry, categoryPolicy });
    if (!estimate.ok) {
      return refusedDecision(STORAGE_RUNTIME_ADMISSION_CODES.configUnavailable, ['estimate-unavailable']);
    }

    let suppliedInventory = null;
    let inventorySource = 'none';
    let scannerMeta = null;
    try {
      const explicit = typeof inventory === 'function' ? await inventory() : inventory;
      if (isRecord(explicit)) {
        suppliedInventory = explicit;
        inventorySource = 'supplied';
      }
    } catch {
      suppliedInventory = null;
      inventorySource = 'none';
    }
    if (suppliedInventory === null && scanConfig.enabled) {
      try {
        const scanned = scanStorageInventory({
          policy: rawPolicy,
          deviceId: selectedDeviceId,
          now: checkedAtMs,
          clock: typeof scanConfig.clock === 'function' ? scanConfig.clock : null,
          home: scanConfig.home ?? null,
          tmpdir: scanConfig.tmpdir ?? null,
          fs: scanConfig.fs ?? fs,
          limits: scanConfig.limits,
        });
        if (!isRecord(scanned) || !isRecord(scanned.categories)) {
          throw new TypeError('invalid storage inventory scanner result');
        }
        suppliedInventory = scanned;
        inventorySource = 'scanner';
        scannerMeta = {
          name: STORAGE_INVENTORY_SCANNER_NAME,
          version: STORAGE_INVENTORY_SCANNER_VERSION,
          durationMs: isFiniteNumber(scanned.scanner?.durationMs) ? scanned.scanner.durationMs : null,
          truncated: scanned.scanner?.truncated === true,
          categoriesMeasured: isFiniteNumber(scanned.scanner?.categoriesMeasured)
            ? scanned.scanner.categoriesMeasured
            : null,
        };
      } catch {
        suppliedInventory = null;
        inventorySource = 'scanner-failed';
      }
    }

    let quotaCategory = null;
    try {
      const quotas = computeQuotas(device, suppliedInventory ?? {});
      quotaCategory = quotas.categories.find((entry) => entry.id === category) ?? null;
    } catch {
      quotaCategory = null;
    }
    const measured = quotaCategory !== null
      && quotaCategory.measured === true
      && isFiniteNumber(quotaCategory.usedBytes);

    const inFlight = Number.isSafeInteger(inFlightBytes) && inFlightBytes > 0 ? inFlightBytes : 0;
    const evaluatedBytes = Math.min(Number.MAX_SAFE_INTEGER, estimate.bytes + inFlight);
    const blockAt = categoryPolicy.admissionBlockAtOrAbove ?? device.admissionBlockAtOrAbove;

    const shared = {
      request: {
        model: meta.model,
        source: meta.source,
        estimateBytes: estimate.bytes,
        estimateBasis: estimate.basis,
        estimateApproximate: true,
        unknownSizeFallback: estimate.unknownSizeFallback === true,
        catalogSizeEstimateBytes: estimate.catalogSizeEstimateBytes,
        inFlightAdmittedBytes: inFlight,
        evaluatedBytes,
      },
      usage: {
        measured,
        categoryUsedBytes: measured ? quotaCategory.usedBytes : null,
        remainingToCapBytes: measured ? quotaCategory.remainingToCapBytes : null,
        overCapBytes: measured ? quotaCategory.overCapBytes : null,
        reservedBytes: categoryPolicy.reservedBytes,
      },
      limits: {
        capBytes: categoryPolicy.capBytes,
        reservedBytes: categoryPolicy.reservedBytes,
        minFreeBytes: device.minFreeBytes,
        admissionBlockAtOrAbove: blockAt,
      },
      snapshot: {
        totalBytes: snap.totalBytes,
        freeBytes: snap.freeBytes,
        usedBytes: snap.usedBytes,
        pressure: pressureReport.level,
        pressureReasons: [...pressureReport.reasons],
      },
      inventory: {
        source: inventorySource,
        measured,
        ...(scannerMeta ?? {}),
      },
    };

    if (!measured) {
      // Pass invalid (null) usage so the authoritative core itself fails
      // closed; the explicit reason below names why.
      let evaluationReasons = ['invalid-category-usage'];
      let evaluation = null;
      try {
        evaluation = evaluateAdmission({
          device, snapshot: snap, category, bytes: evaluatedBytes, categoryUsedBytes: null,
        });
        evaluationReasons = [...evaluation.reasons];
      } catch { /* keep the fail-closed default reason */ }
      return refusedDecision(
        STORAGE_RUNTIME_ADMISSION_CODES.usageUnmeasured,
        ['category-usage-unmeasured', ...evaluationReasons],
        {
          ...shared,
          evaluation: evaluation === null ? null : {
            allowed: evaluation.allowed === true,
            reasons: [...evaluation.reasons],
            requestedBytes: evaluation.requestedBytes,
            projectedFreeBytes: evaluation.projectedFreeBytes,
            projectedDeviceUsedBytes: evaluation.projectedDeviceUsedBytes,
            projectedCategoryBytes: evaluation.projectedCategoryBytes,
            pressure: evaluation.pressure,
          },
        },
      );
    }

    let evaluation;
    try {
      // The authoritative core: same pure evaluateAdmission() the read-only
      // preview and storage manager use. No alternative policy math here.
      evaluation = evaluateAdmission({
        device, snapshot: snap, category, bytes: evaluatedBytes, categoryUsedBytes: quotaCategory.usedBytes,
      });
    } catch {
      return refusedDecision(STORAGE_RUNTIME_ADMISSION_CODES.internalError, ['evaluation-failed'], shared);
    }
    const evaluationView = {
      allowed: evaluation.allowed === true,
      reasons: [...evaluation.reasons],
      requestedBytes: evaluation.requestedBytes,
      projectedFreeBytes: evaluation.projectedFreeBytes,
      projectedDeviceUsedBytes: evaluation.projectedDeviceUsedBytes,
      projectedCategoryBytes: evaluation.projectedCategoryBytes,
      pressure: evaluation.pressure,
    };
    if (evaluation.allowed === true) {
      return allowedDecision({ ...shared, evaluation: evaluationView });
    }
    const reasons = [...evaluation.reasons];
    return refusedDecision(
      STORAGE_RUNTIME_ADMISSION_CODES.blocked,
      reasons.length > 0 ? reasons : ['admission-denied'],
      { ...shared, evaluation: evaluationView },
    );
  }

  return { preflightModelInstall };
}

/**
 * Fixed refusal response body for the install routes: { error, code, details }.
 * `details` is the content-free decision object (ids, codes, byte counts and
 * policy numbers only; never paths, raw errors, credentials or prompts).
 */
export function buildModelInstallRefusalBody(decision) {
  if (!isRecord(decision) || decision.allowed === true) {
    throw new TypeError('buildModelInstallRefusalBody requires a refused decision');
  }
  return {
    error: decision.message,
    code: decision.code,
    details: decision,
  };
}

/**
 * Bounded, content-free payload for the owner-visible refusal audit row
 * (audit_events.action = 'storage_admission.model_install_blocked'). Only
 * ids, fixed codes, bounded labels and byte counts; no paths, raw errors,
 * prompts, credentials or request bodies.
 */
export function buildModelInstallRefusalAuditPayload(decision) {
  if (!isRecord(decision)) return {};
  return {
    schema: decision.schema ?? null,
    code: decision.code ?? null,
    route: decision.route ?? null,
    source: decision.source ?? null,
    model: decision.model ?? null,
    category: decision.category ?? null,
    reasons: Array.isArray(decision.reasons)
      ? decision.reasons.slice(0, 8).map((reason) => String(reason).slice(0, 80))
      : [],
    estimateBytes: decision.request?.estimateBytes ?? null,
    estimateBasis: decision.request?.estimateBasis ?? null,
    estimateApproximate: decision.request?.estimateApproximate === true,
    inFlightAdmittedBytes: decision.request?.inFlightAdmittedBytes ?? null,
    evaluatedBytes: decision.request?.evaluatedBytes ?? null,
    categoryUsageMeasured: decision.usage?.measured === true,
    categoryUsedBytes: decision.usage?.categoryUsedBytes ?? null,
    capBytes: decision.limits?.capBytes ?? null,
    pressure: decision.snapshot?.pressure ?? null,
    freeBytes: decision.snapshot?.freeBytes ?? null,
    minFreeBytes: decision.limits?.minFreeBytes ?? null,
    checkedAt: decision.checkedAt ?? null,
  };
}

/**
 * Process-local coordinator used by the two install routes.
 *
 *   * admits one install at a time in-process: the preflight and the job
 *     allocation/spawn it authorizes run inside one serialized slot, so two
 *     concurrent requests cannot both pass on the same pre-install snapshot
 *     before either job exists;
 *   * passes the sum of admitted estimates for installJobs that are still
 *     `running` as `inFlightBytes` to the next preflight, so a second install
 *     is evaluated against the headroom the first admitted install may consume;
 *   * releases an estimate as soon as its job leaves `running` (done/failed).
 *
 * This is advisory, process-local accounting — not a filesystem reservation,
 * not durable, not cross-process. `admitAndStart(request, start)` returns
 * `{ blocked }` when refused, otherwise whatever `start()` returned; `start`
 * runs only after an allowed decision and any error it throws propagates to
 * the route's existing error handling unchanged.
 */
export function createModelInstallAdmissionCoordinator({ installJobs, preflightModelInstall } = {}) {
  if (!(installJobs instanceof Map)) throw new TypeError('installJobs must be a Map');
  if (typeof preflightModelInstall !== 'function') throw new TypeError('preflightModelInstall must be a function');
  const admitted = new Map();
  const inFlightBytes = (category) => {
    let total = 0;
    for (const [jobId, info] of admitted) {
      const job = installJobs.get(jobId);
      if (!job || job.status !== 'running') { admitted.delete(jobId); continue; }
      if (info?.category === category && Number.isFinite(info.estimateBytes) && info.estimateBytes > 0) {
        total += info.estimateBytes;
      }
    }
    return Math.min(Number.MAX_SAFE_INTEGER, Math.round(total));
  };
  let tail = Promise.resolve();
  const admitAndStart = (request, start) => {
    if (typeof start !== 'function') throw new TypeError('start must be a function');
    const run = tail.then(async () => {
      const decision = await preflightModelInstall({
        ...request,
        inFlightBytes: inFlightBytes(MODEL_INSTALL_STORAGE_CATEGORY),
      });
      if (!decision.allowed) return { blocked: decision };
      const started = await start(decision);
      if (started?.job && started.job.id && started.job.status === 'running') {
        admitted.set(started.job.id, {
          category: decision.category,
          estimateBytes: decision.request?.estimateBytes,
        });
      }
      return started;
    });
    tail = run.then(() => undefined, () => undefined);
    return run;
  };
  return { admitAndStart, inFlightBytes };
}
