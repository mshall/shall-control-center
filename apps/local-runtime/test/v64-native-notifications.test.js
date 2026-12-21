// V6.4 U03 — native macOS notification wiring (source-contract tests only).
// No Swift compile, no UNUserNotificationCenter call, no OS permission prompt,
// no notification delivery and no GUI interaction is performed by this file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const SWIFT_PATH = resolve(ROOT, 'packaging/macos/native/ShallHost.swift');
const DOC_PATH = resolve(ROOT, 'docs/implementation/workstreams/v64-native-notifications.md');
const swift = readFileSync(SWIFT_PATH, 'utf8');
const doc = existsSync(DOC_PATH) ? readFileSync(DOC_PATH, 'utf8') : '';

function between(startMarker, endMarker) {
  const start = swift.indexOf(startMarker);
  assert.ok(start >= 0, `missing source marker: ${startMarker}`);
  const end = endMarker ? swift.indexOf(endMarker, start) : -1;
  assert.ok(!endMarker || end > start, `missing source end marker: ${endMarker}`);
  return end > start ? swift.slice(start, end) : swift.slice(start + startMarker.length);
}

const notificationSection = between(
  '// MARK: - V6.4 native notifications (opt-in, generic title-only)',
  '// --check-config is a pure configuration/validation entry point'
);
const launch = between('func applicationDidFinishLaunching', 'func applicationWillTerminate');
const configure = between('private func configureNativeNotifications()', 'private func nativeNotificationMenuTitle()');
const menuAction = between(
  '@objc private func nativeNotificationsMenuAction(_ sender: Any?)',
  'private func enableNativeNotificationsOnExplicitAction()'
);
const enableAction = between(
  'private func enableNativeNotificationsOnExplicitAction()',
  'private func requestNativeNotificationAuthorization(center:'
);
const requestPermission = between(
  'private func requestNativeNotificationAuthorization(center:',
  'private func refreshNativeNotificationPermissionStatus()'
);
const statusRefresh = between(
  'private func refreshNativeNotificationPermissionStatus()',
  'private func applyNativeNotificationSettings('
);
const deliver = between(
  'private func deliverGenericNativeNotification(identifier:',
  'private func pollNativeNotificationsIfNeeded()'
);
const poll = between('private func pollNativeNotificationsIfNeeded()', 'private func completeNativeNotificationPoll(');
const completePoll = between(
  'private func completeNativeNotificationPoll(',
  '// MARK: - UNUserNotificationCenterDelegate'
);
const willPresent = between('willPresent notification: UNNotification,', 'didReceive response: UNNotificationResponse,');
const didReceive = between('didReceive response: UNNotificationResponse,', '/// Every native click uses the one existing window');
const openMain = between(
  'private func openMainRouteFromGenericNotification()',
  '// MARK: - V6.4 native notification state'
);
const timer = between('private func startMenuBarHealthRefreshTimer()', '/// The periodic refresh');
const timerRefresh = between('private func refreshMenuBarHealthFromProbe()', 'func menuWillOpen');
const menuWillOpen = between('func menuWillOpen(_ menu: NSMenu)', 'private func currentRuntimeReadout()');
const statusBuild = between('private func buildStatusItem()', 'private func startMenuBarHealthRefreshTimer()');
const presentation = between('private func refreshMenuBarPresentation()', '// MARK: - Menu bar actions');
const dockMenu = between('private func buildDockMenu() -> NSMenu {', 'private func buildDockRecentProjectsMenu');
const cookieChange = between(
  'func cookiesDidChange(in cookieStore: WKHTTPCookieStore)',
  '@objc private func workspaceSessionWillSleepOrLock'
);
const resetAccount = between(
  'private func resetNativeNotificationsForAccountChange()',
  '/// The delivered payload is fixed'
);

