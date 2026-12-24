// V6.5 UI integrations (w61) — static wiring checks + a VM of the REAL
// v3-client.js source (imports stripped, the real pluginDiscover/updateCenter/
// logoMotion module exports supplied in the VM context) with a mocked fetch.
//
// The VM drives the actual client functions: loadPlugins → Discover list/search/
// detail/favorite/invoke, the composer Tools picker, Settings → Updates &
// Versions (controller, consent hidden, active-task gate, channel, errors),
// Appearance → Logo motion, and the w62 shell quick controls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as routeModel from '../src/experienceRoute.js';
import * as pluginDiscover from '../src/pluginDiscover.js';
import * as updateCenter from '../src/updateCenter.js';
import * as logoMotion from '../src/logoMotion.js';
import { CATALOG_ENTRIES, CATALOG_VERSION, CATALOG_AS_OF } from '../../../packages/shall-plugins/src/catalog.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const TOKEN = 'ab'.repeat(32);
const CANDIDATE_ID = '1.1.0-abcdef123456';
const BACKUP_ID = 'backup-0123456789ab';

const count = (haystack, needle) => haystack.split(needle).length - 1;
function sliceBetween(start, end) {
  const a = SOURCE.indexOf(start);
  assert.ok(a >= 0, `missing start marker: ${start}`);
  const b = SOURCE.indexOf(end, a + start.length);
  assert.ok(b > a, `missing end marker after ${start}: ${end}`);
  return SOURCE.slice(a, b);
}

// ---------------------------------------------------------------------------
// Static wiring checks
// ---------------------------------------------------------------------------
test('V6.5 UI integration: client imports the three pure modules and wires the exact w60 HTTP contract', () => {
  assert.ok(SOURCE.includes("from './pluginDiscover.js'"), 'imports pluginDiscover.js (served at /v3/pluginDiscover.js)');
  assert.ok(SOURCE.includes("from './updateCenter.js'"), 'imports updateCenter.js (served at /v3/updateCenter.js)');
  assert.ok(SOURCE.includes("from './logoMotion.js'"), 'imports logoMotion.js (served at /v3/logoMotion.js)');
  for (const symbol of [
    'pluginDiscoverCss', 'createDiscoverState', 'discoverReducer', 'buildDiscoverModel', 'renderDiscover',
    'createToolsPickerState', 'toolsPickerReducer', 'buildToolsPickerModel', 'renderToolsPicker',
    'discoverKeydown', 'toolsPickerKeydown', 'discoverActionFromDataset', 'toolsActionFromDataset',
  ]) assert.ok(SOURCE.includes(symbol), `pluginDiscover symbol wired: ${symbol}`);
  for (const symbol of ['createUpdateCenterController', 'UPDATE_CENTER_STYLES']) assert.ok(SOURCE.includes(symbol), `updateCenter symbol wired: ${symbol}`);
  for (const symbol of ['logoMotionSettingState', 'themeQuickControlState', 'languageQuickControlState', 'normalizeLogoMotionPreference', 'LOGO_MOTION_SETTING_KEY']) {
    assert.ok(SOURCE.includes(symbol), `logoMotion symbol wired: ${symbol}`);
  }

  // Exact w60 contract paths.
  assert.ok(SOURCE.includes("api('/api/v1/plugins/catalog')"));
  assert.ok(SOURCE.includes("api('/api/v1/plugins/adapters/status')"));
  assert.ok(SOURCE.includes('`/api/v1/plugins/${encodeURIComponent(pluginId)}/action`'));
  assert.ok(SOURCE.includes('{ actionId, params: {} }'), 'plugin action body is {actionId, params}');
  for (const route of ['status', 'check', 'preview', 'apply', 'rollback', 'channel']) {
    assert.ok(SOURCE.includes(`'/api/v1/updates/${route}'`), `updates route wired: /api/v1/updates/${route}`);
  }
  assert.ok(SOURCE.includes("getActiveTasks: async () =>"), 'active tasks adapter exists');
  assert.ok(SOURCE.includes("body: { consentToken: p.consentToken }"), 'apply body carries only the consent token');
  assert.ok(!SOURCE.includes('JSON.stringify(p.consentToken'), 'token is never stringified outside the request body');
  assert.ok(SOURCE.includes("body: { confirm: true }"), 'rollback requires explicit confirm:true');
  assert.ok(SOURCE.includes("body: { channel: p.channel }"), 'channel body is {channel}');
});

