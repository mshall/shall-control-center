// V7.1 SW-596 (H04/H08) — UI help trigger wiring for Help source v1.4.2:
// unified Workspace tree, rich responses, shipped Steer and isolated restore.
//
// Always-on static + inventory-evidence checks (no browser, keychain-free):
//   node --test apps/local-runtime/test/v10-help-hooks-scroll.test.js
//
// This is a NEW trigger-count test added by SW-596. It deliberately does NOT
// re-pin the older v3-client hash / 264-spec count assertions in the w527/w588
// help tests (batch pin refresh later): those appear as honest failures.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { buildHelpIndex, getHelpArticle } from '../../../packages/shall-product/src/helpCenter.js';
import { answerContextualHelp } from '../../../packages/shall-product/src/contextualHelp.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CLIENT_PATH = join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js');
const HELP_SOURCE_PATH = join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const INVENTORY_PATH = join(REPO_ROOT, 'reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json');
const CLIENT = readFileSync(CLIENT_PATH, 'utf8');
const HELP_SOURCE = JSON.parse(readFileSync(HELP_SOURCE_PATH, 'utf8'));
const HELP_INDEX = buildHelpIndex(HELP_SOURCE);
const INVENTORY = JSON.parse(readFileSync(INVENTORY_PATH, 'utf8'));
const ITEMS = INVENTORY.inventory.items;

function parseExpandedSpecs() {
  const start = CLIENT.indexOf('const HELP_HOOK_SPECS_EXPANDED = [');
  assert.ok(start > 0, 'HELP_HOOK_SPECS_EXPANDED exists');
  const end = CLIENT.indexOf('\n];\n', start);
  assert.ok(end > start, 'HELP_HOOK_SPECS_EXPANDED terminates');
  return vm.runInNewContext(`(${CLIENT.slice(CLIENT.indexOf('[', start), end + 2)})`, {});
}
function parseHelpExtraEntries() {
  const start = CLIENT.indexOf('const HELP_EXTRA_ENTRIES = {');
  assert.ok(start > 0, 'HELP_EXTRA_ENTRIES exists');
  const end = CLIENT.indexOf('\n};\n', start);
  assert.ok(end > start, 'HELP_EXTRA_ENTRIES terminates');
  return vm.runInNewContext(`(${CLIENT.slice(CLIENT.indexOf('{', start), end + 2)})`, {});
}
function parseHelpContextual() {
  const start = CLIENT.indexOf('const HELP_CONTEXTUAL = {');
  assert.ok(start > 0, 'HELP_CONTEXTUAL exists');
  const end = CLIENT.indexOf('\n};', start);
  assert.ok(end > start, 'HELP_CONTEXTUAL terminates');
  return JSON.parse(CLIENT.slice(CLIENT.indexOf('{', start), end + 2));
}

const HOOK_SPECS_EXPANDED = parseExpandedSpecs();
const HELP_EXTRA = parseHelpExtraEntries();
const HELP_CONTEXTUAL = parseHelpContextual();
const BY_SELECTOR = new Map(HOOK_SPECS_EXPANDED.map((spec) => [spec.selector, spec]));
const NEW_HELP_IDS = [
  'workspace.tree', 'workspace.tree.smart-views', 'workspace.tree.archive',
  'workspace.tree.restore', 'workspace.tree.move', 'rich.response',
  'rich.response.tables', 'rich.response.copy', 'rich.response.columns',
  'rich.response.bidi', 'chat.steer', 'chat.steer.disabled',
];

function assertAnchorExists(slug, anchor, label) {
  const article = getHelpArticle(HELP_INDEX, slug, 'en');
  assert.ok(article, `${label}: article ${slug} exists in the help source`);
  const sections = (article.body || []).map((b) => b && b.id);
  const anchors = article.anchors || [];
  assert.ok(sections.includes(anchor) || anchors.includes(anchor), `${label}: anchor ${slug}#${anchor} is real`);
}

