# V6.4 U05 — native macOS host: explicit multi-project workspace windows

**Worker:** w197-multiwindow · **Branch:** `swarm/v64-multiwindow` · **Base:** `6ef8f91`
**Timeline:** tree-4f4d64d567ae884a · task `v64-multiwindow`
**Status:** BUILT + STATIC_TESTED + `swiftc -typecheck` + temp `--output` ad-hoc build. **No live UI was exercised.** Not merged or pushed.
**Evidence labels:** BUILT (temp `--output` build + ad-hoc sign), STATIC_TESTED (Node source-contract tests), UNVERIFIED_LIVE (no window, toolbar, menu action or close was clicked).

Scope files changed (the only files):

- `packaging/macos/native/ShallHost.swift`
- `apps/local-runtime/test/v64-multiwindow.test.js` (new, source-contract + optional swiftc typecheck)
- `docs/implementation/workstreams/v64-multiwindow.md` (new, this file)

**Not modified:** `apps/local-runtime/src/app.js`, `v3-client.js`, any route/server code, `scripts/build-macos-native-host.sh`, the packaging template, `Info.plist`, installer scripts, the existing native-host tests/docs, or owner runtime state. No build-script or packaging change was required: the same `swiftc` command compiles the host.

> The assignment named `docs/implementation/workstreams/v64-native-host.md` and
> `v64-dock-quickchat.md`; at base `6ef8f91` those files do not exist. The native-host
> context read instead was `v63-native-host.md`, `v64-native-startup.md`,
> `v64-native-notifications.md` and `v65-native-dock-quickchat.md`, plus the
> existing native static tests that pin the old single-window contracts.

## 1. What this changes (window-level multi-project support only)

U05 asks for "four isolated project windows with split/detach/restore/safe drag-drop".
This workstream implements only the **native window foundation**: explicit creation
of additional, independent `NSWindow` + `WKWebView` surfaces for selected projects.
Split panes, tab detach/reattach and drag-drop are **not** implemented, so U05 remains
Pending/Partial and must not be marked passed from this handoff.

### Architecture: one host, one runtime, N workspace surfaces

- `WorkspaceWindow` (new, private top-level class) owns one `NSWindow`, one `WKWebView`,
  one `NSToolbar`, its title, size and frame-autosave slot, and carries `isPrimary` and
  a UUID identity.
- `workspaceWindows: [ObjectIdentifier: WorkspaceWindow]` is the small registry keyed by
  NSWindow identity. The primary entry points at the **existing** `window` / `webView`
  stored properties, so every pre-existing single-window code path (startup overlay,
  beginEnsure, termination, notifications, Quick Chat, Dock, recovery) keeps using
  exactly the same objects and semantics.
- `makeWorkspaceSurface(title:autosaveName:primary:)` is the **single literal
  `NSWindow(...)` / `WKWebView(...)` construction site** in the source. `createWindow()`
  now calls this factory for the primary window and the new-window actions call it
  again for secondaries. This preserves the existing static-test contract of "one
  construction expression" while allowing multiple live instances (it is the same
  factory pattern the old single-window assertion was guarding).
- No second `AppDelegate`, no second runtime server, no second CLI runner, no second
  health timer, no new `URLSession`, no new `Process`, no JavaScript bridge. Every
  window loads the same verified loopback origin on the configured port and shares the
  default `WKWebsiteDataStore` (so the signed-in session cookie is shared).

### Explicit entry points

| Surface | Entry | Action |
| --- | --- | --- |
| File menu | **New Window** (`⌘N`) | `newWindowFromMenu(_:)` duplicates the key window's current allow-listed URL, else the primary window's URL, else `/v3` |
| File menu | **Open Project in New Window** submenu | verified `quickChatProjects` (top 5, same fail-closed list as the Dock) → `openProjectInNewWindowAction(_:)` → one window per selected project |
| Dock menu | **New Window** / **Open Project in New Window** | `dockNewWindow(_:)` and the same project submenu |
| Any window's **NSToolbar** | **New Window** button; **Open Project** menu button (`NSMenuToolbarItem`) | `newWindowFromToolbar(_:)` and the same project submenu |