test('V6.5 UI integration: Discover/Tools/Settings hooks and protected w35/w47/w52 surfaces stay intact', () => {
  // Discover host
  assert.ok(SOURCE.includes('function handlePluginDiscoverClick(t)'));
  assert.ok(SOURCE.includes("findPluginDiscoverButton(previous)") || SOURCE.includes('findPluginDiscoverButton'));
  assert.ok(SOURCE.includes('function handlePluginDiscoverKeydown(e)'));
  assert.ok(SOURCE.includes('function handlePluginDiscoverInput(e)'));
  assert.ok(SOURCE.includes('discoverReducer(ensureDiscoverUi(), mapped)'));
  assert.ok(SOURCE.includes('discoverKeydown(ui, e.key, { visibleIds: model.visibleIds || [], grid: ui.layout === \'grid\''));
  assert.ok(SOURCE.includes("if (state.view !== 'plugins' || pluginsTab !== 'discover'"));
  assert.ok(SOURCE.includes('if (action === \'primary\' || action === \'run-action\')'));
  assert.ok(SOURCE.includes("if (intent === 'enable')"));
  assert.ok(SOURCE.includes("if (intent === 'setup')"));
  assert.ok(SOURCE.includes("toast('Credential setup is not available in this build yet. No connection was made.')"));
  assert.ok(SOURCE.includes("toast('Disconnect is not available from this screen yet. No credential was changed.')"));
  assert.ok(SOURCE.includes('data-plugin-tab="discover"') && SOURCE.includes('data-plugin-tab="installed"'));
  assert.ok(SOURCE.includes('data-plugin-discover-retry'));

  // Tools picker is injected into the real static composer wrapper, not view HTML.
  assert.ok(SOURCE.includes("let host = $('#v3-tools-picker')"));
  assert.ok(SOURCE.includes("const wrap = $('#v3-composer-wrap')"));
  assert.ok(SOURCE.includes("wrap.querySelector('.composer')"));
  assert.ok(SOURCE.includes('wrap.insertBefore(host, composer)'));
  assert.ok(SOURCE.includes('host.addEventListener(\'click\', handleToolsPickerClick)'));
  assert.ok(SOURCE.includes('host.addEventListener(\'input\', handleToolsPickerInput)'));
  assert.ok(SOURCE.includes('host.addEventListener(\'keydown\', handleToolsPickerKeydown)'));
  assert.ok(SOURCE.includes('buildToolsPickerModel({ tools, adapters, catalog: discoverData.catalog, state: ensureToolsPickerUiState() })'));
  assert.ok(SOURCE.includes('syncToolsScope();'));
  assert.ok(SOURCE.includes('if (typeof renderToolsPickerHost === \'function\') renderToolsPickerHost();'), 'picker is refreshed with the queue UI');
  assert.ok(SOURCE.includes('function toolsScopeRestrictions()'));
  assert.ok(SOURCE.includes('workspace: ws ?') && SOURCE.includes('project: project ?') && SOURCE.includes('agent: agentId ?'));

  // Settings → Updates & Versions + Appearance → Logo motion
  assert.ok(SOURCE.includes('id="v3-updates-mount"'));
  assert.ok(SOURCE.includes('${updatesSettingsHtml()}'));
  assert.ok(SOURCE.includes('${logoMotionSettingsHtml()}'));
  assert.ok(SOURCE.includes('data-logo-motion-set="${esc(option.value)}"'));
  assert.ok(SOURCE.includes('aria-pressed="${option.selected ? \'true\' : \'false\'}"'));
  assert.ok(SOURCE.includes("if (t.dataset.updateAction) { handleUpdateCenterClick(t); return; }"));
  assert.ok(SOURCE.includes("if (t.dataset.logoMotionSet) { applyLogoMotionPreference(t.dataset.logoMotionSet); return; }"));
  assert.ok(SOURCE.includes('refreshUpdatesForSettings()'), 'Settings opens with a status refresh');
  assert.ok(SOURCE.includes("if (state.view === 'settings' && updatesController && e.key === 'Escape'"), 'Escape cancels an update confirmation');
  assert.ok(SOURCE.includes("runtime.setPreference(pref)"), 'logo motion uses the installed runtime setPreference');
  assert.ok(SOURCE.includes('window.__shallLogoMotionRuntime__'));

  // w62 shell quick controls: global handlers, immediate light <-> dark toggle.
  assert.ok(SOURCE.includes("document.addEventListener('click', (e) => {"));
  assert.ok(SOURCE.includes("target.closest('[data-quick-theme]')"));
  assert.ok(SOURCE.includes("target.closest('[data-quick-locale]')"));
  assert.ok(SOURCE.includes('function handleQuickControlKeydown(e)'));
  assert.ok(SOURCE.includes("const next = current === 'dark' ? 'light' : 'dark';"), 'quick theme is an immediate light/dark toggle, not the System cycle');
  assert.ok(SOURCE.includes('`Theme: ${currentLabel}. Activate to switch to ${nextLabel}.`'));
  assert.ok(SOURCE.includes('`المظهر: ${currentLabel}. التبديل إلى ${nextLabel}.`'));
  assert.ok(SOURCE.includes("'Appearance and language'") && SOURCE.includes("'المظهر واللغة'"));
  assert.ok(SOURCE.includes("document.querySelector('#v3-quick-controls')"));
  assert.ok(SOURCE.includes('if (legacyThemeToggle && legacyThemeToggle.hidden !== true'), 'legacy theme toggle lookup is guarded for the hidden compat anchor');
  assert.ok(!SOURCE.includes("  $('#v3-theme-toggle').addEventListener('click'"), 'no unguarded old theme toggle listener');

  // Preserve the w35 navigation, w47 auth/lock and w52 queue/goals wiring.
  for (const marker of ['navigateAction', 'applyRouteChange', 'bootNavigation', 'ensureShellNavigation',
    'renderLockScreen', 'lockShall', 'applyAccountScope', 'authContentAllowed', 'renderQueueUi',
    'queueRowHtml', 'ensureComposerGoalButton', 'openGoalPickerModal', 'sendPrompt']) {
    assert.ok(SOURCE.includes(marker), `preserved marker: ${marker}`);
  }
  assert.ok(SOURCE.includes("if (!authContentAllowed()) { host.innerHTML = ''; host.hidden = true; return; }"), 'Tools picker hides when the account is locked');
  assert.ok(SOURCE.includes("if (state.view === 'plugins' && pluginsTab === 'discover')"), 'Discover keyboard/input is scoped to its view');
  assert.ok(SOURCE.includes('ensureQueueUi();') && SOURCE.includes('ensureComposerGoalButton();'));
});