test('SW-596 — HELP_HOOK_SPECS_EXPANDED wires the v1.4.2 tree / rich / Steer / restore helpIds and every anchor resolves', () => {
  const ids = new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.helpId));
  for (const id of ['workspace.tree', 'workspace.tree.smart-views', 'workspace.tree.archive', 'workspace.tree.restore', 'workspace.tree.move',
    'rich.response', 'rich.response.tables', 'rich.response.copy', 'rich.response.columns', 'rich.response.bidi',
    'chat.steer', 'backup.restore']) {
    assert.ok(ids.has(id), `expanded hooks use ${id}`);
  }
  assert.ok(HOOK_SPECS_EXPANDED.length > 264, 'SW-596 appended the new specs after the w527 map');
  assert.equal(new Set(HOOK_SPECS_EXPANDED.map((spec) => spec.selector)).size, HOOK_SPECS_EXPANDED.length,
    'SW-596 did not duplicate an existing selector');
  for (const spec of HOOK_SPECS_EXPANDED.slice(264)) {
    assert.ok(spec.selector && typeof spec.selector === 'string', `new spec selector: ${JSON.stringify(spec)}`);
    assert.ok(spec.helpId && typeof spec.helpId === 'string', `new spec helpId: ${JSON.stringify(spec)}`);
    const entry = HELP_EXTRA[spec.helpId] || HELP_CONTEXTUAL[spec.helpId];
    assert.ok(entry, `contextual entry exists for new hook ${spec.helpId}`);
    assertAnchorExists(entry.slug, entry.anchor, spec.helpId);
  }
  // The embedded contextual answers must match the pure registry. v3-client.js
  // is not edited by SW-611 (w610 owns it): its embedded rich.response* plain
  // answers still carry the pre-v1.4.3 pending-wiring sentence, so for those
  // ids the pure registry is authoritative and the stale embed is a recorded
  // next-slice gap (slug/anchor/tier still have to agree).
  for (const id of NEW_HELP_IDS) {
    const entry = HELP_EXTRA[id];
    assert.ok(entry, `${id} is embedded in HELP_EXTRA_ENTRIES`);
    const en = answerContextualHelp({ helpId: id, locale: 'en' });
    const ar = answerContextualHelp({ helpId: id, locale: 'ar' });
    assert.equal(entry.slug, en.articleRef.slug, `${id} slug matches pure registry`);
    assert.equal(entry.anchor, en.articleRef.anchor, `${id} anchor matches pure registry`);
    assert.equal(entry.tier, en.tier, `${id} tier matches pure registry`);
    assert.equal(entry.en.title, en.title, `${id} EN title verbatim`);
    assert.equal(entry.ar.title, ar.title, `${id} AR title verbatim`);
    if (!id.startsWith('rich.response')) {
      assert.equal(entry.en.answer, en.plainAnswer, `${id} EN answer verbatim`);
      assert.equal(entry.ar.answer, ar.plainAnswer, `${id} AR answer verbatim`);
    } else {
      assert.ok(en.plainAnswer.includes('Host wiring is live'), `${id} pure registry says host wiring is live`);
      assert.equal(/still pending/i.test(en.plainAnswer), false, `${id} pure registry has no pending claim`);
      assert.ok(/pending/i.test(entry.en.answer), `${id} embedded v3-client copy is still the pre-v1.4.3 stale gap (next slice)`);
    }
    assertAnchorExists(entry.slug, entry.anchor, id);
  }
});

