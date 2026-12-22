// V10 H01/H08 — fixture tests for the pure deterministic offline help bundle
// builder and validator.
//
// The versioned help JSON is read here by the test only. helpBundle.js never
// reads a file, never calls the network, never reads a clock and never triggers
// an action described by help content.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  HELP_BUNDLE_SCHEMA,
  HELP_BUNDLE_VERSION,
  HELP_BUNDLE_MANIFEST_SCHEMA,
  HELP_BUNDLE_SEARCH_SCHEMA,
  HELP_BUNDLE_HASH_SECTIONS,
  HELP_BUNDLE_SECRET_PATTERNS,
  HelpBundleError,
  canonicalJson,
  sha256Hex,
  helpSourceHash,
  buildHelpBundle,
  validateHelpBundle,
  computeHelpBundleExportDigest,
  getHelpBundleArticle,
  resolveHelpBundleLink,
} from '../src/helpBundle.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SOURCE_PATH = path.join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const MODULE_PATH = path.join(REPO_ROOT, 'packages/shall-product/src/helpBundle.js');
const SOURCE = JSON.parse(readFileSync(SOURCE_PATH, 'utf8'));
const MODULE_TEXT = readFileSync(MODULE_PATH, 'utf8');

const ASSET = {
  id: 'queue-diagram',
  path: 'assets/queue-diagram.svg',
  articleId: 'queue-actions',
  anchor: 'edit',
  mediaType: 'image/svg+xml',
  alt: { en: 'Queue edit controls', ar: 'أدوات تعديل الطابور' },
  content: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="8" height="8"/></svg>',
};

let cachedBase = null;
function baseBundle() {
  if (!cachedBase) cachedBase = buildHelpBundle(SOURCE);
  return cachedBase;
}

function sourceWithAssetRef() {
  const source = structuredClone(SOURCE);
  source.articles.find((article) => article.id === 'queue-actions').assets = ['queue-diagram'];
  return source;
}

function reviewedSource() {
  const source = structuredClone(SOURCE);
  source.reviewed = true;
  source.sourceStatus = 'independent-reviewed';
  source.benchmark = {
    ...source.benchmark,
    reviewed: true,
    reviewedBy: 'independent-reviewer',
    reviewedAt: '2026-12-23T00:00:00Z',
  };
  source.reviewQueue = { ...source.reviewQueue, reviewed: true };
  for (const article of source.articles) {
    if (article.criticalSafety === true) {
      article.verifiedAt = '2026-12-20T00:00:00Z';
      article.verifiedBaseline = source.policy.behaviorBaseline;
      article.sourceStatus = 'independent-reviewed';
    }
  }
  return source;
}

function reseal(bundle) {
  for (const section of HELP_BUNDLE_HASH_SECTIONS) {
    bundle.manifest.hashes[section] = sha256Hex(canonicalJson(bundle[section]));
  }
  bundle.manifest.exportDigest = computeHelpBundleExportDigest(bundle);
  return bundle;
}

function failureCodes(result) {
  return new Set(result.failures.map((failure) => failure.code));
}

