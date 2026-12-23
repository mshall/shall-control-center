// V10 H01/H08 — packaging provenance for the read-only local help runtime (SW-380).
//
// SW-336 writes <runtime-root>/help/help-package.json beside the packaged help
// source (docs/help/shall-help.v1.json) and validated bundle
// (help/help-bundle.json). This module re-checks only what the runtime itself
// loads: the metadata schema/version, the source bytes + semantic source hash,
// the bundle bytes + export digest, and the matching file descriptors must all
// agree with the source and rebuilt bundle the runtime actually serves.
//
// The metadata path is derived from this module's own location by the caller,
// never from a request field. A repo checkout has no help/help-package.json, so
// it stays packaged=false. Missing, unreadable, invalid or mismatched metadata
// also stays false and carries a reason + problem list.
//
// Hard limits:
//   - Integrity consistency only: the metadata and payload live on the same
//     filesystem and are not signed. A local writer who can rewrite both the
//     source and the metadata can still make them agree. These flags are not a
//     signature, a content review or release approval.
//   - This module never reads review/coverage/release claims from the packaged
//     metadata. Those always come from the loaded source and validated bundle.
//   - Reads only the fixed metadata path and the fixed on-disk bundle path
//     below the metadata's runtime root; no network, no clock, no request input.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { helpSourceHash } from '../../../packages/shall-product/src/helpBundle.js';

export const HELP_PACKAGE_SCHEMA = 'shall.help.package.v1';
export const HELP_PACKAGE_VERSION = '1.0.0';
export const HELP_PACKAGE_METADATA_RELATIVE_PATH = 'help/help-package.json';
export const HELP_PACKAGE_SOURCE_RELATIVE_PATH = 'docs/help/shall-help.v1.json';
export const HELP_PACKAGE_BUNDLE_RELATIVE_PATH = 'help/help-bundle.json';
export const HELP_PACKAGING_PROVENANCE_SCHEMA = 'shall.help.runtime.packaging.v1';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
// Absolute path derived from this module's own location (never a request):
// <runtime-root>/help/help-package.json. In the repo checkout this is
// <repo>/help/help-package.json, which does not exist.
export const DEFAULT_HELP_PACKAGE_METADATA_PATH = path.resolve(MODULE_DIR, '../../../help/help-package.json');

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function safeSourceHash(source) {
  try {
    return helpSourceHash(source);
  } catch {
    return null;
  }
}

/**
 * Inspect the packaged help provenance for the already-loaded source + bundle.
 * Never throws: a failure to read or parse metadata becomes packaged=false with
 * a machine-readable reason and problem codes. `packaged`/`verified` are true
 * only when there are zero problems.
 */
