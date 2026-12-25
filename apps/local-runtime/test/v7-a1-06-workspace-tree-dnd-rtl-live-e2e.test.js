// V7-A1-06 (SW-610) — opt-in live Chromium E2E: pointer drag/drop, exact
// rollback, hover-expand preview, pin reorder/unpin, cross-scope impact
// preview (token + keep), and Arabic/RTL at 1440 + 390 with no overflow.
//
// Default runs skip. Keychain-free and isolated: in-memory SQLite, loopback
// server on a dynamic port, no credential/Keychain/SecureStore imports.
//
//   SHALL_W610_WORKSPACE_TREE_DND_RTL=1 \
//   SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
//   SHALL_W610_SCREENSHOT_DIR=/tmp/w610-tree-shots \
//   node --test apps/local-runtime/test/v7-a1-06-workspace-tree-dnd-rtl-live-e2e.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const RUN = process.env.SHALL_W610_WORKSPACE_TREE_DND_RTL === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR = process.env.SHALL_W610_SCREENSHOT_DIR || '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN ? loadPlaywright() : null;
const SKIP = !RUN
  ? 'opt-in live Chromium E2E: set SHALL_W610_WORKSPACE_TREE_DND_RTL=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate, label = 'condition', tries = 120) {
  for (let i = 0; i < tries; i += 1) {
    let value;
    try { value = await predicate(); } catch { value = false; }
    if (value) return value;
    await sleep(60);
  }
  assert.fail(`timed out waiting for ${label}`);
}

async function startRuntime() {
  const { createApp } = await import('../src/app.js');
  const { serve } = await import('@hono/node-server');
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  const { app, db, bootstrap } = runtime;
  const dir = mkdtempSync(join(tmpdir(), 'shall-w610-tree-dnd-'));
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
    let parsed = null; try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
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
  return { runtime, app, db, bootstrap, base, call, snapshot, revision, close, dir };
}

function childKeys(snapshot, parentId) {
  return snapshot.items
    .filter((item) => item.parentId === parentId)
    .sort((a, b) => (a.position - b.position) || String(a.key).localeCompare(String(b.key)))
    .map((item) => item.key);
}
function itemByKey(snapshot, key) { return snapshot.items.find((item) => item.key === key) || null; }
function hasExpanded(snapshot, windowId, key) {
  return Boolean(snapshot.windows && snapshot.windows[windowId] && (snapshot.windows[windowId].expandedIds || []).includes(key));
}
const shot = async (page, name) => {
  if (!SCREENSHOT_DIR) return;
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SCREENSHOT_DIR, name) });
};

async function center(box) { return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; }

