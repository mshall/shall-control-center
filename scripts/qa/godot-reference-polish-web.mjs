#!/usr/bin/env node
/**
 * Real Godot 4.8 Web export + Chromium QA for the Godot reference polish workstream.
 *
 * - generates the reference project in a throwaway directory
 * - exports it with the local Godot Web template (single-threaded preset)
 * - serves build/web on an ephemeral 127.0.0.1 port
 * - baseline (3 levels, Arrows/WASD, audio + M mute, trace elapsed)
 * - Arabic RTL: screenshot + mirrored d-pad (real mouse hold at the mirrored rects)
 * - world= override: generated world with shadow (trace shadowX/Y), generated
 *   world + all external channels, single-level completion + N replay,
 *   rejection fallback to the default three levels
 * - writes reports/evidence/godot-reference-polish-web-2026-12-21.json and
 *   reports/screenshots/godot-reference-polish-2026-12-21-*.png
 *
 * Usage: node scripts/qa/godot-reference-polish-web.mjs
 * Env:   GODOT_BIN, CHROME_PATH, PLAYWRIGHT_CORE (playwright-core package dir)
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
const REPORT = join(ROOT, 'reports/evidence/godot-reference-polish-web-2026-12-21.json');
const SCREENSHOT_DIR = join(ROOT, 'reports/screenshots');
const SHOT_PREFIX = 'godot-reference-polish-2026-12-21';

const require = createRequire(import.meta.url);
const VIEWPORT = { width: 1100, height: 820 };
const evidence = {
  area: 'godot-reference-polish',
  workstream: 'godot-polish (worker-18)',
  mode: 'web_export_chrome_headless',
  generatedAt: new Date().toISOString(),
  environment: { node: process.version, platform: process.platform, godotBinary: GODOT, chromeBinary: CHROME, playwrightCore: PLAYWRIGHT_CORE },
  checks: [],
  pages: [],
  screenshots: [],
  consoleErrors: [],
  pageErrors: [],
  godotLogLines: [],
  result: 'FAIL',
};
let server = null;
let browser = null;
let dir = null;
const startedAt = Date.now();
const allConsole = [];

function check(condition, label, detail = '') {
  const ok = Boolean(condition);
  evidence.checks.push({ label, ok, ...(detail ? { detail } : {}) });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) throw new Error(`check failed: ${label}${detail ? ` (${detail})` : ''}`);
}

function writeEvidence() {
  mkdirSync(dirname(REPORT), { recursive: true });
  evidence.durationMs = Date.now() - startedAt;
  const failures = evidence.checks.filter((c) => !c.ok).length;
  evidence.summary = { checks: evidence.checks.length, passed: evidence.checks.length - failures, failed: failures };
  evidence.godotLogLines = allConsole.filter((line) => /SHALL_GODOT|Godot Engine|Build configuration/.test(line)).slice(-40);
  writeFileSync(REPORT, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(`Evidence: ${REPORT}`);
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function trace(page) {
  return page.evaluate(() => window.__shallGodotReferenceTrace || null);
}

async function pollTrace(page, predicate, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await trace(page);
    if (last && predicate(last)) return last;
    await sleep(50);
  }
  throw new Error(`trace timeout (${label}); last=${JSON.stringify(last)}`);
}

async function waitForTrace(page) {
  await page.waitForFunction(() => Boolean(window.__shallGodotReferenceTrace && window.__shallGodotReferenceTrace.draws > 1), null, { timeout: 90000 });
  return trace(page);
}

async function screenshot(page, name) {
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const file = join(SCREENSHOT_DIR, `${SHOT_PREFIX}-${name}.png`);
  await page.screenshot({ path: file });
  evidence.screenshots.push(file.slice(ROOT.length + 1));
  return file;
}

function attachLogging(page, prefix) {
  page.on('console', (msg) => {
    const line = `${prefix}:${msg.type()}: ${msg.text().slice(0, 400)}`;
    allConsole.push(line);
    if (msg.type() === 'error') evidence.consoleErrors.push(line.slice(0, 500));
  });
  page.on('pageerror', (err) => evidence.pageErrors.push(`${prefix}: ${String(err).slice(0, 1000)}`));
}

async function newPage(context, prefix) {
  const page = await context.newPage();
  attachLogging(page, prefix);
  return page;
}

/** Logical 640x460 game coordinates -> CSS page pixels (stretch aspect=keep letterbox). */
async function logicalPoint(page, lx, ly) {
  const box = await page.locator('canvas').boundingBox();
  const scale = Math.min(box.width / 640, box.height / 460);
  return {
    x: box.x + (box.width - 640 * scale) / 2 + lx * scale,
    y: box.y + (box.height - 460 * scale) / 2 + ly * scale,
    scale,
    box,
  };
}

