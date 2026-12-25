// V10 H04/H08 — SW-351: the remaining w338 inventory hooks + w343 Help Center a11y fixes.
//
// Default (always-on): static + VM assertions. The opt-in live Chromium test
// (`SHALL_V10_HELP_HOOKS_REMAINING_LIVE=1`) boots the real temp runtime,
// loopback-IdP owner sign-in and one synthetic queued prompt, then verifies:
//   - the new per-control hooks render (high-impact + routine low-risk data-only)
//   - contextual `?` on the new consequential/disabled controls is read-only
//   - the disabled Send now `?` opens `queue.send-now.disabled`
//   - Escape focus returns to the live equivalent opener after the 1.8 s poll
//   - w343 a11y fixes: .help-q / .help-result-title >=24px, warn-chip contrast
//     >=4.5:1, visible outline starts at h1, skip-link inert while Help is open
//   - mobile 390 fit, no mutating requests, before/after inventory counts
//
//   SHALL_V10_HELP_HOOKS_REMAINING_LIVE=1 \
//   SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
//   SHALL_V10_HELP_HOOKS_REMAINING_EVIDENCE=reports/evidence/v10-help-hooks-remaining-2026-12-23.json \
//   SHALL_V10_HELP_HOOKS_REMAINING_SCREENSHOT_DIR=reports/screenshots \
//   node --test --test-reporter=spec apps/local-runtime/test/v10-help-hooks-remaining.test.js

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
import { listContextualHelpEntries } from '../../../packages/shall-product/src/contextualHelp.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CLIENT_PATH = join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js');
const STYLE_PATH = join(REPO_ROOT, 'apps/local-runtime/src/v3-style.css');
const HELP_SOURCE_PATH = join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const INVENTORY_EVIDENCE_PATH = join(REPO_ROOT, 'reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json');
const REMAINING_EVIDENCE_PATH = join(REPO_ROOT, 'reports/evidence/v10-help-hooks-remaining-2026-12-23.json');
const CLIENT = readFileSync(CLIENT_PATH, 'utf8');
const STYLE = readFileSync(STYLE_PATH, 'utf8');
const HELP_SOURCE = JSON.parse(readFileSync(HELP_SOURCE_PATH, 'utf8'));
const HELP_INDEX = buildHelpIndex(HELP_SOURCE);

function parseHelpContextual() {
  const start = CLIENT.indexOf('const HELP_CONTEXTUAL = ');
  assert.ok(start > 0, 'HELP_CONTEXTUAL constant exists');
  const brace = CLIENT.indexOf('{', start);
  const end = CLIENT.indexOf('\n};', brace);
  assert.ok(end > brace, 'HELP_CONTEXTUAL literal terminates');
  return JSON.parse(CLIENT.slice(brace, end + 2));
}
function parseHelpExtraEntries() {
  const start = CLIENT.indexOf('const HELP_EXTRA_ENTRIES = ');
  assert.ok(start > 0, 'HELP_EXTRA_ENTRIES constant exists');
  const brace = CLIENT.indexOf('{', start);
  const end = CLIENT.indexOf('\n};\n', brace);
  assert.ok(end > brace, 'HELP_EXTRA_ENTRIES literal terminates');
  return vm.runInNewContext(`(${CLIENT.slice(brace, end + 2)})`, {});
}
function parseHookSpecs() {
  const start = CLIENT.indexOf('const HELP_HOOK_SPECS = [');
  assert.ok(start > 0, 'HELP_HOOK_SPECS exists');
  const end = CLIENT.indexOf('\n];\n', start);
  assert.ok(end > start, 'HELP_HOOK_SPECS array terminates');
  return vm.runInNewContext(`(${CLIENT.slice(CLIENT.indexOf('[', start), end + 2)})`, {});
}
function parseExpandedHookSpecs() {
  const start = CLIENT.indexOf('const HELP_HOOK_SPECS_EXPANDED = [');
  assert.ok(start > 0, 'HELP_HOOK_SPECS_EXPANDED exists');
  const end = CLIENT.indexOf('\n];\n', start);
  assert.ok(end > start, 'HELP_HOOK_SPECS_EXPANDED array terminates');
  return vm.runInNewContext(`(${CLIENT.slice(CLIENT.indexOf('[', start), end + 2)})`, {});
}

const HELP_CONTEXTUAL = parseHelpContextual();
const HELP_EXTRA_ENTRIES = parseHelpExtraEntries();
const HOOK_SPECS = parseHookSpecs();
const HOOK_SPECS_EXPANDED = parseExpandedHookSpecs();
const KNOWN_HELP_IDS = new Set([...Object.keys(HELP_CONTEXTUAL), ...Object.keys(HELP_EXTRA_ENTRIES), 'help.center']);
const ORIGINAL_HELP_IDS = Object.freeze([
  'approvals.action-required', 'backup.restore', 'chat.emergency-stop', 'chat.model',
  'queue.delete', 'queue.edit', 'queue.send-now', 'remote.revoke-device', 'schedules.executor',
  'settings.permissions.full-admin', 'settings.permissions.mode', 'settings.plugins.grant',
  'settings.plugins.revoke', 'workspace.delete', 'workspace.isolation',
]);
const NEW_HELP_IDS = Object.freeze([
  'ui.home.briefing', 'ui.chat.outbox', 'ui.account.sessions', 'ui.app.install',
  'ui.settings.language', 'ui.app.build', 'ui.updates.unavailable',
]);
const BASELINE_EXPANDED_SPECS = 155;

function assertAnchorExists(slug, anchor, label) {
  const article = getHelpArticle(HELP_INDEX, slug, 'en');
  assert.ok(article, `${label}: article ${slug} exists in docs/help/shall-help.v1.json`);
  const sections = (article.body || []).map((b) => b && b.id);
  const anchors = article.anchors || [];
  assert.ok(sections.includes(anchor) || anchors.includes(anchor), `${label}: anchor ${slug}#${anchor} is a real source section`);
  return article;
}
function cssRule(selector) {
  const idx = STYLE.indexOf(selector + ' {');
  assert.ok(idx >= 0, `CSS rule exists: ${selector}`);
  const open = STYLE.indexOf('{', idx);
  const close = STYLE.indexOf('}', open);
  assert.ok(open > idx && close > open, `CSS rule closes: ${selector}`);
  return STYLE.slice(open + 1, close);
}

// ---------------------------------------------------------------------------
// Always-on static + VM tests
// ---------------------------------------------------------------------------

test('SW-351 H04/H08 static — remaining hook specs are valid, unique, anchored to real help sections and leave the original maps intact', () => {
  assert.equal(HOOK_SPECS.length, 18, 'original 18-spec HELP_HOOK_SPECS map unchanged');
  assert.deepEqual([...new Set(HOOK_SPECS.flatMap((s) => s.helpIds || (s.helpId ? [s.helpId] : [])))].sort(), [...ORIGINAL_HELP_IDS].sort(), 'original 15 helpIds unchanged');
  assert.ok(HOOK_SPECS_EXPANDED.length >= 228, `expanded specs grew from 155 to ${HOOK_SPECS_EXPANDED.length}`);
  assert.ok(HOOK_SPECS_EXPANDED.length > BASELINE_EXPANDED_SPECS, 'remaining specs appended after the w338 map');
  assert.equal(new Set(HOOK_SPECS_EXPANDED.map((s) => s.selector)).size, HOOK_SPECS_EXPANDED.length, 'all expanded selectors are unique strings (no duplicate selector)');
  const ids = [...new Set(HOOK_SPECS_EXPANDED.map((s) => s.helpId))];
  assert.ok(ids.length >= 87, `distinct expanded helpIds: ${ids.length}`);
  for (const id of ids) {
    assert.ok(KNOWN_HELP_IDS.has(id), `expanded hook ${id} has a contextual entry`);
    const entry = HELP_EXTRA_ENTRIES[id] || HELP_CONTEXTUAL[id];
    assert.ok(entry, `contextual entry for ${id}`);
    assert.ok(entry.en && entry.en.title && entry.en.answer, `${id} has an English title + answer`);
    assert.ok(entry.ar && entry.ar.title && entry.ar.answer, `${id} has an Arabic title + answer`);
    assert.ok(['consequential', 'routine'].includes(entry.tier), `${id} has a real tier`);
    assertAnchorExists(entry.slug, entry.anchor, id);
    const article = getHelpArticle(HELP_INDEX, entry.slug, 'en');
    const sourceInteractiveIds = new Set((HELP_SOURCE.interactiveEntries || []).map((entry) => entry.helpId));
    assert.ok((article.actions || []).length > 0 || id.startsWith('ui.') || sourceInteractiveIds.has(id),
      `${entry.slug} has source actions/interactive metadata or ${id} is explicitly client-only`);
  }
  // Every new client-only entry is bilingual, non-trivial and does not shadow a source action / pure contextual id.
  const pureContextualIds = new Set(listContextualHelpEntries().map((e) => e.helpId));
  const sourceActions = new Set(HELP_SOURCE.articles.flatMap((a) => a.actions || []));
  for (const id of NEW_HELP_IDS) {
    const entry = HELP_EXTRA_ENTRIES[id];
    assert.ok(entry, `${id} extra entry exists`);
    assert.ok(entry.en.answer.length > 40 && entry.ar.answer.length > 20, `${id} has non-trivial bilingual answers`);
    assert.notEqual(entry.en.title, entry.ar.title, `${id} is localized`);
    assert.equal(pureContextualIds.has(id), false, `${id} does not shadow a pure contextual id`);
    assert.equal(sourceActions.has(id), false, `${id} does not pretend to be a source action`);
    assertAnchorExists(entry.slug, entry.anchor, id);
  }
  // Disabled-state contextual entry exists for the consequential queue action.
  assert.ok(HELP_CONTEXTUAL['queue.send-now.disabled'], 'queue.send-now.disabled contextual entry exists');
  const disabled = HELP_CONTEXTUAL['queue.send-now.disabled'];
  assert.equal(disabled.slug, 'queue-actions');
  assertAnchorExists(disabled.slug, disabled.anchor, 'queue.send-now.disabled');
  assert.match(`${disabled.en.title} ${disabled.en.answer}`, /disabled/i, 'disabled entry explains the disabled state');
  // Required new selector families (precise, per-control / per-row).
  const selectors = HOOK_SPECS_EXPANDED.map((s) => s.selector).join(' || ');
  for (const needle of [
    'data-sidebar-id="brand"', '#v3-outbox-indicator', 'data-sidebar-id^="project:"', 'data-sidebar-id^="conversation:"',
    '#v3-account-button, #v3-account-gear', 'data-sidebar-toggle="work"', '#v3-agent-select',
    'data-view="reality"', 'a[href="/game/"]', '#v3-backlog-q', '#v3-progress-q', 'details[data-progress-id] > summary',
    'data-pd-action="favorite"', 'data-plugin-health-action="set-state"',
    'data-settings-nav="account"', 'data-auth-action="sign-out-all"', '[data-locale-set]',
    'details.settings-available-plugins > summary', 'details.permission-helper > summary',
    'data-settings-registry-index-section="about-advanced"',
    'data-update-action="channel"', 'data-update-action="check"',
    '[data-account-action="sign-out"]', '#v3-sessions-signout', '[data-goal-workflow="cancelled"]',
    '#goal-detail-close', '.goal-history-revision summary', '#runtime-diagnostics-body details > summary',
    '#v3-repair-close',
  ]) assert.ok(selectors.includes(needle), `SW-351 selectors cover ${needle}`);
  // Trigger specs still carry real contextual entries.
  for (const spec of HOOK_SPECS_EXPANDED.filter((s) => s.trigger)) {
    assert.ok(KNOWN_HELP_IDS.has(spec.helpId), `trigger helpId ${spec.helpId} resolves`);
  }
});