test('baseline bundle exposes the versioned, localized offline documentation shape', () => {
  const bundle = baseBundle();
  assert.equal(bundle.schema, HELP_BUNDLE_SCHEMA);
  assert.equal(bundle.version, HELP_BUNDLE_VERSION);
  assert.equal(bundle.generatedFrom.schema, 'shall.help.source.v1');
  assert.equal(bundle.generatedFrom.version, SOURCE.version);
  assert.equal(bundle.generatedFrom.sourceHash, helpSourceHash(SOURCE));
  assert.match(bundle.generatedFrom.sourceHash, /^[0-9a-f]{64}$/);
  assert.equal(bundle.generatedAt, null);
  assert.equal(bundle.manifest.schema, HELP_BUNDLE_MANIFEST_SCHEMA);
  assert.equal(bundle.manifest.algorithm, 'sha256');
  assert.equal(bundle.manifest.sourceHash, bundle.generatedFrom.sourceHash);

  assert.deepEqual(bundle.locale.locales, ['ar', 'en']);
  assert.deepEqual(bundle.locale.requiredLocales, ['ar', 'en']);
  assert.equal(bundle.locale.defaultLocale, 'en');
  assert.equal(bundle.locale.fallbackLocale, 'en');
  assert.equal(bundle.locale.localeNames.ar, SOURCE.localeNames.ar);

  const en = bundle.articles.byLocale.en;
  const ar = bundle.articles.byLocale.ar;
  assert.equal(en.length, SOURCE.articles.length);
  assert.equal(ar.length, SOURCE.articles.length);
  assert.deepEqual(en.map((entry) => entry.id), [...en.map((entry) => entry.id)].sort());
  assert.deepEqual(en.map((entry) => entry.id), ar.map((entry) => entry.id));
  for (const locale of ['en', 'ar']) {
    for (const entry of bundle.articles.byLocale[locale]) {
      assert.equal(entry.locale, locale);
      assert.ok(entry.title.length > 0);
      assert.ok(entry.sections.length > 0);
      assert.deepEqual(entry.anchors, entry.sections.map((section) => section.id));
      assert.equal(entry.deepLinks.self, entry.slug);
      for (const anchor of entry.anchors) {
        assert.equal(entry.deepLinks.sections[anchor], `${entry.slug}#${anchor}`);
      }
    }
  }

  assert.equal(bundle.navigation.byLocale.en.length, Object.keys(SOURCE.categories).length);
  for (const locale of ['en', 'ar']) {
    const navIds = bundle.navigation.byLocale[locale].flatMap((group) => group.articles.map((item) => item.id));
    assert.equal(navIds.length, SOURCE.articles.length);
    assert.deepEqual([...navIds].sort(), en.map((entry) => entry.id));
  }

  assert.equal(bundle.searchIndex.schema, HELP_BUNDLE_SEARCH_SCHEMA);
  assert.equal(bundle.searchIndex.documents.length, SOURCE.articles.length * 2);
  assert.equal(bundle.searchIndex.docCounts.en, SOURCE.articles.length);
  assert.equal(bundle.searchIndex.docCounts.ar, SOURCE.articles.length);
  for (const doc of bundle.searchIndex.documents) {
    assert.ok(doc.terms && Object.keys(doc.terms).length > 0);
    assert.ok(doc.fields.body && doc.fields.body.length > 0);
    assert.equal(doc.locale === 'en' ? 'en' : 'ar', doc.locale);
  }

  assert.equal(bundle.errorCodes.length, SOURCE.errorCodes.length);
  assert.equal(bundle.flags.length, SOURCE.flags.length);
  for (const code of bundle.errorCodes) {
    assert.ok(resolveHelpBundleLink(bundle, code.deepLink), `error code link resolves: ${code.code}`);
  }
  for (const flag of bundle.flags) {
    if (flag.deepLink) assert.ok(resolveHelpBundleLink(bundle, flag.deepLink));
  }

  assert.deepEqual(bundle.assets, { manifest: [], content: {} });
  assert.equal(bundle.coverage.ok, false);
  assert.equal(bundle.coverage.summary.byCode['missing-critical-verification'], 18);

  assert.equal(bundle.review.reviewed, false);
  assert.equal(bundle.review.selfCertified, false);
  assert.equal(bundle.review.qualifies, false);
  assert.equal(bundle.review.status, 'unreviewed');
  assert.equal(bundle.review.critical.total, 18);
  assert.equal(bundle.review.critical.unreviewed.length, 18);
  assert.equal(bundle.review.critical.verified, 0);
  assert.ok(bundle.review.blockers.some((blocker) => blocker.code === 'source-unreviewed'));
  assert.ok(bundle.review.blockers.some((blocker) => blocker.code === 'critical-unreviewed'));
  assert.ok(bundle.review.blockers.some((blocker) => blocker.code === 'benchmark-unreviewed'));
});

