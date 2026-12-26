// W876 follow-up (w878/w881/w882 findings) — app.js-only Vanthor rebrand fixes:
//   1. /game/icon.svg, /game/icon-192.png, /game/icon-512.png serve the approved
//      brand/vanthor artwork (SVG app icon + PWA PNGs) with the same 200 /
//      content-type / cache-control semantics — not the legacy 53B bytes;
//   2. the last stale "Control Center" comment in app.js is Vanthor;
//   3. no other active legacy product-name copy remains in app.js while stable
//      identifiers / compatibility literals are kept. v3-client is untouched.
// Local-only, deterministic, no network/model/platform build.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
let runtime;
before(() => { runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false }); });
after(() => { try { runtime?.db?.close(); } catch { /* already closed */ } });

test('W876-brand-1 game reference icons serve approved Vanthor artwork with unchanged 200/content-type/no-cache semantics', async () => {
  const routes = Object.freeze({
    '/game/icon.svg': {
      source: 'brand/vanthor/app-icons/svg/vanthor-app-icon-light.svg',
      legacy: 'brand/shall-53B/shall-53B-mark.svg',
      contentType: 'image/svg+xml; charset=utf-8',
    },
    '/game/icon-192.png': {
      source: 'brand/vanthor/app-icons/pwa/icon-192.png',
      legacy: 'brand/shall-53B/derivatives/web/icon-192.png',
      contentType: 'image/png',
    },
    '/game/icon-512.png': {
      source: 'brand/vanthor/app-icons/pwa/icon-512.png',
      legacy: 'brand/shall-53B/derivatives/web/icon-512.png',
      contentType: 'image/png',
    },
  });
  for (const [route, spec] of Object.entries(routes)) {
    const response = await runtime.app.request(route);
    assert.equal(response.status, 200, route);
    assert.equal(response.headers.get('content-type'), spec.contentType, route);
    assert.equal(response.headers.get('cache-control'), 'no-cache', route);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.deepEqual(bytes, readFileSync(join(ROOT, spec.source)), `${route} must serve the exact approved brand/vanthor bytes`);
    assert.ok(!bytes.equals(readFileSync(join(ROOT, spec.legacy))), `${route} must not serve legacy 53B artwork`);
  }
  // The SVG is the approved Vanthor app icon (brand colours + accessible label).
  const svg = await (await runtime.app.request('/game/icon.svg')).text();
  assert.match(svg, /aria-label="Vanthor application icon"/);
  assert.match(svg, /fill="#F4F3EF"/);
  assert.ok(!/Shall Control Center|shall-53B/i.test(svg));
});

test('W876-brand-2 app.js has no active legacy product-name copy (including comments); stable identifiers/compat literals kept', () => {
  const app = readFileSync(join(ROOT, 'apps/local-runtime/src/app.js'), 'utf8');
  assert.ok(!/Control Center/.test(app), 'no "Control Center" legacy product name remains in app.js');
  assert.ok(!/\bShall Remote\b/.test(app), 'no "Shall Remote" legacy copy in app.js');
  assert.ok(!/\bShall\b(?!_)/.test(app.replace(/@shall\/shall-cloud/g, '')), 'no standalone "Shall" product word remains in app.js');
  // Compatibility / contract identifiers are deliberately NOT renamed.
  for (const kept of [
    'SHALL_DATA_DIR', 'shall-control-center', 'ShallProfileName', 'ShallChannel', 'owner@shall.local',
    'x-shall-token', 'x-shall-idempotency-key', 'x-shall-execution-boundary', '/api/v1/brand',
    "owner: shall", 'shall.invalid', '/packages/shall-product/src/',
  ]) {
    assert.ok(app.includes(kept), `stable identifier/compat literal must be kept: ${kept}`);
  }
  // Legacy icon URLs stay fetchable through the Vanthor compatibility aliases;
  // the legacy 53B SVG loader routes (/icon.svg, logo-*.svg) stay owned by
  // branding.js and are no longer referenced by the game-reference routes.
  for (const keptRoute of ["'/assets/brand/icon-192.png'", "'/assets/brand/icon-512.png'", "'/assets/brand/favicon.ico'"]) {
    assert.ok(app.includes(keptRoute), `legacy compatibility route reference kept: ${keptRoute}`);
  }
  assert.ok(!app.includes("'/game/icon.svg': ['/icon.svg'"), 'game icons must not map to the legacy 53B /icon.svg');
});