test('V6.5 UI integration CSS: hosts align with the 820px composer column and remain theme-token responsive', () => {
  for (const sel of ['.plugins-tabs', '.plugins-note', '#v3-plugin-discover-host', '#v3-tools-picker', '#v3-updates-mount', '.logo-motion-setting']) {
    assert.ok(CSS.includes(sel), `missing CSS for ${sel}`);
  }
  assert.ok(CSS.includes('#v3-tools-picker { max-width: 820px; margin: 0 auto 6px;'), 'Tools picker aligns with the composer column');
  assert.ok(CSS.includes('#v3-updates-mount { min-width: 0; grid-column: 1 / -1; }'), 'updates card spans the settings grid');
  const tail = CSS.slice(CSS.indexOf('V6.5 — Plugins → Discover host'));
  assert.ok(tail.includes('@media (max-width: 620px)'), 'mobile rules exist');
  assert.ok(tail.includes('min-height: 38px;'), 'mobile tap targets are 38px');
  assert.ok(tail.includes('var(--line)') && tail.includes('var(--surface)'), 'host styles use the v3 theme tokens');
  assert.ok(!/#[0-9a-fA-F]{3,8}\s*[;,)]/.test(tail), 'host styles add no fixed colour literals');
  assert.ok(!tail.includes('@import') && !tail.includes('url('), 'no external CSS assets');
});

// ---------------------------------------------------------------------------
// VM harness: real v3-client.js source + real module exports + mocked fetch
// ---------------------------------------------------------------------------
const tick = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
async function waitFor(predicate, label = 'condition', tries = 400) {
  for (let i = 0; i < tries; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for ${label}`);
}

function createHarness() {
  const elements = new Map();
  const missingSelectors = new Set(['#v3-header-tabs', '#v3-workspace-picker', '#v3-nav-alert', '#v3-route-status', '#v3-nav-style']);
  const quickThemeButtons = [];
  const quickLocaleButtons = [];
  let document;

  function makeElement(tag) {
    const listeners = new Map();
    const classes = new Set();
    const attrs = {};
    let id = '';
    const el = {
      tagName: String(tag).toUpperCase(),
      innerHTML: '', textContent: '', value: '', hidden: false, className: '', disabled: false,
      style: {}, dataset: {}, scrollHeight: 0, scrollTop: 0, clientHeight: 0, offsetParent: null,
      checked: false, inert: false, selectionStart: 0, selectionEnd: 0,
      classList: {
        add(...names) { names.forEach((name) => classes.add(name)); },
        remove(...names) { names.forEach((name) => classes.delete(name)); },
        toggle(name, force) { const on = force === undefined ? !classes.has(name) : Boolean(force); if (on) classes.add(name); else classes.delete(name); return on; },
        contains(name) { return classes.has(name); },
      },
      setAttribute(name, value) {
        attrs[name] = String(value);
        this[`attr:${name}`] = String(value);
        if (name.startsWith('data-')) {
          const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          this.dataset[camel] = String(value);
        }
      },
      getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : (this[`attr:${name}`] ?? null); },
      removeAttribute(name) { delete attrs[name]; delete this[`attr:${name}`]; },
      addEventListener(type, fn) { const arr = listeners.get(type) || []; arr.push(fn); listeners.set(type, arr); },
      removeEventListener() {},
      dispatch(type, event = {}) { for (const fn of listeners.get(type) || []) fn(event); },
      appendChild() {}, insertBefore() {}, remove() {},
      focus() { if (document) document.activeElement = el; },
      blur() {}, click() {}, scrollIntoView() {},
      setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
      querySelector() { return null; }, querySelectorAll() { return []; },
      closest() { return null; }, contains() { return false; },
      getBoundingClientRect() { return { left: 12, top: 700, bottom: 740, right: 200, width: 188, height: 40 }; },
    };
    Object.defineProperty(el, 'id', {
      enumerable: true,
      get() { return id; },
      set(value) { id = value; if (value) elements.set(`#${value}`, el); },
    });
    return el;
  }

  for (const id of ['v3-modal', 'v3-palette', 'v3-toast']) { const el = makeElement('div'); el.id = id; el.hidden = true; }
  function getOrCreate(selector) {
    if (elements.has(selector)) return elements.get(selector);
    if (missingSelectors.has(selector)) return null;
    const el = makeElement('div');
    if (selector.startsWith('#')) el.id = selector.slice(1);
    elements.set(selector, el);
    return el;
  }
  const documentListeners = new Map();
  const documentElement = {
    lang: 'en', dir: 'ltr', dataset: {}, clientWidth: 1200, clientHeight: 800, _attrs: {},
    setAttribute(name, value) {
      this._attrs[name] = String(value);
      if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = String(value);
    },
    getAttribute(name) {
      if (name.startsWith('data-')) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        if (Object.prototype.hasOwnProperty.call(this.dataset, camel)) return this.dataset[camel];
      }
      return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null;
    },
    removeAttribute(name) { delete this._attrs[name]; },
  };
  document = {
    documentElement,
    body: makeElement('body'), head: makeElement('head'),
    activeElement: null,
    createElement(tag) { return makeElement(tag); },
    querySelector(selector) { return getOrCreate(selector); },
    querySelectorAll(selector) {
      if (selector === '[data-quick-theme]') return quickThemeButtons;
      if (selector === '[data-quick-locale]') return quickLocaleButtons;
      return [];
    },
    getElementById(id) { return getOrCreate(`#${id}`); },
    addEventListener(type, fn) { const arr = documentListeners.get(type) || []; arr.push(fn); documentListeners.set(type, arr); },
    dispatch(type, event) { for (const fn of documentListeners.get(type) || []) fn(event); },
    contains() { return true; },
  };

  const loc = { pathname: '/v3', search: '', hash: '', href: 'http://127.0.0.1:3995/v3', origin: 'http://127.0.0.1:3995' };
  loc.assign = () => {}; loc.reload = () => {};
  function setUrl(value) {
    const u = new URL(value, 'http://127.0.0.1:3995');
    loc.pathname = u.pathname; loc.search = u.search; loc.hash = u.hash; loc.href = u.href; loc.origin = u.origin;
  }
  setUrl('/v3');

  const storage = new Map();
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

  // --- fixtures -------------------------------------------------------------
  const catalogPayload = JSON.parse(JSON.stringify({
    version: CATALOG_VERSION, asOf: CATALOG_AS_OF, count: CATALOG_ENTRIES.length, entries: CATALOG_ENTRIES,
  }));
  const adaptersPayload = JSON.parse(JSON.stringify({
    records: {
      git: { enabled: true, installed: true, health: { ok: true, data: { version: 'git version 2.47.0' } }, checkedAt: '2026-12-21T10:00:00.000Z', canDisconnect: false },
      github: { enabled: false, installed: true, credential: 'missing', checkedAt: '2026-12-21T10:00:00.000Z' },
    },
    tools: [
      { name: 'git.status', adapterId: 'git', actionId: 'status', access: 'read', risk: 'low' },
      { name: 'git.diff', adapterId: 'git', actionId: 'diff', access: 'read', risk: 'low' },
      { name: 'github.repos.list', adapterId: 'github', actionId: 'repos.list', access: 'read' },
    ],
  }));
  const mock = {
    version: '1.0.0', channel: 'stable', revision: 3, backupId: null, activeTasks: 0,
    updatesStatus404: false, checkError: null, actionError: null,
  };
  function statusPayload() {
    return {
      ok: true, installId: 'install-1', version: mock.version, channel: mock.channel,
      dataSchemaVersion: 1, revision: mock.revision, autoInstall: false, backupId: mock.backupId,
      previousVersion: null, installedAt: '2026-12-01T00:00:00.000Z',
      stagedCandidates: { stable: [CANDIDATE_ID], beta: [], development: [] }, backups: [],
      pendingConsent: false,
      audit: { count: 1, recent: [{ at: '2026-12-21T11:59:00.000Z', action: 'init', outcome: 'success', code: null, fromVersion: null, toVersion: '1.0.0', candidateId: null }] },
      activeTasks: mock.activeTasks,
    };
  }
  function checkPayload() {
    return {
      ok: true, available: true, candidateId: CANDIDATE_ID, channel: 'stable', version: '1.1.0', fromVersion: '1.0.0',
      kind: 'upgrade', manifestDigest: 'b'.repeat(64), artifacts: 2, totalBytes: 3 * 1024 * 1024, staged: true,
      autoInstall: false, notes: '- Faster startup\n- Safer sync',
      compatibility: { minVersion: '1.0.0', maxVersion: null, allowDowngrade: false, dataSchema: { from: 1, to: 1 } },
      releasedAt: '2026-12-20T09:00:00.000Z', activeTasks: mock.activeTasks,
    };
  }
  function previewPayload() {
    return {
      ok: true, candidateId: CANDIDATE_ID, channel: 'stable', fromVersion: '1.0.0', toVersion: '1.1.0', kind: 'upgrade',
      gates: [
        { id: 'candidate', ok: true, detail: { candidateId: CANDIDATE_ID, manifestDigest: 'b'.repeat(64), artifacts: 2, payloadBytes: 3 * 1024 * 1024 } },
        { id: 'compatibility', ok: true, detail: { kind: 'upgrade', fromVersion: '1.0.0', toVersion: '1.1.0' } },
        { id: 'activeTasks', ok: true, detail: { activeTasks: 0 } },
        { id: 'disk', ok: true, detail: { availableBytes: 900 * 1024 * 1024, requiredBytes: 100 * 1024 * 1024 } },
        { id: 'backup', ok: true, detail: { backupId: BACKUP_ID, bytes: 50 * 1024 * 1024, includes: ['app', 'data'] } },
      ],
      blockers: [],
      estimate: { payloadBytes: 3 * 1024 * 1024, backupBytes: 50 * 1024 * 1024, reserveBytes: 32 * 1024 * 1024, diskRequiredBytes: 100 * 1024 * 1024 },
      backup: { backupId: BACKUP_ID, includes: ['app', 'data'], bytes: 50 * 1024 * 1024, dataInventoryEntries: 4 },
      consent: { required: true, token: TOKEN, expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString() },
      autoInstall: false, activeTasks: mock.activeTasks,
    };
  }

  function jsonResponse(payload, status = 200) {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    return { ok: status >= 200 && status < 300, status, async text() { return text; } };
  }

  const calls = [];
  const actionCalls = [];
  async function fetchMock(path, opts = {}) {
    const raw = String(path);
    let parsedBody = null;
    if (typeof opts.body === 'string') { try { parsedBody = JSON.parse(opts.body); } catch { parsedBody = opts.body; } }
    const method = (opts.method || 'GET').toUpperCase();
    calls.push({ path: raw, method, body: parsedBody });
    const u = new URL(raw, 'http://127.0.0.1:3995');
    const pathname = u.pathname;
    if (method === 'GET' && pathname === '/api/v1/plugins') return jsonResponse({ plugins: [] });
    if (method === 'GET' && pathname === '/api/v1/plugins/catalog') return jsonResponse(catalogPayload);
    if (method === 'GET' && pathname === '/api/v1/plugins/adapters/status') return jsonResponse(adaptersPayload);
    let m = pathname.match(/^\/api\/v1\/plugins\/([^/]+)\/action$/);
    if (method === 'POST' && m) {
      actionCalls.push({ id: decodeURIComponent(m[1]), body: parsedBody });
      if (mock.actionError) return jsonResponse({ error: 'policy denied this action', code: 'policy_denied' }, 403);
      return jsonResponse({ ok: true, result: { status: 'ok' } });
    }
    if (method === 'GET' && pathname === '/api/v1/updates/status') {
      if (mock.updatesStatus404) return jsonResponse({ error: 'not found' }, 404);
      return jsonResponse(statusPayload());
    }
    if (method === 'POST' && pathname === '/api/v1/updates/check') {
      if (mock.checkError) return jsonResponse(mock.checkError.body, mock.checkError.status);
      return jsonResponse(checkPayload());
    }
    if (method === 'POST' && pathname === '/api/v1/updates/preview') return jsonResponse(previewPayload());
    if (method === 'POST' && pathname === '/api/v1/updates/apply') {
      mock.version = '1.1.0'; mock.revision += 1; mock.backupId = BACKUP_ID;
      return jsonResponse({
        ok: true, fromVersion: '1.0.0', toVersion: '1.1.0', backupId: BACKUP_ID,
        dataPreserved: true, dataSchemaVersion: 1, revision: mock.revision, autoInstall: false, consentResult: 'accepted',
      });
    }
    if (method === 'POST' && pathname === '/api/v1/updates/rollback') {
      mock.version = '1.0.0'; mock.revision += 1;
      return jsonResponse({ ok: true, restoredVersion: '1.0.0', backupId: BACKUP_ID, dataPreserved: true, revision: mock.revision });
    }
    if (method === 'POST' && pathname === '/api/v1/updates/channel') {
      const previousChannel = mock.channel; mock.channel = parsedBody?.channel || mock.channel; mock.revision += 1;
      return jsonResponse({ ok: true, channel: mock.channel, changed: previousChannel !== mock.channel, previousChannel, revision: mock.revision });
    }
    return jsonResponse({});
  }

  const windowListeners = new Map();
  const window = {
    innerWidth: 1200, innerHeight: 800,
    addEventListener(type, fn) { const arr = windowListeners.get(type) || []; arr.push(fn); windowListeners.set(type, arr); },
    open() {}, AudioContext: undefined,
  };
  const context = vm.createContext({
    ...routeModel, ...pluginDiscover, ...updateCenter, ...logoMotion,
    console, URL, URLSearchParams, document, location: loc, localStorage, history, fetch: fetchMock,
    window, navigator: { serviceWorker: { register: async () => ({}) }, languages: ['en-US', 'en'] },
    FormData: class FormData {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout() { return 0; }, clearTimeout() {}, setInterval() { return 0; }, clearInterval() {},
    innerWidth: 1200, innerHeight: 800,
    confirm: () => true, prompt: () => null, alert() {},
    renderShallLogo: () => '<svg data-logo="stub"></svg>',
    requestAnimationFrame: (fn) => { fn(); return 0; },
  });
  const start = SOURCE.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = SOURCE.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  const exportNames = [
    'state', 'loadPlugins', 'renderPluginsView', 'paintDiscoverHost', 'setPluginsTab', 'handlePluginDiscoverClick',
    'handlePluginDiscoverInput', 'handlePluginDiscoverKeydown', 'runPluginDiscoverAction', 'handleToolsPickerClick',
    'handleToolsPickerInput', 'handleToolsPickerKeydown', 'renderToolsPickerHost', 'syncToolsScope', 'syncToolsForRoute',
    'ensureToolsPickerUiState', 'initUiIntegrations', 'syncQuickControls', 'activateQuickTheme', 'activateQuickLocale',
    'handleQuickControlKeydown', 'ensureUpdatesController', 'refreshUpdatesForSettings', 'handleUpdateCenterClick',
    'paintUpdatesCard', 'updatesSettingsHtml', 'logoMotionSettingsHtml', 'applyLogoMotionPreference', 'ensureUiStyles',
    'bindStatic', 'handleViewClick', 'renderSettings', 'applyTheme', 'applyLocale', 'currentLocale', 'handleViewChange',
  ];
  const script = `${SOURCE.slice(start, stop)}
;globalThis.__ui = { ${exportNames.join(', ')},
  getDiscoverUi: () => discoverUi, getDiscoverData: () => discoverData, getDiscoverModel: () => discoverModel,
  getToolsPickerUi: () => toolsPickerUi, getToolsPickerModel: () => toolsPickerModel,
  getPluginLastOperations: () => pluginLastOperations, getUpdatesController: () => updatesController,
  getNav: () => nav,
  setUpView(view = 'plugins', workspaceId = 'w1', projectId = 'p1') {
    nav = { route: { workspaceId, experience: 'chat', view, projectId, conversationId: null }, experiences: { chat: { view: 'chat' }, code: { view: 'code' }, game: { view: 'game' }, marketplace: { view: 'marketplace' } } };
  },
  setAuthPatch(patch) { Object.assign(state.auth, patch); },
};`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__ui;
  api.setUpView('plugins', 'w1', 'p1');
  api.state.workspaces = [{ id: 'w1', name: 'Alpha', isDefault: true, status: 'active' }];
  api.state.projects = [{ id: 'p1', workspaceId: 'w1', name: 'Alpha One' }];
  api.state.auth.blocked = false;
  api.state.auth.locked = false;

  return {
    context, api, document, documentElement: document.documentElement, localStorage, storage, calls, actionCalls, mock, window, windowListeners,
    elements, getElement: (selector) => elements.get(selector), makeElement, quickThemeButtons, quickLocaleButtons,
    setUrl, setupQuickButtons() {
      const theme = makeElement('button'); theme.id = 'v3-quick-theme'; theme.dataset.quickTheme = '';
      theme.closest = (sel) => (sel === '[data-quick-theme]' && !documentElement.lang ? null : sel === '[data-quick-theme]' ? theme : null);
      const locale = makeElement('button'); locale.id = 'v3-quick-locale'; locale.dataset.quickLocale = '';
      locale.closest = (sel) => (sel === '[data-quick-locale]' ? locale : null);
      quickThemeButtons.push(theme); quickLocaleButtons.push(locale);
      return { theme, locale };
    },
  };
}

