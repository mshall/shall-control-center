// V10 H01/H04/H05 — pure headless Help Center / contextual-help UI controller tests.
//
// Fixtures only: the versioned help JSON is read here and injected into
// helpCenter.buildHelpIndex. helpUiController.js itself never reads a file,
// never calls the network, never reads a clock or random source and has no
// action port.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { buildHelpIndex, searchHelp } from '../src/helpCenter.js';
import {
  createHelpUiController,
  createHelpSearchAdapter,
  resolveHelpUiLocale,
  helpUiDirection,
  buildHelpUiNavigation,
  HelpUiError,
  HELP_UI_SCHEMA,
  HELP_UI_VERSION,
  HELP_UI_CAPABILITIES,
  HELP_UI_SNAPSHOT_KEYS,
  HELP_UI_DEFAULT_FILTERS,
  HELP_UI_MAX_SEARCH_LIMIT,
  HELP_UI_DEFAULT_OPEN_SHORTCUT,
} from '../src/helpUiController.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SOURCE_PATH = path.join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const MODULE_PATH = path.join(REPO_ROOT, 'packages/shall-product/src/helpUiController.js');
const SOURCE_TEXT = readFileSync(SOURCE_PATH, 'utf8');
const SOURCE = JSON.parse(SOURCE_TEXT);
const MODULE_TEXT = readFileSync(MODULE_PATH, 'utf8');
const INDEX = buildHelpIndex(SOURCE);
const CATEGORY_ORDER = Object.keys(SOURCE.categories);

function makeController(overrides = {}) {
  const { index = INDEX, ...rest } = overrides;
  const searchAdapter = rest.searchAdapter ?? createHelpSearchAdapter(index);
  return createHelpUiController({ index, searchAdapter, ...rest });
}

