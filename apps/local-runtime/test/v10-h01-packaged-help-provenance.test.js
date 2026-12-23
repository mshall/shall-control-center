// V10 H01/H08 — packaged help provenance tests (SW-380).
//
// w324's help runtime hard-coded packaged=false / offlinePackaged=false even
// when w336's packaging flow had written the validated help payload beside the
// runtime. These tests prove the flags are now derived: the default repo
// checkout stays false (no help/help-package.json), a synthetic temp payload
// built by the REAL packaging builder reports true only with matching hashes,
// and missing / corrupt / mismatched metadata or payload stays false with a
// reason. HTTP request fields never choose the source or metadata path.
// No repo files are mutated: every fixture lives in a temp directory and the
// loaded help source remains the unreviewed baseline.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';

import {
  createHelpRuntime,
  registerHelpRoutes,
  DEFAULT_HELP_PACKAGE_METADATA_PATH,
  HELP_PACKAGE_METADATA_RELATIVE_PATH,
  HELP_PACKAGING_PROVENANCE_SCHEMA,
} from '../src/helpRuntime.js';
import { buildHelpPayloadInto } from '../../../scripts/build-help-bundle.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const SOURCE_PATH = path.join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const SOURCE_BYTES = readFileSync(SOURCE_PATH);
const SOURCE_SHA256 = sha256(SOURCE_BYTES);
const SOURCE = JSON.parse(SOURCE_BYTES.toString('utf8'));

const PACKAGE_SCHEMA = 'shall.help.package.v1';
const METADATA_REL = path.join('help', 'help-package.json');
const SOURCE_REL = path.join('docs', 'help', 'shall-help.v1.json');
const BUNDLE_REL = path.join('help', 'help-bundle.json');

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'shall-help-packaged-provenance-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function pathsOf(root) {
  return {
    root,
    sourcePath: path.join(root, SOURCE_REL),
    metadataPath: path.join(root, METADATA_REL),
    bundlePath: path.join(root, BUNDLE_REL),
  };
}

function packagedPayload(t) {
  const root = tempDir(t);
  const metadata = buildHelpPayloadInto(root);
  return { ...pathsOf(root), metadata };
}