// ---------------------------------------------------------------------------
// VM client harness (same pattern as the SW-330/SW-338 VM tests)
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

test('SW-351 H04/H08 VM — disabled consequential control switches to the .disabled contextual entry and back without duplicating the ?', () => {
  const context = createClientVm();
  context.document.createElement = (tag) => makeFakeElement(tag);
  const sendEl = makeFakeElement('button');
  const parent = attachChildren(makeFakeElement('div'), [sendEl]);
  context.document.querySelectorAll = (sel) => (sel === '[data-queue-send-now]' ? [sendEl] : []);
  context.syncHelpHooks();
  assert.equal(sendEl.getAttribute('data-help-id'), 'queue.send-now', 'enabled Send now keeps the enabled helpId');
  assert.equal(parent.children.length, 2, 'one ? trigger inserted');
  const trig = parent.children[1];
  assert.equal(trig.getAttribute('data-help-trigger'), 'queue.send-now');
  assert.equal(trig.getAttribute('data-help-id'), 'queue.send-now');
  // Disabled → the disabled-state entry is selected (the trigger stays enabled).
  sendEl.disabled = true;
  context.syncHelpHooks();
  assert.equal(sendEl.getAttribute('data-help-id'), 'queue.send-now.disabled', 'disabled control maps to queue.send-now.disabled');
  assert.equal(parent.children.length, 2, 'no second trigger on disabled retune');
  assert.equal(trig.getAttribute('data-help-trigger'), 'queue.send-now.disabled', 'existing sibling ? is retuned, not duplicated');
  assert.equal(trig.getAttribute('data-help-id'), 'queue.send-now.disabled');
  assert.match(trig.getAttribute('aria-label'), /disabled/i, 'trigger accessible label reflects the disabled title');
  assert.equal(trig.getAttribute('data-help-trigger'), 'queue.send-now.disabled');
  // Enabled again → enabled entry restored on the same node/trigger.
  sendEl.disabled = false;
  context.syncHelpHooks();
  assert.equal(sendEl.getAttribute('data-help-id'), 'queue.send-now');
  assert.equal(parent.children.length, 2);
  assert.equal(trig.getAttribute('data-help-trigger'), 'queue.send-now');
  // A helpId without a .disabled variant never invents one.
  const other = makeFakeElement('button'); other.disabled = true;
  assert.equal(context.helpDisabledHelpId('chat.send', other), 'chat.send');
  assert.equal(context.helpDisabledHelpId('queue.send-now', other), 'queue.send-now.disabled');
  // Expansion data-only spec still adds no DOM control.
  const brand = makeFakeElement('a');
  const brandParent = attachChildren(makeFakeElement('div'), [brand]);
  const brandSpec = HOOK_SPECS_EXPANDED.find((s) => s.selector === '#v3-sidebar [data-sidebar-id="brand"]');
  assert.ok(brandSpec && !brandSpec.trigger, 'brand spec is data-only');
  context.document.querySelectorAll = (sel) => (sel === brandSpec.selector ? [brand] : []);
  context.helpApplyExpandedHooks();
  assert.equal(brand.getAttribute('data-help-id'), 'ui.home.briefing');
  assert.equal(brandParent.children.length, 1, 'data-only spec adds no trigger');
});

test('SW-351 H04/H08 VM — re-rendered opener is re-resolved by stable identity (id, data-help-trigger + queue row, data-help-open) with no header fallback', () => {
  const context = createClientVm();
  // Re-rendered nav opener by id.
  const nav = makeFakeElement('button');
  context.document.getElementById = (id) => (id === 'v3-help-open-nav' ? nav : null);
  assert.equal(context.helpResolveOpener({ id: 'v3-help-open-nav' }), nav, 'id identity resolves the live nav opener');
  // Contextual trigger inside a re-rendered queue row (old node is detached).
  const oldTrigger = makeFakeElement('button');
  oldTrigger.setAttribute('data-help-trigger', 'queue.send-now');
  oldTrigger.closest = (sel) => (sel === '[data-queue-row]' ? { getAttribute: (k) => (k === 'data-queue-row' ? 'run-1' : null) } : null);
  const key = context.helpOpenerKey(oldTrigger);
  assert.deepEqual(JSON.parse(JSON.stringify(key)), { id: null, trigger: 'queue.send-now', open: null, sidebar: null, queueRow: 'run-1' });
  const replacement = makeFakeElement('button');
  context.document.querySelector = (sel) => (sel === '[data-queue-row="run-1"] [data-help-trigger="queue.send-now"]' ? replacement : null);
  assert.equal(context.helpResolveOpener(key), replacement, 'trigger + queue row resolves the live equivalent');
  // A disabled-state trigger still finds the live node if the state flipped during help.
  context.document.querySelector = (sel) => (sel === '[data-queue-row="run-1"] [data-help-trigger="queue.send-now"]' ? replacement : null);
  assert.equal(context.helpResolveOpener({ trigger: 'queue.send-now.disabled', queueRow: 'run-1' }), replacement, 'disabled variant falls back to the enabled trigger identity');
  // data-help-open identity (sidebar/footer/header openers).
  const openBtn = makeFakeElement('button');
  context.document.querySelector = (sel) => (sel === '[data-help-open="sidebar"]' ? openBtn : null);
  assert.equal(context.helpResolveOpener({ open: 'sidebar' }), openBtn);
  // Unknown key never resolves; the caller then falls back to the header/footer.
  context.document.querySelector = () => null;
  assert.equal(context.helpResolveOpener({ id: 'gone', trigger: 'gone', open: 'gone' }), null);
});

test('SW-351 H04/H08 — w343 Help Center a11y fixes are present (24px targets, warn-chip contrast, h1 outline, skip-link inert)', () => {
  const q = cssRule('.help-q');
  assert.match(q, /width:\s*24px/);
  assert.match(q, /height:\s*24px/);
  assert.match(q, /min-width:\s*24px/);
  assert.match(q, /min-height:\s*24px/);
  const title = cssRule('.help-result-title');
  assert.match(title, /min-height:\s*24px/, '.help-result-title min-height');
  assert.match(title, /padding-block:\s*2px/, '.help-result-title padding-block');
  const warn = cssRule('.help-honesty-chip.warn');
  assert.match(warn, /background:\s*var\(--surface-2\)/, 'warn chip background is the solid surface-2 (removes 4.47:1 tint)');
  assert.doesNotMatch(warn, /color-mix\(in srgb, var\(--orange\) 10%, transparent\)/, 'the 10% orange tint that dropped contrast is gone');
  assert.match(warn, /color:\s*var\(--orange\)/);
  // Heading outline: dialog title is h1; help home groups / contextual / error / empty are h2; article h2→h3 unchanged.
  assert.ok(CLIENT.includes('<h1 id="v3-help-title" tabindex="-1">'), 'Help Center dialog title is an h1');
  assert.ok(CLIENT.includes('<h2 id="help-context-title"'), 'contextual title is an h2');
  assert.ok(CLIENT.includes('<section class="help-home-group"><h2>'), 'help home group headings are h2 under the h1');
  assert.ok(CLIENT.includes('<h2 id="v3-help-article-title"'), 'article title remains h2');
  assert.ok(CLIENT.includes('<h3 id="help-heading-'), 'article section headings remain h3');
  for (const sel of ['.help-dialog h1', '.help-dialog h2', '.help-state h2', '.help-home-group h2', '.help-context h2']) {
    assert.ok(STYLE.includes(sel), `CSS covers ${sel}`);
  }
  // Skip link + toast are inerted with the app while Help is open.
  assert.ok(CLIENT.includes("for (const id of ['v3-app', 'v3-bottom', 'v3-modal', 'v3-palette', 'v3-toast'])"), 'background inert list includes the toast');
  assert.ok(CLIENT.includes("document.querySelector('a.skip-link')"), 'background inert list includes the body-level skip link');
  assert.ok(CLIENT.includes('helpSetBackgroundInert(true)') && CLIENT.includes('helpSetBackgroundInert(false)'), 'inert applied and released');
});

