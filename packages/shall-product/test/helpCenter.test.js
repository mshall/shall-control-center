// V10 H01/H06/H07/H08 — fixture tests for the pure offline help-center core.
//
// The versioned help JSON is data loaded by this test only. helpCenter.js never
// reads a file, never calls the network and never triggers a described action.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

import * as help from '../src/helpCenter.js';
import {
  HELP_SOURCE_SCHEMA,
  HELP_SEARCH_SCHEMA,
  HELP_COVERAGE_SCHEMA,
  HELP_STATUS_LABELS,
  normalizeText,
  tokenizeText,
  tokenizeWithSpans,
  buildHelpIndex,
  searchHelp,
  getHelpArticle,
  buildHelpDeepLink,
  resolveHelpDeepLink,
  helpForError,
  checkHelpCoverage,
  benchmarkHelp,
} from '../src/helpCenter.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SOURCE_PATH = path.join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const MODULE_PATH = path.join(REPO_ROOT, 'packages/shall-product/src/helpCenter.js');
const SOURCE_TEXT = readFileSync(SOURCE_PATH, 'utf8');
const SOURCE = JSON.parse(SOURCE_TEXT);
const MODULE_TEXT = readFileSync(MODULE_PATH, 'utf8');
const NOW = '2026-12-23T00:00:00Z';

// The account-security article is metadata-only in v1.4.3: its controls are
// documented by contextual helpIds, and the curated help source inventory
// explicitly does not enumerate every shipped control.
const ACTIONLESS_METADATA_ARTICLE_IDS = new Set(['account-security', 'power-recovery']);

const REQUIRED_ARTICLE_IDS = [
  'launch-close-quit',
  'emergency-stop',
  'queue-actions',
  'steer-and-delivery-lifecycle',
  'goals-pause-resume-delete',
  'full-admin-access',
  'models-privacy-budget',
  'plugin-permissions-oauth',
  'workspace-deletion',
  'backup-restore',
  'remote-device-loss',
  'errors-troubleshooting',
  'home-and-chat',
  'code-game-files',
  'knowledge-and-memory',
  'backlog-progress-actions',
  'missions-lifecycle',
  'agents-and-artifacts',
  'automations-and-schedules',
  'plugin-update-rollback',
  'workspace-create',
  'model-discovery',
  'goal-create-verify',
  'release-provenance',
  'context-quality',
  'project-health',
  'workspace-tree',
  'rich-responses',
  'account-security',
  'power-recovery',
];

function indexOfSource(source = SOURCE) {
  return buildHelpIndex(source);
}

function assertTop(index, query, locale, expectedId) {
  const result = searchHelp(index, query, { locale, limit: 5 });
  assert.equal(result.results[0]?.articleId, expectedId, `expected ${expectedId} for ${locale}: ${query} (got ${result.results.map((r) => r.articleId).join(', ')})`);
  return result;
}

// All-good synthetic fixture: only inventory items that the baseline articles
// actually map, and every critical article verified against the baseline.
function makeCoveredSource(source = SOURCE) {
  const clone = structuredClone(source);
  const mappedScreens = new Set(clone.articles.flatMap((article) => article.screens ?? []));
  const mappedActions = new Set(clone.articles.flatMap((article) => article.actions ?? []));
  clone.inventory.screens = clone.inventory.screens.filter((row) => mappedScreens.has(row.id));
  const screenIds = new Set(clone.inventory.screens.map((row) => row.id));
  clone.inventory.actions = clone.inventory.actions.filter((row) => mappedActions.has(row.id) && screenIds.has(row.screenId));
  for (const article of clone.articles) {
    if (article.criticalSafety === true) {
      article.verifiedAt = NOW;
      article.verifiedBaseline = clone.policy.behaviorBaseline;
    }
  }
  return clone;
}

function assertCoverageHas(source, code) {
  const report = checkHelpCoverage(source, { now: NOW });
  assert.equal(report.ok, false, `expected coverage failure ${code}`);
  assert.ok(report.failures.some((failure) => failure.code === code), `expected failure code ${code}; got ${report.failures.map((f) => f.code).join(', ')}`);
  return report;
}

// ---------------------------------------------------------------------------
// Source integrity (H01)
// ---------------------------------------------------------------------------

