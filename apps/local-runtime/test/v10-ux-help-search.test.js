// w667 UX-HELP-SEARCH — keychain-free, deterministic UX help content + scoped
// search + contextual lookup tests (V10 H01/H06/H08 follow-up).
//
// Scope: only the ONE versioned help source (docs/help/shall-help.v1.json),
// the read-only helpRuntime (scoped search + contextual lookup) and the
// existing 101 metadata-only contextual helpIds. No browser, no server process,
// no Keychain, no credentials, no network, no workspace data, no action.
//
// Honest state this file asserts (never claims otherwise): reviewed:false,
// coverage RED (18 missing-critical-verification), 18 critical pending,
// benchmark unreviewed, H08 1039 controls / 997 hooked / 42 missing / 95.96% /
// 164 ? triggers. This slice does not add helpIds, hooks, or review records.
//
// Run:
//   node --test apps/local-runtime/test/v10-ux-help-search.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import {
  buildHelpIndex,
  searchHelp,
  benchmarkHelp,
  checkHelpCoverage,
} from '../../../packages/shall-product/src/helpCenter.js';
import { auditHelpQuality } from '../../../packages/shall-product/src/helpQuality.js';
import {
  createHelpRuntime,
  registerHelpRoutes,
  HELP_RUNTIME_CONTEXT_SCHEMA,
} from '../src/helpRuntime.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const HELP_PATH = join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const H08_PATH = join(REPO_ROOT, 'reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json');
const HELP = JSON.parse(readFileSync(HELP_PATH, 'utf8'));
const HELP_INDEX = buildHelpIndex(HELP);
const H08 = JSON.parse(readFileSync(H08_PATH, 'utf8'));
const NOW = '2026-12-23T00:00:00Z';

const article = (id) => HELP.articles.find((entry) => entry.id === id);
const localeText = (id, locale) => article(id).locales[locale].body.map((section) => section.text).join('\n');
const search = (query, locale, options = {}) => searchHelp(HELP_INDEX, query, { locale, ...options });

// ---------------------------------------------------------------------------
// 1. Content baseline — same identities/counts, corrected UX facts.
// ---------------------------------------------------------------------------

