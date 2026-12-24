// V7 H01-H08 — SW-487 independent, read-only Help-anchor audit for the two
// newly added owner UIs: Release Provenance (w439) and Context Quality (w457).
//
// SW-527 refresh: the archived w487 audit evidence stays HISTORICAL (it still
// records diagnostics.check data-only hooks, F1/F2 OPEN at its base). This test
// now checks the CURRENT live hook map after SW-527: five dedicated ui.v7.*
// helpIds (Release Provenance open/refresh, Context Quality refresh, Project
// Health refresh, Project Health select) with sibling ? triggers anchored to
// the dedicated v1.4.0 articles. The independent w500 validation pins and the
// new v10-help-new-ui-triggers.test.js carry the current counts.
//
// Always-on static + Node-VM checks only (no browser, no network, no source
// edits). The audit verifies:
//   1. the 3 rendered controls of the two new UIs resolve through the real
//      HELP_HOOK_SPECS_EXPANDED selector map to an existing helpId
//      (diagnostics.check) and the selector attributes are rendered markup;
//   2. diagnostics.check is an embedded EN/AR contextual entry anchored to a
//      real errors-troubleshooting#recovery source section (no dead anchor),
//      and every helpId in the expanded hook registry resolves the same way;
//   3. contextual help resolves from the embedded registry in a VM whose fetch
//      throws (0 network calls), renders its exact article ref, contains no
//      external URL, and the Help block only calls relative local help routes;
//   4. the H08 rendered inventory was refreshed by SW-494 at base 45713ed2
//      after the w478 Project Health UI: 931/893/38 (95.92%, RED). It counts
//      the 3 w487-audited controls (all data-help-id=diagnostics.check) plus
//      the 2 w478 Project Health controls: the Check button is likewise
//      self-hooked to diagnostics.check, the Project <select> is unhooked
//      (one of the 38 missing). The earlier w388 snapshot (925/888/37) and
//      the w487 rerun at 3dd1b201 (928/891/37) are superseded history;
//   5. the help source is still unreviewed (reviewed:false, 18 critical
//      articles pending / 0 verified, coverage RED, benchmark unreviewed) and
//      no help source text documents Release Provenance or Context Quality —
//      the mapped diagnostics anchor is generic, not feature documentation;
//   6. the new controls are data-help-id-only (no contextual '?' trigger, no
//      aria-describedby-to-help), which is recorded as an open help/a11y gap.
//
// Run:
//   node --test --test-reporter=spec apps/local-runtime/test/v10-help-new-ui-anchors-audit.test.js
//
// Original companion files (w487, new-files-only then; this SW-494 refresh
// edits the pinned counts above in place — still no product source edited):
//   docs/implementation/workstreams/v7-help-new-ui-anchors-audit.md
//   reports/evidence/v7-help-new-ui-anchors-audit-2026-12-23.json

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  buildHelpIndex, getHelpArticle, checkHelpCoverage, searchHelp,
} from '../../../packages/shall-product/src/helpCenter.js';
import { listContextualHelpEntries } from '../../../packages/shall-product/src/contextualHelp.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CLIENT_PATH = join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js');
const HELP_SOURCE_PATH = join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const COMMITTED_INVENTORY_PATH = join(REPO_ROOT, 'reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json');
const AUDIT_EVIDENCE_PATH = join(REPO_ROOT, 'reports/evidence/v7-help-new-ui-anchors-audit-2026-12-23.json');

const CLIENT = readFileSync(CLIENT_PATH, 'utf8');
const HELP_SOURCE = JSON.parse(readFileSync(HELP_SOURCE_PATH, 'utf8'));
const HELP_INDEX = buildHelpIndex(HELP_SOURCE);
const COMMITTED_INVENTORY = JSON.parse(readFileSync(COMMITTED_INVENTORY_PATH, 'utf8'));
const AUDIT_EVIDENCE = JSON.parse(readFileSync(AUDIT_EVIDENCE_PATH, 'utf8'));

// ---------------------------------------------------------------------------
// Source parsing helpers (same extraction style as the existing help tests)
// ---------------------------------------------------------------------------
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