async function clickPlayfield(page, lx = 320, ly = 150) {
  const pt = await logicalPoint(page, lx, ly);
  await page.mouse.click(pt.x, pt.y);
  await sleep(80);
}

async function holdDpad(page, lx, ly, predicate, label, timeout = 4000) {
  const pt = await logicalPoint(page, lx, ly);
  await page.mouse.move(pt.x, pt.y);
  await page.mouse.down();
  try {
    return await pollTrace(page, predicate, label, timeout);
  } finally {
    await page.mouse.up();
    await sleep(80);
  }
}

async function resetLevel(page, expectedX = 76, expectedY = 190) {
  await page.keyboard.press('r');
  return pollTrace(page, (t) => Math.abs(t.x - expectedX) < 1 && Math.abs(t.y - expectedY) < 1 && t.collected === 0 && t.status === 'playing', 'R resets to start');
}

async function collectFirstFirefly(page, expectedCollected = 1) {
  await page.keyboard.down('ArrowRight');
  await pollTrace(page, (t) => t.x >= 148 || t.collected >= expectedCollected, 'ArrowRight toward firefly', 6000);
  await page.keyboard.up('ArrowRight');
  await page.keyboard.down('ArrowUp');
  await pollTrace(page, (t) => t.collected >= expectedCollected || t.y <= 120, 'ArrowUp toward firefly', 6000);
  await page.keyboard.up('ArrowUp');
  return pollTrace(page, (t) => t.collected >= expectedCollected, 'firefly collected', 4000);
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
  dir = mkdtempSync(join(tmpdir(), 'shall-godot-polish-web-'));
  const files = buildGodotReferenceFiles({ title: 'Godot Reference Polish QA' });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  writeFileSync(join(dir, 'export_presets.cfg'), [
    '[preset.0]', '', 'name="Web"', 'platform="Web"', 'runnable=true', 'advanced_options=false', 'dedicated_server=false',
    'custom_features=""', 'export_filter="all_resources"', 'include_filter="*.ttf,*.txt"', 'exclude_filter="verify.gd,verify_external.gd,verify_world.gd"',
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
  const exported = readdirSync(webDir).sort();
  evidence.export.files = exported.map((name) => ({ name, bytes: statSync(join(webDir, name)).size }));
  check(exported.includes('index.html') && exported.includes('index.js') && exported.includes('index.wasm') && exported.includes('index.pck'), 'Web export contains index.html/index.js/index.wasm/index.pck');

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
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}/index.html`;
  evidence.server = { bind: '127.0.0.1', port, singleThreadedExport: true };

  browser = await chromium.launch({
    executablePath: CHROME, headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
  });

  // =====================================================================
  // 1) Baseline English page: 3 levels, trace fields, Arrows/WASD, audio/mute
  // =====================================================================
  const ctxA = await browser.newContext({ viewport: VIEWPORT });
  const page = await newPage(ctxA, 'baseline');
  await page.goto(base, { waitUntil: 'load', timeout: 90000 });
  await waitForTrace(page);
  const baseTrace = await pollTrace(page, (t) => t.world === 'absent' && t.draws > 2, 'baseline trace', 30000);
  evidence.pages.push({ name: 'baseline', traceAtStart: baseTrace });

  check(baseTrace.world === 'absent' && baseTrace.worldReason === null, 'baseline: world status absent');
  check(baseTrace.levelCount === 3 && baseTrace.levelId === 'meadow' && baseTrace.total === 3 && baseTrace.levelSeed === 11 && baseTrace.levelTitle === 'First Light', 'baseline: default three-level reference preserved');
  check(baseTrace.hasShadow === false && baseTrace.shadowX === null && baseTrace.shadowY === null && baseTrace.shadowSpeed === null, 'baseline: meadow has no shadow and trace reports null shadow');
  check(typeof baseTrace.elapsed === 'number' && baseTrace.elapsed >= 0 && Number.isInteger(baseTrace.elapsedMs) && baseTrace.elapsedMs >= 0, 'baseline: trace exposes numeric elapsed/elapsedMs', `elapsed=${baseTrace.elapsed} elapsedMs=${baseTrace.elapsedMs}`);
  check(['audio', 'anim', 'cine', 'character'].every((c) => baseTrace.external[c] === 'absent'), 'baseline: external channels absent');
  const expectedKeys = ['x', 'y', 'level', 'levelId', 'collected', 'total', 'stumbles', 'status', 'done', 'remaining', 'completed', 'variant', 'language', 'fps', 'soundEvents', 'muted', 'external', 'externalAudioPlays', 'hasCharacter', 'characterLoaded', 'animationClip', 'animationFrames', 'hasAudioCue', 'audioCueFrames', 'hasCinematic', 'cinematicShots', 'cinematicScene', 'cinematicActive', 'cinematicPanel', 'cinematicFinished', 'cinematicDismissed', 'animationTime', 'draws', 'elapsed', 'elapsedMs', 'hasShadow', 'shadowX', 'shadowY', 'shadowSpeed', 'world', 'worldReason', 'levelCount', 'levelTitle', 'levelSeed'];
  const missingKeys = expectedKeys.filter((key) => !(key in baseTrace));
  check(missingKeys.length === 0, 'baseline: trace keeps every legacy key and adds the new ones', missingKeys.join(','));

  const e1 = await trace(page);
  await sleep(350);
  const e2 = await trace(page);
  check(e2.elapsed > e1.elapsed && e2.elapsedMs >= e1.elapsedMs, 'baseline: elapsed advances in the trace', `${e1.elapsed.toFixed(3)} -> ${e2.elapsed.toFixed(3)}`);

  await clickPlayfield(page);
  const beforeArrow = await trace(page);
  await page.keyboard.down('ArrowRight');
  const afterArrow = await pollTrace(page, (t) => t.x >= beforeArrow.x + 15, 'ArrowRight movement', 4000);
  await page.keyboard.up('ArrowRight');
  check(afterArrow.x >= beforeArrow.x + 15, 'baseline: real ArrowRight moves the player', `x ${beforeArrow.x.toFixed(1)} -> ${afterArrow.x.toFixed(1)}`);
  const beforeW = await trace(page);
  await page.keyboard.down('w');
  const afterW = await pollTrace(page, (t) => t.y <= beforeW.y - 8, 'W movement', 4000);
  await page.keyboard.up('w');
  check(afterW.y <= beforeW.y - 8, 'baseline: real W key moves the player up', `y ${beforeW.y.toFixed(1)} -> ${afterW.y.toFixed(1)}`);
  const beforeD = await trace(page);
  await page.keyboard.down('d');
  const afterD = await pollTrace(page, (t) => t.x >= beforeD.x + 8, 'D movement', 4000);
  await page.keyboard.up('d');
  check(afterD.x >= beforeD.x + 8, 'baseline: real D key moves the player right', `x ${beforeD.x.toFixed(1)} -> ${afterD.x.toFixed(1)}`);

  await resetLevel(page);
  await sleep(200);
  await screenshot(page, 'english-hud');
  const traceBeforeAudio = await trace(page);
  await page.keyboard.press('r');
  await pollTrace(page, (t) => t.collected === 0 && Math.abs(t.x - 76) < 1, 'reset before audio test');
  const collected1 = await collectFirstFirefly(page, 1);
  const soundAfterFirst = collected1.soundEvents;
  check(soundAfterFirst >= traceBeforeAudio.soundEvents + 2, 'baseline: default collect cue still fires (two tones)', `soundEvents ${traceBeforeAudio.soundEvents} -> ${soundAfterFirst}`);

  await page.keyboard.press('m');
  const mutedTrace = await pollTrace(page, (t) => t.muted === true, 'M mutes');
  await resetLevel(page);
  const collectedMuted = await collectFirstFirefly(page, 1);
  check(mutedTrace.muted === true && collectedMuted.soundEvents === soundAfterFirst, 'baseline: M mute suppresses new sound cues', `soundEvents stays ${collectedMuted.soundEvents}`);
  await page.keyboard.press('m');
  await pollTrace(page, (t) => t.muted === false, 'M unmutes');
  await resetLevel(page);
  const collectedUnmuted = await collectFirstFirefly(page, 1);
  check(collectedUnmuted.soundEvents >= soundAfterFirst + 2, 'baseline: unmute restores default collect cue', `soundEvents ${soundAfterFirst} -> ${collectedUnmuted.soundEvents}`);

  // =====================================================================
  // 2) Arabic RTL HUD screenshot + mirrored d-pad hit rects
  // =====================================================================
  await resetLevel(page);
  await page.keyboard.press('l');
  const arabic = await pollTrace(page, (t) => t.language === 'ar', 'L switches to Arabic');
  await sleep(350);
  check(arabic.language === 'ar' && arabic.levelTitle === 'الضوء الأول', 'arabic: language toggled and level title is Arabic');
  await screenshot(page, 'arabic-rtl-hud');
  evidence.pages.push({ name: 'arabic_rtl', trace: await trace(page) });

  await resetLevel(page);
  const beforeArRight = await trace(page);
  const afterArRight = await holdDpad(page, 585, 422, (t) => t.x >= beforeArRight.x + 20, 'Arabic mirrored d-pad right');
  check(afterArRight.x >= beforeArRight.x + 20 && afterArRight.y === beforeArRight.y, 'arabic: mirrored right d-pad button moves right', `x ${beforeArRight.x.toFixed(1)} -> ${afterArRight.x.toFixed(1)}`);
  await resetLevel(page);
  const beforeArLeft = await trace(page);
  const afterArLeft = await holdDpad(page, 517, 422, (t) => t.x <= beforeArLeft.x - 20, 'Arabic mirrored d-pad left');
  check(afterArLeft.x <= beforeArLeft.x - 20, 'arabic: mirrored left d-pad button moves left', `x ${beforeArLeft.x.toFixed(1)} -> ${afterArLeft.x.toFixed(1)}`);

  await resetLevel(page);
  await page.keyboard.press('v');
  const arabicMessage = await pollTrace(page, (t) => t.variant === 'twilight', 'V variant switch in Arabic');
  await sleep(250);
  await screenshot(page, 'arabic-rtl-message');
  check(arabicMessage.variant === 'twilight' && arabicMessage.language === 'ar', 'arabic: variant message rendered in Arabic RTL layout');
  await page.keyboard.press('l');
  await pollTrace(page, (t) => t.language === 'en', 'L back to English');
  await page.keyboard.press('v');
  const backToEnglish = await pollTrace(page, (t) => t.variant === 'classic' && t.muted === false, 'restore classic/unmuted');
  check(backToEnglish.language === 'en' && backToEnglish.variant === 'classic' && backToEnglish.muted === false, 'baseline: English/classic/unmuted restored before closing');
  await ctxA.close();

  // =====================================================================
  // 3) world= override with shadow (isolated browser context / storage)
  // =====================================================================
  const b64u = (text) => Buffer.from(text, 'utf8').toString('base64url');
  const worldA = { seed: 17, start: { x: 100, y: 200 }, exit: { x: 520, y: 140, w: 62, h: 64 }, walls: [[300, 80, 24, 120], [300, 240, 24, 100]], fireflies: [[160, 160], [260, 240], [470, 200]], shadow: true };
  const ctxW = await browser.newContext({ viewport: VIEWPORT });
  const worldPage = await newPage(ctxW, 'world_shadow');
  await worldPage.goto(`${base}?world=${b64u(JSON.stringify(worldA))}`, { waitUntil: 'load', timeout: 90000 });
  await waitForTrace(worldPage);
  const worldTrace = await pollTrace(worldPage, (t) => t.world === 'loaded' && t.levelCount === 1, 'world loaded', 30000);
  evidence.pages.push({ name: 'world_shadow', trace: worldTrace });
  check(worldTrace.world === 'loaded' && worldTrace.worldReason === null && worldTrace.levelCount === 1, 'world: valid override installs exactly one generated level');
  check(worldTrace.levelId === 'generated' && worldTrace.levelTitle === 'Generated World' && worldTrace.total === 3 && worldTrace.collected === 0 && worldTrace.status === 'playing', 'world: generated level state is playable with 3 fireflies');
  check(worldTrace.x === 100 && worldTrace.y === 200 && worldTrace.levelSeed === 17 && worldTrace.level === 0, 'world: start position and seed come from the query');
  const initialShadowDistance = Math.hypot(140 - 100, 160 - 200);
  const currentShadowDistance = Math.hypot(worldTrace.shadowX - 100, worldTrace.shadowY - 200);
  check(worldTrace.hasShadow === true && worldTrace.shadowSpeed === 36 && worldTrace.shadowX <= 140 && worldTrace.shadowY >= 160 && currentShadowDistance < initialShadowDistance, 'world: generated shadow starts at (140,160) and homes toward the player at speed 36', `shadow=(${worldTrace.shadowX},${worldTrace.shadowY}) distance ${initialShadowDistance.toFixed(1)} -> ${currentShadowDistance.toFixed(1)}`);
  const shadowMove = await pollTrace(worldPage, (t) => t.shadowX < 140 && t.shadowY > 160, 'shadow moves toward player', 3000);
  check(shadowMove.shadowX < 140 && shadowMove.shadowY > 160 && shadowMove.shadowSpeed === 36, 'world: trace shadowX/shadowY follow the homing shadow', `(${worldTrace.shadowX.toFixed(1)},${worldTrace.shadowY.toFixed(1)}) -> (${shadowMove.shadowX.toFixed(1)},${shadowMove.shadowY.toFixed(1)})`);
  await screenshot(worldPage, 'world-shadow');
  await ctxW.close();

  // =====================================================================
  // 4) world= + external query pipeline + single-level completion + replay
  // =====================================================================
  const worldB = { seed: 42, start: { x: 100, y: 200 }, exit: { x: 330, y: 190, w: 62, h: 64 }, walls: [], fireflies: [[150, 200], [210, 200], [270, 200]], shadow: false };
  const externalQuery = buildGodotReferenceQuery({
    audio: validExternalAudio(),
    anim: validExternalAnimation(),
    // Long panels: the C-to-dismiss check must not race a naturally finishing
    // 500 ms storyboard on a slower headless run.
    cine: validExternalCinematic({ panels: [
      { title: 'Opening', caption: 'A lantern wakes in the meadow.', durationMs: 8000, shot: 2, camera: 'slow push' },
      { title: 'The path', caption: 'The path opens under the fireflies.', durationMs: 9000 },
    ] }),
    character: GODOT_REFERENCE_EXTERNAL_SVG,
  });
  const ctxE = await browser.newContext({ viewport: VIEWPORT });
  const completePage = await newPage(ctxE, 'world_external');
  await completePage.goto(`${base}${externalQuery}&world=${b64u(JSON.stringify(worldB))}`, { waitUntil: 'load', timeout: 90000 });
  await waitForTrace(completePage);
  const combined = await pollTrace(completePage, (t) => t.world === 'loaded' && t.external.audio === 'accepted' && t.external.anim === 'accepted' && t.external.cine === 'accepted' && t.external.character === 'loaded', 'world + external query accepted', 30000);
  evidence.pages.push({ name: 'world_external', trace: combined });
  check(combined.world === 'loaded' && combined.levelCount === 1 && combined.levelId === 'generated' && combined.total === 3, 'world+external: generated world loads alongside external payloads');
  check(combined.external.audio === 'accepted' && combined.external.anim === 'accepted' && combined.external.cine === 'accepted' && combined.external.character === 'loaded', 'world+external: all four external channels accepted/loaded', JSON.stringify(combined.external));
  check(combined.hasAudioCue === true && combined.audioCueFrames === 3 && combined.animationClip === 'hop' && combined.animationFrames === 3 && combined.hasCharacter === true && combined.characterLoaded === true, 'world+external: audio/anim/character state intact');
  check(combined.hasCinematic === true && combined.cinematicShots === 2 && combined.cinematicScene === 'arrival' && combined.cinematicActive === true, 'world+external: cinematic overlay still opens');
  check(combined.hasShadow === false && combined.shadowX === null, 'world+external: shadow:false produces no shadow');
  await clickPlayfield(completePage);
  await completePage.keyboard.press('c');
  const dismissed = await pollTrace(completePage, (t) => t.cinematicDismissed === true && t.cinematicActive === false, 'C dismiss cinematic');
  check(dismissed.cinematicDismissed === true, 'world+external: C still dismisses the cinematic overlay');
  await sleep(150);
  await screenshot(completePage, 'world-external');

  // Complete the single generated level with real ArrowRight key hold.
  await completePage.keyboard.down('ArrowRight');
  let completedTrace;
  try {
    completedTrace = await pollTrace(completePage, (t) => t.status === 'all_complete' && t.done === true, 'generated world completes', 8000);
  } finally {
    await completePage.keyboard.up('ArrowRight');
  }
  evidence.pages.push({ name: 'world_complete', trace: completedTrace });
  check(completedTrace.status === 'all_complete' && completedTrace.done === true && completedTrace.completed === 1 && completedTrace.collected === 3 && completedTrace.total === 3 && completedTrace.levelCount === 1, 'world: collecting all fireflies and reaching the exit completes the single-level run');
  check(typeof completedTrace.elapsed === 'number' && completedTrace.elapsed > 0.5 && Math.abs(completedTrace.elapsedMs - completedTrace.elapsed * 1000) < 60, 'world: elapsed/elapsedMs measured on completion', `elapsed=${completedTrace.elapsed.toFixed(2)} elapsedMs=${completedTrace.elapsedMs}`);
  await sleep(150);
  const completeEnShot = await screenshot(completePage, 'world-complete-en');
  await completePage.keyboard.press('l');
  const completionArabic = await pollTrace(completePage, (t) => t.language === 'ar', 'L on completion overlay');
  await sleep(250);
  const completeArShot = await screenshot(completePage, 'world-complete-ar');
  check(completionArabic.language === 'ar' && completionArabic.levelTitle === 'عالم مولد' && completionArabic.status === 'all_complete', 'world+external: completion overlay survives L to Arabic');
  check(!readFileSync(completeEnShot).equals(readFileSync(completeArShot)), 'world+external: completion overlay repaints in Arabic RTL (screenshot differs from English)');
  await completePage.keyboard.press('l');
  await pollTrace(completePage, (t) => t.language === 'en', 'L back to English');
  await completePage.keyboard.press('n');
  const replayed = await pollTrace(completePage, (t) => t.status === 'playing' && t.done === false && t.collected === 0 && t.x === 100 && t.y === 200, 'N replays generated world');
  check(replayed.status === 'playing' && replayed.level === 0 && replayed.levelCount === 1 && replayed.completed === 0, 'world: N replays the single generated world from its start');
  await ctxE.close();

  // =====================================================================
  // 5) rejected world= falls back to the default three levels
  // =====================================================================
  const ctxR = await browser.newContext({ viewport: VIEWPORT });
  const rejectedPage = await newPage(ctxR, 'world_rejected');
  const badWorld = { ...worldA, start: { x: 5, y: 200 } };
  await rejectedPage.goto(`${base}?world=${b64u(JSON.stringify(badWorld))}`, { waitUntil: 'load', timeout: 90000 });
  await waitForTrace(rejectedPage);
  const rejected = await pollTrace(rejectedPage, (t) => t.world === 'rejected', 'world rejected', 30000);
  evidence.pages.push({ name: 'world_rejected', trace: rejected });
  check(rejected.world === 'rejected' && rejected.worldReason === 'world_start_outside', 'world rejected: reason exposed and safe', String(rejected.worldReason));
  check(rejected.levelCount === 3 && rejected.levelId === 'meadow' && rejected.total === 3 && rejected.status === 'playing' && rejected.levelSeed === 11, 'world rejected: default three-level game remains intact');
  const rejectedDraw1 = await trace(rejectedPage);
  await sleep(300);
  const rejectedDraw2 = await trace(rejectedPage);
  check(rejectedDraw2.draws > rejectedDraw1.draws, 'world rejected: render loop keeps running', `draws ${rejectedDraw1.draws} -> ${rejectedDraw2.draws}`);
  await screenshot(rejectedPage, 'world-rejected');

  await rejectedPage.goto(`${base}?world=!!!!`, { waitUntil: 'load', timeout: 90000 });
  await waitForTrace(rejectedPage);
  const badB64 = await pollTrace(rejectedPage, (t) => t.world === 'rejected', 'malformed world rejected', 30000);
  check(badB64.world === 'rejected' && badB64.worldReason === 'invalid_base64_chars' && badB64.levelCount === 3 && badB64.levelId === 'meadow', 'malformed world base64 rejected safely, defaults intact');
  evidence.pages.push({ name: 'world_rejected_b64', trace: badB64 });
  await ctxR.close();

  check(evidence.pageErrors.length === 0, 'no uncaught page errors in any page', JSON.stringify(evidence.pageErrors));
  check(evidence.consoleErrors.length === 0, 'no console errors in any page', JSON.stringify(evidence.consoleErrors));
  check(allConsole.some((line) => /SHALL_GODOT_REFERENCE_ARABIC_FONT_OK/.test(line)), 'Arabic font loads in the web export (log marker)');
  evidence.result = 'PASS';
} catch (error) {
  evidence.error = error && error.stack ? error.stack : String(error);
  console.error(`FAIL ${evidence.error}`);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) await new Promise((done) => server.close(done));
  if (dir && process.env.KEEP_QA_DATA !== '1') rmSync(dir, { recursive: true, force: true });
  writeEvidence();
}
process.exit(evidence.result === 'PASS' ? 0 : 1);
