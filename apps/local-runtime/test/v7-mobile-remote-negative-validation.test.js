// V7 D3 INDEPENDENT negative validation — SW-340 / R04 / D3.
//
// Independent black-box negative-path tests against the CURRENT app. No source
// or product file is edited by this workstream. Every test starts a fresh
// runtime from the real createApp factory using:
//   * a temp SQLite FILE through all migrations + temp dataDir + temp repo dir;
//   * a controlled fake clock (v7Now) for pairing / claim-session expiry;
//   * a gated loopback IdP with a verified owner and a second verified
//     non-owner account, and the real owner Session cookie flow;
//   * only in-process app.request() calls plus the loopback IdP's own
//     127.0.0.1:0 listener — no public port, no real network, no real secret.
//
// Deliberate negative controls: copies of REAL responses are mutated into the
// broken variants the assertions must reject (e.g. an optimistic client that
// reports a receipt-less pending command as executed), and the oracle helpers
// are asserted to throw on them. Source mutation is intentionally NOT done
// (independent validation scope = new files only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const T = (value) => Date.parse(value);
const BASE = T('2026-12-23T00:00:00Z');
const FIVE_MIN = 5 * 60 * 1000;
const FIFTEEN_MIN = 15 * 60 * 1000;

const DEVICE = (name, platform = 'ios') => ({ name, platform });

// ---------------------------------------------------------------------------
// HTTP + runtime + temp-path harness.
// ---------------------------------------------------------------------------
async function request(app, method, path, { body, cookie, token, headers = {}, log = null, label = null } = {}) {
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
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON response */ }
  const out = { res, status: res.status, body: json, text, headers: res.headers };
  if (log) log.push({ label: label ?? `${method} ${path}`, method, path, status: res.status, text });
  return out;
}

function makeRuntime({ dir = null, dbPath = null, clock = { now: BASE }, extra = {} } = {}) {
  const effectiveDir = dir ?? mkdtempSync(join(tmpdir(), 'shall-w340-neg-'));
  const tempRepo = join(effectiveDir, 'repo');
  mkdirSync(tempRepo, { recursive: true });
  // A synthetic temp repo stand-in only. No git process or real repository is
  // ever touched; this file exists so a tmp-path file scan is not empty.
  writeFileSync(join(tempRepo, 'README.txt'),
    'synthetic temporary repo root for SW-340 mobile negative validation; no real repository is read or written\n');
  const effectiveDbPath = dbPath ?? join(effectiveDir, 'w340-neg.db');
  const runtime = createApp({
    dbPath: effectiveDbPath,
    dataDir: effectiveDir,
    autoStartScheduler: false,
    v7Now: () => clock.now,
    ...extra,
  });
  return { runtime, dir: effectiveDir, dbPath: effectiveDbPath, clock, tempRepo };
}

function closeRuntime(ctx, { removeDir = true } = {}) {
  try { ctx?.runtime?.db?.close(); } catch { /* already closed */ }
  if (removeDir && ctx?.dir) { try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ } }
}

// ---------------------------------------------------------------------------
// Secret scan helpers. Raw values live only in this process and are never
// printed or written; failures name the secret type, never the value.
// ---------------------------------------------------------------------------
function addPairingSecrets(vault, pairing, allowedLabel) {
  if (!vault) return;
  vault.push({ name: 'manual pairing code', value: pairing.manualCode, allowed: [allowedLabel] });
  vault.push({ name: 'QR payload', value: pairing.qrPayload, allowed: [allowedLabel] });
  const qrToken = new URL(pairing.qrPayload).searchParams.get('token');
  if (qrToken) vault.push({ name: 'QR token', value: qrToken, allowed: [allowedLabel] });
}

function assertNoSecretInText(text, vault, where) {
  assert.equal(typeof text, 'string', `${where}: scan target is not text`);
  for (const secret of vault) {
    if (typeof secret.value !== 'string' || secret.value.length < 4) continue;
    assert.ok(!text.includes(secret.value), `${where} contains a raw ${secret.name}`);
  }
}

function assertNoSecretLeakInResponses(log, vault) {
  for (const entry of log) {
    for (const secret of vault) {
      if (!entry.text.includes(secret.value)) continue;
      const allowed = secret.allowed.some((label) => entry.label === label);
      assert.ok(allowed, `HTTP response "${entry.label}" contains a raw ${secret.name}`);
    }
  }
}

function dbRowDump(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
  const chunks = [];
  for (const { name } of tables) {
    const safeName = String(name).replaceAll('"', '""');
    const rows = db.prepare(`SELECT * FROM "${safeName}"`).all();
    const json = JSON.stringify(rows, (_key, value) => {
      if (typeof value === 'bigint') return String(value);
      if (value && value.type === 'Buffer' && Array.isArray(value.data)) {
        return Buffer.from(value.data).toString('utf8');
      }
      return value;
    });
    chunks.push(`## ${name}\n${json}`);
  }
  return chunks.join('\n');
}

function allFilesBeneath(root) {
  const files = [];
  const walk = (dir) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        try { files.push({ path: full, bytes: readFileSync(full) }); } catch { /* raced/removed */ }
      }
    }
  };
  walk(root);
  return files;
}

function assertNoSecretAtRest(runtime, ctxDir, vault, where) {
  assertNoSecretInText(dbRowDump(runtime.db), vault, `${where}: SQLite rows`);
  for (const secret of vault) {
    if (typeof secret.value !== 'string' || secret.value.length < 4) continue;
    const needle = Buffer.from(secret.value, 'utf8');
    for (const file of allFilesBeneath(ctxDir)) {
      assert.ok(!file.bytes.includes(needle), `${where}: temp data file contains a raw ${secret.name}`);
    }
  }
}

function captureConsole() {
  const methods = ['log', 'info', 'warn', 'error', 'debug'];
  const original = {};
  const lines = [];
  for (const method of methods) {
    original[method] = console[method];
    console[method] = (...args) => {
      try {
        lines.push(args.map((arg) => {
          if (typeof arg === 'string') return arg;
          try { return JSON.stringify(arg); } catch { return String(arg); }
        }).join(' '));
      } catch { /* capture must never throw */ }
      original[method].apply(console, args);
    };
  }
  return {
    lines,
    stop() { for (const method of methods) console[method] = original[method]; },
  };
}

// ---------------------------------------------------------------------------
// Oracles used by the live assertions AND by the deliberate negative controls.
// ---------------------------------------------------------------------------
function expectCode(res, status, code, label = 'request') {
  assert.equal(res.status, status,
    `${label}: expected HTTP ${status}, got ${res.status}${res.body?.code ? ` (${res.body.code})` : ''}`);
  if (code !== undefined) {
    assert.equal(res.body?.code, code, `${label}: expected code ${code}, got ${res.body?.code}`);
  }
  return res;
}

function expectPendingNotExecuted(command, label = 'command') {
  assert.ok(command && typeof command === 'object', `${label}: command object is missing`);
  assert.equal(command.executed, false, `${label}: executed must stay false without a host receipt`);
  assert.equal(command.receipt ?? null, null, `${label}: receipt must be null while pending`);
  assert.notEqual(command.status, 'executed', `${label}: status must not be executed`);
  assert.notEqual(command.displayStatus, 'executed', `${label}: displayStatus must not be executed`);
  return command;
}

// ---------------------------------------------------------------------------
// Loopback IdP + real owner/non-owner sign-in helpers (same gated test IdP as
// the existing mobile suites; the only socket is its 127.0.0.1:0 listener).
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w340test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w340-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43240/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-3401', email: 'w340-owner@example.invalid', email_verified: true,
  name: 'W340 Owner', picture: 'https://example.invalid/w340-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-other-3402', email: 'w340-other@example.invalid', email_verified: true,
  name: 'W340 Other', picture: 'https://example.invalid/w340-other.png',
});
const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined, SHALL_OWNER_EMAIL: undefined, SHALL_OWNER_NAME: undefined,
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
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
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

