import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { createRelayApp } from '../../remote-relay/src/server.js';

function runtimeFetch(app) {
  return async (url, init = {}) => {
    const target = new URL(url);
    // The proxy already rewrote the browser Origin to the loopback runtime
    // origin. Point the Request URL at that same origin for the in-process fetch.
    const headers = new Headers(init.headers);
    headers.set('host', '127.0.0.1:3995');
    return app.fetch(new Request(`http://127.0.0.1:3995${target.pathname}${target.search}`, { ...init, headers }));
  };
}

async function jsonRequest(app, path, { method = 'GET', body = undefined, headers = {} } = {}) {
  const res = await app.request(`http://localhost${path}`, {
    method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}), redirect: 'manual',
  });
  const text = await res.text();
  let parsed = null; try { parsed = JSON.parse(text); } catch { /* HTML or empty */ }
  return { res, text, body: parsed };
}

// V6.2 — browser pairing is approval-gated: claim on the relay, decide through
// the runtime's existing owner approvals endpoint (the inbox path), then
// complete. Pending completion must never issue a cookie.
async function pairBrowser(rt, relay, { name = 'Test iPhone', permissionProfile = 'operator', label = 'phone', token = null } = {}) {
  const pairing = token ?? (await jsonRequest(rt, '/api/v1/devices/pairing', { method: 'POST', body: { label, permissionProfile } })).body;
  const claim = await jsonRequest(relay, '/api/v1/remote/pair/claim', { method: 'POST', body: { code: pairing.code, name } });
  assert.equal(claim.res.status, 201, claim.text);
  assert.equal(claim.res.headers.get('set-cookie'), null, 'claim must not issue a cookie');
  const pending = await jsonRequest(relay, '/api/v1/remote/pair/complete', { method: 'POST', body: { requestId: claim.body.requestId, pollToken: claim.body.pollToken } });
  assert.equal(pending.res.status, 202, pending.text);
  assert.equal(pending.res.headers.get('set-cookie'), null, 'pending completion must not issue a cookie');
  const approvals = (await jsonRequest(rt, '/api/v1/approvals?status=pending')).body.approvals;
  const approval = approvals.find((a) => a.kind === 'remote_device_pairing' && a.scope_id === claim.body.requestId);
  assert.ok(approval, 'pairing request must appear in the runtime approvals inbox');
  const decided = await jsonRequest(rt, `/api/v1/approvals/${approval.id}/decide`, { method: 'POST', body: { decision: 'approved' } });
  assert.equal(decided.res.status, 200, decided.text);
  const paired = await jsonRequest(relay, '/api/v1/remote/pair/complete', { method: 'POST', body: { requestId: claim.body.requestId, pollToken: claim.body.pollToken } });
  assert.equal(paired.res.status, 200, paired.text);
  assert.match(paired.res.headers.get('set-cookie') ?? '', /^shall_remote_session=/);
  return { pairing, claim: claim.body, paired: paired.body, setCookie: paired.res.headers.get('set-cookie') };
}

