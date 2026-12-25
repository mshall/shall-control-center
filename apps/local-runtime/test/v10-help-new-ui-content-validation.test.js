// V7.1 SW-525 / H01-H08 / R05 — independent, read-only validation of the
// SW-516 EN+AR Help content for Release Provenance, Context Quality and
// Project Health.
//
// VALIDATION ONLY. This file is new; it edits no help source, product source,
// committed evidence, existing test or pin. The assertions below re-derive the
// w516 content/count/search/review/bundle claims from the real source, the
// real helpCenter/helpQuality helpers, a temp-directory bundle rebuild and the
// committed H08 inventory.
//
// Finding recorded by this validation (non-blocking, documentation wording):
//   SW-525-F1 (Low) — the Context Quality Help section said the KPI labelled
//   "current prompt requirements observed" "stays at zero" while the shipped
//   UI (after SW-499) labels it "Current requirements observed" and renders
//   the value as "not observed" (with the reported 0 in the sub-line).
//   FIXED BY W538 (help source v1.4.1): the EN+AR section and both synthetic
//   examples now use the shipped label/value and place the reported count
//   only in the sub-line.
//
// Run:
//   node --test --test-reporter=spec apps/local-runtime/test/v10-help-new-ui-content-validation.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  benchmarkHelp,
  buildHelpIndex,
  checkHelpCoverage,
  getHelpArticle,
  resolveHelpDeepLink,
  searchHelp,
} from '../../../packages/shall-product/src/helpCenter.js';
import { auditHelpQuality } from '../../../packages/shall-product/src/helpQuality.js';
import { helpSourceHash } from '../../../packages/shall-product/src/helpBundle.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const HELP_SOURCE_PATH = join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const CLIENT_PATH = join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js');
const W516_EVIDENCE_PATH = join(
  REPO_ROOT,
  'reports/evidence/v7-help-new-ui-dedicated-content-2026-12-23.json',
);
const H08_INVENTORY_PATH = join(
  REPO_ROOT,
  'reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json',
);
const W500_EVIDENCE_PATH = join(
  REPO_ROOT,
  'reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json',
);
const HELP_BUILDER = join(REPO_ROOT, 'scripts/build-help-bundle.mjs');

const HELP_RAW = readFileSync(HELP_SOURCE_PATH, 'utf8');
const HELP_SOURCE = JSON.parse(HELP_RAW);
const HELP_INDEX = buildHelpIndex(HELP_SOURCE);
const W516_EVIDENCE = JSON.parse(readFileSync(W516_EVIDENCE_PATH, 'utf8'));
const H08_INVENTORY = JSON.parse(readFileSync(H08_INVENTORY_PATH, 'utf8'));
const W500_EVIDENCE = JSON.parse(readFileSync(W500_EVIDENCE_PATH, 'utf8'));
const CLIENT = readFileSync(CLIENT_PATH, 'utf8');

const SHA256 = (value) => createHash('sha256').update(value).digest('hex');
const HELP_SHA256 = SHA256(HELP_RAW);
const H08_INVENTORY_SHA256 = SHA256(readFileSync(H08_INVENTORY_PATH));

const NEW_IDS = ['release-provenance', 'context-quality', 'project-health'];
const NEW_ARTICLE = Object.freeze({
  'release-provenance': {
    category: 'safety',
    anchors: ['what', 'read', 'statuses', 'checks', 'remedies', 'limits'],
    enName: 'Release Provenance',
    enAlias: 'release provenance',
    arAlias: 'مصدر الإصدار',
    arName: '(Release Provenance)',
  },
  'context-quality': {
    category: 'data-and-recovery',
    anchors: ['what', 'read', 'report', 'current-requirements', 'corrections', 'limits'],
    enName: 'Context Quality',
    enAlias: 'context quality',
    arAlias: 'جودة السياق',
    arName: '(Context Quality)',
  },
  'project-health': {
    category: 'queue-and-goals',
    anchors: ['what', 'read', 'report', 'dimensions', 'actions', 'limits'],
    enName: 'Project Health',
    enAlias: 'project health',
    arAlias: 'صحة المشروع',
    arName: '(Project Health)',
  },
});

function articleById(id) {
  const article = HELP_SOURCE.articles.find((entry) => entry.id === id);
  assert.ok(article, `article ${id} exists`);
  return article;
}

function articleText(article, locale) {
  const content = article.locales[locale];
  assert.ok(content, `${article.id} has ${locale} locale content`);
  return [content.title, ...content.headings, ...content.body.map((section) => section.text)].join('\n');
}

function assertIncludesAll(text, needles, label) {
  for (const needle of needles) {
    assert.ok(text.includes(needle), `${label} must include ${JSON.stringify(needle)}`);
  }
}

function sectionCount(locale) {
  return HELP_SOURCE.articles.reduce((total, article) => {
    const body = article.locales?.[locale]?.body;
    return total + (Array.isArray(body) ? body.length : 0);
  }, 0);
}

// ---------------------------------------------------------------------------
// 1. Source identity and aggregate content counts
// ---------------------------------------------------------------------------

