// Parser + validation contract for the additive semantic blocks (details,
// citations / source links) used by the rich-response first slice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BLOCK_TYPES,
  MessageBlockError,
  parseMarkdownToBlocks,
  renderBlocksToHtml,
  renderMarkdownSafe,
  validateBlocks,
} from '../src/index.js';

test('parses :::details into a native details block with recursive content', () => {
  const blocks = parseMarkdownToBlocks(':::details[More info]\n## Inside\n\n- one\n- two\n:::\n\nAfter');
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].type, 'details');
  assert.equal(blocks[0].summary, 'More info');
  assert.equal(blocks[0].incomplete, false);
  assert.deepEqual(blocks[0].blocks.map((block) => block.type), ['heading', 'list']);
  assert.deepEqual(blocks[1], { type: 'paragraph', text: 'After' });

  // Summary by trailing text and default summary; closing fence length.
  assert.equal(parseMarkdownToBlocks(':::details Summary text\nx\n:::')[0].summary, 'Summary text');
  assert.equal(parseMarkdownToBlocks(':::details\nx\n:::')[0].summary, 'Details');
  assert.equal(parseMarkdownToBlocks('::::details Outer\nx\n::::')[0].incomplete, false);
});

test('details support nesting and code fences without mistaking ::: inside code for a close', () => {
  const nested = parseMarkdownToBlocks(':::details Outer\n:::details Inner\ny\n:::\nz\n:::');
  assert.equal(nested.length, 1);
  assert.equal(nested[0].summary, 'Outer');
  assert.equal(nested[0].incomplete, false);
  assert.deepEqual(nested[0].blocks.map((block) => block.type), ['details', 'paragraph']);
  assert.equal(nested[0].blocks[0].summary, 'Inner');
  assert.equal(nested[0].blocks[0].incomplete, false);

  const fenced = parseMarkdownToBlocks(':::details Code\n```\n:::\n```\nstill inside\n:::');
  assert.equal(fenced[0].type, 'details');
  assert.equal(fenced[0].incomplete, false);
  assert.equal(fenced[0].blocks[0].type, 'code');
  assert.ok(fenced[0].blocks[0].code.includes(':::'));
  assert.equal(fenced[0].blocks[1].text, 'still inside');
});

test('an unclosed details directive degrades to a complete block flagged incomplete', () => {
  const blocks = parseMarkdownToBlocks(':::details Open at EOF\n- a');
  assert.equal(blocks[0].type, 'details');
  assert.equal(blocks[0].incomplete, true);
  assert.equal(blocks[0].blocks[0].type, 'list');
  // ::: is not a fence: inside a fenced code block it stays code, and a bare
  // ::: paragraph (no details opener) stays literal paragraph text.
  assert.equal(parseMarkdownToBlocks('```\n:::details nope\n```')[0].type, 'code');
  assert.equal(parseMarkdownToBlocks('::: not a directive')[0].type, 'paragraph');
});

test('extracts top-level [^id] definitions into a citations block appended after content', () => {
  const blocks = parseMarkdownToBlocks(
    'See [^b] then [^a] and again [^b].\n\n[^a]: [Source A](https://example.com/a)\n[^b]: Source **B** <x>\n\nAfter.',
  );
  assert.deepEqual(blocks.map((block) => block.type), ['paragraph', 'paragraph', 'citations']);
  const citations = blocks[2];
  assert.deepEqual(citations.items, [
    { id: 'a', text: '[Source A](https://example.com/a)' },
    { id: 'b', text: 'Source **B** <x>' },
  ]);
  // Definition lines are removed from prose; unrelated paragraphs survive.
  assert.equal(blocks[1].text, 'After.');
});

test('footnote definitions inside fences/quotes are literal; duplicate definitions keep the first', () => {
  const fenced = parseMarkdownToBlocks('```\n[^a]: not a definition\n```\n\n[^a]: real');
  assert.equal(fenced[0].type, 'code');
  assert.equal(fenced[1].type, 'citations');
  assert.equal(fenced[1].items.length, 1);
  assert.equal(fenced[1].items[0].text, 'real');

  const quoted = parseMarkdownToBlocks('> [^q]: quoted text');
  assert.equal(quoted[0].type, 'blockquote');
  assert.ok(!quoted.some((block) => block.type === 'citations'));

  const duplicate = parseMarkdownToBlocks('[^a]: first\n[^a]: second\n\nBody');
  assert.deepEqual(duplicate.at(-1).items, [{ id: 'a', text: 'first' }]);
  assert.equal(duplicate[0].text, 'Body');
});