test('round trip build->validate is structurally valid but honestly not release ready', () => {
  const bundle = baseBundle();
  const result = validateHelpBundle(bundle);
  assert.equal(result.ok, true);
  assert.equal(result.valid, true);
  assert.deepEqual(result.failures, []);
  assert.equal(result.coverageOk, false);
  assert.equal(result.reviewReady, false);
  assert.equal(result.releaseReady, false);
  assert.equal(result.summary.criticalUnreviewed, 18);
  assert.ok(result.warnings.some((warning) => warning.code === 'source-unreviewed'));
  assert.equal(result.warnings.filter((warning) => warning.code === 'critical-unreviewed').length, 18);
  assert.ok(result.warnings.some((warning) => warning.code === 'benchmark-unreviewed'));

  for (const section of HELP_BUNDLE_HASH_SECTIONS) {
    assert.equal(
      bundle.manifest.hashes[section],
      sha256Hex(canonicalJson(bundle[section])),
      `manifest hash matches content: ${section}`,
    );
  }
  assert.equal(bundle.manifest.exportDigest, computeHelpBundleExportDigest(bundle));
  assert.equal(validateHelpBundle(bundle, { expectedExportDigest: bundle.manifest.exportDigest }).ok, true);

  const strictReview = validateHelpBundle(bundle, { requireReviewed: true });
  assert.equal(strictReview.ok, false);
  assert.equal(failureCodes(strictReview).has('critical-unreviewed'), true);
  assert.equal(failureCodes(strictReview).has('source-unreviewed'), true);
  assert.equal(failureCodes(strictReview).has('benchmark-unreviewed'), true);

  const strictCoverage = validateHelpBundle(bundle, { requireCoverage: true });
  assert.equal(strictCoverage.ok, false);
  assert.equal(failureCodes(strictCoverage).has('missing-critical-verification'), true);
});

test('canonicalJson is key-order independent, compact and rejects non-JSON values', () => {
  assert.equal(canonicalJson({ b: 1, a: [3, { z: true, y: null }] }), '{"a":[3,{"y":null,"z":true}],"b":1}');
  assert.equal(canonicalJson({ a: 1, b: 2 }), canonicalJson({ b: 2, a: 1 }));
  assert.equal(canonicalJson({ a: undefined, b: 1 }), '{"b":1}');
  assert.equal(canonicalJson([undefined, 2]), '[null,2]');
  assert.equal(canonicalJson(-0), '0');
  assert.equal(canonicalJson(JSON.parse(canonicalJson({ b: [1, 2], a: 'x' }))).includes(' '), false);
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.throws(() => canonicalJson({ x: Number.NaN }), HelpBundleError);
  assert.throws(() => canonicalJson({ x: Number.POSITIVE_INFINITY }), HelpBundleError);
  assert.throws(() => canonicalJson(new Date('2026-12-23T00:00:00Z')), HelpBundleError);
});

test('article, locale and index ordering does not change the export digest', () => {
  const original = baseBundle();
  const reordered = structuredClone(SOURCE);
  reordered.articles.reverse();
  reordered.locales.reverse();
  reordered.requiredLocales.reverse();
  reordered.errorCodes.reverse();
  reordered.flags.reverse();
  reordered.categories = Object.fromEntries(Object.entries(reordered.categories).reverse());

  const rebuilt = buildHelpBundle(reordered);
  assert.equal(rebuilt.manifest.exportDigest, original.manifest.exportDigest);
  assert.equal(helpSourceHash(reordered), helpSourceHash(SOURCE));
  assert.equal(validateHelpBundle(rebuilt, { source: reordered }).ok, true);
  assert.deepEqual(rebuilt, original);
  assert.equal(JSON.stringify(rebuilt), JSON.stringify(original));
});