/** Scroll the tree host so source + target rows are both inside its visible window. */
async function bringPairIntoView(page, sourceLocator, targetLocator) {
  await sourceLocator.scrollIntoViewIfNeeded();
  await targetLocator.scrollIntoViewIfNeeded();
  for (let i = 0; i < 4; i += 1) {
    const hb = await page.locator('#v3-workspace-tree-host').boundingBox();
    const sb = await sourceLocator.boundingBox();
    const tb = await targetLocator.boundingBox();
    if (!hb || !sb || !tb) return false;
    const inside = (b) => b.y >= hb.y - 1 && b.y + b.height <= hb.y + hb.height + 1;
    const margin = 16;
    const safelyInside = (b) => b.y >= hb.y + margin && b.y + b.height <= hb.y + hb.height - margin;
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
  // Cross the 6px drag threshold: long-press timer is cancelled, drag begins.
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
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error' && /workspace-tree|workspaceTree/i.test(message.text())) pageErrors.push(message.text()); });
  page.on('response', (response) => {
    if (response.url().includes('/workspace-tree') && response.status() >= 400) treeFailures.push(`${response.status()} ${response.url()}`);
  });
  return { pageErrors, treeFailures };
}

// ---------------------------------------------------------------------------
// 1. Pointer DnD journey
// ---------------------------------------------------------------------------
test('SW-610 live Chromium: tree pointer DnD (reorder, hover-expand inside, pin reorder/unpin, invalid cycle/duplicate, 409 rollback, cross-scope preview + keep)', { skip: SKIP }, async (t) => {
  const ctx = await startRuntime();
  const { call, db, bootstrap } = ctx;
  let browser; let context; let page;
  try {
    const ws1 = bootstrap.workspaceId;
    const orgId = db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(ws1).org_id;
    const ws2Res = await call('POST', '/api/v1/workspaces', { name: 'Second Workspace', organizationId: orgId });
    assert.equal(ws2Res.status, 201, JSON.stringify(ws2Res.body));
    const ws2 = ws2Res.body.workspace.id;

    const mkProject = async (name) => {
      const res = await call('POST', '/api/v1/projects', { name, workspaceId: ws1 });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.project.id;
    };
    const p1 = await mkProject('Alpha One');
    const p2 = await mkProject('Beta Two');
    const p3 = await mkProject('Gamma Three');
    const mkChat = async (projectId, title) => {
      const res = await call('POST', '/api/v1/conversations', { projectId, title });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.id;
    };
    const chat1 = await mkChat(p1, 'Alpha chat');
    const chat2 = await mkChat(p1, 'Alpha second chat');
    const folderRes = await call('POST', '/api/v1/workspace-tree/create-folder', { workspaceId: ws1, name: 'Inbox', parentId: `workspace:${ws1}`, expectedRevision: await ctx.revision() });
    assert.equal(folderRes.status, 200, JSON.stringify(folderRes.body));
    const f1 = folderRes.body.result.folder.key;
    const dupRes = await call('POST', '/api/v1/workspace-tree/create-folder', { workspaceId: ws1, name: 'Inbox', parentId: `project:${p1}`, expectedRevision: await ctx.revision() });
    assert.equal(dupRes.status, 200, JSON.stringify(dupRes.body));
    const fdup = dupRes.body.result.folder.key;
    const gcRes = await call('POST', '/api/v1/workspace-tree/create-chat', { workspaceId: ws1, title: 'Inbox note', parentId: f1, expectedRevision: await ctx.revision() });
    assert.equal(gcRes.status, 200, JSON.stringify(gcRes.body));
    const gc1 = gcRes.body.result.chat.key;
    let rev = await ctx.revision();
    for (const key of [`project:${p1}`, `project:${p2}`]) {
      const pinRes = await call('POST', '/api/v1/workspace-tree/pin', { workspaceId: ws1, key, pinned: true, expectedRevision: rev });
      assert.equal(pinRes.status, 200, JSON.stringify(pinRes.body));
      rev = await ctx.revision();
    }
    db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, status, created_at, conversation_id) VALUES (?,?,?,?,?,?)')
      .run('run_w610', p1, 'a still-running prompt', 'running', new Date().toISOString(), chat1);

    browser = await playwright.chromium.launch({ headless: true });
    context = await browser.newContext({ viewport: { width: 1440, height: 1200 } });
    page = await context.newPage();
    const diag = attachDiagnostics(page);

    await page.goto(`${ctx.base}/v3?workspaceId=${encodeURIComponent(ws1)}&experience=chat&view=chat`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-workspace-tree-host [data-tree-pane="1"]', { state: 'visible', timeout: 30000 });
    await page.waitForSelector(`#v3-workspace-tree-host [data-tree-row="workspace:${ws1}"]`, { state: 'visible', timeout: 30000 });
    await page.waitForSelector(`#v3-workspace-tree-host [data-tree-key="project:${p1}"]`, { state: 'visible', timeout: 30000 });
    assert.ok(await page.locator(`#v3-workspace-tree-host [data-tree-row="workspace:${ws2}"]`).count() === 1, 'both accessible workspace roots are rendered (all workspaces scope)');
    const windowId = await page.evaluate(() => sessionStorage.getItem('shall.v3.workspaceTree.windowId'));
    assert.ok(windowId, 'page window id exists');

    // --- Pin reorder (device-local pin order) + unpin control -----------------
    const pinSel = '#v3-workspace-tree-host [data-tree-pin]';
    const initialPins = await page.$$eval(pinSel, (els) => els.map((el) => el.dataset.treePin));
    assert.equal(initialPins.length, 2, 'two pinned references rendered');
    const pinFrom = initialPins[1]; const pinTo = initialPins[0];
    await page.locator(`#v3-workspace-tree-host [data-tree-pin="${pinFrom}"]`).scrollIntoViewIfNeeded();
    const pinBox = await page.locator(`#v3-workspace-tree-host [data-tree-pin="${pinFrom}"] .wt-pin-open`).boundingBox();
    const pinStart = await center(pinBox);
    await page.mouse.move(pinStart.x, pinStart.y);
    await page.mouse.down();
    await page.mouse.move(pinStart.x + 8, pinStart.y + 3, { steps: 2 });
    await page.mouse.move(pinStart.x + 8, pinStart.y + 3, { steps: 1 });
    // Hover the first pin's leading half (LTR => before).
    const targetChip = await page.locator(`#v3-workspace-tree-host [data-tree-pin="${pinTo}"]`).boundingBox();
    const pinX = targetChip.x + Math.min(8, Math.max(4, targetChip.width * 0.2));
    const pinY = targetChip.y + targetChip.height / 2;
    await page.mouse.move(pinX, pinY, { steps: 10 });
    await page.mouse.move(pinX, pinY, { steps: 1 });
    await page.waitForFunction((key) => document.querySelector(`[data-tree-pin="${key}"]`)?.getAttribute('data-tree-pin-drop') === 'before', pinTo, { timeout: 5000 });
    await shot(page, 'pin-reorder-indicator.png');
    await page.mouse.up();
    await page.waitForFunction((pair) => {
      const els = [...document.querySelectorAll('#v3-workspace-tree-host [data-tree-pin]')];
      return els.length === pair.length && els.every((el, i) => el.dataset.treePin === pair[i]);
    }, [pinFrom, pinTo], { timeout: 8000 });
    const storedOrder = await page.evaluate(() => JSON.parse(localStorage.getItem('shall.v3.workspaceTree.pinOrder') || '[]'));
    assert.deepEqual(storedOrder.slice(0, 2), [pinFrom, pinTo], 'pin order persisted device-locally');
    assert.ok((await page.locator('[data-tree-notice]').textContent()).includes('Moved pin'), 'pin reorder is announced');
    // Unpin via the visible × control.
    await page.locator(`#v3-workspace-tree-host [data-tree-unpin="${pinTo}"]`).click();
    await page.waitForFunction((key) => !document.querySelector(`[data-tree-pin="${key}"]`), pinTo, { timeout: 8000 });
    await until(async () => itemByKey(await ctx.snapshot(windowId), pinTo)?.pinned === false, 'server unpin');
    assert.equal(await page.locator(pinSel).count(), 1, 'one pin remains after explicit unpin');

    // --- Hover-expand a collapsed folder + drop inside ------------------------
    await page.locator(`#v3-workspace-tree-host [data-tree-toggle="project:${p1}"]`).click();
    await page.waitForSelector(`#v3-workspace-tree-host [data-tree-open="chat:${chat1}"]`, { state: 'visible', timeout: 8000 });
    let snap = await ctx.snapshot(windowId);
    assert.equal(hasExpanded(snap, windowId, f1), false, 'Inbox folder starts collapsed');
    const sourceChat = page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-open="chat:${chat1}"]`);
    const folderRow = page.locator(`#v3-workspace-tree-host [data-tree-row="${f1}"]`);
    assert.equal(await bringPairIntoView(page, sourceChat, folderRow), true, 'chat and Inbox row visible together for the drag');
    await beginPointerDrag(page, sourceChat);
    await moveToRow(page, folderRow, 0.5);
    await page.waitForFunction((key) => document.querySelector(`[data-tree-row="${key}"]`)?.getAttribute('data-tree-drop') === 'inside', f1, { timeout: 5000 });
    await page.waitForSelector(`#v3-workspace-tree-host [data-tree-key="${f1}"][data-tree-dragover="1"]`, { state: 'attached', timeout: 5000 });
    snap = await ctx.snapshot(windowId);
    assert.equal(hasExpanded(snap, windowId, f1), false, 'hover-expand is a preview: persisted expandedIds unchanged while dragging');
    assert.ok(await page.locator(`#v3-workspace-tree-host [data-tree-key="${f1}"] [data-tree-key="${gc1}"]`).count() >= 1, 'preview-expanded folder renders its children from index');
    await shot(page, 'desktop-1440-drop-inside-preview.png');
    await page.mouse.up();
    await until(async () => itemByKey(await ctx.snapshot(windowId), `chat:${chat1}`)?.parentId === f1, 'chat moved into folder');
    await until(async () => hasExpanded(await ctx.snapshot(windowId), windowId, f1) === true, 'inside drop persists target expansion');
    await page.waitForFunction((key) => document.querySelector('[data-tree-notice]')?.textContent?.includes('Moved') && document.querySelector('[data-tree-notice]')?.textContent?.includes('Inbox'), null, { timeout: 8000 });
    assert.ok(await page.locator(`#v3-workspace-tree-host [data-tree-key="${f1}"] [data-tree-key="chat:${chat1}"]`).count() >= 1, 'moved row is visible under the expanded folder');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-tree-open')), `chat:${chat1}`, 'focus restored to the moved row');
    assert.equal(await page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-row="chat:${chat1}"]`).count(), 1, 'no duplicate row after move');

    // --- Same-parent reorder: drag Beta Two before Gamma Three -----------------
    const sourceP2 = page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-open="project:${p2}"]`);
    const rowP3 = page.locator(`#v3-workspace-tree-host [data-tree-row="project:${p3}"]`);
    assert.equal(await bringPairIntoView(page, sourceP2, rowP3), true, 'p2 and p3 rows visible together');
    await beginPointerDrag(page, sourceP2);
    await moveToRow(page, rowP3, 0.15);
    await page.waitForFunction((key) => document.querySelector(`[data-tree-row="${key}"]`)?.getAttribute('data-tree-drop') === 'before', `project:${p3}`, { timeout: 5000 });
    await shot(page, 'desktop-1440-drop-before.png');
    await page.mouse.up();
    await until(async () => {
      const order = childKeys(await ctx.snapshot(windowId), `workspace:${ws1}`);
      return order.indexOf(`project:${p2}`) === order.indexOf(`project:${p3}`) - 1;
    }, 'Beta Two reordered immediately before Gamma Three');
    await page.waitForFunction(() => (document.querySelector('[data-tree-notice]')?.textContent || '').includes('Reordered'), null, { timeout: 8000 });
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-tree-open')), `project:${p2}`, 'focus restored after reorder');
    const domOrder = await page.$$eval('#v3-workspace-tree-host [data-tree-role="tree"] .wt-row[data-tree-row^="project:"]', (els) => els.map((el) => el.dataset.treeRow));
    assert.ok(domOrder.indexOf(`project:${p2}`) < domOrder.indexOf(`project:${p3}`), 'DOM order reflects the move');

    // --- Invalid cycle target: drag project onto its own descendant ------------
    const revBeforeCycle = (await ctx.snapshot(windowId)).revision;
    const rowP1 = page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-open="project:${p1}"]`);
    const rowChat2 = page.locator(`#v3-workspace-tree-host [data-tree-row="chat:${chat2}"]`);
    assert.equal(await bringPairIntoView(page, rowP1, rowChat2), true, 'project and its descendant visible together');
    await beginPointerDrag(page, rowP1);
    await moveToRow(page, rowChat2, 0.5);
    await page.waitForFunction((key) => document.querySelector(`[data-tree-row="${key}"]`)?.getAttribute('data-tree-drop-invalid') === 'true', `chat:${chat2}`, { timeout: 5000 });
    await page.mouse.up();
    await page.waitForFunction(() => (document.querySelector('[data-tree-live]')?.textContent || '').toLowerCase().includes('subtree'), null, { timeout: 5000 });
    await sleep(200);
    assert.equal((await ctx.snapshot(windowId)).revision, revBeforeCycle, 'invalid cycle drop never reaches the server');
    assert.equal(itemByKey(await ctx.snapshot(windowId), `project:${p1}`).parentId, `workspace:${ws1}`, 'project still at workspace root');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-tree-open')), `project:${p1}`, 'focus returned after invalid drop');

    // --- Duplicate sibling target: drag Inbox folder (inside Alpha) to root ---
    const revBeforeDup = (await ctx.snapshot(windowId)).revision;
    const rowDup = page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-open="${fdup}"]`);
    const rowRoot1 = page.locator(`#v3-workspace-tree-host [data-tree-row="workspace:${ws1}"]`);
    assert.equal(await bringPairIntoView(page, rowDup, rowRoot1), true, 'duplicate folder and workspace root visible together');
    await beginPointerDrag(page, rowDup);
    await moveToRow(page, rowRoot1, 0.5);
    await page.waitForFunction((key) => document.querySelector(`[data-tree-row="${key}"]`)?.getAttribute('data-tree-drop-invalid') === 'true', `workspace:${ws1}`, { timeout: 5000 });
    await page.mouse.up();
    await page.waitForFunction(() => (document.querySelector('[data-tree-live]')?.textContent || '').toLowerCase().includes('sibling'), null, { timeout: 5000 });
    await sleep(200);
    assert.equal((await ctx.snapshot(windowId)).revision, revBeforeDup, 'duplicate-target drop never reaches the server');
    assert.equal(itemByKey(await ctx.snapshot(windowId), fdup).parentId, `project:${p1}`, 'duplicate folder stayed in its original parent');

    // --- Revision conflict: optimistic move rolled back exactly ----------------
    const revBeforeConflict = (await ctx.snapshot(windowId)).revision;
    const orderBeforeConflict = childKeys(await ctx.snapshot(windowId), `workspace:${ws1}`);
    const rowP3b = page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-open="project:${p3}"]`);
    const rowP2b = page.locator(`#v3-workspace-tree-host [data-tree-row="project:${p2}"]`);
    assert.equal(await bringPairIntoView(page, rowP3b, rowP2b), true, 'p3 and p2 visible together for rollback');
    await beginPointerDrag(page, rowP3b);
    await moveToRow(page, rowP2b, 0.15);
    await page.waitForFunction((key) => document.querySelector(`[data-tree-row="${key}"]`)?.getAttribute('data-tree-drop') === 'before', `project:${p2}`, { timeout: 5000 });
    // Out-of-band write bumps the content revision while the pointer is held.
    const bump = await call('POST', '/api/v1/workspace-tree/create-folder', { workspaceId: ws1, name: 'Bump Folder', parentId: `workspace:${ws1}`, expectedRevision: revBeforeConflict });
    assert.equal(bump.status, 200, JSON.stringify(bump.body));
    await page.mouse.up();
    await page.waitForSelector('[data-tree-error]', { state: 'visible', timeout: 8000 });
    const errorText = await page.locator('[data-tree-error]').textContent();
    assert.ok(/rolled back/i.test(errorText) && /changed elsewhere/i.test(errorText), `conflict notice explains rollback: ${errorText}`);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-tree-open')), `project:${p3}`, 'focus restored to the dragged row after rollback');
    const snapAfterConflict = await ctx.snapshot(windowId);
    assert.ok(snapAfterConflict.revision > revBeforeConflict, 'server revision advanced by the out-of-band write');
    const conflictOrder = childKeys(snapAfterConflict, `workspace:${ws1}`);
    assert.deepEqual(conflictOrder.filter((key) => orderBeforeConflict.includes(key)), orderBeforeConflict, 'rolled-back order of the pre-existing rows matches the pre-drag order exactly');
    assert.equal(conflictOrder.length, orderBeforeConflict.length + 1, 'only the out-of-band folder was added to the parent');
    assert.ok(snapAfterConflict.items.some((item) => item.label === 'Bump Folder'), 'fresh server snapshot reloaded after the conflict');
    assert.ok(await page.locator('#v3-workspace-tree-host .wt-label', { hasText: 'Bump Folder' }).count() >= 1, 'fresh snapshot rendered');
    assert.ok(diag.treeFailures.some((entry) => entry.startsWith('409 ') && entry.includes('/workspace-tree/move')), 'the 409 came from the stale move');

    // --- Cross-scope drop opens the real impact preview; keep is required ------
    // Collapse Alpha's subtree so both its row and the second workspace root fit on screen.
    if ((await page.locator(`#v3-workspace-tree-host [data-tree-toggle="project:${p1}"]`).getAttribute('aria-expanded')) === 'true') {
      await page.locator(`#v3-workspace-tree-host [data-tree-toggle="project:${p1}"]`).click();
      await page.waitForFunction((key) => document.querySelector(`[data-tree-key="${key}"]`)?.getAttribute('aria-expanded') === 'false', `project:${p1}`, { timeout: 8000 });
    }
    const revBeforeCross = (await ctx.snapshot(windowId)).revision;
    const rowP1cross = page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-open="project:${p1}"]`);
    const rowRoot2 = page.locator(`#v3-workspace-tree-host [data-tree-row="workspace:${ws2}"]`);
    assert.equal(await bringPairIntoView(page, rowP1cross, rowRoot2), true, 'p1 and second workspace root visible together');
    await beginPointerDrag(page, rowP1cross);
    await moveToRow(page, rowRoot2, 0.5);
    await page.mouse.up();
    await page.waitForSelector('[data-tree-impact-dialog][data-tree-impact-action="move"]', { state: 'visible', timeout: 10000 });
    assert.equal(itemByKey(await ctx.snapshot(windowId), `project:${p1}`).workspaceId, ws1, 'no move before the preview is confirmed');
    const impactText = await page.locator('[data-tree-impact-dialog]').textContent();
    for (const fragment of ['Active work', 'History', 'Memory', 'Permissions', 'Dependencies', 'Keep existing active work running']) assert.ok(impactText.includes(fragment), `impact dialog shows ${fragment}`);
    assert.equal(await page.locator('#wt-impact-confirm').isDisabled(), true, 'confirm disabled until explicit keep for active work');
    await shot(page, 'desktop-1440-cross-scope-impact-preview.png');
    await page.locator('#wt-impact-keep').check();
    assert.equal(await page.locator('#wt-impact-confirm').isDisabled(), false, 'confirm enabled after keep');
    await page.locator('#wt-impact-confirm').click();
    await until(async () => itemByKey(await ctx.snapshot(windowId), `project:${p1}`).workspaceId === ws2, 'project moved cross-workspace after preview+keep');
    const runRow = db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get('run_w610');
    assert.equal(runRow.status, 'running', 'keep leaves the active run running — never stopped');
    await page.waitForFunction(() => (document.querySelector('[data-tree-notice]')?.textContent || '').includes('Moved'), null, { timeout: 8000 });
    assert.ok((await ctx.snapshot(windowId)).revision > revBeforeCross, 'cross-scope move wrote with the preview token');

    await shot(page, 'desktop-1440-final.png');
    assert.deepEqual(diag.pageErrors, [], 'no page errors');
    assert.deepEqual(diag.treeFailures.filter((entry) => !entry.startsWith('409 ')), [], 'no unexpected workspace-tree HTTP failures');
    t.diagnostic(`w610 DnD: 409 conflicts=${diag.treeFailures.length}; window=${windowId}`);
  } finally {
    try { await browser?.close(); } catch { /* best effort */ }
    await ctx.close();
  }
});

