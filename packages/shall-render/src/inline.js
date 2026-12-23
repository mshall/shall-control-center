// Inline Markdown subset renderer.
//
// Security model: this parser never emits caller-supplied HTML. Literal text is
// buffered and passed through `escapeHtml`; the only tags in the output are the
// fixed tags constructed below. Link targets pass an allow-list before they
// become an `href` and are attribute-escaped afterwards.

import { escapeHtml, sanitizeLinkUrl } from './escape.js';
import { escapeWithBidiIsolation } from './text.js';

const MAX_INLINE_DEPTH = 12;
const ASCII_PUNCT_RE = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]$/;

function isWhitespace(ch) {
  return ch === undefined || ch === '' || /\s/.test(ch);
}

/**
 * Render one line-level inline Markdown string to safe HTML.
 *
 * Optional second argument:
 *   - direction: 'rtl' | 'ltr' — wrap opposite-direction literal runs and link
 *     labels in `<bdi>` so the Unicode Bidi Algorithm lays them out without
 *     changing/copying any characters.
 *   - citations: { [id]: ordinal } — resolve `[^id]` footnote references to
 *     links pointing at the rendered citations block.
 */
export function renderInlineMarkdown(text, options = {}) {
  if (typeof text !== 'string') throw new TypeError('renderInlineMarkdown expects a string');
  const direction =
    options && (options.direction === 'rtl' || options.direction === 'ltr') ? options.direction : null;
  const citations =
    options && options.citations && typeof options.citations === 'object' ? options.citations : null;
  return renderInline(text, { allowLinks: true, direction, citations }, 0);
}

function renderInline(s, opts, depth) {
  if (depth > MAX_INLINE_DEPTH) return escapeHtml(s);

  let out = '';
  let buf = '';
  const flush = () => {
    if (buf) {
      out += opts.direction ? escapeWithBidiIsolation(buf, opts.direction) : escapeHtml(buf);
      buf = '';
    }
  };

  let i = 0;
  while (i < s.length) {
    const ch = s[i];

    // Backslash escapes ASCII punctuation; a backslash before a newline is a
    // hard break; everything else keeps the backslash literally.
    if (ch === '\\') {
      const next = s[i + 1];
      if (next === '\n') {
        flush();
        out += '<br />\n';
        i += 2;
        continue;
      }
      if (next !== undefined && ASCII_PUNCT_RE.test(next)) {
        buf += next;
        i += 2;
        continue;
      }
      buf += '\\';
      i += 1;
      continue;
    }

    // Every single newline inside a text container is a hard break for chat
    // typography (soft-break Markdown would collapse the author's line layout).
    if (ch === '\n') {
      flush();
      out += '<br />\n';
      i += 1;
      continue;
    }

    // Code spans: a run of N backticks closes only at the next exact run of N.
    if (ch === '`') {
      let n = 1;
      while (s[i + n] === '`') n += 1;
      const close = findBacktickClose(s, i + n, n);
      if (close !== -1) {
        flush();
        let code = s.slice(i + n, close).replace(/\n/g, ' ');
        if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)) {
          code = code.slice(1, -1);
        }
        out += `<code dir="ltr">${escapeHtml(code)}</code>`;
        i = close + n;
        continue;
      }
      buf += '`'.repeat(n);
      i += n;
      continue;
    }

    // Inline math: $...$ with no leading/trailing whitespace in the content and
    // no digit immediately after the closing dollar. Rendering is deferred; the
    // escaped source is the placeholder.
    if (ch === '$') {
      if (s[i + 1] !== '$' && s[i - 1] !== '$') {
        const close = findInlineMathClose(s, i);
        if (close !== -1) {
          flush();
          const content = s.slice(i + 1, close);
          out += `<code class="math math-inline" data-renderer="deferred" dir="ltr">${escapeHtml(content)}</code>`;
          i = close + 1;
          continue;
        }
      }
      buf += ch;
      i += 1;
      continue;
    }

    // Footnote/citation references: only when the caller supplied a citation
    // map containing this id; otherwise the text stays literal as before.
    if (ch === '[' && opts.citations && s[i + 1] === '^') {
      const marker = /^\[\^([^\]\s]+)\]/.exec(s.slice(i));
      if (marker) {
        const ordinal = opts.citations[marker[1]];
        if (Number.isInteger(ordinal)) {
          flush();
          out += `<sup class="citation-ref"><a href="#cite-${ordinal}" role="doc-noteref" aria-label="Citation ${ordinal}">[${ordinal}]</a></sup>`;
          i += marker[0].length;
          continue;
        }
      }
    }

    // Explicit inline links only. Autolinks and reference links are not part
    // of the supported subset. Nested links are disabled via `allowLinks`.
    if (ch === '[' && opts.allowLinks) {
      const link = parseLinkAt(s, i);
      if (link) {
        flush();
        const label = renderInline(link.label, { ...opts, allowLinks: false, direction: null }, depth + 1);
        const labelHtml = opts.direction ? `<bdi>${label}</bdi>` : label;
        const href = sanitizeLinkUrl(link.url);
        if (href) {
          const title = link.title ? ` title="${escapeHtml(link.title)}"` : '';
          const target = /^https?:/i.test(href) ? ' target="_blank"' : '';
          out += `<a href="${escapeHtml(href)}"${title}${target} rel="noopener noreferrer">${labelHtml}</a>`;
        } else {
          // Rejected targets keep the visible label but lose the link entirely.
          out += labelHtml;
        }
        i = link.end;
        continue;
      }
      buf += ch;
      i += 1;
      continue;
    }

    if (ch === '*' || ch === '_' || ch === '~') {
      const emphasis = tryEmphasis(s, i, opts, depth);
      if (emphasis) {
        flush();
        out += emphasis.html;
        i = emphasis.end;
        continue;
      }
      buf += ch;
      i += 1;
      continue;
    }

    buf += ch;
    i += 1;
  }

  flush();
  return out;
}

