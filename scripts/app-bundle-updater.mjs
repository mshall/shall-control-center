#!/usr/bin/env node
// V6.4 §8 D08 — macOS .app bundle updater PROTOTYPE (offline, explicit consent).
//
// This module is deliberately NOT wired to scripts/shall-updates.mjs or any
// shipped route. The existing content-only engine keeps refusing bundle-shaped
// trees with unsupported_app_bundle; this prototype is a standalone experiment
// that can plan/apply/roll back a full bundle replacement from a hash-pinned
// candidate directory, ad-hoc sign it with /usr/bin/codesign and verify it.
//
// Hard limits (do not overclaim):
//   - ad-hoc signing only (codesign --force --timestamp=none --sign -); no
//     Developer ID Application identity, no hardened runtime, no notarization,
//     no Gatekeeper distribution claim;
//   - no cryptographic publisher signature/trust anchor: the candidate manifest
//     is an integrity manifest (sha256) that anyone with write access can forge;
//   - the candidate must be an UNSIGNED payload (no Contents/_CodeSignature);
//     this prototype re-signs the outer bundle only and is exercised against the
//     repo template minimal .app (shell launcher + resources), not the full
//     packaged runtime with nested Mach-O code;
//   - no crash journal: rollback covers thrown errors and post-swap failures
//     inside one process, not power loss between the two renames;
//   - no installed app is touched: the caller passes the appDir to operate on.
//
// API (all synchronous, all take absolute or relative paths):
//   planBundleUpdate({ appDir, candidateDir })          read-only; returns a
//                                                       planDigest for consent
//   applyBundleUpdate({ appDir, candidateDir, planDigest, confirm: true,
//                       keepBackup = true, hooks? })    staged swap + ad-hoc sign
//   rollbackBundleUpdate({ appDir, backupDir, confirm: true })
//
// CLI:
//   node scripts/app-bundle-updater.mjs plan --app <path.app> --candidate <dir>
//   node scripts/app-bundle-updater.mjs apply --app <path.app> --candidate <dir> \
//        --plan-digest <sha256> --confirm [--discard-backup]
//   node scripts/app-bundle-updater.mjs rollback --app <path.app> \
//        --backup <path.app.backup-...> --confirm

import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync,
  symlinkSync,
} from 'node:fs';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

export const CANDIDATE_SCHEMA = 'shall.app-bundle-update-candidate/v1';
export const PLAN_SCHEMA = 'shall.app-bundle-update-plan/v1';
export const CODESIGN = '/usr/bin/codesign';
export const PLUTIL = '/usr/bin/plutil';
export const AD_HOC_IDENTITY = '-';
export const CONSENT_REQUIRED_CODE = 'consent_required';

export const AD_HOC_LIMITATIONS = Object.freeze([
  'Ad-hoc signing only: codesign --force --timestamp=none --sign - . No Developer ID Application identity, no hardened runtime, no secure timestamp and no notarization.',
  'An ad-hoc signature passes local codesign --verify --deep --strict but is NOT a Gatekeeper/notarization trust claim; another Mac will still block a quarantined download. This is not a production signing or distribution path.',
  'Prototype only, not wired to the shipped updater: scripts/shall-updates.mjs and its routes never import or call this module, and its unsupported_app_bundle refusal for bundle-shaped trees stays in place.',
  'Outer bundle signing only. Candidate payload must be unsigned (no Contents/_CodeSignature); nested Mach-O code (helpers, frameworks, dylibs, bundled Node/native host) is not re-signed by this prototype. Exercised on the repo template minimal .app.',
  'The candidate manifest is an integrity manifest (sha256 of payload bytes), not a publisher signature or trust anchor: anyone who can rewrite the candidate directory can rewrite its manifest. No network, revocation or notarization check is performed.',
  'No crash journal: rollback is implemented for failures raised inside applyBundleUpdate (staging, swap, injected hook, codesign, verify). A power loss between the two renames is not recovered automatically.',
]);

const HEX64 = /^[0-9a-f]{64}$/;
const MODE_RE = /^0[0-7]{3}$/;
const VERSION_RE = /^\d+(\.\d+){1,2}$/;
const BUILD_RE = /^\d{1,18}$/;
const CANDIDATE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const BUNDLE_ID_RE = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

class StepError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'StepError';
    this.code = code;
    this.detail = detail;
  }
}

