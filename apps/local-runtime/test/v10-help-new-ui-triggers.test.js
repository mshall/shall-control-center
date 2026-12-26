// V7.1 H04/H08 — SW-527: real contextual `?` help triggers for the new owner
// UIs. Release Provenance (open + refresh), Context Quality (refresh) and
// Project Health (refresh + project select, the former 38th missing hook) now
// carry dedicated ui.v7.* helpIds and sibling `?` buttons anchored to the
// dedicated v1.4.0 EN+AR articles (release-provenance, context-quality,
// project-health). No external URL, no network needed to open the card.
//
// This test is always-on static + Node VM; it re-checks the committed H08
// inventory snapshot (975/937/38, 96.10%, RED) and the current validation pins
// (w599 batch-reconciled after w596's v1.4.2 Workspace/rich/Steer/restore
// trigger wiring moved the counts from 935/898/37 to 975/937/38 and the static
// table from 264/63/122 to 307/84/133). Help review state is unchanged:
// reviewed:false, 18 critical / 0 independent, coverage RED, benchmark
// unreviewed — never a release claim.
//
// Run: node --test --test-reporter=spec apps/local-runtime/test/v10-help-new-ui-triggers.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { buildHelpIndex, getHelpArticle } from '../../../packages/shall-product/src/helpCenter.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CLIENT_PATH = join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js');
const HELP_SOURCE_PATH = join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const INVENTORY_PATH = join(REPO_ROOT, 'reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json');
const VALIDATION_PATH = join(REPO_ROOT, 'reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json');
const CLIENT = readFileSync(CLIENT_PATH, 'utf8');
const HELP_SOURCE = JSON.parse(readFileSync(HELP_SOURCE_PATH, 'utf8'));
const HELP_INDEX = buildHelpIndex(HELP_SOURCE);
const INVENTORY = JSON.parse(readFileSync(INVENTORY_PATH, 'utf8'));
const VALIDATION = JSON.parse(readFileSync(VALIDATION_PATH, 'utf8'));

const NEW_UI = Object.freeze([
  { action: 'data-v7release-open=1', attr: 'data-v7release-open', helpId: 'ui.v7.releaseProvenance.open', slug: 'release-provenance', anchor: 'what', surface: 'settings:build' },
  { action: 'data-v7release-refresh', attr: 'data-v7release-refresh', helpId: 'ui.v7.releaseProvenance.refresh', slug: 'release-provenance', anchor: 'read', surface: 'settings:v7-controls' },
  { action: 'data-v7cq-refresh', attr: 'data-v7cq-refresh', helpId: 'ui.v7.contextQuality.refresh', slug: 'context-quality', anchor: 'read', surface: 'settings:v7-controls' },
  { action: 'data-v7ph-refresh', attr: 'data-v7ph-refresh', helpId: 'ui.v7.projectHealth.refresh', slug: 'project-health', anchor: 'read', surface: 'settings:v7-controls' },
  { action: 'data-v7ph-project', attr: 'data-v7ph-project', helpId: 'ui.v7.projectHealth.project', slug: 'project-health', anchor: 'read', surface: 'settings:v7-controls' },
]);

function parseArray(name) {
  const start = CLIENT.indexOf(`const ${name} = [`);
  assert.ok(start > 0, `${name} exists`);
  const end = CLIENT.indexOf('\n];\n', start);
  assert.ok(end > start, `${name} terminates`);
  return vm.runInNewContext(`(${CLIENT.slice(CLIENT.indexOf('[', start), end + 2)})`, {});
}
function parseExtraEntries() {
  const start = CLIENT.indexOf('const HELP_EXTRA_ENTRIES = ');
  assert.ok(start > 0);
  const brace = CLIENT.indexOf('{', start);
  const end = CLIENT.indexOf('\n};\n', brace);
  const raw = CLIENT.slice(brace, end + 2);
  return { entries: vm.runInNewContext(`(${raw})`, {}), raw, start, end: end + 2 };
}

const HOOK_SPECS_EXPANDED = parseArray('HELP_HOOK_SPECS_EXPANDED');
const EXTRA = parseExtraEntries();
const ENTRIES = EXTRA.entries;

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
  const fetchCalls = [];
  const context = vm.createContext({
    console, URL, URLSearchParams, document,
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    location, history, navigator, window,
    fetch: async (url) => { fetchCalls.push(String(url)); throw new Error('no network in the static help UI VM test'); },
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: noop,
    requestAnimationFrame: () => 0, matchMedia: window.matchMedia,
    confirm: () => true, prompt: () => null, alert: noop,
    innerWidth: 1200, innerHeight: 800, renderShallLogo: () => '',
  });
  const start = CLIENT.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = CLIENT.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  vm.runInContext(CLIENT.slice(start, stop), context, { filename: 'v3-client.js' });
  return { context, fetchCalls };
}

