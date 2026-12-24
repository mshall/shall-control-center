// V10 UX-V3-INTEGRATION — focused, keychain-free tests for the v3-client hooks
// that integrate two UX slices on the live client:
//   w664 (workspace tree persisted view/search) and w665/w674 (legacy rich
//   Table/Original preference migration).
//
// The REAL v3-client.js source (imports stripped) runs in a VM with the REAL
// workspaceTree / workspaceTreeUi modules, the REAL richResponses helpers and
// the REAL @shall/shall-render createRichController. Synthetic snapshots,
// in-memory fetch mock, in-memory timers: no browser, server, network,
// credentials, Keychain or spend.
//
//   node --test apps/local-runtime/test/v10-ux-v3-integration.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as routeModel from '../src/experienceRoute.js';
import * as sidebarModel from '../src/sidebarModel.js';
import * as pluginDiscover from '../src/pluginDiscover.js';
import * as updateCenter from '../src/updateCenter.js';
import * as logoMotion from '../src/logoMotion.js';
import * as workspaceTree from '../src/workspaceTree.js';
import * as workspaceTreeUi from '../src/workspaceTreeUi.js';
import * as richResponses from '../src/richResponses.js';
import { renderRichResponse, createViewPreferences, createRichController } from '../../../packages/shall-render/src/index.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const tick = async (n = 40) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

// ---------------------------------------------------------------------------
// Synthetic workspace-tree snapshot + v3-client VM harness
// ---------------------------------------------------------------------------
function treeSnapshot(options = {}) {
  const windowId = 'pane-a';
  return {
    version: 1, revision: 12, capturedAt: '2026-12-24T12:00:00.000Z', windowId,
    enabledModes: ['chat', 'code', 'game'],
    windowRevisions: { [windowId]: 0 },
    windows: {
      [windowId]: {
        windowId, workspaceId: options.workspaceId ?? null, mode: 'chat',
        view: options.view ?? 'blocked', searchQuery: options.searchQuery ?? '',
        selection: { selectedId: null }, expandedIds: [], preferences: {},
      },
    },
    workspaces: [
      { id: 'w1', name: 'Atlas', status: 'active' },
      { id: 'w2', name: 'Boreal', status: 'active' },
    ],
    items: [
      { key: 'project:p1', kind: 'project', id: 'p1', workspaceId: 'w1', parentId: 'workspace:w1', position: 0, label: 'Alpha Project', projectId: 'p1', status: 'blocked', lastActivityAt: 5000 },
      { key: 'chat:c1', kind: 'chat', id: 'c1', workspaceId: 'w1', parentId: 'project:p1', position: 0, label: 'Alpha blocked chat', projectId: 'p1', status: 'blocked', lastActivityAt: 4000 },
      { key: 'chat:done', kind: 'chat', id: 'done', workspaceId: 'w1', parentId: 'project:p1', position: 1, label: 'Alpha done chat', projectId: 'p1', status: 'done', lastActivityAt: 3000 },
      { key: 'project:p2', kind: 'project', id: 'p2', workspaceId: 'w2', parentId: 'workspace:w2', position: 0, label: 'Boreal blocked project', projectId: 'p2', status: 'blocked', lastActivityAt: 2000 },
    ],
  };
}

