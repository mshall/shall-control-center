// V6.4 §9 U04 capture UI polish — VM tests for the two minor findings from the
// w136 live E2E observations (see docs/implementation/workstreams/v64-capture-e2e.md §7):
//
//   1. After the owner revokes a share, recipient B's Consent POST returns 404
//      `capture/not-found` and the follow-up GET of the preview also returns 404.
//      The stale `previewed` badge and Consent button must NOT stay rendered:
//      the preview is cleared, consent is no longer offered, and an honest
//      "no longer available / access may have been revoked or the preview
//      expired" explanation is shown next to the server's refusal code.
//      The same invalidation applies to 403 authorization-revoked and to
//      409 invalid-state/expired responses (and to the other preview actions:
//      cancel/deny/revoke/complete/fail, permission request/resolve, dispatch
//      re-read, audit refresh). A 5xx transient error must not drop the preview.
//   2. Disabled buttons — in particular `.btn.primary` such as the Consent
//      button while screenshot permission is not satisfied — need a visible
//      disabled state built only from theme tokens: neutral surface, muted
//      text, `cursor: not-allowed`, no hover accent.
//
// The VM runs the REAL v3-client.js source with a mocked fetch boundary (no
// browser). The opt-in live Chromium E2E separately re-checks computed styles
// and the rendered DOM after the share revoke.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as routeModel from '../src/experienceRoute.js';
import * as sidebarModel from '../src/sidebarModel.js';
import * as pluginDiscover from '../src/pluginDiscover.js';
import * as updateCenter from '../src/updateCenter.js';
import * as logoMotion from '../src/logoMotion.js';

const UNAVAILABLE_NOTE = /no longer available/i;

const CLIENT_SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CLIENT_CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const tick = async () => { for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const countIn = (haystack, needle) => haystack.split(needle).length - 1;

function jsonResponse(payload, status = 200) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return { ok: status >= 200 && status < 300, status, async text() { return text; } };
}

function makeFinderPreview(overrides = {}) {
  const digest = 'a'.repeat(64);
  return {
    schema: 'shall.capture-policy.preview.v1', previewId: 'pv_finder_1', state: 'previewed',
    action: 'review_code', kind: 'finder', label: 'Review Code', description: 'Review selected files',
    workspaceId: 'w_cur', createdAt: '2026-12-22T00:00:00.000Z', updatedAt: '2026-12-22T00:00:00.000Z',
    expiresAt: '2026-12-22T00:05:00.000Z', previewDigest: digest,
    resources: [{ path: '/approved/root/notes.txt', name: 'notes.txt', kind: 'file', sizeBytes: 14, canonicalPath: '/approved/root/notes.txt' }],
    screenshot: null, destination: null,
    permission: { id: null, required: false, state: 'not-required', satisfied: true, requestable: false, requestedAt: null, resolvedAt: null },
    plan: {
      action: 'review_code', label: 'Review Code', target: 'workspace', summary: 'Review selected files only',
      sideEffects: ['read_selected_resources'], writesWorkspace: false, requiresDestination: false, destination: null,
      selectedResourcesOnly: true, resourceCount: 1, requiresExplicitConsent: true,
      backgroundCapture: false, clipboardPolling: false,
      permission: { id: null, required: false, state: 'not-required', satisfied: true, requestable: false },
      previewTtlMs: 300000, crop: null, redactionCount: 0,
    },
    authorization: { preview: { checkedAt: '2026-12-22T00:00:00.000Z', grantId: 'w58_ws_w_cur_write' }, dispatch: null },
    consent: null, dispatch: null, outcome: null, closed: null, consentId: null,
    ...overrides,
  };
}

