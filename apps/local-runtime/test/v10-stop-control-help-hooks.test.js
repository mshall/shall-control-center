// V10 H04/H08 + V7.1 P0-09 — Stop Control UI contextual Help hooks and the
// w384 Stop Control a11y findings (F1 modal refusal focus, F2/F3 focus after
// repaint, low-risk caret/heading/live-region/required fixes).
//
// Default run: static + VM tests only. Opt-in live Chromium run:
//
//   SHALL_V10_STOP_CONTROL_HELP_E2E=1 \
//   SHALL_V10_STOP_CONTROL_HELP_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V10_STOP_CONTROL_HELP_E2E_EVIDENCE=reports/evidence/v10-stop-control-help-hooks-2026-12-23.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v10-stop-control-help-hooks.test.js
//
// The live test boots the real local runtime with a temp in-memory SQLite
// database/dataDir, a dynamic loopback port, the loopback test IdP, and one
// deterministic SYNTHETIC gated prompt worker (an in-process promise — no child
// process, no pid, no OS kill). It signs the owner in through the real UI and
// opens Stop Control on demand. It never confirms a real cancel/emergency or
// resumes a barrier: the only real state changes are pause + an unknown effect
// + a reconciling write, all chosen to exercise blocked and allowed previews.
// A stale-digest 409 is route-emulated once to prove the step-up dialog shows
// its refusal inside #v3-modal-box; the request log and ledger revision prove
// every Help trigger was read-only.
//
// No real provider, owner data, external network, OS process / pid / kill is
// used. This is Chromium viewport emulation, not a screen-reader/WCAG claim.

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
import { serve } from '@hono/node-server';
import { buildHelpIndex, getHelpArticle } from '../../../packages/shall-product/src/helpCenter.js';
import { listContextualHelpEntries } from '../../../packages/shall-product/src/contextualHelp.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CLIENT_PATH = join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js');
const STYLE_PATH = join(REPO_ROOT, 'apps/local-runtime/src/v3-style.css');
const HELP_SOURCE_PATH = join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const DEFAULT_EVIDENCE_PATH = join(REPO_ROOT, 'reports/evidence/v10-stop-control-help-hooks-2026-12-23.json');
const CLIENT = readFileSync(CLIENT_PATH, 'utf8');
const STYLE = readFileSync(STYLE_PATH, 'utf8');
const HELP_SOURCE = JSON.parse(readFileSync(HELP_SOURCE_PATH, 'utf8'));
const HELP_INDEX = buildHelpIndex(HELP_SOURCE);

function parseHelpExtraEntries() {
  const start = CLIENT.indexOf('const HELP_EXTRA_ENTRIES = ');
  assert.ok(start > 0, 'HELP_EXTRA_ENTRIES constant exists');
  const brace = CLIENT.indexOf('{', start);
  const end = CLIENT.indexOf('\n};\n', brace);
  assert.ok(end > brace, 'HELP_EXTRA_ENTRIES literal terminates');
  return vm.runInNewContext(`(${CLIENT.slice(brace, end + 2)})`, {});
}
function parseExpandedHookSpecs() {
  const start = CLIENT.indexOf('const HELP_HOOK_SPECS_EXPANDED = [');
  assert.ok(start > 0, 'HELP_HOOK_SPECS_EXPANDED exists');
  const end = CLIENT.indexOf('\n];\n', start);
  assert.ok(end > start, 'HELP_HOOK_SPECS_EXPANDED array terminates');
  return vm.runInNewContext(`(${CLIENT.slice(CLIENT.indexOf('[', start), end + 2)})`, {});
}

const HELP_EXTRA_ENTRIES = parseHelpExtraEntries();
const HOOK_SPECS_EXPANDED = parseExpandedHookSpecs();
const STOP_ENTRY_IDS = Object.keys(HELP_EXTRA_ENTRIES).filter((id) => id.startsWith('ui.stopControl.'));
const STOP_ENTRIES = Object.fromEntries(STOP_ENTRY_IDS.map((id) => [id, HELP_EXTRA_ENTRIES[id]]));
const STOP_SPECS = HOOK_SPECS_EXPANDED.filter((spec) => spec.helpId.startsWith('ui.stopControl.'));
const STOP_HELP_IDS = new Set(STOP_SPECS.map((spec) => spec.helpId));
const KNOWN_HELP_IDS = new Set([
  ...Object.keys(HELP_EXTRA_ENTRIES),
  ...Object.keys(vm.runInNewContext(`(${CLIENT.slice(CLIENT.indexOf('{', CLIENT.indexOf('const HELP_CONTEXTUAL = ')), CLIENT.indexOf('\n};', CLIENT.indexOf('const HELP_CONTEXTUAL = ')) + 2)})`, {})),
  'help.center',
]);

function assertAnchorExists(slug, anchor, label) {
  const article = getHelpArticle(HELP_INDEX, slug, 'en');
  assert.ok(article, `${label}: article ${slug} exists in docs/help/shall-help.v1.json`);
  const sectionIds = (article.body || []).map((section) => section && section.id);
  assert.ok(sectionIds.includes(anchor) || (article.anchors || []).includes(anchor),
    `${label}: anchor ${slug}#${anchor} is a real source section`);
  return article;
}

const STOP_CONTROL_SELECTOR = '[data-v7-section="stop-control"]';
const DOM_CONTROL_SELECTOR = 'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="switch"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="combobox"], [role="textbox"], [role="link"], [contenteditable="true"], [onclick]';

// ---------------------------------------------------------------------------
// Always-on static + VM tests
// ---------------------------------------------------------------------------

test('SW-388 H04/H08 static — Stop Control has 41 honest contextual entries, every used helpId and source anchor is real, and hooks are per-control', () => {
  assert.equal(STOP_ENTRY_IDS.length, 41, '41 dedicated Stop Control contextual entries');
  assert.ok(STOP_SPECS.length >= 31, `Stop Control hook specs: ${STOP_SPECS.length}`);
  assert.ok(STOP_HELP_IDS.size >= 30, `distinct rendered Stop Control helpIds: ${STOP_HELP_IDS.size}`);
  assert.ok(STOP_SPECS.filter((spec) => spec.trigger).length >= 20, 'contextual ? triggers are used, not decorative data-only hooks');
  assert.equal(new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.selector)).size, HOOK_SPECS_EXPANDED.length,
    'all expanded selectors stay unique after adding Stop Control');
  const pureContextualIds = new Set(listContextualHelpEntries().map((entry) => entry.helpId));
  const sourceActions = new Set(HELP_SOURCE.articles.flatMap((article) => article.actions || []));

  for (const id of STOP_ENTRY_IDS) {
    const entry = STOP_ENTRIES[id];
    assert.ok(entry.en && entry.en.title && entry.en.answer, `${id} has an English title + answer`);
    assert.ok(entry.ar && entry.ar.title && entry.ar.answer, `${id} has an Arabic title + answer`);
    assert.ok(['consequential', 'routine'].includes(entry.tier), `${id} has a real tier`);
    assert.notEqual(entry.en.title, entry.ar.title, `${id} is localized`);
    assertAnchorExists(entry.slug, entry.anchor, id);
    assert.equal(pureContextualIds.has(id), false, `${id} does not shadow a pure contextual helpId`);
    assert.equal(sourceActions.has(id), false, `${id} does not pretend to be a source action`);
  }
  for (const id of STOP_HELP_IDS) {
    assert.ok(STOP_ENTRIES[id], `rendered Stop Control helpId ${id} resolves to a contextual entry`);
    assert.ok(KNOWN_HELP_IDS.has(id), `${id} is known to the existing Help Center hook validation`);
  }
  for (const base of [
    'ui.stopControl.refresh', 'ui.stopControl.kinds', 'ui.stopControl.request.scope', 'ui.stopControl.request',
    'ui.stopControl.preview', 'ui.stopControl.sweep', 'ui.stopControl.ack.submit', 'ui.stopControl.outcome',
    'ui.stopControl.effect.submit', 'ui.stopControl.reconcile.submit', 'ui.stopControl.resume.submit',
  ]) {
    assert.ok(STOP_HELP_IDS.has(base), `base hook ${base} exists`);
    assert.ok(STOP_ENTRIES[base + '.disabled'], `${base}.disabled entry exists for the disabled/blocked state`);
  }
  for (const id of ['ui.stopControl.resume.blocked', 'ui.stopControl.resume.ready', 'ui.stopControl.preview.result', 'ui.stopControl.acks', 'ui.stopControl.effects']) {
    assert.ok(STOP_HELP_IDS.has(id), `state/blocked help trigger ${id} exists`);
  }
  const selectors = STOP_SPECS.map((spec) => spec.selector).join(' || ');
  for (const needle of [
    '[data-v7stop-state-note]', '[data-v7stop-meta] > summary', '#v7stop-refresh-btn', '#v7stop-kind',
    '#v7stop-scope-type', '#v7stop-scope-id', '#v7stop-reason', '#v7stop-deadline', '#v7stop-request-btn',
    '#v7stop-preview-btn', '.v7stop-barrier [data-v7stop-preview]', '#v7stop-sweep-btn',
    '[data-v7stop-acks] .v7-metric-head strong', '[data-v7stop-effects] .v7-metric-head strong',
    '[data-v7stop-can-resume="true"]', '[data-v7stop-blockers]', '[data-v7stop-resume-unavailable]',
    '.v7stop-preview .v7-row-head > strong', '#v7stop-task-id', '#v7stop-ack-state', '#v7stop-ack-note',
    '[data-v7stop-pick-task]', '#v7stop-ack-btn', '#v7stop-outcome', '#v7stop-outcome-btn',
    '#v7stop-effect-id', '#v7stop-classification', '#v7stop-effect-label', '[data-v7stop-pick-effect]',
    '#v7stop-effect-btn', '#v7stop-reconcile-outcome', '#v7stop-evidence', '#v7stop-reconcile-btn',
    '[data-v7stop-resume-form="1"] > h5', '#v7stop-reauth-id', '#v7stop-reauth-granted',
    '#v7stop-reauth-expires', '#v7stop-reauth-digest', '#v7stop-resume-confirm', '#v7stop-resume-reason',
    '#v7stop-resume-btn', '#v7stop-dialog-cancel',
    '[data-v7stop-dialog-kind="cancel"] ~ .form-actions #v7stop-dialog-confirm',
    '[data-v7stop-dialog-kind="emergency"] ~ .form-actions #v7stop-dialog-confirm',
    '[data-v7stop-dialog="resume"] #v7stop-dialog-confirm',
  ]) assert.ok(selectors.includes(needle), `Stop Control hook selectors cover ${needle}`);
  for (const blanket of ['[data-v7stop-view]', '.v7stop-status', '.v7stop-status[data-v7stop-view]', '[data-v7stop-request-form]', '[data-v7stop-task-forms]', '[data-v7stop-effect-forms]']) {
    assert.ok(STOP_SPECS.every((spec) => spec.selector !== blanket && !spec.selector.split(',').map((part) => part.trim()).includes(blanket)),
      `no blanket container hook: ${blanket}`);
  }
  assert.match(STOP_ENTRIES['ui.stopControl.kinds'].en.answer, /Pause.*Drain.*Cancel.*Emergency/s, 'kind answer distinguishes all four levels');
  assert.match(STOP_ENTRIES['ui.stopControl.acks'].en.answer, /does not mean|never marks a task terminal/i, 'ack answer is honest');
  assert.match(STOP_ENTRIES['ui.stopControl.effects'].en.answer, /never discovers|never verif/i, 'effect answer is honest');
  assert.match(STOP_ENTRIES['ui.stopControl.preview'].en.answer, /changes no state|resumes nothing/i, 'preview answer is non-mutating');
  assert.match(STOP_ENTRIES['ui.stopControl.dialog.resume.confirm'].en.answer, /never restarts cancelled work/i, 'resume confirm answer is honest');
  assert.match(STOP_ENTRIES['ui.stopControl.reauth.fields'].en.answer, /never generates|not a password/i, 'reauth answer is honest');
  assert.match(STOP_ENTRIES['ui.stopControl.reconcile.evidence'].en.answer, /Empty evidence is refused/i, 'reconcile answer requires evidence');
  assert.ok(STOP_SPECS.every((spec) => spec.helpId.startsWith('ui.stopControl.')), 'Stop hooks use only the dedicated ui.stopControl.* namespace');
});