function packagedRuntime(paths) {
  return createHelpRuntime({ sourcePath: paths.sourcePath, packageMetadataPath: paths.metadataPath });
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

// Apply a metadata mutation, assert packaged=false with the expected problem,
// then restore the original metadata bytes exactly.
function assertMetadataMismatch(paths, mutate, expectedCode) {
  const original = readFileSync(paths.metadataPath);
  try {
    const metadata = JSON.parse(original.toString('utf8'));
    mutate(metadata);
    writeFileSync(paths.metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, 'utf8');
    const status = packagedRuntime(paths).getStatus();
    assert.equal(status.available, true, `${expectedCode}: help must still load`);
    assert.equal(status.packaged, false, expectedCode);
    assert.equal(status.offlinePackaged, false, expectedCode);
    assert.equal(status.packaging.schema, HELP_PACKAGING_PROVENANCE_SCHEMA, expectedCode);
    assert.equal(status.packaging.packaged, false, expectedCode);
    assert.equal(status.packaging.verified, false, expectedCode);
    assert.notEqual(status.packaging.reason, 'verified', expectedCode);
    assert.ok(
      status.packaging.problems.includes(expectedCode),
      `${expectedCode} must be one of [${status.packaging.problems.join(', ')}]`,
    );
    return status;
  } finally {
    writeFileSync(paths.metadataPath, original);
  }
}

// ---------------------------------------------------------------------------
// 1. Repo checkout: no packaged payload adjacent to the runtime root.
// ---------------------------------------------------------------------------

test('repo checkout has no packaged help metadata: flags stay false with metadata-missing and request paths are ignored', async () => {
  assert.equal(DEFAULT_HELP_PACKAGE_METADATA_PATH, path.join(REPO_ROOT, 'help', 'help-package.json'));
  assert.equal(existsSync(DEFAULT_HELP_PACKAGE_METADATA_PATH), false, 'repo checkout must not ship help/help-package.json');
  assert.equal(HELP_PACKAGE_METADATA_RELATIVE_PATH, 'help/help-package.json');

  const runtime = createHelpRuntime();
  const status = runtime.getStatus();
  assert.equal(status.available, true);
  assert.equal(status.ok, true);
  assert.equal(status.packaged, false);
  assert.equal(status.offlinePackaged, false);
  assert.equal(status.source.origin, 'module-relative-repo-file');
  assert.equal(status.packaging.schema, HELP_PACKAGING_PROVENANCE_SCHEMA);
  assert.equal(status.packaging.packaged, false);
  assert.equal(status.packaging.verified, false);
  assert.equal(status.packaging.reason, 'metadata-missing');
  assert.deepEqual(status.packaging.problems, ['metadata-missing']);
  assert.equal(status.packaging.metadataPath, 'help/help-package.json');
  assert.equal(status.packaging.metadataFound, false);
  assert.equal(status.packaging.metadataSchema, null);
  assert.equal(status.packaging.metadataVersion, null);
  assert.equal(status.packaging.metadataSha256, null);
  assert.equal(status.packaging.sourcePath, 'docs/help/shall-help.v1.json');
  assert.equal(status.packaging.sourceSha256, SOURCE_SHA256);
  assert.equal(status.packaging.sourceHash, status.sourceHash);
  assert.equal(status.packaging.sourceVersion, SOURCE.version);
  assert.equal(status.packaging.bundlePath, 'help/help-bundle.json');
  assert.equal(status.packaging.bundleSha256, null);
  assert.equal(status.packaging.bundleExportDigest, status.bundle.exportDigest);
  assert.equal(status.packaging.bundleVersion, status.bundleVersion);

  // The content meta block carries the same derived flags + provenance.
  const meta = runtime.meta();
  assert.equal(meta.packaged, false);
  assert.equal(meta.offlinePackaged, false);
  assert.deepEqual(meta.packaging, status.packaging);

  // HTTP fields named like paths / flags never select a source, metadata path
  // or packaged state. The module-relative repo source stays the only input.
  const app = new Hono();
  registerHelpRoutes(app, runtime);
  for (const query of [
    `sourcePath=${encodeURIComponent(SOURCE_PATH)}`,
    'packageMetadataPath=/tmp/help/help-package.json',
    'metadataPath=../../etc/passwd',
    'helpPackagePath=/tmp/help/help-package.json',
    'packaged=true&offlinePackaged=true',
  ]) {
    const res = await app.request(`http://localhost/api/v1/help/status?${query}`);
    assert.equal(res.status, 200, query);
    const body = await res.json();
    assert.equal(body.packaged, false, query);
    assert.equal(body.offlinePackaged, false, query);
    assert.equal(body.packaging.reason, 'metadata-missing', query);
    assert.equal(body.packaging.metadataFound, false, query);
    assert.equal(body.sourceHash, status.sourceHash, query);
    assert.equal(body.sourceVersion, SOURCE.version, query);
  }
});

// ---------------------------------------------------------------------------
// 2. A real builder-produced temp payload verifies and reports packaged=true.
// ---------------------------------------------------------------------------

test('temp payload built by the packaging flow reports packaged=true only with matching source/bundle provenance', async (t) => {
  const payload = packagedPayload(t);
  const { metadata } = payload;
  assert.equal(metadata.schema, PACKAGE_SCHEMA);
  assert.equal(readFileSync(payload.metadataPath).length > 0, true);

  const runtime = packagedRuntime(payload);
  const status = runtime.getStatus();
  assert.equal(status.available, true);
  assert.equal(status.ok, true);
  assert.equal(status.packaged, true);
  assert.equal(status.offlinePackaged, true);
  assert.equal(status.source.origin, 'module-relative-packaged-file');

  const packaging = status.packaging;
  assert.equal(packaging.schema, HELP_PACKAGING_PROVENANCE_SCHEMA);
  assert.equal(packaging.packaged, true);
  assert.equal(packaging.verified, true);
  assert.equal(packaging.reason, 'verified');
  assert.deepEqual(packaging.problems, []);
  assert.equal(packaging.metadataPath, 'help/help-package.json');
  assert.equal(packaging.metadataFound, true);
  assert.equal(packaging.metadataSchema, PACKAGE_SCHEMA);
  assert.equal(packaging.metadataVersion, metadata.version);
  assert.equal(packaging.metadataSha256, sha256(readFileSync(payload.metadataPath)));
  assert.equal(packaging.sourcePath, 'docs/help/shall-help.v1.json');
  assert.equal(packaging.sourceSha256, metadata.source.sha256);
  assert.equal(packaging.sourceSha256, SOURCE_SHA256);
  assert.equal(packaging.sourceHash, metadata.source.sourceHash);
  assert.equal(packaging.sourceVersion, metadata.source.version);
  assert.equal(packaging.bundlePath, 'help/help-bundle.json');
  assert.equal(packaging.bundleSha256, metadata.bundle.sha256);
  assert.equal(packaging.bundleSha256, sha256(readFileSync(payload.bundlePath)));
  assert.equal(packaging.bundleExportDigest, metadata.bundle.exportDigest);
  assert.equal(packaging.bundleVersion, metadata.bundle.version);

  // Honesty is unchanged by packaging: the source is still unreviewed, coverage
  // is red and releaseReady stays false.
  assert.equal(status.reviewed, false);
  assert.equal(status.coverageStatus, 'red');
  assert.equal(status.coverageOk, false);
  assert.equal(status.pendingReview, 18);
  assert.equal(status.pendingReviewArticles, 29);
  assert.equal(status.releaseReady, false);
  assert.equal(status.review.reviewed, false);
  assert.equal(status.validation.ok, true);
  assert.equal(status.validation.warnings, 20);
  assert.equal(status.validation.coverageOk, false);
  assert.equal(status.validation.releaseReady, false);

  // No absolute filesystem path leaks into the status response.
  assert.equal(JSON.stringify(status).includes(payload.root), false);

  // Status and every meta-bearing content response agree.
  const app = new Hono();
  registerHelpRoutes(app, runtime);
  const indexRes = await app.request('http://localhost/api/v1/help?packaged=false');
  assert.equal(indexRes.status, 200);
  const index = await indexRes.json();
  assert.equal(index.meta.packaged, true);
  assert.equal(index.meta.offlinePackaged, true);
  assert.deepEqual(index.meta.packaging, packaging);
  const searchRes = await app.request('http://localhost/api/v1/help/search?q=backup&locale=en');
  assert.equal(searchRes.status, 200);
  const search = await searchRes.json();
  assert.equal(search.meta.packaged, true);
  assert.equal(search.meta.offlinePackaged, true);
  assert.equal(search.meta.packaging.reason, 'verified');
  assert.equal(search.meta.packaging.bundleSha256, metadata.bundle.sha256);
});

// ---------------------------------------------------------------------------
// 3. Missing / corrupt / mismatched metadata or payload stays false + reason.
// ---------------------------------------------------------------------------

test('tampered or missing packaged help metadata/bundle/source reports packaged=false with a specific reason', (t) => {
  const payload = packagedPayload(t);
  const originalMetadata = readFileSync(payload.metadataPath);
  const originalSource = readFileSync(payload.sourcePath);
  const originalBundle = readFileSync(payload.bundlePath);

  // Metadata schema/version and every source/bundle digest path.
  assertMetadataMismatch(payload, (m) => { m.schema = 'shall.help.package.v0'; }, 'metadata-schema-mismatch');
  assertMetadataMismatch(payload, (m) => { m.version = '9.9.9'; }, 'metadata-version-mismatch');
  assertMetadataMismatch(payload, (m) => { m.source.sha256 = '0'.repeat(64); }, 'source-sha256-mismatch');
  assertMetadataMismatch(payload, (m) => { m.source.sourceHash = '0'.repeat(64); }, 'source-hash-mismatch');
  assertMetadataMismatch(payload, (m) => { m.source.version = '9.9.9'; }, 'source-version-mismatch');
  assertMetadataMismatch(payload, (m) => { m.source.bytes += 1; }, 'source-bytes-mismatch');
  assertMetadataMismatch(payload, (m) => { m.source.path = 'docs/help/elsewhere.json'; }, 'source-path-mismatch');
  assertMetadataMismatch(payload, (m) => { m.bundle.exportDigest = '0'.repeat(64); }, 'bundle-digest-mismatch');
  assertMetadataMismatch(payload, (m) => { m.bundle.sha256 = '0'.repeat(64); }, 'bundle-sha256-mismatch');
  assertMetadataMismatch(payload, (m) => { m.bundle.bytes += 1; }, 'bundle-bytes-mismatch');
  assertMetadataMismatch(payload, (m) => { m.bundle.version = '9.9.9'; }, 'bundle-version-mismatch');
  assertMetadataMismatch(payload, (m) => { m.files = null; }, 'metadata-files-missing');
  assertMetadataMismatch(payload, (m) => {
    m.files.find((entry) => entry.role === 'source').sha256 = '0'.repeat(64);
  }, 'source-descriptor-mismatch');
  assertMetadataMismatch(payload, (m) => {
    m.files.find((entry) => entry.role === 'bundle').bytes += 1;
  }, 'bundle-descriptor-mismatch');

  // Missing metadata file.
  unlinkSync(payload.metadataPath);
  try {
    const missing = packagedRuntime(payload).getStatus();
    assert.equal(missing.available, true);
    assert.equal(missing.packaged, false);
    assert.equal(missing.packaging.reason, 'metadata-missing');
    assert.equal(missing.packaging.metadataFound, false);
    assert.equal(missing.packaging.metadataSha256, null);
  } finally {
    writeFileSync(payload.metadataPath, originalMetadata);
  }

  // Unparseable / non-object metadata.
  writeFileSync(payload.metadataPath, '{ not json', 'utf8');
  try {
    const corrupt = packagedRuntime(payload).getStatus();
    assert.equal(corrupt.available, true);
    assert.equal(corrupt.packaged, false);
    assert.equal(corrupt.packaging.reason, 'metadata-invalid-json');
    assert.equal(corrupt.packaging.metadataFound, true);
    assert.equal(corrupt.packaging.metadataSha256, sha256(Buffer.from('{ not json')));
  } finally {
    writeFileSync(payload.metadataPath, originalMetadata);
  }
  writeFileSync(payload.metadataPath, '[]', 'utf8');
  try {
    assert.equal(packagedRuntime(payload).getStatus().packaging.reason, 'metadata-invalid');
  } finally {
    writeFileSync(payload.metadataPath, originalMetadata);
  }

  // Missing packaged bundle file.
  unlinkSync(payload.bundlePath);
  try {
    const missingBundle = packagedRuntime(payload).getStatus();
    assert.equal(missingBundle.available, true);
    assert.equal(missingBundle.packaged, false);
    assert.equal(missingBundle.packaging.reason, 'bundle-file-missing');
    assert.equal(missingBundle.packaging.bundleSha256, null);
  } finally {
    writeFileSync(payload.bundlePath, originalBundle);
  }

  // Corrupt packaged bundle bytes.
  writeFileSync(payload.bundlePath, '{ broken bundle', 'utf8');
  try {
    const corruptBundle = packagedRuntime(payload).getStatus();
    assert.equal(corruptBundle.available, true);
    assert.equal(corruptBundle.packaged, false);
    assert.ok(corruptBundle.packaging.problems.includes('bundle-file-invalid-json'));
    assert.ok(corruptBundle.packaging.problems.includes('bundle-sha256-mismatch'));
  } finally {
    writeFileSync(payload.bundlePath, originalBundle);
  }

  // The loaded help source changed after packaging -> still available and
  // valid, but no longer the packaged source, so packaged must be false.
  const changedSource = JSON.parse(originalSource.toString('utf8'));
  changedSource.version = `${changedSource.version}-tampered`;
  writeFileSync(payload.sourcePath, JSON.stringify(changedSource), 'utf8');
  try {
    const changed = packagedRuntime(payload).getStatus();
    assert.equal(changed.available, true);
    assert.equal(changed.sourceVersion, `${SOURCE.version}-tampered`);
    assert.equal(changed.packaged, false);
    assert.equal(changed.offlinePackaged, false);
    assert.ok(changed.packaging.problems.includes('source-hash-mismatch'));
    assert.ok(changed.packaging.problems.includes('bundle-digest-mismatch'));
    assert.equal(changed.reviewed, false);
    assert.equal(changed.releaseReady, false);
  } finally {
    writeFileSync(payload.sourcePath, originalSource);
  }

  // Restored fixture verifies again.
  const restored = packagedRuntime(payload).getStatus();
  assert.equal(restored.packaged, true);
  assert.equal(restored.packaging.reason, 'verified');
});

test('metadata from another runtime root cannot verify a source it is not adjacent to', (t) => {
  const first = packagedPayload(t);
  const second = packagedPayload(t);
  assert.equal(first.metadata.source.sourceHash, second.metadata.source.sourceHash, 'same repo source -> same digest');
  const cross = createHelpRuntime({ sourcePath: second.sourcePath, packageMetadataPath: first.metadataPath }).getStatus();
  assert.equal(cross.available, true);
  assert.equal(cross.packaged, false);
  assert.equal(cross.offlinePackaged, false);
  assert.ok(cross.packaging.problems.includes('source-path-not-adjacent-to-metadata'), cross.packaging.problems.join(', '));
});

test('packaging provenance is cached with the loaded runtime until a new runtime reloads', (t) => {
  const payload = packagedPayload(t);
  const originalMetadata = readFileSync(payload.metadataPath);
  const runtime = packagedRuntime(payload);
  assert.equal(runtime.getStatus().packaged, true);
  try {
    writeFileSync(payload.metadataPath, '{ corrupted after load', 'utf8');
    const stillCached = runtime.getStatus();
    assert.equal(stillCached.packaged, true);
    assert.equal(stillCached.packaging.reason, 'verified');
    assert.equal(stillCached.cache.loadCount, 1);
    // A new runtime (process restart) re-reads and refuses to claim.
    const reloaded = packagedRuntime(payload).getStatus();
    assert.equal(reloaded.available, true);
    assert.equal(reloaded.packaged, false);
    assert.equal(reloaded.packaging.reason, 'metadata-invalid-json');
  } finally {
    writeFileSync(payload.metadataPath, originalMetadata);
  }
});

// ---------------------------------------------------------------------------
// 4. Request-supplied paths never override the module-relative detection.
// ---------------------------------------------------------------------------

test('request sourcePath/packageMetadataPath fields cannot flip repo or packaged status', async (t) => {
  const payload = packagedPayload(t);
  const alt = packagedPayload(t);
  // An alternate, independently valid source (version bumped) plus its metadata
  // exist. A request naming them must not change the module-relative result.
  const altSource = readJson(alt.sourcePath);
  altSource.version = `${altSource.version}-alt`;
  writeFileSync(alt.sourcePath, JSON.stringify(altSource), 'utf8');

  const packagedRuntimeInstance = packagedRuntime(payload);
  const packagedStatus = packagedRuntimeInstance.getStatus();
  assert.equal(packagedStatus.packaged, true);
  const packagedApp = new Hono();
  registerHelpRoutes(packagedApp, packagedRuntimeInstance);
  const packagedQuery = [
    `sourcePath=${encodeURIComponent(alt.sourcePath)}`,
    `packageMetadataPath=${encodeURIComponent(alt.metadataPath)}`,
    'helpSourcePath=../../etc/passwd',
    'packaged=false&offlinePackaged=false&reason=metadata-missing',
  ].join('&');
  const packagedRes = await packagedApp.request(`http://localhost/api/v1/help/status?${packagedQuery}`);
  assert.equal(packagedRes.status, 200);
  const packagedBody = await packagedRes.json();
  assert.equal(packagedBody.packaged, true);
  assert.equal(packagedBody.offlinePackaged, true);
  assert.equal(packagedBody.sourceVersion, SOURCE.version);
  assert.equal(packagedBody.sourceHash, packagedStatus.sourceHash);
  assert.equal(packagedBody.packaging.reason, 'verified');
  assert.equal(packagedBody.packaging.sourcePath, 'docs/help/shall-help.v1.json');

  // A repo runtime asked to use the temp packaged payload still says false.
  const repoRuntime = createHelpRuntime();
  const repoApp = new Hono();
  registerHelpRoutes(repoApp, repoRuntime);
  const repoQuery = [
    `sourcePath=${encodeURIComponent(payload.sourcePath)}`,
    `packageMetadataPath=${encodeURIComponent(payload.metadataPath)}`,
    'packaged=true&offlinePackaged=true',
  ].join('&');
  const repoRes = await repoApp.request(`http://localhost/api/v1/help/status?${repoQuery}`);
  assert.equal(repoRes.status, 200);
  const repoBody = await repoRes.json();
  assert.equal(repoBody.packaged, false);
  assert.equal(repoBody.offlinePackaged, false);
  assert.equal(repoBody.packaging.reason, 'metadata-missing');
  assert.equal(repoBody.sourceVersion, SOURCE.version);
  assert.equal(repoBody.sourceHash, packagedStatus.sourceHash);
});
