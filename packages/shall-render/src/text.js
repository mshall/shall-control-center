// Direction / language detection and bidi isolation helpers.
//
// Nothing here rewrites, reverses or transliterates text. Direction is only
// used to choose `dir`/`lang` attributes and to wrap opposite-direction runs in
// `<bdi>` so the Unicode Bidi Algorithm (plus logical CSS) lays them out. The
// decoded text content of every rendered block stays identical to the source.

const RTL_CHAR_RE = /[\u0590-\u05FF\u0600-\u06FF\u0700-\u074F\u0750-\u077F\u0780-\u07BF\u07C0-\u07FF\u0800-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/u;
const LETTER_RE = /\p{L}/u;
const ARABIC_LETTER_RE = /[\u0620-\u064A\u066E-\u06D3\u06D5\u06E5-\u06E6\u06EE-\u06EF\u06FA-\u06FC\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/u;
const HEBREW_LETTER_RE = /[\u0590-\u05FF\uFB1D-\uFB4F]/u;
const LATIN_LETTER_RE = /[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]/u;

function isStrongRtl(ch) {
  return LETTER_RE.test(ch) && RTL_CHAR_RE.test(ch);
}

/**
 * Remove inline/block Markdown syntax noise that would distort first-strong
 * detection (code spans, link targets, escapes, raw-HTML-looking tags).
 * The result is used for detection only; it is never rendered.
 */
export function stripMarkdownForDirection(text) {
  let value = String(text ?? '');
  // Code spans (`code`) and fenced-looking runs: their content is LTR data and
  // must not decide the author's paragraph direction.
  value = value.replace(/`+[^`]*`+/g, ' ');
  // Inline links keep only their visible label; bare URLs are neutral data.
  value = value.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1');
  value = value.replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ');
  // Footnote/citation markers.
  value = value.replace(/\[\^[^\]\s]+\]/g, ' ');
  // Raw-HTML-looking tags stay literal text, but should not count as author prose.
  value = value.replace(/<[^>\n]{1,200}>/g, ' ');
  // Backslash escapes expose the escaped punctuation.
  value = value.replace(/\\([!-/:-@[\]^_`{|}~])/g, '$1');
  // Heading / blockquote / emphasis / list markers are not strong characters.
  value = value.replace(/[*_~#>`]/g, ' ');
  return value;
}

/** First strong character direction (Unicode P2/P3); defaults to ltr. */
export function detectDirection(text) {
  const value = stripMarkdownForDirection(text);
  for (const ch of value) {
    if (isStrongRtl(ch)) return 'rtl';
    if (LETTER_RE.test(ch)) return 'ltr';
  }
  return 'ltr';
}

/**
 * Best-effort primary language from script counts. Returns `ar`, `he`, `en`
 * when one script clearly dominates, otherwise null (leave `lang` unset).
 */
export function detectLanguage(text) {
  const value = stripMarkdownForDirection(text);
  let arabic = 0;
  let hebrew = 0;
  let latin = 0;
  for (const ch of value) {
    if (ARABIC_LETTER_RE.test(ch)) arabic += 1;
    else if (HEBREW_LETTER_RE.test(ch)) hebrew += 1;
    else if (LATIN_LETTER_RE.test(ch)) latin += 1;
  }
  if (arabic === 0 && hebrew === 0 && latin === 0) return null;
  if (arabic >= latin * 1.5 && arabic >= hebrew) return 'ar';
  if (hebrew >= latin * 1.5 && hebrew > arabic) return 'he';
  if (latin >= arabic * 1.5 && latin >= hebrew) return 'en';
  return null;
}

/**
 * Compute the ` dir="…" [lang="…"]` attribute suffix for a text container from
 * its own source text. Direction is always emitted; language only when a
 * script clearly dominates.
 */
export function directionAttributes(text) {
  const direction = detectDirection(text);
  const language = detectLanguage(text);
  return ` dir="${direction}"${language ? ` lang="${language}"` : ''}`;
}

function classifyChar(ch) {
  if (isStrongRtl(ch)) return 'rtl';
  if (LETTER_RE.test(ch)) return 'ltr';
  return null;
}

function runLanguage(run) {
  let arabic = 0;
  let hebrew = 0;
  let latin = 0;
  for (const ch of run) {
    if (ARABIC_LETTER_RE.test(ch)) arabic += 1;
    else if (HEBREW_LETTER_RE.test(ch)) hebrew += 1;
    else if (LATIN_LETTER_RE.test(ch)) latin += 1;
  }
  if (arabic > 0 && arabic >= hebrew && arabic >= latin) return 'ar';
  if (hebrew > 0 && hebrew > arabic && hebrew >= latin) return 'he';
  if (latin > 0) return 'en';
  return null;
}

/**
 * Escape literal text and wrap runs whose strong direction opposes the
 * paragraph direction in `<bdi dir="…" [lang="…"]>…</bdi>`. The concatenated
 * decoded text is byte-for-byte the input text: only markup is added.
 */
export function escapeWithBidiIsolation(text, baseDirection) {
  const source = String(text ?? '');
  if (baseDirection !== 'rtl' && baseDirection !== 'ltr') return escapeHtmlText(source);
  const opposite = baseDirection === 'rtl' ? 'ltr' : 'rtl';
  let out = '';
  let plain = '';
  const flushPlain = () => {
    if (plain) {
      out += escapeHtmlText(plain);
      plain = '';
    }
  };
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (classifyChar(ch) !== opposite) {
      plain += ch;
      i += 1;
      continue;
    }
    // Begin an opposite-direction run. It continues through neutral
    // characters (digits, version dots, URL punctuation) until the next
    // base-direction strong character, so things like `release/v2.4` and
    // long URLs stay in one isolated unit. Trailing whitespace/sentence
    // punctuation is left with the base paragraph.
    let j = i;
    while (j < source.length && classifyChar(source[j]) !== baseDirection) j += 1;
    let end = j;
    while (end > i && /[\s.,;:!?،؛…—–]/.test(source[end - 1])) end -= 1;
    if (end === i) end = j;
    const run = source.slice(i, end);
    flushPlain();
    const language = runLanguage(run);
    out += `<bdi dir="${opposite}"${language ? ` lang="${language}"` : ''}>${escapeHtmlText(run)}</bdi>`;
    i = end;
  }
  flushPlain();
  return out;
}

// Local copy avoids importing escape.js from text.js (escape.js stays the only
// owner of the HTML escaping table for the rest of the package).
const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function escapeHtmlText(value) {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

/**
 * Plain text approximation of an inline-Markdown cell/column label. Used for
 * `data-label` (mobile stacked rows) and accessible copy labels. Never used
 * for visible content.
 */
export function inlinePlainText(text) {
  let value = String(text ?? '');
  value = value.replace(/`+([\s\S]*?)`+/g, '$1');
  value = value.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1');
  value = value.replace(/\[\^[^\]\s]+\]/g, '');
  value = value.replace(/(\*\*\*|\*\*|__|\*|_|~~)/g, '');
  value = value.replace(/\\([!-/:-@[\]^_`{|}~])/g, '$1');
  value = value.replace(/\s*\n\s*/g, ' ');
  return value.trim();
}