test('SW-388 H05 static — w384 High/Medium/Low fixes are present: dialog refusal feedback, focus targets, required a11y, headings, caret, live region', () => {
  assert.ok(CLIENT.includes('id="v3-settings-v7-body" class="v7-body">'), 'broad V7 Controls aria-live was removed');
  assert.ok(!CLIENT.includes('id="v3-settings-v7-body" class="v7-body" aria-live'), 'V7 Controls body is not a large live region');
  assert.ok(CLIENT.includes('<h5 class="v7-subhead" id="v7stop-request-title">'), 'request subhead is a real heading');
  assert.ok(CLIENT.includes('<h5 class="v7-subhead" id="v7stop-task-forms-title">'), 'task subhead is a real heading');
  assert.ok(CLIENT.includes('<h5 class="v7-subhead" id="v7stop-effect-forms-title">'), 'effect subhead is a real heading');
  assert.ok(CLIENT.includes('<h5 class="v7-subhead" id="v7stop-resume-title">'), 'resume heading is a real heading');
  assert.ok(CLIENT.includes('<section class="v7stop-form v7stop-fieldset" data-v7stop-resume-form="1" aria-labelledby="v7stop-resume-title"'), 'resume form is labelled by its real heading');
  assert.ok(CLIENT.includes('aria-required="true"'), 'reauth required fields are programmatically required');
  assert.ok(CLIENT.includes('id="v7stop-resume-impact"'), 'reauth consequence text has a description id');
  assert.ok(CLIENT.includes('role="alert" tabindex="-1" data-v7stop-error='), 'Stop Control alerts are focusable summaries');
  assert.ok(CLIENT.includes('id="v7stop-action-feedback"') && CLIENT.includes('id="v7stop-status-feedback"'), 'feedback containers exist for aria-describedby');
  assert.ok(CLIENT.includes('data-v7stop-dialog-error="1"') && CLIENT.includes('v7StopShowDialogError'), 'modal refusal renders inside the step-up dialog');
  assert.ok(CLIENT.includes("box.setAttribute('aria-describedby', 'v7stop-dialog-feedback')"), 'dialog alert is associated via aria-describedby');
  assert.ok(CLIENT.includes('v7StopQueueFocus({ error: \'action\', scroll: true })'), 'non-modal action errors are focused and scrolled into view');
  assert.ok(CLIENT.includes('v7StopQueueFocus({ error: \'status\', scroll: true })'), 'status errors are focused and scrolled into view');
  assert.ok(CLIENT.includes("v7StopQueueFocus({ id: 'v7stop-refresh-btn' })"), 'status read restores focus to the refresh control');
  assert.ok(CLIENT.includes("focusId: 'v7stop-request-btn'"), 'successful request restores focus to the request control');
  assert.ok(CLIENT.includes("focusSelector: '[data-v7stop-action-notice]'"), 'removed resume opener falls back to the success notice');
  assert.ok(CLIENT.includes('setSelectionRange(activeSelectionStart, activeSelectionEnd)'), 'repaint preserves caret selection');
  assert.ok(CLIENT.includes('v7StopApplyPendingFocus();'), 'painter applies the explicit post-operation focus target');
  assert.ok(STYLE.includes('.v7stop-form .v7-field > .help-q'), 'help triggers inside stop form fields have a scoped layout rule');
  assert.ok(STYLE.includes('.composer-bar { flex-wrap: wrap; row-gap: 4px; }'), 'w392: narrow composer row can wrap');
  assert.ok(STYLE.includes('.composer-left { flex-wrap: wrap; max-width: 100%; }'), 'w392: narrow composer-left wraps inside the row');
  assert.ok(STYLE.includes('#v3-goal-button { flex-shrink: 1; min-width: 24px; max-width: 100%; min-height: 24px; }'), 'w392: goal button can shrink but stays >=24px and inside the row');
});

// ---------------------------------------------------------------------------
// VM harness (same fake-DOM shape as the existing Help hook VM tests)
// ---------------------------------------------------------------------------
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
    fetch: async () => { throw new Error('no network in the static help hooks VM test'); },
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
function makeFakeElement(tagName) {
  const attrs = new Map();
  const el = {
    tagName: String(tagName || 'button').toUpperCase(),
    parentNode: null, _nextSibling: null, children: [], type: '', textContent: '', className: '',
    get nextSibling() { return this._nextSibling; },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    removeAttribute(k) { attrs.delete(k); },
    hasAttribute(k) { return attrs.has(k); },
    closest() { return null; },
    querySelectorAll() { return []; },
    appendChild(node) { this.insertBefore(node, null); return node; },
    insertBefore(node, ref) {
      const i = ref ? this.children.indexOf(ref) + 1 : this.children.length;
      node.parentNode = this;
      this.children.splice(i, 0, node);
      for (let j = 0; j < this.children.length; j += 1) this.children[j]._nextSibling = this.children[j + 1] || null;
      return node;
    },
  };
  return el;
}
function attachChildren(parent, children) {
  parent.children = children;
  for (let i = 0; i < children.length; i += 1) { children[i].parentNode = parent; children[i]._nextSibling = children[i + 1] || null; }
  return parent;
}

test('SW-388 H04/H08 VM — a Stop Control disabled button retunes to its .disabled helpId without duplicating the ?', () => {
  const context = createClientVm();
  context.document.createElement = (tag) => makeFakeElement(tag);
  const preview = makeFakeElement('button');
  const parent = attachChildren(makeFakeElement('div'), [preview]);
  const previewSpec = STOP_SPECS.find((spec) => spec.helpId === 'ui.stopControl.preview');
  assert.ok(previewSpec && previewSpec.trigger, 'preview spec exists and adds a ?');
  context.document.querySelectorAll = (sel) => (sel === previewSpec.selector ? [preview] : []);
  context.helpApplyExpandedHooks();
  assert.equal(preview.getAttribute('data-help-id'), 'ui.stopControl.preview');
  assert.equal(parent.children.length, 2, 'one ? trigger inserted');
  const trigger = parent.children[1];
  assert.equal(trigger.getAttribute('data-help-trigger'), 'ui.stopControl.preview');
  assert.equal(trigger.getAttribute('data-help-id'), 'ui.stopControl.preview');
  assert.equal(trigger.getAttribute('aria-label'), 'Help: Preview safe resume (non-mutating)');
  preview.disabled = true;
  context.helpApplyExpandedHooks();
  assert.equal(preview.getAttribute('data-help-id'), 'ui.stopControl.preview.disabled');
  assert.equal(trigger.getAttribute('data-help-trigger'), 'ui.stopControl.preview.disabled');
  assert.equal(trigger.getAttribute('data-help-id'), 'ui.stopControl.preview.disabled');
  assert.equal(parent.children.length, 2, 'disabled retune does not duplicate the trigger');
  assert.match(trigger.getAttribute('aria-label'), /disabled/i);
  preview.disabled = false;
  context.helpApplyExpandedHooks();
  assert.equal(preview.getAttribute('data-help-id'), 'ui.stopControl.preview');
  assert.equal(trigger.getAttribute('data-help-trigger'), 'ui.stopControl.preview');
  assert.equal(parent.children.length, 2);
  const disabled = context.helpContextualEntry('ui.stopControl.preview.disabled');
  assert.ok(disabled && /disabled/i.test(disabled.en.answer), 'disabled entry explains the disabled state');
  // A data-only spec marks the control without adding a decorative button.
  const reason = makeFakeElement('input');
  const reasonParent = attachChildren(makeFakeElement('div'), [reason]);
  const reasonSpec = STOP_SPECS.find((spec) => spec.helpId === 'ui.stopControl.request.reason');
  assert.ok(reasonSpec && !reasonSpec.trigger, 'reason field spec is data-only');
  context.document.querySelectorAll = (sel) => (sel === reasonSpec.selector ? [reason] : []);
  context.helpApplyExpandedHooks();
  assert.equal(reason.getAttribute('data-help-id'), 'ui.stopControl.request.reason');
  assert.equal(reasonParent.children.length, 1, 'data-only Stop Control field adds no ?');
});