test('locale metadata changes produce a new digest but keep article content and deep links stable', () => {
  const original = baseBundle();
  const source = structuredClone(SOURCE);
  source.localeNames.en = 'English (US)';
  source.uiText.helpCenter.en = 'Help Library';
  const rebuilt = buildHelpBundle(source);
  assert.notEqual(rebuilt.manifest.exportDigest, original.manifest.exportDigest);
  assert.equal(rebuilt.manifest.hashes.articles, original.manifest.hashes.articles);
  assert.notEqual(rebuilt.manifest.hashes.locale, original.manifest.hashes.locale);
  assert.equal(rebuilt.locale.localeNames.en, 'English (US)');
  const beforeLinks = original.articles.byLocale.en.find((entry) => entry.id === 'queue-actions').deepLinks;
  const afterLinks = rebuilt.articles.byLocale.en.find((entry) => entry.id === 'queue-actions').deepLinks;
  assert.deepEqual(afterLinks, beforeLinks);
  assert.equal(resolveHelpBundleLink(rebuilt, 'queue-actions#edit').articleId, 'queue-actions');
  assert.equal(validateHelpBundle(rebuilt, { source }).ok, true);
});

test('deterministic rebuild is byte-identical and generatedAt is caller-pinned only', () => {
  const first = buildHelpBundle(SOURCE);
  const second = buildHelpBundle(SOURCE);
  assert.equal(first.manifest.exportDigest, second.manifest.exportDigest);
  assert.deepEqual(first, second);

  const pinned = buildHelpBundle(SOURCE, { generatedAt: '2026-12-23T00:00:00Z' });
  assert.equal(pinned.generatedAt, '2026-12-23T00:00:00Z');
  assert.notEqual(pinned.manifest.exportDigest, first.manifest.exportDigest);
  assert.equal(buildHelpBundle(SOURCE, { generatedAt: '2026-12-23T00:00:00Z' }).manifest.exportDigest, pinned.manifest.exportDigest);
  assert.equal(validateHelpBundle(pinned, { source: SOURCE }).ok, true);
});

test('tampering with an article breaks the manifest section hash and export digest', () => {
  const tampered = structuredClone(baseBundle());
  tampered.articles.byLocale.en[0].title += ' tampered';
  const result = validateHelpBundle(tampered);
  assert.equal(result.ok, false);
  const codes = failureCodes(result);
  assert.ok(codes.has('manifest-hash-mismatch'));
  assert.ok(codes.has('export-digest-mismatch'));
  const mismatch = result.failures.find((failure) => failure.code === 'manifest-hash-mismatch');
  assert.equal(mismatch.section, 'articles');

  // Recomputing only the export digest still leaves the section hash mismatch.
  const halfSealed = structuredClone(tampered);
  halfSealed.manifest.exportDigest = computeHelpBundleExportDigest(halfSealed);
  const half = validateHelpBundle(halfSealed);
  assert.equal(half.ok, false);
  assert.ok(failureCodes(half).has('manifest-hash-mismatch'));
  assert.equal(failureCodes(half).has('export-digest-mismatch'), false);
});

test('asset manifest round trip validates and asset content tampering fails', () => {
  const source = sourceWithAssetRef();
  const bundle = buildHelpBundle(source, { assets: [structuredClone(ASSET)] });
  assert.equal(bundle.assets.manifest.length, 1);
  assert.equal(bundle.assets.manifest[0].id, 'queue-diagram');
  assert.equal(bundle.assets.manifest[0].bytes, Buffer.byteLength(ASSET.content, 'utf8'));
  assert.equal(bundle.assets.manifest[0].sha256, sha256Hex(ASSET.content));
  assert.equal(bundle.assets.content['queue-diagram'], ASSET.content);
  const result = validateHelpBundle(bundle);
  assert.equal(result.ok, true);
  assert.deepEqual(result.failures, []);

  const tampered = structuredClone(bundle);
  tampered.assets.content['queue-diagram'] += '<!-- tampered -->';
  const broken = validateHelpBundle(tampered);
  assert.equal(broken.ok, false);
  const codes = failureCodes(broken);
  assert.ok(codes.has('asset-hash-mismatch'));
  assert.ok(codes.has('asset-size-mismatch'));
  assert.ok(codes.has('manifest-hash-mismatch'));
  assert.ok(codes.has('export-digest-mismatch'));

  const missing = structuredClone(bundle);
  delete missing.assets.content['queue-diagram'];
  const missingResult = validateHelpBundle(missing);
  assert.equal(missingResult.ok, false);
  assert.ok(failureCodes(missingResult).has('missing-asset'));
});

