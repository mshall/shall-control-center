// V10 H01/H08 — package-time offline help bundle + static site tests.
//
// These tests exercise only packaging helpers and temporary files: they add the
// validated help payload to the macOS/Windows runtime payload, check manifest
// metadata/hashes, tamper detection, failure-closed source validation and the
// lightweight Windows staging layout. They make no GUI, native-host, Windows
// execution or content-review claim. The real macOS DMG test asserts the same
// payload in the built app; the opt-in Windows ZIP test does the same for ZIP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildHelpBundle,
  helpSourceHash,
  validateHelpBundle,
} from '../../../packages/shall-product/src/helpBundle.js';
import {
  renderHelpStaticSite,
  verifyHelpStaticExport,
} from '../../../packages/shall-product/src/helpStaticRenderer.js';
import {
  HELP_BUNDLE_RELATIVE_PATH,
  HELP_PACKAGE_METADATA_RELATIVE_PATH,
  HELP_PACKAGE_SCHEMA,
  HELP_SOURCE_RELATIVE_PATH,
  HELP_SOURCE_SCHEMA,
  buildHelpPayload,
  verifyHelpPayloadDirectory,
  verifyHelpPayloadFiles,
} from '../../../scripts/build-help-bundle.mjs';
import {
  DEFAULT_NODE_VERSION,
  inspectPeX64,
  stageWindowsPackage,
  verifyWindowsStagingDirectory,
  windowsChannelPlan,
  writePackageManifest,
} from '../../../scripts/build-windows-portable.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const SOURCE_PATH = join(REPO, HELP_SOURCE_RELATIVE_PATH);
const BUILDER = join(REPO, 'scripts/build-help-bundle.mjs');
const MAC_HELPERS = join(REPO, 'scripts/v64-package-helpers.mjs');
const MAC_SCRIPT = join(REPO, 'scripts/package-macos-dmg.sh');
const WINDOWS_BUILDER = join(REPO, 'scripts/build-windows-portable.mjs');

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

function makeTemp(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function writeJson(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function readSource() {
  return readJson(SOURCE_PATH);
}

function cloneDir(source, destination) {
  cpSync(source, destination, { recursive: true });
  return destination;
}

function readTree(root) {
  const files = new Map();
  const visit = (directory, prefix) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(absolute, rel);
      else files.set(rel, readFileSync(absolute));
    }
  };
  visit(root, '');
  return files;
}

function relPath(path) {
  return path.split(sep).join('/');
}

function syntheticPeX64() {
  const buffer = Buffer.alloc(0x200, 0x90);
  buffer.write('MZ', 0, 'latin1');
  buffer.writeUInt32LE(0x80, 0x3c);
  buffer.write('PE\u0000\u0000', 0x80, 'latin1');
  buffer.writeUInt16LE(0x8664, 0x84);
  buffer.writeUInt16LE(0x20b, 0x80 + 24);
  return buffer;
}

// ---------------------------------------------------------------------------
// Build contract
// ---------------------------------------------------------------------------