function assertHelpUiError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof HelpUiError, `expected HelpUiError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    return true;
  });
}

function draftSnapshot() {
  return {
    conversation: [{ id: 'turn-1', role: 'user', text: 'keep this conversation' }],
    draft: { text: 'half-written prompt', attachments: ['worktree-diff.txt'] },
    selection: { start: 4, end: 19, text: 'written prompt' },
    scroll: { container: 'chat-scroll', top: 480, anchorMessageId: 'turn-1' },
  };
}

function contextualAnswer(overrides = {}) {
  return {
    ok: true,
    schema: 'shall.contextualHelp.answer.v1',
    version: 1,
    helpId: 'queue.send-now',
    kind: 'control',
    tier: 'consequential',
    topic: 'queue-action',
    state: 'enabled',
    stage: null,
    title: 'Send now',
    plainAnswer: 'Send now hands the queued prompt to the active agent immediately.',
    sections: {
      what: 'What it does',
      when: 'When to use it',
      how: 'How it works',
      prerequisites: 'None',
      scope: 'This workspace',
      dataDestination: 'Local runtime only',
      cost: 'No additional cost',
      effect: 'Starts the queued prompt now',
      success: 'The prompt starts running',
      undo: 'Cancel the running task',
      recovery: 'Retry from the queue',
      irreversibility: 'Reversible by cancel',
    },
    examples: [{ title: 'Synthetic example', body: 'Queue a harmless prompt and press Send now.' }],
    articleRef: {
      source: 'shall.help.source.v1',
      articleId: 'queue-actions',
      slug: 'queue-actions',
      anchor: 'send-now',
      locale: 'en',
      fallbackUsed: false,
    },
    articleAnchor: 'queue-actions#send-now',
    deepLink: 'help://article/queue-actions?lang=en#send-now',
    locale: 'en',
    requestedLocale: 'en',
    direction: 'ltr',
    fallbackUsed: false,
    fallbackReason: null,
    fallbackChain: ['en'],
    availableLocales: ['en', 'ar'],
    translationFallback: null,
    fallbackNotice: null,
    capabilities: { ...HELP_UI_CAPABILITIES },
    actionTaken: 'none',
    sideEffects: 'none',
    a11y: {
      keyboard: { focusOnOpen: 'help-title-queue.send-now', returnFocusTo: 'help-trigger-queue.send-now', escapeCloses: true },
      panel: { focusOnOpen: 'help-title-queue.send-now', liveRegion: 'polite' },
    },
    presentation: { placement: 'inline', showBeforeConfirm: true, consequenceSections: ['effect', 'undo'], groupRoutineWhenClear: false },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Initial state, grouping, capabilities
// ---------------------------------------------------------------------------

test('initial state is closed, frozen and read-only with approved grouped navigation and shortcut descriptors', () => {
  const controller = makeController();
  const state = controller.getState();

  assert.equal(state.schema, HELP_UI_SCHEMA);
  assert.equal(state.version, HELP_UI_VERSION);
  assert.equal(state.status, 'closed');
  assert.equal(state.open, false);
  assert.equal(state.mode, null);
  assert.equal(state.view, null);
  assert.equal(state.revision, 0);
  assert.equal(state.article, null);
  assert.equal(state.active, null);
  assert.equal(state.search.status, 'idle');
  assert.equal(state.canGoBack, false);
  assert.equal(state.contextual, null);
  assert.equal(state.error, null);

  assert.ok(Object.isFrozen(state));
  assert.ok(Object.isFrozen(state.navigation));
  assert.ok(Object.isFrozen(state.navigation.groups));
  assert.ok(Object.isFrozen(state.shortcuts));
  assert.ok(Object.isFrozen(state.capabilities));

  for (const flag of [
    'readOnly', 'noAction', 'invokesDescribedAction', 'submitsPrompts', 'writes', 'mutates',
    'network', 'dispatches', 'changesPermissions', 'opensUi',
  ]) {
    assert.ok(typeof state.capabilities[flag] === 'boolean');
  }
  assert.equal(state.capabilities.readOnly, true);
  assert.equal(state.capabilities.noAction, true);
  assert.equal(state.capabilities.invokesDescribedAction, false);
  assert.equal(state.capabilities.submitsPrompts, false);
  assert.equal(state.capabilities.writes, false);
  assert.equal(state.capabilities.mutates, false);
  assert.equal(state.capabilities.network, false);
  assert.equal(state.capabilities.dispatches, false);
  assert.equal(state.capabilities.changesPermissions, false);
  assert.equal(state.capabilities.opensUi, false);
  assert.equal(state.capabilities.actionTaken, 'none');
  assert.equal(state.capabilities.sideEffects, 'none');
  assert.deepEqual(HELP_UI_CAPABILITIES, state.capabilities);

  // Grouped navigation uses the approved source categories, in source order.
  assert.deepEqual(state.navigation.groups.map((group) => group.id), CATEGORY_ORDER);
  assert.equal(state.navigation.articleCount, SOURCE.articles.length);
  let counted = 0;
  for (const group of state.navigation.groups) {
    assert.equal(group.label, SOURCE.categories[group.id].en);
    assert.equal(group.articleCount, group.articles.length);
    assert.equal(group.translationFallbackUsed, false);
    assert.ok(group.articles.length > 0);
    for (const article of group.articles) {
      const sourceArticle = SOURCE.articles.find((entry) => entry.id === article.articleId);
      assert.ok(sourceArticle, `navigation article ${article.articleId} exists in source`);
      assert.equal(sourceArticle.category, group.id);
      assert.equal(article.title, sourceArticle.locales.en.title);
      assert.equal(article.slug, sourceArticle.slug);
    }
    counted += group.articleCount;
  }
  assert.equal(counted, SOURCE.articles.length);
  for (const group of state.navigation.groups) {
    const expected = SOURCE.articles.filter((article) => article.category === group.id).map((article) => article.id);
    assert.deepEqual(group.articles.map((article) => article.articleId), expected, 'category members keep source order');
  }
  const navIds = state.navigation.groups.flatMap((group) => group.articles.map((article) => article.articleId)).sort();
  assert.deepEqual(navIds, SOURCE.articles.map((article) => article.id).sort());
  assert.equal(state.navigation.title, SOURCE.uiText.helpCenter.en);
  assert.equal(state.navigation.direction, 'ltr');

  // Command-palette and configurable F1 shortcut descriptors are data only.
  const keyboard = state.shortcuts.find((entry) => entry.id === 'help.open.keyboard');
  assert.equal(keyboard.command, 'help.open');
  assert.equal(keyboard.trigger, 'keyboard');
  assert.equal(keyboard.key, 'F1');
  assert.deepEqual(keyboard.modifiers, []);
  assert.equal(keyboard.scope, 'global');
  assert.equal(keyboard.configurable, true);
  assert.equal(keyboard.label, 'Open Help Center');
  const palette = state.shortcuts.find((entry) => entry.id === 'help.open.palette');
  assert.equal(palette.trigger, 'command-palette');
  assert.equal(palette.command, 'help.open');
  assert.equal(palette.paletteCommand, 'help');
  assert.ok(palette.keywords.includes('help'));
  assert.ok(palette.keywords.includes('help center'));
  const escape = state.shortcuts.find((entry) => entry.id === 'help.close.escape');
  assert.equal(escape.key, 'Escape');
  assert.equal(escape.command, 'help.close');
  assert.equal(escape.scope, 'help-open');
  assert.equal(state.shortcuts.length, 3);

  // No action ports are exposed at all.
  assert.ok(Object.isFrozen(controller));
  assert.equal(typeof controller.dispatch, 'undefined');
  assert.equal(typeof controller.executeAction, 'undefined');
  assert.equal(typeof controller.confirmAction, 'undefined');
  assert.equal(typeof controller.invoke, 'undefined');
  assert.equal(controller.getState(), state);

  // A frozen state cannot be edited in place.
  assert.throws(() => { state.status = 'open'; }, TypeError);
  assert.equal(controller.getState().status, 'closed');
});

// ---------------------------------------------------------------------------
// Open / close / Escape / focus return / aria-live
// ---------------------------------------------------------------------------

test('openHelpCenter announces politely and Escape closes returning focus to the opener with aria-live metadata', () => {
  const controller = makeController();
  let state = controller.openHelpCenter({ opener: { elementId: 'help-launcher', helpId: 'help-center' } });
  assert.equal(state.status, 'open');
  assert.equal(state.open, true);
  assert.equal(state.mode, 'help-center');
  assert.equal(state.view, 'home');
  assert.equal(state.revision, 1);
  assert.equal(state.focus.shouldFocus, true);
  assert.equal(state.focus.reason, 'opened');
  assert.equal(state.focus.targetId, 'help-center-title');
  assert.equal(state.focus.target.id, 'help-center-title');
  assert.deepEqual(state.announcement, {
    politeness: 'polite',
    role: 'status',
    atomic: true,
    text: 'Help Center opened.',
    locale: 'en',
  });

  const escaped = controller.pressEscape();
  assert.equal(escaped.status, 'closed');
  assert.equal(escaped.open, false);
  assert.equal(escaped.mode, null);
  assert.equal(escaped.view, null);
  assert.equal(escaped.contextual, null);
  assert.equal(escaped.error, null);
  assert.equal(escaped.restored, null);
  assert.deepEqual(escaped.backStack, []);
  assert.equal(escaped.canGoBack, false);
  assert.equal(escaped.focus.shouldFocus, true);
  assert.equal(escaped.focus.reason, 'escape');
  assert.equal(escaped.focus.targetId, 'help-launcher');
  assert.deepEqual(escaped.focus.target, { elementId: 'help-launcher', helpId: 'help-center' });
  assert.equal(escaped.focus.returned, true);
  assert.equal(escaped.announcement.politeness, 'polite');
  assert.equal(escaped.announcement.role, 'status');
  assert.equal(escaped.announcement.atomic, true);
  assert.match(escaped.announcement.text, /closed/i);

  // No-op transitions are idempotent.
  assert.equal(controller.pressEscape(), escaped);
  assert.equal(controller.close(), escaped);

  // Without an opener there is no fabricated focus target.
  const controller2 = makeController();
  controller2.openHelpCenter();
  const closed = controller2.close();
  assert.equal(closed.status, 'closed');
  assert.equal(closed.focus.targetId, null);
  assert.equal(closed.focus.returned, false);
  assert.equal(closed.focus.reason, 'closed');
});

// ---------------------------------------------------------------------------
// Search via the injected adapter, filters, recovery, failures
// ---------------------------------------------------------------------------

test('search uses only the injected adapter and carries query, filters, results, snippets and back history', () => {
  const requests = [];
  const adapter = {
    search(request) {
      requests.push(structuredClone(request));
      return searchHelp(INDEX, request.query, {
        locale: request.locale,
        category: request.category ?? undefined,
        limit: request.limit,
      });
    },
  };
  const controller = makeController({ searchAdapter: adapter });
  controller.openHelpCenter();
  let state = controller.search('queue', { category: 'queue-and-goals', limit: 2 });

  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0], { query: 'queue', locale: 'en', category: 'queue-and-goals', limit: 2 });
  assert.equal(state.view, 'search');
  assert.equal(state.mode, 'help-center');
  assert.equal(state.search.status, 'results');
  assert.equal(state.search.query, 'queue');
  assert.deepEqual(state.search.filters, { category: 'queue-and-goals', limit: 2 });
  assert.equal(state.search.locale, 'en');
  assert.ok(state.search.total >= state.search.results.length);
  assert.ok(state.search.results.length > 0 && state.search.results.length <= 2);
  for (const result of state.search.results) {
    assert.equal(result.category, 'queue-and-goals');
    assert.equal(typeof result.articleId, 'string');
    assert.equal(typeof result.deepLink, 'string');
    assert.equal(typeof result.snippet.text, 'string');
    assert.ok(Array.isArray(result.snippet.highlights));
    assert.ok(Array.isArray(result.breadcrumbs));
  }
  assert.equal(state.error, null);
  assert.equal(state.announcement.role, 'status');
  assert.match(state.announcement.text, /result/);
  assert.deepEqual(state.backStack, [{ kind: 'home' }]);
  assert.equal(state.canGoBack, true);
  assert.ok(Object.isFrozen(state.search));
  assert.ok(Object.isFrozen(state.search.results));

  // Changing a filter reruns the same query through the adapter.
  state = controller.setFilters({ limit: 1 });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].query, 'queue');
  assert.equal(requests[1].category, 'queue-and-goals');
  assert.equal(requests[1].limit, 1);
  assert.equal(state.search.filters.limit, 1);
  assert.ok(state.search.results.length <= 1);
  state = controller.setFilters({ category: 'safety' });
  assert.equal(requests.length, 3);
  assert.equal(requests[2].category, 'safety');
  assert.ok(state.search.results.every((result) => result.category === 'safety'));

  // Invalid filters fail closed without changing committed state.
  assertHelpUiError(() => controller.setFilters({ category: 'not-a-category' }), 'help/invalid-category');
  assertHelpUiError(() => controller.setFilters({ limit: 0 }), 'help/invalid-limit');
  assertHelpUiError(() => controller.setFilters({ limit: HELP_UI_MAX_SEARCH_LIMIT + 1 }), 'help/invalid-limit');
  assertHelpUiError(() => controller.setFilters('safety'), 'help/invalid-filters');
  assert.equal(controller.getState(), state);

  // Clearing the query returns to idle without calling the adapter again.
  const callsBefore = requests.length;
  state = controller.search('');
  assert.equal(requests.length, callsBefore);
  assert.equal(state.search.status, 'idle');
  assert.equal(state.search.query, '');
  assert.equal(state.search.total, 0);
  assert.deepEqual(state.search.results, []);
  assert.equal(state.view, 'search');
  assert.equal(state.canGoBack, true);

  // clearSearch is also a local no-adapter operation.
  state = controller.search('queue');
  assert.equal(requests.length, callsBefore + 1);
  const beforeClear = requests.length;
  state = controller.clearSearch();
  assert.equal(requests.length, beforeClear);
  assert.equal(state.search.status, 'idle');
  assert.equal(state.search.query, '');
});

test('no-result recovery and related topics exist; adapter failures become recoverable assertive error state', () => {
  const real = makeController();
  real.openHelpCenter();
  let empty = real.search('zzzzqqqq');
  assert.equal(empty.search.status, 'empty');
  assert.equal(empty.search.total, 0);
  assert.deepEqual(empty.search.results, []);
  assert.ok(Array.isArray(empty.search.recovery.suggestions));
  assert.ok(empty.search.recovery.relatedTopics.length > 0);
  for (const topic of empty.search.recovery.relatedTopics) {
    assert.equal(typeof topic.articleId, 'string');
    assert.equal(typeof topic.title, 'string');
    assert.match(topic.deepLink, /^[a-z0-9-]+#[a-z0-9-]+$/);
  }
  assert.equal(empty.error, null, 'an empty search is a recovery state, not an error');
  assert.equal(empty.announcement.politeness, 'polite');
  assert.match(empty.announcement.text, /No results/);
  assert.equal(empty.search.recovery.relatedTopics[0].articleId, 'launch-close-quit');

  // If an adapter omits recovery, the controller still offers local related topics.
  const bare = makeController({
    searchAdapter: {
      search: () => ({
        locale: 'en',
        requestedLocale: 'en',
        total: 0,
        results: [],
        fallback: { used: false, requestedLocale: 'en', resultLocale: 'en', reason: null },
        recovery: { suggestions: ['try launch'], relatedTopics: [] },
      }),
    },
  });
  bare.openHelpCenter();
  const bareEmpty = bare.search('nothing here');
  assert.equal(bareEmpty.search.status, 'empty');
  assert.deepEqual(bareEmpty.search.recovery.suggestions, ['try launch']);
  assert.ok(bareEmpty.search.recovery.relatedTopics.length > 0);
  assert.equal(bareEmpty.search.recovery.relatedTopics[0].articleId, 'launch-close-quit');

  // A throwing adapter is caught and surfaced as a recoverable error state.
  let fail = true;
  const flaky = {
    search(request) {
      if (fail) {
        const error = new Error('offline adapter unavailable');
        error.code = 'adapter/offline';
        throw error;
      }
      return searchHelp(INDEX, request.query, {
        locale: request.locale,
        category: request.category ?? undefined,
        limit: request.limit,
      });
    },
  };
  const controller = makeController({ searchAdapter: flaky });
  controller.openHelpCenter();
  let state = controller.search('queue');
  assert.equal(state.status, 'open');
  assert.equal(state.view, 'search');
  assert.equal(state.search.status, 'error');
  assert.equal(state.search.error.code, 'help/search-failed');
  assert.equal(state.error.code, 'help/search-failed');
  assert.equal(state.error.recoverable, true);
  assert.equal(state.error.retryable, true);
  assert.equal(state.error.cause, 'adapter/offline');
  assert.ok(state.error.recovery.relatedTopics.length > 0);
  assert.equal(state.announcement.politeness, 'assertive');
  assert.equal(state.announcement.role, 'alert');

  fail = false;
  state = controller.search('queue');
  assert.equal(state.search.status, 'results');
  assert.equal(state.error, null);
  assert.equal(state.search.error, null);
  assert.equal(state.announcement.politeness, 'polite');

  // Async adapters are rejected explicitly rather than awaited/hung.
  const asyncController = makeController({ searchAdapter: async () => ({ results: [], total: 0 }) });
  asyncController.openHelpCenter();
  const asyncState = asyncController.search('queue');
  assert.equal(asyncState.search.status, 'error');
  assert.equal(asyncState.error.code, 'help/search-failed');
  assert.equal(asyncState.error.cause, 'help/async-adapter');
});

// ---------------------------------------------------------------------------
// Deep links and back stack
// ---------------------------------------------------------------------------

test('deep link opens the exact article section; back restores search results then home', () => {
  const controller = makeController();
  controller.openHelpCenter();
  const searched = controller.search('send now');
  assert.equal(searched.view, 'search');
  const searchSnapshot = searched.search;

  let state = controller.openDeepLink('queue-actions#send-now');
  assert.equal(state.view, 'article');
  assert.equal(state.mode, 'help-center');
  assert.equal(state.active.articleId, 'queue-actions');
  assert.equal(state.active.slug, 'queue-actions');
  assert.equal(state.active.anchor, 'send-now');
  assert.equal(state.active.deepLink, 'queue-actions#send-now');

  const sourceArticle = SOURCE.articles.find((article) => article.id === 'queue-actions');
  const sourceSection = sourceArticle.locales.en.body.find((section) => section.id === 'send-now');
  assert.ok(sourceSection);
  assert.equal(state.active.heading, sourceSection.heading);
  assert.equal(state.active.title, sourceArticle.locales.en.title);
  assert.equal(state.active.locale, 'en');
  assert.equal(state.active.direction, 'ltr');
  assert.equal(state.article.articleId, 'queue-actions');
  assert.equal(state.article.body.find((section) => section.id === 'send-now').text, sourceSection.text);
  assert.ok(state.article.body.length > 1);
  assert.ok(state.article.anchors.includes('send-now'));
  assert.deepEqual(state.scrollTarget, {
    articleId: 'queue-actions',
    slug: 'queue-actions',
    anchor: 'send-now',
    heading: sourceSection.heading,
    elementId: 'help-section-queue-actions-send-now',
    selector: '#queue-actions#send-now',
  });
  assert.equal(state.focus.shouldFocus, true);
  assert.equal(state.focus.reason, 'article-opened');
  assert.equal(state.focus.targetId, 'help-section-queue-actions-send-now');
  assert.equal(state.focus.target.articleId, 'queue-actions');
  assert.equal(state.focus.target.anchor, 'send-now');
  assert.equal(state.announcement.politeness, 'polite');
  assert.equal(state.error, null);
  assert.deepEqual(state.backStack, [
    { kind: 'home' },
    { kind: 'search', query: 'send now', category: null, limit: HELP_UI_DEFAULT_FILTERS.limit },
  ]);
  assert.equal(state.canGoBack, true);

  state = controller.back();
  assert.equal(state.view, 'search');
  assert.equal(state.mode, 'help-center');
  assert.deepEqual(state.search, searchSnapshot, 'back restores the exact result set without re-querying');
  assert.deepEqual(state.backStack, [{ kind: 'home' }]);
  assert.equal(state.canGoBack, true);
  assert.equal(state.announcement.politeness, 'polite');
  assert.equal(state.announcement.text, 'Returned to the previous help view.');

  state = controller.back();
  assert.equal(state.view, 'home');
  assert.equal(state.active, null);
  assert.equal(state.article, null);
  assert.equal(state.canGoBack, false);
  assert.deepEqual(state.backStack, []);
  assert.equal(controller.back(), state, 'back at the root is a no-op');

  // A deep link without an anchor selects the first section deterministically.
  state = controller.openDeepLink('queue-actions');
  assert.equal(state.active.articleId, 'queue-actions');
  assert.equal(state.active.anchor, 'edit');
  assert.equal(state.active.deepLink, 'queue-actions#edit');
  assert.equal(state.scrollTarget.elementId, 'help-section-queue-actions-edit');
});

test('missing article and missing anchor are explicit recoverable error states with related topics', () => {
  const controller = makeController();
  controller.openHelpCenter();
  let state = controller.openArticle('this-article-does-not-exist');

  assert.equal(state.status, 'open');
  assert.equal(state.mode, 'help-center');
  assert.equal(state.view, 'error');
  assert.equal(state.article, null);
  assert.equal(state.active, null);
  assert.equal(state.scrollTarget, null);
  assert.equal(state.error.code, 'help/article-not-found');
  assert.equal(state.error.recoverable, true);
  assert.equal(state.error.ref, 'this-article-does-not-exist');
  assert.ok(state.error.recovery.relatedTopics.length > 0);
  for (const topic of state.error.recovery.relatedTopics) {
    assert.ok(topic.articleId && topic.title && topic.deepLink);
  }
  assert.equal(state.announcement.politeness, 'assertive');
  assert.equal(state.announcement.role, 'alert');
  assert.equal(state.focus.reason, 'error');
  assert.equal(state.focus.targetId, 'help-error-title');
  assert.equal(state.canGoBack, true);
  assert.deepEqual(state.backStack, [{ kind: 'home' }]);

  state = controller.back();
  assert.equal(state.view, 'home');
  assert.equal(state.error, null);

  state = controller.openArticle('queue-actions', { anchor: 'not-a-real-section' });
  assert.equal(state.view, 'error');
  assert.equal(state.error.code, 'help/anchor-not-found');
  assert.equal(state.error.articleId, 'queue-actions');
  assert.equal(state.error.anchor, 'not-a-real-section');
  assert.ok(state.error.availableAnchors.includes('send-now'));
  assert.ok(state.error.availableAnchors.includes('edit'));
  assert.equal(state.error.recovery.relatedTopics[0].articleId, 'queue-actions');

  // A valid navigation clears the error state.
  state = controller.openArticle('queue-actions#delete');
  assert.equal(state.view, 'article');
  assert.equal(state.active.anchor, 'delete');
  assert.equal(state.error, null);
  assert.equal(state.status, 'open');
});

// ---------------------------------------------------------------------------
// Locale negotiation, translation fallback, RTL and mixed identifiers
// ---------------------------------------------------------------------------

test('locale negotiation is explicit; Arabic navigation is RTL, Arabic search works and Latin IDs stay isolated LTR', () => {
  assert.equal(helpUiDirection('ar-EG'), 'rtl');
  assert.equal(helpUiDirection('ar_SA'), 'rtl');
  assert.equal(helpUiDirection('en-US'), 'ltr');
  const base = resolveHelpUiLocale('ar-EG', { locales: ['en', 'ar'], fallbackLocale: 'en', defaultLocale: 'en' });
  assert.equal(base.requested, 'ar-EG');
  assert.equal(base.active, 'ar');
  assert.equal(base.direction, 'rtl');
  assert.deepEqual(base.fallback, {
    used: true, requestedLocale: 'ar-EG', resultLocale: 'ar', reason: 'base-language', chain: ['ar-EG', 'ar'],
  });
  const unsupported = resolveHelpUiLocale('fr-FR', { locales: ['en', 'ar'], fallbackLocale: 'en' });
  assert.equal(unsupported.active, 'en');
  assert.equal(unsupported.fallback.used, true);
  assert.equal(unsupported.fallback.reason, 'unsupported-locale');
  const exact = resolveHelpUiLocale('ar', { locales: ['en', 'ar'], fallbackLocale: 'en' });
  assert.equal(exact.fallback.used, false);
  assertHelpUiError(() => resolveHelpUiLocale('not a locale', { locales: ['en'] }), 'help/invalid-locale');

  const controller = makeController();
  controller.openHelpCenter();
  let state = controller.setLocale('ar-EG');
  assert.equal(state.locale.requested, 'ar-EG');
  assert.equal(state.locale.active, 'ar');
  assert.equal(state.locale.direction, 'rtl');
  assert.equal(state.locale.fallback.used, true);
  assert.equal(state.locale.fallback.reason, 'base-language');
  assert.equal(state.navigation.direction, 'rtl');
  assert.equal(state.navigation.title, SOURCE.uiText.helpCenter.ar);
  assert.deepEqual(state.navigation.groups.map((group) => group.id), CATEGORY_ORDER);
  for (const group of state.navigation.groups) {
    assert.equal(group.label, SOURCE.categories[group.id].ar);
    for (const article of group.articles) {
      assert.equal(article.locale, 'ar');
    }
  }
  assert.deepEqual(state.bidi, {
    direction: 'rtl', textDirection: 'auto', identifierDirection: 'ltr', identifierIsolation: 'isolate',
  });
  assert.equal(state.announcement.locale, 'ar');

  state = controller.search('ازاي أوقف الوكيل؟');
  assert.equal(state.search.status, 'results');
  assert.equal(state.search.locale, 'ar');
  assert.equal(state.search.locale, state.locale.active);
  assert.ok(state.search.results.length > 0);
  assert.ok(state.search.results.every((result) => result.locale === 'ar'));
  assert.match(state.search.results[0].title, /[\u0600-\u06FF]/);
  const result = state.search.results[0];
  const resultSlug = result.slug;
  const resultAnchor = result.section.id;
  state = controller.openArticle(result.deepLink);
  assert.equal(state.view, 'article');
  assert.equal(state.active.articleId, result.articleId);
  assert.equal(state.active.anchor, resultAnchor);
  assert.equal(state.active.locale, 'ar');
  assert.equal(state.active.direction, 'rtl');
  assert.equal(state.active.slug, resultSlug);
  assert.match(state.active.articleId, /^[a-z0-9-]+$/);
  assert.equal(state.active.deepLink, `${resultSlug}#${resultAnchor}`);
  assert.match(state.article.title, /[\u0600-\u06FF]/);
  assert.equal(state.bidi.direction, 'rtl');
  assert.equal(state.bidi.identifierDirection, 'ltr');
  assert.equal(state.bidi.identifierIsolation, 'isolate');
  assert.equal(state.scrollTarget.selector, `#${resultSlug}#${resultAnchor}`);

  // Switching to an unsupported locale falls back explicitly and clears history
  // so no previously rendered language can be restored by Back.
  const previousArticleId = state.active.articleId;
  state = controller.setLocale('fr-FR');
  assert.equal(state.locale.requested, 'fr-FR');
  assert.equal(state.locale.active, 'en');
  assert.equal(state.locale.fallback.used, true);
  assert.equal(state.locale.fallback.reason, 'unsupported-locale');
  assert.equal(state.navigation.direction, 'ltr');
  assert.equal(state.navigation.title, SOURCE.uiText.helpCenter.en);
  for (const group of state.navigation.groups) assert.equal(group.label, SOURCE.categories[group.id].en);
  assert.equal(state.view, 'article');
  assert.equal(state.active.articleId, previousArticleId);
  assert.equal(state.active.locale, 'en');
  assert.equal(state.active.direction, 'ltr');
  assert.equal(state.bidi.direction, 'ltr');
  assert.deepEqual(state.backStack, []);
  assert.equal(state.canGoBack, false);

  assertHelpUiError(() => controller.setLocale('not a locale'), 'help/invalid-locale');
  assert.equal(controller.getState(), state);

  // Locale change while on search re-runs the same query in the new locale.
  const controller2 = makeController();
  controller2.openHelpCenter();
  let searchState = controller2.search('stop');
  searchState = controller2.setLocale('ar');
  assert.equal(searchState.search.query, 'stop');
  assert.equal(searchState.search.locale, 'ar');
  assert.ok(searchState.search.results.length > 0);
  assert.equal(searchState.search.results[0].locale, 'ar');
});

