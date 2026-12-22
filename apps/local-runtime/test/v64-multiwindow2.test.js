// V6.4 U05 follow-up — saved native multi-window restoration manifest.
//
// The w197 native host makes independent NSWindow+WKWebView surfaces for
// selected projects. This follow-up adds a small, fail-closed, local manifest
// of verified project windows (workspaceId + projectId + last frame) so the
// secondary window set is reopened after relaunch. These are source-contract
// tests plus an optional swiftc typecheck; no live UI is exercised here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const SWIFT_PATH = resolve(ROOT, 'packaging/macos/native/ShallHost.swift');
const DOC_PATH = resolve(ROOT, 'docs/implementation/workstreams/v64-multiwindow2.md');
const swift = readFileSync(SWIFT_PATH, 'utf8');
const doc = readFileSync(DOC_PATH, 'utf8');

function between(startMarker, endMarker) {
  const start = swift.indexOf(startMarker);
  assert.ok(start >= 0, `missing source marker: ${startMarker}`);
  const end = endMarker ? swift.indexOf(endMarker, start) : -1;
  assert.ok(!endMarker || end > start, `missing source end marker: ${endMarker}`);
  return end > start ? swift.slice(start, end) : swift.slice(start);
}

const manifest = between(
  '// MARK: Saved multi-window restoration manifest (verified projects only)',
  '// MARK: - V6.4 D05 opt-in Launch at Login'
);
const persist = between(
  'private func persistWorkspaceWindowManifest() {',
  'private func loadWorkspaceWindowManifest()'
);
const load = between(
  'private func loadWorkspaceWindowManifest()',
  '/// A manifest frame is honored only when'
);
const validatedFrame = between(
  'private func validatedManifestWindowFrame(',
  '/// Reopen the saved secondary project windows once'
);
const restore = between(
  'private func restoreWorkspaceWindowsIfNeeded() {',
  '// MARK: - V6.4 D05 opt-in Launch at Login'
);
const verifiedByURL = between(
  'private func verifiedWorkspaceProject(for url: URL)',
  'private func verifiedWorkspaceProject(workspaceId: String, projectId: String)'
);
const verifiedByID = between(
  'private func verifiedWorkspaceProject(workspaceId: String, projectId: String)',
  '/// Snapshot every open, verified'
);
const openWindow = between(
  'private func openWorkspaceWindow(',
  '/// Stable per-project frame-autosave slot'
);
const openProject = between(
  'private func openProjectInNewWindow(',
  'private func openNewWindowFromCurrentWorkspace'
);
const closeWindow = between('func windowWillClose', 'private func activateApplication');
const finishContext = between('private func finishQuickChatContext(', 'private func quickChatJSON(');
const shouldTerminate = between(
  'func applicationShouldTerminate(_ sender: NSApplication)',
  'private func beginStopAfterEnsure(token: UUID)'
);
const moveWindow = between('func windowDidMove(', 'func windowDidEndLiveResize(');
const resizeWindow = between('func windowDidEndLiveResize(', 'private func activateApplication');

