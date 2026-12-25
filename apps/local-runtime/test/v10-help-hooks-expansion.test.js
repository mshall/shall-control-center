// V10 H04/H08 — expanded contextual / data-help-id instrumentation (SW-338).
//
// Two layers:
//   1. Always-on static + VM tests (no browser): every expanded helpId resolves
//      through a real contextual entry and a real docs/help article anchor; the
//      source-action extras really exist in the source; the original 18-spec
//      map is unchanged; expanded hook application is per-control, inserts a
//      sibling `?` only where requested, is idempotent and never overwrites an
//      existing data-help-id; the re-run inventory evidence shows the delta;
//      the w326 H05 >=24px touch-target CSS contract holds.
//   2. OPT-IN live Chromium (SHALL_V10_HELP_HOOKS_LIVE=1): real temp runtime,
//      loopback-IdP owner sign-in and synthetic goal + queued prompt. Asserts
//      expanded hooks are rendered per control, contextual `?` never fires the
//      control's action, retry/503 and re-render keep help read-only, mobile
//      390 stays within the viewport, and the w326 medium targets measure >=24px.
//
//   SHALL_V10_HELP_HOOKS_LIVE=1 \
//   SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
//   SHALL_V10_HELP_HOOKS_EVIDENCE=reports/evidence/v10-help-hooks-expansion-2026-12-23.json \
//   SHALL_V10_HELP_HOOKS_SCREENSHOT_DIR=reports/screenshots \
//   node --test --test-reporter=spec apps/local-runtime/test/v10-help-hooks-expansion.test.js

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
const CLIENT = readFileSync(CLIENT_PATH, 'utf8');
const STYLE = readFileSync(STYLE_PATH, 'utf8');
const HELP_SOURCE = JSON.parse(readFileSync(HELP_SOURCE_PATH, 'utf8'));
const HELP_INDEX = buildHelpIndex(HELP_SOURCE);

// ---------------------------------------------------------------------------
// Source parsing helpers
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
const ORIGINAL_HELP_IDS = Object.freeze([
  'approvals.action-required', 'backup.restore', 'chat.emergency-stop', 'chat.model',
  'queue.delete', 'queue.edit', 'queue.send-now', 'remote.revoke-device', 'schedules.executor',
  'settings.permissions.full-admin', 'settings.permissions.mode', 'settings.plugins.grant',
  'settings.plugins.revoke', 'workspace.delete', 'workspace.isolation',
]);

function assertAnchorExists(slug, anchor, label) {
  const article = getHelpArticle(HELP_INDEX, slug, 'en');
  assert.ok(article, `${label}: article ${slug} exists in docs/help/shall-help.v1.json`);
  const sections = (article.body || []).map((b) => b && b.id);
  const anchors = article.anchors || [];
  assert.ok(sections.includes(anchor) || anchors.includes(anchor), `${label}: anchor ${slug}#${anchor} is a real source section`);
  return article;
}
function entriesOfSpecs(specs) {
  return specs.flatMap((spec) => spec.helpIds || (spec.helpId ? [spec.helpId] : []));
}

// ---------------------------------------------------------------------------
// Pure tests (always run)
// ---------------------------------------------------------------------------

test('V10 H04/H08 expansion — every expanded helpId resolves to a real contextual entry + docs/help source anchor', () => {
  assert.ok(HOOK_SPECS_EXPANDED.length >= 100, `expanded hook spec count: ${HOOK_SPECS_EXPANDED.length}`);
  const ids = [...new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.helpId))];
  assert.ok(ids.length >= 60, `distinct expanded helpIds: ${ids.length}`);
  for (const spec of HOOK_SPECS_EXPANDED) {
    assert.ok(spec.selector && typeof spec.selector === 'string', `spec has a selector: ${JSON.stringify(spec)}`);
    assert.ok(spec.helpId && typeof spec.helpId === 'string', `spec has a helpId: ${JSON.stringify(spec)}`);
  }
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
  // Source-action-named extras must really be in the article that owns them;
  // client-only ui.* ids must be new and anchored to a real source section.
  const sourceActionsByArticle = new Map(HELP_SOURCE.articles.map((a) => [a.slug, new Set(a.actions || [])]));
  const pureContextualIds = new Set(listContextualHelpEntries().map((e) => e.helpId));
  for (const [id, entry] of Object.entries(HELP_EXTRA_ENTRIES)) {
    if (id === 'approvals.action-required' || id === 'schedules.executor') continue;
    if (id.startsWith('ui.')) {
      assert.equal(pureContextualIds.has(id), false, `client-only id ${id} does not shadow a pure contextual id`);
      assert.equal([...sourceActionsByArticle.values()].some((set) => set.has(id)), false, `client-only id ${id} does not pretend to be a source action`);
    } else {
      assert.ok(pureContextualIds.has(id) || sourceActionsByArticle.get(entry.slug)?.has(id), `${id} is a real source action of ${entry.slug}`);
      assertAnchorExists(entry.slug, entry.anchor, id);
    }
  }
  // All 62 embedded contextual entries mirror the pure v1.4.3 runtime registry.
  for (const e of listContextualHelpEntries()) {
    const local = HELP_CONTEXTUAL[e.helpId];
    if (!local) continue;
    const pureRef = e.articleRef || {};
    assert.equal(local.slug, pureRef.slug, `${e.helpId} slug matches the pure registry`);
    assert.equal(local.anchor, pureRef.anchor, `${e.helpId} anchor matches the pure registry`);
    assertAnchorExists(local.slug, local.anchor, e.helpId);
  }
  // All 154-ish expanded selectors are unique strings (no accidental duplicate).
  assert.equal(new Set(HOOK_SPECS_EXPANDED.map((s) => s.selector)).size, HOOK_SPECS_EXPANDED.length, 'expanded selectors are unique');
});

