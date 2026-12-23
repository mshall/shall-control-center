// SW-545 / H01-H08 / SW-525-F1 / R05 — INDEPENDENT, read-only validation of the
// w538 Context Quality Help KPI wording refresh (help source v1.4.0 -> v1.4.1).
//
// VALIDATION ONLY. This file is new and edits no help source, product source,
// existing test, pin or evidence file. The assertions are re-derived from the
// current help source, the shipped v3-client KPI markup, the real helpCenter /
// helpQuality helpers, the committed H08 inventory evidence and git objects:
//   - source identity: 455747 bytes / fbe11368…, semantic 607cd49e…, v1.4.1;
//   - v1.4.0 -> v1.4.1 changes exactly version, reviewNote, the EN+AR
//     current-requirements section body and the two Context Quality examples;
//   - 26 articles / 18 critical / 127+127 sections / 52 examples unchanged;
//   - EN+AR current-requirements text + both examples match the shipped KPI
//     label "Current requirements observed" / value "not observed", reported
//     count only in the sub-line, old wording absent, honest caveat preserved;
//   - reviewed:false, every verifiedAt/verifiedBaseline null, 18 critical /
//     0 independent review, benchmark unreviewed, coverage gate RED;
//   - H08: 935 / 898 / 37 / 96.04% RED / 102 ? triggers unchanged, and the
//     committed H08 inventory is byte-identical to the pre-fix commit parent;
//     at the w545 snapshot v3-client was byte-identical to that parent too,
//     before w548 changed only its Project Health CI/delivery validator
//     (re-pinned by SW-551; no help/hook change);
//   - search: all 11 w525 rows reproduce with the same totals/top/score/no
//     locale fallback in both the pre-fix and the fixed source;
//   - pre-fix sensitivity: the same wording checks fail on v1.4.0 (old
//     "stays at zero" / "current prompt requirements observed" wording found);
//   - optional temp help bundle rebuild + verify in os.tmpdir(), removed after.
//
// Default run:
//   node --test --test-reporter=spec \
//     apps/local-runtime/test/v10-help-context-kpi-wording-validation.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  benchmarkHelp,
  buildHelpIndex,
  checkHelpCoverage,
  searchHelp,
} from '../../../packages/shall-product/src/helpCenter.js';
import { auditHelpQuality } from '../../../packages/shall-product/src/helpQuality.js';
import { helpSourceHash } from '../../../packages/shall-product/src/helpBundle.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const HELP_PATH = join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const CLIENT_PATH = join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js');
const INVENTORY_PATH = join(REPO_ROOT, 'reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json');
const H08_VALIDATION_PATH = join(
  REPO_ROOT,
  'reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json',
);
const W525_VALIDATION_REL = 'reports/evidence/v7-help-new-ui-dedicated-content-validation-2026-12-23.json';
const KPI_VALIDATION_PATH = join(
  REPO_ROOT,
  'reports/evidence/v7-help-context-kpi-wording-validation-2026-12-23.json',
);
const HELP_BUILDER = join(REPO_ROOT, 'scripts/build-help-bundle.mjs');
const COVERAGE_CLI = join(REPO_ROOT, 'scripts/check-help-coverage.mjs');

const FIX_COMMIT = '8c7a0a47551bf31a948f2555a3784d2bae2ba319';
const FIX_PARENT = '5ff0e8eef2f505a790afccfcfed7eb75502b310d';
const NOW = '2026-12-23T00:00:00Z';

const HELP_SOURCE_BYTES = 455747;
const HELP_SOURCE_SHA = 'fbe11368d12ed703bb32badf544cd072ea2d0e05bb38dd8a4d9825ee3a4802ad';
const HELP_SOURCE_SEMANTIC_SHA = '607cd49e59177237473504f35f30ceb65519113d250415e1dc7683143bce7acf';
const PRE_FIX_SOURCE_BYTES = 454661;
const PRE_FIX_SOURCE_SHA = 'b86a0bc150c4ccf867581450fda73dd3e1b2f757980bbc946ace5a5b8a2c725a';
const PRE_FIX_SEMANTIC_SHA = 'e57a242492b507371214592133330e74a9d675867b61c8deaebf8a880ce2b370';
const CLIENT_SHA = '1d14cca5faadf84bbc0f9bae033d48420c8c1d966b2c50e2102c7f1babac1ed3';
const CLIENT_BYTES = 2526888;
// Historical snapshot at the w545 validation (and the SW-525 fix parent);
// w548 later changed only the Project Health CI/delivery validator.
const CLIENT_SHA_AT_W545 = '6430b63ca83896aef3abed25ee748ea4e41a99c734c286688406fd23d4e48536';
const CLIENT_BYTES_AT_W545 = 2522725;
const INVENTORY_SHA = '47fe2b220813368bde25669c4e68fc98c8f17da1e75baf77169b4f22903d7a78';

const KPI_LABEL = 'Current requirements observed';
const KPI_VALUE = 'not observed';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function gitShowBuffer(spec) {
  return execFileSync('git', ['show', spec], {
    cwd: REPO_ROOT,
    maxBuffer: 64 * 1024 * 1024,
  });
}

function gitShowText(spec) {
  return gitShowBuffer(spec).toString('utf8');
}

