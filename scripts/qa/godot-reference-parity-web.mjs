#!/usr/bin/env node
/**
 * Real Godot 4.8 Web export + headless Chrome QA for the Godot reference
 * external creative query pipeline.
 *
 * - generates the reference project in a throwaway directory
 * - exports it with the local Godot Web template (single-threaded preset)
 * - serves build/web on an ephemeral 127.0.0.1 port
 * - loads the page in headless Chrome with valid, invalid and no query
 * - checks window.__shallGodotReferenceTrace, C-to-dismiss, collect -> external
 *   audio, and writes screenshots + reports/evidence/godot-reference-parity-web-2026-12-21.json
 *
 * Usage: node scripts/qa/godot-reference-parity-web.mjs
 * Env:   GODOT_BIN, CHROME_PATH, PLAYWRIGHT_CORE (playwright-core package dir)
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGodotReferenceFiles } from '../../packages/shall-product/src/godotReference.js';
import {
  GODOT_REFERENCE_EXTERNAL_SVG,
  buildGodotReferenceQuery,
  validExternalAnimation,
  validExternalAudio,
  validExternalCinematic,
} from '../../packages/shall-product/src/godotReferenceQueryFixtures.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const GODOT = process.env.GODOT_BIN || '/Applications/Godot.app/Contents/MacOS/Godot';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PLAYWRIGHT_CORE = process.env.PLAYWRIGHT_CORE || '/tmp/shall-godot-visual/node_modules/playwright-core';
const REPORT = join(ROOT, 'reports/evidence/godot-reference-parity-web-2026-12-21.json');
const SCREENSHOT_DIR = join(ROOT, 'reports/screenshots');
const SHOT_PREFIX = 'godot-reference-parity-web-2026-12-21';

const require = createRequire(import.meta.url);
const evidence = {
  area: 'godot-reference-external-query-pipeline',
  mode: 'web_export_chrome_headless',
  generatedAt: new Date().toISOString(),
  environment: { node: process.version, platform: process.platform, godotBinary: GODOT, chromeBinary: CHROME, playwrightCore: PLAYWRIGHT_CORE },
  checks: [],
  pages: [],
  screenshots: [],
  consoleErrors: [],
  pageErrors: [],
  result: 'FAIL',
};
let server = null;
let browser = null;
let dir = null;
const startedAt = Date.now();

function check(condition, label, detail = '') {
  const ok = Boolean(condition);
  evidence.checks.push({ label, ok, ...(detail ? { detail } : {}) });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) throw new Error(`check failed: ${label}${detail ? ` (${detail})` : ''}`);
}

function fail(message) {
  evidence.error = String(message);
  console.error(`FAIL ${message}`);
}

function writeEvidence() {
  mkdirSync(dirname(REPORT), { recursive: true });
  evidence.durationMs = Date.now() - startedAt;
  const failures = evidence.checks.filter((c) => !c.ok).length;
  evidence.summary = { checks: evidence.checks.length, passed: evidence.checks.length - failures, failed: failures };
  writeFileSync(REPORT, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(`Evidence: ${REPORT}`);
}

async function pollTrace(page, predicate, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await page.evaluate(() => window.__shallGodotReferenceTrace || null);
    if (last && predicate(last)) return last;
    await page.waitForTimeout(50);
  }
  throw new Error(`trace timeout (${label}); last=${JSON.stringify(last)}`);
}

async function waitForTrace(page) {
  await page.waitForFunction(() => Boolean(window.__shallGodotReferenceTrace && window.__shallGodotReferenceTrace.draws > 1), null, { timeout: 90000 });
  return page.evaluate(() => window.__shallGodotReferenceTrace);
}

async function screenshot(page, name) {
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const file = join(SCREENSHOT_DIR, `${SHOT_PREFIX}-${name}.png`);
  await page.screenshot({ path: file });
  evidence.screenshots.push(file.slice(ROOT.length + 1));
  return file;
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm',
  '.pck': 'application/octet-stream', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json',
  '.ico': 'image/x-icon', '.css': 'text/css; charset=utf-8',
};

try {
  if (!existsSync(GODOT)) throw new Error(`Godot binary not found: ${GODOT}`);
  if (!existsSync(CHROME)) throw new Error(`Chrome binary not found: ${CHROME}`);
  if (!existsSync(join(PLAYWRIGHT_CORE, 'package.json'))) throw new Error(`playwright-core not found at ${PLAYWRIGHT_CORE}; npm install --prefix /tmp/shall-godot-visual playwright-core`);
  const { chromium } = require(PLAYWRIGHT_CORE);
  evidence.environment.playwrightCoreVersion = require(join(PLAYWRIGHT_CORE, 'package.json')).version;
  evidence.environment.godotVersion = (spawnSync(GODOT, ['--version'], { encoding: 'utf8' }).stdout || '').trim();
  evidence.environment.chromeVersion = (spawnSync(CHROME, ['--version'], { encoding: 'utf8' }).stdout || '').trim();

  // ---- generate + export ----
  dir = mkdtempSync(join(tmpdir(), 'shall-godot-parity-web-'));
  const files = buildGodotReferenceFiles({ title: 'Godot Reference Web Parity QA' });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  writeFileSync(join(dir, 'export_presets.cfg'), [
    '[preset.0]', '', 'name="Web"', 'platform="Web"', 'runnable=true', 'advanced_options=false', 'dedicated_server=false',
    'custom_features=""', 'export_filter="all_resources"', 'include_filter="*.ttf,*.txt"', 'exclude_filter="verify.gd,verify_external.gd"',
    'export_path="build/web/index.html"', 'encryption_include_filters=""', 'encryption_exclude_filters=""', 'encrypt_pck=false',
    'encrypt_directory=false', 'script_export_mode=2', '', '[preset.0.options]', '', 'custom_template/debug=""',
    'custom_template/release=""', 'variant/extensions_support=false', 'variant/thread_support=false',
    'vram_texture_compression/for_desktop=true', 'vram_texture_compression/for_mobile=false', 'html/export_icon=true',
    'html/custom_html_shell=""', 'html/head_include=""', 'html/canvas_resize_policy=2', 'html/focus_canvas_on_start=true',
    'html/experimental_virtual_keyboard=false', 'progressive_web_app/enabled=false', '',
  ].join('\n'));
  mkdirSync(join(dir, 'build/web'), { recursive: true });
  const importStep = spawnSync(GODOT, ['--headless', '--path', dir, '--import'], { encoding: 'utf8', timeout: 180000, maxBuffer: 32 * 1024 * 1024 });
  check(importStep.status === 0, 'Godot --import exits 0', `exit=${importStep.status}`);
  const webOut = join(dir, 'build/web/index.html');
  const exportStartedAt = Date.now();
  const exportStep = spawnSync(GODOT, ['--headless', '--path', dir, '--export-release', 'Web', webOut], { encoding: 'utf8', timeout: 180000, maxBuffer: 32 * 1024 * 1024 });
  evidence.export = {
    command: ['godot', '--headless', '--path', '<tmp>', '--export-release', 'Web', '<tmp>/build/web/index.html'],
    exitCode: exportStep.status, durationMs: Date.now() - exportStartedAt,
    stdoutTail: String(exportStep.stdout || '').trimEnd().split('\n').slice(-6).join('\n'),
  };
  check(exportStep.status === 0, 'Godot Web export exits 0', `exit=${exportStep.status}`);
  const webDir = join(dir, 'build/web');
  const exports = readdirSync(webDir).sort();
  evidence.export.files = exports.map((name) => ({ name, bytes: statSync(join(webDir, name)).size }));
  check(exports.includes('index.html') && exports.includes('index.js') && exports.includes('index.wasm') && exports.includes('index.pck'), 'Web export contains index.html/index.js/index.wasm/index.pck');

  // ---- ephemeral static server ----
  server = http.createServer((req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname);
      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const file = resolve(webDir, rel);
      if (!file.startsWith(webDir + sep) || !existsSync(file) || !statSync(file).isFile()) {
        res.writeHead(404); res.end('not found'); return;
      }
      res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      require('node:fs').createReadStream(file).pipe(res);
    } catch {
      res.writeHead(400); res.end('bad request');
    }
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}/index.html`;
  evidence.server = { bind: '127.0.0.1', port, singleThreadedExport: true };

  browser = await chromium.launch({
    executablePath: CHROME, headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage({ viewport: { width: 1100, height: 820 } });
  page.on('console', (msg) => {
    if (msg.type() === 'error') evidence.consoleErrors.push(msg.text().slice(0, 500));
  });
  page.on('pageerror', (err) => evidence.pageErrors.push(String(err).slice(0, 1000)));

  // ---- 1) valid query: opening overlay + character + animation + audio ----
  const cinematic = validExternalCinematic({
    panels: [
      { title: 'Opening', caption: 'A lantern wakes in the meadow.', durationMs: 8000, shot: 2, camera: 'slow push' },
      { title: 'The path', caption: 'The path opens under the fireflies.', durationMs: 9000 },
    ],
  });
  const validParams = { audio: validExternalAudio(), anim: validExternalAnimation(), cine: cinematic, character: GODOT_REFERENCE_EXTERNAL_SVG };
  const validQuery = buildGodotReferenceQuery(validParams);
  await page.goto(base + validQuery, { waitUntil: 'load', timeout: 90000 });
  const opening = await waitForTrace(page);
  await pollTrace(page, (t) => t.external && t.external.audio === 'accepted' && t.external.anim === 'accepted' && t.external.cine === 'accepted' && t.external.character === 'loaded', 'valid query accepted', 30000);
  const openingTrace = await page.evaluate(() => window.__shallGodotReferenceTrace);
  evidence.pages.push({ name: 'valid_query', queryParams: Object.keys(validParams), traceAtOpening: openingTrace });
  check(openingTrace.external.audio === 'accepted' && openingTrace.external.anim === 'accepted' && openingTrace.external.cine === 'accepted' && openingTrace.external.character === 'loaded', 'valid query: all four channels accepted/loaded', JSON.stringify(openingTrace.external));
  check(openingTrace.hasAudioCue === true && openingTrace.audioCueFrames === 3, 'valid query: audio cue accepted with 3 frequencies');
  check(openingTrace.animationClip === 'hop' && openingTrace.animationFrames === 3, 'valid query: hop animation accepted with 3 keyframes');
  check(openingTrace.hasCinematic === true && openingTrace.cinematicShots === 2 && openingTrace.cinematicScene === 'arrival' && openingTrace.cinematicActive === true, 'valid query: cinematic overlay opens on first panel');
  check(openingTrace.hasCharacter === true && openingTrace.characterLoaded === true, 'valid query: SVG character rasterized/loaded');
  check(openingTrace.levelId === 'meadow' && openingTrace.total === 3 && openingTrace.status === 'playing' && openingTrace.collected === 0, 'valid query: three-level game state intact');
  await screenshot(page, 'opening');

  // C dismisses the storyboard overlay (real key event through Chrome -> Godot).
  await page.locator('canvas').click({ position: { x: 480, y: 220 } });
  await page.keyboard.press('c');
  const dismissedTrace = await pollTrace(page, (t) => t.cinematicDismissed === true && t.cinematicActive === false, 'C dismisses cinematic');
  check(dismissedTrace.cinematicDismissed === true && dismissedTrace.cinematicActive === false, 'C key dismisses the cinematic overlay in the web export');
  evidence.pages[0].traceAfterDismiss = dismissedTrace;

  // Move to the first firefly (166,108) from start (76,190) with real key events.
  await page.keyboard.down('ArrowRight');
  await pollTrace(page, (t) => t.x >= 148 || t.collected >= 1, 'ArrowRight movement', 8000);
  await page.keyboard.up('ArrowRight');
  await page.keyboard.down('ArrowUp');
  const afterUp = await pollTrace(page, (t) => t.collected >= 1 || t.y <= 120, 'ArrowUp movement', 8000);
  await page.keyboard.up('ArrowUp');
  const collectedTrace = await pollTrace(page, (t) => t.collected >= 1, 'firefly collected', 8000);
  check(collectedTrace.collected >= 1, 'collecting a firefly through real keyboard input works', `collected=${collectedTrace.collected} x=${collectedTrace.x.toFixed(1)} y=${collectedTrace.y.toFixed(1)} afterUp=${afterUp.y.toFixed(1)}`);
  const audioTrace = await pollTrace(page, (t) => t.externalAudioPlays >= 1 && t.soundEvents >= 1, 'external audio cue fired', 5000);
  check(audioTrace.externalAudioPlays >= 1 && audioTrace.soundEvents >= 1, 'external audio cue plays on collect (trace counter)', `externalAudioPlays=${audioTrace.externalAudioPlays} soundEvents=${audioTrace.soundEvents}`);
  await page.waitForTimeout(250);
  evidence.pages[0].traceAfterCollect = await page.evaluate(() => window.__shallGodotReferenceTrace);
  await screenshot(page, 'playing');

  // ---- 2) invalid query: every payload rejected, no crash, game keeps running ----
  const invalidPage = await browser.newPage({ viewport: { width: 1100, height: 820 } });
  invalidPage.on('console', (msg) => { if (msg.type() === 'error') evidence.consoleErrors.push(`invalid: ${msg.text().slice(0, 500)}`); });
  invalidPage.on('pageerror', (err) => evidence.pageErrors.push(`invalid: ${String(err).slice(0, 1000)}`));
  await invalidPage.goto(`${base}?audio=!!!!&anim=!!!!&cine=!!!!&character=!!!!`, { waitUntil: 'load', timeout: 90000 });
  await waitForTrace(invalidPage);
  const invalidFirst = await pollTrace(invalidPage, (t) => t.external && t.external.audio === 'rejected', 'invalid query rejected', 30000);
  await invalidPage.waitForTimeout(500);
  const invalidTrace = await invalidPage.evaluate(() => window.__shallGodotReferenceTrace);
  evidence.pages.push({ name: 'invalid_query', trace: invalidTrace });
  check(['anim', 'audio', 'cine', 'character'].every((c) => invalidTrace.external[c] === 'rejected' && invalidTrace.external[`${c}Reason`] === 'invalid_base64_chars'), 'invalid query: every channel rejected with reason', JSON.stringify(invalidTrace.external));
  check(invalidTrace.hasAudioCue === false && invalidTrace.hasCinematic === false && invalidTrace.characterLoaded === false && invalidTrace.cinematicActive === false, 'invalid query: no external asset state leaks');
  check(invalidTrace.status === 'playing' && invalidTrace.total === 3 && invalidTrace.levelId === 'meadow', 'invalid query: game still running on the meadow level');
  check(invalidTrace.draws > invalidFirst.draws, 'invalid query: render loop keeps advancing after rejected payloads', `draws ${invalidFirst.draws} -> ${invalidTrace.draws}`);
  await screenshot(invalidPage, 'invalid-fallback');

  // ---- 3) no query: baseline reference game unaffected ----
  const plainPage = await browser.newPage({ viewport: { width: 1100, height: 820 } });
  plainPage.on('pageerror', (err) => evidence.pageErrors.push(`plain: ${String(err).slice(0, 1000)}`));
  await plainPage.goto(base, { waitUntil: 'load', timeout: 90000 });
  await waitForTrace(plainPage);
  const plainTrace = await pollTrace(plainPage, (t) => t.external && t.external.audio === 'absent' && t.draws > 2, 'plain page baseline', 30000);
  evidence.pages.push({ name: 'no_query', trace: plainTrace });
  check(['anim', 'audio', 'cine', 'character'].every((c) => plainTrace.external[c] === 'absent'), 'no query: all channels absent');
  check(plainTrace.levelId === 'meadow' && plainTrace.total === 3 && plainTrace.status === 'playing', 'no query: baseline three-level game still starts');
  check(evidence.pageErrors.length === 0, 'no uncaught page errors in any page', JSON.stringify(evidence.pageErrors));
  check(evidence.consoleErrors.length === 0, 'no console errors in any page', JSON.stringify(evidence.consoleErrors));
  evidence.result = 'PASS';
} catch (error) {
  fail(error && error.stack ? error.stack : error);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) await new Promise((done) => server.close(done));
  if (dir && process.env.KEEP_QA_DATA !== '1') rmSync(dir, { recursive: true, force: true });
  writeEvidence();
}
process.exit(evidence.result === 'PASS' ? 0 : 1);
