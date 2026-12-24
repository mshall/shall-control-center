// Independent audit of w664 bbe6e42095ee3f9a836fc5fe25d0d15ac13bb7a6 (base 11f90ecb),
// re-run on the w664 follow-up e047eec7248e2a06c893fe5504eae7b4f3f2a539 (w672 F2-F4 fixes).
//
// Scope: the owned workspace-tree model/UI/store/wiring sources + the committed
// static screenshot manifest and PNG bytes only. This file is additive; it does
// not edit product code, existing tests or docs. All fixtures are synthetic and
// in-memory (openStore(':memory:')): no server, browser, network, Keychain or spend.
//
// F2/F3/F4 were fixed in e047eec7; the assertions at the end of the UI test and
// the F3 probe now assert the FIXED behaviour (effective view/query roving with
// exactly one tab stop, and a code-point-safe 120 bound that keeps emoji whole).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { openStore, migrate } from '@shall/shall-store';
import {
  normalizeTreeWindow, normalizeTreeWindows, updateTreeWindow,
  normalizeTreeSearchQuery, normalizeTreeView, createWorkspaceTreeModel,
  searchWorkspaceTree,
} from '../src/workspaceTree.js';
import {
  treeMoveTargets, planTreeDrop, treeVisibleKeys, treeRovingKey,
  renderWorkspaceTreeBodyHtml, renderWorkspaceTreePaneHtml,
  workspaceTreeContext, workspaceTreeDestination,
} from '../src/workspaceTreeUi.js';
import { WorkspaceTreeStore } from '../src/workspaceTreeStore.js';
import { executeV7WorkspaceTreeOperation } from '../src/v7WorkspaceTreeWiring.js';

const NOW = '2026-12-24T09:45:00.000Z';
const FIXED_NOW = new Date(NOW);

function mainWindow(extra = {}) {
  return {
    windowId: 'pane-z', workspaceId: null, mode: 'chat',
    view: 'all_workspaces', searchQuery: '', selection: { selectedId: null },
    expandedIds: [], preferences: {}, ...extra,
  };
}

// Independent fixture (different labels/ids from the w664 test):
//   w1 Atlas Studio
//     folder:ＡＬＰＨＡ design (NFKC = "ALPHA design")
//       project:pAtlas Atlas Core
//         folder:fRelease Release notes
//           chat:cBuild Alpha Build Review (blocked, newest activity)
//         chat:cDone Atlas Done (done)
//         chat:cArchive Alpha archived plan (archived)
//     folder:fCafe Café notes
//       chat:gCafe Café Alpha notes (general chat, no project)
//       chat:gArabic مذكرة ألفا
//   w2 Boreal Ops
//     project:pOps Boreal Delivery (blocked)
//       chat:cOps Ops Alpha Build (blocked)
//     chat:gOps General Ops (general chat)
//   w3 Vault Archive (workspace status archived; all descendants inherit archive)
//     project:pVault Vault Legacy
//       chat:cVault Vault archived chat
function auditSnapshot(overrides = {}) {
  return {
    version: 1, revision: 23, capturedAt: NOW, windowId: 'pane-z',
    enabledModes: ['chat', 'code', 'game'],
    windows: { 'pane-z': mainWindow() },
    workspaces: [
      { id: 'w1', name: 'Atlas Studio', status: 'active' },
      { id: 'w2', name: 'Boreal Ops', status: 'active' },
      { id: 'w3', name: 'Vault Archive', status: 'archived' },
    ],
    items: [
      { key: 'folder:fDesign', kind: 'folder', id: 'fDesign', workspaceId: 'w1', parentId: 'workspace:w1', position: 0, label: 'ＡＬＰＨＡ design' },
      { key: 'project:pAtlas', kind: 'project', id: 'pAtlas', workspaceId: 'w1', parentId: 'folder:fDesign', position: 0, label: 'Atlas Core', projectId: 'pAtlas', status: 'in_progress', lastActivityAt: 300 },
      { key: 'folder:fRelease', kind: 'folder', id: 'fRelease', workspaceId: 'w1', parentId: 'project:pAtlas', position: 0, label: 'Release notes' },
      { key: 'chat:cBuild', kind: 'chat', id: 'cBuild', workspaceId: 'w1', parentId: 'folder:fRelease', position: 0, label: 'Alpha Build Review', projectId: 'pAtlas', status: 'blocked', responsibleParty: 'You', lastActivityAt: 900 },
      { key: 'chat:cDone', kind: 'chat', id: 'cDone', workspaceId: 'w1', parentId: 'project:pAtlas', position: 1, label: 'Atlas Done', projectId: 'pAtlas', status: 'done', lastActivityAt: 600 },
      { key: 'chat:cArchive', kind: 'chat', id: 'cArchive', workspaceId: 'w1', parentId: 'project:pAtlas', position: 2, label: 'Alpha archived plan', projectId: 'pAtlas', status: 'done', archived: true, lastActivityAt: 100 },
      { key: 'folder:fCafe', kind: 'folder', id: 'fCafe', workspaceId: 'w1', parentId: 'workspace:w1', position: 1, label: 'Café notes' },
      { key: 'chat:gCafe', kind: 'chat', id: 'gCafe', workspaceId: 'w1', parentId: 'folder:fCafe', position: 0, label: 'Café Alpha notes', lastActivityAt: 400 },
      { key: 'chat:gArabic', kind: 'chat', id: 'gArabic', workspaceId: 'w1', parentId: 'folder:fCafe', position: 1, label: 'مذكرة ألفا', lastActivityAt: 50 },
      { key: 'project:pOps', kind: 'project', id: 'pOps', workspaceId: 'w2', parentId: 'workspace:w2', position: 0, label: 'Boreal Delivery', projectId: 'pOps', status: 'blocked', lastActivityAt: 200 },
      { key: 'chat:cOps', kind: 'chat', id: 'cOps', workspaceId: 'w2', parentId: 'project:pOps', position: 0, label: 'Ops Alpha Build', projectId: 'pOps', status: 'blocked', lastActivityAt: 350 },
      { key: 'chat:gOps', kind: 'chat', id: 'gOps', workspaceId: 'w2', parentId: 'workspace:w2', position: 1, label: 'General Ops', lastActivityAt: 20 },
      { key: 'project:pVault', kind: 'project', id: 'pVault', workspaceId: 'w3', parentId: 'workspace:w3', position: 0, label: 'Vault Legacy', projectId: 'pVault', status: 'done' },
      { key: 'chat:cVault', kind: 'chat', id: 'cVault', workspaceId: 'w3', parentId: 'project:pVault', position: 0, label: 'Vault archived chat', projectId: 'pVault', status: 'done', lastActivityAt: 10 },
    ],
    ...overrides,
  };
}

