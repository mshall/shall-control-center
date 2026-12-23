// Safe HTML renderer for schema-v1 message blocks.
//
// Every dynamic value passes through `escapeHtml` before it reaches the output
// (inline text is rendered by inline.js, which escapes all literal text and
// attributes). The only HTML tags in the output are the fixed tags constructed
// here. No Markdown/HTML input can introduce an element or attribute name.
//
// Rich-response first slice (V7-A1-06):
//   - every list block is rendered as an accessible table by default, with the
//     original list kept alongside for the Table/Original toggle;
//   - a deterministic id is attached to every block;
//   - direction/language are detected per paragraph/heading/list item/cell and
//     opposite-direction runs are isolated with <bdi> (never rewritten);
//   - headings (level >= 2) carry a computed data-section-number for numbered
//     sections (text itself is never rewritten);
//   - `details` (collapsible) and `citations`/source links render semantically;
//   - table tools (copy cell/table, expand long tables) are declarative
//     buttons that the host wires through createRichController.

import { escapeHtml, normalizeLanguage } from './escape.js';
import { renderInlineMarkdown } from './inline.js';
import { parseMarkdownToBlocks } from './parse.js';
import {
  MESSAGE_BLOCKS_VERSION,
  MessageBlockError,
  validateBlocks,
  validateMessageDocument,
} from './schema.js';
import { assignBlockIds, normalizeBlockIdPrefix } from './ids.js';
import { detectDirection, directionAttributes, inlinePlainText } from './text.js';
import { deriveColumnWidths, deriveListTable, isNumericCellText } from './list-table.js';
import { normalizeRichView } from './preferences.js';

const CALLOUT_LABELS = Object.freeze({
  note: 'Note',
  info: 'Info',
  warning: 'Warning',
  error: 'Error',
  success: 'Success',
});

/** Tables with more than this many data rows get a collapse/expand button. */
export const RICH_TABLE_EXPAND_THRESHOLD = 8;

/**
 * Render Markdown, a blocks array, or a versioned message document to a safe
 * HTML string.
 *
 * Options:
 *   - wrap: boolean (default false) — wrap in a `div.message-blocks` root
 *   - numericAlignment: boolean (default false) — classify numeric authored
 *     table cells and right-align unaligned numeric columns
 *   - listTables: boolean (default true) — render every list as a table
 *   - viewPreferences: { [blockId]: 'table' | 'original' } — initial per-block
 *     list view (the host usually resolves this from createViewPreferences)
 *   - defaultListView: 'table' | 'original' (default 'table')
 *   - blockIdPrefix: string (default 'rich') — id namespace per message
 *   - numberedSections: boolean (default true) — set heading
 *     data-section-number attributes (no visible text change)
 */
export function renderBlocksToHtml(input, options = {}) {
  let blocks;
  if (typeof input === 'string') {
    blocks = parseMarkdownToBlocks(input);
  } else if (Array.isArray(input)) {
    validateBlocks(input);
    blocks = input;
  } else if (isObject(input) && 'blocks' in input) {
    validateMessageDocument(input);
    blocks = input.blocks;
  } else {
    throw new MessageBlockError('renderBlocksToHtml expects Markdown, a blocks array or a message document', {
      code: 'invalid_input',
      path: '$',
    });
  }

  const opts = normalizeRenderOptions(options);
  const ctx = createRenderContext(blocks, opts);
  const html = renderBlocks(blocks, opts, 0, ctx);
  if (opts.wrap === true) {
    return `<div class="message-blocks" data-schema-version="${MESSAGE_BLOCKS_VERSION}" dir="auto">${html}</div>`;
  }
  return html;
}

/**
 * Parse + render helper for streamed Markdown. Stateless and exception-free
 * for any string: incomplete fences/math/mermaid/details produce
 * `incomplete: true` blocks, and a table without a delimiter row simply stays
 * a paragraph until the delimiter row arrives.
 */
