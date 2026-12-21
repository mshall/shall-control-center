// Parser contract tests: schema exports, block shapes, nesting, GFM subset
// and streaming/incomplete constructs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BLOCK_TYPES,
  CALLOUT_KINDS,
  MESSAGE_BLOCKS_VERSION,
  parseMarkdownDocument,
  parseMarkdownToBlocks,
  renderMarkdownSafe,
  validateBlocks,
} from '../src/index.js';

test('exports the versioned schema and every required block type', () => {
  assert.equal(MESSAGE_BLOCKS_VERSION, '1');
  for (const type of [
    'heading',
    'paragraph',
    'list',
    'table',
    'code',
    'blockquote',
    'callout',
    'math',
    'mermaid',
    'thematicBreak',
    'rawHtml',
  ]) {
    assert.ok(BLOCK_TYPES.includes(type), `missing block type ${type}`);
  }
  assert.deepEqual(CALLOUT_KINDS, ['note', 'info', 'warning', 'error', 'success']);
  const doc = parseMarkdownDocument('# Hi');
  assert.equal(doc.version, MESSAGE_BLOCKS_VERSION);
  assert.deepEqual(doc.blocks, [{ type: 'heading', level: 1, text: 'Hi' }]);
});

test('parses ATX headings 1-6, trims closing hashes and leaves #hashtags as paragraphs', () => {
  const blocks = parseMarkdownToBlocks(
    '# One\n## Two ##\n### Three ###   \n#### Four\n##### Five\n###### Six\n\n####### Seven\n\n#hashtag',
  );
  const headings = blocks.filter((block) => block.type === 'heading');
  assert.deepEqual(
    headings.map((block) => [block.level, block.text]),
    [
      [1, 'One'],
      [2, 'Two'],
      [3, 'Three'],
      [4, 'Four'],
      [5, 'Five'],
      [6, 'Six'],
    ],
  );
  assert.deepEqual(blocks.at(-2), { type: 'paragraph', text: '####### Seven' });
  assert.deepEqual(blocks.at(-1), { type: 'paragraph', text: '#hashtag' });
});

test('joins soft-wrapped paragraph lines and preserves inline markup verbatim', () => {
  const blocks = parseMarkdownToBlocks(
    'Hello **world**\nfrom *Shall*.\n\nSecond `code` [link](https://example.com).',
  );
  assert.deepEqual(blocks, [
    { type: 'paragraph', text: 'Hello **world**\nfrom *Shall*.' },
    { type: 'paragraph', text: 'Second `code` [link](https://example.com).' },
  ]);
});

test('parses fenced code with language, filename, diff flag and exact content', () => {
  const blocks = parseMarkdownToBlocks(
    '```js filename="src/app.js" diff\nconst a = 1;\n- old\n+ new\n```\n\n~~~python title="x.py"\nprint(1)\n~~~',
  );
  assert.deepEqual(blocks[0], {
    type: 'code',
    language: 'js',
    filename: 'src/app.js',
    code: 'const a = 1;\n- old\n+ new\n',
    diff: true,
    incomplete: false,
  });
  assert.equal(blocks[1].type, 'code');
  assert.equal(blocks[1].language, 'python');
  assert.equal(blocks[1].filename, 'x.py');
  assert.equal(blocks[1].diff, false);
  assert.equal(blocks[1].code, 'print(1)\n');
  assert.equal(blocks[1].incomplete, false);
});

test('marks an unclosed fence at EOF incomplete while keeping partial content', () => {
  const blocks = parseMarkdownToBlocks('before\n\n```js filename=stream.js\nconst x =');
  assert.deepEqual(blocks[0], { type: 'paragraph', text: 'before' });
  assert.deepEqual(blocks[1], {
    type: 'code',
    language: 'js',
    filename: 'stream.js',
    code: 'const x =\n',
    diff: false,
    incomplete: true,
  });
  // Closing fence length must be at least the opening length; shorter runs are content.
  const longer = parseMarkdownToBlocks('````js\n```\ninner\n````');
  assert.equal(longer[0].incomplete, false);
  assert.equal(longer[0].code, '```\ninner\n');
});