function withWindow(snapshot, extra = {}) {
  return { ...snapshot, windows: { 'pane-z': mainWindow(extra) } };
}

function auditModel(snapshot = auditSnapshot(), options = {}) {
  return createWorkspaceTreeModel(snapshot, { windowId: 'pane-z', ...options });
}

function setupStore() {
  const db = openStore(':memory:');
  migrate(db);
  db.exec(`
    INSERT INTO tenants (id, slug, name) VALUES ('t-audit', 'audit', 'Audit Tenant');
    INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES
      ('u-audit', 't-audit', 'audit@example.invalid', 'Audit Owner', 'org_owner', 'active'),
      ('u-other', 't-audit', 'other@example.invalid', 'Other Owner', 'org_owner', 'active');
    INSERT INTO organizations (id, tenant_id, name) VALUES ('o-audit', 't-audit', 'Audit Org');
    INSERT INTO org_members (org_id, user_id, org_role) VALUES
      ('o-audit', 'u-audit', 'org_owner'), ('o-audit', 'u-other', 'org_owner');
    INSERT INTO workspaces (id, org_id, name, created_at) VALUES
      ('w1', 'o-audit', 'Atlas Studio', '2026-12-21T09:00:00.000Z'),
      ('w2', 'o-audit', 'Boreal Ops', '2026-12-21T09:01:00.000Z');
    INSERT INTO projects (id, workspace_id, name, kind, created_at) VALUES
      ('p1', 'w1', 'Atlas Core', 'greenfield', '2026-12-21T09:10:00.000Z'),
      ('p2', 'w2', 'Boreal Delivery', 'greenfield', '2026-12-21T09:11:00.000Z');
    INSERT INTO conversations (id, project_id, title, archived, created_at, updated_at) VALUES
      ('c1', 'p1', 'Alpha canonical chat', 0, '2026-12-21T09:20:00.000Z', '2026-12-22T10:00:00.000Z');
  `);
  return { db, store: new WorkspaceTreeStore(db, { now: () => FIXED_NOW }) };
}

// ---------------------------------------------------------------------------
// 1. Window state validation, per-window isolation, selection/expansion
// ---------------------------------------------------------------------------

test('audit — persisted view/search validation is strict, bounded, per-window and side-effect free', () => {
  const legacy = normalizeTreeWindow({ windowId: 'old' });
  assert.equal(legacy.view, 'all_workspaces');
  assert.equal(legacy.searchQuery, '');
  assert.equal(normalizeTreeView('tree'), 'all_workspaces');
  assert.equal(normalizeTreeView('not-a-view'), 'all_workspaces');
  assert.equal(normalizeTreeWindow({ windowId: 'old', view: 'bad', searchQuery: '  tabs\tand\nspaces  ' }).searchQuery, 'tabs and spaces');
  assert.equal(normalizeTreeSearchQuery('  a\u0000b\u001f c\u007f  '), 'a b c');
  assert.equal(normalizeTreeSearchQuery(null), '');
  assert.equal(normalizeTreeSearchQuery({ text: 'alpha' }), '');
  assert.equal(normalizeTreeSearchQuery('q'.repeat(300)).length, 120);

  const windows = normalizeTreeWindows({
    left: mainWindow({ windowId: 'left', workspaceId: 'w1', selection: { selectedId: 'chat:cBuild' }, expandedIds: ['project:pAtlas', 'folder:fRelease'] }),
    right: mainWindow({ windowId: 'right', mode: 'code', searchQuery: 'right only' }),
  });
  const beforeLeft = structuredClone(windows.left);
  const beforeRight = structuredClone(windows.right);
  const next = updateTreeWindow(windows, 'left', { view: 'blocked', searchQuery: '  ALPHA\n\t Build  ' });
  assert.equal(next.left.view, 'blocked');
  assert.equal(next.left.searchQuery, 'ALPHA Build');
  assert.equal(next.left.workspaceId, 'w1');
  assert.equal(next.left.mode, 'chat');
  assert.equal(next.left.selection.selectedId, 'chat:cBuild');
  assert.deepEqual(next.left.expandedIds, ['project:pAtlas', 'folder:fRelease']);
  assert.deepEqual(next.right, beforeRight);
  assert.deepEqual(windows.left, beforeLeft, 'immutable update never mutates its input');

  for (const bad of ['bogus', 'BLOCKED', 'blocked ', '', null, 7, [], {}, 'x'.repeat(5000)]) {
    assert.throws(() => updateTreeWindow(windows, 'left', { view: bad }),
      (error) => error.code === 'workspace-tree/invalid-view' && error.status === 400, `view ${JSON.stringify(bad)}`);
  }
  for (const bad of [42, true, [], { text: 'alpha' }, undefined]) {
    assert.throws(() => updateTreeWindow(windows, 'left', { searchQuery: bad }),
      (error) => error.code === 'workspace-tree/invalid-input' && error.status === 400, `query ${String(bad)}`);
  }

  const cleared = updateTreeWindow(next, 'left', { view: 'tree', searchQuery: null });
  assert.equal(cleared.left.view, 'all_workspaces');
  assert.equal(cleared.left.searchQuery, '');
  assert.equal(cleared.left.selection.selectedId, 'chat:cBuild');
  assert.deepEqual(cleared.left.expandedIds, ['project:pAtlas', 'folder:fRelease']);
});

// ---------------------------------------------------------------------------
// 2. Search: view + scope + archive + NFKC/case/Arabic + token AND + limits
// ---------------------------------------------------------------------------