export function renderMarkdownSafe(markdown, options = {}) {
  if (typeof markdown !== 'string') throw new TypeError('renderMarkdownSafe expects a markdown string');
  return renderBlocksToHtml(parseMarkdownToBlocks(markdown), options);
}

/**
 * Snapshot helper for hosts: returns the rendered HTML together with the
 * EXACT original Markdown (for copy/export) and the deterministic block ids.
 * No model call is made anywhere in this package.
 */
export function renderRichResponse(markdown, options = {}) {
  if (typeof markdown !== 'string') throw new TypeError('renderRichResponse expects a markdown string');
  const blocks = parseMarkdownToBlocks(markdown);
  const html = renderBlocksToHtml(blocks, options);
  const opts = normalizeRenderOptions(options);
  const { entries } = assignBlockIds(blocks, { prefix: opts.blockIdPrefix });
  return { html, markdown, blocks, blockIds: entries };
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeRenderOptions(options) {
  const source = isObject(options) ? options : {};
  let viewPreferences = {};
  let defaultListView = source.defaultListView === 'original' ? 'original' : 'table';
  if (isObject(source.viewPreferences)) {
    // Accept either a block-id -> view map or a prefs.snapshot() object.
    if (isObject(source.viewPreferences.blocks)) {
      viewPreferences = source.viewPreferences.blocks;
      if (source.defaultListView === undefined) {
        defaultListView = source.viewPreferences.defaultView === 'original' ? 'original' : 'table';
      }
    } else {
      viewPreferences = source.viewPreferences;
    }
  }
  return {
    wrap: source.wrap === true,
    numericAlignment: source.numericAlignment === true,
    listTables: source.listTables !== false,
    viewPreferences,
    defaultListView,
    blockIdPrefix: normalizeBlockIdPrefix(source.blockIdPrefix),
    numberedSections: source.numberedSections !== false,
  };
}

function createRenderContext(blocks, opts) {
  const { idsByBlock } = assignBlockIds(blocks, { prefix: opts.blockIdPrefix });
  const citationMap = Object.create(null);
  let nextCitation = 1;
  walkBlocks(blocks, (block) => {
    if (block.type !== 'citations') return;
    for (const item of block.items) {
      if (!(item.id in citationMap)) citationMap[item.id] = nextCitation++;
    }
  });
  return { blockIds: idsByBlock, citationMap, sectionCounters: new Array(7).fill(0) };
}

function walkBlocks(blocks, visit) {
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    visit(block);
    if (block.type === 'list' && Array.isArray(block.items)) {
      for (const item of block.items) {
        if (item && Array.isArray(item.children)) walkBlocks(item.children, visit);
      }
    } else if (
      (block.type === 'blockquote' || block.type === 'callout' || block.type === 'details') &&
      Array.isArray(block.blocks)
    ) {
      walkBlocks(block.blocks, visit);
    }
  }
}

function listBlockText(block) {
  const parts = [];
  const collect = (list) => {
    for (const item of list.items) {
      parts.push(item.text);
      for (const child of item.children ?? []) {
        if (child.type === 'list') collect(child);
        else if (child.type === 'paragraph') parts.push(child.text);
      }
    }
  };
  collect(block);
  return parts.join(' ');
}

function inlineFor(text, ctx) {
  const direction = detectDirection(text);
  return {
    direction,
    html: renderInlineMarkdown(text, { direction, citations: ctx.citationMap }),
  };
}

function blockIdAttributes(id) {
  return id ? ` id="${escapeHtml(id)}" data-block-id="${escapeHtml(id)}"` : '';
}

function renderBlocks(blocks, options, depth, ctx) {
  const out = [];
  for (const block of blocks) out.push(renderBlock(block, options, depth, ctx));
  return out.join('\n');
}

