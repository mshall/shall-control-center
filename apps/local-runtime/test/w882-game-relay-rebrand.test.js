// W882 — VANTHOR rebrand of the Lantern Meadows /game/ reference slice and the
// Android/iOS wrapper asset copies. Pins canonical copy, approved artwork,
// manifest/service-worker behavior and guards against legacy short-name and
// legacy 53B artwork regressions. Relay pairing-page brand tests live in
// apps/remote-relay/test/vanthor-pair-brand.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const read = (rel) => readFileSync(resolve(ROOT, rel), 'utf8');
const TOKENS = JSON.parse(read('brand/vanthor/design-tokens.json'));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

const GAME_FILES = ['index.html', 'game.js', 'style.css', 'manifest.webmanifest', 'sw.js'];
const ANDROID_PROJECT = 'game/reference/android/LanternMeadows/app/src/main';
const ANDROID_WWW = `${ANDROID_PROJECT}/assets/www`;
const ANDROID_RES = `${ANDROID_PROJECT}/res`;

test('game reference source, dist and served /game/ copy are Vanthor with approved artwork tokens', async () => {
  for (const file of GAME_FILES) {
    assert.deepEqual(readFileSync(resolve(ROOT, 'game/reference/dist', file)), readFileSync(resolve(ROOT, 'game/reference/src', file)), `${file} dist matches src`);
  }
  const html = read('game/reference/dist/index.html');
  assert.ok(html.includes('<title>Lantern Meadows — Vanthor reference slice</title>'));
  assert.ok(html.includes('<img src="/game/icon.svg" alt="Vanthor" width="28" height="28" />'));
  assert.ok(html.includes('<span class="small" data-i18n="subtitle">Vanthor playable reference slice</span>'));
  assert.ok(html.includes('<a href="/" data-i18n="backToVanthor">Back to Vanthor</a>'));
  assert.ok(html.includes('<meta name="theme-color" content="#141614" />'));
  assert.ok(html.includes('<meta charset="utf-8" />'));
  assert.ok(html.includes('name="viewport"'));
  // Structural hooks and routes stay stable.
  for (const hook of ['id="game-canvas"', 'id="language-select"', 'id="variant-select"', 'id="mute-button"', 'id="reset-button"', 'id="next-button"', 'id="restart-button"', 'href="/game/manifest.webmanifest"', 'src="/game/game.js"', 'href="/game/style.css"', 'href="/game/icon.svg"']) {
    assert.ok(html.includes(hook), `index.html keeps ${hook}`);
  }
  assert.ok(!html.includes('backToShall'));

  const js = read('game/reference/dist/game.js');
  assert.ok(js.includes("title: 'Lantern Meadows', productName: 'Vanthor', subtitle: 'Vanthor playable reference slice'"));
  assert.ok(js.includes("productName: 'فانثور', subtitle: 'لعبة مرجعية قابلة للعب من فانثور'"));
  assert.ok(js.includes("backToVanthor: 'Back to Vanthor'"));
  assert.ok(js.includes("backToVanthor: 'العودة إلى فانثور'"));
  assert.ok(js.includes("document.title = `${t('title')} — ${t('productName')}`;"));
  assert.ok(js.includes("dir = save.language === 'ar' ? 'rtl' : 'ltr'"), 'RTL localization behavior preserved');
  // Stable technical identifiers / storage keys stay aliased, not rebranded.
  assert.ok(js.includes('window.__shallGame'));
  assert.ok(js.includes("SAVE_KEY = 'shall.lantern-meadows.save.v1'"));
  for (const file of ['index.html', 'game.js', 'manifest.webmanifest', 'sw.js']) {
    const text = read(`game/reference/dist/${file}`);
    assert.doesNotMatch(text, /\bShall\b/, `${file} has no legacy short name`);
    assert.ok(!text.includes('شال'), `${file} has no legacy Arabic short name`);
  }

  const manifest = JSON.parse(read('game/reference/dist/manifest.webmanifest'));
  assert.equal(manifest.name, 'Lantern Meadows — Vanthor reference slice');
  assert.equal(manifest.short_name, 'Lantern Meadows');
  assert.equal(manifest.start_url, '/game/');
  assert.equal(manifest.scope, '/game/');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.background_color, TOKENS.color.palette.warmIvory);
  assert.equal(manifest.theme_color, TOKENS.color.palette.obsidian);
  assert.deepEqual(manifest.icons.map((icon) => icon.src), ['/game/icon-192.png', '/game/icon-512.png', '/game/icon.svg']);
  assert.deepEqual(Object.keys(manifest).sort(), ['background_color', 'description', 'display', 'icons', 'name', 'scope', 'short_name', 'start_url', 'theme_color']);

  const sw = read('game/reference/dist/sw.js');
  assert.ok(sw.includes("const CACHE = 'shall-game-lantern-v3-vanthor';"), 'cache key bumped so old cached legacy artwork is purged');
  assert.ok(sw.includes("key.startsWith('shall-game-')"), 'stable cache cleanup prefix kept');
  assert.ok(sw.includes("'/game/icon.svg', '/game/icon-192.png', '/game/icon-512.png'"));
  assert.ok(!sw.includes('v2-icons'));

  // Built manifest integrity for the changed files.
  const build = JSON.parse(read('game/reference/dist/build-manifest.json'));
  for (const file of GAME_FILES) {
    const bytes = readFileSync(resolve(ROOT, 'game/reference/dist', file));
    assert.equal(build.files[file].bytes, bytes.length);
    assert.equal(build.files[file].sha256, sha(bytes));
  }

  // No legacy 53B / mascot / renderer residue anywhere in the game source,
  // dist or Android wrapper assets.
  const scanDirs = [
    ['game/reference/src', GAME_FILES],
    ['game/reference/dist', [...GAME_FILES, 'build-manifest.json']],
    [ANDROID_WWW, [...GAME_FILES, 'build-manifest.json', 'icon.svg']],
  ];
  for (const [dir, files] of scanDirs) {
    for (const file of files) {
      const text = readFileSync(resolve(ROOT, dir, file)).toString('utf8');
      assert.doesNotMatch(text, /\bShall\b/, `${dir}/${file} has no legacy short name`);
      assert.ok(!text.includes('شال'), `${dir}/${file} has no legacy Arabic short name`);
      assert.ok(!text.includes('53B'), `${dir}/${file} has no legacy 53B artwork reference`);
      assert.doesNotMatch(text, /mascot|renderShallLogo|shallLogoCtl/i, `${dir}/${file} has no legacy mascot/renderer`);
      assert.ok(!text.includes('backToShall'));
    }
  }

  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  try {
    const index = await runtime.app.request('/game/');
    assert.equal(index.status, 200);
    const servedHtml = await index.text();
    assert.ok(servedHtml.includes('<title>Lantern Meadows — Vanthor reference slice</title>'));
    assert.ok(servedHtml.includes('Back to Vanthor'));
    assert.ok(servedHtml.includes('alt="Vanthor"'));
    assert.doesNotMatch(servedHtml, /\bShall\b/);
    assert.ok(!servedHtml.includes('شال'));
    const servedJs = await (await runtime.app.request('/game/game.js')).text();
    assert.ok(servedJs.includes('فانثور'));
    assert.doesNotMatch(servedJs, /\bShall\b/);
    assert.ok(!servedJs.includes('شال'));
    const servedManifest = await (await runtime.app.request('/game/manifest.webmanifest')).json();
    assert.equal(servedManifest.name, 'Lantern Meadows — Vanthor reference slice');
    assert.equal(servedManifest.theme_color, '#141614');
    assert.ok((await (await runtime.app.request('/game/sw.js')).text()).includes('shall-game-lantern-v3-vanthor'));
    assert.equal((await runtime.app.request('/game')).status, 302);
  } finally {
    runtime.db.close();
  }
});