// ---------------------------------------------------------------------------
// 2. Arabic / RTL at 1440 + 390
// ---------------------------------------------------------------------------
test('SW-610 live Chromium Arabic/RTL: tree chrome/smart views/status/menu/dialog are Arabic under dir=rtl at 1440 and 390 with no horizontal overflow, RTL drag works', { skip: SKIP }, async (t) => {
  const ctx = await startRuntime();
  const { call, db, bootstrap } = ctx;
  let browser; let context; let page;
  try {
    const ws1 = bootstrap.workspaceId;
    const pRes = await call('POST', '/api/v1/projects', { name: 'Alpha One', workspaceId: ws1 });
    assert.equal(pRes.status, 201, JSON.stringify(pRes.body));
    const p1 = pRes.body.project.id;
    const p2Res = await call('POST', '/api/v1/projects', { name: 'Beta Two', workspaceId: ws1 });
    assert.equal(p2Res.status, 201, JSON.stringify(p2Res.body));
    const p2 = p2Res.body.project.id;
    const chatRes = await call('POST', '/api/v1/conversations', { projectId: p1, title: 'Alpha chat' });
    assert.equal(chatRes.status, 201, JSON.stringify(chatRes.body));
    const chat1 = chatRes.body.id;
    db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, status, created_at, conversation_id) VALUES (?,?,?,?,?,?)')
      .run('run_w610_ar', p1, 'a still-running prompt', 'running', new Date().toISOString(), chat1);
    const folderRes = await call('POST', '/api/v1/workspace-tree/create-folder', { workspaceId: ws1, name: 'Inbox', parentId: `workspace:${ws1}`, expectedRevision: await ctx.revision() });
    assert.equal(folderRes.status, 200, JSON.stringify(folderRes.body));
    const f1 = folderRes.body.result.folder.key;
    let rev = await ctx.revision();
    const pinRes = await call('POST', '/api/v1/workspace-tree/pin', { workspaceId: ws1, key: `project:${p1}`, pinned: true, expectedRevision: rev });
    assert.equal(pinRes.status, 200, JSON.stringify(pinRes.body));

    browser = await playwright.chromium.launch({ headless: true });
    context = await browser.newContext({ viewport: { width: 1440, height: 1200 } });
    page = await context.newPage();
    const diag = attachDiagnostics(page);
    await page.goto(`${ctx.base}/v3?workspaceId=${encodeURIComponent(ws1)}&experience=chat&view=chat`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-workspace-tree-host [data-tree-pane="1"]', { state: 'visible', timeout: 30000 });
    await page.waitForSelector(`#v3-workspace-tree-host [data-tree-key="project:${p1}"]`, { state: 'visible', timeout: 30000 });
    assert.equal(await page.locator('#v3-workspace-tree-host .wt-pane-title').textContent(), 'Workspace tree', 'English default before switching');

    // Runtime locale switch must re-render the existing tree (no reload).
    await page.locator('#v3-quick-locale').click();
    await page.waitForFunction(() => document.documentElement.lang === 'ar' && document.documentElement.dir === 'rtl', null, { timeout: 10000 });
    await page.waitForFunction(() => document.querySelector('#v3-workspace-tree-host .wt-pane-title')?.textContent === 'شجرة مساحة العمل', null, { timeout: 10000 });
    const windowId = await page.evaluate(() => sessionStorage.getItem('shall.v3.workspaceTree.windowId'));

    const arState = await page.evaluate(() => {
      const host = document.querySelector('#v3-workspace-tree-host');
      const label = host.querySelector('.wt-label');
      return {
        paneTitle: host.querySelector('.wt-pane-title')?.textContent || '',
        paneAria: host.querySelector('.wt-pane')?.getAttribute('aria-label') || '',
        smart: [...host.querySelectorAll('.wt-smart-label')].map((el) => el.textContent),
        counts: [...host.querySelectorAll('.wt-smart-count')].map((el) => Number(el.textContent)),
        destination: host.querySelector('.wt-destination-kicker')?.textContent || '',
        // W761-F6: the tree search row reuses `.wt-scope-label` and renders
        // before the scope row; target the scope <label for="wt-scope-select">.
        scopeLabel: host.querySelector('label.wt-scope-label[for="wt-scope-select"]')?.textContent || '',
        searchLabel: host.querySelector('label.wt-scope-label[for="wt-search-input"]')?.textContent || '',
        modes: [...host.querySelectorAll('.wt-mode-btn')].map((el) => el.textContent),
        moreAria: host.querySelector(`[data-tree-more="project:${document.querySelector('[data-tree-kind="project"]')?.dataset.treeKey?.split(':')[1] || 'x'}"]`)?.getAttribute('aria-label') || '',
        firstMoreAria: host.querySelector('[data-tree-more]')?.getAttribute('aria-label') || '',
        labelDir: label?.getAttribute('dir') || '',
        computedDir: getComputedStyle(host.querySelector('.wt-tree') || host).direction,
        pinnedTitle: host.querySelector('.wt-pins-title')?.textContent || '',
        statusText: host.querySelector('.wt-status-text')?.textContent || '',
      };
    });
    assert.equal(arState.paneTitle, 'شجرة مساحة العمل');
    assert.equal(arState.paneAria, 'شجرة مساحة العمل');
    assert.deepEqual(arState.smart, ['كل مساحات العمل', 'الأحدث', 'قيد التشغيل الآن', 'يحتاج انتباهي', 'محجوب', 'المفضلة', 'المجدولة', 'المؤرشفة']);
    assert.equal(arState.smart.length, 8, 'all eight smart views localized');
    assert.ok(arState.counts.every((n) => Number.isFinite(n)), 'smart counts remain numbers');
    assert.equal(arState.destination, 'الوجهة الحالية');
    assert.equal(arState.scopeLabel, 'نطاق الشجرة');
    assert.equal(arState.searchLabel, 'بحث', 'the shared-class search label is the search label, not Tree scope');
    assert.deepEqual(arState.modes, ['الدردشة', 'الكود', 'استوديو الألعاب']);
    assert.ok(arState.firstMoreAria.includes('إجراءات أخرى'), 'row action aria is Arabic');
    assert.equal(arState.labelDir, 'auto', 'user labels are direction-isolated');
    assert.equal(arState.computedDir, 'rtl', 'tree computes direction rtl');
    assert.ok(arState.pinnedTitle.startsWith('المثبّتة'));
    assert.ok(arState.statusText.length > 0 && /[\u0600-\u06FF]/.test(arState.statusText), 'status text Arabic');
    await page.evaluate(() => document.querySelector('#v3-workspace-tree-host .wt-tree')?.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(120);
    await shot(page, 'desktop-1440-ar.png');

    // Arabic menu opens, fits the viewport, Escape returns focus.
    await page.locator(`#v3-workspace-tree-host [data-tree-more="project:${p1}"]`).click();
    await page.waitForSelector(`[data-tree-menu="project:${p1}"]`, { state: 'visible' });
    const menuText = await page.locator(`[data-tree-menu="project:${p1}"]`).textContent();
    assert.ok(menuText.includes('نقل إلى…') && menuText.includes('أرشفة…') && menuText.includes('نسخ الرابط') && !menuText.includes('Move to'), 'menu labels Arabic only');
    const menuBox = await page.locator(`[data-tree-menu="project:${p1}"]`).boundingBox();
    assert.ok(menuBox.x >= -1 && menuBox.x + menuBox.width <= 1440 + 1, `Arabic menu fits the 1440 viewport (${JSON.stringify(menuBox)})`);
    await shot(page, 'desktop-1440-ar-menu.png');
    await page.keyboard.press('Escape');
    await page.waitForSelector(`[data-tree-menu="project:${p1}"]`, { state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-tree-open')), `project:${p1}`, 'Escape returns focus in RTL');

    // RTL pointer drag: reorder the later project before the earlier one (Y-based, direction-safe).
    const orderBefore = childKeys(await ctx.snapshot(windowId), `workspace:${ws1}`);
    const firstProject = orderBefore.indexOf(`project:${p1}`) < orderBefore.indexOf(`project:${p2}`) ? p1 : p2;
    const laterProject = firstProject === p1 ? p2 : p1;
    const rowFromRtl = page.locator(`#v3-workspace-tree-host [data-tree-role="tree"] [data-tree-open="project:${laterProject}"]`);
    const rowToRtl = page.locator(`#v3-workspace-tree-host [data-tree-row="project:${firstProject}"]`);
    assert.equal(await bringPairIntoView(page, rowFromRtl, rowToRtl), true, 'RTL drag rows visible together');
    await beginPointerDrag(page, rowFromRtl);
    await moveToRow(page, rowToRtl, 0.15);
    await page.waitForFunction((key) => document.querySelector(`[data-tree-row="${key}"]`)?.getAttribute('data-tree-drop') === 'before', `project:${firstProject}`, { timeout: 5000 });
    await page.mouse.up();
    await until(async () => {
      const order = childKeys(await ctx.snapshot(windowId), `workspace:${ws1}`);
      return order.indexOf(`project:${laterProject}`) < order.indexOf(`project:${firstProject}`);
    }, 'RTL drag reorder persisted');
    await page.waitForFunction(() => (document.querySelector('[data-tree-notice]')?.textContent || '').includes('أُعيد ترتيب'), null, { timeout: 8000 });

    // 1440: no horizontal overflow.
    const overflow1440 = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, inner: window.innerWidth }));
    assert.ok(overflow1440.doc <= overflow1440.inner + 1, `no horizontal page overflow at 1440 RTL (${overflow1440.doc} <= ${overflow1440.inner})`);
    const hostBox1440 = await page.locator('#v3-workspace-tree-host').boundingBox();
    assert.ok(hostBox1440.x >= -1 && hostBox1440.x + hostBox1440.width <= 1440 + 1, 'tree host inside 1440 viewport');

    // 390: RTL drawer opens from the (mirrored) right, tree fits, no overflow.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    await page.locator('#v3-menu').click();
    await page.waitForFunction(() => document.querySelector('#v3-app')?.classList.contains('sidebar-open'), null, { timeout: 10000 });
    await page.waitForTimeout(400);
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
    assert.ok(drawer.sidebar.right <= 390 + 1 && drawer.sidebar.left >= -1, 'drawer inside 390 viewport');
    assert.ok(drawer.host.left >= -1 && drawer.host.right <= 390 + 1, `tree host fits 390 RTL (${JSON.stringify(drawer.host)})`);
    assert.ok(drawer.host.scrollWidth <= drawer.host.clientWidth + 1, 'tree host has no horizontal overflow at 390 RTL');
    assert.ok(drawer.doc <= drawer.inner + 1, `no page horizontal overflow at 390 RTL (${drawer.doc} <= ${drawer.inner})`);
    assert.equal(drawer.paneTitle, 'شجرة مساحة العمل', 'Arabic title survives at 390');
    await page.evaluate(() => document.querySelector('#v3-workspace-tree-host .wt-tree')?.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(120);
    await shot(page, 'drawer-390-ar.png');

    // Arabic menu at 390 fits inside the viewport (position clamp by measured width).
    await page.locator(`#v3-workspace-tree-host [data-tree-more="project:${p1}"]`).click();
    await page.waitForSelector(`[data-tree-menu="project:${p1}"]`, { state: 'visible' });
    const menuBox390 = await page.locator(`[data-tree-menu="project:${p1}"]`).boundingBox();
    assert.ok(menuBox390.x >= -1 && menuBox390.x + menuBox390.width <= 390 + 1, `Arabic menu fits the 390 viewport (${JSON.stringify(menuBox390)})`);
    const docWithMenu = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(docWithMenu <= 391, 'no page horizontal overflow with the Arabic menu open at 390');
    await page.keyboard.press('Escape');
    await page.waitForSelector(`[data-tree-menu="project:${p1}"]`, { state: 'detached' });
    // Arabic Move-to dialog at 390 fits the viewport too.
    await page.locator(`#v3-workspace-tree-host [data-tree-more="project:${p1}"]`).click();
    await page.locator(`[data-tree-menu="project:${p1}"] [data-tree-action="move"]`).click();
    await page.waitForSelector('[data-tree-move-dialog]', { state: 'visible', timeout: 8000 });
    const moveText = await page.locator('[data-tree-move-dialog]').textContent();
    assert.ok(moveText.includes('نقل «Alpha One» إلى…') && moveText.includes('انقل إلى هنا'), 'Arabic move dialog');
    assert.equal(await page.locator('#wt-move-list').getAttribute('aria-label'), 'وجهة النقل', 'move listbox aria label Arabic');
    const moveFits = await page.evaluate(() => {
      const box = document.querySelector('[data-tree-move-dialog]').getBoundingClientRect();
      return box.left >= -1 && box.right <= window.innerWidth + 1;
    });
    assert.equal(moveFits, true, 'Arabic move dialog fits 390 viewport');
    await shot(page, 'drawer-390-ar-move-dialog.png');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-tree-move-dialog]', { state: 'detached' });

    assert.deepEqual(diag.pageErrors, [], 'no page errors in Arabic RTL');
    assert.deepEqual(diag.treeFailures, [], 'no workspace-tree HTTP failures in Arabic RTL');
    t.diagnostic(`w610 RTL: arabic chrome + 1440/390 no overflow; window=${windowId}`);
  } finally {
    try { await browser?.close(); } catch { /* best effort */ }
    await ctx.close();
  }
});
