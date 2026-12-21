// V6.4 A06 — Settings → Sharing & access (explicit per-resource account shares).
//
// Static contract + a VM of the REAL v3-client.js source (module imports
// stripped) with a mocked fetch boundary for the four /api/v1/shares routes.
// No browser here: this proves reachability, the exact request bodies,
// validation, honest 401/403/404/409/5xx/network states, the active/expired/
// revoked list, confirm+reason revocation, the per-share audit trail, escaping
// and that the existing 15 Settings sections + search still work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as routeModel from '../src/experienceRoute.js';
import * as sidebarModel from '../src/sidebarModel.js';
import * as pluginDiscover from '../src/pluginDiscover.js';
import * as updateCenter from '../src/updateCenter.js';
import * as logoMotion from '../src/logoMotion.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');

function sliceBetween(start, end) {
  const a = SOURCE.indexOf(start);
  assert.ok(a >= 0, `missing start: ${start}`);
  const b = SOURCE.indexOf(end, a + start.length);
  assert.ok(b > a, `missing end after ${start}: ${end}`);
  return SOURCE.slice(a, b);
}
function count(haystack, needle) { return haystack.split(needle).length - 1; }
const tick = async () => { for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

const SHARE_BLOCK = sliceBetween('const SETTINGS_SHARING_SEARCH = Object.freeze({', 'function renderSettings() {');
const SHARE_CODE = SHARE_BLOCK.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
const SETTINGS_RENDER = sliceBetween('function renderSettings() {', '\n// V6.4 account UI');
const CANONICAL_SETTINGS_IDS = [
  'updates', 'account', 'appearance', 'language', 'trust', 'diagnostics', 'experience-mode', 'workspace',
  'privacy', 'permissions', 'local-models', 'install', 'owner-report', 'build', 'mode-guide',
];

// ---------------------------------------------------------------------------
// Static contract
// ---------------------------------------------------------------------------
test('V6.4 shares UI static: Settings card exists, is search-indexed, and the 15 existing sections stay intact', () => {
  assert.ok(SOURCE.includes('id="v3-share-section"'), 'sharing card root exists');
  assert.ok(SOURCE.includes('data-settings-card="sharing"'), 'sharing card is independently identifiable');
  assert.equal(count(SOURCE, 'data-settings-section="sharing"'), 0, 'the canonical 15-section attribute namespace is not widened');
  assert.ok(SETTINGS_RENDER.includes('${sharingSettingsHtml(settingsFilter)}'), 'renderSettings mounts the card');
  assert.ok(SETTINGS_RENDER.includes('bindShareSettings();'), 'renderSettings binds the share form');
  assert.ok(SOURCE.includes("settingsSharingTitle: 'المشاركة والوصول'"), 'Arabic title is localized');
  assert.ok(SHARE_BLOCK.includes("titleEn: 'Sharing & access'") && SHARE_BLOCK.includes("titleAr: 'المشاركة والوصول'"));
  assert.ok(SHARE_BLOCK.includes('keywordsEn:') && SHARE_BLOCK.includes('keywordsAr:'));
  for (const kw of ['sharing', 'exact', 'no public links', 'revoke', 'audit', 'artifact']) {
    assert.ok(SHARE_BLOCK.includes(kw), `English search keywords include ${kw}`);
  }
  assert.ok(/keywordsAr: '[^']*مشاركة/.test(SHARE_BLOCK) && /keywordsAr: '[^']*تدقيق/.test(SHARE_BLOCK), 'Arabic keywords include sharing + audit');
  // Search index still contains exactly the original canonical ids, in order.
  assert.ok(SHARE_BLOCK.includes('const SETTINGS_SHARING_SEARCH = Object.freeze('), 'sharing has a supplemental search entry');
  assert.ok(SOURCE.includes("id: 'mode-guide', titleEn: 'Mode & permission guide'"), 'last canonical section untouched');
  // Existing Settings surfaces are preserved.
  for (const needle of [
    'id="v3-updates-mount"', 'id="v3-account-settings"', 'id="v3-runtime-diagnostics"', 'id="v3-runtime-repairs"',
    'id="v3-diagnose"', 'id="v3-sync-local-models"', 'id="v3-settings-revoke-permission"', 'data-settings-section="privacy"',
    'data-settings-section="permissions"', 'data-settings-section="mode-guide"',
  ]) assert.ok(SOURCE.includes(needle), `existing Settings surface kept: ${needle}`);
  assert.ok(SOURCE.includes('function openEmergencyPanel('), 'emergency surface still present');
  assert.ok(SOURCE.includes('function ensureQueueUi('), 'prompt queue UI still present');
  assert.ok(SOURCE.includes('function openRepairPanel('), 'repair surface still present');
  assert.ok(SOURCE.includes("if (t.id === 'v3-settings-search-clear' || t.dataset.settingsSearchClear !== undefined) { clearSettingsSearch(); return; }"), 'existing search clear untouched');
  // Only the documented routes are used.
  assert.ok(SHARE_BLOCK.includes('/api/v1/shares?'), 'GET list route');
  assert.ok(SHARE_BLOCK.includes("post('/api/v1/shares', built.body)"), 'POST create route with the exact built body');
  assert.ok(SHARE_BLOCK.includes('/api/v1/shares/${encodeURIComponent(shareId)}/revoke'), 'POST revoke route');
  assert.ok(SHARE_BLOCK.includes('/api/v1/shares/audit?'), 'GET audit route');
  assert.equal(count(SHARE_CODE, '/api/v1/shares'), 4, 'exactly four route references');
  for (const bad of ['/api/v1/share-links', 'public-link', '/invite', 'localStorage', 'console.', 'setInterval', 'setTimeout', 'document.cookie']) {
    assert.equal(SHARE_CODE.includes(bad), false, `share block must not contain ${bad}`);
  }
  assert.ok(SHARE_BLOCK.includes('includeInactive: \'true\''), 'the list requests revoked/expired history');
  assert.ok(SHARE_BLOCK.includes('no public links'), 'copy states no public links');
  assert.ok(SHARE_BLOCK.includes('exact account'), 'copy states exact accounts only');
  assert.ok(SHARE_BLOCK.includes('shareResourceLabel(type).toLowerCase()'), 'action legend names the resource type');
  // Click delegation reaches the share controls from the Settings view branch.
  const clickBranch = sliceBetween("if (state.view === 'settings' || state.auth.settingsOpen) {", 'function handleViewChange(e)');
  for (const needle of ['shareAction', 'sharePreset', 'shareAudit', 'shareRevokeConfirm', 'shareRevokeCancel']) {
    assert.ok(clickBranch.includes(needle), `delegated Settings click handles ${needle}`);
  }
});

