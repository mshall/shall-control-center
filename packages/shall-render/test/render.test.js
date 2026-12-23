// Renderer contract tests: HTML structure, direction handling, table/list/code
// rendering, options, determinism and streaming stability.
//
// V7-A1-06 first slice: lists render as tables by default (original list kept
// for the Table/Original toggle), blocks get deterministic ids and direction
// is detected per container. Inline-only assertions still use the legacy
// `renderInlineMarkdown(text)` signature where no block context exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBlockIds,
  parseMarkdownDocument,
  parseMarkdownToBlocks,
  renderBlocksToHtml,
  renderInlineMarkdown,
  renderMarkdownSafe,
} from '../src/index.js';

test('renders headings and paragraphs with detected direction, ids and inline formatting', () => {
  const markdown = '# Title\n\nHello **bold**, *italic*, ~~gone~~, `x < y`,\nand line two.';
  const [heading, paragraph] = computeBlockIds(markdown);
  const html = renderMarkdownSafe(markdown);
  assert.ok(
    html.startsWith(
      `<h1 data-block="heading" id="${heading.id}" data-block-id="${heading.id}" dir="ltr" lang="en">Title</h1>`,
    ),
  );
  assert.ok(
    html.includes(
      `<p data-block="paragraph" id="${paragraph.id}" data-block-id="${paragraph.id}" dir="ltr" lang="en">Hello <strong>bold</strong>, <em>italic</em>, <del>gone</del>, <code dir="ltr">x &lt; y</code>,<br />\nand line two.</p>`,
    ),
  );
});

test('nests emphasis correctly and leaves unmatched or escaped markers literal', () => {
  assert.equal(
    renderInlineMarkdown('**a *b* c** and *a **b** c* and ***both***'),
    '<strong>a <em>b</em> c</strong> and <em>a <strong>b</strong> c</em> and <strong><em>both</em></strong>',
  );
  assert.equal(
    renderInlineMarkdown('``a ` b`` and `x < y` and \\*literal\\* and a_b_c'),
    '<code dir="ltr">a ` b</code> and <code dir="ltr">x &lt; y</code> and *literal* and a_b_c',
  );
  assert.equal(renderInlineMarkdown('an `unclosed tick and **open'), 'an `unclosed tick and **open');
});

test('renders fenced code as pre dir=ltr with language class, escaped labels and escaped content', () => {
  const html = renderMarkdownSafe(
    '```js filename="src/<app>.js"\nconst s = "<script>";\n```\n\n```\nplain\n```',
  );
  assert.ok(html.includes('<span class="code-filename" dir="auto">src/&lt;app&gt;.js</span> <span class="code-language">js</span>'));
  assert.ok(html.includes('<pre dir="ltr"><code class="language-js">const s = &quot;&lt;script&gt;&quot;;\n</code></pre>'));
  assert.ok(html.includes('<span class="code-language">text</span>'));
  assert.ok(html.includes('<pre dir="ltr"><code class="language-text">plain\n</code></pre>'));
  assert.ok(!html.includes('<script>'));
});

