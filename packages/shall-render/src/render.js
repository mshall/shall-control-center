// Safe HTML renderer for schema-v1 message blocks.
//
// Every dynamic value passes through `escapeHtml` before it reaches the output
// (inline text is rendered by inline.js, which escapes all literal text and
// attributes). The only HTML tags in the output are the fixed tags constructed
// here. No Markdown/HTML input can introduce an element or attribute name.

import { escapeHtml, normalizeLanguage } from './escape.js';
import { renderInlineMarkdown } from './inline.js';
import { parseMarkdownToBlocks } from './parse.js';
import {
  MESSAGE_BLOCKS_VERSION,
  MessageBlockError,
  validateBlocks,
  validateMessageDocument,
} from './schema.js';

const CALLOUT_LABELS = Object.freeze({
  note: 'Note',
  info: 'Info',
  warning: 'Warning',
  error: 'Error',
  success: 'Success',
});

/**
 * Render Markdown, a blocks array, or a versioned message document to a safe
 * HTML string. Options:
 *   - wrap: boolean (default false) — wrap output in a `div.message-blocks`
 *   - numericAlignment: boolean (default false) — classify numeric table cells
 *     and right-align them when the column has no explicit alignment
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

  const html = renderBlocks(blocks, options, 0);
  if (options.wrap === true) {
    return `<div class="message-blocks" data-schema-version="${MESSAGE_BLOCKS_VERSION}" dir="auto">${html}</div>`;
  }
  return html;
}

/**
 * Parse + render helper for streamed Markdown. Stateless and exception-free
 * for any string: incomplete fences/math/mermaid produce `incomplete: true`
 * blocks, and a table without a delimiter row simply stays a paragraph until
 * the delimiter row arrives.
 */