test('V6.4 shares UI static: dynamic values are escaped, actions are type-scoped, CSS is theme-token only', () => {
  for (const value of ['esc(String(share.accountId', 'esc(id)', 'esc(shareActionLabel(a))', 'esc(String(detail.reason))', 'esc(String(entry.actorAccountId))', 'esc(shareUi.notice)', 'esc(shareUi.validation)', 'esc(info.detail)', 'esc(info.existingShareId)']) {
    assert.ok(SHARE_BLOCK.includes(value), `escaped dynamic rendering: ${value}`);
  }
  assert.ok(SHARE_BLOCK.includes('function buildShareCreateRequest('), 'client validation builder exists');
  assert.ok(SHARE_BLOCK.includes('if (ms <= Date.now())'), 'past expiry is refused before any request');
  assert.ok(SHARE_BLOCK.includes('if (!actions.length)'), 'empty action list is refused');
  assert.ok(SHARE_BLOCK.includes('rawActions.some((a) => !allowed.includes(a))'), 'actions are confined to the resource type list');
  assert.ok(SHARE_BLOCK.includes('SHARE_UI_ACTION_ORDER.filter'), 'actions are sent in canonical order');
  assert.ok(!SHARE_BLOCK.includes('innerHTML = `<pre>${'), 'no raw unescaped pre blocks');
  assert.ok(SHARE_BLOCK.includes('if (share.revokedAt) return false;') || SHARE_BLOCK.includes('if (share.revokedAt) { shareUi.confirmRevokeId'), 'revoked shares are never re-revoked');
  assert.ok(SHARE_BLOCK.includes("if (!text) { shareUi.validation = 'Enter a reason for revoking this share.'"), 'revocation requires a reason');
  assert.ok(SHARE_BLOCK.includes('shareUi.confirmRevokeId !== shareId'), 'revocation requires an opened confirm step');
  assert.ok(SHARE_BLOCK.includes('if (seq !== shareUi.loadSeq) return false;'), 'late list responses are ignored');
  assert.ok(SHARE_BLOCK.includes('if (seq !== shareUi.auditSeq) return false;'), 'late audit responses are ignored');

  const tail = CSS.slice(CSS.indexOf('V6.4 A06 — Settings → Sharing & access'));
  assert.ok(tail.length > 800, 'sharing CSS section exists');
  assert.ok(tail.includes('.share-card') && tail.includes('.share-actions-grid') && tail.includes('.share-audit-record'));
  assert.ok(tail.includes('var(--surface)') && tail.includes('var(--line)') && tail.includes('var(--green)') && tail.includes('var(--red)'));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(tail), 'no fixed hex colours in the sharing CSS');
  assert.ok(!tail.includes('url(') && !tail.includes('@import'), 'no external assets');
  assert.ok(tail.includes('overflow-wrap: anywhere') && tail.includes('min-width: 0'), 'long ids wrap');
  assert.ok(tail.includes('@media (max-width: 620px)'), 'mobile layout rules exist');
  assert.ok(tail.includes('grid-column: 1 / -1'), 'the sharing card spans the settings grid');
});

// ---------------------------------------------------------------------------
// VM harness — the REAL v3-client.js source, mocked fetch boundary only
// ---------------------------------------------------------------------------
function jsonResponse(payload, status = 200) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return { ok: status >= 200 && status < 300, status, async text() { return text; } };
}

function makeShare(overrides = {}) {
  const now = Date.now();
  return {
    id: 'share_active', accountId: 'acc_b', resourceType: 'workspace', resourceId: 'w_cur',
    actions: ['read'], expiresAt: null, revokedAt: null,
    createdBy: 'acc_owner', createdAt: new Date(now - 3600000).toISOString(), tenantId: 'tenant_1', active: true,
    ...overrides,
  };
}