test('SW-525 source — v1.4.6 source is 30 articles / 18 critical / 160 EN + 160 AR sections / 60 examples with no external URLs', () => {
  assert.equal(HELP_SOURCE.schema, 'shall.help.source.v1');
  assert.equal(HELP_SOURCE.version, '1.4.6');
  assert.equal(HELP_SOURCE.updatedAt, '2026-12-23');
  assert.equal(HELP_SOURCE.sourceStatus, 'baseline-authored-unreviewed');
  assert.equal(HELP_SOURCE.reviewed, false);
  assert.deepEqual(HELP_SOURCE.locales, ['en', 'ar']);
  assert.deepEqual(HELP_SOURCE.requiredLocales, ['en', 'ar']);
  assert.equal(HELP_SOURCE.defaultLocale, 'en');
  assert.equal(HELP_SOURCE.fallbackLocale, 'en');

  // Exact w516 source identity, recomputed independent of its evidence file.
  // w667 UX help-search content correction: same v1.4.6 identity and counts,
  // new source bytes/sha/semantic hash (the sealed w516 snapshot keeps its own
  // historical digest and is asserted as such in the evidence test below).
  assert.equal(Buffer.byteLength(HELP_RAW), 623098);
  assert.equal(HELP_SHA256, '5f889b46016038dfd47dfd34f99262653845ce31763bd0e09534fb264ad811e0');
  assert.equal(
    helpSourceHash(HELP_SOURCE),
    'd53eb4fdff3cb1d282f28da90b1f3fc62789e91c98f434b8791c10ae371d5246',
  );

  assert.equal(HELP_SOURCE.articles.length, 30);
  assert.equal(new Set(HELP_SOURCE.articles.map((article) => article.id)).size, 30);
  assert.equal(HELP_SOURCE.articles.filter((article) => article.criticalSafety === true).length, 18);
  assert.equal(sectionCount('en'), 160);
  assert.equal(sectionCount('ar'), 160);

  for (const article of HELP_SOURCE.articles) {
    assert.equal(article.verifiedAt, null, `${article.id} keeps verifiedAt null`);
    assert.equal(article.verifiedBaseline, null, `${article.id} keeps verifiedBaseline null`);
    for (const locale of HELP_SOURCE.locales) {
      const content = article.locales?.[locale];
      assert.ok(content, `${article.id} has ${locale} content`);
      assert.ok(Array.isArray(content.body) && content.body.length > 0, `${article.id} ${locale} has sections`);
      assert.equal(
        content.headings.length,
        content.body.length,
        `${article.id} ${locale} headings align with body sections`,
      );
      for (const section of content.body) {
        assert.ok(section.id && section.heading && section.text, `${article.id} ${locale} section is complete`);
      }
    }
  }

  const examples = HELP_SOURCE.articles.flatMap((article) => (Array.isArray(article.examples) ? article.examples : []));
  assert.equal(examples.length, 60);
  assert.equal(new Set(examples.map((example) => example.id)).size, 60);

  // No external URL or link-shaped resource anywhere in the help source.
  assert.equal(/https?:\/\//i.test(HELP_RAW), false, 'no http(s) URL in help source');
  assert.equal(/ftp:\/\//i.test(HELP_RAW), false, 'no ftp URL in help source');
  assert.equal(/mailto:/i.test(HELP_RAW), false, 'no mailto link in help source');
  assert.equal(/\bwww\.[a-z0-9-]+\./i.test(HELP_RAW), false, 'no www host in help source');
  assert.equal(/\]\([^)]+\)/.test(HELP_RAW), false, 'no markdown link in help source');
});

// ---------------------------------------------------------------------------
// 2. The three new articles: id/slug, EN+AR presence, sections, examples
// ---------------------------------------------------------------------------