function makeScreenshotPreview(overrides = {}) {
  const digest = 'b'.repeat(64);
  return {
    schema: 'shall.capture-policy.preview.v1', previewId: 'pv_shot_1', state: 'previewed',
    action: 'ask_about', kind: 'screenshot', label: 'Ask about', description: 'Ask about a screenshot',
    workspaceId: 'w_cur', createdAt: '2026-12-22T00:00:00.000Z', updatedAt: '2026-12-22T00:00:00.000Z',
    expiresAt: '2026-12-22T00:05:00.000Z', previewDigest: digest,
    resources: [],
    screenshot: {
      image: { mimeType: 'image/png', width: 800, height: 600, byteLength: 2048, pixelCount: 480000 },
      origin: 'https://app.example.com', crop: { x: 0, y: 0, width: 800, height: 600 },
      redactions: [{ x: 10, y: 10, width: 40, height: 20, reason: 'email' }],
    },
    destination: null,
    permission: { id: 'screen_recording', required: true, state: 'not-determined', satisfied: false, requestable: true, requestedAt: null, resolvedAt: null },
    plan: {
      action: 'ask_about', label: 'Ask about', target: 'workspace', summary: 'Ask about the selected screenshot',
      sideEffects: [], writesWorkspace: false, requiresDestination: false, destination: null,
      selectedResourcesOnly: true, resourceCount: 0, requiresExplicitConsent: true,
      backgroundCapture: false, clipboardPolling: false,
      permission: { id: 'screen_recording', required: true, state: 'not-determined', satisfied: false, requestable: true },
      previewTtlMs: 300000, crop: { x: 0, y: 0, width: 800, height: 600 }, redactionCount: 1,
    },
    authorization: { preview: { checkedAt: '2026-12-22T00:00:00.000Z', grantId: 'w58_ws_w_cur_write' }, dispatch: null },
    consent: null, dispatch: null, outcome: null, closed: null, consentId: null,
    ...overrides,
  };
}

function makeDispatch(preview, dispatchId = 'cd_test_1') {
  return {
    dispatchId, previewId: preview.previewId, previewDigest: preview.previewDigest,
    action: preview.action, kind: preview.kind, label: preview.label, workspaceId: preview.workspaceId,
    resources: preview.resources, screenshot: preview.screenshot, destination: preview.destination,
    grantId: 'w58_ws_w_cur_write', authorizedAt: '2026-12-22T00:00:05.000Z', target: preview.plan.target,
    writesWorkspace: preview.plan.writesWorkspace, requiresDestination: preview.plan.requiresDestination,
    sideEffects: preview.plan.sideEffects, selectedResourcesOnly: true,
    backgroundCapture: false, clipboardPolling: false,
  };
}

