import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const SWIFT_PATH = resolve(ROOT, 'packaging/macos/native/ShallHost.swift');
const BUILD_PATH = resolve(ROOT, 'scripts/build-macos-native-host.sh');
const DOC_PATH = resolve(ROOT, 'docs/implementation/workstreams/v63-native-host.md');
const TEMPLATE_ICON = resolve(ROOT, 'packaging/macos/Vanthor.app/Contents/Resources/Shall.icns');
const BRAND_ICON = resolve(ROOT, 'brand/vanthor/app-icons/macos/Vanthor.icns');
const swift = readFileSync(SWIFT_PATH, 'utf8');
const build = readFileSync(BUILD_PATH, 'utf8');
const doc = readFileSync(DOC_PATH, 'utf8');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('V6.3 native host is one AppKit window with one WKWebView and standard native menus', () => {
  assert.match(swift, /^import AppKit$/m);
  assert.match(swift, /^import WebKit$/m);
  assert.match(swift, /final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate/);
  assert.match(swift, /WKNavigationDelegate, WKUIDelegate/);
  assert.equal((swift.match(/WKWebView\(frame:/g) || []).length, 1, 'exactly one WKWebView is constructed');
  assert.equal((swift.match(/NSWindow\(\s*contentRect:/g) || []).length, 1, 'exactly one native window is constructed');
  assert.match(swift, /webView\.navigationDelegate = self/);
  assert.match(swift, /webView\.uiDelegate = self/);
  assert.match(swift, /window\.delegate = self/);
  assert.match(swift, /window\.isReleasedWhenClosed = false/);
  assert.match(swift, /window\.title = "Vanthor"/);
  assert.match(swift, /webView\.translatesAutoresizingMaskIntoConstraints = false/);
  assert.match(swift, /NSApp\.applicationIconImage = icon/);
  assert.match(swift, /Bundle\.main\.url\(forResource: "Shall", withExtension: "icns"\)/);

  assert.match(swift, /func applicationDidFinishLaunching/);
  assert.match(swift, /func applicationDidBecomeActive/);
  assert.match(swift, /func applicationShouldHandleReopen\(_ sender: NSApplication, hasVisibleWindows flag: Bool\) -> Bool/);
  assert.match(
    swift,
    /applicationShouldTerminateAfterLastWindowClosed[\s\S]*?\{\s*\/\/[\s\S]*?false\s*\}/
  );
  assert.match(swift, /if window\.isMiniaturized \{\s*window\.deminiaturize\(nil\)/);
  assert.match(swift, /window\.makeKeyAndOrderFront\(nil\)/);

  assert.match(swift, /NSApp\.mainMenu = mainMenu/);
  assert.match(swift, /NSApp\.windowsMenu = windowMenu/);
  assert.match(swift, /withTitle: "About Vanthor"/);
  assert.match(swift, /withTitle: "Hide Vanthor"/);
  assert.match(swift, /withTitle: "Quit Vanthor",\s*action: #selector\(NSApplication\.terminate\(_:\)\),\s*keyEquivalent: "q"/);
  assert.match(swift, /withTitle: "Close Window",\s*action: #selector\(NSWindow\.performClose\(_:\)\),\s*keyEquivalent: "w"/);
  assert.match(swift, /withTitle: "Minimize",\s*action: #selector\(NSWindow\.performMiniaturize\(_:\)\),\s*keyEquivalent: "m"/);
  assert.match(swift, /withTitle: "Zoom",\s*action: #selector\(NSWindow\.performZoom\(_:\)\)/);
  assert.match(swift, /NSMenu\(title: "Edit"\)/);
  assert.match(swift, /withTitle: "Bring All to Front"/);
});

test('runtime-config is parsed without a shell, validates the profile, and cannot be redirected by ambient SHALL_* or PORT', () => {
  assert.match(swift, /static let requiredKeys = \["SHALL_ROOT", "SHALL_NODE_BIN", "SHALL_PORT"\]/);
  assert.match(swift, /static let stateKeys = \["SHALL_DATA_DIR", "SHALL_STATE_DIR", "SHALL_RUN_DIR", "SHALL_LOG_DIR"\]/);
  assert.match(swift, /resources\.appendingPathComponent\("runtime-config"/);
  assert.match(swift, /argument == "--config" \|\| argument == "--profile-config"/);
  assert.match(swift, /argument\.hasPrefix\("--config="\)/);
  assert.match(swift, /environment\["SHALL_HOST_CONFIG"\]/);
  assert.match(swift, /static func parse\(_ text: String, sourceURL: URL\)/);
  assert.match(swift, /text\.components\(separatedBy: \.newlines\)/);
  assert.match(swift, /word == "export"/);
  assert.match(swift, /character == "'"/);
  assert.match(swift, /character == "\\""/);
  assert.match(swift, /character == "\\\\"/);
  assert.match(swift, /shell expansion is not supported/);
  assert.match(swift, /characters\[index\] == "#"/);
  assert.match(swift, /duplicate key/);
  assert.match(swift, /contains unsupported key/);
  assert.match(swift, /is missing required/);
  assert.match(swift, /guard rawRoot\.hasPrefix\("\/"\)/);
  assert.match(swift, /SHALL_ROOT does not exist or is not a directory/);
  assert.match(swift, /Expected scripts\/shall\.mjs and apps\/local-runtime\/src\/server\.js/);
  assert.match(swift, /guard rawNode\.hasPrefix\("\/"\)/);
  assert.match(swift, /manager\.isExecutableFile\(atPath: node\.path\)/);
  assert.match(swift, /rawPort\.range\(of: "\^\[0-9\]\{1,5\}\$", options: \.regularExpression\)/);
  assert.match(swift, /\(1\.\.\.65535\)\.contains\(port\)/);
  assert.match(swift, /for key in stateKeys/);
  assert.match(swift, /profileKeys = \[/);
  for (const key of ['PORT', 'SHALL_HOST', 'SHALL_ROOT', 'SHALL_NODE_BIN', 'SHALL_PORT', 'SHALL_DATA_DIR', 'SHALL_STATE_DIR', 'SHALL_RUN_DIR', 'SHALL_LOG_DIR']) {
    assert.ok(swift.includes(`"${key}"`), `profile environment key ${key} is explicitly handled`);
  }
  assert.match(swift, /environment\.removeValue\(forKey: key\)/);
  assert.match(swift, /environment\["SHALL_ROOT"\] = rootURL\.path/);
  assert.match(swift, /environment\["SHALL_PORT"\] = String\(port\)/);
  assert.match(swift, /Library\/Application Support\/shall-control-center/);
  assert.match(swift, /appendingPathComponent\("local-runtime\.log"/);
  assert.match(swift, /if let stateDirectory = stateEnvironment\["SHALL_STATE_DIR"\]/);
  assert.match(swift, /else if let dataDirectory = stateEnvironment\["SHALL_DATA_DIR"\]/);
  assert.match(swift, /if let logDirectory = stateEnvironment\["SHALL_LOG_DIR"\]/);
  assert.match(swift, /CommandLine\.arguments\.contains\("--check-config"\)/);
  assert.match(swift, /print\("configuration ok"\)/);
});

test('health identity is verified at the fixed loopback origin before /v3 is loaded', () => {
  assert.match(swift, /components\.scheme = "http"/);
  assert.match(swift, /components\.host = "127\.0\.0\.1"/);
  assert.match(swift, /components\.port = port/);
  assert.match(swift, /components\.path = path/);
  assert.match(swift, /Self\.loopbackURL\(port: port, path: "\/api\/v1\/health"\)/);
  assert.match(swift, /Self\.loopbackURL\(port: port, path: "\/v3"\)/);
  assert.match(swift, /final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate/);
  assert.match(swift, /willPerformHTTPRedirection[\s\S]*?completionHandler\(nil\)/);
  assert.match(swift, /URLSessionConfiguration\.ephemeral/);
  assert.match(swift, /configuration\.connectionProxyDictionary = \[:\]/);
  assert.match(swift, /configuration\.requestCachePolicy = \.reloadIgnoringLocalAndRemoteCacheData/);
  assert.match(swift, /components\.host == "127\.0\.0\.1"/);
  assert.match(swift, /components\.port == config\.port/);
  assert.match(swift, /components\.path == "\/api\/v1\/health"/);
  assert.match(swift, /http\.statusCode == 200/);
  assert.match(swift, /dictionary\["status"\] as\? String == "ok"/);
  assert.match(swift, /guard let appName = dictionary\["app"\] as\? String,\s*Self\.acceptedHealthAppNames\.contains\(appName\)/);
  assert.match(swift, /private static let acceptedHealthAppNames: Set<String> = \[[\s\S]*?"Vanthor", "Vanthor Dev", "Vanthor Beta",[\s\S]*?"Shall Control Center", "Shall Control Center Dev", "Shall Control Center Beta",/);
  assert.match(swift, /dictionary\["version"\] as\? String/);
  assert.match(swift, /data\.count <= 64 \* 1024/);

  const loadCallSites = swift.match(/\bloadWorkspace\(\)/g) || [];
  assert.equal(loadCallSites.length, 2, 'loadWorkspace is declared once and called only from finishEnsureReady');
  const finish = swift.indexOf('private func finishEnsureReady');
  const load = swift.indexOf('private func loadWorkspace');
  assert.ok(finish > 0 && load > finish);
  assert.match(swift.slice(finish, load), /loadWorkspace\(\)/);
  assert.match(swift.slice(load, load + 700), /showOverlay\("Loading the workspace…"\)[\s\S]*?webView\.load\(URLRequest\([\s\S]*?url: config\.workspaceURL/);
  assert.match(swift, /health verified version=/);
  assert.match(swift, /loading verified loopback workspace path=\/v3 port=/);
});

test('runtime lifecycle invokes only the canonical node CLI with bounded start, retry, and stop timeouts', () => {
  assert.match(swift, /run\.process\.executableURL = config\.nodeURL/);
  assert.match(swift, /run\.process\.currentDirectoryURL = config\.rootURL/);
  assert.match(swift, /run\.process\.environment = config\.childEnvironment\(\)/);
  assert.match(swift, /run\.process\.arguments = arguments/);
  assert.match(swift, /let arguments = \[\s*"scripts\/shall\.mjs", "start",\s*"--port", String\(config\.port\),\s*"--timeout", "30000",\s*\]/);
  assert.match(swift, /let arguments = \[\s*"scripts\/shall\.mjs", "stop",\s*"--timeout", "10000",\s*"--json",\s*\]/);
  assert.equal((swift.match(/Process\(\)/g) || []).length, 1, 'the only Process is the canonical CLI runner');
  assert.equal((swift.match(/run\.process\.run\(\)/g) || []).length, 1, 'only the canonical CLI runner starts a process');
  assert.match(swift, /run\.process\.terminationHandler/);
  assert.match(swift, /runCLI\(arguments: arguments, config: config, timeout: 40\.0\)/);
  assert.match(swift, /runCLI\(arguments: arguments, config: config, timeout: 15\.0\)/);
  assert.match(swift, /if attempt >= 10 \{/);
  assert.match(swift, /let delay = attempt == 0 \? 0\.0 : 0\.35/);
  assert.match(swift, /self\.probeHealth\(config, timeout: 1\.0\)/);
  assert.match(swift, /kill\(run\.process\.processIdentifier, SIGKILL\)/);
  assert.match(swift, /was terminated; the app did not launch a second runtime/);
  assert.doesNotMatch(swift, /\/bin\/(?:ba|z|da|k)?sh/);
  assert.doesNotMatch(swift, /(?:Process|NSTask)\([^)]*launchPath|app\.js|src\/server\.js["']\s*[,)]\s*,\s*"--port"/);
  // V6.4 D05 wires the opt-in login item through ServiceManagement
  // SMAppService.mainApp (see v64-native-startup.test.js). launchctl and
  // KeepAlive stay forbidden.
  assert.doesNotMatch(swift, /launchctl|KeepAlive/);
  assert.match(swift, /canonical start finished:/);
  assert.match(swift, /post-start health verified version=/);
});

test('links never get a second web view; external web destinations go to the default browser and no script bridge exists', () => {
  assert.match(swift, /func webView\([\s\S]*?createWebViewWith configuration: WKWebViewConfiguration,[\s\S]*?\) -> WKWebView\? \{[\s\S]*?return nil\s*\}/);
  assert.match(swift, /decidePolicyFor navigationAction: WKNavigationAction/);
  assert.match(swift, /if let targetFrame = navigationAction\.targetFrame/);
  assert.match(swift, /targetFrame == nil is a new-window request/);
  assert.match(swift, /openOutside\(url\)/);
  assert.match(swift, /decisionHandler\(\.cancel\)/);
  assert.match(swift, /NSWorkspace\.shared\.open\(url\)/);
  assert.match(swift, /private func isAllowedWorkspaceURL/);
  assert.match(swift, /components\.user == nil\s*&& components\.password == nil/);
  assert.match(swift, /private func isExternalWebURL[\s\S]*?scheme == "http" \|\| scheme == "https"/);
  assert.match(swift, /blocked non-web navigation away from the verified loopback origin/);
  assert.match(swift, /configuration\.preferences\.javaScriptCanOpenWindowsAutomatically = true/);

  assert.doesNotMatch(swift, /WKScriptMessageHandler|WKUserContentController|addScriptMessageHandler|add\(.*scriptMessageHandler/);
  assert.doesNotMatch(swift, /evaluateJavaScript|callAsyncJavaScript|loadHTMLString/);
  assert.doesNotMatch(swift, /NSAppleScript|NSPipe|Process\([^)]*shell|\bNSWorkspace\.shared\.openFile/);
  assert.doesNotMatch(swift, /window\[[\"']|Object\.keys\(window\)|webkit\.messageHandlers/);

  // JavaScript prompt/confirm/alert calls are native dialogs, not a bridge.
  assert.match(swift, /runJavaScriptAlertPanelWithMessage/);
  assert.match(swift, /runJavaScriptConfirmPanelWithMessage/);
  assert.match(swift, /runJavaScriptTextInputPanelWithPrompt/);
  assert.match(swift, /completionHandler\(response == \.alertFirstButtonReturn \? input\.stringValue : nil\)/);
});

test('Cmd+Q stops the verified profile through the canonical CLI, confirms health is down, and never quits on failed confirmation', () => {
  assert.match(swift, /func applicationShouldTerminate\(_ sender: NSApplication\) -> NSApplication\.TerminateReply/);
  assert.match(swift, /if operationToken != nil \|\| activeCLI != nil \{\s*pendingTermination = true/);
  assert.match(swift, /beginStop\(config: config\)[\s\S]*?return \.terminateLater/);
  assert.match(swift, /func beginStop\(config: RuntimeConfig\)/);
  assert.match(swift, /self\.confirmRuntimeStopped\(config: config, attempt: 0\)/);
  assert.match(swift, /if attempt \+ 1 < 6 \{/);
  const confirm = swift.slice(swift.indexOf('private func confirmRuntimeStopped'), swift.indexOf('private func finishStopFailure'));
  assert.match(confirm, /case \.unhealthy:\s*HostLog\.shared\.write\("stop confirmed: health endpoint is no longer healthy"\)[\s\S]*?NSApp\.reply\(toApplicationShouldTerminate: true\)/);
  assert.match(confirm, /case \.healthy\(let version\):[\s\S]*?self\.finishStopFailure\([\s\S]*?still reports/);
  const stopFailure = swift.slice(swift.indexOf('private func finishStopFailure'), swift.indexOf('// MARK: - Failure alerts'));
  assert.match(stopFailure, /NSApp\.reply\(toApplicationShouldTerminate: false\)/);
  assert.doesNotMatch(stopFailure, /toApplicationShouldTerminate: true/);
  assert.match(swift, /NSApp\.reply\(toApplicationShouldTerminate: false\)/);
  assert.match(swift, /No PID|unverified process|will not signal an unverified process/);
  assert.match(swift, /stop confirmed: health endpoint is no longer healthy/);
  assert.match(swift, /applicationShouldTerminateAfterLastWindowClosed/);

  const close = swift.slice(swift.indexOf('func windowWillClose'), swift.indexOf('private func activateApplication'));
  assert.match(close, /HostLog\.shared\.write\("native window closed/);
  assert.doesNotMatch(close, /beginStop|NSApp\.terminate|terminate\(nil\)/);
  assert.match(swift, /func applicationShouldHandleReopen/);
  assert.match(swift, /func applicationDidBecomeActive[\s\S]*?showMainWindow\(\)[\s\S]*?beginEnsure\(reloadConfiguration: false\)/);
});

test('startup failure and stop failure alerts show Retry/Logs paths and keep the app open when stop cannot be confirmed', () => {
  assert.match(swift, /private func presentStartupFailure/);
  assert.match(swift, /alert\.messageText = "Vanthor could not start"/);
  assert.match(swift, /alert\.addButton\(withTitle: "Retry"\)/);
  assert.match(swift, /alert\.addButton\(withTitle: "Show Logs"\)/);
  assert.match(swift, /alert\.addButton\(withTitle: "Quit"\)/);
  assert.match(swift, /alert\.informativeText = message \+ "\\n\\n" \+ logPathsForAlert\(\)/);
  assert.ok(swift.includes('text += "Runtime log: \\(runtimeLog.path)\\n"'));
  assert.ok(swift.includes('text += "Host log: \\(HostLog.shared.fileURL.path)"'));
  assert.match(swift, /HostLog\.shared\.write\("startup retry requested"\)/);
  assert.match(swift, /self\.beginEnsure\(reloadConfiguration: true\)/);
  assert.match(swift, /NSWorkspace\.shared\.activateFileViewerSelecting\(urls\)/);
  assert.match(swift, /alert\.beginSheetModal\(for: window\)/);

  assert.match(swift, /private func presentStopFailure/);
  assert.match(swift, /alert\.messageText = "Could not stop the local runtime"/);
  assert.match(swift, /alert\.addButton\(withTitle: "Retry Stop"\)/);
  assert.match(swift, /alert\.addButton\(withTitle: "Show Logs"\)/);
  assert.match(swift, /alert\.addButton\(withTitle: "Keep Open"\)/);
  assert.match(swift, /NSApp\.terminate\(nil\)/);
  assert.match(swift, /The app is still open because shutdown was not confirmed/);
  assert.match(swift, /dismissActiveAlertForTermination/);
});

test('build script stages the approved icon and Info.plist with an ad-hoc signed arm64-capable app using swiftc', () => {
  assert.match(build, /^#!\/bin\/bash/);
  assert.match(build, /set -euo pipefail/);
  const syntax = spawnSync('bash', ['-n', BUILD_PATH], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);
  assert.match(build, /BUILD_DIR="\$ROOT\/packaging\/macos\/native\/build"/);
  assert.match(build, /APP="\$BUILD_DIR\/Vanthor\.app"/);
  assert.match(build, /TEMPLATE="\$ROOT\/packaging\/macos\/Vanthor\.app"/);
  assert.ok(!build.includes('Shall Control Center.app'), 'native host build must not emit or read the legacy template filename');
  assert.match(build, /SWIFTC="\$\(xcrun --find swiftc 2>\/dev\/null \|\| command -v swiftc \|\| true\)"/);
  assert.match(build, /-framework AppKit/);
  assert.match(build, /-framework WebKit/);
  assert.match(build, /-swift-version 5/);
  assert.match(build, /-target "\$\(uname -m\)-apple-macos13\.0"/);
  assert.match(build, /-o "\$APP\/Contents\/MacOS\/ShallHost" "\$SOURCE"/);
  assert.match(build, /<key>CFBundleExecutable<\/key><string>ShallHost<\/string>/);
  assert.match(build, /<key>CFBundleIconFile<\/key><string>Shall\.icns<\/string>/);
  assert.match(build, /<key>CFBundleIdentifier<\/key><string>com\.shall\.controlcenter\.personal<\/string>/);
  assert.match(build, /<key>NSAppTransportSecurity<\/key>/);
  assert.match(build, /<key>NSAllowsLocalNetworking<\/key><true\/>/);
  assert.match(build, /<key>NSExceptionAllowsInsecureHTTPLoads<\/key><true\/>/);
  assert.match(build, /<key>LSMinimumSystemVersion<\/key><string>13\.0<\/string>/);
  assert.match(build, /ICON_SRC="\$TEMPLATE\/Contents\/Resources\/Shall\.icns"/);
  assert.match(build, /BRAND_ICON="\$ROOT\/brand\/vanthor\/app-icons\/macos\/Vanthor\.icns"/);
  assert.match(build, /cmp -s "\$ICON_SRC" "\$BRAND_ICON"/);
  assert.match(build, /cp "\$ICON_SRC" "\$APP\/Contents\/Resources\/Shall\.icns"/);
  assert.match(build, /install -m 600 "\$CONFIG_SRC" "\$APP\/Contents\/Resources\/runtime-config"/);
  assert.match(build, /\/usr\/bin\/plutil -lint "\$APP\/Contents\/Info\.plist"/);
  assert.match(build, /codesign --force --timestamp=none --sign - "\$APP"/);
  assert.match(build, /codesign --verify --deep --strict --verbose=2 "\$APP"/);
  assert.doesNotMatch(build, /codesign[^\n]*Developer ID|notarytool|--deep --sign|Apple Distribution/);
  assert.doesNotMatch(build, /\b(?:curl|wget|brew install|npm install)\b/);
  assert.ok(existsSync(TEMPLATE_ICON));
  assert.ok(existsSync(BRAND_ICON));
  assert.equal(sha256(readFileSync(TEMPLATE_ICON)), sha256(readFileSync(BRAND_ICON)));
  assert.match(build, /Profile config: not staged/);
});

test('handoff records scope, build evidence, claims, verification, and honest installer integration limits', () => {
  assert.match(doc, /V6\.3 Native macOS Host/i);
  assert.match(doc, /\*\*Status:\*\*/);
  assert.match(doc, /swarm\/v63-native-host/);
  assert.match(doc, /0046b9b/);
  assert.match(doc, /packaging\/macos\/native\/ShallHost\.swift/);
  assert.match(doc, /scripts\/build-macos-native-host\.sh/);
  assert.match(doc, /apps\/local-runtime\/test\/v63-native-host-static\.test\.js/);
  assert.match(doc, /Not modified/i);
  assert.match(doc, /Installer integration/i);
  assert.match(doc, /not integrated|Not integrated/i);
  assert.match(doc, /LIMIT|Limits|limitation/i);
  assert.match(doc, /--check-config/);
  assert.match(doc, /Cmd\+Q|⌘Q/);
  assert.match(doc, /Cmd\+W|⌘W/);
  assert.match(doc, /ad-hoc/i);
  assert.match(doc, /BUILT|FIXTURE_TESTED|SMOKE_TESTED|STATIC_TESTED/);
});
