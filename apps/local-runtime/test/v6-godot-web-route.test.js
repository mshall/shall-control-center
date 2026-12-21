import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';

async function req(app, path, method = 'GET', body = undefined) { const r = await app.request(`http://localhost${path}`, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }); const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* html/wasm */ } return { r, text, json }; }

test('Godot web export runtime route serves only exported files with correct MIME and rejects traversal/unknown games', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'shall-godot-route-')); const runtime = createApp({ dbPath: ':memory:', dataDir }); try {
    const project = (await req(runtime.app, '/api/v1/projects', 'POST', { workspaceId: runtime.bootstrap.workspaceId, name: 'Godot Route Project', kind: 'greenfield' })).json.project; const game = runtime.gameStudio.createGame({ projectId: project.id, name: 'Route Game', concept: 'Route test for exported Godot web files.', platforms: ['web'], engine: 'godot' });
    const ref = `game-projects/${game.id}/godot/build/web`; const web = join(dataDir, ref); mkdirSync(web, { recursive: true }); writeFileSync(join(web, 'index.html'), '<!doctype html><title>Route Godot</title>'); writeFileSync(join(web, 'index.wasm'), Buffer.from([0, 97, 115, 109])); writeFileSync(join(web, 'index.js'), '// loader');
    assert.equal((await req(runtime.app, `/godot-web/${game.id}/index.html`)).r.status, 404); // no persisted export ref yet
    runtime.db.prepare('UPDATE game_projects SET engine_export_ref=? WHERE id=?').run(ref, game.id);
    const html = await req(runtime.app, `/godot-web/${game.id}/index.html`); assert.equal(html.r.status, 200); assert.match(html.r.headers.get('content-type'), /text\/html/); assert.match(html.text, /Route Godot/); assert.equal(html.r.headers.get('cache-control'), 'no-store');
    const wasm = await req(runtime.app, `/godot-web/${game.id}/index.wasm`); assert.equal(wasm.r.status, 200); assert.match(wasm.r.headers.get('content-type'), /application\/wasm/); const js = await req(runtime.app, `/godot-web/${game.id}/index.js`); assert.equal(js.r.status, 200); assert.match(js.r.headers.get('content-type'), /text\/javascript/);
    for (const bad of ['..%2Fpackage.json', '..%2F..%2Fshall-control-center.db', 'missing.html', '%2e%2e%2fpackage.json']) { const res = await req(runtime.app, `/godot-web/${game.id}/${bad}`); assert.equal(res.r.status, 404, bad); }
    assert.equal((await req(runtime.app, `/godot-web/gp_missing/index.html`)).r.status, 404); assert.equal((await req(runtime.app, `/godot-web/${game.id}/package.json`)).r.status, 404); assert.equal((await req(runtime.app, `/godot-web/not-a-game/index.html`)).r.status, 404);
  } finally { await runtime.scheduler.stop?.(); runtime.db.close(); rmSync(dataDir, { recursive: true, force: true }); }
});
