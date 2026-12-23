// V7-A1-06 / SW-616 — regression tests for the SW-615 independent-validation
// findings: W615-F1 (equal-position ordering tie-break), W615-F2 (repo display
// vs canonical project ownership), W615-F3 (stale tree menu after dialog).
//
// Keychain-free, no test server / browser in this file: pure planner + model
// assertions and source gates. The opt-in live Chromium pointer regressions
// (before/after mixed repo+chat drops, refused repo reparent, menu-dialog
// Escape focus) live in v7-a1-06-workspace-tree-dnd-rtl-validation.test.js
// under SHALL_W615_WORKSPACE_TREE_DND_RTL=1.
// NO npm test, NO Keychain / SecureStore / credential test is imported or run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createWorkspaceTreeModel, planTreeMove, compareTreeItems } from '../src/workspaceTree.js';
import {
  planTreeDrop, treeMoveTargets, treeDisplayChildren, TREE_DROP_REASON_KEYS,
} from '../src/workspaceTreeUi.js';

const UI_SOURCE = readFileSync(new URL('../src/workspaceTreeUi.js', import.meta.url), 'utf8');
const MODEL_SOURCE = readFileSync(new URL('../src/workspaceTree.js', import.meta.url), 'utf8');
const CLIENT_SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const AR_START = CLIENT_SOURCE.indexOf('const UI_TEXT_AR = {');
const AR_END = CLIENT_SOURCE.indexOf('\nconst NAV = [', AR_START);
const AR_SOURCE = AR_START >= 0 && AR_END > AR_START ? CLIENT_SOURCE.slice(AR_START, AR_END) : '';

function mixedSnapshot() {
  return {
    version: 1,
    revision: 11,
    enabledModes: ['chat', 'code', 'game'],
    windows: {
      main: {
        windowId: 'main', workspaceId: 'w1', mode: 'chat', selection: { selectedId: null },
        expandedIds: ['project:pMix', 'project:pOther'], preferences: {},
      },
    },
    workspaces: [{ id: 'w1', name: 'Workspace One', status: 'active' }],
    items: [
      { key: 'workspace:w1', kind: 'workspace', id: 'w1', workspaceId: 'w1', parentId: null, position: -1, label: 'Workspace One' },
      { key: 'project:pMix', kind: 'project', id: 'pMix', workspaceId: 'w1', parentId: 'workspace:w1', position: 0, label: 'Mixed Project' },
      { key: 'project:pOther', kind: 'project', id: 'pOther', workspaceId: 'w1', parentId: 'workspace:w1', position: 1, label: 'Other Project' },
      // Canonical children carry per-kind default positions, so repo+chat ties are normal.
      { key: 'repo:r1', kind: 'repo', id: 'r1', workspaceId: 'w1', parentId: 'project:pMix', position: 0, label: 'alpha-api', projectId: 'pMix' },
      { key: 'chat:c1', kind: 'chat', id: 'c1', workspaceId: 'w1', parentId: 'project:pMix', position: 0, label: 'zeta chat', projectId: 'pMix' },
      { key: 'chat:c2', kind: 'chat', id: 'c2', workspaceId: 'w1', parentId: 'project:pMix', position: 1, label: 'beta chat', projectId: 'pMix' },
      { key: 'repo:r2', kind: 'repo', id: 'r2', workspaceId: 'w1', parentId: 'project:pMix', position: 1, label: 'gamma-api', projectId: 'pMix' },
      { key: 'repo:rOther', kind: 'repo', id: 'rOther', workspaceId: 'w1', parentId: 'project:pOther', position: 0, label: 'other-api', projectId: 'pOther' },
    ],
  };
}

function orderedChildren(planned, parentId) {
  return planned.items.filter((item) => item.parentId === parentId)
    .sort((a, b) => a.position - b.position).map((item) => item.key);
}

