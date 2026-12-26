#!/usr/bin/env node
// shall-updates.mjs — V6.4 §8 safe local update workflow (no trusted distribution
// infrastructure, no network, no automatic installation).
//
// Model
// -----
// A managed install root is a plain local directory:
//
//   <root>/app/      installed app content (managed payload targets only)
//   <root>/data/     owner data — backed up, never written by an update payload
//   <root>/state/    install.json, audit.json, candidates/, backups/, staging/, journal.json
//
// Flow: check (validate a local candidate manifest, hash every artifact, stage a
// validated copy for the configured channel) -> preview (candidate integrity,
// compatibility, active tasks, disk, backup plan; issues a one-time consent
// token) -> apply (requires that token and an active-task count of 0; verified
// backup of app + data, staged app swap, install receipt, contained rollback on
// failure) -> rollback (explicit owner action; restores the backed-up app while
// keeping live owner data).
//
// Hard limits (documented in docs/implementation/workstreams/v64-updates.md):
//   - no network, no fetch, no git pull, no npm install, no child processes;
//   - the updater never executes anything from a candidate; payload targets are
//     restricted to content extensions under <root>/app and written mode 0644;
//   - <root>/data is never modified by apply or rollback (it is copied into the
//     backup); a rollback that would cross a data-schema change is refused;
//   - automatic installation does not exist: autoInstall is literally false and
//     any other stored value is rejected;
//   - consent is a keyless local accident-guard, not an authentication boundary;
//   - macOS app bundles are refused (unsupported_app_bundle, V6.4 §8 D08): the
//     engine cannot verify or replace an app's code signature/re-seal it and
//     there is no signed app-bundle updater path, so a bundle-shaped managed
//     tree or a candidate target inside bundle/signed metadata is blocked at
//     preview and apply before consent or any file is written. This module is a
//     plain content-file updater, NOT an app-bundle updater.
//
// `__faultAt` / `__simulateCrashAt` options are test-only hooks (never exposed by
// the CLI) used to prove staged rollback and journal recovery.

import {
  chmodSync, closeSync, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readdirSync, readFileSync, realpathSync, renameSync, rmSync, statfsSync, writeFileSync, constants as fsConstants,
} from 'node:fs';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AUTO_INSTALL_SUPPORTED, CONSENT_TTL_MS, DEFAULT_CHANNEL, DEFAULT_DISK_RESERVE_BYTES,
  MAX_AUDIT_ENTRIES, UPDATE_CHANNELS, UPDATE_INSTALL_SCHEMA, UPDATE_INSTALL_SCHEMA_VERSION,
  UPDATE_LIMITS, appendAuditEntry, buildPreviewGates, computeConsentToken, evaluateCompatibility,
  failureBudget, isSafeRelativePath, isSemver, makeCandidateId, summarizeAudit,
  validateInstallState, validateUpdateManifest,
} from '../packages/shall-product/src/updatePolicy.js';
import {
  UPDATE_SIGNATURE_CODES, UPDATE_SIGNATURE_FILENAME, UPDATE_SIGNATURE_MAX_BYTES,
} from '../packages/shall-product/src/updateSigning.js';
import {
  clearUpdateEngineSigningGateReceipt, createUpdateSigningGate, takeUpdateEngineSigningGate,
} from '../apps/local-runtime/src/updateSigningGate.js';

const CANDIDATE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,100}$/;
const BACKUP_ID_RE = /^backup-[0-9a-f]{12}$/;
const STAGING_KEY_RE = /^(apply|rollback|recovery)-[0-9a-f]{8,40}$/;
const LOCK_STALE_MS = 5 * 60 * 1000;
const BACKUP_SCHEMA = 'shall-update-backup';
const JOURNAL_SCHEMA = 'shall-update-journal';
const CONSENT_SCHEMA = 'shall-update-consent';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const toIso = (value) => (value instanceof Date ? value.toISOString() : new Date(value).toISOString());

// ---------------------------------------------------------------------------
// SW-565 — CLI/direct engine signing gate (parity with the owner update routes)
// ---------------------------------------------------------------------------
//
// Every candidate operation (check / preview / apply) verifies the same
// detached Ed25519 envelope with the SAME gate module the owner routes use,
// BEFORE the engine acquires a lock, writes an audit row, removes a consent or
// stages anything. Trust is injected by the caller (`updateSigningTrust:
// { trustedKeys, now? }`, the createApp contract) or, for the route path, is
// the one-shot gate receipt left by that route's verify call. There is no
// default key, no env variable and no unsigned mode: without trust the code is
// `update_signing_unavailable`.

function signingTrustConfig(updateSigningTrust, now) {
  if (updateSigningTrust === null || typeof updateSigningTrust !== 'object') return updateSigningTrust;
  const config = { ...updateSigningTrust };
  if (typeof config.now !== 'function') {
    config.now = () => {
      try { return new Date(nowIso(now)); } catch { return new Date(NaN); }
    };
  }
  return config;
}

function callSigningGate(kind, gate, { root, source, candidateId }) {
  let verdict;
  if (kind === 'check') verdict = gate.verifySource({ root, source });
  else if (kind === 'preview') verdict = gate.verifyPreview({ root, candidateId });
  else verdict = gate.verifyApply({ root, candidateId });
  // The gate records a one-shot receipt for a successful verify. The engine's
  // own verification must never leave a reusable receipt behind.
  clearUpdateEngineSigningGateReceipt();
  return verdict;
}

function beginSigningGate(kind, { root, source, candidateId, now, updateSigningTrust }) {
  let gate;
  if (updateSigningTrust !== undefined) gate = createUpdateSigningGate(signingTrustConfig(updateSigningTrust, now));
  else gate = takeUpdateEngineSigningGate(kind);
  if (!gate) {
    return {
      ok: false,
      gate: null,
      verdict: {
        ok: false, status: 503, code: UPDATE_SIGNATURE_CODES.unavailable,
        message: 'no trusted update signing key is configured; inject trusted update keys before updating',
      },
    };
  }
  const verdict = callSigningGate(kind, gate, { root, source, candidateId });
  return { ok: verdict.ok, verdict, gate };
}

function signingRefusal(kind, verdict, extra = {}) {
  const { ok: _ok, status: _status, code, message, ...rest } = verdict;
  const integrity = rest.integrity === true;
  if (kind === 'check') {
    return {
      ok: false, code, message, available: false, autoInstall: false,
      ...(rest.candidates ? { candidates: rest.candidates } : {}),
    };
  }
  if (kind === 'preview') {
    return {
      ok: false, code, message, candidateId: extra.candidateId ?? null, consent: null, autoInstall: false,
      gates: [], blockers: [{ gate: 'candidate', code, message }],
      ...(rest.candidates ? { candidates: rest.candidates } : {}),
    };
  }
  // Apply mirrors the route mapper: an integrity refusal keeps the
  // candidate_integrity_failed code and names the underlying cause.
  return {
    ok: false,
    code: integrity ? 'candidate_integrity_failed' : code,
    message,
    ...(integrity ? { cause: code } : {}),
    ...(extra.candidateId !== undefined ? { candidateId: extra.candidateId } : {}),
    autoInstall: false,
  };
}

class UpdateFailure extends Error {
  constructor(code, message, extra = undefined) {
    super(message);
    this.name = 'UpdateFailure';
    this.code = code;
    this.extra = extra;
  }
}

class SimulatedCrash extends Error {
  constructor(point) {
    super(`simulated crash at ${point}`);
    this.name = 'SimulatedCrash';
    this.code = 'simulated_crash';
    this.point = point;
  }
}

function nowIso(value) {
  if (value === undefined) return new Date().toISOString();
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new UpdateFailure('invalid_time', 'now must be a Date, ISO timestamp or epoch milliseconds');
  return date.toISOString();
}

// ---------------------------------------------------------------------------
// Filesystem helpers (all sync: one operation at a time under a state lock)
// ---------------------------------------------------------------------------

function layoutFor(rootAbs) {
  const state = join(rootAbs, 'state');
  return {
    root: rootAbs,
    app: join(rootAbs, 'app'),
    data: join(rootAbs, 'data'),
    state,
    install: join(state, 'install.json'),
    audit: join(state, 'audit.json'),
    consent: join(state, 'pending-consent.json'),
    journal: join(state, 'journal.json'),
    lockDir: join(state, 'update.lock'),
    candidates: join(state, 'candidates'),
    backups: join(state, 'backups'),
    staging: join(state, 'staging'),
  };
}

function safeJoin(base, rel, code = 'unsafe_path') {
  if (typeof rel !== 'string' || rel.length === 0 || rel.startsWith('/') || rel.includes('\\') || rel.includes('\0')) {
    throw new UpdateFailure(code, `unsafe relative path: ${String(rel)}`);
  }
  const parts = rel.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new UpdateFailure(code, `unsafe relative path: ${rel}`);
  }
  const out = resolve(base, ...parts);
  if (out !== base && !out.startsWith(base + sep)) throw new UpdateFailure(code, `path escapes its root: ${rel}`);
  return out;
}

function stagingDirFor(l, key) {
  if (!STAGING_KEY_RE.test(String(key))) throw new UpdateFailure('journal_corrupt', 'invalid staging key in journal');
  return join(l.staging, key);
}