test('source: versioned bilingual schema covers every required article field', () => {
  assert.equal(SOURCE.schema, HELP_SOURCE_SCHEMA);
  assert.equal(typeof SOURCE.version, 'string');
  assert.ok(/^\d{4}-\d{2}-\d{2}/.test(SOURCE.updatedAt));
  assert.match(SOURCE.sourceStatus, /unreviewed/);
  assert.equal(SOURCE.reviewed, false);
  assert.deepEqual(SOURCE.locales, ['en', 'ar']);
  assert.deepEqual(SOURCE.requiredLocales, ['en', 'ar']);
  assert.equal(SOURCE.defaultLocale, 'en');
  assert.equal(SOURCE.fallbackLocale, 'en');
  assert.equal(SOURCE.articles.length, 30);
  assert.deepEqual(SOURCE.articles.map((article) => article.id).sort(), [...REQUIRED_ARTICLE_IDS].sort());
  for (const label of ['available', 'disabled', 'simulated', 'experimental', 'unavailable']) {
    assert.ok(label in SOURCE.statusLabels, `statusLabels must define ${label}`);
    assert.ok(HELP_STATUS_LABELS.includes(label));
  }
  for (const article of SOURCE.articles) {
    assert.equal(typeof article.id, 'string');
    assert.equal(typeof article.slug, 'string');
    assert.equal(article.slug, article.id);
    assert.equal(typeof article.category, 'string');
    assert.equal(typeof article.criticalSafety, 'boolean');
    assert.equal(typeof article.version, 'string');
    assert.match(article.updatedAt, /^\d{4}-\d{2}-\d{2}/);
    assert.match(article.sourceStatus, /unreviewed/);
    assert.ok(Array.isArray(article.labels) && article.labels.length > 0, `${article.id} needs labels`);
    for (const label of article.labels) assert.ok(HELP_STATUS_LABELS.includes(label), `${article.id} label ${label}`);
    assert.ok(Array.isArray(article.errorCodes));
    assert.ok(Array.isArray(article.screens) && article.screens.length > 0);
    assert.ok(Array.isArray(article.actions) && (article.actions.length > 0 || ACTIONLESS_METADATA_ARTICLE_IDS.has(article.id)), `${article.id} action mapping`);
    assert.ok(Array.isArray(article.anchors) && article.anchors.length > 0);
    for (const locale of SOURCE.requiredLocales) {
      assert.ok(Array.isArray(article.aliases?.[locale]) && article.aliases[locale].length > 0, `${article.id} ${locale} aliases`);
      const content = article.locales?.[locale];
      assert.ok(content, `${article.id} ${locale} content`);
      assert.equal(content.locale, locale);
      assert.ok(typeof content.title === 'string' && content.title.length > 0);
      assert.ok(Array.isArray(content.headings));
      assert.ok(Array.isArray(content.body) && content.body.length > 0);
      assert.equal(content.headings.length, article.anchors.length, `${article.id} ${locale} headings length`);
      assert.deepEqual(content.body.map((section) => section.id), article.anchors, `${article.id} ${locale} anchors`);
      for (const section of content.body) {
        assert.ok(section.id && section.heading && section.text, `${article.id} ${locale} section fields`);
      }
    }
    assert.equal(article.locales.en.body.length, article.locales.ar.body.length, `${article.id} locale section parity`);
  }
  // The status story is honest: Steer is shipped (queued/waiting only), paid categories disabled.
  assert.ok(SOURCE.flags.some((flag) => flag.id === 'steer' && flag.status === 'available'));
  assert.ok(SOURCE.flags.some((flag) => flag.id === 'paid-categories-c-f' && flag.status === 'disabled'));
  const steerArticle = SOURCE.articles.find((article) => article.id === 'steer-and-delivery-lifecycle');
  assert.ok(steerArticle.labels.includes('available'));
  assert.match(steerArticle.locales.en.body[0].text, /Steer is now shipped as a real owner-only action/i);
  assert.match(steerArticle.locales.en.body[0].text, /running.*cannot be steered/i);
  assert.match(steerArticle.locales.ar.body[0].text, /Steer بقى متشحن/);
  // Error codes and flags are wired to real article sections.
  assert.ok(SOURCE.errorCodes.length >= 30);
  for (const entry of SOURCE.errorCodes) {
    const article = SOURCE.articles.find((candidate) => candidate.id === entry.articleId);
    assert.ok(article, `error code ${entry.code} article`);
    assert.ok(article.anchors.includes(entry.anchor), `error code ${entry.code} anchor`);
  }
  for (const flag of SOURCE.flags) {
    assert.ok(HELP_STATUS_LABELS.includes(flag.status), `flag ${flag.id} status`);
    const article = SOURCE.articles.find((candidate) => candidate.id === flag.articleId);
    assert.ok(article);
    if (flag.anchor) assert.ok(article.anchors.includes(flag.anchor));
  }
});

test('source: fixture benchmark has >=50 queries per locale, required named queries, valid expected IDs', () => {
  const queries = SOURCE.benchmark.queries;
  assert.equal(SOURCE.benchmark.reviewed, false);
  assert.equal(SOURCE.benchmark.reviewedBy, null);
  assert.equal(SOURCE.benchmark.reviewedAt, null);
  assert.match(SOURCE.benchmark.status, /provisional/);
  const en = queries.filter((query) => query.locale === 'en');
  const ar = queries.filter((query) => query.locale === 'ar');
  assert.ok(en.length >= 50, `en queries ${en.length}`);
  assert.ok(ar.length >= 50, `ar queries ${ar.length}`);
  assert.equal(new Set(queries.map((query) => query.id)).size, queries.length, 'unique query ids');
  const articleIds = new Set(SOURCE.articles.map((article) => article.id));
  for (const query of queries) {
    assert.ok(query.query && query.locale && Array.isArray(query.expected) && query.expected.length > 0);
    for (const expected of query.expected) assert.ok(articleIds.has(expected), `unknown expected article ${expected}`);
    assert.ok(SOURCE.locales.includes(query.locale));
  }
  const strings = new Set(queries.map((query) => query.query));
  for (const required of [
    'ازاي أوقف الوكيل؟',
    'الفرق بين ستير وكيو',
    'أرجع التعديلات إزاي؟',
    'الموبايل ضاع',
    'ليه الموديل اتغير؟',
    'restore backup',
    'revoke device',
    'queue/revision-conflict',
    'workspace/default-protected',
  ]) {
    assert.ok(strings.has(required), `missing benchmark query: ${required}`);
  }
  const critical = queries.filter((query) => query.critical === true);
  assert.ok(critical.length >= 8);
  assert.ok(critical.some((query) => query.locale === 'en'));
  assert.ok(critical.some((query) => query.locale === 'ar'));
});