The project submenu is repopulated from the last verified signed-in account/project
snapshot through **both** `NSMenuDelegate.menuNeedsUpdate(_:)` and the
`menuWillOpen(_:)` project-identifier branch; signed-out/unavailable states show
disabled neutral rows ("Sign in to Shall to open a project in a new window", etc.) and
never show project names. This mirrors the existing Dock fail-closed context.
`fileMenu.autoenablesItems = false` is deliberate: AppKit auto-enables a submenu parent
only while its submenu currently contains an enabled item, which would strand
"Open Project in New Window" in the initial checking state (disabled parent → submenu
never opens → never repopulated). Consequence: the pre-existing File → Close Window
item is no longer auto-disabled when no window exists (its responder-chain action is a
no-op then); every existing window-open behavior is unchanged. The project submenu
rows themselves keep explicit `isEnabled = canOpenWorkspaceWindow`.

### Target URL and gating

- A project window targets `config.workspaceURL` plus query items
  `workspaceId`, `projectId`, `experience=chat`, `view=chat` (built from a
  `QuickChatTargetProject` returned by the existing `/auth/status` → signed-in →
  `/auth/me` → `/workspaces` → `/projects` chain).
- Every constructed URL is re-checked with the existing `isAllowedWorkspaceURL(url)`
  guard (http, 127.0.0.1, configured port, no user/password) before a window is created
  or loaded. No arbitrary URL text field was added.
- `canOpenWorkspaceWindow` is the shared gate: launched, not terminating/stopping/
  pending termination, no alert, `phase == .ready`, workspace loaded, config present.
  Every new-window action guards on it; the per-window toolbar's New Window button is
  validated against it through `validateToolbarItem(_:)` (`NSToolbarItemValidation`).
- `openWorkspaceWindow` never calls `beginEnsure`, `startRuntime`, `beginStop` or
  `runCLI`; it only creates a surface, registers it, and loads the validated URL.

### Per-window ownership

- **Web view:** each surface gets its own `WKWebView` instance with the same navigation/
  UI delegate (the single AppDelegate) and its own default-store configuration.
- **Title:** project windows get `"<project name prefix 80> — Shall Control Center"`;
  New Window duplicates use the project name when the URL carries a known `projectId`,
  else `"Shall Control Center — New Window"`. The primary title is unchanged
  (`"Shall Control Center"`).
- **Toolbar:** one `NSToolbar` instance per window (identifier
  `shall.workspace.toolbar`) attached to every surface, with the two explicit
  new-window items above; no user customization/autosave.
- **Size:** every new window starts at 1280×820 with min 860×560 (same as primary).
- **Frame restoration:** each window has its own frame-autosave name.
  `ShallControlCenterNativeHostWindow` is retained for the primary; project windows use
  `ShallControlCenterNativeHostWindow.project.<safe workspace key>.<safe project key>`
  where each key is a safe ASCII prefix plus a deterministic FNV-1a digest
  (`workspaceWindowAutosaveName` / `windowNameKey`). NSWindow state restoration remains
  `isRestorable = false` exactly as before (only frame autosave is used).
- `tabbingMode = .disallowed`, so OS window tabbing cannot merge independent project
  windows. `isReleasedWhenClosed = false` is kept.

### Closing, activation and lifecycle isolation

- `windowWillClose` now branches on NSWindow identity:
  - primary: logs the existing `"native window closed; close handler did not signal the runtime"` and returns (unchanged behavior);
  - secondary: logs, removes its registry entry, never stops/signals the runtime or
    calls terminate.
- `applicationShouldTerminateAfterLastWindowClosed` remains `false`.
- `applicationDidBecomeActive` only calls `showMainWindow()` when no visible secondary
  window exists (`hasVisibleSecondaryWindow()`), so activating a secondary window does
  not steal focus back to the primary. With no secondary windows the old single-window
  activation/reopen path is unchanged (`applicationShouldHandleReopen` still shows the
  main window).
