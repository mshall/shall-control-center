// V10 Help Center a11y residuals (w364 re-audit finding 002 low + 005 medium).
//
// Two small timing regressions that survived w351's Help Center a11y fixes:
//  A) syncSidebarChrome() removed the skip-link inert while Help was open on
//     every 1.8 s queue/sidebar re-render; the toast/skip-link background inert
//     was not re-asserted after the mutation-driven DOM sync.
//  B) helpReassertFocus() cleared helpFocusAfterRender on the FIRST mutation
//     sync after close (focus was still on the restored opener), so a later
//     queue poll that replaced the opener dropped focus to <body> with no
//     guard left. The guard must survive until its 6 s window (or real user
//     pointer/key input) and re-focus a poll-replaced opener.
//
// This file has NO browser dependency: it asserts the exact source invariants
// and runs the extracted helpReassertFocus/helpResolveOpener logic in a VM.
// The live proof is the w364 126-check audit repeated 5x (see the handoff
// docs/implementation/workstreams/v7-p009-stop-control-ui.md and the
// reports/evidence/v10-help-reaudit-w368-r1..5-2026-12-23.json files).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');

test('Help a11y residual A: syncSidebarChrome keeps the Help-open skip-link inert; sync + modal/palette close re-assert toast/skip-link inert', () => {
  assert.ok(SOURCE.includes('if (helpSkipLinkShouldBeInert(skipLink, model.drawer.open)) skipLink.setAttribute(\'inert\', \'\');'), 'syncSidebarChrome consults the Help-aware predicate');
  assert.ok(SOURCE.includes("function helpSkipLinkShouldBeInert(skipLink, drawerOpen) {\n  if (drawerOpen) return true;\n  return Boolean(skipLink && typeof skipLink.getAttribute === 'function' && skipLink.getAttribute('data-help-bg-inert') === '1');\n}"), 'predicate respects the Help background-inert marker');
  assert.ok(SOURCE.includes('try { helpReassertBackgroundInert(); } catch { /* best effort */ }\n    try { helpReassertFocus(); } catch { /* best effort */ }'), 'mutation-driven DOM sync re-asserts the Help-open inert before the focus guard');
  assert.ok(SOURCE.includes('function helpReassertBackgroundInert() {\n  if (!HELP_UI_STATE.open) return;\n  helpSetBackgroundInert(true);\n}'), 'reassert is a no-op once Help is closed');
  assert.ok(SOURCE.includes('function helpBackgroundRoots()'), 'background root list still exists');
  assert.ok(SOURCE.includes("for (const id of ['v3-app', 'v3-bottom', 'v3-modal', 'v3-palette', 'v3-toast'])"), 'toast is in the inert root list');
  assert.ok(SOURCE.includes("const skip = (typeof document.querySelector === 'function') ? document.querySelector('a.skip-link') : null;"), 'skip-link is in the inert root list');
  // The helpers that clear #v3-app inert must not leave a Help dialog with a
  // focusable background; they re-apply the Help-open inert right after.
  assert.ok(SOURCE.includes('function closeModal()') && SOURCE.includes('app.inert = false; app.removeAttribute(\'aria-hidden\'); }\n  try { helpReassertBackgroundInert(); } catch { /* best effort */ }'), 'closeModal re-asserts Help-open inert');
  assert.ok(SOURCE.includes("function closePalette() {\n  $('#v3-palette').hidden = true;\n  const app = $('#v3-app'); if (app) { app.inert = false; app.removeAttribute('aria-hidden'); }\n  try { helpReassertBackgroundInert(); } catch { /* best effort */ }"), 'closePalette re-asserts Help-open inert');
  assert.ok(SOURCE.includes("function removeLockScreen() {") && SOURCE.includes("const app = $('#v3-app'); if (app) { app.inert = false; app.removeAttribute('aria-hidden'); }\n  try { helpReassertBackgroundInert(); } catch { /* best effort */ }"), 'removeLockScreen re-asserts Help-open inert');

  // Execute the pure predicate: drawer open wins; otherwise the Help marker wins.
  const fnMatch = SOURCE.match(/function helpSkipLinkShouldBeInert\(skipLink, drawerOpen\) \{[\s\S]*?\n\}/);
  assert.ok(fnMatch, 'helper source found');
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(`${fnMatch[0]}; globalThis.f = helpSkipLinkShouldBeInert;`, ctx);
  const marked = { inert: true, getAttribute: (name) => (name === 'data-help-bg-inert' ? '1' : null) };
  const plain = { inert: false, getAttribute: () => null };
  assert.equal(ctx.f(marked, false), true, 'Help-open marker keeps the skip link inert after a drawer-closed chrome sync');
  assert.equal(ctx.f(plain, false), false, 'no Help marker + drawer closed -> not inert');
  assert.equal(ctx.f(plain, true), true, 'open mobile drawer still inerts the skip link');
  assert.equal(ctx.f(null, false), false, 'no skip link -> no throw');
});