function readJsonStrict(file, code) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    throw new UpdateFailure(code, `cannot read ${file}: ${error.code ?? error.message}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new UpdateFailure(code, `invalid JSON in ${file}`);
  }
}

function fsyncDir(dir) {
  try {
    const fd = openSync(dir, 'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
  } catch { /* directory fsync is best-effort on some filesystems */ }
}

function fsyncFile(file) {
  const fd = openSync(file, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function writeFileBytes(file, data, mode = 0o644) {
  const fd = openSync(file, 'wx', mode);
  try {
    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  chmodSync(file, mode);
}

function writeFileAtomic(file, data, mode = 0o644) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    writeFileBytes(tmp, data, mode);
    renameSync(tmp, file);
    fsyncDir(dirname(file));
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

function writeJsonAtomic(file, value, mode = 0o600) {
  writeFileAtomic(file, Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8'), mode);
}

function inventoryTree(base) {
  const out = [];
  if (!existsSync(base)) return out;
  const walk = (dir, prefix) => {
    const names = readdirSync(dir).sort();
    for (const name of names) {
      const abs = join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) throw new UpdateFailure('unsupported_symlink', `symlinks are not supported by the update workflow: ${rel}`);
      if (st.isDirectory()) walk(abs, rel);
      else if (st.isFile()) out.push({ path: rel, bytes: st.size, sha256: sha256(readFileSync(abs)) });
      else throw new UpdateFailure('unsupported_file_type', `unsupported file type: ${rel}`);
    }
  };
  walk(base, '');
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out;
}

function inventoryBytes(inventory) {
  return inventory.reduce((total, entry) => total + entry.bytes, 0);
}

function sameInventory(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Copy a tree of regular files and directories; refuse symlinks and special files. */
function copyTree(src, dst) {
  const rootStat = lstatSync(src);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new UpdateFailure('not_a_directory', `expected a regular directory: ${src}`);
  mkdirSync(dst, { recursive: true });
  for (const name of readdirSync(src).sort()) {
    const from = join(src, name);
    const to = join(dst, name);
    const st = lstatSync(from);
    if (st.isSymbolicLink()) throw new UpdateFailure('unsupported_symlink', `refusing to copy symlink: ${name}`);
    if (st.isDirectory()) copyTree(from, to);
    else if (st.isFile()) {
      copyFileSync(from, to, fsConstants.COPYFILE_EXCL);
      chmodSync(to, st.mode & 0o777);
      fsyncFile(to);
    } else {
      throw new UpdateFailure('unsupported_file_type', `refusing to copy special file: ${name}`);
    }
  }
  fsyncDir(dst);
}

// ---------------------------------------------------------------------------
// macOS app-bundle safety gate (V6.4 §8 D08)
//
// The content updater cannot verify an .app code signature, replace
// Contents/_CodeSignature, or re-sign the bundle after changing a file. A
// content-only apply to a signed bundle therefore invalidates its seal while
// leaving Info.plist/version and the signature untouched. No signed app-bundle
// updater path exists in this module, so bundle-shaped installs or candidate
// targets are refused at preview and (again, defensively) at apply before any
// consent record, backup, staging copy or installed file is touched.
// ---------------------------------------------------------------------------

const APP_BUNDLE_REFUSAL_CODE = 'unsupported_app_bundle';
const APP_BUNDLE_REQUIRED_CAPABILITY = 'signed_app_bundle_updater';
const BUNDLE_PATH_RE = /\.(?:app|framework|bundle|dylib|xpc|appex)$/i;
const BUNDLE_CONTENTS_MARKERS = new Set(['macos', 'frameworks', 'helpers', 'library']);

/**
 * Return a marker when a managed-relative path is (or enters) a macOS app
 * bundle, framework/library or code-signature area. Used for both the managed
 * `<root>/app` tree and candidate artifact targets.
 */
function bundlePathMarker(value) {
  if (typeof value !== 'string' || value.length === 0) return null;
  const parts = value.split('/');
  const lower = parts.map((part) => part.toLowerCase());
  for (let index = 0; index < lower.length; index += 1) {
    const part = lower[index];
    if (part === 'info.plist') return { reason: 'info_plist', path: parts.slice(0, index + 1).join('/') };
    if (part === '_codesignature') return { reason: 'code_signature_directory', path: parts.slice(0, index + 1).join('/') };
    if (BUNDLE_PATH_RE.test(part)) return { reason: 'bundle_or_library_path', path: parts.slice(0, index + 1).join('/') };
    if (part === 'contents' && index + 1 < lower.length && BUNDLE_CONTENTS_MARKERS.has(lower[index + 1])) {
      return { reason: `contents_${lower[index + 1]}`, path: parts.slice(0, index + 2).join('/') };
    }
  }
  return null;
}

/**
 * Scan the managed app tree for bundle markers without following symlinks.
 * A scan that cannot complete fails closed (reason bundle_scan_failed).
 */
function scanAppTreeForBundle(appDir) {
  let rootStat;
  try { rootStat = lstatSync(appDir); } catch { return null; }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return null;
  let found = null;
  const visit = (abs, rel) => {
    if (found) return;
    let names;
    try {
      names = readdirSync(abs).sort();
    } catch (error) {
      found = { reason: 'bundle_scan_failed', path: rel || '.', error: error.code ?? error.message };
      return;
    }
    for (const name of names) {
      if (found) return;
      const childAbs = join(abs, name);
      const childRel = rel ? `${rel}/${name}` : name;
      const marker = bundlePathMarker(childRel);
      if (marker) { found = marker; return; }
      let st;
      try {
        st = lstatSync(childAbs);
      } catch (error) {
        found = { reason: 'bundle_scan_failed', path: childRel, error: error.code ?? error.message };
        return;
      }
      if (st.isSymbolicLink()) continue; // never follow; the inventory gate refuses symlinks in plain trees
      if (st.isDirectory()) visit(childAbs, childRel);
    }
  };
  visit(appDir, '');
  return found;
}

/** Markers in the managed root itself: a .app path or a bundle at <root>/Contents. */
function managedRootBundleMarker(l) {
  const rootParts = resolve(l.root).split(sep).filter(Boolean);
  const appPart = rootParts.find((part) => /\.app$/i.test(part));
  if (appPart) return { scope: 'managed_root', reason: 'root_path_is_app_bundle', path: appPart };
  for (const rel of ['Contents/Info.plist', 'Contents/MacOS', 'Contents/_CodeSignature', 'Contents/Frameworks']) {
    let st;
    try { st = lstatSync(join(l.root, ...rel.split('/'))); } catch { continue; }
    if (!st.isSymbolicLink()) return { scope: 'managed_root', reason: 'root_has_bundle_contents', path: rel };
  }
  let names = [];
  try { names = readdirSync(l.root); } catch { /* the workspace check already requires a readable root */ }
  for (const name of names.sort()) {
    if (/\.app$/i.test(name)) return { scope: 'managed_root', reason: 'root_contains_app_bundle_directory', path: name };
  }
  return null;
}

/**
 * Managed-install half of the app-bundle safety decision (root + `<root>/app`
 * tree only, no candidate manifest). Returns null for plain managed content,
 * or the unsupported_app_bundle refusal object. Shared by preview, apply and
 * the read-only status helper so all three report the same decision.
 */
function detectManagedAppBundleRefusal(l) {
  const rootMarker = managedRootBundleMarker(l) ?? (() => {
    const marker = scanAppTreeForBundle(l.app);
    return marker ? { scope: 'managed_app_tree', ...marker } : null;
  })();
  if (rootMarker) {
    const where = rootMarker.path ? ` (${rootMarker.reason}: ${rootMarker.path})` : '';
    const cannotScan = rootMarker.reason === 'bundle_scan_failed';
    return {
      code: APP_BUNDLE_REFUSAL_CODE,
      scope: rootMarker.scope,
      reason: rootMarker.reason,
      path: rootMarker.path ?? null,
      target: null,
      requiredCapability: APP_BUNDLE_REQUIRED_CAPABILITY,
      message: cannotScan
        ? `the app-bundle safety scan of the managed install could not complete${where}; refusing the update before consent or any file change because an app bundle cannot be ruled out`
        : `macOS app bundle detected in the managed install${where}; this updater only handles plain content files and has no signed app-bundle path (it cannot verify or re-sign the code signature), so the update is refused before consent or any file change`,
    };
  }
  return null;
}

/**
 * The single safety decision used by preview and apply. Returns null for plain
 * managed content, or an explicit unsupported_app_bundle refusal object.
 */
function detectAppBundleRefusal(l, manifest) {
  const managedRefusal = detectManagedAppBundleRefusal(l);
  if (managedRefusal) return managedRefusal;
  for (const artifact of manifest.artifacts) {
    const marker = bundlePathMarker(artifact.target);
    if (!marker) continue;
    return {
      code: APP_BUNDLE_REFUSAL_CODE,
      scope: 'candidate_target',
      reason: marker.reason,
      path: artifact.target,
      target: artifact.target,
      requiredCapability: APP_BUNDLE_REQUIRED_CAPABILITY,
      message: `candidate target "${artifact.target}" is inside or names a macOS app-bundle/signed area (${marker.reason}); this updater cannot verify or re-sign an app bundle and has no signed app-bundle path, so the update is refused before consent or any file change`,
    };
  }
  return null;
}

function appBundleSafetyView(refusal) {
  return {
    ok: false, code: refusal.code, scope: refusal.scope, reason: refusal.reason,
    path: refusal.path, target: refusal.target, requiredCapability: refusal.requiredCapability,
  };
}

/**
 * Read-only app-bundle safety view for `GET /api/v1/updates/status`: the same
 * managed-install decision that preview/apply use, without a candidate
 * manifest, install lock, journal recovery or any file/state write. Returns
 * null for a plain (or uninitialized/missing) root; a caller merges the field
 * only when this is non-null. Any unexpected scan error fails closed.
 */
export function appBundleSafetyForRoot({ root } = {}) {
  if (typeof root !== 'string' || root.length === 0) return null;
  try {
    const rootAbs = resolve(root);
    if (!existsSync(rootAbs) || !lstatSync(rootAbs).isDirectory()) return null;
    const refusal = detectManagedAppBundleRefusal(layoutFor(rootAbs));
    return refusal ? appBundleSafetyView(refusal) : null;
  } catch {
    return appBundleSafetyView({
      code: APP_BUNDLE_REFUSAL_CODE, scope: 'managed_root', reason: 'bundle_scan_failed',
      path: null, target: null, requiredCapability: APP_BUNDLE_REQUIRED_CAPABILITY,
    });
  }
}

function readInstall(l) {
  const raw = readJsonStrict(l.install, 'state_corrupt');
  const check = validateInstallState(raw);
  if (!check.ok) {
    const first = check.errors[0];
    throw new UpdateFailure(first.code, first.message, { errors: check.errors.map(({ code, field }) => ({ code, field })) });
  }
  return raw;
}

function readAudit(l) {
  if (!existsSync(l.audit)) return { schemaVersion: 1, entries: [] };
  const raw = readJsonStrict(l.audit, 'audit_corrupt');
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.entries)) throw new UpdateFailure('audit_corrupt', 'audit.json must be {schemaVersion, entries[]}');
  return { schemaVersion: 1, entries: raw.entries.slice(-MAX_AUDIT_ENTRIES) };
}

function recordAudit(l, entry) {
  const audit = readAudit(l);
  const entries = appendAuditEntry(audit.entries, entry, MAX_AUDIT_ENTRIES);
  writeJsonAtomic(l.audit, { schemaVersion: 1, entries }, 0o600);
}

function recordAuditSafe(l, entry) {
  try {
    recordAudit(l, entry);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Lock + interrupted-update recovery
// ---------------------------------------------------------------------------

function acquireLock(l, atMs) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      mkdirSync(l.lockDir);
      writeFileSync(join(l.lockDir, 'owner.json'), JSON.stringify({ pid: process.pid, at: new Date(atMs).toISOString() }), { flag: 'wx', mode: 0o600 });
      return {
        release() { rmSync(l.lockDir, { recursive: true, force: true }); },
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw new UpdateFailure('lock_failed', `cannot acquire update lock: ${error.code ?? error.message}`);
      let heldAtMs = NaN;
      try {
        heldAtMs = Date.parse(JSON.parse(readFileSync(join(l.lockDir, 'owner.json'), 'utf8')).at);
      } catch { /* fall through to directory mtime */ }
      if (!Number.isFinite(heldAtMs)) {
        try { heldAtMs = lstatSync(l.lockDir).mtimeMs; } catch { /* ignore */ }
      }
      if (Number.isFinite(heldAtMs) && atMs - heldAtMs > LOCK_STALE_MS) {
        // Stale lock from a crashed process: the journal, if any, is recovered
        // right after the lock is taken.
        rmSync(l.lockDir, { recursive: true, force: true });
        continue;
      }
      throw new UpdateFailure('update_in_progress', 'another update operation holds the install lock', {
        heldAt: Number.isFinite(heldAtMs) ? new Date(heldAtMs).toISOString() : null,
      });
    }
  }
  throw new UpdateFailure('update_in_progress', 'another update operation holds the install lock');
}

function verifyBackup(l, backupId) {
  if (typeof backupId !== 'string' || !BACKUP_ID_RE.test(backupId)) throw new UpdateFailure('backup_not_found', 'invalid backup id');
  const dir = join(l.backups, backupId);
  const manifestPath = join(dir, 'backup.json');
  if (!existsSync(manifestPath)) throw new UpdateFailure('backup_not_found', `backup ${backupId} does not exist`);
  const manifest = readJsonStrict(manifestPath, 'backup_corrupt');
  if (!manifest || manifest.schema !== BACKUP_SCHEMA || manifest.schemaVersion !== 1) throw new UpdateFailure('backup_corrupt', `backup ${backupId} has an unsupported schema`);
  if (manifest.backupId !== backupId) throw new UpdateFailure('backup_corrupt', `backup ${backupId} manifest names a different backup`);
  if (!Array.isArray(manifest.appInventory) || !Array.isArray(manifest.dataInventory)) throw new UpdateFailure('backup_corrupt', `backup ${backupId} has no inventories`);
  const installCheck = validateInstallState(manifest.fromInstall);
  if (!installCheck.ok) throw new UpdateFailure('backup_corrupt', `backup ${backupId} holds an invalid install receipt`);
  if (manifest.fromVersion !== manifest.fromInstall.version
    || manifest.fromChannel !== manifest.fromInstall.channel
    || manifest.dataSchemaVersion !== manifest.fromInstall.dataSchemaVersion) {
    throw new UpdateFailure('backup_corrupt', `backup ${backupId} receipt and install snapshot disagree`);
  }
  const appDir = join(dir, 'app');
  const dataDir = join(dir, 'data');
  if (!existsSync(appDir) || !existsSync(dataDir)) throw new UpdateFailure('backup_corrupt', `backup ${backupId} is incomplete`);
  const appNow = inventoryTree(appDir);
  const dataNow = inventoryTree(dataDir);
  if (!sameInventory(appNow, manifest.appInventory)) throw new UpdateFailure('backup_corrupt', `backup ${backupId} app content no longer matches its inventory`);
  if (!sameInventory(dataNow, manifest.dataInventory)) throw new UpdateFailure('backup_corrupt', `backup ${backupId} data content no longer matches its inventory`);
  return manifest;
}

/** Restore <root>/app from a verified backup, then delete the staging copy. */
function restoreAppFromBackup(l, backupManifest, stagingKey) {
  const stagingBase = stagingDirFor(l, stagingKey);
  rmSync(stagingBase, { recursive: true, force: true });
  mkdirSync(stagingBase, { recursive: true, mode: 0o700 });
  try {
    const fresh = join(stagingBase, 'app');
    copyTree(join(l.backups, backupManifest.backupId, 'app'), fresh);
    const freshInventory = inventoryTree(fresh);
    if (!sameInventory(freshInventory, backupManifest.appInventory)) throw new UpdateFailure('backup_corrupt', 'staged restore does not match the backup inventory');
    const displaced = join(stagingBase, 'app-displaced');
    let movedOld = false;
    try {
      if (existsSync(l.app)) {
        renameSync(l.app, displaced);
        movedOld = true;
      }
      renameSync(fresh, l.app);
      if (!sameInventory(inventoryTree(l.app), backupManifest.appInventory)) throw new UpdateFailure('restore_verify_failed', 'restored app does not match the backup inventory');
    } catch (error) {
      try {
        if (movedOld && existsSync(displaced)) {
          if (existsSync(l.app)) rmSync(l.app, { recursive: true, force: true });
          renameSync(displaced, l.app);
        }
      } catch { /* the journal stays for the next recovery attempt */ }
      throw error;
    }
    fsyncDir(l.root);
  } finally {
    rmSync(stagingBase, { recursive: true, force: true });
  }
}

/**
 * Recover an interrupted apply/rollback from state/journal.json. For every
 * non-committed phase this restores the verified backup app and writes the
 * journal's restoreInstall receipt (the pre-update state for an apply, the
 * rollback target state for a rollback); owner data is never touched.
 */
function recoverJournal(l, at, { failedAttempt = false } = {}) {
  if (!existsSync(l.journal)) return null;
  const journal = readJsonStrict(l.journal, 'journal_corrupt');
  if (!journal || journal.schema !== JOURNAL_SCHEMA || journal.schemaVersion !== 1) throw new UpdateFailure('journal_corrupt', 'journal.json has an unsupported schema');
  if (journal.phase === 'committed') {
    rmSync(l.journal, { force: true });
    if (typeof journal.applyId === 'string' && STAGING_KEY_RE.test(journal.applyId)) rmSync(stagingDirFor(l, journal.applyId), { recursive: true, force: true });
    rmSync(l.consent, { force: true });
    return { recovered: false, committed: true };
  }
  if (typeof journal.applyId !== 'string' || !STAGING_KEY_RE.test(journal.applyId)) throw new UpdateFailure('journal_corrupt', 'journal has an invalid applyId');
  const restoreInstall = journal.restoreInstall;
  const check = validateInstallState(restoreInstall);
  if (!check.ok) throw new UpdateFailure('journal_corrupt', 'journal carries an invalid restore install receipt');
  let backup;
  try {
    backup = verifyBackup(l, journal.backupId);
  } catch (error) {
    throw new UpdateFailure('recovery_failed', `cannot recover interrupted update: ${error.message}`, { backupId: journal.backupId ?? null });
  }
  restoreAppFromBackup(l, backup, `recovery-${randomBytes(8).toString('hex')}`);
  writeJsonAtomic(l.install, restoreInstall, 0o600);
  rmSync(l.journal, { force: true });
  rmSync(stagingDirFor(l, journal.applyId), { recursive: true, force: true });
  rmSync(l.consent, { force: true });
  const candidateIdForAudit = typeof journal.candidateId === 'string' && CANDIDATE_ID_RE.test(journal.candidateId) ? journal.candidateId : null;
  recordAuditSafe(l, {
    at, action: 'recovery', outcome: 'rolled_back', code: 'interrupted_update_recovered',
    candidateId: candidateIdForAudit, backupId: journal.backupId,
    fromVersion: journal.fromInstall?.version ?? null, toVersion: restoreInstall.version,
    ...(failedAttempt ? { failedAttempt: true } : {}),
  });
  return { recovered: true, backupId: journal.backupId, version: restoreInstall.version };
}

/**
 * Run one operation under the install lock, recovering any interrupted journal
 * first. UpdateFailure is converted to a plain `{ok:false, code, message}` result.
 */
function workspace(rootInput, nowValue, fn) {
  let lock = null;
  try {
    const at = nowIso(nowValue);
    const atMs = Date.parse(at);
    if (typeof rootInput !== 'string' || rootInput.length === 0) throw new UpdateFailure('invalid_root', '--root <dir> is required');
    const rootAbs = resolve(rootInput);
    if (!existsSync(rootAbs) || !lstatSync(rootAbs).isDirectory()) throw new UpdateFailure('not_initialized', `install root is not a directory: ${rootAbs}`);
    const l = layoutFor(rootAbs);
    if (!existsSync(l.install)) throw new UpdateFailure('not_initialized', `install root has no state/install.json: ${rootAbs}; run init first`);
    lock = acquireLock(l, atMs);
    const recovery = recoverJournal(l, at, { failedAttempt: true });
    return fn({ l, at, atMs, recovery });
  } catch (error) {
    if (error instanceof SimulatedCrash) throw error;
    if (error instanceof UpdateFailure) {
      return { ok: false, code: error.code, message: error.message, ...(error.extra ?? {}) };
    }
    throw error;
  } finally {
    if (lock) {
      try { lock.release(); } catch { /* lock is stale-guarded */ }
    }
  }
}

// ---------------------------------------------------------------------------
// Manifest + candidate staging
// ---------------------------------------------------------------------------

function parseManifestBytes(bytes) {
  let raw;
  try {
    raw = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new UpdateFailure('manifest_invalid_json', 'manifest.json is not valid JSON');
  }
  const check = validateUpdateManifest(raw);
  if (!check.ok) {
    const first = check.errors[0];
    throw new UpdateFailure(first.code, first.message, { errors: check.errors.map(({ code, field }) => ({ code, field })) });
  }
  return raw;
}

function readSourceManifest(sourceInput) {
  if (typeof sourceInput !== 'string' || sourceInput.length === 0) throw new UpdateFailure('invalid_source', '--source <candidate-dir> is required');
  const sourceAbs = resolve(sourceInput);
  if (!existsSync(sourceAbs) || !lstatSync(sourceAbs).isDirectory()) throw new UpdateFailure('invalid_source', `candidate source is not a directory: ${sourceAbs}`);
  const sourceReal = realpathSync(sourceAbs);
  const manifestPath = join(sourceReal, 'manifest.json');
  let stat;
  try { stat = lstatSync(manifestPath); } catch { throw new UpdateFailure('manifest_missing', 'candidate source has no manifest.json'); }
  if (!stat.isFile() || stat.isSymbolicLink()) throw new UpdateFailure('manifest_invalid', 'manifest.json must be a regular file');
  if (stat.size > UPDATE_LIMITS.manifestBytes) throw new UpdateFailure('manifest_too_large', `manifest.json exceeds ${UPDATE_LIMITS.manifestBytes} bytes`);
  let manifestReal;
  try { manifestReal = realpathSync(manifestPath); } catch { throw new UpdateFailure('manifest_invalid', 'manifest.json cannot be resolved'); }
  if (!manifestReal.startsWith(sourceReal + sep)) throw new UpdateFailure('unsafe_artifact_path', 'manifest.json resolves outside the candidate source');
  const manifestBytes = readFileSync(manifestReal);
  const manifest = parseManifestBytes(manifestBytes);
  return { sourceReal, manifestBytes, manifestDigest: sha256(manifestBytes), manifest };
}

function verifyArtifactsInDir(baseDir, manifest) {
  const baseReal = realpathSync(baseDir);
  for (const artifact of manifest.artifacts) {
    const candidatePath = safeJoin(baseReal, artifact.path, 'unsafe_artifact_path');
    let real;
    try { real = realpathSync(candidatePath); } catch { throw new UpdateFailure('artifact_missing', `artifact ${artifact.path} is missing`); }
    if (!real.startsWith(baseReal + sep)) throw new UpdateFailure('unsafe_artifact_path', `artifact ${artifact.path} resolves outside its directory`);
    const st = lstatSync(real);
    if (!st.isFile()) throw new UpdateFailure('artifact_not_regular_file', `artifact ${artifact.path} is not a regular file`);
    if ((st.mode & 0o111) !== 0) throw new UpdateFailure('artifact_executable', `artifact ${artifact.path} carries executable permission bits; payloads are content files only`);
    if (st.size !== artifact.bytes) throw new UpdateFailure('artifact_size_mismatch', `artifact ${artifact.path} is ${st.size} bytes, manifest says ${artifact.bytes}`);
    const bytes = readFileSync(real);
    if (sha256(bytes) !== artifact.sha256) throw new UpdateFailure('artifact_sha256_mismatch', `artifact ${artifact.path} does not match its manifest sha256`);
  }
}

function stageCandidate(l, sourceReal, manifestBytes, manifest, manifestDigest, candidateId, channel, at) {
  const channelDir = join(l.candidates, channel);
  mkdirSync(channelDir, { recursive: true, mode: 0o700 });
  const dest = join(channelDir, candidateId);
  const tmp = join(channelDir, `.tmp-${randomBytes(6).toString('hex')}`);
  try {
    mkdirSync(tmp, { recursive: true, mode: 0o700 });
    writeFileBytes(join(tmp, 'manifest.json'), manifestBytes, 0o600);
    // Carry the optional detached signature envelope with the staged manifest.
    // The engine does not verify it (the runtime route gate does); it must
    // simply stay byte-identical so preview/apply can re-verify the staged copy.
    const sigPath = join(sourceReal, UPDATE_SIGNATURE_FILENAME);
    if (existsSync(sigPath)) {
      const sigStat = lstatSync(sigPath);
      if (!sigStat.isFile() || sigStat.isSymbolicLink() || sigStat.size > UPDATE_SIGNATURE_MAX_BYTES) {
        throw new UpdateFailure('update_signature_invalid', 'detached signature envelope is not a regular file');
      }
      writeFileBytes(join(tmp, UPDATE_SIGNATURE_FILENAME), readFileSync(sigPath), 0o600);
    }
    for (const artifact of manifest.artifacts) {
      const from = safeJoin(sourceReal, artifact.path, 'unsafe_artifact_path');
      const to = safeJoin(tmp, artifact.path, 'unsafe_artifact_path');
      mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
      copyFileSync(from, to, fsConstants.COPYFILE_EXCL);
      chmodSync(to, 0o644);
      const bytes = readFileSync(to);
      if (bytes.length !== artifact.bytes || sha256(bytes) !== artifact.sha256) throw new UpdateFailure('staged_artifact_mismatch', `staged artifact ${artifact.path} failed verification`);
    }
    writeJsonAtomic(join(tmp, '.staged.json'), {
      schema: 'shall-update-staged', schemaVersion: 1, candidateId, channel, version: manifest.version,
      manifestDigest, stagedAt: at, source: sourceReal,
    }, 0o600);
    rmSync(dest, { recursive: true, force: true });
    renameSync(tmp, dest);
    fsyncDir(channelDir);
  } catch (error) {
    rmSync(tmp, { recursive: true, force: true });
    throw error;
  }
}

function verifyStagedCandidate(l, install, candidateId) {
  if (typeof candidateId !== 'string' || !CANDIDATE_ID_RE.test(candidateId)) throw new UpdateFailure('candidate_not_found', 'invalid candidate id');
  const dir = join(l.candidates, install.channel, candidateId);
  if (!dir.startsWith(l.candidates + sep)) throw new UpdateFailure('unsafe_path', 'candidate path escapes the candidates directory');
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) throw new UpdateFailure('candidate_not_found', `no staged candidate "${candidateId}" on channel "${install.channel}"`);
  const manifestPath = join(dir, 'manifest.json');
  let stat;
  try { stat = lstatSync(manifestPath); } catch { throw new UpdateFailure('candidate_integrity_failed', 'staged candidate has no manifest.json'); }
  if (!stat.isFile() || stat.isSymbolicLink()) throw new UpdateFailure('candidate_integrity_failed', 'staged manifest must be a regular file');
  if (stat.size > UPDATE_LIMITS.manifestBytes) throw new UpdateFailure('candidate_integrity_failed', 'staged manifest is too large');
  const manifestBytes = readFileSync(manifestPath);
  const manifest = parseManifestBytes(manifestBytes);
  const manifestDigest = sha256(manifestBytes);
  if (makeCandidateId(manifest.version, manifestDigest) !== candidateId) throw new UpdateFailure('candidate_id_mismatch', 'candidate id no longer matches its manifest digest');
  if (manifest.channel !== install.channel) throw new UpdateFailure('channel_mismatch', `staged candidate channel "${manifest.channel}" does not match install channel "${install.channel}"`);
  verifyArtifactsInDir(dir, manifest);
  return { dir, manifest, manifestBytes, manifestDigest, candidateId };
}

function resolveStagedCandidateId(l, channel, candidateId) {
  if (candidateId !== undefined) {
    if (typeof candidateId !== 'string' || !CANDIDATE_ID_RE.test(candidateId)) throw new UpdateFailure('candidate_not_found', 'invalid candidate id');
    return candidateId;
  }
  const channelDir = join(l.candidates, channel);
  if (!existsSync(channelDir)) throw new UpdateFailure('no_staged_candidate', `no staged candidate on channel "${channel}"; run check first`);
  const ids = readdirSync(channelDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && CANDIDATE_ID_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (ids.length === 0) throw new UpdateFailure('no_staged_candidate', `no staged candidate on channel "${channel}"; run check first`);
  if (ids.length > 1) throw new UpdateFailure('candidate_ambiguous', `multiple staged candidates on channel "${channel}"; pass --candidate <id>`, { candidates: ids });
  return ids[0];
}

function measureDisk(l) {
  try {
    const stats = statfsSync(l.root);
    const availableBytes = Number(stats.bavail) * Number(stats.bsize);
    return Number.isFinite(availableBytes) ? availableBytes : NaN;
  } catch {
    return NaN;
  }
}

function normalizedReserve(reserveBytes) {
  return (Number.isFinite(reserveBytes) && reserveBytes >= 0) ? reserveBytes : DEFAULT_DISK_RESERVE_BYTES;
}

function hit(point, hook) {
  return hook === point || (Array.isArray(hook) && hook.includes(point));
}

function maybeFault(__faultAt, point, __simulateCrashAt) {
  if (hit(point, __simulateCrashAt)) throw new SimulatedCrash(point);
  if (hit(point, __faultAt)) throw new UpdateFailure('injected_fault', `simulated failure at ${point}`);
}

// ---------------------------------------------------------------------------
// Public API — init / status / channel
// ---------------------------------------------------------------------------

/**
 * Create a managed install fixture (also used by tests). Requires a new or empty
 * directory. `files` maps safe app-relative paths to string/Buffer content.
 */
export function initializeInstall({ root, version, channel = DEFAULT_CHANNEL, dataSchemaVersion = 1, files, now } = {}) {
  try {
    const at = nowIso(now);
    if (typeof root !== 'string' || root.length === 0) return { ok: false, code: 'invalid_root', message: 'root is required' };
    const rootAbs = resolve(root);
    if (existsSync(rootAbs) && !lstatSync(rootAbs).isDirectory()) return { ok: false, code: 'invalid_root', message: 'root exists and is not a directory' };
    if (existsSync(rootAbs) && readdirSync(rootAbs).length > 0) return { ok: false, code: 'root_not_empty', message: 'initializeInstall requires a new or empty directory' };
    if (!isSemver(version)) return { ok: false, code: 'invalid_version', message: 'version must be semver' };
    if (!UPDATE_CHANNELS.includes(channel)) return { ok: false, code: 'invalid_channel', message: `channel must be one of ${UPDATE_CHANNELS.join(', ')}` };
    if (!(Number.isInteger(dataSchemaVersion) && dataSchemaVersion >= 1)) return { ok: false, code: 'invalid_data_schema_version', message: 'dataSchemaVersion must be an integer >= 1' };
    mkdirSync(rootAbs, { recursive: true });
    const l = layoutFor(rootAbs);
    for (const dir of [l.app, l.data, l.state, l.candidates, l.backups, l.staging]) mkdirSync(dir, { recursive: true });
    const appFiles = files ?? { 'main.js': `// Vanthor local install ${version}\nexport const VERSION = ${JSON.stringify(version)};\n` };
    for (const [rel, content] of Object.entries(appFiles)) {
      const target = safeJoin(l.app, rel, 'unsafe_artifact_target');
      mkdirSync(dirname(target), { recursive: true });
      writeFileBytes(target, Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8'), 0o644);
    }
    const install = {
      schema: UPDATE_INSTALL_SCHEMA, schemaVersion: UPDATE_INSTALL_SCHEMA_VERSION,
      installId: randomUUID(), version, channel, dataSchemaVersion,
      autoInstall: false, revision: 0, installedAt: at, files: inventoryTree(l.app),
      backupId: null, previousVersion: null,
    };
    writeJsonAtomic(l.install, install, 0o600);
    writeJsonAtomic(l.audit, { schemaVersion: 1, entries: [{ at, action: 'init', outcome: 'success', code: null, fromVersion: null, toVersion: version, candidateId: null }] }, 0o600);
    return { ok: true, root: rootAbs, installId: install.installId, version, channel, dataSchemaVersion, autoInstall: false };
  } catch (error) {
    if (error instanceof UpdateFailure) return { ok: false, code: error.code, message: error.message };
    throw error;
  }
}