const HELP_RAW = readFileSync(HELP_PATH, 'utf8');
const HELP = JSON.parse(HELP_RAW);
const HELP_INDEX = buildHelpIndex(HELP);
const PRE_FIX_RAW = gitShowBuffer(`${FIX_COMMIT}^:docs/help/shall-help.v1.json`);
const PRE_FIX = JSON.parse(PRE_FIX_RAW.toString('utf8'));
const PRE_FIX_INDEX = buildHelpIndex(PRE_FIX);
const CLIENT = readFileSync(CLIENT_PATH, 'utf8');
const INVENTORY = JSON.parse(readFileSync(INVENTORY_PATH, 'utf8'));
const H08_VALIDATION = JSON.parse(readFileSync(H08_VALIDATION_PATH, 'utf8'));
const KPI_VALIDATION = JSON.parse(readFileSync(KPI_VALIDATION_PATH, 'utf8'));
const W525_VALIDATION_PRE_FIX = JSON.parse(gitShowText(`${FIX_COMMIT}^:${W525_VALIDATION_REL}`));

function contextQualityArticle(source) {
  const article = source.articles.find((entry) => entry.id === 'context-quality');
  assert.ok(article, 'context-quality article exists');
  return article;
}

function sectionById(article, locale, sectionId) {
  const section = article.locales[locale].body.find((entry) => entry.id === sectionId);
  assert.ok(section, `context-quality ${locale} section ${sectionId} exists`);
  return section;
}

function exampleByLocale(article, locale) {
  const example = article.examples.find((entry) => entry.locale === locale);
  assert.ok(example, `context-quality ${locale} example exists`);
  return example;
}

function articleAllText(article, locale) {
  const content = article.locales[locale];
  return [content.title, ...content.headings, ...content.body.map((section) => section.text)].join('\n');
}

function corpusCounts(source) {
  const index = buildHelpIndex(source);
  return {
    articles: source.articles.length,
    criticalSafety: source.articles.filter((article) => article.criticalSafety === true).length,
    sectionsEn: source.articles.reduce((total, article) => total + article.locales.en.body.length, 0),
    sectionsAr: source.articles.reduce((total, article) => total + article.locales.ar.body.length, 0),
    examples: source.articles.reduce(
      (total, article) => total + (Array.isArray(article.examples) ? article.examples.length : 0),
      0,
    ),
    searchDocuments: index.docs.length,
    localizedArticles: source.articles.reduce(
      (total, article) => total + Object.keys(article.locales).length,
      0,
    ),
    errorCodes: source.errorCodes.length,
    flags: source.flags.length,
    screens: source.inventory.screens.length,
    actions: source.inventory.actions.length,
    interactiveEntries: source.interactiveEntries.length,
  };
}

// All leaf paths present in exactly one of the two JSON trees, or whose
// primitive value differs. Used to prove the v1.4.1 edit touched nothing else.
function changedJsonPaths(before, after, prefix = '') {
  if (before === after) return [];
  if (
    before === null || after === null
    || typeof before !== 'object' || typeof after !== 'object'
  ) {
    return [prefix];
  }
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const paths = [];
  for (const key of keys) {
    paths.push(...changedJsonPaths(before[key], after[key], `${prefix}/${key}`));
  }
  return paths.sort();
}

// The independent wording verdict: a small set of exact, checkable claims about
// the EN+AR current-requirements section and both synthetic examples. It is
// evaluated against both source versions (v1.4.0 and v1.4.1) to prove the
// checks are sensitive to the pre-fix wording.
function wordingVerdict(source) {
  const article = contextQualityArticle(source);
  const enSection = sectionById(article, 'en', 'current-requirements').text;
  const arSection = sectionById(article, 'ar', 'current-requirements').text;
  const enExample = exampleByLocale(article, 'en').text;
  const arExample = exampleByLocale(article, 'ar').text;
  const enAll = [articleAllText(article, 'en'), ...article.examples.map((entry) => entry.text)].join('\n');
  const arAll = [articleAllText(article, 'ar'), ...article.examples.map((entry) => entry.text)].join('\n');

  return {
    enSectionLabelAndValue:
      enSection.includes(KPI_LABEL) && enSection.includes(`value is ${KPI_VALUE}`),
    arSectionLabelAndValue:
      arSection.includes(KPI_LABEL) && arSection.includes(KPI_VALUE),
    enReportedCountOnlySubline:
      enSection.includes('reported 0') && enSection.includes('only in the sub-line'),
    arReportedCountOnlySubline:
      arSection.includes('reported 0') && arSection.includes('السطر الفرعي'),
    enExampleAligned:
      enExample.includes(KPI_LABEL)
      && enExample.includes(`value ${KPI_VALUE}`)
      && enExample.includes('reported 0 appears only in the sub-line'),
    arExampleAligned:
      arExample.includes(KPI_LABEL)
      && arExample.includes(KPI_VALUE)
      && arExample.includes('reported 0')
      && arExample.includes('السطر الفرعي'),
    enOldWordingAbsent:
      !enAll.includes('current prompt requirements observed')
      && !enAll.includes('stays at zero')
      && !enAll.includes('shows 0 current prompt requirements observed'),
    arOldWordingAbsent:
      !arAll.includes('current prompt requirements observed')
      && !arAll.includes('بيفضل صفر')
      && !arAll.includes('بيورّي 0'),
    enHonestCaveat:
      enSection.includes('currentRequirements is not observed')
      && enExample.includes('currentRequirements is not observed')
      && enSection.includes('requirement-override contradictions are therefore not assessed'),
    arHonestCaveat:
      arSection.includes('currentRequirements') && arSection.includes('مش متشاف')
      && arExample.includes('currentRequirements') && arExample.includes('مش متشاف'),
  };
}

