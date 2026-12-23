// V7.1 P0-10 / G1 — INDEPENDENT real-Chromium validation of the owner-only
// Release Provenance UI (SW-454 / P0-10 / H05), built on top of the merged
// w439 slice at dd407526. NO source is edited by this file.
//
// The live Chromium audit is OPT-IN. Run it explicitly from the worktree:
//
//   SHALL_V10_P010_RELEASE_UI_VALIDATION=1 \
//   node --test --test-reporter=spec \
//     apps/local-runtime/test/v10-p010-release-provenance-ui-validation.test.js
//
// Optional overrides:
//   SHALL_V10_P010_RELEASE_UI_VALIDATION_EVIDENCE=<path>
//   SHALL_V10_P010_RELEASE_UI_VALIDATION_SCREENSHOT_DIR=<dir>
//   SHALL_V10_P010_RELEASE_UI_VALIDATION_COMMIT=<sha>
//   SHALL_PLAYWRIGHT_CORE_PATH=<module dir>
//
// What this independent audit does (its own temp runtime, its own IdP, its own
// in-page accessibility collector, its own assertions — it does not import or
// call the w439 test):
//   - boots createApp with a temp in-memory SQLite through all migrations, a
//     fresh temp dataDir, a dynamic loopback port and a gated loopback test
//     IdP with a real instance owner and a real signed-in second account;
//   - drives real headless Chromium as the owner: boot -> sign-in -> Settings
//     -> V7 Controls load -> search filter -> nav -> pinned Refresh -> one full
//     15 s poll -> About "This build" link. Asserts ZERO release requests for
//     all of that. Only then a keyboard activation of the read control may
//     issue ONE exact GET /api/v1/v7/release/provenance (no query, no body);
//   - compares the rendered DOM against the real route's owner payload: source
//     checkout -> status Unknown / verified:false / runtimeKind source-checkout,
//     8 checks + 7 remedies + missing records/identity fields, remedies and
//     times; asserts the verdict has zero action buttons and only the read
//     control / contextual-help trigger exist in the section;
//   - checks focus returns to the read control after a successful read, after
//     the emulated loading hold, after a rejected forged payload and after 503;
//   - negative control: an in-browser response forged to claim a Verified
//     source-checkout payload is rejected (unexpected-response alert, no
//     view, no Verified text, stale content cleared) and a later real read
//     recovers; then 503 (real route's content-free envelope via Playwright
//     route fulfilment) clears the previous verdict and a later real read
//     recovers;
//   - an earlier low-severity probe records whether a nested-report-only
//     forgery (top-level stays source-checkout Unknown/false) is accepted —
//     it is reported as an open finding in the evidence, not hidden;
//   - accessibility/responsive: WCAG AA text contrast in light + dark themes,
//     >=24px targets, accessible names, resolved aria-labelledby/describedby,
//     heading level order, duplicate ids, text (not colour-only) badges,
//     no horizontal overflow at desktop, RTL desktop and RTL/plain mobile 390;
//   - blocks every non-loopback request, records console/page errors and
//     request failures, and checks the only tolerated failures are the known
//     baseline Settings `/api/v1/updates/status` 503 and the deliberate
//     emulated release 503.
//
// Everything is FIXTURE_TESTED: temp data, synthetic loopback accounts, no
// real credential/installer/candidate/network. No release GO is implied.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const CLIENT_SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const STYLE_SOURCE = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');

const RUN = process.env.SHALL_V10_P010_RELEASE_UI_VALIDATION === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const EVIDENCE_RAW = process.env.SHALL_V10_P010_RELEASE_UI_VALIDATION_EVIDENCE || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V10_P010_RELEASE_UI_VALIDATION_SCREENSHOT_DIR || '';
const COMMIT_RAW = process.env.SHALL_V10_P010_RELEASE_UI_VALIDATION_COMMIT || '';
const DEFAULT_EVIDENCE = join(REPO_ROOT, 'reports/evidence/v7-p010-release-provenance-ui-validation-2026-12-23.json');
const DEFAULT_SCREENSHOT_DIR = join(REPO_ROOT, 'reports/screenshots');
const RELEASE_PATH = '/api/v1/v7/release/provenance';
const V7_STATUS_PATH = '/api/v1/v7/status';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean);
  for (const candidate of attempts) {
    try {
      const mod = req(candidate);
      if (mod && mod.chromium) return mod;
    } catch { /* try the next candidate */ }
  }
  return null;
}

const playwright = RUN ? loadPlaywright() : null;
const SKIP = !RUN
  ? 'opt-in V10 P0-10 Release Provenance UI independent validation: set SHALL_V10_P010_RELEASE_UI_VALIDATION=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w454p010.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w454-p010-release-ui-validation-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'W454 P010 Release UI Audit Owner';
const SECOND_DISPLAY_NAME = 'W454 P010 Release UI Audit Second';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w454-p010-owner', email: 'w454-p010-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME,
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w454-p010-second', email: 'w454-p010-second@example.invalid',
  email_verified: true, name: SECOND_DISPLAY_NAME,
});
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

