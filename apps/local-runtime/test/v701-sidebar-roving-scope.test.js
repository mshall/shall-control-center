// w701 — deterministic regression for the sidebar's two nested roving
// composites. The V6.5 sidebar navigation model and the V7 workspace tree each
// own exactly one tab stop; a generic #v3-sidebar [tabindex="0"] count mixes
// them. This test uses the real pure tree renderer, not a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSidebarModel } from '../src/sidebarModel.js';
import { createWorkspaceTreeModel } from '../src/workspaceTree.js';
import { renderWorkspaceTreePaneHtml } from '../src/workspaceTreeUi.js';

const ROUTE = Object.freeze({
  workspaceId: 'w1', experience: 'marketplace', projectId: 'p1', view: 'marketplace',
  conversationId: null, folderId: null,
});

function buttonTags(html) {
  return [...html.matchAll(/<button\b[^>]*>/g)].map((match) => match[0]);
}

test('w701 roving regression: marketplace sidebar has one model tab stop and the workspace tree keeps its own', () => {
  const sidebar = createSidebarModel({
    route: ROUTE,
    workspaces: [{ id: 'w1', name: 'Alpha' }],
    projects: [{ id: 'p1', workspaceId: 'w1', name: 'Alpha Project' }],
    conversations: [],
    account: { signedIn: true, name: 'Owner' },
  });
  const modelStops = [...sidebar.entries, ...sidebar.toggles].filter((target) => target.tabIndex === 0);
  assert.equal(modelStops.length, 1, 'the sidebar model has one explicit roving tab stop');
  assert.equal(modelStops[0].id, sidebar.rovingId);
  assert.equal(modelStops[0].id, 'mode:marketplace');

  const snapshot = {
    version: 1,
    revision: 1,
    capturedAt: '2026-12-25T00:00:00.000Z',
    workspaces: [{ id: 'w1', name: 'Alpha', status: 'active' }],
    items: [
      { kind: 'project', id: 'p1', workspaceId: 'w1', parentId: 'workspace:w1', label: 'Alpha Project', position: 1 },
      { kind: 'chat', id: 'c1', workspaceId: 'w1', parentId: 'project:p1', label: 'Alpha Chat', position: 1 },
    ],
    windows: { main: { windowId: 'main', view: 'all_workspaces', expandedIds: ['project:p1'] } },
  };
  const tree = createWorkspaceTreeModel(snapshot, { windowId: 'main' });
  const treeHtml = renderWorkspaceTreePaneHtml(tree, {
    view: 'all_workspaces',
    route: { workspaceId: 'w1', experience: 'marketplace', view: 'marketplace', projectId: 'p1' },
    activeKey: 'project:p1',
  });
  assert.ok(treeHtml.includes('data-tree-pane="1"'), 'the nested workspace tree pane is rendered inside the sidebar');
  const treeButtons = buttonTags(treeHtml);
  const rowTargets = treeButtons.filter((tag) => /\bdata-tree-row-target="/.test(tag));
  const treeStops = rowTargets.filter((tag) => /\btabindex="0"/.test(tag));
  assert.equal(rowTargets.length, 3, 'the workspace root, project and chat rows are all present');
  assert.equal(treeStops.length, 1, 'the workspace tree keeps exactly one roving tab stop');
  assert.ok(treeStops[0].includes('class="wt-label-btn"'), 'the stop is a real keyboard-reachable row control, not hidden/disabled');
  assert.ok(rowTargets.every((tag) => /\btabindex="(?:0|-1)"/.test(tag)), 'every tree row stays in the tree roving model');
  assert.ok(treeButtons.some((tag) => /class="wt-more"/.test(tag)), 'workspace tree secondary controls are still rendered');

  // Placing both real composites under one aside makes the old broad count 2;
  // the scoped selectors used by the client and the a11y matrix count 1 each.
  const sidebarButtons = sidebar.entries
    .map((entry) => `<button data-sidebar-roving="1" data-sidebar-id="${entry.id}" tabindex="${entry.tabIndex}"></button>`)
    .join('') + sidebar.toggles
    .map((toggle) => `<button data-sidebar-roving="1" data-sidebar-toggle="${toggle.id.replace(/^toggle:/, '')}" tabindex="${toggle.tabIndex}"></button>`)
    .join('');
  const combined = `<aside id="v3-sidebar">${sidebarButtons}${treeHtml}</aside>`;
  assert.equal((combined.match(/\btabindex="0"/g) || []).length, 2, 'a generic count mixes the two independent composites');
  const sidebarStops = combined.match(/<button[^>]*data-sidebar-roving="1"[^>]*tabindex="0"[^>]*>/g) || [];
  assert.equal(sidebarStops.length, 1, 'the scoped sidebar roving selector yields exactly one stop');
  assert.ok(sidebarStops[0].includes('data-sidebar-id="mode:marketplace"'));
  // The pane wrapper is a <section data-tree-pane>, so a real selector scopes
  // its descendant row targets; the rendered subtree still has exactly one.
  const paneStart = combined.indexOf('data-tree-pane="1"');
  assert.ok(paneStart > combined.indexOf('id="v3-sidebar"'));
  const paneStops = buttonTags(combined.slice(paneStart))
    .filter((tag) => /\bdata-tree-row-target="/.test(tag) && /\btabindex="0"/.test(tag));
  assert.equal(paneStops.length, 1, 'a tree-pane scoped selector also yields exactly one stop');
});
