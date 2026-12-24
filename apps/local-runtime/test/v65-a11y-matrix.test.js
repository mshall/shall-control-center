// V6.5 §8 — real headless Chromium accessibility matrix against an isolated
// in-process runtime. Opt-in: default test runs skip this file.
//
//   SHALL_V65_A11Y_E2E=1 \
//   node --test apps/local-runtime/test/v65-a11y-matrix.test.js
//
// Optional overrides (defaults are repo-relative, so a plain run writes the
// committed evidence file and screenshot directory):
//   SHALL_PLAYWRIGHT_CORE_PATH=/path/to/node_modules/playwright-core
//   SHALL_V65_A11Y_EVIDENCE=reports/evidence/v65-a11y-matrix-2026-12-22.json
//   SHALL_V65_A11Y_SCREENSHOT_DIR=reports/screenshots
//
// This is AUTOMATED accessibility evidence from Chromium DOM metrics, computed
// styles and real keyboard input. It is NOT a VoiceOver/screen-reader or native
// WKWebView pass, and does not claim WCAG conformance.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN = process.env.SHALL_V65_A11Y_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const EVIDENCE_RAW = process.env.SHALL_V65_A11Y_EVIDENCE || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V65_A11Y_SCREENSHOT_DIR || '';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN ? loadPlaywright() : null;
const SKIP = !RUN
  ? 'opt-in V6.5 §8 a11y matrix: set SHALL_V65_A11Y_E2E=1 (playwright-core + Chromium required)'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1280, height: 820 },
  { width: 1024, height: 700 },
  { width: 820, height: 900 },
  { width: 600, height: 800 },
  { width: 390, height: 844 },
  { width: 320, height: 700 },
];
const THEMES = ['light', 'dark'];
const LOCALES = ['en', 'ar'];

// ---------------------------------------------------------------------------
// In-page measurements (serialized into the browser by page.evaluate).
// ---------------------------------------------------------------------------
function a11yPageMetrics() {
  const vw = innerWidth;
  const vh = innerHeight;
  const round = (n) => Math.round(n * 100) / 100;
  const rectOf = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) };
  };
  const shown = (el) => {
    if (!el || !el.isConnected) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    if (el.closest('[hidden]') || el.closest('[inert]')) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const inViewport = (el) => {
    if (!shown(el)) return false;
    const r = el.getBoundingClientRect();
    return r.right > 1 && r.left < vw - 1 && r.bottom > 1 && r.top < vh - 1;
  };
  const accessName = (el) => {
    if (!el) return '';
    const aria = (el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    if (aria) return aria;
    const labelledby = el.getAttribute('aria-labelledby');
    if (labelledby) {
      const txt = labelledby.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ').replace(/\s+/g, ' ').trim();
      if (txt) return txt;
    }
    if (el.labels && el.labels.length) {
      const txt = [...el.labels].map((l) => l.textContent || '').join(' ').replace(/\s+/g, ' ').trim();
      if (txt) return txt;
    }
    const txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    if (txt) return txt;
    const title = (el.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
    if (title) return title;
    return (el.getAttribute('placeholder') || '').replace(/\s+/g, ' ').trim();
  };

  // --- horizontal overflow: document, the scroll view and every shown element.
  const view = document.querySelector('#v3-view');
  const overflowEls = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!shown(el) || !inViewport(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > vw + 1 || r.left < -1) {
      if (overflowEls.length < 12) overflowEls.push({ tag: el.tagName.toLowerCase(), id: el.id || null, cls: String(el.className || '').slice(0, 60), left: Math.round(r.left), right: Math.round(r.right) });
    }
  }
  const widths = {
    innerWidth: vw,
    documentScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    viewScrollWidth: view ? view.scrollWidth : null,
    viewClientWidth: view ? view.clientWidth : null,
  };

  // --- sidebar / drawer state at rest.
  const sidebarEl = document.querySelector('#v3-sidebar');
  const sidebarRect = rectOf(sidebarEl);
  const sidebarInViewport = Boolean(sidebarRect && sidebarRect.right > 1 && sidebarRect.left < vw - 1 && sidebarRect.width > 0);
  const menuEl = document.querySelector('#v3-menu');
  const collapseEl = document.querySelector('#v3-collapse');
  // Two independent roving composites live in this aside:
  //   1. the sidebar navigation model ([data-sidebar-roving] controls), and
  //   2. the nested workspace tree/list ([data-tree-pane] row targets).
  // Count each scope separately; a generic [tabindex="0"] count mixes them.
  const sidebarRovingStops = [...document.querySelectorAll('#v3-sidebar [data-sidebar-roving][tabindex="0"]')];
  const treeRovingStops = [...document.querySelectorAll('#v3-sidebar [data-tree-pane] [data-tree-row-target][tabindex="0"]')];
  const sidebar = {
    inViewport: sidebarInViewport,
    rect: sidebarRect,
    inert: sidebarEl.hasAttribute('inert'),
    ariaHidden: sidebarEl.getAttribute('aria-hidden'),
    ariaLabel: (sidebarEl.getAttribute('aria-label') || '').trim(),
    dir: sidebarEl.getAttribute('dir'),
    lang: sidebarEl.getAttribute('lang'),
    mainInert: document.querySelector('#v3-main').hasAttribute('inert'),
    mainAriaHidden: document.querySelector('#v3-main').getAttribute('aria-hidden'),
    menuShown: inViewport(menuEl),
    menuExpanded: menuEl ? menuEl.getAttribute('aria-expanded') : null,
    collapseShown: inViewport(collapseEl),
    modesVisible: [...document.querySelectorAll('#v3-sidebar [data-sidebar-kind="mode"]')].filter(inViewport).length,
    modeLabels: [...document.querySelectorAll('#v3-sidebar [data-sidebar-kind="mode"] .sidebar-label')].map((e) => (e.textContent || '').trim()),
    entriesVisible: [...document.querySelectorAll('#v3-sidebar [data-sidebar-id]')].filter(inViewport).length,
    tabStopIds: sidebarRovingStops.map((e) => e.id || e.dataset.sidebarId || (e.dataset.sidebarToggle ? `toggle:${e.dataset.sidebarToggle}` : null) || e.dataset.sidebarSelect || null),
    treeTabStopIds: treeRovingStops.map((e) => e.dataset.treeRowTarget || null),
    skipLinkInert: Boolean(document.querySelector('.skip-link')?.hasAttribute('inert')),
  };

  const ariaCurrent = [...document.querySelectorAll('[aria-current]')].map((e) => ({ value: e.getAttribute('aria-current'), id: e.dataset?.sidebarId || e.id || null }));

  // --- headings: visible in the accessibility tree (offscreen scroll content
  // still counts; inert closed drawers do not).
  const headEls = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(shown);
  const headings = headEls.map((h) => ({ level: Number(h.tagName[1]), id: h.id || null, text: (h.innerText || h.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80) }));
  const headingSkips = [];
  for (let i = 1; i < headings.length; i++) {
    if (headings[i].level > headings[i - 1].level + 1) headingSkips.push(`${headings[i - 1].level}->${headings[i].level} ${headings[i].text}`);
  }

  // --- accessible names on visible interactives, including icon-only buttons.
  const interactiveSel = 'button, a[href], select, input:not([type="hidden"]), textarea, [role="button"], [role="tab"]';
  const interactives = [...document.querySelectorAll(interactiveSel)].filter(shown);
  const nameless = interactives.filter((el) => !accessName(el)).slice(0, 20).map((el) => ({ tag: el.tagName.toLowerCase(), id: el.id || null, cls: String(el.className || '').slice(0, 40) }));
  const shortcutButtonsNoAria = [...document.querySelectorAll('button')].filter((el) => shown(el) && !el.hasAttribute('aria-label') && (el.innerText || '').replace(/\s+/g, '').length <= 3).slice(0, 20).map((el) => ({ id: el.id || null, text: (el.innerText || '').trim() }));
  const iconControls = ['#v3-quick-theme', '#v3-quick-locale', '#v3-collapse', '#v3-menu', '#v3-panel-toggle', '#v3-palette-open', '#v3-send', '#v3-account-gear', '#v3-emergency-open']
    .map((sel) => { const el = document.querySelector(sel); if (!el || !inViewport(el)) return null; return { sel, ariaLabel: el.getAttribute('aria-label') || '', ok: Boolean((el.getAttribute('aria-label') || '').trim()) && !shortcutButtonsNoAria.some((b) => b.id === el.id) }; })
    .filter(Boolean);

  // --- composer / global controls with their accessible names.
  const composerSelectors = ['#v3-input', '#v3-send', '#v3-mode', '#v3-model', '#v3-permission', '#v3-goal-button', '#shall-pd-tools-trigger'];
  const composerControls = composerSelectors.map((sel) => {
    const el = document.querySelector(sel);
    return { sel, exists: Boolean(el), shown: el ? shown(el) : false, inViewport: el ? inViewport(el) : false, tag: el ? el.tagName.toLowerCase() : null, name: el ? accessName(el) : '', ariaLabel: el ? el.getAttribute('aria-label') : null, rect: rectOf(el) };
  });
  const inputEl = document.querySelector('#v3-input');
  const inputRect = rectOf(inputEl);
  const composer = {
    inputShown: shown(inputEl),
    inputInViewport: inViewport(inputEl),
    inputName: accessName(inputEl),
    inputRect,
    inputWithinViewportX: Boolean(inputRect && inputRect.left >= 0 && inputRect.right <= vw),
    controls: composerControls,
  };

  // --- contrast for all direct text nodes (and the composer placeholder).
  const parseColor = (s) => {
    if (!s) return null;
    let m = s.match(/rgba?\(([^)]+)\)/);
    if (m) { const a = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: a[0], g: a[1], b: a[2], a: a.length > 3 ? a[3] : 1 }; }
    m = s.match(/color\(srgb\s+([^)]+)\)/);
    if (m) { const a = m[1].split(/[ /]+/).filter(Boolean).map(Number); return { r: a[0] * 255, g: a[1] * 255, b: a[2] * 255, a: a.length > 3 ? a[3] : 1 }; }
    return null;
  };
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  const over = (top, bot) => ({ r: top.r * top.a + bot.r * (1 - top.a), g: top.g * top.a + bot.g * (1 - top.a), b: top.b * top.a + bot.b * (1 - top.a), a: 1 });
  const contrast = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
  const backgroundOf = (el) => {
    const chain = []; for (let n = el; n && n.nodeType === 1; n = n.parentElement) chain.push(n);
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = chain.length - 1; i >= 0; i--) {
      const b = parseColor(getComputedStyle(chain[i]).backgroundColor);
      if (b && b.a > 0) bg = over(b, bg);
    }
    return bg;
  };
  let contrastChecked = 0;
  const contrastFailures = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!shown(el) || el.closest('.sr-only')) continue;
    const direct = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue.trim()).join(' ').trim();
    if (!direct) continue;
    const cs = getComputedStyle(el);
    const fg0 = parseColor(cs.color); if (!fg0) continue;
    const bg = backgroundOf(el);
    const fg = fg0.a < 1 ? over(fg0, bg) : fg0;
    const ratio = contrast(fg, bg);
    const size = parseFloat(cs.fontSize); const weight = Number(cs.fontWeight) || 400;
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const need = large ? 3 : 4.5;
    contrastChecked += 1;
    if (ratio < need && contrastFailures.length < 20) contrastFailures.push({ tag: el.tagName.toLowerCase(), id: el.id || null, cls: String(el.className || '').slice(0, 50), text: direct.slice(0, 50), ratio: round(ratio), need, color: cs.color, bg: `rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)})`, fontSize: size, fontWeight: weight });
  }
  let placeholderContrast = null;
  if (inputEl && shown(inputEl)) {
    const ph = parseColor(getComputedStyle(inputEl, '::placeholder').color);
    if (ph) {
      const bg = backgroundOf(inputEl);
      const fg = ph.a < 1 ? over(ph, bg) : ph;
      placeholderContrast = { ratio: round(contrast(fg, bg)), need: 4.5 };
    }
  }

  // --- aria-labelledby references on shown elements resolve to real ids.
  const brokenLabelledby = [];
  for (const el of document.querySelectorAll('[aria-labelledby]')) {
    if (!shown(el)) continue;
    for (const id of (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)) {
      if (!document.getElementById(id) && brokenLabelledby.length < 12) brokenLabelledby.push(`${el.tagName.toLowerCase()}#${el.id || '-'}:${id}`);
    }
  }

  return {
    viewport: { width: vw, height: vh },
    theme: document.documentElement.dataset.theme,
    lang: document.documentElement.lang,
    dir: document.documentElement.dir,
    widths,
    overflowEls,
    sidebar,
    ariaCurrent,
    headings: {
      list: headings,
      skips: headingSkips,
      h1Count: headings.filter((h) => h.level === 1).length,
      firstLevel: headings.length ? headings[0].level : null,
      firstText: headings.length ? headings[0].text : '',
    },
    names: { interactiveCount: interactives.length, nameless, shortcutButtonsNoAria, iconControls },
    composer,
    contrast: { checked: contrastChecked, failures: contrastFailures },
    placeholderContrast,
    brokenLabelledby,
  };
}

