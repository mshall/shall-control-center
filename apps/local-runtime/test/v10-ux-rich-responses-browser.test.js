// V10 UX-RICH — opt-in, lightweight Chromium proof of the streaming UX fix.
// Not the heavy matrix (L4 owns that); one synthetic conversation, one page,
// four screenshots (desktop/phone × light/dark). KEYCHAIN-FREE: legacy local
// owner mode, temp SQLite, dynamic loopback port, synthetic fixture only.
//
//   SHALL_V10_UX_RICH_E2E=1 \
//   SHALL_V10_UX_RICH_EVIDENCE=reports/evidence/v10-ux-rich-responses/evidence.json \
//   SHALL_V10_UX_RICH_SCREENSHOT_DIR=reports/evidence/v10-ux-rich-responses/screenshots \
//   node --test apps/local-runtime/test/v10-ux-rich-responses-browser.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const RUN_LIVE = process.env.SHALL_V10_UX_RICH_E2E === '1';
const EVIDENCE_PATH = process.env.SHALL_V10_UX_RICH_EVIDENCE ? resolve(REPO_ROOT, process.env.SHALL_V10_UX_RICH_EVIDENCE) : '';
const SCREENSHOT_DIR = process.env.SHALL_V10_UX_RICH_SCREENSHOT_DIR ? resolve(REPO_ROOT, process.env.SHALL_V10_UX_RICH_SCREENSHOT_DIR) : '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [process.env.SHALL_PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live Chromium v10 UX proof: set SHALL_V10_UX_RICH_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

// Append-only stream snapshots: the list's own text grows, and a later block is
// added, so every content hash changes between snapshots.
const STREAM_CHUNKS = [
  '## Streaming snapshot\n\nFirst chunk still arriving…\n\n- Stream row one\n- Stream row two',
  '## Streaming snapshot\n\nFirst chunk still arriving…\n\n- Stream row one\n- Stream row two\n- Stream row three\n\nAfter the list.',
  '## Streaming snapshot\n\nFirst chunk still arriving…\n\n- Stream row one\n- Stream row two\n- Stream row three\n\nAfter the list.\n\nCopy focus survives this paragraph.',
];