test('audit — search is token AND, NFKC/case/Arabic aware, view/scope narrowed and archived only in Archived', () => {
  const base = auditModel(withWindow(auditSnapshot(), { selection: { selectedId: 'chat:cDone' }, expandedIds: ['folder:fDesign', 'project:pAtlas', 'folder:fRelease'] }));
  const queried = auditModel(withWindow(auditSnapshot(), { searchQuery: 'alpha', selection: { selectedId: 'chat:cDone' }, expandedIds: ['folder:fDesign', 'project:pAtlas', 'folder:fRelease'] }));
  assert.equal(queried.view, 'all_workspaces');
  assert.equal(queried.search.active, true);
  assert.equal(queried.search.view, 'all_workspaces');
  assert.equal(queried.search.scope, null);
  assert.deepEqual(queried.search.results.map((entry) => entry.key), ['folder:fDesign', 'chat:cBuild', 'chat:gCafe', 'chat:cOps']);
  assert.equal(queried.search.count, 4);
  assert.equal(queried.search.total, 4);
  assert.equal(queried.search.results.some((entry) => entry.kind === 'folder'), true,
    'All Workspaces search includes non-archived folder entries, matching the w664 fix and handoff');
  const rootHit = auditModel(withWindow(auditSnapshot(), { searchQuery: 'Atlas Studio' }));
  assert.deepEqual(rootHit.search.results.map((entry) => entry.key), ['workspace:w1']);
  assert.equal(rootHit.search.results[0].kind, 'workspace');
  assert.deepEqual(rootHit.search.results[0].breadcrumb.map((entry) => entry.key), ['workspace:w1']);
  assert.equal(queried.search.results.some((entry) => entry.key === 'chat:cArchive'), false);
  assert.equal(queried.search.results.some((entry) => entry.key === 'chat:cVault' || entry.key === 'project:pVault'), false);
  assert.equal(queried.search.results.every((entry) => entry.archived === false), true);
  const build = queried.search.results.find((entry) => entry.key === 'chat:cBuild');
  assert.deepEqual(build.breadcrumb.map((entry) => entry.key), ['workspace:w1', 'folder:fDesign', 'project:pAtlas', 'folder:fRelease', 'chat:cBuild']);
  assert.equal(build.projectId, 'pAtlas');

  // A bare query is derived state only: counts, smart views, selection, expansion and tree order do not move.
  assert.deepEqual(queried.selection, base.selection);
  assert.deepEqual(queried.expandedIds, base.expandedIds);
  assert.deepEqual(queried.visibleOrder, base.visibleOrder);
  assert.deepEqual(queried.smartViews, base.smartViews);
  assert.deepEqual(queried.counts, base.counts);
  assert.equal(Object.isFrozen(queried.search), true);

  // Token AND (case-insensitive), order-independent.
  const and = auditModel(withWindow(auditSnapshot(), { searchQuery: 'REVIEW alpha' }));
  assert.deepEqual(and.search.results.map((entry) => entry.key), ['chat:cBuild']);
  assert.equal(and.search.count, 1);
  const twoWords = auditModel(withWindow(auditSnapshot(), { searchQuery: 'alpha build' }));
  assert.deepEqual(twoWords.search.results.map((entry) => entry.key), ['chat:cBuild', 'chat:cOps']);

  // Case + NFKC + combining mark; fullwidth query matches the normalised label both ways.
  assert.deepEqual(auditModel(withWindow(auditSnapshot(), { searchQuery: 'ALPHA build' })).search.results.map((entry) => entry.key), ['chat:cBuild', 'chat:cOps']);
  assert.deepEqual(auditModel(withWindow(auditSnapshot(), { searchQuery: 'ＡＬＰＨＡ' })).search.results.map((entry) => entry.key),
    ['folder:fDesign', 'chat:cBuild', 'chat:gCafe', 'chat:cOps']);
  assert.deepEqual(auditModel(withWindow(auditSnapshot(), { searchQuery: 'CAFE\u0301 alpha' })).search.results.map((entry) => entry.key), ['chat:gCafe']);
  assert.deepEqual(auditModel(withWindow(auditSnapshot(), { searchQuery: 'ألفا' })).search.results.map((entry) => entry.key), ['chat:gArabic']);
  assert.equal(auditModel(withWindow(auditSnapshot(), { searchQuery: 'alpha\u0000build' })).search.results.length, 2, 'control chars become token separators');

  // Views: Blocked stays Blocked; Archived is the only view that surfaces archived nodes.
  const blocked = auditModel(withWindow(auditSnapshot(), { view: 'blocked', searchQuery: 'alpha' }));
  assert.deepEqual(blocked.search.results.map((entry) => entry.key), ['chat:cBuild', 'chat:cOps']);
  assert.equal(blocked.search.results.some((entry) => entry.key === 'folder:fDesign'), false);
  const archived = auditModel(withWindow(auditSnapshot(), { view: 'archived', searchQuery: 'alpha' }));
  assert.deepEqual(archived.search.results.map((entry) => entry.key), ['chat:cArchive']);
  assert.equal(archived.search.results[0].archived, true);
  const archivedVault = auditModel(withWindow(auditSnapshot(), { view: 'archived', searchQuery: 'vault' }));
  assert.deepEqual(archivedVault.search.results.map((entry) => entry.key), ['project:pVault', 'chat:cVault']);
  const archivedW1 = auditModel(withWindow(auditSnapshot(), { view: 'archived', searchQuery: 'alpha' }), { workspaceId: 'w1' });
  assert.deepEqual(archivedW1.search.results.map((entry) => entry.key), ['chat:cArchive']);
  const archivedW2 = auditModel(withWindow(auditSnapshot(), { view: 'archived', searchQuery: 'alpha' }), { workspaceId: 'w2' });
  assert.equal(archivedW2.search.count, 0, 'Archived + a scope that has no archived alpha work is empty');
  const archivedW3 = auditModel(withWindow(auditSnapshot(), { view: 'archived', searchQuery: 'vault' }), { workspaceId: 'w3' });
  assert.deepEqual(archivedW3.search.results.map((entry) => entry.key), ['project:pVault', 'chat:cVault']);
  assert.equal(archivedW3.search.scope, 'w3');
  assert.equal(auditModel(withWindow(auditSnapshot(), { searchQuery: 'vault' })).search.count, 0, 'inherited workspace/project archive never leaks into All Workspaces search');
  assert.equal(auditModel(withWindow(auditSnapshot(), { view: 'recent', searchQuery: 'alpha' })).search.results.some((entry) => entry.key === 'chat:cArchive'), false);
  assert.equal(auditModel(withWindow(auditSnapshot(), { view: 'blocked', searchQuery: 'Studio' })).search.count, 0, 'a workspace label is not a Blocked result');

  // Scope: search narrows to the window tree scope; Root scope still means every authorised workspace.
  const w1Scope = auditModel(withWindow(auditSnapshot(), { searchQuery: 'alpha' }), { workspaceId: 'w1' });
  assert.deepEqual(w1Scope.search.results.map((entry) => entry.key), ['folder:fDesign', 'chat:cBuild', 'chat:gCafe']);
  assert.equal(w1Scope.search.scope, 'w1');
  const w2Scope = auditModel(withWindow(auditSnapshot(), { searchQuery: 'alpha' }), { workspaceId: 'w2' });
  assert.deepEqual(w2Scope.search.results.map((entry) => entry.key), ['chat:cOps']);
  assert.equal(w2Scope.search.results.every((entry) => entry.workspaceId === 'w2'), true);
  const anyScope = auditModel(withWindow(auditSnapshot(), { searchQuery: 'alpha' }), { workspaceId: null });
  assert.equal(anyScope.search.count, 4);

  // Limits: count/total remain truthful and independent of the rendered slice; limits are clamped.
  const limited = searchWorkspaceTree(queried, 'alpha', { limit: 2 });
  assert.equal(limited.count, 4);
  assert.equal(limited.total, 4);
  assert.equal(limited.results.length, 2);
  assert.equal(limited.limit, 2);
  assert.equal(limited.truncated, true);
  assert.equal(limited.empty, false);
  assert.equal(searchWorkspaceTree(queried, 'alpha', { limit: 0 }).results.length, 1);
  assert.equal(searchWorkspaceTree(queried, 'alpha', { limit: -20 }).results.length, 1);
  assert.equal(searchWorkspaceTree(queried, 'alpha', { limit: 0 }).truncated, true);
  assert.equal(searchWorkspaceTree(queried, 'alpha', { limit: 9999 }).limit, 200);
  assert.equal(searchWorkspaceTree(queried, 'alpha', { limit: 9999 }).results.length, 4);
  assert.equal(searchWorkspaceTree(queried, 'alpha', { limit: Number.NaN }).limit, 50);
  const none = auditModel(withWindow(auditSnapshot(), { searchQuery: 'no-such-thing' }));
  assert.equal(none.search.active, true);
  assert.equal(none.search.empty, true);
  assert.equal(none.search.count, 0);
  const blank = auditModel(withWindow(auditSnapshot(), { searchQuery: '   \n  ' }));
  assert.equal(blank.search.active, false);
  assert.equal(blank.search.count, 0);
  const long = auditModel(withWindow(auditSnapshot(), { searchQuery: 'q'.repeat(9000) }));
  assert.equal(long.searchQuery.length, 120);
  assert.equal(long.search.query.length, 120);
  assert.equal(long.search.active, true);
});