async function signIn(app, { params = {} } = {}) {
  const startRes = await request(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, `auth start failed: ${startRes.text}`);
  const binding = setCookieInfo(startRes.res, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const url = new URL(startRes.body.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorization status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `auth callback failed: ${await callbackRes.text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'auth callback must set an owner session cookie');
  return { cookie: `shall_web_session=${session.value}`, session };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async () => ({
      verified: true, issuer: ISSUER, subject, verifiedAt: new Date().toISOString(), method: 'w340-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w340-link-${subject}` });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w340-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const ids = {
    orgId: 'o_w340_second', userId: 'u_w340_second_owner', workspaceId: 'w_w340_second', projectId: 'p_w340_second',
  };
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(ids.orgId, owner.tenant_id, 'W340 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(ids.userId, owner.tenant_id, 'w340-second@example.invalid', 'W340 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(ids.orgId, ids.userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(ids.workspaceId, ids.orgId, 'W340 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(ids.projectId, ids.workspaceId, 'W340 Second Project', 'greenfield', 'active');
  return ids;
}

async function createOwnerProject(app, cookie, name) {
  const ws = await request(app, 'GET', '/api/v1/workspaces', { cookie });
  assert.equal(ws.status, 200, `list workspaces failed: ${ws.text}`);
  const workspaceId = ws.body.workspaces[0].id;
  const created = await request(app, 'POST', '/api/v1/projects', {
    cookie, body: { name, kind: 'greenfield', workspaceId },
  });
  assert.equal(created.status, 201, `create project failed: ${created.text}`);
  return { projectId: created.body.project.id, workspaceId };
}

// ---------------------------------------------------------------------------
// Real pairing-flow helpers: owner begin → phone claim (manual or QR) → owner
// confirm → phone collect once → phone bearer session.
// ---------------------------------------------------------------------------
async function phoneClaimRaw(app, pairing, { useQr = false, device, pairingIdHint = null, log = null, label = null } = {}) {
  const body = useQr ? { qrPayload: pairing.qrPayload } : { manualCode: pairing.manualCode };
  if (pairingIdHint) body.pairingId = pairingIdHint;
  body.device = device;
  return request(app, 'POST', '/api/v1/remote-mobile/pairings/claim', {
    body, log, label: label ?? 'pairing.claim',
  });
}

async function ownerConfirm(app, pairingId, claim, { cookie, body = {}, log = null, label = null } = {}) {
  return request(app, 'POST', `/api/v1/remote-control/pairings/${encodeURIComponent(pairingId)}/confirm`, {
    cookie,
    body: { deviceFingerprint: claim.deviceFingerprint, identitySubject: claim.identity.subject, ...body },
    log, label: label ?? 'pairing.confirm',
  });
}

async function collectCredential(app, claimToken, { log = null, label = null } = {}) {
  return request(app, 'POST', '/api/v1/remote-mobile/pairings/collect', {
    token: claimToken, body: {}, log, label: label ?? 'pairing.collect',
  });
}

async function pairPhone(app, {
  cookie, scopes, label, device = DEVICE('W340 Phone'), confirmBody = {},
  log = null, vault = null, tag = 'phone',
} = {}) {
  const created = await request(app, 'POST', '/api/v1/remote-control/pairings', {
    cookie, body: { scopes, label }, log, label: `pairing.begin:${tag}`,
  });
  assert.equal(created.status, 201, `${tag}: begin pairing failed: ${created.text}`);
  const pairing = created.body.pairing;
  addPairingSecrets(vault, pairing, `pairing.begin:${tag}`);

  const claimed = await phoneClaimRaw(app, pairing, {
    device, log, label: `pairing.claim:${tag}`,
  });
  assert.equal(claimed.status, 200, `${tag}: phone claim failed: ${claimed.text}`);
  const claim = claimed.body.claim;
  const claimToken = claimed.body.claimSession.token;
  if (vault) vault.push({ name: 'claim-session token', value: claimToken, allowed: [`pairing.claim:${tag}`] });

  const confirmed = await ownerConfirm(app, pairing.pairingId, claim, {
    cookie, body: confirmBody, log, label: `pairing.confirm:${tag}`,
  });
  assert.equal(confirmed.status, 200, `${tag}: owner confirm failed: ${confirmed.text}`);

  const collected = await collectCredential(app, claimToken, { log, label: `pairing.collect:${tag}` });
  assert.equal(collected.status, 200, `${tag}: collect failed: ${collected.text}`);
  const credential = collected.body.credential;
  if (vault) vault.push({ name: 'device credential', value: credential, allowed: [`pairing.collect:${tag}`] });

  const opened = await request(app, 'POST', '/api/v1/remote-mobile/session', {
    token: credential, body: {}, log, label: `session.open:${tag}`,
  });
  assert.equal(opened.status, 200, `${tag}: session open failed: ${opened.text}`);
  return {
    pairing, claim, claimToken, confirmed: confirmed.body, collected: collected.body,
    credential, credentialId: collected.body.credentialId, deviceId: collected.body.deviceId,
    connectionId: opened.body.connection.connectionId, scopes: collected.body.scopes,
  };
}

const expectedInboxPromptCommandId = (deviceId, clientCommandId) =>
  `mobile:${createHash('sha256').update(`${deviceId}\u0000${clientCommandId}`).digest('hex').slice(0, 48)}`;

// ===========================================================================
// 1. AUTHENTICATED OWNER BOUNDARY + REAL PAIRING + SCOPE MATRIX + SECRET SCAN
// ===========================================================================
test('V7 mobile negative validation: loopback-IdP owner/non-owner boundary, single-use QR+manual pairing, bearer/cookie separation, scope matrix, secret-free state, negative controls', async () => {
  const capture = captureConsole();
  const vault = [];
  const log = [];
  const provider = await startIdp();
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const ctx = makeRuntime({
        extra: {
          authTestIdp: provider,
          v7RemoteConfig: { pairingClaimsPerWindow: 100, pairingClaimWindowMs: 60_000, eventBufferSize: 32 },
        },
      });
      const { runtime } = ctx;
      const { app, db } = runtime;
      try {
        // The only listening socket is the loopback IdP; the app itself is
        // exercised entirely through in-process app.request().
        assert.match(provider.baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/, 'test IdP is loopback-only');
        assert.ok(provider.port > 0);

        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(app);
        const other = await signIn(app, { params: { test_user: '1' } });

        // --- owner-only owner routes: signed-out 401, second account 403 ----
        for (const [method, path, body] of [
          ['GET', '/api/v1/remote-control/status'],
          ['GET', '/api/v1/remote-control/devices'],
          ['GET', '/api/v1/remote-control/command-inbox'],
          ['POST', '/api/v1/remote-control/pairings', { scopes: ['view'], label: 'must not be created' }],
        ]) {
          let r = await request(app, method, path, { body, log });
          expectCode(r, 401, 'auth/not-signed-in', `${method} ${path} signed-out`);
          r = await request(app, method, path, { body, cookie: other.cookie, log });
          expectCode(r, 403, 'authz/forbidden', `${method} ${path} second non-owner account`);
        }
        let r = await request(app, 'GET', '/api/v1/remote-mobile/status', { log });
        expectCode(r, 200, undefined, 'public mobile status');
        assert.equal(r.body.transport.ownerCookieAccepted, false);
        assert.equal(r.headers.get('cache-control'), 'no-store');

        // --- MANUAL pairing challenge: claim → owner confirm → collect once --
        const manualBegin = await request(app, 'POST', '/api/v1/remote-control/pairings', {
          cookie: owner.cookie, body: { scopes: ['view', 'submit_prompts'], label: 'W340 manual phone' },
          log, label: 'pairing.begin:manual',
        });
        expectCode(manualBegin, 201, undefined, 'manual pairing begin');
        const manualPairing = manualBegin.body.pairing;
        addPairingSecrets(vault, manualPairing, 'pairing.begin:manual');
        assert.equal(manualPairing.ephemeral.singleUse, true);
        assert.equal(manualPairing.ephemeral.containsPermanentSecret, false);

        r = await request(app, 'POST', '/api/v1/remote-mobile/pairings/claim', {
          body: { device: DEVICE('No Proof Phone') }, log,
        });
        expectCode(r, 400, 'invalid_input', 'claim without any pairing proof');
        r = await request(app, 'POST', '/api/v1/remote-mobile/pairings/claim', {
          body: { manualCode: manualPairing.manualCode }, log,
        });
        expectCode(r, 400, 'invalid_device', 'claim without a device object');

        const manualClaimRes = await phoneClaimRaw(app, manualPairing, {
          device: DEVICE('W340 Manual Phone'), pairingIdHint: manualPairing.pairingId,
          log, label: 'pairing.claim:manual',
        });
        expectCode(manualClaimRes, 200, undefined, 'manual claim');
        const manualClaim = manualClaimRes.body.claim;
        const manualClaimToken = manualClaimRes.body.claimSession.token;
        vault.push({ name: 'claim-session token', value: manualClaimToken, allowed: ['pairing.claim:manual'] });
        assert.equal(manualClaim.identity.provider, 'mobile-pairing-challenge');
        assert.equal(manualClaim.identity.subject, `pairing:${manualPairing.pairingId}`);
        assert.equal(manualClaim.desktopConfirmationRequired, true);
        assert.ok(!manualClaimRes.text.includes('"credential"'), 'claim response carries no device credential');

        // Single-use / replay: the same challenge cannot be claimed via the
        // manual code again, nor via its QR payload (the other proof form).
        r = await phoneClaimRaw(app, manualPairing, {
          device: DEVICE('Replay Manual Phone'), log, label: 'replay.claim:manual-code',
        });
        expectCode(r, 409, 'pairing_already_claimed', 'manual-code replay');
        r = await phoneClaimRaw(app, manualPairing, {
          device: DEVICE('Replay QR Phone'), useQr: true, log, label: 'replay.claim:manual-qr',
        });
        expectCode(r, 409, 'pairing_already_claimed', 'QR proof reuse of an already-claimed challenge');

        // --- bearer / owner-cookie separation ---------------------------------
        r = await request(app, 'GET', '/api/v1/remote-mobile/session', { token: manualClaimToken, log });
        expectCode(r, 401, 'credential_invalid', 'claim-session token as device bearer');
        r = await request(app, 'GET', '/api/v1/remote-control/status', { token: manualClaimToken, log });
        expectCode(r, 401, 'auth/not-signed-in', 'claim-session token is not an owner credential');
        r = await request(app, 'GET', '/api/v1/remote-mobile/session', { cookie: owner.cookie, log });
        expectCode(r, 401, 'mobile_credential_required', 'owner cookie only on a paired device route');
        r = await request(app, 'GET', '/api/v1/remote-mobile/session', {
          cookie: owner.cookie, token: 'not-a-real-device-credential-w340', log,
        });
        expectCode(r, 401, 'credential_invalid', 'owner cookie cannot rescue an invalid device bearer');
        r = await request(app, 'POST', '/api/v1/remote-mobile/session', { cookie: owner.cookie, body: {}, log });
        expectCode(r, 401, 'mobile_credential_required', 'owner cookie only on session open');

        // collect before desktop confirmation is honest "awaiting" (no secret)
        const awaiting = await collectCredential(app, manualClaimToken, { log, label: 'pairing.collect:manual-awaiting' });
        expectCode(awaiting, 200, undefined, 'collect before owner confirm');
        assert.equal(awaiting.body.status, 'awaiting_desktop_confirmation');
        assert.equal(awaiting.body.credential, undefined);

        // # confirmation binds the claimed device/identity and the owner actor
        r = await ownerConfirm(app, manualPairing.pairingId, manualClaim, {
          cookie: owner.cookie, body: { deviceFingerprint: 'wrong-device-fingerprint' },
          log, label: 'pairing.confirm:manual-wrong-device',
        });
        expectCode(r, 403, 'device_mismatch', 'confirm with wrong device fingerprint');
        r = await ownerConfirm(app, manualPairing.pairingId, manualClaim, {
          cookie: owner.cookie, body: { identitySubject: 'pairing:wrong-subject' },
          log, label: 'pairing.confirm:manual-wrong-identity',
        });
        expectCode(r, 403, 'identity_mismatch', 'confirm with wrong identity subject');
        r = await ownerConfirm(app, manualPairing.pairingId, manualClaim, {
          cookie: other.cookie, log, label: 'pairing.confirm:manual-nonowner',
        });
        expectCode(r, 403, 'authz/forbidden', 'non-owner cannot confirm the owner pairing');

        const manualConfirm = await ownerConfirm(app, manualPairing.pairingId, manualClaim, {
          cookie: owner.cookie, log, label: 'pairing.confirm:manual',
        });
        expectCode(manualConfirm, 200, undefined, 'owner confirms manual pairing');
        assert.equal(manualConfirm.body.pairing.credential, undefined,
          'phone-claimed pairing: desktop response must not expose the credential');
        assert.equal(manualConfirm.body.mobileDelivery.mobileClaim, true);
        assert.equal(manualConfirm.body.mobileDelivery.pickup, 'pending_phone_collection');

        r = await ownerConfirm(app, manualPairing.pairingId, manualClaim, {
          cookie: owner.cookie, log, label: 'replay.confirm:manual',
        });
        expectCode(r, 409, 'pairing_already_confirmed', 'owner confirm replay');
        r = await request(app, 'GET', '/api/v1/remote-mobile/pairings/session', { token: manualClaimToken, log });
        expectCode(r, 200, undefined, 'claim-session status');
        assert.equal(r.body.status, 'credential_ready');
        assert.ok(!r.text.includes('credential"'), 'pairing status never carries a credential');

        const manualCollect = await collectCredential(app, manualClaimToken, { log, label: 'pairing.collect:manual' });
        expectCode(manualCollect, 200, undefined, 'manual collect');
        const manualCredential = manualCollect.body.credential;
        vault.push({ name: 'device credential', value: manualCredential, allowed: ['pairing.collect:manual'] });
        assert.ok(typeof manualCredential === 'string' && manualCredential.length >= 40);
        assert.equal(manualCollect.body.credentialShownOnce, true);
        assert.deepEqual(manualCollect.body.scopes, ['view', 'submit_prompts']);
        r = await collectCredential(app, manualClaimToken, { log, label: 'replay.collect:manual' });
        expectCode(r, 410, 'pairing_session_used', 'second collect of the one-time credential');
        r = await request(app, 'GET', '/api/v1/remote-mobile/pairings/session', { token: manualClaimToken, log });
        expectCode(r, 200, undefined, 'claim-session status after collect');
        assert.equal(r.body.status, 'collected');

        const manualOpen = await request(app, 'POST', '/api/v1/remote-mobile/session', {
          token: manualCredential, body: {}, log, label: 'session.open:manual',
        });
        expectCode(manualOpen, 200, undefined, 'manual credential opens a session');
        const manualPhone = {
          pairing: manualPairing, claimToken: manualClaimToken, credential: manualCredential,
          credentialId: manualCollect.body.credentialId, deviceId: manualCollect.body.deviceId,
          connectionId: manualOpen.body.connection.connectionId, scopes: manualCollect.body.scopes,
        };

        // Wrong bearer + device-credential crossover onto owner routes.
        r = await request(app, 'GET', `/api/v1/remote-mobile/commands?connectionId=${manualPhone.connectionId}`, {
          token: 'wrong-device-bearer-w340', log,
        });
        expectCode(r, 401, 'credential_invalid', 'wrong device bearer');
        for (const [method, path, body] of [
          ['GET', '/api/v1/remote-control/status'],
          ['GET', '/api/v1/remote-control/devices'],
          ['GET', '/api/v1/remote-control/commands'],
          ['GET', '/api/v1/remote-control/command-inbox'],
          ['POST', '/api/v1/remote-control/pairings', { scopes: ['view'], label: 'device must not pair' }],
        ]) {
          r = await request(app, method, path, {
            body, token: manualPhone.credential, log,
          });
          expectCode(r, 401, 'auth/not-signed-in', `device bearer on owner route ${method} ${path}`);
        }
        r = await request(app, 'GET', '/api/v1/remote-control/status', {
          cookie: `shall_web_session=${encodeURIComponent(manualPhone.credential)}`, log,
        });
        expectCode(r, 401, undefined, 'device credential used as an owner session cookie');
        // A valid bearer is the only credential consulted; a harmless same-origin
        // owner cookie does not disable it.
        r = await request(app, 'GET', `/api/v1/remote-mobile/session?connectionId=${manualPhone.connectionId}`, {
          token: manualPhone.credential, cookie: owner.cookie, log,
        });
        expectCode(r, 200, undefined, 'valid device bearer with owner cookie present');
        assert.equal(r.body.active, true);

        // --- QR pairing challenge: single-use across both proof forms ---------
        const qrBegin = await request(app, 'POST', '/api/v1/remote-control/pairings', {
          cookie: owner.cookie, body: { scopes: ['view'], label: 'W340 QR view-only phone' },
          log, label: 'pairing.begin:qr',
        });
        expectCode(qrBegin, 201, undefined, 'QR pairing begin');
        const qrPairing = qrBegin.body.pairing;
        addPairingSecrets(vault, qrPairing, 'pairing.begin:qr');

        const qrClaimRes = await phoneClaimRaw(app, qrPairing, {
          useQr: true, device: DEVICE('W340 QR Phone'), log, label: 'pairing.claim:qr',
        });
        expectCode(qrClaimRes, 200, undefined, 'QR claim');
        const qrClaim = qrClaimRes.body.claim;
        const qrClaimToken = qrClaimRes.body.claimSession.token;
        vault.push({ name: 'claim-session token', value: qrClaimToken, allowed: ['pairing.claim:qr'] });
        r = await phoneClaimRaw(app, qrPairing, {
          useQr: true, device: DEVICE('W340 QR Replay One'), log, label: 'replay.claim:qr',
        });
        expectCode(r, 409, 'pairing_already_claimed', 'QR payload replay');
        r = await phoneClaimRaw(app, qrPairing, {
          useQr: false, device: DEVICE('W340 QR Replay Two'), log, label: 'replay.claim:qr-manual',
        });
        expectCode(r, 409, 'pairing_already_claimed', 'manual code reuse of a QR-claimed challenge');

        const qrConfirm = await ownerConfirm(app, qrPairing.pairingId, qrClaim, {
          cookie: owner.cookie, log, label: 'pairing.confirm:qr',
        });
        expectCode(qrConfirm, 200, undefined, 'owner confirms QR pairing');
        const qrCollect = await collectCredential(app, qrClaimToken, { log, label: 'pairing.collect:qr' });
        expectCode(qrCollect, 200, undefined, 'QR credential collect');
        const qrCredential = qrCollect.body.credential;
        vault.push({ name: 'device credential', value: qrCredential, allowed: ['pairing.collect:qr'] });
        r = await phoneClaimRaw(app, qrPairing, {
          useQr: true, device: DEVICE('W340 QR Replay Three'), log, label: 'replay.claim:qr-after-confirm',
        });
        expectCode(r, 409, 'pairing_already_confirmed', 'QR payload replay after confirm');
        const qrOpen = await request(app, 'POST', '/api/v1/remote-mobile/session', {
          token: qrCredential, body: {}, log, label: 'session.open:qr',
        });
        expectCode(qrOpen, 200, undefined, 'QR credential opens a session');
        const viewOnly = {
          pairing: qrPairing, claimToken: qrClaimToken, credential: qrCredential,
          credentialId: qrCollect.body.credentialId, deviceId: qrCollect.body.deviceId,
          connectionId: qrOpen.body.connection.connectionId, scopes: qrCollect.body.scopes,
        };

        // --- remaining scope-specific devices --------------------------------
        const submitOnly = await pairPhone(app, {
          cookie: owner.cookie, scopes: ['submit_prompts'], label: 'W340 submit-only phone',
          device: DEVICE('W340 Submit Only Phone', 'android'), log, vault, tag: 'submitOnly',
        });
        const approver = await pairPhone(app, {
          cookie: owner.cookie, scopes: ['view', 'approve_scoped'], label: 'W340 approver phone',
          device: DEVICE('W340 Approver Phone'), confirmBody: { approvalScopeIds: ['appr-scope-neg'] },
          log, vault, tag: 'approver',
        });
        const emergency = await pairPhone(app, {
          cookie: owner.cookie, scopes: ['view', 'emergency_stop'], label: 'W340 emergency phone',
          device: DEVICE('W340 Emergency Phone'), log, vault, tag: 'emergency',
        });

        // --- view-only: may view, may NOT submit / approve / stop ------------
        r = await request(app, 'GET', `/api/v1/remote-mobile/snapshot?connectionId=${viewOnly.connectionId}`, {
          token: viewOnly.credential, log,
        });
        expectCode(r, 200, undefined, 'view-only snapshot read');
        const viewOnlySubmitAttempt = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
          token: viewOnly.credential,
          body: {
            connectionId: viewOnly.connectionId, clientCommandId: 'w340-view-submit',
            kind: 'submit_prompt', payload: { prompt: 'view-only must not submit' },
          },
          log,
        });
        expectCode(viewOnlySubmitAttempt, 403, 'scope_denied', 'view-only submit_prompt');
        assert.equal(viewOnlySubmitAttempt.body.details?.requiredScope, 'submit_prompts');
        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
          token: viewOnly.credential,
          body: {
            connectionId: viewOnly.connectionId, clientCommandId: 'w340-view-approve',
            kind: 'approve_scoped', payload: { approvalId: 'appr-w340-view', scopeId: 'appr-scope-neg', risk: 'low' },
          },
          log,
        });
        expectCode(r, 403, 'scope_denied', 'view-only approve_scoped');
        assert.equal(r.body.details?.requiredScope, 'approve_scoped');
        r = await request(app, 'POST', '/api/v1/remote-mobile/emergency-stop', {
          token: viewOnly.credential,
          body: { connectionId: viewOnly.connectionId, clientCommandId: 'w340-view-stop', scope: { type: 'account' } },
          log,
        });
        expectCode(r, 403, 'scope_denied', 'view-only emergency stop');
        assert.equal(r.body.details?.requiredScope, 'emergency_stop');
        r = await request(app, 'GET', `/api/v1/remote-mobile/commands?connectionId=${viewOnly.connectionId}`, {
          token: viewOnly.credential, log,
        });
        expectCode(r, 200, undefined, 'view-only command list');
        assert.equal(r.body.count, 0, 'denied submissions created no command records');

        // --- submit-only: may submit, may NOT approve or read view data ------
        const submitBody = {
          connectionId: submitOnly.connectionId, clientCommandId: 'w340-submit-1',
          kind: 'submit_prompt', payload: { prompt: 'W340 allowed submit-only prompt' },
        };
        let submit = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
          token: submitOnly.credential, body: submitBody, log,
        });
        expectCode(submit, 200, undefined, 'submit-only prompt accepted');
        expectPendingNotExecuted(submit.body.command, 'submit-only accepted command');
        assert.equal(submit.body.command.status, 'pending');
        assert.equal(submit.body.command.displayStatus, 'pending_host_receipt');
        const submitOnlyPending = submit.body.command;

        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
          token: submitOnly.credential, body: submitBody, log,
        });
        expectCode(r, 200, undefined, 'idempotent submit retry');
        assert.equal(r.body.command.duplicate, true);
        expectPendingNotExecuted(r.body.command, 'idempotent submit retry');
        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
          token: submitOnly.credential,
          body: { ...submitBody, payload: { prompt: 'same clientCommandId, different payload' } }, log,
        });
        expectCode(r, 409, 'client_command_id_conflict', 'same id with changed payload');
        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
          token: submitOnly.credential, body: { ...submitBody, clientCommandId: 'not a valid id' }, log,
        });
        expectCode(r, 400, 'command_id_invalid', 'invalid clientCommandId');
        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
          token: submitOnly.credential,
          body: { ...submitBody, clientCommandId: 'w340-empty-prompt', payload: { prompt: '   ' } }, log,
        });
        expectCode(r, 400, 'invalid_prompt', 'blank prompt');
        r = await request(app, 'GET', `/api/v1/remote-mobile/commands?connectionId=${submitOnly.connectionId}`, {
          token: submitOnly.credential, log,
        });
        expectCode(r, 200, undefined, 'submit-only command list');
        assert.equal(r.body.count, 1, 'dedupe/conflict/invalid attempts did not create extra commands');
        expectPendingNotExecuted(r.body.commands[0], 'submit-only list item');
        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
          token: submitOnly.credential,
          body: {
            connectionId: submitOnly.connectionId, clientCommandId: 'w340-submit-only-approve',
            kind: 'approve_scoped', payload: { approvalId: 'appr-w340-no-scope', scopeId: 'appr-scope-neg', risk: 'low' },
          },
          log,
        });
        expectCode(r, 403, 'scope_denied', 'submit-only without approve_scoped');
        assert.equal(r.body.details?.requiredScope, 'approve_scoped');
        r = await request(app, 'GET', `/api/v1/remote-mobile/snapshot?connectionId=${submitOnly.connectionId}`, {
          token: submitOnly.credential, log,
        });
        expectCode(r, 403, 'scope_denied', 'submit-only snapshot read');
        assert.equal(r.body.details?.requiredScope, 'view');
        r = await request(app, 'POST', '/api/v1/remote-mobile/sync', {
          token: submitOnly.credential, body: { connectionId: submitOnly.connectionId, lastAckSeq: 0 }, log,
        });
        expectCode(r, 200, undefined, 'submit-only sync');
        assert.equal(r.body.viewAvailable, false);
        assert.equal(r.body.snapshot, null);
        assert.deepEqual(r.body.replayed, []);
        r = await request(app, 'GET', `/api/v1/remote-mobile/travel-readiness?connectionId=${submitOnly.connectionId}`, {
          token: submitOnly.credential, log,
        });
        expectCode(r, 403, 'scope_denied', 'submit-only travel readiness');
        assert.equal(r.body.details?.requiredScope, 'view');

        // --- approve_scoped: explicit grant only; high-impact needs proof -----
        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
          token: approver.credential,
          body: {
            connectionId: approver.connectionId, clientCommandId: 'w340-approve-ok',
            kind: 'approve_scoped',
            payload: { approvalId: 'appr-w340-1', scopeId: 'appr-scope-neg', risk: 'low' },
          },
          log,
        });
        expectCode(r, 200, undefined, 'in-scope low-risk approval accepted');
        expectPendingNotExecuted(r.body.command, 'in-scope approval accepted pending');
        assert.equal(r.body.command.kind, 'approve_scoped');
        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
          token: approver.credential,
          body: {
            connectionId: approver.connectionId, clientCommandId: 'w340-approve-wrong-scope',
            kind: 'approve_scoped',
            payload: { approvalId: 'appr-w340-2', scopeId: 'appr-scope-NOT-granted', risk: 'low' },
          },
          log,
        });
        expectCode(r, 403, 'approval_out_of_scope', 'approval for a scope not granted');
        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
          token: approver.credential,
          body: {
            connectionId: approver.connectionId, clientCommandId: 'w340-approve-no-id',
            kind: 'approve_scoped', payload: { scopeId: 'appr-scope-neg', risk: 'low' },
          },
          log,
        });
        expectCode(r, 400, 'approval_invalid', 'approval without approvalId');
        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
          token: approver.credential,
          body: {
            connectionId: approver.connectionId, clientCommandId: 'w340-approve-high-impact',
            kind: 'approve_scoped',
            payload: { approvalId: 'appr-w340-3', scopeId: 'appr-scope-neg', highImpact: true },
          },
          log,
        });
        expectCode(r, 403, 'strong_confirmation_required', 'high-impact approval without owner proof');
        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
          token: approver.credential,
          body: {
            connectionId: approver.connectionId, clientCommandId: 'w340-approver-submit',
            kind: 'submit_prompt', payload: { prompt: 'approver cannot submit' },
          },
          log,
        });
        expectCode(r, 403, 'scope_denied', 'approve-only credential cannot submit prompts');
        assert.equal(r.body.details?.requiredScope, 'submit_prompts');

        // --- emergency_stop: dedicated route + existing control mapping -------
        const stopsBefore = db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c;
        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
          token: emergency.credential,
          body: {
            connectionId: emergency.connectionId, clientCommandId: 'w340-emergency-wrong-route',
            kind: 'emergency_stop', payload: { scope: { type: 'account' } },
          },
          log,
        });
        expectCode(r, 400, 'command_kind_invalid', 'emergency_stop on the ordinary commands route');
        r = await request(app, 'POST', '/api/v1/remote-mobile/emergency-stop', {
          token: emergency.credential,
          body: {
            connectionId: emergency.connectionId, clientCommandId: 'w340-emergency-invalid-scope',
            scope: { type: 'workspace' },
          },
          log,
        });
        expectCode(r, 400, 'emergency_scope_invalid', 'workspace emergency scope without an id');
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c, stopsBefore,
          'invalid emergency scope writes no stop row');

        r = await request(app, 'GET', '/api/v1/workspaces', { cookie: owner.cookie, log });
        expectCode(r, 200, undefined, 'owner workspace list');
        const ownerWorkspaceId = r.body.workspaces[0].id;
        r = await request(app, 'POST', '/api/v1/remote-mobile/emergency-stop', {
          token: emergency.credential,
          body: {
            connectionId: emergency.connectionId, clientCommandId: 'w340-emergency-workspace',
            scope: { type: 'workspace', id: ownerWorkspaceId },
          },
          log,
        });
        expectCode(r, 200, undefined, 'valid scoped emergency stop');
        assert.equal(r.body.command.status, 'executed');
        assert.equal(r.body.command.executed, true);
        assert.equal(r.body.command.receipt.source, 'existing_emergency_control');
        assert.equal(r.body.command.receipt.control, 'pause_workspace');
        assert.equal(r.body.command.receipt.persistedBeforeSignals, true);
        assert.equal(r.body.command.receipt.noProcessKill, true);
        assert.equal(r.body.command.emergency.executed, true);
        assert.equal(r.body.command.emergency.remoteWakeSupported, false);
        assert.equal(r.body.command.emergency.offlineEmergencyStopGuaranteed, false);
        const stopRow = db.prepare('SELECT * FROM emergency_stops WHERE id = ?').get(r.body.command.receipt.stopId);
        assert.ok(stopRow, 'existing emergency_stops row was persisted');
        assert.equal(stopRow.control, 'pause_workspace');
        assert.equal(stopRow.scope_type, 'workspace');
        assert.equal(stopRow.scope_id, ownerWorkspaceId);
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c, stopsBefore + 1);

        // --- unknown device / connectionId 404 + cross-device isolation -------
        r = await request(app, 'GET', '/api/v1/remote-mobile/commands?connectionId=conn_does_not_exist_w340', {
          token: submitOnly.credential, log,
        });
        expectCode(r, 404, 'connection_not_found', 'unknown connectionId');
        r = await request(app, 'POST', '/api/v1/remote-mobile/sync', {
          token: submitOnly.credential, body: { connectionId: 'conn_does_not_exist_w340', lastAckSeq: 0 }, log,
        });
        expectCode(r, 404, 'connection_not_found', 'unknown connectionId on sync');
        r = await request(app, 'GET', `/api/v1/remote-mobile/snapshot?connectionId=${viewOnly.connectionId}`, {
          token: submitOnly.credential, log,
        });
        expectCode(r, 404, 'connection_not_found', 'another device connectionId on snapshot');
        r = await request(app, 'POST', '/api/v1/remote-mobile/sync', {
          token: submitOnly.credential, body: { connectionId: viewOnly.connectionId, lastAckSeq: 0 }, log,
        });
        expectCode(r, 404, 'connection_not_found', 'another device connectionId on sync');
        r = await request(app, 'GET', '/api/v1/remote-mobile/snapshot', { token: viewOnly.credential, log });
        expectCode(r, 400, 'connection_id_required', 'snapshot with no connectionId');

        r = await request(app, 'GET', '/api/v1/remote-control/devices/device_does_not_exist_w340', {
          cookie: owner.cookie, log,
        });
        expectCode(r, 404, 'device_not_found', 'unknown device read');
        r = await request(app, 'POST', '/api/v1/remote-control/devices/device_does_not_exist_w340/revoke', {
          cookie: owner.cookie, body: {}, log,
        });
        expectCode(r, 404, 'device_not_found', 'unknown device revoke');
        r = await request(app, 'GET', '/api/v1/remote-control/pairings/pair_does_not_exist_w340', {
          cookie: owner.cookie, log,
        });
        expectCode(r, 404, 'pairing_not_found', 'unknown pairing read');
        r = await request(app, 'POST', '/api/v1/remote-mobile/pairings/collect', {
          token: 'unknown-claim-token-w340', body: {}, log,
        });
        expectCode(r, 404, 'pairing_session_not_found', 'unknown claim-session token');
        r = await request(app, 'POST', '/api/v1/remote-mobile/pairings/collect', { body: {}, log });
        expectCode(r, 401, 'pairing_session_token_required', 'missing claim-session token');

        // --- secret scan: raw credential/token never in DB / files / history /
        //     audit / non-delivery responses / console log state ----------------
        const dump = dbRowDump(db);
        assert.ok(dump.includes('v7.remoteControl.state.v1'), 'secret-scan sanity: remote-control state row is in the dump');
        assert.ok(log.some((entry) => entry.label === 'pairing.collect:manual' && entry.text.includes(manualCredential)),
          'secret-scan sanity: the one-time credential really is present in its delivery response');
        assertNoSecretInText(dump, vault, 'all SQLite rows');
        for (const secret of vault) {
          if (typeof secret.value !== 'string' || secret.value.length < 4) continue;
          const needle = Buffer.from(secret.value, 'utf8');
          for (const file of allFilesBeneath(ctx.dir)) {
            assert.ok(!file.bytes.includes(needle), `temp data file contains a raw ${secret.name}`);
          }
        }

        r = await request(app, 'GET', '/api/v1/remote-control/audit?limit=2000', { cookie: owner.cookie, log });
        expectCode(r, 200, undefined, 'owner audit history read');
        assertNoSecretInText(r.text, vault, 'owner audit history');
        r = await request(app, 'GET', '/api/v1/remote-control/commands?limit=1000', { cookie: owner.cookie, log });
        expectCode(r, 200, undefined, 'owner command history read');
        assertNoSecretInText(r.text, vault, 'owner command history');
        r = await request(app, 'GET', '/api/v1/remote-control/devices?includeRevoked=1', { cookie: owner.cookie, log });
        expectCode(r, 200, undefined, 'owner device list read');
        assertNoSecretInText(r.text, vault, 'owner device list');
        assert.ok(!r.text.includes('credentialHash'), 'device views never expose a credential hash');
        r = await request(app, 'GET', '/api/v1/remote-control/pairings', { cookie: owner.cookie, log });
        expectCode(r, 200, undefined, 'owner pending pairings read');
        assertNoSecretInText(r.text, vault, 'owner pending pairings');
        r = await request(app, 'GET', '/api/v1/remote-mobile/status', { log });
        expectCode(r, 200, undefined, 'public mobile status read');
        assertNoSecretInText(r.text, vault, 'public mobile status');
        r = await request(app, 'GET', `/api/v1/remote-mobile/snapshot?connectionId=${viewOnly.connectionId}`, {
          token: viewOnly.credential, log,
        });
        expectCode(r, 200, undefined, 'view-only safe snapshot read');
        assertNoSecretInText(r.text, vault, 'view-only safe snapshot');
        assertNoSecretLeakInResponses(log, vault);
        assertNoSecretInText(capture.lines.join('\n'), vault, 'captured console/log output');

        // --- deliberate negative controls: mutated copies of REAL responses --
        // The oracles above must reject broken variants (never source-edited;
        // this harness check proves the assertions are not vacuous).
        const brokenScopeResponse = {
          status: 200, body: { command: { status: 'pending' } }, text: '',
        };
        assert.throws(
          () => expectCode(brokenScopeResponse, 403, 'scope_denied', 'negative-control: view-only submit accepted'),
          /negative-control: view-only submit accepted/,
          'negative control must reject a fabricated 200 for a view-only submit',
        );
        const optimisticPendingCommand = {
          ...submitOnlyPending, executed: true, displayStatus: 'executed', receipt: null,
        };
        assert.throws(
          () => expectPendingNotExecuted(optimisticPendingCommand, 'negative-control: optimistic pending command'),
          /negative-control: optimistic pending command/,
          'negative control must reject a receipt-less command reported as executed',
        );
        const brokenReplayResponse = { status: 200, body: { claim: {} }, text: '' };
        assert.throws(
          () => expectCode(brokenReplayResponse, 409, 'pairing_already_claimed', 'negative-control: replay accepted'),
          /negative-control: replay accepted/,
          'negative control must reject a fabricated success for a replayed pairing proof',
        );
      } finally {
        closeRuntime(ctx);
      }
    });
  } finally {
    capture.stop();
    await provider.close?.();
  }
});

