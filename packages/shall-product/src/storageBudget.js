// STORAGE-PRESSURE-MANAGEMENT P0 — central, policy-driven storage budget.
//
// This module is the reusable core behind scripts/local/vanthor-storage-manager.mjs.
// It turns a measured storage snapshot into:
//   * a pressure classification (ok / warn / critical / emergency),
//   * per-device, per-category quotas and reservations,
//   * admission decisions (cache / model downloads block on low headroom),
//   * a dry-run plan of retention, cache eviction, download staging, log
//     rotation and worktree-cleanup candidates,
//   * a guarded apply that needs BOTH an explicit owner approval token and
//     --apply --yes, and that re-validates every worktree candidate from live
//     git + filesystem state immediately before a non-forced
//     `git worktree remove <path>`.
//
// Hard rules encoded here:
//   * no network, no credentials, no Keychain, no spend;
//   * unknown paths, unknown kinds, protected categories (Kiorly), unverified
//     candidates, user temp, dirty/untracked/ignored worktrees, unpushed
//     commits, unmerged branches, locked/busy/current workers and the main
//     or lead checkouts are never eligible for automatic deletion;
//   * branch refs are never deleted; no --force, no prune, no rm -rf exists in
//     this module or its CLI;
//   * remote Device B budgets are independent — nothing assumes that remote
//     storage expands or pools with the local device.
//
// Only node built-ins are used. The module has no import-time I/O.

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const STORAGE_BUDGET_SCHEMA = 'shall.storageBudget.v1';
export const STORAGE_POLICY_SCHEMA = 'shall.storagePolicy.v1';
export const STORAGE_PLAN_SCHEMA = 'shall.storagePlan.v1';
export const STORAGE_APPLY_SCHEMA = 'shall.storageApply.v1';

export const PRESSURE_LEVELS = Object.freeze(['ok', 'warn', 'critical', 'emergency']);

export const ACTION_KINDS = Object.freeze([
  'worktree-cleanup',
  'cache-eviction',
  'download-staging',
  'log-rotation',
  'retention',
]);

// Category -> preferred advisory action kind. A policy may override with
// `planKind` on the category.
export const CATEGORY_PLAN_KIND = Object.freeze({
  worktrees: 'retention',
  caches: 'cache-eviction',
  downloads: 'download-staging',
  logs: 'log-rotation',
  'app-backups': 'retention',
  'local-ai-models': 'retention',
});

export const OPERATION_MARKER_FILES = Object.freeze([
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'REBASE_HEAD',
  'BISECT_LOG',
  'BISECT_START',
  'AUTO_MERGE',
  'sequencer',
  'rebase-merge',
  'rebase-apply',
]);

export class StoragePolicyError extends Error {}
export class StorageGuardError extends Error {}

const FREE_THRESHOLD_KEYS = ['warnFreeBytes', 'criticalFreeBytes', 'emergencyFreeBytes'];
const USED_RATIO_KEYS = ['warnUsedRatio', 'criticalUsedRatio', 'emergencyUsedRatio'];

const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const nonNeg = (v) => isFiniteNumber(v) && v >= 0;
const round = (n, digits = 6) => (isFiniteNumber(n) ? Math.round(n * 10 ** digits) / 10 ** digits : n);

// ---------------------------------------------------------------------------
// Policy
// ---------------------------------------------------------------------------

function normalizeCategory(id, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new StoragePolicyError(`category ${id} must be an object`);
  }
  const capBytes = raw.capBytes;
  if (!nonNeg(capBytes)) throw new StoragePolicyError(`category ${id}: capBytes must be a non-negative number`);
  if (raw.reservedBytes !== undefined && !nonNeg(raw.reservedBytes)) {
    throw new StoragePolicyError(`category ${id}: reservedBytes must be a non-negative number`);
  }
  const reservedBytes = raw.reservedBytes ?? 0;
  if (reservedBytes > capBytes) throw new StoragePolicyError(`category ${id}: reservedBytes exceeds capBytes`);
  const block = raw.admissionBlockAtOrAbove ?? null;
  if (block !== null && !PRESSURE_LEVELS.includes(block)) {
    throw new StoragePolicyError(`category ${id}: admissionBlockAtOrAbove must be one of ${PRESSURE_LEVELS.join('|')}`);
  }
  const roots = raw.roots === undefined ? [] : raw.roots;
  if (!Array.isArray(roots) || roots.some((r) => typeof r !== 'string' || !r)) {
    throw new StoragePolicyError(`category ${id}: roots must be an array of non-empty strings`);
  }
  return {
    id,
    label: typeof raw.label === 'string' ? raw.label : id,
    capBytes,
    reservedBytes,
    // Protected categories are quarantined from eviction and exempt from the
    // pressure-gated admission rule (not from the absolute min-free floor).
    protected: raw.protected === true,
    evictable: raw.evictable === true && raw.protected !== true,
    admissionBlockAtOrAbove: block,
    planKind: typeof raw.planKind === 'string' ? raw.planKind : CATEGORY_PLAN_KIND[id] || 'retention',
    roots: [...roots],
    note: typeof raw.note === 'string' ? raw.note : null,
  };
}

