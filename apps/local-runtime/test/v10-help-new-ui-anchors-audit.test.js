// V7 H01-H08 — SW-487 independent, read-only Help-anchor audit for the two
// newly added owner UIs: Release Provenance (w439) and Context Quality (w457).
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

const NEW_UI_SELECTOR = /data-v7(?:release-(?:open|refresh)|cq-refresh)/;
const NEW_UI_SPECS = HOOK_SPECS_EXPANDED.filter((spec) => NEW_UI_SELECTOR.test(spec.selector));
const NEW_UI_ATTRS = ['data-v7release-open', 'data-v7release-refresh', 'data-v7cq-refresh'];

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

test('SW-487 static — the 3 Release Provenance / Context Quality controls resolve through live selectors to diagnostics.check', () => {
  assert.equal(NEW_UI_SPECS.length, 2, 'exactly the two hook specs touch the two new UIs');
  for (const attr of NEW_UI_ATTRS) {
    const matches = NEW_UI_SPECS.filter((spec) => spec.selector.includes(`[${attr}]`));
    assert.equal(matches.length, 1, `one hook spec matches ${attr}`);
    assert.equal(matches[0].helpId, 'diagnostics.check', `${attr} is mapped to the existing diagnostics.check helpId`);
    assert.ok(!matches[0].trigger, `${attr} has no contextual ? trigger (data-only mapping)`);
    // The selector is live only because the real client markup renders this
    // exact attribute inside a <button> open tag.
    const escaped = attr.replace(/-/g, '\\-');
    assert.match(CLIENT, new RegExp(`<button[^>]*${escaped}`), `${attr} is really rendered on a <button> in v3-client.js`);
  }
  // The release spec covers both of its controls in one selector list.
  const releaseSpec = NEW_UI_SPECS.find((spec) => spec.selector.includes('data-v7release-refresh'));
  assert.ok(releaseSpec.selector.includes('[data-v7release-open]'), 'release spec also covers the About "Open Release Provenance" control');
  assert.equal(releaseSpec.helpId, 'diagnostics.check');
  assert.equal(NEW_UI_SPECS.find((spec) => spec.selector.includes('data-v7cq-refresh')).helpId, 'diagnostics.check');

  // The controls carry real ids/labels (the audit's live inventory rows).
  assert.match(CLIENT, /id="v3-v7-release-refresh"[^>]*data-v7release-refresh/);
  assert.match(CLIENT, /id="v3-v7-context-quality-refresh"[^>]*data-v7cq-refresh/);
  assert.match(CLIENT, /data-v7release-open="1"[^>]*>Open Release Provenance \(owner only\)</);

  // No legacy spec already (re)maps these controls, and the new-UI specs do
  // not accidentally hook a whole container: every [] token is a control attr.
  assert.equal(HOOK_SPECS.some((spec) => /data-v7(?:release|cq)/.test(String(spec.control || spec.selector || ''))), false);
  const selectorAttrs = new Set();
  for (const spec of NEW_UI_SPECS) {
    for (const m of spec.selector.matchAll(/\[([a-z0-9-]+)\]/g)) selectorAttrs.add(m[1]);
  }
  // The release spec shares its selector list with 3 pre-existing v7 refresh
  // controls; every attribute it names is a rendered <button> attribute
  // (never a section/container/row), and the 3 new-UI attributes are all present.
  assert.deepEqual([...selectorAttrs].sort(), [
    'data-v7-readiness-refresh', 'data-v7-refresh', 'data-v7cq-refresh',
    'data-v7q-refresh', 'data-v7release-open', 'data-v7release-refresh',
  ], 'the new-UI specs name only rendered control attributes (no container/row hook)');
  for (const attr of NEW_UI_ATTRS) assert.ok(selectorAttrs.has(attr), `the new-UI attribute ${attr} is part of the selector map`);
  for (const attr of selectorAttrs) assert.match(CLIENT, new RegExp(`<button[^>]*${attr.replace(/-/g, '\\-')}`), `${attr} attribute is rendered on a <button>`);

  // The runtime selector table is not stale: the static counts are pinned.
  assert.equal(HOOK_SPECS.length, 18, 'original hook specs unchanged');
  assert.equal(HOOK_SPECS_EXPANDED.length, 261, 'expanded hook specs at this base (w487 260 + w478 Project Health 1)');
  assert.equal(new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.selector)).size, 261, 'every expanded selector is unique');
  assert.equal(HOOK_SPECS_EXPANDED.filter((spec) => spec.trigger).length, 58, 'expanded trigger specs');
  assert.equal(new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.helpId)).size, 117, 'distinct expanded helpIds');
  // SW-494 refresh: w478's Project Health UI added one data-only spec, mapped
  // to the same existing generic diagnostics.check id (no new helpId).
  const phSpecs = HOOK_SPECS_EXPANDED.filter((spec) => /data-v7ph-/.test(String(spec.selector)));
  assert.equal(phSpecs.length, 1, 'one hook spec covers the w478 Project Health control');
  assert.equal(phSpecs[0].selector, '[data-v7ph-refresh]');
  assert.equal(phSpecs[0].helpId, 'diagnostics.check');
  assert.ok(!phSpecs[0].trigger, 'Project Health control has no contextual ? trigger (data-only mapping)');
  assert.match(CLIENT, /<button[^>]*data-v7ph-refresh/, 'data-v7ph-refresh is rendered on a <button> in v3-client.js');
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
  // No dead anchor anywhere in the expanded selector map (117 distinct ids).
  const ids = [...new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.helpId))];
  assert.equal(ids.length, 117);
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
  assert.equal(helpApiCalls.length, 4, 'the Help UI block has 4 api() call sites');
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