function createHarness(options = {}) {
  const elements = new Map();
  const missingSelectors = new Set(['#v3-header-tabs', '#v3-workspace-picker', '#v3-nav-alert', '#v3-route-status', '#v3-nav-style']);
  let document;

  function makeElement(tag) {
    const listeners = new Map();
    const attrs = {};
    const classes = new Set();
    let id = '';
    const el = {
      tagName: String(tag).toUpperCase(), innerHTML: '', textContent: '', value: '', hidden: false, className: '', disabled: false,
      style: {}, dataset: {}, scrollHeight: 0, scrollTop: 0, clientHeight: 0, clientWidth: 0, offsetParent: null,
      parentNode: null, firstChild: null, checked: false, inert: false, selectionStart: 0, selectionEnd: 0,
      __listeners: listeners, __focusCalls: [], __selectionCalls: [],
      classList: {
        add(...names) { names.forEach((name) => classes.add(name)); },
        remove(...names) { names.forEach((name) => classes.delete(name)); },
        toggle(name, force) { const on = force === undefined ? !classes.has(name) : Boolean(force); if (on) classes.add(name); else classes.delete(name); return on; },
        contains(name) { return classes.has(name); },
      },
      setAttribute(name, value) {
        attrs[name] = String(value);
        this[`attr:${name}`] = String(value);
        if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_m, ch) => ch.toUpperCase())] = String(value);
      },
      getAttribute(name) { return hasOwn(attrs, name) ? attrs[name] : (this[`attr:${name}`] ?? null); },
      hasAttribute(name) { return hasOwn(attrs, name); },
      removeAttribute(name) { delete attrs[name]; delete this[`attr:${name}`]; },
      addEventListener(type, fn) { const arr = listeners.get(type) || []; arr.push(fn); listeners.set(type, arr); },
      removeEventListener() {},
      dispatch(type, event = {}) { for (const fn of listeners.get(type) || []) fn(event); },
      appendChild(child) { if (child) child.parentNode = el; return child; },
      insertBefore(child) { if (child) child.parentNode = el; return child; },
      remove() {},
      focus(focusOptions) { el.__focusCalls.push(focusOptions); if (document) document.activeElement = el; },
      blur() {},
      click() {},
      scrollIntoView() {},
      setSelectionRange(start, end) { el.selectionStart = start; el.selectionEnd = end; el.__selectionCalls.push([start, end]); },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      closest() { return null; },
      contains() { return false; },
      matches() { return false; },
      getBoundingClientRect() { return { left: 12, top: 700, bottom: 740, right: 200, width: 188, height: 40 }; },
    };
    Object.defineProperty(el, 'id', {
      enumerable: true,
      get() { return id; },
      set(value) { id = String(value); if (id) elements.set(`#${id}`, el); },
    });
    return el;
  }

  for (const id of ['v3-modal', 'v3-modal-box', 'v3-palette', 'v3-toast']) {
    const el = makeElement('div'); el.id = id; el.hidden = true;
  }
  function getOrCreate(selector) {
    if (elements.has(selector)) return elements.get(selector);
    if (missingSelectors.has(selector) || selector === '#wt-search-input') return null;
    const el = makeElement('div');
    if (selector.startsWith('#') && !selector.includes(' ')) el.id = selector.slice(1);
    elements.set(selector, el);
    return el;
  }
  const documentListeners = new Map();
  document = {
    documentElement: { lang: 'en', dir: 'ltr', dataset: {}, clientWidth: 1200, clientHeight: 800 },
    body: makeElement('body'), head: makeElement('head'), activeElement: null,
    createElement(tag) { return makeElement(tag); },
    querySelector(selector) { return getOrCreate(selector); },
    querySelectorAll() { return []; },
    getElementById(id) { return elements.get(`#${id}`) || null; },
    addEventListener(type, fn) { const arr = documentListeners.get(type) || []; arr.push(fn); documentListeners.set(type, arr); },
  };

  const loc = { pathname: '/v3', search: '', hash: '', href: 'http://127.0.0.1:3995/v3', origin: 'http://127.0.0.1:3995' };
  const setUrl = (value) => {
    const u = new URL(value, 'http://127.0.0.1:3995');
    loc.pathname = u.pathname; loc.search = u.search; loc.hash = u.hash; loc.href = u.href; loc.origin = u.origin;
  };
  setUrl('/v3');
  const storage = new Map(Object.entries(options.storage || {}));
  const localStorage = {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); },
    get length() { return storage.size; },
    key(index) { return [...storage.keys()][index] ?? null; },
  };
  const historyCalls = [];
  const history = {
    pushState(_state, _title, url) { historyCalls.push(['push', url]); setUrl(url); },
    replaceState(_state, _title, url) { historyCalls.push(['replace', url]); setUrl(url); },
    back() {}, forward() {},
  };

  const tree = options.tree ?? treeSnapshot();
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const windowStateCalls = [];
  const windowStateRequests = [];
  const snapshotRequests = [];
  const fetchCalls = [];
  let windowStateFailure = options.windowStateFailure === true;
  let deferWindowState = options.deferWindowState === true;
  let deferSnapshot = options.deferSnapshot === true;
  function jsonResponse(payload, status = 200) {
    const text = JSON.stringify(payload);
    return { ok: status >= 200 && status < 300, status, async text() { return text; } };
  }
  // Same conflict/normalise contract as WorkspaceTreeStore.saveWindowState +
  // updateTreeWindow: a stale expectedRevision is a 409, an accepted write
  // bumps the per-window revision and returns a fresh snapshot.
  function applyWindowState(body) {
    const win = tree.windows[body.windowId];
    const storedRevision = Number(tree.windowRevisions[body.windowId] ?? 0);
    if (body.expectedRevision !== undefined && body.expectedRevision !== storedRevision) {
      return {
        status: 409,
        payload: {
          ok: false, error: 'window state changed; reload before saving', code: 'workspace-tree/window-revision-conflict',
          expectedRevision: body.expectedRevision, revision: storedRevision, windowId: body.windowId,
        },
      };
    }
    if (!win) return { status: 404, payload: { ok: false, error: 'window not found', code: 'workspace-tree/window-not-found' } };
    const patch = body.patch || {};
    if ('view' in patch) win.view = workspaceTree.normalizeTreeView(patch.view);
    if ('searchQuery' in patch) win.searchQuery = workspaceTree.normalizeTreeSearchQuery(patch.searchQuery ?? '');
    if ('workspaceId' in patch) win.workspaceId = patch.workspaceId ?? null;
    if ('selection' in patch) win.selection = { selectedId: (patch.selection && patch.selection.selectedId) ?? null };
    if ('expandedIds' in patch) win.expandedIds = [...patch.expandedIds];
    if ('mode' in patch) win.mode = patch.mode;
    tree.windowRevisions[body.windowId] = storedRevision + 1;
    tree.revision += 1;
    return { status: 200, payload: { ok: true, operation: 'windowState', result: {}, snapshot: clone(tree) } };
  }
  async function fetchMock(path, init = {}) {
    const raw = String(path);
    const method = String((init && init.method) || 'GET').toUpperCase();
    const u = new URL(raw, 'http://127.0.0.1:3995');
    const body = init && typeof init.body === 'string' ? JSON.parse(init.body) : null;
    fetchCalls.push({ path: u.pathname, method, body });
    if (u.pathname === '/api/v1/workspace-tree' && method === 'GET') {
      const snapshotAtRequest = clone(tree);
      if (deferSnapshot) {
        return new Promise((resolve) => {
          snapshotRequests.push({
            respond: (payload, status = 200) => resolve(jsonResponse(payload, status)),
            snapshot: snapshotAtRequest,
          });
        });
      }
      return jsonResponse({ ok: true, snapshot: snapshotAtRequest });
    }
    if (u.pathname === '/api/v1/workspace-tree/window-state' && method === 'POST') {
      windowStateCalls.push(body);
      if (windowStateFailure) {
        windowStateFailure = false;
        return jsonResponse({ error: 'synthetic window-state failure', code: 'workspace-tree/internal-error' }, 500);
      }
      const respond = () => applyWindowState(body);
      if (deferWindowState) {
        return new Promise((resolve) => {
          windowStateRequests.push({
            body,
            snapshot: clone(tree),
            settle(override) {
              const result = override ?? respond();
              resolve(jsonResponse(result.payload, result.status));
              return tick();
            },
          });
        });
      }
      const result = respond();
      return jsonResponse(result.payload, result.status);
    }
    return jsonResponse({});
  }

  const timers = new Map();
  let timerId = 0;
  function timerSet(fn, ms) { timerId += 1; timers.set(timerId, { id: timerId, fn, ms: Number(ms) || 0 }); return timerId; }
  function timerClear(id) { timers.delete(id); }

  const windowListeners = new Map();
  const window = {
    innerWidth: 1200, innerHeight: 800, localStorage,
    addEventListener(type, fn) { const arr = windowListeners.get(type) || []; arr.push(fn); windowListeners.set(type, arr); },
    open() {}, AudioContext: undefined,
  };
  const context = vm.createContext({
    ...routeModel, ...sidebarModel, ...pluginDiscover, ...updateCenter, ...logoMotion,
    ...workspaceTree, ...workspaceTreeUi, ...richResponses,
    renderRichResponse, createViewPreferences, createRichController,
    console, URL, URLSearchParams, document, location: loc, localStorage, history, fetch: fetchMock,
    window, navigator: { serviceWorker: { register: async () => ({}) }, languages: ['en-US', 'en'] },
    FormData: class FormData {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: timerSet, clearTimeout: timerClear, setInterval() { return 0; }, clearInterval() {},
    innerWidth: 1200, innerHeight: 800, confirm: () => true, prompt: () => null, alert() {},
    renderShallLogo: () => '<svg data-logo="stub"></svg>', requestAnimationFrame: (fn) => { fn(); return 0; },
  });

  const start = SOURCE.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = SOURCE.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  const names = [
    'state', 'workspaceTreeStoreState', 'workspaceTreeBuildModel', 'renderWorkspaceTree', 'ensureWorkspaceTreeHost',
    'workspaceTreeSetView', 'workspaceTreeSaveWindow', 'loadWorkspaceTree',
    'handleWorkspaceTreeInput', 'handleWorkspaceTreeClick', 'handleWorkspaceTreePointerDown',
    'handleWorkspaceTreeKeydown', 'richBindChatOutputs', 'richPatchChat', 'richRememberChatShell',
    'richDestroyChatControllers', 'richMessageOutputHtml', 'richMigrateLegacyPreferences', 'richPreferences',
    'richResponsesAvailable', 'renderMessage', 'richMessageSkeleton',
  ];
  const script = `${SOURCE.slice(start, stop)}
;globalThis.__v10 = { ${names.join(', ')},
  getWorkspaceTreeState: () => workspaceTreeState,
  getWorkspaceTreeDrag: () => workspaceTreeDrag,
  hasPendingSearchTimer: () => Boolean(workspaceTreeSearchTimer),
  getRichControllers: () => richControllers,
};`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__v10;
  return {
    context, api, document, localStorage, storage, fetchCalls, windowStateCalls, elements, timers, tree, window,
    windowStateRequests, snapshotRequests,
    get deferredWindowState() { return deferWindowState; },
    set deferredWindowState(value) { deferWindowState = Boolean(value); },
    get deferredSnapshot() { return deferSnapshot; },
    set deferredSnapshot(value) { deferSnapshot = Boolean(value); },
    getElement: (selector) => elements.get(selector),
  };
}

