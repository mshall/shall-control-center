import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));

test('Lantern Meadows iOS simulator wrapper source, bundle mapping, build script and launch evidence are present', () => {
  const swift = readFileSync(resolve(ROOT, 'game/reference/ios/LanternMeadows/LanternMeadowsApp.swift'), 'utf8');
  assert.match(swift, /@main/); assert.match(swift, /WKWebView/); assert.match(swift, /setURLSchemeHandler\(LocalGameSchemeHandler\(\), forURLScheme: "shallgame"\)/); assert.match(swift, /shallgame:\/\/game\//); assert.match(swift, /allowsContentJavaScript = true/); assert.match(swift, /Bundle\.main\.resourceURL/); assert.match(swift, /relative\.contains\("\.\."\)/); assert.match(swift, /path\.hasPrefix\("\/game\/"\)/); assert.match(swift, /webView\(_ webView: WKWebView, start task: WKURLSchemeTask\)/);
  assert.doesNotMatch(swift, /http:\/\/|https:\/\//, 'wrapper must not load a remote origin');
  const build = readFileSync(resolve(ROOT, 'scripts/build-lantern-ios.mjs'), 'utf8');
  assert.match(build, /iphonesimulator/); assert.match(build, /xcrun/); assert.match(build, /codesign/); assert.match(build, /UIDeviceFamily/); assert.match(build, /LanternMeadows\.app/); assert.match(build, /-parse-as-library/); assert.match(build, /icon\.svg/); assert.match(build, /www/); assert.match(build, /actool/); assert.match(build, /AppIcon\.appiconset/); assert.match(build, /Assets\.car/); assert.match(build, /CFBundleIconName/);
  const evidence = JSON.parse(readFileSync(resolve(ROOT, 'reports/evidence/v6-reference-ios-build-2026-12-21.json'), 'utf8'));
  assert.equal(evidence.bundleId, 'com.shall.controlcenter.lanternmeadows'); assert.equal(evidence.version, '1.0.0'); assert.equal(evidence.sdk, '27.2'); assert.match(evidence.target, /^arm64-apple-ios17\.0-simulator$/); assert.ok(evidence.executableBytes > 10000); assert.match(evidence.executableSha256, /^[a-f0-9]{64}$/); assert.ok(evidence.bundledFiles.includes('game.js')); assert.match(evidence.signed, /ad-hoc simulator only/); assert.ok(evidence.limits.some((line) => /device provisioning/.test(line))); assert.ok(evidence.limits.some((line) => /Android not built/.test(line))); assert.equal(evidence.appIcon?.name, 'AppIcon'); assert.ok(evidence.appIcon.assetsCarBytes > 1000); assert.match(evidence.appIcon.source, /brand\/shall-53B/); assert.ok(evidence.bundledFiles.includes('Assets.car')); assert.ok(evidence.bundledFiles.includes('AppIcon60x60@2x.png')); assert.ok(existsSync(resolve(ROOT, 'reports/screenshots/v6-ios-home-icon.png')));
  assert.ok(existsSync(resolve(ROOT, 'reports/screenshots/v6-game-reference-ios-simulator.png')));
});