- Web-view delegate isolation:
  - `webView(_:didFinish:)` detects a secondary web view **before** it sets
    `hasLoadedWorkspace`, `phase = .ready` or hides the primary overlay. Secondary loads
    only log and refresh context.
  - `handleNavigationFailure(_:for:)` early-returns for secondary web views (logs only;
    never calls `failEnsure`).
  - `webViewWebContentProcessDidTerminate` reloads only the affected secondary window's
    last allow-listed URL and returns before the primary `beginEnsure` path.
- Runtime restart: after the primary `loadWorkspace()` in `finishEnsureReady`,
  `reloadSecondaryWorkspaceWindows()` reloads each secondary window's own last
  allow-listed URL (no new window/view/process/timer). Secondary windows are therefore
  refreshed by the single runtime recovery, not restarted by it.
- Deliberate Cmd+Q / menu Quit / Dock Quit still go through the single
  `applicationShouldTerminate` → canonical CLI stop → bounded health confirmation path
  for the one runtime; the single status item, menus, Dock and Quick Chat remain.

## 2. Verification (observed in this worktree)

Environment: macOS 27.0.1 arm64, swiftc 6.4.2, Node 24.15.0.

```bash
# Existing native static contracts (unchanged tests, still green)
node --test \
  apps/local-runtime/test/v63-native-host-static.test.js \
  apps/local-runtime/test/v63-native-menubar.test.js \
  apps/local-runtime/test/v64-native-notifications.test.js \
  apps/local-runtime/test/v64-native-startup.test.js \
  apps/local-runtime/test/v65-native-dock-quickchat.test.js
# -> 42 tests, 42 pass, 0 fail

# New source-contract + compile suite
node --test apps/local-runtime/test/v64-multiwindow.test.js
# -> 8 tests, 8 pass, 0 fail (typecheck test included while swiftc is available)

# Full native set
node --test \
  apps/local-runtime/test/v63-native-host-static.test.js \
  apps/local-runtime/test/v63-native-menubar.test.js \
  apps/local-runtime/test/v64-native-notifications.test.js \
  apps/local-runtime/test/v64-native-startup.test.js \
  apps/local-runtime/test/v65-native-dock-quickchat.test.js \
  apps/local-runtime/test/v64-multiwindow.test.js

# Explicit Swift typecheck (same flags as the build script core)
SDK=$(xcrun --sdk macosx --show-sdk-path)
xcrun swiftc -typecheck -swift-version 5 -strict-concurrency=minimal \
  -target arm64-apple-macos13.0 -sdk "$SDK" \
  -framework AppKit -framework WebKit \
  packaging/macos/native/ShallHost.swift
# -> exit 0, no diagnostics

# Same build script, isolated temp output, no profile staged
TMP=$(mktemp -d /tmp/shall-w197-multiwindow.XXXXXX)
bash scripts/build-macos-native-host.sh --output "$TMP"
# -> Built .../Shall Control Center.app; ad-hoc codesign verify passed;
#    plutil lint passed; executable SHA-256 recorded in section 3
```

What the new tests pin (all source-contract unless noted):

1. One `NSWindow(contentRect:)` / `WKWebView(frame:)` factory construction site;
   primary still `createWindow()` at launch with the old title, autosave name and
   `buildMainMenu() buildStatusItem() startMenuBarHealthRefreshTimer() createWindow()`
   order.
2. File/Dock/toolbar explicit entry points, selectors, targets, Cmd+N and the
   `NSMenuToolbarItem` project menu; existing Dock entries preserved.
3. Project route query items + `isAllowedWorkspaceURL` + fail-closed signed-in
   project list + readiness gate.
4. Per-window title/toolbar/size/autosave/WKWebView ownership; shared default
   WebKit store; stable per-project autosave names.
5. Secondary `windowWillClose` removes only that surface; no stop/terminate; primary
   close log preserved; activation does not steal focus; secondary didFinish/failure/
   web-content-process-termination branches cannot mutate primary phase state.