function createCaptureHarness() {
  const elements = new Map();
  let document;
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
  pre('#v3-capture-reason', 'input').value = '';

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
    querySelectorAll() { return []; },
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
    onOptIn: () => ({ status: 200, body: { optIn: { finder: false, screenshots: false }, owner: true } }),
    onOptInPut: (call) => ({ status: 200, body: { optIn: call.body, revokedIds: [] } }),
    onFinderPreview: () => ({ status: 200, body: makeFinderPreview() }),
    onScreenshotPreview: () => ({ status: 200, body: makeScreenshotPreview() }),
    onGetPreview: () => ({ status: 200, body: makeFinderPreview() }),
    onConsent: () => ({ status: 409, body: { error: 'no consent responder', code: 'capture/invalid-state' } }),
    onPermissionRequest: () => ({ status: 200, body: makeScreenshotPreview({ state: 'permission_pending' }) }),
    onPermissionResolve: () => ({ status: 200, body: makeScreenshotPreview() }),
    onAction: (call, id, action) => ({ status: 200, body: { ...makeFinderPreview({ previewId: id }), state: action === 'fail' ? 'failed' : action === 'deny' ? 'denied' : action === 'revoke' ? 'revoked' : action === 'complete' ? 'completed' : 'cancelled' } }),
    onDispatch: () => ({ status: 200, body: { dispatch: makeDispatch(makeFinderPreview()) } }),
    onAudit: () => ({ status: 200, body: { events: [] } }),
  };

  function respond(response) {
    if (!response) return jsonResponse({ error: 'no response' }, 500);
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
    if (u.pathname === '/api/v1/capture/opt-in' && method === 'GET') return respond(await server.onOptIn(call));
    if (u.pathname === '/api/v1/capture/opt-in' && method === 'PUT') return respond(await server.onOptInPut(call));
    if (u.pathname === '/api/v1/capture/finder/preview' && method === 'POST') return respond(await server.onFinderPreview(call));
    if (u.pathname === '/api/v1/capture/screenshots/preview' && method === 'POST') return respond(await server.onScreenshotPreview(call));
    if (u.pathname === '/api/v1/capture/previews' && method === 'GET') return respond(await server.onListPreviews ? server.onListPreviews(call) : { status: 200, body: { previews: [] } });
    let m = /^\/api\/v1\/capture\/previews\/([^/]+)$/.exec(u.pathname);
    if (m && method === 'GET') return respond(await server.onGetPreview(call, decodeURIComponent(m[1])));
    m = /^\/api\/v1\/capture\/previews\/([^/]+)\/permission\/(request|resolve)$/.exec(u.pathname);
    if (m && method === 'POST') {
      const id = decodeURIComponent(m[1]);
      return respond(m[2] === 'request'
        ? await server.onPermissionRequest(call, id) : await server.onPermissionResolve(call, id));
    }
    m = /^\/api\/v1\/capture\/previews\/([^/]+)\/consent$/.exec(u.pathname);
    if (m && method === 'POST') return respond(await server.onConsent(call, decodeURIComponent(m[1])));
    m = /^\/api\/v1\/capture\/previews\/([^/]+)\/(cancel|deny|revoke|complete|fail)$/.exec(u.pathname);
    if (m && method === 'POST') return respond(await server.onAction(call, decodeURIComponent(m[1]), m[2]));
    m = /^\/api\/v1\/capture\/consents\/([^/]+)\/dispatch$/.exec(u.pathname);
    if (m && method === 'GET') return respond(await server.onDispatch(call, decodeURIComponent(m[1])));
    if (u.pathname === '/api/v1/capture/audit' && method === 'GET') return respond(await server.onAudit(call));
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
  const start = CLIENT_SOURCE.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = CLIENT_SOURCE.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  const script = `${CLIENT_SOURCE.slice(start, stop)}
;globalThis.__captureUi = {
  state, captureUi, captureSettingsHtml, capturePreviewHtml, captureDispatchHtml, capturePanelHtml,
  openCapturePanel, closeCapturePanel, renderCapturePanel, loadCaptureOptIn, setCaptureOptIn,
  previewCaptureFinder, previewCaptureScreenshot, consentCapturePreview, requestCapturePermission,
  resolveCapturePermission, captureAction, loadCaptureDispatch, loadCaptureAudit, bindCapturePanel,
  renderSettings, filterSettingsSections, settingsSearchStatusText, setSettingsSearchQuery,
  setCaptureOptIn, handleViewClick, openSettingsRegistryResult, settingsRegistryCardElement,
  SETTINGS_SEARCH_SECTIONS, SETTINGS_CAPTURE_SEARCH,
  getSettingsSearchQuery: () => settingsSearchQuery,
  setSettingsRoute: (opts = {}) => {
    nav = { route: { workspaceId: opts.workspaceId === undefined ? 'w_cur' : opts.workspaceId, projectId: opts.projectId === undefined ? 'p_cur' : opts.projectId, conversationId: null, folderId: null, view: 'settings', experience: 'professional' } };
    state.projects = [{ id: 'p_cur', name: 'Demo project', workspaceId: 'w_cur' }];
  },
};`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__captureUi;
  api.state.auth.blocked = false; api.state.auth.locked = false; api.state.auth.phase = 'local';
  api.setSettingsRoute();

  return {
    context, api, document, elements, server, localStorage,
    getElement: (selector) => elements.get(selector) || null,
    html: () => elements.get('#v3-view')?.innerHTML || '',
    modalHtml: () => elements.get('#v3-modal-box')?.innerHTML || '',
    render() { api.renderSettings(); return elements.get('#v3-view')?.innerHTML || ''; },
    setValue(id, value) {
      let el = elements.get(`#${id}`); if (!el) el = pre(`#${id}`, 'input');
      el.value = String(value); return el;
    },
  };
}


