// V7 D3 — paired-device mobile transport (real createApp + real auth gate +
// temp SQLite through all migrations + loopback IdP + temp dataDir).
//
// Covers the HTTP mobile channel that w230 deliberately left out: phone claim
// of a short-lived pairing challenge, desktop-owner confirm, one-time phone
// credential pickup (claim-session token, hashed at rest), bearer-only device
// session, scope separation, command dedupe + host receipt, replay/gap resync,
// rate limits, revoke while connected, and no owner-cookie crossover.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { V7_REMOTE_MOBILE_STATE_KEY } from '../src/remoteMobile.js';
import { V7_REMOTE_CONTROL_STATE_KEY } from '../src/v7RemoteRuntime.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const T = (value) => Date.parse(value);
const BASE = T('2026-06-01T00:00:00Z');

async function request(app, method, path, { body, cookie, token, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (token) init.headers.authorization = `Bearer ${token}`;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  return { res, status: res.status, body: json, text, headers: res.headers };
}

function makeRuntime({ dir = null, dbPath = null, clock = { now: BASE }, extra = {} } = {}) {
  const effectiveDir = dir ?? mkdtempSync(join(tmpdir(), 'shall-v7-mobile-'));
  const effectiveDbPath = dbPath ?? join(effectiveDir, 'v7-mobile.db');
  const runtime = createApp({
    dbPath: effectiveDbPath, dataDir: effectiveDir, autoStartScheduler: false,
    v7Now: () => clock.now, ...extra,
  });
  return { runtime, dir: effectiveDir, dbPath: effectiveDbPath, clock };
}

function closeRuntime(ctx, { keepDir = false } = {}) {
  try { ctx.runtime?.db?.close(); } catch { /* already closed */ }
  if (!keepDir) { try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ } }
}

function dbDump(runtime) {
  return runtime.db.prepare('SELECT key, value_json FROM workforce_settings').all()
    .map((row) => `${row.key}\n${row.value_json}`).join('\n');
}

// ---------------------------------------------------------------------------
// Loopback IdP helpers (same shape as v7-remote-wiring.test.js).
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w243test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w243-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43169/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-2431', email: 'w243-owner@example.invalid', email_verified: true,
  name: 'W243 Owner', picture: 'https://example.invalid/w243-owner.png',
});
const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined,
});
async function withAuthEnv(overrides, run) {
  const merged = { ...AUTH_ENV_RESET, ...overrides };
  const saved = {};
  for (const key of Object.keys(merged)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(merged)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}
async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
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
async function signIn(app) {
  const startRes = await request(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, `start failed: ${startRes.text}`);
  const binding = setCookieInfo(startRes.res, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const url = new URL(startRes.body.authorizationUrl);
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `test IdP status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}`, session };
}
async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async () => ({
      verified: true, issuer: ISSUER, subject, verifiedAt: new Date().toISOString(), method: 'w243-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w243-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w243-test-verified-identity' } });
}

// ---------------------------------------------------------------------------
// Mobile transport helpers.
// ---------------------------------------------------------------------------
async function beginPairing(app, { scopes = ['view'], label = 'W243 phone', cookie } = {}) {
  return request(app, 'POST', '/api/v1/remote-control/pairings', { body: { scopes, label }, cookie });
}
async function phoneClaim(app, pairing, { device = { name: 'W243 iPhone', platform: 'ios' }, useQr = false } = {}) {
  const body = useQr ? { qrPayload: pairing.qrPayload, device } : { manualCode: pairing.manualCode, device };
  return request(app, 'POST', '/api/v1/remote-mobile/pairings/claim', { body });
}
async function ownerConfirm(app, pairingId, claim, { cookie, body = {} } = {}) {
  return request(app, 'POST', `/api/v1/remote-control/pairings/${pairingId}/confirm`, {
    cookie,
    body: { deviceFingerprint: claim.deviceFingerprint, identitySubject: claim.identity.subject, ...body },
  });
}
async function collectCredential(app, claimToken) {
  return request(app, 'POST', '/api/v1/remote-mobile/pairings/collect', { token: claimToken, body: {} });
}
/** Full real flow: owner begins → phone claims → owner confirms → phone picks up → phone opens a session. */
async function pairPhone(app, { cookie, scopes = ['view', 'submit_prompts'], label = 'W243 phone',
  device = { name: 'W243 iPhone', platform: 'ios' }, confirmBody = {}, useQr = false } = {}) {
  const created = await beginPairing(app, { scopes, label, cookie });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const pairing = created.body.pairing;
  const claimed = await phoneClaim(app, pairing, { device, useQr });
  assert.equal(claimed.status, 200, JSON.stringify(claimed.body));
  const claim = claimed.body.claim;
  const claimToken = claimed.body.claimSession.token;
  const confirmed = await ownerConfirm(app, pairing.pairingId, claim, { cookie, body: confirmBody });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  const collected = await collectCredential(app, claimToken);
  assert.equal(collected.status, 200, JSON.stringify(collected.body));
  const credential = collected.body.credential;
  const opened = await request(app, 'POST', '/api/v1/remote-mobile/session', { token: credential, body: {} });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  return {
    pairing, claim, claimToken, confirmed: confirmed.body, collected: collected.body,
    credential, credentialId: collected.body.credentialId, deviceId: collected.body.deviceId,
    connectionId: opened.body.connection.connectionId, scopes: collected.body.scopes,
  };
}