function fakeTarget(dataset, extra = {}) {
  return { dataset: { ...dataset }, disabled: false, setAttribute() {}, focus() {}, ...extra };
}

// ---------------------------------------------------------------------------
// VM: Discover grouped catalog from the real 40-entry catalog + status
// ---------------------------------------------------------------------------
test('V6.5 UI VM: Plugins → Discover loads the real catalog + adapter status and supports search, filters, details, favorites and invoke', async () => {
  const h = createHarness();
  const { api } = h;
  await api.loadPlugins();

  assert.ok(h.calls.some((c) => c.method === 'GET' && c.path === '/api/v1/plugins/catalog'), 'catalog route called');
  assert.ok(h.calls.some((c) => c.method === 'GET' && c.path === '/api/v1/plugins/adapters/status'), 'adapter status route called');
  assert.ok(h.calls.some((c) => c.method === 'GET' && c.path === '/api/v1/plugins'), 'installed registry still loaded');

  const host = h.getElement('#v3-plugin-discover-host');
  assert.ok(host, 'discover host exists');
  assert.equal(count(host.innerHTML, '<article class="shall-pd-card"'), 40, 'all 40 catalog entries render as cards');
  assert.ok(host.innerHTML.includes('data-pd-root'), 'Discover root rendered');
  assert.ok(host.innerHTML.includes('data-pd-action="set-group"'), 'grouped category chips rendered');
  assert.ok(host.innerHTML.includes('data-pd-action="set-layout"'), 'layout controls rendered');
  assert.ok(host.innerHTML.includes('data-pd-action="set-view"'), 'view tabs rendered');
  assert.ok(host.innerHTML.includes('data-pd-state="ready"'), 'runtime health record changes the Git state honestly');
  assert.ok(host.innerHTML.includes('data-pd-state="disabled"'), 'a disabled adapter stays visibly disabled');
  assert.ok(h.getElement('#v3-view').innerHTML.includes('not automatic installs'), 'Discover states installs are not automatic');
  assert.ok(host.innerHTML.includes('Offline catalog snapshot'), 'snapshot provenance note shown');
  assert.ok(host.innerHTML.includes('Adapter runtime record') || host.innerHTML.includes('adapter runtime record'), 'runtime record count disclosed');

  // Search: reducer query + live re-render, case-insensitive substring.
  assert.equal(api.handlePluginDiscoverInput({ target: { id: 'shall-pd-search', value: 'github' } }), true);
  assert.equal(api.getDiscoverUi().query, 'github');
  const searched = host.innerHTML;
  assert.ok(searched.includes('GitHub'));
  assert.ok(count(searched, '<article class="shall-pd-card"') < 40, 'search filters the list');

  // Open details (read-only panel) for a result.
  api.handlePluginDiscoverClick(fakeTarget({ pdAction: 'open', pluginId: 'github' }));
  assert.equal(api.getDiscoverUi().selectedId, 'github');
  assert.ok(host.innerHTML.includes('shall-pd-detail'), 'detail panel rendered');
  assert.ok(host.innerHTML.includes('Requirements') && host.innerHTML.includes('Data destination'), 'detail exposes requirements and destination');
  assert.ok(host.innerHTML.includes('aria-label="Close details for GitHub"'), 'close detail control labelled');

  // Favorite + persisted mirror.
  api.handlePluginDiscoverClick(fakeTarget({ pdAction: 'favorite', pluginId: 'github' }));
  assert.ok(api.getDiscoverUi().favorites.includes('github'));
  const persisted = JSON.parse(h.storage.get('shall.v3.pluginDiscover'));
  assert.ok(persisted.favorites.includes('github'), 'favorites persisted as a convenience mirror');
  assert.equal(persisted.layout, 'list');

  // Keyboard: Escape closes the detail first, then clears the query.
  const esc = { key: 'Escape', target: { tagName: 'INPUT' }, preventDefault() {} };
  assert.equal(api.handlePluginDiscoverKeydown(esc), true);
  assert.equal(api.getDiscoverUi().selectedId, null);
  assert.equal(api.handlePluginDiscoverKeydown(esc), true);
  assert.equal(api.getDiscoverUi().query, '');

  // Category group filter + grid layout via the real dataset mapping.
  api.handlePluginDiscoverClick(fakeTarget({ pdAction: 'set-group', group: 'local-tools' }));
  assert.equal(api.getDiscoverUi().group, 'local-tools');
  assert.ok(count(host.innerHTML, '<article class="shall-pd-card"') < 40, 'group filter narrows the cards');
  api.handlePluginDiscoverClick(fakeTarget({ pdAction: 'set-layout', layout: 'grid' }));
  assert.equal(api.getDiscoverUi().layout, 'grid');
  assert.ok(host.innerHTML.includes('shall-pd-grid--grid'));

  // "Check status" refreshes from the runtime, never invents a state.
  const before = h.calls.filter((c) => c.path === '/api/v1/plugins/adapters/status').length;
  await api.runPluginDiscoverAction(fakeTarget({ pdAction: 'primary', pdIntent: 'check', pluginId: 'git' }));
  assert.ok(h.calls.filter((c) => c.path === '/api/v1/plugins/adapters/status').length > before, 'check intent re-reads adapter status');

  // Invoke a ready read-only action: POST /api/v1/plugins/:id/action with {actionId, params}.
  await api.runPluginDiscoverAction(fakeTarget({ pdAction: 'primary', pdIntent: 'invoke', pluginId: 'git', actionId: 'status' }));
  assert.equal(h.actionCalls.length, 1);
  assert.deepEqual(h.actionCalls[0], { id: 'git', body: { actionId: 'status', params: {} } });
  assert.ok(api.getPluginLastOperations().git, 'local last operation recorded for the escaped detail view');
  api.handlePluginDiscoverClick(fakeTarget({ pdAction: 'open', pluginId: 'git' }));
  assert.ok(host.innerHTML.includes('Read-only plugin action completed.'), 'last operation is shown in the detail panel');

  // Setting intents that this build cannot perform are honest and non-invoking.
  const actionsBefore = h.actionCalls.length;
  await api.runPluginDiscoverAction(fakeTarget({ pdAction: 'primary', pdIntent: 'setup', pluginId: 'github' }));
  assert.equal(h.actionCalls.length, actionsBefore, 'setup never invokes an adapter');
  assert.ok(h.getElement('#v3-toast').textContent.includes('Credential setup is not available'));
  api.handlePluginDiscoverClick(fakeTarget({ pdAction: 'disconnect', pluginId: 'git' }));
  assert.ok(h.getElement('#v3-toast').textContent.includes('No credential was changed'));
  assert.equal(h.actionCalls.length, actionsBefore, 'disconnect never invokes an adapter');

  // Plugin tab delegation uses the same handler the delegated view click uses.
  const tabTarget = fakeTarget({ pluginTab: 'installed' }, { hasAttribute: () => false });
  tabTarget.closest = (sel) => (sel === 'button, [data-suggestion]' ? tabTarget : null);
  api.handleViewClick({ target: tabTarget });
  assert.ok(h.getElement('#v3-view').innerHTML.includes('data-plugin-create'), 'Installed registry tab remains reachable');
  assert.ok(h.getElement('#v3-view').innerHTML.includes('data-plugin-tab="discover"'));
  await api.runPluginDiscoverAction(fakeTarget({ pdAction: 'primary', pdIntent: 'enable', pluginId: 'github' }));
  assert.ok(h.getElement('#v3-toast').textContent.includes('Review this plugin in Installed'), 'enable intent routes to owner permission review, never auto-enables');
});