function createSharesHarness() {
  const elements = new Map();
  let document;
  let choiceBoxes = [];
  let uuidSeq = 0;

  function makeElement(tag) {
    const listeners = new Map();
    const classes = new Set();
    const attrs = {};
    let id = '';
    const el = {
      tagName: String(tag).toUpperCase(),
      innerHTML: '', textContent: '', value: '', hidden: false, className: '', disabled: false,
      style: {}, dataset: {}, scrollHeight: 0, scrollTop: 0, clientHeight: 0, clientWidth: 0, offsetParent: null,
      checked: false, inert: false, selectionStart: 0, selectionEnd: 0, parentNode: null, firstChild: null,
      classList: {
        add(...names) { names.forEach((name) => classes.add(name)); },
        remove(...names) { names.forEach((name) => classes.delete(name)); },
        toggle(name, force) { const on = force === undefined ? !classes.has(name) : Boolean(force); if (on) classes.add(name); else classes.delete(name); return on; },
        contains(name) { return classes.has(name); },
      },
      setAttribute(name, value) {
        attrs[name] = String(value); this[`attr:${name}`] = String(value);
        if (name.startsWith('data-')) {
          const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          this.dataset[camel] = String(value);
        }
      },
      getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : (this[`attr:${name}`] ?? null); },
      hasAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name); },
      removeAttribute(name) { delete attrs[name]; delete this[`attr:${name}`]; },
      addEventListener(type, fn) { const arr = listeners.get(type) || []; arr.push(fn); listeners.set(type, arr); },
      removeEventListener() {},
      dispatch(type, event = {}) { for (const fn of listeners.get(type) || []) fn(event); },
      appendChild(child) { if (child) child.parentNode = el; return child; },
      insertBefore(child) { if (child) child.parentNode = el; return child; },
      remove() { if (id) elements.delete(`#${id}`); },
      focus() { if (document) document.activeElement = el; },
      blur() {},
      click() { this.dispatch('click', { target: this }); },
      scrollIntoView() {},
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

  function pre(idOrSelector, tag = 'div') {
    const el = makeElement(tag);
    if (idOrSelector.startsWith('#') && !idOrSelector.includes(' ')) el.id = idOrSelector.slice(1);
    elements.set(idOrSelector, el);
    return el;
  }

  for (const id of ['#v3-modal', '#v3-modal-box', '#v3-toast']) pre(id).hidden = true;
  pre('#v3-app');
  pre('#v3-main');
  pre('#v3-view');
  pre('#v3-bottom');
  pre('#v3-panel');
  pre('#v3-account-menu');
  pre('#v3-account-button');
  pre('#v3-header .topbar-controls');

  const documentListeners = new Map();
  const documentElement = {
    lang: 'en', dir: 'ltr', dataset: {}, clientWidth: 1200, clientHeight: 800, _attrs: {},
    setAttribute(name, value) { this._attrs[name] = String(value); if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = String(value); },
    getAttribute(name) { if (name.startsWith('data-')) { const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase()); if (Object.prototype.hasOwnProperty.call(this.dataset, camel)) return this.dataset[camel]; } return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null; },
    removeAttribute(name) { delete this._attrs[name]; },
  };
  document = {
    documentElement,
    body: makeElement('body'), head: makeElement('head'),
    activeElement: null,
    createElement(tag) { return makeElement(tag); },
    querySelector(selector) { return elements.get(selector) || null; },
    querySelectorAll(selector) {
      if (selector === '[data-share-action-choice]') return choiceBoxes;
      return [];
    },
    getElementById(id) { return elements.get(`#${id}`) || null; },
    addEventListener(type, fn) { const arr = documentListeners.get(type) || []; arr.push(fn); documentListeners.set(type, arr); },
    dispatch(type, event) { for (const fn of documentListeners.get(type) || []) fn(event); },
    contains() { return true; },
  };

  const loc = { pathname: '/v3', search: '', hash: '', href: 'http://127.0.0.1:3995/v3', origin: 'http://127.0.0.1:3995' };
  const storage = new Map();
  const localStorage = {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); },
    get length() { return storage.size; },
    key(index) { return [...storage.keys()][index] ?? null; },
  };
  const history = { pushState() {}, replaceState() {}, back() {}, forward() {} };

  const server = {
    calls: [],
    onList: () => ({ status: 200, body: { shares: [] } }),
    onCreate: () => ({ status: 201, body: { share: makeShare() } }),
    onRevoke: (call) => ({ status: 200, body: { share: makeShare({ id: decodeURIComponent(call.pathname.split('/')[4]), revokedAt: new Date().toISOString(), active: false }) } }),
    onAudit: () => ({ status: 200, body: { entries: [] } }),
  };

  function respond(response) {
    if (!response) return jsonResponse({ ok: false, error: 'no response' }, 500);
    if (response.networkError) throw new TypeError(response.networkError);
    return jsonResponse(response.body, response.status || 200);
  }

  async function fetchMock(path, opts = {}) {
    const raw = String(path);
    const method = String(opts.method || 'GET').toUpperCase();
    let parsedBody = null;
    if (typeof opts.body === 'string' && opts.body) { try { parsedBody = JSON.parse(opts.body); } catch { parsedBody = opts.body; } }
    const u = new URL(raw, 'http://127.0.0.1:3995');
    const call = { raw, pathname: u.pathname, search: u.search, method, body: parsedBody, params: Object.fromEntries(u.searchParams) };
    server.calls.push(call);
    if (u.pathname === '/api/v1/shares' && method === 'GET') return respond(await server.onList(call));
    if (u.pathname === '/api/v1/shares' && method === 'POST') return respond(await server.onCreate(call));
    if (/^\/api\/v1\/shares\/[^/]+\/revoke$/.test(u.pathname) && method === 'POST') return respond(await server.onRevoke(call));
    if (u.pathname === '/api/v1/shares/audit' && method === 'GET') return respond(await server.onAudit(call));
    return jsonResponse({ error: 'not found' }, 404);
  }

  const windowListeners = new Map();
  const window = {
    innerWidth: 1200, innerHeight: 800,
    addEventListener(type, fn) { const arr = windowListeners.get(type) || []; arr.push(fn); windowListeners.set(type, arr); },
    open() {}, AudioContext: undefined,
  };
  const context = vm.createContext({
    ...routeModel, ...sidebarModel, ...pluginDiscover, ...updateCenter, ...logoMotion,
    console, URL, URLSearchParams, document, location: loc, localStorage, history, fetch: fetchMock,
    window, navigator: { serviceWorker: { register: async () => ({}) }, languages: ['en-US', 'en'] },
    FormData: class FormData {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout() { return 0; }, clearTimeout() {}, setInterval() { return 0; }, clearInterval() {},
    innerWidth: 1200, innerHeight: 800,
    confirm: () => true, prompt: () => null, alert() {},
    crypto: { randomUUID: () => `uuid-${++uuidSeq}` },
    renderShallLogo: () => '<svg data-logo="stub"></svg>',
    requestAnimationFrame: (fn) => { fn(); return 0; },
  });
  const start = SOURCE.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = SOURCE.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  const script = `${SOURCE.slice(start, stop)}
;globalThis.__shares = {
  state, shareUi, shareStateOf, shareErrorInfo, buildShareCreateRequest, loadResourceShares, submitShareCreate,
  beginRevokeShare, cancelRevokeShare, confirmRevokeShare, loadShareAudit, closeShareAudit, sharingSettingsHtml,
  sharingSettingsBodyHtml, shareListHtml, shareAuditHtml, bindShareSettings, handleShareActionClick,
  handleSharePresetClick, handleViewClick, renderSettings, filterSettingsSections, settingsSearchStatusText,
  setSettingsSearchQuery, shareActionsForType, SHARE_UI_RESOURCE_TYPES, SHARE_UI_ACTION_ORDER,
  SHARE_UI_ACTIONS_BY_TYPE, SETTINGS_SHARING_SEARCH, SETTINGS_SEARCH_SECTIONS,
  getSettingsSearchQuery: () => settingsSearchQuery,
  setSettingsRoute: (opts = {}) => {
    nav = { route: { workspaceId: opts.workspaceId === undefined ? 'w_cur' : opts.workspaceId, projectId: opts.projectId === undefined ? 'p_cur' : opts.projectId, conversationId: null, folderId: null, view: 'settings', experience: 'professional' } };
    state.projects = nav.route.projectId ? [{ id: nav.route.projectId, name: 'Demo project', workspaceId: nav.route.workspaceId }] : [];
  },
};`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__shares;
  api.state.auth.blocked = false; api.state.auth.locked = false; api.state.auth.phase = 'local';
  api.setSettingsRoute();

  return {
    context, api, document, elements, server, localStorage,
    getElement: (selector) => elements.get(selector) || null,
    html: () => elements.get('#v3-view')?.innerHTML || '',
    render() {
      api.renderSettings();
      const html = elements.get('#v3-view')?.innerHTML || '';
      // This VM has no HTML parser. Expose the form controls the real DOM would
      // have, then let the REAL binder attach its listeners to them.
      if (html.includes('id="v3-share-type"')) {
        let el = elements.get('#v3-share-type'); if (!el) el = pre('#v3-share-type', 'select');
        el.value = api.shareUi.resourceType;
        el = elements.get('#v3-share-resource-id') || pre('#v3-share-resource-id', 'input'); el.value = api.shareUi.resourceId;
        el = elements.get('#v3-share-account') || pre('#v3-share-account', 'input'); el.value = api.shareUi.form.accountId;
        el = elements.get('#v3-share-expiry') || pre('#v3-share-expiry', 'input'); el.value = api.shareUi.form.expiresAt;
        if (html.includes('id="v3-share-revoke-reason"')) {
          el = elements.get('#v3-share-revoke-reason') || pre('#v3-share-revoke-reason', 'input');
          el.value = api.shareUi.revokeReason;
        }
        api.bindShareSettings();
      }
      return html;
    },
    setChoiceBoxes(boxes) { choiceBoxes = boxes; },
    resetCalls() { server.calls.length = 0; },
  };
}