// ===========================================================================
// 1. Auth boundary + full end-to-end over real HTTP: owner create → phone
//    claim → desktop confirm → one-time phone pickup → session → prompt →
//    owner receipt → replay/ack → revoke while connected.
// ===========================================================================
test('V7 mobile transport: loopback-IdP owner boundary, phone pairing + one-time pickup, prompt receipt + replay, revoke while connected', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({ SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
      const ctx = makeRuntime({ extra: { authTestIdp: provider } });
      try {
        const { runtime } = ctx;
        const { app } = runtime;
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const owner = await signIn(app);

        // --- public phone shell + status; no owner cookie needed ---------------
        let r = await request(app, 'GET', '/remote/');
        assert.equal(r.status, 200);
        assert.match(r.text, /name="viewport"/);
        assert.match(r.text, /rel="manifest" href="\/remote\/manifest\.webmanifest"/);
        assert.match(r.headers.get('content-security-policy') || '', /default-src 'self'/);
        assert.equal(r.headers.get('cache-control'), 'no-cache');
        r = await request(app, 'GET', '/remote');
        assert.equal(r.status, 302);
        assert.equal(r.headers.get('location'), '/remote/');
        r = await request(app, 'GET', '/remote/app.js');
        assert.equal(r.status, 200);
        assert.match(r.text, /credentials: 'omit'/);
        r = await request(app, 'GET', '/remote/style.css');
        assert.equal(r.status, 200);
        r = await request(app, 'GET', '/remote/manifest.webmanifest');
        assert.equal(r.status, 200);
        assert.equal(r.body.start_url, '/remote/');
        assert.equal(r.body.display, 'standalone');
        assert.equal(r.body.scope, '/remote/');
        r = await request(app, 'GET', '/remote/sw.js');
        assert.equal(r.status, 200);
        assert.match(r.text, /url\.pathname\.startsWith\('\/api\/'\)/);

        r = await request(app, 'GET', '/api/v1/remote-mobile/status');
        assert.equal(r.status, 200);
        assert.equal(r.body.transport.ownerCookieAccepted, false);
        assert.equal(r.body.transport.pairedMobileUsesOwnerCookie, false);
        assert.equal(r.body.transport.tls, false);
        assert.equal(r.body.transport.relay, 'not_configured');
        assert.equal(r.body.transport.pushProvider, 'not_configured');
        assert.equal(r.body.transport.offLanVerified, false);
        assert.equal(r.body.transport.publicInternetExposure, 'not_supported_by_this_slice');
        assert.deepEqual(r.body.scopes, ['view', 'submit_prompts', 'approve_scoped', 'emergency_stop']);
        assert.ok(!r.body.scopes.includes('full_admin'));
        assert.equal(r.body.honesty.remoteWakeSupported, false);
        assert.equal(r.body.honesty.offlineEmergencyStopGuaranteed, false);
        assert.equal(r.headers.get('cache-control'), 'no-store');

        // Owner remote-control routes remain owner-session-only.
        r = await request(app, 'GET', '/api/v1/remote-control/status');
        assert.equal(r.status, 401);
        assert.equal(r.body.code, 'auth/not-signed-in');

        // --- owner creates pairing; phone claims with the manual code ----------
        r = await beginPairing(app, { cookie: owner.cookie, scopes: ['view', 'submit_prompts'], label: 'W243 live phone' });
        assert.equal(r.status, 201, r.text);
        const pairing = r.body.pairing;
        assert.equal(pairing.ephemeral.containsPermanentSecret, false);
        const claimRes = await phoneClaim(app, pairing);
        assert.equal(claimRes.status, 200, claimRes.text);
        const claim = claimRes.body.claim;
        const claimToken = claimRes.body.claimSession.token;
        assert.equal(claim.identity.provider, 'mobile-pairing-challenge');
        assert.equal(claim.identity.subject, `pairing:${pairing.pairingId}`, 'identity is derived server-side from the challenge');
        assert.equal(claim.desktopConfirmationRequired, true);
        assert.ok(claimToken && claimToken.length >= 40, 'claim session token returned once');
        assert.ok(!claimRes.text.includes('"credential"'), 'claim response carries no device credential');
        r = await phoneClaim(app, pairing);
        assert.equal(r.status, 409, 'challenge is single use');
        assert.equal(r.body.code, 'pairing_already_claimed');

        // The claim-session token alone cannot read a session or owner data.
        r = await request(app, 'GET', '/api/v1/remote-mobile/session', { token: claimToken });
        assert.equal(r.status, 401);
        assert.equal(r.body.code, 'credential_invalid');
        r = await request(app, 'GET', '/api/v1/remote-control/status', { token: claimToken });
        assert.equal(r.status, 401, 'claim token is not an owner credential');

        // Owner cookie alone is NEVER accepted on a paired-device route.
        r = await request(app, 'GET', `/api/v1/remote-mobile/session?connectionId=x`, { cookie: owner.cookie });
        assert.equal(r.status, 401);
        assert.equal(r.body.code, 'mobile_credential_required');
        r = await request(app, 'GET', '/api/v1/remote-mobile/status', { cookie: owner.cookie });
        assert.equal(r.status, 200, 'public status ignores the owner cookie');

        // Collect before desktop confirm is an honest "awaiting" (no credential).
        r = await collectCredential(app, claimToken);
        assert.equal(r.status, 200);
        assert.equal(r.body.status, 'awaiting_desktop_confirmation');
        assert.equal(r.body.credential, undefined);
        r = await request(app, 'GET', '/api/v1/remote-mobile/pairings/session', { token: claimToken });
        assert.equal(r.status, 200);
        assert.equal(r.body.status, 'awaiting_desktop_confirmation');

        // --- desktop confirm delivers the one-time credential to the phone -----
        r = await ownerConfirm(app, pairing.pairingId, claim, { cookie: owner.cookie });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.pairing.credential, undefined, 'raw credential is not returned to the desktop when a phone claimed');
        assert.equal(r.body.pairing.credentialId !== undefined, true);
        assert.equal(r.body.mobileDelivery.mobileClaim, true);
        assert.equal(r.body.mobileDelivery.pickup, 'pending_phone_collection');

        r = await request(app, 'GET', '/api/v1/remote-mobile/pairings/session', { token: claimToken });
        assert.equal(r.body.status, 'credential_ready');
        assert.equal(r.text.includes('credential"'), false, 'status never includes the credential');

        r = await collectCredential(app, claimToken);
        assert.equal(r.status, 200, r.text);
        const credential = r.body.credential;
        const credentialId = r.body.credentialId;
        const deviceId = r.body.deviceId;
        assert.ok(typeof credential === 'string' && credential.length >= 40);
        assert.deepEqual(r.body.scopes, ['view', 'submit_prompts']);
        assert.equal(r.body.credentialShownOnce, true);
        r = await collectCredential(app, claimToken);
        assert.equal(r.status, 410, 'credential is delivered exactly once');
        assert.equal(r.body.code, 'pairing_session_used');
        r = await request(app, 'GET', '/api/v1/remote-mobile/pairings/session', { token: claimToken });
        assert.equal(r.body.status, 'collected');

        // Raw secrets never enter durable state; claim token is stored hashed only.
        const dump = dbDump(runtime);
        assert.ok(!dump.includes(credential), 'raw device credential never at rest');
        assert.ok(!dump.includes(claimToken), 'raw claim-session token never at rest');
        assert.ok(!dump.includes(pairing.manualCode), 'manual code never at rest');
        assert.ok(dump.includes(V7_REMOTE_MOBILE_STATE_KEY));
        assert.ok(dump.includes(V7_REMOTE_CONTROL_STATE_KEY));
        assert.ok(/tokenHash/.test(dump));

        // --- phone session: bearer-only; paired credential rejected by owner routes
        r = await request(app, 'POST', '/api/v1/remote-mobile/session', { token: credential, body: {} });
        assert.equal(r.status, 200, r.text);
        const connectionId = r.body.connection.connectionId;
        assert.ok(connectionId);
        assert.equal(r.body.active, true);
        assert.equal(r.body.credential.fullAdminGranted, false);
        assert.ok(!('credentialHash' in r.body.credential));
        r = await request(app, 'GET', `/api/v1/remote-mobile/session?connectionId=${connectionId}`, { token: credential });
        assert.equal(r.status, 200);
        assert.equal(r.body.active, true);
        assert.equal(r.body.connection.connectionId, connectionId);

        // Owner routes reject the device credential as bearer AND as a session cookie.
        for (const [method, path, body] of [
          ['GET', '/api/v1/remote-control/status'], ['GET', '/api/v1/remote-control/devices'],
          ['GET', '/api/v1/remote-control/commands'], ['GET', '/api/v1/remote-control/travel-readiness'],
          ['POST', '/api/v1/remote-control/pairings', { scopes: ['view'] }],
        ]) {
          r = await request(app, method, path, { token: credential, body });
          assert.equal(r.status, 401, `device bearer must not authenticate ${path}`);
          assert.equal(r.body.code, 'auth/not-signed-in');
        }
        r = await request(app, 'GET', '/api/v1/remote-control/status', { cookie: `shall_web_session=${encodeURIComponent(credential)}` });
        assert.equal(r.status, 401, 'device credential is not an owner session cookie');
        r = await request(app, 'GET', '/api/v1/remote-control/devices', { cookie: `shall_web_session=${encodeURIComponent(credential)}` });
        assert.equal(r.status, 401);
        // A device bearer must not be "rescued" by a valid owner cookie in the same request.
        r = await request(app, 'GET', '/api/v1/remote-mobile/session', {
          cookie: owner.cookie, headers: { authorization: ['Bearer', 'not-a-real-device-credential'].join(' ') },
        });
        assert.equal(r.status, 401);
        assert.equal(r.body.code, 'credential_invalid', 'the owner cookie does not authenticate a paired-device route');
        // ...while a valid bearer works regardless of a same-origin cookie being present.
        r = await request(app, 'GET', `/api/v1/remote-mobile/session?connectionId=${connectionId}`, { token: credential, cookie: owner.cookie });
        assert.equal(r.status, 200);
        assert.equal(r.body.active, true);

        // --- safe snapshot: queue/Goals view data, secret-redacted ------------
        const ws = runtime.bootstrap.workspaceId;
        r = await request(app, 'POST', '/api/v1/projects', { cookie: owner.cookie, body: { name: 'W243 mobile project', workspaceId: ws } });
        assert.equal(r.status, 201, r.text);
        const projectId = r.body.project.id;
        // IMM-03 stricter default (IMM-02 residual 4b): a credential-like
        // prompt text is now classified unknown/restricted and DENIED at
        // admission, before any prompt row exists. The old expectation (the
        // prompt was stored, then only redacted in the mobile preview) is gone.
        r = await request(app, 'POST', '/api/v1/prompts', {
          cookie: owner.cookie, body: { projectId, promptText: 'Prepare the release checklist token=ghp_w243mobilefixture0123456789012345' },
        });
        assert.equal(r.status, 403, r.text);
        assert.equal(r.body.code, 'classification_unknown');
        assert.equal(r.body.promptCreated, false, 'policy-denied prompt is not created');
        assert.equal(runtime.db.prepare("SELECT COUNT(*) AS c FROM prompt_runs WHERE prompt_text LIKE '%ghp_w243mobilefixture%'").get().c, 0,
          'the restricted prompt text never reaches prompt_runs');
        // The transport/snapshot wiring is exercised with an allowed
        // representative prompt (same project, owner, queue path).
        r = await request(app, 'POST', '/api/v1/prompts', {
          cookie: owner.cookie, body: { projectId, promptText: 'Prepare the release checklist for the mobile transport sk-w243syntheticabcdef.' },
        });
        assert.equal(r.status, 201, r.text);
        const promptId = r.body.id;
        const goal = runtime.goals.create({
          actorId: runtime.bootstrap.owner.id, workspaceId: ws, projectId,
          title: 'Ship the mobile transport fixture', objective: 'fixture goal',
          acceptanceCriteria: [{ id: 'crit_1', text: 'fixture criterion', weight: 1 }],
          scope: [], exclusions: [], priority: 'high', budget: { limitUsd: 0 },
          modelPolicy: { allowed: ['local-a'], requireLocal: true, maxCostUsdPerRun: 0.25 },
          approvalPolicy: { mode: 'auto', approvers: [], requiredFor: [] },
          checkpoints: [], requiredCredentials: [], maxRounds: 5,
        });
        runtime.goals.activate({ goalId: goal.id, actorId: runtime.bootstrap.owner.id });

        r = await request(app, 'GET', `/api/v1/remote-mobile/snapshot?connectionId=${connectionId}&refresh=1`, { token: credential });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.stale, false);
        assert.ok(r.body.revision >= 1);
        const mobileView = r.body.data.mobileView;
        assert.ok(mobileView && mobileView.queue && mobileView.goals, 'snapshot carries the read-only queue + Goals preview');
        assert.ok(mobileView.queue.counts.queued >= 1);
        assert.ok(mobileView.queue.items.some((item) => item.id === promptId));
        assert.ok(!JSON.stringify(mobileView.queue.items).includes('ghp_w243mobilefixture0123456789012345'), 'prompt preview is secret-redacted');
        assert.ok(!JSON.stringify(mobileView.queue.items).includes('sk-w243syntheticabcdef'), 'snapshot preview redacts the admitted sk- key shape');
        assert.ok(JSON.stringify(mobileView.queue.items).includes('[REDACTED:api_key]'), 'snapshot preview uses the real redaction marker');
        assert.ok(mobileView.goals.items.some((item) => item.id === goal.id && item.state === 'active'));
        assert.equal(typeof mobileView.goals.items.find((item) => item.id === goal.id).progressPercent, 'number');
        assert.equal(mobileView.readOnly, true);

        // --- submit prompt with commandId; dedupe; conflict; host receipt ------
        const promptBody = { connectionId, clientCommandId: 'w243-phone-cmd-1', kind: 'submit_prompt', payload: { prompt: 'Draft the release notes for the mobile transport.' } };
        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', { token: credential, body: promptBody });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.command.status, 'pending');
        assert.equal(r.body.command.executed, false);
        assert.equal(r.body.command.displayStatus, 'pending_host_receipt');
        assert.equal(r.body.command.receipt, null);
        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', { token: credential, body: promptBody });
        assert.equal(r.status, 200);
        assert.equal(r.body.command.duplicate, true, 'same clientCommandId + payload dedupes');
        assert.equal(r.body.command.executed, false);
        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', { token: credential, body: { ...promptBody, payload: { prompt: 'A different prompt with the same id' } } });
        assert.equal(r.status, 409);
        assert.equal(r.body.code, 'client_command_id_conflict');
        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', { token: credential, body: { ...promptBody, clientCommandId: 'nota valid id' } });
        assert.equal(r.status, 400);
        assert.equal(r.body.code, 'command_id_invalid');
        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', { token: credential, body: { ...promptBody, clientCommandId: 'w243-empty', payload: { prompt: '   ' } } });
        assert.equal(r.status, 400);
        assert.equal(r.body.code, 'invalid_prompt');

        r = await request(app, 'GET', `/api/v1/remote-mobile/commands?connectionId=${connectionId}`, { token: credential });
        assert.equal(r.status, 200);
        assert.equal(r.body.count, 1, 'the deduped retry did not create a second command');
        assert.equal(r.body.commands[0].displayStatus, 'pending_host_receipt');
        assert.equal(r.body.commands[0].executed, false);

        r = await request(app, 'GET', `/api/v1/remote-control/commands?deviceId=${deviceId}`, { cookie: owner.cookie });
        assert.equal(r.status, 200);
        assert.equal(r.body.commands.filter((c) => c.clientCommandId === 'w243-phone-cmd-1').length, 1);
        assert.equal(r.body.commands[0].status, 'pending');

        // Owner receipt → executed. Without a receipt the host itself refuses.
        r = await request(app, 'POST', '/api/v1/remote-control/commands/w243-phone-cmd-1/ack', {
          cookie: owner.cookie, body: { deviceId, outcome: 'executed' },
        });
        assert.equal(r.status, 400);
        assert.equal(r.body.code, 'receipt_required');
        r = await request(app, 'POST', '/api/v1/remote-control/commands/w243-phone-cmd-1/ack', {
          cookie: owner.cookie, body: { deviceId, outcome: 'executed', receipt: { kind: 'fixture-receipt', summary: 'release notes queued' } },
        });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.command.status, 'executed');
        assert.equal(r.body.command.executed, true);
        assert.equal(r.body.command.receipt.kind, 'fixture-receipt');

        r = await request(app, 'GET', `/api/v1/remote-mobile/commands?connectionId=${connectionId}&clientCommandId=w243-phone-cmd-1`, { token: credential });
        assert.equal(r.status, 200);
        assert.equal(r.body.command.displayStatus, 'executed');
        assert.equal(r.body.command.executed, true);
        assert.equal(r.body.command.receipt.kind, 'fixture-receipt');

        // --- replay + ack: the settled event is replayed to the phone ----------
        r = await request(app, 'POST', '/api/v1/remote-mobile/sync', { token: credential, body: { connectionId, lastAckSeq: 0 } });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.gap, false);
        assert.equal(r.body.viewAvailable, true);
        assert.ok(r.body.toSeq >= 1);
        const settled = r.body.replayed.find((ev) => ev.type === 'command.settled' && ev.payload.clientCommandId === 'w243-phone-cmd-1');
        assert.ok(settled, 'command.settled replayed');
        assert.equal(settled.payload.executed, true);
        assert.equal(settled.payload.receipt.kind, 'fixture-receipt');
        assert.ok(r.body.snapshot && r.body.snapshot.sequence === r.body.toSeq);
        const seq = r.body.toSeq;
        r = await request(app, 'POST', '/api/v1/remote-mobile/events/ack', { token: credential, body: { connectionId, seq } });
        assert.equal(r.status, 200);
        assert.equal(r.body.advanced, true);
        assert.equal(r.body.acknowledgedSeq, seq);
        r = await request(app, 'POST', '/api/v1/remote-mobile/events/ack', { token: credential, body: { connectionId, seq: seq - 1 } });
        assert.equal(r.body.advanced, false, 'acks are monotonic');
        r = await request(app, 'POST', '/api/v1/remote-mobile/sync', { token: credential, body: { connectionId, lastAckSeq: seq } });
        assert.equal(r.body.replayedCount, 0, 'acknowledged events are not replayed again');

        // --- pending before revoke: never executed, even after the force-close -
        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', { token: credential, body: { connectionId, clientCommandId: 'w243-phone-cmd-2', kind: 'submit_prompt', payload: { prompt: 'Still pending when the device is revoked' } } });
        assert.equal(r.status, 200);
        assert.equal(r.body.command.executed, false);
        r = await request(app, 'GET', `/api/v1/remote-mobile/commands?connectionId=${connectionId}&clientCommandId=w243-phone-cmd-2`, { token: credential });
        assert.equal(r.body.command.displayStatus, 'pending_host_receipt');
        assert.equal(r.body.command.executed, false);

        r = await request(app, 'POST', `/api/v1/remote-control/credentials/${credentialId}/revoke`, { cookie: owner.cookie, body: { reason: 'phone lost' } });
        assert.equal(r.status, 200, r.text);
        assert.ok(r.body.revocation.connectionsClosed.includes(connectionId), 'revoke closes the live phone connection');

        r = await request(app, 'GET', `/api/v1/remote-mobile/session?connectionId=${connectionId}`, { token: credential });
        assert.equal(r.status, 200);
        assert.equal(r.body.active, false);
        assert.equal(r.body.state, 'revoked');
        for (const [method, path, body] of [
          ['POST', '/api/v1/remote-mobile/sync', { connectionId, lastAckSeq: 0 }],
          ['GET', `/api/v1/remote-mobile/snapshot?connectionId=${connectionId}`],
          ['POST', '/api/v1/remote-mobile/commands', { connectionId, clientCommandId: 'w243-after-revoke', kind: 'submit_prompt', payload: { prompt: 'should fail' } }],
          ['POST', '/api/v1/remote-mobile/emergency-stop', { connectionId, clientCommandId: 'w243-emg-after-revoke', scope: { type: 'account' } }],
          ['GET', `/api/v1/remote-mobile/commands?connectionId=${connectionId}`],
          ['GET', `/api/v1/remote-mobile/travel-readiness?connectionId=${connectionId}`],
          ['POST', '/api/v1/remote-mobile/session', {}],
        ]) {
          r = await request(app, method, path, { token: credential, body });
          assert.equal(r.status, 403, `${method} ${path} after revoke`);
          assert.equal(r.body.code, 'credential_revoked');
        }
        r = await request(app, 'POST', `/api/v1/remote-control/credentials/${credentialId}/revoke`, { cookie: owner.cookie, body: {} });
        assert.equal(r.status, 200);
        assert.equal(r.body.revocation.alreadyRevoked, true, 'revoke is idempotent');

        // The pending command stayed pending; it was never shown or recorded executed.
        r = await request(app, 'GET', `/api/v1/remote-control/commands?deviceId=${deviceId}`, { cookie: owner.cookie });
        const pending = r.body.commands.find((c) => c.clientCommandId === 'w243-phone-cmd-2');
        assert.equal(pending.status, 'pending');
        assert.equal(pending.executed, false);
        assert.equal(pending.receipt, null);

        // Audit and API responses never contain raw device secrets.
        r = await request(app, 'GET', '/api/v1/remote-control/audit?limit=2000', { cookie: owner.cookie });
        assert.equal(r.status, 200);
        assert.ok(!r.text.includes(credential));
        assert.ok(!r.text.includes(claimToken));
        assert.ok(!r.text.includes(pairing.manualCode));
        assert.ok(!dbDump(runtime).includes(credential));
      } finally {
        closeRuntime(ctx);
      }
    });
  } finally {
    await provider.close?.();
  }
});