// ---------------------------------------------------------------------------
// VM: composer Tools picker
// ---------------------------------------------------------------------------
test('V6.5 UI VM: Tools picker uses only actual enabled tools, include/exclude, search, restrictions and Escape', async () => {
  const h = createHarness();
  const { api } = h;
  await api.loadPlugins();

  const toolsHost = h.getElement('#v3-tools-picker');
  assert.ok(toolsHost, 'composer Tools host exists');
  assert.ok(toolsHost.innerHTML.includes('id="shall-pd-tools-trigger"'), 'trigger rendered near the composer');
  assert.ok(toolsHost.innerHTML.includes('aria-haspopup="dialog"'));
  assert.ok(toolsHost.innerHTML.includes('data-pd-tool="git.status"'), 'real enabled-adapter tool listed');
  assert.ok(toolsHost.innerHTML.includes('data-pd-tool="git.diff"'));
  assert.ok(!toolsHost.innerHTML.includes('github.repos.list'), 'disabled adapter tool is dropped by the module');
  assert.ok(toolsHost.innerHTML.includes('data-pd-action="tools-include"') && toolsHost.innerHTML.includes('data-pd-action="tools-exclude"'));
  assert.ok(toolsHost.innerHTML.includes('data-pd-restriction-part="workspace"'));
  assert.ok(toolsHost.innerHTML.includes('data-pd-restriction-part="project"'));
  assert.ok(toolsHost.innerHTML.includes('data-pd-restriction-part="agent"'));
  const model = api.getToolsPickerModel();
  assert.equal(model.counts.discovered, 2, 'only the 2 enabled git tools count');
  assert.ok(model.restrictions.restricted);
  assert.ok(model.restrictions.text.includes('Workspace: Alpha'));
  assert.ok(model.restrictions.text.includes('Project: Alpha One'));

  // Open via the delegated host click handler.
  const toggle = { dataset: { pdAction: 'tools-toggle' } };
  assert.equal(api.handleToolsPickerClick({ target: { closest: () => toggle } }), true);
  assert.equal(api.getToolsPickerUi().open, true);
  assert.ok(toolsHost.innerHTML.includes('aria-expanded="true"'));

  // Exclude wins and the counts update from the module model.
  const exclude = { dataset: { pdAction: 'tools-exclude', tool: 'git.status' } };
  assert.equal(api.handleToolsPickerClick({ target: { closest: () => exclude } }), true);
  assert.ok(api.getToolsPickerUi().excluded.includes('git.status'));
  assert.equal(api.getToolsPickerModel().counts.available, 1);
  assert.ok(api.getToolsPickerModel().tools.find((t) => t.name === 'git.status').mode === 'excluded');

  // Include + reset flows.
  const include = { dataset: { pdAction: 'tools-include', tool: 'git.status' } };
  api.handleToolsPickerClick({ target: { closest: () => include } });
  assert.ok(api.getToolsPickerUi().included.includes('git.status'));
  assert.ok(!api.getToolsPickerUi().excluded.includes('git.status'));
  api.handleToolsPickerClick({ target: { closest: () => ({ dataset: { pdAction: 'tools-reset' } }) } });
  assert.equal(api.getToolsPickerUi().included.length, 0);
  assert.equal(api.getToolsPickerUi().excluded.length, 0);

  // Search is module-driven; Escape closes via the pure key helper.
  api.handleToolsPickerInput({ target: { id: 'shall-pd-tools-search', value: 'diff' } });
  assert.equal(api.getToolsPickerUi().query, 'diff');
  assert.equal(api.getToolsPickerModel().counts.visible, 1);
  assert.equal(api.handleToolsPickerKeydown({ key: 'Escape', target: { tagName: 'INPUT' }, preventDefault() {} }), true);
  assert.equal(api.getToolsPickerUi().open, false);
  assert.ok(toolsHost.innerHTML.includes('aria-expanded="false"'));

  // Clear restrictions stays cleared until the routed scope actually changes.
  const clearRestrictions = { dataset: { pdAction: 'tools-clear-restrictions' } };
  api.handleToolsPickerClick({ target: { closest: () => clearRestrictions } });
  assert.ok(api.getToolsPickerModel().restrictions.text.includes('any workspace'));
  api.syncToolsForRoute();
  assert.ok(api.getToolsPickerModel().restrictions.text.includes('any workspace'), 'same scope does not re-impose cleared restrictions');
  api.state.projects = [{ id: 'p1', workspaceId: 'w1', name: 'Renamed project' }];
  api.syncToolsForRoute();
  assert.ok(api.getToolsPickerModel().restrictions.text.includes('Renamed project'), 'a real scope change refreshes the restriction summary');

  // Lock/blocked hides the picker entirely (w47 fail-closed).
  api.setAuthPatch({ locked: true });
  api.renderToolsPickerHost();
  assert.equal(toolsHost.hidden, true);
  assert.equal(toolsHost.innerHTML, '');
  api.setAuthPatch({ locked: false });
});