// ===========================================================================
// 2. REVOKE WHILE CONNECTED + OFFLINE PENDING + OWNER-ONCE INBOX + EMERGENCY
// ===========================================================================
test('V7 mobile negative validation: revoke-while-connected blocks the next request/reconnect, offline pending never executes, owner-only once inbox, emergency maps real stop and revoked scope is denied', async () => {
  const vault = [];
  const log = [];
  const provider = await startIdp();
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const ctx = makeRuntime({
        extra: {
          authTestIdp: provider,
          v7RemoteConfig: { pairingClaimsPerWindow: 100, pairingClaimWindowMs: 60_000 },
        },
      });
      const { runtime } = ctx;
      const { app, db } = runtime;
      try {
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(app);
        const other = await signIn(app, { params: { test_user: '1' } });
        const { projectId, workspaceId } = await createOwnerProject(app, owner.cookie, 'W340 inbox target project');

        const phone = await pairPhone(app, {
          cookie: owner.cookie, scopes: ['view', 'submit_prompts', 'emergency_stop'],
          label: 'W340 revoke-phone', device: DEVICE('W340 Revoke Phone'), log, vault, tag: 'revoke',
        });
        const cmd1 = 'w340-inbox-once';
        const executeUrl = `/api/v1/remote-control/command-inbox/${encodeURIComponent(phone.deviceId)}/${encodeURIComponent(cmd1)}/execute`;
        const rejectUrl = `/api/v1/remote-control/command-inbox/${encodeURIComponent(phone.deviceId)}/${encodeURIComponent(cmd1)}/reject`;
        const inboxUrl = '/api/v1/remote-control/command-inbox';

        // --- owner-only inbox: signed-out 401, second account 403, device bearer 401
        for (const [method, path, body] of [
          ['GET', inboxUrl],
          ['POST', executeUrl, { confirm: true, projectId }],
          ['POST', rejectUrl, { reason: 'must not be accepted' }],
        ]) {
          let r = await request(app, method, path, { body, log });
          expectCode(r, 401, 'auth/not-signed-in', `${method} ${path} inbox signed-out`);
          r = await request(app, method, path, { body, cookie: other.cookie, log });
          expectCode(r, 403, 'authz/forbidden', `${method} ${path} inbox second non-owner`);
          r = await request(app, method, path, { body, token: phone.credential, log });
          expectCode(r, 401, 'auth/not-signed-in', `${method} ${path} inbox device bearer`);
        }

        // --- phone submits a real pending command; no prompt exists yet ------
        let r = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
          token: phone.credential,
          body: {
            connectionId: phone.connectionId, clientCommandId: cmd1, kind: 'submit_prompt',
            payload: { prompt: 'W340 inbox execute-once prompt' },
          },
          log,
        });
        expectCode(r, 200, undefined, 'phone submits inbox command');
        expectPendingNotExecuted(r.body.command, 'accepted inbox command');
        assert.equal(r.body.command.displayStatus, 'pending_host_receipt');
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c, 0,
          'acceptance does not create a prompt');

        // A second account still cannot execute the real pending command.
        r = await request(app, 'POST', executeUrl, {
          cookie: other.cookie, body: { confirm: true, projectId }, log,
        });
        expectCode(r, 403, 'authz/forbidden', 'second non-owner execute of real pending command');
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c, 0,
          'non-owner execute creates no prompt');

        r = await request(app, 'GET', inboxUrl, { cookie: owner.cookie, log });
        expectCode(r, 200, undefined, 'owner lists pending inbox');
        const inboxRow = r.body.commands.find((row) => row.clientCommandId === cmd1);
        assert.ok(inboxRow, 'pending phone command is in the owner inbox');
        assert.equal(inboxRow.executable, true);
        assert.equal(inboxRow.kind, 'submit_prompt');
        assert.equal(inboxRow.promptText, 'W340 inbox execute-once prompt');
        assert.equal(inboxRow.device.state, 'active');

        // --- execute validation: confirmation + owner-chosen project required -
        r = await request(app, 'POST', executeUrl, {
          cookie: owner.cookie, body: { projectId, confirm: false }, log,
        });
        expectCode(r, 400, 'command_confirmation_required', 'execute without explicit confirm');
        r = await request(app, 'POST', executeUrl, {
          cookie: owner.cookie, body: { confirm: true }, log,
        });
        expectCode(r, 400, 'command_project_required', 'execute without projectId');
        r = await request(app, 'POST', executeUrl, {
          cookie: owner.cookie, body: { confirm: true, projectId: 'p_does_not_exist_w340' }, log,
        });
        expectCode(r, 404, 'command_project_not_found', 'execute targeting an unknown project');
        r = await request(app, 'POST',
          `/api/v1/remote-control/command-inbox/device_does_not_exist_w340/${encodeURIComponent(cmd1)}/execute`,
          { cookie: owner.cookie, body: { confirm: true, projectId }, log });
        expectCode(r, 404, 'command_not_found', 'execute with unknown deviceId');
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c, 0,
          'failed execute validation leaves no prompt');

        // --- concurrent double execute: exactly one 200, one 409, one prompt --
        const [exA, exB] = await Promise.all([
          request(app, 'POST', executeUrl, {
            cookie: owner.cookie,
            body: { confirm: true, projectId, executedBy: 'spoofed-w340', actorId: 'spoofed-w340' },
            log,
          }),
          request(app, 'POST', executeUrl, {
            cookie: owner.cookie, body: { confirm: true, projectId }, log,
          }),
        ]);
        assert.deepEqual([exA.status, exB.status].sort((a, b) => a - b), [200, 409],
          `double execute must settle once (got ${exA.status}/${exB.status}: ${exA.body?.code}/${exB.body?.code})`);
        const executed = exA.status === 200 ? exA : exB;
        const raceLoser = exA.status === 200 ? exB : exA;
        expectCode(executed, 200, undefined, 'owner execute once');
        assert.ok(['command_already_settled', 'command_execution_in_progress'].includes(raceLoser.body?.code),
          `race loser code ${raceLoser.body?.code}`);
        assert.equal(executed.body.idempotent, false);
        assert.equal(executed.body.command.status, 'executed');
        assert.equal(executed.body.command.executed, true);
        assert.ok(executed.body.receipt && executed.body.receipt.kind === 'prompt_created');
        const ownerAccountId = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?')
          .get(runtime.bootstrap.owner.id)?.id;
        assert.ok(ownerAccountId, 'owner has a linked account in auth-configured mode');
        assert.equal(executed.body.receipt.executedBy, `acct:${ownerAccountId}`,
          'receipt actor is server-derived; body actor fields are ignored');

        // Independent oracle for the stable prompt-route idempotency key.
        const derivedCommandId = expectedInboxPromptCommandId(phone.deviceId, cmd1);
        const promptRowsFor = (key) => db.prepare(
          "SELECT * FROM prompt_runs WHERE json_extract(COALESCE(metadata_json, '{}'), '$.commandId') = ?",
        ).all(key);
        const promptRows = promptRowsFor(derivedCommandId);
        assert.equal(promptRows.length, 1, 'execute once creates exactly one real prompt_runs row');
        assert.equal(promptRows[0].id, executed.body.prompt.id);
        assert.equal(promptRows[0].project_id, projectId);
        assert.equal(promptRows[0].prompt_text, 'W340 inbox execute-once prompt');
        assert.equal(executed.body.prompt.projectId, projectId);

        // Phone poll sees executed only with the real host receipt.
        r = await request(app, 'GET',
          `/api/v1/remote-mobile/commands?connectionId=${phone.connectionId}&clientCommandId=${cmd1}`,
          { token: phone.credential, log });
        expectCode(r, 200, undefined, 'phone polls executed command');
        assert.equal(r.body.command.executed, true);
        assert.equal(r.body.command.receipt.kind, 'prompt_created');
        assert.equal(r.body.command.displayStatus, 'executed');
        assert.equal(r.body.view.executed, true);

        // A later duplicate execute is rejected and still creates no second prompt.
        r = await request(app, 'POST', executeUrl, {
          cookie: owner.cookie, body: { confirm: true, projectId }, log,
        });
        expectCode(r, 409, 'command_already_settled', 'sequential duplicate execute');
        assert.equal(promptRowsFor(derivedCommandId).length, 1, 'duplicate execute created no second prompt');

        // --- offline pending: never reported executed; idempotent on reconnect
        const cmd2 = 'w340-offline-pending';
        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
          token: phone.credential,
          body: {
            connectionId: phone.connectionId, clientCommandId: cmd2, kind: 'submit_prompt',
            payload: { prompt: 'W340 offline pending must never execute' },
          },
          log,
        });
        expectCode(r, 200, undefined, 'second pending command accepted');
        expectPendingNotExecuted(r.body.command, 'offline pending command accepted');

        r = await request(app, 'DELETE', '/api/v1/remote-mobile/session', {
          token: phone.credential, body: { connectionId: phone.connectionId }, log,
        });
        expectCode(r, 200, undefined, 'phone disconnects/logs out');
        assert.equal(r.body.disconnected, true);

        r = await request(app, 'GET',
          `/api/v1/remote-mobile/commands?connectionId=${phone.connectionId}&clientCommandId=${cmd2}`,
          { token: phone.credential, log });
        expectCode(r, 200, undefined, 'offline command view remains readable');
        expectPendingNotExecuted(r.body.command, 'offline command view');
        assert.equal(r.body.command.displayStatus, 'not_confirmed',
          'disconnected pending command shows not_confirmed, never executed');
        assert.equal(r.body.view.executed, false);

        // Reconnect mirrors the real phone flow: /sync reconnects, then flush.
        r = await request(app, 'POST', '/api/v1/remote-mobile/sync', {
          token: phone.credential, body: { connectionId: phone.connectionId, lastAckSeq: 0 }, log,
        });
        expectCode(r, 200, undefined, 'reconnect via sync');
        assert.equal(r.body.state, 'connected');
        assert.equal(r.body.viewAvailable, true);

        r = await request(app, 'GET',
          `/api/v1/remote-mobile/commands?connectionId=${phone.connectionId}&clientCommandId=${cmd2}`,
          { token: phone.credential, log });
        expectCode(r, 200, undefined, 'online-after-reconnect command view');
        expectPendingNotExecuted(r.body.command, 'reconnected pending command');
        assert.equal(r.body.command.displayStatus, 'pending_host_receipt',
          'reconnected command waits for a host receipt; it is not executed');

        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
          token: phone.credential,
          body: {
            connectionId: phone.connectionId, clientCommandId: cmd2, kind: 'submit_prompt',
            payload: { prompt: 'W340 offline pending must never execute' },
          },
          log,
        });
        expectCode(r, 200, undefined, 'outbox flush retry keeps the same clientCommandId');
        assert.equal(r.body.command.duplicate, true, 'retry dedupes to the original command');
        expectPendingNotExecuted(r.body.command, 'deduped offline command after reconnect');

        r = await request(app, 'GET', `/api/v1/remote-control/commands?deviceId=${phone.deviceId}`, {
          cookie: owner.cookie, log,
        });
        expectCode(r, 200, undefined, 'owner sees pending offline command');
        let ownerRow = r.body.commands.find((row) => row.clientCommandId === cmd2);
        assert.ok(ownerRow);
        expectPendingNotExecuted(ownerRow, 'owner view of offline pending command');
        assert.equal(ownerRow.status, 'pending');

        // --- a non-owner cannot revoke; the owner revokes while connected ----
        r = await request(app, 'POST', `/api/v1/remote-control/credentials/${phone.credentialId}/revoke`, {
          cookie: other.cookie, body: { reason: 'non-owner must not revoke' }, log,
        });
        expectCode(r, 403, 'authz/forbidden', 'non-owner credential revoke');
        r = await request(app, 'GET', `/api/v1/remote-mobile/session?connectionId=${phone.connectionId}`, {
          token: phone.credential, log,
        });
        expectCode(r, 200, undefined, 'credential still active after failed non-owner revoke');
        assert.equal(r.body.active, true);

        r = await request(app, 'POST', `/api/v1/remote-control/credentials/${phone.credentialId}/revoke`, {
          cookie: owner.cookie, body: { reason: 'W340 validation: revoke while connected' }, log,
        });
        expectCode(r, 200, undefined, 'owner revokes credential while connected');
        assert.ok(r.body.revocation.connectionsClosed.includes(phone.connectionId),
          'revocation closes the live connection');

        for (const [method, path, body] of [
          ['GET', `/api/v1/remote-mobile/commands?connectionId=${phone.connectionId}`],
          ['POST', '/api/v1/remote-mobile/sync', { connectionId: phone.connectionId, lastAckSeq: 0 }],
          ['GET', `/api/v1/remote-mobile/snapshot?connectionId=${phone.connectionId}`],
          ['GET', `/api/v1/remote-mobile/travel-readiness?connectionId=${phone.connectionId}`],
          ['POST', '/api/v1/remote-mobile/commands', {
            connectionId: phone.connectionId, clientCommandId: 'w340-after-revoke',
            kind: 'submit_prompt', payload: { prompt: 'must be blocked after revoke' },
          }],
          ['POST', '/api/v1/remote-mobile/emergency-stop', {
            connectionId: phone.connectionId, clientCommandId: 'w340-emergency-after-revoke',
            scope: { type: 'workspace', id: workspaceId },
          }],
          ['POST', '/api/v1/remote-mobile/session', { connectionId: phone.connectionId }],
          ['POST', '/api/v1/remote-mobile/session', {}],
        ]) {
          r = await request(app, method, path, { token: phone.credential, body, log });
          expectCode(r, 403, 'credential_revoked', `revoked credential: ${method} ${path}`);
        }

        // The deliberate revoke check is a state read (200 active:false), not a
        // data access; the very next data request and any reconnect were blocked.
        r = await request(app, 'GET', `/api/v1/remote-mobile/session?connectionId=${phone.connectionId}`, {
          token: phone.credential, log,
        });
        expectCode(r, 200, undefined, 'revoked credential state read');
        assert.equal(r.body.authenticated, true);
        assert.equal(r.body.active, false);
        assert.equal(r.body.state, 'revoked');
        assert.equal(r.body.connection, null);

        r = await request(app, 'GET', `/api/v1/remote-control/commands?deviceId=${phone.deviceId}`, {
          cookie: owner.cookie, log,
        });
        expectCode(r, 200, undefined, 'owner command history after revoke');
        ownerRow = r.body.commands.find((row) => row.clientCommandId === cmd2);
        assert.ok(ownerRow);
        expectPendingNotExecuted(ownerRow, 'pending command after revoke');
        assert.equal(ownerRow.status, 'pending');
        assert.equal(ownerRow.receipt, null, 'pending command after revoke has no receipt');
        const executedRow = r.body.commands.find((row) => row.clientCommandId === cmd1);
        assert.equal(executedRow.executed, true);
        assert.equal(executedRow.receipt.kind, 'prompt_created');

        // --- emergency stop: revoked credential is denied with no stop row ----
        let stopsBefore = db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c;
        r = await request(app, 'POST', '/api/v1/remote-mobile/emergency-stop', {
          token: phone.credential,
          body: {
            connectionId: phone.connectionId, clientCommandId: 'w340-emergency-revoked-direct',
            scope: { type: 'workspace', id: workspaceId },
          },
          log,
        });
        expectCode(r, 403, 'credential_revoked', 'revoked emergency-capable credential direct stop');
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c, stopsBefore,
          'revoked credential writes no emergency_stops row');

        // --- emergency maps to the existing emergencyControl, scoped by id ---
        const emergencyPhone = await pairPhone(app, {
          cookie: owner.cookie, scopes: ['view', 'emergency_stop'], label: 'W340 scoped emergency phone',
          device: DEVICE('W340 Scoped Emergency Phone'), log, vault, tag: 'emergency',
        });
        r = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
          token: emergencyPhone.credential,
          body: {
            connectionId: emergencyPhone.connectionId, clientCommandId: 'w340-emergency-wrong-route',
            kind: 'emergency_stop', payload: { scope: { type: 'account' } },
          },
          log,
        });
        expectCode(r, 400, 'command_kind_invalid', 'emergency_stop on ordinary command route');
        r = await request(app, 'POST', '/api/v1/remote-mobile/emergency-stop', {
          token: emergencyPhone.credential,
          body: {
            connectionId: emergencyPhone.connectionId, clientCommandId: 'w340-emergency-invalid-scope',
            scope: { type: 'workspace' },
          },
          log,
        });
        expectCode(r, 400, 'emergency_scope_invalid', 'scoped emergency stop without scope id');
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c, stopsBefore,
          'invalid scoped emergency stop writes no stop row');

        r = await request(app, 'POST', '/api/v1/remote-mobile/emergency-stop', {
          token: emergencyPhone.credential,
          body: {
            connectionId: emergencyPhone.connectionId, clientCommandId: 'w340-emergency-workspace',
            scope: { type: 'workspace', id: workspaceId },
          },
          log,
        });
        expectCode(r, 200, undefined, 'valid scoped emergency stop');
        assert.equal(r.body.command.status, 'executed');
        assert.equal(r.body.command.executed, true);
        assert.equal(r.body.command.receipt.source, 'existing_emergency_control');
        assert.equal(r.body.command.receipt.control, 'pause_workspace');
        assert.equal(r.body.command.receipt.persistedBeforeSignals, true);
        assert.equal(r.body.command.receipt.noProcessKill, true);
        assert.equal(r.body.command.emergency.executed, true);
        assert.equal(r.body.command.emergency.remoteWakeSupported, false);
        assert.equal(r.body.command.emergency.offlineEmergencyStopGuaranteed, false);
        const stopRow = db.prepare('SELECT * FROM emergency_stops WHERE id = ?').get(r.body.command.receipt.stopId);
        assert.ok(stopRow, 'existing emergency_stops row persisted');
        assert.equal(stopRow.control, 'pause_workspace');
        assert.equal(stopRow.scope_type, 'workspace');
        assert.equal(stopRow.scope_id, workspaceId);
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c, stopsBefore + 1);

        // Revoke the emergency-capable credential too: its scoped stop is denied
        // and no stop row is written afterwards.
        r = await request(app, 'POST', `/api/v1/remote-control/credentials/${emergencyPhone.credentialId}/revoke`, {
          cookie: owner.cookie, body: { reason: 'W340 validation: revoke emergency phone' }, log,
        });
        expectCode(r, 200, undefined, 'revoke emergency phone');
        const stopsAfterRevoke = db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c;
        r = await request(app, 'POST', '/api/v1/remote-mobile/emergency-stop', {
          token: emergencyPhone.credential,
          body: {
            connectionId: emergencyPhone.connectionId, clientCommandId: 'w340-emergency-after-emergency-revoke',
            scope: { type: 'workspace', id: workspaceId },
          },
          log,
        });
        expectCode(r, 403, 'credential_revoked', 'revoked emergency phone direct stop');
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c, stopsAfterRevoke,
          'revoked emergency phone writes no additional stop row');

        // --- secret scan (DB rows + temp files + audit/command history + log) --
        assertNoSecretAtRest(runtime, ctx.dir, vault, 'T2');
        r = await request(app, 'GET', '/api/v1/remote-control/audit?limit=2000', { cookie: owner.cookie, log });
        expectCode(r, 200, undefined, 'owner audit history read');
        assertNoSecretInText(r.text, vault, 'owner audit history');
        r = await request(app, 'GET', '/api/v1/remote-control/commands?limit=1000', { cookie: owner.cookie, log });
        expectCode(r, 200, undefined, 'owner command history read');
        assertNoSecretInText(r.text, vault, 'owner command history');
        assertNoSecretLeakInResponses(log, vault);
      } finally {
        closeRuntime(ctx);
      }
    });
  } finally {
    await provider.close?.();
  }
});

