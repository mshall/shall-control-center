#!/usr/bin/env node
// V10 H01/H08 - build-time offline help payload for macOS and Windows packages.
//
// At package build time this reads the merged docs/help/shall-help.v1.json and
// produces ONE validated offline help bundle (packages/shall-product/src/
// helpBundle.js) plus the deterministic static site rendered from that same
// bundle (packages/shall-product/src/helpStaticRenderer.js). No network, clock,
// environment or real owner data is used. generatedAt stays null unless the
// caller pins one explicitly.
//
// Layout written below a runtime root (macOS Contents/Resources/runtime,
// Windows app/):
//   help/help-package.json        package metadata + file hashes (this module)
//   help/help-bundle.json         validated shall.help.bundle.v1 export
//   help/static/manifest.json     static export manifest from the renderer
//   help/static/<locale>/index.html
//   docs/help/shall-help.v1.json  source copy for the existing module-relative
//                                 helpRuntime path (no runtime code change)
//
// Builds fail closed: a missing/corrupt/schema-invalid source, missing help
// content, secret-pattern or private-path content, or any renderer/export
// validation failure aborts before the package can be sealed. Validation
// findings never echo matched secret/private-path values.
import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  buildHelpBundle,
  canonicalJson,
  HELP_BUNDLE_SCHEMA,
  validateHelpBundle,
  helpSourceHash,
} from '../packages/shall-product/src/helpBundle.js';
import {
  HELP_STATIC_SCHEMA,
  HELP_STATIC_VERSION,
  renderHelpStaticSite,
  verifyHelpStaticExport,
} from '../packages/shall-product/src/helpStaticRenderer.js';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const HELP_PACKAGE_SCHEMA = 'shall.help.package.v1';
export const HELP_PACKAGE_VERSION = '1.0.0';
export const HELP_SOURCE_RELATIVE_PATH = 'docs/help/shall-help.v1.json';
export const HELP_DIR_RELATIVE = 'help';
export const HELP_BUNDLE_RELATIVE_PATH = 'help/help-bundle.json';
export const HELP_PACKAGE_METADATA_RELATIVE_PATH = 'help/help-package.json';
export const HELP_STATIC_DIR_RELATIVE = 'help/static';
export const HELP_STATIC_MANIFEST_RELATIVE_PATH = 'help/static/manifest.json';
// The human-review store is NOT part of the validated Help payload metadata
// (no source/bundle/static descriptor). The macOS packager copies its initial
// template below runtime/docs/help/review/ and verifies it separately, so the
// payload listing explicitly excludes that directory.
export const HELP_REVIEW_DIR_RELATIVE = 'docs/help/review/';
export const HELP_SOURCE_SCHEMA = 'shall.help.source.v1';

export const HELP_PACKAGE_LIMITS = Object.freeze([
  'Bundle hashes are SHA-256 integrity checks written by the packaging build; they are not a signature or a release-review claim.',
  'Help content remains unreviewed in the baseline source: reviewed=false and pendingReview is copied from the validated bundle, not self-certified.',
  'The runtime help API resolves the bundled docs/help source through its existing module-relative default path; the w324 runtime metadata still reports offlinePackaged=false and packaged=false because it was not changed in this packaging-only slice.',
  'No GUI, keyboard, screen-reader, native-host, or real Windows execution is claimed by this payload.',
]);