function normalizeDevice(id, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new StoragePolicyError(`device ${id} must be an object`);
  if (!nonNeg(raw.budgetBytes) || raw.budgetBytes === 0) {
    throw new StoragePolicyError(`device ${id}: budgetBytes must be a positive number`);
  }
  if (!nonNeg(raw.minFreeBytes)) throw new StoragePolicyError(`device ${id}: minFreeBytes must be a non-negative number`);
  if (raw.minFreeBytes > raw.budgetBytes) throw new StoragePolicyError(`device ${id}: minFreeBytes exceeds budgetBytes`);
  const p = raw.pressure && typeof raw.pressure === 'object' ? raw.pressure : {};
  const pressure = {};
  for (const key of [...FREE_THRESHOLD_KEYS, ...USED_RATIO_KEYS]) {
    if (p[key] !== undefined && p[key] !== null) {
      if (!nonNeg(p[key])) throw new StoragePolicyError(`device ${id}: pressure.${key} must be a non-negative number`);
      pressure[key] = p[key];
    } else pressure[key] = null;
  }
  if (pressure.emergencyFreeBytes !== null && pressure.criticalFreeBytes !== null && pressure.emergencyFreeBytes > pressure.criticalFreeBytes) {
    throw new StoragePolicyError(`device ${id}: emergencyFreeBytes must be <= criticalFreeBytes`);
  }
  if (pressure.criticalFreeBytes !== null && pressure.warnFreeBytes !== null && pressure.criticalFreeBytes > pressure.warnFreeBytes) {
    throw new StoragePolicyError(`device ${id}: criticalFreeBytes must be <= warnFreeBytes`);
  }
  if (pressure.emergencyUsedRatio !== null && pressure.criticalUsedRatio !== null && pressure.emergencyUsedRatio < pressure.criticalUsedRatio) {
    throw new StoragePolicyError(`device ${id}: emergencyUsedRatio must be >= criticalUsedRatio`);
  }
  if (pressure.criticalUsedRatio !== null && pressure.warnUsedRatio !== null && pressure.criticalUsedRatio < pressure.warnUsedRatio) {
    throw new StoragePolicyError(`device ${id}: criticalUsedRatio must be >= warnUsedRatio`);
  }
  for (const key of USED_RATIO_KEYS) {
    if (pressure[key] !== null && (pressure[key] > 1 || pressure[key] < 0)) {
      throw new StoragePolicyError(`device ${id}: pressure.${key} must be within [0,1]`);
    }
  }
  if (!FREE_THRESHOLD_KEYS.some((k) => pressure[k] !== null) && !USED_RATIO_KEYS.some((k) => pressure[k] !== null)) {
    throw new StoragePolicyError(`device ${id}: at least one pressure threshold is required`);
  }
  if (raw.categories === undefined || raw.categories === null) {
    throw new StoragePolicyError(`device ${id}: categories are required`);
  }
  if (typeof raw.categories !== 'object' || Array.isArray(raw.categories)) {
    throw new StoragePolicyError(`device ${id}: categories must be an object`);
  }
  const categories = {};
  for (const [cid, c] of Object.entries(raw.categories)) categories[cid] = normalizeCategory(cid, c);
  const defaultBlock = raw.admissionBlockAtOrAbove ?? 'warn';
  if (!PRESSURE_LEVELS.includes(defaultBlock)) {
    throw new StoragePolicyError(`device ${id}: admissionBlockAtOrAbove must be one of ${PRESSURE_LEVELS.join('|')}`);
  }
  return {
    id,
    label: typeof raw.label === 'string' ? raw.label : id,
    role: raw.role === 'remote' ? 'remote' : 'local',
    budgetBytes: raw.budgetBytes,
    minFreeBytes: raw.minFreeBytes,
    pressure,
    admissionBlockAtOrAbove: defaultBlock,
    networkProbe: raw.networkProbe === true ? true : false,
    categories,
    note: typeof raw.note === 'string' ? raw.note : null,
  };
}

// Idempotent: accepts a policy file object and returns a validated, fully
// populated copy. Device ids are independent; no device inherits another's
// budget or headroom.
export function normalizePolicy(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new StoragePolicyError('policy must be an object');
  const devicesIn = raw.devices;
  if (!devicesIn || typeof devicesIn !== 'object' || Array.isArray(devicesIn) || Object.keys(devicesIn).length === 0) {
    throw new StoragePolicyError('policy.devices must be a non-empty object');
  }
  const devices = {};
  for (const [id, d] of Object.entries(devicesIn)) devices[id] = normalizeDevice(id, d);
  const defaultDevice = raw.defaultDevice ?? Object.keys(devices)[0];
  if (!devices[defaultDevice]) throw new StoragePolicyError(`defaultDevice ${defaultDevice} is not configured`);
  return {
    schema: STORAGE_POLICY_SCHEMA,
    version: 1,
    defaultDevice,
    devices,
  };
}

export function getDevicePolicy(policy, deviceId) {
  const norm = normalizePolicy(policy);
  const id = deviceId || norm.defaultDevice;
  const device = norm.devices[id];
  if (!device) throw new StoragePolicyError(`unknown device ${id}`);
  return device;
}

// Expand the small policy path vocabulary ($HOME, ~, $TMPDIR) before planning.
// Injected values keep this deterministic; CLI passes os.homedir()/os.tmpdir().
export function expandPolicyPaths(policy, { home, tmpdir }) {
  const copy = JSON.parse(JSON.stringify(policy));
  if (!copy || typeof copy !== 'object' || !copy.devices) return copy;
  const expand = (s) => {
    let out = String(s);
    if (home && out === '~') out = home;
    else if (home && out.startsWith('~/')) out = path.join(home, out.slice(2));
    if (out === '$TMPDIR') out = tmpdir;
    else if (out.startsWith('$TMPDIR/')) out = path.join(tmpdir, out.slice('$TMPDIR/'.length));
    if (home && out.startsWith('$HOME/')) out = path.join(home, out.slice(6));
    return out;
  };
  for (const device of Object.values(copy.devices)) {
    if (!device || typeof device !== 'object' || !device.categories) continue;
    for (const category of Object.values(device.categories)) {
      if (category && Array.isArray(category.roots)) category.roots = category.roots.map(expand);
    }
  }
  return copy;
}

// ---------------------------------------------------------------------------
// Snapshot + pressure
// ---------------------------------------------------------------------------

export function snapshotFromStatfs(s) {
  if (!s || typeof s !== 'object') throw new StoragePolicyError('statfs snapshot must be an object');
  const n = (v) => (typeof v === 'bigint' ? Number(v) : Number(v));
  // POSIX statvfs: f_frsize is the fundamental block size (macOS: 4096);
  // Node maps that to `bsize`; some callers pass an frsize explicitly.
  const bsize = n(s.frsize ?? s.bsize);
  const blocks = n(s.blocks);
  const bfree = n(s.bfree);
  const bavail = n(s.bavail ?? s.bfree);
  if (![bsize, blocks, bfree, bavail].every((v) => Number.isFinite(v) && v >= 0) || bsize === 0) {
    throw new StoragePolicyError('statfs snapshot is missing numeric bsize/blocks/bfree/bavail');
  }
  if (bfree > blocks || bavail > blocks) {
    throw new StoragePolicyError('statfs snapshot free blocks exceed total blocks');
  }
  const totalBytes = bsize * blocks;
  const freeBytes = bsize * bavail;
  return {
    totalBytes,
    freeBytes,
    usedBytes: Math.max(0, totalBytes - bsize * bfree),
    inodes: s.files !== undefined ? { total: n(s.files), free: n(s.ffree), available: n(s.ffree) } : null,
  };
}

