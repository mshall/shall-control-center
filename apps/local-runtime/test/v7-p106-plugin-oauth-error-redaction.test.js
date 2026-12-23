// SW-399 / P1-06 — OAuth callback providerError redaction (fixes SW-382-F1).
//
// Boots the REAL runtime with a temp SQLite database and a temp dataDir so the
// real plugin-connections.json metadata store is active. The real begin and
// callback routes are exercised with an injected provider flow/verify seam and
// an in-memory vault: no vendor host is contacted and no real credential is
// used. Every token-shaped string below is assembled at runtime so no literal
// credential-shaped fixture is committed (tracked-tree secret scan stays clean).
//
// Verified surfaces: callback JSON, plugin-connections.json state audit,
// plugin events HTTP route, SQLite bytes/rows, dataDir files and console logs.
// A harmless provider error (access_denied / server_error /
// temporarily_unavailable) is still preserved; state CSRF/single-use behavior
// is unchanged (bad state is rejected without consuming the valid attempt).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../src/app.js';
import {
  PROVIDER_FLOW_CONFIGS, configureProviderFlow,
} from '../../../packages/shall-plugins/src/connection-lifecycle.js';
import {
  createCredentialVault, createMemoryCredentialStore,
} from '../../../packages/shall-plugins/src/secure-store-contract.js';

const PROVIDER = 'github';
const FIXTURE_BASE = 'http://127.0.0.1:43189';
const RETURN_TARGET = Object.freeze({ windowId: 'w399-redaction-window', route: '/plugins?tab=connected' });

// Synthetic credential-shaped callback error values, assembled at runtime.
function tokenForms() {
  return {
    githubPat: ['ghp_', 'A1b2C3d4E5f6'.repeat(3)].join(''),
    githubFineGrained: ['github_pat_', 'w399', 'Synthetic', '0123456789abcdef'].join('_'),
    bearer: ['Bearer ', 'w399', 'bearer', 'synthetic', '0123456789abcdef'].join('-'),
    jwt: [
      'eyJhbGciOiJIUzI1NiJ9',
      'eyJzdWIiOiJ3Mzk5LXN5bnRoZXRpYyJ9',
      'w399SyntheticSignature_0123456789abcdef',
    ].join('.'),
    urlCredentials: ['https://w399-user:', 'S3cretValue0123456789', '@example.invalid/callback'].join(''),
    urlTokenQuery: ['https://example.invalid/callback?access_token=', 'w399token0123456789abcdef'].join(''),
    keyValue: ['access_token=', 'w399token0123456789abcdef'].join(''),
  };
}

function fixtureFlow() {
  return configureProviderFlow(PROVIDER_FLOW_CONFIGS[PROVIDER], {
    clientId: 'w399-public-client-id',
    redirectUri: `${FIXTURE_BASE}/api/v1/plugins/connections/${PROVIDER}/callback`,
  });
}

function fixtureVerify() {
  let verifierCalls = 0;
  const verify = async ({ flow }) => {
    verifierCalls += 1;
    return {
      identity: { subject: 'w399-github-subject', displayName: 'W399 GitHub Owner', username: 'w399-github' },
      grantedScopes: [...flow.scopes.requested],
      credentials: { accessToken: 'w399-fixture-access-token-0001' },
      expiresIn: 3600,
    };
  };
  return { verify, calls: () => verifierCalls };
}

function bootRuntime(dir) {
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const store = createMemoryCredentialStore();
  const verifier = fixtureVerify();
  const runtime = createApp({
    dbPath: join(dir, 'runtime.sqlite'),
    dataDir,
    autoStartScheduler: false,
    pluginHealthTimeoutMs: 50,
    pluginHealthCacheTtlMs: 0,
    pluginConnectionFlows: [fixtureFlow()],
    pluginConnectionVerify: verifier.verify,
    pluginConnectionVaultFactory: () => createCredentialVault({ store }),
  });
  return { runtime, dataDir, verifier };
}

async function call(app, method, path, { body } = {}) {
  const init = { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}) } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await app.request(/^https?:\/\//.test(path) ? path : `http://localhost${path}`, init);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  return { res, status: res.status, text, json };
}

