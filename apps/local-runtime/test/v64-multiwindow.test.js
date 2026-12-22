// V6.4 U05 native multi-window host — source-contract and Swift compile tests.
//
// The native host remains one AppKit application with one runtime server and
// one canonical CLI lifecycle. This workstream adds an explicit New Window /
// Open Project in New Window path where every surface owns its own NSWindow,
// WKWebView, NSToolbar, title, size and frame-autosave slot. These tests are
// source contracts plus an optional swiftc typecheck; no live UI was exercised
// (desktop CUA approval was unavailable in this environment).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const SWIFT_PATH = resolve(ROOT, 'packaging/macos/native/ShallHost.swift');
const DOC_PATH = resolve(ROOT, 'docs/implementation/workstreams/v64-multiwindow.md');
const swift = readFileSync(SWIFT_PATH, 'utf8');
const doc = readFileSync(DOC_PATH, 'utf8');

function between(startMarker, endMarker) {
  const start = swift.indexOf(startMarker);
  assert.ok(start >= 0, `missing source marker: ${startMarker}`);
  const end = endMarker ? swift.indexOf(endMarker, start) : -1;
  assert.ok(!endMarker || end > start, `missing source end marker: ${endMarker}`);
  return end > start ? swift.slice(start, end) : swift.slice(start);
}

const factory = between('private func makeWorkspaceSurface(', 'private func createWindow()');
const createWindow = between('private func createWindow()', 'private func buildMainMenu()');
const mainMenu = between('private func buildMainMenu()', '// MARK: - Menu bar status item');
const dockMenu = between('private func buildDockMenu() -> NSMenu {', 'private func buildDockRecentProjectsMenu');
const multiWindow = between(
  '// MARK: - V6.4 multi-window workspace surfaces (one host, one runtime)',
  '// MARK: - V6.4 D05 opt-in Launch at Login (ServiceManagement SMAppService.mainApp)'
);
const closeWindow = between('func windowWillClose', 'private func activateApplication');
const didFinish = between(
  'func webView(_ webView: WKWebView, didFinish navigation: WKNavigation?) {',
  'func webView(_ webView: WKWebView, didFail navigation: WKNavigation?'
);
const navigationFailure = between('private func handleNavigationFailure', 'func webViewWebContentProcessDidTerminate');
const contentTerminate = between('func webViewWebContentProcessDidTerminate', '// MARK: - Standard JavaScript dialogs');
const finishEnsure = between(
  'private func finishEnsureReady(token: UUID, reloadWorkspace: Bool)',
  'private func loadWorkspace()'
);