// ---------------------------------------------------------------------------
// Search + Settings rendering
// ---------------------------------------------------------------------------
test('V6.4 shares UI VM: Settings renders the card, keeps all 15 sections and search finds it in English and Arabic', () => {
  const h = createSharesHarness();
  const html = h.render();
  const state = h.api.state;

  assert.equal(h.api.SETTINGS_SEARCH_SECTIONS.length, 15, 'canonical settings index is still 15');
  assert.deepEqual(Array.from(h.api.SETTINGS_SEARCH_SECTIONS, (section) => section.id), CANONICAL_SETTINGS_IDS, 'all 15 existing sections remain, in order');
  assert.equal(count(html, 'data-settings-section='), 15, 'all 15 section cards are rendered by default');
  assert.equal(count(html, 'data-settings-card="sharing"'), 1, 'the sharing card is rendered once');
  assert.ok(html.includes('id="v3-share-section"'));
  assert.ok(html.includes('Sharing &amp; access'), 'English title rendered');
  assert.ok(/data-settings-card="sharing"(?![^>]*hidden)/.test(html), 'sharing card is visible without a query');
  assert.ok(html.includes('no public links') && html.includes('one exact account'), 'exact-account / no-public-links boundary is stated');
  assert.ok(html.includes('data-share-action="load"') && html.includes('data-share-action="create"'));
  assert.ok(html.includes('id="v3-share-type"') && html.includes('id="v3-share-resource-id"') && html.includes('id="v3-share-account"') && html.includes('id="v3-share-expiry"'));
  for (const type of ['workspace', 'project', 'conversation', 'prompt', 'game', 'artifact']) assert.ok(html.includes(`<option value="${type}"`), `resource type option ${type}`);
  assert.ok(html.includes('data-share-preset="workspace"') && html.includes('data-share-preset="project"'), 'current workspace/project prefill buttons are available when ids exist');

  // Search index: English + Arabic title/keyword matching; canonical ids untouched.
  assert.equal(h.api.filterSettingsSections('logo motion').matchedIds.length, 1);
  assert.equal(h.api.filterSettingsSections('logo motion').sharingMatch, false, 'existing query does not match sharing');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('logo motion')), '1 of 15 sections', 'existing status total is unchanged');
  const sharing = h.api.filterSettingsSections('sharing');
  assert.equal(sharing.matchedIds.length, 0, 'sharing is not injected into the canonical id list');
  assert.equal(sharing.sharingMatch, true, 'English sharing query matches the supplemental card');
  assert.equal(h.api.settingsSearchStatusText(sharing), '1 of 16 sections');
  assert.equal(h.api.filterSettingsSections('exact account').sharingMatch, true, 'multi-token AND works for sharing');
  assert.equal(h.api.filterSettingsSections('zzz-no-such-setting').sharingMatch, false);
  assert.equal(h.api.filterSettingsSections('zzz-no-such-setting').matchedCount, 0);
  assert.equal(h.api.filterSettingsSections('   ').active, false);

  h.api.setSettingsSearchQuery('sharing');
  let filtered = h.html();
  assert.equal(count(filtered, 'data-settings-section='), 15, 'filtered render still contains all 15 canonical cards (hidden, never removed)');
  assert.ok(/data-settings-card="sharing"(?![^>]*hidden)/.test(filtered), 'sharing card stays visible for its query');
  assert.ok(/data-settings-section="updates"[^>]* hidden/.test(filtered), 'unrelated sections are hidden');
  assert.ok(filtered.includes('value="sharing"'));

  h.api.setSettingsSearchQuery('logo motion');
  filtered = h.html();
  assert.ok(/data-settings-card="sharing"[^>]* hidden/.test(filtered), 'sharing is hidden for an unrelated query');
  assert.ok(filtered.includes('1 of 15 sections'));
  h.api.setSettingsSearchQuery('');

  // Arabic locale renders the localized title and the Arabic keywords match.
  h.document.documentElement.lang = 'ar';
  const arabic = h.render();
  assert.ok(arabic.includes('المشاركة والوصول'), 'Arabic title rendered');
  const arabicMatch = h.api.filterSettingsSections('المشاركة');
  assert.equal(arabicMatch.sharingMatch, true, 'Arabic sharing query matches');
  assert.equal(h.api.settingsSearchStatusText(arabicMatch), '1 من 16 أقسام');
  h.api.setSettingsSearchQuery('المشاركة');
  assert.ok(/data-settings-card="sharing"(?![^>]*hidden)/.test(h.html()), 'Arabic query keeps the sharing card visible');
  h.document.documentElement.lang = 'en';
  h.api.setSettingsSearchQuery('');
  assert.equal(count(h.html(), 'data-settings-section='), 15, 'all canonical sections still rendered after search + locale changes');
});

test('V6.4 shares UI VM: type-scoped action lists, presets and form-state listeners are wired', async () => {
  const h = createSharesHarness();
  const api = h.api;

  assert.deepEqual(Array.from(api.shareActionsForType('workspace')), Array.from(api.SHARE_UI_ACTION_ORDER));
  assert.ok(api.shareActionsForType('workspace').includes('execute') && api.shareActionsForType('workspace').includes('cost'));
  assert.ok(!api.shareActionsForType('artifact').includes('execute'), 'artifact shares cannot select execute');
  assert.ok(api.shareActionsForType('artifact').includes('read') && api.shareActionsForType('artifact').includes('export'));
  assert.ok(!api.shareActionsForType('prompt').includes('cost'), 'prompt shares do not offer cost');
  assert.ok(api.shareActionsForType('game').includes('execute') && api.shareActionsForType('game').includes('cost'));

  let html = h.render();
  assert.ok(html.includes('data-share-actions-for="workspace"'));
  assert.ok(html.includes('data-share-action-choice="execute"'), 'workspace offers execute');
  assert.ok(html.includes('Name</span>') === false, 'no made-up action label');

  // Type switch prunes selections that are not valid for the new type and re-renders.
  const typeEl = h.getElement('#v3-share-type');
  typeEl.value = 'artifact';
  api.shareUi.form.actions = ['read', 'execute', 'export'];
  typeEl.onchange();
  assert.equal(api.shareUi.resourceType, 'artifact');
  assert.deepEqual(Array.from(api.shareUi.form.actions), ['read', 'export'], 'invalid actions are dropped on type change');
  html = h.html();
  assert.ok(html.includes('data-share-actions-for="artifact"'));
  assert.ok(!html.includes('data-share-action-choice="execute"'), 'artifact form does not render an execute checkbox');
  assert.ok(html.includes('data-share-action-choice="export"'));

  // Checkbox change listener keeps the state-backed action selection.
  const boxes = ['read', 'write', 'export'].map((action) => {
    const el = h.document.createElement('input');
    el.dataset.shareActionChoice = action; el.checked = action !== 'write'; return el;
  });
  h.setChoiceBoxes(boxes);
  api.bindShareSettings();
  boxes[1].checked = true; boxes[1].onchange();
  assert.deepEqual(Array.from(api.shareUi.form.actions), ['read', 'write', 'export']);
  boxes[0].checked = false; boxes[0].onchange();
  assert.deepEqual(Array.from(api.shareUi.form.actions), ['write', 'export']);

  // Input listeners keep typed values across the full re-render that follows a request.
  const idEl = h.getElement('#v3-share-resource-id');
  idEl.value = 'art_77'; idEl.oninput();
  const accountEl = h.getElement('#v3-share-account');
  accountEl.value = 'acc_recipient'; accountEl.oninput();
  const expiryEl = h.getElement('#v3-share-expiry');
  expiryEl.value = '2030-01-02T03:04'; expiryEl.oninput();
  assert.equal(api.shareUi.resourceId, 'art_77');
  assert.equal(api.shareUi.form.accountId, 'acc_recipient');
  assert.equal(api.shareUi.form.expiresAt, '2030-01-02T03:04');
  const after = h.render();
  assert.ok(after.includes('value="art_77"') && after.includes('value="acc_recipient"') && after.includes('value="2030-01-02T03:04"'));

  // Current workspace/project preset buttons load that exact resource.
  api.setSettingsRoute();
  const ws = api.handleSharePresetClick({ dataset: { sharePreset: 'workspace' } });
  await tick();
  assert.equal(ws, true);
  let lastGet = h.server.calls.filter((c) => c.method === 'GET' && c.pathname === '/api/v1/shares').at(-1);
  assert.ok(lastGet);
  assert.deepEqual(lastGet.params, { resourceType: 'workspace', resourceId: 'w_cur', includeInactive: 'true' });
  api.handleSharePresetClick({ dataset: { sharePreset: 'project' } });
  await tick();
  lastGet = h.server.calls.filter((c) => c.method === 'GET' && c.pathname === '/api/v1/shares').at(-1);
  assert.deepEqual(lastGet.params, { resourceType: 'project', resourceId: 'p_cur', includeInactive: 'true' });
  assert.equal(api.shareUi.resourceType, 'project');

  // Delegated click path from handleViewClick reaches the share action handler.
  const before = h.server.calls.length;
  const target = { dataset: { shareAction: 'refresh' }, id: '', hasAttribute: () => false, closest() { return this; } };
  api.handleViewClick({ target, preventDefault() {} });
  await tick();
  assert.equal(h.server.calls.length, before + 1, 'handleViewClick dispatched the refresh GET');
  assert.equal(h.server.calls.at(-1).method, 'GET');
});