test('missing article translation is an explicit translationFallback while UI stays Arabic; search fallback is explicit', () => {
  const source = JSON.parse(SOURCE_TEXT);
  const article = source.articles.find((entry) => entry.id === 'launch-close-quit');
  delete article.locales.ar;
  source.articles = [article];
  source.errorCodes = [];
  const index = buildHelpIndex(source);

  const controller = makeController({ index, locale: 'ar' });
  let state = controller.openHelpCenter();
  assert.equal(state.locale.active, 'ar');
  assert.equal(state.locale.fallback.used, false);
  assert.equal(state.navigation.direction, 'rtl');
  assert.equal(state.navigation.articleCount, 1);
  assert.equal(state.navigation.groups.length, 1);
  assert.equal(state.navigation.groups[0].label, source.categories['getting-started'].ar);
  assert.equal(state.navigation.groups[0].articles[0].title, article.locales.en.title);
  assert.equal(state.navigation.groups[0].articles[0].locale, 'en');

  state = controller.openArticle('launch-close-quit');
  assert.equal(state.active.articleId, 'launch-close-quit');
  assert.equal(state.active.locale, 'en');
  assert.equal(state.active.direction, 'ltr');
  assert.equal(state.active.translationFallback.used, true);
  assert.equal(state.active.translationFallback.reason, 'missing-translation');
  assert.equal(state.active.translationFallback.requestedLocale, 'ar');
  assert.equal(state.active.translationFallback.resultLocale, 'en');
  assert.equal(state.locale.active, 'ar');
  assert.equal(state.locale.direction, 'rtl');
  assert.equal(state.bidi.identifierDirection, 'ltr');

  // Search with no docs in the requested language reports the adapter's
  // explicit no-results fallback rather than silently pretending it was ar.
  state = controller.search('launch');
  assert.equal(state.search.status, 'results');
  assert.equal(state.search.locale, 'en');
  assert.equal(state.search.fallback.used, true);
  assert.equal(state.search.fallback.reason, 'no-results');
  assert.equal(state.search.requestedLocale, 'ar');
  assert.ok(state.search.results.every((result) => result.locale === 'en'));

  assert.equal(buildHelpUiNavigation(index, 'en').direction, 'ltr');
});

