// V6.4 D05/D07 — native macOS host startup wiring (source-contract tests only).
// Covers the opt-in Launch at Login control (ServiceManagement SMAppService)
// and bounded automatic runtime recovery in packaging/macos/native/ShallHost.swift.
// No Swift compile, no SMAppService call, no OS login-item change, no crash
// injection and no GUI interaction is performed by this file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECOVERY_LIMITS } from '../../../packages/shall-product/src/startupPolicy.js';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const SWIFT_PATH = resolve(ROOT, 'packaging/macos/native/ShallHost.swift');
const DOC_PATH = resolve(ROOT, 'docs/implementation/workstreams/v64-native-startup.md');
const swift = readFileSync(SWIFT_PATH, 'utf8');
const doc = existsSync(DOC_PATH) ? readFileSync(DOC_PATH, 'utf8') : '';

function between(startMarker, endMarker) {
  const start = swift.indexOf(startMarker);
  assert.ok(start >= 0, `missing source marker: ${startMarker}`);
  const end = endMarker ? swift.indexOf(endMarker, start) : -1;
  assert.ok(!endMarker || end > start, `missing source end marker: ${endMarker}`);
  return end > start ? swift.slice(start, end) : swift.slice(start + startMarker.length);
}

// Full-line comments removed so call-site counts inspect executable code only.
const code = swift
  .split('\n')
  .filter((line) => !line.trim().startsWith('//'))
  .join('\n');

const launch = between('func applicationDidFinishLaunching', 'func applicationWillTerminate');
const statusBuild = between('private func buildStatusItem()', 'private func startMenuBarHealthRefreshTimer()');
const presentation = between('private func refreshMenuBarPresentation()', '// MARK: - Menu bar actions');
const menuWillOpen = between('func menuWillOpen(_ menu: NSMenu)', 'private func currentRuntimeReadout()');
const refreshProbe = between('private func refreshMenuBarHealthFromProbe()', 'func menuWillOpen');
const noteHealth = between('private func noteMenuBarHealth(_ result: HealthResult)', 'private func validateHealth(');
const dockMenu = between('private func buildDockMenu() -> NSMenu {', 'private func buildDockRecentProjectsMenu');

const loginSection = between(
  '// MARK: - V6.4 D05 opt-in Launch at Login (ServiceManagement SMAppService.mainApp)',
  '// MARK: - V6.4 native notifications (opt-in, generic title-only)'
);
const configureLogin = between('private func configureLaunchAtLogin()', 'private func currentLaunchAtLoginStatus()');
const statusReader = between('private func currentLaunchAtLoginStatus()', 'private func refreshLaunchAtLoginStatus()');
const refreshLogin = between('private func refreshLaunchAtLoginStatus()', 'private func launchAtLoginMenuTitle()');
const loginTitle = between('private func launchAtLoginMenuTitle()', 'private func launchAtLoginMenuState()');
const loginState = between('private func launchAtLoginMenuState()', '/// The only control that can change the login-item registration.');
const loginAction = between('@objc private func launchAtLoginMenuAction(_ sender: Any?)', 'private func enableLaunchAtLogin()');
const enableLogin = between('private func enableLaunchAtLogin()', 'private func disableLaunchAtLogin()');
const disableLogin = between('private func disableLaunchAtLogin()', 'private func openLoginItemsSettings()');
const openLoginSettings = between('private func openLoginItemsSettings()', 'private func presentLaunchAtLoginError()');
const presentLoginError = between('private func presentLaunchAtLoginError()', '    // MARK: - V6.4 native notifications');

const beginEnsureBlock = between('private func beginEnsure(reloadConfiguration: Bool)', 'private func startRuntime(token: UUID, config: RuntimeConfig)');
const startRuntimeBlock = between('private func startRuntime(token: UUID, config: RuntimeConfig)', '/// Bounded post-start verification');
const finishEnsure = between('private func finishEnsureReady(token: UUID, reloadWorkspace: Bool)', 'private func loadWorkspace()');
const failEnsure = between('private func failEnsure(_ message: String)', '// MARK: - Deliberate shutdown');
const shouldTerminate = between('func applicationShouldTerminate(_ sender: NSApplication)', 'private func beginStopAfterEnsure(token: UUID)');
const beginStopBlock = between('private func beginStop(config: RuntimeConfig)', 'private func confirmRuntimeStopped(');
const beginRestartBlock = between('private func beginRestart(config: RuntimeConfig)', 'private func showOverlay');
const observers = between('private func installQuickChatObservers()', '/// A sign-in or sign-out changes the shared WebKit cookie jar');

