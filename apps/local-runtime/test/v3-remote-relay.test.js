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
    assert.match(pairPage.text, /\/assets\/brand\/mark\.svg/);
    assert.doesNotMatch(pairPage.text, /class="mark" aria-hidden="true">S</);
    const relayMark = await relay.request('http://localhost/assets/brand/mark.svg'); assert.equal(relayMark.status, 200); assert.match(relayMark.headers.get('content-type'), /^image\/svg\+xml/); assert.match(await relayMark.text(), /viewBox="-8 -6 88 76"/);
    assert.equal((await jsonRequest(relay, '/api/v1/progress')).res.status, 401);

    // Operator pairing via one-time code: browser gets only an HttpOnly cookie.
    const pairing = (await jsonRequest(rt, '/api/v1/devices/pairing', { method: 'POST', body: { label: 'phone', permissionProfile: 'operator' } })).body;
    const paired = await jsonRequest(relay, '/api/v1/remote/pair', { method: 'POST', body: { code: pairing.code, name: 'Test iPhone' } });
    assert.equal(paired.res.status, 200, paired.text);
    assert.equal(paired.body.permissionProfile, 'operator');
    const setCookie = paired.res.headers.get('set-cookie');
    assert.match(setCookie, /shall_remote_session=/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    const cookie = setCookie.split(';')[0];
    const cookieHeaders = { cookie };
    // Pairing code is single-use.
    const reuse = await jsonRequest(relay, '/api/v1/remote/pair', { method: 'POST', body: { code: pairing.code, name: 'Second phone' } });
    assert.equal(reuse.res.status, 401);

    const shell = await jsonRequest(relay, '/', { headers: cookieHeaders });
    assert.equal(shell.res.status, 200);
    assert.equal(shell.res.headers.get('x-shall-runtime'), 'authoritative-proxy');
    assert.match(shell.text, /Shall Control Center/);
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
    const viewerCode = (await jsonRequest(rt, '/api/v1/devices/pairing', { method: 'POST', body: { label: 'tablet', permissionProfile: 'viewer' } })).body.code;
    const viewerPaired = await jsonRequest(relay, '/api/v1/remote/pair', { method: 'POST', body: { code: viewerCode, name: 'Readonly iPad' } });
    const viewerCookie = viewerPaired.res.headers.get('set-cookie').split(';')[0];
    assert.equal((await jsonRequest(relay, '/api/v1/backlogs', { headers: { cookie: viewerCookie } })).res.status, 200);
    const viewerSend = await jsonRequest(relay, '/api/v1/prompts', { method: 'POST', headers: { cookie: viewerCookie }, body: { projectId: project.id, promptText: 'not allowed' } });
    assert.equal(viewerSend.res.status, 403);
    assert.match(viewerSend.body.error, /operator required/);

    // Revoking the device invalidates the browser session immediately.
    const revoked = await jsonRequest(rt, `/api/v1/devices/${paired.body.deviceId}/revoke`, { method: 'POST', body: {} });
    assert.equal(revoked.res.status, 200, revoked.text);
    assert.equal((await jsonRequest(relay, '/api/v1/progress', { headers: cookieHeaders })).res.status, 401);
  } finally { runtime.db.close(); }
});

test('V3 remote relay reports honest offline state when the authoritative runtime is unreachable', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  try {
    const project = (await jsonRequest(runtime.app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Offline Host Project' } })).body.project;
    const code = (await jsonRequest(runtime.app, '/api/v1/devices/pairing', { method: 'POST', body: { permissionProfile: 'operator' } })).body.code;
    let offline = false;
    const relay = createRelayApp({
      db: runtime.db, runtimeUrl: 'http://127.0.0.1:3995',
      fetchImpl: async (url, init = {}) => {
        if (offline) return Promise.reject(new Error('ECONNREFUSED'));
        const headers = new Headers(init.headers); headers.set('host', '127.0.0.1:3995');
        return runtime.app.fetch(new Request(`http://127.0.0.1:3995${new URL(url).pathname}${new URL(url).search}`, { ...init, headers }));
      },
    });
    const paired = await jsonRequest(relay, '/api/v1/remote/pair', { method: 'POST', body: { code, name: 'Offline phone' } });
    const cookie = paired.res.headers.get('set-cookie').split(';')[0];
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