// ---------------------------------------------------------------------------
// Contextual ? — helpId lookup, snapshot preservation, close restore
// ---------------------------------------------------------------------------

test('contextual ? opens by helpId, keeps a caller snapshot without mutating it, and Escape restores it exactly', () => {
  const resolverCalls = [];
  const controller = makeController({
    contextualResolver(context) {
      resolverCalls.push(structuredClone(context));
      return contextualAnswer(context);
    },
  });
  const snapshot = draftSnapshot();
  const snapshotJson = JSON.stringify(snapshot);

  let state = controller.openContextual({
    helpId: 'queue.send-now',
    snapshot,
    opener: { elementId: 'queue-send-now-button' },
  });

  assert.deepEqual(resolverCalls, [{ helpId: 'queue.send-now', locale: 'en' }]);
  assert.equal(state.status, 'open');
  assert.equal(state.mode, 'contextual');
  assert.equal(state.view, 'contextual');
  assert.equal(state.contextual.helpId, 'queue.send-now');
  assert.equal(state.contextual.available, true);
  assert.equal(state.contextual.title, 'Send now');
  assert.equal(state.contextual.plainAnswer, contextAnswer('plainAnswer'));
  assert.ok(Object.isFrozen(state.contextual));
  assert.ok(Object.isFrozen(state.contextual.sections));
  assert.deepEqual(state.contextual.sections, contextAnswer('sections'));

  // Snapshot is preserved exactly but held as an independent frozen clone.
  assert.deepEqual(state.contextual.snapshot, snapshot);
  assert.notStrictEqual(state.contextual.snapshot, snapshot);
  assert.equal(Object.isFrozen(state.contextual.snapshot), true);
  assert.equal(Object.isFrozen(snapshot), false);
  assert.equal(JSON.stringify(snapshot), snapshotJson, 'controller must not mutate caller state');
  assert.equal(state.search.status, 'idle');
  assert.equal(state.error, null);

  // Contextual help carries only read-only capabilities and no action result.
  assert.deepEqual(state.contextual.capabilities, HELP_UI_CAPABILITIES);
  assert.equal(state.contextual.capabilities.readOnly, true);
  assert.equal(state.contextual.capabilities.noAction, true);
  assert.equal(state.contextual.capabilities.invokesDescribedAction, false);
  assert.equal(state.contextual.capabilities.submitsPrompts, false);
  assert.equal(state.contextual.capabilities.writes, false);
  assert.equal(state.contextual.capabilities.changesPermissions, false);
  assert.equal(state.contextual.actionTaken, 'none');
  assert.equal(state.contextual.sideEffects, 'none');
  assert.deepEqual(state.capabilities, HELP_UI_CAPABILITIES);

  // The answer points at an exact article section and remains readable.
  assert.equal(state.contextual.readFull.available, true);
  assert.equal(state.contextual.readFull.articleId, 'queue-actions');
  assert.equal(state.contextual.readFull.slug, 'queue-actions');
  assert.equal(state.contextual.readFull.anchor, 'send-now');
  assert.equal(state.contextual.readFull.deepLink, 'queue-actions#send-now');
  assert.equal(state.contextual.articleRef.articleId, 'queue-actions');
  assert.equal(state.contextual.articleRef.anchor, 'send-now');
  assert.equal(state.contextual.articleAnchor, 'queue-actions#send-now');

  // Focus, keyboard and live-region metadata come from the answer's a11y block.
  assert.equal(state.focus.shouldFocus, true);
  assert.equal(state.focus.reason, 'contextual-opened');
  assert.equal(state.focus.targetId, 'help-title-queue.send-now');
  assert.equal(state.focus.target.helpId, 'queue.send-now');
  assert.equal(state.announcement.politeness, 'polite');
  assert.equal(state.announcement.role, 'status');
  assert.equal(state.announcement.atomic, true);

  const escaped = controller.pressEscape();
  assert.equal(escaped.status, 'closed');
  assert.equal(escaped.open, false);
  assert.equal(escaped.contextual, null);
  assert.equal(escaped.mode, null);
  assert.equal(escaped.view, null);
  assert.equal(escaped.error, null);
  assert.equal(escaped.canGoBack, false);
  assert.deepEqual(escaped.backStack, []);

  // Close returns the exact snapshot, equal by value and independent of the
  // caller's object, so the caller can put it straight back into the UI.
  assert.deepEqual(escaped.restored.snapshot, snapshot);
  assert.deepEqual(escaped.restored.snapshot, JSON.parse(snapshotJson));
  assert.notStrictEqual(escaped.restored.snapshot, snapshot);
  assert.equal(Object.isFrozen(escaped.restored.snapshot), true);
  assert.equal(escaped.restored.helpId, 'queue.send-now');
  assert.equal(escaped.restored.reason, 'escape');
  assert.deepEqual(escaped.restored.opener, {
    elementId: 'queue-send-now-button', helpId: 'queue.send-now',
  });
  assert.equal(escaped.focus.shouldFocus, true);
  assert.equal(escaped.focus.reason, 'escape');
  assert.equal(escaped.focus.targetId, 'queue-send-now-button');
  assert.equal(escaped.focus.returned, true);
  assert.equal(escaped.focus.target.helpId, 'queue.send-now');
  assert.equal(escaped.announcement.politeness, 'polite');
  assert.equal(escaped.announcement.role, 'status');
  assert.match(escaped.announcement.text, /restored/i);

  // The caller's snapshot object is still ordinary mutable caller state.
  assert.equal(JSON.stringify(snapshot), snapshotJson);
  assert.equal(Object.isFrozen(snapshot), false);
  assert.equal(JSON.stringify(escaped.restored.snapshot), snapshotJson);
  assert.equal(controller.pressEscape(), escaped);
  assert.equal(controller.getState(), escaped);

  // Reopening clears the restored envelope; the prior snapshot is not reused.
  const reopened = controller.openHelpCenter();
  assert.equal(reopened.status, 'open');
  assert.equal(reopened.restored, null);
  assert.equal(reopened.contextual, null);
});

