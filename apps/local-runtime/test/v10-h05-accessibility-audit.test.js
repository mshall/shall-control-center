// V10 H05 — independent accessibility, keyboard, RTL and theming audit
// (SW-326 / H05 / R04, worker w326-a11y-audit), re-audited on the merged
// Help Center / help-hook / touch-target state (SW-371 / H05 / R04,
// worker w371-ui-a11y-reaudit).
// Refreshed after the merged w368 residual fixes and the w384 Stop Control
// audit (SW-392 / H05, worker w392-a11y-refresh): evidence metadata, the
// stop-control scope probe (UI now present; audited separately by w384) and
// one additive #v3-goal-button containment check. No threshold was weakened.
// Refreshed again after the w388 Stop Control Help + w384/w392 a11y fixes
// (SW-405 / H05, worker w405-a11y-refresh): the refreshed inventory baseline
// (925 total controls, 888 hooked) and the refreshed Stop Control audit
// pointer only — no threshold was weakened and no source was edited.
// Refreshed for the SW-614 H08 inventory re-run after the v1.4.3
// account-security card + dialog hooks landed: the cross-check baseline is now
// 1039 total controls / 997 hooked (95.96%, 42 missing, 79 surfaces).
// No threshold was weakened.
//
// INDEPENDENT AUDIT ONLY — no product source is edited by this file. It is a
// new opt-in real-Chromium audit of the rendered UI, written from the task
// brief and cross-checked against the w303 rendered help-hook inventory.
//
// Default run (no env):
//   node --test apps/local-runtime/test/v10-h05-accessibility-audit.test.js
//   -> the pure checker negative control runs; the live audit is SKIPPED.
//
// Opt-in live run (real headless Chromium, temp SQLite, temp dataDir,
// loopback-only test IdP, synthetic owner + synthetic project/goal/prompt):
//   SHALL_V10_H05_ACCESSIBILITY_AUDIT=1 \
//   SHALL_V10_H05_ACCESSIBILITY_AUDIT_EVIDENCE=reports/evidence/v10-h05-stop-and-ui-a11y-refresh-2026-12-23.json \
//   SHALL_V10_H05_ACCESSIBILITY_AUDIT_SCREENSHOT_DIR= \
//   node --test --test-reporter=spec apps/local-runtime/test/v10-h05-accessibility-audit.test.js
//
// Optional env:
//   SHALL_PLAYWRIGHT_CORE_PATH=/path/to/node_modules/playwright-core
//   SHALL_V10_H05_ACCESSIBILITY_AUDIT_EVIDENCE=/tmp/out.json  (override output path)
//   SHALL_V10_H05_ACCESSIBILITY_AUDIT_SCREENSHOT_DIR=         (empty disables screenshots)
//
// Scope: signed-out landing; signed-in Chat; Settings (theme + language
// toggles, diagnostics card); Queue view + composer queue tray; three modal
// dialogs (emergency controls, queue delete confirm, diagnostics & safe
// repairs); the Help Center modal (home/search/article: dialog semantics,
// initial focus, background inert, Tab trap, Escape focus return, headings,
// names, contrast, targets, mobile); narrow mobile (390×844) target sizes; 200% zoom equivalent
// (1280×800 window -> 640×400 CSS px); light/dark contrast samples; Arabic
// RTL toggle; prefers-reduced-motion; hover-only critical actions; help hooks
// (live DOM + current H08 inventory cross-check); the prior three medium
// touch-target fixes re-measured. The live run also injects a synthetic
// inaccessible fixture through DOM mutation and proves the checker detects it.
//
// This is AUTOMATED DOM/computed-style/keyboard evidence only. It is NOT a
// screen-reader (VoiceOver/NVDA) certification and NOT a WCAG conformance
// claim. Every finding is reported with severity, selector and remedy.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const RUN_LIVE = process.env.SHALL_V10_H05_ACCESSIBILITY_AUDIT === '1';
const ENV_PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const ENV_EVIDENCE_PATH = process.env.SHALL_V10_H05_ACCESSIBILITY_AUDIT_EVIDENCE || '';
const ENV_SCREENSHOT_DIR = process.env.SHALL_V10_H05_ACCESSIBILITY_AUDIT_SCREENSHOT_DIR;