export function normalizeSnapshot(input) {
  if (!input || typeof input !== 'object') throw new StoragePolicyError('snapshot is required');
  const s = input.snapshot || input.filesystem || input;
  let totalBytes = s.totalBytes;
  let freeBytes = s.freeBytes ?? s.availableBytes;
  if (!isFiniteNumber(totalBytes) && s.blocks !== undefined) {
    const snap = snapshotFromStatfs(s);
    totalBytes = snap.totalBytes;
    freeBytes = snap.freeBytes;
  }
  if (!isFiniteNumber(totalBytes) || totalBytes <= 0) throw new StoragePolicyError('snapshot.totalBytes must be a positive number');
  if (!isFiniteNumber(freeBytes) || freeBytes < 0) throw new StoragePolicyError('snapshot.freeBytes must be a non-negative number');
  if (freeBytes > totalBytes) throw new StoragePolicyError('snapshot.freeBytes exceeds snapshot.totalBytes');
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  return {
    totalBytes,
    freeBytes,
    usedBytes,
    usedRatio: usedBytes / totalBytes,
    freeRatio: freeBytes / totalBytes,
  };
}

// ok / warn / critical / emergency. Every configured threshold is evaluated;
// the highest triggered level wins. `minFreeBytes` is an absolute floor: being
// below it is at least `warn` even when no explicit threshold fires.
export function classifyPressure(snapshot, deviceInput) {
  const snap = normalizeSnapshot(snapshot);
  const device = deviceInput && deviceInput.categories ? deviceInput : normalizeDevice('inline', deviceInput);
  const p = device.pressure;
  const reasons = [];
  let level = 'ok';
  const bump = (lvl, reason) => {
    if (PRESSURE_LEVELS.indexOf(lvl) > PRESSURE_LEVELS.indexOf(level)) level = lvl;
    if (!reasons.includes(reason)) reasons.push(reason);
  };
  const free = snap.freeBytes;
  if (p.emergencyFreeBytes !== null && free <= p.emergencyFreeBytes) bump('emergency', 'emergency-free-bytes');
  if (p.criticalFreeBytes !== null && free <= p.criticalFreeBytes) bump('critical', 'critical-free-bytes');
  if (p.warnFreeBytes !== null && free <= p.warnFreeBytes) bump('warn', 'warn-free-bytes');
  if (p.emergencyUsedRatio !== null && snap.usedRatio >= p.emergencyUsedRatio) bump('emergency', 'emergency-used-ratio');
  if (p.criticalUsedRatio !== null && snap.usedRatio >= p.criticalUsedRatio) bump('critical', 'critical-used-ratio');
  if (p.warnUsedRatio !== null && snap.usedRatio >= p.warnUsedRatio) bump('warn', 'warn-used-ratio');
  if (free < device.minFreeBytes) bump('warn', 'below-min-free-bytes');
  if (snap.usedBytes > device.budgetBytes) bump('critical', 'device-budget-exceeded');
  return {
    level,
    reasons,
    totalBytes: snap.totalBytes,
    usedBytes: snap.usedBytes,
    freeBytes: snap.freeBytes,
    usedRatio: round(snap.usedRatio, 6),
    freeRatio: round(snap.freeRatio, 6),
    minFreeBytes: device.minFreeBytes,
    budgetBytes: device.budgetBytes,
    budgetExceededBytes: Math.max(0, snap.usedBytes - device.budgetBytes),
    thresholds: { ...p },
  };
}

// ---------------------------------------------------------------------------
// Quotas and reservations
// ---------------------------------------------------------------------------

function usageMap(inventory) {
  const raw = inventory?.categories ?? inventory?.usage ?? {};
  const map = new Map();
  const put = (id, value) => {
    if (value === null || value === undefined) {
      map.set(id, { bytes: null, measured: false });
      return;
    }
    if (isFiniteNumber(value)) {
      map.set(id, { bytes: Math.max(0, value), measured: true });
      return;
    }
    if (typeof value === 'object') {
      if (isFiniteNumber(value.bytes)) map.set(id, { bytes: Math.max(0, value.bytes), measured: value.measured !== false });
      else map.set(id, { bytes: null, measured: false });
    }
  };
  if (Array.isArray(raw)) {
    for (const entry of raw) if (entry && typeof entry.id === 'string') put(entry.id, entry);
  } else if (raw && typeof raw === 'object') {
    for (const [id, entry] of Object.entries(raw)) put(id, entry);
  }
  return map;
}

export function computeQuotas(deviceInput, inventory) {
  const device = deviceInput && deviceInput.categories ? deviceInput : normalizeDevice('inline', deviceInput);
  const usage = usageMap(inventory);
  const out = [];
  for (const c of Object.values(device.categories)) {
    const u = usage.get(c.id) || { bytes: null, measured: false };
    const measured = u.measured && isFiniteNumber(u.bytes);
    const usedBytes = measured ? u.bytes : null;
    const overCapBytes = measured && c.capBytes !== null ? Math.max(0, usedBytes - c.capBytes) : null;
    const remainingToCapBytes = measured && c.capBytes !== null ? Math.max(0, c.capBytes - usedBytes) : null;
    const unreservedBytes = measured ? Math.max(0, usedBytes - c.reservedBytes) : null;
    out.push({
      id: c.id,
      label: c.label,
      usedBytes,
      measured,
      capBytes: c.capBytes,
      reservedBytes: c.reservedBytes,
      remainingToCapBytes,
      overCapBytes,
      unreservedBytes,
      // Reclaimable = usage above the reservation, and only for evictable,
      // non-protected categories. Unknown categories are never reclaimable.
      reclaimableBytes: measured && c.evictable ? unreservedBytes : 0,
      protected: c.protected,
      evictable: c.evictable,
      overCap: overCapBytes !== null && overCapBytes > 0,
      status: !measured ? 'unmeasured' : overCapBytes > 0 ? 'over-cap' : 'within-cap',
    });
  }
  const sum = (f) => out.reduce((a, b) => a + (isFiniteNumber(f(b)) ? f(b) : 0), 0);
  return {
    categories: out,
    totals: {
      categories: out.length,
      measuredCategories: out.filter((c) => c.measured).length,
      usedBytes: sum((c) => c.usedBytes),
      capBytes: sum((c) => c.capBytes),
      reservedBytes: sum((c) => c.reservedBytes),
      overCapBytes: sum((c) => c.overCapBytes),
      reclaimableBytes: sum((c) => c.reclaimableBytes),
      overCapCategories: out.filter((c) => c.overCap).map((c) => c.id),
    },
  };
}

