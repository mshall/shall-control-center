// V10 P1-06 / SW-437 H05 — INDEPENDENT real-Chromium audit of Plugin Health
// Center canonical credential states: expired, revoked, reauth-required and
// missing expiry must never render as Verified, and the 5/40 live-verified
// catalog snapshot stays a separate, dated claim.
//
// Default runs SKIP this entire file. Run explicitly from the worktree:
//
//   SHALL_V10_P106_PLUGIN_HEALTH_CANONICAL_BROWSER=1 \
//   node --test --test-reporter=spec apps/local-runtime/test/v10-p106-plugin-health-canonical-browser.test.js
//
// Optional overrides:
//   SHALL_V10_P106_PLUGIN_HEALTH_CANONICAL_BROWSER_EVIDENCE=<path>
//   SHALL_V10_P106_PLUGIN_HEALTH_CANONICAL_BROWSER_SCREENSHOT_DIR=<dir>
//   SHALL_V10_P106_PLUGIN_HEALTH_CANONICAL_BROWSER_COMMIT=<sha>
//   SHALL_PLAYWRIGHT_CORE_PATH=<module dir>
//
// What this audit does (NO product/source edits; only temp files + evidence):
//   - starts a temp createApp runtime (temp SQLite + temp dataDir + dynamic
//     loopback port) with the real 40-entry catalog, the real auth gate and a
//     loopback test IdP (SHALL_TEST_ONLY_IDP=1, authTestIdp);
//   - completes SIX synthetic OAuth connections through the REAL begin/callback
//     routes with an injected fixture verify hook and a memory vault:
//       github  -> Verified (future expiry, verified identity)
//       gitlab  -> Limited Access (partial grant)
//       gmail   -> Authentication Expired (verify hook expiresIn: 0)
//       slack   -> Reauthentication Required (vault credential deleted, temp
//                  runtime rebooted; real reconcile marks Reconnect required)
//       dropbox -> Unknown / credential_expiry_missing (credentialExpiresAt
//                  nulled in the runtime's own persisted connection metadata
//                  file, then the same temp runtime rebooted through hydrate)
//       linear  -> Access Revoked (errorCode credential_revoked seeded in the
//                  same persisted metadata file + reboot through hydrate)
//     The shipped lifecycle never emits a revocation marker and always writes
//     a credential expiry on connect, so those two states are produced through
//     the runtime's real persistence hydrate path (0600 plugin-connections.json
//     documented in packages/shall-plugins/src/connection-store.js); no route
//     response is mocked or intercepted. The /api/v1/plugins/connections route
//     itself serves the records to the browser.
//   - signs in through the loopback IdP in real headless Chromium, opens
//     Plugins -> Health Center, and checks all 40 rows against the canonical
//     derivePluginConnectionState module and the core evaluatePluginHealth
//     report over the same route payloads: row state, honest state label,
//     data-plugin-health-canonical-state + data-plugin-health-reason, and the
//     precise Access Revoked / Reauthentication Required label;
//   - asserts the 5/40 live-verified KPI/rows are the dated catalog snapshot
//     (5 true rows exactly docker/git/ollama/playwright/sqlite; 35 false; the
//     asOf date is in the live badge and the counts note; no connection row is
//     live verified);
//   - checks labels are not color-only (text chip + precise canonical label +
//     accessible name), WCAG AA text contrast in light and dark themes, mobile
//     390px overflow and 24px target size, Arabic RTL at 390px, no console /
//     page errors, no 4xx/5xx and no non-loopback request;
//   - negative control: temporarily mutates the expired Gmail row's DOM to
//     claim Verified and requires the checker to report it; restores the DOM
//     and requires zero violations. Also pure negative control: an invalid
//     status derives Unknown (connection_status_unrecognized), never Verified.
//
// Synthetic fixtures only: temp SQLite/dataDir, loopback IdP + loopback ports,
// injected OAuth verify fixtures and memory vault. No real credential, vendor
// network, owner data or paid API is used.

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

import { LOCAL_IDS } from '../../../packages/shall-plugins/src/adapters.js';
import { PROVIDER_FLOW_CONFIGS, configureProviderFlow } from '../../../packages/shall-plugins/src/connection-lifecycle.js';
import { CONNECTION_STORE_FILENAME } from '../../../packages/shall-plugins/src/connection-store.js';
import { createCredentialVault, createMemoryCredentialStore, credentialStoreKey } from '../../../packages/shall-plugins/src/secure-store-contract.js';
import { derivePluginConnectionState } from '../../../packages/shall-product/src/pluginConnectionState.js';
import { evaluatePluginHealth, liveReceiptsFromCatalogSnapshot } from '../../../packages/shall-product/src/pluginHealth.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const RUN = process.env.SHALL_V10_P106_PLUGIN_HEALTH_CANONICAL_BROWSER === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const EVIDENCE_RAW = process.env.SHALL_V10_P106_PLUGIN_HEALTH_CANONICAL_BROWSER_EVIDENCE || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V10_P106_PLUGIN_HEALTH_CANONICAL_BROWSER_SCREENSHOT_DIR || '';
const COMMIT_RAW = process.env.SHALL_V10_P106_PLUGIN_HEALTH_CANONICAL_BROWSER_COMMIT || '';
const DEFAULT_EVIDENCE = join(REPO_ROOT, 'reports/evidence/v10-p106-plugin-health-canonical-browser-2026-12-23.json');
const DEFAULT_SCREENSHOT_DIR = join(REPO_ROOT, 'reports/screenshots');

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [PLAYWRIGHT_CORE_PATH, 'playwright-core', join(REPO_ROOT, 'node_modules', 'playwright-core')].filter(Boolean);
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
  ? 'opt-in V10 P1-06 canonical Plugin Health Center browser audit: set SHALL_V10_P106_PLUGIN_HEALTH_CANONICAL_BROWSER=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w437p106.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w437-p106-browser-audit-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'W437 Canonical Browser Audit Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w437-p106-owner',
  email: 'w437-p106-owner@example.invalid',
  email_verified: true,
  name: OWNER_DISPLAY_NAME,
  picture: 'https://example.invalid/w437-owner.png',
});
const FLOW_IDS = Object.freeze(['github', 'gitlab', 'gmail', 'slack', 'dropbox', 'linear']);
const LIVE_IDS = Object.freeze(['docker', 'git', 'ollama', 'playwright', 'sqlite']);
const SYNTHETIC = Object.freeze([
  { id: 'github', rowState: 'verified', canonical: 'verified', stateLabel: 'Verified', canonicalLabel: '', mustNotBeVerified: false, explicitReason: 'identity_verified' },
  { id: 'gitlab', rowState: 'limited', canonical: 'limited', stateLabel: 'Limited Access', canonicalLabel: '', mustNotBeVerified: false, explicitReason: null },
  { id: 'gmail', rowState: 'expired', canonical: 'expired', stateLabel: 'Authentication Expired', canonicalLabel: '', mustNotBeVerified: true, explicitReason: 'credential_expired' },
  { id: 'slack', rowState: 'expired', canonical: 'reauth_required', stateLabel: 'Authentication Expired', canonicalLabel: 'Reauthentication Required', mustNotBeVerified: true, explicitReason: 'reconnect_required' },
  { id: 'dropbox', rowState: 'unknown', canonical: 'unknown', stateLabel: 'Unknown', canonicalLabel: '', mustNotBeVerified: true, explicitReason: 'credential_expiry_missing' },
  { id: 'linear', rowState: 'expired', canonical: 'revoked', stateLabel: 'Authentication Expired', canonicalLabel: 'Access Revoked', mustNotBeVerified: true, explicitReason: 'credential_revoked' },
]);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

async function settleNetwork(page, timeout = 5000) {
  try { await page.waitForLoadState('networkidle', { timeout }); } catch { /* bounded best effort */ }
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

async function closeServer(server) {
  if (!server) return;
  try { await new Promise((res) => { server.close(res); server.closeAllConnections?.(); }); } catch { /* best effort */ }
}

async function nodeSignIn(app) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `node auth start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'node auth start must set a binding cookie');
  const response = await fetch(started.authorizationUrl, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `node auth callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'node auth callback must set a session cookie');
  return `shall_web_session=${session.value}`;
}

