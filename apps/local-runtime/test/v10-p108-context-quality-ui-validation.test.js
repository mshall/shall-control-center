// V7.1 P1-08 / H05 (SW-469) — INDEPENDENT audit of the owner-only Context
// Quality UI (Settings -> V7 Controls) over the real wired route.
//
// This file is intentionally independent of w457's UI test/Harness. It boots
// its own temp runtime (in-memory SQLite through all migrations, fresh temp
// dataDir, dynamic loopback port), a gated loopback test IdP with a verified
// instance owner and a real signed-in non-owner observer, creates REAL context
// entries through the owner HTTP routes and a REAL prompt requirement through
// POST /api/v1/prompts/:id/requirements, then drives the real v3-client.js in
// headless Chromium.
//
// Audit questions (all measured in the live browser, not by VM mocks):
//   - zero CQ requests before any owner click, including one full 15 s V7 poll;
//   - an explicit owner activation sends exactly ONE GET to the exact path with
//     no query string and no request body;
//   - the report renders all 15 issue counts, every correction, every route
//     hint, provenance and limitations, with ZERO action controls inside it;
//   - currentRequirements honesty holds while a real prompt requirement exists;
//   - a REAL corrupt persisted state (digest tamper in the temp runtime) makes
//     the real route answer 503 and the UI removes the stale report;
//   - forged autoApply/applied/readOnly/route-corruption 200 payloads are
//     rejected and never paint;
//   - a real signed-in non-owner sends no CQ request and sees no CQ DOM;
//   - focus returns after every repaint; dark/RTL/mobile have no overflow and
//     text contrast / target sizes / aria wiring pass measured probes;
//   - no external network, page errors, or unexpected console/HTTP errors;
//   - negative controls prove the audit detectors are not vacuous.
//
// Opt-in live gate (default focused run runs the static audit only):
//   SHALL_V10_P108_CONTEXT_QUALITY_UI_VALIDATION=1 \
//   SHALL_V10_P108_CONTEXT_QUALITY_UI_VALIDATION_EVIDENCE=reports/evidence/v71-p108-context-quality-ui-validation-2026-12-23.json \
//   SHALL_V10_P108_CONTEXT_QUALITY_UI_VALIDATION_SCREENSHOT_DIR=reports/screenshots \
//   node --test apps/local-runtime/test/v10-p108-context-quality-ui-validation.test.js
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

import { promptCurrentRequirements } from '../src/contextPrompt.js';
import { V7_CONTEXT_STATE_KEY } from '../src/v7ContextBackup.js';

const CQ_PATH = '/api/v1/v7/context/quality';
const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const ROUTE_SOURCE = readFileSync(new URL('../src/contextQualityRoute.js', import.meta.url), 'utf8');
const W457_SOURCE = readFileSync(new URL('./v10-p108-context-quality-ui.test.js', import.meta.url), 'utf8');
const SELF_SHA256 = createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex');
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const LIVE_RUN = process.env.SHALL_V10_P108_CONTEXT_QUALITY_UI_VALIDATION === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V10_P108_CONTEXT_QUALITY_UI_VALIDATION_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V10_P108_CONTEXT_QUALITY_UI_VALIDATION_EVIDENCE || '';

function liveLoadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const livePlaywright = LIVE_RUN ? liveLoadPlaywright() : null;
const LIVE_SKIP = !LIVE_RUN
  ? 'opt-in live Context Quality UI independent audit: set SHALL_V10_P108_CONTEXT_QUALITY_UI_VALIDATION=1'
  : (livePlaywright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const EXPECTED_ISSUE_KEYS = Object.freeze([
  'outdated', 'expired', 'missingEvidence', 'superseded', 'lowTrust', 'missingTrust', 'stale',
  'unknownDates', 'contradictoryEntries', 'contradictionGroups', 'exactDuplicateGroups',
  'nearDuplicateGroups', 'crossScopeDuplicateGroups', 'coverageGaps', 'corrections',
]);

// ---------------------------------------------------------------------------
// Always-run static audit: one zero-input GET call site; the report block has
// no action surface, no request call, no optimistic outcome and token-only CSS.
// ---------------------------------------------------------------------------
test('STATIC AUDIT — Context Quality UI has one zero-input GET call site, a strictly read-only report block, honest requirements copy and token-only responsive CSS', () => {
  assert.ok(ROUTE_SOURCE.includes(`'${CQ_PATH}'`), 'the audited route path is the real route constant');
  assert.ok(SOURCE.includes(`cqPath: '${CQ_PATH}'`), 'client targets the real route path');
  assert.equal((SOURCE.match(/api\(V7_CONTROLS\.cqPath\)/g) || []).length, 1, 'exactly one zero-argument GET call site');
  assert.equal(/api\(V7_CONTROLS\.cqPath,/.test(SOURCE), false, 'no options/body/method supplied to the CQ call');
  assert.equal(/\/api\/v1\/v7\/context\/quality\?/.test(SOURCE), false, 'never appends a query string');
  assert.equal(/(?<![A-Za-z])(?:post|patch|put|del)\(V7_CONTROLS\.cqPath/.test(SOURCE), false, 'no write call for context quality');

  const blockStart = SOURCE.indexOf('// ---- V7.1 P1-08 Context Quality (owner-only, read-only, on-demand)');
  const blockEnd = SOURCE.indexOf('// ---- V7.1 P0-12 Autonomy Qualification');
  assert.ok(blockStart > 0 && blockEnd > blockStart, 'context quality source block present and bounded');
  const block = SOURCE.slice(blockStart, blockEnd);
  const viewStart = block.indexOf('function v7CqViewHtml(');
  const sectionStart = block.indexOf('function v7CqSectionHtml(');
  assert.ok(viewStart > 0 && sectionStart > viewStart, 'report view/section functions present');
  const viewBlock = block.slice(viewStart, sectionStart);

  // Zero action controls / write entry points inside the report block.
  assert.equal(/<\s*(?:button|form|input|select|textarea)\b/i.test(viewBlock), false, 'no form control inside the report view');
  assert.equal(/<a\b/i.test(viewBlock), false, 'no clickable link inside the report view');
  assert.equal(/role="button"|contenteditable/i.test(viewBlock), false, 'no ARIA button or editable surface');
  assert.equal(/api\(|fetch\(|post\(|patch\(/.test(viewBlock), false, 'the report view makes no request');
  assert.equal(/autoApply:\s*true|applied:\s*true|requiresOwnerAction:\s*false/.test(viewBlock), false, 'never paints an auto-applied/owner-not-required outcome');
  assert.equal(/new Date\s*\(|Date\.now/.test(viewBlock), false, 'report view invents no local clock');
  assert.equal(/https?:\/\//.test(viewBlock), false, 'no external URL in the report view');

  // Honesty copy lives in the report view itself, not only in a doc.
  assert.ok(viewBlock.includes('Current requirements are read from persisted'), 'observed requirement source path is named in view');
  assert.ok(viewBlock.includes('No coverage is inferred beyond these persisted facts'), 'coverage honesty for observed requirements in view');
  assert.ok(viewBlock.includes('currentRequirements is not observed'), 'no-observation fallback caveat remains in view');
  assert.ok(viewBlock.includes('Requirement-override contradictions are therefore not assessed'), 'fallback explicitly says overrides are not assessed without an observation');
  assert.ok(viewBlock.includes('persisted-state only'), 'persisted-state-only label in view');
  assert.ok(viewBlock.includes('not a provider token count'), 'token approximation honesty in view');
  assert.ok(viewBlock.includes('never sends them'), 'route hints labelled text-only');

  // CSS for the CQ block: theme tokens, logical properties, responsive, no assets.
  const cssStart = CSS.indexOf('V7.1 P1-08 Context Quality');
  const cssEnd = CSS.indexOf('V7 Data & Memory', cssStart);
  assert.ok(cssStart > 0 && cssEnd > cssStart, 'context quality CSS block present');
  const cssBlock = CSS.slice(cssStart, cssEnd);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(cssBlock), false, 'no hard-coded hex colour in the CQ CSS block');
  assert.equal(/url\(|@import/.test(cssBlock), false, 'no external asset in the CQ CSS block');
  assert.equal(/(?:margin|padding)-(?:left|right)\s*:/.test(cssBlock), false, 'no physical left/right padding');
  assert.ok(cssBlock.includes('@media (max-width: 620px)'), '620px breakpoint');
  assert.ok(cssBlock.includes('@media (max-width: 380px)'), '380px breakpoint');
  assert.ok(cssBlock.includes('minmax(0, 1fr)'), 'grid collapses without overflow');

  // The w457 tests exist at this base and include the live E2E gate (read only).
  assert.ok(W457_SOURCE.includes('SHALL_V10_P108_CONTEXT_QUALITY_UI_E2E'), 'the source UI test gate referenced by this audit exists');
});

// ---------------------------------------------------------------------------
// Live helpers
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
      verifiedAt: new Date().toISOString(), method: 'w469-cq-audit-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: LIVE_AUTH_ISSUER, subject, idempotencyKey: `w469-cq-audit-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w469-cq-audit-verified-identity' } });
}
function liveCreateSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run('o_w469_cq_second', owner.tenant_id, 'W469 CQ Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run('u_w469_cq_second', owner.tenant_id, 'w469-cq-observer@example.invalid', 'W469 CQ Observer', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run('o_w469_cq_second', 'u_w469_cq_second', 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run('w_w469_cq_second', 'o_w469_cq_second', 'W469 CQ Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run('p_w469_cq_second', 'w_w469_cq_second', 'W469 CQ Second Project', 'greenfield', 'active');
  return 'u_w469_cq_second';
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

const LIVE_AUTH_CLIENT_ID = '1234567890-w469cq.apps.googleusercontent.com';
const LIVE_AUTH_CLIENT_SECRET = ['w469', 'cq-ui', 'audit-only-secret'].join('-');
const LIVE_AUTH_ISSUER = 'https://accounts.google.com';
const LIVE_OWNER_DISPLAY_NAME = 'W469 Context Quality Audit Owner';
const LIVE_OWNER_USER = Object.freeze({
  sub: 'google-sub-w469-cq-owner', email: 'w469-cq-owner@example.invalid',
  email_verified: true, name: LIVE_OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w469-owner.png',
});
const LIVE_SECOND_USER = Object.freeze({
  sub: 'google-sub-w469-cq-observer', email: 'w469-cq-observer@example.invalid',
  email_verified: true, name: 'W469 CQ Observer', picture: 'https://example.invalid/w469-observer.png',
});
const LIVE_NOW_MS = Date.parse('2026-12-23T00:00:00.000Z');
const LIVE_DAY_MS = 24 * 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();
const LIVE_SENTINEL = 'W469_CQ_SENTINEL_RAW_CONTEXT_BODY_MUST_NOT_BE_ECHOED';
const LIVE_SENTINEL_TITLE = 'W469_CQ_SENTINEL_RAW_CONTEXT_TITLE_MUST_NOT_BE_ECHOED';
const LIVE_REQUIREMENT_SENTINEL = 'W469_CQ_SENTINEL_REQUIREMENT_WORDING_MUST_NOT_BE_ECHOED';
const LIVE_ENTRY_IDS = ['ctx-outdated', 'ctx-missing-topic', 'ctx-r1-memory'];

// ---------------------------------------------------------------------------
// Self-contained in-page contrast probe (WCAG 2.x relative luminance).
// Evaluated with page.evaluate(contrastProbe) so it must not reference Node
// scope. Handles getComputedStyle rgb()/rgba() and color(srgb ...) values,
// alpha-composites the ancestor backgrounds, folds cumulative opacity, opens
// nothing itself and skips .sr-only / hidden / closed-details text.
// ---------------------------------------------------------------------------
function contrastProbe() {
  const root = document.querySelector('[data-v7-section="context-quality"]');
  if (!root) return { error: 'context quality section not found' };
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
    if (el.closest('.sr-only,[hidden],script,style,noscript,template')) continue;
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
    minRatio: Math.round(minRatio * 100) / 100,
    min: minMeta,
    violations: violations.slice(0, 25),
    violationCount: violations.length,
  };
}

// ===========================================================================
// LIVE AUDIT — real Chromium + temp runtime + loopback IdP owner + signed-in
// observer, real ContextManager entries + a real prompt requirement.
// ===========================================================================
test('LIVE AUDIT — owner Context Quality UI: zero CQ calls before click (incl. poll), one exact GET, read-only report + real requirement honesty, real corrupt-state 503 clears stale, forged payloads rejected, observer gets 0 requests/no DOM, focus/contrast/targets/a11y, dark/RTL/mobile, no external network, negative controls', { skip: LIVE_SKIP }, async () => {
  const { chromium } = livePlaywright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w469-cq-owner@shall.test';
  process.env.SHALL_OWNER_NAME = LIVE_OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 'v71-p108-context-quality-ui-validation',
    task: 'SW-469/P1-08/H05',
    status: 'INDEPENDENT_AUDIT — real Chromium + temp runtime + loopback IdP + real requirement; not a certification',
    branch: 'swarm/v71-p108-context-quality-ui-validation',
    baseCommit: '25413db8c6b7c12309c0b7ef49a54181be4e720f',
    startedAt, finishedAt: null, ok: false,
    envGated: true,
    browser: null,
    underTest: {
      v3ClientSha256: sha256(SOURCE),
      v3StyleSha256: sha256(CSS),
      contextQualityRouteSha256: sha256(ROUTE_SOURCE),
      w457UiTestSha256: sha256(W457_SOURCE),
      thisValidationTestSha256: SELF_SHA256,
    },
    runtime: { mode: 'temp in-memory SQLite through all migrations + fresh temp dataDir + dynamic loopback port + loopback test IdP' },
    route: { path: CQ_PATH, method: 'GET' },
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
  let context2 = null;
  let server = null;
  let runtime = null;
  let idp = null;
  let tempBase = null;

  try {
    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w469-cq-ui-'));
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
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [LIVE_OWNER_USER, LIVE_SECOND_USER], issuer: LIVE_AUTH_ISSUER,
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
    await liveLinkOwner(runtime, { subject: LIVE_OWNER_USER.sub });
    const secondUserId = liveCreateSecondAccount(runtime);
    await liveLinkOwner(runtime, { subject: LIVE_SECOND_USER.sub, ownerUserId: secondUserId });
    const { serve } = await import('@hono/node-server');
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    const allowedOrigins = new Set([new URL(base).origin, new URL(idp.baseUrl).origin]);
    const originOf = (value) => { try { return new URL(value).origin; } catch { return ''; } };
    evidence.allowedOrigins = [...allowedOrigins];

    // --- real node-level auth + route contract -----------------------------
    const ownerCookie = await liveNodeSignIn(runtime.app);
    const otherCookie = await liveNodeSignIn(runtime.app, { params: { test_user: '1' } });
    const ownerRequest = async (method, path, body) => {
      const headers = { cookie: ownerCookie };
      const init = { method, headers };
      if (body !== undefined) { headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
      const res = await runtime.app.request(`http://localhost${path}`, init);
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = null; }
      return { status: res.status, body: json, text, headers: res.headers };
    };

    // --- REAL ContextManager entries + a REAL prompt requirement ------------
    const projectRes = await ownerRequest('POST', '/api/v1/projects', { workspaceId: runtime.bootstrap.workspaceId, name: 'W469 CQ audit project' });
    assert.ok(projectRes.status >= 200 && projectRes.status < 300, `project create failed: ${projectRes.status} ${projectRes.text.slice(0, 300)}`);
    const projectId = projectRes.body.project.id;
    const createEntry = async (id, fields) => {
      const result = await ownerRequest('POST', '/api/v1/v7/context/entries', {
        id, layer: 'project_knowledge', category: 'decision', scope: { projectId }, approved: true, pinned: false, ...fields,
      });
      assert.ok(result.status >= 200 && result.status < 300, `context entry ${id} create failed: ${result.status} ${result.text.slice(0, 300)}`);
      return result;
    };
    await createEntry('ctx-outdated', {
      topic: 'outdated-topic', title: `${LIVE_SENTINEL_TITLE}_OUTDATED`, content: `${LIVE_SENTINEL}_OUTDATED_BODY`,
      reviewAt: iso(LIVE_NOW_MS - 2 * LIVE_DAY_MS), reviewIntervalDays: 30,
    });
    await createEntry('ctx-missing-topic', { title: 'W469 missing topic title', content: 'W469 missing topic body' });
    // A memory on topic R1 that differs from the real prompt requirement below.
    await createEntry('ctx-r1-memory', {
      topic: 'R1', title: `${LIVE_SENTINEL_TITLE}_R1`, content: `${LIVE_SENTINEL}_R1_MEMORY_CONFLICT`,
    });

    const promptRes = await ownerRequest('POST', '/api/v1/prompts', {
      projectId, promptText: 'W469 current-requirement validation prompt', mode: 'plan',
    });
    assert.ok(promptRes.status >= 200 && promptRes.status < 300, `prompt create failed: ${promptRes.status} ${promptRes.text.slice(0, 300)}`);
    const promptId = promptRes.body.id;
    assert.equal(typeof promptId, 'string');
    const requirementRes = await ownerRequest('POST', `/api/v1/prompts/${promptId}/requirements`, {
      projectId, requirements: [{ key: 'R1', wording: LIVE_REQUIREMENT_SENTINEL }],
    });
    assert.equal(requirementRes.status, 201, `requirement add failed: ${requirementRes.status} ${requirementRes.text.slice(0, 300)}`);
    assert.equal(requirementRes.body.requirements.length, 1);
    const requirementId = requirementRes.body.requirements[0].id;
    assert.equal(typeof requirementId, 'string');
    const requirementRows = runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_requirements WHERE prompt_id = ?').get(promptId).n;
    assert.equal(requirementRows, 1, 'the real prompt requirement row is persisted');
    const current = promptCurrentRequirements(runtime.db, {
      promptRunId: promptId, projectId, nowIso: iso(LIVE_NOW_MS), authorized: true,
    });
    assert.equal(current.length, 1, 'the server prompt reader sees the real current requirement');
    assert.equal(current[0].topic, 'R1');
    assert.equal(current[0].text, LIVE_REQUIREMENT_SENTINEL);
    evidence.checks.seed = {
      projectId, promptId, requirementId, entryIds: LIVE_ENTRY_IDS,
      promptRequirementRows: requirementRows,
      promptRequirementObservedByServerReader: current.length,
      requirementTopic: current[0].topic,
    };

    const stateRow = () => runtime.db.prepare('SELECT value_json, updated_at FROM workforce_settings WHERE key = ?').get(V7_CONTEXT_STATE_KEY);
    const stateBefore = stateRow();
    assert.ok(stateBefore && stateBefore.value_json, 'persisted context state row exists');

    // --- real owner route: 200, persisted-state-only answer, no leaks --------
    let apiRes = await runtime.app.request(`http://localhost${CQ_PATH}`, { headers: { cookie: ownerCookie } });
    assert.equal(apiRes.status, 200, await apiRes.clone().text());
    assert.equal(apiRes.headers.get('cache-control'), 'no-store');
    const realPayload = await apiRes.json();
    const realPayloadText = JSON.stringify(realPayload);
    assert.equal(realPayload.schema, 'shall.contextQualityRoute.response.v1');
    assert.equal(realPayload.readOnly, true);
    assert.equal(realPayload.autoApply, false);
    assert.equal(realPayload.route.path, CQ_PATH);
    assert.equal(realPayload.report.schema, 'shall.contextQuality.report.v1');
    assert.equal(realPayload.report.readOnly, true);
    assert.equal(realPayload.report.autoApply, false);
    assert.equal(realPayload.report.currentRequirements.length, 1, 'the wired reader observes the real persisted requirement');
    assert.equal(realPayload.report.currentRequirements[0].id, requirementId);
    assert.deepEqual(realPayload.report.currentRequirements[0].scope, { projectId });
    assert.equal(realPayload.report.currentRequirements[0].source.ref, `prompt_requirement:${requirementId}`);
    assert.equal('text' in realPayload.report.currentRequirements[0], false, 'requirement wording never returned');
    assert.deepEqual(realPayload.report.ignoredRequirements, []);
    assert.equal(realPayload.provenance.requirements.total, 1);
    assert.equal(realPayload.provenance.requirements.observed, true);
    assert.equal(realPayload.provenance.requirements.source, 'prompt_requirements');
    assert.equal(realPayload.provenance.state.digestVerified, true);
    assert.equal(realPayload.report.summary.entries, 3, 'all three real entries are assessed');
    assert.equal(realPayload.report.summary.assessedEntries, 3);
    assert.ok(realPayload.report.outdated.some((entry) => entry.id === 'ctx-outdated'), 'the real outdated entry is reported');
    assert.ok(realPayload.report.corrections.some((correction) => correction.entryId === 'ctx-missing-topic'),
      'the real missing-topic entry yields a correction suggestion');
    assert.ok(realPayload.report.corrections.some((correction) => correction.entryId === 'ctx-outdated'),
      'the real outdated entry yields a correction suggestion');
    assert.ok(realPayload.report.corrections.length >= 2, 'real seeded entries yield real correction suggestions');
    evidence.checks.seed.correctionReasons = realPayload.report.corrections.map((correction) => `${correction.action}:${correction.reason}:${correction.entryId}`);
    assert.equal(realPayload.correctionRoutes.length, realPayload.report.corrections.length);
    assert.equal(realPayload.limitations.length, 7);
    assert.equal(realPayload.report.contradictions.some((item) => item.kind === 'current_requirement_overrides_memory'), true,
      'the observed project-scoped requirement overrides the same-topic/same-project memory');
    assert.ok(realPayload.report.corrections.some((item) =>
      item.reason === 'overridden_by_current_requirement' && item.entryId === 'ctx-r1-memory'));
    for (const marker of [LIVE_SENTINEL, LIVE_SENTINEL_TITLE, LIVE_REQUIREMENT_SENTINEL]) {
      assert.equal(realPayloadText.includes(marker), false, `the route payload must not echo ${marker}`);
    }
    evidence.checks.realRoute = {
      ownerGet: 200,
      schema: realPayload.schema,
      assessedAt: realPayload.report.assessedAt,
      entries: realPayload.report.summary.entries,
      assessedEntries: realPayload.report.summary.assessedEntries,
      issueCounts: realPayload.report.summary.issueCounts,
      corrections: realPayload.report.corrections.length,
      correctionRoutes: realPayload.correctionRoutes.length,
      limitations: realPayload.limitations.length,
      digestVerified: realPayload.provenance.state.digestVerified,
      currentRequirements: realPayload.report.currentRequirements.length,
      requirementProvenanceTotal: realPayload.provenance.requirements.total,
      requirementObserved: realPayload.provenance.requirements.observed,
      requirementSource: realPayload.provenance.requirements.source,
      realPromptRequirementExists: true,
      requirementOverrideContradictionAssessed: true,
      correctionsRequiredOwnerAction: realPayload.report.corrections.every((c) => c.requiresOwnerAction === true && c.autoApply === false && c.applied === false),
      routesAutoApplyFalse: realPayload.correctionRoutes.every((h) => h.requiresOwnerAction === true && h.autoApply === false),
    };

    apiRes = await runtime.app.request(`http://localhost${CQ_PATH}`, { headers: { cookie: otherCookie } });
    assert.equal(apiRes.status, 403, await apiRes.clone().text());
    const forbidden = await apiRes.json();
    assert.equal(forbidden.code, 'authz/route-not-wired');
    assert.equal('report' in forbidden, false, '403 returns no report');
    apiRes = await runtime.app.request(`http://localhost${CQ_PATH}`);
    assert.equal(apiRes.status, 401);
    apiRes = await runtime.app.request(`http://localhost${CQ_PATH}`, {
      method: 'POST', headers: { cookie: ownerCookie, 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(apiRes.status, 405);
    const allowHeader = apiRes.headers.get('allow') || '';
    assert.match(allowHeader, /GET/);
    const refusedWrite = await apiRes.json();
    assert.equal('report' in refusedWrite, false, 'refused write returns no report');
    evidence.checks.authMatrix = { ownerGet: 200, nonOwnerGet: 403, signedOutGet: 401, ownerPost: 405, allow: allowHeader };

    const spoofQuery = '?currentRequirements=ATTACK&now=2030-01-01T00:00:00.000Z&workspaceId=ATTACK&projectId=ATTACK';
    apiRes = await runtime.app.request(`http://localhost${CQ_PATH}${spoofQuery}`, { headers: { cookie: ownerCookie } });
    assert.equal(apiRes.status, 200);
    const spoof = await apiRes.json();
    assert.deepEqual(spoof.report, realPayload.report, 'query inputs never change the report');
    assert.deepEqual(spoof.correctionRoutes, realPayload.correctionRoutes, 'query inputs never change correction hints');
    assert.equal(JSON.stringify(spoof).includes('ATTACK'), false, 'query values never echo');
    evidence.checks.requestInputRefused = { queryAccepted: true, reportEqual: true, attackerValuesEchoed: false };
    assert.deepEqual(stateRow(), stateBefore, 'real owner GETs leave the persisted context state row byte-identical');

    // --- real Chromium owner flow ------------------------------------------
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const allRequestDetails = [];
    const cqRequestDetails = [];
    page.on('request', (req) => {
      let postData = null;
      try { postData = req.postData(); } catch { postData = null; }
      const detail = { url: req.url(), method: req.method(), resourceType: req.resourceType(), postData };
      allRequestDetails.push(detail);
      if (detail.url.includes(CQ_PATH)) cqRequestDetails.push(detail);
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
    await page.waitForSelector('#v3-settings-v7-body [data-v7cq-refresh]', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('#v3-settings-v7-body [data-v7-readiness-refresh]', { state: 'attached', timeout: 30000 });
    await page.locator('[data-v7-settings-nav="v7-controls"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-controls', null, { timeout: 10000 });
    await liveSettleNetwork(page);
    await liveSleep(250);

    assert.equal(cqRequestDetails.length, 0, 'boot + sign-in + V7 load + nav never request context quality');
    const idle = await page.evaluate(() => ({
      section: Boolean(document.querySelector('[data-v7-section="context-quality"]')),
      view: Boolean(document.querySelector('[data-v7cq-view="1"]')),
      empty: Boolean(document.querySelector('[data-v7cq-empty="1"]')),
      button: Boolean(document.querySelector('[data-v7cq-refresh]')),
      buttonLabel: (document.querySelector('[data-v7cq-refresh]')?.innerText || '').trim(),
      text: (document.querySelector('[data-v7-section="context-quality"]')?.innerText || '').slice(0, 600),
    }));
    assert.equal(idle.section, true);
    assert.equal(idle.view, false, 'no report exists before the owner asks');
    assert.equal(idle.empty, true, 'idle state is shown');
    assert.equal(idle.button, true);
    assert.match(idle.buttonLabel, /Check Context Quality/);

    // One full 15 s V7 poll tick must still not request context quality.
    const statusUrl = `${base}/api/v1/v7/status`;
    const statusRequests = () => allRequestDetails.filter((entry) => entry.url === statusUrl).length;
    const statusBeforePoll = statusRequests();
    const pollDeadline = Date.now() + 25000;
    while (Date.now() < pollDeadline && statusRequests() === statusBeforePoll) await liveSleep(200);
    assert.ok(statusRequests() > statusBeforePoll, 'a V7 poll tick request was observed');
    await liveSettleNetwork(page);
    await liveSleep(300);
    assert.equal(cqRequestDetails.length, 0, 'a full V7 poll tick (and its repaint) sends no context-quality request');
    const idleAfterPoll = await page.evaluate(() => ({
      view: Boolean(document.querySelector('[data-v7cq-view="1"]')),
      empty: Boolean(document.querySelector('[data-v7cq-empty="1"]')),
      buttonLabel: (document.querySelector('[data-v7cq-refresh]')?.innerText || '').trim(),
    }));
    assert.equal(idleAfterPoll.empty, true, 'the poll repaint keeps the idle CQ state');
    assert.equal(idleAfterPoll.view, false);
    evidence.checks.onDemandBeforeClick = {
      ...idle,
      cqRequestsBeforeClick: cqRequestDetails.length,
      pollStatusRequestsObserved: statusRequests() - statusBeforePoll,
      pollTicksObserved: statusRequests() - statusBeforePoll,
      afterPoll: idleAfterPoll,
    };

    const shot = async (name) => {
      if (!screenshotDir) return;
      mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: join(screenshotDir, name) });
      evidence.screenshots.push(name);
    };
    const scrollCqIntoView = async () => {
      await page.evaluate(() => {
        const view = document.querySelector('#v3-view');
        const target = document.querySelector('[data-v7-section="context-quality"]');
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
    await scrollCqIntoView();
    await shot('v71-p108-context-quality-ui-validation-idle.png');

    // Keyboard activation: focus the read control and press Enter.
    await page.locator('[data-v7cq-refresh]').focus();
    const [readResponse] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}${CQ_PATH}` && res.request().method() === 'GET', { timeout: 30000 }),
      page.keyboard.press('Enter'),
    ]);
    assert.equal(readResponse.status(), 200);
    const uiPayload = await readResponse.json();
    await page.waitForSelector('[data-v7cq-view="1"]', { state: 'visible', timeout: 20000 });
    assert.equal(cqRequestDetails.length, 1, 'the explicit owner activation sends exactly one request');
    assert.equal(cqRequestDetails[0].url, `${base}${CQ_PATH}`, 'exact route path — no query string');
    assert.equal(cqRequestDetails[0].method, 'GET');
    assert.equal(cqRequestDetails[0].postData, null, 'no request body');
    assert.deepEqual(uiPayload, realPayload, 'the browser 200 payload equals the real owner route payload');

    const expectedCount = (value) => {
      if (value === null || value === undefined || value === '') return 'not reported';
      const n = Number(value);
      if (!Number.isFinite(n)) return '—';
      return Math.trunc(n).toLocaleString('en-US');
    };

    const rendered = await page.evaluate(() => {
      const section = document.querySelector('[data-v7-section="context-quality"]');
      const root = document.querySelector('[data-v7cq-view="1"]');
      const button = document.querySelector('[data-v7cq-refresh]');
      const textOf = (el) => (el?.textContent || '').trim();
      const issueCounts = [...section.querySelectorAll('[data-v7cq-issue-count]')].map((el) => ({
        key: el.getAttribute('data-v7cq-issue-count'),
        value: textOf(el.querySelector('strong')),
        label: textOf(el.querySelector('span')),
      }));
      const paths = [...root.querySelectorAll('[data-v7cq-route]')].map((el) => el.innerText);
      const all = [...section.querySelectorAll('*')];
      return {
        assessedAt: root.getAttribute('data-v7cq-assessed-at'),
        digestVerified: root.getAttribute('data-v7cq-digest-verified'),
        text: section.innerText,
        textContent: section.textContent,
        issueCounts,
        correctionIds: [...root.querySelectorAll('[data-v7cq-correction]')].map((el) => el.getAttribute('data-v7cq-correction')),
        correctionText: textOf(root.querySelector('[data-v7cq-corrections="1"]')),
        routeIds: [...root.querySelectorAll('[data-v7cq-route]')].map((el) => el.getAttribute('data-v7cq-route')),
        routeText: textOf(root.querySelector('[data-v7cq-routes="1"]')),
        routePaths: paths,
        limitationTexts: [...root.querySelectorAll('[data-v7cq-limitation="1"]')].map((el) => textOf(el)),
        provenancePresent: Boolean(root.querySelector('[data-v7cq-provenance="1"]')),
        provenanceText: root.querySelector('[data-v7cq-provenance="1"]')?.innerText || '',
        provenanceEntries: root.querySelectorAll('[data-v7cq-provenance-entry="1"]').length,
        provenanceNotes: Boolean(root.querySelector('[data-v7cq-provenance-notes="1"]')),
        honestyText: root.querySelector('[data-v7cq-honesty="1"]')?.innerText || '',
        kpiRequirements: root.querySelector('[data-v7cq-kpi="requirements"]')?.innerText || '',
        kpiRequirementsValue: textOf(root.querySelector('[data-v7cq-kpi="requirements"] strong')),
        kpiRequirementsObserved: root.querySelector('[data-v7cq-kpi="requirements"]')?.getAttribute('data-v7cq-kpi-observed') || '',
        kpiEntries: root.querySelector('[data-v7cq-kpi="entries"]')?.innerText || '',
        kpiTokens: root.querySelector('[data-v7cq-kpi="tokens"]')?.innerText || '',
        kpiRetrieval: root.querySelector('[data-v7cq-kpi="retrieval"]')?.innerText || '',
        kpiCorrections: root.querySelector('[data-v7cq-kpi="corrections"]')?.innerText || '',
        subheadings: [...root.querySelectorAll('h5[id]')].map((el) => el.id),
        headings: [...section.querySelectorAll('h4,h5,h6')].map((el) => ({ tag: el.tagName, id: el.id, text: textOf(el) })),
        headingText: textOf(document.querySelector('#v3-v7-context-quality-title')),
        viewButtons: root.querySelectorAll('button').length,
        viewLinks: root.querySelectorAll('a').length,
        viewForms: root.querySelectorAll('form').length,
        viewInputs: root.querySelectorAll('input,select,textarea').length,
        viewRoleButtons: root.querySelectorAll('[role="button"],[role="link"]').length,
        viewContentEditable: root.querySelectorAll('[contenteditable="true"]').length,
        viewTabindex: root.querySelectorAll('[tabindex]:not([tabindex="-1"])').length,
        viewClickAttrs: root.querySelectorAll('[onclick],[data-action],[data-apply],[data-v7cq-action]').length,
        viewDetails: root.querySelectorAll('details').length,
        viewSummary: root.querySelectorAll('summary').length,
        activeId: document.activeElement?.id || '',
        ariaDescribedBy: button?.getAttribute('aria-describedby') || '',
        liveRole: document.querySelector('[data-v7cq-live="1"]')?.getAttribute('role') || '',
        liveAria: document.querySelector('[data-v7cq-live="1"]')?.getAttribute('aria-live') || '',
        liveText: textOf(document.querySelector('[data-v7cq-live="1"]')),
        noteLength: textOf(document.getElementById('v3-v7-context-quality-note')).length,
        hasHonesty: Boolean(root.querySelector('[data-v7cq-honesty="1"]')),
        hasCaveat: Boolean(root.querySelector('[data-v7cq-caveat="1"]')),
        duplicatesWithinSection: (() => {
          const ids = [...section.querySelectorAll('[id]')].map((el) => el.id);
          return [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
        })(),
        unresolvedAriaRefs: (() => {
          const out = [];
          for (const el of section.querySelectorAll('[aria-labelledby],[aria-describedby]')) {
            for (const attr of ['aria-labelledby', 'aria-describedby']) {
              for (const ref of (el.getAttribute(attr) || '').split(/\s+/).filter(Boolean)) {
                const target = document.getElementById(ref);
                if (!target || !(target.textContent || '').trim()) out.push(`${attr}:${ref}`);
              }
            }
          }
          return out;
        })(),
        maxRight: Math.max(...all.map((el) => el.getBoundingClientRect().right)),
        minLeft: Math.min(...all.map((el) => el.getBoundingClientRect().left)),
        innerWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        viewScrollWidth: document.querySelector('#v3-view').scrollWidth,
        viewClientWidth: document.querySelector('#v3-view').clientWidth,
        sectionScrollWidth: section.scrollWidth,
        sectionClientWidth: section.clientWidth,
        elementCount: all.length,
      };
    });

    assert.equal(rendered.assessedAt, uiPayload.report.assessedAt);
    assert.equal(rendered.digestVerified, 'true');
    assert.equal(rendered.issueCounts.length, EXPECTED_ISSUE_KEYS.length, 'all 15 issue counts render');
    assert.deepEqual(rendered.issueCounts.map((row) => row.key), [...EXPECTED_ISSUE_KEYS]);
    for (const row of rendered.issueCounts) {
      const raw = uiPayload.report.summary.issueCounts[row.key];
      assert.equal(row.value, expectedCount(raw), `issue count ${row.key} equals the server summary`);
      assert.ok(row.label.length > 0, `issue count ${row.key} has a label`);
    }
    assert.deepEqual(rendered.correctionIds, uiPayload.report.corrections.map((entry) => entry.correctionId));
    assert.deepEqual(rendered.routeIds, uiPayload.correctionRoutes.map((entry) => entry.correctionId));
    assert.deepEqual(rendered.routeIds, rendered.correctionIds, 'route hint order matches corrections');
    assert.deepEqual(rendered.limitationTexts, uiPayload.limitations, 'every real limitation renders verbatim');
    assert.equal(rendered.provenancePresent, true);
    assert.match(rendered.provenanceText, /shall\.contextManager\.state\.v1/);
    assert.match(rendered.provenanceText, /Mapping provenance/);
    assert.ok(rendered.provenanceText.includes(String(uiPayload.provenance.state.revision)));
    assert.equal(rendered.provenanceNotes, true);
    assert.ok(rendered.provenanceEntries >= 1, 'per-entry provenance renders');
    assert.equal(rendered.hasHonesty, true);
    assert.equal(rendered.hasCaveat, true);
    assert.match(rendered.honestyText, /Read-only · persisted-state only/);
    assert.match(rendered.honestyText, /Current requirements are read from persisted prompt_requirements rows/);
    assert.match(rendered.honestyText, /Each requirement keeps its persisted project scope/);
    assert.match(rendered.honestyText, /No coverage is inferred beyond these persisted facts/);
    assert.doesNotMatch(rendered.honestyText, /currentRequirements is not observed/);
    assert.match(rendered.kpiRequirements, /Current requirements observed/);
    assert.equal(rendered.kpiRequirementsObserved, 'true');
    assert.equal(rendered.kpiRequirementsValue, '1 observed', 'the KPI shows the real observed current requirement count');
    assert.match(rendered.kpiRequirements, /From persisted prompt_requirements/);
    assert.match(rendered.kpiRequirements, /provenance\.requirements\.total 1/);
    assert.doesNotMatch(rendered.kpiRequirements, /not observed/i);
    assert.doesNotMatch(rendered.kpiRequirements, /Current prompt requirements observed/);
    assert.match(rendered.kpiTokens, /not a provider token count/);
    assert.match(rendered.kpiRetrieval, /no retrieval metadata|reader supplies no retrieval metadata/);
    assert.match(rendered.kpiCorrections, /none applied|autoApply false/i);
    assert.match(rendered.kpiEntries, new RegExp(`${uiPayload.report.summary.assessedEntries} of ${uiPayload.report.summary.entries}`));
    assert.equal(rendered.headingText, 'Context Quality');
    assert.equal(rendered.headings[0].tag, 'H4');
    assert.equal(rendered.headings[0].id, 'v3-v7-context-quality-title');
    for (const id of ['v3-v7-cq-issues-title', 'v3-v7-cq-corrections-title', 'v3-v7-cq-routes-title', 'v3-v7-cq-provenance-title', 'v3-v7-cq-limitations-title']) {
      assert.ok(rendered.subheadings.includes(id), `subheading ${id} present`);
    }
    assert.equal(rendered.viewButtons, 0, 'no button inside the report view');
    assert.equal(rendered.viewLinks, 0, 'no link inside the report view');
    assert.equal(rendered.viewForms, 0, 'no form inside the report view');
    assert.equal(rendered.viewInputs, 0, 'no input/select/textarea inside the report view');
    assert.equal(rendered.viewRoleButtons, 0, 'no role=button/link inside the report view');
    assert.equal(rendered.viewContentEditable, 0);
    assert.equal(rendered.viewTabindex, 0, 'no extra tabbable control inside the report view');
    assert.equal(rendered.viewClickAttrs, 0, 'no click handler attribute inside the report view');
    assert.ok(rendered.viewDetails >= 10 && rendered.viewSummary === rendered.viewDetails, 'only native disclosure details/summary are present');
    assert.equal(rendered.activeId, 'v3-v7-context-quality-refresh', 'focus returns to the read control after the repaint');
    assert.equal(rendered.ariaDescribedBy, 'v3-v7-context-quality-note');
    assert.ok(rendered.noteLength > 30);
    assert.equal(rendered.liveRole, 'status');
    assert.equal(rendered.liveAria, 'polite');
    assert.deepEqual(rendered.duplicatesWithinSection, [], 'no duplicate ids within the CQ section');
    assert.deepEqual(rendered.unresolvedAriaRefs, [], 'all aria-labelledby/aria-describedby refs resolve to text');
    assert.ok(rendered.maxRight <= rendered.innerWidth + 1, `desktop: no rendered element exceeds the viewport right (${rendered.maxRight} <= ${rendered.innerWidth})`);
    assert.ok(rendered.minLeft >= -1, 'desktop: no rendered element exceeds the viewport left');
    assert.ok(rendered.docScrollWidth <= rendered.innerWidth + 1, 'desktop: no document horizontal overflow');
    assert.ok(rendered.viewScrollWidth <= rendered.viewClientWidth + 1, 'desktop: no #v3-view horizontal overflow');
    for (const marker of [LIVE_SENTINEL, LIVE_SENTINEL_TITLE, LIVE_REQUIREMENT_SENTINEL]) {
      assert.equal(rendered.textContent.includes(marker), false, `the rendered report must never contain ${marker}`);
    }
    assert.equal(rendered.textContent.includes(String(uiPayload.report.currentRequirements.length)), true);
    assert.equal(rendered.textContent.includes('autoApply: false'), true);
    assert.equal(rendered.textContent.includes('applied: false'), true);
    assert.equal(rendered.textContent.includes('requiresOwnerAction: true'), true);
    assert.equal(rendered.textContent.includes('never sends them'), true);
    for (const hint of uiPayload.correctionRoutes) {
      if (typeof hint.path === 'string' && hint.path) assert.ok(rendered.routeText.includes(hint.path), `route hint path ${hint.path} rendered as text`);
    }
    for (const correction of uiPayload.report.corrections) {
      assert.ok(rendered.text.includes(correction.correctionId), `correction ${correction.correctionId} rendered`);
    }
    assert.ok(rendered.text.includes('Report findings'));
    evidence.checks.ownerUi = {
      assessedAt: rendered.assessedAt,
      digestVerified: rendered.digestVerified,
      issueCountRows: rendered.issueCounts.length,
      issueCounts: rendered.issueCounts,
      correctionCount: rendered.correctionIds.length,
      routeCount: rendered.routeIds.length,
      limitationCount: rendered.limitationTexts.length,
      provenancePresent: rendered.provenancePresent,
      provenanceEntries: rendered.provenanceEntries,
      honesty: rendered.honestyText,
      kpiRequirements: rendered.kpiRequirements,
      kpiRequirementsValue: rendered.kpiRequirementsValue,
      kpiEntries: rendered.kpiEntries,
      kpiTokens: rendered.kpiTokens,
      kpiRetrieval: rendered.kpiRetrieval,
      kpiCorrections: rendered.kpiCorrections,
      viewButtons: rendered.viewButtons,
      viewLinks: rendered.viewLinks,
      viewForms: rendered.viewForms,
      viewInputs: rendered.viewInputs,
      viewRoleButtons: rendered.viewRoleButtons,
      viewContentEditable: rendered.viewContentEditable,
      viewTabindex: rendered.viewTabindex,
      viewClickAttrs: rendered.viewClickAttrs,
      viewDetails: rendered.viewDetails,
      viewSummary: rendered.viewSummary,
      activeIdAfterLoad: rendered.activeId,
      ariaDescribedBy: rendered.ariaDescribedBy,
      liveRole: rendered.liveRole,
      liveAria: rendered.liveAria,
      liveText: rendered.liveText,
      noteLength: rendered.noteLength,
      duplicatesWithinSection: rendered.duplicatesWithinSection,
      unresolvedAriaRefs: rendered.unresolvedAriaRefs,
      headings: rendered.headings,
      elementCount: rendered.elementCount,
    };

    await scrollCqIntoView();
    await shot('v71-p108-context-quality-ui-validation-report-light.png');

    // --- accessible tree / keyboard disclosure / focus ring / target sizes ---
    const accessibleSnapshot = await page.locator('[data-v7-section="context-quality"]').ariaSnapshot();
    assert.match(accessibleSnapshot, /button "Refresh Context Quality"/, 'accessible tree exposes the read control by name');
    assert.match(accessibleSnapshot, /heading "Context Quality" \[level=4\]/, 'accessible tree exposes the h4 section heading');
    assert.match(accessibleSnapshot, /heading "Report findings/, 'accessible tree exposes the findings heading');
    assert.match(accessibleSnapshot, /status/, 'accessible tree exposes the status/live region');

    const summarySelector = '[data-v7cq-items="outdated"] > summary';
    const summaryBefore = await page.evaluate((sel) => document.querySelector(sel)?.parentElement?.open, summarySelector);
    assert.equal(summaryBefore, false);
    await page.locator(summarySelector).focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction((sel) => document.querySelector(sel)?.parentElement?.open === true, summarySelector, { timeout: 5000 });
    await page.keyboard.press('Enter');
    await page.waitForFunction((sel) => document.querySelector(sel)?.parentElement?.open === false, summarySelector, { timeout: 5000 });

    // Keyboard modality for the focus ring: Tab then Shift+Tab returns to the
    // read control and matches :focus-visible.
    await page.locator('[data-v7cq-refresh]').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    const a11y = await page.evaluate(() => {
      const section = document.querySelector('[data-v7-section="context-quality"]');
      const button = document.querySelector('[data-v7cq-refresh]');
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
        sectionRole: section.getAttribute('aria-labelledby'),
        sectionLabelledById: document.getElementById(section.getAttribute('aria-labelledby'))?.textContent?.trim() || '',
        buttonType: button.getAttribute('type'),
        buttonAriaDisabled: button.getAttribute('aria-disabled'),
      };
    });
    assert.equal(a11y.activeId, 'v3-v7-context-quality-refresh', 'keyboard Tab/Shift+Tab returns to the read control');
    assert.equal(a11y.focusVisible, true, 'the focused read control matches :focus-visible');
    assert.notEqual(a11y.outlineStyle, 'none', 'focus ring is rendered');
    assert.ok(parseFloat(a11y.outlineWidth) >= 2, 'focus ring outline is at least 2px');
    assert.ok(a11y.button.height >= 24 && a11y.button.width >= 24, 'read control target is at least 24x24');
    assert.ok(a11y.minSummaryHeight >= 24, `summary disclosure targets are >=24px tall (min ${a11y.minSummaryHeight})`);
    assert.equal(a11y.sectionRole, 'v3-v7-context-quality-title');
    assert.equal(a11y.sectionLabelledById, 'Context Quality');
    assert.equal(a11y.buttonType, 'button');
    assert.equal(a11y.buttonAriaDisabled, null);

    // --- measured WCAG 2.x text contrast (light, details open) --------------
    await page.evaluate(() => document.querySelectorAll('[data-v7-section="context-quality"] details').forEach((d) => { d.open = true; }));
    await liveSleep(150);
    const contrastLight = await page.evaluate(contrastProbe);
    assert.equal(contrastLight.error, undefined, `contrast probe ran (${contrastLight.error || 'ok'})`);
    assert.ok(contrastLight.checked >= 40, `contrast probe measured rendered text (${contrastLight.checked} text elements)`);
    assert.equal(contrastLight.controls.whiteOnWhite, 1, 'negative control: white-on-white computes 1.00');
    assert.equal(contrastLight.controls.blackOnWhite, 21, 'negative control: black-on-white computes 21.00');
    assert.deepEqual(contrastLight.violations, [], `light theme WCAG AA contrast violations: ${JSON.stringify(contrastLight.violations.slice(0, 5))}`);
    evidence.checks.contrast = { light: contrastLight };

    // --- dark theme ---------------------------------------------------------
    const lightColors = await page.evaluate(() => {
      const root = document.querySelector('[data-v7cq-view="1"]');
      return { color: getComputedStyle(root).color, pageBg: getComputedStyle(document.body).backgroundColor };
    });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await liveSleep(200);
    const darkColors = await page.evaluate(() => {
      const root = document.querySelector('[data-v7cq-view="1"]');
      return { color: getComputedStyle(root).color, pageBg: getComputedStyle(document.body).backgroundColor, theme: document.documentElement.dataset.theme };
    });
    assert.equal(darkColors.theme, 'dark');
    assert.notEqual(darkColors.color, lightColors.color, 'dark theme changes the computed CQ text color');
    const contrastDark = await page.evaluate(contrastProbe);
    assert.equal(contrastDark.controls.whiteOnWhite, 1);
    assert.deepEqual(contrastDark.violations, [], `dark theme WCAG AA contrast violations: ${JSON.stringify(contrastDark.violations.slice(0, 5))}`);
    evidence.checks.contrast.dark = contrastDark;
    evidence.checks.contrastDarkColors = { lightColors, darkColors };
    await scrollCqIntoView();
    await shot('v71-p108-context-quality-ui-validation-report-dark.png');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await liveSleep(100);

    // --- RTL layout proof ---------------------------------------------------
    await page.evaluate(() => { document.documentElement.dir = 'rtl'; document.documentElement.lang = 'ar'; });
    await liveSleep(150);
    const rtl = await page.evaluate(() => {
      const section = document.querySelector('[data-v7-section="context-quality"]');
      const root = document.querySelector('[data-v7cq-view="1"]');
      const view = document.querySelector('#v3-view');
      const all = [...section.querySelectorAll('*')];
      return {
        dir: document.documentElement.dir,
        rootDirection: getComputedStyle(root).direction,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1 || view.scrollWidth > view.clientWidth + 1,
        docScrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        cqScrollWidth: section.scrollWidth,
        cqClientWidth: section.clientWidth,
        minLeft: Math.min(...all.map((el) => el.getBoundingClientRect().left)),
      };
    });
    assert.equal(rtl.dir, 'rtl');
    assert.equal(rtl.rootDirection, 'rtl');
    assert.equal(rtl.overflow, false, 'RTL: no horizontal overflow');
    assert.ok(rtl.minLeft >= -1, 'RTL: no element spills past the viewport left edge');
    evidence.checks.responsive = { rtl };
    await scrollCqIntoView();
    await shot('v71-p108-context-quality-ui-validation-report-rtl.png');
    await page.evaluate(() => { document.documentElement.dir = 'ltr'; document.documentElement.lang = 'en'; });
    await liveSleep(100);

    // --- mobile 390x844 (+ extra 320 width check) ---------------------------
    await page.setViewportSize({ width: 390, height: 844 });
    await liveSleep(250);
    const mobile = await page.evaluate(() => {
      const section = document.querySelector('[data-v7-section="context-quality"]');
      const root = document.querySelector('[data-v7cq-view="1"]');
      const button = document.querySelector('[data-v7cq-refresh]').getBoundingClientRect();
      const view = document.querySelector('#v3-view');
      const all = [...section.querySelectorAll('*')];
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1 || view.scrollWidth > view.clientWidth + 1,
        innerWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        cqScrollWidth: section.scrollWidth,
        cqClientWidth: section.clientWidth,
        maxRight: Math.max(...all.map((el) => el.getBoundingClientRect().right)),
        buttonHeight: Math.round(button.height),
        buttonWidth: Math.round(button.width),
        kpiColumns: getComputedStyle(section.querySelector('.v7-kpi-grid')).gridTemplateColumns.split(' ').length,
        hiddenOverflow: getComputedStyle(root).overflowX,
      };
    });
    assert.equal(mobile.overflow, false, 'mobile 390: no horizontal overflow');
    assert.ok(mobile.maxRight <= mobile.innerWidth + 1, 'mobile 390: no element extends past the viewport right edge');
    assert.ok(mobile.buttonHeight >= 24 && mobile.buttonWidth >= 24, 'mobile 390: read control >=24x24');
    const mobileContrast = await page.evaluate(contrastProbe);
    assert.deepEqual(mobileContrast.violations, [], `mobile contrast violations: ${JSON.stringify(mobileContrast.violations.slice(0, 5))}`);
    await scrollCqIntoView();
    await shot('v71-p108-context-quality-ui-validation-report-mobile-390.png');
    await page.setViewportSize({ width: 320, height: 720 });
    await liveSleep(250);
    const narrow = await page.evaluate(() => {
      const section = document.querySelector('[data-v7-section="context-quality"]');
      const view = document.querySelector('#v3-view');
      const all = [...section.querySelectorAll('*')];
      return {
        innerWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1 || view.scrollWidth > view.clientWidth + 1,
        maxRight: Math.max(...all.map((el) => el.getBoundingClientRect().right)),
        buttonHeight: Math.round(document.querySelector('[data-v7cq-refresh]').getBoundingClientRect().height),
        kpiColumns: getComputedStyle(section.querySelector('.v7-kpi-grid')).gridTemplateColumns.split(' ').length,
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
      const root = document.querySelector('[data-v7cq-view="1"]');
      const read = (r) => ({
        buttons: r.querySelectorAll('button').length,
        links: r.querySelectorAll('a').length,
        forms: r.querySelectorAll('form').length,
        tabbable: r.querySelectorAll('[tabindex]:not([tabindex="-1"])').length,
        total: r.querySelectorAll('button,a,form,input,select,textarea,[role="button"],[role="link"],button,[tabindex]:not([tabindex="-1"])').length,
      });
      const before = read(root);
      const forged = document.createElement('button');
      forged.type = 'button';
      forged.textContent = 'Apply all';
      forged.setAttribute('data-w469-injected-control', '1');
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

    // --- REAL corrupt-state 503: the real route answers 503 and stale UI clears -
    const originalState = stateRow();
    assert.ok(originalState && originalState.value_json === stateBefore.value_json);
    const tamperedDoc = JSON.parse(originalState.value_json);
    assert.equal(typeof tamperedDoc.digest, 'string');
    tamperedDoc.digest = (tamperedDoc.digest[0] === '0' ? '1' : '0') + tamperedDoc.digest.slice(1);
    const tamperedValue = JSON.stringify(tamperedDoc);
    runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(tamperedValue, V7_CONTEXT_STATE_KEY);

    const cqBeforeCorrupt = cqRequestDetails.length;
    const [corruptResponse] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}${CQ_PATH}` && res.request().method() === 'GET' && res.status() === 503, { timeout: 30000 }),
      page.locator('[data-v7cq-refresh]').click(),
    ]);
    assert.equal(corruptResponse.status(), 503, 'the REAL route answers 503 for the corrupted persisted state');
    const corruptBody = await corruptResponse.json().catch(() => null);
    assert.equal(corruptBody.code, 'context_quality_route/state_corrupt');
    assert.deepEqual(Object.keys(corruptBody).sort(), ['code', 'error'], 'the 503 body is content-free {error, code}');
    await page.waitForSelector('[data-v7cq-error="1"]', { state: 'visible', timeout: 20000 });
    assert.equal(cqRequestDetails.length, cqBeforeCorrupt + 1, 'the corrupt-state check sent exactly one GET');

    const reportDigestForStaleProbe = String(realPayload.report.digest || '__none__');
    const failedClosed = await page.evaluate((digest) => {
      const section = document.querySelector('[data-v7-section="context-quality"]');
      const root = document.querySelector('[data-v7cq-view="1"]');
      const alert = document.querySelector('[data-v7cq-error="1"] .v7-alert');
      return {
        view: Boolean(root),
        error: Boolean(document.querySelector('[data-v7cq-error="1"]')),
        hasAlert: Boolean(document.querySelector('[data-v7cq-error="1"] [role="alert"]')),
        errorKind: alert?.getAttribute('data-v7-error-kind') || '',
        errorStatus: alert?.getAttribute('data-v7-error-status') || '',
        errorText: document.querySelector('[data-v7cq-error="1"]')?.innerText || '',
        staleText: ['ctx-outdated', 'ctx-missing-topic', 'ctx-r1-memory'].filter((id) => (section.innerText || '').includes(id)),
        staleDigest: (section.innerText || '').includes(digest),
        buttonLabel: (document.querySelector('[data-v7cq-refresh]')?.innerText || '').trim(),
        text: (section.innerText || '').slice(0, 500),
        activeId: document.activeElement?.id || '',
      };
    }, reportDigestForStaleProbe);
    assert.equal(failedClosed.view, false, '503 removes the previous report');
    assert.equal(failedClosed.error, true);
    assert.equal(failedClosed.hasAlert, true);
    assert.equal(failedClosed.errorKind, 'unavailable');
    assert.equal(failedClosed.errorStatus, '503');
    assert.match(failedClosed.errorText, /503/);
    assert.match(failedClosed.errorText, /state_corrupt/);
    assert.deepEqual(failedClosed.staleText, [], '503 leaves no stale report text');
    assert.equal(failedClosed.staleDigest, false);
    assert.match(failedClosed.buttonLabel, /Check Context Quality/);
    assert.equal(failedClosed.activeId, 'v3-v7-context-quality-refresh', 'focus returns after the 503 repaint');
    const stateAfterCorrupt = stateRow();
    assert.equal(stateAfterCorrupt.value_json, tamperedValue, 'the failed read does not repair or rewrite corrupt state');
    assert.equal(stateAfterCorrupt.updated_at, originalState.updated_at);
    await scrollCqIntoView();
    await shot('v71-p108-context-quality-ui-validation-state-corrupt-503.png');

    // restore the untouched temp state bytes; a fresh click recovers 200.
    runtime.db.prepare('UPDATE workforce_settings SET value_json = ?, updated_at = ? WHERE key = ?')
      .run(originalState.value_json, originalState.updated_at, V7_CONTEXT_STATE_KEY);
    const cqBeforeRecovery = cqRequestDetails.length;
    const [recoveredResponse] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}${CQ_PATH}` && res.request().method() === 'GET' && res.status() === 200, { timeout: 30000 }),
      page.locator('[data-v7cq-refresh]').click(),
    ]);
    assert.equal(recoveredResponse.status(), 200);
    await page.waitForSelector('[data-v7cq-view="1"]', { state: 'visible', timeout: 20000 });
    const recovered = await page.evaluate(() => ({
      view: Boolean(document.querySelector('[data-v7cq-view="1"]')),
      error: Boolean(document.querySelector('[data-v7cq-error="1"]')),
      assessedAt: document.querySelector('[data-v7cq-view="1"]')?.getAttribute('data-v7cq-assessed-at') || '',
      activeId: document.activeElement?.id || '',
      hasOutdated: (document.querySelector('[data-v7-section="context-quality"]')?.innerText || '').includes('ctx-outdated'),
    }));
    assert.equal(recovered.view, true);
    assert.equal(recovered.error, false);
    assert.equal(recovered.assessedAt, uiPayload.report.assessedAt);
    assert.equal(recovered.hasOutdated, true);
    assert.equal(recovered.activeId, 'v3-v7-context-quality-refresh', 'focus returns after the recovery repaint');
    assert.equal(cqRequestDetails.length, cqBeforeRecovery + 1);
    evidence.checks.failClosed503 = {
      real: true,
      emulated: false,
      how: 'real temp-runtime state row digest tampered (v7.context.state.v1), real GET /api/v1/v7/context/quality -> 503 state_corrupt, state restored afterward',
      status: 503,
      body: corruptBody,
      failedClosed,
      stateNotRepaired: true,
      recovered,
    };

    // --- forged / dishonest 200 payloads rejected in the real browser --------
    const forgedBase = JSON.parse(JSON.stringify(realPayload));
    const variants = [
      { id: 'top-level-autoApply-true', why: 'top-level autoApply forged true', mutate: (p) => { p.autoApply = true; } },
      { id: 'report-autoApply-true', why: 'report.autoApply forged true', mutate: (p) => { p.report.autoApply = true; } },
      { id: 'report-readOnly-false', why: 'report.readOnly forged false', mutate: (p) => { p.report.readOnly = false; } },
      { id: 'correction-applied-true', why: 'a correction claims applied:true', mutate: (p) => { p.report.corrections[0].applied = true; } },
      { id: 'correction-autoApply-true', why: 'a correction claims autoApply:true', mutate: (p) => { p.report.corrections[0].autoApply = true; } },
      { id: 'correction-requiresOwnerAction-false', why: 'a correction claims requiresOwnerAction:false', mutate: (p) => { p.report.corrections[0].requiresOwnerAction = false; } },
      { id: 'correctionRoute-autoApply-true', why: 'a correction route hint claims autoApply:true', mutate: (p) => { p.correctionRoutes[0].autoApply = true; } },
      { id: 'correctionRoutes-truncated', why: 'route hints are no longer one-to-one with corrections', mutate: (p) => { p.correctionRoutes = p.correctionRoutes.slice(0, -1); } },
      { id: 'report-schema-wrong', why: 'report schema is not the v1 schema', mutate: (p) => { p.report.schema = 'shall.contextQuality.report.v0'; } },
    ];

    let forgedBody = null;
    const forgedFulfilled = [];
    await page.route(`**${CQ_PATH}`, async (route) => {
      if (route.request().method() !== 'GET' || !forgedBody) { await route.continue(); return; }
      forgedFulfilled.push({ url: route.request().url(), method: route.request().method(), postData: route.request().postData() });
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(forgedBody) });
    });
    evidence.emulatedResponses.push({
      kind: 'forged-200-payloads',
      how: 'Playwright page.route.fulfill of a 200 JSON body derived from the real payload with one dishonest field',
      why: 'prove the UI refuses forged autoApply/applied/readOnly/schema shapes in a real browser without mutating source',
      variants: variants.map((variant) => variant.id),
    });

    const forgedResults = [];
    for (const variant of variants) {
      const marker = `W469_FORGED_MARKER_${variant.id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
      const body = JSON.parse(JSON.stringify(forgedBase));
      variant.mutate(body);
      body.limitations = [...body.limitations, marker];
      forgedBody = body;
      const cqBeforeVariant = cqRequestDetails.length;
      const fulfilledBefore = forgedFulfilled.length;
      const [forgedResponse] = await Promise.all([
        page.waitForResponse((res) => res.url() === `${base}${CQ_PATH}` && res.request().method() === 'GET', { timeout: 15000 }),
        page.locator('[data-v7cq-refresh]').click(),
      ]);
      assert.equal(forgedResponse.status(), 200, `${variant.id}: emulated response is HTTP 200`);
      assert.equal(forgedFulfilled.length, fulfilledBefore + 1, `${variant.id}: forged response was used`);
      await page.waitForFunction(() => Boolean(document.querySelector('[data-v7cq-error="1"]')) && !document.querySelector('[data-v7cq-view="1"]'), null, { timeout: 15000 });
      const state = await page.evaluate(() => {
        const section = document.querySelector('[data-v7-section="context-quality"]');
        const alert = document.querySelector('[data-v7cq-error="1"] .v7-alert');
        return {
          view: Boolean(document.querySelector('[data-v7cq-view="1"]')),
          error: Boolean(document.querySelector('[data-v7cq-error="1"]')),
          errorKind: alert?.getAttribute('data-v7-error-kind') || '',
          errorStatus: alert?.getAttribute('data-v7-error-status') || '',
          errorText: (document.querySelector('[data-v7cq-error="1"]')?.innerText || '').slice(0, 400),
          textContent: (section.textContent || ''),
          buttonLabel: (document.querySelector('[data-v7cq-refresh]')?.innerText || '').trim(),
          activeId: document.activeElement?.id || '',
        };
      });
      assert.equal(state.view, false, `${variant.id}: dishonest 200 never paints a report view`);
      assert.equal(state.error, true, `${variant.id}: an error state is shown`);
      assert.equal(state.errorKind, 'invalid', `${variant.id}: invalid-shape error kind`);
      assert.match(state.errorText, /Unexpected runtime response/, `${variant.id}: the alert names the unexpected payload`);
      assert.equal(state.textContent.includes(marker), false, `${variant.id}: forged payload marker never painted`);
      assert.equal(state.textContent.includes('ctx-outdated'), false, `${variant.id}: prior stale report is removed`);
      assert.match(state.buttonLabel, /Check Context Quality/, `${variant.id}: button returns to Check label`);
      assert.equal(state.activeId, 'v3-v7-context-quality-refresh', `${variant.id}: focus returns after the rejected payload`);
      assert.equal(cqRequestDetails.length, cqBeforeVariant + 1, `${variant.id}: exactly one GET per activation`);
      forgedResults.push({
        id: variant.id, why: variant.why, emulatedStatus: 200, rejected: true,
        errorKind: state.errorKind, errorStatus: state.errorStatus, errorText: state.errorText,
        forgedMarkerPainted: false, staleReportRemoved: true, buttonLabel: state.buttonLabel, activeId: state.activeId,
      });
    }
    forgedBody = null;
    await page.unroute(`**${CQ_PATH}`);
    const cqBeforeFinalRecovery = cqRequestDetails.length;
    const [finalRecovery] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}${CQ_PATH}` && res.request().method() === 'GET' && res.status() === 200, { timeout: 30000 }),
      page.locator('[data-v7cq-refresh]').click(),
    ]);
    assert.equal(finalRecovery.status(), 200);
    await page.waitForSelector('[data-v7cq-view="1"]', { state: 'visible', timeout: 20000 });
    const finalRecovered = await page.evaluate(() => ({
      view: Boolean(document.querySelector('[data-v7cq-view="1"]')),
      error: Boolean(document.querySelector('[data-v7cq-error="1"]')),
      hasOutdated: (document.querySelector('[data-v7-section="context-quality"]')?.innerText || '').includes('ctx-outdated'),
      activeId: document.activeElement?.id || '',
    }));
    assert.equal(finalRecovered.view, true);
    assert.equal(finalRecovered.error, false);
    assert.equal(finalRecovered.hasOutdated, true);
    assert.equal(finalRecovered.activeId, 'v3-v7-context-quality-refresh');
    assert.equal(cqRequestDetails.length, cqBeforeFinalRecovery + 1);
    evidence.checks.forgedPayloads = {
      count: forgedResults.length,
      emulated: true,
      variants: forgedResults,
      finalRecovered,
      forgedFulfilledCount: forgedFulfilled.length,
    };

    // --- every CQ request was one exact zero-input GET ------------------------
    const expectedCqCount = 1 + 1 + 1 + variants.length + 1;
    assert.equal(cqRequestDetails.length, expectedCqCount, `exactly ${expectedCqCount} CQ requests were made across every phase`);
    for (const detail of cqRequestDetails) {
      assert.equal(detail.url, `${base}${CQ_PATH}`, 'every CQ request hits the exact path (no query string)');
      assert.equal(detail.method, 'GET');
      assert.equal(detail.postData, null);
    }
    evidence.checks.contextRequests = cqRequestDetails;

    // Real state bytes were restored exactly; the full read-only sequence never
    // changed the persisted context state row after the deliberate tamper.
    assert.deepEqual(stateRow(), stateBefore, 'the persisted context state row is byte-identical to the pre-browser snapshot after all phases');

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
    const inducedCq503 = scenarioErrors.server.filter((line) => line === `503 ${base}${CQ_PATH}`);
    assert.equal(inducedCq503.length, 1, 'exactly one induced real 503 from the corrupt-state step');
    const unexpectedServer = scenarioErrors.server.filter((line) => !baselineUpdates.includes(line) && !inducedCq503.includes(line));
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
      inducedCq503: inducedCq503.length,
      originFilterNegativeControl: 'https://example.invalid/negative-control ruled external',
      allowedConsoleErrorText: allowedConsole,
    };

    // --- real signed-in NON-OWNER observer: 0 CQ requests, no CQ DOM --------
    const otherValue = otherCookie.slice(otherCookie.indexOf('=') + 1);
    context2 = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    await context2.addCookies([{ name: 'shall_web_session', value: otherValue, url: base, httpOnly: true, sameSite: 'Lax' }]);
    const page2 = await context2.newPage();
    const nonOwnerCqRequests = [];
    const nonOwnerAllRequests = [];
    const nonOwnerErrors = { console: [], page: [] };
    page2.on('request', (req) => {
      nonOwnerAllRequests.push(req.url());
      if (req.url().includes(CQ_PATH)) nonOwnerCqRequests.push(req.url());
    });
    page2.on('pageerror', (err) => { nonOwnerErrors.page.push(err.message); });
    page2.on('console', (msg) => { if (msg.type() === 'error') nonOwnerErrors.console.push(msg.text()); });
    await page2.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page2.waitForSelector('#v3-account-gear', { state: 'visible', timeout: 30000 });
    await page2.waitForFunction(() => (document.querySelector('#v3-account-button')?.innerText || '').trim().length > 0, null, { timeout: 30000 });
    await liveSettleNetwork(page2);
    await page2.locator('#v3-account-gear').click();
    await page2.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 20000 });
    await page2.waitForSelector('#v3-settings-v7-body [data-v7-blocked="1"]', { state: 'attached', timeout: 30000 });
    await liveSleep(250);
    const nonOwnerUi = await page2.evaluate(() => {
      const body = document.body;
      return {
        blocked: Boolean(document.querySelector('#v3-settings-v7-body [data-v7-blocked="1"]')),
        blockedText: document.querySelector('#v3-settings-v7-body [data-v7-blocked="1"]')?.innerText || '',
        cqSection: Boolean(document.querySelector('[data-v7-section="context-quality"]')),
        cqButton: Boolean(document.querySelector('[data-v7cq-refresh]')),
        cqView: Boolean(document.querySelector('[data-v7cq-view="1"]')),
        cqDomAny: Boolean(document.querySelector('[data-v7cq-refresh],[data-v7cq-view="1"],[data-v7cq-empty="1"]')),
        bodyMentionsCqPath: (body.innerText || '').includes('/api/v1/v7/context/quality'),
        bodyHasSentinel: (body.textContent || '').includes('W469_CQ_SENTINEL'),
        bodyHasEntryId: /ctx-outdated|ctx-missing-topic|ctx-r1-memory/.test(body.textContent || ''),
      };
    });
    assert.equal(nonOwnerUi.blocked, true, 'the observer is owner-blocked in V7 Controls');
    assert.match(nonOwnerUi.blockedText, /Owner-only/i);
    assert.equal(nonOwnerUi.cqSection, false, 'the observer sees no Context Quality section');
    assert.equal(nonOwnerUi.cqButton, false);
    assert.equal(nonOwnerUi.cqView, false);
    assert.equal(nonOwnerUi.cqDomAny, false, 'the observer sees no Context Quality DOM at all');
    assert.equal(nonOwnerUi.bodyHasSentinel, false, 'no context content leaks to the observer DOM');
    assert.equal(nonOwnerUi.bodyHasEntryId, false);
    assert.equal(nonOwnerCqRequests.length, 0, 'the observer browser sends no context-quality request');
    const nonOwnerExternal = nonOwnerAllRequests.filter((value) => /^https?:/i.test(value) && !allowedOrigins.has(originOf(value)));
    assert.deepEqual(nonOwnerExternal, [], 'observer browser makes no external request');
    assert.deepEqual(nonOwnerErrors.page, [], 'observer browser has no page error');
    evidence.checks.nonOwnerBrowser = {
      ...nonOwnerUi,
      cqRequests: nonOwnerCqRequests.length,
      externalRequests: nonOwnerExternal.length,
      pageErrors: nonOwnerErrors.page.length,
      consoleErrorCount: nonOwnerErrors.console.length,
      consoleErrors: nonOwnerErrors.console.slice(0, 5),
    };

    // --- findings / limits ---------------------------------------------------
    evidence.verdict = 'PASS_WITH_ONE_OPEN_INFO_OBSERVATION — W469-O1 wording fixed in W499 and SW-566-F1 requirement observation fixed in W569; no functional, auth, read-only or fail-closed defect found';
    evidence.findings = [{
      id: 'W469-O1',
      severity: 'Low',
      status: 'FIXED_IN_W499; REQUIREMENT_OBSERVATION_WIRED_IN_W569',
      kind: 'wording / at-a-glance honesty',
      area: 'apps/local-runtime/src/v3-client.js v7CqViewHtml requirements KPI',
      title: 'Requirements KPI: W499 stopped a bold zero when nothing was observed; W569 wires the real persisted requirement observation and renders "1 observed"',
      detail: 'History: with a real prompt requirement persisted, the route originally reported currentRequirements: [] / provenance.requirements.total: 0 and W499 honestly labelled the KPI "not observed". SW-566-F1 is now fixed in W569: the wired reader observes the persisted owner-initiated prompt_requirements row, keeps its persisted project scope, returns only its contentHash (never wording), and the UI KPI shows "1 observed" with provenance.requirements.observed true / source prompt_requirements. The same-project/same-topic memory is now assessed as overridden by the current requirement. No request field selects the requirement.',
      recommendation: 'Resolved in W569; keep the observation-source and no-coverage-inference honesty copy when this UI changes again.',
      evidence: 'checks.realRoute.currentRequirements=1; checks.realRoute.requirementProvenanceTotal=1; checks.realRoute.requirementObserved=true; checks.seed.promptRequirementObservedByServerReader=1; checks.ownerUi.kpiRequirements; checks.ownerUi.honesty',
    }, {
      id: 'W469-O2',
      severity: 'Info',
      status: 'OPEN_OBSERVATION',
      kind: 'RTL mixed-direction typography (layout-only proof)',
      area: 'Settings -> V7 Controls -> Context Quality KPI text at dir=rtl',
      title: 'RTL layout has no overflow, but mixed LTR numeric phrases show bidi reordering in the layout proof',
      detail: 'At dir=rtl the CQ root computes direction rtl with no overflow at 1440. The same UI shows LTR-biased fragments such as the review-policy KPI and fraction text reordered (e.g. "of 3 3"). w457 and this audit both declare RTL a layout proof only, not an Arabic translation or bidi-copy audit. No change requested in this read-only slice.',
      recommendation: 'Future localization pass: bidi-isolate LTR numeric spans when offering an RTL locale.',
      evidence: 'checks.responsive.rtl; screenshots/v71-p108-context-quality-ui-validation-report-rtl.png',
    }];
    evidence.limits = [
      'Headless Chromium desktop 1440x900 + 390x844 + 320x720 viewport emulation; no physical phone, native WKWebView, screen-reader or Arabic translation certification is claimed.',
      'Text contrast is a measured WCAG 2.x relative-luminance probe over rendered text in light and dark theme with all CQ details open (AA thresholds 4.5 normal / 3.0 large); it is not a complete accessibility audit.',
      'The 503 fail-closed step is a REAL corrupt persisted-state response: the temp in-memory runtime state row digest is tampered, the real route answers 503 state_corrupt, and the untouched bytes are restored before recovery. No emulated 503 is used.',
      'Forged 200 payloads are emulated with Playwright route.fulfill (labelled emulatedResponses) from the real payload with one dishonest field; the real route never emits them.',
      'The report is persisted-state-only: the real prompt requirement is now observed from persisted owner-initiated project-scoped prompt_requirements (contentHash only, no wording) and requirement-override contradictions are assessed only at matching scope+topic. Retrieval metadata and coverage expectations are still not observed; no coverage is inferred beyond persisted facts.',
      'Temp in-memory SQLite runtime plus temp dataDir and loopback test IdP only; no real owner data, provider, credential or external network was used.',
      'The static audit checks the UI source shape; the live audit asserts runtime behaviour only for the scenario and viewports listed here.',
    ];

    evidence.ok = true;
  } catch (error) {
    evidence.error = String(error && error.message ? error.message : error);
    throw error;
  } finally {
    try { if (context2) await context2.close(); } catch { /* best effort */ }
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
