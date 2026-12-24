// V10 H04/H05/H08 — independent Help Center accessibility audit (SW-343, w343),
// re-run as the independent re-audit after the SW-351 fixes (SW-364, w364).
//
// INDEPENDENT AUDIT ONLY — no product source is edited by this file.
//
// Re-audit (SW-364) test-only changes, no check removed or loosened:
//   - "focus returns to the exact opener" compares the returned focus target to
//     the opener's STABLE identity (id / data-help-trigger within the same
//     data-queue-row / data-help-open / data-sidebar-id) instead of the
//     pre-poll node reference. SW-351 re-resolves a poll-replaced opener to its
//     live equivalent node, which is the remedy the w343 audit itself stated.
//   - the disabled Send now trigger is the retuned queue.send-now.disabled
//     trigger/answer (SW-351 finding 006 fix); the old queue.send-now selector
//     and "or /disabled/" fallback are replaced with the stricter expected id.
//   - added explicit measurements for the six w343 findings: .help-q and
//     .help-result-title target sizes, warn-chip contrast ratios, skip-link +
//     toast inert (and released), dialog h1 outline, and an enabled
//     queue.send-now steady-state focus-return check beside the disabled one.
//
// Default run (no env):
//   node --test apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js
//   -> pure checker calibration runs; the live audit is SKIPPED.
//
// Opt-in live run (real headless Chromium, temp runtime, temp SQLite file,
// temp dataDir, loopback-only test IdP, synthetic owner/project/goal/prompt):
//   SHALL_V10_H04_HELPCENTER_A11Y=1 \
//   SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
//   SHALL_V10_H04_HELPCENTER_A11Y_EVIDENCE=reports/evidence/v10-h04-helpcenter-a11y-reaudit-2026-12-23.json \
//   SHALL_V10_H04_HELPCENTER_A11Y_SCREENSHOT_DIR=reports/screenshots \
//   node --test --test-reporter=spec apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js
//
// Required audit areas: 5 openers (header, sidebar footer, sidebar nav, F1,
// palette); dialog role/aria-modal/accessible name; app inert; focus moves
// inside / Tab trap / wrap / Escape closes and returns to the exact opener
// (immediate AND after the background queue poll re-renders the app);
// snapshot preservation (draft, selection, scroll); search input labelling,
// live results and ARIA; Arabic query results; article heading outline;
// anchors/deep links; contextual `?` labels, disabled consequential control
// explanation and read-only behaviour; RTL dir/lang; mobile 390 overflow;
// dark theme contrast sample; reduced motion; only GET help routes; 503 error
// message + focus; no page errors; deliberate missing-name negative control.
//
// This is AUTOMATED Chromium DOM/computed-style/keyboard evidence only. It is
// NOT a screen-reader (VoiceOver/NVDA) certification and NOT a WCAG conformance
// claim. Findings are recorded (severity + remedy) and never hidden or asserted
// away. A node:test pass means the audit RAN and its negative control detected
// the deliberate fault — see evidence.summary.verdict for PASS/FINDINGS.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const RUN_LIVE = process.env.SHALL_V10_H04_HELPCENTER_A11Y === '1';
const ENV_PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const ENV_EVIDENCE_PATH = process.env.SHALL_V10_H04_HELPCENTER_A11Y_EVIDENCE || '';
const ENV_SCREENSHOT_DIR = process.env.SHALL_V10_H04_HELPCENTER_A11Y_SCREENSHOT_DIR || '';
const DEFAULT_EVIDENCE_PATH = join(REPO_ROOT, 'reports/evidence/v10-h04-helpcenter-a11y-reaudit-2026-12-23.json');
const EVIDENCE_PATH = ENV_EVIDENCE_PATH ? resolve(process.cwd(), ENV_EVIDENCE_PATH) : DEFAULT_EVIDENCE_PATH;
const SCREENSHOT_DIR = ENV_SCREENSHOT_DIR ? resolve(process.cwd(), ENV_SCREENSHOT_DIR) : '';
const SCREENSHOT_PREFIX = 'v10-h04-helpcenter-a11y-';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [ENV_PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP_LIVE = !RUN_LIVE
  ? 'opt-in V10 H04 Help Center accessibility audit: set SHALL_V10_H04_HELPCENTER_A11Y=1 (and SHALL_PLAYWRIGHT_CORE_PATH if needed)'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

const OWNER = Object.freeze({ sub: 'google-sub-w343-helpcenter-a11y-owner', email: 'w343-helpcenter-a11y-owner@example.invalid', email_verified: true, name: 'W343 Help Center A11y Owner' });
const CLIENT_ID = '1234567890-w343helpcenter.apps.googleusercontent.com';
const CLIENT_SECRET = 'w343-helpcenter-a11y-test-only-client-secret';
const ISSUER = 'https://accounts.google.com';
const PROJECT_ID = 'prj_w343_synthetic_helpcenter_a11y';
const PROJECT_NAME = 'W343 Synthetic Help Center A11y Project';

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((resolveListen, rejectListen) => { probe.once('error', rejectListen); probe.listen(0, '127.0.0.1', resolveListen); });
  const { port } = probe.address();
  await new Promise((resolveClose) => probe.close(resolveClose));
  return port;
}