/** Read-only view of the managed install (runs recovery first if a journal exists). */
export function getStatus({ root, now } = {}) {
  return workspace(root, now, ({ l, recovery }) => {
    const install = readInstall(l);
    const audit = readAudit(l).entries;
    const backups = existsSync(l.backups)
      ? readdirSync(l.backups, { withFileTypes: true }).filter((entry) => entry.isDirectory() && BACKUP_ID_RE.test(entry.name)).map((entry) => entry.name).sort()
      : [];
    const stagedCandidates = {};
    for (const channel of UPDATE_CHANNELS) {
      const dir = join(l.candidates, channel);
      stagedCandidates[channel] = existsSync(dir)
        ? readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && CANDIDATE_ID_RE.test(entry.name)).map((entry) => entry.name).sort()
        : [];
    }
    return {
      ok: true, installId: install.installId, version: install.version, channel: install.channel,
      dataSchemaVersion: install.dataSchemaVersion, revision: install.revision, autoInstall: false,
      backupId: install.backupId, previousVersion: install.previousVersion, installedAt: install.installedAt,
      stagedCandidates, backups, pendingConsent: existsSync(l.consent),
      audit: { count: audit.length, recent: summarizeAudit(audit, 5) },
      ...(recovery ? { recovery } : {}),
    };
  });
}