test('SW-627 H04/H08 inventory refresh — 997 hooked of 1039 (95.96%), 42 documented remaining, five new-UI ? triggers + the PWR panel hooks, negative controls intact', () => {
  assert.ok(existsSync(INVENTORY_EVIDENCE_PATH), 'inventory evidence exists');
  const after = JSON.parse(readFileSync(INVENTORY_EVIDENCE_PATH, 'utf8'));
  const before = { totalControls: 915, withHelpHook: 689, missingHelpHooks: 226, helpHookCoveragePercent: 75.3, surfacesWithAnyHelpHook: 59, questionMarkTriggerCount: 88 };
  assert.equal(after.worker, 'w627-pwr-live-help-pins');
  assert.equal(after.task, 'SW-627 / PWR-10 / H08 / H04 / current-validation');
  assert.equal(after.baseCommit, '5f847405');
  assert.equal(after.branch, 'swarm/v10-pwr-help-live-hooks-final-pins');
  assert.equal(after.worktree, '.worktrees/worker-627-pwr-live-help-pins');
  assert.equal(after.timeline.treeId, 'tree-5b69afa374319480');
  const c = after.counts;
  assert.equal(c.withHelpHook + c.missingHelpHooks, c.totalControls, 'withHelpHook + remaining = totalControls');
  // SW-614: the account-security card + three enabled dialogs add 20 rendered
  // controls, all self-hooked to the v1.4.3 account-security helpIds. missing
  // stays the documented 38; the fixture plugin health state can still vary
  // by one row (Git blocked vs retry).
  assert.equal(c.totalControls, 1039, 'total controls after SW-627');
  assert.equal(c.withHelpHook, c.totalControls - 42, 'hooked = total - the 42 documented remaining');
  assert.equal(c.withHelpHook, 997, `hooked count: ${c.withHelpHook}`);
  assert.equal(c.missingHelpHooks, 42, 'exactly 42 documented low-risk controls remain');
  assert.ok(c.helpHookCoveragePercent >= 95.9, `coverage >= 95.9%: ${c.helpHookCoveragePercent}`);
  assert.ok(c.withHelpHook >= 850, 'SW-351 floor: >=850 hooked');
  assert.ok(c.surfacesWithAnyHelpHook >= 60, '>=60 surfaces with a hook');
  assert.equal(c.status, 'RED', 'overall gate is honestly still RED while 42 controls remain unhooked');
  assert.equal(c.ok, false);
  assert.equal(after.helpUi.questionMarkTriggerCount, 164, '128→164: +35 PWR trigger records and one Git/Ollama-plugin fixture row');
  assert.ok(after.helpUi.questionMarkTriggerCount > before.questionMarkTriggerCount);
  // Every rendered helpId is a known contextual entry (no invented ids).
  const items = after.inventory.items;
  const unknown = [...new Set(items.map((i) => i.helpId).filter(Boolean))].filter((id) => !KNOWN_HELP_IDS.has(id));
  assert.deepEqual(unknown, [], 'every rendered data-help-id is a known entry');
  // The previously-missing groups are now hooked per control.
  const has = (pred) => items.some(pred);
  const byAction = (surfaceId, action) => items.filter((i) => i.surfaceId === surfaceId && i.action === action);
  assert.ok(byAction('view:plugins:discover', 'data-pd-action=favorite').length === 40 && byAction('view:plugins:discover', 'data-pd-action=favorite').every((i) => i.helpId === 'surface.settings.plugins' && i.helpHookVia === 'self'), '40 favorite stars self-hooked');
  assert.ok(byAction('view:plugins:health', 'data-plugin-health-action=set-state').length === 10 && byAction('view:plugins:health', 'data-plugin-health-action=set-state').every((i) => i.helpId === 'diagnostics.check'), '10 health state filters hooked');
  assert.ok(byAction('settings:account', 'data-auth-action=sign-out-here').length === 1, 'sign-out-here present');
  assert.ok(items.filter((i) => i.surfaceId === 'settings:account' && i.action.startsWith('data-help-trigger=ui.account.sessions')).length === 4, '4 account ? triggers');
  assert.ok(items.filter((i) => i.action === 'data-help-trigger=ui.account.sessions').length === 5, '4 account settings ? + 1 sessions-dialog sign-out ?');
  assert.ok(items.filter((i) => i.action.startsWith('data-help-trigger=ui.updates.unavailable')).length === 4, '4 update-center ? triggers');
  assert.ok(byAction('dialog:runtime-diagnostics', 'role=disclosure-summary|label=Observed facts').every((i) => i.helpId === 'diagnostics.check'), 'runtime diagnostics summaries hooked');
  // SW-527: the new-UI controls are hooked to dedicated helpIds with ? triggers.
  const newUiHelpIds = [
    ['data-v7release-open=1', 'ui.v7.releaseProvenance.open'],
    ['data-v7release-refresh', 'ui.v7.releaseProvenance.refresh'],
    ['data-v7cq-refresh', 'ui.v7.contextQuality.refresh'],
    ['data-v7ph-refresh', 'ui.v7.projectHealth.refresh'],
    ['data-v7ph-project', 'ui.v7.projectHealth.project'],
  ];
  for (const [action, helpId] of newUiHelpIds) {
    const row = items.find((i) => i.action === action);
    assert.ok(row, `inventory has ${action}`);
    assert.equal(row.helpId, helpId, `${action} uses its dedicated helpId`);
    assert.equal(row.helpHookKind, 'data-help-id');
    assert.equal(row.helpHookVia, 'self');
    const trigger = items.find((i) => i.action === `data-help-trigger=${helpId}`);
    assert.ok(trigger, `${helpId} has a rendered ? trigger`);
    assert.equal(trigger.helpId, helpId);
    assert.equal(trigger.helpHookVia, 'self');
  }
  assert.equal(items.filter((i) => String(i.action).startsWith('data-help-trigger=ui.v7.')).length, 5, 'exactly 5 new-UI ? triggers');
  const projectHealth = items.filter((i) => /^data-v7ph-/.test(String(i.action || '')));
  assert.equal(projectHealth.length, 2, 'w478 Project Health adds 2 rendered controls');
  const phRefresh = projectHealth.find((i) => i.action === 'data-v7ph-refresh');
  assert.ok(phRefresh && phRefresh.helpId === 'ui.v7.projectHealth.refresh' && phRefresh.helpHookKind === 'data-help-id' && phRefresh.helpHookVia === 'self', 'Project Health refresh button is self-hooked to its dedicated helpId');
  const phProject = projectHealth.find((i) => i.action === 'data-v7ph-project');
  assert.ok(phProject && phProject.helpId === 'ui.v7.projectHealth.project' && phProject.helpHookKind === 'data-help-id' && phProject.helpHookVia === 'self', 'Project Health project <select> is self-hooked to its dedicated helpId');
  assert.deepEqual(phProject.ariaDescribedBy, ['v3-v7-project-health-note'], 'the select keeps the read-only note');
  // The remaining 42 are all routine low-risk and no consequential/disabled control is left unhooked.
  const remaining = items.filter((i) => !i.helpId);
  assert.equal(remaining.length, 42);
  assert.equal(remaining.some((i) => i.action === 'data-v7qe-refresh' && i.surfaceId === 'settings:v7-controls'), true, 'the new w596 gap is the QA-evidence refresh button');
  assert.ok(remaining.every((i) => i.disabled === false), 'no disabled control remains unhooked');
  // The heuristic `consequential` flag is verb-driven (theme preset / font reset / danger class);
  // the only flagged remains are local-device appearance/theme preferences plus the legacy
  // migration-rollback link (no help-source anchor for either). No real side-effect action remains.
  const flagged = remaining.filter((i) => i.consequential);
  assert.equal(flagged.length, 9, "exactly 9 heuristic-flagged low-risk controls remain");
  assert.ok(flagged.filter((i) => i.surfaceId === 'settings:themes' || i.surfaceId === 'settings:appearance').every((i) => /^data-(theme-(preset|reset)|font-scale-reset)/.test(i.action)), 'flagged appearance/theme controls are local-device UI preferences only');
  assert.ok(flagged.filter((i) => i.surfaceId === 'settings:account').map((i) => i.action).join(',') === 'data-auth-action=migration-rollback', 'only the legacy migration-rollback link remains flagged under account');
  const allowed = [
    /^data-quick-theme$/, /^id=v3-collapse$/, /^id=v3-mode-select$/, /^id=v3-panel-toggle$/, /^id=v3-palette-open$/,
    /^id=v3-settings-search$/, /^data-settings-nav=(experience-mode|appearance|themes)$/,
    /^data-auth-action=migration-rollback$/, /^data-mode-set=/, /^data-theme-set=/, /^data-logo-motion-set=/,
    /^id=v3-font-scale$/, /^data-font-scale-reset$/, /^data-custom-theme-color=/, /^data-theme-preset=/, /^data-theme-reset=1$/,
    /^data-settings-registry-index-section=(general-desktop|appearance-accessibility|keyboard-shortcuts)$/,
    /^role=disclosure-summary\|label=Canonical settings registry/, /^data-account-action=settings$/,
    /^data-v7qe-refresh$/,
    /^id=v3-(relay-base|pair-profile|save-relay|new-pairing)$/,
  ];
  for (const item of remaining) {
    assert.ok(allowed.some((re) => re.test(item.action)), `remaining item is documented low-risk/no-anchor: ${item.surfaceId} ${item.action}`);
  }
  // Negative controls untouched: classifier RED→+1→GREEN; live synthetic hook proof recorded in the inventory.
  const nc = after.negativeControl;
  assert.ok(nc && nc.baseline.status === 'RED' && nc.oneSyntheticHook.withHelpHook === c.withHelpHook + 1 && nc.allSyntheticHooks.status === 'GREEN', 'inventory classifier negative control intact');
  // Expansion-era per-row assertions still hold.
  const healthRows = items.filter((i) => i.surfaceId === 'view:plugins:health' && i.dataAttributes['data-plugin-health-action'] && i.dataAttributes['data-plugin-health-action'] !== 'set-state');
  assert.ok(healthRows.length >= 100 && healthRows.every((i) => i.helpId && i.helpHookVia === 'self'), 'plugin-health per-row actions still self-hooked');
  const discoverRows = items.filter((i) => i.surfaceId === 'view:plugins:discover' && ['open', 'primary'].includes(i.dataAttributes['data-pd-action']));
  assert.ok(discoverRows.length >= 70 && discoverRows.every((i) => i.helpId && i.helpHookVia === 'self'), 'discover per-card open/primary still self-hooked');
});