function mountTree(h, tree = h.tree) {
  const wt = h.api.workspaceTreeStoreState();
  wt.windowId = 'pane-a';
  wt.snapshot = tree;
  wt.loaded = true;
  wt.loading = false;
  const model = h.api.workspaceTreeBuildModel();
  h.api.renderWorkspaceTree();
  return { wt, model };
}

function control(dataset) {
  const el = {
    tagName: 'BUTTON', dataset: { ...dataset }, disabled: false, focused: false,
    closest(selector) {
      const map = {
        '[data-tree-action]': 'treeAction', '[data-tree-toggle]': 'treeToggle', '[data-tree-more]': 'treeMore',
        '[data-tree-view]': 'treeView', '[data-tree-mode]': 'treeMode', '[data-tree-undo]': 'treeUndo',
        '[data-tree-refresh]': 'treeRefresh', '[data-tree-open]': 'treeOpen', '[data-tree-row]': 'treeRow',
        '[data-tree-unpin]': 'treeUnpin', '[data-tree-search-clear]': 'treeSearchClear',
      };
      const key = map[selector];
      if (key && dataset[key] !== undefined) return el;
      return null;
    },
    getAttribute() { return null; },
    focus() { el.focused = true; },
  };
  return el;
}

function decodeEntities(value) {
  return String(value)
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/** Value of the rendered #wt-search-input from the pane HTML string. */
function renderedSearchValue(html) {
  const input = /<input\b[^>]*\bid="wt-search-input"[^>]*>/.exec(html);
  if (!input) return null;
  const value = /\bvalue="([^"]*)"/.exec(input[0]);
  return value ? decodeEntities(value[1]) : '';
}

function searchInput(value, selectionStart = value.length, selectionEnd = selectionStart) {
  return { matches: (selector) => selector === '[data-tree-search-input]', value, selectionStart, selectionEnd };
}

/** Fire the host's debounced search edit and return the fired timer entry. */
function fireSearchTimer(h) {
  const entries = [...h.timers.values()].filter((entry) => entry.ms === 180);
  assert.equal(entries.length, 1, 'one pending 180 ms search timer');
  h.timers.delete(entries[0].id);
  entries[0].fn();
  return entries[0];
}

/**
 * A DOM-like live search input that models value + selection clamping: after
 * host.innerHTML replacement the field is recreated with the rendered value,
 * and setSelectionRange clamps to the field's length (HTMLInputElement spec).
 */
function attachLiveSearchInput(h, host) {
  let html = host.innerHTML;
  let current = null;
  const makeInput = (value) => {
    const el = {
      matches: (selector) => selector === '[data-tree-search-input]',
      value, selectionStart: value.length, selectionEnd: value.length,
      __focusCalls: [],
      focus(options) { this.__focusCalls.push(options); h.document.activeElement = el; },
      setSelectionRange(start, end) {
        const length = this.value.length;
        this.selectionStart = Math.min(Math.max(0, start), length);
        this.selectionEnd = Math.min(Math.max(0, end), length);
      },
    };
    return el;
  };
  Object.defineProperty(host, 'innerHTML', {
    configurable: true,
    get() { return html; },
    set(value) { html = String(value); current = makeInput(renderedSearchValue(html) ?? ''); },
  });
  host.querySelector = (selector) => (selector === '#wt-search-input' ? current : null);
  current = makeInput(renderedSearchValue(html) ?? '');
  return { get input() { return current; }, htmlValue: () => renderedSearchValue(html) };
}