test('V10 package help payload is one deterministic validated bundle with a static site', (t) => {
  const base = makeTemp(t, 'shall-help-payload-');
  const out = join(base, 'out');
  const metadata = buildHelpPayload({ outputDir: out, repoRoot: REPO });
  const source = readSource();

  // Bundle = the pure deterministic build of the merged source (generatedAt stays null).
  const bundlePath = join(out, ...HELP_BUNDLE_RELATIVE_PATH.split('/'));
  const bundle = readJson(bundlePath);
  const pureBundle = buildHelpBundle(source);
  assert.deepEqual(bundle, pureBundle);
  assert.equal(metadata.schema, HELP_PACKAGE_SCHEMA);
  assert.equal(metadata.bundle.version, pureBundle.version);
  assert.equal(metadata.bundle.exportDigest, pureBundle.manifest.exportDigest);
  assert.equal(metadata.bundle.sha256, sha256(readFileSync(bundlePath)));
  assert.equal(metadata.bundle.bytes, readFileSync(bundlePath).length);
  assert.equal(metadata.source.sourceHash, helpSourceHash(source));
  assert.equal(metadata.source.sha256, sha256(readFileSync(SOURCE_PATH)));
  assert.equal(metadata.source.version, source.version);
  assert.equal(metadata.source.path, HELP_SOURCE_RELATIVE_PATH);
  assert.equal(readFileSync(join(out, ...HELP_SOURCE_RELATIVE_PATH.split('/'))).equals(readFileSync(SOURCE_PATH)), true);

  const validation = validateHelpBundle(bundle, { source });
  assert.equal(validation.ok, true);
  assert.equal(validation.failures.length, 0);
  assert.equal(validation.warnings.length, 20);
  assert.equal(validation.coverageOk, false);
  assert.equal(validation.releaseReady, false);
  assert.equal(metadata.validation.ok, true);
  assert.equal(metadata.validation.failures, 0);
  assert.equal(metadata.validation.warnings, 20);
  assert.equal(metadata.validation.criticalUnreviewed, 18);
  assert.equal(metadata.validation.releaseReady, false);
  assert.equal(metadata.validation.coverageOk, false);
  assert.equal(metadata.validation.warningsByCode['critical-unreviewed'], 18);
  assert.equal(metadata.validation.warningsByCode['source-unreviewed'], 1);
  assert.equal(metadata.validation.warningsByCode['benchmark-unreviewed'], 1);

  // Honesty is copied from the bundle/review, never self-certified.
  assert.equal(metadata.review.reviewed, false);
  assert.equal(metadata.review.pendingReview, 18);
  assert.equal(metadata.review.pendingReviewArticles, 23);
  assert.equal(metadata.review.criticalTotal, 18);
  assert.equal(metadata.review.criticalVerified, 0);
  assert.equal(metadata.review.criticalUnreviewed, 18);
  assert.equal(metadata.review.selfCertified, false);
  assert.equal(metadata.review.qualifies, false);
  assert.equal(metadata.review.status, 'unreviewed');
  assert.equal(metadata.review.coverageOk, false);
  assert.equal(metadata.review.coverageStatus, 'red');
  assert.equal(metadata.review.releaseReady, false);
  assert.equal(metadata.review.benchmarkReviewed, false);
  assert.equal(bundle.review.reviewed, false);
  assert.equal(bundle.review.critical.unreviewed.length, 18);
  assert.equal(bundle.review.qualifies, false);
  assert.equal(bundle.coverage.ok, false);

  // Counts/assets/static metadata.
  assert.deepEqual(metadata.counts, {
    locales: 2,
    articlesPerLocale: { ar: 23, en: 23 },
    sectionsPerLocale: { ar: 109, en: 109 },
    articleCount: 23,
    localizedArticles: 46,
    errorCodes: 60,
    flags: 20,
    searchDocuments: 46,
    assets: 0,
    screens: 27,
    actions: 80,
    staticPages: 2,
    staticFiles: 3,
  });
  assert.equal(metadata.assets.count, 0);
  assert.deepEqual(metadata.assets.manifest, []);
  assert.equal(metadata.assets.manifestSha256, bundle.manifest.hashes.assets);
  assert.equal(metadata.static.schema, 'shall.help.static.export.v1');
  assert.equal(metadata.static.bundleExportDigest, bundle.manifest.exportDigest);
  assert.equal(metadata.static.locales.length, 2);
  assert.deepEqual(metadata.static.pages.map((page) => page.locale).sort(), ['ar', 'en']);
  assert.deepEqual(metadata.static.pages.map((page) => page.direction).sort(), ['ltr', 'rtl']);
  assert.equal(metadata.static.manifestPath, 'help/static/manifest.json');

  // The static site is the deterministic renderer output of the same bundle.
  const site = renderHelpStaticSite(bundle, { source });
  assert.equal(site.validation.ok, true);
  assert.equal(verifyHelpStaticExport(site).ok, true);
  assert.equal(site.manifest.bundleExportDigest, metadata.bundle.exportDigest);
  for (const file of site.files) {
    const written = readFileSync(join(out, 'help', 'static', ...file.name.split('/')), 'utf8');
    assert.equal(written, file.content, `static file differs from renderer: ${file.name}`);
    assert.equal(sha256(Buffer.from(written, 'utf8')), file.sha256);
  }
  assert.equal(metadata.static.manifestSha256, site.files.find((file) => file.name === 'manifest.json').sha256);

  // On-disk verification checks every descriptor and the pure validators.
  const check = verifyHelpPayloadDirectory(out, { expected: metadata });
  assert.deepEqual(check.problems, []);
  assert.equal(check.ok, true);
  assert.deepEqual(check.metadata, metadata);
  assert.deepEqual(readJson(join(out, ...HELP_PACKAGE_METADATA_RELATIVE_PATH.split('/'))), metadata);

  // In-memory (Windows ZIP-style) verifier consumes the same payload map.
  const mapCheck = verifyHelpPayloadFiles(readTree(out), { expected: metadata });
  assert.deepEqual(mapCheck.problems, []);
  assert.equal(mapCheck.ok, true);

  // No absolute checkout/personal paths in the generated metadata/bundle.
  const metadataText = JSON.stringify(metadata);
  assert.equal(metadataText.includes(REPO), false);
  assert.equal(metadataText.includes('/Users/'), false);
  assert.equal(metadataText.includes('\\Users\\'), false);
  assert.equal(JSON.stringify(bundle).includes(REPO), false);

  // Determinism: a second build is byte/metadata identical (no clock, no random).
  const out2 = join(base, 'out2');
  const metadata2 = buildHelpPayload({ outputDir: out2, repoRoot: REPO });
  assert.deepEqual(metadata2, metadata);
  assert.equal(sha256(readFileSync(join(out2, ...HELP_BUNDLE_RELATIVE_PATH.split('/')))), metadata.bundle.sha256);

  // CLI build + verify use the same contract.
  const cliOut = join(base, 'cli-out');
  const build = spawnSync(process.execPath, [BUILDER, '--output', cliOut, '--repo-root', REPO], { encoding: 'utf8', timeout: 120_000 });
  assert.equal(build.status, 0, build.stderr);
  const summary = JSON.parse(build.stdout);
  assert.equal(summary.ok, true);
  assert.equal(summary.bundle.exportDigest, metadata.bundle.exportDigest);
  assert.equal(summary.review.reviewed, false);
  assert.equal(summary.review.pendingReview, 18);
  const verify = spawnSync(process.execPath, [BUILDER, '--verify', cliOut], { encoding: 'utf8', timeout: 120_000 });
  assert.equal(verify.status, 0, verify.stderr);
  assert.equal(JSON.parse(verify.stdout).ok, true);
});