/** Switch the followed channel. Invalidates any pending preview consent. */
export function setChannel({ root, channel, now } = {}) {
  return workspace(root, now, ({ l, at }) => {
    if (!UPDATE_CHANNELS.includes(channel)) throw new UpdateFailure('invalid_channel', `channel must be one of ${UPDATE_CHANNELS.join(', ')}`);
    const install = readInstall(l);
    if (install.channel === channel) return { ok: true, channel, changed: false, version: install.version, revision: install.revision };
    rmSync(l.consent, { force: true });
    const next = { ...install, channel, revision: install.revision + 1 };
    writeJsonAtomic(l.install, next, 0o600);
    recordAuditSafe(l, { at, action: 'channel', outcome: 'success', code: null, fromVersion: install.version, toVersion: install.version, candidateId: null, detail: { from: install.channel, to: channel } });
    return { ok: true, channel, changed: true, previousChannel: install.channel, revision: next.revision };
  });
}

// ---------------------------------------------------------------------------
// Public API — check-now (local candidate validation + staging)
// ---------------------------------------------------------------------------

function auditFields(install, extra = {}) {
  return { fromVersion: install.version, channel: install.channel, ...extra };
}

/**
 * Check now against a local candidate directory. No network is involved.
 * Validates the manifest schema/schemaVersion, the channel, every artifact
 * sha256 and size, then stages a verified copy under
 * state/candidates/<channel>/<version>-<manifestDigest12>/.
 */