test('V10 H04/H08 expansion — original 18-spec map is intact; expanded map covers the prioritized high-impact controls', () => {
  assert.equal(HOOK_SPECS.length, 18, 'original HELP_HOOK_SPECS count unchanged');
  const originalIds = [...new Set(entriesOfSpecs(HOOK_SPECS))].sort();
  assert.deepEqual(originalIds, [...ORIGINAL_HELP_IDS].sort(), 'original HELP_HOOK_SPECS helpIds unchanged (27 hooks stay intact)');
  const expandedIds = new Set(HOOK_SPECS_EXPANDED.map((s) => s.helpId));
  // Every id previously hooked stays present via HELP_HOOK_SPECS.
  for (const id of ORIGINAL_HELP_IDS) assert.ok(entriesOfSpecs(HOOK_SPECS).includes(id), `original hook retained: ${id}`);
  // Trigger specs are the only ones that add a DOM control; there must be a
  // meaningful set (not just the original 17).
  const triggers = HOOK_SPECS_EXPANDED.filter((s) => s.trigger);
  assert.ok(triggers.length >= 25, `contextual ? trigger specs: ${triggers.length}`);
  // Every trigger spec targets a helpId that has an anchor backing (so it can
  // never open a blank card). Contextual safety copy is already tested above.

  // Required high-impact helpIds from the task.
  for (const required of [
    'chat.send', 'chat.attach', 'chat.cancel', 'queue.retry', 'queue.undo-delete',
    'goals.pause', 'goals.resume', 'goals.delete', 'goal.create', 'goal.verify',
    'permission.grant-full-admin', 'permission.revoke-full-admin',
    'permission.manual-approve', 'permission.manual-reject',
    'model.discover', 'egress.view', 'budget.view', 'plugin.enable', 'plugin.oauth.connect',
    'plugin.disconnect', 'workspace.switch', 'remote.scopes', 'remote.pair',
    'backup.create', 'backup.verify', 'diagnostics.check', 'ui.diagnostics.repairs',
    'schedules.create', 'ui.mission.overview', 'mission.authorize', 'ui.model.install',
    'artifact.share', 'ui.surface.backlog', 'ui.surface.progress',
  ]) assert.ok(expandedIds.has(required), `expanded map covers ${required}`);

  // Required selector coverage (substring checks against the selector text).
  const selectors = HOOK_SPECS_EXPANDED.map((s) => s.selector).join(' || ');
  for (const needle of [
    'data-sidebar-id="mode:chat"', 'data-sidebar-id="quick:new"', '#v3-send',
    'label.tool-btn', '[data-cancel-prompt]', '[data-goal-new]', '[data-goal-pause]',
    '[data-goal-resume]', '[data-goal-delete]', '[data-goal-progress]',
    '[data-resolve-action][data-status="resolved"]', '[data-resolve-action][data-status="rejected"]',
    '[data-pd-action="open"]', '[data-pd-action="primary"][data-pd-intent="setup"]',
    '[data-plugin-health-action="recheck"]', '[data-plugin-health-action="primary"]',
    '[data-plugin-connection-action="connect"]', '[data-plugin-connection-action="disconnect"]',
    '[data-model-toggle]', '[data-model-install]', '[data-system-permission-toggle]',
    '[data-remote-pairing-scope]', '[data-remote-pairing-create]', '[data-remote-claim]',
    '#v3-revoke-all-sessions', '[data-share-action-choice]', '[data-share-action="create"]',
    '[data-schedules-create]', '[data-schedules-pause]', '[data-schedules-day]',
    '[data-v7data-field^="backup."]', '[data-v7data-field^="entry."]', '[data-v7data-source]',
    '[data-v7rt-field]', '[data-v7rt-action]', '[data-v7m-field]', '[data-v7m-night-preview]',
    '[data-v7-field]', '#v3-diagnose', '#v3-runtime-diagnostics', '#v3-runtime-repairs',
    '#v3-runtime-repairs', '#v6-perm-grant', '#emergency-review',
  ]) assert.ok(selectors.includes(needle), `expanded selectors cover ${needle}`);
  // Existing original selectors still in place for queue edit/delete/send-now,
  // remote per-device revoke, plugin toggles etc.
  const originalSelectors = HOOK_SPECS.map((s) => s.control || s.section || s.row || '').join(' || ');
  for (const needle of [
    '[data-queue-send-now]', '[data-queue-edit]', '[data-queue-delete]',
    '[data-remote-device-revoke]', '[data-settings-plugin-toggle]', '#v3-permission', '#v3-model',
  ]) assert.ok(originalSelectors.includes(needle) || selectors.includes(needle), `high-risk selector retained: ${needle}`);
});

test('V10 H04/H08 expansion — VM: every new id returns a localized contextual card; unknown / prototype ids stay unmapped', () => {
  const context = createClientVm();
  for (const id of new Set(HOOK_SPECS_EXPANDED.map((s) => s.helpId))) {
    const entry = context.helpContextualEntry(id);
    assert.ok(entry, `VM helpContextualEntry resolves ${id}`);
    assert.ok(entry.slug && entry.anchor && entry.en && entry.en.title && entry.ar && entry.ar.title, `${id} has title/slug/anchor`);
    const label = context.helpTriggerLabel(id);
    assert.ok(label.includes(entry.en.title) || label.includes(id), `trigger label uses the real title for ${id}`);
  }
  assert.equal(context.helpContextualEntry('no.such.helpId'), null);
  assert.equal(context.helpContextualEntry('__proto__'), null);
  assert.equal(context.helpContextualEntry('constructor'), null);
  // Every ui.* extra is unique and has both locales.
  for (const [id, entry] of Object.entries(HELP_EXTRA_ENTRIES)) {
    if (!id.startsWith('ui.')) continue;
    assert.ok(entry.en.answer.length > 20 && entry.ar.answer.length > 10, `${id} has non-trivial bilingual answers`);
    assert.notEqual(entry.en.title, entry.ar.title, `${id} is localized`);
  }
});