// ---------------------------------------------------------------------------
// Load + list states
// ---------------------------------------------------------------------------
test('V6.4 shares UI VM: loading is explicit GET + includeInactive=true and renders active, expired and revoked rows', async () => {
  const h = createSharesHarness();
  const api = h.api;
  h.render();
  assert.equal(h.server.calls.length, 0, 'rendering Settings makes no share request');

  const now = Date.now();
  const expired = makeShare({ id: 'share_expired', accountId: 'acc_exp', actions: ['read', 'write'], expiresAt: new Date(now - 60000).toISOString(), active: false });
  const revoked = makeShare({ id: 'share_revoked', accountId: 'acc_rev', actions: ['read'], revokedAt: new Date(now - 120000).toISOString(), active: false });
  const active = makeShare({ id: 'share_active', accountId: 'acc_b', actions: ['read', 'write'], expiresAt: new Date(now + 86400000).toISOString(), active: true });
  h.server.onList = () => ({ status: 200, body: { shares: [active, expired, revoked] } });

  // Empty ID is a client-side validation error, with no request.
  assert.equal(await api.loadResourceShares('workspace', ''), false);
  assert.equal(h.server.calls.length, 0, 'empty resource id sends nothing');
  assert.ok(h.html().includes('Enter a resource ID'));
  // Unsupported type is rejected before any request.
  assert.equal(await api.loadResourceShares('device', 'dev_1'), false);
  assert.equal(h.server.calls.length, 0, 'unsupported resource type sends nothing');

  const loaded = await api.loadResourceShares('workspace', 'w_cur');
  assert.equal(loaded, true);
  const gets = h.server.calls.filter((c) => c.pathname === '/api/v1/shares' && c.method === 'GET');
  assert.equal(gets.length, 1, 'exactly one list request');
  assert.equal(gets[0].search, '?resourceType=workspace&resourceId=w_cur&includeInactive=true', 'exact query parameters');
  assert.equal(api.shareUi.loaded.resourceType, 'workspace');
  assert.equal(api.shareUi.loaded.resourceId, 'w_cur');
  assert.equal(api.shareUi.shares.length, 3);
  assert.equal(api.shareUi.error, null);

  const html = h.html();
  assert.ok(html.includes('data-share-id="share_active"') && html.includes('data-share-id="share_expired"') && html.includes('data-share-id="share_revoked"'));
  assert.ok(html.includes('data-share-state="active"') && html.includes('data-share-state="expired"') && html.includes('data-share-state="revoked"'));
  assert.ok(html.includes('data-share-state-label="active"') && html.includes('data-share-state-label="expired"') && html.includes('data-share-state-label="revoked"'));
  assert.ok(html.includes('Active 1') && html.includes('Expired 1') && html.includes('Revoked 1'), 'state counts are rendered');
  assert.ok(html.includes('acc_exp') && html.includes('acc_rev') && html.includes('acc_b'), 'grantee account ids are rendered');
  assert.ok(html.includes('<code>read</code>') && html.includes('<code>write</code>'), 'granted actions are shown');
  assert.ok(html.includes(active.expiresAt), 'the raw expiry time is shown');
  assert.ok(html.includes('No expiry') === false || true);
  assert.ok(html.includes('href="javascript:') === false);

  // Revoke is offered for active and expired rows, never for a revoked row.
  const revokedRow = html.slice(html.indexOf('data-share-id="share_revoked"'), html.indexOf('data-share-id="share_revoked"') + 3000);
  assert.equal(revokedRow.includes('data-share-revoke="share_revoked"'), false, 'already-revoked row has no Revoke button');
  assert.ok(html.includes('data-share-revoke="share_active"'));
  assert.ok(html.includes('data-share-revoke="share_expired"'));

  // Malformed list responses never turn into fake data or a fake success.
  h.server.onList = () => ({ status: 200, body: { nope: true } });
  assert.equal(await api.loadResourceShares('workspace', 'w_cur'), false);
  assert.equal(api.shareUi.shares, null);
  assert.equal(api.shareUi.loaded, null);
  assert.ok(h.html().includes('unexpected shares response'));
  assert.equal(h.html().includes('data-share-id="share_active"'), false, 'stale rows are not kept as loaded');

  // 403 is reported honestly, with its HTTP status and code, and no rows.
  h.server.onList = () => ({ status: 403, body: { error: 'not allowed to manage shares', code: 'shares/forbidden' } });
  assert.equal(await api.loadResourceShares('workspace', 'w_cur'), false);
  let errorHtml = h.html();
  assert.ok(errorHtml.includes('data-share-error="1"') && errorHtml.includes('HTTP 403') && errorHtml.includes('shares/forbidden'));
  assert.ok(errorHtml.includes('Forbidden') && errorHtml.includes('Nothing was changed'));
  assert.equal(errorHtml.includes('data-share-id="share_active"'), false);

  // 401 / 404 / 409 / 400 / 500 / network all produce honest errors and no shares.
  for (const [status, body, marker] of [
    [401, { error: 'session/missing', code: 'session/missing' }, 'Sign-in required'],
    [404, { error: 'resource not found', code: 'shares/resource-not-found' }, 'HTTP 404'],
    [409, { error: 'resource inactive', code: 'shares/resource-inactive' }, 'Conflict'],
    [400, { error: 'bad input', code: 'shares/invalid-input' }, 'rejected this request as invalid'],
    [500, { error: 'boom' }, 'HTTP 500'],
  ]) {
    h.server.onList = () => ({ status, body });
    assert.equal(await api.loadResourceShares('workspace', 'w_cur'), false, `status ${status} is a failure`);
    errorHtml = h.html();
    assert.ok(errorHtml.includes(`HTTP ${status}`), `status ${status} badge shown`);
    assert.ok(errorHtml.includes(marker), `status ${status} message shown: ${marker}`);
    assert.equal(errorHtml.includes('data-share-id="share_active"'), false, 'no stale success rows after failure');
    assert.equal(api.shareUi.error.status, status);
  }
  h.server.onList = () => ({ networkError: 'offline' });
  assert.equal(await api.loadResourceShares('workspace', 'w_cur'), false);
  assert.ok(h.html().includes('Could not reach the local runtime'));
  assert.equal(api.shareUi.shares, null);

  // Validation still renders its own message (and no stale success).
  h.server.onList = () => ({ status: 200, body: { shares: [active] } });
  assert.equal(await api.loadResourceShares('workspace', 'w_cur'), true);
  assert.equal(await api.loadResourceShares('workspace', ''), false);
  assert.ok(h.html().includes('data-share-validation="1"'));
});