test('SW-388 H04/H08 VM — every Stop Control helpId resolves with both locales; unknown / prototype ids stay unmapped', () => {
  const context = createClientVm();
  for (const id of STOP_ENTRY_IDS) {
    const entry = context.helpContextualEntry(id);
    assert.ok(entry, `VM helpContextualEntry resolves ${id}`);
    assert.ok(entry.en.title && entry.ar.title && entry.en.answer && entry.ar.answer, `${id} has bilingual content`);
    assert.ok(context.helpTriggerLabel(id).includes(entry.en.title), `${id} trigger label uses the real English title`);
  }
  const originalLang = context.document.documentElement.lang;
  context.document.documentElement.lang = 'ar';
  assert.match(context.helpTriggerLabel('ui.stopControl.kinds'), /^مساعدة: /, 'trigger label follows the Arabic locale');
  context.document.documentElement.lang = originalLang;
  assert.equal(context.helpContextualEntry('ui.stopControl.notARealId'), null);
  assert.equal(context.helpContextualEntry('__proto__'), null);
  assert.equal(context.helpContextualEntry('constructor'), null);
});

// ---------------------------------------------------------------------------
// Opt-in live Chromium verification (temp runtime + loopback IdP + gated worker)
// ---------------------------------------------------------------------------
const RUN_LIVE = process.env.SHALL_V10_STOP_CONTROL_HELP_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V10_STOP_CONTROL_HELP_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V10_STOP_CONTROL_HELP_E2E_EVIDENCE || '';
const EVIDENCE_PATH = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : DEFAULT_EVIDENCE_PATH;
const SCREENSHOT_DIR = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next candidate */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP_LIVE = !RUN_LIVE
  ? 'opt-in V10 Stop Control Help live: set SHALL_V10_STOP_CONTROL_HELP_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w388-stophooks.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w388-stop-help-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'W388 Stop Help Live Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w388-stop-help-owner', email: 'w388-stop-help-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w388-owner.png',
});
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}
async function settleNetwork(target, timeout = 3000) {
  try { await target.waitForLoadState('networkidle', { timeout }); } catch { /* bounded best effort */ }
}
async function waitFor(fn, { tries = 1000, delay = 20, label = 'condition' } = {}) {
  let last = null;
  for (let i = 0; i < tries; i += 1) {
    try { last = await fn(); if (last) return last; } catch (error) { last = error; }
    await sleep(delay);
  }
  throw new Error(`timed out waiting for ${label}: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}
// Deterministic synthetic worker. It is a gated in-process promise: no child
// process, no pid and no OS signal is created or addressed.
function createGatedWorker() {
  const calls = [];
  const pending = new Map();
  const worker = (run, ctx) => {
    calls.push({ id: run.id, attempts: run.attempts });
    return new Promise((resolvePromise) => {
      const entry = { resolve: resolvePromise };
      pending.set(run.id, entry);
      const onAbort = () => {
        const reason = String(ctx.signal?.reason ?? '');
        if (reason === 'shutdown' || reason === 'lease-lost') return;
        if (pending.get(run.id) === entry) pending.delete(run.id);
        resolvePromise({ status: 'cancelled', error: reason || 'cancelled' });
      };
      if (ctx.signal?.aborted) onAbort();
      else ctx.signal?.addEventListener('abort', onAbort, { once: true });
    });
  };
  return { worker, calls, pending };
}
async function linkOwner(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w388-stop-help-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: AUTH_ISSUER, subject, idempotencyKey: `w388-stop-help-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w388-stop-help-live-verified-identity' } });
}
function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), raw: line };
  }
  return null;
}
async function nodeSignIn(app) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `node start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'node start must set a binding cookie');
  const response = await fetch(new URL(started.authorizationUrl), { redirect: 'manual' });
  assert.equal(response.status, 302, `node IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `node callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'node callback must set a session cookie');
  return `shall_web_session=${session.value}`;
}

test('SW-388 H04/H08 live — real Chromium/loopback IdP/gated worker: Stop Control hooks, read-only Help, disabled/blocked help, modal refusal, mobile/RTL/keyboard', { skip: SKIP_LIVE }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w388-stop-help-owner@shall.test';
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v10-stop-control-help-hooks-2026-12-23',
    kind: 'v10-stop-control-help-hooks',
    workstream: 'V10 H04/H08 Stop Control contextual Help hooks + w384 Stop Control UI a11y findings (F1/F2/F3 + low-risk fixes)',
    task: 'SW-388 / H04 / H08',
    worker: 'w388-stop-help',
    branch: 'swarm/v10-h04-stop-control-ui-help',
    baseCommit: '13b44d5',
    worktree: '.worktrees/worker-388-stop-help',
    timeline: { treeId: 'tree-5b69afa374319480', tasks: ['SW-388', 'H04', 'H08'] },
    startedAt, finishedAt: null, ok: false,
    optInEnv: 'SHALL_V10_STOP_CONTROL_HELP_E2E=1',
    command: 'SHALL_V10_STOP_CONTROL_HELP_E2E=1 SHALL_V10_STOP_CONTROL_HELP_E2E_EVIDENCE=reports/evidence/v10-stop-control-help-hooks-2026-12-23.json SHALL_V10_STOP_CONTROL_HELP_E2E_SCREENSHOT_DIR=reports/screenshots node --test --test-reporter=spec apps/local-runtime/test/v10-stop-control-help-hooks.test.js',
    browser: { engine: 'chromium', headless: true, version: null, viewport: { width: 1440, height: 900 }, colorScheme: 'light' },
    runtime: { port: null, db: 'temp in-memory SQLite through all migrations', dataDirIsTemp: true, schedulerStarted: true, auth: 'gated loopback test IdP only; real Google never contacted' },
    fixture: { syntheticOnly: true, projectId: null, projectName: null, taskId: null },
    checks: [], helpOpens: [], states: [], counts: null, screenshots: [],
    diagnostics: { pageErrors: [], consoleErrors: [], httpErrors: [], stopRequests: [] },
    limits: [
      'Headless Chromium 161 viewport emulation only (1440×900, 390×844); no physical phone, native WKWebView, real screen reader or WCAG conformance claim.',
      'Temp in-memory SQLite (real migrations), temp dataDir, dynamic loopback port, loopback test IdP only, and one synthetic gated in-process prompt worker (no child process, no pid, no OS kill, no provider/network call).',
      'Reauthorization fields are filled by the test acting as the owner for the step-up dialog; no password/passkey ceremony is claimed. One 409 stale-digest response is route-emulated (labelled emulatedResponse:true) to verify inline refusal; no real cancel/emergency/resume is confirmed.',
      'Help content is the unreviewed baseline; the Stop Control contextual entries are client-only ui.stopControl.* snapshots anchored to real existing source sections (emergency-stop#what/#controls/#inflight/#recover). No docs/help source or dedicated Stop Control article was modified.',
    ],
  };
  const check = (name, pass, detail = '') => {
    evidence.checks.push({ name, pass: Boolean(pass), detail: String(detail || '').slice(0, 1800) });
    if (!pass) throw new Error(`${name}: ${String(detail).slice(0, 1200)}`);
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    let serialized = JSON.stringify(evidence, null, 2);
    for (const secret of [AUTH_CLIENT_SECRET]) if (secret && serialized.includes(secret)) serialized = serialized.split(secret).join('[redacted-test-only-secret]');
    mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${serialized}\n`);
  };

  let browser = null; let server = null; let runtime = null; let idp = null; let tempBase = null;
  let context = null; let page = null; let ownerCookie = '';
  try {
    browser = await chromium.launch({ headless: true });
    evidence.browser.version = browser.version();
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w388-stop-help-'));
    const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
    const port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER_USER], issuer: AUTH_ISSUER,
      });
    } finally {
      if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
    }
    process.env.SHALL_GOOGLE_CLIENT_ID = AUTH_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = AUTH_CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE; delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;

    const gated = createGatedWorker();
    const { createApp } = await import('../src/app.js');
    runtime = createApp({
      dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp,
      scheduler: { concurrency: 1, perProjectConcurrency: 1, pollMs: 10, leaseMs: 5000, heartbeatMs: 100, monitorMs: 10, worker: gated.worker },
    });
    await linkOwner(runtime, { subject: OWNER_USER.sub });
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    ownerCookie = await nodeSignIn(runtime.app);

    const call = (method, path, body) => runtime.app.request(`http://localhost${path}`, {
      method,
      headers: { ...(ownerCookie ? { cookie: ownerCookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    let apiRes = await call('POST', '/api/v1/projects', { name: 'W388 Stop Control help hooks synthetic project', workspaceId: runtime.bootstrap.workspaceId });
    assert.equal(apiRes.status, 201, await apiRes.clone().text());
    const projectId = (await apiRes.json()).project.id;
    apiRes = await call('POST', '/api/v1/prompts', { projectId, promptText: 'W388 synthetic prompt waiting on a gated in-process worker', mode: 'ask' });
    assert.equal(apiRes.status, 201, await apiRes.clone().text());
    const promptId = (await apiRes.json()).id;
    runtime.scheduler.start();
    await waitFor(() => gated.pending.has(promptId), { label: 'synthetic prompt claimed by the gated worker' });
    const taskId = runtime.v7StopControl.taskIdForRun({ id: promptId, attempts: 1 });
    evidence.fixture.projectId = projectId;
    evidence.fixture.projectName = 'W388 Stop Control help hooks synthetic project';
    evidence.fixture.taskId = taskId;
    evidence.fixture.gatedWorkerCallCount = gated.calls.length;

    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    page = await context.newPage();
    const stopRequests = [];
    const shot = async (name) => {
      if (!SCREENSHOT_DIR) return;
      mkdirSync(SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: join(SCREENSHOT_DIR, name) });
      evidence.screenshots.push(name);
    };
    page.on('request', (req) => {
      try {
        const u = new URL(req.url());
        if (u.pathname.includes('/api/v1/v7/stop-control/')) {
          const row = { method: req.method(), path: u.pathname };
          stopRequests.push(row);
          evidence.diagnostics.stopRequests.push(row);
        }
      } catch { /* diagnostic only */ }
    });
    page.on('console', (msg) => { if (msg.type() === 'error') evidence.diagnostics.consoleErrors.push(msg.text().slice(0, 400)); });
    page.on('pageerror', (err) => evidence.diagnostics.pageErrors.push(String(err.message || err).slice(0, 400)));
    page.on('response', (res) => { if (res.status() >= 400) evidence.diagnostics.httpErrors.push(`${res.status()} ${res.request().method()} ${res.url()}`); });

    const scrollToStop = async (selectorArg = STOP_CONTROL_SELECTOR) => {
      const apply = () => page.evaluate((targetSelector) => {
        const view = document.querySelector('#v3-view');
        const target = document.querySelector(targetSelector);
        if (view && target) {
          const previous = view.style.scrollBehavior;
          view.style.scrollBehavior = 'auto';
          for (let pass = 0; pass < 4; pass += 1) {
            const delta = target.getBoundingClientRect().top - view.getBoundingClientRect().top - 8;
            if (Math.abs(delta) <= 1) break;
            view.scrollTop += delta;
          }
          view.style.scrollBehavior = previous;
        } else if (target) target.scrollIntoView({ block: 'start' });
        window.scrollTo(0, 0);
      }, selectorArg);
      let visible = false;
      for (let attempt = 0; attempt < 8 && !visible; attempt += 1) {
        await apply();
        await sleep(100);
        visible = await page.evaluate((targetSelector) => {
          const target = document.querySelector(targetSelector);
          if (!target) return false;
          const rect = target.getBoundingClientRect();
          return rect.top >= -1 && rect.top < window.innerHeight;
        }, selectorArg);
      }
      if (!visible) throw new Error(`Stop Control target ${selectorArg} could not be scrolled into view`);
    };
    const viewState = () => page.evaluate(() => {
      const view = document.querySelector('[data-v7stop-view="1"]');
      if (!view) return null;
      return {
        display: view.getAttribute('data-v7stop-display'),
        stopped: view.getAttribute('data-v7stop-stopped'),
        label: (document.querySelector('[data-v7stop-label="1"]')?.textContent || '').trim(),
        activeBarriers: document.querySelectorAll('[data-v7stop-barrier]').length,
        hasResumeForm: Boolean(document.querySelector('[data-v7stop-resume-form="1"]')),
        previewAllowed: document.querySelector('[data-v7stop-preview="1"]')?.getAttribute('data-v7stop-preview-allowed') || null,
        digest: (document.querySelector('[data-v7stop-digest="1"]')?.textContent || '').trim(),
        canResumeTrue: Boolean(document.querySelector('[data-v7stop-can-resume="true"]')),
        blockerNotice: Boolean(document.querySelector('[data-v7stop-blockers]')),
      };
    });
    const collectStopControls = () => page.evaluate(({ rootSelector, controlSelector }) => {
      const root = document.querySelector(rootSelector);
      const shown = (el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && !el.hidden;
      };
      const labelOf = (el) => (el.getAttribute('aria-label') || el.getAttribute('title')
        || (el.labels && el.labels.length ? [...el.labels].map((l) => l.innerText || l.textContent || '').join(' ') : '')
        || el.innerText || el.getAttribute('placeholder') || '').replace(/\s+/g, ' ').trim().slice(0, 160);
      const controls = [...root.querySelectorAll(controlSelector)].filter(shown).map((el) => ({
        tag: el.tagName.toLowerCase(), id: el.id || null, type: el.getAttribute('type') || null,
        helpId: el.getAttribute('data-help-id'), helpTrigger: el.getAttribute('data-help-trigger'),
        disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true',
        label: labelOf(el), tabIndex: el.tabIndex,
      }));
      const triggers = [...root.querySelectorAll('[data-help-trigger]')].filter(shown).map((el) => ({
        helpId: el.getAttribute('data-help-trigger'), dataHelpId: el.getAttribute('data-help-id'),
        tag: el.tagName.toLowerCase(), type: el.getAttribute('type'), text: (el.textContent || '').trim().slice(0, 12),
        ariaLabel: el.getAttribute('aria-label') || '', title: el.getAttribute('title') || '',
        disabled: el.disabled === true, tabIndex: el.tabIndex,
      }));
      return { controls, triggers };
    }, { rootSelector: STOP_CONTROL_SELECTOR, controlSelector: DOM_CONTROL_SELECTOR });
    const assertStopCoverage = async (label) => {
      const snap = await collectStopControls();
      const unhooked = snap.controls.filter((c) => !c.helpId || !c.helpId.startsWith('ui.stopControl.'));
      check(`coverage.${label}.all-visible-controls-self-hooked`, unhooked.length === 0, JSON.stringify(unhooked));
      const badLabels = snap.controls.filter((c) => !c.label);
      check(`coverage.${label}.controls-labelled`, badLabels.length === 0, JSON.stringify(badLabels));
      const badTriggers = snap.triggers.filter((t) => t.tag !== 'button' || t.type !== 'button' || t.text !== '?' || t.helpId !== t.dataHelpId || !t.ariaLabel || !t.title || t.tabIndex < 0);
      check(`coverage.${label}.triggers-valid-readonly-buttons`, badTriggers.length === 0, JSON.stringify(badTriggers));
      return snap;
    };
    const visibleStopTriggerIds = async () => page.evaluate((rootSelector) => {
      const root = document.querySelector(rootSelector);
      const shown = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && !el.hidden; };
      return [...new Set([...root.querySelectorAll('[data-help-trigger]')].filter(shown).map((el) => el.getAttribute('data-help-trigger')))];
    }, STOP_CONTROL_SELECTOR);
    const openHelpByTriggerId = async (helpId, { locale = 'en', writeEvidence = true } = {}) => {
      const entry = STOP_ENTRIES[helpId];
      assert.ok(entry, `expected a Stop Control entry for ${helpId}`);
      const before = stopRequests.length;
      const beforeRevision = runtime.v7StopControl.status().revision;
      let clicked = false;
      for (let attempt = 0; attempt < 30 && !clicked; attempt += 1) {
        clicked = await page.evaluate((id) => {
          const shown = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && !el.hidden; };
          const el = [...document.querySelectorAll('[data-help-trigger]')].find((candidate) => candidate.getAttribute('data-help-trigger') === id && shown(candidate));
          if (!el) return false;
          el.click();
          return true;
        }, helpId);
        // A 15 s V7 repaint can briefly re-render the settings body before the
        // 40 ms hook sweep re-injects its triggers; wait for that sweep rather
        // than treating the transient absence as a missing hook.
        if (!clicked) await sleep(50);
      }
      check(`help.${helpId}.${locale}.visible-trigger`, clicked, `visible trigger exists for ${helpId}`);
      await page.waitForSelector('#v3-help-center:not([hidden]) [data-help-context-id]', { state: 'visible', timeout: 10000 });
      await sleep(80);
      const info = await page.evaluate(() => ({
        id: document.querySelector('#v3-help-center .help-context')?.getAttribute('data-help-context-id') || null,
        title: (document.querySelector('#help-context-title')?.innerText || '').trim(),
        answer: (document.querySelector('.help-context-answer')?.innerText || '').trim(),
        ref: (document.querySelector('.help-context-ref code')?.innerText || '').trim(),
        focusId: document.activeElement?.id || null,
        helpOpen: Boolean(document.querySelector('#v3-help-center:not([hidden]) [data-help-dialog]')),
      }));
      check(`help.${helpId}.${locale}.context-resolves`, info.id === helpId && info.helpOpen, JSON.stringify(info));
      check(`help.${helpId}.${locale}.localized-title-and-answer`, info.title === entry[locale].title && info.answer.length > 20 && info.ref === `${entry.slug}#${entry.anchor}`, JSON.stringify({ title: info.title, ref: info.ref, answer: info.answer.slice(0, 120) }));
      check(`help.${helpId}.${locale}.focus-on-context-title`, info.focusId === 'help-context-title', JSON.stringify({ focusId: info.focusId }));
      const afterRequests = stopRequests.length;
      const afterRevision = runtime.v7StopControl.status().revision;
      check(`help.${helpId}.${locale}.no-stop-request-or-mutation`, afterRequests === before && afterRevision === beforeRevision, JSON.stringify({ before, afterRequests, beforeRevision, afterRevision }));
      if (writeEvidence) evidence.helpOpens.push({ helpId, locale, title: info.title, ref: info.ref });
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => { const h = document.getElementById('v3-help-center'); return !h || h.hidden; }, null, { timeout: 10000 });
      await sleep(60);
      return info;
    };
    const openAllVisibleStopTriggers = async (label) => {
      const ids = await visibleStopTriggerIds();
      for (const id of ids) await openHelpByTriggerId(id, { writeEvidence: true });
      evidence.states.push({ step: `help-loop.${label}`, ids: ids.slice() });
      return ids;
    };
    const activeElementInfo = () => page.evaluate(() => {
      const a = document.activeElement;
      const cs = a ? getComputedStyle(a) : null;
      return {
        id: a?.id || null, tag: a?.tagName || null, isBody: a === document.body,
        helpTrigger: a?.getAttribute?.('data-help-trigger') || null,
        insideStop: Boolean(a?.closest?.('[data-v7-section="stop-control"]')),
        insideAlert: Boolean(a?.closest?.('[role="alert"]')),
        insideModal: Boolean(a?.closest?.('#v3-modal-box')),
        outlineStyle: cs?.outlineStyle || null, outlineWidth: cs?.outlineWidth || null,
      };
    });
    const errorState = (key) => page.evaluate((k) => {
      const el = document.querySelector(`[data-v7stop-error="${k}"]`);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const a = document.activeElement;
      return {
        role: el.getAttribute('role'), status: el.getAttribute('data-v7stop-error-status'), code: el.getAttribute('data-v7stop-error-code'),
        text: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 900),
        activeId: a?.id || null, activeTag: a?.tagName || null, activeInsideAlert: Boolean(a?.closest?.('[role="alert"]')),
        inViewport: r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth,
        rectTop: Math.round(r.top),
      };
    }, key);
    const waitStopHook = (id) => page.waitForFunction((wanted) => {
      const shown = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && !el.hidden; };
      return [...document.querySelectorAll('[data-help-trigger]')].some((el) => el.getAttribute('data-help-trigger') === wanted && shown(el));
    }, id, { timeout: 10000 });

    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('[data-auth-action="signin"]').click();
    await page.waitForFunction(() => {
      const u = new URL(location.href);
      return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
    }, null, { timeout: 30000 });
    await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });
    await settleNetwork(page);

    // w392 Medium regression probe: at 390px the >=24px Goal button must also
    // remain inside the composer row and be the unobscured topmost target.
    await page.waitForSelector('#v3-goal-button', { state: 'visible', timeout: 15000 });
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(300);
    const goalButton = await page.evaluate(() => {
      const el = document.querySelector('#v3-goal-button');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const bar = el.closest('.composer-bar');
      const barRect = bar ? bar.getBoundingClientRect() : null;
      const leftRect = el.parentElement ? el.parentElement.getBoundingClientRect() : null;
      const cy = Math.min(window.innerHeight - 1, r.top + r.height / 2);
      const samples = [];
      for (let x = Math.max(1, r.left + 2); x < Math.min(window.innerWidth - 1, r.right); x += 4) {
        const hit = document.elementFromPoint(x, cy);
        samples.push({ x: Math.round(x * 10) / 10, topId: hit?.id || null, topClass: hit ? String(hit.className || '').slice(0, 50) : null, isGoal: hit === el });
      }
      return {
        rect: { left: Math.round(r.left * 10) / 10, right: Math.round(r.right * 10) / 10, top: Math.round(r.top * 10) / 10, width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10 },
        innerWidth: window.innerWidth,
        withinViewport: r.left >= 0 && r.right <= window.innerWidth + 1,
        parentRight: leftRect ? Math.round(leftRect.right * 10) / 10 : null,
        composerBarRight: barRect ? Math.round(barRect.right * 10) / 10 : null,
        withinComposerRow: barRect ? r.right <= barRect.right + 1 : false,
        targetAtLeast24: r.width >= 24 && r.height >= 24,
        docNoOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
        inViewportSamples: samples.length,
        unobscuredInViewportSamples: samples.filter((s) => s.isGoal).length,
        samples,
      };
    });
    evidence.goalButton = goalButton;
    check('w392-goal-button.390-within-viewport-and-composer', Boolean(goalButton) && goalButton.withinViewport && goalButton.withinComposerRow && goalButton.targetAtLeast24 && goalButton.docNoOverflow && goalButton.inViewportSamples > 0 && goalButton.unobscuredInViewportSamples === goalButton.inViewportSamples, JSON.stringify(goalButton));
    await shot('v10-stop-control-help-10-goal-button-390.png');
    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(200);

    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
    await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('[data-settings-card="v7-controls"]', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('#v3-settings-v7-body [data-v7stop-refresh]', { state: 'attached', timeout: 30000 });
    await page.locator('#v3-settings-search').fill('v7 controls');
    await page.waitForFunction(() => { const card = document.querySelector('[data-settings-card="v7-controls"]'); return card && !card.hasAttribute('hidden'); }, null, { timeout: 10000 });
    await page.locator('#v3-settings-search-clear').click();
    await page.locator('[data-v7-settings-nav="v7-controls"]').click();
    await page.waitForFunction(() => { const b = document.querySelector('#v3-settings-v7-body [data-v7-refresh]'); return Boolean(b) && !b.disabled; }, null, { timeout: 30000 });
    await settleNetwork(page);
    await sleep(150);

    // 1. On-demand + the single visible pre-read control and its hook.
    check('on-demand.zero-stop-requests-before-read', stopRequests.length === 0, JSON.stringify(stopRequests));
    await page.waitForFunction(() => {
      const b = document.getElementById('v7stop-refresh-btn');
      const q = b && b.nextElementSibling;
      return Boolean(b && q && b.getAttribute('data-help-id') === 'ui.stopControl.refresh' && q.getAttribute('data-help-trigger') === 'ui.stopControl.refresh');
    }, null, { timeout: 10000 });
    const preRead = await collectStopControls();
    check('on-demand.pre-read-only-status-and-help-controls', preRead.controls.length === 2 && preRead.controls.some((c) => c.id === 'v7stop-refresh-btn') && preRead.triggers.length === 1, JSON.stringify(preRead.controls));
    await scrollToStop();
    await shot('v10-stop-control-help-01-initial-on-demand.png');
    await openHelpByTriggerId('ui.stopControl.refresh');

    const readP = page.waitForResponse((r) => r.url().includes('/api/v1/v7/stop-control/status') && r.request().method() === 'GET');
    await page.locator('#v7stop-refresh-btn').click();
    const readR = await readP;
    check('on-demand.read-is-get-status', readR.status() === 200, `status ${readR.status()}`);
    await page.waitForSelector('[data-v7stop-view="1"]', { state: 'visible', timeout: 20000 });
    await page.waitForFunction(() => document.activeElement?.id === 'v7stop-refresh-btn', null, { timeout: 8000 });
    await sleep(150);
    let state = await viewState();
    check('status.initial-active-honest', state.display === 'active' && state.stopped === 'false' && state.label === 'Active', JSON.stringify(state));
    check('focus.status-read-restored-to-refresh', (await activeElementInfo()).id === 'v7stop-refresh-btn', JSON.stringify(await activeElementInfo()));
    await waitStopHook('ui.stopControl.kinds');
    await assertStopCoverage('initial-active');
    const initialTriggerIds = await openAllVisibleStopTriggers('initial-active');
    for (const needed of ['ui.stopControl.status', 'ui.stopControl.refresh', 'ui.stopControl.kinds', 'ui.stopControl.request.scope', 'ui.stopControl.request', 'ui.stopControl.sweep', 'ui.stopControl.acks', 'ui.stopControl.effects', 'ui.stopControl.ack.submit', 'ui.stopControl.outcome', 'ui.stopControl.effect.submit', 'ui.stopControl.reconcile.evidence', 'ui.stopControl.reconcile.submit']) {
      check(`coverage.initial-active.includes.${needed}`, initialTriggerIds.includes(needed), JSON.stringify(initialTriggerIds));
    }

    // 2. Keyboard opens Help from a real contextual ? and Escape returns focus.
    await page.locator('#v7stop-kind').focus();
    await page.keyboard.press('Tab');
    let active = await activeElementInfo();
    check('keyboard.tab-reaches-help-trigger', active.helpTrigger === 'ui.stopControl.kinds', JSON.stringify(active));
    const kbBefore = stopRequests.length;
    const kbRevision = runtime.v7StopControl.status().revision;
    await page.keyboard.press('Enter');
    await page.waitForSelector('#v3-help-center:not([hidden]) [data-help-context-id]', { state: 'visible', timeout: 10000 });
    await sleep(80);
    const kbOpen = await page.evaluate(() => ({ id: document.querySelector('#v3-help-center .help-context')?.getAttribute('data-help-context-id'), focusId: document.activeElement?.id || null }));
    check('keyboard.enter-opens-contextual-help', kbOpen.id === 'ui.stopControl.kinds' && kbOpen.focusId === 'help-context-title', JSON.stringify(kbOpen));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => { const h = document.getElementById('v3-help-center'); return !h || h.hidden; }, null, { timeout: 10000 });
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-help-trigger') === 'ui.stopControl.kinds', null, { timeout: 6000 });
    check('keyboard.escape-returns-focus-to-help-trigger', (await activeElementInfo()).helpTrigger === 'ui.stopControl.kinds', JSON.stringify(await activeElementInfo()));
    check('keyboard.help-is-read-only', stopRequests.length === kbBefore && runtime.v7StopControl.status().revision === kbRevision, JSON.stringify({ stopRequests, rev: runtime.v7StopControl.status().revision }));

    // 3. Real 400: role=alert summary is focused, visible, and described by the form.
    await page.selectOption('#v7stop-scope-type', 'project');
    await page.fill('#v7stop-scope-id', 'w388'.repeat(63));
    await page.fill('#v7stop-reason', 'W388 synthetic 400 validation probe');
    const p400 = page.waitForResponse((r) => r.url().endsWith('/api/v1/v7/stop-control/request') && r.request().method() === 'POST');
    await page.locator('#v7stop-request-btn').click();
    const r400 = await p400;
    const b400 = await r400.json().catch(() => ({}));
    await page.waitForSelector('[data-v7stop-error="action"]', { state: 'visible', timeout: 10000 });
    await sleep(150);
    const e400 = await errorState('action');
    check('server-400.real-status', r400.status() === 400 && b400.code === 'stop/invalid-scope', JSON.stringify({ status: r400.status(), code: b400.code }));
    check('server-400.alert-focused-in-viewport-and-described', e400?.role === 'alert' && e400.activeInsideAlert && e400.inViewport && e400.activeId === null, JSON.stringify(e400));
    check('server-400.alert-code-visible', e400?.code === 'stop/invalid-scope' && e400.text.includes('stop/invalid-scope'), String(e400?.text).slice(0, 300));
    check('server-400.view-not-optimistic', (await viewState()).display === 'active' && (await viewState()).stopped === 'false', JSON.stringify(await viewState()));
    const described400 = await page.evaluate(() => document.getElementById('v7stop-request-btn')?.getAttribute('aria-describedby') || '');
    check('server-400.field-described-by-feedback', described400.includes('v7stop-action-feedback'), described400);
    await page.selectOption('#v7stop-scope-type', 'global');

    // 4. Real pause via the UI (201); focus must land on the request opener.
    await page.selectOption('#v7stop-kind', 'pause');
    await page.fill('#v7stop-reason', 'W388 synthetic pause for help hooks');
    await page.fill('#v7stop-deadline', '30000');
    const pPause = page.waitForResponse((r) => r.url().endsWith('/api/v1/v7/stop-control/request') && r.request().method() === 'POST');
    await page.locator('#v7stop-request-btn').click();
    const rPause = await pPause;
    check('pause.request-201', rPause.status() === 201, `status ${rPause.status()}`);
    await page.waitForFunction(() => document.querySelector('[data-v7stop-view="1"]')?.getAttribute('data-v7stop-display') === 'paused', null, { timeout: 20000 });
    await page.waitForFunction(() => document.activeElement?.id === 'v7stop-request-btn', null, { timeout: 8000 });
    await sleep(120);
    check('focus.pause-success-restored-to-request', (await activeElementInfo()).id === 'v7stop-request-btn', JSON.stringify(await activeElementInfo()));
    state = await viewState();
    check('pause.view-paused-not-stopped', state.display === 'paused' && state.stopped === 'false' && state.label === 'Paused', JSON.stringify(state));
    await assertStopCoverage('paused');
    await scrollToStop();
    await shot('v10-stop-control-help-02-paused-hooks.png');

    // 5. An unknown effect blocks pause preview; preview/blocked ? answers are valid.
    apiRes = await call('POST', '/api/v1/v7/stop-control/effect', { effectId: 'eff-w388-unknown-1', taskId, classification: 'unknown', label: 'W388 synthetic unknown write receipt' });
    check('blocked-preview.seed-unknown-effect', apiRes.status === 200, `effect status ${apiRes.status}`);
    const pRefresh1 = page.waitForResponse((r) => r.url().includes('/api/v1/v7/stop-control/status') && r.request().method() === 'GET');
    await page.locator('#v7stop-refresh-btn').click();
    await pRefresh1;
    await page.waitForSelector('[data-v7stop-blockers]', { state: 'visible', timeout: 15000 });
    await page.waitForFunction(() => document.activeElement?.id === 'v7stop-refresh-btn', null, { timeout: 8000 });
    await waitStopHook('ui.stopControl.resume.blocked');
    await waitStopHook('ui.stopControl.preview');
    state = await viewState();
    check('blocked-preview.can-resume-false', state.blockerNotice === true && state.canResumeTrue === false, JSON.stringify(state));
    await assertStopCoverage('blocked-before-preview');
    await page.locator('#v7stop-preview-btn').click();
    await page.waitForFunction(() => document.querySelector('[data-v7stop-preview="1"]')?.getAttribute('data-v7stop-preview-allowed') === 'false', null, { timeout: 15000 });
    await page.waitForFunction(() => document.querySelector('[data-v7stop-resume-unavailable]')?.nextElementSibling?.getAttribute('data-help-trigger') === 'ui.stopControl.resume.blocked', null, { timeout: 8000 });
    await waitStopHook('ui.stopControl.preview.result');
    state = await viewState();
    check('blocked-preview.allowed-false-no-resume-form', state.previewAllowed === 'false' && state.hasResumeForm === false, JSON.stringify(state));
    await assertStopCoverage('blocked-preview');
    const blockedHelp = await openHelpByTriggerId('ui.stopControl.resume.blocked');
    check('blocked-preview.help-explains-blockers', /blocked|blockers|unresolved/i.test(blockedHelp.answer), blockedHelp.answer);
    await openHelpByTriggerId('ui.stopControl.preview.result');
    await openHelpByTriggerId('ui.stopControl.effects');
    await openHelpByTriggerId('ui.stopControl.acks');
    await openHelpByTriggerId('ui.stopControl.sweep');
    await scrollToStop('[data-v7stop-preview="1"]');
    await shot('v10-stop-control-help-03-blocked-preview.png');

    // 6. Reconcile with real evidence, then get an allowed preview and the reauth form.
    await page.fill('#v7stop-effect-id', 'eff-w388-unknown-1');
    await page.selectOption('#v7stop-reconcile-outcome', 'not_applied');
    await page.fill('#v7stop-evidence', 'W388 synthetic: provider dashboard shows no write for eff-w388-unknown-1.');
    const pRec = page.waitForResponse((r) => r.url().endsWith('/api/v1/v7/stop-control/reconcile') && r.request().method() === 'POST');
    await page.locator('#v7stop-reconcile-btn').click();
    check('reconcile.request-200', (await pRec).status() === 200, 'reconcile response');
    await page.waitForFunction(() => Boolean(document.querySelector('[data-v7stop-can-resume="true"]')) && !document.querySelector('[data-v7stop-preview="1"]'), null, { timeout: 15000 });
    await page.waitForFunction(() => document.activeElement?.id === 'v7stop-reconcile-btn', null, { timeout: 8000 });
    await sleep(100);
    const pPrev = page.waitForResponse((r) => r.url().endsWith('/api/v1/v7/stop-control/preview-resume') && r.request().method() === 'POST');
    await page.locator('#v7stop-preview-btn').click();
    check('preview.request-200', (await pPrev).status() === 200, 'preview response');
    await page.waitForFunction(() => document.querySelector('[data-v7stop-preview="1"]')?.getAttribute('data-v7stop-preview-allowed') === 'true' && Boolean(document.querySelector('[data-v7stop-resume-form="1"]')), null, { timeout: 15000 });
    await sleep(120);
    await waitStopHook('ui.stopControl.reauth.fields');
    await assertStopCoverage('allowed-preview');
    state = await viewState();
    check('allowed-preview.preview-and-form', state.previewAllowed === 'true' && state.hasResumeForm === true && /^[0-9a-f]{64}$/.test(state.digest), JSON.stringify({ allowed: state.previewAllowed, form: state.hasResumeForm, digestLength: state.digest.length }));
    const constA11y = await page.evaluate(() => {
      const root = document.querySelector('[data-v7-section="stop-control"]');
      const body = document.getElementById('v3-settings-v7-body');
      const requiredIds = ['v7stop-reauth-id', 'v7stop-reauth-granted', 'v7stop-reauth-expires', 'v7stop-reauth-digest'];
      return {
        v7BodyAriaLive: body?.getAttribute('aria-live') || null,
        subheads: [...root.querySelectorAll('.v7-subhead')].map((el) => ({ tag: el.tagName, text: (el.innerText || '').slice(0, 60) })),
        required: requiredIds.map((id) => ({ id, ariaRequired: document.getElementById(id)?.getAttribute('aria-required'), describedby: document.getElementById(id)?.getAttribute('aria-describedby') || '' })),
        checkbox: { ariaRequired: document.getElementById('v7stop-resume-confirm')?.getAttribute('aria-required'), describedby: document.getElementById('v7stop-resume-confirm')?.getAttribute('aria-describedby') || '' },
        resumeHeading: document.querySelector('[data-v7stop-resume-form="1"] > h5')?.id || null,
        resumeAriaLabelledBy: document.querySelector('[data-v7stop-resume-form="1"]')?.getAttribute('aria-labelledby') || null,
        impactId: document.getElementById('v7stop-resume-impact') ? true : false,
      };
    });
    check('low-a11y.no-broad-v7-live-region', constA11y.v7BodyAriaLive === null, JSON.stringify({ ariaLive: constA11y.v7BodyAriaLive }));
    check('low-a11y.all-stop-subheads-are-real-headings', constA11y.subheads.length > 0 && constA11y.subheads.every((s) => /^H[1-6]$/.test(s.tag)), JSON.stringify(constA11y.subheads));
    check('low-a11y.reauth-required-programmatic', constA11y.required.every((f) => f.ariaRequired === 'true') && constA11y.checkbox.ariaRequired === 'true', JSON.stringify(constA11y.required));
    check('low-a11y.reauth-described-by-impact', constA11y.required.every((f) => f.describedby.includes('v7stop-resume-impact')) && constA11y.checkbox.describedby.includes('v7stop-resume-impact'), JSON.stringify({ required: constA11y.required, checkbox: constA11y.checkbox }));
    check('low-a11y.resume-form-labelled-by-h5', constA11y.resumeHeading === 'v7stop-resume-title' && constA11y.resumeAriaLabelledBy === 'v7stop-resume-title' && constA11y.impactId, JSON.stringify(constA11y));

    await openAllVisibleStopTriggers('allowed-preview');
    await scrollToStop('[data-v7stop-resume-form="1"]');
    await shot('v10-stop-control-help-04-allowed-preview-hooks.png');
    const previewDigest = state.digest;
    const revBeforeReauth = runtime.v7StopControl.status().revision;

    // 7. A delayed status read disables the real controls: their ? must retune
    // to the .disabled entry (read-only), then retune back when the read ends.
    let delayReads = true;
    const delayedRoute = async (route) => {
      if (delayReads && route.request().method() === 'GET') { delayReads = false; await sleep(3000); }
      return route.continue();
    };
    await page.route('**/api/v1/v7/stop-control/status', delayedRoute);
    const pDelayed = page.waitForResponse((r) => r.url().includes('/api/v1/v7/stop-control/status') && r.request().method() === 'GET').catch((error) => ({ status: () => 0, delayedError: error }));
    await page.evaluate(() => {
      window.__w388DisabledTrace = [];
      let last = '';
      const take = () => {
        const b = document.getElementById('v7stop-sweep-btn');
        const r = document.getElementById('v7stop-refresh-btn');
        const row = {
          t: Date.now(), sweepDisabled: b?.disabled === true, sweepHelpId: b?.getAttribute('data-help-id') || null,
          sweepTrigger: b?.nextElementSibling?.getAttribute('data-help-trigger') || null,
          refreshDisabled: r?.disabled === true, refreshHelpId: r?.getAttribute('data-help-id') || null,
          loading: Boolean(document.querySelector('[data-v7stop-loading="1"]')),
        };
        const key = JSON.stringify(row).replace(/"t":\d+,/, '');
        if (key !== last) { last = key; window.__w388DisabledTrace.push(row); }
      };
      take();
      window.__w388TraceTimer = setInterval(take, 25);
    });
    await page.locator('#v7stop-refresh-btn').click();
    await sleep(350);
    const disabledTrace = await page.evaluate(() => window.__w388DisabledTrace.slice(-20));
    const disabledSeen = disabledTrace.find((row) => row.refreshDisabled && row.refreshHelpId === 'ui.stopControl.refresh.disabled') || null;
    check('disabled-state.delayed-read-really-disabled-controls', Boolean(disabledSeen), JSON.stringify(disabledTrace));
    const disabledSnap = await collectStopControls();
    const disabledUnhooked = disabledSnap.controls.filter((c) => c.disabled && (!c.helpId || !c.helpId.endsWith('.disabled')));
    check('disabled-state.every-disabled-stop-control-maps-to-disabled-help', disabledSnap.controls.some((c) => c.disabled) && disabledUnhooked.length === 0, JSON.stringify(disabledUnhooked));
    const disabledKinds = [...new Set(disabledSnap.controls.filter((c) => c.disabled).map((c) => c.helpId))];
    check('disabled-state.disabled-variants-include-refresh-request-reconcile-ack-kind', ['ui.stopControl.refresh.disabled', 'ui.stopControl.request.disabled', 'ui.stopControl.reconcile.submit.disabled', 'ui.stopControl.ack.submit.disabled', 'ui.stopControl.kinds.disabled'].every((id) => disabledKinds.includes(id)), JSON.stringify(disabledKinds));
    const disabledTriggerOk = disabledSnap.triggers.some((t) => t.helpId === 'ui.stopControl.refresh.disabled');
    check('disabled-state.trigger-retuned-to-disabled', disabledTriggerOk, JSON.stringify(disabledSnap.triggers.filter((t) => t.helpId.endsWith('.disabled')).map((t) => t.helpId)));
    const disabledHelp = await openHelpByTriggerId('ui.stopControl.request.disabled');
    check('disabled-state.help-explains-disabled', /disabled/i.test(disabledHelp.answer), disabledHelp.answer);
    const delayedR = await pDelayed;
    check('disabled-state.delayed-read-200', delayedR.status() === 200, `status ${delayedR.status()}`);
    await page.waitForFunction(() => document.querySelector('#v7stop-request-btn')?.getAttribute('data-help-id') === 'ui.stopControl.request' && document.querySelector('#v7stop-refresh-btn')?.getAttribute('data-help-id') === 'ui.stopControl.refresh', null, { timeout: 8000 });
    await sleep(120);
    await page.unroute('**/api/v1/v7/stop-control/status', delayedRoute);
    await page.waitForFunction(() => document.activeElement?.id === 'v7stop-refresh-btn', null, { timeout: 8000 });
    await assertStopCoverage('allowed-after-disabled-round-trip');
    check('disabled-state.same-revision-form-survived', runtime.v7StopControl.status().revision === revBeforeReauth && (await viewState()).hasResumeForm === true, JSON.stringify({ rev: runtime.v7StopControl.status().revision, before: revBeforeReauth }));

    // 8. Resume step-up: exact opened dialog, focused inline refusal on 409, no action from Help.
    const times = await page.evaluate(() => {
      const pad = (n) => String(n).padStart(2, '0');
      const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
      const now = new Date();
      return { granted: fmt(now), expires: fmt(new Date(now.getTime() + 10 * 60 * 1000)) };
    });
    await page.fill('#v7stop-reauth-id', 'w388-help-reauth-1');
    await page.fill('#v7stop-reauth-granted', times.granted);
    await page.fill('#v7stop-reauth-expires', times.expires);
    await page.fill('#v7stop-reauth-digest', previewDigest);
    await page.check('#v7stop-resume-confirm');
    await page.locator('#v7stop-resume-btn').click();
    await page.waitForSelector('[data-v7stop-dialog="resume"]', { state: 'visible', timeout: 10000 });
    await page.waitForFunction(() => document.getElementById('v7stop-dialog-confirm')?.getAttribute('data-help-id') === 'ui.stopControl.dialog.resume.confirm', null, { timeout: 5000 });
    const dialogHooks = await page.evaluate(() => ({
      confirm: document.getElementById('v7stop-dialog-confirm')?.getAttribute('data-help-id'),
      confirmTrigger: document.getElementById('v7stop-dialog-confirm')?.nextElementSibling?.getAttribute('data-help-trigger'),
      cancel: document.getElementById('v7stop-dialog-cancel')?.getAttribute('data-help-id'),
      unhooked: [...document.querySelectorAll('#v3-modal-box button:not([disabled])')].filter((el) => !el.getAttribute('data-help-id')).map((el) => el.id || el.textContent),
    }));
    check('dialog.resume.hooks-present', dialogHooks.confirm === 'ui.stopControl.dialog.resume.confirm' && dialogHooks.confirmTrigger === 'ui.stopControl.dialog.resume.confirm' && dialogHooks.cancel === 'ui.stopControl.dialog.cancel' && dialogHooks.unhooked.length === 0, JSON.stringify(dialogHooks));
    const dlgHelp = await openHelpByTriggerId('ui.stopControl.dialog.resume.confirm');
    check('dialog.resume.help-honest', /never restarts cancelled work/i.test(dlgHelp.answer), dlgHelp.answer);
    check('dialog.resume.stays-open-after-help', (await page.locator('[data-v7stop-dialog="resume"]').count()) === 1 && (await page.locator('#v3-modal').isVisible()) && runtime.v7StopControl.status().revision === revBeforeReauth, 'dialog open, ledger unchanged');
    await shot('v10-stop-control-help-05-resume-dialog.png');

    let emulateStale = true;
    const staleRoute = async (route) => {
      if (emulateStale && route.request().method() === 'POST') {
        emulateStale = false;
        return route.fulfill({
          status: 409, contentType: 'application/json',
          body: JSON.stringify({ error: 'reauthorization digest does not match the current preview (W388 synthetic refusal)', code: 'stop/reauthorization-stale', details: { expected: 'w388-emulated', actual: previewDigest } }),
        });
      }
      return route.continue();
    };
    await page.route('**/api/v1/v7/stop-control/resume', staleRoute);
    const pStale = page.waitForResponse((r) => r.url().endsWith('/api/v1/v7/stop-control/resume') && r.request().method() === 'POST');
    await page.locator('#v7stop-dialog-confirm').click();
    const rStale = await pStale;
    check('dialog.refusal.emulated-409', rStale.status() === 409, `status ${rStale.status()}`);
    await page.waitForSelector('#v3-modal-box [data-v7stop-dialog-error="1"] [role="alert"]', { state: 'visible', timeout: 10000 });
    await sleep(150);
    const refusal = await page.evaluate(() => {
      const modal = document.querySelector('#v3-modal');
      const box = document.querySelector('#v3-modal-box');
      const alertEl = box?.querySelector('[data-v7stop-dialog-error="1"] [role="alert"]');
      const a = document.activeElement;
      const ar = alertEl?.getBoundingClientRect();
      return {
        modalOpen: Boolean(modal && !modal.hidden && box?.querySelector('[data-v7stop-dialog="resume"]')),
        alertRole: alertEl?.getAttribute('role') || null,
        alertStatus: alertEl?.getAttribute('data-v7stop-error-status') || null,
        alertCode: alertEl?.getAttribute('data-v7stop-error-code') || null,
        alertText: (alertEl?.innerText || '').replace(/\s+/g, ' ').slice(0, 500),
        alertInsideAriaHidden: Boolean(alertEl?.closest('[aria-hidden="true"]')),
        alertInsideInert: Boolean(alertEl?.closest('[inert]')),
        alertInViewport: ar ? ar.bottom > 0 && ar.top < window.innerHeight : false,
        activeTag: a?.tagName || null, activeId: a?.id || null, activeInsideModal: Boolean(a?.closest?.('#v3-modal-box')),
        activeInsideAlert: Boolean(a?.closest?.('[role="alert"]')),
        boxDescribedby: box?.getAttribute('aria-describedby') || '',
        confirmStillOpen: Boolean(box?.querySelector('#v7stop-dialog-confirm')),
      };
    });
    check('dialog.refusal.inline-role-alert-visible', refusal.modalOpen && refusal.alertRole === 'alert' && refusal.alertStatus === '409' && refusal.alertCode === 'stop/reauthorization-stale' && refusal.alertInViewport, JSON.stringify(refusal));
    check('dialog.refusal.not-in-inert-background', refusal.alertInsideAriaHidden === false && refusal.alertInsideInert === false, JSON.stringify(refusal));
    check('dialog.refusal.focus-on-inline-alert', refusal.activeInsideModal && refusal.activeInsideAlert && refusal.activeId === null, JSON.stringify(refusal));
    check('dialog.refusal.described-by-and-code-visible', refusal.boxDescribedby.includes('v7stop-dialog-feedback') && refusal.alertText.includes('stop/reauthorization-stale') && refusal.confirmStillOpen, JSON.stringify(refusal));
    check('dialog.refusal.no-ledger-change', runtime.v7StopControl.status().revision === revBeforeReauth, `revision ${runtime.v7StopControl.status().revision}`);
    await shot('v10-stop-control-help-06-modal-refusal.png');
    await page.unroute('**/api/v1/v7/stop-control/resume', staleRoute);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#v3-modal').hidden === true, null, { timeout: 10000 });
    await sleep(150);
    const afterRefusalEscape = await page.evaluate(() => {
      const err = document.querySelector('[data-v7stop-error="action"]');
      return { sectionAlertRole: err?.getAttribute('role') || null, sectionAlertCode: err?.getAttribute('data-v7stop-error-code') || null, helpClosed: Boolean(document.getElementById('v3-help-center')?.hidden ?? true) };
    });
    check('dialog.refusal.section-alert-available-after-cancel', afterRefusalEscape.sectionAlertRole === 'alert' && afterRefusalEscape.sectionAlertCode === 'stop/reauthorization-stale', JSON.stringify(afterRefusalEscape));

    // 9. Cancel and emergency step-up hooks: hook opens Help only, never confirms.
    await page.selectOption('#v7stop-kind', 'cancel');
    await sleep(100);
    const cancelPostsBefore = stopRequests.filter((r) => r.method === 'POST').length;
    await page.locator('#v7stop-request-btn').click();
    await page.waitForSelector('[data-v7stop-dialog="request"]', { state: 'visible', timeout: 10000 });
    await page.waitForFunction(() => document.getElementById('v7stop-dialog-confirm')?.getAttribute('data-help-id') === 'ui.stopControl.dialog.cancel.confirm', null, { timeout: 5000 });
    const cancelDialog = await page.evaluate(() => ({
      confirm: document.getElementById('v7stop-dialog-confirm')?.getAttribute('data-help-id'),
      cancel: document.getElementById('v7stop-dialog-cancel')?.getAttribute('data-help-id'),
      unhooked: [...document.querySelectorAll('#v3-modal-box button:not([disabled])')].filter((el) => !el.getAttribute('data-help-id')).length,
    }));
    check('dialog.cancel.hooks-present', cancelDialog.confirm === 'ui.stopControl.dialog.cancel.confirm' && cancelDialog.cancel === 'ui.stopControl.dialog.cancel' && cancelDialog.unhooked === 0, JSON.stringify(cancelDialog));
    const cancelHelp = await openHelpByTriggerId('ui.stopControl.dialog.cancel.confirm');
    check('dialog.cancel.help-explains-cancel', /cancel/i.test(cancelHelp.answer) && /cooperative/i.test(cancelHelp.answer), cancelHelp.answer);
    check('dialog.cancel.help-does-not-confirm', (await page.locator('[data-v7stop-dialog="request"]').count()) === 1 && stopRequests.filter((r) => r.method === 'POST').length === cancelPostsBefore, JSON.stringify(stopRequests.slice(-5)));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#v3-modal').hidden === true, null, { timeout: 10000 });
    await sleep(100);
    check('dialog.cancel.escape-sent-nothing', stopRequests.filter((r) => r.method === 'POST').length === cancelPostsBefore, JSON.stringify(stopRequests.slice(-5)));

    await page.selectOption('#v7stop-kind', 'emergency');
    await page.waitForFunction(() => document.querySelector('#v7stop-scope-type')?.disabled === true && document.querySelector('#v7stop-scope-type')?.getAttribute('data-help-id') === 'ui.stopControl.request.scope.disabled', null, { timeout: 6000 });
    await page.waitForFunction(() => document.querySelector('#v7stop-scope-id')?.getAttribute('data-help-id') === 'ui.stopControl.request.scope.disabled', null, { timeout: 6000 });
    await sleep(100);
    const emergencyPostsBefore = stopRequests.filter((r) => r.method === 'POST').length;
    const emRev = runtime.v7StopControl.status().revision;
    await page.locator('#v7stop-request-btn').click();
    await page.waitForSelector('[data-v7stop-dialog="request"]', { state: 'visible', timeout: 10000 });
    await page.waitForFunction(() => document.getElementById('v7stop-dialog-confirm')?.getAttribute('data-help-id') === 'ui.stopControl.dialog.emergency.confirm', null, { timeout: 5000 });
    const emergencyDialog = await page.evaluate(() => ({
      confirm: document.getElementById('v7stop-dialog-confirm')?.getAttribute('data-help-id'),
      confirmTrigger: document.getElementById('v7stop-dialog-confirm')?.nextElementSibling?.getAttribute('data-help-trigger'),
    }));
    check('dialog.emergency.hooks-present', emergencyDialog.confirm === 'ui.stopControl.dialog.emergency.confirm' && emergencyDialog.confirmTrigger === 'ui.stopControl.dialog.emergency.confirm', JSON.stringify(emergencyDialog));
    const emergencyHelp = await openHelpByTriggerId('ui.stopControl.dialog.emergency.confirm');
    check('dialog.emergency.help-honest', /global/i.test(emergencyHelp.answer) && /emergency stop/i.test(emergencyHelp.answer) && /no OS process/i.test(emergencyHelp.answer), emergencyHelp.answer);
    check('dialog.emergency.help-does-not-confirm', (await page.locator('[data-v7stop-dialog="request"]').count()) === 1 && stopRequests.filter((r) => r.method === 'POST').length === emergencyPostsBefore && runtime.v7StopControl.status().revision === emRev, JSON.stringify({ posts: stopRequests.slice(-5), rev: runtime.v7StopControl.status().revision }));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#v3-modal').hidden === true, null, { timeout: 10000 });
    await sleep(100);
    check('dialog.emergency.escape-sent-nothing', stopRequests.filter((r) => r.method === 'POST').length === emergencyPostsBefore, JSON.stringify(stopRequests.slice(-5)));

    // 10. Mobile 390 + Arabic RTL (help labels/content, direction, no overflow).
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(250);
    await scrollToStop();
    const mobile = await page.evaluate(() => ({ docScrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, bodyScrollWidth: document.body.scrollWidth }));
    check('mobile-390.no-horizontal-overflow', mobile.docScrollWidth <= mobile.innerWidth + 1, JSON.stringify(mobile));
    await shot('v10-stop-control-help-07-mobile-390.png');
    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(200);

    await page.evaluate(() => { const b = document.querySelector('[data-settings-nav="language"]'); if (b) b.click(); });
    await page.waitForSelector('[data-locale-set="ar"]', { state: 'attached', timeout: 10000 });
    await page.evaluate(() => { const b = document.querySelector('[data-locale-set="ar"]'); if (b) b.click(); });
    await page.waitForFunction(() => document.documentElement.lang === 'ar' && document.documentElement.dir === 'rtl', null, { timeout: 10000 });
    await page.evaluate(() => { const b = document.querySelector('[data-v7-settings-nav="v7-controls"]'); if (b) b.click(); });
    await page.waitForSelector('[data-v7stop-view="1"]', { state: 'visible', timeout: 15000 });
    await waitStopHook('ui.stopControl.kinds');
    await sleep(120);
    const arabic = await page.evaluate(() => {
      const sec = document.querySelector('[data-v7-section="stop-control"]');
      return {
        lang: document.documentElement.lang, dir: document.documentElement.dir,
        viewDir: getComputedStyle(document.querySelector('#v3-view')).direction,
        stopDir: sec ? getComputedStyle(sec).direction : null,
        docScrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth,
        viewPresent: Boolean(document.querySelector('[data-v7stop-view="1"]')),
      };
    });
    check('rtl-arabic.lang-dir', arabic.lang === 'ar' && arabic.dir === 'rtl', JSON.stringify(arabic));
    check('rtl-arabic.stop-section-rtl', arabic.stopDir === 'rtl' && arabic.viewDir === 'rtl', JSON.stringify(arabic));
    check('rtl-arabic.view-survives-locale-switch', arabic.viewPresent, JSON.stringify(arabic));
    check('rtl-arabic.desktop-no-overflow', arabic.docScrollWidth <= arabic.innerWidth + 1, JSON.stringify(arabic));
    await waitStopHook('ui.stopControl.kinds');
    const arTriggerLabels = await page.evaluate(() => [...document.querySelectorAll('[data-v7-section="stop-control"] [data-help-trigger]')].slice(0, 8).map((el) => el.getAttribute('aria-label') || ''));
    check('rtl-arabic.trigger-labels-localized', arTriggerLabels.length > 0 && arTriggerLabels.some((label) => label.startsWith('مساعدة:')), JSON.stringify(arTriggerLabels));
    await assertStopCoverage('arabic-rtl');
    const arHelp = await openHelpByTriggerId('ui.stopControl.kinds', { locale: 'ar' });
    check('rtl-arabic.context-answer-is-arabic', /[\u0600-\u06FF]/.test(arHelp.answer) && /[\u0600-\u06FF]/.test(arHelp.title), JSON.stringify({ title: arHelp.title, answer: arHelp.answer.slice(0, 120) }));
    await scrollToStop();
    await shot('v10-stop-control-help-08-arabic-rtl-1440.png');
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(250);
    await scrollToStop();
    const arMobile = await page.evaluate(() => ({ docScrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
    check('rtl-arabic.mobile-390-no-overflow', arMobile.docScrollWidth <= arMobile.innerWidth + 1, JSON.stringify(arMobile));
    await shot('v10-stop-control-help-09-arabic-rtl-390.png');
    await page.setViewportSize({ width: 1440, height: 900 });

    // 11. Final accounting.
    const allowedHttp = [/^400 POST .*\/api\/v1\/v7\/stop-control\/request$/, /^409 POST .*\/api\/v1\/v7\/stop-control\/resume$/, /^503 GET .*\/api\/v1\/updates\/status$/];
    const unexpectedHttp = evidence.diagnostics.httpErrors.filter((line) => !allowedHttp.some((rx) => rx.test(line)));
    evidence.diagnostics.unexpectedHttpErrors = unexpectedHttp;
    check('diagnostics.no-unexpected-http-errors', unexpectedHttp.length === 0, JSON.stringify(unexpectedHttp));
    check('diagnostics.no-page-errors', evidence.diagnostics.pageErrors.length === 0, JSON.stringify(evidence.diagnostics.pageErrors));
    const finalTruth = runtime.v7StopControl.status();
    check('final.ledger-still-paused-at-same-revision', finalTruth.display === 'paused' && finalTruth.stopped === false && finalTruth.revision === revBeforeReauth, JSON.stringify({ display: finalTruth.display, stopped: finalTruth.stopped, revision: finalTruth.revision, expectedRevision: revBeforeReauth }));
    check('final.help-opens-all-verified', evidence.helpOpens.length >= 35, `help opens: ${evidence.helpOpens.length}`);
    evidence.counts = {
      stopHelpEntries: STOP_ENTRY_IDS.length, stopHookSpecs: STOP_SPECS.length,
      stopHelpIdsInSpecs: STOP_HELP_IDS.size, stopTriggerSpecs: STOP_SPECS.filter((s) => s.trigger).length,
      checks: evidence.checks.length, passed: evidence.checks.filter((c) => c.pass).length,
      helpOpens: evidence.helpOpens.length, distinctHelpIdsOpened: new Set(evidence.helpOpens.map((h) => h.helpId)).size,
      screenshotCount: evidence.screenshots.length,
      finalRevision: finalTruth.revision,
    };
    evidence.summary = { checks: evidence.checks.length, passed: evidence.checks.filter((c) => c.pass).length, failed: 0, ...evidence.counts };
    evidence.ok = true;
    writeEvidence();
    t.diagnostic(`evidence: ${EVIDENCE_PATH}`);
    t.diagnostic(`Stop Control help: ${STOP_ENTRY_IDS.length} entries, ${STOP_SPECS.length} specs, ${evidence.helpOpens.length} live Help opens; ${evidence.screenshots.length} screenshots`);
  } catch (error) {
    evidence.error = { message: String(error?.message || error).slice(0, 3000), stack: String(error?.stack || '').slice(0, 5000) };
    if (page && !page.isClosed()) {
      try {
        evidence.failureSnapshot = await page.evaluate(() => ({
          url: location.href,
          actionError: document.querySelector('[data-v7stop-error="action"]')?.innerText?.slice(0, 800) || null,
          resultError: document.querySelector('[data-v7stop-error="status"]')?.innerText?.slice(0, 400) || null,
          reconcileOutcome: document.getElementById('v7stop-reconcile-outcome')?.value ?? null,
          evidenceValue: document.getElementById('v7stop-evidence')?.value ?? null,
          reconcileDisabled: document.getElementById('v7stop-reconcile-btn')?.disabled ?? null,
          helpHidden: document.getElementById('v3-help-center')?.hidden ?? null,
          modalHidden: document.getElementById('v3-modal')?.hidden ?? null,
          viewDisplay: document.querySelector('[data-v7stop-view="1"]')?.getAttribute('data-v7stop-display') || null,
          busyText: document.querySelector('[data-v7stop-loading="1"]')?.innerText || null,
          anyError: [...document.querySelectorAll('[data-v7stop-error]')].map((el) => el.getAttribute('data-v7stop-error-kind')),
        }));
      } catch { /* diagnostics only */ }
    }
    try { writeEvidence(); } catch { /* never mask the test failure */ }
    throw error;
  } finally {
    try { if (runtime?.scheduler) await runtime.scheduler.stop({ timeoutMs: 200 }); } catch { /* already stopped */ }
    try { if (runtime?.db) runtime.db.close(); } catch { /* already closed */ }
    try { if (server && typeof server.close === 'function') await new Promise((res) => server.close(res)); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
    try { if (context) await context.close(); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
