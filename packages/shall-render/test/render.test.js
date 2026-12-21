// Renderer contract tests: HTML structure, direction handling, table/list/code
// rendering, options, determinism and streaming stability.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMarkdownDocument,
  parseMarkdownToBlocks,
  renderBlocksToHtml,
  renderInlineMarkdown,
  renderMarkdownSafe,
} from '../src/index.js';

test('renders headings and paragraphs with dir=auto and inline formatting', () => {
  const html = renderMarkdownSafe(
    '# Title\n\nHello **bold**, *italic*, ~~gone~~, `x < y`,\nand line two.',
  );
  assert.ok(html.startsWith('<h1 data-block="heading" dir="auto">Title</h1>'));
  assert.ok(html.includes('<p data-block="paragraph" dir="auto">Hello <strong>bold</strong>, <em>italic</em>, <del>gone</del>, <code dir="ltr">x &lt; y</code>,<br />\nand line two.</p>'));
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
  const html = renderMarkdownSafe(
    '```diff\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old <b>\n+new <img src=x onerror=alert(1)>\n context\n```',
  );
  assert.ok(html.includes('<figure class="code-block is-diff" data-block="code" data-language="diff" data-diff="true">'));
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

test('renders nested unordered/ordered lists and ordered start attributes', () => {
  const html = renderMarkdownSafe('- parent\n  1. first\n  2. second\n- sibling\n\n4. four\n5. five');
  assert.ok(html.includes('<ul class="message-list list-unordered" data-block="list" dir="auto">'));
  assert.ok(
    html.includes(
      '<li class="list-item"><span class="list-item-text" dir="auto">parent</span>\n' +
        '<ol class="message-list list-ordered" data-block="list" dir="auto">\n' +
        '<li class="list-item"><span class="list-item-text" dir="auto">first</span></li>',
    ),
  );
  assert.ok(html.includes('</ol></li>\n<li class="list-item"><span class="list-item-text" dir="auto">sibling</span></li>'));
  assert.ok(html.includes('<ol class="message-list list-ordered" data-block="list" dir="auto" start="4">'));
  assert.ok(html.includes('<span class="list-item-text" dir="auto">five</span>'));
});

test('renders task lists with checkboxes that stay disabled/readonly even when readOnly is false', () => {
  const html = renderMarkdownSafe('- [x] done\n- [ ] todo\n- plain', { readOnly: false });
  assert.equal((html.match(/type="checkbox"/g) ?? []).length, 2);
  assert.equal((html.match(/disabled readonly/g) ?? []).length, 2);
  assert.ok(html.includes('<input type="checkbox" class="task-checkbox" disabled readonly checked aria-label="Completed task" /> <span class="list-item-text" dir="auto">done</span>'));
  assert.ok(html.includes('<input type="checkbox" class="task-checkbox" disabled readonly aria-label="Incomplete task" /> <span class="list-item-text" dir="auto">todo</span>'));
  assert.ok(html.includes('class="list-item task-item" data-checked="true"'));
  assert.ok(html.includes('class="list-item task-item" data-checked="false"'));
  assert.ok(html.includes('class="message-list list-unordered task-list"'));
});

test('renders tables semantically with thead/tbody, caption, alignments, inline cells and padded rows', () => {
  const html = renderMarkdownSafe(
    'Table: **Q1**\n| A | B |\n| :--- | ---: |\n| x **y** | 1 |\n| only |',
  );
  assert.ok(
    html.includes(
      '<div class="table-wrap" data-block="table" role="region" aria-label="Table" tabindex="0">' +
        '<table class="message-table"><caption dir="auto"><strong>Q1</strong></caption>',
    ),
  );
  assert.ok(
    /<thead><tr><th class="align-left" scope="col" dir="auto" data-align="left" style="text-align: left">A<\/th><th class="align-right" scope="col" dir="auto" data-align="right" style="text-align: right">B<\/th><\/tr><\/thead>/.test(
      html,
    ),
  );
  assert.ok(html.includes('<thead>') && html.includes('</thead>') && html.includes('<tbody>') && html.includes('</tbody>'));
  assert.ok(html.includes('<td class="align-left" dir="auto" data-align="left" style="text-align: left">x <strong>y</strong></td>'));
  assert.ok(html.includes('<td class="align-right" dir="auto" data-align="right" style="text-align: right">1</td>'));
  assert.ok(html.includes('<tr><td class="align-left" dir="auto" data-align="left" style="text-align: left">only</td><td class="align-right" dir="auto" data-align="right" style="text-align: right"></td></tr>'));
  assert.equal((html.match(/<tr>/g) ?? []).length, 3);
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
  assert.equal((plain.match(/<tr>/g) ?? []).length, 4); // 2 header rows + 2 body rows
  assert.ok(plain.includes('>extra</td>'));
  assert.ok(!plain.includes('cell-numeric'));

  const numeric = renderBlocksToHtml(blocks, { numericAlignment: true });
  assert.ok(numeric.includes('<td class="cell-numeric align-left" dir="auto" data-cell-kind="numeric" data-align="left" style="text-align: left">1,234.50</td>'));
  assert.ok(numeric.includes('<td class="cell-numeric align-left" dir="auto" data-cell-kind="numeric" data-align="left" style="text-align: left">$3.00</td>'));
  assert.ok(!/<th class="[^"]*cell-numeric/.test(numeric));

  const auto = renderBlocksToHtml(
    [{ type: 'table', header: ['Amount'], alignments: [null], rows: [['42 kg'], ['n/a']] }],
    { numericAlignment: true },
  );
  assert.ok(auto.includes('<td class="cell-numeric align-right" dir="auto" data-cell-kind="numeric" data-align="right" style="text-align: right">42 kg</td>'));
  assert.ok(auto.includes('<td dir="auto">n/a</td>'));

  const explicitLeft = renderBlocksToHtml(
    [{ type: 'table', header: ['Amount'], alignments: ['left'], rows: [['42']] }],
    { numericAlignment: true },
  );
  assert.ok(explicitLeft.includes('<td class="cell-numeric align-left" dir="auto" data-cell-kind="numeric" data-align="left" style="text-align: left">42</td>'));
});

test('renders blockquotes and callouts with role=note, kind classes, titles and text-or-blocks content', () => {
  const html = renderMarkdownSafe(
    '> quoted **text**\n\n> [!WARNING] Watch <b>out</b>\n> body\n> - point',
  );
  assert.ok(html.includes('<blockquote data-block="blockquote" dir="auto"><p data-block="paragraph" dir="auto">quoted <strong>text</strong></p></blockquote>'));
  assert.ok(
    html.includes(
      '<aside class="callout callout-warning" data-block="callout" data-callout="warning" role="note" aria-label="Warning callout">',
    ),
  );
  assert.ok(html.includes('<p class="callout-title" dir="auto">Watch &lt;b&gt;out&lt;/b&gt;</p>'));
  assert.ok(html.includes('<div class="callout-body" dir="auto"><p data-block="paragraph" dir="auto">body</p>'));
  assert.ok(html.includes('<li class="list-item"><span class="list-item-text" dir="auto">point</span></li>'));
  assert.ok(!html.includes('<b>'));

  const textCallout = renderBlocksToHtml([{ type: 'callout', kind: 'success', text: 'All **good**' }]);
  assert.ok(textCallout.includes('class="callout callout-success"'));
  assert.ok(textCallout.includes('<p class="callout-title" dir="auto">Success</p>'));
  assert.ok(textCallout.includes('<div class="callout-body" dir="auto"><p dir="auto">All <strong>good</strong></p></div>'));
});

test('renders math and mermaid as deferred, source-escaped placeholders (never as rendered output)', () => {
  const html = renderMarkdownSafe(
    '$$\\frac{a}{b} <img src=x onerror=alert(1)>$$\n\n```mermaid\ngraph TD;\nA-->B["<script>"];\n```',
  );
  assert.ok(
    /<pre class="math math-block" data-block="math" data-renderer="deferred" dir="ltr" aria-label="Math source \(rendering deferred\)"><code>/.test(
      html,
    ),
  );
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('<figure class="mermaid-block" data-block="mermaid" data-renderer="deferred"><figcaption class="mermaid-label" dir="ltr">Mermaid source (diagram rendering deferred)</figcaption><pre class="mermaid-source" dir="ltr"><code>'));
  assert.ok(html.includes('A--&gt;B[&quot;&lt;script&gt;&quot;];'));
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img'));
  assert.ok(renderMarkdownSafe('```mermaid\ngraph TD').includes('data-renderer="deferred" data-incomplete="true"'));
  assert.ok(renderMarkdownSafe('$$\na+b').includes('data-renderer="deferred" data-incomplete="true"'));
});