test('V10 UX-RICH live Chromium: streamed list keeps its block id, Original choice and focus', { skip: SKIP }, async () => {
  assert.ok(playwright, 'playwright-core is available when the opt-in test runs');
  const savedEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')).map((k) => [k, process.env[k]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'v10-ux-rich@shall.test';
  process.env.SHALL_OWNER_NAME = 'V10 UX Rich Synthetic Owner';

  const tempBase = mkdtempSync(join(tmpdir(), 'shall-v10-ux-rich-'));
  const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
  const dbPath = join(tempBase, 'ux-rich.sqlite');
  const evidence = {
    task: 'V10 UX-RICH — rich responses UX slice', generatedAt: new Date().toISOString(),
    syntheticOnly: true, modelCalls: 0, checks: {}, shots: [], pageErrors: [], consoleErrors: [],
  };
  let runtime = null; let server = null; let browser = null;
  try {
    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    const { seedRichFixture, addStreamingPrompt } = await import('./rich-live-fixture.js');
    const { richBlockId, richMessagePrefix } = await import('../src/richResponses.js');
    const port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    runtime = createApp({ dbPath, dataDir, autoStartScheduler: false });
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    const fixture = await seedRichFixture({ app: runtime.app, db: runtime.db, bootstrap: runtime.bootstrap });
    const stream = await addStreamingPrompt({
      app: runtime.app, db: runtime.db, bootstrap: runtime.bootstrap,
      projectId: fixture.projectId, conversationId: fixture.conversationId,
    });
    const setChunk = (text) => runtime.db.prepare('UPDATE prompt_runs SET output_text=? WHERE id=?').run(text, stream.id);
    setChunk(STREAM_CHUNKS[0]);

    const chatUrl = `${base}/v3?workspaceId=${encodeURIComponent(fixture.workspaceId)}&experience=chat&view=chat&projectId=${encodeURIComponent(fixture.projectId)}&conversationId=${encodeURIComponent(fixture.conversationId)}`;
    const streamSel = `.message.assistant[data-rich-message="${stream.id}"] .rich-response[data-rich-output]`;
    const listSel = `.message.assistant[data-rich-message="${stream.id}"] .rich-list-block`;
    const prefix = richMessagePrefix(stream.id);
    // chunk 0 = heading (b1), paragraph (b2), list (b3)
    const expectedListId = richBlockId(prefix, 2);

    browser = await playwright.chromium.launch({ headless: true });
    evidence.browserVersion = await browser.version();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
    const page = await context.newPage();
    page.on('pageerror', (e) => evidence.pageErrors.push(String(e.message || e).slice(0, 500)));
    page.on('console', (m) => { if (m.type() === 'error') evidence.consoleErrors.push(m.text().slice(0, 500)); });
    const offLoopback = [];
    page.on('request', (r) => { try { if (!r.url().startsWith(base) && !r.url().startsWith('data:')) offLoopback.push(r.url().slice(0, 200)); } catch { /* ignore */ } });

    await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction((n) => document.querySelectorAll('.message.assistant .rich-response[data-rich-output]').length === n, 3, { timeout: 30000 });
    await page.waitForFunction((sel) => document.querySelector(sel)?.textContent.includes('Stream row two'), streamSel, { timeout: 20000 });

    const first = await page.evaluate((sel) => {
      const b = document.querySelector(sel);
      return b ? { id: b.getAttribute('data-block-id'), view: b.getAttribute('data-rich-list-view'), kind: b.getAttribute('data-list-kind') } : null;
    }, listSel);
    assert.ok(first, 'streaming list block is rendered');
    assert.equal(first.id, expectedListId, 'the list has the stable message-ordinal id (not a content hash)');
    assert.equal(first.view, 'table', 'streaming list starts in the Table default');
    evidence.checks.stableIdBefore = first;

    // 1. Click Original — the choice is stored under the stable block id.
    await page.locator(`${listSel} [data-rich-view-button="original"]`).click();
    await page.waitForFunction(({ sel }) => document.querySelector(sel)?.getAttribute('data-rich-list-view') === 'original', { sel: listSel }, { timeout: 5000 });
    const afterToggle = await page.evaluate(({ sel, id }) => {
      const b = document.querySelector(sel);
      const stored = JSON.parse(localStorage.getItem('shall.rich.views.v1') || '{}');
      const active = document.activeElement;
      return {
        id: b.getAttribute('data-block-id'),
        view: b.getAttribute('data-rich-list-view'),
        stored: stored.blocks?.[id] ?? null,
        focusBlock: active?.closest('[data-block-id]')?.getAttribute('data-block-id') ?? null,
        focusView: active?.getAttribute('data-rich-view-button') ?? null,
      };
    }, { sel: listSel, id: first.id });
    assert.equal(afterToggle.view, 'original');
    assert.equal(afterToggle.stored, 'original', 'localStorage remembers the stable id');
    evidence.checks.afterToggle = afterToggle;

    // 2. Stream an append that changes the list's content hash. The id, the
    //    Original view and the keyboard focus must all survive the repaint.
    setChunk(STREAM_CHUNKS[1]);
    await page.waitForFunction((sel) => document.querySelector(sel)?.textContent.includes('Stream row three'), streamSel, { timeout: 20000 });
    const afterChunk = await page.evaluate(({ sel, id }) => {
      const b = document.querySelector(sel);
      const stored = JSON.parse(localStorage.getItem('shall.rich.views.v1') || '{}');
      const active = document.activeElement;
      return {
        id: b.getAttribute('data-block-id'), view: b.getAttribute('data-rich-list-view'),
        stored: stored.blocks?.[id] ?? null,
        rows: b.querySelectorAll('[data-rich-panel="table"] tbody tr').length,
        focusBlock: active?.closest('[data-block-id]')?.getAttribute('data-block-id') ?? null,
        focusView: active?.getAttribute('data-rich-view-button') ?? null,
      };
    }, { sel: listSel, id: first.id });
    assert.equal(afterChunk.id, first.id, 'the streamed append keeps the same block id');
    assert.equal(afterChunk.rows, 3, 'the snapshot shows the appended third row');
    assert.equal(afterChunk.view, 'original', 'the reader’s Original choice survives the content change');
    assert.equal(afterChunk.stored, 'original', 'the remembered choice still points at the same block id');
    assert.equal(afterChunk.focusBlock, first.id, 'focus was restored into the same block after innerHTML replacement');
    assert.equal(afterChunk.focusView, 'original', 'focus returned to the Original toggle');
    evidence.checks.afterChunk = afterChunk;

    // 3. Back to Table, then repaint while a per-row copy-cell control has
    //    focus (this control has no data-rich-block; closest block + label).
    await page.locator(`${listSel} [data-rich-view-button="table"]`).click();
    await page.waitForFunction(({ sel }) => document.querySelector(sel)?.getAttribute('data-rich-list-view') === 'table', { sel: listSel }, { timeout: 5000 });
    const cellSelector = `${listSel} [data-rich-action="copy-cell"][aria-label="Copy cell: row 2, Item"]`;
    await page.locator(cellSelector).click();
    await page.waitForFunction((sel) => document.activeElement?.getAttribute('data-rich-action') === 'copy-cell'
      && document.activeElement?.getAttribute('aria-label') === 'Copy cell: row 2, Item'
      && document.activeElement?.closest('[data-block-id]')?.getAttribute('data-block-id') === sel, expectedListId, { timeout: 5000 });
    const beforeCellChunk = await page.evaluate(() => ({
      action: document.activeElement?.getAttribute('data-rich-action') ?? null,
      label: document.activeElement?.getAttribute('aria-label') ?? null,
    }));
    setChunk(STREAM_CHUNKS[2]);
    await page.waitForFunction((sel) => document.querySelector(sel)?.textContent.includes('Copy focus survives this paragraph'), streamSel, { timeout: 20000 });
    const afterCellChunk = await page.evaluate((id) => {
      const b = document.querySelector(`[data-block-id="${id}"]`);
      const active = document.activeElement;
      return {
        id: b?.getAttribute('data-block-id') ?? null,
        view: b?.getAttribute('data-rich-list-view') ?? null,
        action: active?.getAttribute('data-rich-action') ?? null,
        label: active?.getAttribute('aria-label') ?? null,
        actionBlock: active?.closest('[data-block-id]')?.getAttribute('data-block-id') ?? null,
      };
    }, first.id);
    assert.equal(afterCellChunk.id, first.id);
    assert.equal(afterCellChunk.view, 'table');
    assert.equal(afterCellChunk.action, 'copy-cell', 'focus stayed on the per-row copy-cell control across the repaint');
    assert.equal(afterCellChunk.label, beforeCellChunk.label, 'the same row/cell control regained focus');
    assert.equal(afterCellChunk.actionBlock, first.id);
    evidence.checks.afterCellChunk = afterCellChunk;

    assert.deepEqual(offLoopback, [], 'no request left loopback');
    assert.deepEqual(evidence.pageErrors, [], 'no uncaught page errors');
    assert.deepEqual(evidence.consoleErrors, [], 'no console errors');
    await context.close();

    // 4. Four lighter screenshots of the synthetic fixture (desktop/phone ×
    //    light/dark), all reusing the new comparison / steps / tasks content.
    if (SCREENSHOT_DIR) {
      mkdirSync(SCREENSHOT_DIR, { recursive: true });
      for (const vp of [{ name: 'desktop-1440', width: 1440, height: 900 }, { name: 'phone-390', width: 390, height: 844 }]) {
        for (const theme of ['light', 'dark']) {
          const stateContext = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, colorScheme: theme });
          const statePage = await stateContext.newPage();
          statePage.on('pageerror', (e) => evidence.pageErrors.push(String(e.message || e).slice(0, 500)));
          await statePage.goto(chatUrl, { waitUntil: 'domcontentloaded' });
          await statePage.evaluate(({ theme: t }) => {
            try { localStorage.setItem('shall.v3.theme', t); localStorage.setItem('shall.v3.locale', 'en'); localStorage.removeItem('shall.rich.views.v1'); } catch { /* ignore */ }
          }, { theme });
          await statePage.reload({ waitUntil: 'domcontentloaded' });
          await statePage.waitForFunction((n) => document.querySelectorAll('.message.assistant .rich-response[data-rich-output]').length === n, 3, { timeout: 30000 });
          await statePage.waitForFunction(() => {
            const link = document.getElementById('v3-rich-styles');
            const btn = document.querySelector('.rich-response .rich-view-button');
            return Boolean(link) && Boolean(btn) && getComputedStyle(btn).borderRadius !== '0px';
          }, null, { timeout: 20000 });
          await statePage.evaluate(() => { const t = document.querySelector('.message.assistant[data-rich-message] .rich-list-block[data-list-kind="comparison"]'); t?.scrollIntoView({ block: 'center', behavior: 'instant' }); });
          await statePage.waitForTimeout(250);
          const measured = await statePage.evaluate(() => ({
            theme: document.documentElement.getAttribute('data-theme') || null,
            docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            viewOverflow: document.querySelector('#v3-view').scrollWidth - document.querySelector('#v3-view').clientWidth,
            comparisonColumns: [...document.querySelectorAll('.message.assistant[data-rich-message] .rich-list-block[data-list-kind="comparison"] thead th')].map((t) => t.textContent.trim()),
            darkTheme: getComputedStyle(document.querySelector('.rich-response')).backgroundColor,
          }));
          assert.equal(measured.docOverflow, 0, `${vp.name}/${theme}: no page overflow`);
          assert.equal(measured.viewOverflow, 0, `${vp.name}/${theme}: no transcript overflow`);
          assert.deepEqual(measured.comparisonColumns, ['#', 'Item', 'Cost', 'Latency', 'Notes'], `${vp.name}/${theme}: comparison columns are source-only`);
          await statePage.evaluate(() => document.fonts?.ready ?? null);
          const file = join(SCREENSHOT_DIR, `v10-ux-rich-${vp.name}-${theme}.png`);
          await statePage.screenshot({ path: file, animations: 'disabled' });
          evidence.shots.push({ state: `${vp.name}-${theme}`, file: relative(REPO_ROOT, file), sha256: sha256(readFileSync(file)), bytes: readFileSync(file).length, measured });
          await stateContext.close();
        }
      }
    }

    assert.deepEqual(evidence.pageErrors, [], 'no uncaught page errors across all four states');
    evidence.checks.passed = true;
  } finally {
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => server.close(res)); } catch { /* best effort */ }
    try { if (runtime?.db) runtime.db.close(); } catch { /* best effort */ }
    try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const [k, v] of savedEnv) process.env[k] = v;
  }
  if (EVIDENCE_PATH) {
    mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`);
  }
});