// ---------------------------------------------------------------------------
// 1. Share revoked while B has a previewed snapshot → Consent 404 → refresh 404.
// ---------------------------------------------------------------------------
test('V6.4 capture UI polish VM: 404 consent refresh clears the stale preview, removes Consent and explains revocation/unavailability', async () => {
  const h = createCaptureHarness();
  h.api.openCapturePanel();
  await tick();

  Object.assign(h.api.captureUi.form, {
    workspaceId: 'w_cur', finderAction: 'review_code', selectionPaths: '/approved/root/notes.txt', destination: '',
  });
  const preview = makeFinderPreview({ previewId: 'pv_shared_1' });
  h.server.onFinderPreview = () => ({ status: 200, body: preview });
  await h.api.previewCaptureFinder();
  await tick();
  assert.ok(h.modalHtml().includes('data-capture-state="previewed"'), 'B starts with a previewed snapshot');
  assert.ok(h.modalHtml().includes('id="v3-capture-consent"'), 'the Consent action is rendered before the share is revoked');
  assert.equal(h.api.captureUi.preview.previewId, 'pv_shared_1');

  // Owner revokes the project write share. The pending preview is now opaque
  // to B: the Consent POST answers 404 and so does the refresh GET.
  const notFound = { error: 'capture preview not found', code: 'capture/not-found' };
  h.server.onConsent = () => ({ status: 404, body: notFound });
  h.server.onGetPreview = () => ({ status: 404, body: notFound });

  await h.api.consentCapturePreview();
  await tick();

  const consentCall = h.server.calls.filter((c) => c.pathname.endsWith('/consent')).pop();
  assert.ok(consentCall, 'Consent was still attempted against the server');
  assert.deepEqual(consentCall.body, { digest: preview.previewDigest, confirm: true });
  const refreshCall = h.server.calls.find((c) => c.method === 'GET' && c.pathname === '/api/v1/capture/previews/pv_shared_1');
  assert.ok(refreshCall, 'the refused consent triggers a fresh preview GET');

  assert.equal(h.api.captureUi.preview, null, 'the stale preview snapshot is cleared');
  assert.equal(h.api.captureUi.dispatch, null, 'no stale dispatch metadata survives');
  assert.equal(h.api.captureUi.busy, '', 'busy state is released');

  const html = h.modalHtml();
  assert.ok(html.includes('data-capture-error="1"'), 'the server refusal is shown in an alert');
  assert.ok(html.includes('capture/not-found'), 'the server code is kept');
  assert.match(html, UNAVAILABLE_NOTE, 'the UI explains that this preview is no longer available');
  assert.match(html, /access may have been revoked/i, 'the explanation names revocation honestly (may, not definitely)');
  assert.equal(html.includes('data-capture-state'), false, 'the stale previewed badge is no longer rendered');
  assert.equal(html.includes('id="v3-capture-consent"'), false, 'Consent can no longer be clicked');
  assert.ok(html.includes('data-capture-empty="1"'), 'the preview box is back to the honest empty state');
  assert.equal(countIn(html, 'data-capture-error="1"'), 1, 'exactly one error alert is rendered');

  // The UI is not stuck: a fresh explicit preview restores the consent flow.
  const fresh = makeFinderPreview({ previewId: 'pv_shared_2', previewDigest: 'f'.repeat(64) });
  h.server.onFinderPreview = () => ({ status: 200, body: fresh });
  await h.api.previewCaptureFinder();
  await tick();
  assert.equal(h.api.captureUi.preview.previewId, 'pv_shared_2');
  assert.equal(h.api.captureUi.error, null);
  assert.ok(h.modalHtml().includes('data-capture-state="previewed"'));
  assert.ok(h.modalHtml().includes('id="v3-capture-consent"'), 'a new preview re-enables the explicit consent path');
});