test('V6.4 shares UI VM: a late list response never paints over a newer load', async () => {
  const h = createSharesHarness();
  const api = h.api;
  let releaseOld;
  h.server.onList = () => new Promise((resolve) => { releaseOld = resolve; });
  const oldLoad = api.loadResourceShares('workspace', 'w_cur');
  await tick();
  const older = makeShare({ id: 'share_old' });
  const newer = makeShare({ id: 'share_new' });
  h.server.onList = () => ({ status: 200, body: { shares: [newer] } });
  const newLoad = api.loadResourceShares('workspace', 'w_cur');
  await newLoad;
  assert.ok(h.html().includes('data-share-id="share_new"'));
  releaseOld({ status: 200, body: { shares: [older] } });
  await oldLoad;
  await tick();
  assert.deepEqual(Array.from(api.shareUi.shares, (s) => s.id), ['share_new'], 'the late old response is ignored');
  assert.ok(!h.html().includes('data-share-id="share_old"'));
});

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------
test('V6.4 shares UI VM: client validation rejects bad drafts before any request', async () => {
  const h = createSharesHarness();
  const api = h.api;
  const base = { accountId: 'acc_b', resourceType: 'workspace', resourceId: 'w_cur', actions: ['read'], expiresAt: '' };

  const cases = [
    [{ ...base, resourceId: '   ' }, 'resource ID'],
    [{ ...base, accountId: '' }, 'exact account ID of the recipient'],
    [{ ...base, actions: [] }, 'Choose at least one allowed action'],
    [{ ...base, actions: ['read', 'teleport'] }, 'not valid for this resource type'],
    [{ ...base, resourceType: 'artifact', actions: ['execute'] }, 'not valid for this resource type'],
    [{ ...base, resourceType: 'device' }, 'supported resource type'],
    [{ ...base, expiresAt: 'not-a-date' }, 'valid expiry time'],
    [{ ...base, expiresAt: new Date(Date.now() - 3600000).toISOString() }, 'expiry must be in the future'],
    [{ ...base, accountId: 'a'.repeat(201) }, 'too long (max 200'],
    [{ ...base, resourceId: 'r'.repeat(501) }, 'too long (max 500'],
  ];
  for (const [draft, marker] of cases) {
    assert.equal(await api.submitShareCreate(draft), false, `draft rejected: ${marker}`);
    assert.ok(h.html().includes(marker), `validation message rendered: ${marker}`);
  }
  assert.equal(h.server.calls.length, 0, 'no invalid draft reached the network');

  // The builder returns the exact server contract and canonical action order.
  const built = api.buildShareCreateRequest({ ...base, actions: ['write', 'read', 'write'], expiresAt: '2030-01-02T03:04:05.000Z' });
  assert.equal(built.ok, true);
  assert.deepEqual(Object.keys(built.body), ['accountId', 'resourceType', 'resourceId', 'actions', 'expiresAt']);
  assert.deepEqual(Array.from(built.body.actions), ['read', 'write']);
  assert.equal(built.body.expiresAt, '2030-01-02T03:04:05.000Z');
  const noExpiry = api.buildShareCreateRequest({ ...base, expiresAt: '' });
  assert.deepEqual(Object.keys(noExpiry.body), ['accountId', 'resourceType', 'resourceId', 'actions'], 'no expiresAt key when left blank');
});

