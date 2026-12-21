// Schema validation tests: accepted shapes, exact error codes/paths, version
// enforcement, depth limits and invalid input types.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MESSAGE_BLOCKS_VERSION,
  MAX_NESTING_DEPTH,
  MessageBlockError,
  parseMarkdownToBlocks,
  renderBlocksToHtml,
  renderInlineMarkdown,
  renderMarkdownSafe,
  validateBlocks,
  validateMessageDocument,
} from '../src/index.js';

test('validateBlocks and validateMessageDocument accept every well-formed block type', () => {
  const valid = [
    { type: 'heading', level: 2, text: 'H' },
    { type: 'paragraph', text: 'P' },
    {
      type: 'list',
      ordered: true,
      start: 2,
      items: [{ text: 'a', checked: false, children: [{ type: 'paragraph', text: 'child' }] }],
    },
    { type: 'table', header: ['A', 'B'], alignments: ['left', null], rows: [['1', '2']], caption: 'Cap' },
    { type: 'code', language: 'js', filename: 'a.js', code: 'x\n', diff: false, incomplete: false },
    { type: 'blockquote', blocks: [{ type: 'paragraph', text: 'q' }] },
    { type: 'blockquote', text: 'legacy text form' },
    { type: 'callout', kind: 'info', title: null, blocks: [] },
    { type: 'callout', kind: 'note', text: 'text form' },
    { type: 'math', text: 'x', display: true },
    { type: 'mermaid', source: 'graph TD;\nA-->B;\n' },
    { type: 'thematicBreak' },
    { type: 'rawHtml', html: '<div>x</div>' },
  ];
  assert.equal(validateBlocks(valid), true);
  assert.equal(validateMessageDocument({ version: MESSAGE_BLOCKS_VERSION, blocks: valid }), true);
  assert.doesNotThrow(() => renderBlocksToHtml(valid));
  assert.equal(MAX_NESTING_DEPTH, 24);
});

test('rejects unknown block types and malformed fields with stable code and path', () => {
  assert.throws(
    () => validateBlocks([{ type: 'video' }]),
    (error) =>
      error instanceof MessageBlockError &&
      error.name === 'MessageBlockError' &&
      error.code === 'unknown_block_type' &&
      error.path === 'blocks[0].type',
  );
  assert.throws(
    () => validateBlocks([{ type: 'heading', level: 7, text: 'x' }]),
    (error) => error.code === 'invalid_heading_level' && error.path === 'blocks[0].level',
  );
  assert.throws(
    () => validateBlocks([{ type: 'paragraph', text: 42 }]),
    (error) => error.code === 'invalid_block' && error.path === 'blocks[0].text',
  );
  assert.throws(
    () => validateBlocks([{ type: 'list', ordered: false, items: [{ text: 1 }] }]),
    (error) => error.code === 'invalid_block' && error.path === 'blocks[0].items[0].text',
  );
  assert.throws(
    () => validateBlocks([{ type: 'callout', kind: 'note', blocks: [{ type: 'paragraph', text: 5 }] }]),
    (error) => error.code === 'invalid_block' && error.path === 'blocks[0].blocks[0].text',
  );
  assert.throws(
    () => validateBlocks('nope'),
    (error) => error.code === 'invalid_blocks',
  );
  assert.throws(
    () => validateBlocks([null]),
    (error) => error.code === 'invalid_block',
  );
});

test('rejects invalid list starts, table shapes, callout kinds/content and wrong-typed flags', () => {
  assert.throws(
    () => validateBlocks([{ type: 'list', ordered: true, start: -1, items: [] }]),
    (error) => error.code === 'invalid_list_start',
  );
  assert.throws(
    () => validateBlocks([{ type: 'list', ordered: false, items: [{ text: 'a', checked: 'yes' }] }]),
    (error) => error.code === 'invalid_list_item' && error.path === 'blocks[0].items[0].checked',
  );
  assert.throws(
    () => validateBlocks([{ type: 'table', header: ['A'], alignments: ['justify'] }]),
    (error) => error.code === 'invalid_table_alignment',
  );
  assert.throws(
    () => validateBlocks([{ type: 'table', header: [] }]),
    (error) => error.code === 'invalid_table',
  );
  assert.throws(
    () => validateBlocks([{ type: 'table', header: ['A'], rows: ['not-a-row'] }]),
    (error) => error.code === 'invalid_table' && error.path === 'blocks[0].rows[0]',
  );
  assert.throws(
    () => validateBlocks([{ type: 'callout', kind: 'danger', text: 'x' }]),
    (error) => error.code === 'invalid_callout_kind',
  );
  assert.throws(
    () => validateBlocks([{ type: 'callout', kind: 'note' }]),
    (error) => error.code === 'invalid_callout',
  );
  assert.throws(
    () => validateBlocks([{ type: 'code', language: 5, code: 'x' }]),
    (error) => error.code === 'invalid_block',
  );
  assert.throws(
    () => validateBlocks([{ type: 'math', text: 'x', display: 'yes' }]),
    (error) => error.code === 'invalid_block' && error.path === 'blocks[0].display',
  );
  assert.throws(
    () => validateBlocks([{ type: 'mermaid', source: 7 }]),
    (error) => error.code === 'invalid_block' && error.path === 'blocks[0].source',
  );
});

test('rejects unsupported schema versions and wrong helper input types', () => {
  assert.throws(
    () => validateMessageDocument({ version: '2', blocks: [] }),
    (error) => error.code === 'unsupported_schema_version' && error.path === 'document.version',
  );
  assert.throws(
    () => renderBlocksToHtml({ version: '2', blocks: [] }),
    (error) => error.code === 'unsupported_schema_version',
  );
  assert.throws(
    () => renderBlocksToHtml({ blocks: [] }),
    (error) => error.code === 'unsupported_schema_version',
  );
  assert.throws(() => parseMarkdownToBlocks(null), TypeError);
  assert.throws(() => renderMarkdownSafe(42), TypeError);
  assert.throws(() => renderInlineMarkdown(5), TypeError);
  assert.throws(
    () => renderBlocksToHtml(42),
    (error) => error.code === 'invalid_input',
  );
});

test('enforces a nesting-depth limit in validation and accepts parser output at the limit', () => {
  function nestedCallouts(levels) {
    let block = { type: 'paragraph', text: 'x' };
    for (let i = 0; i < levels; i += 1) {
      block = { type: 'callout', kind: 'note', blocks: [block] };
    }
    return [block];
  }
  assert.equal(validateBlocks(nestedCallouts(24)), true);
  assert.throws(
    () => validateBlocks(nestedCallouts(25)),
    (error) => error.code === 'nesting_too_deep',
  );

  // The parser itself caps deep input and still emits blocks that validate.
  const parsed = parseMarkdownToBlocks(`${'> '.repeat(300)}deep`);
  assert.equal(validateBlocks(parsed), true);
  assert.doesNotThrow(() => renderBlocksToHtml(parsed));
  assert.ok(renderMarkdownSafe(`${'> '.repeat(300)}deep`).includes('deep'));
});
