// V7-A1-06 / SW-615 — INDEPENDENT validation of SW-610 workspace-tree
// pointer drag/drop + Arabic/RTL.
//
// No product source is modified by this file. Default (no env) runs only the
// keychain-free static/pure tests. Live tests are opt-in and use a disposable
// in-memory SQLite runtime, a dynamic loopback port and real headless Chromium.
// NO npm test, NO Keychain / SecureStore / credential test is imported or run.
//
//   SHALL_W615_WORKSPACE_TREE_DND_RTL=1 \
//   SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
//   node --test apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl-validation.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspaceTreeModel, planTreeMove } from '../src/workspaceTree.js';
// Namespace import (not named) so the same validation file can also be run as
// a negative control against the pre-w610 parent, where these exports do not exist.
import * as treeUiModule from '../src/workspaceTreeUi.js';
const { orderTreePins, planTreeDrop, reorderTreePinKeys, treeDisplayChildren } = treeUiModule;

const RUN = process.env.SHALL_W615_WORKSPACE_TREE_DND_RTL === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN ? loadPlaywright() : null;
const SKIP = !RUN
  ? 'opt-in live Chromium validation: set SHALL_W615_WORKSPACE_TREE_DND_RTL=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const ROOT = new URL('../../../', import.meta.url);
const UI_SOURCE = readFileSync(new URL('../src/workspaceTreeUi.js', import.meta.url), 'utf8');
const CLIENT_SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS_SOURCE = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const DOC_SOURCE = readFileSync(new URL('../../../docs/implementation/workstreams/v7-a1-06-workspace-tree-dnd-rtl.md', import.meta.url), 'utf8');
const EVIDENCE_SOURCE = readFileSync(new URL('../../../reports/evidence/w610-workspace-tree-dnd-rtl-2026-12-23.json', import.meta.url), 'utf8');

const SHOTS = Object.freeze({
  'w610-desktop-1440-ar-menu.png': { sha256: '383c336d7c8210036c6c03d6bb6c85e13773ad4dee10854ea5f0351d71938c52', width: 1440, height: 1200 },
  'w610-desktop-1440-ar.png': { sha256: '09fec7471c0bf3e4dfceaa5103c6ba04a8baf30487f49b1f955fbb7259e09704', width: 1440, height: 1200 },
  'w610-desktop-1440-cross-scope-impact-preview.png': { sha256: '5b06933c6ddaff90e4a892a0c2d56ffd2098815aa686e323495ba0175552ac05', width: 1440, height: 1200 },
  'w610-desktop-1440-drop-before.png': { sha256: '31d440b044d8b4295532b1c805634e5eec490e61ab364e9bb2baf71e9fb3d292', width: 1440, height: 1200 },
  'w610-desktop-1440-drop-inside-preview.png': { sha256: 'e7edb2455ddab6e65fc03d2cca24a813d09e86296ca6ce587341b4b6f1479c15', width: 1440, height: 1200 },
  'w610-desktop-1440-final.png': { sha256: 'fac3c6023a232634c01616f295c12f22d4743553ccdc37e53601d8cbf7e56242', width: 1440, height: 1200 },
  'w610-drawer-390-ar-move-dialog.png': { sha256: '783c8f880cad18aa30cb7b2c25ccce46bdd78af6fecce5d8e5212599cf59d2a6', width: 390, height: 844 },
  'w610-drawer-390-ar.png': { sha256: '684e2bc0f875cf0dbe9ef9e5c074a4f9e0d2c921cca365027d0ce1e8f7acedd6', width: 390, height: 844 },
  'w610-pin-reorder-indicator.png': { sha256: 'd41ac14c42ba8a84072c31a4e76ae1003949822bee7d1d618c2f90d83df86ea1', width: 1440, height: 1200 },
});

// ---------------------------------------------------------------------------
// Helpers for the opt-in Chromium tests
// ---------------------------------------------------------------------------
async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate, label = 'condition', tries = 140) {
  for (let i = 0; i < tries; i += 1) {
    let value;
    try { value = await predicate(); } catch { value = false; }
    if (value) return value;
    await sleep(60);
  }
  assert.fail(`timed out waiting for ${label}`);
}
async function waitRace(promise, ms, label) {
  const tick = sleep(ms).then(() => 'timeout');
  const outcome = await Promise.race([promise.then(() => 'ok'), tick]);
  assert.equal(outcome, 'ok', `timed out waiting for ${label}`);
}

async function startRuntime() {
  const { createApp } = await import('../src/app.js');
  const { serve } = await import('@hono/node-server');
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  const { app, db, bootstrap } = runtime;
  const dir = mkdtempSync(join(tmpdir(), 'shall-w615-tree-'));
  const port = await reserveLoopbackPort();
  const base = `http://127.0.0.1:${port}`;
  const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
  await once(server, 'listening');
  const call = async (method, path, body) => {
    const res = await app.request(`http://localhost${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  const snapshot = async (windowId = 'main') => {
    const res = await call('GET', `/api/v1/workspace-tree?windowId=${encodeURIComponent(windowId)}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.snapshot;
  };
  const revision = async () => (await snapshot('main')).revision;
  async function close() {
    try { await runtime.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started */ }
    try { db.close(); } catch { /* already closed */ }
    await new Promise((resolve) => server.close(resolve));
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
  return { runtime, app, db, bootstrap, base, call, snapshot, revision, close };
}

function itemByKey(snapshot, key) { return snapshot.items.find((item) => item.key === key) || null; }
function childKeys(snapshot, parentId) {
  return snapshot.items
    .filter((item) => item.parentId === parentId)
    .sort((a, b) => (a.position - b.position) || (String(a.key) < String(b.key) ? -1 : String(a.key) > String(b.key) ? 1 : 0))
    .map((item) => item.key);
}
function hasExpanded(snapshot, windowId, key) {
  return Boolean(snapshot.windows && snapshot.windows[windowId] && (snapshot.windows[windowId].expandedIds || []).includes(key));
}
function center(box) { return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; }

async function bringPairIntoView(page, sourceLocator, targetLocator) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await sourceLocator.scrollIntoViewIfNeeded({ timeout: 3000 });
      await targetLocator.scrollIntoViewIfNeeded({ timeout: 3000 });
      break;
    } catch (error) {
      if (attempt >= 3) throw error;
      await page.waitForTimeout(120);
    }
  }
  for (let i = 0; i < 6; i += 1) {
    const hb = await page.locator('#v3-workspace-tree-host').boundingBox();
    const sb = await sourceLocator.boundingBox();
    const tb = await targetLocator.boundingBox();
    if (!hb || !sb || !tb) return false;
    const inside = (b) => b.y >= hb.y - 1 && b.y + b.height <= hb.y + hb.height + 1;
    const safelyInside = (b) => b.y >= hb.y + 6 && b.y + b.height <= hb.y + hb.height - 6;
    if (inside(sb) && inside(tb) && safelyInside(sb) && safelyInside(tb)) return true;
    const cy = (sb.y + sb.height / 2 + tb.y + tb.height / 2) / 2;
    await page.evaluate((delta) => { document.querySelector('#v3-workspace-tree-host').scrollTop += delta; }, cy - (hb.y + hb.height / 2));
    await page.waitForTimeout(60);
  }
  return false;
}

async function beginPointerDrag(page, sourceLocator) {
  const box = await sourceLocator.boundingBox();
  assert.ok(box, 'drag source has a bounding box');
  const start = await center(box);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  // Cross the 6 px drag threshold and cancel the long-press timer.
  await page.mouse.move(start.x + 9, start.y + 4, { steps: 2 });
  return start;
}
async function moveToRow(page, rowLocator, ratio, steps = 12) {
  const box = await rowLocator.boundingBox();
  assert.ok(box, 'drop target row has a bounding box');
  const x = box.x + Math.min(Math.max(box.width * 0.4, 12), Math.max(12, box.width - 12));
  const y = box.y + box.height * ratio;
  await page.mouse.move(x, y, { steps });
  return { x, y, box };
}

function attachDiagnostics(page) {
  const pageErrors = [];
  const treeFailures = [];
  const moves = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && /workspace-tree|workspaceTree/i.test(message.text())) pageErrors.push(message.text());
  });
  page.on('response', (response) => {
    if (response.url().includes('/workspace-tree') && response.status() >= 400) treeFailures.push(`${response.status()} ${response.url()}`);
  });
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/workspace-tree/move')) moves.push(request.url());
  });
  return { pageErrors, treeFailures, moves };
}

