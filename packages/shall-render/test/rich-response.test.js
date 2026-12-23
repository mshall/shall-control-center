// V7-A1-06 rich responses first slice — list→table default, per-block
// Table/Original views, deterministic ids, semantics, safety and CSS contract.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  computeBlockIds,
  deriveListTable,
  parseMarkdownToBlocks,
  renderBlocksToHtml,
  renderMarkdownSafe,
  renderRichResponse,
  BLOCK_TYPES,
} from '../src/index.js';

const CSS = readFileSync(new URL('../src/rich.css', import.meta.url), 'utf8');

function decodeText(html) {
  return String(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function cellValue(html, text) {
  const re = new RegExp(`<div class="rich-cell-value">${text}</div>`);
  return re.test(html);
}

test('a short bullet list renders as a table BY DEFAULT, with the original list kept hidden', () => {
  const markdown = '- Alpha\n- Beta';
  const [entry] = computeBlockIds(markdown);
  const id = entry.id;
  const html = renderMarkdownSafe(markdown);

  assert.equal(
    html,
    `<section class="rich-block rich-list-block" data-block="list" id="${id}" data-block-id="${id}" data-list-kind="simple" data-rich-list-view="table" dir="ltr" lang="en"><div class="rich-block-toolbar" role="group" aria-label="List display and tools" dir="ltr" lang="en"><button type="button" class="rich-view-button" data-rich-view-button="table" data-rich-block="${id}" aria-pressed="true" aria-controls="${id}-panel-table ${id}-panel-original">Table</button><button type="button" class="rich-view-button" data-rich-view-button="original" data-rich-block="${id}" aria-pressed="false" aria-controls="${id}-panel-table ${id}-panel-original">Original</button><button type="button" class="rich-action-button rich-table-tool" data-rich-action="copy-table" data-rich-block="${id}" aria-controls="${id}-table" aria-label="Copy table">Copy table</button></div><div class="rich-list-view" data-rich-panel="table" id="${id}-panel-table"><div class="table-wrap rich-table-wrap" id="${id}-table" role="region" aria-label="List as table" tabindex="0" data-rich-table="derived" data-list-kind="simple" data-row-count="2"><table class="message-table" data-derived-from="list"><caption class="rich-visually-hidden">List as table</caption><colgroup><col style="width: 12%" /><col style="width: 88%" /></colgroup><thead><tr><th scope="col" class="rich-col-index" data-column-kind="index" data-column-key="#" dir="ltr">#</th><th scope="col" class="rich-col-item" data-column-kind="item" data-column-key="item" dir="ltr" lang="en">Item</th></tr></thead><tbody>\n<tr class="rich-row" data-row-index="1" data-depth="0"><th scope="row" class="rich-cell-index rich-col-index" data-depth="0" dir="ltr" data-label="#">1</th><td class="rich-col-item" data-label="Item" dir="ltr" lang="en"><div class="rich-cell-value">Alpha</div><button type="button" class="rich-copy-cell" data-rich-action="copy-cell" aria-label="Copy cell: row 1, Item" title="Copy cell"></button></td></tr>\n<tr class="rich-row" data-row-index="2" data-depth="0"><th scope="row" class="rich-cell-index rich-col-index" data-depth="0" dir="ltr" data-label="#">2</th><td class="rich-col-item" data-label="Item" dir="ltr" lang="en"><div class="rich-cell-value">Beta</div><button type="button" class="rich-copy-cell" data-rich-action="copy-cell" aria-label="Copy cell: row 2, Item" title="Copy cell"></button></td></tr>\n</tbody></table></div></div><div class="rich-list-view" data-rich-panel="original" id="${id}-panel-original" hidden><ul class="message-list list-unordered" data-original-list="true" dir="ltr" lang="en">\n<li class="list-item" dir="ltr" lang="en"><span class="list-item-text" dir="ltr" lang="en">Alpha</span></li>\n<li class="list-item" dir="ltr" lang="en"><span class="list-item-text" dir="ltr" lang="en">Beta</span></li>\n</ul></div></section>`,
  );

  // A single-item list is still a table (no length threshold).
  const single = renderMarkdownSafe('- only one');
  assert.ok(single.includes('data-derived-from="list"'));
  assert.ok(single.includes('data-row-count="1"'));
  assert.ok(cellValue(single, 'only one'));

  // Opting out restores the original-list-only rendering.
  const legacy = renderMarkdownSafe('- Alpha\n- Beta', { listTables: false });
  assert.ok(legacy.startsWith('<ul class="message-list list-unordered" data-block="list" dir="ltr" lang="en">'));
  assert.ok(!legacy.includes('<table'));
  assert.ok(!legacy.includes('data-rich-view-button'));
});

test('steps keep exact order, source numbering (start), nesting depth and checkbox state', () => {
  const markdown = [
    '2. Inspect source',
    '   1. [x] Open file',
    '   2. [ ] Patch file',
    '3. Run tests',
    '   1. npm test',
  ].join('\n');
  const html = renderMarkdownSafe(markdown);

  // Row numbers and depths are generated from source order, never sorted.
  const rowNumbers = [...html.matchAll(/<th scope="row" class="rich-cell-index rich-col-index" data-depth="(\d+)" dir="ltr" data-label="#">([^<]+)<\/th>/g)].map(
    (match) => [match[1], match[2]],
  );
  assert.deepEqual(rowNumbers, [
    ['0', '2'],
    ['1', '2.1'],
    ['1', '2.2'],
    ['0', '3'],
    ['1', '3.1'],
  ]);

  const texts = ['Inspect source', 'Open file', 'Patch file', 'Run tests', 'npm test'];
  let last = -1;
  for (const text of texts) {
    const at = html.indexOf(`<div class="rich-cell-value">${text}</div>`);
    assert.ok(at > last, `row order must keep ${text} in source order`);
    last = at;
  }

  assert.ok(html.includes('data-list-kind="tasks"'));
  assert.ok(html.includes('data-list-nested="true"'));
  assert.ok(html.includes('<th scope="col" class="rich-col-state" data-column-kind="state" data-column-key="state" dir="ltr" lang="en">Done</th>'));

  // Exactly the two source task rows carry disabled read-only checkboxes:
  // [x] stays checked, [ ] stays unchecked, plain steps have no checkbox.
  const tablePanel = html.slice(html.indexOf('data-rich-panel="table"'), html.indexOf('data-rich-panel="original"'));
  assert.equal((tablePanel.match(/type="checkbox"/g) ?? []).length, 2);
  assert.equal((tablePanel.match(/disabled readonly/g) ?? []).length, 2);
  assert.equal((tablePanel.match(/disabled readonly checked aria-label="Completed task"/g) ?? []).length, 1);
  assert.equal((tablePanel.match(/disabled readonly aria-label="Incomplete task"/g) ?? []).length, 1);
  assert.ok(tablePanel.includes('<td class="rich-col-state" data-label="Done" dir="ltr"></td>'));

  // The original view preserves the ordered list start + task data attributes.
  assert.ok(html.includes('<ol class="message-list list-ordered" data-original-list="true" dir="ltr" lang="en" start="2">'));
  assert.ok(html.includes('<ol class="message-list list-ordered task-list" data-original-list="true"'));
  assert.ok(html.includes('class="list-item task-item" data-checked="true"'));
  assert.ok(html.includes('class="list-item task-item" data-checked="false"'));
  // Nested lists inside the original panel are still original lists (not tables).
  assert.equal((html.match(/data-original-list="true"/g) ?? []).length, 3);
});

test('comparison tables derive columns ONLY from literal source labels (no invented score/status/progress)', () => {
  const markdown = [
    '- **Redis**',
    '  - Cost: $10',
    '  - Latency: 2 ms',
    '- **Postgres**',
    '  - Latency: 5 ms',
    '  - Cost: $20',
    '  - Notes: **solid**',
  ].join('\n');
  const blocks = parseMarkdownToBlocks(markdown);
  const model = deriveListTable(blocks[0]);
  assert.equal(model.kind, 'comparison');
  assert.deepEqual(
    model.columns.map((column) => column.label),
    ['#', 'Item', 'Cost', 'Latency', 'Notes'],
  );
  assert.deepEqual(
    model.rows.map((row) => row.fields),
    [
      ['$10', '2 ms', ''],
      ['$20', '5 ms', '**solid**'],
    ],
  );

  const html = renderMarkdownSafe(markdown);
  const headers = [...html.matchAll(/<th scope="col" class="rich-col-field"[^>]*>([^<]+)<\/th>/g)].map(
    (match) => match[1],
  );
  assert.deepEqual(headers, ['Cost', 'Latency', 'Notes']);
  for (const invented of ['Score', 'Status', 'Progress', 'Rating', 'Priority', 'Priority:', 'N/A']) {
    assert.ok(!html.includes(`>${invented}<`), `must not fabricate a ${invented} column or value`);
  }
  assert.ok(!/>(?:Score|Status|Progress|Rating)<\/t[dh]>/.test(html));
  // Missing source values stay empty, never "N/A" or a zero.
  assert.ok(html.includes('<td class="rich-col-field" data-label="Notes" dir="ltr"><div class="rich-cell-value"></div></td>'));
  // Numeric source columns are right aligned (tabular) by the renderer.
  assert.ok(html.includes('class="rich-col-field cell-numeric align-right"'));
  assert.ok(html.includes('data-cell-kind="numeric" data-align="right"'));
  assert.ok(html.includes('data-rich-table="derived" data-list-kind="comparison"'));

  // A flat list with a "score: 9/10" text stays a simple 2-column numbered
  // table: comparison columns require the explicit nested field-list source.
  const flat = renderMarkdownSafe('- Alpha score: high\n- Beta score: low');
  assert.ok(flat.includes('data-list-kind="simple"'));
  assert.ok(!flat.includes('data-col-key="score"'));
  const flatHeaders = [...flat.matchAll(/<th scope="col"[^>]*>([^<]+)<\/th>/g)].map((m) => m[1]);
  assert.deepEqual(flatHeaders, ['#', 'Item']);
});

test('Table/Original toggle is per block; viewPreferences selects the initial panel and remembers a view', () => {
  const markdown = '1. One\n2. Two\n\n- A\n- B';
  const ids = computeBlockIds(markdown).map((entry) => entry.id);
  assert.equal(ids.length, 2);

  const first = renderMarkdownSafe(markdown);
  assert.equal((first.match(/data-rich-list-view="table"/g) ?? []).length, 2);
  assert.equal((first.match(/data-rich-panel="table"/g) ?? []).length, 2);
  assert.equal((first.match(/data-rich-panel="original"[^>]* hidden/g) ?? []).length, 2);

  const pref = renderMarkdownSafe(markdown, { viewPreferences: { [ids[1]]: 'original' } });
  assert.ok(pref.includes(`id="${ids[1]}" data-block-id="${ids[1]}" data-list-kind="simple" data-rich-list-view="original"`));
  assert.ok(pref.includes(`data-rich-panel="table" id="${ids[1]}-panel-table" hidden`));
  assert.ok(pref.includes(`data-rich-panel="original" id="${ids[1]}-panel-original"><ul`));
  // First block stays on the default table view.
  assert.ok(pref.includes(`id="${ids[0]}" data-block-id="${ids[0]}" data-list-kind="steps" data-rich-list-view="table"`));
  // aria-pressed reflects the active view for the toggled block.
  const originalBtn = new RegExp(`data-rich-view-button="original" data-rich-block="${ids[1]}" aria-pressed="true"`);
  const tableBtn = new RegExp(`data-rich-view-button="table" data-rich-block="${ids[1]}" aria-pressed="false"`);
  assert.ok(originalBtn.test(pref));
  assert.ok(tableBtn.test(pref));

  // A prefs.snapshot()-shaped object ({ defaultView, blocks }) is accepted too.
  const snapshotResponse = renderMarkdownSafe(markdown, {
    viewPreferences: { defaultView: 'table', blocks: { [ids[1]]: 'original' } },
  });
  assert.equal(snapshotResponse, pref);

  const allOriginal = renderMarkdownSafe(markdown, { defaultListView: 'original' });
  assert.equal((allOriginal.match(/data-rich-list-view="original"/g) ?? []).length, 2);
  assert.equal((allOriginal.match(/data-rich-panel="original" id="[^"]+"(?![^>]*hidden)/g) ?? []).length, 2);

  // Invalid preference values fall back to the default table view.
  const invalid = renderMarkdownSafe(markdown, { viewPreferences: { [ids[0]]: 'bogus' } });
  assert.ok(invalid.includes(`id="${ids[0]}" data-block-id="${ids[0]}" data-list-kind="steps" data-rich-list-view="table"`));
});

test('block ids are deterministic, content-addressed, unique and attached to every rendered block', () => {
  const markdown = '## Notes\n\n- one\n- two\n\n| A | B |\n| --- | ---: |\n| 1 | 2 |\n\n```js\nlet x = 1;\n```';
  const first = computeBlockIds(markdown);
  const second = computeBlockIds(markdown);
  assert.deepEqual(first, second);
  assert.deepEqual(first.map((entry) => entry.type), ['heading', 'list', 'table', 'code']);
  assert.equal(new Set(first.map((entry) => entry.id)).size, first.length);
  for (const entry of first) assert.match(entry.id, /^rich-[0-9a-f]{16}$/);
  assert.deepEqual(first.map((entry) => entry.path), [
    'blocks[0]',
    'blocks[1]',
    'blocks[2]',
    'blocks[3]',
  ]);

  const html = renderMarkdownSafe(markdown);
  for (const entry of first) {
    assert.ok(html.includes(`data-block-id="${entry.id}"`));
    assert.ok(html.includes(`id="${entry.id}"`));
  }

  // Blocks input and Markdown input produce the same ids; prefixes namespace.
  assert.deepEqual(
    computeBlockIds(parseMarkdownToBlocks(markdown)),
    first,
  );
  const prefixed = computeBlockIds(markdown, { blockIdPrefix: 'msg-42' });
  assert.ok(prefixed[0].id.startsWith('msg-42-'));
  assert.ok(renderMarkdownSafe(markdown, { blockIdPrefix: 'msg-42' }).includes(`data-block-id="${prefixed[0].id}"`));
  assert.equal(computeBlockIds(markdown, { blockIdPrefix: 'bad prefix!' })[0].id.slice(0, 5), 'rich-');

  // Duplicate blocks get a deterministic occurrence suffix, so ids stay unique.
  const dup = computeBlockIds('## Same\n\n## Same');
  assert.equal(dup.length, 2);
  assert.notEqual(dup[0].id, dup[1].id);
  assert.ok(dup[1].id.endsWith('-2'));

  // A content change changes only that block's id (other content keeps its id).
  const changed = computeBlockIds('## Notes\n\n- one\n- changed');
  assert.equal(changed[0].id, first[0].id);
  assert.notEqual(changed[1].id, first[1].id);

  // Nested blocks (inside details) also get stable ids.
  const nested = computeBlockIds(':::details More\n- inner\n:::\n\nAfter');
  assert.deepEqual(nested.map((entry) => entry.type), ['details', 'list', 'paragraph']);
  assert.equal(nested[1].path, 'blocks[0].blocks[0]');
});

test('rich tables expose accessible table semantics, responsive data-labels and table tools', () => {
  const html = renderMarkdownSafe('1. First\n2. Second');
  assert.ok(html.includes('role="region" aria-label="List as table" tabindex="0"'));
  assert.ok(html.includes('<table class="message-table" data-derived-from="list">'));
  assert.ok(html.includes('<caption class="rich-visually-hidden">List as table</caption>'));
  assert.ok(html.includes('<th scope="col" class="rich-col-index"'));
  assert.ok(html.includes('<th scope="col" class="rich-col-item"'));
  assert.ok(html.includes('<th scope="row" class="rich-cell-index rich-col-index" data-depth="0" dir="ltr" data-label="#">1</th>'));
  assert.ok(html.includes('<td class="rich-col-item" data-label="Step"'));
  assert.ok(html.includes('aria-label="Copy cell: row 1, Step"'));
  assert.ok(html.includes('data-rich-action="copy-cell"'));
  assert.ok(html.includes('data-rich-action="copy-table" data-rich-block="'));
  assert.ok(html.includes('aria-label="Copy table"'));
  assert.ok(html.includes('<colgroup><col style="width: 12%" /><col style="width: 88%" /></colgroup>'));
  // Short tables have no expand control; long tables add it, default expanded.
  assert.ok(!html.includes('data-rich-action="expand"'));
  const long = renderMarkdownSafe(Array.from({ length: 10 }, (_, i) => `${i + 1}. Step ${i + 1}`).join('\n'));
  assert.ok(long.includes('data-row-count="10" data-expandable="true" data-expanded="true"'));
  assert.ok(long.includes('data-rich-action="expand"'));
  assert.ok(long.includes('aria-expanded="true"'));
  assert.ok(long.includes('aria-controls="'));
  assert.ok(long.includes('data-rich-expanded-label="Show fewer rows"'));
  assert.ok(long.includes('data-rich-collapsed-label="Show all rows"'));

  // Authored tables get the same chrome; the class hook stays `<table class="message-table">`.
  const authored = renderMarkdownSafe('| A | B |\n| --- | ---: |\n| 1 | 2 |');
  assert.ok(authored.includes('<table class="message-table">'));
  assert.ok(authored.includes('data-rich-table="authored"'));
  assert.ok(authored.includes('data-label="A"'));
  assert.ok(authored.includes('data-label="B"'));
  assert.ok(authored.includes('aria-label="Copy cell: row 1, A"'));
  assert.ok(authored.includes('data-rich-action="copy-table"'));
});

test('rich CSS: tokens, light/dark, sticky header, phone stacking, logical properties, no external fetch', () => {
  assert.match(CSS, /\.rich-response,\s*\n\.message-blocks\s*\{/);
  assert.match(CSS, /--rich-font-sans:/);
  assert.match(CSS, /--rich-font-mono:/);
  assert.match(CSS, /--rich-line-height:\s*1\.65;/);
  assert.match(CSS, /--rich-line-height-ar:\s*1\.9;/);
  assert.match(CSS, /:lang\(ar\)/);
  assert.match(CSS, /@media \(prefers-color-scheme: dark\)/);
  assert.match(CSS, /\[data-theme="dark"\]/);
  assert.match(CSS, /position:\s*sticky;\s*\n\s*top:\s*0;/);
  assert.match(CSS, /@media \(max-width: 680px\)/);
  assert.match(CSS, /content:\s*attr\(data-label\)/);
  assert.match(CSS, /display:\s*block;\s*\n\s*width:\s*100%;/);
  assert.match(CSS, /text-align:\s*end;/);
  assert.match(CSS, /font-variant-numeric:\s*tabular-nums;/);
  assert.match(CSS, /overflow-wrap:\s*anywhere;/);
  assert.match(CSS, /overflow-x:\s*auto;/);
  assert.match(CSS, /@media \(prefers-contrast: more\)/);
  assert.match(CSS, /\[data-expandable="true"\]\[data-expanded="false"\] tbody tr:nth-child\(n \+ 9\)/);
  assert.match(CSS, /:focus-visible/);
  assert.match(CSS, /unicode-bidi:\s*isolate;/);
  assert.match(CSS, /\[data-block="heading"\]\[data-section-number\]::before/);

  // No external fetch / remote assets / scripts in the stylesheet rules.
  const cssRules = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/\burl\s*\(/i.test(cssRules));
  assert.ok(!/@import/i.test(cssRules));
  assert.ok(!/https?:\/\//i.test(cssRules));
  assert.ok(!/\bexpression\s*\(/i.test(cssRules));
  // Logical CSS only: no physical left/right text alignment or padding.
  assert.ok(!/text-align:\s*(left|right)\b/i.test(cssRules));
  assert.ok(!/\b(?:padding|margin)-(?:left|right)\b/i.test(cssRules));
  assert.ok(!/\b(?:left|right):\s*0\b/i.test(cssRules));
  // Fluid, zoom-friendly sizing: no fixed pixel table widths or font sizes.
  assert.ok(!/font-size:\s*\d+(?:\.\d+)?px/i.test(cssRules));
  assert.ok(!/min-width:\s*\d+px/i.test(cssRules));
  assert.ok(!/(?:^|[;{\s])width:\s*\d{3,}px/i.test(cssRules));
});

test('details, citations/source links and numbered sections render as shared semantic blocks', () => {
  assert.ok(BLOCK_TYPES.includes('details'));
  assert.ok(BLOCK_TYPES.includes('citations'));

  const html = renderMarkdownSafe(
    '# Doc\n\n## Intro\n\nBody [^spec].\n\n### Deep\n\n## Next\n\n:::details[More info]\n- inside\n:::\n\n[^spec]: [Spec link](https://example.com/spec)\n[^bad]: [evil](javascript:alert(1))',
  );
  assert.ok(html.includes('data-section-number="1"'));
  assert.ok(html.includes('data-section-number="1.1"'));
  assert.ok(html.includes('data-section-number="2"'));
  assert.ok(!html.includes('<h1 data-block="heading" id="rich-') || !/^<h1[^>]*data-section-number/.test(html));
  // Heading text is untouched (number is an attribute/pseudo-element only).
  assert.ok(html.includes('>Intro</h2>'));

  // details: native collapsible, default closed, parsed inner blocks rendered.
  assert.ok(html.includes('<details class="rich-details" data-block="details"'));
  assert.ok(!/<details[^>]*\bopen\b/.test(html));
  assert.ok(html.includes('<summary dir="ltr" lang="en">More info</summary>'));
  assert.ok(html.includes('<div class="rich-details-body">'));
  assert.ok(html.includes('data-derived-from="list"'));

  // footnote reference -> citation anchor; citations block lists source link.
  assert.ok(html.includes('<sup class="citation-ref"><a href="#cite-1" role="doc-noteref" aria-label="Citation 1">[1]</a></sup>'));
  assert.ok(html.includes('<section class="rich-citations" data-block="citations"'));
  assert.ok(html.includes('role="doc-endnotes" aria-label="Sources"'));
  assert.ok(html.includes('<li id="cite-1" class="rich-citation" dir="ltr" lang="en"><a href="https://example.com/spec" target="_blank" rel="noopener noreferrer"><bdi>Spec link</bdi></a></li>'));
  // Unsafe source URL is stripped, visible label only.
  assert.ok(html.includes('<li id="cite-2" class="rich-citation" dir="ltr" lang="en"><bdi>evil</bdi></li>'));
  assert.ok(!html.includes('javascript:'));
  assert.ok(!/<a [^>]*href="javascript/i.test(html));

  // Hand-built details can be open; unclosed ::: details is flagged incomplete.
  assert.ok(renderBlocksToHtml([{ type: 'details', summary: 'S', open: true, blocks: [] }]).includes(' open>'));
  assert.ok(renderMarkdownSafe(':::details Unclosed\n- a').includes('data-incomplete="true"'));

  // Details/::: syntax is the only way to make a disclosure; raw HTML stays text.
  const raw = renderMarkdownSafe(':::details <img src=x onerror=alert(1)>\nbody\n:::');
  assert.ok(!raw.includes('<img'));
  assert.ok(raw.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

test('sanitizer: no executable HTML, no fetch, no model approval controls, injection-safe labels', () => {
  const hostile = [
    '| <img src=x onerror=alert(1)> | B " onmouseover="alert(2) |',
    '| --- | --- |',
    '| [js](javascript:alert(3)) | <script>alert(4)</script> |',
    '',
    '- <iframe srcdoc="<script>alert(5)</script>">',
    '  - Cost: <svg onload=alert(6)>',
    '  - Latency: 1',
    '',
    '- [x] <b onclick=alert(10)>done task</b>',
    '',
    ':::details[<img src=x onerror=alert(7)>]',
    '<style>body{display:none}</style>',
    ':::',
    '',
    '[^x]: [bad](data:text/html,<script>alert(8)</script>) <img src=x onerror=alert(9)>',
  ].join('\n');
  const html = renderMarkdownSafe(hostile);

  // Inspect real tags/attributes: escaped visible text that *mentions*
  // onerror= is inert source text (it stays visible, not executable).
  const tags = html.match(/<[^>]*>/g) ?? [];
  for (const pattern of [
    /<script\b/i,
    /<img\b/i,
    /<svg\b/i,
    /<iframe\b/i,
    /<object\b/i,
    /<style\b/i,
    /<link\b/i,
    /<form\b/i,
    /\son(?:error|load|mouseover)\s*=\s*["']/i,
    /\ssrc\s*=\s*["']/i,
    /\bsrcdoc\s*=\s*["']/i,
    /\shref\s*=\s*["'](?:javascript|data|vbscript):/i,
  ]) {
    assert.ok(!tags.some((tag) => pattern.test(tag)), `hostile markup must not survive: ${pattern}`);
  }
  assert.ok(!/<script\b/i.test(html));
  assert.ok(!/<img\b/i.test(html));
  assert.ok(!/<svg\b/i.test(html));
  assert.ok(!/<iframe\b/i.test(html));

  // The only inputs are the renderer's always-disabled task checkboxes.
  const inputs = html.match(/<input\b[^>]*>/g) ?? [];
  assert.equal(inputs.length, 2); // table view + hidden original view
  for (const input of inputs) {
    assert.ok(input.includes('type="checkbox"'));
    assert.ok(input.includes('disabled readonly'));
  }
  // No model/action approval controls: only view/copy/expand buttons exist.
  const buttons = html.match(/<button\b[^>]*>/g) ?? [];
  assert.ok(buttons.length > 0);
  for (const button of buttons) {
    assert.ok(button.includes('type="button"'));
    assert.ok(/data-rich-(?:view-button|action)=/.test(button));
    assert.ok(!/approve|approval|confirm|submit/i.test(button));
  }
  assert.ok(!/data-(?:approve|approval|confirm)/i.test(html));

  // Labels used for data-label/aria-label are attribute-escaped.
  assert.ok(html.includes('data-label="B &quot; onmouseover=&quot;alert(2)"'));
  assert.ok(html.includes('data-label="&lt;img src=x onerror=alert(1)&gt;"'));
  assert.ok(!html.includes('onmouseover="alert(2)"'));

  // Unsafe citation targets lose href but keep visible text.
  assert.ok(html.includes('role="doc-endnotes"'));
  assert.ok(!html.includes('href="data:'));
});

test('renderRichResponse preserves the exact original Markdown for copy/export and exposes block ids', () => {
  const markdown = '## Quote\r\n\r\n> quoted **text**\r\n\r\n```ts\r\nconst a = "<tag>";\r\n```\r\n\r\n- literal ١٢٣\r\n';
  const snapshot = renderRichResponse(markdown);
  assert.equal(snapshot.markdown, markdown);
  assert.equal(snapshot.html, renderMarkdownSafe(markdown));
  assert.deepEqual(snapshot.blockIds, computeBlockIds(markdown));
  // blockIds includes nested blocks too (e.g. the blockquote paragraph).
  assert.ok(snapshot.blockIds.length > snapshot.blocks.length);
  assert.deepEqual(
    snapshot.blockIds.filter((entry) => /^blocks\[\d+\]$/.test(entry.path)).map((entry) => entry.type),
    snapshot.blocks.map((block) => block.type),
  );

  // Prose, quote, code and literal data keep their exact text (decoded).
  assert.ok(snapshot.html.includes('quoted <strong>text</strong>'));
  assert.ok(snapshot.html.includes('const a = &quot;&lt;tag&gt;&quot;;\n'));
  const listHtml = snapshot.html.slice(snapshot.html.indexOf('data-rich-panel="original"'));
  assert.ok(listHtml.includes('literal ١٢٣'));
  assert.equal(snapshot.markdown.slice(snapshot.markdown.indexOf('```ts'), snapshot.markdown.indexOf('```\r\n\r\n- literal') + 3), '```ts\r\nconst a = "<tag>";\r\n```');
});
