// V10 Stop Control independent accessibility audit (SW-384 / H05 / H04).
//
// INDEPENDENT AUDIT ONLY — this file does not edit or fix product source. It is
// a NEW opt-in real-Chromium audit for the V7.1 P0-09 on-demand Stop Control UI
// that was built by w368 (docs/implementation/workstreams/v7-p009-stop-control-ui.md).
//
// Default run (no env):
//   node --test apps/local-runtime/test/v10-stop-control-ui-a11y.test.js
//   -> the pure checker negative control runs; the live audit is SKIPPED.
//
// Opt-in live run (real headless Chromium, in-memory SQLite through all
// migrations, temp dataDir, dynamic loopback port, loopback test IdP, synthetic
// gated in-process prompt worker; synthetic owner data only):
//
//   SHALL_V10_STOP_UI_A11Y=1 \
//   SHALL_V10_STOP_UI_A11Y_EVIDENCE=reports/evidence/v10-h05-stop-and-ui-a11y-refresh-2026-12-23.json \
//   SHALL_V10_STOP_UI_A11Y_SCREENSHOT_DIR=__NONE__ \
//   node --test --test-reporter=spec apps/local-runtime/test/v10-stop-control-ui-a11y.test.js
//
// Optional env:
//   SHALL_PLAYWRIGHT_CORE_PATH=/path/to/node_modules/playwright-core
//   SHALL_V10_STOP_UI_A11Y_EVIDENCE=/tmp/out.json         (override output path)
//   SHALL_V10_STOP_UI_A11Y_SCREENSHOT_DIR=__NONE__         (disables screenshots)
//
// SW-405 refresh: after w388 the same audit is re-run read-only against the
// fixed source. Its evidence is written into the shared refresh container
// reports/evidence/v10-h05-stop-and-ui-a11y-refresh-2026-12-23.json under
// `stopControlAudit` (the full-page audit lives under `fullA11yAudit`).
//
// Scope: Stop Control inside Settings -> V7 Controls (owner only, on demand):
// on-demand zero-request read, accessible names/roles/labels/landmarks/headings,
// 390x844 targets (>=24px WCAG 2.2 AA), light/dark contrast, keyboard Tab
// order/focus visibility, emergency + resume step-up dialogs (role, aria-modal,
// accessible name, focus trap, safe default focus, Exact opener focus return on
// Escape), reauth fields (labels, no prefill), real server 400/409/503 paths
// (role=alert + focus/visibility), blocked-resume explanation, no optimistic
// Stopped, 15 s V7 poll repaint preserving draft/scroll/focus, Arabic RTL,
// Help `?` read-only (no stop action), and an injected nameless-button negative
// control. Every finding is reported with severity/selector and remedy.
//
// Automated DOM/computed-style/keyboard evidence only. NOT a screen-reader
// (VoiceOver/NVDA) certification and NOT a WCAG conformance claim.
//
// Honesty notes about fixtures:
//   * 400 = real server response (250-char scope id -> stop/invalid-scope).
//   * 409 = real server response (repeat reconcile -> stop/effect-already-reconciled).
//   * 503 = real server response after tampering the temp SQLite state row
//     (stop_control/state_corrupt) and restoring it afterwards.
//   * One extra 409 `stop/reauthorization-stale` inside the still-open resume
//     dialog is delivered by Playwright route.fulfill with the runtime's error
//     envelope, and is labelled "emulatedResponse: true" in the evidence. It
//     exists to prove the UI's reaction to a refused step-up confirmation.
//   * The prompt worker is a synthetic gated promise (no child process, no pid,
//     no kill). A cooperative abort marks the whole run abortable but the promise
//     is only resolved by the test, so the truthful intermediate state
//     ("stopping", stopped=false) can be audited before Stopped is ever shown.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const RUN_LIVE = process.env.SHALL_V10_STOP_UI_A11Y === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const EVIDENCE_RAW = process.env.SHALL_V10_STOP_UI_A11Y_EVIDENCE || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V10_STOP_UI_A11Y_SCREENSHOT_DIR || '';
const DEFAULT_EVIDENCE_PATH = join(REPO_ROOT, 'reports/evidence/v10-h05-stop-and-ui-a11y-refresh-2026-12-23.json');
const EVIDENCE_PATH = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : DEFAULT_EVIDENCE_PATH;
const SCREENSHOT_DIR = SCREENSHOT_DIR_RAW === '__NONE__' ? '' : (SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : join(REPO_ROOT, 'reports/screenshots'));
const STOP_SELECTOR = '[data-v7-section="stop-control"]';
const SCREENSHOT_PREFIX = 'v10-stop-a11y-refresh-';
const OPT_IN = 'SHALL_V10_STOP_UI_A11Y=1';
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
  const attempts = [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next candidate */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP_LIVE = !RUN_LIVE
  ? `opt-in V10 Stop Control a11y audit: set ${OPT_IN} (and SHALL_PLAYWRIGHT_CORE_PATH if needed)`
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w384stopa11y.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w384-stop-a11y-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'W384 Stop Control A11y Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w384-stop-a11y-owner', email: 'w384-stop-a11y-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w384-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w384-stop-a11y-second', email: 'w384-stop-a11y-second@example.invalid',
  email_verified: true, name: 'W384 Stop Control A11y Second', picture: 'https://example.invalid/w384-second.png',
});
const OWNER_EMAIL = 'w384-stop-a11y-owner@shall.test';

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}
async function settleNetwork(target, timeout = 3000) {
  try { await target.waitForLoadState('networkidle', { timeout }); } catch { /* bounded best effort */ }
}
async function waitFor(fn, { tries = 1800, delay = 20, label = 'condition' } = {}) {
  let last = null;
  for (let i = 0; i < tries; i += 1) {
    try { last = await fn(); if (last) return last; } catch (error) { last = error; }
    await sleep(delay);
  }
  throw new Error(`timed out waiting for ${label}: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}

// ---------------------------------------------------------------------------
// Pure checker helpers. Also exercised by the always-on negative control.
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

/** Visible heading outline issues: h1 first, exactly one h1, no level jump > 1. */
function headingIssues(headings) {
  const issues = [];
  if (!Array.isArray(headings) || headings.length === 0) return [{ code: 'no-headings', message: 'no visible headings' }];
  const h1s = headings.filter((h) => h.level === 1);
  if (h1s.length !== 1) issues.push({ code: 'h1-count', message: `expected exactly one h1, found ${h1s.length}` });
  if (headings[0].level !== 1) issues.push({ code: 'first-heading-not-h1', message: `first visible heading is h${headings[0].level}` });
  for (let i = 1; i < headings.length; i += 1) {
    if (headings[i].level > headings[i - 1].level + 1) issues.push({ code: 'heading-level-skip', message: `h${headings[i - 1].level} → h${headings[i].level} before "${String(headings[i].text || '').slice(0, 60)}"` });
  }
  for (const h of headings) if (!String(h.text || '').trim()) issues.push({ code: 'empty-heading', message: `empty h${h.level}`, selector: h.selector || 'body' });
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
  if (stop.outlineStyle && stop.outlineStyle !== 'none' && parseFloat(stop.outlineWidth) >= 2) return true;
  if (stop.outlineStyle === 'auto') return true;
  if (stop.boxShadow && stop.boxShadow !== 'none') return true;
  return false;
}

/** Accessible-name checker used on control snapshots (and on synthetic fixtures). */
function accessibleNameIssues(controls) {
  return (Array.isArray(controls) ? controls : []).filter((c) => !String(c && c.name || '').trim());
}

// ---------------------------------------------------------------------------
// Synthetic gated prompt worker: abort is observed, but resolution is under
// test control (no process, no pid, no kill). This makes the real intermediate
// "stopping" state auditable BEFORE the runtime is allowed to report Stopped.
// ---------------------------------------------------------------------------
function createGatedWorker() {
  const calls = [];
  const pending = new Map();
  const aborts = [];
  const worker = (run, ctx) => {
    calls.push({ id: run.id, attempts: run.attempts });
    return new Promise((resolvePromise) => {
      const entry = { resolve: resolvePromise, aborted: false };
      pending.set(run.id, entry);
      const onAbort = () => {
        const reason = String(ctx.signal?.reason ?? '');
        if (reason === 'shutdown' || reason === 'lease-lost') return;
        entry.aborted = true;
        aborts.push({ id: run.id, reason });
      };
      if (ctx.signal?.aborted) onAbort();
      else ctx.signal?.addEventListener('abort', onAbort, { once: true });
    });
  };
  return {
    worker, calls, pending, aborts,
    releaseCancelled(id) {
      const entry = pending.get(id);
      if (!entry) return false;
      pending.delete(id);
      entry.resolve({ status: 'cancelled', error: 'w384 synthetic cooperative cancel' });
      return true;
    },
  };
}

async function linkOwner(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w384-stop-a11y-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: AUTH_ISSUER, subject, idempotencyKey: `w384-stop-a11y-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w384-stop-a11y-verified-identity' } });
}
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w384_second'; const userId = 'u_w384_second_owner'; const workspaceId = 'w_w384_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W384 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w384-stop-a11y-second@example.invalid', 'W384 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W384 Second Workspace');
  return { userId, workspaceId };
}
function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), raw: line };
  }
  return null;
}
async function nodeSignIn(app, { params = {} } = {}) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(typeof startRes.status, 'number');
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  if (!binding) throw new Error('node start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  if (response.status !== 302) throw new Error(`node IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, { headers: { cookie: `shall_auth_binding=${binding.value}` } });
  if (callbackRes.status !== 302) throw new Error(`node callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  if (!session) throw new Error('node callback must set a session cookie');
  return `shall_web_session=${session.value}`;
}

// ---------------------------------------------------------------------------
// In-page collectors (evaluated inside real Chromium).
// ---------------------------------------------------------------------------

function collectStopAuditInPage(options = {}) {
  const rootSelector = options.rootSelector || '[data-v7-section="stop-control"]';
  const root = document.querySelector(rootSelector);
  if (!root) return { missing: true, rootSelector };
  const vw = window.innerWidth; const vh = window.innerHeight;
  const round = (n) => Math.round(n * 100) / 100;
  const shown = (el) => {
    if (!el || !el.isConnected) return false;
    if (el.closest && el.closest('[hidden]')) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const escSel = (s) => ((window.CSS && CSS.escape) ? CSS.escape(s) : String(s));
  const cssPath = (el) => {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return `#${escSel(el.id)}`;
    const parts = []; let cur = el; let depth = 0;
    while (cur && cur.nodeType === 1 && depth < 4) {
      if (cur.id) { parts.unshift(`#${escSel(cur.id)}`); break; }
      let part = cur.tagName.toLowerCase();
      const cls = [...cur.classList].filter((c) => !/^(is-|has-)/.test(c)).slice(0, 2);
      if (cls.length) part += `.${cls.map(escSel).join('.')}`;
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
  const interactives = [...new Set([...root.querySelectorAll(interactiveSelector)])].filter(shown);
  const controls = interactives.map((el) => {
    const n = accName(el);
    const r = el.getBoundingClientRect();
    return {
      selector: cssPath(el), tag: el.tagName.toLowerCase(), id: el.id || null, type: el.type || null,
      name: n.name.slice(0, 160), nameSource: n.source,
      width: round(r.width), height: round(r.height),
      disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true',
      tabIndex: el.tabIndex, role: el.getAttribute('role') || null,
    };
  });
  const nameless = controls.filter((c) => !c.name).map((c) => ({ selector: c.selector, tag: c.tag, id: c.id, className: null }));
  const placeholderOnly = controls.filter((c) => c.nameSource === 'placeholder').map((c) => ({ selector: c.selector, name: c.name }));

  // --- targets: enabled controls only; checkbox/radio uses its label's union box.
  const targets = { checked: 0, disabledSkipped: 0, under24: [], under44Count: 0, under44: [], effectiveLabelTargets: 0 };
  for (const el of interactives) {
    const disabled = el.disabled === true || el.getAttribute('aria-disabled') === 'true';
    if (disabled) { targets.disabledSkipped += 1; continue; }
    let r = el.getBoundingClientRect();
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
    const w = round(r.width); const h = round(r.height);
    const item = { selector: cssPath(el), tag: el.tagName.toLowerCase(), id: el.id || null, name: (accName(el).name || '').slice(0, 48), width: w, height: h };
    if (w < 24 || h < 24) targets.under24.push(item);
    if (w < 44 || h < 44) { targets.under44Count += 1; if (targets.under44.length < 60) targets.under44.push(item); }
  }

  // --- visible headings in the subtree, and the outline position of its first heading.
  const allVisibleHeadings = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter(shown);
  const rootHeadings = allVisibleHeadings.filter((h) => root.contains(h)).map((h) => ({
    level: Number(h.tagName[1]), text: textOf(h).slice(0, 110), id: h.id || null, selector: cssPath(h),
  }));
  const firstRootHeadingIndex = allVisibleHeadings.findIndex((h) => root.contains(h));
  const previousHeadings = firstRootHeadingIndex > 0 ? allVisibleHeadings.slice(Math.max(0, firstRootHeadingIndex - 2), firstRootHeadingIndex).map((h) => ({
    level: Number(h.tagName[1]), text: textOf(h).slice(0, 110), id: h.id || null,
  })) : [];
  const subheads = [...root.querySelectorAll('.v7-subhead')].filter(shown).map((el) => ({ text: textOf(el).slice(0, 80), tag: el.tagName.toLowerCase(), isHeading: /^H[1-6]$/.test(el.tagName) }));

  const landmarks = [...document.querySelectorAll('main, [role="main"], nav, [role="navigation"], header, [role="banner"], footer, [role="contentinfo"], aside, [role="complementary"]')].filter(shown).map((el) => ({
    tag: el.tagName.toLowerCase(), role: el.getAttribute('role') || null, id: el.id || null,
    label: (el.getAttribute('aria-label') || '').trim().slice(0, 80),
    labelledby: el.getAttribute('aria-labelledby') || null,
  }));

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
  let contrastChecked = 0; const contrastFailures = [];
  if (options.contrast !== false) {
    for (const el of [root, ...root.querySelectorAll('*')]) {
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

  // --- horizontal overflow + offender sampling.
  const overflow = {
    innerWidth: vw, innerHeight: vh,
    docScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    horizontalOverflow: document.documentElement.scrollWidth > vw + 1,
    offenders: [],
  };
  for (const el of [root, ...root.querySelectorAll('*')]) {
    if (!shown(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && (r.right > vw + 1 || r.left < -1)) {
      overflow.offenders.push({ selector: cssPath(el), tag: el.tagName.toLowerCase(), left: Math.round(r.left), right: Math.round(r.right) });
      if (overflow.offenders.length >= 12) break;
    }
  }

  // --- fields (labels / name / required / value type only, no long value copy).
  const fields = [...root.querySelectorAll('input:not([type="hidden"]), select, textarea')].filter(shown).map((el) => ({
    id: el.id || null, tag: el.tagName.toLowerCase(), type: el.type || el.tagName.toLowerCase(),
    labelText: [...(el.labels || [])].map((l) => (l.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 140)),
    ariaLabel: el.getAttribute('aria-label'), hasLabel: Boolean((el.labels && el.labels.length) || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby')),
    requiredAttr: el.required === true, ariaRequired: el.getAttribute('aria-required'),
    ariaDescribedby: el.getAttribute('aria-describedby'),
    autocomplete: el.getAttribute('autocomplete'),
    valueLength: typeof el.value === 'string' ? el.value.length : -1,
  }));

  // --- live regions wrapping the new section (ancestors) and inside it.
  const liveRegions = [];
  for (let n = root.parentElement; n && n.nodeType === 1; n = n.parentElement) {
    const live = n.getAttribute('aria-live');
    if (live) liveRegions.push({ id: n.id || null, live, role: n.getAttribute('role'), level: 'ancestor', textLength: (n.innerText || '').length });
  }
  for (const el of root.querySelectorAll('[aria-live]')) {
    if (shown(el)) liveRegions.push({ id: el.id || null, live: el.getAttribute('aria-live'), role: el.getAttribute('role'), level: 'inside', textLength: (el.innerText || '').length });
  }

  const rootCS = getComputedStyle(root);
  const details = [...root.querySelectorAll('details')].filter(shown).map((el) => ({ summary: textOf(el.querySelector('summary') || el).slice(0, 100), open: el.open }));
  const helpTriggersInsideRoot = [...root.querySelectorAll('[data-help-trigger]')].filter(shown).map((el) => ({ id: el.id || null, text: (el.innerText || '').trim().slice(0, 40) }));

  // --- accessible-role summary inside the root (roles this surface emits).
  const roleCounts = {};
  for (const el of root.querySelectorAll('[role]')) {
    if (!shown(el)) continue;
    const role = el.getAttribute('role');
    roleCounts[role] = (roleCounts[role] || 0) + 1;
  }

  return {
    rootSelector, viewport: { width: vw, height: vh },
    doc: { lang: document.documentElement.lang, dir: document.documentElement.dir || 'ltr', theme: document.documentElement.getAttribute('data-theme') },
    root: {
      tag: root.tagName.toLowerCase(), id: root.id || null, role: root.getAttribute('role'),
      labelledby: root.getAttribute('aria-labelledby'), labelledbyText: root.getAttribute('aria-labelledby') ? textOf(document.getElementById(root.getAttribute('aria-labelledby')) || document.body).slice(0, 160) : null,
      ariaLabel: root.getAttribute('aria-label'), direction: rootCS.direction, textLength: (root.innerText || '').length,
    },
    headings: rootHeadings,
    previousHeadings,
    subheads,
    landmarks,
    landmarkCounts: landmarks.reduce((acc, l) => { const key = l.role || l.tag; acc[key] = (acc[key] || 0) + 1; return acc; }, {}),
    controls, nameless, placeholderOnly, targets,
    contrast: { checked: contrastChecked, failureCount: contrastFailures.length, failures: contrastFailures.slice(0, 40) },
    overflow,
    fields,
    liveRegions,
    details,
    roleCounts,
    helpTriggersInsideRoot,
  };
}

function viewStateInPage() {
  const v = document.querySelector('[data-v7stop-view="1"]');
  if (!v) return null;
  const q = (s) => document.querySelector(s);
  const notice = document.querySelector('[data-v7stop-action-notice]');
  const alert = document.querySelector('[data-v7stop-error="action"]');
  return {
    display: v.getAttribute('data-v7stop-display'),
    stopped: v.getAttribute('data-v7stop-stopped'),
    label: (q('[data-v7stop-label="1"]')?.textContent || '').trim(),
    stoppedText: (q('[data-v7stop-stopped-text="1"]')?.textContent || '').trim(),
    stateNote: (q('[data-v7stop-state-note="1"]')?.innerText || '').replace(/\s+/g, ' ').slice(0, 320),
    activeBarriers: document.querySelectorAll('[data-v7stop-barrier]').length,
    hasResumeForm: Boolean(document.querySelector('[data-v7stop-resume-form="1"]')),
    previewAllowed: q('[data-v7stop-preview="1"]')?.getAttribute('data-v7stop-preview-allowed') || null,
    previewCurrent: q('[data-v7stop-preview="1"]')?.getAttribute('data-v7stop-preview-current') || null,
    digest: (q('[data-v7stop-digest="1"]')?.textContent || '').trim(),
    errorKinds: [...document.querySelectorAll('[data-v7stop-error]')].map((el) => el.getAttribute('data-v7stop-error-kind')),
    actionError: alert ? (alert.innerText || '').replace(/\s+/g, ' ').slice(0, 500) : null,
    actionNotice: notice ? (notice.innerText || '').replace(/\s+/g, ' ').slice(0, 500) : null,
    modalHidden: document.querySelector('#v3-modal')?.hidden ?? null,
    loading: Boolean(document.querySelector('[data-v7stop-loading="1"]')),
    textIncludesNotStopped: (v.innerText || '').includes('Not Stopped'),
  };
}

function dialogSnapshotInPage() {
  const modal = document.querySelector('#v3-modal');
  const box = document.querySelector('#v3-modal-box');
  const active = document.activeElement;
  const titleId = box.getAttribute('aria-labelledby');
  const label = titleId ? (document.getElementById(titleId)?.innerText || '') : '';
  const focusables = [...box.querySelectorAll('button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((el) => el.offsetParent !== null).map((el) => el.id || el.tagName.toLowerCase());
  const app = document.querySelector('#v3-app');
  const confirm = document.getElementById('v7stop-dialog-confirm');
  const ar = box.getBoundingClientRect();
  return {
    visible: Boolean(modal && !modal.hidden),
    role: box.getAttribute('role'), ariaModal: box.getAttribute('aria-modal'), labelledby: titleId, label, describedby: box.getAttribute('aria-describedby'),
    h2: [...box.querySelectorAll('h2')].map((h) => h.innerText.trim()),
    activeId: active?.id || null, activeTag: active?.tagName || null, activeInside: Boolean(active?.closest?.('#v3-modal-box')),
    focusables, appInert: Boolean(app?.inert), appAriaHidden: app?.getAttribute('aria-hidden') || null,
    confirmClass: confirm?.className || null, autofocusCount: box.querySelectorAll('[autofocus]').length,
    text: (box.innerText || '').replace(/\s+/g, ' ').slice(0, 2000),
    boxWidth: Math.round(ar.width), boxTop: Math.round(ar.top),
    dialogHidden: document.querySelector('[data-v7stop-dialog]') === null,
  };
}

function errorInPage(key) {
  const el = document.querySelector(`[data-v7stop-error="${key}"]`);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const a = document.activeElement;
  const ar = a?.getBoundingClientRect?.();
  return {
    kind: el.getAttribute('data-v7stop-error-kind'), status: el.getAttribute('data-v7stop-error-status'), code: el.getAttribute('data-v7stop-error-code'),
    role: el.getAttribute('role'), text: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 600),
    inViewport: r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth,
    rect: { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height), width: Math.round(r.width) },
    activeId: a?.id || null, activeTag: a?.tagName || null,
    activeInsideAlert: Boolean(a?.closest?.('[role="alert"]')),
    activeInsideStop: Boolean(a?.closest?.('[data-v7-section="stop-control"]')),
    activeInViewport: Boolean(ar && ar.bottom > 0 && ar.top < window.innerHeight),
  };
}

function activeInPage() {
  const a = document.activeElement;
  const cs = a ? getComputedStyle(a) : null;
  return {
    id: a?.id || null, tag: a?.tagName || null, isBody: a === document.body,
    insideStop: Boolean(a?.closest?.('[data-v7-section="stop-control"]')),
    insideModal: Boolean(a?.closest?.('#v3-modal-box')),
    outlineStyle: cs?.outlineStyle || null, outlineWidth: cs?.outlineWidth || null,
    boxShadow: cs?.boxShadow || null,
  };
}

// ---------------------------------------------------------------------------
// Always-on pure negative control (runs without Chromium; proves the checker
// detects the defect classes this audit reports).
// ---------------------------------------------------------------------------
test('V10 Stop Control a11y — pure checker negative control: nameless control, heading skip, contrast, target size (always on)', () => {
  const nameless = accessibleNameIssues([{ name: 'Check stop control status' }, { name: '' }, { name: '   ' }]);
  assert.equal(nameless.length, 2, 'the name checker detects missing/blank accessible names');
  assert.equal(accessibleNameIssues([{ name: 'Pause' }]).length, 0, 'a named control is accepted');

  const badHeadings = [
    { level: 1, text: 'Settings' },
    { level: 3, text: 'Skipped h2' },
  ];
  assert.ok(headingIssues(badHeadings).some((i) => i.code === 'heading-level-skip'), 'h1 → h3 heading skip is detected');
  assert.ok(headingIssues([{ level: 2, text: 'Starts at h2' }]).some((i) => i.code === 'first-heading-not-h1'), 'first heading below h1 is detected');
  assert.deepEqual(headingIssues([{ level: 1, text: 'Settings' }, { level: 2, text: 'V7 Controls' }, { level: 3, text: 'Section' }, { level: 4, text: 'Sub' }]), [], 'a clean outline has no heading issues');

  assert.ok(contrastRatio(hexToRgb('#aaaaaa'), hexToRgb('#ffffff')) < 4.5, 'light grey on white is a contrast failure');
  assert.ok(contrastRatio(hexToRgb('#000000'), hexToRgb('#ffffff')) > 20, 'black on white is high contrast');

  assert.equal(classifyTarget(44, 44), 'ok');
  assert.equal(classifyTarget(24, 24), 'under44', '24px meets AA but is below the 44px advisory');
  assert.equal(classifyTarget(23, 24), 'under24', '23px is a below-minimum target');

  assert.equal(hasFocusIndicator({ outlineStyle: 'none', outlineWidth: 0 }), false);
  assert.equal(hasFocusIndicator({ outlineStyle: 'solid', outlineWidth: 2 }), true);
});

// ---------------------------------------------------------------------------
// Opt-in live audit.
// ---------------------------------------------------------------------------
test('V10 Stop Control live — real Chromium + temp runtime + loopback IdP + synthetic gated prompt: a11y/keyboard/dialog/errors/RTL/repaint audit (read-only)', { skip: SKIP_LIVE }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();

  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v10-stop-control-ui-a11y-refresh-2026-12-23',
    kind: 'v10-stop-control-ui-a11y',
    workstream: 'V10 H05 independent Stop Control UI accessibility refresh after the w388 fixes — read-only, no product source edits',
    task: 'SW-405 / H05',
    worker: 'w405-a11y-refresh',
    branch: 'swarm/v10-h05-stop-and-ui-a11y-refresh',
    baseCommit: 'c26b6182',
    worktree: '.worktrees/worker-405-a11y-refresh',
    timeline: { treeId: 'tree-5b69afa374319480', tasks: ['SW-405', 'H05'] },
    auditOf: { name: 'V7.1 P0-09 Stop Control UI', handoff: 'docs/implementation/workstreams/v7-p009-stop-control-ui.md', liveE2E: 'apps/local-runtime/test/v10-stop-control-ui-live-e2e.test.js', priorA11yGap: 'w371 full a11y audit recorded the new Stop Control section as an informational LOW needing its own a11y audit',
      refreshOf: { id: 'v10-stop-control-ui-a11y-2026-12-23', task: 'SW-384 / H05 / H04', worker: 'w384-stop-ui-a11y', baseCommit: '13b44d5', result: '132 checks — 127 pass, 5 fail, 31/31 contract pass, 10 findings (1 high, 2 medium, 7 low)', fixedBy: 'w388 (SW-388, commit ebe27d19) merged at c26b6182' } },
    startedAt, finishedAt: null, ok: false, auditCompleted: false, optInEnv: OPT_IN,
    command: 'SHALL_V10_STOP_UI_A11Y=1 SHALL_V10_STOP_UI_A11Y_EVIDENCE=reports/evidence/v10-h05-stop-and-ui-a11y-refresh-2026-12-23.json SHALL_V10_STOP_UI_A11Y_SCREENSHOT_DIR=__NONE__ node --test --test-reporter=spec apps/local-runtime/test/v10-stop-control-ui-a11y.test.js',
    environment: { node: process.version, platform: process.platform, arch: process.arch },
    browser: { engine: 'chromium', headless: true, version: null, playwright: null },
    runtime: { mode: 'temp in-memory SQLite through all migrations + fresh temp data dir + dynamic loopback port; default wall clock', port: null },
    fixtures: {
      prompt: 'gated synthetic in-process promise — never a child process; a cooperative AbortSignal marks it abortable; the test resolves {status:cancelled} explicitly so the real "stopping" state is auditable before Stopped',
      idp: 'loopback test IdP + gate-verified owner session cookie',
      dbTamper503: 'real 503 produced by tampering the temp SQLite stop-control state row then restoring the exact saved value; the runtime itself fails closed on integrity mismatch',
      emulatedModal409: 'one Playwright route.fulfill 409 with the runtime error envelope (code stop/reauthorization-stale) while the resume dialog stays open — labelled emulatedResponse:true',
      small: 'all ids, names, reasons and effects are synthetic (w384)',
    },
    surfaces: {}, checks: [], findings: [], states: [], diagnostics: { consoleErrors: [], pageErrors: [], stopRequests: [], v7Requests: [], httpErrors: [] },
    screenshots: [], limits: [], negativeControl: null, summary: null, tests: { file: 'apps/local-runtime/test/v10-stop-control-ui-a11y.test.js', defaultRun: 'pure checker negative control runs; live Chromium audit is skipped unless SHALL_V10_STOP_UI_A11Y=1', thisRun: 'live Chromium audit' },
  };

  const check = (id, pass, detail, opts = {}) => {
    const row = { id, pass: Boolean(pass), contract: opts.contract === true, detail: String(detail || '').slice(0, 2000) };
    if (opts.data !== undefined) row.data = opts.data;
    evidence.checks.push(row);
    return row;
  };
  const finding = (f) => {
    const row = { severity: f.severity || 'low', category: f.category || 'a11y', selector: f.selector || null, title: f.title, detail: String(f.detail || '').slice(0, 2500), remedy: f.remedy, evidence: f.evidence || null };
    evidence.findings.push(row);
    return row;
  };

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = OWNER_EMAIL;
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

  let browser = null; let server = null; let runtime = null; let idp = null; let tempBase = null; let context = null; let page = null;
  let ownerCookie = '';
  let focusAfterRead = null;
  const stopRequests = []; const v7Requests = [];

  try {
    browser = await chromium.launch({ headless: true });
    evidence.browser.version = browser.version();
    const pwPkg = (() => { try { return createRequire(import.meta.url)('playwright-core/package.json').version; } catch { return null; } })();
    evidence.browser.playwright = pwPkg;

    tempBase = mkdtempSync(join(tmpdir(), 'shall-w384-stop-a11y-'));
    const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
    const port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER_USER, SECOND_USER], issuer: AUTH_ISSUER,
      });
    } finally {
      if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
    }
    process.env.SHALL_GOOGLE_CLIENT_ID = AUTH_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = AUTH_CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE; delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;

    const gated = createGatedWorker();
    const { createApp } = await import('../src/app.js');
    runtime = createApp({
      dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp,
      scheduler: { concurrency: 1, perProjectConcurrency: 1, pollMs: 10, leaseMs: 5000, heartbeatMs: 100, monitorMs: 10, worker: gated.worker },
    });
    await linkOwner(runtime, { subject: OWNER_USER.sub });
    const second = createSecondAccount(runtime);
    await linkOwner(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    ownerCookie = await nodeSignIn(runtime.app);
    const otherCookie = await nodeSignIn(runtime.app, { params: { test_user: '1' } });
    const call = (method, path, cookie, body) => runtime.app.request(`http://localhost${path}`, {
      method,
      headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    let apiRes = await call('GET', '/api/v1/v7/stop-control/status', ownerCookie);
    if (apiRes.status !== 200) throw new Error(`owner stop status expected 200, got ${apiRes.status}`);
    apiRes = await call('GET', '/api/v1/v7/stop-control/status', otherCookie);
    check('owner-only.non-owner-status-403', apiRes.status === 403, `non-owner GET /status -> ${apiRes.status}`, { data: { status: apiRes.status } });
    apiRes = await call('GET', '/api/v1/v7/stop-control/status', null);
    check('owner-only.signed-out-status-401', apiRes.status === 401, `signed-out GET /status -> ${apiRes.status}`, { data: { status: apiRes.status } });
    const otherMe = await (await call('GET', '/api/v1/auth/me', otherCookie)).json();
    check('owner-only.second-account-is-not-instance-owner', otherMe.isInstanceOwner === false, `other /auth/me isInstanceOwner=${otherMe.isInstanceOwner}`);

    apiRes = await call('POST', '/api/v1/projects', ownerCookie, { name: 'W384 Stop Control a11y synthetic project', workspaceId: runtime.bootstrap.workspaceId });
    if (apiRes.status !== 201) throw new Error(`project create failed ${apiRes.status}`);
    const projectId = (await apiRes.json()).project.id;
    apiRes = await call('POST', '/api/v1/prompts', ownerCookie, { projectId, promptText: 'W384 synthetic prompt that waits on a gated worker', mode: 'ask' });
    if (apiRes.status !== 201) throw new Error(`prompt create failed ${apiRes.status}`);
    const promptId = (await apiRes.json()).id;
    runtime.scheduler.start();
    await waitFor(() => gated.pending.has(promptId), { label: 'synthetic prompt claimed by the gated worker' });
    const taskId = runtime.v7StopControl.taskIdForRun({ id: promptId, attempts: 1 });

    // --- real owner browser session ------------------------------------------
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    page = await context.newPage();

    page.on('request', (req) => {
      try {
        const u = new URL(req.url());
        const row = { method: req.method(), path: u.pathname, at: Date.now() };
        if (u.pathname.startsWith('/api/v1/v7/')) v7Requests.push(row);
        if (u.pathname.includes('/api/v1/v7/stop-control/')) stopRequests.push(row);
      } catch { /* diagnostic only */ }
    });
    page.on('console', (msg) => { if (msg.type() === 'error') evidence.diagnostics.consoleErrors.push(msg.text().slice(0, 400)); });
    page.on('pageerror', (err) => evidence.diagnostics.pageErrors.push(String(err.message || err).slice(0, 400)));
    page.on('response', (res) => { if (res.status() >= 400) evidence.diagnostics.httpErrors.push(`${res.status()} ${res.request().method()} ${res.url()}`); });
    page.on('requestfailed', (req) => evidence.diagnostics.httpErrors.push(`FAILED ${req.method()} ${req.url()} ${req.failure()?.errorText || ''}`));

    const shot = async (name) => {
      if (!SCREENSHOT_DIR) return;
      mkdirSync(SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: join(SCREENSHOT_DIR, name) });
      evidence.screenshots.push(name);
    };
    const scrollToStop = async (selectorArg = STOP_SELECTOR) => {
      const apply = () => page.evaluate((targetSelector) => {
        const view = document.querySelector('#v3-view');
        const target = document.querySelector(targetSelector);
        if (view && target) {
          const previous = view.style.scrollBehavior;
          view.style.scrollBehavior = 'auto';
          for (let pass = 0; pass < 4; pass += 1) {
            const delta = target.getBoundingClientRect().top - view.getBoundingClientRect().top - 8;
            if (Math.abs(delta) <= 1) break;
            view.scrollTop += delta;
          }
          view.style.scrollBehavior = previous;
        } else if (target) target.scrollIntoView({ block: 'start' });
        window.scrollTo(0, 0);
      }, selectorArg);
      let visible = false;
      for (let attempt = 0; attempt < 8 && !visible; attempt += 1) {
        await apply();
        await sleep(120);
        visible = await page.evaluate((targetSelector) => {
          const target = document.querySelector(targetSelector);
          if (!target) return false;
          const rect = target.getBoundingClientRect();
          return rect.top >= -1 && rect.top < window.innerHeight;
        }, selectorArg);
      }
      if (!visible) throw new Error(`stop-control target ${selectorArg} could not be scrolled into view`);
    };
    const viewState = () => page.evaluate(viewStateInPage);
    const dialogSnapshot = () => page.evaluate(dialogSnapshotInPage);
    const active = () => page.evaluate(activeInPage);
    const errorState = (key) => page.evaluate(errorInPage, key);
    const refreshStop = async () => {
      const waitResp = page.waitForResponse((r) => r.url().includes('/api/v1/v7/stop-control/status') && r.request().method() === 'GET');
      await page.locator('[data-v7stop-refresh]').click();
      await waitResp;
      await page.waitForFunction(() => !document.querySelector('[data-v7stop-loading="1"]'));
      await sleep(80);
    };
    const auditNow = (opts = {}) => page.evaluate(collectStopAuditInPage, opts);
    const recordAudit = (label, audit) => {
      evidence.surfaces[label] = audit;
      check(`${label}.names.nameless`, audit.nameless.length === 0, `${audit.controls.length} visible controls, ${audit.nameless.length} nameless`, { data: { nameless: audit.nameless } });
      check(`${label}.names.placeholder-only`, audit.placeholderOnly.length === 0, `${audit.placeholderOnly.length} control(s) named only by a placeholder`, { data: audit.placeholderOnly });
      check(`${label}.fields.labelled`, audit.fields.filter((f) => !f.hasLabel).length === 0, `${audit.fields.length} fields, ${audit.fields.filter((f) => !f.hasLabel).length} unlabelled`);
      check(`${label}.targets.aa24`, audit.targets.under24.length === 0, `${audit.targets.checked} enabled targets, ${audit.targets.under24.length} under 24px, ${audit.targets.under44Count} under the 44px advisory`, { data: { under24: audit.targets.under24, under44Count: audit.targets.under44Count } });
      check(`${label}.overflow`, audit.overflow.horizontalOverflow === false, `docScrollWidth=${audit.overflow.docScrollWidth} innerWidth=${audit.overflow.innerWidth}`, { data: { offenders: audit.overflow.offenders.slice(0, 5) } });
      if (audit.contrast.checked > 0) check(`${label}.contrast`, audit.contrast.failureCount === 0, `${audit.contrast.checked} text nodes, ${audit.contrast.failureCount} failures`, { data: { failures: audit.contrast.failures.slice(0, 5) } });
      return audit;
    };

    // --- sign in through the loopback IdP, open Settings -> V7 Controls -------
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('[data-auth-action="signin"]').click();
    await page.waitForFunction(() => {
      const u = new URL(location.href);
      return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
    }, null, { timeout: 30000 });
    await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });
    await settleNetwork(page);

    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
    await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('[data-settings-card="v7-controls"]', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('#v3-settings-v7-body [data-v7stop-refresh]', { state: 'attached', timeout: 30000 });
    await page.locator('#v3-settings-search').fill('v7 controls');
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-settings-card="v7-controls"]');
      return card && !card.hasAttribute('hidden');
    }, null, { timeout: 10000 });
    await page.locator('#v3-settings-search-clear').click();
    await page.locator('[data-v7-settings-nav="v7-controls"]').click();
    await page.waitForFunction(() => {
      const b = document.querySelector('#v3-settings-v7-body [data-v7-refresh]');
      return Boolean(b) && !b.disabled && b.textContent.trim() === 'Refresh';
    }, null, { timeout: 30000 });
    await settleNetwork(page);
    await sleep(150);

    // --- on-demand: zero stop-control requests before the owner asks ----------
    check('on-demand.zero-stop-requests-before-read', stopRequests.length === 0, `stop-control requests before the read: ${stopRequests.length}`, { contract: true, data: stopRequests.slice() });
    await scrollToStop();
    const beforeRead = await auditNow({ contrast: false });
    recordAudit('beforeRead', beforeRead);
    check('on-demand.pre-read-heading-is-stop-control', /Stop control/i.test(beforeRead.root.labelledbyText || ''), `section aria-labelledby -> "${beforeRead.root.labelledbyText}"`);
    // w388 added the contextual `?` trigger for the pre-read Check button, so the
    // pre-read surface is exactly those two controls (no forms/actions leak in).
    const beforeReadNames = beforeRead.controls.map((c) => c.name);
    check('on-demand.pre-read-controls-only-check', beforeRead.controls.length === 2 && beforeReadNames.includes('Check stop control status') && beforeReadNames.includes('Help: Check stop-control status'), `controls before read: ${JSON.stringify(beforeReadNames)} (expect Check + its contextual help trigger)`);

    // --- read status: GET only -------------------------------------------------
    const readStart = stopRequests.length;
    await refreshStop();
    await page.waitForSelector('[data-v7stop-view="1"]', { state: 'visible', timeout: 20000 });
    const readRequests = stopRequests.slice(readStart);
    check('on-demand.read-used-get-status-only', readRequests.length > 0 && readRequests.every((r) => r.method === 'GET' && r.path === '/api/v1/v7/stop-control/status'), `read requests: ${JSON.stringify(readRequests.map((r) => `${r.method} ${r.path}`))}`, { contract: true });
    let state = await viewState();
    check('status.initial-active-and-not-stopped', state.display === 'active' && state.stopped === 'false' && state.label === 'Active', `display=${state.display} stopped=${state.stopped} label=${state.label}`, { contract: true, data: state });
    evidence.states.push({ step: 'initial', at: new Date().toISOString(), view: state });
    focusAfterRead = await active();
    evidence.focusAfterRead = focusAfterRead;
    check('focus.status-read-preserves-focus', focusAfterRead.id === 'v7stop-refresh-btn', `after Check stop control status: active=<${focusAfterRead.tag}> id=${JSON.stringify(focusAfterRead.id)} isBody=${focusAfterRead.isBody} (the loading repaint disables #v7stop-refresh-btn)`);

    // --- stopped-transition observer (no optimistic Stopped assertion) --------
    await page.evaluate(() => {
      window.__w384Transitions = [];
      const rec = () => {
        const v = document.querySelector('[data-v7stop-view="1"]');
        if (!v) return;
        window.__w384Transitions.push({ display: v.getAttribute('data-v7stop-display'), stopped: v.getAttribute('data-v7stop-stopped'), at: Date.now() });
      };
      window.__w384Rec = rec;
      new MutationObserver(rec).observe(document.querySelector('#v3-settings-v7-body'), { subtree: true, childList: true, attributes: true, attributeFilter: ['data-v7stop-display', 'data-v7stop-stopped'] });
      rec();
    });

    // --- 15 s V7 poll repaint: draft / scroll / focus preservation --------------
    const draftReason = 'W384 DRAFT preserved across the 15 s V7 status poll';
    const draftDeadline = '45000';
    const pollT0 = Date.now();
    await page.evaluate(() => { window.__w384PrePollNode = document.querySelector('#v7stop-reason'); });
    await page.fill('#v7stop-reason', draftReason);
    await page.fill('#v7stop-deadline', draftDeadline);
    await page.locator('#v7stop-reason').focus();
    // Playwright's fill/focus scroll is animated by the page's smooth scroll-behavior;
    // wait until scrollTop is stable before taking the 'before' snapshot.
    let stableScroll = null; let stableCount = 0;
    for (let i = 0; i < 40 && stableCount < 3; i += 1) {
      const now = await page.evaluate(() => Math.round(document.querySelector('#v3-view').scrollTop));
      if (now === stableScroll) stableCount += 1; else { stableScroll = now; stableCount = 0; }
      await sleep(100);
    }
    await page.evaluate(() => {
      window.__w384ScrollLog = [];
      const v = document.querySelector('#v3-view');
      v.addEventListener('scroll', () => window.__w384ScrollLog.push({ top: Math.round(v.scrollTop), at: Date.now() }));
    });
    const repaintBefore = await page.evaluate(() => ({
      scrollTop: Math.round(document.querySelector('#v3-view').scrollTop),
      reason: document.querySelector('#v7stop-reason').value,
      deadline: document.querySelector('#v7stop-deadline').value,
      activeId: document.activeElement.id,
      selectionStart: document.activeElement.selectionStart,
      stopRequestCount: null,
    }));
    const stopCountBeforePoll = stopRequests.length;
    await waitFor(() => v7Requests.some((r) => r.path === '/api/v1/v7/status' && r.method === 'GET' && r.at > pollT0), { tries: 2000, delay: 20, label: '15 s V7 Controls status poll' });
    await page.waitForFunction(() => {
      const b = document.querySelector('#v3-settings-v7-body [data-v7-refresh]');
      return Boolean(b) && !b.disabled && b.textContent.trim() === 'Refresh' && document.querySelector('#v7stop-reason') !== window.__w384PrePollNode;
    }, null, { timeout: 30000 });
    const repaintAfter = await page.evaluate(() => ({
      scrollTop: Math.round(document.querySelector('#v3-view').scrollTop),
      reason: document.querySelector('#v7stop-reason').value,
      deadline: document.querySelector('#v7stop-deadline').value,
      activeId: document.activeElement.id,
      selectionStart: document.activeElement.selectionStart,
      viewDisplay: document.querySelector('[data-v7stop-view="1"]')?.getAttribute('data-v7stop-display'),
    }));
    const repaintScrollLog = await page.evaluate(() => window.__w384ScrollLog.slice(-40));
    evidence.repaint = { draftReason, draftDeadline, before: repaintBefore, after: repaintAfter, stopRequestsDuringPoll: stopRequests.length - stopCountBeforePoll, waitedMs: Date.now() - pollT0, scrollEventsDuringPoll: repaintScrollLog };
    evidence.repaint.caretResetByRepaint = repaintBefore.selectionStart !== repaintAfter.selectionStart;
    check('repaint.15s.draft-values-preserved', repaintAfter.reason === draftReason && repaintAfter.deadline === draftDeadline, `reason="${repaintAfter.reason}" deadline="${repaintAfter.deadline}" ${JSON.stringify(evidence.repaint)}`, { contract: true });
    check('repaint.15s.focus-preserved', repaintAfter.activeId === 'v7stop-reason', `activeId before=${repaintBefore.activeId} after=${repaintAfter.activeId}`, { contract: true });
    check('repaint.15s.scroll-preserved', Math.abs(repaintAfter.scrollTop - repaintBefore.scrollTop) <= 1, `scrollTop before=${repaintBefore.scrollTop} after=${repaintAfter.scrollTop}`, { contract: true });
    check('repaint.15s.no-stop-control-request', stopRequests.length === stopCountBeforePoll, `stop-control requests during the pinned V7 poll: ${stopRequests.length - stopCountBeforePoll}`, { contract: true });
    check('repaint.15s.view-not-changed', repaintAfter.viewDisplay === 'active', `display after poll=${repaintAfter.viewDisplay}`);
    check('repaint.15s.caret-preserved', repaintAfter.selectionStart === repaintBefore.selectionStart && repaintBefore.selectionStart === draftReason.length, `selectionStart before=${repaintBefore.selectionStart} after=${repaintAfter.selectionStart} (draft length ${draftReason.length})`);
    if (repaintBefore.selectionStart !== repaintAfter.selectionStart) {
      finding({
        severity: 'low', category: 'draft-focus', selector: '#v7stop-reason', title: 'The 15 s repaint keeps the draft and focus but resets the caret to the start of the field',
        detail: `Before the poll the focused #v7stop-reason had selectionStart=${repaintBefore.selectionStart} (end of the ${draftReason.length}-char draft); after the repaint the value is preserved, activeElement is still #v7stop-reason, but selectionStart=${repaintAfter.selectionStart}. Continuing to type would insert at the beginning of the draft. Cause: paintSettingsV7ControlsPanel restores the value and calls focus({preventScroll:true}) without restoring the selection range.`,
        remedy: 'Capture selectionStart/selectionEnd for the active input before innerHTML and restore with setSelectionRange after focus (guard with try/catch for non-text inputs).',
      });
    }

    // --- initial audits (desktop 1440, light) ----------------------------------
    await scrollToStop();
    await sleep(100);
    const lightAudit = await auditNow({ contrast: true });
    recordAudit('light1440', lightAudit);
    const prevHeadingLevel = lightAudit.previousHeadings[lightAudit.previousHeadings.length - 1]?.level ?? null;
    const subheads = lightAudit.subheads || [];
    const subheadMissing = subheads.filter((s) => !s.isHeading);
    // w388 promoted the sub-section labels to real h5 headings. The stop
    // section h4 is still the first heading under the V7 Controls h3; require
    // the full returned outline to be h4 → h5/h6 with no level jump and every
    // recorded sub-section label to be a real heading.
    const headingOutlineValid = lightAudit.headings.length >= 1
      && lightAudit.headings[0].level === 4
      && prevHeadingLevel !== null && lightAudit.headings[0].level <= prevHeadingLevel + 1
      && lightAudit.headings.every((h, i) => i === 0 ? h.level === 4
        : (h.level === 4 || h.level === 5 || h.level === 6) && h.level <= lightAudit.headings[i - 1].level + 1);
    check('headings.stop-control-h4-with-h5-subheads-without-outline-jump', headingOutlineValid && subheads.length > 0 && subheadMissing.length === 0 && lightAudit.headings.some((h) => h.level === 5), `headings=${JSON.stringify(lightAudit.headings)} previous=${JSON.stringify(lightAudit.previousHeadings)} subheadMissing=${subheadMissing.length}/${subheads.length}`);
    check('headings.stop-control-accessible-name-resolves', lightAudit.root.labelledbyText && lightAudit.root.labelledbyText.includes('Stop control'), `aria-labelledby=${lightAudit.root.labelledby} -> "${lightAudit.root.labelledbyText}"`);
    check('landmarks.main-present', (lightAudit.landmarkCounts.main || 0) >= 1, `landmarkCounts=${JSON.stringify(lightAudit.landmarkCounts)}`);
    check('roles.section-labelled-region-not-unnamed', Boolean(lightAudit.root.labelledby || lightAudit.root.ariaLabel), `root <${lightAudit.root.tag}> aria-labelledby=${lightAudit.root.labelledby} role=${lightAudit.root.role}`);
    evidence.subheadStructure = { count: subheads.length, nonHeading: subheadMissing.length, items: subheads };
    if (subheadMissing.length > 0) {
      finding({
        severity: 'low', category: 'headings', selector: '.v7-subhead', title: 'Stop-control sub-sections are styled divs, not headings',
        detail: `${subheadMissing.length} of ${lightAudit.subheads.length} labelled sub-sections (${subheadMissing.slice(0, 8).map((s) => `"${s.text}"`).join(', ')}) use <div class="v7-subhead"> instead of h5/h6, so screen-reader heading navigation skips Request / Task acknowledgment / Declared effects / Resume sub-structure. The top-level Stop control section itself is a correctly labelled h4 under the V7 Controls h3.`,
        remedy: 'Promote the existing sub-section labels (request form, task forms, effect forms, resume fieldset legend) to real h5 headings (keep the visual class) or give each form section aria-labelledby pointing at its existing label id.',
      });
    }
    const liveBody = lightAudit.liveRegions.find((l) => l.id === 'v3-settings-v7-body');
    evidence.liveRegion = { regions: lightAudit.liveRegions, broadV7BodyPresent: Boolean(liveBody), remainingAncestors: lightAudit.liveRegions.filter((l) => l.level === 'ancestor') };
    check('aria-live.broad-v7-body-region-removed', !liveBody, `#v3-settings-v7-body aria-live ancestor present=${Boolean(liveBody)}; remaining live ancestor(s): ${JSON.stringify(lightAudit.liveRegions.filter((l) => l.level === 'ancestor').map((l) => `${l.id}:${l.live}`))}`);
    if (liveBody) {
      finding({
        severity: 'low', category: 'aria-live', selector: '#v3-settings-v7-body[aria-live="polite"]', title: 'The whole V7 Controls body (not the Stop Control result) is one large aria-live=polite region',
        detail: `Every Stop Control preview/busy/poll repaint replaces innerHTML of the aria-live=polite #v3-settings-v7-body (${liveBody.textLength} chars at audit time; Stop section ${lightAudit.root.textLength} chars) and #v3-view is also aria-live=polite (existing shell). A screen reader may announce a large amount after each action/poll, duplicating the targeted role=status / role=alert notices inside. This is a pre-existing container that the new section inherits.`,
        remedy: 'Do not put interactive forms in a live region. Limit announcements to dedicated small role=status/role=alert nodes (or add aria-live=off / remove the broad aria-live once the targeted regions exist).',
      });
    }
    const under44 = lightAudit.targets.under44Count;
    evidence.targets1440 = { checked: lightAudit.targets.checked, under24: lightAudit.targets.under24.length, under44: under44 };
    if (under44 > 0) {
      finding({
        severity: 'low', category: 'target-size-advisory', selector: STOP_SELECTOR, title: `${under44} enabled Stop Control targets are below the 44px advisory at 1440px (none below the 24px WCAG 2.2 AA minimum)`,
        detail: `At 1440×900 the ${lightAudit.targets.checked} enabled targets measured: 0 below 24px, ${under44} below 44×44. Example: ${lightAudit.targets.under44.slice(0, 10).map((x) => `${x.id || x.tag} ${x.width}×${x.height}`).join('; ')}. This is the same 44px advisory used by the w371 full audit; it is not a WCAG 2.2 AA target-size failure.`,
        remedy: 'If the project keeps the 44px advisory, raise small inline pick/preview/detail buttons to min-height 44px at mobile widths (the mobile media query currently gives buttons 38px).',
      });
    }

    // keyboard Tab sweep of the visible Stop Control controls
    await scrollToStop();
    const expectedTabOrder = await page.evaluate((sel) => {
      const sec = document.querySelector(sel);
      const sels = 'button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
      const out = [];
      for (const el of sec.querySelectorAll(sels)) {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const key = el.id || `${el.tagName.toLowerCase()}:${(el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 30)}`;
        if (!out.includes(key)) out.push(key);
      }
      return out;
    }, STOP_SELECTOR);
    await page.locator('#v7stop-refresh-btn').focus();
    const tabStops = [];
    for (let i = 0; i < 55; i += 1) {
      const snap = await page.evaluate(() => {
        const a = document.activeElement; if (!a) return null;
        const cs = getComputedStyle(a);
        const sec = document.querySelector('[data-v7-section="stop-control"]');
        const r = a.getBoundingClientRect();
        return {
          id: a.id || null, tag: a.tagName.toLowerCase(), name: (a.getAttribute('aria-label') || a.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80),
          inStop: Boolean(sec && sec.contains(a)), insideModal: Boolean(a.closest?.('#v3-modal-box')),
          outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth, outlineOffset: cs.outlineOffset, boxShadow: cs.boxShadow,
          visible: r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none',
          domIndex: (() => {
            const sec = document.querySelector('[data-v7-section="stop-control"]');
            if (!sec || !a) return -1;
            const sels = 'button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
            const list = [...sec.querySelectorAll(sels)].filter((el) => { const rr = el.getBoundingClientRect(); return rr.width > 0 && rr.height > 0; });
            return list.indexOf(a);
          })(),
        };
      });
      if (!snap || !snap.inStop) break;
      tabStops.push(snap);
      await page.keyboard.press('Tab');
    }
    const afterTabs = await active();
    const missingIndicator = tabStops.filter((s) => !hasFocusIndicator(s));
    evidence.tabTraversal = { expectedTabOrder, stops: tabStops.map((s) => ({ id: s.id, name: s.name, outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth, offset: s.outlineOffset, boxShadow: String(s.boxShadow).slice(0, 100), hasIndicator: hasFocusIndicator(s) })), after: afterTabs };
    const domIndexes = tabStops.map((s) => s.domIndex);
    const strictlyIncreasing = domIndexes.every((n, i) => n >= 0 && (i === 0 || n > domIndexes[i - 1]));
    check('keyboard.tab-order.matches-dom', tabStops.length > 1 && tabStops[0].id === 'v7stop-refresh-btn' && strictlyIncreasing, `tab stops (${tabStops.length}) with DOM positions ${JSON.stringify(domIndexes)}: ${tabStops.map((s) => s.id || s.tag).join(' → ')}; expected DOM order: ${expectedTabOrder.join(' → ')}`, { contract: true });
    check('keyboard.focus-visible.all-stops', missingIndicator.length === 0, `${tabStops.length} Tab stops, ${missingIndicator.length} without a computed focus indicator`, { contract: true, data: missingIndicator.map((s) => ({ id: s.id, outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth, boxShadow: String(s.boxShadow).slice(0, 80) })) });
    if (missingIndicator.length > 0) {
      finding({ severity: 'medium', category: 'focus-visible', selector: STOP_SELECTOR, title: `${missingIndicator.length} Stop Control Tab stops have no computed focus indicator`, detail: JSON.stringify(missingIndicator.map((s) => ({ id: s.id, outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth }))), remedy: 'Add a :focus-visible ring (2px solid accent, offset) for these controls.' });
    }
    // reset focus out of the section
    await page.evaluate(() => { document.activeElement?.blur?.(); });

    // --- dark theme contrast ---------------------------------------------------
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await sleep(200);
    await scrollToStop();
    const darkAudit = await auditNow({ contrast: true });
    recordAudit('dark1440', darkAudit);
    evidence.surfaces.dark1440 = { contrast: darkAudit.contrast, theme: darkAudit.doc.theme };
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await sleep(150);

    // --- 390×844 mobile targets + overflow -------------------------------------
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(250);
    await scrollToStop();
    const mobileAudit = await auditNow({ contrast: true });
    recordAudit('light390', mobileAudit);
    await shot(`${SCREENSHOT_PREFIX}paused-mobile-390.png`);
    evidence.surfaces.light390 = { viewport: mobileAudit.viewport, targets: mobileAudit.targets, overflow: mobileAudit.overflow, contrast: mobileAudit.contrast };
    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(200);
    await scrollToStop();

    // --- REAL 400: 250-char scope id -> stop/invalid-scope ---------------------
    await page.selectOption('#v7stop-kind', 'pause');
    await page.selectOption('#v7stop-scope-type', 'project');
    await page.fill('#v7stop-scope-id', 'w384'.repeat(62) + 'xx'); // 250 chars > core MAX_ID 240
    await page.fill('#v7stop-reason', 'W384 synthetic 400 validation probe');
    await page.fill('#v7stop-deadline', '30000');
    const p400 = page.waitForResponse((r) => r.url().endsWith('/api/v1/v7/stop-control/request') && r.request().method() === 'POST');
    await page.locator('#v7stop-request-btn').click();
    const resp400 = await p400;
    const body400 = await resp400.json().catch(() => ({}));
    await page.waitForSelector('[data-v7stop-error="action"]', { state: 'visible', timeout: 10000 });
    const err400 = await errorState('action');
    evidence.states.push({ step: 'after-400', at: new Date().toISOString(), view: await viewState(), error: err400, response: { status: resp400.status(), code: body400.code } });
    check('server-400.real-status', resp400.status() === 400 && body400.code === 'stop/invalid-scope', `POST request -> ${resp400.status()} ${body400.code}`, { data: { error: err400 } });
    check('server-400.role-alert', err400?.role === 'alert', `role=${err400?.role} statusAttr=${err400?.status} codeAttr=${err400?.code}`);
    check('server-400.alert-focused-and-visible', err400?.activeInsideAlert === true && err400?.activeInsideStop === true && err400?.inViewport === true, `focused=${err400?.activeInsideAlert} insideStop=${err400?.activeInsideStop} inViewport=${err400?.inViewport} activeId=${JSON.stringify(err400?.activeId)}`);
    check('server-400.no-optimistic-view-change', (await viewState()) !== null && (await viewState()).display === 'active' && (await viewState()).stopped === 'false', 'view remains active/stopped=false after a 400');
    evidence.serverErrors = evidence.serverErrors || {};
    evidence.serverErrors.real400 = { request: 'POST request with 250-char scope id', status: resp400.status(), code: body400.code, alertRole: err400?.role, activeId: err400?.activeId, alertInViewport: err400?.inViewport, alertText: err400?.text };
    if (err400 && (!err400.inViewport || err400.activeId !== null)) {
      finding({
        severity: 'medium', category: 'error-feedback', selector: '[data-v7stop-error="action"]', title: 'A non-modal 400/409 error is announced but neither focused nor scrolled into view',
        detail: `After a real 400 (stop/invalid-scope) from the request form: the error is a role=alert at the top of the Stop Control section; the active element is <${err400.activeTag}> (id=${JSON.stringify(err400.activeId)}, not the error; focus was lost when the busy repaint disabled the submit control) and the alert is outside the viewport (inViewport=${err400.inViewport}, rect top ${err400.rect.top}). Screen readers should hear the alert, but sighted keyboard users stay scrolled at the form and get no visible feedback. The real 409 (repeat reconcile) and real 503 corrupt-state responses have the same shape: role=alert is present, active element is <body>; the 503 alert was in view but focus was still <body>.`,
        remedy: 'Associate the error with the submitting control (aria-describedby) and/or move focus to the error summary (tabindex=-1) or scroll it into view on failure; keep role=alert for announcement.',
      });
    }
    await page.selectOption('#v7stop-scope-type', 'global');

    // --- pause ------------------------------------------------------------------
    await page.selectOption('#v7stop-kind', 'pause');
    await page.fill('#v7stop-reason', 'W384 synthetic pause — owner inspection');
    await page.fill('#v7stop-deadline', '30000');
    const pPause = page.waitForResponse((r) => r.url().endsWith('/api/v1/v7/stop-control/request') && r.request().method() === 'POST');
    await page.locator('#v7stop-request-btn').click();
    const respPause = await pPause;
    if (respPause.status() !== 201) throw new Error(`pause expected 201, got ${respPause.status()}: ${await respPause.text()}`);
    await page.waitForFunction(() => document.querySelector('[data-v7stop-view="1"]')?.getAttribute('data-v7stop-display') === 'paused', null, { timeout: 20000 });
    state = await viewState();
    check('pause.view-paused-not-stopped', state.display === 'paused' && state.stopped === 'false' && state.label === 'Paused' && state.textIncludesNotStopped, `display=${state.display} stopped=${state.stopped} label=${state.label} NotStoppedText=${state.textIncludesNotStopped}`, { contract: true, data: state });
    check('pause.barrier-rendered-from-server-view', state.activeBarriers === 1, `activeBarriers=${state.activeBarriers}`);
    evidence.states.push({ step: 'paused', at: new Date().toISOString(), view: state, server: { display: runtime.v7StopControl.status().display, stopped: runtime.v7StopControl.status().stopped, tasksActive: runtime.v7StopControl.status().tasks.active } });
    const pauseText = await page.locator('[data-v7stop-view="1"]').innerText();
    check('pause.scope-reason-visible', pauseText.includes('global — every scope') && pauseText.includes('W384 synthetic pause — owner inspection'), 'barrier scope + reason from the server view visible');
    await scrollToStop();
    await shot(`${SCREENSHOT_PREFIX}paused-desktop-1440.png`);

    // --- emergency step-up dialog ------------------------------------------------
    await page.selectOption('#v7stop-kind', 'emergency');
    await page.waitForFunction(() => document.querySelector('#v7stop-scope-type')?.disabled === true, null, { timeout: 10000 });
    await page.fill('#v7stop-reason', 'W384 synthetic emergency — no real process');
    const postsBeforeDialog = stopRequests.filter((r) => r.method === 'POST').length;
    await scrollToStop();
    await page.locator('#v7stop-request-btn').click();
    await page.waitForSelector('[data-v7stop-dialog="request"]', { state: 'visible', timeout: 10000 });
    const requestDialog = await dialogSnapshot();
    evidence.dialogs = evidence.dialogs || {};
    evidence.dialogs.emergency = requestDialog;
    const requestDialogChecks = {
      visible: requestDialog.visible,
      roleDialog: requestDialog.role === 'dialog',
      ariaModal: requestDialog.ariaModal === 'true',
      namedByTitle: Boolean(requestDialog.labelledby && requestDialog.label && requestDialog.h2.length === 1),
      safeDefaultFocus: requestDialog.activeId === 'v7stop-dialog-cancel' && requestDialog.activeId !== 'v7stop-dialog-confirm',
      notDestructiveAutoFocus: requestDialog.activeId !== 'v7stop-dialog-confirm' && /danger/.test(requestDialog.confirmClass || ''),
      backgroundInert: requestDialog.appInert === true && requestDialog.appAriaHidden === 'true',
      consequences: ['global — every scope', 'supersedes every active barrier', 'blocks every scope', 'cooperative cancel request', 'never kills an OS process', 'links one existing emergency stop'].every((t) => requestDialog.text.includes(t)),
      noRequestYet: stopRequests.filter((r) => r.method === 'POST').length === postsBeforeDialog,
    };
    check('dialog.emergency.semantics', requestDialogChecks.visible && requestDialogChecks.roleDialog && requestDialogChecks.ariaModal && requestDialogChecks.namedByTitle, `role=${requestDialog.role} aria-modal=${requestDialog.ariaModal} labelledby=${requestDialog.labelledby} label="${requestDialog.label}" h2=${JSON.stringify(requestDialog.h2)}`, { contract: true });
    check('dialog.emergency.safe-default-focus-not-destructive', requestDialogChecks.safeDefaultFocus, `activeId=${requestDialog.activeId} (confirm class=${requestDialog.confirmClass}); autofocus attrs=${requestDialog.autofocusCount}`, { contract: true });
    check('dialog.emergency.background-inert', requestDialogChecks.backgroundInert, `#v3-app inert=${requestDialog.appInert} aria-hidden=${requestDialog.appAriaHidden}`, { contract: true });
    check('dialog.emergency.clear-consequences', requestDialogChecks.consequences, `dialog text: ${requestDialog.text.slice(0, 900)}`);
    check('dialog.emergency.no-request-before-confirm', requestDialogChecks.noRequestYet, `POST /request before confirm: ${stopRequests.filter((r) => r.method === 'POST').length - postsBeforeDialog}`);
    const emDialogLightContrast = await page.evaluate(collectStopAuditInPage, { rootSelector: '#v3-modal-box', contrast: true });
    evidence.dialogs.emergencyContrastLight = { checked: emDialogLightContrast.contrast.checked, failureCount: emDialogLightContrast.contrast.failureCount, failures: emDialogLightContrast.contrast.failures.slice(0, 5) };
    check('dialog.emergency.contrast-light', emDialogLightContrast.contrast.checked > 5 && emDialogLightContrast.contrast.failureCount === 0, `${emDialogLightContrast.contrast.checked} text nodes, ${emDialogLightContrast.contrast.failureCount} failures`);
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await sleep(150);
    const emDialogDarkContrast = await page.evaluate(collectStopAuditInPage, { rootSelector: '#v3-modal-box', contrast: true });
    evidence.dialogs.emergencyContrastDark = { checked: emDialogDarkContrast.contrast.checked, failureCount: emDialogDarkContrast.contrast.failureCount, failures: emDialogDarkContrast.contrast.failures.slice(0, 5) };
    check('dialog.emergency.contrast-dark', emDialogDarkContrast.contrast.checked > 5 && emDialogDarkContrast.contrast.failureCount === 0, `${emDialogDarkContrast.contrast.checked} text nodes, ${emDialogDarkContrast.contrast.failureCount} failures`);
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await sleep(120);
    await shot(`${SCREENSHOT_PREFIX}emergency-confirm-desktop-1440.png`);

    const emSeq = [];
    emSeq.push((await active()).id);
    for (let i = 0; i < 5; i += 1) { await page.keyboard.press('Tab'); const a = await active(); emSeq.push(`${a.id}${a.insideModal ? '' : ' [OUTSIDE MODAL]'}`); }
    await page.keyboard.press('Shift+Tab'); const shift = await active(); emSeq.push(`shift:${shift.id}${shift.insideModal ? '' : ' [OUTSIDE MODAL]'}`);
    evidence.dialogs.emergencyFocusSequence = emSeq;
    check('dialog.emergency.focus-trap-cycles', emSeq.every((s) => !s.includes('OUTSIDE MODAL')) && emSeq.filter((s) => s === 'v7stop-dialog-confirm').length >= 2 && emSeq.filter((s) => s === 'v7stop-dialog-cancel').length >= 2, `focus sequence: ${JSON.stringify(emSeq)}`, { contract: true });

    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#v3-modal').hidden === true, null, { timeout: 10000 });
    await sleep(80);
    const afterEscapeEm = await active();
    const emHidden = await page.evaluate(() => ({ modalHidden: document.querySelector('#v3-modal').hidden, appInert: document.querySelector('#v3-app').inert, appAriaHidden: document.querySelector('#v3-app').getAttribute('aria-hidden'), dialogNodes: document.querySelectorAll('[data-v7stop-dialog]').length }));
    evidence.dialogs.emergencyAfterEscape = { active: afterEscapeEm, ...emHidden };
    check('dialog.emergency.escape-returns-exact-opener', afterEscapeEm.id === 'v7stop-request-btn' && emHidden.modalHidden && !emHidden.appInert, `activeId=${afterEscapeEm.id} modalHidden=${emHidden.modalHidden} appInert=${emHidden.appInert}`, { contract: true });
    check('dialog.emergency.escape-sent-nothing', stopRequests.filter((r) => r.method === 'POST').length === postsBeforeDialog, `POST /request after Escape: ${stopRequests.filter((r) => r.method === 'POST').length - postsBeforeDialog}`);

    // reopen and confirm -> real emergency barrier; worker abort observed but not resolved yet.
    await page.locator('#v7stop-request-btn').click();
    await page.waitForSelector('[data-v7stop-dialog="request"]', { state: 'visible', timeout: 10000 });
    const emConfirmRespP = page.waitForResponse((r) => r.url().endsWith('/api/v1/v7/stop-control/request') && r.request().method() === 'POST');
    await page.locator('#v7stop-dialog-confirm').click();
    const emConfirmResp = await emConfirmRespP;
    const emConfirmBody = await emConfirmResp.json();
    if (emConfirmResp.status() !== 201) throw new Error(`emergency expected 201 got ${emConfirmResp.status()}`);
    await page.waitForFunction(() => document.querySelector('[data-v7stop-view="1"]')?.getAttribute('data-v7stop-display') === 'stopping', null, { timeout: 20000 });
    await sleep(120);
    const emView = await viewState();
    evidence.states.push({ step: 'emergency-stopping', at: new Date().toISOString(), view: emView, responseView: { display: emConfirmBody.view?.display, stopped: emConfirmBody.view?.stopped } });
    check('no-optimistic.emergency-response-view-stopping-false', emConfirmBody.view?.display === 'stopping' && emConfirmBody.view?.stopped === false, `response view display=${emConfirmBody.view?.display} stopped=${emConfirmBody.view?.stopped}`, { contract: true });
    check('no-optimistic.emergency-ui-stopping-not-stopped', emView.display === 'stopping' && emView.stopped === 'false' && emView.label === 'Stopping' && emView.textIncludesNotStopped, `UI display=${emView.display} stopped=${emView.stopped} label=${emView.label}`, { contract: true });
    check('no-optimistic.emergency-worker-still-active', runtime.v7StopControl.status().tasks.active === 1 && gated.pending.has(promptId) && gated.aborts.some((a) => a.id === promptId), `tasks.active=${runtime.v7StopControl.status().tasks.active} gatedPending=${gated.pending.has(promptId)} aborted=${gated.aborts.length}`);
    check('no-optimistic.emergency-ack-is-not-stopped', (emConfirmBody.signals || []).length > 0 && (emConfirmBody.signals || []).every((s) => !('pid' in s)), `signals=${JSON.stringify((emConfirmBody.signals || []).map((s) => ({ taskId: s.taskId, ackState: s.ackState })))}`);
    const emAfterConfirm = { dialogHidden: await page.evaluate(() => document.querySelector('#v3-modal').hidden), active: await active(), notice: emView.actionNotice };
    evidence.states.push({ step: 'emergency-after-confirm-modal', at: new Date().toISOString(), ...emAfterConfirm });
    check('dialog.emergency.confirm-closes-dialog', emAfterConfirm.dialogHidden === true, `dialogHidden=${emAfterConfirm.dialogHidden}`);
    check('dialog.emergency.confirm-success-focus-returns-to-opener', emAfterConfirm.active.id === 'v7stop-request-btn', `after a successful emergency confirm: dialogHidden=${emAfterConfirm.dialogHidden} activeId=${emAfterConfirm.active.id} tag=${emAfterConfirm.active.tag} isBody=${emAfterConfirm.active.isBody} (the busy repaint disabled the request button before closeModal tried to focus it; the success repaint then has no active id to restore)`);
    // (one merged focus finding is emitted after the resume confirmation measurement below)
    await page.waitForFunction(() => (document.querySelector('[data-v7stop-action-notice]')?.textContent || '').includes('linked existing emergency stop'), null, { timeout: 8000 }).catch(() => {});
    const emNotice = await page.locator('[data-v7stop-action-notice]').innerText().catch(() => '');
    check('emergency.response-notice-honest', /cooperative|acknowledgement/i.test(emNotice) && /linked existing emergency stop/i.test(emNotice), emNotice.slice(0, 500));

    const preReleaseTransitions = await page.evaluate(() => window.__w384Transitions.filter((t) => t.stopped === 'true'));
    check('no-optimistic.no-stopped-transition-while-worker-pending', preReleaseTransitions.length === 0, `stopped=true transitions before the worker resolution: ${preReleaseTransitions.length}`, { data: preReleaseTransitions });

    // the worker was only marked abortable; the UI must not claim Stopped.
    await sleep(400);
    const stillStopping = await viewState();
    check('no-optimistic.ui-does-not-self-refresh-to-stopped', stillStopping.display === 'stopping' && stillStopping.stopped === 'false', `after 400ms pending: display=${stillStopping.display} stopped=${stillStopping.stopped}`);

    // now really let the cooperative worker finish; runtime reports stopped; explicit refresh shows it.
    gated.releaseCancelled(promptId);
    const releasedAt = Date.now();
    await waitFor(() => runtime.v7StopControl.status().stopped === true, { label: 'runtime reports Stopped after the real task outcome' });
    await sleep(250);
    const beforeRefreshAfterRelease = await viewState();
    check('no-optimistic.after-release-ui-still-not-auto-stopped', beforeRefreshAfterRelease.display === 'stopping' && beforeRefreshAfterRelease.stopped === 'false', `after worker release, before explicit refresh: display=${beforeRefreshAfterRelease.display} stopped=${beforeRefreshAfterRelease.stopped}`);
    await refreshStop();
    await page.waitForFunction(() => document.querySelector('[data-v7stop-view="1"]')?.getAttribute('data-v7stop-display') === 'stopped', null, { timeout: 20000 });
    state = await viewState();
    check('stopped.only-after-server-view-refresh', state.display === 'stopped' && state.stopped === 'true' && state.label === 'Stopped', `display=${state.display} stopped=${state.stopped} label=${state.label}`, { contract: true });
    evidence.states.push({ step: 'stopped-after-worker-outcome', at: new Date().toISOString(), view: state });
    const postReleaseStopped = await page.evaluate(() => window.__w384Transitions.filter((t) => t.stopped === 'true').length);
    const transitionRecord = await page.evaluate(() => window.__w384Transitions);
    evidence.stoppedTransitions = { transitionsSeen: transitionRecord.length, stoppedTrueCount: postReleaseStopped, releasedAt, sample: transitionRecord.slice(-25) };
    await scrollToStop();
    await shot(`${SCREENSHOT_PREFIX}stopped-desktop-1440.png`);

    // --- declared pending effect blocks resume ----------------------------------
    await page.fill('#v7stop-task-id', taskId);
    await page.fill('#v7stop-effect-id', 'eff-w384-unresolved-1');
    await page.selectOption('#v7stop-classification', 'pending');
    await page.fill('#v7stop-effect-label', 'W384 synthetic remote write receipt unknown');
    const pEffect = page.waitForResponse((r) => r.url().endsWith('/api/v1/v7/stop-control/effect') && r.request().method() === 'POST');
    await page.locator('#v7stop-effect-btn').click();
    const rEffect = await pEffect;
    if (rEffect.status() !== 200) throw new Error(`effect expected 200 got ${rEffect.status()}`);
    await page.waitForFunction(() => document.querySelector('[data-v7stop-view="1"]')?.getAttribute('data-v7stop-display') === 'reconciling', null, { timeout: 20000 });
    state = await viewState();
    check('blocked-resume.effect-pending-reconciling-not-stopped', state.display === 'reconciling' && state.stopped === 'false' && state.label === 'Reconciling' && state.textIncludesNotStopped, `display=${state.display} stopped=${state.stopped}`, { contract: true });
    check('blocked-resume.unresolved-effect-visible', (await page.locator('[data-v7stop-view="1"]').innerText()).includes('eff-w384-unresolved-1'), 'unresolved effect id shown');

    const pPrev = page.waitForResponse((r) => r.url().endsWith('/api/v1/v7/stop-control/preview-resume') && r.request().method() === 'POST');
    await page.locator('#v7stop-preview-btn').click();
    const rPrev = await pPrev;
    if (rPrev.status() !== 200) throw new Error(`preview expected 200 got ${rPrev.status()}`);
    await page.waitForFunction(() => document.querySelector('[data-v7stop-preview="1"]')?.getAttribute('data-v7stop-preview-allowed') === 'false', null, { timeout: 15000 });
    const blocked = await viewState();
    const blockedPreviewText = await page.locator('[data-v7stop-preview="1"]').innerText();
    const blockedNotice = await page.locator('[data-v7stop-resume-unavailable="1"]').innerText().catch(() => '');
    evidence.blockedResume = { view: blocked, previewText: blockedPreviewText.slice(0, 900), unavailableNotice: blockedNotice, composeAfter: await page.evaluate(() => [...document.querySelectorAll('[data-v7stop-preview-blockers="1"] code')].map((c) => c.textContent).slice(0, 20)) };
    check('blocked-resume.preview-allowed-false', blocked.previewAllowed === 'false', `preview allowed=${blocked.previewAllowed}`);
    check('blocked-resume.no-resume-form-or-button', blocked.hasResumeForm === false && (await page.locator('#v7stop-resume-btn').count()) === 0, `hasResumeForm=${blocked.hasResumeForm} resumeBtnCount=${await page.locator('#v7stop-resume-btn').count()}`);
    check('blocked-resume.explained', blockedPreviewText.includes('unresolved_effects') && blockedPreviewText.includes('eff-w384-unresolved-1') && /Resume stays unavailable/i.test(blockedNotice), `blocker codes/text and unavailable notice present (notice="${blockedNotice.slice(0, 160)}")`, { contract: true });
    await scrollToStop('[data-v7stop-preview="1"]');
    await shot(`${SCREENSHOT_PREFIX}reconciling-blocked-resume-desktop-1440.png`);

    // 390 targets with the unresolved-effect pick buttons and preview visible
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(250);
    await scrollToStop();
    const blockedMobile = await auditNow({ contrast: false });
    recordAudit('blocked390', blockedMobile);
    evidence.surfaces.blocked390 = { viewport: blockedMobile.viewport, targets: blockedMobile.targets, overflow: blockedMobile.overflow, controls: blockedMobile.controls.length };
    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(200);
    await scrollToStop();

    // --- reconcile (real) -> stopped; repeat reconcile -> REAL 409 ---------------
    await page.selectOption('#v7stop-reconcile-outcome', 'not_applied');
    await page.fill('#v7stop-evidence', 'W384 evidence: provider dashboard shows no write for eff-w384-unresolved-1.');
    const pRec = page.waitForResponse((r) => r.url().endsWith('/api/v1/v7/stop-control/reconcile') && r.request().method() === 'POST');
    await page.locator('#v7stop-reconcile-btn').click();
    const rRec = await pRec;
    if (rRec.status() !== 200) throw new Error(`reconcile expected 200 got ${rRec.status()}`);
    await page.waitForFunction(() => document.querySelector('[data-v7stop-view="1"]')?.getAttribute('data-v7stop-display') === 'stopped', null, { timeout: 20000 });
    check('reconcile.view-stopped-after-evidence', (await viewState()).stopped === 'true', 'after reconcile with evidence the server view is stopped=true');
    await page.fill('#v7stop-evidence', 'W384 repeated reconcile attempt — expect a refusal.');
    const p409 = page.waitForResponse((r) => r.url().endsWith('/api/v1/v7/stop-control/reconcile') && r.request().method() === 'POST');
    await page.locator('#v7stop-reconcile-btn').click();
    const r409 = await p409;
    const b409 = await r409.json().catch(() => ({}));
    await page.waitForSelector('[data-v7stop-error="action"]', { state: 'visible', timeout: 10000 });
    const err409 = await errorState('action');
    evidence.serverErrors.real409 = { request: 'repeat reconcile for an already-reconciled effect', status: r409.status(), code: b409.code, alertRole: err409?.role, alertStatusAttr: err409?.status, activeId: err409?.activeId, alertInViewport: err409?.inViewport, alertText: err409?.text };
    check('server-409.real-status', r409.status() === 409 && b409.code === 'stop/effect-already-reconciled', `repeat reconcile -> ${r409.status()} ${b409.code}`);
    check('server-409.role-alert', err409?.role === 'alert' && err409?.status === '409' && err409?.code === 'stop/effect-already-reconciled', `role=${err409?.role} statusAttr=${err409?.status} codeAttr=${err409?.code}`);
    check('server-409.alert-focused-and-visible', err409?.activeInsideAlert === true && err409?.activeInsideStop === true && err409?.inViewport === true, `focused=${err409?.activeInsideAlert} insideStop=${err409?.activeInsideStop} inViewport=${err409?.inViewport} activeId=${JSON.stringify(err409?.activeId)}`);
    check('server-409.no-optimistic-view-change', (await viewState()).stopped === 'true', 'view was not changed by the refused reconcile');

    // --- preview allowed -> resume form -----------------------------------------
    const pPrev2 = page.waitForResponse((r) => r.url().endsWith('/api/v1/v7/stop-control/preview-resume') && r.request().method() === 'POST');
    await page.locator('#v7stop-preview-btn').click();
    const rPrev2 = await pPrev2;
    if (rPrev2.status() !== 200) throw new Error(`preview2 expected 200 got ${rPrev2.status()}`);
    await page.waitForFunction(() => document.querySelector('[data-v7stop-preview="1"]')?.getAttribute('data-v7stop-preview-allowed') === 'true' && Boolean(document.querySelector('[data-v7stop-resume-form="1"]')), null, { timeout: 15000 });
    const staleAlert = await errorState('action');
    evidence.staleErrorAfterSuccessfulPreview = staleAlert;
    check('error.cleared-after-successful-preview', staleAlert === null, `action error still present after an allowed preview: ${staleAlert ? staleAlert.text.slice(0, 160) : 'none'}`);
    if (staleAlert) {
      finding({
        severity: 'low', category: 'error-feedback', selector: '[data-v7stop-error="action"]', title: 'A previous 409 error stays visible after a subsequent preview succeeds',
        detail: `After the real 409 (stop/effect-already-reconciled), a new allowed preview was obtained without a refresh. The old role=alert ("The runtime refused the change … 409") remained in the DOM (${staleAlert.text.slice(0, 220)}) alongside the fresh allowed preview, because previewV7StopResume does not clear s.actionError. A manual refresh cleared it.`,
        remedy: 'Clear stale actionError at the start of a successful preview request (or dim it as history) so the current outcome is not mixed with an earlier refusal.',
      });
    }
    await refreshStop();
    state = await viewState();
    const refreshedAllowed = state.previewAllowed === 'true' && state.hasResumeForm === true && (await page.locator('[data-v7stop-error="action"]').count()) === 0;
    check('preview.refresh-keeps-allowed-form-and-clears-stale-error', refreshedAllowed, `after refresh: previewAllowed=${state.previewAllowed} hasResumeForm=${state.hasResumeForm} errors=${state.errorKinds}`);

    // reauth labels + no prefill
    const reauth = await page.evaluate(() => ['#v7stop-reauth-id', '#v7stop-reauth-granted', '#v7stop-reauth-expires', '#v7stop-reauth-digest'].map((sel) => {
      const el = document.querySelector(sel);
      return {
        sel, exists: Boolean(el), value: el?.value ?? null, type: el?.type ?? null,
        labelText: el && el.labels ? [...el.labels].map((l) => l.innerText.replace(/\s+/g, ' ').trim().slice(0, 120)) : [],
        requiredAttr: el?.required === true, ariaRequired: el?.getAttribute('aria-required'), autocomplete: el?.getAttribute('autocomplete'), spellcheck: el?.getAttribute('spellcheck'),
      };
    }));
    const confirmCheckbox = await page.evaluate(() => {
      const el = document.querySelector('#v7stop-resume-confirm');
      return el ? { exists: true, checked: el.checked, labelText: [...(el.labels || [])].map((l) => l.innerText.replace(/\s+/g, ' ').trim().slice(0, 200)), requiredAttr: el.required === true, ariaRequired: el.getAttribute('aria-required') } : { exists: false };
    });
    const resumeLegend = await page.evaluate(() => document.querySelector('[data-v7stop-resume-form="1"] legend')?.innerText || '');
    state = await viewState();
    const previewDigest = state.digest;
    evidence.reauth = { fields: reauth, checkbox: confirmCheckbox, legend: resumeLegend, previewDigest };
    check('reauth.four-labelled-fields', reauth.every((f) => f.exists && f.labelText.length > 0 && f.labelText.join(' ').length > 3), JSON.stringify(reauth.map((f) => ({ sel: f.sel, exists: f.exists, labels: f.labelText }))), { contract: true });
    check('reauth.no-prefill', reauth.every((f) => f.value === '') && confirmCheckbox.exists && confirmCheckbox.checked === false, `values=${JSON.stringify(reauth.map((f) => f.value))} checkbox.checked=${confirmCheckbox.checked}`, { contract: true });
    check('reauth.checkbox-labelled', confirmCheckbox.exists && confirmCheckbox.labelText.join(' ').includes('I explicitly confirm this resume'), `label="${(confirmCheckbox.labelText || []).join(' ').slice(0, 160)}"`);
    check('reauth.digest-is-preview-digest', /^[0-9a-f]{64}$/.test(previewDigest), `digest length=${previewDigest.length}`);
    evidence.reauth.requiredProgrammatic = reauth.every((f) => f.requiredAttr || f.ariaRequired) && (confirmCheckbox.requiredAttr || Boolean(confirmCheckbox.ariaRequired));
    check('reauth.required-programmatic', evidence.reauth.requiredProgrammatic === true, `required or aria-required on all 4 reauth fields + checkbox: ${JSON.stringify({ fields: reauth.map((f) => ({ sel: f.sel, required: f.requiredAttr, ariaRequired: f.ariaRequired })), checkbox: { required: confirmCheckbox.requiredAttr, ariaRequired: confirmCheckbox.ariaRequired } })}`);
    if (!evidence.reauth.requiredProgrammatic) {
      finding({
        severity: 'low', category: 'forms', selector: '[data-v7stop-resume-form="1"]', title: 'Reauthorization "required" inputs are only marked by label text, not HTML/ARIA required',
        detail: `All four reauth fields and the explicit checkbox rely on the visible label suffix "(required)" and custom JS validation; requiredAttr=false and aria-required is absent on every one (checkbox too). Accessible names do contain the word "required", so the instruction is announced, but programmatic validity (required/aria-required) is absent.`,
        remedy: 'Add aria-required="true" (or required where native validation is acceptable) and aria-describedby for the consequence text where useful.',
      });
    }

    // 390 targets with the resume form visible
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(250);
    await scrollToStop();
    const resumeMobile = await auditNow({ contrast: true });
    recordAudit('resumeForm390', resumeMobile);
    evidence.surfaces.resumeForm390 = { viewport: resumeMobile.viewport, targets: resumeMobile.targets, overflow: resumeMobile.overflow, fields: resumeMobile.fields.length };
    await scrollToStop('[data-v7stop-resume-form="1"]');
    await shot(`${SCREENSHOT_PREFIX}resume-form-mobile-390.png`);
    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(200);
    await scrollToStop();

    // fill a FRESH reauthorization record explicitly (times local in the browser).
    const times = await page.evaluate(() => {
      const pad = (n) => String(n).padStart(2, '0');
      const f = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
      const now = new Date();
      return { granted: f(now), expires: f(new Date(now.getTime() + 10 * 60 * 1000)) };
    });
    await page.fill('#v7stop-reauth-id', 'w384-reauth-1');
    await page.fill('#v7stop-reauth-granted', times.granted);
    await page.fill('#v7stop-reauth-expires', times.expires);
    await page.fill('#v7stop-reauth-digest', previewDigest);
    await page.check('#v7stop-resume-confirm');
    await page.locator('#v7stop-resume-btn').click();
    await page.waitForSelector('[data-v7stop-dialog="resume"]', { state: 'visible', timeout: 10000 });
    const resumeDialog = await dialogSnapshot();
    evidence.dialogs.resume = resumeDialog;
    const resumeConsequences = ['never restarts cancelled work', 'never reverses completed effects', 'runtime refuses a stale digest'].every((t) => resumeDialog.text.includes(t));
    check('dialog.resume.semantics', resumeDialog.visible && resumeDialog.role === 'dialog' && resumeDialog.ariaModal === 'true' && Boolean(resumeDialog.label) && resumeDialog.h2.length === 1, `role=${resumeDialog.role} aria-modal=${resumeDialog.ariaModal} label="${resumeDialog.label}"`);
    check('dialog.resume.safe-default-focus', resumeDialog.activeId === 'v7stop-dialog-cancel' && resumeDialog.activeId !== 'v7stop-dialog-confirm', `activeId=${resumeDialog.activeId} confirmClass=${resumeDialog.confirmClass}`, { contract: true });
    check('dialog.resume.consequences-and-exact-digest', resumeConsequences && resumeDialog.text.includes(previewDigest) && resumeDialog.text.includes('w384-reauth-1'), `consequences=${resumeConsequences} digestShown=${resumeDialog.text.includes(previewDigest)} reauthIdShown=${resumeDialog.text.includes('w384-reauth-1')}`, { contract: true });
    check('dialog.resume.background-inert', resumeDialog.appInert === true && resumeDialog.appAriaHidden === 'true', `appInert=${resumeDialog.appInert} ariaHidden=${resumeDialog.appAriaHidden}`);
    const resumeDialogContrast = await page.evaluate(collectStopAuditInPage, { rootSelector: '#v3-modal-box', contrast: true });
    evidence.dialogs.resumeContrastLight = { checked: resumeDialogContrast.contrast.checked, failureCount: resumeDialogContrast.contrast.failureCount, failures: resumeDialogContrast.contrast.failures.slice(0, 5) };
    check('dialog.resume.contrast-light', resumeDialogContrast.contrast.checked > 5 && resumeDialogContrast.contrast.failureCount === 0, `${resumeDialogContrast.contrast.checked} text nodes, ${resumeDialogContrast.contrast.failureCount} failures`);
    await shot(`${SCREENSHOT_PREFIX}resume-confirm-desktop-1440.png`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#v3-modal').hidden === true, null, { timeout: 10000 });
    await sleep(80);
    const afterEscapeResume = await active();
    evidence.dialogs.resumeAfterEscape = afterEscapeResume;
    check('dialog.resume.escape-returns-exact-opener', afterEscapeResume.id === 'v7stop-resume-btn', `activeId=${afterEscapeResume.id}`, { contract: true });

    // reopen; emulate the real runtime's 409 stale-digest envelope for the first confirm.
    await page.locator('#v7stop-resume-btn').click();
    await page.waitForSelector('[data-v7stop-dialog="resume"]', { state: 'visible', timeout: 10000 });
    let emulateStale = true;
    const staleRoute = async (route) => {
      if (emulateStale && route.request().method() === 'POST') {
        emulateStale = false;
        return route.fulfill({
          status: 409, contentType: 'application/json',
          headers: { 'access-control-allow-origin': '*' },
          body: JSON.stringify({ error: 'reauthorization digest does not match the current preview (W384 audit-emulated refusal)', code: 'stop/reauthorization-stale', details: { expected: 'w384 audit-emulated-digest', actual: previewDigest } }),
        });
      }
      return route.continue();
    };
    await page.route('**/api/v1/v7/stop-control/resume', staleRoute);
    const pStale = page.waitForResponse((r) => r.url().endsWith('/api/v1/v7/stop-control/resume') && r.request().method() === 'POST');
    await page.locator('#v7stop-dialog-confirm').click();
    const rStale = await pStale;
    if (rStale.status() !== 409) throw new Error(`emulated stale expected 409 got ${rStale.status()}`);
    await sleep(350);
    const staleState = await page.evaluate(() => {
      const modal = document.querySelector('#v3-modal'); const box = document.querySelector('#v3-modal-box');
      const err = document.querySelector('[data-v7stop-error="action"]');
      const app = document.querySelector('#v3-app');
      const ar = err?.getBoundingClientRect();
      let topEl = null;
      if (err && ar && ar.width > 0) {
        const x = Math.min(window.innerWidth - 2, Math.max(0, ar.left + 5)); const y = Math.min(window.innerHeight - 2, Math.max(0, ar.top + 5));
        const c = document.elementFromPoint(x, y); topEl = c ? (c.id || c.tagName) : null;
      }
      return {
        modalOpen: modal ? !modal.hidden : null, dialogStillShowsConfirm: box ? box.innerText.includes('Confirm resume') : null,
        alertExists: Boolean(err), alertText: (err?.innerText || '').replace(/\s+/g, ' ').slice(0, 300), alertRole: err?.getAttribute('role') || null,
        alertStatus: err?.getAttribute('data-v7stop-error-status') || null, alertCode: err?.getAttribute('data-v7stop-error-code') || null,
        alertInsideAriaHidden: Boolean(err?.closest('[aria-hidden="true"]')), alertInsideInert: Boolean(err?.closest('[inert]')),
        alertRect: ar ? { top: Math.round(ar.top), bottom: Math.round(ar.bottom), width: Math.round(ar.width), height: Math.round(ar.height) } : null,
        alertRectInViewport: ar ? (ar.bottom > 0 && ar.top < window.innerHeight) : null, alertHitElement: topEl,
        activeId: document.activeElement?.id || null, activeInsideDialog: Boolean(document.activeElement?.closest('#v3-modal-box')),
        activeInsideAlert: Boolean(document.activeElement?.closest?.('[role="alert"]')),
        alertInsideModal: Boolean(err?.closest('#v3-modal-box')),
        alertInsideDialogError: Boolean(err?.closest('[data-v7stop-dialog-error="1"]')),
        alertFocused: Boolean(err && (document.activeElement === err || err.contains(document.activeElement))),
        backgroundActionErrors: document.querySelectorAll('#v3-app [data-v7stop-error="action"]').length,
        boxDescribedby: box ? (box.getAttribute('aria-describedby') || null) : null,
        describedbyLinkedToAlert: (() => { const id = box?.getAttribute('aria-describedby') || ''; const f = id ? document.getElementById(id) : null; return Boolean(f && err && f.contains(err)); })(),
        dialogShowsRefusal: /stop\/reauthorization-stale|runtime refused the change|W384 audit-emulated refusal/i.test(box?.innerText || ''),
        appInert: app?.inert, appAriaHidden: app?.getAttribute('aria-hidden'),
        viewStopped: document.querySelector('[data-v7stop-view="1"]')?.getAttribute('data-v7stop-stopped'),
      };
    });
    evidence.emulatedModal409 = { request: 'emulated 409 stop/reauthorization-stale while resume step-up dialog is open', emulatedResponse: true, realServer: false, snapshot: staleState };
    check('server-error.modal-409.alert-in-role', staleState.alertRole === 'alert' && staleState.alertExists && staleState.alertStatus === '409' && staleState.alertCode === 'stop/reauthorization-stale', `role=${staleState.alertRole} status=${staleState.alertStatus} code=${staleState.alertCode}`);
    check('server-error.modal-409.dialog-still-open', staleState.modalOpen === true, `modalOpen=${staleState.modalOpen}`);
    // w388 renders the refusal INSIDE the still-open step-up dialog: the
    // alert is not in the inert/aria-hidden background, it is visible, focused
    // and referenced by the dialog's aria-describedby. The old predicate
    // required modalOpen === false; that is now a valid inline alternative.
    const modalAlertInlineOk = staleState.modalOpen === true && staleState.alertExists === true
      && staleState.alertInsideModal === true && staleState.alertInsideDialogError === true
      && staleState.alertInsideAriaHidden === false && staleState.alertInsideInert === false
      && staleState.alertRectInViewport === true && staleState.dialogShowsRefusal === true
      && staleState.alertFocused === true && staleState.describedbyLinkedToAlert === true;
    check('server-error.modal-409.alert-reachable-and-visible', modalAlertInlineOk, `dialogOpen=${staleState.modalOpen} alertInModal=${staleState.alertInsideModal} alertInDialogError=${staleState.alertInsideDialogError} alertClosestAriaHidden=${staleState.alertInsideAriaHidden} alertClosestInert=${staleState.alertInsideInert} alertFocused=${staleState.alertFocused} describedby=${JSON.stringify(staleState.boxDescribedby)} describedbyLinkedToAlert=${staleState.describedbyLinkedToAlert} dialogShowsRefusal=${staleState.dialogShowsRefusal} alertRectInViewport=${staleState.alertRectInViewport} hit=${staleState.alertHitElement}`);
    check('server-error.modal-409.alert-focused-inside-dialog', staleState.alertFocused === true && staleState.activeInsideDialog === true && staleState.activeInsideAlert === true && staleState.activeId === null, `activeId=${JSON.stringify(staleState.activeId)} activeInsideDialog=${staleState.activeInsideDialog} activeInsideAlert=${staleState.activeInsideAlert} alertFocused=${staleState.alertFocused}`);
    check('server-error.modal-409.no-inert-background-duplicate', staleState.backgroundActionErrors === 0, `#v3-app [data-v7stop-error="action"] count while the dialog is open: ${staleState.backgroundActionErrors} (expect 0 — no inert/aria-hidden duplicate)`);
    if (!modalAlertInlineOk) {
      finding({
        severity: 'high', category: 'modal-error-feedback', selector: '#v3-modal-box / [data-v7stop-error="action"]', title: 'A refused confirmation (409) leaves the step-up dialog open without a reachable, focused inline role=alert error',
        detail: `After confirming the resume dialog, an emulated 409 stop/reauthorization-stale arrives. The dialog stays open (dialogOpen=${staleState.modalOpen}); expected the refusal inside #v3-modal-box as a focused role=alert referenced by aria-describedby, with no inert background duplicate. Measured: alertExists=${staleState.alertExists} alertInsideModal=${staleState.alertInsideModal} alertInsideDialogError=${staleState.alertInsideDialogError} alertClosestAriaHidden=${staleState.alertInsideAriaHidden} closestInert=${staleState.alertInsideInert} alertRectInViewport=${staleState.alertRectInViewport} hit=${staleState.alertHitElement} alertFocused=${staleState.alertFocused} activeInsideDialog=${staleState.activeInsideDialog} activeInsideAlert=${staleState.activeInsideAlert} activeId=${JSON.stringify(staleState.activeId)} describedby=${JSON.stringify(staleState.boxDescribedby)} describedbyLinkedToAlert=${staleState.describedbyLinkedToAlert} backgroundActionErrors=${staleState.backgroundActionErrors} dialogShowsRefusal=${staleState.dialogShowsRefusal}. The request/response status was a real error envelope; the 409 was injected by route.fulfill and labelled emulated.`,
        remedy: 'On a failed confirm, either render the role=alert error inside #v3-modal-box (with focus moved to it / aria-describedby) or close the dialog and focus the section-level alarm. Do not repaint an inert, aria-hidden background and leave the dialog unchanged.',
        evidence: staleState,
      });
    }

    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#v3-modal').hidden === true, null, { timeout: 10000 });
    await sleep(120);
    const afterStaleEsc = await active();
    const alertAfterStaleEsc = await errorState('action');
    evidence.emulatedModal409.afterEscape = { active: afterStaleEsc, alert: alertAfterStaleEsc };
    check('server-error.modal-409.after-escape-alert-now-in-dom', alertAfterStaleEsc?.role === 'alert', `after Escape: activeId=${afterStaleEsc.id} alertInViewport=${alertAfterStaleEsc?.inViewport}`);
    await page.unroute('**/api/v1/v7/stop-control/resume', staleRoute);

    // retry the same fresh reauth against the REAL server (nothing changed) -> 200.
    await page.locator('#v7stop-resume-btn').click();
    await page.waitForSelector('[data-v7stop-dialog="resume"]', { state: 'visible', timeout: 10000 });
    const pResume = page.waitForResponse((r) => r.url().endsWith('/api/v1/v7/stop-control/resume') && r.request().method() === 'POST');
    await page.locator('#v7stop-dialog-confirm').click();
    const rResume = await pResume;
    if (rResume.status() !== 200) throw new Error(`resume expected 200 got ${rResume.status()}: ${await rResume.text()}`);
    const resumeBody = await rResume.json();
    await page.waitForFunction(() => document.querySelector('[data-v7stop-view="1"]')?.getAttribute('data-v7stop-display') === 'active', null, { timeout: 20000 });
    await sleep(200);
    state = await viewState();
    const afterResumeActive = await active();
    const burned = await page.evaluate(() => ({ formPresent: Boolean(document.querySelector('[data-v7stop-resume-form="1"]')), idValue: document.querySelector('#v7stop-reauth-id')?.value ?? null }));
    evidence.states.push({ step: 'resumed-active', at: new Date().toISOString(), view: state, response: { resumed: resumeBody.resumed, releasedBarrierIds: resumeBody.releasedBarrierIds } });
    evidence.afterResume = { active: afterResumeActive, burned, focusInsideStop: afterResumeActive.insideStop };
    check('resume.view-active-not-stopped', state.display === 'active' && state.stopped === 'false' && resumeBody.resumed === true, `display=${state.display} stopped=${state.stopped} resumed=${resumeBody.resumed}`, { contract: true });
    check('resume.reauth-draft-burned', burned.formPresent === false || burned.idValue === '' || burned.idValue === null, `formPresent=${burned.formPresent} reauthId=${JSON.stringify(burned.idValue)}`);
    check('resume.action-notice-announced', /Resume accepted/i.test(state.actionNotice || ''), (state.actionNotice || '').slice(0, 240));
    check('resume.success-focus-target', !afterResumeActive.isBody && afterResumeActive.insideStop, `after successful resume: activeId=${JSON.stringify(afterResumeActive.id)} tag=${afterResumeActive.tag} isBody=${afterResumeActive.isBody} insideStop=${afterResumeActive.insideStop}`);
    if (focusAfterRead?.id !== 'v7stop-refresh-btn' || emAfterConfirm.active.id !== 'v7stop-request-btn' || afterResumeActive.isBody || !afterResumeActive.insideStop) {
      finding({
        severity: 'medium', category: 'focus-management', selector: '#v7stop-refresh-btn / #v7stop-request-btn / #v7stop-resume-btn / #v7stop-dialog-confirm', title: 'Stop Control repaints that disable or remove the active control drop keyboard focus to <body>',
        detail: `Measured document.activeElement after four completed interactions: (1) after the initial Check stop control status read -> <${focusAfterRead?.tag}> id=${JSON.stringify(focusAfterRead?.id)} isBody=${focusAfterRead?.isBody} (the loading paint renders #v7stop-refresh-btn disabled, so the repaint's getElementById(activeId).focus() cannot take); (2) after the real emergency confirm returned 201 and the dialog closed -> <${emAfterConfirm.active.tag}> id=${JSON.stringify(emAfterConfirm.active.id)} isBody=${emAfterConfirm.active.isBody}, not the opener #v7stop-request-btn; (3) after the real 200 resume response -> <${afterResumeActive.tag}> id=${JSON.stringify(afterResumeActive.id)} (isBody=${afterResumeActive.isBody}, insideStop=${afterResumeActive.insideStop}) and the resume form/#v7stop-resume-btn is removed by that repaint; (4) after the real 400/409/503 responses -> BODY (see the error-focus finding). Mechanism (code read + DOM evidence): while busy the section repaints and the active button is disabled/removed; paintSettingsV7ControlsPanel only restores by activeId, closeModal() resolves an opener by id that is still disabled in the old DOM so focus() does not take, and the follow-up repaint sees activeId=null. The success notice is role=status at the top of the section but focus is not moved to it or the heading. Escape from either dialog DOES return focus to the exact opener (verified separately).`,
        remedy: 'After any repaint that turns the active control disabled or removes it, move focus deliberately to a stable target (e.g. [data-v7stop-action-notice]/the error summary tabindex=-1 or the section heading), or re-enable/repaint first and then focus the resolved opener. The removed resume opener must use a fallback status target.',
      });
    }
    await scrollToStop();
    await shot(`${SCREENSHOT_PREFIX}resumed-active-desktop-1440.png`);

    // --- Arabic RTL --------------------------------------------------------------
    await page.evaluate(() => { const b = document.querySelector('[data-locale-set="ar"]'); if (b) b.click(); });
    await page.waitForFunction(() => document.documentElement.lang === 'ar' && document.documentElement.dir === 'rtl', null, { timeout: 10000 }).catch(() => {});
    await sleep(250);
    await scrollToStop();
    const rtl = await page.evaluate(() => {
      const sec = document.querySelector('[data-v7-section="stop-control"]');
      const view = document.querySelector('[data-v7stop-view="1"]');
      return {
        htmlLang: document.documentElement.lang, htmlDir: document.documentElement.dir,
        bodyDir: getComputedStyle(document.body).direction, viewDir: getComputedStyle(document.querySelector('#v3-view')).direction,
        stopDir: sec ? getComputedStyle(sec).direction : null,
        docScrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth,
        stopViewPresent: Boolean(view), stopDisplay: view?.getAttribute('data-v7stop-display') || null,
        stopHeading: document.querySelector('#v3-v7-stop-control-title')?.innerText || null,
        ltrIdentifiers: [...(sec ? sec.querySelectorAll('[dir="ltr"]') : [])].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).map((el) => ({ tag: el.tagName.toLowerCase(), id: el.id || null })),
      };
    });
    evidence.rtl = rtl;
    check('rtl.arabic-sets-html-lang-dir', rtl.htmlLang === 'ar' && rtl.htmlDir === 'rtl', `lang=${rtl.htmlLang} dir=${rtl.htmlDir}`, { contract: true });
    check('rtl.stop-section-direction-rtl', rtl.stopDir === 'rtl' && rtl.viewDir === 'rtl', `stopDir=${rtl.stopDir} viewDir=${rtl.viewDir} bodyDir=${rtl.bodyDir}`, { contract: true });
    check('rtl.no-horizontal-overflow', rtl.docScrollWidth <= rtl.innerWidth + 1, `scrollWidth=${rtl.docScrollWidth} innerWidth=${rtl.innerWidth}`);
    check('rtl.stop-view-survives-locale-switch', rtl.stopViewPresent && rtl.stopDisplay === 'active', `present=${rtl.stopViewPresent} display=${rtl.stopDisplay}`);
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(250);
    await scrollToStop();
    const rtlMobile = await auditNow({ contrast: false });
    evidence.surfaces.rtl390 = { ...rtlMobile, contrast: undefined };
    recordAudit('rtl390', rtlMobile);
    await shot(`${SCREENSHOT_PREFIX}rtl-ar-390.png`);
    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(200);
    await page.evaluate(() => { const b = document.querySelector('[data-locale-set="en"]'); if (b) b.click(); });
    await page.waitForFunction(() => document.documentElement.lang === 'en' && document.documentElement.dir !== 'rtl', null, { timeout: 10000 }).catch(() => {});
    await sleep(250);
    const backEn = await page.evaluate(() => ({ lang: document.documentElement.lang, dir: document.documentElement.dir, view: document.querySelector('[data-v7stop-view="1"]')?.getAttribute('data-v7stop-display') || null }));
    check('rtl.switch-back-en', backEn.lang === 'en' && backEn.dir !== 'rtl' && backEn.view === 'active', JSON.stringify(backEn));

    // --- Help `?` is read-only: no stop action, no stop request -------------------
    const helpTriggers = await page.evaluate(() => [...document.querySelectorAll('[data-help-trigger]')].filter((el) => {
      const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden';
    }).map((el) => ({ id: el.id || null, text: (el.innerText || '').trim().slice(0, 40), inStop: Boolean(el.closest('[data-v7-section="stop-control"]')) })));
    const insideHelpTriggers = helpTriggers.filter((h) => h.inStop);
    evidence.help = { triggersOnPage: helpTriggers.length, triggersInsideStop: insideHelpTriggers.length, insideSample: insideHelpTriggers.slice(0, 10) };
    // w388 registered contextual Stop Control Help hooks: the pre-read
    // section has visible `?` triggers (14 at the active state in the fixed
    // build). The old zero-hook assertion is the stale baseline.
    check('help.contextual-hooks-inside-stop-control', insideHelpTriggers.length > 0, `visible [data-help-trigger] inside Stop Control: ${insideHelpTriggers.length} of ${helpTriggers.length} on page (w384 baseline: 0)`);
    if (insideHelpTriggers.length === 0) {
      finding({
        severity: 'low', category: 'help-coverage', selector: STOP_SELECTOR, title: 'The new Stop Control section has no contextual Help (`?`) hook',
        detail: `At audit time ${helpTriggers.length} visible [data-help-trigger] controls existed on the settings page, none inside [data-v7-section="stop-control"]. w368's handoff states no new contextual Help hook was registered for the stop-control ledger (the legacy emergency topics do not cover pause/drain/cancel/ack/effect/reconcile/resume). The section explains itself inline; this is a coverage gap, not a failed control.`,
        remedy: 'Register a read-only help topic for stop-control and its terms (cooperative only, ack vs outcome, unresolved effects, fresh reauth), then add the existing ? trigger to the section heading. Keep the Help path free of any stop POST (see the read-only check below).',
      });
    }
    // Prefer an in-section trigger for the read-only check: opening the new
    // Stop Control `?` must not post anything or change the ledger view.
    const helpTrigger = insideHelpTriggers[0] || helpTriggers.find((h) => !h.inStop);
    const stopBeforeHelp = stopRequests.length;
    const stateBeforeHelp = await viewState();
    if (helpTrigger) {
      const helpTriggerUsed = await page.evaluate((preferInside) => {
        const visible = [...document.querySelectorAll('[data-help-trigger]')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
        const el = preferInside ? visible.find((e) => e.closest('[data-v7-section="stop-control"]')) : visible.find((e) => !e.closest('[data-v7-section="stop-control"]'));
        if (!el) return null;
        const info = { text: (el.getAttribute('aria-label') || el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80), inStop: Boolean(el.closest('[data-v7-section="stop-control"]')) };
        el.click();
        return info;
      }, Boolean(helpTrigger.inStop));
      await page.waitForSelector('#v3-help-center:not([hidden]) [data-help-dialog]', { state: 'visible', timeout: 10000 });
      await sleep(300);
      const helpOpen = await page.evaluate(() => ({ dialog: Boolean(document.querySelector('#v3-help-center:not([hidden]) [data-help-dialog]')), title: document.querySelector('#v3-help-title')?.innerText || null }));
      const stateDuringHelp = await viewState();
      check('help.trigger-opens-helper', helpOpen.dialog === true, `help dialog visible; title="${helpOpen.title}"`);
      check('help.does-not-trigger-stop-action', stopRequests.length === stopBeforeHelp && stateDuringHelp.display === (stateBeforeHelp?.display || 'active') && stateDuringHelp.stopped === (stateBeforeHelp?.stopped || 'false'), `stop requests during Help: ${stopRequests.length - stopBeforeHelp}; view before=${stateBeforeHelp?.display}/${stateBeforeHelp?.stopped} after=${stateDuringHelp?.display}/${stateDuringHelp?.stopped}`, { contract: true });
      await page.evaluate(() => { const c = document.querySelector('#v3-help-center [data-help-close]'); if (c) c.click(); });
      await page.waitForFunction(() => { const h = document.querySelector('#v3-help-center'); return !h || h.hidden; }, null, { timeout: 10000 }).catch(() => {});
      await sleep(200);
      const stateAfterHelp = await viewState();
      check('help.after-close-stop-state-unchanged', stateAfterHelp?.display === stateBeforeHelp?.display && stateAfterHelp?.stopped === stateBeforeHelp?.stopped, `after help: ${stateAfterHelp?.display}/${stateAfterHelp?.stopped}`);
      evidence.help.triggerUsed = helpTriggerUsed || helpTrigger;
    } else {
      check('help.trigger-opens-helper', false, 'no visible help trigger outside Stop Control to test');
    }

    // --- REAL 503: corrupt the temp SQLite state row (runtime fails closed) then restore --
    await scrollToStop();
    const stopKey = 'v7.stopControl.state.v1';
    const savedStateRow = runtime.db.prepare('SELECT value_json, updated_at FROM workforce_settings WHERE key = ?').get(stopKey);
    if (!savedStateRow) throw new Error('expected a persisted stop-control state row after the owner actions');
    const stateBefore503 = await viewState();
    runtime.db.prepare('UPDATE workforce_settings SET value_json = ?, updated_at = ? WHERE key = ?').run(JSON.stringify({ tamperedForAudit: true, schema: 'w384.tamper' }), new Date().toISOString(), stopKey);
    let r503 = null;
    try {
      const p503 = page.waitForResponse((r) => r.url().includes('/api/v1/v7/stop-control/status') && r.request().method() === 'GET');
      await page.locator('[data-v7stop-refresh]').click();
      r503 = await p503;
      const b503 = await r503.json().catch(() => ({}));
      await page.waitForSelector('[data-v7stop-error="status"]', { state: 'visible', timeout: 10000 });
      await sleep(120);
      const err503 = await errorState('status');
      const viewAfter503 = await viewState();
      const domAfter503 = await page.evaluate(() => ({
        viewPresent: Boolean(document.querySelector('[data-v7stop-view="1"]')),
        formsVisible: document.querySelectorAll('[data-v7stop-request-form], [data-v7stop-task-forms], [data-v7stop-effect-forms], [data-v7stop-preview="1"]').length,
        alertTitle: (document.querySelector('[data-v7stop-error="status"] strong')?.innerText || '').trim(),
        locked: Boolean(document.querySelector('[data-v7-action-error]')),
      }));
      evidence.serverErrors.real503 = { request: 'GET status after tampering the temp SQLite v7.stopControl.state.v1 row', status: r503.status(), code: b503.code, corrupt: b503.corrupt, alert: err503, dom: domAfter503, viewAfter: viewAfter503 };
      check('server-503.real-status-corrupt', r503.status() === 503 && b503.code === 'stop_control/state_corrupt' && b503.corrupt === true, `GET status -> ${r503.status()} ${b503.code} corrupt=${b503.corrupt}`);
      check('server-503.role-alert', err503?.role === 'alert' && err503?.status === '503' && err503?.code === 'stop_control/state_corrupt', `role=${err503?.role} statusAttr=${err503?.status} codeAttr=${err503?.code} title="${domAfter503.alertTitle}"`);
      check('server-503.alert-focused-and-visible', err503?.activeInsideAlert === true && err503?.activeInsideStop === true && err503?.inViewport === true, `focused=${err503?.activeInsideAlert} insideStop=${err503?.activeInsideStop} inViewport=${err503?.inViewport} activeId=${JSON.stringify(err503?.activeId)}`);
      check('server-503.stale-state-cleared', domAfter503.viewPresent === false && domAfter503.formsVisible === 0, `viewPresent=${domAfter503.viewPresent} formsVisible=${domAfter503.formsVisible} viewState=${viewAfter503 ? 'present' : 'null'}`);
      check('server-503.alert-text-explains-integrity', /integrity check/i.test(err503?.text || '') && /No state is shown/i.test(err503?.text || ''), (err503?.text || '').slice(0, 320));
      evidence.serverErrors.real503.alertInViewport = err503?.inViewport;
      evidence.serverErrors.real503.activeId = err503?.activeId;
      if (err503 && err503.activeId !== null && !err503.inViewport) {
        finding({
          severity: 'low', category: 'error-feedback', selector: '[data-v7stop-error="status"]', title: 'The 503 integrity alert is announced but focus stays on Refresh and the alert may be off-screen',
          detail: `After the real 503 stop_control/state_corrupt: role=alert, status attr=503, code attr=stop_control/state_corrupt, stale state cleared. activeId=${err503.activeId}, alertInViewport=${err503.inViewport}. Same non-modal focus pattern as the 400/409.`,
          remedy: 'Move focus to the error summary or scroll it into view for sighted keyboard users; keep role=alert.',
        });
      }
    } finally {
      runtime.db.prepare('UPDATE workforce_settings SET value_json = ?, updated_at = ? WHERE key = ?').run(savedStateRow.value_json, savedStateRow.updated_at, stopKey);
    }
    await refreshStop();
    await page.waitForSelector('[data-v7stop-view="1"]', { state: 'visible', timeout: 20000 });
    const recovered = await viewState();
    check('server-503.recovers-after-state-restored', recovered.display === stateBefore503?.display && recovered.errorKinds.length === 0, `before=${stateBefore503?.display}/${stateBefore503?.stopped} after restore=${recovered?.display}/${recovered?.stopped} errors=${JSON.stringify(recovered?.errorKinds)}`);

    // --- negative control: injected nameless button must be detected + removed ---
    await scrollToStop();
    const baselineAudit = await auditNow({ contrast: false });
    const baselineNameless = baselineAudit.nameless.length;
    await page.evaluate((sel) => {
      const root = document.querySelector(sel);
      const b = document.createElement('button');
      b.id = 'w384-negative-control-nameless';
      b.type = 'button';
      b.setAttribute('style', 'display:inline-block;padding:8px 12px;min-height:24px;min-width:24px;');
      root.prepend(b);
    }, STOP_SELECTOR);
    const withInjected = await auditNow({ contrast: false });
    const detected = withInjected.nameless.some((n) => n.selector === '#w384-negative-control-nameless' || n.id === 'w384-negative-control-nameless');
    await page.evaluate(() => document.getElementById('w384-negative-control-nameless')?.remove());
    const afterRemoval = await auditNow({ contrast: false });
    evidence.negativeControl = {
      injected: 'synthetic empty <button id="w384-negative-control-nameless" type="button"> (no text, no aria-label/labelledby/title) added via DOM mutation only (not product source)',
      detected: { namelessDetected: detected, namelessCountBefore: baselineNameless, namelessCountWithInjected: withInjected.nameless.length, sample: withInjected.nameless.slice(0, 3) },
      restored: { namelessCountAfterRemoval: afterRemoval.nameless.length, clean: afterRemoval.nameless.length === baselineNameless },
      pureChecker: 'always-on test also validates accessibleNameIssues([{name:""}])',
    };
    check('negative-control.nameless-detected', detected === true, `injected nameless button detected=${detected}; nameless count ${baselineNameless} -> ${withInjected.nameless.length} -> ${afterRemoval.nameless.length}`, { contract: true });
    check('negative-control.restored', afterRemoval.nameless.length === baselineNameless, `nameless count after removal=${afterRemoval.nameless.length} (baseline ${baselineNameless})`, { contract: true });

    // ensure an aria snapshot can be captured for the true accessible tree (informational)
    try {
      evidence.ariaSnapshot = await page.locator(STOP_SELECTOR).ariaSnapshot({ timeout: 5000 });
      evidence.ariaSnapshot = String(evidence.ariaSnapshot).slice(0, 12000);
    } catch (error) {
      evidence.ariaSnapshotError = String(error && error.message || error).slice(0, 300);
    }

    // --- final assertions and summary ------------------------------------------
    const failedContracts = evidence.checks.filter((c) => c.contract && !c.pass);
    const bySeverity = evidence.findings.reduce((acc, f) => { acc[f.severity] = (acc[f.severity] || 0) + 1; return acc; }, {});
    evidence.summary = {
      checks: evidence.checks.length, passed: evidence.checks.filter((c) => c.pass).length, failed: evidence.checks.filter((c) => !c.pass).length,
      contractChecks: evidence.checks.filter((c) => c.contract).length, contractFailed: failedContracts.length,
      findings: evidence.findings.length, findingsBySeverity: bySeverity,
      stopRequestsTotal: stopRequests.length, v7PollsObserved: v7Requests.filter((r) => r.path === '/api/v1/v7/status').length,
      surfacesAudited: Object.keys(evidence.surfaces).length,
    };
    evidence.finalStates = { lastView: state, runtimeDisplay: runtime.v7StopControl.status().display, runtimeStopped: runtime.v7StopControl.status().stopped, legacyEmergencyStatus: null };
    evidence.pageErrors = evidence.diagnostics.pageErrors.slice();
    evidence.auditCompleted = true;

    assert.equal(failedContracts.length, 0, `contract checks failed: ${JSON.stringify(failedContracts.map((c) => ({ id: c.id, detail: c.detail })).slice(0, 6))}`);
    assert.equal(evidence.negativeControl?.detected?.namelessDetected, true, 'negative control must detect the injected nameless button');
    assert.equal(evidence.negativeControl?.restored?.clean, true, 'negative control fixture must be removed');
    assert.equal(evidence.pageErrors.length, 0, `no page errors: ${JSON.stringify(evidence.pageErrors.slice(0, 3))}`);
    // HTTP errors this audit deliberately provoked (plus the known unrelated updates/status 503).
    const expectedHttpPatterns = [
      /^400 POST .*\/api\/v1\/v7\/stop-control\/request$/,
      /^409 POST .*\/api\/v1\/v7\/stop-control\/reconcile$/,
      /^409 POST .*\/api\/v1\/v7\/stop-control\/resume$/,
      /^503 GET .*\/api\/v1\/v7\/stop-control\/status$/,
      /^503 GET .*\/api\/v1\/updates\/status$/,
    ];
    const unexpectedHttp = evidence.diagnostics.httpErrors.filter((line) => !expectedHttpPatterns.some((rx) => rx.test(line)));
    check('diagnostics.only-expected-http-errors', unexpectedHttp.length === 0, `unexpected HTTP errors: ${JSON.stringify(unexpectedHttp.slice(0, 6))}; expected/intentional=${JSON.stringify(evidence.diagnostics.httpErrors.filter((l) => expectedHttpPatterns.some((rx) => rx.test(l))))}`);
    evidence.summary = {
      checks: evidence.checks.length, passed: evidence.checks.filter((c) => c.pass).length, failed: evidence.checks.filter((c) => !c.pass).length,
      contractChecks: evidence.checks.filter((c) => c.contract).length, contractFailed: evidence.checks.filter((c) => c.contract && !c.pass).length,
      findings: evidence.findings.length,
      findingsBySeverity: evidence.findings.reduce((acc, f) => { acc[f.severity] = (acc[f.severity] || 0) + 1; return acc; }, {}),
      stopRequestsTotal: stopRequests.length, v7PollsObserved: v7Requests.filter((r) => r.path === '/api/v1/v7/status').length,
      surfacesAudited: Object.keys(evidence.surfaces).length,
    };
    evidence.ok = true;
    t.diagnostic(`evidence: ${EVIDENCE_PATH}`);
    t.diagnostic(`checks: ${evidence.summary.passed}/${evidence.summary.checks} pass · contract failures: ${evidence.summary.contractFailed} · findings: ${evidence.findings.length} (${JSON.stringify(evidence.summary.findingsBySeverity)})`);
  } catch (error) {
    evidence.error = { message: String(error?.message || error).slice(0, 3000), stack: String(error?.stack || error).slice(0, 5000) };
    throw error;
  } finally {
    try { if (page && !page.isClosed()) await page.close(); } catch { /* best effort */ }
    try { if (context) await context.close(); } catch { /* best effort */ }
    try { if (runtime?.scheduler) await runtime.scheduler.stop({ timeoutMs: 200 }); } catch { /* already stopped */ }
    try { if (runtime?.db) runtime.db.close(); } catch { /* already closed */ }
    try { if (server && typeof server.close === 'function') await new Promise((res) => server.close(res)); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }

    evidence.finishedAt = new Date().toISOString();
    evidence.diagnostics.stopRequests = stopRequests.slice();
    evidence.diagnostics.v7Requests = v7Requests.slice();
    evidence.limits = [
      'Headless Chromium viewport emulation only (1440×900 desktop, 390×844 mobile); no physical phone, native WebView, real screen reader (VoiceOver/NVDA) or WCAG conformance claim.',
      'Automated DOM/computed-style/keyboard evidence with a synthetic owner, synthetic project/prompt and synthetic gated in-process prompt worker; no external network, provider call, OS process or pid/kill is used.',
      '400 (250-char scope id -> stop/invalid-scope) and 409 (repeat reconcile -> stop/effect-already-reconciled) are real server responses. The 503 path was audited with a real runtime response after tampering the temp SQLite state row; the exact value was restored. One additional 409 reauthorization-stale was delivered by Playwright route.fulfill with the runtime envelope and is labelled emulatedResponse:true.',
      'Reauthorization is owner-attested by the test typing the fresh record; the runtime enforces digest/freshness/expiry but this is not a password/passkey ceremony.',
      'Dark theme is applied via data-theme (same mechanism the existing E2E uses). Contrast sampled only visible direct text inside the Stop Control section (light/dark) and the resume/emergency dialog text; it is not a full-page conformance audit.',
      'The 15 s check waits for one real wall-clock V7 Controls status poll (GET /api/v1/v7/status, the pinned four-route poll); no clock is faked.',
      'Source review beyond the rendered DOM was limited to reading the Stop Control client code to design the audit; NO product source was edited.',
      'pre-existing unrelated 503 from /api/v1/updates/status is recorded in diagnostics.httpErrors and excluded only from the unexpected-error check (same known artefact as the w368 live E2E).',
      'SW-405 refresh after the w388 fixes merged at c26b6182: this run re-measures the fixed Stop Control UI read-only; no product source was edited. The pre-existing shell ancestor #v3-view[aria-live="polite"] remains (liveRegion.remainingAncestors); w388 removed only the broad #v3-settings-v7-body region named by w384 F6.',
      'This evidence is the stopControlAudit sub-object of the combined refresh report; the full-page audit is fullA11yAudit. If the other audit has not been re-run in this container its previous run remains — check its startedAt.',
    ];
    if (!evidence.ok) {
      evidence.summary = evidence.summary || { checks: evidence.checks.length, passed: evidence.checks.filter((c) => c.pass).length, failed: evidence.checks.filter((c) => !c.pass).length, findings: evidence.findings.length };
    }
    try {
      mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
      // One refresh report holds both audits (stopControlAudit + fullA11yAudit).
      // Preserve any other audit already in the container; otherwise start one.
      let container = null;
      try {
        const existing = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'));
        if (existing && existing.kind === REFRESH_CONTAINER.kind) container = existing;
      } catch { /* no container yet */ }
      if (!container) container = { ...REFRESH_CONTAINER, writtenAt: new Date().toISOString(), stopControlAudit: null, fullA11yAudit: null };
      container.stopControlAudit = evidence;
      let serialized = JSON.stringify(container, null, 2);
      for (const secret of [AUTH_CLIENT_SECRET]) if (secret && serialized.includes(secret)) serialized = serialized.split(secret).join('[redacted-test-only-secret]');
      if (ownerCookie && serialized.includes(ownerCookie)) serialized = serialized.split(ownerCookie).join('[redacted-session-cookie]');
      writeFileSync(EVIDENCE_PATH, `${serialized}\n`);
    } catch (writeError) {
      // never mask the audit result with an evidence-write failure; surface it.
      t.diagnostic(`evidence write failed: ${writeError && writeError.message || writeError}`);
    }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_') && !savedShallEnv.has(key)) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