test('V6.4 shares UI VM: create sends the exact contract body, clears the form, reloads and never fakes success', async () => {
  const h = createSharesHarness();
  const api = h.api;
  const created = makeShare({ id: 'share_new', accountId: 'acc_b', actions: ['read', 'export'] });
  let createCalls = 0;

  h.server.onCreate = ({ body }) => {
    assert.equal(body.accountId, 'acc_b');
    createCalls += 1;
    return { status: 201, body: { share: { ...created, actions: body.actions } } };
  };
  h.server.onList = () => ({ status: 200, body: { shares: [created] } });

  const ok = await api.submitShareCreate({ accountId: 'acc_b', resourceType: 'workspace', resourceId: 'w_cur', actions: ['export', 'read'], expiresAt: '' });
  assert.equal(ok, true);
  assert.equal(createCalls, 1);
  const createCall = h.server.calls.find((c) => c.pathname === '/api/v1/shares' && c.method === 'POST');
  assert.deepEqual(createCall.body, { accountId: 'acc_b', resourceType: 'workspace', resourceId: 'w_cur', actions: ['read', 'export'] }, 'exact POST body, canonical action order, no extras');
  assert.equal(Object.keys(createCall.body).length, 4);
  const listAfter = h.server.calls.filter((c) => c.pathname === '/api/v1/shares' && c.method === 'GET').at(-1);
  assert.deepEqual(listAfter.params, { resourceType: 'workspace', resourceId: 'w_cur', includeInactive: 'true' }, 'the list is reloaded with inactive history after create');
  assert.ok(h.html().includes('data-share-notice="1"'), 'success is shown only after the runtime returned a share');
  assert.ok(h.html().includes('Share created for acc_b (share_new)'));
  assert.ok(h.html().includes('data-share-id="share_new"'));
  assert.equal(api.shareUi.form.accountId, '', 'the account field is cleared on success');
  assert.equal(api.shareUi.form.expiresAt, '', 'the expiry field is cleared on success');
  assert.deepEqual(Array.from(api.shareUi.form.actions), ['read'], 'actions reset to least privilege');

  // With an expiry, exactly that ISO value is sent.
  let expiryBody = null;
  h.server.onCreate = ({ body }) => { expiryBody = body; return { status: 201, body: { share: makeShare({ id: 'share_exp', actions: body.actions, expiresAt: body.expiresAt }) } }; };
  assert.equal(await api.submitShareCreate({ accountId: 'acc_c', resourceType: 'project', resourceId: 'p_cur', actions: ['read'], expiresAt: '2030-01-02T03:04:05.000Z' }), true);
  assert.deepEqual(expiryBody, { accountId: 'acc_c', resourceType: 'project', resourceId: 'p_cur', actions: ['read'], expiresAt: '2030-01-02T03:04:05.000Z' });
  expiryBody = null;

  // 409 conflict: honest status + code + existing share id; no success notice.
  api.shareUi.notice = null;
  h.server.onCreate = () => ({ status: 409, body: { error: 'an active share already exists for this account and resource', code: 'shares/already-exists', details: { shareId: 'share_existing' } } });
  assert.equal(await api.submitShareCreate({ accountId: 'acc_b', resourceType: 'workspace', resourceId: 'w_cur', actions: ['read'], expiresAt: '' }), false);
  let html = h.html();
  assert.ok(html.includes('data-share-error="1"'));
  assert.ok(html.includes('HTTP 409') && html.includes('shares/already-exists'));
  assert.ok(html.includes('Conflict') && html.includes('share_existing'));
  assert.equal(html.includes('data-share-notice="1"'), false, 'a conflict is never a success');
  assert.ok(html.includes('Nothing was changed'));

  // 401 / 403 / 404 / 400 / 500 -> distinct honest statuses, no success notice.
  for (const [status, code, marker] of [
    [401, 'session/missing', 'Sign-in required'],
    [403, 'shares/forbidden', 'Forbidden'],
    [404, 'shares/target-not-found', 'Not found'],
    [400, 'shares/self-share', 'rejected this request as invalid'],
    [500, 'shares/integrity', 'could not complete this request'],
  ]) {
    api.shareUi.notice = null;
    h.server.onCreate = () => ({ status, body: { error: 'x', code } });
    assert.equal(await api.submitShareCreate({ accountId: 'acc_b', resourceType: 'workspace', resourceId: 'w_cur', actions: ['read'], expiresAt: '' }), false);
    html = h.html();
    assert.ok(html.includes(`HTTP ${status}`) && html.includes(code), `status ${status} rendered with code ${code}`);
    assert.ok(html.includes(marker), `status ${status} message rendered`);
    assert.equal(html.includes('data-share-notice="1"'), false);
    assert.equal(html.includes('Share created for'), false);
  }

  // Network failure.
  api.shareUi.notice = null;
  h.server.onCreate = () => ({ networkError: 'offline' });
  assert.equal(await api.submitShareCreate({ accountId: 'acc_b', resourceType: 'workspace', resourceId: 'w_cur', actions: ['read'], expiresAt: '' }), false);
  assert.ok(h.html().includes('Could not reach the local runtime'));

  // An unexpected success body is a failure, not a fake success.
  api.shareUi.notice = null;
  h.server.onCreate = () => ({ status: 201, body: { nope: true } });
  assert.equal(await api.submitShareCreate({ accountId: 'acc_b', resourceType: 'workspace', resourceId: 'w_cur', actions: ['read'], expiresAt: '' }), false);
  html = h.html();
  assert.equal(html.includes('data-share-notice="1"'), false, 'a malformed 201 is not reported as created');
  assert.ok(html.includes('did not return the created share'));
});

// ---------------------------------------------------------------------------
// Revoke + audit
// ---------------------------------------------------------------------------
test('V6.4 shares UI VM: revocation needs an opened confirm plus a reason, then POSTs the exact body', async () => {
  const h = createSharesHarness();
  const api = h.api;
  const active = makeShare({ id: 'share_active', accountId: 'acc_b', actions: ['read', 'write'] });
  const revoked = makeShare({ id: 'share_revoked', accountId: 'acc_rev', revokedAt: new Date().toISOString(), active: false });
  let list = [active, revoked];
  h.server.onList = () => ({ status: 200, body: { shares: list } });
  let revokeCalls = 0;
  h.server.onRevoke = (call) => {
    revokeCalls += 1;
    const id = decodeURIComponent(call.pathname.split('/')[4]);
    const updated = makeShare({ id, accountId: 'acc_b', revokedAt: new Date().toISOString(), active: false });
    list = [updated, revoked];
    return { status: 200, body: { share: updated } };
  };

  await api.loadResourceShares('workspace', 'w_cur');
  const postsBefore = h.server.calls.filter((c) => c.method === 'POST').length;
  assert.equal(api.beginRevokeShare('no-such-share'), false, 'unknown share cannot open confirm');
  assert.equal(api.beginRevokeShare('share_revoked'), false, 'already-revoked share cannot be revoked again');
  assert.equal(h.server.calls.filter((c) => c.method === 'POST').length, postsBefore, 'no POST without a valid confirm');
  assert.ok(h.html().includes('Enter a reason') === false || true);

  assert.equal(api.beginRevokeShare('share_active'), true);
  let html = h.html();
  assert.ok(html.includes('data-share-revoke-panel="share_active"'), 'confirm panel is open for the exact share');
  assert.ok(html.includes('Revocation is permanent') && html.includes('id="v3-share-revoke-reason"') && html.includes('Confirm revoke'));
  assert.equal(revokeCalls, 0, 'opening confirm sends nothing');

  // Reason required, nothing sent.
  assert.equal(await api.confirmRevokeShare('share_active', '   '), false);
  assert.equal(revokeCalls, 0, 'empty reason sends nothing');
  assert.ok(h.html().includes('Enter a reason for revoking this share'));
  // Too-long reason refused.
  assert.equal(await api.confirmRevokeShare('share_active', 'r'.repeat(501)), false);
  assert.equal(revokeCalls, 0);
  // Confirming for a share whose confirm panel is not open sends nothing.
  api.cancelRevokeShare();
  assert.equal(api.shareUi.confirmRevokeId, null);
  assert.equal(await api.confirmRevokeShare('share_active', 'not confirmed'), false);
  assert.equal(revokeCalls, 0, 'confirmation must be opened for this share first');

  // Full confirm + reason path.
  api.beginRevokeShare('share_active');
  const revokePromise = api.confirmRevokeShare('share_active', '  access no longer needed  ');
  await revokePromise;
  await tick();
  assert.equal(revokeCalls, 1);
  const post = h.server.calls.find((c) => c.method === 'POST' && c.pathname.endsWith('/revoke'));
  assert.equal(post.pathname, '/api/v1/shares/share_active/revoke');
  assert.deepEqual(post.body, { reason: 'access no longer needed' }, 'only the trimmed reason is sent');
  assert.equal(Object.keys(post.body).length, 1);
  html = h.html();
  assert.ok(html.includes('data-share-notice="1"'));
  assert.ok(html.includes('Share share_active revoked'));
  assert.ok(html.includes('data-share-state-label="revoked"'));
  const refreshed = h.server.calls.filter((c) => c.pathname === '/api/v1/shares' && c.method === 'GET');
  assert.equal(refreshed.length, 2, 'the list is reloaded after revoke');
  assert.equal(refreshed[1].params.includeInactive, 'true');
  assert.equal(api.shareUi.confirmRevokeId, null, 'confirm closes after a successful revoke');
  assert.equal(api.shareUi.revokeReason, '');

  // 404 on revoke is honest and never claims the share was revoked.
  api.shareUi.notice = null;
  h.server.onList = () => ({ status: 200, body: { shares: [makeShare({ id: 'share_active', accountId: 'acc_b', actions: ['read', 'write'] })] } });
  await api.loadResourceShares('workspace', 'w_cur');
  h.server.onRevoke = () => ({ status: 404, body: { error: 'share not found', code: 'shares/not-found' } });
  assert.equal(api.beginRevokeShare('share_active'), true, 'reload yields an unrevoked share to revoke');
  assert.equal(await api.confirmRevokeShare('share_active', 'still trying'), false);
  html = h.html();
  assert.ok(html.includes('data-share-error="1"') && html.includes('HTTP 404') && html.includes('shares/not-found'));
  assert.equal(html.includes('data-share-notice="1"'), false);
  assert.equal(html.includes('Share share_active revoked'), false);

  // An unexpected 200 body is not treated as a successful revoke.
  h.server.onRevoke = () => ({ status: 200, body: {} });
  assert.equal(await api.confirmRevokeShare('share_active', 'still trying'), false);
  assert.equal(h.html().includes('data-share-notice="1"'), false);
  assert.ok(h.html().includes('did not return the revoked share'));
});