const DEFAULT_EVIDENCE_PATH = join(REPO_ROOT, 'reports/evidence/v10-h05-stop-and-ui-a11y-refresh-2026-12-23.json');
const EVIDENCE_PATH = ENV_EVIDENCE_PATH ? resolve(process.cwd(), ENV_EVIDENCE_PATH) : DEFAULT_EVIDENCE_PATH;
const SCREENSHOT_DIR = ENV_SCREENSHOT_DIR === undefined ? join(REPO_ROOT, 'reports/screenshots') : (ENV_SCREENSHOT_DIR ? resolve(process.cwd(), ENV_SCREENSHOT_DIR) : '');
const SCREENSHOT_PREFIX = 'v10-h05-refresh-w405-';
const REFRESH_CONTAINER = {
  schema: 'shall.evidence.v1',
  id: 'v10-h05-stop-and-ui-a11y-refresh-2026-12-23',
  kind: 'v10-h05-stop-and-ui-a11y-refresh',
  workstream: 'V10 H05 independent Stop Control + full-page accessibility refresh after the w388 fixes (read-only, no product source edits)',
  task: 'SW-405 / H05',
  worker: 'w405-a11y-refresh',
  branch: 'swarm/v10-h05-stop-and-ui-a11y-refresh',
  baseCommit: 'c26b6182',
  worktree: '.worktrees/worker-405-a11y-refresh',
  timeline: { treeId: 'tree-5b69afa374319480', tasks: ['SW-405', 'H05'] },
};

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [ENV_PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean);
  for (const candidate of attempts) {
    try {
      const mod = req(candidate);
      if (mod && mod.chromium) return mod;
    } catch { /* try the next candidate */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP_LIVE = !RUN_LIVE
  ? 'opt-in V10 H05 accessibility audit: set SHALL_V10_H05_ACCESSIBILITY_AUDIT=1 (and SHALL_PLAYWRIGHT_CORE_PATH if needed)'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

// ---------------------------------------------------------------------------
// Synthetic fixture only (never real owner/credentials/project data).
// ---------------------------------------------------------------------------
const OWNER = Object.freeze({
  sub: 'google-sub-w326-a11y-audit-owner',
  email: 'w326-a11y-audit-owner@example.invalid',
  email_verified: true,
  name: 'W326 Accessibility Audit Owner',
});
const CLIENT_ID = '1234567890-w326a11y.apps.googleusercontent.com';
const CLIENT_SECRET = 'w326-a11y-test-only-client-secret';
const ISSUER = 'https://accounts.google.com';
const PROJECT_ID = 'prj_w326_synthetic_a11y_audit';
const PROJECT_NAME = 'W326 Synthetic Accessibility Audit Project';
const GOAL_TITLE = 'W326 synthetic accessibility audit goal';
const PROMPT_TITLE = 'W326 synthetic queued accessibility prompt';
const PROMPT_TEXT = 'Synthetic queued prompt for the V10 H05 accessibility audit';
// Current H08 rendered-help-hook inventory (SW-627: 997 / 1039 controls, 95.96%).
const W303_EVIDENCE_PATH = 'reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json';
const CLIENT_SOURCE_FILES = [
  'apps/local-runtime/src/v3-client.js',
  'apps/local-runtime/src/v3-shell.js',
  'apps/local-runtime/src/pluginDiscover.js',
  'apps/local-runtime/src/updateCenter.js',
  'apps/local-runtime/src/sidebarModel.js',
];

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

// ---------------------------------------------------------------------------
// Pure checker helpers (also exercised by the always-on negative control).
// ---------------------------------------------------------------------------

/** WCAG relative-luminance contrast between two {r,g,b} 0-255 colours. */
function contrastRatio(fg, bg) {
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  const a = lum(fg); const b = lum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((ch) => ch + ch).join('') : h;
  return { r: parseInt(full.slice(0, 2), 16), g: parseInt(full.slice(2, 4), 16), b: parseInt(full.slice(4, 6), 16) };
}

/** Visible heading outline issues: exactly one h1 first, no level jump > 1. */
function headingIssues(headings) {
  const issues = [];
  if (!Array.isArray(headings) || headings.length === 0) {
    return [{ code: 'no-headings', message: 'no visible headings' }];
  }
  const h1s = headings.filter((h) => h.level === 1);
  if (h1s.length !== 1) {
    issues.push({ code: 'h1-count', message: `expected exactly one h1, found ${h1s.length}`, selector: headings[0].selector || 'body' });
  }
  if (headings[0].level !== 1) {
    issues.push({ code: 'first-heading-not-h1', message: `first visible heading is h${headings[0].level}`, selector: headings[0].selector || 'body' });
  }
  for (let i = 1; i < headings.length; i += 1) {
    if (headings[i].level > headings[i - 1].level + 1) {
      issues.push({
        code: 'heading-level-skip',
        message: `h${headings[i - 1].level} → h${headings[i].level} before "${(headings[i].text || '').slice(0, 60)}"`,
        selector: headings[i].selector || 'body',
      });
    }
  }
  for (const h of headings) {
    if (!String(h.text || '').trim()) issues.push({ code: 'empty-heading', message: `empty h${h.level}`, selector: h.selector || 'body' });
  }
  return issues;
}

/** Classify a rendered target box: <24 fails WCAG 2.2 AA target size; <44 is advisory. */
function classifyTarget(width, height) {
  if (width < 24 || height < 24) return 'under24';
  if (width < 44 || height < 44) return 'under44';
  return 'ok';
}

/** Does a keyboard Tab stop present a visible focus indicator from computed style? */
function hasFocusIndicator(stop) {
  if (!stop) return false;
  if (stop.outlineStyle && stop.outlineStyle !== 'none' && Number(stop.outlineWidth) >= 2) return true;
  if (stop.outlineStyle === 'auto') return true;
  if (stop.boxShadow && stop.boxShadow !== 'none') return true;
  if (stop.composerRing || stop.parentRing) return true;
  return false;
}

/** Find `:hover` CSS rules that would reveal a control (display/visibility/opacity). */
function hoverRevealRules(cssText) {
  const hits = [];
  const blocks = cssText.match(/[^{}]+\{[^{}]*\}/g) || [];
  for (const block of blocks) {
    const cut = block.indexOf('{');
    const selector = block.slice(0, cut);
    const body = block.slice(cut + 1, -1);
    if (!selector.includes(':hover')) continue;
    if (/(?:^|;)\s*(?:display|visibility|opacity)\s*:/.test(body)) {
      hits.push({ selector: selector.trim().slice(0, 200), body: body.trim().slice(0, 200) });
    }
  }
  return hits;
}

function summarizeTabSweep(stops) {
  const missingName = stops.filter((s) => !s.name);
  const notVisible = stops.filter((s) => !s.visible);
  const noIndicator = stops.filter((s) => !hasFocusIndicator(s));
  return {
    stops: stops.length,
    missingName: missingName.map((s) => ({ key: s.key, selector: s.selector })),
    notVisible: notVisible.map((s) => ({ key: s.key, selector: s.selector })),
    noIndicator: noIndicator.map((s) => ({ key: s.key, selector: s.selector, outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth, boxShadow: String(s.boxShadow || '').slice(0, 120) })),
    stopKeys: stops.map((s) => s.key),
  };
}

// ---------------------------------------------------------------------------
// In-page collector: runs inside Chromium via page.evaluate.
// Returns plain JSON. No external libraries, no network.
// ---------------------------------------------------------------------------
function collectPageAudit(options = {}) {
  const opts = options || {};
  const contrastRoots = opts.contrastRoots || ['#v3-main', '#v3-sidebar'];
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const round = (n) => Math.round(n * 100) / 100;

  const shown = (el) => {
    if (!el || !el.isConnected) return false;
    if (el.closest && el.closest('[hidden]')) return false;
    if (el.closest && el.closest('[inert]')) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const escSel = (s) => ((window.CSS && CSS.escape) ? CSS.escape(s) : String(s));
  const cssPath = (el) => {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return `#${escSel(el.id)}`;
    const parts = [];
    let cur = el; let depth = 0;
    while (cur && cur.nodeType === 1 && depth < 5) {
      if (cur.id) { parts.unshift(`#${escSel(cur.id)}`); break; }
      let part = cur.tagName.toLowerCase();
      const cls = [...cur.classList].filter((c) => !/^(is-|has-)/.test(c)).slice(0, 3);
      if (cls.length) part += `.${cls.map(escSel).join('.')}`;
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
  const textOf = (el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();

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

  const interactiveSelector = 'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="switch"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="combobox"], [role="textbox"], [role="link"], [contenteditable="true"], [onclick]';
  const interactives = [...new Set([...document.querySelectorAll(interactiveSelector)])].filter(shown);

  const nameless = [];
  const placeholderOnly = [];
  const nameSources = {};
  for (const el of interactives) {
    const n = accName(el);
    nameSources[n.source] = (nameSources[n.source] || 0) + 1;
    if (!n.name) {
      nameless.push({
        selector: cssPath(el), tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role') || null, className: String(el.className || '').slice(0, 80),
        html: el.outerHTML.slice(0, 220),
      });
    } else if (n.source === 'placeholder') {
      placeholderOnly.push({ selector: cssPath(el), tag: el.tagName.toLowerCase(), placeholder: n.name.slice(0, 80) });
    }
  }

  const brokenLabelledby = [];
  for (const el of document.querySelectorAll('[aria-labelledby]')) {
    if (!shown(el)) continue;
    for (const id of (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)) {
      if (!document.getElementById(id)) brokenLabelledby.push({ selector: cssPath(el), ref: id });
    }
  }

  const headings = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter(shown).map((h) => ({
    level: Number(h.tagName[1]), text: textOf(h).slice(0, 110), id: h.id || null, selector: cssPath(h),
  }));

  // --- target sizes on rendered, enabled navigation/input controls.
  const targetSelector = 'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="switch"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="combobox"], [role="textbox"], [role="link"], [contenteditable="true"]';
  const targetEls = [...new Set([...document.querySelectorAll(targetSelector)])].filter(shown);
  const targets = { checked: 0, disabledSkipped: 0, under24: [], under44Count: 0, under44: [], inlineTextLinkExempt: 0, effectiveLabelTargets: 0 };
  for (const el of targetEls) {
    const disabled = el.disabled === true || el.getAttribute('aria-disabled') === 'true';
    if (disabled) { targets.disabledSkipped += 1; continue; }
    let r = el.getBoundingClientRect();
    // A checkbox/radio wrapped by (or associated with) a clickable <label>
    // has the label as its effective pointer target: measure that union.
    if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio') && el.labels && el.labels.length) {
      let left = Infinity; let top = Infinity; let right = -Infinity; let bottom = -Infinity;
      for (const lab of el.labels) {
        const lr = lab.getBoundingClientRect();
        left = Math.min(left, lr.left); top = Math.min(top, lr.top);
        right = Math.max(right, lr.right); bottom = Math.max(bottom, lr.bottom);
      }
      if (right > left && bottom > top) { r = { width: right - left, height: bottom - top }; targets.effectiveLabelTargets += 1; }
    }
    targets.checked += 1;
    const w = Math.round(r.width * 10) / 10; const h = Math.round(r.height * 10) / 10;
    const n = (accName(el).name || el.getAttribute('title') || '').slice(0, 48);
    const inlineLink = el.tagName === 'A' && Boolean(el.closest('p, li')) && getComputedStyle(el).display === 'inline';
    if (inlineLink) targets.inlineTextLinkExempt += 1;
    const item = { selector: cssPath(el), tag: el.tagName.toLowerCase(), name: n, width: w, height: h };
    if (w < 24 || h < 24) { if (!inlineLink) targets.under24.push(item); }
    if (w < 44 || h < 44) { targets.under44Count += 1; if (targets.under44.length < 30) targets.under44.push({ ...item, inlineLink }); }
  }

  // --- contrast sample over visible direct text nodes (alpha-composited ancestor background).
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
  const roots = contrastRoots.map((s) => document.querySelector(s)).filter(Boolean);
  const seenNodes = new Set();
  let contrastChecked = 0;
  const contrastFailures = [];
  for (const root of roots) {
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (seenNodes.has(el)) continue; seenNodes.add(el);
      if (!shown(el)) continue;
      if (el.closest('.sr-only') || el.classList.contains('sr-only')) continue;
      if (el.classList.contains('skip-link')) continue;
      const cs = getComputedStyle(el);
      const direct = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue.trim()).join(' ').trim();
      if (!direct) continue;
      const r0 = el.getBoundingClientRect();
      if (r0.width < 2 || r0.height < 2) continue;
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
  }
  const inputEl = document.querySelector('#v3-input');
  let placeholderContrast = null;
  if (inputEl && shown(inputEl)) {
    const ph = parseColor(getComputedStyle(inputEl, '::placeholder').color);
    if (ph) {
      const bg = backgroundOf(inputEl);
      const fg = ph.a < 1 ? over(ph, bg) : ph;
      placeholderContrast = { ratio: round(ratioOf(fg, bg)), need: 4.5 };
    }
  }

  // --- horizontal overflow at the current viewport (mobile / zoom reflow).
  const view = document.querySelector('#v3-view');
  const overflow = {
    innerWidth: vw, innerHeight: vh,
    docScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    viewScrollWidth: view ? view.scrollWidth : null,
    viewClientWidth: view ? view.clientWidth : null,
    horizontalOverflow: document.documentElement.scrollWidth > vw + 1,
    offenders: [],
  };
  for (const el of document.querySelectorAll('body *')) {
    if (!shown(el)) continue;
    if (el.closest('.sr-only') || el.classList.contains('skip-link')) continue;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && (r.right > vw + 1 || r.left < -1)) {
      overflow.offenders.push({ selector: cssPath(el), tag: el.tagName.toLowerCase(), left: Math.round(r.left), right: Math.round(r.right) });
      if (overflow.offenders.length >= 12) break;
    }
  }

  // --- help hooks (w303 cross-check): data-help-id on self/ancestor or aria-describedby.
  const withHelpHook = interactives.filter((el) => Boolean(el.closest('[data-help-id]'))).length;
  const describedByHelp = interactives.filter((el) => {
    const ids = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
    return ids.some((id) => { const t = document.getElementById(id); return Boolean(t && (t.hasAttribute('data-help-id') || t.closest('[data-help-id]'))); });
  }).length;
  const help = {
    interactiveCount: interactives.length,
    withHelpHook,
    describedByHelp,
    dataHelpIdElements: document.querySelectorAll('[data-help-id]').length,
  };

  return {
    urlPath: location.pathname + location.search,
    doc: {
      lang: document.documentElement.lang,
      dir: document.documentElement.dir || 'ltr',
      theme: document.documentElement.getAttribute('data-theme'),
      themePreference: document.documentElement.getAttribute('data-theme-preference'),
      title: document.title,
    },
    viewport: { width: vw, height: vh, devicePixelRatio: window.devicePixelRatio },
    headings,
    interactiveCount: interactives.length,
    nameSources,
    nameless,
    placeholderOnly,
    brokenLabelledby,
    targets,
    contrast: { checked: contrastChecked, failureCount: contrastFailures.length, failures: contrastFailures.slice(0, 40), placeholderContrast },
    overflow,
    help,
  };
}

// --- focused element snapshot for Tab traversal / focus return ------------
function activeElementState() {
  const a = document.activeElement;
  if (!a || a === document.body) return { isBody: true, key: 'BODY' };
  const cs = getComputedStyle(a);
  const r = a.getBoundingClientRect();
  const aria = (a.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
  const labelledBy = a.getAttribute('aria-labelledby');
  const labelled = labelledBy ? labelledBy.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ').replace(/\s+/g, ' ').trim() : '';
  const labels = a.labels && a.labels.length ? [...a.labels].map((l) => l.textContent || '').join(' ').replace(/\s+/g, ' ').trim() : '';
  const text = (a.innerText || a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const name = (aria || labelled || labels || text || a.getAttribute('title') || a.getAttribute('placeholder') || '').trim();
  const key = a.id ? `${a.tagName}#${a.id}` : (a.dataset && a.dataset.sidebarId ? `${a.tagName}[${a.dataset.sidebarId}]` : `${a.tagName}|${(aria || text).slice(0, 50)}`);
  const sidebarId = (a.dataset && a.dataset.sidebarId) || null;
  const parent = a.parentElement;
  let parentRing = false;
  if (parent) {
    const pc = getComputedStyle(parent);
    parentRing = pc.boxShadow !== 'none' && pc.boxShadow.includes('0px 0px 0px');
  }
  const composer = a.closest ? a.closest('.composer') : null;
  const composerRing = Boolean(composer && getComputedStyle(composer).boxShadow !== 'none');
  const visible = r.width > 0 && r.height > 0 && r.right > 1 && r.bottom > 1 && r.left < innerWidth - 1 && r.top < innerHeight - 1
    && !a.closest('[inert]') && cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) !== 0;
  let selector = null;
  if (a.id) selector = `#${a.id}`;
  else if (sidebarId) selector = `#v3-sidebar [data-sidebar-id="${sidebarId}"]`;
  return {
    key, tag: a.tagName.toLowerCase(), id: a.id || null, sidebarId, name: name.slice(0, 80), visible,
    inSidebar: Boolean(a.closest('#v3-sidebar')), inModal: Boolean(a.closest('#v3-modal-box')),
    inHelp: Boolean(a.closest('#v3-help-center')),
    outlineStyle: cs.outlineStyle, outlineWidth: parseFloat(cs.outlineWidth) || 0,
    boxShadow: cs.boxShadow, composerRing, parentRing,
    focusVisible: Boolean(a.matches && a.matches(':focus-visible')),
    selector: selector || `${a.tagName.toLowerCase()}${a.className ? `.${String(a.className).split(/\s+/).slice(0, 2).join('.')}` : ''}`,
  };
}

function activeElementKey() {
  const a = document.activeElement;
  if (!a || a === document.body) return 'BODY';
  if (a.id) return `#${a.id}`;
  const q = a.getAttribute('data-queue-delete');
  if (q) return `[data-queue-delete="${q}"]`;
  const aria = (a.getAttribute('aria-label') || a.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  return `${a.tagName}|${aria}`;
}

function dialogSnapshot() {
  const overlay = document.querySelector('#v3-modal');
  const box = document.querySelector('#v3-modal-box');
  if (!box) return { open: false };
  const labelId = box.getAttribute('aria-labelledby');
  const labelEl = labelId ? document.getElementById(labelId) : null;
  const focusSel = 'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const focusables = [...box.querySelectorAll(focusSel)].filter((e) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden';
  });
  const key = (e) => {
    if (!e) return null;
    if (e.id) return `#${e.id}`;
    const q = e.getAttribute('data-queue-delete');
    if (q) return `[data-queue-delete="${q}"]`;
    const aria = (e.getAttribute('aria-label') || e.innerText || e.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    return `${e.tagName}|${aria}`;
  };
  const a = document.activeElement;
  return {
    open: Boolean(overlay && !overlay.hidden),
    role: box.getAttribute('role'), ariaModal: box.getAttribute('aria-modal'),
    labelledby: labelId, label: labelEl ? (labelEl.innerText || labelEl.textContent || '').trim() : '',
    focusables: focusables.length, first: key(focusables[0]), last: key(focusables[focusables.length - 1]),
    active: key(a), activeInDialog: Boolean(box.contains(a)), activeIsBox: a === box,
    appInert: document.querySelector('#v3-app').hasAttribute('inert'),
    appAriaHidden: document.querySelector('#v3-app').getAttribute('aria-hidden'),
    docScrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth,
  };
}

// Help Center dialog snapshot (separate host: #v3-help-center, not #v3-modal).
function helpCenterSnapshot() {
  const host = document.getElementById('v3-help-center');
  const dialog = host ? host.querySelector('.help-dialog') : null;
  if (!host || !dialog) return { open: false, hostExists: Boolean(host), hidden: host ? host.hidden : null };
  const shown = (el) => {
    if (!el || !el.isConnected) return false;
    if (el.closest('[hidden]') || el.closest('[inert]')) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const focusSel = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';
  const focusables = [...dialog.querySelectorAll(focusSel)].filter(shown);
  const key = (e) => {
    if (!e) return null;
    if (e.id) return `#${e.id}`;
    return `${e.tagName}|${(e.getAttribute('aria-label') || e.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 50)}`;
  };
  const labelId = dialog.getAttribute('aria-labelledby');
  const labelEl = labelId ? document.getElementById(labelId) : null;
  const descId = dialog.getAttribute('aria-describedby');
  const descEl = descId ? document.getElementById(descId) : null;
  const active = document.activeElement;
  const inert = {};
  for (const sel of ['#v3-app', '#v3-bottom', '#v3-modal', '#v3-palette', '#v3-toast', 'a.skip-link']) {
    const el = document.querySelector(sel);
    inert[sel] = el ? { inert: el.inert === true, ariaHidden: el.getAttribute('aria-hidden') } : null;
  }
  const inertAll = Object.values(inert).every((v) => v === null || v.inert === true);
  const shownOutside = [...document.querySelectorAll(focusSel)]
    .filter((el) => !host.contains(el) && shown(el) && el.disabled !== true && !el.closest('[inert]'))
    .map((el) => ({ tag: el.tagName.toLowerCase(), id: el.id || null, name: (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 50) }));
  return {
    open: host.hidden !== true,
    role: dialog.getAttribute('role'), ariaModal: dialog.getAttribute('aria-modal'),
    labelledby: labelId, label: labelEl ? (labelEl.textContent || '').replace(/\s+/g, ' ').trim() : '', labelExists: Boolean(labelEl),
    labelTag: labelEl ? labelEl.tagName.toLowerCase() : null,
    describedby: descId, describedExists: Boolean(descEl), describedHidden: descEl ? descEl.hidden === true : null,
    hostLang: host.getAttribute('lang'), hostDir: host.getAttribute('dir'),
    docLang: document.documentElement.lang, docDir: document.documentElement.dir || 'ltr', theme: document.documentElement.getAttribute('data-theme'),
    activeId: active ? active.id || null : null, activeTag: active ? active.tagName.toLowerCase() : null, activeInDialog: Boolean(dialog.contains(active)),
    focusables: focusables.length, first: key(focusables[0]), last: key(focusables[focusables.length - 1]),
    inert, inertAll, outsideFocusableCount: shownOutside.length, outsideFocusables: shownOutside.slice(0, 8),
    h1Count: [...dialog.querySelectorAll('h1')].filter(shown).length,
    docScrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth,
    hostText: (host.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 240),
  };
}

// Motion audit: count any transition/animation still active under reduced motion.
function collectMotionAudit() {
  const transitions = [];
  const animations = [];
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('[hidden]') || el.closest('[inert]')) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const durs = String(cs.transitionDuration || '').split(',').map((s) => parseFloat(s) || 0);
    const delays = String(cs.transitionDelay || '').split(',').map((s) => parseFloat(s) || 0);
    if (durs.some((v) => v > 0.01)) {
      transitions.push({ tag: el.tagName.toLowerCase(), id: el.id || null, className: String(el.className || '').slice(0, 80), transitionDuration: cs.transitionDuration, transitionProperty: cs.transitionProperty, transitionDelay: cs.transitionDelay });
    }
    if (cs.animationName && cs.animationName !== 'none') {
      animations.push({ tag: el.tagName.toLowerCase(), id: el.id || null, className: String(el.className || '').slice(0, 80), animationName: cs.animationName, animationDuration: cs.animationDuration, animationPlayState: cs.animationPlayState });
    }
  }
  const view = document.querySelector('#v3-view');
  const sidebar = document.querySelector('#v3-sidebar');
  const mascot = document.querySelector('.shall-lm-mascot');
  const csOf = (el) => (el ? getComputedStyle(el) : null);
  return {
    prefersReducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    transitionCount: transitions.length,
    transitions: transitions.slice(0, 20),
    animationCount: animations.length,
    animations: animations.slice(0, 20),
    viewScrollBehavior: view ? getComputedStyle(view).scrollBehavior : null,
    sidebarTransitionDuration: sidebar ? getComputedStyle(sidebar).transitionDuration : null,
    sidebarAnimationName: sidebar ? getComputedStyle(sidebar).animationName : null,
    mascot: mascot ? { animationName: getComputedStyle(mascot).animationName, animationPlayState: getComputedStyle(mascot).animationPlayState, animationDuration: getComputedStyle(mascot).animationDuration } : null,
    heroAnimationCount: (() => { let n = 0; for (const el of document.querySelectorAll('.shall-logo-motion, .shall-lm-mascot, .shall-lm-eyes, .shall-lm-pupil')) { const cs = getComputedStyle(el); if (cs.animationName && cs.animationName !== 'none') n += 1; } return n; })(),
    csOf: undefined,
  };
}

// ---------------------------------------------------------------------------
// Node-side audit recording helpers
// ---------------------------------------------------------------------------
function createStore() {
  return { checks: [], findings: [], surfaces: {}, dialogs: {}, tabTraversal: {}, narrowMobile: {}, zoom: {}, reducedMotion: {}, hoverOnly: {}, rtl: {}, contrast: {}, helpCenter: {}, targetFixMeasures: {} };
}

function addFinding(store, finding) {
  const id = `V10-H05-A11Y-${String(store.findings.length + 1).padStart(3, '0')}`;
  store.findings.push({ id, ...finding });
}

function recordCheck(store, id, surface, pass, detail, finding) {
  store.checks.push({ id, surface, status: pass ? 'pass' : 'fail', detail });
  if (!pass && finding) addFinding(store, { ...finding, checkId: id });
}

function recordTabSweep(store, surface, stops, opts = {}) {
  const summary = summarizeTabSweep(stops);
  store.tabTraversal[surface] = summary;
  recordCheck(store, `tab.${surface}.traversal`, surface, stops.length > 0,
    `${stops.length} unique Tab stops traversed from the document start`,
    { severity: 'high', category: 'keyboard-traversal', selector: 'body', title: `Tab traversal reached no focusable stops on ${surface}`, detail: 'No element received keyboard focus.', remedy: 'Make the primary controls reachable in DOM order with native buttons/links.' });
  recordCheck(store, `tab.${surface}.named`, surface, summary.missingName.length === 0,
    `${summary.missingName.length} of ${stops.length} Tab stops had no text/aria name`,
    { severity: 'high', category: 'accessible-name', selector: summary.missingName[0]?.selector || 'body', selectors: summary.missingName.slice(0, 10).map((s) => s.selector), title: `${summary.missingName.length} Tab stop(s) on ${surface} have no accessible name`, detail: summary.missingName.slice(0, 8).map((s) => s.key).join('; '), remedy: 'Add aria-label/aria-labelledby or visible text to each focusable control.' });
  recordCheck(store, `tab.${surface}.visible`, surface, summary.notVisible.length === 0,
    `${summary.notVisible.length} of ${stops.length} Tab stops were not visible in the viewport`,
    { severity: 'high', category: 'keyboard-traversal', selector: summary.notVisible[0]?.selector || 'body', title: `${summary.notVisible.length} Tab stop(s) on ${surface} are off-screen or hidden`, detail: summary.notVisible.slice(0, 8).map((s) => s.key).join('; '), remedy: 'Remove hidden/off-canvas controls from the tab order (hidden, inert or tabindex=-1) until they are shown.' });
  recordCheck(store, `tab.${surface}.focus-visible`, surface, summary.noIndicator.length === 0,
    `${summary.noIndicator.length} of ${stops.length} Tab stops lacked a >=2px outline, box-shadow ring or auto focus ring`,
    { severity: opts.focusVisibleSeverity || 'high', category: 'focus-visible', selector: summary.noIndicator[0]?.selector || 'body', selectors: summary.noIndicator.slice(0, 10).map((s) => s.selector), title: `${summary.noIndicator.length} Tab stop(s) on ${surface} have no visible focus indicator`, detail: summary.noIndicator.slice(0, 8).map((s) => `${s.key} outline=${s.outlineStyle} ${s.outlineWidth}px`).join('; '), remedy: 'Add :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px } (or an existing focus ring) to every focusable control.' });
  return summary;
}

function recordSurfaceAudit(store, label, data, opts = {}) {
  store.surfaces[label] = data;
  const expectLang = opts.lang;
  const expectDir = opts.dir;
  const langOk = (!expectLang || data.doc.lang === expectLang) && (!expectDir || data.doc.dir === expectDir);
  recordCheck(store, `${label}.document-lang-dir`, label, langOk,
    `html lang=${data.doc.lang} dir=${data.doc.dir} data-theme=${data.doc.theme}`,
    { severity: 'high', category: 'document-language', selector: 'html', title: 'Document language/direction does not match the active locale', detail: `expected lang=${expectLang || '*'} dir=${expectDir || '*'} but saw lang=${data.doc.lang} dir=${data.doc.dir}`, remedy: 'Keep html[lang] and html[dir] in sync with the active locale (ar → rtl, en → ltr).' });

  const hIssues = headingIssues(data.headings);
  if (!opts.skipHeadings) recordCheck(store, `${label}.heading-hierarchy`, label, hIssues.length === 0,
    `visible outline: ${data.headings.map((h) => `h${h.level}`).join(' → ') || '(none)'}`,
    { severity: 'medium', category: 'heading-hierarchy', selector: hIssues[0]?.selector || data.headings[0]?.selector || 'body', title: 'Visible heading outline has gaps', detail: hIssues.map((i) => `${i.code}: ${i.message}`).join('; '), remedy: 'Keep one h1, then descend one level at a time (h1 → h2 → h3) with non-empty heading text.' });

  recordCheck(store, `${label}.accessible-names`, label, data.nameless.length === 0,
    `${data.nameless.length} of ${data.interactiveCount} visible interactive controls lack an accessible name (sources: ${JSON.stringify(data.nameSources)})`,
    { severity: 'high', category: 'accessible-name', selector: data.nameless[0]?.selector || 'body', selectors: data.nameless.slice(0, 12).map((n) => n.selector), title: `${data.nameless.length} visible control(s) on ${label} have no accessible name`, detail: data.nameless.slice(0, 8).map((n) => `${n.selector} ${n.html}`).join(' | '), remedy: 'Give icon-only buttons an aria-label or aria-labelledby and label every input with <label for> or aria-label.' });

  recordCheck(store, `${label}.placeholder-only-labels`, label, (data.placeholderOnly || []).length === 0,
    `${(data.placeholderOnly || []).length} visible field(s) rely on placeholder text as their only name`,
    { severity: 'low', category: 'accessible-name', selector: (data.placeholderOnly || [])[0]?.selector || 'input', selectors: (data.placeholderOnly || []).slice(0, 8).map((x) => x.selector), title: 'Input named only by placeholder', detail: (data.placeholderOnly || []).slice(0, 8).map((x) => `${x.selector} placeholder="${x.placeholder}"`).join('; '), remedy: 'Add a persistent <label> or aria-label; placeholder text disappears when the user types.' });

  recordCheck(store, `${label}.aria-labelledby-resolves`, label, data.brokenLabelledby.length === 0,
    `${data.brokenLabelledby.length} aria-labelledby reference(s) point at missing ids`,
    { severity: 'medium', category: 'aria-reference', selector: data.brokenLabelledby[0]?.selector || 'body', title: 'aria-labelledby points at a missing id', detail: data.brokenLabelledby.slice(0, 8).map((x) => `${x.selector} -> #${x.ref}`).join('; '), remedy: 'Point aria-labelledby at an existing element id or remove the dangling reference.' });

  const c = data.contrast;
  const ph = c.placeholderContrast;
  const contrastOk = c.failureCount === 0 && (!ph || ph.ratio >= ph.need);
  recordCheck(store, `${label}.contrast`, label, contrastOk,
    `${c.checked} visible text nodes checked; ${c.failureCount} below WCAG AA text threshold${ph ? `; composer placeholder ${ph.ratio}:1 (need ${ph.need}:1)` : ''}`,
    { severity: 'medium', category: 'contrast', selector: c.failures[0]?.selector || '#v3-input', selectors: c.failures.slice(0, 12).map((f) => f.selector), title: `${c.failureCount} visible text sample(s) on ${label} are below the WCAG AA contrast threshold`, detail: c.failures.slice(0, 8).map((f) => `${f.selector} "${f.text.slice(0, 40)}" ${f.ratio}:1 < ${f.need}:1 (${f.color} on ${f.background}, ${f.fontSize}px/${f.fontWeight})`).join(' | ') + (ph && ph.ratio < ph.need ? ` | placeholder ${ph.ratio}:1 < ${ph.need}:1` : ''), remedy: 'Raise text/background contrast to at least 4.5:1 (3:1 for large text) in this theme; check the token pair for both light and dark.' });

  if (opts.checkTargets) {
    const t = data.targets;
    recordCheck(store, `${label}.touch-targets-24`, label, t.under24.length === 0,
      `${t.checked} enabled controls measured; ${t.under24.length} below 24×24 CSS px (WCAG 2.2 AA minimum); ${t.disabledSkipped} disabled skipped`,
      { severity: 'medium', category: 'touch-target', selector: t.under24[0]?.selector || 'body', selectors: t.under24.slice(0, 15).map((x) => x.selector), title: `${t.under24.length} control(s) on ${label} are smaller than the 24×24 CSS px minimum target`, detail: t.under24.slice(0, 12).map((x) => `${x.selector} "${x.name}" ${x.width}×${x.height}`).join(' | '), remedy: 'Give the target a minimum 24×24 CSS px hit area (44×44 recommended) via min-width/min-height or padding, keeping the visual size if needed.' });
    recordCheck(store, `${label}.touch-targets-44`, label, t.under44Count === 0,
      `${t.under44Count} of ${t.checked} enabled controls are below the 44×44 CSS px mobile-recommended target (advisory)`,
      { severity: 'low', category: 'touch-target', selector: t.under44[0]?.selector || 'body', selectors: t.under44.slice(0, 15).map((x) => x.selector), title: `${t.under44Count} control(s) on ${label} are below the 44×44 CSS px mobile recommendation (advisory)`, detail: t.under44.slice(0, 15).map((x) => `${x.selector} "${x.name}" ${x.width}×${x.height}`).join(' | '), remedy: 'Where layout allows, raise narrow-viewport hit areas to 44×44 CSS px (iOS/Android touch guidance); this is advisory beyond WCAG 2.2 AA 24px.' });
  }

  if (opts.checkOverflow) {
    recordCheck(store, `${label}.no-horizontal-overflow`, label, !data.overflow.horizontalOverflow,
      `innerWidth=${data.overflow.innerWidth}; documentElement.scrollWidth=${data.overflow.docScrollWidth}; #v3-view scrollWidth=${data.overflow.viewScrollWidth}/${data.overflow.viewClientWidth}`,
      { severity: 'medium', category: 'reflow', selector: data.overflow.offenders[0]?.selector || 'html', title: `Horizontal overflow at ${data.overflow.innerWidth}px viewport on ${label}`, detail: `documentElement.scrollWidth=${data.overflow.docScrollWidth} > innerWidth=${data.overflow.innerWidth}; offenders: ${data.overflow.offenders.slice(0, 6).map((o) => `${o.selector} [${o.left},${o.right}]`).join('; ')}`, remedy: 'Allow the container to wrap/shrink (min-width:0, max-width:100%, overflow-wrap:anywhere) so the page reflows without horizontal scrolling.' });
  }
}

async function tabSweep(page, maxStops = 110) {
  await page.evaluate(() => {
    if (document.activeElement && document.activeElement !== document.body && typeof document.activeElement.blur === 'function') document.activeElement.blur();
  });
  const stops = [];
  const seen = new Set();
  for (let i = 0; i < maxStops; i += 1) {
    await page.keyboard.press('Tab');
    let info = await page.evaluate(activeElementState);
    // #v3-view uses scroll-behavior:smooth, so a newly focused control may be
    // mid-scroll for a few frames. Wait for it to come into view before judging.
    for (let k = 0; k < 14 && !info.isBody && !info.visible; k += 1) {
      await sleep(60);
      info = await page.evaluate(activeElementState);
    }
    if (info.isBody) { if (stops.length) break; continue; }
    if (seen.has(info.key)) break;
    seen.add(info.key);
    stops.push(info);
  }
  return stops;
}

async function auditModalDialog(page, store, name, { openerKey, shotName, settleMs = 0 }) {
  await page.waitForSelector('#v3-modal:not([hidden])', { state: 'visible', timeout: 15000 });
  await sleep(350);
  const s = await page.evaluate(dialogSnapshot);
  store.dialogs[name] = { ...s };
  recordCheck(store, `dialog.${name}.open`, name, s.open === true, `modal open=${s.open}`,
    { severity: 'high', category: 'dialog', selector: '#v3-modal', title: `Dialog "${name}" did not open`, detail: 'Expected #v3-modal to be visible after activating its opener.', remedy: 'Ensure the trigger opens the modal and focuses it.' });
  if (!s.open) return;
  recordCheck(store, `dialog.${name}.semantics`, name, s.role === 'dialog' && s.ariaModal === 'true' && Boolean(s.label) && s.labelledby !== null,
    `role=${s.role} aria-modal=${s.ariaModal} aria-labelledby=${s.labelledby} label="${(s.label || '').slice(0, 60)}"`,
    { severity: 'high', category: 'dialog', selector: '#v3-modal-box', title: `Dialog "${name}" lacks dialog semantics or an accessible name`, detail: `role=${s.role}; aria-modal=${s.ariaModal}; labelledby=${s.labelledby}; resolved label="${s.label}"`, remedy: 'Use role="dialog" aria-modal="true" with aria-labelledby resolving to the dialog heading.' });
  recordCheck(store, `dialog.${name}.initial-focus`, name, s.activeInDialog === true,
    `initial focus inside dialog=${s.activeInDialog}; ${s.focusables} focusable controls`,
    { severity: 'high', category: 'dialog', selector: '#v3-modal-box', title: `Dialog "${name}" does not move focus inside on open`, detail: `active element=${s.active}`, remedy: 'On open, focus the dialog container or its first focusable control.' });
  recordCheck(store, `dialog.${name}.app-inert`, name, s.appInert === true && s.appAriaHidden === 'true',
    `#v3-app inert=${s.appInert} aria-hidden=${s.appAriaHidden}`,
    { severity: 'high', category: 'dialog', selector: '#v3-app', title: `Dialog "${name}" leaves the background app exposed`, detail: `inert=${s.appInert} aria-hidden=${s.appAriaHidden}`, remedy: 'Set inert + aria-hidden on the app behind an aria-modal dialog while it is open.' });
  recordCheck(store, `dialog.${name}.no-overflow`, name, s.docScrollWidth <= s.innerWidth + 1,
    `dialog document scrollWidth=${s.docScrollWidth} innerWidth=${s.innerWidth}`,
    { severity: 'medium', category: 'dialog', selector: '#v3-modal-box', title: `Dialog "${name}" causes horizontal overflow`, detail: `scrollWidth=${s.docScrollWidth} innerWidth=${s.innerWidth}`, remedy: 'Constrain the dialog width with max-width:100% and allow content wrapping.' });

  // Tab containment: focus the dialog box, Shift+Tab -> last focusable, Tab -> first.
  let trapOk = s.focusables > 0;
  let trapDetail = `focusables=${s.focusables}; first=${s.first}; last=${s.last}`;
  if (s.focusables > 0) {
    await page.evaluate(() => document.querySelector('#v3-modal-box').focus());
    await page.keyboard.press('Shift+Tab');
    const back = await page.evaluate(() => ({ inModal: Boolean(document.activeElement && document.activeElement.closest('#v3-modal-box')), key: document.activeElement ? (document.activeElement.id ? `#${document.activeElement.id}` : (document.activeElement.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 50)) : null }));
    await page.keyboard.press('Tab');
    const fwd = await page.evaluate(() => ({ inModal: Boolean(document.activeElement && document.activeElement.closest('#v3-modal-box')), key: document.activeElement ? (document.activeElement.id ? `#${document.activeElement.id}` : (document.activeElement.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 50)) : null }));
    trapOk = back.inModal && fwd.inModal;
    trapDetail += `; Shift+Tab→${back.key}; Tab→${fwd.key}`;
    store.dialogs[name].focusWrap = { back, fwd };
  }
  recordCheck(store, `dialog.${name}.focus-containment`, name, trapOk, trapDetail,
    { severity: 'high', category: 'dialog', selector: '#v3-modal-box', title: `Dialog "${name}" does not contain Tab focus`, detail: trapDetail, remedy: 'Wrap Tab/Shift+Tab within the dialog focusables and restore the opener on close.' });

  if (shotName) await captureShot(page, shotName);

  // Optional steady-state wait: hold the dialog open across the 1.8 s queue
  // poll, then record whether the opener element survived the re-render.
  if (settleMs > 0) {
    await sleep(settleMs);
    const settle = await page.evaluate((sel) => ({
      openerStillConnected: Boolean(document.querySelector(sel)),
      openerSameNodeConnected: window.__w371SettledOpener ? window.__w371SettledOpener.isConnected === true : null,
      openerIsActive: Boolean(document.activeElement && document.activeElement.matches && document.activeElement.matches(sel)),
    }), openerKey);
    store.dialogs[name].afterSettle = { waitedMs: settleMs, ...settle };
  }

  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('#v3-modal').hidden, null, { timeout: 10000 }).catch(() => {});
  const after = await page.evaluate(() => ({
    hidden: document.querySelector('#v3-modal').hidden,
    activeKey: (() => {
      const a = document.activeElement;
      if (!a || a === document.body) return 'BODY';
      if (a.id) return `#${a.id}`;
      const q = a.getAttribute('data-queue-delete');
      if (q) return `[data-queue-delete="${q}"]`;
      return a.tagName;
    })(),
    activeLabel: (document.activeElement?.getAttribute('aria-label') || document.activeElement?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80),
    appInert: document.querySelector('#v3-app').hasAttribute('inert'),
    appAriaHidden: document.querySelector('#v3-app').getAttribute('aria-hidden'),
  }));
  store.dialogs[name].afterEscape = after;
  recordCheck(store, `dialog.${name}.escape-closes`, name, after.hidden === true,
    `Escape closed the dialog=${after.hidden}; app inert=${after.appInert}; app aria-hidden=${after.appAriaHidden}`,
    { severity: 'high', category: 'dialog', selector: '#v3-modal', title: `Escape does not close the "${name}" dialog`, detail: `modal.hidden=${after.hidden}`, remedy: 'Handle Escape at document level while the modal is open and close it.' });
  recordCheck(store, `dialog.${name}.focus-return`, name, after.activeKey === openerKey,
    `focus after Escape: ${after.activeKey} "${after.activeLabel}" (expected ${openerKey})`,
    { severity: 'high', category: 'focus-return', selector: openerKey || '#v3-modal', title: `Focus is not returned to the opener after closing "${name}"`, detail: `active=${after.activeKey} "${after.activeLabel}" expected ${openerKey}`, remedy: 'Store the opener and focus() it when the dialog closes (covers Escape and Cancel).' });
  recordCheck(store, `dialog.${name}.inert-released`, name, after.appInert === false && after.appAriaHidden === null,
    `after close: app inert=${after.appInert} aria-hidden=${after.appAriaHidden}`,
    { severity: 'medium', category: 'dialog', selector: '#v3-app', title: `Closing "${name}" leaves the app inert/aria-hidden`, detail: `inert=${after.appInert} aria-hidden=${after.appAriaHidden}`, remedy: 'Remove inert and aria-hidden from the app in the same close path.' });
}

// ---------------------------------------------------------------------------
// Screenshots (optional; default repo reports/screenshots).
// ---------------------------------------------------------------------------
const screenshots = [];
async function captureShot(page, name) {
  if (!SCREENSHOT_DIR) return;
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const filename = `${SCREENSHOT_PREFIX}${name}.png`;
  await page.screenshot({ path: join(SCREENSHOT_DIR, filename) });
  screenshots.push({ name, filename });
}

// ---------------------------------------------------------------------------
// Always-on pure checker negative control.
// ---------------------------------------------------------------------------
test('V10 H05 a11y — pure checker negative control: heading, contrast, target, hover rules (always on)', () => {
  const goodHeadings = [
    { level: 1, text: 'Welcome', selector: 'h1' },
    { level: 2, text: 'Section', selector: 'h2' },
    { level: 3, text: 'Subsection', selector: 'h3' },
  ];
  assert.deepEqual(headingIssues(goodHeadings), [], 'a clean h1 → h2 → h3 outline has no issues');

  const badHeadings = [
    { level: 2, text: 'Starts at h2', selector: 'h2' },
    { level: 4, text: 'Jumps to h4', selector: 'h4' },
  ];
  const headingCodes = headingIssues(badHeadings).map((i) => i.code);
  assert.ok(headingCodes.includes('first-heading-not-h1'), 'first heading below h1 is detected');
  assert.ok(headingCodes.includes('h1-count'), 'missing h1 is detected');
  assert.ok(headingCodes.includes('heading-level-skip'), 'h2 → h4 skip is detected');

  assert.ok(contrastRatio(hexToRgb('#ffffff'), hexToRgb('#000000')) > 20, 'black on white is high contrast');
  assert.ok(contrastRatio(hexToRgb('#aaaaaa'), hexToRgb('#ffffff')) < 4.5, 'light grey on white is a contrast failure');
  assert.ok(contrastRatio(hexToRgb('#767676'), hexToRgb('#ffffff')) >= 4.5, 'mid grey just meets AA');

  assert.equal(classifyTarget(44, 44), 'ok', '44×44 meets both the AA minimum and the mobile advisory');
  assert.equal(classifyTarget(24, 24), 'under44', '24×24 meets the AA minimum but is below the 44 advisory');
  assert.equal(classifyTarget(23, 24), 'under24', '23px wide is a below-minimum target');
  assert.equal(classifyTarget(30, 30), 'under44', '30×30 passes AA but is below the 44 advisory');

  assert.equal(hasFocusIndicator({ outlineStyle: 'none', outlineWidth: 0 }), false, 'no outline is not an indicator');
  assert.equal(hasFocusIndicator({ outlineStyle: 'solid', outlineWidth: 2 }), true, '2px solid outline is an indicator');
  assert.equal(hasFocusIndicator({ outlineStyle: 'none', outlineWidth: 0, boxShadow: '0 0 0 3px rgb(0,0,0)' }), true, 'box-shadow ring is an indicator');

  assert.equal(hoverRevealRules('.x:hover { background: red; }').length, 0, 'colour-only hover change is not hover-only action');
  assert.equal(hoverRevealRules('.row:hover .delete { display: block; }').length, 1, 'hover-only display reveal is detected');
  assert.equal(hoverRevealRules('.row:hover .delete { opacity: 1; }').length, 1, 'hover-only opacity reveal is detected');

  // Empty / single-heading edge cases.
  assert.equal(headingIssues([])[0].code, 'no-headings');
  assert.equal(headingIssues([{ level: 1, text: 'Only' }]).length, 0);
});

// ---------------------------------------------------------------------------
// Opt-in live audit
// ---------------------------------------------------------------------------
test('V10 H05 live — accessibility/keyboard/RTL/theming audit in real Chromium against a temp runtime', { skip: SKIP_LIVE }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();

  let tempBase = ''; let runtime = null; let server = null; let idp = null; let browser = null; let context = null; let page = null;
  let rmContext = null; let rmPage = null;
  let port = null; let base = '';
  let ownerSessionCookie = '';
  const secrets = new Set([CLIENT_SECRET]);

  const store = createStore();
  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v10-h05-full-a11y-refresh-2026-12-23',
    kind: 'v10-h05-full-a11y-refresh',
    workstream: 'V10 H05 independent full accessibility refresh after the w388 Stop Control Help + w384/w392 a11y fixes (read-only, no source edits)',
    task: 'SW-405 / H05',
    worker: 'w405-a11y-refresh',
    branch: 'swarm/v10-h05-stop-and-ui-a11y-refresh',
    baseCommit: 'c26b6182',
    worktree: '.worktrees/worker-405-a11y-refresh',
    timeline: { treeId: 'tree-5b69afa374319480', tasks: ['SW-405', 'H05'] },
    previousRefresh: { id: 'v10-h05-full-a11y-reaudit-refresh-2026-12-23', task: 'SW-392 / H05', worker: 'w392-a11y-refresh', baseCommit: '7546106', result: '233 checks — 226 pass, 7 fail; 7 findings (1 medium goal-button overflow, 6 low 44px advisories)', fixedBy: 'w388 (SW-388, commit ebe27d19) merged at c26b6182' },
    reauditOf: {
      id: 'v10-h05-full-a11y-reaudit-2026-12-23',
      task: 'SW-371 / H05 / R04',
      worker: 'w371-ui-a11y-reaudit',
      baseCommit: '64aa793',
      result: '232 checks, 222 pass, 10 findings (1 high, 2 medium, 7 low) — Help Center + 887/924 hooks; queue-delete focus, goal-button 24px, help-search ring and skip-link inert open',
      residualRerun: {
        id: 'v10-h05-full-a11y-reaudit-w368-2026-12-23',
        worker: 'w368 (temp-copy rerun of the w371 test)',
        result: '232 checks, 225 pass, 7 findings (all low: six 44px advisories + the stop-control scope probe); w364 Help audit 126/126 PASS',
      },
      helpCenterAudit: {
        id: 'v10-h04-helpcenter-a11y-reaudit-2026-12-23',
        task: 'SW-364 / H04 / H05',
        worker: 'w364-help-a11y-reaudit',
        baseCommit: 'e924f07',
        result: '126 checks — 123 pass / 3 fail, 1 low finding (w343-002 skip-link + w343-005 enabled queue focus residual; both fixed by w368)',
      },
    },
    startedAt,
    finishedAt: null,
    ok: false,
    optInEnv: 'SHALL_V10_H05_ACCESSIBILITY_AUDIT=1',
    command: 'SHALL_V10_H05_ACCESSIBILITY_AUDIT=1 SHALL_V10_H05_ACCESSIBILITY_AUDIT_EVIDENCE=reports/evidence/v10-h05-stop-and-ui-a11y-refresh-2026-12-23.json SHALL_V10_H05_ACCESSIBILITY_AUDIT_SCREENSHOT_DIR= node --test --test-reporter=spec apps/local-runtime/test/v10-h05-accessibility-audit.test.js',
    environment: {},
    scope: {
      surfaces: ['signed-out landing', 'signed-in Chat', 'Settings (appearance + language + diagnostics)', 'Queue view', 'Chat composer queue tray', 'Emergency dialog', 'Queue delete dialog', 'Diagnostics & safe repairs dialog', 'Help Center modal (home / search results / article)', 'Help Center mobile 390×844'],
      viewports: ['1440×900 desktop', '390×844 narrow mobile', '640×400 CSS px (200% zoom equivalent of 1280×800)'],
      themes: ['light', 'dark'],
      locales: ['en', 'ar'],
      seededFixture: { syntheticOnly: true, projectId: PROJECT_ID, projectName: PROJECT_NAME, goalTitle: GOAL_TITLE, promptTitle: PROMPT_TITLE },
    },
    browser: { engine: 'chromium', headless: true, version: null, playwright: '1.66.1' },
    checks: [],
    findings: [],
    summary: null,
    dialogs: {},
    tabTraversal: {},
    narrowMobile: {},
    zoom: {},
    rtl: {},
    contrast: {},
    hoverOnly: {},
    reducedMotion: {},
    helpHooks: {},
    helpCenter: {},
    targetFixMeasures: {},
    stopControl: {},
    negativeControl: null,
    diagnostics: { consoleErrors: [], pageErrors: [], httpErrors: [], consoleWarnings: [], responses4xx: [] },
    screenshots: [],
    limits: [],
    tests: {},
    verification: null,
  };

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w326-a11y-audit-'));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    port = await new Promise((resolvePort, rejectPort) => {
      const probe = createNetServer();
      probe.once('error', rejectPort);
      probe.listen(0, '127.0.0.1', () => {
        const p = probe.address().port;
        probe.close(() => resolvePort(p));
      });
    });
    base = `http://127.0.0.1:${port}`;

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
    } finally {
      delete process.env.SHALL_TEST_ONLY_IDP;
    }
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
      dbPath: join(tempBase, 'a11y-audit.sqlite'), dataDir, autoStartScheduler: false,
      authTestIdp: idp, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    });

    const migration = new AccountMigrationService(runtime.db, {
      verifyIdentity: async () => ({
        verified: true, issuer: ISSUER, subject: OWNER.sub,
        verifiedAt: new Date().toISOString(), method: 'w326-a11y-audit-fixture',
      }),
    });
    const ownerProof = migration.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
    const linkClaim = migration.prepareLink({
      ownerUserId: runtime.bootstrap.owner.id, issuer: ISSUER, subject: OWNER.sub,
      idempotencyKey: 'w326-a11y-audit-owner',
    });
    await migration.completeLink({
      claimId: linkClaim.id, proofToken: ownerProof.token,
      confirmation: { type: 'w326-a11y-audit-fixture' },
    });
    runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(PROJECT_ID, runtime.bootstrap.workspaceId, PROJECT_NAME, 'existing', 'active');

    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    browser = await chromium.launch({ headless: true });
    evidence.browser.version = await browser.version();
    evidence.environment = { node: process.version, platform: process.platform, arch: process.arch, browserVersion: evidence.browser.version, playwright: '1.66.1' };
    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    page = await context.newPage();

    page.on('console', (msg) => {
      if (msg.type() === 'error') evidence.diagnostics.consoleErrors.push(msg.text().slice(0, 500));
      if (msg.type() === 'warning') evidence.diagnostics.consoleWarnings.push(msg.text().slice(0, 500));
    });
    page.on('pageerror', (err) => evidence.diagnostics.pageErrors.push(String((err && err.message) || err).slice(0, 800)));
    page.on('response', (res) => {
      if (res.status() < 400) return;
      let pathname = res.url();
      try { pathname = new URL(res.url()).pathname; } catch { /* keep raw */ }
      evidence.diagnostics.httpErrors.push(`${res.status()} ${res.request().method()} ${pathname}`);
      if (res.status() === 404 || res.status() === 403) evidence.diagnostics.responses4xx.push(`${res.status()} ${pathname}`);
    });

    // =====================================================================
    // 1. Signed-out landing (desktop light) — real /v3 landing before sign-in.
    // =====================================================================
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-view [data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await sleep(350);

    const landing = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-main', '#v3-header'] });
    recordSurfaceAudit(store, 'landing', landing, { lang: 'en', dir: 'ltr', checkTargets: false, checkOverflow: false });
    await captureShot(page, '01-landing-light-1440');
    recordTabSweep(store, 'landing', await tabSweep(page, 40));

    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(350);
    const landingMobile = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-main', '#v3-header'] });
    recordSurfaceAudit(store, 'landing-mobile', landingMobile, { lang: 'en', dir: 'ltr', checkTargets: true, checkOverflow: true });
    store.narrowMobile.landing = { ...landingMobile.targets, overflow: landingMobile.overflow };
    await captureShot(page, '02-landing-mobile-390');
    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(250);
    evidence.checks.push({ id: 'scope.landing', surface: 'landing', status: 'pass', detail: 'signed-out landing /v3 audited at 1440×900 and 390×844 before sign-in' });

    // =====================================================================
    // 2. Real owner sign-in through the loopback test IdP (never real Google).
    // =====================================================================
    await page.locator('#v3-view [data-auth-action="signin"]').first().click();
    await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER.name, { timeout: 30000 });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    const me = await page.evaluate(async () => (await (await fetch('/api/v1/auth/me')).json()).principal || null);
    assert.ok(me, '/api/v1/auth/me answered a principal after UI sign-in');
    assert.equal(me.email, OWNER.email);
    ownerSessionCookie = (await context.cookies()).find((cookie) => cookie.name === 'shall_web_session')?.value || '';
    assert.ok(ownerSessionCookie, 'callback issued the owner web session cookie');
    secrets.add(ownerSessionCookie);
    evidence.owner = { name: OWNER.name, email: OWNER.email, subject: OWNER.sub, platformRole: me.platformRole ?? null, signedInVia: 'real landing Sign in with Google → POST start → loopback IdP → callback → /v3' };
    evidence.checks.push({ id: 'fixture.owner-signin', surface: 'owner', status: 'pass', detail: `signed in synthetic owner ${OWNER.email} via loopback IdP through the real landing → callback → /v3 flow` });

    // Synthetic project/goal/queued prompt via the signed-in owner session.
    const seeded = await page.evaluate(async ({ projectId, goalTitle, promptTitle, promptText }) => {
      const post = async (path, body) => {
        const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        let parsed = null;
        try { parsed = await res.json(); } catch { /* non-JSON */ }
        return { status: res.status, body: parsed };
      };
      const goal = await post('/api/v1/goals', {
        projectId, title: goalTitle, objective: 'Synthetic fixture only — no real project, user or model data',
        acceptanceCriteria: [{ text: 'Synthetic acceptance criterion (a11y audit fixture)' }], priority: 'normal',
      });
      const goalId = goal.body?.goal?.id || null;
      const activate = goalId ? await post(`/api/v1/goals/${encodeURIComponent(goalId)}/activate`, {}) : null;
      const prompt = await post('/api/v1/prompts', {
        projectId, promptText, title: promptTitle, mode: 'ask', priority: 'medium', permissionMode: 'auto',
      });
      return { goalStatus: goal.status, goalId, activateStatus: activate?.status ?? null, promptStatus: prompt.status, promptId: prompt.body?.id || null, promptRunStatus: prompt.body?.status || null };
    }, { projectId: PROJECT_ID, goalTitle: GOAL_TITLE, promptTitle: PROMPT_TITLE, promptText: PROMPT_TEXT });
    assert.equal(seeded.goalStatus, 201, `synthetic goal seed: ${JSON.stringify(seeded)}`);
    assert.equal(seeded.activateStatus, 200, `synthetic goal activate: ${JSON.stringify(seeded)}`);
    assert.equal(seeded.promptStatus, 201, `synthetic prompt seed: ${JSON.stringify(seeded)}`);
    assert.ok(seeded.goalId && seeded.promptId, 'seeded ids present');
    evidence.fixture = { ...evidence.scope.seededFixture, goalId: seeded.goalId, promptId: seeded.promptId, promptStatus: seeded.promptRunStatus };
    evidence.checks.push({ id: 'fixture.synthetic-seed', surface: 'fixture', status: 'pass', detail: `synthetic project+goal(${seeded.goalId})+queued prompt(${seeded.promptId}) seeded through the owner session; prompt status=${seeded.promptRunStatus}` });

    // Deterministic light theme for the first audit pass (local device preference only).
    await page.evaluate(() => { try { localStorage.setItem('shall.v3.theme', 'light'); } catch { /* ignore */ } });
    const chatUrl = `${base}/v3?workspaceId=${encodeURIComponent(runtime.bootstrap.workspaceId)}&projectId=${encodeURIComponent(PROJECT_ID)}&experience=chat&view=chat`;
    await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('#v3-queue-ui [data-queue-toggle]', { state: 'visible', timeout: 30000 });
    await sleep(600);

    // =====================================================================
    // 3. Chat (light, desktop 1440×900): lang/dir, headings, names, contrast,
    //    Tab traversal, focus visible.
    // =====================================================================
    const chatLight = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-main', '#v3-sidebar'] });
    recordSurfaceAudit(store, 'chat-light', chatLight, { lang: 'en', dir: 'ltr', checkTargets: false, checkOverflow: false });
    recordCheck(store, 'chat.light.data-theme', 'chat-light', chatLight.doc.theme === 'light', `data-theme=${chatLight.doc.theme}`, { severity: 'medium', category: 'theme', selector: 'html', title: 'Light theme toggle did not produce data-theme=light', detail: `data-theme=${chatLight.doc.theme}`, remedy: 'Apply the selected theme token set to <html data-theme>.' });
    await captureShot(page, '03-chat-light-1440');

    const chatTabs = await tabSweep(page, 110);
    recordTabSweep(store, 'chat', chatTabs);
    evidence.contrast.chatLight = { checked: chatLight.contrast.checked, failures: chatLight.contrast.failureCount, placeholder: chatLight.contrast.placeholderContrast };

    // --- Hover-only critical actions: open the queue tray by keyboard (no
    // pointer hover), count visible controls, then hover a row and re-count.
    const toggle = page.locator('#v3-queue-ui [data-queue-toggle]').first();
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
      await toggle.focus();
      await page.keyboard.press('Enter');
      await sleep(350);
    }
    await page.waitForSelector('#v3-queue-ui [data-queue-delete]', { state: 'visible', timeout: 15000 });
    await page.mouse.move(2, 2);
    const visibleQueueControls = () => page.evaluate(() => [...document.querySelectorAll('#v3-queue-ui button, #v3-queue-ui a[href]')]
      .filter((el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && !el.closest('[hidden]'); })
      .map((el) => (el.getAttribute('data-queue-edit') !== null ? 'edit' : el.hasAttribute('data-queue-send-now') ? 'send-now' : el.hasAttribute('data-queue-delete') ? 'delete' : (el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 40))));
    const queueBeforeHover = await visibleQueueControls();
    await page.locator('#v3-queue-ui [data-queue-delete]').first().hover();
    await sleep(200);
    const queueAfterHover = await visibleQueueControls();
    const queueHoverDelta = queueAfterHover.filter((x) => !queueBeforeHover.includes(x));
    store.hoverOnly.queueTray = { beforeHover: queueBeforeHover, afterHover: queueAfterHover, newOnHover: queueHoverDelta };
    recordCheck(store, 'hover.queue-tray.critical-actions-without-hover', 'chat', queueBeforeHover.includes('delete') && queueBeforeHover.includes('edit') && queueBeforeHover.includes('send-now') && queueHoverDelta.length === 0,
      `queue tray controls visible before hover: [${queueBeforeHover.join(', ')}]; new on hover: [${queueHoverDelta.join(', ')}]`,
      { severity: 'high', category: 'hover-only', selector: '#v3-queue-ui', title: 'Queue actions are not all reachable without pointer hover', detail: `before=${JSON.stringify(queueBeforeHover)} after=${JSON.stringify(queueAfterHover)} newOnHover=${JSON.stringify(queueHoverDelta)}`, remedy: 'Keep critical queue actions visible/focusable at rest (no :hover-only display/opacity reveal); reveal via focus-within too.' });
    await page.mouse.move(2, 2);

    // --- Dialog: queue delete confirm (opened from the tray, never confirmed).
    const queueDeleteValue = await page.locator('#v3-queue-ui [data-queue-delete]').first().getAttribute('data-queue-delete');
    await page.evaluate((sel) => { window.__w371SettledOpener = document.querySelector(sel); }, `#v3-queue-ui [data-queue-delete="${queueDeleteValue}"]`);
    await page.locator('#v3-queue-ui [data-queue-delete]').first().focus();
    await page.keyboard.press('Enter');
    await auditModalDialog(page, store, 'queue-delete', { openerKey: `[data-queue-delete="${queueDeleteValue}"]`, shotName: '04-dialog-queue-delete', settleMs: 2300 });

    // --- Dialog: emergency controls (header trigger; never confirms a stop).
    await page.locator('#v3-emergency-open').focus();
    await page.keyboard.press('Enter');
    await auditModalDialog(page, store, 'emergency', { openerKey: '#v3-emergency-open', shotName: '05-dialog-emergency' });

    // =====================================================================
    // 4. Settings: theme toggle light→dark (contrast both), language en→ar
    //    RTL toggle, diagnostics/safe-repairs dialog; then back to en.
    // =====================================================================
    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => (document.querySelector('#v3-view-title')?.textContent || '').trim() === 'Settings', null, { timeout: 15000 });
    await page.waitForSelector('#v3-settings-nav-body', { state: 'visible', timeout: 15000 });
    await sleep(600);
    await page.evaluate(() => { window.scrollTo(0, 0); const v = document.querySelector('#v3-view'); if (v) v.scrollTop = 0; });

    // Ensure light via the visible Settings → Appearance toggle (settings toggle, not quick control).
    await page.locator('[data-settings-section="appearance"] [data-theme-set="light"]').first().click();
    await sleep(350);
    let themeNow = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    recordCheck(store, 'settings.theme-toggle.light', 'settings', themeNow === 'light', `after clicking [data-theme-set="light"] data-theme=${themeNow}`, { severity: 'medium', category: 'theme', selector: '[data-theme-set="light"]', title: 'Settings appearance toggle does not switch to light', detail: `data-theme=${themeNow}`, remedy: 'Update data-theme (and persist shall.v3.theme) synchronously when the appearance button is activated.' });
    await sleep(500);
    const settingsLight = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-main', '#v3-sidebar'] });
    recordSurfaceAudit(store, 'settings-light', settingsLight, { lang: 'en', dir: 'ltr', checkTargets: false, checkOverflow: false });
    await captureShot(page, '06-settings-light-1440');
    recordTabSweep(store, 'settings', await tabSweep(page, 80));

    // Dark via Settings → Appearance.
    await page.locator('[data-settings-section="appearance"] [data-theme-set="dark"]').first().click();
    await sleep(450);
    themeNow = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    recordCheck(store, 'settings.theme-toggle.dark', 'settings', themeNow === 'dark', `after clicking [data-theme-set="dark"] data-theme=${themeNow}`, { severity: 'medium', category: 'theme', selector: '[data-theme-set="dark"]', title: 'Settings appearance toggle does not switch to dark', detail: `data-theme=${themeNow}`, remedy: 'Update data-theme (and persist shall.v3.theme) when the dark appearance button is activated.' });
    await sleep(500);
    const settingsDark = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-main', '#v3-sidebar'] });
    recordSurfaceAudit(store, 'settings-dark', settingsDark, { lang: 'en', dir: 'ltr', checkTargets: false, checkOverflow: false });
    await captureShot(page, '07-settings-dark-1440');
    evidence.contrast.settingsLight = { checked: settingsLight.contrast.checked, failures: settingsLight.contrast.failureCount };
    evidence.contrast.settingsDark = { checked: settingsDark.contrast.checked, failures: settingsDark.contrast.failureCount };

    // Arabic RTL via Settings → Language & direction.
    await page.locator('[data-locale-set="ar"]').first().click();
    await page.waitForFunction(() => document.documentElement.lang === 'ar' && document.documentElement.dir === 'rtl', null, { timeout: 10000 }).catch(() => {});
    await sleep(600);
    const rtlState = await page.evaluate(() => ({
      lang: document.documentElement.lang, dir: document.documentElement.dir,
      title: document.querySelector('#v3-view-title')?.innerText || '',
      sidebarDir: document.querySelector('#v3-sidebar')?.getAttribute('dir'),
      viewDirection: getComputedStyle(document.querySelector('#v3-view')).direction,
      bodyDirection: getComputedStyle(document.body).direction,
      settingsHeading: [...document.querySelectorAll('#v3-view h2, #v3-view h3')].map((h) => (h.innerText || '').trim()).slice(0, 6),
      localeButtons: [...document.querySelectorAll('[data-locale-set]')].map((b) => b.getAttribute('data-locale-set')),
    }));
    store.rtl.toggle = rtlState;
    recordCheck(store, 'rtl.arabic-toggle', 'settings', rtlState.lang === 'ar' && rtlState.dir === 'rtl' && rtlState.viewDirection === 'rtl' && rtlState.bodyDirection === 'rtl',
      `after clicking [data-locale-set="ar"]: lang=${rtlState.lang} dir=${rtlState.dir} #v3-view direction=${rtlState.viewDirection} body=${rtlState.bodyDirection}; title="${rtlState.title}"`,
      { severity: 'high', category: 'rtl', selector: 'html', title: 'Arabic language toggle does not switch the document to RTL', detail: JSON.stringify(rtlState), remedy: 'Set html[lang=ar][dir=rtl], sidebar dir=rtl and directional CSS (logical properties) when Arabic is selected.' });
    recordCheck(store, 'rtl.sidebar-direction', 'settings', rtlState.sidebarDir === 'rtl', `#v3-sidebar dir=${rtlState.sidebarDir}`, { severity: 'medium', category: 'rtl', selector: '#v3-sidebar', title: 'Sidebar does not follow the RTL direction', detail: `dir=${rtlState.sidebarDir}`, remedy: 'Set the sidebar dir to rtl for Arabic so navigation reads right-to-left.' });
    const settingsRtl = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-main', '#v3-sidebar'] });
    recordSurfaceAudit(store, 'settings-rtl-ar', settingsRtl, { lang: 'ar', dir: 'rtl', checkTargets: false, checkOverflow: true });
    await captureShot(page, '08-settings-rtl-ar-1440');
    recordCheck(store, 'rtl.arabic-heading-outline', 'settings', headingIssues(settingsRtl.headings).length === 0, `Arabic outline: ${settingsRtl.headings.map((h) => `h${h.level}`).join(' → ')}`, { severity: 'medium', category: 'rtl', selector: 'h1', title: 'Arabic heading outline breaks after the RTL toggle', detail: headingIssues(settingsRtl.headings).map((i) => i.message).join('; '), remedy: 'Keep heading levels unchanged by localization; only translated text should change.' });

    // Back to English/LTR.
    await page.locator('[data-locale-set="en"]').first().click();
    await page.waitForFunction(() => document.documentElement.lang === 'en' && document.documentElement.dir !== 'rtl', null, { timeout: 10000 }).catch(() => {});
    await sleep(400);
    const backToEn = await page.evaluate(() => ({ lang: document.documentElement.lang, dir: document.documentElement.dir }));
    recordCheck(store, 'rtl.english-toggle-back', 'settings', backToEn.lang === 'en' && backToEn.dir !== 'rtl', `after clicking [data-locale-set="en"]: lang=${backToEn.lang} dir=${backToEn.dir}`, { severity: 'high', category: 'rtl', selector: 'html', title: 'Switching back to English does not restore LTR', detail: JSON.stringify(backToEn), remedy: 'Reset dir to ltr (or remove dir) when English is selected.' });
    store.rtl.backToEnglish = backToEn;

    // --- Dialog: diagnostics & safe repairs from Settings (Escape, never confirm).
    await page.locator('#v3-runtime-repairs').scrollIntoViewIfNeeded();
    await page.locator('#v3-runtime-repairs').focus();
    await page.keyboard.press('Enter');
    await auditModalDialog(page, store, 'safe-repairs', { openerKey: '#v3-runtime-repairs', shotName: '09-dialog-safe-repairs' });

    // =====================================================================
    // 5. Queue view (seeded queued prompt), then back to Chat in dark theme.
    // =====================================================================
    await page.locator('#v3-sidebar [data-sidebar-id="work:queue"]').first().click();
    await page.waitForFunction(() => new URL(location.href).searchParams.get('view') === 'queue', null, { timeout: 20000 });
    await page.waitForFunction(() => (document.querySelector('#v3-view-title')?.textContent || '').trim() === 'Queue', null, { timeout: 10000 });
    await sleep(600);
    const queueLight = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-main', '#v3-sidebar'] });
    recordSurfaceAudit(store, 'queue-dark', queueLight, { lang: 'en', dir: 'ltr', checkTargets: false, checkOverflow: false });
    recordCheck(store, 'queue.seeded-prompt-rendered', 'queue', (await page.locator('#v3-view').innerText()).includes(PROMPT_TITLE), 'the seeded queued prompt title is rendered in #v3-view', { severity: 'medium', category: 'queue', selector: '#v3-view', title: 'Seeded queued prompt is not rendered in the Queue view', detail: 'Expected the synthetic queued prompt title in #v3-view.', remedy: 'Render queued prompt rows from the durable queue API.' });
    await captureShot(page, '10-queue-dark-1440');
    recordTabSweep(store, 'queue', await tabSweep(page, 50));
    evidence.contrast.queueDark = { checked: queueLight.contrast.checked, failures: queueLight.contrast.failureCount };

    // Back to chat (dark) for dark-theme chat contrast sample.
    await page.locator('#v3-view button', { hasText: 'Open chat composer' }).first().click().catch(async () => {
      await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await sleep(600);
    const chatDark = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-main', '#v3-sidebar'] });
    recordSurfaceAudit(store, 'chat-dark', chatDark, { lang: 'en', dir: 'ltr', checkTargets: false, checkOverflow: false });
    recordCheck(store, 'chat.dark.data-theme', 'chat-dark', chatDark.doc.theme === 'dark', `data-theme=${chatDark.doc.theme}`, { severity: 'medium', category: 'theme', selector: 'html', title: 'Chat is not in the dark theme for the contrast sample', detail: `data-theme=${chatDark.doc.theme}`, remedy: 'Theme preference persists across views via shall.v3.theme.' });
    await captureShot(page, '11-chat-dark-1440');
    evidence.contrast.chatDark = { checked: chatDark.contrast.checked, failures: chatDark.contrast.failureCount };

    // =====================================================================
    // 6. Narrow mobile 390×844 — touch targets, overflow, drawer, settings,
    //    queue. (Reference WCAG 2.2 AA 24px; advisory 44px.)
    // =====================================================================
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(500);
    const chatMobile = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-main'] });
    recordSurfaceAudit(store, 'chat-mobile', chatMobile, { lang: 'en', dir: 'ltr', checkTargets: true, checkOverflow: true });
    store.narrowMobile.chat = { ...chatMobile.targets, overflow: chatMobile.overflow };
    await captureShot(page, '12-chat-mobile-390');
    // Refresh (w392): the w371 fix made #v3-goal-button >=24px, but at 390px
    // the flex-shrink:0 button now overflows the composer row and is covered
    // by the composer-right controls. Measure the rendered rect against the
    // viewport/composer row and the topmost element at sampled points of its
    // in-viewport area (no threshold change to the existing target checks).
    const goalButtonProbe = await page.evaluate(() => {
      const el = document.querySelector('#v3-goal-button');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const bar = el.closest('.composer-bar');
      const barRect = bar ? bar.getBoundingClientRect() : null;
      const leftRect = el.parentElement ? el.parentElement.getBoundingClientRect() : null;
      const cy = Math.min(window.innerHeight - 1, r.top + r.height / 2);
      const samples = [];
      for (let x = Math.max(1, r.left + 2); x < Math.min(window.innerWidth - 1, r.right); x += 4) {
        const hit = document.elementFromPoint(x, cy);
        samples.push({
          x: Math.round(x * 10) / 10,
          topId: hit?.id || null,
          topClass: hit ? String(hit.className || '').slice(0, 50) : null,
          topLabel: hit ? (hit.getAttribute('aria-label') || hit.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 50) : null,
          isGoal: hit === el,
        });
      }
      return {
        rect: { left: Math.round(r.left * 10) / 10, right: Math.round(r.right * 10) / 10, top: Math.round(r.top * 10) / 10, width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10 },
        innerWidth: window.innerWidth,
        withinViewport: r.left >= 0 && r.right <= window.innerWidth + 1,
        parentRight: leftRect ? Math.round(leftRect.right * 10) / 10 : null,
        composerBarRight: barRect ? Math.round(barRect.right * 10) / 10 : null,
        withinComposerRow: barRect ? r.right <= barRect.right + 1 : false,
        inViewportSamples: samples.length,
        unobscuredInViewportSamples: samples.filter((s) => s.isGoal).length,
        samples,
      };
    });
    store.targetFixMeasures.goalButton = goalButtonProbe;
    recordCheck(store, 'chat-mobile.goal-button-within-composer', 'chat-mobile',
      Boolean(goalButtonProbe) && goalButtonProbe.withinViewport && goalButtonProbe.withinComposerRow
        && goalButtonProbe.inViewportSamples > 0 && goalButtonProbe.unobscuredInViewportSamples === goalButtonProbe.inViewportSamples,
      `390px #v3-goal-button rect left=${goalButtonProbe?.rect?.left} right=${goalButtonProbe?.rect?.right} width=${goalButtonProbe?.rect?.width} (viewport ${goalButtonProbe?.innerWidth}, composer row right=${goalButtonProbe?.composerBarRight}, parent right=${goalButtonProbe?.parentRight}); in-viewport topmost samples: goal on top at ${goalButtonProbe?.unobscuredInViewportSamples}/${goalButtonProbe?.inViewportSamples} sampled points (${JSON.stringify((goalButtonProbe?.samples || []).filter((s) => !s.isGoal).slice(0, 4).map((s) => ({ x: s.x, top: s.topId ? `#${s.topId}` : s.topClass, label: s.topLabel })))})`,
      { severity: 'medium', category: 'touch-target', selector: '#v3-goal-button', title: '390px #v3-goal-button overflows the composer row and is covered by composer-right controls after the >=24px fix', detail: JSON.stringify(goalButtonProbe), remedy: 'Let the composer row wrap (flex-wrap), allow the goal button to shrink down to a working min-width:24px, or hide lower-value composer controls at <=520px so the goal button keeps a clear, unobscured >=24px target inside the viewport.' });
    // Explicit re-measure of the w326 medium finding (queue-row-toggle 23.4 tall).
    const queueToggleMeasure = await page.evaluate(() => {
      const els = [...document.querySelectorAll('.queue-row-toggle')].filter((el) => el.getClientRects().length > 0);
      return {
        count: els.length,
        dims: els.slice(0, 8).map((el) => { const r = el.getBoundingClientRect(); return { width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10, name: (el.getAttribute('aria-label') || el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80) }; }),
      };
    });
    store.targetFixMeasures.queueRowToggle = queueToggleMeasure;
    recordCheck(store, 'target-fix.queue-row-toggle', 'chat-mobile', queueToggleMeasure.count > 0 && queueToggleMeasure.dims.every((d) => d.height >= 24),
      `390px .queue-row-toggle: ${queueToggleMeasure.count} rendered; ${queueToggleMeasure.dims.map((d) => `${d.width}×${d.height}`).join(', ') || 'none'} (w326: 190.4×23.4, height <24)`,
      { severity: 'medium', category: 'touch-target', selector: '.queue-row-toggle', title: 'Queue row toggle is again below the 24px minimum height', detail: JSON.stringify(queueToggleMeasure), remedy: 'Keep min-height:24px (44 recommended) on .queue-row-toggle.' });
    await page.waitForSelector('#v3-menu', { state: 'visible', timeout: 10000 });
    await page.locator('#v3-menu').click();
    await page.waitForFunction(() => document.querySelector('#v3-app').classList.contains('sidebar-open'), null, { timeout: 10000 }).catch(() => {});
    await sleep(450);
    const drawerMobile = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-sidebar'] });
    recordSurfaceAudit(store, 'drawer-mobile', drawerMobile, { lang: 'en', dir: 'ltr', checkTargets: true, checkOverflow: true, skipHeadings: true });
    store.narrowMobile.drawer = { ...drawerMobile.targets, overflow: drawerMobile.overflow };
    await captureShot(page, '13-drawer-mobile-390');
    // Explicit re-measure of the w326 medium finding (.conv-more 22.7 wide).
    const convMoreMeasure = await page.evaluate(() => {
      const els = [...document.querySelectorAll('.conv-more')].filter((el) => el.getClientRects().length > 0);
      return {
        count: els.length,
        dims: els.slice(0, 8).map((el) => { const r = el.getBoundingClientRect(); return { width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10, name: (el.getAttribute('aria-label') || el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80) }; }),
      };
    });
    store.targetFixMeasures.convMore = convMoreMeasure;
    recordCheck(store, 'target-fix.conv-more', 'drawer-mobile', convMoreMeasure.count > 0 && convMoreMeasure.dims.every((d) => d.width >= 24 && d.height >= 24),
      `390px .conv-more: ${convMoreMeasure.count} rendered; ${convMoreMeasure.dims.map((d) => `${d.width}×${d.height}`).join(', ') || 'none'} (w326: 22.7×26.6, width <24)`,
      { severity: 'medium', category: 'touch-target', selector: '.conv-more', title: 'Conversation More button is again below the 24px minimum target width', detail: JSON.stringify(convMoreMeasure), remedy: 'Keep min-width:24px; min-height:24px on .conv-more.' });
    await page.keyboard.press('Escape');
    await sleep(300);

    // Settings on mobile (via the drawer gear).
    await page.locator('#v3-menu').click();
    await page.waitForFunction(() => document.querySelector('#v3-app').classList.contains('sidebar-open'), null, { timeout: 10000 }).catch(() => {});
    await sleep(300);
    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => (document.querySelector('#v3-view-title')?.textContent || '').trim() === 'Settings', null, { timeout: 15000 });
    await sleep(500);
    const settingsMobile = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-main'] });
    recordSurfaceAudit(store, 'settings-mobile', settingsMobile, { lang: 'en', dir: 'ltr', checkTargets: true, checkOverflow: true });
    store.narrowMobile.settings = { ...settingsMobile.targets, overflow: settingsMobile.overflow };
    await captureShot(page, '14-settings-mobile-390');
    // Explicit re-measure of the w326 medium settings findings: font-scale
    // range, share-permission checkbox labels and the <details> summaries.
    const settingsTargetMeasures = await page.evaluate(() => {
      const dim = (el) => { const r = el.getBoundingClientRect(); return { width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10 }; };
      const grab = (sel, max = 20) => [...document.querySelectorAll(sel)].filter((el) => el.getClientRects().length > 0).slice(0, max).map(dim);
      return {
        fontScale: grab('#v3-font-scale'),
        shareActionLabels: grab('.share-action-option'),
        permissionSummaries: grab('.permission-helper > summary'),
        detailsSummaries: grab('.v7-details > summary'),
      };
    });
    store.targetFixMeasures.settings = settingsTargetMeasures;
    const allAtLeast24 = (list) => list.length > 0 && list.every((d) => d.width >= 24 && d.height >= 24);
    const boxRange = (list) => list.length ? `${Math.min(...list.map((d) => d.width))}–${Math.max(...list.map((d) => d.width))}×${Math.min(...list.map((d) => d.height))}–${Math.max(...list.map((d) => d.height))}` : 'not rendered';
    recordCheck(store, 'target-fix.font-scale', 'settings-mobile', allAtLeast24(settingsTargetMeasures.fontScale),
      `#v3-font-scale at 390px: ${settingsTargetMeasures.fontScale.length} rendered, ${boxRange(settingsTargetMeasures.fontScale)} (w326: 213.7×16)`,
      { severity: 'medium', category: 'touch-target', selector: '#v3-font-scale', title: 'Font scale range is again below 24px high', detail: JSON.stringify(settingsTargetMeasures.fontScale), remedy: 'Keep min-height:24px + padding-block on .font-scale-input.' });
    recordCheck(store, 'target-fix.share-labels', 'settings-mobile', allAtLeast24(settingsTargetMeasures.shareActionLabels),
      `.share-action-option labels at 390px: ${settingsTargetMeasures.shareActionLabels.length} rendered, ${boxRange(settingsTargetMeasures.shareActionLabels)} (w326: 310×18)`,
      { severity: 'medium', category: 'touch-target', selector: '.share-action-option', title: 'Share-permission option labels are again below 24px high', detail: JSON.stringify(settingsTargetMeasures.shareActionLabels), remedy: 'Keep min-height:24px + padding-block on .share-action-option.' });
    recordCheck(store, 'target-fix.settings-summaries', 'settings-mobile', allAtLeast24(settingsTargetMeasures.permissionSummaries) && allAtLeast24(settingsTargetMeasures.detailsSummaries),
      `details summaries at 390px: .permission-helper ${settingsTargetMeasures.permissionSummaries.length} (${boxRange(settingsTargetMeasures.permissionSummaries)}); .v7-details ${settingsTargetMeasures.detailsSummaries.length} (${boxRange(settingsTargetMeasures.detailsSummaries)}) (w326: 19.4 high)`,
      { severity: 'medium', category: 'touch-target', selector: '.permission-helper > summary', title: 'Settings <details> summaries are again below 24px high', detail: JSON.stringify({ permission: settingsTargetMeasures.permissionSummaries.slice(0, 4), details: settingsTargetMeasures.detailsSummaries.slice(0, 4) }), remedy: 'Keep min-height:24px + padding-block on .permission-helper > summary and .v7-details > summary.' });

    // Queue on mobile.
    await page.locator('#v3-menu').click();
    await page.waitForFunction(() => document.querySelector('#v3-app').classList.contains('sidebar-open'), null, { timeout: 10000 }).catch(() => {});
    await sleep(300);
    await page.locator('#v3-sidebar [data-sidebar-id="work:queue"]').first().click();
    await page.waitForFunction(() => new URL(location.href).searchParams.get('view') === 'queue', null, { timeout: 20000 });
    await sleep(500);
    const queueMobile = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-main'] });
    recordSurfaceAudit(store, 'queue-mobile', queueMobile, { lang: 'en', dir: 'ltr', checkTargets: true, checkOverflow: true });
    store.narrowMobile.queue = { ...queueMobile.targets, overflow: queueMobile.overflow };
    await captureShot(page, '15-queue-mobile-390');

    // =====================================================================
    // 7. Zoom 200% equivalent: 1280×800 window → 640×400 CSS px viewport.
    //    (Chromium has no public Page.setZoom API; halving the CSS viewport
    //    produces the same layout reflow a 200% browser zoom would.)
    // =====================================================================
    await page.setViewportSize({ width: 640, height: 400 });
    await sleep(500);
    const zoomQueue = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-main'] });
    recordSurfaceAudit(store, 'zoom-200-queue', zoomQueue, { lang: 'en', dir: 'ltr', checkTargets: false, checkOverflow: true });
    store.zoom.queue = { at: '640×400 CSS px (200% zoom equivalent of 1280×800)', ...zoomQueue.overflow };
    await captureShot(page, '16-zoom200-queue-640');

    await page.locator('#v3-menu').click();
    await page.waitForFunction(() => document.querySelector('#v3-app').classList.contains('sidebar-open'), null, { timeout: 10000 }).catch(() => {});
    await sleep(300);
    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => (document.querySelector('#v3-view-title')?.textContent || '').trim() === 'Settings', null, { timeout: 15000 });
    await sleep(500);
    const zoomSettings = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-main'] });
    recordSurfaceAudit(store, 'zoom-200-settings', zoomSettings, { lang: 'en', dir: 'ltr', checkTargets: false, checkOverflow: true });
    store.zoom.settings = { at: '640×400 CSS px (200% zoom equivalent of 1280×800)', ...zoomSettings.overflow };
    await captureShot(page, '17-zoom200-settings-640');

    // Chat at the same 200% zoom equivalent.
    await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await sleep(500);
    const zoomChat = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-main'] });
    recordSurfaceAudit(store, 'zoom-200-chat', zoomChat, { lang: 'en', dir: 'ltr', checkTargets: false, checkOverflow: true });
    store.zoom.chat = { at: '640×400 CSS px (200% zoom equivalent of 1280×800)', ...zoomChat.overflow };
    await captureShot(page, '18-zoom200-chat-640');

    // Back to chat at desktop for the reduced-motion context and help counts.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await sleep(600);

    // =====================================================================
    // 8. prefers-reduced-motion: reduce in a fresh context with the owner
    //    session cookies. CSS media rule + computed transitions/animations.
    // =====================================================================
    const cssText = readFileSync(join(REPO_ROOT, 'apps/local-runtime/src/v3-style.css'), 'utf8');
    const hoverRevealHits = hoverRevealRules(cssText);
    const hoverRefs = (cssText.match(/:hover/g) || []).length;
    store.hoverOnly.staticCss = { file: 'apps/local-runtime/src/v3-style.css', hoverReferences: hoverRefs, hoverRulesThatReveal: hoverRevealHits.length, examples: hoverRevealHits.slice(0, 5) };
    recordCheck(store, 'hover.static-css.no-hover-only-reveal', 'css', hoverRevealHits.length === 0,
      `v3-style.css: ${hoverRefs} :hover references; ${hoverRevealHits.length} :hover rules set display/visibility/opacity`,
      { severity: 'high', category: 'hover-only', selector: 'v3-style.css', title: 'A :hover rule reveals or hides controls by display/visibility/opacity', detail: hoverRevealHits.slice(0, 5).map((h) => `${h.selector} { ${h.body} }`).join(' | '), remedy: 'Do not hide critical actions behind :hover; reveal on :focus-within too or keep them always present in the layout.' });
    const hasReducedMotionMedia = /@media\s*\(prefers-reduced-motion:\s*reduce\)/.test(cssText);
    recordCheck(store, 'reduced-motion.css-media-rule', 'css', hasReducedMotionMedia, 'v3-style.css contains @media (prefers-reduced-motion: reduce)', { severity: 'medium', category: 'reduced-motion', selector: 'v3-style.css', title: 'No prefers-reduced-motion media rule in the main stylesheet', detail: 'v3-style.css lacks @media (prefers-reduced-motion: reduce).', remedy: 'Add a prefers-reduced-motion: reduce block that disables transitions/animations and smooth scrolling.' });
    const normalMotion = await page.evaluate(collectMotionAudit);
    store.reducedMotion.normalContext = { prefersReducedMotion: normalMotion.prefersReducedMotion, transitionCount: normalMotion.transitionCount, animationCount: normalMotion.animationCount };

    rmContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', reducedMotion: 'reduce', storageState: await context.storageState() });
    rmPage = await rmContext.newPage();
    await rmPage.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await rmPage.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await sleep(700);
    const reduced = await rmPage.evaluate(collectMotionAudit);
    store.reducedMotion.reducedContext = {
      prefersReducedMotion: reduced.prefersReducedMotion,
      transitionCount: reduced.transitionCount, transitions: reduced.transitions.slice(0, 8),
      animationCount: reduced.animationCount, animations: reduced.animations.slice(0, 8),
      viewScrollBehavior: reduced.viewScrollBehavior,
      sidebarTransitionDuration: reduced.sidebarTransitionDuration,
      sidebarAnimationName: reduced.sidebarAnimationName,
      mascot: reduced.mascot, heroAnimationCount: reduced.heroAnimationCount,
    };
    recordCheck(store, 'reduced-motion.media-query-active', 'reduced-motion', reduced.prefersReducedMotion === true, `matchMedia(prefers-reduced-motion: reduce)=${reduced.prefersReducedMotion}`, { severity: 'medium', category: 'reduced-motion', selector: 'html', title: 'Reduced-motion emulation did not activate', detail: 'matchMedia returned false in the reduced-motion context.', remedy: 'Ensure the audit context emulates prefers-reduced-motion: reduce.' });
    recordCheck(store, 'reduced-motion.transitions-disabled', 'reduced-motion', reduced.transitionCount === 0, `${reduced.transitionCount} elements still have transition-duration > 0.01s under reduce (normal context: ${normalMotion.transitionCount})`, { severity: 'medium', category: 'reduced-motion', selector: reduced.transitions[0]?.id ? `#${reduced.transitions[0].id}` : (reduced.transitions[0]?.className || 'body'), title: `${reduced.transitionCount} element(s) still animate transitions under prefers-reduced-motion: reduce`, detail: reduced.transitions.slice(0, 8).map((t) => `${t.tag}${t.id ? '#' + t.id : ''}.${String(t.className).slice(0, 40)} ${t.transitionDuration}`).join('; '), remedy: 'Inside @media (prefers-reduced-motion: reduce) set transition: none / animation: none for shell elements; keep the explicit logo-motion "On" opt-in separate.' });
    recordCheck(store, 'reduced-motion.animations-disabled', 'reduced-motion', reduced.animationCount === 0, `${reduced.animationCount} elements still have animation-name != none under reduce (normal context: ${normalMotion.animationCount}); mascot=${JSON.stringify(reduced.mascot)}`, { severity: 'medium', category: 'reduced-motion', selector: 'body', title: `${reduced.animationCount} animation(s) still run under prefers-reduced-motion: reduce`, detail: reduced.animations.slice(0, 8).map((a) => `${a.tag}${a.id ? '#' + a.id : ''} ${a.animationName} ${a.animationDuration} ${a.animationPlayState}`).join('; '), remedy: 'Disable animations under prefers-reduced-motion: reduce; the logo-motion default System path should pause the mascot.' });
    recordCheck(store, 'reduced-motion.scroll-behavior-auto', 'reduced-motion', reduced.viewScrollBehavior === 'auto', `#v3-view scroll-behavior=${reduced.viewScrollBehavior}`, { severity: 'low', category: 'reduced-motion', selector: '#v3-view', title: 'Smooth scrolling remains enabled under reduced motion', detail: `scroll-behavior=${reduced.viewScrollBehavior}`, remedy: 'Set scroll-behavior: auto under prefers-reduced-motion: reduce.' });

    // =====================================================================
    // 9. Help Center modal (arrived after the w326 audit: SW-330/343/351).
    //    Re-open it in real Chromium: dialog semantics, initial focus,
    //    background inert (including a.skip-link), Tab trap, Escape focus
    //    return (header opener, F1 and the footer opener across the 1.8 s
    //    queue poll), home/search/article headings/names/contrast/targets,
    //    and 390×844 reflow.
    // =====================================================================
    const helpBoot = await page.evaluate(() => {
      const host = document.getElementById('v3-help-center');
      return {
        hostExists: Boolean(host), hidden: host ? host.hidden === true : null,
        header: Boolean(document.getElementById('v3-help-open-header')),
        footer: Boolean(document.getElementById('v3-help-open-footer')),
        shortcuts: [...document.querySelectorAll('[data-help-open]')].map((b) => b.getAttribute('aria-keyshortcuts')),
        helpQ: document.querySelectorAll('.help-q').length,
        triggers: document.querySelectorAll('[data-help-trigger]').length,
      };
    });
    store.helpCenter.boot = helpBoot;
    recordCheck(store, 'helpcenter.host-and-openers', 'helpcenter',
      helpBoot.hostExists && helpBoot.hidden === true && helpBoot.header && helpBoot.footer && helpBoot.shortcuts.length >= 2 && helpBoot.shortcuts.every((s) => s === 'F1'),
      `Help Center host=${helpBoot.hostExists} hidden=${helpBoot.hidden}; header opener=${helpBoot.header}; footer opener=${helpBoot.footer}; F1 shortcuts=${JSON.stringify(helpBoot.shortcuts)}; .help-q=${helpBoot.helpQ}; data-help-trigger=${helpBoot.triggers}`,
      { severity: 'high', category: 'help-center', selector: '#v3-help-center', title: 'Help Center host/openers are missing or lack the F1 shortcut label', detail: JSON.stringify(helpBoot), remedy: 'Keep the hidden #v3-help-center host, header/footer openers and aria-keyshortcuts="F1".' });

    await page.locator('#v3-help-open-header').focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
    await sleep(300);
    const hcHome = await page.evaluate(helpCenterSnapshot);
    store.helpCenter.home = hcHome;
    recordCheck(store, 'helpcenter.dialog-semantics', 'helpcenter',
      hcHome.role === 'dialog' && hcHome.ariaModal === 'true' && hcHome.labelExists && Boolean(hcHome.label) && hcHome.labelledby === 'v3-help-title' && hcHome.describedExists,
      `role=${hcHome.role} aria-modal=${hcHome.ariaModal} aria-labelledby=${hcHome.labelledby} label="${hcHome.label}" labelTag=${hcHome.labelTag} aria-describedby=${hcHome.describedby} exists=${hcHome.describedExists}`,
      { severity: 'high', category: 'help-center', selector: '#v3-help-center .help-dialog', title: 'Help Center dialog lacks dialog semantics or an accessible name', detail: JSON.stringify(hcHome), remedy: 'Use role="dialog" aria-modal="true" aria-labelledby="v3-help-title" inside #v3-help-center.' });
    recordCheck(store, 'helpcenter.initial-focus', 'helpcenter', hcHome.activeInDialog === true && hcHome.activeId === 'v3-help-title',
      `initial focus inside Help Center=${hcHome.activeInDialog}; active=#${hcHome.activeId}; ${hcHome.focusables} focusable controls`,
      { severity: 'high', category: 'help-center', selector: '#v3-help-center .help-dialog', title: 'Help Center does not move focus inside on open', detail: `active=${hcHome.activeId || hcHome.activeTag}`, remedy: 'On open focus #v3-help-title (tabindex=-1) inside the dialog.' });
    const helpRootsInert = ['#v3-app', '#v3-bottom', '#v3-modal', '#v3-palette', '#v3-toast'].every((sel) => { const v = hcHome.inert[sel]; return v === null || v.inert === true; });
    recordCheck(store, 'helpcenter.background-inert', 'helpcenter', helpRootsInert,
      `inert roots=${JSON.stringify(['#v3-app', '#v3-bottom', '#v3-modal', '#v3-palette', '#v3-toast'].map((sel) => [sel, hcHome.inert[sel]?.inert ?? null]))}`,
      { severity: 'high', category: 'help-center', selector: '#v3-app', title: 'Help Center leaves an app root focusable while the modal is open', detail: JSON.stringify(hcHome.inert), remedy: 'Inert #v3-app, #v3-bottom, #v3-modal, #v3-palette and #v3-toast while Help Center is open and release on close.' });
    recordCheck(store, 'helpcenter.skip-link-inert', 'helpcenter', hcHome.inert['a.skip-link']?.inert === true && hcHome.outsideFocusableCount === 0,
      `a.skip-link inert=${hcHome.inert['a.skip-link']?.inert}; focusable outside Help Center and not inert=${hcHome.outsideFocusableCount} ${JSON.stringify(hcHome.outsideFocusables)}`,
      { severity: 'low', category: 'help-center', selector: 'a.skip-link', title: 'Help Center leaves the page-level skip link focusable while the modal is open', detail: `inert map=${JSON.stringify(hcHome.inert)}; outside=${JSON.stringify(hcHome.outsideFocusables)}`, remedy: 'Keep a.skip-link inert while Help Center is open. renderSidebarModel() removes the inert attribute on every queue-poll re-render (model.drawer.open is false), so the help-open state must be respected there or re-applied after the render.' });
    recordCheck(store, 'helpcenter.no-overflow', 'helpcenter', hcHome.docScrollWidth <= hcHome.innerWidth + 1,
      `document scrollWidth=${hcHome.docScrollWidth}; innerWidth=${hcHome.innerWidth}`,
      { severity: 'medium', category: 'help-center', selector: '#v3-help-center', title: 'Help Center dialog causes horizontal overflow', detail: `scrollWidth=${hcHome.docScrollWidth} innerWidth=${hcHome.innerWidth}`, remedy: 'Constrain the Help Center dialog to max-width:100% with wrapping content.' });

    const hcHomeAudit = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-help-center'] });
    recordSurfaceAudit(store, 'helpcenter-home', hcHomeAudit, { lang: 'en', dir: 'ltr', checkTargets: false, checkOverflow: true });
    recordCheck(store, 'helpcenter.heading-outline-h1', 'helpcenter', hcHomeAudit.headings[0]?.level === 1 && hcHomeAudit.headings.filter((h) => h.level === 1).length === 1,
      `Help Center visible outline starts at h${hcHomeAudit.headings[0]?.level}: ${hcHomeAudit.headings.slice(0, 8).map((h) => `h${h.level}`).join(' → ')}${hcHomeAudit.headings.length > 8 ? ' → …' : ''}`,
      { severity: 'low', category: 'help-center', selector: '#v3-help-title', title: 'Help Center visible heading outline no longer starts with its h1', detail: headingIssues(hcHomeAudit.headings).map((i) => i.code + ': ' + i.message).join('; '), remedy: 'Keep the dialog title as an <h1 id="v3-help-title"> and group/view headings as <h2>.' });
    recordCheck(store, 'helpcenter-home.touch-targets-24', 'helpcenter', hcHomeAudit.targets.under24.length === 0,
      `${hcHomeAudit.targets.checked} enabled Help Center controls at 1440px; ${hcHomeAudit.targets.under24.length} below 24×24`,
      { severity: 'medium', category: 'touch-target', selector: hcHomeAudit.targets.under24[0]?.selector || '#v3-help-center', title: 'Help Center home has a control below the 24×24 minimum target', detail: JSON.stringify(hcHomeAudit.targets.under24.slice(0, 8)), remedy: 'Give help controls a ≥24×24 hit area (e.g. .help-q width/height/min 24).' });
    await captureShot(page, '19-helpcenter-home-1440');

    // Full Tab cycle inside the dialog — every stop must stay inside #v3-help-center.
    const hcTabs = await tabSweep(page, 160);
    recordTabSweep(store, 'helpcenter', hcTabs, { focusVisibleSeverity: 'medium' });
    recordCheck(store, 'helpcenter.tab-trap-contained', 'helpcenter', hcTabs.length > 0 && hcTabs.every((s) => s.inHelp),
      `${hcTabs.length} unique Tab stops traversed inside Help Center; stops outside=${hcTabs.filter((s) => !s.inHelp).length}`,
      { severity: 'high', category: 'help-center', selector: hcTabs.find((s) => !s.inHelp)?.selector || '#v3-help-center', title: 'Help Center does not contain Tab focus', detail: hcTabs.filter((s) => !s.inHelp).slice(0, 8).map((s) => s.key).join('; '), remedy: 'Wrap Tab/Shift+Tab inside the Help Center dialog focusables.' });
    store.helpCenter.tabTraversal = summarizeTabSweep(hcTabs);

    // Search results — live status count + result-title target sizes (w343 fix).
    await page.locator('#v3-help-search').fill('restore backup');
    await page.waitForSelector('#v3-help-center .help-result-title', { state: 'visible', timeout: 20000 });
    await sleep(250);
    const hcSearchUi = await page.evaluate(() => ({
      results: document.querySelectorAll('#v3-help-center .help-result').length,
      countText: (document.querySelector('#v3-help-center .help-results-count')?.textContent || '').trim(),
      statusRole: document.querySelector('#v3-help-center .help-results-count')?.getAttribute('role') || null,
      titleBoxes: [...document.querySelectorAll('#v3-help-center .help-result-title')].slice(0, 20).map((el) => { const r = el.getBoundingClientRect(); return { width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10 }; }),
    }));
    store.helpCenter.searchUi = hcSearchUi;
    recordCheck(store, 'helpcenter.search-results-and-status', 'helpcenter', hcSearchUi.results > 0 && /results for/i.test(hcSearchUi.countText) && hcSearchUi.statusRole === 'status',
      `search "restore backup": ${hcSearchUi.results} results; count="${hcSearchUi.countText}" role=${hcSearchUi.statusRole}`,
      { severity: 'medium', category: 'help-center', selector: '#v3-help-center .help-results-count', title: 'Help Center search results or live status count are missing', detail: JSON.stringify(hcSearchUi), remedy: 'Render search results with a role=status count that announces the total.' });
    recordCheck(store, 'helpcenter.search-result-targets', 'helpcenter', hcSearchUi.titleBoxes.length > 0 && hcSearchUi.titleBoxes.every((b) => b.width >= 24 && b.height >= 24),
      `${hcSearchUi.titleBoxes.length} .help-result-title controls; ${Math.min(...hcSearchUi.titleBoxes.map((b) => b.height))}–${Math.max(...hcSearchUi.titleBoxes.map((b) => b.height))}px high (w343 measured 22px before the w351 fix)`,
      { severity: 'medium', category: 'touch-target', selector: '.help-result-title', title: 'Help search result title targets are below 24px high again', detail: JSON.stringify(hcSearchUi.titleBoxes.slice(0, 10)), remedy: 'Keep min-height:24px + padding-block:2px on .help-result-title.' });
    const hcSearchAudit = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-help-center'] });
    recordSurfaceAudit(store, 'helpcenter-search', hcSearchAudit, { lang: 'en', dir: 'ltr', checkTargets: false, checkOverflow: true });
    recordCheck(store, 'helpcenter-search.touch-targets-24', 'helpcenter', hcSearchAudit.targets.under24.length === 0,
      `${hcSearchAudit.targets.checked} enabled Help Center search controls at 1440px; ${hcSearchAudit.targets.under24.length} below 24×24`,
      { severity: 'medium', category: 'touch-target', selector: hcSearchAudit.targets.under24[0]?.selector || '#v3-help-center', title: 'Help Center search state has a control below the 24×24 minimum target', detail: JSON.stringify(hcSearchAudit.targets.under24.slice(0, 8)), remedy: 'Give help controls and result titles a ≥24×24 hit area.' });
    await captureShot(page, '20-helpcenter-search-1440');

    // Open the first result → article (dialog h1 → article h2 → section h3).
    await page.locator('#v3-help-center .help-result-title').first().click();
    await page.waitForSelector('#v3-help-center #v3-help-article-title', { state: 'visible', timeout: 20000 });
    await sleep(250);
    const hcArticle = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-help-center'] });
    recordSurfaceAudit(store, 'helpcenter-article', hcArticle, { lang: 'en', dir: 'ltr', checkTargets: false, checkOverflow: true });
    recordCheck(store, 'helpcenter.article-heading-outline', 'helpcenter', headingIssues(hcArticle.headings).length === 0 && hcArticle.headings[0]?.level === 1,
      `article outline starts h${hcArticle.headings[0]?.level}: ${hcArticle.headings.slice(0, 8).map((h) => `h${h.level}`).join(' → ')}${hcArticle.headings.length > 8 ? ' → …' : ''}`,
      { severity: 'low', category: 'help-center', selector: '#v3-help-article-title', title: 'Help Center article heading outline has gaps or loses its h1', detail: headingIssues(hcArticle.headings).map((i) => i.code + ': ' + i.message).join('; '), remedy: 'Keep the dialog h1, the article title h2 and section headings h3 with no level skips.' });
    recordCheck(store, 'helpcenter-article.touch-targets-24', 'helpcenter', hcArticle.targets.under24.length === 0,
      `${hcArticle.targets.checked} enabled Help Center article controls at 1440px; ${hcArticle.targets.under24.length} below 24×24`,
      { severity: 'medium', category: 'touch-target', selector: hcArticle.targets.under24[0]?.selector || '#v3-help-center', title: 'Help Center article has a control below the 24×24 minimum target', detail: JSON.stringify(hcArticle.targets.under24.slice(0, 8)), remedy: 'Give help controls a ≥24×24 hit area.' });
    await captureShot(page, '21-helpcenter-article-1440');

    // Escape closes and returns focus to the exact header opener; inert released.
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);
    const hcAfterHeader = await page.evaluate(() => ({
      hidden: document.getElementById('v3-help-center').hidden === true,
      activeId: document.activeElement?.id || null,
      activeTag: document.activeElement?.tagName?.toLowerCase() || null,
      appInert: document.getElementById('v3-app').inert,
      skipInert: document.querySelector('a.skip-link')?.inert ?? null,
    }));
    store.helpCenter.afterEscapeHeader = hcAfterHeader;
    recordCheck(store, 'helpcenter.escape-closes-and-returns-focus', 'helpcenter', hcAfterHeader.hidden && hcAfterHeader.activeId === 'v3-help-open-header' && hcAfterHeader.appInert === false && hcAfterHeader.skipInert === false,
      `Escape hidden=${hcAfterHeader.hidden}; focus=#${hcAfterHeader.activeId}; app inert=${hcAfterHeader.appInert}; skip-link inert=${hcAfterHeader.skipInert}`,
      { severity: 'high', category: 'help-center', selector: '#v3-help-open-header', title: 'Help Center Escape close does not return focus to its opener or release inert', detail: JSON.stringify(hcAfterHeader), remedy: 'On close hide/clear the host, release background inert and focus the exact opener by stable identity.' });

    // F1 from the composer opens Help Center and Escape returns to #v3-input.
    await page.locator('#v3-input').focus();
    await page.keyboard.press('F1');
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
    await sleep(250);
    const hcF1 = await page.evaluate(helpCenterSnapshot);
    store.helpCenter.f1Open = { open: hcF1.open, activeInDialog: hcF1.activeInDialog, activeId: hcF1.activeId };
    recordCheck(store, 'helpcenter.f1-opens', 'helpcenter', hcF1.open === true && hcF1.activeInDialog === true,
      `F1 from #v3-input opened Help Center=${hcF1.open}; focus moved inside=${hcF1.activeInDialog} (#${hcF1.activeId})`,
      { severity: 'high', category: 'help-center', selector: '#v3-input', title: 'F1 does not open the Help Center from the composer', detail: JSON.stringify(store.helpCenter.f1Open), remedy: 'Handle F1 at document capture level (no modifier) and open Help Center with the active element as opener.' });
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);
    const hcAfterF1 = await page.evaluate(() => ({ activeId: document.activeElement?.id || null, hidden: document.getElementById('v3-help-center').hidden === true }));
    store.helpCenter.afterEscapeF1 = hcAfterF1;
    recordCheck(store, 'helpcenter.f1-escape-returns-focus', 'helpcenter', hcAfterF1.hidden && hcAfterF1.activeId === 'v3-input',
      `Escape after F1: hidden=${hcAfterF1.hidden}; focus=#${hcAfterF1.activeId} (expected #v3-input)`,
      { severity: 'high', category: 'help-center', selector: '#v3-input', title: 'Escape after opening Help Center with F1 does not return focus to the composer', detail: JSON.stringify(hcAfterF1), remedy: 'Record document.activeElement (#v3-input) as the F1 opener and restore it on Escape.' });

    // Footer opener + 2.3 s wait across the 1.8 s queue poll: the w343 finding
    // 005 fix must re-resolve the re-rendered opener and return focus to it.
    await page.locator('#v3-help-open-footer').click();
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
    await sleep(2300);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);
    const hcAfterFooter = await page.evaluate(() => ({ activeId: document.activeElement?.id || null, activeTag: document.activeElement?.tagName?.toLowerCase() || null }));
    store.helpCenter.afterEscapeFooterPostPoll = hcAfterFooter;
    recordCheck(store, 'helpcenter.opener-focus-return-after-poll', 'helpcenter', hcAfterFooter.activeId === 'v3-help-open-footer',
      `after 2.3 s (1.8 s queue poll re-render): Escape focus=${hcAfterFooter.activeId || hcAfterFooter.activeTag} (expected #v3-help-open-footer)`,
      { severity: 'medium', category: 'help-center', selector: '#v3-help-open-footer', title: 'Help Center loses focus return to the footer opener after the queue poll', detail: JSON.stringify(hcAfterFooter), remedy: 'Re-resolve a re-rendered opener by stable identity on close (id / data-help-open / data-help-trigger).' });

    // Mobile 390×844 Help Center: min-24 targets + reflow.
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(400);
    // VVA-F1..F4 topbar fit: at a <=620px header container the header Help
    // opener is display:none (v3-style.css @container rule). The drawer Help
    // Center entry is the mobile opener: open the drawer and click it.
    assert.equal(await page.locator('#v3-help-open-header').isVisible(), false,
      'the header Help opener is hidden at 390 by the Vanthor topbar-fit container query');
    await page.locator('#v3-menu').click();
    await page.waitForFunction(() => document.querySelector('#v3-app').classList.contains('sidebar-open'), null, { timeout: 10000 });
    await page.waitForSelector('#v3-help-open-nav', { state: 'visible', timeout: 10000 });
    await page.locator('#v3-help-open-nav').click();
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
    await sleep(300);
    const hcMobileAudit = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-help-center'] });
    recordSurfaceAudit(store, 'helpcenter-mobile', hcMobileAudit, { lang: 'en', dir: 'ltr', checkTargets: true, checkOverflow: true });
    await captureShot(page, '22-helpcenter-mobile-390');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    // Escape returned focus to the drawer opener; the drawer is still open.
    await page.keyboard.press('Escape');
    await sleep(200);
    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(350);

    // =====================================================================
    // 10. Help hooks — live DOM + current H08 inventory cross-check
    //     (SW-627: 997 / 1039 controls, 95.96%; was 957/995 at SW-614, 937/975 at SW-596, 898/935 at SW-527, 893/931 at SW-494, 888/925 at SW-388 and 0 at w326 base).
    // =====================================================================
    const finalHelp = await page.evaluate(() => ({
      dataHelpIdElements: document.querySelectorAll('[data-help-id]').length,
      helpHookControls: [...document.querySelectorAll('button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="switch"]')].filter((el) => el.getClientRects().length > 0 && el.closest('[data-help-id]')).length,
    }));
    let dataHelpIdSourceOccurrences = 0;
    for (const relative of CLIENT_SOURCE_FILES) {
      const text = readFileSync(join(REPO_ROOT, relative), 'utf8');
      dataHelpIdSourceOccurrences += (text.match(/data-help-id/g) || []).length;
    }
    let w303 = null;
    if (existsSync(join(REPO_ROOT, W303_EVIDENCE_PATH))) {
      try {
        const w303Json = JSON.parse(readFileSync(join(REPO_ROOT, W303_EVIDENCE_PATH), 'utf8'));
        w303 = {
          path: W303_EVIDENCE_PATH,
          totalControls: w303Json.counts?.totalControls ?? null,
          withHelpHook: w303Json.counts?.withHelpHook ?? null,
          missingHelpHooks: w303Json.counts?.missingHelpHooks ?? null,
          helpHookCoveragePercent: w303Json.counts?.helpHookCoveragePercent ?? null,
          surfaces: w303Json.inventory?.surfaceCount ?? null,
          helpCenterNavigation: w303Json.helpUi?.helpCenterNavigation ?? null,
          questionMarkTriggerCount: w303Json.helpUi?.questionMarkTriggerCount ?? null,
        };
      } catch { w303 = { path: W303_EVIDENCE_PATH, parseError: true }; }
    }
    const surfaceHookTotals = Object.entries(store.surfaces).map(([surface, s]) => ({ surface, controls: s.help.interactiveCount, withHelpHook: s.help.withHelpHook, dataHelpIdElements: s.help.dataHelpIdElements }));
    const appSurfaces = surfaceHookTotals.filter((s) => !s.surface.startsWith('helpcenter'));
    const appSurfaceTotals = {
      surfaces: appSurfaces.length,
      controls: appSurfaces.reduce((n, s) => n + s.controls, 0),
      withHelpHook: appSurfaces.reduce((n, s) => n + s.withHelpHook, 0),
      surfacesWithAnyHelpHook: appSurfaces.filter((s) => s.withHelpHook > 0).length,
    };
    const appSurfacesAllHooked = appSurfaces.every((s) => s.withHelpHook > 0);
    evidence.helpHooks = {
      finalDomDataHelpIdElements: finalHelp.dataHelpIdElements,
      finalDomHelpHookControls: finalHelp.helpHookControls,
      perSurfaceDataHelpIdCounts: Object.fromEntries(Object.entries(store.surfaces).map(([k, v]) => [k, v.help])),
      auditedSurfaceTotals: appSurfaceTotals,
      dataHelpIdSourceOccurrences,
      sourceFiles: CLIENT_SOURCE_FILES,
      w303CrossCheck: w303,
      note: 'Live counts cover only the surfaces this audit visits (and count control elements with a hooked ancestor); the full-app H08 inventory is the 997/1039 denominator (SW-627 refresh: PWR panel hooks, plus the documented ±2 fixture plugin-health variance). Hooks are injected at runtime from spec tables, so the literal data-help-id source occurrences (12) undercount rendered coverage.',
    };
    recordCheck(store, 'help-hooks.dom-present', 'help-hooks',
      finalHelp.dataHelpIdElements > 0 && finalHelp.helpHookControls > 0 && appSurfacesAllHooked && appSurfaceTotals.surfacesWithAnyHelpHook === appSurfaceTotals.surfaces,
      `final DOM: ${finalHelp.dataHelpIdElements} data-help-id elements / ${finalHelp.helpHookControls} hooked controls; every audited app surface has ≥1 hook (${appSurfaceTotals.surfacesWithAnyHelpHook}/${appSurfaceTotals.surfaces}; ${appSurfaceTotals.withHelpHook}/${appSurfaceTotals.controls} surfaced control instances)`,
      { severity: 'medium', category: 'help-hooks', selector: 'body', title: 'Rendered UI exposes no help hooks', detail: `Final DOM data-help-id=${finalHelp.dataHelpIdElements}; hooked controls=${finalHelp.helpHookControls}; per-surface=${JSON.stringify(surfaceHookTotals)}`, remedy: 'Wire stable data-help-id attributes to the primary controls/settings/dialogs (H04/H08).' });
    recordCheck(store, 'help-hooks.cross-check-w303', 'help-hooks',
      w303 !== null && w303.totalControls === 1039 && w303.withHelpHook === 997 && w303.missingHelpHooks === 42 && w303.helpHookCoveragePercent === 95.96,
      `current H08 inventory: withHelpHook=${w303?.withHelpHook} of ${w303?.totalControls} rendered controls (${w303?.helpHookCoveragePercent}%), missing=${w303?.missingHelpHooks}, surfaces=${w303?.surfaces}; source data-help-id occurrences=${dataHelpIdSourceOccurrences}`,
      { severity: 'low', category: 'help-hooks', selector: 'body', title: 'Help-hook count does not match the current 997/1039 H08 inventory', detail: `inventory=${JSON.stringify(w303)}; own live totals=${JSON.stringify(appSurfaceTotals)}`, remedy: 'Re-run the H08 help-hook inventory and update the recorded baseline.' });

    // Stop-control ledger UI presence (scope statement). At the w371 audit the
    // P0-09 ledger was API-only; since w368/w384 the owner Stop Control section
    // exists in v3-client.js. Its rendered section is audited by the separate
    // w384 test (v10-stop-control-ui-a11y.test.js), NOT in this file. This
    // probe only records presence and points at that dedicated evidence; it
    // does not claim Stop Control coverage.
    const stopClientText = readFileSync(join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js'), 'utf8');
    const STOP_UI_AUDIT_TEST = 'apps/local-runtime/test/v10-stop-control-ui-a11y.test.js';
    const STOP_UI_AUDIT_EVIDENCE = 'reports/evidence/v10-h05-stop-and-ui-a11y-refresh-2026-12-23.json';
    let stopUiSeparateAudit = {
      testFile: STOP_UI_AUDIT_TEST,
      testFileExists: existsSync(join(REPO_ROOT, STOP_UI_AUDIT_TEST)),
      evidencePath: STOP_UI_AUDIT_EVIDENCE,
      evidenceExists: existsSync(join(REPO_ROOT, STOP_UI_AUDIT_EVIDENCE)),
      coverageClaimedByThisFile: false,
    };
    if (stopUiSeparateAudit.evidenceExists) {
      try {
        const stopAuditContainer = JSON.parse(readFileSync(join(REPO_ROOT, STOP_UI_AUDIT_EVIDENCE), 'utf8'));
        // The refresh report is one container holding stopControlAudit + fullA11yAudit.
        const stopAuditJson = stopAuditContainer.stopControlAudit || stopAuditContainer;
        stopUiSeparateAudit = {
          ...stopUiSeparateAudit,
          id: stopAuditJson.id ?? null,
          task: stopAuditJson.task ?? null,
          worker: stopAuditJson.worker ?? null,
          baseCommit: stopAuditJson.baseCommit ?? null,
          summary: stopAuditJson.summary ?? null,
          checks: stopAuditJson.summary?.checks ?? null,
          passed: stopAuditJson.summary?.passed ?? null,
          failed: stopAuditJson.summary?.failed ?? null,
          contractChecks: stopAuditJson.summary?.contractChecks ?? null,
          contractFailed: stopAuditJson.summary?.contractFailed ?? null,
          findings: stopAuditJson.summary?.findings ?? null,
          findingsBySeverity: stopAuditJson.summary?.findingsBySeverity ?? null,
        };
      } catch { stopUiSeparateAudit = { ...stopUiSeparateAudit, parseError: true }; }
    }
    const stopControlUi = {
      uiPresent: false,
      clientStopControlRouteReferences: (stopClientText.match(/\/api\/v1\/v7\/stop-control/g) || []).length,
      clientStopControlIdentifiers: (stopClientText.match(/stop-control|stopControl/g) || []).length,
      domMarkers: await page.evaluate(() => document.querySelectorAll('[data-stop-control], [data-v7-stop-control], [data-stop-barrier], [data-stop-control-id]').length),
      runtimeRoutes: ['POST /api/v1/v7/stop-control/{request,ack,outcome,effect,reconcile,sweep,preview-resume,resume}', 'GET /api/v1/v7/stop-control/status'],
      separateAudit: stopUiSeparateAudit,
      note: 'The V7.1 P0-09 Stop Control UI is present in v3-client.js (lazily rendered under Settings → V7 Controls). This file does NOT audit that section: its dedicated independent audit is apps/local-runtime/test/v10-stop-control-ui-a11y.test.js, refreshed by w405 (SW-405 / H05) after the w388 fixes — 140 checks, 140 pass, 0 fail, 31/31 contract, 1 low finding (44px advisory), stored as stopControlAudit in this refresh report. The existing emergency dialog and chat cancel affordance remain in the audited set here.',
    };
    stopControlUi.uiPresent = stopControlUi.clientStopControlRouteReferences > 0 && stopControlUi.clientStopControlIdentifiers > 0;
    evidence.stopControl = stopControlUi;
    const stopUiSeparateAuditMatches = stopUiSeparateAudit.testFileExists === true && stopUiSeparateAudit.evidenceExists === true
      && stopUiSeparateAudit.id === 'v10-stop-control-ui-a11y-refresh-2026-12-23'
      && stopUiSeparateAudit.worker === 'w405-a11y-refresh'
      && stopUiSeparateAudit.checks === 140 && stopUiSeparateAudit.passed === 140 && stopUiSeparateAudit.failed === 0
      && stopUiSeparateAudit.contractChecks === 31 && stopUiSeparateAudit.contractFailed === 0
      && stopUiSeparateAudit.findings === 1 && stopUiSeparateAudit.findingsBySeverity?.low === 1;
    recordCheck(store, 'stop-control.ui-scope', 'stop-control', stopControlUi.uiPresent && stopUiSeparateAuditMatches,
      `stop-control UI present in v3-client.js (${stopControlUi.clientStopControlRouteReferences} /api/v1/v7/stop-control references, ${stopControlUi.clientStopControlIdentifiers} identifiers, ${stopControlUi.domMarkers} lazy DOM markers at rest); NOT audited by this file — separate w405 refresh of the w384 audit: test=${STOP_UI_AUDIT_TEST} exists=${stopUiSeparateAudit.testFileExists}, evidence exists=${stopUiSeparateAudit.evidenceExists}, checks=${stopUiSeparateAudit.checks}, pass=${stopUiSeparateAudit.passed}, fail=${stopUiSeparateAudit.failed}, contract=${stopUiSeparateAudit.contractChecks}/${stopUiSeparateAudit.contractFailed}, findings=${stopUiSeparateAudit.findings} (${JSON.stringify(stopUiSeparateAudit.findingsBySeverity)})`,
      { severity: 'medium', category: 'scope', selector: 'body', title: 'Stop-control ledger UI is present but its dedicated a11y audit evidence is missing or does not match the recorded w405 refresh state', detail: JSON.stringify(stopControlUi), remedy: 'Keep the separate Stop Control audit (apps/local-runtime/test/v10-stop-control-ui-a11y.test.js + its stopControlAudit evidence in the refresh report) in sync with the UI and re-run it when the section changes; this file does not claim Stop Control coverage.' });

    // =====================================================================
    // 11. Negative control: mutate the live DOM with deliberately
    //     inaccessible fixtures and prove the same checker flags them.
    // =====================================================================
    const baselineAudit = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-main', '#v3-sidebar'] });
    await page.evaluate(() => {
      const host = document.createElement('div');
      host.id = 'w326-negative-control-host';
      host.style.cssText = 'position:relative;margin:8px 0;';
      host.innerHTML = [
        '<button id="w326-neg-nameless" type="button" style="width:40px;height:40px;padding:0;" aria-hidden="true"></button>',
        '<p id="w326-neg-contrast" style="color:#aaaaaa;background:#ffffff;font-size:14px;margin:4px 0;">synthetic low contrast sample text</p>',
        '<button id="w326-neg-tiny" type="button" aria-label="Synthetic tiny target" style="width:16px;height:16px;padding:0;">x</button>',
        '<h4 id="w326-neg-heading">Synthetic heading level jump</h4>',
      ].join('');
      document.querySelector('#v3-view').appendChild(host);
      const nameless = document.getElementById('w326-neg-nameless');
      nameless.removeAttribute('aria-hidden');
      nameless.textContent = '';
    });
    const mutatedAudit = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-main', '#v3-sidebar'] });
    const mutatedHeadingIssues = headingIssues(mutatedAudit.headings);
    const checks = {
      namelessDetected: mutatedAudit.nameless.some((n) => n.selector.includes('w326-neg-nameless')) && mutatedAudit.nameless.length > baselineAudit.nameless.length,
      contrastDetected: mutatedAudit.contrast.failures.some((f) => f.selector.includes('w326-neg-contrast')) && mutatedAudit.contrast.failureCount > baselineAudit.contrast.failureCount,
      tinyTargetDetected: mutatedAudit.targets.under24.some((t) => t.selector.includes('w326-neg-tiny')) && mutatedAudit.targets.under24.length > baselineAudit.targets.under24.length,
      headingSkipDetected: mutatedHeadingIssues.some((i) => i.selector && i.selector.includes('w326-neg-heading')) && mutatedHeadingIssues.length > headingIssues(baselineAudit.headings).length,
    };
    await page.evaluate(() => { const n = document.getElementById('w326-negative-control-host'); if (n) n.remove(); });
    await sleep(200);
    const restoredAudit = await page.evaluate(collectPageAudit, { contrastRoots: ['#v3-main', '#v3-sidebar'] });
    const restored = {
      nameless: restoredAudit.nameless.length === baselineAudit.nameless.length,
      contrast: restoredAudit.contrast.failureCount === baselineAudit.contrast.failureCount,
      tinyTargets: restoredAudit.targets.under24.length === baselineAudit.targets.under24.length,
      headings: headingIssues(restoredAudit.headings).length === headingIssues(baselineAudit.headings).length,
    };
    const restoredCounts = {
      nameless: restoredAudit.nameless.length,
      contrastFailures: restoredAudit.contrast.failureCount,
      under24: restoredAudit.targets.under24.length,
      headingIssues: headingIssues(restoredAudit.headings).length,
    };
    evidence.negativeControl = {
      description: 'Live in-page DOM mutation adds a nameless 40×40 button, a #aaa-on-#fff 14px paragraph, a 16×16 aria-labelled button and an h4 after the chat h2; the same checker must flag all four. The host node is then removed and counts must return to baseline.',
      attribute: 'checker sensitivity only — the synthetic fixture is NOT part of the product UI',
      baseline: { nameless: baselineAudit.nameless.length, contrastFailures: baselineAudit.contrast.failureCount, under24: baselineAudit.targets.under24.length, headingIssues: headingIssues(baselineAudit.headings).length },
      mutated: { nameless: mutatedAudit.nameless.length, contrastFailures: mutatedAudit.contrast.failureCount, under24: mutatedAudit.targets.under24.length, headingIssues: mutatedHeadingIssues.length },
      restored,
      restoredCounts,
      detected: checks,
    };
    recordCheck(store, 'negative-control.nameless-detected', 'negative-control', checks.namelessDetected, `baseline nameless=${baselineAudit.nameless.length}, mutated=${mutatedAudit.nameless.length}`, { severity: 'high', category: 'audit-validity', selector: '#w326-neg-nameless', title: 'Negative control: nameless-button injection was not detected', detail: 'The checker did not flag the synthetic nameless button.', remedy: 'Audit harness defect — fix the accessible-name check before trusting the audit.' });
    recordCheck(store, 'negative-control.contrast-detected', 'negative-control', checks.contrastDetected, `baseline contrast failures=${baselineAudit.contrast.failureCount}, mutated=${mutatedAudit.contrast.failureCount}`, { severity: 'high', category: 'audit-validity', selector: '#w326-neg-contrast', title: 'Negative control: low-contrast injection was not detected', detail: 'The checker did not flag the synthetic low-contrast paragraph.', remedy: 'Audit harness defect — fix the contrast sampler before trusting the audit.' });
    recordCheck(store, 'negative-control.tiny-target-detected', 'negative-control', checks.tinyTargetDetected, `baseline under24=${baselineAudit.targets.under24.length}, mutated=${mutatedAudit.targets.under24.length}`, { severity: 'high', category: 'audit-validity', selector: '#w326-neg-tiny', title: 'Negative control: tiny-target injection was not detected', detail: 'The checker did not flag the synthetic 16×16 button.', remedy: 'Audit harness defect — fix the target-size check before trusting the audit.' });
    recordCheck(store, 'negative-control.heading-skip-detected', 'negative-control', checks.headingSkipDetected, `baseline heading issues=${headingIssues(baselineAudit.headings).length}, mutated=${mutatedHeadingIssues.length}`, { severity: 'high', category: 'audit-validity', selector: '#w326-neg-heading', title: 'Negative control: heading-skip injection was not detected', detail: 'The checker did not flag the synthetic h4 after h2.', remedy: 'Audit harness defect — fix the heading-order check before trusting the audit.' });
    recordCheck(store, 'negative-control.restored', 'negative-control', restored.nameless && restored.contrast && restored.tinyTargets && restored.headings, `after removing the fixture host: baseline counts restored=${JSON.stringify(restored)}`, { severity: 'low', category: 'audit-validity', selector: '#w326-negative-control-host', title: 'Negative control cleanup did not restore baseline counts', detail: JSON.stringify(restored), remedy: 'Remove the synthetic fixture host from #v3-view.' });

    // --- Seeded fixture unchanged: dialogs were never confirmed.
    const goalAfter = runtime.db.prepare('SELECT state FROM goals WHERE id = ?').get(seeded.goalId);
    const promptAfter = runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(seeded.promptId);
    evidence.checks.push({ id: 'fixture.unchanged-after-dialogs', surface: 'fixture', status: (goalAfter?.state === 'active' && promptAfter?.status === 'queued') ? 'pass' : 'fail', detail: `goal state=${goalAfter?.state}; prompt status=${promptAfter?.status} (no dialog confirm clicked)` });
    assert.equal(goalAfter?.state, 'active', 'goal stayed active — no consequential dialog was confirmed');
    assert.equal(promptAfter?.status, 'queued', 'queued prompt stayed queued — no destructive action was confirmed');

    assert.deepEqual(evidence.diagnostics.pageErrors, [], `no uncaught page errors: ${JSON.stringify(evidence.diagnostics.pageErrors)}`);

    // =====================================================================
    // Finalize evidence: checks/findings/summary.
    // =====================================================================
    evidence.checks = store.checks;
    evidence.findings = store.findings;
    evidence.dialogs = store.dialogs;
    evidence.tabTraversal = store.tabTraversal;
    evidence.narrowMobile = store.narrowMobile;
    evidence.zoom = store.zoom;
    evidence.rtl = store.rtl;
    evidence.hoverOnly = store.hoverOnly;
    evidence.reducedMotion = store.reducedMotion;
    evidence.contrast = { ...evidence.contrast, ...store.contrast };
    evidence.surfaces = store.surfaces;
    evidence.helpCenter = store.helpCenter;
    evidence.targetFixMeasures = store.targetFixMeasures;
    const bySeverity = {};
    for (const f of store.findings) bySeverity[f.severity] = (bySeverity[f.severity] || 0) + 1;
    evidence.summary = {
      checksTotal: store.checks.length,
      checksPassed: store.checks.filter((c) => c.status === 'pass').length,
      checksFailed: store.checks.filter((c) => c.status === 'fail').length,
      findingsTotal: store.findings.length,
      findingsBySeverity: bySeverity,
      verifiedAreas: [...new Set(store.checks.filter((c) => c.status === 'pass').map((c) => c.surface))],
      failedAreas: [...new Set(store.checks.filter((c) => c.status === 'fail').map((c) => c.surface))],
      verdict: store.findings.length === 0 ? 'PASS' : 'FINDINGS',
      statement: 'Automated Chromium DOM/keyboard/style evidence only — NOT a screen-reader certification and NOT a WCAG conformance claim.',
    };
    evidence.screenshots = screenshots.slice();
    evidence.diagnostics.expected = evidence.diagnostics.httpErrors.filter((e) => e.includes('/api/v1/updates/status')).length
      ? [{ status: 503, path: '/api/v1/updates/status', reason: 'no SHALL_UPDATE_ROOT in the isolated temp profile — honest unavailable update status' }]
      : [];
    evidence.diagnostics.unexpectedHttpErrors = evidence.diagnostics.httpErrors.filter((e) => !e.includes('/api/v1/updates/status'));

    evidence.limits = [
      'Automated DOM/computed-style/real-keyboard evidence in headless Chromium only — no VoiceOver/NVDA/screen-reader speech-order test, no native WKWebView, no physical phone and no real OS pointer/keyboard pass. Not a WCAG conformance certification.',
      'Accessible names are a DOM approximation (aria-label → aria-labelledby → label → text → title → placeholder); this is not the full W3C AccName computation and does not test the browser accessibility tree snapshot/announcements.',
      'Contrast samples cover visible direct text nodes inside #v3-main/#v3-sidebar/#v3-header with alpha-composited computed backgrounds; images, gradients, canvas/SVG text, non-text UI contrast (borders/icons) and focus-ring contrast are NOT covered.',
      '200% zoom is emulated by halving the CSS viewport (1280×800 → 640×400 CSS px) because Chromium exposes no page-zoom API; it exercises the same layout reflow as browser zoom but does not test OS text scaling or pinch zoom.',
      'Touch targets are measured at 390×844 only; WCAG 2.2 AA 24×24 pass/fail uses the minimum, 44×44 is an advisory mobile recommendation. Inline text links and disabled controls are exempted from the 24px failures.',
      'Reduced-motion checks use an emulated prefers-reduced-motion: reduce context and computed transition/animation durations; paused JS-driven animations are sampled only for the logo-motion elements.',
      'Only the key surfaces listed in scope were audited (signed-out landing, Chat, Settings, Queue view, composer queue tray, 3 modal dialogs, Help Center home/search/article). Other views (Goals, Backlog, Plugins, etc.), other dialogs and other seeds are NOT claimed covered.',
      'The seeded fixture is synthetic (one project, one active goal, one queued prompt via the signed-in owner session); the scheduler is off in the temp runtime, so the prompt stays queued. No real account, credential, project or model was used and no external service was contacted.',
      'The help-hook cross-check reads the current H08 inventory evidence (997/1039 rendered controls, 95.96%, 79 surfaces; SW-627 refresh after the PWR panel hooks); that is the full-app denominator. Live counts here cover only the audited surfaces and count controls with a hooked ancestor; the 12 literal data-help-id source occurrences undercount the runtime-injected hooks.',
      'Help Center is audited in the theme active at that point of the run at 1440×900 and 390×844 (home/search/article); the Help Center dark and Arabic RTL states are covered by the w343 Help Center audit evidence, not re-sampled here.',
      'The V7.1 P0-09 Stop Control UI exists (v3-client.js, lazily rendered under Settings → V7 Controls) but is NOT audited by this file; its dedicated independent w405 refresh of the w384 audit (apps/local-runtime/test/v10-stop-control-ui-a11y.test.js, stopControlAudit in the same refresh report) reports 140 checks / 140 pass / 0 fail, 31/31 contract, 1 low finding (44px advisory). This audit only records presence/reference in stop-control.ui-scope. The existing emergency dialog and chat cancel affordance remain in the audit set.',
      'Target-size checks measure the rendered box only (>=24px passes); they do not by themselves prove the control is inside its container/above covering controls. The additive chat-mobile.goal-button-within-composer check that recorded the w392 390px overflow/overlap of #v3-goal-button now passes after w388 wrapped the composer row and let the button shrink (>=24px) — the check is unchanged in threshold.',
      'SW-405 refresh after w388 merged at c26b6182: no product source was edited. This full-page audit and the refreshed w384 Stop Control audit are stored as fullA11yAudit / stopControlAudit in reports/evidence/v10-h05-stop-and-ui-a11y-refresh-2026-12-23.json; the pin above detects drift in either audit summary.',
      'Touch-target pass/fail uses 24×24 CSS px (WCAG 2.2 AA minimum); the 44×44 mobile recommendation is advisory only and the WCAG 2.5.8 spacing exception is not evaluated.',
      'Arabic localization is partial by design at this commit; the RTL audit checks document/sidebar direction, layout overflow and heading levels, not translation completeness.',
      'A synthetic inaccessible fixture is injected via DOM mutation only for the checker negative control and is removed before the run ends.',
    ];
    evidence.tests = {
      file: 'apps/local-runtime/test/v10-h05-accessibility-audit.test.js',
      optIn: RUN_LIVE,
      defaultRun: 'pure checker negative control runs; live Chromium audit is skipped unless SHALL_V10_H05_ACCESSIBILITY_AUDIT=1',
      thisRun: 'live Chromium audit (SHALL_V10_H05_ACCESSIBILITY_AUDIT=1)',
    };
    evidence.ok = true;
  } catch (error) {
    evidence.error = { message: String((error && error.message) || error).slice(0, 3000), stack: String((error && error.stack) || '').slice(0, 5000) };
    throw error;
  } finally {
    try { if (rmPage && !rmPage.isClosed()) await rmPage.close(); } catch { /* best effort */ }
    try { if (rmContext) await rmContext.close(); } catch { /* best effort */ }
    try { if (page && !page.isClosed()) await page.close(); } catch { /* best effort */ }
    try { if (context) await context.close(); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((resolveClose) => server.close(resolveClose)); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') idp.close(); } catch { /* best effort */ }
    try { if (runtime && runtime.db && typeof runtime.db.close === 'function') runtime.db.close(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }

    evidence.finishedAt = new Date().toISOString();
    evidence.screenshots = screenshots.slice();
    evidence.tests = evidence.tests || {};
    evidence.tests.file = 'apps/local-runtime/test/v10-h05-accessibility-audit.test.js';
    evidence.tests.thisRun = RUN_LIVE ? 'live Chromium audit' : 'default (skipped)';
    evidence.checks = store.checks;
    evidence.findings = store.findings;
    evidence.dialogs = store.dialogs;
    evidence.tabTraversal = store.tabTraversal;
    evidence.narrowMobile = store.narrowMobile;
    evidence.zoom = store.zoom;
    evidence.rtl = store.rtl;
    evidence.hoverOnly = store.hoverOnly;
    evidence.reducedMotion = store.reducedMotion;
    evidence.surfaces = store.surfaces;
    evidence.helpCenter = store.helpCenter;
    evidence.targetFixMeasures = store.targetFixMeasures;
    if (store.surfaces.landing) {
      evidence.contrast = evidence.contrast || {};
      if (!evidence.contrast.landing) evidence.contrast.landing = { checked: store.surfaces.landing.contrast.checked, failures: store.surfaces.landing.contrast.failureCount };
    }
    // One refresh report holds both audits (stopControlAudit + fullA11yAudit).
    // Preserve the Stop Control audit already written into the container.
    let container = null;
    try {
      const existing = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'));
      if (existing && existing.kind === REFRESH_CONTAINER.kind) container = existing;
    } catch { /* no container yet */ }
    if (!container) container = { ...REFRESH_CONTAINER, writtenAt: new Date().toISOString(), stopControlAudit: null, fullA11yAudit: null };
    container.fullA11yAudit = evidence;
    let serialized = JSON.stringify(container, null, 2);
    for (const secret of secrets) {
      if (secret && serialized.includes(secret)) serialized = serialized.split(secret).join('[redacted-test-only-secret]');
    }
    if (ownerSessionCookie && serialized.includes(ownerSessionCookie)) serialized = serialized.split(ownerSessionCookie).join('[redacted-session-cookie]');
    mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${serialized}\n`);
    for (const [key, value] of savedShallEnv) process.env[key] = value;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_') && !savedShallEnv.has(key)) delete process.env[key];
    t.diagnostic(`evidence: ${EVIDENCE_PATH}`);
    t.diagnostic(`findings: ${store.findings.length} · checks: ${store.checks.length}`);
  }

  // The audit succeeds when it ran to completion and its own negative control
  // detected every injected inaccessible fixture. Real UI findings are
  // REPORTED in the evidence, not asserted away.
  assert.equal(evidence.negativeControl?.detected?.namelessDetected, true, 'negative control must detect the synthetic nameless button');
  assert.equal(evidence.negativeControl?.detected?.contrastDetected, true, 'negative control must detect the synthetic low-contrast text');
  assert.equal(evidence.negativeControl?.detected?.tinyTargetDetected, true, 'negative control must detect the synthetic tiny target');
  assert.equal(evidence.negativeControl?.detected?.headingSkipDetected, true, 'negative control must detect the synthetic heading skip');
  assert.equal(evidence.negativeControl?.restored?.nameless, true, 'negative control fixture must be removed after the check');
});