export function inspectHelpPackagingProvenance({
  metadataPath = DEFAULT_HELP_PACKAGE_METADATA_PATH,
  sourcePath = null,
  sourceBytes = null,
  source = null,
  bundle = null,
} = {}) {
  const actualSourceBytes = Buffer.isBuffer(sourceBytes) ? sourceBytes : null;
  const sourceSha = actualSourceBytes ? sha256Hex(actualSourceBytes) : null;
  const sourceHash = isRecord(source) ? safeSourceHash(source) : null;
  const bundleExportDigest = isRecord(bundle?.manifest) && typeof bundle.manifest.exportDigest === 'string'
    ? bundle.manifest.exportDigest
    : null;
  const bundleVersion = isRecord(bundle) && typeof bundle.version === 'string' ? bundle.version : null;

  const result = {
    schema: HELP_PACKAGING_PROVENANCE_SCHEMA,
    packaged: false,
    verified: false,
    reason: 'metadata-missing',
    metadataPath: HELP_PACKAGE_METADATA_RELATIVE_PATH,
    metadataFound: false,
    metadataSchema: null,
    metadataVersion: null,
    metadataSha256: null,
    sourcePath: HELP_PACKAGE_SOURCE_RELATIVE_PATH,
    sourceSha256: sourceSha,
    sourceHash,
    sourceVersion: isRecord(source) && typeof source.version === 'string' ? source.version : null,
    bundlePath: HELP_PACKAGE_BUNDLE_RELATIVE_PATH,
    bundleSha256: null,
    bundleExportDigest,
    bundleVersion,
    problems: [],
  };

  const add = (code) => {
    if (!result.problems.includes(code)) result.problems.push(code);
  };
  const finish = () => {
    result.packaged = result.problems.length === 0;
    result.verified = result.packaged;
    result.reason = result.packaged ? 'verified' : result.problems[0];
    return result;
  };

  if (typeof metadataPath !== 'string' || !metadataPath.trim()) {
    add('metadata-missing');
    return finish();
  }
  const resolvedMetadataPath = path.resolve(metadataPath);
  let metadataBytes;
  try {
    metadataBytes = readFileSync(resolvedMetadataPath);
  } catch (error) {
    add(error && error.code === 'ENOENT' ? 'metadata-missing' : 'metadata-unreadable');
    return finish();
  }
  result.metadataFound = true;
  result.metadataSha256 = sha256Hex(metadataBytes);

  let metadata;
  try {
    metadata = JSON.parse(metadataBytes.toString('utf8'));
  } catch {
    add('metadata-invalid-json');
    return finish();
  }
  if (!isRecord(metadata)) {
    add('metadata-invalid');
    return finish();
  }
  if (typeof metadata.schema === 'string') result.metadataSchema = metadata.schema;
  if (typeof metadata.version === 'string') result.metadataVersion = metadata.version;
  if (metadata.schema !== HELP_PACKAGE_SCHEMA) {
    add('metadata-schema-mismatch');
    return finish();
  }
  if (metadata.version !== HELP_PACKAGE_VERSION) {
    add('metadata-version-mismatch');
    return finish();
  }
  if (!isRecord(metadata.source) || !isRecord(metadata.bundle)) {
    add('metadata-invalid');
    return finish();
  }

  const runtimeRoot = path.dirname(path.dirname(resolvedMetadataPath));
  const expectedSourcePath = path.join(runtimeRoot, ...HELP_PACKAGE_SOURCE_RELATIVE_PATH.split('/'));
  const expectedBundlePath = path.join(runtimeRoot, ...HELP_PACKAGE_BUNDLE_RELATIVE_PATH.split('/'));
  if (typeof sourcePath === 'string' && sourcePath && path.resolve(sourcePath) !== expectedSourcePath) {
    add('source-path-not-adjacent-to-metadata');
  }

  // --- metadata.source vs the loaded source bytes/object -------------------
  if (metadata.source.path !== HELP_PACKAGE_SOURCE_RELATIVE_PATH) add('source-path-mismatch');
  if (metadata.source.schema !== source?.schema) add('source-schema-mismatch');
  if (metadata.source.version !== source?.version) add('source-version-mismatch');
  if (!actualSourceBytes || metadata.source.bytes !== actualSourceBytes.length) add('source-bytes-mismatch');
  if (!sourceSha || metadata.source.sha256 !== sourceSha) add('source-sha256-mismatch');
  if (!sourceHash || metadata.source.sourceHash !== sourceHash) add('source-hash-mismatch');
  if (sourceHash && bundle?.manifest?.sourceHash !== sourceHash) add('bundle-source-hash-mismatch');

  // --- metadata.bundle vs the loaded/rebuilt bundle ------------------------
  if (metadata.bundle.path !== HELP_PACKAGE_BUNDLE_RELATIVE_PATH) add('bundle-path-mismatch');
  if (metadata.bundle.schema !== bundle?.schema) add('bundle-schema-mismatch');
  if (metadata.bundle.version !== bundleVersion) add('bundle-version-mismatch');
  if (!bundleExportDigest || metadata.bundle.exportDigest !== bundleExportDigest) add('bundle-digest-mismatch');

  // --- the on-disk packaged bundle file must match its metadata + loaded one
  let bundleBytes = null;
  try {
    bundleBytes = readFileSync(expectedBundlePath);
  } catch (error) {
    add(error && error.code === 'ENOENT' ? 'bundle-file-missing' : 'bundle-file-unreadable');
  }
  if (bundleBytes) {
    result.bundleSha256 = sha256Hex(bundleBytes);
    if (metadata.bundle.bytes !== bundleBytes.length) add('bundle-bytes-mismatch');
    if (metadata.bundle.sha256 !== result.bundleSha256) add('bundle-sha256-mismatch');
    let onDiskBundle = null;
    try {
      onDiskBundle = JSON.parse(bundleBytes.toString('utf8'));
    } catch {
      add('bundle-file-invalid-json');
    }
    if (onDiskBundle !== null) {
      if (!isRecord(onDiskBundle)) add('bundle-file-invalid');
      else {
        if (onDiskBundle.schema !== bundle?.schema) add('bundle-file-schema-mismatch');
        if (onDiskBundle.version !== bundleVersion) add('bundle-file-version-mismatch');
        if (onDiskBundle.manifest?.exportDigest !== bundleExportDigest) add('bundle-file-digest-mismatch');
        if (onDiskBundle.manifest?.sourceHash !== bundle?.manifest?.sourceHash) add('bundle-file-source-hash-mismatch');
      }
    }
  }

  // --- the metadata's own file descriptors must name the same source/bundle
  if (!Array.isArray(metadata.files)) {
    add('metadata-files-missing');
  } else {
    const descriptorsOfRole = (role) => metadata.files
      .filter((entry) => isRecord(entry) && entry.role === role);
    const sourceDescriptors = descriptorsOfRole('source');
    const bundleDescriptors = descriptorsOfRole('bundle');
    if (sourceDescriptors.length !== 1) add('source-descriptor-missing');
    else {
      const descriptor = sourceDescriptors[0];
      if (descriptor.path !== metadata.source.path
        || descriptor.bytes !== metadata.source.bytes
        || descriptor.sha256 !== metadata.source.sha256) add('source-descriptor-mismatch');
    }
    if (bundleDescriptors.length !== 1) add('bundle-descriptor-missing');
    else {
      const descriptor = bundleDescriptors[0];
      if (descriptor.path !== metadata.bundle.path
        || descriptor.bytes !== metadata.bundle.bytes
        || descriptor.sha256 !== metadata.bundle.sha256) add('bundle-descriptor-mismatch');
    }
  }

  return finish();
}