// ===========================================================================
// 2. Scope separation + approvals + emergency stop (legacy single-owner mode).
// ===========================================================================
test('V7 mobile transport: exact scopes, scoped approval decisions, emergency stop via existing emergencyControl', async () => {
  const ctx = makeRuntime();
  try {
    const { runtime } = ctx;
    const { app } = runtime;
    const ws = runtime.bootstrap.workspaceId;

    // --- view-only: may read snapshot; cannot submit or stop -----------------
    let phone = await pairPhone(app, { scopes: ['view'], label: 'View only' });
    let r = await request(app, 'GET', `/api/v1/remote-mobile/snapshot?connectionId=${phone.connectionId}`, { token: phone.credential });
    assert.equal(r.status, 200);
    r = await request(app, 'POST', '/api/v1/remote-mobile/commands', { token: phone.credential, body: { connectionId: phone.connectionId, clientCommandId: 'view-submit', kind: 'submit_prompt', payload: { prompt: 'not allowed' } } });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'scope_denied');
    assert.equal(r.body.details.requiredScope, 'submit_prompts');
    r = await request(app, 'POST', '/api/v1/remote-mobile/emergency-stop', { token: phone.credential, body: { connectionId: phone.connectionId, clientCommandId: 'view-stop', scope: { type: 'account' } } });
    assert.equal(r.status, 403);
    assert.equal(r.body.details.requiredScope, 'emergency_stop');

    // --- submit-only: may submit; gets no view data --------------------------
    phone = await pairPhone(app, { scopes: ['submit_prompts'], label: 'Submit only' });
    r = await request(app, 'GET', `/api/v1/remote-mobile/snapshot?connectionId=${phone.connectionId}`, { token: phone.credential });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'scope_denied');
    assert.equal(r.body.details.requiredScope, 'view');
    r = await request(app, 'POST', '/api/v1/remote-mobile/sync', { token: phone.credential, body: { connectionId: phone.connectionId, lastAckSeq: 0 } });
    assert.equal(r.status, 200);
    assert.equal(r.body.viewAvailable, false);
    assert.equal(r.body.snapshot, null);
    assert.deepEqual(r.body.replayed, []);
    r = await request(app, 'GET', `/api/v1/remote-mobile/travel-readiness?connectionId=${phone.connectionId}`, { token: phone.credential });
    assert.equal(r.status, 403);
    r = await request(app, 'POST', '/api/v1/remote-mobile/commands', { token: phone.credential, body: { connectionId: phone.connectionId, clientCommandId: 'submit-only-1', kind: 'submit_prompt', payload: { prompt: 'Allowed prompt from a submit-only credential' } } });
    assert.equal(r.status, 200);
    assert.equal(r.body.command.executed, false);

    // --- approve_scoped: only explicitly granted approval scopes -------------
    phone = await pairPhone(app, {
      scopes: ['view', 'approve_scoped'], label: 'Approval phone',
      confirmBody: { approvalScopeIds: ['appr-scope-w243'] },
    });
    assert.deepEqual(phone.collected.approvalScopeIds, ['appr-scope-w243']);
    r = await request(app, 'POST', '/api/v1/remote-mobile/commands', { token: phone.credential, body: { connectionId: phone.connectionId, clientCommandId: 'appr-ok', kind: 'approve_scoped', payload: { approvalId: 'appr-w243-1', scopeId: 'appr-scope-w243', risk: 'low' } } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.command.status, 'pending');
    assert.equal(r.body.command.executed, false);
    r = await request(app, 'POST', '/api/v1/remote-mobile/commands', { token: phone.credential, body: { connectionId: phone.connectionId, clientCommandId: 'appr-wrong-scope', kind: 'approve_scoped', payload: { approvalId: 'appr-w243-2', scopeId: 'not-granted', risk: 'low' } } });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'approval_out_of_scope');
    r = await request(app, 'POST', '/api/v1/remote-mobile/commands', { token: phone.credential, body: { connectionId: phone.connectionId, clientCommandId: 'appr-no-id', kind: 'approve_scoped', payload: { scopeId: 'appr-scope-w243', risk: 'low' } } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'approval_invalid');
    // A high-impact approval needs a fresh stronger confirmation. The phone has no
    // ticket-minting route, so the core refuses it fail-closed.
    r = await request(app, 'POST', '/api/v1/remote-mobile/commands', { token: phone.credential, body: { connectionId: phone.connectionId, clientCommandId: 'appr-high', kind: 'approve_scoped', payload: { approvalId: 'appr-w243-3', scopeId: 'appr-scope-w243', highImpact: true } } });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'strong_confirmation_required');

    // --- emergency_stop: mapped to the existing host service, receipt-backed -
    phone = await pairPhone(app, { scopes: ['view', 'emergency_stop'], label: 'Emergency phone' });
    r = await request(app, 'POST', '/api/v1/remote-mobile/commands', { token: phone.credential, body: { connectionId: phone.connectionId, clientCommandId: 'emg-wrong-route', kind: 'emergency_stop', payload: { scope: { type: 'account' } } } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'command_kind_invalid', 'emergency_stop uses its dedicated scoped endpoint');
    r = await request(app, 'POST', '/api/v1/remote-mobile/emergency-stop', { token: phone.credential, body: { connectionId: phone.connectionId, clientCommandId: 'emg-ws-w243', scope: { type: 'workspace', id: ws } } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.command.status, 'executed');
    assert.equal(r.body.command.executed, true);
    assert.equal(r.body.command.receipt.source, 'existing_emergency_control');
    assert.equal(r.body.command.receipt.control, 'pause_workspace');
    assert.equal(r.body.command.receipt.persistedBeforeSignals, true);
    assert.equal(r.body.command.receipt.noProcessKill, true);
    assert.equal(r.body.command.emergency.executed, true);
    assert.equal(r.body.command.emergency.remoteWakeSupported, false);
    assert.equal(r.body.command.emergency.offlineEmergencyStopGuaranteed, false);
    assert.ok(r.body.honesty.statement.includes('reachable, awake desktop host'));
    const stop = runtime.db.prepare('SELECT * FROM emergency_stops WHERE id = ?').get(r.body.command.receipt.stopId);
    assert.ok(stop, 'existing emergency_stops row persisted');
    assert.equal(stop.control, 'pause_workspace');
    assert.equal(stop.scope_type, 'workspace');
    assert.equal(stop.scope_id, ws);

    // Scope was validated: an invalid scope never reaches the host service.
    r = await request(app, 'POST', '/api/v1/remote-mobile/emergency-stop', { token: phone.credential, body: { connectionId: phone.connectionId, clientCommandId: 'emg-bad-scope', scope: { type: 'workspace' } } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'emergency_scope_invalid');

    // A credential without emergency_stop cannot use the endpoint: no stop row.
    const viewOnly = await pairPhone(app, { scopes: ['view'], label: 'No stop scope' });
    const before = runtime.db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c;
    r = await request(app, 'POST', '/api/v1/remote-mobile/emergency-stop', { token: viewOnly.credential, body: { connectionId: viewOnly.connectionId, clientCommandId: 'emg-denied-w243', scope: { type: 'workspace', id: ws } } });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'scope_denied');
    assert.equal(r.body.details.requiredScope, 'emergency_stop');
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c, before, 'denied stop writes nothing');

    // Full Admin is never grantable through the new phone claim path either.
    r = await request(app, 'POST', '/api/v1/remote-control/pairings', { body: { scopes: ['full_admin'] } });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'scope_not_grantable');
  } finally {
    closeRuntime(ctx);
  }
});

