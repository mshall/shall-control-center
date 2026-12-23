// Deterministic line-based Markdown -> message-block parser (GFM subset).
//
// The parser is intentionally small, synchronous and stateless. It never
// interprets HTML: raw HTML in the input stays literal text inside paragraphs
// (or code spans), from where the renderer HTML-escapes it.

import { normalizeLanguage } from './escape.js';
import { MAX_NESTING_DEPTH, MESSAGE_BLOCKS_VERSION } from './schema.js';

/**
 * Parse Markdown text into an array of schema-v1 message blocks.
 * Never throws on malformed Markdown; incomplete constructs are represented
 * (fenced code / math / mermaid carry `incomplete: true`) so partial streaming
 * chunks still render complete HTML.
 */
export function parseMarkdownToBlocks(markdown) {
  if (typeof markdown !== 'string') {
    throw new TypeError('parseMarkdownToBlocks expects a markdown string');
  }
  const normalized = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const extracted = extractFootnoteDefinitions(normalized.split('\n'));
  const blocks = parseBlocks(extracted.lines, 0);
  if (extracted.definitions.length > 0) {
    blocks.push({ type: 'citations', items: extracted.definitions });
  }
  return blocks;
}

// Footnote definitions are line-based for this slice:
//   `[^id]: text` at the top level (outside fenced code) becomes a citation
// definition; a `citations` block is appended at the end of the document.
// Anything else (multi-line definitions, definitions inside list items) stays
// literal text. Definitions never consume the following paragraph line.
function extractFootnoteDefinitions(lines) {
  const definitions = [];
  const kept = [];
  const seen = new Set();
  let fence = null;
  for (const line of lines) {
    if (fence) {
      kept.push(line);
      if (isFenceClose(line, fence.char, fence.length)) fence = null;
      continue;
    }
    const fenceOpen = matchFenceOpen(line);
    if (fenceOpen) {
      fence = fenceOpen;
      kept.push(line);
      continue;
    }
    const match = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]+(.*\S.*?)[ \t]*$/.exec(line);
    if (match) {
      if (!seen.has(match[1])) {
        seen.add(match[1]);
        definitions.push({ id: match[1], text: match[2] });
      }
      kept.push('');
      continue;
    }
    kept.push(line);
  }
  return { lines: kept, definitions };
}

/** Parse Markdown into a versioned message document `{ version, blocks }`. */
export function parseMarkdownDocument(markdown) {
  return { version: MESSAGE_BLOCKS_VERSION, blocks: parseMarkdownToBlocks(markdown) };
}

// ---------------------------------------------------------------------------
// Whitespace helpers
// ---------------------------------------------------------------------------

function isBlank(line) {
  return /^[ \t]*$/.test(line);
}

// Tabs in leading whitespace advance to the next multiple of four columns.
// Tabs after the first non-whitespace character are left untouched (important
// for code and inline content).
function expandLeadingWhitespace(line) {
  let out = '';
  let col = 0;
  let i = 0;
  for (; i < line.length; i += 1) {
    if (line[i] === ' ') {
      out += ' ';
      col += 1;
    } else if (line[i] === '\t') {
      const width = 4 - (col % 4);
      out += ' '.repeat(width);
      col += width;
    } else {
      break;
    }
  }
  return out + line.slice(i);
}

function leadingIndentWidth(line) {
  let col = 0;
  let i = 0;
  for (; i < line.length; i += 1) {
    if (line[i] === ' ') col += 1;
    else if (line[i] === '\t') col += 4 - (col % 4);
    else break;
  }
  return col;
}

function stripIndent(line, width) {
  const expanded = expandLeadingWhitespace(line);
  let k = 0;
  while (k < width && k < expanded.length && expanded[k] === ' ') k += 1;
  return expanded.slice(k);
}

// ---------------------------------------------------------------------------
// Block recognisers
// ---------------------------------------------------------------------------