test('UX-01 content identity is unchanged: 30 articles / 18 critical / 160+160 sections / 60 examples / 101 helpIds / 72 codes / 20 flags / 262 queries', () => {
  assert.equal(HELP.schema, 'shall.help.source.v1');
  assert.equal(HELP.version, '1.4.6');
  assert.equal(HELP.updatedAt, '2026-12-23');
  assert.equal(HELP.reviewed, false);
  assert.equal(HELP.sourceStatus, 'baseline-authored-unreviewed');
  assert.equal(HELP.articles.length, 30);
  assert.equal(HELP.articles.filter((entry) => entry.criticalSafety === true).length, 18);
  assert.equal(HELP.articles.reduce((n, entry) => n + entry.locales.en.body.length, 0), 160);
  assert.equal(HELP.articles.reduce((n, entry) => n + entry.locales.ar.body.length, 0), 160);
  assert.equal(HELP.articles.reduce((n, entry) => n + (entry.examples?.length ?? 0), 0), 60);
  assert.equal(HELP.interactiveEntries.length, 101);
  assert.equal(HELP.errorCodes.length, 72);
  assert.equal(HELP.flags.length, 20);
  assert.equal(HELP.benchmark.queries.length, 262);
  assert.equal(/https?:\/\//i.test(JSON.stringify(HELP)), false, 'help source stays offline — no external URL');
});

test('UX-02 workspace-tree no longer claims drag/drop is missing or the tree is English-only; it now states pointer DnD, RTL and themes (EN + AR)', () => {
  const en = localeText('workspace-tree', 'en');
  const ar = localeText('workspace-tree', 'ar');
  for (const stale of [
    'drag-and-drop is not implemented',
    'English-only in this build',
    'no Arabic or RTL tree labels yet',
    'Drag-and-drop is not implemented',
  ]) {
    assert.equal(en.includes(stale), false, `stale EN claim removed: ${stale}`);
  }
  for (const staleAr of ['السحب والإفلات مش متطبّق', 'بالإنجليزي بس في الإصدار ده', 'مفيش تسميات عربية أو RTL للشجرة لسه']) {
    assert.equal(ar.includes(staleAr), false, `stale AR claim removed: ${staleAr}`);
  }
  for (const needle of [
    'drag project, repo, folder and chat rows with the mouse or pen',
    '600 ms',
    'expectedRevision',
    '409 conflict',
    '× Unpin button',
    'dir=rtl',
    'Arabic',
    'High contrast',
    '75–150%',
    'localStorage',
  ]) {
    assert.ok(en.includes(needle), `workspace-tree EN covers ${needle}`);
  }
  for (const needleAr of ['بالماوس أو القلم', 'expectedRevision', '× Unpin', 'dir=rtl', 'High contrast', '75%', 'localStorage']) {
    assert.ok(ar.includes(needleAr), `workspace-tree AR covers ${needleAr}`);
  }
  assert.ok(article('workspace-tree').aliases.en.includes('drag and drop'));
  assert.ok(article('workspace-tree').aliases.ar.includes('سحب وإفلات'));
});

test('UX-03 composer, inline queue tray, synchronized Chat/Code/Game Studio and responsive themes content exists in EN + AR', () => {
  const sendEn = article('home-and-chat').locales.en.body.find((section) => section.id === 'send').text;
  const sendAr = article('home-and-chat').locales.ar.body.find((section) => section.id === 'send').text;
  for (const needle of ['shared by Chat, Code and Game Studio', 'inline queue tray', 'aria-expanded', 'Edit, Send now, Delete with Undo and Steer…', 'never offers Steer', '210 px', 'shall.v3.draft.*']) {
    assert.ok(sendEn.includes(needle), `home-and-chat send EN covers ${needle}`);
  }
  for (const needle of ['Chat و Code و Game Studio', 'طابور الانتظار المدمج', 'Steer…', '210 بكسل', 'shall.v3.draft.*']) {
    assert.ok(sendAr.includes(needle), `home-and-chat send AR covers ${needle}`);
  }
  const codeEn = article('code-game-files').locales.en.body.find((section) => section.id === 'code').text;
  const codeAr = article('code-game-files').locales.ar.body.find((section) => section.id === 'code').text;
  assert.match(codeEn, /three experiences on ONE route/);
  assert.ok(codeEn.includes('shared composer and inline queue tray'));
  assert.ok(codeAr.includes('تلات تجارب على route واحدة'));
  const richEn = article('rich-responses').locales.en.body.find((section) => section.id === 'bidi-accessibility').text;
  for (const needle of ['System, Warm light, Refined dark, Midnight, High contrast', '75–150%', 'stack each table row into a labelled card']) {
    assert.ok(richEn.includes(needle), `rich-responses bidi EN covers ${needle}`);
  }
  assert.ok(article('code-game-files').aliases.en.includes('switch experience'));
  assert.ok(article('queue-actions').aliases.en.includes('inline queue'));
  assert.ok(article('home-and-chat').aliases.en.includes('composer'));
});

test('UX-04 every metadata-only helpId resolves to a real article + anchor in both locales, and the touched flows keep their existing helpIds', () => {
  const byId = new Map(HELP.articles.map((entry) => [entry.id, entry]));
  for (const entry of HELP.interactiveEntries) {
    const target = byId.get(entry.articleId);
    assert.ok(target, `${entry.helpId} article ${entry.articleId} exists`);
    for (const locale of ['en', 'ar']) {
      assert.ok(target.locales[locale].body.some((section) => section.id === entry.anchor), `${entry.helpId} anchor ${entry.anchor} exists in ${locale}`);
      assert.ok(typeof entry.accessibleName?.[locale] === 'string' && entry.accessibleName[locale].length > 0, `${entry.helpId} has ${locale} accessibleName`);
    }
    assert.equal(entry.readOnly, true);
    assert.equal(entry.noAction, true);
  }
  const idsFor = (articleId) => HELP.interactiveEntries.filter((entry) => entry.articleId === articleId).map((entry) => entry.helpId);
  assert.deepEqual(idsFor('workspace-tree'), ['workspace.tree', 'workspace.tree.smart-views', 'workspace.tree.archive', 'workspace.tree.restore', 'workspace.tree.move']);
  assert.ok(idsFor('rich-responses').includes('rich.response.tables'));
  assert.ok(idsFor('steer-and-delivery-lifecycle').includes('chat.steer'));
  for (const id of ['chat.steer.disabled', 'queue.edit', 'queue.delete', 'queue.send-now', 'queue.cancel']) {
    assert.ok(HELP.interactiveEntries.some((entry) => entry.helpId === id), `${id} helpId exists`);
  }
});

// ---------------------------------------------------------------------------
// 2. Bilingual deterministic search for the newly documented flows.
// ---------------------------------------------------------------------------

test('UX-05 EN + AR search finds the guide for drag/drop, pins, themes, text size, language, composer, queue, Steer, responsive tables', () => {
  const rows = [
    ['en', 'drag and drop workspace tree', 'workspace-tree'],
    ['en', 'pin reorder unpin', 'workspace-tree'],
    ['en', 'theme dark mode high contrast', 'workspace-tree'],
    ['en', 'font size text size', 'workspace-tree'],
    ['en', 'language arabic rtl', 'workspace-tree'],
    ['en', 'inline queue tray composer', 'queue-actions'],
    ['en', 'shared composer chat code game studio', 'code-game-files'],
    ['en', 'steer a queued prompt', 'steer-and-delivery-lifecycle'],
    ['en', 'responsive table rtl', 'rich-responses'],
    ['ar', 'سحب وإفلات', 'workspace-tree'],
    ['ar', 'ترتيب المثبتات وإلغاء التثبيت', 'workspace-tree'],
    ['ar', 'ثيم الوضع الداكن', 'workspace-tree'],
    ['ar', 'حجم الخط', 'workspace-tree'],
    ['ar', 'اللغة العربية والاتجاه', 'workspace-tree'],
    ['ar', 'طابور الانتظار المدمج', 'queue-actions'],
    ['ar', 'الكومبوزر المشترك', 'code-game-files'],
    ['ar', 'تبديل تجربة Chat وCode', 'code-game-files'],
    ['ar', 'ردود غنية RTL', 'rich-responses'],
  ];
  for (const [locale, query, expected] of rows) {
    const result = search(query, locale);
    assert.ok(result.total > 0, `${locale} "${query}" has results`);
    assert.equal(result.results[0].articleId, expected, `${locale} "${query}" top article`);
    assert.equal(result.fallback.used, false, `${locale} "${query}" no locale fallback`);
    assert.ok(result.results[0].deepLink.includes('#'), `${locale} "${query}" carries a deep link`);
    assert.deepEqual(search(query, locale), result, `${locale} "${query}" is deterministic`);
  }
});

test('UX-06 benchmark stays 262/262 top-1 (unreviewed) after the content correction', () => {
  const benchmark = benchmarkHelp(HELP_INDEX, HELP.benchmark.queries);
  assert.equal(benchmark.reviewed, false);
  assert.equal(benchmark.total, 262);
  assert.equal(benchmark.top1Hit, 262);
  assert.equal(benchmark.top3Hit, 262);
  assert.equal(benchmark.critical.total, 30);
  assert.equal(benchmark.critical.top1Hit, 30);
  assert.equal(benchmark.critical.allTop1Hit, true);
});

// ---------------------------------------------------------------------------
// 3. Runtime scoped search (read-only, same cached index).
// ---------------------------------------------------------------------------

test('UX-07 runtime scoped search: screen / helpId / articleId / anchor narrow the corpus without re-ranking; scopes AND together', () => {
  const runtime = createHelpRuntime();
  const themeScoped = runtime.search({ q: 'theme', locale: 'en', screen: 'workspaces' });
  assert.deepEqual(themeScoped.scope.articleIds, ['workspace-deletion', 'workspace-create', 'workspace-tree']);
  assert.equal(themeScoped.scope.screen, 'workspaces');
  assert.equal(themeScoped.scope.articleCount, 3);
  assert.ok(themeScoped.total > 0 && themeScoped.total <= 3);
  assert.ok(themeScoped.results.every((row) => themeScoped.scope.articleIds.includes(row.articleId)));
  assert.equal(themeScoped.results[0].articleId, 'workspace-tree');

  // Scope filters, never re-ranks: scoped results are the unscoped results
  // restricted to the scoped article ids, in the same order with the same scores.
  const wide = runtime.search({ q: 'theme', locale: 'en', limit: 50 });
  const allowed = new Set(themeScoped.scope.articleIds);
  const restricted = wide.results.filter((row) => allowed.has(row.articleId));
  assert.deepEqual(themeScoped.results.map((row) => ({ id: row.articleId, slug: row.slug, score: row.score })), restricted.map((row) => ({ id: row.articleId, slug: row.slug, score: row.score })));
  assert.equal(themeScoped.total, restricted.length);

  const byHelpId = runtime.search({ q: 'table', locale: 'en', helpId: 'rich.response.tables' });
  assert.deepEqual(byHelpId.scope.articleIds, ['rich-responses']);
  assert.equal(byHelpId.results[0].articleId, 'rich-responses');
  const byArticle = runtime.search({ q: 'queue', locale: 'en', articleId: 'home-and-chat' });
  assert.deepEqual(byArticle.scope.articleIds, ['home-and-chat']);
  assert.ok(byArticle.results.every((row) => row.articleId === 'home-and-chat'));
  const byAnchor = runtime.search({ q: 'rtl', locale: 'en', anchor: 'bidi-accessibility' });
  assert.deepEqual(byAnchor.scope.articleIds, ['rich-responses']);
  assert.equal(byAnchor.results[0].section.id, 'bidi-accessibility');

  // AND semantics: a screen and a helpId that do not overlap match nothing.
  const conflict = runtime.search({ q: 'theme', locale: 'en', screen: 'workspaces', helpId: 'rich.response.tables' });
  assert.equal(conflict.total, 0);
  assert.deepEqual(conflict.results, []);
  assert.deepEqual(conflict.scope.articleIds, []);

  // Unknown scope values match nothing (never the whole corpus).
  const unknown = runtime.search({ q: 'theme', locale: 'en', screen: 'no-such-screen' });
  assert.equal(unknown.total, 0);
  assert.deepEqual(unknown.scope.articleIds, []);

  // No scope => no `scope` field, byte-identical to pure searchHelp.
  const plain = runtime.search({ q: 'theme', locale: 'en' });
  assert.equal('scope' in plain, false);
  assert.deepEqual(plain, searchHelp(HELP_INDEX, 'theme', { locale: 'en' }));
});

// ---------------------------------------------------------------------------
// 4. Runtime contextual lookup over interactiveEntries helpIds.
// ---------------------------------------------------------------------------

test('UX-08 runtime.context: helpId / screen / articleId / anchor lookup is deterministic, offline and honest', () => {
  const runtime = createHelpRuntime();

  const steerEn = runtime.context({ helpId: 'chat.steer', locale: 'en' });
  assert.equal(steerEn.schema, HELP_RUNTIME_CONTEXT_SCHEMA);
  assert.equal(steerEn.total, 1);
  assert.equal(steerEn.matches[0].helpId, 'chat.steer');
  assert.equal(steerEn.matches[0].articleId, 'steer-and-delivery-lifecycle');
  assert.equal(steerEn.matches[0].anchor, 'steer-vs-queue');
  assert.equal(steerEn.matches[0].deepLink, 'steer-and-delivery-lifecycle#steer-vs-queue');
  assert.ok(steerEn.matches[0].title.includes('Steer'));
  assert.ok(steerEn.matches[0].section.heading.length > 0 && steerEn.matches[0].section.text.length > 0);
  assert.equal(steerEn.matches[0].readOnly, true);
  assert.equal(steerEn.matches[0].noAction, true);

  const steerAr = runtime.context({ helpId: 'chat.steer', locale: 'ar' });
  assert.equal(steerAr.total, 1);
  assert.equal(steerAr.locale, 'ar');
  assert.notEqual(steerAr.matches[0].title, steerEn.matches[0].title, 'Arabic title is localized');
  assert.equal(steerAr.matches[0].deepLink, steerEn.matches[0].deepLink, 'deep links stay locale-independent');

  const byScreen = runtime.context({ screen: 'settings', locale: 'en' });
  assert.equal(byScreen.total, 33);
  assert.equal(byScreen.articles.length, 14);
  assert.ok(byScreen.matches.every((row) => byScreen.articles.some((entry) => entry.articleId === row.articleId)));
  assert.deepEqual(byScreen, runtime.context({ screen: 'settings', locale: 'en' }), 'repeated lookups are deterministic');

  const byArticle = runtime.context({ articleId: 'home-and-chat', locale: 'en' });
  assert.deepEqual(byArticle.matches.map((row) => row.helpId), ['surface.chat', 'queue.cancel']);
  const byAnchor = runtime.context({ anchor: 'bidi-accessibility', locale: 'en' });
  assert.deepEqual(byAnchor.matches.map((row) => row.helpId), ['rich.response.bidi']);

  // Unknown/no filters never widen to the whole corpus.
  assert.equal(runtime.context({ helpId: 'no-such-help-id' }).total, 0);
  assert.equal(runtime.context({ screen: 'no-such-screen' }).total, 0);
  assert.equal(runtime.context({}).total, 0);
  assert.deepEqual(runtime.context({}).matches, []);

  // Unsupported locale is explicit, not silent.
  const fr = runtime.context({ helpId: 'chat.steer', locale: 'fr' });
  assert.equal(fr.locale, 'en');
  assert.equal(fr.fallback.used, true);
  assert.equal(fr.fallback.reason, 'unsupported-locale');
});

// ---------------------------------------------------------------------------
// 5. HTTP surface: additive GET-only routes on the same runtime.
// ---------------------------------------------------------------------------

test('UX-09 HTTP: scoped /api/v1/help/search and GET-only /api/v1/help/context work without auth changes, no writes', async () => {
  const runtime = createHelpRuntime();
  const app = new Hono();
  registerHelpRoutes(app, runtime);

  const scopedRes = await app.request('http://localhost/api/v1/help/search?q=theme&locale=en&screen=workspaces');
  assert.equal(scopedRes.status, 200);
  assert.equal(scopedRes.headers.get('cache-control'), 'no-store');
  const scoped = await scopedRes.json();
  assert.equal(scoped.scope.screen, 'workspaces');
  assert.deepEqual(scoped.scope.articleIds, ['workspace-deletion', 'workspace-create', 'workspace-tree']);
  assert.ok(scoped.total > 0);
  assert.equal(scoped.meta.readOnly, true);

  const ctxRes = await app.request('http://localhost/api/v1/help/context?helpId=chat.steer&locale=ar');
  assert.equal(ctxRes.status, 200);
  const ctx = await ctxRes.json();
  assert.equal(ctx.schema, HELP_RUNTIME_CONTEXT_SCHEMA);
  assert.equal(ctx.total, 1);
  assert.equal(ctx.locale, 'ar');
  assert.equal(ctx.meta.noAction, true);

  const emptyRes = await app.request('http://localhost/api/v1/help/context');
  assert.equal(emptyRes.status, 200);
  assert.equal((await emptyRes.json()).total, 0);

  const unknownRes = await app.request('http://localhost/api/v1/help/search?q=theme&screen=nope&locale=en');
  assert.equal(unknownRes.status, 200);
  assert.equal((await unknownRes.json()).total, 0);

  const index = await (await app.request('http://localhost/api/v1/help')).json();
  assert.ok(index.routes.some((route) => route.path.startsWith('/api/v1/help/context') && route.method === 'GET'));
  assert.ok(index.routes.some((route) => route.path.includes('/api/v1/help/search') && route.path.includes('screen=')));
  assert.ok(runtime.getStatus().routes.some((route) => route.path.startsWith('/api/v1/help/context')));

  // No write verb is registered for the new route.
  const post = await app.request('http://localhost/api/v1/help/context', { method: 'POST' });
  assert.equal(post.status, 404);
});

// ---------------------------------------------------------------------------
// 6. Honesty: Help stays RED / unreviewed; H08 unchanged.
// ---------------------------------------------------------------------------

test('UX-10 honesty — reviewed:false, 18 critical pending, 0 verified, benchmark unreviewed, H08 1039/997/42/95.96%/164 unchanged', () => {
  assert.equal(HELP.reviewed, false);
  assert.equal(HELP.reviewQueue.reviewed, false);
  assert.equal(HELP.reviewQueue.status, 'pending-independent-review');
  assert.equal(HELP.reviewQueue.pendingArticles.length, 30);
  assert.equal(HELP.reviewQueue.pendingCriticalArticles.length, 18);
  assert.deepEqual(HELP.reviewQueue.pendingCounts, { articles: 30, criticalArticles: 18 });
  assert.equal(HELP.articles.filter((entry) => entry.verifiedAt !== null).length, 0);
  assert.equal(HELP.articles.filter((entry) => entry.verifiedBaseline !== null).length, 0);
  assert.equal(HELP.benchmark.reviewed, false);
  assert.equal(HELP.benchmark.reviewedBy, null);
  assert.equal(HELP.benchmark.reviewedAt, null);

  const coverage = checkHelpCoverage(HELP, { now: NOW });
  assert.equal(coverage.ok, false);
  assert.equal(coverage.summary.failures, 18);
  assert.deepEqual(coverage.summary.byCode, { 'missing-critical-verification': 18 });
  assert.deepEqual(coverage.summary.articles, { total: 30, critical: 18, fullyLocalized: 30 });

  const quality = auditHelpQuality(HELP, { now: NOW });
  assert.equal(quality.ok, false);
  assert.equal(quality.findings.length, 37);
  assert.deepEqual(quality.summary.byCode, {
    'missing-critical-verification': 18,
    'critical-review-missing': 18,
    'benchmark-unreviewed': 1,
  });

  assert.equal(H08.inventory.controlCount, 1039);
  assert.equal(H08.counts.totalControls, 1039);
  assert.equal(H08.counts.withHelpHook, 997);
  assert.equal(H08.counts.missingHelpHooks, 42);
  assert.equal(H08.counts.helpHookCoveragePercent, 95.96);
  assert.equal(H08.counts.status, 'RED');
  assert.equal(H08.counts.ok, false);
  assert.equal(H08.helpUi.questionMarkTriggerCount, 164);
  assert.equal(H08.helpUi.questionMarkHelpTriggers.length, 164);
});