async function begin(app) {
  const result = await call(app, 'POST', `/api/v1/plugins/connections/${PROVIDER}/begin`, {
    body: { returnTarget: RETURN_TARGET },
  });
  assert.equal(result.status, 200, `begin: ${result.text.slice(0, 300)}`);
  assert.equal(result.json.ok, true);
  return new URL(result.json.authorizationUrl).searchParams.get('state');
}

function callbackWith(app, params) {
  const url = new URL(`${FIXTURE_BASE}/api/v1/plugins/connections/${PROVIDER}/callback`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return call(app, 'GET', url.toString());
}

function walkFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

function assertNoSecretInDir(dir, secret, label) {
  for (const file of walkFiles(dir)) {
    const bytes = readFileSync(file);
    assert.equal(bytes.includes(Buffer.from(secret)), false, `${label}: ${file} must not contain the secret`);
  }
}

function assertNoSecretInDatabase(db, secret, label) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  for (const { name } of tables) {
    const escaped = String(name).replace(/"/g, '""');
    let rows;
    try { rows = db.prepare(`SELECT * FROM "${escaped}"`).all(); } catch { continue; }
    const text = JSON.stringify(rows, (_key, value) => (value && value.type === 'Buffer' ? Buffer.from(value.data).toString('base64') : value));
    assert.equal(text.includes(secret), false, `${label}: SQLite table ${name} must not contain the secret`);
  }
}

function captureConsole() {
  const lines = [];
  const names = ['log', 'info', 'warn', 'error', 'debug'];
  const original = {};
  for (const name of names) {
    original[name] = console[name];
    console[name] = (...args) => {
      lines.push(args.map((arg) => (typeof arg === 'string' ? arg : (() => { try { return JSON.stringify(arg); } catch { return String(arg); } })())).join(' '));
      original[name](...args);
    };
  }
  return {
    lines,
    restore() { for (const name of names) console[name] = original[name]; },
  };
}

function failedAuditEntries(meta) {
  const out = [];
  for (const scope of meta.scopes || []) {
    for (const entry of scope?.state?.audit || []) {
      if (entry && entry.type === 'authorization_failed') out.push(entry);
    }
  }
  return out;
}

test('SW-399: credential-shaped OAuth callback errors are redacted before the API response and plugin-connections.json audit; events, SQLite and logs stay clean', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w399-p106-redaction-'));
  t.after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });
  assert.ok(resolve(dir).startsWith(resolve(tmpdir())), 'temp dir must live under tmpdir');
  const { runtime, dataDir } = bootRuntime(dir);
  t.after(() => { try { runtime.db.close(); } catch { /* closed */ } });

  const metaPath = join(dataDir, 'plugin-connections.json');
  const forms = tokenForms();

  for (const [name, secret] of Object.entries(forms)) {
    const state = await begin(runtime.app);
    const before = readFileSync(metaPath, 'utf8');
    const consoleCapture = captureConsole();
    let failed;
    try {
      failed = await callbackWith(runtime.app, { state, error: secret });
    } finally {
      consoleCapture.restore();
    }
    assert.equal(failed.status, 502, `${name}: callback provider error must be 502`);
    assert.equal(failed.json.code, 'authorization_failed', `${name}: generic code is preserved`);
    assert.equal(failed.json.ok, false);
    assert.equal(failed.json.error.details.providerError, 'provider_error', `${name}: token-shaped providerError must collapse to provider_error`);
    assert.equal(failed.text.includes(secret), false, `${name}: response text must not contain the secret`);
    assert.equal(JSON.stringify(failed.json).includes(secret), false, `${name}: response JSON must not contain the secret`);
    assert.equal(failed.res.headers.get('cache-control'), 'no-store', `${name}: response remains no-store`);

    // The metadata file is persisted on callback; the audit entry for this
    // attempt carries the generic code, never the callback value.
    const metaText = readFileSync(metaPath, 'utf8');
    assert.equal(metaText.includes(secret), false, `${name}: plugin-connections.json must not contain the secret`);
    assert.notEqual(metaText, before, `${name}: the callback result was persisted`);
    const meta = JSON.parse(metaText);
    const failedEntries = failedAuditEntries(meta);
    assert.ok(failedEntries.some((entry) => entry.providerError === 'provider_error'), `${name}: audit records provider_error`);
    assert.equal(failedEntries.some((entry) => entry.providerError === secret), false, `${name}: audit must not record the secret`);
    assert.equal(failedEntries.some((entry) => typeof entry.providerError === 'string' && entry.providerError.includes(secret)), false, `${name}: audit must not contain the secret`);
    assert.ok(JSON.stringify(meta).includes('authorization_started'), `${name}: begin audit entry remains`);

    // Events route, SQLite (all tables + raw bytes) and every dataDir file.
    // No plugin named after the provider is installed in this fresh runtime,
    // so the canonical events route may be 404; either way its body is clean.
    const events = await call(runtime.app, 'GET', `/api/v1/plugins/${PROVIDER}/events`);
    assert.ok(events.status === 200 || events.status === 404, `${name}: unexpected plugin events status ${events.status}`);
    assert.equal(events.text.includes(secret), false, `${name}: plugin events API must not contain the secret`);
    assertNoSecretInDatabase(runtime.db, secret, name);
    const dbBytes = readFileSync(join(dir, 'runtime.sqlite'));
    assert.equal(dbBytes.includes(Buffer.from(secret)), false, `${name}: SQLite bytes must not contain the secret`);
    assertNoSecretInDir(dataDir, secret, name);
    assert.equal(consoleCapture.lines.join('\n').includes(secret), false, `${name}: console log lines must not contain the secret`);

    // No account was connected by a failed provider callback.
    const conns = await call(runtime.app, 'GET', '/api/v1/plugins/connections');
    assert.equal(conns.status, 200, `${name}: connections list ${conns.status}`);
    assert.equal(conns.json.connections.length, 0, `${name}: failed callback creates no connection`);
    assert.equal(conns.text.includes(secret), false, `${name}: connections API must not contain the secret`);
  }

  // Durable state after the loop: exactly one generic providerError per failed
  // attempt, all with the safe code.
  const finalAudit = failedAuditEntries(JSON.parse(readFileSync(metaPath, 'utf8')));
  assert.equal(finalAudit.length, Object.keys(forms).length, 'each failed attempt left one failed audit entry');
  assert.ok(finalAudit.every((entry) => entry.providerError === 'provider_error'), 'all persisted providerError values are generic');
});