// ---------------------------------------------------------------------------
// w664 §6 — workspace tree client hooks
// ---------------------------------------------------------------------------
test('v3 integration w664: persisted view is adopted and view changes persist through window-state', async () => {
  const h = createHarness({ tree: treeSnapshot({ view: 'blocked' }) });
  const { wt, model } = mountTree(h);
  assert.equal(model.view, 'blocked');
  assert.equal(wt.view, 'blocked', 'persisted smart view is adopted into wt.view after buildModel');
  const host = h.getElement('#v3-workspace-tree-host');
  assert.ok(host.innerHTML.includes('data-tree-view-body="blocked"'), 'pane renders the persisted view, not all_workspaces');
  assert.ok(host.innerHTML.includes('data-tree-smart-list="blocked"'));

  await h.api.workspaceTreeSetView('archived');
  assert.equal(h.windowStateCalls.length, 1, 'view change went through window-state');
  assert.deepEqual(h.windowStateCalls[0].patch, { view: 'archived' });
  assert.equal(h.windowStateCalls[0].windowId, 'pane-a');
  assert.equal(typeof h.windowStateCalls[0].expectedRevision, 'number');
  assert.equal(wt.view, 'archived');
  assert.equal(wt.model.view, 'archived', 'wt.view adopts the persisted model.view after success');
  assert.ok(host.innerHTML.includes('data-tree-view-body="archived"'));

  // All Workspaces from a workspace-scoped tree also clears the tree scope.
  const h2 = createHarness({ tree: treeSnapshot({ view: 'blocked', workspaceId: 'w1' }) });
  const mounted2 = mountTree(h2);
  assert.equal(mounted2.wt.model.workspaceId, 'w1');
  await h2.api.workspaceTreeSetView('all_workspaces');
  assert.deepEqual(h2.windowStateCalls[0].patch, { view: 'all_workspaces', workspaceId: null });
  assert.equal(mounted2.wt.model.workspaceId, null);
  assert.equal(mounted2.wt.model.view, 'all_workspaces');
  assert.equal(mounted2.wt.view, 'all_workspaces');

  // A failed save rolls the optimistic local view back to the persisted one.
  const h3 = createHarness({ tree: treeSnapshot({ view: 'blocked' }), windowStateFailure: true });
  const mounted3 = mountTree(h3);
  await h3.api.workspaceTreeSetView('archived');
  assert.equal(h3.windowStateCalls.length, 1);
  assert.equal(mounted3.wt.view, 'blocked', 'failed view save reverts wt.view');
  assert.equal(mounted3.wt.model.view, 'blocked');
  assert.ok(String(mounted3.wt.error || '').length > 0, 'the save error is surfaced through wt.error');
  assert.ok(h3.getElement('#v3-workspace-tree-host').innerHTML.includes('data-tree-view-body="blocked"'));
});

test('v3 integration w664: search input debounces 180 ms into window-state, preserves focus/caret, refocuses on clear, roving follows hits', async () => {
  const h = createHarness({ tree: treeSnapshot({ view: 'all_workspaces', searchQuery: '' }) });
  const { wt } = mountTree(h);
  const host = h.getElement('#v3-workspace-tree-host');
  assert.ok(host.innerHTML.includes('data-tree-search-input="1"'), 'search chrome is rendered');
  assert.equal((host.__listeners.get('input') || []).length, 1, 'ensureWorkspaceTreeHost binds one input listener');

  const input = { matches: (sel) => sel === '[data-tree-search-input]', value: 'a', selectionStart: 1, selectionEnd: 1 };
  const onInput = host.__listeners.get('input')[0];
  onInput({ target: input });
  input.value = 'al'; onInput({ target: input });
  input.value = 'alpha'; onInput({ target: input });
  assert.equal(h.windowStateCalls.length, 0, 'nothing saved before the debounce expires');
  const pending = [...h.timers.values()].filter((entry) => entry.ms === 180);
  assert.equal(pending.length, 1, 'three inputs coalesce into one pending 180 ms timer');
  assert.equal(h.api.hasPendingSearchTimer(), true);
  h.timers.delete(pending[0].id); pending[0].fn();
  await tick();

  assert.equal(h.windowStateCalls.length, 1);
  assert.deepEqual(h.windowStateCalls[0].patch, { searchQuery: 'alpha' });
  assert.equal(wt.model.searchQuery, 'alpha');
  assert.equal(wt.model.search.active, true);
  assert.equal(wt.view, 'all_workspaces', 'view is unchanged by the search save');
  assert.ok(host.innerHTML.includes('data-tree-search-results="1"'), 'search results re-render from the persisted query');
  const roving = host.innerHTML.match(/data-tree-row-target="([^"]+)" tabindex="0"/g) || [];
  assert.equal(roving.length, 1, 'exactly one roving tab stop on the flat hits');
  assert.ok(roving[0].includes(wt.model.search.results[0].key), 'the tab stop is the first rendered hit');
  assert.equal((host.innerHTML.match(/tabindex="0"/g) || []).length, 1);
  assert.equal(h.api.hasPendingSearchTimer(), false);

  // Flat hits cannot expand/collapse with Left/Right (optional §6 polish).
  const beforeKeys = h.windowStateCalls.length;
  h.api.handleWorkspaceTreeKeydown({
    key: 'ArrowRight', target: control({ treeOpen: wt.model.search.results[0].key }), preventDefault() {},
  });
  await tick();
  assert.equal(h.windowStateCalls.length, beforeKeys, 'ArrowRight never toggles expansion from a flat search hit');

  // A host.innerHTML replacement keeps search focus AND the caret selection.
  const oldInput = { matches: (sel) => sel === '[data-tree-search-input]', selectionStart: 2, selectionEnd: 4 };
  h.document.activeElement = oldInput;
  const newInput = {
    __focusCalls: [], __selection: null,
    focus(opts) { this.__focusCalls.push(opts); },
    setSelectionRange(start, end) { this.__selection = [start, end]; },
  };
  const defaultQuery = host.querySelector.bind(host);
  host.querySelector = (selector) => (selector === '#wt-search-input' ? newInput : null);
  wt.notice = 'Saved'; // forces a fresh pane HTML
  h.api.renderWorkspaceTree();
  assert.equal(newInput.__focusCalls.length, 1, 'the new search input is refocused');
  assert.equal(newInput.__focusCalls[0].preventScroll, true, 'refocus does not scroll the pane');
  assert.deepEqual(newInput.__selection, [2, 4], 'the caret/selection range is restored');
  wt.notice = null;
  host.querySelector = defaultQuery;
  h.document.activeElement = null;

  // The clear button cancels a pending debounce, saves '', and refocuses the field.
  const clearInput = { focusCalls: 0, focus() { this.focusCalls += 1; } };
  h.elements.set('#wt-search-input', clearInput);
  input.value = 'alpha2'; onInput({ target: input });
  assert.equal(h.api.hasPendingSearchTimer(), true);
  await h.api.handleWorkspaceTreeClick({ target: control({ treeSearchClear: '1' }), preventDefault() {} });
  assert.equal(h.api.hasPendingSearchTimer(), false, 'clear cancels the pending debounced edit');
  assert.deepEqual(h.windowStateCalls.at(-1).patch, { searchQuery: '' });
  assert.equal(clearInput.focusCalls, 1, 'the cleared search field is refocused');
  assert.equal(wt.model.searchQuery, '');
  assert.equal(wt.model.search.active, false);
  const callsAfterClear = h.windowStateCalls.length;
  await tick();
  for (const entry of [...h.timers.values()]) {
    if (entry.ms === 180) { h.timers.delete(entry.id); entry.fn(); }
  }
  await tick();
  assert.equal(h.windowStateCalls.length, callsAfterClear, 'the cancelled debounce never fires later');
  assert.ok(host.innerHTML.includes('data-tree-search-input="1"'));
  assert.equal(host.innerHTML.includes('data-tree-search-results="1"'), false, 'the tree is back after clear');
  const treeRoving = host.innerHTML.match(/data-tree-row-target="([^"]+)" tabindex="0"/g) || [];
  assert.equal(treeRoving.length, 1, 'roving moves back to a rendered tree row');
});

