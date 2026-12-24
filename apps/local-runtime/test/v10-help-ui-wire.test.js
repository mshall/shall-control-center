// V10 H01/H04/H05/H08 — in-app Help Center UI + contextual `?` wiring.
//
// Two layers:
//   1. Always-on VM/static tests (no network, no browser): source contract,
//      registry/anchor parity with the real help source, escaping/highlighting,
//      503/403 error mapping, snapshot round-trip, honesty metadata.
//   2. OPT-IN live Chromium E2E (SHALL_V10_HELP_UI_LIVE=1): real temp runtime,
//      temp SQLite, loopback test IdP owner sign-in, seeded synthetic project,
//      goal and queued prompt; opens Help via button/F1, searches in English
//      and Arabic, opens articles/deep links/back, Escape restores draft,
//      selection and scroll, runs contextual `?` help, verifies RTL and mobile
//      no-overflow, and drives the 503/403/401 fail-closed states through
//      intercepted help responses.
//
//   SHALL_V10_HELP_UI_LIVE=1 \
//   SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
//   SHALL_V10_HELP_UI_EVIDENCE=reports/evidence/v10-help-ui-wire-2026-12-23.json \
//   SHALL_V10_HELP_UI_SCREENSHOT_DIR=reports/screenshots \
//   node --test --test-reporter=spec apps/local-runtime/test/v10-help-ui-wire.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { buildHelpIndex, getHelpArticle } from '../../../packages/shall-product/src/helpCenter.js';
import { answerContextualHelp, listContextualHelpEntries } from '../../../packages/shall-product/src/contextualHelp.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CLIENT_PATH = join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js');
const HELP_SOURCE_PATH = join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const STYLE_PATH = join(REPO_ROOT, 'apps/local-runtime/src/v3-style.css');
const CLIENT = readFileSync(CLIENT_PATH, 'utf8');
const STYLE = readFileSync(STYLE_PATH, 'utf8');
const HELP_SOURCE = JSON.parse(readFileSync(HELP_SOURCE_PATH, 'utf8'));
const HELP_INDEX = buildHelpIndex(HELP_SOURCE);

const BLOCK_START = '// V10 H01/H04/H05 — in-app Help Center';
const BLOCK_END = 'async function bootAuthorizedWorkspace() {';
const blockStart = CLIENT.indexOf(BLOCK_START);
const blockEnd = CLIENT.indexOf(BLOCK_END, blockStart);
assert.ok(blockStart > 0 && blockEnd > blockStart, 'Help UI block boundaries exist in v3-client.js');
const HELP_BLOCK = CLIENT.slice(blockStart, blockEnd);
const HOOK_START = HELP_BLOCK.indexOf('const HELP_HOOK_SPECS = [');
const HOOK_END = HELP_BLOCK.indexOf('\n];\n', HOOK_START);
assert.ok(HOOK_START > 0 && HOOK_END > HOOK_START, 'HELP_HOOK_SPECS array exists');
const HOOK_SPECS_TEXT = HELP_BLOCK.slice(HOOK_START, HOOK_END);

function parseHelpContextual() {
  const start = CLIENT.indexOf('const HELP_CONTEXTUAL = ');
  assert.ok(start > 0, 'HELP_CONTEXTUAL constant exists');
  const brace = CLIENT.indexOf('{', start);
  const end = CLIENT.indexOf('\n};', brace);
  assert.ok(end > brace, 'HELP_CONTEXTUAL literal terminates');
  return JSON.parse(CLIENT.slice(brace, end + 2));
}
const HELP_CONTEXTUAL = parseHelpContextual();
const EXTRA_IDS = ['approvals.action-required', 'schedules.executor'];
const EXTRA_ANCHORS = {
  'approvals.action-required': { slug: 'backlog-progress-actions', anchor: 'actions' },
  'schedules.executor': { slug: 'automations-and-schedules', anchor: 'recovery' },
};

function hookHelpIds() {
  const ids = new Set();
  for (const m of HOOK_SPECS_TEXT.matchAll(/helpIds?:\s*\[([^\]]*)\]/g)) {
    for (const q of m[1].matchAll(/'([^']+)'/g)) ids.add(q[1]);
  }
  for (const m of HOOK_SPECS_TEXT.matchAll(/helpId:\s*'([^']+)'/g)) ids.add(m[1]);
  return ids;
}

function assertAnchorExists(slug, anchor, label) {
  const article = getHelpArticle(HELP_INDEX, slug, 'en');
  assert.ok(article, `${label}: article ${slug} exists in docs/help/shall-help.v1.json`);
  const sections = (article.body || []).map((b) => b && b.id);
  const anchors = article.anchors || [];
  assert.ok(sections.includes(anchor) || anchors.includes(anchor), `${label}: anchor ${slug}#${anchor} is a real source section`);
}

// ---------------------------------------------------------------------------
// Pure tests (always run)
// ---------------------------------------------------------------------------

