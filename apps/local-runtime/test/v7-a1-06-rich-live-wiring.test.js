// V7-A1-06 (SW-586) — keychain-free static + pure tests for the rich-response
// live wiring. No browser, no server process, no Keychain/SecureStore: an
// in-memory SQLite runtime answers the static routes via app.request only.
//
// Run targeted (never root `npm test`):
//   node --test apps/local-runtime/test/v7-a1-06-rich-live-wiring.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  renderRichResponse,
} from '@shall/shall-render';
import { createApp } from '../src/app.js';
import {
  richMessagePrefix, richStableHash, renderRichMessageOutput, richMessageMarkdown,
  richMarkdownFilename, richChatKey, selectionIntersects, richFocusKey, richBlockId, richStabilizeBlockIds,
  captureRichFocus, restoreRichFocus,
} from '../src/richResponses.js';
import {
  registerRichResponseRoutes, RICH_RENDER_MODULE_FILES, RICH_RESPONSE_STATIC_PATHS, renderPromptOutputHtml,
} from '../src/richResponseRoutes.js';

const CLIENT = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const STYLE = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const APP = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const HELP = readFileSync(new URL('../../../docs/help/shall-help.v1.json', import.meta.url), 'utf8');
const RICH_CSS_PATH = fileURLToPath(new URL('../../../packages/shall-render/src/rich.css', import.meta.url));
const RICH_CSS = readFileSync(RICH_CSS_PATH, 'utf8');
const PREFIX_RE = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;

test('SW-586 helper: per-message prefix is valid, deterministic, unique and namespaced', () => {
  assert.match(richMessagePrefix('prompt-abc'), PREFIX_RE);
  assert.equal(richMessagePrefix('prompt-abc'), richMessagePrefix('prompt-abc'), 'same id -> same prefix (reload/restart stable)');
  assert.notEqual(richMessagePrefix('prompt-abc'), richMessagePrefix('prompt-abd'), 'different ids differ');

  // ids that collapse to the same sanitized slug must still get different prefixes
  // (the hash covers the full raw id, so their block ids and stored prefs differ).
  const odd = ['run/1', 'run?1', 'run#1', 'run 1', 'run:1', 'run-1', 'run_1'];
  const prefixes = odd.map(richMessagePrefix);
  assert.equal(new Set(prefixes).size, prefixes.length, `all prefixes unique: ${prefixes.join(', ')}`);
  for (const p of prefixes) assert.match(p, PREFIX_RE);

  for (const raw of ['', '---', 'id with a very very very very very long name that goes on and on', 'معرف-عربي-١٢٣', 'a'.repeat(500), '0-9-numeric-start']) {
    const p = richMessagePrefix(raw);
    assert.match(p, PREFIX_RE, `valid prefix for ${JSON.stringify(raw.slice(0, 20))}: ${p}`);
    assert.ok(p.length <= 48);
    assert.equal(p, richMessagePrefix(raw));
  }
  assert.equal(typeof richStableHash('x'), 'number');
  assert.ok(richStableHash('x') >= 0);
});