// ---------------------------------------------------------------------------
// 1. Source identity — bytes / sha256 / version / semantic hash
// ---------------------------------------------------------------------------

test('SW-545 source identity — v1.4.1 is 455747 bytes / fbe11368…, semantic 607cd49e…; pre-fix v1.4.0 is 454661 / b86a0bc1…', () => {
  assert.equal(Buffer.byteLength(HELP_RAW), HELP_SOURCE_BYTES);
  assert.equal(sha256(HELP_RAW), HELP_SOURCE_SHA);
  assert.equal(HELP.version, '1.4.1');
  assert.equal(HELP.schema, 'shall.help.source.v1');
  assert.equal(helpSourceHash(HELP), HELP_SOURCE_SEMANTIC_SHA);

  // Pre-fix sensitivity baseline: the exact parent object of the w538 fix.
  assert.equal(PRE_FIX_RAW.length, PRE_FIX_SOURCE_BYTES);
  assert.equal(sha256(PRE_FIX_RAW), PRE_FIX_SOURCE_SHA);
  assert.equal(PRE_FIX.version, '1.4.0');
  assert.equal(helpSourceHash(PRE_FIX), PRE_FIX_SEMANTIC_SHA);

  // The shipped client matches the current actual pin. At the w545 validation
  // snapshot (and the SW-525 fix parent) it was byte-identical; w548 later
  // changed only the Project Health CI/delivery validator, so the historical
  // snapshot hash is pinned separately. The committed H08 inventory is still
  // byte-identical to the fix parent.
  assert.equal(sha256(CLIENT), CLIENT_SHA);
  assert.equal(Buffer.byteLength(CLIENT), CLIENT_BYTES);
  assert.equal(Buffer.byteLength(gitShowBuffer(`${FIX_COMMIT}^:apps/local-runtime/src/v3-client.js`)), CLIENT_BYTES_AT_W545);
  assert.equal(sha256(gitShowBuffer(`${FIX_COMMIT}^:apps/local-runtime/src/v3-client.js`)), CLIENT_SHA_AT_W545);
  // The w545 validation snapshot stands as history; SW-551's addendum pins the
  // current v3-client bytes after w548 without rewriting the w545 claims.
  assert.equal(KPI_VALIDATION.shippedKpi.sha256, CLIENT_SHA_AT_W545);
  assert.equal(KPI_VALIDATION.shippedKpi.bytes, CLIENT_BYTES_AT_W545);
  assert.equal(KPI_VALIDATION.pinRefreshW551.v3Client.snapshotSha256, CLIENT_SHA_AT_W545);
  assert.equal(KPI_VALIDATION.pinRefreshW551.v3Client.snapshotBytes, CLIENT_BYTES_AT_W545);
  assert.equal(KPI_VALIDATION.pinRefreshW551.v3Client.afterSha256, CLIENT_SHA);
  assert.equal(KPI_VALIDATION.pinRefreshW551.v3Client.bytes, CLIENT_BYTES);
  assert.equal(KPI_VALIDATION.pinRefreshW551.unchangedClaims.helpSourceSha256, HELP_SOURCE_SHA);
  assert.equal(sha256(readFileSync(INVENTORY_PATH)), INVENTORY_SHA);
  assert.equal(
    sha256(gitShowBuffer(`${FIX_COMMIT}^:reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json`)),
    INVENTORY_SHA,
  );

  const fixParent = execFileSync('git', ['rev-parse', `${FIX_COMMIT}^`], {
    cwd: REPO_ROOT, encoding: 'utf8',
  }).trim();
  assert.equal(fixParent, FIX_PARENT);
  const fixFiles = execFileSync('git', ['diff', '--name-only', `${FIX_COMMIT}^`, FIX_COMMIT], {
    cwd: REPO_ROOT, encoding: 'utf8',
  }).trim().split('\n');
  assert.equal(fixFiles.includes('apps/local-runtime/src/v3-client.js'), false);
  assert.equal(fixFiles.includes('reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json'), false);
  assert.equal(fixFiles.includes('docs/help/shall-help.v1.json'), true);
});

// ---------------------------------------------------------------------------
// 2. The v1.4.1 diff is exactly the wording change; all counts are unchanged
// ---------------------------------------------------------------------------

