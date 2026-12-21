// @shall/shall-render — safe, typed, versioned rich-message core.
//
// Public API:
//   constants  MESSAGE_BLOCKS_VERSION, BLOCK_TYPES, CALLOUT_KINDS,
//              TABLE_ALIGNMENTS, MAX_NESTING_DEPTH
//   schema     validateBlocks, validateMessageDocument, MessageBlockError
//   parse      parseMarkdownToBlocks, parseMarkdownDocument
//   render     renderBlocksToHtml, renderMarkdownSafe, renderInlineMarkdown
//   escaping   escapeHtml, sanitizeLinkUrl, isSafeLinkUrl, normalizeLanguage

export {
  MESSAGE_BLOCKS_VERSION,
  MAX_NESTING_DEPTH,
  BLOCK_TYPES,
  CALLOUT_KINDS,
  TABLE_ALIGNMENTS,
  MessageBlockError,
  validateBlocks,
  validateMessageDocument,
} from './schema.js';

export { parseMarkdownToBlocks, parseMarkdownDocument } from './parse.js';

export { renderBlocksToHtml, renderMarkdownSafe } from './render.js';

export { renderInlineMarkdown } from './inline.js';

export { escapeHtml, sanitizeLinkUrl, isSafeLinkUrl, normalizeLanguage } from './escape.js';
