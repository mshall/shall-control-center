// V6.2 — real-relay wiring for the approval-gated QR pairing bootstrap.
// These tests exercise `createRelayApp`/`startRelay` (not the module in isolation).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { once } from 'node:events';
import { openStore, migrate } from '@shall/shall-store';
import { DeviceService } from '@shall/shall-device';
import { ApprovalService } from '@shall/shall-policy';
import { verifyRemoteSession } from '@shall/shall-remote';
import { createRelayApp, startRelay, resolveRelayCookieSecure } from '../src/server.js';

const PUBLIC_PAIRING_PATHS = [
  '/api/v1/remote/pair/claim',
  '/api/v1/remote/pair/status',
  '/api/v1/remote/pair/complete',
];

function seed(db) {
  db.exec(`
    INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
  `);
}

function setup({ cookieSecure = false } = {}) {
  const db = openStore(':memory:');
  migrate(db);
  seed(db);
  const devices = new DeviceService(db);
  const token = devices.createPairingToken({ userId: 'u1', label: 'Mobile remote', permissionProfile: 'operator' });
  const proxyCalls = [];
  const fetchImpl = async (url, init = {}) => {
    proxyCalls.push({ url: String(url), method: init.method, headers: new Headers(init.headers) });
    return new Response(JSON.stringify({ proxied: true }), {
      status: 200,
      headers: { 'content-type': 'application/json', 'x-upstream': 'authoritative' },
    });
  };
  const app = createRelayApp({ db, runtimeUrl: 'http://127.0.0.1:3995', fetchImpl, cookieSecure });
  const request = (path, { method = 'GET', body, headers = {} } = {}) => app.request(`http://localhost${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
  const post = (path, body, headers = {}) => request(path, { method: 'POST', body, headers });
  return { db, devices, token, proxyCalls, app, request, post };
}

const count = (db, table) => Number(db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c);
const cookieValue = (setCookie) => /^shall_remote_session=([^;]+)/.exec(setCookie ?? '')?.[1];

function approve(requestId, db) {
  const approval = db.prepare("SELECT id FROM approvals WHERE kind = 'remote_device_pairing' AND scope_id = ?").get(requestId);
  assert.ok(approval, 'the QR claim must create an approvals row for the existing inbox');
  return new ApprovalService(db).decide(approval.id, { decision: 'approved', decidedBy: 'u1' });
}

async function claim(ctx, { token = ctx.token, name = 'My iPhone', headers = {} } = {}) {
  const res = await ctx.post('/api/v1/remote/pair/claim', { code: token.code, name }, headers);
  return { res, body: await res.json() };
}

async function completeApproved(ctx, { token = ctx.token, name = 'My iPhone', headers = {} } = {}) {
  const { res: claimRes, body: claimed } = await claim(ctx, { token, name, headers });
  assert.equal(claimRes.status, 201);
  approve(claimed.requestId, ctx.db);
  const res = await ctx.post('/api/v1/remote/pair/complete', { requestId: claimed.requestId, pollToken: claimed.pollToken }, headers);
  return { claim: claimed, res };
}

test('wired relay: claim is public, pending complete is 202, only owner approval yields a session cookie', async () => {
  const ctx = setup();
  try {
    let res = await ctx.post('/api/v1/remote/pair/claim', { code: ctx.token.code, name: 'My iPhone' }, {
      'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
    });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('set-cookie'), null, 'claim must not issue a session cookie');
    const claimed = await res.json();
    assert.equal(claimed.status, 'pending');
    assert.equal(claimed.permissionProfile, 'operator');
    assert.ok(claimed.requestId && claimed.pollToken);
    assert.equal(JSON.stringify(claimed).includes('session'), false);
    assert.equal(ctx.proxyCalls.length, 0, 'the public bootstrap must never be proxied to the runtime');
    assert.equal(count(ctx.db, 'devices'), 0, 'no device before approval');
    assert.equal(count(ctx.db, 'remote_sessions'), 0, 'no session before approval');

    res = await ctx.post('/api/v1/remote/pair/status', { requestId: claimed.requestId, pollToken: claimed.pollToken });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('set-cookie'), null);
    assert.deepEqual(await res.json(), { status: 'pending', expiresAt: claimed.expiresAt });

    res = await ctx.post('/api/v1/remote/pair/complete', { requestId: claimed.requestId, pollToken: claimed.pollToken });
    assert.equal(res.status, 202);
    assert.equal(res.headers.get('retry-after'), '2');
    assert.equal(res.headers.get('set-cookie'), null);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await res.json(), { status: 'pending', retryAfterSeconds: 2 });
    assert.equal(count(ctx.db, 'devices'), 0);
    assert.equal(count(ctx.db, 'remote_sessions'), 0);

    // Owner approval uses the existing approvals row/service (runtime inbox path).
    const decided = approve(claimed.requestId, ctx.db);
    assert.equal(decided.status, 'approved');
    res = await ctx.post('/api/v1/remote/pair/status', { requestId: claimed.requestId, pollToken: claimed.pollToken });
    assert.equal((await res.json()).status, 'approved');

    res = await ctx.post('/api/v1/remote/pair/complete', { requestId: claimed.requestId, pollToken: claimed.pollToken });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const setCookie = res.headers.get('set-cookie');
    assert.match(setCookie, /^shall_remote_session=[A-Za-z0-9_-]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+$/);
    assert.ok(!setCookie.includes('; Secure'), 'Secure stays opt-in: the relay can run on private HTTP');
    const body = await res.json();
    assert.equal(body.paired, true);
    assert.equal(body.permissionProfile, 'operator');
    const sessionToken = cookieValue(setCookie);
    assert.ok(sessionToken && sessionToken.length >= 40);
    assert.ok(!JSON.stringify(body).includes(sessionToken), 'the session token must only travel in the HttpOnly cookie');
    const verified = verifyRemoteSession(ctx.db, sessionToken, { touch: false });
    assert.equal(verified.ok, true);
    assert.equal(verified.deviceId, body.deviceId);
    assert.equal(verified.permissionProfile, 'operator');
    assert.equal(count(ctx.db, 'devices'), 1);
    assert.equal(count(ctx.db, 'remote_sessions'), 1);
    const device = ctx.db.prepare('SELECT * FROM devices WHERE id = ?').get(body.deviceId);
    assert.equal(device.name, 'My iPhone');
    assert.equal(device.os, 'ios', 'platform comes from the User-Agent header, not the client body');
    assert.equal(device.public_key, null, 'browser pairing is cookie-session only');

    // Exactly once: replaying complete does not mint another device/session.
    res = await ctx.post('/api/v1/remote/pair/complete', { requestId: claimed.requestId, pollToken: claimed.pollToken });
    assert.equal(res.status, 409);
    assert.equal(res.headers.get('set-cookie'), null);
    assert.equal(count(ctx.db, 'devices'), 1);
    assert.equal(count(ctx.db, 'remote_sessions'), 1);
    assert.equal(ctx.proxyCalls.length, 0);
  } finally { ctx.db.close(); }
});

test('legacy browser pair POST is retired with a clear 410 and never consumes the pairing code', async () => {
  const ctx = setup();
  try {
    const res = await ctx.post('/api/v1/remote/pair', { code: ctx.token.code, name: 'Old cached PWA' });
    assert.equal(res.status, 410);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('set-cookie'), null);
    const body = await res.json();
    assert.equal(body.code, 'LEGACY_PAIRING_REMOVED');
    assert.equal(body.migrateTo, '/pair');
    assert.match(body.error, /approval/i);
    assert.match(body.error, /reload/i);
    assert.equal(count(ctx.db, 'devices'), 0);
    assert.equal(count(ctx.db, 'remote_sessions'), 0);
    assert.equal(ctx.proxyCalls.length, 0);

    // The gate did not consume the code: the approval-gated flow can still claim it.
    const claimed = await claim(ctx, { name: 'New PWA' });
    assert.equal(claimed.res.status, 201);
    assert.equal(claimed.body.status, 'pending');
    assert.equal(count(ctx.db, 'devices'), 0);
  } finally { ctx.db.close(); }
});

test('only exact public bootstrap POSTs bypass auth; variants stay gated, Node enroll still proxies', async () => {
  const ctx = setup();
  try {
    // Any other method on the three paths still requires a session and is not proxied.
    for (const path of PUBLIC_PAIRING_PATHS) {
      const res = await ctx.request(path);
      assert.equal(res.status, 401, `GET ${path} must not be public`);
      assert.equal(res.headers.get('set-cookie'), null);
    }
    for (const path of [...PUBLIC_PAIRING_PATHS.map((p) => `${p}/`), '/api/v1/remote/pair/claim/extra', '/api/v1/remote/pair/Claim']) {
      const res = await ctx.request(path, { method: 'POST', body: { code: ctx.token.code, name: 'Phone' } });
      assert.equal(res.status, 401, `POST ${path} must not inherit the public skip`);
    }
    assert.equal((await ctx.request('/api/v1/remote/pair/claim', { method: 'PUT', body: {} })).status, 401);
    assert.equal((await ctx.request('/api/v1/remote/pair', { method: 'GET' })).status, 401);
    assert.equal((await ctx.request('/api/v1/progress')).status, 401);
    assert.equal(ctx.proxyCalls.length, 0, 'unauthenticated requests must never reach the proxy');

    // Each public handler answers without a session and without proxying.
    const claimToken = ctx.devices.createPairingToken({ userId: 'u1' });
    let res = await ctx.post('/api/v1/remote/pair/claim', { code: claimToken.code, name: 'Phone' });
    assert.equal(res.status, 201);
    res = await ctx.post('/api/v1/remote/pair/status', { requestId: 'pr_qpr_' + '0'.repeat(24), pollToken: 'A'.repeat(43) });
    assert.equal(res.status, 401);
    res = await ctx.post('/api/v1/remote/pair/complete', { requestId: 'junk', pollToken: 'short' });
    assert.equal(res.status, 401);
    assert.equal(ctx.proxyCalls.length, 0);

    // Legacy Node device-agent enrollment stays an unauthenticated proxy: the
    // runtime verifies the one-time code and registers the device public key.
    const enrollToken = ctx.devices.createPairingToken({ userId: 'u1' });
    res = await ctx.post('/api/v1/devices/enroll', { code: enrollToken.code, name: 'node-agent', os: 'linux', arch: 'x64', agentVersion: '1.0.0' });
    assert.equal(res.status, 200);
    assert.equal(ctx.proxyCalls.length, 1);
    assert.equal(new URL(ctx.proxyCalls[0].url).pathname, '/api/v1/devices/enroll');
    assert.equal(ctx.proxyCalls[0].method, 'POST');
    assert.equal(ctx.proxyCalls[0].headers.get('origin'), 'http://127.0.0.1:3995');

    // A session minted by the approved flow reaches the single authoritative
    // proxy; auth method/profile are stamped by the relay.
    const paired = await completeApproved(ctx);
    assert.equal(paired.res.status, 200);
    const cookie = `shall_remote_session=${cookieValue(paired.res.headers.get('set-cookie'))}`;
    res = await ctx.request('/api/v1/progress', { headers: { cookie } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-shall-runtime'), 'authoritative-proxy');
    assert.equal(res.headers.get('x-shall-auth'), 'session');
    assert.deepEqual(await res.json(), { proxied: true });
    assert.equal(ctx.proxyCalls.length, 2, 'one request, one upstream proxy call; no runtime is started');
    assert.equal(new URL(ctx.proxyCalls[1].url).pathname, '/api/v1/progress');
  } finally { ctx.db.close(); }
});

test('cookie Secure is explicit opt-in only and is never inferred from forwarded headers', async () => {
  let ctx = setup();
  try {
    const { res } = await completeApproved(ctx, { headers: { 'x-forwarded-proto': 'https' } });
    assert.equal(res.status, 200);
    const setCookie = res.headers.get('set-cookie');
    assert.match(setCookie, /^shall_remote_session=/);
    assert.ok(!setCookie.includes('; Secure'), 'X-Forwarded-Proto must not opt the cookie into Secure');
  } finally { ctx.db.close(); }

  ctx = setup({ cookieSecure: true });
  try {
    const { res } = await completeApproved(ctx);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('set-cookie'), /; Secure; Max-Age=\d+$/);
  } finally { ctx.db.close(); }

  assert.equal(resolveRelayCookieSecure({ SHALL_RELAY_COOKIE_SECURE: '1' }), true);
  assert.equal(resolveRelayCookieSecure({}), false);
  assert.equal(resolveRelayCookieSecure({ SHALL_RELAY_COOKIE_SECURE: 'true' }), false);
  assert.equal(resolveRelayCookieSecure({ SHALL_RELAY_COOKIE_SECURE: '0' }), false);
});

test('startRelay maps SHALL_RELAY_COOKIE_SECURE=1 into the QR completion cookie', async () => {
  const db = openStore(':memory:');
  migrate(db);
  seed(db);
  const token = new DeviceService(db).createPairingToken({ userId: 'u1', label: 'Mobile remote', permissionProfile: 'operator' });
  const started = startRelay({
    env: {
      SHALL_BIND: '127.0.0.1',
      SHALL_RELAY_PORT: '0',
      SHALL_RUNTIME_URL: 'http://127.0.0.1:3995',
      SHALL_RELAY_COOKIE_SECURE: '1',
    },
    db,
    fetchImpl: async () => { throw new Error('public pairing routes must not proxy'); },
  });
  try {
    if (!started.server.listening) await once(started.server, 'listening');
    const base = `http://127.0.0.1:${started.server.address().port}`;
    const post = (path, body) => fetch(`${base}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const claimRes = await post('/api/v1/remote/pair/claim', { code: token.code, name: 'My iPhone' });
    assert.equal(claimRes.status, 201);
    const claimed = await claimRes.json();
    const approval = db.prepare("SELECT id FROM approvals WHERE kind = 'remote_device_pairing' AND scope_id = ?").get(claimed.requestId);
    new ApprovalService(db).decide(approval.id, { decision: 'approved', decidedBy: 'u1' });
    const completeRes = await post('/api/v1/remote/pair/complete', { requestId: claimed.requestId, pollToken: claimed.pollToken });
    assert.equal(completeRes.status, 200);
    assert.match(completeRes.headers.get('set-cookie'), /^shall_remote_session=.+; Path=\/; HttpOnly; SameSite=Strict; Secure; Max-Age=\d+$/);
    assert.equal((await completeRes.json()).paired, true);
  } finally {
    await new Promise((resolve) => {
      started.server.close(() => resolve());
      started.server.closeAllConnections?.();
    });
    db.close();
  }
});

const CLAIM = Object.freeze({
  requestId: `pr_qpr_${'a'.repeat(24)}`,
  pollToken: 'P'.repeat(43),
  status: 'pending',
  expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
  permissionProfile: 'operator',
});

async function readPairPage(ctx) {
  const res = await ctx.request('/pair');
  assert.equal(res.status, 200);
  const html = await res.text();
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  assert.equal(scripts.length, 1, 'the pair page carries exactly one inline script');
  return { html, script: scripts[0] };
}

function pageHarness(script, { search = '', responses = [], onTimeout } = {}) {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        id, value: '', textContent: '', disabled: false, hidden: false, listeners: {},
        addEventListener(type, fn) { this.listeners[type] = fn; },
      });
    }
    return elements.get(id);
  };
  const calls = { events: [], fetch: [], history: [], replaced: [], timeouts: [] };
  const location = {
    search, pathname: '/pair',
    replace: (href) => { calls.events.push('location.replace'); calls.replaced.push(href); },
  };
  const history = {
    replaceState: (...args) => { calls.events.push('history.replaceState'); calls.history.push(args); location.search = ''; },
  };
  const fetchImpl = async (url, init = {}) => {
    calls.events.push(`fetch ${url}`);
    calls.fetch.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    const response = responses.shift();
    if (!response) throw new Error(`unexpected fetch: ${url}`);
    if (response instanceof Error) throw response;
    return {
      status: response.status,
      ok: response.status >= 200 && response.status < 300,
      headers: new Headers(response.headers ?? {}),
      async json() { return response.body ?? {}; },
    };
  };
  const sandbox = {
    document: { getElementById: element },
    location, history, fetch: fetchImpl, URLSearchParams, Date,
    setTimeout: (fn, ms) => { calls.timeouts.push(ms); if (onTimeout) onTimeout({ element, calls }); fn(); return 0; },
  };
  vm.runInNewContext(script, sandbox, { filename: 'pair-page.inline.js' });
  return {
    elements, element, calls, location, history,
    submit: () => element('pair-form').listeners.submit({ preventDefault() {} }),
  };
}

function fillForm(page, code = 'ABCDEFGH', name = 'My iPhone') {
  page.element('code').value = code;
  page.element('name').value = name;
}

test('PAIR_PAGE claims, scrubs ?code from history, polls complete 202 → 200, then redirects', async () => {
  const ctx = setup();
  try {
    const { html, script } = await readPairPage(ctx);
    assert.match(html, /id="pair-cancel"/);
    assert.doesNotMatch(script, /localStorage|sessionStorage/);
    assert.doesNotMatch(script, /\/api\/v1\/remote\/pair['"]/, 'the page must not post to the retired legacy route');
    assert.match(script, /history\.replaceState\(null, '', location\.pathname\)/);

    const page = pageHarness(script, {
      search: '?code=abc12345',
      responses: [
        { status: 201, body: CLAIM },
        { status: 202, body: { status: 'pending', retryAfterSeconds: 2 }, headers: { 'retry-after': '2' } },
        { status: 200, body: { paired: true, deviceId: 'd_test', permissionProfile: 'operator', expiresAt: CLAIM.expiresAt } },
      ],
    });
    assert.equal(page.element('code').value, 'ABC12345', 'the scanned code prefills the form');
    assert.equal(page.element('pair-cancel').hidden, true);
    page.element('name').value = ' My iPhone ';
    assert.equal(typeof page.element('pair-form').listeners.submit, 'function');

    await page.submit();

    assert.deepEqual(page.calls.events, [
      'fetch /api/v1/remote/pair/claim',
      'history.replaceState',
      'fetch /api/v1/remote/pair/complete',
      'fetch /api/v1/remote/pair/complete',
      'location.replace',
    ]);

    assert.equal(page.calls.fetch.length, 3);
    const [claimCall, firstComplete, secondComplete] = page.calls.fetch;
    assert.equal(claimCall.method, 'POST');
    assert.equal(claimCall.headers['content-type'], 'application/json');
    assert.deepEqual(claimCall.body, { code: 'ABC12345', name: 'My iPhone' });
    for (const completeCall of [firstComplete, secondComplete]) {
      assert.equal(completeCall.method, 'POST');
      assert.equal(completeCall.url, '/api/v1/remote/pair/complete');
      assert.equal(completeCall.headers['content-type'], 'application/json');
      assert.deepEqual(completeCall.body, { requestId: CLAIM.requestId, pollToken: CLAIM.pollToken });
    }
    assert.deepEqual(page.calls.history, [[null, '', '/pair']]);
    assert.deepEqual(page.calls.replaced, ['/']);
    assert.deepEqual(page.calls.timeouts, [2000]);
    assert.equal(page.element('pair-button').disabled, true);
    assert.match(page.element('pair-status').textContent, /Waiting for approval on your Mac/);
    assert.equal(page.element('pair-error').textContent, '');
    assert.ok(!JSON.stringify(page.calls.history).includes(CLAIM.pollToken), 'the poll secret must never be placed in URL history');
  } finally { ctx.db.close(); }
});

test('PAIR_PAGE surfaces claim errors without polling or scrubbing the URL, and re-enables the form', async () => {
  const ctx = setup();
  try {
    const { script } = await readPairPage(ctx);
    const page = pageHarness(script, {
      search: '?code=bad',
      responses: [{ status: 401, body: { error: 'pairing code is invalid or expired', code: 'INVALID_CODE' } }],
    });
    fillForm(page, 'BAD');
    await page.submit();
    assert.equal(page.calls.fetch.length, 1);
    assert.equal(page.calls.history.length, 0);
    assert.equal(page.calls.replaced.length, 0);
    assert.equal(page.element('pair-error').textContent, 'pairing code is invalid or expired');
    assert.equal(page.element('pair-status').textContent, '');
    assert.equal(page.element('pair-button').disabled, false);
    assert.equal(page.element('pair-button').textContent, 'Pair this device');
    assert.equal(page.element('pair-cancel').hidden, true);
  } finally { ctx.db.close(); }
});

test('PAIR_PAGE stops on terminal complete errors (401/403/409/410) and reports network loss', async () => {
  const ctx = setup();
  try {
    const { script } = await readPairPage(ctx);
    for (const status of [401, 403, 409, 410]) {
      const page = pageHarness(script, {
        responses: [
          { status: 201, body: CLAIM },
          { status, body: { error: `terminal ${status}: create a new code on your Mac` } },
        ],
      });
      fillForm(page);
      await page.submit();
      assert.equal(page.calls.fetch.length, 2, `status ${status} stops polling`);
      assert.equal(page.element('pair-error').textContent, `terminal ${status}: create a new code on your Mac`);
      assert.equal(page.element('pair-button').disabled, false);
      assert.equal(page.element('pair-button').textContent, 'Pair this device');
      assert.equal(page.element('pair-status').textContent, '');
      assert.deepEqual(page.calls.replaced, []);
      assert.equal(page.calls.history.length, 1, 'the code was scrubbed once the claim succeeded');
    }

    // 202 … 202 … terminal error keeps polling until the terminal answer.
    const later = pageHarness(script, {
      responses: [
        { status: 201, body: CLAIM },
        { status: 202, body: { status: 'pending', retryAfterSeconds: 2 } },
        { status: 202, body: { status: 'pending', retryAfterSeconds: 2 } },
        { status: 410, body: { error: 'pairing request expired' } },
      ],
    });
    fillForm(later);
    await later.submit();
    assert.equal(later.calls.fetch.length, 4);
    assert.deepEqual(later.calls.timeouts, [2000, 2000]);
    assert.equal(later.element('pair-error').textContent, 'pairing request expired');
    assert.equal(later.element('pair-button').disabled, false);
    assert.deepEqual(later.calls.replaced, []);

    const offline = pageHarness(script, { responses: [new Error('network down')] });
    fillForm(offline);
    await offline.submit();
    assert.equal(offline.calls.fetch.length, 1);
    assert.match(offline.element('pair-error').textContent, /Cannot reach your Mac right now/);
    assert.equal(offline.element('pair-button').disabled, false);
  } finally { ctx.db.close(); }
});

test('PAIR_PAGE cancel stops an in-flight 202 poll without redirecting', async () => {
  const ctx = setup();
  try {
    const { script } = await readPairPage(ctx);
    const page = pageHarness(script, {
      responses: [
        { status: 201, body: CLAIM },
        { status: 202, body: { status: 'pending', retryAfterSeconds: 2 } },
      ],
      onTimeout: ({ element }) => element('pair-cancel').listeners.click(),
    });
    fillForm(page);
    await page.submit();
    assert.equal(page.calls.fetch.length, 2, 'no fetch is issued after cancel');
    assert.deepEqual(page.calls.timeouts, [2000]);
    assert.deepEqual(page.calls.replaced, []);
    assert.equal(page.element('pair-button').disabled, false);
    assert.equal(page.element('pair-cancel').hidden, true);
    assert.equal(page.element('pair-status').textContent, '');
    assert.equal(page.element('pair-error').textContent, '');
  } finally { ctx.db.close(); }
});