function nextSectionNumber(level, text, ctx) {
  if (level < 2) return null;
  const counters = ctx.sectionCounters;
  for (let l = 2; l < level; l += 1) if (counters[l] === 0) counters[l] = 1;
  counters[level] += 1;
  for (let l = level + 1; l <= 6; l += 1) counters[l] = 0;
  // Author-supplied numbering already in the heading text is left as-is.
  if (/^\s*\d+(?:\.\d+)*[.)、:]?(?:\s|$)/.test(text)) return null;
  return counters.slice(2, level + 1).join('.');
}

function renderBlock(block, options, depth, ctx) {
  const id = ctx.blockIds.get(block) ?? null;
  const idAttrs = blockIdAttributes(id);

  switch (block.type) {
    case 'heading': {
      const level = block.level;
      const num = options.numberedSections ? nextSectionNumber(level, block.text, ctx) : null;
      const numAttr = num ? ` data-section-number="${num}"` : '';
      const { html } = inlineFor(block.text, ctx);
      return `<h${level} data-block="heading"${idAttrs}${numAttr}${directionAttributes(block.text)}>${html}</h${level}>`;
    }
    case 'paragraph': {
      const { html } = inlineFor(block.text, ctx);
      return `<p data-block="paragraph"${idAttrs}${directionAttributes(block.text)}>${html}</p>`;
    }
    case 'list':
      if (options.listTables !== true) {
        return renderListOriginal(block, options, depth, ctx, options.embeddedOriginal !== true);
      }
      return renderListBlock(block, options, depth, ctx, id);
    case 'table':
      return renderAuthoredTable(block, options, depth, ctx, id);
    case 'code':
      return renderCode(block, idAttrs);
    case 'blockquote': {
      const inner = renderQuoteOrCalloutContent(block, options, depth, ctx);
      return `<blockquote data-block="blockquote"${idAttrs} dir="auto">${inner}</blockquote>`;
    }
    case 'callout': {
      const kind = block.kind;
      const label = CALLOUT_LABELS[kind];
      const titleText = typeof block.title === 'string' && block.title.length > 0 ? block.title : label;
      const inner = renderQuoteOrCalloutContent(block, options, depth, ctx);
      const { html: titleHtml } = inlineFor(titleText, ctx);
      return (
        `<aside class="callout callout-${kind}" data-block="callout"${idAttrs} data-callout="${kind}" role="note" aria-label="${escapeHtml(label)} callout"${directionAttributes(titleText)}>` +
        `<p class="callout-title"${directionAttributes(titleText)}>${titleHtml}</p>` +
        `<div class="callout-body" dir="auto">${inner}</div>` +
        '</aside>'
      );
    }
    case 'math':
      return renderMath(block, idAttrs);
    case 'mermaid':
      return renderMermaid(block, idAttrs);
    case 'thematicBreak':
      return `<hr data-block="thematic-break"${idAttrs} />`;
    case 'rawHtml': {
      // Never interpreted: shown as escaped source in a preformatted block.
      return `<pre class="raw-html" data-block="raw-html"${idAttrs} data-renderer="escaped" dir="ltr" aria-label="Raw HTML source (not rendered)"><code>${escapeHtml(block.html)}</code></pre>`;
    }
    case 'details':
      return renderDetails(block, options, depth, ctx, idAttrs);
    case 'citations':
      return renderCitations(block, ctx, idAttrs);
    default:
      throw new MessageBlockError(`unknown block type ${JSON.stringify(block.type)}`, {
        code: 'unknown_block_type',
        path: 'block.type',
      });
  }
}

function renderQuoteOrCalloutContent(block, options, depth, ctx) {
  if (Array.isArray(block.blocks)) return renderBlocks(block.blocks, options, depth + 1, ctx);
  const { html } = inlineFor(block.text ?? '', ctx);
  return `<p dir="auto">${html}</p>`;
}

// ---------------------------------------------------------------------------
// Lists: original list markup + default table view
// ---------------------------------------------------------------------------