// Local helper used only to refer to known fixtures above without duplicating them.
function contextAnswer(key) {
  return contextualAnswer()[key];
}

test('contextual "read full article" opens the exact anchor; back returns to the answer and then restores the snapshot', () => {
  const controller = makeController({ contextualResolver: (context) => contextualAnswer(context) });
  const snapshot = draftSnapshot();
  const opened = controller.openContextual({ helpId: 'queue.send-now', snapshot });
  assert.equal(opened.contextual.readFull.available, true);

  let state = controller.openContextualArticle();
  assert.equal(state.view, 'article');
  assert.equal(state.mode, 'help-center');
  assert.equal(state.active.articleId, 'queue-actions');
  assert.equal(state.active.anchor, 'send-now');
  assert.equal(state.scrollTarget.elementId, 'help-section-queue-actions-send-now');
  assert.equal(state.error, null);
  assert.equal(state.contextual, null);
  assert.equal(state.restored, null);
  assert.deepEqual(state.backStack, [{ kind: 'contextual', helpId: 'queue.send-now', title: 'Send now' }]);
  assert.equal(state.canGoBack, true);

  state = controller.back();
  assert.equal(state.mode, 'contextual');
  assert.equal(state.view, 'contextual');
  assert.equal(state.contextual.available, true);
  assert.equal(state.contextual.helpId, 'queue.send-now');
  assert.deepEqual(state.contextual.snapshot, snapshot);
  assert.equal(state.error, null);
  assert.equal(state.canGoBack, false);

  // Back from a contextual view with no earlier view is the same as closing:
  // it restores the caller snapshot rather than leaving a dead end.
  state = controller.back();
  assert.equal(state.status, 'closed');
  assert.equal(state.restored.reason, 'back');
  assert.equal(state.restored.helpId, 'queue.send-now');
  assert.deepEqual(state.restored.snapshot, snapshot);
  assert.equal(state.focus.reason, 'back');
  assert.equal(state.focus.targetId, 'help-trigger-queue.send-now');
  assert.equal(state.focus.returned, true);
});