const NEW_UI_SELECTOR = /data-v7(?:release-(?:open|refresh)|cq-refresh|ph-(?:refresh|project))/;
const NEW_UI_SPECS = HOOK_SPECS_EXPANDED.filter((spec) => NEW_UI_SELECTOR.test(spec.selector));
const NEW_UI_ATTRS = ['data-v7release-open', 'data-v7release-refresh', 'data-v7cq-refresh', 'data-v7ph-refresh', 'data-v7ph-project'];
const NEW_UI_HELP_IDS = Object.freeze({
  'data-v7release-open': ['ui.v7.releaseProvenance.open', 'release-provenance', 'what'],
  'data-v7release-refresh': ['ui.v7.releaseProvenance.refresh', 'release-provenance', 'read'],
  'data-v7cq-refresh': ['ui.v7.contextQuality.refresh', 'context-quality', 'read'],
  'data-v7ph-refresh': ['ui.v7.projectHealth.refresh', 'project-health', 'read'],
  'data-v7ph-project': ['ui.v7.projectHealth.project', 'project-health', 'read'],
});

function assertAnchorExists(slug, anchor, label) {
  const article = getHelpArticle(HELP_INDEX, slug, 'en');
  assert.ok(article, `${label}: article ${slug} exists in docs/help/shall-help.v1.json`);
  const sectionIds = (article.body || []).map((section) => section && section.id);
  assert.ok(sectionIds.includes(anchor) || (article.anchors || []).includes(anchor),
    `${label}: anchor ${slug}#${anchor} is a real source section`);
  return article;
}

// A minimal DOM/window stub so the real client source can be evaluated in a VM
// with a fetch that always throws. Copied shape from v10-help-ui-wire.test.js.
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

// ---------------------------------------------------------------------------
// 1. Selector/hook reality for the 3 new controls
// ---------------------------------------------------------------------------

test('SW-527 static — the 5 new-UI controls resolve through live selectors to dedicated ui.v7.* helpIds and each injects a contextual ? trigger', () => {
  assert.equal(NEW_UI_SPECS.length, 5, 'five hook specs cover the five new-UI controls');
  for (const attr of NEW_UI_ATTRS) {
    const [helpId, slug, anchor] = NEW_UI_HELP_IDS[attr];
    const matches = NEW_UI_SPECS.filter((spec) => spec.selector.includes(`[${attr}]`));
    assert.equal(matches.length, 1, `one hook spec matches ${attr}`);
    assert.equal(matches[0].helpId, helpId, `${attr} maps to its dedicated helpId`);
    assert.equal(matches[0].trigger, true, `${attr} has a contextual ? trigger`);
    const entry = HELP_EXTRA_ENTRIES[helpId];
    assert.ok(entry, `${helpId} has an embedded contextual entry`);
    assert.equal(entry.slug, slug, `${helpId} slug`);
    assert.equal(entry.anchor, anchor, `${helpId} anchor`);
    assert.equal(entry.tier, 'routine');
    assert.ok(entry.en.title && entry.en.answer && entry.ar.title && entry.ar.answer, `${helpId} is EN+AR`);
    assertAnchorExists(slug, anchor, helpId);
  }
  // The old combined generic spec still covers the three pre-existing refresh
  // controls only — it no longer prescribes the new-UI help ids.
  const generic = HOOK_SPECS_EXPANDED.find((spec) => spec.helpId === 'diagnostics.check' && /data-v7-readiness-refresh/.test(spec.selector));
  assert.ok(generic && !/data-v7release|data-v7cq|data-v7ph/.test(generic.selector), 'generic v7 refresh spec is separate from the new-UI specs');

  // The controls carry real ids/labels (the audit's live inventory rows).
  assert.match(CLIENT, /id="v3-v7-release-refresh"[^>]*data-v7release-refresh/);
  assert.match(CLIENT, /id="v3-v7-context-quality-refresh"[^>]*data-v7cq-refresh/);
  assert.match(CLIENT, /data-v7release-open="1"[^>]*>Open Release Provenance \(owner only\)</);

  // No legacy spec (re)maps these controls, and every selector token is a
  // rendered control attribute (never a section/container/row).
  assert.equal(HOOK_SPECS.some((spec) => /data-v7(?:release|cq|ph)/.test(String(spec.control || spec.selector || ''))), false);
  const selectorAttrs = new Set();
  for (const spec of NEW_UI_SPECS) {
    for (const m of spec.selector.matchAll(/\[([a-z0-9-]+)\]/g)) selectorAttrs.add(m[1]);
  }
  assert.deepEqual([...selectorAttrs].sort(), [...NEW_UI_ATTRS].sort(), 'the new-UI specs name only the five new-UI control attributes');
  for (const attr of ['data-v7release-open', 'data-v7release-refresh', 'data-v7cq-refresh', 'data-v7ph-refresh']) {
    assert.match(CLIENT, new RegExp(`<button[^>]*${attr.replace(/-/g, '\\-')}`), `${attr} attribute is rendered on a <button>`);
  }
  assert.match(CLIENT, /<select[^>]*data-v7ph-project/, 'data-v7ph-project is rendered on the real <select>');

  // The runtime selector table at the SW-627 base: the SW-614 324/95/140 table
  // plus +60 expanded specs / +37 triggers / +36 PWR ids for the v1.4.4
  // Device Power & Recovery panel and its readiness/capability/state rows.
  assert.equal(HOOK_SPECS.length, 18, 'original hook specs unchanged');
  assert.equal(HOOK_SPECS_EXPANDED.length, 384, 'expanded hook specs at this base (324 SW-614 selectors + 60 SW-627 PWR specs)');
  assert.equal(new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.selector)).size, 384, 'every expanded selector is unique');
  assert.equal(HOOK_SPECS_EXPANDED.filter((spec) => spec.trigger).length, 132, 'expanded trigger specs');
  assert.equal(new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.helpId)).size, 176, 'distinct expanded helpIds');
});

