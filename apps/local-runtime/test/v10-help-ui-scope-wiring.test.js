// V10 UX-HELP-UI-SCOPE — the Help Center UI wiring for w667/w675 scoped help.
//
// Deterministic, keychain-free, no network, no browser: the real v3-client
// Help block runs in a Node VM; fetch is replaced by an in-process driver of
// the real read-only helpRuntime (the same module Hono uses). A few cases
// inject a synthetic response to exercise invalid scope, XSS escaping and
// fetch failures.
//
// Covered: contextual ? opens GET /api/v1/help/context with helpId (+ only a
// verified screen), localized section/deep-link render, deep link opens the
// exact article target, scoped search URL encoding, clear scope returns to
// unscoped search, invalid/zero results fail closed, fetch errors are
// graceful, HTML escaping, local embedded fallback without a registry entry,
// and the help JSON/helpId/chrome baseline is untouched.
//
// Run:
//   node --test apps/local-runtime/test/v10-help-ui-scope-wiring.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createHelpRuntime } from '../src/helpRuntime.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const CLIENT = readFileSync(join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js'), 'utf8');
const HELP_SOURCE = JSON.parse(readFileSync(join(REPO_ROOT, 'docs/help/shall-help.v1.json'), 'utf8'));
const runtime = createHelpRuntime();

const HELP_BLOCK_START = '// V10 H01/H04/H05 — in-app Help Center';
const HELP_BLOCK_END = 'async function bootAuthorizedWorkspace() {';
const HELP_BLOCK = (() => {
  const start = CLIENT.indexOf(HELP_BLOCK_START);
  const end = CLIENT.indexOf(HELP_BLOCK_END, start);
  assert.ok(start > 0 && end > start, 'Help UI block boundaries exist');
  return CLIENT.slice(start, end);
})();

function makeElement(noop = () => {}) {
  return {
    innerHTML: '', textContent: '', value: '', dataset: {}, hidden: false,
    style: { setProperty: noop, getPropertyValue: () => '' },
    classList: { add: noop, remove: noop, toggle: () => false, contains: () => false },
    setAttribute: noop, getAttribute: () => null, removeAttribute: noop,
    addEventListener: noop, removeEventListener: noop, appendChild: () => {},
    querySelector: () => null, querySelectorAll: () => [], closest: () => null,
    focus: noop, click: noop, scrollIntoView: noop, contains: () => false,
  };
}

function createClientVm(fetchImpl) {
  const noop = () => {};
  const host = makeElement(noop);
  host.hidden = true;
  const document = {
    documentElement: Object.assign(makeElement(noop), { lang: 'en', dir: 'ltr', clientWidth: 1200, clientHeight: 800 }),
    body: makeElement(noop), head: makeElement(noop), activeElement: null,
    getElementById: (id) => (id === 'v3-help-center' ? host : null),
    querySelector: () => null, querySelectorAll: () => [],
    addEventListener: noop, removeEventListener: noop, createElement: () => makeElement(noop),
    contains: () => false,
  };
  const location = { search: '', pathname: '/', hash: '', href: 'http://127.0.0.1/' };
  const history = { replaceState: noop, pushState: noop };
  const navigator = { languages: ['en'] };
  const window = {
    addEventListener: noop, removeEventListener: noop,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    location, history, navigator, innerWidth: 1200, innerHeight: 800, scrollY: 0,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: noop,
    requestAnimationFrame: () => 0, scrollTo: noop,
  };
  const context = vm.createContext({
    console, URL, URLSearchParams, document,
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    location, history, navigator, window,
    fetch: fetchImpl,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: noop,
    requestAnimationFrame: () => 0, matchMedia: window.matchMedia,
    confirm: () => true, prompt: () => null, alert: noop,
    innerWidth: 1200, innerHeight: 800, renderShallLogo: () => '',
  });
  const start = CLIENT.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = CLIENT.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  vm.runInContext(CLIENT.slice(start, stop), context, { filename: 'v3-client.js' });
  context.__host = host;
  context.__state = vm.runInContext('HELP_UI_STATE', context);
  return context;
}

function setRouteView(context, view) {
  vm.runInContext(`nav = { route: { view: ${JSON.stringify(view)}, workspaceId: null, experience: 'chat', projectId: null, conversationId: null, folderId: null } };`, context);
}

function response(status, body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, text: async () => text };
}