async function activeSnapshot(page) {
  return page.evaluate(() => {
    const a = document.activeElement;
    if (!a) return null;
    const cs = getComputedStyle(a);
    const r = a.getBoundingClientRect();
    const box = a.closest('#v3-modal-box');
    return {
      key: a === document.body ? 'BODY' : (a.id ? `${a.tagName}#${a.id}` : (a.dataset?.sidebarId ? `${a.tagName}[${a.dataset.sidebarId}]` : `${a.tagName}|${(a.getAttribute('aria-label') || a.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 50)}`)),
      tag: a.tagName.toLowerCase(),
      id: a.id || null,
      sidebarId: a.dataset?.sidebarId || null,
      sidebarSelect: a.dataset?.sidebarSelect || null,
      sidebarToggle: a.dataset?.sidebarToggle || null,
      inSidebar: Boolean(a.closest('#v3-sidebar')),
      inModal: Boolean(box),
      isBody: a === document.body,
      visible: r.width > 0 && r.height > 0 && r.right > 1 && r.bottom > 1 && r.left < innerWidth - 1 && r.top < innerHeight - 1 && !a.closest('[inert]') && cs.display !== 'none' && cs.visibility !== 'hidden',
      outline: `${cs.outlineStyle} ${cs.outlineWidth}`,
    };
  });
}

async function tabSweep(page) {
  const stops = [];
  // Several workspace-tree controls legitimately share the same accessible
  // name ("Help: Unified Workspace tree"). Track element identity, not the
  // display key, so repeated names do not end the sweep before the composer.
  await page.evaluate(() => { window.__a11yTabSweepSeen = new WeakSet(); });
  try {
    for (let i = 0; i < 70; i++) {
      await page.keyboard.press('Tab');
      const info = await page.evaluate(() => {
        const a = document.activeElement;
        if (!a) return { isBody: true };
        const body = a === document.body;
        if (body) return { isBody: true };
        const seen = window.__a11yTabSweepSeen;
        if (seen.has(a)) return { cycle: true };
        seen.add(a);
        const cs = getComputedStyle(a);
        const r = a.getBoundingClientRect();
        let indicator = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2;
        if (!indicator && a.id === 'v3-input') {
          const c = a.closest('.composer');
          if (c) { const cc = getComputedStyle(c); if (cc.boxShadow !== 'none' && cc.boxShadow.includes('0px 0px 0px 3px')) indicator = true; }
        }
        if (!indicator && a.matches(':focus-visible')) {
          const p = a.parentElement;
          if (p && p.matches(':focus-within')) { const pc = getComputedStyle(p); if (pc.boxShadow !== 'none' && pc.boxShadow.includes('0px 0px 0px')) indicator = true; }
        }
        const aria = (a.getAttribute('aria-label') || '').trim();
        const name = aria || (a.innerText || a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60) || (a.getAttribute('title') || '');
        const key = a.id ? `${a.tagName}#${a.id}` : (a.dataset?.sidebarId ? `${a.tagName}[${a.dataset.sidebarId}]` : `${a.tagName}|${(aria || a.innerText || '').replace(/\s+/g, ' ').slice(0, 50)}`);
        return {
          key, tag: a.tagName.toLowerCase(), id: a.id || null, sidebarId: a.dataset?.sidebarId || null,
          inSidebar: Boolean(a.closest('#v3-sidebar')), inModal: Boolean(a.closest('#v3-modal-box')),
          visible: r.width > 0 && r.height > 0 && r.right > 1 && r.bottom > 1 && r.left < innerWidth - 1 && r.top < innerHeight - 1 && !a.closest('[inert]') && cs.display !== 'none' && cs.visibility !== 'hidden',
          indicator, name: name.trim(), isBody: body,
        };
      });
      if (info.isBody) continue;
      if (info.cycle) break;
      stops.push(info);
      if (stops.length >= 70) break;
    }
  } finally {
    await page.evaluate(() => { delete window.__a11yTabSweepSeen; }).catch(() => {});
  }
  return stops;
}

