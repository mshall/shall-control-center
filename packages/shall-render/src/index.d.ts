// Type declarations for @shall/shall-render (schema version 1).
// Runtime validation is authoritative: see validateBlocks / MessageBlockError.

export const MESSAGE_BLOCKS_VERSION: '1';
export const MAX_NESTING_DEPTH: number;
export const RICH_TABLE_EXPAND_THRESHOLD: number;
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
  'details',
  'citations',
];
export const CALLOUT_KINDS: readonly ['note', 'info', 'warning', 'error', 'success'];
export const TABLE_ALIGNMENTS: readonly ['left', 'center', 'right'];
export const RICH_VIEWS: readonly ['table', 'original'];
export const RICH_VIEW_STORAGE_KEY: string;
export const DEFAULT_RICH_VIEW: 'table';

export type BlockType = (typeof BLOCK_TYPES)[number];
export type CalloutKind = (typeof CALLOUT_KINDS)[number];
export type TableAlignment = (typeof TABLE_ALIGNMENTS)[number];
export type RichView = 'table' | 'original';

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

export interface DetailsBlock {
  type: 'details';
  /** Inline Markdown summary shown in the native <summary>. */
  summary: string;
  blocks: Block[];
  /** True opens the disclosure (default closed). */
  open?: boolean;
  incomplete?: boolean;
}

export interface CitationItem {
  id: string;
  /** Inline Markdown; links use the same safe allow-list as all other links. */
  text: string;
}

export interface CitationsBlock {
  type: 'citations';
  title?: string | null;
  items: CitationItem[];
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
  | RawHtmlBlock
  | DetailsBlock
  | CitationsBlock;

export interface MessageDocument {
  version: typeof MESSAGE_BLOCKS_VERSION;
  blocks: Block[];
}

export interface RichViewPreferenceSnapshot {
  defaultView: RichView;
  blocks: Record<string, RichView>;
}
export interface RenderOptions {
  /** Wrap output in `<div class="message-blocks" data-schema-version="1" dir="auto">`. */
  wrap?: boolean;
  /** Classify numeric table cells and right-align unaligned numeric columns. */
  numericAlignment?: boolean;
  /** Render every list as an accessible table by default (default true). */
  listTables?: boolean;
  /** Initial per-block Table/Original view: block-id map or prefs.snapshot(). */
  viewPreferences?: Record<string, RichView> | RichViewPreferenceSnapshot;
  /** Default list view when a block has no stored preference (default 'table'). */
  defaultListView?: RichView;
  /** Id namespace for deterministic block ids (default 'rich'). */
  blockIdPrefix?: string;
  /** Set data-section-number on heading blocks level >= 2 (default true). */
  numberedSections?: boolean;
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
export function renderRichResponse(markdown: string, options?: RenderOptions): RichResponseSnapshot;
export function renderInlineMarkdown(
  text: string,
  options?: { direction?: 'ltr' | 'rtl'; citations?: Record<string, number> },
): string;

export interface BlockIdEntry {
  id: string;
  type: BlockType;
  path: string;
}
export interface RichResponseSnapshot {
  html: string;
  /** Exact original Markdown for copy/export (byte-for-byte input). */
  markdown: string;
  blocks: Block[];
  blockIds: BlockIdEntry[];
}

export function computeBlockIds(
  input: string | readonly Block[] | MessageDocument,
  options?: { prefix?: string; blockIdPrefix?: string },
): BlockIdEntry[];
export function assignBlockIds(
  blocks: readonly Block[],
  options?: { prefix?: string; blockIdPrefix?: string },
): { idsByBlock: WeakMap<object, string>; entries: BlockIdEntry[] };
export function blockContentHash(block: Block): string;
export function normalizeBlockIdPrefix(prefix: unknown): string;

export interface ListTableColumn {
  key: string;
  kind: 'index' | 'state' | 'item' | 'field';
  label: string;
  align: 'left' | 'center' | 'right' | null;
}
export interface ListTableRow {
  number: string;
  depth: number;
  text: string;
  checked: boolean | null;
  extraBlocks: Block[];
  fields: string[];
}
export interface ListTableModel {
  kind: 'simple' | 'steps' | 'tasks' | 'comparison';
  ordered: boolean;
  columns: ListTableColumn[];
  rows: ListTableRow[];
  hasStateColumn: boolean;
  hasNested: boolean;
}
export function deriveListTable(block: ListBlock): ListTableModel | null;
export function deriveColumnWidths(model: ListTableModel): number[];
export function isNumericCellText(raw: string): boolean;

export function detectDirection(text: string): 'ltr' | 'rtl';
export function detectLanguage(text: string): 'ar' | 'he' | 'en' | null;
export function directionAttributes(text: string): string;
export function escapeWithBidiIsolation(text: string, baseDirection: 'ltr' | 'rtl'): string;
export function inlinePlainText(text: string): string;
export function stripMarkdownForDirection(text: string): string;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface ViewPreferences {
  key: string;
  getView(blockId: string): RichView;
  getStoredView(blockId: string): RichView | null;
  getDefaultView(): RichView;
  setView(blockId: string, view: RichView): boolean;
  setDefaultView(view: RichView): boolean;
  clearBlock(blockId: string): boolean;
  clear(): boolean;
  snapshot(): { defaultView: RichView; blocks: Record<string, RichView> };
}
export function normalizeRichView(value: unknown): RichView | null;
export function createViewPreferences(
  storage?: StorageLike | null,
  options?: { key?: string },
): ViewPreferences;

export interface RichController {
  preferences: ViewPreferences;
  document: unknown;
  applyPreferences(): boolean;
  applyViewToElement(blockElement: any, view: RichView): RichView;
  setView(blockId: string, view: RichView, options?: { remember?: boolean }): boolean;
  getView(blockId: string): RichView;
  toggleView(blockId: string): RichView | null;
  setExpanded(blockId: string, expanded: boolean): boolean;
  toggleExpanded(blockId: string): boolean | null;
  copyText(text: string): Promise<boolean>;
  copyCell(cellElement: any): Promise<boolean>;
  copyTable(blockId: string): Promise<boolean>;
  activate(target: any): Promise<boolean | RichView>;
  handleClick(event: any): unknown;
  destroy(): void;
}
export interface RichControllerOptions {
  storage?: StorageLike | null;
  storageKey?: string;
  preferences?: ViewPreferences;
  clipboard?: { writeText(text: string): Promise<void> } | null;
  document?: unknown;
  onError?: (error: unknown) => void;
}
export function createRichController(root: any, options?: RichControllerOptions): RichController;
export function richCellText(cell: any): string;
export function richTableToTsv(table: any): string;

export function escapeHtml(value: unknown): string;
export function sanitizeLinkUrl(value: unknown): string | null;
export function isSafeLinkUrl(value: unknown): boolean;
export function normalizeLanguage(value: unknown): string;