// ===========================================================================
// 3. FAKE-CLOCK EXPIRY + RATE LIMIT + GAP RESYNC / REPLAY + RESTART
// ===========================================================================
test('V7 mobile negative validation: fake-clock challenge and claim-session expiry, command rate limit with dedupe exemption, gap resync and monotonic replay, restart keeps pending unexecuted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w340-neg-clock-'));
  const dbPath = join(dir, 'w340-clock.db');
  const clock = { now: BASE };
  const extra = {
    v7RemoteConfig: {
      pairingClaimsPerWindow: 100, pairingClaimWindowMs: 60_000,
      commandsPerWindow: 2, commandWindowMs: 60_000,
      approvalsPerWindow: 2, approvalWindowMs: 60_000,
      eventBufferSize: 2, manualMaxAttempts: 2,
    },
  };
  let ctx = makeRuntime({ dir, dbPath, clock, extra });
  try {
    let { runtime } = ctx;
    let app = runtime.app;
    let db = runtime.db;
    assert.equal(existsSync(ctx.tempRepo), true, 'temp repo stand-in exists under the temp dataDir');
    assert.ok(dbPath.startsWith(dir), 'SQLite DB lives under the temp root, not the real repository');

    // --- pairing challenge expiry driven only by the fake v7Now clock --------
    let r = await request(app, 'POST', '/api/v1/remote-control/pairings', {
      body: { scopes: ['view'], label: 'W340 expiring challenge' },
    });
    expectCode(r, 201, undefined, 'create pairing to expire');
    const expiredPairing = r.body.pairing;
    clock.now = BASE + FIVE_MIN + 1;
    r = await request(app, 'POST', '/api/v1/remote-mobile/pairings/claim', {
      body: {
        manualCode: expiredPairing.manualCode, pairingId: expiredPairing.pairingId,
        device: DEVICE('W340 Late Manual Phone'),
      },
    });
    expectCode(r, 410, 'pairing_expired', 'claim an expired manual challenge');
    r = await request(app, 'POST', '/api/v1/remote-mobile/pairings/claim', {
      body: { qrPayload: expiredPairing.qrPayload, device: DEVICE('W340 Late QR Phone') },
    });
    expectCode(r, 410, 'pairing_expired', 'claim an expired QR challenge');
    r = await request(app, 'GET', '/api/v1/remote-control/pairings/pair_missing_w340');
    expectCode(r, 404, 'pairing_not_found', 'unknown pairing after the expiry sweep');

    // --- claim-session expiry driven by the fake clock after owner confirm ---
    const sessionStart = clock.now;
    r = await request(app, 'POST', '/api/v1/remote-control/pairings', {
      body: { scopes: ['view'], label: 'W340 expiring claim session' },
    });
    expectCode(r, 201, undefined, 'create pairing for expiring claim session');
    const expiringSessionPairing = r.body.pairing;
    r = await request(app, 'POST', '/api/v1/remote-mobile/pairings/claim', {
      body: { manualCode: expiringSessionPairing.manualCode, device: DEVICE('W340 Expiring Claim Phone') },
    });
    expectCode(r, 200, undefined, 'claim pairing before its session expires');
    const expiringClaim = r.body.claim;
    const expiringClaimToken = r.body.claimSession.token;
    r = await request(app, 'POST',
      `/api/v1/remote-control/pairings/${expiringSessionPairing.pairingId}/confirm`, {
        body: { deviceFingerprint: expiringClaim.deviceFingerprint, identitySubject: expiringClaim.identity.subject },
      });
    expectCode(r, 200, undefined, 'confirm before claim-session expiry');
    assert.equal(r.body.mobileDelivery.mobileClaim, true);
    clock.now = sessionStart + FIFTEEN_MIN + 1;
    r = await request(app, 'POST', '/api/v1/remote-mobile/pairings/collect', {
      token: expiringClaimToken, body: {},
    });
    expectCode(r, 410, 'pairing_session_expired', 'collect after the claim-session TTL');
    r = await request(app, 'GET', '/api/v1/remote-mobile/pairings/session', { token: expiringClaimToken });
    expectCode(r, 200, undefined, 'expired claim-session status read');
    assert.equal(r.body.status, 'expired');

    // --- command rate limit: 2 per window; dedupe + emergency are exempt -----
    const phone = await pairPhone(app, {
      scopes: ['view', 'submit_prompts', 'emergency_stop'], label: 'W340 rate-limit phone',
      device: DEVICE('W340 Rate-limit Phone'), tag: 'rate',
    });
    const submit = (clientCommandId, prompt) => request(app, 'POST', '/api/v1/remote-mobile/commands', {
      token: phone.credential,
      body: { connectionId: phone.connectionId, clientCommandId, kind: 'submit_prompt', payload: { prompt } },
    });
    r = await submit('w340-rl-1', 'W340 rate-limit prompt one');
    expectCode(r, 200, undefined, 'command 1 of 2 accepted');
    expectPendingNotExecuted(r.body.command, 'rate-limit command one');
    r = await submit('w340-rl-2', 'W340 rate-limit prompt two');
    expectCode(r, 200, undefined, 'command 2 of 2 accepted');
    expectPendingNotExecuted(r.body.command, 'rate-limit command two');
    r = await submit('w340-rl-3', 'W340 rate-limit prompt three');
    expectCode(r, 429, 'rate_limited', 'third command in a 2-per-window bucket');
    assert.equal(r.body.details?.bucket, 'command');
    assert.equal(r.body.details?.limit, 2);
    assert.ok(Number.isFinite(r.body.details?.retryAfterMs) && r.body.details.retryAfterMs > 0);
    assert.ok(Number(r.headers.get('retry-after')) >= 1, '429 carries a Retry-After header');

    // A duplicate of an accepted command is checked before the limiter.
    r = await submit('w340-rl-2', 'W340 rate-limit prompt two');
    expectCode(r, 200, undefined, 'duplicate bypasses the exhausted command limiter');
    assert.equal(r.body.command.duplicate, true);
    expectPendingNotExecuted(r.body.command, 'deduped command');
    // A changed payload for the same id is a conflict, never a new command.
    r = await submit('w340-rl-2', 'W340 conflicting payload for an existing id');
    expectCode(r, 409, 'client_command_id_conflict', 'changed payload after the limiter');
    r = await request(app, 'GET', `/api/v1/remote-mobile/commands?connectionId=${phone.connectionId}`, {
      token: phone.credential,
    });
    expectCode(r, 200, undefined, 'list rate-limited device commands');
    assert.equal(r.body.count, 2, 'the over-limit and conflicting submits created no command');

    // Emergency stop is exempt from the ordinary command limiter by design.
    r = await request(app, 'POST', '/api/v1/remote-mobile/emergency-stop', {
      token: phone.credential,
      body: {
        connectionId: phone.connectionId, clientCommandId: 'w340-rl-emergency',
        scope: { type: 'workspace', id: runtime.bootstrap.workspaceId },
      },
    });
    expectCode(r, 200, undefined, 'emergency stop while the command limiter is exhausted');
    assert.equal(r.body.command.executed, true);
    assert.equal(r.body.command.receipt.control, 'pause_workspace');
    r = await request(app, 'GET', `/api/v1/remote-mobile/commands?connectionId=${phone.connectionId}`, {
      token: phone.credential,
    });
    expectCode(r, 200, undefined, 'command list after exempt emergency stop');
    assert.equal(r.body.count, 3);
    assert.equal(r.body.commands.find((c) => c.clientCommandId === 'w340-rl-1').executed, false);
    assert.equal(r.body.commands.find((c) => c.clientCommandId === 'w340-rl-2').executed, false);

    // --- restart the controlled runtime on the SAME temp DB/dataDir ----------
    try { runtime.db.close(); } catch { /* already closed */ }
    ctx = makeRuntime({ dir, dbPath, clock, extra });
    runtime = ctx.runtime;
    app = runtime.app;
    db = runtime.db;
    r = await request(app, 'GET', `/api/v1/remote-mobile/session?connectionId=${phone.connectionId}`, {
      token: phone.credential,
    });
    expectCode(r, 200, undefined, 'credential session after restart');
    assert.equal(r.body.active, true);
    r = await request(app, 'GET',
      `/api/v1/remote-mobile/commands?connectionId=${phone.connectionId}&clientCommandId=w340-rl-1`, {
        token: phone.credential,
      });
    expectCode(r, 200, undefined, 'pending command view after restart');
    expectPendingNotExecuted(r.body.command, 'pending command after restart');
    assert.equal(r.body.command.displayStatus, 'pending_host_receipt');
    // The replayed fingerprint map still dedupes the same payload after restart.
    r = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
      token: phone.credential,
      body: {
        connectionId: phone.connectionId, clientCommandId: 'w340-rl-1', kind: 'submit_prompt',
        payload: { prompt: 'W340 rate-limit prompt one' },
      },
    });
    expectCode(r, 200, undefined, 'idempotent retry after restart');
    assert.equal(r.body.command.duplicate, true);
    expectPendingNotExecuted(r.body.command, 'deduped command after restart');
    r = await request(app, 'GET', `/api/v1/remote-control/commands?deviceId=${phone.deviceId}`);
    expectCode(r, 200, undefined, 'owner command list after restart');
    const restartedOwnerRow = r.body.commands.find((row) => row.clientCommandId === 'w340-rl-1');
    assert.ok(restartedOwnerRow);
    expectPendingNotExecuted(restartedOwnerRow, 'owner view of pending command after restart');
    assert.equal(restartedOwnerRow.receipt, null, 'restart never invents a receipt');

    // --- replay / gap resync: buffer size 2, three new events → gap ----------
    let sync = await request(app, 'POST', '/api/v1/remote-mobile/sync', {
      token: phone.credential, body: { connectionId: phone.connectionId, lastAckSeq: 0 },
    });
    expectCode(sync, 200, undefined, 'baseline sync');
    assert.equal(sync.body.gap, false);
    assert.equal(sync.body.viewAvailable, true);
    const baselineSeq = sync.body.latestSeq;
    assert.ok(Number.isInteger(baselineSeq) && baselineSeq >= 1, 'there is at least one sequenced event');

    for (let n = 1; n <= 3; n += 1) {
      r = await request(app, 'POST', '/api/v1/remote-control/events', {
        body: { type: 'progress', payload: { n, note: `W340 synthetic progress ${n}` } },
      });
      expectCode(r, 201, undefined, `publish event ${n} beyond the retention window`);
    }
    const latestAfterGap = baselineSeq + 3;
    sync = await request(app, 'POST', '/api/v1/remote-mobile/sync', {
      token: phone.credential, body: { connectionId: phone.connectionId, lastAckSeq: baselineSeq },
    });
    expectCode(sync, 200, undefined, 'sync across a retention gap');
    assert.equal(sync.body.gap, true, 'missed events are surfaced as a gap');
    assert.equal(sync.body.resyncRequired, true);
    assert.deepEqual(sync.body.replayed, [], 'a gap never silently skips missed events');
    assert.ok(sync.body.snapshot, 'a gap always supplies a fresh snapshot for resync');
    assert.equal(sync.body.latestSeq, latestAfterGap);

    // The caller acknowledges the fresh snapshot sequence, then new events
    // replay contiguously; acks are monotonic both ways.
    r = await request(app, 'POST', '/api/v1/remote-mobile/events/ack', {
      token: phone.credential, body: { connectionId: phone.connectionId, seq: latestAfterGap },
    });
    expectCode(r, 200, undefined, 'ack the gap-resync snapshot sequence');
    assert.equal(r.body.advanced, true);
    assert.equal(r.body.acknowledgedSeq, latestAfterGap);
    r = await request(app, 'POST', '/api/v1/remote-mobile/events/ack', {
      token: phone.credential, body: { connectionId: phone.connectionId, seq: latestAfterGap - 1 },
    });
    expectCode(r, 200, undefined, 'acknowledging a lower sequence');
    assert.equal(r.body.advanced, false, 'acks are monotonic; a lower seq never moves the cursor');
    assert.equal(r.body.acknowledgedSeq, latestAfterGap);

    const rawEventMarker = 'w340-secret-marker-should-be-redacted';
    r = await request(app, 'POST', '/api/v1/remote-control/events', {
      body: { type: 'progress', payload: { note: `Bearer ${rawEventMarker}` } },
    });
    expectCode(r, 201, undefined, 'publish a secret-shaped event payload');
    sync = await request(app, 'POST', '/api/v1/remote-mobile/sync', {
      token: phone.credential, body: { connectionId: phone.connectionId, lastAckSeq: latestAfterGap },
    });
    expectCode(sync, 200, undefined, 'contiguous replay after the gap was resynced');
    assert.equal(sync.body.gap, false);
    assert.equal(sync.body.replayedCount, 1);
    assert.equal(sync.body.replayed[0].seq, latestAfterGap + 1);
    assert.ok(!JSON.stringify(sync.body.replayed).includes(rawEventMarker),
      'event payload secrets are redacted before replay');
    r = await request(app, 'POST', '/api/v1/remote-mobile/events/ack', {
      token: phone.credential, body: { connectionId: phone.connectionId, seq: latestAfterGap + 1 },
    });
    expectCode(r, 200, undefined, 'ack the replayed event');
    assert.equal(r.body.advanced, true);
    sync = await request(app, 'POST', '/api/v1/remote-mobile/sync', {
      token: phone.credential, body: { connectionId: phone.connectionId, lastAckSeq: latestAfterGap + 1 },
    });
    expectCode(sync, 200, undefined, 'sync after acknowledging everything');
    assert.equal(sync.body.replayedCount, 0);
    assert.equal(sync.body.gap, false);

    // Invalid sequence cursors are 400, never clamped/skipped.
    sync = await request(app, 'POST', '/api/v1/remote-mobile/sync', {
      token: phone.credential, body: { connectionId: phone.connectionId, lastAckSeq: 999_999 },
    });
    expectCode(sync, 400, 'sequence_invalid', 'sync lastAckSeq greater than latestSeq');
    r = await request(app, 'POST', '/api/v1/remote-mobile/events/ack', {
      token: phone.credential, body: { connectionId: phone.connectionId, seq: 999_999 },
    });
    expectCode(r, 400, 'sequence_invalid', 'events ack seq greater than latestSeq');
    r = await request(app, 'POST', '/api/v1/remote-mobile/events/ack', {
      token: phone.credential, body: { connectionId: phone.connectionId, seq: -1 },
    });
    expectCode(r, 400, 'sequence_invalid', 'negative events ack seq');

    // Unknown connectionId is 404 on the replay path too (no hint leak).
    r = await request(app, 'POST', '/api/v1/remote-mobile/sync', {
      token: phone.credential, body: { connectionId: 'conn_missing_w340', lastAckSeq: 0 },
    });
    expectCode(r, 404, 'connection_not_found', 'unknown connectionId on sync');
    r = await request(app, 'POST', '/api/v1/remote-mobile/events/ack', {
      token: phone.credential, body: { connectionId: 'conn_missing_w340', seq: 0 },
    });
    expectCode(r, 404, 'connection_not_found', 'unknown connectionId on events ack');
  } finally {
    try { closeRuntime(ctx); } finally {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
});