function findBacktickClose(s, from, runLen) {
  let i = from;
  while (i < s.length) {
    if (s[i] === '`') {
      let n = 1;
      while (s[i + n] === '`') n += 1;
      if (n === runLen) return i;
      i += n;
    } else {
      i += 1;
    }
  }
  return -1;
}

function skipCodeSpan(s, i) {
  let n = 1;
  while (s[i + n] === '`') n += 1;
  const close = findBacktickClose(s, i + n, n);
  return close === -1 ? i + n : close + n;
}

function findInlineMathClose(s, i) {
  const first = s[i + 1];
  if (first === undefined || first === '$' || isWhitespace(first)) return -1;
  let j = i + 2;
  while (j < s.length) {
    const c = s[j];
    if (c === '\n') return -1;
    if (c === '\\') {
      j += 2;
      continue;
    }
    if (c === '$') {
      const prev = s[j - 1];
      const next = s[j + 1];
      // Candidate closing delimiter is the nearest unescaped dollar. If it
      // fails the whitespace/digit rules there is no inline math at this
      // opener (this keeps "$5 and $10" literal instead of spanning to a
      // later formula).
      if (!isWhitespace(prev) && !(next !== undefined && /[0-9]/.test(next))) return j;
      return -1;
    }
    j += 1;
  }
  return -1;
}

// Locate a closing emphasis run. Code spans and backslash escapes are skipped.
// Single-character emphasis only closes at a single-character run so that
// `*italic **bold** end*` and `**bold *italic* end**` nest correctly.
function findClosingRun(s, from, ch, minLen) {
  let j = from;
  while (j < s.length) {
    if (s[j] === '\\') {
      j += 2;
      continue;
    }
    if (s[j] === '`') {
      j = skipCodeSpan(s, j);
      continue;
    }
    if (s[j] === ch) {
      let n = 1;
      while (s[j + n] === ch) n += 1;
      const runOk = minLen === 1 ? n === 1 : n >= minLen;
      if (runOk && !isWhitespace(s[j - 1])) {
        if (ch === '_' && j + n < s.length && /[A-Za-z0-9]/.test(s[j + n])) {
          j += n;
          continue;
        }
        return j;
      }
      j += n;
      continue;
    }
    j += 1;
  }
  return -1;
}