test('renders diff lines with add/del/meta/hunk/context classes and escaped content', () => {
  const markdown =
    '```diff\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old <b>\n+new <img src=x onerror=alert(1)>\n context\n```';
  const [entry] = computeBlockIds(markdown);
  const html = renderMarkdownSafe(markdown);
  assert.ok(
    html.includes(
      `<figure class="code-block is-diff" data-block="code" id="${entry.id}" data-block-id="${entry.id}" data-language="diff" data-diff="true">`,
    ),
  );
  assert.ok(html.includes('<span class="diff-line diff-meta">--- a/x</span>'));
  assert.ok(html.includes('<span class="diff-line diff-meta">+++ b/x</span>'));
  assert.ok(html.includes('<span class="diff-line diff-hunk">@@ -1 +1 @@</span>'));
  assert.ok(html.includes('<span class="diff-line diff-del">-old &lt;b&gt;</span>'));
  assert.ok(html.includes('<span class="diff-line diff-add">+new &lt;img src=x onerror=alert(1)&gt;</span>'));
  assert.ok(html.includes('<span class="diff-line diff-context"> context</span>'));
  assert.equal((html.match(/class="diff-line /g) ?? []).length, 7); // + trailing empty line
  assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('<b>'));
});

test('renders nested unordered/ordered lists as tables by default and keeps the original nested list', () => {
  const markdown = '- parent\n  1. first\n  2. second\n- sibling\n\n4. four\n5. five';
  const topLevel = computeBlockIds(markdown)
    .filter((entry) => /^blocks\[\d+\]$/.test(entry.path))
    .map((entry) => entry.id);
  const html = renderMarkdownSafe(markdown);
  assert.ok(
    html.includes(
      `<section class="rich-block rich-list-block" data-block="list" id="${topLevel[0]}" data-block-id="${topLevel[0]}" data-list-kind="simple" data-list-nested="true" data-rich-list-view="table" dir="ltr" lang="en">`,
    ),
  );
  const numbers = [...html.matchAll(/data-label="#">([^<]+)<\/th>/g)].map((match) => match[1]);
  assert.deepEqual(numbers, ['1', '1.1', '1.2', '2', '4', '5']);
  const texts = ['parent', 'first', 'second', 'sibling', 'four', 'five'];
  let at = -1;
  for (const text of texts) {
    const next = html.indexOf(`<div class="rich-cell-value">${text}</div>`);
    assert.ok(next > at, `${text} keeps source order`);
    at = next;
  }
  assert.ok(html.includes('data-depth="1"'));
  // The Original panel keeps the actual nested list markup.
  const original = html.slice(html.indexOf('data-rich-panel="original"'));
  assert.ok(original.includes('<ul class="message-list list-unordered" data-original-list="true" dir="ltr" lang="en">'));
  assert.ok(original.includes('<ol class="message-list list-ordered" data-original-list="true" dir="ltr" lang="en">'));
  assert.ok(original.includes('<li class="list-item" dir="ltr" lang="en"><span class="list-item-text" dir="ltr" lang="en">parent</span>'));
  assert.ok(original.includes('<ol class="message-list list-ordered" data-original-list="true" dir="ltr" lang="en" start="4">'));
  assert.ok(original.includes('<span class="list-item-text" dir="ltr" lang="en">five</span>'));
  // The 4/5 list is a separate table block that honours `start`.
  assert.ok(
    html.includes(
      `<section class="rich-block rich-list-block" data-block="list" id="${topLevel[1]}" data-block-id="${topLevel[1]}" data-list-kind="steps" data-rich-list-view="table" dir="ltr" lang="en">`,
    ),
  );
  // listTables:false restores the legacy list-only rendering.
  const legacy = renderMarkdownSafe(markdown, { listTables: false });
  assert.ok(legacy.includes('<ul class="message-list list-unordered" data-block="list" dir="ltr" lang="en">'));
  assert.ok(legacy.includes('<ol class="message-list list-ordered" data-block="list" dir="ltr" lang="en" start="4">'));
  assert.ok(!legacy.includes('<table'));
});

test('renders task lists as tables whose checkboxes stay disabled/readonly even when readOnly is false', () => {
  const html = renderMarkdownSafe('- [x] done\n- [ ] todo\n- plain', { readOnly: false });
  const tablePanel = html.slice(html.indexOf('data-rich-panel="table"'), html.indexOf('data-rich-panel="original"'));
  assert.equal((tablePanel.match(/type="checkbox"/g) ?? []).length, 2);
  assert.equal((tablePanel.match(/disabled readonly/g) ?? []).length, 2);
  assert.ok(tablePanel.includes('<input type="checkbox" class="task-checkbox" disabled readonly checked aria-label="Completed task" />'));
  assert.ok(tablePanel.includes('<input type="checkbox" class="task-checkbox" disabled readonly aria-label="Incomplete task" />'));
  const original = html.slice(html.indexOf('data-rich-panel="original"'));
  assert.equal((original.match(/type="checkbox"/g) ?? []).length, 2);
  assert.ok(original.includes('<input type="checkbox" class="task-checkbox" disabled readonly checked aria-label="Completed task" /> <span class="list-item-text" dir="ltr" lang="en">done</span>'));
  assert.ok(original.includes('<input type="checkbox" class="task-checkbox" disabled readonly aria-label="Incomplete task" /> <span class="list-item-text" dir="ltr" lang="en">todo</span>'));
  assert.ok(html.includes('class="list-item task-item" data-checked="true"'));
  assert.ok(html.includes('class="list-item task-item" data-checked="false"'));
  assert.ok(html.includes('class="message-list list-unordered task-list" data-original-list="true"'));
});

test('renders authored tables semantically with table, caption, alignments, labels and copy tools', () => {
  const markdown = 'Table: **Q1**\n| A | B |\n| :--- | ---: |\n| x **y** | 1 |\n| only |';
  const [entry] = computeBlockIds(markdown);
  const html = renderMarkdownSafe(markdown);
  assert.ok(
    html.includes(
      `<section class="rich-block rich-table-block" data-block="table" id="${entry.id}" data-block-id="${entry.id}">`,
    ),
  );
  assert.ok(
    html.includes(
      `<div class="table-wrap rich-table-wrap" id="${entry.id}-table" role="region" aria-label="Table" tabindex="0" data-rich-table="authored" data-row-count="2">`,
    ),
  );
  assert.ok(html.includes('<table class="message-table"><caption dir="ltr" lang="en"><strong>Q1</strong></caption><colgroup>'));
  assert.match(
    html,
    /<thead><tr><th class="align-left" scope="col" dir="ltr" lang="en" data-align="left" style="text-align: left" data-column-index="0">A<\/th><th class="align-right" scope="col" dir="ltr" lang="en" data-align="right" style="text-align: right" data-column-index="1">B<\/th><\/tr><\/thead>/,
  );
  assert.ok(html.includes('<thead>') && html.includes('</thead>') && html.includes('<tbody>') && html.includes('</tbody>'));
  assert.ok(html.includes('<td class="align-left" dir="ltr" lang="en" data-align="left" style="text-align: left" data-label="A" data-column-index="0"><div class="rich-cell-value">x <strong>y</strong></div>'));
  assert.ok(html.includes('<td class="align-right" dir="ltr" data-align="right" style="text-align: right" data-label="B" data-column-index="1"><div class="rich-cell-value">1</div>'));
  assert.ok(html.includes('data-label="B" data-column-index="1"><div class="rich-cell-value"></div>'));
  assert.equal((html.match(/<tr\b/g) ?? []).length, 3);
});

test('supports multi-row headers, extra columns and opt-in numeric cell alignment', () => {
  const blocks = [
    {
      type: 'table',
      header: [
        ['A', 'B', 'C'],
        ['1', '5', '9'],
      ],
      alignments: ['left', null],
      rows: [['1,234.50'], ['$3.00', 'x', 'extra']],
    },
  ];
  const plain = renderBlocksToHtml(blocks);
  assert.equal((plain.match(/<thead>/g) ?? []).length, 1);
  assert.equal((plain.match(/<th /g) ?? []).length, 6); // 2 header rows x 3 columns
  assert.equal((plain.match(/<tr\b/g) ?? []).length, 4); // 2 header rows + 2 body rows
  assert.ok(plain.includes('>extra</div>'));
  assert.ok(!plain.includes('cell-numeric'));

  const numeric = renderBlocksToHtml(blocks, { numericAlignment: true });
  assert.match(numeric, /<td class="cell-numeric align-left"[^>]*data-cell-kind="numeric" data-align="left"[^>]*><div class="rich-cell-value">1,234\.50<\/div>/);
  assert.match(numeric, /<td class="cell-numeric align-left"[^>]*data-cell-kind="numeric" data-align="left"[^>]*><div class="rich-cell-value">\$3\.00<\/div>/);
  assert.ok(!/<th class="[^"]*cell-numeric/.test(numeric));

  const auto = renderBlocksToHtml(
    [{ type: 'table', header: ['Amount'], alignments: [null], rows: [['42 kg'], ['n/a']] }],
    { numericAlignment: true },
  );
  assert.match(auto, /<td class="cell-numeric align-right"[^>]*data-cell-kind="numeric" data-align="right"[^>]*><div class="rich-cell-value">42 kg<\/div>/);
  assert.ok(auto.includes('<div class="rich-cell-value">n/a</div>'));

  const explicitLeft = renderBlocksToHtml(
    [{ type: 'table', header: ['Amount'], alignments: ['left'], rows: [['42']] }],
    { numericAlignment: true },
  );
  assert.match(explicitLeft, /<td class="cell-numeric align-left"[^>]*data-cell-kind="numeric" data-align="left"[^>]*><div class="rich-cell-value">42<\/div>/);
});

test('renders blockquotes and callouts with role=note, kind classes, titles and text-or-blocks content', () => {
  const html = renderMarkdownSafe(
    '> quoted **text**\n\n> [!WARNING] Watch <b>out</b>\n> body\n> - point',
  );
  assert.ok(html.includes('<blockquote data-block="blockquote"'));
  assert.ok(html.includes('dir="auto"><p data-block="paragraph"'));
  assert.ok(html.includes('>quoted <strong>text</strong></p></blockquote>'));
  assert.ok(html.includes('class="callout callout-warning" data-block="callout"'));
  assert.ok(html.includes('data-callout="warning" role="note" aria-label="Warning callout"'));
  assert.ok(html.includes('<p class="callout-title" dir="ltr" lang="en">Watch &lt;b&gt;out&lt;/b&gt;</p>'));
  assert.ok(html.includes('<div class="callout-body" dir="auto"><p data-block="paragraph"'));
  assert.ok(html.includes('<span class="list-item-text" dir="ltr" lang="en">point</span>'));
  assert.ok(!html.includes('<b>'));

  const textCallout = renderBlocksToHtml([{ type: 'callout', kind: 'success', text: 'All **good**' }]);
  assert.ok(textCallout.includes('class="callout callout-success"'));
  assert.ok(textCallout.includes('<p class="callout-title" dir="ltr" lang="en">Success</p>'));
  assert.ok(textCallout.includes('<div class="callout-body" dir="auto"><p dir="auto">All <strong>good</strong></p></div>'));
});

test('renders math and mermaid as deferred, source-escaped placeholders (never as rendered output)', () => {
  const html = renderMarkdownSafe(
    '$$\\frac{a}{b} <img src=x onerror=alert(1)>$$\n\n```mermaid\ngraph TD;\nA-->B["<script>"];\n```',
  );
  assert.match(
    html,
    /<pre class="math math-block" data-block="math" id="[^"]+" data-block-id="[^"]+" data-renderer="deferred" dir="ltr" aria-label="Math source \(rendering deferred\)"><code>/,
  );
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.match(
    html,
    /<figure class="mermaid-block" data-block="mermaid" id="[^"]+" data-block-id="[^"]+" data-renderer="deferred"><figcaption class="mermaid-label" dir="ltr">Mermaid source \(diagram rendering deferred\)<\/figcaption><pre class="mermaid-source" dir="ltr"><code>/,
  );
  assert.ok(html.includes('A--&gt;B[&quot;&lt;script&gt;&quot;];'));
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img'));
  assert.ok(renderMarkdownSafe('```mermaid\ngraph TD').includes('data-renderer="deferred" data-incomplete="true"'));
  assert.ok(renderMarkdownSafe('$$\na+b').includes('data-renderer="deferred" data-incomplete="true"'));
});

test('renders inline math without turning ordinary dollar amounts into formulas', () => {
  const markdown = 'It costs $5 and $10; the formula $x^2 + y^2$ is inline.';
  const [entry] = computeBlockIds(markdown);
  const html = renderMarkdownSafe(markdown);
  assert.equal(
    html,
    `<p data-block="paragraph" id="${entry.id}" data-block-id="${entry.id}" dir="ltr" lang="en">It costs $5 and $10; the formula <code class="math math-inline" data-renderer="deferred" dir="ltr">x^2 + y^2</code> is inline.</p>`,
  );
});

test('detects rtl per container, isolates opposite-direction runs with bdi, and keeps code/pre ltr', () => {
  const markdown =
    '# مرحبا\n\nنص عربي **عريض** مع `code` ومزيج English 123.\n\n- عنصر\n\n| عمود | قيمة |\n| --- | ---: |\n| نص | 5 |\n\n> [!NOTE] ملاحظة\n> نص\n\n```js\nconst x = 1;\n```';
  const html = renderMarkdownSafe(markdown);
  assert.ok(html.startsWith('<h1 data-block="heading" id="rich-'));
  assert.ok(html.includes(' dir="rtl" lang="ar">مرحبا</h1>'));
  assert.ok(
    html.includes(
      ' dir="rtl" lang="ar">نص عربي <strong>عريض</strong> مع <code dir="ltr">code</code> ومزيج <bdi dir="ltr" lang="en">English 123</bdi>.</p>',
    ),
  );
  assert.ok(html.includes('<span class="list-item-text" dir="rtl" lang="ar">عنصر</span>'));
  assert.ok(html.includes('<th scope="col" dir="rtl" lang="ar" data-column-index="0">عمود</th>'));
  assert.ok(html.includes('<td class="align-right" dir="ltr" data-align="right" style="text-align: right" data-label="قيمة" data-column-index="1"><div class="rich-cell-value">5</div>'));
  assert.ok(html.includes('<p class="callout-title" dir="rtl" lang="ar">ملاحظة</p>'));
  assert.ok(html.includes('<pre dir="ltr"><code class="language-js">const x = 1;\n</code></pre>'));
});

test('accepts Markdown, blocks and versioned documents; wrap adds a versioned dir=auto root', () => {
  const markdown = 'Hello **world**';
  const blocks = parseMarkdownToBlocks(markdown);
  const doc = parseMarkdownDocument(markdown);
  const fromMarkdown = renderMarkdownSafe(markdown);
  const fromBlocks = renderBlocksToHtml(blocks);
  const fromDoc = renderBlocksToHtml(doc);
  assert.equal(fromMarkdown, fromBlocks);
  assert.equal(fromMarkdown, fromDoc);
  assert.ok(!fromMarkdown.includes('message-blocks'));

  const wrapped = renderMarkdownSafe(markdown, { wrap: true });
  assert.ok(wrapped.startsWith('<div class="message-blocks" data-schema-version="1" dir="auto">'));
  assert.ok(wrapped.endsWith('</div>'));
  assert.equal(renderMarkdownSafe(''), '');
  assert.equal(renderBlocksToHtml({ version: '1', blocks: [] }), '');
  assert.equal(renderBlocksToHtml([], { wrap: true }), '<div class="message-blocks" data-schema-version="1" dir="auto"></div>');
});

test('renders rawHtml blocks as escaped source and thematic breaks as hr', () => {
  const html = renderBlocksToHtml([
    { type: 'rawHtml', html: '<img src=x onerror=alert(1)>' },
    { type: 'thematicBreak' },
  ]);
  assert.match(
    html,
    /<pre class="raw-html" data-block="raw-html" id="[^"]+" data-block-id="[^"]+" data-renderer="escaped" dir="ltr" aria-label="Raw HTML source \(not rendered\)"><code>&lt;img src=x onerror=alert\(1\)&gt;<\/code><\/pre>/,
  );
  assert.match(html, /<hr data-block="thematic-break" id="[^"]+" data-block-id="[^"]+" \/>/);
  assert.ok(!html.includes('<img'));
  assert.equal(renderMarkdownSafe('a\n\n---\n\nb').includes('data-block="thematic-break"'), true);
});

test('is deterministic and matches the stable rich-document snapshot', () => {
  const markdown = '## Notes\n\n- **one**\n- two\n\n| A | B |\n| --- | ---: |\n| 1 | 2 |\n\n```js\nlet x = 1;\n```';
  const expected = "<h2 data-block=\"heading\" id=\"rich-c1c2de7d0bc99a71\" data-block-id=\"rich-c1c2de7d0bc99a71\" data-section-number=\"1\" dir=\"ltr\" lang=\"en\">Notes</h2>\n<section class=\"rich-block rich-list-block\" data-block=\"list\" id=\"rich-c65cee09d70d5bdd\" data-block-id=\"rich-c65cee09d70d5bdd\" data-list-kind=\"simple\" data-rich-list-view=\"table\" dir=\"ltr\" lang=\"en\"><div class=\"rich-block-toolbar\" role=\"group\" aria-label=\"List display and tools\" dir=\"ltr\" lang=\"en\"><button type=\"button\" class=\"rich-view-button\" data-rich-view-button=\"table\" data-rich-block=\"rich-c65cee09d70d5bdd\" aria-pressed=\"true\" aria-controls=\"rich-c65cee09d70d5bdd-panel-table rich-c65cee09d70d5bdd-panel-original\">Table</button><button type=\"button\" class=\"rich-view-button\" data-rich-view-button=\"original\" data-rich-block=\"rich-c65cee09d70d5bdd\" aria-pressed=\"false\" aria-controls=\"rich-c65cee09d70d5bdd-panel-table rich-c65cee09d70d5bdd-panel-original\">Original</button><button type=\"button\" class=\"rich-action-button rich-table-tool\" data-rich-action=\"copy-table\" data-rich-block=\"rich-c65cee09d70d5bdd\" aria-controls=\"rich-c65cee09d70d5bdd-table\" aria-label=\"Copy table\">Copy table</button></div><div class=\"rich-list-view\" data-rich-panel=\"table\" id=\"rich-c65cee09d70d5bdd-panel-table\"><div class=\"table-wrap rich-table-wrap\" id=\"rich-c65cee09d70d5bdd-table\" role=\"region\" aria-label=\"List as table\" tabindex=\"0\" data-rich-table=\"derived\" data-list-kind=\"simple\" data-row-count=\"2\"><table class=\"message-table\" data-derived-from=\"list\"><caption class=\"rich-visually-hidden\">List as table</caption><colgroup><col style=\"width: 12%\" /><col style=\"width: 88%\" /></colgroup><thead><tr><th scope=\"col\" class=\"rich-col-index\" data-column-kind=\"index\" data-column-key=\"#\" dir=\"ltr\">#</th><th scope=\"col\" class=\"rich-col-item\" data-column-kind=\"item\" data-column-key=\"item\" dir=\"ltr\" lang=\"en\">Item</th></tr></thead><tbody>\n<tr class=\"rich-row\" data-row-index=\"1\" data-depth=\"0\"><th scope=\"row\" class=\"rich-cell-index rich-col-index\" data-depth=\"0\" dir=\"ltr\" data-label=\"#\">1</th><td class=\"rich-col-item\" data-label=\"Item\" dir=\"ltr\" lang=\"en\"><div class=\"rich-cell-value\"><strong>one</strong></div><button type=\"button\" class=\"rich-copy-cell\" data-rich-action=\"copy-cell\" aria-label=\"Copy cell: row 1, Item\" title=\"Copy cell\"></button></td></tr>\n<tr class=\"rich-row\" data-row-index=\"2\" data-depth=\"0\"><th scope=\"row\" class=\"rich-cell-index rich-col-index\" data-depth=\"0\" dir=\"ltr\" data-label=\"#\">2</th><td class=\"rich-col-item\" data-label=\"Item\" dir=\"ltr\" lang=\"en\"><div class=\"rich-cell-value\">two</div><button type=\"button\" class=\"rich-copy-cell\" data-rich-action=\"copy-cell\" aria-label=\"Copy cell: row 2, Item\" title=\"Copy cell\"></button></td></tr>\n</tbody></table></div></div><div class=\"rich-list-view\" data-rich-panel=\"original\" id=\"rich-c65cee09d70d5bdd-panel-original\" hidden><ul class=\"message-list list-unordered\" data-original-list=\"true\" dir=\"ltr\" lang=\"en\">\n<li class=\"list-item\" dir=\"ltr\" lang=\"en\"><span class=\"list-item-text\" dir=\"ltr\" lang=\"en\"><strong>one</strong></span></li>\n<li class=\"list-item\" dir=\"ltr\" lang=\"en\"><span class=\"list-item-text\" dir=\"ltr\" lang=\"en\">two</span></li>\n</ul></div></section>\n<section class=\"rich-block rich-table-block\" data-block=\"table\" id=\"rich-7c475a11e82e31e5\" data-block-id=\"rich-7c475a11e82e31e5\"><div class=\"rich-block-toolbar\" role=\"group\" aria-label=\"Table tools\" dir=\"ltr\" lang=\"en\"><button type=\"button\" class=\"rich-action-button rich-table-tool\" data-rich-action=\"copy-table\" data-rich-block=\"rich-7c475a11e82e31e5\" aria-controls=\"rich-7c475a11e82e31e5-table\" aria-label=\"Copy table\">Copy table</button></div><div class=\"table-wrap rich-table-wrap\" id=\"rich-7c475a11e82e31e5-table\" role=\"region\" aria-label=\"Table\" tabindex=\"0\" data-rich-table=\"authored\" data-row-count=\"1\"><table class=\"message-table\"><colgroup><col style=\"width: 50%\" /><col style=\"width: 50%\" /></colgroup><thead><tr><th scope=\"col\" dir=\"ltr\" lang=\"en\" data-column-index=\"0\">A</th><th class=\"align-right\" scope=\"col\" dir=\"ltr\" lang=\"en\" data-align=\"right\" style=\"text-align: right\" data-column-index=\"1\">B</th></tr></thead><tbody>\n<tr data-row-index=\"1\"><td dir=\"ltr\" data-label=\"A\" data-column-index=\"0\"><div class=\"rich-cell-value\">1</div><button type=\"button\" class=\"rich-copy-cell\" data-rich-action=\"copy-cell\" aria-label=\"Copy cell: row 1, A\" title=\"Copy cell\"></button></td><td class=\"align-right\" dir=\"ltr\" data-align=\"right\" style=\"text-align: right\" data-label=\"B\" data-column-index=\"1\"><div class=\"rich-cell-value\">2</div><button type=\"button\" class=\"rich-copy-cell\" data-rich-action=\"copy-cell\" aria-label=\"Copy cell: row 1, B\" title=\"Copy cell\"></button></td></tr>\n</tbody></table></div></section>\n<figure class=\"code-block\" data-block=\"code\" id=\"rich-f5e0e1da189c02c6\" data-block-id=\"rich-f5e0e1da189c02c6\" data-language=\"js\"><figcaption class=\"code-header\" dir=\"ltr\"><span class=\"code-language\">js</span></figcaption><pre dir=\"ltr\"><code class=\"language-js\">let x = 1;\n</code></pre></figure>";
  const html = renderMarkdownSafe(markdown);
  assert.equal(html, expected);
  assert.equal(renderMarkdownSafe(markdown), html);
  assert.deepEqual(parseMarkdownToBlocks(markdown), parseMarkdownToBlocks(markdown));
});

test('tolerates streaming chunks: incomplete fences/tables render complete HTML without duplication', () => {
  const first = renderMarkdownSafe('Intro\n\n```js\nconst a = 1;');
  assert.ok(first.includes('data-incomplete="true"'));
  assert.ok(first.includes('const a = 1;'));
  assert.ok(!first.includes('const b'));
  assert.equal((first.match(/<figure /g) ?? []).length, (first.match(/<\/figure>/g) ?? []).length);

  const second = renderMarkdownSafe('Intro\n\n```js\nconst a = 1;\nconst b = 2;\n```');
  assert.ok(!second.includes('data-incomplete="true"'));
  assert.equal(second.split('const a = 1;').length - 1, 1);
  assert.equal(second.split('const b = 2;').length - 1, 1);
  assert.ok(second.endsWith('</figure>'));

  const partialTable = renderMarkdownSafe('| A | B |\n| --- | --- |\n| 1 |');
  assert.ok(partialTable.includes('<table class="message-table">'));
  assert.ok(partialTable.includes('<div class="rich-cell-value">1</div><button'));
  assert.ok(partialTable.includes('<div class="rich-cell-value"></div><button'));
  assert.ok(partialTable.endsWith('</section>'));

  // Until the delimiter row arrives the header is ordinary paragraph text.
  const headerOnly = renderMarkdownSafe('| A | B |\n| 1 | 2 |');
  assert.ok(headerOnly.startsWith('<p data-block="paragraph"'));
  assert.ok(!headerOnly.includes('<table'));
  assert.equal(headerOnly.includes('<td'), false);
});
