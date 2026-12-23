// V7.1 P0-10 / W378-G4 phase 2 (SW-549) — server-owned runtime build observation.
//
// A packaging/build pipeline may leave a fixed `runtime-build-info.json` in
// the runtime root (the packaged runtime directory), or the server may pass
// the same record through the trusted createApp({ runtimeBuildInfo }) option.
// This module ONLY reads and validates that server-owned record. It accepts
// no request/query/header input, performs no write, no network request and no
// child process (no git/codesign/notarytool), and invents no defaults: an
// absent or invalid record stays absent so the evaluator reports Unknown.
//
// The record is an observation, not a signature: it can tell us which build
// the server believes it is running (version/build/commit/channel/artifact
// hash/manifest hash/build time), never that the artifact is signed, notarized
// or installed/tested. Signing and the test receipt stay Unknown without
// their own observed evidence.

import { readFileSync } from 'node:fs';
import path from 'node:path';

export const RUNTIME_BUILD_INFO_SCHEMA = 'shall.runtimeBuildInfo.v1';
export const RUNTIME_BUILD_INFO_FILE_NAME = 'runtime-build-info.json';
export const RUNTIME_BUILD_INFO_CHANNELS = Object.freeze(['stable', 'beta', 'development']);
export const RUNTIME_BUILD_INFO_SOURCES = Object.freeze(['createApp-option', 'runtime-root-file']);
export const RUNTIME_BUILD_INFO_FIELDS = Object.freeze([
  'version', 'build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256',
  'buildTime', 'appName', 'bundleId', 'profileName', 'port', 'sourceTrackedDirty',
]);

const HEX40 = /^[0-9a-f]{40}$/i;
const HEX64 = /^[0-9a-f]{64}$/i;
const ZONE_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const MAX_TEXT = 128;

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function text(value, max = MAX_TEXT) {
  if (typeof value !== 'string') return null;
  const out = value.trim();
  if (!out || out.length > max) return null;
  return out;
}

function buildValue(value) {
  if (typeof value === 'string') return text(value, 64);
  if (Number.isInteger(value)) return String(value);
  return null;
}

function int(value) {
  if (Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

function portValue(value) {
  const parsed = int(value);
  return parsed !== null && parsed >= 1 && parsed <= 65535 ? parsed : null;
}

function normaliseChannel(value) {
  const raw = text(value, 32);
  if (raw === null) return null;
  const key = raw.toLowerCase();
  return RUNTIME_BUILD_INFO_CHANNELS.includes(key) ? key : null;
}

function normaliseCommit(value) {
  const raw = text(value, 64);
  return raw !== null && HEX40.test(raw) ? raw.toLowerCase() : null;
}

function normaliseSha256(value) {
  const raw = text(value, 64);
  return raw !== null && HEX64.test(raw) ? raw.toLowerCase() : null;
}

function normaliseTime(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!ZONE_ISO.test(raw)) return null;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

// Whitelisted package-manifest CLAIMS the build info may echo. No signing,
// no file list, no prose, no paths. The evaluator compares these claims with
// the candidate identity, so a wrong claim becomes a Mismatched finding.
function normaliseManifestClaims(raw) {
  if (!isRecord(raw)) return null;
  const out = {};
  if (Number.isInteger(raw.schema)) out.schema = raw.schema;
  const version = text(raw.version, 64);
  if (version !== null) out.version = version;
  const build = buildValue(raw.build);
  if (build !== null) out.build = build;
  const channel = normaliseChannel(raw.channel);
  if (channel !== null) out.channel = channel;
  const bundleId = text(raw.bundleId, MAX_TEXT);
  if (bundleId !== null) out.bundleId = bundleId;
  const profileName = text(raw.profileName, MAX_TEXT);
  if (profileName !== null) out.profileName = profileName;
  const port = portValue(raw.port);
  if (port !== null) out.port = port;
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Validate and whitelist a server-owned runtime build-info record.
 * Unknown keys (paths, secrets, signing claims, arbitrary objects) are dropped.
 * A missing/other schema or a record with no usable identity field returns null.
 */
export function normaliseRuntimeBuildInfo(raw) {
  if (!isRecord(raw)) return null;
  if (raw.schema !== RUNTIME_BUILD_INFO_SCHEMA) return null;

  const out = {};
  const version = text(raw.version, 64);
  if (version !== null) out.version = version;
  const build = buildValue(raw.build);
  if (build !== null) out.build = build;
  const commit = normaliseCommit(raw.commit);
  if (commit !== null) out.commit = commit;
  const channel = normaliseChannel(raw.channel);
  if (channel !== null) out.channel = channel;

  const artifactSha256 = normaliseSha256(raw.artifactSha256);
  if (artifactSha256 !== null) out.artifactSha256 = artifactSha256;

  const manifestRaw = isRecord(raw.packageManifest) ? raw.packageManifest : null;
  const packageManifestSha256 = normaliseSha256(
    raw.packageManifestSha256 ?? manifestRaw?.sha256,
  );
  if (packageManifestSha256 !== null) out.packageManifestSha256 = packageManifestSha256;
  const claims = normaliseManifestClaims(manifestRaw);
  if (claims !== null) out.packageManifest = claims;

  const buildTime = normaliseTime(raw.buildTime ?? raw.builtAt);
  if (buildTime !== null) out.buildTime = buildTime;

  const appName = text(raw.appName);
  if (appName !== null) out.appName = appName;
  const bundleId = text(raw.bundleId);
  if (bundleId !== null) out.bundleId = bundleId;
  const profileName = text(raw.profileName);
  if (profileName !== null) out.profileName = profileName;
  const port = portValue(raw.port);
  if (port !== null) out.port = port;
  if (typeof raw.sourceTrackedDirty === 'boolean') out.sourceTrackedDirty = raw.sourceTrackedDirty;
  else if (isRecord(raw.source) && typeof raw.source.trackedDirty === 'boolean') {
    out.sourceTrackedDirty = raw.source.trackedDirty;
  }

  const observable = ['version', 'build', 'commit', 'channel', 'artifactSha256',
    'packageManifestSha256', 'buildTime'].some((field) => out[field] !== undefined);
  return observable ? Object.freeze(out) : null;
}

/** Read the fixed server-owned build-info file below runtimeRoot. Fail closed. */
export function readRuntimeBuildInfoFile(runtimeRoot) {
  if (typeof runtimeRoot !== 'string' || !runtimeRoot.trim()) return null;
  try {
    const filePath = path.join(path.resolve(runtimeRoot), RUNTIME_BUILD_INFO_FILE_NAME);
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    return normaliseRuntimeBuildInfo(raw);
  } catch {
    return null;
  }
}

/**
 * Resolve the server-owned build observation. A supplied createApp option is
 * authoritative (invalid option => no observation, never a fallback to an
 * untrusted file); otherwise the fixed file below runtimeRoot is read.
 * Returns null when no real observation exists.
 */
export function observeRuntimeBuildInfo(runtimeRoot, injected) {
  const supplied = injected !== undefined && injected !== null;
  const value = supplied
    ? normaliseRuntimeBuildInfo(injected)
    : readRuntimeBuildInfoFile(runtimeRoot);
  if (value === null) return null;
  return Object.freeze({
    source: supplied ? 'createApp-option' : 'runtime-root-file',
    ...value,
  });
}
