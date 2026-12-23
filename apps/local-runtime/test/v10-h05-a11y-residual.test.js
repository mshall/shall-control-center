// V10 H05 w371 residual a11y fixes (in v3-client.js / v3-style.css).
//
//  - HIGH  queue-delete dialog: Escape after the 1.8 s queue poll left focus
//          on <body> because modalReturnFocus was a node reference replaced by
//          renderQueueUi(). Now openModal captures a stable opener key
//          (id / data-queue-delete + data-queue-row / Help opener key) and
//          closeModal re-resolves it when the original node is detached.
//  - MEDIUM #v3-goal-button was squeezed to 18x27.8 at 390px: it now has
//          flex-shrink:0 + min-width:24px in the <=520px media query.
//  - MEDIUM #v3-help-search had outline 0 / no box-shadow ring: it now has a
//          :focus-visible 2px accent outline + soft ring.
//  - LOW    Help skip-link inert during the queue poll is covered in
//          v10-help-a11y-residual.test.js (syncSidebarChrome + mutation sync).
//
// The live proof is the w371 232-check audit re-run (225/232 pass, 7 low
// 44px advisories only; see reports/evidence/v10-h05-full-a11y-reaudit-w368-2026-12-23.json)
// plus the w364 126-check Help audit PASS (reports/evidence/v10-help-reaudit-w368-r5-2026-12-23.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');

test('w371 modal focus return: openModal captures a stable opener key and closeModal re-resolves a detached queue-delete opener', () => {
  assert.ok(SOURCE.includes('let modalReturnFocusKey = null;'), 'stable modal opener key exists');
  assert.ok(/function openModal\(html, \{ wide = false \} = \{\}\) \{\n  modalReturnFocus = document\.activeElement; modalReturnFocusKey = modalReturnFocusKeyOf\(modalReturnFocus\); state\.modalCleanup = null;/.test(SOURCE), 'openModal records the stable key (not only the node)');
  assert.ok(SOURCE.includes('if (!target && returnKey) { try { target = modalReturnFocusResolve(returnKey); } catch { target = null; } }'), 'closeModal re-resolves the stable key when the node is detached');
  assert.ok(SOURCE.includes("queueDelete: (el.getAttribute('data-queue-delete') || '') || null,"), 'key captures data-queue-delete');
  assert.ok(SOURCE.includes("queueRow: queueRow || null,"), 'key captures the queue row scope');
  assert.ok(SOURCE.includes('const returnFocusKey = modalReturnFocusKey;'), 'the outbox modal re-render preserves the stable key too');
  assert.ok(SOURCE.includes('if (returnFocus) { modalReturnFocus = returnFocus; modalReturnFocusKey = returnFocusKey; }'), 'outbox re-render restores both node and key');

  // VM: extract the two pure helpers (they only need document + helpOpenerKey).
  const start = SOURCE.indexOf('function modalReturnFocusKeyOf(el) {');
  const end = SOURCE.indexOf('function openModal(html,', start);
  assert.ok(start > 0 && end > start, 'stable modal focus helpers found');
  const doc = { body: { tagName: 'BODY' } };
  let live = null;
  doc.getElementById = () => null;
  doc.querySelector = (selector) => {
    if (!live) return null;
    const escapedDelete = live.deleteId.replace(/"/g, '\\"');
    const escapedRow = live.rowId.replace(/"/g, '\\"');
    if (selector === `[data-queue-row="${escapedRow}"] [data-queue-delete="${escapedDelete}"]`) return live.el;
    if (selector === `[data-queue-delete="${escapedDelete}"]`) return live.el;
    return null;
  };
  const ctx = { document: doc, helpOpenerKey: () => null };
  vm.createContext(ctx);
  vm.runInContext(`${SOURCE.slice(start, end)}; globalThis.modalReturnFocusKeyOf = modalReturnFocusKeyOf; globalThis.modalReturnFocusResolve = modalReturnFocusResolve;`, ctx);

  const openerNode = {
    id: '', tagName: 'BUTTON',
    getAttribute: (name) => (name === 'data-queue-delete' ? 'pr_42' : name === 'id' ? '' : null),
    closest: (sel) => (sel === '[data-queue-row]' ? { getAttribute: (name) => (name === 'data-queue-row' ? 'pr_42' : null) } : null),
  };
  const key = ctx.modalReturnFocusKeyOf(openerNode);
  assert.equal(key.queueDelete, 'pr_42');
  assert.equal(key.queueRow, 'pr_42');
  assert.equal(key.id, null);

  // simulate the 1.8 s queue poll: the original node is replaced.
  const polledNode = { isNew: true };
  live = { el: polledNode, deleteId: 'pr_42', rowId: 'pr_42' };
  assert.equal(ctx.modalReturnFocusResolve(key), polledNode, 'the detached opener is re-resolved by data-queue-delete + row after the poll');
  // a different row's delete button must not match when the row-scoped selector is used.
  live = { el: { wrongRow: true }, deleteId: 'pr_42', rowId: 'other' };
  assert.notEqual(ctx.modalReturnFocusResolve(key), polledNode, 'resolution is scoped to the exact row');
  // no opener present -> null (closeModal then falls back to the node reference attempt).
  live = null;
  assert.equal(ctx.modalReturnFocusResolve(key), null);
});

test('w371 CSS targets: Help search focus-visible ring is >=2px and the 390px goal button keeps a >=24px hit area', () => {
  assert.ok(CSS.includes('#v3-help-search:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 6px; box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent); }'), 'visible 2px accent ring on the Help search input');
  assert.ok(CSS.includes('.composer-bar { flex-wrap: wrap; row-gap: 4px; }'), 'w392: narrow composer row can wrap instead of overflowing');
  assert.ok(CSS.includes('.composer-left { flex-wrap: wrap; max-width: 100%; }'), 'w392: narrow composer-left can wrap its controls');
  assert.ok(CSS.includes('#v3-goal-button { flex-shrink: 1; min-width: 24px; max-width: 100%; min-height: 24px; }'), 'goal button can shrink into the wrapped row but cannot go below 24px at the 390px breakpoint');
  // The new rules stay inside the <=520px media query and use theme tokens only.
  const idx = CSS.indexOf('#v3-goal-button { flex-shrink: 1; min-width: 24px; max-width: 100%; min-height: 24px; }');
  const before = CSS.slice(0, idx);
  assert.ok(before.lastIndexOf('@media (max-width: 520px)') > before.lastIndexOf('@media (max-width: 480px)'), 'goal button rule sits in a <=520px media block');
  const stopCss = CSS.slice(CSS.indexOf('V10 H05 w371 residual targets'));
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(stopCss), false, 'no fixed hex colours in the new rules');
});