function renderListOriginal(block, options, depth, ctx, legacy) {
  const tag = block.ordered ? 'ol' : 'ul';
  const hasTasks = block.items.some((item) => item.checked === true || item.checked === false);
  const classes = ['message-list', block.ordered ? 'list-ordered' : 'list-unordered'];
  if (hasTasks) classes.push('task-list');
  const text = listBlockText(block);
  let open = `<${tag} class="${classes.join(' ')}"${legacy ? ' data-block="list"' : ' data-original-list="true"'}${directionAttributes(text)}`;
  if (block.ordered && Number.isInteger(block.start) && block.start !== 1) {
    open += ` start="${block.start}"`;
  }
  open += '>';

  const items = block.items.map((item) => renderListItem(item, options, depth, ctx));
  return `${open}\n${items.join('\n')}\n</${tag}>`;
}

function renderListItem(item, options, depth, ctx) {
  const isTask = item.checked === true || item.checked === false;
  const classes = ['list-item'];
  if (isTask) classes.push('task-item');

  let inner = '';
  if (isTask) {
    // Always disabled/read-only: task toggles are server-authorized actions,
    // never a renderer capability. There is deliberately no opt-out.
    const checked = item.checked ? ' checked' : '';
    const label = item.checked ? 'Completed task' : 'Incomplete task';
    inner += `<input type="checkbox" class="task-checkbox" disabled readonly${checked} aria-label="${label}" /> `;
  }
  inner += `<span class="list-item-text"${directionAttributes(item.text)}>${inlineFor(item.text, ctx).html}</span>`;
  if (Array.isArray(item.children) && item.children.length > 0) {
    inner += `\n${renderBlocks(item.children, { ...options, listTables: false }, depth + 1, ctx)}`;
  }
  const dataChecked = isTask ? ` data-checked="${item.checked ? 'true' : 'false'}"` : '';
  return `<li class="${classes.join(' ')}"${dataChecked}${directionAttributes(item.text)}>${inner}</li>`;
}

function renderListBlock(block, options, depth, ctx, id) {
  const model = deriveListTable(block);
  const stored = normalizeRichView(options.viewPreferences[id]);
  const view = stored ?? options.defaultListView;
  const blockText = listBlockText(block);
  const hasTools = model.rows.length > RICH_TABLE_EXPAND_THRESHOLD;

  const viewButtons =
    `<button type="button" class="rich-view-button" data-rich-view-button="table" data-rich-block="${escapeHtml(id)}" aria-pressed="${view === 'table' ? 'true' : 'false'}" aria-controls="${escapeHtml(id)}-panel-table ${escapeHtml(id)}-panel-original">Table</button>` +
    `<button type="button" class="rich-view-button" data-rich-view-button="original" data-rich-block="${escapeHtml(id)}" aria-pressed="${view === 'original' ? 'true' : 'false'}" aria-controls="${escapeHtml(id)}-panel-table ${escapeHtml(id)}-panel-original">Original</button>`;

  const toolbar =
    `<div class="rich-block-toolbar" role="group" aria-label="List display and tools" dir="ltr" lang="en">` +
    viewButtons +
    renderCopyTableButton(id) +
    (hasTools ? renderExpandButton(id) : '') +
    '</div>';

  const tablePanel =
    `<div class="rich-list-view" data-rich-panel="table" id="${escapeHtml(id)}-panel-table"${view === 'table' ? '' : ' hidden'}>` +
    renderDerivedTableView(model, options, depth, ctx, id) +
    '</div>';

  const originalPanel =
    `<div class="rich-list-view" data-rich-panel="original" id="${escapeHtml(id)}-panel-original"${view === 'original' ? '' : ' hidden'}>` +
    renderListOriginal(block, { ...options, listTables: false, embeddedOriginal: true }, depth, ctx, false) +
    '</div>';

  return (
    `<section class="rich-block rich-list-block" data-block="list"${blockIdAttributes(id)}` +
    ` data-list-kind="${model.kind}"${model.hasNested ? ' data-list-nested="true"' : ''} data-rich-list-view="${view}"${directionAttributes(blockText)}>` +
    toolbar +
    tablePanel +
    originalPanel +
    '</section>'
  );
}