export class HelpPackageError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'HelpPackageError';
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details = {}) {
  throw new HelpPackageError(code, message, details);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function sortedUniqueStrings(values) {
  return [...new Set((Array.isArray(values) ? values : []).filter((value) => typeof value === 'string'))].sort();
}

function codesOf(findings) {
  return sortedUniqueStrings((Array.isArray(findings) ? findings : []).map((finding) => (isRecord(finding) ? finding.code : null)));
}

function warningsByCode(warnings) {
  const counts = {};
  for (const warning of Array.isArray(warnings) ? warnings : []) {
    const code = isRecord(warning) && typeof warning.code === 'string' ? warning.code : 'unknown';
    counts[code] = (counts[code] ?? 0) + 1;
  }
  return counts;
}

function deriveValidationMetadata(validation) {
  return {
    schema: validation.schema,
    ok: validation.ok === true,
    failures: validation.summary.failures,
    warnings: validation.summary.warnings,
    warningsByCode: warningsByCode(validation.warnings),
    criticalUnreviewed: validation.summary.criticalUnreviewed,
    coverageOk: validation.coverageOk === true,
    reviewReady: validation.reviewReady === true,
    releaseReady: validation.releaseReady === true,
  };
}

function deriveReviewMetadata(source, bundle, validation) {
  const critical = isRecord(bundle.review?.critical) ? bundle.review.critical : {};
  const unreviewed = Array.isArray(critical.unreviewed) ? critical.unreviewed.length : 0;
  const queueCounts = isRecord(source.reviewQueue?.pendingCounts) ? source.reviewQueue.pendingCounts : {};
  return {
    reviewed: bundle.review?.reviewed === true,
    pendingReview: unreviewed,
    pendingReviewArticles: Number.isInteger(queueCounts.articles) ? queueCounts.articles : null,
    selfCertified: bundle.review?.selfCertified === true,
    qualifies: bundle.review?.qualifies === true,
    status: bundle.review?.status ?? null,
    coverageOk: bundle.coverage?.ok === true,
    coverageStatus: bundle.coverage?.ok === true ? 'green' : 'red',
    releaseReady: validation.releaseReady === true,
    criticalTotal: Number.isInteger(critical.total) ? critical.total : null,
    criticalVerified: Number.isInteger(critical.verified) ? critical.verified : null,
    criticalUnreviewed: unreviewed,
    benchmarkReviewed: bundle.review?.benchmark?.reviewed === true,
  };
}

function deriveCounts(bundle, source, staticManifest) {
  const locales = Array.isArray(bundle.locale?.locales) ? bundle.locale.locales : [];
  const articlesPerLocale = {};
  const sectionsPerLocale = {};
  let articleCount = 0;
  for (const locale of locales) {
    const list = Array.isArray(bundle.articles?.byLocale?.[locale]) ? bundle.articles.byLocale[locale] : [];
    articlesPerLocale[locale] = list.length;
    sectionsPerLocale[locale] = list.reduce((sum, article) => sum + (Array.isArray(article.sections) ? article.sections.length : 0), 0);
    articleCount = Math.max(articleCount, list.length);
  }
  return {
    locales: locales.length,
    articlesPerLocale,
    sectionsPerLocale,
    articleCount,
    localizedArticles: locales.reduce((sum, locale) => sum + articlesPerLocale[locale], 0),
    errorCodes: Array.isArray(bundle.errorCodes) ? bundle.errorCodes.length : 0,
    flags: Array.isArray(bundle.flags) ? bundle.flags.length : 0,
    searchDocuments: Array.isArray(bundle.searchIndex?.documents) ? bundle.searchIndex.documents.length : 0,
    assets: Array.isArray(bundle.assets?.manifest) ? bundle.assets.manifest.length : 0,
    screens: Array.isArray(source.inventory?.screens) ? source.inventory.screens.length : 0,
    actions: Array.isArray(source.inventory?.actions) ? source.inventory.actions.length : 0,
    staticPages: Array.isArray(staticManifest.files) ? staticManifest.files.length : 0,
    staticFiles: (Array.isArray(staticManifest.files) ? staticManifest.files.length : 0) + 1,
  };
}

function deriveAssetsMetadata(bundle) {
  return {
    count: Array.isArray(bundle.assets?.manifest) ? bundle.assets.manifest.length : 0,
    manifestSha256: bundle.manifest?.hashes?.assets ?? null,
    manifest: Array.isArray(bundle.assets?.manifest) ? bundle.assets.manifest : [],
  };
}

function deriveStaticPages(staticManifest, files) {
  const pages = [];
  for (const entry of Array.isArray(staticManifest.files) ? staticManifest.files : []) {
    if (!isRecord(entry) || typeof entry.name !== 'string') continue;
    const path = `${HELP_STATIC_DIR_RELATIVE}/${entry.name}`;
    const data = files.get(path) ?? null;
    pages.push({
      name: entry.name,
      locale: entry.locale ?? null,
      direction: entry.direction ?? null,
      mediaType: entry.mediaType ?? null,
      path,
      bytes: data ? data.length : null,
      sha256: data ? sha256Buffer(data) : null,
    });
  }
  return pages;
}

function deriveStaticMetadata({ manifest, validation, manifestBytes, manifestSha256, files }) {
  return {
    schema: HELP_STATIC_SCHEMA,
    version: HELP_STATIC_VERSION,
    manifestSchema: manifest.schema,
    manifestVersion: manifest.version,
    manifestPath: HELP_STATIC_MANIFEST_RELATIVE_PATH,
    manifestBytes: manifestBytes.length,
    manifestSha256,
    bundleExportDigest: manifest.bundleExportDigest,
    locales: Array.isArray(manifest.locales) ? [...manifest.locales] : [],
    defaultLocale: manifest.defaultLocale ?? null,
    generatedAt: manifest.generatedAt ?? null,
    counts: isRecord(manifest.counts) ? manifest.counts : {},
    pages: deriveStaticPages(manifest, files),
    validation: {
      schema: validation.schema,
      ok: validation.ok === true,
      failures: Array.isArray(validation.failures) ? validation.failures.length : 0,
      warnings: Array.isArray(validation.warnings) ? validation.warnings.length : 0,
    },
  };
}

/**
 * Build the validated bundle + static site in memory and return every file
 * buffer that writeHelpPayload() will place under the runtime root. Pure apart
 * from reading the source file.
 */
export function createHelpPayload({
  repoRoot = REPO_ROOT,
  sourcePath = null,
  generatedAt,
  now,
  requireReviewed = false,
  requireCoverage = false,
} = {}) {
  const root = resolve(repoRoot);
  const inputPath = sourcePath ? resolve(sourcePath) : join(root, HELP_SOURCE_RELATIVE_PATH);
  let text;
  try {
    text = readFileSync(inputPath, 'utf8');
  } catch (error) {
    fail('help-package/source-missing', 'help source is missing or unreadable', {
      cause: typeof error?.code === 'string' ? error.code : null,
    });
  }
  let source;
  try {
    source = JSON.parse(text);
  } catch {
    fail('help-package/source-invalid-json', 'help source is not valid JSON');
  }
  if (!isRecord(source) || source.schema !== HELP_SOURCE_SCHEMA) {
    fail('help-package/source-invalid', `help source schema must be ${HELP_SOURCE_SCHEMA}`);
  }
  if (typeof source.version !== 'string' || !source.version.trim()) {
    fail('help-package/source-invalid', 'help source version is missing');
  }
  if (!Array.isArray(source.articles) || source.articles.length === 0) {
    fail('help-package/source-invalid', 'help source has no articles');
  }

  const buildOptions = {};
  if (typeof generatedAt === 'string') buildOptions.generatedAt = generatedAt;
  if (typeof now === 'string') buildOptions.now = now;
  let bundle;
  try {
    bundle = buildHelpBundle(source, buildOptions);
  } catch (error) {
    fail('help-package/source-invalid', 'help bundle could not be built from the source', {
      cause: typeof error?.code === 'string' ? error.code : null,
    });
  }
  let validation;
  try {
    validation = validateHelpBundle(bundle, {
      source,
      requireReviewed: requireReviewed === true,
      requireCoverage: requireCoverage === true,
    });
  } catch {
    fail('help-package/bundle-invalid', 'help bundle validation threw');
  }
  if (!isRecord(validation) || validation.ok !== true) {
    const failureCodes = codesOf(validation?.failures);
    fail('help-package/bundle-invalid', `help bundle validation failed: ${failureCodes.join(', ') || 'unknown'}`, {
      failureCodes,
      failureCount: Array.isArray(validation?.failures) ? validation.failures.length : null,
    });
  }
  if (bundle.schema !== HELP_BUNDLE_SCHEMA) fail('help-package/bundle-invalid', 'unexpected bundle schema');

  let site;
  try {
    site = renderHelpStaticSite(bundle, { source });
  } catch (error) {
    fail('help-package/static-render-failed', 'help static site could not be rendered from the validated bundle', {
      cause: typeof error?.code === 'string' ? error.code : null,
      failureCodes: codesOf(error?.details?.failures),
    });
  }
  const staticVerification = verifyHelpStaticExport(site);
  if (!staticVerification.ok) {
    fail('help-package/static-validation-failed', `help static export failed validation: ${codesOf(staticVerification.failures).join(', ')}`, {
      failureCodes: codesOf(staticVerification.failures),
    });
  }
  if (site.manifest.bundleExportDigest !== bundle.manifest.exportDigest) {
    fail('help-package/static-validation-failed', 'static export bundle digest does not match the validated bundle');
  }

  const sourceBytes = Buffer.from(text, 'utf8');
  const bundleBytes = Buffer.from(`${canonicalJson(bundle)}\n`, 'utf8');
  const files = new Map();
  files.set(HELP_SOURCE_RELATIVE_PATH, sourceBytes);
  files.set(HELP_BUNDLE_RELATIVE_PATH, bundleBytes);
  for (const file of site.files) {
    const path = `${HELP_STATIC_DIR_RELATIVE}/${file.name}`;
    files.set(path, Buffer.from(file.content, 'utf8'));
  }

  const manifestBytes = files.get(HELP_STATIC_MANIFEST_RELATIVE_PATH);
  const staticMetadata = deriveStaticMetadata({
    manifest: site.manifest,
    validation: site.validation,
    manifestBytes,
    manifestSha256: sha256Buffer(manifestBytes),
    files,
  });

  const descriptors = [];
  descriptors.push({
    role: 'source',
    path: HELP_SOURCE_RELATIVE_PATH,
    bytes: sourceBytes.length,
    sha256: sha256Buffer(sourceBytes),
  });
  descriptors.push({
    role: 'bundle',
    path: HELP_BUNDLE_RELATIVE_PATH,
    bytes: bundleBytes.length,
    sha256: sha256Buffer(bundleBytes),
  });
  descriptors.push({
    role: 'static-manifest',
    path: HELP_STATIC_MANIFEST_RELATIVE_PATH,
    bytes: manifestBytes.length,
    sha256: sha256Buffer(manifestBytes),
  });
  for (const page of staticMetadata.pages) {
    descriptors.push({
      role: 'static-page',
      locale: page.locale,
      direction: page.direction,
      path: page.path,
      bytes: page.bytes,
      sha256: page.sha256,
    });
  }
  descriptors.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const metadata = {
    schema: HELP_PACKAGE_SCHEMA,
    version: HELP_PACKAGE_VERSION,
    generatedAt: bundle.generatedAt ?? null,
    bundle: {
      schema: bundle.schema,
      version: bundle.version,
      path: HELP_BUNDLE_RELATIVE_PATH,
      bytes: bundleBytes.length,
      sha256: sha256Buffer(bundleBytes),
      exportDigest: bundle.manifest.exportDigest,
    },
    source: {
      schema: bundle.generatedFrom.schema,
      version: bundle.generatedFrom.version,
      sourceHash: bundle.manifest.sourceHash,
      sourceStatus: bundle.generatedFrom.sourceStatus ?? null,
      updatedAt: bundle.generatedFrom.updatedAt ?? null,
      evaluatedAt: bundle.generatedFrom.evaluatedAt ?? null,
      behaviorBaseline: bundle.generatedFrom.behaviorBaseline ?? null,
      path: HELP_SOURCE_RELATIVE_PATH,
      bytes: sourceBytes.length,
      sha256: sha256Buffer(sourceBytes),
    },
    static: staticMetadata,
    counts: deriveCounts(bundle, source, site.manifest),
    assets: deriveAssetsMetadata(bundle),
    review: deriveReviewMetadata(source, bundle, validation),
    validation: deriveValidationMetadata(validation),
    files: descriptors,
    limits: [...HELP_PACKAGE_LIMITS],
  };

  return { metadata, files, bundle, source, validation, site };
}

function writeFileEnsured(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o755 });
  writeFileSync(filePath, data, { mode: 0o644 });
}

