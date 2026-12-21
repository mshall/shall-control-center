// V6.4 O03 — Diagnostics & safe repairs UI (w92) — static contract + a VM of
// the REAL v3-client.js source (module imports stripped) with a mocked fetch
// boundary for /api/v1/repairs/**. No browser / Playwright here; the real
// headless Chromium preview→apply flow lives in v64-repair-live-e2e.test.js.
//
// Proves: reachability from Settings, the read-only diagnostics panel and the
// command palette; the preview is POST /api/v1/repairs/preview and nothing is
// requested on open; apply needs the review checkbox plus a 64-hex fingerprint
// and sends exactly { planFingerprint, confirm: true, confirmedBy }; statuses,
// bounded issues, manual guidance, allow-listed target/backup relative paths,
// blocked/refused reasons, verification, backup attestation and audit render;
// 403/404/409/500/network and invalid fingerprints are honest; dangerous
// targets are withheld and all dynamic text is escaped.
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

const REPAIR_BLOCK_START = '// V6.4 O03 — Diagnostics & safe repairs (real /api/v1/repairs/* routes).';
const REPAIR_BLOCK_END = 'async function loadVariants()';
const REPAIR_BLOCK = sliceBetween(REPAIR_BLOCK_START, REPAIR_BLOCK_END);

const FP = 'a'.repeat(64);
const FP2 = 'd'.repeat(64);
const BACKUP_PATH = 'repairs/aaaaaaaaaaaa/local-runtime.json.bak';
const BACKUP_SHA = 'c'.repeat(64);

// ---------------------------------------------------------------------------
// Static wiring / reachability contract
// ---------------------------------------------------------------------------
test('V6.4 repair UI static: reachable from Settings, runtime diagnostics and the palette; old surfaces stay', () => {
  assert.ok(SOURCE.includes('id="v3-runtime-repairs"'), 'Settings exposes the repair entry');
  assert.ok(SOURCE.includes('Review safe repairs…'), 'the entry is labelled');
  assert.ok(SOURCE.includes("if (t.id === 'v3-runtime-repairs') { openRepairPanel(); return; }"), 'the Settings click delegation opens the panel');
  assert.ok(SOURCE.includes('id="runtime-diagnostics-repairs"'), 'the read-only diagnostics modal links to safe repairs');
  assert.ok(SOURCE.includes("$('#runtime-diagnostics-repairs').onclick = () => { closeModal(); openRepairPanel(); };"), 'diagnostics link closes that modal then opens repairs');
  assert.ok(SOURCE.includes("items.push({ label: 'Diagnostics & safe repairs — bounded preview', kind: 'action', run: () => openRepairPanel() });"), 'command palette exposes the panel');
  // Existing diagnostics / emergency surfaces are preserved.
  assert.ok(SOURCE.includes('id="v3-runtime-diagnostics"'), 'existing diagnostics entry remains');
  assert.ok(SOURCE.includes("if (t.id === 'v3-runtime-diagnostics') { openRuntimeDiagnostics(); return; }"), 'existing diagnostics click handler remains');
  assert.ok(SOURCE.includes("items.push({ label: 'Runtime diagnostics', kind: 'action', run: () => openRuntimeDiagnostics() });"), 'existing palette entry remains');
  assert.ok(SOURCE.includes('Read-only. Nothing is started, stopped, repaired or restarted from this panel.'), 'diagnostics read-only copy remains');
  assert.ok(SOURCE.includes('Read-only checks collected by this local runtime. Nothing is started, stopped, repaired or restarted from this panel.'), 'diagnostics modal copy remains');
  // Diagnostics search index still has exactly the existing 15 sections; the repair entry lives inside the diagnostics card.
  assert.equal(count(SOURCE, 'data-settings-section="repairs"'), 0, 'no extra settings section was added');
  assert.ok(SOURCE.includes('data-settings-section="diagnostics"'));
  const settings = sliceBetween('function renderSettings() {', '\n// V6.4 account UI');
  assert.ok(settings.includes('id="v3-runtime-repairs"'));
});

test('V6.4 repair UI static: only the three real /api/v1/repairs routes are used; nothing auto-runs', () => {
  assert.ok(REPAIR_BLOCK.includes("post('/api/v1/repairs/preview', {})"), 'preview is POST /api/v1/repairs/preview with {}');
  assert.ok(REPAIR_BLOCK.includes("post('/api/v1/repairs/apply', { planFingerprint: fp, confirm: true, confirmedBy: 'owner' })"), 'apply sends the fingerprint, confirm:true and a fixed safe label');
  assert.ok(REPAIR_BLOCK.includes("api('/api/v1/repairs/audit?limit=10')"), 'audit is a bounded read-only GET');
  assert.ok(!REPAIR_BLOCK.includes('/api/v1/health/repairs'), 'the old V5 health repair routes are not reused');
  assert.ok(!REPAIR_BLOCK.includes('/api/v1/emergency/'), 'emergency routes are not touched');
  assert.ok(!/setInterval|setTimeout|requestIdleCallback/.test(REPAIR_BLOCK), 'no timer/scheduler/poll in the repair surface');
  assert.ok(!REPAIR_BLOCK.includes('localStorage'), 'no repair state is persisted');
  assert.ok(!REPAIR_BLOCK.includes('console.'), 'no console logging');
  assert.ok(!REPAIR_BLOCK.includes("method: 'POST'"), 'no ad-hoc POST bypasses post()');
  // openRepairPanel only reads the audit; preview stays user-triggered.
  const open = sliceBetween('function openRepairPanel() {', 'async function previewRepairs(');
  assert.ok(open.includes('loadRepairAudit();'), 'opening loads only the read-only audit');
  assert.ok(!open.includes('previewRepairs('), 'opening does not request a preview');
  assert.ok(!open.includes('/repairs/apply'), 'opening never applies');
  const preview = sliceBetween('async function previewRepairs(', 'async function loadRepairAudit(');
  assert.ok(!preview.includes('/repairs/apply'), 'preview never applies');
  assert.ok(preview.includes('post(\'/api/v1/repairs/preview\', {})'), 'preview is the documented POST');
  // compile-time server allow-list: fingerprint regex / strict true.
  assert.ok(REPAIR_BLOCK.includes("/^[0-9a-f]{64}$/"), '64-hex fingerprint is enforced');
  assert.ok(REPAIR_BLOCK.includes('fingerprint !== plan.fingerprint'), 'preview/plan fingerprint equality is required');
  assert.ok(REPAIR_BLOCK.includes('confirm: true'), 'confirm is the literal boolean true');
  const apply = sliceBetween('async function applyRepairs() {', 'async function loadVariants()');
  assert.ok(apply.indexOf('repairUi.reviewAcknowledged') < apply.indexOf("post('/api/v1/repairs/apply'"), 'the ack check precedes the apply POST');
  assert.ok(apply.indexOf('repairFingerprintValid(fp)') < apply.indexOf("post('/api/v1/repairs/apply'"), 'the fingerprint check precedes the apply POST');
  // Dynamic values are escaped; targets are allow-listed and withheld otherwise.
  assert.ok(REPAIR_BLOCK.includes('const REPAIR_UI_ROOTS = Object.freeze('), 'an allow-listed target root set exists');
  assert.ok(REPAIR_BLOCK.includes('Target withheld'), 'malformed/unknown targets are withheld');
  assert.ok(REPAIR_BLOCK.includes('Backup path withheld'), 'malformed backup paths are withheld');
  assert.ok(REPAIR_BLOCK.includes('function repairTargetHtml(target)'), 'target rendering is centralized');
  for (const needle of ['esc(fp)', 'esc(code)', 'esc(state)', 'esc(String(plan.summary', 'esc(key)', 'esc(backup.relativePath)']) {
    assert.ok(REPAIR_BLOCK.includes(needle), `dynamic output is escaped: ${needle}`);
  }
  assert.ok(!REPAIR_BLOCK.includes('innerHTML = `<pre>${'), 'no raw unescaped HTML pre blocks');
});

