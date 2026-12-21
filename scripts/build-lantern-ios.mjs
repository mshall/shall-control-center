// Offline iOS Simulator wrapper build for the bundled Lantern Meadows web slice.
// Requires macOS Xcode simulator SDK + Swift. Produces an unsigned/ad-hoc .app;
// no signing identity, device provisioning, App Store or paid tooling is used.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'game', 'reference', 'ios', 'LanternMeadows');
const BUILD = join(ROOT, 'game', 'reference', 'ios', 'build');
const APP = join(BUILD, 'LanternMeadows.app');
const WWW = join(APP, 'www');
const run = (cmd, args, opts = {}) => { const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts }); if (r.status !== 0) throw new Error(`${cmd} failed: ${r.stderr || r.stdout}`); return r.stdout; };
if (process.platform !== 'darwin') throw new Error('iOS wrapper build requires macOS/Xcode.');
const sdk = run('xcrun', ['--sdk', 'iphonesimulator', '--show-sdk-path']).trim();
const sdkVersion = run('xcrun', ['--sdk', 'iphonesimulator', '--show-sdk-version']).trim();
rmSync(BUILD, { recursive: true, force: true }); mkdirSync(WWW, { recursive: true });
for (const file of ['index.html','game.js','style.css','manifest.webmanifest','build-manifest.json']) cpSync(join(ROOT,'game/reference/dist',file), join(WWW,file));
cpSync(join(ROOT,'game/reference/dist/sw.js'), join(WWW,'sw.js'));
cpSync(join(ROOT,'brand/shall-53B/shall-53B-mark.svg'), join(WWW,'icon.svg'));
cpSync(join(ROOT,'brand/shall-53B/derivatives/web/icon-192.png'), join(WWW,'icon-192.png'));
cpSync(join(ROOT,'brand/shall-53B/derivatives/web/icon-512.png'), join(WWW,'icon-512.png'));
// Approved 53B AppIcon asset catalog (1024 source derivative from the fixed nonblank iconset).
const ASSETS = join(BUILD, 'Assets.xcassets'); const ICON_SET = join(ASSETS, 'AppIcon.appiconset'); mkdirSync(ICON_SET, { recursive: true });
cpSync(join(ROOT, 'brand/shall-53B/derivatives/macos/Shall.iconset/icon_512x512@2x.png'), join(ICON_SET, 'AppIcon-1024.png'));
writeFileSync(join(ICON_SET, 'Contents.json'), JSON.stringify({ images: [{ filename: 'AppIcon-1024.png', idiom: 'universal', platform: 'ios', size: '1024x1024' }], info: { author: 'xcode', version: 1 } }, null, 2) + '\n');
const ACTOOL_OUT = join(BUILD, 'actool-out'); mkdirSync(ACTOOL_OUT, { recursive: true });
run('xcrun', ['actool', '--compile', ACTOOL_OUT, '--platform', 'iphonesimulator', '--minimum-deployment-target', '17.0', '--app-icon', 'AppIcon', '--target-device', 'iphone', '--target-device', 'ipad', '--output-partial-info-plist', join(ACTOOL_OUT, 'asset-info.plist'), ASSETS]);
for (const file of ['Assets.car', 'AppIcon60x60@2x.png', 'AppIcon76x76@2x~ipad.png']) cpSync(join(ACTOOL_OUT, file), join(APP, file));
const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleDevelopmentRegion</key><string>en</string>
<key>CFBundleDisplayName</key><string>Lantern Meadows</string>
<key>CFBundleExecutable</key><string>LanternMeadows</string>
<key>CFBundleIdentifier</key><string>com.shall.controlcenter.lanternmeadows</string>
<key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
<key>CFBundleName</key><string>LanternMeadows</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSRequiresIPhoneOS</key><true/>
<key>MinimumOSVersion</key><string>17.0</string>
<key>CFBundleIconName</key><string>AppIcon</string>
<key>CFBundleIcons</key><dict><key>CFBundlePrimaryIcon</key><dict><key>CFBundleIconFiles</key><array><string>AppIcon60x60</string></array><key>CFBundleIconName</key><string>AppIcon</string></dict></dict>
<key>CFBundleIcons~ipad</key><dict><key>CFBundlePrimaryIcon</key><dict><key>CFBundleIconFiles</key><array><string>AppIcon60x60</string><string>AppIcon76x76</string></array><key>CFBundleIconName</key><string>AppIcon</string></dict></dict>
<key>UIDeviceFamily</key><array><integer>1</integer><integer>2</integer></array>
<key>UISupportedInterfaceOrientations</key><array><string>UIInterfaceOrientationPortrait</string><string>UIInterfaceOrientationLandscapeLeft</string><string>UIInterfaceOrientationLandscapeRight</string></array>
<key>UILaunchScreen</key><dict/>
<key>UIRequiredDeviceCapabilities</key><array><string>arm64</string></array>
</dict></plist>`;
writeFileSync(join(APP, 'Info.plist'), plist);
const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
const triple = `${arch}-apple-ios17.0-simulator`;
run('xcrun', ['--sdk', 'iphonesimulator', 'swiftc', '-target', triple, '-sdk', sdk, '-O', '-parse-as-library', '-o', join(APP, 'LanternMeadows'), join(SRC, 'LanternMeadowsApp.swift'), '-framework', 'SwiftUI', '-framework', 'WebKit']);
run('codesign', ['--force', '--sign', '-', APP]);
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const evidence = { name: 'LanternMeadows iOS Simulator wrapper', bundleId: 'com.shall.controlcenter.lanternmeadows', version: '1.0.0', sdk: sdkVersion, target: triple, source: 'game/reference/ios/LanternMeadows/LanternMeadowsApp.swift', executableBytes: readFileSync(join(APP,'LanternMeadows')).length, executableSha256: sha(join(APP,'LanternMeadows')), bundledFiles: ['index.html','game.js','style.css','manifest.webmanifest','sw.js','build-manifest.json','icon.svg','icon-192.png','icon-512.png','Assets.car','AppIcon60x60@2x.png','AppIcon76x76@2x~ipad.png'], appIcon: { name: 'AppIcon', source: 'brand/shall-53B/derivatives/macos/Shall.iconset/icon_512x512@2x.png', assetsCarBytes: readFileSync(join(APP,'Assets.car')).length, compiledPngs: ['AppIcon60x60@2x.png','AppIcon76x76@2x~ipad.png'] }, signed: 'ad-hoc simulator only', limits: ['simulator build only; no device provisioning/signing', 'no App Store submission', 'Android not built (adb/gradle absent)'] };
writeFileSync(join(BUILD, 'ios-build-evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
console.log(JSON.stringify({ built: APP, ...evidence }, null, 2));