export function checkForUpdate({ root, source, now, updateSigningTrust } = {}) {
  const signing = beginSigningGate('check', { root, source, now, updateSigningTrust });
  if (!signing.ok) return signingRefusal('check', signing.verdict);
  return workspace(root, now, ({ l, at, recovery }) => {
    const install = readInstall(l);
    const parsed = readSourceManifest(source);
    const { sourceReal, manifestBytes, manifestDigest, manifest } = parsed;
    // Re-run the same gate inside the locked workspace before any write; the
    // observed manifest digest must still be exactly the verified subject.
    const gateCheck = callSigningGate('check', signing.gate, { root: l.root, source });
    if (!gateCheck.ok) return signingRefusal('check', gateCheck);
    if (gateCheck.manifestDigest !== manifestDigest) {
      return signingRefusal('check', {
        ok: false, code: UPDATE_SIGNATURE_CODES.manifestMismatch,
        message: 'candidate manifest changed after signature verification',
      });
    }
    const candidateId = makeCandidateId(manifest.version, manifestDigest);
    if (manifest.channel !== install.channel) {
      recordAuditSafe(l, { at, action: 'check', outcome: 'rejected', code: 'channel_mismatch', candidateId, ...auditFields(install, { toVersion: manifest.version }) });
      throw new UpdateFailure('channel_mismatch', `candidate is on channel "${manifest.channel}" but this install follows "${install.channel}"`);
    }
    verifyArtifactsInDir(sourceReal, manifest);
    const compatibility = evaluateCompatibility({ manifest, currentVersion: install.version, dataSchemaVersion: install.dataSchemaVersion });
    if (!compatibility.ok) {
      recordAuditSafe(l, { at, action: 'check', outcome: 'rejected', code: compatibility.code, candidateId, ...auditFields(install, { toVersion: manifest.version }) });
      return {
        ok: true, available: false, code: compatibility.code, message: compatibility.message,
        fromVersion: install.version, toVersion: manifest.version, kind: compatibility.kind ?? null,
        channel: install.channel, candidateId, autoInstall: false,
        ...(recovery ? { recovery } : {}),
      };
    }
    stageCandidate(l, sourceReal, manifestBytes, manifest, manifestDigest, candidateId, install.channel, at);
    // Re-verify the staged copy before reporting it available.
    verifyStagedCandidate(l, install, candidateId);
    recordAuditSafe(l, { at, action: 'check', outcome: 'staged', code: null, candidateId, ...auditFields(install, { toVersion: manifest.version }) });
    return {
      ok: true, available: true, candidateId, channel: install.channel, version: manifest.version,
      fromVersion: install.version, kind: compatibility.kind, manifestDigest,
      artifacts: manifest.artifacts.length, totalBytes: manifest.artifacts.reduce((total, artifact) => total + artifact.bytes, 0),
      staged: true, autoInstall: false, ...(recovery ? { recovery } : {}),
    };
  });
}

export const checkNow = checkForUpdate;

// ---------------------------------------------------------------------------
// Public API — preview (gates + one-time consent token)
// ---------------------------------------------------------------------------

/**
 * Gate preview. Requires a verified active-task count: unknown or > 0 blocks.
 * Removes any previous pending consent so only the newest preview is usable.
 * On success issues a one-time token bound to the install revision, candidate
 * manifest digest, backup id and expiry (default 15 minutes).
 */
