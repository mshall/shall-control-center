// VANTHOR packaging migration — canonical Vanthor.app / Vanthor Dev.app names
// with legacy installed-filename compatibility aliases. Local-only,
// deterministic; fixtures use temp directories and never touch ~/Applications,
// the live profile or the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CHANNELS, buildLauncher, channelInfoPlist, channelPlan, hostSourceTransform,
} from '../../../scripts/v64-package-helpers.mjs';
import {
  ACCEPTED_HEALTH_APP_NAMES, EXPECTED_APP_NAMES, LEGACY_CONFIG_APP_NAMES,
} from '../../../packaging/windows/launcher-host.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const exists = (rel) => existsSync(join(ROOT, rel));
const MAC_ONLY = process.platform === 'darwin' ? false : 'macOS-only helper tooling';
const RETIRED = ['Shall', 'Control', 'Center'].join(' ');
const LEGACY_STABLE_APP = `${RETIRED}.app`;
const LEGACY_STABLE_BUNDLE = `.${RETIRED}.app.backup-`;
const LEGACY_DEV_APP = `${RETIRED} Dev.app`;
const LEGACY_DEV_BUNDLE = `.${RETIRED} Dev.app.backup-`;
const PROFILE_STABLE = ['shall', 'control', 'center'].join('-');
const PROFILE_DEV = `${PROFILE_STABLE}-dev`;

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: options.timeout ?? 30_000, env: options.env ?? process.env });
  if (result.error) throw result.error;
  return result;
}

test('macOS packaging emits Vanthor.app / Vanthor Dev.app while stable technical identifiers stay unchanged', () => {
  assert.equal(exists('packaging/macos/Vanthor.app/Contents/Info.plist'), true);
  assert.equal(exists('packaging/macos/Vanthor.app/Contents/MacOS/Shall'), true);
  assert.equal(exists('packaging/macos/Vanthor.app/Contents/Resources/Shall.icns'), true);
  assert.equal(exists(`packaging/macos/${LEGACY_STABLE_APP}`), false, 'legacy template directory is retired');

  const plist = read('packaging/macos/Vanthor.app/Contents/Info.plist');
  const plistValue = (key) => plist.match(new RegExp(`<key>${key}</key><string>([^<]*)</string>`))?.[1];
  assert.equal(plistValue('CFBundleDisplayName'), 'Vanthor');
  assert.equal(plistValue('CFBundleName'), 'Vanthor');
  assert.equal(plistValue('CFBundleIdentifier'), 'com.shall.controlcenter.personal');
  assert.equal(plistValue('CFBundleExecutable'), 'Shall');
  assert.equal(plistValue('CFBundleIconFile'), 'Shall.icns');
  assert.equal(plistValue('CFBundlePackageType'), 'APPL');

  const stable = channelPlan('stable');
  const development = channelPlan('development');
  assert.equal(stable.appFileName, 'Vanthor.app');
  assert.equal(development.appFileName, 'Vanthor Dev.app');
  assert.equal(stable.legacyAppFileName, LEGACY_STABLE_APP);
  assert.equal(development.legacyAppFileName, LEGACY_DEV_APP);
  // Stable identifiers / persisted paths are intentionally not renamed.
  assert.equal(stable.bundleId, 'com.shall.controlcenter.personal');
  assert.equal(development.bundleId, 'com.shall.controlcenter.dev');
  assert.equal(stable.profileName, PROFILE_STABLE);
  assert.equal(development.profileName, PROFILE_DEV);
  assert.equal(stable.hostLogDirName, RETIRED);
  assert.equal(development.hostLogDirName, `${RETIRED} Dev`);
  assert.equal(stable.dmgFileName.startsWith('Vanthor-'), true);
  assert.equal(development.dmgFileName.startsWith('Vanthor-Dev-'), true);
  assert.deepEqual(Object.keys(CHANNELS).sort(), ['development', 'stable']);

  // Generated channel plists keep the stable launcher executable/icon names.
  const built = {
    CFBundleIdentifier: stable.bundleId,
    CFBundleDisplayName: 'Vanthor',
    CFBundleName: 'Vanthor',
    CFBundleExecutable: 'ShallHost',
    CFBundleShortVersionString: development.version,
    CFBundleVersion: development.build,
    CFBundleIconFile: 'Shall.icns',
  };
  const devInfo = channelInfoPlist({ builtPlist: built, plan: development, nodeVersion: 'v24.15.0' });
  assert.equal(devInfo.CFBundleDisplayName, 'Vanthor Dev');
  assert.equal(devInfo.CFBundleName, 'Vanthor Dev');
  assert.equal(devInfo.CFBundleExecutable, 'Shall');
  assert.equal(devInfo.CFBundleIdentifier, 'com.shall.controlcenter.dev');
  assert.equal(devInfo.CFBundleIconFile, 'Shall.icns');
  const devLauncher = buildLauncher(development);
  assert.match(devLauncher, /HOST_BIN="\$MACOS_DIR\/ShallHost"/);
  assert.match(devLauncher, /APP_NAME='Vanthor Dev'/);
  assert.ok(devLauncher.includes(`PROFILE_NAME='${PROFILE_DEV}'`));
  assert.ok(!devLauncher.includes(RETIRED), 'generated channel launcher must not present the legacy product name');

  // Development host branding still rewrites only display strings and the
  // channel log directory; the shared health allowlist stays byte-identical.
  const swift = read('packaging/macos/native/ShallHost.swift');
  const transformed = hostSourceTransform(swift, development);
  assert.equal(transformed.transform, 'development-app-name');
  assert.ok(transformed.text.includes('window.title = "Vanthor Dev"'));
  assert.ok(transformed.text.includes(`Library/Logs/${RETIRED} Dev`));
  assert.ok(transformed.text.includes('"Vanthor", "Vanthor Dev", "Vanthor Beta",'));
  assert.ok(transformed.text.includes(`"${RETIRED}", "${RETIRED} Dev", "${RETIRED} Beta",`));
  assert.equal(hostSourceTransform(swift, stable).text, swift);
});

