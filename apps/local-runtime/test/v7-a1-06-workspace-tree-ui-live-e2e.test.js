// V7-A1-06 (SW-580) — opt-in live Chromium E2E for the unified workspace tree.
//
// Default runs skip. To run (keychain-free; in-memory SQLite + dynamic port):
//
//   SHALL_V7_WORKSPACE_TREE_UI_E2E=1 \
//   SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
//   SHALL_V7_WORKSPACE_TREE_UI_E2E_SCREENSHOT_DIR=/tmp/wt-e2e-shots \
//   node --test apps/local-runtime/test/v7-a1-06-workspace-tree-ui-live-e2e.test.js
//
// Legacy local owner mode (auth unconfigured) on a real createApp + real
// /v3 shell. The journey: render the tree (status chip, counts, destination),
// expand via the chevron (selection untouched), pin via the ellipsis menu,
// reopen a project chat through the real route, keyboard Shift+F10 / Escape
// focus return, right-click menu, create folder dialog, impact preview with
// the explicit "keep" decision, archive, restore from Archived, and the
// 1440/390/360 layouts with no horizontal overflow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const RUN_LIVE = process.env.SHALL_V7_WORKSPACE_TREE_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR = process.env.SHALL_V7_WORKSPACE_TREE_UI_E2E_SCREENSHOT_DIR || '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live Chromium E2E: set SHALL_V7_WORKSPACE_TREE_UI_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

