// V7.1 P1-08 / H05 / R05 (SW-491) — INDEPENDENT audit of the owner-only
// Project Health UI (Settings -> V7 Controls) over the real wired route.
//
// This file is a fresh audit harness. It does not import or reuse w478's UI
// test helpers. It boots its own temp runtime (in-memory SQLite through all
// migrations, fresh temp dataDir, dynamic loopback port), a gated loopback
// test IdP with a verified instance owner plus a signed-in observer, a
// same-tenant non-member and a foreign-tenant owner, creates TWO REAL projects
// through the owner HTTP route, seeds REAL evidence rows the adapter reads with
// SELECT-only SQL, then drives the real v3-client.js in headless Chromium.
//
// Audit questions (measured in the live browser, not through VM mocks):
//   - before any selection/click (including one full 15 s V7 poll tick) there
//     are ZERO project-health requests; selecting a listed project alone sends
//     nothing;
//   - an explicit owner activation sends exactly ONE bare GET to
//     /api/v1/v7/projects/<listedId>/health with no query string and no body;
//   - the report renders the server's report, provenance, unknowns, unknowns
//     count, every limitation and ZERO action controls;
//   - a real-shaped payload for ANOTHER real project is refused, and fresh
//     independent dishonest-200 cases are each refused (each starting from a
//     freshly painted real report, each followed by a real recovery);
//   - a REAL 503 (corrupt persisted integration state) clears the stale report
//     and the next real click recovers;
//   - real signed-in observer / non-member / foreign browsers are owner-blocked
//     and send ZERO project-health requests (the route itself is checked too);
//   - focus returns after repaint, ARIA wiring, measured contrast, RTL,
//     mobile 390 + 320, dark theme, no external network, no page errors;
//   - negative controls prove the detectors are not vacuous;
//   - one finding probe: is a shape-valid, coherent "healthy" status flip
//     refused by the browser checker (digest is displayed, not re-verified)?
//
// Opt-in live gate (default focused run runs the static audit only):
//   SHALL_V10_P108_PROJECT_HEALTH_UI_VALIDATION=1 \
//   SHALL_V10_P108_PROJECT_HEALTH_UI_VALIDATION_EVIDENCE=reports/evidence/v71-p108-project-health-ui-validation-2026-12-23.json \
//   SHALL_V10_P108_PROJECT_HEALTH_UI_VALIDATION_SCREENSHOT_DIR=reports/screenshots \
//   node --test apps/local-runtime/test/v10-p108-project-health-ui-validation.test.js
//
// No source file is modified. No provider/model, real owner data, real
// credential or external network is used; sockets are loopback only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PH_ROUTE_PATH = '/api/v1/v7/projects/:projectId/health';
const PH_PATH_BASE = '/api/v1/v7/projects';
const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const ROUTE_SOURCE = readFileSync(new URL('../src/projectHealthRoute.js', import.meta.url), 'utf8');
const ADAPTER_SOURCE = readFileSync(new URL('../src/projectHealthAdapter.js', import.meta.url), 'utf8');
const W478_SOURCE = readFileSync(new URL('./v10-p108-project-health-ui.test.js', import.meta.url), 'utf8');
const W478_DOC = readFileSync(new URL('../../../docs/implementation/workstreams/v71-p108-project-health-ui.md', import.meta.url), 'utf8');
const SELF_SHA256 = createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex');
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const BASE_COMMIT = '5085e4bf2a2d3c1d8e7092441c31045f333e27f1';

const LIVE_RUN = process.env.SHALL_V10_P108_PROJECT_HEALTH_UI_VALIDATION === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V10_P108_PROJECT_HEALTH_UI_VALIDATION_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V10_P108_PROJECT_HEALTH_UI_VALIDATION_EVIDENCE || '';