6. Single runtime machinery counts unchanged (one Process, one Timer, 3 `runCLI`
   call sites + declaration, one status item, 7 didSet observers); the new section
   contains no process/timer/URLSession/lifecycle/JS-bridge code.
7. Handoff doc records scope, evidence and limits.
8. Optional `swiftc -typecheck` (skipped only when swiftc is unavailable / non-macOS).

## 3. Build evidence

- Temp output: `/tmp/shall-w197-multiwindow-final2.Iro8K2/Shall Control Center.app`
- Executable SHA-256: `0128c90f393d9c6a23bd7302bb35e20eacb505f3fc990c15dadd7f6c7ae2c4e8`
  (build-script output and `shasum -a 256` agreed, built from the final edited source).
- Ad-hoc `codesign --verify --deep --strict --verbose=2`: valid on disk / satisfies
  its Designated Requirement; `plutil -lint` passed.
- No profile config was staged; no runtime/CLI/health probe or port 3995 was touched;
  the app was **not launched**.

## 4. Limits and honest non-claims

- **No live UI verification.** No NSWindow was opened, no New Window/Open Project
  item, toolbar button, Cmd+N, Dock menu, window close, re-activation, or `Keep Open`
  termination-cancel path was clicked or observed. Desktop CUA approval was
  unavailable in this delegated session. The above is source-contract + compile +
  build evidence only; a manual isolated-profile pass is required before calling
  U05 or this feature release-verified.
- **U05 is not complete.** Window-level multi-project windows only. Split view/panes,
  tab detach/reattach, restoring the set of open windows across relaunch, and safe
  drag-drop are not implemented. "Restoration" here means per-window frame autosave
  (size/position) only; NSWindow state restoration stays off.
- **Project list is the last verified signed-in snapshot (top 5).** No project picker,
  search, or arbitrary URL entry was added. In signed-out/local-only mode only
  New Window (duplicate current route) is functional; the project submenu shows
  disabled neutral copy.
- **Duplicates of the same route share a frame-autosave slot.** "New Window" without
  a project query uses a route-digest autosave name; two copies of the same route can
  therefore share their saved frame. Project windows have a stable workspace+project
  slot.
- **Secondary window load failure UI is absent.** A failed secondary load / TLS or
  loopback error logs and leaves that window's web view as-is; there is no per-window
  Retry/Show Logs overlay. The primary startup overlay and failure alerts are unchanged
  and belong only to the primary.
- **The `/v3` client's handling of these query items is assumed, not live verified.**
  The host builds the existing `workspaceURL` route shape (same query names the Dock
  uses); whether the web UI restores the exact project view/session from those query
  items is not exercised here.
- **Quit-cancel / Keep Open with secondary windows is not live verified.** All windows
  share the single `applicationShouldTerminate` stop flow; a failed stop (Keep Open)
  cannot leave the runtime running via a secondary window, but AppKit's window restore
  state in that cancellation path was not observed.
- **Only the app default WebKit data store is used.** All project windows share one
  signed-in session/cookie jar; per-window accounts are not supported. No per-window
  session isolation was invented.
- **No new runtime-side work.** No route, JS, v3-client or app.js change; no new
  packaging script/build-script edits. The host does not persist its open-window set
  and does not reopen secondary windows after an app relaunch.
- **Still one host/runtime.** There is no second server; secondary windows load the
  same configured loopback port. If the canonical CLI falls back to another port,
  the pre-existing host limitation still applies (it would not navigate to it).
- **Not merged or pushed.** Integration, U05 register status and any follow-up
  live/manual UI pass are for the Lead.

## 5. Scope check

After the scoped commit, `git diff --name-status 6ef8f91..HEAD` should list exactly:

- `M packaging/macos/native/ShallHost.swift`
- `A apps/local-runtime/test/v64-multiwindow.test.js`
- `A docs/implementation/workstreams/v64-multiwindow.md`