test('SW-596 — the new `?` triggers are sibling-only on real buttons; editable fields / label checkboxes / read-only notes stay data-only', () => {
  const requireTrigger = (selector) => {
    const spec = BY_SELECTOR.get(selector);
    assert.ok(spec, `spec exists: ${selector}`);
    assert.equal(spec.trigger, true, `sibling ? trigger requested for ${selector}`);
  };
  const requireDataOnly = (selector) => {
    const spec = BY_SELECTOR.get(selector);
    assert.ok(spec, `spec exists: ${selector}`);
    assert.ok(!spec.trigger, `no injected trigger for ${selector}`);
  };
  // Workspace tree: refresh / scope / smart-view chips / ellipsis menus.
  requireTrigger('[data-tree-refresh]');
  requireTrigger('[data-tree-scope]');
  requireTrigger('[data-tree-view]');
  requireTrigger('[data-tree-more]');
  requireTrigger('[data-tree-action="archive"]');
  requireTrigger('[data-tree-action="restore"]');
  requireTrigger('[data-tree-action="move"]');
  requireTrigger('[data-tree-undo]');
  requireTrigger('#wt-move-confirm');
  requireTrigger('[data-tree-impact-dialog][data-tree-impact-action="archive"] #wt-impact-confirm');
  requireTrigger('[data-tree-impact-dialog][data-tree-impact-action="move"] #wt-impact-confirm');
  // Tree editable inputs and label-wrapped checkboxes: data-only.
  requireDataOnly('#wt-dialog-name');
  requireDataOnly('#wt-appearance-icon, #wt-appearance-accent, #wt-appearance-accent-custom');
  requireDataOnly('[data-tree-impact-dialog][data-tree-impact-action="archive"] [data-tree-keep]');
  requireDataOnly('[data-tree-impact-dialog][data-tree-impact-action="move"] [data-tree-keep]');
  // The pane is NOT marked as one container.
  assert.equal(HOOK_SPECS_EXPANDED.some((spec) => spec.selector.includes('[data-tree-pane]')), false, 'no whole-pane data-help-id');
  // Rich responses: renderer controls, data-only cells / bidi attributes.
  requireTrigger('[data-rich-view-button="table"], [data-rich-view-button="original"]');
  requireTrigger('[data-rich-action="expand"]');
  requireTrigger('[data-rich-action="copy-table"]');
  requireTrigger('[data-copy-markdown], [data-export-markdown]');
  requireDataOnly('[data-rich-action="copy-cell"]');
  requireDataOnly('[data-rich-table] thead th');
  requireDataOnly('[data-block="list"] [dir], [data-rich-table] [dir]');
  // Shipped Steer controls.
  requireTrigger('[data-queue-steer]');
  requireTrigger('#queue-steer-confirm');
  requireDataOnly('#queue-steer-guidance');
  // Isolated restore (existing backup.restore metadata).
  requireTrigger('[data-v7restore-readiness]');
  requireTrigger('[data-v7restore-preview], [data-v7restore-apply]');
  requireDataOnly('[data-v7data-field^="restore."]');
  requireDataOnly('#v3-v7restore-passphrase, #v3-v7restore-confirm');
  // No trigger spec may target an editable text field, a label-wrapped
  // checkbox or an existing read-only aria-describedby note.
  const forbiddenTriggerTargets = [
    '#wt-dialog-name', '#wt-appearance-icon', '#wt-appearance-accent', '#queue-steer-guidance',
    '#v3-v7restore-passphrase', '#v3-v7restore-confirm', '[data-tree-keep]', '[data-v7data-field^="restore."]',
    '#queue-steer-help', 'v3-v7restore-archive-help', 'v3-v7restore-target-help',
    'v3-v7restore-account-help', 'v3-v7restore-passphrase-help',
  ];
  for (const spec of HOOK_SPECS_EXPANDED) {
    if (!spec.trigger) continue;
    for (const needle of forbiddenTriggerTargets) {
      assert.equal(spec.selector.includes(needle), false, `trigger spec must not target ${needle}: ${spec.selector}`);
    }
  }
  // The help source itself stays unreviewed: this slice only wires triggers.
  assert.equal(HELP_SOURCE.reviewed, false, 'help content stays unreviewed');
  assert.equal(Object.values(HELP_SOURCE.articles).every((a) => a.verifiedAt == null), true, 'no verifiedAt was invented');
});