test('SW-545 diff scope — v1.4.0→v1.4.1 changes only version, reviewNote, EN+AR current-requirements text and both examples; counts stay 26/18/127+127/52', () => {
  const article = contextQualityArticle(HELP);
  const articleIndex = HELP.articles.indexOf(article);
  const enSectionIndex = article.locales.en.body.findIndex((entry) => entry.id === 'current-requirements');
  const arSectionIndex = article.locales.ar.body.findIndex((entry) => entry.id === 'current-requirements');
  const enExampleIndex = article.examples.findIndex((entry) => entry.locale === 'en');
  const arExampleIndex = article.examples.findIndex((entry) => entry.locale === 'ar');

  const expectedPaths = [
    '/version',
    '/reviewNote',
    `/articles/${articleIndex}/locales/en/body/${enSectionIndex}/text`,
    `/articles/${articleIndex}/locales/ar/body/${arSectionIndex}/text`,
    `/articles/${articleIndex}/examples/${enExampleIndex}/text`,
    `/articles/${articleIndex}/examples/${arExampleIndex}/text`,
  ].sort();
  assert.deepEqual(changedJsonPaths(PRE_FIX, HELP), expectedPaths);

  assert.equal(PRE_FIX.articles.length, HELP.articles.length);
  assert.deepEqual(HELP.articles.map((entry) => entry.id), PRE_FIX.articles.map((entry) => entry.id));
  assert.equal(HELP.reviewNote.includes('SW-525-F1 wording refresh (w538; source v1.4.1)'), true);

  const expectedCounts = {
    articles: 26,
    criticalSafety: 18,
    sectionsEn: 127,
    sectionsAr: 127,
    examples: 52,
    searchDocuments: 52,
    localizedArticles: 52,
    errorCodes: 60,
    flags: 20,
    screens: 27,
    actions: 80,
    interactiveEntries: 45,
  };
  assert.deepEqual(corpusCounts(HELP), expectedCounts);
  assert.deepEqual(corpusCounts(PRE_FIX), expectedCounts, 'counts unchanged from v1.4.0');

  // The ids/anchors of the changed section and examples are unchanged.
  assert.equal(sectionById(article, 'en', 'current-requirements').heading, 'Current requirements are not observed');
  assert.equal(sectionById(article, 'ar', 'current-requirements').heading, 'المتطلبات الحالية مش متشافّة');
  assert.equal(exampleByLocale(article, 'en').id, 'ex-context-quality-en');
  assert.equal(exampleByLocale(article, 'ar').id, 'ex-context-quality-ar');
});

// ---------------------------------------------------------------------------
// 3. The shipped v3-client KPI markup (the source the Help wording must match)
// ---------------------------------------------------------------------------

test('SW-545 shipped KPI — v3-client renders label "Current requirements observed" / value "not observed", reported count only in the sub-line, old label absent', () => {
  assert.equal(CLIENT.split('data-v7cq-kpi="requirements"').length - 1, 1);
  const match = CLIENT.match(
    /<div class="v7-kpi" data-v7cq-kpi="requirements"><span class="muted small">([^<]*)<\/span><strong>([^<]*)<\/strong><span class="muted small">([^<]*)<\/span><\/div>/,
  );
  assert.ok(match, 'the shipped requirements KPI markup is present');
  const [, label, value, subline] = match;
  assert.equal(label, KPI_LABEL);
  assert.equal(value, KPI_VALUE);
  assert.ok(subline.startsWith('Route does not observe currentRequirements (reported '));
  assert.ok(subline.includes('ignored '));
  assert.ok(subline.includes('provenance.requirements.total '));
  assert.equal(label.includes('0'), false, 'no numeric zero in the label');
  assert.equal(value.includes('0'), false, 'no numeric zero in the value');
  assert.ok(subline.includes('(reported ${'), 'reported count renders in the sub-line only');

  assert.equal(CLIENT.includes('Current prompt requirements observed'), false);
  assert.equal(/stays at zero/i.test(CLIENT), false);
});

// ---------------------------------------------------------------------------
// 4. EN+AR Help wording and both synthetic examples align with the KPI
// ---------------------------------------------------------------------------

test('SW-545 Help wording — EN+AR current-requirements text and both examples match the shipped KPI: label "Current requirements observed", value "not observed", reported 0 only in the sub-line', () => {
  const verdict = wordingVerdict(HELP);
  assert.deepEqual(verdict, {
    enSectionLabelAndValue: true,
    arSectionLabelAndValue: true,
    enReportedCountOnlySubline: true,
    arReportedCountOnlySubline: true,
    enExampleAligned: true,
    arExampleAligned: true,
    enOldWordingAbsent: true,
    arOldWordingAbsent: true,
    enHonestCaveat: true,
    arHonestCaveat: true,
  });

  const article = contextQualityArticle(HELP);
  const enSection = sectionById(article, 'en', 'current-requirements').text;
  const arSection = sectionById(article, 'ar', 'current-requirements').text;
  const enExample = exampleByLocale(article, 'en').text;
  const arExample = exampleByLocale(article, 'ar').text;
  assert.ok(enSection.includes('Any reported count (for example reported 0) appears only in the sub-line under that value'));
  assert.ok(enSection.includes('Do not read the reported count as proof that the current prompt has no requirements'));
  assert.ok(arSection.includes('reported 0'));
  assert.ok(arSection.includes('السطر الفرعي'));
  assert.ok(enExample.includes('reported 0 appears only in the sub-line'));
  assert.ok(arExample.includes('reported 0') && arExample.includes('السطر الفرعي'));
  assert.ok(enSection.includes('request-supplied current requirements'));
  assert.ok(enSection.includes('requirement-override contradictions are therefore not assessed'));
  assert.ok(arSection.includes('requirement-override'));

  // The two exact phrases named by SW-525-F1 are gone from the article and both
  // examples in EN and AR (no fallback locale text).
  const enAll = [articleAllText(article, 'en'), ...article.examples.map((entry) => entry.text)].join('\n');
  const arAll = [articleAllText(article, 'ar'), ...article.examples.map((entry) => entry.text)].join('\n');
  for (const text of [enAll, arAll]) {
    assert.equal(text.includes('current prompt requirements observed'), false);
    assert.equal(text.includes('stays at zero'), false);
  }
  assert.equal(arAll.includes('بيفضل صفر'), false);
  assert.equal(enAll.includes('shows 0 current prompt requirements observed'), false);
  assert.equal(arAll.includes('بيورّي 0'), false);
});