test('V6.4 repair UI static: CSS is theme-token only, wraps on mobile and adds no external assets', () => {
  const tail = CSS.slice(CSS.indexOf('V6.4 O03 — Diagnostics & safe repairs. Reachable from Settings'));
  assert.ok(tail.length > 500, 'repair CSS section exists');
  assert.ok(tail.includes('.repair-panel') && tail.includes('.repair-review') && tail.includes('.repair-audit-record'));
  assert.ok(tail.includes('var(--surface)') && tail.includes('var(--line)') && tail.includes('var(--orange)'));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(tail), 'no fixed hex colours in the repair CSS');
  assert.ok(!tail.includes('url(') && !tail.includes('@import'), 'no external assets');
  assert.ok(tail.includes('overflow-wrap: anywhere') && tail.includes('min-width: 0'), 'long hashes and targets wrap');
  assert.ok(tail.includes('@media (max-width: 620px)'), 'mobile layout rules exist');
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
function previewResponse(overrides = {}) {
  const planOverrides = overrides.plan || {};
  return {
    ok: true,
    fingerprint: overrides.fingerprint || FP,
    status: overrides.status || 'preview',
    plan: {
      schemaVersion: 1,
      kind: 'shall.repair-plan',
      generatedAt: '2026-12-22T00:00:00.000Z',
      status: 'preview',
      canApply: false,
      fingerprint: overrides.fingerprint || FP,
      summary: '2 safe repair actions proposed; explicit owner confirmation and any required backup are still needed before anything is applied.',
      counts: { issues: 3, knownIssues: 3, unknownIssues: 0, actions: 3, mutations: 2, ready: 0, needsConfirmation: 2, blocked: 0, refused: 0, noOp: 0, manual: 1 },
      apply: { allowed: false, reason: 'awaiting-confirmation' },
      approval: { required: true, confirmed: false, backupRequired: true, backupVerified: false, confirmedBy: null, confirmedAt: null },
      blockedReasons: [],
      refusalReasons: [],
      issues: [
        { code: 'stale-pid', known: true, outcome: 'planned', reason: 'awaiting-confirmation', occurrences: 1, actionIds: ['a1'] },
        { code: 'log-oversized', known: true, outcome: 'planned', reason: 'awaiting-confirmation', occurrences: 1, actionIds: ['a2'] },
        { code: 'port-conflict', known: true, outcome: 'manual', reason: 'manual-only', occurrences: 1, actionIds: ['a3'] },
      ],
      actions: [
        {
          id: 'a1', kind: 'remove-stale-pid', title: 'Remove stale PID metadata', guidance: null,
          mutation: true, reversible: true, state: 'needs-confirmation', reason: 'awaiting-confirmation',
          reasonText: 'The recorded PID metadata is stale; the process is not alive.',
          target: { root: 'runDir', relativePath: 'local-runtime.json' },
          preconditions: [{ id: 'pid-dead', passed: true }, { id: 'schema-valid', passed: true, value: 1 }],
          requires: { confirmation: true, backup: true },
          backup: { required: true, root: 'backupDir', relativePath: BACKUP_PATH, note: 'Verified copy before deletion.' },
          steps: ['Copy the metadata file to the verified backup path.', 'Delete only the single verified metadata file.'],
          verification: [
            { id: 'file-absent', description: 'The metadata file is absent.', expect: 'file-absent' },
            { id: 'file-exists', description: 'The backup exists with matching bytes.', expect: 'file-exists' },
          ],
          rollback: { available: true, description: 'Restore the verified backup copy.' },
          idempotencyKey: 'b'.repeat(64),
        },
        {
          id: 'a2', kind: 'rotate-log', title: 'Rotate an oversized runtime log', guidance: null,
          mutation: true, reversible: true, state: 'needs-confirmation', reason: 'awaiting-confirmation',
          reasonText: 'The runtime log is over the configured size bound.',
          target: { root: 'logDir', relativePath: 'local-runtime.log' },
          preconditions: [{ id: 'log-oversized', passed: true }],
          requires: { confirmation: true, backup: false },
          backup: { required: false, root: null, relativePath: null, note: 'Rotation keeps the archive bytes.' },
          steps: ['Rename only the verified log to its sibling .1 archive.'],
          verification: [{ id: 'log-archive-exists', description: 'The archive exists with the same bytes.', expect: 'log-archive-exists' }],
          rollback: { available: true, description: 'Rename the archive back.' },
          idempotencyKey: 'e'.repeat(64),
        },
        {
          id: 'a3', kind: 'manual-guidance', title: 'Choose a different loopback port', guidance: 'choose-loopback-port',
          mutation: false, reversible: false, state: 'manual', reason: 'manual-only',
          reasonText: 'The configured port is used by another process; choose a free loopback port.',
          target: null, preconditions: [], requires: { confirmation: false, backup: false }, backup: null,
          steps: ['Choose another loopback port in Settings.', 'Restart the runtime and re-run diagnostics.'],
          verification: [{ id: 'port-free', description: 'The chosen port is free.', expect: 'manual-check-confirmed' }],
          rollback: { available: false, description: 'Manual guidance only: this plan changes nothing.' },
          idempotencyKey: null,
        },
      ],
      bounded: { maxActions: 16, actions: 3, maxLogRotations: 4, logRotations: 1, maxCleanupEntries: 8, cleanupEntries: 0, maxCleanupBytes: 64 * 1024 * 1024, cleanupBytes: 0, truncated: false },
      limits: ['Allow-listed repairs only.'],
      ...planOverrides,
    },
    diagnostics: overrides.diagnostics || {
      available: true, overall: 'needs_attention',
      counts: { pass: 2, warn: 1, fail: 1, untested: 1, total: 5 },
      mappedIssues: ['stale-pid', 'port-conflict'], unmappedFailure: false,
    },
    sources: { filesystemIssues: ['log-oversized'], diagnosticsIssues: ['stale-pid', 'port-conflict'], diagnosticUnmappedFailure: false },
    profile: { database: { migrations: 65, ready: true, integrityOk: true }, port: { port: 3985, availability: 'in_use', conflict: true } },
    executionLimits: { maxApplyActions: 16, maxBackupBytesPerFile: 64 * 1024 * 1024, maxBackupBytesTotal: 64 * 1024 * 1024, maxAuditQuery: 200 },
  };
}

function noopPreview(fingerprint = FP2) {
  const response = previewResponse({ fingerprint });
  response.plan.fingerprint = fingerprint;
  response.plan.status = 'no-op';
  response.plan.summary = 'Nothing to repair: no safe mutation is needed for the supplied issues and observations.';
  response.plan.counts = { issues: 0, knownIssues: 0, unknownIssues: 0, actions: 0, mutations: 0, ready: 0, needsConfirmation: 0, blocked: 0, refused: 0, noOp: 0, manual: 0 };
  response.plan.issues = [];
  response.plan.actions = [];
  response.plan.blockedReasons = [];
  response.plan.refusalReasons = [];
  response.plan.bounded = { ...response.plan.bounded, actions: 0, logRotations: 0, cleanupEntries: 0, cleanupBytes: 0, truncated: false };
  response.diagnostics.mappedIssues = [];
  response.sources = { filesystemIssues: [], diagnosticsIssues: [], diagnosticUnmappedFailure: false };
  return response;
}

function applySuccess(fingerprint = FP) {
  const audit = {
    id: 7, at: '2026-12-22T00:00:20.000Z', event: 'repair.apply', planFingerprint: fingerprint,
    confirmedBy: 'owner', currentFingerprint: fingerprint, currentStatus: 'ready',
    reasons: [], status: 'applied', code: null, verified: true,
    counts: { planned: 2, applied: 2, failed: 0, skipped: 0 },
    actions: [
      { actionId: 'a1', kind: 'remove-stale-pid', target: { root: 'runDir', relativePath: 'local-runtime.json' }, state: 'applied' },
      { actionId: 'a2', kind: 'rotate-log', target: { root: 'logDir', relativePath: 'local-runtime.log' }, state: 'applied' },
    ],
    backupAttestation: null,
  };
  return {
    ok: true, outcome: 'applied', verified: true, planFingerprint: fingerprint, confirmedBy: 'owner',
    verifiedAt: '2026-12-22T00:00:20.000Z',
    plan: noopPreview(fingerprint).plan,
    actions: [
      {
        actionId: 'a1', kind: 'remove-stale-pid', target: { root: 'runDir', relativePath: 'local-runtime.json' },
        state: 'applied',
        backup: { root: 'backupDir', relativePath: BACKUP_PATH, bytes: 123, sha256: BACKUP_SHA, verified: true },
        verification: [
          { id: 'file-absent', expect: 'file-absent', passed: true },
          { id: 'file-exists', expect: 'file-exists', passed: true },
        ],
      },
      {
        actionId: 'a2', kind: 'rotate-log', target: { root: 'logDir', relativePath: 'local-runtime.log' },
        state: 'applied', backup: null,
        verification: [{ id: 'log-archive-exists', expect: 'log-archive-exists', passed: true }],
      },
    ],
    backupAttestation: {
      planFingerprint: fingerprint, verifiedAt: '2026-12-22T00:00:20.000Z', verified: true,
      copies: [{
        actionId: 'a1', kind: 'remove-stale-pid', target: { root: 'runDir', relativePath: 'local-runtime.json' },
        backup: { root: 'backupDir', relativePath: BACKUP_PATH }, bytes: 123, sha256: BACKUP_SHA, verified: true,
      }],
    },
    audit,
  };
}

function jsonResponse(payload, status = 200) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return { ok: status >= 200 && status < 300, status, async text() { return text; } };
}