test('V10 help UI static contract — read-only GET /api/v1/help only, dialog/ARIA/shortcuts, honesty wiring', () => {
  for (const needle of [
    'role="dialog"', 'aria-modal="true"', 'aria-labelledby="v3-help-title"', 'aria-describedby="v3-help-honesty"',
    'data-help-id', 'data-help-trigger', 'data-help-open', "'aria-keyshortcuts'", 'F1', 'aria-live="polite"',
    "e.key === 'F1'", "e.key === 'Escape'", 'helpTrapTab', 'preventScroll', 'scrollIntoView',
  ]) assert.ok(HELP_BLOCK.includes(needle), `Help UI block contains ${needle}`);

  // Snapshot contract keys — conversation, draft, selection, scroll.
  const snapStart = HELP_BLOCK.indexOf('function helpCaptureSnapshot()');
  const snapEnd = HELP_BLOCK.indexOf('function helpRestoreSnapshot(', snapStart);
  const snapText = HELP_BLOCK.slice(snapStart, snapEnd);
  for (const key of ['conversation', 'draft', 'selection', 'scroll']) assert.ok(snapText.includes(`${key}:`), `snapshot carries ${key}`);

  // Only the read-only help routes are called; nothing in the block posts,
  // patches, deletes or uses fetch directly.
  const apiPaths = [...HELP_BLOCK.matchAll(/['"`](\/api\/[^'"`?#]+)/g)].map((m) => m[1]);
  assert.ok(apiPaths.length >= 4, 'help block calls the help API routes');
  for (const p of apiPaths) assert.ok(p.startsWith('/api/v1/help/'), `Help UI only calls /api/v1/help routes: ${p}`);
  for (const expected of ['/api/v1/help/status', '/api/v1/help/bundle', '/api/v1/help/search', '/api/v1/help/article']) {
    assert.ok(apiPaths.includes(expected), `Help UI calls ${expected}`);
  }
  assert.equal(/\b(post|patch|put|del)\s*\(/.test(HELP_BLOCK), false, 'Help UI block performs no mutating request helper');
  assert.equal(/\bfetch\s*\(/.test(HELP_BLOCK), false, 'Help UI block uses the shared api() wrapper, not raw fetch');
  assert.equal(HELP_BLOCK.includes("method: 'POST'") || HELP_BLOCK.includes('method: "POST"'), false, 'no POST method literal in help UI');
  assert.ok(HELP_BLOCK.includes("credentials: 'same-origin'"), 'help requests are explicit same-origin');

  // Honesty is driven by the live status response, never hard-coded green.
  for (const needle of ['pendingReview', 'coverageStatus', 'offlinePackaged === true', 'reviewed === true']) {
    assert.ok(HELP_BLOCK.includes(needle), `honesty wiring present: ${needle}`);
  }
  for (const needle of ['Unreviewed baseline', 'Coverage red', 'Not offline-packaged']) {
    assert.ok(CLIENT.includes(needle), `honesty copy exists: ${needle}`);
  }
  assert.equal(/fully reviewed/i.test(HELP_BLOCK), false, 'Help UI never claims fully reviewed');
  assert.equal(/reviewed:\s*true/.test(HELP_BLOCK), false, 'no hard-coded reviewed=true');

  // Error remedies exist for 503 / 401 / 403 / network.
  for (const key of ['remedySource', 'remedyAuth', 'remedyForbidden', 'remedyNetwork']) assert.ok(HELP_BLOCK.includes(`helpT('${key}')`), `remedy text used: ${key}`);
  assert.ok(HELP_BLOCK.includes('data-help-error-status'), 'structured error state exposes the HTTP status');
  assert.ok(HELP_BLOCK.includes('data-help-error-code'), 'structured error state exposes the code');

  // Style: dialog is full-screen below 780px and has a reduced-motion rule.
  assert.ok(STYLE.includes('.help-overlay'), 'style has help overlay');
  assert.ok(STYLE.includes('@media (max-width: 780px)') && STYLE.includes('.help-dialog-body { grid-template-columns: minmax(0, 1fr); }'), 'mobile help layout rule exists');
  assert.ok(STYLE.includes('@media (prefers-reduced-motion: reduce)'), 'reduced motion covered');
  assert.ok(STYLE.includes('.help-q'), 'contextual ? trigger is styled');
});

test('V10 help UI registry — all 101 pure contextual helpIds are embedded in v3-client HELP_CONTEXTUAL incl. the 39 PWR-10 ids (SW-627 sync)', () => {
  const entries = listContextualHelpEntries();
  assert.equal(entries.length, 101, 'pure contextual registry has 101 helpIds');
  const pwrIds = new Set(entries.filter((e) => e.helpId.startsWith('power-recovery') || e.helpId === 'surface.power-recovery').map((e) => e.helpId));
  assert.equal(pwrIds.size, 39, '39 PWR-10 helpIds');
  assert.equal(Object.keys(HELP_CONTEXTUAL).length, 101, 'v3-client HELP_CONTEXTUAL is synced to all 101 pure v1.4.6 helpIds');
  assert.deepEqual(Object.keys(HELP_CONTEXTUAL).sort(), entries.map((e) => e.helpId).sort(), 'HELP_CONTEXTUAL embeds exactly the 101 pure-registry helpIds');
  for (const e of entries) {
    const local = HELP_CONTEXTUAL[e.helpId];
    assert.ok(local, `client entry for ${e.helpId}`);
    const en = answerContextualHelp({ helpId: e.helpId, locale: 'en' });
    const ar = answerContextualHelp({ helpId: e.helpId, locale: 'ar' });
    assert.equal(local.slug, en.articleRef.slug, `${e.helpId} slug matches pure answer`);
    assert.equal(local.anchor, en.articleRef.anchor, `${e.helpId} anchor matches pure answer`);
    assert.equal(local.tier, en.tier, `${e.helpId} tier matches pure answer`);
    assert.equal(local.en.title, en.title, `${e.helpId} EN title matches pure registry`);
    assert.equal(local.en.answer, en.plainAnswer, `${e.helpId} EN answer matches pure registry`);
    assert.equal(local.ar.title, ar.title, `${e.helpId} AR title matches pure registry`);
    assert.equal(local.ar.answer, ar.plainAnswer, `${e.helpId} AR answer matches pure registry`);
    assertAnchorExists(local.slug, local.anchor, e.helpId);
  }
  // SW-627: the 39 PWR-10 helpIds are embedded from the pure registry and
  // their titles/answers equal answerContextualHelp in both locales.
  for (const id of pwrIds) {
    assert.equal(Object.prototype.hasOwnProperty.call(HELP_CONTEXTUAL, id), true, `${id} is embedded in HELP_CONTEXTUAL`);
    const en = answerContextualHelp({ helpId: id, locale: 'en' });
    const ar = answerContextualHelp({ helpId: id, locale: 'ar' });
    assert.equal(en.ok, true, `${id} en pure answer`);
    assert.equal(ar.ok, true, `${id} ar pure answer`);
    assert.equal(en.articleRef.slug, 'power-recovery', `${id} links the power-recovery article`);
    assertAnchorExists(en.articleRef.slug, en.articleRef.anchor, id);
  }
  // SW-614: rich.response* carries the v1.4.3 live-wiring wording in both
  // locales (no stale pending/inert/not-loaded text) and the account-security
  // helpIds are embedded against the v1.4.3 account-security article.
  for (const id of ['rich.response', 'rich.response.tables', 'rich.response.copy', 'rich.response.columns', 'rich.response.bidi']) {
    const local = HELP_CONTEXTUAL[id];
    assert.equal(local.slug, 'rich-responses', `${id} keeps the rich-responses article`);
    assert.equal(/pending|inert|not loaded by the app yet/i.test(local.en.answer + ' ' + local.ar.answer), false, `${id} has no stale pending/inert copy`);
    assert.match(local.en.answer, /Host wiring is live/, `${id} states the host wiring is live`);
  }
  for (const id of ['settings.account-security', 'settings.account-security.grant-consent',
    'settings.account-security.withdraw-consent', 'settings.account-security.revoke',
    'settings.account-security.delete', 'settings.account-security.recent-auth',
    'settings.account-security.terminal']) {
    assert.equal(HELP_CONTEXTUAL[id]?.slug, 'account-security', `${id} is embedded against the account-security article`);
    assertAnchorExists(HELP_CONTEXTUAL[id].slug, HELP_CONTEXTUAL[id].anchor, id);
  }
  // SW-596: Steer shipped (v1.4.2 rewrote chat.steer / chat.steer.disabled and
  // the queue-row Steer control now carries a contextual `?`). The client
  // embeds those answers in the synced pure registry; the stale copy is gone.
  assert.equal(/\bsteer\b/i.test(HELP_BLOCK), true, 'shipped Steer contextual answers are embedded');
  assert.equal(/Steer unavailable in this build/i.test(HELP_BLOCK), false, 'the stale Steer-unavailable copy is gone');
  for (const id of EXTRA_IDS) {
    assert.ok(HELP_BLOCK.includes(`'${id}':`) || HELP_BLOCK.includes(`"${id}":`), `extra client entry ${id} exists`);
    assertAnchorExists(EXTRA_ANCHORS[id].slug, EXTRA_ANCHORS[id].anchor, id);
  }
  const hooks = hookHelpIds();
  assert.ok(hooks.size >= 15, `hook specs cover at least 15 distinct helpIds (got ${hooks.size})`);
  for (const id of hooks) {
    assert.ok(Object.prototype.hasOwnProperty.call(HELP_CONTEXTUAL, id) || EXTRA_IDS.includes(id), `hook helpId ${id} has an entry`);
  }
  for (const required of [
    'settings.permissions.mode', 'settings.permissions.full-admin', 'chat.model', 'settings.plugins.grant',
    'settings.plugins.revoke', 'workspace.isolation', 'workspace.delete', 'queue.send-now', 'queue.edit',
    'queue.delete', 'approvals.action-required', 'chat.emergency-stop', 'backup.restore', 'remote.revoke-device',
    'schedules.executor',
  ]) assert.ok(hooks.has(required), `required high-risk hook covered: ${required}`);
  // Anchors from the two extra entries exist and keep the safety wording honest.
  const backup = HELP_CONTEXTUAL['backup.restore'];
  assertAnchorExists(backup.slug, backup.anchor, 'backup.restore');
  assert.ok(HELP_BLOCK.includes('SHALL_SCHEDULE_EXECUTOR=1'), 'schedule executor answer states opt-in default OFF');
  assert.ok(HELP_CONTEXTUAL['confirm.remote-access'].en.answer.includes('Full Admin is never grantable remotely'), 'remote answer keeps Full Admin boundary');
});

function makeElement(noop) {
  return {
    innerHTML: '', textContent: '', value: '', dataset: {}, hidden: false,
    style: { setProperty: noop, getPropertyValue: () => '' },
    classList: { add: noop, remove: noop, toggle: () => false, contains: () => false },
    setAttribute: noop, getAttribute: () => null, removeAttribute: noop,
    addEventListener: noop, removeEventListener: noop, appendChild: () => {},
    querySelector: () => null, querySelectorAll: () => [], closest: () => null,
    focus: noop, click: noop, scrollIntoView: noop,
  };
}

function createClientVm() {
  const noop = () => {};
  const document = {
    documentElement: Object.assign(makeElement(noop), { lang: 'en', dir: 'ltr', clientWidth: 1200, clientHeight: 800 }),
    body: makeElement(noop), head: makeElement(noop), activeElement: null,
    getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
    addEventListener: noop, removeEventListener: noop, createElement: () => makeElement(noop),
  };
  const location = { search: '', pathname: '/', hash: '', href: 'http://127.0.0.1/' };
  const history = { replaceState: noop, pushState: noop };
  const navigator = { languages: ['en'] };
  const window = {
    addEventListener: noop, removeEventListener: noop,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    location, history, navigator, innerWidth: 1200, innerHeight: 800,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: noop,
    requestAnimationFrame: () => 0,
  };
  const context = vm.createContext({
    console, URL, URLSearchParams, document,
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    location, history, navigator, window,
    fetch: async () => { throw new Error('no network in the static help UI VM test'); },
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: noop,
    requestAnimationFrame: () => 0, matchMedia: window.matchMedia,
    confirm: () => true, prompt: () => null, alert: noop,
    innerWidth: 1200, innerHeight: 800, renderShallLogo: () => '',
  });
  const start = CLIENT.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = CLIENT.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  vm.runInContext(CLIENT.slice(start, stop), context, { filename: 'v3-client.js' });
  return context;
}

test('V10 help UI VM — highlights/escaping, 503/403 error mapping, contextual lookup, snapshot round-trip', () => {
  const context = createClientVm();
  // Highlight spans become <mark> but all text is escaped.
  const snippet = context.helpSnippetHtml({ text: 'restore <backup>', highlights: [{ start: 0, end: 7 }] });
  assert.equal(snippet, '<mark>restore</mark> &lt;backup&gt;');
  const unsafe = context.helpSnippetHtml({ text: '<script>alert(1)</script>', highlights: [] });
  assert.equal(unsafe.includes('<script>'), false, 'snippet text is escaped');
  const overlap = context.helpSnippetHtml({ text: 'abcdef', highlights: [{ start: 2, end: 999 }, { start: 0, end: 2 }] });
  assert.ok(overlap.includes('<mark>ab</mark>') && overlap.includes('<mark>cdef</mark>'), 'out-of-range / unordered highlights are clipped and ordered');
  assert.equal(context.helpSnippetHtml({ text: 'no marks' }), 'no marks');

  // 503 structured unavailable -> status, code, reason and a concrete remedy.
  const rec = context.helpErrorRecord({ status: 503, data: { code: 'help/source-unavailable', error: 'help source unavailable', reason: 'source-missing', available: false, details: { cause: 'ENOENT' } } });
  assert.equal(rec.status, 503); assert.equal(rec.code, 'help/source-unavailable'); assert.equal(rec.reason, 'source-missing'); assert.equal(rec.unavailable, true);
  assert.match(context.helpRemedy(rec), /help source file/i);
  assert.match(context.helpRemedy({ status: 403, code: 'authz/forbidden' }), /instance owner/i);
  assert.match(context.helpRemedy({ status: 401, code: 'auth/not-signed-in' }), /sign in again/i);
  assert.match(context.helpRemedy({ status: 0 }), /runtime is running/i);
  assert.equal(context.helpErrorTitle(rec), 'Help is unavailable');
  assert.equal(context.helpErrorTitle({ status: 403 }), 'Help is restricted to the instance owner');
  assert.equal(context.helpErrorTitle({ status: 401 }), 'Sign in again to read help');
  const html = context.helpErrorHtml({ ...rec, message: 'bad <img onerror=x>' });
  assert.ok(html.includes('data-help-error-status="503"'));
  assert.ok(html.includes('data-help-error-code="help/source-unavailable"'));
  assert.ok(html.includes('data-help-error-reason="source-missing"'));
  assert.ok(html.includes('&lt;img'), 'error message is escaped');
  assert.ok(html.includes('data-help-retry'), 'error state offers a Retry control');
  assert.ok(html.includes('help/source-unavailable'), 'code is visible to the owner');
  assert.equal(html.includes('<img'), false);

  // Contextual lookup: 45 registry + 2 client extras; unknown is an honest miss.
  const entry = context.helpContextualEntry('queue.send-now');
  assert.equal(entry.slug, 'queue-actions'); assert.equal(entry.anchor, 'send-now');
  assert.match(entry.en.answer, /Send now/i);
  assert.equal(entry.ar.slug === undefined, true);
  assert.equal(entry.ar.anchor === undefined, true);
  assert.ok(entry.ar.title && entry.ar.answer);
  assert.equal(context.helpContextualEntry('schedules.executor').slug, 'automations-and-schedules');
  assert.equal(context.helpContextualEntry('nope.not.mapped'), null);
  assert.equal(context.helpContextualEntry('__proto__'), null);

  // Snapshot round-trip through a minimal fake composer/view.
  const input = { value: 'keep this draft intact', selectionStart: 3, selectionEnd: 9, selectionDirection: 'forward', lastRange: null, setSelectionRange(a, b, d) { this.lastRange = [a, b, d]; this.selectionStart = a; this.selectionEnd = b; } };
  const view = { scrollTop: 42 };
  context.document.getElementById = (id) => (id === 'v3-input' ? input : id === 'v3-view' ? view : null);
  const snap = context.helpCaptureSnapshot();
  assert.deepEqual(Object.keys(snap).sort(), ['conversation', 'draft', 'scroll', 'selection']);
  assert.equal(snap.draft, 'keep this draft intact');
  assert.deepEqual({ ...snap.selection }, { start: 3, end: 9, direction: 'forward' });
  assert.equal(snap.scroll.view, 42);
  input.value = 'changed'; input.selectionStart = 0; input.selectionEnd = 0; view.scrollTop = 0;
  context.helpRestoreSnapshot(snap);
  assert.equal(input.value, 'keep this draft intact');
  assert.deepEqual(input.lastRange, [3, 9, 'forward']);
  assert.equal(view.scrollTop, 42);
});

test('V10 help UI VM — honesty metadata renders from live status (18 pending, coverage red, not offline-packaged)', () => {
  const context = createClientVm();
  const honesty = { innerHTML: '', hidden: true, attrs: {}, setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k]; }, removeAttribute(k) { delete this.attrs[k]; } };
  context.document.getElementById = (id) => (id === 'v3-help-honesty' ? honesty : null);
  context.document.documentElement.lang = 'en';
  vm.runInContext(`HELP_UI_STATE.locale = 'en'; HELP_UI_STATE.status = { reviewed: false, coverageStatus: 'red', pendingReview: 18, pendingReviewArticles: 23, offlinePackaged: false, sourceVersion: '1.2.0' };`, context);
  context.renderHelpHonesty();
  assert.equal(honesty.hidden, false);
  assert.equal(honesty.attrs['data-help-reviewed'], 'false');
  assert.equal(honesty.attrs['data-help-pending-review'], '18');
  assert.equal(honesty.attrs['data-help-coverage'], 'red');
  assert.equal(honesty.attrs['data-help-offline-packaged'], 'false');
  for (const needle of ['Unreviewed baseline', '18 critical articles pending review', 'Coverage red', 'Not offline-packaged']) {
    assert.ok(honesty.innerHTML.includes(needle), `honesty renders: ${needle}`);
  }
  assert.equal(/fully reviewed/i.test(honesty.innerHTML), false);

  // Green status can only come from the runtime response; a 503 leaves the banner hidden.
  vm.runInContext(`HELP_UI_STATE.locale = 'ar'; HELP_UI_STATE.status = { reviewed: true, coverageStatus: 'green', pendingReview: 0, offlinePackaged: true, sourceVersion: '1.2.0' };`, context);
  context.renderHelpHonesty();
  assert.equal(honesty.attrs['data-help-reviewed'], 'true');
  assert.equal(honesty.attrs['data-help-coverage'], 'green');
  assert.equal(honesty.attrs['data-help-offline-packaged'], 'true');
  assert.ok(honesty.innerHTML.includes('مركز') || honesty.innerHTML.includes('مُراجع'), 'Arabic honesty text is localized');
  vm.runInContext('HELP_UI_STATE.status = null;', context);
  context.renderHelpHonesty();
  assert.equal(honesty.hidden, true);
});

test('V10 help UI VM — Arabic locale direction and contextual titles localize without touching ids', () => {
  const context = createClientVm();
  vm.runInContext(`HELP_UI_STATE.locale = 'ar';`, context);
  context.document.documentElement.lang = 'ar';
  assert.equal(context.helpT('title'), 'مركز المساعدة');
  assert.equal(context.helpT('unavailableTitle'), 'المساعدة غير متاحة');
  const label = context.helpTriggerLabel('queue.send-now');
  assert.ok(label.startsWith('مساعدة:'));
  const queueEntry = context.helpContextualEntry('queue.send-now');
  assert.ok(label.includes(queueEntry.ar.title), 'label carries the localized contextual title');
  vm.runInContext(`HELP_UI_STATE.locale = 'en';`, context);
  context.document.documentElement.lang = 'en';
  assert.equal(context.helpT('title'), 'Help Center');
  const entry = context.helpContextualEntry('chat.emergency-stop');
  assert.ok(entry.ar.title && entry.ar.title !== entry.en.title, 'Arabic contextual answer differs (localized)');
  assert.equal(entry.slug, 'emergency-stop');
  assert.equal(entry.anchor, 'controls');
});

// ---------------------------------------------------------------------------
// Opt-in live Chromium E2E
// ---------------------------------------------------------------------------

const RUN_LIVE = process.env.SHALL_V10_HELP_UI_LIVE === '1';
const ENV_PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const ENV_EVIDENCE_PATH = process.env.SHALL_V10_HELP_UI_EVIDENCE || '';
const ENV_SCREENSHOT_DIR = process.env.SHALL_V10_HELP_UI_SCREENSHOT_DIR || '';
const DEFAULT_EVIDENCE_PATH = join(REPO_ROOT, 'reports/evidence/v10-help-ui-wire-2026-12-23.json');
const EVIDENCE_PATH = ENV_EVIDENCE_PATH ? resolve(process.cwd(), ENV_EVIDENCE_PATH) : DEFAULT_EVIDENCE_PATH;
const SCREENSHOT_DIR = ENV_SCREENSHOT_DIR ? resolve(process.cwd(), ENV_SCREENSHOT_DIR) : '';
const SCREENSHOT_PREFIX = 'v10-help-ui-wire-';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [ENV_PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP_LIVE = !RUN_LIVE
  ? 'opt-in V10 help UI live E2E: set SHALL_V10_HELP_UI_LIVE=1 (and SHALL_PLAYWRIGHT_CORE_PATH if needed)'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

const OWNER = Object.freeze({ sub: 'google-sub-w330-help-ui-owner', email: 'w330-help-ui-owner@example.invalid', email_verified: true, name: 'W330 Help UI Owner' });
const OTHER_USER = Object.freeze({ sub: 'google-sub-w330-help-ui-other', email: 'w330-help-ui-other@example.invalid', email_verified: true, name: 'W330 Help UI Other Account' });
const CLIENT_ID = '1234567890-w330helpui.apps.googleusercontent.com';
const CLIENT_SECRET = 'w330-help-ui-test-only-client-secret';
const ISSUER = 'https://accounts.google.com';
const PROJECT_ID = 'prj_w330_synthetic_help_ui';
const PROJECT_NAME = 'W330 Synthetic Help UI Project';

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((resolveListen, rejectListen) => { probe.once('error', rejectListen); probe.listen(0, '127.0.0.1', resolveListen); });
  const { port } = probe.address();
  await new Promise((resolveClose) => probe.close(resolveClose));
  return port;
}

async function waitUntil(predicate, { timeout = 30000, interval = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  for (;;) {
    try { const value = await predicate(); if (value) return value; } catch (error) { lastError = error; }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
    await sleep(interval);
  }
}

test('V10 help UI live — real Chromium, temp runtime, loopback IdP, seeded fixture: open/F1/search/deep-link/back/contextual/RTL/mobile/fail-closed', { skip: SKIP_LIVE }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();

  let tempBase = ''; let runtime = null; let server = null; let idp = null; let browser = null; let context = null; let page = null;
  let port = null; let base = ''; let ownerSessionCookie = '';
  const screenshots = [];
  const checks = [];
  const helpRequests = [];
  const mutatingRequests = [];
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v10-help-ui-wire-2026-12-23',
    kind: 'v10-help-ui-wire',
    workstream: 'V10 H01/H04/H05/H08 in-app Help Center UI + contextual ? wiring',
    task: 'SW-330 / H01 / H04 / H05 / H08',
    worker: 'w330-help-ui-wire',
    branch: 'swarm/v10-h01-h04-help-ui-wire',
    baseCommit: 'a24925f',
    worktree: '.worktrees/worker-330-help-ui-wire',
    timeline: { treeId: 'tree-5b69afa374319480', tasks: ['SW-330', 'H01', 'H04', 'H05', 'H08'] },
    startedAt, finishedAt: null, ok: false,
    optInEnv: 'SHALL_V10_HELP_UI_LIVE=1',
    command: 'SHALL_V10_HELP_UI_LIVE=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core SHALL_V10_HELP_UI_EVIDENCE=reports/evidence/v10-help-ui-wire-2026-12-23.json SHALL_V10_HELP_UI_SCREENSHOT_DIR=reports/screenshots node --test --test-reporter=spec apps/local-runtime/test/v10-help-ui-wire.test.js',
    browser: { engine: 'chromium', headless: true, version: null, primaryViewport: { width: 1440, height: 900 }, colorScheme: 'light', also: ['first snapshot/search/article flow at 1440x560 so #v3-view is scrollable', 'restored to 1440x900 for contextual/RTL/503/403/settings screenshots', '390x844 mobile', 'dark theme'] },
    runtime: {
      port: null, db: 'temp SQLite file (real migrations)', dbIsTemp: true, dataDirIsTemp: true, schedulerStarted: false,
      auth: 'gated loopback test IdP only; real Google never contacted',
      helpSource: 'docs/help/shall-help.v1.json served by the owner-only GET /api/v1/help runtime routes',
    },
    owner: { name: OWNER.name, email: OWNER.email, subject: OWNER.sub },
    fixture: { syntheticOnly: true, projectId: PROJECT_ID, projectName: PROJECT_NAME, goalId: null, queuedPromptId: null, seededVia: 'same-origin fetch with the signed-in owner cookie' },
    checks: {}, checkCount: 0, checksPassed: 0, checkLog: [],
    helpRequests: [], mutatingRequests: [],
    hooks: null, honesty: null, snapshot: null, search: null, article: null, contextual: null,
    failClosed: {}, rtl: {}, mobile: {}, deepLink: {}, settingsHooks: null,
    diagnostics: { consoleErrors: [], pageErrors: [], httpErrors: [] },
    screenshots: [], limits: [],
  };

  const check = (name, condition, detail) => {
    evidence.checkLog.push({ name, ok: Boolean(condition), detail: detail == null ? null : String(detail).slice(0, 500) });
    assert.ok(condition, `${name}${detail != null ? ': ' + detail : ''}`);
    evidence.checks[name] = true;
    evidence.checkCount += 1;
    evidence.checksPassed += 1;
  };
  let shotCounter = 0;
  const shot = async (slug) => {
    if (!SCREENSHOT_DIR) return null;
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    shotCounter += 1;
    const filename = `${SCREENSHOT_PREFIX}${String(shotCounter).padStart(2, '0')}-${slug}.png`;
    await page.screenshot({ path: join(SCREENSHOT_DIR, filename) });
    screenshots.push({ slug, filename });
    return filename;
  };

  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w330-help-ui-'));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;
    process.env.SHALL_OWNER_EMAIL = OWNER.email;
    process.env.SHALL_OWNER_NAME = OWNER.name;

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');

    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: CLIENT_ID, clientSecret: CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER], issuer: ISSUER,
      });
    } finally { delete process.env.SHALL_TEST_ONLY_IDP; }
    process.env.SHALL_GOOGLE_CLIENT_ID = CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV;
    delete process.env.SHALL_RELEASE;
    delete process.env.SHALL_CHANNEL;
    delete process.env.SHALL_API_TOKEN;

    runtime = createApp({
      dbPath: join(tempBase, 'help-ui.sqlite'), dataDir, autoStartScheduler: false,
      authTestIdp: idp, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    });
    const migration = new AccountMigrationService(runtime.db, {
      verifyIdentity: async () => ({
        verified: true, issuer: ISSUER, subject: OWNER.sub,
        verifiedAt: new Date().toISOString(), method: 'w330-help-ui-fixture',
      }),
    });
    const ownerProof = migration.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
    const claim = migration.prepareLink({
      ownerUserId: runtime.bootstrap.owner.id, issuer: ISSUER, subject: OWNER.sub,
      idempotencyKey: 'w330-help-ui-owner',
    });
    await migration.completeLink({ claimId: claim.id, proofToken: ownerProof.token, confirmation: { type: 'w330-help-ui-fixture' } });
    runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(PROJECT_ID, runtime.bootstrap.workspaceId, PROJECT_NAME, 'existing', 'active');

    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    browser = await chromium.launch({ headless: true });
    evidence.browser.version = await browser.version();
    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    page = await context.newPage();

    page.on('pageerror', (err) => evidence.diagnostics.pageErrors.push(String((err && err.message) || err).slice(0, 800)));
    page.on('console', (msg) => { if (msg.type() === 'error') evidence.diagnostics.consoleErrors.push(msg.text().slice(0, 500)); });
    page.on('response', (res) => {
      if (res.status() < 400) return;
      let pathname = res.url();
      try { pathname = new URL(res.url()).pathname; } catch { /* keep raw */ }
      evidence.diagnostics.httpErrors.push(`${res.status()} ${res.request().method()} ${pathname}`);
    });
    page.on('request', (req) => {
      let u; try { u = new URL(req.url()); } catch { return; }
      if (u.pathname.startsWith('/api/v1/help')) {
        helpRequests.push({ method: req.method(), path: u.pathname, query: u.search.slice(0, 240), at: Date.now() });
        evidence.helpRequests.push(`${req.method()} ${u.pathname}${u.search.slice(0, 160)}`);
      }
      if (req.method() !== 'GET' && req.method() !== 'HEAD' && req.method() !== 'OPTIONS') {
        mutatingRequests.push(`${req.method()} ${u.pathname}`);
        evidence.mutatingRequests.push(`${req.method()} ${u.pathname}`);
      }
    });

    // --- 1. Real landing -> loopback IdP -> callback -> /v3 sign-in.
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-view [data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('#v3-view [data-auth-action="signin"]').first().click();
    await waitUntil(async () => (await page.locator('#v3-account-button').innerText().catch(() => '')).includes(OWNER.name), { timeout: 30000, label: 'owner signed in through the loopback IdP' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    const me = await page.evaluate(async () => (await (await fetch('/api/v1/auth/me')).json()).principal || null);
    check('signedInOwnerThroughLoopbackIdP', me && me.email === OWNER.email, JSON.stringify(me && { email: me.email, platformRole: me.platformRole }));
    ownerSessionCookie = (await context.cookies()).find((c) => c.name === 'shall_web_session')?.value || '';
    check('ownerSessionCookieIssued', Boolean(ownerSessionCookie));

    // --- 2. Seed synthetic goal + queued prompt through the signed-in owner session.
    const seeded = await page.evaluate(async ({ projectId }) => {
      const post = async (path, body) => {
        const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        let parsed = null; try { parsed = await res.json(); } catch { /* non-JSON */ }
        return { status: res.status, body: parsed };
      };
      const goal = await post('/api/v1/goals', { projectId, title: 'W330 synthetic help UI goal', objective: 'Synthetic fixture only — no real project, user or model data', acceptanceCriteria: [{ text: 'Synthetic acceptance criterion (help UI fixture)' }], priority: 'normal' });
      const goalId = goal.body?.goal?.id || null;
      const activate = goalId ? await post(`/api/v1/goals/${encodeURIComponent(goalId)}/activate`, {}) : null;
      const prompt = await post('/api/v1/prompts', { projectId, promptText: 'Synthetic queued prompt for the V10 help UI wire', title: 'W330 synthetic queued prompt', mode: 'ask', priority: 'medium', permissionMode: 'auto' });
      return { goalStatus: goal.status, goalId, activateStatus: activate?.status ?? null, promptStatus: prompt.status, promptId: prompt.body?.id || null, promptRunStatus: prompt.body?.status || null };
    }, { projectId: PROJECT_ID });
    check('syntheticGoalSeeded', seeded.goalStatus === 201 && seeded.activateStatus === 200 && Boolean(seeded.goalId), JSON.stringify(seeded));
    check('syntheticQueuedPromptSeeded', seeded.promptStatus === 201 && Boolean(seeded.promptId), JSON.stringify(seeded));
    evidence.fixture.goalId = seeded.goalId;
    evidence.fixture.queuedPromptId = seeded.promptId;
    evidence.fixture.queuedPromptStatus = seeded.promptRunStatus;

    const chatUrl = `${base}/v3?workspaceId=${encodeURIComponent(runtime.bootstrap.workspaceId)}&projectId=${encodeURIComponent(PROJECT_ID)}&experience=chat&view=chat`;
    await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('#v3-queue-ui [data-queue-toggle]', { state: 'visible', timeout: 30000 });
    await sleep(1200);

    // --- 3. Instrumentation hooks + three Help Center openers.
    const hookInfo = await page.evaluate(() => {
      const q = (sel) => document.querySelector(sel);
      const triggers = [...document.querySelectorAll('.help-q')];
      return {
        openers: { header: Boolean(q('#v3-help-open-header')), footer: Boolean(q('#v3-help-open-footer')), nav: Boolean(q('#v3-help-open-nav')) },
        openerShortcuts: ['#v3-help-open-header', '#v3-help-open-footer', '#v3-help-open-nav'].map((sel) => q(sel)?.getAttribute('aria-keyshortcuts') || null),
        dataHelpIdCount: document.querySelectorAll('[data-help-id]').length,
        triggerCount: triggers.length,
        triggerIds: [...new Set(triggers.map((e) => e.getAttribute('data-help-trigger')))],
        model: q('#v3-model')?.getAttribute('data-help-id') || null,
        permission: q('#v3-permission')?.getAttribute('data-help-id') || null,
        emergency: q('#v3-emergency-open')?.getAttribute('data-help-id') || null,
        queue: {
          sendNow: document.querySelectorAll('[data-queue-send-now][data-help-id]').length,
          edit: document.querySelectorAll('[data-queue-edit][data-help-id]').length,
          delete: document.querySelectorAll('[data-queue-delete][data-help-id]').length,
          triggers: ['queue.send-now', 'queue.edit', 'queue.delete'].map((id) => Boolean(q(`[data-help-trigger="${id}"]`))),
        },
      };
    });
    evidence.hooks = hookInfo;
    check('threeHelpCenterOpenersRendered', hookInfo.openers.header && hookInfo.openers.footer && hookInfo.openers.nav, JSON.stringify(hookInfo.openers));
    check('openerAriaKeyShortcutsF1', hookInfo.openerShortcuts.every((v) => v === 'F1'), JSON.stringify(hookInfo.openerShortcuts));
    check('renderedDataHelpIdHooksPositive', hookInfo.dataHelpIdCount > 0 && hookInfo.triggerCount > 0, `data-help-id=${hookInfo.dataHelpIdCount} triggers=${hookInfo.triggerCount}`);
    check('composerHooksModelPermissionEmergency', hookInfo.model === 'chat.model' && hookInfo.permission === 'settings.permissions.mode' && hookInfo.emergency === 'chat.emergency-stop', JSON.stringify({ m: hookInfo.model, p: hookInfo.permission, e: hookInfo.emergency }));
    check('queueRowHooksSendNowEditDelete', hookInfo.queue.sendNow >= 1 && hookInfo.queue.edit >= 1 && hookInfo.queue.delete >= 1 && hookInfo.queue.triggers.every(Boolean), JSON.stringify(hookInfo.queue));

    // --- 4. Draft / selection / scroll snapshot via F1.
    await page.setViewportSize({ width: 1440, height: 560 });
    await sleep(300);
    const draftText = 'Synthetic draft — keep my selection and scroll. W330';
    await page.locator('#v3-input').fill(draftText);
    await page.evaluate(() => {
      const input = document.getElementById('v3-input'); const view = document.getElementById('v3-view');
      input.focus(); input.setSelectionRange(6, 17, 'forward');
      view.scrollTo({ top: 80, behavior: 'instant' });
    });
    await sleep(250);
    const preState = await page.evaluate(() => {
      const input = document.getElementById('v3-input'); const view = document.getElementById('v3-view');
      return { value: input.value, start: input.selectionStart, end: input.selectionEnd, dir: input.selectionDirection, scrollTop: view.scrollTop, scrollHeight: view.scrollHeight, clientHeight: view.clientHeight };
    });
    evidence.snapshotBefore = preState;
    check('chatViewScrollableForSnapshotTest', preState.scrollHeight > preState.clientHeight && preState.scrollTop > 0, JSON.stringify({ sh: preState.scrollHeight, ch: preState.clientHeight, st: preState.scrollTop }));
    await page.keyboard.press('F1');
    await page.waitForSelector('#v3-help-center:not([hidden])', { state: 'visible', timeout: 10000 });
    await page.waitForSelector('.help-home-article', { state: 'visible', timeout: 15000 });
    await sleep(500);

    const dialogMeta = await page.evaluate(() => {
      const host = document.getElementById('v3-help-center');
      const dialog = host.querySelector('.help-dialog');
      const labelled = document.getElementById(dialog.getAttribute('aria-labelledby'));
      const described = document.getElementById(dialog.getAttribute('aria-describedby'));
      const activeIn = host.contains(document.activeElement);
      return {
        dir: host.getAttribute('dir'), lang: host.getAttribute('lang'),
        role: dialog.getAttribute('role'), ariaModal: dialog.getAttribute('aria-modal'),
        labelledBy: dialog.getAttribute('aria-labelledby'), labelText: labelled ? labelled.textContent : null,
        describedBy: dialog.getAttribute('aria-describedby'), describedExists: Boolean(described),
        activeInDialog: activeIn, activeId: document.activeElement?.id || null,
        appInert: document.getElementById('v3-app').inert === true,
        navItems: host.querySelectorAll('.help-nav-item').length,
        homeArticles: host.querySelectorAll('.help-home-article').length,
      };
    });
    evidence.dialog = dialogMeta;
    check('helpDialogRoleAndAriaModal', dialogMeta.role === 'dialog' && dialogMeta.ariaModal === 'true', JSON.stringify({ role: dialogMeta.role, modal: dialogMeta.ariaModal }));
    check('helpDialogAccessibleName', dialogMeta.labelText === 'Help Center' && dialogMeta.describedExists, JSON.stringify({ labelText: dialogMeta.labelText, describedBy: dialogMeta.describedBy }));
    check('focusMovedIntoDialogAndBackgroundInert', dialogMeta.activeInDialog && dialogMeta.activeId === 'v3-help-title' && dialogMeta.appInert, JSON.stringify({ active: dialogMeta.activeId, inert: dialogMeta.appInert }));
    check('homeShowsAll26ArticlesAndNav', dialogMeta.homeArticles === 30 && dialogMeta.navItems === 30, JSON.stringify({ home: dialogMeta.homeArticles, nav: dialogMeta.navItems }));

    const honesty = await page.evaluate(() => {
      const el = document.getElementById('v3-help-honesty');
      return { text: el.innerText, reviewed: el.getAttribute('data-help-reviewed'), pending: el.getAttribute('data-help-pending-review'), coverage: el.getAttribute('data-help-coverage'), offline: el.getAttribute('data-help-offline-packaged') };
    });
    evidence.honesty = honesty;
    check('honestyUnreviewedBaseline18PendingCoverageRedNotOfflinePackaged', honesty.reviewed === 'false' && honesty.pending === '18' && honesty.coverage === 'red' && honesty.offline === 'false', JSON.stringify(honesty));
    check('honestyCopyVisible', /Unreviewed baseline/.test(honesty.text) && /18 critical articles pending review/.test(honesty.text) && /Coverage red/.test(honesty.text) && /Not offline-packaged/.test(honesty.text), honesty.text.slice(0, 300));
    check('honestyNeverClaimsFullyReviewed', !/fully reviewed/i.test(honesty.text) && !/fully reviewed/i.test(await page.locator('#v3-help-center').innerText()));

    const duringOpen = await page.evaluate(() => { const i = document.getElementById('v3-input'); return { value: i.value, start: i.selectionStart, end: i.selectionEnd }; });
    check('draftAndSelectionPreservedWhileHelpOpen', duringOpen.value === draftText && duringOpen.start === 6 && duringOpen.end === 17, JSON.stringify(duringOpen));
    await shot('help-home-desktop');

    // --- 5. English search: filter, total, snippets, highlights, deep-link article, anchor, back.
    const searchCountBefore = helpRequests.filter((r) => r.path.endsWith('/help/search')).length;
    await page.locator('#v3-help-search').fill('restore backup');
    await page.waitForSelector('[data-help-results]', { state: 'visible', timeout: 10000 });
    await sleep(300);
    const searchUi = await page.evaluate(() => {
      const box = document.querySelector('[data-help-results]');
      return {
        total: Number(box.getAttribute('data-help-total')),
        results: box.querySelectorAll('.help-result').length,
        marks: box.querySelectorAll('.help-snippet mark').length,
        firstTitle: box.querySelector('.help-result-title')?.textContent || '',
        firstLink: box.querySelector('.help-result-title')?.getAttribute('data-help-article') || '',
        categoryOptions: document.querySelectorAll('#v3-help-category option').length,
        snippets: box.querySelectorAll('.help-snippet').length,
      };
    });
    evidence.search = searchUi;
    check('searchHasResultsSnippetsHighlights', searchUi.total === 21 && searchUi.results > 0 && searchUi.snippets === searchUi.results && searchUi.marks > 0, JSON.stringify(searchUi));
    check('searchHasCategoryFilter', searchUi.categoryOptions >= 7, String(searchUi.categoryOptions));
    check('searchUsesHelpSearchRoute', helpRequests.filter((r) => r.path.endsWith('/help/search')).length === searchCountBefore + 1 && helpRequests.every((r) => r.method === 'GET'));
    await shot('help-search-en');

    await page.locator('.help-result-title').first().click();
    await page.waitForSelector('.help-article .help-section.is-target', { state: 'visible', timeout: 10000 });
    await sleep(400);
    const articleUi = await page.evaluate(() => {
      const a = document.querySelector('.help-article');
      const target = a.querySelector('.help-section.is-target');
      return {
        slug: a.getAttribute('data-help-article-slug'), locale: a.getAttribute('data-help-article-locale'),
        title: document.getElementById('v3-help-article-title')?.textContent || '',
        anchors: a.querySelectorAll('.help-anchor-chip').length,
        sections: a.querySelectorAll('.help-section').length,
        targetId: target?.getAttribute('data-help-section') || null,
        targetDomId: target?.id || null,
        targetInViewport: target ? (() => { const r = target.getBoundingClientRect(); return r.top >= 0 && r.top < window.innerHeight; })() : false,
        hash: location.hash,
        status: a.querySelector('[data-help-article-status]')?.textContent || '',
        activeId: document.activeElement?.id || null,
      };
    });
    evidence.article = articleUi;
    check('articleOpenedAtExactDeepLinkSection', articleUi.slug === 'backup-restore' && articleUi.targetId === 'restore' && articleUi.targetDomId === 'help-section-backup-restore-restore' && articleUi.targetInViewport, JSON.stringify(articleUi));
    check('articleShowsAnchorsAndUnreviewedStatus', articleUi.anchors >= 4 && articleUi.sections >= 4 && articleUi.status.includes('unreviewed'), JSON.stringify({ anchors: articleUi.anchors, sections: articleUi.sections, status: articleUi.status }));
    check('articleHashDeepLinkUpdated', /\#help=backup-restore(%23|#)restore/.test(articleUi.hash) || articleUi.hash.includes('backup-restore'), articleUi.hash);
    await shot('help-article-deeplink-en');

    // Anchor chip -> jumps to another real section and updates the hash.
    const firstOtherAnchor = page.locator('.help-article [data-help-anchor]:not(.active)').first();
    const anchorWanted = await firstOtherAnchor.getAttribute('data-help-anchor');
    await firstOtherAnchor.click();
    await sleep(300);
    const anchorUi = await page.evaluate(() => {
      const target = document.querySelector('.help-article .help-section.is-target');
      return { targetId: target?.getAttribute('data-help-section') || null, hash: location.hash, activeId: document.activeElement?.id || null };
    });
    check('anchorChipJumpsToRealSectionAndFocusesIt', anchorUi.targetId === anchorWanted && anchorUi.activeId === `help-section-backup-restore-${anchorWanted}`, JSON.stringify({ anchorWanted, ...anchorUi }));

    // Back restores the exact search state without re-querying.
    await page.locator('#v3-help-back-top').click();
    await page.waitForSelector('[data-help-results]', { state: 'visible', timeout: 10000 });
    await sleep(200);
    const backUi = await page.evaluate(() => ({
      input: document.getElementById('v3-help-search')?.value || '',
      results: document.querySelectorAll('.help-result').length,
      total: document.querySelector('[data-help-results]')?.getAttribute('data-help-total') || null,
      hash: location.hash,
      backTopHidden: document.getElementById('v3-help-back-top')?.hidden,
    }));
    check('backRestoresSearchStateWithoutRequery', backUi.input === 'restore backup' && Number(backUi.total) === 21 && backUi.results > 0 && helpRequests.filter((r) => r.path.endsWith('/help/search')).length === searchCountBefore + 1, JSON.stringify(backUi));

    // Clear -> home.
    await page.locator('#v3-help-search-clear').click();
    await page.waitForSelector('.help-home-article', { state: 'visible', timeout: 10000 });
    check('clearSearchReturnsHome', (await page.locator('.help-home-article').count()) === 30);

    // --- 6. Escape closes and restores draft / selection / scroll / focus.
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(250);
    const afterEscape = await page.evaluate(() => {
      const input = document.getElementById('v3-input'); const view = document.getElementById('v3-view');
      return { value: input.value, start: input.selectionStart, end: input.selectionEnd, scrollTop: view.scrollTop, activeId: document.activeElement?.id || null, appInert: document.getElementById('v3-app').inert === true, hostHtml: document.getElementById('v3-help-center').innerHTML.length };
    });
    evidence.snapshotAfter = afterEscape;
    check('escapeRestoresDraft', afterEscape.value === draftText, afterEscape.value);
    check('escapeRestoresSelection', afterEscape.start === 6 && afterEscape.end === 17, JSON.stringify({ start: afterEscape.start, end: afterEscape.end }));
    check('escapeRestoresScroll', afterEscape.scrollTop === preState.scrollTop && afterEscape.scrollTop > 0, String(afterEscape.scrollTop));
    check('escapeReturnsFocusToOpenerAndUninertsApp', afterEscape.activeId === 'v3-input' && afterEscape.appInert === false, JSON.stringify({ active: afterEscape.activeId, inert: afterEscape.appInert }));
    check('helpContentClearedFromDomOnClose', afterEscape.hostHtml === 0, String(afterEscape.hostHtml));
    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(350);

    // --- 7. Contextual `?` help never triggers the described action.
    const permissionBefore = await page.locator('#v3-permission').inputValue();
    await page.locator('#v3-composer .help-q[data-help-trigger="settings.permissions.mode"]').first().click();
    await page.waitForSelector('#help-context-title', { state: 'visible', timeout: 10000 });
    await sleep(500);
    const ctxUi = await page.evaluate(() => ({
      id: document.querySelector('.help-context')?.getAttribute('data-help-context-id') || null,
      title: document.getElementById('help-context-title')?.textContent || '',
      answer: document.querySelector('.help-context-answer')?.textContent || '',
      boundary: document.querySelector('.help-context-boundary')?.textContent || '',
      ref: document.querySelector('[data-help-context-article]')?.getAttribute('data-help-context-article') || null,
      permission: document.getElementById('v3-permission')?.value,
      inert: document.getElementById('v3-app').inert === true,
    }));
    evidence.contextual = { permission: ctxUi };
    check('contextualPermissionHelpShowsPlainAnswerAndExactRef', ctxUi.id === 'settings.permissions.mode' && ctxUi.title === 'Permission mode' && /Permission mode sets/.test(ctxUi.answer) && ctxUi.ref === 'full-admin-access#what', JSON.stringify({ title: ctxUi.title, ref: ctxUi.ref }));
    check('contextualHelpNeverChangesTheControl', ctxUi.permission === permissionBefore && /Help only/.test(ctxUi.boundary), JSON.stringify({ before: permissionBefore, after: ctxUi.permission }));
    await shot('help-contextual-permission');
    // w695: the scoped contextual card is also observed at phone width and in dark theme.
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(250);
    await shot('help-contextual-permission-mobile-390');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await sleep(250);
    await shot('help-contextual-permission-dark');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await sleep(200);

    await page.locator('[data-help-context-article]').click();
    await page.waitForSelector('.help-section.is-target', { state: 'visible', timeout: 10000 });
    await sleep(300);
    const ctxArticle = await page.evaluate(() => ({
      slug: document.querySelector('.help-article')?.getAttribute('data-help-article-slug') || null,
      target: document.querySelector('.help-section.is-target')?.getAttribute('data-help-section') || null,
      title: document.getElementById('v3-help-article-title')?.textContent || '',
    }));
    check('contextualReadMoreOpensExactSection', ctxArticle.slug === 'full-admin-access' && ctxArticle.target === 'what', JSON.stringify(ctxArticle));
    await shot('help-contextual-article');

    await page.locator('#v3-help-back-top').click();
    await page.waitForSelector('#help-context-title', { state: 'visible', timeout: 10000 });
    check('backFromContextualArticleReturnsToContextualAnswer', (await page.locator('.help-context-answer').count()) === 1);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);
    const ctxFocus = await page.evaluate(() => document.activeElement?.getAttribute('data-help-trigger') || document.activeElement?.id || null);
    check('contextualCloseReturnsFocusToItsQuestionMark', ctxFocus === 'settings.permissions.mode', String(ctxFocus));

    // Model + emergency contextual topics, plus queue send-now/edit/delete hooks present.
    await page.locator('#v3-composer .help-q[data-help-trigger="chat.model"]').first().click();
    await page.waitForSelector('#help-context-title', { state: 'visible', timeout: 10000 });
    await sleep(400);
    const modelCtx = await page.evaluate(() => ({ title: document.getElementById('help-context-title')?.textContent || '', ref: document.querySelector('[data-help-context-article]')?.getAttribute('data-help-context-article') || null }));
    check('contextualModelDestinationMapsToRealModelSection', modelCtx.title === 'Model and data destination' && modelCtx.ref === 'models-privacy-budget#model-selection', JSON.stringify(modelCtx));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });

    await page.locator('[data-help-trigger="queue.send-now"]').first().click();
    await page.waitForSelector('#help-context-title', { state: 'visible', timeout: 10000 });
    await sleep(400);
    const queueCtx = await page.evaluate(() => ({ title: document.getElementById('help-context-title')?.textContent || '', answer: document.querySelector('.help-context-answer')?.textContent || '', ref: document.querySelector('[data-help-context-article]')?.getAttribute('data-help-context-article') || null }));
    check('contextualQueueSendNowShowsPlainAnswerBeforeConfirm', queueCtx.title === 'Send now' && /never interrupts the active run/i.test(queueCtx.answer) && queueCtx.ref === 'queue-actions#send-now', JSON.stringify(queueCtx));
    await shot('help-contextual-queue-send-now');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);
    const queuedNow = runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(seeded.promptId)?.status;
    check('helpNeverExecutedTheQueuedPromptOrChangedIt', queuedNow === 'queued', String(queuedNow));

    // Zero-result recovery state with related topics.
    await page.locator('#v3-help-open-header').click();
    await page.waitForSelector('.help-home-article', { state: 'visible', timeout: 15000 });
    await page.locator('#v3-help-search').fill('zzzzqqq');
    await page.waitForSelector('[data-help-empty]', { state: 'visible', timeout: 10000 });
    await sleep(200);
    const emptyUi = await page.evaluate(() => ({
      related: document.querySelectorAll('[data-help-empty] [data-help-article]').length,
      text: document.querySelector('[data-help-empty]')?.innerText || '',
    }));
    check('zeroResultsShowsRecoveryRelatedTopics', emptyUi.related > 0 && /No matching help/.test(emptyUi.text), JSON.stringify({ related: emptyUi.related }));
    await shot('help-empty-recovery');
    await page.locator('[data-help-empty] [data-help-article]').first().click();
    await page.waitForSelector('.help-article', { state: 'visible', timeout: 10000 });
    check('recoveryTopicOpensArticle', (await page.locator('.help-article').count()) === 1);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(150);
    const afterHeaderClose = await page.evaluate(() => document.activeElement?.id || null);
    check('closeReturnsFocusToHeaderHelpButton', afterHeaderClose === 'v3-help-open-header', String(afterHeaderClose));

    // --- 8. Arabic + RTL.
    await page.locator('#v3-quick-locale').click();
    await waitUntil(async () => await page.evaluate(() => document.documentElement.lang === 'ar' && document.documentElement.dir === 'rtl'), { timeout: 10000, label: 'Arabic locale + rtl document direction' });
    await page.locator('#v3-help-open-header').click();
    await page.waitForSelector('.help-home-article', { state: 'visible', timeout: 15000 });
    await sleep(400);
    const arChrome = await page.evaluate(() => ({
      dir: document.getElementById('v3-help-center').getAttribute('dir'),
      lang: document.getElementById('v3-help-center').getAttribute('lang'),
      title: document.getElementById('v3-help-title').textContent,
      honesty: document.getElementById('v3-help-honesty').innerText,
      pending: document.getElementById('v3-help-honesty').getAttribute('data-help-pending-review'),
      homeArticles: document.querySelectorAll('.help-home-article').length,
    }));
    evidence.rtl = { chrome: arChrome };
    check('arabicHelpDialogIsRtlAndLocalized', arChrome.dir === 'rtl' && arChrome.lang === 'ar' && arChrome.title === 'مركز المساعدة' && arChrome.homeArticles === 30, JSON.stringify(arChrome));
    check('arabicHonestyStillShows18PendingRedNotPackaged', arChrome.pending === '18' && /غير مُراجع/.test(arChrome.honesty) && /18/.test(arChrome.honesty) && /التغطية حمراء/.test(arChrome.honesty) && /غير مُضمَّن/.test(arChrome.honesty), arChrome.honesty.slice(0, 200));
    await page.locator('#v3-help-search').fill('ازاي أوقف الوكيل؟');
    await page.waitForSelector('[data-help-results]', { state: 'visible', timeout: 10000 });
    await sleep(300);
    const arSearch = await page.evaluate(() => ({ total: Number(document.querySelector('[data-help-results]')?.getAttribute('data-help-total') || 0), results: document.querySelectorAll('.help-result').length, dir: document.getElementById('v3-help-center').getAttribute('dir') }));
    evidence.rtl.search = arSearch;
    check('arabicNamedQueryReturnsArabicResultsInRtl', arSearch.total > 0 && arSearch.results > 0 && arSearch.dir === 'rtl', JSON.stringify(arSearch));
    await shot('help-search-ar-rtl');
    await page.locator('.help-result-title').first().click();
    await page.waitForSelector('.help-article', { state: 'visible', timeout: 10000 });
    await sleep(300);
    const arArticle = await page.evaluate(() => ({ dir: document.querySelector('.help-article')?.getAttribute('dir'), locale: document.querySelector('.help-article')?.getAttribute('data-help-article-locale'), title: document.getElementById('v3-help-article-title')?.textContent || '' }));
    evidence.rtl.article = arArticle;
    check('arabicArticleRendersRtl', arArticle.dir === 'rtl' && arArticle.locale === 'ar', JSON.stringify(arArticle));
    await shot('help-article-ar-rtl');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });

    // --- 9. Mobile 390x844: full-screen dialog, no horizontal overflow.
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(400);
    await page.keyboard.press('F1');
    await page.waitForSelector('.help-home-article', { state: 'visible', timeout: 15000 });
    await sleep(500);
    const mobileUi = await page.evaluate(() => {
      const host = document.getElementById('v3-help-center');
      const dialog = host.querySelector('.help-dialog');
      const content = document.getElementById('v3-help-content');
      const metrics = (el) => el ? { clientWidth: el.clientWidth, scrollWidth: el.scrollWidth } : null;
      const r = dialog.getBoundingClientRect();
      return {
        viewport: { w: window.innerWidth, h: window.innerHeight },
        dialogRect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height },
        html: metrics(document.documentElement), body: metrics(document.body), host: metrics(host), dialog: metrics(dialog), content: metrics(content),
        docDir: document.documentElement.dir,
        navDisplay: getComputedStyle(document.getElementById('v3-help-nav')).display,
      };
    });
    evidence.mobile = mobileUi;
    check('mobileDialogFitsViewportNoHorizontalOverflow', mobileUi.dialogRect.left >= 0 && mobileUi.dialogRect.right <= mobileUi.viewport.w + 1 && mobileUi.html.scrollWidth <= mobileUi.viewport.w + 1 && mobileUi.host.scrollWidth <= mobileUi.viewport.w + 1 && mobileUi.dialog.scrollWidth <= mobileUi.dialog.clientWidth + 1 && mobileUi.content.scrollWidth <= mobileUi.content.clientWidth + 1, JSON.stringify(mobileUi));
    check('mobileNavCollapsesToHomeCategoryList', mobileUi.navDisplay === 'none' && (await page.locator('.help-home-article').count()) === 30);
    await shot('help-mobile-390-rtl');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('#v3-quick-locale').click();
    await waitUntil(async () => await page.evaluate(() => document.documentElement.lang === 'en' && document.documentElement.dir === 'ltr'), { timeout: 10000, label: 'back to English LTR' });
    await sleep(400);

    // --- 10. Dark theme contrast tokens (same tokens, no fixed light surfaces).
    const lightBg = await page.evaluate(() => { document.getElementById('v3-help-open-header').click(); return null; }).catch(() => null);
    await page.waitForSelector('.help-home-article', { state: 'visible', timeout: 15000 });
    const lightDialogBg = await page.evaluate(() => getComputedStyle(document.querySelector('.help-dialog')).backgroundColor);
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await sleep(250);
    const darkDialogBg = await page.evaluate(() => getComputedStyle(document.querySelector('.help-dialog')).backgroundColor);
    await shot('help-home-dark');
    check('darkThemeUsesDifferentSurfaceToken', lightDialogBg !== darkDialogBg, `${lightDialogBg} -> ${darkDialogBg}`);
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });

    // --- 11. Shareable deep link opens the exact section after reload.
    const deepUrl = `${chatUrl}#help=${encodeURIComponent('queue-actions#send-now')}`;
    await page.goto(deepUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-section.is-target', { state: 'visible', timeout: 20000 });
    await sleep(400);
    const deepUi = await page.evaluate(() => ({
      slug: document.querySelector('.help-article')?.getAttribute('data-help-article-slug') || null,
      target: document.querySelector('.help-section.is-target')?.getAttribute('data-help-section') || null,
      hash: location.hash,
      activeId: document.activeElement?.id || null,
    }));
    evidence.deepLink = deepUi;
    check('shareableHelpHashDeepLinkOpensExactSection', deepUi.slug === 'queue-actions' && deepUi.target === 'send-now' && deepUi.hash.includes('queue-actions'), JSON.stringify(deepUi));
    await shot('help-deeplink-queue-send-now');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });

    // --- 12. 503 structured unavailable -> honest message + remedy -> retry recovers.
    const unavailable = { schema: 'shall.help.runtime.unavailable.v1', ok: false, available: false, unavailable: true, code: 'help/source-unavailable', error: 'help source unavailable', reason: 'source-missing', details: { cause: 'ENOENT' }, readOnly: true, noAction: true };
    const helpRoute = async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/v1/help/status' || u.pathname === '/api/v1/help/bundle') {
        return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify(unavailable) });
      }
      return route.continue();
    };
    await page.route('**/api/v1/help/**', helpRoute);
    await page.locator('#v3-help-open-header').click();
    await page.waitForSelector('[data-help-error="1"]', { state: 'visible', timeout: 15000 });
    await sleep(300);
    const unavailableUi = await page.evaluate(() => {
      const e = document.querySelector('[data-help-error="1"]');
      return {
        status: e?.getAttribute('data-help-error-status'), code: e?.getAttribute('data-help-error-code'), reason: e?.getAttribute('data-help-error-reason'),
        text: e?.innerText || '', navItems: document.querySelectorAll('.help-nav-item').length, homeArticles: document.querySelectorAll('.help-home-article').length,
        retry: Boolean(e?.querySelector('[data-help-retry]')),
        honestyHidden: document.getElementById('v3-help-honesty').hidden,
      };
    });
    evidence.failClosed.unavailable503 = unavailableUi;
    check('503ShowsStructuredUnavailableWithCodeReasonRemedy', unavailableUi.status === '503' && unavailableUi.code === 'help/source-unavailable' && unavailableUi.reason === 'source-missing' && unavailableUi.retry && /Help is unavailable/.test(unavailableUi.text) && /help source file/i.test(unavailableUi.text), JSON.stringify({ status: unavailableUi.status, code: unavailableUi.code, reason: unavailableUi.reason }));
    check('503FailsClosedNoHelpContentShown', unavailableUi.navItems === 0 && unavailableUi.homeArticles === 0 && unavailableUi.honestyHidden === true, JSON.stringify({ nav: unavailableUi.navItems, home: unavailableUi.homeArticles, honestyHidden: unavailableUi.honestyHidden }));
    await shot('help-unavailable-503');
    await page.unroute('**/api/v1/help/**', helpRoute);
    await page.locator('[data-help-retry]').click();
    await page.waitForSelector('.help-home-article', { state: 'visible', timeout: 15000 });
    check('retryAfter503RecoversRealBundle', (await page.locator('.help-home-article').count()) === 30);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });

    // --- 13. 403 owner-only (non-owner fail closed) via intercepted owner-gate answer.
    const forbidden = { error: 'help is read-only and restricted to the instance owner', code: 'authz/forbidden' };
    const route403 = async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/v1/help/status' || u.pathname === '/api/v1/help/bundle') return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify(forbidden) });
      return route.continue();
    };
    await page.route('**/api/v1/help/**', route403);
    await page.locator('#v3-help-open-header').click();
    await page.waitForSelector('[data-help-error="1"]', { state: 'visible', timeout: 15000 });
    await sleep(250);
    const forbiddenUi = await page.evaluate(() => {
      const e = document.querySelector('[data-help-error="1"]');
      return { status: e?.getAttribute('data-help-error-status'), text: e?.innerText || '', navItems: document.querySelectorAll('.help-nav-item').length, homeArticles: document.querySelectorAll('.help-home-article').length };
    });
    evidence.failClosed.forbidden403 = forbiddenUi;
    check('403FailsClosedWithOwnerOnlyMessageAndNoContent', forbiddenUi.status === '403' && /restricted to the instance owner/i.test(forbiddenUi.text) && /Only the instance owner/i.test(forbiddenUi.text) && forbiddenUi.navItems === 0 && forbiddenUi.homeArticles === 0, JSON.stringify({ status: forbiddenUi.status, nav: forbiddenUi.navItems }));
    await shot('help-owner-only-403');
    await page.unroute('**/api/v1/help/**', route403);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });

    // --- 14. 401 sign-in required.
    const route401 = async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/v1/help/status' || u.pathname === '/api/v1/help/bundle') return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'sign in required' }) });
      return route.continue();
    };
    await page.route('**/api/v1/help/**', route401);
    await page.locator('#v3-help-open-header').click();
    await page.waitForSelector('[data-help-error="1"]', { state: 'visible', timeout: 15000 });
    await sleep(250);
    const unauthorizedUi = await page.evaluate(() => {
      const e = document.querySelector('[data-help-error="1"]');
      return { status: e?.getAttribute('data-help-error-status'), text: e?.innerText || '', navItems: document.querySelectorAll('.help-nav-item').length };
    });
    evidence.failClosed.unauthorized401 = unauthorizedUi;
    check('401FailsClosedWithSignInMessage', unauthorizedUi.status === '401' && /Sign in again to read help/i.test(unauthorizedUi.text) && unauthorizedUi.navItems === 0, JSON.stringify({ status: unauthorizedUi.status }));
    await page.unroute('**/api/v1/help/**', route401);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });

    // --- 15. Settings hooks for the other high-risk surfaces.
    await page.locator('#v3-account-gear').click();
    await waitUntil(async () => (await page.locator('#v3-view-title').innerText().catch(() => '')) === 'Settings', { timeout: 15000, label: 'Settings opened' });
    await sleep(600);
    const settingsHooks = await page.evaluate(() => {
      const ids = [...new Set([...document.querySelectorAll('#v3-view [data-help-id]')].map((e) => e.getAttribute('data-help-id')))];
      const triggers = [...new Set([...document.querySelectorAll('#v3-view .help-q')].map((e) => e.getAttribute('data-help-trigger')))];
      return { ids, triggers, count: document.querySelectorAll('#v3-view .help-q').length };
    });
    evidence.settingsHooks = settingsHooks;
    for (const required of ['settings.permissions.mode', 'settings.permissions.full-admin', 'settings.plugins.grant', 'workspace.isolation', 'workspace.delete', 'backup.restore', 'schedules.executor', 'remote.revoke-device']) {
      check(`settingsHook_${required}`, settingsHooks.triggers.includes(required) || settingsHooks.ids.includes(required), JSON.stringify(settingsHooks.triggers));
    }
    await shot('help-settings-hooks');
    await page.locator('[data-help-trigger="settings.permissions.full-admin"]').first().click();
    await page.waitForSelector('#help-context-title', { state: 'visible', timeout: 10000 });
    await sleep(300);
    const fullAdminCtx = await page.evaluate(() => ({ title: document.getElementById('help-context-title')?.textContent || '', ref: document.querySelector('[data-help-context-article]')?.getAttribute('data-help-context-article') || null }));
    check('contextualFullAdminBoundariesUsesRealSection', fullAdminCtx.title === 'Full Admin hard boundaries' && fullAdminCtx.ref === 'full-admin-access#boundaries', JSON.stringify(fullAdminCtx));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });

    // --- 16. Nothing consequential changed; only GET help requests; no page errors.
    const goalAfter = runtime.db.prepare('SELECT state FROM goals WHERE id = ?').get(seeded.goalId)?.state;
    const promptAfter = runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(seeded.promptId)?.status;
    check('fixtureGoalAndPromptUnchangedAfterHelpUsage', goalAfter === 'active' && promptAfter === 'queued', JSON.stringify({ goalAfter, promptAfter }));
    check('everyHelpRequestWasGet', helpRequests.length > 0 && helpRequests.every((r) => r.method === 'GET'), JSON.stringify([...new Set(helpRequests.map((r) => r.method))]));
    const seenPaths = [...new Set(helpRequests.map((r) => r.path))].sort();
    evidence.helpPathsHit = seenPaths;
    check('allFourHelpRoutesExercised', ['/api/v1/help/status', '/api/v1/help/bundle', '/api/v1/help/search', '/api/v1/help/article'].every((p) => seenPaths.includes(p)), JSON.stringify(seenPaths));
    const nonHelpMutations = mutatingRequests.filter((r) => !r.includes('/api/v1/goals') && !r.includes('/api/v1/prompts') && !r.includes('/api/v1/auth/'));
    evidence.nonHelpMutationRequests = nonHelpMutations;
    check('helpInteractionsIssuedNoMutatingRequest', nonHelpMutations.length === 0, JSON.stringify(nonHelpMutations.slice(0, 10)));
    check('zeroPageErrors', evidence.diagnostics.pageErrors.length === 0, JSON.stringify(evidence.diagnostics.pageErrors.slice(0, 3)));
    const unexpectedConsole = evidence.diagnostics.consoleErrors.filter((line) => !/status of (503|403|401)/.test(line) && !/Failed to load resource/.test(line));
    evidence.diagnostics.unexpectedConsoleErrors = unexpectedConsole;
    check('noUnexpectedConsoleErrors', unexpectedConsole.length === 0, JSON.stringify(unexpectedConsole.slice(0, 5)));

    evidence.counts = { helpRequests: helpRequests.length, checks: evidence.checkCount, screenshots: screenshots.length, renderedDataHelpIdAtStart: hookInfo.dataHelpIdCount, renderedTriggersAtStart: hookInfo.triggerCount, settingsTriggers: settingsHooks.count };
    evidence.partialCoverage = {
      statement: 'Coherent partial H04 coverage: principal high-risk controls/sections get a contextual ? or data-help-id hook; this is NOT 824/824 coverage.',
      helpIdsHooked: [...new Set([...(settingsHooks.triggers || []), ...(hookInfo.triggerIds || [])])].sort(),
      runtimeCoverageEvidence: 'see re-run of apps/local-runtime/test/v10-h08-help-ui-inventory.test.js for the retained full 824-control inventory (baseline still RED overall because most controls are intentionally unhooked).',
    };
    evidence.limits = [
      'Headless Chromium only: no physical screen reader, native WKWebView or macOS F1 menu-focus audit; ARIA attributes, focus moves and live regions are asserted in the DOM.',
      'Light, dark, Arabic RTL and mobile 390x844 checks are automated DOM/screenshot checks; zoom and reduced-motion are covered by CSS/static checks, not a manual a11y audit.',
      '403/401/503 fail-closed is exercised by intercepting the real help routes in the browser; the real owner/non-owner/signed-out auth gate is covered by apps/local-runtime/test/v10-h01-help-runtime.test.js (w324).',
      'Coverage is a deliberate partial: only the principal high-risk surfaces named in the task get helpId hooks. The full 824-control inventory remains RED overall (see w303 inventory after the opt-in baseline adjustment for real hook counts > 0).',
      'Help content is the unreviewed baseline (reviewed=false, 18 critical articles pending review, coverage red, offlinePackaged=false). Tests passing is not independent content review.',
      'No real project/user/model data: synthetic ids/titles only; no external network; no provider calls.',
      'Zero page errors is for this seeded Chromium journey; console errors from the isolated temp profile include the expected /api/v1/updates/status 503 and the intercepted help 503/403/401 responses.',
    ];
    evidence.ok = true;
  } catch (error) {
    evidence.error = { message: String((error && error.message) || error).slice(0, 3000), stack: String((error && error.stack) || '').slice(0, 5000) };
    throw error;
  } finally {
    try { if (page && !page.isClosed()) await page.close(); } catch { /* best effort */ }
    try { if (context) await context.close(); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((resolveClose) => server.close(resolveClose)); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') idp.close(); } catch { /* best effort */ }
    try { if (runtime && runtime.db && typeof runtime.db.close === 'function') runtime.db.close(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }

    evidence.finishedAt = new Date().toISOString();
    evidence.screenshots = screenshots;
    evidence.tests = {
      file: 'apps/local-runtime/test/v10-help-ui-wire.test.js',
      optIn: RUN_LIVE,
      defaultRun: 'VM/static tests run; live Chromium E2E is skipped unless SHALL_V10_HELP_UI_LIVE=1',
      thisRun: RUN_LIVE ? 'live Chromium E2E (SHALL_V10_HELP_UI_LIVE=1)' : 'not run',
    };
    let serialized = JSON.stringify(evidence, null, 2);
    if (ownerSessionCookie && serialized.includes(ownerSessionCookie)) serialized = serialized.split(ownerSessionCookie).join('[redacted-session-cookie]');
    if (serialized.includes(CLIENT_SECRET)) serialized = serialized.split(CLIENT_SECRET).join('[redacted-test-only-secret]');
    if (RUN_LIVE) {
      mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
      writeFileSync(EVIDENCE_PATH, `${serialized}\n`);
    }
    for (const [key, value] of savedShallEnv) process.env[key] = value;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_') && !savedShallEnv.has(key)) delete process.env[key];
    if (RUN_LIVE) t.diagnostic(`evidence: ${EVIDENCE_PATH}`);
  }
});