test('V10 help payload build fails closed on missing, invalid, secret-pattern and private-path sources', (t) => {
  const base = makeTemp(t, 'shall-help-invalid-');
  const source = readSource();
  const out = join(base, 'out-missing');
  assert.throws(
    () => buildHelpPayload({ outputDir: out, repoRoot: REPO, sourcePath: join(base, 'absent.json') }),
    (error) => error.code === 'help-package/source-missing',
  );
  assert.equal(existsSync(join(out, 'help')), false, 'a missing source must not produce a payload');

  const corrupt = join(base, 'corrupt.json');
  writeFileSync(corrupt, '{"schema":');
  assert.throws(
    () => buildHelpPayload({ outputDir: join(base, 'out-corrupt'), repoRoot: REPO, sourcePath: corrupt }),
    (error) => error.code === 'help-package/source-invalid-json',
  );
  const corruptDir = join(base, 'out-corrupt');
  const cliCorrupt = spawnSync(process.execPath, [BUILDER, '--output', corruptDir, '--source', corrupt], { encoding: 'utf8' });
  assert.notEqual(cliCorrupt.status, 0);
  assert.match(cliCorrupt.stderr, /build-help-bundle: \[help-package\/source-invalid-json\]/);
  assert.equal(existsSync(join(corruptDir, 'help')), false);

  const wrongSchema = join(base, 'wrong-schema.json');
  writeJson(wrongSchema, { schema: 'shall.help.source.v2', version: '1.0.0', articles: [{ id: 'x' }] });
  assert.throws(
    () => buildHelpPayload({ outputDir: join(base, 'out-schema'), repoRoot: REPO, sourcePath: wrongSchema }),
    (error) => error.code === 'help-package/source-invalid' && error.message.includes(HELP_SOURCE_SCHEMA),
  );

  const empty = join(base, 'empty.json');
  writeJson(empty, { schema: HELP_SOURCE_SCHEMA, version: '1.0.0', articles: [] });
  assert.throws(
    () => buildHelpPayload({ outputDir: join(base, 'out-empty'), repoRoot: REPO, sourcePath: empty }),
    (error) => error.code === 'help-package/source-invalid',
  );

  // Secret and private-path literals are assembled at runtime so this test file
  // itself does not match the repository secret scanner.
  const secretSource = readSource();
  const secretLiteral = ['-----BEGIN ', 'PRIVATE KEY-----'].join('');
  secretSource.articles[0].locales.en.body[0].text += ` ${secretLiteral}`;
  const secretPath = join(base, 'secret-source.json');
  writeJson(secretPath, secretSource);
  const secretOut = join(base, 'out-secret');
  assert.throws(
    () => buildHelpPayload({ outputDir: secretOut, repoRoot: REPO, sourcePath: secretPath }),
    (error) => {
      assert.equal(error.code, 'help-package/bundle-invalid');
      assert.ok(error.details.failureCodes.includes('secret-pattern'), `failureCodes: ${error.details.failureCodes}`);
      assert.equal(String(error.message).includes(secretLiteral), false, 'validation must not echo a matched secret');
      return true;
    },
  );
  assert.equal(existsSync(join(secretOut, 'help')), false, 'a secret-pattern source must not produce a payload');

  const privateSource = readSource();
  const privateLiteral = `/${'Users'}/example/private`;
  privateSource.articles[0].locales.en.body[0].text += ` ${privateLiteral}`;
  const privatePath = join(base, 'private-source.json');
  writeJson(privatePath, privateSource);
  assert.throws(
    () => buildHelpPayload({ outputDir: join(base, 'out-private'), repoRoot: REPO, sourcePath: privatePath }),
    (error) => {
      assert.equal(error.code, 'help-package/bundle-invalid');
      assert.ok(error.details.failureCodes.includes('unsafe-private-path'), `failureCodes: ${error.details.failureCodes}`);
      assert.equal(String(error.message).includes(privateLiteral), false, 'validation must not echo a matched private path');
      return true;
    },
  );

  // Optional strict review/coverage gates fail honestly on the baseline.
  assert.throws(
    () => buildHelpPayload({ outputDir: join(base, 'out-review'), repoRoot: REPO, requireReviewed: true }),
    (error) => error.code === 'help-package/bundle-invalid'
      && error.details.failureCodes.includes('critical-unreviewed')
      && error.details.failureCodes.includes('source-unreviewed')
      && error.details.failureCodes.includes('benchmark-unreviewed'),
  );
  assert.throws(
    () => buildHelpPayload({ outputDir: join(base, 'out-coverage'), repoRoot: REPO, requireCoverage: true }),
    (error) => error.code === 'help-package/bundle-invalid'
      && error.details.failureCodes.includes('missing-critical-verification'),
  );
});