const recoverySection = between(
  '// MARK: - V6.4 D07 bounded automatic runtime crash recovery',
  '// --check-config is a pure configuration/validation entry point'
);
const observeRecovery = between('private func observeHealthForRecovery(_ result: HealthResult)', '/// Honest status-bar readout: nil keeps the item hidden.');
const recoveryTitle = between('/// Honest status-bar readout: nil keeps the item hidden.', '/// Schedules the next bounded attempt after 2 s, 4 s or 8 s.');
const armRecovery = between('private func armAutomaticRecovery()', 'private func runAutomaticRecoveryAttempt(generation: Int)');
const runAttempt = between('private func runAutomaticRecoveryAttempt(generation: Int)', 'private func noteAutomaticRecoveryAttemptFailed(');
const attemptFailed = between('private func noteAutomaticRecoveryAttemptFailed(', 'private func noteAutomaticRecoveryRecovered()');
const recovered = between('private func noteAutomaticRecoveryRecovered()', 'private func resetAutomaticRecoveryState(forgetHealthyRuntime: Bool)');
const resetState = between('private func resetAutomaticRecoveryState(forgetHealthyRuntime: Bool)', '/// Explicit host actions get a fresh bounded budget');
const manualEnsureReset = between('/// Explicit host actions get a fresh bounded budget', '@objc private func workspaceSessionActivityChangedForRecovery');
const sessionChange = between('@objc private func workspaceSessionActivityChangedForRecovery', 'private func resumeAutomaticRecoveryAfterSessionReturns()');
const resumeRecovery = between('private func resumeAutomaticRecoveryAfterSessionReturns()', '// --check-config is a pure');