test('renders inline math without turning ordinary dollar amounts into formulas', () => {
  const html = renderMarkdownSafe('It costs $5 and $10; the formula $x^2 + y^2$ is inline.');
  assert.equal(
    html,
    '<p data-block="paragraph" dir="auto">It costs $5 and $10; the formula <code class="math math-inline" data-renderer="deferred" dir="ltr">x^2 + y^2</code> is inline.</p>',
  );
});

test('uses dir=auto on text containers and dir=ltr on code/pre while preserving Arabic', () => {
  const html = renderMarkdownSafe(
    '# مرحبا\n\nنص عربي **عريض** مع `code` ومزيج English 123.\n\n- عنصر\n\n| عمود | قيمة |\n| --- | ---: |\n| نص | 5 |\n\n> [!NOTE] ملاحظة\n> نص\n\n```js\nconst x = 1;\n```',
  );
  assert.ok(html.startsWith('<h1 data-block="heading" dir="auto">مرحبا</h1>'));
  assert.ok(
    html.includes(
      '<p data-block="paragraph" dir="auto">نص عربي <strong>عريض</strong> مع <code dir="ltr">code</code> ومزيج English 123.</p>',
    ),
  );
  assert.ok(html.includes('<li class="list-item"><span class="list-item-text" dir="auto">عنصر</span></li>'));
  assert.ok(html.includes('<th scope="col" dir="auto">عمود</th>'));
  assert.ok(html.includes('<td class="align-right" dir="auto" data-align="right" style="text-align: right">5</td>'));
  assert.ok(html.includes('<p class="callout-title" dir="auto">ملاحظة</p>'));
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
  assert.ok(
    html.includes(
      '<pre class="raw-html" data-block="raw-html" data-renderer="escaped" dir="ltr" aria-label="Raw HTML source (not rendered)"><code>&lt;img src=x onerror=alert(1)&gt;</code></pre>',
    ),
  );
  assert.ok(html.includes('<hr data-block="thematic-break" />'));
  assert.ok(!html.includes('<img'));
  assert.equal(renderMarkdownSafe('a\n\n---\n\nb').includes('<hr data-block="thematic-break" />'), true);
});

