import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { loadGameReference, GAME_REFERENCE_DIR } from '../src/gameReference.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));

test('Lantern Meadows web reference build is deterministic, self-contained, validated and served locally', async () => {
  const reference = loadGameReference(); assert.equal(reference.manifest.name, 'lantern-meadows-web-reference'); assert.equal(reference.manifest.version, '1.0.0'); assert.equal(reference.manifest.levels, 3); assert.deepEqual(reference.manifest.languages, ['en', 'ar']); assert.deepEqual(reference.manifest.variants, ['classic', 'twilight']);
  for (const file of ['index.html', 'game.js', 'style.css', 'manifest.webmanifest', 'sw.js']) {
    const src = readFileSync(join(ROOT, 'game/reference/src', file)); const dist = readFileSync(join(ROOT, 'game/reference/dist', file)); assert.deepEqual(dist, src, `${file} source/dist match`); assert.equal(reference.manifest.files[file].sha256, sha(src)); assert.equal(reference.manifest.files[file].bytes, src.length);
    const text = src.toString('utf8'); assert.doesNotMatch(text, /https?:\/\//i, `${file} has no external URLs`); if (file !== 'sw.js') assert.doesNotMatch(text, /\b(fetch|XMLHttpRequest|WebSocket)\(/, `${file} makes no network calls`);
  }
  const js = readFileSync(join(ROOT, 'game/reference/dist/game.js'), 'utf8'); assert.match(js, /Lantern Meadows/); assert.match(js, /const LEVELS = \[/); assert.match(js, /window\.__shallGame/); assert.match(js, /localStorage/); assert.match(js, /requestAnimationFrame/); assert.match(js, /AudioContext/); assert.match(js, /serviceWorker\.register\('\/game\/sw\.js'/); assert.match(js, /externalWorldFromQuery/); assert.match(js, /Generated world loaded from Creative Studios/); assert.match(js, /externalCharacterFromQuery/); assert.match(js, /externalAnimationFromQuery/); assert.match(js, /animationTransform/); assert.match(js, /externalAudioFromQuery/); assert.match(js, /playExternalCue/); assert.match(js, /externalCinematicFromQuery/); assert.match(js, /hasCinematic/); assert.match(js, /characterLoaded/); assert.match(js, /new URLSearchParams\(location\.search\)\.get\('world'\)/); assert.match(js, /dir = save\.language === 'ar' \? 'rtl' : 'ltr'/);
  const html = readFileSync(join(ROOT, 'game/reference/dist/index.html'), 'utf8'); assert.match(html, /id="game-canvas"/); assert.match(html, /id="language-select"/); assert.match(html, /id="variant-select"/); assert.match(html, /href="\/game\/manifest.webmanifest"/);
  const sw = readFileSync(join(ROOT, 'game/reference/dist/sw.js'), 'utf8'); assert.match(sw, /shall-game-lantern-v3-vanthor/); assert.match(sw, /url\.pathname\.startsWith\('\/game\/'\)/);
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false }); try {
    const redirect = await runtime.app.request('/game'); assert.equal(redirect.status, 302); assert.equal(redirect.headers.get('location'), '/game/');
    const index = await runtime.app.request('/game/'); assert.equal(index.status, 200); assert.match(index.headers.get('content-type'), /^text\/html/); assert.match(await index.text(), /Lantern Meadows/);
    for (const [route, expected] of [['/game/game.js', 'text/javascript'], ['/game/style.css', 'text/css'], ['/game/manifest.webmanifest', 'application/manifest'], ['/game/sw.js', 'text/javascript'], ['/game/build-manifest.json', 'application/json']]) { const res = await runtime.app.request(route); assert.equal(res.status, 200, route); assert.match(res.headers.get('content-type'), new RegExp('^' + expected.replace('/', '\\/')), route); assert.ok((await res.arrayBuffer()).byteLength > 0, route); }
    const manifest = await (await runtime.app.request('/game/manifest.webmanifest')).json(); assert.equal(manifest.start_url, '/game/'); assert.equal(manifest.scope, '/game/'); assert.equal(manifest.display, 'standalone'); assert.ok(manifest.icons.some((icon) => icon.sizes === '512x512'));
  } finally { runtime.db.close(); }
  const tmp = mkdtempSync(join(tmpdir(), 'shall-game-ref-')); try { cpSync(GAME_REFERENCE_DIR, tmp, { recursive: true }); rmSync(join(tmp, 'game.js')); assert.throws(() => loadGameReference(tmp), /game\.js/); } finally { rmSync(tmp, { recursive: true, force: true }); }
  const tmp2 = mkdtempSync(join(tmpdir(), 'shall-game-ref-')); try { cpSync(GAME_REFERENCE_DIR, tmp2, { recursive: true }); const f = join(tmp2, 'style.css'); writeFileSync(f, Buffer.concat([readFileSync(f), Buffer.from(' ')])); assert.throws(() => loadGameReference(tmp2), /style\.css/); } finally { rmSync(tmp2, { recursive: true, force: true }); }
});
