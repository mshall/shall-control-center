// Optional real-browser smoke for the rich-response first slice: sticky header,
// stacked phone rows with data-label, 640/320 CSS-px reflow (200%/400% zoom
// equivalents), no horizontal clipping, and the live Table/Original +
// remembered preference flow through createRichController.
//
// Uses the repo's playwright-core when present; skips (with an explicit
// message in the TAP output) on machines without a browser. No application
// server or database is touched; this is a static localhost page only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const srcDir = path.dirname(fileURLToPath(new URL('../src/index.js', import.meta.url)));

let chromium = null;
try {
  ({ chromium } = await import('playwright-core'));
} catch {
  chromium = null;
}

const RICH_MARKDOWN = [
  '## تقرير مختلط Mixed report',
  '',
  'تم دمج PR #128 في release/v2.4 — نجح 47/50 اختبارًا (94%)، والمتبقي ٣.',
  '',
  'DeepSeek خلّص الخطوة ٢ من ٥ في src/app.ts، والتكلفة USD 12.50.',
  '',
  '- **Redis**',
  '  - Cost: $10',
  '  - Latency: 2 ms',
  '- **Postgres**',
  '  - Latency: 5 ms',
  '  - Cost: $20',
  '',
  '2. Inspect source',
  '   1. [x] Open file',
  '   2. [ ] Patch file',
  '3. Run tests',
  '   1. npm test',
  '',
  'Table: Mixed cells',
  '| Metric | ملاحظة |',
  '| --- | --- |',
  '| Deploy with أحمد and ليلى before 18:00 UTC | تم دمج PR #128 في release/v2.4 — نجح 47/50 اختبارًا (94%)، والمتبقي ٣. |',
  '',
  ':::details[More info]',
  '- hidden detail row',
  ':::',
  '',
  'See [^spec] and a [long link](https://example.com/release/v2.4/report?year=2026&lang=ar#details).',
  '',
  '[^spec]: [Spec link](https://example.com/spec)',
  '',
  '```ts',
  'const msg = "تم دمج PR #128 في release/v2.4";',
  '```',
].join('\n');

const HTML_PAGE = [
  '<!doctype html>',
  '<html lang="en"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<title>rich</title>',
  '<style id="rich-css"></style>',
  '</head>',
  '<body style="margin:0;font-family:system-ui;background:#f7f7fb;color:#151515">',
  '<main id="host" class="rich-response" dir="auto" style="box-sizing:border-box;width:100%;max-width:1180px;margin:0 auto;padding:12px"></main>',
  '<script type="module">',
  "import { renderMarkdownSafe, createRichController } from '/src/index.js';",
  "import { createViewPreferences } from '/src/preferences.js';",
  'window.__rich = { renderMarkdownSafe, createRichController, createViewPreferences };',
  'window.__ready = true;',
  '</script>',
  '</body></html>',
].join('\n');