function w491LoadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const livePlaywright = LIVE_RUN ? w491LoadPlaywright() : null;
const LIVE_SKIP = !LIVE_RUN
  ? 'opt-in live Project Health UI independent audit: set SHALL_V10_P108_PROJECT_HEALTH_UI_VALIDATION=1'
  : (livePlaywright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const EXPECTED_DIMENSION_KEYS = Object.freeze(['ci', 'checks', 'risks', 'delivery', 'dependencies', 'ownership', 'coverage', 'security']);

// ---------------------------------------------------------------------------
// Always-run static audit: one zero-input GET call site; the report block has
// no action surface and no request call; honesty copy; token-only CSS; help.
// ---------------------------------------------------------------------------
test('STATIC AUDIT — Project Health UI: one zero-input GET for a listed project, a strictly read-only report block, honest unknowns/limitations copy and token-only responsive CSS', () => {
  assert.ok(ROUTE_SOURCE.includes(`'${PH_ROUTE_PATH}'`), 'the audited route path is the real route constant');
  assert.ok(SOURCE.includes(`projectHealthPathBase: '${PH_PATH_BASE}'`), 'client targets the real route depth');
  assert.ok(W478_DOC.includes('v7PhCheckedPayload'), 'the w478 handoff documents the browser payload checker under audit');
  assert.ok(W478_SOURCE.includes('SHALL_V10_P108_PROJECT_HEALTH_UI_E2E'), 'the w478 UI test gate exists at this base');

  const blockStart = SOURCE.indexOf('// ---- V7.1 P1-08 Project Health (read-only, on demand)');
  const blockEnd = SOURCE.indexOf('function v7StopKindMeta(', blockStart);
  assert.ok(blockStart > 0 && blockEnd > blockStart, 'Project Health source block present and bounded');
  const block = SOURCE.slice(blockStart, blockEnd);

  // Exactly one request call site, built only by v7PhPathFor, for a listed id.
  assert.equal((block.match(/\bapi\(/g) || []).length, 1, 'exactly one api() call in the Project Health block');
  assert.equal((block.match(/\bapi\(path\)/g) || []).length, 1, 'the single call is the bare api(path) GET');
  assert.equal(/api\(path\s*,/.test(block), false, 'no options/body/method supplied to the GET');
  assert.equal(/\bfetch\(/.test(block), false, 'no direct fetch outside the shared api() helper');
  assert.equal(/\b(?:post|patch|put|del)\(/.test(block), false, 'no write call for Project Health');
  assert.equal(/\/health\?/.test(block), false, 'never appends a query string');

  const pathStart = block.indexOf('function v7PhPathFor(');
  const pathEnd = block.indexOf('function v7PhCheckedPayload(');
  assert.ok(pathStart > 0 && pathEnd > pathStart, 'path builder present');
  const pathFn = block.slice(pathStart, pathEnd);
  assert.ok(pathFn.includes('encodeURIComponent(projectId)'), 'the listed id is URL-encoded as one path segment');
  assert.ok(pathFn.includes('projectId.length > 160'), 'the id length is bounded');
  assert.ok(pathFn.includes("projectId.trim() !== projectId"), 'padded ids are refused');
  assert.ok(pathFn.includes("projectId === '.' || projectId === '..'"), 'dot ids are refused');
  assert.ok(pathFn.includes('return null'), 'invalid ids never build a path');
  assert.equal(pathFn.includes('?'), false, 'path builder never adds a query');

  const selectedStart = block.indexOf('function v7PhSelectedProject(');
  const selectedFn = block.slice(selectedStart, pathStart);
  assert.ok(selectedFn.includes("project.workspaceId === state.projectsWorkspaceId"), 'selection is bound to the loaded workspace project list');
  assert.ok(block.includes('state.projects'), 'the picker is populated from the loaded project list');
  assert.equal(/<input[^>]*project-id/i.test(block), false, 'no free-text project id input');

  // The report view block: no form control, no link, no request, no clock.
  const viewStart = block.indexOf('function v7PhViewHtml(raw) {');
  const viewEnd = block.indexOf('function v7PhError(', viewStart);
  assert.ok(viewStart > 0 && viewEnd > viewStart, 'report view function present and bounded');
  const viewBlock = block.slice(viewStart, viewEnd);
  assert.equal(/<\s*(?:button|form|input|select|textarea)\b/i.test(viewBlock), false, 'no form control inside the report view');
  assert.equal(/<a\b/i.test(viewBlock), false, 'no clickable link inside the report view');
  assert.equal(/role="button"|role="link"|contenteditable/i.test(viewBlock), false, 'no ARIA button/link or editable surface');
  assert.equal(/api\(|fetch\(|post\(|patch\(/.test(viewBlock), false, 'the report view makes no request');
  assert.equal(/https?:\/\//.test(viewBlock), false, 'no external URL in the report view');
  assert.equal(/new Date\s*\(|Date\.now/.test(viewBlock), false, 'the report view invents no local clock');
  assert.equal(/autoApply:\s*true|applied:\s*true/.test(viewBlock), false, 'never paints an applied outcome');

  // Honesty / read-only copy lives in the report view itself.
  assert.ok(viewBlock.includes('Read-only · on-demand · server-derived report.'), 'read-only banner in view');
  assert.ok(viewBlock.includes('never repairs, approves, schedules, executes, grants or mutates anything'), 'mutation boundaries in view');
  assert.ok(viewBlock.includes('descriptors only and this page never sends them'), 'next actions are labelled descriptors only');
  assert.ok(viewBlock.includes('Unknown is not healthy'), 'unknown-is-not-healthy in view');
  assert.ok(viewBlock.includes('not a signature'), 'digest caveat in view');
  assert.ok(viewBlock.includes('point-in-time evaluation without a database snapshot lock'), 'point-in-time caveat in view');

  // The strict checker references the contracts the live audit exercises.
  const checkStart = block.indexOf('function v7PhCheckedPayload(');
  const checkEnd = viewStart;
  assert.ok(checkStart > 0 && checkEnd > checkStart, 'payload checker present and bounded');
  const checkBlock = block.slice(checkStart, checkEnd);
  for (const needle of [
    'raw.projectId !== expectedProjectId',
    'project.id !== expectedProjectId',
    'provenance.projectId !== expectedProjectId',
    'raw.readOnly !== true',
    'access.executesActions !== false',
    'access.mutatesProject !== false',
    'access.requiresOwnerAction !== true',
    'report.nextActions.length !== report.reasons.length',
    "section.supplied === false && section.reason === 'not_persisted' && dims[key].status !== 'unknown'",
    "!/^[0-9a-f]{64}$/.test(report.digest)",
  ]) assert.ok(checkBlock.includes(needle), `checker asserts ${needle}`);

  // Picker/button wiring and the shared help selector.
  assert.ok(block.includes('data-v7ph-project'), 'picker dataset marker present');
  assert.ok(block.includes('data-v7ph-refresh'), 'read control dataset marker present');
  assert.ok(SOURCE.includes("{ selector: '[data-v7ph-refresh]', helpId: 'diagnostics.check' }"), 'read control has a real help entry');
  assert.ok(block.includes('handleSettingsV7ProjectHealthChange'), 'picker change handler exists');
  assert.ok(block.includes('refreshSettingsV7ProjectHealth'), 'explicit read handler exists');

  // CSS for the PH block: theme tokens, logical properties, responsive, no assets.
  const cssStart = CSS.indexOf('/* V7.1 P1-08 Project Health');
  const cssEnd = CSS.indexOf('/* V7 Data & Memory', cssStart);
  assert.ok(cssStart > 0 && cssEnd > cssStart, 'Project Health CSS block present');
  const cssBlock = CSS.slice(cssStart, cssEnd);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(cssBlock), false, 'no hard-coded hex colour in the PH CSS block');
  assert.equal(/url\(|@import/.test(cssBlock), false, 'no external asset in the PH CSS block');
  assert.equal(/(?:margin|padding)-(?:left|right)\s*:/.test(cssBlock), false, 'no physical left/right margin or padding');
  assert.ok(cssBlock.includes('@media (max-width: 620px)'), '620px breakpoint');
  assert.ok(cssBlock.includes('@media (max-width: 380px)'), '380px breakpoint');
  assert.ok(cssBlock.includes('minmax(0, 1fr)'), 'grid collapses without overflow');
  assert.ok(cssBlock.includes('overflow-wrap: anywhere'), 'long evidence strings wrap');
});

// ---------------------------------------------------------------------------
// Live helpers (fresh, prefixed w491)
// ---------------------------------------------------------------------------
const liveSleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
async function liveReserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}
async function liveSettleNetwork(target, timeout = 5000) {
  try { await target.waitForLoadState('networkidle', { timeout }); } catch { /* bounded best effort */ }
}
async function liveLinkOwner(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w491-ph-audit-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: LIVE_AUTH_ISSUER, subject, idempotencyKey: `w491-ph-audit-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w491-ph-audit-verified-identity' } });
}
function liveSetCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), raw: line };
  }
  return null;
}
async function liveNodeSignIn(app, { params = {} } = {}) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `node start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = liveSetCookieInfo(startRes, 'shall_auth_binding');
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
  const session = liveSetCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'node callback must set a session cookie');
  return `shall_web_session=${session.value}`;
}
function liveSetMembershipRoles(db, userId, roles) {
  const account = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(userId);
  assert.ok(account, `account row exists for ${userId}`);
  const memberships = db.prepare('SELECT id FROM shall_account_memberships WHERE account_id = ?').all(account.id);
  assert.equal(memberships.length, 1, `${userId} has one normalized membership`);
  db.prepare('DELETE FROM shall_account_membership_roles WHERE membership_id = ?').run(memberships[0].id);
  for (const role of roles) {
    db.prepare('INSERT INTO shall_account_membership_roles (membership_id, role, granted_at) VALUES (?,?,?)')
      .run(memberships[0].id, role, new Date().toISOString());
  }
}

const LIVE_AUTH_CLIENT_ID = '1234567890-w491ph.apps.googleusercontent.com';
const LIVE_AUTH_CLIENT_SECRET = ['w491', 'ph-ui', 'audit-only-secret'].join('-');
const LIVE_AUTH_ISSUER = 'https://accounts.google.com';
const LIVE_OWNER_DISPLAY_NAME = 'W491 Project Health Audit Owner';
const LIVE_OWNER_USER = Object.freeze({
  sub: 'google-sub-w491-ph-owner', email: 'w491-ph-owner@example.invalid',
  email_verified: true, name: LIVE_OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w491-owner.png',
});
const LIVE_OBSERVER_USER = Object.freeze({
  sub: 'google-sub-w491-ph-observer', email: 'w491-ph-observer@example.invalid',
  email_verified: true, name: 'W491 PH Observer', picture: 'https://example.invalid/w491-observer.png',
});
const LIVE_NONMEMBER_USER = Object.freeze({
  sub: 'google-sub-w491-ph-nonmember', email: 'w491-ph-nonmember@example.invalid',
  email_verified: true, name: 'W491 PH Nonmember', picture: 'https://example.invalid/w491-nonmember.png',
});
const LIVE_FOREIGN_USER = Object.freeze({
  sub: 'google-sub-w491-ph-foreign', email: 'w491-ph-foreign@example.invalid',
  email_verified: true, name: 'W491 PH Foreign', picture: 'https://example.invalid/w491-foreign.png',
});
const LIVE_NOW_MS = Date.parse('2026-12-23T00:00:00.000Z');
const LIVE_ISO = new Date(LIVE_NOW_MS).toISOString();
const LIVE_RECENT = new Date(LIVE_NOW_MS - 4 * 60 * 60 * 1000).toISOString();

// ---------------------------------------------------------------------------
// Self-contained in-page contrast probe (WCAG 2.x relative luminance).
// Evaluated with page.evaluate(probe) so it must not reference Node scope.
// ---------------------------------------------------------------------------
function w491ContrastProbe() {
  const root = document.querySelector('[data-v7-section="project-health"]');
  if (!root) return { error: 'project health section not found' };
  const parse = (value) => {
    const v = String(value || '').trim();
    let m = /^rgba?\(([^)]+)\)$/i.exec(v);
    if (m) {
      const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      if (p.length < 3 || p.slice(0, 3).some((n) => !Number.isFinite(n))) return null;
      return { r: p[0], g: p[1], b: p[2], a: p.length > 3 && Number.isFinite(p[3]) ? p[3] : 1 };
    }
    m = /^color\(srgb\s+([^)]+)\)$/i.exec(v);
    if (m) {
      const p = m[1].split(/[ /]+/).filter(Boolean).map(Number);
      if (p.length < 3 || p.slice(0, 3).some((n) => !Number.isFinite(n))) return null;
      return { r: p[0] * 255, g: p[1] * 255, b: p[2] * 255, a: p.length > 3 ? p[3] : 1 };
    }
    return null;
  };
  const over = (fg, bg) => ({
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  });
  const lin = (c) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
  const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  const ratio = (a, b) => {
    const l1 = lum(a); const l2 = lum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const backdrop = (el) => {
    const layers = [];
    let n = el;
    while (n && n.nodeType === 1) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0) layers.push(c);
      n = n.parentElement;
    }
    let out = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = layers.length - 1; i >= 0; i -= 1) out = over(layers[i], out);
    return out;
  };
  const effectiveForeground = (el, bg) => {
    const cs = getComputedStyle(el);
    const fg = parse(cs.color) || { r: 0, g: 0, b: 0, a: 1 };
    let opacity = 1;
    let n = el;
    while (n && n.nodeType === 1) {
      const o = Number(getComputedStyle(n).opacity);
      if (Number.isFinite(o)) opacity *= o;
      n = n.parentElement;
    }
    const a = Math.max(0, Math.min(1, fg.a * opacity));
    return over({ r: fg.r, g: fg.g, b: fg.b, a }, bg);
  };

  const white = { r: 255, g: 255, b: 255, a: 1 };
  const black = { r: 0, g: 0, b: 0, a: 1 };
  const controls = {
    whiteOnWhite: Math.round(ratio(white, white) * 100) / 100,
    blackOnWhite: Math.round(ratio(black, white) * 100) / 100,
  };
  const controlRatios = [];
  for (const el of root.querySelectorAll('[data-v7ph-refresh], #v3-v7-project-health-project')) {
    const bg = backdrop(el); const fg = effectiveForeground(el, bg);
    const cs = getComputedStyle(el);
    controlRatios.push({
      id: el.id || '', tag: el.tagName, ratio: Math.round(ratio(fg, bg) * 100) / 100,
      fontSize: parseFloat(cs.fontSize), color: cs.color, background: `rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`,
    });
  }

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const violations = [];
  const seen = new Set();
  let checked = 0;
  let minRatio = Infinity;
  let minMeta = null;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const text = String(node.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const el = node.parentElement;
    if (!el || seen.has(el)) continue;
    seen.add(el);
    if (el.closest('.sr-only,[hidden],script,style,noscript,template,option,optgroup')) continue;
    if (el.closest('details:not([open])')) continue;
    if (typeof el.checkVisibility === 'function'
      && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const cs = getComputedStyle(el);
    const fontSize = parseFloat(cs.fontSize);
    if (!Number.isFinite(fontSize)) continue;
    const fwRaw = cs.fontWeight;
    const fontWeight = fwRaw === 'bold' ? 700 : (parseInt(fwRaw, 10) || 400);
    const bg = backdrop(el);
    const fg = effectiveForeground(el, bg);
    const r = ratio(fg, bg);
    const large = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
    const need = large ? 3 : 4.5;
    checked += 1;
    const meta = {
      text: text.slice(0, 90),
      ratio: Math.round(r * 100) / 100,
      need,
      fontSize,
      fontWeight,
      color: cs.color,
      background: `rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`,
    };
    if (r < minRatio) { minRatio = r; minMeta = meta; }
    if (r + 1e-9 < need) violations.push(meta);
  }
  violations.sort((a, b) => a.ratio - b.ratio);
  return {
    theme: document.documentElement.dataset.theme || 'light',
    direction: getComputedStyle(root).direction,
    checked,
    controls,
    controlRatios,
    minRatio: Math.round(minRatio * 100) / 100,
    min: minMeta,
    violations: violations.slice(0, 25),
    violationCount: violations.length,
  };
}

// ===========================================================================
// LIVE AUDIT — real Chromium + temp runtime + loopback IdP owner + signed-in
// observer / non-member / foreign contexts, two real listed projects.
// ===========================================================================
test('LIVE AUDIT — owner Project Health UI: 0 requests before selection/click (incl. one 15 s poll), selection alone 0, exactly one zero-input GET for the listed id, real report/provenance/unknowns/limitations with 0 action controls, fresh wrong-project/dishonest payloads refused, real 503 clears and recovers, non-owner blocked with 0 requests, focus/contrast/a11y, dark/RTL/mobile, no external/errors, negative controls', { skip: LIVE_SKIP }, async () => {
  const { chromium } = livePlaywright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w491-ph-owner@shall.test';
  process.env.SHALL_OWNER_NAME = LIVE_OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 'v71-p108-project-health-ui-validation',
    task: 'SW-491/P1-08/H05/R05',
    status: 'INDEPENDENT_AUDIT — real Chromium + temp runtime + loopback IdP + two real listed projects; not a certification',
    branch: 'swarm/v71-p108-project-health-ui-validation',
    baseCommit: BASE_COMMIT,
    startedAt, finishedAt: null, ok: false,
    envGated: true,
    browser: null,
    underTest: {
      v3ClientSha256: sha256(SOURCE),
      v3StyleSha256: sha256(CSS),
      projectHealthRouteSha256: sha256(ROUTE_SOURCE),
      projectHealthAdapterSha256: sha256(ADAPTER_SOURCE),
      w478UiTestSha256: sha256(W478_SOURCE),
      w478HandoffSha256: sha256(W478_DOC),
      thisValidationTestSha256: SELF_SHA256,
    },
    runtime: { mode: 'temp in-memory SQLite through all migrations + fresh temp dataDir + dynamic loopback port + loopback test IdP' },
    route: { template: PH_ROUTE_PATH, method: 'GET' },
    allowedOrigins: [],
    checks: {},
    emulatedResponses: [],
    screenshots: [],
    findings: [],
    limits: [],
    consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [], externalRequests: [],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let browser = null;
  let context = null;
  const extraContexts = [];
  let server = null;
  let runtime = null;
  let idp = null;
  let tempBase = null;

  try {
    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w491-ph-ui-'));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    const port = await liveReserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: LIVE_AUTH_CLIENT_ID, clientSecret: LIVE_AUTH_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`,
        users: [LIVE_OWNER_USER, LIVE_OBSERVER_USER, LIVE_NONMEMBER_USER, LIVE_FOREIGN_USER], issuer: LIVE_AUTH_ISSUER,
      });
    } finally {
      if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
    }
    process.env.SHALL_GOOGLE_CLIENT_ID = LIVE_AUTH_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = LIVE_AUTH_CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE; delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;

    const { createApp } = await import('../src/app.js');
    runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp, v7Now: () => LIVE_NOW_MS, v7HostResourceFacts: () => ({}), v7WatchdogTickMs: 0 });
    const db = runtime.db;
    const bootstrap = runtime.bootstrap;
    await liveLinkOwner(runtime, { subject: LIVE_OWNER_USER.sub });
    const ownerTenantId = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id).tenant_id;
    const ownerOrgId = db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(bootstrap.workspaceId).org_id;

    // Observer: a real linked identity in the owner's organization, normalized
    // to the read-granting `observer` membership role (server route: 200).
    const observerId = 'u_w491_observer';
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(observerId, ownerTenantId, LIVE_OBSERVER_USER.email, 'W491 Observer', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(ownerOrgId, observerId, 'org_owner');
    await liveLinkOwner(runtime, { subject: LIVE_OBSERVER_USER.sub, ownerUserId: observerId });
    liveSetMembershipRoles(db, observerId, ['observer']);
    db.prepare('UPDATE org_members SET org_role = ? WHERE org_id = ? AND user_id = ?').run('member', ownerOrgId, observerId);

    // Same-tenant other-organization owner: linked, but not a member of the
    // owner's organization (server route: 404 authz/not-found).
    const nonmemberId = 'u_w491_nonmember';
    const otherOrgId = 'o_w491_other';
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(otherOrgId, ownerTenantId, 'W491 Other Org');
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(nonmemberId, ownerTenantId, LIVE_NONMEMBER_USER.email, 'W491 Nonmember', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(otherOrgId, nonmemberId, 'org_owner');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run('w_w491_other', otherOrgId, 'W491 Other Workspace');
    await liveLinkOwner(runtime, { subject: LIVE_NONMEMBER_USER.sub, ownerUserId: nonmemberId });

    // Foreign-tenant organization owner with its own foreign project.
    const foreignTenantId = 't_w491_foreign';
    const foreignOrgId = 'o_w491_foreign';
    const foreignId = 'u_w491_foreign';
    const foreignWorkspaceId = 'w_w491_foreign';
    const foreignProjectId = 'p_w491_foreign';
    db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)').run(foreignTenantId, 'w491-foreign', 'W491 Foreign Tenant');
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(foreignOrgId, foreignTenantId, 'W491 Foreign Org');
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(foreignId, foreignTenantId, LIVE_FOREIGN_USER.email, 'W491 Foreign Owner', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(foreignOrgId, foreignId, 'org_owner');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(foreignWorkspaceId, foreignOrgId, 'W491 Foreign Workspace');
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(foreignProjectId, foreignWorkspaceId, 'W491 Foreign Project', 'greenfield', 'active');
    await liveLinkOwner(runtime, { subject: LIVE_FOREIGN_USER.sub, ownerUserId: foreignId });

    const { serve } = await import('@hono/node-server');
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    const allowedOrigins = new Set([new URL(base).origin, new URL(idp.baseUrl).origin]);
    const originOf = (value) => { try { return new URL(value).origin; } catch { return ''; } };
    evidence.allowedOrigins = [...allowedOrigins];

    // --- real node-level auth + route contract -----------------------------
    const ownerCookie = await liveNodeSignIn(runtime.app);
    const observerCookie = await liveNodeSignIn(runtime.app, { params: { test_user: '1' } });
    const nonmemberCookie = await liveNodeSignIn(runtime.app, { params: { test_user: '2' } });
    const foreignCookie = await liveNodeSignIn(runtime.app, { params: { test_user: '3' } });
    const cookieRequest = async (cookie, method, path, body) => {
      const headers = {};
      if (cookie) headers.cookie = cookie;
      const init = { method, headers };
      if (body !== undefined) { headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
      const res = await runtime.app.request(`http://localhost${path}`, init);
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = null; }
      return { status: res.status, body: json, text, headers: res.headers };
    };

    const projectA = await cookieRequest(ownerCookie, 'POST', '/api/v1/projects', { workspaceId: bootstrap.workspaceId, name: 'W491 Project Health audit primary' });
    assert.ok(projectA.status >= 200 && projectA.status < 300, `project A create failed: ${projectA.status} ${projectA.text.slice(0, 300)}`);
    const projectIdA = projectA.body.project.id;
    const projectB = await cookieRequest(ownerCookie, 'POST', '/api/v1/projects', { workspaceId: bootstrap.workspaceId, name: 'W491 Project Health audit secondary' });
    assert.ok(projectB.status >= 200 && projectB.status < 300, `project B create failed: ${projectB.status} ${projectB.text.slice(0, 300)}`);
    const projectIdB = projectB.body.project.id;
    const healthPathA = `${PH_PATH_BASE}/${encodeURIComponent(projectIdA)}/health`;
    const healthUrlA = `${base}${healthPathA}`;

    // Real persisted evidence rows the adapter reads with SELECT-only SQL.
    const insertPromptRun = db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, status, created_at, started_at, completed_at, updated_at) VALUES (?,?,?,?,?,?,?,?)');
    insertPromptRun.run('run_w491_a_completed', projectIdA, 'W491 seeded completed prompt', 'completed', LIVE_RECENT, LIVE_RECENT, LIVE_RECENT, LIVE_RECENT);
    insertPromptRun.run('run_w491_a_failed', projectIdA, 'W491 seeded failed prompt', 'failed', LIVE_RECENT, LIVE_RECENT, LIVE_RECENT, LIVE_RECENT);
    insertPromptRun.run('run_w491_b_completed', projectIdB, 'W491 seeded prompt for the other project', 'completed', LIVE_RECENT, LIVE_RECENT, LIVE_RECENT, LIVE_RECENT);
    db.prepare('INSERT INTO verification_runs (id, project_id, title, status, created_at, updated_at) VALUES (?,?,?,?,?,?)')
      .run('vr_w491_a_1', projectIdA, 'W491 seeded verification run', 'open', LIVE_RECENT, LIVE_RECENT);
    db.prepare('INSERT INTO verification_findings (id, run_id, severity, title, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
      .run('vf_w491_a_1', 'vr_w491_a_1', 'high', 'W491 seeded open high finding', 'open', LIVE_RECENT, LIVE_RECENT);

    // Read-only snapshot of exactly the persisted tables the adapter reads.
    const snapshotTables = ['projects', 'prompt_runs', 'verification_runs', 'verification_findings', 'repositories', 'proactive_findings', 'workforce_settings'];
    const readOnlySnapshotRows = () => {
      const out = {};
      for (const table of snapshotTables) {
        const exists = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
        if (!exists) continue;
        // workforce_settings holds unrelated app state (e.g. v7.runtime.state.v1,
        // refreshed by the existing V7 Controls status route/hardware evaluation).
        // The Project Health adapter reads only the v7.lifecycle.% prefix plus
        // the integration-state key (which is inside that prefix), so snapshot
        // exactly those rows.
        out[table] = table === 'workforce_settings'
          ? db.prepare("SELECT * FROM workforce_settings WHERE key LIKE 'v7.lifecycle.%' ORDER BY rowid").all()
          : db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
      }
      return out;
    };
    const summarizeSnapshot = (rows) => ({
      sha256: sha256(JSON.stringify(rows)),
      rowCounts: Object.fromEntries(Object.entries(rows).map(([table, list]) => [table, list.length])),
    });
    const diffSnapshotRows = (before, after) => {
      const out = {};
      for (const table of Object.keys(before)) {
        if (JSON.stringify(before[table]) === JSON.stringify(after[table])) continue;
        const changes = [];
        const max = Math.max(before[table].length, after[table].length);
        for (let i = 0; i < max; i += 1) {
          if (JSON.stringify(before[table][i]) !== JSON.stringify(after[table][i])) {
            changes.push({ index: i, before: before[table][i] ?? null, after: after[table][i] ?? null });
          }
        }
        out[table] = changes.slice(0, 5);
      }
      return out;
    };
    const snapshotBeforeRows = readOnlySnapshotRows();
    const snapshotBefore = summarizeSnapshot(snapshotBeforeRows);

    let apiRes = await cookieRequest(ownerCookie, 'GET', healthPathA);
    assert.equal(apiRes.status, 200, apiRes.text.slice(0, 500));
    assert.equal(apiRes.headers.get('cache-control'), 'no-store');
    const realPayloadA = apiRes.body;
    assert.equal(realPayloadA.schema, 'shall.projectHealthRoute.response.v1');
    assert.equal(realPayloadA.version, 1);
    assert.equal(realPayloadA.readOnly, true);
    assert.deepEqual(realPayloadA.route, { method: 'GET', path: PH_ROUTE_PATH });
    assert.equal(realPayloadA.projectId, projectIdA);
    assert.equal(realPayloadA.report.project.id, projectIdA);
    assert.equal(realPayloadA.report.project.name, 'W491 Project Health audit primary');
    assert.equal(realPayloadA.report.evaluatedAt, LIVE_ISO);
    assert.equal(realPayloadA.provenance.projectId, projectIdA);
    assert.equal(realPayloadA.actor.source, 'verified_session');
    assert.equal(realPayloadA.actor.userId, bootstrap.owner.id);
    assert.equal(typeof realPayloadA.actor.accountId, 'string');
    assert.ok(realPayloadA.actor.accountId.length > 0);
    assert.equal(realPayloadA.report.access.readOnly, true);
    assert.equal(realPayloadA.report.access.automatic, false);
    assert.equal(realPayloadA.report.access.executesActions, false);
    assert.equal(realPayloadA.report.access.mutatesProject, false);
    assert.equal(realPayloadA.report.access.grantsAuthorization, false);
    assert.equal(realPayloadA.report.access.actionDescriptorsOnly, true);
    assert.equal(realPayloadA.report.access.requiresOwnerAction, true);
    assert.equal(realPayloadA.report.healthy, false);
    assert.notEqual(realPayloadA.report.status, 'healthy');
    assert.ok(realPayloadA.report.reasons.length > 0, 'seeded evidence yields real reasons');
    assert.equal(realPayloadA.report.nextActions.length, realPayloadA.report.reasons.length);
    assert.equal(realPayloadA.report.summary.reasonCount, realPayloadA.report.reasons.length);
    assert.ok(realPayloadA.report.reasons.some((reason) => reason.classification === 'blocker'), 'the open high finding yields a blocker reason');
    assert.equal(/^[0-9a-f]{64}$/.test(realPayloadA.report.digest), true);
    assert.equal(realPayloadA.provenance.observed.promptRuns.rows, 2, 'the adapter observed both real prompt runs');
    assert.equal(realPayloadA.provenance.observed.verificationFindings.rows, 1, 'the adapter observed the real finding');
    assert.equal(Object.keys(realPayloadA.provenance.sections).length, 9, 'all 9 provenance sections exist');
    assert.ok(Array.isArray(realPayloadA.limitations) && realPayloadA.limitations.length >= 9, 'route limitations exist');
    const unknownKeys = EXPECTED_DIMENSION_KEYS.filter((key) => realPayloadA.report.dimensions[key].status === 'unknown');
    assert.deepEqual(unknownKeys, ['ci', 'dependencies', 'coverage', 'security'], 'the four non-persisted dimensions stay unknown');
    for (const key of unknownKeys) {
      assert.equal(realPayloadA.provenance.sections[key].supplied, false);
      assert.equal(realPayloadA.provenance.sections[key].reason, 'not_persisted');
    }
    evidence.checks.seed = {
      projectIdA, projectIdB,
      projectNames: { a: realPayloadA.report.project.name, b: projectB.body.project.name },
      evidenceRows: { promptRuns: 2, verificationRuns: 1, verificationFindings: 1 },
      observedPromptRuns: realPayloadA.provenance.observed.promptRuns.rows,
      observedVerificationFindings: realPayloadA.provenance.observed.verificationFindings.rows,
      unknownDimensionKeys: unknownKeys,
    };
    evidence.checks.realRoute = {
      ownerGet: 200, cacheControl: apiRes.headers.get('cache-control'), schema: realPayloadA.schema,
      evaluatedAt: realPayloadA.report.evaluatedAt, status: realPayloadA.report.status, severity: realPayloadA.report.severity,
      healthy: realPayloadA.report.healthy, reasons: realPayloadA.report.reasons.length,
      nextActions: realPayloadA.report.nextActions.length, limitations: realPayloadA.limitations.length,
      unknownDimensions: unknownKeys.length, unknownDimensionKeys: unknownKeys, digest: realPayloadA.report.digest,
      provenanceSections: Object.keys(realPayloadA.provenance.sections).length,
      promptRunsObserved: realPayloadA.provenance.observed.promptRuns.rows,
      verificationFindingsObserved: realPayloadA.provenance.observed.verificationFindings.rows,
      actorUserId: realPayloadA.actor.userId, actorSource: realPayloadA.actor.source,
    };

    // The OTHER listed project's real payload is fetched for the wrong-project case.
    const resB = await cookieRequest(ownerCookie, 'GET', `${PH_PATH_BASE}/${encodeURIComponent(projectIdB)}/health`);
    assert.equal(resB.status, 200, resB.text.slice(0, 300));
    const realPayloadB = resB.body;
    assert.equal(realPayloadB.projectId, projectIdB);
    assert.equal(realPayloadB.report.project.id, projectIdB);
    assert.equal(realPayloadB.provenance.projectId, projectIdB);
    assert.notEqual(realPayloadB.report.project.name, realPayloadA.report.project.name);
    assert.notEqual(realPayloadB.report.digest, realPayloadA.report.digest);

    // Auth matrix: owner 200; real observer 200 (read grant); same-tenant
    // non-member 404; foreign owner 404; instance owner on the foreign project
    // 404; signed-out 401; POST 405 + Allow: GET.
    const observerRes = await cookieRequest(observerCookie, 'GET', healthPathA);
    assert.equal(observerRes.status, 200, observerRes.text.slice(0, 300));
    assert.equal(observerRes.body.report.project.id, projectIdA);
    assert.equal(observerRes.body.actor.userId, observerId, 'the observer is the verified actor, not the owner');
    const nonmemberRes = await cookieRequest(nonmemberCookie, 'GET', healthPathA);
    assert.equal(nonmemberRes.status, 404, nonmemberRes.text.slice(0, 300));
    assert.equal('report' in nonmemberRes.body, false);
    assert.equal(nonmemberRes.body.code, 'authz/not-found');
    const foreignRes = await cookieRequest(foreignCookie, 'GET', healthPathA);
    assert.equal(foreignRes.status, 404, foreignRes.text.slice(0, 300));
    assert.equal('report' in foreignRes.body, false);
    assert.equal(foreignRes.body.code, 'authz/not-found');
    const anonRes = await cookieRequest(null, 'GET', healthPathA);
    assert.equal(anonRes.status, 401);
    assert.equal('report' in anonRes.body, false);
    const ownerForeignRes = await cookieRequest(ownerCookie, 'GET', `${PH_PATH_BASE}/${encodeURIComponent(foreignProjectId)}/health`);
    assert.equal(ownerForeignRes.status, 404, 'the instance owner is not a wildcard for a foreign project');
    const postRes = await cookieRequest(ownerCookie, 'POST', healthPathA, {});
    assert.equal(postRes.status, 405);
    assert.match(postRes.headers.get('allow') || '', /GET/);
    assert.equal('report' in postRes.body, false);
    evidence.checks.authMatrix = {
      ownerGet: 200, observerGet: 200, nonmemberGet: 404, foreignGet: 404, ownerForeignGet: 404,
      signedOutGet: 401, ownerPost: 405, allow: postRes.headers.get('allow'), nonMemberCode: nonmemberRes.body.code,
      observerActorUserId: observerRes.body.actor.userId,
    };

    // Request-supplied query values never change the report and are not echoed.
    const spoof = await cookieRequest(ownerCookie, 'GET', `${healthPathA}?ownerId=ATTACK&projectId=ATTACK&now=2030-01-01T00:00:00.000Z&databasePath=ATTACK`);
    assert.equal(spoof.status, 200);
    assert.deepEqual(spoof.body.report, realPayloadA.report, 'query inputs never change the report');
    assert.equal(JSON.stringify(spoof.body).includes('ATTACK'), false, 'query values never echo');
    evidence.checks.requestInputRefused = { status: spoof.status, reportEqual: true, attackerValuesEchoed: false };

    const snapshotAfterNodeRows = readOnlySnapshotRows();
    const snapshotAfterNodeReads = summarizeSnapshot(snapshotAfterNodeRows);
    assert.deepEqual(snapshotAfterNodeReads, snapshotBefore, 'node-level owner GETs are read-only over the adapter read tables');
    evidence.checks.readOnly = { snapshotBefore, snapshotAfterNodeReads };

    // --- real Chromium owner flow ------------------------------------------
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const allRequestDetails = [];
    const healthRequestDetails = [];
    const healthPathMatch = (urlString) => {
      try {
        const p = new URL(urlString).pathname;
        return p.startsWith(`${PH_PATH_BASE}/`) && p.endsWith('/health');
      } catch { return false; }
    };
    page.on('request', (req) => {
      let postData = null;
      try { postData = req.postData(); } catch { postData = null; }
      const detail = { url: req.url(), method: req.method(), resourceType: req.resourceType(), postData };
      allRequestDetails.push(detail);
      if (healthPathMatch(detail.url)) healthRequestDetails.push(detail);
    });
    const scenarioErrors = { console: [], page: [], server: [], failed: [] };
    page.on('console', (msg) => { if (msg.type() === 'error') { evidence.consoleErrors.push(msg.text()); scenarioErrors.console.push(msg.text()); } });
    page.on('pageerror', (err) => { evidence.pageErrors.push(err.message); scenarioErrors.page.push(err.message); });
    page.on('response', (res) => { if (res.status() >= 400) { evidence.serverErrors.push(`${res.status()} ${res.url()}`); scenarioErrors.server.push(`${res.status()} ${res.url()}`); } });
    page.on('requestfailed', (req) => { evidence.requestFailures.push(`${req.url()} ${req.failure()?.errorText || ''}`); scenarioErrors.failed.push(req.url()); });

    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('[data-auth-action="signin"]').click();
    await page.waitForFunction(() => {
      const u = new URL(location.href);
      return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
    }, null, { timeout: 30000 });
    await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), LIVE_OWNER_DISPLAY_NAME, { timeout: 30000 });
    await liveSettleNetwork(page);

    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
    await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('[data-settings-card="v7-controls"]', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('#v3-settings-v7-body [data-v7ph-refresh]', { state: 'attached', timeout: 30000 });
    await page.locator('[data-v7-settings-nav="v7-controls"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-controls', null, { timeout: 10000 });
    await liveSettleNetwork(page);
    await liveSleep(250);

    assert.equal(healthRequestDetails.length, 0, 'boot + sign-in + settings + V7 load + nav never request project health');

    const idle = await page.evaluate((wanted) => {
      const section = document.querySelector('[data-v7-section="project-health"]');
      const select = document.querySelector('#v3-v7-project-health-project');
      return {
        section: Boolean(section),
        heading: document.querySelector('#v3-v7-project-health-title')?.textContent || '',
        empty: Boolean(document.querySelector('[data-v7ph-empty="1"]')),
        view: Boolean(document.querySelector('[data-v7ph-view="1"]')),
        error: Boolean(document.querySelector('[data-v7ph-error="1"]')),
        button: Boolean(document.querySelector('[data-v7ph-refresh]')),
        buttonLabel: (document.querySelector('[data-v7ph-refresh]')?.innerText || '').trim(),
        select: Boolean(select),
        options: [...(select?.options || [])].map((option) => ({ value: option.value, text: option.textContent.trim() })),
        selected: select?.value || '',
        label: document.querySelector('label[for="v3-v7-project-health-project"]')?.textContent?.trim() || '',
        live: document.querySelector('[data-v7ph-live="1"]')?.getAttribute('aria-live') || '',
        liveRole: document.querySelector('[data-v7ph-live="1"]')?.getAttribute('role') || '',
        noteLength: (document.getElementById('v3-v7-project-health-note')?.textContent || '').trim().length,
      };
    }, projectIdA);
    assert.equal(idle.section, true, 'Project Health section is present inside V7 Controls');
    assert.equal(idle.heading, 'Project Health');
    assert.equal(idle.empty, true, 'idle state before any request');
    assert.equal(idle.view, false, 'no report exists before the owner asks');
    assert.equal(idle.error, false);
    assert.equal(idle.button, true);
    assert.match(idle.buttonLabel, /Check Project Health/);
    assert.equal(idle.select, true);
    assert.equal(idle.label, 'Project');
    assert.ok(idle.options.some((option) => option.value === projectIdA && option.text === 'W491 Project Health audit primary'), 'the real primary project is listed by the loaded owner project list');
    assert.ok(idle.options.some((option) => option.value === projectIdB && option.text === 'W491 Project Health audit secondary'), 'the real secondary project is listed');
    assert.equal(idle.live, 'polite');
    assert.equal(idle.liveRole, 'status');
    assert.ok(idle.noteLength > 30, 'the read-only note exists');

    // One full 15 s V7 poll tick must still not request project health.
    const statusUrl = `${base}/api/v1/v7/status`;
    const statusRequests = () => allRequestDetails.filter((entry) => entry.url === statusUrl).length;
    const statusBeforePoll = statusRequests();
    const pollDeadline = Date.now() + 30000;
    while (Date.now() < pollDeadline && statusRequests() === statusBeforePoll) await liveSleep(200);
    assert.ok(statusRequests() > statusBeforePoll, 'a V7 poll tick request was observed');
    await liveSettleNetwork(page);
    await liveSleep(300);
    assert.equal(healthRequestDetails.length, 0, 'a full V7 poll tick (and its repaint) sends no project-health request');
    const idleAfterPoll = await page.evaluate((wanted) => ({
      view: Boolean(document.querySelector('[data-v7ph-view="1"]')),
      empty: Boolean(document.querySelector('[data-v7ph-empty="1"]')),
      error: Boolean(document.querySelector('[data-v7ph-error="1"]')),
      buttonLabel: (document.querySelector('[data-v7ph-refresh]')?.innerText || '').trim(),
      optionPresent: [...document.querySelectorAll('#v3-v7-project-health-project option')].some((option) => option.value === wanted),
    }), projectIdA);
    assert.equal(idleAfterPoll.empty, true, 'the poll repaint keeps the idle Project Health state');
    assert.equal(idleAfterPoll.view, false);
    assert.equal(idleAfterPoll.error, false);
    assert.match(idleAfterPoll.buttonLabel, /Check Project Health/);
    assert.equal(idleAfterPoll.optionPresent, true, 'the real project is still listed after the poll repaint');
    evidence.checks.onDemandBeforeClick = {
      ...idle,
      healthRequestsBeforeClick: healthRequestDetails.length,
      pollStatusRequestsObserved: statusRequests() - statusBeforePoll,
      afterPoll: idleAfterPoll,
    };

    const shot = async (name) => {
      if (!screenshotDir) return;
      mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: join(screenshotDir, name) });
      evidence.screenshots.push(name);
    };
    const scrollSectionIntoView = async (selector) => {
      await page.evaluate((targetSelector) => {
        const view = document.querySelector('#v3-view');
        const target = document.querySelector(targetSelector);
        if (view && target) {
          const previous = view.style.scrollBehavior;
          view.style.scrollBehavior = 'auto';
          view.scrollTop += target.getBoundingClientRect().top - view.getBoundingClientRect().top - 8;
          view.style.scrollBehavior = previous;
        }
      }, selector);
      await liveSleep(150);
    };
    await scrollSectionIntoView('[data-v7-section="project-health"]');
    await shot('v71-p108-project-health-ui-validation-idle.png');

    // Selection alone sends nothing: choose the OTHER listed project, then the
    // target listed project.
    await page.locator('#v3-v7-project-health-project').selectOption(projectIdB);
    await liveSleep(120);
    const afterSelectB = await page.evaluate(() => ({
      selected: document.querySelector('#v3-v7-project-health-project')?.value || '',
      view: Boolean(document.querySelector('[data-v7ph-view="1"]')),
      error: Boolean(document.querySelector('[data-v7ph-error="1"]')),
      empty: Boolean(document.querySelector('[data-v7ph-empty="1"]')),
    }));
    assert.equal(afterSelectB.selected, projectIdB);
    assert.equal(afterSelectB.view, false);
    assert.equal(afterSelectB.error, false);
    assert.equal(healthRequestDetails.length, 0, 'selecting the secondary listed project alone sends no request');
    await page.locator('#v3-v7-project-health-project').selectOption(projectIdA);
    await liveSleep(120);
    const afterSelectA = await page.evaluate(() => ({
      selected: document.querySelector('#v3-v7-project-health-project')?.value || '',
      view: Boolean(document.querySelector('[data-v7ph-view="1"]')),
      error: Boolean(document.querySelector('[data-v7ph-error="1"]')),
      empty: Boolean(document.querySelector('[data-v7ph-empty="1"]')),
    }));
    assert.equal(afterSelectA.selected, projectIdA);
    assert.equal(afterSelectA.view, false);
    assert.equal(afterSelectA.error, false);
    assert.equal(healthRequestDetails.length, 0, 'selecting the target listed project alone sends no request');
    evidence.checks.selectionOnly = { afterSelectB, afterSelectA, healthRequests: healthRequestDetails.length };

    // Explicit owner activation: focus the read control and press Enter.
    await page.locator('[data-v7ph-refresh]').focus();
    const [readResponse] = await Promise.all([
      page.waitForResponse((res) => res.url() === healthUrlA && res.request().method() === 'GET', { timeout: 30000 }),
      page.keyboard.press('Enter'),
    ]);
    assert.equal(readResponse.status(), 200);
    const uiPayload = await readResponse.json();
    assert.deepEqual(uiPayload, realPayloadA, 'the browser 200 payload equals the real owner route payload');
    await page.waitForSelector('[data-v7ph-view="1"]', { state: 'visible', timeout: 20000 });
    assert.equal(healthRequestDetails.length, 1, 'the explicit owner activation sends exactly one request');
    assert.equal(healthRequestDetails[0].url, healthUrlA, 'exact listed-project path — no query string');
    assert.equal(new URL(healthRequestDetails[0].url).search, '', 'no query string');
    assert.equal(healthRequestDetails[0].method, 'GET');
    assert.equal(healthRequestDetails[0].postData, null, 'no request body');

    const rendered = await page.evaluate(() => {
      const section = document.querySelector('[data-v7-section="project-health"]');
      const root = document.querySelector('[data-v7ph-view="1"]');
      const button = document.querySelector('[data-v7ph-refresh]');
      const select = document.querySelector('#v3-v7-project-health-project');
      const textOf = (el) => (el?.textContent || '').trim();
      const all = [...section.querySelectorAll('*')];
      const ids = [...section.querySelectorAll('[id]')].map((el) => el.id);
      const unresolved = [];
      for (const el of section.querySelectorAll('[aria-labelledby],[aria-describedby]')) {
        for (const attr of ['aria-labelledby', 'aria-describedby']) {
          for (const ref of (el.getAttribute(attr) || '').split(/\s+/).filter(Boolean)) {
            const target = document.getElementById(ref);
            if (!target || !(target.textContent || '').trim()) unresolved.push(`${attr}:${ref}`);
          }
        }
      }
      return {
        projectIdAttr: root?.getAttribute('data-v7ph-project-id') || '',
        statusAttr: root?.getAttribute('data-v7ph-status') || '',
        evaluatedAtAttr: root?.getAttribute('data-v7ph-evaluated-at') || '',
        text: section.innerText || '',
        textContent: section.textContent || '',
        rootText: root?.innerText || '',
        dimensions: [...root.querySelectorAll('[data-v7ph-dimension]')].map((el) => ({ key: el.getAttribute('data-v7ph-dimension'), status: el.getAttribute('data-v7ph-dimension-status') })),
        reasons: root.querySelectorAll('[data-v7ph-reason]').length,
        reasonCodes: [...root.querySelectorAll('[data-v7ph-reason]')].map((el) => el.getAttribute('data-v7ph-reason')),
        actions: root.querySelectorAll('[data-v7ph-action]').length,
        actionCodes: [...root.querySelectorAll('[data-v7ph-action]')].map((el) => el.getAttribute('data-v7ph-action')),
        unknowns: [...root.querySelectorAll('[data-v7ph-unknown]')].map((el) => el.getAttribute('data-v7ph-unknown')),
        limitationTexts: [...root.querySelectorAll('[data-v7ph-limitation="1"]')].map((el) => (el.textContent || '').trim()),
        provenanceSections: [...root.querySelectorAll('[data-v7ph-provenance-section]')].map((el) => ({ key: el.getAttribute('data-v7ph-provenance-section'), supplied: el.getAttribute('data-v7ph-provenance-supplied') })),
        provenanceText: root.querySelector('[data-v7ph-provenance="1"]')?.innerText || '',
        provenanceTextContent: root.querySelector('[data-v7ph-provenance="1"]')?.textContent || '',
        honestyText: root.querySelector('[data-v7ph-honesty="1"]')?.innerText || '',
        unknownsText: root.querySelector('[data-v7ph-unknowns="1"]')?.innerText || '',
        unknownsHeading: textOf(root.querySelector('[data-v7ph-unknowns="1"] h5')),
        freshnessText: root.querySelector('[data-v7ph-freshness="1"]')?.innerText || '',
        caveatText: root.querySelector('[data-v7ph-caveat="1"]')?.innerText || '',
        digestText: root.querySelector('[data-v7ph-digest="1"]')?.innerText || '',
        kpiStatus: root.querySelector('[data-v7ph-kpi="status"]')?.innerText || '',
        kpiProject: root.querySelector('[data-v7ph-kpi="project"]')?.innerText || '',
        kpiEvaluated: root.querySelector('[data-v7ph-kpi="evaluated"]')?.innerText || '',
        kpiOwner: root.querySelector('[data-v7ph-kpi="owner"]')?.innerText || '',
        kpiReasons: root.querySelector('[data-v7ph-kpi="reasons"]')?.innerText || '',
        kpiRisks: root.querySelector('[data-v7ph-kpi="risks"]')?.innerText || '',
        kpiCoverage: root.querySelector('[data-v7ph-kpi="coverage"]')?.innerText || '',
        kpiFreshness: root.querySelector('[data-v7ph-kpi="freshness"]')?.innerText || '',
        subheadings: [...root.querySelectorAll('h5[id]')].map((el) => el.id),
        headings: [...section.querySelectorAll('h4,h5,h6')].map((el) => ({ tag: el.tagName, id: el.id, text: textOf(el) })),
        headingText: textOf(document.querySelector('#v3-v7-project-health-title')),
        viewButtons: root.querySelectorAll('button').length,
        viewLinks: root.querySelectorAll('a').length,
        viewForms: root.querySelectorAll('form').length,
        viewInputs: root.querySelectorAll('input,select,textarea').length,
        viewRoleButtons: root.querySelectorAll('[role="button"],[role="link"]').length,
        viewContentEditable: root.querySelectorAll('[contenteditable="true"]').length,
        viewTabindex: root.querySelectorAll('[tabindex]:not([tabindex="-1"])').length,
        viewClickAttrs: root.querySelectorAll('[onclick],[data-action],[data-apply],[data-v7ph-action-control]').length,
        viewDetails: root.querySelectorAll('details').length,
        viewSummary: root.querySelectorAll('summary').length,
        viewOpenDetails: root.querySelectorAll('details[open]').length,
        activeId: document.activeElement?.id || '',
        ariaDescribedByButton: button?.getAttribute('aria-describedby') || '',
        ariaDescribedBySelect: select?.getAttribute('aria-describedby') || '',
        liveRole: document.querySelector('[data-v7ph-live="1"]')?.getAttribute('role') || '',
        liveAria: document.querySelector('[data-v7ph-live="1"]')?.getAttribute('aria-live') || '',
        liveText: textOf(document.querySelector('[data-v7ph-live="1"]')),
        noteLength: textOf(document.getElementById('v3-v7-project-health-note')).length,
        duplicatesWithinSection: [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))],
        unresolvedAriaRefs: unresolved,
        sectionLabelledBy: section.getAttribute('aria-labelledby') || '',
        sectionLabelText: textOf(document.getElementById(section.getAttribute('aria-labelledby') || '')),
        maxRight: Math.max(...all.map((el) => el.getBoundingClientRect().right)),
        minLeft: Math.min(...all.map((el) => el.getBoundingClientRect().left)),
        innerWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        viewScrollWidth: document.querySelector('#v3-view').scrollWidth,
        viewClientWidth: document.querySelector('#v3-view').clientWidth,
        sectionScrollWidth: section.scrollWidth,
        sectionClientWidth: section.clientWidth,
        elementCount: all.length,
        refreshHeight: Math.round(button.getBoundingClientRect().height),
        refreshWidth: Math.round(button.getBoundingClientRect().width),
        selectWidth: Math.round(select.getBoundingClientRect().width),
        buttonLabel: textOf(button),
        buttonDisabled: button.disabled,
        buttonAriaDisabled: button.getAttribute('aria-disabled'),
      };
    });

    assert.equal(rendered.projectIdAttr, projectIdA);
    assert.equal(rendered.statusAttr, uiPayload.report.status);
    assert.equal(rendered.evaluatedAtAttr, uiPayload.report.evaluatedAt);
    assert.equal(rendered.headingText, 'Project Health');
    assert.equal(rendered.dimensions.length, 8, 'all eight dimensions render');
    assert.deepEqual(rendered.dimensions.map((d) => d.key), [...EXPECTED_DIMENSION_KEYS]);
    assert.deepEqual(rendered.dimensions.map((d) => d.status), EXPECTED_DIMENSION_KEYS.map((key) => uiPayload.report.dimensions[key].status));
    assert.equal(rendered.reasons, uiPayload.report.reasons.length);
    assert.deepEqual(rendered.reasonCodes, uiPayload.report.reasons.map((reason) => reason.code));
    assert.equal(rendered.actions, uiPayload.report.nextActions.length);
    assert.deepEqual(rendered.actionCodes, uiPayload.report.nextActions.map((action) => action.code));
    assert.deepEqual(rendered.unknowns, unknownKeys);
    assert.deepEqual(rendered.limitationTexts, uiPayload.limitations, 'every route limitation renders verbatim');
    assert.equal(rendered.limitationTexts.length, uiPayload.limitations.length);
    assert.equal(rendered.provenanceSections.length, 9);
    assert.deepEqual(
      rendered.provenanceSections.map((item) => item.key).sort(),
      Object.keys(uiPayload.provenance.sections).sort(),
      'all nine provenance section keys render (UI fixed order)',
    );
    for (const item of rendered.provenanceSections) {
      assert.equal(item.supplied, String(uiPayload.provenance.sections[item.key].supplied), `provenance supplied state ${item.key}`);
    }
    assert.match(rendered.provenanceText, /shall\.projectHealthAdapter\.v1/);
    assert.match(rendered.provenanceText, /verified_session/);
    assert.ok(rendered.provenanceText.includes(uiPayload.actor.userId), 'provenance shows the verified actor userId');
    assert.ok(rendered.provenanceText.includes(uiPayload.actor.accountId), 'provenance shows the verified actor accountId');
    assert.ok(rendered.provenanceText.includes(uiPayload.projectId), 'provenance shows the response projectId');
    assert.ok(rendered.provenanceText.includes('GET /api/v1/v7/projects/:projectId/health'), 'provenance shows the route template');
    assert.ok(rendered.provenanceText.includes('not_persisted'), 'provenance shows the not_persisted reason');
    assert.ok(rendered.provenanceText.includes(uiPayload.report.digest), 'provenance shows the report digest');
    assert.ok(rendered.digestText.includes(uiPayload.report.digest), 'the digest line carries the server digest');
    assert.ok(rendered.provenanceText.includes('Observed: repositories'), 'observed counts render');
    assert.ok(rendered.provenanceText.includes('Prompt run statuses:'), 'prompt run byStatus renders');
    assert.ok(rendered.provenanceText.includes('Integration: targets'), 'integration counters render');
    assert.equal(rendered.honestyText.includes('never repairs, approves, schedules, executes, grants or mutates anything'), true);
    assert.equal(rendered.honestyText.includes('Unknown is not healthy'), true);
    assert.equal(rendered.unknownsText.includes('Unknown is not healthy'), true);
    assert.match(rendered.unknownsText, /not persisted/);
    assert.ok(rendered.unknownsHeading.includes(`${unknownKeys.length} of 8 dimensions unknown`), 'unknown count heading matches the payload');
    assert.ok(rendered.unknownsText.includes('not_persisted'), 'unknown dimensions carry their provenance reason');
    assert.ok(rendered.caveatText.includes('not a signature'), 'digest caveat rendered');
    assert.ok(rendered.caveatText.includes('point-in-time'), 'point-in-time caveat rendered');
    assert.ok(rendered.kpiStatus.includes(String(uiPayload.report.status)), 'status KPI matches the server report');
    assert.ok(rendered.kpiStatus.includes(String(uiPayload.report.severity)), 'severity KPI matches');
    assert.ok(rendered.kpiProject.includes(uiPayload.report.project.name), 'project name KPI matches');
    assert.ok(rendered.kpiProject.includes(projectIdA), 'project id KPI matches');
    assert.ok(rendered.kpiEvaluated.includes(uiPayload.report.evaluatedAt), 'server evaluated-at shown');
    assert.ok(rendered.kpiReasons.includes(String(uiPayload.report.reasons.length)), 'reason count KPI matches');
    assert.ok(rendered.kpiCoverage.includes('unknown'), 'coverage is shown as unknown (server null)');
    assert.ok(rendered.kpiFreshness.includes(uiPayload.report.freshness.state), 'freshness KPI matches the server state');
    assert.ok(rendered.freshnessText.includes('trend'), 'trend text renders');
    assert.ok(rendered.text.includes(uiPayload.report.project.name), 'project name shown in the report');
    assert.ok(rendered.text.includes(uiPayload.report.digest), 'report digest shown');
    assert.ok(rendered.text.includes(uiPayload.limitations[0]), 'a route limitation string is shown verbatim');
    assert.equal(rendered.viewButtons, 0, 'no button inside the report view');
    assert.equal(rendered.viewLinks, 0, 'no link inside the report view');
    assert.equal(rendered.viewForms, 0, 'no form inside the report view');
    assert.equal(rendered.viewInputs, 0, 'no input/select/textarea inside the report view');
    assert.equal(rendered.viewRoleButtons, 0, 'no role=button/link inside the report view');
    assert.equal(rendered.viewContentEditable, 0);
    assert.equal(rendered.viewTabindex, 0, 'no extra tabbable action inside the report view');
    assert.equal(rendered.viewClickAttrs, 0, 'no click-handler attribute inside the report view');
    assert.equal(rendered.viewSummary, rendered.viewDetails, 'only native disclosure details/summary exist');
    assert.ok(rendered.viewDetails >= 1, 'native disclosure details exist for dimension counts/provenance notes');
    assert.equal(rendered.activeId, 'v3-v7-project-health-refresh', 'focus returns to the read control after the repaint');
    assert.equal(rendered.ariaDescribedByButton, 'v3-v7-project-health-note');
    assert.equal(rendered.ariaDescribedBySelect, 'v3-v7-project-health-note');
    assert.ok(rendered.noteLength > 30);
    assert.equal(rendered.liveRole, 'status');
    assert.equal(rendered.liveAria, 'polite');
    assert.equal(rendered.liveText, 'Project Health report loaded.');
    assert.deepEqual(rendered.duplicatesWithinSection, [], 'no duplicate ids within the Project Health section');
    assert.deepEqual(rendered.unresolvedAriaRefs, [], 'all aria-labelledby/aria-describedby refs resolve to text');
    assert.equal(rendered.sectionLabelledBy, 'v3-v7-project-health-title');
    assert.equal(rendered.sectionLabelText, 'Project Health');
    assert.equal(rendered.headings[0].tag, 'H4');
    assert.equal(rendered.headings[0].id, 'v3-v7-project-health-title');
    for (const id of ['v3-v7-ph-dimensions-title', 'v3-v7-ph-reasons-title', 'v3-v7-ph-actions-title', 'v3-v7-ph-freshness-title', 'v3-v7-ph-provenance-title', 'v3-v7-ph-unknowns-title', 'v3-v7-ph-limitations-title']) {
      assert.ok(rendered.subheadings.includes(id), `subheading ${id} present`);
    }
    assert.ok(rendered.maxRight <= rendered.innerWidth + 1, `desktop: no rendered element exceeds the viewport right (${rendered.maxRight} <= ${rendered.innerWidth})`);
    assert.ok(rendered.minLeft >= -1, 'desktop: no rendered element exceeds the viewport left');
    assert.ok(rendered.docScrollWidth <= rendered.innerWidth + 1, 'desktop: no document horizontal overflow');
    assert.ok(rendered.viewScrollWidth <= rendered.viewClientWidth + 1, 'desktop: no #v3-view horizontal overflow');
    assert.ok(rendered.sectionScrollWidth <= rendered.sectionClientWidth + 1, 'desktop: no Project Health section horizontal overflow');
    assert.ok(rendered.refreshHeight >= 24 && rendered.refreshWidth >= 24, 'read control meets the 24x24 target');
    assert.ok(rendered.selectWidth > 0);
    assert.match(rendered.buttonLabel, /Refresh Project Health/);
    assert.equal(rendered.buttonDisabled, false);
    assert.equal(rendered.buttonAriaDisabled, null);
    evidence.checks.ownerUi = {
      projectIdAttr: rendered.projectIdAttr, statusAttr: rendered.statusAttr, evaluatedAtAttr: rendered.evaluatedAtAttr,
      dimensions: rendered.dimensions, reasons: rendered.reasons, actions: rendered.actions,
      unknowns: rendered.unknowns, unknownCount: rendered.unknowns.length,
      limitations: rendered.limitationTexts.length, provenanceSections: rendered.provenanceSections.length,
      viewButtons: rendered.viewButtons, viewLinks: rendered.viewLinks, viewForms: rendered.viewForms, viewInputs: rendered.viewInputs,
      viewRoleButtons: rendered.viewRoleButtons, viewContentEditable: rendered.viewContentEditable, viewTabindex: rendered.viewTabindex,
      viewClickAttrs: rendered.viewClickAttrs, viewDetails: rendered.viewDetails, viewSummary: rendered.viewSummary,
      activeIdAfterLoad: rendered.activeId, ariaDescribedByButton: rendered.ariaDescribedByButton,
      ariaDescribedBySelect: rendered.ariaDescribedBySelect, liveRole: rendered.liveRole, liveAria: rendered.liveAria,
      liveText: rendered.liveText, noteLength: rendered.noteLength, duplicatesWithinSection: rendered.duplicatesWithinSection,
      unresolvedAriaRefs: rendered.unresolvedAriaRefs, headings: rendered.headings, elementCount: rendered.elementCount,
      kpiStatus: rendered.kpiStatus, kpiProject: rendered.kpiProject, kpiEvaluated: rendered.kpiEvaluated,
      kpiOwner: rendered.kpiOwner, kpiReasons: rendered.kpiReasons, kpiRisks: rendered.kpiRisks,
      kpiCoverage: rendered.kpiCoverage, kpiFreshness: rendered.kpiFreshness,
      unknownsHeading: rendered.unknownsHeading, honestyText: rendered.honestyText, caveatText: rendered.caveatText,
    };

    await scrollSectionIntoView('[data-v7-section="project-health"]');
    await shot('v71-p108-project-health-ui-validation-report-light.png');

    // --- accessible tree / keyboard disclosure / focus ring / target sizes ---
    const accessibleSnapshot = await page.locator('[data-v7-section="project-health"]').ariaSnapshot();
    assert.match(accessibleSnapshot, /button "Refresh Project Health"/, 'accessible tree exposes the read control by name');
    assert.match(accessibleSnapshot, /heading "Project Health" \[level=4\]/, 'accessible tree exposes the h4 section heading');
    assert.match(accessibleSnapshot, /combobox "Project"/, 'accessible tree exposes the labelled project picker');
    assert.match(accessibleSnapshot, /status/, 'accessible tree exposes the status/live region');

    const summarySelector = '[data-v7ph-dimension-counts] > summary';
    const summaryBefore = await page.evaluate((sel) => document.querySelector(sel)?.parentElement?.open ?? null, summarySelector);
    assert.equal(summaryBefore, false, 'dimension count disclosure starts closed');
    await page.locator(summarySelector).first().focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction((sel) => document.querySelector(sel)?.parentElement?.open === true, summarySelector, { timeout: 5000 });
    await page.keyboard.press('Enter');
    await page.waitForFunction((sel) => document.querySelector(sel)?.parentElement?.open === false, summarySelector, { timeout: 5000 });

    // Keyboard modality for the focus ring: Tab then Shift+Tab returns to the
    // read control and matches :focus-visible.
    await page.locator('[data-v7ph-refresh]').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    const a11y = await page.evaluate(() => {
      const section = document.querySelector('[data-v7-section="project-health"]');
      const button = document.querySelector('[data-v7ph-refresh]');
      const select = document.querySelector('#v3-v7-project-health-project');
      const rect = button.getBoundingClientRect();
      const cs = getComputedStyle(button);
      const summaries = [...section.querySelectorAll('summary')].map((el) => {
        const r = el.getBoundingClientRect();
        return { height: Math.round(r.height), width: Math.round(r.width) };
      });
      return {
        activeId: document.activeElement?.id || '',
        focusVisible: button.matches(':focus-visible'),
        outlineStyle: cs.outlineStyle,
        outlineWidth: cs.outlineWidth,
        outlineOffset: cs.outlineOffset,
        button: { height: Math.round(rect.height), width: Math.round(rect.width) },
        summaryCount: summaries.length,
        minSummaryHeight: summaries.length ? Math.min(...summaries.map((entry) => entry.height)) : null,
        minSummaryWidth: summaries.length ? Math.min(...summaries.map((entry) => entry.width)) : null,
        sectionLabelledById: section.getAttribute('aria-labelledby') || '',
        buttonType: button.getAttribute('type'),
        buttonAriaDisabled: button.getAttribute('aria-disabled'),
        selectLabelText: document.querySelector('label[for="v3-v7-project-health-project"]')?.textContent?.trim() || '',
        selectDisabled: select.disabled,
        buttonDisabled: button.disabled,
      };
    });
    assert.equal(a11y.activeId, 'v3-v7-project-health-refresh', 'keyboard Tab/Shift+Tab returns to the read control');
    assert.equal(a11y.focusVisible, true, 'the focused read control matches :focus-visible');
    assert.notEqual(a11y.outlineStyle, 'none', 'focus ring is rendered');
    assert.ok(parseFloat(a11y.outlineWidth) >= 2, 'focus ring outline is at least 2px');
    assert.ok(a11y.button.height >= 24 && a11y.button.width >= 24, 'read control target is at least 24x24');
    assert.equal(a11y.buttonType, 'button');
    assert.equal(a11y.buttonAriaDisabled, null);
    assert.equal(a11y.buttonDisabled, false);
    assert.equal(a11y.selectLabelText, 'Project');
    assert.equal(a11y.selectDisabled, false);
    assert.equal(a11y.sectionLabelledById, 'v3-v7-project-health-title');

    // --- measured WCAG 2.x text contrast (light, all details open) ----------
    await page.evaluate(() => document.querySelectorAll('[data-v7-section="project-health"] details').forEach((d) => { d.open = true; }));
    await liveSleep(150);
    const contrastLight = await page.evaluate(w491ContrastProbe);
    assert.equal(contrastLight.error, undefined, `contrast probe ran (${contrastLight.error || 'ok'})`);
    assert.ok(contrastLight.checked >= 40, `contrast probe measured rendered text (${contrastLight.checked} text elements)`);
    assert.equal(contrastLight.controls.whiteOnWhite, 1, 'negative control: white-on-white computes 1.00');
    assert.equal(contrastLight.controls.blackOnWhite, 21, 'negative control: black-on-white computes 21.00');
    assert.deepEqual(contrastLight.violations, [], `light theme WCAG AA contrast violations: ${JSON.stringify(contrastLight.violations.slice(0, 5))}`);
    for (const control of contrastLight.controlRatios) assert.ok(control.ratio >= 4.5, `control ${control.id} contrast ${control.ratio} >= 4.5`);

    // --- dark theme ---------------------------------------------------------
    const lightColors = await page.evaluate(() => {
      const root = document.querySelector('[data-v7ph-view="1"]');
      return { color: getComputedStyle(root).color, pageBg: getComputedStyle(document.body).backgroundColor };
    });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await liveSleep(200);
    const darkColors = await page.evaluate(() => {
      const root = document.querySelector('[data-v7ph-view="1"]');
      return { color: getComputedStyle(root).color, pageBg: getComputedStyle(document.body).backgroundColor, theme: document.documentElement.dataset.theme };
    });
    assert.equal(darkColors.theme, 'dark');
    assert.notEqual(darkColors.color, lightColors.color, 'dark theme changes the computed Project Health text colour');
    const contrastDark = await page.evaluate(w491ContrastProbe);
    assert.equal(contrastDark.controls.whiteOnWhite, 1);
    assert.deepEqual(contrastDark.violations, [], `dark theme WCAG AA contrast violations: ${JSON.stringify(contrastDark.violations.slice(0, 5))}`);
    for (const control of contrastDark.controlRatios) assert.ok(control.ratio >= 4.5, `dark control ${control.id} contrast ${control.ratio} >= 4.5`);
    evidence.checks.contrast = { light: contrastLight, dark: contrastDark };
    evidence.checks.contrastDarkColors = { lightColors, darkColors };
    await scrollSectionIntoView('[data-v7-section="project-health"]');
    await shot('v71-p108-project-health-ui-validation-report-dark.png');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await liveSleep(100);

    // --- RTL layout proof ---------------------------------------------------
    await page.evaluate(() => { document.documentElement.dir = 'rtl'; document.documentElement.lang = 'ar'; });
    await liveSleep(150);
    const rtl = await page.evaluate(() => {
      const section = document.querySelector('[data-v7-section="project-health"]');
      const root = document.querySelector('[data-v7ph-view="1"]');
      const view = document.querySelector('#v3-view');
      const all = [...section.querySelectorAll('*')];
      return {
        dir: document.documentElement.dir,
        rootDirection: getComputedStyle(root).direction,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1 || view.scrollWidth > view.clientWidth + 1,
        docScrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        sectionScrollWidth: section.scrollWidth,
        sectionClientWidth: section.clientWidth,
        minLeft: Math.min(...all.map((el) => el.getBoundingClientRect().left)),
      };
    });
    assert.equal(rtl.dir, 'rtl');
    assert.equal(rtl.rootDirection, 'rtl');
    assert.equal(rtl.overflow, false, 'RTL: no horizontal overflow');
    assert.ok(rtl.minLeft >= -1, 'RTL: no element spills past the viewport left edge');
    evidence.checks.responsive = { rtl };
    await scrollSectionIntoView('[data-v7-section="project-health"]');
    await shot('v71-p108-project-health-ui-validation-report-rtl.png');
    await page.evaluate(() => { document.documentElement.dir = 'ltr'; document.documentElement.lang = 'en'; });
    await liveSleep(100);

    // --- mobile 390x844 (+ extra 320 width check) ---------------------------
    await page.setViewportSize({ width: 390, height: 844 });
    await liveSleep(250);
    const mobile = await page.evaluate(() => {
      const section = document.querySelector('[data-v7-section="project-health"]');
      const root = document.querySelector('[data-v7ph-view="1"]');
      const button = document.querySelector('[data-v7ph-refresh]').getBoundingClientRect();
      const view = document.querySelector('#v3-view');
      const all = [...section.querySelectorAll('*')];
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1 || view.scrollWidth > view.clientWidth + 1,
        innerWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        sectionScrollWidth: section.scrollWidth,
        sectionClientWidth: section.clientWidth,
        maxRight: Math.max(...all.map((el) => el.getBoundingClientRect().right)),
        buttonHeight: Math.round(button.height),
        buttonWidth: Math.round(button.width),
        kpiColumns: getComputedStyle(section.querySelector('.v7-ph .v7-kpi-grid')).gridTemplateColumns.split(' ').length,
        hiddenOverflow: getComputedStyle(root).overflowX,
      };
    });
    assert.equal(mobile.overflow, false, 'mobile 390: no horizontal overflow');
    assert.ok(mobile.maxRight <= mobile.innerWidth + 1, 'mobile 390: no element extends past the viewport right edge');
    assert.ok(mobile.buttonHeight >= 24 && mobile.buttonWidth >= 24, 'mobile 390: read control >=24x24');
    assert.equal(mobile.kpiColumns, 2, 'mobile 390: KPI grid is two-up');
    const mobileContrast = await page.evaluate(w491ContrastProbe);
    assert.deepEqual(mobileContrast.violations, [], `mobile contrast violations: ${JSON.stringify(mobileContrast.violations.slice(0, 5))}`);
    await scrollSectionIntoView('[data-v7-section="project-health"]');
    await shot('v71-p108-project-health-ui-validation-report-mobile-390.png');
    await page.setViewportSize({ width: 320, height: 720 });
    await liveSleep(250);
    const narrow = await page.evaluate(() => {
      const section = document.querySelector('[data-v7-section="project-health"]');
      const view = document.querySelector('#v3-view');
      const all = [...section.querySelectorAll('*')];
      return {
        innerWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1 || view.scrollWidth > view.clientWidth + 1,
        maxRight: Math.max(...all.map((el) => el.getBoundingClientRect().right)),
        buttonHeight: Math.round(document.querySelector('[data-v7ph-refresh]').getBoundingClientRect().height),
        kpiColumns: getComputedStyle(section.querySelector('.v7-ph .v7-kpi-grid')).gridTemplateColumns.split(' ').length,
      };
    });
    assert.equal(narrow.overflow, false, '320 width: no horizontal overflow');
    assert.ok(narrow.maxRight <= narrow.innerWidth + 1, '320 width: nothing exceeds the viewport');
    assert.equal(narrow.kpiColumns, 1, '<=380px: KPI grid collapses to one column');
    await page.setViewportSize({ width: 1440, height: 900 });
    await liveSleep(200);
    evidence.checks.responsive = { ...evidence.checks.responsive, lightColors, darkColors, mobile, mobileContrast, narrow };
    evidence.checks.a11y = {
      accessibleSnapshot,
      accessibleSnapshotLines: accessibleSnapshot.split('\n').length,
      summaryKeyboardToggle: true,
      ...a11y,
      summaryBefore,
    };

    // --- negative control: the action-control detector is not vacuous --------
    const actionControlNegative = await page.evaluate(() => {
      const root = document.querySelector('[data-v7ph-view="1"]');
      const read = (r) => ({
        buttons: r.querySelectorAll('button').length,
        links: r.querySelectorAll('a').length,
        forms: r.querySelectorAll('form').length,
        tabbable: r.querySelectorAll('[tabindex]:not([tabindex="-1"])').length,
        total: r.querySelectorAll('button,a,form,input,select,textarea,[role="button"],[role="link"],[tabindex]:not([tabindex="-1"])').length,
      });
      const before = read(root);
      const forged = document.createElement('button');
      forged.type = 'button';
      forged.textContent = 'Apply all';
      forged.setAttribute('data-w491-injected-control', '1');
      root.appendChild(forged);
      const withInjected = read(root);
      forged.remove();
      const after = read(root);
      return { before, withInjected, after };
    });
    assert.equal(actionControlNegative.before.total, 0, 'the real report view has zero action controls');
    assert.equal(actionControlNegative.withInjected.total, 1, 'negative control: an injected action control is detected');
    assert.equal(actionControlNegative.withInjected.buttons, 1);
    assert.equal(actionControlNegative.after.total, 0, 'the injected control is removed and the view is unchanged');
    evidence.checks.negativeControls = { actionControlDetector: actionControlNegative };

    // --- REAL corrupt integration-state 503: the real route answers 503 ------
    const corruptKey = 'v7.lifecycle.integration.state';
    const corruptRowBefore = db.prepare('SELECT value_json, updated_at FROM workforce_settings WHERE key = ?').get(corruptKey) ?? null;
    const corruptValue = '{not-valid-json';
    const corruptUpdatedAt = new Date(LIVE_NOW_MS).toISOString();
    db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?) '
      + 'ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at')
      .run(corruptKey, corruptValue, corruptUpdatedAt);

    const healthCountBefore503 = healthRequestDetails.length;
    const [real503] = await Promise.all([
      page.waitForResponse((res) => res.url() === healthUrlA && res.request().method() === 'GET' && res.status() === 503, { timeout: 30000 }),
      page.locator('[data-v7ph-refresh]').click(),
    ]);
    assert.equal(real503.status(), 503, 'the REAL route answers 503 for the corrupted persisted integration state');
    const corruptBody = await real503.json().catch(() => null);
    assert.equal(corruptBody.code, 'project_health_route/state_corrupt');
    assert.deepEqual(Object.keys(corruptBody).sort(), ['code', 'error'], 'the 503 body is content-free {error, code}');
    await page.waitForSelector('[data-v7ph-error="1"]', { state: 'visible', timeout: 20000 });
    assert.equal(healthRequestDetails.length, healthCountBefore503 + 1, 'the corrupt-state check sent exactly one GET');

    const failedClosed = await page.evaluate((digest) => {
      const section = document.querySelector('[data-v7-section="project-health"]');
      const view = document.querySelector('[data-v7ph-view="1"]');
      const alert = document.querySelector('[data-v7ph-error="1"]');
      return {
        view: Boolean(view),
        error: Boolean(alert),
        hasAlert: Boolean(document.querySelector('[data-v7ph-error="1"][role="alert"]')),
        errorKind: alert?.getAttribute('data-v7ph-error-kind') || '',
        errorStatus: alert?.getAttribute('data-v7ph-error-status') || '',
        errorCode: alert?.getAttribute('data-v7ph-error-code') || '',
        errorText: alert?.innerText || '',
        staleDigest: (section?.innerText || '').includes(digest),
        staleReasonNodes: document.querySelectorAll('[data-v7ph-reason]').length,
        staleDimensionNodes: document.querySelectorAll('[data-v7ph-dimension]').length,
        staleDetails: document.querySelectorAll('[data-v7-section="project-health"] details').length,
        buttonLabel: (document.querySelector('[data-v7ph-refresh]')?.innerText || '').trim(),
        activeId: document.activeElement?.id || '',
        text: (section?.innerText || '').slice(0, 500),
      };
    }, String(realPayloadA.report.digest));
    assert.equal(failedClosed.view, false, '503 removes the previous report');
    assert.equal(failedClosed.error, true);
    assert.equal(failedClosed.hasAlert, true);
    assert.equal(failedClosed.errorKind, 'unavailable');
    assert.equal(failedClosed.errorStatus, '503');
    assert.equal(failedClosed.errorCode, 'project_health_route/state_corrupt');
    assert.match(failedClosed.errorText, /503/);
    assert.match(failedClosed.errorText, /state_corrupt/i);
    assert.equal(failedClosed.staleDigest, false, '503 leaves no stale digest text');
    assert.equal(failedClosed.staleReasonNodes, 0, '503 leaves no stale reason nodes');
    assert.equal(failedClosed.staleDimensionNodes, 0, '503 leaves no stale dimension nodes');
    assert.equal(failedClosed.staleDetails, 0, '503 leaves no stale disclosure nodes');
    assert.match(failedClosed.buttonLabel, /Check Project Health/);
    assert.equal(failedClosed.activeId, 'v3-v7-project-health-refresh', 'focus returns after the 503 repaint');
    const corruptAfter = db.prepare('SELECT value_json, updated_at FROM workforce_settings WHERE key = ?').get(corruptKey);
    assert.equal(corruptAfter.value_json, corruptValue, 'the failed read made no repair attempt');
    assert.equal(corruptAfter.updated_at, corruptUpdatedAt, 'the failed read did not rewrite the corrupt row timestamp');
    await scrollSectionIntoView('[data-v7-section="project-health"]');
    await shot('v71-p108-project-health-ui-validation-state-corrupt-503.png');

    // Restore the untouched temp state bytes; a fresh click recovers 200.
    if (corruptRowBefore) {
      db.prepare('UPDATE workforce_settings SET value_json = ?, updated_at = ? WHERE key = ?')
        .run(corruptRowBefore.value_json, corruptRowBefore.updated_at, corruptKey);
    } else {
      db.prepare('DELETE FROM workforce_settings WHERE key = ?').run(corruptKey);
    }
    const healthCountBeforeRecovery = healthRequestDetails.length;
    const [recoveredResponse] = await Promise.all([
      page.waitForResponse((res) => res.url() === healthUrlA && res.request().method() === 'GET' && res.status() === 200, { timeout: 30000 }),
      page.locator('[data-v7ph-refresh]').click(),
    ]);
    assert.equal(recoveredResponse.status(), 200);
    await page.waitForSelector('[data-v7ph-view="1"]', { state: 'visible', timeout: 20000 });
    const recovered = await page.evaluate(() => ({
      view: Boolean(document.querySelector('[data-v7ph-view="1"]')),
      error: Boolean(document.querySelector('[data-v7ph-error="1"]')),
      evaluatedAt: document.querySelector('[data-v7ph-view="1"]')?.getAttribute('data-v7ph-evaluated-at') || '',
      activeId: document.activeElement?.id || '',
      hasReason: document.querySelectorAll('[data-v7ph-reason]').length,
    }));
    assert.equal(recovered.view, true);
    assert.equal(recovered.error, false);
    assert.equal(recovered.evaluatedAt, uiPayload.report.evaluatedAt);
    assert.equal(recovered.activeId, 'v3-v7-project-health-refresh', 'focus returns after the recovery repaint');
    assert.equal(recovered.hasReason, uiPayload.report.reasons.length);
    assert.equal(healthRequestDetails.length, healthCountBeforeRecovery + 1);
    evidence.checks.failClosed503 = {
      real: true, emulated: false,
      how: 'corrupt workforce_settings[v7.lifecycle.integration.state] = invalid JSON in the live temp runtime; real GET /api/v1/v7/projects/<listedId>/health answered 503 state_corrupt; original row restored (or deleted) before recovery',
      status: 503, body: corruptBody, failedClosed,
      corruptBytesKept: corruptAfter.value_json === corruptValue,
      recovered,
    };

    // -----------------------------------------------------------------------
    // Fresh independent dishonest-200 cases in the real browser. For EACH case
    // the report view was painted from the REAL route just before, the single
    // activation fulfils one 200 payload derived from the real payload with one
    // dishonest/incorrect mutation, the view must be removed, and a REAL click
    // after unroute must recover before the next independent case begins.
    // -----------------------------------------------------------------------
    let forgedBody = null;
    const forgedFulfilled = [];
    await page.route(`**${healthPathA}`, async (route) => {
      if (route.request().method() !== 'GET' || !forgedBody) { await route.continue(); return; }
      forgedFulfilled.push({ url: route.request().url(), method: route.request().method(), postData: route.request().postData() });
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(forgedBody) });
    });
    evidence.emulatedResponses.push({
      kind: 'wrong-project + dishonest-200 payloads',
      how: 'Playwright page.route.fulfill of a 200 JSON body derived from the REAL owner payload with one wrong-project/dishonest mutation',
      why: 'prove the browser refuses wrong-project and dishonest payloads from a freshly painted report without mutating source',
      variants: [],
    });
    const forgedBase = JSON.parse(JSON.stringify(realPayloadA));
    const markerFor = (id) => `W491_FORGED_MARKER_${id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
    const variants = [
      { id: 'wrong-project-real-payload', usePayloadB: true, why: 'the REAL 200 payload for the other listed project is served for the requested project' },
      { id: 'report-project-id-mismatch', why: 'report.project.id names the other project', mutate: (p) => { p.report.project.id = projectIdB; } },
      { id: 'provenance-project-id-mismatch', why: 'provenance.projectId names the other project', mutate: (p) => { p.provenance.projectId = projectIdB; } },
      { id: 'top-level-readOnly-false', why: 'top-level readOnly is forged false', mutate: (p) => { p.readOnly = false; } },
      { id: 'access-executesActions-true', why: 'report.access.executesActions is forged true', mutate: (p) => { p.report.access.executesActions = true; } },
      { id: 'access-mutatesProject-true', why: 'report.access.mutatesProject is forged true', mutate: (p) => { p.report.access.mutatesProject = true; } },
      { id: 'access-requiresOwnerAction-false', why: 'report.access.requiresOwnerAction is forged false', mutate: (p) => { p.report.access.requiresOwnerAction = false; } },
      { id: 'healthy-true-while-status-unhealthy', why: 'healthy true while the status is still unhealthy', mutate: (p) => { p.report.healthy = true; } },
      { id: 'healthy-status-with-non-none-severity', why: 'healthy status with a non-none severity', mutate: (p) => { p.report.status = 'healthy'; p.report.healthy = true; p.report.severity = 'high'; } },
      { id: 'not-persisted-dimension-claimed-healthy', why: 'CI claimed healthy while its provenance is not_persisted', mutate: (p) => { p.report.dimensions.ci.status = 'healthy'; p.report.dimensions.ci.severity = 'none'; } },
      { id: 'next-actions-truncated', why: 'nextActions no longer one-to-one with reasons', mutate: (p) => { p.report.nextActions = p.report.nextActions.slice(0, -1); } },
      { id: 'summary-reason-count-mismatch', why: 'summary.reasonCount no longer equals reasons.length', mutate: (p) => { p.report.summary.reasonCount += 1; } },
      { id: 'limitations-empty', why: 'limitations is empty', mutate: (p) => { p.limitations = []; } },
      { id: 'digest-not-lowercase-hex', why: 'the digest is not 64 lowercase hex characters', mutate: (p) => { p.report.digest = 'not-a-digest'; } },
      { id: 'extra-top-level-key', why: 'an extra top-level key is present', mutate: (p) => { p.extra = ['apply']; } },
    ];
    evidence.emulatedResponses[0].variants = variants.map((variant) => variant.id);

    const rejected = [];
    for (const variant of variants) {
      const marker = variant.usePayloadB ? realPayloadB.report.digest : markerFor(variant.id);
      const body = variant.usePayloadB ? JSON.parse(JSON.stringify(realPayloadB)) : JSON.parse(JSON.stringify(forgedBase));
      if (!variant.usePayloadB) {
        variant.mutate(body);
        body.report.project.name = marker;
      }
      forgedBody = body;
      const beforeVariantCount = healthRequestDetails.length;
      const fulfilledBefore = forgedFulfilled.length;
      const [forgedResponse] = await Promise.all([
        page.waitForResponse((res) => res.url() === healthUrlA && res.request().method() === 'GET', { timeout: 15000 }),
        page.locator('[data-v7ph-refresh]').click(),
      ]);
      assert.equal(forgedResponse.status(), 200, `${variant.id}: emulated response is HTTP 200`);
      assert.equal(forgedFulfilled.length, fulfilledBefore + 1, `${variant.id}: forged response was used`);
      await page.waitForFunction(() => Boolean(document.querySelector('[data-v7ph-error="1"]')) && !document.querySelector('[data-v7ph-view="1"]'), null, { timeout: 15000 });
      const state = await page.evaluate(() => {
        const section = document.querySelector('[data-v7-section="project-health"]');
        const alert = document.querySelector('[data-v7ph-error="1"]');
        return {
          view: Boolean(document.querySelector('[data-v7ph-view="1"]')),
          error: Boolean(alert),
          hasAlert: Boolean(document.querySelector('[data-v7ph-error="1"][role="alert"]')),
          errorKind: alert?.getAttribute('data-v7ph-error-kind') || '',
          errorStatus: alert?.getAttribute('data-v7ph-error-status') || '',
          errorCode: alert?.getAttribute('data-v7ph-error-code') || '',
          errorText: (alert?.innerText || '').slice(0, 400),
          textContent: section?.textContent || '',
          staleReasonNodes: document.querySelectorAll('[data-v7ph-reason]').length,
          staleDimensionNodes: document.querySelectorAll('[data-v7ph-dimension]').length,
          buttonLabel: (document.querySelector('[data-v7ph-refresh]')?.innerText || '').trim(),
          activeId: document.activeElement?.id || '',
        };
      });
      assert.equal(state.view, false, `${variant.id}: dishonest 200 never paints a report view`);
      assert.equal(state.error, true, `${variant.id}: an error state is shown`);
      assert.equal(state.hasAlert, true, `${variant.id}: a role=alert is shown`);
      assert.equal(state.errorKind, 'invalid', `${variant.id}: invalid-shape error kind`);
      assert.equal(state.errorStatus, '200', `${variant.id}: error status records the tampered 200`);
      assert.equal(state.errorCode, 'ui/unexpected-shape', `${variant.id}: checker error code`);
      assert.match(state.errorText, /Unexpected runtime response/, `${variant.id}: the alert names the unexpected payload`);
      assert.equal(state.textContent.includes(marker), false, `${variant.id}: forged marker never painted`);
      assert.equal(state.textContent.includes(uiPayload.report.digest), false, `${variant.id}: prior stale digest is removed`);
      assert.equal(state.staleReasonNodes, 0, `${variant.id}: no stale reason node survives`);
      assert.equal(state.staleDimensionNodes, 0, `${variant.id}: no stale dimension node survives`);
      assert.match(state.buttonLabel, /Check Project Health/, `${variant.id}: button returns to Check label`);
      assert.equal(state.activeId, 'v3-v7-project-health-refresh', `${variant.id}: focus returns after the rejected payload`);
      assert.equal(healthRequestDetails.length, beforeVariantCount + 1, `${variant.id}: exactly one GET per activation`);

      // REAL recovery before the next independent case.
      forgedBody = null;
      const recoveryBefore = healthRequestDetails.length;
      const [recoveryResponse] = await Promise.all([
        page.waitForResponse((res) => res.url() === healthUrlA && res.request().method() === 'GET' && res.status() === 200, { timeout: 30000 }),
        page.locator('[data-v7ph-refresh]').click(),
      ]);
      assert.equal(recoveryResponse.status(), 200, `${variant.id}: real recovery 200`);
      await page.waitForSelector('[data-v7ph-view="1"]', { state: 'visible', timeout: 20000 });
      const recoveryState = await page.evaluate(() => ({
        view: Boolean(document.querySelector('[data-v7ph-view="1"]')),
        error: Boolean(document.querySelector('[data-v7ph-error="1"]')),
        activeId: document.activeElement?.id || '',
        status: document.querySelector('[data-v7ph-view="1"]')?.getAttribute('data-v7ph-status') || '',
        reasonCount: document.querySelectorAll('[data-v7ph-reason]').length,
      }));
      assert.equal(recoveryState.view, true, `${variant.id}: real route repaints the report`);
      assert.equal(recoveryState.error, false);
      assert.equal(recoveryState.activeId, 'v3-v7-project-health-refresh');
      assert.equal(recoveryState.status, uiPayload.report.status);
      assert.equal(recoveryState.reasonCount, uiPayload.report.reasons.length);
      assert.equal(healthRequestDetails.length, recoveryBefore + 1, `${variant.id}: exactly one recovery GET`);
      rejected.push({
        id: variant.id, why: variant.why, emulatedStatus: 200, rejected: true,
        errorKind: state.errorKind, errorStatus: state.errorStatus, errorCode: state.errorCode, errorText: state.errorText,
        forgedMarkerPainted: false, staleReportRemoved: true, activeId: state.activeId,
        freshRecovery: recoveryState,
      });
      if (variant.id === 'wrong-project-real-payload') await shot('v71-p108-project-health-ui-validation-wrong-project-rejected.png');
    }
    assert.equal(rejected.length, variants.length, 'all fresh wrong-project/dishonest cases were independently refused');
    evidence.checks.rejectedPayloads = {
      count: rejected.length, emulated: true, variants: rejected, forgedFulfilledCount: forgedFulfilled.length,
      everyCaseStartedFromFreshRealReport: true, everyCaseFollowedByRealRecovery: true,
    };

    // --- finding probe: coherent status flip (shape-valid, stale digest) ------
    // The browser checker validates field consistency but w478 §4 documents
    // that it does NOT recompute the canonical digest. This probe measures
    // whether a shape-valid "healthy" flip that leaves blocking reasons in place
    // is accepted. It is recorded as an observation, not weakened into a pass.
    const flipBody = JSON.parse(JSON.stringify(forgedBase));
    flipBody.report.status = 'healthy';
    flipBody.report.healthy = true;
    flipBody.report.severity = 'none';
    flipBody.report.project.name = 'W491_COHERENT_HEALTHY_FLIP_PROBE';
    assert.ok(flipBody.report.reasons.some((reason) => reason.classification === 'blocker'), 'the flip leaves a blocker reason in place');
    assert.equal(flipBody.report.digest, realPayloadA.report.digest, 'the flipped payload still carries the ORIGINAL (stale) digest');
    forgedBody = flipBody;
    const [flipResponse] = await Promise.all([
      page.waitForResponse((res) => res.url() === healthUrlA && res.request().method() === 'GET', { timeout: 15000 }),
      page.locator('[data-v7ph-refresh]').click(),
    ]);
    assert.equal(flipResponse.status(), 200);
    await liveSleep(400);
    const flipState = await page.evaluate((flipDigest) => {
      const section = document.querySelector('[data-v7-section="project-health"]');
      return {
        view: Boolean(document.querySelector('[data-v7ph-view="1"]')),
        error: Boolean(document.querySelector('[data-v7ph-error="1"]')),
        errorKind: document.querySelector('[data-v7ph-error="1"]')?.getAttribute('data-v7ph-error-kind') || '',
        statusAttr: document.querySelector('[data-v7ph-view="1"]')?.getAttribute('data-v7ph-status') || '',
        markerPainted: (section?.textContent || '').includes('W491_COHERENT_HEALTHY_FLIP_PROBE'),
        staleDigestDisplayed: (section?.textContent || '').includes(flipDigest),
        blockerReasonsShown: document.querySelectorAll('[data-v7ph-reason][data-v7ph-classification="blocker"]').length,
        activeId: document.activeElement?.id || '',
      };
    }, flipBody.report.digest);
    const flipRejected = flipState.view === false;
    const flipAccepted = flipState.view === true;
    assert.ok(flipRejected || flipAccepted, 'the coherent status-flip probe produced exactly one outcome');
    if (flipAccepted) {
      assert.equal(flipState.error, false);
      assert.equal(flipState.statusAttr, 'healthy', 'the accepted forged payload is painted with status healthy');
      assert.equal(flipState.markerPainted, true);
      assert.equal(flipState.staleDigestDisplayed, true, 'the displayed digest is the stale original digest');
      assert.ok(flipState.blockerReasonsShown > 0, 'blocker reasons are still shown beside the forged healthy status');
      evidence.findings.push({
        id: 'W491-O1', severity: 'Low', status: 'OPEN_OBSERVATION',
        kind: 'honesty checker / digest not re-verified in the browser',
        area: 'apps/local-runtime/src/v3-client.js v7PhCheckedPayload + v7PhViewHtml',
        title: 'A shape-valid "healthy" status flip (healthy:true, severity:none) that leaves blocking reasons in place is accepted and painted as healthy; the displayed report digest is never recomputed in the browser',
        detail: 'The browser checker validates that healthy===true matches status==="healthy" and severity==="none", provenance not_persisted implies dimension unknown, counts match arrays, etc. It does NOT cross-check the overall status against the summary.blockerCount / blocker reasons, nor recompute the canonical report digest shown in the report (w478 §4 documents that the route, not the UI, verifies the digest). A forged 200 payload with the real report only changing status to healthy, healthy:true, severity:"none" (stale digest and blocker reasons unchanged) is therefore painted as healthy beside blocker reasons. The real route recomputes the digest before returning and would refuse this payload, so this is a defense-in-depth gap in the browser-side honesty checker, not a route compromise. No source was changed by this audit.',
        recommendation: 'Future source slice: reject an overall healthy status when summary.blockerCount/unknown-indicator reasons contradict it (and/or recompute the documented canonical SHA-256 digest in the browser before painting).',
        evidence: 'checks.findingProbes.coherentHealthyFlip (accepted:true, statusAttr:"healthy", staleDigestDisplayed:true, blockerReasonsShown>0)',
      });
    } else {
      assert.equal(flipState.error, true);
      assert.equal(flipState.errorKind, 'invalid');
      assert.equal(flipState.markerPainted, false);
    }
    evidence.checks.findingProbes = { coherentHealthyFlip: { ...flipState, accepted: flipAccepted, rejected: flipRejected, forgedPayloadIsOriginalRealPayloadWithStatusFlip: true, originalDigestStillDisplayed: flipState.staleDigestDisplayed } };
    forgedBody = null;

    // Recover from the finding probe (accepted or rejected) using the REAL route.
    if (flipAccepted) {
      const recoveryBeforeFlip = healthRequestDetails.length;
      const [flipRecovery] = await Promise.all([
        page.waitForResponse((res) => res.url() === healthUrlA && res.request().method() === 'GET' && res.status() === 200, { timeout: 30000 }),
        page.locator('[data-v7ph-refresh]').click(),
      ]);
      assert.equal(flipRecovery.status(), 200);
      await page.waitForSelector('[data-v7ph-view="1"]', { state: 'visible', timeout: 20000 });
      await page.waitForFunction((status) => document.querySelector('[data-v7ph-view="1"]')?.getAttribute('data-v7ph-status') === status, uiPayload.report.status, { timeout: 10000 });
      assert.equal(healthRequestDetails.length, recoveryBeforeFlip + 1);
      await page.unroute(`**${healthPathA}`);
    } else {
      await page.unroute(`**${healthPathA}`);
      const recoveryBeforeFlip = healthRequestDetails.length;
      const [flipRecovery] = await Promise.all([
        page.waitForResponse((res) => res.url() === healthUrlA && res.request().method() === 'GET' && res.status() === 200, { timeout: 30000 }),
        page.locator('[data-v7ph-refresh]').click(),
      ]);
      assert.equal(flipRecovery.status(), 200);
      await page.waitForSelector('[data-v7ph-view="1"]', { state: 'visible', timeout: 20000 });
      assert.equal(healthRequestDetails.length, recoveryBeforeFlip + 1);
    }
    const afterFlipRecovery = await page.evaluate(() => ({
      view: Boolean(document.querySelector('[data-v7ph-view="1"]')),
      error: Boolean(document.querySelector('[data-v7ph-error="1"]')),
      status: document.querySelector('[data-v7ph-view="1"]')?.getAttribute('data-v7ph-status') || '',
      activeId: document.activeElement?.id || '',
    }));
    assert.equal(afterFlipRecovery.view, true);
    assert.equal(afterFlipRecovery.error, false);
    assert.equal(afterFlipRecovery.status, uiPayload.report.status);
    assert.equal(afterFlipRecovery.activeId, 'v3-v7-project-health-refresh');

    // --- negative control: the request collector is live, not vacuous --------
    const countBeforeProbeFetch = healthRequestDetails.length;
    const probeFetchStatus = await page.evaluate(async (url) => {
      const res = await fetch(url, { method: 'GET' });
      await res.text();
      return res.status;
    }, healthUrlA);
    assert.equal(probeFetchStatus, 200, 'a deliberate same-origin GET proves the request collector is live');
    const waitDeadline = Date.now() + 5000;
    while (Date.now() < waitDeadline && healthRequestDetails.length < countBeforeProbeFetch + 1) await liveSleep(100);
    assert.equal(healthRequestDetails.length, countBeforeProbeFetch + 1, 'the extra deliberate GET was observed by the request collector');
    assert.equal(healthRequestDetails[healthRequestDetails.length - 1].url, healthUrlA);
    assert.equal(healthRequestDetails[healthRequestDetails.length - 1].method, 'GET');
    assert.equal(healthRequestDetails[healthRequestDetails.length - 1].postData, null);
    evidence.checks.negativeControls.requestCollector = {
      before: countBeforeProbeFetch, after: healthRequestDetails.length, probeFetchStatus, detected: true,
    };

    // Every project-health request (owner page) was one exact zero-input GET.
    assert.ok(healthRequestDetails.length >= 3);
    for (const detail of healthRequestDetails) {
      assert.equal(detail.url, healthUrlA, 'every health request hits the exact listed-project path (no query string)');
      assert.equal(detail.method, 'GET');
      assert.equal(detail.postData, null);
    }
    evidence.checks.healthRequests = healthRequestDetails;
    evidence.checks.healthRequestCounts = {
      total: healthRequestDetails.length,
      ownerActivations: healthRequestDetails.length - 1,
      negativeControlProbeFetch: 1,
      allExactListedPathBareGet: true,
    };

    // --- read-only: the persisted read tables are byte-identical after all phases
    const snapshotAfterAllRows = readOnlySnapshotRows();
    const snapshotAfterAll = summarizeSnapshot(snapshotAfterAllRows);
    if (JSON.stringify(snapshotAfterAllRows) !== JSON.stringify(snapshotBeforeRows)) {
      process.stderr.write(`W491_READONLY_SNAPSHOT_DIFF ${JSON.stringify(diffSnapshotRows(snapshotBeforeRows, snapshotAfterAllRows)).slice(0, 4000)}\n`);
      evidence.checks.readOnlyDiff = diffSnapshotRows(snapshotBeforeRows, snapshotAfterAllRows);
    }
    assert.deepEqual(snapshotAfterAll, snapshotBefore, 'the persisted tables the adapter reads are unchanged after all browser phases (corrupt row restored)');
    evidence.checks.readOnly = { ...evidence.checks.readOnly, snapshotAfterAll, equalAfterAll: true };

    // --- no external network; only expected console/server errors ------------
    const httpRequests = allRequestDetails.filter((entry) => /^https?:/i.test(entry.url));
    const externalRequests = httpRequests.filter((entry) => !allowedOrigins.has(originOf(entry.url)));
    const originCounts = {};
    for (const entry of httpRequests) {
      const origin = originOf(entry.url);
      originCounts[origin] = (originCounts[origin] || 0) + 1;
    }
    assert.deepEqual(externalRequests, [], `no request to an origin outside the loopback runtime/IdP: ${JSON.stringify(externalRequests.slice(0, 5))}`);
    assert.equal(allowedOrigins.has(originOf('https://example.invalid/negative-control')), false, 'negative control: the origin filter flags a non-loopback URL');
    assert.ok(httpRequests.length > 0);
    const allowedConsole = 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)';
    const unexpectedConsole = scenarioErrors.console.filter((text) => text !== allowedConsole);
    assert.deepEqual(unexpectedConsole, [], `no unexpected browser console errors: ${JSON.stringify(unexpectedConsole)}`);
    assert.deepEqual(scenarioErrors.page, [], 'no page errors');
    assert.deepEqual(scenarioErrors.failed, [], 'no failed browser requests');
    const baselineUpdates = scenarioErrors.server.filter((line) => /^503 .*\/api\/v1\/updates\/status$/.test(line));
    const induced503 = scenarioErrors.server.filter((line) => line === `503 ${healthUrlA}`);
    assert.equal(induced503.length, 1, 'exactly one induced real 503 from the corrupt-state step');
    const unexpectedServer = scenarioErrors.server.filter((line) => !baselineUpdates.includes(line) && !induced503.includes(line));
    assert.deepEqual(unexpectedServer, [], `no unexpected HTTP >=400 responses: ${JSON.stringify(unexpectedServer.slice(0, 5))}`);
    evidence.serverErrors = scenarioErrors.server;
    evidence.consoleErrors = scenarioErrors.console;
    evidence.pageErrors = scenarioErrors.page;
    evidence.requestFailures = scenarioErrors.failed;
    evidence.externalRequests = externalRequests;
    evidence.checks.network = {
      allowedOrigins: [...allowedOrigins],
      httpRequestCount: httpRequests.length,
      originCounts,
      externalRequests: externalRequests.length,
      baselineUpdates503: baselineUpdates.length,
      induced503: induced503.length,
      originFilterNegativeControl: 'https://example.invalid/negative-control ruled external',
      allowedConsoleErrorText: allowedConsole,
    };

    // --- real signed-in NON-OWNER observer / non-member / foreign browsers ---
    const buildNonOwnerBrowser = async (label, cookieValue, expectedDirectStatus) => {
      const extraContext = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      extraContexts.push(extraContext);
      await extraContext.addCookies([{ name: 'shall_web_session', value: cookieValue, url: base, httpOnly: true, sameSite: 'Lax' }]);
      const extraPage = await extraContext.newPage();
      const extraRequests = [];
      const extraAllRequests = [];
      const extraErrors = { console: [], page: [] };
      extraPage.on('request', (req) => {
        extraAllRequests.push(req.url());
        if (healthPathMatch(req.url())) extraRequests.push({ url: req.url(), method: req.method(), postData: req.postData() });
      });
      extraPage.on('pageerror', (err) => { extraErrors.page.push(err.message); });
      extraPage.on('console', (msg) => { if (msg.type() === 'error') extraErrors.console.push(msg.text()); });
      await extraPage.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
      await extraPage.waitForSelector('#v3-account-gear', { state: 'visible', timeout: 30000 });
      await extraPage.waitForFunction(() => (document.querySelector('#v3-account-button')?.innerText || '').trim().length > 0, null, { timeout: 30000 });
      await liveSettleNetwork(extraPage);
      await extraPage.locator('#v3-account-gear').click();
      await extraPage.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 20000 });
      await extraPage.waitForSelector('#v3-settings-v7-body [data-v7-blocked="1"]', { state: 'attached', timeout: 30000 });
      await extraPage.locator('[data-v7-settings-nav="v7-controls"]').click();
      await extraPage.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-controls', null, { timeout: 10000 });
      await liveSettleNetwork(extraPage);
      await liveSleep(250);
      const ui = await extraPage.evaluate((digest) => ({
        blocked: Boolean(document.querySelector('#v3-settings-v7-body [data-v7-blocked="1"]')),
        blockedText: document.querySelector('#v3-settings-v7-body [data-v7-blocked="1"]')?.innerText || '',
        phSection: Boolean(document.querySelector('[data-v7-section="project-health"]')),
        phButton: Boolean(document.querySelector('[data-v7ph-refresh]')),
        phSelect: Boolean(document.querySelector('#v3-v7-project-health-project')),
        phView: Boolean(document.querySelector('[data-v7ph-view="1"]')),
        phDomAny: Boolean(document.querySelector('[data-v7ph-refresh],[data-v7ph-view="1"],[data-v7ph-empty="1"]')),
        bodyMentionsHealthPath: (document.body.innerText || '').includes('/api/v1/v7/projects/'),
        bodyHasReportDigest: (document.body.innerText || '').includes(digest),
        bodyHasProjectHealthHeading: (document.body.innerText || '').includes('Project Health'),
      }), realPayloadA.report.digest);
      assert.equal(ui.blocked, true, `${label}: V7 Controls is owner-blocked`);
      assert.match(ui.blockedText, /Owner-only/i);
      assert.equal(ui.phSection, false, `${label}: no Project Health section`);
      assert.equal(ui.phButton, false);
      assert.equal(ui.phSelect, false);
      assert.equal(ui.phView, false);
      assert.equal(ui.phDomAny, false, `${label}: no Project Health DOM at all`);
      assert.equal(ui.bodyMentionsHealthPath, false, `${label}: no Project Health path in the page text`);
      assert.equal(ui.bodyHasReportDigest, false, `${label}: no Project Health report digest leaks to the page`);
      assert.equal(extraRequests.length, 0, `${label}: zero Project Health requests from the UI`);
      const uiHealthRequests = extraRequests.length;
      const direct = await extraPage.evaluate(async (path) => {
        const res = await fetch(path, { method: 'GET' });
        const text = await res.text();
        let body = null;
        try { body = JSON.parse(text); } catch { body = null; }
        return { status: res.status, hasReport: Boolean(body && body.report), code: body && body.code ? body.code : null };
      }, healthPathA);
      assert.equal(direct.status, expectedDirectStatus, `${label}: direct route status`);
      if (expectedDirectStatus !== 200) assert.equal(direct.hasReport, false, `${label}: denied route returns no report`);
      if (expectedDirectStatus === 200) assert.equal(direct.hasReport, true, `${label}: observer route returns a report`);
      const extraExternal = extraAllRequests.filter((value) => /^https?:/i.test(value) && !allowedOrigins.has(originOf(value)));
      assert.deepEqual(extraExternal, [], `${label}: no external request`);
      assert.deepEqual(extraErrors.page, [], `${label}: no page error`);
      return { ...ui, uiHealthRequests, directFetch: direct, externalRequests: extraExternal.length, pageErrors: extraErrors.page.length, consoleErrorCount: extraErrors.console.length, consoleErrors: extraErrors.console.slice(0, 3) };
    };
    const observerBrowser = await buildNonOwnerBrowser('observer', observerCookie.slice(observerCookie.indexOf('=') + 1), 200);
    const nonmemberBrowser = await buildNonOwnerBrowser('nonmember', nonmemberCookie.slice(nonmemberCookie.indexOf('=') + 1), 404);
    const foreignBrowser = await buildNonOwnerBrowser('foreign', foreignCookie.slice(foreignCookie.indexOf('=') + 1), 404);
    evidence.checks.nonOwnerBrowsers = { observer: observerBrowser, nonmember: nonmemberBrowser, foreign: foreignBrowser };

    // --- findings / limits ---------------------------------------------------
    evidence.findings.push({
      id: 'W491-O2', severity: 'Info', status: 'OPEN_OBSERVATION',
      kind: 'access policy (inherited w478-F3, not a regression)',
      area: 'Settings -> V7 Controls owner-only gate vs the project-scoped route',
      title: 'The server route grants a read-granting observer 200, but the V7 Controls owner-only gate blocks the observer UI and sends zero requests',
      detail: 'Verified live at this base: the real signed-in observer gets 200 with a report from GET /api/v1/v7/projects/<id>/health (actor = the observer), while the observer browser sees the owner-blocked V7 Controls card, no Project Health DOM, and zero Project Health requests. Same-tenant non-member and foreign context get 404 authz/not-found. w478 §7 F3 documents this owner-only client gate as a product decision; this audit changed nothing.',
      recommendation: 'No change requested in this audit. Opening the panel to non-owner project readers would be a product decision requiring a change to the shared V7 Controls owner-only gate.',
      evidence: 'checks.authMatrix.observerGet=200; checks.nonOwnerBrowsers.observer.directFetch=200 with uiHealthRequests=0 and phDomAny=false; nonmember/foreign 404',
    });
    evidence.verdict = `INDEPENDENT_AUDIT — ${evidence.findings.some((f) => f.id === 'W491-O1') ? 'PASS WITH ONE LOW DEFENSE-IN-DEPTH OBSERVATION + ONE INHERITED INFO OBSERVATION' : 'PASS'} — every measured functional, authorization, read-only, fail-closed, responsive and accessibility check holds; no source was changed`;
    evidence.limits = [
      'Headless Chromium desktop 1440x900 + mobile 390x844 + 320x720 viewport emulation only; no physical phone, native WKWebView, screen-reader or Arabic translation certification is claimed.',
      'Text contrast is a measured WCAG 2.x relative-luminance probe over rendered text in light and dark theme with all Project Health details open (AA thresholds 4.5 normal / 3.0 large); it is not a complete accessibility audit. Controls (read button, picker) are measured separately.',
      'The 503 fail-closed step is a REAL corrupt persisted-state response: the temp in-memory runtime workforce_settings row for v7.lifecycle.integration.state is overwritten with invalid JSON, the real route answers 503 project_health_route/state_corrupt, and the untouched row is restored (or deleted if absent) before recovery. No emulated 503 is used.',
      'Wrong-project and dishonest 200 payloads are emulated with Playwright page.route.fulfill (labelled emulatedResponses) from a REAL route payload with one mutation per fresh case; the real route never emits them.',
      'The route grants a read-granting observer 200; the V7 Controls card is owner-only in the client, so the observer browser is blocked and sends zero requests (inherited w478-F3, recorded as W491-O2).',
      'The coherent healthy-status flip probe (W491-O1) is a defense-in-depth observation about the browser-side checker; the real route recomputes the canonical report digest before serving and refuses such a tampered payload.',
      'Temp in-memory SQLite runtime plus temp dataDir and loopback test IdP only; no real owner data, provider, credential or external network was used.',
      'The static audit checks the UI source shape; the live audit asserts runtime behaviour only for the one scenario, two real projects and viewports listed here.',
    ];

    evidence.ok = true;
  } catch (error) {
    evidence.error = String(error && error.message ? error.message : error);
    throw error;
  } finally {
    for (const extraContext of extraContexts) { try { await extraContext.close(); } catch { /* best effort */ } }
    try { if (context) await context.close(); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => { server.close(res); server.closeAllConnections?.(); }); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    writeEvidence();
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