async function openTreePage(ctx, { width = 1440, height = 1200, workspaceId }) {
  const browser = await playwright.chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  const diag = attachDiagnostics(page);
  await page.goto(`${ctx.base}/v3?workspaceId=${encodeURIComponent(workspaceId)}&experience=chat&view=chat`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#v3-workspace-tree-host [data-tree-pane="1"]', { state: 'visible', timeout: 30000 });
  await page.waitForSelector(`#v3-workspace-tree-host [data-tree-row="workspace:${workspaceId}"]`, { state: 'visible', timeout: 30000 });
  const windowId = await page.evaluate(() => sessionStorage.getItem('shall.v3.workspaceTree.windowId'));
  assert.ok(windowId, 'page window id exists');
  return { browser, context, page, diag, windowId };
}

async function visibleTreeKeys(page) {
  return page.$$eval('#v3-workspace-tree-host [data-tree-role="tree"] .wt-item[data-tree-key]', (els) => els.map((el) => el.dataset.treeKey));
}
async function focusTreeKey(page) {
  return page.evaluate(() => document.activeElement?.getAttribute('data-tree-open') || null);
}
async function liveText(page) {
  return page.locator('#v3-workspace-tree-host [data-tree-live]').textContent().catch(() => '');
}
async function makeWorkspace(ctx, name, organizationId) {
  const res = await ctx.call('POST', '/api/v1/workspaces', { name, organizationId });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.workspace.id;
}
async function makeProject(ctx, name, workspaceId) {
  const res = await ctx.call('POST', '/api/v1/projects', { name, workspaceId });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.project.id;
}
async function makeChat(ctx, projectId, title) {
  const res = await ctx.call('POST', '/api/v1/conversations', { projectId, title });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.id;
}
async function makeFolder(ctx, workspaceId, name, parentId) {
  const res = await ctx.call('POST', '/api/v1/workspace-tree/create-folder', {
    workspaceId, name, parentId, expectedRevision: await ctx.revision(),
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return String(res.body.result.folder.key).replace(/^folder:/, '');
}
async function makeGeneralChat(ctx, workspaceId, title, parentId) {
  const res = await ctx.call('POST', '/api/v1/workspace-tree/create-chat', {
    workspaceId, title, parentId, expectedRevision: await ctx.revision(),
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return String(res.body.result.chat.key).replace(/^chat:/, '');
}
async function archiveWithPreview(ctx, workspaceId, key) {
  const preview = await ctx.call('POST', '/api/v1/workspace-tree/preview', { workspaceId, key, action: 'archive' });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  const body = {
    workspaceId, key, expectedRevision: await ctx.revision(), impactToken: preview.body.preview.token,
  };
  if (preview.body.preview.requiresActiveWorkDecision) body.activeWork = { decision: 'keep' };
  const archived = await ctx.call('POST', '/api/v1/workspace-tree/archive', body);
  assert.equal(archived.status, 200, JSON.stringify(archived.body));
  return archived.body;
}

// ---------------------------------------------------------------------------
// 1. Static evidence / screenshot manifest / source-gate checks (always runs)
// ---------------------------------------------------------------------------
test('SW-615 static: 9 w610 screenshots match committed SHA-256 + PNG dimensions; evidence/doc manifest and DnD/RTL source gates line up', () => {
  const evidence = JSON.parse(EVIDENCE_SOURCE);
  assert.equal(evidence.task, 'SW-610 / V7-A1-06 / WORKSPACE-RICH P0 UX');
  assert.equal(evidence.changedFiles.includes('apps/local-runtime/src/v3-client.js'), true);

  const names = Object.keys(SHOTS).sort();
  const evidenceShots = evidence.screenshots.map((entry) => entry.split('/').pop()).sort();
  assert.deepEqual(evidenceShots, names, 'evidence manifest lists exactly the 9 committed screenshots');
  for (const name of names) {
    const bytes = readFileSync(new URL(`../../../reports/screenshots/${name}`, import.meta.url));
    assert.equal(bytes.subarray(1, 4).toString(), 'PNG', `${name} PNG signature`);
    assert.equal(bytes.readUInt32BE(16), SHOTS[name].width, `${name} width`);
    assert.equal(bytes.readUInt32BE(20), SHOTS[name].height, `${name} height`);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), SHOTS[name].sha256, `${name} sha256`);
    assert.ok(DOC_SOURCE.includes(name), `handoff doc references ${name}`);
  }
  assert.equal(names.filter((name) => name.includes('390')).length, 2, 'two 390x844 drawer screenshots');
  assert.equal(names.filter((name) => name.startsWith('w610-desktop-1440') || name === 'w610-pin-reorder-indicator.png').length, 7);

  // Source gates read directly from the merged w610 tree (independent of w610's own test).
  assert.ok(/export function planTreeDrop\(/.test(UI_SOURCE), 'pure drop planner exported');
  assert.ok(/export function treeDisplayChildren\(/.test(UI_SOURCE), 'preview children helper exported');
  assert.ok(/export function orderTreePins\(/.test(UI_SOURCE), 'pin order helper exported');
  assert.ok(UI_SOURCE.includes('data-tree-draggable="true"'), 'draggable row attribute');
  assert.ok(UI_SOURCE.includes('data-tree-dragging'), 'dragging row marker');
  assert.ok(UI_SOURCE.includes('data-tree-drop-invalid'), 'invalid drop marker');
  assert.ok(UI_SOURCE.includes('data-tree-dragover="1"'), 'hover-expand preview marker');
  assert.ok(UI_SOURCE.includes('data-tree-live="1"'), 'live-region node');
  assert.ok(/aria-live="polite"/.test(UI_SOURCE) && /aria-atomic="true"/.test(UI_SOURCE), 'live-region ARIA attrs');
  assert.ok(/data-tree-unpin=/.test(UI_SOURCE), 'explicit unpin button');

  assert.ok(CLIENT_SOURCE.includes('function workspaceTreeCommitMove('), 'optimistic move path');
  assert.ok(CLIENT_SOURCE.includes('wt.optimistic = before'), 'pre-drag snapshot kept for rollback');
  assert.ok(CLIENT_SOURCE.includes('planTreeMove(before.items'), 'optimistic move uses the server planner');
  assert.ok(CLIENT_SOURCE.includes('workspaceTreeSaveWindow({ expandedIds'), 'inside drop persists target expansion');
  assert.ok(/node\.kind === 'workspace' \|\| node\.archived\)\s*return;/.test(CLIENT_SOURCE), 'workspace/archived rows never start drag');
  assert.ok(CLIENT_SOURCE.includes("wt.view !== 'all_workspaces' && wt.view !== 'tree'"), 'flat smart lists are not drag sources');
  assert.ok(CLIENT_SOURCE.includes("case 'workspace-tree/revision-conflict'"), '409 conflict branch');
  assert.ok(CLIENT_SOURCE.includes('loadWorkspaceTree({ silent: true })'), 'conflict reloads fresh snapshot');
  assert.ok(CLIENT_SOURCE.includes('workspaceTreeAnnounce(message)'), 'rollback announcement');
  assert.ok(CLIENT_SOURCE.includes('focus({ preventScroll: true })'), 'focus restore without scroll jump');

  // Drop indicators are logical-side and token-only (no fixed hex colour in the DnD rules).
  const dndCss = CSS_SOURCE.split('\n').filter((line) => /data-tree-drop|data-tree-dragover|data-tree-dragging|data-tree-pin-drop/.test(line)).join('\n');
  for (const fragment of ['[data-tree-drop="before"]::before', '[data-tree-drop="after"]::after', 'inset-inline', 'data-tree-drop="inside"', 'data-tree-drop-invalid="true"', 'data-tree-dragover="1"']) {
    assert.ok(dndCss.includes(fragment), `CSS drop rule ${fragment}`);
  }
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(dndCss), false, 'DnD indicator rules use theme tokens only');
  assert.ok(/html\[dir="rtl"\] #v3-sidebar\s*\{\s*inset: 0 0 0 auto; transform: translateX\(101%\)/.test(CSS_SOURCE), 'RTL sidebar drawer mirrored to the right');
  assert.ok(/html\[dir="rtl"\] \.v3-app\.sidebar-open #v3-sidebar\s*\{\s*transform: translateX\(0\)/.test(CSS_SOURCE), 'RTL drawer opens back into view');

  // Handoff honesty: limits, screenshot manifest and the keychain stop are written down.
  for (const phrase of ['Keychain', 'No `npm test`', 'device-local', 'screen-reader', 'not merged']) {
    assert.ok(DOC_SOURCE.includes(phrase), `doc records limit: ${phrase}`);
  }
  assert.ok(EVIDENCE_SOURCE.includes('no npm test; no Keychain/SecureStore/credential suites'), 'evidence records the keychain stop');
});

// ---------------------------------------------------------------------------
// 2. Pure planner/refusal/preview/pin invariants (always runs, no DB/browser)
// ---------------------------------------------------------------------------
function baseSnapshot() {
  return {
    version: 1,
    revision: 21,
    capturedAt: '2026-12-23T12:00:00.000Z',
    enabledModes: ['chat', 'code', 'game'],
    windows: {
      main: {
        windowId: 'main', workspaceId: null, mode: 'chat', selection: { selectedId: null },
        expandedIds: [], preferences: {},
      },
    },
    workspaces: [
      { id: 'w1', name: 'Workspace One', status: 'active' },
      { id: 'w2', name: 'Workspace Two', status: 'active' },
    ],
    items: [
      { key: 'workspace:w1', kind: 'workspace', id: 'w1', workspaceId: 'w1', parentId: null, position: -1, label: 'Workspace One' },
      { key: 'workspace:w2', kind: 'workspace', id: 'w2', workspaceId: 'w2', parentId: null, position: -1, label: 'Workspace Two' },
      { key: 'project:pA', kind: 'project', id: 'pA', workspaceId: 'w1', parentId: 'workspace:w1', position: 1000, label: 'Alpha One' },
      { key: 'project:pB', kind: 'project', id: 'pB', workspaceId: 'w1', parentId: 'workspace:w1', position: 1001, label: 'Beta Two' },
      { key: 'project:pC', kind: 'project', id: 'pC', workspaceId: 'w1', parentId: 'workspace:w1', position: 1002, label: 'Gamma Three' },
      { key: 'project:pArch', kind: 'project', id: 'pArch', workspaceId: 'w1', parentId: 'workspace:w1', position: 1003, label: 'Old Work', archived: true },
      { key: 'folder:f', kind: 'folder', id: 'f', workspaceId: 'w1', parentId: 'workspace:w1', position: 1004, label: 'Inbox' },
      { key: 'folder:fChild', kind: 'folder', id: 'fChild', workspaceId: 'w1', parentId: 'folder:f', position: 0, label: 'Nested' },
      { key: 'chat:cNested', kind: 'chat', id: 'cNested', workspaceId: 'w1', parentId: 'folder:f', position: 1, label: 'Note' },
      { key: 'project:pNested', kind: 'project', id: 'pNested', workspaceId: 'w1', parentId: 'folder:f', position: 2, label: 'Nested Project' },
      { key: 'repo:rA1', kind: 'repo', id: 'rA1', workspaceId: 'w1', parentId: 'project:pA', position: 0, label: 'web' },
      { key: 'repo:rA2', kind: 'repo', id: 'rA2', workspaceId: 'w1', parentId: 'project:pA', position: 1, label: 'api' },
      { key: 'chat:cA', kind: 'chat', id: 'cA', workspaceId: 'w1', parentId: 'project:pA', position: 2, label: 'Alpha chat' },
      { key: 'repo:rB1', kind: 'repo', id: 'rB1', workspaceId: 'w1', parentId: 'project:pB', position: 0, label: 'web' },
      { key: 'folder:dupF', kind: 'folder', id: 'dupF', workspaceId: 'w1', parentId: 'project:pB', position: 1, label: 'Inbox' },
      { key: 'repo:rC1', kind: 'repo', id: 'rC1', workspaceId: 'w1', parentId: 'project:pC', position: 0, label: 'mobile' },
      { key: 'project:pW2', kind: 'project', id: 'pW2', workspaceId: 'w2', parentId: 'workspace:w2', position: 0, label: 'Across Workspace' },
    ],
  };
}

test('SW-615 pure: independent planTreeDrop refuses self/cycle/archived/invalid-kind/duplicate/workspace/repo-cross-scope and agrees with planTreeMove for inside + unique-position before/after', () => {
  const snapshot = baseSnapshot();
  const model = createWorkspaceTreeModel(snapshot, { windowId: 'main' });
  const rootOrder = model.index['workspace:w1'].children.map((node) => node.key);
  assert.deepEqual(rootOrder.slice(0, 4), ['project:pA', 'project:pB', 'project:pC', 'project:pArch']);

  // Unique-position project reorder, before and after: targetIndex is among the
  // destination siblings AFTER removing the moved node (server contract).
  const before = planTreeDrop(model, 'project:pC', 'project:pA', 0.1);
  assert.equal(before.ok, true);
  assert.equal(before.position, 'before');
  assert.equal(before.targetParentId, 'workspace:w1');
  assert.equal(before.targetIndex, 0);
  assert.equal(before.needsPreview, false);
  let planned = planTreeMove(snapshot.items, { key: 'project:pC', targetParentId: before.targetParentId, targetIndex: before.targetIndex });
  assert.equal(planned.targetIndex, 0);
  assert.deepEqual(planned.items.filter((i) => i.parentId === 'workspace:w1').sort((a, b) => a.position - b.position).map((i) => i.key).slice(0, 4),
    ['project:pC', 'project:pA', 'project:pB', 'project:pArch']);

  const after = planTreeDrop(model, 'project:pA', 'project:pC', 0.9);
  assert.equal(after.position, 'after');
  assert.equal(after.targetParentId, 'workspace:w1');
  assert.equal(after.targetIndex, 2, 'pB,pC then insert after pC => index 2');
  planned = planTreeMove(snapshot.items, { key: 'project:pA', targetParentId: after.targetParentId, targetIndex: after.targetIndex });
  assert.deepEqual(planned.items.filter((i) => i.parentId === 'workspace:w1').sort((a, b) => a.position - b.position).map((i) => i.key).slice(0, 4),
    ['project:pB', 'project:pC', 'project:pA', 'project:pArch']);

  // Ratio boundaries: 0.25 is NOT inside (strict > 0.25) for an allowed parent; 0.75 is NOT inside either.
  assert.equal(planTreeDrop(model, 'project:pC', 'folder:f', 0.25).position, 'before');
  assert.equal(planTreeDrop(model, 'project:pC', 'folder:f', 0.75).position, 'after');
  assert.equal(planTreeDrop(model, 'project:pC', 'folder:f', 0.26).position, 'inside');

  // Inside folder => appended after its current children (source removed first).
  const insideFolder = planTreeDrop(model, 'project:pC', 'folder:f', 0.5);
  assert.equal(insideFolder.ok, true);
  assert.equal(insideFolder.position, 'inside');
  assert.equal(insideFolder.targetParentId, 'folder:f');
  assert.equal(insideFolder.targetIndex, 3);
  planned = planTreeMove(snapshot.items, { key: 'project:pC', targetParentId: 'folder:f', targetIndex: insideFolder.targetIndex });
  assert.equal(planned.items.find((i) => i.key === 'project:pC').parentId, 'folder:f');

  // Workspace roots accept inside at ANY ratio (no before/after line at root).
  for (const ratio of [0.01, 0.5, 0.99]) {
    const root = planTreeDrop(model, 'project:pA', 'workspace:w1', ratio);
    assert.equal(root.ok, true);
    assert.equal(root.position, 'inside');
    assert.equal(root.targetParentId, 'workspace:w1');
    assert.equal(root.targetIndex, 4, 'pB,pC,pArch,f remain => append index 4');
  }

  // Chat/repo drag sources and their parent-kind rules.
  const chatInside = planTreeDrop(model, 'chat:cNested', 'project:pB', 0.5);
  assert.equal(chatInside.ok, true);
  assert.equal(chatInside.position, 'inside');
  assert.equal(chatInside.targetParentId, 'project:pB');
  assert.equal(chatInside.targetIndex, 2); // rB1, dupF
  const repoBefore = planTreeDrop(model, 'repo:rA2', 'repo:rA1', 0.1);
  assert.equal(repoBefore.ok, true);
  assert.equal(repoBefore.targetParentId, 'project:pA');
  assert.equal(repoBefore.targetIndex, 0);
  planned = planTreeMove(snapshot.items, { key: 'repo:rA2', targetParentId: 'project:pA', targetIndex: 0 });
  assert.deepEqual(planned.items.filter((i) => i.parentId === 'project:pA').sort((a, b) => a.position - b.position).map((i) => i.key),
    ['repo:rA2', 'repo:rA1', 'chat:cA']);
  const repoInside = planTreeDrop(model, 'repo:rA2', 'project:pA', 0.5);
  assert.equal(repoInside.ok, true);
  assert.equal(repoInside.position, 'inside');
  assert.equal(repoInside.targetIndex, 2); // rA1, cA

  // Refusals: self, descendant cycle, archived source/target, invalid parent kind,
  // duplicate sibling (case-insensitive), workspace root, repo crossing a scope.
  assert.deepEqual(planTreeDrop(model, 'project:pA', 'project:pA', 0.5), { ok: false, reason: 'self' });
  assert.equal(planTreeDrop(model, 'folder:f', 'folder:fChild', 0.5).reason, 'cycle');
  assert.equal(planTreeDrop(model, 'project:pArch', 'project:pB', 0.5).reason, 'source-archived');
  assert.equal(planTreeDrop(model, 'project:pB', 'project:pArch', 0.5).reason, 'archived');
  assert.equal(planTreeDrop(model, 'project:pA', 'repo:rB1', 0.5).reason, 'invalid-parent-kind');
  assert.equal(planTreeDrop(model, 'repo:rA1', 'folder:f', 0.5).reason, 'invalid-parent-kind');
  const dup = planTreeDrop(model, 'folder:f', 'project:pB', 0.5);
  assert.equal(dup.ok, false);
  assert.equal(dup.reason, 'duplicate-target');
  assert.equal(dup.duplicateKey, 'folder:dupF');
  assert.equal(planTreeDrop(model, 'workspace:w1', 'project:pB', 0.5).reason, 'workspace-not-movable');
  assert.equal(planTreeDrop(model, 'project:nope', 'folder:f', 0.5).reason, 'source-missing');
  assert.equal(planTreeDrop(model, 'project:pA', 'folder:nope', 0.5).reason, 'target-missing');
  assert.equal(planTreeDrop(model, 'repo:rA1', 'project:pW2', 0.5).reason, 'cross-scope-unsupported');

  // Cross-workspace project/folder drops are allowed by the planner but NEED the preview.
  const cross = planTreeDrop(model, 'project:pA', 'project:pW2', 0.5);
  assert.equal(cross.ok, true);
  assert.equal(cross.crossWorkspace, true);
  assert.equal(cross.needsPreview, true);
  assert.equal(cross.targetParentId, 'workspace:w2');
  assert.equal(planTreeDrop(model, 'folder:f', 'workspace:w2', 0.5).needsPreview, true);

  // The planner is pure: the frozen model's expansion is untouched.
  assert.deepEqual(model.expandedIds, []);
  assert.throws(() => planTreeMove(snapshot.items, { key: 'project:pA', targetParentId: 'workspace:w2' }), /cross-workspace|preview/);

  // Preview-expanded children come from the index (the model never exposes
  // collapsed children), without changing expandedIds or the model.
  const fNode = model.index['folder:f'];
  assert.equal(fNode.expanded, false);
  assert.deepEqual(fNode.children, []);
  assert.deepEqual(treeDisplayChildren(model, fNode).map((n) => n.key), ['folder:fChild', 'chat:cNested', 'project:pNested']);
  assert.deepEqual(model.expandedIds, []);

  // Device-local pin ordering is stable, drops unknown/duplicate keys, and
  // before/after reorder is pure.
  const pins = [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }, { key: 'c', label: 'C' }];
  assert.deepEqual(orderTreePins(pins, ['c', 'a']).map((p) => p.key), ['c', 'a', 'b']);
  assert.deepEqual(orderTreePins(pins, ['c', 'x', 'c']).map((p) => p.key), ['c', 'a', 'b']);
  assert.deepEqual(orderTreePins(pins, []).map((p) => p.key), ['a', 'b', 'c']);
  assert.deepEqual(reorderTreePinKeys(['a', 'b', 'c'], 'c', 'a', 'before'), ['c', 'a', 'b']);
  assert.deepEqual(reorderTreePinKeys(['a', 'b', 'c'], 'a', 'c', 'after'), ['b', 'c', 'a']);
  assert.equal(reorderTreePinKeys(['a', 'b'], 'a', 'x', 'before'), null);
  assert.equal(reorderTreePinKeys(['a', 'b'], 'x', 'a', 'before'), null);
});

test('SW-616 fix W615-F1: equal-position repo/chat siblings honour the before/after indicator via the shared comparator', () => {
  // Real canonical children carry per-kind default positions: a project's repos
  // and chats BOTH start at position 0. Model, drop planner and planTreeMove
  // now all sort ties by (position, label, key).
  const snapshot = {
    version: 1, revision: 1, enabledModes: ['chat'],
    windows: { main: { windowId: 'main', workspaceId: 'w', mode: 'chat', selection: { selectedId: null }, expandedIds: ['project:p'], preferences: {} } },
    workspaces: [{ id: 'w', name: 'W', status: 'active' }],
    items: [
      { key: 'workspace:w', kind: 'workspace', id: 'w', workspaceId: 'w', parentId: null, position: -1, label: 'W' },
      { key: 'project:p', kind: 'project', id: 'p', workspaceId: 'w', parentId: 'workspace:w', position: 0, label: 'P' },
      { key: 'repo:r1', kind: 'repo', id: 'r1', workspaceId: 'w', parentId: 'project:p', position: 0, label: 'alpha-api', projectId: 'p' },
      { key: 'chat:c1', kind: 'chat', id: 'c1', workspaceId: 'w', parentId: 'project:p', position: 0, label: 'zeta chat' },
      { key: 'chat:c2', kind: 'chat', id: 'c2', workspaceId: 'w', parentId: 'project:p', position: 1, label: 'beta chat' },
      { key: 'repo:r2', kind: 'repo', id: 'r2', workspaceId: 'w', parentId: 'project:p', position: 1, label: 'gamma-api', projectId: 'p' },
    ],
  };
  const model = createWorkspaceTreeModel(snapshot, { windowId: 'main' });
  assert.deepEqual(model.index['project:p'].children.map((n) => n.key), ['repo:r1', 'chat:c1', 'chat:c2', 'repo:r2']);

  const drop = planTreeDrop(model, 'repo:r2', 'chat:c1', 0.1);
  assert.equal(drop.ok, true);
  assert.equal(drop.position, 'before');
  assert.equal(drop.targetIndex, 1);

  const planned = planTreeMove(snapshot.items, { key: 'repo:r2', targetParentId: 'project:p', targetIndex: drop.targetIndex });
  const actual = planned.items.filter((i) => i.parentId === 'project:p').sort((a, b) => a.position - b.position).map((i) => i.key);
  // The "before zeta chat" line promises [alpha-api, gamma-api, zeta chat, beta chat].
  assert.deepEqual(actual, ['repo:r1', 'repo:r2', 'chat:c1', 'chat:c2']);

  // Dropping the same repo AFTER the same target must land right below it in
  // the indicator's order: [alpha-api, zeta chat, gamma-api, beta chat].
  const dropAfter = planTreeDrop(model, 'repo:r2', 'chat:c1', 0.9);
  assert.equal(dropAfter.ok, true);
  assert.equal(dropAfter.position, 'after');
  assert.equal(dropAfter.targetIndex, 2);
  const plannedAfter = planTreeMove(snapshot.items, { key: 'repo:r2', targetParentId: 'project:p', targetIndex: dropAfter.targetIndex });
  const actualAfter = plannedAfter.items.filter((i) => i.parentId === 'project:p').sort((a, b) => a.position - b.position).map((i) => i.key);
  assert.deepEqual(actualAfter, ['repo:r1', 'chat:c1', 'repo:r2', 'chat:c2']);
});

// ---------------------------------------------------------------------------
// 3. Live Chromium: full independent pointer DnD journey
// ---------------------------------------------------------------------------
test('SW-615 live Chromium: pointer DnD preview -> inside, project + repo reorder, cycle/duplicate/archived refusals, 409 optimistic rollback (focus+aria-live), cross-scope preview needs keep', { skip: SKIP, timeout: 240000 }, async (t) => {
  const ctx = await startRuntime();
  let browser;
  try {
    const ws1 = ctx.bootstrap.workspaceId;
    const orgId = ctx.db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(ws1).org_id;
    const ws2 = await makeWorkspace(ctx, 'Second Workspace', orgId);
    const pAlpha = await makeProject(ctx, 'Alpha One', ws1);
    const pBeta = await makeProject(ctx, 'Beta Two', ws1);
    const pGamma = await makeProject(ctx, 'Gamma Three', ws1);
    const pOld = await makeProject(ctx, 'Old Work', ws1);
    const chat1 = await makeChat(ctx, pAlpha, 'Alpha chat');
    const chat2 = await makeChat(ctx, pAlpha, 'Alpha second chat');
    ctx.db.prepare('INSERT INTO repositories (id, project_id, name, url) VALUES (?,?,?,?)').run('rA1', pAlpha, 'alpha-web', 'https://example.invalid/alpha-web.git');
    ctx.db.prepare('INSERT INTO repositories (id, project_id, name, url) VALUES (?,?,?,?)').run('rA2', pAlpha, 'alpha-api', 'https://example.invalid/alpha-api.git');
    ctx.db.prepare('INSERT INTO repositories (id, project_id, name, url) VALUES (?,?,?,?)').run('rB1', pBeta, 'beta-web', 'https://example.invalid/beta-web.git');
    ctx.db.prepare('INSERT INTO repositories (id, project_id, name, url) VALUES (?,?,?,?)').run('rB2', pBeta, 'beta-api', 'https://example.invalid/beta-api.git');

    const fInbox = await makeFolder(ctx, ws1, 'Inbox', `workspace:${ws1}`);
    const gcInbox = await makeGeneralChat(ctx, ws1, 'Inbox note', `folder:${fInbox}`);
    const fDup = await makeFolder(ctx, ws1, 'Inbox', `project:${pBeta}`); // duplicate label under pBeta
    const fArch = await makeFolder(ctx, ws1, 'Archived box', `workspace:${ws1}`);
    await makeGeneralChat(ctx, ws1, 'Archived note', `folder:${fArch}`);
    await archiveWithPreview(ctx, ws1, `folder:${fArch}`);
    await archiveWithPreview(ctx, ws1, `project:${pOld}`);
    ctx.db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, status, created_at, conversation_id) VALUES (?,?,?,?,?,?)')
      .run('run_w615', pAlpha, 'a still-running prompt', 'running', new Date().toISOString(), chat1);

    const opened = await openTreePage(ctx, { workspaceId: ws1 });
    browser = opened.browser;
    const { page, diag, windowId } = opened;
    await page.waitForSelector(`#v3-workspace-tree-host [data-tree-key="project:${pAlpha}"]`, { state: 'visible', timeout: 30000 });

    // Draggable sources: project/repo/folder/chat rows only — not the workspace root, not archived.
    const attrs = await page.evaluate((keys) => {
      const host = document.querySelector('#v3-workspace-tree-host');
      return Object.fromEntries(Object.entries(keys).map(([label, key]) => [label, host.querySelector(`[data-tree-row="${key}"]`)?.getAttribute('data-tree-draggable') ?? null]));
    }, {
      alpha: `project:${pAlpha}`, beta: `project:${pBeta}`, gamma: `project:${pGamma}`,
      folder: `folder:${fInbox}`, chat: `chat:${chat1}`, repo: `repo:rA1`,
      workspace: `workspace:${ws1}`, archivedProject: `project:${pOld}`, archivedFolder: `folder:${fArch}`,
    });
    assert.equal(attrs.alpha, 'true');
    assert.equal(attrs.beta, 'true');
    assert.equal(attrs.gamma, 'true');
    assert.equal(attrs.folder, 'true');
    assert.equal(attrs.chat, null, 'chat row not rendered while its project is collapsed');
    assert.equal(attrs.repo, null, 'repo row not rendered while its project is collapsed');
    assert.equal(attrs.workspace, null, 'workspace root is not draggable');
    assert.equal(attrs.archivedProject, null, 'archived project is not draggable');
    assert.equal(attrs.archivedFolder, null, 'archived folder is not draggable');

    // --- Hover-expand preview (not persisted) + inside drop --------------------
    await page.locator(`#v3-workspace-tree-host [data-tree-toggle="project:${pAlpha}"]`).click();
    await page.waitForSelector(`#v3-workspace-tree-host [data-tree-open="chat:${chat2}"]`, { state: 'visible', timeout: 8000 });
    const childAttrs = await page.evaluate((keys) => ({
      chat: document.querySelector(`#v3-workspace-tree-host [data-tree-row="${keys.chat}"]`)?.getAttribute('data-tree-draggable') ?? null,
      repo: document.querySelector(`#v3-workspace-tree-host [data-tree-row="${keys.repo}"]`)?.getAttribute('data-tree-draggable') ?? null,
    }), { chat: `chat:${chat1}`, repo: 'repo:rA1' });
    assert.equal(childAttrs.chat, 'true', 'expanded chat row is a drag source');
    assert.equal(childAttrs.repo, 'true', 'expanded repo row is a drag source');
    const beforePreviewSnap = await ctx.snapshot(windowId);
    const revBeforePreview = beforePreviewSnap.revision;
    assert.equal(hasExpanded(beforePreviewSnap, windowId, `folder:${fInbox}`), false, 'Inbox starts collapsed');

    let windowStateRequests = 0;
    page.on('request', (req) => { if (req.url().includes('/api/v1/workspace-tree/window-state')) windowStateRequests += 1; });
    const sourceChat = page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-open="chat:${chat2}"]`);
    const folderRow = page.locator(`#v3-workspace-tree-host [data-tree-row="folder:${fInbox}"]`);
    assert.equal(await bringPairIntoView(page, sourceChat, folderRow), true, 'chat and Inbox row visible together');
    await beginPointerDrag(page, sourceChat);
    await moveToRow(page, folderRow, 0.5);
    await page.waitForFunction((key) => document.querySelector(`[data-tree-row="${key}"]`)?.getAttribute('data-tree-drop') === 'inside', `folder:${fInbox}`, { timeout: 5000 });
    assert.equal(await page.locator(`#v3-workspace-tree-host [data-tree-row="project:${pAlpha}"]`).getAttribute('data-tree-dragging'), null);
    assert.equal(await page.locator(`#v3-workspace-tree-host [data-tree-row="chat:${chat2}"]`).getAttribute('data-tree-dragging'), 'true', 'source row marked as dragging');
    const insideStyle = await page.evaluate((key) => {
      const row = document.querySelector(`[data-tree-row="${key}"]`);
      const s = getComputedStyle(row);
      return { outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth, backgroundColor: s.backgroundColor };
    }, `folder:${fInbox}`);
    assert.notEqual(insideStyle.outlineStyle, 'none', 'inside drop shows an outline indicator');
    assert.ok(parseFloat(insideStyle.outlineWidth) >= 1, 'inside drop indicator has a non-zero outline');
    const stateDuringPreview = await ctx.snapshot(windowId);
    assert.equal(stateDuringPreview.revision, revBeforePreview, 'hovering sends no server write');
    assert.equal(hasExpanded(stateDuringPreview, windowId, `folder:${fInbox}`), false, 'hover preview is not persisted while dragging');
    const requestsBeforeExpansion = windowStateRequests;
    await page.waitForSelector(`#v3-workspace-tree-host [data-tree-key="folder:${fInbox}"][data-tree-dragover="1"]`, { state: 'attached', timeout: 5000 });
    assert.equal(hasExpanded(await ctx.snapshot(windowId), windowId, `folder:${fInbox}`), false, 'hover-expand still not persisted after 600 ms preview');
    assert.ok(await page.locator(`#v3-workspace-tree-host [data-tree-key="folder:${fInbox}"] [data-tree-key="chat:${gcInbox}"]`).count() >= 1, 'preview-expanded children rendered from index');
    assert.equal(windowStateRequests, requestsBeforeExpansion, 'hover-expand issued no window-state save');
    await page.mouse.up();
    await until(async () => itemByKey(await ctx.snapshot(windowId), `chat:${chat2}`)?.parentId === `folder:${fInbox}`, 'chat moved inside Inbox');
    await until(async () => hasExpanded(await ctx.snapshot(windowId), windowId, `folder:${fInbox}`) === true, 'inside drop persists target expansion');
    await page.waitForFunction(() => (document.querySelector('[data-tree-notice]')?.textContent || '').includes('Moved'), null, { timeout: 8000 });
    assert.equal(await focusTreeKey(page), `chat:${chat2}`, 'focus restored to the moved row');
    assert.equal(await page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-row="chat:${chat2}"]`).count(), 1, 'no duplicate row after the inside move');
    assert.equal(await page.locator('[data-tree-drop], [data-tree-drop-invalid]').count(), 0, 'drop indicator cleared after mouseup');

    // --- Same-parent project reorder BEFORE (unique positions at root) --------
    const sourceBeta = page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-open="project:${pBeta}"]`);
    const rowGamma = page.locator(`#v3-workspace-tree-host [data-tree-row="project:${pGamma}"]`);
    assert.equal(await bringPairIntoView(page, sourceBeta, rowGamma), true, 'Beta and Gamma rows visible together');
    await beginPointerDrag(page, sourceBeta);
    await moveToRow(page, rowGamma, 0.15);
    await page.waitForFunction((key) => document.querySelector(`[data-tree-row="${key}"]`)?.getAttribute('data-tree-drop') === 'before', `project:${pGamma}`, { timeout: 5000 });
    const beforeStyle = await page.evaluate((key) => {
      const row = document.querySelector(`[data-tree-row="${key}"]`);
      const afterEl = getComputedStyle(row, '::before');
      return { content: afterEl.content, blockSize: afterEl.height, background: afterEl.backgroundColor, inlineSize: afterEl.width };
    }, `project:${pGamma}`);
    assert.notEqual(beforeStyle.content, 'none', 'before drop renders a pseudo-element line');
    assert.ok(parseFloat(beforeStyle.blockSize) >= 1, 'before indicator is visible (height)');
    assert.notEqual(beforeStyle.background, 'rgba(0, 0, 0, 0)', 'before indicator has the accent colour');
    await page.mouse.up();
    await until(async () => {
      const order = childKeys(await ctx.snapshot(windowId), `workspace:${ws1}`);
      return order.indexOf(`project:${pBeta}`) === order.indexOf(`project:${pGamma}`) - 1;
    }, 'Beta Two reordered immediately before Gamma Three');
    await page.waitForFunction(() => (document.querySelector('[data-tree-notice]')?.textContent || '').includes('Reordered'), null, { timeout: 8000 });
    assert.equal(await focusTreeKey(page), `project:${pBeta}`, 'focus restored after project reorder');
    const domRoot = await page.$$eval('#v3-workspace-tree-host [data-tree-role="tree"] .wt-item[aria-level="2"]', (els) => els.map((el) => el.dataset.treeKey));
    assert.ok(domRoot.indexOf(`project:${pBeta}`) < domRoot.indexOf(`project:${pGamma}`), 'DOM order reflects the project reorder');

    // --- Repo reorder BEFORE inside a project that has no chats (unique positions) ---
    await page.locator(`#v3-workspace-tree-host [data-tree-toggle="project:${pBeta}"]`).click();
    await page.waitForSelector(`#v3-workspace-tree-host [data-tree-open="repo:rB1"]`, { state: 'visible', timeout: 8000 });
    const sourceRepo = page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-open="repo:rB2"]`);
    const rowRepo = page.locator(`#v3-workspace-tree-host [data-tree-row="repo:rB1"]`);
    assert.equal(await bringPairIntoView(page, sourceRepo, rowRepo), true, 'repo rows visible together');
    await beginPointerDrag(page, sourceRepo);
    await moveToRow(page, rowRepo, 0.15);
    await page.waitForFunction((key) => document.querySelector(`[data-tree-row="${key}"]`)?.getAttribute('data-tree-drop') === 'before', 'repo:rB1', { timeout: 5000 });
    await page.mouse.up();
    await until(async () => {
      const order = childKeys(await ctx.snapshot(windowId), `project:${pBeta}`);
      return order.indexOf('repo:rB2') === order.indexOf('repo:rB1') - 1;
    }, 'repo rB2 reordered before rB1');
    await page.waitForFunction(() => (document.querySelector('[data-tree-notice]')?.textContent || '').includes('Reordered'), null, { timeout: 8000 });
    assert.equal(await focusTreeKey(page), 'repo:rB2', 'repo drag restores focus to the repo row');

    // --- Invalid cycle drop: project onto its own descendant -------------------
    const revBeforeCycle = (await ctx.snapshot(windowId)).revision;
    const movesBeforeCycle = diag.moves.length;
    const rowAlpha = page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-open="project:${pAlpha}"]`);
    const rowChat1 = page.locator(`#v3-workspace-tree-host [data-tree-row="chat:${chat1}"]`);
    assert.equal(await bringPairIntoView(page, rowAlpha, rowChat1), true, 'project and its descendant visible together');
    await beginPointerDrag(page, rowAlpha);
    await moveToRow(page, rowChat1, 0.5);
    await page.waitForFunction((key) => document.querySelector(`[data-tree-row="${key}"]`)?.getAttribute('data-tree-drop-invalid') === 'true', `chat:${chat1}`, { timeout: 5000 });
    const invalidStyle = await page.evaluate((key) => {
      const s = getComputedStyle(document.querySelector(`[data-tree-row="${key}"]`));
      return { outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth };
    }, `chat:${chat1}`);
    assert.notEqual(invalidStyle.outlineStyle, 'none', 'invalid target shows the red invalid indicator');
    await page.mouse.up();
    await page.waitForFunction(() => (document.querySelector('[data-tree-live]')?.textContent || '').toLowerCase().includes('subtree'), null, { timeout: 5000 });
    await sleep(180);
    assert.equal((await ctx.snapshot(windowId)).revision, revBeforeCycle, 'invalid cycle drop never reaches the server');
    assert.equal(itemByKey(await ctx.snapshot(windowId), `project:${pAlpha}`).parentId, `workspace:${ws1}`, 'project still at workspace root');
    assert.equal(await focusTreeKey(page), `project:${pAlpha}`, 'focus returned after invalid cycle drop');
    assert.equal(diag.moves.length, movesBeforeCycle, 'invalid cycle drop sent no POST /move');

    // --- Invalid duplicate sibling: folder "Inbox" into pBeta (already has one) ---
    const revBeforeDup = (await ctx.snapshot(windowId)).revision;
    const rowFolderLabel = page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-open="folder:${fInbox}"]`);
    const rowBeta = page.locator(`#v3-workspace-tree-host [data-tree-row="project:${pBeta}"]`);
    assert.equal(await bringPairIntoView(page, rowFolderLabel, rowBeta), true, 'Inbox folder and Beta root visible together');
    await beginPointerDrag(page, rowFolderLabel);
    await moveToRow(page, rowBeta, 0.5);
    await page.waitForFunction((key) => document.querySelector(`[data-tree-row="${key}"]`)?.getAttribute('data-tree-drop-invalid') === 'true', `project:${pBeta}`, { timeout: 5000 });
    await page.mouse.up();
    await page.waitForFunction(() => (document.querySelector('[data-tree-live]')?.textContent || '').toLowerCase().includes('sibling'), null, { timeout: 5000 });
    await sleep(180);
    assert.equal((await ctx.snapshot(windowId)).revision, revBeforeDup, 'duplicate drop never reaches the server');
    assert.equal(itemByKey(await ctx.snapshot(windowId), `folder:${fInbox}`).parentId, `workspace:${ws1}`, 'duplicate folder stayed at root');
    assert.equal(await focusTreeKey(page), `folder:${fInbox}`, 'focus returned after duplicate refusal');

    // --- Archived target refusal: active project onto an archived folder -------
    const revBeforeArchived = (await ctx.snapshot(windowId)).revision;
    const rowGamma2 = page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-open="project:${pGamma}"]`);
    const rowArchived = page.locator(`#v3-workspace-tree-host [data-tree-row="folder:${fArch}"]`);
    assert.equal(await bringPairIntoView(page, rowGamma2, rowArchived), true, 'Gamma and archived folder visible together');
    await beginPointerDrag(page, rowGamma2);
    await moveToRow(page, rowArchived, 0.5);
    await page.waitForFunction((key) => document.querySelector(`[data-tree-row="${key}"]`)?.getAttribute('data-tree-drop-invalid') === 'true', `folder:${fArch}`, { timeout: 5000 });
    await page.mouse.up();
    await page.waitForFunction(() => (document.querySelector('[data-tree-live]')?.textContent || '').toLowerCase().includes('archived'), null, { timeout: 5000 });
    await sleep(180);
    assert.equal((await ctx.snapshot(windowId)).revision, revBeforeArchived, 'archived-target drop never reaches the server');
    assert.equal(itemByKey(await ctx.snapshot(windowId), `project:${pGamma}`).parentId, `workspace:${ws1}`, 'active project unchanged');
    assert.equal(await focusTreeKey(page), `project:${pGamma}`, 'focus returned after archived-target refusal');

    // --- Archived source cannot start a drag at all ----------------------------
    const revBeforeArchivedSource = (await ctx.snapshot(windowId)).revision;
    const rowOld = page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-open="project:${pOld}"]`);
    const rowGamma3 = page.locator(`#v3-workspace-tree-host [data-tree-row="project:${pGamma}"]`);
    assert.equal(await bringPairIntoView(page, rowOld, rowGamma3), true, 'archived project and active project visible together');
    await beginPointerDrag(page, rowOld);
    await moveToRow(page, rowGamma3, 0.5);
    await sleep(180);
    assert.equal(await page.locator('#v3-workspace-tree-host [data-tree-dragging="true"]').count(), 0, 'archived source never enters dragging state');
    assert.equal(await page.locator('#v3-workspace-tree-host [data-tree-drop], #v3-workspace-tree-host [data-tree-drop-invalid]').count(), 0, 'archived source paints no drop indicator');
    await page.mouse.up();
    await sleep(120);
    assert.equal((await ctx.snapshot(windowId)).revision, revBeforeArchivedSource, 'archived-source drag attempt wrote nothing');

    // --- Optimistic move, out-of-band write, 409, exact snapshot rollback ------
    const beforeConflictSnap = await ctx.snapshot(windowId);
    const revBeforeConflict = beforeConflictSnap.revision;
    const orderBeforeConflict = childKeys(beforeConflictSnap, `workspace:${ws1}`);
    let notifyHeld;
    let releaseMove;
    const held = new Promise((resolve) => { notifyHeld = resolve; });
    const gate = new Promise((resolve) => { releaseMove = resolve; });
    let holdThisMove = true;
    const moveRoute = async (route) => {
      if (holdThisMove) { holdThisMove = false; notifyHeld(); await gate; }
      await route.continue();
    };
    await page.route('**/api/v1/workspace-tree/move', moveRoute);
    const rowGammaConflict = page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-open="project:${pGamma}"]`);
    const rowAlphaConflict = page.locator(`#v3-workspace-tree-host [data-tree-row="project:${pAlpha}"]`);
    assert.equal(await bringPairIntoView(page, rowGammaConflict, rowAlphaConflict), true, 'Gamma and Alpha visible together for the conflict probe');
    await beginPointerDrag(page, rowGammaConflict);
    await moveToRow(page, rowAlphaConflict, 0.15);
    await page.waitForFunction((key) => document.querySelector(`[data-tree-row="${key}"]`)?.getAttribute('data-tree-drop') === 'before', `project:${pAlpha}`, { timeout: 5000 });
    const domRootKeysBeforeConflict = await page.$$eval('#v3-workspace-tree-host [data-tree-role="tree"] .wt-item[aria-level="2"]', (els) => els.map((el) => el.dataset.treeKey));
    const rootSiblingsWithoutGamma = domRootKeysBeforeConflict.filter((key) => key !== `project:${pGamma}`);
    const insertAt = rootSiblingsWithoutGamma.indexOf(`project:${pAlpha}`);
    assert.ok(insertAt >= 0, 'Alpha is a root-level sibling of Gamma');
    const expectedOptimisticRoots = [...rootSiblingsWithoutGamma.slice(0, insertAt), `project:${pGamma}`, ...rootSiblingsWithoutGamma.slice(insertAt)];
    await page.mouse.up();
    await waitRace(held, 6000, 'the held /move request');
    // The local snapshot is applied optimistically BEFORE the server response.
    await page.waitForFunction((expected) => {
      const roots = [...document.querySelectorAll('#v3-workspace-tree-host [data-tree-role="tree"] .wt-item[aria-level="2"]')];
      return JSON.stringify(roots.map((el) => el.dataset.treeKey)) === JSON.stringify(expected);
    }, expectedOptimisticRoots, { timeout: 6000 });
    const optimisticRoots = await page.$$eval('#v3-workspace-tree-host [data-tree-role="tree"] .wt-item[aria-level="2"]', (els) => els.map((el) => el.dataset.treeKey));
    assert.deepEqual(optimisticRoots, expectedOptimisticRoots, 'optimistic order is rendered before the response arrives');
    assert.equal((await ctx.snapshot(windowId)).revision, revBeforeConflict, 'server revision unchanged while the move is still held');
    // Out-of-band write bumps the revision using the pre-drag snapshot.
    const bump = await ctx.call('POST', '/api/v1/workspace-tree/create-folder', {
      workspaceId: ws1, name: 'Bump Folder', parentId: `workspace:${ws1}`, expectedRevision: revBeforeConflict,
    });
    assert.equal(bump.status, 200, JSON.stringify(bump.body));
    releaseMove();
    await page.waitForSelector('[data-tree-error]', { state: 'visible', timeout: 8000 });
    const errText = await page.locator('[data-tree-error]').textContent();
    assert.ok(/rolled back/i.test(errText) && /changed elsewhere/i.test(errText), `conflict notice explains rollback: ${errText}`);
    assert.equal(await liveText(page), errText, 'aria-live region announces the same rollback message');
    assert.equal(await focusTreeKey(page), `project:${pGamma}`, 'focus returns to the dragged row after 409 rollback');
    const freshSnap = await ctx.snapshot(windowId);
    assert.ok(freshSnap.revision > revBeforeConflict, 'server revision advanced by the out-of-band write');
    const freshOrder = childKeys(freshSnap, `workspace:${ws1}`);
    assert.deepEqual(freshOrder.filter((key) => orderBeforeConflict.includes(key)), orderBeforeConflict, 'pre-drag sibling order restored exactly');
    assert.equal(freshOrder.length, orderBeforeConflict.length + 1, 'only the out-of-band folder was appended');
    assert.ok(freshSnap.items.some((item) => item.label === 'Bump Folder'), 'fresh server snapshot contains the out-of-band folder');
    assert.ok(await page.locator('#v3-workspace-tree-host .wt-label', { hasText: 'Bump Folder' }).count() >= 1, 'fresh snapshot rendered after rollback');
    assert.deepEqual(await visibleTreeKeys(page), createWorkspaceTreeModel(freshSnap, { windowId }).visibleOrder, 'post-409 DOM pre-order equals the fresh server model exactly (no optimistic residue)');
    assert.ok(diag.treeFailures.some((entry) => entry.startsWith('409 ') && entry.includes('/workspace-tree/move')), 'the 409 came from the stale move');
    const revBeforeCross = freshSnap.revision;

    // --- Cross-scope drop -> real impact preview -> explicit keep ---------------
    // Collapse the expanded subtrees so the Alpha row and the second workspace
    // root fit the host viewport together (all-workspaces tree view).
    for (const key of [`folder:${fInbox}`, `project:${pBeta}`, `project:${pAlpha}`]) {
      const toggle = page.locator(`#v3-workspace-tree-host [data-tree-toggle="${key}"]`);
      if ((await toggle.count()) && (await toggle.getAttribute('aria-expanded')) === 'true') {
        await toggle.click();
        await page.waitForFunction((k) => document.querySelector(`[data-tree-key="${k}"]`)?.getAttribute('aria-expanded') === 'false', key, { timeout: 8000 });
      }
    }
    const rowAlphaCross = page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-open="project:${pAlpha}"]`);
    const rowW2 = page.locator(`#v3-workspace-tree-host [data-tree-row="workspace:${ws2}"]`);
    assert.equal(await bringPairIntoView(page, rowAlphaCross, rowW2), true, 'Alpha and the second workspace root visible together');
    await beginPointerDrag(page, rowAlphaCross);
    await moveToRow(page, rowW2, 0.5);
    await page.mouse.up();
    await page.waitForSelector('[data-tree-impact-dialog][data-tree-impact-action="move"]', { state: 'visible', timeout: 10000 });
    assert.equal(itemByKey(await ctx.snapshot(windowId), `project:${pAlpha}`).workspaceId, ws1, 'no move before the preview is confirmed');
    const impactText = await page.locator('[data-tree-impact-dialog]').textContent();
    for (const fragment of ['Active work', 'History', 'Memory', 'Permissions', 'Dependencies', 'Keep existing active work running']) {
      assert.ok(impactText.includes(fragment), `impact dialog shows ${fragment}`);
    }
    assert.equal(await page.locator('#wt-impact-confirm').isDisabled(), true, 'confirm disabled until the explicit keep decision');
    await page.locator('#wt-impact-keep').check();
    assert.equal(await page.locator('#wt-impact-confirm').isDisabled(), false, 'confirm enabled after the keep decision');
    await page.locator('#wt-impact-confirm').click();
    await until(async () => itemByKey(await ctx.snapshot(windowId), `project:${pAlpha}`).workspaceId === ws2, 'project moved cross-workspace after preview + keep');
    assert.equal(ctx.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get('run_w615').status, 'running', 'keep leaves the active run running');
    await page.waitForFunction(() => (document.querySelector('[data-tree-notice]')?.textContent || '').includes('Moved'), null, { timeout: 8000 });
    assert.ok((await ctx.snapshot(windowId)).revision > revBeforeCross, 'cross-scope move wrote with the preview token');
    await page.waitForSelector('[data-tree-impact-dialog]', { state: 'detached' });

    assert.deepEqual(diag.pageErrors, [], 'no page errors');
    assert.deepEqual(diag.treeFailures.filter((entry) => !entry.startsWith('409 ')), [], 'no unexpected workspace-tree HTTP failures');
    t.diagnostic(`w615 DnD: window=${windowId}; 409 conflict responses=${diag.treeFailures.length}; move POSTs=${diag.moves.length}`);
  } finally {
    try { await browser?.close(); } catch { /* best effort */ }
    await ctx.close();
  }
});