test('SW-494 inventory refresh — committed 931/893/38 (95.92%, RED) at 45713ed2 includes the 3 w487-audited controls and the 2 w478 Project Health controls', () => {
  const c = COMMITTED_INVENTORY.counts;
  assert.equal(COMMITTED_INVENTORY.baseCommit, '45713ed2', 'committed inventory is the SW-494 refresh at this base');
  assert.equal(COMMITTED_INVENTORY.worker, 'w494-help-inventory-refresh');
  assert.equal(COMMITTED_INVENTORY.task, 'SW-494 / H08 (refresh of SW-388 H04/H08 inventory)');
  assert.equal(COMMITTED_INVENTORY.branch, 'swarm/v7-help-h08-inventory-refresh');
  assert.equal(COMMITTED_INVENTORY.timeline.treeId, 'tree-5b69afa374319480');
  assert.deepEqual([c.totalControls, c.withHelpHook, c.missingHelpHooks], [931, 893, 38]);
  assert.equal(c.status, 'RED');
  assert.equal(c.ok, false);
  assert.equal(c.helpHookCoveragePercent, 95.92);
  assert.equal(COMMITTED_INVENTORY.inventory.items.length, 931);
  assert.equal(COMMITTED_INVENTORY.inventory.surfaces.length, 74);
  assert.equal(COMMITTED_INVENTORY.helpUi.questionMarkTriggerCount, 98);
  assert.equal(COMMITTED_INVENTORY.helpUi.dataHelpIdElementsInFinalDom, 384);
  assert.equal(COMMITTED_INVENTORY.helpUi.ariaDescribedByControls, 9);
  assert.equal(COMMITTED_INVENTORY.helpUi.ariaDescribedByHelpControls, 0);

  // The refreshed inventory contains all 3 w487-audited controls, all
  // self-hooked data-help-id -> diagnostics.check.
  assert.deepEqual(
    COMMITTED_INVENTORY.inventory.items.filter((item) => ['data-v7release-open=1', 'data-v7release-refresh', 'data-v7cq-refresh'].includes(item.action)).map((item) => item.action),
    ['data-v7release-open=1', 'data-v7release-refresh', 'data-v7cq-refresh']
  );
  for (const action of ['data-v7release-open=1', 'data-v7release-refresh', 'data-v7cq-refresh']) {
    const row = COMMITTED_INVENTORY.inventory.items.find((item) => item.action === action);
    assert.ok(row, `refreshed inventory includes ${action}`);
    assert.equal(row.helpId, 'diagnostics.check');
    assert.equal(row.helpHookKind, 'data-help-id');
    assert.equal(row.helpHookVia, 'self');
  }
  // ... and the 2 w478 Project Health controls: hooked button + unhooked select.
  const phRows = COMMITTED_INVENTORY.inventory.items.filter((item) => /^data-v7ph-/.test(String(item.action || '')));
  assert.equal(phRows.length, 2, 'w478 Project Health adds 2 rendered controls');
  const phRefresh = phRows.find((item) => item.action === 'data-v7ph-refresh');
  assert.equal(phRefresh.surfaceId, 'settings:v7-controls');
  assert.equal(phRefresh.helpId, 'diagnostics.check');
  assert.equal(phRefresh.helpHookKind, 'data-help-id');
  assert.equal(phRefresh.helpHookVia, 'self');
  const phProject = phRows.find((item) => item.action === 'data-v7ph-project');
  assert.equal(phProject.surfaceId, 'settings:v7-controls');
  assert.equal(phProject.helpId, null, 'Project Health project <select> is honestly unhooked');
  assert.equal(phProject.helpHookKind, null);
  assert.deepEqual(phProject.ariaDescribedBy, ['v3-v7-project-health-note'], 'select only references the read-only note (not help)');

  const cur = AUDIT_EVIDENCE.inventory.currentLiveRerun;
  assert.deepEqual([cur.totalControls, cur.withHelpHook, cur.missingHelpHooks], [931, 893, 38]);
  assert.equal(cur.status, 'RED');
  assert.equal(cur.ok, false);
  assert.equal(cur.helpHookCoveragePercent, 95.92);
  assert.equal(cur.surfacesEnumerated, 74);
  assert.equal(cur.surfacesWithControls, 73);
  assert.equal(cur.surfacesWithAnyHelpHook, 69);
  assert.equal(cur.questionMarkTriggerCount, 98);
  assert.equal(cur.dataHelpIdElementsInFinalDom, 384);
  assert.equal(cur.ariaDescribedByControls, 9);
  assert.equal(cur.ariaDescribedByHelpControls, 0);
  assert.equal(cur.helpHookKinds.dataHelpId, 893);
  assert.equal(cur.helpHookKinds.ariaDescribedByToHelp, 0);
  assert.equal(cur.consequential, 155);
  assert.equal(cur.disabled, 19);
  // 893 + 38 = 931; missing is the prior 37 + the Project Health select.
  assert.equal(cur.withHelpHook + cur.missingHelpHooks, cur.totalControls);
  const missingBySurfaceSum = Object.values(cur.missingBySurface).reduce((sum, n) => sum + n, 0);
  assert.equal(missingBySurfaceSum, 38, 'the 38 missing controls by surface sum to 38');
  assert.equal(cur.missingBySurface['settings:appearance'], 10, 'largest missing surface unchanged (appearance)');
  assert.equal(cur.missingBySurface['settings:v7-controls'], 1, 'the one missing control in settings:v7-controls is the Project Health select');
  assert.equal(cur.missingBySurface['settings:build'] === undefined, true, 'settings:build has no missing hook');
  assert.equal(cur.missingHelpHookSurfaceIds.includes('settings:v7-controls'), true);

  // Delta from the original w487 rerun (928/891/37): the 2 Project Health
  // controls (+1 hooked, +1 missing) plus the documented ±1 fixture
  // plugin-health variance (one extra hooked row + its ? trigger).
  const prior = AUDIT_EVIDENCE.inventory.priorLiveRerunAt487Base;
  assert.deepEqual([prior.totalControls, prior.withHelpHook, prior.missingHelpHooks], [928, 891, 37]);
  assert.equal(prior.helpHookCoveragePercent, 96.01);
  assert.equal(prior.questionMarkTriggerCount, 97);
  assert.equal(cur.totalControls - prior.totalControls, 3);
  assert.equal(cur.withHelpHook - prior.withHelpHook, 2);
  assert.equal(cur.missingHelpHooks - prior.missingHelpHooks, 1);
  assert.equal(AUDIT_EVIDENCE.inventory.deltaCommittedToCurrent.totalControls, 3);
  assert.equal(AUDIT_EVIDENCE.inventory.deltaCommittedToCurrent.withHelpHook, 2);
  assert.equal(AUDIT_EVIDENCE.inventory.deltaCommittedToCurrent.missingHelpHooks, 1);

  // Static selector/table counts match the evidence's pinned source counts.
  const staticCounts = AUDIT_EVIDENCE.newUiAnchorMap.staticRegistryCounts;
  assert.equal(staticCounts.expandedHookSpecs, HOOK_SPECS_EXPANDED.length);
  assert.equal(staticCounts.expandedHookSpecs, 261);
  assert.equal(staticCounts.uniqueExpandedSelectors, new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.selector)).size);
  assert.equal(staticCounts.expandedTriggerSpecs, HOOK_SPECS_EXPANDED.filter((spec) => spec.trigger).length);
  assert.equal(staticCounts.expandedDistinctHelpIds, new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.helpId)).size);
  // Honest freshness flag: the commit refresh resolved the stale inventory,
  // and SW-487-F3 is closed by it (F1/F2 stay open).
  assert.equal(AUDIT_EVIDENCE.inventory.freshness.committedIsStale, false);
  const f3 = AUDIT_EVIDENCE.findings.find((f) => f.id === 'SW-487-F3');
  assert.equal(f3.status, 'RESOLVED_BY_SW-494_REFRESH');
});