// ---------------------------------------------------------------------------
// 3. UI: escaping, selected wrapper, roving and the two override defects
// ---------------------------------------------------------------------------

test('audit — search HTML escapes labels/breadcrumbs/query, highlights the flat wrapper and roves to the focus hit', () => {
  const model = auditModel(withWindow(auditSnapshot(), {
    searchQuery: 'alpha', selection: { selectedId: 'chat:cBuild' },
  }));
  const html = renderWorkspaceTreePaneHtml(model, { view: 'all_workspaces', focusKey: 'chat:gCafe' });
  assert.equal(html.includes('<script'), false);
  assert.ok(html.includes('data-tree-search="1"'));
  assert.ok(html.includes('maxlength="120"'));
  assert.ok(html.includes('data-tree-search-count="4"'));
  assert.equal(html.split('data-tree-search-hit="1"').length - 1, 4);
  assert.equal(html.split('data-tree-draggable="true"').length - 1, 0, 'flat search hits are not drag sources');
  assert.ok(html.includes('data-tree-status="blocked"'));
  assert.ok(html.includes('aria-label="Blocked"'));

  // The selected flat row now uses the pre-existing `.wt-selected > .wt-row` shape.
  assert.match(html, /<div class="wt-flat-item wt-selected" role="listitem" data-tree-key="chat:cBuild"[^>]*>\s*<div class="wt-row wt-flat-row" data-tree-row="chat:cBuild" data-tree-search-hit="1">/);
  assert.equal(/class="wt-row wt-flat-row wt-selected"/.test(html), false);
  const css = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
  assert.ok(css.includes('.wt-selected > .wt-row .wt-label'));

  // Roving: focusKey wins over selectedId, exactly one hit has tabindex=0.
  assert.equal(treeRovingKey(model, { view: 'all_workspaces', focusKey: 'chat:gCafe' }), 'chat:gCafe');
  assert.ok(html.includes('data-tree-open="chat:gCafe" data-tree-row-target="chat:gCafe" tabindex="0"'));
  const resultSection = html.slice(html.indexOf('data-tree-search-results="1"'));
  const tabs = [...resultSection.matchAll(/<button type="button" class="wt-label-btn" data-tree-open="([^"]+)"[^>]*tabindex="([^"]+)"/g)].map((match) => [match[1], match[2]]);
  assert.equal(tabs.length, 4);
  assert.deepEqual(tabs.filter(([, tabindex]) => tabindex === '0'), [['chat:gCafe', '0']]);
  assert.equal(tabs.filter(([, tabindex]) => tabindex === '-1').length, 3);
  assert.equal(treeVisibleKeys(model, 'all_workspaces').join(','), 'folder:fDesign,chat:cBuild,chat:gCafe,chat:cOps');

  // Malicious label + breadcrumb: raw markup never reaches the HTML; attribute and text escapes apply.
  const evil = auditSnapshot();
  evil.items = evil.items.map((item) => item.key === 'chat:cBuild'
    ? { ...item, label: `Alpha <img src=x onerror="pwn()"> & 'review'` }
    : item.key === 'folder:fRelease' ? { ...item, label: 'Notes <b>bold</b>' } : item);
  const evilModel = auditModel(withWindow(evil, { searchQuery: 'alpha review' }));
  const evilHtml = renderWorkspaceTreePaneHtml(evilModel, { view: 'all_workspaces' });
  assert.equal(evilHtml.includes('<img src=x'), false);
  assert.equal(evilHtml.includes('<b>bold</b>'), false);
  assert.ok(evilHtml.includes('&lt;img src=x onerror=&quot;pwn()&quot;&gt; &amp; &#39;review&#39;'));
  assert.ok(evilHtml.includes('Notes &lt;b&gt;bold&lt;/b&gt;'));

  // Malicious query: escaped in the value, summary, empty state and aria-label.
  const evilQuery = `"><img src=x onerror=pwn()> & '`;
  const queryHtml = renderWorkspaceTreePaneHtml(auditModel(), { view: 'all_workspaces', searchQuery: evilQuery });
  assert.equal(queryHtml.includes('<img src=x'), false);
  assert.ok(queryHtml.includes('&lt;img src=x onerror=pwn()&gt;'));
  assert.ok(queryHtml.includes('&amp;'));
  assert.ok(queryHtml.includes('data-tree-search-empty="1"'));
  assert.equal(queryHtml.includes('data-tree-search-results="1"'), false);

  // F2 FIXED (e047eec7): roving and flat-row tabindex follow the effective ui view+query,
  // not only the persisted model.search. Re-assert the original w672 reproductions.
  const overrideViewModel = auditModel(withWindow(auditSnapshot(), { searchQuery: 'done', selection: { selectedId: null } }));
  const overrideViewHtml = renderWorkspaceTreeBodyHtml(overrideViewModel, { view: 'recent' });
  const overrideViewTabs = [...overrideViewHtml.matchAll(/data-tree-open="([^"]+)"[^>]*tabindex="([^"]+)"/g)].map((match) => [match[1], match[2]]);
  assert.deepEqual(overrideViewTabs, [['chat:cDone', '0']]);
  assert.equal(treeRovingKey(overrideViewModel, { view: 'recent' }), 'chat:cDone',
    'roving now follows the rendered done-filtered effective view/query');
  assert.equal(overrideViewHtml.includes('data-tree-search-count="1"'), true);
  assert.deepEqual(treeVisibleKeys(overrideViewModel, 'recent', { searchQuery: 'done' }), ['chat:cDone']);
  const overrideQueryModel = auditModel();
  const overrideQueryHtml = renderWorkspaceTreeBodyHtml(overrideQueryModel, { view: 'all_workspaces', searchQuery: 'done' });
  const overrideQueryTabs = [...overrideQueryHtml.matchAll(/data-tree-open="([^"]+)"[^>]*tabindex="([^"]+)"/g)].map((match) => [match[1], match[2]]);
  assert.deepEqual(overrideQueryTabs, [['chat:cDone', '0']]);
  assert.deepEqual(treeVisibleKeys(overrideQueryModel, 'all_workspaces', { searchQuery: 'done' }), ['chat:cDone']);
  assert.deepEqual(treeVisibleKeys(overrideQueryModel, 'all_workspaces', 'done'), ['chat:cDone']);
  assert.equal(treeRovingKey(overrideQueryModel, { view: 'all_workspaces', searchQuery: 'done' }), 'chat:cDone');
  // There is exactly one roving tab stop, both on the override and on a normal smart list.
  assert.equal(overrideQueryTabs.filter(([, tabindex]) => tabindex === '0').length, 1);
  const plainSmartHtml = renderWorkspaceTreeBodyHtml(auditModel(), { view: 'recent' });
  const plainSmartTabs = [...plainSmartHtml.matchAll(/data-tree-open="([^"]+)"[^>]*tabindex="([^"]+)"/g)].map((match) => [match[1], match[2]]);
  assert.deepEqual(plainSmartTabs.filter(([, tabindex]) => tabindex === '0'), [['chat:cBuild', '0']],
    'flat smart-list rows carry the pane roving tab stop too');
  // An explicit empty override clears an active persisted query for the same view.
  assert.equal(treeVisibleKeys(overrideViewModel, 'recent', { searchQuery: '' }).includes('chat:cBuild'), true);
  assert.equal(treeRovingKey(overrideViewModel, { view: 'recent', searchQuery: '', selectedId: null }), 'chat:cBuild');
});