test('build, package, install, deploy and brand-asset scripts use the canonical template and app filenames with legacy aliases declared', () => {
  const buildScript = read('scripts/build-macos-native-host.sh');
  assert.match(buildScript, /TEMPLATE="\$ROOT\/packaging\/macos\/Vanthor\.app"/);
  assert.match(buildScript, /APP="\$BUILD_DIR\/Vanthor\.app"/);
  assert.match(buildScript, /<output>\/Vanthor\.app/);
  assert.match(buildScript, /ICON_SRC="\$TEMPLATE\/Contents\/Resources\/Shall\.icns"/);
  assert.match(buildScript, /<key>CFBundleExecutable<\/key><string>ShallHost<\/string>/);
  assert.ok(!buildScript.includes(`${RETIRED}.app`));

  const packageScript = read('scripts/package-macos-dmg.sh');
  assert.match(packageScript, /BUILT_APP="\$WORK_DIR\/host-build\/Vanthor\.app"/);
  assert.match(packageScript, /Outputs \(in --output\):  Vanthor\.app \/ Vanthor Dev\.app/);
  assert.match(packageScript, /Vanthor Dev\.app  com\.shall\.controlcenter\.dev/);
  assert.match(packageScript, /Legacy compatibility alias/);

  const helper = read('scripts/v64-package-helpers.mjs');
  assert.match(helper, /mkdirSync\(join\(builder, 'packaging\/macos\/Vanthor\.app\/Contents\/Resources'\), \{ recursive: true \}\);/);
  assert.match(helper, /const templateIcon = join\(REPO_ROOT, 'packaging\/macos\/Vanthor\.app\/Contents\/Resources\/Shall\.icns'\);/);
  assert.match(helper, /const builtApp = join\(outputDir, 'Vanthor\.app'\);/);
  assert.match(helper, /appFileName: 'Vanthor\.app'/);
  assert.match(helper, /appFileName: 'Vanthor Dev\.app'/);
  assert.ok(helper.includes(`legacyAppFileName: '${RETIRED}.app'`));
  assert.ok(helper.includes(`legacyAppFileName: '${RETIRED} Dev.app'`));
  assert.ok(helper.includes(`hostLogDirName: '${RETIRED}'`));
  assert.ok(helper.includes(`hostLogDirName: '${RETIRED} Dev'`));
  assert.match(helper, /next\.CFBundleExecutable = 'Shall'/);

  const brandScript = read('scripts/build-brand-assets.mjs');
  assert.match(brandScript, /join\(ROOT, 'packaging', 'macos', 'Vanthor\.app', 'Contents', 'Resources', 'Shall\.icns'\)/);
  assert.ok(!brandScript.includes(`${RETIRED}.app`));

  const installer = read('scripts/install-macos-app.sh');
  assert.match(installer, /APP_FILE_NAME="Vanthor\.app"/);
  assert.ok(installer.includes(`LEGACY_APP_FILE_NAME="${RETIRED}.app"`));
  assert.match(installer, /SRC="\$ROOT\/packaging\/macos\/\$APP_FILE_NAME"/);
  assert.match(installer, /refusing to replace an unrelated legacy target/);
  assert.match(installer, /Migrated legacy bundle:/);

  const deploy = read('scripts/deploy-macos-dev.sh');
  assert.match(deploy, /APP_FILE_NAME="Vanthor Dev\.app"/);
  assert.ok(deploy.includes(`LEGACY_APP_FILE_NAME="${RETIRED} Dev.app"`));
  assert.ok(deploy.includes(`LEGACY_APP_NAME="${RETIRED} Dev"`));
  assert.match(deploy, /scan-processes --app "\$APP" --legacy-app "\$LEGACY_APP"/);
  assert.match(deploy, /--legacy-app-path "\$LEGACY_APP"/);
  assert.match(deploy, /legacyAppBackup/);
  assert.match(deploy, /previous legacy app restored at/);

  const helperDev = read('scripts/local/deploy-macos-dev-helpers.mjs');
  assert.match(helperDev, /appFileName: 'Vanthor Dev\.app'/);
  assert.ok(helperDev.includes(`legacyAppFileName: '${RETIRED} Dev.app'`));
  assert.ok(helperDev.includes(`legacyAppName: '${RETIRED} Dev'`));
  assert.match(helperDev, /function isDevHealthApp/);

  const observation = read('scripts/local/operational-observation.mjs');
  assert.match(observation, /const CANONICAL_APP_FILE_NAME = 'Vanthor Dev\.app'/);
  assert.ok(observation.includes(`const LEGACY_APP_FILE_NAME = '${RETIRED} Dev.app'`));
  assert.ok(!observation.includes(`DEFAULT_APP_PATH = path.join(HOME, 'Applications', '${RETIRED} Dev.app')`));

  const readme = read('packaging/macos/README.md');
  assert.match(readme, /packaging\/macos\/Vanthor\.app/);
  assert.match(readme, /~\/Applications\/Vanthor\.app/);
  assert.match(readme, /Vanthor Dev\.app/);
  assert.match(readme, /Compatibility path \(legacy installed bundle alias\)/);
  assert.match(readme, /Shall\.icns/);
});