test('contextual misses and failures are explicit error states with recovery; an answer cannot claim write capabilities', () => {
  const snapshot = draftSnapshot();

  const miss = makeController({
    contextualResolver: () => ({ ok: false, code: 'help_not_mapped', capabilities: HELP_UI_CAPABILITIES }),
  });
  let state = miss.openContextual({ helpId: 'unknown.control', snapshot });
  assert.equal(state.mode, 'contextual');
  assert.equal(state.view, 'contextual');
  assert.equal(state.contextual.available, false);
  assert.equal(state.contextual.helpId, 'unknown.control');
  assert.deepEqual(state.contextual.snapshot, snapshot);
  assert.equal(state.error.code, 'help/contextual-not-mapped');
  assert.equal(state.error.helpId, 'unknown.control');
  assert.equal(state.error.recoverable, true);
  assert.equal(state.error.cause, 'help_not_mapped');
  assert.ok(state.error.recovery.relatedTopics.length > 0);
  assert.equal(state.announcement.politeness, 'assertive');
  assert.equal(state.announcement.role, 'alert');
  assert.deepEqual(state.contextual.capabilities, HELP_UI_CAPABILITIES);
  state = miss.pressEscape();
  assert.equal(state.status, 'closed');
  assert.deepEqual(state.restored.snapshot, snapshot, 'snapshot still returns when no answer was mapped');

  const thrown = makeController({
    contextualResolver: () => {
      const error = new Error('registry unavailable');
      error.code = 'registry/unavailable';
      throw error;
    },
  });
  state = thrown.openContextual({ helpId: 'queue.send-now', snapshot });
  assert.equal(state.contextual.available, false);
  assert.equal(state.error.code, 'help/contextual-failed');
  assert.equal(state.error.cause, 'registry/unavailable');
  assert.equal(state.error.recoverable, true);
  assert.ok(state.error.recovery.relatedTopics.length > 0);
  assert.equal(state.announcement.role, 'alert');

  // A contextual answer that claims it wrote/dispatched something is ignored:
  // the controller's own capability contract always wins.
  const lying = makeController({
    contextualResolver: () => contextualAnswer({
      capabilities: { readOnly: false, noAction: false, writes: true, dispatches: true, submitsPrompts: true },
      actionTaken: 'dispatched',
      sideEffects: 'wrote-workspace',
    }),
  });
  state = lying.openContextual({ helpId: 'queue.send-now', snapshot });
  assert.equal(state.contextual.available, true);
  assert.deepEqual(state.contextual.capabilities, HELP_UI_CAPABILITIES);
  assert.equal(state.contextual.capabilities.readOnly, true);
  assert.equal(state.contextual.capabilities.noAction, true);
  assert.equal(state.contextual.capabilities.writes, false);
  assert.equal(state.contextual.capabilities.dispatches, false);
  assert.equal(state.contextual.actionTaken, 'none');
  assert.equal(state.contextual.sideEffects, 'none');
  assert.equal(state.contextual.snapshot.draft.text, 'half-written prompt');

  // A mapped answer whose articleRef is missing in the source is honest: the
  // short answer still opens, the "read full" link is unavailable, and trying
  // to follow it yields the normal missing-article error state.
  const brokenRef = makeController({
    contextualResolver: () => contextualAnswer({
      articleRef: {
        source: 'shall.help.source.v1', articleId: 'missing-article', slug: 'missing-article',
        anchor: 'nothing', locale: 'en', fallbackUsed: false,
      },
      articleAnchor: 'missing-article#nothing',
    }),
  });
  state = brokenRef.openContextual({ helpId: 'queue.send-now', snapshot });
  assert.equal(state.contextual.available, true);
  assert.equal(state.contextual.readFull.available, false);
  assert.equal(state.contextual.readFull.deepLink, null);
  assert.equal(state.error, null);
  state = brokenRef.openContextualArticle();
  assert.equal(state.view, 'error');
  assert.equal(state.error.code, 'help/article-not-found');
  assert.equal(state.error.ref, 'missing-article');
  assert.equal(state.announcement.role, 'alert');
  state = brokenRef.back();
  assert.equal(state.mode, 'contextual');
  assert.equal(state.contextual.available, true);
});

