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
  // SW-614 synced the embedded contextual answers from the pure v1.4.3 registry;
  // every one of the 12 HELP ids (including rich.response*) now matches verbatim
  // in both locales and the stale pending-wiring sentence is gone.
  for (const id of NEW_HELP_IDS) {
    const entry = HELP_CONTEXTUAL[id] || HELP_EXTRA[id];
    assert.ok(entry, `${id} is embedded in HELP_CONTEXTUAL / HELP_EXTRA_ENTRIES`);
    const en = answerContextualHelp({ helpId: id, locale: 'en' });
    const ar = answerContextualHelp({ helpId: id, locale: 'ar' });
    assert.equal(entry.slug, en.articleRef.slug, `${id} slug matches pure registry`);
    assert.equal(entry.anchor, en.articleRef.anchor, `${id} anchor matches pure registry`);
    assert.equal(entry.tier, en.tier, `${id} tier matches pure registry`);
    assert.equal(entry.en.title, en.title, `${id} EN title verbatim`);
    assert.equal(entry.ar.title, ar.title, `${id} AR title verbatim`);
    assert.equal(entry.en.answer, en.plainAnswer, `${id} EN answer verbatim`);
    assert.equal(entry.ar.answer, ar.plainAnswer, `${id} AR answer verbatim`);
    assert.equal(/pending|inert|not loaded by the app yet/i.test(entry.en.answer + ' ' + entry.ar.answer), false, `${id} has no stale pending/inert copy`);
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

test('SW-627 — refreshed H08 inventory (real Chromium at 5f847405) records the PWR hooks and keeps the coverage gate honestly RED', () => {
  assert.equal(INVENTORY.worker, 'w627-pwr-live-help-pins');
  assert.equal(INVENTORY.baseCommit, '5f847405');
  assert.equal(INVENTORY.branch, 'swarm/v10-pwr-help-live-hooks-final-pins');
  assert.equal(INVENTORY.worktree, '.worktrees/worker-627-pwr-live-help-pins');
  assert.deepEqual(INVENTORY.timeline, { treeId: 'tree-5b69afa374319480', tasks: ['SW-627', 'PWR-10', 'H08', 'H04'] });
  assert.equal(INVENTORY.ok, true);
  assert.ok(INVENTORY.limits.some((line) => /SW-596 refresh/.test(line)), 'the SW-596 refresh limit is recorded');
  assert.ok(INVENTORY.limits.some((line) => /SW-614 refresh/.test(line)), 'the SW-614 refresh limit is recorded');
  assert.ok(INVENTORY.limits.some((line) => /SW-627 refresh/.test(line)), 'the SW-627 refresh limit is recorded');

  // Honest counts from the live run (975 -> 995 after the account-security card
  // and three enabled confirmation dialogs were scraped + 20 fully hooked rows,
  // 9 new `?` trigger controls). RED / partial coverage / unreviewed retained.
  assert.equal(ITEMS.length, 1039);
  assert.deepEqual(INVENTORY.counts, {
    totalControls: 1039,
    withHelpHook: 997,
    missingHelpHooks: 42,
    helpHookCoveragePercent: 95.96,
    helpHookKinds: { dataHelpId: 997, ariaDescribedByToHelp: 0 },
    surfacesWithControls: 78,
    surfacesWithAnyHelpHook: 74,
    surfacesAllMissing: ['settings:experience-mode', 'settings:appearance', 'settings:themes', 'settings:canonical-registry'],
    missingHelpHookSurfaceIds: ['sidebar', 'shell:header', 'view:remote', 'settings:nav', 'settings:account', 'settings:experience-mode', 'settings:appearance', 'settings:themes', 'settings:v7-controls', 'settings:canonical-index', 'settings:canonical-registry', 'dialog:account-menu'],
    consequential: 179,
    disabled: 20,
    ok: false,
    status: 'RED',
  });
  assert.equal(INVENTORY.helpUi.questionMarkTriggerCount, 164);
  assert.equal(INVENTORY.checks.questionMarkHelpTriggerCount, 164);
  assert.equal(INVENTORY.helpUi.dataHelpIdControls, 997);
  assert.equal(INVENTORY.helpUi.ariaDescribedByControls, 18);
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
  // SW-627: the new remote-view surface carries the 12 readiness / 9 capability /
  // 7 state rows with contextual triggers and the panel/relay/matrix hooks.
  const pwrItems = ITEMS.filter((item) => item.surfaceId === 'view:remote' && (String(item.helpId || '').startsWith('power-recovery') || item.helpId === 'surface.power-recovery'));
  assert.ok(pwrItems.length >= 37, `PWR panel rows hooked (got ${pwrItems.length})`);
  assert.equal(pwrItems.filter((item) => String(item.action).startsWith('data-help-trigger=power-recovery')).length, 35, '35 PWR ? triggers');
  assert.equal(new Set(pwrItems.map((item) => item.helpId)).size, 29, '29 distinct PWR helpIds rendered');
  // SW-614: the v1.4.3 account-security helpIds are embedded and wired onto the
  // Settings card + its enabled confirmation dialogs (the fresh account keeps
  // withdraw consent honestly disabled, so that dialog is not in this snapshot).
  assert.equal(HELP_SOURCE.interactiveEntries.filter((entry) => /account.?security/i.test(entry.helpId || '')).length, 7, 'seven account-security helpIds exist');
  const accountItems = ITEMS.filter((item) => item.surfaceId === 'settings:account-security' || item.surfaceId.startsWith('dialog:account-security-'));
  assert.equal(accountItems.length, 20, '11 account-card controls + 3 enabled dialogs x 3 controls');
  assert.ok(accountItems.every((item) => item.helpHookKind === 'data-help-id' && item.helpId.startsWith('settings.account-security')), 'every account-security control is self-hooked to a v1.4.3 helpId');
  assert.equal(ITEMS.some((item) => item.surfaceId === 'settings:account-security' && item.action === 'data-account-security-action=withdrawConsent' && item.disabled === true), true, 'withdraw consent stays honestly disabled in the fresh state');
  for (const id of ['settings.account-security', 'settings.account-security.grant-consent',
    'settings.account-security.withdraw-consent', 'settings.account-security.revoke',
    'settings.account-security.delete', 'settings.account-security.recent-auth',
    'settings.account-security.terminal']) {
    assert.ok(HELP_CONTEXTUAL[id], `${id} is embedded in the synced HELP_CONTEXTUAL registry`);
  }
});