test('audit — F3 fixed: the 120 Unicode-code-point search bound keeps a boundary emoji whole', () => {
  const split = normalizeTreeSearchQuery('a'.repeat(119) + '😀');
  assert.equal(split, 'a'.repeat(119) + '😀');
  assert.equal(split.length, 121, '120 code points can be 121 UTF-16 code units');
  assert.equal(Array.from(split).length, 120);
  assert.equal(/[\uD800-\uDBFF]$/.test(split), false, 'no trailing unpaired high surrogate');
  assert.equal(split.isWellFormed(), true);
  assert.equal([...split].includes('😀'), true);
  const codePointBounded = normalizeTreeSearchQuery('a'.repeat(119) + '😀x');
  assert.equal(codePointBounded, split, 'the 121st code point (x) is dropped, not half the emoji');
  assert.equal(codePointBounded.isWellFormed(), true);
  assert.equal(normalizeTreeSearchQuery('x'.repeat(121)).length, 120);
});

// ---------------------------------------------------------------------------
// 4. Move safety: canonical chat refusal pre-token/no mutation vs general chat move
// ---------------------------------------------------------------------------

test('audit — canonical project chat cross-workspace move is refused 409 before token with byte-identical state; repo-free chat moves succeed', () => {
  const { db, store } = setupStore();
  let snap = store.readTree({ actorId: 'u-audit' });
  const created = store.createChat({
    actorId: 'u-audit', workspaceId: 'w1', title: 'Loose audit chat', parentId: 'workspace:w1', expectedRevision: snap.revision,
  });
  const generalKey = created.chat.key;
  assert.ok(generalKey.startsWith('chat:gchat_'));
  snap = store.readTree({ actorId: 'u-audit' });
  let model = createWorkspaceTreeModel(snap, { windowId: 'main' });
  assert.equal(model.index['chat:c1'].projectId, 'p1');
  assert.equal(model.index[generalKey].projectId, undefined);

  const canonicalTargets = treeMoveTargets(model, 'chat:c1');
  assert.deepEqual(canonicalTargets.filter((target) => target.crossWorkspace), []);
  assert.deepEqual(planTreeDrop(model, 'chat:c1', 'workspace:w2', 0.5), { ok: false, reason: 'cross-scope-unsupported' });
  assert.deepEqual(planTreeDrop(model, 'chat:c1', 'project:p2', 0.5), { ok: false, reason: 'cross-scope-unsupported' });
  const generalTargets = treeMoveTargets(model, generalKey);
  assert.ok(generalTargets.some((target) => target.key === 'workspace:w2' && target.crossWorkspace === true));
  assert.ok(generalTargets.some((target) => target.key === 'project:p2' && target.crossWorkspace === true));
  assert.equal(planTreeDrop(model, generalKey, 'workspace:w2', 0.5).ok, true);

  const rawState = () => db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get('workspace_tree_v1').value_json;
  const rawBefore = rawState();
  const windowsBefore = structuredClone(snap.windows);
  const conversationBefore = db.prepare('SELECT project_id FROM conversations WHERE id = ?').get('c1');

  // No token supplied: the canonical refusal must win over impact-acknowledgement-required.
  const noToken = executeV7WorkspaceTreeOperation(store, {
    operation: 'move', actorId: 'u-audit',
    body: { workspaceId: 'w1', key: 'chat:c1', targetParentId: 'workspace:w2', targetWorkspaceId: 'w2', expectedRevision: snap.revision },
  });
  assert.equal(noToken.status, 409);
  assert.equal(noToken.body.code, 'workspace-tree/cross-scope-unsupported');
  assert.equal(rawState(), rawBefore);
  assert.deepEqual(store.readTree({ actorId: 'u-audit' }).windows, windowsBefore);
  assert.deepEqual(db.prepare('SELECT project_id FROM conversations WHERE id = ?').get('c1'), conversationBefore);

  // Even a valid preview token + explicit keep cannot buy the impossible move.
  const canonicalPreview = store.previewImpact({ actorId: 'u-audit', workspaceId: 'w1', key: 'chat:c1', action: 'move', targetWorkspaceId: 'w2' });
  assert.match(canonicalPreview.token, /^[a-f0-9]{24}$/);
  const withToken = executeV7WorkspaceTreeOperation(store, {
    operation: 'move', actorId: 'u-audit',
    body: {
      workspaceId: 'w1', key: 'chat:c1', targetParentId: 'workspace:w2', targetWorkspaceId: 'w2',
      expectedRevision: snap.revision, impactToken: canonicalPreview.token, activeWork: { decision: 'keep' },
    },
  });
  assert.equal(withToken.status, 409);
  assert.equal(withToken.body.code, 'workspace-tree/cross-scope-unsupported');
  assert.equal(rawState(), rawBefore, 'refusal writes no audit, revision or overlay state');
  const afterRefusal = store.readTree({ actorId: 'u-audit' });
  assert.equal(afterRefusal.revision, snap.revision);
  assert.deepEqual(afterRefusal.windows, snap.windows);
  assert.equal(afterRefusal.index === undefined, true, 'snapshot stays the plain read contract');
  assert.equal(rawState().includes(generalKey), true, 'the separately created general chat survived untouched');

  // The same cross-workspace request for an overlay chat without a token gets the normal token refusal.
  const generalNoToken = executeV7WorkspaceTreeOperation(store, {
    operation: 'move', actorId: 'u-audit',
    body: { workspaceId: 'w1', key: generalKey, targetParentId: 'workspace:w2', targetWorkspaceId: 'w2', expectedRevision: snap.revision },
  });
  assert.equal(generalNoToken.status, 409);
  assert.equal(generalNoToken.body.code, 'workspace-tree/impact-acknowledgement-required');

  // A valid preview token moves the repo-free chat for real.
  const generalPreview = store.previewImpact({ actorId: 'u-audit', workspaceId: 'w1', key: generalKey, action: 'move', targetWorkspaceId: 'w2' });
  const movedGeneral = executeV7WorkspaceTreeOperation(store, {
    operation: 'move', actorId: 'u-audit',
    body: {
      workspaceId: 'w1', key: generalKey, targetParentId: 'workspace:w2', targetWorkspaceId: 'w2',
      expectedRevision: snap.revision, impactToken: generalPreview.token,
    },
  });
  assert.equal(movedGeneral.status, 200);
  assert.equal(movedGeneral.body.ok, true);
  assert.equal(movedGeneral.body.result.crossScope, true);
  assert.equal(movedGeneral.body.result.moved.workspaceId, 'w2');
  snap = store.readTree({ actorId: 'u-audit' });
  model = createWorkspaceTreeModel(snap, { windowId: 'main' });
  assert.equal(model.index[generalKey].workspaceId, 'w2');
  assert.equal(model.index[generalKey].parentId, 'workspace:w2');
  assert.equal(model.index[generalKey].projectId, undefined);
  assert.equal(model.index['chat:c1'].workspaceId, 'w1');
  assert.equal(db.prepare('SELECT project_id FROM conversations WHERE id = ?').get('c1').project_id, 'p1');
  const scopedSearch = createWorkspaceTreeModel({ ...snap, windows: { ...snap.windows, main: { ...snap.windows.main, searchQuery: 'loose' } } }, { windowId: 'main' });
  assert.deepEqual(scopedSearch.search.results.map((entry) => entry.key), [generalKey]);
  assert.deepEqual(scopedSearch.search.results[0].breadcrumb.map((entry) => entry.key), ['workspace:w2', generalKey]);

  // A repo-free overlay chat can also land under a destination project and keep that path.
  assert.equal(planTreeDrop(model, generalKey, 'project:p2', 0.5).ok, true);
  const movedUnderProject = store.move({
    actorId: 'u-audit', workspaceId: 'w2', key: generalKey, targetParentId: 'project:p2',
    targetWorkspaceId: 'w2', expectedRevision: snap.revision,
  });
  assert.equal(movedUnderProject.crossScope, false);
  assert.equal(movedUnderProject.moved.parentId, 'project:p2');
  snap = store.readTree({ actorId: 'u-audit' });
  model = createWorkspaceTreeModel(snap, { windowId: 'main' });
  assert.equal(model.index[generalKey].workspaceId, 'w2');
  assert.equal(model.index[generalKey].parentId, 'project:p2');
  assert.equal(model.index[generalKey].projectId, undefined);
  const route = { workspaceId: 'w2', projectId: 'p2', conversationId: generalKey.slice('chat:'.length) };
  const dest = workspaceTreeDestination(model, { ...route, view: 'chat', experience: 'chat' });
  assert.equal(dest.label, 'Boreal Ops › Boreal Delivery › Loose audit chat');
  assert.deepEqual(dest.path.map((entry) => entry.key), ['workspace:w2', 'project:p2', generalKey]);
  assert.equal(dest.sendable, true);

  // Same-workspace canonical chat move stays legal (new guard is scoped to crosses only).
  const folder = store.createFolder({
    actorId: 'u-audit', workspaceId: 'w1', name: 'Canonical review', parentId: 'workspace:w1', expectedRevision: snap.revision,
  });
  snap = store.readTree({ actorId: 'u-audit' });
  model = createWorkspaceTreeModel(snap, { windowId: 'main' });
  const sameScopePlan = planTreeDrop(model, 'chat:c1', folder.folder.key, 0.5);
  assert.equal(sameScopePlan.ok, true);
  assert.equal(sameScopePlan.crossWorkspace, false);
  const sameScopeMove = store.move({
    actorId: 'u-audit', workspaceId: 'w1', key: 'chat:c1', targetParentId: folder.folder.key,
    targetWorkspaceId: 'w1', expectedRevision: snap.revision,
  });
  assert.equal(sameScopeMove.crossScope, false);
  snap = store.readTree({ actorId: 'u-audit' });
  model = createWorkspaceTreeModel(snap, { windowId: 'main' });
  assert.equal(model.index['chat:c1'].workspaceId, 'w1');
  assert.equal(model.index['chat:c1'].parentId, folder.folder.key);
  assert.equal(model.index['chat:c1'].projectId, 'p1');
  assert.equal(db.prepare('SELECT project_id FROM conversations WHERE id = ?').get('c1').project_id, 'p1');

  // The pre-existing folder rule still refuses a folder that now contains a canonical chat.
  const folderPreview = store.previewImpact({ actorId: 'u-audit', workspaceId: 'w1', key: folder.folder.key, action: 'move', targetWorkspaceId: 'w2' });
  const rawBeforeFolderMove = rawState();
  const folderMove = executeV7WorkspaceTreeOperation(store, {
    operation: 'move', actorId: 'u-audit',
    body: {
      workspaceId: 'w1', key: folder.folder.key, targetParentId: 'workspace:w2', targetWorkspaceId: 'w2',
      expectedRevision: snap.revision, impactToken: folderPreview.token,
    },
  });
  assert.equal(folderMove.status, 409);
  assert.equal(folderMove.body.code, 'workspace-tree/cross-scope-unsupported');
  assert.equal(rawState(), rawBeforeFolderMove);
  assert.deepEqual(model.index['chat:c1'].parentId, folder.folder.key, 'the model before the refused folder move is unchanged');
});