function makeFakeElement(tagName) {
  const attrs = new Map();
  const el = {
    tagName: String(tagName || 'button').toUpperCase(),
    parentNode: null,
    _nextSibling: null,
    children: [],
    get nextSibling() { return this._nextSibling; },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    removeAttribute(k) { attrs.delete(k); },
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

test('V10 H04/H08 expansion — VM: expanded hooks land on the control itself, add sibling-only ? triggers, are idempotent and never overwrite an existing helpId', () => {
  const context = createClientVm();
  context.document.createElement = (tag) => makeFakeElement(tag);
  const sendEl = makeFakeElement('button');
  const sendParent = attachChildren(makeFakeElement('div'), [sendEl]);
  const newChatEl = makeFakeElement('button');
  const newChatParent = attachChildren(makeFakeElement('div'), [newChatEl]);
  const sendSpec = HOOK_SPECS_EXPANDED.find((s) => s.selector === '#v3-send');
  const newSpec = HOOK_SPECS_EXPANDED.find((s) => s.selector.includes('quick:new'));
  assert.ok(sendSpec && sendSpec.trigger === true, '#v3-send is a trigger spec');
  assert.ok(newSpec && !newSpec.trigger, 'New chat spec is data-only');
  const bySelector = new Map([[sendSpec.selector, [sendEl]], [newSpec.selector, [newChatEl]]]);
  context.document.querySelectorAll = (sel) => bySelector.get(sel) || [];
  context.helpApplyExpandedHooks();

  assert.equal(sendEl.getAttribute('data-help-id'), 'chat.send', 'data-help-id lands directly on the Send control');
  assert.equal(sendEl.getAttribute('data-help-hooked'), 'x:chat.send');
  assert.equal(sendParent.children.length, 2, 'exactly one sibling trigger is inserted');
  const trigger = sendParent.children[1];
  assert.equal(trigger.getAttribute('data-help-trigger'), 'chat.send');
  assert.equal(trigger.getAttribute('data-help-id'), 'chat.send');
  assert.equal(trigger.textContent, '?');
  assert.equal(trigger.type, 'button');
  assert.equal(trigger.parentNode, sendParent, 'trigger is a sibling, not a child of the control');
  assert.equal(sendEl.children.length, 0);
  assert.equal(sendParent.getAttribute('data-help-id'), null, 'the container itself is never hooked');
  // Idempotent: a second sweep does not duplicate the trigger.
  context.helpApplyExpandedHooks();
  assert.equal(sendParent.children.length, 2, 'second sweep is idempotent');
  // Data-only: attribute on the exact control, no added DOM control.
  assert.equal(newChatEl.getAttribute('data-help-id'), 'chat.send');
  assert.equal(newChatEl.getAttribute('data-help-trigger'), null);
  assert.equal(newChatParent.children.length, 1, 'data-only spec does not add a trigger');
  // Never overwrite an existing helpId (existing 27 stay intact).
  const keptEl = makeFakeElement('button');
  keptEl.setAttribute('data-help-id', 'settings.permissions.mode');
  const keptParent = attachChildren(makeFakeElement('div'), [keptEl]);
  context.document.querySelectorAll = (sel) => (sel === sendSpec.selector ? [keptEl] : []);
  context.helpApplyExpandedHooks();
  assert.equal(keptEl.getAttribute('data-help-id'), 'settings.permissions.mode');
  assert.equal(keptParent.children.length, 1, 'no trigger is added for an already-hooked control with another helpId');
  // Hidden/help-center nodes are ignored.
  const inHelp = makeFakeElement('button');
  inHelp.closest = () => ({ id: 'v3-help-center' });
  context.document.querySelectorAll = (sel) => (sel === sendSpec.selector ? [inHelp] : []);
  context.helpApplyExpandedHooks();
  assert.equal(inHelp.getAttribute('data-help-id'), null, 'help center internals are not hooked');
});

test('V10 H04/H08 expansion — re-run inventory evidence records the honest before/after delta and stays RED; all rendered helpIds are known', () => {
  assert.ok(existsSync(INVENTORY_EVIDENCE_PATH), 're-run inventory evidence exists');
  const after = JSON.parse(readFileSync(INVENTORY_EVIDENCE_PATH, 'utf8'));
  // Recorded baseline: w330 handoff + committed evidence at 7a4a719.
  const baseline = { totalControls: 844, withHelpHook: 27, missingHelpHooks: 817, helpHookCoveragePercent: 3.2, surfacesWithAnyHelpHook: 11, questionMarkHelpTriggers: 17 };
  assert.equal(baseline.withHelpHook, 27);
  assert.ok(after.counts.withHelpHook > baseline.withHelpHook * 5, `SW-338: hooked count grew from 27 to ${after.counts.withHelpHook}`);
  assert.ok(after.counts.withHelpHook >= 250, `SW-338: hooked count ${after.counts.withHelpHook} >= 250`);
  assert.ok(after.counts.helpHookCoveragePercent >= 50, `SW-338: coverage ${after.counts.helpHookCoveragePercent}% >= 50%`);
  assert.ok(after.counts.surfacesWithAnyHelpHook >= 30, `SW-338: ${after.counts.surfacesWithAnyHelpHook} surfaces have hooks`);
  assert.ok(after.counts.missingHelpHooks > 0, 'routine/low-risk controls remain unhooked — still not full coverage');
  assert.equal(after.counts.status, 'RED', 'overall gate remains RED (honest partial)');
  assert.equal(after.counts.ok, false);
  assert.ok(after.counts.totalControls > baseline.totalControls, 'new contextual ? triggers add rendered controls (total grows)');
  assert.ok(after.helpUi.questionMarkTriggerCount > baseline.questionMarkHelpTriggers, `contextual triggers grew from ${baseline.questionMarkHelpTriggers} to ${after.helpUi.questionMarkTriggerCount}`);
  assert.equal(after.worker, 'w627-pwr-live-help-pins');
  assert.equal(after.task, 'SW-627 / PWR-10 / H08 / H04 / current-validation');
  assert.equal(after.timeline.treeId, 'tree-5b69afa374319480');
  // No false/unknown helpId in the rendered inventory (including help.center openers).
  const items = after.inventory.items;
  const unknown = [...new Set(items.map((i) => i.helpId).filter(Boolean))].filter((id) => !KNOWN_HELP_IDS.has(id));
  assert.deepEqual(unknown, [], 'every rendered data-help-id is a known contextual entry / help.center');
  const hooked = items.filter((i) => i.helpHookKind);
  assert.equal(hooked.length, after.counts.withHelpHook);
  assert.ok(hooked.every((i) => i.helpHookKind === 'data-help-id'), 'rendered hooks are data-help-id hooks');
  // Helper-coded one-off inline help hints must not be counted as article hooks.
  assert.equal(after.helpUi.ariaDescribedByHelpControls, 0);
  // Per-action hooks in the large generated plugin surfaces.
  const health = items.filter((i) => i.surfaceId === 'view:plugins:health' && i.dataAttributes['data-plugin-health-action'] && i.dataAttributes['data-plugin-health-action'] !== 'set-state');
  assert.ok(health.length >= 100 && health.every((i) => i.helpId && i.helpHookVia === 'self'), 'every per-row Plugin Health action carries its own helpId');
  const discover = items.filter((i) => i.surfaceId === 'view:plugins:discover' && ['open', 'primary'].includes(i.dataAttributes['data-pd-action']));
  assert.ok(discover.length >= 70 && discover.every((i) => i.helpId && i.helpHookVia === 'self'), 'every per-card discover open/primary action carries its own helpId');
  // Negative control in the inventory evidence stays intact.
  const nc = after.negativeControl;
  assert.ok(nc && nc.baseline.status === 'RED' && nc.oneSyntheticHook.withHelpHook === after.counts.withHelpHook + 1 && nc.allSyntheticHooks.status === 'GREEN', 'inventory classifier negative control intact');
});

function cssRule(selector) {
  const idx = STYLE.indexOf(selector + ' {');
  assert.ok(idx >= 0, `CSS rule exists: ${selector}`);
  const open = STYLE.indexOf('{', idx);
  const close = STYLE.indexOf('}', open);
  assert.ok(open > idx && close > open, `CSS rule closes: ${selector}`);
  return STYLE.slice(open + 1, close);
}

test('V10 H05 touch targets — w326 medium findings have >=24px CSS targets (queue row, drawer More, range, share/system labels, weekday/scope/soft-deleted labels, summaries)', () => {
  const q = cssRule('.queue-row-toggle');
  assert.match(q, /min-height:\s*24px/);
  const more = cssRule('.conv-more');
  assert.match(more, /min-width:\s*24px/);
  assert.match(more, /min-height:\s*24px/);
  assert.match(cssRule('.sidebar-conversation-more'), /padding:\s*4px\s+6px/);
  const range = cssRule('.font-scale-input');
  assert.match(range, /min-height:\s*24px/);
  assert.match(range, /padding-block:\s*3px/);
  const share = cssRule('.share-action-option');
  assert.match(share, /min-height:\s*24px/);
  assert.match(share, /padding-block:\s*3px/);
  const checks = cssRule('.v7s-check');
  assert.match(checks, /min-height:\s*24px/);
  assert.match(checks, /padding-block:\s*3px/);
  for (const sel of ['.permission-helper > summary', '.v7-details > summary']) {
    const s = cssRule(sel);
    assert.match(s, /min-height:\s*24px/, `${sel} min-height`);
    assert.match(s, /padding-block:\s*3px/, `${sel} padding-block`);
  }
  // Visual design kept: these are additive sizing/padding rules, not colour or
  // layout rewrites. The help-q / mobile dialog rules from SW-330 still exist.
  assert.ok(STYLE.includes('.help-q'), 'help ? trigger styling retained');
  assert.ok(STYLE.includes('@media (max-width: 780px)'), 'mobile help dialog media query retained');
  assert.ok(STYLE.includes('@media (prefers-reduced-motion: reduce)'), 'reduced motion retained');
});

// ---------------------------------------------------------------------------
// VM client harness (same pattern as the SW-330 help UI VM tests)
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

// ---------------------------------------------------------------------------
// Opt-in live Chromium test
// ---------------------------------------------------------------------------
const RUN_LIVE = process.env.SHALL_V10_HELP_HOOKS_LIVE === '1';
const ENV_PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const ENV_EVIDENCE_PATH = process.env.SHALL_V10_HELP_HOOKS_EVIDENCE || '';
const ENV_SCREENSHOT_DIR = process.env.SHALL_V10_HELP_HOOKS_SCREENSHOT_DIR || '';
const DEFAULT_EVIDENCE_PATH = join(REPO_ROOT, 'reports/evidence/v10-help-hooks-expansion-2026-12-23.json');
const EVIDENCE_PATH = ENV_EVIDENCE_PATH ? resolve(process.cwd(), ENV_EVIDENCE_PATH) : DEFAULT_EVIDENCE_PATH;
const SCREENSHOT_DIR = ENV_SCREENSHOT_DIR ? resolve(process.cwd(), ENV_SCREENSHOT_DIR) : '';
const SCREENSHOT_PREFIX = 'v10-help-hooks-';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [ENV_PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* next candidate */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP_LIVE = !RUN_LIVE
  ? 'opt-in V10 H04/H08 hooks live: set SHALL_V10_HELP_HOOKS_LIVE=1 (and SHALL_PLAYWRIGHT_CORE_PATH if needed)'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

const OWNER = Object.freeze({ sub: 'google-sub-w338-help-hooks-owner', email: 'w338-help-hooks-owner@example.invalid', email_verified: true, name: 'W338 Hooks Owner' });
const CLIENT_ID = '1234567890-w338hooks.apps.googleusercontent.com';
const CLIENT_SECRET = 'w338-help-hooks-test-only-client-secret';
const ISSUER = 'https://accounts.google.com';
const PROJECT_ID = 'prj_w338_synthetic_help_hooks';
const PROJECT_NAME = 'W338 Synthetic Hooks Project';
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

test('V10 H04/H08 hooks live — real Chromium: per-control hooks, contextual ? no-action, retry/re-render, mobile 390 and w326 touch targets', { skip: SKIP_LIVE }, async (t) => {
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
    id: 'v10-help-hooks-expansion-2026-12-23',
    kind: 'v10-help-hooks-expansion',
    workstream: 'V10 H04/H08 expanded contextual/data-help-id instrumentation + w326 H05 medium touch-target fixes',
    task: 'SW-338 / H04 / H08',
    worker: 'w338-help-hooks',
    branch: 'swarm/v10-h08-help-hooks-expansion',
    baseCommit: 'fe27ed5',
    worktree: '.worktrees/worker-338-help-hooks',
    timeline: { treeId: 'tree-5b69afa374319480', tasks: ['SW-338', 'H04', 'H08'] },
    startedAt, finishedAt: null, ok: false,
    optInEnv: 'SHALL_V10_HELP_HOOKS_LIVE=1',
    command: 'SHALL_V10_HELP_HOOKS_LIVE=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core SHALL_V10_HELP_HOOKS_EVIDENCE=reports/evidence/v10-help-hooks-expansion-2026-12-23.json SHALL_V10_HELP_HOOKS_SCREENSHOT_DIR=reports/screenshots node --test --test-reporter=spec apps/local-runtime/test/v10-help-hooks-expansion.test.js',
    browser: { engine: 'chromium', headless: true, version: null },
    runtime: { port: null, db: 'temp SQLite file (real migrations)', dataDirIsTemp: true, schedulerStarted: false, auth: 'gated loopback test IdP only; real Google never contacted' },
    fixture: { syntheticOnly: true, projectId: PROJECT_ID, projectName: PROJECT_NAME, goalId: null, queuedPromptId: null },
    before: { source: 'w330 handoff + committed evidence at 7a4a719 (SW-330 post-wiring)', totalControls: 844, withHelpHook: 27, missingHelpHooks: 817, helpHookCoveragePercent: 3.2, surfacesWithAnyHelpHook: 11, questionMarkHelpTriggers: 17 },
    after: null,
    rendered: null,
    checks,
    diagnostics,
    screenshots,
    touchTargets: null,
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
    // At desktop the sidebar entry is directly visible; at 390 the drawer must
    // be opened first.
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
    // At 390 the account gear lives in the sidebar drawer which is inert until
    // #v3-menu opens it; at desktop it is directly visible.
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
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w338-help-hooks-'));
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

    runtime = createApp({ dbPath: join(tempBase, 'help-hooks.sqlite'), dataDir, autoStartScheduler: false, authTestIdp: idp, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0 });
    const migration = new AccountMigrationService(runtime.db, {
      verifyIdentity: async () => ({ verified: true, issuer: ISSUER, subject: OWNER.sub, verifiedAt: new Date().toISOString(), method: 'w338-help-hooks-fixture' }),
    });
    const ownerProof = migration.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
    const linkClaim = migration.prepareLink({ ownerUserId: runtime.bootstrap.owner.id, issuer: ISSUER, subject: OWNER.sub, idempotencyKey: 'w338-help-hooks-owner' });
    await migration.completeLink({ claimId: linkClaim.id, proofToken: ownerProof.token, confirmation: { type: 'w338-help-hooks-fixture' } });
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

    // --- Sign in through the real landing → loopback IdP → callback.
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-view [data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('#v3-view [data-auth-action="signin"]').first().click();
    await waitUntil(async () => (await page.locator('#v3-account-button').innerText().catch(() => '')).includes(OWNER.name), { timeout: 30000, label: 'owner signed in' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    ownerSessionCookie = (await context.cookies()).find((cookie) => cookie.name === 'shall_web_session')?.value || '';
    assert.ok(ownerSessionCookie, 'callback issued the owner web session cookie');

    // --- Seed one synthetic goal (active) and one queued prompt (scheduler off).
    const seeded = await page.evaluate(async ({ projectId }) => {
      const post = async (path, body) => {
        const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        let parsed = null; try { parsed = await res.json(); } catch { /* non-JSON */ }
        return { status: res.status, body: parsed };
      };
      const goal = await post('/api/v1/goals', { projectId, title: 'W338 synthetic hooks goal', objective: 'Synthetic fixture only', acceptanceCriteria: [{ text: 'Synthetic criterion (hooks fixture)' }], priority: 'normal' });
      const goalId = goal.body?.goal?.id || null;
      const activate = goalId ? await post(`/api/v1/goals/${encodeURIComponent(goalId)}/activate`, {}) : null;
      const prompt = await post('/api/v1/prompts', { projectId, promptText: 'Synthetic queued prompt for W338 hooks', title: 'W338 synthetic queued prompt', mode: 'ask', priority: 'medium', permissionMode: 'auto' });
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
    // From here on every non-GET request is a real action: help interactions
    // must not cause any.
    page.on('request', (req) => {
      if (req.method() !== 'GET' && req.method() !== 'HEAD' && req.method() !== 'OPTIONS') mutatingRequests.push(`${req.method()} ${new URL(req.url()).pathname}`);
    });

    // --- 1. Per-control hooks rendered after boot.
    const rendered = await page.evaluate(() => {
      const qsa = (sel) => [...document.querySelectorAll(sel)];
      return {
        dataHelpId: qsa('[data-help-id]').length,
        triggers: qsa('[data-help-trigger]').length,
        triggerIds: [...new Set(qsa('[data-help-trigger]').map((e) => e.getAttribute('data-help-trigger')))].sort(),
        hookIds: [...new Set(qsa('[data-help-id]').map((e) => e.getAttribute('data-help-id')))].sort(),
        sendHook: document.querySelector('#v3-send')?.getAttribute('data-help-id') || null,
        sendTrigger: Boolean(document.querySelector('[data-help-trigger="chat.send"]')),
        inputHook: document.querySelector('#v3-input')?.getAttribute('data-help-id') || null,
        attachHook: document.querySelector('.composer-left label.tool-btn')?.getAttribute('data-help-id') || null,
        sidebarChatHook: document.querySelector('#v3-sidebar [data-sidebar-id="mode:chat"]')?.getAttribute('data-help-id') || null,
        sidebarGoalsHook: document.querySelector('#v3-sidebar [data-sidebar-id="work:goals"]')?.getAttribute('data-help-id') || null,
        sidebarPluginsHook: document.querySelector('#v3-sidebar [data-sidebar-id="tool:plugins"]')?.getAttribute('data-help-id') || null,
        workspaceSelectHook: document.querySelector('#v3-sidebar-workspace')?.getAttribute('data-help-id') || null,
        queueEditHook: document.querySelector('[data-queue-edit]')?.getAttribute('data-help-id') || null,
        queueDeleteHook: document.querySelector('[data-queue-delete]')?.getAttribute('data-help-id') || null,
        queueSendNowHook: document.querySelector('[data-queue-send-now]')?.getAttribute('data-help-id') || null,
        duplicateSiblingTriggers: (() => {
          // W761-F6: group a `.help-q` by the control it was inserted after
          // (its anchor), not by parent+helpId. The unified workspace tree has
          // 8 sibling smart-view buttons and several other sibling controls
          // that legitimately share one helpId; parent+helpId flagged them as
          // duplicates. Two triggers after the SAME control still fail.
          const anchorIds = new Map();
          const groups = new Map();
          for (const el of qsa('.help-q')) {
            let anchor = el.previousElementSibling;
            while (anchor && anchor.classList && anchor.classList.contains('help-q')) anchor = anchor.previousElementSibling;
            if (anchor && !anchorIds.has(anchor)) anchorIds.set(anchor, anchorIds.size);
            const anchorKey = anchor ? `anchor#${anchorIds.get(anchor)}:${anchor.tagName}#${anchor.id || ''}` : 'no-anchor';
            const key = `${anchorKey}|${el.getAttribute('data-help-trigger')}`;
            groups.set(key, (groups.get(key) || 0) + 1);
          }
          return [...groups.entries()].filter(([, n]) => n > 1).slice(0, 10);
        })(),
      };
    });
    evidence.rendered = rendered;
    check('expandedHooksRenderedOnLoad', rendered.dataHelpId >= 15 && rendered.triggers >= 5, JSON.stringify({ dataHelpId: rendered.dataHelpId, triggers: rendered.triggers }));
    check('chatComposerPerControlHooks', rendered.sendHook === 'chat.send' && rendered.inputHook === 'chat.send' && rendered.attachHook === 'chat.attach' && rendered.sendTrigger, JSON.stringify({ send: rendered.sendHook, input: rendered.inputHook, attach: rendered.attachHook }));
    check('sidebarPrimaryNavHooks', rendered.sidebarChatHook === 'chat.send' && rendered.sidebarGoalsHook === 'ui.surface.goals' && rendered.sidebarPluginsHook === 'surface.settings.plugins' && rendered.workspaceSelectHook === 'workspace.switch', JSON.stringify({ chat: rendered.sidebarChatHook, goals: rendered.sidebarGoalsHook, plugins: rendered.sidebarPluginsHook }));
    check('queueRowPerActionHooksRemain', rendered.queueEditHook === 'queue.edit' && rendered.queueDeleteHook === 'queue.delete' && rendered.queueSendNowHook === 'queue.send-now', JSON.stringify({ edit: rendered.queueEditHook, del: rendered.queueDeleteHook, send: rendered.queueSendNowHook }));
    check('noDuplicateTriggerSiblings', rendered.duplicateSiblingTriggers.length === 0, JSON.stringify(rendered.duplicateSiblingTriggers));
    await shot('01-chat-hooks');

    // --- 2. Contextual ? must never trigger the control's action.
    const promptsBefore = runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs').get().n;
    await page.locator('#v3-input').fill('W338 synthetic draft kept by help');
    // Expand the queue tray so its row actions are visible.
    if ((await page.locator('#v3-queue-ui [data-queue-toggle]').first().getAttribute('aria-expanded')) !== 'true') {
      await page.locator('#v3-queue-ui [data-queue-toggle]').first().click();
      await sleep(300);
    }
    await page.waitForSelector('#v3-queue-ui [data-queue-delete]', { state: 'visible', timeout: 15000 });
    // 2a. The new Send `?` opens help but does not send the draft.
    await page.locator('[data-help-trigger="chat.send"]').first().click();
    await page.waitForSelector('#help-context-title', { state: 'visible', timeout: 10000 });
    await sleep(200);
    const sendContext = await page.evaluate(() => ({
      title: document.getElementById('help-context-title')?.textContent || '',
      ref: document.querySelector('[data-help-context-article]')?.getAttribute('data-help-context-article') || null,
      modalOpen: Boolean(document.querySelector('#v3-modal:not([hidden])')),
      helpOpen: Boolean(document.querySelector('#v3-help-center:not([hidden])')),
    }));
    await shot('04-contextual-send-help');
    check('sendHelpOpensContextualCard', sendContext.helpOpen && /Send a prompt/i.test(sendContext.title) && sendContext.ref === 'home-and-chat#send', JSON.stringify(sendContext));
    await closeHelp();
    const afterSendHelp = await page.evaluate(() => ({ draft: document.getElementById('v3-input').value, modalOpen: Boolean(document.querySelector('#v3-modal:not([hidden])')) }));
    const promptsAfterSendHelp = runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs').get().n;
    check('sendQuestionMarkDidNotSendTheDraft', afterSendHelp.draft === 'W338 synthetic draft kept by help' && !afterSendHelp.modalOpen && promptsAfterSendHelp === promptsBefore, JSON.stringify({ ...afterSendHelp, before: promptsBefore, after: promptsAfterSendHelp }));

    // 2b. The existing queue Delete `?` opens help but never opens the delete confirm or mutates the queued prompt.
    await page.locator('[data-help-trigger="queue.delete"]').first().click();
    await page.waitForSelector('#help-context-title', { state: 'visible', timeout: 10000 });
    await sleep(200);
    const deleteContext = await page.evaluate(() => ({
      title: document.getElementById('help-context-title')?.textContent || '',
      ref: document.querySelector('[data-help-context-article]')?.getAttribute('data-help-context-article') || null,
      modalOpen: Boolean(document.querySelector('#v3-modal:not([hidden])')),
    }));
    check('queueDeleteHelpOpensCardWithoutModal', /Delete/i.test(deleteContext.title) && deleteContext.ref === 'queue-actions#delete' && !deleteContext.modalOpen, JSON.stringify(deleteContext));
    await closeHelp();
    const queuedAfter = runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(seeded.promptId)?.status;
    check('queuedPromptStillQueuedAfterHelp', queuedAfter === 'queued', String(queuedAfter));

    // --- 3. Goals: new / pause / verify hooks + pause `?` no-action.
    await openNav('work:goals');
    await page.waitForSelector('#v3-view [data-goal-new]', { state: 'visible', timeout: 15000 });
    await sleep(300);
    const goalsHooks = await page.evaluate(() => ({
      newGoal: document.querySelector('[data-goal-new]')?.getAttribute('data-help-id') || null,
      openGoal: document.querySelector('[data-goal-open]')?.getAttribute('data-help-id') || null,
      progress: document.querySelector('[data-goal-progress]')?.getAttribute('data-help-id') || null,
      archive: document.querySelector('[data-goal-archive]')?.getAttribute('data-help-id') || null,
      archiveHasTrigger: Boolean(document.querySelector('[data-goal-archive] + .help-q[data-help-trigger="ui.goals.archive"]')),
    }));
    check('goalsPerActionHooks', goalsHooks.newGoal === 'goal.create' && goalsHooks.openGoal === 'ui.goal.overview' && goalsHooks.progress === 'goal.verify' && goalsHooks.archive === 'ui.goals.archive' && goalsHooks.archiveHasTrigger, JSON.stringify(goalsHooks));
    await shot('02-goals-hooks');
    // Open goal detail → pause has its own data-help-id and a sibling ?.
    await page.locator('#v3-view [data-goal-open]').first().click();
    await page.waitForSelector('#v3-modal-box [data-goal-pause]', { state: 'visible', timeout: 10000 });
    await sleep(250);
    const goalDetailHooks = await page.evaluate(() => {
      const pause = document.querySelector('#v3-modal-box [data-goal-pause]');
      const del = document.querySelector('#v3-modal-box [data-goal-delete]');
      return {
        pauseHelp: pause?.getAttribute('data-help-id') || null,
        pauseTrigger: Boolean(pause?.nextElementSibling?.classList.contains('help-q') && pause.nextElementSibling.getAttribute('data-help-trigger') === 'goals.pause'),
        deleteHelp: del?.getAttribute('data-help-id') || null,
        deleteTrigger: Boolean(document.querySelector('[data-help-trigger="goals.delete"]')),
        progressHelp: document.querySelector('#v3-modal-box [data-goal-progress]')?.getAttribute('data-help-id') || null,
        workflowHelp: document.querySelector('#v3-modal-box [data-goal-workflow]')?.getAttribute('data-help-id') || null,
      };
    });
    check('goalDetailHooksPerAction', goalDetailHooks.pauseHelp === 'goals.pause' && goalDetailHooks.pauseTrigger && goalDetailHooks.deleteHelp === 'goals.delete' && goalDetailHooks.deleteTrigger && goalDetailHooks.progressHelp === 'goal.verify' && Boolean(goalDetailHooks.workflowHelp), JSON.stringify(goalDetailHooks));
    await page.locator('#v3-modal-box [data-goal-pause] + .help-q').first().click();
    await page.waitForSelector('#help-context-title', { state: 'visible', timeout: 10000 });
    await sleep(200);
    const pauseCtx = await page.evaluate(() => ({ title: document.getElementById('help-context-title')?.textContent || '', ref: document.querySelector('[data-help-context-article]')?.getAttribute('data-help-context-article') || null }));
    const goalStillActive = runtime.db.prepare('SELECT state FROM goals WHERE id = ?').get(seeded.goalId)?.state;
    check('goalPauseHelpPausedNothing', /Pause a Goal/i.test(pauseCtx.title) && pauseCtx.ref === 'goals-pause-resume-delete#pause' && goalStillActive === 'active', JSON.stringify({ ...pauseCtx, goalStillActive }));
    await closeHelp();
    await page.keyboard.press('Escape');
    await sleep(300);

    // --- 4. Plugins: per-row health hooks, per-card discover hooks, no-action.
    await openNav('tool:plugins');
    await page.waitForSelector('#v3-view [data-plugin-tab="discover"]', { state: 'visible', timeout: 15000 });
    await sleep(1500);
    const discoverHooks = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#v3-view [data-pd-action="open"], #v3-view [data-pd-action="primary"]')];
      return {
        count: rows.length,
        allSelfHooked: rows.length > 0 && rows.every((el) => Boolean(el.getAttribute('data-help-id'))),
        distinctIds: [...new Set(rows.map((el) => el.getAttribute('data-help-id')))].sort(),
        firstPrimaryHasHelpSibling: (() => { const b = document.querySelector('#v3-view [data-pd-action="primary"]'); return Boolean(b && b.nextElementSibling && b.nextElementSibling.classList.contains('help-q')); })(),
        helpTriggers: document.querySelectorAll('#v3-view .help-q').length,
      };
    });
    check('discoverPerCardActionsHooks', discoverHooks.count >= 70 && discoverHooks.allSelfHooked && discoverHooks.distinctIds.includes('surface.settings.plugins') && discoverHooks.distinctIds.includes('settings.plugins.grant') && discoverHooks.firstPrimaryHasHelpSibling, JSON.stringify(discoverHooks));
    await shot('07-plugins-discover-hooks');
    // Click one `?` next to a primary plugin action: help only, no POST.
    await page.locator('#v3-view .help-q[data-help-trigger="settings.plugins.grant"]').first().click();
    await page.waitForSelector('#help-context-title', { state: 'visible', timeout: 10000 });
    await sleep(200);
    check('pluginGrantHelpIsContextual', /Plugin grants/i.test(await page.locator('#help-context-title').innerText()), 'plugin contextual title');
    await closeHelp();
    // Health tab.
    await page.locator('#v3-view [data-plugin-tab="health"]').first().click();
    await page.waitForSelector('#v3-view [data-plugin-health-action="recheck"]', { state: 'visible', timeout: 20000 });
    await sleep(700);
    const healthHooks = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#v3-view [data-plugin-health-action]')];
      const actionable = rows.filter((el) => el.getAttribute('data-plugin-health-action') !== 'set-state');
      return {
        actionable: actionable.length,
        allSelfHooked: actionable.length > 0 && actionable.every((el) => Boolean(el.getAttribute('data-help-id'))),
        recheckId: document.querySelector('#v3-view [data-plugin-health-action="recheck"]')?.getAttribute('data-help-id') || null,
        primaryIds: [...new Set([...document.querySelectorAll('#v3-view [data-plugin-health-action="primary"]')].map((el) => el.getAttribute('data-help-id')))].sort(),
        tabs: [...new Set([...document.querySelectorAll('#v3-view [data-plugin-tab]')].map((el) => el.getAttribute('data-help-id')))].sort(),
      };
    });
    check('healthPerRowActionsHooks', healthHooks.actionable >= 90 && healthHooks.allSelfHooked && healthHooks.recheckId === 'diagnostics.check' && healthHooks.primaryIds.length >= 2, JSON.stringify(healthHooks));
    check('pluginTabsEachHooked', healthHooks.tabs.length === 4, JSON.stringify(healthHooks.tabs));
    await shot('03-plugins-health-hooks');

    // --- 5. Settings: schedules fields + touch targets at 390.
    await openSettingsCard('[data-schedules-nav="schedules"]');
    const scheduleHooks = await page.evaluate(() => {
      const fields = [...document.querySelectorAll('[data-schedules-field], [data-schedules-day]')];
      return {
        fields: fields.length,
        allHooked: fields.length >= 20 && fields.every((el) => el.getAttribute('data-help-id') === 'schedules.create'),
        executorTrigger: Boolean(document.querySelector('[data-help-trigger="schedules.executor"]')),
        navHook: document.querySelector('[data-schedules-nav="schedules"]')?.getAttribute('data-help-id') || null,
        createHook: document.querySelector('[data-schedules-create]')?.getAttribute('data-help-id') || null,
      };
    });
    check('settingsSchedulesPerFieldHooks', scheduleHooks.allHooked && scheduleHooks.executorTrigger && scheduleHooks.navHook === 'schedules.executor' && scheduleHooks.createHook === 'schedules.create', JSON.stringify(scheduleHooks));
    await shot('08-settings-schedules-hooks');

    // --- 6. Retry: a 503 help status shows the structured error + Retry, then recovers.
    let failOnce = true;
    const unavailable = { schema: 'shall.help.runtime.unavailable.v1', ok: false, available: false, unavailable: true, code: 'help/source-unavailable', error: 'help source unavailable', reason: 'source-missing', details: { cause: 'ENOENT' }, readOnly: true, noAction: true };
    const help503Route = async (route) => {
      const u = new URL(route.request().url());
      if (failOnce && (u.pathname === '/api/v1/help/status' || u.pathname === '/api/v1/help/bundle')) {
        failOnce = false;
        return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify(unavailable) });
      }
      return route.continue();
    };
    await page.route('**/api/v1/help/**', help503Route);
    await page.keyboard.press('F1');
    await page.waitForSelector('#v3-help-center:not([hidden])', { state: 'visible', timeout: 10000 });
    await page.waitForSelector('[data-help-error="1"]', { state: 'visible', timeout: 15000 });
    await sleep(200);
    const errorUi = await page.evaluate(() => {
      const e = document.querySelector('[data-help-error="1"]');
      return {
        status: e?.getAttribute('data-help-error-status') || null,
        code: e?.getAttribute('data-help-error-code') || null,
        reason: e?.getAttribute('data-help-error-reason') || null,
        retry: Boolean(e?.querySelector('[data-help-retry]')),
        articles: document.querySelectorAll('.help-home-article').length,
      };
    });
    await shot('05-retry-503');
    check('help503ShowsStructuredErrorAndRetry', errorUi.status === '503' && errorUi.code === 'help/source-unavailable' && errorUi.reason === 'source-missing' && errorUi.retry && errorUi.articles === 0, JSON.stringify(errorUi));
    await page.unroute('**/api/v1/help/**', help503Route);
    await page.locator('[data-help-retry]').first().click();
    await page.waitForSelector('.help-home-article', { state: 'visible', timeout: 15000 });
    check('helpRetryRecoversToHome', (await page.locator('.help-home-article').count()) > 0, 'help home articles rendered after retry');
    await closeHelp();

    // --- 7. Re-render / route retry: hooks come back, no duplicate triggers.
    await openNav('tool:plugins');
    await sleep(400);
    await openNav('mode:chat');
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 15000 });
    await sleep(500);
    const afterRerender = await page.evaluate(() => {
      const anchorIds = new Map();
      const groups = new Map();
      for (const el of document.querySelectorAll('.help-q')) {
        let anchor = el.previousElementSibling;
        while (anchor && anchor.classList && anchor.classList.contains('help-q')) anchor = anchor.previousElementSibling;
        if (anchor && !anchorIds.has(anchor)) anchorIds.set(anchor, anchorIds.size);
        const anchorKey = anchor ? `anchor#${anchorIds.get(anchor)}:${anchor.tagName}#${anchor.id || ''}` : 'no-anchor';
        const key = `${anchorKey}|${el.getAttribute('data-help-trigger')}`;
        groups.set(key, (groups.get(key) || 0) + 1);
      }
      return {
        sendHook: document.querySelector('#v3-send')?.getAttribute('data-help-id') || null,
        triggers: document.querySelectorAll('[data-help-trigger]').length,
        duplicates: [...groups.entries()].filter(([, n]) => n > 1),
      };
    });
    check('hooksReappliedAfterRerenderWithoutDuplicates', afterRerender.sendHook === 'chat.send' && afterRerender.duplicates.length === 0 && afterRerender.triggers > 0, JSON.stringify(afterRerender));

    // --- 8. Mobile 390: no overflow, help dialog fits, w326 medium targets >= 24px.
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(500);
    if ((await page.locator('#v3-queue-ui [data-queue-toggle]').first().getAttribute('aria-expanded')) !== 'true') {
      await page.locator('#v3-queue-ui [data-queue-toggle]').first().click();
      await sleep(300);
    }
    const mobile = await page.evaluate(() => ({
      viewport: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      queueRowToggle: (() => { const r = document.querySelector('#v3-queue-ui .queue-row-toggle')?.getBoundingClientRect(); return r ? { w: +r.width.toFixed(1), h: +r.height.toFixed(1) } : null; })(),
    }));
    check('mobile390NoHorizontalOverflow', mobile.scrollWidth <= mobile.viewport + 1, JSON.stringify(mobile));
    check('w326QueueRowToggleMin24', Boolean(mobile.queueRowToggle) && mobile.queueRowToggle.h >= 24, JSON.stringify(mobile.queueRowToggle));
    // Drawer More target: the unified workspace tree superseded the sidebar
    // conversation rows (`.sidebar-conversation-more` no longer renders).
    // Measure every visible tree-row More button instead.
    const menuVisible = await page.locator('#v3-menu').isVisible().catch(() => false);
    if (menuVisible) { await page.locator('#v3-menu').click(); await sleep(300); }
    const moreRect = await page.evaluate(() => {
      const rects = [...document.querySelectorAll('#v3-sidebar [data-tree-more]')]
        .filter((el) => el.getClientRects().length > 0).map((el) => el.getBoundingClientRect());
      if (!rects.length) return null;
      return {
        count: rects.length,
        w: +Math.min(...rects.map((r) => r.width)).toFixed(1),
        h: +Math.min(...rects.map((r) => r.height)).toFixed(1),
      };
    });
    check('w326DrawerMoreMin24', Boolean(moreRect) && moreRect.w >= 24 && moreRect.h >= 24, JSON.stringify(moreRect));
    if (menuVisible) await page.keyboard.press('Escape');
    await sleep(200);
    // Open settings cards and measure the remaining w326 medium targets.
    await openSettingsCard('[data-settings-nav="appearance"]');
    const fontScale = await page.evaluate(() => { const r = document.getElementById('v3-font-scale')?.getBoundingClientRect(); return r ? { w: +r.width.toFixed(1), h: +r.height.toFixed(1) } : null; });
    check('w326FontScaleMin24', Boolean(fontScale) && fontScale.h >= 24, JSON.stringify(fontScale));
    await openSettingsCard('[data-settings-nav="sharing"]');
    const shareHeights = await page.evaluate(() => [...document.querySelectorAll('#v3-share-actions .share-action-option')].map((el) => +el.getBoundingClientRect().height.toFixed(1)));
    check('w326ShareActionLabelsMin24', shareHeights.length >= 9 && shareHeights.every((h) => h >= 24), JSON.stringify(shareHeights));
    await openSettingsCard('[data-settings-nav="system-permissions"]');
    const helperSummaries = await page.evaluate(() => [...document.querySelectorAll('.permission-helper > summary')].map((el) => +el.getBoundingClientRect().height.toFixed(1)));
    check('w326SystemPermissionSummariesMin24', helperSummaries.length >= 5 && helperSummaries.every((h) => h >= 24), JSON.stringify(helperSummaries));
    await openSettingsCard('[data-schedules-nav="schedules"]');
    const scheduleLabels = await page.evaluate(() => [...document.querySelectorAll('.v7s-check')].map((el) => +el.getBoundingClientRect().height.toFixed(1)));
    check('w326ScheduleAndSoftDeletedLabelsMin24', scheduleLabels.length >= 8 && scheduleLabels.every((h) => h >= 24), JSON.stringify(scheduleLabels));
    await openSettingsCard('[data-remote-nav="remote-control"]');
    const remoteLabels = await page.evaluate(() => [...document.querySelectorAll('#v3-settings-remote-control .v7s-check')].map((el) => +el.getBoundingClientRect().height.toFixed(1)));
    check('w326RemoteScopeLabelsMin24', remoteLabels.length >= 4 && remoteLabels.every((h) => h >= 24), JSON.stringify(remoteLabels));
    await openSettingsCard('[data-v7-routing-nav="v7-routing"]');
    const routingSummaries = await page.evaluate(() => [...document.querySelectorAll('#v3-settings-v7-routing .v7-details > summary')].map((el) => +el.getBoundingClientRect().height.toFixed(1)));
    check('w326RoutingSummariesMin24', routingSummaries.length >= 2 && routingSummaries.every((h) => h >= 24), JSON.stringify(routingSummaries));
    evidence.touchTargets = { queueRowToggle: mobile.queueRowToggle, drawerMore: moreRect, fontScale, shareHeights, helperSummaries, scheduleLabels, remoteLabels, routingSummaries };

    // Mobile contextual help: dialog fits the viewport and no help click fired an action.
    await openSettingsCard('[data-settings-nav="local-models"]');
    await page.keyboard.press('F1');
    await page.waitForSelector('#v3-help-center:not([hidden])', { state: 'visible', timeout: 10000 });
    await sleep(400);
    const mobileDialog = await page.evaluate(() => {
      const r = document.querySelector('.help-dialog')?.getBoundingClientRect();
      return { vw: window.innerWidth, dialogW: r ? Math.round(r.width) : null, overflow: document.documentElement.scrollWidth > window.innerWidth + 1, articles: document.querySelectorAll('.help-home-article').length };
    });
    check('mobile390HelpDialogFits', mobileDialog.dialogW !== null && mobileDialog.dialogW <= mobileDialog.vw && !mobileDialog.overflow && mobileDialog.articles > 0, JSON.stringify(mobileDialog));
    await shot('06-mobile-help');
    // Contextual card on mobile via a model toggle `?`.
    await closeHelp();
    await page.locator('[data-help-trigger="ui.model.enable"]').first().click();
    await page.waitForSelector('#help-context-title', { state: 'visible', timeout: 10000 });
    await sleep(250);
    const mobileCtx = await page.evaluate(() => ({ title: document.getElementById('help-context-title')?.textContent || '', overflow: document.documentElement.scrollWidth > window.innerWidth + 1 }));
    check('mobile390ContextualHelpFits', /Enable or disable a model/i.test(mobileCtx.title) && !mobileCtx.overflow, JSON.stringify(mobileCtx));
    await closeHelp();

    // --- 9. Nothing consequential happened and help was read-only.
    const goalFinal = runtime.db.prepare('SELECT state FROM goals WHERE id = ?').get(seeded.goalId)?.state;
    const promptFinal = runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(seeded.promptId)?.status;
    check('fixtureGoalStillActivePromptStillQueued', goalFinal === 'active' && promptFinal === 'queued', JSON.stringify({ goalFinal, promptFinal }));
    check('helpInteractionsIssuedNoMutatingRequest', mutatingRequests.length === 0, JSON.stringify(mutatingRequests.slice(0, 20)));
    check('zeroPageErrors', diagnostics.pageErrors.length === 0, JSON.stringify(diagnostics.pageErrors.slice(0, 3)));
    const unexpectedHttp = diagnostics.httpErrors.filter((e) => !e.includes('/api/v1/updates/status') && !e.includes('/api/v1/help/status'));
    check('onlyExpectedHttpErrors', unexpectedHttp.length === 0, JSON.stringify(unexpectedHttp.slice(0, 10)));

    // --- 10. Before/after from the committed inventory re-run evidence.
    if (existsSync(INVENTORY_EVIDENCE_PATH)) {
      const after = JSON.parse(readFileSync(INVENTORY_EVIDENCE_PATH, 'utf8'));
      evidence.after = {
        evidenceFile: 'reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json',
        counts: after.counts,
        questionMarkTriggerCount: after.helpUi?.questionMarkTriggerCount ?? null,
        finishedAt: after.finishedAt,
        worker: after.worker,
      };
      check('beforeAfterHooksGrewSubstantially', after.counts.withHelpHook >= 250 && after.counts.withHelpHook > evidence.before.withHelpHook && after.counts.helpHookCoveragePercent >= 50, JSON.stringify({ before: evidence.before.withHelpHook, after: after.counts.withHelpHook, pct: after.counts.helpHookCoveragePercent }));
      check('afterInventoryStillRedPartial', after.counts.status === 'RED' && after.counts.missingHelpHooks > 0, JSON.stringify(after.counts));
      check('afterInventoryTriggerCountGrew', (after.helpUi?.questionMarkTriggerCount ?? 0) > evidence.before.questionMarkHelpTriggers, JSON.stringify({ before: evidence.before.questionMarkHelpTriggers, after: after.helpUi?.questionMarkTriggerCount }));
    } else {
      check('afterInventoryEvidencePresent', false, 'missing re-run inventory evidence');
    }

    evidence.limits = [
      'Headless Chromium only, one synthetic fixture (one project, one active goal, one queued prompt, scheduler off). Other data sets may render different controls.',
      'The hint "before" numbers are the committed SW-330 post-wiring evidence (27/844, 17 ? triggers); the "after" numbers come from the separately re-run opt-in inventory evidence (74 surfaces / 844+new triggers), not from a second independent audit.',
      'Coverage is deliberately partial and the overall gate remains RED: routine/low-risk controls (theme, language, appearance, account/auth, canonical registry, canonical index, updates, search inputs, filters, disclosure summaries, favorites, sort/category controls) are intentionally unhooked.',
      'Contextual ? triggers are added only where the target control is rendered and actionable (including disabled system-permission toggles); hidden controls get data-help-id without a visible trigger so no orphan ? appears.',
      'Touch-target checks here cover the three w326 medium findings at 390x844 only (>=24px CSS per SC 2.5.8). The 44px advisory, the spacing exception, zoom and the full independent w326 audit are not re-run in this slice.',
      'DOM-based checks are not a physical screen-reader, WKWebView or native macOS F1 tooltip/F1 menu proof.',
      'No real project/user/model data is used; loopback IdP only; no external network.',
      'Incidental expected 503s: /api/v1/updates/status from the temp profile and the one intercepted help/status 503 exercised for the Retry check.',
    ];
    evidence.ok = checks.every((c) => c.ok);
    if (!evidence.ok) {
      const failed = checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`);
      throw new Error(`help-hooks live checks failed: ${failed.join(' | ').slice(0, 3000)}`);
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
      file: 'apps/local-runtime/test/v10-help-hooks-expansion.test.js',
      optIn: RUN_LIVE,
      defaultRun: 'always-on static/VM tests run; live Chromium is skipped unless SHALL_V10_HELP_HOOKS_LIVE=1',
      thisRun: RUN_LIVE ? 'live Chromium hooks expansion' : 'not run (live skipped)',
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