// ---------------------------------------------------------------------------
// 5. Pre-fix sensitivity — the same verdict fails on v1.4.0 old wording
// ---------------------------------------------------------------------------

test('SW-545 pre-fix sensitivity — the identical wording checks FAIL on git 8c7a0a47^ v1.4.0 and find "stays at zero"/"current prompt requirements observed" in EN+AR sections and both examples', () => {
  const oldArticle = contextQualityArticle(PRE_FIX);
  const oldEn = sectionById(oldArticle, 'en', 'current-requirements').text;
  const oldAr = sectionById(oldArticle, 'ar', 'current-requirements').text;
  const oldEnExample = exampleByLocale(oldArticle, 'en').text;
  const oldArExample = exampleByLocale(oldArticle, 'ar').text;

  assert.ok(oldEn.includes('current prompt requirements observed'));
  assert.ok(oldEn.includes('stays at zero'));
  assert.ok(oldAr.includes('current prompt requirements observed'));
  assert.ok(oldAr.includes('بيفضل صفر'));
  assert.ok(oldEnExample.includes('shows 0 current prompt requirements observed'));
  assert.ok(oldArExample.includes('بيورّي 0 current prompt requirements observed'));

  const oldVerdict = wordingVerdict(PRE_FIX);
  assert.deepEqual(oldVerdict, {
    enSectionLabelAndValue: false,
    arSectionLabelAndValue: false,
    enReportedCountOnlySubline: false,
    arReportedCountOnlySubline: false,
    enExampleAligned: false,
    arExampleAligned: false,
    enOldWordingAbsent: false,
    arOldWordingAbsent: false,
    // The honest caveat (currentRequirements not observed) was already correct
    // before the wording fix and is preserved — not a wording-regression gate.
    enHonestCaveat: true,
    arHonestCaveat: true,
  });

  // Cross-check: every KPI-alignment / stale-wording verdict flips false -> true,
  // while the honest caveat stays true on both versions (it persisted).
  const newVerdict = wordingVerdict(HELP);
  const caveatKeys = ['enHonestCaveat', 'arHonestCaveat'];
  for (const key of Object.keys(newVerdict)) {
    assert.equal(newVerdict[key], true, `${key} passes post-fix`);
    if (!caveatKeys.includes(key)) {
      assert.equal(oldVerdict[key], false, `${key} fails pre-fix`);
    }
  }
});

// ---------------------------------------------------------------------------
// 6. Review state, independent review, benchmark and coverage gate stay RED
// ---------------------------------------------------------------------------

test('SW-545 review state — reviewed:false, verifiedAt null, 18 critical / 0 independent, benchmark unreviewed (262), coverage gate RED with 18 missing-critical-verification', () => {
  assert.equal(HELP.reviewed, false);
  assert.equal(HELP.sourceStatus, 'baseline-authored-unreviewed');
  assert.equal(HELP.reviewQueue.status, 'pending-independent-review');
  assert.equal(HELP.reviewQueue.reviewed, false);

  assert.equal(HELP.articles.length, 26);
  assert.equal(HELP.articles.every((article) => article.verifiedAt === null), true);
  assert.equal(HELP.articles.every((article) => article.verifiedBaseline === null), true);
  assert.equal(HELP.articles.every((article) => article.sourceStatus === 'baseline-authored-unreviewed'), true);
  const critical = HELP.articles.filter((article) => article.criticalSafety === true);
  assert.equal(critical.length, 18);
  assert.equal(critical.every((article) => article.verifiedAt === null), true);

  const quality = auditHelpQuality(HELP, { now: NOW });
  assert.equal(quality.ok, false);
  assert.equal(quality.summary.articles.total, 26);
  assert.equal(quality.summary.articles.critical, 18);
  assert.equal(quality.summary.articles.criticalWithIndependentReview, 0);
  assert.equal(quality.summary.findings, 37);
  assert.equal(quality.summary.criticalFindings, 36);
  assert.deepEqual(quality.summary.byCode, {
    'missing-critical-verification': 18,
    'critical-review-missing': 18,
    'benchmark-unreviewed': 1,
  });

  assert.equal(HELP.benchmark.reviewed, false);
  assert.equal(HELP.benchmark.queries.length, 262);
  assert.ok(HELP.benchmark.reviewer == null, 'benchmark has no reviewer');
  assert.equal(HELP.benchmark.reviewedAt, null);
  const benchmark = benchmarkHelp(HELP_INDEX, HELP.benchmark.queries, { measureLatency: false });
  assert.equal(benchmark.total, 262);
  assert.equal(benchmark.reviewed, false);
  assert.equal(benchmark.reviewer, null);
  assert.equal(benchmark.reviewedAt, null);

  const coverage = checkHelpCoverage(HELP, { now: NOW });
  assert.equal(coverage.ok, false);
  assert.equal(coverage.sourceVersion, '1.4.1');
  assert.equal(coverage.failures.length, 18);
  assert.deepEqual(coverage.summary.byCode, { 'missing-critical-verification': 18 });
  assert.equal(coverage.failures.every((failure) => failure.code === 'missing-critical-verification'), true);
  const criticalIds = new Set(critical.map((article) => article.id));
  assert.equal(new Set(coverage.failures.map((failure) => failure.articleId)).size, 18);
  assert.equal(coverage.failures.every((failure) => criticalIds.has(failure.articleId)), true);
  assert.equal(coverage.summary.articles.total, 26);
  assert.equal(coverage.summary.articles.critical, 18);

  // The real release-gate CLI stays RED (exit 1); structural-only passes (exit 0)
  // with the same 18 review failures. Neither command writes tracked files.
  const gate = spawnSync(
    process.execPath,
    [COVERAGE_CLI, '--now', NOW],
    { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120_000 },
  );
  assert.equal(gate.status, 1, `release gate must be RED (stderr: ${(gate.stderr || '').slice(0, 300)})`);
  assert.match(gate.stdout, /source: docs\/help\/shall-help\.v1\.json v1\.4\.1 sha256=fbe11368d12ed703/);
  assert.match(gate.stdout, /coverage: FAIL — failures=18/);
  assert.match(gate.stdout, /quality: FAIL — findings=37 criticalFindings=36/);
  assert.match(gate.stdout, /independentReview=0\/18/);
  assert.match(gate.stdout, /benchmark: FAIL — 262 queries .*reviewed=false/);
  assert.match(gate.stdout, /RESULT: FAIL \(exit 1\).*release gate RED/);

  const structural = spawnSync(
    process.execPath,
    [COVERAGE_CLI, '--now', NOW, '--structural-only'],
    { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120_000 },
  );
  assert.equal(structural.status, 0, `structural gate passes (stderr: ${(structural.stderr || '').slice(0, 300)})`);
  assert.match(structural.stdout, /RESULT: STRUCTURAL PASS \(exit 0\) — NOT RELEASE-READY/);
});

