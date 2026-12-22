// V7 D3 — opt-in live Chromium E2E for the paired-device phone page.
//
// Default runs skip. Run explicitly from the repo root:
//
//   SHALL_V7_MOBILE_E2E=1 \
//   SHALL_V7_MOBILE_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V7_MOBILE_E2E_EVIDENCE=reports/evidence/v7-mobile-transport-live-e2e.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v7-mobile-transport-live-e2e.test.js
//
// Real temp runtime (temp SQLite + temp dataDir + dynamic loopback port) with
// the gated loopback IdP for the OWNER only. The phone is a separate browser
// context at 390x844 with NO owner cookie: it claims the challenge from the
// real /remote/ page, waits for the owner-confirmed pickup, then uses only its
// device bearer credential. No relay/Tailscale/TLS/off-LAN/real phone claimed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_LIVE = process.env.SHALL_V7_MOBILE_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V7_MOBILE_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V7_MOBILE_E2E_EVIDENCE || '';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}

const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live V7 mobile transport E2E: set SHALL_V7_MOBILE_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w243mobile.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w243-mobile-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'V7 Mobile Transport Live E2E Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w243-mobile-owner', email: 'w243-mobile-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w243-owner.png',
});

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

/** Link the loopback IdP subject to the legacy owner account (as w233 does). */
async function linkOwner(runtime, { subject }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w243-mobile-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject,
    idempotencyKey: `w243-mobile-live-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w243-mobile-live-verified-identity' },
  });
}

test('V7 mobile transport live E2E — 390×844 phone page: claim → desktop confirm → paired session → prompt receipt → offline queue → emergency stop → revoke', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w243-mobile-owner@shall.test';
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 'v7-mobile-transport-live-e2e', startedAt, finishedAt: null, ok: false,
    envGated: true, defaultSkipped: true,
    runtime: { mode: 'temp in-memory SQLite + fresh temp data dir + dynamic loopback port', port: null, schedulerStarted: false },
    auth: 'loopback IdP for OWNER only; phone context has no owner cookie',
    device: 'Chromium context 390x844 (isMobile, hasTouch, deviceScaleFactor 2) + owner APIRequestContext',
    checks: {}, screenshots: [], dialogs: [],
    phoneConsoleErrors: [], phonePageErrors: [], phoneErrorResponses: [], ownerErrors: [],
    limits: [
      'Headless Chromium 390x844 viewport emulation only; no physical phone, native WKWebView, iOS Safari, screen reader or real off-LAN test is claimed.',
      'Temp in-memory SQLite + temp dataDir + loopback IdP; data is synthetic fixture data. No production or owner data is involved.',
      'Same-origin loopback HTTP only: no TLS, relay, push provider, Tailscale/WireGuard, public internet exposure or off-LAN verification.',
      'The device credential is kept only in the phone tab\'s sessionStorage (never localStorage, never the URL) and is not written to evidence.',
      'The desktop owner confirm is performed through the real owner-authenticated /api/v1/remote-control/pairings/:id/confirm route from an authenticated APIRequestContext (not by clicking the w233 Settings UI).',
      'Executed commands are settled only by the real owner /api/v1/remote-control/commands/:id/ack route with an explicit receipt (or by the existing emergencyControl host bridge for emergency stop).',
    ],
    expectedErrorResponses: [
      'phone poll GET /api/v1/remote-mobile/commands → 403 credential_revoked after the owner revokes the device (drives the revoked screen)',
      'browser offline period: fetch failures are expected and shown as the Offline banner; queued prompts are not shown as executed',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let runtime = null; let server = null; let browser = null; let idp = null; let tempBase = '';
  let base = ''; let ownerContext = null; let phoneContext = null;
  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v7-mobile-live-'));
    const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
    const port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER_USER], issuer: AUTH_ISSUER,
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

    const clock = { now: Date.now() };
    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    runtime = createApp({
      dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp,
      v7Now: () => clock.now,
      v7MissionTimezone: 'UTC',
    });
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    await linkOwner(runtime, { subject: OWNER_USER.sub });

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    ownerContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    phoneContext = await browser.newContext({
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
      locale: 'en-US', timezoneId: 'Asia/Dubai',
    });

    // --- owner sign-in through the real gated loopback IdP (shared cookie jar) ---
    const startRes = await ownerContext.request.post(`${base}/api/v1/auth/google/start`, { data: { returnTo: '/v3' } });
    assert.equal(startRes.status(), 200, await startRes.text());
    const startBody = await startRes.json();
    assert.ok(startBody.authorizationUrl, 'authorizationUrl');
    const idpRes = await ownerContext.request.get(startBody.authorizationUrl);
    assert.ok(idpRes.status() < 400, `sign-in ended with ${idpRes.status()}`);
    const authStatus = await (await ownerContext.request.get(`${base}/api/v1/auth/status`)).json();
    assert.equal(authStatus.signedIn, true, 'owner context is signed in');
    evidence.checks.ownerSignIn = { signedIn: authStatus.signedIn, testMode: Boolean(authStatus.testMode) };

    const ownerApi = async (path, { method = 'GET', data } = {}) => {
      const res = await ownerContext.request.fetch(`${base}${path}`, {
        method, ...(data === undefined ? {} : { data, headers: { 'content-type': 'application/json' } }),
      });
      const text = await res.text();
      let body = null; try { body = text ? JSON.parse(text) : null; } catch { /* not json */ }
      if (res.status() >= 400) evidence.ownerErrors.push(`${method} ${path} → ${res.status()} ${body?.code ?? ''}`);
      return { status: res.status(), body, text };
    };

    // --- seed read-only view data: one queued prompt + one active Goal ---------
    const ws = runtime.bootstrap.workspaceId;
    let r = await ownerApi('/api/v1/projects', { method: 'POST', data: { name: 'W243 Live Mobile Project', workspaceId: ws } });
    assert.equal(r.status, 201, r.text);
    const projectId = r.body.project.id;
    r = await ownerApi('/api/v1/prompts', { method: 'POST', data: { projectId, promptText: 'Prepare the W243 mobile transport release checklist' } });
    assert.equal(r.status, 201, r.text);
    const seededPromptId = r.body.id;
    r = await ownerApi('/api/v1/goals', { method: 'POST', data: {
      projectId, title: 'Finish the paired-device mobile transport', objective: 'Fixture Goal visible to the paired phone',
      acceptanceCriteria: [{ id: 'crit_live_1', text: 'phone page works at 390x844', weight: 1 }],
    } });
    assert.equal(r.status, 201, r.text);
    const goalId = r.body.goal.id;
    r = await ownerApi(`/api/v1/goals/${encodeURIComponent(goalId)}/activate`, { method: 'POST', data: {} });
    assert.equal(r.status, 200, r.text);

    // --- owner creates the short-lived pairing challenge -----------------------
    r = await ownerApi('/api/v1/remote-control/pairings', { method: 'POST', data: {
      scopes: ['view', 'submit_prompts', 'approve_scoped', 'emergency_stop'], label: 'W243 Live Phone',
    } });
    assert.equal(r.status, 201, r.text);
    const pairing = r.body.pairing;
    assert.ok(pairing.manualCode && pairing.qrPayload);
    assert.equal(pairing.ephemeral.containsPermanentSecret, false, 'QR payload carries no permanent secret');

    // --- phone: public page, no owner cookie -----------------------------------
    const phonePage = await phoneContext.newPage();
    phonePage.on('console', (msg) => { if (msg.type() === 'error') evidence.phoneConsoleErrors.push(msg.text()); });
    phonePage.on('pageerror', (err) => evidence.phonePageErrors.push(err.message));
    phonePage.on('response', (res) => { if (res.status() >= 400) evidence.phoneErrorResponses.push(`${res.status()} ${res.request().method()} ${new URL(res.url()).pathname}`); });
    phonePage.on('dialog', async (dialog) => { evidence.dialogs.push({ type: dialog.type(), message: dialog.message() }); await dialog.accept(); });

    let shotCount = 0;
    const shot = async (name) => {
      shotCount += 1;
      if (!screenshotDir) return null;
      mkdirSync(screenshotDir, { recursive: true });
      await phonePage.screenshot({ path: join(screenshotDir, name) });
      evidence.screenshots.push(name);
      return name;
    };

    await phonePage.goto(`${base}/remote/`, { waitUntil: 'domcontentloaded' });
    await phonePage.waitForSelector('#view-pair', { state: 'visible', timeout: 15000 });
    const phoneCookies = await phoneContext.cookies();
    assert.equal(phoneCookies.filter((c) => c.name === 'shall_web_session').length, 0, 'phone context holds no owner session cookie');
    await phonePage.fill('#pair-code', pairing.manualCode);
    await phonePage.fill('#pair-pairing-id', pairing.pairingId);
    await phonePage.fill('#pair-device-name', 'W243 Live Phone');
    await phonePage.selectOption('#pair-platform', 'ios');
    evidence.checks.pairScreen = await phonePage.evaluate(() => ({
      viewport: { w: window.innerWidth, h: window.innerHeight },
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      hasViewportMeta: Boolean(document.querySelector('meta[name="viewport"]')),
      manifestHref: document.querySelector('link[rel="manifest"]')?.getAttribute('href'),
      scrollWidth: document.documentElement.scrollWidth,
    }));
    assert.ok(evidence.checks.pairScreen.viewport.w <= 390);
    assert.equal(evidence.checks.pairScreen.overflowX, 0, 'no horizontal overflow on the pairing screen');
    await shot('v7-mobile-transport-01-pair.png');

    await phonePage.click('#pair-submit');
    await phonePage.waitForSelector('#view-awaiting', { state: 'visible', timeout: 15000 });
    assert.equal(await phonePage.evaluate(() => Boolean(sessionStorage.getItem('shall.remote.credential'))), false, 'no credential before desktop confirm');
    assert.equal(await phonePage.evaluate(() => Boolean(sessionStorage.getItem('shall.remote.claimToken'))), true, 'ephemeral claim token is held in sessionStorage');
    await shot('v7-mobile-transport-02-awaiting.png');
    evidence.checks.claim = { awaitingVisible: true, credentialBeforeConfirm: false };

    // --- desktop owner confirms the claimed device (real owner route) ----------
    r = await ownerApi(`/api/v1/remote-control/pairings/${encodeURIComponent(pairing.pairingId)}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.pairing.status, 'claimed');
    const claimedDetails = r.body.pairing;
    assert.ok(claimedDetails.deviceFingerprint && claimedDetails.identity?.subject);
    assert.equal(claimedDetails.identity.provider, 'mobile-pairing-challenge');
    r = await ownerApi(`/api/v1/remote-control/pairings/${encodeURIComponent(pairing.pairingId)}/confirm`, {
      method: 'POST',
      data: {
        deviceFingerprint: claimedDetails.deviceFingerprint,
        identitySubject: claimedDetails.identity.subject,
        approvalScopeIds: ['appr-live-w243'],
      },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.pairing.credential, undefined, 'credential is delivered to the phone only');
    assert.equal(r.body.mobileDelivery.mobileClaim, true);
    const credentialId = r.body.pairing.credentialId;
    assert.ok(credentialId);
    evidence.checks.confirm = { mobileClaimDelivered: true, credentialInDesktopResponse: false };

    // --- phone picks up the credential once and enters the paired session ------
    await phonePage.waitForSelector('#view-main', { state: 'visible', timeout: 20000 });
    await phonePage.waitForFunction(() => (document.querySelector('#device-label')?.textContent || '').includes('W243 Live Phone'), null, { timeout: 15000 });
    await phonePage.waitForFunction(() => document.querySelectorAll('#queue-list li').length >= 1
      && (document.querySelector('#queue-list')?.textContent || '').includes('W243 mobile transport release checklist'), null, { timeout: 15000 });
    await phonePage.waitForFunction(() => (document.querySelector('#goal-list')?.textContent || '').includes('Finish the paired-device mobile transport'), null, { timeout: 15000 });
    await phonePage.waitForFunction(() => document.querySelector('#goal-list progress') !== null, null, { timeout: 10000 });
    const pairedView = await phonePage.evaluate(() => ({
      label: document.querySelector('#device-label')?.textContent,
      scopes: [...document.querySelectorAll('#device-scopes .chip')].map((el) => el.textContent),
      queueCount: document.querySelectorAll('#queue-list li').length,
      goalCount: document.querySelectorAll('#goal-list li').length,
      goalProgress: document.querySelector('#goal-list progress')?.value ?? null,
      snapshotRev: document.querySelector('#snapshot-rev')?.textContent || '',
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      storage: {
        localKeys: localStorage.length,
        hasCredential: Boolean(sessionStorage.getItem('shall.remote.credential')),
        hasConnection: Boolean(sessionStorage.getItem('shall.remote.connectionId')),
      },
      href: location.href,
      serviceWorker: null,
    }));
    assert.deepEqual(pairedView.scopes, ['view', 'submit_prompts', 'approve_scoped', 'emergency_stop']);
    assert.equal(pairedView.storage.localKeys, 0, 'phone page uses no localStorage');
    assert.equal(pairedView.storage.hasCredential, true);
    assert.equal(pairedView.href.includes('credential'), false, 'no credential in URL');
    assert.equal(pairedView.overflowX, 0, 'no horizontal overflow on the paired screen');
    assert.ok(pairedView.goalProgress !== null);
    pairedView.serviceWorker = await phonePage.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return 'unsupported';
      const ready = await Promise.race([
        navigator.serviceWorker.ready.then((reg) => Boolean(reg.active)),
        new Promise((res) => setTimeout(() => res(false), 5000)),
      ]);
      return Boolean(ready);
    });
    evidence.checks.paired = pairedView;
    await shot('v7-mobile-transport-03-paired.png');

    // --- submit a prompt; owner acks with a receipt; phone polls to executed ----
    await phonePage.fill('#prompt-input', 'Live E2E prompt from the paired phone — please review the release notes.');
    await phonePage.click('#prompt-send');
    await phonePage.waitForFunction(() => document.querySelectorAll('#chat-list li[data-status="pending_host_receipt"]').length === 1, null, { timeout: 10000 });
    const firstCmdId = await phonePage.getAttribute('#chat-list li[data-status="pending_host_receipt"]', 'data-command-id');
    assert.ok(firstCmdId);
    const pendingView = await phonePage.evaluate((id) => {
      const li = document.querySelector(`#chat-list li[data-command-id="${CSS.escape(id)}"]`);
      return { status: li?.getAttribute('data-status'), text: li?.textContent || '', hasExecutedLabel: /Executed — host receipt/.test(li?.textContent || '') };
    }, firstCmdId);
    assert.equal(pendingView.status, 'pending_host_receipt');
    assert.equal(pendingView.hasExecutedLabel, false);
    await shot('v7-mobile-transport-04-pending.png');

    const devicesRes = await ownerApi('/api/v1/remote-control/devices');
    assert.equal(devicesRes.status, 200, devicesRes.text);
    const device = devicesRes.body.devices.find((d) => d.credentialId === credentialId);
    assert.ok(device && device.deviceId);
    const deviceId = device.deviceId;
    r = await ownerApi(`/api/v1/remote-control/commands/${encodeURIComponent(firstCmdId)}/ack`, {
      method: 'POST', data: { deviceId, outcome: 'executed', receipt: { kind: 'live-e2e-receipt', summary: 'Host confirmed execution in the W243 live fixture' } },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.command.executed, true);
    await phonePage.waitForFunction((id) => document.querySelector(`#chat-list li[data-command-id="${CSS.escape(id)}"]`)?.getAttribute('data-status') === 'executed', firstCmdId, { timeout: 12000 });
    const executedView = await phonePage.evaluate((id) => {
      const li = document.querySelector(`#chat-list li[data-command-id="${CSS.escape(id)}"]`);
      return { status: li?.getAttribute('data-status'), text: li?.textContent || '' };
    }, firstCmdId);
    assert.match(executedView.text, /Executed — host receipt/);
    assert.match(executedView.text, /Host receipt/);
    evidence.checks.promptReceipt = { clientCommandId: firstCmdId, pendingLabelExecuted: false, afterOwnerReceipt: executedView.status, receiptVisible: true };
    await shot('v7-mobile-transport-05-executed.png');

    // --- offline: queued on this device only, never shown as executed ----------
    await phoneContext.setOffline(true);
    await phonePage.waitForSelector('#offline-banner', { state: 'visible', timeout: 10000 });
    await phonePage.fill('#prompt-input', 'Offline queued prompt — should send after reconnect, never look executed offline.');
    await phonePage.click('#prompt-send');
    await phonePage.waitForFunction(() => [...document.querySelectorAll('#chat-list li')].some((li) => (li.textContent || '').includes('Offline queued prompt') && li.getAttribute('data-status') === 'pending_offline'), null, { timeout: 8000 });
    const offlineView = await phonePage.evaluate(() => {
      const li = [...document.querySelectorAll('#chat-list li')].find((el) => (el.textContent || '').includes('Offline queued prompt'));
      return { status: li?.getAttribute('data-status'), text: li?.textContent || '', banner: document.querySelector('#offline-banner')?.textContent || '' };
    });
    assert.equal(offlineView.status, 'pending_offline');
    assert.match(offlineView.text, /Queued on this device — not sent/);
    assert.equal(offlineView.text.includes('Executed — host receipt'), false, 'offline queue is never shown executed');
    evidence.checks.offline = { pendingStatus: offlineView.status, bannerShown: true, shownExecuted: false };
    await phonePage.locator('#chat-list li[data-status="pending_offline"]').scrollIntoViewIfNeeded();
    await phonePage.waitForTimeout(250);
    await shot('v7-mobile-transport-06-offline-pending.png');

    await phoneContext.setOffline(false);
    await phonePage.waitForSelector('#offline-banner', { state: 'hidden', timeout: 10000 });
    const offlineCmdId = await phonePage.evaluate(() => [...document.querySelectorAll('#chat-list li')]
      .find((el) => (el.textContent || '').includes('Offline queued prompt'))?.getAttribute('data-command-id'));
    assert.ok(offlineCmdId);
    await phonePage.waitForFunction((id) => document.querySelector(`#chat-list li[data-command-id="${CSS.escape(id)}"]`)?.getAttribute('data-status') === 'pending_host_receipt', offlineCmdId, { timeout: 15000 });
    // dedupe: the reconnect flush used the original clientCommandId and must not duplicate the message
    const offlineCount = await phonePage.evaluate(() => [...document.querySelectorAll('#chat-list li')].filter((el) => (el.textContent || '').includes('Offline queued prompt')).length);
    assert.equal(offlineCount, 1, 'reconnect flush keeps the original commandId and dedupes');
    r = await ownerApi(`/api/v1/remote-control/commands/${encodeURIComponent(offlineCmdId)}/ack`, {
      method: 'POST', data: { deviceId, outcome: 'executed', receipt: { kind: 'live-e2e-receipt', summary: 'Offline-queued prompt confirmed after reconnect' } },
    });
    assert.equal(r.status, 200, r.text);
    await phonePage.waitForFunction((id) => document.querySelector(`#chat-list li[data-command-id="${CSS.escape(id)}"]`)?.getAttribute('data-status') === 'executed', offlineCmdId, { timeout: 12000 });
    evidence.checks.offlineFlush = { clientCommandId: offlineCmdId, statusAfterReconnect: 'pending_host_receipt', statusAfterOwnerReceipt: 'executed', duplicateMessages: 1 };

    // --- replay/sync refresh button ---------------------------------------------
    await phonePage.click('#refresh-btn');
    await phonePage.waitForFunction(() => (document.querySelector('#session-meta')?.textContent || '').startsWith('Synced'), null, { timeout: 10000 }).catch(() => {});
    const syncMeta = await phonePage.textContent('#session-meta');
    evidence.checks.refresh = { syncMeta };

    // --- emergency stop (account scope) through the dedicated scoped endpoint --
    await phonePage.selectOption('#emergency-type', 'account');
    await phonePage.waitForFunction(() => document.querySelector('#emergency-id')?.disabled === true, null, { timeout: 5000 });
    await phonePage.click('#emergency-submit');
    await phonePage.waitForFunction(() => [...document.querySelectorAll('#chat-list li[data-status="executed"]')].some((el) => (el.textContent || '').includes('Emergency stop · account')), null, { timeout: 12000 });
    const emergencyView = await phonePage.evaluate(() => {
      const li = [...document.querySelectorAll('#chat-list li')].find((el) => (el.textContent || '').includes('Emergency stop · account'));
      return { text: li?.textContent || '', executed: li?.getAttribute('data-status') };
    });
    assert.match(emergencyView.text, /pause_all_authorized_jobs|Host receipt/);
    assert.match(emergencyView.text, /remote wake is not supported/i);
    evidence.checks.emergencyStop = { executedWithHostReceipt: emergencyView.executed === 'executed', dialogAccepted: evidence.dialogs.length >= 1 };
    await shot('v7-mobile-transport-07-emergency-stop.png');

    // --- travel readiness is honest ---------------------------------------------
    await phonePage.click('#travel-btn');
    await phonePage.waitForFunction(() => /Remote wake: not supported/.test(document.querySelector('#travel-out')?.textContent || ''), null, { timeout: 10000 });
    const travelText = await phonePage.textContent('#travel-out');
    assert.match(travelText, /Offline emergency-stop delivery: not guaranteed/);
    assert.match(travelText, /Off-LAN: not verified/);
    evidence.checks.travelReadiness = { honestGuarantees: true, textPreview: travelText.slice(0, 300) };

    // --- owner revoke while connected → phone shows revoked and clears secrets --
    r = await ownerApi(`/api/v1/remote-control/credentials/${encodeURIComponent(credentialId)}/revoke`, { method: 'POST', data: { reason: 'live e2e finished' } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.revocation.revoked, true);
    assert.ok(r.body.revocation.connectionsClosed.length >= 1, 'revoke closed the live phone connection');
    await phonePage.waitForSelector('#view-revoked', { state: 'visible', timeout: 15000 });
    const revokedView = await phonePage.evaluate(() => ({
      title: document.querySelector('#revoked-title')?.textContent,
      text: document.querySelector('#revoked-text')?.textContent,
      credentialInStorage: Boolean(sessionStorage.getItem('shall.remote.credential')),
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    assert.match(revokedView.text, /revoked/i);
    assert.equal(revokedView.credentialInStorage, false, 'revoked credential is removed from the phone tab');
    assert.equal(revokedView.overflowX, 0);
    evidence.checks.revoked = revokedView;
    await shot('v7-mobile-transport-08-revoked.png');

    // --- evidence-derived assertions ---------------------------------------------
    evidence.checks.storageAfterRevoke = await phonePage.evaluate(() => ({
      localKeys: localStorage.length,
      credential: sessionStorage.getItem('shall.remote.credential'),
      claimToken: sessionStorage.getItem('shall.remote.claimToken'),
    }));
    assert.equal(evidence.checks.storageAfterRevoke.localKeys, 0);
    assert.equal(evidence.checks.storageAfterRevoke.credential, null);

    assert.equal(evidence.phonePageErrors.length, 0, `phone page errors: ${evidence.phonePageErrors.join(' | ')}`);
    const unexpectedConsole = evidence.phoneConsoleErrors.filter((line) => !/net::ERR_INTERNET_DISCONNECTED|status of 403|status of 401|ERR_NETWORK_CHANGED/i.test(line));
    evidence.checks.unexpectedPhoneConsoleErrors = unexpectedConsole;
    assert.deepEqual(unexpectedConsole, [], `unexpected phone console errors: ${unexpectedConsole.join(' | ')}`);
    assert.deepEqual(evidence.ownerErrors, [], `unexpected owner errors: ${evidence.ownerErrors.join(' | ')}`);
    const unexpectedResponses = evidence.phoneErrorResponses.filter((line) => !(
      /^403 GET \/api\/v1\/remote-mobile\/commands$/.test(line) || /^401 /.test(line)
    ));
    evidence.checks.unexpectedPhoneErrorResponses = unexpectedResponses;
    assert.deepEqual(unexpectedResponses, [], `unexpected phone HTTP errors: ${unexpectedResponses.join(' | ')}`);

    evidence.ok = true;
    evidence.finishedAt = new Date().toISOString();
    writeEvidence();
  } finally {
    try { await phoneContext?.close(); } catch { /* ignore */ }
    try { await ownerContext?.close(); } catch { /* ignore */ }
    try { await browser?.close(); } catch { /* ignore */ }
    try { await new Promise((res) => server?.close(res)); } catch { /* ignore */ }
    try { runtime?.db?.close(); } catch { /* ignore */ }
    try { await idp?.close?.(); } catch { /* ignore */ }
    try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* ignore */ }
    for (const [key, value] of savedShallEnv) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    if (!evidence.ok) writeEvidence();
  }
});