test('SW-525 structure — release-provenance / context-quality / project-health exist by id and slug in EN+AR with 6 aligned sections each and synthetic examples', () => {
  for (const id of NEW_IDS) {
    const expected = NEW_ARTICLE[id];
    const article = articleById(id);

    assert.equal(article.slug, id, `${id} slug equals id and is lowercase kebab-case`);
    assert.match(article.slug, /^[a-z0-9][a-z0-9-]*$/);
    assert.equal(article.category, expected.category);
    assert.equal(article.criticalSafety, false);
    assert.equal(article.version, '1.0.0');
    assert.equal(article.updatedAt, '2026-12-23');
    assert.equal(article.sourceStatus, 'baseline-authored-unreviewed');
    assert.equal(article.verifiedAt, null);
    assert.equal(article.verifiedBaseline, null);
    assert.deepEqual(article.labels, ['available']);
    assert.deepEqual(article.helpCapability, { readOnly: true, noAction: true });
    assert.deepEqual(article.anchors, expected.anchors);

    assert.equal(article.examples.length, 2, `${id} has one EN and one AR synthetic example`);
    assert.deepEqual(
      article.examples.map((example) => example.locale).sort(),
      ['ar', 'en'],
    );
    for (const example of article.examples) {
      assert.equal(example.synthetic, true);
      assert.ok(example.id && example.id.includes(id), `${id} example id names the article`);
      assert.ok(typeof example.text === 'string' && example.text.length > 80);
      assert.equal(/https?:\/\//i.test(example.text), false, `${id} example has no external URL`);
    }

    for (const locale of ['en', 'ar']) {
      const content = article.locales[locale];
      assert.equal(content.locale, locale);
      assert.ok(content.title.length > 20);
      assert.ok(
        content.title.includes(locale === 'en' ? expected.enName : expected.arName),
        `${id} ${locale} title names the UI`,
      );
      assert.ok(
        Array.isArray(article.aliases[locale]) &&
          article.aliases[locale].includes(locale === 'en' ? expected.enAlias : expected.arAlias),
        `${id} ${locale} aliases include its core search term`,
      );
      assert.equal(content.body.length, 6, `${id} ${locale} has six sections`);
      assert.equal(content.headings.length, 6);
      assert.deepEqual(content.headings, content.body.map((section) => section.heading));
      assert.deepEqual(content.body.map((section) => section.id), expected.anchors);
      assert.equal(new Set(content.body.map((section) => section.id)).size, 6);
      for (const section of content.body) {
        assert.ok(section.heading.length > 0, `${id} ${locale} ${section.id} has heading`);
        assert.ok(section.text.length > 300, `${id} ${locale} ${section.id} has substantive text`);
        assert.equal(/https?:\/\//i.test(section.text), false);
      }

      // Real resolver: id and slug both resolve in the requested locale with
      // no fallback, and every anchor deep-links to the matching section.
      for (const ref of [id, article.slug]) {
        const resolved = getHelpArticle(HELP_INDEX, ref, locale);
        assert.ok(resolved, `${id} ${locale} resolves via ${ref}`);
        assert.equal(resolved.articleId, id);
        assert.equal(resolved.slug, id);
        assert.equal(resolved.locale, locale);
        assert.equal(resolved.translationFallback.used, false);
        assert.equal(resolved.title, content.title);
        assert.deepEqual(resolved.anchors, expected.anchors);
        assert.equal(resolved.deepLink, `${id}#what`);
        assert.deepEqual(
          resolved.body.map((section) => section.heading),
          content.headings,
        );
      }

      for (const anchor of expected.anchors) {
        const link = `${id}#${anchor}`;
        const target = resolveHelpDeepLink(HELP_INDEX, link, locale);
        assert.ok(target, `${link} resolves in ${locale}`);
        assert.equal(target.articleId, id);
        assert.equal(target.anchor, anchor);
        assert.equal(target.locale, locale);
        assert.equal(target.translationFallback.used, false);
        assert.equal(
          target.section.heading,
          content.body.find((section) => section.id === anchor).heading,
        );
      }
    }
  }
});

// ---------------------------------------------------------------------------
// 3. Required truth points, EN and AR
// ---------------------------------------------------------------------------

test('SW-525 truth — Release Provenance EN+AR covers Unknown/never Verified, authoritative statuses and text-only remedies', () => {
  const article = articleById('release-provenance');
  const en = articleText(article, 'en');
  const ar = articleText(article, 'ar');

  assertIncludesAll(en, [
    'read-only', 'owner-only', 'runtimeKind', 'source-checkout', 'Unknown', 'verified:false',
    'never be Verified', 'Verified', 'Limited', 'Mismatched', 'Blocked',
    'Remedies are text only', 'no sign, verify, install, update, approve or apply control',
    'injected clock', 'content-free',
  ], 'release-provenance EN');
  assertIncludesAll(ar, [
    'للقراءة فقط', 'owner-only', 'runtimeKind', 'source-checkout', 'Unknown', 'verified:false',
    'عمرها ما تقدر تبقى Verified', 'Verified', 'Limited', 'Mismatched', 'Blocked',
    'العلاجات نص بس', 'مفيش أي زر توقيع', 'ساعة مدخّلة', 'من غير محتوى',
  ], 'release-provenance AR');

  // Unknown never becomes a pass, and a source checkout is never Verified.
  const statusSectionEn = article.locales.en.body.find((section) => section.id === 'statuses').text;
  const statusSectionAr = article.locales.ar.body.find((section) => section.id === 'statuses').text;
  assert.match(statusSectionEn, /source checkout[\s\S]*source-checkout[\s\S]*Unknown[\s\S]*verified:false[\s\S]*never be Verified/i);
  assert.match(statusSectionAr, /source checkout[\s\S]*source-checkout[\s\S]*Unknown[\s\S]*verified:false[\s\S]*Verified/);
  assert.match(statusSectionEn, /Unknown means a fact is missing/i);
  assert.match(statusSectionAr, /Unknown معناه إن حقيقة ناقصة/);
});

test('SW-525 truth — Context Quality EN+AR covers persisted-state-only, observed owner requirements and no auto-apply', () => {
  const article = articleById('context-quality');
  const en = articleText(article, 'en');
  const ar = articleText(article, 'ar');

  assertIncludesAll(en, [
    'read-only', 'owner-only', 'persisted', 'currentRequirements', 'not observed',
    'Current requirements observed', 'prompt_requirements', 'owner-initiated prompt runs',
    'autoApply', 'requiresOwnerAction', 'applied', 'auto-apply',
    'no link, button, form or fetch', 'unkeyed SHA-256', 'never auto-apply',
  ], 'context-quality EN');
  assertIncludesAll(ar, [
    'للقراءة فقط', 'owner-only', 'المحفوظة', 'currentRequirements', 'not observed',
    'Current requirements observed', 'prompt_requirements', 'بدأها المالك',
    'autoApply', 'requiresOwnerAction', 'applied', 'تلقائي',
    'مفيش لينك ولا زرار ولا form ولا fetch', 'SHA-256 من غير مفتاح',
  ], 'context-quality AR');

  const sectionEn = article.locales.en.body.find((section) => section.id === 'current-requirements').text;
  const sectionAr = article.locales.ar.body.find((section) => section.id === 'current-requirements').text;
  assert.match(sectionEn, /Current requirements observed/);
  assert.match(sectionEn, /actual observed count/);
  assert.match(sectionEn, /not observed only when the reader supplies no requirement observation/i);
  assert.match(sectionEn, /observed count of 0 means the reader observed no current requirement rows/i);
  assert.ok(sectionAr.includes('Current requirements observed'));
  assert.ok(sectionAr.includes('العدد المتشاف فعلاً'));
  assert.ok(sectionAr.includes('not observed'));

  for (const text of [sectionEn, sectionAr, ...article.examples.map((example) => example.text)]) {
    assert.equal(/supplies no current prompt requirements/.test(text), false);
    assert.equal(text.includes('currentRequirements is not observed'), false);
    assert.equal(text.includes('stays at zero'), false);
  }

  const correctionsEn = article.locales.en.body.find((section) => section.id === 'corrections').text;
  const correctionsAr = article.locales.ar.body.find((section) => section.id === 'corrections').text;
  assert.match(correctionsEn, /requiresOwnerAction true, autoApply false and applied false/);
  assert.match(correctionsEn, /never auto-apply anything/);
  assert.ok(correctionsAr.includes('requiresOwnerAction'));
  assert.ok(correctionsAr.includes('autoApply'));
  assert.ok(correctionsAr.includes('applied false'));
  assert.ok(correctionsAr.includes('requiresOwnerAction') && correctionsAr.includes('true'));
});

test('SW-525 truth — Project Health EN+AR covers listed-project picker, Unknown not healthy, all 8 dimensions and read-only descriptors', () => {
  const article = articleById('project-health');
  const en = articleText(article, 'en');
  const ar = articleText(article, 'ar');

  assertIncludesAll(en, [
    'read-only', 'owner-only', 'Project picker', 'preselected', 'no free-text', 'URL-encoded',
    'Unknown is not healthy', 'nextActions', 'descriptors only', 'not persisted',
    'point-in-time', 'not a signature',
  ], 'project-health EN');
  assertIncludesAll(ar, [
    'للقراءة فقط', 'owner-only', 'Project picker', 'مفيش خانة كتابة',
    'Unknown مش معناها healthy', 'nextActions', 'وصف بس', 'مش محفوظة',
    'لحظة واحدة', 'مش توقيع',
  ], 'project-health AR');

  for (const dimension of ['ci', 'checks', 'risks', 'delivery', 'dependencies', 'ownership', 'coverage', 'security']) {
    assert.ok(en.includes(`${dimension}`), `project-health EN names dimension ${dimension}`);
    assert.ok(ar.includes(`${dimension}`), `project-health AR names dimension ${dimension}`);
  }
  const dimensionsEn = article.locales.en.body.find((section) => section.id === 'report').text;
  const dimensionsAr = article.locales.ar.body.find((section) => section.id === 'report').text;
  assert.match(dimensionsEn, /ci, checks, risks, delivery, dependencies, ownership, coverage, security/);
  assert.match(dimensionsAr, /ci، و checks، و risks، و delivery، و dependencies، و ownership، و coverage، و security/);

  const readEn = article.locales.en.body.find((section) => section.id === 'read').text;
  const readAr = article.locales.ar.body.find((section) => section.id === 'read').text;
  assert.match(readEn, /current project is preselected when it is in the loaded list/);
  assert.match(readEn, /no free-text project-id field/);
  assert.match(readEn, /URL-encoded id of a listed project/);
  assert.match(readAr, /المشروع الحالي بيتحدد لوحده لو موجود في القائمة المحمّلة/);
  assert.match(readAr, /مفيش خانة كتابة project-id/);

  const actionsEn = article.locales.en.body.find((section) => section.id === 'actions').text;
  const actionsAr = article.locales.ar.body.find((section) => section.id === 'actions').text;
  assert.match(actionsEn, /Every nextActions entry is text only/);
  assert.match(actionsEn, /no button, link, form, input or select for an action/);
  assert.match(actionsEn, /no apply, approve, schedule, execute or repair control/);
  assert.match(actionsAr, /كل مدخل في\s+⁦nextActions⁩\s+نص بس/);
  assert.match(actionsAr, /مافيهوش زرار ولا لينك ولا form ولا input ولا select/);
});

// ---------------------------------------------------------------------------
// 4. Real local search top hits (EN and AR)
// ---------------------------------------------------------------------------

const SEARCH_TOP_HITS = [
  // Query, locale, expected total, expected article id, expected top section.
  ['provenance', 'en', 4, 'release-provenance', 'what'],
  ['release provenance', 'en', 10, 'release-provenance', 'what'],
  ['context quality', 'en', 15, 'context-quality', 'what'],
  ['project health', 'en', 16, 'project-health', 'what'],
  ['provenance', 'ar', 3, 'release-provenance', 'what'],
  ['release provenance', 'ar', 6, 'release-provenance', 'what'],
  ['context quality', 'ar', 5, 'context-quality', 'what'],
  ['project health', 'ar', 8, 'project-health', 'what'],
  ['جودة السياق', 'ar', 5, 'context-quality', 'what'],
  ['صحة المشروع', 'ar', 18, 'project-health', 'what'],
  ['مصدر الإصدار', 'ar', 24, 'release-provenance', 'statuses'],
];

test('SW-525 search — searchHelp top hits name the right new article/section in EN and AR, with no locale fallback', () => {
  for (const [query, locale, total, articleId, sectionId] of SEARCH_TOP_HITS) {
    const result = searchHelp(HELP_INDEX, query, { locale });
    assert.equal(result.locale, locale, `${locale}:${query} stays in the requested locale`);
    assert.equal(result.requestedLocale, locale);
    assert.equal(result.fallback.used, false, `${locale}:${query} needs no fallback`);
    assert.equal(result.total, total, `${locale}:${query} total`);
    assert.ok(result.results.length >= 1, `${locale}:${query} returns results`);
    const top = result.results[0];
    assert.equal(top.rank, 1);
    assert.equal(top.articleId, articleId, `${locale}:${query} top article`);
    assert.equal(top.section.id, sectionId, `${locale}:${query} top section`);
    assert.equal(top.deepLink, `${articleId}#${sectionId}`);
    assert.equal(top.locale, locale);
    assert.ok(top.title.length > 0, `${locale}:${query} top title`);
    assert.ok(top.snippet && top.snippet.text.length > 0, `${locale}:${query} top snippet`);
    assert.ok(Array.isArray(top.breadcrumbs) && top.breadcrumbs.length >= 3);
    for (const row of result.results) assert.equal(row.locale, locale);
  }
});

// ---------------------------------------------------------------------------
// 5. Review honesty and the RED coverage gate
// ---------------------------------------------------------------------------

test('SW-525 review — reviewed:false, 18 critical pending / 0 independent, coverage RED and benchmark unreviewed', () => {
  assert.equal(HELP_SOURCE.reviewed, false);
  assert.equal(HELP_SOURCE.reviewQueue.status, 'pending-independent-review');
  assert.equal(HELP_SOURCE.reviewQueue.reviewed, false);
  assert.equal(HELP_SOURCE.reviewQueue.pendingArticles.length, 30);
  assert.equal(HELP_SOURCE.reviewQueue.pendingCriticalArticles.length, 18);
  assert.deepEqual(HELP_SOURCE.reviewQueue.pendingCounts, { articles: 30, criticalArticles: 18 });
  assert.equal(new Set(HELP_SOURCE.reviewQueue.pendingArticles).size, 30);
  assert.equal(new Set(HELP_SOURCE.reviewQueue.pendingCriticalArticles).size, 18);

  const articleIds = new Set(HELP_SOURCE.articles.map((article) => article.id));
  const criticalIds = HELP_SOURCE.articles
    .filter((article) => article.criticalSafety === true)
    .map((article) => article.id);
  assert.equal(criticalIds.length, 18);
  assert.deepEqual([...HELP_SOURCE.reviewQueue.pendingCriticalArticles].sort(), [...criticalIds].sort());
  assert.ok(HELP_SOURCE.reviewQueue.pendingCriticalArticles.every((id) => articleIds.has(id)));
  assert.ok(HELP_SOURCE.reviewQueue.pendingArticles.every((id) => articleIds.has(id)));
  for (const id of NEW_IDS) assert.ok(HELP_SOURCE.reviewQueue.pendingArticles.includes(id));

  // Nothing has been verified or self-reviewed: all verifiedAt/verifiedBaseline
  // are null and no article records a review or reviewed status.
  for (const article of HELP_SOURCE.articles) {
    assert.equal(article.verifiedAt, null, `${article.id} verifiedAt stays null`);
    assert.equal(article.verifiedBaseline, null, `${article.id} verifiedBaseline stays null`);
    assert.notEqual(article.reviewStatus, 'reviewed', `${article.id} is not self-marked reviewed`);
    assert.notEqual(article.review?.independent, true, `${article.id} has no independent review flag`);
    assert.notEqual(article.review?.status, 'reviewed');
  }
  assert.equal(HELP_SOURCE.benchmark.reviewed, false);
  assert.equal(HELP_SOURCE.benchmark.reviewedBy, null);
  assert.equal(HELP_SOURCE.benchmark.reviewedAt, null);
  assert.equal(HELP_SOURCE.benchmark.queries.length, 262);

  const now = '2026-12-23T00:00:00Z';
  const coverage = checkHelpCoverage(HELP_SOURCE, { now });
  assert.equal(coverage.ok, false, 'coverage gate is RED');
  assert.equal(coverage.failures.length, 18, '18 missing-critical-verification failures');
  assert.deepEqual([...new Set(coverage.failures.map((failure) => failure.code))], ['missing-critical-verification']);
  assert.ok(coverage.failures.every((failure) => criticalIds.includes(failure.articleId)));
  assert.deepEqual(coverage.summary.articles, { total: 30, critical: 18, fullyLocalized: 30 });
  assert.equal(coverage.summary.screens.total, 27);
  assert.equal(coverage.summary.screens.mapped, 27);
  assert.equal(coverage.summary.screens.missing, 0);
  assert.equal(coverage.summary.actions.total, 80);
  assert.equal(coverage.summary.actions.mapped, 80);
  assert.equal(coverage.summary.actions.missing, 0);
  assert.equal(coverage.summary.errorCodes.total, 72);
  assert.equal(coverage.summary.flags.total, 20);
  assert.deepEqual(coverage.summary.byCode, { 'missing-critical-verification': 18 });

  const quality = auditHelpQuality(HELP_SOURCE, { now });
  assert.equal(quality.ok, false);
  assert.equal(quality.findings.length, 37);
  assert.equal(quality.criticalFailures.length, 36);
  assert.deepEqual(quality.summary.byCode, {
    'missing-critical-verification': 18,
    'critical-review-missing': 18,
    'benchmark-unreviewed': 1,
  });
  assert.equal(quality.summary.articles.total, 30);
  assert.equal(quality.summary.articles.critical, 18);
  assert.equal(quality.summary.articles.fullyLocalized, 30);
  assert.equal(quality.summary.articles.criticalWithIndependentReview, 0);
  assert.equal(quality.summary.missingTranslations, 0);
  assert.equal(quality.summary.benchmark.ok, false);
  assert.equal(quality.summary.benchmark.total, 262);
  assert.equal(quality.summary.benchmark.top1Rate, 1);
  assert.equal(quality.summary.benchmark.top3Rate, 1);
  assert.equal(quality.summary.benchmark.criticalTotal, 30);
  assert.equal(quality.summary.benchmark.criticalTop1Hit, 30);
  assert.equal(quality.summary.benchmark.criticalAllTop1Hit, true);

  const benchmark = benchmarkHelp(HELP_INDEX, HELP_SOURCE.benchmark.queries);
  assert.equal(benchmark.reviewed, false, 'benchmark remains unreviewed');
  assert.equal(benchmark.total, 262);
  assert.equal(benchmark.top1Hit, 262);
  assert.equal(benchmark.top3Hit, 262);
  assert.equal(benchmark.critical.total, 30);
  assert.equal(benchmark.critical.top1Hit, 30);
  assert.equal(benchmark.critical.allTop1Hit, true);
});

// ---------------------------------------------------------------------------
// 6. w516 evidence matches live source / live search / live gates
// ---------------------------------------------------------------------------

test('SW-525 w516 evidence — content counts, names, live search rows and gate claims reproduce', () => {
  const evidence = W516_EVIDENCE;
  assert.equal(evidence.ok, true);
  assert.equal(evidence.releaseGoClaimed, false);
  assert.equal(evidence.selfReviewed, false);
  assert.equal(evidence.selfCertified, false);
  assert.equal(evidence.releaseReady, false);
  assert.equal(evidence.selfReviewed, false);

  // w667: this evidence is the sealed v1.4.6 pre-correction snapshot. Its
  // source digest is asserted as historical; the live source digest is pinned
  // in the identity test above and is deliberately different.
  assert.equal(evidence.source.version, HELP_SOURCE.version);
  assert.equal(evidence.source.sha256, 'cda7202db5071dd6d7a1d85980727404ea02d0018ccf98d7cf122b6096a144d2');
  assert.equal(evidence.source.bytes, 607089);
  assert.equal(evidence.source.semanticSourceHash, 'dd7342f607b9070cba8fb2b2e9fd8b2b3943d5df982e830592a76cff62762afa');
  assert.notEqual(evidence.source.sha256, HELP_SHA256);
  assert.equal(evidence.source.sourceStatus, HELP_SOURCE.sourceStatus);
  assert.equal(evidence.source.reviewed, false);

  const counts = evidence.content.counts;
  assert.equal(counts.articles, 30);
  assert.equal(counts.criticalSafety, 18);
  assert.equal(counts.articlesWithVerifiedAt, 0);
  assert.equal(counts.enSections, sectionCount('en'));
  assert.equal(counts.arSections, sectionCount('ar'));
  assert.equal(counts.examples, 60);
  assert.equal(counts.errorCodes, HELP_SOURCE.errorCodes.length);
  assert.equal(counts.flags, HELP_SOURCE.flags.length);
  assert.equal(counts.interactiveEntries, HELP_SOURCE.interactiveEntries.length);
  assert.equal(counts.benchmarkQueries, HELP_SOURCE.benchmark.queries.length);
  assert.equal(counts.inventoryScreens, HELP_SOURCE.inventory.screens.length);
  assert.equal(counts.inventoryActions, HELP_SOURCE.inventory.actions.length);
  assert.equal(evidence.content.externalUrlsInHelpSource, 0);
  assert.equal(evidence.content.reviewQueue.pendingArticles, 30);
  assert.equal(evidence.content.reviewQueue.pendingCriticalArticles, 18);
  assert.deepEqual(evidence.content.reviewQueue.pendingCounts, { articles: 30, criticalArticles: 18 });

  for (const claimed of evidence.content.newArticles) {
    const article = articleById(claimed.id);
    assert.equal(claimed.slug, article.slug);
    assert.equal(claimed.category, article.category);
    assert.equal(claimed.criticalSafety, article.criticalSafety);
    assert.equal(claimed.sourceStatus, article.sourceStatus);
    assert.equal(claimed.verifiedAt, article.verifiedAt);
    assert.equal(claimed.version, article.version);
    assert.deepEqual(claimed.anchors, article.anchors);
    for (const locale of ['en', 'ar']) {
      assert.equal(claimed.sections[locale], article.locales[locale].body.length);
      assert.equal(claimed.titles[locale], article.locales[locale].title);
      for (const term of claimed.searchTerms[locale]) {
        assert.ok(
          article.aliases[locale].includes(term),
          `${claimed.id} ${locale} alias includes w516 search term ${term}`,
        );
      }
    }
  }

  // w667: six of the seven w516 search rows are unchanged. The Arabic
  // "مصدر الإصدار" row keeps total 24, top article, section and deep link, but
  // its score moved 184.2925 -> 185.0705 because the content correction
  // changed corpus document frequencies. The w516 evidence stays the
  // historical value; the current score is pinned here explicitly.
  const w667SearchRows = {
    'en:context quality': { total: 15, topScore: 369.2858 }, // w744 approved-run copy adds one match
    'ar:مصدر الإصدار': { total: 24, topScore: 185.0705 },
    'ar:صحة المشروع': { total: 18, topScore: 198.2604 },
  };
  for (const claimed of evidence.search) {
    const result = searchHelp(HELP_INDEX, claimed.query, { locale: claimed.locale });
    const current = w667SearchRows[`${claimed.locale}:${claimed.query}`] ?? { total: claimed.total, topScore: claimed.topScore };
    assert.equal(result.total, current.total, `w516 search total ${claimed.locale}:${claimed.query}`);
    assert.equal(result.locale, claimed.locale);
    const top = result.results[0];
    assert.equal(top.articleId, claimed.topArticleId);
    assert.equal(top.section.id, claimed.topSection);
    assert.equal(top.score, current.topScore);
    assert.equal(top.deepLink, `${claimed.topArticleId}#${claimed.topSection}`);
  }

  const now = '2026-12-23T00:00:00Z';
  const coverage = checkHelpCoverage(HELP_SOURCE, { now });
  const quality = auditHelpQuality(HELP_SOURCE, { now });
  const review = evidence.reviewState;
  assert.equal(review.reviewed, false);
  assert.equal(review.sourceStatus, HELP_SOURCE.sourceStatus);
  assert.equal(review.pendingCriticalArticles, 18);
  assert.equal(review.pendingArticles, 30);
  assert.equal(review.criticalSafetyArticles, 18);
  assert.equal(review.criticalVerified, 0);
  assert.equal(review.criticalWithIndependentReview, quality.summary.articles.criticalWithIndependentReview);
  assert.equal(review.articlesWithVerifiedAt, 0);
  assert.equal(review.benchmarkReviewed, false);
  assert.equal(review.benchmarkReviewedBy, null);
  assert.equal(review.benchmarkReviewedAt, null);
  assert.equal(review.coverageOk, false);
  assert.equal(review.releaseReady, false);

  const gate = evidence.coverageGate;
  assert.equal(gate.exitCode, 1);
  assert.equal(gate.structuralBlockers, 0);
  assert.equal(gate.coverageFailures, coverage.failures.length);
  assert.deepEqual(gate.coverageByCode, coverage.summary.byCode);
  assert.equal(gate.qualityFindings, quality.findings.length);
  assert.equal(gate.qualityCriticalFindings, quality.criticalFailures.length);
  assert.deepEqual(gate.qualityByCode, quality.summary.byCode);
  assert.equal(gate.independentReview, '0/18');
  assert.equal(gate.benchmark.queries, 262);
  assert.equal(gate.benchmark.top1Percent, 100);
  assert.equal(gate.benchmark.top3Percent, 100);
  assert.equal(gate.benchmark.criticalTop1, 30);
  assert.equal(gate.benchmark.criticalTotal, 30);
  assert.equal(gate.benchmark.reviewed, false);
  assert.equal(gate.screensMapped, '27/27');
  assert.equal(gate.actionsMapped, '80/80');
  assert.equal(gate.structuralOnly.exitCode, 0);
  assert.equal(gate.bundleFailures, 38);
  assert.equal(gate.bundleWarnings, 20);
});

// ---------------------------------------------------------------------------
// 7. Generated bundle + static rebuild parity, in a throw-away temp directory
// ---------------------------------------------------------------------------

test('SW-525 bundle parity — a temp help bundle/static rebuild reproduces w516 artifact hashes and stays unreviewed/RED', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'w525-help-parity-'));
  try {
    const build = spawnSync(
      process.execPath,
      [HELP_BUILDER, '--output', outDir, '--now', '2026-12-23T00:00:00Z'],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120_000 },
    );
    assert.equal(
      build.status,
      0,
      `temp help build exits 0 (stderr: ${(build.stderr || '').slice(0, 600)})`,
    );
    const built = JSON.parse(build.stdout);
    assert.equal(built.ok, true);
    assert.equal(built.source.version, '1.4.6');
    assert.equal(built.source.sha256, HELP_SHA256);
    assert.equal(built.source.sourceHash, helpSourceHash(HELP_SOURCE));
    assert.equal(built.bundle.schema, 'shall.help.bundle.v1');
    assert.equal(built.bundle.version, '1.0.0');
    assert.equal(built.bundle.bytes, 2416313);
    assert.equal(built.bundle.sha256, '334af85842bf5db65636817b9372aaeabaf1f96af46aca4961cc17241bed12f0');
    assert.equal(built.bundle.exportDigest, '31bbe6f79dd8295f28068118d5549163abda88db6b99a4161d84068954bba4f2');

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
    assert.equal(built.review.pendingReview, 18);
    assert.equal(built.review.pendingReviewArticles, 30);
    assert.equal(built.review.selfCertified, false);
    assert.equal(built.review.qualifies, false);
    assert.equal(built.review.status, 'unreviewed');
    assert.equal(built.review.coverageOk, false);
    assert.equal(built.review.coverageStatus, 'red');
    assert.equal(built.review.releaseReady, false);
    assert.equal(built.review.criticalTotal, 18);
    assert.equal(built.review.criticalVerified, 0);
    assert.equal(built.review.criticalUnreviewed, 18);
    assert.equal(built.review.benchmarkReviewed, false);

    assert.deepEqual(built.counts, {
      locales: 2,
      articlesPerLocale: { ar: 30, en: 30 },
      sectionsPerLocale: { ar: 160, en: 160 },
      articleCount: 30,
      localizedArticles: 60,
      errorCodes: 72,
      flags: 20,
      searchDocuments: 60,
      assets: 0,
      screens: 27,
      actions: 80,
      staticPages: 2,
      staticFiles: 3,
    });
    assert.equal(built.static.locales.length, 2);
    assert.equal(built.static.manifestSha256, '3ab4192432f902e36485142220b61e89bf52064af80909cc3eaa2b5fb65e85d8');
    assert.deepEqual(
      built.static.pages.map((page) => page.path).sort(),
      ['help/static/ar/index.html', 'help/static/en/index.html'],
    );

    const verify = spawnSync(process.execPath, [HELP_BUILDER, '--verify', outDir], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 120_000,
    });
    assert.equal(verify.status, 0, `temp help payload verifies (stderr: ${(verify.stderr || '').slice(0, 600)})`);
    const verified = JSON.parse(verify.stdout);
    assert.equal(verified.ok, true);
    assert.deepEqual(verified.problems, []);
    assert.equal(verified.metadata.bundle.sha256, built.bundle.sha256);
    assert.equal(verified.metadata.bundle.exportDigest, built.bundle.exportDigest);
    assert.equal(verified.metadata.source.sha256, HELP_SHA256);

    // Emitted artifacts must be byte-for-byte the w516-temp-build artifacts.
    // w667 live rebuild identity (content correction). The sealed w516 evidence
    // artifact hashes are kept as historical constants below and asserted to
    // differ, so the historical snapshot is neither edited nor overwritten.
    const expectedArtifacts = {
      'help/help-bundle.json': {
        bytes: 2416313,
        sha256: '334af85842bf5db65636817b9372aaeabaf1f96af46aca4961cc17241bed12f0',
      },
      'help/help-package.json': {
        bytes: 5386,
        sha256: 'd0ce6d11221fe19bfc70a297da6a056cd368b34a683d2700c1fedcb3060c2457',
      },
      'help/static/manifest.json': {
        bytes: null,
        sha256: '3ab4192432f902e36485142220b61e89bf52064af80909cc3eaa2b5fb65e85d8',
      },
      'help/static/en/index.html': {
        bytes: 487445,
        sha256: 'abb196ba439432603ddd6795fd632df5f4200698d2b7c66a9fdb75c3409595ba',
      },
      'help/static/ar/index.html': {
        bytes: 610950,
        sha256: 'f440c1316112eb567b976bd990e3af36ad9a3c25109640b61282dc461055f966',
      },
      'docs/help/shall-help.v1.json': {
        bytes: 623098,
        sha256: '5f889b46016038dfd47dfd34f99262653845ce31763bd0e09534fb264ad811e0',
      },
    };
    const w516HistoricalArtifacts = {
      'help/help-bundle.json': '1db373a0376217699389e855183e9ba6d3047412d4fc1d248cca64d3605c4663',
      'help/help-package.json': '1ee68e5004f965052937f1c8bd1451d36d4f46a175814a0742f9eb24f6275560',
      'help/static/manifest.json': '426dc124d66ab031f6957bf5653ddb3dd12dbf03230a62575b9bbad75677ae5c',
      'help/static/en/index.html': '2e2a1c9075a47293c5247fa8ee51bd7396ae3a42d1cddc857b6f7e85920ba406',
      'help/static/ar/index.html': '97aee99e101bd049f0a5bced01a7114d7dcd2c06eecd50af3e81d09d8c972ee6',
      'docs/help/shall-help.v1.json': 'cda7202db5071dd6d7a1d85980727404ea02d0018ccf98d7cf122b6096a144d2',
    };
    for (const [relativePath, expected] of Object.entries(expectedArtifacts)) {
      const payload = readFileSync(join(outDir, relativePath));
      assert.equal(SHA256(payload), expected.sha256, `rebuilt ${relativePath} sha256`);
      if (expected.bytes !== null) {
        assert.equal(payload.length, expected.bytes, `rebuilt ${relativePath} bytes`);
      }
      if (W516_EVIDENCE.bundleBuild.artifactHashes[relativePath]) {
        assert.equal(
          W516_EVIDENCE.bundleBuild.artifactHashes[relativePath],
          w516HistoricalArtifacts[relativePath],
          `w516 evidence artifact hash stays historical for ${relativePath}`,
        );
        assert.notEqual(SHA256(payload), W516_EVIDENCE.bundleBuild.artifactHashes[relativePath], `w667 rebuild hash moved past the w516 snapshot for ${relativePath}`);
      }
    }
    assert.equal(W516_EVIDENCE.bundleBuild.committed, false);
    assert.equal(W516_EVIDENCE.bundleBuild.verifyOk, true);
    assert.deepEqual(W516_EVIDENCE.bundleBuild.validation, built.validation);
    assert.equal(W516_EVIDENCE.bundleBuild.bundle.sha256, w516HistoricalArtifacts['help/help-bundle.json']);
    assert.ok(W516_EVIDENCE.bundleBuild.bundle.exportDigest !== built.bundle.exportDigest);
    assert.equal(W516_EVIDENCE.bundleBuild.static.manifestSha256, w516HistoricalArtifacts['help/static/manifest.json']);
    assert.equal(W516_EVIDENCE.bundleBuild.packageMetadataSha256, w516HistoricalArtifacts['help/help-package.json']);
    assert.equal(W516_EVIDENCE.bundleBuild.packageMetadataBytes, 5386);
    assert.equal(W516_EVIDENCE.bundleBuild.source.sha256, w516HistoricalArtifacts['docs/help/shall-help.v1.json']);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 8. H08 rendered controls after the SW-627 PWR hook wiring: 1039 / 997 / 42