test('v3 integration w664: active-search flat hits never start a drag; the 500 ms long-press menu still arms', async () => {
  const h = createHarness({ tree: treeSnapshot({ view: 'all_workspaces', searchQuery: 'alpha' }) });
  const { wt } = mountTree(h);
  assert.equal(wt.model.search.active, true);
  const hitKey = wt.model.search.results[0].key;
  h.api.handleWorkspaceTreePointerDown({
    target: control({ treeRow: hitKey }), pointerType: 'mouse', button: 0, clientX: 1, clientY: 1, pointerId: 7,
  });
  assert.equal(h.api.getWorkspaceTreeDrag(), null, 'no drag is created from a flat search hit');
  const hold = [...h.timers.values()].filter((entry) => entry.ms === 500);
  assert.equal(hold.length, 1, 'the long-press menu timer is still armed before the drag guard');
  assert.equal(wt.menuKey, null);
  h.timers.delete(hold[0].id); hold[0].fn();
  await tick();
  assert.equal(wt.menuKey, hitKey, 'the long-press menu still opens on a hit');

  // Same handler, no query: a real tree row still arms a drag.
  const h2 = createHarness({ tree: treeSnapshot({ view: 'all_workspaces', searchQuery: '' }) });
  mountTree(h2);
  h2.api.handleWorkspaceTreePointerDown({
    target: control({ treeRow: 'project:p1' }), pointerType: 'mouse', button: 0, clientX: 1, clientY: 1, pointerId: 8,
  });
  assert.ok(h2.api.getWorkspaceTreeDrag(), 'without a query the same row still arms a drag');
});

// ---------------------------------------------------------------------------
// w679 audit follow-ups — F1 draft/caret, F2 save serialization, F3 stale GET
// ---------------------------------------------------------------------------
test('v3 integration w679 F1: the draft query and caret survive the debounced-save busy render (clamping input model)', async () => {
  const h = createHarness({ tree: treeSnapshot({ view: 'all_workspaces', searchQuery: '' }) });
  const { wt } = mountTree(h);
  const host = h.getElement('#v3-workspace-tree-host');
  const live = attachLiveSearchInput(h, host);
  const onInput = host.__listeners.get('input')[0];

  // The reader types 'alpha' in one burst; caret is at the end (offset 5).
  h.document.activeElement = live.input;
  live.input.value = 'alpha';
  live.input.selectionStart = 5;
  live.input.selectionEnd = 5;
  onInput({ target: live.input });
  fireSearchTimer(h);
  await tick(60);

  assert.equal(wt.model.searchQuery, 'alpha');
  assert.equal(live.input.value, 'alpha');
  assert.equal(live.input.selectionStart, 5, 'caret stays at offset 5 after the busy render + save');
  assert.equal(live.input.selectionEnd, 5);

  // One natural next keystroke at that caret appends (no 'balpha' prepend).
  const caret = live.input.selectionStart;
  live.input.value = live.input.value.slice(0, caret) + 'b' + live.input.value.slice(caret);
  live.input.selectionStart = caret + 1;
  live.input.selectionEnd = caret + 1;
  onInput({ target: live.input });
  fireSearchTimer(h);
  await tick(60);
  assert.deepEqual(h.windowStateCalls.at(-1).patch, { searchQuery: 'alphab' });
  assert.equal(wt.model.searchQuery, 'alphab', 'continuing to type persists the appended query');
});

test('v3 integration w679 F1b: an in-flight save paints the draft, and a keystroke during it is not lost', async () => {
  const h = createHarness({ tree: treeSnapshot({ view: 'all_workspaces', searchQuery: '' }), deferWindowState: true });
  const { wt } = mountTree(h);
  const host = h.getElement('#v3-workspace-tree-host');
  const live = attachLiveSearchInput(h, host);
  const onInput = host.__listeners.get('input')[0];

  h.document.activeElement = live.input;
  live.input.value = 'alpha';
  live.input.selectionStart = 5;
  live.input.selectionEnd = 5;
  onInput({ target: live.input });
  fireSearchTimer(h);
  await tick();
  assert.equal(h.windowStateRequests.length, 1);
  assert.equal(wt.busy, true);
  assert.equal(renderedSearchValue(host.innerHTML), 'alpha', 'the busy render paints the draft, not the old committed query');
  assert.equal(live.input.value, 'alpha');
  assert.equal(live.input.selectionStart, 5);

  // A keystroke during the in-flight save lands at the preserved caret.
  live.input.value = 'alphax';
  live.input.selectionStart = 6;
  live.input.selectionEnd = 6;
  onInput({ target: live.input });
  await h.windowStateRequests[0].settle();
  await tick();
  assert.equal(wt.model.searchQuery, 'alpha');
  assert.equal(renderedSearchValue(host.innerHTML), 'alphax', 'the newer draft stays painted after the older save commits');

  fireSearchTimer(h);
  await tick();
  assert.equal(h.windowStateRequests.length, 2, 'the newer draft is saved next');
  assert.deepEqual(h.windowStateRequests[1].body.patch, { searchQuery: 'alphax' });
  assert.equal(h.windowStateRequests[1].body.expectedRevision, 1);
  await h.windowStateRequests[1].settle();
  await tick();
  assert.equal(wt.model.searchQuery, 'alphax');
  assert.deepEqual(h.windowStateCalls.map((call) => call.patch.searchQuery), ['alpha', 'alphax']);
});

