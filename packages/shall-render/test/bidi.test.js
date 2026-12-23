// Bidi tests: per-container direction/language detection, <bdi> isolation and
// exact preservation of the decoded strings (numbers, punctuation, URLs, code).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  detectDirection,
  detectLanguage,
  directionAttributes,
  escapeWithBidiIsolation,
  renderMarkdownSafe,
} from '../src/index.js';

const CSS = readFileSync(new URL('../src/rich.css', import.meta.url), 'utf8');

const AR_FIRST = 'تم دمج PR #128 في release/v2.4 — نجح 47/50 اختبارًا (94%)، والمتبقي ٣.';
const EN_FIRST = 'DeepSeek خلّص الخطوة ٢ من ٥ في src/app.ts، والتكلفة USD 12.50.';

function decodeText(html) {
  return String(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function textOf(html) {
  // The visible text inside the first block root minus copy/toolbar chrome.
  return decodeText(html);
}

test('EXACT mixed Arabic-first string keeps every character, digit slash percent and punctuation', () => {
  assert.equal(AR_FIRST.length, 70);
  const html = renderMarkdownSafe(AR_FIRST);
  // Direction is detected per paragraph: first strong character is Arabic.
  assert.ok(html.startsWith('<p data-block="paragraph"'));
  assert.ok(html.includes(' dir="rtl" lang="ar">'));
  // The decoded paragraph text is exactly the input string (no reversal, no
  // character substitution, no dropping of bidi punctuation).
  assert.equal(decodeText(html), AR_FIRST);
  // Opposite-direction runs are isolated in <bdi> (logic only — text identical).
  assert.ok(html.includes('<bdi dir="ltr" lang="en">PR #128</bdi>'));
  assert.ok(html.includes('<bdi dir="ltr" lang="en">release/v2.4</bdi>'));
  assert.ok(html.includes('نجح 47/50 اختبارًا (94%)، والمتبقي ٣.'));
  assert.equal((html.match(/<bdi\b/g) ?? []).length, (html.match(/<\/bdi>/g) ?? []).length);
  assert.ok(!/\u202e|\u202d/.test(decodeText(html)), 'no manual bidi control characters injected');
});

test('EXACT mixed English-first string is ltr, keeps the trailing cost and isolates Arabic runs', () => {
  assert.equal(EN_FIRST.length, 62);
  const html = renderMarkdownSafe(EN_FIRST);
  assert.ok(html.includes('data-block="paragraph"'));
  assert.ok(html.includes(' dir="ltr">'));
  assert.equal(decodeText(html), EN_FIRST);
  assert.ok(html.includes('<bdi dir="rtl" lang="ar">خلّص الخطوة ٢ من ٥ في</bdi>'));
  assert.ok(html.includes('<bdi dir="rtl" lang="ar">والتكلفة</bdi>'));
  assert.ok(html.includes('USD 12.50.'));
  assert.ok(html.includes('src/app.ts'));
  // Mixed script => no dominant-language guess on the container.
  assert.ok(!/ dir="ltr" lang=/.test(html.split('>')[0] + '>'));
  assert.equal((html.match(/<bdi\b/g) ?? []).length, (html.match(/<\/bdi>/g) ?? []).length);
});

test('direction and language detection are per heading, paragraph, list item and table cell', () => {
  // Same two strings in four different containers.
  const heading = renderMarkdownSafe(`### ${AR_FIRST}`);
  assert.match(heading, /^<h3 [^>]*dir="rtl" lang="ar">/);
  assert.ok(decodeText(heading) === AR_FIRST);

  const list = renderMarkdownSafe(`- ${AR_FIRST}\n- ${EN_FIRST}`);
  const rows = [...list.matchAll(/<tr class="rich-row"[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => m[1]);
  assert.equal(rows.length, 2);
  assert.ok(rows[0].includes('<td class="rich-col-item" data-label="Item" dir="rtl" lang="ar">'));
  assert.equal(decodeText(rows[0].match(/<div class="rich-cell-value">([\s\S]*?)<\/div>/)[1]), AR_FIRST);
  assert.ok(rows[1].includes('<td class="rich-col-item" data-label="Item" dir="ltr">'));
  assert.equal(decodeText(rows[1].match(/<div class="rich-cell-value">([\s\S]*?)<\/div>/)[1]), EN_FIRST);
  // Original list items are detected independently too.
  const original = list.slice(list.indexOf('data-rich-panel="original"'));
  assert.ok(original.includes('<li class="list-item" dir="rtl" lang="ar">'));
  assert.ok(original.includes('<li class="list-item" dir="ltr">'));
  assert.ok(original.includes(`<span class="list-item-text" dir="rtl" lang="ar">تم دمج`));

  // Authored table cells each carry their own direction and decode exactly.
  const table = renderMarkdownSafe(
    `| Metric | ملاحظة |\n| --- | --- |\n| ${EN_FIRST} | ${AR_FIRST} |`,
  );
  const cells = [...table.matchAll(/<td ([^>]*)>([\s\S]*?)<\/td>/g)];
  assert.equal(cells.length, 2);
  assert.match(cells[0][1], /dir="ltr"/);
  assert.match(cells[1][1], /dir="rtl" lang="ar"/);
  assert.equal(decodeText(cells[0][2].match(/<div class="rich-cell-value">([\s\S]*?)<\/div>/)[1]), EN_FIRST);
  assert.equal(decodeText(cells[1][2].match(/<div class="rich-cell-value">([\s\S]*?)<\/div>/)[1]), AR_FIRST);
  // Cell header gets its own direction too.
  assert.ok(table.includes('<th scope="col" dir="rtl" lang="ar" data-column-index="1">ملاحظة</th>'));
});

test('English with Arabic names isolates names; URLs, inline code and emphasis stay intact', () => {
  const sentence = 'Deploy with أحمد and ليلى before 18:00 UTC.';
  const html = renderMarkdownSafe(sentence);
  assert.ok(html.includes(' dir="ltr" lang="en">'));
  assert.equal(decodeText(html), sentence);
  assert.ok(html.includes('<bdi dir="rtl" lang="ar">أحمد</bdi>'));
  assert.ok(html.includes('<bdi dir="rtl" lang="ar">ليلى</bdi>'));

  const url = 'https://example.com/a/very/long/path?q=test&lang=ar#section-2';
  const urlHtml = renderMarkdownSafe(`راجع ${url} ثم أعد المحاولة.`);
  assert.ok(urlHtml.includes(' dir="rtl" lang="ar">'));
  assert.ok(urlHtml.includes(`<bdi dir="ltr" lang="en">https://example.com/a/very/long/path?q=test&amp;lang=ar#section-2</bdi>`));
  assert.equal(decodeText(urlHtml), `راجع ${url} ثم أعد المحاولة.`);

  const code = renderMarkdownSafe('Use `npm run test` ثم أعد المحاولة.');
  assert.equal(decodeText(code), 'Use npm run test ثم أعد المحاولة.');
  assert.ok(code.includes('<code dir="ltr">npm run test</code>'));
  assert.ok(code.includes('<bdi dir="rtl" lang="ar">ثم أعد المحاولة</bdi>'));
  // Inline code is not wrapped by <bdi>: <code dir=ltr> + CSS unicode-bidi does it.
  assert.ok(!code.includes('<bdi dir="ltr"><code'));
  assert.match(CSS, /\.rich-response code,[\s\S]*?unicode-bidi:\s*isolate;/);

  const link = renderMarkdownSafe(
    'الخطوة 2: [افتح التقرير](https://example.com/release/v2.4/report?year=2026&lang=ar#details) ثم تابع.',
  );
  assert.ok(link.includes('dir="rtl" lang="ar"'));
  assert.ok(link.includes('href="https://example.com/release/v2.4/report?year=2026&amp;lang=ar#details"'));
  assert.ok(link.includes('target="_blank" rel="noopener noreferrer"><bdi>افتح التقرير</bdi></a>'));
  assert.equal(
    decodeText(link),
    'الخطوة 2: افتح التقرير ثم تابع.',
  );
});

test('nested numbering and mixed steps keep order and per-row direction', () => {
  const html = renderMarkdownSafe('1. الخطوة الأولى\n2. Run tests\n   1. npm test');
  const rowNumbers = [...html.matchAll(/data-label="#">([^<]+)<\/th>/g)].map((m) => m[1]);
  assert.deepEqual(rowNumbers, ['1', '2', '2.1']);
  assert.ok(html.includes('data-depth="1"'));
  assert.ok(html.includes('<td class="rich-col-item rich-depth-1" data-label="Step" dir="ltr" lang="en">'));
  assert.ok(html.includes('<td class="rich-col-item" data-label="Step" dir="rtl" lang="ar">'));
  // Numbering cells are always ltr tabular numerals.
  assert.equal((html.match(/class="rich-cell-index rich-col-index"[^>]*dir="ltr"/g) ?? []).length, 3);
});

test('a fenced code block with Arabic mixed content stays byte-for-byte literal and ltr', () => {
  const code = 'const s = "تم دمج PR #128 في release/v2.4";\nconsole.log(s, 47/50);\n';
  const html = renderMarkdownSafe('```js\n' + code + '```');
  assert.ok(html.includes('<pre dir="ltr"><code class="language-js">'));
  assert.ok(html.includes('const s = &quot;تم دمج PR #128 في release/v2.4&quot;;\nconsole.log(s, 47/50);\n'));
  assert.ok(!html.includes('<bdi'));
});

test('direction detection never reverses or rewrites: pure detection helpers', () => {
  assert.equal(detectDirection(AR_FIRST), 'rtl');
  assert.equal(detectDirection(EN_FIRST), 'ltr');
  assert.equal(detectDirection('12345'), 'ltr');
  assert.equal(detectDirection('Hello مرحبا'), 'ltr');
  assert.equal(detectDirection('مرحبا Hello'), 'rtl');
  // Inline code / URLs do not dictate paragraph direction.
  assert.equal(detectDirection('`npm test` ثم أعد المحاولة.'), 'rtl');
  assert.equal(detectDirection('راجع https://example.com/very/long/url ثم تابع'), 'rtl');

  assert.equal(detectLanguage('Hello world'), 'en');
  assert.equal(detectLanguage('مرحبا بالعالم'), 'ar');
  assert.equal(detectLanguage('Hello مرحبا'), null);
  assert.equal(detectLanguage('12345'), null);

  assert.equal(directionAttributes(AR_FIRST), ' dir="rtl" lang="ar"');
  assert.equal(directionAttributes(EN_FIRST), ' dir="ltr"');
  assert.equal(directionAttributes('Hello world'), ' dir="ltr" lang="en"');

  // Isolation only adds markup: the decoded text always equals the source.
  const isolated = escapeWithBidiIsolation(AR_FIRST, 'rtl');
  assert.equal(decodeText(isolated), AR_FIRST);
  assert.equal(decodeText(escapeWithBidiIsolation(EN_FIRST, 'ltr')), EN_FIRST);
  assert.equal(escapeWithBidiIsolation('123 / 45', 'rtl'), '123 / 45');
  assert.ok(isolated.includes('<bdi dir="ltr" lang="en">PR #128</bdi>'));
});

test('styles are logical (no physical text alignment), bidi-isolated and zoom-friendly', () => {
  const rules = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/text-align:\s*(left|right)\b/i.test(rules));
  assert.ok(!/\b(?:padding|margin)-(?:left|right)\b/i.test(rules));
  assert.ok(!/\b(?:left|right):\s*0\b/i.test(rules));
  assert.match(rules, /text-align:\s*(?:start|end);/);
  assert.match(rules, /padding-inline-start:/);
  assert.match(rules, /margin-inline-end:/);
  assert.match(rules, /bdi\s*\{\s*unicode-bidi:\s*isolate;/);
  assert.match(rules, /--rich-line-height-ar:\s*1\.9;/);
  assert.match(rules, /:lang\(ar\)/);
  assert.ok(!/direction:\s*rtl/.test(rules));
});