/**
 * Write the validated help payload below outputDir (the runtime root of a
 * macOS/Windows package or a temp dir in tests). Only the generated `help`
 * directory is replaced; docs/help is written, never recursively deleted.
 */
export function buildHelpPayload({ outputDir, ...options } = {}) {
  if (typeof outputDir !== 'string' || !outputDir) fail('help-package/invalid-output', '--output directory is required');
  const out = resolve(outputDir);
  const root = resolve(options.repoRoot ?? REPO_ROOT);
  if (out === root) fail('help-package/invalid-output', 'refusing to write the help payload over the repository root');
  const payload = createHelpPayload(options);
  const helpDir = join(out, HELP_DIR_RELATIVE);
  rmSync(helpDir, { recursive: true, force: true });
  for (const [relativePath, data] of payload.files) writeFileEnsured(join(out, ...relativePath.split('/')), data);
  writeFileEnsured(join(out, ...HELP_PACKAGE_METADATA_RELATIVE_PATH.split('/')), Buffer.from(`${JSON.stringify(payload.metadata, null, 2)}\n`, 'utf8'));
  return payload.metadata;
}

/** Convenience alias: build the help payload directly inside a runtime root. */
export function buildHelpPayloadInto(runtimeRoot, options = {}) {
  return buildHelpPayload({ ...options, outputDir: runtimeRoot });
}

