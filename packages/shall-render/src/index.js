// @shall/shall-render — safe, typed, versioned rich-message core.
//
// Public API:
//   constants  MESSAGE_BLOCKS_VERSION, BLOCK_TYPES, CALLOUT_KINDS,
//              TABLE_ALIGNMENTS, MAX_NESTING_DEPTH, RICH_VIEWS, ...
//   schema     validateBlocks, validateMessageDocument, MessageBlockError
//   parse      parseMarkdownToBlocks, parseMarkdownDocument
//   render     renderBlocksToHtml, renderMarkdownSafe, renderRichResponse,
//              renderInlineMarkdown
//   rich UI    computeBlockIds, deriveListTable, detectDirection,
//              detectLanguage, createViewPreferences, createRichController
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

export {
  renderBlocksToHtml,
  renderMarkdownSafe,
  renderRichResponse,
  RICH_TABLE_EXPAND_THRESHOLD,
} from './render.js';

export { renderInlineMarkdown } from './inline.js';

export { escapeHtml, sanitizeLinkUrl, isSafeLinkUrl, normalizeLanguage } from './escape.js';

export {
  detectDirection,
  detectLanguage,
  directionAttributes,
  escapeWithBidiIsolation,
  inlinePlainText,
  stripMarkdownForDirection,
} from './text.js';

export {
  computeBlockIds,
  assignBlockIds,
  blockContentHash,
  normalizeBlockIdPrefix,
} from './ids.js';

export { deriveListTable, deriveColumnWidths, isNumericCellText } from './list-table.js';

export {
  RICH_VIEWS,
  RICH_VIEW_STORAGE_KEY,
  DEFAULT_RICH_VIEW,
  normalizeRichView,
  createViewPreferences,
  createRichController,
  richCellText,
  richTableToTsv,
} from './preferences.js';