// ---------------------------------------------------------------------------
// VM harness — the REAL v3-client.js source, mocked fetch boundary only
// ---------------------------------------------------------------------------
function createRepairHarness() {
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

  const documentListeners = new Map();
  document = {
    documentElement: { lang: 'en', dir: 'ltr', dataset: {}, clientWidth: 1200, clientHeight: 800 },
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
    onPreview: () => ({ status: 500, body: { ok: false, error: 'no preview responder', code: 'repair/preview-failed' } }),
    onApply: () => ({ status: 500, body: { ok: false, error: 'no apply responder', code: 'repair/apply-failed' } }),
    onAudit: () => ({ status: 200, body: { records: [], count: 0, total: 0, limit: 10, planFingerprint: null } }),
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
    server.calls.push({ path: raw, pathname: u.pathname, search: u.search, method, body: parsedBody });
    if (u.pathname === '/api/v1/repairs/preview' && method === 'POST') return respond(await server.onPreview({ body: parsedBody }));
    if (u.pathname === '/api/v1/repairs/apply' && method === 'POST') return respond(await server.onApply({ body: parsedBody }));
    if (u.pathname === '/api/v1/repairs/audit' && method === 'GET') return respond(await server.onAudit({ search: u.search }));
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
;globalThis.__repair = {
  state, repairUi, openRepairPanel, closeRepairPanel, renderRepairPanel, repairPanelHtml, repairModalHtml,
  previewRepairs, loadRepairAudit, beginRepairReview, cancelRepairReview, applyRepairs,
  repairPreviewBodyHtml, repairTargetHtml, repairFingerprintValid, repairErrorInfo, repairApplyReportHtml,
  repairApplyBoxHtml, repairReviewHtml, repairAuditHtml, repairStatusBadgeHtml,
  repairActionsHtml, repairIssuesHtml, repairReasonsHtml,
  renderSettings, buildPaletteItems, handleViewClick, openRuntimeDiagnostics, closeModal,
  getNav: () => nav,
};`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__repair;
  api.state.auth.blocked = false; api.state.auth.locked = false; api.state.auth.phase = 'local';
  return {
    context, api, document, elements, server, storage, localStorage,
    getElement: (selector) => elements.get(selector) || null,
    modalHtml: () => elements.get('#v3-modal-box')?.innerHTML || '',
    async open() { api.openRepairPanel(); await tick(); },
  };
}

async function previewed(h) {
  await h.open();
  await h.api.previewRepairs();
  await tick();
  return h.modalHtml();
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------
test('V6.4 repair UI VM: opening is read-only — no preview and no apply until the user clicks Preview', async () => {
  const h = createRepairHarness();
  await h.open();
  assert.equal(h.getElement('#v3-modal').hidden, false, 'modal opened');
  assert.equal(h.getElement('#v3-app').inert, true, 'modal marks the app inert');
  assert.equal(h.api.repairUi.open, true);
  const calls = h.server.calls.map((c) => `${c.method} ${c.pathname}`);
  assert.ok(calls.every((line) => line === 'GET /api/v1/repairs/audit'), `opening only reads the audit: ${calls.join(', ')}`);
  assert.equal(calls.some((line) => line.includes('/preview')), false, 'no preview is requested just by opening');
  assert.equal(calls.some((line) => line.includes('/apply')), false, 'no apply is requested just by opening');
  assert.ok(h.modalHtml().includes('Preview safe repairs'), 'the explicit Preview button is present');
  assert.ok(h.modalHtml().includes('No preview yet'), 'initial state says no preview yet');
  assert.ok(h.modalHtml().includes('Previous preview') === false);
  assert.ok(h.modalHtml().includes('never runs automatically') || h.modalHtml().includes('nothing runs automatically'), 'auto-run boundary is stated');
});

test('V6.4 repair UI VM: preview renders status, bounded issues, manual guidance, allow-listed targets, reasons and fingerprint', async () => {
  const h = createRepairHarness();
  h.server.onPreview = () => ({ status: 200, body: previewResponse() });
  const html = await previewed(h);
  const calls = h.server.calls.filter((c) => c.pathname === '/api/v1/repairs/preview');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(calls[0].body, {}, 'preview body is {}');
  assert.equal(h.server.calls.some((c) => c.pathname === '/api/v1/repairs/apply'), false, 'preview itself never applies');

  assert.ok(html.includes('data-repair-status="preview"'), 'status badge');
  assert.ok(html.includes('Preview only — nothing applied'));
  assert.ok(html.includes(FP), 'full 64-hex fingerprint is shown');
  assert.ok(html.includes('data-repair-fingerprint="1"'));
  assert.ok(html.includes('data-repair-actions="1"'));
  assert.ok(html.includes('data-repair-kind="remove-stale-pid"'));
  assert.ok(html.includes('data-repair-kind="rotate-log"'));
  assert.ok(html.includes('data-repair-action-state="needs-confirmation"'));
  assert.ok(html.includes('runDir</code> / <code>local-runtime.json'), 'redacted relative target (root + path)');
  assert.ok(html.includes('logDir</code> / <code>local-runtime.log'));
  assert.ok(html.includes('backupDir</code> / <code>' + BACKUP_PATH), 'backup relative path is shown');
  assert.ok(html.includes('data-repair-issues="1"'));
  assert.ok(html.includes('stale-pid') && html.includes('log-oversized') && html.includes('port-conflict'));
  assert.ok(html.includes('awaiting-confirmation') && html.includes('explicit owner confirmation is still required'));
  assert.ok(html.includes('Bounded plan:'), 'bounded counters shown');
  assert.ok(html.includes('3 of 16 actions used'));
  assert.ok(html.includes('data-repair-manual="1"'));
  assert.ok(html.includes('Manual guidance — never automatic (1)'));
  assert.ok(html.includes('Choose a different loopback port'));
  assert.ok(html.includes('Choose another loopback port in Settings.'), 'manual steps are visible');
  assert.ok(html.includes('Manual action only') || html.includes('manual-check-confirmed'), 'manual verification is marked manual');
  assert.ok(html.includes('Runtime diagnostics available') && html.includes('overall needs_attention'));
  assert.ok(html.includes('Redacted runtime facts'));
  assert.ok(html.includes('migrations 65'));
  assert.ok(html.includes('Review &amp; confirm apply…'), 'review entry is offered for a preview plan');
  assert.equal(html.includes('id="v3-repair-apply"'), false, 'apply button is NOT present until review is opened');
  assert.ok(html.includes('nothing has been applied'));
  assert.equal(h.api.repairUi.reviewOpen, false);
});

test('V6.4 repair UI VM: blocked/refused reasons, truncated bounds and unavailable diagnostics are shown honestly', async () => {
  const h = createRepairHarness();
  const blocked = previewResponse({ plan: { status: 'blocked', blockedReasons: ['budget-exceeded', 'observation-missing'] } });
  blocked.plan.bounded.truncated = true;
  blocked.diagnostics.available = false;
  h.server.onPreview = () => ({ status: 200, body: blocked });
  const html = await previewed(h);
  assert.ok(html.includes('data-repair-status="blocked"'));
  assert.ok(html.includes('Blocked — nothing applied'));
  assert.ok(html.includes('budget-exceeded') && html.includes('an action bound was reached'));
  assert.ok(html.includes('observation-missing') && html.includes('a required observation was not available'));
  assert.ok(html.includes('data-repair-blocked-reasons="1"'));
  assert.ok(html.includes('Truncated — blocked'));
  assert.ok(html.includes('Diagnostics source unavailable'));
  assert.ok(html.includes('Blocked — resolve the reasons above'));
  assert.equal(html.includes('id="v3-repair-review"'), false, 'blocked plan never offers review/apply');
  h.api.beginRepairReview();
  assert.equal(h.api.repairUi.reviewOpen, false, 'blocked plan cannot open the review');
  assert.equal(h.server.calls.filter((c) => c.pathname === '/api/v1/repairs/apply').length, 0);

  const refused = previewResponse({ plan: { status: 'refused', refusalReasons: ['unknown-fault'], blockedReasons: [] } });
  refused.plan.issues = [{ code: 'unknown-fault', known: false, outcome: 'refused', reason: 'unknown-fault', occurrences: 1, actionIds: [] }];
  h.server.onPreview = () => ({ status: 200, body: refused });
  await h.api.previewRepairs();
  await tick();
  const refusedHtml = h.modalHtml();
  assert.ok(refusedHtml.includes('data-repair-status="refused"'));
  assert.ok(refusedHtml.includes('Refused — nothing applied'));
  assert.ok(refusedHtml.includes('data-repair-refusal-reasons="1"'));
  assert.ok(refusedHtml.includes('unknown-fault'));
  assert.ok(refusedHtml.includes('the issue code is not in the repair allow-list'));
  assert.ok(refusedHtml.includes('Refused — the planner fails closed'));
  assert.equal(refusedHtml.includes('id="v3-repair-review"'), false, 'refused plan never offers review/apply');
  assert.ok(refusedHtml.includes('unknown</span>'), 'unknown issue badge is shown');
});

// ---------------------------------------------------------------------------
// Confirmation + apply
// ---------------------------------------------------------------------------
test('V6.4 repair UI VM: apply needs review + checkbox + 64-hex fingerprint, then sends the exact body', async () => {
  const h = createRepairHarness();
  let applyCalls = 0;
  h.server.onPreview = () => ({ status: 200, body: previewResponse() });
  h.server.onApply = ({ body }) => {
    applyCalls += 1;
    return { status: 200, body: applySuccess(body.planFingerprint) };
  };
  await previewed(h);
  const applyCount = () => h.server.calls.filter((c) => c.pathname === '/api/v1/repairs/apply').length;

  // 1. no review opened → nothing sent
  await h.api.applyRepairs();
  await tick();
  assert.equal(applyCount(), 0, 'applyRepairs without review sends nothing');
  assert.equal(h.api.repairUi.busy, '');

  // 2. review opened but not acknowledged → nothing sent
  h.api.beginRepairReview();
  let html = h.modalHtml();
  assert.ok(html.includes('data-repair-review="1"'));
  assert.ok(html.includes('id="v3-repair-ack"'));
  assert.ok(html.includes('id="v3-repair-apply" disabled'), 'apply button starts disabled');
  assert.ok(html.includes('Explicit confirmation required'));
  await h.api.applyRepairs();
  await tick();
  assert.equal(applyCount(), 0, 'applyRepairs without the checkbox sends nothing');

  // 3. acknowledged → POST only now, with exactly the contract fields
  h.api.repairUi.reviewAcknowledged = true;
  await h.api.applyRepairs();
  await tick();
  assert.equal(applyCount(), 1, 'apply happens exactly once after explicit acknowledgement');
  const call = h.server.calls.find((c) => c.pathname === '/api/v1/repairs/apply');
  assert.deepEqual(call.body, { planFingerprint: FP, confirm: true, confirmedBy: 'owner' }, 'exact apply body');
  assert.equal(Object.keys(call.body).length, 3, 'nothing else is client-supplied');
  assert.equal(call.body.confirm, true, 'confirm is the boolean true');
  assert.match(call.body.planFingerprint, /^[0-9a-f]{64}$/);
  assert.equal(h.api.repairUi.reviewOpen, false, 'review closes after apply');
  assert.equal(h.api.repairUi.reviewAcknowledged, false, 'acknowledgement is one-shot');

  // 4. after the auto refresh, the fresh preview does not allow a replay of the old fingerprint
  h.api.repairUi.reviewAcknowledged = true;
  await h.api.applyRepairs();
  await tick();
  assert.equal(applyCount(), 1, 'second applyRepairs without a fresh review sends nothing');
});

test('V6.4 repair UI VM: apply success shows verification, backup attestation and audit; refreshed preview is a natural no-op', async () => {
  const h = createRepairHarness();
  let previewCalls = 0;
  h.server.onPreview = () => {
    previewCalls += 1;
    return { status: 200, body: previewCalls === 1 ? previewResponse() : noopPreview(FP2) };
  };
  h.server.onApply = ({ body }) => ({ status: 200, body: applySuccess(body.planFingerprint) });
  h.server.onAudit = () => ({
    status: 200,
    body: { records: [applySuccess(FP).audit], count: 1, total: 1, limit: 10, planFingerprint: null },
  });
  await previewed(h);
  h.api.beginRepairReview();
  h.api.repairUi.reviewAcknowledged = true;
  await h.api.applyRepairs();
  await tick();
  const html = h.modalHtml();

  assert.equal(previewCalls, 2, 'a fresh read-only preview is requested after apply');
  assert.ok(html.includes('data-repair-apply-report="1"'));
  assert.ok(html.includes('data-repair-apply-outcome="applied"'));
  assert.ok(html.includes('Applied and verified'));
  assert.ok(html.includes('Every executed action passed its recorded verification checks.'));
  assert.ok(html.includes('data-repair-result-state="applied"'));
  assert.ok(html.includes('data-repair-result-state="applied"'));
  assert.ok(html.includes('Pass</span> <code>file-absent</code>'));
  assert.ok(html.includes('Pass</span> <code>file-exists</code>'));
  assert.ok(html.includes('Pass</span> <code>log-archive-exists</code>'));
  assert.ok(html.includes('data-repair-backup-attestation="1"'));
  assert.ok(html.includes('Backup attestation <span class="badge green">verified</span>'));
  assert.ok(html.includes('backupDir</code> / <code>' + BACKUP_PATH), 'backup copy relative path');
  assert.ok(html.includes('123 bytes'));
  assert.ok(html.includes(BACKUP_SHA), 'backup sha256 is shown');
  assert.ok(html.includes('data-repair-apply-audit="1"'));
  assert.ok(html.includes('Audit record #7'));
  assert.ok(html.includes('data-repair-audit-status="applied"'));
  assert.ok(html.includes('data-repair-audit-id="7"'));
  assert.ok(html.includes('Showing 1 latest of 1 audit record(s).'));
  // Fresh preview after apply is a natural no-op, shown alongside the apply result.
  assert.ok(html.includes('data-repair-status="no-op"'));
  assert.ok(html.includes('No-op — nothing to apply'));
  assert.ok(html.includes('Nothing to apply — the observed state needs no allowed repair.'));
  assert.equal(html.includes('id="v3-repair-review"'), false, 'no-op preview cannot be applied again');
  assert.equal(html.includes('id="v3-repair-apply"'), false);
  // apply success is never downgraded by the refresh
  assert.ok(html.includes('Applied and verified'));
});

test('V6.4 repair UI VM: 409 conflict is shown honestly, never claims success and a fresh preview recovers', async () => {
  const h = createRepairHarness();
  let previewCalls = 0;
  h.server.onPreview = () => {
    previewCalls += 1;
    return { status: 200, body: previewCalls === 1 ? previewResponse() : previewResponse({ fingerprint: FP2 }) };
  };
  const stalePlan = previewResponse({ fingerprint: FP2 }).plan;
  const refusal = { id: 11, at: '2026-12-22T00:00:30.000Z', planFingerprint: FP, status: 'refused', code: 'repair/plan-stale', verified: false, reasons: ['plan-stale'], counts: { planned: 2, applied: 0, failed: 0, skipped: 2 }, actions: [], backupAttestation: null };
  h.server.onApply = () => ({
    status: 409,
    body: { ok: false, code: 'repair/plan-stale', error: 'repair was not applied', plan: stalePlan, audit: refusal },
  });
  h.server.onAudit = () => ({ status: 200, body: { records: [refusal], count: 1, total: 1, limit: 10, planFingerprint: null } });
  await previewed(h);
  h.api.beginRepairReview();
  h.api.repairUi.reviewAcknowledged = true;
  await h.api.applyRepairs();
  await tick();
  const html = h.modalHtml();
  assert.ok(html.includes('data-repair-error="1"'), 'an error alert is shown');
  assert.ok(html.includes('HTTP 409'));
  assert.ok(html.includes('repair/plan-stale'));
  assert.ok(html.includes('Conflict — the runtime refused this request.'));
  assert.equal(html.includes('Applied and verified'), false, 'a 409 must never be shown as applied');
  assert.equal(html.includes('data-repair-apply-outcome="applied"'), false);
  assert.equal(h.api.repairUi.applyReport, null, 'a refusal without an outcome sets no apply report');
  assert.equal(previewCalls, 2, 'a fresh preview is requested after the refusal');
  assert.ok(html.includes('data-repair-fingerprint="1"') && html.includes(FP2), 'the fresh plan fingerprint is shown');
  assert.ok(html.includes('data-repair-status="preview"'));
  assert.ok(html.includes('id="v3-repair-review"'), 'the fresh preview can be reviewed again');
  assert.ok(html.includes('data-repair-audit-status="refused"'));
  assert.ok(html.includes('repair/plan-stale'), 'audit shows the refusal code');
  assert.equal(h.server.calls.filter((c) => c.pathname === '/api/v1/repairs/apply').length, 1, 'no automatic retry of apply');
});

test('V6.4 repair UI VM: partial apply outcome is reported as partial (never as fully verified)', async () => {
  const h = createRepairHarness();
  h.server.onPreview = () => ({ status: 200, body: previewResponse() });
  h.server.onApply = () => ({
    status: 409,
    body: {
      ok: false, code: 'repair/verification-failed', error: 'repair application did not complete',
      outcome: 'partial', planFingerprint: FP, verified: false,
      actions: [
        { actionId: 'a1', kind: 'remove-stale-pid', target: { root: 'runDir', relativePath: 'local-runtime.json' }, state: 'applied', backup: null, verification: [{ id: 'file-absent', expect: 'file-absent', passed: true }] },
        { actionId: 'a2', kind: 'rotate-log', target: { root: 'logDir', relativePath: 'local-runtime.log' }, state: 'failed', verification: [{ id: 'log-archive-exists', expect: 'log-archive-exists', passed: false }], errorCode: 'repair/verification-failed' },
      ],
      backupAttestation: null,
      audit: { id: 12, at: '2026-12-22T00:00:40.000Z', status: 'partial', code: 'repair/verification-failed', verified: false, counts: { planned: 2, applied: 1, failed: 1, skipped: 0 } },
    },
  });
  await previewed(h);
  h.api.beginRepairReview();
  h.api.repairUi.reviewAcknowledged = true;
  await h.api.applyRepairs();
  await tick();
  const html = h.modalHtml();
  assert.ok(html.includes('data-repair-apply-outcome="partial"'));
  assert.ok(html.includes('Partially applied — review each action and verification below'));
  assert.ok(html.includes('data-repair-result-state="applied"'));
  assert.ok(html.includes('data-repair-result-state="failed"'));
  assert.ok(html.includes('Fail</span> <code>log-archive-exists</code>'));
  assert.ok(html.includes('repair/verification-failed'));
  assert.equal(html.includes('Applied and verified'), false);
  assert.equal(h.api.repairUi.applyReport.verified, false);
});

test('V6.4 repair UI VM: invalid/short fingerprints and non-preview plans can never trigger apply', async () => {
  const h = createRepairHarness();
  const bad = previewResponse({ fingerprint: 'abc123' });
  bad.plan.fingerprint = 'abc123';
  h.server.onPreview = () => ({ status: 200, body: bad });
  h.server.onApply = () => ({ status: 200, body: applySuccess('abc123') });
  const html = await previewed(h);
  assert.ok(html.includes('unavailable — not a valid 64-hex fingerprint'));
  assert.equal(html.includes('id="v3-repair-review"'), false, 'invalid fingerprint never offers review');
  assert.equal(html.includes('data-repair-fingerprint="1"'), false);
  h.api.beginRepairReview();
  assert.equal(h.api.repairUi.reviewOpen, false);
  // Even if a caller forces the state, the final guard refuses the POST.
  h.api.repairUi.reviewOpen = true; h.api.repairUi.reviewAcknowledged = true;
  await h.api.applyRepairs();
  await tick();
  assert.equal(h.server.calls.filter((c) => c.pathname === '/api/v1/repairs/apply').length, 0, 'invalid fingerprint cannot be applied');
  assert.equal(h.api.repairUi.reviewOpen, true, 'the guard returned before touching apply state');

  const mismatch = previewResponse({ fingerprint: FP });
  mismatch.plan.fingerprint = FP2;
  h.server.onPreview = () => ({ status: 200, body: mismatch });
  await h.api.previewRepairs();
  await tick();
  assert.equal(h.modalHtml().includes('id="v3-repair-review"'), false, 'mismatched preview/plan fingerprints never offer review');
  h.api.repairUi.reviewOpen = true; h.api.repairUi.reviewAcknowledged = true;
  await h.api.applyRepairs();
  await tick();
  assert.equal(h.server.calls.filter((c) => c.pathname === '/api/v1/repairs/apply').length, 0, 'mismatched fingerprints cannot be applied');
});

// ---------------------------------------------------------------------------
// Errors / privacy
// ---------------------------------------------------------------------------
test('V6.4 repair UI VM: 403, unavailable, server errors and network failures are honest and show no invented plan', async () => {
  const cases = [
    { label: 'forbidden', response: { status: 403, body: { ok: false, error: 'forbidden', code: 'authz/route-not-wired' } }, expect: ['HTTP 403', 'authz/route-not-wired', 'Forbidden — only the runtime owner can review or apply safe repairs. Nothing was changed.'] },
    { label: 'missing API', response: { status: 404, body: { error: 'not found' } }, expect: ['HTTP 404', 'Safe repairs are not available in this runtime (HTTP 404).'] },
    { label: 'method missing', response: { status: 501, body: { error: 'not implemented' } }, expect: ['HTTP 501', 'Safe repairs are not available in this runtime (HTTP 501).'] },
    { label: 'server error', response: { status: 500, body: { ok: false, error: 'repair preview unavailable', code: 'repair/preview-failed' } }, expect: ['HTTP 500', 'repair/preview-failed', 'The runtime could not complete this request (HTTP 500).'] },
    { label: 'network', response: { networkError: 'Failed to fetch' }, expect: ['Unavailable', 'Could not reach the local runtime. Nothing is claimed about changes; re-preview to verify.'] },
  ];
  for (const entry of cases) {
    const h = createRepairHarness();
    let calls = 0;
    h.server.onPreview = () => { calls += 1; return entry.response; };
    await h.open();
    await h.api.previewRepairs();
    await tick();
    const html = h.modalHtml();
    for (const needle of entry.expect) assert.ok(html.includes(needle), `${entry.label}: expected ${needle}`);
    assert.equal(html.includes('id="v3-repair-review"'), false, `${entry.label}: no review offered`);
    assert.equal(html.includes('data-repair-fingerprint="1"'), false, `${entry.label}: no fingerprint invented`);
    assert.equal(html.includes('data-repair-actions="1"'), false, `${entry.label}: no action list invented`);
    assert.equal(html.includes('Applied and verified'), false, `${entry.label}: never claims success`);
    assert.equal(h.api.repairUi.preview, null, `${entry.label}: no preview state stored`);
    assert.equal(calls, 1);
    h.api.beginRepairReview();
    h.api.repairUi.reviewOpen = true; h.api.repairUi.reviewAcknowledged = true;
    await h.api.applyRepairs();
    await tick();
    assert.equal(h.server.calls.filter((c) => c.pathname === '/api/v1/repairs/apply').length, 0, `${entry.label}: no apply from an error state`);
  }
});

test('V6.4 repair UI VM: dangerous targets, absolute paths and HTML payloads are withheld or escaped', async () => {
  const h = createRepairHarness();
  const evil = previewResponse();
  evil.secretMarker = '/Users/shall/private/.env';
  evil.plan.actions[0].title = '<img src=x onerror=alert(1)>';
  evil.plan.actions[0].reasonText = '<script>alert(1)</script>';
  evil.plan.actions[0].target = { root: 'runDir', relativePath: '../../.env' };
  evil.plan.actions[0].backup.relativePath = '/Users/shall/private/creds.bak';
  evil.plan.issues[0].code = '<b>issue</b>';
  evil.plan.issues[0].actionIds = ['<i>a1</i>'];
  evil.plan.summary = 'Summary <u>with markup</u>';
  evil.plan.actions[1].target = { root: 'evilRoot', relativePath: 'x.log' };
  evil.plan.actions[1].backup = { required: true, root: 'backupDir', relativePath: 'repairs/x/../../etc/passwd.bak', note: 'n' };
  evil.profile.port.availability = '<img src=y>';
  h.server.onPreview = () => ({ status: 200, body: evil });
  const html = await previewed(h);

  assert.equal(html.includes('<img src=x onerror=alert(1)>'), false, 'action title HTML is escaped');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'escaped title is visible');
  assert.equal(html.includes('<script>alert(1)</script>'), false, 'reason HTML is escaped');
  assert.equal(html.includes('<b>issue</b>'), false, 'issue code HTML is escaped');
  assert.equal(html.includes('<u>with markup</u>'), false, 'summary HTML is escaped');
  assert.equal(html.includes('/Users/shall/private'), false, 'absolute path marker never appears');
  assert.equal(html.includes('../.env'), false, 'traversal target is not echoed');
  assert.ok(html.includes('Target withheld'), 'unsafe target is withheld');
  assert.ok(html.includes('Backup path withheld'), 'unsafe backup path is withheld');
  assert.equal(html.includes('evilRoot'), false, 'unknown target root is not echoed');
  assert.equal(html.includes('../../etc/passwd'), false, 'backup traversal is not echoed');
  assert.equal(html.includes('secretMarker'), false, 'unknown response fields are never rendered');
  // direct helper behaviour
  assert.ok(h.api.repairTargetHtml({ root: 'runDir', relativePath: '/abs/path' }).includes('Target withheld'));
  assert.ok(h.api.repairTargetHtml({ root: 'runDir', relativePath: 'ok.txt' }).includes('<code>runDir</code> / <code>ok.txt</code>'));
  assert.ok(h.api.repairTargetHtml(null).includes('No target'));
  assert.equal(h.api.repairFingerprintValid('A'.repeat(64)), false, 'uppercase is not the 64-hex lowercase contract');
  assert.equal(h.api.repairFingerprintValid(FP), true);
  assert.equal(h.api.repairFingerprintValid('a'.repeat(63)), false);
});

test('V6.4 repair UI VM: audit read is bounded, honest when unavailable, recovers on refresh and resets on reopen', async () => {
  const h = createRepairHarness();
  let auditCalls = 0;
  h.server.onAudit = () => {
    auditCalls += 1;
    if (auditCalls === 1) return { status: 403, body: { ok: false, error: 'forbidden', code: 'authz/route-not-wired' } };
    return { status: 200, body: { records: [], count: 0, total: 0, limit: 10, planFingerprint: null } };
  };
  await h.open();
  let html = h.modalHtml();
  assert.ok(html.includes('HTTP 403'), 'audit 403 is shown honestly');
  assert.ok(html.includes('Forbidden — only the runtime owner can review or apply safe repairs.'));
  assert.ok(html.includes('No preview yet'), 'preview state is independent of the audit error');
  assert.equal(auditCalls, 1);
  assert.ok(h.server.calls.every((c) => c.method === 'GET' && c.pathname === '/api/v1/repairs/audit'), 'only the bounded audit GET happened');
  assert.ok(h.server.calls[0].search.includes('limit=10'), 'audit GET is bounded (limit=10)');

  await h.api.loadRepairAudit();
  await tick();
  html = h.modalHtml();
  assert.equal(auditCalls, 2, 'refresh reads the audit again');
  assert.equal(html.includes('HTTP 403'), false, 'a recovered audit read clears the old error');
  assert.ok(html.includes('No repair audit records yet'), 'honest empty audit state');

  // Prime preview + review, then close: reopening must restart from no preview.
  h.server.onPreview = () => ({ status: 200, body: previewResponse() });
  await h.api.previewRepairs();
  await tick();
  h.api.beginRepairReview();
  assert.ok(h.modalHtml().includes('data-repair-review="1"'));
  h.api.closeRepairPanel();
  assert.equal(h.api.repairUi.open, false);
  assert.equal(h.getElement('#v3-modal').hidden, true);
  assert.equal(h.getElement('#v3-app').inert, false);
  await h.open();
  html = h.modalHtml();
  assert.ok(html.includes('No preview yet'), 'reopen has no stale preview');
  assert.equal(html.includes('data-repair-review="1"'), false, 'reopen does not restore a stale review');
  assert.equal(h.api.repairUi.reviewOpen, false);
  assert.equal(h.api.repairUi.preview, null);
  const applyCalls = h.server.calls.filter((c) => c.pathname === '/api/v1/repairs/apply').length;
  assert.equal(applyCalls, 0);
});

test('V6.4 repair UI VM: apply error with no outcome (e.g. fingerprint 400) shows HTTP/code and no success', async () => {
  const h = createRepairHarness();
  h.server.onPreview = () => ({ status: 200, body: previewResponse() });
  h.server.onApply = () => ({ status: 400, body: { ok: false, error: 'explicit confirmation (confirm: true) is required', code: 'repair/confirmation-required' } });
  await previewed(h);
  h.api.beginRepairReview();
  h.api.repairUi.reviewAcknowledged = true;
  await h.api.applyRepairs();
  await tick();
  const html = h.modalHtml();
  assert.ok(html.includes('HTTP 400'));
  assert.ok(html.includes('repair/confirmation-required'));
  assert.ok(html.includes('The runtime rejected this request as invalid. Nothing was changed.'));
  assert.equal(html.includes('Applied and verified'), false);
  assert.equal(h.api.repairUi.applyReport, null);
  // No special-casing hides the failure copy; the guard still refuses a second unacknowledged replay.
  await h.api.applyRepairs();
  await tick();
  assert.equal(h.server.calls.filter((c) => c.pathname === '/api/v1/repairs/apply').length, 1);
});

test('V6.4 repair UI VM: a late repair response never paints over a modal closed via the shared overlay', async () => {
  const h = createRepairHarness();
  let releasePreview = null;
  h.server.onPreview = () => new Promise((resolve) => { releasePreview = resolve; });
  await h.open();
  const inFlight = h.api.previewRepairs();
  await tick();
  assert.equal(h.api.repairUi.busy, 'preview', 'preview request is in flight');
  // Simulate the shared overlay click / another surface replacing the modal.
  h.api.closeModal();
  assert.equal(h.getElement('#v3-modal').hidden, true);
  assert.equal(h.getElement('#v3-modal-box').innerHTML, '');
  releasePreview({ status: 200, body: previewResponse() });
  await inFlight;
  await tick();
  assert.equal(h.getElement('#v3-modal').hidden, true, 'the late response does not reopen the modal');
  assert.equal(h.getElement('#v3-modal-box').innerHTML, '', 'the late response does not paint into a closed/other modal');
  assert.equal(h.getElement('#v3-app').inert, false);
  await h.open();
  assert.ok(h.modalHtml().includes('No preview yet'), 'reopening starts from a clean, unanimated preview state');
  assert.equal(h.api.repairUi.preview, null);
});