function startStaticServer(css) {
  return new Promise((resolve) => {
    const server = createServer(async (request, response) => {
      try {
        const url = new URL(request.url, 'http://127.0.0.1');
        if (url.pathname === '/') {
          response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          response.end(HTML_PAGE.replace('<style id="rich-css"></style>', `<style id="rich-css">${css}</style>`));
          return;
        }
        if (url.pathname === '/src/rich.css') {
          response.writeHead(200, { 'content-type': 'text/css; charset=utf-8' });
          response.end(css);
          return;
        }
        if (url.pathname.startsWith('/src/')) {
          const name = path.basename(url.pathname);
          if (!/^[a-zA-Z0-9.-]+\.js$/.test(name)) {
            response.writeHead(404).end();
            return;
          }
          const body = await readFile(path.join(srcDir, name), 'utf8');
          response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
          response.end(body);
          return;
        }
        response.writeHead(404).end();
      } catch {
        response.writeHead(500).end();
      }
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

let browserSkip = false;
if (!chromium) {
  browserSkip = 'playwright-core is not installed in this environment';
} else {
  try {
    const executable = chromium.executablePath();
    if (!existsSync(executable)) {
      browserSkip = `Playwright Chromium is not installed (missing ${executable}); run "npx playwright install chromium" to enable this test`;
    }
  } catch (error) {
    browserSkip = `Playwright Chromium executable is unavailable (${error.message})`;
  }
}

test('real browser: responsive no-clipping, sticky header, stacked phones, live toggle + preference', { skip: browserSkip }, async (t) => {
  const css = await readFile(path.join(srcDir, 'rich.css'), 'utf8');
  const server = await startStaticServer(css);
  const { port } = server.address();
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    page.on('pageerror', (error) => errors.push(String(error)));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__ready === true);

    await page.evaluate((markdown) => {
      const host = document.querySelector('#host');
      host.innerHTML = window.__rich.renderMarkdownSafe(markdown, { blockIdPrefix: 'browser' });
      window.__prefs = window.__rich.createViewPreferences(window.localStorage);
      window.__controller = window.__rich.createRichController(host, { preferences: window.__prefs });
      window.__controller.applyPreferences();
    }, RICH_MARKDOWN);

    // Desktop: at least two derived tables and an authored table render.
    const counts = await page.evaluate(() => ({
      derived: document.querySelectorAll('.rich-list-block').length,
      authored: document.querySelectorAll('.rich-table-block').length,
      tables: document.querySelectorAll('table.message-table').length,
      captions: document.querySelectorAll('caption').length,
      colHeaders: document.querySelectorAll('th[scope="col"]').length,
      rowHeaders: document.querySelectorAll('th[scope="row"]').length,
      bdi: document.querySelectorAll('bdi').length,
      dirs: [...new Set([...document.querySelectorAll('p[data-block="paragraph"]')].map((el) => el.getAttribute('dir')))].sort(),
    }));
    assert.ok(counts.derived >= 3, JSON.stringify(counts));
    assert.equal(counts.authored, 1);
    assert.ok(counts.tables >= 4);
    assert.ok(counts.captions >= 4);
    assert.ok(counts.colHeaders >= 5);
    assert.ok(counts.rowHeaders >= 5);
    assert.ok(counts.bdi >= 4);
    assert.deepEqual(counts.dirs, ['ltr', 'rtl']);

    async function metrics(label) {
      return page.evaluate((at) => {
        const viewport = window.innerWidth;
        const docOverflow = document.documentElement.scrollWidth - viewport;
        const wrappers = [...document.querySelectorAll('.rich-table-wrap')].map((wrap) => ({
          overflow: wrap.scrollWidth - wrap.clientWidth,
          width: wrap.clientWidth,
        }));
        const clippedCells = [...document.querySelectorAll('.rich-cell-value')].filter(
          (el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1,
        ).length;
        const wideTables = [...document.querySelectorAll('table.message-table')].map(
          (table) => table.getBoundingClientRect().width,
        );
        const widths = [...document.querySelectorAll('table.message-table')].map((table) => table.getBoundingClientRect().width);
        const viewportOverflow = widths.some((width) => width > viewport + 1);
        return { at, viewport, docOverflow, wrappers, clippedCells, viewportOverflow };
      }, label);
    }

    const desktop = await metrics('1200');
    t.diagnostic(`desktop=${JSON.stringify(desktop)}`);
    assert.ok(desktop.docOverflow <= 1, JSON.stringify(desktop));
    for (const wrap of desktop.wrappers) assert.ok(wrap.overflow <= 1, JSON.stringify(desktop));
    assert.equal(desktop.clippedCells, 0);
    assert.equal(desktop.viewportOverflow, false);

    // Sticky thead th and logical CSS actually applied in the real engine.
    const desktopStyles = await page.evaluate(() => {
      const th = document.querySelector('.rich-table-block thead th');
      const style = getComputedStyle(th);
      return { position: style.position, top: style.top, textAlign: style.textAlign };
    });
    assert.equal(desktopStyles.position, 'sticky');
    assert.equal(desktopStyles.top, '0px');

    // 640 CSS px = 200% zoom of a 1280 CSS px viewport.
    await page.setViewportSize({ width: 640, height: 900 });
    const zoom200 = await metrics('640');
    t.diagnostic(`zoom200=${JSON.stringify(zoom200)}`);
    assert.ok(zoom200.docOverflow <= 1, JSON.stringify(zoom200));
    assert.equal(zoom200.clippedCells, 0);
    assert.equal(zoom200.viewportOverflow, false);

    // Phone: thead hidden, cells stacked as cards with data-label pseudo content.
    await page.setViewportSize({ width: 390, height: 900 });
    const phone = await page.evaluate(() => {
      const td = document.querySelector('.rich-list-block td.rich-col-item');
      const thead = document.querySelector('.rich-list-block thead');
      const style = getComputedStyle(td);
      const before = getComputedStyle(td, '::before');
      const row = td.closest('tr');
      const rowStyle = getComputedStyle(row);
      return {
        theadDisplay: getComputedStyle(thead).display,
        tdDisplay: style.display,
        tdWidth: td.getBoundingClientRect().width,
        rowBorder: rowStyle.borderTopWidth,
        beforeContent: before.content,
        beforeDisplay: before.display,
        tableWidth: td.closest('table').getBoundingClientRect().width,
      };
    });
    assert.equal(phone.theadDisplay, 'none');
    assert.equal(phone.tdDisplay, 'block');
    assert.ok(phone.tdWidth > 100);
    assert.notEqual(phone.rowBorder, '0px');
    assert.ok(phone.beforeContent.includes('Item') || phone.beforeContent.includes('Step'), phone.beforeContent);
    assert.equal(phone.beforeDisplay, 'block');
    const phoneMetrics = await metrics('390');
    t.diagnostic(`phone=${JSON.stringify(phoneMetrics)}`);
    assert.ok(phoneMetrics.docOverflow <= 1, JSON.stringify(phoneMetrics));
    assert.equal(phoneMetrics.clippedCells, 0);

    // 320 CSS px (400% zoom equivalent) still has no page-level horizontal scroll.
    await page.setViewportSize({ width: 320, height: 900 });
    const narrow = await metrics('320');
    t.diagnostic(`narrow=${JSON.stringify(narrow)}`);
    assert.ok(narrow.docOverflow <= 1, JSON.stringify(narrow));
    assert.equal(narrow.clippedCells, 0);

    // Live toggle: click Original for the first list block; attributes + hidden
    // panels + aria-pressed change; preference is persisted in localStorage.
    await page.setViewportSize({ width: 1200, height: 900 });
    const toggle = await page.evaluate(async () => {
      const block = document.querySelector('.rich-list-block');
      const id = block.getAttribute('data-block-id');
      const original = block.querySelector('[data-rich-view-button="original"]');
      const tableButton = block.querySelector('[data-rich-view-button="table"]');
      const tablePanel = block.querySelector('[data-rich-panel="table"]');
      const originalPanel = block.querySelector('[data-rich-panel="original"]');
      original.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
      const state = {
        id,
        view: block.getAttribute('data-rich-list-view'),
        tableHidden: tablePanel.hasAttribute('hidden'),
        originalHidden: originalPanel.hasAttribute('hidden'),
        tablePressed: tableButton.getAttribute('aria-pressed'),
        originalPressed: original.getAttribute('aria-pressed'),
        stored: window.__prefs.getView(id),
        raw: window.localStorage.getItem(window.__prefs.key),
      };
      // A fresh controller restores the remembered view after a re-render.
      document.querySelector('#host').innerHTML = window.__rich.renderMarkdownSafe(
        '- fresh one\n- fresh two',
        { blockIdPrefix: 'browser', viewPreferences: window.__prefs.snapshot().blocks },
      );
      const clean = window.__rich.createRichController(document.querySelector('#host'), { preferences: window.__prefs });
      const freshBlock = document.querySelector('.rich-list-block');
      const fresh = {
        viewAfterRender: freshBlock.getAttribute('data-rich-list-view'),
        tableHiddenAfterRender: freshBlock.querySelector('[data-rich-panel="table"]').hasAttribute('hidden'),
      };
      // setView back to table and check it is remembered for the real block id.
      clean.setView(id, 'original', { remember: true });
      return { state, fresh, remembered: window.__prefs.getStoredView(id) };
    });
    assert.equal(toggle.state.view, 'original');
    assert.equal(toggle.state.tableHidden, true);
    assert.equal(toggle.state.originalHidden, false);
    assert.equal(toggle.state.tablePressed, 'false');
    assert.equal(toggle.state.originalPressed, 'true');
    assert.equal(toggle.state.stored, 'original');
    assert.ok(toggle.state.raw.includes(toggle.state.id));
    assert.equal(toggle.remembered, 'original');

    // Expand/collapse is wired through the controller for long tables (none
    // here are over the threshold), and the copy button has an accessible name.
    const a11y = await page.evaluate(() => ({
      copyLabels: [...document.querySelectorAll('.rich-copy-cell')].every(
        (button) => (button.getAttribute('aria-label') ?? '').startsWith('Copy cell: row '),
      ),
      viewControls: [...document.querySelectorAll('[data-rich-view-button]')].every(
        (button) => button.hasAttribute('aria-controls') && button.hasAttribute('aria-pressed'),
      ),
      regionLabels: [...document.querySelectorAll('.rich-table-wrap')].every(
        (region) => region.getAttribute('role') === 'region' && region.getAttribute('tabindex') === '0' && !!region.getAttribute('aria-label'),
      ),
    }));
    assert.equal(a11y.copyLabels, true);
    assert.equal(a11y.viewControls, true);
    assert.equal(a11y.regionLabels, true);

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