// ---------------------------------------------------------------------------
// VM: Settings → Updates & Versions
// ---------------------------------------------------------------------------
test('V6.5 UI VM: Updates & Versions controller uses /api/v1/updates/*, hides consent, gates active tasks, switches channel and shows honest errors', async () => {
  const h = createHarness();
  const { api } = h;
  api.setUpView('settings', 'w1', 'p1');
  h.documentElement.setAttribute('data-logo-motion', 'system');
  api.renderSettings();
  const view = h.getElement('#v3-view');
  assert.ok(view.innerHTML.includes('id="v3-updates-mount"'), 'Updates & Versions is mounted in Settings');
  assert.ok(view.innerHTML.includes('data-update-center'), 'update center module markup rendered');
  assert.ok(view.innerHTML.includes('data-update-auto-install="disabled"'), 'automatic install remains disabled');

  await api.refreshUpdatesForSettings();
  const controller = api.getUpdatesController();
  assert.ok(controller, 'controller exists');
  assert.equal(controller.getState().status.version, '1.0.0');
  assert.equal(controller.getState().activeTasks, 0);
  assert.ok(h.calls.some((c) => c.method === 'GET' && c.path === '/api/v1/updates/status'));
  const mount = h.getElement('#v3-updates-mount');
  assert.ok(mount.innerHTML.includes('1.0.0'), 'installed version shown');
  assert.ok(mount.innerHTML.includes('data-update-action="channel"'), 'channel buttons rendered');
  assert.ok(mount.innerHTML.includes('data-channel="stable"') && mount.innerHTML.includes('data-channel="beta"') && mount.innerHTML.includes('data-channel="development"'));
  assert.ok(mount.innerHTML.includes('data-update-auto-install="disabled"'));

  // activeTasks is adopted from any response that carries it (check here).
  h.mock.activeTasks = 3;
  await controller.checkNow();
  assert.equal(controller.getState().activeTasks, 3, 'check response activeTasks adopted');
  h.mock.activeTasks = 0;
  await controller.checkNow();
  assert.equal(controller.getState().activeTasks, 0);

  // Check now via the delegated button handler.
  assert.equal(api.handleUpdateCenterClick({ dataset: { updateAction: 'check' } }), true);
  await waitFor(() => controller.getState().check && controller.getState().check.available === true, 'check result');
  assert.ok(h.calls.some((c) => c.method === 'POST' && c.path === '/api/v1/updates/check'));
  assert.equal(controller.getState().check.candidateId, CANDIDATE_ID);

  // Preview → one-time consent token lives only in controller state.
  assert.equal(api.handleUpdateCenterClick({ dataset: { updateAction: 'preview', candidate: CANDIDATE_ID } }), true);
  await waitFor(() => controller.getState().preview && controller.getState().preview.ok === true, 'preview result');
  const previewCall = h.calls.filter((c) => c.path === '/api/v1/updates/preview').at(-1);
  assert.equal(previewCall.method, 'POST');
  assert.ok(previewCall.body.candidateId === CANDIDATE_ID, 'candidate id passed to preview');
  assert.equal(previewCall.body.activeTasks, 0, 'verified active task count passed to preview');
  assert.equal(controller.getState().consent.token, TOKEN);
  assert.ok(!mount.innerHTML.includes(TOKEN), 'consent token is never rendered');
  assert.ok(!JSON.stringify(controller.getPublicState()).includes(TOKEN), 'public state strips the token');

  // Open the install confirmation; active-task gate blocks install when tasks run.
  api.handleUpdateCenterClick({ dataset: { updateAction: 'ask-install' } });
  assert.equal(controller.getState().confirm, 'install');
  h.mock.activeTasks = 2;
  await controller.resolveActiveTasks();
  assert.equal(controller.getState().activeTasks, 2);
  assert.equal(controller.getView().install.blocked.code, 'active_tasks_running');
  assert.equal(controller.getView().install.canConfirm, false);
  assert.ok(mount.innerHTML.includes('active_tasks_running'), 'rendered card explains the active-task block');
  assert.ok(mount.innerHTML.includes('2 active task(s) are running'));
  const appliedBefore = h.calls.filter((c) => c.path === '/api/v1/updates/apply').length;
  const blocked = await controller.applyUpdate();
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'active_tasks_running');
  assert.equal(h.calls.filter((c) => c.path === '/api/v1/updates/apply').length, appliedBefore, 'no apply request while tasks run');
  assert.ok(controller.getState().consent, 'consent is kept (not consumed) when locally blocked');

  // Idle again → explicit apply sends exactly {consentToken}; success clears consent.
  h.mock.activeTasks = 0;
  await controller.resolveActiveTasks();
  controller.clearError();
  await controller.applyUpdate();
  const applyCall = h.calls.filter((c) => c.path === '/api/v1/updates/apply').at(-1);
  assert.equal(applyCall.method, 'POST');
  assert.deepEqual(Object.keys(applyCall.body || {}), ['consentToken']);
  assert.equal(applyCall.body.consentToken, TOKEN);
  assert.equal(controller.getState().consent, null);
  assert.ok(!mount.innerHTML.includes(TOKEN), 'token absent after apply render too');
  assert.equal(controller.getState().status.version, '1.1.0');
  assert.ok(mount.innerHTML.includes('1.1.0'));

  // Channel buttons POST {channel} and refresh status.
  assert.equal(api.handleUpdateCenterClick({ dataset: { updateAction: 'channel', channel: 'beta' } }), true);
  await waitFor(() => controller.getState().status.channel === 'beta', 'channel switch');
  const channelCall = h.calls.filter((c) => c.path === '/api/v1/updates/channel').at(-1);
  assert.deepEqual(channelCall.body, { channel: 'beta' });
  assert.ok(controller.getView().channels.find((c) => c.id === 'beta').current);

  // Unknown active-task count stays unknown (never assumed 0).
  h.mock.activeTasks = null;
  await controller.resolveActiveTasks();
  assert.equal(controller.getState().activeTasks, null);
  assert.equal(controller.getView().activeTasks.known, false);
  assert.equal(controller.getView().activeTasks.idle, false);

  // Missing route (404 with no code) becomes honest adapter_missing in the alert.
  h.mock.updatesStatus404 = true;
  await controller.refresh();
  assert.equal(controller.getState().error.code, 'adapter_missing');
  assert.ok(mount.innerHTML.includes('data-update-error-code="adapter_missing"'));
  assert.ok(mount.innerHTML.includes('does not expose this update operation'));
  h.mock.updatesStatus404 = false;

  // Server/engine error codes are surfaced verbatim as role=alert errors.
  h.mock.checkError = { status: 409, body: { error: 'Active tasks are running', code: 'active_tasks_running' } };
  await controller.checkNow();
  assert.equal(controller.getState().error.code, 'active_tasks_running');
  assert.ok(mount.innerHTML.includes('data-update-error-code="active_tasks_running"'));
  assert.ok(mount.innerHTML.includes('Active tasks are running'));
  h.mock.checkError = null;
});

