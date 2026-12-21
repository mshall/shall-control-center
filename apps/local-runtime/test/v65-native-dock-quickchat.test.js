// V6.5 productivity — native Dock application menu + opt-in Quick Chat hotkey.
// Static/source-contract checks only: no Swift compile, no GUI, no hotkey
// interaction and no network request is performed by this test file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const SWIFT_PATH = resolve(ROOT, 'packaging/macos/native/ShallHost.swift');
const DOC_PATH = resolve(ROOT, 'docs/implementation/workstreams/v65-native-dock-quickchat.md');
const swift = readFileSync(SWIFT_PATH, 'utf8');
const doc = existsSync(DOC_PATH) ? readFileSync(DOC_PATH, 'utf8') : '';

function between(startMarker, endMarker) {
  const start = swift.indexOf(startMarker);
  assert.ok(start >= 0, `missing source marker: ${startMarker}`);
  const end = endMarker ? swift.indexOf(endMarker, start) : -1;
  assert.ok(!endMarker || end > start, `missing source end marker: ${endMarker}`);
  return end > start ? swift.slice(start, end) : swift.slice(start);
}

const dockMenu = between('private func buildDockMenu() -> NSMenu {', 'private func buildDockRecentProjectsMenu');
const recentMenu = between('private func buildDockRecentProjectsMenu', 'private func disabledDockItem');
const hotKeyMenu = between('private func buildDockQuickChatHotKeyMenu()', '@objc private func dockNewChat');
const navigation = between('private func openDockDestination(', 'private func performDockNavigation');
const context = between('private func refreshQuickChatContext() {', 'private func fetchQuickChatProjects');
const projectFetch = between('private func fetchQuickChatProjects(', 'private func finishQuickChatContext(');
const finishContext = between('private func finishQuickChatContext(', 'private func quickChatJSON(');
const hotKey = between('// MARK: - Opt-in app-wide Quick Chat hotkey', '// MARK: - Quick Chat panel (NSPanel only');
const panelShow = between('private func systemSessionIsLocked()', 'private func ensureQuickChatPanel()');
const panelBuild = between('private func ensureQuickChatPanel()', 'private func refreshQuickChatPanel()');
const panelRefresh = between('private func refreshQuickChatPanel()', '// MARK: - Quick Chat panel actions');
const panelActions = between('// MARK: - Quick Chat panel actions', '// MARK: - V6.5 Quick Chat state');
const v65Block = swift.slice(swift.indexOf('// MARK: - V6.5 Dock application menu'));