test('treats a backtick fence with backticks in its info string as inline text, not a fence', () => {
  const blocks = parseMarkdownToBlocks('```inline``` and more');
  assert.deepEqual(blocks, [{ type: 'paragraph', text: '```inline``` and more' }]);
});

test('parses mermaid fences as mermaid blocks (never code) and propagates incomplete', () => {
  const blocks = parseMarkdownToBlocks('```mermaid\ngraph TD; A-->B;\n```\n\n~~~mermaid\nflowchart LR');
  assert.deepEqual(blocks, [
    { type: 'mermaid', source: 'graph TD; A-->B;\n', incomplete: false },
    { type: 'mermaid', source: 'flowchart LR\n', incomplete: true },
  ]);
});

test('parses unordered/ordered lists with nesting, start numbers and type switches', () => {
  const blocks = parseMarkdownToBlocks(
    '- one\n  - nested a\n  - nested b\n- two\n\n3. three\n4. four\n\n- bullet after',
  );
  assert.equal(blocks.length, 3);
  const [unordered, ordered, trailing] = blocks;
  assert.equal(unordered.ordered, false);
  assert.deepEqual(
    unordered.items.map((item) => item.text),
    ['one', 'two'],
  );
  assert.equal(unordered.items[0].children.length, 1);
  assert.equal(unordered.items[0].children[0].type, 'list');
  assert.deepEqual(
    unordered.items[0].children[0].items.map((item) => item.text),
    ['nested a', 'nested b'],
  );
  assert.deepEqual(unordered.items[1].children, []);

  assert.equal(ordered.type, 'list');
  assert.equal(ordered.ordered, true);
  assert.equal(ordered.start, 3);
  assert.deepEqual(
    ordered.items.map((item) => item.text),
    ['three', 'four'],
  );
  assert.equal(trailing.ordered, false);
  assert.deepEqual(
    trailing.items.map((item) => item.text),
    ['bullet after'],
  );
});

test('parses task list items as checked true/false and plain items as checked null', () => {
  const blocks = parseMarkdownToBlocks(
    '- [ ] todo\n- [x] done\n- [X] DONE too\n- plain\n- [ ] parent\n  - [x] child',
  );
  const list = blocks[0];
  assert.deepEqual(
    list.items.map((item) => item.checked),
    [false, true, true, null, false],
  );
  assert.equal(list.items[0].text, 'todo');
  assert.equal(list.items[4].children[0].type, 'list');
  assert.equal(list.items[4].children[0].items[0].checked, true);
  assert.equal(list.items[4].children[0].items[0].text, 'child');
});

test('parses GFM tables with alignments, escaped pipes and padded short rows', () => {
  const blocks = parseMarkdownToBlocks(
    '| Name | Price | Note |\n| :--- | ---: | :---: |\n| Tea \\| coffee | 1,200.50 | **hot** |\n| only |\n',
  );
  assert.equal(blocks.length, 1);
  assert.deepEqual(blocks[0], {
    type: 'table',
    header: ['Name', 'Price', 'Note'],
    alignments: ['left', 'right', 'center'],
    rows: [
      ['Tea | coffee', '1,200.50', '**hot**'],
      ['only', '', ''],
    ],
    caption: null,
  });
  // Pipes inside inline code must be escaped at the table level (GFM rule).
  const codePipe = parseMarkdownToBlocks('| A |\n| --- |\n| `x\\|y` |');
  assert.equal(codePipe[0].rows[0][0], '`x|y`');
});

test('parses a Table: caption, pipe-less outer rows and rows that stop at blank lines', () => {
  const blocks = parseMarkdownToBlocks(
    'Table: Quarterly **sales**\nName | Total\n--- | ---:\nAlpha | 10\nBeta |\n\nAfter the table.',
  );
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].type, 'table');
  assert.equal(blocks[0].caption, 'Quarterly **sales**');
  assert.deepEqual(blocks[0].header, ['Name', 'Total']);
  assert.deepEqual(blocks[0].alignments, [null, 'right']);
  assert.deepEqual(blocks[0].rows, [
    ['Alpha', '10'],
    ['Beta', ''],
  ]);
  assert.deepEqual(blocks[1], { type: 'paragraph', text: 'After the table.' });
  // A delimiter-shaped line is not an alignment row unless cell counts match.
  const notTable = parseMarkdownToBlocks('| A | B |\n| --- |');
  assert.equal(notTable[0].type, 'paragraph');
});