// ---------------------------------------------------------------------------
// Opt-in live Chromium test
// ---------------------------------------------------------------------------
const RUN_LIVE = process.env.SHALL_V10_HELP_HOOKS_REMAINING_LIVE === '1';
const ENV_PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const ENV_EVIDENCE_PATH = process.env.SHALL_V10_HELP_HOOKS_REMAINING_EVIDENCE || '';
const ENV_SCREENSHOT_DIR = process.env.SHALL_V10_HELP_HOOKS_REMAINING_SCREENSHOT_DIR || '';
const DEFAULT_EVIDENCE_PATH = REMAINING_EVIDENCE_PATH;
const EVIDENCE_PATH = ENV_EVIDENCE_PATH ? resolve(process.cwd(), ENV_EVIDENCE_PATH) : DEFAULT_EVIDENCE_PATH;
const SCREENSHOT_DIR = ENV_SCREENSHOT_DIR ? resolve(process.cwd(), ENV_SCREENSHOT_DIR) : '';
const SCREENSHOT_PREFIX = 'v10-help-hooks-remaining-';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [ENV_PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* next candidate */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP_LIVE = !RUN_LIVE
  ? 'opt-in V10 H04/H08 remaining-hooks live: set SHALL_V10_HELP_HOOKS_REMAINING_LIVE=1 (and SHALL_PLAYWRIGHT_CORE_PATH if needed)'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

const OWNER = Object.freeze({ sub: 'google-sub-w351-help-hooks2-owner', email: 'w351-help-hooks2-owner@example.invalid', email_verified: true, name: 'W351 Hooks Owner' });
const CLIENT_ID = '1234567890-w351hooks.apps.googleusercontent.com';
const CLIENT_SECRET = 'w351-help-hooks2-test-only-client-secret';
const ISSUER = 'https://accounts.google.com';
const PROJECT_ID = 'prj_w351_synthetic_help_hooks_remaining';
const PROJECT_NAME = 'W351 Synthetic Remaining Hooks Project';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

test('SW-351 H04/H08 live — remaining hooks render, disabled ? uses the .disabled entry, Escape re-finds poll-replaced openers, w343 a11y fixes hold, mobile/read-only', { skip: SKIP_LIVE }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();

  let tempBase = ''; let runtime = null; let server = null; let idp = null; let browser = null; let context = null; let page = null;
  let port = null; let base = ''; let ownerSessionCookie = '';
  const screenshots = [];
  const checks = [];
  const diagnostics = { consoleErrors: [], pageErrors: [], httpErrors: [], consoleWarnings: [] };
  const mutatingRequests = [];
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v10-help-hooks-remaining-2026-12-23',
    kind: 'v10-help-hooks-remaining',
    workstream: 'V10 H04/H08 remaining rendered-control help hooks after SW-338 + w343 Help Center a11y fixes (SW-351)',
    task: 'SW-351 / H04 / H08',
    worker: 'w351-help-hooks2',
    branch: 'swarm/v10-h08-help-hooks-remaining',
    baseCommit: '2a96656',
    worktree: '.worktrees/worker-351-help-hooks2',
    timeline: { treeId: 'tree-5b69afa374319480', tasks: ['SW-351', 'H04', 'H08'] },
    startedAt, finishedAt: null, ok: false,
    optInEnv: 'SHALL_V10_HELP_HOOKS_REMAINING_LIVE=1',
    command: 'SHALL_V10_HELP_HOOKS_REMAINING_LIVE=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core SHALL_V10_HELP_HOOKS_REMAINING_EVIDENCE=reports/evidence/v10-help-hooks-remaining-2026-12-23.json SHALL_V10_HELP_HOOKS_REMAINING_SCREENSHOT_DIR=reports/screenshots node --test --test-reporter=spec apps/local-runtime/test/v10-help-hooks-remaining.test.js',
    browser: { engine: 'chromium', headless: true, version: null, viewport: { width: 1440, height: 900 }, colorScheme: 'light' },
    runtime: { port: null, db: 'temp SQLite file (real migrations)', dataDirIsTemp: true, schedulerStarted: false, auth: 'gated loopback test IdP only; real Google never contacted' },
    fixture: { syntheticOnly: true, projectId: PROJECT_ID, projectName: PROJECT_NAME, goalId: null, queuedPromptId: null },
    before: { source: 'w338 committed inventory evidence (SW-338)', totalControls: 915, withHelpHook: 689, missingHelpHooks: 226, helpHookCoveragePercent: 75.3, surfacesWithAnyHelpHook: 59, questionMarkTriggerCount: 88 },
    after: null,
    rendered: null,
    a11y: null,
    disabledContextual: null,
    focusReturn: null,
    checks,
    diagnostics,
    screenshots,
    limits: [],
  };

  const check = (name, ok, detail = '') => {
    checks.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 1500) });
    return Boolean(ok);
  };
  const shot = async (slug) => {
    if (!SCREENSHOT_DIR) return;
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    const filename = `${SCREENSHOT_PREFIX}${slug}.png`;
    await page.screenshot({ path: join(SCREENSHOT_DIR, filename) });
    screenshots.push({ slug, filename });
  };
  const openNav = async (sidebarId) => {
    if (await page.locator('#v3-menu').isVisible().catch(() => false)) {
      await page.locator('#v3-menu').click();
      await sleep(250);
    }
    await page.locator(`#v3-sidebar [data-sidebar-id="${sidebarId}"]`).first().click();
    await sleep(600);
  };
  const closeHelp = async () => {
    if (await page.locator('#v3-help-center').isVisible().catch(() => false)) {
      await page.keyboard.press('Escape');
      await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    }
  };
  const openSettingsCard = async (selector) => {
    if (await page.locator('#v3-menu').isVisible().catch(() => false)) {
      const drawerOpen = await page.locator('#v3-app').evaluate((el) => el.classList.contains('sidebar-open'));
      if (!drawerOpen) { await page.locator('#v3-menu').click(); await sleep(250); }
    }
    await page.locator('#v3-account-gear').click();
    await waitUntil(async () => (await page.locator('#v3-view-title').innerText().catch(() => '')) === 'Settings', { timeout: 15000, label: 'Settings opened' });
    await sleep(350);
    if (!(await page.locator('#v3-settings-nav-body').isVisible().catch(() => false))) {
      await page.locator('#v3-settings-nav-toggle').click();
      await sleep(250);
    }
    await page.waitForSelector('#v3-settings-nav-body', { state: 'visible', timeout: 15000 });
    await sleep(300);
    if (await page.locator('#v3-app').evaluate((el) => el.classList.contains('sidebar-open'))) {
      await page.keyboard.press('Escape');
      await sleep(250);
    }
    await page.locator(selector).first().click();
    await sleep(400);
  };

  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w351-help-hooks-'));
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
      idp = await startLoopbackTestIdentityProvider({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER], issuer: ISSUER });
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

    runtime = createApp({ dbPath: join(tempBase, 'help-hooks-remaining.sqlite'), dataDir, autoStartScheduler: false, authTestIdp: idp, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0 });
    const migration = new AccountMigrationService(runtime.db, {
      verifyIdentity: async () => ({ verified: true, issuer: ISSUER, subject: OWNER.sub, verifiedAt: new Date().toISOString(), method: 'w351-help-hooks-fixture' }),
    });
    const ownerProof = migration.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
    const linkClaim = migration.prepareLink({ ownerUserId: runtime.bootstrap.owner.id, issuer: ISSUER, subject: OWNER.sub, idempotencyKey: 'w351-help-hooks-owner' });
    await migration.completeLink({ claimId: linkClaim.id, proofToken: ownerProof.token, confirmation: { type: 'w351-help-hooks-fixture' } });
    runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)').run(PROJECT_ID, runtime.bootstrap.workspaceId, PROJECT_NAME, 'existing', 'active');

    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    browser = await chromium.launch({ headless: true });
    evidence.browser.version = await browser.version();
    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    page = await context.newPage();
    page.on('console', (msg) => {
      if (msg.type() === 'error') diagnostics.consoleErrors.push(msg.text().slice(0, 500));
      if (msg.type() === 'warning') diagnostics.consoleWarnings.push(msg.text().slice(0, 500));
    });
    page.on('pageerror', (err) => diagnostics.pageErrors.push(String(err && err.message || err).slice(0, 800)));
    page.on('response', (res) => {
      if (res.status() < 400) return;
      let pathname = res.url();
      try { pathname = new URL(res.url()).pathname; } catch { /* keep raw */ }
      diagnostics.httpErrors.push(`${res.status()} ${res.request().method()} ${pathname}`);
    });

    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-view [data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('#v3-view [data-auth-action="signin"]').first().click();
    await waitUntil(async () => (await page.locator('#v3-account-button').innerText().catch(() => '')).includes(OWNER.name), { timeout: 30000, label: 'owner signed in' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    ownerSessionCookie = (await context.cookies()).find((cookie) => cookie.name === 'shall_web_session')?.value || '';
    assert.ok(ownerSessionCookie, 'callback issued the owner web session cookie');

    const seeded = await page.evaluate(async ({ projectId }) => {
      const post = async (path, body) => {
        const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        let parsed = null; try { parsed = await res.json(); } catch { /* non-JSON */ }
        return { status: res.status, body: parsed };
      };
      const goal = await post('/api/v1/goals', { projectId, title: 'W351 synthetic remaining hooks goal', objective: 'Synthetic fixture only', acceptanceCriteria: [{ text: 'Synthetic criterion (remaining hooks fixture)' }], priority: 'normal' });
      const goalId = goal.body?.goal?.id || null;
      const activate = goalId ? await post(`/api/v1/goals/${encodeURIComponent(goalId)}/activate`, {}) : null;
      const prompt = await post('/api/v1/prompts', { projectId, promptText: 'Synthetic queued prompt for W351 remaining hooks', title: 'W351 synthetic queued prompt', mode: 'ask', priority: 'medium', permissionMode: 'auto' });
      return { goalStatus: goal.status, goalId, activateStatus: activate?.status ?? null, promptStatus: prompt.status, promptId: prompt.body?.id || null, promptRunStatus: prompt.body?.status || null };
    }, { projectId: PROJECT_ID });
    assert.equal(seeded.goalStatus, 201);
    assert.equal(seeded.activateStatus, 200);
    assert.equal(seeded.promptStatus, 201);
    evidence.fixture.goalId = seeded.goalId;
    evidence.fixture.queuedPromptId = seeded.promptId;

    await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(runtime.bootstrap.workspaceId)}&projectId=${encodeURIComponent(PROJECT_ID)}&experience=chat&view=chat`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('#v3-queue-ui [data-queue-toggle]', { state: 'visible', timeout: 30000 });
    await sleep(600);
    // W761-F6: the unified workspace tree supersedes the project/conversation
    // sidebar rows. Wait for the tree and expand the current project so its
    // chat row (with its tree More trigger) renders.
    await page.waitForSelector('#v3-workspace-tree-host [data-tree-pane="1"]', { state: 'visible', timeout: 30000 });
    const treeProject = page.locator(`#v3-workspace-tree-host [data-tree-key="project:${PROJECT_ID}"]`);
    await treeProject.waitFor({ state: 'visible', timeout: 15000 });
    if ((await treeProject.getAttribute('aria-expanded')) !== 'true') {
      await page.locator(`#v3-workspace-tree-host [data-tree-toggle="project:${PROJECT_ID}"]`).click();
    }
    await page.waitForSelector('#v3-workspace-tree-host [data-tree-open^="chat:"]', { state: 'visible', timeout: 15000 });
    // The tree re-render replaces its shell; wait for the help hook sweep to
    // re-apply data-help-id + the sibling `.help-q` triggers before reading.
    await page.waitForSelector('#v3-workspace-tree-host .help-q', { state: 'attached', timeout: 15000 });
    page.on('request', (req) => {
      if (req.method() !== 'GET' && req.method() !== 'HEAD' && req.method() !== 'OPTIONS') mutatingRequests.push(`${req.method()} ${new URL(req.url()).pathname}`);
    });

    // --- 1. New remaining hooks render on chat (per control, data-only).
    const rendered = await page.evaluate(() => {
      const g = (sel) => document.querySelector(sel)?.getAttribute('data-help-id') || null;
      const qs = [...document.querySelectorAll('.help-q')].filter((el) => el.getClientRects().length > 0);
      return {
        brand: g('#v3-sidebar [data-sidebar-id="brand"]'),
        outbox: g('#v3-outbox-indicator'),
        projectRow: g('#v3-workspace-tree-host [data-tree-open^="project:"]'),
        convRow: g('#v3-workspace-tree-host [data-tree-open^="chat:"]'),
        convMenu: g('#v3-workspace-tree-host [data-tree-more]'),
        quickSearch: g('#v3-sidebar [data-sidebar-id="quick:search"]'),
        workToggle: g('[data-sidebar-toggle="work"]'),
        smartViews: g('#v3-workspace-tree-host [data-tree-view]'),
        treeScope: g('#v3-workspace-tree-host [data-tree-scope]'),
        toolsToggle: g('[data-sidebar-toggle="tools"]'),
        accountBtn: g('#v3-account-button'),
        accountGear: g('#v3-account-gear'),
        agentSelect: g('#v3-agent-select'),
        helpQCount: qs.length,
        helpQMin: qs.length ? Math.min(...qs.map((el) => Math.min(el.getBoundingClientRect().width, el.getBoundingClientRect().height))) : null,
        helpQBelow24: qs.filter((el) => { const r = el.getBoundingClientRect(); return r.width < 24 || r.height < 24; }).length,
      };
    });
    evidence.rendered = rendered;
    check('newSidebarHooksRender', rendered.brand === 'ui.home.briefing' && rendered.outbox === 'ui.chat.outbox' && rendered.projectRow === 'workspace.tree' && rendered.convRow === 'workspace.tree', JSON.stringify(rendered));
    check('newSidebarToggleAndMenuHooksRender', rendered.convMenu === 'workspace.tree' && rendered.quickSearch === 'chat.send' && rendered.workToggle === 'ui.surface.goals' && rendered.smartViews === 'workspace.tree.smart-views' && rendered.treeScope === 'workspace.tree' && rendered.toolsToggle === 'surface.settings.plugins', JSON.stringify(rendered));
    check('newAccountAndAgentHooksRender', rendered.accountBtn === 'ui.account.sessions' && rendered.accountGear === 'ui.account.sessions' && rendered.agentSelect === 'ui.surface.agents', JSON.stringify(rendered));
    check('renderedHelpQAllAtLeast24px', rendered.helpQCount > 0 && rendered.helpQBelow24 === 0 && rendered.helpQMin >= 24, JSON.stringify({ count: rendered.helpQCount, min: rendered.helpQMin, below: rendered.helpQBelow24 }));
    await shot('01-chat-remaining-hooks');

    // --- 2. Focus return after the 1.8 s queue poll replaces the nav opener.
    await page.locator('#v3-help-open-nav').click();
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
    await sleep(2800);
    const navAfterPoll = await page.evaluate(() => ({ navExists: Boolean(document.getElementById('v3-help-open-nav')), helpOpen: !document.getElementById('v3-help-center').hidden }));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);
    const navFocus = await page.evaluate(() => ({ id: document.activeElement?.id || null, open: document.activeElement?.getAttribute?.('data-help-open') || null, tag: document.activeElement?.tagName || null }));
    evidence.focusReturn = { navAfterPoll, navFocus };
    check('navOpenerFocusReturnedAfterPoll', navAfterPoll.navExists && navFocus.id === 'v3-help-open-nav' && navFocus.open === 'sidebar', JSON.stringify({ navAfterPoll, navFocus }));

    // --- 3. Contextual queue.send-now trigger is re-resolved after the poll too.
    if ((await page.locator('#v3-queue-ui [data-queue-toggle]').first().getAttribute('aria-expanded')) !== 'true') {
      await page.locator('#v3-queue-ui [data-queue-toggle]').first().click();
      await sleep(300);
    }
    await page.waitForSelector('[data-help-trigger="queue.send-now"]', { state: 'visible', timeout: 15000 });
    await page.locator('[data-help-trigger="queue.send-now"]').first().click();
    await page.waitForSelector('#help-context-title', { state: 'visible', timeout: 10000 });
    await sleep(2800);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);
    const queueFocus = await page.evaluate(() => ({
      trigger: document.activeElement?.getAttribute?.('data-help-trigger') || null,
      row: document.activeElement?.closest?.('[data-queue-row]')?.getAttribute('data-queue-row') || null,
      activeId: document.activeElement?.id || null,
      activeTag: document.activeElement?.tagName || null,
      activeClass: document.activeElement?.className || null,
      triggerExists: Boolean(document.querySelector('[data-help-trigger="queue.send-now"]')),
      queueRowExists: Boolean(document.querySelector('[data-queue-row]')),
    }));
    evidence.focusReturn.queueFocus = queueFocus;
    check('queueSendNowTriggerFocusReturnedAfterPoll', queueFocus.trigger === 'queue.send-now' && Boolean(queueFocus.row), JSON.stringify(queueFocus));

    // --- 4. Disabled Send now → the .disabled contextual entry, still read-only.
    runtime.db.prepare("UPDATE prompt_runs SET status = 'running' WHERE id = ?").run(seeded.promptId);
    await waitUntil(async () => (await page.locator('[data-queue-send-now][disabled]').count()) > 0, { timeout: 15000, label: 'disabled Send now after temp DB status change' });
    await waitUntil(async () => (await page.locator('.help-q[data-help-trigger="queue.send-now.disabled"]').count()) > 0, { timeout: 8000, label: 'disabled contextual trigger' });
    const disabledBefore = await page.evaluate(() => {
      const b = document.querySelector('[data-queue-send-now][disabled]');
      const q = document.querySelector('.help-q[data-help-trigger="queue.send-now.disabled"]');
      return {
        buttonHelpId: b?.getAttribute('data-help-id') || null,
        triggerHelpId: q?.getAttribute('data-help-id') || null,
        triggerLabel: q?.getAttribute('aria-label') || null,
        triggerEnabled: q ? q.disabled !== true : false,
        enabledTriggerStillPresent: Boolean(document.querySelector('.help-q[data-help-trigger="queue.send-now"]')),
      };
    });
    await page.locator('.help-q[data-help-trigger="queue.send-now.disabled"]').first().click();
    await page.waitForSelector('#help-context-title', { state: 'visible', timeout: 10000 });
    await sleep(250);
    const disabledCtx = await page.evaluate(() => ({
      id: document.querySelector('.help-context')?.getAttribute('data-help-context-id') || null,
      title: document.getElementById('help-context-title')?.textContent || '',
      answer: document.querySelector('.help-context-answer')?.textContent || '',
      boundary: document.querySelector('.help-context-boundary')?.textContent || '',
    }));
    evidence.disabledContextual = { before: disabledBefore, context: disabledCtx };
    check('disabledSendNowUsesDisabledContextEntry', disabledBefore.buttonHelpId === 'queue.send-now.disabled' && disabledBefore.triggerHelpId === 'queue.send-now.disabled' && disabledCtx.id === 'queue.send-now.disabled' && /disabled/i.test(disabledCtx.title) && /Help only/.test(disabledCtx.boundary) && disabledBefore.triggerEnabled, JSON.stringify({ disabledBefore, disabledCtx: { id: disabledCtx.id, title: disabledCtx.title } }));
    check('disabledTriggerDoesNotLeaveEnabledTrigger', disabledBefore.enabledTriggerStillPresent === false, JSON.stringify(disabledBefore));
    await shot('03-disabled-send-now-help');
    const runningAfterHelp = runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(seeded.promptId)?.status;
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);
    const disabledFocus = await page.evaluate(() => ({ trigger: document.activeElement?.getAttribute?.('data-help-trigger') || null }));
    check('disabledHelpDidNotChangeTheRunningPrompt', runningAfterHelp === 'running', String(runningAfterHelp));
    check('disabledTriggerFocusReturnedAfterPoll', disabledFocus.trigger === 'queue.send-now.disabled', JSON.stringify(disabledFocus));
    runtime.db.prepare("UPDATE prompt_runs SET status = 'queued' WHERE id = ?").run(seeded.promptId);
    await waitUntil(async () => (await page.locator('[data-queue-send-now]:not([disabled])').count()) > 0, { timeout: 15000, label: 'Send now restored to enabled/queued' });
    await waitUntil(async () => (await page.locator('.help-q[data-help-trigger="queue.send-now"]').count()) > 0, { timeout: 8000, label: 'enabled contextual trigger restored' });

    // --- 5. Help Center a11y fixes (w343 findings 001/003/004/002).
    await page.locator('#v3-input').click();
    await page.keyboard.press('F1');
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
    await sleep(400);
    const homeA11y = await page.evaluate(() => {
      const shown = (el) => { if (!el || !el.isConnected) return false; if (el.closest && el.closest('[hidden]')) return false; const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const hs = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter((h) => shown(h) && !h.closest('[inert]'));
      const levels = hs.map((h) => Number(h.tagName[1]));
      const issues = [];
      if (levels.filter((l) => l === 1).length !== 1) issues.push('h1-count:' + levels.filter((l) => l === 1).length);
      if (levels[0] !== 1) issues.push('first:' + levels[0]);
      for (let i = 1; i < levels.length; i += 1) if (levels[i] > levels[i - 1] + 1) issues.push(`skip:${levels[i - 1]}->${levels[i]}`);
      // W761-F1: color-mix() and the Vanthor surface-2 token compute to the
      // CSS Color 4 `color(srgb 0..1 0..1 0..1)` form; read its 0..1 channels
      // as 0..255 so the contrast math measures the real colours (previously
      // those numbers were read as 0..255, reporting a bogus ratio ~1 after
      // the light badge-ink fix).
      const parse = (s) => {
        const str = String(s || '');
        const m = str.match(/color\(srgb\s+([^)]+)\)/);
        if (m) {
          const parts = m[1].split(/[ /]+/).filter(Boolean).map(Number);
          if (parts.length >= 3) return parts.slice(0, 3).map((v) => v * 255);
        }
        return (str.match(/[\d.]+/g) || []).map(Number).slice(0, 3);
      };
      const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
      const lum = (rgb) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
      const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
      const chips = [...document.querySelectorAll('#v3-help-honesty .help-honesty-chip.warn')].map((el) => {
        const cs = getComputedStyle(el); const fg = parse(cs.color); const bg = parse(cs.backgroundColor);
        return { text: (el.textContent || '').slice(0, 40), color: cs.color, background: cs.backgroundColor, ratio: Math.round(contrast(fg, bg) * 100) / 100 };
      });
      const skip = document.querySelector('a.skip-link');
      const dialog = document.querySelector('.help-dialog');
      const focusablesOutside = [...document.querySelectorAll('a[href],button,input,select,textarea,[tabindex]:not([tabindex="-1"])')].filter((el) => shown(el) && !(dialog && dialog.contains(el)) && !el.closest('[inert]'));
      return {
        outline: { issues, levels, texts: hs.map((h) => `${h.tagName}:${(h.textContent || '').trim().slice(0, 30)}`) },
        dialogH1: document.querySelectorAll('.help-dialog h1').length,
        chips,
        skipInert: Boolean(skip && (skip.inert === true || skip.closest('[inert]'))),
        skipHasInertAttr: Boolean(skip && (skip.hasAttribute('inert') || skip.closest('[inert]'))),
        focusablesOutsideCount: focusablesOutside.length,
        resultTitleHeights: [...document.querySelectorAll('.help-result-title')].map((el) => +el.getBoundingClientRect().height.toFixed(1)),
        homeHelpQInside: document.querySelectorAll('#v3-help-center .help-q').length,
      };
    });
    evidence.a11y = { home: homeA11y };
    check('helpHomeOutlineStartsAtH1NoSkips', homeA11y.outline.issues.length === 0 && homeA11y.dialogH1 === 1, JSON.stringify(homeA11y.outline));
    check('lightHonestyChipContrastAtLeast4_5', homeA11y.chips.length >= 1 && homeA11y.chips.every((c) => c.ratio >= 4.5), JSON.stringify(homeA11y.chips));
    check('skipLinkAndToastInertWhileHelpOpen', homeA11y.skipInert === true && homeA11y.focusablesOutsideCount === 0, JSON.stringify({ skipInert: homeA11y.skipInert, focusablesOutside: homeA11y.focusablesOutsideCount }));

    // Search → .help-result-title targets ≥24px and heading outline still starts at h1.
    await page.locator('#v3-help-search').fill('restore backup');
    await page.waitForSelector('.help-result-title', { state: 'visible', timeout: 20000 });
    await sleep(300);
    const searchA11y = await page.evaluate(() => {
      const shown = (el) => { if (!el || !el.isConnected) return false; if (el.closest && el.closest('[hidden]')) return false; const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const hs = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter((h) => shown(h) && !h.closest('[inert]'));
      const levels = hs.map((h) => Number(h.tagName[1]));
      const issues = []; if (levels.filter((l) => l === 1).length !== 1) issues.push('h1-count'); if (levels[0] !== 1) issues.push('first:' + levels[0]);
      for (let i = 1; i < levels.length; i += 1) if (levels[i] > levels[i - 1] + 1) issues.push('skip');
      return {
        issues,
        heights: [...document.querySelectorAll('.help-result-title')].map((el) => +el.getBoundingClientRect().height.toFixed(1)),
        widths: [...document.querySelectorAll('.help-result-title')].map((el) => +el.getBoundingClientRect().width.toFixed(1)),
        count: document.querySelectorAll('.help-result-title').length,
      };
    });
    evidence.a11y.search = searchA11y;
    check('helpResultTitleTargetsAtLeast24px', searchA11y.count > 0 && searchA11y.heights.every((h) => h >= 24), JSON.stringify({ count: searchA11y.count, heights: searchA11y.heights.slice(0, 8) }));
    check('helpSearchOutlineStartsAtH1', searchA11y.issues.length === 0, JSON.stringify(searchA11y.issues));

    // Article → visible outline h1 → h2 → h3 (w343 low 003).
    await page.locator('.help-result-title').first().click();
    await page.waitForSelector('.help-article', { state: 'visible', timeout: 15000 });
    await sleep(300);
    const articleA11y = await page.evaluate(() => {
      const shown = (el) => { if (!el || !el.isConnected) return false; if (el.closest && el.closest('[hidden]')) return false; const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const hs = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter((h) => shown(h) && !h.closest('[inert]'));
      const levels = hs.map((h) => Number(h.tagName[1]));
      const issues = []; if (levels.filter((l) => l === 1).length !== 1) issues.push('h1-count'); if (levels[0] !== 1) issues.push('first:' + levels[0]);
      for (let i = 1; i < levels.length; i += 1) if (levels[i] > levels[i - 1] + 1) issues.push(`skip:${levels[i - 1]}->${levels[i]}`);
      return { issues, levels, outline: hs.map((h) => `${h.tagName}:${(h.textContent || '').trim().slice(0, 24)}`) };
    });
    evidence.a11y.article = articleA11y;
    check('helpArticleOutlineStartsAtH1NoSkips', articleA11y.issues.length === 0 && articleA11y.levels[0] === 1 && articleA11y.levels.includes(3), JSON.stringify(articleA11y));
    await shot('04-help-a11y-outline-contrast');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);
    const skipAfterClose = await page.evaluate(() => { const s = document.querySelector('a.skip-link'); return { inert: Boolean(s && s.inert), attr: Boolean(s && s.hasAttribute('inert')) }; });
    check('skipLinkInertReleasedOnClose', skipAfterClose.inert === false && skipAfterClose.attr === false, JSON.stringify(skipAfterClose));

    // --- 6. Settings account: new contextual ? on consequential auth actions (read-only).
    await openSettingsCard('[data-settings-nav="account"]');
    const accountHooks = await page.evaluate(() => {
      const g = (sel) => document.querySelector(sel)?.getAttribute('data-help-id') || null;
      const has = (sel) => Boolean(document.querySelector(sel + ' + .help-q[data-help-trigger="ui.account.sessions"]'));
      return {
        reauth: g('[data-auth-action="reauth"]'), sessions: g('[data-auth-action="sessions"]'),
        lock: g('[data-auth-action="lock"]'), signOutHere: g('[data-auth-action="sign-out-here"]'), signOutAll: g('[data-auth-action="sign-out-all"]'),
        autoLock: g('#v3-auto-lock'), migrationStatus: g('[data-auth-action="migration-status"]'),
        lockTrigger: has('[data-auth-action="lock"]'), signOutHereTrigger: has('[data-auth-action="sign-out-here"]'),
        signOutAllTrigger: has('[data-auth-action="sign-out-all"]'), autoLockTrigger: has('#v3-auto-lock'),
        triggers: document.querySelectorAll('.help-q[data-help-trigger="ui.account.sessions"]').length,
      };
    });
    evidence.a11y.accountHooks = accountHooks;
    check('accountSessionHooksAndConsequentialTriggers', accountHooks.reauth === 'ui.account.sessions' && accountHooks.sessions === 'ui.account.sessions' && accountHooks.lock === 'ui.account.sessions' && accountHooks.signOutHere === 'ui.account.sessions' && accountHooks.signOutAll === 'ui.account.sessions' && accountHooks.autoLock === 'ui.account.sessions' && accountHooks.migrationStatus === 'diagnostics.check' && accountHooks.lockTrigger && accountHooks.signOutHereTrigger && accountHooks.signOutAllTrigger && accountHooks.autoLockTrigger && accountHooks.triggers === 4, JSON.stringify(accountHooks));
    await shot('02-settings-account-hooks');
    await page.locator('[data-auth-action="sign-out-all"] + .help-q').first().click();
    await page.waitForSelector('#help-context-title', { state: 'visible', timeout: 10000 });
    await sleep(200);
    const signOutCtx = await page.evaluate(() => ({
      id: document.querySelector('.help-context')?.getAttribute('data-help-context-id') || null,
      title: document.getElementById('help-context-title')?.textContent || '',
      accountStillVisible: Boolean(document.getElementById('v3-account-button')),
      path: location.pathname,
    }));
    check('signOutEverywhereHelpIsContextualAndDidNotSignOut', signOutCtx.id === 'ui.account.sessions' && /Account, sessions and sign-out/.test(signOutCtx.title) && signOutCtx.accountStillVisible && signOutCtx.path === '/v3', JSON.stringify(signOutCtx));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);
    const signOutFocus = await page.evaluate(() => ({
      trigger: document.activeElement?.getAttribute?.('data-help-trigger') || null,
      action: document.activeElement?.previousElementSibling?.getAttribute?.('data-auth-action') || null,
      isHelpQ: Boolean(document.activeElement?.classList?.contains('help-q')),
    }));
    check('signOutHelpFocusReturnsToItsTrigger', signOutFocus.trigger === 'ui.account.sessions' && signOutFocus.action === 'sign-out-all' && signOutFocus.isHelpQ, JSON.stringify(signOutFocus));
    const cookieAfter = (await context.cookies()).find((cookie) => cookie.name === 'shall_web_session')?.value || '';
    check('signOutHelpDidNotChangeTheSession', cookieAfter === ownerSessionCookie && Boolean(cookieAfter), 'session cookie unchanged after ? click');

    // --- 7. Settings updates: disabled channel/check controls are mapped + contextual; Refresh stays data-only.
    await openSettingsCard('[data-settings-nav="updates"]');
    const updateHooks = await page.evaluate(() => ({
      channels: [...document.querySelectorAll('[data-update-action="channel"]')].map((el) => ({ helpId: el.getAttribute('data-help-id'), disabled: el.disabled === true })),
      check: (() => { const el = document.querySelector('[data-update-action="check"]'); return el ? { helpId: el.getAttribute('data-help-id'), disabled: el.disabled === true } : null; })(),
      refresh: document.querySelector('[data-update-action="refresh"]')?.getAttribute('data-help-id') || null,
      triggers: document.querySelectorAll('.help-q[data-help-trigger="ui.updates.unavailable"]').length,
      triggerAfterCheck: Boolean(document.querySelector('[data-update-action="check"] + .help-q[data-help-trigger="ui.updates.unavailable"]')),
    }));
    evidence.a11y.updateHooks = updateHooks;
    check('disabledUpdateControlsMappedWithContextualTrigger', updateHooks.channels.length === 3 && updateHooks.channels.every((c) => c.helpId === 'ui.updates.unavailable' && c.disabled) && updateHooks.check && updateHooks.check.helpId === 'ui.updates.unavailable' && updateHooks.check.disabled && updateHooks.refresh === 'diagnostics.check' && updateHooks.triggers === 4 && updateHooks.triggerAfterCheck, JSON.stringify(updateHooks));
    await page.locator('[data-update-action="check"] + .help-q').click();
    await page.waitForSelector('#help-context-title', { state: 'visible', timeout: 10000 });
    await sleep(200);
    const updateCtx = await page.evaluate(() => ({ id: document.querySelector('.help-context')?.getAttribute('data-help-context-id') || null, title: document.getElementById('help-context-title')?.textContent || '' }));
    check('disabledUpdateHelpExplainsUnavailable', updateCtx.id === 'ui.updates.unavailable' && /unavailable/i.test(updateCtx.title), JSON.stringify(updateCtx));
    await closeHelp();

    // --- 8. Plugins: discover favorites/search + health state filters hooked per control.
    await openNav('tool:plugins');
    await page.waitForSelector('#v3-view [data-plugin-tab="discover"]', { state: 'visible', timeout: 15000 });
    await sleep(800);
    const discoverHooks = await page.evaluate(() => {
      const fav = [...document.querySelectorAll('#v3-view [data-pd-action="favorite"]')];
      return {
        favorites: fav.length, favoritesHooked: fav.every((el) => el.getAttribute('data-help-id') === 'surface.settings.plugins'),
        search: document.querySelector('#shall-pd-search')?.getAttribute('data-help-id') || null,
        view: [...document.querySelectorAll('#v3-view [data-pd-action="set-view"]')].every((el) => el.getAttribute('data-help-id') === 'surface.settings.plugins'),
        layout: [...document.querySelectorAll('#v3-view [data-pd-action="set-layout"]')].every((el) => el.getAttribute('data-help-id') === 'surface.settings.plugins'),
        groups: [...document.querySelectorAll('#v3-view [data-pd-action="set-group"]')].length,
      };
    });
    check('pluginDiscoverRoutineControlsHooked', discoverHooks.favorites === 40 && discoverHooks.favoritesHooked && discoverHooks.search === 'surface.settings.plugins' && discoverHooks.view && discoverHooks.layout && discoverHooks.groups === 9, JSON.stringify(discoverHooks));
    await page.locator('#v3-view [data-plugin-tab="health"]').first().click();
    await page.waitForSelector('#v3-view [data-plugin-health-action="recheck"]', { state: 'visible', timeout: 20000 });
    await sleep(500);
    const healthHooks = await page.evaluate(() => {
      const states = [...document.querySelectorAll('#v3-view [data-plugin-health-action="set-state"]')];
      return {
        states: states.length, allHooked: states.every((el) => el.getAttribute('data-help-id') === 'diagnostics.check'),
        search: document.querySelector('#shall-ph-search')?.getAttribute('data-help-id') || null,
        category: document.querySelector('#shall-ph-category')?.getAttribute('data-help-id') || null,
        sort: document.querySelector('#shall-ph-sort')?.getAttribute('data-help-id') || null,
      };
    });
    check('pluginHealthRoutineControlsHooked', healthHooks.states === 10 && healthHooks.allHooked && healthHooks.search === 'diagnostics.check' && healthHooks.category === 'diagnostics.check' && healthHooks.sort === 'diagnostics.check', JSON.stringify(healthHooks));

    // --- 9. Mobile 390: hooks still >=24, dialog fits, no horizontal overflow.
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(500);
    const mobile = await page.evaluate(() => {
      const qs = [...document.querySelectorAll('.help-q')].filter((el) => el.getClientRects().length > 0);
      return {
        viewport: window.innerWidth, scrollWidth: document.documentElement.scrollWidth,
        qCount: qs.length, qBelow24: qs.filter((el) => { const r = el.getBoundingClientRect(); return r.width < 24 || r.height < 24; }).length,
      };
    });
    check('mobile390NoHorizontalOverflow', mobile.scrollWidth <= mobile.viewport + 1, JSON.stringify(mobile));
    check('mobileHelpQAllAtLeast24', mobile.qBelow24 === 0, JSON.stringify(mobile));
    await page.keyboard.press('F1');
    await page.waitForSelector('#v3-help-center:not([hidden])', { state: 'visible', timeout: 10000 });
    await sleep(500);
    const mobileDialog = await page.evaluate(() => {
      const r = document.querySelector('.help-dialog')?.getBoundingClientRect();
      return { vw: window.innerWidth, dialogW: r ? Math.round(r.width) : null, overflow: document.documentElement.scrollWidth > window.innerWidth + 1, articles: document.querySelectorAll('.help-home-article').length };
    });
    check('mobile390HelpDialogFits', mobileDialog.dialogW !== null && mobileDialog.dialogW <= mobileDialog.vw && !mobileDialog.overflow && mobileDialog.articles > 0, JSON.stringify(mobileDialog));
    await shot('05-mobile-help');
    await closeHelp();

    // --- 10. Read-only / fixture final.
    const goalFinal = runtime.db.prepare('SELECT state FROM goals WHERE id = ?').get(seeded.goalId)?.state;
    const promptFinal = runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(seeded.promptId)?.status;
    check('fixtureGoalStillActivePromptStillQueued', goalFinal === 'active' && promptFinal === 'queued', JSON.stringify({ goalFinal, promptFinal }));
    check('helpInteractionsIssuedNoMutatingRequest', mutatingRequests.length === 0, JSON.stringify(mutatingRequests.slice(0, 20)));
    check('zeroPageErrors', diagnostics.pageErrors.length === 0, JSON.stringify(diagnostics.pageErrors.slice(0, 3)));
    const unexpectedHttp = diagnostics.httpErrors.filter((e) => !e.includes('/api/v1/updates/status') && !e.includes('/api/v1/help/status'));
    check('onlyExpectedHttpErrors', unexpectedHttp.length === 0, JSON.stringify(unexpectedHttp.slice(0, 10)));

    // --- 11. Before/after from the committed inventory re-run evidence.
    if (existsSync(INVENTORY_EVIDENCE_PATH)) {
      const after = JSON.parse(readFileSync(INVENTORY_EVIDENCE_PATH, 'utf8'));
      evidence.after = {
        evidenceFile: 'reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json',
        counts: after.counts, questionMarkTriggerCount: after.helpUi?.questionMarkTriggerCount ?? null,
        finishedAt: after.finishedAt, worker: after.worker,
      };
      check('afterInventoryHookCountAtLeast850', after.counts.withHelpHook >= 850, JSON.stringify(after.counts));
      check('afterInventoryCoverageAtLeast95Percent', after.counts.helpHookCoveragePercent >= 95, JSON.stringify({ pct: after.counts.helpHookCoveragePercent }));
      // W761-F8: the tracked inventory snapshot is now 1039/997/42 (95.96%
      // RED) with 164 ? triggers (SW-627 refresh after the PWR hooks). The
      // old 37-remaining / 101-102-trigger expectations predated that refresh.
      check('afterInventoryOnly42Remaining', after.counts.missingHelpHooks === 42 && after.counts.status === 'RED', JSON.stringify(after.counts));
      check('afterInventoryTriggerCount164', (after.helpUi?.questionMarkTriggerCount ?? 0) === 164, JSON.stringify({ triggers: after.helpUi?.questionMarkTriggerCount, note: 'SW-627: 164 ? triggers in the tracked snapshot' }));
    } else {
      check('afterInventoryEvidencePresent', false, 'missing re-run inventory evidence');
    }

    evidence.a11y.findings = [
      { id: 'V10-H04-A11Y-001', severity: 'medium', status: 'fixed-verified-here', note: '.help-q now 24x24 and .help-result-title min-height:24px + padding-block:2px; live measurements in rendered.helpQMin and a11y.search.heights.' },
      { id: 'V10-H04-A11Y-002', severity: 'low', status: 'fixed-verified-here', note: 'a.skip-link and #v3-toast are included in helpSetBackgroundInert(true/false); live skipInert and focusablesOutsideCount checks.' },
      { id: 'V10-H04-A11Y-003', severity: 'low', status: 'fixed-verified-here', note: 'Help dialog title is h1; home group / contextual / error headings are h2 (article stays h2 -> h3); live outline checks in a11y.home/search/article.' },
      { id: 'V10-H04-A11Y-004', severity: 'medium', status: 'fixed-verified-here', note: '.help-honesty-chip.warn background is solid var(--surface-2) instead of the 10% orange tint; computed contrast measured in a11y.home.chips.' },
      { id: 'V10-H04-A11Y-005', severity: 'medium', status: 'fixed-verified-here', note: 'closeHelpCenter re-creates missing openers + re-applies hooks then re-resolves by id / data-help-trigger+queue-row / data-help-open after a 2.8s poll: focusReturn checks.' },
      { id: 'V10-H04-A11Y-006', severity: 'medium', status: 'fixed-verified-here', note: 'syncHelpHooks selects queue.send-now.disabled when the hooked control is disabled and retunes the single sibling ?; disabledContextual checks.' },
    ];
    evidence.limits = [
      'Headless Chromium only, one synthetic fixture (one project, one active goal, one queued prompt, scheduler off). Other data sets may render different controls.',
      'before = committed SW-338 inventory evidence (689/915, 226 missing, 88 ?); after = the refreshed opt-in w303 inventory evidence at reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json (SW-527: 898/935, 37 missing, 102 ?; 897/934/101 in the other run). The ±1 is the fixture plugin health state (Git blocked vs retry); the SW-527 delta removes the last missing select hook and adds five dedicated new-UI ? triggers.',
      '37 routine low-risk controls remain unhooked (appearance/theme/language/experience-mode/search/palette/collapse plus the canonical registry summary and migration rollback): no honest help-source anchor exists for those capabilities. The overall H08 gate stays RED.',
      'The w343 independent Help Center a11y audit lives on its own branch and was not run from this branch; its six findings are fixed in product code and covered by this test, but the independent audit must be re-run after merge to re-issue its verdict.',
      'w343 node-identity opener checks may compare against a detached old node; our fix re-resolves the live equivalent by stable identity (the finding remedy), so the audit assertion should compare stable identity after the merge.',
      'DOM-based checks are not a physical screen-reader, WKWebView or native macOS F1 tooltip/F1 menu proof; the WCAG 2.5.8 spacing exception was not evaluated.',
      'No real project/user/model data is used; loopback IdP only; no external network.',
      'Incidental expected 503s: /api/v1/updates/status from the temp profile.',
    ];
    evidence.ok = checks.every((c) => c.ok);
    if (!evidence.ok) {
      const failed = checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`);
      throw new Error(`help-hooks remaining live checks failed: ${failed.join(' | ').slice(0, 3000)}`);
    }
  } catch (error) {
    evidence.error = { message: String(error && error.message || error).slice(0, 2000), stack: String(error && error.stack || '').slice(0, 4000) };
    throw error;
  } finally {
    try { if (page && !page.isClosed()) await page.close(); } catch { /* best effort */ }
    try { if (context) await context.close(); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((r) => server.close(r)); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') idp.close(); } catch { /* best effort */ }
    try { if (runtime && runtime.db && typeof runtime.db.close === 'function') runtime.db.close(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }

    evidence.finishedAt = new Date().toISOString();
    evidence.screenshots = screenshots;
    evidence.tests = {
      file: 'apps/local-runtime/test/v10-help-hooks-remaining.test.js',
      optIn: RUN_LIVE,
      defaultRun: 'always-on static/VM tests run; live Chromium is skipped unless SHALL_V10_HELP_HOOKS_REMAINING_LIVE=1',
      thisRun: RUN_LIVE ? 'live Chromium remaining hooks + w343 a11y fixes' : 'not run (live skipped)',
    };
    evidence.checkCount = checks.length;
    evidence.failedChecks = checks.filter((c) => !c.ok).map((c) => c.name);
    let serialized = JSON.stringify(evidence, null, 2);
    if (ownerSessionCookie && serialized.includes(ownerSessionCookie)) serialized = serialized.split(ownerSessionCookie).join('[redacted-session-cookie]');
    if (serialized.includes(CLIENT_SECRET)) serialized = serialized.split(CLIENT_SECRET).join('[redacted-test-only-secret]');
    mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${serialized}\n`);
    for (const [key, value] of savedShallEnv) process.env[key] = value;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_') && !savedShallEnv.has(key)) delete process.env[key];
    t.diagnostic(`evidence: ${EVIDENCE_PATH}`);
  }
});