// ---------------------------------------------------------------------------
// 2. The anchor is real (no dead anchor) and the whole expanded map resolves
// ---------------------------------------------------------------------------

test('SW-487 anchor — diagnostics.check resolves to a real errors-troubleshooting#recovery section, EN+AR, and every expanded helpId resolves too', () => {
  const entry = HELP_EXTRA_ENTRIES['diagnostics.check'];
  assert.ok(entry, 'diagnostics.check is an embedded contextual entry');
  assert.equal(entry.slug, 'errors-troubleshooting');
  assert.equal(entry.anchor, 'recovery');
  assert.equal(entry.tier, 'routine');
  for (const loc of ['en', 'ar']) {
    assert.ok(entry[loc] && typeof entry[loc].title === 'string' && entry[loc].title.length > 0, `${loc} title exists`);
    assert.ok(entry[loc] && typeof entry[loc].answer === 'string' && entry[loc].answer.length > 20, `${loc} answer exists`);
  }
  assert.notEqual(entry.en.title, entry.ar.title, 'entry is localized');
  assert.equal(listContextualHelpEntries().some((e) => e.helpId === 'diagnostics.check'), false, 'diagnostics.check is a client extra, not a pure-registry shadow');

  // Real article + real section in both required locales (locale-independent id).
  for (const loc of ['en', 'ar']) {
    const article = getHelpArticle(HELP_INDEX, 'errors-troubleshooting', loc);
    assert.ok(article, `errors-troubleshooting exists in ${loc}`);
    const section = (article.body || []).find((body) => body && body.id === 'recovery');
    assert.ok(section, `recovery section exists in ${loc}`);
    assert.ok(typeof section.heading === 'string' && section.heading.length > 0);
  }
  const enArticle = assertAnchorExists(entry.slug, entry.anchor, 'diagnostics.check');
  const enSection = enArticle.body.find((body) => body.id === 'recovery');
  assert.match(enSection.heading, /read-only diagnostics/i, 'the anchor is the real "Run read-only diagnostics" section');
  assert.match(enSection.text, /read-only checks/i);
  // No dead anchor anywhere in the expanded selector map (176 distinct ids).
  const ids = [...new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.helpId))];
  assert.equal(ids.length, 176);
  for (const id of ids) {
    assert.ok(KNOWN_HELP_IDS.has(id), `expanded hook helpId ${id} has a contextual entry`);
    const e = HELP_EXTRA_ENTRIES[id] || HELP_CONTEXTUAL[id];
    assert.ok(e.slug && e.anchor, `${id} has slug + anchor`);
    assertAnchorExists(e.slug, e.anchor, id);
  }
  // The original 15 ids also resolve (no regression in the legacy map).
  const originalIds = [...new Set(HOOK_SPECS.flatMap((spec) => spec.helpIds || (spec.helpId ? [spec.helpId] : [])))];
  assert.equal(originalIds.length, 15);
  for (const id of originalIds) assert.ok(KNOWN_HELP_IDS.has(id), `original hook helpId ${id} still has an entry`);
});

// ---------------------------------------------------------------------------
// 3. Offline / no-external contextual help
// ---------------------------------------------------------------------------