test('SW-527 static — five dedicated ui.v7.* hook specs with trigger:true cover the five new-UI controls; all ids resolve to real EN+AR anchors', () => {
  for (const ui of NEW_UI) {
    const spec = HOOK_SPECS_EXPANDED.find((entry) => entry.selector === `[${ui.attr}]`);
    assert.ok(spec, `hook spec for [${ui.attr}] exists`);
    assert.equal(spec.helpId, ui.helpId);
    assert.equal(spec.trigger, true);
    const entry = ENTRIES[ui.helpId];
    assert.ok(entry, `${ui.helpId} is in HELP_EXTRA_ENTRIES`);
    assert.equal(entry.slug, ui.slug);
    assert.equal(entry.anchor, ui.anchor);
    assert.equal(entry.tier, 'routine');
    assert.ok(entry.en && entry.en.title && entry.en.answer && entry.ar && entry.ar.title && entry.ar.answer, `${ui.helpId} bilingual`);
    assert.notEqual(entry.en.title, entry.ar.title, `${ui.helpId} is localized`);
    for (const loc of ['en', 'ar']) {
      const article = getHelpArticle(HELP_INDEX, ui.slug, loc);
      assert.ok(article, `${ui.slug} exists in ${loc}`);
      assert.ok((article.body || []).some((part) => part && part.id === ui.anchor), `${ui.slug}#${ui.anchor} is a real ${loc} section`);
    }
  }
  // The previous combined selector no longer covers any new-UI control.
  const generic = HOOK_SPECS_EXPANDED.find((entry) => entry.helpId === 'diagnostics.check' && /data-v7-readiness-refresh/.test(entry.selector));
  assert.ok(generic && !/data-v7release|data-v7cq|data-v7ph/.test(generic.selector), 'generic v7 refresh spec is separated from the new-UI controls');
  // Exact table pins at the SW-627 snapshot (SW-614 324/95/140 + 60 PWR specs).
  assert.equal(HOOK_SPECS_EXPANDED.length, 384);
  assert.equal(new Set(HOOK_SPECS_EXPANDED.map((entry) => entry.selector)).size, 384);
  assert.equal(HOOK_SPECS_EXPANDED.filter((entry) => entry.trigger).length, 132);
  assert.equal(new Set(HOOK_SPECS_EXPANDED.map((entry) => entry.helpId)).size, 176);
  assert.equal(parseArray('HELP_HOOK_SPECS').length, 18, 'original hook specs unchanged');
  // Every new-UI selector attribute is rendered on a real control in the client.
  for (const attr of ['data-v7release-open', 'data-v7release-refresh', 'data-v7cq-refresh', 'data-v7ph-refresh']) {
    assert.match(CLIENT, new RegExp(`<button[^>]*${attr}`), `${attr} rendered on a <button>`);
  }
  assert.match(CLIENT, /<select[^>]*data-v7ph-project/, 'data-v7ph-project rendered on a <select>');
  // No duplicate element ids among the five new-UI control ids (and they are unique strings in the source).
  const ids = ['v3-v7-release-refresh', 'v3-v7-context-quality-refresh', 'v3-v7-project-health-project', 'v3-v7-project-health-refresh'];
  for (const id of ids) assert.equal((CLIENT.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1, `${id} id appears once`);
});

test('SW-527 VM — hook application adds data-help-id to each new control and one sibling ? button with an accessible aria-label; idempotent', () => {
  const { context } = createClientVm();
  const attrs = new Map();
  const makeFake = (tag) => {
    const a = new Map();
    return {
      tagName: tag.toUpperCase(), parentNode: null, _nextSibling: null, children: [], type: '', textContent: '', className: '', disabled: false,
      get nextSibling() { return this._nextSibling; },
      getAttribute(k) { return a.has(k) ? a.get(k) : null; },
      setAttribute(k, v) { a.set(k, String(v)); },
      removeAttribute(k) { a.delete(k); },
      hasAttribute(k) { return a.has(k); },
      closest() { return null; }, querySelectorAll() { return []; },
      appendChild(node) { this.insertBefore(node, null); return node; },
      insertBefore(node, ref) {
        const i = ref ? this.children.indexOf(ref) + 1 : this.children.length;
        node.parentNode = this; this.children.splice(i, 0, node);
        for (let j = 0; j < this.children.length; j += 1) this.children[j]._nextSibling = this.children[j + 1] || null;
        return node;
      },
    };
  };
  const created = [];
  context.document.createElement = (tag) => { const el = makeFake(tag); created.push(el); return el; };
  for (const ui of NEW_UI) {
    const control = makeFake(ui.attr === 'data-v7ph-project' ? 'select' : 'button');
    const parent = makeFake('div');
    parent.children = [control]; parent.insertBefore = parent.insertBefore.bind(parent);
    control.parentNode = parent;
    context.document.querySelectorAll = (sel) => (sel === `[${ui.attr}]` ? [control] : []);
    context.helpApplyExpandedHooks();
    assert.equal(control.getAttribute('data-help-id'), ui.helpId, `${ui.attr} gets data-help-id`);
    assert.equal(control.getAttribute('data-help-hooked'), `x:${ui.helpId}`);
    assert.equal(parent.children.length, 2, `${ui.attr} gets exactly one ? sibling`);
    const trig = parent.children[1];
    assert.equal(trig.tagName, 'BUTTON');
    assert.equal(trig.type, 'button');
    assert.equal(trig.getAttribute('data-help-trigger'), ui.helpId);
    assert.equal(trig.getAttribute('data-help-id'), ui.helpId);
    assert.equal(trig.textContent, '?');
    assert.equal(trig.getAttribute('aria-label'), `Help: ${ENTRIES[ui.helpId].en.title}`);
    assert.equal(trig.getAttribute('title'), trig.getAttribute('aria-label'));
    assert.equal(attrs.has(ui.helpId), false);
    attrs.set(ui.helpId, trig);
    // Idempotent second sweep: no duplicate trigger.
    context.helpApplyExpandedHooks();
    assert.equal(parent.children.length, 2, `${ui.attr} second sweep adds no duplicate`);
  }
  // Trigger labels localize when the document is Arabic.
  context.document.documentElement.lang = 'ar';
  for (const ui of NEW_UI) {
    const label = context.helpTriggerLabel(ui.helpId);
    assert.ok(label.startsWith('مساعدة: '), `${ui.helpId} Arabic trigger label`);
    assert.ok(label.includes(ENTRIES[ui.helpId].ar.title));
  }
});

test('SW-527 VM — contextual help opens each new article anchor from embedded data with zero network and no external URL', () => {
  assert.equal(/https?:\/\//.test(EXTRA.raw), false, 'embedded contextual registry has no external URL');
  assert.equal(/\bfetch\s*\(|XMLHttpRequest|WebSocket/.test(EXTRA.raw), false, 'embedded registry makes no network call');
  const { context, fetchCalls } = createClientVm();
  vm.runInContext("HELP_UI_STATE.open = true; HELP_UI_STATE.locale = 'en'; HELP_UI_STATE.view = 'home'; HELP_UI_STATE.stack = []; HELP_UI_STATE.contextual = null; HELP_UI_STATE.error = null;", context);
  for (const ui of NEW_UI) {
    context.openHelpContextual(ui.helpId);
    const state = JSON.parse(vm.runInContext("JSON.stringify({ view: HELP_UI_STATE.view, helpId: HELP_UI_STATE.contextual.helpId, slug: HELP_UI_STATE.contextual.entry.slug, anchor: HELP_UI_STATE.contextual.entry.anchor })", context));
    assert.deepEqual(state, { view: 'contextual', helpId: ui.helpId, slug: ui.slug, anchor: ui.anchor });
    assert.equal(fetchCalls.length, 0, `${ui.helpId} opens with zero fetch calls`);
    const html = context.helpContextualHtml();
    assert.ok(html.includes(`data-help-context-id="${ui.helpId}"`));
    assert.ok(html.includes(`data-help-context-article="${ui.slug}#${ui.anchor}"`), `${ui.helpId} links to the real article anchor`);
    assert.ok(html.includes(ENTRIES[ui.helpId].en.title), `${ui.helpId} renders its EN title`);
    assert.equal(/https?:\/\//.test(html), false, 'rendered card has no external URL');
  }
  // Arabic renders the AR title from embedded data, still zero fetch.
  vm.runInContext("HELP_UI_STATE.locale = 'ar';", context);
  context.openHelpContextual('ui.v7.projectHealth.project');
  const ar = context.helpContextualHtml();
  assert.ok(ar.includes(ENTRIES['ui.v7.projectHealth.project'].ar.title));
  assert.equal(fetchCalls.length, 0);
  // The click handler dispatches data-help-trigger buttons to openHelpContextual.
  assert.match(CLIENT, /const trigger = t\.closest\('\[data-help-trigger\]'\);\s*\n\s*if \(trigger\) \{ e\.preventDefault\(\); e\.stopPropagation\(\); openHelpContextual\(/);
});

test('SW-627 rendered inventory — committed H08 evidence is 1039/997/42 (95.96%, RED) with 164 ? triggers and the new-UI rows hooked; 5 new ? triggers', () => {
  const c = INVENTORY.counts;
  assert.deepEqual([c.totalControls, c.withHelpHook, c.missingHelpHooks, c.helpHookCoveragePercent, c.status, c.ok], [1039, 997, 42, 95.96, 'RED', false]);
  assert.equal(INVENTORY.worker, 'w627-pwr-live-help-pins');
  assert.equal(INVENTORY.baseCommit, '5f847405');
  assert.equal(INVENTORY.inventory.items.length, 1039);
  assert.equal(INVENTORY.helpUi.questionMarkTriggerCount, 164);
  assert.equal(INVENTORY.helpUi.dataHelpIdElementsInFinalDom, 443);
  assert.equal(INVENTORY.helpUi.ariaDescribedByControls, 18);
  assert.equal(INVENTORY.helpUi.ariaDescribedByHelpControls, 0);
  const items = INVENTORY.inventory.items;
  for (const ui of NEW_UI) {
    const row = items.find((item) => item.action === ui.action);
    assert.ok(row, `inventory row ${ui.action}`);
    assert.equal(row.surfaceId, ui.surface);
    assert.equal(row.helpId, ui.helpId);
    assert.equal(row.helpHookKind, 'data-help-id');
    assert.equal(row.helpHookVia, 'self');
    assert.equal(row.dataAttributes['data-help-id'], ui.helpId);
    const trigger = items.find((item) => item.action === `data-help-trigger=${ui.helpId}`);
    assert.ok(trigger, `rendered ? trigger for ${ui.helpId}`);
    assert.equal(trigger.helpId, ui.helpId);
    assert.equal(trigger.role, 'button');
    assert.equal(trigger.label, `Help: ${ENTRIES[ui.helpId].en.title}`);
    assert.equal(trigger.ariaLabel, `Help: ${ENTRIES[ui.helpId].en.title}`);
    assert.equal(trigger.title, trigger.ariaLabel);
  }
  assert.equal(items.filter((item) => String(item.action).startsWith('data-help-trigger=ui.v7.')).length, 5);
  const missing = items.filter((item) => !item.helpHookKind);
  assert.equal(missing.length, 42);
  assert.equal(missing.some((item) => item.action === 'data-v7ph-project'), false, 'the former 38th missing hook (Project select) is hooked');
  assert.equal(missing.some((item) => item.action === 'data-v7qe-refresh' && item.surfaceId === 'settings:v7-controls'), true, 'the w596 QA-evidence button is the one new missing hook');
  assert.equal(INVENTORY.inventory.surfaces.find((surface) => surface.surfaceId === 'settings:v7-controls').missingHelpHooks, 1);
  const ids = items.map((item) => item.elementId).filter(Boolean);
  const idsBySurface = new Map();
  for (const item of items) {
    if (!item.elementId) continue;
    if (!idsBySurface.has(item.surfaceId)) idsBySurface.set(item.surfaceId, []);
    idsBySurface.get(item.surfaceId).push(item.elementId);
  }
  for (const [surfaceId, surfaceIds] of idsBySurface) {
    assert.equal(new Set(surfaceIds).size, surfaceIds.length, `no duplicate rendered element ids within ${surfaceId}`);
  }
  assert.ok(ids.length >= new Set(ids).size, 'mutually exclusive account-security dialogs may reuse their fixed modal control ids');
  assert.equal(INVENTORY.negativeControl.baseline.status, 'RED');
  assert.equal(INVENTORY.negativeControl.oneSyntheticHook.withHelpHook, 998);
  assert.equal(INVENTORY.negativeControl.allSyntheticHooks.status, 'GREEN');
});

test('SW-527 pins — validation evidence re-pins the changed hashes; help review state stays unreviewed / RED / no release claim; archived w487 snapshot untouched', () => {
  const sha = (rel) => createHash('sha256').update(readFileSync(join(REPO_ROOT, rel))).digest('hex');
  assert.equal(VALIDATION.pinnedInputs.v3ClientSha256, sha('apps/local-runtime/src/v3-client.js'));
  assert.equal(VALIDATION.pinnedInputs.h08InventorySha256, sha('reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json'));
  // w667: the sealed validation snapshot keeps the historical v1.4.6 source pin;
  // the live source digest is pinned here as a separate current claim.
  assert.equal(VALIDATION.pinnedInputs.helpSourceSha256, 'cda7202db5071dd6d7a1d85980727404ea02d0018ccf98d7cf122b6096a144d2');
  assert.equal(sha('docs/help/shall-help.v1.json'), '0258c2a914bdf58a02e901e68b3069e568ca211ffe961d13bb095198418cff7f');
  assert.notEqual(VALIDATION.pinnedInputs.helpSourceSha256, sha('docs/help/shall-help.v1.json'));
  assert.equal(VALIDATION.pinnedInputs.v3ClientSha256, '0e9e6d2c0ad9ee989dbd07be5ead7b538d3b89967eb176269c8beddcf17e4fd3');
  assert.equal(VALIDATION.pinRefreshW617.v3Client.afterSha256, '42308fa9f8b646b7a68d9836e4db751e5db6c879e9e0a59fa8dd709e2f2b2718');
  assert.equal(VALIDATION.pinnedInputs.h08InventorySha256, '5b275cfa7b6b2caac83e712d1a330fe536998e922514fbd3936b64073de8a48c');
  assert.equal(VALIDATION.pinRefreshW627.v3Client.afterSha256, '915129a9c9001e6cf6c223ccf602f4ee1c46cb62b85d3c71a3f81cd6ba6b0a8f'); // historical; superseded by w633
  assert.equal(VALIDATION.pinRefreshW627.h08Inventory.afterSha256, VALIDATION.pinnedInputs.h08InventorySha256);
  // PWR-HELP-V145 (Help v1.4.5): the content-only refresh re-pins help source
  // and the regenerated v3-client embed; H08 inventory/counts/hook table unchanged.
  assert.equal(VALIDATION.pinRefreshW633.v3Client.afterSha256, 'aa84a9219459d24b3dd082d63f519b0f512173e3fc799161e81ab9b03f6cb755'); // historical; superseded by w635
  assert.equal(VALIDATION.pinRefreshW633.helpSource.version, '1.4.5');
  assert.equal(VALIDATION.pinRefreshW633.h08InventoryUnchanged, true);
  assert.equal(VALIDATION.pinRefreshW633.noUiHookChanges, true);
  assert.equal(VALIDATION.pinRefreshW633.reviewUnchanged.reviewed, false);
  // PWR-HELP-V146-FIXES (Help v1.4.6): documentation-accuracy wording only; the
  // generated embed and help source pins move again, H08 counts/hook table stay.
  assert.equal(VALIDATION.pinRefreshW635.v3Client.afterSha256, '6c3bc6b6732c7b780fd0ec83a10387a33f8029efbf98bb74f1a001255bf61c9e'); // historical; superseded by w648
  assert.equal(VALIDATION.pinRefreshW635.helpSource.version, '1.4.6');
  assert.equal(VALIDATION.pinRefreshW635.h08InventoryUnchanged, true);
  assert.equal(VALIDATION.pinRefreshW635.noUiHookChanges, true);
  assert.equal(VALIDATION.pinRefreshW635.reviewUnchanged.reviewed, false);
  // W646-O2: the qualification-evidence UI copy-only fix re-pins the current
  // v3-client; the Help source/content, H08 counts and review state do not move.
  const w648 = VALIDATION.pinRefreshW648;
  assert.equal(w648.v3Client.beforeSha256, '6c3bc6b6732c7b780fd0ec83a10387a33f8029efbf98bb74f1a001255bf61c9e');
  assert.equal(w648.v3Client.afterSha256, 'df8708fc38d29bc5cf8b85d85aa9a837600cde0bd0251f40bfb54da6c8f8eac3');
  assert.notEqual(w648.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w648 pin was superseded by the w649 pin refresh');
  assert.equal(w648.v3Client.bytes, 2830838);
  assert.equal(w648.v3Client.lines, 33239);
  assert.equal(w648.helpContentEdited, false);
  assert.equal(w648.noUiHookChanges, true);
  assert.equal(w648.h08InventoryUnchanged, true);
  assert.equal(w648.reviewUnchanged.reviewed, false);
  // W649: the fourth wired core (permissionRehearsal) wiring and its UI copy
  // re-pin only the current v3-client; Help content/counts/review do not move.
  const w649 = VALIDATION.pinRefreshW649;
  assert.equal(w649.v3Client.beforeSha256, 'df8708fc38d29bc5cf8b85d85aa9a837600cde0bd0251f40bfb54da6c8f8eac3');
  assert.notEqual(w649.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w649 pin was superseded by the w652 pin refresh');
  assert.equal(w649.v3Client.afterSha256, '0654995c52de51cb975fe2998fc9d6cc411dfbc5d72712e84aeb6e9a18dc2c16');
  assert.equal(w649.v3Client.bytes, 2831267);
  assert.equal(w649.v3Client.lines, 33240);
  assert.equal(w649.helpContentEdited, false);
  assert.equal(w649.noUiHookChanges, true);
  assert.equal(w649.h08InventoryUnchanged, true);
  assert.equal(w649.reviewUnchanged.reviewed, false);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW649, 'w649-permission-rehearsal');
  // W652: the fifth wired core (faultLab) wiring and its UI copy re-pin only
  // the current v3-client; Help content/counts/review do not move.
  const w652 = VALIDATION.pinRefreshW652;
  assert.equal(w652.v3Client.beforeSha256, '0654995c52de51cb975fe2998fc9d6cc411dfbc5d72712e84aeb6e9a18dc2c16');
  assert.equal(w652.v3Client.afterSha256, '742697b4f5897ef618667e7045fb6567943fd41ca67af296fc906fa674c04a20');
  assert.notEqual(w652.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w652 pin was superseded by the w678 pin refresh');
  assert.equal(w652.v3Client.bytes, 2831781);
  assert.equal(w652.v3Client.lines, 33241);
  assert.equal(w652.helpContentEdited, false);
  assert.equal(w652.noUiHookChanges, true);
  assert.equal(w652.h08InventoryUnchanged, true);
  assert.equal(w652.reviewUnchanged.reviewed, false);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW652, 'w652-faultlab-wiring');
  // W678: the integrated local-first UX wave moved only the current v3-client
  // identity among the pinned inputs; the H08 inventory, counts, hook table
  // and RED review state are unchanged and the sealed help source pin stays.
  const w678 = VALIDATION.pinRefreshW678;
  assert.equal(w678.by, 'w678-current-pins');
  assert.equal(w678.task, 'CURRENT-PINS-UX');
  assert.equal(w678.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678.baseCommit, 'b0e012c80f5b7696b3faa1f4844214f53fe8f65a');
  assert.deepEqual(w678.changedPins, ['v3ClientSha256']);
  assert.equal(w678.v3Client.beforeSha256, '742697b4f5897ef618667e7045fb6567943fd41ca67af296fc906fa674c04a20');
  assert.equal(w678.v3Client.afterSha256, 'c6b45e87041078b604d5cb7aa545373c101d872afc005d9423abcca7964f5168');
  assert.notEqual(w678.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w678 pin was superseded by the w678-final pin refresh');
  assert.equal(w678.v3Client.beforeBytes, 2831781);
  assert.equal(w678.v3Client.bytes, 2847346);
  assert.equal(w678.v3Client.beforeLines, 33241);
  assert.equal(w678.v3Client.lines, 33514);
  assert.equal(w678.helpSource.snapshotPinRetained, true);
  assert.equal(w678.helpSource.snapshotSha256, VALIDATION.pinnedInputs.helpSourceSha256);
  assert.equal(w678.helpSource.liveSha256, sha('docs/help/shall-help.v1.json'));
  assert.equal(w678.helpSource.version, '1.4.6');
  assert.equal(w678.helpSource.reviewed, false);
  assert.deepEqual(w678.unchangedInputs, w652.unchangedInputs);
  assert.equal(w678.helpContentEdited, true);
  assert.equal(w678.noUiHookChanges, true);
  assert.equal(w678.h08InventoryUnchanged, true);
  assert.equal(w678.reviewUnchanged.reviewed, false);
  assert.equal(w678.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678.reviewUnchanged.independentReview, '0/18');
  assert.equal(w678.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW678, 'w678-current-pins');
  // W678 final re-pin at e144ba03 (w685 mobile polish): only the current
  // v3-client identity moved; Help source/content and H08 counts/review hold.
  const w678Final = VALIDATION.pinRefreshW678Final;
  assert.equal(w678Final.by, 'w678-current-pins-final');
  assert.equal(w678Final.task, 'CURRENT-PINS-UX');
  assert.equal(w678Final.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Final.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Final.baseCommit, 'e144ba0316d21ef4791cf78ab659a2472a0a4ddc');
  assert.deepEqual(w678Final.changedPins, ['v3ClientSha256']);
  assert.equal(w678Final.v3Client.beforeSha256, 'c6b45e87041078b604d5cb7aa545373c101d872afc005d9423abcca7964f5168');
  assert.equal(w678Final.v3Client.beforeSha256, w678.v3Client.afterSha256);
  assert.equal(w678Final.v3Client.afterSha256, '7a472df9b36bb0d98c23a4d7f814282426f6014f5cf22baf48c65a6055bf4073');
  assert.notEqual(w678Final.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w678-final pin was superseded by the w678 Help UI scope pin refresh');
  assert.equal(w678Final.v3Client.beforeBytes, 2847346);
  assert.equal(w678Final.v3Client.bytes, 2847906);
  assert.equal(w678Final.v3Client.beforeLines, 33514);
  assert.equal(w678Final.v3Client.lines, 33520);
  assert.deepEqual(w678Final.unchangedInputs, w678.unchangedInputs);
  assert.equal(w678Final.helpContentEdited, false);
  assert.equal(w678Final.noUiHookChanges, true);
  assert.equal(w678Final.h08InventoryUnchanged, true);
  assert.equal(w678Final.reviewUnchanged.reviewed, false);
  assert.equal(w678Final.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Final.reviewUnchanged.independentReview, '0/18');
  assert.equal(w678Final.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Final.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW678Final, 'w678-current-pins-final');

  // W678 Help UI scope re-pin at 8eb2ade0 (w695): only the current v3-client
  // identity moved; Help source/content, H08 counts and review state hold.
  const w678Scope = VALIDATION.pinRefreshW678HelpUiScope;
  assert.equal(w678Scope.by, 'w678-current-pins-scope');
  assert.equal(w678Scope.task, 'CURRENT-PINS-UX');
  assert.equal(w678Scope.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Scope.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Scope.baseCommit, '8eb2ade03182299c0d885f3128e3324d765119d3');
  assert.deepEqual(w678Scope.changedPins, ['v3ClientSha256']);
  assert.equal(w678Scope.v3Client.beforeSha256, '7a472df9b36bb0d98c23a4d7f814282426f6014f5cf22baf48c65a6055bf4073');
  assert.equal(w678Scope.v3Client.beforeSha256, w678Final.v3Client.afterSha256);
  assert.equal(w678Scope.v3Client.afterSha256, '7e311674e4cc24cdd175875810efd8f6bef4f930b255055d243f3cc4e7eac4b0');
  assert.notEqual(w678Scope.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w678 Help UI scope pin was superseded by the w678 Help UI fixes pin refresh');
  assert.equal(w678Scope.v3Client.beforeBytes, 2847906);
  assert.equal(w678Scope.v3Client.bytes, 2864743);
  assert.equal(w678Scope.v3Client.beforeLines, 33520);
  assert.equal(w678Scope.v3Client.lines, 33786);
  assert.deepEqual(w678Scope.unchangedInputs, w678Final.unchangedInputs);
  assert.equal(w678Scope.helpContentEdited, false);
  assert.equal(w678Scope.noUiHookChanges, true);
  assert.equal(w678Scope.h08InventoryUnchanged, true);
  assert.equal(w678Scope.reviewUnchanged.reviewed, false);
  assert.equal(w678Scope.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Scope.reviewUnchanged.independentReview, '0/18');
  assert.equal(w678Scope.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Scope.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW678HelpUiScope, 'w678-current-pins-scope');

  // W678 Help UI fixes re-pin at 00c0baab (w699 F1/F2/F2-empty/F3): only the
  // current v3-client identity moved; Help source/content, H08 counts and
  // review state hold.
  const w678Fixes = VALIDATION.pinRefreshW678HelpUiFixes;
  assert.equal(w678Fixes.by, 'w678-current-pins-fixes');
  assert.equal(w678Fixes.task, 'CURRENT-PINS-UX');
  assert.equal(w678Fixes.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Fixes.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Fixes.baseCommit, '00c0baabfea1d2a8be4b7b261e0e1ad3e6d46b24');
  assert.deepEqual(w678Fixes.changedPins, ['v3ClientSha256']);
  assert.equal(w678Fixes.v3Client.beforeSha256, '7e311674e4cc24cdd175875810efd8f6bef4f930b255055d243f3cc4e7eac4b0');
  assert.equal(w678Fixes.v3Client.beforeSha256, w678Scope.v3Client.afterSha256);
  assert.equal(w678Fixes.v3Client.afterSha256, '906baa7656529a7c60d96d847ea0c17a46411fb2b8e4ebf3f2c827972f5c4f36');
  assert.notEqual(w678Fixes.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w678 Help UI fixes pin was superseded by the w678 marketplace pin refresh');
  assert.equal(w678Fixes.v3Client.beforeBytes, 2864743);
  assert.equal(w678Fixes.v3Client.bytes, 2865675);
  assert.equal(w678Fixes.v3Client.beforeLines, 33786);
  assert.equal(w678Fixes.v3Client.lines, 33802);
  assert.deepEqual(w678Fixes.unchangedInputs, w678Scope.unchangedInputs);
  assert.equal(w678Fixes.helpContentEdited, false);
  assert.equal(w678Fixes.noUiHookChanges, true);
  assert.equal(w678Fixes.h08InventoryUnchanged, true);
  assert.equal(w678Fixes.reviewUnchanged.reviewed, false);
  assert.equal(w678Fixes.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Fixes.reviewUnchanged.independentReview, '0/18');
  assert.equal(w678Fixes.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Fixes.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW678HelpUiFixes, 'w678-current-pins-fixes');

  // W678 marketplace/commercial re-pin at 4a70983d: only the current v3-client
  // identity moved; Help source/content, H08 counts and review state hold.
  const w678Market = VALIDATION.pinRefreshW678Marketplace;
  assert.equal(w678Market.by, 'w678-current-pins-marketplace');
  assert.equal(w678Market.task, 'CURRENT-PINS-UX');
  assert.equal(w678Market.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Market.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Market.baseCommit, '4a70983db5efd73e6de5e7ee4fa19740ddacfe2e');
  assert.deepEqual(w678Market.changedPins, ['v3ClientSha256']);
  assert.equal(w678Market.v3Client.beforeSha256, '906baa7656529a7c60d96d847ea0c17a46411fb2b8e4ebf3f2c827972f5c4f36');
  assert.equal(w678Market.v3Client.beforeSha256, w678Fixes.v3Client.afterSha256);
  assert.equal(w678Market.v3Client.afterSha256, 'b23bc57d2bc2f23bfe765a213013db15a4439bd7c51f84a8d882f1e111f88677');
  assert.notEqual(w678Market.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w678 marketplace pin was superseded by the w678 marketplace UI pin refresh');
  assert.equal(w678Market.v3Client.beforeBytes, 2865675);
  assert.equal(w678Market.v3Client.bytes, 2871868);
  assert.equal(w678Market.v3Client.beforeLines, 33802);
  assert.equal(w678Market.v3Client.lines, 33853);
  assert.deepEqual(w678Market.unchangedInputs, w678Fixes.unchangedInputs);
  assert.equal(w678Market.helpContentEdited, false);
  assert.equal(w678Market.noUiHookChanges, true);
  assert.equal(w678Market.h08InventoryUnchanged, true);
  assert.equal(w678Market.reviewUnchanged.reviewed, false);
  assert.equal(w678Market.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Market.reviewUnchanged.independentReview, '0/18');
  assert.equal(w678Market.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Market.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW678Marketplace, 'w678-current-pins-marketplace');

  // W678 marketplace UI/skill docs re-pin at ea403fed: only the current
  // v3-client identity moved; Help source/content, H08 counts and review hold.
  const w678MarketUi = VALIDATION.pinRefreshW678MarketplaceUi;
  assert.equal(w678MarketUi.by, 'w678-current-pins-marketplace-ui');
  assert.equal(w678MarketUi.task, 'CURRENT-PINS-UX');
  assert.equal(w678MarketUi.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678MarketUi.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678MarketUi.baseCommit, 'ea403fed9a9045157a76ca81fdf72bd1ca62746c');
  assert.deepEqual(w678MarketUi.changedPins, ['v3ClientSha256']);
  assert.equal(w678MarketUi.v3Client.beforeSha256, 'b23bc57d2bc2f23bfe765a213013db15a4439bd7c51f84a8d882f1e111f88677');
  assert.equal(w678MarketUi.v3Client.beforeSha256, w678Market.v3Client.afterSha256);
  assert.equal(w678MarketUi.v3Client.afterSha256, 'e2399455d8d15b1dcb10a267095e996510029428b1ed9b101b5f43573d49ca92');
  assert.notEqual(w678MarketUi.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w678 marketplace UI pin was superseded by the w678 quick-actions pin refresh');
  assert.equal(w678MarketUi.v3Client.beforeBytes, 2871868);
  assert.equal(w678MarketUi.v3Client.bytes, 2877143);
  assert.equal(w678MarketUi.v3Client.beforeLines, 33853);
  assert.equal(w678MarketUi.v3Client.lines, 33892);
  assert.deepEqual(w678MarketUi.unchangedInputs, w678Market.unchangedInputs);
  assert.equal(w678MarketUi.helpContentEdited, false);
  assert.equal(w678MarketUi.noUiHookChanges, true);
  assert.equal(w678MarketUi.h08InventoryUnchanged, true);
  assert.equal(w678MarketUi.reviewUnchanged.reviewed, false);
  assert.equal(w678MarketUi.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678MarketUi.reviewUnchanged.independentReview, '0/18');
  assert.equal(w678MarketUi.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678MarketUi.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW678MarketplaceUi, 'w678-current-pins-marketplace-ui');

  // W678 quick-actions/sidebar roving scope re-pin at 246d1bcb: only the
  // current v3-client identity moved; Help source/content, H08 inventory and
  // RED review state are unchanged from the previous snapshot.
  const w678Quick = VALIDATION.pinRefreshW678MarketplaceQuickActions;
  assert.equal(w678Quick.by, 'w678-current-pins-quick-actions');
  assert.equal(w678Quick.task, 'CURRENT-PINS-UX');
  assert.equal(w678Quick.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Quick.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Quick.baseCommit, '246d1bcb76d1f0b6937262a63e666c00f99ce48f');
  assert.deepEqual(w678Quick.changedPins, ['v3ClientSha256']);
  assert.equal(w678Quick.v3Client.beforeSha256, 'e2399455d8d15b1dcb10a267095e996510029428b1ed9b101b5f43573d49ca92');
  assert.equal(w678Quick.v3Client.beforeSha256, w678MarketUi.v3Client.afterSha256);
  assert.equal(w678Quick.v3Client.afterSha256, '5cbff0c1ebef8a865d553f2c727fa80ce54bdebb24bc0a2959b0d44f56e9ce75');
  assert.notEqual(w678Quick.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w678 quick-actions pin was superseded by the w678 Vanthor rebrand refresh');
  assert.equal(w678Quick.v3Client.beforeBytes, 2877143);
  assert.equal(w678Quick.v3Client.bytes, 2879345);
  assert.equal(w678Quick.v3Client.beforeLines, 33892);
  assert.equal(w678Quick.v3Client.lines, 33929);
  assert.deepEqual(w678Quick.unchangedInputs, w678MarketUi.unchangedInputs);
  assert.equal(w678Quick.helpContentEdited, false);
  assert.equal(w678Quick.noUiHookChanges, true);
  assert.equal(w678Quick.h08InventoryUnchanged, true);
  assert.equal(w678Quick.reviewUnchanged.reviewed, false);
  assert.equal(w678Quick.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Quick.reviewUnchanged.independentReview, '0/18');
  assert.equal(w678Quick.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Quick.reviewUnchanged.benchmarkReviewed, false);
  assert.equal(w678Quick.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW678MarketplaceQuickActions, 'w678-current-pins-quick-actions');

  // W678 Vanthor rebrand re-pin at d60fef1e: only the current v3-client
  // identity moved; Help source/content, H08 inventory and RED review state
  // are unchanged from the previous snapshot.
  const w678Vanthor = VALIDATION.pinRefreshW678VanthorRebrand;
  assert.equal(w678Vanthor.by, 'w678-current-pins-vanthor-rebrand');
  assert.equal(w678Vanthor.task, 'CURRENT-PINS-UX');
  assert.equal(w678Vanthor.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Vanthor.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Vanthor.baseCommit, 'd60fef1ed2d3c5766842548502f9ae2cc90a9ebc');
  assert.deepEqual(w678Vanthor.changedPins, ['v3ClientSha256']);
  assert.equal(w678Vanthor.v3Client.beforeSha256, '5cbff0c1ebef8a865d553f2c727fa80ce54bdebb24bc0a2959b0d44f56e9ce75');
  assert.equal(w678Vanthor.v3Client.beforeSha256, w678Quick.v3Client.afterSha256);
  assert.equal(w678Vanthor.v3Client.afterSha256, 'aaf0c7c0623b13b8823940bb8476bd9a64b92f0020c0f624e1a8dcdb000115fc');
  assert.notEqual(w678Vanthor.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256,
    'the historical w678 Vanthor rebrand pin was superseded by the wave2 refresh');
  assert.equal(w678Vanthor.v3Client.beforeBytes, 2879345);
  assert.equal(w678Vanthor.v3Client.bytes, 2881078);
  assert.equal(w678Vanthor.v3Client.beforeLines, 33929);
  assert.equal(w678Vanthor.v3Client.lines, 33954);
  assert.deepEqual(w678Vanthor.unchangedInputs, w678Quick.unchangedInputs);
  assert.equal(w678Vanthor.helpContentEdited, false);
  assert.equal(w678Vanthor.noUiHookChanges, true);
  assert.equal(w678Vanthor.h08InventoryUnchanged, true);
  assert.equal(w678Vanthor.reviewUnchanged.reviewed, false);
  assert.equal(w678Vanthor.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Vanthor.reviewUnchanged.independentReview, '0/18');
  assert.equal(w678Vanthor.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Vanthor.reviewUnchanged.benchmarkReviewed, false);
  assert.equal(w678Vanthor.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW678VanthorRebrand, 'w678-current-pins-vanthor-rebrand');

  // W678 Vanthor wave2 re-pin at 52d36c7a: only the current v3-client identity
  // moved; Help source/content, H08 inventory and RED review state are unchanged.
  const w678Wave2 = VALIDATION.pinRefreshW678VanthorWave2;
  assert.equal(w678Wave2.by, 'w678-current-pins-vanthor-wave2');
  assert.equal(w678Wave2.task, 'CURRENT-PINS-UX');
  assert.equal(w678Wave2.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Wave2.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Wave2.baseCommit, '52d36c7a89680347a9200545a340975c485ffc75');
  assert.deepEqual(w678Wave2.changedPins, ['v3ClientSha256']);
  assert.equal(w678Wave2.v3Client.beforeSha256, 'aaf0c7c0623b13b8823940bb8476bd9a64b92f0020c0f624e1a8dcdb000115fc');
  assert.equal(w678Wave2.v3Client.beforeSha256, w678Vanthor.v3Client.afterSha256);
  assert.equal(w678Wave2.v3Client.afterSha256, '0c1c2b896dc008bb21f55c7d4bf3255bdcc4ecf83fe571d628ee886c0573a2f5');
  assert.equal(w678Wave2.v3Client.beforeBytes, 2881078);
  assert.equal(w678Wave2.v3Client.bytes, 2881098);
  // W678 w741 copy refresh at cfdb2745: the wave2 block stays historical and
  // the new block carries the chain to the current v3-client pin.
  const w741Copy = VALIDATION.pinRefreshW678W741Copy;
  assert.equal(w741Copy.by, 'w678-current-pins-w741-copy');
  assert.equal(w741Copy.task, 'CURRENT-PINS-UX');
  assert.equal(w741Copy.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w741Copy.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w741Copy.baseCommit, 'cfdb2745d744ee7eb6d8272d4b093017d3cac654');
  assert.deepEqual(w741Copy.changedPins, ['v3ClientSha256']);
  assert.equal(w741Copy.v3Client.beforeSha256, w678Wave2.v3Client.afterSha256);
  assert.equal(w741Copy.v3Client.afterSha256, 'a55b41a22240e7d5bfea8161184dcd87da835bc9330cc0cc63ab054234ae35d0');
  assert.equal(w741Copy.v3Client.beforeBytes, w678Wave2.v3Client.bytes);
  assert.equal(w741Copy.v3Client.bytes, 2881330);
  assert.equal(w741Copy.v3Client.lines, 33954);
  // W678 w743 approval-review pin at f94d7265: the w741 block stays historical
  // and this block carries the chain to the current v3-client pin.
  const w743ApprovalReview = VALIDATION.pinRefreshW678W743ApprovalReview;
  assert.equal(w743ApprovalReview.by, 'w678-current-pins-w743-approval-review');
  assert.equal(w743ApprovalReview.task, 'CURRENT-PINS-UX');
  assert.equal(w743ApprovalReview.baseCommit, 'f94d7265a0d3d47f9635c19b4c4c5b5d98aa8cab');
  assert.deepEqual(w743ApprovalReview.changedPins, ['v3ClientSha256']);
  assert.equal(w743ApprovalReview.v3Client.beforeSha256, w741Copy.v3Client.afterSha256);
  assert.equal(w743ApprovalReview.v3Client.afterSha256, '87ab60f9476e8d1cb3341d1707b63d30801a98cf31c996f803501ca1905efd69');
  assert.equal(w743ApprovalReview.v3Client.beforeBytes, w741Copy.v3Client.bytes);
  assert.equal(w743ApprovalReview.v3Client.bytes, 2881701);
  assert.equal(w743ApprovalReview.v3Client.lines, 33954);
  // W678 w745 F6 owner-hardening pin at 95cc6838: the w743 block stays
  // historical and this block carries the chain to the current v3-client pin.
  const w745OwnerHardening = VALIDATION.pinRefreshW678W745OwnerHardening;
  assert.equal(w745OwnerHardening.by, 'w678-current-pins-w745-owner-hardening');
  assert.equal(w745OwnerHardening.task, 'CURRENT-PINS-UX');
  assert.equal(w745OwnerHardening.baseCommit, '95cc6838a5d21436cca1c880e0bf0f54d6f39ede');
  assert.deepEqual(w745OwnerHardening.changedPins, ['v3ClientSha256']);
  assert.equal(w745OwnerHardening.v3Client.beforeSha256, w743ApprovalReview.v3Client.afterSha256);
  assert.equal(w745OwnerHardening.v3Client.afterSha256, '51a6a020a2ecd9c6c66cfbd62faa43c5aefcf007ee3ee336ab1fe5730bc262bf');
  assert.equal(w745OwnerHardening.v3Client.beforeBytes, w743ApprovalReview.v3Client.bytes);
  assert.equal(w745OwnerHardening.v3Client.bytes, 2882080);
  assert.equal(w745OwnerHardening.v3Client.lines, 33954);
  // STEER integration at 9247c2ee: v3-client grew with the S-02 approval panel
  // and Help prep; w745 stays historical and this block is the current pin.
  const w678Steer = VALIDATION.pinRefreshW678SteerIntegration;
  assert.equal(w678Steer.by, 'w678-current-pins-steer-integration');
  assert.equal(w678Steer.task, 'CURRENT-PINS-UX');
  assert.equal(w678Steer.baseCommit, '9247c2ee3de375674405bea0c6ad88e46ff8fc68');
  assert.deepEqual(w678Steer.changedPins, ['v3ClientSha256']);
  assert.equal(w678Steer.v3Client.beforeSha256, w745OwnerHardening.v3Client.afterSha256);
  assert.equal(w678Steer.v3Client.afterSha256, '5c9922ddaea6bf157f2fa2a4937bedc7127ec41a896be815c12004604b6eaa55');
  assert.equal(w678Steer.v3Client.beforeBytes, w745OwnerHardening.v3Client.bytes);
  assert.equal(w678Steer.v3Client.bytes, 2937681);
  assert.equal(w678Steer.v3Client.lines, 34805);
  // W766 / S-01+S-02 UI fixes at 2b51c6ff: v3-client and v3-style moved again;
  // STEER stays historical and this block is the current pin.
  const w766SteerUiFixes = VALIDATION.pinRefreshW678W766SteerUiFixes;
  assert.equal(w766SteerUiFixes.by, 'w678-current-pins-w766-steer-ui-fixes');
  assert.equal(w766SteerUiFixes.task, 'CURRENT-PINS-UX');
  assert.equal(w766SteerUiFixes.baseCommit, '2b51c6ff0bd3e966e1f7b26c6c5ff4aaf5fddfea');
  assert.deepEqual(w766SteerUiFixes.changedPins, ['v3ClientSha256']);
  assert.equal(w766SteerUiFixes.v3Client.beforeSha256, w678Steer.v3Client.afterSha256);
  assert.equal(w766SteerUiFixes.v3Client.afterSha256, '7e6430b4f5cb7eda86e4155db3d7a1c9958e6a6f3ebdc26fa5afc705b19e051a');
  assert.equal(w766SteerUiFixes.v3Client.beforeBytes, w678Steer.v3Client.bytes);
  assert.equal(w766SteerUiFixes.v3Client.bytes, 2973482);
  assert.equal(w766SteerUiFixes.v3Client.lines, 35363);
  assert.equal(w766SteerUiFixes.v3Style.afterSha256, 'b4a40f9859bde3ca24c2e94cb613a937a368186199bf25f87878c0dc8d4a466c');
  assert.equal(w766SteerUiFixes.v3Style.bytes, 205083);
  assert.equal(w766SteerUiFixes.v3Style.lines, 2512);
  // MASTER DIRECTIVE 3b39769a: w772 marketplace authz removed the free
  // Validate button in v3-client plus w773/w775 P0 fixes. W766 stays historical.
  const w772W775P0Fixes = VALIDATION.pinRefreshW678W772W775P0Fixes;
  assert.equal(w772W775P0Fixes.by, 'w678-current-pins-w772-w775-p0-fixes');
  assert.equal(w772W775P0Fixes.task, 'CURRENT-PINS-UX');
  assert.equal(w772W775P0Fixes.baseCommit, '3b39769a1487b3f8dc07bb4d5ba8bea757fcaaf3');
  assert.deepEqual(w772W775P0Fixes.changedPins, ['v3ClientSha256']);
  assert.equal(w772W775P0Fixes.v3Client.beforeSha256, w766SteerUiFixes.v3Client.afterSha256);
  assert.equal(w772W775P0Fixes.v3Client.afterSha256, 'bcb37fbc7b7eabfedffbaca06c6363c639df8f42dcc186537f9e50e1e1c0510f');
  assert.equal(w772W775P0Fixes.v3Client.beforeBytes, w766SteerUiFixes.v3Client.bytes);
  assert.equal(w772W775P0Fixes.v3Client.bytes, 2973343);
  assert.equal(w772W775P0Fixes.v3Client.lines, 35363);
  // Round 237 w827 Mission Control UI wiring: v3-client moved again;
  // W772 stays historical and this block is the current pin.
  const round237 = VALIDATION.pinRefreshW678Round237;
  assert.equal(round237.by, 'w678-current-pins-round-237');
  assert.equal(round237.task, 'CURRENT-PINS-UX');
  assert.equal(round237.baseCommit, '031c7ff64c25ba2be57a3997587d406395b2d1af');
  assert.deepEqual(round237.changedPins, ['v3ClientSha256']);
  assert.equal(round237.v3Client.beforeSha256, w772W775P0Fixes.v3Client.afterSha256);
  assert.equal(round237.v3Client.afterSha256, 'cf8c6f58bb5d66e62365369fff0c7080dbfab1b01943f0b273d7db182b251d85');
  assert.equal(round237.v3Client.beforeBytes, w772W775P0Fixes.v3Client.bytes);
  assert.equal(round237.v3Client.bytes, 3016237);
  assert.equal(round237.v3Client.lines, 35910);
  assert.equal(round237.helpContentEdited, false);
  assert.equal(round237.noUiHookChanges, false);
  assert.equal(round237.h08InventoryUnchanged, true);
  assert.equal(round237.noGoClaimed, true);
  // Round 239 w834 token accounting UI: v3-client moved again; round237 stays
  // historical and this block is the current pin.
  const round239 = VALIDATION.pinRefreshW678Round239;
  assert.equal(round239.by, 'w678-current-pins-round-239');
  assert.equal(round239.task, 'CURRENT-PINS-UX');
  assert.equal(round239.baseCommit, 'd52bef2f93417cdc5e5518a50b6ab6dbd1641187');
  assert.deepEqual(round239.changedPins, ['v3ClientSha256']);
  assert.equal(round239.v3Client.beforeSha256, round237.v3Client.afterSha256);
  assert.equal(round239.v3Client.afterSha256, '813fe132abb0f2cfbd6452a7077c51cd6c3f070a01bfa6158f28fb8fde47770e');
  assert.equal(round239.v3Client.beforeBytes, round237.v3Client.bytes);
  assert.equal(round239.v3Client.bytes, 3061370);
  assert.equal(round239.v3Client.lines, 36574);
  assert.equal(round239.helpContentEdited, false);
  assert.equal(round239.noUiHookChanges, false);
  assert.equal(round239.h08InventoryUnchanged, true);
  assert.equal(round239.noGoClaimed, true);
  // Round 241 w841 Help review UI: v3-client moved again; round239 stays
  // historical and this block is the current pin.
  const round241 = VALIDATION.pinRefreshW678Round241;
  assert.equal(round241.by, 'w678-current-pins-round-241');
  assert.equal(round241.task, 'CURRENT-PINS-UX');
  assert.equal(round241.baseCommit, '0e340dc4270b6deb7f322a67fda81b5816551d4f');
  assert.deepEqual(round241.changedPins, ['v3ClientSha256']);
  assert.equal(round241.v3Client.beforeSha256, round239.v3Client.afterSha256);
  assert.equal(round241.v3Client.afterSha256, '5753e06f035d044ba233fb5057950ab705398dd7f9672a2d7ca9e5cf149a9a24');
  assert.equal(round241.v3Client.beforeBytes, round239.v3Client.bytes);
  assert.equal(round241.v3Client.bytes, 3130037);
  assert.equal(round241.v3Client.lines, 37728);
  assert.equal(round241.helpContentEdited, false);
  assert.equal(round241.noUiHookChanges, false);
  assert.equal(round241.h08InventoryUnchanged, true);
  assert.equal(round241.noGoClaimed, true);
  // Round 242 w844 Budget forecast UI: v3-client moved again; round241 stays
  // historical and this block is the current pin.
  const round242 = VALIDATION.pinRefreshW678Round242;
  assert.equal(round242.by, 'w678-current-pins-round-242');
  assert.equal(round242.task, 'CURRENT-PINS-UX');
  assert.equal(round242.baseCommit, '74f9313ef51eda92bc17caa28d790140ac8055c1');
  assert.deepEqual(round242.changedPins, ['v3ClientSha256']);
  assert.equal(round242.v3Client.beforeSha256, round241.v3Client.afterSha256);
  assert.equal(round242.v3Client.afterSha256, 'b9dfc532e6f7e5089e257a6378bf90929761a6662789d1ca08c7914cb6095904');
  assert.equal(round242.v3Client.beforeBytes, round241.v3Client.bytes);
  assert.equal(round242.v3Client.bytes, 3190513);
  assert.equal(round242.v3Client.lines, 38588);
  assert.equal(round242.helpContentEdited, false);
  assert.equal(round242.noUiHookChanges, false);
  assert.equal(round242.h08InventoryUnchanged, true);
  assert.equal(round242.noGoClaimed, true);
  // Round 243 w847 Storage admission UI: v3-client moved again; round242 stays
  // historical and this block is the current pin.
  const round243 = VALIDATION.pinRefreshW678Round243;
  assert.equal(round243.by, 'w678-current-pins-round-243');
  assert.equal(round243.task, 'CURRENT-PINS-UX');
  assert.equal(round243.baseCommit, '320017227a58f708b1fa1d3fbecf2f46339e8f5a');
  assert.deepEqual(round243.changedPins, ['v3ClientSha256']);
  assert.equal(round243.v3Client.beforeSha256, round242.v3Client.afterSha256);
  assert.equal(round243.v3Client.afterSha256, '028515063f54b9f67f0196d4ed7191010d2dd05faabf05b4f1a273107160321a');
  assert.equal(round243.v3Client.beforeBytes, round242.v3Client.bytes);
  assert.equal(round243.v3Client.bytes, 3258693);
  assert.equal(round243.v3Client.lines, 39549);
  assert.equal(round243.helpContentEdited, false);
  assert.equal(round243.noUiHookChanges, false);
  assert.equal(round243.h08InventoryUnchanged, true);
  assert.equal(round243.noGoClaimed, true);
  // Round 246 w859 Help review store mode/note UI: v3-client moved again;
  // round243 stays historical and this block is the current pin.
  const round246 = VALIDATION.pinRefreshW678Round246;
  assert.equal(round246.by, 'w678-current-pins-round-246');
  assert.equal(round246.task, 'CURRENT-PINS-UX');
  assert.equal(round246.baseCommit, 'd883a948ee5d19f41f13384d9a15bfc1648efe38');
  assert.deepEqual(round246.changedPins, ['v3ClientSha256']);
  assert.equal(round246.v3Client.beforeSha256, round243.v3Client.afterSha256);
  assert.equal(round246.v3Client.afterSha256, 'b620c627b0ab63468e948050a3ffee816ab5f8a396bb03fdc80d9d14527b6efe');
  assert.equal(round246.v3Client.beforeBytes, round243.v3Client.bytes);
  assert.equal(round246.v3Client.bytes, 3264255);
  assert.equal(round246.v3Client.lines, 39602);
  assert.equal(round246.helpContentEdited, false);
  assert.equal(round246.noUiHookChanges, false);
  assert.equal(round246.h08InventoryUnchanged, true);
  assert.equal(round246.noGoClaimed, true);
  // Round 248 w865 usageCoverage warning UI: v3-client moved again;
  // round246 stays historical and this block is the current pin.
  const round248 = VALIDATION.pinRefreshW678Round248;
  assert.equal(round248.by, 'w678-current-pins-round-248');
  assert.equal(round248.task, 'CURRENT-PINS-UX');
  assert.equal(round248.baseCommit, '7152bb3f60fe415957d23f3ed379d618ab91a351');
  assert.deepEqual(round248.changedPins, ['v3ClientSha256']);
  assert.equal(round248.v3Client.beforeSha256, round246.v3Client.afterSha256);
  assert.equal(round248.v3Client.afterSha256, '197f5d4059ad390dc0c71437cebbe350ada44bb8838d401406500f648fe1a310');
  assert.equal(round248.v3Client.beforeBytes, round246.v3Client.bytes);
  assert.equal(round248.v3Client.bytes, 3276905);
  assert.equal(round248.v3Client.lines, 39782);
  assert.equal(round248.helpContentEdited, false);
  assert.equal(round248.noUiHookChanges, false);
  assert.equal(round248.h08InventoryUnchanged, true);
  assert.equal(round248.noGoClaimed, true);
  // Round 251 Vanthor rebrand + Ops Center integration block is now historical;
  // round248 remains historical and round251b is the current pin.
  const round251 = VALIDATION.pinRefreshW678Round251;
  assert.equal(round251.by, 'w678-current-pins-round-251');
  assert.equal(round251.task, 'CURRENT-PINS-UX');
  assert.equal(round251.baseCommit, '43b5aa44eba049fb375174f38befd2285023698d');
  assert.deepEqual(round251.changedPins, ['v3ClientSha256']);
  assert.equal(round251.v3Client.beforeSha256, round248.v3Client.afterSha256);
  assert.equal(round251.v3Client.afterSha256, 'f336ee93a2444e6960ff8d3a6cb44b32ac612209f204412ae44113b75cbcfe3b');
  assert.equal(round251.v3Client.beforeBytes, round248.v3Client.bytes);
  assert.equal(round251.v3Client.bytes, 3343773);
  assert.equal(round251.v3Client.lines, 40767);
  assert.equal(round251.helpContentEdited, false);
  assert.equal(round251.noUiHookChanges, false);
  assert.equal(round251.h08InventoryUnchanged, true);
  assert.equal(round251.noGoClaimed, true);
  // Round 251b W886 Ops UI chrome restore/opsCenterReset guard block is now historical;
  // round251 stays historical and round252 is the current pin.
  const round251b = VALIDATION.pinRefreshW678Round251b;
  assert.equal(round251b.by, 'w678-current-pins-round-251b');
  assert.equal(round251b.task, 'CURRENT-PINS-UX');
  assert.equal(round251b.baseCommit, 'f5f211f873d06654241312df9db280d2028d1f98');
  assert.deepEqual(round251b.changedPins, ['v3ClientSha256']);
  assert.equal(round251b.v3Client.beforeSha256, round251.v3Client.afterSha256);
  assert.equal(round251b.v3Client.afterSha256, '9d95591fe8abcbf596a059f33bfd924b18361e7d9ff515356ff545e1884e7c96');
  assert.equal(round251b.v3Client.beforeBytes, round251.v3Client.bytes);
  assert.equal(round251b.v3Client.bytes, 3345176);
  assert.equal(round251b.v3Client.lines, 40788);
  assert.equal(round251b.helpContentEdited, false);
  assert.equal(round251b.noUiHookChanges, false);
  assert.equal(round251b.h08InventoryUnchanged, true);
  assert.equal(round251b.noGoClaimed, true);
  // Round 252 W889 G2 qualification + W891 Ops Approvals Center + W892 overview: v3-client moved;
  // round251b stays historical and this block is the current pin.
  const round252 = VALIDATION.pinRefreshW678Round252;
  assert.equal(round252.by, 'w678-current-pins-round-252');
  assert.equal(round252.task, 'CURRENT-PINS-UX');
  assert.equal(round252.baseCommit, 'af45d3b9aea761f670e0fe5cb0c1b1cd4512b6a4');
  assert.deepEqual(round252.changedPins, ['v3ClientSha256']);
  assert.equal(round252.v3Client.beforeSha256, round251b.v3Client.afterSha256);
  assert.equal(round252.v3Client.afterSha256, VALIDATION.pinnedInputs.v3ClientSha256);
  assert.equal(round252.v3Client.afterSha256, '0e9e6d2c0ad9ee989dbd07be5ead7b538d3b89967eb176269c8beddcf17e4fd3');
  assert.equal(round252.v3Client.beforeBytes, round251b.v3Client.bytes);
  assert.equal(round252.v3Client.bytes, 3389624);
  assert.equal(round252.v3Client.bytes, Buffer.byteLength(readFileSync(join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js'))));
  assert.equal(round252.v3Client.lines, 41427);
  assert.equal(round252.v3Client.lines, (readFileSync(join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js'), 'utf8').match(/\n/g) ?? []).length);
  assert.equal(round252.helpContentEdited, false);
  assert.equal(round252.noUiHookChanges, false);
  assert.equal(round252.h08InventoryUnchanged, true);
  assert.equal(round252.noGoClaimed, true);
  assert.equal(w678Wave2.v3Client.beforeLines, 33954);
  assert.equal(w678Wave2.v3Client.lines, 33954);
  assert.equal(w678Wave2.v3Client.lines, 33954);
  assert.deepEqual(w678Wave2.unchangedInputs, w678Vanthor.unchangedInputs);
  assert.equal(w678Wave2.helpContentEdited, false);
  assert.equal(w678Wave2.noUiHookChanges, true);
  assert.equal(w678Wave2.h08InventoryUnchanged, true);
  assert.equal(w678Wave2.reviewUnchanged.reviewed, false);
  assert.equal(w678Wave2.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Wave2.reviewUnchanged.independentReview, '0/18');
  assert.equal(w678Wave2.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Wave2.reviewUnchanged.benchmarkReviewed, false);
  assert.equal(w678Wave2.noGoClaimed, true);
  assert.equal(VALIDATION.verdict.pinsRefreshedByW678VanthorWave2, 'w678-current-pins-vanthor-wave2');
  // SW-534 re-pinned after w532; the earlier w527 pin stays historical.
  assert.equal(VALIDATION.pinRefreshW527.v3Client.afterSha256, 'fe9ccad808ed73734a9bf0aa0bed6566ef577d2a21882db575d7230e28983b70');
  assert.equal(VALIDATION.pinRefreshW534.v3Client.beforeSha256, 'fe9ccad808ed73734a9bf0aa0bed6566ef577d2a21882db575d7230e28983b70');
  assert.equal(VALIDATION.pinRefreshW534.v3Client.afterSha256, '6430b63ca83896aef3abed25ee748ea4e41a99c734c286688406fd23d4e48536');
  assert.equal(VALIDATION.pinRefreshW534.v3Client.bytes, 2522725);
  assert.equal(VALIDATION.pinRefreshW534.hookTable.expandedHookSpecs, 264);
  assert.equal(VALIDATION.pinRefreshW534.hookTable.expandedTriggerSpecs, 63);
  assert.equal(VALIDATION.pinRefreshW534.hookTable.expandedDistinctHelpIds, 122);
  assert.equal(VALIDATION.pinRefreshW534.countsUnchanged, true);
  assert.equal(VALIDATION.pinRefreshW534.hookTableUnchanged, true);
  // SW-551 re-pinned after w548; the earlier w534 pin stays historical.
  assert.equal(VALIDATION.pinRefreshW551.v3Client.beforeSha256, '6430b63ca83896aef3abed25ee748ea4e41a99c734c286688406fd23d4e48536');
  assert.equal(VALIDATION.pinRefreshW551.v3Client.afterSha256, '1d14cca5faadf84bbc0f9bae033d48420c8c1d966b2c50e2102c7f1babac1ed3');
  assert.equal(VALIDATION.pinRefreshW551.v3Client.bytes, 2526888);
  assert.equal(VALIDATION.pinRefreshW551.hookTable.expandedHookSpecs, 264);
  assert.equal(VALIDATION.pinRefreshW551.hookTable.expandedTriggerSpecs, 63);
  assert.equal(VALIDATION.pinRefreshW551.hookTable.expandedDistinctHelpIds, 122);
  assert.equal(VALIDATION.pinRefreshW551.countsUnchanged, true);
  assert.equal(VALIDATION.pinRefreshW551.hookTableUnchanged, true);
  // SW-599 batch reconciliation after w596: the current pins moved to the w596
  // snapshot and the earlier pin blocks stay frozen history.
  const w599 = VALIDATION.pinRefreshW599;
  assert.equal(w599.by, 'w599-help-pins-batch');
  assert.equal(w599.baseCommit, '3aa3f4028d135e5749968e0a8c08d04ffd51a4ae');
  assert.equal(w599.v3Client.beforeSha256, '1d14cca5faadf84bbc0f9bae033d48420c8c1d966b2c50e2102c7f1babac1ed3');
  assert.equal(w599.v3Client.afterSha256, '8def27d6ce0132f3a389e6ee5bc3fa578b3e2442e438d78ded14e6578f0167b1');
  assert.equal(w599.v3Client.bytes, 2672188);
  assert.equal(w599.h08Inventory.beforeSha256, '47fe2b220813368bde25669c4e68fc98c8f17da1e75baf77169b4f22903d7a78');
  assert.equal(w599.h08Inventory.afterSha256, 'c02980a50a508f8c58d1f04ed0b669974a412aa2d1b8e5e5981089caa0c10129');
  assert.deepEqual(w599.h08Inventory.countsBefore, { totalControls: 935, withHelpHook: 898, missingHelpHooks: 37, helpHookCoveragePercent: 96.04, questionMarkTriggerCount: 102 });
  assert.deepEqual(w599.h08Inventory.countsAfter, { totalControls: 975, withHelpHook: 937, missingHelpHooks: 38, helpHookCoveragePercent: 96.1, questionMarkTriggerCount: 119 });
  assert.deepEqual(w599.hookTable.after, { originalHookSpecs: 18, originalDistinctHelpIds: 15, expandedHookSpecs: 307, expandedUniqueSelectors: 307, expandedTriggerSpecs: 84, expandedDistinctHelpIds: 133 });
  assert.equal(w599.helpReviewStateUnchanged, true);
  assert.equal(w599.noSourceOrHelpContentEdit, true);
  assert.deepEqual(VALIDATION.recomputedCounts, INVENTORY.counts);
  assert.equal(VALIDATION.staticHookTable.expandedHookSpecs, 384);
  assert.equal(VALIDATION.staticHookTable.expandedTriggerSpecs, 132);
  assert.equal(VALIDATION.staticHookTable.expandedDistinctHelpIds, 176);
  assert.equal(VALIDATION.verdict.releaseGoClaimed, false);
  assert.equal(VALIDATION.verdict.selfReviewed, false);
  assert.equal(VALIDATION.verdict.helpReviewed, false);
  assert.equal(VALIDATION.verdict.independentReviewComplete, false);
  assert.equal(VALIDATION.verdict.coverageGateRed, true);
  assert.equal(VALIDATION.verdict.benchmarkUnreviewed, true);
  const help = VALIDATION.helpReview;
  assert.equal(help.reviewed, false);
  assert.equal(help.criticalSafetyArticles, 18);
  assert.equal(help.criticalWithIndependentReview, 0);
  assert.equal(help.coverageOk, false);
  assert.equal(help.releaseReady, false);
  assert.equal(HELP_SOURCE.reviewed, false);
  assert.equal(HELP_SOURCE.benchmark.reviewed, false);
  assert.equal(HELP_SOURCE.articles.filter((article) => article.verifiedAt).length, 0, 'no article has verifiedAt');
  assert.equal(HELP_SOURCE.articles.filter((article) => article.criticalSafety === true).length, 18);
  // Archived w487 audit evidence is frozen history, not re-pinned.
  const audit = JSON.parse(readFileSync(join(REPO_ROOT, 'reports/evidence/v7-help-new-ui-anchors-audit-2026-12-23.json'), 'utf8'));
  assert.equal(audit.pinnedInputs.v3ClientSha256, '394c596939a1ae00c516dddc2cf356363eed21fb5d7d6dc6a325119c45787244');
  assert.equal(audit.inventory.currentLiveRerun.totalControls, 931);
  assert.equal(audit.findings.find((entry) => entry.id === 'SW-487-F2').status, 'OPEN');
});