export function previewUpdate({ root, candidateId, activeTasks, now, reserveBytes, updateSigningTrust } = {}) {
  const signing = beginSigningGate('preview', { root, candidateId, now, updateSigningTrust });
  if (!signing.ok) return signingRefusal('preview', signing.verdict, { candidateId });
  return workspace(root, now, ({ l, at, atMs, recovery }) => {
    const install = readInstall(l);
    // Re-run the same gate inside the locked workspace before removing a
    // consent or writing an audit row.
    const gateCheck = callSigningGate('preview', signing.gate, { root: l.root, candidateId });
    if (!gateCheck.ok) return signingRefusal('preview', gateCheck, { candidateId });
    rmSync(l.consent, { force: true });
    const id = resolveStagedCandidateId(l, install.channel, candidateId);
    let staged;
    try {
      staged = verifyStagedCandidate(l, install, id);
    } catch (error) {
      if (error instanceof UpdateFailure) {
        recordAuditSafe(l, { at, action: 'preview', outcome: 'blocked', code: error.code, candidateId: id, ...auditFields(install) });
        return {
          ok: false, code: error.code, message: error.message, candidateId: id, consent: null, autoInstall: false,
          gates: [], blockers: [{ gate: 'candidate', code: error.code, message: error.message }],
        };
      }
      throw error;
    }
    if (gateCheck.manifestDigest !== staged.manifestDigest) {
      return signingRefusal('preview', {
        ok: false, code: UPDATE_SIGNATURE_CODES.manifestMismatch,
        message: 'staged candidate manifest changed after signature verification',
      }, { candidateId: staged.candidateId });
    }
    const { manifest, manifestDigest } = staged;
    const compatibility = evaluateCompatibility({ manifest, currentVersion: install.version, dataSchemaVersion: install.dataSchemaVersion });
    const budget = failureBudget(readAudit(l).entries, { candidateId: id, nowMs: atMs });
    if (!compatibility.ok) {
      recordAuditSafe(l, { at, action: 'preview', outcome: 'blocked', code: compatibility.code, candidateId: id, ...auditFields(install, { toVersion: manifest.version }) });
      return {
        ok: false, code: compatibility.code, message: compatibility.message, candidateId: id,
        channel: install.channel, fromVersion: install.version, toVersion: manifest.version,
        kind: compatibility.kind ?? null, consent: null, autoInstall: false,
        gates: [{ id: 'compatibility', ok: false, code: compatibility.code }],
        blockers: [{ gate: 'compatibility', code: compatibility.code, message: compatibility.message }],
      };
    }
    const bundleRefusal = detectAppBundleRefusal(l, manifest);
    if (bundleRefusal) {
      recordAuditSafe(l, { at, action: 'preview', outcome: 'blocked', code: bundleRefusal.code, candidateId: id, ...auditFields(install, { toVersion: manifest.version }) });
      return {
        ok: false, code: bundleRefusal.code, message: bundleRefusal.message, candidateId: id,
        channel: install.channel, fromVersion: install.version, toVersion: manifest.version,
        kind: compatibility.kind ?? null, consent: null, autoInstall: false,
        gates: [{ id: 'appBundleSafety', ok: false, code: bundleRefusal.code, message: bundleRefusal.message }],
        blockers: [{ gate: 'appBundleSafety', code: bundleRefusal.code, message: bundleRefusal.message }],
        appBundleSafety: appBundleSafetyView(bundleRefusal),
      };
    }
    if (budget.blocked) {
      recordAuditSafe(l, { at, action: 'preview', outcome: 'blocked', code: 'too_many_failures', candidateId: id, ...auditFields(install, { toVersion: manifest.version }) });
      return {
        ok: false, code: 'too_many_failures', message: `too many recent failed attempts for this candidate (${budget.failures}); wait until ${budget.retryAfter}`,
        candidateId: id, retryAfter: budget.retryAfter, failures: budget.failures, consent: null, autoInstall: false,
        gates: [], blockers: [{ gate: 'failureBudget', code: 'too_many_failures', message: 'failed-attempt budget exhausted' }],
      };
    }
    const active = (typeof activeTasks === 'number' && Number.isInteger(activeTasks)) ? activeTasks : undefined;
    const channelDir = join(l.candidates, install.channel, id);
    const stagedCandidate = existsSync(channelDir) ? { ok: true } : { ok: false };

    let backup = { ok: false, code: 'backup_unavailable', message: 'cannot inventory app and owner data for backup' };
    let appInventory = null;
    let dataInventory = null;
    try {
      appInventory = inventoryTree(l.app);
      dataInventory = inventoryTree(l.data);
      backup = { ok: true, includes: ['app', 'data'], backupId: null };
    } catch (error) {
      backup = { ok: false, code: error instanceof UpdateFailure ? error.code : 'backup_unavailable', message: error.message };
    }
    const backupBytes = appInventory && dataInventory ? inventoryBytes(appInventory) + inventoryBytes(dataInventory) : NaN;
    const payloadBytes = manifest.artifacts.reduce((total, artifact) => total + artifact.bytes, 0);
    const reserve = normalizedReserve(reserveBytes);
    const availableBytes = measureDisk(l);
    const diskRequiredBytes = (Number.isFinite(backupBytes) ? backupBytes : 0) + payloadBytes + reserve + 8192;
    const report = buildPreviewGates({
      activeTasks: active, diskAvailableBytes: availableBytes, diskRequiredBytes, reserveBytes: reserve,
      backupBytes, payloadBytes, compatibility, backup,
    });
    report.gates.unshift({ id: 'candidate', ok: stagedCandidate.ok, detail: { candidateId: id, manifestDigest, artifacts: manifest.artifacts.length, payloadBytes } });
    const gates = report.gates;
    const blockers = report.blockers;
    if (!report.ok) {
      recordAuditSafe(l, { at, action: 'preview', outcome: 'blocked', code: blockers[0]?.code ?? 'blocked', candidateId: id, ...auditFields(install, { toVersion: manifest.version }) });
      return {
        ok: false, code: blockers[0]?.code ?? 'blocked', message: blockers[0]?.message ?? 'preview blocked',
        candidateId: id, channel: install.channel, fromVersion: install.version, toVersion: manifest.version,
        kind: compatibility.kind, gates, blockers, consent: null, backup: null, estimate: report.estimate, autoInstall: false,
      };
    }
    const nonce = randomBytes(16).toString('hex');
    const expiresAt = new Date(atMs + CONSENT_TTL_MS).toISOString();
    const backupId = `backup-${nonce.slice(0, 12)}`;
    const token = computeConsentToken({ nonce, installId: install.installId, revision: install.revision, candidateId: id, manifestDigest, backupId, expiresAt });
    const pending = {
      schema: CONSENT_SCHEMA, schemaVersion: 1, token, nonce, installId: install.installId, revision: install.revision,
      candidateId: id, manifestDigest, backupId, createdAt: at, expiresAt,
      fromVersion: install.version, toVersion: manifest.version, activeTasks: active,
    };
    writeJsonAtomic(l.consent, pending, 0o600);
    recordAuditSafe(l, { at, action: 'preview', outcome: 'ready', code: null, candidateId: id, ...auditFields(install, { toVersion: manifest.version }) });
    return {
      ok: true, candidateId: id, channel: install.channel, fromVersion: install.version, toVersion: manifest.version,
      kind: compatibility.kind, gates, blockers: [], estimate: report.estimate,
      backup: { backupId, includes: ['app', 'data'], bytes: backupBytes, dataInventoryEntries: dataInventory.length },
      consent: { required: true, token, expiresAt }, autoInstall: false,
      ...(recovery ? { recovery } : {}),
    };
  });
}

// ---------------------------------------------------------------------------
// Public API — apply (explicit consent + re-checked gates + backup/rollback)
// ---------------------------------------------------------------------------