test('parses blockquotes and callout kinds, titles, aliases and nested content', () => {
  const blocks = parseMarkdownToBlocks(
    '> Plain **quote**\n> continued\n\n' +
      '> [!NOTE]\n> Note body\n\n' +
      '> [!WARNING] Heads up\n> - one\n> - two\n\n' +
      '> [!TIP] alias\n> t\n\n' +
      '> [!CAUTION]\n> w\n\n' +
      '> [!BOGUS]\n> x\n',
  );
  assert.deepEqual(blocks[0], {
    type: 'blockquote',
    blocks: [{ type: 'paragraph', text: 'Plain **quote**\ncontinued' }],
  });
  assert.deepEqual(blocks[1], {
    type: 'callout',
    kind: 'note',
    title: null,
    blocks: [{ type: 'paragraph', text: 'Note body' }],
  });
  assert.equal(blocks[2].kind, 'warning');
  assert.equal(blocks[2].title, 'Heads up');
  assert.equal(blocks[2].blocks[0].type, 'list');
  assert.equal(blocks[2].blocks[0].items.length, 2);
  assert.equal(blocks[3].kind, 'info');
  assert.equal(blocks[3].title, 'alias');
  assert.equal(blocks[4].kind, 'warning');
  assert.equal(blocks[5].type, 'blockquote');
  assert.ok(blocks[5].blocks[0].text.includes('[!BOGUS]'));
});

test('parses display math (single and multi-line) and marks an unclosed block incomplete', () => {
  const blocks = parseMarkdownToBlocks(
    '$$E = mc^2$$\n\n$$\na + b\nc\n$$\n\n$$\nunclosed',
  );
  assert.deepEqual(blocks[0], {
    type: 'math',
    text: 'E = mc^2',
    display: true,
    incomplete: false,
  });
  assert.deepEqual(blocks[1], { type: 'math', text: 'a + b\nc', display: true, incomplete: false });
  assert.deepEqual(blocks[2], { type: 'math', text: 'unclosed', display: true, incomplete: true });

  // A dollar amount and a standalone $$ in prose stay paragraph text.
  const prose = parseMarkdownToBlocks('cost $5 and $10, not math');
  assert.deepEqual(prose, [{ type: 'paragraph', text: 'cost $5 and $10, not math' }]);
});

test('recognises thematic breaks and keeps raw HTML as literal paragraph text', () => {
  const blocks = parseMarkdownToBlocks(
    'before\n\n---\n\n* * *\n\n___\n\n<div onclick="x">raw</div>\n<script>alert(1)</script>',
  );
  assert.equal(blocks.filter((block) => block.type === 'thematicBreak').length, 3);
  const last = blocks.at(-1);
  assert.equal(last.type, 'paragraph');
  assert.ok(last.text.includes('<div onclick="x">raw</div>'));
  assert.ok(last.text.includes('<script>alert(1)</script>'));
  assert.ok(!blocks.some((block) => block.type === 'rawHtml'));
});

test('normalizes BOM/CRLF, keeps tabs as list nesting and is deterministic', () => {
  const markdown = '\uFEFF# Title\r\n\r\nText\r\n\r\n- a\r\n\t- b';
  const first = parseMarkdownToBlocks(markdown);
  const second = parseMarkdownToBlocks(markdown);
  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(first[0].text, 'Title');
  assert.equal(first[1].text, 'Text');
  assert.equal(first[2].items[0].children[0].items[0].text, 'b');
});

test('caps pathological nesting without throwing and produces valid, renderable blocks', () => {
  const deepQuote = '> '.repeat(300) + 'deep text';
  const quoteBlocks = parseMarkdownToBlocks(deepQuote);
  assert.equal(validateBlocks(quoteBlocks), true);
  assert.ok(renderMarkdownSafe(deepQuote).includes('deep text'));

  const deepList = Array.from({ length: 80 }, (_, i) => `${'  '.repeat(i)}- item ${i}`).join('\n');
  assert.doesNotThrow(() => parseMarkdownToBlocks(deepList));
  assert.equal(validateBlocks(parseMarkdownToBlocks(deepList)), true);
  assert.ok(renderMarkdownSafe(deepList).includes('<ul'));
});
