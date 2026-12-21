// Type declarations for @shall/shall-render (schema version 1).
// Runtime validation is authoritative: see validateBlocks / MessageBlockError.

export const MESSAGE_BLOCKS_VERSION: '1';
export const MAX_NESTING_DEPTH: number;
export const BLOCK_TYPES: readonly [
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
];
export const CALLOUT_KINDS: readonly ['note', 'info', 'warning', 'error', 'success'];
export const TABLE_ALIGNMENTS: readonly ['left', 'center', 'right'];

export type BlockType = (typeof BLOCK_TYPES)[number];
export type CalloutKind = (typeof CALLOUT_KINDS)[number];
export type TableAlignment = (typeof TABLE_ALIGNMENTS)[number];

export interface HeadingBlock {
  type: 'heading';
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
}

export interface ParagraphBlock {
  type: 'paragraph';
  text: string;
}

export interface ListItem {
  text: string;
  /** true/false for task items, null (or omitted) for plain items. */
  checked?: boolean | null;
  /** Nested blocks, normally a nested list. */
  children?: Block[];
}

export interface ListBlock {
  type: 'list';
  ordered: boolean;
  /** Ordered lists only; HTML start attribute (default 1). */
  start?: number;
  items: ListItem[];
}

export interface TableBlock {
  type: 'table';
  /** One header row (parser output) or multiple header rows (hand-built blocks). */
  header: string[] | string[][];
  alignments?: Array<TableAlignment | null>;
  rows?: string[][];
  caption?: string | null;
}

export interface CodeBlock {
  type: 'code';
  language?: string;
  filename?: string | null;
  code: string;
  diff?: boolean;
  incomplete?: boolean;
}

export interface BlockquoteBlock {
  type: 'blockquote';
  blocks?: Block[];
  /** Text form accepted for hand-built/provider blocks; `blocks` wins. */
  text?: string;
}

export interface CalloutBlock {
  type: 'callout';
  kind: CalloutKind;
  title?: string | null;
  blocks?: Block[];
  /** Text form accepted for hand-built/provider blocks; `blocks` wins. */
  text?: string;
}

export interface MathBlock {
  type: 'math';
  text: string;
  /** true (default) = block placeholder, false = inline placeholder. */
  display?: boolean;
  incomplete?: boolean;
}

export interface MermaidBlock {
  type: 'mermaid';
  source: string;
  incomplete?: boolean;
}

export interface ThematicBreakBlock {
  type: 'thematicBreak';
}

export interface RawHtmlBlock {
  type: 'rawHtml';
  /** Always rendered as escaped source, never interpreted. */
  html: string;
}

export type Block =
  | HeadingBlock
  | ParagraphBlock
  | ListBlock
  | TableBlock
  | CodeBlock
  | BlockquoteBlock
  | CalloutBlock
  | MathBlock
  | MermaidBlock
  | ThematicBreakBlock
  | RawHtmlBlock;

export interface MessageDocument {
  version: typeof MESSAGE_BLOCKS_VERSION;
  blocks: Block[];
}

export interface RenderOptions {
  /** Wrap output in `<div class="message-blocks" data-schema-version="1" dir="auto">`. */
  wrap?: boolean;
  /** Classify numeric table cells and right-align unaligned numeric columns. */
  numericAlignment?: boolean;
}

export interface ValidateOptions {
  maxDepth?: number;
}

export class MessageBlockError extends Error {
  readonly name: 'MessageBlockError';
  readonly code: string;
  readonly path: string;
  constructor(message: string, options?: { code?: string; path?: string });
}

export function validateBlocks(blocks: unknown, options?: ValidateOptions): true;
export function validateMessageDocument(document: unknown, options?: ValidateOptions): true;

/** Parse Markdown into schema-v1 blocks (never throws on malformed Markdown). */
export function parseMarkdownToBlocks(markdown: string): Block[];
/** Parse Markdown into `{ version: '1', blocks }`. */
export function parseMarkdownDocument(markdown: string): MessageDocument;

export function renderBlocksToHtml(
  input: string | readonly Block[] | MessageDocument,
  options?: RenderOptions,
): string;
export function renderMarkdownSafe(markdown: string, options?: RenderOptions): string;
export function renderInlineMarkdown(text: string): string;

export function escapeHtml(value: unknown): string;
export function sanitizeLinkUrl(value: unknown): string | null;
export function isSafeLinkUrl(value: unknown): boolean;
export function normalizeLanguage(value: unknown): string;