test('a missing referenced asset, missing manifest content, unsafe asset path and missing alt fail', () => {
  const missingRef = sourceWithAssetRef();
  const missingRefBundle = buildHelpBundle(missingRef); // no assets supplied
  const missingRefResult = validateHelpBundle(missingRefBundle);
  assert.equal(missingRefResult.ok, false);
  assert.ok(missingRefResult.failures.some((failure) => failure.code === 'missing-asset' && failure.articleId === 'queue-actions'));

  const unsafe = structuredClone(ASSET);
  unsafe.path = '../private-diagram.svg';
  const unsafeResult = validateHelpBundle(buildHelpBundle(sourceWithAssetRef(), { assets: [unsafe] }));
  assert.equal(unsafeResult.ok, false);
  assert.ok(failureCodes(unsafeResult).has('unsafe-asset-path'));

  const absolute = structuredClone(ASSET);
  absolute.path = '/Users/alice/diagram.svg';
  const absoluteResult = validateHelpBundle(buildHelpBundle(sourceWithAssetRef(), { assets: [absolute] }));
  assert.equal(absoluteResult.ok, false);
  assert.ok(failureCodes(absoluteResult).has('unsafe-asset-path'));

  const noAlt = structuredClone(ASSET);
  noAlt.alt = { en: 'only one locale' };
  const altResult = validateHelpBundle(buildHelpBundle(sourceWithAssetRef(), { assets: [noAlt] }));
  assert.equal(altResult.ok, false);
  assert.ok(altResult.failures.some((failure) => failure.code === 'missing-asset-alt' && failure.locale === 'ar'));
});

test('a missing required locale or localized article fails', () => {
  const missingLocale = structuredClone(baseBundle());
  delete missingLocale.articles.byLocale.ar;
  const localeResult = validateHelpBundle(missingLocale);
  assert.equal(localeResult.ok, false);
  assert.ok(localeResult.failures.some((failure) => failure.code === 'missing-locale-content' && failure.locale === 'ar'));
  assert.ok(localeResult.failures.some((failure) => failure.code === 'missing-article-locale' && failure.locale === 'ar'));

  const declared = structuredClone(baseBundle());
  declared.locale.locales = ['en'];
  const declaredResult = validateHelpBundle(declared);
  assert.equal(declaredResult.ok, false);
  assert.ok(declaredResult.failures.some((failure) => failure.code === 'missing-locale' && failure.locale === 'ar'));

  const missingArticle = structuredClone(baseBundle());
  for (const locale of ['en', 'ar']) {
    missingArticle.articles.byLocale[locale] = missingArticle.articles.byLocale[locale]
      .filter((entry) => entry.id !== 'queue-actions');
  }
  const articleResult = validateHelpBundle(missingArticle);
  assert.equal(articleResult.ok, false);
  assert.ok(articleResult.failures.some((failure) => failure.code === 'missing-article'
    && failure.articleId === 'queue-actions'));
});