// ---------------------------------------------------------------------------
// 1b. The real B share-revoke shape: the project WRITE share is gone (consent
//     404) but the workspace READ share still lets the refresh GET succeed
//     with the stale `previewed` snapshot. That snapshot must not be trusted.
// ---------------------------------------------------------------------------
test('V6.4 capture UI polish VM: a 200 refresh that echoes a still-previewed snapshot after a 404 consent is stale and is cleared too', async () => {
  const h = createCaptureHarness();
  h.api.openCapturePanel();
  await tick();
  const preview = makeFinderPreview({ previewId: 'pv_shared_readable' });
  h.api.captureUi.preview = preview;

  h.server.onConsent = () => ({ status: 404, body: { error: 'capture preview not found', code: 'capture/not-found' } });
  // Still-readable because B keeps workspace READ; state is still 'previewed'
  // because the route refused before the service could change it.
  h.server.onGetPreview = () => ({ status: 200, body: preview });

  await h.api.consentCapturePreview();
  await tick();

  assert.ok(h.server.calls.some((c) => c.method === 'GET' && c.pathname === '/api/v1/capture/previews/pv_shared_readable'),
    'the refresh GET was attempted and succeeded with the old snapshot');
  assert.equal(h.api.captureUi.preview, null, 'the readable-but-nonactionable snapshot is not re-installed');
  const html = h.modalHtml();
  assert.ok(html.includes('capture/not-found'));
  assert.match(html, UNAVAILABLE_NOTE);
  assert.equal(html.includes('data-capture-state'), false, 'no stale previewed badge');
  assert.equal(html.includes('id="v3-capture-consent"'), false, 'no stale Consent action');
  assert.ok(html.includes('data-capture-empty="1"'));
  assert.equal(countIn(html, 'data-capture-error="1"'), 1);
});

// ---------------------------------------------------------------------------
// 2. Revoked snapshot returned by a successful refresh, 409 invalid-state and
//    transient 5xx behaviour.
// ---------------------------------------------------------------------------
test('V6.4 capture UI polish VM: a refreshed revoked/expired preview and 409 invalid-state are honest; a 5xx does not erase the preview', async () => {
  {
    // 403 authorization-revoked, but GET returns the updated terminal snapshot.
    const h = createCaptureHarness();
    h.api.openCapturePanel(); await tick();
    const preview = makeFinderPreview({ previewId: 'pv_revoked_1' });
    h.api.captureUi.preview = preview;
    h.server.onConsent = () => ({ status: 403, body: { error: 'the preview is no longer valid', code: 'capture/authorization-revoked', reason: 'path-changed' } });
    h.server.onGetPreview = () => ({ status: 200, body: { ...preview, state: 'revoked', dispatch: null } });
    await h.api.consentCapturePreview(); await tick();
    const html = h.modalHtml();
    assert.ok(html.includes('data-capture-state="revoked"'), 'the refreshed revoked state replaces the stale previewed badge');
    assert.ok(html.includes('capture/authorization-revoked'));
    assert.equal(html.includes('id="v3-capture-consent"'), false, 'a revoked preview offers no Consent action');
    assert.equal(h.api.captureUi.preview.state, 'revoked');
  }
  {
    // 409 invalid-state from consent and again from the refresh read.
    const h = createCaptureHarness();
    h.api.openCapturePanel(); await tick();
    h.api.captureUi.preview = makeFinderPreview({ previewId: 'pv_invalid_1' });
    const invalid = { error: 'capture preview is not in a consentable state', code: 'capture/invalid-state' };
    h.server.onConsent = () => ({ status: 409, body: invalid });
    h.server.onGetPreview = () => ({ status: 409, body: invalid });
    await h.api.consentCapturePreview(); await tick();
    assert.equal(h.api.captureUi.preview, null, 'invalid-state clears the stale preview');
    const html = h.modalHtml();
    assert.ok(html.includes('capture/invalid-state'));
    assert.match(html, UNAVAILABLE_NOTE);
    assert.equal(html.includes('data-capture-state'), false);
    assert.equal(html.includes('id="v3-capture-consent"'), false);
  }
  {
    // 5xx is a transient failure: keep the preview but still show the error.
    const h = createCaptureHarness();
    h.api.openCapturePanel(); await tick();
    h.api.captureUi.preview = makeFinderPreview({ previewId: 'pv_500_1' });
    const failed = { error: 'capture request failed', code: 'capture/route-failed' };
    h.server.onConsent = () => ({ status: 500, body: failed });
    h.server.onGetPreview = () => ({ status: 500, body: failed });
    await h.api.consentCapturePreview(); await tick();
    assert.equal(h.api.captureUi.preview.previewId, 'pv_500_1', 'a transient 5xx does not erase an otherwise valid preview');
    const html = h.modalHtml();
    assert.ok(html.includes('capture/route-failed'));
    assert.ok(html.includes('data-capture-state="previewed"'));
    assert.ok(html.includes('id="v3-capture-consent"'));
    assert.equal(UNAVAILABLE_NOTE.test(html), false, 'the unavailable note is reserved for gone/invalid previews');
  }
});