const round = (n) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------------------
// 1. Always-run independent source-contract assertions (no Chromium needed).
// ---------------------------------------------------------------------------
test('Release provenance UI independent source contract: one read call site, no query/body input, source-checkout Verified guard, no verdict action control, token-only release CSS', () => {
  // Exactly one read call site, with the constant alone: no second argument.
  const pathRefs = CLIENT_SOURCE.match(/V7_CONTROLS\.releaseProvenancePath/g) || [];
  assert.equal(pathRefs.length, 1, 'the release path constant is referenced exactly once (the single api() call)');
  const calls = CLIENT_SOURCE.match(/api\(V7_CONTROLS\.releaseProvenancePath[^)]*\)/g) || [];
  assert.deepEqual(calls, ['api(V7_CONTROLS.releaseProvenancePath)'], 'the one call passes no options/query/body');
  assert.equal(/releaseProvenancePath\s*\+/.test(CLIENT_SOURCE), false, 'no query is appended to the release path');
  assert.equal(/releaseProvenancePath[^;\n]*(fetch|\?|attestation|runtimeRoot|now=|channel)/.test(CLIENT_SOURCE), false, 'no request-supplied input around the call');
  // No inline literal call: the route URL is only reached through the constant.
  assert.equal((CLIENT_SOURCE.match(/api\(\s*['"`][^'"`]*\/api\/v1\/v7\/release\/provenance/g) || []).length, 0, 'no inline api() route literal call');
  assert.equal((CLIENT_SOURCE.match(/fetch\(\s*['"`][^'"`]*\/api\/v1\/v7\/release\/provenance/g) || []).length, 0, 'no inline fetch() route literal call');
  for (const verb of ['post', 'patch', 'put', 'del']) {
    assert.equal(new RegExp('\\b' + verb + '\\([^\\n]{0,100}releaseProvenancePath').test(CLIENT_SOURCE), false, 'no ' + verb + '() via the release path');
  }
  // The validator refuses a source checkout whose top-level verdict is not Unknown/false.
  assert.match(
    CLIENT_SOURCE,
    /if \(raw\.runtimeKind === 'source-checkout' && \(raw\.status !== 'Unknown' \|\| raw\.verified !== false\)\) return bad\(\);/,
    'source-checkout Verified claim is refused by the payload validator',
  );
  // The verdict template contains no action control; the section has only the read button.
  const viewStart = CLIENT_SOURCE.indexOf('function v7ReleaseViewHtml(');
  const viewEnd = CLIENT_SOURCE.indexOf('function v7ReleaseSectionHtml(', viewStart);
  assert.ok(viewStart > 0 && viewEnd > viewStart, 'release view + section functions found');
  const viewSource = CLIENT_SOURCE.slice(viewStart, viewEnd);
  assert.equal(/<button\b/i.test(viewSource), false, 'verdict template contains no <button>');
  assert.equal(/<form\b|<input\b|<select\b|<textarea\b|<a\b/i.test(viewSource), false, 'verdict template contains no form/input/link control');
  const sectionStart = viewEnd;
  const sectionEnd = CLIENT_SOURCE.indexOf('// Release provenance is loaded ON DEMAND', sectionStart);
  assert.ok(sectionEnd > sectionStart, 'section function boundary found');
  const sectionSource = CLIENT_SOURCE.slice(sectionStart, sectionEnd);
  assert.equal((sectionSource.match(/<button\b/g) || []).length, 1, 'the release section renders exactly one button (the read control)');
  assert.match(sectionSource, /<button type="button" class="btn" id="v3-v7-release-refresh" data-v7release-refresh aria-describedby="v3-v7-release-note"/, 'read control is a native type=button with a stable id and a described-by');
  // The release section is composed right after the V7 toolbar (About area) before readiness.
  const bodyStart = CLIENT_SOURCE.indexOf('function settingsV7ControlsBodyHtml');
  const body = CLIENT_SOURCE.slice(bodyStart, bodyStart + 9000);
  const releaseCompose = body.indexOf('const releaseSection = v7ReleaseSectionHtml()');
  const readinessCompose = body.indexOf('const readinessSection = v7ReadinessSectionHtml()');
  assert.ok(releaseCompose > 0 && readinessCompose > releaseCompose, 'release section is composed before readiness inside V7 Controls');
  assert.match(body, /return `\$\{toolbar\}\$\{action\}\$\{releaseSection\}\$\{readinessSection\}/, 'release section is part of the V7 body HTML');
  // Token-only, RTL-safe release CSS: no hex colour, no url() asset; logical properties.
  const releaseRules = STYLE_SOURCE.split('\n').filter((line) => line.includes('v7-release'));
  assert.ok(releaseRules.length >= 8, 'release CSS rules exist');
  assert.equal(releaseRules.some((line) => /#[0-9a-fA-F]{3,8}\b/.test(line)), false, 'release CSS uses no fixed hex colours');
  assert.equal(releaseRules.some((line) => /url\(/.test(line)), false, 'release CSS loads no asset');
  assert.ok(releaseRules.some((line) => line.includes('border-inline-start')), 'release CSS uses a logical property');
  // The About link is a separate read-only navigation control outside the verdict.
  assert.match(CLIENT_SOURCE, /data-v7release-open="1">Open Release Provenance \(owner only\)<\/button>/, 'About "This build" carries the owner-only navigation link');
});

// ---------------------------------------------------------------------------
// 2. Live Chromium audit (opt-in).
// ---------------------------------------------------------------------------

const liveSleep = sleep;

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

async function settleNetwork(target, timeout = 5000) {
  try { await target.waitForLoadState('networkidle', { timeout }); } catch { /* bounded best effort */ }
}

function cookieInfo(response, name) {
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
  assert.equal(startRes.status, 200, `node start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = cookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'node start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `node IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `node callback failed: ${await callbackRes.clone().text()}`);
  const session = cookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'node callback must set a session cookie');
  return `shall_web_session=${session.value}`;
}

async function linkAccount(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w454-p010-validation-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: AUTH_ISSUER, subject, idempotencyKey: `w454-p010-validation-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w454-p010-validation-verified-identity' } });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run('o_w454_p010_second', owner.tenant_id, 'W454 P010 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run('u_w454_p010_second', owner.tenant_id, 'w454-p010-second@example.invalid', SECOND_DISPLAY_NAME, 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run('o_w454_p010_second', 'u_w454_p010_second', 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run('w_w454_p010_second', 'o_w454_p010_second', 'W454 P010 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run('p_w454_p010_second', 'w_w454_p010_second', 'W454 P010 Second Project', 'greenfield', 'active');
  return 'u_w454_p010_second';
}

// In-page independent accessibility collector over the Release Provenance
// section only. Contrast = WCAG AA relative luminance over alpha-composited
// ancestor backgrounds (light + dark measured separately); targets = rendered
// interactive controls (24 px minimum, 44 px advisory); aria references must
// resolve; heading levels, duplicate ids, accessible names, text badges.
async function collectReleaseA11y(page) {
  return page.evaluate(() => {
    const root = document.querySelector('[data-v7-section="release"]');
    if (!root) return { missing: true };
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
      if (el.id) return '#' + escSel(el.id);
      const parts = [];
      let cur = el; let depth = 0;
      while (cur && cur.nodeType === 1 && depth < 5) {
        if (cur.id) { parts.unshift('#' + escSel(cur.id)); break; }
        let part = cur.tagName.toLowerCase();
        const cls = [...cur.classList].filter((c) => !/^(is-|has-)/.test(c)).slice(0, 3);
        if (cls.length) part += '.' + cls.map(escSel).join('.');
        const parent = cur.parentElement;
        if (parent) {
          const peers = [...parent.children].filter((p) => p.tagName === cur.tagName);
          if (peers.length > 1) part += ':nth-of-type(' + (peers.indexOf(cur) + 1) + ')';
        }
        parts.unshift(part);
        cur = cur.parentElement; depth += 1;
      }
      return parts.join(' > ');
    };
    const textOf = (el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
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

    let checked = 0;
    const failures = [];
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (!shown(el)) continue;
      if (el.closest('.sr-only') || el.classList.contains('sr-only')) continue;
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
      checked += 1;
      if (ratio + 1e-9 < need) {
        failures.push({
          selector: cssPath(el), tag: el.tagName.toLowerCase(), text: direct.slice(0, 80),
          ratio: round(ratio), need, fontSize, fontWeight, color: cs.color,
          background: 'rgb(' + Math.round(bg.r) + ',' + Math.round(bg.g) + ',' + Math.round(bg.b) + ')',
        });
      }
    }

    const accName = (el) => {
      const aria = (el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
      if (aria) return aria;
      const lb = el.getAttribute('aria-labelledby');
      if (lb) {
        const txt = lb.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ').replace(/\s+/g, ' ').trim();
        if (txt) return txt;
      }
      if (el.labels && el.labels.length) {
        const txt = [...el.labels].map((l) => l.textContent || '').join(' ').replace(/\s+/g, ' ').trim();
        if (txt) return txt;
      }
      const own = textOf(el);
      if (own) return own;
      const title = (el.getAttribute('title') || '').trim();
      if (title) return title;
      const ph = (el.getAttribute('placeholder') || '').trim();
      if (ph) return ph;
      return '';
    };
    const interactiveSelector = 'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="switch"], [role="link"], [role="combobox"], [role="textbox"], [contenteditable="true"]';
    const interactives = [...new Set([...root.querySelectorAll(interactiveSelector)])].filter(shown);
    const nameless = interactives.filter((el) => !accName(el)).map((el) => ({ selector: cssPath(el), tag: el.tagName.toLowerCase(), html: el.outerHTML.slice(0, 200) }));

    const targets = { checked: 0, disabledSkipped: 0, under24: [], under44Count: 0, under44: [], items: [], minWidth: null, minHeight: null };
    for (const el of interactives) {
      const disabled = el.disabled === true || el.getAttribute('aria-disabled') === 'true';
      if (disabled) { targets.disabledSkipped += 1; continue; }
      const r = el.getBoundingClientRect();
      targets.checked += 1;
      const w = Math.round(r.width * 10) / 10; const h = Math.round(r.height * 10) / 10;
      targets.minWidth = targets.minWidth === null ? w : Math.min(targets.minWidth, w);
      targets.minHeight = targets.minHeight === null ? h : Math.min(targets.minHeight, h);
      const item = {
        selector: cssPath(el), tag: el.tagName.toLowerCase(), name: (accName(el) || '').slice(0, 80),
        width: w, height: h, id: el.id || null,
        helpTrigger: el.getAttribute('data-help-trigger'), className: typeof el.className === 'string' ? el.className.slice(0, 80) : '',
        text: textOf(el).slice(0, 80),
      };
      targets.items.push(item);
      if (w < 24 || h < 24) targets.under24.push(item);
      if (w < 44 || h < 44) { targets.under44Count += 1; if (targets.under44.length < 30) targets.under44.push(item); }
    }

    const vw = window.innerWidth;
    const view = document.querySelector('#v3-view');
    const overflow = {
      innerWidth: vw, innerHeight: window.innerHeight,
      docScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      viewScrollWidth: view ? view.scrollWidth : null,
      viewClientWidth: view ? view.clientWidth : null,
      horizontalOverflow: document.documentElement.scrollWidth > vw + 1
        || (view ? view.scrollWidth > view.clientWidth + 1 : false),
      offenders: [],
    };
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (!shown(el)) continue;
      if (el.closest('.sr-only')) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.right > vw + 1 || r.left < -1)) {
        overflow.offenders.push({ selector: cssPath(el), tag: el.tagName.toLowerCase(), left: Math.round(r.left), right: Math.round(r.right) });
        if (overflow.offenders.length >= 12) break;
      }
    }

    const unresolvedRefs = [];
    for (const el of [root, ...root.querySelectorAll('*')]) {
      for (const attr of ['aria-labelledby', 'aria-describedby']) {
        const value = el.getAttribute(attr);
        if (!value) continue;
        for (const id of value.split(/\s+/).filter(Boolean)) {
          const target = document.getElementById(id);
          if (!target) unresolvedRefs.push({ attr, id, from: cssPath(el) });
          else if (attr === 'aria-labelledby' && !(target.textContent || '').trim()) unresolvedRefs.push({ attr, id, from: cssPath(el), empty: true });
        }
      }
    }
    const idCounts = new Map();
    for (const el of root.querySelectorAll('[id]')) idCounts.set(el.id, (idCounts.get(el.id) || 0) + 1);
    const duplicateIds = [...idCounts.entries()].filter(([, count]) => count > 1).map(([id, count]) => ({ id, count }));
    const headings = [...root.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter(shown)
      .map((h) => ({ level: Number(h.tagName[1]), text: textOf(h).slice(0, 100), id: h.id || null }));

    const rootsLabelId = root.getAttribute('aria-labelledby');
    const buttons = [...root.querySelectorAll('button, [role="button"], a[href]')].filter(shown).map((el) => ({
      id: el.id || null, tag: el.tagName.toLowerCase(), type: el.getAttribute('type'),
      text: textOf(el).slice(0, 80), ariaLabel: el.getAttribute('aria-label') || null,
      helpTrigger: el.getAttribute('data-help-trigger'), ariaDisabled: el.getAttribute('aria-disabled'),
      width: Math.round(el.getBoundingClientRect().width * 10) / 10,
      height: Math.round(el.getBoundingClientRect().height * 10) / 10,
    }));

    return {
      missing: false,
      theme: document.documentElement.dataset.theme || null,
      lang: document.documentElement.lang || null,
      dir: document.documentElement.dir || 'ltr',
      rootDirection: getComputedStyle(root).direction,
      rootTextColor: getComputedStyle(root).color,
      rootLabelId: rootsLabelId,
      rootLabelText: rootsLabelId ? (document.getElementById(rootsLabelId)?.textContent || '').trim() : '',
      sectionRole: root.tagName.toLowerCase(),
      contrast: { checked, failureCount: failures.length, failures: failures.slice(0, 20) },
      nameless,
      targets,
      overflow,
      unresolvedRefs,
      duplicateIds,
      headings,
      buttons,
      detailsCount: root.querySelectorAll('details').length,
      detailsOpenCount: root.querySelectorAll('details[open]').length,
      detailsSummaries: [...root.querySelectorAll('details > summary')].filter(shown).map((el) => textOf(el).slice(0, 100)),
      statusBadges: [...root.querySelectorAll('[data-v7release-status-badge]')].map((el) => el.textContent.trim()),
      viewButtons: root.querySelectorAll('[data-v7release-view="1"] button, [data-v7release-view="1"] [role="button"], [data-v7release-view="1"] a[href], [data-v7release-view="1"] input, [data-v7release-view="1"] select, [data-v7release-view="1"] textarea, [data-v7release-view="1"] form').length,
      liveRegions: [...root.querySelectorAll('[role="status"], [role="alert"], [aria-live]')].map((el) => ({ role: el.getAttribute('role'), text: textOf(el).slice(0, 120) })),
    };
  });
}

test('V7.1 P0-10 independent Release Provenance UI validation — real Chromium + temp runtime + loopback IdP: zero release requests before owner click, one exact on-demand GET, real source-checkout Unknown/false 8 checks/7 remedies, no action controls, forged Verified rejected, 503 clears stale, non-owner no section/requests, focus/contrast/targets/dark/RTL/mobile a11y, no external network or page errors', { skip: SKIP, timeout: 600000 }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : DEFAULT_EVIDENCE;
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : DEFAULT_SCREENSHOT_DIR;
  mkdirSync(dirname(evidencePath), { recursive: true });
  mkdirSync(screenshotDir, { recursive: true });

  let testedCommit = COMMIT_RAW || null;
  if (!testedCommit) {
    try { testedCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT }).toString().trim(); } catch { testedCommit = null; }
  }

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const evidence = {
    schema: 'shall.v10.p010.release-provenance-ui-validation.evidence.v1',
    id: 'v7-p010-release-provenance-ui-validation-2026-12-23',
    kind: 'v10-p010-release-provenance-ui-independent-validation',
    task: 'SW-454/P0-10/H05',
    worker: 'w454-release-ui-audit',
    branch: 'swarm/v7-p010-release-provenance-ui-validation',
    baseCommit: 'dd407526ec275e8cecc23a20dd720de0a8b63634',
    testedCommit: testedCommit || null,
    asOf: null,
    timezone: 'Asia/Dubai',
    node: process.version,
    platform: `${process.platform}/${process.arch}`,
    envGate: 'SHALL_V10_P010_RELEASE_UI_VALIDATION=1',
    evidenceLabel: 'INDEPENDENT_FIXTURE_TESTED — temp runtime + loopback IdP + real headless Chromium; source checkout Unknown/verified:false; not a release qualification',
    startedAt,
    finishedAt: null,
    ok: false,
    browser: null,
    screenshots: [],
    runtime: {
      mode: 'createApp temp in-memory SQLite through all migrations + fresh temp dataDir + dynamic loopback port + gated loopback test IdP',
      port: null,
    },
    route: { path: RELEASE_PATH, method: 'GET' },
    emulatedResponses: [
      { kind: 'emulated-hold', how: 'Playwright context.route handler: route.fetch() then hold before fulfill with the real response', why: 'observe the loading state, aria-disabled and no-duplicate click handling' },
      { kind: 'emulated-forged-verified', how: 'Playwright context.route fulfile with a top-level Verified source-checkout payload derived from the real payload', why: 'negative control: the UI must reject a forged Verified claim' },
      { kind: 'emulated-nested-report-forgery', how: 'Playwright context.route fulfill: top-level stays source-checkout Unknown/false but the nested evaluator report is flipped to Verified', why: 'residual defense-in-depth probe, reported as an open finding if accepted' },
      { kind: 'emulated-503', how: 'Playwright context.route fulfill with the route content-free 503 envelope', why: 'prove fail-closed stale clearing without corrupting the real runtime' },
    ],
    checks: {},
    accessibility: {},
    negativeControl: {},
    errors: null,
    findings: [],
    limits: [
      'Headless Chromium viewport emulation only (1440x900 desktop, 390x844 mobile); no physical phone, native WKWebView, screen-reader certification or Arabic translation audit is claimed. RTL is a layout-direction check.',
      'The UI is a read-only consumer of the real owner route. The real temp runtime is a source checkout: status Unknown, verified:false. No packaged candidate, signature, notarization, installer or release GO exists in this audit.',
      'The loading hold, forged Verified payload, nested-report-only forgery and 503 are explicitly labelled Playwright-fulfilled emulated responses. The 401/403 route answers and the signed-in non-owner are real runtime identities.',
      'The baseline Settings GET /api/v1/updates/status 503 is a pre-existing observation unrelated to Release Provenance; it is listed separately, not hidden.',
      'Contrast is computed for visible direct text inside the Release Provenance section over alpha-composited solid ancestor backgrounds; text inside closed <details> is not measured. No screenshot pixel audit is claimed.',
      'No external network, real credential, real installer, codesign/notarytool, owner data or secret is used. The only origins contacted are 127.0.0.1 loopback.',
      'No source file is changed by this validation; only the new validation test, evidence, handoff doc and optional screenshots are added.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    evidence.asOf = new Date().toISOString();
    evidence.ok = evidence.ok === true;
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  const errors = {
    consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [],
    externalRequests: [], origins: [], releaseResponses: [],
  };
  evidence.errors = errors;

  let browser = null;
  let server = null;
  let runtime = null;
  let idp = null;
  let tempBase = null;
  let context = null;
  let context2 = null;
  const netHandlers = { owner: null, nonowner: null };

  const guardContext = async (ctx, label) => {
    await ctx.route('**/*', async (route) => {
      const req = route.request();
      const raw = req.url();
      let parsed = null;
      try { parsed = new URL(raw); } catch { /* non-URL scheme */ }
      if (!parsed || ['data:', 'blob:', 'about:'].includes(parsed.protocol)) return route.continue();
      if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
        errors.externalRequests.push({ label, url: raw });
        return route.abort('blockedbyclient');
      }
      if (!errors.origins.includes(parsed.origin)) errors.origins.push(parsed.origin);
      if (netHandlers[label]) {
        const handled = await netHandlers[label](route, parsed);
        if (handled) return;
      }
      return route.continue();
    });
  };

  try {
    browser = await chromium.launch({ headless: true });
    evidence.browser = { name: 'Chromium', version: browser.version(), headless: true, via: 'playwright-core' };
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w454-p010-ui-validation-'));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    const port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`,
        users: [OWNER_USER, SECOND_USER], issuer: AUTH_ISSUER,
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
    process.env.SHALL_OWNER_EMAIL = 'w454-p010-owner@shall.test';
    process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

    const { createApp } = await import('../src/app.js');
    runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp });
    await linkAccount(runtime, { subject: OWNER_USER.sub });
    const secondUserId = createSecondAccount(runtime);
    await linkAccount(runtime, { subject: SECOND_USER.sub, ownerUserId: secondUserId });
    const { serve } = await import('@hono/node-server');
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    // ---- real node-level oracle: the owner payload the browser will render ----
    const ownerCookie = await nodeSignIn(runtime.app);
    const otherCookie = await nodeSignIn(runtime.app, { params: { test_user: '1' } });
    let apiRes = await runtime.app.request(`http://localhost${RELEASE_PATH}`, { headers: { cookie: ownerCookie } });
    assert.equal(apiRes.status, 200, await apiRes.clone().text());
    assert.equal(apiRes.headers.get('cache-control'), 'no-store');
    const realPayload = await apiRes.json();
    assert.equal(realPayload.schema, 'shall.releaseProvenanceRoute.v1');
    assert.equal(realPayload.readOnly, true);
    assert.equal(realPayload.runtimeKind, 'source-checkout');
    assert.equal(realPayload.status, 'Unknown');
    assert.equal(realPayload.verified, false);
    assert.equal(realPayload.report.status, 'Unknown');
    assert.equal(realPayload.report.verified, false);
    assert.equal(realPayload.report.checks.length, 8, 'real route report has 8 checks');
    assert.equal(realPayload.report.remedies.length, 7, 'real route report has 7 remedies');
    for (const record of ['installed', 'available', 'tested', 'testReceipt']) {
      assert.ok(realPayload.missing.records.includes(record), `real payload missing record ${record}`);
    }
    for (const field of ['build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256', 'effectiveFlags', 'signing']) {
      assert.ok(realPayload.missing.fields.running.includes(field), `real payload missing running field ${field}`);
    }
    apiRes = await runtime.app.request(`http://localhost${RELEASE_PATH}`, { headers: { cookie: otherCookie } });
    assert.equal(apiRes.status, 403, 'real signed-in non-owner is refused by the route');
    const forbidden = await apiRes.json();
    assert.equal(forbidden.code, 'authz/route-not-wired');
    assert.equal('report' in forbidden, false, '403 has no report');
    evidence.checks.realRoute = {
      ownerGet: 200,
      nonOwnerGet: 403,
      schema: realPayload.schema,
      runtimeKind: realPayload.runtimeKind,
      status: realPayload.status,
      verified: realPayload.verified,
      reportStatus: realPayload.report.status,
      reportVerified: realPayload.report.verified,
      checks: realPayload.report.checks.map((check) => ({ id: check.id, status: check.status, ok: check.ok })),
      remedyCount: realPayload.report.remedies.length,
      remedyKeys: realPayload.report.remedies.map((remedy) => `${remedy.checkId}:${remedy.code}`),
      missingRecords: realPayload.missing.records,
      missingRunningFields: realPayload.missing.fields.running,
      limitationsCount: realPayload.limitations.length,
    };

    // ---- owner browser context: track every request, block non-loopback ----
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await guardContext(context, 'owner');
    const page = await context.newPage();
    const releaseRequests = [];
    const v7Requests = [];
    let statusRequests = 0;
    page.on('request', (req) => {
      let u = null;
      try { u = new URL(req.url()); } catch { /* ignore */ }
      if (!u) return;
      if (u.pathname === RELEASE_PATH) {
        releaseRequests.push({ url: req.url(), pathname: u.pathname, search: u.search, method: req.method(), postData: req.postData() });
      }
      if (u.pathname.startsWith('/api/v1/v7/')) v7Requests.push({ pathname: u.pathname, search: u.search, method: req.method() });
      if (u.pathname === V7_STATUS_PATH) statusRequests += 1;
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.consoleErrors.push({ label: 'owner', text: msg.text(), url: (msg.location() && msg.location().url) || '' });
    });
    page.on('pageerror', (err) => errors.pageErrors.push({ label: 'owner', message: err.message }));
    page.on('response', (res) => {
      if (res.status() >= 400) errors.serverErrors.push({ label: 'owner', status: res.status(), url: res.url() });
      if (res.url() === `${base}${RELEASE_PATH}`) errors.releaseResponses.push({ status: res.status() });
    });
    page.on('requestfailed', (req) => errors.requestFailures.push({ label: 'owner', url: req.url(), failure: (req.failure() && req.failure().errorText) || '' }));

    const shot = async (name) => {
      await page.screenshot({ path: join(screenshotDir, name) });
      evidence.screenshots.push(name);
    };
    const scrollReleaseIntoView = async () => {
      await page.evaluate(() => {
        const view = document.querySelector('#v3-view');
        const target = document.querySelector('[data-v7-section="release"]');
        if (view && target) {
          const previous = view.style.scrollBehavior;
          view.style.scrollBehavior = 'auto';
          view.scrollTop += target.getBoundingClientRect().top - view.getBoundingClientRect().top - 8;
          view.style.scrollBehavior = previous;
        }
        window.scrollTo(0, 0);
      });
      await liveSleep(150);
    };

    // ---- 1. real browser sign-in + boot ----
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('[data-auth-action="signin"]').click();
    await page.waitForFunction(() => {
      const u = new URL(location.href);
      return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
    }, null, { timeout: 30000 });
    await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });
    await settleNetwork(page);
    const zero = {
      afterBootSignIn: releaseRequests.length,
    };
    assert.equal(zero.afterBootSignIn, 0, 'boot + real sign-in make zero release requests');

    // ---- 2. Settings open -> V7 Controls load -> search filter -> nav ------
    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
    await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('[data-settings-card="v7-controls"]', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('#v3-settings-v7-body [data-v7-readiness-refresh]', { state: 'attached', timeout: 30000 });
    await settleNetwork(page);
    zero.afterSettingsOpenV7Load = releaseRequests.length;
    assert.equal(zero.afterSettingsOpenV7Load, 0, 'Settings open + pinned V7 load make zero release requests');

    await page.locator('#v3-settings-search').fill('v7 controls');
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-settings-card="v7-controls"]');
      return card && !card.hasAttribute('hidden');
    }, null, { timeout: 10000 });
    await page.locator('#v3-settings-search-clear').click();
    await page.waitForFunction(() => document.querySelector('[data-settings-card="v7-controls"]')?.hasAttribute('hidden') === false, null, { timeout: 10000 });
    await page.locator('[data-v7-settings-nav="v7-controls"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-controls', null, { timeout: 10000 });
    await page.waitForSelector('[data-v7-section="release"]', { state: 'attached', timeout: 20000 });
    await settleNetwork(page);
    zero.afterSearchAndNav = releaseRequests.length;
    assert.equal(zero.afterSearchAndNav, 0, 'search filter + V7 nav make zero release requests');

    // --- pinned 4-route manual Refresh must not touch the release route ---
    const statusBeforeRefresh = statusRequests;
    const refreshRespPromise = page.waitForResponse((res) => new URL(res.url()).pathname === V7_STATUS_PATH && res.request().method() === 'GET', { timeout: 30000 });
    await page.locator('#v3-settings-v7-body [data-v7-refresh]').click();
    await refreshRespPromise;
    await settleNetwork(page);
    zero.afterPinnedRefresh = releaseRequests.length;
    assert.equal(zero.afterPinnedRefresh, 0, 'pinned V7 Refresh issues zero release requests');
    assert.ok(statusRequests > statusBeforeRefresh, 'pinned refresh really loaded the 4 V7 routes');

    // --- one full 15 s poll must not touch the release route ---
    const statusBeforePoll = statusRequests;
    await page.waitForRequest((req) => {
      try { return new URL(req.url()).pathname === V7_STATUS_PATH; } catch { return false; }
    }, { timeout: 30000 });
    await liveSleep(1000);
    await settleNetwork(page);
    assert.ok(statusRequests > statusBeforePoll, 'the 15 s poll was observed');
    zero.afterPoll = releaseRequests.length;
    assert.equal(zero.afterPoll, 0, 'one full 15 s V7 poll issues zero release requests');
    evidence.checks.poll = { observed: true, statusRequests: statusRequests, releaseRequestsAfterPoll: releaseRequests.length };

    // --- idle state before any owner read ---
    await scrollReleaseIntoView();
    await shot('v7-p010-release-provenance-ui-validation-idle-desktop.png');
    const idle = await page.evaluate(() => ({
      view: Boolean(document.querySelector('[data-v7release-view="1"]')),
      empty: Boolean(document.querySelector('[data-v7release-empty="1"]')),
      button: Boolean(document.querySelector('[data-v7release-refresh]')),
      buttonLabel: (document.querySelector('[data-v7release-refresh]')?.innerText || '').trim(),
      text: document.querySelector('[data-v7-section="release"]')?.innerText || '',
    }));
    assert.equal(idle.view, false);
    assert.equal(idle.empty, true);
    assert.equal(idle.button, true);
    assert.match(idle.buttonLabel, /Check release provenance/);
    evidence.checks.idle = { ...idle, releaseRequests: releaseRequests.length };

    // ---- 3. About "This build" link: selects V7, focuses heading, no fetch --
    await page.locator('[data-v7release-open]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-v7-release-title', null, { timeout: 10000 });
    await liveSleep(250);
    const aboutJump = await page.evaluate(() => {
      const heading = document.getElementById('v3-v7-release-title');
      const rect = heading.getBoundingClientRect();
      const view = document.querySelector('#v3-view');
      return {
        activeId: document.activeElement?.id || '',
        inViewport: rect.top >= -8 && rect.top < window.innerHeight && rect.bottom > 0,
        activeNav: document.querySelector('[data-v7-settings-nav="v7-controls"]')?.getAttribute('aria-current') || '',
        rectTop: Math.round(rect.top), innerHeight: window.innerHeight,
        scrollTop: Math.round(view.scrollTop),
      };
    });
    zero.afterAboutLink = releaseRequests.length;
    assert.equal(zero.afterAboutLink, 0, 'About link navigation makes zero release requests');
    assert.equal(aboutJump.activeId, 'v3-v7-release-title');
    assert.equal(aboutJump.inViewport, true, 'About link lands on the release heading');
    assert.equal(aboutJump.activeNav, 'true');
    evidence.checks.zeroRequestsBeforeOwnerClick = zero;
    evidence.checks.aboutLink = { ...aboutJump, releaseRequests: releaseRequests.length };

    // ---- 4. first owner read via keyboard: exactly ONE exact GET -----------
    const beforeFirstRead = releaseRequests.length;
    const firstRespPromise = page.waitForResponse((res) => res.url() === `${base}${RELEASE_PATH}` && res.request().method() === 'GET', { timeout: 30000 });
    await page.locator('#v3-v7-release-refresh').focus();
    await page.keyboard.press('Enter');
    const firstResp = await firstRespPromise;
    assert.equal(firstResp.status(), 200);
    const uiPayload = await firstResp.json();
    await page.waitForSelector('[data-v7release-view="1"]', { state: 'visible', timeout: 20000 });
    await liveSleep(250);
    assert.equal(releaseRequests.length, beforeFirstRead + 1, 'the first owner activation sends exactly one release request');
    assert.deepEqual(releaseRequests[beforeFirstRead], { url: `${base}${RELEASE_PATH}`, pathname: RELEASE_PATH, search: '', method: 'GET', postData: null }, 'exact GET path, empty query, no request body');
    assert.equal(v7Requests.filter((r) => r.method !== 'GET').length, 0, 'no V7 write request was made in the owner flow');
    evidence.checks.firstReadRequest = {
      ...releaseRequests[beforeFirstRead],
      responseStatus: firstResp.status(),
      delta: releaseRequests.length - beforeFirstRead,
      activation: 'keyboard-Enter on focused #v3-v7-release-refresh',
    };

    // ---- 5. rendered source-checkout view equals the real route payload ----
    const view = await page.evaluate(() => {
      const root = document.querySelector('[data-v7release-view="1"]');
      const q = (sel) => document.querySelector(sel);
      const all = (sel) => [...document.querySelectorAll(sel)];
      const section = document.querySelector('[data-v7-section="release"]');
      return {
        status: root.getAttribute('data-v7release-status'),
        verified: root.getAttribute('data-v7release-verified'),
        runtimeKind: root.getAttribute('data-v7release-runtime-kind'),
        statusKpiText: q('[data-v7release-kpi="status"]')?.innerText || '',
        stateKpiText: q('[data-v7release-kpi="state"]')?.innerText || '',
        checksKpiText: q('[data-v7release-kpi="checks"]')?.innerText || '',
        reportKpiText: q('[data-v7release-kpi="report"]')?.innerText || '',
        missingKpiText: q('[data-v7release-kpi="missing"]')?.innerText || '',
        checks: all('[data-v7release-check]').map((el) => ({
          id: el.getAttribute('data-v7release-check'),
          status: el.getAttribute('data-v7release-check-status'),
          ok: el.getAttribute('data-v7release-check-ok'),
          text: el.innerText,
          remedy: el.querySelector('[data-v7release-check-remedy]')?.getAttribute('data-v7release-check-remedy') || null,
        })),
        checkRemedyCount: all('[data-v7release-check-remedy]').length,
        remedyItems: all('[data-v7release-remedies="1"] li').map((el) => ({
          checkId: el.getAttribute('data-v7release-remedy'),
          code: el.getAttribute('data-v7release-remedy-code'),
          text: el.innerText,
        })),
        remedyHeading: q('#v3-v7-release-remedies-title')?.textContent || '',
        checksHeading: q('#v3-v7-release-checks-title')?.textContent || '',
        missingHeading: q('#v3-v7-release-missing-title')?.textContent || '',
        missingRecords: all('[data-v7release-missing-records="1"] li').map((el) => el.textContent.trim()),
        missingFieldGroups: all('[data-v7release-missing-fields]').map((el) => ({
          role: el.getAttribute('data-v7release-missing-fields'),
          text: el.textContent,
        })),
        contradictionsText: q('[data-v7release-contradictions="1"]')?.innerText || '',
        limitationsSummary: q('[data-v7release-limitations="1"] summary')?.textContent || '',
        limitationCount: all('[data-v7release-limitation]').length,
        honestyText: q('[data-v7release-honesty="1"]')?.innerText || '',
        caveatText: q('[data-v7release-caveat="1"]')?.innerText || '',
        noteText: q('[data-v7release-note="1"]')?.innerText || '',
        captured: q('[data-v7release-captured]')?.getAttribute('datetime') || '',
        evaluated: q('[data-v7release-evaluated]')?.getAttribute('datetime') || '',
        headingText: q('#v3-v7-release-title')?.textContent || '',
        activeId: document.activeElement?.id || '',
        sectionButtonCount: section.querySelectorAll('button').length,
        sectionButtons: [...section.querySelectorAll('button')].map((el) => ({
          id: el.id || null,
          text: (el.innerText || '').trim().slice(0, 60),
          ariaLabel: el.getAttribute('aria-label') || null,
          helpTrigger: el.getAttribute('data-help-trigger'),
          type: el.getAttribute('type'),
          ariaDisabled: el.getAttribute('aria-disabled'),
        })),
        viewButtons: root.querySelectorAll('button, [role="button"], form, input, select, textarea, a[href]').length,
        buttonLabel: (q('[data-v7release-refresh]')?.innerText || '').trim(),
        buttonDescribedBy: q('[data-v7release-refresh]')?.getAttribute('aria-describedby') || '',
        buttonType: q('[data-v7release-refresh]')?.getAttribute('type') || '',
        buttonHelpId: q('[data-v7release-refresh]')?.getAttribute('data-help-id') || '',
        checkedText: q('[data-v7release-checked]')?.innerText || '',
        verifiedBadgeTexts: [...section.querySelectorAll('[data-v7release-status-badge]')].map((el) => el.textContent.trim()).filter((text) => text === 'Verified'),
        verificationWordInSectionText: section.innerText.includes('Verified by server'),
        descriptionText: q('#v3-v7-release-title')?.parentElement?.parentElement?.innerText?.slice(0, 400) || '',
      };
    });
    const payload = uiPayload;
    assert.equal(view.status, 'Unknown');
    assert.equal(view.verified, 'false');
    assert.equal(view.runtimeKind, 'source-checkout');
    assert.equal(view.statusKpiText.includes('Verified'), false, 'source-checkout status KPI never says Verified');
    assert.match(view.statusKpiText, /Unknown/);
    assert.match(view.statusKpiText, /verified: false/);
    assert.match(view.stateKpiText, /Not verified/);
    assert.equal(view.checks.length, 8, '8 checks rendered');
    assert.equal(view.checks.length, payload.report.checks.length);
    for (const check of payload.report.checks) {
      const shown = view.checks.find((entry) => entry.id === check.id);
      assert.ok(shown, `check ${check.id} rendered`);
      assert.equal(shown.status, check.status, `check ${check.id} status matches the server`);
      assert.equal(shown.ok, String(check.ok === true), `check ${check.id} ok matches the server`);
      assert.ok(shown.text.includes(check.id), `check ${check.id} id shown`);
    }
    assert.equal(view.checkRemedyCount, 7, '7 per-check remedy messages rendered');
    assert.equal(view.remedyItems.length, 7, '7 remedy list items rendered');
    assert.equal(view.remedyItems.length, payload.report.remedies.length);
    for (let i = 0; i < payload.report.remedies.length; i += 1) {
      const expected = payload.report.remedies[i];
      assert.equal(view.remedyItems[i].checkId, expected.checkId, `remedy ${i} checkId matches`);
      assert.equal(view.remedyItems[i].code, expected.code, `remedy ${i} code matches`);
      assert.ok(expected.message && view.remedyItems[i].text.includes(expected.message), `remedy ${i} message shown`);
    }
    assert.equal(view.remedyHeading, `Remedies — ${payload.report.remedies.length}`);
    assert.equal(view.checksHeading, `Checks — ${payload.report.checks.length}`);
    assert.deepEqual(view.missingRecords, payload.missing.records, 'missing records rendered exactly');
    for (const [role, fields] of Object.entries(payload.missing.fields)) {
      const group = view.missingFieldGroups.find((entry) => entry.role === role);
      assert.ok(group, `missing identity role group ${role} rendered`);
      for (const field of fields) assert.ok(group.text.includes(field), `missing field ${role}.${field} shown`);
    }
    assert.match(view.contradictionsText, /No contradictions reported by the server/);
    const expectedVerifiedChecks = payload.report.checks.filter((check) => check.status === 'Verified' && check.ok === true).length;
    assert.ok(view.checksKpiText.includes(`${expectedVerifiedChecks} of ${payload.report.checks.length}`), 'Checks Verified KPI counts server-Verified checks');
    assert.equal(view.captured, payload.capturedAt);
    assert.equal(view.evaluated, payload.evaluatedAt);
    assert.equal(view.headingText, 'Release Provenance');
    assert.match(view.honestyText, /Source checkout/);
    assert.match(view.honestyText, /can never be Verified/);
    assert.match(view.caveatText, /Ad-hoc and unsigned builds are not verified releases/);
    assert.match(view.noteText, /Owner-only and read-only/);
    assert.equal(view.limitationCount, payload.limitations.length);
    assert.match(view.limitationsSummary, new RegExp(`Runtime limitations \\(${payload.limitations.length}\\)`));
    assert.equal(view.viewButtons, 0, 'the verdict has zero action controls (button/role=button/form/input/select/textarea/link)');
    const nonHelpButtons = view.sectionButtons.filter((button) => !button.helpTrigger);
    assert.deepEqual(nonHelpButtons.map((button) => button.id), ['v3-v7-release-refresh'], 'only the read control is a non-help button in the section');
    assert.equal(view.buttonHelpId, 'diagnostics.check', 'read control carries the existing diagnostics.check help id metadata');
    assert.equal(view.buttonType, 'button');
    assert.equal(view.buttonDescribedBy, 'v3-v7-release-note');
    assert.match(view.buttonLabel, /Refresh release provenance/);
    assert.match(view.checkedText, /Last checked by this page/);
    assert.equal(view.activeId, 'v3-v7-release-refresh', 'focus returns to the read control after the verdict repaint');
    assert.equal(view.verifiedBadgeTexts.filter((text) => text === 'Verified').length, payload.report.checks.filter((check) => check.status === 'Verified' && check.ok === true).length, 'Verified badges only for server Verified checks');
    assert.equal(view.verificationWordInSectionText, false);
    evidence.checks.rendered = {
      status: view.status, verified: view.verified, runtimeKind: view.runtimeKind,
      checkCount: view.checks.length, checkStatuses: Object.fromEntries(view.checks.map((check) => [check.id, check.status])),
      remedyCount: view.remedyItems.length, checkRemedyCount: view.checkRemedyCount,
      missingRecords: view.missingRecords, missingRoles: view.missingFieldGroups.map((group) => group.role),
      captureEvaluatedMatch: view.captured === payload.capturedAt && view.evaluated === payload.evaluatedAt,
      limitationCount: view.limitationCount, viewButtons: view.viewButtons,
      sectionButtons: view.sectionButtons, activeIdAfterLoad: view.activeId,
      verifiedBadgeCount: view.verifiedBadgeTexts.length,
    };

    // ---- 6. independent accessibility / contrast / targets / overflow -----
    const a11yLight = await collectReleaseA11y(page);
    evidence.accessibility.light = a11yLight;
    assert.equal(a11yLight.missing, false);
    assert.deepEqual(a11yLight.contrast.failures, [], `light contrast failures: ${JSON.stringify(a11yLight.contrast.failures.slice(0, 3))}`);
    assert.equal(a11yLight.nameless.length, 0, 'every interactive control in the section has an accessible name');
    assert.equal(a11yLight.targets.under24.length, 0, `targets under 24px: ${JSON.stringify(a11yLight.targets.under24.slice(0, 5))}`);
    assert.ok(a11yLight.targets.checked >= 2, 'read control + details summaries + help trigger measured');
    assert.deepEqual(a11yLight.unresolvedRefs, [], 'all aria-labelledby/aria-describedby references resolve');
    assert.deepEqual(a11yLight.duplicateIds, [], 'no duplicate ids inside the release section');
    assert.equal(a11yLight.rootLabelId, 'v3-v7-release-title');
    assert.equal(a11yLight.rootLabelText, 'Release Provenance');
    assert.equal(a11yLight.rootDirection, 'ltr');
    assert.equal(a11yLight.overflow.horizontalOverflow, false, 'desktop: no horizontal overflow');
    assert.deepEqual(a11yLight.overflow.offenders, []);
    assert.equal(a11yLight.headings[0].level, 4, 'section heading is h4 under the V7 h3');
    assert.ok(a11yLight.headings.slice(1).every((heading) => heading.level === 5), 'subsections stay h5 (h4 -> h5 order)');
    assert.ok(a11yLight.statusBadges.includes('Unknown'), 'status badge is text, not colour-only');
    assert.ok(a11yLight.statusBadges.includes('Verified'), 'Verified check badge is text');
    assert.ok(a11yLight.detailsSummaries.some((text) => text.includes('Findings')), 'details summaries are real visible controls');
    assert.ok(a11yLight.liveRegions.length >= 0);
    await scrollReleaseIntoView();
    await shot('v7-p010-release-provenance-ui-validation-desktop-light.png');

    // Details content is closed by default; open every <details> and re-check
    // contrast, wrapping and targets inside the findings/limitations text.
    await page.evaluate(() => { for (const d of document.querySelectorAll('[data-v7-section="release"] details')) d.open = true; });
    await liveSleep(200);
    const a11yDetailsOpen = await collectReleaseA11y(page);
    assert.deepEqual(a11yDetailsOpen.contrast.failures, [], `details-open contrast failures: ${JSON.stringify(a11yDetailsOpen.contrast.failures.slice(0, 3))}`);
    assert.equal(a11yDetailsOpen.overflow.horizontalOverflow, false, 'details open: no horizontal overflow');
    assert.deepEqual(a11yDetailsOpen.overflow.offenders, []);
    assert.deepEqual(a11yDetailsOpen.targets.under24, [], 'details open: targets stay >=24px');
    assert.equal(a11yDetailsOpen.nameless.length, 0, 'details open: controls keep accessible names');
    assert.equal(a11yDetailsOpen.detailsOpenCount, 8, 'all 8 details can be opened for the deeper accessibility pass');
    evidence.accessibility.detailsOpen = a11yDetailsOpen;
    await page.evaluate(() => { for (const d of document.querySelectorAll('[data-v7-section="release"] details')) d.open = false; });
    await liveSleep(100);

    // ---- 7. dark theme, RTL desktop, mobile 390 (plain + RTL) -------------
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await liveSleep(200);
    const a11yDark = await collectReleaseA11y(page);
    assert.equal(a11yDark.theme, 'dark');
    assert.notEqual(a11yDark.rootTextColor, a11yLight.rootTextColor, 'dark theme changes the computed section text colour');
    assert.deepEqual(a11yDark.contrast.failures, [], `dark contrast failures: ${JSON.stringify(a11yDark.contrast.failures.slice(0, 3))}`);
    assert.deepEqual(a11yDark.unresolvedRefs, []);
    assert.equal(a11yDark.overflow.horizontalOverflow, false, 'dark desktop: no horizontal overflow');
    await scrollReleaseIntoView();
    await shot('v7-p010-release-provenance-ui-validation-desktop-dark.png');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await liveSleep(150);

    await page.evaluate(() => { document.documentElement.dir = 'rtl'; document.documentElement.lang = 'ar'; });
    await liveSleep(200);
    const a11yRtl = await collectReleaseA11y(page);
    assert.equal(a11yRtl.dir, 'rtl');
    assert.equal(a11yRtl.rootDirection, 'rtl');
    assert.equal(a11yRtl.overflow.horizontalOverflow, false, 'RTL desktop: no horizontal overflow');
    assert.deepEqual(a11yRtl.overflow.offenders, []);
    assert.deepEqual(a11yRtl.targets.under24, [], 'RTL desktop: targets stay >=24px');
    await scrollReleaseIntoView();
    await shot('v7-p010-release-provenance-ui-validation-desktop-rtl.png');
    await page.evaluate(() => { document.documentElement.dir = 'ltr'; document.documentElement.lang = 'en'; });
    await liveSleep(100);

    await page.setViewportSize({ width: 390, height: 844 });
    await liveSleep(300);
    const a11yMobile = await collectReleaseA11y(page);
    assert.equal(a11yMobile.overflow.horizontalOverflow, false, 'mobile 390: no horizontal overflow');
    assert.deepEqual(a11yMobile.overflow.offenders, []);
    assert.deepEqual(a11yMobile.targets.under24, [], `mobile targets under 24px: ${JSON.stringify(a11yMobile.targets.under24.slice(0, 5))}`);
    assert.deepEqual(a11yMobile.contrast.failures, [], `mobile contrast failures: ${JSON.stringify(a11yMobile.contrast.failures.slice(0, 3))}`);
    assert.deepEqual(a11yMobile.unresolvedRefs, []);
    assert.deepEqual(a11yMobile.nameless, []);
    await scrollReleaseIntoView();
    await shot('v7-p010-release-provenance-ui-validation-mobile-390.png');

    await page.evaluate(() => { document.documentElement.dir = 'rtl'; document.documentElement.lang = 'ar'; });
    await liveSleep(200);
    const a11yMobileRtl = await collectReleaseA11y(page);
    assert.equal(a11yMobileRtl.rootDirection, 'rtl');
    assert.equal(a11yMobileRtl.overflow.horizontalOverflow, false, 'mobile RTL 390: no horizontal overflow');
    assert.deepEqual(a11yMobileRtl.overflow.offenders, []);
    assert.deepEqual(a11yMobileRtl.targets.under24, [], 'mobile RTL 390: targets stay >=24px');
    await scrollReleaseIntoView();
    await shot('v7-p010-release-provenance-ui-validation-mobile-390-rtl.png');
    await page.evaluate(() => { document.documentElement.dir = 'ltr'; document.documentElement.lang = 'en'; });
    await page.setViewportSize({ width: 1440, height: 900 });
    await liveSleep(250);

    evidence.accessibility = {
      light: a11yLight,
      detailsOpen: a11yDetailsOpen,
      dark: a11yDark,
      rtlDesktop: a11yRtl,
      mobile390: a11yMobile,
      mobile390Rtl: a11yMobileRtl,
      methods: {
        contrast: 'WCAG AA relative luminance over alpha-composited ancestor solid backgrounds; visible direct text nodes in the release section only; large text 3:1 else 4.5:1',
        targets: 'rendered interactive controls in the release section (button, summary, a[href], inputs, role buttons) measured; 24px WCAG 2.2 AA minimum, 44px recorded as advisory',
        dark: 'document.documentElement.dataset.theme="dark" block (computed colour change + screenshot)',
        rtl: 'document.documentElement.dir="rtl" (layout direction proof only; no Arabic translation audit)',
        mobile: 'viewport 390x844 emulation (no physical device claim)',
      },
    };
    evidence.checks.accessibility = {
      lightContrastPass: a11yLight.contrast.failureCount === 0,
      darkContrastPass: a11yDark.contrast.failureCount === 0,
      lightContrastChecked: a11yLight.contrast.checked,
      darkContrastChecked: a11yDark.contrast.checked,
      targetsChecked: a11yLight.targets.checked,
      targetsUnder24: a11yLight.targets.under24.length,
      targetsUnder44Advisory: a11yLight.targets.under44Count,
      mobileTargetsUnder24: a11yMobile.targets.under24.length,
      mobileOverflow: a11yMobile.overflow.horizontalOverflow,
      rtlOverflow: a11yRtl.overflow.horizontalOverflow,
      mobileRtlOverflow: a11yMobileRtl.overflow.horizontalOverflow,
      unresolvedAriaRefs: a11yLight.unresolvedRefs.length,
      namelessControls: a11yLight.nameless.length,
      headingLevels: a11yLight.headings.map((heading) => heading.level),
      sectionButtons: a11yLight.buttons,
    };

    // ---- 8. emulated loading hold: role=status, aria-disabled, no duplicate GET, no optimistic verdict, focus returns ----
    let releaseHoldResolve = null;
    const releaseHold = new Promise((res) => { releaseHoldResolve = res; });
    let holdFetched = 0;
    netHandlers.owner = async (route, url) => {
      if (url.pathname !== RELEASE_PATH || route.request().method() !== 'GET') return false;
      holdFetched += 1;
      const response = await route.fetch();
      await releaseHold;
      await route.fulfill({ response });
      return true;
    };
    const beforeLoading = releaseRequests.length;
    const heldRespPromise = page.waitForResponse((res) => res.url() === `${base}${RELEASE_PATH}` && res.request().method() === 'GET', { timeout: 30000 });
    await page.locator('#v3-v7-release-refresh').click();
    await page.waitForSelector('[data-v7release-loading="1"]', { state: 'visible', timeout: 20000 });
    const loading = await page.evaluate(() => ({
      loading: Boolean(document.querySelector('[data-v7release-loading="1"]')),
      loadingRole: document.querySelector('[data-v7release-loading="1"]')?.getAttribute('role') || '',
      loadingText: document.querySelector('[data-v7release-loading="1"]')?.innerText || '',
      view: Boolean(document.querySelector('[data-v7release-view="1"]')),
      empty: Boolean(document.querySelector('[data-v7release-empty="1"]')),
      buttonLabel: (document.querySelector('[data-v7release-refresh]')?.innerText || '').trim(),
      ariaDisabled: document.querySelector('[data-v7release-refresh]')?.getAttribute('aria-disabled') || null,
      staleCheckText: (document.querySelector('[data-v7-section="release"]')?.innerText || '').includes('signing_state_unknown'),
      activeId: document.activeElement?.id || '',
    }));
    assert.equal(loading.loading, true);
    assert.equal(loading.loadingRole, 'status', 'loading state is announced as a status region');
    assert.match(loading.loadingText, /Reading release provenance/);
    assert.equal(loading.view, false, 'loading clears the previous verdict (no optimistic stale view)');
    assert.equal(loading.empty, false, 'loading does not pretend to be idle');
    assert.match(loading.buttonLabel, /Checking/);
    assert.equal(loading.ariaDisabled, 'true', 'read control is aria-disabled while in flight');
    assert.equal(loading.activeId, 'v3-v7-release-refresh', 'focus stays on the read control during loading');
    assert.equal(loading.staleCheckText, false, 'loading clears stale check text');
    // A repeated activation while in flight must not send a second request.
    // Use a DOM click: Playwright's actionability check treats aria-disabled as
    // not enabled, but the control stays keyboard-focusable/clickable by design.
    await page.evaluate(() => document.getElementById('v3-v7-release-refresh').click());
    await liveSleep(200);
    assert.equal(releaseRequests.length, beforeLoading + 1, 'a second activation while loading sends no request');
    assert.equal(holdFetched, 1);
    releaseHoldResolve();
    const heldResp = await heldRespPromise;
    assert.equal(heldResp.status(), 200);
    await page.waitForSelector('[data-v7release-view="1"]', { state: 'visible', timeout: 20000 });
    await liveSleep(200);
    netHandlers.owner = null;
    const afterHold = await page.evaluate(() => ({ activeId: document.activeElement?.id || '', status: document.querySelector('[data-v7release-view="1"]')?.getAttribute('data-v7release-status') || '' }));
    assert.equal(afterHold.activeId, 'v3-v7-release-refresh', 'focus returns after the loading repaint resolves');
    assert.equal(afterHold.status, 'Unknown');
    evidence.checks.loadingHold = { emulated: true, loading, releaseRequestsDuringHold: releaseRequests.length - beforeLoading, duplicateActivationSentNoRequest: releaseRequests.length === beforeLoading + 1, afterHold };

    // ---- 9. NEGATIVE CONTROL: forged Verified source-checkout payload is rejected ----
    const forgedVerified = JSON.parse(JSON.stringify(realPayload));
    forgedVerified.status = 'Verified';
    forgedVerified.verified = true;
    forgedVerified.missing = { records: [], fields: {} };
    forgedVerified.report = {
      ...forgedVerified.report,
      status: 'Verified', verified: true, exactCandidateMatch: true, testReceiptVerified: true,
      remedies: [],
      checks: forgedVerified.report.checks.map((check) => ({
        ...check, status: 'Verified', ok: true, reasonCode: null, reason: null, remedy: null, findings: [],
      })),
    };
    let forgedFulfilled = 0;
    netHandlers.owner = async (route, url) => {
      if (url.pathname !== RELEASE_PATH || route.request().method() !== 'GET') return false;
      forgedFulfilled += 1;
      await route.fulfill({
        status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' },
        body: JSON.stringify(forgedVerified),
      });
      return true;
    };
    const beforeForged = releaseRequests.length;
    const forgedRespPromise = page.waitForResponse((res) => res.url() === `${base}${RELEASE_PATH}` && res.request().method() === 'GET', { timeout: 20000 });
    await page.locator('#v3-v7-release-refresh').click();
    const forgedResp = await forgedRespPromise;
    assert.equal(forgedResp.status(), 200);
    await page.waitForSelector('[data-v7release-error="1"]', { state: 'visible', timeout: 20000 });
    await liveSleep(200);
    const forgedRejected = await page.evaluate(() => {
      const section = document.querySelector('[data-v7-section="release"]');
      const err = document.querySelector('[data-v7release-error="1"]');
      return {
        view: Boolean(document.querySelector('[data-v7release-view="1"]')),
        errorVisible: Boolean(err),
        errorKind: err?.querySelector('[data-v7-error]')?.getAttribute('data-v7-error-kind') || '',
        errorText: err?.innerText || '',
        hasAlert: Boolean(err?.querySelector('[role="alert"]')),
        staleVerifiedClaim: (section?.innerText || '').includes('Verified by server'),
        staleCheckText: (section?.innerText || '').includes('signing_state_unknown'),
        badgeCount: section?.querySelectorAll('[data-v7release-status-badge]').length || 0,
        buttonLabel: (document.querySelector('[data-v7release-refresh]')?.innerText || '').trim(),
        activeId: document.activeElement?.id || '',
      };
    });
    assert.equal(forgedRejected.view, false, 'forged Verified payload paints no view');
    assert.equal(forgedRejected.errorVisible, true);
    assert.equal(forgedRejected.errorKind, 'invalid', 'forged payload is classified as an unexpected response');
    assert.match(forgedRejected.errorText, /Unexpected runtime response/);
    assert.equal(forgedRejected.hasAlert, true, 'rejection is a role=alert');
    assert.equal(forgedRejected.staleVerifiedClaim, false, 'forged payload never paints Verified by server');
    assert.equal(forgedRejected.staleCheckText, false, 'forged rejection clears the previous check text');
    assert.equal(forgedRejected.badgeCount, 0, 'no status badge is painted from the forged payload');
    assert.match(forgedRejected.buttonLabel, /Check release provenance/);
    assert.equal(forgedRejected.activeId, 'v3-v7-release-refresh', 'focus returns after a rejected payload');
    assert.equal(releaseRequests.length, beforeForged + 1);
    await scrollReleaseIntoView();
    await shot('v7-p010-release-provenance-ui-validation-forged-rejected.png');
    netHandlers.owner = null;
    // recovery with a real read
    const recoverForgedPromise = page.waitForResponse((res) => res.url() === `${base}${RELEASE_PATH}` && res.request().method() === 'GET', { timeout: 20000 });
    await page.locator('#v3-v7-release-refresh').click();
    assert.equal((await recoverForgedPromise).status(), 200);
    await page.waitForSelector('[data-v7release-view="1"]', { state: 'visible', timeout: 20000 });
    await liveSleep(200);
    evidence.negativeControl.forgedVerified = {
      forgedFixture: { runtimeKind: forgedVerified.runtimeKind, status: forgedVerified.status, verified: forgedVerified.verified, reportStatus: forgedVerified.report.status, reportVerified: forgedVerified.report.verified },
      rejected: forgedRejected,
      recovered: await page.evaluate(() => ({ view: Boolean(document.querySelector('[data-v7release-view="1"]')), status: document.querySelector('[data-v7release-view="1"]')?.getAttribute('data-v7release-status') || '' })),
    };
    evidence.checks.forgedVerifiedRejected = { ...forgedRejected, fulfilled: forgedFulfilled };

    // ---- 10. 503 fail closed clears the stale verdict; later read recovers --
    netHandlers.owner = async (route, url) => {
      if (url.pathname !== RELEASE_PATH || route.request().method() !== 'GET') return false;
      await route.fulfill({
        status: 503, contentType: 'application/json', headers: { 'cache-control': 'no-store' },
        body: JSON.stringify({ error: 'release provenance is unavailable', code: 'release_provenance_route/unavailable', readOnly: true }),
      });
      return true;
    };
    const emulated503Promise = page.waitForResponse((res) => res.url() === `${base}${RELEASE_PATH}` && res.status() === 503, { timeout: 20000 });
    await page.locator('#v3-v7-release-refresh').click();
    assert.equal((await emulated503Promise).status(), 503);
    await page.waitForSelector('[data-v7release-error="1"]', { state: 'visible', timeout: 20000 });
    await liveSleep(200);
    const failedClosed = await page.evaluate(() => {
      const section = document.querySelector('[data-v7-section="release"]');
      const err = document.querySelector('[data-v7release-error="1"]');
      return {
        view: Boolean(document.querySelector('[data-v7release-view="1"]')),
        errorText: err?.innerText || '',
        hasAlert: Boolean(err?.querySelector('[role="alert"]')),
        errorKind: err?.querySelector('[data-v7-error]')?.getAttribute('data-v7-error-kind') || '',
        staleCheckText: (section?.innerText || '').includes('signing_state_unknown'),
        staleCapturedText: (section?.innerText || '').includes('Captured at'),
        staleRemedyText: (section?.innerText || '').includes('Supply complete attested running identity'),
        buttonLabel: (document.querySelector('[data-v7release-refresh]')?.innerText || '').trim(),
        activeId: document.activeElement?.id || '',
        badgeCount: section?.querySelectorAll('[data-v7release-status-badge]').length || 0,
      };
    });
    assert.equal(failedClosed.view, false, '503 removes the previous verdict');
    assert.equal(failedClosed.hasAlert, true);
    assert.equal(failedClosed.errorKind, 'unavailable');
    assert.match(failedClosed.errorText, /503/);
    assert.match(failedClosed.errorText, /unavailable/i);
    assert.match(failedClosed.errorText, /release_provenance_route\/unavailable/);
    assert.equal(failedClosed.staleCheckText, false, '503 leaves no stale check text');
    assert.equal(failedClosed.staleCapturedText, false, '503 leaves no stale timestamps');
    assert.equal(failedClosed.staleRemedyText, false, '503 leaves no stale remedy text');
    assert.equal(failedClosed.badgeCount, 0, '503 leaves no stale status badges');
    assert.match(failedClosed.buttonLabel, /Check release provenance/);
    assert.equal(failedClosed.activeId, 'v3-v7-release-refresh', 'focus returns after the 503 repaint');
    await scrollReleaseIntoView();
    await shot('v7-p010-release-provenance-ui-validation-503-cleared.png');
    netHandlers.owner = null;
    const recovered503Promise = page.waitForResponse((res) => res.url() === `${base}${RELEASE_PATH}` && res.request().method() === 'GET', { timeout: 20000 });
    await page.locator('#v3-v7-release-refresh').click();
    assert.equal((await recovered503Promise).status(), 200);
    await page.waitForSelector('[data-v7release-view="1"]', { state: 'visible', timeout: 20000 });
    await liveSleep(200);
    const recovered503 = await page.evaluate(() => ({
      view: Boolean(document.querySelector('[data-v7release-view="1"]')),
      error: Boolean(document.querySelector('[data-v7release-error="1"]')),
      status: document.querySelector('[data-v7release-view="1"]')?.getAttribute('data-v7release-status') || '',
    }));
    assert.equal(recovered503.view, true);
    assert.equal(recovered503.error, false);
    assert.equal(recovered503.status, 'Unknown');
    evidence.checks.failClosed503 = { emulated: true, ...failedClosed, recovered: recovered503 };

    // ---- 11. residual defense-in-depth probe: nested-report-only forgery ----
    // Top-level stays source-checkout Unknown/false; only the nested evaluator
    // report is flipped to all-Verified. Recorded verbatim as a finding if the
    // UI accepts it (this is NOT the required top-level negative control).
    const nestedForged = JSON.parse(JSON.stringify(realPayload));
    nestedForged.missing = { records: [], fields: {} };
    nestedForged.report = {
      ...nestedForged.report,
      status: 'Verified', verified: true, exactCandidateMatch: true, testReceiptVerified: true,
      remedies: [],
      checks: nestedForged.report.checks.map((check) => ({
        ...check, status: 'Verified', ok: true, reasonCode: null, reason: null, remedy: null, findings: [],
      })),
    };
    let nestedFulfilled = 0;
    netHandlers.owner = async (route, url) => {
      if (url.pathname !== RELEASE_PATH || route.request().method() !== 'GET') return false;
      nestedFulfilled += 1;
      await route.fulfill({
        status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' },
        body: JSON.stringify(nestedForged),
      });
      return true;
    };
    const nestedRespPromise = page.waitForResponse((res) => res.url() === `${base}${RELEASE_PATH}` && res.request().method() === 'GET', { timeout: 20000 });
    await page.locator('#v3-v7-release-refresh').click();
    assert.equal((await nestedRespPromise).status(), 200);
    await page.waitForFunction(() => document.querySelector('[data-v7release-view="1"]') || document.querySelector('[data-v7release-error="1"]'), null, { timeout: 20000 });
    await liveSleep(250);
    const nestedForgery = await page.evaluate(() => {
      const root = document.querySelector('[data-v7release-view="1"]');
      const section = document.querySelector('[data-v7-section="release"]');
      return {
        accepted: Boolean(root),
        rejected: Boolean(document.querySelector('[data-v7release-error="1"]')),
        status: root?.getAttribute('data-v7release-status') || null,
        verified: root?.getAttribute('data-v7release-verified') || null,
        reportKpiText: document.querySelector('[data-v7release-kpi="report"]')?.innerText || '',
        checksKpiText: document.querySelector('[data-v7release-kpi="checks"]')?.innerText || '',
        stateKpiText: document.querySelector('[data-v7release-kpi="state"]')?.innerText || '',
        statusKpiText: document.querySelector('[data-v7release-kpi="status"]')?.innerText || '',
        verifiedBadges: [...(section?.querySelectorAll('[data-v7release-status-badge]') || [])].map((el) => el.textContent.trim()).filter((text) => text === 'Verified').length,
        checkStatuses: [...(section?.querySelectorAll('[data-v7release-check]') || [])].map((el) => ({
          id: el.getAttribute('data-v7release-check'), status: el.getAttribute('data-v7release-check-status'), ok: el.getAttribute('data-v7release-check-ok'),
        })),
      };
    });
    netHandlers.owner = null;
    evidence.checks.nestedReportForgeryProbe = {
      emulated: true,
      forgedPayload: {
        runtimeKind: nestedForged.runtimeKind, status: nestedForged.status, verified: nestedForged.verified,
        reportStatus: nestedForged.report.status, reportVerified: nestedForged.report.verified,
        reportChecksAllVerified: nestedForged.report.checks.every((check) => check.status === 'Verified' && check.ok === true),
      },
      observed: nestedForgery,
    };
    // Always return the page to the real route before continuing.
    const afterProbePromise = page.waitForResponse((res) => res.url() === `${base}${RELEASE_PATH}` && res.request().method() === 'GET', { timeout: 20000 });
    await page.locator('#v3-v7-release-refresh').click();
    assert.equal((await afterProbePromise).status(), 200);
    await page.waitForSelector('[data-v7release-view="1"]', { state: 'visible', timeout: 20000 });
    await liveSleep(150);

    // ---- 12. every release request in the owner flow was a GET, exact path, no query/body ----
    for (const detail of releaseRequests) {
      assert.equal(detail.url, `${base}${RELEASE_PATH}`, 'every release request URL is the exact path with no query string');
      assert.equal(detail.search, '');
      assert.equal(detail.method, 'GET');
      assert.equal(detail.postData, null);
    }
    evidence.checks.releaseRequests = releaseRequests;
    evidence.checks.releaseRequestCount = releaseRequests.length;
    evidence.checks.allReleaseRequestsExactGetNoQueryNoBody = true;
    evidence.checks.noV7Writes = v7Requests.filter((r) => r.method !== 'GET').length === 0;

    // ---- 13. real signed-in non-owner: no section, no release/V7 requests --
    const otherValue = otherCookie.slice(otherCookie.indexOf('=') + 1);
    context2 = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    await guardContext(context2, 'nonowner');
    await context2.addCookies([{ name: 'shall_web_session', value: otherValue, url: base, httpOnly: true, sameSite: 'Lax' }]);
    const page2 = await context2.newPage();
    const nonOwnerReleaseRequests = [];
    const nonOwnerV7Requests = [];
    page2.on('request', (req) => {
      let u = null;
      try { u = new URL(req.url()); } catch { /* ignore */ }
      if (!u) return;
      if (u.pathname === RELEASE_PATH) nonOwnerReleaseRequests.push({ url: req.url(), method: req.method() });
      if (u.pathname.startsWith('/api/v1/v7/')) nonOwnerV7Requests.push({ pathname: u.pathname, method: req.method() });
    });
    page2.on('console', (msg) => {
      if (msg.type() === 'error') errors.consoleErrors.push({ label: 'nonowner', text: msg.text(), url: (msg.location() && msg.location().url) || '' });
    });
    page2.on('pageerror', (err) => errors.pageErrors.push({ label: 'nonowner', message: err.message }));
    page2.on('response', (res) => {
      if (res.status() >= 400) errors.serverErrors.push({ label: 'nonowner', status: res.status(), url: res.url() });
    });
    page2.on('requestfailed', (req) => errors.requestFailures.push({ label: 'nonowner', url: req.url(), failure: (req.failure() && req.failure().errorText) || '' }));
    await page2.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page2.waitForSelector('#v3-account-gear', { state: 'visible', timeout: 30000 });
    await page2.waitForFunction(() => (document.querySelector('#v3-account-button')?.innerText || '').trim().length > 0, null, { timeout: 30000 });
    await settleNetwork(page2);
    await page2.locator('#v3-account-gear').click();
    await liveSleep(400);
    await page2.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 20000 });
    await page2.waitForSelector('#v3-settings-v7-body [data-v7-blocked="1"]', { state: 'attached', timeout: 30000 });
    await liveSleep(300);
    const nonOwnerUi = await page2.evaluate(() => ({
      blocked: Boolean(document.querySelector('#v3-settings-v7-body [data-v7-blocked="1"]')),
      blockedText: document.querySelector('#v3-settings-v7-body [data-v7-blocked="1"]')?.innerText || '',
      releaseSection: Boolean(document.querySelector('[data-v7-section="release"]')),
      releaseButton: Boolean(document.querySelector('[data-v7release-refresh]')),
      openAboutLink: Boolean(document.querySelector('[data-v7release-open]')),
    }));
    assert.equal(nonOwnerUi.blocked, true);
    assert.match(nonOwnerUi.blockedText, /Owner-only/i);
    assert.equal(nonOwnerUi.releaseSection, false, 'non-owner sees no Release Provenance section');
    assert.equal(nonOwnerUi.releaseButton, false, 'non-owner sees no release read control');
    assert.equal(nonOwnerReleaseRequests.length, 0, 'non-owner browser sends zero release-provenance requests');
    assert.equal(nonOwnerV7Requests.length, 0, 'non-owner browser sends zero V7 requests');
    // The About "This build" entry link is still rendered for a non-owner
    // (honestly labelled "owner only"). Clicking it must not turn the blocked
    // V7 body into a release section and must not fetch the release route.
    let nonOwnerAboutClick = null;
    if (nonOwnerUi.openAboutLink) {
      await page2.locator('[data-v7release-open]').click();
      await liveSleep(500);
      nonOwnerAboutClick = await page2.evaluate(() => ({
        blocked: Boolean(document.querySelector('#v3-settings-v7-body [data-v7-blocked="1"]')),
        releaseSection: Boolean(document.querySelector('[data-v7-section="release"]')),
        releaseButton: Boolean(document.querySelector('[data-v7release-refresh]')),
        heading: Boolean(document.getElementById('v3-v7-release-title')),
      }));
      assert.equal(nonOwnerAboutClick.releaseSection, false, 'clicking the About entry link for a non-owner renders no release section');
      assert.equal(nonOwnerAboutClick.releaseButton, false);
      assert.equal(nonOwnerAboutClick.blocked, true);
      assert.equal(nonOwnerReleaseRequests.length, 0, 'the non-owner About entry link sends zero release requests');
      assert.equal(nonOwnerV7Requests.length, 0, 'the non-owner About entry link sends zero V7 requests');
    }
    evidence.checks.nonOwner = {
      ...nonOwnerUi,
      aboutEntryLinkClick: nonOwnerAboutClick,
      releaseRequests: nonOwnerReleaseRequests.length,
      v7Requests: nonOwnerV7Requests.length,
      v7RequestPaths: [...new Set(nonOwnerV7Requests.map((request) => request.pathname))],
    };

    // ---- 14. error / external-network hygiene ------------------------------
    assert.deepEqual(errors.externalRequests, [], 'no external (non-loopback) network requests');
    assert.deepEqual(errors.pageErrors, [], 'no page errors');
    assert.deepEqual(errors.requestFailures, [], 'no failed requests');
    assert.ok(errors.origins.length >= 1 && errors.origins.every((origin) => {
      const u = new URL(origin); return LOOPBACK_HOSTS.has(u.hostname);
    }), 'all request origins are loopback');
    // Known baseline observations unrelated to Release Provenance:
    //  - Settings GET /api/v1/updates/status answers 503 in a temp runtime;
    //  - V7's deliberate emulated release 503;
    //  - the documented auth gate answers 403 migration/owner-required to a
    //    signed-in non-owner for GET /api/v1/auth/migration/status
    //    (v64-security-matrix.test.js expects exactly that baseline 403).
    const allowedServerError = (entry) => {
      if (entry.status === 503 && entry.label === 'owner') {
        return entry.url === `${base}/api/v1/updates/status` || entry.url === `${base}${RELEASE_PATH}`;
      }
      return entry.label === 'nonowner' && entry.status === 403
        && entry.url === `${base}/api/v1/auth/migration/status`;
    };
    const unexpectedServer = errors.serverErrors.filter((entry) => !allowedServerError(entry));
    assert.deepEqual(unexpectedServer, [], `unexpected server errors: ${JSON.stringify(unexpectedServer.slice(0, 5))}`);
    const allowedConsole = (entry) => {
      if (!entry.text.startsWith('Failed to load resource')) return false;
      if (entry.url === `${base}/api/v1/updates/status`) return true;
      if (entry.url === `${base}${RELEASE_PATH}`) return true;
      if (entry.url === `${base}/api/v1/auth/migration/status`) return true;
      // Chromium may report the document URL for a subresource console error.
      return entry.url === '' || entry.url.startsWith(`${base}/`);
    };
    const unexpectedConsole = errors.consoleErrors.filter((entry) => !allowedConsole(entry));
    assert.deepEqual(unexpectedConsole, [], `unexpected console errors: ${JSON.stringify(unexpectedConsole.slice(0, 5))}`);
    const baselineUpdates = errors.serverErrors.filter((entry) => entry.url === `${base}/api/v1/updates/status` && entry.status === 503);
    const emulated503s = errors.serverErrors.filter((entry) => entry.url === `${base}${RELEASE_PATH}` && entry.status === 503);
    const baselineNonOwnerAuthGate = errors.serverErrors.filter((entry) => entry.url === `${base}/api/v1/auth/migration/status` && entry.status === 403);
    evidence.errors.summary = {
      consoleErrorCount: errors.consoleErrors.length,
      pageErrorCount: errors.pageErrors.length,
      serverErrorCount: errors.serverErrors.length,
      requestFailureCount: errors.requestFailures.length,
      externalRequestCount: errors.externalRequests.length,
      origins: errors.origins,
      baselineUpdates503: baselineUpdates.length,
      emulatedRelease503: emulated503s.length,
      baselineNonOwnerMigrationStatus403: baselineNonOwnerAuthGate.length,
      toleratedBaselineNote: 'owner /api/v1/updates/status 503 is a pre-existing temp-runtime baseline; non-owner GET /api/v1/auth/migration/status 403 migration/owner-required is the documented auth gate (v64-security-matrix expects it); the release 503 is deliberately emulated. None is a Release Provenance request.',
      toleratedConsole: errors.consoleErrors,
    };
    evidence.checks.noExternalNetwork = errors.externalRequests.length === 0;
    evidence.checks.noPageErrors = errors.pageErrors.length === 0;
    evidence.checks.noRequestFailures = errors.requestFailures.length === 0;
    evidence.checks.noUnexpectedServerOrConsoleErrors = true;

    // ---- 15. findings --------------------------------------------------------
    const findings = [];
    if (nestedForgery.accepted) {
      findings.push({
        id: 'W454-F1',
        status: 'open',
        severity: 'low',
        area: 'client payload validation (defense in depth)',
        title: 'Nested evaluator-report forgery on a source checkout is accepted and painted as a green Verified report badge + 8 of 8 checks',
        observed: {
          topLevel: { status: nestedForgery.status, verified: nestedForgery.verified },
          reportKpiText: nestedForgery.reportKpiText,
          checksKpiText: nestedForgery.checksKpiText,
          stateKpiText: nestedForgery.stateKpiText,
          statusKpiText: nestedForgery.statusKpiText,
          verifiedBadgeCount: nestedForgery.verifiedBadges,
          checkStatuses: nestedForgery.checkStatuses,
        },
        detail: 'v7CheckedReleasePayload rejects a source-checkout payload whose TOP-LEVEL status/verified is not Unknown/false (the required negative control, PASS). It does not cross-check the nested report: keeping runtimeKind source-checkout and top-level Unknown/verified:false, flipping report.status/report.verified to Verified and all 8 report.checks to status Verified/ok true is accepted, and the UI paints a green "Verified" badge in the Evaluator report KPI and "Checks Verified 8 of 8". The authoritative top-level status stays Unknown and Release qualification stays Not verified, so the release verdict itself is not upgraded; but the page contradicts its own honesty line "A source checkout can never be Verified".',
        impact: 'No top-level release qualification is granted; a malicious/incorrect same-origin response is needed. The page raises a misleading nested Verified badge instead of failing closed.',
        fixDirection: 'In v7CheckedReleasePayload also refuse report.status === "Verified" / report.verified === true when runtimeKind is source-checkout (and require check.ok === (check.status === "Verified")), mirroring the real route contract (source checkout report = Unknown/false).',
      });
    }
    findings.push({
      id: 'W454-P1',
      status: 'pass',
      severity: 'none',
      title: 'Required negative control: a forged top-level Verified source-checkout payload is rejected and clears stale content',
      detail: JSON.stringify(forgedRejected),
    });
    findings.push({
      id: 'W454-P2',
      status: 'pass',
      severity: 'none',
      title: 'Zero release requests until the owner click; then exactly one exact GET with no query/body',
      detail: JSON.stringify({ zero, firstRead: evidence.checks.firstReadRequest, releaseRequests: releaseRequests.length }),
    });
    findings.push({
      id: 'W454-P3',
      status: 'pass',
      severity: 'none',
      title: 'Real source-checkout Unknown/verified:false with 8 checks, 7 remedies, missing records/fields and zero action controls',
      detail: JSON.stringify(evidence.checks.rendered),
    });
    findings.push({
      id: 'W454-P4',
      status: 'pass',
      severity: 'none',
      title: '503 fail closed clears the stale verdict; loading is role=status/aria-disabled with no duplicate GET; focus returns',
      detail: JSON.stringify({ failClosed503: evidence.checks.failClosed503, loading: evidence.checks.loadingHold }),
    });
    findings.push({
      id: 'W454-P5',
      status: 'pass',
      severity: 'none',
      title: 'Real signed-in non-owner: no release section/read control and zero release/V7 requests',
      detail: JSON.stringify(evidence.checks.nonOwner),
    });
    findings.push({
      id: 'W454-P6',
      status: 'pass',
      severity: 'none',
      title: 'Contrast, target size, accessible names, aria references, headings, text badges; dark/RTL/mobile no overflow',
      detail: JSON.stringify(evidence.checks.accessibility),
    });
    findings.push({
      id: 'W454-P7',
      status: 'pass',
      severity: 'none',
      title: 'No external network, no page errors, no request failures; only the baseline updates 503 and deliberate release 503 tolerated',
      detail: JSON.stringify(evidence.errors.summary),
    });
    evidence.findings = findings;

    evidence.ok = true;
    evidence.status = nestedForgery.accepted
      ? 'INDEPENDENT_FIXTURE_TESTED — PASS WITH 1 OPEN LOW FINDING (nested-report forgery accepted); required top-level forged Verified negative control rejected'
      : 'INDEPENDENT_FIXTURE_TESTED — PASS (no open finding)';
    writeEvidence();
    assert.equal(evidence.ok, true);
  } catch (error) {
    evidence.error = String(error && error.stack ? error.stack : error);
    evidence.ok = false;
    writeEvidence();
    throw error;
  } finally {
    try { if (context2) await context2.close(); } catch { /* best effort */ }
    try { if (context) await context.close(); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => { server.close(res); server.closeAllConnections?.(); }); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    if (evidence.finishedAt === null) writeEvidence();
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
