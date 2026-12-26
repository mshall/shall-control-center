// VANTHOR-DESKTOP-MOBILE-BRAND: desktop packaging, paired-device PWA and
// installable identity contract. Local-only, deterministic; no network or
// platform build is started by this test.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createApp, VANTHOR_IDENTITY, VANTHOR_ASSET_ROUTES, VANTHOR_COMPAT_ALIASES,
} from '../src/app.js';
import {
  EXPECTED_APP_NAMES, ACCEPTED_HEALTH_APP_NAMES, probeRuntimeHealth,
} from '../../../packaging/windows/launcher-host.mjs';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const exists = (rel) => existsSync(join(ROOT, rel));

const TEMPLATE_DIR = 'packaging/macos/Vanthor.app';
const PLIST = `${TEMPLATE_DIR}/Contents/Info.plist`;
const MAC_LAUNCHER = `${TEMPLATE_DIR}/Contents/MacOS/Shall`;
const MAC_ICON = `${TEMPLATE_DIR}/Contents/Resources/Shall.icns`;
const SWIFT = 'packaging/macos/native/ShallHost.swift';
const REMOTE = 'apps/local-runtime/src/remote-mobile';

// Contract agreed for w702 (brand/vanthor). The public browser route mirrors
// the canonical repository path: brand/vanthor/<rel> -> /assets/vanthor/<rel>.
const EXPECTED_SOURCES = Object.freeze({
  '/assets/vanthor/app-icons/pwa/icon-192.png': 'brand/vanthor/app-icons/pwa/icon-192.png',
  '/assets/vanthor/app-icons/pwa/icon-512.png': 'brand/vanthor/app-icons/pwa/icon-512.png',
  '/assets/vanthor/app-icons/pwa/maskable-192.png': 'brand/vanthor/app-icons/pwa/maskable-192.png',
  '/assets/vanthor/app-icons/pwa/maskable-512.png': 'brand/vanthor/app-icons/pwa/maskable-512.png',
  '/assets/vanthor/app-icons/pwa/apple-touch-icon-180.png': 'brand/vanthor/app-icons/pwa/apple-touch-icon-180.png',
  '/assets/vanthor/favicon/favicon.ico': 'brand/vanthor/favicon/favicon.ico',
  '/assets/vanthor/favicon/favicon-32.png': 'brand/vanthor/favicon/favicon-32.png',
  '/assets/vanthor/social/og-1200x630.png': 'brand/vanthor/social/og-1200x630.png',
});
const APPROVED_COLORS = Object.freeze(['#141614', '#F4F3EF']);

let runtime;
before(() => { runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false }); });
after(() => { runtime?.db?.close(); });