// ---------------------------------------------------------------------------
// 7. H08 unchanged — recompute from the committed 935-row inventory
// ---------------------------------------------------------------------------

test('SW-545 H08 unchanged — 935 controls / 898 hooked / 37 missing / 96.04% RED / 102 ? triggers reproduce from the committed inventory and is byte-identical to the pre-fix parent', () => {
  const inventory = INVENTORY.inventory;
  const items = inventory.items;
  assert.equal(items.length, 935);
  assert.equal(inventory.controlCount, 935);
  assert.equal(inventory.surfaceCount, 74);
  assert.equal(inventory.surfaces.length, 74);

  const hooked = items.filter((item) => typeof item.helpId === 'string' && item.helpId.length > 0);
  const hookedByKind = items.filter((item) => item.helpHookKind === 'data-help-id');
  const missing = items.filter((item) => item.helpId === null);
  assert.equal(hooked.length, 898);
  assert.equal(hookedByKind.length, 898);
  assert.deepEqual(
    hookedByKind.map((item) => item.helpId),
    hooked.map((item) => item.helpId),
    'data-help-id rows are exactly the rows with a helpId',
  );
  assert.equal(missing.length, 37);
  assert.equal(items.filter((item) => item.helpHookKind === null).length, 37);
  assert.equal(items.length - hooked.length, 37);

  const coverage = {
    totalControls: items.length,
    withHelpHook: hooked.length,
    missingHelpHooks: missing.length,
    helpHookCoveragePercent: Number(((hooked.length / items.length) * 100).toFixed(2)),
  };
  assert.deepEqual(coverage, {
    totalControls: 935,
    withHelpHook: 898,
    missingHelpHooks: 37,
    helpHookCoveragePercent: 96.04,
  });
  assert.deepEqual(
    {
      totalControls: INVENTORY.counts.totalControls,
      withHelpHook: INVENTORY.counts.withHelpHook,
      missingHelpHooks: INVENTORY.counts.missingHelpHooks,
      helpHookCoveragePercent: INVENTORY.counts.helpHookCoveragePercent,
    },
    coverage,
  );
  assert.equal(INVENTORY.counts.status, 'RED');
  assert.equal(INVENTORY.counts.ok, false);
  assert.equal(INVENTORY.counts.helpHookKinds.dataHelpId, 898);
  assert.equal(INVENTORY.counts.helpHookKinds.ariaDescribedByToHelp, 0);
  assert.equal(INVENTORY.helpUi.dataHelpIdControls, 898);
  assert.equal(INVENTORY.helpUi.ariaDescribedByHelpControls, 0);

  assert.equal(INVENTORY.helpUi.questionMarkHelpTriggers.length, 102);
  assert.equal(INVENTORY.helpUi.questionMarkTriggerCount, 102);
  assert.equal(INVENTORY.checks.questionMarkHelpTriggerCount, 102);
  assert.equal(INVENTORY.checks.visibleControlCount, 935);

  // "Unchanged" proof: the committed inventory (and the client) hash exactly to
  // the fix commit parent.
  assert.equal(sha256(readFileSync(INVENTORY_PATH)), INVENTORY_SHA);
  assert.equal(
    sha256(gitShowBuffer(`${FIX_COMMIT}^:reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json`)),
    INVENTORY_SHA,
  );

  // w538's H08 validation evidence records the same pins/counts.
  assert.equal(H08_VALIDATION.pinnedInputs.helpSourceSha256, HELP_SOURCE_SHA);
  assert.equal(H08_VALIDATION.pinnedInputs.helpSourceVersion, '1.4.1');
  assert.equal(H08_VALIDATION.pinnedInputs.v3ClientSha256, CLIENT_SHA);
  assert.equal(H08_VALIDATION.pinnedInputs.h08InventorySha256, INVENTORY_SHA);
  assert.equal(H08_VALIDATION.verdict.sw525F1Status, 'FIXED_BY_W538');
  assert.equal(H08_VALIDATION.verdict.helpReviewed, false);
  assert.equal(H08_VALIDATION.verdict.coverageGateRed, true);
  assert.equal(H08_VALIDATION.helpReview.reviewed, false);
  assert.equal(H08_VALIDATION.helpReview.criticalSafetyArticles, 18);
  assert.equal(H08_VALIDATION.helpReview.criticalWithIndependentReview, 0);
  assert.equal(H08_VALIDATION.helpReview.benchmarkReviewed, false);
  assert.equal(H08_VALIDATION.helpReview.coverageOk, false);
  assert.equal(H08_VALIDATION.helpReview.coverageFailures, 18);
  const w538 = H08_VALIDATION.pinRefreshW538;
  assert.equal(w538.helpSource.beforeSha256, PRE_FIX_SOURCE_SHA);
  assert.equal(w538.helpSource.afterSha256, HELP_SOURCE_SHA);
  assert.equal(w538.helpSource.beforeBytes, PRE_FIX_SOURCE_BYTES);
  assert.equal(w538.helpSource.bytes, HELP_SOURCE_BYTES);
  assert.equal(w538.helpSource.beforeSemanticSourceHash, PRE_FIX_SEMANTIC_SHA);
  assert.equal(w538.helpSource.semanticSourceHash, HELP_SOURCE_SEMANTIC_SHA);
  assert.equal(w538.helpSource.beforeVersion, '1.4.0');
  assert.equal(w538.helpSource.version, '1.4.1');
  assert.deepEqual(w538.unchangedCounts, {
    totalControls: 935,
    withHelpHook: 898,
    missingHelpHooks: 37,
    helpHookCoveragePercent: 96.04,
    questionMarkTriggerCount: 102,
  });
  assert.equal(w538.countsUnchanged, true);
  assert.equal(w538.hookTableUnchanged, true);
  assert.equal(w538.reviewUnchanged.reviewed, false);
  assert.equal(w538.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w538.reviewUnchanged.criticalWithIndependentReview, 0);
  assert.equal(w538.reviewUnchanged.coverageOk, false);
  assert.equal(w538.reviewUnchanged.benchmarkReviewed, false);
});