// ---------------------------------------------------------------------------
// 4. Live Chromium: pin reorder/unpin persistence + keyboard Move To
// ---------------------------------------------------------------------------
test('SW-615 live Chromium: pin drag reorder + unpin persist across reload (localStorage + server pinned flag); keyboard Shift+F10 -> Move to -> dialog -> impact preview moves without pointer', { skip: SKIP, timeout: 180000 }, async (t) => {
  const ctx = await startRuntime();
  let browser;
  try {
    const ws1 = ctx.bootstrap.workspaceId;
    const p1 = await makeProject(ctx, 'Alpha One', ws1);
    const p2 = await makeProject(ctx, 'Beta Two', ws1);
    const p3 = await makeProject(ctx, 'Gamma Three', ws1);
    const f1 = await makeFolder(ctx, ws1, 'Inbox', `workspace:${ws1}`);
    let rev = await ctx.revision();
    for (const key of [`project:${p1}`, `project:${p2}`]) {
      const pin = await ctx.call('POST', '/api/v1/workspace-tree/pin', { workspaceId: ws1, key, pinned: true, expectedRevision: rev });
      assert.equal(pin.status, 200, JSON.stringify(pin.body));
      rev = await ctx.revision();
    }
    const opened = await openTreePage(ctx, { workspaceId: ws1 });
    browser = opened.browser;
    const { page, diag, windowId } = opened;
    await page.waitForSelector('#v3-workspace-tree-host [data-tree-pin]', { state: 'visible', timeout: 30000 });

    const pinOrder = async () => page.$$eval('#v3-workspace-tree-host [data-tree-pin]', (els) => els.map((el) => el.dataset.treePin));
    const initialPins = await pinOrder();
    assert.equal(initialPins.length, 2, 'two pinned references rendered');
    const fromPin = initialPins[1];
    const toPin = initialPins[0];

    // Drag the last pin to the leading (left in LTR) edge of the first pin.
    const pinSource = page.locator(`#v3-workspace-tree-host [data-tree-pin="${fromPin}"] .wt-pin-open`);
    await pinSource.scrollIntoViewIfNeeded();
    const pinStartBox = await pinSource.boundingBox();
    const pinStart = center(pinStartBox);
    await page.mouse.move(pinStart.x, pinStart.y);
    await page.mouse.down();
    await page.mouse.move(pinStart.x + 8, pinStart.y + 3, { steps: 2 });
    await page.mouse.move(pinStart.x + 8, pinStart.y + 3, { steps: 1 });
    const targetChip = await page.locator(`#v3-workspace-tree-host [data-tree-pin="${toPin}"]`).boundingBox();
    const pinX = targetChip.x + Math.min(8, Math.max(4, targetChip.width * 0.2));
    const pinY = targetChip.y + targetChip.height / 2;
    await page.mouse.move(pinX, pinY, { steps: 10 });
    await page.mouse.move(pinX, pinY, { steps: 1 });
    await page.waitForFunction((key) => document.querySelector(`[data-tree-pin="${key}"]`)?.getAttribute('data-tree-pin-drop') === 'before', toPin, { timeout: 5000 });
    const pinIndicator = await page.evaluate((key) => {
      const el = document.querySelector(`[data-tree-pin="${key}"]`);
      const s = getComputedStyle(el, '::before');
      return { content: s.content, width: s.width };
    }, toPin);
    assert.notEqual(pinIndicator.content, 'none', 'pin before-drop indicator pseudo-element rendered');
    await page.mouse.up();
    const expectedPins = [fromPin, ...initialPins.filter((key) => key !== fromPin)];
    await page.waitForFunction((pair) => {
      const els = [...document.querySelectorAll('#v3-workspace-tree-host [data-tree-pin]')];
      return els.length === pair.length && els.every((el, i) => el.dataset.treePin === pair[i]);
    }, expectedPins, { timeout: 8000 });
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('shall.v3.workspaceTree.pinOrder') || '[]'));
    assert.deepEqual(stored, expectedPins, 'pin order persisted device-locally');
    assert.ok((await page.locator('[data-tree-notice]').textContent()).includes('Moved pin'), 'pin reorder is announced');
    assert.equal(await page.evaluate(() => (document.querySelector('[data-tree-live]')?.textContent || '')), 'Moved pin “Alpha One” to position 1 of 2.'.replace('Alpha One', itemByKey(await ctx.snapshot(windowId), fromPin).label), 'pin reorder announced in aria-live');

    // Persisted order survives a full reload.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-workspace-tree-host [data-tree-pane="1"]', { state: 'visible', timeout: 30000 });
    await page.waitForSelector(`#v3-workspace-tree-host [data-tree-pin="${fromPin}"]`, { state: 'attached', timeout: 15000 });
    assert.deepEqual(await pinOrder(), expectedPins, 'pin order survives reload');

    // Unpin via the visible × control -> server flag false, key removed, reload-clean.
    await page.locator(`#v3-workspace-tree-host [data-tree-unpin="${fromPin}"]`).click();
    await page.waitForFunction((key) => !document.querySelector(`[data-tree-pin="${key}"]`), fromPin, { timeout: 8000 });
    await until(async () => itemByKey(await ctx.snapshot(windowId), fromPin)?.pinned === false, 'server unpin persisted');
    const storedAfterUnpin = await page.evaluate(() => JSON.parse(localStorage.getItem('shall.v3.workspaceTree.pinOrder') || '[]'));
    assert.equal(storedAfterUnpin.includes(fromPin), false, 'unpinned key removed from the local order');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-workspace-tree-host [data-tree-pane="1"]', { state: 'visible', timeout: 30000 });
    await page.waitForSelector(`#v3-workspace-tree-host [data-tree-pin="${toPin}"]`, { state: 'attached', timeout: 15000 });
    assert.equal(await page.locator(`#v3-workspace-tree-host [data-tree-pin="${fromPin}"]`).count(), 0, 'unpinned chip stays gone after reload');
    assert.equal(itemByKey(await ctx.snapshot(windowId), fromPin)?.pinned, false, 'server pin flag stays false after reload');
    assert.equal(await page.locator('#v3-workspace-tree-host [data-tree-pin]').count(), 1, 'one pin remains');

    // --- Keyboard-only Move to… (no pointer on the tree) ----------------------
    await page.locator(`#v3-workspace-tree-host [data-tree-open="project:${p3}"]`).focus();
    await page.keyboard.press('Shift+F10');
    await page.waitForSelector(`[data-tree-menu="project:${p3}"]`, { state: 'visible', timeout: 5000 });
    let action = await page.evaluate(() => document.activeElement?.getAttribute('data-tree-action') || null);
    for (let i = 0; i < 20 && action !== 'move'; i += 1) {
      await page.keyboard.press('ArrowDown');
      action = await page.evaluate(() => document.activeElement?.getAttribute('data-tree-action') || null);
    }
    assert.equal(action, 'move', 'keyboard arrow navigation reaches the Move to… menu item');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-tree-move-dialog]', { state: 'visible', timeout: 5000 });
    const moveDialogText = await page.locator('[data-tree-move-dialog]').textContent();
    assert.ok(moveDialogText.includes('Move “Gamma Three” to…') && moveDialogText.includes('Move here'), 'Step 3 dialog unchanged');
    let selected = null;
    for (let i = 0; i < 20; i += 1) {
      await page.keyboard.press('ArrowDown');
      selected = await page.evaluate(() => document.querySelector('#wt-move-list [data-tree-move-target][aria-selected="true"]')?.dataset.treeMoveTarget || null);
      if (selected === `folder:${f1}`) break;
    }
    assert.equal(selected, `folder:${f1}`, 'keyboard arrow selects the folder target');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-tree-impact-dialog][data-tree-impact-action="move"]', { state: 'visible', timeout: 10000 });
    assert.equal(await page.locator('#wt-impact-confirm').isDisabled(), false, 'same-scope move preview confirm enabled');
    await page.locator('#wt-impact-confirm').focus();
    await page.keyboard.press('Enter');
    await until(async () => itemByKey(await ctx.snapshot(windowId), `project:${p3}`)?.parentId === `folder:${f1}`, 'keyboard Move to moved the project into the folder');
    await page.waitForSelector('[data-tree-impact-dialog]', { state: 'detached', timeout: 5000 });
    await page.waitForFunction(() => (document.querySelector('[data-tree-notice]')?.textContent || '').includes('Moved'), null, { timeout: 8000 });

    assert.deepEqual(diag.pageErrors, [], 'no page errors');
    assert.deepEqual(diag.treeFailures, [], 'no workspace-tree HTTP failures in the pin/keyboard journey');
    t.diagnostic(`w615 pin+keyboard: window=${windowId}; pins ${initialPins.join(',')} -> ${expectedPins.join(',')} -> one`);
  } finally {
    try { await browser?.close(); } catch { /* best effort */ }
    await ctx.close();
  }
});