export function applyUpdate({ root, candidateId, consentToken, activeTasks, now, reserveBytes, __faultAt, __simulateCrashAt, updateSigningTrust } = {}) {
  const signing = beginSigningGate('apply', { root, candidateId, now, updateSigningTrust });
  if (!signing.ok) return signingRefusal('apply', signing.verdict, { candidateId });
  return workspace(root, now, ({ l, at, atMs }) => {
    const install = readInstall(l);
    // Re-run the same gate inside the locked workspace before removing a
    // consent, writing an audit row, a backup or a journal.
    const gateCheck = callSigningGate('apply', signing.gate, { root: l.root, candidateId });
    if (!gateCheck.ok) return signingRefusal('apply', gateCheck, { candidateId });
    const audit = readAudit(l).entries;
    const block = (code, message, extra = {}) => {
      recordAuditSafe(l, { at, action: 'apply', outcome: 'blocked', code, candidateId: candidateId ?? null, ...auditFields(install, { toVersion: extra.toVersion ?? null }) });
      return { ok: false, code, message, ...extra, autoInstall: false };
    };
    if (!existsSync(l.consent)) return block('consent_required', 'an explicit preview consent token is required; run preview first');
    let pending;
    try { pending = readJsonStrict(l.consent, 'consent_invalid'); } catch { return block('consent_invalid', 'the pending consent record is unreadable'); }
    if (!pending || pending.schema !== CONSENT_SCHEMA || pending.schemaVersion !== 1 || typeof pending.token !== 'string' || typeof consentToken !== 'string') {
      return block('consent_invalid', 'the consent token or pending consent record is invalid');
    }
    const expected = Buffer.from(pending.token, 'hex');
    const received = Buffer.from(consentToken, 'hex');
    if (expected.length !== received.length || expected.length === 0 || !timingSafeEqual(expected, received)) {
      return block('consent_invalid', 'the consent token does not match the pending preview');
    }
    if (candidateId !== undefined && pending.candidateId !== candidateId) return block('consent_invalid', 'the consent token is bound to a different candidate');
    const id = pending.candidateId;
    if (typeof id !== 'string' || !CANDIDATE_ID_RE.test(id)) return block('consent_invalid', 'the pending consent names an invalid candidate');
    if (pending.installId !== install.installId || pending.revision !== install.revision) {
      return block('consent_stale', 'the install state changed since the preview; run preview again', { candidateId: id });
    }
    if (!(Number.isFinite(Date.parse(pending.expiresAt)) && atMs < Date.parse(pending.expiresAt))) {
      return block('consent_expired', 'the consent token has expired; run preview again', { candidateId: id });
    }
    // Final gate call at the consent boundary: the pending consent's staged
    // candidate must still verify against the same injected trust before the
    // single-use token is consumed.
    const finalCheck = callSigningGate('apply', signing.gate, { root: l.root, candidateId: id });
    if (!finalCheck.ok) return signingRefusal('apply', finalCheck, { candidateId: id });
    // Consume the token before any further check: consent is single-use.
    rmSync(l.consent, { force: true });

    const budget = failureBudget(audit, { candidateId: id, nowMs: atMs });
    if (budget.blocked) {
      return block('too_many_failures', `too many recent failed attempts for this candidate (${budget.failures}); wait until ${budget.retryAfter}`, { candidateId: id, retryAfter: budget.retryAfter, failures: budget.failures });
    }

    const failAttempt = (code, message, extra = {}) => {
      recordAuditSafe(l, { at, action: 'apply', outcome: 'failed', code, candidateId: id, ...auditFields(install, { toVersion: extra.toVersion ?? pending.toVersion }), ...(extra.backupId ? { backupId: extra.backupId } : {}) });
      return { ok: false, code, message, candidateId: id, ...extra, autoInstall: false };
    };

    // 1. Candidate integrity is re-verified from the staged copy.
    let staged;
    try {
      staged = verifyStagedCandidate(l, install, id);
      if (staged.manifestDigest !== pending.manifestDigest) throw new UpdateFailure('candidate_integrity_failed', 'the staged manifest no longer matches the consented manifest digest');
    } catch (error) {
      if (error instanceof UpdateFailure) return failAttempt('candidate_integrity_failed', error.message, { cause: error.code });
      throw error;
    }
    const { manifest, manifestDigest } = staged;
    if (manifest.version !== pending.toVersion) return failAttempt('candidate_integrity_failed', 'the staged candidate version no longer matches the consented preview');

    // 2. Compatibility / downgrade refusal is re-evaluated at apply time.
    const compatibility = evaluateCompatibility({ manifest, currentVersion: install.version, dataSchemaVersion: install.dataSchemaVersion });
    if (!compatibility.ok) return failAttempt(compatibility.code, compatibility.message, { toVersion: manifest.version });

    // 2b. macOS app-bundle safety is re-checked at apply time (the tree may
    // have changed since preview, and a pre-existing pending consent from an
    // older engine must not be able to sign-invalidating content into a bundle).
    const bundleRefusal = detectAppBundleRefusal(l, manifest);
    if (bundleRefusal) {
      return failAttempt(bundleRefusal.code, bundleRefusal.message, {
        toVersion: manifest.version, appBundleSafety: appBundleSafetyView(bundleRefusal),
      });
    }

    // 3. Active-task gate is required again at apply time (unknown fails closed).
    if (!(typeof activeTasks === 'number' && Number.isInteger(activeTasks) && activeTasks >= 0)) {
      return failAttempt('active_tasks_unknown', 'pass a verified active-task count of 0 to continue', { toVersion: manifest.version });
    }
    if (activeTasks !== 0) return failAttempt('active_tasks_running', `${activeTasks} active task(s) are still running`, { toVersion: manifest.version });

    // 4. Disk gate with the real backup + payload size.
    let appInventory;
    let dataInventory;
    try {
      appInventory = inventoryTree(l.app);
      dataInventory = inventoryTree(l.data);
    } catch (error) {
      return failAttempt(error instanceof UpdateFailure ? error.code : 'backup_unavailable', error.message, { toVersion: manifest.version });
    }
    const backupBytes = inventoryBytes(appInventory) + inventoryBytes(dataInventory);
    const payloadBytes = manifest.artifacts.reduce((total, artifact) => total + artifact.bytes, 0);
    const reserve = normalizedReserve(reserveBytes);
    const requiredBytes = backupBytes + payloadBytes + reserve + 8192;
    const availableBytes = measureDisk(l);
    if (!Number.isFinite(availableBytes)) return failAttempt('disk_unknown', 'free disk space could not be measured', { toVersion: manifest.version });
    if (availableBytes < requiredBytes) {
      return failAttempt('insufficient_disk', `need ${requiredBytes} bytes free, ${availableBytes} available`, {
        toVersion: manifest.version, availableBytes, requiredBytes,
      });
    }

    // 5. Verified backup of app + owner data before anything is swapped.
    const backupId = pending.backupId;
    if (typeof backupId !== 'string' || !BACKUP_ID_RE.test(backupId)) return failAttempt('consent_invalid', 'the pending backup id is invalid');
    const tmpBackup = join(l.backups, `.tmp-${backupId}`);
    const finalBackup = join(l.backups, backupId);
    try {
      rmSync(tmpBackup, { recursive: true, force: true });
      mkdirSync(tmpBackup, { recursive: true, mode: 0o700 });
      copyTree(l.app, join(tmpBackup, 'app'));
      copyTree(l.data, join(tmpBackup, 'data'));
      const appCopy = inventoryTree(join(tmpBackup, 'app'));
      const dataCopy = inventoryTree(join(tmpBackup, 'data'));
      if (!sameInventory(appCopy, appInventory) || !sameInventory(dataCopy, dataInventory)) {
        throw new UpdateFailure('backup_verify_failed', 'backup content does not match the source inventory');
      }
      const backupManifest = {
        schema: BACKUP_SCHEMA, schemaVersion: 1, backupId, createdAt: at,
        fromVersion: install.version, fromChannel: install.channel, dataSchemaVersion: install.dataSchemaVersion,
        fromInstall: install, appInventory, dataInventory, candidateId: id, toVersion: manifest.version,
        bytes: { app: inventoryBytes(appInventory), data: inventoryBytes(dataInventory) },
      };
      writeJsonAtomic(join(tmpBackup, 'backup.json'), backupManifest, 0o600);
      rmSync(finalBackup, { recursive: true, force: true });
      renameSync(tmpBackup, finalBackup);
      fsyncDir(l.backups);
    } catch (error) {
      rmSync(tmpBackup, { recursive: true, force: true });
      return failAttempt(error instanceof UpdateFailure ? error.code : 'backup_failed', error.message ?? 'backup failed', { toVersion: manifest.version });
    }

    // 6. Staged app build + swap under a write-ahead journal.
    const applyId = `apply-${pending.nonce.slice(0, 24)}`;
    const stagingDir = stagingDirFor(l, applyId);
    const journal = {
      schema: JOURNAL_SCHEMA, schemaVersion: 1, applyId, kind: 'apply', backupId, candidateId: id,
      phase: 'prepared', fromInstall: install,
      restoreInstall: { ...install, revision: install.revision + 1 },
      createdAt: at,
    };
    let journalExists = false;
    try {
      writeJsonAtomic(l.journal, journal, 0o600);
      journalExists = true;
      mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
      const newApp = join(stagingDir, 'app');
      copyTree(l.app, newApp);
      for (const artifact of manifest.artifacts) {
        const source = safeJoin(staged.dir, artifact.path, 'unsafe_artifact_path');
        const target = safeJoin(newApp, artifact.target, 'unsafe_artifact_target');
        mkdirSync(dirname(target), { recursive: true });
        writeFileAtomic(target, readFileSync(source), 0o644);
        const written = readFileSync(target);
        if (written.length !== artifact.bytes || sha256(written) !== artifact.sha256) {
          throw new UpdateFailure('staged_write_verify_failed', `written file ${artifact.target} does not match the manifest`);
        }
      }
      maybeFault(__faultAt, 'while-staging', __simulateCrashAt);
      journal.phase = 'staged';
      writeJsonAtomic(l.journal, journal, 0o600);
      renameSync(l.app, join(stagingDir, 'app-displaced'));
      renameSync(newApp, l.app);
      journal.phase = 'swapped';
      writeJsonAtomic(l.journal, journal, 0o600);
      maybeFault(__faultAt, 'after-swap', __simulateCrashAt);

      const newFiles = inventoryTree(l.app);
      for (const artifact of manifest.artifacts) {
        const entry = newFiles.find((file) => file.path === artifact.target);
        if (!entry || entry.sha256 !== artifact.sha256) throw new UpdateFailure('installed_verify_failed', `installed file ${artifact.target} failed post-swap verification`);
      }
      const newInstall = {
        ...install, version: manifest.version, dataSchemaVersion: manifest.compatibility.dataSchema.to,
        revision: install.revision + 1, installedAt: at, files: newFiles, backupId, previousVersion: install.version,
      };
      writeJsonAtomic(l.install, newInstall, 0o600);
      journal.phase = 'committed';
      writeJsonAtomic(l.journal, journal, 0o600);
      rmSync(l.journal, { force: true });
      rmSync(stagingDir, { recursive: true, force: true });
      recordAuditSafe(l, { at, action: 'apply', outcome: 'success', code: null, candidateId: id, ...auditFields(install, { toVersion: manifest.version }), backupId });
      return {
        ok: true, candidateId: id, fromVersion: install.version, toVersion: manifest.version, backupId,
        appliedFiles: manifest.artifacts.map((artifact) => artifact.target), dataPreserved: true,
        dataSchemaVersion: newInstall.dataSchemaVersion, revision: newInstall.revision, autoInstall: false,
      };
    } catch (error) {
      if (error instanceof SimulatedCrash) throw error; // journal persists; the next command recovers it
      if (journalExists && existsSync(l.journal)) {
        try {
          recoverJournal(l, at);
        } catch (rollbackError) {
          recordAuditSafe(l, { at, action: 'apply', outcome: 'failed', code: 'rollback_failed', candidateId: id, ...auditFields(install, { toVersion: manifest.version }), backupId });
          return {
            ok: false, code: 'rollback_failed', candidateId: id, backupId, autoInstall: false,
            message: 'the update failed and the automatic rollback could not complete; the journal is retained for recovery on the next command',
            cause: error.code ?? error.message, rollbackError: rollbackError.code ?? rollbackError.message,
          };
        }
      } else {
        rmSync(stagingDir, { recursive: true, force: true });
      }
      recordAuditSafe(l, { at, action: 'apply', outcome: 'failed', code: 'apply_failed_rolled_back', candidateId: id, ...auditFields(install, { toVersion: manifest.version }), backupId });
      return {
        ok: false, code: 'apply_failed_rolled_back', candidateId: id, fromVersion: install.version, toVersion: manifest.version,
        backupId, rolledBack: true, autoInstall: false,
        message: 'the update failed during staging and was rolled back; the previous version and owner data are intact',
        cause: error instanceof UpdateFailure ? error.code : error.message,
      };
    }
  });
}

// ---------------------------------------------------------------------------
// Public API — rollback (explicit owner action; restores app, keeps live data)
// ---------------------------------------------------------------------------

export function rollbackUpdate({ root, backupId, confirm, now } = {}) {
  return workspace(root, now, ({ l, at }) => {
    const install = readInstall(l);
    if (confirm !== true) {
      recordAuditSafe(l, { at, action: 'rollback', outcome: 'blocked', code: 'rollback_confirmation_required', ...auditFields(install, { toVersion: null }) });
      throw new UpdateFailure('rollback_confirmation_required', 'rollback is an explicit owner action: pass confirm: true (CLI: --confirm)');
    }
    const id = backupId ?? install.backupId;
    if (typeof id !== 'string' || id.length === 0) return { ok: false, code: 'no_backup', message: 'there is no backup recorded for this install', autoInstall: false };
    let backup;
    try {
      backup = verifyBackup(l, id);
    } catch (error) {
      recordAuditSafe(l, { at, action: 'rollback', outcome: 'failed', code: error.code ?? 'backup_corrupt', backupId: id, ...auditFields(install, { toVersion: null }) });
      return { ok: false, code: error.code ?? 'backup_corrupt', message: error.message, backupId: id, autoInstall: false };
    }
    if (backup.dataSchemaVersion !== install.dataSchemaVersion) {
      recordAuditSafe(l, { at, action: 'rollback', outcome: 'failed', code: 'incompatible_downgrade', backupId: id, ...auditFields(install, { toVersion: backup.fromVersion }) });
      return {
        ok: false, code: 'incompatible_downgrade', backupId: id, autoInstall: false, dataPreserved: true, version: install.version,
        message: `rollback refused: current data schema ${install.dataSchemaVersion} differs from the backup's ${backup.dataSchemaVersion}; restoring the older app over newer data could corrupt owner data`,
      };
    }
    if (backup.fromVersion === install.version && sameInventory(backup.appInventory, install.files)) {
      return { ok: false, code: 'already_at_backup_version', message: `the app is already at the backup version ${install.version}`, backupId: id, autoInstall: false };
    }
    const nonce = randomBytes(12).toString('hex');
    const applyId = `rollback-${nonce}`;
    const stagingDir = stagingDirFor(l, applyId);
    const restoreInstall = {
      ...backup.fromInstall, revision: install.revision + 1, installedAt: at,
      previousVersion: install.version, backupId: null,
      files: backup.appInventory.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })),
    };
    const journal = {
      schema: JOURNAL_SCHEMA, schemaVersion: 1, applyId, kind: 'rollback', backupId: id, candidateId: null,
      phase: 'prepared', fromInstall: install, restoreInstall, createdAt: at,
    };
    rmSync(l.consent, { force: true });
    let journalExists = false;
    try {
      writeJsonAtomic(l.journal, journal, 0o600);
      journalExists = true;
      mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
      const fresh = join(stagingDir, 'app');
      copyTree(join(l.backups, id, 'app'), fresh);
      if (!sameInventory(inventoryTree(fresh), backup.appInventory)) throw new UpdateFailure('backup_corrupt', 'staged rollback copy does not match the backup inventory');
      journal.phase = 'staged';
      writeJsonAtomic(l.journal, journal, 0o600);
      renameSync(l.app, join(stagingDir, 'app-displaced'));
      renameSync(fresh, l.app);
      journal.phase = 'swapped';
      writeJsonAtomic(l.journal, journal, 0o600);
      writeJsonAtomic(l.install, restoreInstall, 0o600);
      journal.phase = 'committed';
      writeJsonAtomic(l.journal, journal, 0o600);
      rmSync(l.journal, { force: true });
      rmSync(stagingDir, { recursive: true, force: true });
      recordAuditSafe(l, { at, action: 'rollback', outcome: 'success', code: null, backupId: id, ...auditFields(install, { toVersion: backup.fromVersion }) });
      return {
        ok: true, backupId: id, fromVersion: install.version, toVersion: backup.fromVersion,
        dataSchemaVersion: restoreInstall.dataSchemaVersion, dataPreserved: true,
        restoredFiles: backup.appInventory.length, revision: restoreInstall.revision, autoInstall: false,
      };
    } catch (error) {
      if (journalExists && existsSync(l.journal)) {
        try {
          recoverJournal(l, at);
        } catch (recoveryError) {
          recordAuditSafe(l, { at, action: 'rollback', outcome: 'failed', code: 'rollback_failed', backupId: id, ...auditFields(install, { toVersion: backup.fromVersion }) });
          return { ok: false, code: 'rollback_failed', message: 'rollback could not complete; the journal is retained for recovery on the next command', backupId: id, cause: error.code ?? error.message, recoveryError: recoveryError.code ?? recoveryError.message, autoInstall: false };
        }
        recordAuditSafe(l, { at, action: 'rollback', outcome: 'success', code: null, backupId: id, ...auditFields(install, { toVersion: backup.fromVersion }) });
        return {
          ok: true, backupId: id, fromVersion: install.version, toVersion: backup.fromVersion, recovered: true,
          dataSchemaVersion: restoreInstall.dataSchemaVersion, dataPreserved: true,
          restoredFiles: backup.appInventory.length, revision: restoreInstall.revision, autoInstall: false,
        };
      }
      rmSync(stagingDir, { recursive: true, force: true });
      recordAuditSafe(l, { at, action: 'rollback', outcome: 'failed', code: error.code ?? 'rollback_failed', backupId: id, ...auditFields(install, { toVersion: backup.fromVersion }) });
      return { ok: false, code: error instanceof UpdateFailure ? error.code : 'rollback_failed', message: error.message ?? 'rollback failed', backupId: id, autoInstall: false };
    }
  });
}