function renderCopyTableButton(id) {
  return (
    `<button type="button" class="rich-action-button rich-table-tool" data-rich-action="copy-table" data-rich-block="${escapeHtml(id)}" aria-controls="${escapeHtml(id)}-table" aria-label="Copy table">Copy table</button>`
  );
}

function renderExpandButton(id) {
  return (
    `<button type="button" class="rich-action-button rich-table-tool" data-rich-action="expand" data-rich-block="${escapeHtml(id)}" aria-controls="${escapeHtml(id)}-table" aria-expanded="true" data-rich-expanded-label="Show fewer rows" data-rich-collapsed-label="Show all rows">Show fewer rows</button>`
  );
}

function renderCellCopyButton(rowIndex, label) {
  return `<button type="button" class="rich-copy-cell" data-rich-action="copy-cell" aria-label="${escapeHtml(`Copy cell: row ${rowIndex}, ${label}`)}" title="Copy cell"></button>`;
}

function expandableAttributes(rowCount) {
  return rowCount > RICH_TABLE_EXPAND_THRESHOLD ? ' data-expandable="true" data-expanded="true"' : '';
}

function renderDerivedTableView(model, options, depth, ctx, id) {
  const widths = deriveColumnWidths(model);
  const colgroup = widths.length
    ? `<colgroup>${widths.map((width) => `<col style="width: ${width}%" />`).join('')}</colgroup>`
    : '';

  const headCells = model.columns
    .map((column) => {
      const label = column.label;
      const labelHtml = renderInlineMarkdown(label, {
        direction: column.kind === 'index' ? 'ltr' : detectDirection(label),
        citations: ctx.citationMap,
      });
      const dirAttr = column.kind === 'index' ? ' dir="ltr"' : directionAttributes(label);
      return `<th scope="col" class="rich-col-${column.kind}" data-column-kind="${column.kind}" data-column-key="${escapeHtml(column.key)}"${dirAttr}>${labelHtml}</th>`;
    })
    .join('');

  const bodyRows = model.rows
    .map((row, rowIndex) => {
      let fieldIndex = 0;
      const cells = model.columns
        .map((column) => {
          const labelPlain = inlinePlainText(column.label);
          const labelAttr = escapeHtml(labelPlain);
          if (column.kind === 'index') {
            return `<th scope="row" class="rich-cell-index rich-col-index" data-depth="${row.depth}" dir="ltr" data-label="#">${escapeHtml(row.number)}</th>`;
          }
          if (column.kind === 'state') {
            if (row.checked === null) {
              return `<td class="rich-col-state" data-label="${labelAttr}" dir="ltr"></td>`;
            }
            const checked = row.checked ? ' checked' : '';
            const stateLabel = row.checked ? 'Completed task' : 'Incomplete task';
            return `<td class="rich-col-state" data-label="${labelAttr}" dir="ltr"><input type="checkbox" class="task-checkbox" disabled readonly${checked} aria-label="${stateLabel}" /></td>`;
          }
          if (column.kind === 'item') {
            const { html, direction } = inlineFor(row.text, ctx);
            let extra = '';
            if (row.extraBlocks.length > 0) {
              extra = `<div class="rich-cell-extra">${renderBlocks(row.extraBlocks, options, depth + 1, ctx)}</div>`;
            }
            const depthClass = row.depth > 0 ? ` rich-depth-${Math.min(row.depth, 6)}` : '';
            return (
              `<td class="rich-col-item${depthClass}" data-label="${labelAttr}"${directionAttributes(row.text)}>` +
              `<div class="rich-cell-value">${html}${extra}</div>` +
              renderCellCopyButton(rowIndex + 1, labelPlain) +
              '</td>'
            );
          }
          // Field column (comparison derived only from source labels).
          const value = row.fields[fieldIndex] ?? '';
          fieldIndex += 1;
          const numeric = column.align === 'right' && isNumericCellText(value);
          const classes = ['rich-col-field'];
          let extraAttrs = '';
          if (numeric) {
            classes.push('cell-numeric', 'align-right');
            extraAttrs += ' data-cell-kind="numeric" data-align="right"';
          }
          const { html } = inlineFor(value, ctx);
          const dirAttr = directionAttributes(value);
          const copy = value !== '' ? renderCellCopyButton(rowIndex + 1, labelPlain) : '';
          return (
            `<td class="${classes.join(' ')}" data-label="${labelAttr}"${dirAttr}${extraAttrs}>` +
            `<div class="rich-cell-value">${html}</div>${copy}</td>`
          );
        })
        .join('');
      const depthClass = row.depth > 0 ? ` class="rich-row rich-depth-${Math.min(row.depth, 6)}"` : ' class="rich-row"';
      return `<tr${depthClass} data-row-index="${rowIndex + 1}" data-depth="${row.depth}">${cells}</tr>`;
    })
    .join('\n');

  return (
    `<div class="table-wrap rich-table-wrap" id="${escapeHtml(id)}-table" role="region" aria-label="List as table" tabindex="0"` +
    ` data-rich-table="derived" data-list-kind="${model.kind}" data-row-count="${model.rows.length}"${expandableAttributes(model.rows.length)}>` +
    `<table class="message-table" data-derived-from="list">` +
    '<caption class="rich-visually-hidden">List as table</caption>' +
    colgroup +
    `<thead><tr>${headCells}</tr></thead>` +
    `<tbody>${bodyRows.length > 0 ? `\n${bodyRows}\n` : ''}</tbody>` +
    '</table></div>'
  );
}