test('is deterministic and matches the stable rich-document snapshot', () => {
  const markdown = '## Notes\n\n- **one**\n- two\n\n| A | B |\n| --- | ---: |\n| 1 | 2 |\n\n```js\nlet x = 1;\n```';
  const expected =
    '<h2 data-block="heading" dir="auto">Notes</h2>\n' +
    '<ul class="message-list list-unordered" data-block="list" dir="auto">\n' +
    '<li class="list-item"><span class="list-item-text" dir="auto"><strong>one</strong></span></li>\n' +
    '<li class="list-item"><span class="list-item-text" dir="auto">two</span></li>\n' +
    '</ul>\n' +
    '<div class="table-wrap" data-block="table" role="region" aria-label="Table" tabindex="0"><table class="message-table"><thead><tr><th scope="col" dir="auto">A</th><th class="align-right" scope="col" dir="auto" data-align="right" style="text-align: right">B</th></tr></thead><tbody>\n' +
    '<tr><td dir="auto">1</td><td class="align-right" dir="auto" data-align="right" style="text-align: right">2</td></tr>\n' +
    '</tbody></table></div>\n' +
    '<figure class="code-block" data-block="code" data-language="js"><figcaption class="code-header" dir="ltr"><span class="code-language">js</span></figcaption><pre dir="ltr"><code class="language-js">let x = 1;\n</code></pre></figure>';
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
  assert.ok(partialTable.includes('<td dir="auto">1</td><td dir="auto"></td>'));
  assert.ok(partialTable.endsWith('</div>'));

  // Until the delimiter row arrives the header is ordinary paragraph text.
  const headerOnly = renderMarkdownSafe('| A | B |\n| 1 | 2 |');
  assert.ok(headerOnly.startsWith('<p data-block="paragraph" dir="auto">'));
  assert.ok(!headerOnly.includes('<table'));
  assert.equal(headerOnly.includes('<td'), false);
});