// ---------------------------------------------------------------------------
// CLI (JSON on stdout for every command; --help prints usage text)
// ---------------------------------------------------------------------------

const HELP_TEXT = `Vanthor safe local updates (V6.4 §8) — local only, no network, no auto-install.

Usage:
  node scripts/shall-updates.mjs init --root <dir> --version <semver> [--channel stable|beta|development] [--data-schema <n>]
  node scripts/shall-updates.mjs status --root <dir>
  node scripts/shall-updates.mjs channel --root <dir> --channel <stable|beta|development>
  node scripts/shall-updates.mjs check --root <dir> --source <candidate-dir> [--trusted-keys <file>]   (alias: check-now)
  node scripts/shall-updates.mjs preview --root <dir> [--candidate <id>] --active-tasks <n> [--trusted-keys <file>]
  node scripts/shall-updates.mjs apply --root <dir> --consent <token> [--candidate <id>] --active-tasks <n> [--trusted-keys <file>]
  node scripts/shall-updates.mjs rollback --root <dir> [--backup <id>] --confirm

Options:
  --now <iso>            override the clock (deterministic tests/ops)
  --trusted-keys <file>  JSON trust registry for candidate commands:
                         { "trustedKeys": [{ keyId, signerId, teamId, publicKey }] }
                         (Ed25519 SPKI PEM; no default key, no env override, no unsigned mode)
  --json                 accepted for symmetry; output is always JSON
  --help                 this text

Exit codes: 0 ok, 1 policy/validation failure (JSON has code), 2 usage error.

macOS app bundles: refused (code unsupported_app_bundle). This content updater
cannot verify or re-sign an app bundle, so a bundle-shaped managed app tree or
candidate target inside a bundle/signed area is blocked at preview and apply
before consent or any file change. There is no signed app-bundle updater path.

Flow: check validates a local candidate manifest (schema/schemaVersion/channel/
artifact sha256) and stages a verified copy per channel. preview re-verifies the
staged candidate and checks compatibility, active tasks (0 required; unknown is
blocked), free disk and the app+data backup plan. A ready preview returns a
one-time consent token (15 min). apply requires that token and active tasks = 0,
writes a verified backup of app and data, swaps a staged app copy under a
write-ahead journal, and rolls back automatically on failure. rollback --confirm
restores a backed-up app while keeping live owner data; it refuses to cross a
data-schema change. Automatic installation is not supported (autoInstall is
always false). No command pulls git, runs npm, spawns a process or executes
candidate content.

Signing: check/preview/apply verify a detached Ed25519 manifest.sig.json
envelope against the --trusted-keys registry (or the updateSigningTrust passed
by an embedding caller) before any lock, audit, consent, staging or install
write. Missing/invalid trust fails closed with update_signing_unavailable;
there is no default key, no environment override and no unsigned mode.`;

const FLAG_VALUES = new Set(['root', 'version', 'channel', 'data-schema', 'source', 'candidate', 'consent', 'active-tasks', 'now', 'reserve-bytes', 'backup', 'trusted-keys']);
const FLAG_BOOLEANS = new Set(['confirm', 'json', 'help']);

function camelCase(name) {
  return name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (typeof arg !== 'string' || !arg.startsWith('--')) { positional.push(arg); continue; }
    const eq = arg.indexOf('=');
    const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
    if (FLAG_BOOLEANS.has(name)) {
      if (eq >= 0) throw new UpdateFailure('invalid_arguments', `--${name} takes no value`);
      flags[camelCase(name)] = true;
      continue;
    }
    if (!FLAG_VALUES.has(name)) throw new UpdateFailure('invalid_arguments', `unknown option --${name}`);
    let value;
    if (eq >= 0) value = arg.slice(eq + 1);
    else {
      index += 1;
      if (index >= argv.length || (typeof argv[index] === 'string' && argv[index].startsWith('--'))) throw new UpdateFailure('invalid_arguments', `--${name} needs a value`);
      value = argv[index];
    }
    flags[camelCase(name)] = value;
  }
  return { flags, positional };
}

function parseCount(value) {
  if (value === undefined) return undefined;
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value;
  return Number.NaN;
}

function loadUpdateSigningTrustFile(file) {
  const refused = (message) => ({ ok: false, code: UPDATE_SIGNATURE_CODES.unavailable, message });
  if (typeof file !== 'string' || file.length === 0) return refused('--trusted-keys needs a readable JSON trust file');
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024) {
      return refused('trusted keys file must be a regular file no larger than 256 KiB');
    }
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    const trustedKeys = Array.isArray(parsed) ? parsed : parsed?.trustedKeys;
    if (!Array.isArray(trustedKeys) || trustedKeys.length === 0) {
      return refused('trusted keys file must contain a non-empty trustedKeys array');
    }
    return { ok: true, updateSigningTrust: { trustedKeys } };
  } catch (error) {
    return refused(`trusted keys file could not be loaded: ${error?.message ?? 'invalid file'}`);
  }
}

export function runCli(argv, io = { stdout: (line) => process.stdout.write(`${line}\n`), stderr: (line) => process.stderr.write(`${line}\n`) }, options = {}) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    io.stdout(JSON.stringify({ ok: false, code: error.code ?? 'invalid_arguments', message: error.message }, null, 2));
    return 2;
  }
  const { flags, positional } = parsed;
  const command = positional[0];
  if (flags.help || command === 'help') {
    io.stdout(HELP_TEXT);
    return 0;
  }
  if (!command) {
    io.stdout(HELP_TEXT);
    return 2;
  }
  let updateSigningTrust = options && typeof options === 'object' ? options.updateSigningTrust : undefined;
  if (['check', 'check-now', 'preview', 'apply'].includes(command) && flags.trustedKeys !== undefined) {
    const loaded = loadUpdateSigningTrustFile(flags.trustedKeys);
    if (!loaded.ok) {
      io.stdout(JSON.stringify(loaded, null, 2));
      return 1;
    }
    updateSigningTrust = loaded.updateSigningTrust;
  }
  const reserveBytes = flags.reserveBytes !== undefined ? Number(flags.reserveBytes) : undefined;
  let result;
  try {
    switch (command) {
      case 'init':
        result = initializeInstall({
          root: flags.root, version: flags.version, channel: flags.channel ?? DEFAULT_CHANNEL,
          dataSchemaVersion: flags.dataSchema !== undefined ? Number(flags.dataSchema) : 1, now: flags.now,
        });
        break;
      case 'status':
        result = getStatus({ root: flags.root, now: flags.now });
        break;
      case 'channel':
      case 'set-channel':
        result = setChannel({ root: flags.root, channel: flags.channel, now: flags.now });
        break;
      case 'check':
      case 'check-now':
        result = checkForUpdate({ root: flags.root, source: flags.source, now: flags.now, updateSigningTrust });
        break;
      case 'preview':
        result = previewUpdate({ root: flags.root, candidateId: flags.candidate, activeTasks: parseCount(flags.activeTasks), now: flags.now, reserveBytes, updateSigningTrust });
        break;
      case 'apply':
        result = applyUpdate({
          root: flags.root, candidateId: flags.candidate, consentToken: flags.consent,
          activeTasks: parseCount(flags.activeTasks), now: flags.now, reserveBytes, updateSigningTrust,
        });
        break;
      case 'rollback':
        result = rollbackUpdate({ root: flags.root, backupId: flags.backup, confirm: flags.confirm === true, now: flags.now });
        break;
      default:
        result = { ok: false, code: 'invalid_command', message: `unknown command "${command}"; run --help` };
        io.stdout(JSON.stringify(result, null, 2));
        return 2;
    }
  } catch (error) {
    result = { ok: false, code: 'internal_error', message: error.message ?? String(error) };
    io.stdout(JSON.stringify(result, null, 2));
    return 1;
  }
  io.stdout(JSON.stringify(result, null, 2));
  return result && result.ok === true ? 0 : 1;
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  process.exitCode = runCli(process.argv.slice(2));
}

export const __testing = Object.freeze({
  AUTO_INSTALL_SUPPORTED, CONSENT_TTL_MS, LOCK_STALE_MS, MAX_AUDIT_ENTRIES,
  isSafeRelativePath, UPDATE_CHANNELS,
});