// ---------------------------------------------------------------------------
// 8. Search unchanged — all 11 w525 rows reproduce on both source versions
// ---------------------------------------------------------------------------

test('SW-545 search unchanged — all 11 w525 rows keep total / top section / score / no locale fallback on v1.4.1 and v1.4.0; 52 search documents', () => {
  const rows = W525_VALIDATION_PRE_FIX.search.queries;
  assert.equal(rows.length, 11);
  assert.equal(Array.isArray(rows), true);

  for (const [version, source, index] of [['v1.4.0', PRE_FIX, PRE_FIX_INDEX], ['v1.4.1', HELP, HELP_INDEX]]) {
    assert.equal(index.docs.length, 52, `${version} search documents`);
    for (const row of rows) {
      const result = searchHelp(index, row.query, { locale: row.locale });
      assert.equal(result.total, row.total, `${version} ${row.locale}/${row.query} total`);
      const top = result.results[0];
      assert.ok(top, `${version} ${row.locale}/${row.query} has a top result`);
      assert.equal(top.articleId, row.topArticleId, `${version} ${row.locale}/${row.query} top article`);
      assert.equal(top.section.id, row.topSection, `${version} ${row.locale}/${row.query} top section`);
      assert.equal(top.score, row.topScore, `${version} ${row.locale}/${row.query} top score`);
      assert.equal(top.deepLink, row.topDeepLink, `${version} ${row.locale}/${row.query} deep link`);
      assert.equal(result.fallback.used, false, `${version} ${row.locale}/${row.query} no locale fallback`);
      assert.equal(result.locale, row.resultLocale, `${version} ${row.locale}/${row.query} result locale`);
    }
  }

  const contextEn = searchHelp(HELP_INDEX, 'context quality', { locale: 'en' });
  assert.equal(contextEn.total, 10);
  assert.equal(contextEn.results[0].score, 370.9411);
  assert.equal(contextEn.results[0].deepLink, 'context-quality#what');
  const contextAr = searchHelp(HELP_INDEX, 'context quality', { locale: 'ar' });
  assert.equal(contextAr.total, 3);
  assert.equal(contextAr.results[0].score, 370.9411);
  assert.equal(contextAr.fallback.used, false);
  const provenance = searchHelp(HELP_INDEX, 'provenance', { locale: 'en' });
  assert.equal(provenance.total, 3);
  assert.equal(provenance.results[0].deepLink, 'release-provenance#what');
});