test('permission is requested only from the explicit opt-in menu action, never at launch or from the timer', () => {
  assert.match(swift, /^import UserNotifications$/m);
  assert.match(swift, /UNUserNotificationCenterDelegate/);
  assert.equal((swift.match(/requestAuthorization\(/g) || []).length, 1, 'one OS permission request call site');
  assert.match(requestPermission, /center\.requestAuthorization\(options: \[\.alert\]\)/);
  assert.doesNotMatch(requestPermission, /\.sound\b|\.badge\b/);
  assert.match(requestPermission, /if !granted \{[\s\S]*?nativeNotificationsOptIn = false[\s\S]*?UserDefaults\.standard\.set\(false, forKey: Self\.nativeNotificationsOptInDefaultsKey\)/);

  // Launch only configures the delegate and reads status/settings; it never prompts.
  assert.match(launch, /configureNativeNotifications\(\)/);
  assert.doesNotMatch(launch, /requestAuthorization|requestNativeNotificationAuthorization/);
  assert.doesNotMatch(configure, /requestAuthorization|requestNativeNotificationAuthorization/);
  assert.match(configure, /center\.delegate = self/);
  assert.match(configure, /refreshNativeNotificationPermissionStatus\(\)/);
  assert.doesNotMatch(statusRefresh, /requestAuthorization|requestNativeNotificationAuthorization/);
  assert.match(statusRefresh, /getNotificationSettings/);
  for (const block of [timer, timerRefresh, menuWillOpen, openMain, willPresent, didReceive]) {
    assert.doesNotMatch(block, /requestAuthorization/);
  }

  // Both pointer surfaces only expose the same explicit action selector.
  assert.equal((swift.match(/#selector\(nativeNotificationsMenuAction\(_:\)\)/g) || []).length, 2);
  assert.ok(statusBuild.includes('#selector(nativeNotificationsMenuAction(_:))'));
  assert.ok(dockMenu.includes('#selector(nativeNotificationsMenuAction(_:))'));
  assert.match(menuAction, /enableNativeNotificationsOnExplicitAction\(\)/);
  assert.equal(
    (swift.match(/enableNativeNotificationsOnExplicitAction\(\)/g) || []).length,
    2,
    'the enable helper is declared once and called only from the explicit menu action'
  );
  assert.doesNotMatch(swift.slice(0, swift.indexOf('@objc private func nativeNotificationsMenuAction')), /enableNativeNotificationsOnExplicitAction\(\)/);

  // Opt-in defaults to false (stored boolean, no default true) and is written
  // true only by the explicit enable helper.
  assert.match(notificationSection, /private var nativeNotificationsOptIn = false/);
  assert.match(configure, /UserDefaults\.standard\.bool\(forKey: Self\.nativeNotificationsOptInDefaultsKey\)/);
  assert.equal(
    (swift.match(/UserDefaults\.standard\.set\(true, forKey: Self\.nativeNotificationsOptInDefaultsKey\)/g) || []).length,
    1,
    'only the explicit enable helper writes opt-in true'
  );
  assert.match(enableAction, /UserDefaults\.standard\.set\(true, forKey: Self\.nativeNotificationsOptInDefaultsKey\)/);

  // The prompt is gated on a not-determined OS status after an explicit action.
  assert.match(enableAction, /guard settings\.authorizationStatus == \.notDetermined else \{[\s\S]*?return\s*\}\s*self\.requestNativeNotificationAuthorization\(center: center\)/);
});

test('a denied permission is never auto-requested again; the owner is sent to System Settings', () => {
  assert.match(
    menuAction,
    /if nativeNotificationAuthorization == \.denied \{[\s\S]*?presentNativeNotificationDeniedAlert\(\)\s*return\s*\}/
  );
  assert.doesNotMatch(menuAction, /requestAuthorization|requestNativeNotificationAuthorization/);
  assert.match(swift, /URL\(string: "x-apple\.systempreferences:com\.apple\.Notifications-Settings\.extension"\)/);
  assert.match(notificationSection, /NSWorkspace\.shared\.open\(url\)/);
  assert.match(notificationSection, /alert\.informativeText = "Turn on notifications for Shall Control Center in System Settings\. Shall will not ask again automatically\."/);
  // The in-flight guard stops a second click from issuing a second prompt.
  assert.match(enableAction, /guard !nativeNotificationRequestInFlight else \{ return \}/);
  assert.match(requestPermission, /guard !nativeNotificationRequestInFlight else \{ return \}/);
});

test('native notifications reuse the single window, single WebView and the single existing UI timer', () => {
  assert.equal((swift.match(/WKWebView\(frame:/g) || []).length, 1, 'still exactly one WKWebView');
  assert.equal((swift.match(/NSWindow\(\s*contentRect:/g) || []).length, 1, 'still exactly one NSWindow');
  assert.equal((swift.match(/\bTimer\(timeInterval:/g) || []).length, 1, 'still one UI timer only');
  assert.equal((swift.match(/Process\(\)/g) || []).length, 1, 'still only the canonical CLI Process');
  assert.equal((swift.match(/NSStatusBar\.system\.statusItem\(/g) || []).length, 1, 'still one NSStatusItem');
  assert.equal((swift.match(/runCLI\(arguments: arguments/g) || []).length, 3, 'still only start/stop/restart runCLI');

  // The notification section adds no second window/panel/webview/process/timer/JS bridge.
  assert.doesNotMatch(
    notificationSection,
    /NSWindow\(|NSPanel|WKWebView\(|Process\(|\bTimer\(|WKScriptMessageHandler|WKUserContentController|evaluateJavaScript|callAsyncJavaScript|loadHTMLString/
  );

  // The existing 5 s timer's callback path also runs the opt-in poll.
  assert.match(timer, /Timer\(timeInterval: 5\.0, repeats: true\)/);
  assert.match(timerRefresh, /pollNativeNotificationsIfNeeded\(\)/);

  // A notification click focuses the same existing window and reloads the main
  // /v3 route, with no id/query content in the URL.
  assert.match(didReceive, /response\.actionIdentifier == UNNotificationDefaultActionIdentifier/);
  assert.match(didReceive, /kind == Self\.nativeNotificationGenericKind/);
  assert.match(didReceive, /self\?\.openMainRouteFromGenericNotification\(\)/);
  assert.match(openMain, /showMainWindow\(\)/);
  assert.match(openMain, /guard isAllowedWorkspaceURL\(config\.workspaceURL\)/);
  assert.match(openMain, /webView\.load\(URLRequest\(\s*url: config\.workspaceURL,/);
  assert.match(openMain, /beginEnsure\(reloadConfiguration: false\)/);
  assert.doesNotMatch(openMain, /URLQueryItem|workspaceId|projectId|notificationId|NSWindow\(|WKWebView\(|NSApp\.terminate/);
  // The existing loadWorkspace() call surface is unchanged: declaration plus
  // the one call from finishEnsureReady.
  assert.equal((swift.match(/\bloadWorkspace\(\)/g) || []).length, 2);
});

test('the OS payload is generic, title-only, silent and never contains in-app notification content', () => {
  assert.match(notificationSection, /private static let nativeNotificationTitle = "New activity in Shall"/);
  assert.match(notificationSection, /private static let nativeNotificationGenericKind = "generic"/);
  assert.match(deliver, /content\.title = Self\.nativeNotificationTitle/);
  assert.match(deliver, /content\.body = ""/);
  assert.match(deliver, /content\.subtitle = ""/);
  assert.match(deliver, /content\.sound = nil/);
  assert.match(deliver, /content\.userInfo = \["kind": Self\.nativeNotificationGenericKind\]/);
  assert.match(deliver, /content\.interruptionLevel = \.passive/);
  assert.doesNotMatch(deliver, /attachments\s*=\s*\[[^\]]+\]/);
  // No .sound in the foreground presentation options either.
  assert.match(willPresent, /completionHandler\(\[\.banner, \.list\]\)/);
  assert.doesNotMatch(willPresent, /\.sound/);

  // The API response handler reads only row["id"]. No title/body/ref or other
  // private field is copied from an in-app notification row.
  assert.match(completePoll, /row\["id"\] as\? String/);
  for (const field of ['title', 'body', 'ref_id', 'severity', 'type', 'created_at', 'read_at', 'project_id']) {
    assert.ok(!completePoll.includes(`row["${field}"]`), `notification row field ${field} must not be read`);
  }
  assert.match(poll, /URLQueryItem\(name: "projectId", value: target\.id\)/);
  assert.match(poll, /URLQueryItem\(name: "unread", value: "1"\)/);
  assert.equal((poll.match(/URLQueryItem\(/g) || []).length, 2);
  assert.doesNotMatch(poll, /URLQueryItem\(name: "(?:title|body|workspaceId|agentId|resourceId)/);

  // Every host log line in the notification section is count/status only and
  // never names payload fields, ids, cookies or secrets.
  const logLines = notificationSection.match(/HostLog\.shared\.write\([^\n]*/g) || [];
  assert.ok(logLines.length >= 4, 'expected notification lifecycle host log lines');
  for (const line of logLines) {
    assert.doesNotMatch(line, /title|body|projectId|cookie|email|token|password|secret/i);
  }
  assert.doesNotMatch(notificationSection, /print\(|NSLog\(/);
});

test('the existing timer polls only after opt-in with allowed authorization, primes first and clears on account change', () => {
  assert.match(poll, /nativeNotificationsOptIn, nativeNotificationAuthorization\.allowsDelivery/);
  assert.match(poll, /phase == \.ready, hasLoadedWorkspace/);
  assert.match(poll, /let config, let target = quickChatTarget/);
  assert.match(poll, /path: "\/api\/v1\/notifications"/);
  assert.match(poll, /quickChatCookieHeader\(forPath: "\/api\/v1\/notifications"\)/);
  assert.match(poll, /request\.httpMethod = "GET"/);
  assert.doesNotMatch(poll, /request\.httpMethod = "POST"/);
  assert.doesNotMatch(poll, /requestAuthorization/);

  // First successful poll records the existing unread ids and delivers nothing.
  assert.match(completePoll, /guard nativeNotificationPrimed else \{[\s\S]*?return\s*\}/);
  const primedIndex = completePoll.indexOf('guard nativeNotificationPrimed else');
  assert.ok(
    primedIndex > 0 && primedIndex < completePoll.indexOf('deliverGenericNativeNotification(identifier: "shall.generic.'),
    'the first poll must prime before delivering'
  );
  assert.match(completePoll, /let fresh = ids\.filter \{ !nativeNotificationSeenIds\.contains\(\$0\) \}/);
  assert.match(completePoll, /HostLog\.shared\.write\("native notification delivered count=\\\(fresh\.count\)"\)/);
  assert.match(completePoll, /guard !fresh\.isEmpty else \{ return \}/);

  // Account/cookie change and opt-out withdraw both delivered and pending OS items.
  assert.match(cookieChange, /resetNativeNotificationsForAccountChange\(\)/);
  assert.match(resetAccount, /removeAllDeliveredNotifications\(\)/);
  assert.match(resetAccount, /removeAllPendingNotificationRequests\(\)/);
  assert.match(notificationSection, /nativeNotificationPollSerial == serial/);
  assert.match(notificationSection, /func resetNativeNotificationDeliveryState\(\)[\s\S]*?nativeNotificationPrimed = false[\s\S]*?nativeNotificationProjectId = nil/);

  // The query overload still builds on the validated /api/v1/ path helper.
  assert.match(
    swift,
    /func loopbackAPIURL\(path: String, queryItems: \[URLQueryItem\]\) -> URL\? \{\s*guard let base = loopbackAPIURL\(path: path\) else \{ return nil \}/
  );
});

test('the status bar menu and the Dock menu expose the opt-in controls and refresh their state', () => {
  assert.match(statusBuild, /title: "Enable Native Notifications…",\s*action: #selector\(nativeNotificationsMenuAction\(_:\)\)/);
  assert.match(statusBuild, /let testNotificationItem = NSMenuItem\(\s*title: "Send Test Notification",\s*action: #selector\(sendTestNativeNotification\(_:\)\)/);
  assert.match(statusBuild, /notificationsItem\.target = self/);
  assert.match(statusBuild, /testNotificationItem\.target = self/);
  assert.match(dockMenu, /title: nativeNotificationMenuTitle\(\),\s*action: #selector\(nativeNotificationsMenuAction\(_:\)\)/);
  assert.match(dockMenu, /title: "Send Test Notification",\s*action: #selector\(sendTestNativeNotification\(_:\)\)/);
  assert.match(dockMenu, /notificationsItem\.isEnabled = didFinishLaunching && !allowTermination && !isStopping/);
  assert.match(presentation, /statusNotificationsItem\?\.title = nativeNotificationMenuTitle\(\)/);
  assert.match(
    presentation,
    /statusTestNotificationItem\?\.isEnabled = [\s\S]*?nativeNotificationsOptIn[\s\S]*?nativeNotificationAuthorization\.allowsDelivery/
  );
  assert.match(menuWillOpen, /refreshNativeNotificationPermissionStatus\(\)/);
  assert.match(swift, /@objc private func nativeNotificationsMenuAction\(_ sender: Any\?\)/);
  assert.match(swift, /@objc private func sendTestNativeNotification\(_ sender: Any\?\)/);
  assert.match(notificationSection, /@objc private func sendTestNativeNotification\(_ sender: Any\?\) \{\s*guard didFinishLaunching[\s\S]*?nativeNotificationsOptIn, nativeNotificationAuthorization\.allowsDelivery else \{ return \}\s*deliverGenericNativeNotification/);
});

test('handoff records scope, temp build evidence, static test coverage and honest live-OS limits', () => {
  assert.ok(existsSync(DOC_PATH), 'handoff document exists');
  assert.match(doc, /V6\.4\s*U03|U03/i);
  assert.match(doc, /swarm\/v64-native-notifications/);
  assert.match(doc, /2f060b8/);
  for (const path of [
    'packaging/macos/native/ShallHost.swift',
    'apps/local-runtime/test/v64-native-notifications.test.js',
    'docs/implementation/workstreams/v64-native-notifications.md',
  ]) {
    assert.ok(doc.includes(path), `handoff must mention ${path}`);
  }
  assert.match(doc, /UNUserNotificationCenter/);
  assert.match(doc, /\/api\/v1\/notifications/);
  assert.match(doc, /\/v3/);
  assert.match(doc, /title-only|title only/i);
  assert.match(doc, /passive/);
  assert.match(doc, /BUILT/);
  assert.match(doc, /STATIC_TESTED/);
  assert.match(doc, /not (?:live|interactively|physically)?\s*(?:verified|tested|exercised)/i);
  assert.match(doc, /Limits|limitation/i);
  assert.match(doc, /not merged|Not merged/i);
  assert.match(doc, /--output/);
  assert.match(doc, /not wired|not wired|not yet wired|unwired/i);
});