export function renderMarkdownSafe(markdown, options = {}) {
  if (typeof markdown !== 'string') throw new TypeError('renderMarkdownSafe expects a markdown string');
  return renderBlocksToHtml(parseMarkdownToBlocks(markdown), options);
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function renderBlocks(blocks, options, depth) {
  const out = [];
  for (const block of blocks) out.push(renderBlock(block, options, depth));
  return out.join('\n');
}

function renderBlock(block, options, depth) {
  switch (block.type) {
    case 'heading': {
      const level = block.level;
      return `<h${level} data-block="heading" dir="auto">${renderInlineMarkdown(block.text)}</h${level}>`;
    }
    case 'paragraph':
      return `<p data-block="paragraph" dir="auto">${renderInlineMarkdown(block.text)}</p>`;
    case 'list':
      return renderList(block, options, depth);
    case 'table':
      return renderTable(block, options);
    case 'code':
      return renderCode(block);
    case 'blockquote': {
      const inner = renderQuoteOrCalloutContent(block, options, depth);
      return `<blockquote data-block="blockquote" dir="auto">${inner}</blockquote>`;
    }
    case 'callout': {
      const kind = block.kind;
      const label = CALLOUT_LABELS[kind];
      const titleText = typeof block.title === 'string' && block.title.length > 0 ? block.title : label;
      const inner = renderQuoteOrCalloutContent(block, options, depth);
      return (
        `<aside class="callout callout-${kind}" data-block="callout" data-callout="${kind}" role="note" aria-label="${escapeHtml(label)} callout">` +
        `<p class="callout-title" dir="auto">${renderInlineMarkdown(titleText)}</p>` +
        `<div class="callout-body" dir="auto">${inner}</div>` +
        '</aside>'
      );
    }
    case 'math':
      return renderMath(block);
    case 'mermaid':
      return renderMermaid(block);
    case 'thematicBreak':
      return '<hr data-block="thematic-break" />';
    case 'rawHtml': {
      // Never interpreted: shown as escaped source in a preformatted block.
      return `<pre class="raw-html" data-block="raw-html" data-renderer="escaped" dir="ltr" aria-label="Raw HTML source (not rendered)"><code>${escapeHtml(block.html)}</code></pre>`;
    }
    default:
      throw new MessageBlockError(`unknown block type ${JSON.stringify(block.type)}`, {
        code: 'unknown_block_type',
        path: 'block.type',
      });
  }
}

function renderQuoteOrCalloutContent(block, options, depth) {
  if (Array.isArray(block.blocks)) return renderBlocks(block.blocks, options, depth + 1);
  return `<p dir="auto">${renderInlineMarkdown(block.text ?? '')}</p>`;
}

function renderList(block, options, depth) {
  const tag = block.ordered ? 'ol' : 'ul';
  const hasTasks = block.items.some((item) => item.checked === true || item.checked === false);
  const classes = ['message-list', block.ordered ? 'list-ordered' : 'list-unordered'];
  if (hasTasks) classes.push('task-list');
  let open = `<${tag} class="${classes.join(' ')}" data-block="list" dir="auto"`;
  if (block.ordered && Number.isInteger(block.start) && block.start !== 1) {
    open += ` start="${block.start}"`;
  }
  open += '>';

  const items = block.items.map((item) => renderListItem(item, options, depth));
  return `${open}\n${items.join('\n')}\n</${tag}>`;
}

function renderListItem(item, options, depth) {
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
  inner += `<span class="list-item-text" dir="auto">${renderInlineMarkdown(item.text)}</span>`;
  if (Array.isArray(item.children) && item.children.length > 0) {
    inner += `\n${renderBlocks(item.children, options, depth + 1)}`;
  }
  const dataChecked = isTask ? ` data-checked="${item.checked ? 'true' : 'false'}"` : '';
  return `<li class="${classes.join(' ')}"${dataChecked}>${inner}</li>`;
}

function normalizeHeaderRows(header) {
  if (header.length > 0 && typeof header[0] === 'string') return [header];
  return header;
}

function padOrTrim(cells, count) {
  const result = cells.slice(0, count);
  while (result.length < count) result.push('');
  return result;
}

function isNumericCell(raw) {
  let text = String(raw).trim();
  if (!text) return false;
  // Unwrap simple inline wrappers for classification only (rendering still
  // receives the original cell text).
  text = text.replace(/^(`+)([\s\S]*)\1$/, '$2').trim();
  text = text.replace(/^(\*\*|__|\*|_|~~)([\s\S]*)\1$/, '$2').trim();
  text = text.replace(/^[$€£¥]\s*/, '').trim();
  text = text.replace(/^(?:USD|EUR|GBP|AED|SAR)\s+/i, '').trim();
  text = text.replace(/\s*[$€£¥]$/, '').trim();
  if (/^\(.*\)$/.test(text)) text = text.slice(1, -1).trim();
  return /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s*(?:%|[A-Za-z]{1,3}))?$/.test(text);
}

function renderTableCell(tag, rawText, alignment, options, isHeader) {
  const classes = [];
  const numeric = !isHeader && options.numericAlignment === true && isNumericCell(rawText);
  let align = alignment ?? null;
  if (numeric) {
    classes.push('cell-numeric');
    if (align === null) align = 'right';
  }
  if (align !== null) classes.push(`align-${align}`);

  let attrs = '';
  if (classes.length > 0) attrs += ` class="${classes.join(' ')}"`;
  if (isHeader) attrs += ' scope="col"';
  attrs += ' dir="auto"';
  if (numeric) attrs += ' data-cell-kind="numeric"';
  if (align !== null) attrs += ` data-align="${align}" style="text-align: ${align}"`;
  return `<${tag}${attrs}>${renderInlineMarkdown(rawText)}</${tag}>`;
}

function renderTable(block, options) {
  const headerRows = normalizeHeaderRows(block.header);
  let columnCount = Array.isArray(block.alignments) ? block.alignments.length : 0;
  for (const row of headerRows) columnCount = Math.max(columnCount, row.length);
  for (const row of block.rows ?? []) columnCount = Math.max(columnCount, row.length);

  const alignments = Array.from({ length: columnCount }, (_, c) =>
    block.alignments && block.alignments[c] !== undefined ? block.alignments[c] : null,
  );

  const caption =
    typeof block.caption === 'string' && block.caption.length > 0
      ? `<caption dir="auto">${renderInlineMarkdown(block.caption)}</caption>`
      : '';

  const headRows = headerRows
    .map((row) => {
      const cells = padOrTrim(row, columnCount)
        .map((cell, c) => renderTableCell('th', cell, alignments[c], options, true))
        .join('');
      return `<tr>${cells}</tr>`;
    })
    .join('\n');

  const bodyRows = (block.rows ?? [])
    .map((row) => {
      const cells = padOrTrim(row, columnCount)
        .map((cell, c) => renderTableCell('td', cell, alignments[c], options, false))
        .join('');
      return `<tr>${cells}</tr>`;
    })
    .join('\n');

  return (
    '<div class="table-wrap" data-block="table" role="region" aria-label="Table" tabindex="0">' +
    '<table class="message-table">' +
    caption +
    `<thead>${headRows}</thead>` +
    `<tbody>${bodyRows.length > 0 ? `\n${bodyRows}\n` : ''}</tbody>` +
    '</table></div>'
  );
}

function renderCode(block) {
  const language = normalizeLanguage(block.language);
  const langClass = language || 'text';
  const filename = typeof block.filename === 'string' && block.filename.length > 0 ? block.filename : null;

  let codeHtml;
  if (block.diff === true) codeHtml = renderDiffLines(block.code);
  else codeHtml = escapeHtml(block.code);

  const classes = ['code-block'];
  if (block.diff === true) classes.push('is-diff');
  if (block.incomplete === true) classes.push('is-incomplete');
  let attrs = `class="${classes.join(' ')}" data-block="code" data-language="${escapeHtml(language || 'text')}"`;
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

function renderMath(block) {
  const incomplete = block.incomplete === true ? ' data-incomplete="true"' : '';
  if (block.display !== false) {
    return `<pre class="math math-block" data-block="math" data-renderer="deferred"${incomplete} dir="ltr" aria-label="Math source (rendering deferred)"><code>${escapeHtml(block.text)}</code></pre>`;
  }
  return `<code class="math math-inline" data-block="math" data-renderer="deferred"${incomplete} dir="ltr">${escapeHtml(block.text)}</code>`;
}

function renderMermaid(block) {
  const incomplete = block.incomplete === true ? ' data-incomplete="true"' : '';
  return (
    `<figure class="mermaid-block" data-block="mermaid" data-renderer="deferred"${incomplete}>` +
    '<figcaption class="mermaid-label" dir="ltr">Mermaid source (diagram rendering deferred)</figcaption>' +
    `<pre class="mermaid-source" dir="ltr"><code>${escapeHtml(block.source)}</code></pre>` +
    '</figure>'
  );
}