test('Launch at Login is opt-in, defaults off, and only the explicit status-bar action registers or unregisters', () => {
  assert.match(swift, /^import ServiceManagement$/m);
  assert.match(
    loginSection,
    /private static let launchAtLoginOptInDefaultsKey = "shall\.launchAtLogin\.optIn"/
  );
  assert.match(swift, /private var launchAtLoginOptIn = false/);
  assert.match(
    configureLogin,
    /launchAtLoginOptIn = UserDefaults\.standard\.bool\(\s*forKey: Self\.launchAtLoginOptInDefaultsKey\s*\)/
  );
  assert.match(configureLogin, /refreshLaunchAtLoginStatus\(\)/);
  assert.doesNotMatch(configureLogin, /SMAppService\.mainApp\.(?:register|unregister)\(/);
  assert.doesNotMatch(statusReader, /\.register\(|\.unregister\(/);
  assert.doesNotMatch(refreshLogin, /\.register\(|\.unregister\(/);

  // Launch calls the read-only configure helper only.
  assert.match(launch, /configureLaunchAtLogin\(\)/);
  assert.doesNotMatch(launch, /SMAppService\.mainApp\.(?:register|unregister)\(/);
  assert.equal((swift.match(/configureLaunchAtLogin\(\)/g) || []).length, 2, 'declared once, called once from launch');
  assert.ok(
    launch.indexOf('configureNativeNotifications()') < launch.indexOf('configureLaunchAtLogin()'),
    'launch-at-login setup runs with the other opt-in preferences'
  );

  // Exactly one register, one unregister and one read-only status call site.
  assert.equal((code.match(/SMAppService\.mainApp\.register\(\)/g) || []).length, 1, 'one register call site');
  assert.equal((code.match(/SMAppService\.mainApp\.unregister\(\)/g) || []).length, 1, 'one unregister call site');
  assert.equal((code.match(/SMAppService\.mainApp\.status/g) || []).length, 1, 'one status read site');
  assert.match(enableLogin, /try SMAppService\.mainApp\.register\(\)/);
  assert.match(disableLogin, /try SMAppService\.mainApp\.unregister\(\)/);
  assert.match(statusReader, /switch SMAppService\.mainApp\.status \{/);

  // The two mutating helpers are reachable only from the menu action.
  assert.equal((code.match(/enableLaunchAtLogin\(\)/g) || []).length, 2, 'declaration plus the explicit action call');
  assert.equal((code.match(/disableLaunchAtLogin\(\)/g) || []).length, 2, 'declaration plus the explicit action call');
  assert.match(loginAction, /case \.enabled:\s*disableLaunchAtLogin\(\)/);
  assert.match(loginAction, /case \.notRegistered:\s*enableLaunchAtLogin\(\)/);
  assert.doesNotMatch(
    swift.slice(0, swift.indexOf('@objc private func launchAtLoginMenuAction')),
    /enableLaunchAtLogin\(\)|disableLaunchAtLogin\(\)/
  );

  // One status-bar item wired to the single explicit action selector.
  assert.match(
    statusBuild,
    /let launchAtLoginItem = NSMenuItem\(\s*title: "Launch at Login",\s*action: #selector\(launchAtLoginMenuAction\(_:\)\),\s*keyEquivalent: ""\s*\)/
  );
  assert.match(statusBuild, /launchAtLoginItem\.target = self/);
  assert.match(statusBuild, /statusLaunchAtLoginItem = launchAtLoginItem/);
  assert.equal((swift.match(/#selector\(launchAtLoginMenuAction\(_:\)\)/g) || []).length, 1);
  assert.ok(!dockMenu.includes('launchAtLoginMenuAction'), 'Launch at Login is a status-bar-only control');
  assert.match(loginSection, /@objc private func launchAtLoginMenuAction\(_ sender: Any\?\)/);
  assert.match(loginAction, /guard didFinishLaunching, !allowTermination, !isStopping,\s*\n\s*!pendingTermination, !launchAtLoginActionInFlight else \{ return \}/);

  // The stored opt-in is written true only after a successful explicit register,
  // and false only after a successful explicit unregister.
  assert.equal(
    (code.match(/UserDefaults\.standard\.set\(true, forKey: Self\.launchAtLoginOptInDefaultsKey\)/g) || []).length,
    1
  );
  assert.equal(
    (code.match(/UserDefaults\.standard\.set\(false, forKey: Self\.launchAtLoginOptInDefaultsKey\)/g) || []).length,
    1
  );
  assert.match(enableLogin, /try SMAppService\.mainApp\.register\(\)\s*\n\s*launchAtLoginOptIn = true\s*\n\s*UserDefaults\.standard\.set\(true, forKey: Self\.launchAtLoginOptInDefaultsKey\)/);
  assert.match(disableLogin, /try SMAppService\.mainApp\.unregister\(\)\s*\n\s*launchAtLoginOptIn = false\s*\n\s*UserDefaults\.standard\.set\(false, forKey: Self\.launchAtLoginOptInDefaultsKey\)/);
  assert.match(enableLogin, /guard !launchAtLoginActionInFlight else \{ return \}/);
  assert.match(disableLogin, /guard !launchAtLoginActionInFlight else \{ return \}/);
});

test('the menu reports real OS login-item status and surfaces approval, unavailability and errors honestly', () => {
  assert.match(statusReader, /if #available\(macOS 13\.0, \*\) \{/);
  assert.match(statusReader, /case \.enabled:\s*\n\s*return \.enabled/);
  assert.match(statusReader, /case \.requiresApproval:\s*\n\s*return \.needsApproval/);
  assert.match(statusReader, /case \.notRegistered:\s*\n\s*return \.notRegistered/);
  assert.match(statusReader, /case \.notFound:\s*\n\s*return \.unavailable/);
  assert.match(statusReader, /@unknown default:\s*\n\s*return \.unavailable/);
  assert.match(refreshLogin, /launchAtLoginStatus = currentLaunchAtLoginStatus\(\)/);
  assert.match(refreshLogin, /refreshMenuBarPresentation\(\)/);
  assert.match(menuWillOpen, /refreshLaunchAtLoginStatus\(\)/);

  // Honest titles: never a success claim before the OS reports .enabled.
  assert.match(loginTitle, /if launchAtLoginError != nil \{ return "Launch at Login: Error — View…" \}/);
  assert.match(loginTitle, /case \.enabled: return "Disable Launch at Login"/);
  assert.match(loginTitle, /case \.notRegistered: return "Launch at Login"/);
  assert.match(loginTitle, /case \.needsApproval: return "Launch at Login: Needs Approval — Open System Settings…"/);
  assert.match(loginTitle, /case \.unavailable: return "Launch at Login: Unavailable"/);
  assert.match(loginState, /case \.enabled: return \.on/);
  assert.match(loginState, /case \.needsApproval: return \.mixed/);
  assert.match(loginState, /case \.notRegistered, \.unavailable: return \.off/);
  assert.match(loginState, /if launchAtLoginError != nil \{ return \.off \}/);

  assert.match(presentation, /statusLaunchAtLoginItem\?\.title = launchAtLoginMenuTitle\(\)/);
  assert.match(presentation, /statusLaunchAtLoginItem\?\.state = launchAtLoginMenuState\(\)/);
  assert.match(presentation, /launchAtLoginStatus != \.unavailable \|\| launchAtLoginError != nil/);

  // Approval pending sends the owner to System Settings; it does not re-register.
  assert.match(loginAction, /case \.needsApproval:\s*openLoginItemsSettings\(\)/);
  assert.doesNotMatch(
    loginAction.slice(loginAction.indexOf('case .needsApproval:'), loginAction.indexOf('case .unavailable:')),
    /register\(|unregister\(/
  );
  assert.match(loginSection, /x-apple\.systempreferences:com\.apple\.LoginItems-Settings\.extension/);
  assert.match(openLoginSettings, /NSWorkspace\.shared\.open\(url\)/);

  // Register / unregister errors are caught, logged, kept as menu state and
  // shown in a warning alert; they are never reported as success.
  for (const block of [enableLogin, disableLogin]) {
    assert.match(block, /catch \{\s*\n\s*launchAtLoginError = error\.localizedDescription/);
    assert.match(block, /refreshLaunchAtLoginStatus\(\)/);
    assert.match(block, /if launchAtLoginError != nil \{ presentLaunchAtLoginError\(\) \}/);
  }
  assert.match(enableLogin, /launch at login registration failed:/);
  assert.match(disableLogin, /launch at login unregistration failed:/);
  assert.match(presentLoginError, /guard let description = launchAtLoginError else \{ return \}/);
  assert.match(presentLoginError, /alert\.alertStyle = \.warning/);
  assert.match(presentLoginError, /alert\.messageText = "Launch at Login could not be changed"/);
  assert.match(presentLoginError, /The app did not change the login item/);
  assert.match(presentLoginError, /alert\.addButton\(withTitle: "Open Login Items…"\)/);
  assert.match(presentLoginError, /alert\.addButton\(withTitle: "OK"\)/);
  assert.match(presentLoginError, /if alert\.runModal\(\) == \.alertFirstButtonReturn \{\s*\n\s*openLoginItemsSettings\(\)/);
  assert.match(presentLoginError, /launchAtLoginError = nil\s*\n\s*refreshLaunchAtLoginStatus\(\)/);
});

test('automatic recovery is gated on a previously healthy runtime and the single timer is the only observer', () => {
  assert.match(swift, /private var automaticRecoveryHadHealthyRuntime = false/);
  assert.match(
    swift,
    /private static let automaticRecoveryMaxAttempts = 3\s*\n\s*private static let automaticRecoveryBackoffSeconds: \[TimeInterval\] = \[2\.0, 4\.0, 8\.0\]/
  );

  // Health-loss observation comes from the one existing 5 s timer probe result.
  assert.equal((swift.match(/observeHealthForRecovery\(/g) || []).length, 2, 'declared once and called once');
  assert.match(
    refreshProbe,
    /probeHealth\(config, timeout: 1\.0\) \{ \[weak self\] result in[\s\S]*?self\.menuBarProbeInFlight = false[\s\S]*?self\.observeHealthForRecovery\(result\)/
  );
  assert.match(refreshProbe, /let probeEpoch = menuBarHealthEpoch/);
  assert.match(refreshProbe, /guard self\.menuBarHealthEpoch == probeEpoch else \{ return \}/);
  assert.equal((swift.match(/\bTimer\(timeInterval:/g) || []).length, 1, 'still one UI timer only');
  assert.equal((swift.match(/private func startMenuBarHealthRefreshTimer\(\)/g) || []).length, 1);

  // Was healthy first: set only from a verified health result / ensure success.
  assert.match(
    noteHealth,
    /if case \.healthy\(_\) = result, phase == \.ready \{\s*\n\s*automaticRecoveryHadHealthyRuntime = true\s*\n\s*\}/
  );
  assert.match(finishEnsure, /automaticRecoveryHadHealthyRuntime = true/);
  assert.match(finishEnsure, /if automaticRecoveryInFlight \|\| automaticRecoveryWaiting \|\| automaticRecoveryFailures > 0 \{\s*\n\s*noteAutomaticRecoveryRecovered\(\)\s*\n\s*\}/);

  // Only ready/not-stopping/not-terminating/unlocked states may arm.
  assert.match(observeRecovery, /guard case \.unhealthy = result else \{/);
  assert.match(observeRecovery, /if phase == \.ready \{ automaticRecoveryHadHealthyRuntime = true \}/);
  assert.match(observeRecovery, /guard phase == \.ready, didFinishLaunching, !allowTermination, !isStopping,\s*\n\s*!pendingTermination, !alertIsVisible else \{ return \}/);
  assert.match(observeRecovery, /guard automaticRecoveryHadHealthyRuntime, !automaticRecoveryExhausted,\s*\n\s*!automaticRecoveryWaiting, !automaticRecoveryInFlight else \{ return \}/);
  assert.match(observeRecovery, /guard !automaticRecoverySuspendedForSession, !systemSessionIsLocked\(\)/);
  assert.match(observeRecovery, /armAutomaticRecovery\(\)/);
  assert.doesNotMatch(observeRecovery, /beginEnsure\(|runCLI\(|startRuntime\(|Process\(/);

  // The arm path repeats the same gates before scheduling anything.
  assert.match(armRecovery, /guard didFinishLaunching, !allowTermination, !isStopping, !pendingTermination,\s*\n\s*!alertIsVisible, config != nil else \{ return \}/);
  assert.match(armRecovery, /guard automaticRecoveryHadHealthyRuntime, !automaticRecoveryExhausted,\s*\n\s*!automaticRecoveryWaiting, !automaticRecoveryInFlight else \{ return \}/);
  assert.match(armRecovery, /guard !automaticRecoverySuspendedForSession, !systemSessionIsLocked\(\)/);
});

test('recovery is bounded to three canonical start attempts with 2 s / 4 s / 8 s backoff and then stops', () => {
  // The Swift constants stay aligned with the V6.3 pure recovery policy.
  assert.equal(RECOVERY_LIMITS.maxRecoveryAttempts, 3);
  assert.equal(RECOVERY_LIMITS.baseDelayMs, 2000);
  const swiftBackoff = (swift.match(/automaticRecoveryBackoffSeconds: \[TimeInterval\] = \[([^\]]+)\]/) || [])[1]
    ?.split(',')
    .map((value) => Number(value.trim()));
  assert.deepEqual(swiftBackoff, [2.0, 4.0, 8.0]);
  assert.deepEqual(
    swiftBackoff,
    [1, 2, 3].map((attempt) =>
      Math.min(RECOVERY_LIMITS.baseDelayMs * 2 ** (attempt - 1), RECOVERY_LIMITS.maxDelayMs) / 1000
    )
  );

  assert.match(armRecovery, /guard automaticRecoveryFailures < Self\.automaticRecoveryMaxAttempts else \{/);
  assert.match(armRecovery, /let delay = Self\.automaticRecoveryBackoffSeconds\[automaticRecoveryFailures\]/);
  assert.match(armRecovery, /automaticRecoveryGeneration \+= 1\s*\n\s*let generation = automaticRecoveryGeneration/);
  assert.match(armRecovery, /DispatchQueue\.main\.asyncAfter\(deadline: \.now\(\) \+ delay\) \{ \[weak self\] in\s*\n\s*self\?\.runAutomaticRecoveryAttempt\(generation: generation\)/);
  assert.match(armRecovery, /automaticRecoveryWaiting = true/);
  assert.match(armRecovery, /automaticRecoveryFailures \+ 1/);

  // A stale or cancelled backoff closure is inert.
  assert.match(runAttempt, /guard generation == automaticRecoveryGeneration, automaticRecoveryWaiting else \{ return \}/);
  assert.match(runAttempt, /guard didFinishLaunching, !allowTermination, !isStopping, !pendingTermination,\s*\n\s*!alertIsVisible, !automaticRecoveryExhausted,\s*\n\s*automaticRecoveryHadHealthyRuntime, config != nil else \{/);
  assert.match(runAttempt, /guard phase != \.ensuring, operationToken == nil, activeCLI == nil else \{ return \}/);
  assert.match(runAttempt, /automaticRecoveryInFlight = true/);
  assert.match(runAttempt, /beginEnsure\(reloadConfiguration: false\)/);
  assert.doesNotMatch(runAttempt, /runCLI\(|Process\(|startRuntime\(|loadWorkspace\(\)/);

  // A failed attempt counts once; the third failure stops and re-arms nothing.
  assert.match(attemptFailed, /automaticRecoveryInFlight = false\s*\n\s*automaticRecoveryFailures \+= 1/);
  assert.match(attemptFailed, /guard automaticRecoveryFailures < Self\.automaticRecoveryMaxAttempts else \{/);
  assert.match(attemptFailed, /automaticRecoveryExhausted = true/);
  assert.match(attemptFailed, /automaticRecoveryWaiting = false/);
  assert.match(attemptFailed, /showOverlay\(\s*\n\s*"Automatic recovery stopped after \\\(Self\.automaticRecoveryMaxAttempts\) attempts\. " \+\s*\n\s*"Use Restart Vanthor or Open Vanthor from the menu bar to try again\.",\s*\n\s*busy: false\s*\n\s*\)/);
  assert.ok(
    attemptFailed.indexOf('automaticRecoveryExhausted = true') < attemptFailed.lastIndexOf('armAutomaticRecovery()'),
    'the exhausted branch returns before the next arm'
  );
  assert.match(attemptFailed, /phase = \.failed\s*\n\s*armAutomaticRecovery\(\)\s*\n\s*\}/);
  assert.doesNotMatch(attemptFailed, /presentStartupFailure|NSAlert/);

  // failEnsure hands an automatic attempt failure to the bounded loop only.
  assert.match(
    failEnsure,
    /if automaticRecoveryInFlight \{\s*\n\s*\/\/ The bounded automatic retry loop owns this failure: no modal\s*\n\s*\/\/ alert, no unbounded retry\. It schedules the next backoff or stops\.\s*\n\s*operationToken = nil\s*\n\s*noteAutomaticRecoveryAttemptFailed\(message\)\s*\n\s*return\s*\n\s*\}/
  );
  assert.ok(
    failEnsure.indexOf('if automaticRecoveryInFlight {') < failEnsure.indexOf('presentStartupFailure('),
    'automatic failure is intercepted before the modal failure path'
  );
  assert.match(failEnsure, /operationToken = nil\s*\n\s*phase = \.failed\s*\n\s*HostLog\.shared\.write\("ensure failure:/);

  // Success resets the budget and logs a count only.
  assert.match(recovered, /let failedAttempts = automaticRecoveryFailures/);
  assert.match(recovered, /automaticRecoveryFailures = 0/);
  assert.match(recovered, /automaticRecoveryLastFailure = nil/);
  assert.match(recovered, /automaticRecoveryExhausted = false/);
  assert.match(recovered, /HostLog\.shared\.write\("automatic recovery succeeded after \\\(failedAttempts\) failed attempt\(s\)"\)/);
});

test('recovery reuses the one ensure flow and never spawns a duplicate runtime, window, webview, timer or process', () => {
  // One window / one WKWebView / one status item / one UI timer / one CLI Process.
  assert.equal((swift.match(/WKWebView\(frame:/g) || []).length, 1);
  assert.equal((swift.match(/NSWindow\(\s*contentRect:/g) || []).length, 1);
  assert.equal((swift.match(/\bTimer\(timeInterval:/g) || []).length, 1);
  assert.equal((swift.match(/Process\(\)/g) || []).length, 1);
  assert.equal((swift.match(/run\.process\.run\(\)/g) || []).length, 1);
  assert.equal((swift.match(/\brunCLI\(/g) || []).length, 4, 'declared once plus the start/stop/restart call sites');
  assert.equal((swift.match(/runCLI\(arguments: arguments/g) || []).length, 3);
  assert.equal((swift.match(/menuBarHealthEpoch \+= 1/g) || []).length, 3);
  assert.equal((swift.match(/didSet \{ refreshMenuBarPresentation\(\) \}/g) || []).length, 7);
  assert.equal((swift.match(/"restart"/g) || []).length, 1);
  assert.equal((swift.match(/NSStatusBar\.system\.statusItem\(/g) || []).length, 1);

  // The recovery section adds no window, panel, webview, process or timer.
  assert.doesNotMatch(
    recoverySection,
    /NSWindow\(|NSPanel|WKWebView\(|Process\(|\bTimer\(|DispatchSourceTimer|setInterval|runCLI\(|evaluateJavaScript/
  );

  // There is still exactly one canonical CLI start command.
  assert.equal((swift.match(/"scripts\/shall\.mjs", "start"/g) || []).length, 1);
  assert.match(
    startRuntimeBlock,
    /let arguments = \[\s*"scripts\/shall\.mjs", "start",\s*"--port", String\(config\.port\),\s*"--timeout", "30000",\s*\]/
  );
  assert.match(
    startRuntimeBlock,
    /runCLI\(arguments: arguments, config: config, timeout: 40\.0\)/
  );

  // beginEnsure re-probes health first and only starts on .unhealthy; an
  // already-healthy runtime is reused instead of spawning a second one.
  assert.match(beginEnsureBlock, /probeHealth\(config, timeout: 1\.5\) \{ \[weak self\] result in/);
  assert.match(beginEnsureBlock, /case \.healthy\(let version\):[\s\S]*?self\.finishEnsureReady\(token: token, reloadWorkspace: !self\.hasLoadedWorkspace\)/);
  assert.match(beginEnsureBlock, /case \.unhealthy\(let reason\):[\s\S]*?self\.startRuntime\(token: token, config: config\)/);
  assert.equal((swift.match(/startRuntime\(token: token, config: config\)/g) || []).length, 1, 'called once from the unhealthy probe branch');

  // An explicit activation during backoff resumes the same bounded attempt
  // instead of bypassing the counter.
  assert.match(
    beginEnsureBlock,
    /if automaticRecoveryWaiting \{\s*\n\s*\/\/ An explicit Open Vanthor \/ activation during backoff runs the\s*\n\s*\/\/ pending attempt now; the same bounded budget still applies\.\s*\n\s*automaticRecoveryGeneration \+= 1\s*\n\s*automaticRecoveryWaiting = false\s*\n\s*automaticRecoveryInFlight = true/
  );
  assert.match(beginEnsureBlock, /else if !automaticRecoveryInFlight \{\s*\n\s*resetAutomaticRecoveryForManualEnsure\(\)/);
  assert.match(
    beginEnsureBlock,
    /else if automaticRecoveryPausedBySession \{[\s\S]*?guard !systemSessionIsLocked\(\) else \{\s*\n\s*automaticRecoverySuspendedForSession = true\s*\n\s*return\s*\n\s*\}\s*\n\s*automaticRecoveryGeneration \+= 1\s*\n\s*automaticRecoveryPausedBySession = false\s*\n\s*automaticRecoverySuspendedForSession = false\s*\n\s*automaticRecoveryInFlight = true/
  );

  // A fresh explicit action resets the bounded budget, not the healthy proof.
  assert.match(manualEnsureReset, /automaticRecoveryWaiting \|\| automaticRecoveryExhausted \|\| automaticRecoveryPausedBySession\s*\n\s*\|\| automaticRecoveryFailures > 0 else \{ return \}/);
  assert.match(manualEnsureReset, /resetAutomaticRecoveryState\(forgetHealthyRuntime: false\)/);
});

test('a deliberate Quit, Stop, Restart or a locked/inactive session never auto-restarts', () => {
  // Quit: the termination request cancels any pending backoff before stopping.
  assert.match(
    shouldTerminate,
    /HostLog\.shared\.write\("termination requested"\)\s*\n\s*resetAutomaticRecoveryState\(forgetHealthyRuntime: true\)\s*\n\s*closeQuickChatPanel\(restoreFocus: false\)/
  );
  assert.match(shouldTerminate, /if isStopping \{\s*\n\s*return \.terminateLater/);

  // Stop and manual Restart cancel the budget and forget the healthy proof.
  assert.match(
    beginStopBlock,
    /guard !isStopping else \{ return \}\s*\n\s*resetAutomaticRecoveryState\(forgetHealthyRuntime: true\)\s*\n\s*resetQuickChatContextReads\(\)/
  );
  assert.match(
    beginRestartBlock,
    /else \{ return \}\s*\n\s*resetAutomaticRecoveryState\(forgetHealthyRuntime: true\)\s*\n\s*HostLog\.shared\.write\("menu bar restart requested"\)/
  );
  assert.match(resetState, /if forgetHealthyRuntime \{ automaticRecoveryHadHealthyRuntime = false \}/);
  assert.match(resetState, /automaticRecoveryGeneration \+= 1/);
  assert.match(resetState, /automaticRecoveryWaiting = false/);
  assert.match(resetState, /automaticRecoveryFailures = 0/);

  // Lock/sleep observation uses a separate selector; the Quick Chat handler
  // (with its exact existing source shape) is untouched.
  assert.match(swift, /@objc private func workspaceSessionWillSleepOrLock\(_ notification: Notification\) \{\s*guard quickChatPanel\?\.isVisible == true else \{ return \}\s*closeQuickChatPanel\(restoreFocus: false\)/);
  assert.match(observers, /#selector\(workspaceSessionActivityChangedForRecovery\(_:\)\)/);
  for (const name of [
    'NSWorkspace.sessionDidResignActiveNotification',
    'NSWorkspace.screensDidSleepNotification',
    'NSWorkspace.willSleepNotification',
    'NSWorkspace.didWakeNotification',
    'NSWorkspace.sessionDidBecomeActiveNotification',
  ]) {
    assert.ok(observers.includes(name), `recovery observer registers ${name}`);
    assert.ok(sessionChange.includes(name), `recovery handler handles ${name}`);
  }

  // Resign/sleep cancels a pending backoff and marks the pause.
  assert.match(sessionChange, /automaticRecoverySuspendedForSession = true/);
  assert.match(sessionChange, /if automaticRecoveryWaiting \{\s*\n\s*automaticRecoveryGeneration \+= 1\s*\n\s*automaticRecoveryWaiting = false\s*\n\s*automaticRecoveryPausedBySession = true/);
  assert.match(sessionChange, /automatic recovery paused: the session became locked or inactive/);
  assert.match(sessionChange, /refreshMenuBarPresentation\(\)/);
  assert.doesNotMatch(sessionChange, /beginEnsure\(|runCLI\(|startRuntime\(|presentStartupFailure/);

  // The due attempt re-checks the lock and pauses instead of starting.
  assert.match(
    runAttempt,
    /if automaticRecoverySuspendedForSession \|\| systemSessionIsLocked\(\) \{\s*\n\s*automaticRecoveryPausedBySession = true\s*\n\s*automaticRecoverySuspendedForSession = true/
  );
  assert.match(runAttempt, /Automatic recovery is paused while the session is locked\. /);
  assert.match(attemptFailed, /if automaticRecoverySuspendedForSession \|\| systemSessionIsLocked\(\) \{/);

  // Resume only after wake/unlock and only from a paused state.
  assert.match(
    resumeRecovery,
    /guard automaticRecoveryPausedBySession, !automaticRecoveryInFlight,\s*\n\s*!systemSessionIsLocked\(\) else \{ return \}\s*\n\s*automaticRecoveryPausedBySession = false/
  );
  assert.match(resumeRecovery, /armAutomaticRecovery\(\)/);
  assert.match(sessionChange, /automaticRecoverySuspendedForSession = false\s*\n\s*resumeAutomaticRecoveryAfterSessionReturns\(\)/);
});

test('recovery state is visible in the overlay and the status-bar menu, and the existing menus are preserved', () => {
  // A disabled, hidden-by-default recovery readout lives directly under the
  // runtime state line in the one status-bar menu.
  assert.match(statusBuild, /let recoveryItem = NSMenuItem\(\s*title: "",\s*action: nil,\s*keyEquivalent: ""\s*\)/);
  assert.match(statusBuild, /recoveryItem\.isEnabled = false\s*\n\s*recoveryItem\.isHidden = true/);
  assert.match(statusBuild, /menu\.addItem\(recoveryItem\)/);
  assert.match(statusBuild, /statusRecoveryItem = recoveryItem/);
  assert.match(presentation, /let recoveryTitle = automaticRecoveryMenuTitle\(\)/);
  assert.match(presentation, /statusRecoveryItem\?\.title = recoveryTitle \?\? ""/);
  assert.match(presentation, /statusRecoveryItem\?\.isHidden = recoveryTitle == nil/);

  assert.match(recoveryTitle, /if automaticRecoveryExhausted \{\s*\n\s*return "Recovery: stopped after \\\(Self\.automaticRecoveryMaxAttempts\) attempts — use Restart Vanthor"/);
  assert.match(recoveryTitle, /return "Recovery: paused while the session is locked"/);
  assert.match(recoveryTitle, /return "Recovery: attempt \\\(automaticRecoveryFailures \+ 1\) of " \+\s*\n\s*"\\\(Self\.automaticRecoveryMaxAttempts\) scheduled…"/);
  assert.match(recoveryTitle, /return "Recovery: attempt \\\(automaticRecoveryFailures \+ 1\) of " \+\s*\n\s*"\\\(Self\.automaticRecoveryMaxAttempts\) in progress…"/);
  assert.match(recoveryTitle, /return nil\s*\n\s*\}/);

  // Overlay copy for scheduled, paused and stopped states (no alert sheet).
  assert.match(armRecovery, /showOverlay\(\s*\n\s*"The local runtime is unavailable\. Automatic recovery attempt " \+\s*\n\s*"\\\(automaticRecoveryFailures \+ 1\) of \\\(Self\.automaticRecoveryMaxAttempts\) " \+\s*\n\s*"starts in \\\(Int\(delay\)\) seconds…",\s*\n\s*busy: false\s*\n\s*\)/);
  assert.match(attemptFailed, /Automatic recovery stopped after/);
  assert.match(attemptFailed, /Use Restart Vanthor or Open Vanthor from the menu bar to try again/);

  // Existing status-bar items/actions are unchanged.
  assert.match(statusBuild, /let openItem = NSMenuItem\(\s*title: "Open Vanthor",/);
  assert.match(statusBuild, /let restartItem = NSMenuItem\(\s*title: "Restart Vanthor",/);
  assert.match(statusBuild, /let quitItem = NSMenuItem\(\s*title: "Quit Vanthor",/);
  assert.match(swift, /@objc private func restartShallFromMenuBar\(_ sender: Any\?\)/);
  assert.match(swift, /@objc private func quitShallFromMenuBar\(_ sender: Any\?\)/);

  // The recovery section adds no UI bridge, shell, daemon or automatic start
  // outside the single beginEnsure path.
  assert.doesNotMatch(
    recoverySection,
    /NSAlert|WKScriptMessageHandler|evaluateJavaScript|NSAppleScript|\/bin\/(?:ba|z|da|k)?sh|launchctl|KeepAlive|NSBackgroundActivityScheduler/
  );
});

test('handoff records scope, D05/D07 wiring, tests, compile evidence and honest live-OS limits', () => {
  assert.ok(existsSync(DOC_PATH), 'handoff document exists');
  assert.match(doc, /V6\.4/);
  assert.match(doc, /D05/);
  assert.match(doc, /D07/);
  assert.match(doc, /swarm\/v64-native-startup/);
  assert.match(doc, /bdc0f7b/);
  assert.match(doc, /tree-4f4d64d567ae884a/);
  assert.match(doc, /v64-native-startup/);
  for (const path of [
    'packaging/macos/native/ShallHost.swift',
    'apps/local-runtime/test/v64-native-startup.test.js',
    'docs/implementation/workstreams/v64-native-startup.md',
    'apps/local-runtime/test/v63-native-host-static.test.js',
    'apps/local-runtime/test/v63-native-menubar.test.js',
  ]) {
    assert.ok(doc.includes(path), `handoff must mention ${path}`);
  }
  assert.match(doc, /SMAppService/);
  assert.match(doc, /ServiceManagement/);
  assert.match(doc, /needs approval|requiresApproval|approval/i);
  assert.match(doc, /unavailable/i);
  assert.match(doc, /opt-in|default off/i);
  assert.match(doc, /automatic recovery/i);
  assert.match(doc, /2\s*s\s*\/\s*4\s*s\s*\/\s*8\s*s|2, 4, 8|2\.0, 4\.0, 8\.0/);
  assert.match(doc, /--output/);
  assert.match(doc, /BUILT/);
  assert.match(doc, /STATIC_TESTED/);
  assert.match(doc, /not (?:live|interactively|physically)?\s*(?:verified|tested|exercised)/i);
  assert.match(doc, /Limits|limitation/i);
  assert.match(doc, /not merged|Not merged/i);
  assert.match(doc, /no live|not observed|not verified/i);
  assert.match(doc, /Login Item|login item/i);
  assert.match(doc, /crash[ -]?recovery|recovery window/i);
});