test('v3 integration w679 F2: window-state saves serialize with a refreshed expectedRevision; latest view/search intent wins without a false conflict notice', async () => {
  // (a) two quick view clicks: the second waits and then uses the refreshed revision.
  const h = createHarness({ tree: treeSnapshot({ view: 'blocked' }), deferWindowState: true });
  const { wt } = mountTree(h);
  const first = h.api.workspaceTreeSetView('archived');
  await tick();
  assert.equal(h.windowStateRequests.length, 1, 'first view write started');
  assert.equal(h.windowStateRequests[0].body.expectedRevision, 0);
  const second = h.api.workspaceTreeSetView('favorites');
  await tick();
  assert.equal(h.windowStateRequests.length, 1, 'the second write waits for the first response (serialized)');
  await h.windowStateRequests[0].settle();
  await tick();
  assert.equal(h.windowStateRequests.length, 2, 'the queued write starts after the revision refresh');
  assert.deepEqual(h.windowStateRequests[1].body.patch, { view: 'favorites' });
  assert.equal(h.windowStateRequests[1].body.expectedRevision, 1, 'expectedRevision was refreshed, not reused');
  await h.windowStateRequests[1].settle();
  await first; await second; await tick();
  assert.equal(wt.view, 'favorites', 'the latest view click wins');
  assert.equal(wt.model.view, 'favorites');
  assert.equal(h.tree.windows['pane-a'].view, 'favorites');
  assert.equal(h.tree.windowRevisions['pane-a'], 2);
  assert.doesNotMatch(String(wt.notice || ''), /changed elsewhere/i, 'no self-inflicted changed-elsewhere notice');

  // (b) a view click while a debounced search save is in flight is queued, not dropped.
  const h2 = createHarness({ tree: treeSnapshot({ view: 'all_workspaces', searchQuery: '' }), deferWindowState: true });
  const mounted = mountTree(h2);
  const host = h2.getElement('#v3-workspace-tree-host');
  const onInput = host.__listeners.get('input')[0];
  onInput({ target: searchInput('alpha') });
  fireSearchTimer(h2);
  await tick();
  assert.equal(h2.windowStateRequests.length, 1);
  assert.deepEqual(h2.windowStateRequests[0].body.patch, { searchQuery: 'alpha' });
  const click = h2.api.workspaceTreeSetView('favorites');
  await tick();
  assert.equal(h2.windowStateRequests.length, 1, 'view click is queued behind the in-flight search save');
  await h2.windowStateRequests[0].settle();
  await tick();
  assert.equal(h2.windowStateRequests.length, 2);
  assert.deepEqual(h2.windowStateRequests[1].body.patch, { view: 'favorites' });
  assert.equal(h2.windowStateRequests[1].body.expectedRevision, 1);
  await h2.windowStateRequests[1].settle();
  await click; await tick();
  assert.equal(mounted.wt.model.searchQuery, 'alpha');
  assert.equal(mounted.wt.view, 'favorites');
  assert.equal(h2.tree.windows['pane-a'].view, 'favorites');
  assert.doesNotMatch(String(mounted.wt.notice || ''), /changed elsewhere/i);
});

test('v3 integration w679 F3: a stale in-flight GET snapshot cannot overwrite a newer accepted view', async () => {
  const h = createHarness({ tree: treeSnapshot({ view: 'blocked' }), deferSnapshot: true });
  const { wt } = mountTree(h);
  const loadPromise = h.api.loadWorkspaceTree({ silent: true });
  await tick();
  assert.equal(h.snapshotRequests.length, 1);
  const staleSnapshot = h.snapshotRequests[0].snapshot;
  assert.equal(staleSnapshot.windows['pane-a'].view, 'blocked');

  await h.api.workspaceTreeSetView('archived');
  await tick();
  assert.equal(wt.view, 'archived');
  assert.equal(wt.model.view, 'archived');
  assert.equal(h.tree.windows['pane-a'].view, 'archived');
  assert.equal(h.tree.windowRevisions['pane-a'], 1);

  h.snapshotRequests[0].respond({ ok: true, snapshot: staleSnapshot }, 200);
  await loadPromise;
  await tick();
  assert.equal(wt.view, 'archived', 'stale GET snapshot is discarded, not adopted');
  assert.equal(wt.model.view, 'archived');
  assert.equal(wt.snapshot.windowRevisions['pane-a'], 1);
  assert.equal(wt.loading, false, 'loading is not stuck after invalidation');
  assert.ok(h.getElement('#v3-workspace-tree-host').innerHTML.includes('data-tree-view-body="archived"'));
});

// ---------------------------------------------------------------------------
// w674 F1 — legacy rich preference migration through the real controller
// ---------------------------------------------------------------------------
function richMessage(id, outputText) {
  return {
    id, title: 'Synthetic readout', output_text: outputText, status: 'completed',
    created_at: '2026-12-24T09:00:00.000Z', attachments: [], goals: [],
  };
}

function makeRichElement(tag) {
  const attrs = {};
  const el = {
    tagName: String(tag).toUpperCase(),
    getAttribute(name) { return hasOwn(attrs, name) ? attrs[name] : null; },
    setAttribute(name, value) { attrs[name] = String(value); },
    removeAttribute(name) { delete attrs[name]; },
    addEventListener() {}, removeEventListener() {},
    querySelectorAll() { return []; },
    querySelector() { return null; },
    closest() { return null; },
  };
  return el;
}