test('SW-616 W615-F1: model, drop indicator and planTreeMove share one (position,label,key) tie-break; before + after drops land where the indicator showed', () => {
  const snapshot = mixedSnapshot();
  const model = createWorkspaceTreeModel(snapshot, { windowId: 'main' });
  const pMix = model.index['project:pMix'];
  const expectedTieOrder = ['repo:r1', 'chat:c1', 'chat:c2', 'repo:r2'];
  assert.deepEqual(pMix.children.map((node) => node.key), expectedTieOrder, 'model sorts equal positions by label then key');

  // The exported comparator reproduces the model order for the same children.
  const sorted = pMix.children.slice().sort(compareTreeItems).map((node) => node.key);
  assert.deepEqual(sorted, expectedTieOrder, 'compareTreeItems is the shared order');
  assert.ok(compareTreeItems({ position: 0, label: 'same', key: 'a' }, { position: 0, label: 'same', key: 'b' }) < 0, 'key breaks label ties');
  assert.ok(compareTreeItems({ position: 0, label: 'alpha', key: 'z' }, { position: 0, label: 'beta', key: 'a' }) < 0, 'label breaks position ties');

  // Preview-expanded children (read from the index) use the same comparator.
  const collapsed = { ...pMix, expanded: false, children: [] };
  assert.deepEqual(treeDisplayChildren(model, collapsed).map((node) => node.key), expectedTieOrder, 'treeDisplayChildren mirrors model order');

  // BEFORE chat:c1 (zeta chat, position 0). In the visible order that slot is
  // right after repo:r1 (alpha-api) — the old key tie-break put the row after c1.
  const before = planTreeDrop(model, 'repo:r2', 'chat:c1', 0.1);
  assert.equal(before.ok, true);
  assert.equal(before.position, 'before');
  assert.equal(before.targetParentId, 'project:pMix');
  assert.equal(before.targetIndex, 1);
  const plannedBefore = planTreeMove(snapshot.items, { key: 'repo:r2', targetParentId: 'project:pMix', targetIndex: before.targetIndex });
  assert.deepEqual(orderedChildren(plannedBefore, 'project:pMix'), ['repo:r1', 'repo:r2', 'chat:c1', 'chat:c2'], 'before drop lands exactly before the target');
  const beforeOrder = orderedChildren(plannedBefore, 'project:pMix');
  assert.equal(beforeOrder.indexOf('repo:r2'), beforeOrder.indexOf('chat:c1') - 1, 'indicator "before" === moved index immediately before target');

  // AFTER chat:c1: visible result [r1, c1, r2, c2] — key tie-break used to give [r1, c1, ... after c2].
  const after = planTreeDrop(model, 'repo:r2', 'chat:c1', 0.9);
  assert.equal(after.ok, true);
  assert.equal(after.position, 'after');
  assert.equal(after.targetParentId, 'project:pMix');
  assert.equal(after.targetIndex, 2);
  const plannedAfter = planTreeMove(snapshot.items, { key: 'repo:r2', targetParentId: 'project:pMix', targetIndex: after.targetIndex });
  assert.deepEqual(orderedChildren(plannedAfter, 'project:pMix'), ['repo:r1', 'chat:c1', 'repo:r2', 'chat:c2'], 'after drop lands exactly after the target');
  const afterOrder = orderedChildren(plannedAfter, 'project:pMix');
  assert.equal(afterOrder.indexOf('repo:r2'), afterOrder.indexOf('chat:c1') + 1, 'indicator "after" === moved index immediately after target');

  // Regression guard against the old split: the planner's targetIndex is in
  // the visible (label-tie-broken) sibling order, not a key-sorted order.
  assert.ok(UI_SOURCE.includes('sort(compareTreeItems)'), 'planTreeDrop sorts siblings with the shared comparator');
  assert.ok(UI_SOURCE.includes("from './workspaceTree.js'"), 'UI imports the model comparator');
  assert.equal(UI_SOURCE.includes('function compareNodeOrder'), false, 'no second local tie-break remains in the UI planner');
  assert.ok(MODEL_SOURCE.includes('export function compareTreeItems'), 'the comparator is exported from the model');
});