test('the local manifest stores only verified workspace/project identity plus the frame and is bounded', () => {
  assert.match(
    swift,
    /private struct WorkspaceWindowFrameRecord: Codable, Equatable \{[\s\S]*?let x: Double[\s\S]*?let y: Double[\s\S]*?let width: Double[\s\S]*?let height: Double/
  );
  assert.match(
    swift,
    /private struct WorkspaceWindowManifestRecord: Codable, Equatable \{\s*\n\s*let workspaceId: String\s*\n\s*let projectId: String\s*\n\s*let frame: WorkspaceWindowFrameRecord\?\s*\n\}/
  );
  const recordBody = between(
    'private struct WorkspaceWindowManifestRecord',
    'private extension NSToolbarItem.Identifier'
  );
  assert.doesNotMatch(recordBody, /name|url|title|email|token|cookie/i, 'only identifiers and a frame are stored');

  assert.match(swift, /private static let workspaceWindowManifestDefaultsKey = "shall\.workspaceWindowManifest\.v1"/);
  assert.match(swift, /private static let workspaceWindowManifestLimit = 8/);
  assert.match(swift, /private static let workspaceWindowManifestMaxBytes = 64 \* 1024/);

  // Unverified/primary/route-only windows never enter the manifest.
  assert.match(swift, /var workspaceId: String\?/);
  assert.match(swift, /var projectId: String\?/);
  assert.match(
    openWindow,
    /if let verified = verifiedWorkspaceProject\(for: url\) \{\s*\n\s*surface\.workspaceId = verified\.workspaceId\s*\n\s*surface\.projectId = verified\.id\s*\n\s*\}/
  );
  assert.match(
    openWindow,
    /workspaceWindows\[ObjectIdentifier\(surface\.window\)\] = surface\s*\n\s*persistWorkspaceWindowManifest\(\)/
  );

  assert.match(persist, /guard !isRestoringWorkspaceWindows else \{ return \}/);
  assert.match(persist, /\.filter \{ !\$0\.isPrimary \}/);
  assert.match(persist, /\.sorted \{ \$0\.autosaveName < \$1\.autosaveName \}/);
  assert.match(
    persist,
    /guard let workspaceId = surface\.workspaceId, !workspaceId\.isEmpty,\s*\n\s*let projectId = surface\.projectId, !projectId\.isEmpty else \{ continue \}/
  );
  assert.match(persist, /let key = workspaceId \+ "\\u\{0\}" \+ projectId/);
  assert.match(persist, /guard seen\.insert\(key\)\.inserted else \{ continue \}/);
  assert.match(persist, /let frame = surface\.window\.frame/);
  assert.match(persist, /numbers\.allSatisfy\(\{ \$0\.isFinite \}\)/);
  assert.match(persist, /if records\.count >= Self\.workspaceWindowManifestLimit \{ break \}/);
  assert.match(persist, /guard let data = try\? JSONEncoder\(\)\.encode\(records\) else \{ return \}/);
  assert.match(persist, /UserDefaults\.standard\.set\(data, forKey: Self\.workspaceWindowManifestDefaultsKey\)/);
  assert.doesNotMatch(persist, /\.title|absoluteString|webView\.url|email|project\.name/, 'no names, accounts or route text persisted');

  // A damaged or oversized defaults value fails closed and is also capped.
  assert.match(load, /!data\.isEmpty, data\.count <= Self\.workspaceWindowManifestMaxBytes/);
  assert.match(load, /try\? JSONDecoder\(\)\.decode\(\[WorkspaceWindowManifestRecord\]\.self, from: data\)/);
  assert.match(load, /guard !record\.workspaceId\.isEmpty, !record\.projectId\.isEmpty,\s*\n\s*record\.workspaceId\.count <= 200, record\.projectId\.count <= 200 else \{ continue \}/);
  assert.match(load, /guard seen\.insert\(key\)\.inserted else \{ continue \}/);
  assert.match(load, /if records\.count >= Self\.workspaceWindowManifestLimit \{ break \}/);
  assert.doesNotMatch(load, /URL\(|absoluteString|webView/);
});

test('restorable identity comes only from the signed-in verified project snapshot, never a stored route', () => {
  assert.match(verifiedByURL, /guard case \.signedIn = quickChatAccount else \{ return nil \}/);
  assert.match(verifiedByURL, /URLComponents\(url: url, resolvingAgainstBaseURL: false\)\?\.queryItems/);
  assert.match(verifiedByURL, /\$0\.name == "projectId"/);
  assert.match(verifiedByURL, /\$0\.name == "workspaceId"/);
  assert.match(verifiedByURL, /!projectId\.isEmpty/);
  assert.match(verifiedByURL, /!workspaceId\.isEmpty/);
  assert.match(verifiedByURL, /return verifiedWorkspaceProject\(workspaceId: workspaceId, projectId: projectId\)/);

  assert.match(verifiedByID, /guard case \.signedIn = quickChatAccount else \{ return nil \}/);
  assert.match(
    verifiedByID,
    /return quickChatProjects\.first\(where: \{ \$0\.id == projectId && \$0\.workspaceId == workspaceId \}\)/
  );
  assert.doesNotMatch(verifiedByID, /UserDefaults|JSONDecoder|manifest/);
});

test('relaunch restores only the saved verified project set, once, after the primary workspace is ready and signed in', () => {
  assert.match(restore, /guard !didAttemptWorkspaceWindowRestore, canOpenWorkspaceWindow else \{ return \}/);
  assert.match(restore, /guard case \.signedIn = quickChatAccount else \{ return \}/);
  assert.match(restore, /didAttemptWorkspaceWindowRestore = true\s*\n\s*let records = loadWorkspaceWindowManifest\(\)/);
  assert.match(restore, /guard !records\.isEmpty else \{ return \}/);
  assert.match(restore, /isRestoringWorkspaceWindows = true\s*\n\s*defer \{ isRestoringWorkspaceWindows = false \}/);
  assert.match(
    restore,
    /guard let project = verifiedWorkspaceProject\(\s*\n\s*workspaceId: record\.workspaceId,\s*\n\s*projectId: record\.projectId\s*\n\s*\) else \{\s*\n\s*skipped \+= 1\s*\n\s*continue\s*\n\s*\}/
  );
  assert.match(
    restore,
    /let restoredFrame: NSRect\? = record\.frame\.flatMap \{ validatedManifestWindowFrame\(\$0\) \}/
  );
  assert.match(
    restore,
    /guard openProjectInNewWindow\(\s*\n\s*project,\s*\n\s*label: "Restore Workspace Window",\s*\n\s*restoredFrame: restoredFrame\s*\n\s*\) != nil else \{\s*\n\s*skipped \+= 1\s*\n\s*continue\s*\n\s*\}/
  );
  assert.match(restore, /HostLog\.shared\.write\("workspace window set restored count=\\\(restored\) skipped=\\\(skipped\)"\)/);
  // No second route builder, direct load, lifecycle call, timer, process or JS bridge.
  assert.doesNotMatch(
    restore,
    /URL\(|URLComponents|\.load\(|openWorkspaceWindow\(|beginEnsure\(|startRuntime\(|beginStop\(|runCLI\(|Process\(|URLSession\(|Timer\(|evaluateJavaScript|loadHTMLString|WKScriptMessageHandler|WKUserContentController/
  );

  // Only the signed-in snapshot branch triggers it, and the call site is singular.
  assert.match(
    finishContext,
    /refreshQuickChatPanel\(\)\s*\n\s*if case \.signedIn = account \{\s*\n\s*restoreWorkspaceWindowsIfNeeded\(\)\s*\n\s*\}/
  );
  assert.equal(
    (swift.match(/restoreWorkspaceWindowsIfNeeded\(\)/g) || []).length,
    2,
    'declared once and called once from finishQuickChatContext'
  );
  assert.match(openProject, /restoredFrame: NSRect\? = nil/);
  assert.match(openWindow, /restoredFrame: NSRect\? = nil/);
  assert.match(openProject, /label: label,\s*\n\s*restoredFrame: restoredFrame/);
});

test('restored frames are finite, plausible and on-screen; moves/resizes keep the manifest current', () => {
  assert.match(validatedFrame, /guard numbers\.allSatisfy\(\{ \$0\.isFinite \}\) else \{ return nil \}/);
  assert.match(validatedFrame, /frame\.width >= 860, frame\.height >= 560/);
  assert.match(validatedFrame, /frame\.width <= 16_384, frame\.height <= 16_384/);
  assert.match(validatedFrame, /NSScreen\.screens\.contains\(where: \{ \$0\.visibleFrame\.intersects\(frame\) \}\)/);
  assert.match(
    openWindow,
    /if let restoredFrame,\s*\n\s*let screen = NSScreen\.screens\.first\(where: \{ \$0\.visibleFrame\.intersects\(restoredFrame\) \}\) \{/
  );
  assert.match(openWindow, /surface\.window\.constrainFrameRect\(restoredFrame, to: screen\)/);
  assert.match(openWindow, /display: false/);

  assert.match(moveWindow, /guard let moved = notification\.object as\? NSWindow,\s*\n\s*workspaceWindows\[ObjectIdentifier\(moved\)\] != nil else \{ return \}/);
  assert.match(moveWindow, /persistWorkspaceWindowManifest\(\)/);
  assert.match(resizeWindow, /guard let resized = notification\.object as\? NSWindow,\s*\n\s*workspaceWindows\[ObjectIdentifier\(resized\)\] != nil else \{ return \}/);
  assert.match(resizeWindow, /persistWorkspaceWindowManifest\(\)/);
});

test('a deliberate close forgets only that window; an authorized quit preserves the manifest for relaunch', () => {
  assert.match(closeWindow, /if let surface = workspaceWindows\[ObjectIdentifier\(closing\)\], !surface\.isPrimary \{/);
  assert.match(closeWindow, /workspaceWindows\.removeValue\(forKey: ObjectIdentifier\(closing\)\)/);
  assert.match(
    closeWindow,
    /workspaceWindows\.removeValue\(forKey: ObjectIdentifier\(closing\)\)[\s\S]*?if !allowTermination \{\s*\n\s*persistWorkspaceWindowManifest\(\)\s*\n\s*\}/
  );
  assert.ok(
    closeWindow.indexOf('if !allowTermination {') < closeWindow.indexOf('HostLog.shared.write("secondary workspace window removed'),
    'menu close updates the manifest before returning'
  );
  assert.doesNotMatch(closeWindow, /beginStop|NSApp\.terminate|terminate\(nil\)|runCLI/);
  assert.match(swift, /private var allowTermination = false/);
  assert.match(shouldTerminate, /guard didFinishLaunching else \{\s*\n\s*allowTermination = true\s*\n\s*return \.terminateNow\s*\n\s*\}\s*\n\s*\/\/[^\n]*\n\s*persistWorkspaceWindowManifest\(\)\s*\n\s*HostLog\.shared\.write\("termination requested"\)/);
  assert.match(shouldTerminate, /HostLog\.shared\.write\("termination requested"\)\s*\n\s*resetAutomaticRecoveryState\(forgetHealthyRuntime: true\)\s*\n\s*closeQuickChatPanel\(restoreFocus: false\)/);
});

test('the restoration follow-up keeps one host, one runtime and no JS bridge or new window/process constructors', () => {
  assert.equal((swift.match(/WKWebView\(frame:/g) || []).length, 1);
  assert.equal((swift.match(/NSWindow\(\s*contentRect:/g) || []).length, 1);
  assert.equal((swift.match(/Process\(\)/g) || []).length, 1);
  assert.equal((swift.match(/\bTimer\(timeInterval:/g) || []).length, 1);
  assert.equal((swift.match(/\brunCLI\(/g) || []).length, 4);
  assert.equal((swift.match(/NSStatusBar\.system\.statusItem\(/g) || []).length, 1);
  assert.equal((swift.match(/didSet \{ refreshMenuBarPresentation\(\) \}/g) || []).length, 7);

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
    assert.doesNotMatch(manifest, forbidden, `restoration section must not contain ${forbidden}`);
  }

  assert.equal((swift.match(/private func persistWorkspaceWindowManifest\(\)/g) || []).length, 1);
  assert.equal((swift.match(/private func loadWorkspaceWindowManifest\(\)/g) || []).length, 1);
  assert.equal((swift.match(/private func restoreWorkspaceWindowsIfNeeded\(\)/g) || []).length, 1);
  assert.equal((swift.match(/private static let workspaceWindowManifestDefaultsKey/g) || []).length, 1);
});

test('handoff records the restoration slice, verification evidence and honest limits', () => {
  assert.ok(existsSync(DOC_PATH), 'follow-up handoff exists');
  assert.match(doc, /V6\.4 U05/i);
  assert.match(doc, /\*\*Status:\*\*/);
  assert.match(doc, /swarm\/v64-multiwindow2/);
  assert.match(doc, /3e6e867/);
  assert.match(doc, /w197|WorkspaceWindow/);
  assert.match(doc, /packaging\/macos\/native\/ShallHost\.swift/);
  assert.match(doc, /apps\/local-runtime\/test\/v64-multiwindow2\.test\.js/);
  assert.match(doc, /docs\/implementation\/workstreams\/v64-multiwindow2\.md/);
  assert.match(doc, /restor/i);
  assert.match(doc, /manifest/i);
  assert.match(doc, /frame/i);
  assert.match(doc, /workspaceId/);
  assert.match(doc, /projectId/);
  assert.match(doc, /signed[- ]?in/i);
  assert.match(doc, /fail-closed|fail closed/i);
  assert.match(doc, /not live (?:UI )?verified|no live UI|not live-verified/i);
  assert.match(doc, /Limits|limitation/i);
  assert.match(doc, /not merged|Not merged/i);
  assert.match(doc, /split|drag|detach|reattach/i);
  assert.match(doc, /STATIC_TESTED|typecheck/i);
  assert.match(doc, /--output/);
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