test('source: contains no secrets, real user paths, URLs or executable content', () => {
  assert.ok(!/\/Users\//.test(SOURCE_TEXT), 'no real user paths');
  assert.ok(!/\/home\//.test(SOURCE_TEXT));
  assert.ok(!/[A-Za-z]:\\\\Users/.test(SOURCE_TEXT));
  assert.ok(!/https?:\/\//i.test(SOURCE_TEXT), 'no external URLs');
  assert.ok(!/javascript:/i.test(SOURCE_TEXT));
  assert.ok(!/<script/i.test(SOURCE_TEXT));
  assert.ok(!/\bon\w+\s*=/i.test(SOURCE_TEXT));
  assert.ok(!/Bearer\s+[A-Za-z0-9]/i.test(SOURCE_TEXT));
  assert.ok(!/\bghp_[A-Za-z0-9]{10,}/.test(SOURCE_TEXT));
  assert.ok(!/\bsk-[A-Za-z0-9]{10,}/.test(SOURCE_TEXT));
  assert.ok(!/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(SOURCE_TEXT), 'no email addresses');
  assert.ok(!/kiorly/i.test(SOURCE_TEXT), 'no real project name');
  assert.ok(!/BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY/.test(SOURCE_TEXT));
});

// ---------------------------------------------------------------------------
// Normalization (H06)
// ---------------------------------------------------------------------------

test('normalizeText: Arabic diacritics, tatweel, alef/ya/ta-marbuta variants and digits normalize', () => {
  assert.equal(normalizeText('إيــقَافُ الطَّوَارِئ'), normalizeText('ايقاف الطواري'));
  assert.equal(normalizeText('إيقَافُ الطَّوَارِئ'), 'ايقاف الطواري');
  assert.equal(normalizeText('أ إ آ ٱ'), 'ا ا ا ا');
  assert.equal(normalizeText('مستشفى'), 'مستشفي');
  assert.equal(normalizeText('مساحة'), 'مساحه');
  assert.equal(normalizeText('مساحة'), normalizeText('مساحه'));
  assert.equal(normalizeText('٠١٢٣٤٥'), '012345');
  assert.equal(normalizeText('۱۲۳'), '123');
  assert.equal(normalizeText('Café  ÉLÈVE'), 'cafe eleve');
  assert.equal(normalizeText('Queue/Revision-Conflict'), 'queue/revision-conflict');
  assert.deepEqual(tokenizeText('queue/revision-conflict على edge'), ['queue/revision-conflict', 'علي', 'edge']);
  const spans = tokenizeWithSpans('queue/revision-conflict يعمل');
  assert.equal(spans[0].norm, 'queue/revision-conflict');
  assert.deepEqual(spans[0].parts, ['queue', 'revision', 'conflict']);
  assert.equal('queue/revision-conflict يعمل'.slice(spans[0].start, spans[0].end), 'queue/revision-conflict');
});

// ---------------------------------------------------------------------------
// Search quality (H06)
// ---------------------------------------------------------------------------

test('search: the named Arabic and English queries land on the expected article', () => {
  const index = indexOfSource();
  assertTop(index, 'ازاي أوقف الوكيل؟', 'ar', 'emergency-stop');
  assertTop(index, 'الفرق بين ستير وكيو', 'ar', 'steer-and-delivery-lifecycle');
  assertTop(index, 'أرجع التعديلات إزاي؟', 'ar', 'queue-actions');
  assertTop(index, 'الموبايل ضاع', 'ar', 'remote-device-loss');
  assertTop(index, 'ليه الموديل اتغير؟', 'ar', 'models-privacy-budget');
  for (const locale of ['en', 'ar']) {
    assertTop(index, 'restore backup', locale, 'backup-restore');
    assertTop(index, 'revoke device', locale, 'remote-device-loss');
  }
  assertTop(index, 'queue/revision-conflict', 'en', 'queue-actions');
  assertTop(index, 'workspace/default-protected', 'en', 'workspace-deletion');
});

test('search: Arabic spelling variants, diacritics, tatweel and Egyptian phrasing work', () => {
  const index = indexOfSource();
  assertTop(index, 'إيـقاف الطوارئ', 'ar', 'emergency-stop');
  assertTop(index, 'إيقَافُ الطَّوَارِئ', 'ar', 'emergency-stop');
  assertTop(index, 'ازاى اوقف الوكيل', 'ar', 'emergency-stop');
  assertTop(index, 'مساحه الافتراضيه', 'ar', 'workspace-deletion');
  assertTop(index, 'نسخه احتياطيه', 'ar', 'backup-restore');
  assertTop(index, 'المساحه الافتراضيه', 'ar', 'workspace-deletion');
  assertTop(index, 'التحكم عن بعد', 'ar', 'remote-device-loss');
  assertTop(index, 'ازاي اعمل restore backup', 'ar', 'backup-restore');
  assertTop(index, 'اعمل revoke للجهاز', 'ar', 'remote-device-loss');
});

test('search: English and Arabic typos plus synonyms still find the article', () => {
  const index = indexOfSource();
  assertTop(index, 'emergncy stop', 'en', 'emergency-stop');
  assertTop(index, 'revok device', 'en', 'remote-device-loss');
  assertTop(index, 'restrore backup', 'en', 'backup-restore');
  assertTop(index, 'worksapce delete', 'en', 'workspace-deletion');
  assertTop(index, 'revoek devcie', 'en', 'remote-device-loss');
  assertTop(index, 'halt everything', 'en', 'emergency-stop');
  assertTop(index, 'kill switch', 'en', 'emergency-stop');
  assertTop(index, 'lost handset', 'en', 'remote-device-loss');
  assertTop(index, 'remove device', 'en', 'remote-device-loss');
  assertTop(index, 'rollback a deleted queued prompt', 'en', 'queue-actions');
});

test('search: exact identifiers and error codes outrank body-only matches; helpForError maps every code', () => {
  const index = indexOfSource();
  const result = searchHelp(index, 'queue/revision-conflict', { locale: 'en' });
  assert.equal(result.results[0].articleId, 'queue-actions');
  assert.equal(result.results[0].section.id, 'edit');
  assert.equal(result.results[0].deepLink, 'queue-actions#edit');

  for (const entry of SOURCE.errorCodes) {
    for (const locale of ['en', 'ar']) {
      const hit = helpForError(index, entry.code, locale);
      assert.ok(hit, `helpForError ${entry.code} ${locale}`);
      assert.equal(hit.articleId, entry.articleId);
      assert.equal(hit.anchor, entry.anchor);
      assert.equal(hit.deepLink, `${index.articlesIndex.byId.get(entry.articleId).slug}#${entry.anchor}`);
      assert.equal(hit.locale, locale);
      assert.ok(hit.summary && typeof hit.summary === 'string' && hit.summary.length > 0);
      assert.ok(resolveHelpDeepLink(index, hit.deepLink, locale));
    }
  }
  assert.equal(helpForError(index, 'not/a-real-code', 'en'), null);
  assert.equal(helpForError(index, '', 'en'), null);

  // Synthetic title-vs-body ranking: a title match must beat a body-only match.
  const tiny = {
    schema: HELP_SOURCE_SCHEMA,
    version: 't',
    updatedAt: '2026-12-23',
    defaultLocale: 'en',
    fallbackLocale: 'en',
    locales: ['en'],
    requiredLocales: ['en'],
    articles: [
      {
        id: 'body-only', slug: 'body-only', category: 'x', criticalSafety: false, labels: ['available'], version: '1', updatedAt: '2026-12-23', sourceStatus: 'fixture',
        anchors: ['s'], screens: [], actions: [], errorCodes: [], aliases: { en: [] },
        locales: { en: { locale: 'en', title: 'Unrelated heading', headings: ['Only section'], body: [{ id: 's', heading: 'Only section', text: 'The phrase emergency stop appears only in this body text.' }] } },
      },
      {
        id: 'title-match', slug: 'title-match', category: 'x', criticalSafety: false, labels: ['available'], version: '1', updatedAt: '2026-12-23', sourceStatus: 'fixture',
        anchors: ['s'], screens: [], actions: [], errorCodes: [], aliases: { en: [] },
        locales: { en: { locale: 'en', title: 'Emergency stop guide', headings: ['Guide'], body: [{ id: 's', heading: 'Guide', text: 'Nothing else here.' }] } },
      },
    ],
  };
  const tinyIndex = buildHelpIndex(tiny);
  assertTop(tinyIndex, 'emergency stop', 'en', 'title-match');
  assertTop(tinyIndex, 'title-match', 'en', 'title-match');
  assertTop(tinyIndex, 'body-only', 'en', 'body-only');
});

test('search: locale and category filters, top-K limit and no-result recovery', () => {
  const index = indexOfSource();
  const arOnly = searchHelp(index, 'إيقاف الطوارئ', { locale: 'ar', limit: 3 });
  assert.equal(arOnly.locale, 'ar');
  assert.ok(arOnly.results.length <= 3);
  assert.ok(arOnly.results.every((row) => row.locale === 'ar'));
  assert.equal(arOnly.results[0].rank, 1);
  assert.deepEqual(arOnly.results.map((row) => row.rank), arOnly.results.map((_, i) => i + 1));
  for (let i = 1; i < arOnly.results.length; i += 1) assert.ok(arOnly.results[i - 1].score >= arOnly.results[i].score, 'scores sorted');
  assert.ok(arOnly.total >= arOnly.results.length);

  const filtered = searchHelp(index, 'queue', { locale: 'en', category: 'queue-and-goals', limit: 10 });
  assert.ok(filtered.results.length > 0);
  assert.ok(filtered.results.every((row) => row.category === 'queue-and-goals'));
  const filteredAr = searchHelp(index, 'queue', { locale: 'ar', category: 'queue-and-goals', limit: 10 });
  assert.ok(filteredAr.results.every((row) => row.category === 'queue-and-goals'));
  const noneCategory = searchHelp(index, 'queue', { locale: 'en', category: 'does-not-exist' });
  assert.equal(noneCategory.total, 0);
  assert.equal(noneCategory.results.length, 0);
  assert.equal(noneCategory.recovery.relatedTopics.length, 0);

  const limited = searchHelp(index, 'queue', { locale: 'en', limit: 2 });
  assert.equal(limited.results.length, 2);
  assert.ok(limited.total >= 2);

  const nothing = searchHelp(index, 'zzzzqqqq', { locale: 'en' });
  assert.equal(nothing.total, 0);
  assert.ok(nothing.recovery.relatedTopics.length >= 1);
  assert.ok(nothing.recovery.relatedTopics.every((row) => row.deepLink.includes('#')));
  assert.ok(Array.isArray(nothing.recovery.suggestions));

  const suggestion = searchHelp(index, 'emargencee', { locale: 'en' });
  assert.equal(suggestion.total, 0);
  assert.ok(suggestion.recovery.suggestions.some((row) => row.term === 'emargencee' && row.suggestions.includes('emergency')));
});

test('search: snippets and highlights point into original text for English and Arabic', () => {
  const index = indexOfSource();
  const cases = [
    ['en', 'restore backup', 'backup-restore'],
    ['en', 'queue/revision-conflict', 'queue-actions'],
    ['en', 'lost phone', 'remote-device-loss'],
    ['ar', 'الموبايل ضاع', 'remote-device-loss'],
    ['ar', 'إيقاف الطوارئ', 'emergency-stop'],
  ];
  for (const [locale, query, expected] of cases) {
    const result = searchHelp(index, query, { locale, limit: 1 });
    const row = result.results[0];
    assert.equal(row.articleId, expected);
    assert.ok(row.snippet.text.length > 0);
    assert.ok(row.snippet.text.length <= 260, 'snippet is bounded');
    assert.ok(Array.isArray(row.snippet.highlights));
    assert.ok(row.snippet.highlights.length > 0, `expected highlights for ${query}`);
    for (const highlight of row.snippet.highlights) {
      assert.ok(Number.isInteger(highlight.start) && Number.isInteger(highlight.end));
      assert.ok(highlight.start >= 0 && highlight.end > highlight.start && highlight.end <= row.snippet.text.length);
      const span = row.snippet.text.slice(highlight.start, highlight.end);
      assert.ok(span.trim().length > 0);
      assert.ok(/[\p{L}\p{N}]/u.test(normalizeText(span)), 'highlight spans real text');
    }
    // The best highlight for the error-code query is the code itself, not a partial word.
    if (query === 'queue/revision-conflict') {
      const first = row.snippet.highlights[0];
      assert.equal(row.snippet.text.slice(first.start, first.end), 'queue/revision-conflict');
    }
  }
});

test('search: deep links are stable and locale-independent; breadcrumbs resolve', () => {
  const index = indexOfSource();
  for (const article of SOURCE.articles) {
    for (const anchor of article.anchors) {
      const link = buildHelpDeepLink(index, article.id, anchor);
      assert.equal(link, `${article.slug}#${anchor}`);
      assert.equal(buildHelpDeepLink(index, article.slug, anchor), link);
      const resolvedEn = resolveHelpDeepLink(index, link, 'en');
      const resolvedAr = resolveHelpDeepLink(index, link, 'ar');
      assert.equal(resolvedEn.articleId, article.id);
      assert.equal(resolvedEn.anchor, anchor);
      assert.equal(resolvedAr.articleId, article.id);
      assert.equal(resolvedAr.anchor, anchor);
      assert.equal(resolvedEn.deepLink, link);
      assert.equal(resolvedAr.deepLink, link);
    }
    assert.equal(buildHelpDeepLink(index, article.id, 'not-an-anchor'), null);
    assert.equal(buildHelpDeepLink(index, article.id), article.slug);
  }
  assert.equal(buildHelpDeepLink(index, 'not-an-article', 'x'), null);
  assert.equal(resolveHelpDeepLink(index, 'queue-actions#not-an-anchor', 'en'), null);
  assert.equal(resolveHelpDeepLink(index, 'not-an-article#edit', 'en'), null);
  assert.equal(resolveHelpDeepLink(index, '', 'en'), null);

  const en = searchHelp(index, 'queue edit', { locale: 'en', limit: 1 }).results[0];
  const ar = searchHelp(index, 'تعديل طلب في الطابور', { locale: 'ar', limit: 1 }).results[0];
  assert.equal(en.deepLink, ar.deepLink);
  assert.equal(en.breadcrumbs.length, 4);
  assert.equal(en.breadcrumbs[0].label, 'Help Center');
  assert.equal(ar.breadcrumbs[0].label, 'مركز المساعدة');
  assert.equal(en.breadcrumbs.at(-1).deepLink, en.deepLink);
  assert.equal(en.breadcrumbs.at(-2).label, en.title);
  assert.equal(ar.breadcrumbs.at(-1).deepLink, ar.deepLink);

  const article = getHelpArticle(index, 'queue-actions', 'ar');
  assert.equal(article.locale, 'ar');
  assert.equal(article.translationFallback.used, false);
  assert.deepEqual(article.anchors, SOURCE.articles.find((row) => row.id === 'queue-actions').anchors);
  assert.equal(article.aliases.length > 0, true);
});

test('search: locale fallback and missing translation are explicit, never silent', () => {
  const onlyEnglish = structuredClone(SOURCE);
  for (const article of onlyEnglish.articles) delete article.locales.ar;
  const index = buildHelpIndex(onlyEnglish);
  const fallback = searchHelp(index, 'emergency stop', { locale: 'ar' });
  assert.equal(fallback.requestedLocale, 'ar');
  assert.equal(fallback.fallback.used, true);
  assert.equal(fallback.fallback.requestedLocale, 'ar');
  assert.equal(fallback.fallback.resultLocale, 'en');
  assert.equal(fallback.fallback.reason, 'no-results');
  assert.equal(fallback.locale, 'en');
  assert.ok(fallback.results.length > 0);
  assert.ok(fallback.results.every((row) => row.locale === 'en'));

  const noFallback = searchHelp(index, 'emergency stop', { locale: 'ar', localeFallback: false });
  assert.equal(noFallback.fallback.used, false);
  assert.equal(noFallback.total, 0);

  const article = getHelpArticle(index, 'emergency-stop', 'ar');
  assert.equal(article.locale, 'en');
  assert.equal(article.translationFallback.used, true);
  assert.equal(article.translationFallback.requestedLocale, 'ar');
  assert.equal(article.translationFallback.resultLocale, 'en');
  assert.equal(article.translationFallback.reason, 'missing-translation');

  const unsupported = searchHelp(index, 'emergency stop', { locale: 'fr' });
  assert.equal(unsupported.fallback.used, true);
  assert.equal(unsupported.fallback.reason, 'unsupported-locale');
  assert.equal(unsupported.fallback.resultLocale, 'en');
  assert.ok(unsupported.results.length > 0);
});

test('search: deterministic results, no source/index mutation, no external calls or workspace content', () => {
  const before = JSON.stringify(SOURCE);
  const index = indexOfSource();
  const first = searchHelp(index, 'revoke device', { locale: 'ar' });
  const second = searchHelp(index, 'revoke device', { locale: 'ar' });
  assert.deepEqual(first, second);
  const indexAgain = indexOfSource();
  assert.deepEqual(
    searchHelp(indexAgain, 'revoke device', { locale: 'ar' }).results.map((row) => [row.articleId, row.deepLink, row.score]),
    first.results.map((row) => [row.articleId, row.deepLink, row.score]),
  );
  // Determinism across the whole benchmark too.
  const benchA = benchmarkHelp(index, SOURCE.benchmark.queries, { iterations: 1, measureLatency: false });
  const benchB = benchmarkHelp(index, SOURCE.benchmark.queries, { iterations: 1, measureLatency: false });
  assert.deepEqual(benchA.rows, benchB.rows);
  assert.equal(JSON.stringify(SOURCE), before, 'search must not mutate the injected source');

  // Private content in a query never becomes a result or index entry.
  const canary = 'zqxjkvprivcanary9f4b7c';
  const leak = searchHelp(index, canary, { locale: 'en' });
  assert.equal(leak.total, 0);
  assert.ok(!JSON.stringify(leak.results).includes(canary), 'private query content never leaks into results');
  assert.equal(leak.query, canary, 'the submitted query is only echoed back');
  for (const doc of index.docs) {
    assert.ok(!doc.title.includes(canary));
    assert.ok(!doc.sections.some((section) => section.text.includes(canary)));
  }

  // A throwing global fetch proves search never reaches the network.
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('network is forbidden in offline help search'); };
  try {
    const offline = searchHelp(index, 'restore backup', { locale: 'en' });
    assert.ok(offline.results.length > 0);
    assert.equal(checkHelpCoverage(SOURCE, { now: NOW }).ok, false);
    const bench = benchmarkHelp(index, SOURCE.benchmark.queries.slice(0, 3), { iterations: 1, measureLatency: false });
    assert.equal(bench.total, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // The module has no fs/network imports and never reads environment or process state.
  assert.ok(!/from\s+['"]node:/.test(MODULE_TEXT), 'no node builtin imports at all in pure core');
  assert.ok(!/\bimport\s+['"]/.test(MODULE_TEXT), 'no side-effect imports');
  assert.ok(!/\brequire\s*\(/.test(MODULE_TEXT));
  assert.ok(!/\bfetch\s*\(/.test(MODULE_TEXT));
  assert.ok(!/XMLHttpRequest|WebSocket|child_process|process\.env|node:fs|node:net|node:http/.test(MODULE_TEXT));
  assert.ok(!/\beval\s*\(|new Function\s*\(/.test(MODULE_TEXT));
});

test('help never acts: the module exposes only pure query/coverage helpers and returns data', () => {
  const exportNames = Object.keys(help).sort();
  const forbiddenNames = exportNames.filter((name) => /dispatch|execute|invoke|trigger|submit|apply|mutate/i.test(name));
  assert.deepEqual(forbiddenNames, []);
  for (const name of exportNames) {
    const value = help[name];
    assert.ok(typeof value === 'function' || typeof value === 'string' || typeof value === 'object', `${name} export type`);
    assert.notEqual(typeof value, 'symbol');
  }
  const index = indexOfSource();
  const result = searchHelp(index, 'emergency stop', { locale: 'en' });
  assert.ok(!('dispatched' in result));
  for (const row of result.results) {
    const keys = Object.keys(row).sort();
    assert.ok(keys.includes('deepLink') && keys.includes('snippet') && keys.includes('breadcrumbs'));
    for (const key of keys) assert.ok(!/actionUrl|onclick|onpress|command|endpoint|callback/i.test(key), `result exposes no executable field: ${key}`);
  }
  // Article actions are inventory IDs (documentation references) and inventory
  // entries have no callable or route field.
  for (const row of SOURCE.inventory.actions) {
    for (const key of Object.keys(row)) assert.ok(!/handler|url|route|command|callback/i.test(key), `inventory action has no executable field: ${key}`);
  }
  // The source is plain data: no markup or scripts.
  for (const article of SOURCE.articles) {
    for (const locale of ['en', 'ar']) {
      for (const section of article.locales[locale].body) {
        assert.ok(!/<[a-z][\s\S]*>/i.test(section.text), 'no HTML in article body');
      }
    }
  }
});

// ---------------------------------------------------------------------------
// Coverage gate (H08)
// ---------------------------------------------------------------------------

test('coverage: baseline report is honest, deterministic and CI-friendly', () => {
  const report = checkHelpCoverage(SOURCE, { now: NOW });
  assert.equal(report.schema, HELP_COVERAGE_SCHEMA);
  assert.equal(report.ok, false);
  assert.equal(report.asOf, NOW);
  assert.deepEqual(report.summary.articles, { total: 30, critical: 18, fullyLocalized: 30 });
  assert.deepEqual(report.summary.screens, { total: 27, mapped: 27, missing: 0 });
  assert.deepEqual(report.summary.actions, { total: 80, mapped: 80, missing: 0 });
  assert.deepEqual(report.summary.byCode, { 'missing-critical-verification': 18 });
  assert.equal(report.summary.failures, 18);
  assert.equal(report.failures.length, 18);
  assert.ok(report.failures.every((failure) => typeof failure.code === 'string' && typeof failure.message === 'string'));
  // No broken anchors or missing required languages in the baseline source.
  assert.ok(!report.failures.some((failure) => failure.code === 'broken-anchor'));
  assert.ok(!report.failures.some((failure) => failure.code === 'missing-required-locale'));
  assert.ok(!report.failures.some((failure) => failure.code === 'missing-help-mapping'), 'every baseline screen and action now has a bilingual help mapping');
  assert.ok(report.failures.every((failure) => failure.code === 'missing-critical-verification'), 'the only remaining baseline failure is pending independent critical verification');
  assert.equal(JSON.stringify(report), JSON.stringify(checkHelpCoverage(SOURCE, { now: NOW })), 'deterministic report');
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(report)));
  // A later clock does not invent stale failures for articles with no verifiedAt.
  const later = checkHelpCoverage(SOURCE, { now: '2030-01-01T00:00:00Z' });
  assert.deepEqual(later.summary.byCode, { 'missing-critical-verification': 18 });
});

test('coverage: an all-mapped, freshly verified fixture passes', () => {
  const covered = makeCoveredSource();
  const report = checkHelpCoverage(covered, { now: NOW });
  assert.equal(report.ok, true, JSON.stringify(report.failures.slice(0, 5)));
  assert.equal(report.failures.length, 0);
  assert.equal(report.summary.screens.missing, 0);
  assert.equal(report.summary.actions.missing, 0);
  assert.equal(report.summary.articles.fullyLocalized, 30);
});

test('coverage: fails CI on missing mappings, broken anchors, missing locales, stale and unverified critical instructions', () => {
  // 1. Missing help mapping (remove an action from every article that maps it).
  {
    const broken = makeCoveredSource();
    for (const article of broken.articles) article.actions = article.actions.filter((id) => id !== 'queue.edit');
    const report = assertCoverageHas(broken, 'missing-help-mapping');
    assert.ok(report.failures.some((failure) => failure.kind === 'action' && failure.id === 'queue.edit'));
  }
  // 2. Broken error-code anchor.
  {
    const broken = makeCoveredSource();
    broken.errorCodes[0].anchor = 'no-such-anchor';
    const report = assertCoverageHas(broken, 'broken-anchor');
    assert.ok(report.failures.some((failure) => failure.kind === 'error-code' && failure.errorCode === broken.errorCodes[0].code));
  }
  // 3. Broken locale anchor parity (AR section id differs).
  {
    const broken = makeCoveredSource();
    broken.articles.find((article) => article.id === 'queue-actions').locales.ar.body[0].id = 'edit-ar';
    assertCoverageHas(broken, 'broken-anchor');
  }
  // 4. Missing required language.
  {
    const broken = makeCoveredSource();
    delete broken.articles.find((article) => article.id === 'queue-actions').locales.ar;
    const report = assertCoverageHas(broken, 'missing-required-locale');
    assert.ok(report.failures.some((failure) => failure.locale === 'ar' && failure.articleId === 'queue-actions'));
  }
  // 5. Stale critical instruction by age.
  {
    const broken = makeCoveredSource();
    broken.articles.find((article) => article.id === 'queue-actions').verifiedAt = '2025-01-01T00:00:00Z';
    const report = assertCoverageHas(broken, 'stale-critical-instruction');
    assert.ok(report.failures.some((failure) => failure.articleId === 'queue-actions' && failure.reason === 'age'));
  }
  // 6. Stale critical instruction because behavior baseline moved.
  {
    const broken = makeCoveredSource();
    broken.articles.find((article) => article.id === 'queue-actions').verifiedBaseline = 'old-baseline';
    const report = assertCoverageHas(broken, 'stale-critical-instruction');
    assert.ok(report.failures.some((failure) => failure.articleId === 'queue-actions' && failure.reason === 'behavior-baseline'));
  }
  // 7. Critical instruction with no verification date.
  {
    const broken = makeCoveredSource();
    broken.articles.find((article) => article.id === 'queue-actions').verifiedAt = null;
    assertCoverageHas(broken, 'missing-critical-verification');
  }
  // 8. Unknown availability label.
  {
    const broken = makeCoveredSource();
    broken.articles.find((article) => article.id === 'queue-actions').labels.push('super-available');
    assertCoverageHas(broken, 'invalid-status-label');
  }
  // 9. Error-code mapping points at an unknown article.
  {
    const broken = makeCoveredSource();
    broken.errorCodes[0].articleId = 'ghost-article';
    assertCoverageHas(broken, 'missing-article');
  }
  // 10. Action points at an unknown screen.
  {
    const broken = makeCoveredSource();
    broken.inventory.actions.find((row) => row.id === 'queue.edit').screenId = 'ghost-screen';
    assertCoverageHas(broken, 'unknown-screen');
  }
  // 11. Article references an unknown inventory action.
  {
    const broken = makeCoveredSource();
    broken.articles.find((article) => article.id === 'queue-actions').actions.push('ghost.action');
    assertCoverageHas(broken, 'unknown-inventory-item');
  }
  // 12. Duplicate slug.
  {
    const broken = makeCoveredSource();
    broken.articles[1].slug = broken.articles[0].slug;
    assertCoverageHas(broken, 'duplicate-slug');
  }
  // 13. Flag pointing at an unknown anchor.
  {
    const broken = makeCoveredSource();
    broken.flags[0].anchor = 'nope';
    assertCoverageHas(broken, 'broken-anchor');
  }
});

test('coverage: stale threshold is policy driven and accepts an explicit now', () => {
  const covered = makeCoveredSource();
  const fresh = checkHelpCoverage(covered, { now: NOW });
  assert.equal(fresh.ok, true);
  // 121 days after verification is beyond the 120-day policy.
  const aged = checkHelpCoverage(covered, { now: '2027-04-23T00:00:00Z' });
  assert.equal(aged.ok, false);
  assert.ok(aged.failures.some((failure) => failure.code === 'stale-critical-instruction' && failure.reason === 'age'));
  assert.equal(aged.failures.filter((failure) => failure.code === 'stale-critical-instruction').length, 18);
});

// ---------------------------------------------------------------------------
// Provisional benchmark (H07)
// ---------------------------------------------------------------------------

test('benchmark: fixture meets top-3 and critical-top-1 targets, stays unreviewed, measures in-process warm latency', () => {
  const index = indexOfSource();
  const benchmark = benchmarkHelp(index, SOURCE.benchmark.queries, { iterations: 2 });
  assert.equal(benchmark.total, SOURCE.benchmark.queries.length);
  assert.equal(benchmark.provisional, true);
  assert.equal(benchmark.reviewed, false, 'fixture benchmark is not independent review');
  assert.equal(benchmark.reviewer, null);
  assert.equal(benchmark.reviewedAt, null);
  for (const locale of ['en', 'ar']) {
    assert.ok(benchmark.byLocale[locale].total >= 50);
    assert.ok(benchmark.byLocale[locale].top3Rate >= 0.95, `${locale} top3 ${benchmark.byLocale[locale].top3Rate}`);
  }
  assert.equal(benchmark.critical.allTop1Hit, true, 'every critical safety query must be first');
  assert.ok(benchmark.critical.top1Hit === benchmark.critical.total);
  assert.ok(benchmark.top3Rate >= 0.95);
  assert.ok(Array.isArray(benchmark.misses));
  for (const miss of benchmark.misses) {
    assert.ok(miss.id && Array.isArray(miss.expected) && Array.isArray(miss.top));
    assert.equal(miss.critical, false, 'no critical query may be a miss');
  }
  assert.ok(benchmark.latency);
  assert.equal(benchmark.latency.samples, SOURCE.benchmark.queries.length * 2);
  assert.ok(benchmark.latency.p50Ms >= 0 && benchmark.latency.p95Ms >= benchmark.latency.p50Ms);
  assert.ok(benchmark.latency.p95Ms < 200, `in-process warm p95 ${benchmark.latency.p95Ms}ms should be under the 200ms target`);
  assert.match(benchmark.latency.scope, /in-process warm/);
  assert.match(benchmark.latency.scope, /not a packaged/);
  // A caller cannot self-certify review by accident.
  const notReviewed = benchmarkHelp(index, SOURCE.benchmark.queries.slice(0, 2), { measureLatency: false, reviewed: true });
  assert.equal(notReviewed.reviewed, false);
  // Human environment is recorded here only as a fixture-run fact, not a target claim.
  assert.equal(typeof os.platform(), 'string');
});