test('a missing anchor or broken deep link fails', () => {
  const missingAnchor = structuredClone(baseBundle());
  const entry = missingAnchor.articles.byLocale.en.find((row) => row.id === 'queue-actions');
  const removed = entry.sections.shift();
  const result = validateHelpBundle(missingAnchor);
  assert.equal(result.ok, false);
  assert.ok(result.failures.some((failure) => failure.code === 'missing-anchor'
    && failure.articleId === 'queue-actions' && failure.anchor === removed.id));

  const shortDoc = structuredClone(baseBundle());
  shortDoc.searchIndex.documents
    .find((doc) => doc.articleId === 'queue-actions' && doc.locale === 'en').anchors.shift();
  const docResult = validateHelpBundle(shortDoc);
  assert.equal(docResult.ok, false);
  assert.ok(docResult.failures.some((failure) => failure.code === 'anchor-mismatch' && failure.articleId === 'queue-actions'));

  const brokenLink = structuredClone(baseBundle());
  const linked = brokenLink.articles.byLocale.en.find((row) => row.id === 'queue-actions');
  delete linked.deepLinks.sections.edit;
  const linkResult = validateHelpBundle(brokenLink);
  assert.equal(linkResult.ok, false);
  assert.ok(linkResult.failures.some((failure) => failure.code === 'broken-deep-link'
    && failure.articleId === 'queue-actions' && failure.anchor === 'edit'));

  const brokenCode = structuredClone(baseBundle());
  brokenCode.errorCodes.find((row) => row.articleId === 'queue-actions').deepLink = 'wrong-article#edit';
  const codeResult = validateHelpBundle(brokenCode);
  assert.equal(codeResult.ok, false);
  assert.ok(codeResult.failures.some((failure) => failure.code === 'broken-deep-link' && failure.errorCode));
});

test('private absolute paths are rejected while normal help API paths are allowed', () => {
  assert.equal(validateHelpBundle(baseBundle()).ok, true, 'baseline API paths such as /api/v1/prompts are not private paths');

  const posix = structuredClone(SOURCE);
  posix.articles[0].locales.en.title += ' at /Users/alice/Documents/private-notes.md';
  const posixResult = validateHelpBundle(buildHelpBundle(posix));
  assert.equal(posixResult.ok, false);
  assert.ok(posixResult.failures.some((failure) => failure.code === 'unsafe-private-path' && failure.pattern === 'posix-user-home'));

  const windows = structuredClone(SOURCE);
  windows.articles[0].locales.en.body[0].text += ' see C:\\Users\\alice\\Documents\\notes.txt';
  const windowsResult = validateHelpBundle(buildHelpBundle(windows));
  assert.equal(windowsResult.ok, false);
  assert.ok(windowsResult.failures.some((failure) => failure.code === 'unsafe-private-path' && failure.pattern === 'windows-user-home'));

  const fileUri = structuredClone(SOURCE);
  fileUri.articles[0].locales.en.body[0].text += ' file:///private/var/secret.txt';
  const fileResult = validateHelpBundle(buildHelpBundle(fileUri));
  assert.equal(fileResult.ok, false);
  assert.ok(fileResult.failures.some((failure) => failure.code === 'unsafe-private-path' && failure.pattern === 'file-uri'));
});

test('secret patterns are rejected and the validator never echoes the matched value', () => {
  const aws = 'AKIAIOSFODNN7EXAMPLE';
  const pem = `-----BEGIN ${'RSA'} PRIVATE KEY-----`;
  const source = structuredClone(SOURCE);
  source.articles[0].locales.en.body[0].text += ` Example credential ${aws}`;
  source.articles[0].locales.en.body[1].text += ` ${pem} synthetic`;
  const result = validateHelpBundle(buildHelpBundle(source));
  assert.equal(result.ok, false);
  const secretFailures = result.failures.filter((failure) => failure.code === 'secret-pattern');
  assert.ok(secretFailures.some((failure) => failure.pattern === 'aws-access-key'));
  assert.ok(secretFailures.some((failure) => failure.pattern === 'private-key-block'));
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(aws), false);
  assert.equal(serialized.includes(pem), false);
  assert.ok(HELP_BUNDLE_SECRET_PATTERNS.some((pattern) => pattern.id === 'aws-access-key'));

  const github = structuredClone(SOURCE);
  github.articles[0].locales.en.body[0].text += ' ghp_ABCDEFGHIJKLMNOPQRSTUVWX';
  const githubResult = validateHelpBundle(buildHelpBundle(github));
  assert.equal(githubResult.ok, false);
  assert.ok(githubResult.failures.some((failure) => failure.code === 'secret-pattern' && failure.pattern === 'github-token'));
});