test('one factory is the single NSWindow/WKWebView construction site; the primary window stays the default', () => {
  assert.equal((swift.match(/WKWebView\(frame:/g) || []).length, 1, 'still one WKWebView construction expression');
  assert.equal((swift.match(/NSWindow\(\s*contentRect:/g) || []).length, 1, 'still one NSWindow construction expression');
  assert.match(factory, /let webView = WKWebView\(frame: \.zero, configuration: configuration\)/);
  assert.match(factory, /let window = NSWindow\(\s*contentRect: NSRect\(x: 0, y: 0, width: 1280, height: 820\)/);
  assert.match(factory, /webView\.translatesAutoresizingMaskIntoConstraints = false/);
  assert.match(factory, /webView\.navigationDelegate = self/);
  assert.match(factory, /webView\.uiDelegate = self/);
  assert.match(factory, /window\.delegate = self/);
  assert.match(factory, /window\.isReleasedWhenClosed = false/);
  assert.match(factory, /window\.isRestorable = false/);
  assert.match(factory, /window\.tabbingMode = \.disallowed/);
  assert.match(factory, /window\.minSize = NSSize\(width: 860, height: 560\)/);
  assert.match(factory, /window\.title = title/);
  assert.match(factory, /_ = window\.setFrameAutosaveName\(autosaveName\)/);

  // The primary surface is created through the same factory, keeps its old
  // title / autosave name / minimal launch order, and is registered.
  assert.match(createWindow, /let surface = makeWorkspaceSurface\(/);
  assert.match(createWindow, /autosaveName: "ShallControlCenterNativeHostWindow"/);
  assert.match(createWindow, /primary: true/);
  assert.match(swift, /window\.title = "Shall Control Center"/);
  assert.match(createWindow, /workspaceWindows\[ObjectIdentifier\(window\)\] = surface/);

  const launch = between('func applicationDidFinishLaunching', 'func applicationWillTerminate');
  assert.match(
    launch,
    /buildMainMenu\(\)\s*buildStatusItem\(\)\s*startMenuBarHealthRefreshTimer\(\)\s*createWindow\(\)/
  );
  assert.match(swift, /private var workspaceWindows: \[ObjectIdentifier: WorkspaceWindow\] = \[:\]/);
  assert.match(swift, /private final class WorkspaceWindow \{/);
  for (const field of [
    'let id = UUID()',
    'let window: NSWindow',
    'let webView: WKWebView',
    'let isPrimary: Bool',
    'let autosaveName: String',
  ]) {
    assert.ok(swift.includes(field), `WorkspaceWindow owns ${field}`);
  }
});

test('explicit File, Dock and per-window toolbar actions open a New Window or a selected project in one', () => {
  // File menu: New Window (Cmd+N) and the verified project submenu.
  assert.match(
    mainMenu,
    /title: "New Window",\s*action: #selector\(newWindowFromMenu\(_:\)\),\s*keyEquivalent: "n"/
  );
  assert.match(mainMenu, /newWindow\.keyEquivalentModifierMask = \[\.command\]/);
  assert.match(mainMenu, /newWindow\.target = self/);
  assert.match(
    mainMenu,
    /title: "Open Project in New Window",[\s\S]*?submenu = buildProjectNewWindowMenu\(\)/
  );
  // AppKit auto-enables a submenu parent only when its submenu currently has
  // an enabled item; while the signed-in project snapshot is still checking
  // that would permanently disable the parent. File keeps explicit enabling
  // and the project submenu is repopulated every time it is about to open.
  assert.match(
    mainMenu,
    /let fileMenu = NSMenu\(title: "File"\)[\s\S]*?fileMenu\.autoenablesItems = false/
  );
  assert.match(mainMenu, /openProjectInNewWindow\.submenu = buildProjectNewWindowMenu\(\)/);
  const willOpen = between('func menuWillOpen(_ menu: NSMenu)', 'private func currentRuntimeReadout()');
  assert.match(
    willOpen,
    /if menu\.identifier == Self\.projectNewWindowMenuIdentifier \{[\s\S]*?populateProjectNewWindowMenu\(menu\)\s*refreshQuickChatContext\(\)\s*return\s*\}/
  );
  assert.match(willOpen, /guard menu === statusMenu else \{ return \}/);

  // Dock menu keeps every existing destination and adds the same explicit items.
  assert.match(dockMenu, /title: "New Window",\s*action: #selector\(dockNewWindow\(_:\)\)/);
  assert.match(dockMenu, /newWindowItem\.target = self/);
  assert.match(dockMenu, /newWindowItem\.isEnabled = navigationReady/);
  assert.match(
    dockMenu,
    /title: "Open Project in New Window",[\s\S]*?submenu = buildProjectNewWindowMenu\(\)/
  );
  for (const title of ['New Chat', 'New Coding Session', 'New Game', 'Recent Projects', 'Quick Chat…', 'Quit Shall Control Center']) {
    assert.ok(dockMenu.includes(`"${title}"`), `existing Dock entry ${title} preserved`);
  }

  for (const selector of [
    'newWindowFromMenu',
    'newWindowFromToolbar',
    'openProjectInNewWindowAction',
    'dockNewWindow',
  ]) {
    assert.ok(swift.includes(`#selector(${selector}(_:))`), `${selector} is referenced by a control`);
    assert.ok(swift.includes(`@objc private func ${selector}(_ sender: Any?)`), `${selector} exists`);
  }

  // The per-window toolbar is native AppKit and only exposes the explicit
  // new-window entry points (no page bridge, no custom URL entry).
  assert.match(
    multiWindow,
    /func toolbarDefaultItemIdentifiers\(_ toolbar: NSToolbar\) -> \[NSToolbarItem\.Identifier\] \{\s*\[\.shallNewWindow, \.shallOpenProject\]\s*\}/
  );
  assert.match(multiWindow, /func toolbarAllowedItemIdentifiers\(_ toolbar: NSToolbar\) -> \[NSToolbarItem\.Identifier\]/);
  assert.match(multiWindow, /case \.shallNewWindow:/);
  assert.match(multiWindow, /item\.target = self\s*\n\s*item\.action = #selector\(newWindowFromToolbar\(_:\)\)/);
  assert.match(multiWindow, /case \.shallOpenProject:\s*\n\s*let item = NSMenuToolbarItem\(itemIdentifier: itemIdentifier\)/);
  assert.match(multiWindow, /item\.menu = buildProjectNewWindowMenu\(\)/);
  assert.match(multiWindow, /item\.showsIndicator = true/);
  assert.match(swift, /private extension NSToolbarItem\.Identifier \{\s*static let shallNewWindow/);
  assert.match(swift, /UNUserNotificationCenterDelegate, NSToolbarDelegate, NSToolbarItemValidation \{/);
  assert.match(
    multiWindow,
    /func validateToolbarItem\(_ item: NSToolbarItem\) -> Bool \{\s*if item\.action == #selector\(newWindowFromToolbar\(_:\)\) \{\s*return canOpenWorkspaceWindow\s*\}/
  );
  assert.match(multiWindow, /item\.autovalidates = false\s*\n\s*item\.isEnabled = true\s*\n\s*item\.menu = buildProjectNewWindowMenu\(\)/);
  assert.match(factory, /let toolbar = NSToolbar\(identifier: Self\.workspaceToolbarIdentifier\)/);
  assert.match(factory, /toolbar\.delegate = self/);
  assert.match(factory, /window\.toolbar = toolbar/);
  assert.match(factory, /window\.toolbarStyle = \.unified/);
});

test('the project target route is built only from the verified signed-in project context and allow-listed loopback origin', () => {
  const openProject = between(
    'private func openProjectInNewWindow(_ project: QuickChatTargetProject',
    'private func openNewWindowFromCurrentWorkspace'
  );
  assert.match(openProject, /guard canOpenWorkspaceWindow, let config else/);
  assert.match(openProject, /URLComponents\(url: config\.workspaceURL, resolvingAgainstBaseURL: false\)/);
  for (const item of ['workspaceId', 'experience', 'view', 'projectId']) {
    assert.ok(openProject.includes(`URLQueryItem(name: "${item}"`), `route query item ${item}`);
  }
  assert.match(openProject, /guard let url = components\.url, isAllowedWorkspaceURL\(url\) else/);
  assert.match(openProject, /String\(project\.name\.prefix\(80\)\)/);
  assert.match(openProject, /workspaceWindowAutosaveName\(/);
  assert.match(openProject, /openWorkspaceWindow\(/);

  const action = between('@objc private func openProjectInNewWindowAction', '@discardableResult');
  assert.match(action, /representedObject as\? String/);
  assert.match(action, /quickChatProjects\.first\(where: \{ \$0\.id == projectId \}\)/);
  assert.match(action, /openProjectInNewWindow\(project, label: "Open Project in New Window"\)/);

  // Fail-closed list: neutral copy until a signed-in account returned projects.
  const populate = between('private func populateProjectNewWindowMenu', '/// NSMenuDelegate for the project submenu');
  assert.match(populate, /let ready = canOpenWorkspaceWindow/);
  assert.match(populate, /case \.checking:\s*menu\.addItem\(disabledDockItem\("Checking account…"\)\)/);
  assert.match(
    populate,
    /case \.signedOut:\s*menu\.addItem\(disabledDockItem\("Sign in to Shall to open a project in a new window"\)\)/
  );
  assert.match(populate, /case \.unavailable:\s*menu\.addItem\(disabledDockItem\("Account status unavailable"\)\)/);
  assert.match(populate, /quickChatProjects/);
  assert.match(populate, /item\.representedObject = project\.id/);
  assert.match(populate, /item\.isEnabled = ready/);
  assert.match(swift, /menu\.identifier = Self\.projectNewWindowMenuIdentifier/);
  assert.match(swift, /func menuNeedsUpdate\(_ menu: NSMenu\) \{\s*guard menu\.identifier == Self\.projectNewWindowMenuIdentifier else \{ return \}/);

  // New Window duplicates the key window's validated route (or the primary's).
  const duplicate = between(
    'private func openNewWindowFromCurrentWorkspace(label: String)',
    '/// Create and show one independent NSWindow+WKWebView'
  );
  assert.match(duplicate, /NSApp\.keyWindow\.flatMap \{ workspaceWindows\[ObjectIdentifier\(\$0\)\] \}/);
  assert.match(duplicate, /let mainURL = webView\?\.url\.flatMap \{ isAllowedWorkspaceURL\(\$0\) \? \$0 : nil \}/);
  assert.match(duplicate, /let url = keyURL \?\? mainURL \?\? config\.workspaceURL/);
  assert.match(duplicate, /guard isAllowedWorkspaceURL\(url\) else \{ return \}/);
  assert.match(duplicate, /isAllowedWorkspaceURL\(url\)/);

  const canOpen = between('private var canOpenWorkspaceWindow: Bool', 'private func hasVisibleSecondaryWindow');
  assert.match(canOpen, /didFinishLaunching && !allowTermination && !isStopping && !pendingTermination/);
  assert.match(canOpen, /!alertIsVisible && phase == \.ready && hasLoadedWorkspace && config != nil/);
});

test('each opened window gets its own title, toolbar, size/frame restoration and WKWebView loaded with the selected loopback URL', () => {
  const openWindow = between('private func openWorkspaceWindow(', '/// Stable per-project frame-autosave slot');
  assert.match(openWindow, /guard canOpenWorkspaceWindow, isAllowedWorkspaceURL\(url\) else/);
  assert.match(openWindow, /makeWorkspaceSurface\(title: title, autosaveName: autosaveName, primary: false\)/);
  assert.match(openWindow, /workspaceWindows\[ObjectIdentifier\(surface\.window\)\] = surface/);
  assert.match(openWindow, /surface\.webView\.load\(URLRequest\(/);
  assert.match(openWindow, /cachePolicy: \.reloadIgnoringLocalCacheData/);
  assert.match(openWindow, /timeoutInterval: 30/);
  assert.match(openWindow, /surface\.window\.makeKeyAndOrderFront\(nil\)/);
  assert.match(openWindow, /activateApplication\(\)/);
  // No new lifecycle starts from a window action: the one host runtime serves it.
  assert.doesNotMatch(openWindow, /beginEnsure\(|startRuntime\(|runCLI\(|Process\(|URLSession|Timer\(/);

  const autosave = between('private func workspaceWindowAutosaveName(', 'private func windowNameKey(');
  assert.match(autosave, /"ShallControlCenterNativeHostWindow\.project\." \+/);
  assert.match(autosave, /windowNameKey\(workspaceId\) \+ "\." \+ windowNameKey\(projectId\)/);

  const key = between('private func windowNameKey(', '// MARK: - V6.4 D05 opt-in Launch at Login');
  assert.match(key, /for byte in value\.utf8/);
  assert.match(key, /String\(digest, radix: 16\)/);
  assert.match(key, /value\.prefix\(32\)/);
  assert.match(key, /allowed\.contains\(\$0\)/);

  // Shared default WebKit data store: every window sees the same signed-in
  // session, and each window still owns its own content view and toolbar.
  assert.match(factory, /configuration\.websiteDataStore = \.default\(\)/);
  assert.match(factory, /let content = NSView\(frame: NSRect\(x: 0, y: 0, width: 1280, height: 820\)\)/);
  assert.match(factory, /content\.addSubview\(webView\)/);
  assert.match(factory, /return WorkspaceWindow\(/);
  assert.match(factory, /isPrimary: primary/);
  assert.match(factory, /autosaveName: autosaveName/);
});

test('closing a secondary window removes only that surface; it never quits, stops the runtime or drives the primary lifecycle', () => {
  assert.match(closeWindow, /guard let closing = notification\.object as\? NSWindow else \{ return \}/);
  assert.match(
    closeWindow,
    /if closing === window \{\s*\n\s*HostLog\.shared\.write\("native window closed; close handler did not signal the runtime"\)\s*\n\s*return\s*\n\s*\}/
  );
  assert.match(closeWindow, /HostLog\.shared\.write\("secondary window closed; close handler did not signal the runtime"\)/);
  assert.match(closeWindow, /if let surface = workspaceWindows\[ObjectIdentifier\(closing\)\], !surface\.isPrimary \{/);
  assert.match(closeWindow, /workspaceWindows\.removeValue\(forKey: ObjectIdentifier\(closing\)\)/);
  assert.doesNotMatch(closeWindow, /beginStop|NSApp\.terminate|terminate\(nil\)|runCLI/);
  assert.match(swift, /func applicationShouldTerminateAfterLastWindowClosed\(_ sender: NSApplication\) -> Bool \{[\s\S]*?false\s*\}/);

  // App activation must not steal focus back to the main window when a
  // secondary project window is visible; with no secondary, the old path runs.
  const becomeActive = between('func applicationDidBecomeActive', 'func applicationShouldHandleReopen');
  assert.match(becomeActive, /if !hasVisibleSecondaryWindow\(\) \{\s*showMainWindow\(\)\s*\}/);
  assert.match(becomeActive, /refreshQuickChatContext\(\)/);
  assert.match(becomeActive, /beginEnsure\(reloadConfiguration: false\)/);
  const visible = between('private func hasVisibleSecondaryWindow()', 'private func reloadSecondaryWorkspaceWindows');
  assert.match(visible, /!surface\.isPrimary && surface\.window\.isVisible/);
  assert.match(swift, /func applicationShouldHandleReopen\(_ sender: NSApplication, hasVisibleWindows flag: Bool\) -> Bool[\s\S]*?showMainWindow\(\)/);

  // A secondary web view's load / failure / process termination never mutates
  // the primary phase, overlay or hasLoadedWorkspace state.
  const secondaryDidFinish = didFinish.indexOf('if webView !== self.webView {');
  const primaryLoaded = didFinish.indexOf('hasLoadedWorkspace = true');
  assert.ok(secondaryDidFinish > 0 && secondaryDidFinish < primaryLoaded, 'secondary didFinish branch precedes primary state');
  const secondaryDidFinishBody = didFinish.slice(secondaryDidFinish, didFinish.indexOf('return', secondaryDidFinish));
  assert.match(secondaryDidFinishBody, /refreshQuickChatContext\(\)/);
  assert.doesNotMatch(secondaryDidFinishBody, /phase = \.ready|hideOverlay\(\)|hasLoadedWorkspace = true/);

  assert.match(
    navigationFailure,
    /if webView !== self\.webView \{\s*HostLog\.shared\.write\("secondary workspace navigation failed; the primary window is unaffected"\)\s*return\s*\}/
  );
  const secondaryTerminate = contentTerminate.indexOf('if webView !== self.webView {');
  const primaryEnsureBranch = contentTerminate.indexOf('if phase == .ensuring {');
  assert.ok(secondaryTerminate > 0 && secondaryTerminate < primaryEnsureBranch, 'secondary process termination branch precedes primary ensure');
  const secondaryTerminateBody = contentTerminate.slice(secondaryTerminate, primaryEnsureBranch);
  assert.match(secondaryTerminateBody, /reloading the secondary workspace window/);
  assert.match(secondaryTerminateBody, /webView\.load\(URLRequest\(/);
  assert.doesNotMatch(secondaryTerminateBody, /beginEnsure|failEnsure/);

  // After a runtime restart the primary load path also reloads every
  // secondary window's own allow-listed route.
  assert.match(finishEnsure, /loadWorkspace\(\)\s*\n\s*reloadSecondaryWorkspaceWindows\(\)/);
  const reload = between('private func reloadSecondaryWorkspaceWindows()', '// MARK: Toolbar (one NSToolbar instance per workspace window)');
  assert.match(reload, /for surface in workspaceWindows\.values where !surface\.isPrimary/);
  assert.match(reload, /guard let url = surface\.webView\.url, isAllowedWorkspaceURL\(url\) else \{ continue \}/);
  assert.match(reload, /surface\.webView\.load\(URLRequest\(/);
  assert.equal((swift.match(/reloadSecondaryWorkspaceWindows\(\)/g) || []).length, 2, 'declared once, called once from finishEnsureReady');
});

test('the single host, single runtime server and single lifecycle machinery are unchanged by multi-window support', () => {
  assert.equal((swift.match(/WKWebView\(frame:/g) || []).length, 1);
  assert.equal((swift.match(/NSWindow\(\s*contentRect:/g) || []).length, 1);
  assert.equal((swift.match(/Process\(\)/g) || []).length, 1);
  assert.equal((swift.match(/run\.process\.run\(\)/g) || []).length, 1);
  assert.equal((swift.match(/\bTimer\(timeInterval:/g) || []).length, 1);
  assert.equal((swift.match(/\brunCLI\(/g) || []).length, 4, 'declared once plus start/stop/restart');
  assert.equal((swift.match(/runCLI\(arguments: arguments/g) || []).length, 3);
  assert.equal((swift.match(/NSStatusBar\.system\.statusItem\(/g) || []).length, 1);
  assert.equal((swift.match(/didSet \{ refreshMenuBarPresentation\(\) \}/g) || []).length, 7);
  assert.equal((swift.match(/"restart"/g) || []).length, 1);
  assert.equal((swift.match(/startRuntime\(token: token, config: config\)/g) || []).length, 1);

  // The new section is additive UI + routing only: no process, timer, URL
  // session, lifecycle call, JS bridge or extra window constructor.
  for (const forbidden of [
    /Process\(/,
    /\bTimer\(/,
    /runCLI\(/,
    /URLSession\(/,
    /beginEnsure\(/,
    /startRuntime\(/,
    /beginStop\(/,
    /NSApp\.terminate/,
    /evaluateJavaScript/,
    /loadHTMLString/,
    /WKScriptMessageHandler/,
    /WKUserContentController/,
    /NSWindow\(/,
    /WKWebView\(/,
  ]) {
    assert.doesNotMatch(multiWindow, forbidden, `multi-window section must not contain ${forbidden}`);
  }

  // One deliberate Quit/Stop path still owns the one runtime for all windows.
  assert.match(swift, /func applicationShouldTerminate\(_ sender: NSApplication\) -> NSApplication\.TerminateReply/);
  assert.match(swift, /if operationToken != nil \|\| activeCLI != nil \{\s*pendingTermination = true/);
  assert.match(swift, /withTitle: "Quit Shall Control Center",\s*action: #selector\(NSApplication\.terminate\(_:\)\),\s*keyEquivalent: "q"/);
  assert.match(swift, /withTitle: "Close Window",\s*action: #selector\(NSWindow\.performClose\(_:\)\),\s*keyEquivalent: "w"/);
  assert.match(swift, /NSApp\.windowsMenu = windowMenu/);
});

test('handoff records scope, compile/static evidence and honest live-verification limits', () => {
  assert.ok(existsSync(DOC_PATH), 'handoff document exists');
  assert.match(doc, /V6\.4 U05/i);
  assert.match(doc, /\*\*Status:\*\*/);
  assert.match(doc, /swarm\/v64-multiwindow/);
  assert.match(doc, /6ef8f91/);
  assert.match(doc, /packaging\/macos\/native\/ShallHost\.swift/);
  assert.match(doc, /apps\/local-runtime\/test\/v64-multiwindow\.test\.js/);
  assert.match(doc, /docs\/implementation\/workstreams\/v64-multiwindow\.md/);
  assert.match(doc, /Not modified/i);
  assert.match(doc, /STATIC_TESTED|BUILT/);
  assert.match(doc, /not live verified|no live UI|not live-verified/i);
  assert.match(doc, /Limits|limitation/i);
  assert.match(doc, /not merged|Not merged/i);
  assert.match(doc, /U05/);
  assert.match(doc, /--output/);
  assert.match(doc, /New Window/);
  assert.match(doc, /Open Project in New Window/);
});

// Optional Swift typecheck. The default Node suite stays portable; on macOS
// with Xcode Command Line Tools this actually validates the edited host.
function resolveSwiftc() {
  if (process.platform !== 'darwin') return null;
  if (existsSync('/usr/bin/swiftc')) {
    const probe = spawnSync('/usr/bin/swiftc', ['--version'], { encoding: 'utf8', timeout: 20_000 });
    if (probe.status === 0) return '/usr/bin/swiftc';
  }
  const found = spawnSync('xcrun', ['--find', 'swiftc'], { encoding: 'utf8', timeout: 20_000 });
  if (found.status === 0 && found.stdout.trim()) return found.stdout.trim();
  return null;
}

const swiftc = resolveSwiftc();

test(
  'ShallHost.swift typechecks with swiftc for macOS 13+ (source contract compile)',
  { skip: swiftc ? false : 'swiftc is not available (macOS Xcode Command Line Tools required)' },
  () => {
    const sdk = spawnSync('xcrun', ['--sdk', 'macosx', '--show-sdk-path'], { encoding: 'utf8', timeout: 20_000 });
    const arch = process.arch === 'x64' ? 'x86_64' : process.arch;
    const args = [
      '-typecheck',
      '-swift-version', '5',
      '-strict-concurrency=minimal',
      '-target', `${arch}-apple-macos13.0`,
      '-framework', 'AppKit',
      '-framework', 'WebKit',
    ];
    if (sdk.status === 0 && sdk.stdout.trim()) args.push('-sdk', sdk.stdout.trim());
    args.push(SWIFT_PATH);
    const result = spawnSync(swiftc, args, {
      encoding: 'utf8',
      timeout: 300_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    assert.equal(result.status, 0, result.stderr || result.stdout || 'swiftc typecheck failed');
  }
);