// ---------------------------------------------------------------------------
// 5. Destination path across experience modes
// ---------------------------------------------------------------------------

test('audit — destination path shows the real nested workspace/folder/project/chat chain identically in Chat, Code and Game Studio', () => {
  const model = auditModel();
  const route = { workspaceId: 'w1', projectId: 'pAtlas', conversationId: 'cBuild' };
  const expectedKeys = ['workspace:w1', 'folder:fDesign', 'project:pAtlas', 'folder:fRelease', 'chat:cBuild'];
  const expectedLabel = 'Atlas Studio › ＡＬＰＨＡ design › Atlas Core › Release notes › Alpha Build Review';
  for (const experience of ['chat', 'code', 'game']) {
    const dest = workspaceTreeDestination(model, { ...route, view: experience, experience });
    assert.equal(dest.label, expectedLabel);
    assert.deepEqual(dest.path.map((entry) => entry.key), expectedKeys);
    assert.equal(dest.sendable, true);
    assert.equal(dest.reason, null);
    const context = workspaceTreeContext(model, { ...route, view: experience, experience });
    assert.deepEqual(context.path.map((entry) => entry.key), expectedKeys);
    assert.equal(context.key, 'chat:cBuild');
  }
  const projectOnly = workspaceTreeDestination(model, { workspaceId: 'w1', projectId: 'pAtlas', view: 'code', experience: 'code' });
  assert.equal(projectOnly.label, 'Atlas Studio › ＡＬＰＨＡ design › Atlas Core');
  const workspaceOnlyChat = workspaceTreeDestination(model, { workspaceId: 'w1', view: 'chat', experience: 'chat' });
  assert.equal(workspaceOnlyChat.label, 'Atlas Studio › New chat');
  assert.equal(workspaceOnlyChat.sendable, false);
  assert.ok(workspaceOnlyChat.reason);
  assert.equal(workspaceTreeDestination(model, { workspaceId: 'w1', view: 'game', experience: 'game' }).label, 'Atlas Studio');

  // Archived canonical chat: full path still truthful, but never sendable.
  const archived = workspaceTreeDestination(model, { workspaceId: 'w1', projectId: 'pAtlas', conversationId: 'cArchive', view: 'chat', experience: 'chat' });
  assert.equal(archived.archived, true);
  assert.equal(archived.sendable, false);
  assert.deepEqual(archived.path.map((entry) => entry.key), ['workspace:w1', 'folder:fDesign', 'project:pAtlas', 'chat:cArchive']);

  // A route naming another workspace must never borrow this workspace's folder labels.
  const mismatched = workspaceTreeDestination(model, { workspaceId: 'w2', projectId: 'pAtlas', conversationId: 'cBuild', view: 'chat', experience: 'chat' });
  assert.equal(mismatched.path.length, 0);
  assert.ok(mismatched.label.startsWith('Boreal Ops ›'));
  assert.equal(mismatched.label.includes('ＡＬＰＨＡ design'), false);
  assert.equal(mismatched.label.includes('Release notes'), false);

  // General chat under its folder also resolves by the chat node, independent of experience.
  const general = workspaceTreeDestination(model, { workspaceId: 'w1', projectId: 'pAtlas', conversationId: 'gCafe', view: 'code', experience: 'code' });
  assert.deepEqual(general.path.map((entry) => entry.key), ['workspace:w1', 'folder:fCafe', 'chat:gCafe']);
  assert.equal(general.label, 'Atlas Studio › Café notes › Café Alpha notes');
});

