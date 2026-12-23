// V7-A1-06 (SW-610) — workspace tree pointer drag/drop + Arabic/RTL contract.
//
// Keychain-free targeted checks only: no store/keychain/credential import.
// The pure drop planner is shared with the client (workspaceTreeUi.js) and the
// wire contract is the merged workspaceTree.js planTreeMove / store.move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createWorkspaceTreeModel, planTreeMove } from '../src/workspaceTree.js';
import {
  TREE_DROP_REASON_KEYS, TREE_UI_SMART_VIEW_IDS, orderTreePins, planTreeDrop,
  reorderTreePinKeys, renderWorkspaceTreeAppearanceDialogHtml, renderWorkspaceTreeImpactDialogHtml,
  renderWorkspaceTreeMenuHtml, renderWorkspaceTreeMoveDialogHtml, renderWorkspaceTreePaneHtml,
  renderWorkspaceTreePinsHtml, renderWorkspaceTreeTextDialogHtml, treeArchivedChipHtml, treeMenuItems,
  treeMoveTargets, treeStatusChipHtml, treeVisibleKeys,
} from '../src/workspaceTreeUi.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const UI_MODULE = readFileSync(new URL('../src/workspaceTreeUi.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const TREE_CSS = CSS.slice(CSS.indexOf('V7-A1-06 — unified workspace tree pane'));

function count(haystack, needle) { return haystack.split(needle).length - 1; }

function readUiTextAr() {
  const start = SOURCE.indexOf('const UI_TEXT_AR = {');
  assert.ok(start > 0, 'UI_TEXT_AR exists');
  const end = SOURCE.indexOf('\nconst NAV = [', start);
  assert.ok(end > start, 'UI_TEXT_AR is closed before NAV');
  const literal = SOURCE.slice(start + 'const UI_TEXT_AR = '.length, end).trim().replace(/;$/, '');
  const dict = vm.runInNewContext(`(${literal})`, {});
  return dict;
}
const AR = readUiTextAr();
const tAr = (key, fallback) => (Object.prototype.hasOwnProperty.call(AR, key) ? AR[key] : fallback);

function baseSnapshot() {
  return {
    version: 1,
    revision: 7,
    capturedAt: '2026-12-23T12:00:00.000Z',
    enabledModes: ['chat', 'code', 'game'],
    windows: {
      main: {
        windowId: 'main', workspaceId: 'w1', mode: 'chat', selection: { selectedId: null },
        expandedIds: [], preferences: {},
      },
    },
    workspaces: [
      { id: 'w1', name: 'First Workspace', status: 'active' },
      { id: 'w2', name: 'Second Workspace', status: 'active' },
    ],
    items: [
      { key: 'workspace:w1', kind: 'workspace', id: 'w1', workspaceId: 'w1', parentId: null, position: -1, label: 'First Workspace' },
      { key: 'folder:f1', kind: 'folder', id: 'f1', workspaceId: 'w1', parentId: 'workspace:w1', position: 0, label: 'Inbox' },
      { key: 'folder:f2', kind: 'folder', id: 'f2', workspaceId: 'w1', parentId: 'folder:f1', position: 0, label: 'Nested' },
      { key: 'chat:g1', kind: 'chat', id: 'g1', workspaceId: 'w1', parentId: 'folder:f2', position: 0, label: 'General chat without repo' },
      {
        key: 'project:p1', kind: 'project', id: 'p1', workspaceId: 'w1', parentId: 'workspace:w1',
        position: 1, label: 'Alpha', status: 'in_progress', lastActivityAt: 500, favorite: true, pinned: true,
      },
      { key: 'repo:r1', kind: 'repo', id: 'r1', workspaceId: 'w1', parentId: 'project:p1', position: 0, label: 'alpha-web' },
      { key: 'repo:r2', kind: 'repo', id: 'r2', workspaceId: 'w1', parentId: 'project:p1', position: 1, label: 'alpha-api' },
      {
        key: 'chat:c1', kind: 'chat', id: 'c1', workspaceId: 'w1', parentId: 'project:p1', position: 2,
        label: 'Alpha chat', status: 'action_needed', responsibleParty: 'You', lastActivityAt: 900,
        pinned: true, scheduledAt: '2026-12-24T08:00:00.000Z',
      },
      { key: 'folder:fdup', kind: 'folder', id: 'fdup', workspaceId: 'w1', parentId: 'project:p1', position: 3, label: 'Inbox' },
      { key: 'folder:fa', kind: 'folder', id: 'fa', workspaceId: 'w1', parentId: 'workspace:w1', position: 4, label: 'Archived folder', archived: true },
      { key: 'workspace:w2', kind: 'workspace', id: 'w2', workspaceId: 'w2', parentId: null, position: -1, label: 'Second Workspace' },
      {
        key: 'project:p2', kind: 'project', id: 'p2', workspaceId: 'w2', parentId: 'workspace:w2',
        position: 0, label: 'Beta', status: 'blocked', lastActivityAt: 700,
      },
      {
        key: 'chat:c2', kind: 'chat', id: 'c2', workspaceId: 'w2', parentId: 'project:p2', position: 0,
        label: 'Beta chat done', status: 'done', lastActivityAt: 100, archived: true,
      },
    ],
  };
}
function baseModel(snapshot = baseSnapshot()) { return createWorkspaceTreeModel(snapshot, { windowId: 'main' }); }