test('source version mismatch and same-version source drift fail', () => {
  const bundle = baseBundle();
  assert.equal(validateHelpBundle(bundle, { source: SOURCE }).ok, true);

  const versionDrift = structuredClone(SOURCE);
  versionDrift.version = '9.9.9';
  const versionResult = validateHelpBundle(bundle, { source: versionDrift });
  assert.equal(versionResult.ok, false);
  assert.ok(failureCodes(versionResult).has('source-version-mismatch'));
  assert.ok(failureCodes(versionResult).has('source-hash-drift'));

  const contentDrift = structuredClone(SOURCE);
  contentDrift.articles[0].locales.en.body[0].text += ' changed without a version bump';
  const contentResult = validateHelpBundle(bundle, { source: contentDrift });
  assert.equal(contentResult.ok, false);
  assert.ok(failureCodes(contentResult).has('source-hash-drift'));
  assert.equal(failureCodes(contentResult).has('source-version-mismatch'), false);

  assert.ok(failureCodes(validateHelpBundle(bundle, { expectedSourceVersion: '9.9.9' })).has('source-version-mismatch'));
  assert.ok(failureCodes(validateHelpBundle(bundle, { expectedSourceHash: '0'.repeat(64) })).has('source-hash-drift'));
  assert.ok(failureCodes(validateHelpBundle(bundle, { expectedExportDigest: '0'.repeat(64) })).has('export-digest-unexpected'));
});

test('unreviewed critical instructions are clearly flagged, not silently accepted', () => {
  const bundle = baseBundle();
  const result = validateHelpBundle(bundle);
  assert.equal(result.ok, true);
  assert.equal(result.reviewReady, false);
  assert.equal(result.releaseReady, false);
  assert.equal(result.warnings.filter((warning) => warning.code === 'critical-unreviewed').length, 18);
  assert.equal(bundle.review.critical.unreviewed.length, 18);
  assert.equal(bundle.review.critical.verified, 0);
  assert.equal(bundle.review.qualifies, false);
  const strict = validateHelpBundle(bundle, { requireReviewed: true });
  assert.equal(strict.ok, false);
  assert.equal(strict.failures.filter((failure) => failure.code === 'critical-unreviewed').length, 18);
});

test('a source with independent review evidence and fresh critical verification can qualify', () => {
  const source = reviewedSource();
  const bundle = buildHelpBundle(source);
  assert.equal(bundle.coverage.ok, true);
  assert.deepEqual(bundle.coverage.failures, []);
  assert.equal(bundle.review.reviewed, true);
  assert.equal(bundle.review.qualifies, true);
  assert.deepEqual(bundle.review.blockers, []);
  assert.equal(bundle.review.critical.verified, 18);
  assert.deepEqual(bundle.review.critical.unreviewed, []);
  const result = validateHelpBundle(bundle, { source });
  assert.equal(result.ok, true);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.coverageOk, true);
  assert.equal(result.reviewReady, true);
  assert.equal(result.releaseReady, true);
  assert.equal(validateHelpBundle(bundle, { requireReviewed: true, requireCoverage: true }).ok, true);
});