test('SW-627 H08 — the committed H08 inventory matches the refreshed SW-627 snapshot and recomputes 1039 / 997 / 42 (95.96%, RED)', () => {
  assert.equal(H08_INVENTORY_SHA256, '5b275cfa7b6b2caac83e712d1a330fe536998e922514fbd3936b64073de8a48c');
  assert.equal(W500_EVIDENCE.pinnedInputs.h08InventorySha256, H08_INVENTORY_SHA256);
  assert.equal(H08_INVENTORY.ok, true);

  const items = H08_INVENTORY.inventory.items;
  assert.equal(H08_INVENTORY.inventory.controlCount, 1039);
  assert.equal(H08_INVENTORY.inventory.surfaceCount, 79);
  assert.equal(items.length, 1039);

  let withHelpHook = 0;
  let missing = 0;
  for (const item of items) {
    const describedByHelp = Array.isArray(item.ariaDescribedByHelpIds) && item.ariaDescribedByHelpIds.length > 0;
    const derivedKind = item.helpId ? 'data-help-id' : (describedByHelp ? 'aria-describedby' : null);
    assert.equal(item.helpHookKind, derivedKind, `${item.surfaceId} ${item.action} hook kind`);
    if (derivedKind) withHelpHook += 1;
    else missing += 1;
  }
  assert.equal(withHelpHook, 997);
  assert.equal(missing, 42);
  assert.equal(Number(((withHelpHook / items.length) * 100).toFixed(2)), 95.96);

  const counts = H08_INVENTORY.counts;
  assert.equal(counts.totalControls, 1039);
  assert.equal(counts.withHelpHook, 997);
  assert.equal(counts.missingHelpHooks, 42);
  assert.equal(counts.helpHookCoveragePercent, 95.96);
  assert.equal(counts.status, 'RED');
  assert.equal(counts.ok, false);
  assert.equal(counts.helpHookKinds.dataHelpId, 997);
  assert.equal(counts.helpHookKinds.ariaDescribedByToHelp, 0);
  assert.equal(H08_INVENTORY.helpUi.dataHelpIdControls, 997);
  assert.equal(H08_INVENTORY.helpUi.ariaDescribedByHelpControls, 0);
  assert.equal(H08_INVENTORY.checks.questionMarkHelpTriggerCount, 164);

  // w516's content-only snapshot is historical: it predates w527's hooks/triggers.
  const historical = W516_EVIDENCE.h08InventoryUnchanged;
  assert.equal(historical.totalControls, 931);
  assert.equal(historical.withHelpHook, 893);
  assert.equal(historical.missingHelpHooks, 38);
  assert.equal(historical.helpHookCoveragePercent, 95.92);
  assert.equal(historical.status, 'RED');
  assert.equal(historical.questionMarkHelpTriggers, 98);
  assert.equal(W516_EVIDENCE.scope.inventoryControlsUnchanged, true);
});