test('V6.5 UI VM: Settings Appearance → Logo motion renders System/On/Off and applies through the runtime setPreference', async () => {
  const h = createHarness();
  const { api } = h;
  api.setUpView('settings', 'w1', 'p1');
  h.documentElement.dataset.logoMotion = 'system';
  api.renderSettings();
  const view = h.getElement('#v3-view');
  assert.ok(view.innerHTML.includes('data-logo-motion-setting'), 'Logo motion group is inside Appearance');
  for (const value of ['system', 'on', 'off']) {
    assert.ok(view.innerHTML.includes(`data-logo-motion-set="${value}"`), `${value} option rendered`);
  }
  assert.ok(view.innerHTML.includes('aria-pressed="true" aria-label="Logo motion: System'), 'System is the default selection');
  assert.ok(view.innerHTML.includes('Logo motion: Off (never animate)'), 'accessible label present');

  api.applyLogoMotionPreference('on');
  assert.equal(h.documentElement.getAttribute('data-logo-motion'), 'on');
  assert.equal(h.localStorage.getItem('shall.v3.logoMotion'), 'on');
  assert.ok(h.getElement('#v3-view').innerHTML.includes('class="btn primary" data-logo-motion-set="on"'), 're-render marks On selected');

  const calls = [];
  h.context.window.__shallLogoMotionRuntime__ = {
    setPreference(value) { calls.push(value); h.documentElement.setAttribute('data-logo-motion', value); },
  };
  api.applyLogoMotionPreference('off');
  assert.deepEqual(calls, ['off'], 'uses window.__shallLogoMotionRuntime__.setPreference when present');
  assert.equal(h.documentElement.getAttribute('data-logo-motion'), 'off');
  delete h.context.window.__shallLogoMotionRuntime__;
});