// ===========================================================================
// 4. PAIRING-CLAIM RATE LIMIT (1 claim per window) + RECOVERY
// ===========================================================================
test('V7 mobile negative validation: pairing-claim rate limit is enforced per client key and recovers after its window', async () => {
  const clock = { now: BASE };
  const ctx = makeRuntime({
    clock,
    extra: { v7RemoteConfig: { pairingClaimsPerWindow: 1, pairingClaimWindowMs: 60_000 } },
  });
  try {
    const { app } = ctx.runtime;
    let r = await request(app, 'POST', '/api/v1/remote-control/pairings', {
      body: { scopes: ['view'], label: 'W340 claim-rate one' },
    });
    expectCode(r, 201, undefined, 'create first pairing');
    const first = r.body.pairing;
    r = await request(app, 'POST', '/api/v1/remote-mobile/pairings/claim', {
      body: { manualCode: first.manualCode, device: DEVICE('W340 Claim One') },
    });
    expectCode(r, 200, undefined, 'first claim consumes the one-claim window');
    assert.ok(r.body.claimSession.token);

    r = await request(app, 'POST', '/api/v1/remote-control/pairings', {
      body: { scopes: ['view'], label: 'W340 claim-rate two' },
    });
    expectCode(r, 201, undefined, 'create second pairing');
    const second = r.body.pairing;
    r = await request(app, 'POST', '/api/v1/remote-mobile/pairings/claim', {
      body: { manualCode: second.manualCode, device: DEVICE('W340 Claim Two') },
    });
    expectCode(r, 429, 'rate_limited', 'second claim inside a one-claim window');
    assert.equal(r.body.details?.bucket, 'pairing');
    assert.equal(r.body.details?.limit, 1);
    assert.ok(Number.isFinite(r.body.details?.retryAfterMs) && r.body.details.retryAfterMs > 0);
    assert.ok(Number(r.headers.get('retry-after')) >= 1, 'pairing 429 carries Retry-After');
    assert.equal(r.body.claimSession, undefined, 'limiter rejection issues no claim-session token');

    // A different proof is also limited on the same client key (ip:loopback in
    // app.request), and the not-yet-claimed challenge can be used after the window.
    clock.now += 60_001;
    r = await request(app, 'POST', '/api/v1/remote-mobile/pairings/claim', {
      body: { qrPayload: second.qrPayload, device: DEVICE('W340 Claim Two QR') },
    });
    expectCode(r, 200, undefined, 'claim succeeds again after the window');
    assert.ok(r.body.claimSession.token);
  } finally {
    closeRuntime(ctx);
  }
});