test('SW-586 helper: one message renders through the real renderRichResponse with its prefix and remembered view', () => {
  const markdown = '## Readout\n\n- one\n- two\n\n| A | B |\n| --- | ---: |\n| 1 | 2 |';
  const message = { id: 'mid-123', output_text: markdown, output_html: '<p>server</p>' };
  const html = renderRichMessageOutput(message, { renderRichResponse });
  assert.ok(typeof html === 'string' && html.length > 0);
  const prefix = richMessagePrefix('mid-123');
  const rawRender = renderRichResponse(markdown, { blockIdPrefix: prefix });
  const expected = richStabilizeBlockIds(rawRender, prefix).html;
  assert.equal(html, expected, 'the client path is the real renderer, not the server output_html');
  assert.ok(html.includes(`data-block-id="${richBlockId(prefix, 0)}"`), 'block ids are message-ordinal (stable while streaming)');

  const ids = richStabilizeBlockIds(rawRender, prefix).blockIds.map((b) => b.id);
  assert.ok(ids.every((id) => id.startsWith(richMessagePrefix('mid-123') + '-')), 'every block id is namespaced by the message prefix');
  assert.ok(html.includes('data-rich-list-view="table"'), 'lists render as tables by default');
  assert.ok(html.includes('class="message-table"'), 'derived table is present');
  assert.ok(html.includes('data-rich-view-button="original"'), 'Table/Original control is emitted');
  assert.ok(html.includes('rich-block-toolbar'), 'toolbar stays unstyled until the CSS loads');

  // Remembered Original view (from createViewPreferences().snapshot() shape).
  const listId = ids[1];
  const original = renderRichMessageOutput(message, {
    renderRichResponse, viewPreferences: { defaultView: 'table', blocks: { [listId]: 'original' } },
  });
  assert.ok(original.includes('data-rich-list-view="original"'));
  assert.ok(original.includes(`data-block-id="${listId}"`));

  // A pre-fix preference keyed by the renderer's content-hash id still works.
  const hashListId = rawRender.blockIds[1].id;
  const legacy = renderRichMessageOutput(message, {
    renderRichResponse, viewPreferences: { defaultView: 'table', blocks: { [hashListId]: 'original' } },
  });
  assert.ok(legacy.includes('data-rich-list-view="original"'), 'legacy content-hash preference is honoured');

  // Another message with identical content gets different block ids.
  const other = renderRichMessageOutput({ ...message, id: 'mid-456' }, { renderRichResponse });
  for (const id of ids) assert.ok(!other.includes(`id="${id}"`), 'identical content in another message never shares DOM ids');
});

test('SW-586 helper: fallbacks never throw, never lose the safe server HTML, and copy/export keep exact Markdown', () => {
  const message = { id: 'm1', output_text: '**hello** & <script>alert(1)</script>', output_html: '<p>server safe</p>' };
  const noRenderer = renderRichMessageOutput(message, {});
  assert.equal(noRenderer, '<p>server safe</p>', 'without the browser renderer the server-safe HTML is used');

  const broken = renderRichMessageOutput(message, { renderRichResponse: () => { throw new Error('boom'); } });
  assert.equal(broken, '<p>server safe</p>', 'renderer failure falls back to the server HTML');

  assert.equal(renderRichMessageOutput({ id: 'x', output_text: '', output_html: '<p>s</p>' }, { renderRichResponse }), '<p>s</p>');
  assert.equal(renderRichMessageOutput({ id: 'x' }, { renderRichResponse }), null);
  assert.equal(renderRichMessageOutput(null, { renderRichResponse }), null);

  assert.equal(richMessageMarkdown(message), message.output_text, 'copy/export uses output_text byte-for-byte');
  assert.equal(richMessageMarkdown({ output_text: '  a\r\nb  ' }), '  a\r\nb  ');
  assert.equal(richMessageMarkdown({ output_html: '<p>x</p>' }), '');

  assert.equal(richMarkdownFilename('Release readout', 'm1'), 'Release-readout.md');
  assert.equal(richMarkdownFilename('', 'm1'), 'shall-response-m1.md');
  assert.equal(richMarkdownFilename('already.md', 'm1'), 'already.md');
  const unsafe = richMarkdownFilename('../../etc/passwd', 'm1');
  assert.ok(!unsafe.includes('/') && !unsafe.includes('\\') && unsafe.endsWith('.md'), `no path separators in ${unsafe}`);
  assert.ok(!richMarkdownFilename('X\nY', 'm1').includes('\n'));

  assert.equal(richChatKey('p1', 'c1'), 'p1|c1');
  assert.equal(richChatKey(null, undefined), '|');
  assert.equal(selectionIntersects(null), false, 'safe without a DOM');
  assert.equal(richFocusKey(null), null);
  assert.equal(captureRichFocus(null), null);
  assert.equal(restoreRichFocus(null, null), false);
});