test('V10 packaged help verification detects bundle, static, source, metadata and extra-file tampering', (t) => {
  const base = makeTemp(t, 'shall-help-tamper-');
  const clean = join(base, 'clean');
  const metadata = buildHelpPayload({ outputDir: clean, repoRoot: REPO });
  assert.equal(verifyHelpPayloadDirectory(clean, { expected: metadata }).ok, true);

  const tamper = (name, mutate, expected = metadata) => {
    const dir = cloneDir(clean, join(base, name));
    mutate(dir);
    return verifyHelpPayloadDirectory(dir, { expected });
  };

  const bundleTamper = tamper('bundle-tamper', (dir) => {
    const file = join(dir, ...HELP_BUNDLE_RELATIVE_PATH.split('/'));
    const bundle = readJson(file);
    bundle.articles.byLocale.en[0].title += ' tampered';
    writeJson(file, bundle);
  });
  assert.equal(bundleTamper.ok, false);
  assert.ok(bundleTamper.problems.some((problem) => problem.includes('help file sha256 mismatch') || problem.includes('export-digest-mismatch') || problem.includes('manifest-hash-mismatch')), bundleTamper.problems.join('\n'));

  const staticTamper = tamper('static-tamper', (dir) => {
    const file = join(dir, 'help', 'static', 'en', 'index.html');
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n<!-- tamper -->\n`);
  });
  assert.equal(staticTamper.ok, false);
  assert.ok(staticTamper.problems.some((problem) => problem.includes('sha256 mismatch') || problem.includes('static export failed validation')), staticTamper.problems.join('\n'));

  const sourceTamper = tamper('source-tamper', (dir) => {
    const file = join(dir, ...HELP_SOURCE_RELATIVE_PATH.split('/'));
    const source = readJson(file);
    source.version = '9.9.9';
    writeJson(file, source);
  });
  assert.equal(sourceTamper.ok, false);
  assert.ok(sourceTamper.problems.some((problem) => problem.includes('sha256 mismatch') || problem.includes('sourceHash') || problem.includes('source-version-mismatch')), sourceTamper.problems.join('\n'));

  const metadataClaim = tamper('metadata-claim', (dir) => {
    const file = join(dir, ...HELP_PACKAGE_METADATA_RELATIVE_PATH.split('/'));
    const data = readJson(file);
    data.review.reviewed = true;
    writeJson(file, data);
  });
  assert.equal(metadataClaim.ok, false);
  assert.ok(metadataClaim.problems.some((problem) => problem.includes('review metadata does not match')), metadataClaim.problems.join('\n'));

  const expectedClaim = tamper('expected-claim', () => {}, { ...metadata, review: { ...metadata.review, pendingReview: 0 } });
  assert.equal(expectedClaim.ok, false);
  assert.ok(expectedClaim.problems.some((problem) => problem.includes('does not match the package manifest help section')), expectedClaim.problems.join('\n'));

  const missingBundle = tamper('missing-bundle', (dir) => {
    rmSync(join(dir, ...HELP_BUNDLE_RELATIVE_PATH.split('/')));
  });
  assert.equal(missingBundle.ok, false);
  assert.ok(missingBundle.problems.some((problem) => problem.includes('missing')), missingBundle.problems.join('\n'));

  const extraFile = tamper('extra-file', (dir) => {
    writeFileSync(join(dir, 'help', 'extra.html'), '<!doctype html><title>extra</title>');
  });
  assert.equal(extraFile.ok, false);
  assert.ok(extraFile.problems.some((problem) => problem.includes('unlisted help file')), extraFile.problems.join('\n'));

  const map = readTree(clean);
  assert.equal(verifyHelpPayloadFiles(map, { expected: metadata }).ok, true);
  const tamperedMap = new Map(map);
  tamperedMap.set('help/static/en/index.html', Buffer.from(`${map.get('help/static/en/index.html').toString('utf8')}\n<!-- map tamper -->\n`));
  const mapCheck = verifyHelpPayloadFiles(tamperedMap, { expected: metadata });
  assert.equal(mapCheck.ok, false);
  assert.ok(mapCheck.problems.length > 0);
});

// ---------------------------------------------------------------------------
// Packaging integration (Windows staging + macOS/static wiring)
// ---------------------------------------------------------------------------

test('V10 Windows staging adds the validated help payload and manifest hashes verify it', (t) => {
  const base = makeTemp(t, 'shall-help-windows-stage-');
  const runtimeVersion = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version;
  const plan = windowsChannelPlan('stable');
  assert.equal(plan.version, runtimeVersion);
  const pe = syntheticPeX64();
  const license = Buffer.from('synthetic test license fixture\n');
  const peInfo = inspectPeX64(pe);
  const node = {
    nodeExe: pe,
    license,
    info: {
      version: DEFAULT_NODE_VERSION,
      target: 'win-x64',
      sourceUrl: 'test://fixture-not-downloaded',
      zipSha256: '0'.repeat(64),
      exeSha256: sha256(pe),
      exeBytes: pe.length,
      licenseSha256: sha256(license),
      licenseBytes: license.length,
      pe: peInfo,
    },
  };

  const staged = stageWindowsPackage({ plan, stagingRoot: join(base, 'stage'), node, repoRoot: REPO });
  assert.equal(staged.help.schema, HELP_PACKAGE_SCHEMA);
  assert.equal(staged.help.review.reviewed, false);
  assert.equal(staged.help.review.pendingReview, 18);
  assert.equal(staged.help.static.pages.length, 2);
  for (const helpPath of [
    'help/help-package.json', 'help/help-bundle.json', 'help/static/manifest.json',
    'help/static/en/index.html', 'help/static/ar/index.html', 'docs/help/shall-help.v1.json',
  ]) {
    assert.equal(existsSync(join(staged.runtimeRoot, ...helpPath.split('/'))), true, `missing staged Windows help path: ${helpPath}`);
  }
  assert.equal(
    readFileSync(join(staged.runtimeRoot, 'docs', 'help', 'shall-help.v1.json')).equals(readFileSync(SOURCE_PATH)),
    true,
    'the Windows runtime payload must carry the exact packaged source at the module-relative path',
  );

  // The real dependency install is out of scope for this lightweight staging
  // test. Write only the layout files verifyPackageContents requires so the
  // manifest/help verification path can run without network/npm.
  const modulesRoot = join(staged.runtimeRoot, 'node_modules');
  for (const modulePath of [
    'hono/package.json', '@hono/node-server/package.json', '@shall/shall-store/package.json',
    '@shall/local-runtime/package.json', '@shall/shall-store/src/index.js',
  ]) {
    const target = join(modulesRoot, ...modulePath.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, '{"name":"test-layout-stub"}\n');
  }

  const manifest = writePackageManifest(staged.root, {
    plan, node: node.info, icon: staged.icon, templateHashes: staged.templateHashes, repoRoot: REPO,
  });
  assert.equal(manifest.version, runtimeVersion);
  assert.equal(JSON.parse(readFileSync(join(staged.runtimeRoot, 'package.json'), 'utf8')).version, runtimeVersion);
  assert.equal(JSON.parse(readFileSync(join(staged.root, 'windows-channel.json'), 'utf8')).version, runtimeVersion);
  assert.deepEqual(
    manifest.help,
    JSON.parse(readFileSync(join(staged.runtimeRoot, 'help', 'help-package.json'), 'utf8')),
    'manifest.help must be the exact on-disk help metadata (help content versions are not the app version)',
  );
  assert.equal(manifest.help.schema, HELP_PACKAGE_SCHEMA);
  assert.equal(manifest.help.bundle.exportDigest, staged.help.bundle.exportDigest);
  assert.equal(manifest.help.review.reviewed, false);
  assert.equal(manifest.help.review.pendingReview, 18);
  assert.equal(manifest.help.static.pages.length, 2);
  assert.equal(manifest.help.assets.count, 0);
  assert.ok(manifest.files.some((entry) => entry.path === 'app/help/help-bundle.json'));
  assert.ok(manifest.files.some((entry) => entry.path === 'app/help/static/en/index.html'));
  assert.ok(manifest.files.some((entry) => entry.path === 'app/docs/help/shall-help.v1.json'));
  assert.equal(manifest.sources.helpBuilderSha256, sha256(readFileSync(BUILDER)));
  assert.ok(manifest.limits.some((limit) => limit.includes('reviewed=false')));

  const verification = verifyWindowsStagingDirectory(staged.root);
  assert.deepEqual(verification.problems, []);
  assert.equal(verification.ok, true);

  const bundleFile = join(staged.root, 'app', 'help', 'help-bundle.json');
  const original = readFileSync(bundleFile);
  const bundle = JSON.parse(original.toString('utf8'));
  bundle.articles.byLocale.en[0].title += ' tampered';
  writeJson(bundleFile, bundle);
  const tampered = verifyWindowsStagingDirectory(staged.root);
  assert.equal(tampered.ok, false);
  assert.ok(tampered.problems.some((problem) => problem.startsWith('help:')), tampered.problems.slice(0, 10).join('\n'));
  writeFileSync(bundleFile, original);
  assert.equal(verifyWindowsStagingDirectory(staged.root).ok, true);
});

test('V10 macOS packaging helpers wire the help payload into assembly, manifest and verification', () => {
  const helper = readFileSync(MAC_HELPERS, 'utf8');
  const script = readFileSync(MAC_SCRIPT, 'utf8');
  const windows = readFileSync(WINDOWS_BUILDER, 'utf8');

  // macOS: build into the bundled runtime, verify in finalize + verify mode, manifest help block.
  assert.match(helper, /import \{ buildHelpPayloadInto, verifyHelpPayloadDirectory \} from '\.\/build-help-bundle\.mjs'/);
  assert.match(helper, /buildHelpPayloadInto\(runtimeRoot, \{ repoRoot: REPO_ROOT \}\)/);
  assert.match(helper, /verifyHelpPayloadDirectory\(runtimeRoot\)/);
  assert.match(helper, /verifyHelpPayloadDirectory\(join\(appDir, 'Contents\/Resources\/runtime'\)/);
  assert.match(helper, /help: helpMetadata,/);
  assert.match(helper, /Contents\/Resources\/runtime\/help\/help-bundle\.json/);
  assert.match(helper, /Contents\/Resources\/runtime\/docs\/help\/shall-help\.v1\.json/);
  assert.match(helper, /helpBuilderSha256/);
  assert.match(script, /Help bundle: v\$\{m\.help\.bundle\.version\}/);
  assert.match(script, /scripts\/build-help-bundle\.mjs/);

  // Windows: build into app/, verify help payload with manifest.help in the ZIP/staging verifier.
  assert.match(windows, /buildHelpPayloadInto\(runtimeRoot, \{ repoRoot \}\)/);
  assert.match(windows, /verifyHelpPayloadDirectory\(join\(root, 'app'\)\)/);
  assert.match(windows, /verifyHelpPayloadFiles\(files, \{/);
  assert.match(windows, /help: helpMetadata,/);
  assert.match(windows, /'app\/help\/help-bundle\.json'/);
  assert.match(windows, /'app\/docs\/help\/shall-help\.v1\.json'/);

  // The packaged source copy sits at the path helpRuntime already resolves
  // relative to apps/local-runtime/src: ../../../docs/help/shall-help.v1.json.
  assert.equal(relPath(relative(join(REPO, 'apps/local-runtime/src'), join(REPO, 'docs/help/shall-help.v1.json'))), '../../../docs/help/shall-help.v1.json');
});