// Minimal parser for the renderer's list-block sections: enough for the real
// createRichController to find [data-rich-list-view], panels and view buttons.
function parseRichBlocks(html) {
  const blocks = [];
  const sectionRe = /<section\b[^>]*\bdata-rich-list-view="(table|original)"[^>]*>/g;
  const matches = [...html.matchAll(sectionRe)];
  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i];
    const openTag = match[0];
    const idMatch = /\bdata-block-id="([^"]+)"/.exec(openTag);
    if (!idMatch) continue;
    const id = idMatch[1];
    const chunk = html.slice(match.index, i + 1 < matches.length ? matches[i + 1].index : html.length);
    const panels = [];
    for (const panelMatch of chunk.matchAll(/<div\b[^>]*\bdata-rich-panel="(table|original)"[^>]*>/g)) {
      if (!panelMatch[0].includes(`id="${id}-panel-`)) continue;
      const panel = makeRichElement('div');
      panel.setAttribute('data-rich-panel', panelMatch[1]);
      if (/\shidden(?=[\s>])/.test(panelMatch[0])) panel.setAttribute('hidden', '');
      panels.push(panel);
    }
    const viewButtons = [];
    for (const buttonMatch of chunk.matchAll(/<button\b[^>]*\bdata-rich-view-button="(table|original)"[^>]*>/g)) {
      if (!buttonMatch[0].includes(`data-rich-block="${id}"`)) continue;
      const pressed = (/\baria-pressed="(true|false)"/.exec(buttonMatch[0]) || [])[1] || 'false';
      const button = makeRichElement('button');
      button.setAttribute('data-rich-view-button', buttonMatch[1]);
      button.setAttribute('data-rich-block', id);
      button.setAttribute('aria-pressed', pressed);
      viewButtons.push(button);
    }
    const block = makeRichElement('section');
    block.setAttribute('data-block-id', id);
    block.setAttribute('data-rich-list-view', match[1]);
    block.querySelectorAll = (selector) => {
      if (selector === '[data-rich-panel]') return panels;
      if (selector === '[data-rich-view-button]') return viewButtons;
      return [];
    };
    blocks.push(block);
  }
  return blocks;
}

function makeRichResponseNode(id, html) {
  const attrs = { 'data-rich-output': id };
  const node = {
    attrs, blocks: [], listeners: new Map(),
    ownerDocument: undefined,
    getAttribute(name) { return hasOwn(attrs, name) ? attrs[name] : null; },
    setAttribute(name, value) { attrs[name] = String(value); },
    addEventListener(type, fn) { const arr = this.listeners.get(type) || []; arr.push(fn); this.listeners.set(type, arr); },
    removeEventListener() {},
    querySelectorAll(selector) { if (selector === '[data-rich-list-view]') return this.blocks; return []; },
    querySelector() { return null; },
    contains() { return false; },
    get innerHTML() { return this._html; },
    set innerHTML(value) { this._html = String(value); this.blocks = parseRichBlocks(this._html); },
  };
  node.innerHTML = html;
  return node;
}

function makeMessageNode(id, responseNode) {
  const attrs = { 'data-rich-message': String(id) };
  return {
    getAttribute(name) { return hasOwn(attrs, name) ? attrs[name] : null; },
    setAttribute(name, value) { attrs[name] = String(value); },
    querySelector(selector) { return selector === '.rich-response[data-rich-output]' ? responseNode : null; },
    querySelectorAll() { return []; },
  };
}

function bindRichMessages(h, items) {
  h.api.state.messages = items.map((item) => item.m);
  const responseNodes = items.map((item) => makeRichResponseNode(item.m.id, item.html));
  const messageNodes = items.map((item, i) => makeMessageNode(item.m.id, responseNodes[i]));
  const shell = {
    querySelectorAll(selector) {
      if (selector === '.message.assistant[data-rich-message]') return messageNodes;
      if (selector === '.rich-response[data-rich-output]') return responseNodes;
      return [];
    },
    querySelector(selector) {
      if (selector === '.rich-response[data-rich-output]') return responseNodes[0] || null;
      return null;
    },
  };
  return { shell, responseNodes, messageNodes };
}

function richBlock(node, blockId) {
  return node.blocks.find((block) => block.getAttribute('data-block-id') === blockId) || null;
}

function richViewState(node, blockId) {
  const block = richBlock(node, blockId);
  assert.ok(block, `rendered block ${blockId} exists`);
  const original = block.querySelectorAll('[data-rich-view-button]').find((button) => button.getAttribute('data-rich-view-button') === 'original');
  return {
    view: block.getAttribute('data-rich-list-view'),
    originalPressed: original ? original.getAttribute('aria-pressed') : null,
    tableHidden: block.querySelectorAll('[data-rich-panel]').find((panel) => panel.getAttribute('data-rich-panel') === 'table')?.getAttribute('hidden') !== null,
  };
}

function legacyPair(markdown, messageId) {
  const prefix = richResponses.richMessagePrefix(messageId);
  const raw = renderRichResponse(markdown, { blockIdPrefix: prefix });
  const stable = richResponses.richStabilizeBlockIds(raw, prefix);
  const index = raw.blockIds.findIndex((entry) => entry.type === 'list');
  assert.ok(index >= 0, 'fixture has a list block');
  return {
    prefix, index,
    legacyId: raw.blockIds[index].id,
    stableId: stable.blockIds[index].id,
  };
}

function storedRichPrefs(h) {
  const raw = h.storage.get('shall.rich.views.v1');
  return raw ? JSON.parse(raw) : null;
}

test('v3 integration w674 F1: a legacy content-hash Original choice is honoured by the real controller and persisted under the stable id on first bind', () => {
  const markdown = '## Readout\n\n- one\n- two\n\nAfter the list.';
  const messageId = 'msg-legacy-bind';
  const pair = legacyPair(markdown, messageId);
  assert.notEqual(pair.legacyId, pair.stableId);

  const h = createHarness({
    storage: { 'shall.rich.views.v1': JSON.stringify({ defaultView: 'table', blocks: { [pair.legacyId]: 'original' } }) },
  });
  const m = richMessage(messageId, markdown);
  h.api.state.messages = [m];
  const html = h.api.richMessageOutputHtml(m);
  assert.ok(html.includes('data-rich-list-view="original"'), 'the pure helper already honours the legacy preference');
  const { shell, responseNodes } = bindRichMessages(h, [{ m, html }]);
  h.api.richBindChatOutputs(shell);

  const stateAfterBind = richViewState(responseNodes[0], pair.stableId);
  assert.equal(stateAfterBind.view, 'original', 'the real controller.applyPreferences must not reset legacy Original to Table');
  assert.equal(stateAfterBind.originalPressed, 'true', 'aria-pressed follows the migrated choice');
  assert.equal(stateAfterBind.tableHidden, true);
  assert.equal(h.api.getRichControllers().has(messageId), true, 'a real controller is bound for the message');

  const stored = storedRichPrefs(h);
  assert.equal(stored.blocks[pair.stableId], 'original', 'the legacy view is persisted under the stable ordinal key');
  assert.equal(hasOwn(stored.blocks, pair.legacyId), false, 'the superseded content-hash key is removed');
  assert.equal(stored.defaultView, 'table');
});