test('V3 remote relay proxies to the single authoritative runtime and shares sessions/prompts', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  try {
    const { app: rt } = runtime;
    const relay = createRelayApp({ db: runtime.db, runtimeUrl: 'http://127.0.0.1:3995', fetchImpl: runtimeFetch(rt) });
    const project = (await jsonRequest(rt, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Relay Project' } })).body.project;

    const noCookie = await jsonRequest(relay, '/');
    assert.equal(noCookie.res.status, 302);
    assert.equal(noCookie.res.headers.get('location'), '/pair');
    const pairPage = await jsonRequest(relay, '/pair');
    assert.equal(pairPage.res.status, 200);
    assert.match(pairPage.text, /Pair this device/);
    assert.match(pairPage.text, /<title>Pair with Vanthor<\/title>/);
    assert.match(pairPage.text, /<h1>Pair this device with Vanthor<\/h1>/);
    assert.match(pairPage.text, /viewBox="0 0 320 84"/);
    assert.match(pairPage.text, /aria-labelledby="vanthor-horizontal-title"/);
    assert.doesNotMatch(pairPage.text, /\bShall\b/);
    assert.doesNotMatch(pairPage.text, /\/assets\/brand\/mark\.svg|shall-logo|renderShallLogo/i);
    const relayMark = await relay.request('http://localhost/assets/brand/mark.svg'); assert.equal(relayMark.status, 200); assert.match(relayMark.headers.get('content-type'), /^image\/svg\+xml/); assert.match(await relayMark.text(), /viewBox="-8 -6 88 76"/);
    assert.equal((await jsonRequest(relay, '/api/v1/progress')).res.status, 401);

    // Legacy browser pairing is retired: 410 + migration hint, no credentials,
    // and the code is left unconsumed for the approval-gated flow.
    const legacyToken = (await jsonRequest(rt, '/api/v1/devices/pairing', { method: 'POST', body: { label: 'legacy', permissionProfile: 'operator' } })).body;
    const legacy = await jsonRequest(relay, '/api/v1/remote/pair', { method: 'POST', body: { code: legacyToken.code, name: 'Old cached PWA' } });
    assert.equal(legacy.res.status, 410, legacy.text);
    assert.equal(legacy.res.headers.get('set-cookie'), null);
    assert.equal(legacy.res.headers.get('cache-control'), 'no-store');
    assert.equal(legacy.body.code, 'LEGACY_PAIRING_REMOVED');
    assert.equal(legacy.body.migrateTo, '/pair');
    assert.match(legacy.body.error, /approval/i);
    assert.equal(Number(runtime.db.prepare('SELECT COUNT(*) c FROM remote_sessions').get().c), 0);

    // Operator pairing via QR claim → owner approval in the existing inbox →
    // complete: the browser gets only an HttpOnly cookie (never before approval).
    const operatorPairing = await pairBrowser(rt, relay, { name: 'Test iPhone', token: legacyToken });
    assert.equal(operatorPairing.paired.permissionProfile, 'operator');
    const setCookie = operatorPairing.setCookie;
    assert.match(setCookie, /shall_remote_session=/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    const cookie = setCookie.split(';')[0];
    const cookieHeaders = { cookie };
    // The pairing code was consumed at claim: neither flow accepts it again.
    const reuseClaim = await jsonRequest(relay, '/api/v1/remote/pair/claim', { method: 'POST', body: { code: legacyToken.code, name: 'Second phone' } });
    assert.equal(reuseClaim.res.status, 401, reuseClaim.text);
    assert.equal(reuseClaim.body.code, 'INVALID_CODE');
    const reuseLegacy = await jsonRequest(relay, '/api/v1/remote/pair', { method: 'POST', body: { code: legacyToken.code, name: 'Second phone' } });
    assert.equal(reuseLegacy.res.status, 410);
    assert.equal(reuseLegacy.res.headers.get('set-cookie'), null);

    const shell = await jsonRequest(relay, '/', { headers: cookieHeaders });
    assert.equal(shell.res.status, 200);
    assert.equal(shell.res.headers.get('x-shall-runtime'), 'authoritative-proxy');
    assert.match(shell.text, /Vanthor/);
    const remoteGame = await jsonRequest(relay, '/game/', { headers: cookieHeaders }); assert.equal(remoteGame.res.status, 200, remoteGame.text); assert.match(remoteGame.text, /Lantern Meadows/); assert.equal(remoteGame.res.headers.get('x-shall-runtime'), 'authoritative-proxy');
    const remoteGameScript = await jsonRequest(relay, '/game/game.js', { headers: cookieHeaders }); assert.equal(remoteGameScript.res.status, 200); assert.match(remoteGameScript.text, /window\.__shallGame/);
    const unauthGame = await jsonRequest(relay, '/game/'); assert.equal(unauthGame.res.status, 401);
    // Godot web export review follows the same authenticated relay boundary.
    const godotGame = runtime.gameStudio.createGame({ projectId: project.id, name: 'Relay Godot Game', concept: 'Remote review of a Godot web export.', platforms: ['web'], engine: 'godot' }); const godotRef = `game-projects/${godotGame.id}/godot/build/web`; const godotWeb = join(runtime.gameStudio.dataDir, godotRef); mkdirSync(godotWeb, { recursive: true }); writeFileSync(join(godotWeb, 'index.html'), '<!doctype html><title>Godot Relay Review</title>'); writeFileSync(join(godotWeb, 'index.wasm'), Buffer.from([0, 97, 115, 109])); runtime.db.prepare('UPDATE game_projects SET engine_export_ref=? WHERE id=?').run(godotRef, godotGame.id);
    const remoteGodot = await jsonRequest(relay, `/godot-web/${godotGame.id}/index.html`, { headers: cookieHeaders }); assert.equal(remoteGodot.res.status, 200, remoteGodot.text); assert.match(remoteGodot.text, /Godot Relay Review/); assert.equal(remoteGodot.res.headers.get('x-shall-runtime'), 'authoritative-proxy'); const remoteGodotWasm = await jsonRequest(relay, `/godot-web/${godotGame.id}/index.wasm`, { headers: cookieHeaders }); assert.equal(remoteGodotWasm.res.status, 200); assert.match(remoteGodotWasm.res.headers.get('content-type'), /application\/wasm/);
    assert.equal((await jsonRequest(relay, `/godot-web/${godotGame.id}/index.html`)).res.status, 401); assert.equal((await jsonRequest(relay, `/godot-web/${godotGame.id}/..%2Fpackage.json`, { headers: cookieHeaders })).res.status, 404);
    const progress = await jsonRequest(relay, `/api/v1/progress?projectId=${project.id}`, { headers: cookieHeaders });
    assert.equal(progress.res.status, 200, progress.text);
    assert.equal(progress.res.headers.get('x-shall-auth'), 'session');
    assert.deepEqual(progress.body.counts, { all: 0, in_progress: 0, done: 0, blocked: 0, pending: 0, action_required: 0, cancelled: 0 });

    // A prompt submitted through the relay lands once in the authoritative runtime queue.
    const sent = await jsonRequest(relay, '/api/v1/prompts', {
      method: 'POST', headers: cookieHeaders, body: { projectId: project.id, promptText: 'Submitted from mobile relay', mode: 'ask', title: 'Mobile prompt' },
    });
    assert.equal(sent.res.status, 201, sent.text);
    assert.ok(sent.body.id);
    const dbCount = runtime.db.prepare('SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ?').get(project.id).c;
    assert.equal(dbCount, 1, 'relay must not create a second queue or duplicate execution');
    const listed = await jsonRequest(rt, `/api/v1/prompts?projectId=${project.id}`);
    assert.equal(listed.body.runs.length, 1);
    assert.equal(listed.body.runs[0].id, sent.body.id);
    assert.ok(listed.body.runs[0].conversation_id);

    // Viewer profile can read but cannot submit prompts.
    const viewerPairing = await pairBrowser(rt, relay, { name: 'Readonly iPad', permissionProfile: 'viewer', label: 'tablet' });
    assert.equal(viewerPairing.paired.permissionProfile, 'viewer');
    const viewerCookie = viewerPairing.setCookie.split(';')[0];
    assert.equal((await jsonRequest(relay, '/api/v1/backlogs', { headers: { cookie: viewerCookie } })).res.status, 200);
    const viewerSend = await jsonRequest(relay, '/api/v1/prompts', { method: 'POST', headers: { cookie: viewerCookie }, body: { projectId: project.id, promptText: 'not allowed' } });
    assert.equal(viewerSend.res.status, 403);
    assert.match(viewerSend.body.error, /operator required/);

    // Revoking the device invalidates the browser session immediately.
    const revoked = await jsonRequest(rt, `/api/v1/devices/${operatorPairing.paired.deviceId}/revoke`, { method: 'POST', body: {} });
    assert.equal(revoked.res.status, 200, revoked.text);
    assert.equal((await jsonRequest(relay, '/api/v1/progress', { headers: cookieHeaders })).res.status, 401);
  } finally { runtime.db.close(); }
});

test('V3 remote relay reports honest offline state when the authoritative runtime is unreachable', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  try {
    const project = (await jsonRequest(runtime.app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Offline Host Project' } })).body.project;
    let offline = false;
    const relay = createRelayApp({
      db: runtime.db, runtimeUrl: 'http://127.0.0.1:3995',
      fetchImpl: async (url, init = {}) => {
        if (offline) return Promise.reject(new Error('ECONNREFUSED'));
        const headers = new Headers(init.headers); headers.set('host', '127.0.0.1:3995');
        return runtime.app.fetch(new Request(`http://127.0.0.1:3995${new URL(url).pathname}${new URL(url).search}`, { ...init, headers }));
      },
    });
    const paired = await pairBrowser(runtime.app, relay, { name: 'Offline phone' });
    const cookie = paired.setCookie.split(';')[0];
    assert.equal((await jsonRequest(relay, '/api/v1/progress', { headers: { cookie } })).res.status, 200);
    offline = true;
    const down = await jsonRequest(relay, '/api/v1/progress', { headers: { cookie } });
    assert.equal(down.res.status, 502);
    assert.equal(down.body.offline, true);
    assert.match(down.body.error, /unavailable/i);
    offline = false;
    assert.equal((await jsonRequest(relay, '/api/v1/progress', { headers: { cookie } })).res.status, 200);
  } finally { runtime.db.close(); }
});

test('V3 remote relay retires legacy browser pairing but keeps Node device-agent enrollment', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  try {
    const relay = createRelayApp({ db: runtime.db, runtimeUrl: 'http://127.0.0.1:3995', fetchImpl: runtimeFetch(runtime.app) });
    const pairing = (await jsonRequest(runtime.app, '/api/v1/devices/pairing', { method: 'POST', body: { label: 'node-agent', permissionProfile: 'operator' } })).body;
    const legacy = await jsonRequest(relay, '/api/v1/remote/pair', { method: 'POST', body: { code: pairing.code, name: 'Legacy browser' } });
    assert.equal(legacy.res.status, 410, legacy.text);
    assert.equal(legacy.res.headers.get('set-cookie'), null);
    const enrolled = await jsonRequest(relay, '/api/v1/devices/enroll', { method: 'POST', body: { code: pairing.code, name: 'Node agent', os: 'linux', arch: 'x64', agentVersion: '0.1.0' } });
    assert.equal(enrolled.res.status, 201, enrolled.text);
    assert.match(enrolled.body.deviceId, /^d_/);
    assert.match(enrolled.body.privateKeyPem, /BEGIN PRIVATE KEY/, 'the agent fallback returns its generated keypair once');
    assert.notEqual(runtime.db.prepare('SELECT used_at FROM pairing_tokens WHERE label = ?').get('node-agent').used_at, null, 'enrollment consumes the one-time code');
    const reuse = await jsonRequest(relay, '/api/v1/devices/enroll', { method: 'POST', body: { code: pairing.code, name: 'Node agent 2', os: 'linux', arch: 'x64', agentVersion: '0.1.0' } });
    assert.equal(reuse.res.status, 400, reuse.text);
    assert.match(reuse.body.error, /already used/i);
    assert.equal((await jsonRequest(relay, '/api/v1/progress')).res.status, 401);
  } finally { runtime.db.close(); }
});