test('SW-399: harmless provider errors are preserved and state CSRF/single-use checks are unchanged', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w399-p106-harmless-'));
  t.after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });
  const { runtime, dataDir, verifier } = bootRuntime(dir);
  t.after(() => { try { runtime.db.close(); } catch { /* closed */ } });
  const metaPath = join(dataDir, 'plugin-connections.json');

  // Harmless provider errors keep their useful codes in the response + audit.
  const deniedState = await begin(runtime.app);
  const denied = await callbackWith(runtime.app, { state: deniedState, error: 'access_denied' });
  assert.equal(denied.status, 403, denied.text);
  assert.equal(denied.json.code, 'authorization_denied');
  for (const harmless of ['server_error', 'temporarily_unavailable', 'invalid_request']) {
    const state = await begin(runtime.app);
    const result = await callbackWith(runtime.app, { state, error: harmless });
    assert.equal(result.status, 502, `${harmless}: ${result.text}`);
    assert.equal(result.json.code, 'authorization_failed');
    assert.equal(result.json.error.details.providerError, harmless, `${harmless} must be preserved`);
  }
  let metaText = readFileSync(metaPath, 'utf8');
  const meta = JSON.parse(metaText);
  const allAudit = (meta.scopes || []).flatMap((scope) => scope?.state?.audit || []);
  assert.ok(allAudit.some((entry) => entry.type === 'authorization_denied' && entry.providerError === 'access_denied'), 'denied code remains in the audit');
  for (const harmless of ['server_error', 'temporarily_unavailable', 'invalid_request']) {
    assert.ok(allAudit.some((entry) => entry.type === 'authorization_failed' && entry.providerError === harmless), `${harmless} remains in the audit`);
  }
  // A non-code message is still collapsed to the generic code (no free text).
  const textState = await begin(runtime.app);
  const textError = await callbackWith(runtime.app, { state: textState, error: 'the provider is temporarily unavailable' });
  assert.equal(textError.status, 502);
  assert.equal(textError.json.error.details.providerError, 'provider_error');
  metaText = readFileSync(metaPath, 'utf8');
  assert.equal(metaText.includes('the provider is temporarily unavailable'), false, 'free-text provider error is not echoed or persisted');

  // Wrong state is rejected without consuming the valid attempt, and a
  // token-shaped error on a wrong state is not reflected or persisted.
  const csrfSecret = ['ghp_', 'Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4'].join('');
  const validState = await begin(runtime.app);
  const wrongState = await callbackWith(runtime.app, { state: 'w399-not-the-issued-state', error: csrfSecret });
  assert.equal(wrongState.status, 400, wrongState.text);
  assert.equal(wrongState.json.code, 'state_mismatch');
  assert.equal(wrongState.text.includes(csrfSecret), false, 'wrong-state response must not echo the token');
  assert.equal(verifier.calls(), 0, 'wrong state never calls the verifier');
  metaText = readFileSync(metaPath, 'utf8');
  assert.equal(metaText.includes(csrfSecret), false, 'wrong-state callback must not persist the token');

  const missingState = await callbackWith(runtime.app, { error: csrfSecret });
  assert.equal(missingState.status, 400, missingState.text);
  assert.equal(missingState.json.code, 'missing_state');
  assert.equal(missingState.text.includes(csrfSecret), false, 'missing-state response must not echo the token');

  // The still-valid issued state can complete exactly once afterwards.
  const done = await callbackWith(runtime.app, { state: validState, code: 'w399-fixture-code' });
  assert.equal(done.status, 200, done.text.slice(0, 300));
  assert.equal(done.json.ok, true);
  assert.equal(verifier.calls(), 1, 'valid state reaches the verifier once');
  const replay = await callbackWith(runtime.app, { state: validState, code: 'w399-fixture-code' });
  assert.equal(replay.status, 409, replay.text);
  assert.equal(replay.json.code, 'attempt_replayed');
  assert.equal(verifier.calls(), 1, 'replayed state does not call the verifier again');
});

