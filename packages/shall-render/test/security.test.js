// Security tests: escaping, link allow-listing and XSS payloads in every
// string field that reaches the HTML output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isSafeLinkUrl,
  normalizeLanguage,
  renderBlocksToHtml,
  renderMarkdownSafe,
  sanitizeLinkUrl,
} from '../src/index.js';

test('blocks javascript:, data:, vbscript:, relative and protocol-relative link targets', () => {
  const html = renderMarkdownSafe(
    '[js](javascript:alert(1)) [JS](JaVaScRiPt:alert(1)) [data](data:text/html;base64,PHNjcmlwdD4=) ' +
      '[vb](vbscript:msgbox(1)) [rel](/local/path) [proto](//evil.example) [ent](javascript&#58;alert(1)) ' +
      '[tab](java\tscript:alert(1))',
  );
  assert.ok(!html.includes('<a '), 'no anchor may be produced for a rejected target');
  assert.ok(!html.includes('href='));
  assert.ok(html.includes('js'));
  assert.ok(html.includes('ent'));
  for (const bad of [
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'data:text/html,x',
    'vbscript:msgbox(1)',
    '/relative',
    '//evil.example',
    'ftp://example.com/x',
    'javascript&#58;alert(1)',
    'https://exa mple.com',
    'https://',
    'mailto:',
    'https://example.com\\@evil.example',
  ]) {
    assert.equal(sanitizeLinkUrl(bad), null, `expected reject: ${bad}`);
    assert.equal(isSafeLinkUrl(bad), false);
  }
});

test('allows only http(s) and mailto links with rel and safe target attributes', () => {
  const html = renderMarkdownSafe(
    '[web](https://example.com/a?b=1&c=2 "Example") and [mail](mailto:security@example.com) and [upper](HTTPS://EXAMPLE.COM/x)',
  );
  assert.ok(
    html.includes(
      '<a href="https://example.com/a?b=1&amp;c=2" title="Example" target="_blank" rel="noopener noreferrer"><bdi>web</bdi></a>',
    ),
  );
  assert.ok(html.includes('<a href="mailto:security@example.com" rel="noopener noreferrer"><bdi>mail</bdi></a>'));
  assert.ok(html.includes('<a href="HTTPS://EXAMPLE.COM/x" target="_blank" rel="noopener noreferrer"><bdi>upper</bdi></a>'));
  assert.equal((html.match(/<a /g) ?? []).length, (html.match(/rel="noopener noreferrer"/g) ?? []).length);
  assert.equal(sanitizeLinkUrl('http://example.com'), 'http://example.com');
  assert.equal(sanitizeLinkUrl('mailto:x@y.example'), 'mailto:x@y.example');
});

test('attribute-escapes quotes in allowed href and title values', () => {
  const html = renderMarkdownSafe(
    '[x](https://example.com/"onmouseover="alert(1)) and [t](https://example.com "say \\"hi\\" <img src=x>")',
  );
  assert.ok(
    html.includes(
      '<a href="https://example.com/&quot;onmouseover=&quot;alert(1)" target="_blank" rel="noopener noreferrer"><bdi>x</bdi></a>',
    ),
  );
  assert.ok(html.includes('<a href="https://example.com" title="say &quot;hi&quot; &lt;img src=x&gt;" target="_blank" rel="noopener noreferrer"><bdi>t</bdi></a>'));
  assert.ok(!html.includes('"onmouseover="'));
  assert.ok(!html.includes('<img'));
});

test('escapes raw HTML from paragraphs, headings, callout titles, table cells and list items', () => {
  const html = renderMarkdownSafe(
    '# <img src=x onerror=alert(1)>\n\n<script>alert(2)</script>\n\n' +
      '| <svg onload=alert(3)> | B |\n| --- | --- |\n| <iframe src="javascript:alert(4)"></iframe> | **<b>x</b>** |\n\n' +
      '> [!WARNING] <img src=x onerror=alert(5)>\n> <object data=x>\n\n- <iframe srcdoc="<script>alert(6)</script>">',
  );
  assert.ok(!/<(?:script|img|svg|iframe|object|b)\b/i.test(html));
  assert.ok(html.includes('&lt;script&gt;alert(2)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;svg onload=alert(3)&gt;'));
  assert.ok(html.includes('&lt;iframe src=&quot;javascript:alert(4)&quot;&gt;&lt;/iframe&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(5)&gt;'));
  assert.ok(html.includes('&lt;object data=x&gt;'));
  assert.ok(html.includes('&lt;iframe srcdoc=&quot;&lt;script&gt;alert(6)&lt;/script&gt;&quot;&gt;'));
  assert.ok(html.includes('<strong>&lt;b&gt;x&lt;/b&gt;</strong>'));
});