// ---------------------------------------------------------------------------
// Authored tables
// ---------------------------------------------------------------------------

function normalizeHeaderRows(header) {
  if (header.length > 0 && typeof header[0] === 'string') return [header];
  return header;
}

function padOrTrim(cells, count) {
  const result = cells.slice(0, count);
  while (result.length < count) result.push('');
  return result;
}

function columnLabels(headerRows, columnCount) {
  const labels = [];
  for (let c = 0; c < columnCount; c += 1) {
    const parts = headerRows
      .map((row) => inlinePlainText(row[c] ?? ''))
      .filter((part) => part !== '');
    labels.push(parts.join(' / '));
  }
  return labels;
}

function renderAuthoredTableCell(tag, rawText, alignment, options, isHeader, label, rowIndex, columnIndex, ctx) {
  const classes = [];
  const numeric = !isHeader && options.numericAlignment === true && isNumericCellText(rawText);
  let align = alignment ?? null;
  if (numeric) {
    classes.push('cell-numeric');
    if (align === null) align = 'right';
  }
  if (align !== null) classes.push(`align-${align}`);

  let attrs = '';
  if (classes.length > 0) attrs += ` class="${classes.join(' ')}"`;
  if (isHeader) attrs += ' scope="col"';
  attrs += directionAttributes(rawText);
  if (numeric) attrs += ' data-cell-kind="numeric"';
  if (align !== null) attrs += ` data-align="${align}" style="text-align: ${align}"`;
  if (!isHeader) attrs += ` data-label="${escapeHtml(label)}"`;
  attrs += ` data-column-index="${columnIndex}"`;

  const { html } = inlineFor(rawText, ctx);
  if (isHeader) return `<${tag}${attrs}>${html}</${tag}>`;
  return (
    `<${tag}${attrs}>` +
    `<div class="rich-cell-value">${html}</div>` +
    renderCellCopyButton(rowIndex, label) +
    `</${tag}>`
  );
}