// ---------------------------------------------------------------------------
// VM: w62 shell quick controls
// ---------------------------------------------------------------------------
test('V6.5 UI VM: shell quick controls toggle light/dark + en/ar immediately through global click/keydown handlers', async () => {
  const h = createHarness();
  const { api, documentElement } = h;
  const { theme, locale } = h.setupQuickButtons();
  h.documentElement.dataset.theme = 'light';
  h.documentElement.dataset.themePreference = 'light';
  h.api.bindStatic();
  api.syncQuickControls();

  assert.equal(theme.dataset.themeSet, 'dark');
  assert.equal(theme.getAttribute('aria-label'), 'Theme: Light. Activate to switch to Dark.');
  assert.equal(theme.getAttribute('title'), 'Theme: Light');
  assert.equal(locale.dataset.localeSet, 'ar');
  assert.equal(locale.getAttribute('aria-label'), 'Language: English. Activate to switch to العربية.');
  assert.equal(h.getElement('#v3-quick-controls').getAttribute('aria-label'), 'Appearance and language');

  // Global click listener: light → dark immediately, labels/theme synced.
  h.document.dispatch('click', { target: theme, preventDefault() {} });
  assert.equal(documentElement.dataset.theme, 'dark');
  assert.equal(documentElement.dataset.themePreference, 'dark');
  assert.equal(h.localStorage.getItem('shall.v3.theme'), 'dark');
  assert.equal(theme.dataset.themeSet, 'light');
  assert.equal(theme.getAttribute('aria-label'), 'Theme: Dark. Activate to switch to Light.');
  assert.equal(theme.getAttribute('title'), 'Theme: Dark');

  // Global click listener: en → ar (RTL) via the locale quick control.
  h.document.dispatch('click', { target: locale, preventDefault() {} });
  assert.equal(documentElement.lang, 'ar');
  assert.equal(documentElement.dir, 'rtl');
  assert.equal(h.localStorage.getItem('shall.v3.locale'), 'ar');
  assert.equal(locale.dataset.localeSet, 'en');
  assert.equal(locale.getAttribute('aria-label'), 'اللغة: العربية. التبديل إلى English.');
  assert.equal(theme.getAttribute('aria-label'), 'المظهر: داكن. التبديل إلى فاتح.');
  assert.equal(theme.getAttribute('title'), 'المظهر: داكن');
  assert.equal(h.getElement('#v3-quick-controls').getAttribute('aria-label'), 'المظهر واللغة');

  // Keydown path for a non-native host (Enter) toggles back without a click.
  const divHost = { tagName: 'DIV', closest: (sel) => (sel === '[data-quick-theme]' ? { ...theme, tagName: 'DIV' } : null) };
  assert.equal(api.handleQuickControlKeydown({ key: 'Enter', target: divHost, preventDefault() {} }), true);
  assert.equal(documentElement.dataset.theme, 'light');
  assert.equal(theme.getAttribute('aria-label'), 'المظهر: فاتح. التبديل إلى داكن.');

  // Native buttons keep native activation; the keydown helper does not double-fire.
  assert.equal(api.handleQuickControlKeydown({ key: 'Enter', target: theme, preventDefault() {} }), false);
  assert.equal(documentElement.dataset.theme, 'light');

  // Toggle back to English so RTL is not leaking into the rest of the run.
  h.document.dispatch('click', { target: locale, preventDefault() {} });
  assert.equal(documentElement.lang, 'en');
  assert.equal(documentElement.dir, 'ltr');
});

test('V6.5 UI VM: settings theme buttons and the hidden legacy theme anchor do not break boot', async () => {
  const h = createHarness();
  const { api } = h;
  const legacy = h.document.createElement('span');
  legacy.id = 'v3-theme-toggle';
  legacy.hidden = true;
  h.document.documentElement.dataset.theme = 'light';
  h.document.documentElement.dataset.themePreference = 'light';
  h.api.bindStatic();
  // No legacy listener is attached to the hidden inert compat anchor (w62).
  h.document.dispatch('click', { target: legacy, preventDefault() {} });
  assert.equal(h.document.documentElement.dataset.theme, 'light');

  // The Settings theme setter (data-theme-set) is still handled by state.view settings
  // clicks and remains distinct from the w62 quick theme control.
  api.setUpView('settings', 'w1', 'p1');
  api.renderSettings();
  const btn = fakeTarget({ themeSet: 'dark' });
  btn.closest = (sel) => (sel === 'button, [data-suggestion]' ? btn : null);
  api.handleViewClick({ target: btn });
  assert.equal(h.document.documentElement.dataset.theme, 'dark');
  assert.equal(h.document.documentElement.dataset.themePreference, 'dark');
});