test('sanitizes code language tokens and escapes code filenames and code content', () => {
  const html = renderMarkdownSafe(
    '```js"><img src=x onerror=alert(1)>\ncode\n```\n\n' +
      '```js filename="<script>alert(1)</script>.js"\nlet a = "<img src=x onerror=alert(2)>";\n```\n\n' +
      '```{x}\nplain\n```',
  );
  assert.ok(!/<(?:script|img|svg)\b/i.test(html));
  assert.ok(html.includes('<code class="language-text">code\n</code>'));
  assert.ok(html.includes('<span class="code-filename" dir="auto">&lt;script&gt;alert(1)&lt;/script&gt;.js</span>'));
  assert.ok(html.includes('<code class="language-js">let a = &quot;&lt;img src=x onerror=alert(2)&gt;&quot;;\n</code>'));
  const languageClasses = [...html.matchAll(/class="language-([^"]*)"/g)].map((match) => match[1]);
  assert.ok(languageClasses.length >= 3);
  for (const token of languageClasses) assert.match(token, /^[a-z0-9][a-z0-9_+#.-]{0,31}$/);
  assert.equal(normalizeLanguage('js"><img src=x>'), '');
  assert.equal(normalizeLanguage('  JavaScript '), 'javascript');
  assert.equal(normalizeLanguage('c++'), 'c++');

  const manual = renderBlocksToHtml([
    {
      type: 'code',
      language: 'js onmouseover=alert(1)',
      filename: '"><img src=x onerror=alert(2)>',
      code: '<script>alert(3)</script>',
    },
  ]);
  assert.ok(!manual.includes('<img'));
  assert.ok(!manual.includes('<script'));
  assert.ok(manual.includes('data-language="text"'));
  assert.ok(manual.includes('<code class="language-text">&lt;script&gt;alert(3)&lt;/script&gt;</code>'));
  assert.ok(manual.includes('<span class="code-filename" dir="auto">&quot;&gt;&lt;img src=x onerror=alert(2)&gt;</span>'));
});

test('escapes table cells/captions and rejects invalid manual table alignment and cell values', () => {
  const html = renderMarkdownSafe(
    'Table: <img src=x onerror=alert(1)>\n' +
      '| <script>alert(2)</script> | B |\n| --- | ---: |\n' +
      '| <svg onload=alert(3)> | `<img src=x>` |\n\n' +
      '| X |\n| --- |\n| [evil](javascript:alert(9)) |',
  );
  assert.ok(!/<(?:script|img|svg)\b/i.test(html));
  assert.ok(html.includes('<caption dir="ltr">&lt;img src=x onerror=alert(1)&gt;</caption>'));
  assert.ok(html.includes('&lt;script&gt;alert(2)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;svg onload=alert(3)&gt;'));
  assert.ok(html.includes('<code dir="ltr">&lt;img src=x&gt;</code>'));
  assert.ok(!html.includes('<a '));
  assert.ok(html.includes('evil'));

  assert.throws(
    () =>
      renderBlocksToHtml([
        { type: 'table', header: ['A'], alignments: ['center" onmouseover="alert(1)'], rows: [] },
      ]),
    (error) => error.name === 'MessageBlockError' && error.code === 'invalid_table_alignment',
  );
  assert.throws(
    () => renderBlocksToHtml([{ type: 'table', header: ['A'], rows: [[{ html: '<img>' }]] }]),
    (error) => error.code === 'invalid_block',
  );
});

test('never interprets rawHtml blocks and double-escapes literal HTML entities in Markdown text', () => {
  const raw = renderBlocksToHtml([
    { type: 'rawHtml', html: '<script>alert(1)</script><img src=x onerror=alert(2)>' },
  ]);
  assert.ok(!/<(?:script|img)\b/i.test(raw));
  assert.ok(raw.includes('&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=alert(2)&gt;'));
  assert.ok(raw.includes('data-renderer="escaped"'));

  const entities = renderMarkdownSafe('Entities: &lt;script&gt; &amp; &#60;img&#62;');
  assert.ok(!entities.includes('<script>'));
  assert.ok(!entities.includes('<img'));
  assert.ok(entities.includes('&amp;lt;script&amp;gt; &amp;amp; &amp;#60;img&amp;#62;'));
});

test('keeps nested link syntax inert and only emits allow-listed hrefs', () => {
  const html = renderMarkdownSafe(
    '[[click](javascript:alert(1))](https://example.com) [https://example.com](javascript:alert(2)) ' +
      '<https://example.com/auto> [ok](https://example.com/ok)',
  );
  const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
  assert.deepEqual(hrefs, ['https://example.com', 'https://example.com/ok']);
  assert.equal((html.match(/<a /g) ?? []).length, 2);
  assert.equal((html.match(/rel="noopener noreferrer"/g) ?? []).length, 2);
  assert.ok(html.includes('&lt;https://example.com/auto&gt;'));
});