function listHelpFilesUnder(root) {
  const found = [];
  const visit = (directory, prefix) => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const absolute = join(directory, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (rel === HELP_REVIEW_DIR_RELATIVE.slice(0, -1)) continue;
      let stats;
      try {
        stats = lstatSync(absolute);
      } catch {
        continue;
      }
      if (stats.isDirectory()) visit(absolute, rel);
      else found.push(rel.split(sep).join('/'));
    }
  };
  visit(join(root, HELP_DIR_RELATIVE), HELP_DIR_RELATIVE);
  visit(join(root, 'docs', 'help'), 'docs/help');
  return found.sort();
}

function safeRelativeHelpPath(path) {
  if (typeof path !== 'string' || !path || path.includes('\\')) return false;
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) return false;
  const segments = path.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return false;
  return path.startsWith('help/') || path.startsWith('docs/help/');
}

function verifyHelpPayloadWithReader(read, { expected = null, listFiles = null } = {}) {
  const problems = [];
  const textOf = (path) => {
    const buffer = read(path);
    return buffer ? buffer.toString('utf8') : null;
  };
  const metadataText = textOf(HELP_PACKAGE_METADATA_RELATIVE_PATH);
  if (metadataText === null) {
    return { ok: false, problems: [`help metadata missing: ${HELP_PACKAGE_METADATA_RELATIVE_PATH}`], metadata: null };
  }
  let metadata;
  try {
    metadata = JSON.parse(metadataText);
  } catch {
    return { ok: false, problems: ['help metadata is not valid JSON'], metadata: null };
  }
  if (!isRecord(metadata)) return { ok: false, problems: ['help metadata must be an object'], metadata: null };
  if (metadata.schema !== HELP_PACKAGE_SCHEMA) problems.push(`unexpected help metadata schema: ${metadata.schema}`);
  if (metadata.version !== HELP_PACKAGE_VERSION) problems.push(`unexpected help metadata version: ${metadata.version}`);

  const listed = new Map();
  if (!Array.isArray(metadata.files)) {
    problems.push('help metadata files list is missing');
  } else {
    for (const entry of metadata.files) {
      if (!isRecord(entry) || typeof entry.path !== 'string') { problems.push('help metadata has an invalid file entry'); continue; }
      if (!safeRelativeHelpPath(entry.path)) { problems.push(`unsafe help file path: ${entry.path}`); continue; }
      if (listed.has(entry.path)) { problems.push(`duplicate help file entry: ${entry.path}`); continue; }
      const data = read(entry.path);
      if (!data) { problems.push(`help file listed in metadata is missing: ${entry.path}`); continue; }
      if (entry.bytes !== data.length) problems.push(`help file size mismatch: ${entry.path}`);
      const actualSha = sha256Buffer(data);
      if (entry.sha256 !== actualSha) problems.push(`help file sha256 mismatch: ${entry.path}`);
      listed.set(entry.path, { ...entry, data, actualSha });
    }
  }
  const pathsByRole = { source: [], bundle: [], 'static-manifest': [], 'static-page': [] };
  for (const [path, entry] of listed) {
    if (typeof entry.role === 'string' && Array.isArray(pathsByRole[entry.role])) pathsByRole[entry.role].push(path);
  }
  if (pathsByRole.source.length !== 1) problems.push('help metadata must list exactly one source file');
  if (pathsByRole.bundle.length !== 1) problems.push('help metadata must list exactly one bundle file');
  if (pathsByRole['static-manifest'].length !== 1) problems.push('help metadata must list exactly one static manifest');
  if (pathsByRole['static-page'].length === 0) problems.push('help metadata must list at least one static page');
  const requireDescriptor = (label, role, path, bytes, sha256) => {
    if (pathsByRole[role]?.length === 1 && pathsByRole[role][0] !== path) {
      problems.push(`${label} path does not match its metadata files entry`);
    }
    const entry = listed.get(path);
    if (!entry) { problems.push(`${label} is not listed in metadata files: ${path}`); return; }
    if (entry.role !== role) problems.push(`${label} files entry has the wrong role: ${path}`);
    if (entry.bytes !== bytes) problems.push(`${label} bytes metadata does not match its files entry`);
    if (entry.sha256 !== sha256) problems.push(`${label} sha256 metadata does not match its files entry`);
  };
  requireDescriptor('help source', 'source', metadata.source?.path, metadata.source?.bytes, metadata.source?.sha256);
  requireDescriptor('help bundle', 'bundle', metadata.bundle?.path, metadata.bundle?.bytes, metadata.bundle?.sha256);
  requireDescriptor('help static manifest', 'static-manifest', metadata.static?.manifestPath, metadata.static?.manifestBytes, metadata.static?.manifestSha256);
  const descriptorPages = [...listed.values()]
    .filter((entry) => entry.role === 'static-page')
    .map((entry) => ({
      path: entry.path,
      bytes: entry.bytes,
      sha256: entry.sha256,
      locale: entry.locale ?? null,
      direction: entry.direction ?? null,
    }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  if (listFiles) {
    const actualPaths = listFiles().filter((path) => path !== HELP_PACKAGE_METADATA_RELATIVE_PATH);
    for (const path of actualPaths) if (!listed.has(path)) problems.push(`unlisted help file present: ${path}`);
    for (const path of listed.keys()) if (!actualPaths.includes(path)) problems.push(`help metadata lists a file that is not present: ${path}`);
  }

  // Source + bundle: recompute semantic hashes and rerun the pure validators.
  const sourceText = textOf(metadata.source?.path ?? '');
  const bundleText = textOf(metadata.bundle?.path ?? '');
  let source = null;
  let bundle = null;
  let validation = null;
  if (sourceText === null) problems.push('packaged help source is missing');
  else {
    try { source = JSON.parse(sourceText); } catch { problems.push('packaged help source is not valid JSON'); }
  }
  if (bundleText === null) problems.push('packaged help bundle is missing');
  else {
    try { bundle = JSON.parse(bundleText); } catch { problems.push('packaged help bundle is not valid JSON'); }
  }
  if (source !== null) {
    if (!isRecord(source) || source.schema !== HELP_SOURCE_SCHEMA) problems.push('packaged help source has an unexpected schema');
    else {
      const actualSourceHash = helpSourceHash(source);
      if (metadata.source?.sourceHash !== actualSourceHash) problems.push('help metadata sourceHash does not match the packaged source');
      if (metadata.source?.version !== source.version) problems.push('help metadata source version does not match the packaged source');
    }
  }
  if (source !== null && bundle !== null) {
    if (bundle.schema !== HELP_BUNDLE_SCHEMA) problems.push(`unexpected help bundle schema: ${bundle.schema}`);
    if (metadata.bundle?.exportDigest !== bundle.manifest?.exportDigest) problems.push('help metadata exportDigest does not match the packaged bundle');
    if (metadata.bundle?.version !== bundle.version) problems.push('help metadata bundle version does not match the packaged bundle');
    if (metadata.bundle?.schema !== bundle.schema) problems.push('help metadata bundle schema does not match the packaged bundle');
    try {
      validation = validateHelpBundle(bundle, {
        source,
        expectedSourceHash: metadata.source?.sourceHash,
        expectedExportDigest: metadata.bundle?.exportDigest,
      });
    } catch {
      problems.push('help bundle validation threw');
    }
    if (validation) {
      if (validation.ok !== true) problems.push(`packaged help bundle failed validation: ${codesOf(validation.failures).join(', ')}`);
      try {
        const expectedValidation = deriveValidationMetadata(validation);
        if (canonicalJson(expectedValidation) !== canonicalJson(metadata.validation)) problems.push('help validation metadata does not match recomputed bundle validation');
        const expectedReview = deriveReviewMetadata(source, bundle, validation);
        if (canonicalJson(expectedReview) !== canonicalJson(metadata.review)) problems.push('help review metadata does not match recomputed bundle review');
      } catch {
        problems.push('help validation/review metadata could not be compared');
      }
    }
  }

  // Static site: reconstruct the export from the packaged files and use the
  // pure static verifier (hash checks, HTML safety, CSP, link/anchor checks).
  let staticManifest = null;
  const manifestPath = metadata.static?.manifestPath ?? '';
  const staticManifestText = textOf(manifestPath);
  if (staticManifestText === null) problems.push('packaged help static manifest is missing');
  else {
    try { staticManifest = JSON.parse(staticManifestText); } catch { problems.push('packaged help static manifest is not valid JSON'); }
  }
  if (staticManifest !== null) {
    const manifestBuffer = read(manifestPath);
    if (manifestBuffer) {
      if (metadata.static?.manifestBytes !== manifestBuffer.length) problems.push('help static manifest bytes metadata mismatch');
      if (metadata.static?.manifestSha256 !== sha256Buffer(manifestBuffer)) problems.push('help static manifest sha256 metadata mismatch');
    }
    if (bundle !== null && staticManifest.bundleExportDigest !== bundle.manifest?.exportDigest) problems.push('help static manifest bundle digest does not match the bundle');
    const exportFiles = [];
    let pagesOk = true;
    try {
      for (const entry of Array.isArray(staticManifest.files) ? staticManifest.files : []) {
        if (!isRecord(entry) || typeof entry.name !== 'string') { problems.push('help static manifest has an invalid file entry'); pagesOk = false; continue; }
        if (entry.name === 'manifest.json' || !entry.name.endsWith('.html')) { problems.push(`unsafe static manifest page name: ${entry.name}`); pagesOk = false; continue; }
        const path = `${HELP_STATIC_DIR_RELATIVE}/${entry.name}`;
        if (!listed.has(path)) problems.push(`help static page missing from metadata files list: ${path}`);
        const data = read(path);
        if (!data) { problems.push(`packaged help static page is missing: ${path}`); pagesOk = false; continue; }
        exportFiles.push({
          name: entry.name,
          mediaType: entry.mediaType,
          locale: entry.locale,
          direction: entry.direction,
          bytes: entry.bytes,
          sha256: entry.sha256,
          content: data.toString('utf8'),
        });
      }
      exportFiles.push({
        name: 'manifest.json',
        mediaType: 'application/json; charset=utf-8',
        bytes: Buffer.byteLength(staticManifestText, 'utf8'),
        sha256: sha256Buffer(Buffer.from(staticManifestText, 'utf8')),
        content: staticManifestText,
      });
      const staticValidation = verifyHelpStaticExport({
        schema: HELP_STATIC_SCHEMA,
        version: HELP_STATIC_VERSION,
        manifest: staticManifest,
        files: exportFiles,
      });
      if (!staticValidation.ok) {
        problems.push(`packaged help static export failed validation: ${codesOf(staticValidation.failures).join(', ')}`);
      }
      if (pagesOk) {
        const staticFilesMap = new Map();
        const allStaticNames = new Map();
        for (const entry of Array.isArray(staticManifest.files) ? staticManifest.files : []) {
          if (isRecord(entry) && typeof entry.name === 'string') {
            const path = `${HELP_STATIC_DIR_RELATIVE}/${entry.name}`;
            const data = read(path);
            if (data) staticFilesMap.set(path, data);
            allStaticNames.set(path, true);
          }
        }
        const derivedStatic = deriveStaticMetadata({
          manifest: staticManifest,
          validation: staticValidation,
          manifestBytes: manifestBuffer ?? Buffer.alloc(0),
          manifestSha256: manifestBuffer ? sha256Buffer(manifestBuffer) : null,
          files: staticFilesMap,
        });
        if (canonicalJson(derivedStatic) !== canonicalJson(metadata.static)) problems.push('help static metadata does not match the packaged static export');
        const expectedPageDescriptors = derivedStatic.pages
          .map((page) => ({ path: page.path, bytes: page.bytes, sha256: page.sha256, locale: page.locale, direction: page.direction }))
          .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
        if (canonicalJson(descriptorPages) !== canonicalJson(expectedPageDescriptors)) {
          problems.push('help static page file entries do not match the packaged static export');
        }
      }
    } catch (error) {
      problems.push(`help static verification threw: ${error?.message || error}`);
    }
  }
  if (bundle !== null && staticManifest !== null && source !== null) {
    try {
      const expectedCounts = deriveCounts(bundle, source, staticManifest);
      if (canonicalJson(expectedCounts) !== canonicalJson(metadata.counts)) problems.push('help counts metadata does not match the packaged bundle/source/static export');
      const expectedAssets = deriveAssetsMetadata(bundle);
      if (canonicalJson(expectedAssets) !== canonicalJson(metadata.assets)) problems.push('help assets metadata does not match the packaged bundle');
    } catch {
      problems.push('help counts/assets metadata could not be compared');
    }
  }
  if (expected !== null && expected !== undefined) {
    try {
      if (canonicalJson(expected) !== canonicalJson(metadata)) problems.push('help metadata does not match the package manifest help section');
    } catch {
      problems.push('package manifest help section could not be compared');
    }
  }

  return { ok: problems.length === 0, problems, metadata };
}

/** Verify a packaged help payload on disk (runtime root directory). */
export function verifyHelpPayloadDirectory(rootDir, { expected = null } = {}) {
  const root = resolve(rootDir);
  const read = (relativePath) => {
    if (typeof relativePath !== 'string' || !relativePath) return null;
    const absolute = join(root, ...relativePath.split('/'));
    try {
      if (!existsSync(absolute) || !statSync(absolute).isFile()) return null;
      return readFileSync(absolute);
    } catch {
      return null;
    }
  };
  return verifyHelpPayloadWithReader(read, {
    expected,
    listFiles: () => listHelpFilesUnder(root),
  });
}

/**
 * Verify the help payload from an in-memory package file map (used by the
 * Windows ZIP/stdout verifier where files are extracted to memory).
 */
export function verifyHelpPayloadFiles(files, { prefix = '', expected = null } = {}) {
  const base = prefix === '' ? '' : (prefix.endsWith('/') ? prefix : `${prefix}/`);
  const read = (relativePath) => {
    if (typeof relativePath !== 'string' || !relativePath) return null;
    const buffer = files.get(`${base}${relativePath}`);
    return Buffer.isBuffer(buffer) ? buffer : (buffer ? Buffer.from(buffer) : null);
  };
  const listFiles = () => [...files.keys()]
    .filter((path) => path.startsWith(base))
    .map((path) => path.slice(base.length))
    .filter((path) => (path.startsWith('help/') || path.startsWith('docs/help/'))
      && !path.startsWith(HELP_REVIEW_DIR_RELATIVE))
    .sort();
  return verifyHelpPayloadWithReader(read, { expected, listFiles });
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const USAGE = [
  'usage: node scripts/build-help-bundle.mjs --output <dir> [options]',
  '       node scripts/build-help-bundle.mjs --verify <runtime-root>',
  '',
  'Builds the validated offline help payload from docs/help/shall-help.v1.json.',
  '',
  'options:',
  '  --output <dir>         Runtime root to write help/ and docs/help/ below (required for a build).',
  '  --repo-root <dir>      Repository root containing docs/help (default: this checkout).',
  '  --source <path>        Optional explicit help source JSON path.',
  '  --generated-at <iso>   Pin bundle.generatedAt (default: null; no clock is read).',
  '  --now <iso>            Pin coverage/review evaluation time (default: source.evaluatedAt).',
  '  --require-reviewed     Fail if review evidence is missing (baseline must fail).',
  '  --require-coverage     Fail if coverage failures exist (baseline must fail).',
  '  --verify <root>        Verify an existing packaged help payload instead of building.',
  '  -h, --help             Show this help.',
].join('\n');

function parseCli(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '-h' || arg === '--help') { options.help = true; continue; }
    if (arg === '--require-reviewed') { options.requireReviewed = true; continue; }
    if (arg === '--require-coverage') { options.requireCoverage = true; continue; }
    if (!arg.startsWith('--')) fail('help-package/invalid-args', `unexpected argument: ${arg}`);
    const equals = arg.indexOf('=');
    const key = equals === -1 ? arg.slice(2) : arg.slice(2, equals);
    const known = new Set(['output', 'repo-root', 'source', 'generated-at', 'now', 'verify']);
    if (!known.has(key)) fail('help-package/invalid-args', `unknown option: --${key}`);
    let value;
    if (equals !== -1) value = arg.slice(equals + 1);
    else {
      value = args[index + 1];
      if (value === undefined) fail('help-package/invalid-args', `--${key} requires a value`);
      index += 1;
    }
    options[key] = value;
  }
  return options;
}

function main(argv) {
  const options = parseCli(argv);
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (options.verify !== undefined) {
    const result = verifyHelpPayloadDirectory(resolve(options.verify));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok ? 0 : 1;
  }
  if (!options.output) fail('help-package/invalid-args', '--output <dir> is required (or use --verify <runtime-root>)');
  const metadata = buildHelpPayload({
    outputDir: resolve(options.output),
    repoRoot: options['repo-root'] ? resolve(options['repo-root']) : REPO_ROOT,
    sourcePath: options.source ? resolve(options.source) : null,
    generatedAt: options['generated-at'],
    now: options.now,
    requireReviewed: options.requireReviewed === true,
    requireCoverage: options.requireCoverage === true,
  });
  process.stdout.write(`${JSON.stringify({
    ok: true,
    schema: metadata.schema,
    version: metadata.version,
    bundle: metadata.bundle,
    source: metadata.source,
    counts: metadata.counts,
    assets: { count: metadata.assets.count, manifestSha256: metadata.assets.manifestSha256 },
    review: metadata.review,
    static: { locales: metadata.static.locales, pages: metadata.static.pages, manifestSha256: metadata.static.manifestSha256 },
    validation: metadata.validation,
  }, null, 2)}\n`);
  return 0;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    if (error instanceof HelpPackageError) process.stderr.write(`build-help-bundle: [${error.code}] ${error.message}\n`);
    else process.stderr.write(`build-help-bundle: ${error && error.stack ? error.stack : error}\n`);
    process.exitCode = 1;
  }
}