// ---------------------------------------------------------------------------
// 3. The other preview-affecting actions also drop a preview when the server
//    answers 404 (e.g. B clicks Cancel/Permission/dispatch/audit after revoke).
// ---------------------------------------------------------------------------
test('V6.4 capture UI polish VM: cancel/permission/dispatch/audit 404s also clear the stale preview; 200 terminal states stay visible', async () => {
  const notFound = { status: 404, body: { error: 'capture preview not found', code: 'capture/not-found' } };
  const assertCleared = (h, label, code = 'capture/not-found') => {
    assert.equal(h.api.captureUi.preview, null, label + ': preview cleared');
    assert.equal(h.api.captureUi.busy, '', label + ': busy released');
    const html = h.modalHtml();
    assert.ok(html.includes(code), label + ': refusal code shown');
    assert.match(html, UNAVAILABLE_NOTE, label + ': unavailable note shown');
    assert.equal(html.includes('id="v3-capture-consent"'), false, label + ': consent no longer offered');
    assert.equal(html.includes('data-capture-state'), false, label + ': stale badge removed');
  };

  {
    const h = createCaptureHarness();
    h.api.openCapturePanel(); await tick();
    h.api.captureUi.preview = makeFinderPreview({ previewId: 'pv_action_404' });
    h.server.onAction = () => notFound;
    h.server.onGetPreview = () => notFound;
    await h.api.captureAction('revoke'); await tick();
    assertCleared(h, 'captureAction revoke');
  }
  {
    const h = createCaptureHarness();
    h.api.openCapturePanel(); await tick();
    h.api.captureUi.preview = makeScreenshotPreview({ previewId: 'pv_perm_req_404' });
    h.server.onPermissionRequest = () => notFound;
    h.server.onGetPreview = () => notFound;
    await h.api.requestCapturePermission(); await tick();
    assertCleared(h, 'permission request');
  }
  {
    const h = createCaptureHarness();
    h.api.openCapturePanel(); await tick();
    h.api.captureUi.preview = makeScreenshotPreview({ previewId: 'pv_perm_res_404', state: 'permission_pending' });
    h.server.onPermissionResolve = () => notFound;
    h.server.onGetPreview = () => notFound;
    await h.api.resolveCapturePermission(true); await tick();
    assertCleared(h, 'permission resolve');
  }
  {
    const h = createCaptureHarness();
    h.api.openCapturePanel(); await tick();
    const preview = makeFinderPreview({ previewId: 'pv_dispatch_404', state: 'consented', dispatch: null, consentId: 'cd_404' });
    h.api.captureUi.preview = preview;
    h.server.onDispatch = () => ({ status: 409, body: { error: 'capture consent is not in an active state', code: 'capture/invalid-state' } });
    h.server.onGetPreview = () => ({ status: 404, body: { error: 'capture preview not found', code: 'capture/not-found' } });
    await h.api.loadCaptureDispatch(); await tick();
    assertCleared(h, 'dispatch re-read', 'capture/invalid-state');
  }
  {
    const h = createCaptureHarness();
    h.api.openCapturePanel(); await tick();
    h.api.captureUi.preview = makeFinderPreview({ previewId: 'pv_audit_404' });
    h.server.onAudit = () => notFound;
    h.server.onGetPreview = () => notFound;
    await h.api.loadCaptureAudit(); await tick();
    assertCleared(h, 'audit refresh');
  }
  {
    // An audit 404 while the preview read still succeeds must not discard it.
    const h = createCaptureHarness();
    h.api.openCapturePanel(); await tick();
    h.api.captureUi.preview = makeFinderPreview({ previewId: 'pv_audit_500' });
    h.server.onAudit = () => ({ status: 500, body: { error: 'audit temporarily unavailable', code: 'capture/route-failed' } });
    h.server.onGetPreview = () => ({ status: 200, body: makeFinderPreview({ previewId: 'pv_audit_500' }) });
    await h.api.loadCaptureAudit(); await tick();
    assert.equal(h.api.captureUi.preview.previewId, 'pv_audit_500');
    assert.ok(h.modalHtml().includes('capture/route-failed'));
    assert.ok(h.modalHtml().includes('data-capture-state="previewed"'));
  }
});