test('Windows portable packaging keeps Vanthor launcher names and accepts pre-rename health/config labels only as upgrade aliases', () => {
  assert.deepEqual({ ...EXPECTED_APP_NAMES }, { stable: 'Vanthor', development: 'Vanthor Dev', beta: 'Vanthor Beta' });
  assert.deepEqual([...ACCEPTED_HEALTH_APP_NAMES], [
    'Vanthor', 'Vanthor Dev', 'Vanthor Beta',
    RETIRED, `${RETIRED} Dev`, `${RETIRED} Beta`,
  ]);
  assert.deepEqual({ ...LEGACY_CONFIG_APP_NAMES }, {
    stable: RETIRED, development: `${RETIRED} Dev`, beta: `${RETIRED} Beta`,
  });
  const readme = read('packaging/windows/README.md');
  for (const expected of ['`Vanthor.cmd`', '`Vanthor Dev.cmd`', '`Stop Vanthor.cmd`', '`Stop Vanthor Dev.cmd`', '`Vanthor.ico`']) {
    assert.ok(readme.includes(expected), `Windows README missing canonical launcher: ${expected}`);
  }
  assert.ok(!readme.includes(`${RETIRED}.cmd`));
  assert.ok(!readme.includes(`${RETIRED} Dev.cmd`));
  assert.ok(!readme.includes(`Stop ${RETIRED}`));
  const launch = read('packaging/windows/launch.ps1');
  assert.match(launch, /\$health\.app -like 'Vanthor\*'/);
  assert.ok(launch.includes(`$health.app -like '${RETIRED}*'`));
  const host = read('packaging/windows/launcher-host.mjs');
  assert.match(host, /stable: 'Vanthor'/);
  assert.match(host, /development: 'Vanthor Dev'/);
  assert.match(host, /ACCEPTED_HEALTH_APP_NAMES/);
  const builder = read('scripts/build-windows-portable.mjs');
  assert.match(builder, /launcherFile: `\$\{plan\.appName\}\.cmd`/);
  assert.match(builder, /stopLauncherFile: `Stop \$\{plan\.appName\}\.cmd`/);
  assert.match(builder, /iconFile: `\$\{plan\.appName\}\.ico`/);
});