async function linkOwner(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w437-p106-browser-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: AUTH_ISSUER, subject, idempotencyKey: `w437-p106-browser-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w437-p106-browser-verified-identity' } });
}

async function startAuthIdp(base) {
  const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET,
      redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER_USER], issuer: AUTH_ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function applyAuthEnv(base) {
  process.env.SHALL_GOOGLE_CLIENT_ID = AUTH_CLIENT_ID;
  process.env.SHALL_GOOGLE_CLIENT_SECRET = AUTH_CLIENT_SECRET;
  process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
  process.env.SHALL_AUTH_TEST_IDP = '1';
  process.env.SHALL_AUTH_TEST_DATA = '1';
  delete process.env.SHALL_AUTH_COOKIE_SECURE;
  delete process.env.NODE_ENV;
  delete process.env.SHALL_RELEASE;
  delete process.env.SHALL_CHANNEL;
  delete process.env.SHALL_API_TOKEN;
  delete process.env.SHALL_PLUGIN_CONNECTION_TEST_PROVIDER;
  delete process.env.SHALL_PLUGIN_CONNECTION_TEST_DATA;
  delete process.env.SHALL_OWNER_USER_ID;
  delete process.env.SHALL_WORKSPACE_ID;
}

async function waitForAccount(page, displayName) {
  await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), displayName, { timeout: 30000 });
}

async function signInBrowser(page, base, displayName) {
  await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(document.querySelector('[data-auth-action="signin"]') || document.querySelector('#v3-account-button')), null, { timeout: 30000 });
  if (await page.locator('[data-auth-action="signin"]').count()) {
    await page.locator('[data-auth-action="signin"]').first().click();
  }
  await page.waitForFunction(() => {
    const u = new URL(location.href);
    return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
  }, null, { timeout: 30000 });
  await waitForAccount(page, displayName);
  await page.waitForSelector('[data-sidebar-id="tool:plugins"]', { state: 'visible', timeout: 30000 });
  await settleNetwork(page);
}

async function waitForHealthReady(page) {
  await page.waitForSelector('[data-plugin-health-root]', { state: 'visible', timeout: 30000 });
  await page.waitForFunction(() => {
    const rows = document.querySelectorAll('article.ph-row[data-plugin-health-id]');
    return rows.length === 40 && !document.querySelector('[data-plugin-health-loading]') && !document.querySelector('[data-plugin-health-refreshing]');
  }, null, { timeout: 30000 });
  await settleNetwork(page);
}

async function openHealthCenter(page, { expectDiscoverDefault = false } = {}) {
  const tab = page.locator('[data-plugin-tab="health"]');
  if (!(await tab.isVisible().catch(() => false))) {
    await page.locator('[data-sidebar-id="tool:plugins"]').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'plugins', null, { timeout: 15000 });
    await page.waitForSelector('[data-plugin-tab="health"]', { state: 'visible', timeout: 30000 });
  }
  if (expectDiscoverDefault) {
    assert.equal(await page.locator('[data-plugin-tab="discover"]').getAttribute('aria-selected'), 'true', 'Plugins opens on Discover by default');
  }
  await page.locator('[data-plugin-tab="health"]').click();
  await waitForHealthReady(page);
}

async function readHealth(page) {
  return page.evaluate(() => {
    const text = (el) => (el && (el.innerText || el.textContent) ? String(el.innerText || el.textContent) : '').replace(/\s+/g, ' ').trim();
    const rows = [...document.querySelectorAll('article.ph-row[data-plugin-health-id]')].map((el) => {
      const chip = el.querySelector('[data-plugin-health-state-chip]');
      const canonical = el.querySelector('[data-plugin-health-canonical-label]');
      const liveEl = el.querySelector('[data-plugin-health-live]');
      const liveFact = liveEl ? liveEl.closest('.ph-fact') : null;
      const labelledby = el.getAttribute('aria-labelledby') || '';
      const heading = labelledby ? document.getElementById(labelledby) : null;
      return {
        id: el.dataset.pluginHealthId,
        state: el.dataset.pluginHealthState,
        canonicalState: el.dataset.pluginHealthCanonicalState,
        reason: el.dataset.pluginHealthReason,
        wave: Number(el.dataset.pluginHealthWave),
        stateChip: text(chip),
        stateChipHasIcon: Boolean(chip && chip.querySelector('svg, img, [data-icon], .icon')),
        canonicalLabel: text(canonical),
        canonicalLabelAriaHidden: canonical ? canonical.getAttribute('aria-hidden') : null,
        live: liveEl ? liveEl.getAttribute('data-plugin-health-live') : null,
        liveText: liveEl ? text(liveEl) : '',
        liveFactText: liveFact ? text(liveFact) : '',
        ariaLabelledby: labelledby,
        headingText: heading ? text(heading) : '',
        text: text(el),
      };
    });
    const kpis = [...document.querySelectorAll('.ph-kpi')].map((k) => ({
      num: text(k.querySelector('.ph-kpi-num')),
      label: text(k.querySelector('.ph-kpi-label')),
    }));
    const filterButtons = [...document.querySelectorAll('[data-plugin-health-action="set-state"]')].map((b) => ({
      state: b.dataset.pluginHealthState,
      text: text(b),
      pressed: b.getAttribute('aria-pressed'),
    }));
    return {
      rows,
      kpis,
      countsText: text(document.querySelector('[data-plugin-health-counts]')),
      legendText: text(document.querySelector('[data-plugin-health-legend]')),
      updatedText: text(document.querySelector('[data-plugin-health-updated]')),
      title: text(document.querySelector('#v3-plugin-health-title')),
      rootText: text(document.querySelector('[data-plugin-health-root]')),
      stateFilterCounts: filterButtons,
      lang: document.documentElement.lang,
      dir: document.documentElement.dir || 'ltr',
      theme: document.documentElement.dataset.theme || null,
      themePreference: document.documentElement.dataset.themePreference || null,
    };
  });
}

// ---------------------------------------------------------------------------
// In-page accessibility collector over the Plugin Health Center root only.
// Contrast = WCAG AA relative luminance over alpha-composited ancestor
// backgrounds; targets = rendered enabled interactive controls (24px AA,
// 44px recorded as advisory); overflow = page-level horizontal overflow.
// ---------------------------------------------------------------------------
async function collectHealthA11y(page) {
  return page.evaluate(() => {
    const root = document.querySelector('[data-plugin-health-root]');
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

    // --- contrast over visible direct text nodes inside the health root.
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
      if (ratio < need) {
        failures.push({
          selector: cssPath(el), tag: el.tagName.toLowerCase(), text: direct.slice(0, 80),
          ratio: round(ratio), need, fontSize, fontWeight, color: cs.color,
          background: `rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)})`,
        });
      }
    }

    // --- accessible names of interactive controls inside the health root.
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

    // --- target sizes (rendered, enabled interactive controls).
    const targets = { checked: 0, disabledSkipped: 0, under24: [], under44Count: 0, under44: [], minWidth: null, minHeight: null, maxWidth: null, maxHeight: null };
    for (const el of interactives) {
      const disabled = el.disabled === true || el.getAttribute('aria-disabled') === 'true';
      if (disabled) { targets.disabledSkipped += 1; continue; }
      const r = el.getBoundingClientRect();
      targets.checked += 1;
      const w = Math.round(r.width * 10) / 10; const h = Math.round(r.height * 10) / 10;
      targets.minWidth = targets.minWidth === null ? w : Math.min(targets.minWidth, w);
      targets.minHeight = targets.minHeight === null ? h : Math.min(targets.minHeight, h);
      targets.maxWidth = targets.maxWidth === null ? w : Math.max(targets.maxWidth, w);
      targets.maxHeight = targets.maxHeight === null ? h : Math.max(targets.maxHeight, h);
      const item = { selector: cssPath(el), tag: el.tagName.toLowerCase(), name: (accName(el) || '').slice(0, 60), width: w, height: h };
      if (w < 24 || h < 24) targets.under24.push(item);
      if (w < 44 || h < 44) { targets.under44Count += 1; if (targets.under44.length < 20) targets.under44.push(item); }
    }

    // --- page-level horizontal overflow at the current viewport.
    const vw = window.innerWidth;
    const overflow = {
      innerWidth: vw, innerHeight: window.innerHeight,
      docScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      rootRect: (() => { const r = root.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) }; })(),
      horizontalOverflow: document.documentElement.scrollWidth > vw + 1,
      offenders: [],
    };
    for (const el of root.querySelectorAll('*')) {
      if (!shown(el)) continue;
      if (el.closest('.sr-only')) continue;
      if (el.closest('.ph-chiprow')) continue; // intentional inner horizontal scroll container
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.right > vw + 1 || r.left < -1)) {
        overflow.offenders.push({ selector: cssPath(el), tag: el.tagName.toLowerCase(), left: Math.round(r.left), right: Math.round(r.right) });
        if (overflow.offenders.length >= 12) break;
      }
    }

    const headings = [...root.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter(shown).map((h) => ({ level: Number(h.tagName[1]), text: textOf(h).slice(0, 100), id: h.id || null }));
    return {
      missing: false,
      theme: document.documentElement.dataset.theme || null,
      lang: document.documentElement.lang,
      dir: document.documentElement.dir || 'ltr',
      contrast: { checked, failureCount: failures.length, failures: failures.slice(0, 20) },
      nameless,
      targets,
      overflow,
      headings,
    };
  });
}

// Canonical field comparisons for the six synthetic rows. The expected values
// come from the real canonical module over the real route payloads.
function expectedFromCanonical(record, now) {
  const derived = derivePluginConnectionState(record, { now });
  return {
    canonical: derived.state, reason: derived.reason, label: derived.label,
    labelField: derived.label, expiryStatus: derived.expiryStatus, revoked: derived.revoked,
  };
}

function canonicalViolations(rows, expectedById) {
  const violations = [];
  for (const [id, exp] of Object.entries(expectedById)) {
    const row = rows.find((r) => r.id === id);
    if (!row) { violations.push(`row_missing:${id}`); continue; }
    if (row.state !== exp.rowState) violations.push(`state_mismatch:${id}:${row.state}!=${exp.rowState}`);
    if (row.canonicalState !== exp.canonical) violations.push(`canonical_state_mismatch:${id}:${row.canonicalState}!=${exp.canonical}`);
    if (row.reason !== exp.reason) violations.push(`reason_mismatch:${id}:${row.reason}!=${exp.reason}`);
    if (row.stateChip !== exp.stateLabel) violations.push(`state_label_mismatch:${id}:${row.stateChip}!=${exp.stateLabel}`);
    if (row.canonicalLabel !== exp.canonicalLabel) violations.push(`canonical_label_mismatch:${id}:${row.canonicalLabel}!=${exp.canonicalLabel}`);
    if (row.live !== 'false') violations.push(`live_badge_unexpected:${id}:${row.live}`);
    if (exp.mustNotBeVerified && (row.state === 'verified' || row.canonicalState === 'verified' || row.stateChip === 'Verified')) {
      violations.push(`false_verified_claim:${id}:${row.state}/${row.canonicalState}/${row.stateChip}`);
    }
    if (row.stateChip.trim() === '') violations.push(`empty_state_label:${id}`);
  }
  return violations;
}

test('V10 P1-06 canonical Plugin Health Center — real Chromium temp runtime + loopback IdP, expired/revoked/reauth/missing-expiry rows never Verified, canonical reason attrs, 5/40 dated live separation, mobile/RTL/contrast/target, no errors/external network, negative control', { skip: SKIP, timeout: 600000 }, async () => {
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
    schema: 'shall.v10.p106.plugin-health-canonical-browser.evidence.v1',
    id: 'v10-p106-plugin-health-canonical-browser-2026-12-23',
    kind: 'v10-p106-plugin-health-canonical-browser-audit',
    task: 'SW-437/P1-06/H05',
    worker: 'w437-plugin-ui-browser',
    branch: 'swarm/v10-p106-plugin-health-canonical-browser-audit',
    baseCommit: 'a6a21a987098b3baf429b830e72440805b19f80a',
    testedCommit: testedCommit || null,
    asOf: null,
    timezone: 'Asia/Dubai',
    node: process.version,
    platform: `${process.platform}/${process.arch}`,
    envGate: 'SHALL_V10_P106_PLUGIN_HEALTH_CANONICAL_BROWSER=1',
    startedAt,
    finishedAt: null,
    ok: false,
    browser: null,
    screenshots: [],
    fixtures: {
      catalog: 'REAL merged 40-entry catalog served by GET /api/v1/plugins/catalog',
      runtime: 'temp createApp (temp SQLite + temp dataDir + dynamic loopback port); real auth gate + loopback test IdP (authTestIdp); no owner data',
      flows: ['github', 'gitlab', 'gmail', 'slack', 'dropbox', 'linear'],
      verifyHook: 'injected pluginConnectionVerify fixtures with synthetic identities and memory-vault tokens (never vendor tokens)',
      syntheticConnections: {
        github: 'real POST begin + GET callback; verify hook requested scopes + expiresIn 3600s -> expected Verified (account identity, not live capability)',
        gitlab: 'real POST begin + GET callback; verify hook granted only flow.scopes.required -> expected Limited Access',
        gmail: 'real POST begin + GET callback; verify hook expiresIn: 0 -> runtime-produced credentialExpiresAt past -> expected Authentication Expired / credential_expired',
        slack: 'real POST begin + GET callback; memory-vault credential deleted, same temp runtime rebooted; real reconcileWithVault marks Reconnect required -> expected Authentication Expired + Reauthentication Required (reauth_required / reconnect_required)',
        dropbox: 'real POST begin + GET callback; persisted 0600 plugin-connections.json record has credentialExpiresAt=null then same temp runtime rebooted through the real hydrate path; real GET /api/v1/plugins/connections returns it -> expected Unknown / credential_expiry_missing',
        linear: 'real POST begin + GET callback; persisted 0600 plugin-connections.json record has status=Reconnect required, needsReconnect=true, credentialState=expired, errorCode=credential_revoked, then same temp runtime rebooted through the real hydrate path -> expected Authentication Expired + Access Revoked (revoked / credential_revoked)',
      },
      note: 'Revoked and missing-expiry states are seeded through the runtime-owned persisted connection metadata file + real hydrate path because the shipped lifecycle never emits a revocation marker and always writes a credential expiry on connect. No route response is mocked; the browser only talks to real routes. The loopback IdP + injected verify hook + memory vault are local test-only.',
    },
    connectionStoreSeed: null,
    routeFacts: null,
    canonicalExpectations: null,
    dom: null,
    coreParity: null,
    liveBadges: null,
    accessibility: null,
    negativeControl: null,
    errors: null,
    checks: {},
    findings: [],
    limits: [
      'Headless Chromium viewport emulation only (1440x900 desktop, 390x844 mobile); no physical phone, screen reader or physical keyboard pass is claimed.',
      'Synthetic identities, injected verify fixtures and memory-vault tokens only; no real vendor credential, vendor network, paid API or owner data is used. Connections are NOT live vendor integrations.',
      'Revoked and missing-expiry records are produced through the runtime real persistence hydrate path (plugin-connections.json + reboot), not by a lifecycle event that does not exist in this build.',
      'The 5/40 live-verified count is the dated catalog snapshot (CATALOG_AS_OF); it is not a fresh live measurement and connections never change it.',
      'Negative control is a DOM-mutation-only calibration of the checker (restored immediately); it proves the checker flags a false Verified claim, not that production code is mutable.',
      'Client-side canonical derivation is the w424 v3-client mirror; parity is checked against the canonical module, not re-proven for every possible record by this browser run.',
      'Core-evaluator DOM parity excludes the 7 local-adapter health rows because the Node oracle probe and the browser probe are separate bounded live probes (docker timed out at 2000 ms in the Node probe in one observed run). The six connection rows are compared using the same route records.',
      'Mobile target sizes meet the WCAG 2.2 AA 24px minimum; all measured controls are below the 44px advisory size (see accessibility.mobile.targets). Recorded as advisory, not a failure.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    evidence.ok = evidence.ok === true;
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  const tempDirs = [];
  const contexts = [];
  const servers = [];
  const runtimes = [];
  let idp = null;
  let browser = null;
  const errors = { consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [], externalRequests: [], origins: [], apiResponses: [] };
  evidence.errors = errors;

  const screenshot = async (page, name, { fullPage = false } = {}) => {
    const file = join(screenshotDir, name);
    await page.evaluate(() => { window.scrollTo(0, 0); const v = document.querySelector('#v3-view'); if (v) v.scrollTop = 0; });
    await sleep(120);
    await page.screenshot({ path: file, fullPage });
    evidence.screenshots.push(name);
  };

  const guardContext = async (context, label) => {
    await context.route('**/*', async (route) => {
      const req = route.request();
      const url = req.url();
      let parsed = null;
      try { parsed = new URL(url); } catch { /* non-URL scheme */ }
      if (!parsed || ['data:', 'blob:', 'about:'].includes(parsed.protocol)) return route.continue();
      if (LOOPBACK_HOSTS.has(parsed.hostname)) {
        if (!errors.origins.includes(parsed.origin)) errors.origins.push(parsed.origin);
        return route.continue();
      }
      errors.externalRequests.push(`${label} ${url}`);
      return route.abort('blockedbyclient');
    });
  };
  const trackPage = (page, label) => {
    page.on('console', (msg) => { if (msg.type() === 'error') errors.consoleErrors.push(`${label}: ${msg.text()}`); });
    page.on('pageerror', (err) => errors.pageErrors.push(`${label}: ${err.message}`));
    page.on('response', (res) => {
      const url = res.url();
      if (res.status() >= 400) errors.serverErrors.push(`${label}: ${res.status()} ${url}`);
      try {
        const u = new URL(url);
        if (u.pathname.startsWith('/api/v1/plugins')) {
          errors.apiResponses.push({ label, path: u.pathname, status: res.status() });
        }
      } catch { /* ignore */ }
    });
    page.on('requestfailed', (req) => errors.requestFailures.push(`${label}: ${req.url()} ${req.failure()?.errorText || ''}`));
  };
  const pickConnection = (record) => ({
    id: record.id, providerId: record.providerId, providerName: record.providerName,
    status: record.status, identityVerified: record.identityVerified,
    credentialPresent: record.credentialPresent, credentialState: record.credentialState,
    credentialExpiresAt: record.credentialExpiresAt, needsReconnect: record.needsReconnect,
    errorCode: record.errorCode, grantedScopes: record.grantedScopes, missingScopes: record.missingScopes,
  });
  const getJsonWithCookie = async (runtime, urlPath, cookie) => {
    const res = await runtime.app.request(`http://localhost${urlPath}`, { headers: cookie ? { cookie } : {} });
    const text = await res.text();
    assert.equal(res.status, 200, `GET ${urlPath}: ${res.status} ${text.slice(0, 200)}`);
    return JSON.parse(text);
  };

  try {
    browser = await chromium.launch({ headless: true });
    evidence.browser = { name: 'Chromium', version: browser.version(), headless: true, via: 'playwright-core' };

    // =====================================================================
    // 1. Temp runtime + loopback IdP; six real begin/callback connections.
    // =====================================================================
    const tempBase = mkdtempSync(join(tmpdir(), 'shall-w437-p106-browser-'));
    tempDirs.push(tempBase);
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    const dbFile = join(tempBase, 'runtime.sqlite');
    const metadataFile = join(tempBase, 'plugin-connections.json');
    assert.ok(resolve(tempBase).startsWith(resolve(tmpdir())), 'temp dir outside repo');
    const port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    process.env.SHALL_OWNER_EMAIL = 'w437-p106-owner@shall.test';
    process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;
    idp = await startAuthIdp(base);
    applyAuthEnv(base);

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    const flows = FLOW_IDS.map((id) => configureProviderFlow(PROVIDER_FLOW_CONFIGS[id], {
      clientId: `w437-p106-public-client-${id}`, redirectUri: `${base}/api/v1/plugins/connections/${id}/callback`,
    }));
    const verifyHookResult = (id) => ({
      identity: { subject: `w437-${id}-subject`, displayName: `W437 ${id} Account`, username: `w437-${id}` },
      grantedScopes: null, credentials: { accessToken: `w437-fixture-${id}-access` }, expiresIn: 3600,
    });
    const verify = {
      github: async ({ flow }) => ({ ...verifyHookResult('github'), grantedScopes: [...flow.scopes.requested] }),
      gitlab: async ({ flow }) => ({ ...verifyHookResult('gitlab'), grantedScopes: [...flow.scopes.required] }),
      gmail: async ({ flow }) => ({ ...verifyHookResult('gmail'), grantedScopes: [...flow.scopes.requested], expiresIn: 0 }),
      slack: async ({ flow }) => ({ ...verifyHookResult('slack'), grantedScopes: [...flow.scopes.requested] }),
      dropbox: async ({ flow }) => ({ ...verifyHookResult('dropbox'), grantedScopes: [...flow.scopes.requested] }),
      linear: async ({ flow }) => ({ ...verifyHookResult('linear'), grantedScopes: [...flow.scopes.requested] }),
    };
    const vaultStore = createMemoryCredentialStore();
    const runtimeOptions = {
      dbPath: dbFile, dataDir, autoStartScheduler: false, authTestIdp: idp,
      pluginConnectionFlows: flows, pluginConnectionVerify: verify,
      pluginConnectionVaultFactory: () => createCredentialVault({ store: vaultStore }),
      pluginConnectionMetadataFile: metadataFile,
      pluginHealthTimeoutMs: 2000, pluginHealthCacheTtlMs: 0,
    };
    let runtime = createApp(runtimeOptions);
    runtimes.push(runtime);
    await linkOwner(runtime, { subject: OWNER_USER.sub });
    let server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    servers.push(server);
    await once(server, 'listening');
    let ownerCookie = await nodeSignIn(runtime.app);
    const workspaceId = runtime.bootstrap.workspaceId;

    const seedConnection = async (providerId) => {
      const started = await runtime.app.request(`http://localhost/api/v1/plugins/connections/${providerId}/begin`, {
        method: 'POST', headers: { cookie: ownerCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ returnTarget: { windowId: 'w437-p106-browser-audit' }, workspaceId }),
      });
      const startedText = await started.text();
      assert.equal(started.status, 200, `begin ${providerId}: ${startedText.slice(0, 200)}`);
      const startedJson = JSON.parse(startedText);
      assert.equal(startedJson.ok, true);
      const state = new URL(startedJson.authorizationUrl).searchParams.get('state');
      assert.ok(state, `begin ${providerId} issued a state`);
      const callback = await runtime.app.request(`${base}/api/v1/plugins/connections/${providerId}/callback?code=w437-fixture-code&state=${encodeURIComponent(state)}`, { headers: { cookie: ownerCookie } });
      const cbText = await callback.text();
      assert.equal(callback.status, 200, `callback ${providerId}: ${cbText.slice(0, 300)}`);
      const done = JSON.parse(cbText);
      assert.equal(done.ok, true, `callback ${providerId} ok`);
      return done;
    };
    const firstList = async () => getJsonWithCookie(runtime, `/api/v1/plugins/connections?workspaceId=${encodeURIComponent(workspaceId)}&includeDisconnected=1`, ownerCookie);
    for (const id of FLOW_IDS) await seedConnection(id);
    let connList = await firstList();
    assert.equal(connList.connections.length, 6, 'all six synthetic connections created through real begin/callback routes before seeding');
    const beforeSeed = Object.fromEntries(connList.connections.map((c) => [c.providerId, pickConnection(c)]));
    evidence.connectionStoreSeed = {
      file: 'plugin-connections.json (runtime-owned metadata file, 0600, no credentials)',
      beforeSeed,
      note: 'after the real begin/callback connections, the same temp runtime is closed and its own persisted metadata file is edited; the runtime is then rebooted and hydrates through the real path, and the real GET /api/v1/plugins/connections serves the records to Chromium',
    };

    // Close server + runtime, seed dropbox missing expiry & linear revoked in
    // the runtime's persisted metadata, and delete Slack's vault credential.
    await closeServer(server);
    runtime.db.close();
    const doc = JSON.parse(readFileSync(metadataFile, 'utf8'));
    const scopeFor = (providerId) => doc.scopes.find((entry) => entry.providerId === providerId);
    const recordFor = (providerId) => {
      const scope = scopeFor(providerId);
      assert.ok(scope && Array.isArray(scope.state?.connections) && scope.state.connections.length === 1, `persisted scope for ${providerId} has one connection`);
      return scope.state.connections[0];
    };
    const dropboxRecord = recordFor('dropbox');
    assert.ok(dropboxRecord.credentialExpiresAt && Date.parse(dropboxRecord.credentialExpiresAt) > Date.now(), 'dropbox before seeding has a future runtime expiry');
    dropboxRecord.credentialExpiresAt = null;
    const linearRecord = recordFor('linear');
    assert.equal(linearRecord.errorCode, null, 'linear before seeding has no error code');
    linearRecord.status = 'Reconnect required';
    linearRecord.needsReconnect = true;
    linearRecord.credentialState = 'expired';
    linearRecord.errorCode = 'credential_revoked';
    writeFileSync(metadataFile, `${JSON.stringify(doc, null, 2)}\n`);
    const slackBefore = beforeSeed.slack;
    assert.equal(slackBefore.needsReconnect, false);
    const slackCredentialKey = credentialStoreKey(slackBefore.id);
    await vaultStore.delete(slackCredentialKey);
    evidence.connectionStoreSeed.seeded = {
      dropbox: { change: 'credentialExpiresAt=null', record: pickConnection(dropboxRecord) },
      linear: { change: 'status=Reconnect required, needsReconnect=true, credentialState=expired, errorCode=credential_revoked', record: pickConnection(linearRecord) },
      slack: { change: 'memory-vault credential removed before reboot; real reconcileWithVault marks Reconnect required', connectionId: slackBefore.id },
    };

    runtime = createApp(runtimeOptions);
    runtimes.push(runtime);
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    servers.push(server);
    await once(server, 'listening');
    ownerCookie = await nodeSignIn(runtime.app);
    // First connections read triggers the real hydrated-vault reconcile.
    const connectionsBody = await firstList();
    const catalog = await getJsonWithCookie(runtime, '/api/v1/plugins/catalog', ownerCookie);
    const health = await getJsonWithCookie(runtime, '/api/v1/plugins/adapters/status', ownerCookie);
    const installed = await getJsonWithCookie(runtime, '/api/v1/plugins', ownerCookie);
    const byProvider = Object.fromEntries(connectionsBody.connections.map((c) => [c.providerId, c]));
    assert.equal(Object.keys(byProvider).length, 6, 'six connections after reboot');
    assert.ok(catalog.entries.length === 40, 'real 40-entry catalog');
    assert.equal(catalog.asOf, '2026-12-21', 'dated catalog snapshot');
    assert.equal(byProvider.github.status, 'Connected'); assert.equal(byProvider.github.credentialState, 'valid');
    assert.equal(byProvider.gitlab.status, 'Connected · Limited');
    assert.equal(byProvider.gmail.status, 'Connected'); assert.ok(Date.parse(byProvider.gmail.credentialExpiresAt) <= Date.now(), 'gmail real runtime expiry is already past');
    assert.equal(byProvider.slack.status, 'Reconnect required', 'slack real reconcile marks Reconnect required');
    assert.equal(byProvider.slack.errorCode, 'credential_missing');
    assert.equal(byProvider.dropbox.status, 'Connected'); assert.equal(byProvider.dropbox.credentialExpiresAt, null, 'dropbox hydrated with no expiry');
    assert.equal(byProvider.linear.status, 'Reconnect required'); assert.equal(byProvider.linear.errorCode, 'credential_revoked', 'linear hydrated with revocation error code');
    evidence.routeFacts = {
      workspaceId,
      catalog: { count: catalog.entries.length, asOf: catalog.asOf, version: catalog.version ?? null, liveVerified: catalog.entries.filter((e) => e.verification?.liveVerified === true).length, configRequired: catalog.entries.filter((e) => e.verification?.state === 'configuration-required').length },
      connections: Object.fromEntries(connectionsBody.connections.map((c) => [c.providerId, pickConnection(c)])),
      adaptersStatus: 200, installed: 200,
    };

    // Oracle: canonical module over the exact route records at an explicit now.
    const oracleNow = new Date().toISOString();
    const expectedById = {};
    for (const spec of SYNTHETIC) {
      const record = byProvider[spec.id];
      assert.ok(record, `route record for ${spec.id}`);
      const derived = expectedFromCanonical(record, oracleNow);
      assert.equal(derived.canonical, spec.canonical, `${spec.id}: canonical module says ${spec.canonical} (got ${derived.canonical}/${derived.reason})`);
      if (spec.explicitReason) assert.equal(derived.reason, spec.explicitReason, `${spec.id}: canonical reason literal`);
      expectedById[spec.id] = {
        rowState: spec.rowState, canonical: spec.canonical, reason: derived.reason,
        stateLabel: spec.stateLabel, canonicalLabel: spec.canonicalLabel, mustNotBeVerified: spec.mustNotBeVerified,
      };
    }
    assert.equal(expectedById.gmail.reason, 'credential_expired');
    assert.equal(expectedById.slack.reason, 'reconnect_required');
    assert.equal(expectedById.dropbox.reason, 'credential_expiry_missing');
    assert.equal(expectedById.linear.reason, 'credential_revoked');
    evidence.canonicalExpectations = { oracleNow, expectedById, canonicalModule: 'packages/shall-product/src/pluginConnectionState.js derivePluginConnectionState' };

    // Independent core evaluator parity over the same real route payloads.
    const providerIds = new Set(Object.keys(PROVIDER_FLOW_CONFIGS));
    const localIds = new Set(LOCAL_IDS);
    const implementation = { records: {} };
    for (const entry of catalog.entries) {
      implementation.records[entry.id] = {
        kind: localIds.has(entry.id) ? 'local-adapter' : (providerIds.has(entry.id) ? 'oauth-flow' : 'credential-gated'),
      };
    }
    const coreReport = evaluatePluginHealth({
      catalog: catalog.entries, now: oracleNow,
      health, installed, connections: connectionsBody, implementation,
      liveEvidence: { receipts: liveReceiptsFromCatalogSnapshot(catalog.entries) },
    });
    assert.equal(coreReport.summary.liveVerifiedCount, 5, 'core receipt-backed live count stays 5/40');
    const coreByProvider = Object.fromEntries(coreReport.rows.map((r) => [r.id, r]));
    for (const spec of SYNTHETIC) {
      const core = coreByProvider[spec.id];
      assert.equal(core.state, spec.rowState, `${spec.id}: core evaluator row state`);
      assert.equal(core.connectionState?.state, spec.canonical, `${spec.id}: core evaluator canonical state`);
      assert.equal(core.reason, expectedById[spec.id].reason, `${spec.id}: core evaluator reason`);
    }

    // =====================================================================
    // 2. Real Chromium: sign in via loopback IdP, open Health Center.
    // =====================================================================
    const desktopContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    contexts.push(desktopContext);
    await guardContext(desktopContext, 'desktop');
    const page = await desktopContext.newPage();
    trackPage(page, 'desktop');
    await signInBrowser(page, base, OWNER_DISPLAY_NAME);
    await openHealthCenter(page, { expectDiscoverDefault: true });
    const view = await readHealth(page);
    assert.equal(view.rows.length, 40, 'Health Center renders all 40 catalog rows');
    assert.equal(view.title, 'Plugin Health Center');

    const rowById = Object.fromEntries(view.rows.map((r) => [r.id, r]));
    const violations = canonicalViolations(view.rows, expectedById);
    assert.deepEqual(violations, [], 'all six canonical rows match the canonical oracle and never claim Verified');
    for (const spec of SYNTHETIC) {
      const row = rowById[spec.id];
      assert.ok(row, `row ${spec.id} rendered`);
      if (spec.mustNotBeVerified) {
        assert.notEqual(row.state, 'verified', `${spec.id} row is never Verified`);
        assert.notEqual(row.canonicalState, 'verified', `${spec.id} canonical state is never verified`);
        assert.notEqual(row.stateChip, 'Verified', `${spec.id} state chip never says Verified`);
        assert.equal(row.live, 'false', `${spec.id} is not live verified`);
      }
      assert.equal(row.stateChipHasIcon, false, `${spec.id}: state chip is a text label (no icon glyph present)`);
      assert.ok(row.headingText.length > 0 && row.ariaLabelledby === `ph-name-${spec.id}`, `${spec.id}: article aria-labelledby resolves to its heading`);
      assert.equal(row.ariaLabelledby, `ph-name-${spec.id}`);
    }
    assert.equal(rowById.gmail.stateChip, 'Authentication Expired', 'Gmail expired shows the honest Authentication Expired label');
    assert.equal(rowById.slack.stateChip, 'Authentication Expired', 'Slack reauth shows the coarse Authentication Expired row label');
    assert.equal(rowById.slack.canonicalLabel, 'Reauthentication Required', 'Slack reauth adds the precise text label');
    assert.equal(rowById.linear.stateChip, 'Authentication Expired', 'Linear revoked shows the coarse Authentication Expired row label');
    assert.equal(rowById.linear.canonicalLabel, 'Access Revoked', 'Linear revoked adds the precise text label');
    assert.equal(rowById.dropbox.stateChip, 'Unknown', 'Dropbox missing expiry is Unknown, not Verified');
    assert.equal(rowById.dropbox.canonicalLabel, '', 'non-revoked/non-reauth rows do not add a canonical label chip');
    for (const label of ['Authentication Expired', 'Access Revoked', 'Reauthentication Required']) {
      assert.ok(view.rootText.includes(label), `visible text label present: ${label}`);
    }

    // Canonical state + reason attributes: six set rows match the canonical
    // oracle; every other row has no chosen connection -> empty markers.
    const withCanonical = view.rows.filter((r) => r.canonicalState !== '');
    assert.deepEqual(withCanonical.map((r) => r.id).sort(), FLOW_IDS.slice().sort(), 'only the six chosen connections expose canonical state markers');
    for (const row of view.rows) {
      if (FLOW_IDS.includes(row.id)) {
        assert.equal(row.canonicalState, expectedById[row.id].canonical, `${row.id}: data-plugin-health-canonical-state`);
        assert.equal(row.reason, expectedById[row.id].reason, `${row.id}: data-plugin-health-reason`);
      } else {
        assert.equal(row.canonicalState, '', `${row.id}: no canonical state marker without a chosen connection`);
        assert.equal(row.reason, '', `${row.id}: no canonical reason marker without a chosen connection`);
      }
    }
    assert.equal(view.rows[0].wave >= 1 && view.rows.every((r) => Number.isInteger(r.wave) && r.wave >= 1 && r.wave <= 4), true, 'priority wave attributes remain present');

    // Core evaluator vs browser DOM parity. The 7 local-adapter health rows are
    // excluded from this cross-call comparison: the core report uses a second
    // live probe snapshot and a bounded local probe (observed: docker health
    // timed out in the Node probe at 2000 ms while the browser probe answered),
    // which is a probe-timing difference, not a canonical-state difference.
    // The six connection rows (the subject of this audit) are compared above
    // and below against the same route records.
    const mismatches = [];
    for (const row of view.rows) {
      if (localIds.has(row.id)) continue;
      const core = coreByProvider[row.id];
      if (!core) { mismatches.push(`${row.id}:missing_core_row`); continue; }
      if (row.state !== core.state) mismatches.push(`${row.id}:state ${row.state}!=${core.state}`);
      const coreCanonical = core.connectionState?.state ?? '';
      const coreReason = core.connectionState ? core.reason : '';
      if (row.canonicalState !== coreCanonical) mismatches.push(`${row.id}:canonical ${row.canonicalState}!=${coreCanonical}`);
      if (row.reason !== coreReason) mismatches.push(`${row.id}:reason ${row.reason}!=${coreReason}`);
    }
    evidence.coreParity = {
      comparedRows: view.rows.length - localIds.size, mismatches,
      excludedLocalProbeRows: [...localIds].sort(),
      exclusionNote: 'local-adapter health rows depend on a separate live probe; a bounded probe timeout can differ between the Node oracle call and the browser load (docker 2000 ms observed). Connection-state rows are compared with the same route records.',
    };
    assert.deepEqual(mismatches, [], 'all non-local DOM rows agree with the core evaluatePluginHealth report over the same route payloads');

    // =====================================================================
    // 3. 5/40 dated live-verified badges separated from connections.
    // =====================================================================
    const liveRows = view.rows.filter((r) => r.live === 'true');
    const notLiveRows = view.rows.filter((r) => r.live === 'false');
    assert.equal(liveRows.length, 5, 'exactly 5 rows carry the catalog live verification');
    assert.equal(notLiveRows.length, 35, 'exactly 35 rows are not live verified');
    assert.deepEqual(liveRows.map((r) => r.id).sort(), LIVE_IDS.slice().sort(), 'live rows are exactly docker/git/ollama/playwright/sqlite');
    for (const row of liveRows) {
      assert.equal(row.liveText, `Live verified · ${catalog.asOf}`, `${row.id}: live badge is dated with CATALOG_AS_OF`);
      assert.ok(row.liveFactText.includes(catalog.asOf), `${row.id}: live verification fact includes asOf`);
    }
    for (const row of notLiveRows) {
      assert.ok(row.liveText.includes('not live verified'), `${row.id}: honest not-live-verified label`);
    }
    for (const id of FLOW_IDS) {
      assert.equal(rowById[id].live, 'false', `${id}: a connection/account row is never catalog live verified`);
      assert.ok(rowById[id].liveFactText.includes('not live verified'), `${id}: connection row shows the not-live label`);
    }
    assert.ok(view.kpis.some((k) => k.num === '5/40' && k.label.includes('live verified by the catalog snapshot')), '5/40 KPI with catalog snapshot wording');
    assert.ok(view.kpis.some((k) => k.num === '35/40' && k.label.includes('configuration required by the catalog snapshot')), '35/40 KPI with catalog snapshot wording');
    assert.ok(view.countsText.includes('5/40 live verified'), 'counts note shows 5/40 live verified');
    assert.ok(view.countsText.includes('35/40 configuration required'), 'counts note shows 35/40 configuration required');
    assert.ok(view.countsText.includes(`(${catalog.asOf})`), 'counts note is dated with the catalog asOf');
    assert.ok(view.countsText.includes('never increases that count'), 'counts note states connections never increase the snapshot count');
    assert.ok(view.legendText.includes('Verified requires a credential with a valid future expiry'), 'legend explains Verified is separate from live verification');
    assert.ok(view.legendText.includes('missing-expiry'), 'legend names missing-expiry credentials');
    evidence.liveBadges = {
      catalogAsOf: catalog.asOf,
      liveIds: liveRows.map((r) => r.id).sort(),
      liveCount: liveRows.length, notLiveCount: notLiveRows.length,
      liveTextSample: liveRows[0].liveText,
      countsText: view.countsText,
      kpis: view.kpis,
      connectionRowsAllNotLive: FLOW_IDS.every((id) => rowById[id].live === 'false'),
      otherRowsCanonicalEmpty: view.rows.filter((r) => !FLOW_IDS.includes(r.id)).every((r) => r.canonicalState === '' && r.reason === ''),
    };

    // Screenshot + accessibility collection (desktop light).
    await screenshot(page, 'v10-p106-plugin-health-canonical-desktop-light.png');
    const a11yLight = await collectHealthA11y(page);
    assert.equal(a11yLight.missing, false);
    assert.equal(a11yLight.theme, 'light', 'desktop light theme active');
    evidence.accessibility = {
      labelsIcons: {
        rows: view.rows.length,
        stateChips: view.rows.filter((r) => r.stateChip.length > 0).length,
        emptyStateChips: view.rows.filter((r) => r.stateChip.length === 0).map((r) => r.id),
        stateChipIcons: view.rows.filter((r) => r.stateChipHasIcon).length,
        canonicalLabels: view.rows.filter((r) => r.canonicalLabel.length > 0).map((r) => ({ id: r.id, label: r.canonicalLabel })),
        nonColorChannels: ['text state chip', 'precise canonical text label (revoked / reauth)', 'data-plugin-health-canonical-state', 'data-plugin-health-reason', 'row summary sentence'],
        note: 'No state icon glyph is rendered; the state chip text and precise canonical label carry the meaning, so color is not the only carrier.',
      },
      desktopLight: a11yLight,
      desktopDark: null,
      mobile: null,
      rtl: null,
    };
    assert.equal(a11yLight.nameless.length, 0, 'every interactive control in plugin health has an accessible name');
    assert.equal(a11yLight.contrast.failureCount, 0, `light theme contrast failures: ${JSON.stringify(a11yLight.contrast.failures.slice(0, 3))}`);
    assert.deepEqual(a11yLight.overflow.offenders, []);
    assert.equal(a11yLight.overflow.horizontalOverflow, false, 'desktop has no horizontal overflow');
    assert.equal(a11yLight.targets.under24.length, 0, `desktop targets <24px: ${JSON.stringify(a11yLight.targets.under24.slice(0, 3))}`);

    // The real "Authentication Expired" state filter narrows to exactly the
    // three expired-class rows; capture the revoked / reauth text labels.
    await page.locator('[data-plugin-health-action="set-state"][data-plugin-health-state="expired"]').click();
    await page.waitForFunction(() => {
      const rows = [...document.querySelectorAll('article.ph-row[data-plugin-health-id]')];
      return rows.length === 3 && rows.every((el) => el.dataset.pluginHealthState === 'expired');
    }, null, { timeout: 10000 });
    const expiredView = await readHealth(page);
    assert.deepEqual(expiredView.rows.map((r) => r.id).sort(), ['gmail', 'linear', 'slack'], 'state filter expired shows exactly gmail, linear, slack');
    for (const row of expiredView.rows) assert.equal(row.stateChip, 'Authentication Expired', `${row.id}: filtered expired row keeps the honest state text`);
    const expiredById = Object.fromEntries(expiredView.rows.map((r) => [r.id, r]));
    assert.equal(expiredById.linear.canonicalLabel, 'Access Revoked');
    assert.equal(expiredById.slack.canonicalLabel, 'Reauthentication Required');
    assert.equal(expiredById.gmail.canonicalLabel, '');
    assert.deepEqual(expiredView.rows.filter((r) => r.state === 'verified' || r.canonicalState === 'verified' || r.stateChip === 'Verified'), [], 'expired filter shows no Verified row');
    await screenshot(page, 'v10-p106-plugin-health-canonical-desktop-expired-filter.png', { fullPage: true });
    // The app scrolls inside #v3-view, so also capture the bottom of the three
    // filtered rows (Slack Reauthentication Required / Linear Access Revoked).
    await page.evaluate(() => { const v = document.querySelector('#v3-view'); if (v) v.scrollTop = v.scrollHeight; });
    await sleep(150);
    const filterBottomShot = 'v10-p106-plugin-health-canonical-desktop-expired-filter-bottom.png';
    await page.screenshot({ path: join(screenshotDir, filterBottomShot) });
    evidence.screenshots.push(filterBottomShot);
    evidence.expiredFilter = {
      ids: expiredView.rows.map((r) => r.id).sort(),
      rows: Object.fromEntries(expiredView.rows.map((r) => [r.id, { state: r.state, canonicalState: r.canonicalState, reason: r.reason, stateChip: r.stateChip, canonicalLabel: r.canonicalLabel }])),
    };
    await page.locator('[data-plugin-health-action="clear-filters"]').click();
    await page.waitForFunction(() => document.querySelectorAll('article.ph-row[data-plugin-health-id]').length === 40, null, { timeout: 10000 });
    await waitForHealthReady(page);

    // =====================================================================
    // 4. Negative control: lying "Verified" DOM mutation must be caught and
    //    restored; invalid status derives Unknown (never Verified).
    // =====================================================================
    const beforeControlViolations = canonicalViolations(view.rows, expectedById);
    await page.evaluate(() => {
      const el = document.querySelector('article.ph-row[data-plugin-health-id="gmail"]');
      window.__w437ControlOriginal = el.outerHTML;
      el.dataset.pluginHealthState = 'verified';
      el.dataset.pluginHealthCanonicalState = 'verified';
      el.dataset.pluginHealthReason = 'identity_verified';
      const chip = el.querySelector('[data-plugin-health-state-chip]');
      if (chip) chip.textContent = 'Verified';
    });
    const mutatedRows = (await readHealth(page)).rows;
    const afterMutationViolations = canonicalViolations(mutatedRows, expectedById);
    const detected = afterMutationViolations.some((v) => v.includes('gmail') && v.includes('false_verified_claim'))
      && afterMutationViolations.some((v) => v.includes('gmail') && (v.includes('state_mismatch') || v.includes('canonical_state_mismatch') || v.includes('state_label_mismatch')));
    assert.equal(detected, true, 'checker detects the deliberately lying Verified DOM mutation on the expired Gmail row');
    await page.evaluate(() => {
      const el = document.querySelector('article.ph-row[data-plugin-health-id="gmail"]');
      el.outerHTML = window.__w437ControlOriginal;
      delete window.__w437ControlOriginal;
    });
    const restoredRows = (await readHealth(page)).rows;
    const afterRestoreViolations = canonicalViolations(restoredRows, expectedById);
    assert.deepEqual(afterRestoreViolations, [], 'restored DOM has zero canonical violations');
    const invalidStatus = derivePluginConnectionState({
      providerId: 'github', status: 'not-a-real-status', identityVerified: true, credentialPresent: true,
      credentialState: 'valid', credentialExpiresAt: '2027-01-01T00:00:00.000Z',
      requestedScopes: ['read:user'], grantedScopes: ['read:user'], missingScopes: [],
    }, { now: oracleNow });
    assert.equal(invalidStatus.state, 'unknown', 'invalid connection status derives Unknown, never Verified');
    assert.equal(invalidStatus.reason, 'connection_status_unrecognized');
    evidence.negativeControl = {
      domMutation: {
        row: 'gmail', beforeViolations: beforeControlViolations.length,
        afterMutationViolations, detected, restored: true, afterRestoreViolations: afterRestoreViolations.length,
      },
      invalidStatus: { became: invalidStatus.state, reason: invalidStatus.reason },
    };

    // =====================================================================
    // 5. Dark theme contrast (same page, localStorage + reload).
    // =====================================================================
    await page.evaluate(() => localStorage.setItem('shall.v3.theme', 'dark'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForAccount(page, OWNER_DISPLAY_NAME);
    await openHealthCenter(page);
    const darkView = await readHealth(page);
    assert.equal(darkView.theme, 'dark', 'dark theme active after reload');
    assert.equal(darkView.rows.length, 40);
    const a11yDark = await collectHealthA11y(page);
    evidence.accessibility.desktopDark = a11yDark;
    assert.equal(a11yDark.theme, 'dark');
    assert.equal(a11yDark.contrast.failureCount, 0, `dark theme contrast failures: ${JSON.stringify(a11yDark.contrast.failures.slice(0, 3))}`);
    assert.equal(a11yDark.overflow.horizontalOverflow, false, 'dark desktop has no horizontal overflow');
    await screenshot(page, 'v10-p106-plugin-health-canonical-desktop-dark.png');

    // Restore light+en before reusing storage state for mobile.
    await page.evaluate(() => { localStorage.setItem('shall.v3.theme', 'light'); localStorage.removeItem('shall.v3.locale'); });
    const storageState = await desktopContext.storageState();
    await desktopContext.close();

    // =====================================================================
    // 6. Mobile 390x844: overflow, target size, labels, contrast; then RTL.
    // =====================================================================
    const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light', storageState });
    contexts.push(mobileContext);
    await guardContext(mobileContext, 'mobile');
    const mobile = await mobileContext.newPage();
    trackPage(mobile, 'mobile');
    const openMobileHealth = async () => {
      await waitForAccount(mobile, OWNER_DISPLAY_NAME);
      const tab = mobile.locator('[data-plugin-tab="health"]');
      const viewParam = await mobile.evaluate(() => new URLSearchParams(location.search).get('view'));
      if (viewParam === 'plugins') {
        // After a reload at ?view=plugins the Plugins view is restored (it can
        // render asynchronously in RTL); wait for it instead of using the
        // drawer, because the sidebar Plugins entry is a same-route no-op and
        // would leave the drawer open.
        await mobile.waitForSelector('[data-plugin-tab="health"]', { state: 'visible', timeout: 30000 });
      } else {
        await mobile.waitForSelector('#v3-menu', { state: 'visible', timeout: 30000 });
        await mobile.locator('#v3-menu').click();
        await mobile.waitForFunction(() => document.querySelector('#v3-app')?.classList.contains('sidebar-open'), null, { timeout: 15000 });
        await mobile.waitForSelector('[data-sidebar-id="tool:plugins"]', { state: 'visible', timeout: 30000 });
        await mobile.locator('[data-sidebar-id="tool:plugins"]').click();
        await mobile.waitForFunction(() => !document.querySelector('#v3-app')?.classList.contains('sidebar-open'), null, { timeout: 15000 });
        await mobile.waitForSelector('[data-plugin-tab="health"]', { state: 'visible', timeout: 30000 });
      }
      await tab.click();
      await waitForHealthReady(mobile);
    };
    await mobile.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await openMobileHealth();
    const mobileView = await readHealth(mobile);
    assert.equal(mobileView.rows.length, 40, 'mobile renders all 40 rows');
    assert.equal(mobileView.dir, 'ltr');
    const a11yMobile = await collectHealthA11y(mobile);
    evidence.accessibility.mobile = { ...a11yMobile, viewport: { width: 390, height: 844 } };
    assert.equal(a11yMobile.overflow.horizontalOverflow, false, `mobile horizontal overflow offenders: ${JSON.stringify(a11yMobile.overflow.offenders)}`);
    assert.ok(a11yMobile.overflow.rootRect.right <= 391, 'mobile health root fits the viewport');
    assert.equal(a11yMobile.targets.under24.length, 0, `mobile targets <24px: ${JSON.stringify(a11yMobile.targets.under24.slice(0, 5))}`);
    assert.equal(a11yMobile.contrast.failureCount, 0, `mobile contrast failures: ${JSON.stringify(a11yMobile.contrast.failures.slice(0, 3))}`);
    assert.equal(a11yMobile.nameless.length, 0, 'mobile interactive controls are named');
    const mobileViolations = canonicalViolations(mobileView.rows, expectedById);
    assert.deepEqual(mobileViolations, [], 'mobile rows keep the same canonical states/labels');
    await screenshot(mobile, 'v10-p106-plugin-health-canonical-mobile-390.png');

    // Arabic RTL at the same 390px viewport.
    await mobile.evaluate(() => localStorage.setItem('shall.v3.locale', 'ar'));
    await mobile.reload({ waitUntil: 'domcontentloaded' });
    await openMobileHealth();
    const rtlView = await readHealth(mobile);
    assert.equal(rtlView.lang, 'ar', 'Arabic locale active');
    assert.equal(rtlView.dir, 'rtl', 'Arabic document direction is rtl');
    assert.equal(rtlView.rows.length, 40, 'rtl renders all 40 rows');
    const a11yRtl = await collectHealthA11y(mobile);
    evidence.accessibility.rtl = { ...a11yRtl, viewport: { width: 390, height: 844 }, lang: rtlView.lang, dir: rtlView.dir };
    assert.equal(a11yRtl.lang, 'ar'); assert.equal(a11yRtl.dir, 'rtl');
    assert.equal(a11yRtl.overflow.horizontalOverflow, false, `rtl horizontal overflow offenders: ${JSON.stringify(a11yRtl.overflow.offenders)}`);
    assert.ok(a11yRtl.overflow.rootRect.right <= 391, 'rtl health root fits the viewport');
    assert.equal(a11yRtl.targets.under24.length, 0, `rtl targets <24px: ${JSON.stringify(a11yRtl.targets.under24.slice(0, 5))}`);
    assert.equal(a11yRtl.contrast.failureCount, 0, `rtl contrast failures: ${JSON.stringify(a11yRtl.contrast.failures.slice(0, 3))}`);
    const rtlViolations = canonicalViolations(rtlView.rows, expectedById);
    assert.deepEqual(rtlViolations, [], 'rtl rows keep the canonical state attributes and honest labels');
    await screenshot(mobile, 'v10-p106-plugin-health-canonical-mobile-rtl-390.png');
    await mobileContext.close();

    // =====================================================================
    // 7. Errors / external-network proof.
    // =====================================================================
    const apiRoutesSeen = [...new Set(errors.apiResponses.filter((r) => r.status === 200).map((r) => r.path))].sort();
    for (const expectedPath of ['/api/v1/plugins', '/api/v1/plugins/adapters/status', '/api/v1/plugins/catalog', '/api/v1/plugins/connections']) {
      assert.ok(apiRoutesSeen.includes(expectedPath), `browser loaded real route ${expectedPath} (200)`);
    }
    assert.ok(errors.apiResponses.some((r) => r.path === '/api/v1/plugins/connections' && r.status === 200), 'real connections route consumed by the Health Center');
    assert.ok(errors.origins.length >= 1 && errors.origins.every((o) => { const u = new URL(o); return LOOPBACK_HOSTS.has(u.hostname); }), 'all request origins are loopback');
    evidence.apiRoutes200 = apiRoutesSeen;
    assert.deepEqual(errors.consoleErrors, [], 'no console errors');
    assert.deepEqual(errors.pageErrors, [], 'no page errors');
    assert.deepEqual(errors.serverErrors, [], 'no 4xx/5xx responses');
    assert.deepEqual(errors.requestFailures, [], 'no failed requests');
    assert.deepEqual(errors.externalRequests, [], 'no external (non-loopback) network requests');

    // Record DOM summary after all checks (desktop light view was read first).
    evidence.dom = {
      rowCount: view.rows.length,
      stateCounts: view.rows.reduce((acc, r) => { acc[r.state] = (acc[r.state] || 0) + 1; return acc; }, {}),
      syntheticRows: Object.fromEntries(SYNTHETIC.map((s) => {
        const r = rowById[s.id];
        return [s.id, { state: r.state, canonicalState: r.canonicalState, reason: r.reason, stateChip: r.stateChip, canonicalLabel: r.canonicalLabel, live: r.live, liveText: r.liveText, wave: r.wave }];
      })),
      canonicalMarkerRows: withCanonical.map((r) => r.id).sort(),
      checkedAtText: view.updatedText,
    };
    evidence.checks = {
      rows40: view.rows.length === 40,
      expiredNeverVerified: ['gmail', 'slack', 'linear'].every((id) => rowById[id].state === 'expired' && rowById[id].stateChip === 'Authentication Expired'),
      revokedExactLabel: rowById.linear.canonicalState === 'revoked' && rowById.linear.canonicalLabel === 'Access Revoked',
      reauthExactLabel: rowById.slack.canonicalState === 'reauth_required' && rowById.slack.canonicalLabel === 'Reauthentication Required',
      missingExpiryUnknown: rowById.dropbox.state === 'unknown' && rowById.dropbox.canonicalState === 'unknown' && rowById.dropbox.reason === 'credential_expiry_missing',
      canonicalReasonAttrsMatch: FLOW_IDS.every((id) => rowById[id].canonicalState === expectedById[id].canonical && rowById[id].reason === expectedById[id].reason),
      expiredFilterThreeHonestRows: evidence.expiredFilter.ids.join(',') === 'gmail,linear,slack',
      preciseTextLabelsNotColorOnly: view.rows.every((r) => r.stateChip.length > 0) && rowById.linear.canonicalLabel === 'Access Revoked' && rowById.slack.canonicalLabel === 'Reauthentication Required',
      live5of40SeparatedAndDated: liveRows.length === 5 && notLiveRows.length === 35 && liveRows.every((r) => r.liveText.includes(catalog.asOf)) && FLOW_IDS.every((id) => rowById[id].live === 'false'),
      lightContrastAA: a11yLight.contrast.failureCount === 0,
      darkContrastAA: a11yDark.contrast.failureCount === 0,
      mobileNoOverflow: a11yMobile.overflow.horizontalOverflow === false && a11yMobile.overflow.rootRect.right <= 391,
      mobileTargets24: a11yMobile.targets.under24.length === 0,
      rtl390NoOverflow: a11yRtl.dir === 'rtl' && a11yRtl.overflow.horizontalOverflow === false,
      noPageConsoleErrors: errors.consoleErrors.length === 0 && errors.pageErrors.length === 0,
      noServerOrRequestFailures: errors.serverErrors.length === 0 && errors.requestFailures.length === 0,
      noExternalNetwork: errors.externalRequests.length === 0,
      negativeControlDetected: evidence.negativeControl.domMutation.detected === true && evidence.negativeControl.domMutation.afterRestoreViolations === 0,
      invalidStatusUnknown: invalidStatus.state === 'unknown' && invalidStatus.reason === 'connection_status_unrecognized',
      coreEvaluatorParityNonLocalRows: mismatches.length === 0,
    };

    evidence.findings = [
      { id: 'F1', status: 'pass', severity: 'none', title: 'Expired / revoked / reauth-required / missing-expiry rows never render Verified', detail: 'Real Chromium DOM: gmail=Authentication Expired (expired/credential_expired), slack=Authentication Expired + Reauthentication Required (reauth_required/reconnect_required), linear=Authentication Expired + Access Revoked (revoked/credential_revoked), dropbox=Unknown (unknown/credential_expiry_missing).' },
      { id: 'F2', status: 'pass', severity: 'none', title: 'Canonical state + reason attributes present and match the canonical module', detail: 'data-plugin-health-canonical-state and data-plugin-health-reason match derivePluginConnectionState for all six chosen connections; the other 34 rows carry empty markers; all 40 DOM rows match evaluatePluginHealth.' },
      { id: 'F3', status: 'pass', severity: 'none', title: 'Labels not color only', detail: 'All 40 rows carry a text state chip; revoked and reauth add precise text labels; no state glyph is rendered, so text carries the meaning.' },
      { id: 'F4', status: 'pass', severity: 'none', title: '5/40 live-verified catalog snapshot remains separate and dated', detail: `5 live rows exactly ${LIVE_IDS.join(', ')}; 5/40 KPI, 35/40 config required, asOf ${catalog.asOf}; no connection row is live verified.` },
      { id: 'F5', status: 'pass', severity: 'none', title: 'Accessibility checks pass', detail: `Light contrast checked ${a11yLight.contrast.checked} nodes 0 failures; dark checked ${a11yDark.contrast.checked} 0 failures; mobile 390 no overflow, ${a11yMobile.targets.checked} targets (0 <24px, ${a11yMobile.targets.under44Count} <44px advisory); RTL 390 no overflow.` },
      { id: 'F6', status: 'pass', severity: 'none', title: 'No page errors, no failed server responses, no external requests', detail: `console=${errors.consoleErrors.length}, page=${errors.pageErrors.length}, server>=400=${errors.serverErrors.length}, failed=${errors.requestFailures.length}, external=${errors.externalRequests.length}; origins=${errors.origins.join(', ')}.` },
      { id: 'F7', status: 'pass', severity: 'none', title: 'Negative controls detect a false Verified claim and invalid status', detail: 'A DOM-mutation-only false Verified on the expired Gmail row was detected and the DOM restored; invalid status derives unknown/connection_status_unrecognized.' },
    ];

    evidence.ok = true;
    writeEvidence();
    assert.equal(evidence.ok, true);
  } catch (error) {
    evidence.error = String(error && error.stack ? error.stack : error);
    writeEvidence();
    throw error;
  } finally {
    for (const context of contexts) { try { await context.close(); } catch { /* best effort */ } }
    if (browser) { try { await browser.close(); } catch { /* best effort */ } }
    for (const server of servers) { try { await closeServer(server); } catch { /* best effort */ } }
    for (const runtime of runtimes) { try { runtime.db.close(); } catch { /* best effort */ } }
    if (idp && typeof idp.close === 'function') { try { await idp.close(); } catch { /* best effort */ } }
    for (const dir of tempDirs) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