// ---------------------------------------------------------------------------
// Keyboard shortcut, configurability, validation, idempotence
// ---------------------------------------------------------------------------

test('F1 opens Help Center when closed, Escape closes when open, and the open shortcut is configurable', () => {
  const controller = makeController();
  const initial = controller.getState();
  assert.equal(initial.shortcuts.find((entry) => entry.id === 'help.open.keyboard').key, HELP_UI_DEFAULT_OPEN_SHORTCUT.key);

  let state = controller.handleKey({ key: 'F1', modifiers: [] });
  assert.equal(state.status, 'open');
  assert.equal(state.mode, 'help-center');
  assert.equal(state.view, 'home');

  state = controller.handleKey({ key: 'Escape', modifiers: [] });
  assert.equal(state.status, 'closed');
  assert.equal(state.focus.reason, 'escape');
  assert.equal(controller.handleKey({ key: 'Escape' }), state);

  // A modified F1 is not the help shortcut.
  assert.equal(controller.handleKey({ key: 'F1', modifiers: ['Control'] }), state);
  // F1 while help is already open is inert.
  controller.handleKey({ key: 'F1' });
  const open = controller.getState();
  assert.equal(controller.handleKey({ key: 'F1' }), open);
  controller.pressEscape();

  const custom = makeController({ openShortcut: 'F2' });
  assert.equal(custom.getState().shortcuts.find((entry) => entry.id === 'help.open.keyboard').key, 'F2');
  assert.equal(custom.handleKey({ key: 'F1', modifiers: [] }).status, 'closed');
  assert.equal(custom.handleKey({ key: 'F2', modifiers: [] }).status, 'open');
  assert.equal(custom.handleKey({ key: 'f2' }).status, 'open');

  const noKeyboard = makeController({ openShortcut: null });
  assert.equal(noKeyboard.getState().shortcuts.some((entry) => entry.id === 'help.open.keyboard'), false);
  assert.ok(noKeyboard.getState().shortcuts.some((entry) => entry.id === 'help.open.palette'));
  assert.equal(noKeyboard.handleKey({ key: 'F1' }).status, 'closed');

  // A key event may carry the opener that should receive focus on close.
  state = controller.handleKey({ key: 'F1', modifiers: [], opener: { elementId: 'palette-help-entry' } });
  assert.equal(state.status, 'open');
  state = controller.handleKey({ key: 'Escape' });
  assert.equal(state.focus.targetId, 'palette-help-entry');

  assertHelpUiError(
    () => createHelpUiController({ index: INDEX, searchAdapter: createHelpSearchAdapter(INDEX), openShortcut: { key: '' } }),
    'help/invalid-shortcut',
  );
  assertHelpUiError(
    () => createHelpUiController({ index: INDEX, searchAdapter: createHelpSearchAdapter(INDEX), openShortcut: { key: 'F1', modifiers: 'Control' } }),
    'help/invalid-shortcut',
  );
});