test('v3 integration w674 F1: explicit stable keys win and are never overridden by a legacy content-hash key', () => {
  const markdown = '## Readout\n\n- one\n- two\n\nAfter the list.';
  const cases = [
    { messageId: 'msg-stable-wins-table', stableView: 'table', legacyView: 'original', expected: 'table' },
    { messageId: 'msg-stable-wins-original', stableView: 'original', legacyView: 'table', expected: 'original' },
  ];
  for (const entry of cases) {
    const pair = legacyPair(markdown, entry.messageId);
    const h = createHarness({
      storage: {
        'shall.rich.views.v1': JSON.stringify({
          defaultView: 'table', blocks: { [pair.stableId]: entry.stableView, [pair.legacyId]: entry.legacyView },
        }),
      },
    });
    const m = richMessage(entry.messageId, markdown);
    h.api.state.messages = [m];
    const html = h.api.richMessageOutputHtml(m);
    const { shell, responseNodes } = bindRichMessages(h, [{ m, html }]);
    h.api.richBindChatOutputs(shell);

    assert.equal(richViewState(responseNodes[0], pair.stableId).view, entry.expected, `explicit stable key (${entry.stableView}) wins`);
    const stored = storedRichPrefs(h);
    assert.equal(stored.blocks[pair.stableId], entry.stableView, 'the explicit stable value is unchanged');
    assert.equal(hasOwn(stored.blocks, pair.legacyId), false, 'the superseded legacy key is cleared');
  }
});

test('v3 integration w674 F1: the post-patch applyPreferences keeps a migrated Original across streaming growth, and migrates a legacy key first seen on patch', async () => {
  const v1 = '## Readout\n\n- one\n- two';
  const v2 = '## Readout\n\n- one\n- two\n- three';
  const messageId = 'msg-legacy-patch';
  const pair1 = legacyPair(v1, messageId);
  const pair2 = legacyPair(v2, messageId);
  assert.equal(pair1.stableId, pair2.stableId, 'append-only growth keeps the stable list id');
  assert.notEqual(pair1.legacyId, pair2.legacyId, 'the renderer content hash changes as the list grows');

  // (a) legacy Original observed at bind survives the streamed patch.
  const h = createHarness({
    storage: { 'shall.rich.views.v1': JSON.stringify({ defaultView: 'table', blocks: { [pair1.legacyId]: 'original' } }) },
  });
  const m = richMessage(messageId, v1);
  h.api.state.messages = [m];
  const { shell, responseNodes } = bindRichMessages(h, [{ m, html: h.api.richMessageOutputHtml(m) }]);
  h.api.richBindChatOutputs(shell);
  assert.equal(richViewState(responseNodes[0], pair1.stableId).view, 'original', 'bind migrates the legacy preference');
  const el = { querySelector(selector) { return selector === ':scope > .chat-shell' ? shell : null; } };
  h.api.richRememberChatShell(el, 'p1|c1');

  m.output_text = v2;
  assert.equal(h.api.richPatchChat(shell), true, 'the streamed output patch is applied');
  const patched = richViewState(responseNodes[0], pair1.stableId);
  assert.equal(patched.view, 'original', 'post-patch applyPreferences reads the stable key and keeps Original');
  assert.equal(patched.originalPressed, 'true');
  assert.equal(responseNodes[0].blocks.some((block) => block.getAttribute('data-block-id') === pair1.stableId), true);
  assert.equal(storedRichPrefs(h).blocks[pair1.stableId], 'original');

  // (b) a legacy key for the grown content that first appears at patch time is migrated too.
  const h2 = createHarness();
  const m2 = richMessage('msg-legacy-patch-late', v1);
  h2.api.state.messages = [m2];
  const pairB1 = legacyPair(v1, m2.id);
  const pairB2 = legacyPair(v2, m2.id);
  const bound2 = bindRichMessages(h2, [{ m: m2, html: h2.api.richMessageOutputHtml(m2) }]);
  h2.api.richBindChatOutputs(bound2.shell);
  assert.equal(richViewState(bound2.responseNodes[0], pairB1.stableId).view, 'table', 'default Table before any preference');
  const el2 = { querySelector(selector) { return selector === ':scope > .chat-shell' ? bound2.shell : null; } };
  h2.api.richRememberChatShell(el2, 'p1|c1');

  h2.api.richPreferences().setView(pairB2.legacyId, 'original');
  m2.output_text = v2;
  assert.equal(h2.api.richPatchChat(bound2.shell), true, 'the streamed output patch is applied');
  assert.equal(richViewState(bound2.responseNodes[0], pairB2.stableId).view, 'original', 'post-patch migration honours the legacy key');
  const stored2 = storedRichPrefs(h2);
  assert.equal(stored2.blocks[pairB2.stableId], 'original');
  assert.equal(hasOwn(stored2.blocks, pairB2.legacyId), false);
});

test('v3 integration w674 F1: a nested list legacy content-hash preference maps to its structural stable id', () => {
  const markdown = 'Intro\n\n> - nested a\n> - nested b\n\nAfter.';
  const messageId = 'msg-legacy-nested';
  const prefix = richResponses.richMessagePrefix(messageId);
  const raw = renderRichResponse(markdown, { blockIdPrefix: prefix });
  const stable = richResponses.richStabilizeBlockIds(raw, prefix);
  const index = raw.blockIds.findIndex((entry) => entry.path.includes('blocks[') && entry.path.includes('.blocks['));
  assert.ok(index >= 0, 'fixture has a nested list block');
  const legacyId = raw.blockIds[index].id;
  const stableId = stable.blockIds[index].id;
  assert.ok(stableId.includes('-b') && stableId.includes('-k'), `nested stable id is structural: ${stableId}`);

  const h = createHarness({
    storage: { 'shall.rich.views.v1': JSON.stringify({ defaultView: 'table', blocks: { [legacyId]: 'original' } }) },
  });
  const m = richMessage(messageId, markdown);
  h.api.state.messages = [m];
  const { shell, responseNodes } = bindRichMessages(h, [{ m, html: h.api.richMessageOutputHtml(m) }]);
  h.api.richBindChatOutputs(shell);
  assert.equal(richViewState(responseNodes[0], stableId).view, 'original', 'nested legacy Original is honoured');
  assert.equal(storedRichPrefs(h).blocks[stableId], 'original', 'nested stable structural id is persisted');
});