// Admission control for a projected growth (a cache fill, a model download,
// a CI scratch write). Returns allowed:false and reasons instead of throwing
// for ordinary denials. Unknown categories always fail closed.
export function evaluateAdmission({ device, snapshot, category, bytes, categoryUsedBytes = 0 }) {
  const dev = device && device.categories ? device : normalizeDevice('inline', device);
  const deny = (reasons, extra = {}) => ({ allowed: false, reasons, ...extra });
  if (!isFiniteNumber(bytes) || bytes < 0) return deny(['invalid-bytes']);
  const cat = dev.categories[category];
  if (!cat) return deny(['unknown-category']);
  let snap;
  try {
    snap = normalizeSnapshot(snapshot);
  } catch (e) {
    return deny(['invalid-snapshot']);
  }
  if (!isFiniteNumber(categoryUsedBytes) || categoryUsedBytes < 0) return deny(['invalid-category-usage']);
  const pressure = classifyPressure(snap, dev);
  const projectedFreeBytes = snap.freeBytes - bytes;
  const projectedDeviceUsedBytes = snap.usedBytes + bytes;
  const projectedCategoryBytes = categoryUsedBytes + bytes;
  const reasons = [];
  if (projectedFreeBytes < dev.minFreeBytes) reasons.push('min-free-floor');
  const blockAt = cat.admissionBlockAtOrAbove ?? dev.admissionBlockAtOrAbove;
  if (!cat.protected && PRESSURE_LEVELS.indexOf(pressure.level) >= PRESSURE_LEVELS.indexOf(blockAt)) {
    reasons.push(`pressure-${pressure.level}`);
  }
  if (cat.capBytes !== null && projectedCategoryBytes > cat.capBytes) reasons.push('category-cap');
  return {
    allowed: reasons.length === 0,
    reasons,
    category,
    requestedBytes: bytes,
    categoryUsedBytes,
    projectedCategoryBytes,
    pressure: pressure.level,
    projectedFreeBytes,
    projectedDeviceUsedBytes,
    minFreeBytes: dev.minFreeBytes,
    capBytes: cat.capBytes,
  };
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
    .join(',')}}`;
}

function actionDigestShape(plan) {
  return {
    schema: plan.schema,
    deviceId: plan.deviceId,
    snapshot: { totalBytes: plan.snapshot.totalBytes, freeBytes: plan.snapshot.freeBytes },
    actions: (plan.actions || []).map((a) => ({
      id: a.id,
      kind: a.kind,
      target: a.target,
      category: a.category,
      branch: a.branch ?? null,
      head: a.head ?? null,
      estimatedBytes: a.estimatedBytes ?? null,
      execution: a.execution,
    })),
  };
}

export function planApprovalToken(plan) {
  return createHash('sha256').update(stableStringify(actionDigestShape(plan))).digest('hex');
}

function statusCountsClean(sc) {
  if (!sc || typeof sc !== 'object') return false;
  return (
    (sc.trackedChanges ?? 0) === 0 &&
    (sc.unmergedEntries ?? 0) === 0 &&
    (sc.untrackedEntries ?? 0) === 0 &&
    (sc.ignoredEntries ?? 0) === 0
  );
}

// A record is cleanup-eligible only when every independent proof flag is
// present and positive. Anything missing -> excluded (fail closed).
export function worktreeRecordEligible(r, { protectedPaths = [] } = {}) {
  if (!r || typeof r !== 'object') return { eligible: false, reason: 'not-a-record' };
  const checks = {
    state: r.state === 'cleanup-eligible',
    declared: r.eligible === true,
    merged: r.mergedIntoMain === true,
    zeroUnique: r.uniqueCommits === 0,
    notDirty: r.dirty === false,
    statusClean: statusCountsClean(r.statusCounts),
    inactive: r.recent === false,
    noProcess: r.processRef === false,
    notLocked: r.locked === false,
    notCurrentWorker: r.currentWorker !== true,
    notLead: r.leadLike !== true,
    underWorktrees: r.underWorktreeDir === true,
    workerName: r.workerName === true,
    canonical: r.canonical === true,
    branchRef: r.branchRefExists === true,
    branchMatch: r.branchHeadMatch === true,
    noOpMarkers: Array.isArray(r.opMarkers) && r.opMarkers.length === 0,
  };
  const failed = Object.keys(checks).filter((k) => !checks[k]);
  // Path-level protection names passed by the caller.
  const names = new Set(protectedPaths.map((p) => path.basename(String(p))));
  if (r.name && names.has(r.name)) failed.push('protected-path');
  if (failed.length) return { eligible: false, reason: failed.join(',') };
  return { eligible: true, reason: null };
}

function pathUnder(root, target) {
  const rr = path.resolve(root);
  const tt = path.resolve(target);
  return tt === rr || tt.startsWith(rr + path.sep);
}

export function buildPlan({ inventory, policy, deviceId, now = Date.now(), repoRoot = null, protectedPaths = [] }) {
  if (!inventory || typeof inventory !== 'object') throw new StoragePolicyError('inventory is required');
  const normal = normalizePolicy(policy);
  const id = deviceId || inventory.deviceId || normal.defaultDevice;
  const device = normal.devices[id];
  if (!device) throw new StoragePolicyError(`unknown device ${id}`);
  const snapshot = normalizeSnapshot(inventory.snapshot ?? inventory.filesystem ?? inventory);
  const pressure = classifyPressure(snapshot, device);
  const quotas = computeQuotas(device, inventory);

  const actions = [];
  const excluded = [];
  const seenTargets = new Set();

  // 1) Worktree cleanup candidates: only records with every proof flag.
  const worktreeRecords = Array.isArray(inventory.worktrees?.records) ? inventory.worktrees.records : [];
  for (const r of worktreeRecords) {
    if (!r || r.eligible !== true) continue; // only explicitly eligible records are considered
    const verdict = worktreeRecordEligible(r, { protectedPaths });
    if (!verdict.eligible) {
      excluded.push({ source: 'worktrees', name: r.name ?? null, reason: verdict.reason });
      continue;
    }
    const target = r.relPath || (r.name ? `.worktrees/${r.name}` : null);
    if (!target) {
      excluded.push({ source: 'worktrees', name: r.name ?? null, reason: 'missing-target' });
      continue;
    }
    if (seenTargets.has(target)) continue;
    seenTargets.add(target);
    const diskBytes = isFiniteNumber(r.diskBytes) ? r.diskBytes : isFiniteNumber(r.diskKiB) ? r.diskKiB * 1024 : null;
    actions.push({
      id: `worktree-cleanup:${r.name}`,
      kind: 'worktree-cleanup',
      target,
      category: 'worktrees',
      branch: r.branch ?? null,
      head: r.head ?? null,
      lastActivityAt: r.lastActivityAt ?? null,
      estimatedBytes: diskBytes,
      execution: 'auto-eligible',
      requiresOwnerApproval: true,
      revalidateBeforeRemoval: true,
      evidence: {
        mergedIntoMain: true,
        uniqueCommits: 0,
        lastActivityAt: r.lastActivityAt ?? null,
        statusClean: true,
        recent: false,
        processRef: false,
      },
      reason: 'clean, inactive, merged into main, not protected; re-validated live before non-forced git worktree remove',
    });
  }

  // 2) Caller-provided, verified candidates for non-worktree actions. These
  // are review-only: the manager never executes cache/model/log deletions.
  const candidates = Array.isArray(inventory.candidates) ? inventory.candidates : [];
  for (const c of candidates) {
    if (!c || typeof c !== 'object') continue;
    const kind = c.kind;
    if (!ACTION_KINDS.includes(kind) || kind === 'worktree-cleanup') {
      excluded.push({ source: 'candidates', id: c.id ?? null, reason: 'unsupported-kind' });
      continue;
    }
    if (c.verified !== true) {
      excluded.push({ source: 'candidates', id: c.id ?? null, reason: 'not-verified' });
      continue;
    }
    const cat = device.categories[c.category];
    if (!cat) {
      excluded.push({ source: 'candidates', id: c.id ?? null, reason: 'unknown-category' });
      continue;
    }
    if (!nonNeg(c.estimatedBytes) || c.estimatedBytes === 0) {
      excluded.push({ source: 'candidates', id: c.id ?? null, reason: 'missing-size' });
      continue;
    }
    if (typeof c.target !== 'string' || !path.isAbsolute(c.target)) {
      excluded.push({ source: 'candidates', id: c.id ?? null, reason: 'target-not-absolute' });
      continue;
    }
    if (!cat.roots.some((root) => pathUnder(root, c.target))) {
      excluded.push({ source: 'candidates', id: c.id ?? null, reason: 'outside-managed-roots' });
      continue;
    }
    if (cat.protected) {
      excluded.push({ source: 'candidates', id: c.id ?? null, reason: 'protected-category' });
      continue;
    }
    const target = c.target;
    if (seenTargets.has(target)) continue;
    seenTargets.add(target);
    actions.push({
      id: `review:${kind}:${c.id ?? createHash('sha1').update(target).digest('hex').slice(0, 8)}`,
      kind,
      target,
      category: c.category,
      estimatedBytes: c.estimatedBytes,
      execution: 'owner-review-only',
      requiresOwnerApproval: true,
      reason: typeof c.reason === 'string' ? c.reason : 'verified by inventory; owner review required before any manual action',
    });
  }

  // 3) Category advisories: over-cap categories always, plus every measured
  // category with usage above its reservation while pressure is not ok.
  // They carry no executable target: only category + estimate. Protected
  // categories (Kiorly, temp staging) are never turned into actions.
  for (const q of quotas.categories) {
    if (!q.measured || q.protected) continue;
    const overweight = q.overCap;
    const pressured = pressure.level !== 'ok' && q.reclaimableBytes > 0;
    if (!overweight && !pressured) continue;
    const kind = device.categories[q.id].planKind;
    if (!ACTION_KINDS.includes(kind) || kind === 'worktree-cleanup') continue;
    actions.push({
      id: `advisory:${kind}:${q.id}`,
      kind,
      target: `category:${q.id}`,
      category: q.id,
      estimatedBytes: q.reclaimableBytes > 0 ? q.reclaimableBytes : q.overCapBytes,
      execution: 'owner-review-only',
      requiresOwnerApproval: true,
      reason: q.overCap
        ? `category above cap at pressure=${pressure.level}; reclaim estimate is usage minus reservation; no automatic deletion`
        : `category above reservation at pressure=${pressure.level}; reclaim estimate = usage - reservation; no automatic deletion`,
    });
  }

  const auto = actions.filter((a) => a.execution === 'auto-eligible');
  const review = actions.filter((a) => a.execution === 'owner-review-only');
  const sumEst = (list) => list.reduce((a, b) => a + (isFiniteNumber(b.estimatedBytes) ? b.estimatedBytes : 0), 0);

  const plan = {
    schema: STORAGE_PLAN_SCHEMA,
    generatedAt: new Date(now).toISOString(),
    deviceId: id,
    deviceLabel: device.label,
    deviceRole: device.role,
    dryRun: true,
    noDeletionPerformed: true,
    repoRoot: repoRoot ? path.resolve(repoRoot) : null,
    inventory: {
      schema: inventory.schema ?? null,
      generatedAt: inventory.generatedAt ?? null,
    },
    snapshot: {
      totalBytes: snapshot.totalBytes,
      freeBytes: snapshot.freeBytes,
      usedBytes: snapshot.usedBytes,
      usedRatio: round(snapshot.usedRatio, 6),
      freeRatio: round(snapshot.freeRatio, 6),
    },
    policy: {
      budgetBytes: device.budgetBytes,
      minFreeBytes: device.minFreeBytes,
      thresholds: { ...device.pressure },
      admissionBlockAtOrAbove: device.admissionBlockAtOrAbove,
      note: device.note,
    },
    pressure,
    quotas,
    actions,
    excluded,
    summary: {
      actionCount: actions.length,
      autoEligibleCount: auto.length,
      ownerReviewCount: review.length,
      estimatedAutoReclaimBytes: sumEst(auto),
      estimatedOwnerReviewReclaimBytes: sumEst(review),
      eligibleWorktreeCount: auto.filter((a) => a.kind === 'worktree-cleanup').length,
      excludedCount: excluded.length,
      worktreeClasses: inventory.worktrees?.counts?.states ?? inventory.worktrees?.summary?.states ?? null,
      quotaReclaimableBytes: quotas.totals.reclaimableBytes,
      overCapCategories: quotas.totals.overCapCategories,
    },
    approval: {
      required: true,
      tokenAlgorithm: 'sha256(stableStringify(plan digest shape))',
      token: null,
      instructions:
        'Review this dry-run plan. For eligible worktree removals only: re-run with --apply --yes --approval-token <token>. Never required for read-only inspection.',
    },
    neverAutomatic: [
      'kiorly or other protected categories',
      'user temp, unknown paths, download contents',
      'dirty / untracked / ignored worktrees',
      'unpushed commits or unmerged branches',
      'locked, busy, current-worker, lead or main checkouts',
      'any non-worktree action (owner review only)',
    ],
  };
  plan.approval.token = planApprovalToken(plan);
  return plan;
}

export function summarizePlanText(plan) {
  const g = (n) => `${round(n / 1024 ** 3, 2)} GiB`;
  const lines = [];
  lines.push(`STORAGE PLAN · device ${plan.deviceId} (${plan.deviceLabel}) · dryRun=${plan.dryRun}`);
  lines.push(`pressure=${plan.pressure.level} free=${g(plan.snapshot.freeBytes)} / ${g(plan.snapshot.totalBytes)} (${(plan.snapshot.freeRatio * 100).toFixed(2)}%) used=${g(plan.snapshot.usedBytes)}`);
  lines.push(`reasons: ${plan.pressure.reasons.join(', ') || '(none)'}`);
  lines.push(`actions=${plan.summary.actionCount} autoEligible=${plan.summary.autoEligibleCount} ownerReview=${plan.summary.ownerReviewCount} autoReclaim≈${g(plan.summary.estimatedAutoReclaimBytes)}`);
  for (const a of plan.actions) {
    lines.push(`  [${a.execution}] ${a.kind} ${a.target} ${a.estimatedBytes === null ? 'size=?' : g(a.estimatedBytes)}${a.branch ? ` branch=${a.branch} head=${String(a.head).slice(0, 12)}` : ''}`);
  }
  if (plan.excluded.length) lines.push(`excluded: ${plan.excluded.length}`);
  lines.push(`approval token: ${plan.approval.token}`);
  lines.push('PLAN ONLY — no file, branch or worktree was removed.');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Live worktree re-validation + guarded apply
// ---------------------------------------------------------------------------

function gitRun(repo, args, { timeoutMs = 120000 } = {}) {
  return spawnSync('/usr/bin/git', ['-C', repo, ...args], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    timeout: timeoutMs,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
}

function parsePorcelainZ(text) {
  const out = [];
  let cur = null;
  for (const token of String(text).split('\0')) {
    if (token === '') {
      if (cur) out.push(cur);
      cur = null;
      continue;
    }
    if (token.startsWith('worktree ')) {
      if (cur) out.push(cur);
      cur = { path: token.slice('worktree '.length), locked: false, prunable: false, detached: false, bare: false };
    } else if (cur) {
      if (token.startsWith('HEAD ')) cur.head = token.slice(5);
      else if (token.startsWith('branch ')) cur.branch = token.slice(7);
      else if (token === 'detached') cur.detached = true;
      else if (token === 'bare') cur.bare = true;
      else if (token === 'locked' || token.startsWith('locked ')) cur.locked = true;
      else if (token === 'prunable' || token.startsWith('prunable ')) cur.prunable = true;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function statMsOrZero(p) {
  try {
    return fs.statSync(p).mtimeMs;
  } catch {
    return 0;
  }
}

function resolveWorktreeGitDir(wtPath) {
  const dot = path.join(wtPath, '.git');
  try {
    const st = fs.statSync(dot);
    if (st.isDirectory()) return dot;
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dot, 'utf8'));
    return m ? path.resolve(wtPath, m[1]) : null;
  } catch {
    return null;
  }
}

/**
 * Re-validate one worktree-cleanup candidate from live git + filesystem state.
 * Every check must pass; any missing capability (git failure, absent process
 * scan) is a failure, never a pass. `processScan` is { available: boolean,
 * references: string[] } from scanWorktreeProcessReferences().
 */
export function revalidateWorktreeCandidate({
  repo,
  candidate,
  mainRef = 'origin/main',
  activeHours = 24,
  now = Date.now(),
  protectedPaths = [],
  processScan = null,
}) {
  const checks = [];
  const failures = [];
  const check = (ok, code) => {
    checks.push({ code, ok });
    if (!ok && !failures.includes(code)) failures.push(code);
  };
  const base = { ok: false, failures, checks, checkedAt: new Date(now).toISOString() };

  if (!candidate || candidate.kind !== 'worktree-cleanup' || typeof candidate.target !== 'string') {
    failures.push('invalid-candidate');
    return { ...base, ok: false };
  }
  const repoAbs = path.resolve(repo);
  const wtDir = path.join(repoAbs, '.worktrees');
  const abs = path.resolve(repoAbs, candidate.target);
  check(pathUnder(wtDir, abs) && abs !== wtDir, 'inside-worktrees-dir');
  check(path.basename(abs).startsWith('worker-') && /^worker-\d+-[A-Za-z0-9._-]+$/.test(path.basename(abs)), 'worker-name');
  const prot = new Set(protectedPaths.map((p) => (path.isAbsolute(String(p)) ? path.resolve(String(p)) : path.basename(String(p)))));
  check(!prot.has(abs) && !prot.has(path.basename(abs)), 'not-protected');

  let exists = false;
  try {
    const st = fs.lstatSync(abs);
    exists = st.isDirectory() && !st.isSymbolicLink();
  } catch {
    exists = false;
  }
  check(exists, 'path-present');
  let canonical = false;
  try {
    canonical = exists && fs.realpathSync(abs) === abs && fs.realpathSync(wtDir) === path.resolve(wtDir);
  } catch {
    canonical = false;
  }
  check(canonical, 'path-canonical');

  if (!exists) return { ...base, ok: false };

  // git worktree registry: present, not locked/prunable/detached, same branch + head.
  const list = gitRun(repoAbs, ['worktree', 'list', '--porcelain', '-z']);
  check(list.status === 0, 'git-worktree-list');
  const records = list.status === 0 ? parsePorcelainZ(list.stdout) : [];
  const reg = records.find((r) => path.resolve(r.path) === abs);
  check(Boolean(reg), 'registered-worktree');
  if (reg) {
    check(reg.locked !== true, 'not-locked');
    check(reg.prunable !== true, 'not-prunable');
    check(reg.detached !== true, 'not-detached');
    check(typeof candidate.branch === 'string' && reg.branch === `refs/heads/${candidate.branch}`, 'branch-matches');
    check(typeof candidate.head === 'string' && reg.head === candidate.head, 'head-matches');
  }
  if (typeof candidate.branch === 'string' && typeof candidate.head === 'string') {
    const ref = gitRun(repoAbs, ['rev-parse', '--verify', `refs/heads/${candidate.branch}^{commit}`]);
    check(ref.status === 0 && ref.stdout.trim() === candidate.head, 'branch-ref-head');
  } else check(false, 'branch-ref-head');

  const main = gitRun(repoAbs, ['rev-parse', '--verify', `${mainRef}^{commit}`]);
  check(main.status === 0, 'main-ref-present');
  if (main.status === 0 && typeof candidate.head === 'string') {
    const anc = gitRun(repoAbs, ['merge-base', '--is-ancestor', candidate.head, main.stdout.trim()]);
    check(anc.status === 0, 'merged-into-main');
    const cnt = gitRun(repoAbs, ['rev-list', '--count', `${main.stdout.trim()}..${candidate.head}`]);
    check(cnt.status === 0 && cnt.stdout.trim() === '0', 'zero-unique-commits');
  }

  // Full cleanliness: tracked, staged, unstaged, conflicted, untracked and
  // even ignored files all block (conservative, same as the D-06 gate).
  const st = gitRun(abs, ['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignored=matching', '--ignore-submodules=none']);
  check(st.status === 0 && st.stdout.length === 0, 'worktree-clean');

  // No in-progress git operation or lock file in the worktree gitdir.
  const gitDir = resolveWorktreeGitDir(abs);
  check(Boolean(gitDir), 'git-dir');
  if (gitDir) {
    const markers = OPERATION_MARKER_FILES.filter((f) => {
      try {
        fs.lstatSync(path.join(gitDir, f));
        return true;
      } catch {
        return false;
      }
    });
    try {
      for (const e of fs.readdirSync(gitDir)) if (e.endsWith('.lock')) markers.push(e);
    } catch {
      markers.push('unreadable-git-dir');
    }
    check(markers.length === 0, 'no-operation-markers');
  }

  // Age: max mtime of root, gitdir index/HEAD/ORIG_HEAD/logs/HEAD and branch
  // tip commit time must be older than activeHours.
  let lastActivityMs = statMsOrZero(abs);
  if (gitDir) {
    for (const f of ['index', 'HEAD', 'ORIG_HEAD', path.join('logs', 'HEAD')]) {
      lastActivityMs = Math.max(lastActivityMs, statMsOrZero(path.join(gitDir, f)));
    }
  }
  if (typeof candidate.head === 'string') {
    const ct = gitRun(repoAbs, ['show', '-s', '--format=%ct', candidate.head]);
    if (ct.status === 0) lastActivityMs = Math.max(lastActivityMs, Number(ct.stdout.trim()) * 1000);
  }
  check(lastActivityMs > 0 && now - lastActivityMs >= activeHours * 3600 * 1000, 'older-than-active-hours');

  // A live process reference (open file, cwd or command line) blocks removal.
  check(Boolean(processScan) && processScan.available === true, 'process-scan-available');
  if (processScan && processScan.available === true) {
    const refs = new Set(processScan.references || []);
    check(!(refs.has(candidate.name) || refs.has(abs) || refs.has(path.basename(abs))), 'no-process-reference');
  }

  const out = { ...base, ok: failures.length === 0, path: abs };
  if (lastActivityMs > 0) out.lastActivityAt = new Date(lastActivityMs).toISOString();
  return out;
}

// One-shot, read-only process scan for the CLI: ps command lines plus lsof
// open files and cwds. Any scan that cannot be completed marks available:false
// (callers then fail closed). Returns { available, references, signals }.
export function scanWorktreeProcessReferences({ worktreesDir, names = [] }) { // eslint-disable-line no-unused-vars
  const refs = new Set();
  const signals = {};
  const add = (name, signal) => {
    refs.add(name);
    signals[name] = signals[name] || [];
    if (!signals[name].includes(signal)) signals[name].push(signal);
  };
  const ps = spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 30000 });
  if (ps.status !== 0) return { available: false, references: [], signals, error: `ps-status-${ps.status}` };
  const prefix = worktreesDir.endsWith(path.sep) ? worktreesDir : worktreesDir + path.sep;
  for (const line of ps.stdout.split('\n')) {
    const m = line.indexOf(prefix);
    if (m < 0) continue;
    const tail = line.slice(m + prefix.length);
    const name = tail.split(/[\\/\s"']/)[0];
    if (name) add(name, 'args');
  }
  const lsofBin = fs.existsSync('/usr/sbin/lsof') ? '/usr/sbin/lsof' : 'lsof';
  for (const [args, signal] of [
    [['-nP', '-w', '-Fn'], 'open'],
    [['-nP', '-w', '-d', 'cwd', '-Fn'], 'cwd'],
  ]) {
    const r = spawnSync(lsofBin, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 90000 });
    if (r.status !== 0) return { available: false, references: [], signals, error: `lsof-status-${r.status}` };
    for (const line of r.stdout.split('\n')) {
      if (!line.startsWith('n')) continue;
      const p = line.slice(1);
      if (!p.startsWith(prefix)) continue;
      const name = p.slice(prefix.length).split('/')[0];
      if (name) add(name, signal);
    }
  }
  void names;
  return { available: true, references: [...refs], signals, error: null };
}

/**
 * Guarded apply. Refuses unless apply===true, yes===true and the owner
 * approval token equals the plan digest. Only `worktree-cleanup` actions with
 * execution 'auto-eligible' are considered; each is re-validated live right
 * before a non-forced `git worktree remove <path>`. Branch refs are kept.
 */
export function applyPlan({
  plan,
  approvalToken,
  apply = false,
  yes = false,
  repo = null,
  now = Date.now(),
  activeHours = 24,
  mainRef = 'origin/main',
  protectedPaths = [],
  archiveDir = null,
  processScan = null,
  deps = {},
} = {}) {
  const base = {
    schema: STORAGE_APPLY_SCHEMA,
    at: new Date(now).toISOString(),
    deviceId: plan?.deviceId ?? null,
    dryRun: true,
    applied: 0,
    removed: [],
    skipped: [],
    failed: [],
    notExecuted: [],
  };
  if (!plan || plan.schema !== STORAGE_PLAN_SCHEMA) throw new StorageGuardError('invalid plan');
  if (apply !== true) {
    return { ...base, reason: 'dry-run (apply not requested)', wouldApply: (plan.actions || []).filter((a) => a.execution === 'auto-eligible').map((a) => a.id) };
  }
  if (yes !== true) throw new StorageGuardError('--apply requires --yes (explicit owner approval)');
  const expected = planApprovalToken(plan);
  if (typeof approvalToken !== 'string' || approvalToken.length === 0 || approvalToken !== expected || plan.approval?.token !== expected) {
    throw new StorageGuardError('approval token does not match this plan; re-run --plan and approve the fresh token');
  }
  if (!repo) throw new StorageGuardError('apply requires the repository path');
  const repoAbs = path.resolve(repo);
  const auto = (plan.actions || []).filter((a) => a.execution === 'auto-eligible');
  for (const a of plan.actions || []) {
    if (a.execution !== 'auto-eligible') base.notExecuted.push({ id: a.id, kind: a.kind, target: a.target, reason: 'owner-review-only (never automatic)' });
  }
  const runGit = deps.runGit || ((args) => gitRun(repoAbs, args));
  for (const a of auto) {
    if (a.kind !== 'worktree-cleanup') {
      base.notExecuted.push({ id: a.id, kind: a.kind, target: a.target, reason: 'unsupported-auto-kind' });
      continue;
    }
    if (!path.isAbsolute(repoAbs) || !a.target) {
      base.skipped.push({ id: a.id, target: a.target, failures: ['invalid-target'] });
      continue;
    }
    const v = revalidateWorktreeCandidate({ repo: repoAbs, candidate: a, mainRef, activeHours, now, protectedPaths, processScan });
    if (!v.ok) {
      base.skipped.push({ id: a.id, target: a.target, failures: v.failures, checkedAt: v.checkedAt });
      continue;
    }
    // Re-validated: archive a branch/head recovery record (never a deletion
    // substitute) when an archive directory was supplied by the owner.
    if (archiveDir) {
      const rec = {
        schema: 'shall.storageWorktreeRecovery.v1',
        archivedAt: new Date(now).toISOString(),
        repo: repoAbs,
        path: v.path,
        branch: a.branch,
        head: a.head,
        actionId: a.id,
        recovery: `git -C ${JSON.stringify(repoAbs)} worktree add ${JSON.stringify(v.path)} ${JSON.stringify(a.branch)}`,
      };
      fs.mkdirSync(archiveDir, { recursive: true });
      const file = path.join(archiveDir, `worktree-recovery-${path.basename(v.path)}.json`);
      fs.writeFileSync(file, JSON.stringify(rec, null, 2) + '\n');
    }
    const abs = v.path;
    // The only mutation in this module: non-forced `git worktree remove`.
    const r = runGit(['worktree', 'remove', abs]);
    if (r && r.status === 0) {
      base.removed.push({ id: a.id, target: a.target, branch: a.branch, head: a.head, path: abs, branchDeleted: false });
      base.applied += 1;
    } else {
      base.failed.push({ id: a.id, target: a.target, status: r?.status ?? null, error: String(r?.stderr || r?.error || 'remove-failed').slice(0, 400) });
    }
  }
  base.dryRun = false;
  base.branchesDeleted = 0;
  base.forceUsed = false;
  return base;
}

// Explicit, non-destructive recovery: re-add a worktree from a preserved
// branch when its archived path is free. Never deletes or resets anything.
export function recoverWorktreeRecord({ repo, record }) {
  if (!record || typeof record.path !== 'string' || typeof record.branch !== 'string' || typeof record.head !== 'string') {
    throw new StorageGuardError('invalid recovery record');
  }
  const repoAbs = path.resolve(repo);
  const abs = path.resolve(record.path);
  if (!pathUnder(path.join(repoAbs, '.worktrees'), abs)) throw new StorageGuardError('recovery path outside .worktrees');
  if (fs.existsSync(abs)) throw new StorageGuardError('recovery path already exists');
  const ref = gitRun(repoAbs, ['rev-parse', '--verify', `refs/heads/${record.branch}^{commit}`]);
  if (ref.status !== 0 || ref.stdout.trim() !== record.head) throw new StorageGuardError('preserved branch/head does not match the recovery record');
  const list = gitRun(repoAbs, ['worktree', 'list', '--porcelain', '-z']);
  if (list.status === 0 && parsePorcelainZ(list.stdout).some((r) => r.branch === `refs/heads/${record.branch}`)) {
    throw new StorageGuardError('branch is already checked out');
  }
  const r = gitRun(repoAbs, ['worktree', 'add', abs, record.branch]);
  if (r.status !== 0) throw new StorageGuardError(`git worktree add failed: ${(r.stderr || '').slice(0, 200)}`);
  return { recovered: true, path: abs, branch: record.branch, head: record.head };
}