test('self-certified review claims are rejected even when the bundle is resealed', () => {
  assert.equal(validateHelpBundle(reseal(structuredClone(baseBundle()))).ok, true, 'reseal preserves validity');

  const forged = structuredClone(baseBundle());
  forged.review.reviewed = true;
  forged.review.qualifies = true;
  reseal(forged);
  const result = validateHelpBundle(forged);
  assert.equal(result.ok, false);
  const selfCertified = result.failures.filter((failure) => failure.code === 'self-certified-review');
  assert.ok(selfCertified.length > 0);
  assert.ok(selfCertified.some((failure) => failure.reason === 'unreviewed-critical-articles'));
  assert.equal(result.reviewReady, false);

  const flagged = structuredClone(baseBundle());
  flagged.review.selfCertified = true;
  reseal(flagged);
  const flaggedResult = validateHelpBundle(flagged);
  assert.equal(flaggedResult.ok, false);
  assert.ok(failureCodes(flaggedResult).has('self-certified-review'));

  const inconsistent = structuredClone(baseBundle());
  inconsistent.review.critical.total = 1;
  reseal(inconsistent);
  const inconsistentResult = validateHelpBundle(inconsistent);
  assert.equal(inconsistentResult.ok, false);
  assert.ok(failureCodes(inconsistentResult).has('review-status-inconsistent'));
});

test('deep links are locale-independent and locale fallback is explicit', () => {
  const bundle = baseBundle();
  const en = resolveHelpBundleLink(bundle, 'queue-actions#edit');
  assert.equal(en.articleId, 'queue-actions');
  assert.equal(en.anchor, 'edit');
  assert.equal(en.locale, 'en');
  assert.equal(en.deepLink, 'queue-actions#edit');
  assert.equal(en.translationFallback.used, false);

  const ar = resolveHelpBundleLink(bundle, 'queue-actions#edit', 'ar');
  assert.equal(ar.articleId, 'queue-actions');
  assert.equal(ar.locale, 'ar');
  assert.equal(ar.deepLink, 'queue-actions#edit');
  assert.notEqual(ar.title, en.title);
  assert.equal(ar.translationFallback.used, false);

  assert.equal(resolveHelpBundleLink(bundle, 'queue-actions#not-a-real-anchor'), null);
  assert.equal(resolveHelpBundleLink(bundle, 'not-a-real-article'), null);
  assert.equal(getHelpBundleArticle(bundle, 'not-a-real-article'), null);

  const unsupported = getHelpBundleArticle(bundle, 'queue-actions', 'fr');
  assert.equal(unsupported.locale, 'en');
  assert.equal(unsupported.translationFallback.used, true);
  assert.equal(unsupported.translationFallback.reason, 'unsupported-locale');

  const incomplete = structuredClone(bundle);
  incomplete.articles.byLocale.ar = incomplete.articles.byLocale.ar.filter((entry) => entry.id !== 'queue-actions');
  const fallback = getHelpBundleArticle(incomplete, 'queue-actions', 'ar');
  assert.equal(fallback.locale, 'en');
  assert.equal(fallback.translationFallback.used, true);
  assert.equal(fallback.translationFallback.reason, 'missing-translation');
  assert.equal(resolveHelpBundleLink(incomplete, 'queue-actions#edit', 'ar').articleId, 'queue-actions');
});

test('the builder is pure: no fs/network/clock/env and it never mutates the source', () => {
  assert.equal(/node:fs|node:os|node:path|node:net|node:http|node:https/.test(MODULE_TEXT), false);
  assert.equal(/\bfetch\s*\(/.test(MODULE_TEXT), false);
  assert.equal(/Date\.now|new Date\s*\(|Math\.random|process\.env|performance\.now/.test(MODULE_TEXT), false);
  const imports = [...MODULE_TEXT.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(imports, ['node:crypto', './helpCenter.js']);

  const before = JSON.stringify(SOURCE);
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  let clockRead = false;
  globalThis.fetch = () => {
    throw new Error('network is forbidden in the pure help bundle builder');
  };
  Date.now = () => {
    clockRead = true;
    throw new Error('clock is forbidden in the pure help bundle builder');
  };
  try {
    const built = buildHelpBundle(SOURCE);
    assert.equal(built.schema, HELP_BUNDLE_SCHEMA);
    assert.equal(validateHelpBundle(built).ok, true);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
  assert.equal(clockRead, false);
  assert.equal(JSON.stringify(SOURCE), before);
});
