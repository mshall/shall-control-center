// V10 UX-RICH — focused, keychain-free regression tests for the rich-response
// UX slice. No browser, no server process, no credentials/Keychain: pure Node
// against the shared renderer and the synthetic fixture.
//
//   node --test apps/local-runtime/test/v10-ux-rich-responses.test.js
//
// Covers the four gaps fixed in this slice:
//   A. stable message-ordinal block ids across streaming snapshots
//      (view choice, focus and stored preference no longer reset on each poll)
//   B. focus capture/restore for every keyboard-reachable rich control
//      (copy-cell, details summary, table region, links)
//   C. Unicode-safe .md export filenames (Arabic titles keep their words)
//   D. fixture coverage: a real comparison list, compact steps, task state and
//      source-only columns (the old "Comparison" block was a flat list)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderRichResponse, parseMarkdownToBlocks, deriveListTable } from '@shall/shall-render';
import {
  richMessagePrefix, richBlockId, richStabilizeBlockIds, renderRichMessageOutput,
  richMarkdownFilename, richFocusKey, captureRichFocus, restoreRichFocus,
} from '../src/richResponses.js';
import { renderPromptOutputHtml } from '../src/richResponseRoutes.js';
import { RICH_FIXTURE } from './rich-live-fixture.js';

const CLIENT = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');

const STREAM = [
  '## Stream readout\n\n- one\n- two',
  '## Stream readout\n\n- one\n- two\n- three',
  '## Stream readout\n\n- one\n- two\n- three\n\nAfter the list.\n\n| A | B |\n| --- | --- |\n| 1 | 2 |',
];

const listIds = (html) => [...html.matchAll(/class="rich-block rich-list-block"[^>]*data-block-id="([^"]+)"/g)].map((m) => m[1]);
const sectionOf = (html, id) => {
  const start = html.indexOf(`data-block-id="${id}"`);
  assert.ok(start >= 0, `section ${id} exists`);
  const from = html.lastIndexOf('<section', start);
  const to = html.indexOf('</section>', start);
  return html.slice(from, to);
};

test('V10-A stable ids: appended stream chunks keep earlier block ids and every id reference resolves', () => {
  const prefix = richMessagePrefix('ux-stream-1');
  const stableListId = richBlockId(prefix, 1);
  const snapshots = STREAM.map((markdown) => renderRichMessageOutput({ id: 'ux-stream-1', output_text: markdown }, { renderRichResponse }));

  for (const html of snapshots) {
    assert.ok(html.includes(`id="${stableListId}"`), 'list keeps its stable ordinal id');
    assert.ok(html.includes(`data-rich-block="${stableListId}"`), 'toolbar buttons keep pointing at it');
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(new Set(ids).size, ids.length, 'DOM ids stay unique');
    for (const [, controls] of html.matchAll(/\saria-controls="([^"]*)"/g)) {
      for (const token of controls.split(/\s+/).filter(Boolean)) assert.ok(ids.includes(token), `aria-controls target ${token} exists`);
    }
    for (const [, block] of html.matchAll(/data-rich-block="([^"]+)"/g)) assert.ok(ids.includes(block), `data-rich-block ${block} points at a block`);
    assert.equal(new RegExp(`${prefix}-[0-9a-f]{16}`).test(html), false, 'no content-hash id survives in the stabilised HTML');
  }

  assert.deepEqual(listIds(snapshots[0]), [stableListId]);
  assert.deepEqual(listIds(snapshots[1]), [stableListId], 'appending a row does not mint a new list id');
  assert.deepEqual(listIds(snapshots[2]), [stableListId], 'appending later blocks does not mint a new list id');
  assert.ok(snapshots[2].includes(`data-block-id="${richBlockId(prefix, 2)}"`), 'the appended paragraph is block b3');
  assert.ok(snapshots[2].includes(`data-block-id="${richBlockId(prefix, 3)}"`), 'the appended table is block b4');
  assert.ok(snapshots[1].includes('data-row-count="3"'), 'the streamed list table grew to three rows');
});