async function modalSnapshot(page) {
  return page.evaluate(() => {
    const overlay = document.querySelector('#v3-modal');
    const box = document.querySelector('#v3-modal-box');
    const labelId = box.getAttribute('aria-labelledby');
    const title = labelId ? document.getElementById(labelId) : null;
    const f = [...box.querySelectorAll('button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((e) => e.offsetParent !== null);
    const key = (e) => !e ? null : (e.id ? `${e.tagName}#${e.id}` : `${e.tagName}|${(e.getAttribute('aria-label') || e.innerText || e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 70)}`);
    const a = document.activeElement;
    return {
      open: Boolean(overlay && !overlay.hidden),
      role: box.getAttribute('role'),
      ariaModal: box.getAttribute('aria-modal'),
      labelledbyRef: labelId,
      label: title ? (title.innerText || title.textContent || '').trim() : '',
      focusables: f.length,
      first: key(f[0]),
      last: key(f[f.length - 1]),
      active: key(a),
      activeInDialog: box.contains(a),
      activeIsBox: a === box,
      appInert: document.querySelector('#v3-app').hasAttribute('inert'),
      appAriaHidden: document.querySelector('#v3-app').getAttribute('aria-hidden'),
      documentScrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
}

async function checkModalDialog(page, { openerId, name }) {
  // The opener has been focused and activated with the keyboard before this call.
  const s = await modalSnapshot(page);
  assert.equal(s.open, true, `${name}: modal is open`);
  assert.equal(s.role, 'dialog', `${name}: role=dialog`);
  assert.equal(s.ariaModal, 'true', `${name}: aria-modal=true`);
  assert.ok(s.label, `${name}: aria-labelledby resolves to a label`);
  assert.ok(s.focusables >= 1, `${name}: has visible focusable controls`);
  assert.equal(s.activeInDialog, true, `${name}: focus is inside the dialog on open (${s.active})`);
  assert.equal(s.activeIsBox, true, `${name}: the dialog container holds initial focus`);
  assert.equal(s.appInert, true, `${name}: app is inert while the modal is open`);
  assert.equal(s.appAriaHidden, 'true', `${name}: app is aria-hidden while the modal is open`);
  assert.ok(s.documentScrollWidth <= s.innerWidth + 1, `${name}: modal adds no horizontal overflow`);

  await page.keyboard.press('Shift+Tab');
  let a = await activeSnapshot(page);
  assert.equal(a.inModal, true, `${name}: Shift+Tab from the dialog container stays inside`);
  assert.equal(a.key, s.last, `${name}: Shift+Tab from the container lands on the last focusable (${s.last})`);

  await page.keyboard.press('Tab');
  a = await activeSnapshot(page);
  assert.equal(a.inModal, true, `${name}: Tab from the last focusable wraps inside`);
  assert.equal(a.key, s.first, `${name}: Tab from the last wraps to the first focusable (${s.first})`);

  if (s.focusables > 1) {
    await page.keyboard.press('Tab');
    a = await activeSnapshot(page);
    assert.equal(a.inModal, true, `${name}: next Tab remains inside the dialog`);
    assert.notEqual(a.key, s.first, `${name}: next Tab advances to another control`);
  }

  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('#v3-modal').hidden, null, { timeout: 15000 });
  const after = await page.evaluate(() => ({
    activeId: document.activeElement?.id || null,
    appInert: document.querySelector('#v3-app').hasAttribute('inert'),
    appAriaHidden: document.querySelector('#v3-app').getAttribute('aria-hidden'),
    overlayHidden: document.querySelector('#v3-modal').hidden,
  }));
  assert.equal(after.overlayHidden, true, `${name}: Escape closes the modal`);
  assert.equal(after.activeId, openerId, `${name}: Escape restores focus to its opener (#${openerId})`);
  assert.equal(after.appInert, false, `${name}: closing releases app inert`);
  assert.equal(after.appAriaHidden, null, `${name}: closing releases app aria-hidden`);
  return { roleDialog: true, ariaModal: true, labelledbyResolved: true, appInert: true, initialFocusInDialog: true, shiftTabWrapsToLast: true, tabWrapsToFirst: true, escapeCloses: true, escapeRestoresOpener: openerId, focusableCount: s.focusables };
}

async function toolsSnapshot(page) {
  return page.evaluate(() => {
    const panel = document.querySelector('#shall-pd-tools-panel');
    const trigger = document.querySelector('#shall-pd-tools-trigger');
    const labelId = panel.getAttribute('aria-labelledby');
    const title = labelId ? document.getElementById(labelId) : null;
    const a = document.activeElement;
    const f = [...panel.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((e) => e.offsetParent !== null);
    return {
      open: !panel.hidden,
      role: panel.getAttribute('role'),
      ariaModal: panel.getAttribute('aria-modal'),
      label: title ? (title.innerText || '').trim() : '',
      expanded: trigger.getAttribute('aria-expanded'),
      controlsMatch: trigger.getAttribute('aria-controls') === panel.id && trigger.getAttribute('aria-controls') === 'shall-pd-tools-panel',
      activeId: a?.id || null,
      activeInPanel: panel.contains(a),
      focusables: f.length,
      documentScrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
}

const shareSnapshot = (page) => page.evaluate(() => {
  const section = document.querySelector('#v3-share-section');
  if (!section) return { exists: false };
  const tabs = [...section.querySelectorAll('[role="tab"]')];
  const panels = [...section.querySelectorAll('[role="tabpanel"]')];
  return {
    exists: true,
    shown: Boolean(section.offsetParent !== null),
    role: section.getAttribute('role'),
    ariaModal: section.getAttribute('aria-modal'),
    tabs: tabs.map((t) => ({ id: t.id, selected: t.getAttribute('aria-selected'), tabIndex: t.tabIndex, controls: t.getAttribute('aria-controls'), controlsExists: Boolean(document.getElementById(t.getAttribute('aria-controls') || '')) })),
    panels: panels.map((p) => ({ id: p.id, hidden: p.hidden, labelledby: p.getAttribute('aria-labelledby'), labelledbyResolves: Boolean(document.getElementById(p.getAttribute('aria-labelledby') || '')) })),
    activeId: document.activeElement?.id || null,
  };
});

let MATRIX_SCREENSHOT_DIR = '';
let MATRIX_SCREENSHOT_RECORD = null;
async function screenshot(page, name) {
  mkdirSync(MATRIX_SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(MATRIX_SCREENSHOT_DIR, name) });
  MATRIX_SCREENSHOT_RECORD.push(name);
}

// Reusable surface checks: emergency + repair modal dialogs, the non-modal
// tools picker dialog, and the inline Sharing settings tablist. Called for
// every matrix cell.
async function runDialogsAndShare(page, { width, height, theme, locale }) {
  const out = { emergency: null, repair: null, tools: null, share: null };

  // --- Emergency controls: #v3-modal (role=dialog aria-modal=true).
  await page.locator('#v3-emergency-open').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.querySelector('#v3-modal').hidden && Boolean(document.querySelector('#v3-modal-box [data-emergency-surface]')), null, { timeout: 20000 });
  await page.waitForFunction(() => [...document.querySelectorAll('[data-emergency-state]')].some((e) => ['ready', 'unavailable', 'error', 'blocked'].includes(e.getAttribute('data-emergency-state'))), null, { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(160);
  if (width === 1440 && height === 900 && theme === 'light' && locale === 'en') await screenshot(page, 'v65-a11y-matrix-dialog-emergency-1440x900-light-en.png');
  out.emergency = await checkModalDialog(page, { openerId: 'v3-emergency-open', name: 'emergency' });

  // --- Tools picker: role=dialog but NOT modal (aria-haspopup, no aria-modal).
  await page.locator('#shall-pd-tools-trigger').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => { const p = document.querySelector('#shall-pd-tools-panel'); return p && !p.hidden; }, null, { timeout: 20000 });
  let ts = await toolsSnapshot(page);
  assert.equal(ts.open, true, 'tools: panel opens');
  assert.equal(ts.role, 'dialog', 'tools: panel is role=dialog');
  assert.equal(ts.ariaModal, null, 'tools: panel is explicitly non-modal (no aria-modal attribute)');
  assert.ok(ts.label, 'tools: aria-labelledby resolves to a name');
  assert.equal(ts.expanded, 'true', 'tools: trigger aria-expanded=true');
  assert.equal(ts.controlsMatch, true, 'tools: trigger aria-controls points at the panel');
  assert.equal(ts.activeId, 'shall-pd-tools-search', 'tools: opening focuses its search field');
  assert.equal(ts.activeInPanel, true, 'tools: initial focus is inside the dialog');
  assert.ok(ts.documentScrollWidth <= ts.innerWidth + 1, 'tools: no horizontal overflow');
  if (width === 1440 && height === 900 && theme === 'light' && locale === 'en') await screenshot(page, 'v65-a11y-matrix-dialog-tools-1440x900-light-en.png');

  let leftToComposer = false; let tabSteps = 0;
  for (; tabSteps < 6; tabSteps++) {
    await page.keyboard.press('Tab');
    const a = await activeSnapshot(page);
    if (a.id === 'v3-input') { leftToComposer = true; break; }
  }
  assert.equal(leftToComposer, true, 'tools: non-modal — Tab leaves the panel and reaches the composer textarea');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('#shall-pd-tools-panel').hidden, null, { timeout: 15000 });
  let afterTools = await page.evaluate(() => ({ activeId: document.activeElement?.id || null, expanded: document.querySelector('#shall-pd-tools-trigger').getAttribute('aria-expanded') }));
  assert.equal(afterTools.expanded, 'false', 'tools: Escape closes and resets aria-expanded');
  assert.equal(afterTools.activeId, 'shall-pd-tools-trigger', 'tools: Escape restores focus to the trigger');
  // Escape while focus is inside the panel must close it too.
  await page.locator('#shall-pd-tools-trigger').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.querySelector('#shall-pd-tools-panel').hidden, null, { timeout: 15000 });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('#shall-pd-tools-panel').hidden, null, { timeout: 15000 });
  afterTools = await page.evaluate(() => ({ activeId: document.activeElement?.id || null, expanded: document.querySelector('#shall-pd-tools-trigger').getAttribute('aria-expanded') }));
  assert.equal(afterTools.activeId, 'shall-pd-tools-trigger', 'tools: Escape from inside restores focus');
  out.tools = { roleDialog: true, nonModal: true, labelledbyResolved: true, ariaExpanded: true, ariaControls: true, initialFocusInDialog: true, tabLeavesToComposer: true, tabStepsToComposer: tabSteps + 1, escapeCloses: true, escapeRestoresTrigger: true, trapFocus: false };

  // --- Settings -> Sharing (inline card, NOT a dialog) and Repair modal.
  if (width <= 980) {
    await page.locator('#v3-menu').click();
    await page.waitForFunction(() => document.querySelector('#v3-app').classList.contains('sidebar-open'), null, { timeout: 15000 });
    await page.waitForTimeout(250);
    await page.locator('#v3-account-gear').click();
  } else {
    await page.locator('#v3-account-gear').click();
  }
  await page.waitForSelector('#v3-runtime-repairs', { state: 'attached', timeout: 30000 });
  await page.waitForSelector('#v3-share-section', { state: 'attached', timeout: 30000 });
  await page.waitForTimeout(180);
  if (width <= 980) {
    const closed = await page.evaluate(() => ({ sidebarOpen: document.querySelector('#v3-app').classList.contains('sidebar-open'), sidebarInert: document.querySelector('#v3-sidebar').hasAttribute('inert'), mainInert: document.querySelector('#v3-main').hasAttribute('inert') }));
    assert.equal(closed.sidebarOpen, false, 'settings: navigating from the drawer closes it');
    assert.equal(closed.sidebarInert, true, 'settings: the closed mobile sidebar is inert again');
    assert.equal(closed.mainInert, false, 'settings: main is interactive again');
  }

  // Settings heading order did not introduce a skipped level.
  const settingsHeadings = await page.evaluate(() => {
    const hs = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter((h) => !h.closest('[inert]') && !h.closest('[hidden]') && getComputedStyle(h).display !== 'none' && h.getBoundingClientRect().width > 0);
    return hs.map((h) => ({ level: Number(h.tagName[1]), text: (h.innerText || '').trim().slice(0, 40) }));
  });
  const settingsSkips = [];
  for (let i = 1; i < settingsHeadings.length; i++) if (settingsHeadings[i].level > settingsHeadings[i - 1].level + 1) settingsSkips.push(`${settingsHeadings[i - 1].level}->${settingsHeadings[i].level} ${settingsHeadings[i].text}`);
  assert.deepEqual(settingsSkips, [], 'settings: heading levels do not skip');
  assert.ok(settingsHeadings.some((h) => h.level === 1), 'settings: has an h1');

  // Sharing is an inline Settings card with a tablist; it is not a dialog.
  const share = await shareSnapshot(page);
  assert.equal(share.exists, true, 'share: card exists');
  assert.equal(share.shown, true, 'share: card is shown');
  assert.equal(share.role, null, 'share: inline card has no dialog role');
  assert.equal(share.ariaModal, null, 'share: no fake aria-modal on the inline card');
  assert.equal(share.tabs.length, 2, 'share: two role=tab controls');
  assert.equal(share.panels.length, 2, 'share: two role=tabpanel regions');
  assert.equal(share.tabs.filter((t) => t.selected === 'true').length, 1, 'share: exactly one tab selected');
  assert.equal(share.tabs.filter((t) => t.tabIndex === 0).length, 1, 'share: exactly one tab stop (roving tabindex)');
  assert.equal(share.tabs.find((t) => t.selected === 'true')?.tabIndex, 0, 'share: selected tab owns the tab stop');
  for (const t of share.tabs) assert.equal(t.controlsExists, true, `share: tab ${t.id} aria-controls resolves`);
  for (const p of share.panels) {
    assert.equal(p.labelledbyResolves, true, `share: panel ${p.id} aria-labelledby resolves`);
    assert.equal(p.hidden, share.tabs.find((t) => t.controls === p.id)?.selected !== 'true', `share: panel ${p.id} visibility matches selection`);
  }
  if (width === 1440 && height === 900 && theme === 'light' && locale === 'en') {
    await page.locator('#v3-share-tab-owner').scrollIntoViewIfNeeded();
    await screenshot(page, 'v65-a11y-matrix-share-tablist-1440x900-light-en.png');
  }
  await page.locator('#v3-share-tab-owner').focus();
  await page.keyboard.press('ArrowRight');
  let sh = await shareSnapshot(page);
  assert.equal(sh.tabs.find((t) => t.id === 'v3-share-tab-mine')?.selected, 'true', 'share: ArrowRight selects Shared with me');
  assert.equal(sh.activeId, 'v3-share-tab-mine', 'share: focus moves to the newly selected tab');
  await page.waitForTimeout(350); // let the async Shared-with-me load re-render Settings
  sh = await shareSnapshot(page);
  assert.equal(sh.tabs.find((t) => t.id === 'v3-share-tab-mine')?.selected, 'true', 'share: selection survives the async load');
  assert.equal(sh.activeId, 'v3-share-tab-mine', 'share: focus survives the async Settings re-render');
  await page.keyboard.press('ArrowLeft');
  sh = await shareSnapshot(page);
  assert.equal(sh.tabs.find((t) => t.id === 'v3-share-tab-owner')?.selected, 'true', 'share: ArrowLeft selects Shares I manage');
  assert.equal(sh.activeId, 'v3-share-tab-owner', 'share: ArrowLeft moves focus back');
  out.share = { inlineCardNotDialog: true, roleDialog: false, tabs: 2, panels: 2, oneSelectedTab: true, rovingTabindex: true, ariaControlsResolve: true, ariaLabelledbyResolve: true, arrowRightSwitches: true, arrowLeftSwitches: true, focusSurvivesAsyncReload: true };

  // --- Repair: #v3-modal (wide) with trap + restore + Escape.
  const repairBtn = page.locator('#v3-runtime-repairs');
  await repairBtn.scrollIntoViewIfNeeded();
  await repairBtn.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.querySelector('#v3-modal').hidden && Boolean(document.querySelector('#v3-repair-surface')), null, { timeout: 20000 });
  await page.waitForTimeout(300); // let the read-only audit GET finish re-rendering the panel
  if (width === 1440 && height === 900 && theme === 'light' && locale === 'en') await screenshot(page, 'v65-a11y-matrix-dialog-repair-1440x900-light-en.png');
  out.repair = await checkModalDialog(page, { openerId: 'v3-runtime-repairs', name: 'repair' });

  return out;
}

// ---------------------------------------------------------------------------
// The opt-in matrix test.
// ---------------------------------------------------------------------------
test('V6.5 §8 accessibility matrix — headless Chromium, 7 viewports × light/dark × en/ar', { skip: SKIP, timeout: 900000 }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : join(ROOT, 'reports/evidence/v65-a11y-matrix-2026-12-22.json');
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : join(ROOT, 'reports/screenshots');

  const evidence = {
    kind: 'v65-a11y-matrix',
    title: 'V6.5 §8 — automated accessibility matrix (real headless Chromium, isolated temp runtime)',
    branch: 'swarm/v65-a11y-matrix',
    base: '816cf38',
    startedAt,
    finishedAt: null,
    node: process.version,
    browser: null,
    playwright: null,
    optIn: 'SHALL_V65_A11Y_E2E=1',
    runtime: { tempDataDir: true, db: ':memory:', scheduler: false, port: 0 },
    method: 'Automated DOM metrics + computed styles + real keyboard input in headless Chromium. NOT a screen-reader/VoiceOver audit, not native WKWebView, not a WCAG conformance claim.',
    matrix: { viewports: VIEWPORTS, themes: THEMES, locales: LOCALES, combinations: VIEWPORTS.length * THEMES.length * LOCALES.length, results: [] },
    reducedMotion: null,
    defectsFoundAndFixed: [],
    screenshots: [],
    limitations: [
      'Headless Chromium only. No VoiceOver/screen-reader speech-order, no physical phone, no native macOS WKWebView and no real OS pointer/keyboard pass.',
      'Contrast is computed from getComputedStyle text/background colours (alpha composited through ancestors); gradients/images, canvas text and user zoom/reflow beyond the 7 listed viewports are not covered.',
      'Keyboard checks use Playwright keyboard events (trusted CDP input) and measured focus order/styles; they do not claim every possible assistive technology or operator-key combination.',
      'The Tools picker is a NON-MODAL role=dialog popover: it has no aria-modal and intentionally does not trap Tab (Tab reaches the composer). Escape closes it and restores focus to #shall-pd-tools-trigger.',
      'Sharing & access is an inline Settings card with role=tablist/tab/tabpanel, not a dialog: dialog trap/restore/Escape is not applicable; tab semantics, roving tabindex, Arrow/Home/End target behaviour and focus retention across the async Shared-with-me reload are asserted instead.',
      'The matrix asserts the Chat home route (one aria-current=mode:chat). Settings deliberately has zero aria-current (outside the sidebar model IA); the keyboard flow additionally asserts exactly one aria-current after navigating to Code via keyboard.',
      'Reduced-motion is checked in two extra contexts (1440 light/en and 390 dark/ar), not in all 28 combinations.',
      'Arabic localisation is partial by design (existing shell foundation): body/form copy remains English in many places; the matrix asserts lang/dir, sidebar labels and heading order, not full translation.',
      'No broad automated rule engine (axe-core) is bundled; these are explicit checks written for this task, including computed contrast, focus indicators, ARIA reference integrity and dialog keyboard behaviour.',
    ],
    ok: false,
  };

  MATRIX_SCREENSHOT_DIR = screenshotDir;
  MATRIX_SCREENSHOT_RECORD = evidence.screenshots;

  // Isolate the SHALL_* environment: never read the owner's runtime data.
  const savedShallEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')) .map((k) => [k, process.env[k]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'v65-a11y-matrix@shall.test';
  process.env.SHALL_OWNER_NAME = 'V65 A11y Matrix Owner';

  let tempBase = null;
  let server = null;
  let browser = null;

  try {
    const { createApp } = await import('../src/app.js');
    const { initializeInstall } = await import('../../../scripts/shall-updates.mjs');
    const { serve } = await import('@hono/node-server');

    tempBase = mkdtempSync(join(tmpdir(), 'shall-v65-a11y-matrix-'));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    const installRoot = join(tempBase, 'install');
    const init = initializeInstall({ root: installRoot, version: '1.0.0', channel: 'stable', dataSchemaVersion: 1, files: { 'main.js': 'export const version = "1.0.0";\n' } });
    assert.equal(init.ok, true, `initializeInstall: ${JSON.stringify(init)}`);
    process.env.SHALL_UPDATE_ROOT = installRoot;

    const runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false });
    const ws = runtime.bootstrap.workspaceId;
    server = serve({ fetch: runtime.app.fetch, port: 0, hostname: '127.0.0.1' });
    await once(server, 'listening');
    const port = server.address().port;
    evidence.runtime.port = port;
    const base = `http://127.0.0.1:${port}`;

    const requestJson = async (path, { method = 'GET', body } = {}) => {
      const res = await fetch(base + path, { method, headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      let json = null; try { json = await res.json(); } catch { /* non-JSON */ }
      return { status: res.status, body: json };
    };
    const projectRes = await requestJson('/api/v1/projects', { method: 'POST', body: { workspaceId: ws, name: 'V65 Accessibility Matrix Project' } });
    assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
    const projectId = projectRes.body.project.id;
    const goalRes = await requestJson('/api/v1/goals', { method: 'POST', body: { projectId, title: 'Ship the accessibility matrix', objective: 'Automated V6.5 §8 evidence', acceptanceCriteria: [{ text: 'Matrix verified' }], priority: 'normal' } });
    assert.equal(goalRes.status, 201, JSON.stringify(goalRes.body));
    await requestJson(`/api/v1/goals/${goalRes.body.goal.id}/activate`, { method: 'POST', body: {} });

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    try { const req = createRequire(import.meta.url); evidence.playwright = req('playwright-core/package.json').version; } catch { evidence.playwright = 'unknown'; }

    const chatUrl = `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectId)}`;

    const waitBoot = async (page) => {
      await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
      await page.waitForFunction(() => Boolean(document.querySelector('#v3-sidebar [data-sidebar-id="mode:chat"]')), null, { timeout: 30000 });
      await page.waitForFunction(() => Boolean(document.querySelector('#shall-pd-tools-trigger')) && !document.querySelector('#v3-tools-picker .composer-tools-loading'), null, { timeout: 30000 });
      await page.waitForFunction(() => Boolean(document.querySelector('#v3-view h1, #v3-view h2')), null, { timeout: 30000 });
      await page.waitForFunction(() => document.querySelector('#v3-account-button') && !document.querySelector('#v3-account-button').innerText.includes('Account status'), null, { timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(160);
    };

    const createComboPage = async ({ width, height, theme, locale, reducedMotion = 'no-preference' }) => {
      const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: theme === 'dark' ? 'dark' : 'light', reducedMotion });
      await ctx.addInitScript(([t, l]) => {
        try { localStorage.setItem('shall.v3.theme', t); localStorage.setItem('shall.v3.locale', l); } catch { /* about:blank */ }
      }, [theme, locale]);
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
      page.on('console', (msg) => { if (msg.type() === 'error') errors.push(`console: ${msg.text()}`); });
      page.on('response', (res) => { if (res.status() >= 400) errors.push(`http ${res.status()}: ${res.url()}`); });
      await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
      await waitBoot(page);
      return { ctx, page, errors };
    };

    const totals = { tabStops: 0, contrastTextNodes: 0, contrastFailures: 0, dialogsTested: 0, screenshots: 0 };

    for (const theme of THEMES) {
      for (const locale of LOCALES) {
        for (const { width, height } of VIEWPORTS) {
          const { ctx, page, errors } = await createComboPage({ width, height, theme, locale });
          try {
            const label = `${width}x${height} ${theme} ${locale}`;
            const m = await page.evaluate(a11yPageMetrics);
            const mobile = width <= 980;
            const checks = {};

            // ----- theme / locale / direction.
            assert.equal(m.theme, theme, `${label}: data-theme`);
            assert.equal(m.lang, locale, `${label}: html lang`);
            assert.equal(m.dir, locale === 'ar' ? 'rtl' : 'ltr', `${label}: html dir`);

            // ----- no horizontal overflow (document, scroll view, shown elements).
            assert.ok(m.widths.documentScrollWidth <= m.widths.innerWidth + 1, `${label}: documentElement scrollWidth ${m.widths.documentScrollWidth} > ${m.widths.innerWidth}`);
            assert.ok(m.widths.bodyScrollWidth <= m.widths.innerWidth + 1, `${label}: body scrollWidth ${m.widths.bodyScrollWidth} > ${m.widths.innerWidth}`);
            assert.ok(m.widths.viewScrollWidth <= m.widths.viewClientWidth + 1, `${label}: #v3-view overflows horizontally (${m.widths.viewScrollWidth} > ${m.widths.viewClientWidth})`);
            assert.deepEqual(m.overflowEls, [], `${label}: shown elements cross the viewport horizontally`);
            checks.overflow = { ...m.widths, visibleOverflowElements: 0 };

            // ----- sidebar at rest / drawer closed state.
            assert.ok(m.sidebar.ariaLabel.length > 0, `${label}: sidebar landmark has an accessible name`);
            assert.equal(m.sidebar.mainInert, false, `${label}: main is not inert at rest`);
            assert.equal(m.sidebar.skipLinkInert, false, `${label}: skip link is not inert at rest`);
            if (mobile) {
              assert.equal(m.sidebar.inViewport, false, `${label}: mobile sidebar is off-canvas at rest`);
              assert.equal(m.sidebar.inert, true, `${label}: closed mobile sidebar is inert (no off-screen tab stops)`);
              assert.equal(m.sidebar.ariaHidden, 'true', `${label}: closed mobile sidebar is aria-hidden`);
              assert.equal(m.sidebar.menuShown, true, `${label}: the drawer trigger is visible`);
              assert.equal(m.sidebar.modesVisible, 0, `${label}: hidden drawer entries are not exposed at rest`);
            } else {
              assert.equal(m.sidebar.inViewport, true, `${label}: desktop sidebar is visible`);
              assert.equal(m.sidebar.inert, false, `${label}: desktop sidebar is not inert`);
              assert.equal(m.sidebar.ariaHidden, null, `${label}: desktop sidebar is not aria-hidden`);
              assert.equal(m.sidebar.menuShown, false, `${label}: mobile menu trigger is hidden on desktop`);
              assert.equal(m.sidebar.modesVisible, 4, `${label}: four mode entries are visible`);
              // The sidebar groups scroll inside the viewport at short heights
              // (e.g. 1024x700), so only the leading destinations intersect now.
              assert.ok(m.sidebar.entriesVisible >= 3, `${label}: sidebar destinations are visible (${m.sidebar.entriesVisible})`);
              const expectModes = locale === 'ar' ? ['الدردشة', 'الكود', 'استوديو الألعاب', 'المتجر'] : ['Chat', 'Code', 'Game Studio', 'Marketplace'];
              assert.deepEqual(m.sidebar.modeLabels, expectModes, `${label}: localized mode labels`);
            }
            assert.equal(m.sidebar.tabStopIds.length, 1, `${label}: exactly one roving sidebar tab stop`);
            assert.deepEqual(m.sidebar.treeTabStopIds.length, 1, `${label}: the workspace tree keeps its own single roving tab stop`);
            assert.ok(m.sidebar.treeTabStopIds[0], `${label}: the workspace tree roving stop is a real row target`);

            // ----- aria-current exactly one (page).
            const pageCurrent = m.ariaCurrent.filter((c) => c.value === 'page');
            assert.equal(pageCurrent.length, 1, `${label}: exactly one aria-current=page`);
            assert.deepEqual(pageCurrent.map((c) => c.id), ['mode:chat'], `${label}: aria-current is the chat mode at boot`);
            assert.equal(m.ariaCurrent.length, 1, `${label}: no stale aria-current values`);

            // ----- headings: one h1 first, no skipped levels.
            assert.equal(m.headings.h1Count, 1, `${label}: exactly one h1`);
            assert.equal(m.headings.firstLevel, 1, `${label}: first heading is h1 (got h${m.headings.firstLevel} ${m.headings.firstText})`);
            assert.deepEqual(m.headings.skips, [], `${label}: heading levels skip`);
            assert.ok(m.headings.firstText.length > 0, `${label}: h1 has text`);
            checks.headings = { count: m.headings.list.length, h1Count: 1, firstLevel: 1, skips: 0 };

            // ----- accessible names on every shown interactive, icon-only buttons, labels.
            assert.deepEqual(m.names.nameless, [], `${label}: shown interactive elements without an accessible name`);
            assert.deepEqual(m.names.shortcutButtonsNoAria, [], `${label}: short/icon-only buttons without aria-label`);
            for (const ic of m.names.iconControls) assert.equal(ic.ok, true, `${label}: icon control ${ic.sel} needs aria-label`);
            assert.ok(m.names.iconControls.length >= 4, `${label}: expected visible icon controls`);
            assert.deepEqual(m.brokenLabelledby, [], `${label}: broken aria-labelledby references`);
            checks.names = { interactives: m.names.interactiveCount, nameless: 0, iconOnlyMissingAriaLabel: 0 };
            checks.composer = {
              inputAccessibleName: m.composer.inputName,
              inputShown: m.composer.inputShown,
              inputInViewport: m.composer.inputInViewport && m.composer.inputWithinViewportX,
              controls: m.composer.controls.filter((c) => c.shown).map((c) => ({ sel: c.sel, name: c.name })),
            };
            assert.equal(m.composer.inputShown, true, `${label}: composer textarea is shown`);
            assert.equal(m.composer.inputInViewport, true, `${label}: composer textarea is in the viewport`);
            assert.equal(m.composer.inputWithinViewportX, true, `${label}: composer textarea is fully inside the viewport width`);
            assert.ok(m.composer.inputName.length > 0, `${label}: composer textarea has an accessible name`);
            for (const sel of ['#v3-input', '#v3-send', '#v3-mode', '#v3-permission', '#shall-pd-tools-trigger']) {
              const c = m.composer.controls.find((x) => x.sel === sel);
              assert.ok(c && c.shown, `${label}: composer control ${sel} is shown`);
              assert.ok(c.name.length > 0, `${label}: composer control ${sel} has no accessible name`);
            }

            // ----- computed text contrast + placeholder.
            assert.equal(m.contrast.failures.length, 0, `${label}: contrast failures ${JSON.stringify(m.contrast.failures.slice(0, 3))}`);
            assert.ok(m.contrast.checked >= 10, `${label}: contrast checked only ${m.contrast.checked} text nodes`);
            assert.ok(m.placeholderContrast && m.placeholderContrast.ratio >= 4.5, `${label}: composer placeholder contrast ${JSON.stringify(m.placeholderContrast)}`);
            checks.contrast = { textNodesChecked: m.contrast.checked, failures: 0, placeholderRatio: m.placeholderContrast.ratio };
            totals.contrastTextNodes += m.contrast.checked; totals.contrastFailures += m.contrast.failures.length;

            // ----- 7-viewport screenshot sample: light/en and dark/ar for every viewport.
            if ((theme === 'light' && locale === 'en') || (theme === 'dark' && locale === 'ar')) {
              await screenshot(page, `v65-a11y-matrix-${width}x${height}-${theme}-${locale}.png`);
            }

            // ----- real keyboard Tab sweep: every stop visible, named, with a focus indicator.
            const tabs = await tabSweep(page);
            const tabIds = tabs.map((x) => x.id || x.sidebarId || x.key).filter(Boolean);
            assert.ok(tabs.length >= 12, `${label}: tab sweep found only ${tabs.length} stops: ${tabIds.join(', ')}`);
            assert.ok(tabs.every((x) => x.visible), `${label}: a tab stop is not visible/in viewport: ${JSON.stringify(tabs.filter((x) => !x.visible).slice(0, 3))}`);
            assert.ok(tabs.every((x) => x.indicator), `${label}: a tab stop has no visible focus indicator: ${JSON.stringify(tabs.filter((x) => !x.indicator).slice(0, 3))}`);
            assert.ok(tabs.every((x) => x.name.length > 0), `${label}: a tab stop has no accessible name: ${JSON.stringify(tabs.filter((x) => !x.name).slice(0, 3))}`);
            assert.ok(tabs.some((x) => x.id === 'v3-input'), `${label}: Tab never reaches #v3-input`);
            assert.ok(tabs.some((x) => x.id === 'v3-send'), `${label}: Tab never reaches #v3-send`);
            assert.ok(tabs.some((x) => x.id === 'v3-mode'), `${label}: Tab never reaches #v3-mode`);
            if (mobile) assert.ok(tabs.every((x) => !x.inSidebar), `${label}: Tab enters the closed mobile sidebar: ${JSON.stringify(tabs.filter((x) => x.inSidebar).slice(0, 2))}`);
            else assert.ok(tabs.some((x) => x.inSidebar), `${label}: Tab never reaches the desktop sidebar`);
            totals.tabStops += tabs.length;
            checks.tabOrder = tabIds;
            checks.keyboardTab = { stops: tabs.length, allVisible: true, allFocusVisible: true, allNamed: true, reachesComposer: true, closedDrawerExcluded: mobile ? true : null };

            // ----- open the mobile drawer (keyboard) and test its modal containment.
            let drawer = null;
            if (mobile) {
              await page.locator('#v3-menu').focus();
              await page.keyboard.press('Enter');
              await page.waitForFunction(() => document.querySelector('#v3-app').classList.contains('sidebar-open'), null, { timeout: 15000 });
              await page.waitForFunction(() => document.activeElement && document.activeElement.closest('#v3-sidebar'), null, { timeout: 15000 });
              await page.waitForTimeout(260); // drawer transform transition
              const opened = await page.evaluate(() => {
                const sb = document.querySelector('#v3-sidebar'); const r = sb.getBoundingClientRect(); const scrim = document.querySelector('#v3-scrim'); const main = document.querySelector('#v3-main');
                const a = document.activeElement;
                return {
                  open: document.querySelector('#v3-app').classList.contains('sidebar-open'),
                  rect: { left: r.left, right: r.right, width: r.width, innerWidth },
                  sidebarInert: sb.hasAttribute('inert'), sidebarAriaHidden: sb.getAttribute('aria-hidden'),
                  mainInert: main.hasAttribute('inert'), mainAriaHidden: main.getAttribute('aria-hidden'),
                  scrimHidden: scrim.hidden, scrimDisplay: getComputedStyle(scrim).display,
                  bodyOverflow: document.body.style.overflow,
                  menuExpanded: document.querySelector('#v3-menu').getAttribute('aria-expanded'),
                  menuLabel: document.querySelector('#v3-menu').getAttribute('aria-label') || '',
                  activeInSidebar: Boolean(a && a.closest('#v3-sidebar')),
                  collapseShown: Boolean(document.querySelector('#v3-collapse') && document.querySelector('#v3-collapse').getBoundingClientRect().width > 0),
                  modesVisible: [...document.querySelectorAll('#v3-sidebar [data-sidebar-kind="mode"]')].filter((e) => e.getBoundingClientRect().width > 0).length,
                  current: [...document.querySelectorAll('[aria-current="page"]')].map((e) => e.dataset.sidebarId || e.id),
                  docScrollWidth: document.documentElement.scrollWidth, innerWidth,
                };
              });
              assert.equal(opened.open, true, `${label}: drawer opens`);
              assert.ok(opened.rect.left >= -1 && opened.rect.right <= opened.rect.innerWidth + 1, `${label}: drawer stays inside the viewport ${JSON.stringify(opened.rect)}`);
              assert.equal(opened.sidebarInert, false, `${label}: open drawer is not inert`);
              assert.equal(opened.sidebarAriaHidden, null, `${label}: open drawer is not aria-hidden`);
              assert.equal(opened.mainInert, true, `${label}: main is inert while the drawer is open`);
              assert.equal(opened.mainAriaHidden, 'true', `${label}: main is aria-hidden while the drawer is open`);
              assert.equal(opened.scrimHidden, false, `${label}: scrim is shown`);
              assert.equal(opened.bodyOverflow, 'hidden', `${label}: body scroll is locked`);
              assert.equal(opened.menuExpanded, 'true', `${label}: #v3-menu aria-expanded=true`);
              assert.ok(opened.menuLabel.length > 0, `${label}: #v3-menu has an accessible label`);
              assert.equal(opened.activeInSidebar, true, `${label}: focus moves into the drawer`);
              assert.equal(opened.collapseShown, false, `${label}: desktop-only rail collapse control is hidden in the mobile drawer`);
              assert.equal(opened.modesVisible, 4, `${label}: four modes visible in the open drawer`);
              assert.equal(opened.current.length, 1, `${label}: still exactly one aria-current while the drawer is open`);
              assert.ok(opened.docScrollWidth <= opened.innerWidth + 1, `${label}: drawer adds no horizontal overflow`);
              assert.equal(await page.evaluate(() => document.querySelector('.skip-link').hasAttribute('inert')), true, `${label}: skip link is inert while the modal drawer is open`);
              if (width === 390 && height === 844 && theme === 'light' && locale === 'en') await screenshot(page, 'v65-a11y-matrix-drawer-390x844-light-en.png');

              // Tab from the drawer's focused brand: focus must stay in the drawer (body gaps allowed).
              let outside = 0; let innerStops = 0;
              for (let i = 0; i < 10; i++) {
                await page.keyboard.press('Tab');
                const a = await page.evaluate(() => ({ body: document.activeElement === document.body, inSidebar: Boolean(document.activeElement && document.activeElement.closest('#v3-sidebar')) }));
                if (a.inSidebar) innerStops++; else if (!a.body) outside++;
              }
              assert.ok(innerStops >= 4, `${label}: drawer Tab loop reaches its controls (${innerStops})`);
              assert.equal(outside, 0, `${label}: Tab escapes the modal drawer (${outside} outside stops)`);
              // Escape closes the modal drawer and returns focus to #v3-menu; Enter reopens it.
              await page.keyboard.press('Escape');
              await page.waitForFunction(() => !document.querySelector('#v3-app').classList.contains('sidebar-open'), null, { timeout: 15000 });
              const afterDrawerEscape = await page.evaluate(() => ({
                activeId: document.activeElement?.id || null,
                sidebarInert: document.querySelector('#v3-sidebar').hasAttribute('inert'),
                sidebarAriaHidden: document.querySelector('#v3-sidebar').getAttribute('aria-hidden'),
                mainInert: document.querySelector('#v3-main').hasAttribute('inert'),
                menuExpanded: document.querySelector('#v3-menu').getAttribute('aria-expanded'),
                skipInert: document.querySelector('.skip-link').hasAttribute('inert'),
              }));
              assert.equal(afterDrawerEscape.activeId, 'v3-menu', `${label}: Escape from the drawer restores focus to #v3-menu`);
              assert.equal(afterDrawerEscape.sidebarInert, true, `${label}: closed drawer is inert again after Escape`);
              assert.equal(afterDrawerEscape.sidebarAriaHidden, 'true', `${label}: closed drawer is aria-hidden again after Escape`);
              assert.equal(afterDrawerEscape.mainInert, false, `${label}: Escape releases main inert`);
              assert.equal(afterDrawerEscape.menuExpanded, 'false', `${label}: Escape resets #v3-menu aria-expanded`);
              assert.equal(afterDrawerEscape.skipInert, false, `${label}: Escape releases skip-link inert`);
              await page.keyboard.press('Enter');
              await page.waitForFunction(() => document.querySelector('#v3-app').classList.contains('sidebar-open'), null, { timeout: 15000 });
              await page.waitForFunction(() => document.activeElement && document.activeElement.closest('#v3-sidebar'), null, { timeout: 15000 });
              await page.waitForTimeout(220);
              drawer = { opens: true, insideViewport: true, mainInert: true, focusMovesIn: true, collapseHidden: true, modesVisible: 4, tabStaysInDrawer: true, skipLinkInert: true, bodyScrollLocked: true, escapeCloses: true, escapeRestoresMenuFocus: true, reopenedWithKeyboard: true };
            } else {
              await page.locator('#v3-sidebar .brand').focus();
            }
            // The drawer Tab loop may end on the body gap; start the roving flow at brand.
            if (mobile) await page.locator('#v3-sidebar .brand').focus();

            // ----- keyboard roving: brand -> select (arrow) -> Tab leaves select -> arrow -> Enter navigates.
            let a = await activeSnapshot(page);
            assert.equal(a.inSidebar, true, `${label}: sidebar focus target is active (${a.key})`);
            await page.keyboard.press('ArrowDown');
            a = await activeSnapshot(page);
            assert.equal(a.id, 'v3-sidebar-workspace', `${label}: ArrowDown from brand reaches the workspace select (${a.id || a.key})`);
            assert.equal(a.sidebarSelect, 'context:workspace', `${label}: workspace select is the sidebar context:workspace entry`);
            await page.keyboard.press('ArrowDown'); // native select arrow must not be hijacked
            a = await activeSnapshot(page);
            assert.equal(a.id, 'v3-sidebar-workspace', `${label}: ArrowDown on a select keeps native select behaviour`);
            await page.keyboard.press('Tab');
            a = await activeSnapshot(page);
            assert.equal(a.id, 'v3-sidebar-project', `${label}: Tab from the workspace select advances to the project select (${a.id || a.key})`);
            await page.keyboard.press('Tab');
            a = await activeSnapshot(page);
            assert.equal(a.sidebarId, 'mode:chat', `${label}: Tab from the last context select advances into the sidebar destinations (${a.key})`);
            await page.keyboard.press('ArrowDown');
            a = await activeSnapshot(page);
            assert.equal(a.sidebarId, 'mode:code', `${label}: ArrowDown from Chat focuses Code without activating it (${a.key})`);
            assert.equal((await page.evaluate(() => [...document.querySelectorAll('[aria-current="page"]')].map((e) => e.dataset.sidebarId))).join(','), 'mode:chat', `${label}: moving focus does not change aria-current`);
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => { const q = new URLSearchParams(location.search); return q.get('experience') === 'code' && q.get('view') === 'code'; }, null, { timeout: 20000 });
            await page.waitForFunction(() => document.querySelector('[aria-current="page"]')?.dataset.sidebarId === 'mode:code', null, { timeout: 20000 });
            const afterRoute = await page.evaluate(() => ({
              current: [...document.querySelectorAll('[aria-current="page"]')].map((e) => e.dataset.sidebarId || e.id),
              allCurrent: [...document.querySelectorAll('[aria-current]')].length,
              sidebarOpen: document.querySelector('#v3-app').classList.contains('sidebar-open'),
              sidebarInert: document.querySelector('#v3-sidebar').hasAttribute('inert'),
              mainInert: document.querySelector('#v3-main').hasAttribute('inert'),
              docScrollWidth: document.documentElement.scrollWidth, innerWidth,
              h2: document.querySelector('#v3-view h2')?.innerText || '',
            }));
            assert.deepEqual(afterRoute.current, ['mode:code'], `${label}: keyboard Enter navigates and moves aria-current to Code`);
            assert.equal(afterRoute.allCurrent, 1, `${label}: exactly one aria-current after keyboard navigation`);
            assert.equal(afterRoute.sidebarOpen, false, `${label}: navigating closes the mobile drawer`);
            assert.equal(afterRoute.mainInert, false, `${label}: main is interactive after navigation`);
            if (mobile) assert.equal(afterRoute.sidebarInert, true, `${label}: mobile sidebar is inert again after navigation`);
            else assert.equal(afterRoute.sidebarInert, false, `${label}: desktop sidebar stays available`);
            assert.ok(afterRoute.docScrollWidth <= afterRoute.innerWidth + 1, `${label}: Code view adds no horizontal overflow`);
            checks.keyboardArrow = { arrowDownToSelect: true, nativeSelectArrowKept: true, tabAdvancesFromSelect: true, arrowToCode: true, enterNavigates: true, ariaCurrentAfter: afterRoute.current, closedDrawerAfterNavigate: mobile ? true : null };
            checks.drawer = drawer;
            checks.keyboardNavigation = checks.keyboardArrow;
            totals.screenshots = evidence.screenshots.length;

            // ----- dialogs + share for this matrix cell.
            const dialogs = await runDialogsAndShare(page, { width, height, theme, locale });
            checks.dialogs = {
              emergency: dialogs.emergency, repair: dialogs.repair,
              tools: dialogs.tools, share: dialogs.share,
            };
            totals.dialogsTested += 2;

            // ----- browser console / page errors.
            assert.deepEqual(errors, [], `${label}: console/page errors: ${errors.slice(0, 3).join(' | ')}`);
            checks.consoleErrors = 0;

            evidence.matrix.results.push({ viewport: { width, height }, theme, locale, dir: m.dir, lang: m.lang, checks });
          } finally {
            await ctx.close();
          }
        }
      }
    }

    // ----- reduced motion (two extra contexts, not the whole matrix).
    const reduced = [];
    for (const c of [{ width: 1440, height: 900, theme: 'light', locale: 'en' }, { width: 390, height: 844, theme: 'dark', locale: 'ar' }]) {
      const { ctx, page, errors } = await createComboPage({ ...c, reducedMotion: 'reduce' });
      try {
        const rm = await page.evaluate(() => {
          const sidebar = document.querySelector('#v3-sidebar');
          const chevron = document.querySelector('#v3-sidebar .sidebar-chevron');
          const mascot = [...document.querySelectorAll('.shall-lm-mascot')].find((e) => e.closest('.brand') && e.offsetParent !== null);
          const view = document.querySelector('#v3-view');
          return {
            sidebarTransitionDuration: getComputedStyle(sidebar).transitionDuration,
            sidebarAnimationName: getComputedStyle(sidebar).animationName,
            chevronTransitionDuration: chevron ? getComputedStyle(chevron).transitionDuration : null,
            viewScrollBehavior: getComputedStyle(view).scrollBehavior,
            logoMotion: document.documentElement.getAttribute('data-logo-motion'),
            mascotAnimationName: mascot ? getComputedStyle(mascot).animationName : null,
            mascotPaused: mascot ? mascot.closest('.shall-logo-motion')?.getAttribute('data-lm-paused') : null,
          };
        });
        const label = `reduced-motion ${c.width}x${c.height} ${c.theme} ${c.locale}`;
        assert.equal(rm.sidebarTransitionDuration, '0s', `${label}: sidebar transition is disabled`);
        assert.equal(rm.sidebarAnimationName, 'none', `${label}: sidebar animation is disabled`);
        assert.equal(rm.chevronTransitionDuration, '0s', `${label}: sidebar chevron transition is disabled`);
        assert.equal(rm.viewScrollBehavior, 'auto', `${label}: view scroll-behavior becomes auto`);
        assert.equal(rm.logoMotion, 'system', `${label}: logo motion is System by default`);
        assert.equal(rm.mascotAnimationName, 'none', `${label}: System logo motion respects prefers-reduced-motion (animation none)`);
        assert.deepEqual(errors, [], `${label}: console/page errors`);
        reduced.push({ viewport: { width: c.width, height: c.height }, theme: c.theme, locale: c.locale, ...rm, pass: true });
      } finally { await ctx.close(); }
    }
    evidence.reducedMotion = { emulated: 'prefers-reduced-motion: reduce', results: reduced };

    evidence.summary = {
      combinations: evidence.matrix.results.length,
      combinationsPassed: evidence.matrix.results.length,
      viewportCount: VIEWPORTS.length,
      themes: THEMES, locales: LOCALES,
      tabStopsChecked: totals.tabStops,
      contrastTextNodesChecked: totals.contrastTextNodes,
      contrastFailures: totals.contrastFailures,
      modalDialogsChecked: totals.dialogsTested,
      toolsPickerChecked: evidence.matrix.results.length,
      shareTablistChecked: evidence.matrix.results.length,
      screenshots: evidence.screenshots.length,
      allHorizontalOverflowFree: true,
      allExactlyOneAriaCurrentAtBoot: true,
      allHeadingsStartAtH1WithoutSkips: true,
      allKeyboardTabStopsVisibleAndFocusVisible: true,
      allModalDialogsTrapRestoreEscape: true,
      toolsNonModalDialogEscapeRestoresFocus: true,
      shareTablistSemanticsPass: true,
      reducedMotionPass: true,
    };
    evidence.defectsFoundAndFixed = [
      {
        id: 'A11Y-MATRIX-1', title: 'Closed mobile sidebar stayed in the sequential tab order and accessibility tree',
        severity: 'high', where: 'v3-client.js syncSidebarChrome',
        evidence: 'Before the fix, Tab on 390/320/600/820/1024? (all ≤980) focused the off-canvas sidebar controls (theme/locale/collapse/roving entry/account gear at negative x). The transformed-aside was visually hidden but never inert. The closed drawer also exposed all sidebar content to assistive tech.',
        fix: 'When model.drawer.viewport === mobile && !model.drawer.open, set inert + aria-hidden=true on #v3-sidebar; remove them when the drawer opens or on desktop. While the drawer is open, the page-level .skip-link is inert too (main is already inert) so Tab cannot leave the modal drawer.',
      },
      {
        id: 'A11Y-MATRIX-2', title: 'Sidebar arrow-key roving got stuck on the two context selects; Tab then jumped out of the sidebar',
        severity: 'high', where: 'v3-client.js handleSidebarKeydown',
        evidence: 'In a real browser, ArrowDown from brand reached #v3-sidebar-workspace; further ArrowDown keys were correctly left to the native select, but Tab jumped to #v3-account-gear outside the sidebar (only the roving entry has tabindex=0) and the remaining destinations could not be reached by arrow navigation from there.',
        fix: 'Selects keep native Arrow/Home/End; Tab/Shift+Tab on a sidebar select now advances/retreats through focusOrder with applySidebarRoving + focus, so arrow navigation can continue after the form control (brand → workspace → Tab → project → Tab → mode:chat → ArrowDown → mode:code → Enter navigates).',
      },
      {
        id: 'A11Y-MATRIX-3', title: 'Sidebar group headings were h2 before the page h1 (document outline started below level 1)',
        severity: 'medium', where: 'v3-client.js renderSidebar*Html',
        evidence: 'At all desktop widths the first headings in the accessibility tree were seven h2 sidebar group labels (including sr-only context/modes/quickActions ones) before #v3-view-title h1.',
        fix: 'Sidebar group labels are now divs that keep their ids for aria-labelledby (and the .sidebar-group-heading/.sr-only classes) instead of h1-h6. The page outline now starts at the one h1 and does not skip levels; Chat h1 → h2, Settings h2 → h3 → h4.',
      },
      {
        id: 'A11Y-MATRIX-4', title: 'Desktop-only rail collapse control remained visible and focusable in the mobile drawer',
        severity: 'medium', where: 'v3-style.css mobile media query',
        evidence: 'At ≤980px the open drawer exposed #v3-collapse ("Collapse sidebar") in its Tab loop; on mobile the rail preference is not applied, so activating it only flipped a hidden desktop preference.',
        fix: 'Hide #v3-collapse at max-width:980px; the mobile drawer is dismissed by the menu button, scrim or Escape. The outside drawer breakpoint keeps the rail control.',
      },
      {
        id: 'A11Y-MATRIX-5', title: '#v3-palette-open was an icon/shortcut-only button with no aria-label (accessible name was "⌘K")',
        severity: 'medium', where: 'v3-shell.js',
        evidence: 'Visible button text was just the ⌘K shortcut glyph, so the computed accessible name was "⌘K" and the title was only a fallback.',
        fix: 'Added aria-label="Open command palette (⌘K)" in the shell; the visible glyph/title stay unchanged.',
      },
      {
        id: 'A11Y-MATRIX-6', title: 'Sharing tablist had no roving tabindex/arrow-key model; async Shared-with-me reload dropped focus to body',
        severity: 'medium', where: 'v3-client.js renderSettings / sharingSettingsBodyHtml / switchShareTab / view keydown',
        evidence: 'Both role=tab buttons were tab stops; ArrowLeft/ArrowRight did nothing; after switching tabs, the async settings re-render left document.activeElement = BODY.',
        fix: 'Selected tab is the single tab stop (tabindex 0/-1); ArrowLeft/ArrowRight/Home/End switch tabs in reading direction (RTL mirrored), focus the selected tab, and renderSettings restores focus to a share tab that was active before its re-render (including the async load). Verified focus survives 350ms after selecting Shared with me.',
      },
    ];

    evidence.ok = true;
  } catch (error) {
    evidence.error = String(error && error.stack ? error.stack : error);
    throw error;
  } finally {
    try { evidence.finishedAt = new Date().toISOString(); } catch { /* ignore */ }
    try {
      mkdirSync(dirname(evidencePath), { recursive: true });
      writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
    } catch (writeError) {
      // Do not mask the original assertion failure; surface both.
      if (evidence.ok) throw writeError;
    }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) server.close(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const [k, v] of savedShallEnv) process.env[k] = v;
  }
});