// ---------------------------------------------------------------------------
// 4. Disabled primary button styling — theme tokens, not hard-coded colours.
// ---------------------------------------------------------------------------
test('V6.4 capture UI polish: .btn:disabled and .btn.primary:disabled use theme tokens (no hex) and a non-hover disabled affordance', () => {
  // Slice the global button block (`.btn` … before `.badge`).
  const start = CLIENT_CSS.indexOf('.btn {');
  const end = CLIENT_CSS.indexOf('.badge {', start);
  assert.ok(start > 0 && end > start, 'button CSS block found');
  const btnBlock = CLIENT_CSS.slice(start, end);

  assert.match(btnBlock, /\.btn:disabled\s*\{[^}]*cursor:\s*not-allowed/, 'generic disabled button gets a not-allowed cursor');
  assert.match(btnBlock, /\.btn:disabled\s*\{[^}]*opacity:/, 'generic disabled button is dimmed');
  assert.match(btnBlock, /\.btn\.primary:disabled\s*\{[^}]*background:\s*var\(--surface-2\)/,
    'disabled primary uses the neutral surface token, not the accent');
  assert.match(btnBlock, /\.btn\.primary:disabled\s*\{[^}]*color:\s*var\(--muted\)/,
    'disabled primary text uses the muted theme token');
  assert.match(btnBlock, /\.btn\.primary:disabled\s*\{[^}]*border-color:\s*var\(--line\)/,
    'disabled primary border uses the line token');
  assert.match(btnBlock, /\.btn\.primary:disabled:hover\s*\{[^}]*background:\s*var\(--surface-2\)/,
    'hovering a disabled primary does not restore the accent');
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(btnBlock), false, 'no fixed hex colours in the button rules');
  assert.equal(btnBlock.includes('url(') || btnBlock.includes('@import'), false, 'no external assets');

  // The Consent button is the live instance: it carries `class="btn primary"`,
  // so the new `.btn.primary:disabled` rule applies exactly to it.
  assert.ok(CLIENT_SOURCE.includes('class="btn primary" id="v3-capture-consent"${satisfied && !captureUi.busy ? \'\' : \' disabled\'}'),
    'the Consent button keeps its primary class and native disabled attribute');
});