// ===========================================================================
// 3. Rate limits, replay gap → snapshot resync, connection ownership, restart,
//    expiry and lost one-time delivery.
// ===========================================================================
test('V7 mobile transport: rate limit + dedupe exemption, gap resync, cross-device connection isolation, restart and expiry', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v7-mobile-restart-'));
  const dbPath = join(dir, 'mobile.db');
  const clock = { now: BASE };
  const extra = {
    v7RemoteConfig: { commandsPerWindow: 2, commandWindowMs: 60_000, eventBufferSize: 2, manualMaxAttempts: 2 },
  };
  let ctx = makeRuntime({ dir, dbPath, clock, extra });
  try {
    let { runtime } = ctx;
    let app = runtime.app;

    // --- rate limit: 2 commands / window; duplicate is exempt; emergency exempt
    let phone = await pairPhone(app, { scopes: ['view', 'submit_prompts', 'emergency_stop'], label: 'Rate limited phone' });
    for (const id of ['rl-w243-1', 'rl-w243-2']) {
      const rr = await request(app, 'POST', '/api/v1/remote-mobile/commands', { token: phone.credential, body: { connectionId: phone.connectionId, clientCommandId: id, kind: 'submit_prompt', payload: { prompt: 'prompt ' + id } } });
      assert.equal(rr.status, 200, rr.text);
    }
    let r = await request(app, 'POST', '/api/v1/remote-mobile/commands', { token: phone.credential, body: { connectionId: phone.connectionId, clientCommandId: 'rl-w243-3', kind: 'submit_prompt', payload: { prompt: 'third command is over the limit' } } });
    assert.equal(r.status, 429);
    assert.equal(r.body.code, 'rate_limited');
    assert.equal(r.body.details.bucket, 'command');
    assert.equal(r.body.details.limit, 2);
    assert.ok(Number(r.headers.get('retry-after')) >= 1, 'Retry-After header is set');
    r = await request(app, 'POST', '/api/v1/remote-mobile/commands', { token: phone.credential, body: { connectionId: phone.connectionId, clientCommandId: 'rl-w243-2', kind: 'submit_prompt', payload: { prompt: 'prompt rl-w243-2' } } });
    assert.equal(r.status, 200, 'dedupe is checked before the rate limiter');
    assert.equal(r.body.command.duplicate, true);
    r = await request(app, 'POST', '/api/v1/remote-mobile/emergency-stop', { token: phone.credential, body: { connectionId: phone.connectionId, clientCommandId: 'rl-w243-emg', scope: { type: 'account' } } });
    assert.equal(r.status, 200, 'emergency stop is exempt from the ordinary command limiter');
    assert.equal(r.body.command.executed, true, 'account emergency stop authorised for the instance owner');

    // --- gap: buffer holds 2 events, 3 published → gap → snapshot resync -----
    const seqBefore = runtime.v7RemoteRuntime.service.stats().latestSeq;
    for (let n = 1; n <= 3; n += 1) {
      r = await request(app, 'POST', '/api/v1/remote-control/events', { body: { type: 'progress', payload: { n, note: 'Bearer secret-should-be-redacted' } } });
      assert.equal(r.status, 201, r.text);
    }
    const afterPublish = seqBefore + 3;
    r = await request(app, 'POST', '/api/v1/remote-mobile/sync', { token: phone.credential, body: { connectionId: phone.connectionId, lastAckSeq: 0 } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.gap, true);
    assert.equal(r.body.resyncRequired, true);
    assert.deepEqual(r.body.replayed, [], 'missed events are never silently skipped');
    assert.ok(r.body.snapshot, 'a gap always supplies the fresh snapshot');
    assert.equal(r.body.latestSeq, afterPublish);
    // ack the fresh snapshot sequence; the next event replays contiguously.
    r = await request(app, 'POST', '/api/v1/remote-mobile/events/ack', { token: phone.credential, body: { connectionId: phone.connectionId, seq: afterPublish } });
    assert.equal(r.status, 200);
    r = await request(app, 'POST', '/api/v1/remote-control/events', { body: { type: 'progress', payload: { n: 4 } } });
    assert.equal(r.status, 201);
    r = await request(app, 'POST', '/api/v1/remote-mobile/sync', { token: phone.credential, body: { connectionId: phone.connectionId, lastAckSeq: afterPublish } });
    assert.equal(r.body.gap, false);
    assert.equal(r.body.replayedCount, 1);
    assert.equal(r.body.replayed[0].seq, afterPublish + 1);
    assert.ok(!JSON.stringify(r.body.replayed).includes('secret-should-be-redacted'), 'event payload secrets are redacted');
    r = await request(app, 'POST', '/api/v1/remote-mobile/sync', { token: phone.credential, body: { connectionId: phone.connectionId, lastAckSeq: 999 } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'sequence_invalid');

    // --- cross-device connection isolation -----------------------------------
    const other = await pairPhone(app, { scopes: ['view', 'submit_prompts'], label: 'Other device', device: { name: 'Other phone', platform: 'android' } });
    assert.notEqual(other.connectionId, phone.connectionId);
    for (const [method, path, body] of [
      ['POST', '/api/v1/remote-mobile/sync', { connectionId: phone.connectionId, lastAckSeq: 0 }],
      ['GET', `/api/v1/remote-mobile/snapshot?connectionId=${phone.connectionId}`],
      ['POST', '/api/v1/remote-mobile/commands', { connectionId: phone.connectionId, clientCommandId: 'cross-device', kind: 'submit_prompt', payload: { prompt: 'not mine' } }],
      ['POST', '/api/v1/remote-mobile/emergency-stop', { connectionId: phone.connectionId, clientCommandId: 'cross-device-emg', scope: { type: 'account' } }],
      ['GET', `/api/v1/remote-mobile/commands?connectionId=${phone.connectionId}`],
      ['POST', '/api/v1/remote-mobile/events/ack', { connectionId: phone.connectionId, seq: 0 }],
    ]) {
      r = await request(app, method, path, { token: other.credential, body });
      assert.equal(r.status, 404, `${method} ${path} must not address another device's connection`);
      assert.equal(r.body.code, 'connection_not_found');
    }
    r = await request(app, 'GET', '/api/v1/remote-mobile/snapshot', { token: other.credential });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'connection_id_required');

    // --- restart: claim-session state + runtime state survive on disk --------
    const p1 = (await beginPairing(app, { scopes: ['view', 'submit_prompts'], label: 'Restart phone' })).body.pairing;
    let cr = await phoneClaim(app, p1);
    assert.equal(cr.status, 200, cr.text);
    const pendingClaim = cr.body.claim;
    const pendingToken = cr.body.claimSession.token;
    try { runtime.db.close(); } catch { /* ignore */ }
    ctx = makeRuntime({ dir, dbPath, clock, extra });
    runtime = ctx.runtime; app = runtime.app;
    assert.equal(runtime.v7RemoteRuntime.unavailable, null, 'runtime journal replay succeeds');
    assert.equal(runtime.v7RemoteMobile.unavailable, null, 'mobile sidecar state reloads');
    r = await request(app, 'GET', '/api/v1/remote-mobile/pairings/session', { token: pendingToken });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.status, 'awaiting_desktop_confirmation', 'claim session survives a restart while awaiting desktop confirm');
    r = await ownerConfirm(app, p1.pairingId, pendingClaim, {});
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.mobileDelivery.mobileClaim, true);
    r = await collectCredential(app, pendingToken);
    assert.equal(r.status, 200, r.text);
    const restartCredential = r.body.credential;
    r = await request(app, 'POST', '/api/v1/remote-mobile/session', { token: restartCredential, body: {} });
    assert.equal(r.status, 200, r.text);
    assert.ok(r.body.connection.connectionId);
    // previously paired device credentials still work after replay (credentials map rebuilt)
    r = await request(app, 'GET', `/api/v1/remote-mobile/session?connectionId=${phone.connectionId}`, { token: phone.credential });
    assert.equal(r.status, 200);
    assert.equal(r.body.active, true);
    assert.equal(restartCredential === phone.credential, false);

    // --- confirm-then-restart-before-pickup loses the one-time delivery ------
    const p2 = (await beginPairing(app, { scopes: ['view'], label: 'Lost delivery phone' })).body.pairing;
    cr = await phoneClaim(app, p2);
    assert.equal(cr.status, 200);
    const lostClaim = cr.body.claim; const lostToken = cr.body.claimSession.token;
    r = await ownerConfirm(app, p2.pairingId, lostClaim, {});
    assert.equal(r.status, 200);
    assert.equal(r.body.mobileDelivery.mobileClaim, true);
    try { runtime.db.close(); } catch { /* ignore */ }
    ctx = makeRuntime({ dir, dbPath, clock, extra });
    runtime = ctx.runtime; app = runtime.app;
    r = await collectCredential(app, lostToken);
    assert.equal(r.status, 410);
    assert.equal(r.body.code, 'pairing_delivery_lost', 'a host restart between confirm and pickup fails closed, never reissues');

    // --- claim-session expiry -------------------------------------------------
    const p3 = (await beginPairing(app, { scopes: ['view'], label: 'Expiring phone' })).body.pairing;
    cr = await phoneClaim(app, p3);
    const expiringToken = cr.body.claimSession.token;
    clock.now += 16 * 60 * 1000;
    r = await request(app, 'GET', '/api/v1/remote-mobile/pairings/session', { token: expiringToken });
    assert.equal(r.status, 200);
    assert.equal(r.body.status, 'expired');
    r = await collectCredential(app, expiringToken);
    assert.equal(r.status, 410);
    assert.equal(r.body.code, 'pairing_session_expired');
    r = await request(app, 'POST', '/api/v1/remote-mobile/pairings/collect', { token: 'unknown-token-w243', body: {} });
    assert.equal(r.status, 404);
    assert.equal(r.body.code, 'pairing_session_not_found');
    r = await request(app, 'POST', '/api/v1/remote-mobile/pairings/collect', { body: {} });
    assert.equal(r.status, 401);
    assert.equal(r.body.code, 'pairing_session_token_required');
  } finally {
    closeRuntime(ctx);
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

// ===========================================================================
// 4. Manual-code lock + claim rate limit + public page/PWA contract + secret
//    redaction in state/audit/snapshot; no localStorage usage.
// ===========================================================================
test('V7 mobile transport: manual claim lock/rate limit, page+PWA static contract, redaction of stored prompts/audit/snapshot', async () => {
  const ctx = makeRuntime({ extra: { v7RemoteConfig: { manualMaxAttempts: 2, pairingClaimsPerWindow: 50 } } });
  try {
    const { runtime } = ctx;
    const { app } = runtime;

    // --- manual brute force: hinted challenge locks, per-challenge ------------
    let r = await beginPairing(app, { scopes: ['view'], label: 'Lock test' });
    const lockedPairing = r.body.pairing;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      r = await request(app, 'POST', '/api/v1/remote-mobile/pairings/claim', {
        body: { manualCode: 'ZZZZ-ZZZZ', pairingId: lockedPairing.pairingId, device: { name: 'Guesser', platform: 'other' } },
      });
      assert.equal(r.status, attempt === 1 ? 400 : 423, r.text);
      assert.equal(r.body.code, attempt === 1 ? 'pairing_code_invalid' : 'pairing_locked');
    }
    r = await request(app, 'POST', '/api/v1/remote-mobile/pairings/claim', {
      body: { qrPayload: lockedPairing.qrPayload, device: { name: 'Guesser', platform: 'other' } },
    });
    assert.equal(r.status, 423);
    assert.equal(r.body.code, 'pairing_locked', 'the correct QR no longer works once the challenge is locked');

    // --- page + PWA static contract ------------------------------------------
    r = await request(app, 'GET', '/remote/');
    assert.equal(r.status, 200);
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(r.text), 'no inline <script> under CSP script-src self');
    assert.match(r.text, /id="pair-code"/);
    assert.match(r.text, /id="prompt-input"/);
    assert.match(r.text, /id="emergency-type"/);
    assert.match(r.text, /id="refresh-btn"/);
    assert.match(r.text, /id="logout-btn"/);
    assert.match(r.headers.get('content-security-policy') || '', /script-src 'self'/);
    assert.match(r.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
    r = await request(app, 'GET', '/remote/app.js');
    const pageJs = r.text;
    assert.match(pageJs, /credentials: 'omit'/);
    assert.ok(!/localStorage\s*(\.|\[)/.test(pageJs), 'device credential/prompt outbox never use localStorage');
    assert.ok(!/innerHTML/.test(pageJs), 'server data rendered with textContent only');
    assert.ok(!/eval\(/.test(pageJs));
    assert.match(pageJs, /pending_offline/);
    assert.match(pageJs, /not_confirmed/);
    assert.match(pageJs, /sessionStorage/);
    assert.match(pageJs, /serviceWorker\.register\('\/remote\/sw\.js'/);
    r = await request(app, 'GET', '/remote/manifest.webmanifest');
    assert.equal(r.body.start_url, '/remote/');
    assert.equal(r.body.scope, '/remote/');
    assert.equal(r.body.display, 'standalone');
    assert.equal(r.body.short_name, 'Vanthor Remote');
    assert.ok(r.body.icons.length >= 2 && r.body.icons.every((i) => i.src.startsWith('/assets/vanthor/')));
    r = await request(app, 'GET', '/remote/sw.js');
    assert.match(r.text, /if \(url\.pathname\.startsWith\('\/api\/'\)\) return;/);
    assert.match(r.text, /caches\.match\('\/remote\/'\)/);
    assert.ok(!/json\(\)/.test(r.text), 'service worker never caches API JSON');

    // --- redaction: prompts with secret shapes never stored raw ---------------
    const phone = await pairPhone(app, { scopes: ['view', 'submit_prompts'], label: 'Redaction phone' });
    const secretOne = 'ghp_w243redactionfixture012345678901';
    const secretTwo = 'Bearer abcdefghijklmnopqrstuvwxyz123456';
    const secretThree = 'hunter2-w243-password';
    r = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
      token: phone.credential,
      body: {
        connectionId: phone.connectionId, clientCommandId: 'w243-redact-1', kind: 'submit_prompt',
        payload: { prompt: `deploy password=${secretThree} token=${secretOne} Authorization: ${secretTwo}` },
      },
    });
    assert.equal(r.status, 200, r.text);
    assert.ok(!r.text.includes(secretOne), 'response payload is redacted');
    assert.ok(!r.text.includes(secretTwo));
    assert.ok(!r.text.includes(secretThree));
    const dump = dbDump(runtime);
    assert.ok(!dump.includes(secretOne), 'stored command payload is redacted');
    assert.ok(!dump.includes(secretTwo));
    assert.ok(!dump.includes(secretThree));
    assert.ok(!dump.includes(phone.credential), 'credential never at rest');
    r = await request(app, 'GET', '/api/v1/remote-control/audit?limit=2000');
    assert.equal(r.status, 200);
    assert.ok(!r.text.includes(secretOne) && !r.text.includes(secretTwo) && !r.text.includes(secretThree));
    assert.ok(r.body.entries.some((entry) => entry.action === 'command_accepted'));

    // snapshot prompt preview is redacted and truncated (safe read-only view)
    const project = runtime.db.prepare('SELECT id FROM projects LIMIT 1').get();
    let projectId = project?.id;
    if (!projectId) {
      r = await request(app, 'POST', '/api/v1/projects', { body: { name: 'Redaction project', workspaceId: runtime.bootstrap.workspaceId } });
      projectId = r.body.project.id;
    }
    // IMM-03 stricter default (IMM-02 residual 4b): the credential-like
    // prompt text is denied at admission with classification_unknown and NO
    // prompt row is stored — a stronger invariant than later preview redaction.
    r = await request(app, 'POST', '/api/v1/prompts', { body: { projectId, promptText: `Queue item with password=${secretThree} and token=${secretOne}` } });
    assert.equal(r.status, 403, r.text);
    assert.equal(r.body.code, 'classification_unknown');
    assert.equal(r.body.promptCreated, false);
    assert.equal(runtime.db.prepare("SELECT COUNT(*) AS c FROM prompt_runs WHERE prompt_text LIKE ?").get(`%${secretOne}%`).c, 0,
      'the restricted prompt is never persisted (redaction is not silently relied on as the first boundary)');
    // Snapshot preview coverage with an allowed representative prompt. An
    // `sk-` key SHAPE is not caught by the policy classifier (no restricted
    // keyword) so it is admitted, and the snapshot preview's own redaction
    // must still replace it — the redaction assertion stays meaningful.
    const allowedPreviewKey = 'sk-w243syntheticabcdef';
    r = await request(app, 'POST', '/api/v1/prompts', { body: { projectId, promptText: `Queue item safe preview ${allowedPreviewKey} for the redacted mobile snapshot.` } });
    assert.equal(r.status, 201, r.text);
    r = await request(app, 'GET', `/api/v1/remote-mobile/snapshot?connectionId=${phone.connectionId}&refresh=1`, { token: phone.credential });
    assert.equal(r.status, 200, r.text);
    const snapshotText = JSON.stringify(r.body.data.mobileView);
    assert.ok(!snapshotText.includes(secretOne) && !snapshotText.includes(secretThree), 'snapshot preview never leaks prompt secrets');
    assert.equal(snapshotText.includes(allowedPreviewKey), false, 'snapshot preview redacts an admitted sk- key shape');
    assert.ok(snapshotText.includes('[REDACTED:api_key]'), 'snapshot preview uses the real redaction marker');
    assert.ok(r.body.data.mobileView.queue.items.length >= 1);
  } finally {
    closeRuntime(ctx);
  }
});

// ===========================================================================
// 5. Claim rate limit per clientKey (separate runtime with a 1-claim window).
// ===========================================================================
test('V7 mobile transport: pairing-claim rate limit is enforced through the phone endpoint', async () => {
  const ctx = makeRuntime({ extra: { v7RemoteConfig: { pairingClaimsPerWindow: 1, pairingClaimWindowMs: 60_000 } } });
  try {
    const { runtime } = ctx;
    const { app } = runtime;
    let r = await beginPairing(app, { scopes: ['view'], label: 'Claim one' });
    const first = r.body.pairing;
    r = await request(app, 'POST', '/api/v1/remote-mobile/pairings/claim', { body: { manualCode: first.manualCode, device: { name: 'Phone', platform: 'ios' } } });
    assert.equal(r.status, 200, r.text);
    r = await beginPairing(app, { scopes: ['view'], label: 'Claim two' });
    const second = r.body.pairing;
    r = await request(app, 'POST', '/api/v1/remote-mobile/pairings/claim', { body: { manualCode: second.manualCode, device: { name: 'Phone 2', platform: 'ios' } } });
    assert.equal(r.status, 429, r.text);
    assert.equal(r.body.code, 'rate_limited');
    assert.equal(r.body.details.bucket, 'pairing');
    assert.equal(r.body.details.limit, 1);
  } finally {
    closeRuntime(ctx);
  }
});