test('VANTHOR identity constants and /manifest.webmanifest expose approved names, colors and canonical icons', async () => {
  assert.equal(VANTHOR_IDENTITY.name, 'Vanthor');
  assert.equal(VANTHOR_IDENTITY.remoteName, 'Vanthor Remote');
  assert.equal(VANTHOR_IDENTITY.description, 'Vanthor — The Unified AI Operating Platform');
  assert.equal(VANTHOR_IDENTITY.tagline, 'Intelligence. Under Your Command.');
  assert.deepEqual(VANTHOR_IDENTITY.colors, { dark: '#141614', light: '#F4F3EF' });

  const response = await runtime.app.request('/manifest.webmanifest');
  assert.equal(response.status, 200);
  const manifest = await response.json();
  assert.equal(manifest.name, 'Vanthor');
  assert.equal(manifest.short_name, 'Vanthor');
  assert.equal(manifest.description, VANTHOR_IDENTITY.description);
  assert.equal(manifest.tagline, VANTHOR_IDENTITY.tagline);
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.id, '/');
  assert.equal(manifest.background_color, '#F4F3EF');
  assert.equal(manifest.theme_color, '#141614');
  assert.ok(APPROVED_COLORS.includes(manifest.background_color));
  assert.ok(APPROVED_COLORS.includes(manifest.theme_color));
  assert.doesNotMatch(JSON.stringify(manifest), /Shall Remote|Shall Control Center/);

  const icons = manifest.icons;
  assert.ok(Array.isArray(icons) && icons.length >= 6);
  for (const icon of icons) {
    assert.equal(icon.type, 'image/png');
    assert.ok(icon.src.startsWith('/assets/vanthor/'), icon.src);
    assert.ok(icon.src in EXPECTED_SOURCES, `manifest icon must be a planned canonical route: ${icon.src}`);
  }
  const exact = (src, sizes, purpose) => icons.some((icon) => icon.src === src && icon.sizes === sizes && icon.purpose === purpose);
  assert.ok(exact('/assets/vanthor/favicon/favicon-32.png', '32x32', 'any'));
  assert.ok(exact('/assets/vanthor/app-icons/pwa/apple-touch-icon-180.png', '180x180', 'any'));
  assert.ok(exact('/assets/vanthor/app-icons/pwa/icon-192.png', '192x192', 'any'));
  assert.ok(exact('/assets/vanthor/app-icons/pwa/icon-512.png', '512x512', 'any'));
  assert.ok(exact('/assets/vanthor/app-icons/pwa/maskable-192.png', '192x192', 'maskable'));
  assert.ok(exact('/assets/vanthor/app-icons/pwa/maskable-512.png', '512x512', 'maskable'));
});

test('canonical /assets/vanthor routes map 1:1 to brand/vanthor sources and keep legacy asset URLs working', async () => {
  assert.deepEqual(Object.keys(VANTHOR_ASSET_ROUTES).sort(), Object.keys(EXPECTED_SOURCES).sort());
  for (const [route, source] of Object.entries(EXPECTED_SOURCES)) {
    assert.equal(VANTHOR_ASSET_ROUTES[route].source, source);
    assert.equal(route, '/assets/' + source.slice('brand/'.length), 'public route must mirror the canonical brand/vanthor path');
    assert.ok(VANTHOR_ASSET_ROUTES[route].contentType.startsWith('image/'));
  }
  assert.equal(VANTHOR_IDENTITY.socialImage, '/assets/vanthor/social/og-1200x630.png');

  // The w702 masters may land after this branch; when the contract directory is
  // present every canonical route must serve those exact bytes.
  const mastersPresent = exists('brand/vanthor');
  for (const [route, asset] of Object.entries(VANTHOR_ASSET_ROUTES)) {
    const response = await runtime.app.request(route);
    if (!mastersPresent && response.status === 404) {
      // Only an asset without a pre-rename equivalent (the social card) may
      // wait for the w702 master; every compatibility-backed route must serve.
      assert.equal(asset.compatRoute, null, `${route} must not 404 while a compat source exists`);
      continue;
    }
    assert.equal(response.status, 200, route);
    assert.equal(response.headers.get('content-type'), asset.contentType, route);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.ok(bytes.length > 100, route);
    if (mastersPresent) {
      assert.ok(exists(asset.source), `missing planned canonical master ${asset.source}`);
      assert.deepEqual(bytes, readFileSync(join(ROOT, asset.source)), route);
    }
  }

  for (const [legacyRoute, canonicalRoute] of Object.entries(VANTHOR_COMPAT_ALIASES)) {
    assert.ok(canonicalRoute in VANTHOR_ASSET_ROUTES, canonicalRoute);
    const legacy = await runtime.app.request(legacyRoute);
    assert.equal(legacy.status, 200, legacyRoute);
    const canonical = await runtime.app.request(canonicalRoute);
    assert.deepEqual(Buffer.from(await legacy.arrayBuffer()), Buffer.from(await canonical.arrayBuffer()), legacyRoute);
  }
});