// 9. SW-525-F1 — Context Quality KPI wording now matches the shipped UI (fixed by w538, v1.4.1)
// ---------------------------------------------------------------------------

test('SW-525-F1 carry-forward (w588, v1.4.2) — Context Quality Help EN+AR matches the shipped observed KPI: label, actual observed count, not observed only when unobserved', () => {
  const article = articleById('context-quality');
  const en = articleText(article, 'en');
  const ar = articleText(article, 'ar');
  const sectionEn = article.locales.en.body.find((section) => section.id === 'current-requirements').text;
  const sectionAr = article.locales.ar.body.find((section) => section.id === 'current-requirements').text;

  assert.ok(CLIENT.includes('data-v7cq-kpi="requirements"'));
  assert.ok(CLIENT.includes('Current requirements observed'));
  assert.ok(CLIENT.includes('requirements.observed === true'));
  assert.ok(CLIENT.includes('} observed`'));
  assert.ok(CLIENT.includes("'not observed'}"));
  assert.equal(CLIENT.includes('Current prompt requirements observed'), false);

  assert.ok(sectionEn.includes('Current requirements observed'));
  assert.ok(sectionEn.includes('actual observed count'));
  assert.ok(sectionEn.includes('for example 3 observed'));
  assert.ok(sectionEn.includes('not observed only when the reader supplies no requirement observation'));
  assert.ok(sectionEn.includes('prompt_requirements'));
  assert.ok(sectionEn.includes('owner-initiated prompt runs'));
  assert.ok(sectionAr.includes('Current requirements observed'));
  assert.ok(sectionAr.includes('not observed'));
  assert.ok(sectionAr.includes('العدد المتشاف فعلاً'));

  for (const text of [en, ar]) {
    assert.equal(text.includes('current prompt requirements observed'), false);
    assert.equal(text.includes('stays at zero'), false);
    assert.equal(text.includes('بيفضل صفر'), false);
    assert.equal(text.includes('currentRequirements is not observed'), false);
  }

  const exEn = article.examples.find((example) => example.locale === 'en').text;
  const exAr = article.examples.find((example) => example.locale === 'ar').text;
  assert.ok(exEn.includes('Current requirements observed'));
  assert.ok(exEn.includes('3 observed'));
  assert.ok(exEn.includes('0 observed'));
  assert.ok(exEn.includes('Only when no observation is supplied does the value read not observed'));
  assert.ok(exAr.includes('Current requirements observed'));
  assert.ok(exAr.includes('3 observed'));
  assert.ok(exAr.includes('not observed'));
});