test('V10-A stable ids: server fallback and browser render of the same row are byte-equal', () => {
  for (const markdown of STREAM) {
    const browser = renderRichMessageOutput({ id: 'ux-stream-server', output_text: markdown }, { renderRichResponse });
    const server = renderPromptOutputHtml({ id: 'ux-stream-server', output_text: markdown });
    assert.equal(server, browser, 'server fallback and client render use the same stable ids');
  }
  assert.equal(renderPromptOutputHtml({ id: 'x', output_text: '' }), null);
});

test('V10-A stable ids: a nested child appearing inside an earlier block does not renumber the blocks after it', () => {
  const prefix = richMessagePrefix('ux-nest');
  const before = renderRichMessageOutput({ id: 'ux-nest', output_text: '- a\n- b\n\nAfter the list' }, { renderRichResponse });
  const after = renderRichMessageOutput({ id: 'ux-nest', output_text: '- a\n  - child\n- b\n\nAfter the list' }, { renderRichResponse });
  const idsOf = (html) => [...html.matchAll(/data-block-id="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(idsOf(before), [richBlockId(prefix, 0), richBlockId(prefix, 1)]);
  assert.deepEqual(idsOf(after), [richBlockId(prefix, 0), richBlockId(prefix, 1)], 'the later paragraph keeps its id');
});

test('V10-A stable ids: the remembered Original view survives streamed content growth', () => {
  const prefix = richMessagePrefix('ux-stream-pref');
  const stableListId = richBlockId(prefix, 1);
  const prefs = { defaultView: 'table', blocks: { [stableListId]: 'original' } };
  for (const markdown of STREAM) {
    const html = renderRichMessageOutput({ id: 'ux-stream-pref', output_text: markdown }, { renderRichResponse, viewPreferences: prefs });
    const section = sectionOf(html, stableListId);
    assert.ok(section.includes('data-rich-list-view="original"'), 'the list is still Original after the content grew');
    assert.ok(section.includes(`data-rich-panel="table" id="${stableListId}-panel-table" hidden`), 'table panel is hidden');
    assert.ok(section.includes(`data-rich-panel="original" id="${stableListId}-panel-original">`), 'original panel is visible');
    assert.ok(section.includes('data-rich-view-button="original" data-rich-block="' + stableListId + '" aria-pressed="true"'));
  }

  // Same content, another message: ids are namespaced so the choice cannot leak.
  const other = renderRichMessageOutput({ id: 'ux-stream-other', output_text: STREAM[1] }, { renderRichResponse, viewPreferences: prefs });
  assert.ok(other.includes('data-rich-list-view="table"'), 'another message keeps its own default');
  assert.ok(!other.includes(stableListId), 'another message never shares the stable id');

  // Without a preference the list stays Table by default.
  const plain = renderRichMessageOutput({ id: 'ux-stream-pref', output_text: STREAM[1] }, { renderRichResponse });
  assert.ok(sectionOf(plain, stableListId).includes('data-rich-list-view="table"'));

  // defaultView: original still works through the preference translation.
  const allOriginal = renderRichMessageOutput(
    { id: 'ux-stream-pref', output_text: STREAM[2] },
    { renderRichResponse, viewPreferences: { defaultView: 'original', blocks: {} } },
  );
  assert.ok(sectionOf(allOriginal, stableListId).includes('data-rich-list-view="original"'), 'defaultView original is honoured');

  // A pre-fix preference keyed by the renderer's content hash still applies.
  const raw = renderRichResponse(STREAM[1], { blockIdPrefix: prefix });
  const legacyHashId = raw.blockIds[1].id;
  assert.notEqual(legacyHashId, stableListId);
  const legacy = renderRichMessageOutput(
    { id: 'ux-stream-pref', output_text: STREAM[1] },
    { renderRichResponse, viewPreferences: { blocks: { [legacyHashId]: 'original' } } },
  );
  assert.ok(sectionOf(legacy, stableListId).includes('data-rich-list-view="original"'), 'legacy content-hash preference is still honoured');

  // The stable choice wins when both keys exist.
  const both = renderRichMessageOutput(
    { id: 'ux-stream-pref', output_text: STREAM[1] },
    { renderRichResponse, viewPreferences: { blocks: { [stableListId]: 'table', [legacyHashId]: 'original' } } },
  );
  assert.ok(sectionOf(both, stableListId).includes('data-rich-list-view="table"'), 'the stable key takes precedence');
});

test('V10-A stable ids: only id-bearing attributes are rewritten; rendered text is untouched', () => {
  const prefix = richMessagePrefix('ux-text');
  const marker = renderRichResponse('- alpha\n- beta', { blockIdPrefix: prefix }).blockIds[0].id;
  const markdown = `The literal id ${marker} is prose, not an attribute.\n\n- alpha\n- beta`;
  const raw = renderRichResponse(markdown, { blockIdPrefix: prefix });
  const stable = richStabilizeBlockIds(raw, prefix);
  assert.ok(raw.html.includes(marker), 'the prose contains the hash id as text');
  assert.ok(stable.html.includes(marker), 'stabilisation must not rewrite that text');
  assert.equal(stable.html.includes(`id="${marker}"`) || stable.html.includes(`id="${marker}-`), false, 'no hash id remains in an id attribute');
  assert.equal(stable.markdown, markdown, 'the exact original markdown is preserved');
  assert.ok(stable.html.includes(`data-block-id="${richBlockId(prefix, 1)}"`));
  // renderRichResponse results without blockIds (older/stub renderers) pass through unchanged.
  assert.deepEqual(richStabilizeBlockIds({ html: '<p>x</p>' }, prefix), { html: '<p>x</p>' });
  assert.equal(richStabilizeBlockIds(null, prefix), null);
  const stubHtml = renderRichMessageOutput({ id: 'stub', output_text: '**x**' }, { renderRichResponse: () => ({ html: '<p>stub</p>' }) });
  assert.equal(stubHtml, '<p>stub</p>', 'a renderer stub without blockIds is untouched');
});

// ---------------------------------------------------------------------------
// B. Focus restoration across a streaming repaint
// ---------------------------------------------------------------------------

function fakeElement(tag, attributes = {}, parent = null) {
  const el = {
    tagName: tag, id: attributes.id || '', parent,
    getAttribute(name) {
      if (name === 'id') return this.id || null;
      return Object.prototype.hasOwnProperty.call(attributes, name) ? attributes[name] : null;
    },
    closest(selector) {
      if (selector !== '[data-block-id]') return null;
      let node = this;
      while (node) {
        if (node.getAttribute('data-block-id')) return node;
        node = node.parent;
      }
      return null;
    },
    focus(options) { this.focusCalledWith = options; this.doc.activeElement = this; },
    doc: null,
  };
  return el;
}

function focusRoot(blockId) {
  const doc = { activeElement: null, getElementById: (id) => elements.find((el) => el.id === id) || null };
  const elements = [];
  const make = (tag, attributes, parent) => { const el = fakeElement(tag, attributes, parent); el.doc = doc; elements.push(el); return el; };
  const section = make('SECTION', { 'data-block-id': blockId }, null);
  const viewButton = make('BUTTON', { 'data-rich-view-button': 'original', 'data-rich-block': blockId }, section);
  const copyTable = make('BUTTON', { 'data-rich-action': 'copy-table', 'data-rich-block': blockId, 'aria-label': 'Copy table' }, section);
  const copyCell = make('BUTTON', { 'data-rich-action': 'copy-cell', 'aria-label': 'Copy cell: row 2, Item', title: 'Copy cell' }, section);
  const summary = make('SUMMARY', {}, section);
  const region = make('DIV', { id: `${blockId}-table`, 'data-rich-table': 'derived', role: 'region', tabindex: '0' }, section);
  const link = make('A', { href: 'https://example.invalid/readout' }, section);
  section.querySelectorAll = (selector) => {
    if (selector === '[data-rich-action]') return [copyTable, copyCell];
    if (selector === '[href]') return [link];
    return [];
  };
  const root = {
    ownerDocument: doc,
    contains: (node) => elements.includes(node),
    querySelectorAll: () => [viewButton, copyTable, copyCell, summary, region, link],
  };
  return { root, doc, elements, viewButton, copyTable, copyCell, summary, region, link };
}

test('V10-B focus: every keyboard-reachable rich control has a stable, restorable focus key', () => {
  const blockId = 'msg-ux-abc-b2';
  const first = focusRoot(blockId);
  assert.equal(richFocusKey(first.viewButton), `view:original|${blockId}`);
  assert.equal(richFocusKey(first.copyTable), `action:copy-table|${blockId}`);
  assert.equal(richFocusKey(first.copyCell), `action:copy-cell|${blockId}|Copy cell: row 2, Item|0`, 'copy-cell has no data-rich-block: closest block + label + ordinal');
  assert.equal(richFocusKey(first.summary), `summary|${blockId}`);
  assert.equal(richFocusKey(first.region), `id:${blockId}-table`);
  assert.equal(richFocusKey(first.link), `link|${blockId}|https://example.invalid/readout|0`);

  // Round trip after a streaming repaint that creates fresh elements.
  first.doc.activeElement = first.copyCell;
  const key = captureRichFocus(first.root);
  assert.equal(key, `action:copy-cell|${blockId}|Copy cell: row 2, Item|0`);
  const second = focusRoot(blockId);
  assert.equal(restoreRichFocus(second.root, key), true, 'the equivalent copy-cell is found after re-render');
  assert.equal(second.doc.activeElement, second.copyCell);
  assert.deepEqual(second.copyCell.focusCalledWith, { preventScroll: true }, 'focus does not scroll the transcript');
  assert.equal(second.copyCell.focusCalledWith && second.viewButton.focusCalledWith, undefined, 'no other control was focused');

  // summary / region / link also round-trip
  for (const [from, to] of [[first.summary, second.summary], [first.region, second.region], [first.link, second.link]]) {
    first.doc.activeElement = from;
    const k = captureRichFocus(first.root);
    assert.ok(k, 'capture returns a key');
    assert.equal(restoreRichFocus(second.root, k), true, `restore works for ${k}`);
    assert.equal(second.doc.activeElement, to);
  }

  assert.equal(restoreRichFocus(second.root, 'action:copy-cell|missing|none'), false, 'unknown control reports false');
  assert.equal(restoreRichFocus(second.root, null), false);
  assert.equal(richFocusKey(null), null);
  assert.equal(richFocusKey({}), null, 'element without getAttribute is ignored safely');
  // An element without closest() (older in-app DOM shim) still resolves its direct data-rich-block.
  assert.equal(richFocusKey({ getAttribute: (n) => ({ 'data-rich-view-button': 'table', 'data-rich-block': 'b2' }[n] ?? null), id: '' }), 'view:table|b2');
});

function duplicateFocusRoot(blockId) {
  const doc = { activeElement: null, getElementById: () => null };
  const elements = [];
  const make = (tag, attributes, parent) => { const el = fakeElement(tag, attributes, parent); el.doc = doc; elements.push(el); return el; };
  const section = make('SECTION', { 'data-block-id': blockId }, null);
  const cellA = make('BUTTON', { 'data-rich-action': 'copy-cell', 'aria-label': 'Copy cell: row 2, Item' }, section);
  const cellB = make('BUTTON', { 'data-rich-action': 'copy-cell', 'aria-label': 'Copy cell: row 2, Item' }, section);
  const linkA = make('A', { href: 'https://example.invalid/same' }, section);
  const linkB = make('A', { href: 'https://example.invalid/same' }, section);
  section.querySelectorAll = (selector) => {
    if (selector === '[data-rich-action]') return [cellA, cellB];
    if (selector === '[href]') return [linkA, linkB];
    return [];
  };
  const root = {
    ownerDocument: doc,
    contains: (node) => elements.includes(node),
    querySelectorAll: () => [cellA, cellB, linkA, linkB],
  };
  return { root, doc, cellA, cellB, linkA, linkB };
}

test('V10-B focus: identical copy-cell labels and identical links get distinct ordinal keys (w674-F2)', () => {
  const blockId = 'msg-ux-dup-b2';
  const first = duplicateFocusRoot(blockId);
  assert.equal(richFocusKey(first.cellA), `action:copy-cell|${blockId}|Copy cell: row 2, Item|0`);
  assert.equal(richFocusKey(first.cellB), `action:copy-cell|${blockId}|Copy cell: row 2, Item|1`);
  assert.notEqual(richFocusKey(first.cellA), richFocusKey(first.cellB), 'two identical copy-cell labels must not share a focus key');
  assert.equal(richFocusKey(first.linkA), `link|${blockId}|https://example.invalid/same|0`);
  assert.equal(richFocusKey(first.linkB), `link|${blockId}|https://example.invalid/same|1`);
  assert.notEqual(richFocusKey(first.linkA), richFocusKey(first.linkB), 'two identical links must not share a focus key');

  first.doc.activeElement = first.cellB;
  const cellKey = captureRichFocus(first.root);
  const second = duplicateFocusRoot(blockId);
  assert.equal(restoreRichFocus(second.root, cellKey), true);
  assert.equal(second.doc.activeElement, second.cellB, 'restore picks the second identical copy-cell by ordinal');
  assert.notEqual(second.doc.activeElement, second.cellA);

  first.doc.activeElement = first.linkB;
  const linkKey = captureRichFocus(first.root);
  assert.equal(restoreRichFocus(second.root, linkKey), true);
  assert.equal(second.doc.activeElement, second.linkB, 'restore picks the second identical link by ordinal');
});

test('V10-B focus: the client repaint path still captures/restores focus (wiring contract intact)', () => {
  assert.ok(CLIENT.includes('captureRichFocus(out)') && CLIENT.includes('restoreRichFocus(out, focusKey)'), 'v3-client uses these helpers after a streaming paint');
  assert.ok(CLIENT.includes('if (selectionIntersects(out)) { richChatPendingRefresh = true; continue; }'), 'selection-safe deferral is unchanged');
  assert.ok(CLIENT.includes('controller.applyPreferences()'), 'view preferences are re-applied after the repaint');
});

// ---------------------------------------------------------------------------
// C. Unicode-safe export filenames
// ---------------------------------------------------------------------------

test('V10-C filename: Arabic titles keep their words; unsafe characters never reach the name', () => {
  assert.equal(richMarkdownFilename('ملخص التشغيل — العربية أولًا', 'm1'), 'ملخص-التشغيل-العربية-أولًا.md');
  assert.equal(richMarkdownFilename('تقرير الخطة', 'm2'), 'تقرير-الخطة.md');
  assert.equal(richMarkdownFilename('Release readout', 'm1'), 'Release-readout.md', 'existing ASCII behaviour is unchanged');
  assert.equal(richMarkdownFilename('already.md', 'm1'), 'already.md');
  assert.equal(richMarkdownFilename('', 'm1'), 'shall-response-m1.md');
  assert.equal(richMarkdownFilename('إصدار', 'm1'), 'إصدار.md');

  for (const title of ['../../etc/passwd', 'a/b\\c', 'x\u0000y', 'x\u202Ey\u202D', 'line\nbreak']) {
    const name = richMarkdownFilename(title, 'id');
    assert.ok(!name.includes('/') && !name.includes('\\'), `no path separators in ${name}`);
    assert.ok(!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(name), `no control/bidi characters in ${name}`);
    assert.equal(name.endsWith('.md'), true);
    assert.equal(name.indexOf('.md'), name.length - 3, 'exactly one extension at the end');
  }
  assert.equal(richMarkdownFilename('CON', 'id'), '_CON.md', 'Windows device name is prefixed');
  assert.equal(richMarkdownFilename('...', 'id'), 'shall-response-id.md');
  const long = richMarkdownFilename('خطة '.repeat(60), 'id');
  assert.ok(Array.from(long).length <= 83, `bounded code-point length: ${Array.from(long).length}`);
  assert.equal(long.endsWith('.md'), true);
  assert.equal(richMarkdownFilename('e\u0301clair', 'id'), 'éclair.md', 'NFC-normalised title');
});

test('V10-C filename: length caps are code-point safe and dotted Windows device names are guarded (w674-F3/F4)', () => {
  const astral = '𐐷'; // Deseret letter (surrogate pair), matches \p{L}
  const titleName = richMarkdownFilename('a'.repeat(79) + astral + 'tail', 'id');
  assert.equal(titleName.isWellFormed(), true, '80-code-point title cap never splits a surrogate pair');
  assert.ok(titleName.includes(astral), 'the astral letter at the boundary is kept whole');
  assert.equal(Array.from(titleName).length, 79 + 1 + 3, '79 Latin + 1 astral letter + .md');

  const idName = richMarkdownFilename('', 'a'.repeat(39) + astral + 'tail');
  assert.equal(idName.isWellFormed(), true, '40-code-point id fallback cap never splits a surrogate pair');
  assert.ok(idName.includes(astral), 'the astral letter at the id boundary is kept whole');

  for (const bad of ['abc\uD800def', '\uDC00abc', 'a\uD83D']) {
    const name = richMarkdownFilename(bad, 'id');
    assert.equal(name.isWellFormed(), true, `lone surrogate removed for ${JSON.stringify(bad)}`);
    assert.equal(/[\uD800-\uDFFF]/.test(name.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')), false, 'no lone surrogate remains');
  }

  assert.equal(richMarkdownFilename('CON.txt', 'id'), '_CON.txt.md', 'device stem before the first dot is guarded');
  assert.equal(richMarkdownFilename('NUL.tar.gz', 'id'), '_NUL.tar.gz.md');
  assert.equal(richMarkdownFilename('COM1.foo', 'id'), '_COM1.foo.md');
  assert.equal(richMarkdownFilename('LPT9.log', 'id'), '_LPT9.log.md');
  assert.equal(richMarkdownFilename('console.txt', 'id'), 'console.txt.md', 'only an exact device stem is reserved');
});

// ---------------------------------------------------------------------------
// D. Synthetic fixture now proves the real-data shapes it describes
// ---------------------------------------------------------------------------

function listModels(markdown) {
  const out = [];
  const visit = (blocks) => {
    for (const block of blocks) {
      if (block.type === 'list') out.push(deriveListTable(block));
      if (Array.isArray(block.blocks)) visit(block.blocks);
      if (Array.isArray(block.items)) for (const item of block.items) if (Array.isArray(item.children)) visit(item.children);
    }
  };
  visit(parseMarkdownToBlocks(markdown));
  return out;
}

test('V10-D fixture: real comparison columns, compact steps, task state and source-only values', () => {
  const en = RICH_FIXTURE.messages[0].output;
  const models = listModels(en);
  const comparison = models.find((m) => m.kind === 'comparison');
  assert.ok(comparison, 'EN fixture contains a real nested comparison list');
  assert.deepEqual(comparison.columns.map((c) => c.label), ['#', 'Item', 'Cost', 'Latency', 'Notes']);
  assert.deepEqual(comparison.rows.map((r) => r.text), ['**Local lane**', '**Cloud lane**', '**Hybrid lane**']);
  assert.deepEqual(comparison.rows.map((r) => r.fields), [
    ['$0', '120 ms', 'No network call'],
    ['$12.50', '2 s', ''],
    ['$4', '480 ms', 'Cache hit'],
  ], 'missing Notes stays empty; no N/A / 0 / invented value');
  assert.deepEqual(comparison.columns.slice(2).map((c) => c.align), ['right', 'right', null], 'numeric Cost and Latency columns align to the end');

  const steps = models.find((m) => m.kind === 'steps');
  assert.ok(steps, 'compact ordered steps exist');
  assert.deepEqual(steps.columns.map((c) => c.label), ['#', 'Step']);
  assert.equal(steps.rows.length, 3);
  assert.deepEqual(steps.rows.map((r) => r.number), ['1', '2', '3']);

  const tasks = models.find((m) => m.kind === 'tasks');
  assert.ok(tasks, 'task checklist exists');
  assert.deepEqual(tasks.columns.map((c) => c.label), ['#', 'Done', 'Item']);
  assert.deepEqual(tasks.rows.map((r) => r.checked), [true, true, false], 'checkbox state comes from the source only');

  const flat = models.find((m) => m.kind === 'simple' && m.rows.some((r) => r.text.startsWith('Owner:')));
  assert.deepEqual(flat.columns.map((c) => c.label), ['#', 'Item'], 'a flat Key: value list never invents fields');
  assert.ok(flat.rows.some((r) => r.text === 'Latency: 120 ms'));
  assert.ok(flat.rows.some((r) => r.text === 'Owner: release-captain@example.invalid'));

  const html = renderRichMessageOutput({ id: 'ux-fixture-en', output_text: en }, { renderRichResponse });
  assert.ok(/<th scope="col" class="rich-col-field"[^>]*>Cost<\/th>/.test(html), 'comparison header Cost is rendered');
  assert.equal(/data-column-key="(?:score|status|progress|rating|priority)"/i.test(html), false, 'no invented status/score columns');
  assert.ok(html.includes('data-list-kind="comparison"') && html.includes('data-list-kind="steps"') && html.includes('data-list-kind="tasks"'));
  assert.ok(html.includes('aria-label="Completed task"') && html.includes('aria-label="Incomplete task"'));
  assert.ok(html.includes('data-row-count="12"'), 'the 12-row authored table is still present');
  assert.equal((html.match(/disabled readonly checked aria-label="Completed task"/g) || []).length, 4, 'both completed rows are checked in the table and original views');
  assert.equal(/disabled readonly checked aria-label="Incomplete task"/.test(html), false, 'the open task is not checked');
});

test('V10-D fixture: mixed Arabic/English date, path, ratio and currency stay byte-exact and isolated', () => {
  const ar = RICH_FIXTURE.messages[1].output;
  const html = renderRichMessageOutput({ id: 'ux-fixture-ar', output_text: ar }, { renderRichResponse });
  const line = 'راجع 2026-12-24 المسار src/app.ts: النسبة 47/50 (94%)، والتكلفة $12.50.';
  assert.ok(ar.includes(line));
  const paragraph = html.split('\n').find((part) => part.includes('راجع 2026-12-24')) || '';
  assert.ok(paragraph.includes('dir="rtl"'), 'Arabic-first paragraph is rtl');
  assert.ok(paragraph.includes('<bdi dir="ltr" lang="en">src/app.ts</bdi>'), 'the LTR path is isolated, the Arabic colon stays in the sentence');
  const decoded = paragraph
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  assert.equal(decoded, line, 'decoded paragraph text equals the source exactly (date/ratio/punctuation not reordered)');
  assert.equal(JSON.stringify(decoded).includes('\\u202'), false, 'no bidi control characters were injected');
  assert.ok(html.includes('data-rich-list-view="table"') && html.includes('dir="rtl" lang="ar"'), 'AR list table keeps rtl + table default');

  const en = RICH_FIXTURE.messages[0].output;
  assert.ok(en.includes('Reviewed 2026-12-24 at 18:00 GST: src/app.ts is 47/50 ready (94%).'));
  const enHtml = renderRichResponse(en, { blockIdPrefix: richMessagePrefix('ux-fixture-en') }).html;
  assert.ok(enHtml.includes('Reviewed 2026-12-24 at 18:00 GST: src/app.ts is 47/50 ready (94%).'), 'the English date/path/ratio line is exact');
});