// ---------------------------------------------------------------------------
// 9. Optional temp rebuild — a throw-away bundle/static export reproduces the
//    v1.4.1 artifact digests, verifies clean, and stays unreviewed/RED
// ---------------------------------------------------------------------------

test('SW-545 temp bundle — rebuild/verify into os.tmpdir() reproduces v1.4.1 artifact digests, exits ok, and stays unreviewed / releaseReady:false', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'w545-help-wording-'));
  try {
    const build = spawnSync(
      process.execPath,
      [HELP_BUILDER, '--output', outDir, '--now', NOW],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 180_000 },
    );
    assert.equal(build.status, 0, `temp help build exits 0 (stderr: ${(build.stderr || '').slice(0, 600)})`);
    const built = JSON.parse(build.stdout);
    assert.equal(built.ok, true);
    assert.equal(built.source.version, '1.4.1');
    assert.equal(built.source.sha256, HELP_SOURCE_SHA);
    assert.equal(built.source.bytes, HELP_SOURCE_BYTES);
    assert.equal(built.source.sourceHash, HELP_SOURCE_SEMANTIC_SHA);

    assert.equal(built.bundle.bytes, 1723106);
    assert.equal(built.bundle.sha256, '22dffae8d8be34a35ca3f3342df9e8d38ae92a2216e1844d02913c2dcf66e188');
    assert.equal(built.bundle.exportDigest, '8f42cc113829526d8d313f04512715da65bbcc766745e2f8c7abd08a9b79401f');

    assert.deepEqual(built.counts, {
      locales: 2,
      articlesPerLocale: { ar: 26, en: 26 },
      sectionsPerLocale: { ar: 127, en: 127 },
      articleCount: 26,
      localizedArticles: 52,
      errorCodes: 60,
      flags: 20,
      searchDocuments: 52,
      assets: 0,
      screens: 27,
      actions: 80,
      staticPages: 2,
      staticFiles: 3,
    });

    assert.equal(built.validation.ok, true);
    assert.equal(built.validation.failures, 0);
    assert.equal(built.validation.warnings, 20);
    assert.deepEqual(built.validation.warningsByCode, {
      'source-unreviewed': 1,
      'critical-unreviewed': 18,
      'benchmark-unreviewed': 1,
    });
    assert.equal(built.validation.criticalUnreviewed, 18);
    assert.equal(built.validation.coverageOk, false);
    assert.equal(built.validation.reviewReady, false);
    assert.equal(built.validation.releaseReady, false);
    assert.equal(built.review.reviewed, false);
    assert.equal(built.review.status, 'unreviewed');
    assert.equal(built.review.selfCertified, false);
    assert.equal(built.review.criticalTotal, 18);
    assert.equal(built.review.criticalVerified, 0);
    assert.equal(built.review.criticalUnreviewed, 18);
    assert.equal(built.review.coverageOk, false);
    assert.equal(built.review.coverageStatus, 'red');
    assert.equal(built.review.benchmarkReviewed, false);
    assert.equal(built.review.releaseReady, false);

    assert.equal(built.static.manifestSha256, '3257119d4737d616eb07b4e1d620597e3e416d5be4e8784f48b9b7ba4fa3b93d');
    assert.equal(built.static.pages.length, 2);

    const expectedArtifacts = {
      'help/help-bundle.json': {
        bytes: 1723106,
        sha256: '22dffae8d8be34a35ca3f3342df9e8d38ae92a2216e1844d02913c2dcf66e188',
      },
      'help/help-package.json': {
        bytes: 5386,
        sha256: '541876a32105fb9f6a9794c0cb5bb3081e10b6e9abd32e4df28460f714e139b5',
      },
      'help/static/manifest.json': {
        bytes: null,
        sha256: '3257119d4737d616eb07b4e1d620597e3e416d5be4e8784f48b9b7ba4fa3b93d',
      },
      'help/static/en/index.html': {
        bytes: 356095,
        sha256: 'a880778e61179bcf841efd84ac3804ada559ffa8eee202a2221f22b10189ad95',
      },
      'help/static/ar/index.html': {
        bytes: 441696,
        sha256: '2194702128dbc92f12e81ca8aa40598ce48f09636d535ad141e36c6c5ee0b040',
      },
      'docs/help/shall-help.v1.json': {
        bytes: HELP_SOURCE_BYTES,
        sha256: HELP_SOURCE_SHA,
      },
    };
    for (const [relativePath, expected] of Object.entries(expectedArtifacts)) {
      const payload = readFileSync(join(outDir, relativePath));
      assert.equal(sha256(payload), expected.sha256, `built ${relativePath} sha256`);
      if (expected.bytes !== null) {
        assert.equal(payload.length, expected.bytes, `built ${relativePath} bytes`);
      }
    }

    const verify = spawnSync(
      process.execPath,
      [HELP_BUILDER, '--verify', outDir],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 180_000 },
    );
    assert.equal(verify.status, 0, `temp help payload verifies (stderr: ${(verify.stderr || '').slice(0, 600)})`);
    const verified = JSON.parse(verify.stdout);
    assert.equal(verified.ok, true);
    assert.deepEqual(verified.problems, []);
    assert.equal(verified.metadata.bundle.sha256, built.bundle.sha256);
    assert.equal(verified.metadata.bundle.exportDigest, built.bundle.exportDigest);
    assert.equal(verified.metadata.source.sha256, HELP_SOURCE_SHA);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});