test('SW-487 offline — diagnostics.check contextual help resolves from embedded data with zero network and no external URL', () => {
  const extraStart = CLIENT.indexOf('const HELP_EXTRA_ENTRIES = ');
  const extraEnd = CLIENT.indexOf('function helpContextualEntry', extraStart);
  assert.ok(extraStart > 0 && extraEnd > extraStart);
  const embedded = CLIENT.slice(extraStart, extraEnd);
  assert.equal(/https?:\/\//.test(embedded), false, 'embedded contextual registry has no external URL');
  assert.equal(/\bfetch\s*\(|XMLHttpRequest|WebSocket/.test(embedded), false, 'embedded contextual registry makes no network call');

  // The in-app Help block only calls the local owner-only help routes and has
  // no external URL anywhere.
  const blockStart = CLIENT.indexOf('// V10 H01/H04/H05 — in-app Help Center');
  const blockEnd = CLIENT.indexOf('async function bootAuthorizedWorkspace() {', blockStart);
  assert.ok(blockStart > 0 && blockEnd > blockStart, 'Help UI block boundaries exist');
  const helpBlock = CLIENT.slice(blockStart, blockEnd);
  const helpApiCalls = [...helpBlock.matchAll(/api\(\s*[`'"]([^`'"]+)/g)].map((m) => m[1]);
  assert.equal(helpApiCalls.length, 5, 'the Help UI block has 5 api() call sites');
  assert.ok(helpApiCalls.some((p) => p.startsWith('/api/v1/help/context?')), 'the Help UI block calls the read-only contextual help route');
  for (const path of helpApiCalls) {
    assert.ok(path.startsWith('/api/v1/help/'), `help call is the relative local help route: ${path}`);
    assert.equal(/^https?:/i.test(path), false, 'help call is not an absolute external URL');
  }
  assert.equal(/https?:\/\//.test(helpBlock), false, 'Help UI block has no external URL');
  assert.equal(/fetch\(\s*[`'"]https?:/i.test(helpBlock), false, 'no external fetch in the Help UI block');

  // Node VM: the whole client source, fetch throws. Opening the contextual
  // card for the new-Ui helpId must not need the network at all.
  const { context, fetchCalls } = createClientVm();
  const entry = context.helpContextualEntry('diagnostics.check');
  assert.ok(entry, 'helpContextualEntry(diagnostics.check) resolves in a no-network VM');
  assert.equal(entry.slug, 'errors-troubleshooting');
  assert.equal(entry.anchor, 'recovery');
  assert.equal(context.helpContextualEntry('release.provenance'), null, 'no invented release-provenance contextual id exists');
  assert.equal(context.helpContextualEntry('context.quality'), null, 'no invented context-quality contextual id exists');
  assert.equal(context.helpContextualEntry('__proto__'), null);
  vm.runInContext("HELP_UI_STATE.open = true; HELP_UI_STATE.locale = 'en'; HELP_UI_STATE.view = 'home'; HELP_UI_STATE.stack = []; HELP_UI_STATE.contextual = null; HELP_UI_STATE.error = null;", context);
  context.openHelpContextual('diagnostics.check');
  assert.equal(fetchCalls.length, 0, 'opening the contextual card for the new-UI anchor made ZERO network calls');
  const state = JSON.parse(vm.runInContext("JSON.stringify({ open: HELP_UI_STATE.open, view: HELP_UI_STATE.view, helpId: HELP_UI_STATE.contextual && HELP_UI_STATE.contextual.helpId, slug: HELP_UI_STATE.contextual && HELP_UI_STATE.contextual.entry && HELP_UI_STATE.contextual.entry.slug, anchor: HELP_UI_STATE.contextual && HELP_UI_STATE.contextual.entry && HELP_UI_STATE.contextual.entry.anchor })", context));
  assert.deepEqual(state, { open: true, view: 'contextual', helpId: 'diagnostics.check', slug: 'errors-troubleshooting', anchor: 'recovery' });
  const html = context.helpContextualHtml();
  assert.ok(html.includes('errors-troubleshooting#recovery'), 'contextual card renders the exact real article ref');
  assert.ok(html.includes(entry.en.title), 'contextual card renders the embedded EN title');
  assert.ok(html.includes('data-help-context-article="errors-troubleshooting#recovery"'), 'contextual card linker points at the real anchor');
  assert.equal(/https?:\/\//.test(html), false, 'rendered contextual card contains no external URL');
  // Arabic copy also comes from embedded data, still with zero fetch.
  vm.runInContext("HELP_UI_STATE.locale = 'ar';", context);
  const arHtml = context.helpContextualHtml();
  assert.ok(arHtml.includes(entry.ar.title), 'contextual card renders the embedded AR title');
  assert.equal(fetchCalls.length, 0, 'locale switch made zero network calls');

  // The audit evidence records the same offline facts.
  assert.equal(AUDIT_EVIDENCE.contextualOffline.vmFetchCallsForContextualOpen, 0);
  assert.equal(AUDIT_EVIDENCE.contextualOffline.externalUrlsInContextualRegistry, 0);
  assert.equal(AUDIT_EVIDENCE.contextualOffline.renderedReference, 'errors-troubleshooting#recovery');
});

// ---------------------------------------------------------------------------
// 4. Inventory counts current
// ---------------------------------------------------------------------------

test('SW-627 inventory refresh — committed 1039/997/42 (95.96%, RED) at 5f847405 includes the PWR panel hooks; the archived w487 snapshot stays historical', () => {
  const c = COMMITTED_INVENTORY.counts;
  assert.equal(COMMITTED_INVENTORY.worker, 'w627-pwr-live-help-pins');
  assert.equal(COMMITTED_INVENTORY.task, 'SW-627 / PWR-10 / H08 / H04 / current-validation');
  assert.equal(COMMITTED_INVENTORY.branch, 'swarm/v10-pwr-help-live-hooks-final-pins');
  assert.equal(COMMITTED_INVENTORY.baseCommit, '5f847405');
  assert.equal(COMMITTED_INVENTORY.worktree, '.worktrees/worker-627-pwr-live-help-pins');
  assert.equal(COMMITTED_INVENTORY.timeline.treeId, 'tree-5b69afa374319480');
  assert.deepEqual([c.totalControls, c.withHelpHook, c.missingHelpHooks], [1039, 997, 42]);
  assert.equal(c.status, 'RED');
  assert.equal(c.ok, false);
  assert.equal(c.helpHookCoveragePercent, 95.96);
  assert.equal(COMMITTED_INVENTORY.inventory.items.length, 1039);
  assert.equal(COMMITTED_INVENTORY.inventory.surfaces.length, 79);
  assert.equal(COMMITTED_INVENTORY.helpUi.questionMarkTriggerCount, 164);
  assert.equal(COMMITTED_INVENTORY.helpUi.dataHelpIdElementsInFinalDom, 443);
  assert.equal(COMMITTED_INVENTORY.helpUi.ariaDescribedByControls, 18);
  assert.equal(COMMITTED_INVENTORY.helpUi.ariaDescribedByHelpControls, 0);

  // The 5 new-UI controls: self-hooked to dedicated helpIds, each with a ? trigger.
  for (const [attr, [helpId]] of Object.entries(NEW_UI_HELP_IDS)) {
    const rows = COMMITTED_INVENTORY.inventory.items.filter((item) => String(item.action) === `${attr.replace(/^data-/, 'data-')}` || item.dataAttributes[attr] != null);
    const control = rows.find((item) => item.helpId === helpId && item.helpHookKind === 'data-help-id' && item.helpHookVia === 'self');
    assert.ok(control, `inventory has the ${attr} control self-hooked to ${helpId}`);
    const trigger = COMMITTED_INVENTORY.inventory.items.find((item) => item.action === `data-help-trigger=${helpId}`);
    assert.ok(trigger, `inventory has the ? trigger for ${helpId}`);
    assert.equal(trigger.helpId, helpId);
    assert.equal(trigger.helpHookKind, 'data-help-id');
    assert.equal(trigger.label.startsWith('Help: '), true, 'trigger has an accessible label');
  }
  const triggerRows = COMMITTED_INVENTORY.inventory.items.filter((item) => String(item.action).startsWith('data-help-trigger=ui.v7.'));
  assert.equal(triggerRows.length, 5, 'exactly five new-UI ? triggers rendered');
  const missing = COMMITTED_INVENTORY.inventory.items.filter((item) => !item.helpHookKind);
  assert.equal(missing.length, 42);
  assert.equal(missing.some((item) => item.action === 'data-v7ph-project'), false, 'the Project Health select is no longer missing');
  assert.equal(missing.some((item) => item.action === 'data-v7qe-refresh' && item.surfaceId === 'settings:v7-controls'), true, 'the new w596 missing control is Check QA evidence');
  assert.equal(COMMITTED_INVENTORY.inventory.surfaces.find((surface) => surface.surfaceId === 'settings:v7-controls').missingHelpHooks, 1);

  // The archived w487/SW-494 snapshot (AUDIT evidence) stays historical and is
  // NOT rewritten: 931/893/38, 98 ?, F1/F2 OPEN, 0 new-UI ? triggers.
  const cur = AUDIT_EVIDENCE.inventory.currentLiveRerun;
  assert.deepEqual([cur.totalControls, cur.withHelpHook, cur.missingHelpHooks], [931, 893, 38], 'archived w487/SW-494 snapshot kept intact');
  assert.equal(cur.helpHookCoveragePercent, 95.92);
  assert.equal(cur.questionMarkTriggerCount, 98);
  assert.equal(AUDIT_EVIDENCE.inventory.priorLiveRerunAt487Base.totalControls, 928);
  assert.equal(AUDIT_EVIDENCE.newUiAnchorMap.staticRegistryCounts.expandedHookSpecs, 261, 'archived static counts stay historical');
  assert.equal(AUDIT_EVIDENCE.inventory.freshness.committedIsStale, false, 'freshness flag describes the archived w494 snapshot only');
  assert.equal(AUDIT_EVIDENCE.findings.find((f) => f.id === 'SW-487-F2').status, 'OPEN', 'archived F2 stays OPEN at its snapshot');

  // Delta from the archived w487 rerun (928/891/37, 97 ?): +67 triggers (the
  // w527/w596/SW-614 hooks + the 35 PWR ? triggers + the fixture row);
  // missing +5 (data-v7qe-refresh + 4 legacy remote-view controls).
  const prior = AUDIT_EVIDENCE.inventory.priorLiveRerunAt487Base;
  assert.deepEqual([prior.totalControls, prior.withHelpHook, prior.missingHelpHooks], [928, 891, 37]);
  assert.equal(c.totalControls - prior.totalControls, 111, '+43 w627 remote-view controls (PWR panel + legacy) over the w614 delta of 67');
  assert.equal(c.withHelpHook - prior.withHelpHook, 106);
  assert.equal(c.missingHelpHooks - prior.missingHelpHooks, 5, 'four legacy remote-view controls + the w596 QA-evidence button');
  assert.equal(COMMITTED_INVENTORY.helpUi.questionMarkTriggerCount - prior.questionMarkTriggerCount, 67, '97→164 at this fixture variant');
  assert.deepEqual(COMMITTED_INVENTORY.inventory.surfaces.find((surface) => surface.surfaceId === 'view:remote') && [COMMITTED_INVENTORY.inventory.surfaces.find((surface) => surface.surfaceId === 'view:remote').controlCount, COMMITTED_INVENTORY.inventory.surfaces.find((surface) => surface.surfaceId === 'view:remote').withHelpHook, COMMITTED_INVENTORY.inventory.surfaces.find((surface) => surface.surfaceId === 'view:remote').missingHelpHooks], [44, 40, 4]);

  // SW-614 account-security card + three enabled confirmation dialogs: 20
  // controls, all self-hooked to the v1.4.3 account-security helpIds.
  const accountItems = COMMITTED_INVENTORY.inventory.items.filter((item) => item.surfaceId === 'settings:account-security' || item.surfaceId.startsWith('dialog:account-security-'));
  assert.equal(accountItems.length, 20);
  assert.equal(accountItems.every((item) => item.helpHookKind === 'data-help-id' && item.helpId.startsWith('settings.account-security')), true);
  assert.equal(COMMITTED_INVENTORY.inventory.surfaces.find((surface) => surface.surfaceId === 'settings:account-security').withHelpHook, 11);
});

// ---------------------------------------------------------------------------
// 5. Unreviewed help + missing coverage/docs, honestly
// ---------------------------------------------------------------------------

test('SW-487 honesty — help is reviewed:false with 18 critical articles pending / 0 verified, coverage RED; the archived w487 gap snapshot stays historical and SW-516 now documents the new UIs', () => {
  assert.equal(HELP_SOURCE.reviewed, false);
  assert.equal(HELP_SOURCE.sourceStatus, 'baseline-authored-unreviewed');
  assert.equal(HELP_SOURCE.version, '1.4.6');
  assert.equal(HELP_SOURCE.updatedAt, '2026-12-23');
  assert.equal(HELP_SOURCE.reviewQueue.reviewed, false);
  assert.equal(HELP_SOURCE.reviewQueue.status, 'pending-independent-review');
  assert.equal(HELP_SOURCE.reviewQueue.pendingCounts.criticalArticles, 18);
  assert.equal(HELP_SOURCE.reviewQueue.pendingCounts.articles, 30);
  const critical = HELP_SOURCE.articles.filter((article) => article.criticalSafety === true);
  assert.equal(critical.length, 18, '18 criticalSafety articles');
  assert.equal(critical.filter((article) => article.verifiedAt).length, 0, '0 critical articles have verifiedAt');
  assert.equal(HELP_SOURCE.articles.filter((article) => article.verifiedAt).length, 0, 'no article has verifiedAt at this base');
  assert.equal(HELP_SOURCE.benchmark.reviewed, false, 'benchmark stays unreviewed');

  const coverage = checkHelpCoverage(HELP_SOURCE);
  assert.equal(coverage.ok, false, 'help coverage gate is RED');
  assert.equal(coverage.summary.failures, 18, '18 failures');
  assert.deepEqual(coverage.summary.byCode, { 'missing-critical-verification': 18 });
  assert.equal(coverage.summary.articles.total, 30);
  assert.equal(coverage.summary.articles.critical, 18);
  assert.equal(coverage.summary.articles.fullyLocalized, 30);
  // Help-source inventory counts are self-consistent (mapped) but static and
  // explicitly not the exhaustive shipped-surface list. SW-516 added content only.
  assert.equal(coverage.summary.screens.total, 27);
  assert.equal(coverage.summary.screens.mapped, 27);
  assert.equal(coverage.summary.actions.total, 80);
  assert.equal(coverage.summary.actions.mapped, 80);
  assert.equal(HELP_SOURCE.inventory.screens.length, 27);
  assert.equal(HELP_SOURCE.inventory.actions.length, 80);
  assert.match(HELP_SOURCE.inventory.scope, /not the exhaustive shipped surface list/i);
  assert.equal(/provenance|release provenance|context quality/i.test(JSON.stringify(HELP_SOURCE.inventory)), false, 'help inventory has no new-UI screen/action');
  // The historical w487 audit evidence reports the same review state, and does not self-review.
  const status = AUDIT_EVIDENCE.helpContentReviewStatus;
  assert.equal(status.reviewed, false);
  assert.equal(status.criticalSafetyArticles, 18);
  assert.equal(status.criticalVerified, 0);
  assert.equal(status.pendingCriticalArticles, 18);
  assert.equal(status.coverageFailures, 18);
  assert.equal(status.releaseReady, false);
  assert.equal(status.selfReviewedByThisAudit, false);
  assert.equal(status.verifiedAtSetByThisAudit, 0);

  // The archived w487 audit snapshot recorded the pre-content gap (F1 OPEN,
  // 0 articles documenting the new UIs). It stays historical and is not
  // rewritten; SW-516 adds dedicated EN+AR content after that snapshot.
  assert.equal(AUDIT_EVIDENCE.articleCoverageGap.genericAnchorOnly, true);
  assert.equal(AUDIT_EVIDENCE.articleCoverageGap.articleSectionsDocumentingReleaseProvenanceOrContextQuality, 0);
  assert.ok(AUDIT_EVIDENCE.findings.some((f) => f.id === 'SW-487-F1' && f.status === 'OPEN' && /no Help Center article/i.test(f.title)));

  const helpText = JSON.stringify(HELP_SOURCE).toLowerCase();
  for (const term of ['release provenance', 'context quality', 'project health']) {
    assert.equal(helpText.includes(term), true, `SW-516 help source now mentions "${term}"`);
  }
  const provenanceHits = searchHelp(HELP_INDEX, 'provenance', { locale: 'en' });
  assert.ok(provenanceHits.total > 0, 'Help Center search for "provenance" finds the dedicated article');
  assert.equal(provenanceHits.results[0].articleId, 'release-provenance');
  assert.equal(searchHelp(HELP_INDEX, 'context quality', { locale: 'en' }).results[0].articleId, 'context-quality');
  assert.equal(searchHelp(HELP_INDEX, 'project health', { locale: 'en' }).results[0].articleId, 'project-health');
  for (const id of ['release-provenance', 'context-quality', 'project-health']) {
    const article = HELP_SOURCE.articles.find((entry) => entry.id === id);
    assert.ok(article, `${id} article exists`);
    assert.equal(article.criticalSafety, false, `${id} is non-critical documentation`);
    assert.equal(article.verifiedAt, null, `${id} stays unreviewed`);
    assert.equal(article.sourceStatus, 'baseline-authored-unreviewed', `${id} sourceStatus`);
    assert.deepEqual(Object.keys(article.locales).sort(), ['ar', 'en'], `${id} is EN+AR`);
  }
  // Dedicated content covers the SW-487-F1 claims in EN and AR.
  const articleText = (id) => JSON.stringify(HELP_SOURCE.articles.find((entry) => entry.id === id)).toLowerCase();
  for (const term of ['source checkout', 'unknown', 'verified:false', 'can never be verified', '/api/v1/v7/release/provenance', 'remedies', 'limitations']) {
    assert.ok(articleText('release-provenance').includes(term), `Release Provenance content covers "${term}"`);
  }
  for (const term of ['persisted', 'read-only', 'currentrequirements', 'not observed', 'auto-apply', 'correctionid', 'requiresowneraction', 'autoapply']) {
    assert.ok(articleText('context-quality').includes(term), `Context Quality content covers "${term}"`);
  }
  for (const term of ['project picker', 'read-only', 'unknown is not healthy', 'never repairs', 'dimensions', 'dependencies', 'coverage', 'security']) {
    assert.ok(articleText('project-health').includes(term), `Project Health content covers "${term}"`);
  }
  assert.deepEqual(HELP_SOURCE.articles.find((entry) => entry.id === 'release-provenance').anchors, ['what', 'read', 'statuses', 'checks', 'remedies', 'limits']);
  assert.deepEqual(HELP_SOURCE.articles.find((entry) => entry.id === 'context-quality').anchors, ['what', 'read', 'report', 'current-requirements', 'corrections', 'limits']);
  assert.deepEqual(HELP_SOURCE.articles.find((entry) => entry.id === 'project-health').anchors, ['what', 'read', 'report', 'dimensions', 'actions', 'limits']);
  assert.equal((JSON.stringify(HELP_SOURCE).match(/https?:\/\//g) || []).length, 0, 'new help content adds no external URL');
  // The contextual diagnostics entry is unchanged and still generic: SW-516 did
  // not edit v3-client.js hooks or add a contextual entry (parallel w515 owns it).
  const entry = HELP_EXTRA_ENTRIES['diagnostics.check'];
  const section = getHelpArticle(HELP_INDEX, entry.slug, 'en').body.find((body) => body.id === entry.anchor);
  assert.equal(/release provenance|context quality/i.test(section.text), false, 'diagnostics.recovery section still does not document the new UIs');
  assert.equal(/provenance|release provenance|context quality/i.test(entry.en.answer), false, 'diagnostics.check answer stays generic');
});

// ---------------------------------------------------------------------------
// 6. A11y / contextual-help reachability for the new controls
// ---------------------------------------------------------------------------

test('SW-527 a11y — each new-UI control has an accessible name, a dedicated data-help-id and a sibling ? button with an accessible aria-label', () => {
  assert.equal(NEW_UI_SPECS.length, 5);
  assert.equal(NEW_UI_SPECS.every((spec) => spec.trigger === true), true, 'all five new-UI hook specs inject a contextual ? trigger');
  // Contextual help opens from the data-help-trigger click handler.
  assert.match(CLIENT, /const trigger = t\.closest\('\[data-help-trigger\]'\);\s*\n\s*if \(trigger\) \{ e\.preventDefault\(\); e\.stopPropagation\(\); openHelpContextual\(/);
  // The trigger is a real <button type=button> with an accessible name.
  assert.match(CLIENT, /function helpMakeTrigger\(helpId\) \{[\s\S]*?btn\.type = 'button';[\s\S]*?btn\.setAttribute\('data-help-trigger', helpId\);[\s\S]*?btn\.setAttribute\('aria-label', label\);[\s\S]*?btn\.textContent = '\?';/);
  assert.match(CLIENT, /function helpTriggerLabel\(helpId\) \{[\s\S]*?Help: /, 'trigger label has a readable prefix');
  // Existing aria-describedby stays on the read-only notes (not a help hook).
  assert.match(CLIENT, /id="v3-v7-release-refresh"[^>]*aria-describedby="v3-v7-release-note"/);
  assert.match(CLIENT, /id="v3-v7-context-quality-refresh"[^>]*aria-describedby="v3-v7-context-quality-note"/);
  assert.match(CLIENT, /id="v3-v7-project-health-project"[^>]*data-v7ph-project aria-describedby="v3-v7-project-health-note"/);
  assert.match(CLIENT, /id="v3-v7-project-health-refresh"[^>]*data-v7ph-refresh aria-describedby="v3-v7-project-health-note"/);
  // The archived w487 findings stay as recorded history: F2 OPEN at that base.
  const f2 = AUDIT_EVIDENCE.findings.find((f) => f.id === 'SW-487-F2');
  assert.ok(f2 && f2.status === 'OPEN' && /data-help-id-only/i.test(f2.title));
  assert.equal(AUDIT_EVIDENCE.a11y.contextualTriggerInjectedForNewControls, false, 'archived a11y snapshot stays historical');
  // Inherited w469 observations stay visible.
  const inherited = AUDIT_EVIDENCE.a11y.inheritedOpenObservations.map((obs) => obs.id).sort();
  assert.deepEqual(inherited, ['W469-O1', 'W469-O2']);
});