test('SW-586 static serving: rich.css + the real renderer ESM + helper are served as browser assets', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  try {
    const css = await runtime.app.request('/v3/rich.css');
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type') || '', /text\/css/);
    assert.equal(await css.text(), RICH_CSS, 'served CSS is the package source byte-for-byte');
    assert.ok(RICH_CSS.includes('.rich-block-toolbar') && RICH_CSS.includes('@media (max-width: 680px)') && RICH_CSS.includes('prefers-reduced-motion'));

    const helper = await runtime.app.request('/v3/richResponses.js');
    assert.equal(helper.status, 200);
    assert.match(helper.headers.get('content-type') || '', /text\/javascript/);
    const helperSource = await helper.text();
    assert.ok(helperSource.includes('export function richMessagePrefix'));

    assert.deepEqual([...RICH_RENDER_MODULE_FILES].sort(), ['escape.js', 'ids.js', 'index.js', 'inline.js', 'list-table.js', 'parse.js', 'preferences.js', 'render.js', 'schema.js', 'text.js']);
    let indexSource = '';
    for (const name of RICH_RENDER_MODULE_FILES) {
      const res = await runtime.app.request(`/v3/render/${name}`);
      assert.equal(res.status, 200, `/v3/render/${name} is served`);
      assert.match(res.headers.get('content-type') || '', /text\/javascript/);
      const body = await res.text();
      if (name === 'index.js') indexSource = body;
    }
    assert.ok(indexSource.includes('renderRichResponse') && indexSource.includes('createRichController'));
    assert.equal((await runtime.app.request('/v3/render/not-allowed.js')).status, 404, 'no arbitrary file reads');
    assert.equal((await runtime.app.request('/v3/render/..%2Fapp.js')).status, 404);

    assert.equal(RICH_RESPONSE_STATIC_PATHS.filter((p) => p.startsWith('/v3/render/')).length, 10);

    const fallback = renderPromptOutputHtml({ id: 'pr_server_1', output_text: '- one\n- two' });
    assert.ok(fallback.includes(richMessagePrefix('pr_server_1') + '-b1'), 'server pre-render uses the same stable ordinal ids');
    assert.equal(renderPromptOutputHtml({ id: 'x', output_text: '' }), null);
  } finally { runtime.db.close(); }
});