async function waitUntil(predicate, { timeout = 30000, interval = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  for (;;) {
    try { const value = await predicate(); if (value) return value; } catch (error) { lastError = error; }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
    await sleep(interval);
  }
}

// ---------------------------------------------------------------------------
// Pure checker helpers (calibrated by the always-on test and the live
// negative control).
// ---------------------------------------------------------------------------

/** WCAG relative-luminance contrast between two {r,g,b} 0-255 colours. */
function contrastRatio(fg, bg) {
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  const a = lum(fg); const b = lum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Visible heading outline issues: exactly one h1 first, no level jump > 1. */
function headingOutlineIssues(headings) {
  const issues = [];
  if (!Array.isArray(headings) || headings.length === 0) return [{ code: 'no-headings', message: 'no visible headings' }];
  const h1s = headings.filter((h) => h.level === 1);
  if (h1s.length !== 1) issues.push({ code: 'h1-count', message: `expected exactly one h1, found ${h1s.length}` });
  if (headings[0].level !== 1) issues.push({ code: 'first-heading-not-h1', message: `first visible heading is h${headings[0].level}` });
  for (let i = 1; i < headings.length; i += 1) {
    if (headings[i].level > headings[i - 1].level + 1) {
      issues.push({ code: 'heading-level-skip', message: `h${headings[i - 1].level} → h${headings[i].level} before "${String(headings[i].text || '').slice(0, 60)}"` });
    }
  }
  for (const h of headings) if (!String(h.text || '').trim()) issues.push({ code: 'empty-heading', message: `empty h${h.level}` });
  return issues;
}

/** Classify a rendered target box: <24 fails WCAG 2.2 AA target size; <44 is advisory. */
function classifyTarget(width, height) {
  if (width < 24 || height < 24) return 'under24';
  if (width < 44 || height < 44) return 'under44';
  return 'ok';
}

function hasFocusIndicator(stop) {
  if (!stop) return false;
  if (stop.outlineStyle && stop.outlineStyle !== 'none' && Number(stop.outlineWidth) >= 2) return true;
  if (stop.outlineStyle === 'auto') return true;
  if (stop.boxShadow && stop.boxShadow !== 'none') return true;
  if (stop.parentRing) return true;
  if (stop.parentFocusWithinBorder) return true;
  return false;
}

function summarizeUnder24(items) {
  const groups = new Map();
  for (const it of items || []) {
    const key = String(it.cls || it.tag || 'other').split(/\s+/)[0];
    if (!groups.has(key)) groups.set(key, { group: key, count: 0, sample: it, minHeight: Infinity, minWidth: Infinity });
    const g = groups.get(key);
    g.count += 1;
    g.minHeight = Math.min(g.minHeight, it.height); g.minWidth = Math.min(g.minWidth, it.width);
  }
  return [...groups.values()].map((g) => ({ ...g, minHeight: Math.round(g.minHeight * 10) / 10, minWidth: Math.round(g.minWidth * 10) / 10 }));
}

function groupByFirstClass(list) {
  const out = [];
  const seen = new Set();
  for (const it of list) {
    const cls = String(it.className || '').split(/\s+/).filter(Boolean)[0] || it.tag || 'other';
    if (seen.has(cls)) continue;
    seen.add(cls);
    out.push({ cls, tag: it.tag, name: (it.text || it.name || '').slice(0, 50), selector: it.selector });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Always-on pure calibration (2 cheap assertions; not the live audit).
// ---------------------------------------------------------------------------

test('V10 Help Center a11y — pure checker calibration (negative controls)', () => {
  // Heading outline: a clean h1→h2→h3 passes; a missing h1 and an h2→h4 jump are flagged.
  assert.deepEqual(headingOutlineIssues([{ level: 1, text: 'A' }, { level: 2, text: 'B' }, { level: 3, text: 'C' }]), []);
  const bad = headingOutlineIssues([{ level: 2, text: 'dialog title' }, { level: 4, text: 'jumped' }]);
  assert.ok(bad.some((x) => x.code === 'h1-count'));
  assert.ok(bad.some((x) => x.code === 'first-heading-not-h1'));
  assert.ok(bad.some((x) => x.code === 'heading-level-skip'));

  // Contrast: black/white passes, light grey on white fails.
  assert.ok(contrastRatio({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 }) > 20);
  assert.ok(contrastRatio({ r: 170, g: 170, b: 170 }, { r: 255, g: 255, b: 255 }) < 4.5);

  // Target size: 22×22 is below the 24 minimum; 24×24 is AA-pass, 44 advisory.
  assert.equal(classifyTarget(22, 22), 'under24');
  assert.equal(classifyTarget(24, 24), 'under44');
  assert.equal(classifyTarget(44, 44), 'ok');
});

// ---------------------------------------------------------------------------
// In-page collectors (self-contained: passed to page.evaluate by source).
// ---------------------------------------------------------------------------

function collectHelpAudit() {
  const host = document.getElementById('v3-help-center');
  const dialog = host ? host.querySelector('.help-dialog') : null;
  const round = (n) => Math.round(n * 100) / 100;
  const textOf = (el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  const shown = (el) => {
    if (!el || !el.isConnected) return false;
    if (el.closest && el.closest('[hidden]')) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const esc = (s) => (window.CSS && CSS.escape) ? CSS.escape(s) : String(s);
  const cssPath = (el) => {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return `#${esc(el.id)}`;
    const parts = [];
    let cur = el; let depth = 0;
    while (cur && cur.nodeType === 1 && depth < 5) {
      if (cur.id) { parts.unshift(`#${esc(cur.id)}`); break; }
      let part = cur.tagName.toLowerCase();
      const cls = [...cur.classList].filter((c) => !/^(is-|has-)/.test(c)).slice(0, 3);
      if (cls.length) part += `.${cls.map(esc).join('.')}`;
      const parent = cur.parentElement;
      if (parent) {
        const peers = [...parent.children].filter((p) => p.tagName === cur.tagName);
        if (peers.length > 1) part += `:nth-of-type(${peers.indexOf(cur) + 1})`;
      }
      parts.unshift(part);
      cur = cur.parentElement; depth += 1;
    }
    return parts.join(' > ');
  };
  const accName = (el) => {
    const aria = (el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    if (aria) return { name: aria, source: 'aria-label' };
    const lb = el.getAttribute('aria-labelledby');
    if (lb) {
      const txt = lb.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ').replace(/\s+/g, ' ').trim();
      if (txt) return { name: txt, source: 'aria-labelledby' };
    }
    if (el.labels && el.labels.length) {
      const txt = [...el.labels].map((l) => l.textContent || '').join(' ').replace(/\s+/g, ' ').trim();
      if (txt) return { name: txt, source: 'label' };
    }
    if (el.tagName === 'INPUT' && ['submit', 'button', 'reset'].includes(el.type) && el.value) return { name: el.value, source: 'value' };
    if (el.tagName === 'IMG' && el.getAttribute('alt')) return { name: el.getAttribute('alt'), source: 'alt' };
    const own = textOf(el);
    if (own) return { name: own, source: 'text' };
    const title = (el.getAttribute('title') || '').trim();
    if (title) return { name: title, source: 'title' };
    const ph = (el.getAttribute('placeholder') || '').trim();
    if (ph) return { name: ph, source: 'placeholder' };
    return { name: '', source: 'none' };
  };
  if (!host || !dialog || host.hidden) return { open: false };

  const selector = 'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="switch"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="combobox"], [role="textbox"], [role="link"], [contenteditable="true"]';
  const controls = [...new Set([...dialog.querySelectorAll(selector)])].filter(shown);
  const nameless = []; const placeholderOnly = []; const nameSources = {}; const controlNames = [];
  for (const el of controls) {
    const n = accName(el);
    nameSources[n.source] = (nameSources[n.source] || 0) + 1;
    controlNames.push({ selector: cssPath(el), tag: el.tagName.toLowerCase(), name: n.name.slice(0, 90), source: n.source });
    if (!n.name) nameless.push({ selector: cssPath(el), tag: el.tagName.toLowerCase(), html: el.outerHTML.slice(0, 200) });
    else if (n.source === 'placeholder') placeholderOnly.push({ selector: cssPath(el), name: n.name.slice(0, 60) });
  }

  const headings = [...dialog.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter(shown).map((h) => ({
    level: Number(h.tagName[1]), text: textOf(h).slice(0, 110), id: h.id || null, selector: cssPath(h),
  }));
  const visibleDocHeadings = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter((h) => shown(h) && !h.closest('[inert]')).map((h) => ({
    level: Number(h.tagName[1]), text: textOf(h).slice(0, 110), id: h.id || null,
  }));

  const brokenAriaRefs = [];
  for (const el of [dialog, ...dialog.querySelectorAll('[aria-labelledby], [aria-describedby], [aria-controls]')]) {
    for (const attr of ['aria-labelledby', 'aria-describedby', 'aria-controls']) {
      const val = el.getAttribute && el.getAttribute(attr);
      if (!val) continue;
      for (const id of val.split(/\s+/).filter(Boolean)) {
        const t = document.getElementById(id);
        if (!t) brokenAriaRefs.push({ selector: cssPath(el), attr, ref: id });
        else if ((attr === 'aria-labelledby' || attr === 'aria-describedby') && !shown(t)) brokenAriaRefs.push({ selector: cssPath(el), attr, ref: id, hiddenTarget: true });
      }
    }
  }

  const targets = { checked: 0, disabledSkipped: 0, under24Count: 0, under24: [], under44Count: 0 };
  for (const el of controls) {
    if (el.disabled === true || el.getAttribute('aria-disabled') === 'true') { targets.disabledSkipped += 1; continue; }
    const r = el.getBoundingClientRect();
    const w = round(r.width); const h = round(r.height);
    const item = { selector: cssPath(el), tag: el.tagName.toLowerCase(), name: (accName(el).name || '').slice(0, 60), width: w, height: h, cls: String(el.className || '').slice(0, 80) };
    targets.checked += 1;
    if (w < 24 || h < 24) { targets.under24Count += 1; if (targets.under24.length < 24) targets.under24.push(item); }
    if (w < 44 || h < 44) targets.under44Count += 1;
  }

  const parseColor = (s) => {
    if (!s) return null;
    let m = String(s).match(/rgba?\(([^)]+)\)/);
    if (m) {
      const a = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      if (a.length >= 3) return { r: a[0], g: a[1], b: a[2], a: a.length > 3 ? a[3] : 1 };
    }
    m = String(s).match(/color\(srgb\s+([^)]+)\)/);
    if (m) {
      const a = m[1].split(/[ /]+/).filter(Boolean).map(Number);
      if (a.length >= 3) return { r: a[0] * 255, g: a[1] * 255, b: a[2] * 255, a: a.length > 3 ? a[3] : 1 };
    }
    return null;
  };
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  const over = (top, bot) => ({ r: top.r * top.a + bot.r * (1 - top.a), g: top.g * top.a + bot.g * (1 - top.a), b: top.b * top.a + bot.b * (1 - top.a), a: 1 });
  const ratioOf = (a, b) => { const l1 = lum(a); const l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
  const backgroundOf = (el) => {
    const chain = []; for (let n = el; n && n.nodeType === 1; n = n.parentElement) chain.push(n);
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const b = parseColor(getComputedStyle(chain[i]).backgroundColor);
      if (b && b.a > 0) bg = over(b, bg);
    }
    return bg;
  };
  let contrastChecked = 0;
  const contrastFailures = [];
  for (const el of [dialog, ...dialog.querySelectorAll('*')]) {
    if (!shown(el)) continue;
    if (el.closest('.sr-only')) continue;
    if (el.closest('[aria-hidden="true"]')) continue;
    if (['OPTION', 'SCRIPT', 'STYLE'].includes(el.tagName)) continue;
    const direct = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue.trim()).join(' ').trim();
    if (!direct) continue;
    const r0 = el.getBoundingClientRect();
    if (r0.width < 2 || r0.height < 2) continue;
    const cs = getComputedStyle(el);
    const fg0 = parseColor(cs.color); if (!fg0) continue;
    const bg = backgroundOf(el);
    const fg = fg0.a < 1 ? over(fg0, bg) : fg0;
    const ratio = ratioOf(fg, bg);
    const fontSize = parseFloat(cs.fontSize) || 16;
    const fontWeight = Number(cs.fontWeight) || 400;
    const large = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
    const need = large ? 3 : 4.5;
    contrastChecked += 1;
    if (ratio < need) {
      contrastFailures.push({
        selector: cssPath(el), tag: el.tagName.toLowerCase(), text: direct.slice(0, 70),
        ratio: round(ratio), need, fontSize, fontWeight, color: cs.color,
        background: `rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)})`,
      });
    }
  }

  // Explicit warn-chip measurement (w343 finding 004): computed colour on the
  // alpha-composited computed background, same contrast function as above.
  const warnChips = [...dialog.querySelectorAll('.help-honesty-chip.warn')].filter(shown).map((el) => {
    const cs = getComputedStyle(el);
    const fg0 = parseColor(cs.color); const bg = backgroundOf(el);
    const fg = fg0 && fg0.a < 1 ? over(fg0, bg) : fg0;
    return {
      selector: cssPath(el), text: textOf(el).slice(0, 60),
      color: cs.color, background: `rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)})`,
      ratio: fg0 ? round(ratioOf(fg, bg)) : null,
    };
  });

  const focusableSel = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';
  const outsideFocusable = [...document.querySelectorAll(focusableSel)].filter((el) => !host.contains(el) && shown(el) && el.disabled !== true && !el.closest('[inert]')).map((el) => ({
    selector: cssPath(el), tag: el.tagName.toLowerCase(), name: accName(el).name.slice(0, 60),
  }));
  const inert = {};
  for (const id of ['v3-app', 'v3-bottom', 'v3-modal', 'v3-palette']) {
    const el = document.getElementById(id);
    inert[id] = el ? { inert: el.inert === true, ariaHidden: el.getAttribute('aria-hidden') } : null;
  }
  // w343 finding 002: the body-level skip-link and the #v3-toast status region
  // were outside the inert set; measure them explicitly.
  const skipLinkEl = document.querySelector('a.skip-link');
  const toastEl = document.getElementById('v3-toast');
  const auxInert = {
    skipLink: skipLinkEl ? { inert: skipLinkEl.inert === true, hasInertAttr: skipLinkEl.hasAttribute('inert'), connected: skipLinkEl.isConnected } : null,
    toast: toastEl ? { inert: toastEl.inert === true, hasInertAttr: toastEl.hasAttribute('inert'), connected: toastEl.isConnected } : null,
  };
  const labelId = dialog.getAttribute('aria-labelledby');
  const labelEl = labelId ? document.getElementById(labelId) : null;
  const descId = dialog.getAttribute('aria-describedby');
  const descEl = descId ? document.getElementById(descId) : null;
  const active = document.activeElement;
  return {
    open: true,
    dialog: {
      role: dialog.getAttribute('role'), ariaModal: dialog.getAttribute('aria-modal'),
      labelledby: labelId, label: labelEl ? textOf(labelEl) : '', labelExists: Boolean(labelEl),
      describedby: descId, describedExists: Boolean(descEl), describedHidden: descEl ? descEl.hidden : null,
      describedText: descEl ? textOf(descEl).slice(0, 200) : '',
      hostDir: host.getAttribute('dir'), hostLang: host.getAttribute('lang'),
      docDir: document.documentElement.getAttribute('dir'), docLang: document.documentElement.getAttribute('lang'),
      activeId: active ? active.id || null : null, activeInDialog: Boolean(active && dialog.contains(active)),
      activeTag: active ? active.tagName.toLowerCase() : null,
      tabindex: dialog.getAttribute('tabindex'),
    },
    inert, auxInert, outsideFocusable, warnChips,
    headings, visibleDocHeadings,
    controls: controls.length, nameless, placeholderOnly, nameSources, controlNames, brokenAriaRefs, targets,
    contrast: { checked: contrastChecked, failureCount: contrastFailures.length, failures: contrastFailures.slice(0, 30) },
    text: textOf(host).slice(0, 4000),
  };
}

function focusStopState() {
  const a = document.activeElement;
  const dialog = document.querySelector('#v3-help-center .help-dialog');
  if (!a || a === document.body) return { isBody: true, key: 'BODY', inDialog: false };
  if (!a.dataset.w343FocusKey) a.dataset.w343FocusKey = `f${(window.__w343FocusSeq = (window.__w343FocusSeq || 0) + 1)}`;
  const cs = getComputedStyle(a);
  const r = a.getBoundingClientRect();
  const aria = (a.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
  const labelledBy = a.getAttribute('aria-labelledby');
  const labelled = labelledBy ? labelledBy.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ').replace(/\s+/g, ' ').trim() : '';
  const labels = a.labels && a.labels.length ? [...a.labels].map((l) => l.textContent || '').join(' ').replace(/\s+/g, ' ').trim() : '';
  const text = (a.innerText || a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const name = (aria || labelled || labels || text || a.getAttribute('title') || a.getAttribute('placeholder') || '').trim();
  const parent = a.parentElement;
  const parentCs = parent ? getComputedStyle(parent) : null;
  return {
    key: a.dataset.w343FocusKey,
    tag: a.tagName.toLowerCase(), id: a.id || null, name: name.slice(0, 90),
    inDialog: Boolean(dialog && dialog.contains(a)),
    visible: r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden',
    outlineStyle: cs.outlineStyle, outlineWidth: parseFloat(cs.outlineWidth) || 0,
    boxShadow: cs.boxShadow, parentRing: Boolean(parentCs && parentCs.boxShadow !== 'none'),
    parentFocusWithinBorder: Boolean(parentCs && parent && parent.matches(':focus-within') && parent.classList && parent.classList.contains('help-search-row')),
    focusVisible: Boolean(a.matches && a.matches(':focus-visible')),
  };
}

function readDraftState() {
  const input = document.getElementById('v3-input');
  const view = document.getElementById('v3-view');
  const a = document.activeElement;
  const host = document.getElementById('v3-help-center');
  const opener = window.__w343Opener || null;
  const openerTrigger = opener && opener.getAttribute ? opener.getAttribute('data-help-trigger') : null;
  const openerOpen = opener && opener.getAttribute ? opener.getAttribute('data-help-open') : null;
  const openerSidebar = opener && opener.getAttribute ? opener.getAttribute('data-sidebar-id') : null;
  const openerQueueRow = opener
    ? (opener.__w343QueueRow || (opener.closest && opener.closest('[data-queue-row]') ? opener.closest('[data-queue-row]').getAttribute('data-queue-row') : null))
    : null;
  const activeQueueRow = (a && a.closest && a.closest('[data-queue-row]')) ? a.closest('[data-queue-row]').getAttribute('data-queue-row') : null;
  // Re-audit (SW-364): exact opener == same stable identity, not necessarily the
  // same DOM node — the 1.8 s queue poll replaces the opener node and SW-351
  // now re-resolves/focuses the live equivalent by stable identity.
  let activeIsStableOpener = false;
  if (opener && a && a !== document.body && a !== document.documentElement) {
    if (a === opener) activeIsStableOpener = true;
    else if (opener.id) activeIsStableOpener = a.id === opener.id;
    else if (openerTrigger) activeIsStableOpener = a.getAttribute('data-help-trigger') === openerTrigger && (!openerQueueRow || activeQueueRow === openerQueueRow);
    else if (openerOpen) activeIsStableOpener = a.getAttribute('data-help-open') === openerOpen;
    else if (openerSidebar) activeIsStableOpener = a.getAttribute('data-sidebar-id') === openerSidebar;
  }
  const skipLinkNow = document.querySelector('a.skip-link');
  const toastNow = document.getElementById('v3-toast');
  return {
    value: input ? input.value : null,
    start: input ? input.selectionStart : null,
    end: input ? input.selectionEnd : null,
    dir: input ? input.selectionDirection : null,
    scrollTop: view ? view.scrollTop : null,
    scrollHeight: view ? view.scrollHeight : null,
    clientHeight: view ? view.clientHeight : null,
    activeId: a ? a.id || null : null,
    activeTag: a ? a.tagName.toLowerCase() : null,
    activeTrigger: a && a.getAttribute ? a.getAttribute('data-help-trigger') : null,
    activeIsMarkedOpener: Boolean(window.__w343Opener && a === window.__w343Opener),
    activeIsStableOpener,
    activeQueueRow,
    openerQueueRow,
    openerTrigger,
    openerConnected: Boolean(window.__w343Opener && window.__w343Opener.isConnected),
    openerId: window.__w343Opener && window.__w343Opener.id ? window.__w343Opener.id : null,
    skipLinkInert: skipLinkNow ? skipLinkNow.inert === true : null,
    toastInert: toastNow ? toastNow.inert === true : null,
    hostHidden: host ? host.hidden : null,
    hostHtmlLen: host ? (host.innerHTML || '').length : -1,
    appInert: document.getElementById('v3-app') ? document.getElementById('v3-app').inert === true : null,
    hash: location.hash,
  };
}

function activePointer() {
  const a = document.activeElement;
  if (!a || a === document.body) return { isBody: true, id: null };
  return { id: a.id || null, tag: a.tagName.toLowerCase(), trigger: a.getAttribute ? a.getAttribute('data-help-trigger') : null };
}

function collectTriggerInventory() {
  const accName = (el) => {
    const aria = (el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    if (aria) return aria;
    return (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  };
  const list = [...document.querySelectorAll('.help-q')].map((el) => {
    const r = el.getBoundingClientRect();
    return {
      helpId: el.getAttribute('data-help-trigger'), ariaLabel: el.getAttribute('aria-label'),
      text: (el.textContent || '').trim(), name: accName(el).slice(0, 90), type: el.getAttribute('type'),
      tag: el.tagName.toLowerCase(),
      inLabel: Boolean(el.closest('label')), inButton: Boolean(el.parentElement && el.parentElement.closest('button,a,summary')),
      disabled: el.disabled === true,
      w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10,
      visible: r.width > 0 && r.height > 0,
    };
  });
  return {
    count: list.length,
    distinct: new Set(list.map((x) => x.helpId)).size,
    helpIds: [...new Set(list.map((x) => x.helpId))],
    nameless: list.filter((x) => !x.ariaLabel || !x.ariaLabel.trim()),
    notButtonType: list.filter((x) => x.tag !== 'button' || x.type !== 'button'),
    placeholderOnly: list.filter((x) => x.ariaLabel === '?'),
    nested: list.filter((x) => x.inLabel || x.inButton),
    disabledTriggers: list.filter((x) => x.disabled),
    under24: list.filter((x) => x.visible && (x.w < 24 || x.h < 24)),
    sizes: [...new Set(list.map((x) => `${x.w}x${x.h}`))],
    samples: list.slice(0, 8),
  };
}

function collectOpenerInventory() {
  const out = {};
  for (const [name, sel] of [['header', '#v3-help-open-header'], ['footer', '#v3-help-open-footer'], ['nav', '#v3-help-open-nav']]) {
    const el = document.querySelector(sel);
    out[name] = el ? {
      exists: true, ariaLabel: el.getAttribute('aria-label'), keyshortcuts: el.getAttribute('aria-keyshortcuts'),
      text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 100), tag: el.tagName.toLowerCase(), type: el.getAttribute('type'),
    } : { exists: false };
  }
  return out;
}

function collectHelpMotion() {
  const host = document.getElementById('v3-help-center');
  if (!host) return null;
  const els = [host, ...host.querySelectorAll('*')].filter((el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.display !== 'none'; });
  const activeTransitions = [];
  let animations = 0;
  for (const el of els) {
    const cs = getComputedStyle(el);
    const durs = String(cs.transitionDuration || '').split(',').map((s) => parseFloat(s) || 0);
    if (durs.some((v) => v > 0.01)) activeTransitions.push({ tag: el.tagName.toLowerCase(), cls: String(el.className || '').slice(0, 80), transitionDuration: cs.transitionDuration });
    if (cs.animationName && cs.animationName !== 'none') animations += 1;
  }
  return { prefersReducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches, transitionCount: activeTransitions.length, transitions: activeTransitions.slice(0, 8), animationCount: animations };
}

// ---------------------------------------------------------------------------
// Live opt-in audit.
// ---------------------------------------------------------------------------

test('V10 Help Center a11y live — Chromium, temp runtime, loopback IdP owner, 5 openers/trap/snapshot/search/RTL/mobile/dark/motion/503/negative control', { skip: SKIP_LIVE, timeout: 420000 }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();

  let tempBase = ''; let runtime = null; let server = null; let idp = null; let browser = null; let context = null; let page = null;
  let port = null; let base = ''; let ownerSessionCookie = '';
  const screenshots = [];
  const findings = [];
  const helpRequests = [];
  const mutatingAfterSeed = [];
  let afterSeed = false;
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v10-h04-helpcenter-a11y-reaudit-2026-12-23',
    kind: 'v10-h04-helpcenter-a11y-reaudit',
    workstream: 'V10 H04/H05 Help Center accessibility independent re-audit (after SW-351 fixes)',
    task: 'SW-364 / H04 / H05',
    worker: 'w364-help-a11y-reaudit',
    branch: 'swarm/v10-h04-helpcenter-a11y-reaudit',
    baseCommit: 'e924f07',
    worktree: '.worktrees/worker-364-help-a11y-reaudit',
    timeline: { treeId: 'tree-5b69afa374319480', tasks: ['SW-364', 'H04', 'H05'] },
    priorAudit: { id: 'v10-h04-helpcenter-a11y-2026-12-23', task: 'SW-343 / H04 / H05 / H08', worker: 'w343-helpcenter-a11y', findings: 6 },
    startedAt, finishedAt: null, ok: false, verdict: null,
    optInEnv: 'SHALL_V10_H04_HELPCENTER_A11Y=1',
    command: 'SHALL_V10_H04_HELPCENTER_A11Y=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core SHALL_V10_H04_HELPCENTER_A11Y_EVIDENCE=reports/evidence/v10-h04-helpcenter-a11y-reaudit-2026-12-23.json node --test --test-reporter=spec apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js',
    browser: { engine: 'chromium', headless: true, version: null, viewports: ['1440x900', '1440x560 (snapshot scroll)', '390x844 mobile'], themes: ['light', 'dark'], colorSchemes: ['light'], reducedMotion: 'emulated' },
    runtime: {
      port: null, db: 'temp SQLite file (real migrations)', dbIsTemp: true, dataDirIsTemp: true, schedulerStarted: false,
      auth: 'gated loopback test IdP only; real Google never contacted',
      helpSource: 'docs/help/shall-help.v1.json served by the owner-only GET /api/v1/help runtime routes',
    },
    owner: { name: OWNER.name, email: OWNER.email, subject: OWNER.sub },
    fixture: { syntheticOnly: true, projectId: PROJECT_ID, projectName: PROJECT_NAME, goalId: null, queuedPromptId: null, seededVia: 'same-origin fetch with the signed-in owner cookie' },
    checks: {}, checkLog: [], checkCount: 0, checksPassed: 0, checksFailed: 0, findings: [],
    openers: {}, triggers: {}, snapshot: {}, dialog: null, search: {}, article: {}, contextual: {}, enabledState: {}, disabledState: {},
    rtl: {}, mobile: {}, dark: {}, contrast: {}, reducedMotion: {}, failClosed: {}, deepLink: {}, hashDeepLink: {},
    negativeControl: {}, network: {}, fixtureFinal: {},
    diagnostics: { consoleErrors: [], pageErrors: [], httpErrors: [] },
    screenshots: [], limits: [],
  };

  const addFinding = (spec, checkName) => {
    if (spec.group) {
      const existing = findings.find((f) => f.group === spec.group);
      if (existing) {
        if (!existing.checks.includes(checkName)) existing.checks.push(checkName);
        existing.detail = [existing.detail, spec.detail].filter(Boolean).join(' | ').slice(0, 1200);
        return;
      }
    }
    findings.push({
      id: `V10-H04-A11Y-${String(findings.length + 1).padStart(3, '0')}`,
      group: spec.group || undefined,
      severity: spec.severity || 'medium',
      category: spec.category || 'accessibility',
      title: spec.title,
      detail: spec.detail == null ? null : String(spec.detail).slice(0, 1200),
      remedy: spec.remedy,
      selectors: spec.selectors || undefined,
      checks: [checkName],
    });
  };

  const check = (name, condition, detail, finding) => {
    const ok = Boolean(condition);
    evidence.checkLog.push({ name, ok, detail: detail == null ? null : String(detail).slice(0, 1000) });
    evidence.checks[name] = ok;
    if (ok) evidence.checksPassed += 1;
    else {
      evidence.checksFailed += 1;
      if (finding) for (const spec of (Array.isArray(finding) ? finding : [finding])) addFinding(spec, name);
    }
    return ok;
  };
  const requireOk = (name, condition, detail) => {
    const ok = check(name, condition, detail);
    if (!ok) assert.fail(`prerequisite failed: ${name}${detail ? ': ' + String(detail).slice(0, 500) : ''}`);
    return ok;
  };

  let shotCounter = 0;
  const shot = async (slug) => {
    if (!SCREENSHOT_DIR) return null;
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    shotCounter += 1;
    const filename = `${SCREENSHOT_PREFIX}${slug}.png`;
    await page.screenshot({ path: join(SCREENSHOT_DIR, filename) });
    screenshots.push({ slug, filename });
    return filename;
  };

  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w343-helpcenter-a11y-'));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;
    process.env.SHALL_OWNER_EMAIL = OWNER.email;
    process.env.SHALL_OWNER_NAME = OWNER.name;

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');

    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: CLIENT_ID, clientSecret: CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER], issuer: ISSUER,
      });
    } finally { delete process.env.SHALL_TEST_ONLY_IDP; }
    process.env.SHALL_GOOGLE_CLIENT_ID = CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV;
    delete process.env.SHALL_RELEASE;
    delete process.env.SHALL_CHANNEL;
    delete process.env.SHALL_API_TOKEN;

    runtime = createApp({
      dbPath: join(tempBase, 'helpcenter-a11y.sqlite'), dataDir, autoStartScheduler: false,
      authTestIdp: idp, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    });
    const migration = new AccountMigrationService(runtime.db, {
      verifyIdentity: async () => ({
        verified: true, issuer: ISSUER, subject: OWNER.sub,
        verifiedAt: new Date().toISOString(), method: 'w343-helpcenter-a11y-fixture',
      }),
    });
    const ownerProof = migration.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
    const claim = migration.prepareLink({
      ownerUserId: runtime.bootstrap.owner.id, issuer: ISSUER, subject: OWNER.sub,
      idempotencyKey: 'w343-helpcenter-a11y-owner',
    });
    await migration.completeLink({ claimId: claim.id, proofToken: ownerProof.token, confirmation: { type: 'w343-helpcenter-a11y-fixture' } });
    runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(PROJECT_ID, runtime.bootstrap.workspaceId, PROJECT_NAME, 'existing', 'active');

    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    browser = await chromium.launch({ headless: true });
    evidence.browser.version = await browser.version();
    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    page = await context.newPage();

    page.on('pageerror', (err) => evidence.diagnostics.pageErrors.push(String((err && err.message) || err).slice(0, 800)));
    page.on('console', (msg) => { if (msg.type() === 'error') evidence.diagnostics.consoleErrors.push(msg.text().slice(0, 500)); });
    page.on('response', (res) => {
      if (res.status() < 400) return;
      let pathname = res.url();
      try { pathname = new URL(res.url()).pathname; } catch { /* keep raw */ }
      evidence.diagnostics.httpErrors.push(`${res.status()} ${res.request().method()} ${pathname}`);
    });
    page.on('request', (req) => {
      let u; try { u = new URL(req.url()); } catch { return; }
      if (u.pathname.startsWith('/api/v1/help')) {
        helpRequests.push({ method: req.method(), path: u.pathname, query: u.search.slice(0, 240), at: Date.now() });
        evidence.helpRequests = evidence.helpRequests || [];
        evidence.helpRequests.push(`${req.method()} ${u.pathname}${u.search.slice(0, 160)}`);
      }
      if (afterSeed && req.method() !== 'GET' && req.method() !== 'HEAD' && req.method() !== 'OPTIONS') {
        mutatingAfterSeed.push(`${req.method()} ${u.pathname}`);
      }
    });

    // --- 1. Real landing -> loopback IdP -> callback -> /v3 sign-in.
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-view [data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('#v3-view [data-auth-action="signin"]').first().click();
    await waitUntil(async () => (await page.locator('#v3-account-button').innerText().catch(() => '')).includes(OWNER.name), { timeout: 30000, label: 'owner signed in through the loopback IdP' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    const me = await page.evaluate(async () => (await (await fetch('/api/v1/auth/me')).json()).principal || null);
    requireOk('signedInOwnerThroughLoopbackIdP', me && me.email === OWNER.email, JSON.stringify(me && { email: me.email, platformRole: me.platformRole }));
    ownerSessionCookie = (await context.cookies()).find((c) => c.name === 'shall_web_session')?.value || '';
    requireOk('ownerSessionCookieIssued', Boolean(ownerSessionCookie));

    // --- 2. Seed synthetic goal + queued prompt through the signed-in owner session.
    const seeded = await page.evaluate(async ({ projectId }) => {
      const post = async (path, body) => {
        const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        let parsed = null; try { parsed = await res.json(); } catch { /* non-JSON */ }
        return { status: res.status, body: parsed };
      };
      const goal = await post('/api/v1/goals', { projectId, title: 'W343 synthetic help center a11y goal', objective: 'Synthetic fixture only — no real project, user or model data', acceptanceCriteria: [{ text: 'Synthetic acceptance criterion (help Center a11y fixture)' }], priority: 'normal' });
      const goalId = goal.body?.goal?.id || null;
      const activate = goalId ? await post(`/api/v1/goals/${encodeURIComponent(goalId)}/activate`, {}) : null;
      const prompt = await post('/api/v1/prompts', { projectId, promptText: 'Synthetic queued prompt for the V10 Help Center accessibility audit', title: 'W343 synthetic queued prompt', mode: 'ask', priority: 'medium', permissionMode: 'auto' });
      return { goalStatus: goal.status, goalId, activateStatus: activate?.status ?? null, promptStatus: prompt.status, promptId: prompt.body?.id || null, promptRunStatus: prompt.body?.status || null };
    }, { projectId: PROJECT_ID });
    requireOk('syntheticGoalSeeded', seeded.goalStatus === 201 && seeded.activateStatus === 200 && Boolean(seeded.goalId), JSON.stringify(seeded));
    requireOk('syntheticQueuedPromptSeeded', seeded.promptStatus === 201 && Boolean(seeded.promptId), JSON.stringify(seeded));
    evidence.fixture.goalId = seeded.goalId;
    evidence.fixture.queuedPromptId = seeded.promptId;
    evidence.fixture.queuedPromptStatus = seeded.promptRunStatus;

    const chatUrl = `${base}/v3?workspaceId=${encodeURIComponent(runtime.bootstrap.workspaceId)}&projectId=${encodeURIComponent(PROJECT_ID)}&experience=chat&view=chat`;
    await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('#v3-queue-ui [data-queue-toggle]', { state: 'visible', timeout: 30000 });
    await sleep(1200);
    afterSeed = true;

    // Capture the exact opener element for real clicks without racing the
    // queue poll that replaces sidebar/composer nodes every 1.8 s.
    await page.evaluate(() => {
      document.addEventListener('click', (e) => {
        const o = e.target && e.target.closest && e.target.closest('[data-help-open], [data-help-trigger]');
        if (o) {
          // Remember the queue row on the node itself: it survives detachment
          // when the 1.8 s poll replaces the whole row (stable identity scope).
          try {
            const row = o.closest('[data-queue-row]');
            o.__w343QueueRow = row ? row.getAttribute('data-queue-row') : null;
          } catch { /* best effort */ }
          window.__w343Opener = o;
        }
      }, true);
    });

    // --- 3. Opener + trigger inventory.
    const openerInv = await page.evaluate(collectOpenerInventory);
    evidence.openers.inventory = openerInv;
    check('fiveHelpCenterOpenersPresent_headerFooterNav', Boolean(openerInv.header.exists && openerInv.footer.exists && openerInv.nav.exists), JSON.stringify(openerInv));
    check('openersHaveAccessibleLabelsAndF1Shortcut', ['header', 'footer', 'nav'].every((k) => openerInv[k].exists && /^Open Help Center/.test(openerInv[k].ariaLabel || '') && openerInv[k].keyshortcuts === 'F1' && openerInv[k].type === 'button'), JSON.stringify(openerInv));
    const triggerInv = await page.evaluate(collectTriggerInventory);
    evidence.triggers.initial = triggerInv;
    evidence.targets = { helpQ: { count: triggerInv.count, sizes: triggerInv.sizes, under24: triggerInv.under24.length } };
    check('contextualHelpTriggersRenderedAndEachHasAccessibleLabel', triggerInv.count > 0 && triggerInv.nameless.length === 0 && triggerInv.distinct >= 3, JSON.stringify({ count: triggerInv.count, distinct: triggerInv.distinct, nameless: triggerInv.nameless.slice(0, 3) }),
      { group: 'trigger-accessible-name', severity: 'high', category: 'accessible-name', title: 'Contextual help triggers lack an accessible name', remedy: 'Give every .help-q trigger a non-empty aria-label that names the topic (not just "?").', detail: JSON.stringify(triggerInv.nameless.slice(0, 3)) });
    check('contextualHelpTriggersAreTypeButtonAndNotNestedInLabelOrButton', triggerInv.notButtonType.length === 0 && triggerInv.nested.length === 0, JSON.stringify({ notTypeButton: triggerInv.notButtonType.slice(0, 3), nested: triggerInv.nested.slice(0, 3) }),
      { group: 'trigger-nesting', severity: 'medium', category: 'semantics', title: 'A contextual help trigger is nested inside a label/button or is not type=button', remedy: 'Insert the trigger as a sibling in a valid container (outside label/button/a/summary) with type="button" so activating it cannot trigger the described control.', detail: JSON.stringify({ notTypeButton: triggerInv.notButtonType.slice(0, 2), nested: triggerInv.nested.slice(0, 2) }) });
    check('contextualHelpTriggerTargetsAtLeast24px', triggerInv.under24.length === 0, JSON.stringify({ under24: triggerInv.under24.length, sizes: triggerInv.sizes }),
      { group: 'target-size-under24', severity: 'medium', category: 'target-size', title: 'Help Center controls are below the 24×24 CSS px WCAG 2.2 AA target minimum', remedy: 'Raise the rendered hit area of .help-q (currently 22×22) and other help controls below 24 to at least 24×24 CSS px (44×44 advisory); the WCAG 2.5.8 spacing exception was NOT evaluated, so this is an upper-bound finding.', detail: `contextual triggers: ${triggerInv.under24.length} below 24 — sizes ${triggerInv.sizes.join(', ')}` });
    check('initialDialogClosed', await page.evaluate(() => document.getElementById('v3-help-center').hidden === true), 'hidden on boot');

    // --- 4. Draft / selection / scroll snapshot via F1.
    await page.setViewportSize({ width: 1440, height: 560 });
    await sleep(300);
    const draftText = 'Synthetic draft — keep my selection and scroll. W343';
    await page.locator('#v3-input').fill(draftText);
    await page.evaluate(() => {
      const input = document.getElementById('v3-input'); const view = document.getElementById('v3-view');
      input.focus(); input.setSelectionRange(6, 17, 'forward');
      view.scrollTo({ top: 80, behavior: 'instant' });
      window.__w343Opener = document.activeElement;
    });
    await sleep(250);
    const preState = await page.evaluate(readDraftState);
    evidence.snapshot.before = preState;
    check('chatViewScrollableForSnapshotTest', preState.scrollHeight > preState.clientHeight && preState.scrollTop > 0, JSON.stringify({ sh: preState.scrollHeight, ch: preState.clientHeight, st: preState.scrollTop }));
    await page.keyboard.press('F1');
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
    await sleep(500);

    // --- 5. Dialog semantics + initial focus + inert + outline + contrast + targets.
    const auditHome = await page.evaluate(collectHelpAudit);
    evidence.dialog = auditHome.dialog;
    evidence.outline = { home: auditHome.visibleDocHeadings.slice(0, 30) };
    evidence.snapshot.duringOpen = await page.evaluate(readDraftState);
    check('dialogRoleDialogAriaModalResolvedAccessibleNameAndDescription', auditHome.open && auditHome.dialog.role === 'dialog' && auditHome.dialog.ariaModal === 'true' && auditHome.dialog.labelExists && auditHome.dialog.label === 'Help Center' && auditHome.dialog.describedExists && auditHome.dialog.describedText.length > 0, JSON.stringify(auditHome.dialog));
    check('focusMovedInsideDialogToTitle', auditHome.dialog.activeInDialog && auditHome.dialog.activeId === 'v3-help-title', JSON.stringify({ activeId: auditHome.dialog.activeId, activeTag: auditHome.dialog.activeTag }));
    check('appAndOtherRootsInertWhileDialogOpen', ['v3-app', 'v3-bottom', 'v3-modal', 'v3-palette'].every((id) => auditHome.inert[id] && auditHome.inert[id].inert === true), JSON.stringify(auditHome.inert));
    check('noFocusableBackgroundControlOutsideDialogOrInert', auditHome.outsideFocusable.length === 0, JSON.stringify(auditHome.outsideFocusable),
      { group: 'background-focusable', severity: 'low', category: 'inert', title: 'Focusable content outside #v3-app remained outside inert while Help modal is open', remedy: 'Make every body-level sibling region inert while the dialog is open (e.g. toggle inert on a wrapper containing the skip-link and toast/status regions, or mark them aria-hidden) so only the dialog stays in the accessibility tree.', detail: JSON.stringify(auditHome.outsideFocusable) });
    check('homeHeadingOutlineStartsAtH1', headingOutlineIssues(auditHome.visibleDocHeadings).length === 0, JSON.stringify({ issues: headingOutlineIssues(auditHome.visibleDocHeadings), outline: auditHome.visibleDocHeadings }),
      { group: 'heading-no-h1', severity: 'low', category: 'heading-structure', title: 'Visible heading outline starts at h2: the only h1 is inside the inert app', remedy: 'Give the modal a visible h1 (the dialog title) when the background h1 is inert, or use an explicit accessible dialog heading level strategy so the outline starts at level 1; keep h2 article title / h3 sections nested below it.', detail: JSON.stringify({ outline: auditHome.visibleDocHeadings.slice(0, 8), issues: headingOutlineIssues(auditHome.visibleDocHeadings) }) });
    check('dialogHeadingLevelsDoNotSkipLevels', !headingOutlineIssues(auditHome.headings).some((i) => i.code === 'heading-level-skip'), JSON.stringify(auditHome.headings.slice(0, 10)),
      { group: 'heading-skip', severity: 'medium', category: 'heading-structure', title: 'Help dialog heading levels skip a level', remedy: 'Keep the dialog title / article title / section headings in a nested h1→h2→h3 (or h2→h3) order without a jump.', detail: JSON.stringify(headingOutlineIssues(auditHome.headings)) });
    check('dialogHasNoNamelessVisibleControls', auditHome.nameless.length === 0, JSON.stringify(auditHome.nameless.slice(0, 5)),
      { group: 'nameless-control', severity: 'high', category: 'accessible-name', title: 'A visible Help Center control has no accessible name', remedy: 'Give the control an aria-label/aria-labelledby or visible text; an icon-only ? button must name its topic.', detail: JSON.stringify(auditHome.nameless.slice(0, 4)) });
    check('dialogHasNoPlaceholderOnlyLabels', auditHome.placeholderOnly.length === 0, JSON.stringify(auditHome.placeholderOnly.slice(0, 3)),
      { group: 'placeholder-only', severity: 'medium', category: 'accessible-name', title: 'A Help Center input is named only by its placeholder', remedy: 'Add a persistent <label for> or aria-label; placeholder text disappears when the user types.', detail: JSON.stringify(auditHome.placeholderOnly.slice(0, 3)) });
    check('dialogAriaReferencesResolveToVisibleTargets', auditHome.brokenAriaRefs.length === 0, JSON.stringify(auditHome.brokenAriaRefs.slice(0, 5)),
      { group: 'aria-ref', severity: 'medium', category: 'aria-reference', title: 'A Help Center ARIA reference is dangling or points at a hidden target', remedy: 'Point aria-labelledby/aria-describedby/aria-controls at an existing, visible element id or remove the reference.', detail: JSON.stringify(auditHome.brokenAriaRefs.slice(0, 4)) });
    evidence.contrast.lightHome = auditHome.contrast;
    evidence.contrast.warnChips = auditHome.warnChips;
    evidence.auxInert = auditHome.auxInert;
    evidence.auxInert.outsideFocusable = auditHome.outsideFocusable.length;
    check('lightContrastHomeNoFailures', auditHome.contrast.failureCount === 0, JSON.stringify({ checked: auditHome.contrast.checked, failures: auditHome.contrast.failures.slice(0, 4) }),
      { group: 'contrast', severity: 'medium', category: 'contrast', title: 'Help Center text below WCAG AA contrast', remedy: 'Adjust the failing text/background token pair to >=4.5:1 for normal text (>=3:1 for large text) in the affected theme.', detail: JSON.stringify(auditHome.contrast.failures.slice(0, 6)) });
    evidence.dark.lightHome = { failures: auditHome.contrast.failureCount, checked: auditHome.contrast.checked };
    check('lightHomeTargetsAtLeast24px', auditHome.targets.under24Count === 0, JSON.stringify({ under24: auditHome.targets.under24Count, groups: summarizeUnder24(auditHome.targets.under24) }),
      { group: 'target-size-under24', severity: 'medium', category: 'target-size', title: 'Help Center controls are below the 24×24 CSS px WCAG 2.2 AA target minimum', remedy: 'Raise the hit areas of .help-anchor-chip / .help-result-title and similar controls to at least 24×24 CSS px (44×44 advisory); the WCAG 2.5.8 spacing exception was NOT evaluated.', detail: `dialog home: ${auditHome.targets.under24Count} below 24 — ${JSON.stringify(summarizeUnder24(auditHome.targets.under24))}` });
    check('warnChipsReachAaContrastInLightTheme', auditHome.warnChips.length >= 4 && auditHome.warnChips.every((c) => c.ratio !== null && c.ratio >= 4.5), JSON.stringify(auditHome.warnChips),
      { group: 'contrast', severity: 'medium', category: 'contrast', title: 'Help Center text below WCAG AA contrast', remedy: 'Adjust the failing text/background token pair to >=4.5:1 for normal text (>=3:1 for large text) in the affected theme.', detail: JSON.stringify(auditHome.warnChips) });
    check('skipLinkAndToastInertWhileHelpDialogOpen', Boolean(auditHome.auxInert.skipLink && auditHome.auxInert.skipLink.inert === true) && Boolean(auditHome.auxInert.toast && auditHome.auxInert.toast.inert === true), JSON.stringify(auditHome.auxInert),
      { group: 'background-focusable', severity: 'low', category: 'inert', title: 'Focusable content outside #v3-app remained outside inert while Help modal is open', remedy: 'Inert (or aria-hidden) every body-level sibling region while the dialog is open — including a.skip-link and the #v3-toast status region — so only the dialog stays in the accessibility tree.', detail: JSON.stringify(auditHome.auxInert) });
    check('snapshotDraftAndSelectionPreservedWhileHelpOpen', evidence.snapshot.duringOpen.value === draftText && evidence.snapshot.duringOpen.start === 6 && evidence.snapshot.duringOpen.end === 17, JSON.stringify(evidence.snapshot.duringOpen));
    await shot('01-home-desktop-light');

    // --- 6. Tab cycle: focus stays inside, wraps first↔last, every stop named.
    const firstStop = await page.evaluate(() => {
      const d = document.querySelector('#v3-help-center .help-dialog');
      const sel = 'button:not([disabled]):not([hidden]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
      window.__w343Tabbables = [...d.querySelectorAll(sel)].filter((el) => el.getClientRects().length > 0 && !el.closest('[hidden]'));
      if (!window.__w343Tabbables.length) return { count: 0 };
      window.__w343Tabbables[0].focus();
      return { count: window.__w343Tabbables.length };
    });
    const firstStopState = await page.evaluate(focusStopState);
    await page.evaluate(() => { const list = window.__w343Tabbables || []; if (list.length) list[list.length - 1].focus(); });
    const lastStopState = await page.evaluate(focusStopState);
    await page.evaluate(() => { const list = window.__w343Tabbables || []; if (list.length) list[0].focus(); });
    const tabStops = [];
    let wrapped = false; let escapedTrap = false;
    for (let i = 0; i < 140; i += 1) {
      await page.keyboard.press('Tab');
      const st = await page.evaluate(focusStopState);
      tabStops.push(st);
      if (!st.inDialog) { escapedTrap = true; break; }
      if (st.key === firstStopState.key) { wrapped = true; break; }
    }
    // Shift+Tab from the first stop wraps to the last.
    await page.evaluate(() => { const list = window.__w343Tabbables || []; if (list.length) list[0].focus(); });
    await page.keyboard.press('Shift+Tab');
    const shiftWrap = await page.evaluate(focusStopState);
    const tabSummary = {
      tabbableCount: firstStop.count, stopsVisited: tabStops.length, wrapped, escapedTrap,
      allInDialog: tabStops.every((s) => s.inDialog),
      allNamed: tabStops.every((s) => s.name),
      missingFocusIndicator: tabStops.filter((s) => !(s.outlineStyle && s.outlineStyle !== 'none' && s.outlineWidth >= 2) && !(s.boxShadow && s.boxShadow !== 'none') && !s.parentRing && !s.parentFocusWithinBorder).map((s) => ({ tag: s.tag, id: s.id, name: s.name.slice(0, 60), outline: `${s.outlineStyle} ${s.outlineWidth}`, boxShadow: String(s.boxShadow).slice(0, 80) })),
      shiftTabFromFirstWrapsToLast: shiftWrap.key === lastStopState.key,
      shiftWrapName: shiftWrap.name.slice(0, 60), lastStopName: lastStopState.name.slice(0, 60),
      stopKeys: tabStops.map((s) => s.key),
      stopNames: tabStops.map((s) => `${s.tag}:${s.name.slice(0, 50)}`),
    };
    evidence.tabCycle = tabSummary;
    check('tabTrapKeepsFocusInsideDialogAcrossFullCycle', !escapedTrap && wrapped && tabSummary.allInDialog && tabStops.length === firstStop.count, JSON.stringify({ tabbable: firstStop.count, visited: tabStops.length, wrapped, escapedTrap }));
    check('tabCycleAndShiftTabWrapFirstToLast', tabSummary.shiftTabFromFirstWrapsToLast, JSON.stringify({ shiftWrap: shiftWrap.key, last: lastStopState.key, shiftName: shiftWrap.name.slice(0, 50) }));
    check('everyDialogTabStopHasAccessibleName', tabSummary.allNamed, JSON.stringify(tabStops.filter((s) => !s.name).slice(0, 3)));
    check('everyDialogTabStopHasVisibleFocusIndicator', tabSummary.missingFocusIndicator.length === 0, JSON.stringify(tabSummary.missingFocusIndicator.slice(0, 5)),
      { group: 'focus-indicator', severity: 'medium', category: 'focus-visible', title: 'A Help Center Tab stop shows no visible focus indicator', remedy: 'Add a :focus-visible outline (>=2px, contrast >=3:1 against adjacent colors) or an equivalent visible ring; .help-search-input sets outline:0 and relies only on a parent border-color change.', detail: JSON.stringify(tabSummary.missingFocusIndicator.slice(0, 5)) });

    // --- 7. Escape closes; draft / selection / scroll / focus restored (immediate).
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(300);
    const afterEscape = await page.evaluate(readDraftState);
    evidence.snapshot.afterImmediate = afterEscape;
    check('escapeRestoresDraft', afterEscape.value === draftText, String(afterEscape.value));
    check('escapeRestoresSelection', afterEscape.start === 6 && afterEscape.end === 17, JSON.stringify({ start: afterEscape.start, end: afterEscape.end }));
    check('escapeRestoresScroll', afterEscape.scrollTop === preState.scrollTop && afterEscape.scrollTop > 0, String(afterEscape.scrollTop));
    check('escapeReturnsFocusToExactOpenerAndReleasesInert', afterEscape.activeIsStableOpener && afterEscape.appInert === false, JSON.stringify({ activeId: afterEscape.activeId, openerId: afterEscape.openerId, stableOpener: afterEscape.activeIsStableOpener, inert: afterEscape.appInert }),
      { group: 'focus-return-rendered-opener', severity: 'medium', category: 'focus-return', title: 'Escape/close does not return focus to the exact opener after background re-render', remedy: 'On close, re-resolve the opener by a stable identity (id / data-help-trigger / data-sidebar-id) when the original node is disconnected, instead of falling back to the header Help button or leaving focus on the header; alternatively pause app re-renders of the opening region while the modal is open.', detail: `immediate: active=${afterEscape.activeId} opener=${afterEscape.openerId}` });
    check('skipLinkAndToastInertReleasedOnClose', afterEscape.skipLinkInert === false && afterEscape.toastInert === false, JSON.stringify({ skipLinkInert: afterEscape.skipLinkInert, toastInert: afterEscape.toastInert }));
    check('helpContentClearedFromDomOnClose', afterEscape.hostHtmlLen === 0, String(afterEscape.hostHtmlLen));
    check('helpHashClearedOnClose', afterEscape.hash === '', afterEscape.hash);

    // --- 8. Snapshot survives the background queue poll (1.8 s re-render).
    await page.evaluate(() => { window.__w343Opener = document.activeElement; });
    await page.keyboard.press('F1');
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
    await sleep(2700);
    const stillOpenAfterPoll = await page.evaluate(() => ({ open: !document.getElementById('v3-help-center').hidden, value: document.getElementById('v3-input')?.value, connected: Boolean(window.__w343Opener && window.__w343Opener.isConnected) }));
    const auxAfterPoll = await page.evaluate(() => {
      const s = document.querySelector('a.skip-link'); const t = document.getElementById('v3-toast');
      return { skipLinkInert: s ? s.inert === true : null, toastInert: t ? t.inert === true : null };
    });
    evidence.snapshot.auxAfterPoll = auxAfterPoll;
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(350);
    const afterSteady = await page.evaluate(readDraftState);
    evidence.snapshot.afterSteadyPoll = afterSteady;
    evidence.snapshot.openerConnectedAfterPoll = stillOpenAfterPoll.connected;
    check('draftSurvivesBackgroundPollAndIsRestored', afterSteady.value === draftText, JSON.stringify({ during: stillOpenAfterPoll.value, after: afterSteady.value }));
    check('selectionSurvivesBackgroundPollAndIsRestored', afterSteady.start === 6 && afterSteady.end === 17, JSON.stringify({ start: afterSteady.start, end: afterSteady.end }));
    check('scrollSurvivesBackgroundPollAndIsRestored', afterSteady.scrollTop === preState.scrollTop, JSON.stringify({ before: preState.scrollTop, after: afterSteady.scrollTop }));
    check('skipLinkAndToastStayInertAfterQueuePollWhileHelpOpen', auxAfterPoll.skipLinkInert === true && auxAfterPoll.toastInert === true, JSON.stringify(auxAfterPoll),
      { group: 'background-focusable', severity: 'low', category: 'inert', title: 'Focusable content outside #v3-app remained outside inert while Help modal is open', remedy: 'Keep a.skip-link and #v3-toast inert for the whole time Help is open: syncSidebarChrome() removes the skip-link inert attribute on every sidebar re-render (renderQueueUi → renderSidebarModel) unless it also checks HELP_UI_STATE.open, or re-apply helpSetBackgroundInert(true) after the re-render.', detail: JSON.stringify(auxAfterPoll) });
    check('steadyEscapeReturnsFocusToComposerOpenerAfterPoll', afterSteady.activeIsStableOpener, JSON.stringify({ openerConnected: stillOpenAfterPoll.connected, activeId: afterSteady.activeId, openerId: afterSteady.openerId, stableOpener: afterSteady.activeIsStableOpener }),
      { group: 'focus-return-rendered-opener', severity: 'medium', category: 'focus-return', title: 'Escape/close does not return focus to the exact opener after background re-render', remedy: 'On close, re-resolve the opener by a stable identity (id / data-help-trigger / data-sidebar-id) when the original node is disconnected, instead of falling back to the header Help button; alternatively pause app re-renders of the opening region while the modal is open.', detail: `F1 composer opener after 2.7s poll: connected=${stillOpenAfterPoll.connected}; active=${afterSteady.activeId}; opener=${afterSteady.openerId}` });
    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(350);

    // --- 9. Header / sidebar footer / sidebar nav openers: immediate + steady-state focus return.
    for (const [name, sel] of [['header', '#v3-help-open-header'], ['footer', '#v3-help-open-footer'], ['nav', '#v3-help-open-nav']]) {
      const loc = page.locator(sel);
      // immediate
      await loc.click();
      await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
      await sleep(200);
      const opened = await page.evaluate(collectHelpAudit);
      check(`opener_${name}_opensDialogFocusInside`, opened.open && opened.dialog.role === 'dialog' && opened.dialog.activeInDialog, JSON.stringify({ active: opened.dialog.activeId, inDialog: opened.dialog.activeInDialog }));
      await page.keyboard.press('Escape');
      await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
      await sleep(150);
      const imm = await page.evaluate(readDraftState);
      check(`opener_${name}_immediateEscapeReturnsExactOpener`, imm.activeIsStableOpener, JSON.stringify({ active: imm.activeId, activeTag: imm.activeTag, opener: imm.openerId, activeMarker: imm.activeIsMarkedOpener, stableOpener: imm.activeIsStableOpener }),
        { group: 'focus-return-rendered-opener', severity: 'medium', category: 'focus-return', title: 'Escape/close does not return focus to the exact opener after background re-render', remedy: 'Re-resolve a disconnected opener by stable identity on close (id/data-help-open/data-help-trigger) instead of falling back to the header Help button.', detail: `immediate ${name}: active=${imm.activeId} opener=${imm.openerId}` });
      // steady (wait past the 1.8s queue poll and the 40ms hook sweep)
      await loc.click();
      await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
      await sleep(2800);
      const connectedBefore = await page.evaluate(() => ({ connected: Boolean(window.__w343Opener && window.__w343Opener.isConnected), openerId: window.__w343Opener && window.__w343Opener.id }));
      await page.keyboard.press('Escape');
      await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
      await sleep(150);
      const st = await page.evaluate(readDraftState);
      evidence.openers[name] = { immediate: { activeId: imm.activeId, exact: imm.activeIsStableOpener, sameNode: imm.activeIsMarkedOpener }, steady: { connectedBefore, activeId: st.activeId, activeMarker: st.activeIsMarkedOpener, exact: st.activeIsStableOpener } };
      check(`opener_${name}_steadyEscapeReturnsExactOpener`, st.activeIsStableOpener, JSON.stringify({ connectedBefore, active: st.activeId, opener: st.openerId, activeId: st.activeId, stableOpener: st.activeIsStableOpener }),
        { group: 'focus-return-rendered-opener', severity: 'medium', category: 'focus-return', title: 'Escape/close does not return focus to the exact opener after background re-render', remedy: 'Re-resolve a disconnected opener by stable identity on close (id/data-help-open/data-help-trigger) instead of falling back to the header Help button; or pause the app re-render while the modal is open.', detail: `${name} after 2.8s: openerConnected=${connectedBefore.connected}; activeId=${st.activeId}; openerId=${st.openerId}` });
    }

    // --- 10. F1 opener + palette opener (immediate & steady).
    await page.locator('#v3-input').click();
    await page.evaluate(() => { document.getElementById('v3-input').focus(); window.__w343Opener = document.getElementById('v3-input'); });
    await page.keyboard.press('F1');
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
    await sleep(150);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(150);
    const f1Immediate = await page.evaluate(readDraftState);
    check('opener_F1_immediateEscapeReturnsExactComposerOpener', f1Immediate.activeIsStableOpener && f1Immediate.activeId === 'v3-input', JSON.stringify({ active: f1Immediate.activeId, marker: f1Immediate.activeIsMarkedOpener, stableOpener: f1Immediate.activeIsStableOpener }),
      { group: 'focus-return-rendered-opener', severity: 'medium', category: 'focus-return', title: 'Escape/close does not return focus to the exact opener after background re-render', remedy: 'Re-resolve the F1 opener by id (#v3-input / #v3-help-open-header) when it was disconnected by the queue poll instead of falling back to the header button.', detail: `F1 immediate: active=${f1Immediate.activeId}` });
    evidence.openers.F1 = { immediate: { activeId: f1Immediate.activeId, exact: f1Immediate.activeIsStableOpener, sameNode: f1Immediate.activeIsMarkedOpener } };
    await page.evaluate(() => { document.getElementById('v3-input').focus(); window.__w343Opener = document.getElementById('v3-input'); });
    await page.keyboard.press('F1');
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
    await sleep(2800);
    const f1ConnectedBefore = await page.evaluate(() => Boolean(window.__w343Opener && window.__w343Opener.isConnected));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(150);
    const f1Steady = await page.evaluate(readDraftState);
    evidence.openers.F1.steady = { connectedBefore: f1ConnectedBefore, activeId: f1Steady.activeId, activeMarker: f1Steady.activeIsMarkedOpener, exact: f1Steady.activeIsStableOpener };
    check('opener_F1_steadyEscapeReturnsExactComposerOpener', f1Steady.activeIsStableOpener, JSON.stringify({ connectedBefore: f1ConnectedBefore, active: f1Steady.activeId, opener: f1Steady.openerId, stableOpener: f1Steady.activeIsStableOpener }),
      { group: 'focus-return-rendered-opener', severity: 'medium', category: 'focus-return', title: 'Escape/close does not return focus to the exact opener after background re-render', remedy: 'When the F1 opener (#v3-input) was replaced by the background queue poll, re-focus the re-rendered #v3-input (or the stable equivalent) instead of falling back to the header Help button.', detail: `F1 after 2.8s poll: openerConnected=${f1ConnectedBefore}; activeId=${f1Steady.activeId}; openerId=${f1Steady.openerId}` });

    // Palette: pre-palette focus (the composer) becomes the help opener because
    // the palette item is unmounted when its action runs.
    await page.evaluate(() => { document.getElementById('v3-input').focus(); });
    await page.evaluate(() => { window.__w343Opener = document.getElementById('v3-palette-open'); });
    await page.locator('#v3-palette-open').click();
    await page.waitForSelector('#v3-palette:not([hidden]) #v3-palette-input', { state: 'visible', timeout: 5000 });
    await page.locator('#v3-palette-input').fill('Help Center');
    await page.waitForSelector('#v3-palette-list .palette-item', { state: 'visible', timeout: 5000 });
    const paletteItemText = await page.locator('#v3-palette-list .palette-item').first().innerText();
    await page.locator('#v3-palette-list .palette-item').first().click();
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
    await sleep(200);
    const paletteDialog = await page.evaluate(collectHelpAudit);
    evidence.openers.palette = { itemText: paletteItemText.replace(/\s+/g, ' ').trim().slice(0, 100), focusInside: paletteDialog.dialog.activeInDialog, activeId: paletteDialog.dialog.activeId, paletteClosed: await page.evaluate(() => document.getElementById('v3-palette').hidden === true) };
    check('paletteListsHelpCenterActionAndOpensAccessibleDialog', /Help Center/.test(paletteItemText) && paletteDialog.open && paletteDialog.dialog.role === 'dialog' && paletteDialog.dialog.activeInDialog && evidence.openers.palette.paletteClosed, JSON.stringify(evidence.openers.palette));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(150);
    const paletteAfter = await page.evaluate(readDraftState);
    check('opener_palette_immediateEscapeReturnsToPrePaletteFocus', paletteAfter.activeIsStableOpener && paletteAfter.activeId === 'v3-palette-open', JSON.stringify({ active: paletteAfter.activeId, marker: paletteAfter.activeIsMarkedOpener, stableOpener: paletteAfter.activeIsStableOpener }));
    evidence.openers.palette.immediate = { activeId: paletteAfter.activeId, exact: paletteAfter.activeIsStableOpener, sameNode: paletteAfter.activeIsMarkedOpener };
    // steady palette opener
    await page.evaluate(() => { document.getElementById('v3-input').focus(); });
    await page.evaluate(() => { window.__w343Opener = document.getElementById('v3-palette-open'); });
    await page.locator('#v3-palette-open').click();
    await page.waitForSelector('#v3-palette:not([hidden]) #v3-palette-input', { state: 'visible', timeout: 5000 });
    await page.locator('#v3-palette-input').fill('Help Center');
    await page.waitForSelector('#v3-palette-list .palette-item', { state: 'visible', timeout: 5000 });
    await page.locator('#v3-palette-list .palette-item').first().click();
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
    await sleep(2800);
    const palConnectedBefore = await page.evaluate(() => Boolean(window.__w343Opener && window.__w343Opener.isConnected));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(150);
    const palSteady = await page.evaluate(readDraftState);
    evidence.openers.palette.steady = { connectedBefore: palConnectedBefore, activeId: palSteady.activeId, exact: palSteady.activeIsStableOpener, sameNode: palSteady.activeIsMarkedOpener };
    check('opener_palette_steadyEscapeReturnsExactPrePaletteFocus', palSteady.activeIsStableOpener, JSON.stringify({ connectedBefore: palConnectedBefore, active: palSteady.activeId, stableOpener: palSteady.activeIsStableOpener }),
      { group: 'focus-return-rendered-opener', severity: 'medium', category: 'focus-return', title: 'Escape/close does not return focus to the exact opener after background re-render', remedy: 'When the palette return-focus node was replaced by the queue poll, re-focus its stable equivalent (#v3-input) instead of falling back to the header Help button.', detail: `palette after 2.8s poll: connected=${palConnectedBefore}; activeId=${palSteady.activeId}` });

    // --- 11. English search: labelled input, live announced results, ARIA.
    await page.locator('#v3-help-open-header').click();
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
    await sleep(300);
    const searchMeta = await page.evaluate(() => {
      const input = document.getElementById('v3-help-search');
      const cat = document.getElementById('v3-help-category');
      const labels = input && input.labels ? [...input.labels].map((l) => l.textContent.trim()) : [];
      const catLabels = cat && cat.labels ? [...cat.labels].map((l) => l.textContent.trim()) : [];
      const announce = document.getElementById('v3-help-announce');
      const controls = input ? input.getAttribute('aria-controls') : null;
      return {
        inputType: input?.type, labelText: labels.join(' '), categoryLabel: catLabels.join(' '), ariaControls: controls,
        ariaControlsResolves: Boolean(controls && document.getElementById(controls)),
        announceRole: announce?.getAttribute('role'), announceLive: announce?.getAttribute('aria-live'), announceAtomic: announce?.getAttribute('aria-atomic'),
        announceTextBefore: announce?.textContent || '',
        inputPlaceholder: input?.getAttribute('placeholder') || '',
      };
    });
    evidence.search.meta = searchMeta;
    check('searchInputLabelledByLabelNotPlaceholder', searchMeta.labelText === 'Search help' && searchMeta.inputType === 'search' && searchMeta.inputPlaceholder.length > 0, JSON.stringify(searchMeta));
    check('searchCategorySelectLabelled', searchMeta.categoryLabel === 'Category filter', searchMeta.categoryLabel);
    check('searchInputAriaControlsResolvesAndAnnounceRegionIsPoliteLive', searchMeta.ariaControlsResolves && searchMeta.announceRole === 'status' && searchMeta.announceLive === 'polite' && searchMeta.announceAtomic === 'true', JSON.stringify(searchMeta));

    const searchReqBefore = helpRequests.filter((r) => r.path.endsWith('/help/search')).length;
    await page.locator('#v3-help-search').fill('restore backup');
    await page.waitForSelector('[data-help-results]', { state: 'visible', timeout: 10000 });
    await waitUntil(async () => (await page.evaluate(() => document.getElementById('v3-help-announce')?.textContent || '')).includes('results for'), { timeout: 8000, label: 'live search announcement' });
    await sleep(200);
    const searchUi = await page.evaluate(() => {
      const box = document.querySelector('[data-help-results]');
      const count = box.querySelector('.help-results-count');
      const announce = document.getElementById('v3-help-announce');
      const results = [...box.querySelectorAll('.help-result')];
      return {
        total: Number(box.getAttribute('data-help-total')),
        results: results.length,
        marks: box.querySelectorAll('.help-snippet mark').length,
        snippets: box.querySelectorAll('.help-snippet').length,
        listTag: box.querySelector('ol')?.tagName || null,
        firstTitle: box.querySelector('.help-result-title')?.textContent || '',
        firstTitleTag: box.querySelector('.help-result-title')?.tagName || null,
        countRole: count?.getAttribute('role'), countText: count?.textContent || '',
        countLive: count?.getAttribute('aria-live'),
        announceText: announce?.textContent || '',
        announceLive: announce?.getAttribute('aria-live'),
        categoryOptions: document.querySelectorAll('#v3-help-category option').length,
        resultNames: results.slice(0, 3).map((r) => (r.querySelector('.help-result-title')?.textContent || '').trim()),
      };
    });
    evidence.search.en = searchUi;
    check('englishSearchReturnsResultsSnippetsMarksInList', searchUi.total === 14 && searchUi.results > 0 && searchUi.snippets === searchUi.results && searchUi.marks > 0 && searchUi.listTag === 'OL', JSON.stringify(searchUi));
    check('searchResultsCountIsLiveStatusAndAnnounceRegionUpdates', searchUi.countRole === 'status' && /14 results for/.test(searchUi.countText) && /14 results for/.test(searchUi.announceText) && searchUi.announceLive === 'polite', JSON.stringify({ count: searchUi.countText, announce: searchUi.announceText, live: searchUi.announceLive }));
    check('searchUsesOnlyOneAdditionalGetHelpSearch', helpRequests.filter((r) => r.path.endsWith('/help/search')).length === searchReqBefore + 1 && helpRequests.filter((r) => r.path.endsWith('/help/search')).every((r) => r.method === 'GET'), 'GET only');
    check('searchResultTitlesAreNamedButtons', searchUi.firstTitleTag === 'BUTTON' && searchUi.firstTitle.length > 0 && searchUi.resultNames.every(Boolean), JSON.stringify(searchUi.resultNames));
    const auditSearch = await page.evaluate(collectHelpAudit);
    evidence.contrast.lightSearch = auditSearch.contrast;
    check('lightContrastSearchNoFailures', auditSearch.contrast.failureCount === 0, JSON.stringify({ checked: auditSearch.contrast.checked, failures: auditSearch.contrast.failures.slice(0, 4) }),
      { group: 'contrast', severity: 'medium', category: 'contrast', title: 'Help Center text below WCAG AA contrast', remedy: 'Adjust the failing text/background token pair to >=4.5:1 for normal text (>=3:1 for large text) in the affected theme.', detail: JSON.stringify(auditSearch.contrast.failures.slice(0, 6)) });
    check('lightSearchTargetsAtLeast24px', auditSearch.targets.under24Count === 0, JSON.stringify({ under24: auditSearch.targets.under24Count, groups: summarizeUnder24(auditSearch.targets.under24) }),
      { group: 'target-size-under24', severity: 'medium', category: 'target-size', title: 'Help Center controls are below the 24×24 CSS px WCAG 2.2 AA target minimum', remedy: 'Raise .help-result-title / .help-anchor-chip / .help-q hit areas to at least 24×24 CSS px (44×44 advisory); the WCAG 2.5.8 spacing exception was NOT evaluated.', detail: `search results: ${auditSearch.targets.under24Count} below 24 — ${JSON.stringify(summarizeUnder24(auditSearch.targets.under24))}` });
    const resultTitleTargets = await page.evaluate(() => {
      const els = [...document.querySelectorAll('#v3-help-center .help-result-title')].filter((el) => {
        const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden';
      });
      const heights = els.map((el) => Math.round(el.getBoundingClientRect().height * 10) / 10);
      const widths = els.map((el) => Math.round(el.getBoundingClientRect().width * 10) / 10);
      return { count: els.length, minWidth: widths.length ? Math.min(...widths) : null, minHeight: heights.length ? Math.min(...heights) : null, heights, widths };
    });
    evidence.targets.resultTitle = resultTitleTargets;
    evidence.search.targets = { resultTitle: resultTitleTargets };
    check('searchResultTitleTargetsAtLeast24px', resultTitleTargets.count > 0 && resultTitleTargets.minWidth >= 24 && resultTitleTargets.minHeight >= 24, JSON.stringify(resultTitleTargets),
      { group: 'target-size-under24', severity: 'medium', category: 'target-size', title: 'Help Center controls are below the 24×24 CSS px WCAG 2.2 AA target minimum', remedy: 'Raise the .help-result-title hit area to at least 24×24 CSS px (44×44 advisory); the WCAG 2.5.8 spacing exception was NOT evaluated.', detail: JSON.stringify(resultTitleTargets) });
    check('searchStillHasNoNamelessControls', auditSearch.nameless.length === 0, JSON.stringify(auditSearch.nameless.slice(0, 3)));
    await shot('02-search-en');

    // --- 12. Article: headings, anchor target semantics, deep-link hash, anchor chip jump.
    await page.locator('.help-result-title').first().click();
    await page.waitForSelector('.help-article .help-section.is-target', { state: 'visible', timeout: 10000 });
    await sleep(400);
    const articleUi = await page.evaluate(() => {
      const a = document.querySelector('.help-article');
      const target = a.querySelector('.help-section.is-target');
      const labelId = target?.getAttribute('aria-labelledby');
      const heading = labelId ? document.getElementById(labelId) : null;
      const chips = [...a.querySelectorAll('.help-anchor-chip')].map((c) => ({ name: (c.innerText || '').trim(), anchor: c.getAttribute('data-help-anchor') }));
      return {
        slug: a.getAttribute('data-help-article-slug'), locale: a.getAttribute('data-help-article-locale'), dir: a.getAttribute('dir'),
        title: document.getElementById('v3-help-article-title')?.textContent || '',
        titleTag: document.getElementById('v3-help-article-title')?.tagName || null,
        anchors: chips.length, chips: chips.slice(0, 12),
        sections: a.querySelectorAll('.help-section').length,
        sectionHeadingTags: [...a.querySelectorAll('.help-section')].map((s) => s.querySelector('h3')?.tagName || null),
        targetId: target?.getAttribute('data-help-section') || null,
        targetDomId: target?.id || null,
        targetLabelledBy: labelId, targetHeading: heading?.textContent || '', targetHeadingTag: heading?.tagName || null,
        targetAccessibleNameResolves: Boolean(labelId && heading && heading.textContent.trim()),
        targetTabindex: target?.getAttribute('tabindex') || null,
        activeId: document.activeElement?.id || null,
        targetFocused: document.activeElement === target,
        targetInViewport: target ? (() => { const r = target.getBoundingClientRect(); return r.top >= 0 && r.top < window.innerHeight; })() : false,
        hash: location.hash,
        status: a.querySelector('[data-help-article-status]')?.textContent || '',
      };
    });
    evidence.article.en = articleUi;
    check('articleOpensAtExactDeepLinkedSection', articleUi.slug === 'backup-restore' && articleUi.targetId === 'restore' && articleUi.targetDomId === 'help-section-backup-restore-restore' && articleUi.targetInViewport, JSON.stringify(articleUi));
    check('articleTitleIsH2AndSectionsAreH3', articleUi.titleTag === 'H2' && articleUi.sections >= 4 && articleUi.sectionHeadingTags.every((t) => t === 'H3'), JSON.stringify({ title: articleUi.titleTag, sections: articleUi.sections, tags: [...new Set(articleUi.sectionHeadingTags)] }));
    const articleAudit = await page.evaluate(collectHelpAudit);
    evidence.outline.article = articleAudit.visibleDocHeadings.slice(0, 30);
    check('articleHeadingOutlineStartsWithH1', headingOutlineIssues(articleAudit.visibleDocHeadings).length === 0, JSON.stringify({ outline: articleAudit.visibleDocHeadings.slice(0, 10), issues: headingOutlineIssues(articleAudit.visibleDocHeadings) }),
      { group: 'heading-no-h1', severity: 'low', category: 'heading-structure', title: 'Visible heading outline starts at h2: the only h1 is inside the inert app', remedy: 'Give the modal a visible h1 (the dialog or article title) when the background h1 is inert; keep section headings nested below it.', detail: JSON.stringify({ outline: articleAudit.visibleDocHeadings.slice(0, 8), issues: headingOutlineIssues(articleAudit.visibleDocHeadings) }) });
    check('articleHeadingLevelsDoNotSkip', !headingOutlineIssues(articleAudit.headings).some((i) => i.code === 'heading-level-skip'), JSON.stringify(articleAudit.headings.slice(0, 8)),
      { group: 'heading-skip', severity: 'medium', category: 'heading-structure', title: 'Help dialog heading levels skip a level', remedy: 'Keep the dialog title / article title / section headings in a nested order without a jump.', detail: JSON.stringify(headingOutlineIssues(articleAudit.headings)) });
    check('articleAnchorChipsNamedAndMatchSectionHeadings', articleUi.anchors >= 4 && articleUi.chips.every((c) => c.name && !/^[?#]/.test(c.name)), JSON.stringify(articleUi.chips.slice(0, 6)));
    check('targetSectionAriaLabelledbyResolvesToItsHeadingAndFocusesIt', articleUi.targetAccessibleNameResolves && articleUi.targetHeadingTag === 'H3' && articleUi.targetTabindex === '-1' && (articleUi.targetFocused || articleUi.activeId === articleUi.targetDomId), JSON.stringify({ label: articleUi.targetHeading, tag: articleUi.targetHeadingTag, active: articleUi.activeId, focused: articleUi.targetFocused }));
    check('articleShowsUnreviewedStatusAndHashDeepLink', /unreviewed/i.test(articleUi.status) && /help=backup-restore/.test(articleUi.hash), JSON.stringify({ status: articleUi.status, hash: articleUi.hash }));
    evidence.contrast.lightArticle = articleAudit.contrast;
    check('lightContrastArticleNoFailures', articleAudit.contrast.failureCount === 0, JSON.stringify({ checked: articleAudit.contrast.checked, failures: articleAudit.contrast.failures.slice(0, 4) }),
      { group: 'contrast', severity: 'medium', category: 'contrast', title: 'Help Center text below WCAG AA contrast', remedy: 'Adjust the failing text/background token pair to >=4.5:1 for normal text (>=3:1 for large text) in the affected theme.', detail: JSON.stringify(articleAudit.contrast.failures.slice(0, 6)) });
    check('lightArticleTargetsAtLeast24px', articleAudit.targets.under24Count === 0, JSON.stringify({ under24: articleAudit.targets.under24Count, groups: summarizeUnder24(articleAudit.targets.under24) }),
      { group: 'target-size-under24', severity: 'medium', category: 'target-size', title: 'Help Center controls are below the 24×24 CSS px WCAG 2.2 AA target minimum', remedy: 'Raise .help-anchor-chip / .help-result-title / .help-q hit areas to at least 24×24 CSS px (44×44 advisory); the WCAG 2.5.8 spacing exception was NOT evaluated.', detail: `article: ${articleAudit.targets.under24Count} below 24 — ${JSON.stringify(summarizeUnder24(articleAudit.targets.under24))}` });
    check('articleStillHasNoNamelessControls', articleAudit.nameless.length === 0, JSON.stringify(articleAudit.nameless.slice(0, 3)));
    await shot('03-article-deeplink-en');

    // Anchor chip jump updates target, hash and focus.
    const anchorWanted = await page.locator('.help-article [data-help-anchor]:not(.active)').first().getAttribute('data-help-anchor');
    await page.locator('.help-article [data-help-anchor]:not(.active)').first().click();
    await sleep(350);
    const anchorUi = await page.evaluate(() => {
      const target = document.querySelector('.help-article .help-section.is-target');
      const heading = target && target.getAttribute('aria-labelledby') ? document.getElementById(target.getAttribute('aria-labelledby')) : null;
      return {
        targetId: target?.getAttribute('data-help-section') || null,
        heading: heading?.textContent || '', headingTag: heading?.tagName || null,
        hash: location.hash, activeId: document.activeElement?.id || null,
        activeIsTarget: document.activeElement === target,
        announce: document.getElementById('v3-help-announce')?.textContent || '',
      };
    });
    evidence.article.anchorJump = { wanted: anchorWanted, ...anchorUi };
    check('anchorChipJumpsToRealSectionFocusesItUpdatesHashAndAnnounces', anchorUi.targetId === anchorWanted && anchorUi.headingTag === 'H3' && anchorUi.activeIsTarget && anchorUi.hash.includes(anchorWanted) && anchorUi.announce.length > 0, JSON.stringify(anchorUi));

    // Back restores the exact search state without re-querying.
    const searchReqBeforeBack = helpRequests.filter((r) => r.path.endsWith('/help/search')).length;
    await page.locator('#v3-help-back-top').click();
    await page.waitForSelector('[data-help-results]', { state: 'visible', timeout: 10000 });
    await sleep(200);
    const backUi = await page.evaluate(() => ({
      input: document.getElementById('v3-help-search')?.value || '',
      results: document.querySelectorAll('.help-result').length,
      total: document.querySelector('[data-help-results]')?.getAttribute('data-help-total') || null,
    }));
    check('backRestoresSearchStateWithoutRequery', backUi.input === 'restore backup' && Number(backUi.total) === 14 && backUi.results > 0 && helpRequests.filter((r) => r.path.endsWith('/help/search')).length === searchReqBeforeBack, JSON.stringify(backUi));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(150);

    // --- 13. Contextual ? help: accessible label, focus, honest boundary, exact ref, read-only, read-more.
    const permTrigger = page.locator('#v3-composer .help-q[data-help-trigger="settings.permissions.mode"]').first();
    const permissionBefore = await page.locator('#v3-permission').inputValue();
    const permTriggerMeta = await permTrigger.evaluate((el) => ({ ariaLabel: el.getAttribute('aria-label'), text: el.textContent.trim(), type: el.getAttribute('type'), inLabel: Boolean(el.closest('label')), inButton: Boolean(el.parentElement && el.parentElement.closest('button,a,summary')), id: el.getAttribute('data-help-trigger') }));
    evidence.contextual.trigger = permTriggerMeta;
    check('permissionTriggerHasAccessibleNameAndIsAStandaloneTypeButton', permTriggerMeta.ariaLabel === 'Help: Permission mode' && permTriggerMeta.text === '?' && permTriggerMeta.type === 'button' && !permTriggerMeta.inLabel && !permTriggerMeta.inButton, JSON.stringify(permTriggerMeta));
    await permTrigger.click();
    await page.waitForSelector('#help-context-title', { state: 'visible', timeout: 10000 });
    await sleep(350);
    const ctxUi = await page.evaluate(() => ({
      id: document.querySelector('.help-context')?.getAttribute('data-help-context-id') || null,
      role: document.querySelector('.help-dialog')?.getAttribute('role'),
      modal: document.querySelector('.help-dialog')?.getAttribute('aria-modal'),
      title: document.getElementById('help-context-title')?.textContent || '',
      answer: document.querySelector('.help-context-answer')?.textContent || '',
      boundary: document.querySelector('.help-context-boundary')?.textContent || '',
      ref: document.querySelector('[data-help-context-article]')?.getAttribute('data-help-context-article') || null,
      permission: document.getElementById('v3-permission')?.value,
      activeId: document.activeElement?.id || null,
      activeInDialog: Boolean(document.getElementById('v3-help-center').contains(document.activeElement)),
      activeTag: document.activeElement?.tagName || null,
      inert: document.getElementById('v3-app').inert === true,
    }));
    evidence.contextual.permission = ctxUi;
    check('contextualPermissionHelpShowsPlainAnswerBoundaryAndExactRef', ctxUi.id === 'settings.permissions.mode' && ctxUi.title === 'Permission mode' && /Permission mode sets/.test(ctxUi.answer) && ctxUi.ref === 'full-admin-access#what' && /Help only/.test(ctxUi.boundary), JSON.stringify({ id: ctxUi.id, title: ctxUi.title, ref: ctxUi.ref, boundary: ctxUi.boundary }));
    check('contextualHelpNeverChangesTheDescribedControl', ctxUi.permission === permissionBefore, JSON.stringify({ before: permissionBefore, after: ctxUi.permission }));
    check('contextualFocusMovedToContextTitleInsideStillModalDialog', ctxUi.activeId === 'help-context-title' && ctxUi.activeInDialog && ctxUi.role === 'dialog' && ctxUi.modal === 'true', JSON.stringify({ active: ctxUi.activeId, inDialog: ctxUi.activeInDialog, role: ctxUi.role }));
    const ctxAudit = await page.evaluate(collectHelpAudit);
    evidence.contrast.lightContextual = ctxAudit.contrast;
    evidence.contextual.audit = { nameless: ctxAudit.nameless, contrast: ctxAudit.contrast, targetsUnder24: ctxAudit.targets.under24Count, headings: ctxAudit.headings };
    check('contextualViewHasNoNamelessControls', ctxAudit.nameless.length === 0, JSON.stringify(ctxAudit.nameless.slice(0, 3)));
    check('lightContextualTargetsAtLeast24px', ctxAudit.targets.under24Count === 0, JSON.stringify({ under24: ctxAudit.targets.under24Count, groups: summarizeUnder24(ctxAudit.targets.under24) }),
      { group: 'target-size-under24', severity: 'medium', category: 'target-size', title: 'Help Center controls are below the 24×24 CSS px WCAG 2.2 AA target minimum', remedy: 'Raise the hit areas of help controls to at least 24×24 CSS px (44×44 advisory); the WCAG 2.5.8 spacing exception was NOT evaluated.', detail: `contextual: ${ctxAudit.targets.under24Count} below 24 — ${JSON.stringify(summarizeUnder24(ctxAudit.targets.under24))}` });
    check('contextualViewHeadingLevelsDoNotSkip', !headingOutlineIssues(ctxAudit.headings).some((i) => i.code === 'heading-level-skip'), JSON.stringify(ctxAudit.headings));
    check('lightContrastContextualNoFailures', ctxAudit.contrast.failureCount === 0, JSON.stringify({ checked: ctxAudit.contrast.checked, failures: ctxAudit.contrast.failures.slice(0, 3) }),
      { group: 'contrast', severity: 'medium', category: 'contrast', title: 'Help Center text below WCAG AA contrast', remedy: 'Adjust the failing text/background token pair to >=4.5:1 for normal text in the affected theme.', detail: JSON.stringify(ctxAudit.contrast.failures.slice(0, 6)) });
    await shot('04-contextual-permission');

    await page.locator('[data-help-context-article]').click();
    await page.waitForSelector('.help-section.is-target', { state: 'visible', timeout: 10000 });
    await sleep(350);
    const ctxArticle = await page.evaluate(() => ({
      slug: document.querySelector('.help-article')?.getAttribute('data-help-article-slug') || null,
      target: document.querySelector('.help-section.is-target')?.getAttribute('data-help-section') || null,
      title: document.getElementById('v3-help-article-title')?.textContent || '',
      activeId: document.activeElement?.id || null,
    }));
    check('contextualReadMoreOpensTheExactArticleSection', ctxArticle.slug === 'full-admin-access' && ctxArticle.target === 'what' && ctxArticle.activeId === 'help-section-full-admin-access-what', JSON.stringify(ctxArticle));
    await page.locator('#v3-help-back-top').click();
    await page.waitForSelector('#help-context-title', { state: 'visible', timeout: 10000 });
    check('backFromContextualArticleReturnsToContextualAnswer', (await page.locator('.help-context-answer').count()) === 1);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);
    const ctxAfter = await page.evaluate(readDraftState);
    check('contextualCloseReturnsFocusToItsExactQuestionMarkImmediate', ctxAfter.activeIsStableOpener && ctxAfter.activeTrigger === 'settings.permissions.mode', JSON.stringify({ active: ctxAfter.activeId, trigger: ctxAfter.activeTrigger, marker: ctxAfter.activeIsMarkedOpener, stableOpener: ctxAfter.activeIsStableOpener }),
      { group: 'focus-return-rendered-opener', severity: 'medium', category: 'focus-return', title: 'Escape/close does not return focus to the exact opener after background re-render', remedy: 'When the contextual trigger was re-rendered while Help was open, re-resolve the equivalent trigger by its stable data-help-trigger id and focus it on close.', detail: `immediate contextual: active=${ctxAfter.activeId} trigger=${ctxAfter.activeTrigger}` });

    // --- 14. Disabled consequential control (running row): explanation + read-only.
    runtime.db.prepare("UPDATE prompt_runs SET status = 'running' WHERE id = ?").run(seeded.promptId);
    await waitUntil(async () => (await page.locator('[data-queue-send-now][disabled]').count()) > 0, { timeout: 15000, label: 'queue row rendered with disabled Send now after fixture status change' });
    await waitUntil(async () => (await page.locator('.help-q[data-help-trigger="queue.send-now.disabled"]').count()) > 0, { timeout: 8000, label: 'queue send-now disabled contextual trigger hook' });
    const disabledBefore = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll('[data-queue-send-now]')];
      const disabledButton = buttons.find((b) => b.disabled === true) || null;
      const q = [...document.querySelectorAll('.help-q[data-help-trigger="queue.send-now.disabled"]')];
      return {
        sendNowCount: buttons.length, disabledCount: buttons.filter((b) => b.disabled === true).length,
        triggerCount: q.length, triggerLabels: q.map((el) => el.getAttribute('aria-label')),
        triggerHelpIds: q.map((el) => el.getAttribute('data-help-id')),
        triggerEnabled: q.every((el) => el.disabled !== true),
        buttonHelpId: disabledButton ? disabledButton.getAttribute('data-help-id') : null,
        enabledTriggerStillPresent: Boolean(document.querySelector('.help-q[data-help-trigger="queue.send-now"]')),
        status: [...document.querySelectorAll('[data-queue-row]')].map((r) => r.getAttribute('data-queue-status')),
      };
    });
    check('disabledSendNowHasAnEnabledNamedQuestionMarkTrigger', disabledBefore.disabledCount > 0 && disabledBefore.triggerCount > 0 && disabledBefore.triggerLabels.every((l) => l === 'Help: Send now is disabled') && disabledBefore.triggerEnabled && disabledBefore.buttonHelpId === 'queue.send-now.disabled' && disabledBefore.triggerHelpIds.every((id) => id === 'queue.send-now.disabled') && disabledBefore.enabledTriggerStillPresent === false, JSON.stringify(disabledBefore));
    const dq = page.locator('.help-q[data-help-trigger="queue.send-now.disabled"]').first();
    await dq.click();
    await page.waitForSelector('#help-context-title', { state: 'visible', timeout: 10000 });
    await sleep(300);
    const disabledCtx = await page.evaluate(() => ({
      id: document.querySelector('.help-context')?.getAttribute('data-help-context-id') || null,
      title: document.getElementById('help-context-title')?.textContent || '',
      answer: document.querySelector('.help-context-answer')?.textContent || '',
      boundary: document.querySelector('.help-context-boundary')?.textContent || '',
      activeId: document.activeElement?.id || null,
    }));
    evidence.disabledState = { ...disabledBefore, context: disabledCtx, promptStillRunning: runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(seeded.promptId)?.status };
    check('disabledSendNowHelpExplainsTheDisabledState', disabledCtx.id === 'queue.send-now.disabled' && /disabled/i.test(disabledCtx.title) && /disabled/i.test(disabledCtx.answer), JSON.stringify(disabledCtx),
      { group: 'disabled-help-explanation', severity: 'medium', category: 'honest-contextual-help', title: 'A disabled consequential Send now control gets the enabled-state contextual answer, not the disabled-state explanation', remedy: 'When the hooked control is disabled (row.status === "running"), select the embedded disabled-state entry `queue.send-now.disabled` (plain answer: "Send now is disabled for this item…") instead of always `queue.send-now`; keep the trigger enabled and labelled for the disabled state.', detail: `context helpId=${disabledCtx.id}; title="${disabledCtx.title}"; answer="${String(disabledCtx.answer).slice(0, 160)}"` });
    check('disabledHelpIsReadOnlyAndDoesNotChangeTheRunningPrompt', evidence.disabledState.promptStillRunning === 'running' && /Help only/.test(disabledCtx.boundary), JSON.stringify({ status: evidence.disabledState.promptStillRunning, boundary: disabledCtx.boundary }));

    // Keep the dialog open across a queue poll: the opener node is replaced.
    await sleep(2800);
    const dqConnectedBefore = await page.evaluate(() => ({ connected: Boolean(window.__w343Opener && window.__w343Opener.isConnected), openerTrigger: window.__w343Opener && window.__w343Opener.getAttribute && window.__w343Opener.getAttribute('data-help-trigger') }));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);
    const dqAfter = await page.evaluate(readDraftState);
    evidence.disabledState.closeAfterPoll = { connectedBefore: dqConnectedBefore, active: dqAfter.activeId, activeTrigger: dqAfter.activeTrigger, activeQueueRow: dqAfter.activeQueueRow, openerQueueRow: dqAfter.openerQueueRow, stableOpener: dqAfter.activeIsStableOpener, marker: dqAfter.activeIsMarkedOpener };
    check('contextualCloseAfterPollReturnsFocusToExactTrigger', dqAfter.activeIsStableOpener && dqAfter.activeTrigger === 'queue.send-now.disabled' && dqAfter.activeQueueRow === dqAfter.openerQueueRow, JSON.stringify({ connectedBefore: dqConnectedBefore, active: dqAfter.activeId, trigger: dqAfter.activeTrigger, activeQueueRow: dqAfter.activeQueueRow, openerQueueRow: dqAfter.openerQueueRow, stableOpener: dqAfter.activeIsStableOpener, marker: dqAfter.activeIsMarkedOpener }),
      { group: 'focus-return-rendered-opener', severity: 'medium', category: 'focus-return', title: 'Escape/close does not return focus to the exact opener after background re-render', remedy: 'After the 1.8 s queue poll replaces the trigger, closeHelpCenter cannot return focus: re-locate the trigger by data-help-trigger or re-render-stable identity and focus the equivalent node.', detail: `contextual queue.send-now.disabled after poll: openerConnected=${dqConnectedBefore.connected}; activeId=${dqAfter.activeId}; activeTrigger=${dqAfter.activeTrigger}` });

    // Restore the synthetic fixture to its original state.
    runtime.db.prepare("UPDATE prompt_runs SET status = 'queued' WHERE id = ?").run(seeded.promptId);
    await waitUntil(async () => (await page.locator('[data-queue-send-now]:not([disabled])').count()) > 0, { timeout: 15000, label: 'queue row restored to queued/enabled' });
    await waitUntil(async () => (await page.locator('.help-q[data-help-trigger="queue.send-now"]').count()) > 0, { timeout: 8000, label: 'enabled queue.send-now trigger restored' });
    await sleep(300);
    const triggerInv2 = await page.evaluate(collectTriggerInventory);
    evidence.triggers.afterDisabledState = triggerInv2;
    check('allRenderedContextualTriggersStillNameTheirTopicAfterReRenders', triggerInv2.nameless.length === 0 && triggerInv2.count === triggerInv.count, JSON.stringify({ before: triggerInv.count, after: triggerInv2.count, nameless: triggerInv2.nameless.slice(0, 2) }),
      { group: 'trigger-accessible-name', severity: 'high', category: 'accessible-name', title: 'Contextual help triggers lack an accessible name', remedy: 'Give every .help-q trigger a non-empty aria-label that names the topic (not just "?").', detail: JSON.stringify(triggerInv2.nameless.slice(0, 3)) });

    // --- 14b. Enabled queue.send-now across a 2.8 s poll: the other half of w343
    // finding 005 (the trigger that was replaced by the queue poll, stable identity).
    const qEnabled = page.locator('.help-q[data-help-trigger="queue.send-now"]').first();
    await qEnabled.click();
    await page.waitForSelector('#help-context-title', { state: 'visible', timeout: 10000 });
    await sleep(300);
    const qEnabledCtx = await page.evaluate(() => ({
      id: document.querySelector('.help-context')?.getAttribute('data-help-context-id') || null,
      title: document.getElementById('help-context-title')?.textContent || '',
    }));
    check('enabledQueueSendNowOpensTheEnabledContextEntry', qEnabledCtx.id === 'queue.send-now' && /^Send now$/i.test(qEnabledCtx.title.trim()), JSON.stringify(qEnabledCtx));
    await sleep(2800);
    const qEnabledConnectedBefore = await page.evaluate(() => ({ connected: Boolean(window.__w343Opener && window.__w343Opener.isConnected), openerTrigger: window.__w343Opener && window.__w343Opener.getAttribute && window.__w343Opener.getAttribute('data-help-trigger') }));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);
    const qEnabledAfter = await page.evaluate(readDraftState);
    evidence.enabledState = { context: qEnabledCtx, closeAfterPoll: { connectedBefore: qEnabledConnectedBefore, active: qEnabledAfter.activeId, activeTrigger: qEnabledAfter.activeTrigger, activeQueueRow: qEnabledAfter.activeQueueRow, openerQueueRow: qEnabledAfter.openerQueueRow, stableOpener: qEnabledAfter.activeIsStableOpener, marker: qEnabledAfter.activeIsMarkedOpener } };
    check('enabledQueueSendNowCloseAfterPollReturnsFocusToExactStableOpener', qEnabledAfter.activeIsStableOpener && qEnabledAfter.activeTrigger === 'queue.send-now' && qEnabledAfter.activeQueueRow === qEnabledAfter.openerQueueRow && qEnabledAfter.activeQueueRow !== null, JSON.stringify({ connectedBefore: qEnabledConnectedBefore, active: qEnabledAfter.activeId, trigger: qEnabledAfter.activeTrigger, activeQueueRow: qEnabledAfter.activeQueueRow, openerQueueRow: qEnabledAfter.openerQueueRow, stableOpener: qEnabledAfter.activeIsStableOpener, marker: qEnabledAfter.activeIsMarkedOpener }),
      { group: 'focus-return-rendered-opener', severity: 'medium', category: 'focus-return', title: 'Escape/close does not return focus to the exact opener after background re-render', remedy: 'After the 1.8 s queue poll replaces the trigger, closeHelpCenter must re-locate the trigger by data-help-trigger within its queue row and focus the equivalent node.', detail: `enabled queue.send-now after poll: openerConnected=${qEnabledConnectedBefore.connected}; activeId=${qEnabledAfter.activeId}; activeTrigger=${qEnabledAfter.activeTrigger}; row=${qEnabledAfter.activeQueueRow}` });

    // --- 15. Arabic + RTL: query results and article heading outline.
    await page.locator('#v3-quick-locale').click();
    await waitUntil(async () => await page.evaluate(() => document.documentElement.lang === 'ar' && document.documentElement.dir === 'rtl'), { timeout: 10000, label: 'Arabic locale + rtl document direction' });
    await page.locator('#v3-help-open-header').click();
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
    await sleep(400);
    const arChrome = await page.evaluate(() => ({
      dir: document.getElementById('v3-help-center').getAttribute('dir'),
      lang: document.getElementById('v3-help-center').getAttribute('lang'),
      docLang: document.documentElement.lang, docDir: document.documentElement.dir,
      title: document.getElementById('v3-help-title').textContent,
      homeArticles: document.querySelectorAll('.help-home-article').length,
      searchLabel: document.getElementById('v3-help-search')?.labels?.[0]?.textContent || '',
      dialogLabel: document.getElementById('v3-help-title').textContent,
    }));
    evidence.rtl = { chrome: arChrome };
    check('arabicHelpDialogIsRtlWithLangArAndLocalizedAccessibleName', arChrome.dir === 'rtl' && arChrome.lang === 'ar' && arChrome.docLang === 'ar' && arChrome.docDir === 'rtl' && arChrome.title === 'مركز المساعدة' && arChrome.searchLabel === 'ابحث في المساعدة', JSON.stringify(arChrome));
    const arAuditHome = await page.evaluate(collectHelpAudit);
    evidence.outline.arabicHome = arAuditHome.visibleDocHeadings.slice(0, 30);
    check('arabicHomeHeadingOutlineCheck', headingOutlineIssues(arAuditHome.visibleDocHeadings).length === 0, JSON.stringify({ issues: headingOutlineIssues(arAuditHome.visibleDocHeadings) }),
      { group: 'heading-no-h1', severity: 'low', category: 'heading-structure', title: 'Visible heading outline starts at h2: the only h1 is inside the inert app', remedy: 'Give the modal a visible h1 when the background h1 is inert; keep section headings nested below it.', detail: JSON.stringify(arAuditHome.visibleDocHeadings.slice(0, 6)) });
    await page.locator('#v3-help-search').fill('ازاي أوقف الوكيل؟');
    await page.waitForSelector('[data-help-results]', { state: 'visible', timeout: 10000 });
    await sleep(300);
    const arSearch = await page.evaluate(() => {
      const box = document.querySelector('[data-help-results]');
      const first = box.querySelector('.help-result-title');
      const snippet = box.querySelector('.help-snippet');
      return {
        total: Number(box.getAttribute('data-help-total') || 0),
        results: box.querySelectorAll('.help-result').length,
        dir: document.getElementById('v3-help-center').getAttribute('dir'),
        firstTitle: first?.textContent || '',
        firstTitleHasArabic: /[\u0600-\u06FF]/.test(first?.textContent || ''),
        snippetDir: snippet?.getAttribute('dir') || null,
        announce: document.getElementById('v3-help-announce')?.textContent || '',
      };
    });
    evidence.rtl.search = arSearch;
    check('arabicNamedQueryReturnsArabicResultsInRtlAndAnnounces', arSearch.total > 0 && arSearch.results > 0 && arSearch.dir === 'rtl' && arSearch.firstTitleHasArabic && arSearch.snippetDir === 'auto' && arSearch.announce.length > 0, JSON.stringify(arSearch));
    await shot('05-search-ar-rtl');
    await page.locator('.help-result-title').first().click();
    await page.waitForSelector('.help-article .help-section.is-target', { state: 'visible', timeout: 10000 });
    await sleep(350);
    const arArticle = await page.evaluate(() => ({
      dir: document.querySelector('.help-article')?.getAttribute('dir'),
      locale: document.querySelector('.help-article')?.getAttribute('data-help-article-locale'),
      hostLang: document.getElementById('v3-help-center').getAttribute('lang'),
      title: document.getElementById('v3-help-article-title')?.textContent || '',
      titleTag: document.getElementById('v3-help-article-title')?.tagName || null,
      sectionHeadings: [...document.querySelectorAll('.help-section h3')].slice(0, 5).map((h) => h.textContent.slice(0, 70)),
      target: document.querySelector('.help-section.is-target')?.getAttribute('data-help-section') || null,
      activeId: document.activeElement?.id || null,
    }));
    evidence.rtl.article = arArticle;
    check('arabicArticleRendersRtlLocalizedHeadingsAndTargetFocus', arArticle.dir === 'rtl' && arArticle.locale === 'ar' && arArticle.hostLang === 'ar' && arArticle.titleTag === 'H2' && arArticle.sectionHeadings.length > 0 && /[\u0600-\u06FF]/.test(arArticle.title), JSON.stringify(arArticle));
    const arAuditArticle = await page.evaluate(collectHelpAudit);
    check('arabicArticleHeadingLevelsDoNotSkip', !headingOutlineIssues(arAuditArticle.headings).some((i) => i.code === 'heading-level-skip'), JSON.stringify(arAuditArticle.headings.slice(0, 8)));
    await shot('06-article-ar-rtl');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await page.locator('#v3-quick-locale').click();
    await waitUntil(async () => await page.evaluate(() => document.documentElement.lang === 'en' && document.documentElement.dir === 'ltr'), { timeout: 10000, label: 'back to English LTR' });
    await sleep(400);

    // --- 16. Mobile 390×844: dialog fits, no horizontal overflow (home/search/article).
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(400);
    await page.locator('#v3-help-open-header').click().catch(async () => { await page.evaluate(() => document.getElementById('v3-input').focus()); await page.keyboard.press('F1'); });
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 }).catch(async () => {
      if (await page.evaluate(() => document.getElementById('v3-help-center').hidden)) { await page.evaluate(() => document.getElementById('v3-input').focus()); await page.keyboard.press('F1'); }
      await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
    });
    await sleep(500);
    const mobileMetrics = () => page.evaluate(() => {
      const host = document.getElementById('v3-help-center');
      const dialog = host.querySelector('.help-dialog');
      const content = document.getElementById('v3-help-content');
      const metrics = (el) => el ? { clientWidth: el.clientWidth, scrollWidth: el.scrollWidth } : null;
      const r = dialog.getBoundingClientRect();
      const offenders = [];
      for (const el of host.querySelectorAll('*')) {
        const rr = el.getBoundingClientRect();
        if (rr.width > 0 && (rr.right > window.innerWidth + 1 || rr.left < -1 || el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === 'visible')) {
          offenders.push({ tag: el.tagName.toLowerCase(), cls: String(el.className || '').slice(0, 60), left: Math.round(rr.left), right: Math.round(rr.right), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth });
          if (offenders.length >= 6) break;
        }
      }
      return {
        viewport: { w: window.innerWidth, h: window.innerHeight },
        dialogRect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height },
        html: metrics(document.documentElement), body: metrics(document.body), host: metrics(host), dialog: metrics(dialog), content: metrics(content),
        navDisplay: getComputedStyle(document.getElementById('v3-help-nav')).display,
        navButtonsDisplay: getComputedStyle(document.getElementById('v3-help-nav')).display,
        offenders, docScrollWidth: document.documentElement.scrollWidth,
      };
    });
    const mobileHome = await mobileMetrics();
    evidence.mobile.home = mobileHome;
    const mobileFits = (m) => m.dialogRect.left >= -1 && m.dialogRect.right <= m.viewport.w + 1 && m.html.scrollWidth <= m.viewport.w + 1 && m.host.scrollWidth <= m.host.clientWidth + 1 && m.dialog.scrollWidth <= m.dialog.clientWidth + 1 && m.content.scrollWidth <= m.content.clientWidth + 1;
    check('mobile390HomeFitsViewportNoHorizontalOverflow', mobileFits(mobileHome), JSON.stringify(mobileHome),
      { group: 'mobile-overflow', severity: 'medium', category: 'reflow', title: 'Help Center has horizontal overflow at 390×844', remedy: 'Constrain the overflowing element (max-width:100%, min-width:0, overflow-wrap:anywhere) so documentElement/dialog/content scrollWidth never exceeds the 390px viewport.', detail: JSON.stringify(mobileHome.offenders || mobileHome) });
    check('mobileNavCollapsesToHomeCategoryList', mobileHome.navDisplay === 'none' && (await page.locator('.help-home-article').count()) === 26, JSON.stringify({ nav: mobileHome.navDisplay }));
    await shot('07-mobile-390-home');
    await page.locator('#v3-help-search').fill('restore backup');
    await page.waitForSelector('[data-help-results]', { state: 'visible', timeout: 10000 });
    await sleep(300);
    const mobileSearch = await mobileMetrics();
    evidence.mobile.search = mobileSearch;
    check('mobile390SearchFitsViewportNoHorizontalOverflow', mobileFits(mobileSearch), JSON.stringify(mobileSearch),
      { group: 'mobile-overflow', severity: 'medium', category: 'reflow', title: 'Help Center has horizontal overflow at 390×844', remedy: 'Constrain the overflowing element so scrollWidth never exceeds the 390px viewport.', detail: JSON.stringify(mobileSearch.offenders || mobileSearch) });
    await shot('08-mobile-390-search');
    await page.locator('.help-result-title').first().click();
    await page.waitForSelector('.help-article', { state: 'visible', timeout: 10000 });
    await sleep(400);
    const mobileArticle = await mobileMetrics();
    evidence.mobile.article = mobileArticle;
    check('mobile390ArticleFitsViewportNoHorizontalOverflow', mobileFits(mobileArticle), JSON.stringify(mobileArticle),
      { group: 'mobile-overflow', severity: 'medium', category: 'reflow', title: 'Help Center has horizontal overflow at 390×844', remedy: 'Constrain the overflowing element so scrollWidth never exceeds the 390px viewport.', detail: JSON.stringify(mobileArticle.offenders || mobileArticle) });
    await shot('09-mobile-390-article');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(400);

    // --- 17. Dark theme contrast sample (same tokens, different surface).
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await page.locator('#v3-help-open-header').click();
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
    await sleep(300);
    const lightSurface = await page.evaluate(() => getComputedStyle(document.querySelector('.help-dialog')).backgroundColor);
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await sleep(300);
    const darkSurface = await page.evaluate(() => getComputedStyle(document.querySelector('.help-dialog')).backgroundColor);
    const darkHomeAudit = await page.evaluate(collectHelpAudit);
    evidence.dark.surface = { light: lightSurface, dark: darkSurface };
    evidence.dark.home = darkHomeAudit.contrast;
    evidence.contrast.darkHome = darkHomeAudit.contrast;
    check('darkThemeUsesADifferentSurfaceToken', lightSurface !== darkSurface, `${lightSurface} -> ${darkSurface}`);
    check('darkContrastHomeNoFailures', darkHomeAudit.contrast.failureCount === 0, JSON.stringify({ checked: darkHomeAudit.contrast.checked, failures: darkHomeAudit.contrast.failures.slice(0, 4) }),
      { group: 'contrast', severity: 'medium', category: 'contrast', title: 'Help Center text below WCAG AA contrast', remedy: 'Adjust the failing text/background token pair to >=4.5:1 for normal text (>=3:1 for large text) in the dark theme.', detail: JSON.stringify(darkHomeAudit.contrast.failures.slice(0, 6)) });
    await shot('10-home-dark');
    await page.locator('.help-home-article').first().click();
    await page.waitForSelector('.help-article', { state: 'visible', timeout: 10000 });
    await sleep(350);
    const darkArticleAudit = await page.evaluate(collectHelpAudit);
    evidence.dark.article = darkArticleAudit.contrast;
    evidence.contrast.darkArticle = darkArticleAudit.contrast;
    check('darkContrastArticleNoFailures', darkArticleAudit.contrast.failureCount === 0, JSON.stringify({ checked: darkArticleAudit.contrast.checked, failures: darkArticleAudit.contrast.failures.slice(0, 4) }),
      { group: 'contrast', severity: 'medium', category: 'contrast', title: 'Help Center text below WCAG AA contrast', remedy: 'Adjust the failing text/background token pair to >=4.5:1 for normal text (>=3:1 for large text) in the dark theme.', detail: JSON.stringify(darkArticleAudit.contrast.failures.slice(0, 6)) });
    await shot('11-article-dark');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);

    // --- 18. Reduced motion: transitions/animations disappear.
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.locator('#v3-help-open-header').click();
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
    await sleep(250);
    const motionNormal = await page.evaluate(collectHelpMotion);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await sleep(250);
    const motionReduced = await page.evaluate(collectHelpMotion);
    evidence.reducedMotion = { normal: motionNormal, reduced: motionReduced };
    check('reducedMotionEliminatesHelpTransitionsAndAnimations', motionReduced.prefersReducedMotion === true && motionReduced.transitionCount === 0 && motionReduced.animationCount === 0, JSON.stringify({ normal: motionNormal.transitionCount, reduced: motionReduced.transitionCount, animations: motionReduced.animationCount }),
      { group: 'reduced-motion', severity: 'medium', category: 'motion', title: 'Help Center leaves transitions/animations running under prefers-reduced-motion: reduce', remedy: 'Keep the @media (prefers-reduced-motion: reduce) rule covering every animated help element (.help-overlay, .help-dialog, .help-q and any animated child).', detail: JSON.stringify(motionReduced.transitions.slice(0, 4)) });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);

    // --- 19. 503 structured unavailable: accessible message + focus, fail closed, retry recovers.
    const unavailable = { schema: 'shall.help.runtime.unavailable.v1', ok: false, available: false, unavailable: true, code: 'help/source-unavailable', error: 'help source unavailable', reason: 'source-missing', details: { cause: 'ENOENT' }, readOnly: true, noAction: true };
    const helpRoute = async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/v1/help/status' || u.pathname === '/api/v1/help/bundle') return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify(unavailable) });
      return route.continue();
    };
    await page.route('**/api/v1/help/**', helpRoute);
    await page.locator('#v3-help-open-header').click();
    await page.waitForSelector('[data-help-error="1"]', { state: 'visible', timeout: 15000 });
    await sleep(300);
    const unavailableUi = await page.evaluate(() => {
      const e = document.querySelector('[data-help-error="1"]');
      const retry = e?.querySelector('[data-help-retry]');
      const announce = document.getElementById('v3-help-announce');
      return {
        status: e?.getAttribute('data-help-error-status'), code: e?.getAttribute('data-help-error-code'), reason: e?.getAttribute('data-help-error-reason'),
        role: e?.getAttribute('role'), tabindex: e?.getAttribute('tabindex'),
        activeIsError: document.activeElement === e,
        activeId: document.activeElement?.id || null,
        text: e?.innerText || '', retryName: (retry?.innerText || '').trim(),
        announce: announce?.textContent || '', announceRole: announce?.getAttribute('role'), announceLive: announce?.getAttribute('aria-live'),
        navItems: document.querySelectorAll('.help-nav-item').length, homeArticles: document.querySelectorAll('.help-home-article').length,
        honestyHidden: document.getElementById('v3-help-honesty').hidden,
        dialogName: document.getElementById('v3-help-title')?.textContent || '',
        appInert: document.getElementById('v3-app').inert === true,
      };
    });
    evidence.failClosed.unavailable503 = unavailableUi;
    check('503ShowsRoleAlertMessageWithRemedyAndRetryAndFocusMovedToIt', unavailableUi.status === '503' && unavailableUi.code === 'help/source-unavailable' && unavailableUi.role === 'alert' && unavailableUi.tabindex === '-1' && unavailableUi.activeIsError && /Help is unavailable/.test(unavailableUi.text) && /help source file/i.test(unavailableUi.text) && unavailableUi.retryName.length > 0, JSON.stringify({ status: unavailableUi.status, role: unavailableUi.role, activeError: unavailableUi.activeIsError, retry: unavailableUi.retryName }),
      { group: 'error-focus', severity: 'medium', category: 'error-state', title: 'A Help error state does not present an accessible message/focus', remedy: 'Keep role="alert" (or aria-live assertive) with a focusable error container and move focus into it; include an accessible Retry button with a clear name.', detail: JSON.stringify({ role: unavailableUi.role, activeIsError: unavailableUi.activeIsError, text: unavailableUi.text.slice(0, 200) }) });
    check('503AnnouncedAssertivelyAndFailsClosedWithNoHelpContent', unavailableUi.announceLive === 'assertive' && unavailableUi.announce.length > 0 && unavailableUi.navItems === 0 && unavailableUi.homeArticles === 0 && unavailableUi.honestyHidden === true, JSON.stringify({ live: unavailableUi.announceLive, nav: unavailableUi.navItems, home: unavailableUi.homeArticles, honestyHidden: unavailableUi.honestyHidden }));
    check('503KeepsDialogSemanticsAndInertBackground', unavailableUi.dialogName === 'Help Center' && unavailableUi.appInert === true, JSON.stringify({ dialogName: unavailableUi.dialogName, inert: unavailableUi.appInert }));
    await shot('12-unavailable-503');
    await page.unroute('**/api/v1/help/**', helpRoute);
    await page.locator('[data-help-retry]').click();
    await page.waitForSelector('.help-home-article', { state: 'visible', timeout: 15000 });
    check('retryAfter503RecoversTheRealBundle', (await page.locator('.help-home-article').count()) === 26);

    // Search-route 503: accessible alert + retry recovers (role="alert" announces; focus may remain on the search input).
    const searchRoute = async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/v1/help/search') return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify(unavailable) });
      return route.continue();
    };
    await page.route('**/api/v1/help/**', searchRoute);
    await page.locator('#v3-help-search').fill('restore backup');
    await page.waitForSelector('[data-help-search-error="1"]', { state: 'visible', timeout: 10000 });
    await sleep(200);
    const searchErrUi = await page.evaluate(() => {
      const e = document.querySelector('[data-help-search-error="1"]');
      const retry = e?.querySelector('[data-help-retry-search]');
      return { status: e?.getAttribute('data-help-error-status'), role: e?.getAttribute('role'), text: e?.innerText || '', retryName: (retry?.innerText || '').trim(), activeId: document.activeElement?.id || null, announce: document.getElementById('v3-help-announce')?.textContent || '', live: document.getElementById('v3-help-announce')?.getAttribute('aria-live') };
    });
    evidence.failClosed.search503 = searchErrUi;
    check('search503ShowsRoleAlertWithRetryAndAnnounces', searchErrUi.status === '503' && searchErrUi.role === 'alert' && /Search failed/.test(searchErrUi.text) && searchErrUi.retryName.length > 0 && searchErrUi.live === 'assertive' && searchErrUi.announce.length > 0, JSON.stringify(searchErrUi),
      { group: 'error-focus', severity: 'medium', category: 'error-state', title: 'A Help error state does not present an accessible message/focus', remedy: 'Keep role="alert" with a clear message and an accessible Retry; optionally move focus to the alert.', detail: JSON.stringify(searchErrUi) });
    await page.unroute('**/api/v1/help/**', searchRoute);
    await page.locator('[data-help-retry-search]').click();
    await page.waitForSelector('[data-help-results]', { state: 'visible', timeout: 10000 });
    check('searchRetryAfter503RecoversResults', (await page.locator('.help-result').count()) > 0);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);

    // --- 20. Shareable deep links after reload (article anchor + contextual help-id).
    await page.goto(`${chatUrl}#help=${encodeURIComponent('queue-actions#send-now')}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-section.is-target', { state: 'visible', timeout: 30000 });
    await sleep(450);
    const deepUi = await page.evaluate(() => {
      const target = document.querySelector('.help-section.is-target');
      const heading = target?.getAttribute('aria-labelledby') ? document.getElementById(target.getAttribute('aria-labelledby')) : null;
      return {
        slug: document.querySelector('.help-article')?.getAttribute('data-help-article-slug') || null,
        target: target?.getAttribute('data-help-section') || null,
        hash: location.hash, activeId: document.activeElement?.id || null,
        heading: heading?.textContent || '', headingTag: heading?.tagName || null,
        dialogName: document.getElementById('v3-help-title')?.textContent || '',
        dialogRole: document.querySelector('.help-dialog')?.getAttribute('role'),
      };
    });
    evidence.deepLink = deepUi;
    check('shareableHelpHashDeepLinkOpensExactSectionAfterReload', deepUi.slug === 'queue-actions' && deepUi.target === 'send-now' && deepUi.hash.includes('queue-actions') && deepUi.activeId === 'help-section-queue-actions-send-now' && deepUi.headingTag === 'H3' && deepUi.dialogRole === 'dialog', JSON.stringify(deepUi));
    await shot('13-deeplink-queue-send-now');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(150);
    const deepAfter = await page.evaluate(readDraftState);
    check('deepLinkCloseClearsHelpHash', deepAfter.hash === '', deepAfter.hash);

    await page.goto(`${chatUrl}#help-id=chat.model`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#help-context-title', { state: 'visible', timeout: 30000 });
    await sleep(350);
    const hashCtx = await page.evaluate(() => ({
      id: document.querySelector('.help-context')?.getAttribute('data-help-context-id') || null,
      title: document.getElementById('help-context-title')?.textContent || '',
      hash: location.hash,
      dialogName: document.getElementById('v3-help-title')?.textContent || '',
    }));
    evidence.hashDeepLink = hashCtx;
    check('helpIdDeepLinkOpensContextualTopicAfterReload', hashCtx.id === 'chat.model' && /Model/.test(hashCtx.title) && hashCtx.hash.includes('help-id=chat.model'), JSON.stringify(hashCtx));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(250);

    // --- 21. Negative control: deliberate missing accessible name is detected live.
    await sleep(2200);
    await page.locator('#v3-help-open-header').click();
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
    await sleep(300);
    const negBaseAudit = await page.evaluate(collectHelpAudit);
    const negBaseline = { nameless: negBaseAudit.nameless.length, controls: negBaseAudit.controls };
    await page.evaluate(() => {
      const host = document.querySelector('#v3-help-main');
      const btn = document.createElement('button');
      btn.id = 'w343-negative-unnamed';
      btn.type = 'button';
      btn.textContent = '';
      btn.setAttribute('style', 'display:inline-block;width:40px;height:40px;');
      host.appendChild(btn);
    });
    const negMutAudit = await page.evaluate(collectHelpAudit);
    const negMutated = { nameless: negMutAudit.nameless.length, controls: negMutAudit.controls, flagged: negMutAudit.nameless.some((n) => (n.selector || '').includes('w343-negative-unnamed')) };
    await page.evaluate(() => { const btn = document.getElementById('w343-negative-unnamed'); if (btn) btn.remove(); });
    const negRestAudit = await page.evaluate(collectHelpAudit);
    const negRestored = { nameless: negRestAudit.nameless.length, controls: negRestAudit.controls };
    evidence.negativeControl = {
      type: 'live DOM mutation: append a 40x40 type=button with no text/aria-label to #v3-help-main, run the same accessible-name checker, remove, re-run',
      baseline: negBaseline, mutated: negMutated, restored: negRestored,
      detected: negMutated.nameless === negBaseline.nameless + 1 && negMutated.flagged === true,
      restoredToBaseline: negRestored.nameless === negBaseline.nameless,
    };
    check('negativeControlDeliberateNamelessButtonDetected', evidence.negativeControl.detected === true, JSON.stringify(evidence.negativeControl),
      { group: 'negative-control', severity: 'high', category: 'audit-integrity', title: 'The audit checker did not detect a deliberately nameless button', remedy: 'Fix the accessible-name checker before trusting its results.', detail: JSON.stringify(evidence.negativeControl) });
    check('negativeControlRemovedAndCountsRestored', evidence.negativeControl.restoredToBaseline === true, JSON.stringify({ baseline: negBaseline, restored: negRestored }));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);

    // --- 22. Network: only GET help routes; no mutating request after seeding; fixture unchanged; no page errors.
    check('everyHelpRequestWasGet', helpRequests.length > 0 && helpRequests.every((r) => r.method === 'GET'), JSON.stringify([...new Set(helpRequests.map((r) => r.method))]));
    const seenPaths = [...new Set(helpRequests.map((r) => r.path))].sort();
    evidence.network.helpPathsHit = seenPaths;
    evidence.network.helpRequestCount = helpRequests.length;
    // w695: contextual Help now also reads GET /api/v1/help/context (read-only).
    check('onlyReadOnlyHelpRoutesWereCalled', seenPaths.every((p) => ['/api/v1/help/status', '/api/v1/help/bundle', '/api/v1/help/search', '/api/v1/help/article', '/api/v1/help/context'].includes(p)) && ['/api/v1/help/status', '/api/v1/help/bundle', '/api/v1/help/search', '/api/v1/help/article', '/api/v1/help/context'].every((p) => seenPaths.includes(p)), JSON.stringify(seenPaths));
    evidence.network.mutatingRequestsAfterSeed = [...new Set(mutatingAfterSeed)];
    check('helpInteractionsIssuedNoMutatingRequest', mutatingAfterSeed.length === 0, JSON.stringify([...new Set(mutatingAfterSeed)].slice(0, 10)),
      { group: 'mutating-request', severity: 'high', category: 'read-only', title: 'A non-GET request was issued after the fixture was seeded', remedy: 'Keep the Help Center strictly read-only: only GET /api/v1/help/* may be called; no help interaction may submit anything.', detail: JSON.stringify([...new Set(mutatingAfterSeed)].slice(0, 8)) });

    const goalAfter = runtime.db.prepare('SELECT state FROM goals WHERE id = ?').get(seeded.goalId)?.state;
    const promptAfter = runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(seeded.promptId)?.status;
    evidence.fixtureFinal = { goalState: goalAfter, promptStatus: promptAfter };
    check('fixtureGoalAndPromptUnchangedAfterHelpUsage', goalAfter === 'active' && promptAfter === 'queued', JSON.stringify({ goalAfter, promptAfter }));

    check('zeroPageErrors', evidence.diagnostics.pageErrors.length === 0, JSON.stringify(evidence.diagnostics.pageErrors.slice(0, 3)),
      { group: 'page-errors', severity: 'high', category: 'runtime-error', title: 'Uncaught page errors occurred during the Help Center audit', remedy: 'Fix the uncaught error(s) reported in diagnostics.pageErrors.', detail: JSON.stringify(evidence.diagnostics.pageErrors.slice(0, 3)) });
    const unexpectedConsole = evidence.diagnostics.consoleErrors.filter((line) => !/status of (503|403|401)/.test(line) && !/Failed to load resource/.test(line));
    evidence.diagnostics.unexpectedConsoleErrors = unexpectedConsole;
    check('noUnexpectedConsoleErrors', unexpectedConsole.length === 0, JSON.stringify(unexpectedConsole.slice(0, 5)));

    evidence.counts = { helpRequests: helpRequests.length, checks: evidence.checkLog.length, screenshots: screenshots.length };
    evidence.limits = [
      'Headless Chromium only: no VoiceOver/NVDA/screen-reader speech-order test, no native WKWebView, no physical device, no real OS keyboard/pointer pass, no axe-core/WCAG conformance certification.',
      'Accessible names use a DOM approximation (aria-label → aria-labelledby → label → text → title → placeholder), not the full W3C AccName algorithm nor an accessibility-tree announcement test.',
      'Contrast covers visible direct text nodes inside the Help dialog (computed colour vs alpha-composited computed background) — gradients, images, SVG/canvas text and non-text UI contrast (borders/icons/focus-ring contrast) are not covered; it is a sample across home/search/article/contextual + light/dark, not every Help state.',
      'Target size uses the WCAG 2.2 AA 24×24 minimum; 44×44 is advisory. The WCAG 2.5.8 spacing exception was NOT evaluated, so <24 findings are upper-bound pending a manual spacing check. Disabled controls were excluded.',
      'Reduced motion is emulated prefers-reduced-motion with computed transition/animation durations, not a visual film or OS settings pass.',
      '503/403/401 fail-closed is exercised by intercepting the real help routes in the browser; the real owner/non-owner/signed-out auth gate is covered by apps/local-runtime/test/v10-h01-help-runtime.test.js (w324).',
      'The synthetic fixture is synthetic only (one project, one active goal, one queued prompt; scheduler off). The disabled consequence check temporarily marks the prompt run `running` in the temp SQLite DB to render the disabled Send now row, then restores it to queued; no real project/user/model data is used.',
      'Arabic checks cover dir/lang, localized accessible names/query/article headings; translation completeness is out of scope.',
      'Background polling (1.8 s while a queued/running prompt exists) re-renders the composer/sidebar; the steady-state opener checks deliberately wait past that poll to test exact focus return. This is a DOM/Chromium observation, not a screen-reader test.',
      'Re-audit (SW-364): the same w343 audit re-run on merged main e924f07 after the SW-351 fixes. The opener check compares the returned focus target by STABLE identity (id / data-help-trigger within the same data-queue-row / data-help-open / data-sidebar-id) because SW-351 re-resolves a poll-replaced opener to its live equivalent node (the remedy w343 itself stated). Node identity is still recorded as activeIsMarkedOpener/sameNode. No check was removed or loosened.',
      'Re-audit (SW-364) is test/evidence/doc only: no product source was changed; no screen-reader, WKWebView, physical-mobile or WCAG 2.5.8 spacing-exception evaluation was added.',
    ];
    const allChecksOk = (...names) => names.every((name) => evidence.checks[name] === true);
    const findingChecks = {
      'V10-H04-A11Y-001': ['contextualHelpTriggerTargetsAtLeast24px', 'lightHomeTargetsAtLeast24px', 'lightSearchTargetsAtLeast24px', 'lightArticleTargetsAtLeast24px', 'lightContextualTargetsAtLeast24px', 'searchResultTitleTargetsAtLeast24px'],
      'V10-H04-A11Y-002': ['noFocusableBackgroundControlOutsideDialogOrInert', 'skipLinkAndToastInertWhileHelpDialogOpen', 'skipLinkAndToastStayInertAfterQueuePollWhileHelpOpen', 'skipLinkAndToastInertReleasedOnClose'],
      'V10-H04-A11Y-003': ['homeHeadingOutlineStartsAtH1', 'articleHeadingOutlineStartsWithH1', 'dialogHeadingLevelsDoNotSkipLevels', 'arabicHomeHeadingOutlineCheck'],
      'V10-H04-A11Y-004': ['lightContrastHomeNoFailures', 'lightContrastSearchNoFailures', 'lightContrastArticleNoFailures', 'lightContrastContextualNoFailures', 'warnChipsReachAaContrastInLightTheme'],
      'V10-H04-A11Y-005': ['opener_nav_immediateEscapeReturnsExactOpener', 'opener_nav_steadyEscapeReturnsExactOpener', 'enabledQueueSendNowCloseAfterPollReturnsFocusToExactStableOpener', 'contextualCloseAfterPollReturnsFocusToExactTrigger', 'opener_header_steadyEscapeReturnsExactOpener', 'opener_footer_steadyEscapeReturnsExactOpener', 'opener_F1_steadyEscapeReturnsExactComposerOpener', 'opener_palette_steadyEscapeReturnsExactPrePaletteFocus'],
      'V10-H04-A11Y-006': ['disabledSendNowHasAnEnabledNamedQuestionMarkTrigger', 'disabledSendNowHelpExplainsTheDisabledState', 'disabledHelpIsReadOnlyAndDoesNotChangeTheRunningPrompt'],
    };
    evidence.reaudit = {
      previousAudit: evidence.priorAudit,
      base: 'e924f07',
      independent: true,
      sourceEditsByThisReaudit: false,
      w343Findings: [
        { id: 'V10-H04-A11Y-001', severity: 'medium', area: 'target size', status: allChecksOk(...findingChecks['V10-H04-A11Y-001']) ? 'fixed-verified' : 'still-failing', checks: findingChecks['V10-H04-A11Y-001'], evidence: { helpQ: evidence.targets.helpQ, resultTitle: evidence.targets.resultTitle } },
        { id: 'V10-H04-A11Y-002', severity: 'low', area: 'skip-link/toast inert', status: allChecksOk(...findingChecks['V10-H04-A11Y-002']) ? 'fixed-verified' : 'still-failing', checks: findingChecks['V10-H04-A11Y-002'], evidence: { whileOpen: evidence.auxInert, afterQueuePoll: evidence.snapshot.auxAfterPoll, afterClose: { skipLinkInert: evidence.snapshot.afterImmediate?.skipLinkInert, toastInert: evidence.snapshot.afterImmediate?.toastInert } } },
        { id: 'V10-H04-A11Y-003', severity: 'low', area: 'dialog h1 outline', status: allChecksOk(...findingChecks['V10-H04-A11Y-003']) ? 'fixed-verified' : 'still-failing', checks: findingChecks['V10-H04-A11Y-003'], evidence: { outline: evidence.outline } },
        { id: 'V10-H04-A11Y-004', severity: 'medium', area: 'light warn-chip contrast', status: allChecksOk(...findingChecks['V10-H04-A11Y-004']) ? 'fixed-verified' : 'still-failing', checks: findingChecks['V10-H04-A11Y-004'], evidence: { warnChips: evidence.contrast.warnChips, lightFailures: { home: evidence.contrast.lightHome.failureCount, search: evidence.contrast.lightSearch.failureCount, article: evidence.contrast.lightArticle.failureCount, contextual: evidence.contrast.lightContextual?.failureCount ?? null } } },
        { id: 'V10-H04-A11Y-005', severity: 'medium', area: 'focus return after 2.8s queue poll', status: allChecksOk(...findingChecks['V10-H04-A11Y-005']) ? 'fixed-verified' : 'still-failing', checks: findingChecks['V10-H04-A11Y-005'], evidence: { nav: evidence.openers.nav, queueEnabled: evidence.enabledState.closeAfterPoll, queueDisabled: evidence.disabledState.closeAfterPoll } },
        { id: 'V10-H04-A11Y-006', severity: 'medium', area: 'disabled Send now contextual answer', status: allChecksOk(...findingChecks['V10-H04-A11Y-006']) ? 'fixed-verified' : 'still-failing', checks: findingChecks['V10-H04-A11Y-006'], evidence: { buttonHelpId: evidence.disabledState.buttonHelpId, triggerHelpIds: evidence.disabledState.triggerHelpIds, triggerLabels: evidence.disabledState.triggerLabels, context: evidence.disabledState.context, promptStillRunning: evidence.disabledState.promptStillRunning } },
      ],
      remainingFindings: findings.map((f) => ({
        id: f.id, group: f.group || null, severity: f.severity, title: f.title, checks: f.checks, detail: f.detail,
        w343Finding: f.group === 'background-focusable' ? 'V10-H04-A11Y-002' : (f.group === 'focus-return-rendered-opener' ? 'V10-H04-A11Y-005' : null),
      })),
    };
    evidence.ok = true;
  } catch (error) {
    evidence.error = { message: String((error && error.message) || error).slice(0, 3000), stack: String((error && error.stack) || '').slice(0, 5000) };
    throw error;
  } finally {
    try { if (page && !page.isClosed()) await page.close(); } catch { /* best effort */ }
    try { if (context) await context.close(); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((resolveClose) => server.close(resolveClose)); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') idp.close(); } catch { /* best effort */ }
    try { if (runtime && runtime.db && typeof runtime.db.close === 'function') runtime.db.close(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }

    evidence.finishedAt = new Date().toISOString();
    evidence.screenshots = screenshots;
    evidence.findings = findings;
    evidence.summary = {
      checks: evidence.checkLog.length,
      passed: evidence.checkLog.filter((c) => c.ok).length,
      failed: evidence.checkLog.filter((c) => !c.ok).length,
      findings: findings.length,
      bySeverity: findings.reduce((acc, f) => { acc[f.severity] = (acc[f.severity] || 0) + 1; return acc; }, {}),
      verdict: findings.length ? 'FINDINGS' : 'PASS',
      note: 'A node:test pass means the audit ran and its negative control detected the deliberate fault; check the checks/findings for the audit verdict.',
    };
    evidence.verdict = evidence.summary.verdict;
    evidence.tests = {
      file: 'apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js',
      optIn: RUN_LIVE,
      defaultRun: 'pure checker calibration runs; live Chromium audit is skipped unless SHALL_V10_H04_HELPCENTER_A11Y=1',
      thisRun: RUN_LIVE ? 'live Chromium audit (SHALL_V10_H04_HELPCENTER_A11Y=1)' : 'not run',
    };
    let serialized = JSON.stringify(evidence, null, 2);
    if (ownerSessionCookie && serialized.includes(ownerSessionCookie)) serialized = serialized.split(ownerSessionCookie).join('[redacted-session-cookie]');
    if (serialized.includes(CLIENT_SECRET)) serialized = serialized.split(CLIENT_SECRET).join('[redacted-test-only-secret]');
    if (RUN_LIVE) {
      mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
      writeFileSync(EVIDENCE_PATH, `${serialized}\n`);
    }
    for (const [key, value] of savedShallEnv) process.env[key] = value;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_') && !savedShallEnv.has(key)) delete process.env[key];
    if (RUN_LIVE) t.diagnostic(`evidence: ${EVIDENCE_PATH}`);
  }

  // The audit's own validity gate: the deliberate missing-name fault must be detected.
  assert.equal(evidence.negativeControl.detected, true, 'negative control must detect the deliberately nameless button');
  assert.ok(evidence.checkLog.length >= 40, `audit produced ${evidence.checkLog.length} checks`);
});