function renderAuthoredTable(block, options, depth, ctx, id) {
  const headerRows = normalizeHeaderRows(block.header);
  let columnCount = Array.isArray(block.alignments) ? block.alignments.length : 0;
  for (const row of headerRows) columnCount = Math.max(columnCount, row.length);
  for (const row of block.rows ?? []) columnCount = Math.max(columnCount, row.length);

  const alignments = Array.from({ length: columnCount }, (_, c) =>
    block.alignments && block.alignments[c] !== undefined ? block.alignments[c] : null,
  );
  const labels = columnLabels(headerRows, columnCount);
  const width = columnCount > 0 ? Math.round((100 / columnCount) * 100) / 100 : 0;
  const widths = [];
  for (let c = 0; c < columnCount; c += 1) {
    widths.push(c === columnCount - 1 ? Math.round((100 - width * (columnCount - 1)) * 100) / 100 : width);
  }
  const colgroup = columnCount
    ? `<colgroup>${widths.map((value) => `<col style="width: ${value}%" />`).join('')}</colgroup>`
    : '';

  const caption = block.caption
    ? `<caption${directionAttributes(block.caption)}>${inlineFor(block.caption, ctx).html}</caption>`
    : '';

  const headRows = headerRows
    .map((row) => {
      const cells = padOrTrim(row, columnCount)
        .map((cell, c) =>
          renderAuthoredTableCell('th', cell, alignments[c], options, true, labels[c] ?? '', 0, c, ctx),
        )
        .join('');
      return `<tr>${cells}</tr>`;
    })
    .join('\n');

  const bodyRowCount = (block.rows ?? []).length;
  const bodyRows = (block.rows ?? [])
    .map((row, rowIndex) => {
      const cells = padOrTrim(row, columnCount)
        .map((cell, c) =>
          renderAuthoredTableCell('td', cell, alignments[c], options, false, labels[c] ?? '', rowIndex + 1, c, ctx),
        )
        .join('');
      return `<tr data-row-index="${rowIndex + 1}">${cells}</tr>`;
    })
    .join('\n');

  const idValue = id ?? '';
  const toolbar =
    `<div class="rich-block-toolbar" role="group" aria-label="Table tools" dir="ltr" lang="en">` +
    renderCopyTableButton(idValue) +
    (bodyRowCount > RICH_TABLE_EXPAND_THRESHOLD ? renderExpandButton(idValue) : '') +
    '</div>';

  return (
    `<section class="rich-block rich-table-block" data-block="table"${blockIdAttributes(id)}>` +
    toolbar +
    `<div class="table-wrap rich-table-wrap" id="${escapeHtml(idValue)}-table" role="region" aria-label="Table" tabindex="0"` +
    ` data-rich-table="authored" data-row-count="${bodyRowCount}"${expandableAttributes(bodyRowCount)}>` +
    '<table class="message-table">' +
    caption +
    colgroup +
    `<thead>${headRows}</thead>` +
    `<tbody>${bodyRows.length > 0 ? `\n${bodyRows}\n` : ''}</tbody>` +
    '</table></div>' +
    '</section>'
  );
}

// ---------------------------------------------------------------------------
// Code / math / mermaid / details / citations
// ---------------------------------------------------------------------------

function renderCode(block, idAttrs) {
  const language = normalizeLanguage(block.language);
  const langClass = language || 'text';
  const filename = typeof block.filename === 'string' && block.filename.length > 0 ? block.filename : null;

  let codeHtml;
  if (block.diff === true) codeHtml = renderDiffLines(block.code);
  else codeHtml = escapeHtml(block.code);

  const classes = ['code-block'];
  if (block.diff === true) classes.push('is-diff');
  if (block.incomplete === true) classes.push('is-incomplete');
  let attrs = `class="${classes.join(' ')}" data-block="code"${idAttrs} data-language="${escapeHtml(language || 'text')}"`;
  if (block.diff === true) attrs += ' data-diff="true"';
  if (block.incomplete === true) attrs += ' data-incomplete="true"';

  const headerParts = [];
  if (filename !== null) {
    headerParts.push(`<span class="code-filename" dir="auto">${escapeHtml(filename)}</span>`);
  }
  headerParts.push(`<span class="code-language">${escapeHtml(language || 'text')}</span>`);

  return (
    `<figure ${attrs}>` +
    `<figcaption class="code-header" dir="ltr">${headerParts.join(' ')}</figcaption>` +
    `<pre dir="ltr"><code class="language-${escapeHtml(langClass)}">${codeHtml}</code></pre>` +
    '</figure>'
  );
}