test('SW-596 — refreshed H08 inventory (real Chromium at 941e30e5) records the new hooks and keeps the coverage gate honestly RED', () => {
  assert.equal(INVENTORY.worker, 'w596-help-hooks-scroll');
  assert.equal(INVENTORY.baseCommit, '941e30e5');
  assert.equal(INVENTORY.branch, 'swarm/v7-a1-06-workspace-rich-help-hooks-scroll');
  assert.equal(INVENTORY.worktree, '.worktrees/worker-596-help-hooks-scroll');
  assert.deepEqual(INVENTORY.timeline, { treeId: 'tree-5b69afa374319480', tasks: ['SW-596', 'H04', 'H08'] });
  assert.equal(INVENTORY.ok, true);
  assert.ok(INVENTORY.limits.some((line) => /SW-596 refresh/.test(line)), 'the SW-596 refresh limit is recorded');

  // Honest counts from the live run (935 -> 975 because the tree / restore /
  // Steer UI landed after the SW-527 snapshot; 27 new per-control hooks plus
  // 16 new `?` trigger controls). RED / partial coverage / unreviewed retained.
  assert.equal(ITEMS.length, 975);
  assert.deepEqual(INVENTORY.counts, {
    totalControls: 975,
    withHelpHook: 937,
    missingHelpHooks: 38,
    helpHookCoveragePercent: 96.1,
    helpHookKinds: { dataHelpId: 937, ariaDescribedByToHelp: 0 },
    surfacesWithControls: 73,
    surfacesWithAnyHelpHook: 69,
    surfacesAllMissing: ['settings:experience-mode', 'settings:appearance', 'settings:themes', 'settings:canonical-registry'],
    missingHelpHookSurfaceIds: ['sidebar', 'shell:header', 'settings:nav', 'settings:account', 'settings:experience-mode', 'settings:appearance', 'settings:themes', 'settings:v7-controls', 'settings:canonical-index', 'settings:canonical-registry', 'dialog:account-menu'],
    consequential: 165,
    disabled: 19,
    ok: false,
    status: 'RED',
  });
  assert.equal(INVENTORY.helpUi.questionMarkTriggerCount, 119);
  assert.equal(INVENTORY.checks.questionMarkHelpTriggerCount, 119);
  assert.equal(INVENTORY.helpUi.dataHelpIdControls, 937);
  assert.equal(INVENTORY.helpUi.ariaDescribedByControls, 14);
  assert.equal(INVENTORY.helpUi.ariaDescribedByHelpControls, 0);

  // Workspace tree: all 18 rendered controls carry a self data-help-id.
  const treeItems = ITEMS.filter((item) => item.surfaceId === 'sidebar' && /^data-tree-/.test(String(item.action || '')));
  assert.equal(treeItems.length, 18, '18 rendered tree controls');
  assert.ok(treeItems.every((item) => item.helpHookKind === 'data-help-id' && item.helpHookVia === 'self'), 'every tree control is hooked on itself');
  const treeAction = (name) => treeItems.filter((item) => String(item.action).startsWith(name));
  assert.ok(treeAction('data-tree-view=').every((item) => item.helpId === 'workspace.tree.smart-views'));
  assert.equal(treeAction('data-tree-view=').length, 8, '8 smart-view chips mapped to workspace.tree.smart-views');
  for (const prefix of ['data-tree-refresh=', 'data-tree-scope=', 'data-tree-mode=', 'data-tree-open=', 'data-tree-more=', 'data-tree-toggle=']) {
    assert.ok(treeAction(prefix).length > 0 && treeAction(prefix).every((item) => item.helpId === 'workspace.tree'), `${prefix} controls map to workspace.tree`);
  }

  // The 12 tree `?` triggers + 4 helpIds counts.
  const trigger = (id) => ITEMS.filter((item) => item.action === `data-help-trigger=${id}`);
  assert.equal(trigger('workspace.tree').length, 4, 'tree refresh/scope/2 ellipsis ? triggers');
  assert.equal(trigger('workspace.tree.smart-views').length, 8, '8 smart-view ? triggers');
  assert.equal(trigger('chat.steer').length, 1, 'queue-row Steer ? trigger');
  assert.equal(trigger('backup.restore').length, 6, 'isolated-restore triggers join the existing backup.restore triggers');

  // Steer + isolated restore controls (existing metadata: chat.steer / backup.restore).
  const steerItems = ITEMS.filter((item) => String(item.action).startsWith('data-queue-steer='));
  assert.equal(steerItems.length, 1);
  assert.equal(steerItems[0].helpId, 'chat.steer');
  for (const action of ['data-v7restore-readiness=1', 'data-v7restore-preview=1', 'data-v7restore-apply=1']) {
    const item = ITEMS.find((row) => row.action === action);
    assert.ok(item, `restore control ${action} rendered`);
    assert.equal(item.helpId, 'backup.restore');
    assert.equal(item.helpHookKind, 'data-help-id');
  }
  for (const field of ['restore.archivePath', 'restore.targetDir', 'restore.accountId']) {
    const item = ITEMS.find((row) => row.action === `data-v7data-field=${field}`);
    assert.ok(item && item.helpId === 'backup.restore', `${field} is data-only hooked to backup.restore`);
    assert.ok((item.ariaDescribedBy || []).length === 1, `${field} keeps its existing read-only aria-describedby note`);
  }
  assert.equal(ITEMS.filter((item) => String(item.action).startsWith('data-help-trigger=v3-v7restore-')).length, 0, 'no trigger injected into a read-only note');
  // Account security metadata-only helpIds were added in v1.4.3 (7 entries); the
  // DOM hooks are intentionally NOT wired yet (v3-client.js is not edited here).
  assert.equal(ITEMS.some((item) => /account-security/.test(String(item.action || ''))), false, 'no account-security DOM hook is claimed in the frozen H08 inventory');
  assert.equal(HELP_SOURCE.interactiveEntries.filter((entry) => /account.?security/i.test(entry.helpId || '')).length, 7, 'seven account-security helpIds exist (metadata only)');
  assert.equal(CLIENT.includes('settings.account-security'), false, 'v3-client.js still does not embed the account-security helpIds');
});