// ---------------------------------------------------------------------------
// 5. Unreviewed help + missing coverage/docs, honestly
// ---------------------------------------------------------------------------

test('SW-487 honesty — help is reviewed:false with 18 critical articles pending / 0 verified, coverage RED; the archived w487 gap snapshot stays historical and SW-516 now documents the new UIs', () => {
  assert.equal(HELP_SOURCE.reviewed, false);
  assert.equal(HELP_SOURCE.sourceStatus, 'baseline-authored-unreviewed');
  assert.equal(HELP_SOURCE.version, '1.4.0');
  assert.equal(HELP_SOURCE.updatedAt, '2026-12-23');
  assert.equal(HELP_SOURCE.reviewQueue.reviewed, false);
  assert.equal(HELP_SOURCE.reviewQueue.status, 'pending-independent-review');
  assert.equal(HELP_SOURCE.reviewQueue.pendingCounts.criticalArticles, 18);
  assert.equal(HELP_SOURCE.reviewQueue.pendingCounts.articles, 26);
  const critical = HELP_SOURCE.articles.filter((article) => article.criticalSafety === true);
  assert.equal(critical.length, 18, '18 criticalSafety articles');
  assert.equal(critical.filter((article) => article.verifiedAt).length, 0, '0 critical articles have verifiedAt');
  assert.equal(HELP_SOURCE.articles.filter((article) => article.verifiedAt).length, 0, 'no article has verifiedAt at this base');
  assert.equal(HELP_SOURCE.benchmark.reviewed, false, 'benchmark stays unreviewed');

  const coverage = checkHelpCoverage(HELP_SOURCE);
  assert.equal(coverage.ok, false, 'help coverage gate is RED');
  assert.equal(coverage.summary.failures, 18, '18 failures');
  assert.deepEqual(coverage.summary.byCode, { 'missing-critical-verification': 18 });
  assert.equal(coverage.summary.articles.total, 26);
  assert.equal(coverage.summary.articles.critical, 18);
  assert.equal(coverage.summary.articles.fullyLocalized, 26);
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

test('SW-487 a11y — the 3 new controls have accessible names but only data-help-id (no ? trigger, no aria-describedby-to-help)', () => {
  // No help trigger is attached to the new controls: their specs are data-only.
  assert.equal(NEW_UI_SPECS.some((spec) => spec.trigger === true), false, 'new-UI hook specs are data-only');
  // Contextual help only opens from data-help-trigger (and openers).
  assert.match(CLIENT, /const trigger = t\.closest\('\[data-help-trigger\]'\);\s*\n\s*if \(trigger\) \{ e\.preventDefault\(\); e\.stopPropagation\(\); openHelpContextual\(/);
  // There is no .disabled variant for diagnostics.check, so the aria-disabled
  // loading state of the two check buttons would not get a disabled-state answer.
  assert.equal(Object.prototype.hasOwnProperty.call(HELP_EXTRA_ENTRIES, 'diagnostics.check.disabled'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(HELP_CONTEXTUAL, 'diagnostics.check.disabled'), false);
  // aria-describedby on the two check buttons points at the read-only note,
  // never at help content (live inventory: ariaDescribedByHelpControls = 0).
  assert.match(CLIENT, /id="v3-v7-release-refresh"[^>]*aria-describedby="v3-v7-release-note"/);
  assert.match(CLIENT, /id="v3-v7-context-quality-refresh"[^>]*aria-describedby="v3-v7-context-quality-note"/);
  assert.equal(AUDIT_EVIDENCE.a11y.ariaDescribedByHelpControls, 0);
  assert.equal(AUDIT_EVIDENCE.a11y.dataHelpIdIsNotAnAriaRelationship, true);
  assert.equal(AUDIT_EVIDENCE.a11y.contextualTriggerInjectedForNewControls, false);
  // The audit records it as an open Low help/a11y finding, not as a pass.
  const f2 = AUDIT_EVIDENCE.findings.find((f) => f.id === 'SW-487-F2');
  assert.ok(f2 && f2.status === 'OPEN' && /data-help-id-only/i.test(f2.title));
  // Inherited w469 observations stay visible (not fixed silently by this audit).
  const inherited = AUDIT_EVIDENCE.a11y.inheritedOpenObservations.map((obs) => obs.id).sort();
  assert.deepEqual(inherited, ['W469-O1', 'W469-O2']);
});