function renderDiffLines(code) {
  if (code === '') return '';
  const lines = code.split('\n');
  return lines
    .map((line) => {
      let kind = 'diff-context';
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ')) kind = 'diff-meta';
      else if (line.startsWith('@@')) kind = 'diff-hunk';
      else if (line.startsWith('+')) kind = 'diff-add';
      else if (line.startsWith('-')) kind = 'diff-del';
      return `<span class="diff-line ${kind}">${escapeHtml(line)}</span>`;
    })
    .join('\n');
}

function renderMath(block, idAttrs) {
  const incomplete = block.incomplete === true ? ' data-incomplete="true"' : '';
  if (block.display !== false) {
    return `<pre class="math math-block" data-block="math"${idAttrs} data-renderer="deferred"${incomplete} dir="ltr" aria-label="Math source (rendering deferred)"><code>${escapeHtml(block.text)}</code></pre>`;
  }
  return `<code class="math math-inline" data-block="math"${idAttrs} data-renderer="deferred"${incomplete} dir="ltr">${escapeHtml(block.text)}</code>`;
}

function renderMermaid(block, idAttrs) {
  const incomplete = block.incomplete === true ? ' data-incomplete="true"' : '';
  return (
    `<figure class="mermaid-block" data-block="mermaid"${idAttrs} data-renderer="deferred"${incomplete}>` +
    '<figcaption class="mermaid-label" dir="ltr">Mermaid source (diagram rendering deferred)</figcaption>' +
    `<pre class="mermaid-source" dir="ltr"><code>${escapeHtml(block.source)}</code></pre>` +
    '</figure>'
  );
}

function renderDetails(block, options, depth, ctx, idAttrs) {
  const incomplete = block.incomplete === true ? ' data-incomplete="true"' : '';
  const open = block.open === true ? ' open' : '';
  return (
    `<details class="rich-details" data-block="details"${idAttrs}${incomplete}${open}>` +
    `<summary${directionAttributes(block.summary)}>${inlineFor(block.summary, ctx).html}</summary>` +
    `<div class="rich-details-body">${renderBlocks(block.blocks, options, depth + 1, ctx)}</div>` +
    '</details>'
  );
}

function renderCitations(block, ctx, idAttrs) {
  const titleText = typeof block.title === 'string' && block.title.length > 0 ? block.title : 'Sources';
  const itemsHtml = block.items
    .map((item) => {
      const ordinal = ctx.citationMap[item.id];
      if (!Number.isInteger(ordinal)) return '';
      return `<li id="cite-${ordinal}" class="rich-citation"${directionAttributes(item.text)}>${inlineFor(item.text, ctx).html}</li>`;
    })
    .filter(Boolean)
    .join('\n');
  const allText = block.items.map((item) => item.text).join(' ');
  return (
    `<section class="rich-citations" data-block="citations"${idAttrs} role="doc-endnotes" aria-label="${escapeHtml(inlinePlainText(titleText))}"${directionAttributes(allText)}>` +
    `<h2 class="rich-citations-title"${directionAttributes(titleText)}>${inlineFor(titleText, ctx).html}</h2>` +
    `<ol class="rich-citation-list">${itemsHtml}</ol>` +
    '</section>'
  );
}