test('the main /sw.js cache owns only canonical VANTHOR install assets and drops pre-rename caches', async () => {
  const sw = await (await runtime.app.request('/sw.js')).text();
  assert.match(sw, /const CACHE = 'vanthor-shell-v7-brand'/);
  assert.match(sw, /k\.startsWith\('shall-shell-'\)/);
  assert.match(sw, /k\.startsWith\('vanthor-shell-'\)/);
  for (const route of Object.keys(EXPECTED_SOURCES)) {
    if (route.includes('/social/') || route.endsWith('/favicon.ico')) continue; // not shell-cached
    assert.ok(sw.includes(route), `service worker must pre-cache ${route}`);
  }
  assert.ok(!sw.includes("'/assets/brand/"), 'new cache list must not use legacy asset URLs');
  assert.ok(!sw.includes("'/icon.svg'"), 'new cache list must not pre-cache the legacy icon.svg');
});

test('Vanthor Remote manifest, page and service worker expose the approved PWA identity', async () => {
  const manifestResponse = await runtime.app.request('/remote/manifest.webmanifest');
  assert.equal(manifestResponse.status, 200);
  assert.match(manifestResponse.headers.get('content-type') || '', /^application\/manifest\+json/);
  const manifest = await manifestResponse.json();
  assert.equal(manifest.name, 'Vanthor Remote — paired device');
  assert.equal(manifest.short_name, 'Vanthor Remote');
  assert.equal(manifest.description, VANTHOR_IDENTITY.description);
  assert.equal(manifest.tagline, VANTHOR_IDENTITY.tagline);
  assert.equal(manifest.start_url, '/remote/');
  assert.equal(manifest.scope, '/remote/');
  assert.equal(manifest.display, 'standalone');
  assert.ok(APPROVED_COLORS.includes(manifest.background_color));
  assert.ok(APPROVED_COLORS.includes(manifest.theme_color));
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length === 4);
  for (const icon of manifest.icons) {
    assert.ok(icon.src.startsWith('/assets/vanthor/'), icon.src);
    assert.ok(icon.src in EXPECTED_SOURCES, icon.src);
  }
  assert.ok(manifest.icons.some((icon) => icon.sizes === '512x512' && icon.purpose === 'maskable'));

  const page = await runtime.app.request('/remote/');
  assert.equal(page.status, 200);
  const html = await page.text();
  for (const expected of [
    '<title>Vanthor Remote — paired device</title>',
    '<meta name="description" content="Vanthor — The Unified AI Operating Platform">',
    '<meta name="tagline" content="Intelligence. Under Your Command.">',
    '<meta name="theme-color" content="#141614" media="(prefers-color-scheme: dark)">',
    '<meta name="theme-color" content="#F4F3EF" media="(prefers-color-scheme: light)">',
    '<meta name="application-name" content="Vanthor Remote">',
    '<meta name="apple-mobile-web-app-title" content="Vanthor Remote">',
    '<meta property="og:title" content="Vanthor Remote">',
    '<meta property="og:description" content="Intelligence. Under Your Command.">',
    '<meta property="og:image" content="/assets/vanthor/social/og-1200x630.png">',
    '<meta name="twitter:card" content="summary_large_image">',
    '<meta name="twitter:title" content="Vanthor Remote">',
    '<meta name="twitter:image" content="/assets/vanthor/social/og-1200x630.png">',
    '<link rel="manifest" href="/remote/manifest.webmanifest">',
    '<link rel="icon" type="image/png" sizes="32x32" href="/assets/vanthor/favicon/favicon-32.png">',
    '<link rel="icon" href="/assets/vanthor/favicon/favicon.ico" sizes="any">',
    '<link rel="apple-touch-icon" sizes="180x180" href="/assets/vanthor/app-icons/pwa/apple-touch-icon-180.png">',
    '<span class="brand-mark" aria-hidden="true">V</span><span>Vanthor <b>Remote</b></span>',
    'placeholder="shall-remote://pair?host=…"',
  ]) assert.ok(html.includes(expected), `remote page is missing: ${expected}`);
  assert.doesNotMatch(html, /Shall Remote|Shall Control Center/);
  assert.ok(!html.includes('/assets/brand/'));
  assert.doesNotMatch(page.headers.get('content-security-policy') || '', /unsafe-inline/);

  const remoteSw = await (await runtime.app.request('/remote/sw.js')).text();
  assert.match(remoteSw, /const CACHE = 'vanthor-remote-shell-v2'/);
  assert.match(remoteSw, /key\.startsWith\('shall-remote-shell-'\)/);
  assert.match(remoteSw, /Vanthor Remote shell is not cached yet/);
  assert.ok(!remoteSw.includes("'shall-remote-shell-v1'"));
});