// ---------------------------------------------------------------------------
// 6. Wiring: persisted view/search, invalid values, spoofed fields
// ---------------------------------------------------------------------------

test('audit — windowState persists view/search per pane, rejects invalid types/lengths without state change, and ignores spoofed fields', () => {
  const { store } = setupStore();
  const before = store.readTree({ actorId: 'u-audit' });
  const saved = executeV7WorkspaceTreeOperation(store, {
    operation: 'windowState', actorId: 'u-audit',
    body: {
      windowId: 'pane-audit', expectedRevision: 0,
      actorId: 'u-other', ownerId: 'u-other',
      patch: {
        view: 'blocked', searchQuery: '  AtLaS\n\t Core  ', workspaceId: 'w1',
        selection: { selectedId: 'project:p1', actorId: 'u-other' },
        expandedIds: ['project:p1'],
        actorId: 'u-other', ownerId: 'u-other', enabledModes: ['game'], permissions: ['admin'],
        role: 'org_owner', windowRevision: 999, expectedRevision: 999, searchQueryActorId: 'u-other',
      },
    },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.ok, true);
  assert.equal(saved.body.result.window.view, 'blocked');
  assert.equal(saved.body.result.window.searchQuery, 'AtLaS Core');
  assert.equal(saved.body.result.window.workspaceId, 'w1');
  assert.deepEqual(saved.body.result.window.selection, { selectedId: 'project:p1' });
  assert.deepEqual(saved.body.result.window.expandedIds, ['project:p1']);
  for (const spoof of ['actorId', 'ownerId', 'enabledModes', 'permissions', 'role', 'windowRevision', 'expectedRevision', 'searchQueryActorId']) {
    assert.equal(Object.prototype.hasOwnProperty.call(saved.body.result.window, spoof), false, `spoof field ${spoof} was dropped`);
    assert.equal(Object.prototype.hasOwnProperty.call(saved.body.result.window.selection, spoof), false, `selection spoof ${spoof} was dropped`);
  }
  assert.deepEqual(saved.body.snapshot.enabledModes, before.enabledModes, 'window-state cannot change enabled modes');
  assert.equal(saved.body.result.windowRevision, 1);
  assert.equal(saved.body.snapshot.revision, before.revision, 'view/search persistence never bumps tree content revision');
  assert.equal(saved.body.snapshot.windows['pane-audit'].view, 'blocked');
  assert.equal(saved.body.snapshot.windows['pane-audit'].searchQuery, 'AtLaS Core');
  assert.equal(store.readTree({ actorId: 'u-other' }).windows['pane-audit'], undefined, 'body actor spoof does not write another owner');
  const afterSave = store.readTree({ actorId: 'u-audit' });
  assert.equal(afterSave.windowRevisions['pane-audit'], 1);

  // A second pane is independent.
  const second = executeV7WorkspaceTreeOperation(store, {
    operation: 'windowState', actorId: 'u-audit',
    body: { windowId: 'pane-two', expectedRevision: 0, patch: { view: 'archived', searchQuery: 'vault' } },
  });
  assert.equal(second.status, 200);
  assert.equal(second.body.snapshot.windows['pane-audit'].view, 'blocked');
  assert.equal(second.body.snapshot.windows['pane-audit'].searchQuery, 'AtLaS Core');
  assert.deepEqual(second.body.snapshot.windows['pane-audit'].selection, { selectedId: 'project:p1' });
  assert.deepEqual(second.body.snapshot.windows['pane-audit'].expandedIds, ['project:p1']);
  assert.equal(second.body.snapshot.windows['pane-two'].view, 'archived');
  assert.equal(second.body.snapshot.windows['pane-two'].searchQuery, 'vault');
  assert.deepEqual(second.body.snapshot.windowRevisions, { 'pane-audit': 1, 'pane-two': 1 });

  const settled = store.readTree({ actorId: 'u-audit' });
  const settledWindow = structuredClone(settled.windows['pane-audit']);
  const settledRevision = settled.windowRevisions['pane-audit'];
  const invalidViews = ['bogus', 'blocked ', 'BLOCKED', 'tree ', '', null, 7, [], {}, 'x'.repeat(5000)];
  for (const bad of invalidViews) {
    const rejected = executeV7WorkspaceTreeOperation(store, {
      operation: 'windowState', actorId: 'u-audit',
      body: { windowId: 'pane-audit', expectedRevision: settledRevision, patch: { view: bad, searchQuery: 'must-not-stick' } },
    });
    assert.equal(rejected.status, 400, `invalid view ${JSON.stringify(bad).slice(0, 40)}`);
    assert.equal(rejected.body.ok, false);
    assert.equal(rejected.body.code, 'workspace-tree/invalid-view');
    assert.deepEqual(store.readTree({ actorId: 'u-audit' }).windows['pane-audit'], settledWindow);
    assert.equal(store.readTree({ actorId: 'u-audit' }).windowRevisions['pane-audit'], settledRevision);
  }
  for (const bad of [42, true, [], { text: 'alpha' }]) {
    const rejected = executeV7WorkspaceTreeOperation(store, {
      operation: 'windowState', actorId: 'u-audit',
      body: { windowId: 'pane-audit', expectedRevision: settledRevision, patch: { searchQuery: bad } },
    });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.body.code, 'workspace-tree/invalid-input');
    assert.deepEqual(store.readTree({ actorId: 'u-audit' }).windows['pane-audit'], settledWindow);
    assert.equal(store.readTree({ actorId: 'u-audit' }).windowRevisions['pane-audit'], settledRevision);
  }
  // A stale window revision is still a 409 and never writes.
  const stale = executeV7WorkspaceTreeOperation(store, {
    operation: 'windowState', actorId: 'u-audit',
    body: { windowId: 'pane-audit', expectedRevision: 0, patch: { view: 'recent' } },
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, 'workspace-tree/window-revision-conflict');
  assert.deepEqual(store.readTree({ actorId: 'u-audit' }).windows['pane-audit'], settledWindow);

  // Long valid query is bounded; null clears; legacy 'tree' canonicalises. Selection/expansion survive.
  const longSaved = executeV7WorkspaceTreeOperation(store, {
    operation: 'windowState', actorId: 'u-audit',
    body: { windowId: 'pane-audit', expectedRevision: settledRevision, patch: { searchQuery: 'q'.repeat(9000) } },
  });
  assert.equal(longSaved.status, 200);
  assert.equal(longSaved.body.snapshot.windows['pane-audit'].searchQuery.length, 120);
  assert.equal(longSaved.body.snapshot.windows['pane-audit'].view, 'blocked');
  assert.deepEqual(longSaved.body.snapshot.windows['pane-audit'].selection, settledWindow.selection);
  assert.deepEqual(longSaved.body.snapshot.windows['pane-audit'].expandedIds, settledWindow.expandedIds);
  assert.equal(longSaved.body.result.windowRevision, settledRevision + 1);
  assert.equal(longSaved.body.snapshot.revision, before.revision);
  const cleared = executeV7WorkspaceTreeOperation(store, {
    operation: 'windowState', actorId: 'u-audit',
    body: { windowId: 'pane-audit', expectedRevision: settledRevision + 1, patch: { view: 'tree', searchQuery: null } },
  });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.snapshot.windows['pane-audit'].view, 'all_workspaces');
  assert.equal(cleared.body.snapshot.windows['pane-audit'].searchQuery, '');
  assert.deepEqual(cleared.body.snapshot.windows['pane-audit'].selection, settledWindow.selection);
  assert.deepEqual(cleared.body.snapshot.windows['pane-audit'].expandedIds, settledWindow.expandedIds);

  const currentModel = createWorkspaceTreeModel(cleared.body.snapshot, { windowId: 'pane-audit' });
  assert.equal(currentModel.view, 'all_workspaces');
  assert.equal(currentModel.searchQuery, '');
  assert.equal(currentModel.window.view, 'all_workspaces');
});