test('V7-A1-06 live Chromium: workspace tree journey (expand, menu, keyboard, create, impact keep, archive, restore) + widths', { skip: SKIP }, async (t) => {
  const { createApp } = await import('../src/app.js');
  const { serve } = await import('@hono/node-server');
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  const { app, db, bootstrap } = runtime;
  const dir = mkdtempSync(join(tmpdir(), 'shall-w580-tree-e2e-'));
  const port = await reserveLoopbackPort();
  const base = `http://127.0.0.1:${port}`;
  const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
  await once(server, 'listening');

  const call = async (method, path, body) => {
    const res = await app.request(`http://localhost${path}`, {
      method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed = null; try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };

  // Seed through the real HTTP API: workspace (bootstrap default), project, chat.
  const projectRes = await call('POST', '/api/v1/projects', { name: 'Alpha One', workspaceId: bootstrap.workspaceId });
  assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
  const projectId = projectRes.body.project.id;
  const chatRes = await call('POST', '/api/v1/conversations', { projectId, title: 'Existing chat' });
  assert.equal(chatRes.status, 201, JSON.stringify(chatRes.body));
  const chatId = chatRes.body.id;
  db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, status, created_at, conversation_id) VALUES (?,?,?,?,?,?)')
    .run('run_e2e_1', projectId, 'a still-running prompt', 'running', new Date().toISOString(), chatId);

  let browser;
  try {
    browser = await playwright.chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const pageErrors = [];
    const treeFailures = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error' && /workspace-tree|workspaceTree/i.test(message.text())) pageErrors.push(message.text()); });
    page.on('response', (response) => { if (response.url().includes('/workspace-tree') && response.status() >= 400) treeFailures.push(`${response.status()} ${response.url()}`); });

    await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(bootstrap.workspaceId)}&experience=chat&view=chat`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector(`#v3-workspace-tree-host [data-tree-key="project:${projectId}"]`, { state: 'visible', timeout: 30000 });
    await page.waitForSelector('#v3-workspace-tree-host .wt-pane[data-tree-pane="1"]');

    // 1. Unified tree + smart views + status chip + destination.
    const initial = await page.evaluate(() => {
      const host = document.querySelector('#v3-workspace-tree-host');
      const groups = document.querySelector('#v3-sidebar-groups');
      return {
        html: host.innerHTML,
        treeRole: Boolean(host.querySelector('[role="tree"]')),
        treeItems: host.querySelectorAll('[role="treeitem"]').length,
        smartViews: [...host.querySelectorAll('[data-tree-view]')].map((el) => el.dataset.treeView),
        status: host.querySelector('[data-tree-status]')?.dataset.treeStatus || null,
        statusText: host.querySelector('.wt-status-text')?.textContent || '',
        destination: host.querySelector('[data-tree-destination-label]')?.textContent || '',
        duplicateProjectGroup: groups ? Boolean(groups.querySelector('[data-sidebar-group="projects"]')) : null,
      };
    });
    assert.equal(initial.treeRole, true, 'role=tree present');
    assert.ok(initial.treeItems >= 2, 'workspace + project rows');
    assert.deepEqual(initial.smartViews, ['all_workspaces', 'recent', 'running_now', 'needs_attention', 'blocked', 'favorites', 'scheduled', 'archived']);
    assert.equal(initial.status, 'in_progress', 'project derives real running status');
    assert.equal(initial.statusText, 'In Progress');
    assert.ok(initial.destination.includes('Default'), 'current destination shows the workspace');
    assert.equal(initial.duplicateProjectGroup, false, 'the old duplicate projects group is superseded');
    assert.match(initial.html, /--wt-status-color:var\(--blue\)/);

    // 2. Chevron expands without selecting.
    await page.locator(`[data-tree-toggle="project:${projectId}"]`).click();
    await page.waitForSelector(`#v3-workspace-tree-host [data-tree-open="chat:${chatId}"]`, { state: 'visible' });
    const afterExpand = await page.evaluate((pid) => {
      const item = document.querySelector(`[data-tree-key="project:${pid}"]`);
      return { expanded: item.getAttribute('aria-expanded'), selected: item.getAttribute('aria-selected') };
    }, projectId);
    assert.equal(afterExpand.expanded, 'true');
    assert.equal(afterExpand.selected, 'false', 'chevron never selects');

    // 3. Ellipsis menu → Pin (same menu is later opened by right-click / keyboard).
    await page.locator(`[data-tree-more="project:${projectId}"]`).click();
    await page.waitForSelector(`[data-tree-menu="project:${projectId}"]`, { state: 'visible' });
    assert.equal(await page.locator(`[data-tree-menu="project:${projectId}"] [role="menuitem"]`).count() >= 6, true);
    await page.locator(`[data-tree-menu="project:${projectId}"] [data-tree-action="pin"]`).click();
    await page.waitForSelector('#v3-workspace-tree-host .wt-pin-chip', { state: 'visible' });
    assert.ok(await page.locator('#v3-workspace-tree-host .wt-pin-chip').textContent().then((textValue) => textValue.includes('Alpha One')));

    // 4. Reopen the chat through the real route.
    await page.locator(`#v3-workspace-tree-host [data-tree-open="chat:${chatId}"]`).click();
    await page.waitForFunction((cid) => new URLSearchParams(location.search).get('conversationId') === cid, chatId, { timeout: 15000 });
    await page.waitForFunction((cid) => {
      const item = document.querySelector(`[data-tree-key="chat:${cid}"]`);
      return item && item.getAttribute('aria-selected') === 'true';
    }, chatId, { timeout: 15000 });

    // 5. Keyboard: focus a row, Shift+F10 opens the menu, Escape closes and returns focus.
    await page.locator(`[data-tree-row-target="project:${projectId}"]`).focus();
    await page.keyboard.press('Shift+F10');
    await page.waitForSelector(`[data-tree-menu="project:${projectId}"]`, { state: 'visible' });
    await page.keyboard.press('Escape');
    await page.waitForSelector(`[data-tree-menu="project:${projectId}"]`, { state: 'detached' });
    const focusAfterEscape = await page.evaluate(() => document.activeElement?.getAttribute('data-tree-open'));
    assert.equal(focusAfterEscape, `project:${projectId}`, 'Escape returns focus to the row');

    // ArrowDown moves focus to the next visible row without selecting it.
    await page.keyboard.press('ArrowDown');
    const focusAfterArrow = await page.evaluate(() => document.activeElement?.getAttribute('data-tree-open'));
    assert.ok(focusAfterArrow && focusAfterArrow !== `project:${projectId}`, 'ArrowDown moved roving focus');

    // 6. Right-click on a row opens the same menu (empty space does not).
    await page.locator(`[data-tree-row="project:${projectId}"]`).click({ button: 'right' });
    await page.waitForSelector(`[data-tree-menu="project:${projectId}"]`, { state: 'visible' });
    await page.keyboard.press('Escape');
    await page.waitForSelector(`[data-tree-menu="project:${projectId}"]`, { state: 'detached' });

    // 7. Create a folder through the menu dialog.
    await page.locator(`[data-tree-more="workspace:${bootstrap.workspaceId}"]`).click();
    await page.waitForSelector(`[data-tree-menu="workspace:${bootstrap.workspaceId}"]`, { state: 'visible' });
    await page.locator(`[data-tree-menu="workspace:${bootstrap.workspaceId}"] [data-tree-action="newFolder"]`).click();
    await page.waitForSelector('#wt-dialog-name', { state: 'visible' });
    await page.locator('#wt-dialog-name').fill('Live Folder');
    await page.locator('#wt-dialog-confirm').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#v3-workspace-tree-host .wt-label')].some((el) => el.textContent === 'Live Folder'), null, { timeout: 15000 });

    // 8. Archive needs preview + explicit active-work keep.
    await page.locator(`[data-tree-more="project:${projectId}"]`).click();
    await page.locator(`[data-tree-menu="project:${projectId}"] [data-tree-action="archive"]`).click();
    await page.waitForSelector('[data-tree-impact-dialog]', { state: 'visible', timeout: 15000 });
    const dialogText = await page.locator('[data-tree-impact-dialog]').textContent();
    for (const fragment of ['Active work', 'History', 'Memory', 'Permissions', 'Dependencies', 'Keep existing active work running']) {
      assert.ok(dialogText.includes(fragment), `impact dialog shows ${fragment}`);
    }
    assert.equal(await page.locator('#wt-impact-confirm').isDisabled(), true, 'confirm disabled until keep is chosen');
    await page.locator('#wt-impact-keep').check();
    assert.equal(await page.locator('#wt-impact-confirm').isDisabled(), false, 'confirm enabled after explicit keep');
    await page.locator('#wt-impact-confirm').click();
    await page.waitForFunction((pid) => {
      const item = document.querySelector(`[data-tree-key="project:${pid}"]`);
      return item && item.getAttribute('data-tree-archived') === 'true';
    }, projectId, { timeout: 15000 });
    assert.ok((await page.locator('#v3-workspace-tree-host').textContent()).includes('Archived'), 'archived chip/state visible');

    // 9. Restore is a plain action in the Archived smart view (no auto reopen).
    await page.locator('[data-tree-view="archived"]').click();
    await page.waitForSelector(`[data-tree-smart-list="archived"] [data-tree-open="project:${projectId}"]`, { state: 'visible' });
    const urlBeforeRestore = page.url();
    await page.locator(`[data-tree-smart-list="archived"] [data-tree-more="project:${projectId}"]`).click();
    await page.waitForSelector(`[data-tree-menu="project:${projectId}"] [data-tree-action="restore"]`, { state: 'visible' });
    assert.equal(await page.locator(`[data-tree-menu="project:${projectId}"] [data-tree-action="archive"]`).count(), 0, 'archived row offers Restore, not Archive');
    await page.locator(`[data-tree-menu="project:${projectId}"] [data-tree-action="restore"]`).click();
    await page.waitForFunction(() => (document.querySelector('[data-tree-notice]')?.textContent || '').includes('Nothing was resumed'), null, { timeout: 15000 });
    assert.equal(page.url(), urlBeforeRestore, 'restore never auto-opens or changes the route');
    const snapshotRes = await call('GET', '/api/v1/workspace-tree?windowId=main');
    assert.equal(snapshotRes.body.snapshot.items.find((item) => item.key === `project:${projectId}`).archived, false, 'project restored in the store');

    // Back to the unified tree view for the visual evidence.
    await page.locator('[data-tree-view="all_workspaces"]').click();
    await page.waitForSelector(`#v3-workspace-tree-host [data-tree-key="project:${projectId}"]`, { state: 'visible' });
    if (await page.locator(`[data-tree-toggle="project:${projectId}"]`).getAttribute('aria-expanded') === 'false') {
      await page.locator(`[data-tree-toggle="project:${projectId}"]`).click();
    }
    await page.waitForSelector(`#v3-workspace-tree-host [data-tree-open="chat:${chatId}"]`, { state: 'visible' });

    // 10. 1440 screenshot + widths 390/360 without horizontal overflow.
    if (SCREENSHOT_DIR) { mkdirSync(SCREENSHOT_DIR, { recursive: true }); await page.screenshot({ path: join(SCREENSHOT_DIR, 'desktop-1440.png') }); }
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(150);
      const overflow = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, inner: window.innerWidth }));
      assert.ok(overflow.doc <= overflow.inner + 1, `no horizontal overflow at ${width}px (${overflow.doc} <= ${overflow.inner})`);
      await page.locator('#v3-menu').click();
      await page.waitForFunction(() => document.querySelector('#v3-app')?.classList.contains('sidebar-open'), null, { timeout: 10000 });
      await page.waitForTimeout(350);
      const box = await page.locator('#v3-workspace-tree-host').boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, `tree fits the ${width}px viewport (box ${JSON.stringify(box)})`);
      const touchTargets = await page.evaluate(() => {
        const rows = [...document.querySelectorAll('#v3-workspace-tree-host .wt-label-btn')];
        return rows.slice(0, 4).map((el) => Math.round(el.getBoundingClientRect().height));
      });
      assert.ok(touchTargets.every((height) => height >= 44), `touch rows >=44px at ${width}: ${touchTargets.join(',')}`);
      if (SCREENSHOT_DIR) await page.screenshot({ path: join(SCREENSHOT_DIR, `drawer-${width}.png`) });
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#v3-app')?.classList.contains('sidebar-open'), null, { timeout: 10000 });
    }

    assert.deepEqual(pageErrors, [], 'no page errors');
    // Only the intentional 404/409 probes (if any) may appear in the tree API log.
    assert.deepEqual(treeFailures.filter((entry) => !/ 409 | 404 /.test(entry)), [], 'no unexpected workspace-tree HTTP failures');
  } finally {
    try { await browser?.close(); } catch { /* best effort */ }
    try { await runtime.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started */ }
    try { db.close(); } catch { /* already closed */ }
    await new Promise((resolve) => server.close(resolve));
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});