test('Dock application menu exposes the requested destinations with explicit actions and a disabled pause entry', () => {
  assert.match(swift, /func applicationDockMenu\(_ sender: NSApplication\) -> NSMenu\?/);
  const dockEntry = between('func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {', 'private func buildDockMenu() -> NSMenu {');
  assert.match(dockEntry, /refreshQuickChatContext\(\)\s*return buildDockMenu\(\)/);

  assert.match(dockMenu, /menu\.autoenablesItems = false/);
  for (const title of [
    'New Chat',
    'New Coding Session',
    'New Game',
    'Show Progress',
    'Action Required',
    'Remote Control',
    'Settings…',
    'Quick Chat…',
    'Quit Shall Control Center',
  ]) {
    assert.ok(dockMenu.includes(`"${title}"`), `Dock menu must contain ${title}`);
  }
  for (const selector of [
    'dockNewChat',
    'dockNewCodingSession',
    'dockNewGame',
    'dockShowProgress',
    'dockActionRequired',
    'dockRemoteControl',
    'dockSettings',
    'dockOpenRecentProject',
    'dockQuitShall',
    'openQuickChatFromDockMenu',
  ]) {
    assert.ok(swift.includes(`#selector(${selector}(_:))`), `Dock menu selector ${selector}`);
    assert.ok(swift.includes(`@objc private func ${selector}(_ sender: Any?)`), `@objc ${selector}`);
  }
  assert.match(dockMenu, /title: "Recent Projects"[\s\S]*?submenu = buildDockRecentProjectsMenu\(navigationReady: navigationReady\)/);
  assert.match(dockMenu, /navigationReady = didFinishLaunching && !allowTermination && !isStopping[\s\S]*?!pendingTermination && !alertIsVisible && phase == \.ready && hasLoadedWorkspace/);
  assert.match(dockMenu, /title: "Pause\/Resume Work \(unavailable: canonical CLI has no pause command\)"[\s\S]*?pauseItem\.isEnabled = false/);
  // The real CLI has no pause/resume verb, so no new CLI verb is invented here.
  assert.doesNotMatch(dockMenu, /runCLI\(|Process\(/);
  const quit = between('@objc private func dockQuitShall', '/// Navigate the one existing WKWebView');
  assert.match(quit, /HostLog\.shared\.write\("dock menu Quit Shall Control Center requested"\)/);
  assert.match(quit, /NSApp\.terminate\(nil\)/);
  assert.doesNotMatch(quit, /runCLI|beginStop|Process\(|reply\(toApplicationShouldTerminate/);
});

test('Dock destinations reuse the single WKWebView and only load checked loopback routes', () => {
  assert.match(navigation, /guard phase == \.ready, hasLoadedWorkspace, let config, let webView else/);
  assert.match(navigation, /URLComponents\(url: config\.workspaceURL, resolvingAgainstBaseURL: false\)/);
  for (const item of ['workspaceId', 'experience', 'view', 'projectId']) {
    assert.ok(navigation.includes(`URLQueryItem(name: "${item}"`), `route query item ${item}`);
  }
  assert.match(navigation, /guard let url = components\.url, isAllowedWorkspaceURL\(url\) else/);
  assert.match(navigation, /showMainWindow\(\)\s*webView\.load\(URLRequest\(/);
  assert.match(navigation, /cachePolicy: \.reloadIgnoringLocalCacheData/);
  assert.doesNotMatch(navigation, /WKWebView\(|NSWindow\(|evaluateJavaScript|loadHTMLString|loadWorkspace\(\)|Process\(/);
  assert.equal((swift.match(/WKWebView\(frame:/g) || []).length, 1, 'still exactly one WKWebView');
  assert.equal((swift.match(/NSWindow\(\s*contentRect:/g) || []).length, 1, 'still exactly one NSWindow');

  const destinations = [
    ['dockNewChat', 'chat', 'chat'],
    ['dockNewCodingSession', 'code', 'code'],
    ['dockNewGame', 'game', 'game'],
    ['dockShowProgress', 'chat', 'progress'],
    ['dockActionRequired', 'chat', 'actions'],
    ['dockRemoteControl', 'chat', 'remote'],
    ['dockSettings', 'chat', 'settings'],
  ];
  for (const [selector, experience, view] of destinations) {
    const start = swift.indexOf(`@objc private func ${selector}(_ sender: Any?)`);
    assert.ok(start >= 0, `${selector} exists`);
    const body = swift.slice(start, start + 260);
    assert.ok(
      body.includes(`experience: "${experience}", view: "${view}"`),
      `${selector} must open ${experience}/${view}`
    );
  }
  const recent = between('@objc private func dockOpenRecentProject', '@objc private func openQuickChatFromDockMenu');
  assert.match(recent, /representedObject as\? String/);
  assert.match(recent, /quickChatProjects\.first\(where: \{ \$0\.id == projectId \}\)/);
  assert.match(recent, /openDockDestination\(label: "Recent Project", experience: "chat", view: "chat", target: project\)/);
  // A destination waits for a verified context, or falls back to the main window — never to a guessed target.
  assert.match(navigation, /case \.checking:\s*pendingDockDestination = DockDestination/);
  assert.match(navigation, /case \.signedOut, \.unavailable:\s*HostLog\.shared\.write\("dock navigation label=\\\(label\): no signed-in target; showing the main window"\)\s*showMainWindow\(\)/);
});

test('recent projects and account are fail-closed: only /auth/status signedIn then /auth/me can unlock them', () => {
  const order = [
    swift.indexOf('/api/v1/auth/status'),
    swift.indexOf('guard signedIn else'),
    swift.indexOf('/api/v1/auth/me'),
    swift.indexOf('/api/v1/workspaces'),
    swift.indexOf('/api/v1/projects'),
  ];
  for (let i = 1; i < order.length; i++) {
    assert.ok(order[i] > order[i - 1] && order[i - 1] >= 0, 'auth gate must precede the gated read');
  }
  assert.match(context, /guard signedIn else \{\s*self\.finishQuickChatContext\(\s*account: \.signedOut,\s*projects: \[\],\s*note: "Sign in through Shall to use Quick Chat"\s*\)/);
  assert.match(context, /let json = self\.quickChatJSON\(response\.data\),\s*let signedIn = self\.quickChatJSONFlag\(json\["signedIn"\]\)/);
  assert.match(context, /let principal = me\["principal"\] as\? \[String: Any\]/);
  assert.match(context, /\/api\/v1\/auth\/status/);
  assert.match(context, /\/api\/v1\/auth\/me/);
  assert.match(projectFetch, /\/api\/v1\/workspaces/);
  assert.match(projectFetch, /\/api\/v1\/projects/);
  assert.match(projectFetch, /guard projects\.count < 5 else \{ break \}/);
  assert.match(projectFetch, /let workspaceName = workspaceNames\[workspaceId\] else \{ continue \}/);
  assert.match(projectFetch, /\.trimmingCharacters\(in: \.whitespacesAndNewlines\)/);

  // The derived menu content only renders project names in the signedIn case.
  assert.match(recentMenu, /switch quickChatAccount \{/);
  assert.match(recentMenu, /case \.signedOut:\s*menu\.addItem\(disabledDockItem\("Sign in to Shall to see recent projects"\)\)/);
  assert.match(recentMenu, /case \.signedIn:[\s\S]*?for project in quickChatProjects/);
  const signedOutBranch = recentMenu.slice(recentMenu.indexOf('case .signedOut:'), recentMenu.indexOf('case .unavailable:'));
  assert.doesNotMatch(signedOutBranch, /quickChatProjects/);
  assert.match(finishContext, /case \.checking, \.signedOut, \.unavailable:\s*quickChatTarget = nil/);
  // A sign-out/sign-in from the web view changes the shared WebKit cookie jar;
  // cached names are dropped immediately, and the in-flight read is invalidated.
  const cookieChange = between('func cookiesDidChange(in cookieStore: WKHTTPCookieStore)', '@objc private func workspaceSessionWillSleepOrLock');
  assert.match(cookieChange, /quickChatContextSerial \+= 1\s*quickChatContextInFlight = false\s*quickChatAccount = \.checking\s*quickChatProjects = \[\]\s*quickChatTarget = nil/);
  assert.match(cookieChange, /refreshQuickChatPanel\(\)[\s\S]*?refreshQuickChatContext\(\)/);

  // No account, project, workspace or prompt text is ever written to the host log.
  assert.doesNotMatch(v65Block, /HostLog\.shared\.write\([^\n]*(?:email|project\.name|workspaceName|accountText|quickChatStatusMessage|promptText)/);
  assert.doesNotMatch(v65Block, /HostLog\.shared\.write\([^\n]*\btext\b/);
  assert.match(v65Block, /HostLog\.shared\.write\("quick chat prompt queued id=\\\(id\) status=\\\(status\)"\)/);
  assert.doesNotMatch(v65Block, /HostLog\.shared\.write\("quick chat prompt queued[^\n]*(?:text|title|name)/);
});

test('Quick Chat panel is a lightweight floating NSPanel with the full owner-controlled control set', () => {
  assert.match(swift, /private final class QuickChatPanel: NSPanel \{/);
  assert.match(panelBuild, /styleMask: \[\.titled, \.closable, \.nonactivatingPanel\]/);
  assert.match(panelBuild, /panel\.isFloatingPanel = true/);
  assert.match(panelBuild, /panel\.level = \.floating/);
  assert.match(panelBuild, /panel\.hidesOnDeactivate = false/);
  assert.match(panelBuild, /panel\.becomesKeyOnlyIfNeeded = false/);
  assert.match(panelShow, /panel\.orderFrontRegardless\(\)\s*panel\.makeKey\(\)/);
  assert.match(panelBuild, /panel\.isReleasedWhenClosed = false/);
  // Lightweight: no additional web view, no HTML/JS rendering.
  assert.doesNotMatch(panelBuild, /WKWebView|evaluateJavaScript|loadHTMLString|NSWindow\(/);

  const controls = [
    ['Queue Next', 'queueQuickChatPrompt'],
    ['New', 'newQuickChatQuestion'],
    ['Paste', 'pasteIntoQuickChat'],
    ['Status', 'refreshQuickChatPromptStatus'],
    ['Pause', 'pauseQuickChatPrompt'],
    ['Open in Shall', 'openQuickChatTargetInShall'],
  ];
  for (const [title, selector] of controls) {
    assert.ok(
      panelBuild.includes(`NSButton(title: "${title}", target: self, action: #selector(${selector}(_:)))`),
      `panel button ${title}`
    );
    assert.ok(swift.includes(`@objc private func ${selector}(_ sender: Any?)`), `panel action ${selector}`);
  }
  assert.match(panelBuild, /queueButton\.keyEquivalent = "\\r"\s*queueButton\.keyEquivalentModifierMask = \[\.command\]/);
  assert.match(panelBuild, /input\.setAccessibilityLabel\("Question for Shall"\)/);

  // Honest account/target readout; signed-out is neutral.
  assert.match(panelRefresh, /accountText = "Account: Checking…"/);
  assert.match(panelRefresh, /accountText = "Account: Not signed in"/);
  assert.match(panelRefresh, /accountText = "Account: Status unavailable"/);
  assert.match(panelRefresh, /accountText = "Account: \\\(name\) · \\\(email\)"/);
  assert.match(panelRefresh, /quickChatTargetLabel\?\.stringValue = "Target: —"/);
  assert.match(panelRefresh, /let readout = currentRuntimeReadout\(\)/);
  assert.match(panelRefresh, /quickChatQueueButton\?\.isEnabled = live && signedIn && phase == \.ready\s*&& quickChatTarget != nil && !quickChatBusy/);
  assert.match(panelRefresh, /quickChatPauseButton\?\.isEnabled = live && signedIn && !quickChatBusy\s*&& quickChatLastPromptId != nil && quickChatLastPromptStatus == "queued"/);
  assert.match(panelRefresh, /quickChatInput\?\.isEditable = live && signedIn/);
});

test('prompt input is bounded, owner-initiated, and only goes to loopback runtime APIs', () => {
  assert.match(swift, /private static let quickChatPromptCharacterLimit = 4000/);
  assert.match(panelActions, /let text = \(quickChatInput\?\.string \?\? ""\)\.trimmingCharacters\(in: \.whitespacesAndNewlines\)/);
  assert.match(panelActions, /guard text\.count <= Self\.quickChatPromptCharacterLimit else/);
  assert.match(panelActions, /quickChatInput\?\.string = String\(combined\.prefix\(Self\.quickChatPromptCharacterLimit\)\)/);
  assert.match(panelActions, /guard case \.signedIn = quickChatAccount else \{\s*quickChatStatusMessage = "Sign in through Shall before queueing a question\."/);
  assert.match(panelActions, /guard let target = quickChatTarget else/);
  assert.match(panelActions, /"projectId": target\.id/);
  assert.match(panelActions, /"promptText": text/);
  assert.match(panelActions, /"queueOnly": false/);
  assert.match(panelActions, /"commandId": UUID\(\)\.uuidString/);
  assert.match(panelActions, /quickChatAPI\(method: "POST", path: "\/api\/v1\/prompts", body: payload\)/);
  assert.match(panelActions, /quickChatAPI\(method: "GET", path: "\/api\/v1\/prompts\/\\\(encoded\)"\)/);
  assert.match(panelActions, /quickChatAPI\(method: "POST", path: "\/api\/v1\/prompts\/\\\(encoded\)\/pause", body: \["projectId": projectId\]\)/);
  assert.match(panelActions, /quickChatLastPromptStatus == "queued" else \{ return \}/);
  // API paths are restricted to verified loopback runtime paths; never shell or JS.
  assert.match(swift, /func loopbackAPIURL\(path: String\) -> URL\? \{\s*guard path\.hasPrefix\("\/api\/v1\/"\), !path\.contains\("\?"\), !path\.contains\("#"\),\s*!path\.contains\("\.\."\) else \{ return nil \}\s*return Self\.loopbackURL\(port: port, path: path\)/);
  assert.match(swift, /guard let config, let url = config\.loopbackAPIURL\(path: path\) else/);
  assert.match(swift, /request\.setValue\("application\/json", forHTTPHeaderField: "Content-Type"\)/);
  assert.doesNotMatch(panelActions, /Process\(|runCLI\(|\/bin\//);

  // Clipboard is read only on the explicit Paste click — nowhere else in the file.
  assert.equal((swift.match(/NSPasteboard\.general/g) || []).length, 1, 'one NSPasteboard read');
  const paste = between('@objc private func pasteIntoQuickChat', '@objc private func queueQuickChatPrompt');
  assert.match(paste, /HostLog\.shared\.write\("quick chat paste requested by the owner"\)/);
  assert.match(paste, /NSPasteboard\.general\.string\(forType: \.string\)/);
  assert.doesNotMatch(paste, /HostLog\.shared\.write\([^\n]*clip/);
  assert.doesNotMatch(swift, /CGWindowListCreateImage|CGDisplayCreateImage|ScreenCaptureKit|AVCaptureSession|screencapture/);
});

test('Escape closes the panel and restores the previous app; lock/sleep closes or suppresses it', () => {
  const panelClass = between('private final class QuickChatPanel: NSPanel {', 'private final class QuickChatInputTextView: NSTextView {');
  assert.match(panelClass, /override func cancelOperation\(_ sender: Any\?\) \{\s*onEscape\?\(\)/);
  assert.match(panelClass, /override func performKeyEquivalent\(with event: NSEvent\) -> Bool \{\s*if event\.type == \.keyDown, event\.keyCode == 53 \{\s*onEscape\?\(\)\s*return true/);
  assert.match(swift, /panel\.onEscape = \{ \[weak self\] in self\?\.closeQuickChatPanel\(restoreFocus: true\) \}/);
  const inputClass = between('private final class QuickChatInputTextView: NSTextView {', 'final class AppDelegate:');
  assert.match(inputClass, /override func keyDown\(with event: NSEvent\) \{\s*if event\.keyCode == 53 \{\s*onEscape\?\(\)\s*return/);

  const close = between('private func closeQuickChatPanel(restoreFocus: Bool)', 'private func ensureQuickChatPanel()');
  assert.match(close, /panel\.orderOut\(nil\)/);
  assert.match(close, /if let previous, !previous\.isTerminated,\s*previous\.processIdentifier != ProcessInfo\.processInfo\.processIdentifier,\s*previous\.activate\(options: \[\]\) \{\s*return\s*\}/);
  assert.match(close, /if NSApp\.isActive, let window \{\s*window\.deminiaturize\(nil\)\s*window\.makeKeyAndOrderFront\(nil\)/);

  assert.match(panelShow, /private func systemSessionIsLocked\(\) -> Bool \{\s*guard let raw = CGSessionCopyCurrentDictionary\(\) else \{ return false \}\s*let dictionary = raw as NSDictionary\s*guard let locked = dictionary\["CGSSessionScreenIsLocked"\] as\? NSNumber else \{ return false \}\s*return locked\.boolValue/);
  assert.match(panelShow, /if systemSessionIsLocked\(\) \{\s*HostLog\.shared\.write\("quick chat panel skipped origin=\\\(origin\): the screen is locked"\)\s*return/);
  assert.match(swift, /NSWorkspace\.sessionDidResignActiveNotification/);
  assert.match(swift, /NSWorkspace\.screensDidSleepNotification/);
  assert.match(swift, /NSWorkspace\.willSleepNotification/);
  assert.match(swift, /@objc private func workspaceSessionWillSleepOrLock\(_ notification: Notification\) \{\s*guard quickChatPanel\?\.isVisible == true else \{ return \}\s*closeQuickChatPanel\(restoreFocus: false\)/);
  assert.doesNotMatch(swift, /NSDistributedNotificationCenter/);
});

test('Quick Chat hotkey is opt-in, configurable, Carbon-registered, and has no global key monitor', () => {
  assert.match(swift, /^import Carbon$/m);
  assert.match(hotKey, /RegisterEventHotKey\(/);
  assert.match(hotKey, /UnregisterEventHotKey\(ref\)/);
  assert.match(hotKey, /InstallEventHandler\(/);
  assert.match(hotKey, /kEventClassKeyboard/);
  assert.match(hotKey, /kEventHotKeyPressed/);
  assert.match(hotKey, /kEventParamDirectObject/);
  assert.match(hotKey, /typeEventHotKeyID/);
  assert.match(hotKey, /GetEventParameter\(/);
  assert.match(hotKey, /GetApplicationEventTarget\(\)/);
  assert.match(hotKey, /EventHotKeyID\(signature: 0x5143_4854, id: 1\)/);
  assert.match(hotKey, /UInt32\(kVK_Space\)/);
  assert.match(hotKey, /GetEventParameter[\s\S]*?hotKeyID\.signature == 0x5143_4854, hotKeyID\.id == 1/);
  assert.doesNotMatch(hotKey, /addGlobalMonitorForEvents|addLocalMonitorForEvents|CGEvent|NSEvent\.add|installEventHandler|NSDistributedNotificationCenter/);
  assert.doesNotMatch(swift, /addGlobalMonitorForEvents|addLocalMonitorForEvents|CGEventTap|CGEvent\.tapCreate/);

  const choice = between('private enum QuickChatHotKeyChoice: String, CaseIterable {', 'private struct QuickChatTargetProject');
  assert.match(choice, /case off\s*case optionSpace = "option-space"\s*case controlOptionSpace = "control-option-space"\s*case commandShiftSpace = "command-shift-space"/);
  assert.match(choice, /case \.off: return "Off"/);
  assert.match(choice, /case \.optionSpace: return "⌥ Space"/);
  assert.match(choice, /case \.controlOptionSpace: return "⌃⌥ Space"/);
  assert.match(choice, /case \.commandShiftSpace: return "⌘⇧ Space"/);
  assert.match(choice, /case \.optionSpace: return UInt32\(optionKey\)/);
  assert.match(choice, /case \.controlOptionSpace: return UInt32\(controlKey \| optionKey\)/);
  assert.match(choice, /case \.commandShiftSpace: return UInt32\(cmdKey \| shiftKey\)/);

  // Opt-in: missing/invalid preference means Off; the handler is only called for a non-off choice.
  assert.match(hotKey, /private func loadQuickChatHotKeyPreference\(\) -> QuickChatHotKeyChoice \{\s*let raw = UserDefaults\.standard\.string\(forKey: Self\.quickChatHotKeyDefaultsKey\) \?\? ""\s*return QuickChatHotKeyChoice\(rawValue: raw\) \?\? \.off\s*\}/);
  assert.match(hotKey, /quickChatHotKeyChoice = choice\s*unregisterQuickChatHotKey\(\)\s*quickChatHotKeyFailure = nil\s*guard choice != \.off else \{\s*HostLog\.shared\.write\("quick chat hotkey off \(opt-in, not registered\)"\)\s*return\s*\}/);
  assert.match(hotKey, /guard status == noErr, let hotKeyRef else \{\s*quickChatHotKeyFailure = "Shortcut unavailable — another app may own it \(Carbon \\\(status\)\)"/);
  assert.match(hotKey, /UserDefaults\.standard\.set\(choice\.rawValue, forKey: Self\.quickChatHotKeyDefaultsKey\)/);
  assert.match(hotKeyMenu, /for choice in QuickChatHotKeyChoice\.allCases/);
  assert.match(hotKeyMenu, /item\.state = choice == quickChatHotKeyChoice \? \.on : \.off/);
  assert.match(hotKey, /if quickChatPanel\?\.isVisible == true \{\s*closeQuickChatPanel\(restoreFocus: true\)\s*\} else \{\s*showQuickChatPanel\(origin: "hotkey"\)/);

  // The one existing UI timer remains the only timer; no polling was added.
  assert.equal((swift.match(/\bTimer\(timeInterval:/g) || []).length, 1, 'one lightweight UI timer only');
  assert.equal((swift.match(/Process\(\)/g) || []).length, 1, 'still only the canonical CLI Process');
  assert.equal((swift.match(/runCLI\(arguments: arguments/g) || []).length, 3, 'still only start/stop/restart call runCLI');
  assert.equal((swift.match(/menuBarHealthEpoch \+= 1/g) || []).length, 3);
  assert.equal((swift.match(/didSet \{ refreshMenuBarPresentation\(\) \}/g) || []).length, 7);
  assert.equal((swift.match(/"restart"/g) || []).length, 1);
});

test('existing single-window menus, status item, Cmd+Q/Cmd+W and the no-JS-bridge boundary are preserved', () => {
  assert.match(swift, /final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate,\s*\n\s*WKNavigationDelegate, WKUIDelegate, NSMenuDelegate/);
  assert.equal((swift.match(/NSStatusBar\.system\.statusItem\(/g) || []).length, 1, 'one NSStatusItem');
  assert.match(swift, /withTitle: "Quit Shall Control Center",\s*action: #selector\(NSApplication\.terminate\(_:\)\),\s*keyEquivalent: "q"/);
  assert.match(swift, /withTitle: "Close Window",\s*action: #selector\(NSWindow\.performClose\(_:\)\),\s*keyEquivalent: "w"/);
  assert.match(swift, /NSApp\.mainMenu = mainMenu/);
  assert.match(swift, /applicationShouldTerminateAfterLastWindowClosed[\s\S]*?false/);
  assert.match(swift, /func applicationShouldTerminate\(_ sender: NSApplication\) -> NSApplication\.TerminateReply/);
  assert.match(swift, /if operationToken != nil \|\| activeCLI != nil \{\s*pendingTermination = true/);
  assert.match(swift, /NSApp\.reply\(toApplicationShouldTerminate: true\)/);
  assert.match(swift, /func webView\(_ webView: WKWebView, didFinish navigation: WKNavigation\?\)/);
  assert.doesNotMatch(swift, /WKScriptMessageHandler|WKUserContentController|addScriptMessageHandler|evaluateJavaScript|callAsyncJavaScript|loadHTMLString/);
  // Quick Chat reads the shared WebKit cookie jar natively; it never asks the page for anything.
  assert.match(swift, /WKWebsiteDataStore\.default\(\)\.httpCookieStore\.getAllCookies/);
  assert.match(swift, /WKNavigationDelegate, WKUIDelegate, NSMenuDelegate, WKHTTPCookieStoreObserver/);
  assert.match(swift, /WKWebsiteDataStore\.default\(\)\.httpCookieStore\.add\(self\)/);
  assert.match(swift, /WKWebsiteDataStore\.default\(\)\.httpCookieStore\.remove\(self\)/);
  assert.doesNotMatch(swift, /localStorage|sessionStorage|document\.cookie/);
  // Quick Chat's session is ephemeral with no shared cookie storage and no redirects.
  assert.match(swift, /private lazy var quickChatSession: URLSession = \{[\s\S]*?URLSessionConfiguration\.ephemeral[\s\S]*?httpCookieStorage = nil[\s\S]*?httpShouldSetCookies = false[\s\S]*?connectionProxyDictionary = \[:\][\s\S]*?delegate: quickChatDelegate/);
  assert.match(swift, /guard domain == "127\.0\.0\.1" \|\| domain == "\.127\.0\.0\.1" else \{ return nil \}/);
});

test('handoff records scope, build evidence, static test coverage and honest live-interaction limits', () => {
  assert.ok(existsSync(DOC_PATH), 'handoff document exists');
  assert.match(doc, /V6\.5 native Dock menu \+ opt-in Quick Chat/i);
  assert.match(doc, /\*\*Status:\*\*/);
  assert.match(doc, /swarm\/v65-native-dock-quickchat/);
  assert.match(doc, /6041055/);
  assert.match(doc, /packaging\/macos\/native\/ShallHost\.swift/);
  assert.match(doc, /apps\/local-runtime\/test\/v65-native-dock-quickchat\.test\.js/);
  assert.match(doc, /docs\/implementation\/workstreams\/v65-native-dock-quickchat\.md/);
  assert.match(doc, /Not modified/i);
  assert.match(doc, /BUILT|STATIC_TESTED/);
  assert.match(doc, /Limits|limitation/i);
  assert.match(doc, /not merged|Not merged/i);
  assert.match(doc, /--output/);
  assert.match(doc, /RegisterEventHotKey/);
  assert.match(doc, /NSPanel/);
  assert.match(doc, /applicationDockMenu/);
  assert.match(doc, /canonical CLI has no pause|CLI has no pause/i);
  assert.match(doc, /not (?:interactively |physically )?(?:tested|verified|exercised)/i);
});