function tryEmphasis(s, i, opts, depth) {
  const ch = s[i];

  // Strikethrough: ~~text~~ (GFM). A single tilde is always literal.
  if (ch === '~') {
    if (s[i + 1] !== '~' || s[i + 2] === '~' || isWhitespace(s[i + 2])) return null;
    const close = findClosingRun(s, i + 2, '~', 2);
    if (close === -1 || close === i + 2) return null;
    const inner = renderInline(s.slice(i + 2, close), opts, depth + 1);
    return { html: `<del>${inner}</del>`, end: close + 2 };
  }

  let run = 1;
  while (s[i + run] === ch) run += 1;
  if (run > 3) return null;
  if (isWhitespace(s[i + run])) return null;
  if (ch === '_') {
    const prev = i > 0 ? s[i - 1] : undefined;
    if (prev !== undefined && /[A-Za-z0-9]/.test(prev)) return null;
  }

  const closing = findClosingRun(s, i + run, ch, run);
  if (closing === -1) return null;
  const innerRaw = s.slice(i + run, closing);
  if (innerRaw.length === 0) return null;

  const inner = renderInline(innerRaw, opts, depth + 1);
  if (run === 3) return { html: `<strong><em>${inner}</em></strong>`, end: closing + 3 };
  if (run === 2) return { html: `<strong>${inner}</strong>`, end: closing + 2 };
  return { html: `<em>${inner}</em>`, end: closing + 1 };
}

function findClosingBracket(s, openIdx) {
  let depth = 1;
  let i = openIdx + 1;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') {
      i = skipCodeSpan(s, i);
      continue;
    }
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

// Parse `[label](destination "optional title")` starting at `start`.
// Returns null when the construct is not a well-formed inline link, in which
// case the caller emits the original characters as literal text.
function parseLinkAt(s, start) {
  const close = findClosingBracket(s, start);
  if (close === -1 || s[close + 1] !== '(') return null;
  const label = s.slice(start + 1, close);
  if (label.length === 0) return null;

  let i = close + 2;
  while (i < s.length && /\s/.test(s[i])) i += 1;

  let url = '';
  if (s[i] === '<') {
    let j = i + 1;
    let tmp = '';
    while (j < s.length && s[j] !== '>' && s[j] !== '\n') {
      if (s[j] === '\\' && j + 1 < s.length) {
        tmp += s[j + 1];
        j += 2;
        continue;
      }
      tmp += s[j];
      j += 1;
    }
    if (s[j] !== '>') return null;
    url = tmp;
    i = j + 1;
  } else {
    let j = i;
    let parens = 0;
    let tmp = '';
    while (j < s.length) {
      const c = s[j];
      if (c === '\\' && j + 1 < s.length) {
        tmp += s[j + 1];
        j += 2;
        continue;
      }
      if (c === '(') {
        parens += 1;
        tmp += c;
        j += 1;
        continue;
      }
      if (c === ')') {
        if (parens === 0) break;
        parens -= 1;
        tmp += c;
        j += 1;
        continue;
      }
      if (/\s/.test(c)) break;
      tmp += c;
      j += 1;
    }
    url = tmp;
    i = j;
  }

  const wsStart = i;
  while (i < s.length && /\s/.test(s[i])) i += 1;
  let title = null;
  if (i > wsStart && (s[i] === '"' || s[i] === "'" || s[i] === '(')) {
    const opener = s[i];
    const closer = opener === '(' ? ')' : opener;
    let j = i + 1;
    let tmp = '';
    let closed = false;
    while (j < s.length) {
      const c = s[j];
      if (c === '\\' && j + 1 < s.length) {
        tmp += s[j + 1];
        j += 2;
        continue;
      }
      if (c === closer) {
        closed = true;
        break;
      }
      if (c === '\n') return null;
      tmp += c;
      j += 1;
    }
    if (!closed) return null;
    title = tmp.trim();
    i = j + 1;
    while (i < s.length && /\s/.test(s[i])) i += 1;
  }

  if (s[i] !== ')') return null;
  return { label, url: url.trim(), title: title === null ? null : title, end: i + 1 };
}