test('SW-399: hydration re-sanitises a legacy persisted providerError before re-export', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w399-p106-hydrate-'));
  t.after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });
  const first = bootRuntime(dir);
  const metaPath = join(first.dataDir, 'plugin-connections.json');
  const secret = ['ghp_', 'Legacy1234567890'.repeat(2)].join('');

  const state = await begin(first.runtime.app);
  const failed = await callbackWith(first.runtime.app, { state, error: secret });
  assert.equal(failed.status, 502);
  assert.equal(failed.json.error.details.providerError, 'provider_error');
  first.runtime.db.close();

  // Simulate metadata written before SW-399: put the raw value back into the
  // persisted audit entry, as the old lifecycle would have saved it.
  const legacy = JSON.parse(readFileSync(metaPath, 'utf8'));
  let patched = 0;
  for (const scope of legacy.scopes || []) {
    for (const entry of scope?.state?.audit || []) {
      if (entry && entry.type === 'authorization_failed' && entry.providerError === 'provider_error') {
        entry.providerError = secret;
        patched += 1;
      }
    }
  }
  assert.ok(patched >= 1, 'a persisted failed audit entry was found to mutate');
  writeFileSync(metaPath, JSON.stringify(legacy));

  // Boot again on the same DB/dataDir: hydrateState runs on load.
  const second = createApp({
    dbPath: join(dir, 'runtime.sqlite'),
    dataDir: first.dataDir,
    autoStartScheduler: false,
    pluginHealthTimeoutMs: 50,
    pluginHealthCacheTtlMs: 0,
    pluginConnectionFlows: [fixtureFlow()],
    pluginConnectionVerify: fixtureVerify().verify,
    pluginConnectionVaultFactory: (() => {
      const store = createMemoryCredentialStore();
      return () => createCredentialVault({ store });
    })(),
  });
  t.after(() => { try { second.db.close(); } catch { /* closed */ } });

  // Any persistence (a new begin) re-exports the hydrated audit.
  const nextState = await begin(second.app);
  assert.ok(nextState, 'new authorization begins after restart');
  const rewritten = readFileSync(metaPath, 'utf8');
  assert.equal(rewritten.includes(secret), false, 'hydration must drop the legacy raw providerError before re-export');
  const after = JSON.parse(rewritten);
  const entries = failedAuditEntries(after);
  assert.ok(entries.length >= 1);
  assert.ok(entries.every((entry) => entry.providerError === 'provider_error'), 'hydrated providerError becomes the generic code');
});