// ---------------------------------------------------------------------------
// 7. Committed screenshot evidence: all 8 files/hashes/dimensions; still static
// ---------------------------------------------------------------------------

test('audit — the 8 screenshot hashes and PNG dimensions match the manifest; the evidence remains static-fixture only and has no RTL/Arabic capture', () => {
  const manifestUrl = new URL('../../../reports/evidence/v10-ux-workspace-hierarchy-screenshots-2026-12-24.json', import.meta.url);
  const manifest = JSON.parse(readFileSync(manifestUrl, 'utf8'));
  assert.equal(manifest.screenshots.length, 8);
  assert.match(manifest.note, /not a live \/v3 application screenshot/i);
  assert.match(manifest.tooling, /file:\/\/ static fixture/i);
  assert.match(manifest.tooling, /no server\/network/i);
  assert.equal(manifest.screenshots.filter((entry) => entry.state === 'before').length, 4);
  assert.equal(manifest.screenshots.filter((entry) => entry.state === 'after').length, 4);
  const seen = new Set();
  let totalBytes = 0;
  for (const entry of manifest.screenshots) {
    assert.equal(seen.has(entry.file), false, `duplicate manifest file ${entry.file}`);
    seen.add(entry.file);
    assert.equal(/rtl|arab/i.test(`${entry.file} ${entry.device} ${entry.theme} ${entry.state}`), false);
    const bytes = readFileSync(new URL(`../../../${entry.file}`, import.meta.url));
    totalBytes += bytes.length;
    assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256, entry.file);
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(bytes.readUInt32BE(16), entry.width, `${entry.file} width`);
    assert.equal(bytes.readUInt32BE(20), entry.height, `${entry.file} height`);
    assert.equal(entry.overflow.scrollWidth, entry.overflow.innerWidth, entry.file);
    assert.equal(entry.overflow.bodyScrollWidth, entry.overflow.innerWidth, entry.file);
    assert.equal(entry.pageErrors, 0);
    assert.equal(entry.requests, 1);
  }
  assert.equal(seen.size, 8);
  assert.ok(totalBytes > 500_000);
  const names = [...seen];
  assert.deepEqual(names.filter((name) => name.includes('after-mobile')).sort(), [
    'reports/screenshots/v10-ux-workspace-hierarchy-after-mobile-dark.png',
    'reports/screenshots/v10-ux-workspace-hierarchy-after-mobile-light.png',
  ]);
  assert.equal(manifest.screenshots.find((entry) => entry.file.includes('after-mobile-light')).height, 942);
  assert.equal(manifest.screenshots.find((entry) => entry.file.includes('before-mobile-light')).height, 1062);
});