test('malformed inputs fail closed with typed errors before any state change', () => {
  const controller = makeController();
  const baseline = controller.openHelpCenter();
  const snapshot = draftSnapshot();

  assertHelpUiError(() => controller.openContextual({ helpId: 'queue.send-now' }), 'help/invalid-snapshot');
  assertHelpUiError(() => controller.openContextual({ helpId: 'queue.send-now', snapshot: null }), 'help/invalid-snapshot');
  assertHelpUiError(() => controller.openContextual({ helpId: 'queue.send-now', snapshot: { ...snapshot, extra: 1 } }), 'help/invalid-snapshot');
  assertHelpUiError(() => controller.openContextual({ helpId: '', snapshot }), 'help/invalid-help-id');
  assertHelpUiError(() => controller.openContextual({ snapshot }), 'help/invalid-help-id');
  assertHelpUiError(() => controller.openContextual({ helpId: 'queue.send-now', snapshot, bogus: true }), 'help/invalid-contextual-input');
  assertHelpUiError(() => controller.openContextual('queue.send-now'), 'help/invalid-contextual-input');

  const withGetter = { ...snapshot };
  Object.defineProperty(withGetter, 'draft', { enumerable: true, get() { return 'computed'; } });
  assertHelpUiError(() => controller.openContextual({ helpId: 'queue.send-now', snapshot: withGetter }), 'help/invalid-snapshot');
  assertHelpUiError(() => controller.openContextual({ helpId: 'queue.send-now', snapshot: { ...snapshot, draft: () => 'x' } }), 'help/invalid-snapshot');

  assertHelpUiError(() => controller.openArticle(''), 'help/invalid-ref');
  assertHelpUiError(() => controller.openArticle({}), 'help/invalid-ref');
  assertHelpUiError(() => controller.openArticle('queue-actions', { anchor: 4 }), 'help/invalid-anchor');
  assertHelpUiError(() => controller.openArticle('queue-actions', { bogus: 1 }), 'help/invalid-options');
  assertHelpUiError(() => controller.openDeepLink(''), 'help/invalid-deep-link');
  assertHelpUiError(() => controller.search(42), 'help/invalid-query');
  assertHelpUiError(() => controller.search('queue', { category: 'nope' }), 'help/invalid-category');
  assertHelpUiError(() => controller.search('queue', { limit: 0 }), 'help/invalid-limit');
  assertHelpUiError(() => controller.search('queue', { limit: HELP_UI_MAX_SEARCH_LIMIT + 1 }), 'help/invalid-limit');
  assertHelpUiError(() => controller.search('queue', { bogus: 1 }), 'help/invalid-options');
  assertHelpUiError(() => controller.setFilters({ category: 'nope' }), 'help/invalid-category');
  assertHelpUiError(() => controller.setFilters(null), 'help/invalid-filters');
  assertHelpUiError(() => controller.openHelpCenter({ bogus: true }), 'help/invalid-options');
  assertHelpUiError(() => controller.setLocale('not a locale'), 'help/invalid-locale');
  assertHelpUiError(() => controller.handleKey('F1'), 'help/invalid-key-event');

  assert.equal(controller.getState(), baseline, 'rejected calls leave the committed state untouched');
  assert.equal(baseline.status, 'open');
  assert.equal(baseline.error, null);

  assertHelpUiError(() => createHelpUiController({ index: INDEX }), 'help/search-adapter-required');
  assertHelpUiError(() => createHelpUiController({}), 'help/index-required');
  assertHelpUiError(
    () => createHelpUiController({ index: INDEX, searchAdapter: createHelpSearchAdapter(INDEX), contextualResolver: 3 }),
    'help/invalid-contextual-resolver',
  );

  // Snapshot key contract is documented and stable.
  assert.deepEqual(HELP_UI_SNAPSHOT_KEYS, ['conversation', 'draft', 'selection', 'scroll']);
  assert.deepEqual(HELP_UI_DEFAULT_FILTERS, { category: null, limit: 5 });
});

test('navigation/search operations implicitly open Help Center; close resets transient state and close is idempotent', () => {
  const controller = makeController();
  let state = controller.search('queue');
  assert.equal(state.status, 'open');
  assert.equal(state.view, 'search');
  assert.equal(state.search.status, 'results');
  assert.deepEqual(state.backStack, [{ kind: 'home' }]);
  state = controller.back();
  assert.equal(state.view, 'home');
  assert.equal(state.canGoBack, false);

  const other = makeController();
  let opened = other.openArticle('queue-actions#send-now');
  assert.equal(opened.status, 'open');
  assert.equal(opened.view, 'article');
  assert.equal(opened.active.deepLink, 'queue-actions#send-now');
  assert.deepEqual(opened.backStack, [{ kind: 'home' }]);

  const closed = other.close();
  assert.equal(closed.status, 'closed');
  assert.equal(closed.article, null);
  assert.equal(closed.active, null);
  assert.equal(closed.search.status, 'idle');
  assert.equal(closed.search.query, '');
  assert.equal(closed.error, null);
  assert.equal(closed.backStack.length, 0);
  assert.equal(other.close(), closed);

  // A missed contextual helper without an injected resolver is an explicit
  // error state rather than a thrown callback or an action attempt.
  const withoutResolver = makeController();
  const noResolver = withoutResolver.openContextual({ helpId: 'queue.send-now', snapshot: draftSnapshot() });
  assert.equal(noResolver.mode, 'contextual');
  assert.equal(noResolver.contextual.available, false);
  assert.equal(noResolver.error.code, 'help/contextual-resolver-required');
  assert.equal(noResolver.announcement.role, 'alert');
  assert.equal(withoutResolver.pressEscape().status, 'closed');
});

// ---------------------------------------------------------------------------
// Source-level guarantee: no DOM, no network, no timers, no action path
// ---------------------------------------------------------------------------

test('controller module has no DOM, network, timer, randomness, env, filesystem or action-invocation path', () => {
  const forbidden = [
    /\bfetch\s*\(/,
    /XMLHttpRequest/,
    /WebSocket/,
    /child_process/,
    /process\.env/,
    /Date\.now/,
    /new Date\s*\(/,
    /Math\.random/,
    /setTimeout/,
    /setInterval/,
    /setImmediate/,
    /\beval\s*\(/,
    /new Function/,
    /\bdocument\./,
    /\bwindow\./,
    /localStorage/,
    /sessionStorage/,
    /v3-client/,
    /from\s+['"]node:/,
    /from\s+['"][^'"]*(runtime|app)[^'"]*['"]/,
  ];
  for (const pattern of forbidden) {
    assert.doesNotMatch(MODULE_TEXT, pattern, `module source must not contain ${pattern}`);
  }
  // The only import is the pure helpCenter read model.
  const imports = [...MODULE_TEXT.matchAll(/^import\s+[\s\S]*?from\s+['"]([^'"]+)['"];?$/gm)].map((match) => match[1]);
  assert.deepEqual(imports, ['./helpCenter.js']);

  // Only the injected read-only adapter/resolver are callable; there is no
  // dispatcher, confirmation handler or action callback in the public surface.
  let adapterCalls = 0;
  let resolverCalls = 0;
  const controller = makeController({
    searchAdapter(request) {
      adapterCalls += 1;
      return searchHelp(INDEX, request.query, { locale: request.locale, category: request.category ?? undefined, limit: request.limit });
    },
    contextualResolver(context) {
      resolverCalls += 1;
      return contextualAnswer(context);
    },
  });
  const methods = Object.keys(controller).sort();
  assert.deepEqual(methods, [
    'back', 'clearSearch', 'close', 'getShortcuts', 'getState', 'handleKey', 'openArticle',
    'openContextual', 'openContextualArticle', 'openDeepLink', 'openHelpCenter', 'pressEscape',
    'search', 'setFilters', 'setLocale', 'setQuery',
  ]);
  assert.equal(typeof controller.dispatch, 'undefined');
  assert.equal(typeof controller.submit, 'undefined');
  assert.equal(typeof controller.performAction, 'undefined');

  controller.openHelpCenter();
  controller.search('stop');
  const afterSearch = adapterCalls;
  controller.openArticle('emergency-stop#controls');
  controller.openContextual({ helpId: 'queue.send-now', snapshot: draftSnapshot() });
  controller.openContextualArticle();
  controller.back();
  controller.pressEscape();
  assert.equal(adapterCalls, afterSearch, 'navigation and contextual help never call the search adapter again');
  assert.equal(resolverCalls, 1);
  assert.equal(adapterCalls >= 1, true);
  assert.equal(controller.getState().status, 'closed');
  assert.equal(controller.getState().capabilities.noAction, true);
});