function matchFenceOpen(line) {
  const m = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
  if (!m) return null;
  const marker = m[2];
  const info = m[3];
  // A backtick fence cannot carry a backtick in its info string (CommonMark).
  if (marker[0] === '`' && info.includes('`')) return null;
  return { indent: m[1].length, char: marker[0], length: marker.length, info: info.trim() };
}

function isFenceClose(line, char, minLength) {
  const m = /^ {0,3}(`+|~+)[ \t]*$/.exec(line);
  return Boolean(m) && m[1][0] === char && m[1].length >= minLength;
}

function parseFenceInfo(info) {
  let filename = null;
  const filenameRe = /(?:^|\s)(?:filename|title)=(?:"([^"]*)"|'([^']*)'|(\S+))/gi;
  const rest = info.replace(filenameRe, (_match, dq, sq, bare) => {
    if (filename === null) filename = dq ?? sq ?? bare ?? '';
    return ' ';
  });
  const tokens = rest.split(/\s+/).filter(Boolean);
  let languageToken = '';
  let diff = false;
  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower === 'diff' || lower === 'diff=true') {
      diff = true;
      // A bare `diff` token is also the language label; `diff=true` is only a flag.
      if (lower === 'diff' && !languageToken) languageToken = 'diff';
      continue;
    }
    if (!languageToken && !token.includes('=')) languageToken = token;
  }
  const language = normalizeLanguage(languageToken);
  if (language === 'diff') diff = true;
  if (filename === '') filename = null;
  return { language, filename, diff };
}

function matchHeading(line) {
  const m = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/.exec(line);
  if (!m) return null;
  let text = m[2] ?? '';
  if (/^#+[ \t]*$/.test(text)) text = '';
  else text = text.replace(/[ \t]+#+[ \t]*$/, '');
  return { type: 'heading', level: m[1].length, text: text.trim() };
}

function matchThematicBreak(line) {
  return /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line);
}

function isBlockquoteLine(line) {
  return /^ {0,3}>/.test(line);
}

function stripBlockquoteMarker(line) {
  return line.replace(/^ {0,3}> ?/, '');
}

const CALLOUT_ALIASES = Object.freeze({
  NOTE: 'note',
  INFO: 'info',
  TIP: 'info',
  IMPORTANT: 'info',
  WARNING: 'warning',
  CAUTION: 'warning',
  ERROR: 'error',
  SUCCESS: 'success',
});

function parseCalloutMarker(line) {
  const m = /^\[!(NOTE|INFO|WARNING|ERROR|SUCCESS|TIP|IMPORTANT|CAUTION)\](?:[ \t]+(.*))?$/i.exec(line.trim());
  if (!m) return null;
  const kind = CALLOUT_ALIASES[m[1].toUpperCase()];
  const title = m[2] !== undefined ? m[2].trim() : '';
  return { kind, title: title.length > 0 ? title : null };
}

function isDisplayMathStart(line) {
  return /^ {0,3}\$\$/.test(line);
}

// Collapsible details directive (rich-response extension; no raw HTML):
//   :::details[Summary text]
//   ...recursively parsed Markdown blocks...
//   :::
// `:::details Summary text` is also accepted. An unclosed directive at EOF
// still produces a complete `details` block with `incomplete: true`.
function matchDetailsOpen(line) {
  const match = /^ {0,3}(:{3,})details(?:\[(.*)\]|[ \t]+(.*?))?[ \t]*$/i.exec(line);
  if (!match) return null;
  const rawSummary = match[2] !== undefined ? match[2] : match[3] !== undefined ? match[3] : '';
  return { markerLength: match[1].length, summary: rawSummary.trim() || 'Details' };
}

function isDetailsClose(line, minLength) {
  const match = /^ {0,3}(:{3,})[ \t]*$/.exec(line);
  return Boolean(match) && match[1].length >= minLength;
}

function consumeDetails(lines, start, depth) {
  const open = matchDetailsOpen(lines[start]);
  const content = [];
  let i = start + 1;
  let nesting = 1;
  let closed = false;
  let fence = null;
  while (i < lines.length) {
    const line = lines[i];
    if (fence) {
      content.push(line);
      if (isFenceClose(line, fence.char, fence.length)) fence = null;
      i += 1;
      continue;
    }
    const fenceOpen = matchFenceOpen(line);
    if (fenceOpen) {
      fence = fenceOpen;
      content.push(line);
      i += 1;
      continue;
    }
    if (matchDetailsOpen(line)) {
      nesting += 1;
      content.push(line);
      i += 1;
      continue;
    }
    if (isDetailsClose(line, open.markerLength)) {
      nesting -= 1;
      i += 1;
      if (nesting === 0) {
        closed = true;
        break;
      }
      content.push(line);
      continue;
    }
    content.push(line);
    i += 1;
  }
  return {
    block: {
      type: 'details',
      summary: open.summary,
      blocks: parseBlocks(content, depth + 1),
      incomplete: !closed,
    },
    next: i,
  };
}

function splitTableRow(line) {
  const s = line.trim();
  const cells = [];
  let cur = '';
  let i = 0;
  let hasPipe = false;
  let endedWithPipe = false;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '\\') {
      let j = i;
      while (j < s.length && s[j] === '\\') j += 1;
      const run = j - i;
      endedWithPipe = false;
      if (j < s.length && s[j] === '|') {
        cur += '\\'.repeat(Math.floor(run / 2));
        if (run % 2 === 1) {
          cur += '|';
          j += 1;
        }
        // For an even run the pipe stays for the next loop iteration, where it
        // acts as a cell delimiter.
        i = j;
        continue;
      }
      cur += s.slice(i, j);
      i = j;
      continue;
    }
    if (ch === '|') {
      cells.push(cur);
      cur = '';
      hasPipe = true;
      endedWithPipe = true;
      i += 1;
      continue;
    }
    cur += ch;
    endedWithPipe = false;
    i += 1;
  }
  cells.push(cur);
  if (s.startsWith('|')) cells.shift();
  if (endedWithPipe && cells.length > 0) cells.pop();
  return { cells: cells.map((cell) => cell.trim()), hasPipe };
}

function parseTableDelimiter(cells) {
  if (cells.length === 0) return null;
  const alignments = [];
  for (const cell of cells) {
    if (!/^:?-+:?$/.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    alignments.push(left && right ? 'center' : right ? 'right' : left ? 'left' : null);
  }
  return alignments;
}

function padOrTrim(cells, count) {
  const result = cells.slice(0, count);
  while (result.length < count) result.push('');
  return result;
}

function startsNonTableBlock(line) {
  if (line === undefined || isBlank(line)) return true;
  if (matchFenceOpen(line)) return true;
  if (matchHeading(line)) return true;
  if (matchThematicBreak(line)) return true;
  if (matchDetailsOpen(line)) return true;
  if (isBlockquoteLine(line)) return true;
  if (isDisplayMathStart(line)) return true;
  const marker = matchListMarker(line);
  return Boolean(marker) && marker.indent <= 3;
}

function getTableAt(lines, index) {
  const headerLine = lines[index];
  if (headerLine === undefined) return null;
  const headerSplit = splitTableRow(headerLine);
  if (!headerSplit.hasPipe) return null;
  const delimiterLine = lines[index + 1];
  if (delimiterLine === undefined) return null;
  const delimiterSplit = splitTableRow(delimiterLine);
  if (!delimiterSplit.hasPipe) return null;
  const alignments = parseTableDelimiter(delimiterSplit.cells);
  if (!alignments || alignments.length !== headerSplit.cells.length) return null;

  const rows = [];
  let j = index + 2;
  while (j < lines.length) {
    const line = lines[j];
    if (startsNonTableBlock(line)) break;
    if (/^Table:[ \t]+/i.test(line)) break;
    const split = splitTableRow(line);
    if (!split.hasPipe) break;
    rows.push(padOrTrim(split.cells, alignments.length));
    j += 1;
  }
  return { header: headerSplit.cells, alignments, rows, next: j };
}

function matchTableStart(lines, index) {
  const line = lines[index];
  if (line === undefined) return null;
  const captionMatch = /^Table:[ \t]+(.*?)[ \t]*$/i.exec(line);
  if (captionMatch && captionMatch[1]) {
    const table = getTableAt(lines, index + 1);
    if (table) return { ...table, caption: captionMatch[1] };
  }
  const table = getTableAt(lines, index);
  if (table) return { ...table, caption: null };
  return null;
}

function matchListMarker(line) {
  const expanded = expandLeadingWhitespace(line);
  const m = /^( *)([-+*]|(\d{1,9})([.)]))(?:([ \t]+)(.*))?$/.exec(expanded);
  if (!m) return null;
  const indent = m[1].length;
  const marker = m[2];
  const ordinal = m[3];
  const sep = m[5] ?? '';
  const ordered = ordinal !== undefined;
  return {
    indent,
    ordered,
    start: ordered ? Number.parseInt(ordinal, 10) : null,
    rest: m[6] ?? '',
    prefixWidth: indent + marker.length + (sep.length > 0 ? sep.length : 1),
  };
}

function parseTaskRest(rest) {
  const m = /^\[([ xX])\](?:[ \t]+(.*))?$/.exec(rest);
  if (!m) return { text: rest, checked: null };
  return { text: m[2] ?? '', checked: m[1] !== ' ' };
}

// A block starts at `index` when the line is blank or opens a construct that
// may interrupt a paragraph. Table detection is non-recursive (its body scan
// uses startsNonTableBlock), so this helper is safe to call from the paragraph
// loop.
function startsBlock(lines, index) {
  const line = lines[index];
  if (startsNonTableBlock(line)) return true;
  return Boolean(matchTableStart(lines, index));
}

// ---------------------------------------------------------------------------
// Block consumers
// ---------------------------------------------------------------------------

function joinCodeLines(contentLines) {
  return contentLines.length === 0 ? '' : `${contentLines.join('\n')}\n`;
}

function consumeFence(lines, start, fence) {
  const content = [];
  let i = start + 1;
  let closed = false;
  while (i < lines.length) {
    if (isFenceClose(lines[i], fence.char, fence.length)) {
      closed = true;
      i += 1;
      break;
    }
    content.push(lines[i]);
    i += 1;
  }
  const incomplete = !closed;
  const raw = joinCodeLines(content);
  const info = parseFenceInfo(fence.info);
  if (info.language === 'mermaid') {
    return { block: { type: 'mermaid', source: raw, incomplete }, next: i };
  }
  return {
    block: {
      type: 'code',
      language: info.language,
      filename: info.filename,
      code: raw,
      diff: info.diff,
      incomplete,
    },
    next: i,
  };
}

function consumeBlockquote(lines, start, depth) {
  const raw = [];
  let i = start;
  while (i < lines.length && isBlockquoteLine(lines[i])) {
    raw.push(stripBlockquoteMarker(lines[i]));
    i += 1;
  }
  const marker = parseCalloutMarker(raw[0] ?? '');
  if (marker) {
    const blocks = parseBlocks(raw.slice(1), depth + 1);
    return {
      block: { type: 'callout', kind: marker.kind, title: marker.title, blocks },
      next: i,
    };
  }
  return { block: { type: 'blockquote', blocks: parseBlocks(raw, depth + 1) }, next: i };
}

function consumeMath(lines, start) {
  const trimmed = lines[start].trim();
  const firstClose = trimmed.indexOf('$$', 2);
  if (trimmed.length >= 4 && firstClose === trimmed.length - 2) {
    return {
      block: { type: 'math', text: trimmed.slice(2, -2).trim(), display: true, incomplete: false },
      next: start + 1,
    };
  }
  const parts = [trimmed.slice(2)];
  let i = start + 1;
  let closed = false;
  while (i < lines.length) {
    const t = lines[i].trim();
    if (t.endsWith('$$')) {
      parts.push(t.slice(0, -2));
      closed = true;
      i += 1;
      break;
    }
    parts.push(lines[i]);
    i += 1;
  }
  return {
    block: { type: 'math', text: parts.join('\n').trim(), display: true, incomplete: !closed },
    next: i,
  };
}

function consumeList(lines, start, depth) {
  const first = matchListMarker(lines[start]);
  const baseIndent = first.indent;
  const ordered = first.ordered;
  const startNumber = first.start;
  const items = [];
  let i = start;

  while (i < lines.length) {
    const marker = matchListMarker(lines[i]);
    if (!marker || marker.indent !== baseIndent || marker.ordered !== ordered) break;

    const task = parseTaskRest(marker.rest);
    const childLines = [];
    let j = i + 1;
    let pendingBlanks = 0;
    let nextItemAt = -1;

    while (j < lines.length) {
      const raw = lines[j];
      if (isBlank(raw)) {
        pendingBlanks += 1;
        j += 1;
        continue;
      }
      if (leadingIndentWidth(raw) > baseIndent) {
        for (let b = 0; b < pendingBlanks; b += 1) childLines.push('');
        pendingBlanks = 0;
        childLines.push(stripIndent(raw, marker.prefixWidth));
        j += 1;
        continue;
      }
      const next = matchListMarker(raw);
      if (next && next.indent === baseIndent && next.ordered === ordered) {
        nextItemAt = j; // blank lines before the next item separate list items
      } else {
        // Blank lines before anything else belong to whatever follows the list.
        j -= pendingBlanks;
      }
      break;
    }

    const children = childLines.length > 0 ? parseBlocks(childLines, depth + 1) : [];
    items.push({ text: task.text, checked: task.checked, children });

    if (nextItemAt !== -1) {
      i = nextItemAt;
      continue;
    }
    i = j;
    break;
  }

  const block = { type: 'list', ordered, items };
  if (ordered) block.start = startNumber;
  return { block, next: i };
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------

function parseBlocks(lines, depth) {
  const blocks = [];

  // Safety valve for pathologically nested input (e.g. thousands of `>`): the
  // remaining content degrades to one paragraph rather than recursing further.
  if (depth >= MAX_NESTING_DEPTH) {
    const text = lines
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n');
    if (text) blocks.push({ type: 'paragraph', text });
    return blocks;
  }

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      i += 1;
      continue;
    }

    const fence = matchFenceOpen(line);
    if (fence) {
      const parsed = consumeFence(lines, i, fence);
      blocks.push(parsed.block);
      i = parsed.next;
      continue;
    }

    if (matchDetailsOpen(line)) {
      const parsed = consumeDetails(lines, i, depth);
      blocks.push(parsed.block);
      i = parsed.next;
      continue;
    }

    const heading = matchHeading(line);
    if (heading) {
      blocks.push(heading);
      i += 1;
      continue;
    }

    // Thematic breaks must be recognised before list items (`- - -`).
    if (matchThematicBreak(line)) {
      blocks.push({ type: 'thematicBreak' });
      i += 1;
      continue;
    }

    if (isBlockquoteLine(line)) {
      const parsed = consumeBlockquote(lines, i, depth);
      blocks.push(parsed.block);
      i = parsed.next;
      continue;
    }

    if (isDisplayMathStart(line)) {
      const parsed = consumeMath(lines, i);
      blocks.push(parsed.block);
      i = parsed.next;
      continue;
    }

    const table = matchTableStart(lines, i);
    if (table) {
      blocks.push({
        type: 'table',
        header: table.header,
        alignments: table.alignments,
        rows: table.rows,
        caption: table.caption,
      });
      i = table.next;
      continue;
    }

    const marker = matchListMarker(line);
    if (marker && marker.indent <= 3) {
      const parsed = consumeList(lines, i, depth);
      blocks.push(parsed.block);
      i = parsed.next;
      continue;
    }

    // Paragraph: consecutive lines until a blank line or another block start.
    const paragraphLines = [line.trim()];
    i += 1;
    while (i < lines.length && !startsBlock(lines, i)) {
      paragraphLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push({ type: 'paragraph', text: paragraphLines.join('\n') });
  }

  return blocks;
}