function loadFocusHarness(nowRef) {
  const start = SOURCE.indexOf('function helpCssAttr(');
  const end = SOURCE.indexOf('function helpBackgroundRoots(');
  assert.ok(start > 0 && end > start, 'extract the consecutive helpCssAttr/helpResolveOpener/helpReassertFocus block');
  const code = `${SOURCE.slice(start, end)}\n; globalThis.helpReassertFocus = helpReassertFocus; globalThis.helpResolveOpener = helpResolveOpener;`;
  const doc = { body: { tag: 'BODY' }, documentElement: { tag: 'HTML' }, activeElement: null };
  const nodes = new Map();
  doc.getElementById = (id) => nodes.get(id) || null;
  doc.querySelector = () => null;
  const ctx = {
    document: doc,
    HELP_UI_STATE: { open: false },
    helpFocusAfterRender: null,
    Date: { now: () => nowRef.value },
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  const makeNode = (id) => {
    const node = { id, focusCalls: 0 };
    node.focus = () => { node.focusCalls += 1; doc.activeElement = node; };
    return node;
  };
  return { ctx, doc, nodes, makeNode };
}

test('Help a11y residual B: the focus guard survives the first post-close mutation sync, re-focuses a poll-replaced opener, and expires only after its 6 s window', () => {
  // The source no longer clears the guard on a "not lost" sync.
  assert.equal(SOURCE.includes('if (!lost) { helpFocusAfterRender = null; return; }'), false, 'the first-sync guard clear is gone');
  assert.ok(SOURCE.includes('if (!lost) return;'), 'a live focus leaves the guard intact');
  assert.ok(SOURCE.includes('helpFocusAfterRender = { key: openerKey || helpOpenerKey(target), until: Date.now() + 6000 };'), 'close still arms a 6 s guard');
  assert.ok(SOURCE.includes("document.addEventListener('pointerdown', () => { if (!HELP_UI_STATE.open) helpFocusAfterRender = null; }, true);"), 'real pointer input still clears the guard');
  assert.ok(SOURCE.includes("if (!HELP_UI_STATE.open) { helpFocusAfterRender = null; return; }"), 'real key input still clears the guard');

  const nowRef = { value: 1_000_000 };
  const h = loadFocusHarness(nowRef);
  const first = h.makeNode('opener-1');
  h.nodes.set('opener-1', first);
  h.doc.activeElement = first;
  h.ctx.helpFocusAfterRender = { key: { id: 'opener-1' }, until: nowRef.value + 6000 };

  // First MutationObserver sync (~40 ms after close): focus is still on the
  // restored opener. The guard must NOT be cleared (this was the defect).
  h.ctx.helpReassertFocus();
  assert.equal(h.doc.activeElement, first, 'focus stays on the restored opener');
  assert.ok(h.ctx.helpFocusAfterRender, 'guard survives the first not-lost sync');
  assert.equal(h.ctx.helpFocusAfterRender.until, 1_006_000);

  // 1.8 s queue poll replaces the opener node and drops focus to <body>.
  h.nodes.delete('opener-1');
  const polled = h.makeNode('opener-1');
  h.nodes.set('opener-1', polled);
  h.doc.activeElement = h.doc.body;
  h.ctx.helpReassertFocus();
  assert.equal(h.doc.activeElement, polled, 'guard re-resolves the stable opener and restores focus after the poll');
  assert.equal(polled.focusCalls, 1);
  assert.ok(h.ctx.helpFocusAfterRender, 'guard remains armed inside the 6 s window');

  // Another poll inside the window is re-resolved too.
  h.nodes.delete('opener-1');
  const polled2 = h.makeNode('opener-1');
  h.nodes.set('opener-1', polled2);
  h.doc.activeElement = h.doc.body;
  h.ctx.helpReassertFocus();
  assert.equal(h.doc.activeElement, polled2, 'a second poll replacement within the window is re-resolved');

  // Focus ending up on some other live element must not be stolen.
  const other = h.makeNode('v3-input');
  h.doc.activeElement = other;
  h.ctx.helpReassertFocus();
  assert.equal(h.doc.activeElement, other, 'a different live focused element is never stolen');
  assert.ok(h.ctx.helpFocusAfterRender, 'guard stays until its window expires');

  // After the 6 s window the guard clears and does nothing more.
  nowRef.value = 1_006_001;
  h.doc.activeElement = h.doc.body;
  h.ctx.helpReassertFocus();
  assert.equal(h.ctx.helpFocusAfterRender, null, 'guard expires after the 6 s window');
  assert.equal(h.doc.activeElement, h.doc.body, 'expired guard no longer steals focus');

  // While Help is open the guard is inert (no focus theft behind the dialog).
  nowRef.value = 1_000_000;
  h.ctx.helpFocusAfterRender = { key: { id: 'opener-1' }, until: 1_006_000 };
  h.ctx.HELP_UI_STATE.open = true;
  h.doc.activeElement = h.doc.body;
  h.ctx.helpReassertFocus();
  assert.equal(h.doc.activeElement, h.doc.body, 'open Help: the guard does nothing');
  assert.ok(h.ctx.helpFocusAfterRender, 'open Help: the guard is not cleared by a sync');
});