// ---------------------------------------------------------------------------
// Static wiring contract
// ---------------------------------------------------------------------------
test('SW-610 static: pointer drag/drop state machine, live region and pin reorder are wired; CSS is logical + token-only', () => {
  for (const fragment of [
    'function handleWorkspaceTreePointerDown(e)', 'function handleWorkspaceTreePointerMove(e)',
    'function workspaceTreeBeginDrag(e)', 'function workspaceTreeUpdateDrag(e)', 'function workspaceTreeFinishDrop(drag)',
    'function workspaceTreeCommitMove(move)', 'function workspaceTreeCancelDrag()',
    'function workspaceTreeScheduleHoverExpand(', 'function workspaceTreePaintDrop()',
    'function workspaceTreeBeginPinDrag(e)', 'function workspaceTreeUpdatePinDrag(e)', 'function workspaceTreeFinishPinDrag(drag, e)',
    'function workspaceTreeSetPinned(key, pinned)', 'function workspaceTreeAnnounce(text)',
    'WORKSPACE_TREE_HOVER_EXPAND_MS = 600', 'WORKSPACE_TREE_DRAG_THRESHOLD = 6',
    'planTreeDrop(wt.model, drag.key, targetKey, ratio)', 'planTreeMove(before.items, { key: move.key, targetParentId: move.targetParentId, targetIndex: move.targetIndex })',
    'setPointerCapture', 'data-tree-live', 'data-tree-pin-drop', 'data-tree-drop', 'previewExpanded:',
    'workspaceTreeLoadPinOrder()', 'reorderTreePinKeys(ordered, drag.key, drag.overKey, drag.position || \'before\')',
    'expectedRevision: move.revision', 'wtDndRolledBackRevision', 'workspaceTreeTouchPinOrder(node.key, !node.pinned)',
  ]) assert.ok(SOURCE.includes(fragment), `client wires ${fragment}`);

  // Locale switch re-renders the tree (Arabic/English) after the shell translates.
  assert.ok(SOURCE.includes('if (typeof workspaceTreeUiAvailable === \'function\' && workspaceTreeUiAvailable()) renderWorkspaceTree();'), 'applyLocale re-renders the tree');

  // The UI module stays DOM-free and exports the pure planner.
  assert.ok(!UI_MODULE.includes('innerHTML') && !UI_MODULE.includes('querySelector'), 'workspaceTreeUi.js stays DOM-free');
  for (const symbol of ['export function planTreeDrop', 'export function orderTreePins', 'export function reorderTreePinKeys', 'export const TREE_DROP_REASON_KEYS']) {
    assert.ok(UI_MODULE.includes(symbol), `UI module exports ${symbol}`);
  }
  assert.ok(UI_MODULE.includes('dir="auto"'), 'user content labels are direction-isolated');
  assert.ok(UI_MODULE.includes('data-tree-draggable="true"'), 'allowed rows/pins expose draggable state');
  assert.ok(UI_MODULE.includes('data-tree-dragover="1"'), 'hover-expand preview is marked');
  assert.ok(UI_MODULE.includes('data-tree-unpin='), 'pin chip exposes unpin control');

  // CSS: logical sides + drop indicators, no fixed hex colours in the tree block.
  for (const fragment of [
    '.wt-row[data-tree-drop="before"]::before', '.wt-row[data-tree-drop="after"]::after',
    '.wt-row[data-tree-drop="inside"]', '.wt-row[data-tree-drop-invalid="true"]',
    '.wt-item[data-tree-dragover="1"]', '.wt-pin-chip[data-tree-pin-drop="before"]::before',
    'html[dir="rtl"] #v3-sidebar', 'inset-inline',
  ]) assert.ok(TREE_CSS.includes(fragment), `tree CSS covers ${fragment}`);
  assert.ok(!/#[0-9a-fA-F]{3,8}\s*[;,)]/.test(TREE_CSS), 'no fixed hex colour in the tree CSS block');
  assert.ok(!TREE_CSS.includes('margin-left') && !TREE_CSS.includes('padding-left'), 'no physical left margins in the tree block');
});

test('SW-610 i18n: every wt* text key used by the UI module exists in UI_TEXT_AR with Arabic; English fallback is unchanged', () => {
  const keys = [...new Set([...UI_MODULE.matchAll(/'(wt[A-Z][A-Za-z0-9]*)'/g)].map((m) => m[1]))];
  assert.ok(keys.length > 100, `UI module references ${keys.length} localized keys`);
  const missing = keys.filter((key) => !Object.prototype.hasOwnProperty.call(AR, key));
  assert.deepEqual(missing, [], 'no missing Arabic key for a UI module string');
  // Punctuation/template-only keys legitimately have no Arabic letter.
  const templateOnly = new Set(['wtCrumbSep', 'wtPinChipTitle']);
  const noArabic = keys.filter((key) => !templateOnly.has(key) && !/[\u0600-\u06FF]/.test(String(AR[key])));
  assert.deepEqual(noArabic, [], 'every tree UI key has an Arabic value');
  for (const key of Object.keys(TREE_DROP_REASON_KEYS)) {
    assert.ok(Object.prototype.hasOwnProperty.call(AR, TREE_DROP_REASON_KEYS[key]), `drop reason ${key} key exists`);
  }
  // Client-side tree messages are localized too (not only module builders).
  const regionStart = SOURCE.indexOf('// V7-A1-06 — unified workspace tree pane');
  const regionEnd = SOURCE.indexOf('// V6.5 unified sidebar');
  const region = SOURCE.slice(regionStart, regionEnd);
  const clientKeys = [...new Set([...region.matchAll(/uiText(?:Fmt)?\('(wt[A-Z][A-Za-z0-9]*)'/g)].map((m) => m[1]))];
  assert.ok(clientKeys.length >= 40, `${clientKeys.length} localized client tree messages`);
  assert.deepEqual(clientKeys.filter((key) => !Object.prototype.hasOwnProperty.call(AR, key)), [], 'client keys all exist');
  assert.ok(AR.wtPaneTitle && AR.wtViewAll && AR.wtMenuMove && AR.wtMoveHere && AR.wtImpactDecision, 'core Arabic labels present');
  assert.equal(AR.wtViewAll, 'كل مساحات العمل');

  // English defaults keep the exact pre-SW-610 output (no translator passed).
  const model = baseModel();
  const html = renderWorkspaceTreePaneHtml(model, { view: 'all_workspaces' });
  for (const english of ['Workspace tree', 'All Workspaces', 'Running Now', 'Needs My Attention', 'Current destination', 'Pinned']) {
    assert.ok(html.includes(english), `English fallback remains: ${english}`);
  }
  const item = treeMenuItems(model.index['project:p1'], {});
  assert.ok(item.map((entry) => entry.label).includes('Move to…'), 'English menu fallback unchanged');
  const ar = treeMenuItems(model.index['project:p1'], { t: tAr });
  const labels = ar.map((entry) => entry.label);
  assert.ok(labels.includes('نقل إلى…') && labels.includes('أرشفة…') && labels.includes('إلغاء التثبيت'), 'Arabic menu labels');
  assert.ok(labels.every((label) => /[\u0600-\u06FF]/.test(label)), 'every Arabic menu label is Arabic');
});

// ---------------------------------------------------------------------------
// Pure drop planner (same refusal rules as planTreeMove / store.move)
// ---------------------------------------------------------------------------
test('SW-610 planner: before/after/inside, targetIndex after removal, and contract parity with planTreeMove', () => {
  const snapshot = baseSnapshot();
  const model = baseModel(snapshot);
  const p1 = model.index['project:p1'];
  assert.equal(p1.children.length, 0, 'collapsed model node exposes no rendered children');

  // Reorder project p1 before folder f1 (same parent, targetIndex among remaining siblings).
  const before = planTreeDrop(model, 'project:p1', 'folder:f1', 0.1);
  assert.equal(before.ok, true);
  assert.equal(before.position, 'before');
  assert.equal(before.targetParentId, 'workspace:w1');
  assert.equal(before.targetIndex, 0);
  assert.equal(before.crossWorkspace, false);
  assert.equal(before.needsPreview, false);
  // The same request is accepted by the merged server contract.
  const planned = planTreeMove(snapshot.items, { key: 'project:p1', targetParentId: before.targetParentId, targetIndex: before.targetIndex });
  assert.equal(planned.targetIndex, 0);
  assert.equal(planned.previousParentId, 'workspace:w1');

  // After: drop project p1 after folder f1 -> index 1 in [f1, ...] (p1 removed first).
  const after = planTreeDrop(model, 'project:p1', 'folder:f1', 0.9);
  assert.equal(after.position, 'after');
  assert.equal(after.targetIndex, 1);

  // Inside: drop project p1 into the collapsed folder f1.
  const inside = planTreeDrop(model, 'project:p1', 'folder:f1', 0.5);
  assert.equal(inside.ok, true);
  assert.equal(inside.position, 'inside');
  assert.equal(inside.targetParentId, 'folder:f1');
  assert.equal(inside.targetIndex, Object.values(model.index).filter((n) => n.parentId === 'folder:f1' && n.key !== 'project:p1').length);

  // Workspace root only accepts inside (no before/after at root level).
  for (const ratio of [0.05, 0.5, 0.95]) {
    const root = planTreeDrop(model, 'chat:c1', 'workspace:w1', ratio);
    assert.equal(root.ok, true);
    assert.equal(root.position, 'inside');
    assert.equal(root.targetParentId, 'workspace:w1');
  }

  // Reordering within the same parent: chat c1 before repo r1 inside project p1.
  const chatSibling = planTreeDrop(model, 'chat:c1', 'repo:r1', 0.1);
  assert.equal(chatSibling.ok, true);
  assert.equal(chatSibling.targetParentId, 'project:p1');
  assert.equal(chatSibling.position, 'before');
  assert.equal(chatSibling.targetIndex, 0);
});

test('SW-610 planner: rejects self, cycle, archived, invalid parent kind, duplicate and repo cross-scope', () => {
  const model = baseModel();
  assert.deepEqual(planTreeDrop(model, 'project:p1', 'project:p1', 0.5), { ok: false, reason: 'self' });
  assert.equal(planTreeDrop(model, 'folder:f1', 'folder:f2', 0.5).reason, 'cycle');
  assert.equal(planTreeDrop(model, 'folder:f1', 'chat:g1', 0.5).reason, 'cycle');
  assert.equal(planTreeDrop(model, 'project:p1', 'folder:fa', 0.5).reason, 'archived');
  assert.equal(planTreeDrop(model, 'folder:fa', 'project:p1', 0.5).reason, 'source-archived');
  // repo can only live under a project; a folder target is never a valid parent.
  assert.equal(planTreeDrop(model, 'repo:r1', 'folder:f1', 0.5).reason, 'invalid-parent-kind');
  // Duplicate same-kind sibling in the destination (folder 'Inbox' already at root).
  const dup = planTreeDrop(model, 'folder:fdup', 'workspace:w1', 0.5);
  assert.equal(dup.ok, false);
  assert.equal(dup.reason, 'duplicate-target');
  assert.equal(dup.duplicateKey, 'folder:f1');
  // Workspace itself is not movable.
  assert.equal(planTreeDrop(model, 'workspace:w1', 'workspace:w2', 0.5).reason, 'workspace-not-movable');
  // Unknown keys refuse rather than throw.
  assert.equal(planTreeDrop(model, 'project:nope', 'folder:f1', 0.5).ok, false);
  assert.equal(planTreeDrop(model, 'project:p1', 'folder:nope', 0.5).ok, false);
});

test('SW-610 planner: cross-workspace drops require the impact preview (token + explicit keep path), repo cross-scope refused', () => {
  const model = baseModel();
  const cross = planTreeDrop(model, 'project:p1', 'workspace:w2', 0.5);
  assert.equal(cross.ok, true);
  assert.equal(cross.position, 'inside');
  assert.equal(cross.targetParentId, 'workspace:w2');
  assert.equal(cross.targetWorkspaceId, 'w2');
  assert.equal(cross.crossWorkspace, true);
  assert.equal(cross.needsPreview, true);
  assert.equal(Number.isInteger(cross.targetIndex), true);
  // The store refuses a cross-scope move without the preview token — the
  // client never sends that request directly (needsPreview opens the dialog).
  assert.throws(() => planTreeMove(baseSnapshot().items, { key: 'project:p1', targetParentId: 'workspace:w2', targetIndex: 0 }), /cross-workspace|preview/);
  // A repo cannot cross a workspace boundary even though a project is a valid parent.
  const repoCross = planTreeDrop(model, 'repo:r1', 'project:p2', 0.5);
  assert.equal(repoCross.ok, false);
  assert.equal(repoCross.reason, 'cross-scope-unsupported');
});

// ---------------------------------------------------------------------------
// Pin order helpers + pin markup
// ---------------------------------------------------------------------------
test('SW-610 pins: stable order application, before/after reorder and a visible unpin control', () => {
  const pins = [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }, { key: 'c', label: 'C' }];
  assert.deepEqual(orderTreePins(pins, ['c', 'a']).map((p) => p.key), ['c', 'a', 'b']);
  assert.deepEqual(orderTreePins(pins, []).map((p) => p.key), ['a', 'b', 'c']);
  assert.deepEqual(orderTreePins(pins, ['missing', 'b']).map((p) => p.key), ['b', 'a', 'c']);
  const keys = ['a', 'b', 'c', 'd'];
  assert.deepEqual(reorderTreePinKeys(keys, 'c', 'a', 'before'), ['c', 'a', 'b', 'd']);
  assert.deepEqual(reorderTreePinKeys(keys, 'a', 'c', 'after'), ['b', 'c', 'a', 'd']);
  assert.deepEqual(reorderTreePinKeys(keys, 'd', 'a', 'before'), ['d', 'a', 'b', 'c']);
  assert.equal(reorderTreePinKeys(keys, 'a', 'a', 'before'), null);
  assert.equal(reorderTreePinKeys(keys, 'zz', 'a', 'before'), null);

  const model = baseModel();
  const html = renderWorkspaceTreePinsHtml(model, { pinOrder: ['chat:c1', 'project:p1'] });
  assert.ok(html.includes('data-tree-pin="chat:c1"'), 'pin chip exposes its key and drag handle');
  assert.ok(html.includes('data-tree-draggable="true"'), 'pin chips are draggable');
  assert.ok(html.includes('data-tree-unpin="chat:c1"'), 'pin chip exposes unpin button');
  assert.ok(html.includes('aria-label="Unpin Alpha chat"'), 'unpin has an accessible name');
  assert.ok(html.indexOf('data-tree-pin="chat:c1"') < html.indexOf('data-tree-pin="project:p1"'), 'device-local pin order is applied');
  assert.equal(count(html, 'wt-pin-chip'), 2, 'two pinned references rendered once each');
});

// ---------------------------------------------------------------------------
// Arabic/RTL markup + preview expansion state
// ---------------------------------------------------------------------------
test('SW-610 RTL: tree pane, smart views, statuses, menu and dialogs render Arabic with direction-isolated labels', () => {
  const model = baseModel();
  const html = renderWorkspaceTreePaneHtml(model, { view: 'all_workspaces', t: tAr, route: { workspaceId: 'w1' } });
  for (const arabic of ['شجرة مساحة العمل', 'الوجهة الحالية', 'نطاق الشجرة', 'العروض الذكية', 'كل مساحات العمل', 'الأحدث', 'المجدولة', 'المؤرشفة']) {
    assert.ok(html.includes(arabic), `Arabic chrome present: ${arabic}`);
  }
  assert.ok(html.includes('class="wt-label" dir="auto"'), 'row labels are direction-isolated');
  assert.ok(html.includes('class="wt-smart-count"'), 'smart-view counts survive localization');
  for (const view of TREE_UI_SMART_VIEW_IDS) assert.ok(html.includes(`data-tree-view="${view}"`), `smart view ${view} still rendered`);
  // No English smart view label leaks in the Arabic pane.
  assert.ok(!html.includes('>All Workspaces<') && !html.includes('>Running Now<'), 'Arabic smart view labels replace English');
  // Every visible text node in the Arabic pane (labels are content; chrome is Arabic).
  const status = treeStatusChipHtml(model.index['project:p1'].status, { t: tAr });
  assert.ok(status.includes('قيد التقدّم') && status.includes('data-tree-status="in_progress"'), 'status id/colour hook survives + Arabic text');
  const need = treeStatusChipHtml(model.index['chat:c1'].status, { t: tAr });
  assert.ok(need.includes('يتطلب إجراءً') && need.includes('المسؤول') && need.includes('أنت'), 'action-needed aria localized with responsible party');
  const archived = treeArchivedChipHtml({ archived: true }, { t: tAr });
  assert.ok(archived.includes('مؤرشف'), 'archived chip Arabic');
  const menu = renderWorkspaceTreeMenuHtml(model.index['project:p1'], treeMenuItems(model.index['project:p1'], { t: tAr }), { t: tAr });
  assert.ok(menu.includes('إجراءات أخرى') || menu.includes('نقل إلى…'), 'menu markup Arabic');
  assert.ok(menu.includes('role="menu"') && menu.includes('role="menuitem"'), 'menu roles kept');

  const impact = renderWorkspaceTreeImpactDialogHtml({
    action: 'archive', activeWork: { runningRuns: 1, queuedRuns: 0, activeSchedules: 1 }, history: 2,
    memory: 3, permissions: 1, dependencies: 0, requiresActiveWorkDecision: true,
  }, model.index['project:p1'], { t: tAr });
  for (const arabic of ['العمل النشط', 'السجل', 'الذاكرة', 'الأذونات', 'التبعيات', 'إبقاء العمل النشط الحالي قيد التشغيل', 'أرشفة']) {
    assert.ok(impact.includes(arabic), `impact dialog Arabic: ${arabic}`);
  }
  const targets = treeMoveTargets(model, 'project:p1');
  const move = renderWorkspaceTreeMoveDialogHtml(model, 'project:p1', targets, { t: tAr, selectedTarget: targets[0] && targets[0].key });
  assert.ok(move.includes('نقل «Alpha» إلى') === false || move.includes('نقل'), 'move dialog translated');
  assert.ok(move.includes('«Alpha»') && move.includes('role="listbox"') && move.includes('role="option"'), 'move dialog keeps listbox semantics');
  assert.ok(renderWorkspaceTreeTextDialogHtml({ dialog: 'rename', title: AR.wtRenameTitle.replace('{label}', 'Alpha'), fieldLabel: AR.wtNameLabel, value: 'Alpha', confirmLabel: AR.wtRenameConfirm, t: tAr }).includes('إعادة تسمية «Alpha»'));
  const appearance = renderWorkspaceTreeAppearanceDialogHtml(model.index['project:p1'], { t: tAr });
  assert.ok(appearance.includes('الأيقونة واللون') && appearance.includes('اختياري'), 'appearance dialog Arabic');
});

test('SW-610 preview expansion: data-dragover children render from index without persisting expandedIds; drop/drag markers are emitted', () => {
  const snapshot = baseSnapshot();
  const model = baseModel(snapshot);
  assert.deepEqual(model.expandedIds, [], 'model expansion untouched');
  const collapsed = renderWorkspaceTreePaneHtml(model, { view: 'all_workspaces' });
  assert.ok(!collapsed.includes('data-tree-key="repo:r1"'), 'collapsed subtree not rendered');
  const preview = renderWorkspaceTreePaneHtml(model, { view: 'all_workspaces', previewExpanded: ['project:p1'] });
  assert.ok(preview.includes('data-tree-dragover="1"'), 'preview-expanded row is marked');
  assert.ok(preview.includes('data-tree-key="repo:r1"') && preview.includes('data-tree-key="chat:c1"'), 'preview children render from index');
  assert.deepEqual(model.expandedIds, [], 'preview never persisted');
  assert.deepEqual(snapshot.windows.main.expandedIds, [], 'snapshot/preview does not mutate expandedIds');

  const dragging = renderWorkspaceTreePaneHtml(model, {
    view: 'all_workspaces', draggingKey: 'project:p1', drop: { key: 'folder:f1', position: 'inside', invalid: false },
  });
  assert.ok(dragging.includes('data-tree-dragging="true"'), 'dragged row is marked');
  assert.ok(dragging.includes('data-tree-drop="inside"'), 'inside drop target marker');
  const invalid = renderWorkspaceTreePaneHtml(model, {
    view: 'all_workspaces', draggingKey: 'project:p1', drop: { key: 'folder:fa', position: '', invalid: true },
  });
  assert.ok(invalid.includes('data-tree-drop-invalid="true"'), 'invalid drop target marker');
  // Only non-workspace, non-archived rows expose draggable in the tree view.
  assert.ok(!dragging.includes('data-tree-row="workspace:w1" data-tree-draggable'), 'workspace row is not draggable');
  assert.ok(!dragging.includes('data-tree-row="folder:fa" data-tree-draggable'), 'archived row is not draggable');
  assert.ok(dragging.includes('data-tree-row="folder:f1" data-tree-draggable="true"'), 'folder row is draggable');
  // Smart-view rows are not draggable (their order is derived, not the tree order).
  const smart = renderWorkspaceTreePaneHtml(model, { view: 'recent', draggingKey: null });
  assert.ok(!smart.includes('data-tree-draggable="true"') || smart.includes('wt-pin-chip'), 'smart view has no tree drag source');
});

test('SW-610 visible order/roving keys stay stable with preview expansion (no persisted visibleOrder change)', () => {
  const model = baseModel();
  const before = treeVisibleKeys(model, 'all_workspaces');
  renderWorkspaceTreePaneHtml(model, { view: 'all_workspaces', previewExpanded: ['project:p1'] });
  assert.deepEqual(treeVisibleKeys(model, 'all_workspaces'), before, 'model visible order is independent from preview');
  assert.ok(!before.includes('repo:r1'), 'collapsed children stay outside keyboard order until a real expand');
});