test('macOS template presents Vanthor while stable bundle, executable and icon identifiers stay compatible', () => {
  assert.ok(exists(PLIST), 'canonical Vanthor.app template exists');
  assert.equal(exists('packaging/macos/Shall Control Center.app'), false, 'legacy template directory is retired (installed copies migrate through scripts)');
  const plist = read(PLIST);
  const plistValue = (key) => plist.match(new RegExp(`<key>${key}</key><string>([^<]*)</string>`))?.[1];
  assert.equal(plistValue('CFBundleDisplayName'), 'Vanthor');
  assert.equal(plistValue('CFBundleName'), 'Vanthor');
  assert.equal(plistValue('CFBundleIdentifier'), 'com.shall.controlcenter.personal');
  assert.equal(plistValue('CFBundleExecutable'), 'Shall');
  assert.equal(plistValue('CFBundleIconFile'), 'Shall.icns');
  assert.equal(plistValue('CFBundlePackageType'), 'APPL');
  assert.doesNotMatch(plist, /Shall Control Center/);
  if (existsSync('/usr/bin/plutil')) {
    const lint = spawnSync('/usr/bin/plutil', ['-lint', join(ROOT, PLIST)], { encoding: 'utf8' });
    assert.equal(lint.status, 0, lint.stderr || lint.stdout);
  }

  const launcher = read(MAC_LAUNCHER);
  assert.match(launcher, /Vanthor is running at/);
  assert.match(launcher, /log_line "Launching Vanthor from \$APP_ROOT"/);
  assert.match(launcher, /display alert "Vanthor"/);
  assert.match(launcher, /\[ "\$BUNDLE_ID" = "com\.shall\.controlcenter\.personal" \]/);
  assert.match(launcher, /\[ "\$BUNDLE_EXECUTABLE" = "Shall" \]/);
  assert.match(launcher, /SHALL_ROOT/);
  assert.match(launcher, /scripts\/shall\.mjs/);
  const launcherLegacy = launcher.split('\n').filter((line) => line.includes('Shall Control Center'));
  assert.equal(launcherLegacy.length, 1, 'only the stable Application Support log path may keep the old product words');
  assert.match(launcherLegacy[0], /Library\/Application Support\/Shall Control Center\/Logs/);
  const bashLint = spawnSync('bash', ['-n', join(ROOT, MAC_LAUNCHER)], { encoding: 'utf8' });
  assert.equal(bashLint.status, 0, bashLint.stderr || bashLint.stdout);

  const swift = read(SWIFT);
  for (const expected of [
    'title: "Vanthor",',
    'window.title = "Vanthor"',
    'NSTextField(labelWithString: "Starting Vanthor…")',
    'NSMenu(title: "Vanthor")',
    'withTitle: "About Vanthor"',
    'withTitle: "Hide Vanthor"',
    'withTitle: "Quit Vanthor"',
    'title: "Open Vanthor"',
    'title: "Restart Vanthor"',
    'title: "Quit Vanthor"',
    'statusItem.button?.toolTip = "Vanthor — \\(statusText)"',
    'statusItem.button?.setAccessibilityLabel("Vanthor — \\(statusText)")',
    'alert.messageText = "Vanthor could not start"',
    'Turn on notifications for Vanthor in System Settings. Vanthor will not ask again automatically.',
    'Self.acceptedHealthAppNames.contains(appName)',
    '"Vanthor", "Vanthor Dev", "Vanthor Beta",',
  ]) assert.ok(swift.includes(expected), `macOS native host is missing: ${expected}`);
  // Compatibility identifiers and persisted paths must not be renamed.
  for (const marker of [
    'ShallControlCenterNativeHostWindow',
    'Library/Application Support/shall-control-center',
    'forResource: "Shall", withExtension: "icns"',
    'openShallFromMenuBar',
    'ShallProjectNewWindowMenu',
  ]) assert.ok(swift.includes(marker), `macOS native host lost stable identifier: ${marker}`);
  const swiftLegacy = swift.split('\n').filter((line) => line.includes('Shall Control Center'));
  assert.equal(swiftLegacy.length, 2, 'only the stable log path and the health upgrade allowlist may keep old product words');
  for (const line of swiftLegacy) {
    assert.ok(
      line.includes('Library/Logs/Shall Control Center')
        || line.trim() === '"Shall Control Center", "Shall Control Center Dev", "Shall Control Center Beta",',
      `unexpected legacy product wording in macOS host: ${line.trim()}`,
    );
  }

  if (exists('brand/vanthor/app-icons/macos/Vanthor.icns')) {
    const packaged = readFileSync(join(ROOT, MAC_ICON));
    assert.deepEqual(packaged, readFileSync(join(ROOT, 'brand/vanthor/app-icons/macos/Vanthor.icns')),
      'packaged Shall.icns must carry the approved Vanthor artwork while keeping its technical filename');
    assert.equal(packaged.subarray(0, 4).toString(), 'icns');
  }
});

