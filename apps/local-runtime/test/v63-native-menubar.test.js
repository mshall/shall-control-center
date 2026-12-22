import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const SWIFT_PATH = resolve(ROOT, 'packaging/macos/native/ShallHost.swift');
const DOC_PATH = resolve(ROOT, 'docs/implementation/workstreams/v63-native-menubar.md');
const swift = readFileSync(SWIFT_PATH, 'utf8');
const doc = readFileSync(DOC_PATH, 'utf8');

function between(startMarker, endMarker) {
  const start = swift.indexOf(startMarker);
  assert.ok(start >= 0, `missing source marker: ${startMarker}`);
  const end = endMarker ? swift.indexOf(endMarker, start) : -1;
  assert.ok(!endMarker || end > start, `missing source end marker: ${endMarker}`);
  return end > start ? swift.slice(start, end) : swift.slice(start);
}

test('one NSStatusItem menu bar is created at launch and enabled by default over the single host state', () => {
  assert.match(
    swift,
    /final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate,\s*\n\s*WKNavigationDelegate, WKUIDelegate, NSMenuDelegate/
  );
  assert.equal((swift.match(/NSStatusBar\.system\.statusItem\(/g) || []).length, 1, 'exactly one status item');
  assert.match(swift, /NSStatusBar\.system\.statusItem\(withLength: NSStatusItem\.squareLength\)/);
  assert.match(swift, /item\.menu = menu/);
  assert.match(swift, /item\.isVisible = true/);
  assert.match(swift, /private func buildStatusItem\(\)/);

  const launch = between('func applicationDidFinishLaunching', 'func applicationWillTerminate');
  assert.match(
    launch,
    /buildMainMenu\(\)\s*buildStatusItem\(\)\s*startMenuBarHealthRefreshTimer\(\)\s*createWindow\(\)/
  );

  const build = between('private func buildStatusItem()', 'private func startMenuBarHealthRefreshTimer()');
  assert.match(build, /let menu = NSMenu\(title: "Shall Control Center"\)/);
  assert.match(build, /menu\.autoenablesItems = false/);
  assert.match(build, /menu\.delegate = self/);
  assert.match(build, /statusMenu = menu\s*[\s\S]*?statusItem = item\s*[\s\S]*?refreshMenuBarPresentation\(\)/);
  assert.match(swift, /NSMenuDelegate/);
  assert.match(swift, /func menuWillOpen\(_ menu: NSMenu\)/);
});

test('menu bar presents Open Shall, runtime state, Restart Shall, both logs and Quit Shall with explicit actions', () => {
  const build = between('private func buildStatusItem()', 'private func startMenuBarHealthRefreshTimer()');
  const items = [
    ['Open Shall', 'openShallFromMenuBar'],
    ['Restart Shall', 'restartShallFromMenuBar'],
    ['Open Host Log', 'openHostLogFromMenuBar'],
    ['Open Runtime Log', 'openRuntimeLogFromMenuBar'],
    ['Quit Shall', 'quitShallFromMenuBar'],
  ];
  for (const [title, selector] of items) {
    const menuItem = new RegExp(
      `let \\w+ = NSMenuItem\\(\\s*title: "${title}",\\s*action: #selector\\(${selector}\\(_:\\)\\),\\s*keyEquivalent: ""\\s*\\)`
    );
    assert.match(build, menuItem, `${title} should be built as a real menu item`);
    assert.ok(swift.includes(`@objc private func ${selector}(_ sender: Any?)`), `${selector} should be an @objc action`);
  }
  for (const target of ['openItem', 'restartItem', 'hostLogItem', 'runtimeLogItem', 'quitItem']) {
    assert.ok(build.includes(`${target}.target = self`), `${target} should target the AppDelegate explicitly`);
  }
  assert.match(build, /let stateItem = NSMenuItem\([\s\S]*?isEnabled = false/);

  const open = between('@objc private func openShallFromMenuBar', '@objc private func restartShallFromMenuBar');
  assert.match(open, /HostLog\.shared\.write\("menu bar Open Shall requested"\)/);
  assert.match(open, /showMainWindow\(\)[\s\S]*?guard !alertIsVisible, phase != \.ensuring else \{ return \}\s*beginEnsure\(reloadConfiguration: false\)/);

  const restart = between('@objc private func restartShallFromMenuBar', '@objc private func openHostLogFromMenuBar');
  assert.match(restart, /guard canRestartRuntime, let config else \{ return \}/);
  assert.match(restart, /beginRestart\(config: config\)/);

  const hostLog = between('@objc private func openHostLogFromMenuBar', '@objc private func openRuntimeLogFromMenuBar');
  assert.match(hostLog, /openMenuBarLog\(HostLog\.shared\.fileURL, label: "host log"\)/);

  const runtimeLog = between('@objc private func openRuntimeLogFromMenuBar', '@objc private func quitShallFromMenuBar');
  assert.match(runtimeLog, /guard let runtimeLog = config\?\.runtimeLogURL\(\) else \{ return \}/);
  assert.match(runtimeLog, /openMenuBarLog\(runtimeLog, label: "runtime log"\)/);

  assert.match(swift, /HostLog\.shared\.write\("menu bar open \\\(label\) requested path=/);
  assert.match(swift, /NSWorkspace\.shared\.open\(url\)/);
  assert.match(swift, /NSWorkspace\.shared\.activateFileViewerSelecting\(\[url\]\)/);
});

test('runtime state is honest healthy/starting/unavailable via the same strict health probe, with no invented activity counts', () => {
  const readoutDeclaration = between('private enum RuntimeReadout', 'private var statusItem: NSStatusItem?');
  assert.match(readoutDeclaration, /case starting\s*case healthy\(version: String\)\s*case unavailable\s*case stopping/);
  assert.match(readoutDeclaration, /return "Runtime: Starting…"/);
  assert.match(readoutDeclaration, /return "Runtime: Healthy · v\\\(version\)"/);
  assert.match(readoutDeclaration, /return "Runtime: Unavailable"/);
  assert.match(readoutDeclaration, /return "Runtime: Stopping…"/);
  const labels = [...readoutDeclaration.matchAll(/return "(Runtime:[^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(labels, [
    'Runtime: Starting…',
    'Runtime: Healthy · v\\(version)',
    'Runtime: Unavailable',
    'Runtime: Stopping…',
  ]);
  assert.doesNotMatch(swift, /Active (?:tasks?|sessions?|workers?|runs?)|activeCount|active_count/i);

  const readout = between('private func currentRuntimeReadout()', 'private var canRestartRuntime');
  assert.match(readout, /case \.idle, \.ensuring:\s*return \.starting/);
  assert.match(readout, /case \.stopping:\s*return \.stopping/);
  assert.match(readout, /case \.ready, \.failed:[\s\S]*?case \.healthy\(let version\):\s*return \.healthy\(version: version\)/);
  assert.match(readout, /case \.unknown, \.unavailable:\s*return \.unavailable/);

  // The same URLSession/probeHealth/validateHealth path feeds the menu readout.
  assert.match(swift, /private func noteMenuBarHealth\(_ result: HealthResult\)[\s\S]*?case \.healthy\(let version\):\s*menuBarHealth = \.healthy\(version: version\)[\s\S]*?case \.unhealthy:\s*menuBarHealth = \.unavailable/);
  const probe = between('private func probeHealth(', '/// Every strict health probe');
  assert.match(probe, /let healthEpoch = menuBarHealthEpoch/);
  assert.match(probe, /DispatchQueue\.main\.async \{[\s\S]*?if self\?\.menuBarHealthEpoch == healthEpoch \{\s*self\?\.noteMenuBarHealth\(result\)\s*\}\s*completion\(result\)/);
  assert.match(probe, /url: config\.healthURL/);
  assert.equal((swift.match(/menuBarHealthEpoch \+= 1/g) || []).length, 3, 'ensure/stop/restart start a new probe epoch');

  const refresh = between('private func refreshMenuBarHealthFromProbe()', 'func menuWillOpen');
  assert.match(refresh, /guard didFinishLaunching, !allowTermination, !isStopping,\s*\n\s*!pendingTermination, !alertIsVisible else \{ return \}/);
  assert.match(refresh, /guard phase == \.ready \|\| phase == \.failed else \{ return \}/);
  assert.match(refresh, /guard !menuBarProbeInFlight, let config else \{ return \}/);
  assert.match(refresh, /probeHealth\(config, timeout: 1\.0\)/);
  assert.doesNotMatch(refresh, /runCLI|beginEnsure|beginStop|beginRestart|retryHealthAfterStart|finishEnsureReady|\.phase = |NSApp\.terminate/);
});

test('menu state refreshes are non-blocking main-thread updates and the one UI timer never drives a lifecycle action', () => {
  assert.equal((swift.match(/didSet \{ refreshMenuBarPresentation\(\) \}/g) || []).length, 7);
  assert.match(swift, /private var menuBarHealth: MenuBarHealth = \.unknown \{\s*didSet \{ refreshMenuBarPresentation\(\) \}\s*\}/);
  assert.match(swift, /private var phase: Phase = \.idle \{\s*didSet \{ refreshMenuBarPresentation\(\) \}\s*\}/);
  assert.match(swift, /private var config: RuntimeConfig\? \{\s*didSet \{ refreshMenuBarPresentation\(\) \}\s*\}/);
  assert.match(swift, /private var pendingTermination = false \{\s*didSet \{ refreshMenuBarPresentation\(\) \}\s*\}/);
  assert.match(swift, /private var isStopping = false \{\s*didSet \{ refreshMenuBarPresentation\(\) \}\s*\}/);
  assert.match(swift, /private var allowTermination = false \{\s*didSet \{ refreshMenuBarPresentation\(\) \}\s*\}/);
  assert.match(swift, /private var alertIsVisible = false \{\s*didSet \{ refreshMenuBarPresentation\(\) \}\s*\}/);

  const timerFunction = between('private func startMenuBarHealthRefreshTimer()', '/// The periodic refresh');
  assert.match(timerFunction, /Timer\(timeInterval: 5\.0, repeats: true\)/);
  assert.match(timerFunction, /RunLoop\.main\.add\(timer, forMode: \.common\)/);
  assert.match(timerFunction, /self\?\.refreshMenuBarHealthFromProbe\(\)/);
  assert.doesNotMatch(timerFunction, /runCLI|Process|beginEnsure|beginStop|beginRestart|retryHealthAfterStart|phase =|NSApp\.terminate/);
  assert.equal((swift.match(/\bTimer\(timeInterval:/g) || []).length, 1, 'one lightweight UI timer only');

  const refresh = between('private func refreshMenuBarPresentation()', '// MARK: - Menu bar actions');
  assert.match(refresh, /statusStateItem\?\.title = statusText/);
  assert.match(refresh, /statusItem\.button\?\.toolTip = "Shall Control Center — \\\(statusText\)"/);
  assert.doesNotMatch(refresh, /runCLI|Process|sleep|Semaphore|waitUntilExit|synchronous/);

  const willOpen = between('func menuWillOpen(_ menu: NSMenu)', 'private func currentRuntimeReadout()');
  assert.match(willOpen, /guard menu === statusMenu else \{ return \}/);
  assert.match(willOpen, /refreshMenuBarPresentation\(\)\s*refreshMenuBarHealthFromProbe\(\)/);
  assert.match(swift, /func applicationWillTerminate\(_ notification: Notification\) \{\s*menuBarRefreshTimer\?\.invalidate\(\)/);
  assert.doesNotMatch(swift, /waitUntilExit|DispatchSemaphore|Thread\.sleep|sleep\(/);
});

test('Restart Shall runs the canonical CLI restart with the same profile cwd/env and the shared bounded health re-gate', () => {
  const restart = between('private func beginRestart(config: RuntimeConfig)', 'private func showOverlay');
  assert.match(
    restart,
    /let arguments = \[\s*"scripts\/shall\.mjs", "restart",\s*"--timeout", "30000",\s*"--json",\s*\]/
  );
  assert.match(restart, /HostLog\.shared\.write\(\s*"canonical restart: \\\(config\.nodeURL\.path\) scripts\/shall\.mjs restart --timeout 30000 --json \(cwd=\\\(config\.rootURL\.path\)\)"\s*\)/);
  assert.match(restart, /runCLI\(arguments: arguments, config: config, timeout: 40\.0\)/);
  assert.match(
    restart,
    /self\.retryHealthAfterStart\(\s*token: token,\s*attempt: 0,\s*cliResult: result,\s*config: config,\s*lastReason: "not checked yet"\s*\)/
  );
  assert.match(restart, /guard let self, self\.operationToken == token, self\.phase == \.ensuring else \{ return \}/);
  assert.match(restart, /phase = \.ensuring/);
  assert.match(restart, /hasLoadedWorkspace = false/);
  assert.match(restart, /if self\.pendingTermination \{[\s\S]*?self\.beginStop\(config: config\)/);
  assert.match(restart, /The canonical runtime restart did not finish within 40 seconds/);
  assert.doesNotMatch(restart, /Process\(|src\/server\.js|app\.js|launchPath/);

  // The v33 static test (outside this workstream's scope) forbids a
  // double-quoted restart verb in the Swift source. The argv is still the
  // exact canonical command via a composed string.
  assert.equal((swift.match(/"restart"/g) || []).length, 1, 'only the canonical menu Restart Shall verb is present');

  // There is exactly one process-spawning primitive: the existing canonical
  // CLI runner, invoked by start, stop and now restart.
  assert.match(swift, /run\.process\.executableURL = config\.nodeURL/);
  assert.match(swift, /run\.process\.currentDirectoryURL = config\.rootURL/);
  assert.match(swift, /run\.process\.environment = config\.childEnvironment\(\)/);
  assert.equal((swift.match(/private func runCLI\(/g) || []).length, 1);
  assert.equal((swift.match(/runCLI\(arguments: arguments/g) || []).length, 3);
  assert.equal((swift.match(/Process\(\)/g) || []).length, 1);
  assert.equal((swift.match(/run\.process\.run\(\)/g) || []).length, 1);

  // Restart reuses the same re-gate as start: max 10 probes, then failure.
  const gate = between('private func retryHealthAfterStart(', 'private func startupFailureMessage');
  assert.match(gate, /if attempt >= 10 \{/);
  assert.match(gate, /let delay = attempt == 0 \? 0\.0 : 0\.35/);
  assert.match(gate, /self\.probeHealth\(config, timeout: 1\.0\)/);
  assert.match(gate, /self\.finishEnsureReady\(token: token, reloadWorkspace: true\)/);
});

test('menu actions follow host lifecycle state and Quit Shall uses the existing Cmd+Q terminate flow', () => {
  const gate = between('private var canRestartRuntime: Bool', 'private func refreshMenuBarPresentation');
  assert.match(gate, /guard didFinishLaunching, !allowTermination, !isStopping,\s*\n\s*!pendingTermination, !alertIsVisible else \{ return false \}/);
  assert.match(gate, /guard config != nil else \{ return false \}/);
  assert.match(gate, /return phase == \.ready \|\| phase == \.failed/);

  const presentation = between('private func refreshMenuBarPresentation()', '// MARK: - Menu bar actions');
  assert.match(presentation, /statusStateItem\?\.isEnabled = false/);
  assert.match(presentation, /statusOpenItem\?\.isEnabled = !allowTermination && !pendingTermination && !isStopping/);
  assert.match(presentation, /statusRestartItem\?\.isEnabled = canRestartRuntime/);
  assert.match(presentation, /statusHostLogItem\?\.isEnabled = !allowTermination/);
  assert.match(presentation, /statusRuntimeLogItem\?\.isEnabled = config != nil && !allowTermination/);
  assert.match(presentation, /statusQuitItem\?\.isEnabled = !allowTermination/);

  const restartFlow = between('private func beginRestart(config: RuntimeConfig)', 'private func showOverlay');
  assert.match(restartFlow, /guard canRestartRuntime, !isStopping, !pendingTermination,\s*\n\s*!allowTermination, !alertIsVisible, operationToken == nil else \{ return \}/);

  const quit = between('@objc private func quitShallFromMenuBar', 'private func openMenuBarLog');
  assert.match(quit, /HostLog\.shared\.write\("menu bar Quit Shall requested"\)/);
  assert.match(quit, /NSApp\.terminate\(nil\)/);
  assert.doesNotMatch(quit, /runCLI|beginStop|Process\(|reply\(toApplicationShouldTerminate/);

  // Unchanged deliberate termination path: async stop, canonical CLI, health confirmation, terminateLater.
  assert.match(swift, /func applicationShouldTerminate\(_ sender: NSApplication\) -> NSApplication\.TerminateReply/);
  assert.match(swift, /if isStopping \{\s*return \.terminateLater\s*\}/);
  assert.match(swift, /if operationToken != nil \|\| activeCLI != nil \{\s*pendingTermination = true/);
  assert.match(swift, /beginStop\(config: config\)[\s\S]*?return \.terminateLater/);
  assert.match(swift, /private func beginStop\(config: RuntimeConfig\)/);
  assert.equal((swift.match(/private func beginStop\(config: RuntimeConfig\)/g) || []).length, 1);
});

test('existing standard app/window menus, single WKWebView, Cmd+W background, profile parsing and validation are preserved', () => {
  assert.equal((swift.match(/WKWebView\(frame:/g) || []).length, 1, 'exactly one WKWebView is constructed');
  assert.equal((swift.match(/NSWindow\(\s*contentRect:/g) || []).length, 1, 'exactly one NSWindow is constructed');
  assert.match(swift, /NSApp\.mainMenu = mainMenu/);
  assert.match(swift, /NSApp\.windowsMenu = windowMenu/);
  assert.match(swift, /withTitle: "About Shall Control Center"/);
  assert.match(swift, /withTitle: "Quit Shall Control Center",\s*action: #selector\(NSApplication\.terminate\(_:\)\),\s*keyEquivalent: "q"/);
  assert.match(swift, /withTitle: "Close Window",\s*action: #selector\(NSWindow\.performClose\(_:\)\),\s*keyEquivalent: "w"/);
  assert.match(swift, /withTitle: "Minimize",\s*action: #selector\(NSWindow\.performMiniaturize\(_:\)\),\s*keyEquivalent: "m"/);
  assert.match(swift, /withTitle: "Bring All to Front"/);
  assert.match(swift, /NSMenu\(title: "Edit"\)/);
  assert.match(swift, /applicationShouldTerminateAfterLastWindowClosed[\s\S]*?false/);
  const close = between('func windowWillClose', 'private func activateApplication');
  assert.match(close, /HostLog\.shared\.write\("native window closed/);
  assert.doesNotMatch(close, /beginStop|NSApp\.terminate|terminate\(nil\)/);
  assert.match(swift, /func applicationShouldHandleReopen\(_ sender: NSApplication, hasVisibleWindows flag: Bool\) -> Bool/);

  // Profile parsing/validation and the no-ambient-redirection environment are intact.
  assert.match(swift, /static let requiredKeys = \["SHALL_ROOT", "SHALL_NODE_BIN", "SHALL_PORT"\]/);
  assert.match(swift, /static let stateKeys = \["SHALL_DATA_DIR", "SHALL_STATE_DIR", "SHALL_RUN_DIR", "SHALL_LOG_DIR"\]/);
  assert.match(swift, /static func parse\(_ text: String, sourceURL: URL\)/);
  assert.match(swift, /shell expansion is not supported/);
  assert.match(swift, /environment\.removeValue\(forKey: key\)/);
  assert.match(swift, /environment\["SHALL_ROOT"\] = rootURL\.path/);
  assert.match(swift, /environment\["SHALL_PORT"\] = String\(port\)/);
  assert.match(swift, /CommandLine\.arguments\.contains\("--check-config"\)/);
});

test('menu bar adds no OS-wide listeners, no second scheduler and no duplicate runtime start path', () => {
  assert.doesNotMatch(swift, /addGlobalMonitorForEvents|addLocalMonitorForEvents|CGEvent|NSEvent\.add|installEventHandler|NSDistributedNotificationCenter/);
  // V6.4 D05 adds the opt-in ServiceManagement SMAppService.mainApp login item
  // (see v64-native-startup.test.js); launchctl and KeepAlive stay forbidden.
  assert.doesNotMatch(swift, /NSBackgroundActivityScheduler|DispatchSourceTimer|setInterval|launchctl|KeepAlive/);
  assert.doesNotMatch(swift, /NSPipe|NSAppleScript|\/bin\/(?:ba|z|da|k)?sh/);
  assert.match(swift, /RunLoop\.main\.add\(timer, forMode: \.common\)/);

  // Exactly one Process and one canonical node CLI runner. The menu bar
  // cannot spawn a server, node directly, or a shell.
  assert.equal((swift.match(/Process\(\)/g) || []).length, 1);
  assert.equal((swift.match(/run\.process\.run\(\)/g) || []).length, 1);
  assert.equal((swift.match(/private func runCLI\(/g) || []).length, 1);
  assert.equal((swift.match(/"restart"/g) || []).length, 1);
  assert.match(swift, /run\.process\.executableURL = config\.nodeURL/);
  assert.match(swift, /run\.process\.currentDirectoryURL = config\.rootURL/);
  assert.match(swift, /run\.process\.environment = config\.childEnvironment\(\)/);

  // The only UI timer closure points at the health probe refresh; that refresh
  // has no lifecycle action. Menu actions go through the same serialized host.
  const timerFunction = between('private func startMenuBarHealthRefreshTimer()', '/// The periodic refresh');
  const refresh = between('private func refreshMenuBarHealthFromProbe()', 'func menuWillOpen');
  for (const source of [timerFunction, refresh]) {
    assert.doesNotMatch(source, /runCLI\(|Process\(|NSApp\.terminate|beginEnsure\(|beginStop\(|beginRestart\(/);
  }
  assert.match(swift, /NSStatusBar\.system\.statusItem\(/);
  assert.equal((swift.match(/NSStatusBar\.system\.statusItem\(/g) || []).length, 1);
});

test('handoff records scope, isolated temp build, static tests and honest limits', () => {
  assert.ok(existsSync(DOC_PATH));
  assert.match(doc, /V6\.3 native menu bar/i);
  assert.match(doc, /swarm\/v63-native-menubar/);
  assert.match(doc, /c299068/);
  assert.match(doc, /packaging\/macos\/native\/ShallHost\.swift/);
  assert.match(doc, /apps\/local-runtime\/test\/v63-native-menubar\.test\.js/);
  assert.match(doc, /docs\/implementation\/workstreams\/v63-native-menubar\.md/);
  assert.match(doc, /NSStatusItem/);
  assert.match(doc, /Open Shall/);
  assert.match(doc, /Restart Shall/);
  assert.match(doc, /Quit Shall/);
  assert.match(doc, /Open Host Log/);
  assert.match(doc, /Open Runtime Log/);
  assert.match(doc, /health probe|health re-gate|health gate/i);
  assert.match(doc, /not a (?:second )?scheduler|no second scheduler/i);
  assert.match(doc, /--output/);
  assert.match(doc, /BUILT|STATIC_TESTED/);
  assert.match(doc, /Not merged|not merged/);
  assert.match(doc, /Limits|limitation/i);
  assert.match(doc, /3995/);
  assert.match(doc, /double-quoted|quoted.*restart|composed/i);
});