// ---------------------------------------------------------------------------
// 5. Live Chromium: Arabic / RTL at 1440 and 390
// ---------------------------------------------------------------------------
const ARABIC_RE = /[\u0600-\u06FF]/;
function latinLeftovers(texts, allowed) {
  return texts.map((text) => String(text).trim()).filter(Boolean).filter((text) => {
    let rest = text;
    for (const value of allowed) rest = rest.split(value).join('');
    return /[A-Za-z]{2,}/.test(rest);
  });
}

test('SW-615 live Chromium Arabic/RTL: no reload switch, every tree chrome label Arabic (text + aria), menu/move/impact/text/appearance dialogs fit 1440 and 390, no overflow, mirrored drawer, RTL project + mirrored pin drag', { skip: SKIP, timeout: 240000 }, async (t) => {
  const ctx = await startRuntime();
  let browser;
  try {
    const ws1 = ctx.bootstrap.workspaceId;
    const orgId = ctx.db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(ws1).org_id;
    await makeWorkspace(ctx, 'Second Workspace', orgId);
    const p1 = await makeProject(ctx, 'Alpha One', ws1);
    const p2 = await makeProject(ctx, 'Beta Two', ws1);
    const chat1 = await makeChat(ctx, p1, 'Alpha chat');
    ctx.db.prepare('INSERT INTO repositories (id, project_id, name, url) VALUES (?,?,?,?)').run('rAR1', p1, 'alpha-web', 'https://example.invalid/alpha-web.git');
    ctx.db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, status, created_at, conversation_id) VALUES (?,?,?,?,?,?)')
      .run('run_w615_ar', p1, 'a still-running prompt', 'running', new Date().toISOString(), chat1);
    const f1 = await makeFolder(ctx, ws1, 'Inbox', `workspace:${ws1}`);
    let rev = await ctx.revision();
    for (const key of [`project:${p1}`, `project:${p2}`]) {
      const pin = await ctx.call('POST', '/api/v1/workspace-tree/pin', { workspaceId: ws1, key, pinned: true, expectedRevision: rev });
      assert.equal(pin.status, 200, JSON.stringify(pin.body));
      rev = await ctx.revision();
    }
    const opened = await openTreePage(ctx, { workspaceId: ws1 });
    browser = opened.browser;
    const { page, diag, windowId } = opened;
    await page.waitForSelector(`#v3-workspace-tree-host [data-tree-key="project:${p1}"]`, { state: 'visible', timeout: 30000 });
    assert.equal(await page.locator('#v3-workspace-tree-host .wt-pane-title').textContent(), 'Workspace tree', 'English default before switching');

    // Runtime switch must re-render the existing tree without a reload.
    await page.evaluate(() => { window.__w615NoReload = 'still-here'; });
    await page.locator('#v3-quick-locale').click();
    await page.waitForFunction(() => document.documentElement.lang === 'ar' && document.documentElement.dir === 'rtl', null, { timeout: 10000 });
    await page.waitForFunction(() => document.querySelector('#v3-workspace-tree-host .wt-pane-title')?.textContent === 'شجرة مساحة العمل', null, { timeout: 10000 });
    assert.equal(await page.evaluate(() => window.__w615NoReload), 'still-here', 'Arabic switch did not reload the page');

    const allowedData = ['Default', 'Second Workspace', 'Alpha One', 'Beta Two', 'Inbox', 'Alpha chat', 'alpha-web'];
    const arState = await page.evaluate(() => {
      const host = document.querySelector('#v3-workspace-tree-host');
      const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
      const texts = [];
      let node;
      while ((node = walker.nextNode())) { const value = (node.textContent || '').trim(); if (value) texts.push(value); }
      const ariaLabels = [...host.querySelectorAll('[aria-label]')].map((el) => el.getAttribute('aria-label')).filter(Boolean);
      const labels = [...host.querySelectorAll('.wt-label')];
      return {
        paneTitle: host.querySelector('.wt-pane-title')?.textContent || '',
        paneAria: host.querySelector('.wt-pane')?.getAttribute('aria-label') || '',
        smart: [...host.querySelectorAll('.wt-smart-label')].map((el) => el.textContent),
        counts: [...host.querySelectorAll('.wt-smart-count')].map((el) => Number(el.textContent)),
        destination: host.querySelector('.wt-destination-kicker')?.textContent || '',
        // W761-F6: `.wt-scope-label` is shared by the search row (rendered
        // first) and the scope row; target the scope <label for="wt-scope-select">.
        scopeLabel: host.querySelector('label.wt-scope-label[for="wt-scope-select"]')?.textContent || '',
        searchLabel: host.querySelector('label.wt-scope-label[for="wt-search-input"]')?.textContent || '',
        modes: [...host.querySelectorAll('.wt-mode-btn')].map((el) => el.textContent),
        labelDirs: labels.map((el) => el.getAttribute('dir')),
        computedDir: getComputedStyle(host.querySelector('.wt-tree') || host).direction,
        pinnedTitle: host.querySelector('.wt-pins-title')?.textContent || '',
        statusTexts: [...host.querySelectorAll('.wt-status-text')].map((el) => el.textContent),
        ariaLabels, texts,
        hostText: host.innerText,
      };
    });
    assert.equal(arState.paneTitle, 'شجرة مساحة العمل');
    assert.equal(arState.paneAria, 'شجرة مساحة العمل');
    assert.deepEqual(arState.smart, ['كل مساحات العمل', 'الأحدث', 'قيد التشغيل الآن', 'يحتاج انتباهي', 'محجوب', 'المفضلة', 'المجدولة', 'المؤرشفة']);
    assert.equal(arState.smart.length, 8);
    assert.ok(arState.counts.every((count) => Number.isFinite(count)), 'smart counts remain numeric');
    assert.equal(arState.destination, 'الوجهة الحالية');
    assert.equal(arState.scopeLabel, 'نطاق الشجرة');
    assert.equal(arState.searchLabel, 'بحث', 'the shared-class search label is the search label, not Tree scope');
    assert.deepEqual(arState.modes, ['الدردشة', 'الكود', 'استوديو الألعاب']);
    assert.ok(arState.labelDirs.length >= 4 && arState.labelDirs.every((dir) => dir === 'auto'), 'every user label is direction-isolated (dir=auto)');
    assert.equal(arState.computedDir, 'rtl');
    assert.ok(arState.pinnedTitle.startsWith('المثبّتة'));
    assert.ok(arState.statusTexts.length >= 1 && arState.statusTexts.every((value) => ARABIC_RE.test(value)), 'status text is Arabic');
    assert.deepEqual(latinLeftovers(arState.texts, allowedData), [], 'no English chrome text left in the Arabic tree host');
    assert.deepEqual(latinLeftovers(arState.ariaLabels, allowedData), [], 'no English chrome left in Arabic aria-labels');
    for (const english of ['Workspace tree', 'CURRENT DESTINATION', 'Needs My Attention', 'Move to…', 'Unpin']) {
      assert.equal(arState.hostText.includes(english), false, `Arabic tree does not show English chrome: ${english}`);
    }

    const rectOf = async (selector) => page.evaluate((sel) => {
      const el = document.querySelector(sel);
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    }, selector);
    const docWidth = async () => page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, inner: window.innerWidth }));
    const fitsViewport = async (selector, width) => {
      const r = await rectOf(selector);
      assert.ok(r.left >= -1 && r.right <= width + 1, `${selector} fits ${width} (${JSON.stringify(r)})`);
      assert.ok(r.top >= -1, `${selector} starts inside viewport top (${r.top})`);
      return r;
    };

    // --- Arabic row menu at 1440 ------------------------------------------------
    await page.locator(`#v3-workspace-tree-host [data-tree-more="project:${p1}"]`).click();
    await page.waitForSelector(`[data-tree-menu="project:${p1}"]`, { state: 'visible', timeout: 5000 });
    const menuText = await page.locator(`[data-tree-menu="project:${p1}"]`).textContent();
    assert.ok(menuText.includes('نقل إلى…') && menuText.includes('أرشفة…') && menuText.includes('نسخ الرابط') && !menuText.includes('Move to'), 'menu labels Arabic only');
    const menuLabels = await page.$$eval('[data-tree-menu] .wt-menu-label', (els) => els.map((el) => el.textContent));
    assert.ok(menuLabels.length >= 10 && menuLabels.every((label) => ARABIC_RE.test(label)), 'every menu item label has Arabic');
    await fitsViewport('[data-tree-menu]', 1440);
    assert.ok((await docWidth()).doc <= 1441, 'no horizontal overflow with Arabic menu at 1440');
    await page.keyboard.press('Escape');
    await page.waitForSelector(`[data-tree-menu="project:${p1}"]`, { state: 'detached' });
    assert.equal(await focusTreeKey(page), `project:${p1}`, 'Escape returns focus to the row in RTL');

    // --- Move to dialog at 1440 -----------------------------------------------
    await page.locator(`#v3-workspace-tree-host [data-tree-more="project:${p1}"]`).click();
    await page.locator(`[data-tree-menu="project:${p1}"] [data-tree-action="move"]`).click();
    await page.waitForSelector('[data-tree-move-dialog]', { state: 'visible', timeout: 8000 });
    const moveText = await page.locator('[data-tree-move-dialog]').textContent();
    assert.ok(moveText.includes('نقل «Alpha One» إلى…') && moveText.includes('انقل إلى هنا'), 'Move dialog is Arabic');
    assert.equal(await page.locator('#wt-move-list').getAttribute('aria-label'), 'وجهة النقل');
    const moveKinds = await page.$$eval('[data-tree-move-dialog] .wt-move-option-kind', (els) => els.map((el) => el.textContent));
    assert.ok(moveKinds.length >= 2 && moveKinds.every((value) => ARABIC_RE.test(value)), 'Move option kinds Arabic');
    assert.ok(await page.locator('[data-tree-move-dialog] [dir="auto"]').count() >= 2, 'Move dialog labels are direction-isolated');
    await fitsViewport('[data-tree-move-dialog]', 1440);
    assert.ok((await docWidth()).doc <= 1441, 'no horizontal overflow with Arabic Move dialog at 1440');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-tree-move-dialog]', { state: 'detached' });
    const staleMenuAfterDialogEscape = await page.locator('[data-tree-menu]').count();
    assert.equal(staleMenuAfterDialogEscape, 0, 'W615-F3 fixed: Escape-closing the Move dialog leaves no stale menu DOM');
    assert.equal(await focusTreeKey(page), `project:${p1}`, 'W615-F3 fixed: dialog Escape returns focus to the live row');

    // --- Archive impact dialog at 1440 (real active run => keep required) ------
    await page.locator(`#v3-workspace-tree-host [data-tree-more="project:${p1}"]`).click();
    await page.locator(`[data-tree-menu="project:${p1}"] [data-tree-action="archive"]`).click();
    await page.waitForSelector('[data-tree-impact-dialog][data-tree-impact-action="archive"]', { state: 'visible', timeout: 10000 });
    const impactText = await page.locator('[data-tree-impact-dialog]').textContent();
    assert.ok(impactText.includes('أرشفة «Alpha One»؟'), 'archive impact title Arabic');
    assert.ok(impactText.includes('إبقاء العمل النشط الحالي قيد التشغيل'), 'keep decision label Arabic');
    assert.equal(impactText.includes('Keep existing active work running'), false, 'English keep label not shown');
    const impactHeads = await page.$$eval('[data-tree-impact-dialog] .wt-impact-card h3', (els) => els.map((el) => el.textContent));
    assert.equal(impactHeads.length, 5);
    assert.ok(impactHeads.every((value) => ARABIC_RE.test(value)), 'all five impact card headings Arabic');
    assert.equal(await page.locator('#wt-impact-confirm').isDisabled(), true, 'archive confirm disabled until keep');
    await fitsViewport('[data-tree-impact-dialog]', 1440);
    assert.ok((await docWidth()).doc <= 1441, 'no horizontal overflow with Arabic impact dialog at 1440');
    await page.locator('#wt-impact-keep').check();
    assert.equal(await page.locator('#wt-impact-confirm').isDisabled(), false, 'impact confirm enabled after keep (dialog stays open, not clicked)');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-tree-impact-dialog]', { state: 'detached' });

    // --- Rename text dialog + appearance dialog at 1440 -----------------------
    await page.locator(`#v3-workspace-tree-host [data-tree-more="project:${p1}"]`).click();
    await page.locator(`[data-tree-menu="project:${p1}"] [data-tree-action="rename"]`).click();
    await page.waitForSelector('[data-tree-text-dialog="rename"]', { state: 'visible', timeout: 5000 });
    const renameText = await page.locator('[data-tree-text-dialog="rename"]').textContent();
    assert.ok(renameText.includes('إعادة تسمية') && !renameText.includes('Rename'), 'rename dialog Arabic');
    assert.equal(await page.locator('#wt-dialog-name').getAttribute('dir'), 'auto', 'text input direction isolated');
    await fitsViewport('[data-tree-text-dialog="rename"]', 1440);
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-tree-text-dialog="rename"]', { state: 'detached' });
    await page.locator(`#v3-workspace-tree-host [data-tree-more="project:${p1}"]`).click();
    await page.locator(`[data-tree-menu="project:${p1}"] [data-tree-action="appearance"]`).click();
    await page.waitForSelector('[data-tree-appearance-dialog]', { state: 'visible', timeout: 5000 });
    const appearanceText = await page.locator('[data-tree-appearance-dialog]').textContent();
    assert.ok(ARABIC_RE.test(await page.locator('[data-tree-appearance-dialog] h2').textContent()), 'appearance title Arabic');
    assert.ok(!appearanceText.includes('Icon token') && !appearanceText.includes('Save appearance'), 'appearance has no English chrome');
    await fitsViewport('[data-tree-appearance-dialog]', 1440);
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-tree-appearance-dialog]', { state: 'detached' });
    assert.equal(await page.locator('#v3-workspace-tree-host [data-tree-menu]').count(), 0, 'no stale menu survives any dialog Escape (rename/appearance)');

    // --- Mirrored RTL pin drag: drop on the RIGHT half of the first pin => before --
    const pinOrder = async () => page.$$eval('#v3-workspace-tree-host [data-tree-pin]', (els) => els.map((el) => el.dataset.treePin));
    const initialPins = await pinOrder();
    assert.equal(initialPins.length, 2, 'two pinned references rendered before the RTL pin drag');
    const fromPin = initialPins[1];
    const toPin = initialPins[0];
    const rtlPinSource = page.locator(`#v3-workspace-tree-host [data-tree-pin="${fromPin}"] .wt-pin-open`);
    await rtlPinSource.scrollIntoViewIfNeeded();
    const rtlStart = center(await rtlPinSource.boundingBox());
    await page.mouse.move(rtlStart.x, rtlStart.y);
    await page.mouse.down();
    await page.mouse.move(rtlStart.x + 8, rtlStart.y + 3, { steps: 2 });
    await page.mouse.move(rtlStart.x + 8, rtlStart.y + 3, { steps: 1 });
    const rtlChip = await page.locator(`#v3-workspace-tree-host [data-tree-pin="${toPin}"]`).boundingBox();
    const rtlX = rtlChip.x + rtlChip.width * 0.78; // right half in RTL logically means "before"
    const rtlY = rtlChip.y + rtlChip.height / 2;
    await page.mouse.move(rtlX, rtlY, { steps: 10 });
    await page.mouse.move(rtlX, rtlY, { steps: 1 });
    await page.waitForFunction((key) => document.querySelector(`[data-tree-pin="${key}"]`)?.getAttribute('data-tree-pin-drop') === 'before', toPin, { timeout: 5000 });
    await page.mouse.up();
    const expectedRtlPins = [fromPin, ...initialPins.filter((key) => key !== fromPin)];
    await page.waitForFunction((pair) => {
      const els = [...document.querySelectorAll('#v3-workspace-tree-host [data-tree-pin]')];
      return els.length === pair.length && els.every((el, i) => el.dataset.treePin === pair[i]);
    }, expectedRtlPins, { timeout: 8000 });
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('shall.v3.workspaceTree.pinOrder') || '[]')), expectedRtlPins, 'mirrored pin drag persisted the RTL-before order');

    // --- RTL project drag (Y-based reorder) persists --------------------------
    const orderBeforeDrag = childKeys(await ctx.snapshot(windowId), `workspace:${ws1}`);
    const firstProject = orderBeforeDrag.indexOf(`project:${p1}`) < orderBeforeDrag.indexOf(`project:${p2}`) ? p1 : p2;
    const laterProject = firstProject === p1 ? p2 : p1;
    const rtlFrom = page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-open="project:${laterProject}"]`);
    const rtlTo = page.locator(`#v3-workspace-tree-host [data-tree-row="project:${firstProject}"]`);
    assert.equal(await bringPairIntoView(page, rtlFrom, rtlTo), true, 'RTL drag rows visible together');
    await beginPointerDrag(page, rtlFrom);
    await moveToRow(page, rtlTo, 0.15);
    await page.waitForFunction((key) => document.querySelector(`[data-tree-row="${key}"]`)?.getAttribute('data-tree-drop') === 'before', `project:${firstProject}`, { timeout: 5000 });
    await page.mouse.up();
    await until(async () => {
      const order = childKeys(await ctx.snapshot(windowId), `workspace:${ws1}`);
      return order.indexOf(`project:${laterProject}`) < order.indexOf(`project:${firstProject}`);
    }, 'RTL drag reorder persisted');
    await page.waitForFunction(() => (document.querySelector('[data-tree-notice]')?.textContent || '').includes('أُعيد ترتيب'), null, { timeout: 8000 });
    assert.equal(await focusTreeKey(page), `project:${laterProject}`, 'focus restored to the moved row in RTL');

    // --- 1440: no horizontal overflow, host inside viewport -------------------
    const ov1440 = await docWidth();
    assert.ok(ov1440.doc <= ov1440.inner + 1, `no horizontal page overflow at 1440 RTL (${ov1440.doc} <= ${ov1440.inner})`);
    const host1440 = await rectOf('#v3-workspace-tree-host');
    assert.ok(host1440.left >= -1 && host1440.right <= 1441, 'tree host inside 1440 viewport');

    // --- 390: mirrored drawer, no overflow, menu + Move + impact dialogs fit --
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    await page.locator('#v3-menu').click();
    await page.waitForFunction(() => document.querySelector('#v3-app')?.classList.contains('sidebar-open'), null, { timeout: 10000 });
    await page.waitForTimeout(450);
    const drawer = await page.evaluate(() => {
      const sidebar = document.querySelector('#v3-sidebar').getBoundingClientRect();
      const host = document.querySelector('#v3-workspace-tree-host');
      const hb = host.getBoundingClientRect();
      return {
        sidebar: { left: sidebar.left, right: sidebar.right, width: sidebar.width },
        host: { left: hb.left, right: hb.right, width: hb.width, clientWidth: host.clientWidth, scrollWidth: host.scrollWidth },
        doc: document.documentElement.scrollWidth, inner: window.innerWidth,
        paneTitle: document.querySelector('#v3-workspace-tree-host .wt-pane-title')?.textContent || '',
      };
    });
    assert.ok(drawer.sidebar.left > 0, `RTL drawer is mirrored to the right side (left=${drawer.sidebar.left})`);
    assert.ok(Math.abs(drawer.sidebar.right - 390) <= 1 && drawer.sidebar.left >= -1, `drawer right edge at 390 (${JSON.stringify(drawer.sidebar)})`);
    assert.ok(drawer.host.left >= -1 && drawer.host.right <= 391, `tree host fits 390 RTL (${JSON.stringify(drawer.host)})`);
    assert.ok(drawer.host.scrollWidth <= drawer.host.clientWidth + 1, 'tree host has no horizontal overflow at 390 RTL');
    assert.ok(drawer.doc <= drawer.inner + 1, `no page horizontal overflow at 390 RTL (${drawer.doc} <= ${drawer.inner})`);
    assert.equal(drawer.paneTitle, 'شجرة مساحة العمل');

    // Arabic menu at 390 fits viewport (measured placement clamp).
    await page.locator(`#v3-workspace-tree-host [data-tree-more="project:${p1}"]`).click();
    await page.waitForSelector(`[data-tree-menu="project:${p1}"]`, { state: 'visible', timeout: 5000 });
    await fitsViewport('[data-tree-menu]', 390);
    assert.ok((await docWidth()).doc <= 391, 'no horizontal page overflow with Arabic menu at 390');
    await page.keyboard.press('Escape');
    await page.waitForSelector(`[data-tree-menu="project:${p1}"]`, { state: 'detached' });

    // Arabic Move dialog at 390 fits viewport.
    await page.locator(`#v3-workspace-tree-host [data-tree-more="project:${p1}"]`).click();
    await page.locator(`[data-tree-menu="project:${p1}"] [data-tree-action="move"]`).click();
    await page.waitForSelector('[data-tree-move-dialog]', { state: 'visible', timeout: 8000 });
    await fitsViewport('[data-tree-move-dialog]', 390);
    assert.ok((await page.locator('[data-tree-move-dialog]').textContent()).includes('نقل «Alpha One» إلى…'), 'Arabic Move dialog at 390');
    assert.ok((await docWidth()).doc <= 391, 'no horizontal page overflow with Arabic Move dialog at 390');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-tree-move-dialog]', { state: 'detached' });

    // Arabic archive impact dialog at 390 (keep required, still fits + no overflow).
    await page.locator(`#v3-workspace-tree-host [data-tree-more="project:${p1}"]`).click();
    await page.locator(`[data-tree-menu="project:${p1}"] [data-tree-action="archive"]`).click();
    await page.waitForSelector('[data-tree-impact-dialog][data-tree-impact-action="archive"]', { state: 'visible', timeout: 10000 });
    await fitsViewport('[data-tree-impact-dialog]', 390);
    assert.ok((await page.locator('[data-tree-impact-dialog]').textContent()).includes('إبقاء العمل النشط الحالي قيد التشغيل'), 'Arabic keep label at 390');
    assert.ok((await docWidth()).doc <= 391, 'no horizontal page overflow with Arabic impact dialog at 390');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-tree-impact-dialog]', { state: 'detached' });

    // Arabic rename text dialog at 390 fits viewport.
    await page.locator(`#v3-workspace-tree-host [data-tree-more="project:${p1}"]`).click();
    await page.locator(`[data-tree-menu="project:${p1}"] [data-tree-action="rename"]`).click();
    await page.waitForSelector('[data-tree-text-dialog="rename"]', { state: 'visible', timeout: 5000 });
    await fitsViewport('[data-tree-text-dialog="rename"]', 390);
    assert.ok((await docWidth()).doc <= 391, 'no horizontal page overflow with Arabic rename dialog at 390');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-tree-text-dialog="rename"]', { state: 'detached' });

    assert.deepEqual(diag.pageErrors, [], 'no page errors in Arabic RTL');
    assert.deepEqual(diag.treeFailures, [], 'no workspace-tree HTTP failures in Arabic RTL');
    t.diagnostic(`w615 RTL: window=${windowId}; 1440/390 chrome Arabic, menus/dialogs fit, mirrored drawer; RTL project + pin drag persisted`);
  } finally {
    try { await browser?.close(); } catch { /* best effort */ }
    await ctx.close();
  }
});