// In-process stand-in for the Help HTTP surface: the same functions the
// read-only Hono routes call, reached through the client's fetch(). No server,
// no socket, no credentials and no outside origin.
function runtimeFetch(options = {}) {
  const calls = [];
  const fetchImpl = async (rawPath, init = {}) => {
    const url = new URL(String(rawPath), 'http://127.0.0.1');
    const params = {};
    for (const [key, value] of url.searchParams) params[key] = value;
    const call = { path: url.pathname, search: url.search, params, method: init.method || 'GET', raw: String(rawPath) };
    calls.push(call);
    if (typeof options.override === 'function') {
      const custom = options.override(call, calls.length - 1);
      if (custom !== undefined) {
        if (custom instanceof Error) throw custom;
        return response(custom.status || 200, custom.body === undefined ? {} : custom.body);
      }
    }
    try {
      if (call.path === '/api/v1/help/status') return response(200, runtime.getStatus());
      if (call.path === '/api/v1/help/bundle') return response(200, runtime.bundleView(params.locale));
      if (call.path === '/api/v1/help/search') return response(200, runtime.search(params));
      if (call.path === '/api/v1/help/context') return response(200, runtime.context(params));
      if (call.path === '/api/v1/help/article') {
        const article = runtime.article({ ref: params.slug ?? params.id ?? params.ref, locale: params.locale });
        if (!article) return response(404, { ok: false, code: 'help/not-found', error: 'help article not found' });
        return response(200, article);
      }
      throw new Error(`unexpected help request: ${call.path}`);
    } catch (error) {
      return response(503, { ok: false, available: false, code: 'help/source-unavailable', error: String(error.message || error) });
    }
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

const json = (value) => JSON.parse(JSON.stringify(value));
const callsTo = (fetchImpl, path) => fetchImpl.calls.filter((c) => c.path === path);

test('HELP-SCOPE-01 contextual ? calls GET /help/context with helpId + verified screen and renders the localized section/deep link first', async () => {
  const fetchImpl = runtimeFetch();
  const context = createClientVm(fetchImpl);
  setRouteView(context, 'queue');
  await context.openHelpCenter({ helpId: 'queue.send-now' });

  const ctxCalls = callsTo(fetchImpl, '/api/v1/help/context');
  assert.equal(ctxCalls.length, 1, 'one contextual lookup');
  assert.equal(ctxCalls[0].method, 'GET');
  assert.equal(ctxCalls[0].params.helpId, 'queue.send-now');
  assert.equal(ctxCalls[0].params.locale, 'en');
  assert.equal(ctxCalls[0].params.screen, 'queue', 'current screen is attached only because queue-actions is tagged for it');
  assert.equal(fetchImpl.calls.every((c) => c.method === 'GET'), true, 'all help traffic stays read-only GET');
  assert.equal(fetchImpl.calls.every((c) => c.raw.startsWith('/api/v1/help/')), true, 'no external origin');

  const s = context.__state;
  assert.equal(s.view, 'contextual');
  assert.equal(s.contextData.matches[0].helpId, 'queue.send-now');
  assert.equal(s.contextData.matches[0].deepLink, 'queue-actions#send-now');
  assert.equal(s.contextData.matches[0].section.heading, 'Send now and the busy-lane options');
  assert.deepEqual(json(s.scope), { helpId: 'queue.send-now', screen: 'queue' });

  const html = context.helpContextualHtml();
  assert.equal(html.includes('data-help-context-match="1"'), true, 'runtime match block is present');
  assert.equal(html.includes('Send now and the busy-lane options'), true, 'localized section heading is rendered');
  assert.equal(html.includes('data-help-context-deeplink="queue-actions#send-now"'), true);
  assert.equal(html.includes('data-help-context-article="queue-actions#send-now"'), true, 'deep link is the exact article section');
  assert.ok(html.indexOf('data-help-context-match="1"') < html.indexOf('help-context-answer'), 'runtime section renders before the embedded summary');
  assert.equal(html.includes('data-help-context-state="loading"'), false);
  assert.equal(context.helpContextualEntry('queue.send-now').en.answer.includes('Send now'), true, 'embedded summary is still available below');
  assert.equal(/https?:\/\//.test(html), false, 'contextual UI has no external URL');
  // The live E2E contract selectors remain intact.
  assert.equal(html.includes('id="help-context-title"'), true);
  assert.equal(html.includes('class="help-context-answer"'), true);
  assert.equal(html.includes('data-help-context-id="queue.send-now"'), true);
});

test('HELP-SCOPE-02 a screen is omitted when the contextual article is not tagged for the current route', async () => {
  const fetchImpl = runtimeFetch();
  const context = createClientVm(fetchImpl);
  setRouteView(context, 'chat'); // queue-actions is not tagged 'chat'
  await context.openHelpCenter({ helpId: 'queue.send-now' });
  const ctxCall = callsTo(fetchImpl, '/api/v1/help/context')[0];
  assert.equal('screen' in ctxCall.params, false, 'unknown screen is never guessed or sent');
  assert.equal(context.__state.scope.screen, '');
  assert.equal(context.__state.contextData.total, 1, 'helpId alone still resolves');
});

test('HELP-SCOPE-03 scoped search URL-encodes helpId/screen params; unscoped search adds none', async () => {
  const fetchImpl = runtimeFetch();
  const context = createClientVm(fetchImpl);
  setRouteView(context, 'queue');
  await context.openHelpCenter({ helpId: 'queue.send-now' });
  await context.helpRunSearch('send');
  const searches = callsTo(fetchImpl, '/api/v1/help/search');
  assert.equal(searches.length, 1);
  assert.deepEqual(json(searches[0].params), { q: 'send', locale: 'en', limit: '8', helpId: 'queue.send-now', screen: 'queue' });
  assert.equal(context.__state.scope.helpId, 'queue.send-now');
  assert.equal(context.__state.search.scope.helpId, 'queue.send-now');
  assert.ok(context.__state.search.results.length > 0, 'scoped search returns the contextual article results');
  assert.ok(context.__state.search.results.every((r) => r.deepLink.startsWith('queue-actions')), 'results stay inside the scoped article');
  const scopedHtml = context.helpSearchResultsHtml();
  assert.equal(scopedHtml.includes('data-help-scope-invalid="1"'), false);
  assert.equal(scopedHtml.includes('data-help-results="1"'), true);
  assert.match(context.helpScopeBarHtml(), /data-help-scope-help-id="queue\.send-now"/);
  assert.match(context.helpScopeBarHtml(), /data-help-scope-screen="queue"/);

  // A hostile helpId is encoded by URLSearchParams — the raw URL never carries a bare delimiter.
  const scopeId = 'a&b=c d/e?f';
  context.__state.scope = { helpId: scopeId, screen: '' };
  await context.helpRunSearch('x');
  const hostile = callsTo(fetchImpl, '/api/v1/help/search').at(-1);
  assert.ok(hostile.raw.includes('helpId=a%26b%3Dc+d%2Fe%3Ff'), 'helpId is query-encoded');
  assert.equal(hostile.params.helpId, scopeId, 'server receives the exact value after decoding');
  assert.equal(context.__state.search.scope.invalid, false);
  assert.match(context.helpSearchResultsHtml(), /data-help-empty-scope="1"/, 'unknown scope is a scoped empty state, never an unscoped result list');
  assert.equal(context.__state.search.results.length, 0);

  // Ordinary (never contextual) Help: no scope params, no scope bar.
  const plainFetch = runtimeFetch();
  const plain = createClientVm(plainFetch);
  await plain.openHelpCenter({});
  await plain.helpRunSearch('backup');
  const plainSearch = callsTo(plainFetch, '/api/v1/help/search')[0];
  assert.deepEqual(json(plainSearch.params), { q: 'backup', locale: 'en', limit: '8' });
  assert.equal(plain.__state.scope, null);
  assert.equal(plain.helpScopeBarHtml(), '');
  assert.ok(plain.__state.search.results.length > 0);
  assert.equal(plain.helpSearchResultsHtml().includes('data-help-scope'), false);
  assert.equal(callsTo(plainFetch, '/api/v1/help/context').length, 0, 'a normal Help open never calls /context');
});

test('HELP-SCOPE-04 deep link opens the exact article section and Back restores the contextual scope/data', async () => {
  const fetchImpl = runtimeFetch();
  const context = createClientVm(fetchImpl);
  setRouteView(context, 'queue');
  await context.openHelpCenter({ helpId: 'queue.send-now' });
  const link = context.helpContextualHtml().match(/data-help-context-article="([^"]+)"/)[1];
  assert.equal(link, 'queue-actions#send-now');
  await context.openHelpArticle(link);
  const articleCall = callsTo(fetchImpl, '/api/v1/help/article').at(-1);
  assert.equal(articleCall.params.slug, 'queue-actions');
  assert.equal(articleCall.params.locale, 'en');
  const s = context.__state;
  assert.equal(s.view, 'article');
  assert.equal(s.article.slug, 'queue-actions');
  assert.equal(s.activeAnchor, 'send-now');
  const articleHtml = context.helpArticleHtml();
  assert.match(articleHtml, /class="help-section is-target"[^>]*data-help-section="send-now"/);
  assert.equal(articleHtml.includes('id="help-section-queue-actions-send-now"'), true);
  assert.equal(s.scope.helpId, 'queue.send-now', 'scope is part of the view state');

  context.helpBack();
  assert.equal(s.view, 'contextual');
  assert.deepEqual(json(s.scope), { helpId: 'queue.send-now', screen: 'queue' }, 'Back restores the scoped context');
  assert.equal(s.contextData.matches[0].deepLink, 'queue-actions#send-now', 'Back restores the loaded context data');
  assert.equal(context.helpContextualHtml().includes('data-help-context-match="1"'), true);
  assert.equal(s.article, null);

  // An ordinary unscoped search/back flow still works without a scope.
  const plainFetch = runtimeFetch();
  const plain = createClientVm(plainFetch);
  await plain.openHelpCenter({});
  await plain.helpRunSearch('backup');
  assert.equal(plain.__state.view, 'search');
  plain.helpBack();
  assert.equal(plain.__state.view, 'home');
  assert.equal(plain.__state.scope, null);
});

test('HELP-SCOPE-05 clear scope re-runs the current search without params and removes the scope bar', async () => {
  const fetchImpl = runtimeFetch();
  const context = createClientVm(fetchImpl);
  setRouteView(context, 'queue');
  await context.openHelpCenter({ helpId: 'queue.send-now' });
  await context.helpRunSearch('send');
  const scoped = context.__state.search;
  assert.ok(scoped.scope, 'first search is scoped');
  await context.helpClearScope();
  const last = callsTo(fetchImpl, '/api/v1/help/search').at(-1);
  assert.equal('helpId' in last.params, false, 'cleared search drops helpId');
  assert.equal('screen' in last.params, false, 'cleared search drops screen');
  assert.deepEqual(json(last.params), { q: 'send', locale: 'en', limit: '8' });
  assert.equal(context.__state.scope, null);
  assert.equal(context.__state.search.scope, undefined, 'unscoped runtime response has no scope echo');
  assert.ok(context.__state.search.total >= scoped.total, 'unscoped search is not narrower');
  assert.equal(context.helpScopeBarHtml(), '');
  assert.notEqual(context.helpSearchResultsHtml().includes('data-help-scope'), true);
  assert.equal(context.__state.view, 'search', 'clear scope stays in search results, now unscoped');
});

test('HELP-SCOPE-06 invalid and unknown scopes fail closed with an explanation; the runtime is never widened', async () => {
  // Unknown but valid helpId: the real runtime returns zero rows and an empty article list.
  const fetchImpl = runtimeFetch();
  const context = createClientVm(fetchImpl);
  await context.openHelpCenter({ helpId: 'no.such.help' });
  assert.equal(context.__state.contextData.total, 0);
  assert.equal(context.__state.contextData.scopeInvalid, false);
  const html = context.helpContextualHtml();
  assert.equal(html.includes('data-help-context-empty="1"'), true);
  assert.equal(html.includes('data-help-context-state="empty"'), true);
  assert.equal(html.includes('The scope was not widened to all help'), true);
  assert.equal(html.includes('data-help-scope-clear'), true);
  assert.equal(callsTo(fetchImpl, '/api/v1/help/search').length, 0, 'unknown context does not fall back to unscoped search');
  assert.equal(context.__state.scope.helpId, 'no.such.help');

  // In-context search zero: scoped empty state, no unscoped recovery suggestions.
  await context.helpRunSearch('send');
  assert.equal(context.__state.search.total, 0);
  const empty = context.helpSearchResultsHtml();
  assert.equal(empty.includes('data-help-empty-scope="1"'), true);
  assert.equal(empty.includes('data-help-results="1"'), false);
  assert.equal(empty.includes('data-help-topic'), false, 'unscoped recovery chips are not shown for a scoped miss');
  assert.equal(empty.includes('data-help-scope-clear'), true);
  assert.equal(empty.includes('No help in this scope'), true);

  // Invalid scope echo (e.g. a blank/non-string scope supplied to the runtime): explicit invalid state.
  const badFetch = runtimeFetch({
    override: (call) => {
      if (call.path !== '/api/v1/help/search') return undefined;
      return { status: 200, body: { schema: 'shall.help.search.v1', results: [], total: 0, query: call.params.q, scope: { invalid: true, invalidKeys: ['helpId'], articleIds: [], articleCount: 0 } } };
    },
  });
  const bad = createClientVm(badFetch);
  await bad.openHelpCenter({ helpId: 'queue.send-now' });
  bad.__state.scope = { helpId: '   ', screen: '' };
  await bad.helpRunSearch('send');
  const invalidHtml = bad.helpSearchResultsHtml();
  assert.equal(invalidHtml.includes('data-help-scope-invalid="1"'), true);
  assert.equal(invalidHtml.includes('This help scope is not valid'), true);
  assert.equal(invalidHtml.includes('Nothing was searched outside that scope'), true);
  assert.equal(invalidHtml.includes('<li class="help-result"'), false, 'invalid scope renders no rows');
  assert.equal(invalidHtml.includes('data-help-scope-clear'), true);

  // Invalid context scope echo is also visibly fail-closed.
  const badCtxFetch = runtimeFetch({
    override: (call) => {
      if (call.path !== '/api/v1/help/context') return undefined;
      return { status: 200, body: { schema: 'shall.help.runtime.context.v1', matches: [], total: 0, returned: 0, truncated: false, articles: [], scopeInvalid: true, invalidScopeKeys: ['helpId'] } };
    },
  });
  const badCtx = createClientVm(badCtxFetch);
  await badCtx.openHelpCenter({ helpId: 'queue.send-now' });
  const badCtxHtml = badCtx.helpContextualHtml();
  assert.equal(badCtxHtml.includes('data-help-scope-invalid="1"'), true);
  assert.equal(badCtxHtml.includes('nothing was widened to all help'), true);
  assert.equal(badCtxHtml.includes('helpId'), true);
});

test('HELP-SCOPE-07 context/search fetch failures are graceful, visible and retryable without widening', async () => {
  let contextFailures = 1;
  let searchFailures = 1;
  const fetchImpl = runtimeFetch({
    override: (call) => {
      if (call.path === '/api/v1/help/context' && contextFailures > 0) {
        contextFailures -= 1;
        return { status: 503, body: { ok: false, available: false, code: 'help/source-unavailable', reason: 'source-missing', error: 'help <source> unavailable' } };
      }
      if (call.path === '/api/v1/help/search' && searchFailures > 0) {
        searchFailures -= 1;
        return { status: 503, body: { ok: false, available: false, code: 'help/search-unavailable', error: 'search offline <x>' } };
      }
      return undefined;
    },
  });
  const context = createClientVm(fetchImpl);
  setRouteView(context, 'queue');
  await context.openHelpCenter({ helpId: 'queue.send-now' });
  const s = context.__state;
  assert.equal(s.contextLoading, false);
  assert.equal(s.contextData, null);
  assert.equal(s.contextError.status, 503);
  assert.equal(s.contextError.code, 'help/source-unavailable');
  assert.equal(s.contextError.reason, 'source-missing');
  const failHtml = context.helpContextualHtml();
  assert.equal(failHtml.includes('data-help-context-error="1"'), true);
  assert.equal(failHtml.includes('role="alert"'), true);
  assert.equal(failHtml.includes('help &lt;source&gt; unavailable'), true, 'failure text is escaped');
  assert.equal(failHtml.includes('data-help-retry-context'), true);
  assert.equal(failHtml.includes('data-help-scope-clear'), true);
  assert.equal(failHtml.includes('data-help-context-match="1"'), false);
  assert.equal(s.scope.helpId, 'queue.send-now', 'a failed lookup never clears or widens the scope');
  assert.equal(callsTo(fetchImpl, '/api/v1/help/search').length, 0);

  // Retrying the context loads the localized section and keeps state consistent.
  await context.loadHelpContext('queue.send-now');
  assert.equal(context.__state.contextError, null);
  assert.equal(context.__state.contextData.matches[0].helpId, 'queue.send-now');
  assert.equal(context.helpContextualHtml().includes('data-help-context-match="1"'), true);

  // A failing scoped search shows a retryable alert; it never shows result rows.
  await context.helpRunSearch('send');
  assert.equal(context.__state.search, null);
  assert.equal(context.__state.searchError.status, 503);
  const searchError = context.helpSearchResultsHtml();
  assert.equal(searchError.includes('data-help-search-error="1"'), true);
  assert.equal(searchError.includes('search offline &lt;x&gt;'), true);
  assert.equal(searchError.includes('data-help-retry-search'), true);
  assert.equal(searchError.includes('data-help-results="1"'), false);
  // Retry succeeds in the SAME scope.
  await context.helpRunSearch('send');
  assert.equal(context.__state.searchError, null);
  assert.equal(context.__state.search.scope.helpId, 'queue.send-now');
  assert.ok(context.__state.search.results.length > 0);
});

test('HELP-SCOPE-08 scoped/context HTML is escaped end-to-end; injected markup never becomes nodes', async () => {
  const evilMatch = {
    helpId: 'evil.<img src=x onerror=alert(1)>', kind: 'control',
    articleId: 'evil', slug: 'evil', anchor: 'a',
    title: '<img src=x onerror=alert(1)>', articleTitle: '<script>alert("title")</script>',
    section: { id: 'a', heading: '<b onmouseover=alert(1)>Heading</b>', text: '<img src=x onerror=alert(2)>' },
    deepLink: 'evil#"><img src=x onerror=alert(3)>',
  };
  const fetchImpl = runtimeFetch({
    override: (call) => {
      if (call.path === '/api/v1/help/context') {
        return { status: 200, body: { schema: 'shall.help.runtime.context.v1', matches: [evilMatch], total: 1, returned: 1, truncated: false, articles: [], scopeInvalid: false, invalidScopeKeys: [] } };
      }
      if (call.path === '/api/v1/help/search') {
        return { status: 200, body: { schema: 'shall.help.search.v1', results: [], total: 0, query: call.params.q, scope: { helpId: call.params.helpId, screen: null, invalid: true, invalidKeys: ['<img src=x onerror=alert(4)>'], articleIds: [], articleCount: 0 } } };
      }
      return undefined;
    },
  });
  const context = createClientVm(fetchImpl);
  await context.openHelpCenter({ helpId: 'evil.<img src=x onerror=alert(1)>' });
  const html = context.helpContextualHtml();
  for (const needle of ['<img', '<script', '<b onmouseover']) {
    assert.equal(html.includes(needle), false, `raw ${needle} must not be emitted`);
  }
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('&lt;script&gt;alert(&quot;title&quot;)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;b onmouseover=alert(1)&gt;Heading&lt;/b&gt;'));
  assert.ok(html.includes('evil#&quot;&gt;&lt;img src=x onerror=alert(3)&gt;'), 'the deep link attribute value is fully escaped');

  context.__state.scope = { helpId: 'evil', screen: '' };
  await context.helpRunSearch('evil');
  const invalidHtml = context.helpSearchResultsHtml();
  assert.equal(invalidHtml.includes('<img'), false, 'invalidKeys is escaped');
  assert.ok(invalidHtml.includes('&lt;img src=x onerror=alert(4)&gt;'));
  assert.equal(invalidHtml.includes('data-help-scope-invalid="1"'), true);
});

test('HELP-SCOPE-09 embedded-only helpIds keep their local answer with an explicit no-match note; no new helpId/chrome', async () => {
  // approvals.action-required is a client-embedded extra (not an interactiveEntries helpId).
  const fetchImpl = runtimeFetch();
  const context = createClientVm(fetchImpl);
  await context.openHelpCenter({ helpId: 'approvals.action-required' });
  const s = context.__state;
  assert.equal(s.contextData.total, 0, 'context registry has no interactive entry for the client extra');
  assert.ok(s.contextual.entry, 'the embedded local entry is still available');
  const html = context.helpContextualHtml();
  assert.equal(html.includes('data-help-context-empty="1"'), true);
  assert.equal(html.includes('data-help-context-state="empty"'), true);
  assert.equal(html.includes('the locally embedded answer is shown'), true);
  assert.equal(html.includes(s.contextual.entry.en.title), true);
  assert.equal(html.includes('help-context-answer'), true);
  assert.equal(html.includes('data-help-context-match="1"'), false, 'no runtime match is invented');
  assert.equal(html.includes('data-help-trigger'), false, 'the contextual view adds no trigger/chrome hook');
  assert.equal(html.includes('data-help-id='), false, 'the contextual view adds no data-help-id hook');

  // The required help source/helpId baseline is untouched by this UI slice.
  assert.equal(HELP_SOURCE.schema, 'shall.help.source.v1');
  assert.equal(HELP_SOURCE.version, '1.4.6');
  assert.equal(HELP_SOURCE.articles.length, 30);
  assert.equal(HELP_SOURCE.interactiveEntries.length, 101);
  const ids = [...new Set(HELP_SOURCE.interactiveEntries.map((e) => e.helpId))].sort();
  assert.equal(ids.length, 101);
  assert.deepEqual(json(vm.runInContext('Object.keys(HELP_CONTEXTUAL).sort()', context)), ids, 'HELP_CONTEXTUAL still embeds exactly the 101 pure-registry helpIds');
  assert.equal(/https?:\/\//.test(HELP_BLOCK), false, 'Help UI block has no external URL');
  assert.equal(/\bfetch\s*\(/.test(HELP_BLOCK), false, 'Help UI still uses the shared same-origin api() wrapper');
  assert.equal(/\b(post|patch|put|del)\s*\(/.test(HELP_BLOCK), false, 'Help UI remains read-only');
  for (const route of ['/api/v1/help/status', '/api/v1/help/bundle', '/api/v1/help/search', '/api/v1/help/article', '/api/v1/help/context']) {
    assert.ok(HELP_BLOCK.includes(route), `Help UI calls ${route}`);
  }
});

// ---------------------------------------------------------------------------
// w699 live-a11y follow-up regressions (F1, F2, F2-empty, F3)
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
async function waitFor(predicate, label, timeout = 2000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    let ok = false;
    try { ok = await predicate(); } catch { ok = false; }
    if (ok) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await sleep(10);
  }
}

// The default VM document has no queryable elements. Install just the focus
// targets helpFocus() needs and record which element received focus.
function installFocusStub(context) {
  const doc = context.document;
  const elements = {};
  const make = (key, id) => ({ id, focus: () => { doc.activeElement = elements[key]; } });
  for (const [key, id] of [['#v3-help-search', 'v3-help-search'], ['#v3-help-title', 'v3-help-title'], ['#help-context-title', 'help-context-title']]) {
    elements[key] = make(key, id);
  }
  elements['[data-help-context-error]'] = make('[data-help-context-error]', 'help-context-error');
  doc.querySelector = (selector) => elements[selector] || null;
  return { doc, elements };
}

test('HELP-SCOPE-10 invalid contextual scope: Search all help exits the dead-end to normal unscoped Help with usable search', async () => {
  const fetchImpl = runtimeFetch({
    override: (call) => {
      if (call.path !== '/api/v1/help/context') return undefined;
      return { status: 200, body: { schema: 'shall.help.runtime.context.v1', matches: [], total: 0, returned: 0, truncated: false, articles: [], scopeInvalid: true, invalidScopeKeys: ['helpId'] } };
    },
  });
  const context = createClientVm(fetchImpl);
  const s = context.__state;
  await context.openHelpCenter({ helpId: 'queue.send-now' });
  const invalid = context.helpContextualHtml();
  assert.equal(invalid.includes('data-help-scope-invalid="1"'), true);
  assert.equal(s.view, 'contextual');

  // The audit's dead-end: clearing only the scope left the invalid alert and
  // an inert clear button behind. "Search all help" must now reset the whole
  // contextual state and land on the ordinary unscoped Help home.
  await context.helpClearScope();
  assert.equal(s.view, 'home');
  assert.equal(s.contextual, null);
  assert.equal(s.contextData, null);
  assert.equal(s.contextError, null);
  assert.equal(s.contextLoading, false);
  assert.equal(s.scope, null);
  assert.equal(context.helpContextualHtml(), '', 'no invalid contextual card remains');
  assert.equal(context.helpScopeBarHtml(), '', 'scope bar is gone with the scope');
  assert.equal(context.helpHomeHtml().includes('data-help-view="home"'), true, 'normal Help home is the initial state');
  assert.equal(context.helpHomeHtml().includes('data-help-scope-invalid'), false);
  assert.equal(callsTo(fetchImpl, '/api/v1/help/search').length, 0, 'no search is sent until the user searches');

  // Recovery is a real, unscoped search: no helpId/screen params and rows come back.
  await context.helpRunSearch('backup');
  const last = callsTo(fetchImpl, '/api/v1/help/search').at(-1);
  assert.deepEqual(json(last.params), { q: 'backup', locale: 'en', limit: '8' });
  assert.equal(s.view, 'search');
  assert.equal(s.scope, null);
  assert.ok(s.search.results.length > 0, 'unscoped search works after leaving the invalid context');
  assert.equal(s.search.scope, undefined);
});

test('HELP-SCOPE-11 unknown contextual helpId empty state: Search all help resets the context and allows unscoped search', async () => {
  const fetchImpl = runtimeFetch();
  const context = createClientVm(fetchImpl);
  const s = context.__state;
  await context.openHelpCenter({ helpId: 'no.such.help' });
  assert.equal(s.view, 'contextual');
  assert.equal(s.contextData.total, 0);
  assert.equal(context.helpContextualHtml().includes('data-help-context-empty="1"'), true);

  await context.helpClearScope();
  assert.equal(s.view, 'home');
  assert.equal(s.contextual, null);
  assert.equal(s.contextData, null);
  assert.equal(s.contextError, null);
  assert.equal(s.contextLoading, false);
  assert.equal(s.scope, null);
  assert.equal(context.helpContextualHtml(), '', 'no stuck empty contextual card remains');
  assert.equal(context.helpScopeBarHtml(), '');
  assert.equal(callsTo(fetchImpl, '/api/v1/help/search').length, 0);

  // The scope-less home controls are live: searching now returns the normal corpus.
  await context.helpRunSearch('backup');
  const last = callsTo(fetchImpl, '/api/v1/help/search').at(-1);
  assert.deepEqual(json(last.params), { q: 'backup', locale: 'en', limit: '8' });
  assert.equal(s.view, 'search');
  assert.ok(s.search.results.length > 0);
  assert.equal(s.search.scope, undefined);

  // A second clear on an already unscoped view is a harmless no-op (no throw, no request).
  const before = fetchImpl.calls.length;
  await context.helpClearScope();
  assert.equal(fetchImpl.calls.length, before);
  assert.equal(s.view, 'search');
});

test('HELP-SCOPE-12 clear scope with an active query restores focus to #v3-help-search', async () => {
  const fetchImpl = runtimeFetch();
  const context = createClientVm(fetchImpl);
  setRouteView(context, 'queue');
  await context.openHelpCenter({ helpId: 'queue.send-now' });
  await context.helpRunSearch('send');
  const { doc, elements } = installFocusStub(context);
  doc.activeElement = null; // the rerender drops focus to BODY before the fix
  await context.helpClearScope();
  assert.equal(doc.activeElement, elements['#v3-help-search'], 'focus lands on the search input');
  assert.equal(doc.activeElement.id, 'v3-help-search');
  assert.equal(context.__state.scope, null);
  assert.equal(context.__state.view, 'search');
  const last = callsTo(fetchImpl, '/api/v1/help/search').at(-1);
  assert.deepEqual(json(last.params), { q: 'send', locale: 'en', limit: '8' });

  // The contextual "Search all help" path also lands on the search input.
  const ctxFetch = runtimeFetch();
  const ctx = createClientVm(ctxFetch);
  await ctx.openHelpCenter({ helpId: 'no.such.help' });
  const focus = installFocusStub(ctx);
  focus.doc.activeElement = null;
  await ctx.helpClearScope();
  assert.equal(focus.doc.activeElement, focus.elements['#v3-help-search']);
  assert.equal(ctx.__state.view, 'home');
});

test('HELP-SCOPE-13 whitespace-only #help-id normalizes to a non-loading unscoped home (no forever loading state)', async () => {
  const fetchImpl = runtimeFetch();
  const context = createClientVm(fetchImpl);
  const s = context.__state;
  context.openHelpFromLocationHash('#help-id=%20%20');
  await waitFor(() => s.open && !s.loading, 'blank-hash Help to finish loading');
  await sleep(30);
  assert.equal(s.view, 'home', 'blank helpId never enters the contextual loading view');
  assert.equal(s.contextual, null);
  assert.equal(s.scope, null);
  assert.equal(s.contextLoading, false);
  assert.equal(s.error, null);
  assert.equal(s.contextData, null);
  assert.equal(s.contextError, null);
  assert.equal(context.helpContextualHtml(), '');
  assert.equal(callsTo(fetchImpl, '/api/v1/help/context').length, 0, 'no /context request for an empty helpId');
  assert.equal(Array.isArray(s.navigation) && s.navigation.length > 0, true, 'the ordinary Help bundle still loaded');
  assert.equal(context.helpHomeHtml().includes('data-help-view="home"'), true);

  // Direct callers are normalized the same way, and the whitespace contextual
  // entry point cannot create a loading card either.
  const f2 = runtimeFetch();
  const direct = createClientVm(f2);
  await direct.openHelpCenter({ helpId: '   ' });
  assert.equal(direct.__state.view, 'home');
  assert.equal(direct.__state.contextLoading, false);
  assert.equal(callsTo(f2, '/api/v1/help/context').length, 0);
  direct.__state.open = true;
  direct.openHelpContextual('   ');
  assert.equal(direct.__state.view, 'home');
  assert.equal(direct.__state.contextLoading, false);
  assert.equal(callsTo(f2, '/api/v1/help/context').length, 0);

  // The loading state itself remains reachable when a real lookup is pending
  // and falls back to a non-loading empty state if it is cancelled without data.
  const pending = createClientVm(runtimeFetch());
  pending.__state.open = true; pending.__state.locale = 'en'; pending.__state.view = 'contextual';
  pending.__state.contextual = { helpId: 'queue.send-now', entry: pending.helpContextualEntry('queue.send-now') };
  pending.__state.scope = { helpId: 'queue.send-now', screen: '' };
  pending.__state.contextData = null; pending.__state.contextError = null; pending.__state.contextLoading = true;
  assert.match(pending.helpContextualHtml(), /data-help-context-state="loading"/);
  pending.__state.contextLoading = false;
  assert.match(pending.helpContextualHtml(), /data-help-context-state="empty"/, 'no data + not loading is never a loading loop');
});