test('Android/iOS wrapper copies use approved Vanthor artwork and build scripts sync Vanthor sources', () => {
  const www = (file) => readFileSync(resolve(ROOT, ANDROID_WWW, file));
  for (const file of [...GAME_FILES, 'build-manifest.json']) {
    assert.deepEqual(www(file), readFileSync(resolve(ROOT, 'game/reference/dist', file)), `Android www/${file} matches rebuilt dist`);
  }
  assert.deepEqual(www('icon.svg'), readFileSync(resolve(ROOT, 'brand/vanthor/app-icons/svg/vanthor-app-icon-dark.svg')));
  const iconSvg = www('icon.svg').toString('utf8');
  assert.ok(iconSvg.includes('aria-label="Vanthor application icon"'));
  assert.ok(iconSvg.includes('#141614') && iconSvg.includes('#F4F3EF'));
  assert.ok(!iconSvg.includes('Shall'));
  assert.ok(!/<(?:script|image|foreignObject|text|style)\b/i.test(iconSvg));
  assert.ok(!/\s(?:href|xlink:href|on\w+)=/i.test(iconSvg));
  assert.deepEqual(www('icon-192.png'), readFileSync(resolve(ROOT, 'brand/vanthor/app-icons/pwa/icon-192.png')));
  assert.deepEqual(www('icon-512.png'), readFileSync(resolve(ROOT, 'brand/vanthor/app-icons/pwa/icon-512.png')));
  assert.deepEqual(readFileSync(resolve(ROOT, ANDROID_RES, 'mipmap-xxxhdpi/ic_launcher.png')), readFileSync(resolve(ROOT, 'brand/vanthor/app-icons/android/res/mipmap-xxxhdpi/ic_launcher.png')));
  assert.deepEqual(readFileSync(resolve(ROOT, ANDROID_RES, 'mipmap-xxxhdpi/ic_launcher_foreground.png')), readFileSync(resolve(ROOT, 'brand/vanthor/app-icons/android/res/mipmap-xxxhdpi/ic_launcher_foreground.png')));
  assert.deepEqual(readFileSync(resolve(ROOT, ANDROID_RES, 'mipmap-xxxhdpi/ic_launcher_monochrome.png')), readFileSync(resolve(ROOT, 'brand/vanthor/app-icons/android/res/mipmap-xxxhdpi/ic_launcher_monochrome.png')));
  const launcherXml = read(`${ANDROID_RES}/mipmap-anydpi-v26/ic_launcher.xml`);
  assert.match(launcherXml, /<adaptive-icon/);
  assert.match(launcherXml, /ic_launcher_background/);
  assert.match(launcherXml, /ic_launcher_foreground/);
  assert.match(launcherXml, /ic_launcher_monochrome/);
  assert.match(read(`${ANDROID_RES}/values/colors.xml`), /#141614/);
  assert.doesNotMatch(read(`${ANDROID_RES}/values/colors.xml`), /#F5F1E9/i);
  const java = read(`${ANDROID_PROJECT}/java/com/shall/controlcenter/lanternmeadows/MainActivity.java`);
  assert.ok(java.includes('Color.parseColor("#141614")'));
  assert.ok(java.includes('"shallgame.local"'), 'wrapper host stays stable');
  assert.ok(!java.includes('#f5eddf'));
  assert.equal(JSON.parse(read(`${ANDROID_WWW}/build-manifest.json`)).files['game.js'].sha256, sha(www('game.js')));

  const scripts = ['scripts/build-lantern-android.mjs', 'scripts/build-lantern-android-release.mjs', 'scripts/build-lantern-android-aab.mjs', 'scripts/build-lantern-ios.mjs'];
  for (const script of scripts) {
    const source = read(script);
    assert.ok(!source.includes('brand/shall-53B'), `${script} no longer sources legacy 53B icons`);
    assert.ok(source.includes('brand/vanthor/app-icons/'), `${script} sources approved Vanthor artwork`);
  }
  for (const script of scripts.slice(0, 3)) {
    const source = read(script);
    assert.ok(source.includes("brand/vanthor/app-icons/svg/vanthor-app-icon-dark.svg"));
    assert.ok(source.includes("brand/vanthor/app-icons/pwa/icon-192.png"));
    assert.ok(source.includes("brand/vanthor/app-icons/pwa/icon-512.png"));
    assert.ok(source.includes("brand/vanthor/app-icons/android/res/mipmap-xxxhdpi/ic_launcher.png"));
    assert.ok(source.includes("brand/vanthor/app-icons/android/res/mipmap-xxxhdpi/ic_launcher_foreground.png"));
    assert.ok(source.includes("brand/vanthor/app-icons/android/res/mipmap-xxxhdpi/ic_launcher_monochrome.png"));
  }
  const ios = read('scripts/build-lantern-ios.mjs');
  assert.ok(ios.includes("brand/vanthor/app-icons/ios/AppIcon.appiconset/AppIcon-1024.png"));
  assert.ok(existsSync(resolve(ROOT, 'brand/vanthor/app-icons/ios/AppIcon.appiconset/AppIcon-1024.png')));
});

test('game icon routes serve approved Vanthor artwork instead of legacy 53B assets', async () => {
  const expected = [
    ['/game/icon.svg', 'brand/vanthor/app-icons/svg/vanthor-app-icon-light.svg', 'image/svg+xml; charset=utf-8'],
    ['/game/icon-192.png', 'brand/vanthor/app-icons/pwa/icon-192.png', 'image/png'],
    ['/game/icon-512.png', 'brand/vanthor/app-icons/pwa/icon-512.png', 'image/png'],
  ];
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  try {
    for (const [route, source, contentType] of expected) {
      const response = await runtime.app.request(route);
      assert.equal(response.status, 200, `${route} returns 200`);
      assert.equal(response.headers.get('content-type'), contentType, `${route} content type`);
      assert.equal(response.headers.get('cache-control'), 'no-cache', `${route} keeps no-cache`);
      const served = Buffer.from(await response.arrayBuffer());
      assert.ok(served.equals(readFileSync(resolve(ROOT, source))), `${route} serves approved ${source}`);
    }
  } finally {
    runtime.db.close();
  }

  // Handler mapping itself: the three game icon routes are wired only to
  // approved Vanthor artwork sources, not legacy 53B / branding.assets bytes.
  const appSource = read('apps/local-runtime/src/app.js');
  const start = appSource.indexOf('const gameIconRoutes = {');
  assert.ok(start > 0, 'app.js defines the gameIconRoutes handler table');
  const end = appSource.indexOf('\n  };', start);
  assert.ok(end > start, 'gameIconRoutes handler table closes');
  const block = appSource.slice(start, end);
  for (const [route, source] of expected) {
    assert.ok(block.includes(`'${route}'`), `gameIconRoutes keeps ${route}`);
    assert.ok(block.includes(`'${source}'`), `gameIconRoutes sources approved ${source}`);
  }
  assert.doesNotMatch(block, /branding\.assets|shall-53B|renderShallLogo|shallLogoCss|mascot/i);
});