// ---------------------------------------------------------------------------
// 6. Live Chromium: SW-616 regressions for the three W615 findings
// ---------------------------------------------------------------------------
test('SW-616 live Chromium fixes: W615-F1 equal-position before AND after drops respect the indicator; W615-F2 repo cannot reparent across projects (indicator invalid, 0 writes, canonical ownership + route stay consistent); W615-F3 no stale menu after Move dialog Escape', { skip: SKIP, timeout: 240000 }, async (t) => {
  const ctx = await startRuntime();
  let browser;
  try {
    const ws1 = ctx.bootstrap.workspaceId;
    const pMix = await makeProject(ctx, 'Mixed Project', ws1);
    const pAfter = await makeProject(ctx, 'After Mixed Project', ws1);
    const pOther = await makeProject(ctx, 'Other Project', ws1);
    const c1 = await makeChat(ctx, pMix, 'zeta chat');
    const c2 = await makeChat(ctx, pMix, 'beta chat');
    const c3 = await makeChat(ctx, pAfter, 'zeta chat');
    const c4 = await makeChat(ctx, pAfter, 'beta chat');
    // Deterministic default positions: conversations are ordered by created_at
    // then id, and two creates in the same millisecond can tie on created_at.
    ctx.db.prepare('UPDATE conversations SET created_at = ?, updated_at = ? WHERE id = ?').run('2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', c1);
    ctx.db.prepare('UPDATE conversations SET created_at = ?, updated_at = ? WHERE id = ?').run('2026-01-01T00:00:01.000Z', '2026-01-01T00:00:01.000Z', c2);
    ctx.db.prepare('UPDATE conversations SET created_at = ?, updated_at = ? WHERE id = ?').run('2026-01-01T00:00:02.000Z', '2026-01-01T00:00:02.000Z', c3);
    ctx.db.prepare('UPDATE conversations SET created_at = ?, updated_at = ? WHERE id = ?').run('2026-01-01T00:00:03.000Z', '2026-01-01T00:00:03.000Z', c4);
    ctx.db.prepare('INSERT INTO repositories (id, project_id, name, url) VALUES (?,?,?,?)').run('r1', pMix, 'alpha-api', 'https://example.invalid/r1.git');
    ctx.db.prepare('INSERT INTO repositories (id, project_id, name, url) VALUES (?,?,?,?)').run('r2', pMix, 'gamma-api', 'https://example.invalid/r2.git');
    ctx.db.prepare('INSERT INTO repositories (id, project_id, name, url) VALUES (?,?,?,?)').run('r3', pAfter, 'alpha-api', 'https://example.invalid/r3.git');
    ctx.db.prepare('INSERT INTO repositories (id, project_id, name, url) VALUES (?,?,?,?)').run('r4', pAfter, 'gamma-api', 'https://example.invalid/r4.git');

    const opened = await openTreePage(ctx, { workspaceId: ws1 });
    browser = opened.browser;
    const { page, diag, windowId } = opened;
    await page.waitForSelector(`#v3-workspace-tree-host [data-tree-key="project:${pMix}"]`, { state: 'visible', timeout: 30000 });
    await page.locator(`#v3-workspace-tree-host [data-tree-toggle="project:${pMix}"]`).click();
    await page.waitForSelector(`#v3-workspace-tree-host [data-tree-open="repo:r1"]`, { state: 'visible', timeout: 8000 });

    const mixChildKeys = [`repo:r1`, `chat:${c1}`, `chat:${c2}`, 'repo:r2'];
    const mixChildrenInDom = async () => (await visibleTreeKeys(page)).filter((key) => mixChildKeys.includes(key));
    const afterChildKeys = [`repo:r3`, `chat:${c3}`, `chat:${c4}`, 'repo:r4'];
    const afterChildrenInDom = async () => (await visibleTreeKeys(page)).filter((key) => afterChildKeys.includes(key));
    assert.deepEqual(await mixChildrenInDom(), ['repo:r1', `chat:${c1}`, `chat:${c2}`, 'repo:r2'], 'fixture proves the model tie-breaks equal positions by label (repo alpha-api first)');

    // --- W615-F3: more -> Move -> Escape must not leave a stale menu DOM/focus -----
    await page.locator(`#v3-workspace-tree-host [data-tree-more="project:${pMix}"]`).click();
    await page.waitForSelector(`[data-tree-menu="project:${pMix}"]`, { state: 'visible', timeout: 5000 });
    await page.locator(`[data-tree-menu="project:${pMix}"] [data-tree-action="move"]`).click();
    await page.waitForSelector('[data-tree-move-dialog]', { state: 'visible', timeout: 8000 });
    assert.equal(await page.locator('[data-tree-menu]').count(), 0, 'F3: menu DOM is cleared before the Move dialog opens');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-tree-move-dialog]', { state: 'detached', timeout: 5000 });
    assert.equal(await page.locator('[data-tree-menu]').count(), 0, 'F3: no stale menu after Escape closes the dialog');
    assert.equal(await focusTreeKey(page), `project:${pMix}`, 'F3: focus returns to the live row, not a stale menu item');
    // A subsequent click must reach the tree, not an invisible menu overlay.
    await page.locator(`#v3-workspace-tree-host [data-tree-more="project:${pMix}"]`).click();
    await page.waitForSelector(`[data-tree-menu="project:${pMix}"]`, { state: 'visible', timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.waitForSelector(`[data-tree-menu="project:${pMix}"]`, { state: 'detached', timeout: 5000 });
    assert.equal(await focusTreeKey(page), `project:${pMix}`, 'F3: the row can open its menu again after the dialog cycle');
    t.diagnostic('W616-F3: menu DOM count 0 after Move dialog Escape; focus returns to project row and the row menu reopens');

    // --- W615-F1 (before): drop repo:r2 (gamma-api) BEFORE chat:c1 (zeta chat) -----
    const from = page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-open="repo:r2"]`);
    const to = page.locator(`#v3-workspace-tree-host [data-tree-row="chat:${c1}"]`);
    assert.equal(await bringPairIntoView(page, from, to), true, 'F1 before rows visible together');
    await beginPointerDrag(page, from);
    await moveToRow(page, to, 0.1);
    await page.waitForFunction((key) => document.querySelector(`[data-tree-row="${key}"]`)?.getAttribute('data-tree-drop') === 'before', `chat:${c1}`, { timeout: 5000 });
    await page.mouse.up();
    await page.waitForFunction(({ pid, expected }) => {
      const host = document.querySelector(`.wt-item[data-tree-key="project:${pid}"] > .wt-children`);
      return host && JSON.stringify([...host.children].map((el) => el.dataset.treeKey)) === JSON.stringify(expected);
    }, { pid: pMix, expected: ['repo:r1', 'repo:r2', `chat:${c1}`, `chat:${c2}`] }, { timeout: 8000 });
    const afterBeforeDrop = await mixChildrenInDom();
    const snapF1 = await ctx.snapshot(windowId);
    assert.deepEqual(afterBeforeDrop, ['repo:r1', 'repo:r2', `chat:${c1}`, `chat:${c2}`], 'F1 before: moved repo lands exactly where the before line showed');
    assert.deepEqual(childKeys(snapF1, `project:${pMix}`), ['repo:r1', 'repo:r2', `chat:${c1}`, `chat:${c2}`], 'F1 before: server order equals the DOM / indicator');
    assert.equal(itemByKey(snapF1, 'repo:r2').parentId, `project:${pMix}`);
    t.diagnostic(`W616-F1 before: indicator before chat:${c1}; resulting project children = ${afterBeforeDrop.join(', ')}`);

    // --- W615-F1 (after): same mixed tie set on a fresh project, drop AFTER the target -
    await page.locator(`#v3-workspace-tree-host [data-tree-toggle="project:${pAfter}"]`).click();
    await page.waitForSelector(`#v3-workspace-tree-host [data-tree-open="repo:r3"]`, { state: 'visible', timeout: 8000 });
    assert.deepEqual(await afterChildrenInDom(), ['repo:r3', `chat:${c3}`, `chat:${c4}`, 'repo:r4'], 'second fixture starts as the same mixed equal-position order');
    const afterFrom = page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-open="repo:r4"]`);
    const afterTo = page.locator(`#v3-workspace-tree-host [data-tree-row="chat:${c3}"]`);
    assert.equal(await bringPairIntoView(page, afterFrom, afterTo), true, 'F1 after rows visible together');
    await beginPointerDrag(page, afterFrom);
    await moveToRow(page, afterTo, 0.9);
    await page.waitForFunction((key) => document.querySelector(`[data-tree-row="${key}"]`)?.getAttribute('data-tree-drop') === 'after', `chat:${c3}`, { timeout: 5000 });
    await page.mouse.up();
    await page.waitForFunction(({ pid, expected }) => {
      const host = document.querySelector(`.wt-item[data-tree-key="project:${pid}"] > .wt-children`);
      return host && JSON.stringify([...host.children].map((el) => el.dataset.treeKey)) === JSON.stringify(expected);
    }, { pid: pAfter, expected: ['repo:r3', `chat:${c3}`, 'repo:r4', `chat:${c4}`] }, { timeout: 8000 });
    const afterAfterDrop = await afterChildrenInDom();
    const snapF1After = await ctx.snapshot(windowId);
    assert.deepEqual(afterAfterDrop, ['repo:r3', `chat:${c3}`, 'repo:r4', `chat:${c4}`], 'F1 after: moved repo lands exactly where the after line showed');
    assert.deepEqual(childKeys(snapF1After, `project:${pAfter}`), ['repo:r3', `chat:${c3}`, 'repo:r4', `chat:${c4}`], 'F1 after: server order equals the DOM / indicator');
    t.diagnostic(`W616-F1 after: indicator after chat:${c3}; resulting project children = ${afterAfterDrop.join(', ')}`);

    // --- W615-F2: drag repo:r1 (alpha-api) INTO Other Project (pOther) must be refused -
    const revBeforeF2 = snapF1After.revision;
    const movesBeforeF2 = diag.moves.length;
    const repoFrom = page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-open="repo:r1"]`);
    const otherRow = page.locator(`#v3-workspace-tree-host [data-tree-row="project:${pOther}"]`);
    assert.equal(await bringPairIntoView(page, repoFrom, otherRow), true, 'F2 rows visible together');
    await beginPointerDrag(page, repoFrom);
    await moveToRow(page, otherRow, 0.5);
    await page.waitForFunction((key) => document.querySelector(`[data-tree-row="${key}"]`)?.getAttribute('data-tree-drop-invalid') === 'true', `project:${pOther}`, { timeout: 5000 });
    const invalidF2 = await page.evaluate((key) => {
      const row = document.querySelector(`[data-tree-row="${key}"]`);
      return { invalid: row?.getAttribute('data-tree-drop-invalid'), drop: row?.getAttribute('data-tree-drop') };
    }, `project:${pOther}`);
    assert.equal(invalidF2.invalid, 'true', 'F2: a foreign project shows the invalid drop outline');
    assert.equal(invalidF2.drop, null, 'F2: no inside/before/after drop indicator is promised for a foreign project');
    await page.mouse.up();
    await page.waitForFunction(() => (document.querySelector('[data-tree-live]')?.textContent || '').includes('own project'), null, { timeout: 5000 });
    const liveF2 = await liveText(page);
    assert.ok(liveF2.includes('own project'), `F2: aria-live explains the refusal (got: ${liveF2})`);
    assert.equal(diag.moves.length, movesBeforeF2, 'F2: no POST /workspace-tree/move was sent for the refused drop');
    const snapF2 = await ctx.snapshot(windowId);
    assert.equal(snapF2.revision, revBeforeF2, 'F2: refused drop leaves the revision unchanged');
    const repoNode = itemByKey(snapF2, 'repo:r1');
    assert.equal(repoNode.parentId, `project:${pMix}`, 'F2: display placement stays under the canonical project');
    assert.equal(repoNode.projectId, pMix, 'F2: canonical membership still says the original project');
    assert.equal(ctx.db.prepare('SELECT project_id FROM repositories WHERE id = ?').get('r1').project_id, pMix, 'F2: canonical repositories.project_id is unchanged');
    assert.equal(hasExpanded(snapF2, windowId, `project:${pOther}`), false, 'F2: the foreign project was not auto-expanded');
    assert.ok(await page.locator(`#v3-workspace-tree-host .wt-item[data-tree-key="project:${pMix}"] .wt-children [data-tree-key="repo:r1"]`).count() >= 1, 'F2: repo is still visibly nested under its own project');
    assert.equal(await focusTreeKey(page), 'repo:r1', 'F2: focus returns to the dragged repo row');
    // Opening the repo still selects its canonical project.
    await page.locator(`#v3-workspace-tree-host [data-tree-open="repo:r1"]`).click();
    await page.waitForFunction((pid) => new URL(location.href).searchParams.get('projectId') === pid, pMix, { timeout: 10000 });
    assert.equal(new URL(page.url()).searchParams.get('projectId'), pMix, 'F2: clicking the repo opens its canonical project');
    t.diagnostic(`W616-F2: foreign-project drop invalid; live="${liveF2.replace(/\s+/g, ' ').trim()}"; parentId=${repoNode.parentId}; projectId=${repoNode.projectId}; 0 move POSTs; route projectId=${pMix}`);

    assert.deepEqual(diag.pageErrors, [], 'no page errors in the W615-finding regression journey');
    assert.deepEqual(diag.treeFailures, [], 'no workspace-tree HTTP failures in the W615-finding regression journey');
  } finally {
    try { await browser?.close(); } catch { /* best effort */ }
    await ctx.close();
  }
});