test('Windows packaging uses Vanthor channel names and accepts pre-rename health names only as upgrade fallback', async () => {
  assert.deepEqual({ ...EXPECTED_APP_NAMES }, { stable: 'Vanthor', development: 'Vanthor Dev', beta: 'Vanthor Beta' });
  assert.deepEqual([...ACCEPTED_HEALTH_APP_NAMES], [
    'Vanthor', 'Vanthor Dev', 'Vanthor Beta',
    'Shall Control Center', 'Shall Control Center Dev', 'Shall Control Center Beta',
  ]);

  const healthFetch = (body) => async () => new Response(JSON.stringify(body), {
    status: 200, headers: { 'content-type': 'application/json' },
  });
  for (const appName of ACCEPTED_HEALTH_APP_NAMES) {
    const probe = await probeRuntimeHealth(3997, 1000, healthFetch({ status: 'ok', app: appName, version: '0.1.0' }));
    assert.equal(probe.ok, true, `health app ${appName} should be accepted`);
  }
  const unrelated = await probeRuntimeHealth(3997, 1000, healthFetch({ status: 'ok', app: 'Some Other App', version: '0.1.0' }));
  assert.equal(unrelated.ok, false, 'only the documented channel names are accepted');

  const launch = read('packaging/windows/launch.ps1');
  assert.match(launch, /Vanthor - Windows portable launcher/);
  assert.match(launch, /Write-Host \('Vanthor: ' \+ \$Message\)/);
  assert.match(launch, /\$health\.app -like 'Vanthor\*'/);
  assert.match(launch, /\$health\.app -like 'Shall Control Center\*'/);
  assert.match(launch, /another Vanthor launcher is still starting/);
  assert.match(launch, /'ShallControlCenter'/);
  assert.match(launch, /'Local\\ShallControlCenter-'/);
  const launchLegacy = launch.split('\n').filter((line) => line.includes('Shall Control Center'));
  assert.equal(launchLegacy.length, 1);
  assert.match(launchLegacy[0], /Shall Control Center\*/);

  const stop = read('packaging/windows/stop.ps1');
  assert.match(stop, /Vanthor - Windows portable clean stop/);
  assert.match(stop, /'Vanthor is not running \(no runtime metadata\)\.'/);
  assert.match(stop, /'Vanthor stopped \(pid \{0\}\)\. Logs and data were preserved: \{1\}'/);
  assert.match(stop, /its command line is not the Vanthor launcher host/);
  assert.match(stop, /'Vanthor stop failed: '/);
  assert.match(stop, /'ShallControlCenter'/);
  assert.doesNotMatch(stop, /Shall Control Center/);

  const launchCmd = read('packaging/windows/launch.cmd');
  const stopCmd = read('packaging/windows/stop.cmd');
  assert.match(launchCmd, /rem Vanthor portable launcher \(channel __CHANNEL__\)\./);
  assert.match(stopCmd, /rem Vanthor portable stop launcher \(channel __CHANNEL__\)\./);
  assert.match(launchCmd, /__APP_NAME__/);
  assert.match(launchCmd, /__CHANNEL__/);

  const readme = read('packaging/windows/README.md');
  for (const expected of ['# Vanthor - Windows x64 portable package', '`Vanthor.cmd`', '`Vanthor Dev.cmd`', '`Stop Vanthor.cmd`', '`Stop Vanthor Dev.cmd`', '`Vanthor.ico`']) {
    assert.ok(readme.includes(expected), `Windows README is missing: ${expected}`);
  }
  assert.doesNotMatch(readme, /Shall Control Center|Shall Remote|53B/);
  assert.ok(readme.includes('%LOCALAPPDATA%\\ShallControlCenter'), 'stable Windows state root must stay documented');

  const host = read('packaging/windows/launcher-host.mjs');
  assert.match(host, /Vanthor - Windows portable launcher host/);
  const hostLegacy = host.split('\n').filter((line) => line.includes('Shall Control Center'));
  assert.equal(hostLegacy.length, 4, 'health allowlist line + legacy config label lines');
  for (const line of hostLegacy) {
    assert.match(line, /'Shall Control Center', 'Shall Control Center Dev', 'Shall Control Center Beta'|'Shall Control Center'|'Shall Control Center Dev'|'Shall Control Center Beta'/);
  }
});