test('SW-616 W615-F2: repos can only drop/reparent under their canonical projectId; Move dialog targets exclude foreign projects', () => {
  const snapshot = mixedSnapshot();
  const model = createWorkspaceTreeModel(snapshot, { windowId: 'main' });
  assert.equal(model.index['repo:r1'].projectId, 'pMix', 'repo node exposes its canonical project id');
  assert.equal(model.index['repo:rOther'].projectId, 'pOther');

  // Pointer planner: inside a foreign project, before/after a sibling in a
  // foreign project, and any non-project target are all refused.
  assert.deepEqual(planTreeDrop(model, 'repo:r1', 'project:pOther', 0.5), { ok: false, reason: 'repo-project-mismatch' });
  assert.deepEqual(planTreeDrop(model, 'repo:r1', 'repo:rOther', 0.1), { ok: false, reason: 'repo-project-mismatch' });
  assert.equal(planTreeDrop(model, 'repo:r1', 'repo:rOther', 0.9).reason, 'repo-project-mismatch');

  // Its canonical project (inside or reordering before/after siblings) is allowed.
  const insideOwn = planTreeDrop(model, 'repo:r1', 'project:pMix', 0.5);
  assert.equal(insideOwn.ok, true);
  assert.equal(insideOwn.targetParentId, 'project:pMix');
  assert.equal(insideOwn.position, 'inside');
  const beforeOwn = planTreeDrop(model, 'repo:r1', 'repo:r2', 0.1);
  assert.equal(beforeOwn.ok, true);
  assert.equal(beforeOwn.targetParentId, 'project:pMix');
  assert.equal(beforeOwn.position, 'before');

  // Server contract: planTreeMove refuses the same reparent with a 409 code.
  assert.throws(
    () => planTreeMove(snapshot.items, { key: 'repo:r1', targetParentId: 'project:pOther', targetIndex: 0 }),
    (error) => error && error.code === 'workspace-tree/repo-project-mismatch' && error.status === 409,
    'planTreeMove refuses repo -> foreign project',
  );
  assert.throws(
    () => planTreeMove(snapshot.items, { key: 'repo:r1', targetParentId: 'project:pOther' }),
    (error) => error && error.code === 'workspace-tree/repo-project-mismatch',
    'default append index is refused too',
  );
  const allowed = planTreeMove(snapshot.items, { key: 'repo:r1', targetParentId: 'project:pMix', targetIndex: 1 });
  assert.deepEqual(orderedChildren(allowed, 'project:pMix'), ['chat:c1', 'repo:r1', 'chat:c2', 'repo:r2'], 'canonical same-project reorder still plans');

  // Move-to dialog: only the canonical project is offered for a repo.
  assert.deepEqual(treeMoveTargets(model, 'repo:r1').map((target) => target.key), ['project:pMix'], 'no foreign project target for a repo');
  // Other kinds keep their existing destination lists.
  assert.ok(treeMoveTargets(model, 'chat:c1').some((target) => target.key === 'project:pOther'), 'chat targets unchanged');

  // Client contract: the new reason has an Arabic translation + English fallback,
  // the server code maps to it, and the UI module registers it.
  assert.equal(TREE_DROP_REASON_KEYS['repo-project-mismatch'], 'wtDndReasonRepoProject');
  assert.ok(AR_SOURCE.includes('wtDndReasonRepoProject:') && /wtDndReasonRepoProject: '[^']*[\u0600-\u06FF]/.test(AR_SOURCE), 'Arabic drop reason exists');
  assert.ok(CLIENT_SOURCE.includes("'repo-project-mismatch': 'wtDndReasonRepoProject'") || CLIENT_SOURCE.includes("case 'workspace-tree/repo-project-mismatch': return workspaceTreeDropReasonText('repo-project-mismatch')"), 'client maps the server refusal code');
  assert.ok(CLIENT_SOURCE.includes('workspace-tree/repo-project-mismatch'), 'client recognizes the server error code');
  assert.ok(CLIENT_SOURCE.includes('wtDndReasonRepoProject:'), 'client has an English fallback text');
});

test('SW-616 W615-F3: workspaceTreeMenuAction clears the menu DOM and restores the row before any dialog opens', () => {
  const start = CLIENT_SOURCE.indexOf('async function workspaceTreeMenuAction(actionId) {');
  const end = CLIENT_SOURCE.indexOf('\nasync function handleWorkspaceTreeClick', start);
  assert.ok(start > 0 && end > start, 'workspaceTreeMenuAction body found');
  const body = CLIENT_SOURCE.slice(start, end);
  const cleared = body.indexOf('wt.menuKey = null;');
  const render = body.indexOf('renderWorkspaceTree();', cleared);
  const focus = body.indexOf('workspaceTreeFocusRow(node.key);', cleared);
  const switched = body.indexOf('switch (actionId)', cleared);
  assert.ok(cleared > 0, 'menuKey is cleared first');
  assert.ok(render > cleared && render < switched, 'the menu DOM is re-rendered away before the action/dialog switch');
  assert.ok(focus > cleared && focus < switched, 'focus moves to the live row before a modal captures the opener');
  assert.ok(body.indexOf('workspaceTreeOpenMoveDialog', switched) > switched, 'Move dialog branch is reached after the render/focus');
});