test('citations render in definition order and references resolve only for defined ids', () => {
  const html = renderMarkdownSafe(
    'Body [^b] and [^a] and [^missing].\n\n[^a]: First source\n[^b]: [Second](https://example.com/b)',
  );
  assert.ok(html.includes('href="#cite-1" role="doc-noteref" aria-label="Citation 1">[1]</a>'));
  assert.ok(html.includes('href="#cite-2" role="doc-noteref" aria-label="Citation 2">[2]</a>'));
  // The undefined ref stays literal text.
  assert.ok(html.includes('[^missing]'));
  assert.ok(html.includes('<li id="cite-1" class="rich-citation" dir="ltr" lang="en">First source</li>'));
  assert.ok(html.includes('<li id="cite-2" class="rich-citation" dir="ltr" lang="en"><a href="https://example.com/b"'));
  // A title and multiple citations blocks get globally unique ordinals.
  const custom = renderMarkdownSafe('A [^x]\n\n[^x]: X', {});
  assert.ok(custom.includes('aria-label="Sources"'));
  const titled = renderBlocksToHtml([
    { type: 'citations', title: 'References', items: [{ id: 'z', text: 'Zed' }] },
  ]);
  assert.ok(titled.includes('<h2 class="rich-citations-title" dir="ltr" lang="en">References</h2>'));
  assert.ok(titled.includes('<li id="cite-1" class="rich-citation" dir="ltr" lang="en">Zed</li>'));
});

test('validates details/citations shapes with stable error codes and paths', () => {
  assert.ok(BLOCK_TYPES.includes('details'));
  assert.ok(BLOCK_TYPES.includes('citations'));
  assert.equal(validateBlocks([{ type: 'details', summary: 'S', blocks: [] }]), true);
  assert.equal(validateBlocks([{ type: 'details', summary: 'S', blocks: [], open: true, incomplete: false }]), true);
  assert.equal(validateBlocks([{ type: 'citations', items: [{ id: 'a', text: 'A' }] }]), true);
  assert.equal(validateBlocks([{ type: 'citations', title: 'Sources', items: [] }]), true);

  assert.throws(
    () => validateBlocks([{ type: 'details', summary: 'S', blocks: 'nope' }]),
    (error) => error instanceof MessageBlockError && error.code === 'invalid_details' && error.path === 'blocks[0].blocks',
  );
  assert.throws(
    () => validateBlocks([{ type: 'details', summary: 5, blocks: [] }]),
    (error) => error.code === 'invalid_block' && error.path === 'blocks[0].summary',
  );
  assert.throws(
    () => validateBlocks([{ type: 'details', summary: 'S', blocks: [], open: 'yes' }]),
    (error) => error.code === 'invalid_block' && error.path === 'blocks[0].open',
  );
  assert.throws(
    () => validateBlocks([{ type: 'citations', items: 'nope' }]),
    (error) => error.code === 'invalid_citations' && error.path === 'blocks[0].items',
  );
  assert.throws(
    () => validateBlocks([{ type: 'citations', items: [{ id: 'has space', text: 'A' }] }]),
    (error) => error.code === 'invalid_citations' && error.path === 'blocks[0].items[0].id',
  );
  assert.throws(
    () => validateBlocks([{ type: 'citations', items: [{ id: 'a', text: 1 }] }]),
    (error) => error.code === 'invalid_block' && error.path === 'blocks[0].items[0].text',
  );
  // Details content participates in the recursion depth limit.
  let deep = { type: 'paragraph', text: 'x' };
  for (let i = 0; i < 26; i += 1) deep = { type: 'details', summary: 'S', blocks: [deep] };
  assert.throws(
    () => validateBlocks([deep]),
    (error) => error.code === 'nesting_too_deep',
  );
});

test('parsing stays deterministic and safe: directive text is never HTML', () => {
  const markdown = ':::details[<script>alert(1)</script>]\n**body**\n:::';
  const first = parseMarkdownToBlocks(markdown);
  const second = parseMarkdownToBlocks(markdown);
  assert.deepEqual(first, second);
  const html = renderMarkdownSafe(markdown);
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('<strong>body</strong>'));
});