function fail(code, message, extra = {}) {
  return { ok: false, code, message, ...extra };
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function sha256File(file) {
  return sha256(readFileSync(file));
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function tail(text, max = 4000) {
  const value = typeof text === 'string' ? text : JSON.stringify(text);
  return value.length > max ? value.slice(-max) : value;
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function formatMode(mode) {
  return `0${(mode & 0o777).toString(8).padStart(3, '0')}`;
}

function parseMode(mode) {
  if (typeof mode !== 'string' || !MODE_RE.test(mode)) return null;
  return Number.parseInt(mode.slice(1), 8);
}

/** Spawn a fixed macOS tool without a shell. Inputs are absolute paths from resolve(). */
function runTool(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: options.timeout ?? 120_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: process.env.HOME ?? '' },
  });
  if (result.error) {
    return { status: null, stdout: '', stderr: String(result.error.message ?? result.error), error: String(result.error.message ?? result.error) };
  }
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function combined(result) {
  return `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
}

function compareShortVersions(a, b) {
  const pa = String(a).split('.').map((part) => Number(part));
  const pb = String(b).split('.').map((part) => Number(part));
  const length = Math.max(pa.length, pb.length);
  for (let i = 0; i < length; i += 1) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function compareVersionPairs(from, to) {
  const short = compareShortVersions(from.shortVersion, to.shortVersion);
  if (short !== 0) return short;
  const a = BigInt(from.build);
  const b = BigInt(to.build);
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

// ---------------------------------------------------------------------------
// Manifest + payload validation
// ---------------------------------------------------------------------------

/** Relative POSIX path check: no absolute path, no `..`, no dot segments, no NUL/backslash/control chars. */
function entryPathProblem(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) return 'path must be a non-empty string';
  if (/[\x00-\x1f\x7f\\]/.test(value)) return 'path contains NUL, control or backslash characters';
  if (value.startsWith('/') || value.endsWith('/')) return 'path must be relative without a trailing slash';
  for (const part of value.split('/')) {
    if (part === '' || part === '.' || part === '..') return 'path contains an empty, dot or parent segment';
    if (part.length > 255) return 'path segment is longer than 255 bytes';
  }
  return null;
}

/** Lexical symlink target policy: relative only, never resolves above the bundle root. */
function symlinkEscapeProblem(entryPath, target) {
  if (typeof target !== 'string' || target.length === 0 || target.length > 4096) return 'symlink target must be a non-empty string';
  if (target.includes('\0') || target.includes('\\')) return 'symlink target contains NUL or backslash';
  if (posix.isAbsolute(target)) return 'symlink target must be relative (absolute symlinks are refused)';
  const joined = posix.normalize(posix.join(posix.dirname(entryPath), target));
  if (joined === '..' || joined.startsWith('../') || joined.startsWith('/')) return 'symlink target escapes the bundle root';
  return null;
}

/** Reject symlink cycles among manifest entries (a chain that never reaches a non-symlink). */
function findSymlinkLoop(entriesByPath) {
  for (const [rel, entry] of entriesByPath) {
    if (entry.type !== 'symlink') continue;
    let current = rel;
    const seen = new Set();
    for (let steps = 0; steps < 64; steps += 1) {
      if (seen.has(current)) return { code: 'payload_symlink_loop', path: rel, message: `symlink chain loops at ${current}` };
      seen.add(current);
      const next = entriesByPath.get(current);
      if (!next || next.type !== 'symlink') break;
      current = posix.normalize(posix.join(posix.dirname(current), next.target));
      if (current === '..' || current.startsWith('../') || current.startsWith('/')) {
        return { code: 'payload_symlink_escape', path: rel, message: `symlink chain escapes the bundle root at ${rel}` };
      }
    }
  }
  return null;
}

/**
 * Walk a real directory tree without following symlinks.
 * Returns a Map of POSIX relative path -> { type, mode, size, sha256, target }.
 */
function walkActualTree(rootDir) {
  const actual = new Map();
  const walk = (absDir, relDir) => {
    for (const name of readdirSync(absDir).sort()) {
      const abs = join(absDir, name);
      const rel = relDir ? `${relDir}/${name}` : name;
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) {
        actual.set(rel, { type: 'symlink', target: readlinkSync(abs) });
      } else if (st.isDirectory()) {
        actual.set(rel, { type: 'directory', mode: formatMode(st.mode) });
        walk(abs, rel);
      } else if (st.isFile()) {
        actual.set(rel, { type: 'file', mode: formatMode(st.mode), size: st.size, sha256: sha256File(abs) });
      } else {
        actual.set(rel, { type: 'other' });
      }
    }
  };
  walk(rootDir, '');
  return actual;
}

/** Compare an actual walk against the manifest. Returns null or {code, path, message}. */
function diffTreeAgainstManifest(actual, manifestEntriesByPath, options = {}) {
  const overrides = options.overrides ?? {};
  const allowExtra = options.allowExtra ?? (() => false);
  for (const [rel, observed] of actual) {
    const declared = manifestEntriesByPath.get(rel);
    if (!declared) {
      if (allowExtra(rel)) continue;
      return { code: 'payload_extra_entry', path: rel, message: `entry is not declared in the manifest: ${rel}` };
    }
    const expected = overrides[rel] ?? declared;
    if (expected.type !== observed.type) {
      return { code: 'payload_type_mismatch', path: rel, message: `entry type mismatch at ${rel}: manifest ${expected.type}, actual ${observed.type}` };
    }
    if (expected.type === 'file') {
      if (expected.size !== observed.size) {
        return { code: 'payload_size_mismatch', path: rel, message: `size mismatch at ${rel}: manifest ${expected.size}, actual ${observed.size}` };
      }
      if (expected.sha256 !== observed.sha256) {
        return { code: 'payload_hash_mismatch', path: rel, message: `sha256 mismatch at ${rel}` };
      }
      if (expected.mode !== observed.mode) {
        return { code: 'payload_mode_mismatch', path: rel, message: `mode mismatch at ${rel}: manifest ${expected.mode}, actual ${observed.mode}` };
      }
    } else if (expected.type === 'directory') {
      if (expected.mode !== observed.mode) {
        return { code: 'payload_mode_mismatch', path: rel, message: `mode mismatch at ${rel}: manifest ${expected.mode}, actual ${observed.mode}` };
      }
    } else if (expected.type === 'symlink') {
      if (expected.target !== observed.target) {
        return { code: 'payload_symlink_target_mismatch', path: rel, message: `symlink target mismatch at ${rel}` };
      }
    }
  }
  for (const rel of manifestEntriesByPath.keys()) {
    if (!actual.has(rel)) return { code: 'payload_missing_entry', path: rel, message: `entry declared in the manifest is missing: ${rel}` };
  }
  return null;
}

function readPlistJson(plistPath) {
  const converted = runTool(PLUTIL, ['-convert', 'json', '-o', '-', plistPath]);
  if (converted.status !== 0) {
    return { ok: false, code: 'plist_invalid', message: `plutil could not parse ${plistPath}`, detail: tail(combined(converted), 1000) };
  }
  try {
    const value = JSON.parse(converted.stdout);
    if (!isPlainObject(value)) return { ok: false, code: 'plist_invalid', message: 'Info.plist is not a JSON object' };
    return { ok: true, value };
  } catch (error) {
    return { ok: false, code: 'plist_invalid', message: `plutil JSON output was not valid JSON: ${error.message}` };
  }
}

/**
 * Load and validate candidateDir/bundle-manifest.json and the complete payload
 * tree (exact inventory, hashes, sizes, modes, symlink containment, required
 * Info.plist / launcher / resources, version/build and bundle id matching).
 */
export function loadCandidateBundle(candidateDirInput) {
  if (typeof candidateDirInput !== 'string' || candidateDirInput.length === 0) {
    return fail('invalid_arguments', 'candidateDir is required');
  }
  let candidateDir;
  try {
    const lexical = resolve(candidateDirInput);
    const st = lstatSync(lexical);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      return fail('candidate_missing', 'candidate directory must be a real directory (not a symlink)');
    }
    candidateDir = realpathSync(lexical);
  } catch {
    return fail('candidate_missing', `candidate directory not found: ${candidateDirInput}`);
  }
  const manifestPath = join(candidateDir, 'bundle-manifest.json');
  let manifestStat;
  try {
    manifestStat = lstatSync(manifestPath);
  } catch {
    return fail('manifest_missing', 'bundle-manifest.json is missing from the candidate directory');
  }
  if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
    return fail('manifest_invalid', 'bundle-manifest.json must be a regular file (not a symlink)');
  }
  let raw;
  try {
    raw = readFileSync(manifestPath);
  } catch (error) {
    return fail('manifest_invalid', `could not read bundle-manifest.json: ${error.message}`);
  }
  const manifestSha256 = sha256(raw);
  let manifest;
  try {
    manifest = JSON.parse(raw.toString('utf8'));
  } catch (error) {
    return fail('manifest_invalid_json', `bundle-manifest.json is not valid JSON: ${error.message}`, { manifestSha256 });
  }
  const schemaInvalid = (message) => fail('manifest_schema_invalid', `bundle-manifest.json: ${message}`, { manifestSha256 });
  if (!isPlainObject(manifest)) return schemaInvalid('top level must be a JSON object');
  const topKeys = ['schema', 'candidateId', 'bundleId', 'createdAt', 'fromVersion', 'toVersion', 'payload'];
  const unknownTop = Object.keys(manifest).filter((key) => !topKeys.includes(key));
  if (unknownTop.length > 0) return schemaInvalid(`unknown top-level field(s): ${unknownTop.join(', ')} (candidate signatures/trust fields are not modelled)`);
  if (manifest.schema !== CANDIDATE_SCHEMA) return schemaInvalid(`schema must be ${CANDIDATE_SCHEMA}`);
  if (typeof manifest.candidateId !== 'string' || !CANDIDATE_ID_RE.test(manifest.candidateId)) return schemaInvalid('candidateId must match [A-Za-z0-9][A-Za-z0-9._+-]{0,127}');
  if (typeof manifest.bundleId !== 'string' || !BUNDLE_ID_RE.test(manifest.bundleId)) return schemaInvalid('bundleId is not a valid bundle identifier');
  if (typeof manifest.createdAt !== 'string' || Number.isNaN(Date.parse(manifest.createdAt))) return schemaInvalid('createdAt must be an ISO date string');

  const versionPairProblem = (value, label) => {
    if (!isPlainObject(value)) return `${label} must be an object`;
    if (Object.keys(value).some((key) => key !== 'shortVersion' && key !== 'build')) return `${label} has unknown fields`;
    if (typeof value.shortVersion !== 'string' || !VERSION_RE.test(value.shortVersion)) return `${label}.shortVersion must look like x.y or x.y.z`;
    if (typeof value.build !== 'string' || !BUILD_RE.test(value.build)) return `${label}.build must be a string of 1-18 digits`;
    return null;
  };
  const fromProblem = versionPairProblem(manifest.fromVersion, 'fromVersion');
  if (fromProblem) return schemaInvalid(fromProblem);
  const toProblem = versionPairProblem(manifest.toVersion, 'toVersion');
  if (toProblem) return schemaInvalid(toProblem);
  if (compareVersionPairs(manifest.fromVersion, manifest.toVersion) >= 0) {
    return fail('version_not_upgrade', 'candidate toVersion must be strictly greater than fromVersion', { manifestSha256 });
  }
  const { payload } = manifest;
  if (!isPlainObject(payload)) return schemaInvalid('payload must be an object');
  const payloadKeys = ['root', 'rootMode', 'entryCount', 'totalBytes', 'entries'];
  if (Object.keys(payload).some((key) => !payloadKeys.includes(key))) return schemaInvalid('payload has unknown fields');
  if (payload.root !== 'app') return schemaInvalid('payload.root must be "app"');
  if (parseMode(payload.rootMode) === null) return schemaInvalid('payload.rootMode must be a 4-digit octal mode like "0755"');
  if (!Array.isArray(payload.entries) || payload.entries.length === 0) return schemaInvalid('payload.entries must be a non-empty array');
  if (payload.entryCount !== payload.entries.length) return schemaInvalid('payload.entryCount does not match payload.entries.length');

  const entriesByPath = new Map();
  let computedBytes = 0;
  for (let index = 0; index < payload.entries.length; index += 1) {
    const entry = payload.entries[index];
    if (!isPlainObject(entry)) return schemaInvalid(`payload.entries[${index}] must be an object`);
    const pathProblem = entryPathProblem(entry.path);
    if (pathProblem) return fail('payload_path_invalid', `candidate payload path is invalid: ${pathProblem}`, { entryIndex: index, path: typeof entry.path === 'string' ? entry.path.slice(0, 200) : null });
    if (entriesByPath.has(entry.path)) return schemaInvalid(`duplicate payload entry path: ${entry.path}`);
    if (entry.path.split('/').includes('_CodeSignature')) {
      return fail('candidate_signature_present', 'candidate payload must be unsigned: remove Contents/_CodeSignature before building the candidate', { path: entry.path });
    }
    const allowed = entry.type === 'file' ? ['path', 'type', 'mode', 'size', 'sha256']
      : entry.type === 'directory' ? ['path', 'type', 'mode']
        : entry.type === 'symlink' ? ['path', 'type', 'target'] : null;
    if (!allowed) return schemaInvalid(`payload.entries[${index}] has an unknown type (use file, directory or symlink)`);
    if (Object.keys(entry).some((key) => !allowed.includes(key))) return schemaInvalid(`payload entry ${entry.path} has fields not allowed for its type`);
    if (entry.type !== 'symlink' && parseMode(entry.mode) === null) return schemaInvalid(`payload entry ${entry.path} needs a 4-digit octal mode string`);
    if (entry.type === 'file') {
      if (!Number.isInteger(entry.size) || entry.size < 0) return schemaInvalid(`payload entry ${entry.path} has an invalid size`);
      if (typeof entry.sha256 !== 'string' || !HEX64.test(entry.sha256)) return schemaInvalid(`payload entry ${entry.path} needs a lowercase 64-hex sha256`);
      computedBytes += entry.size;
    } else if (entry.type === 'symlink') {
      const escapeProblem = symlinkEscapeProblem(entry.path, entry.target);
      if (escapeProblem) return fail('payload_symlink_escape', `candidate symlink ${entry.path} is refused: ${escapeProblem}`, { path: entry.path });
    }
    entriesByPath.set(entry.path, entry);
  }
  if (payload.totalBytes !== computedBytes) return schemaInvalid('payload.totalBytes does not match the sum of file sizes');
  const loop = findSymlinkLoop(entriesByPath);
  if (loop) return fail(loop.code, loop.message, { path: loop.path, manifestSha256 });

  const payloadDir = join(candidateDir, payload.root);
  let payloadStat;
  try {
    payloadStat = lstatSync(payloadDir);
  } catch {
    return fail('candidate_payload_missing', 'candidate payload directory (candidateDir/app) is missing');
  }
  if (payloadStat.isSymbolicLink() || !payloadStat.isDirectory()) return fail('candidate_payload_missing', 'candidate payload root must be a real directory (not a symlink)');
  if (formatMode(payloadStat.mode) !== payload.rootMode) {
    return fail('payload_mode_mismatch', `candidate payload root mode ${formatMode(payloadStat.mode)} does not match manifest rootMode ${payload.rootMode}`, { path: '.', manifestSha256 });
  }

  let actual;
  try {
    actual = walkActualTree(payloadDir);
  } catch (error) {
    return fail('payload_scan_failed', `could not scan the candidate payload: ${error.message}`, { manifestSha256 });
  }
  // Check unlisted/escaping actual symlinks before the generic diff so the
  // refusal code is the explicit symlink-escape code even for an unlisted link.
  for (const [rel, observed] of actual) {
    if (observed.type === 'symlink') {
      const escapeProblem = symlinkEscapeProblem(rel, observed.target);
      if (escapeProblem) return fail('payload_symlink_escape', `candidate symlink ${rel} is refused: ${escapeProblem}`, { path: rel, manifestSha256 });
    }
  }
  const diff = diffTreeAgainstManifest(actual, entriesByPath);
  if (diff) return fail(diff.code, `candidate payload does not match its manifest: ${diff.message}`, { path: diff.path, manifestSha256 });

  const infoEntry = entriesByPath.get('Contents/Info.plist');
  if (!infoEntry || infoEntry.type !== 'file') return fail('candidate_info_plist_missing', 'candidate payload is missing Contents/Info.plist', { manifestSha256 });
  const macOSEntry = entriesByPath.get('Contents/MacOS');
  if (!macOSEntry || macOSEntry.type !== 'directory') return fail('candidate_launcher_missing', 'candidate payload is missing Contents/MacOS', { manifestSha256 });
  const resourcesEntry = entriesByPath.get('Contents/Resources');
  if (!resourcesEntry || resourcesEntry.type !== 'directory') return fail('candidate_resources_missing', 'candidate payload is missing Contents/Resources', { manifestSha256 });

  const infoPlistPath = join(payloadDir, 'Contents', 'Info.plist');
  const parsedInfo = readPlistJson(infoPlistPath);
  if (!parsedInfo.ok) return fail('candidate_info_plist_invalid', 'candidate Contents/Info.plist is not a valid property list', { manifestSha256, cause: parsedInfo.detail });
  const info = parsedInfo.value;
  if (info.CFBundlePackageType !== 'APPL') return fail('candidate_not_an_app', 'candidate CFBundlePackageType must be APPL', { manifestSha256 });
  if (String(info.CFBundleIdentifier ?? '') !== manifest.bundleId) {
    return fail('candidate_bundle_id_mismatch', 'candidate CFBundleIdentifier does not match manifest.bundleId', { manifestSha256, actual: String(info.CFBundleIdentifier ?? '') });
  }
  // The candidate Info.plist must declare the fromVersion or the toVersion
  // pair. A fromVersion pair is allowed: applyBundleUpdate then stamps
  // CFBundleShortVersionString/CFBundleVersion from manifest.toVersion into the
  // STAGED copy with plutil before signing (the manifest is authoritative).
  const plistShortVersion = String(info.CFBundleShortVersionString ?? '');
  const plistBuild = String(info.CFBundleVersion ?? '');
  const plistDeclaresFrom = plistShortVersion === manifest.fromVersion.shortVersion && plistBuild === manifest.fromVersion.build;
  const plistDeclaresTo = plistShortVersion === manifest.toVersion.shortVersion && plistBuild === manifest.toVersion.build;
  if (!plistDeclaresFrom && !plistDeclaresTo) {
    return fail('candidate_plist_version_mismatch', 'candidate Info.plist version/build must equal manifest.fromVersion or manifest.toVersion', {
      manifestSha256,
      plistVersion: { shortVersion: plistShortVersion, build: plistBuild },
    });
  }
  const plistDeclaredVersion = plistDeclaresFrom ? 'fromVersion' : 'toVersion';
  const executable = info.CFBundleExecutable;
  if (typeof executable !== 'string' || executable.length === 0 || executable === '.' || executable === '..' || executable.includes('/') || executable.includes('\\')) {
    return fail('candidate_launcher_missing', 'candidate Info.plist CFBundleExecutable is missing or not a plain file name', { manifestSha256 });
  }
  const launcherPath = `Contents/MacOS/${executable}`;
  const launcherEntry = entriesByPath.get(launcherPath);
  if (!launcherEntry || launcherEntry.type !== 'file') return fail('candidate_launcher_missing', `candidate launcher ${launcherPath} is missing`, { manifestSha256 });
  if ((parseMode(launcherEntry.mode) & 0o111) === 0) {
    return fail('candidate_launcher_not_executable', `candidate launcher ${launcherPath} is not executable (mode ${launcherEntry.mode})`, { manifestSha256 });
  }

  return {
    ok: true,
    code: 'candidate_valid',
    candidateDir,
    manifestPath,
    manifestSha256,
    manifest,
    payloadDir,
    entriesByPath,
    infoPlist: {
      path: 'Contents/Info.plist',
      entry: infoEntry,
      sha256: infoEntry.sha256,
      mode: infoEntry.mode,
      bundleId: manifest.bundleId,
      shortVersion: manifest.toVersion.shortVersion,
      build: manifest.toVersion.build,
      declaredVersion: plistDeclaredVersion,
      declaredPlistVersion: { shortVersion: plistShortVersion, build: plistBuild },
      executable,
      launcherPath,
    },
    entryCount: payload.entryCount,
    totalBytes: payload.totalBytes,
  };
}

// ---------------------------------------------------------------------------
// Installed source bundle validation
// ---------------------------------------------------------------------------

/** Read a small summary from an app's Info.plist (does not require a signature check). */
function readBundleSummary(appDir) {
  const plistPath = join(appDir, 'Contents', 'Info.plist');
  let st;
  try {
    st = lstatSync(plistPath);
  } catch {
    return { ok: false, code: 'source_info_plist_missing', message: `missing Contents/Info.plist in ${appDir}` };
  }
  if (st.isSymbolicLink() || !st.isFile()) return { ok: false, code: 'source_info_plist_invalid', message: 'Contents/Info.plist must be a regular file' };
  const parsed = readPlistJson(plistPath);
  if (!parsed.ok) return { ok: false, code: 'source_info_plist_invalid', message: 'Contents/Info.plist is not a valid property list', detail: parsed.detail };
  const info = parsed.value;
  const executable = typeof info.CFBundleExecutable === 'string' ? info.CFBundleExecutable : '';
  return {
    ok: true,
    bundleId: String(info.CFBundleIdentifier ?? ''),
    shortVersion: String(info.CFBundleShortVersionString ?? ''),
    build: String(info.CFBundleVersion ?? ''),
    packageType: String(info.CFBundlePackageType ?? ''),
    executable,
  };
}

/** Walk the source tree checking that every symlink is relative and stays inside the bundle. */
function checkSourceSymlinks(appDir) {
  let count = 0;
  const walk = (absDir, relDir) => {
    for (const name of readdirSync(absDir).sort()) {
      const abs = join(absDir, name);
      const rel = relDir ? `${relDir}/${name}` : name;
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) {
        count += 1;
        const target = readlinkSync(abs);
        const problem = symlinkEscapeProblem(rel, target);
        if (problem) return { ok: false, code: 'source_symlink_escape', path: rel, message: `source symlink ${rel} is refused: ${problem}` };
      } else if (st.isDirectory()) {
        const nested = walk(abs, rel);
        if (nested) return nested;
      }
    }
    return null;
  };
  const problem = walk(appDir, '');
  if (problem) return problem;
  return { ok: true, symlinkCount: count };
}

/**
 * Validate the source .app: real directory named *.app, in-bundle symlinks,
 * valid Info.plist, and a valid existing signature (codesign --verify --deep
 * --strict). An unsigned or tampered source fails closed before any staging.
 */
export function loadSourceBundle(appDirInput) {
  if (typeof appDirInput !== 'string' || appDirInput.length === 0) return fail('invalid_arguments', 'appDir is required');
  let lexical;
  try {
    lexical = resolve(appDirInput);
    const st = lstatSync(lexical);
    if (st.isSymbolicLink() || !st.isDirectory()) return fail('source_not_an_app_bundle', 'appDir must be a real directory (not a symlink)');
  } catch {
    return fail('source_missing', `source app bundle not found: ${appDirInput}`);
  }
  if (!basename(lexical).endsWith('.app')) return fail('source_not_an_app_bundle', 'appDir must end with .app');
  let appDir;
  try {
    appDir = realpathSync(lexical);
  } catch (error) {
    return fail('source_missing', `could not resolve appDir: ${error.message}`);
  }
  let symlinkCheck;
  try {
    symlinkCheck = checkSourceSymlinks(appDir);
  } catch (error) {
    return fail('source_scan_failed', `could not scan source bundle: ${error.message}`);
  }
  if (!symlinkCheck.ok) return fail(symlinkCheck.code, symlinkCheck.message, { path: symlinkCheck.path });
  const summary = readBundleSummary(appDir);
  if (!summary.ok) return fail(summary.code, summary.message, { detail: summary.detail });
  if (!summary.bundleId) return fail('source_info_plist_invalid', 'source Info.plist has no CFBundleIdentifier');
  if (summary.packageType !== 'APPL') return fail('source_not_an_app_bundle', 'source CFBundlePackageType must be APPL');
  if (!summary.executable || !existsSync(join(appDir, 'Contents', 'MacOS', summary.executable))) {
    return fail('source_not_an_app_bundle', 'source launcher named by Info.plist CFBundleExecutable is missing');
  }
  const verify = runTool(CODESIGN, ['--verify', '--deep', '--strict', '--verbose=2', appDir]);
  if (verify.status !== 0) {
    const output = combined(verify);
    if (/not signed at all/i.test(output)) return fail('source_unsigned', 'source bundle is not signed; refusing to update an unsigned source bundle', { detail: tail(output, 1000) });
    return fail('source_signature_invalid', 'source bundle failed codesign --verify --deep --strict (tampered or broken signature)', { detail: tail(output, 1000) });
  }
  const details = runTool(CODESIGN, ['-dv', '--verbose=4', appDir]);
  const detailsText = combined(details);
  const signatureMatch = /^Signature=(.+)$/m.exec(detailsText);
  return {
    ok: true,
    code: 'source_valid',
    appDir,
    bundleId: summary.bundleId,
    shortVersion: summary.shortVersion,
    build: summary.build,
    executable: summary.executable,
    signature: signatureMatch ? signatureMatch[1].trim() : null,
    symlinkCount: symlinkCheck.symlinkCount,
  };
}

// ---------------------------------------------------------------------------
// Planning (read-only)
// ---------------------------------------------------------------------------

function computePlan({ appDir, candidateDir }) {
  if (process.platform !== 'darwin') {
    return fail('unsupported_platform', 'app-bundle signing/verification requires macOS (/usr/bin/codesign and /usr/bin/plutil)');
  }
  const candidate = loadCandidateBundle(candidateDir);
  if (!candidate.ok) return candidate;
  const source = loadSourceBundle(appDir);
  if (!source.ok) return source;
  if (source.signature !== 'adhoc') {
    return fail('unsupported_source_signature', 'prototype supports only an ad-hoc signed source bundle before update (it re-signs ad-hoc only and must not downgrade another signature)', {
      sourceSignature: source.signature,
    });
  }
  const { manifest } = candidate;
  if (source.bundleId !== manifest.bundleId) {
    return fail('bundle_id_mismatch', 'source CFBundleIdentifier does not match candidate manifest.bundleId', {
      sourceBundleId: source.bundleId,
      candidateBundleId: manifest.bundleId,
    });
  }
  if (source.shortVersion !== manifest.fromVersion.shortVersion || source.build !== manifest.fromVersion.build) {
    return fail('source_version_mismatch', 'source bundle version/build does not match candidate manifest.fromVersion', {
      current: { shortVersion: source.shortVersion, build: source.build },
      expectedFromVersion: { ...manifest.fromVersion },
    });
  }
  const planBody = {
    schema: PLAN_SCHEMA,
    appDir: source.appDir,
    candidateDir: candidate.candidateDir,
    candidateId: manifest.candidateId,
    bundleId: manifest.bundleId,
    fromVersion: { ...manifest.fromVersion },
    toVersion: { ...manifest.toVersion },
    manifestSha256: candidate.manifestSha256,
    infoPlistSha256: candidate.infoPlist.sha256,
    payloadEntryCount: candidate.entryCount,
    payloadTotalBytes: candidate.totalBytes,
    sourceVersion: { shortVersion: source.shortVersion, build: source.build },
    sourceSignature: source.signature ?? 'unknown',
    requiresAdHocSigning: true,
  };
  const planDigest = sha256(Buffer.from(canonicalJson(planBody), 'utf8'));
  return { ok: true, plan: { ...planBody, planDigest }, candidate, source };
}

/** Read-only planning. Nothing is written; returns the planDigest required for consent. */
export function planBundleUpdate({ appDir, candidateDir } = {}) {
  if (process.platform !== 'darwin') {
    return fail('unsupported_platform', 'app-bundle signing/verification requires macOS (/usr/bin/codesign and /usr/bin/plutil)');
  }
  const computed = computePlan({ appDir, candidateDir });
  if (!computed.ok) return computed;
  const { plan } = computed;
  return {
    ok: true,
    code: 'plan_ready',
    planDigest: plan.planDigest,
    plan,
    candidateId: plan.candidateId,
    bundleId: plan.bundleId,
    fromVersion: plan.fromVersion,
    toVersion: plan.toVersion,
    warnings: AD_HOC_LIMITATIONS,
  };
}

// ---------------------------------------------------------------------------
// Staging + Info.plist version write
// ---------------------------------------------------------------------------

function stageCandidate({ candidate, stagingDir }) {
  const entries = [...candidate.manifest.payload.entries]
    .sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path));
  chmodSync(stagingDir, parseMode(candidate.manifest.payload.rootMode));
  for (const entry of entries) {
    const dest = join(stagingDir, ...entry.path.split('/'));
    const sourcePath = join(candidate.payloadDir, ...entry.path.split('/'));
    if (entry.type === 'directory') {
      mkdirSync(dest, { recursive: true });
      chmodSync(dest, parseMode(entry.mode));
    } else if (entry.type === 'file') {
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(sourcePath, dest);
      chmodSync(dest, parseMode(entry.mode));
    } else if (entry.type === 'symlink') {
      mkdirSync(dirname(dest), { recursive: true });
      symlinkSync(entry.target, dest);
    }
  }
}

/**
 * Write CFBundleShortVersionString / CFBundleVersion from the candidate manifest
 * into the staged Info.plist with /usr/bin/plutil, verify no other key changed,
 * and return the post-rewrite hash/size for the staged-tree comparison.
 */
function writeManifestVersionIntoStagedPlist({ candidate, stagingDir }) {
  const plistPath = join(stagingDir, 'Contents', 'Info.plist');
  const beforeJson = readPlistJson(plistPath);
  if (!beforeJson.ok) throw new StepError('info_plist_update_failed', 'staged Info.plist is not a valid property list', beforeJson.detail);
  const before = beforeJson.value;
  const { shortVersion, build } = candidate.manifest.toVersion;
  for (const [key, value] of [['CFBundleShortVersionString', shortVersion], ['CFBundleVersion', build]]) {
    const replaced = runTool(PLUTIL, ['-replace', key, '-string', value, plistPath]);
    if (replaced.status !== 0) {
      throw new StepError('info_plist_update_failed', `plutil -replace ${key} failed`, tail(combined(replaced), 1000));
    }
  }
  const afterJson = readPlistJson(plistPath);
  if (!afterJson.ok) throw new StepError('info_plist_update_failed', 'staged Info.plist is invalid after plutil -replace', afterJson.detail);
  const after = afterJson.value;
  if (String(after.CFBundleShortVersionString ?? '') !== shortVersion || String(after.CFBundleVersion ?? '') !== build) {
    throw new StepError('info_plist_update_failed', 'staged Info.plist version keys do not match the candidate manifest after plutil -replace');
  }
  const { CFBundleShortVersionString: _beforeShort, CFBundleVersion: _beforeBuild, ...restBefore } = before;
  const { CFBundleShortVersionString: _afterShort, CFBundleVersion: _afterBuild, ...restAfter } = after;
  if (!isDeepStrictEqual(restBefore, restAfter)) {
    throw new StepError('info_plist_update_failed', 'plutil -replace changed keys other than CFBundleShortVersionString/CFBundleVersion');
  }
  const lint = runTool(PLUTIL, ['-lint', plistPath]);
  if (lint.status !== 0) throw new StepError('info_plist_update_failed', 'staged Info.plist failed plutil -lint after version write', tail(combined(lint), 1000));
  const infoEntry = candidate.entriesByPath.get('Contents/Info.plist');
  chmodSync(plistPath, parseMode(infoEntry.mode));
  const st = lstatSync(plistPath);
  return {
    path: 'Contents/Info.plist',
    updatedFromManifest: true,
    shortVersion,
    build,
    sha256Before: candidate.infoPlist.sha256,
    sha256After: sha256File(plistPath),
    sizeAfter: st.size,
    lint: 'ok',
  };
}

// ---------------------------------------------------------------------------
// temp sibling names
// ---------------------------------------------------------------------------

function uniqueSibling(parent, prefix) {
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const stamp = new Date().toISOString().replace(/[-:.]/g, '');
    const candidate = join(parent, `${prefix}${stamp}-${randomBytes(4).toString('hex')}`);
    if (!existsSync(candidate)) return candidate;
  }
  throw new Error('could not allocate a unique sibling path');
}

function safeRm(target) {
  if (!target) return;
  try {
    rmSync(target, { recursive: true, force: true });
  } catch {
    // best-effort cleanup; never masks the primary result
  }
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

/**
 * Apply a planned update. Explicit consent is required: confirm === true AND
 * the exact planDigest returned by planBundleUpdate for the current source +
 * candidate. The plan is recomputed first; a tampered candidate/source fails
 * before any directory is created or renamed.
 */
export function applyBundleUpdate(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const { appDir, candidateDir, planDigest, confirm, keepBackup = true, hooks } = opts;
  if (process.platform !== 'darwin') {
    return fail('unsupported_platform', 'app-bundle signing/verification requires macOS (/usr/bin/codesign and /usr/bin/plutil)');
  }
  if (confirm !== true || typeof planDigest !== 'string' || !HEX64.test(planDigest)) {
    return fail(CONSENT_REQUIRED_CODE, 'explicit consent required: pass confirm:true and the exact planDigest returned by planBundleUpdate(appDir, candidateDir)', {
      consent: null,
      mutated: false,
    });
  }
  const computed = computePlan({ appDir, candidateDir });
  if (!computed.ok) return { ...computed, mutated: false };
  const { plan, candidate, source } = computed;
  if (plan.planDigest !== planDigest) {
    return fail('plan_digest_mismatch', 'planDigest does not match the current source + candidate; rerun planBundleUpdate and consent to the new plan', {
      mutated: false,
      expectedPlanDigest: plan.planDigest,
      providedPlanDigest: planDigest,
    });
  }
  const appAbs = plan.appDir;
  const candidateAbs = plan.candidateDir;
  const parent = dirname(appAbs);
  const appBase = basename(appAbs);
  const context = {
    candidateId: plan.candidateId,
    bundleId: plan.bundleId,
    fromVersion: { ...plan.fromVersion },
    toVersion: { ...plan.toVersion },
    planDigest: plan.planDigest,
    appDir: appAbs,
  };

  let stagingDir = null;
  let backupDir = null;
  let backupMoved = false;
  let newSwapped = false;
  let infoPlist = null;

  const removeStaging = () => {
    if (stagingDir) {
      safeRm(stagingDir);
      stagingDir = null;
    }
  };

  /** newSwapped === true (and backupMoved) OR backupMoved && !newSwapped: put old app back. */
  const recoverOldBundle = () => {
    if (newSwapped) {
      const failedDir = uniqueSibling(parent, `.${appBase}.failed-`);
      try {
        renameSync(appAbs, failedDir);
      } catch (error) {
        return { ok: false, code: 'rollback_failed', message: `could not move the failed new bundle aside: ${error.message}`, backupDir };
      }
      try {
        renameSync(backupDir, appAbs);
      } catch (error) {
        // Put the new (failed) bundle back so the app path is not left missing.
        try { renameSync(failedDir, appAbs); } catch { /* reported below */ }
        return { ok: false, code: 'rollback_failed', message: `could not move the backup back to appDir: ${error.message}`, backupDir };
      }
      backupMoved = false;
      newSwapped = false;
      const verify = runTool(CODESIGN, ['--verify', '--deep', '--strict', appAbs]);
      const restored = readBundleSummary(appAbs);
      if (verify.status !== 0 || !restored.ok
        || restored.shortVersion !== plan.fromVersion.shortVersion || restored.build !== plan.fromVersion.build) {
        return {
          ok: false,
          code: 'rollback_verification_failed',
          message: 'restored bundle failed codesign verification after rollback',
          detail: tail(combined(verify), 1000),
          failedNewBundleDir: failedDir,
        };
      }
      safeRm(failedDir);
      return {
        ok: true,
        code: 'rolled_back',
        rollbackVerified: true,
        restoredVersion: { shortVersion: restored.shortVersion, build: restored.build },
        restoredSignature: source.signature,
      };
    }
    if (backupMoved) {
      try {
        renameSync(backupDir, appAbs);
        backupMoved = false;
      } catch (error) {
        return { ok: false, code: 'rollback_failed', message: `could not restore backup: ${error.message}`, backupDir };
      }
      const verify = runTool(CODESIGN, ['--verify', '--deep', '--strict', appAbs]);
      const restored = readBundleSummary(appAbs);
      if (verify.status !== 0 || !restored.ok
        || restored.shortVersion !== plan.fromVersion.shortVersion || restored.build !== plan.fromVersion.build) {
        return { ok: false, code: 'rollback_verification_failed', message: 'restored bundle failed codesign verification after rollback', detail: tail(combined(verify), 1000) };
      }
      return { ok: true, code: 'rolled_back', rollbackVerified: true, restoredVersion: { shortVersion: restored.shortVersion, build: restored.build }, restoredSignature: source.signature };
    }
    return { ok: true, code: 'nothing_to_restore', rollbackVerified: true };
  };

  const failAfterSwap = (code, message, detail) => {
    const rollback = recoverOldBundle();
    return {
      ...context,
      ok: false,
      code,
      message,
      ...(detail ? { detail } : {}),
      mutated: true,
      rolledBack: rollback.ok === true && rollback.code !== 'nothing_to_restore',
      rollbackVerified: rollback.ok === true ? rollback.rollbackVerified === true : false,
      rollback,
      backupDir: rollback.ok ? null : backupDir,
    };
  };

  // 1. stage the complete candidate next to the app (same volume => rename).
  try {
    stagingDir = mkdtempSync(join(parent, `.${appBase}.staging-`));
  } catch (error) {
    return fail('staging_failed', `could not create a staging directory next to the app: ${error.message}`, { ...context, mutated: false });
  }
  try {
    stageCandidate({ candidate, stagingDir });
    const actual = walkActualTree(stagingDir);
    const diff = diffTreeAgainstManifest(actual, candidate.entriesByPath);
    if (diff) throw new StepError('staging_verification_failed', `staged copy does not match the manifest: ${diff.message}`, diff);
  } catch (error) {
    removeStaging();
    return fail(error.code ?? 'staging_failed', error.message ?? 'could not stage the candidate', { ...context, mutated: false, detail: error.detail });
  }

  // 2. write the bundle version from the manifest into the staged Info.plist.
  try {
    infoPlist = writeManifestVersionIntoStagedPlist({ candidate, stagingDir });
    const infoEntry = candidate.entriesByPath.get('Contents/Info.plist');
    const override = { ...infoEntry, sha256: infoPlist.sha256After, size: infoPlist.sizeAfter };
    const actual = walkActualTree(stagingDir);
    const diff = diffTreeAgainstManifest(actual, candidate.entriesByPath, { overrides: { 'Contents/Info.plist': override } });
    if (diff) throw new StepError('staging_verification_failed', `staged copy changed unexpectedly after Info.plist update: ${diff.message}`, diff);
  } catch (error) {
    removeStaging();
    return fail(error.code ?? 'info_plist_update_failed', error.message ?? 'could not update the staged Info.plist', { ...context, mutated: false, detail: error.detail });
  }

  // 3. reserve a sibling backup name and swap appDir <-> staging via two renames.
  try {
    backupDir = uniqueSibling(parent, `${appBase}.backup-`);
  } catch (error) {
    removeStaging();
    return fail('backup_failed', error.message, { ...context, mutated: false });
  }
  try {
    renameSync(appAbs, backupDir);
    backupMoved = true;
  } catch (error) {
    removeStaging();
    return fail('backup_failed', `could not move the old bundle to its backup path: ${error.message}`, { ...context, mutated: false });
  }
  try {
    renameSync(stagingDir, appAbs);
    stagingDir = null;
    newSwapped = true;
  } catch (error) {
    const rollback = recoverOldBundle();
    removeStaging();
    return fail('swap_failed', `could not move the staged candidate into place: ${error.message}`, {
      ...context,
      mutated: true,
      rolledBack: rollback.ok === true,
      rollbackVerified: rollback.ok === true && rollback.rollbackVerified === true,
      rollback,
    });
  }

  // 4. optional synchronous test seam used to exercise rollback-on-failure.
  if (hooks && typeof hooks.afterSwap === 'function') {
    try {
      hooks.afterSwap({ appDir: appAbs, backupDir, fromVersion: plan.fromVersion, toVersion: plan.toVersion });
    } catch (error) {
      return failAfterSwap('post_swap_hook_failed', `afterSwap hook failed: ${error.message}`);
    }
  }

  // 5. ad-hoc re-sign AFTER replacing content, then verify the new seal.
  const sign = runTool(CODESIGN, ['--force', '--timestamp=none', '--sign', AD_HOC_IDENTITY, appAbs]);
  if (sign.status !== 0) {
    return failAfterSwap('codesign_failed', 'codesign --force --timestamp=none --sign - failed', { codesignOutput: tail(combined(sign), 2000) });
  }
  const verify = runTool(CODESIGN, ['--verify', '--deep', '--strict', '--verbose=2', appAbs]);
  if (verify.status !== 0) {
    return failAfterSwap('codesign_verification_failed', 'codesign --verify --deep --strict failed after ad-hoc re-sign', { codesignOutput: tail(combined(verify), 2000) });
  }
  const details = runTool(CODESIGN, ['-dv', '--verbose=4', appAbs]);
  const detailsText = combined(details);
  const signatureMatch = /^Signature=(.+)$/m.exec(detailsText);
  const signatureKind = signatureMatch ? signatureMatch[1].trim() : null;
  if (details.status !== 0 || signatureKind !== 'adhoc') {
    return failAfterSwap('codesign_verification_failed', 'codesign did not report an ad-hoc signature after re-sign', { codesignOutput: tail(detailsText, 2000), signatureKind });
  }

  // 6. post-sign tree: only Contents/_CodeSignature/* may be new; everything
  //    else must still match the manifest (Info.plist: post-plutil hash).
  try {
    const infoEntry = candidate.entriesByPath.get('Contents/Info.plist');
    const override = { ...infoEntry, sha256: infoPlist.sha256After, size: infoPlist.sizeAfter };
    const actual = walkActualTree(appAbs);
    const diff = diffTreeAgainstManifest(actual, candidate.entriesByPath, {
      overrides: { 'Contents/Info.plist': override },
      allowExtra: (rel) => rel === 'Contents/_CodeSignature' || rel.startsWith('Contents/_CodeSignature/'),
    });
    if (diff) throw new StepError('post_sign_verification_failed', `post-sign tree does not match the manifest + seal: ${diff.message}`, diff);
    if (!actual.has('Contents/_CodeSignature/CodeResources')) {
      throw new StepError('post_sign_verification_failed', 'codesign did not create Contents/_CodeSignature/CodeResources');
    }
  } catch (error) {
    return failAfterSwap(error.code ?? 'post_sign_verification_failed', error.message ?? 'post-sign tree verification failed', error.detail);
  }

  // 7. final Info.plist version + lint check through plutil.
  const finalPlistPath = join(appAbs, 'Contents', 'Info.plist');
  const lint = runTool(PLUTIL, ['-lint', finalPlistPath]);
  if (lint.status !== 0) return failAfterSwap('info_plist_update_failed', 'final Info.plist failed plutil -lint', { plutilOutput: tail(combined(lint), 1000) });
  const finalInfo = readPlistJson(finalPlistPath);
  if (!finalInfo.ok || String(finalInfo.value.CFBundleShortVersionString ?? '') !== plan.toVersion.shortVersion || String(finalInfo.value.CFBundleVersion ?? '') !== plan.toVersion.build) {
    return failAfterSwap('info_plist_update_failed', 'final Info.plist version/build do not match the candidate manifest');
  }

  // 8. success. Keep the complete old bundle as backup unless asked to discard.
  let backupRetained = true;
  let backupPath = backupDir;
  if (keepBackup === false) {
    try {
      rmSync(backupDir, { recursive: true, force: true });
      backupRetained = false;
      backupPath = null;
    } catch (error) {
      backupRetained = true; // keep it and report; never fail an applied update on cleanup
    }
  }

  return {
    ...context,
    ok: true,
    code: 'updated',
    updated: true,
    appDir: appAbs,
    backupDir: backupPath,
    backupRetained,
    signature: {
      mode: 'ad-hoc',
      identity: AD_HOC_IDENTITY,
      verified: true,
      verification: 'codesign --verify --deep --strict',
      signatureKind,
    },
    infoPlist,
    payload: {
      entryCount: plan.payloadEntryCount,
      totalBytes: plan.payloadTotalBytes,
      verified: true,
      candidateManifestSha256: plan.manifestSha256,
    },
    warnings: AD_HOC_LIMITATIONS,
  };
}

// ---------------------------------------------------------------------------
// Explicit rollback to a retained backup
// ---------------------------------------------------------------------------

/**
 * Restore the retained backup bundle over the current app. The backup is
 * verified (codesign) before the swap; after the swap the restored bundle is
 * verified again and the previous (new) bundle is removed.
 */
export function rollbackBundleUpdate(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const { appDir, backupDir, confirm } = opts;
  if (process.platform !== 'darwin') {
    return fail('unsupported_platform', 'app-bundle signing/verification requires macOS (/usr/bin/codesign and /usr/bin/plutil)');
  }
  if (confirm !== true) {
    return fail(CONSENT_REQUIRED_CODE, 'explicit consent required: pass confirm:true to restore the retained backup bundle', { consent: null, mutated: false });
  }
  if (typeof appDir !== 'string' || typeof backupDir !== 'string' || !appDir || !backupDir) {
    return fail('invalid_arguments', 'appDir and backupDir are required');
  }
  let appAbs;
  let backupAbs;
  try {
    const appSt = lstatSync(resolve(appDir));
    if (appSt.isSymbolicLink() || !appSt.isDirectory()) return fail('source_not_an_app_bundle', 'appDir must be a real directory (not a symlink)', { mutated: false });
    appAbs = realpathSync(resolve(appDir));
    const backupSt = lstatSync(resolve(backupDir));
    if (backupSt.isSymbolicLink() || !backupSt.isDirectory()) return fail('backup_path_invalid', 'backupDir must be a real directory (not a symlink)', { mutated: false });
    backupAbs = realpathSync(resolve(backupDir));
  } catch {
    return fail('backup_path_invalid', 'appDir or backupDir not found', { mutated: false });
  }
  const appBase = basename(appAbs);
  if (dirname(backupAbs) !== dirname(appAbs) || !basename(backupAbs).startsWith(`${appBase}.backup-`)) {
    return fail('backup_path_invalid', 'backupDir must be the sibling backup directory returned by applyBundleUpdate', { mutated: false });
  }
  const current = readBundleSummary(appAbs);
  if (!current.ok) return fail('current_bundle_invalid', current.message, { mutated: false });
  const backup = readBundleSummary(backupAbs);
  if (!backup.ok) return fail('backup_bundle_invalid', backup.message, { mutated: false });
  if (backup.bundleId !== current.bundleId) {
    return fail('backup_bundle_mismatch', 'backup bundle identifier does not match the current app', { mutated: false, currentBundleId: current.bundleId, backupBundleId: backup.bundleId });
  }
  if (backup.shortVersion === current.shortVersion && backup.build === current.build) {
    return fail('backup_same_version', 'backup has the same version/build as the current bundle; refusing', { mutated: false });
  }
  const backupVerify = runTool(CODESIGN, ['--verify', '--deep', '--strict', '--verbose=2', backupAbs]);
  if (backupVerify.status !== 0) {
    return fail('backup_signature_invalid', 'backup bundle failed codesign --verify --deep --strict; refusing to restore it', { mutated: false, detail: tail(combined(backupVerify), 1000) });
  }

  const parent = dirname(appAbs);
  let failedDir;
  try {
    failedDir = uniqueSibling(parent, `.${appBase}.replaced-`);
    renameSync(appAbs, failedDir);
  } catch (error) {
    return fail('rollback_failed', `could not move the current bundle aside: ${error.message}`, { mutated: false });
  }
  try {
    renameSync(backupAbs, appAbs);
  } catch (error) {
    try { renameSync(failedDir, appAbs); } catch { /* reported below */ }
    return fail('rollback_failed', `could not move the backup into the app path: ${error.message}`, { mutated: false });
  }
  const verify = runTool(CODESIGN, ['--verify', '--deep', '--strict', '--verbose=2', appAbs]);
  const restored = readBundleSummary(appAbs);
  const restoredOk = verify.status === 0 && restored.ok && restored.bundleId === backup.bundleId
    && restored.shortVersion === backup.shortVersion && restored.build === backup.build;
  if (!restoredOk) {
    // put the state back: restored backup back to backupDir, current bundle back to appDir
    try {
      renameSync(appAbs, backupAbs);
      renameSync(failedDir, appAbs);
    } catch (error) {
      return fail('rollback_verification_failed', `restored bundle failed verification and reverting the swap also failed: ${error.message}`, {
        mutated: true,
        detail: tail(combined(verify), 1000),
        failedReplacedBundleDir: failedDir,
        backupDir: backupAbs,
      });
    }
    return fail('rollback_verification_failed', 'restored bundle failed verification; original state reverted', { mutated: false, detail: tail(combined(verify), 1000) });
  }
  safeRm(failedDir);
  return {
    ok: true,
    code: 'rolled_back',
    appDir: appAbs,
    restoredFrom: backupAbs,
    restoredVersion: { shortVersion: restored.shortVersion, build: restored.build },
    replacedVersion: { shortVersion: current.shortVersion, build: current.build },
    signature: { mode: 'ad-hoc', verified: true, verification: 'codesign --verify --deep --strict' },
    warnings: AD_HOC_LIMITATIONS,
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const HELP_TEXT = `shall app-bundle-updater (V6.4 D08 prototype, macOS only, AD-HOC signing only)

Usage:
  node scripts/app-bundle-updater.mjs plan --app <path.app> --candidate <dir>
  node scripts/app-bundle-updater.mjs apply --app <path.app> --candidate <dir> \\
       --plan-digest <sha256> --confirm [--discard-backup]
  node scripts/app-bundle-updater.mjs rollback --app <path.app> \\
       --backup <path.app.backup-...> --confirm
  node scripts/app-bundle-updater.mjs --help

plan is read-only and prints a planDigest. apply requires BOTH --confirm and the
exact --plan-digest from that plan; it stages the complete candidate, writes
CFBundleShortVersionString/CFBundleVersion from the candidate manifest with
plutil, keeps a full backup of the old bundle, swaps by rename, re-signs with
/usr/bin/codesign --force --timestamp=none --sign - and verifies with
codesign --verify --deep --strict. If any post-swap step fails it rolls back.

This is NOT a production signing or distribution path: ad-hoc only, no
Developer ID, no notarization, no Gatekeeper claim, no publisher signature
model. It is a prototype and is NOT wired to scripts/shall-updates.mjs; the
shipped engine keeps refusing bundle-shaped trees (unsupported_app_bundle).
No installed app is touched: pass the path you intend to modify.
`;

function parseCliArgs(rest) {
  const args = { confirm: false, keepBackup: true };
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token === '--confirm') { args.confirm = true; continue; }
    if (token === '--discard-backup') { args.keepBackup = false; continue; }
    if (token === '--app' || token === '--candidate' || token === '--plan-digest' || token === '--backup') {
      if (i + 1 >= rest.length) throw new Error(`${token} needs a value`);
      const value = rest[(i += 1)];
      if (token === '--app') args.appDir = value;
      if (token === '--candidate') args.candidateDir = value;
      if (token === '--plan-digest') args.planDigest = value;
      if (token === '--backup') args.backupDir = value;
      continue;
    }
    if (token.startsWith('--app=')) { args.appDir = token.slice('--app='.length); continue; }
    if (token.startsWith('--candidate=')) { args.candidateDir = token.slice('--candidate='.length); continue; }
    if (token.startsWith('--plan-digest=')) { args.planDigest = token.slice('--plan-digest='.length); continue; }
    if (token.startsWith('--backup=')) { args.backupDir = token.slice('--backup='.length); continue; }
    throw new Error(`unknown argument: ${token}`);
  }
  return args;
}

function runCli(argv) {
  const command = argv[0];
  if (!command || command === '--help' || command === '-h' || command === 'help') return { exitCode: 0, result: null, text: HELP_TEXT };
  let args;
  try {
    args = parseCliArgs(argv.slice(1));
  } catch (error) {
    return { exitCode: 2, result: { ok: false, code: 'invalid_arguments', message: error.message }, text: null };
  }
  if (command === 'plan') {
    if (!args.appDir || !args.candidateDir) return { exitCode: 2, result: { ok: false, code: 'invalid_arguments', message: 'plan needs --app and --candidate' }, text: null };
    const result = planBundleUpdate({ appDir: args.appDir, candidateDir: args.candidateDir });
    return { exitCode: result.ok ? 0 : 1, result, text: null };
  }
  if (command === 'apply') {
    if (!args.appDir || !args.candidateDir) return { exitCode: 2, result: { ok: false, code: 'invalid_arguments', message: 'apply needs --app and --candidate' }, text: null };
    const result = applyBundleUpdate({
      appDir: args.appDir,
      candidateDir: args.candidateDir,
      planDigest: args.planDigest,
      confirm: args.confirm === true,
      keepBackup: args.keepBackup !== false,
    });
    return { exitCode: result.ok ? 0 : 1, result, text: null };
  }
  if (command === 'rollback') {
    if (!args.appDir || !args.backupDir) return { exitCode: 2, result: { ok: false, code: 'invalid_arguments', message: 'rollback needs --app and --backup' }, text: null };
    const result = rollbackBundleUpdate({ appDir: args.appDir, backupDir: args.backupDir, confirm: args.confirm === true });
    return { exitCode: result.ok ? 0 : 1, result, text: null };
  }
  return { exitCode: 2, result: { ok: false, code: 'invalid_arguments', message: `unknown command: ${command}` }, text: null };
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(realpathSync(resolve(process.argv[1]))).href === import.meta.url;
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  const run = runCli(process.argv.slice(2));
  if (run.text) process.stdout.write(run.text);
  if (run.result) process.stdout.write(`${JSON.stringify(run.result, null, 2)}\n`);
  process.exitCode = run.exitCode;
}
