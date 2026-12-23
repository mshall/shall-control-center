// Typed, versioned message-block schema (schema version 1).
//
// A message document is `{ version: MESSAGE_BLOCKS_VERSION, blocks: Block[] }`.
// `parseMarkdownToBlocks` returns the blocks array; `parseMarkdownDocument`
// wraps it with the schema version. The renderer accepts all three forms:
// Markdown text, a blocks array, or a versioned document.

export const MESSAGE_BLOCKS_VERSION = '1';
export const MAX_NESTING_DEPTH = 24;

export const BLOCK_TYPES = Object.freeze([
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
  'details',
  'citations',
]);

export const CALLOUT_KINDS = Object.freeze(['note', 'info', 'warning', 'error', 'success']);
export const TABLE_ALIGNMENTS = Object.freeze(['left', 'center', 'right']);

/** Error thrown for an invalid or unsupported message-block value. */
export class MessageBlockError extends Error {
  constructor(message, { code = 'invalid_block', path = '$' } = {}) {
    super(`${message} (at ${path})`);
    this.name = 'MessageBlockError';
    this.code = code;
    this.path = path;
  }
}

function fail(code, path, message) {
  throw new MessageBlockError(message, { code, path });
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function expectString(value, path, what = 'value') {
  if (typeof value !== 'string') fail('invalid_block', path, `${what} must be a string`);
}

function expectOptionalString(value, path, what = 'value') {
  if (value !== undefined && value !== null && typeof value !== 'string') {
    fail('invalid_block', path, `${what} must be a string or null`);
  }
}

function expectOptionalBoolean(value, path, what = 'value') {
  if (value !== undefined && typeof value !== 'boolean') {
    fail('invalid_block', path, `${what} must be a boolean`);
  }
}

function validateBlock(block, path, depth, maxDepth) {
  if (!isObject(block)) fail('invalid_block', path, 'block must be an object');
  if (depth > maxDepth) fail('nesting_too_deep', path, `block nesting exceeds ${maxDepth} levels`);

  const type = block.type;
  if (typeof type !== 'string' || !BLOCK_TYPES.includes(type)) {
    fail('unknown_block_type', `${path}.type`, `unknown block type ${JSON.stringify(type)}`);
  }

  switch (type) {
    case 'heading': {
      if (!Number.isInteger(block.level) || block.level < 1 || block.level > 6) {
        fail('invalid_heading_level', `${path}.level`, 'heading level must be an integer from 1 to 6');
      }
      expectString(block.text, `${path}.text`, 'heading text');
      return;
    }
    case 'paragraph': {
      expectString(block.text, `${path}.text`, 'paragraph text');
      return;
    }
    case 'list': {
      if (typeof block.ordered !== 'boolean') {
        fail('invalid_list', `${path}.ordered`, 'list.ordered must be a boolean');
      }
      if (block.ordered && block.start !== undefined) {
        if (!Number.isInteger(block.start) || block.start < 0) {
          fail('invalid_list_start', `${path}.start`, 'ordered list start must be a non-negative integer');
        }
      }
      if (!Array.isArray(block.items)) fail('invalid_list', `${path}.items`, 'list.items must be an array');
      for (let i = 0; i < block.items.length; i += 1) {
        const item = block.items[i];
        const itemPath = `${path}.items[${i}]`;
        if (!isObject(item)) fail('invalid_list_item', itemPath, 'list item must be an object');
        expectString(item.text, `${itemPath}.text`, 'list item text');
        if (item.checked !== undefined && item.checked !== null && typeof item.checked !== 'boolean') {
          fail('invalid_list_item', `${itemPath}.checked`, 'list item checked must be a boolean or null');
        }
        if (item.children !== undefined) {
          if (!Array.isArray(item.children)) {
            fail('invalid_list_item', `${itemPath}.children`, 'list item children must be an array');
          }
          for (let j = 0; j < item.children.length; j += 1) {
            validateBlock(item.children[j], `${itemPath}.children[${j}]`, depth + 1, maxDepth);
          }
        }
      }
      return;
    }
    case 'table': {
      if (!Array.isArray(block.header) || block.header.length === 0) {
        fail('invalid_table', `${path}.header`, 'table.header must be a non-empty row or array of rows');
      }
      const cellRow = block.header.every((cell) => typeof cell === 'string');
      const headerRows = block.header.every(
        (row) => Array.isArray(row) && row.every((cell) => typeof cell === 'string'),
      );
      if (!cellRow && !headerRows) {
        fail('invalid_table', `${path}.header`, 'table.header must be a row of strings or rows of strings');
      }
      if (block.alignments !== undefined) {
        if (!Array.isArray(block.alignments)) {
          fail('invalid_table', `${path}.alignments`, 'table.alignments must be an array');
        }
        for (let c = 0; c < block.alignments.length; c += 1) {
          const alignment = block.alignments[c];
          if (alignment !== null && alignment !== undefined && !TABLE_ALIGNMENTS.includes(alignment)) {
            fail(
              'invalid_table_alignment',
              `${path}.alignments[${c}]`,
              'table alignment must be left, center, right or null',
            );
          }
        }
      }
      if (block.rows !== undefined) {
        if (!Array.isArray(block.rows)) fail('invalid_table', `${path}.rows`, 'table.rows must be an array');
        for (let r = 0; r < block.rows.length; r += 1) {
          const row = block.rows[r];
          if (!Array.isArray(row)) fail('invalid_table', `${path}.rows[${r}]`, 'table row must be an array');
          for (let c = 0; c < row.length; c += 1) {
            expectString(row[c], `${path}.rows[${r}][${c}]`, 'table cell');
          }
        }
      }
      expectOptionalString(block.caption, `${path}.caption`, 'table caption');
      return;
    }
    case 'code': {
      expectString(block.code, `${path}.code`, 'code');
      expectOptionalString(block.language, `${path}.language`, 'code language');
      expectOptionalString(block.filename, `${path}.filename`, 'code filename');
      expectOptionalBoolean(block.diff, `${path}.diff`, 'code diff flag');
      expectOptionalBoolean(block.incomplete, `${path}.incomplete`, 'code incomplete flag');
      return;
    }
    case 'blockquote': {
      if (block.blocks !== undefined) {
        if (!Array.isArray(block.blocks)) {
          fail('invalid_blockquote', `${path}.blocks`, 'blockquote.blocks must be an array');
        }
        for (let i = 0; i < block.blocks.length; i += 1) {
          validateBlock(block.blocks[i], `${path}.blocks[${i}]`, depth + 1, maxDepth);
        }
      } else if (typeof block.text !== 'string') {
        fail('invalid_blockquote', path, 'blockquote requires blocks or text');
      }
      return;
    }
    case 'callout': {
      if (!CALLOUT_KINDS.includes(block.kind)) {
        fail(
          'invalid_callout_kind',
          `${path}.kind`,
          `callout kind must be one of ${CALLOUT_KINDS.join(', ')}`,
        );
      }
      expectOptionalString(block.title, `${path}.title`, 'callout title');
      if (block.blocks !== undefined) {
        if (!Array.isArray(block.blocks)) {
          fail('invalid_callout', `${path}.blocks`, 'callout.blocks must be an array');
        }
        for (let i = 0; i < block.blocks.length; i += 1) {
          validateBlock(block.blocks[i], `${path}.blocks[${i}]`, depth + 1, maxDepth);
        }
      }
      if (block.text !== undefined) expectString(block.text, `${path}.text`, 'callout text');
      if (block.blocks === undefined && block.text === undefined) {
        fail('invalid_callout', path, 'callout requires blocks or text');
      }
      return;
    }
    case 'math': {
      expectString(block.text, `${path}.text`, 'math text');
      expectOptionalBoolean(block.display, `${path}.display`, 'math display flag');
      expectOptionalBoolean(block.incomplete, `${path}.incomplete`, 'math incomplete flag');
      return;
    }
    case 'mermaid': {
      expectString(block.source, `${path}.source`, 'mermaid source');
      expectOptionalBoolean(block.incomplete, `${path}.incomplete`, 'mermaid incomplete flag');
      return;
    }
    case 'thematicBreak':
      return;
    case 'rawHtml': {
      expectString(block.html, `${path}.html`, 'rawHtml html');
      return;
    }
    case 'details': {
      expectString(block.summary, `${path}.summary`, 'details summary');
      if (!Array.isArray(block.blocks)) {
        fail('invalid_details', `${path}.blocks`, 'details.blocks must be an array');
      }
      for (let i = 0; i < block.blocks.length; i += 1) {
        validateBlock(block.blocks[i], `${path}.blocks[${i}]`, depth + 1, maxDepth);
      }
      expectOptionalBoolean(block.open, `${path}.open`, 'details open flag');
      expectOptionalBoolean(block.incomplete, `${path}.incomplete`, 'details incomplete flag');
      return;
    }
    case 'citations': {
      if (!Array.isArray(block.items)) {
        fail('invalid_citations', `${path}.items`, 'citations.items must be an array');
      }
      for (let i = 0; i < block.items.length; i += 1) {
        const item = block.items[i];
        if (!isObject(item)) fail('invalid_citations', `${path}.items[${i}]`, 'citation item must be an object');
        expectString(item.id, `${path}.items[${i}].id`, 'citation id');
        if (item.id.length === 0 || /\s/.test(item.id)) {
          fail('invalid_citations', `${path}.items[${i}].id`, 'citation id must be non-empty and contain no whitespace');
        }
        expectString(item.text, `${path}.items[${i}].text`, 'citation text');
      }
      expectOptionalString(block.title, `${path}.title`, 'citations title');
      return;
    }
    default:
      // BLOCK_TYPES and this switch are kept in sync by tests.
      fail('unknown_block_type', `${path}.type`, `unknown block type ${JSON.stringify(type)}`);
  }
}

/**
 * Validate a blocks array. Returns true or throws MessageBlockError with a
 * `code` and a JSON-path-style `path` locating the first problem.
 */
export function validateBlocks(blocks, options = {}) {
  const maxDepth =
    Number.isInteger(options.maxDepth) && options.maxDepth >= 0 ? options.maxDepth : MAX_NESTING_DEPTH;
  if (!Array.isArray(blocks)) {
    fail('invalid_blocks', 'blocks', 'blocks must be an array');
  }
  for (let i = 0; i < blocks.length; i += 1) {
    validateBlock(blocks[i], `blocks[${i}]`, 0, maxDepth);
  }
  return true;
}

/**
 * Validate `{ version, blocks }` against the current schema version. Throws
 * MessageBlockError (code `unsupported_schema_version`) on a version mismatch.
 */
export function validateMessageDocument(document, options = {}) {
  if (!isObject(document)) {
    fail('invalid_document', 'document', 'message document must be an object');
  }
  if (document.version !== MESSAGE_BLOCKS_VERSION) {
    fail(
      'unsupported_schema_version',
      'document.version',
      `unsupported message-block schema version ${JSON.stringify(document.version)}; expected ${JSON.stringify(MESSAGE_BLOCKS_VERSION)}`,
    );
  }
  validateBlocks(document.blocks, options);
  return true;
}