test('deploy helper accepts the legacy installed filename for ownership and relocates a legacy Dock tile to the canonical app', { skip: MAC_ONLY }, (t) => {
  const base = mkdtempSync(join(tmpdir(), 'vanthor-packaging-migration-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const helper = join(ROOT, 'scripts/local/deploy-macos-dev-helpers.mjs');
  const fakePlist = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '<key>CFBundleIdentifier</key><string>com.shall.controlcenter.dev</string>',
    '<key>CFBundleDisplayName</key><string>Vanthor Dev</string>',
    '<key>CFBundleName</key><string>Vanthor Dev</string>',
    '<key>CFBundleExecutable</key><string>Shall</string>',
    '<key>CFBundleShortVersionString</key><string>0.1.0</string>',
    '<key>CFBundleVersion</key><string>301</string>',
    '</dict></plist>',
    '',
  ].join('\n');
  const makeBundle = (name) => {
    const dir = join(base, name);
    mkdirSync(join(dir, 'Contents/MacOS'), { recursive: true });
    writeFileSync(join(dir, 'Contents/Info.plist'), fakePlist);
    writeFileSync(join(dir, 'Contents/MacOS/Shall'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
    return dir;
  };
  const legacyDir = makeBundle(LEGACY_DEV_APP);
  const canonicalDir = makeBundle('Vanthor Dev.app');

  for (const [dir, expectedName] of [[legacyDir, LEGACY_DEV_APP], [canonicalDir, 'Vanthor Dev.app']]) {
    const inspected = run(process.execPath, [helper, 'inspect-bundle', '--app', dir]);
    assert.equal(inspected.status, 0, inspected.stderr);
    const info = JSON.parse(inspected.stdout);
    assert.equal(info.exists, true);
    assert.equal(info.isDevBundle, true, `${expectedName} is recognized as the owned Development bundle`);
    assert.equal(info.appFileName, expectedName);
    assert.equal(info.bundleId, 'com.shall.controlcenter.dev');
  }

  // Dock fixture: one legacy-path tile, one unrelated tile.
  const dock = join(base, 'com.apple.dock.plist');
  const xml = join(base, 'dock.xml');
  const legacyURL = `${pathToFileURL(legacyDir).href}/`;
  writeFileSync(xml, [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '<key>persistent-apps</key><array>',
    '<dict><key>tile-data</key><dict>',
    '<key>bundle-identifier</key><string>com.shall.controlcenter.dev</string>',
    `<key>file-data</key><dict><key>_CFURLString</key><string>${legacyURL}</string></dict>`,
    `<key>file-label</key><string>${RETIRED} Dev</string>`,
    '</dict><key>bookmark</key><data>AQIDBA==</data></dict>',
    '<dict><key>tile-data</key><dict>',
    '<key>file-data</key><dict><key>_CFURLString</key><string>file:///Applications/Other.app/</string></dict>',
    '<key>file-label</key><string>Other</string>',
    '</dict></dict>',
    '</array>',
    '</dict></plist>',
    '',
  ].join('\n'));
  const converted = run('/usr/bin/plutil', ['-convert', 'binary1', '-o', dock, xml]);
  assert.equal(converted.status, 0, converted.stderr);
  rmSync(xml);

  const out = join(base, 'dock-new.plist');
  const updated = run(process.execPath, [
    helper, 'update-dock', '--exported-plist', dock, '--out', out,
    '--app-path', canonicalDir, '--legacy-app-path', legacyDir, '--label', 'Vanthor Dev',
  ]);
  assert.equal(updated.status, 0, updated.stderr);
  const result = JSON.parse(updated.stdout);
  assert.equal(result.matched, 1, 'only the legacy bundle tile is matched');
  assert.equal(result.changed, 2, 'legacy tile label and URL are relocated');
  const label = run('/usr/bin/plutil', ['-extract', 'persistent-apps.0.tile-data.file-label', 'raw', '-o', '-', out]);
  assert.equal(label.stdout.trim(), 'Vanthor Dev');
  const url = run('/usr/bin/plutil', ['-extract', 'persistent-apps.0.tile-data.file-data._CFURLString', 'raw', '-o', '-', out]);
  assert.equal(url.stdout.trim(), `${pathToFileURL(realpathSync(canonicalDir)).href}/`);
  const otherLabel = run('/usr/bin/plutil', ['-extract', 'persistent-apps.1.tile-data.file-label', 'raw', '-o', '-', out]);
  assert.equal(otherLabel.stdout.trim(), 'Other');
  const bookmark = run('/usr/bin/plutil', ['-extract', 'persistent-apps.0.bookmark', 'raw', '-o', '-', out]);
  assert.equal(bookmark.status, 0, 'unrelated Dock tile data is preserved');
});

test('operational observation documents Vanthor Dev.app as the default bundle and accepts the legacy alias', () => {
  const tempHome = mkdtempSync(join(tmpdir(), 'vanthor-observe-home-'));
  try {
    const help = run(process.execPath, [join(ROOT, 'scripts/local/operational-observation.mjs'), '--help'], {
      env: { ...process.env, HOME: tempHome },
    });
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /default ~\/Applications\/Vanthor Dev\.app/);
    assert.ok(help.stdout.includes(`legacy ~/Applications/${RETIRED} Dev.app alias accepted`));
    const source = read('scripts/local/operational-observation.mjs');
    assert.match(source, /if \(appBaseName === CANONICAL_APP_FILE_NAME\) appPaths\.push\(path\.join\(appDirectory, LEGACY_APP_FILE_NAME\)\);/);
    assert.match(source, /else if \(appBaseName === LEGACY_APP_FILE_NAME\) appPaths\.push\(path\.join\(appDirectory, CANONICAL_APP_FILE_NAME\)\);/);
  } finally {
    rmSync(tempHome, { recursive: true, force: true });
  }
});