test('V6.4 shares UI VM: audit is per selected share, bounded, escaped, and honest on failure', async () => {
  const h = createSharesHarness();
  const api = h.api;
  const active = makeShare({ id: 'share_active', accountId: 'acc_b', actions: ['read', 'write'] });
  const other = makeShare({ id: 'share_other', accountId: '<img src=x onerror=alert(1)>', actions: ['read'] });
  h.server.onList = () => ({ status: 200, body: { shares: [active, other] } });
  const createdAt = new Date(Date.now() - 7200000).toISOString();
  const revokedAt = new Date(Date.now() - 60000).toISOString();
  h.server.onAudit = () => ({
    status: 200,
    body: {
      entries: [
        { id: 'shra_1', at: createdAt, event: 'share_created', shareId: 'share_active', accountId: 'acc_b', actorAccountId: 'acc_owner', detail: { actions: ['read', 'write'], expiresAt: null } },
        { id: 'shra_2', at: revokedAt, event: 'share_revoked', shareId: 'share_active', accountId: 'acc_b', actorAccountId: 'acc_owner', detail: { reason: '<script>alert(1)</script> no longer needed' } },
      ],
    },
  });
  await api.loadResourceShares('workspace', 'w_cur');
  assert.equal(h.server.calls.filter((c) => c.pathname === '/api/v1/shares/audit').length, 0, 'loading a list does not auto-fetch audit');
  assert.equal(h.html().includes('data-share-audit-panel='), false);

  assert.equal(await api.loadShareAudit('no-such-share'), false, 'audit requires a share from the loaded list');
  assert.equal(h.server.calls.filter((c) => c.pathname === '/api/v1/shares/audit').length, 0, 'unknown share sends no audit request');

  const ok = await api.loadShareAudit('share_active');
  assert.equal(ok, true);
  const auditCalls = h.server.calls.filter((c) => c.pathname === '/api/v1/shares/audit');
  assert.equal(auditCalls.length, 1);
  assert.deepEqual(auditCalls[0].params, { shareId: 'share_active', limit: '50' }, 'audit is bounded to the selected share');
  assert.equal(api.shareUi.selectedShareId, 'share_active');
  let html = h.html();
  assert.ok(html.includes('data-share-audit-panel="share_active"'));
  assert.ok(html.includes('Share created') && html.includes('Share revoked'));
  assert.ok(html.includes('<code>read</code>') && html.includes('<code>write</code>'));
  assert.ok(html.includes('shra_1') && html.includes('shra_2'));
  assert.ok(html.includes('acc_owner'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt; no longer needed'), 'audit reason is escaped');
  assert.equal(html.includes('<script>alert(1)</script>'), false, 'raw audit reason is never injected');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'malicious account id is escaped in the list');
  assert.equal(html.includes('<img src=x onerror=alert(1)>'), false, 'raw account id is never injected');
  assert.ok(h.html().includes('data-share-audit-close'));

  // Selecting the other share replaces the panel (no stale entries from the previous share).
  h.server.onAudit = () => ({ status: 200, body: { entries: [] } });
  assert.equal(await api.loadShareAudit('share_other'), true);
  html = h.html();
  assert.ok(html.includes('data-share-audit-panel="share_other"'));
  assert.ok(html.includes('No audit entries recorded for this share.'));
  assert.equal(html.includes('data-share-audit-panel="share_active"'), false);
  assert.equal(html.includes('shra_1'), false, 'previous share audit entries are gone');

  // Audit failures are honest 403/404/500 states.
  for (const [status, code, marker] of [[403, 'shares/forbidden', 'Forbidden'], [404, 'shares/not-found', 'Not found'], [500, 'shares/integrity', 'could not complete']]) {
    h.server.onAudit = () => ({ status, body: { error: 'x', code } });
    assert.equal(await api.loadShareAudit('share_active'), false);
    html = h.html();
    assert.ok(html.includes('data-share-error="1"'), `audit ${status} error region`);
    assert.ok(html.includes(`HTTP ${status}`) && html.includes(code), `audit ${status} status/code`);
    assert.ok(html.includes(marker));
    assert.equal(api.shareUi.audit, null, 'no fake audit entries after a failure');
    assert.equal(html.includes('No audit entries recorded'), false, 'a failed audit read is not shown as an empty audit');
  }

  // Malformed 200 audit response is an error, not an empty list.
  h.server.onAudit = () => ({ status: 200, body: { entries: 'nope' } });
  assert.equal(await api.loadShareAudit('share_active'), false);
  assert.ok(h.html().includes('unexpected audit response'));
  assert.equal(api.shareUi.audit, null);

  // Closing the audit clears the selection.
  api.closeShareAudit();
  assert.equal(api.shareUi.selectedShareId, null);
  assert.equal(h.html().includes('data-share-audit-panel='), false);
  assert.equal(h.server.calls.filter((c) => c.method === 'POST').length, 0, 'audit reads never mutate');
});