test('SW-586 wiring contract: client imports the real renderer, prefixes per message, serves CSS, wires controllers/incremental/copy', () => {
  assert.ok(CLIENT.includes("from '/v3/render/index.js'"), 'client imports the served real renderer');
  for (const name of ['renderRichResponse', 'createViewPreferences', 'createRichController']) {
    assert.ok(CLIENT.includes(name), `client uses ${name}`);
  }
  assert.ok(CLIENT.includes("from './richResponses.js'"));
  assert.ok(CLIENT.includes('ensureRichStylesheet') && CLIENT.includes("link.href = '/v3/rich.css'"), 'rich.css is linked after host styles at runtime');
  assert.ok(CLIENT.includes('richMessageOutputHtml'), 'every message renders via the rich helper');
  assert.ok(CLIENT.includes('richMessagePrefix(m.id)') || CLIENT.includes('richMessagePrefix(message.id)'), 'per-message prefix');
  assert.ok(CLIENT.includes('data-rich-output=') && CLIENT.includes('data-rich-prefix='), 'stable per-message output container');
  assert.ok(CLIENT.includes('createRichController(node'), 'one delegated controller per message output');
  assert.ok(CLIENT.includes('preferences: richPreferences()') && CLIENT.includes('createViewPreferences(storage)'), 'preferences persist via localStorage');
  assert.ok(CLIENT.includes('data-copy-markdown=') && CLIENT.includes('data-export-markdown='), 'copy/export original Markdown controls');
  assert.ok(CLIENT.includes('richChatMemo') && CLIENT.includes('richPatchChat') && CLIENT.includes('richChatPendingRefresh'), 'incremental/memoised transcript patch + deferred selection-safe refresh');
  assert.ok(CLIENT.includes("if (forceBottom || nearBottom) el.scrollTop = el.scrollHeight;"), 'scroll behaviour: only follow when near the bottom');
  assert.ok(CLIENT.includes('if (forceBottom || nearBottom) el.scrollTop = el.scrollHeight;\n        else setTranscriptScroll(el, scrollBefore);'), 'scrolled-up readers keep their scroll offset');
  // SW-596 (W594-F2): the plain scrollTop restore was replaced by the instant
  // `setTranscriptScroll` helper because `.view { scroll-behavior: smooth }`
  // animated it and a streaming poll could freeze the offset a few pixels off.
  assert.ok(CLIENT.includes('function setTranscriptScroll(el, top) {')
    && CLIENT.includes("el.scrollTo({ top: y, behavior: 'instant' })"),
    'SW-596 scroll restore bypasses smooth scrolling');
  assert.equal(CLIENT.split('else setTranscriptScroll(el, scrollBefore);').length - 1, 2,
    'both the incremental patch and the full rebuild restore the scrolled-up offset through setTranscriptScroll');
  assert.ok(CLIENT.includes('output = `<div dir="auto" class="rich-response">${m.output_html || esc(m.output_text)}</div>`;'), 'legacy VM fallback output is preserved verbatim');
  assert.ok(CLIENT.includes('selectionIntersects(out)'), 'streaming snapshot replacement defers while a selection intersects it');
  assert.ok(CLIENT.includes('document.addEventListener(\'selectionchange\''), 'deferred snapshot applies when the selection collapses');
  assert.ok(CLIENT.includes('cache-control') === false, 'client declares no server cache');
  assert.ok(!/new Function\(|eval\(/.test(CLIENT.slice(CLIENT.indexOf('richResponsesAvailable'))), 'no dynamic code execution in the rich wiring');

  // helper stays dependency free / fetch free (renderer is injected into it)
  const helperSource = readFileSync(new URL('../src/richResponses.js', import.meta.url), 'utf8');
  const helperCode = helperSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|\bimport\s/.test(helperCode), 'no network/model calls in the rich helper');
  assert.ok(!/node:/.test(helperSource), 'browser-safe helper has no Node imports');

  // app.js: only existing lines were extended, its audited line budget is intact.
  assert.equal(APP.split('\n').length - 1, 16371, 'app.js keeps its 16371-line base budget');
  assert.ok(APP.includes("registerRichResponseRoutes(app);"), 'route registration called');
  assert.ok(APP.includes('...RICH_RESPONSE_STATIC_PATHS,') && APP.includes("registerRichResponseRoutes, RICH_RESPONSE_STATIC_PATHS"), 'static paths are public in the auth gate');
  assert.ok(APP.includes("from './richResponseRoutes.js'") && APP.includes('registerRichResponseRoutes') && APP.includes('renderPromptOutputHtml'), 'host app imports the route helper');
  assert.ok(APP.includes('output_html: renderPromptOutputHtml(r)'), 'server fallback output_html uses the same per-message prefix helper');
});

test('SW-586 host CSS: conflicting fixed-dark chat colors are token-based; rich.css stays logical and is exported', async () => {
  // The old fixed-dark code-block colors made light-theme rich code unreadable.
  for (const bad of ['#12161c', '#1a2029', '#e5edf5', '#a8b4c3', '#8ff0a4', '#ffb3ad', '#8ccaff']) {
    assert.ok(!STYLE.includes(bad), `host CSS no longer hard-codes ${bad}`);
  }
  assert.ok(STYLE.includes('.message-actions { display: flex; flex-wrap: wrap;'), 'message actions wrap with the new Markdown buttons');
  assert.ok(STYLE.includes('background: var(--surface-2); color: var(--text);'), 'host code block falls back to theme tokens');

  // rich.css itself stays logical/no-fetch (no physical left/right, no url()).
  assert.ok(!/text-align:\s*(left|right)/.test(RICH_CSS));
  assert.ok(!/padding-(left|right)\s*:/.test(RICH_CSS));
  assert.ok(!/margin-(left|right)\s*:/.test(RICH_CSS));
  const richCssCode = RICH_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/url\(|@import/.test(richCssCode));

  // package export resolves to the real CSS file.
  const resolved = import.meta.resolve('@shall/shall-render/rich.css');
  assert.ok(resolved.startsWith('file:'));
  assert.equal(fileURLToPath(resolved), RICH_CSS_PATH);
  const pkg = JSON.parse(readFileSync(new URL('../../../packages/shall-render/package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.exports['./rich.css'], './src/rich.css');
  assert.equal(pkg.exports['.'], './src/index.js', 'the existing export is unchanged');
});

test('SW-586 scope: help content is untouched and no forbidden module is referenced by the wiring', () => {
  assert.ok(HELP.length > 1000, 'help source exists (content not rewritten by this slice)');
  const helper = readFileSync(new URL('../src/richResponseRoutes.js', import.meta.url), 'utf8');
  for (const forbidden of ['helpRuntime', 'isolatedRestoreService', 'workspaceTreeStore', 'accountMigration']) {
    assert.ok(!helper.includes(forbidden), `route helper does not touch ${forbidden}`);
  }
  assert.ok(!CLIENT.slice(CLIENT.indexOf('richResponsesAvailable')).includes('Keychain'), 'no credential-path access in the rich wiring');
});