test('owned identity surfaces contain no legacy visible brand outside the documented compatibility allowlist', () => {
  for (const rel of [
    `${REMOTE}/index.html`, `${REMOTE}/manifest.webmanifest`, `${REMOTE}/sw.js`,
    `${REMOTE}/style.css`, `${REMOTE}/app.js`,
    'packaging/windows/README.md', 'packaging/windows/launch.cmd',
    'packaging/windows/stop.cmd', 'packaging/windows/stop.ps1',
  ]) {
    assert.doesNotMatch(read(rel), /Shall Control Center|Shall Remote/, rel);
  }
  const macReadme = read('packaging/macos/README.md');
  assert.match(macReadme, /Compatibility path/);
  assert.match(macReadme, /~\/Applications\/Vanthor\.app/);
  assert.match(macReadme, /Vanthor Dev\.app/);
  assert.doesNotMatch(macReadme, /Shall Remote|53B/);
  for (const line of macReadme.split('\n').filter((entry) => entry.includes('Shall Control Center'))) {
    assert.match(line, /Shall Control Center(?:\.app| Dev\.app|\*|\/Logs)/,
      'macOS README may mention the old words only as a legacy installed filename, backup, or stable log path');
    assert.match(line, /legacy|migration|compatibility|backup/i,
      'every legacy README mention must be labelled as compatibility/migration/log guidance');
  }

  // Remote-mobile surfaces may keep only the device-pairing URI scheme and the
  // old cache prefix used to evict pre-rename offline caches.
  for (const rel of [`${REMOTE}/index.html`, `${REMOTE}/sw.js`]) {
    for (const line of read(rel).split('\n').filter((entry) => entry.includes('shall-remote'))) {
      assert.ok(line.includes('shall-remote://pair') || line.includes("startsWith('shall-remote-shell-')"), `${rel}: ${line.trim()}`);
    }
  }
});
