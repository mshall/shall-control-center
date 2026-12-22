# V6.4 U05 follow-up — native multi-window restoration manifest

**Worker:** w201-multiwindow2 · **Branch:** `swarm/v64-multiwindow2` · **Base:** `3e6e867`
**Timeline:** tree-4f4d64d567ae884a · task `v64-multiwindow2`
**Status:** BUILT (temp `--output`+ad-hoc sign) + STATIC_TESTED + `swiftc -typecheck`. **No live UI was exercised** (desktop CUA approval unavailable). Not merged or pushed.
**Evidence labels:** BUILT, STATIC_TESTED, UNVERIFIED_LIVE.

Scope files changed (only these):

- `packaging/macos/native/ShallHost.swift`
- `apps/local-runtime/test/v64-multiwindow2.test.js` (new)
- `docs/implementation/workstreams/v64-multiwindow2.md` (new, this file)

**Not modified:** the w197 handoff or existing tests, runtime routes/JS (`app.js`, `v3-client.js`), build/packaging scripts, `Info.plist`, installer/evidence/handoff files outside this scope, or owner runtime state. No new menu item, URL route, server, process, timer or JS bridge was added.

## 1. What this adds

w197's `WorkspaceWindow` registry opens independent secondary project windows on the one host/runtime. This follow-up adds the smallest coherent **restoration slice**: a local, fail-closed manifest of verified project windows that is reopened after relaunch. **Split panes, tab detach/reattach and drag-drop are not implemented** (see Limits).

### The manifest

- `UserDefaults.standard` key `shall.workspaceWindowManifest.v1`, payload = JSON
  `[WorkspaceWindowManifestRecord]` (Codable), one record per secondary project window:
  `workspaceId: String`, `projectId: String`, `frame: { x, y, width, height }` (Double).
- **No route URL, title, project/workspace name, account, e-mail, token or cookie is stored.**
- Bounds: at most **8 records** on both write and load; payload >64 KiB is rejected
  (fail-closed → no restore); ids longer than 200 chars are skipped; duplicate
  `workspaceId+projectId` keys collapse to the first record; write order is sorted by
  the deterministic per-window `autosaveName`.
- A window only receives a restorable identity when its route contains both `projectId`
  and `workspaceId` **and** that pair is in the last verified signed-in
  `quickChatProjects` snapshot (the same top-5 list the File/Dock/toolbar project menus
  use; `quickChatAccount == .signedIn` is required). The primary window and
  untitled/unverified route windows stay `nil` and are never recorded.

### When the manifest is written, forgotten or kept

| Event | Manifest behavior | Relaunch effect |
| --- | --- | --- |
| `openWorkspaceWindow` creates a window | record upserted after registry insert (after the verified identity is assigned) | verified record restored |
| Secondary window moves (`windowDidMove`) / ends live resize (`windowDidEndLiveResize`) | frame re-snapshotted (registry windows only, all four numbers finite) | latest frame used |
| Deliberate close of a secondary window (`windowWillClose`, `!allowTermination`) | its registry entry is removed, then the manifest is rewritten from the remaining windows | forgotten; not restored |
| Authorized app quit (`applicationShouldTerminate`, after the `didFinishLaunching` guard, before `"termination requested"`) | final frame snapshot is written **before** AppKit closes the windows | restored next launch |
| `windowWillClose` during authorized termination (`allowTermination == true`) | registry entry removed/logged as before, **manifest write skipped** so window teardown cannot erase the saved set | restored next launch |
| Restore loop in flight | `isRestoringWorkspaceWindows = true` suppresses manifest writes; original records (including skipped entries) stay intact | skipped records retained for a later launch |
| Sign-out / unavailable / startup failure | nothing is restored; records are not cleared | retried when signed in again |
| Malformed/oversized defaults payload | `loadWorkspaceWindowManifest()` returns `[]` | no restore, fail-closed |

The key frame record is validated **again at restore**: all numbers finite, width ≥ 860
and height ≥ 560 (the host minimum), both ≤ 16,384, and the rect must intersect some
`NSScreen.visibleFrame`. A valid frame is passed through
`window.constrainFrameRect(_:to:)` and applied with `display: false`. Invalid or
off-screen frames are ignored (the per-window frame-autosave slot / centered default
applies); the record itself is not discarded.

### When the set is restored

`finishQuickChatContext` (after `refreshQuickChatPanel()`) calls
`restoreWorkspaceWindowsIfNeeded()` **only** in its signed-in branch — i.e. after the
primary workspace finished loading (`phase == .ready`, `hasLoadedWorkspace`) and a
signed-in project snapshot has just been verified. The restore then:

1. Requires `!didAttemptWorkspaceWindowRestore && canOpenWorkspaceWindow` and
   `quickChatAccount == .signedIn`; otherwise returns without setting the attempt flag.
2. Sets `didAttemptWorkspaceWindowRestore = true` **before** opening anything, so later
   snapshot refreshes and secondary `didFinish` callbacks cannot restore twice.
3. Loads the bounded manifest; each record must re-match
   `verifiedWorkspaceProject(workspaceId:projectId:)` against the **current** signed-in
   `quickChatProjects` snapshot. Unmatched records are skipped and kept (fail-closed).
4. Skips a project that is already open as a secondary window.
5. Calls the existing `openProjectInNewWindow(project, label: "Restore Workspace Window",
   restoredFrame: …)`, which builds the route from `config.workspaceURL` + the existing
   `workspaceId` / `experience=chat` / `view=chat` / `projectId` query items and re-checks
   `isAllowedWorkspaceURL(url)`. **No URL is read from or built from manifest data.**
6. Opens through the existing `openWorkspaceWindow` → `makeWorkspaceSurface` factory;
   there is still one `NSWindow(contentRect:)` / `WKWebView(frame:)` construction site.

`restoreWorkspaceWindowsIfNeeded()` contains no `beginEnsure`, `startRuntime`,
`beginStop`, `runCLI`, `Process`, `URLSession`, `Timer`, `evaluateJavaScript`,
`loadHTMLString` or script-message handler; the one host, one runtime server, one
canonical CLI, one 5 s health timer and one Cmd+Q stop path are unchanged. It is called
exactly once in source (from `finishQuickChatContext`) and declared once.

### Interaction with the existing actions

- File/Dock/toolbar project actions still go through the same verified snapshot and
  route builder; the only behavioral addition there is that a verified project window
  is recorded for restoration.
- New Window duplicating a verified project route is recorded with that project's
  identity (deduped by workspace+project).
- New Window on a route with no verified project identity (or the primary route with no
  project) opens unchanged but is **not** restorable.
- Secondary close still never stops/signals the runtime, never terminates and never
  mutates primary `phase`/overlay/`hasLoadedWorkspace` (w197 isolation untouched).

## 2. Verification (observed in this worktree)

Environment: macOS 27.0.1 arm64, Swift 6.4.2, Node 24.15.0.

```bash
# Existing native suite (unchanged; still green after this change)
node --test \
  apps/local-runtime/test/v63-native-host-static.test.js \
  apps/local-runtime/test/v63-native-menubar.test.js \
  apps/local-runtime/test/v64-native-notifications.test.js \
  apps/local-runtime/test/v64-native-startup.test.js \
  apps/local-runtime/test/v65-native-dock-quickchat.test.js \
  apps/local-runtime/test/v64-multiwindow.test.js
# -> tests 50, pass 50, fail 0

# New follow-up source-contract + compile suite
node --test apps/local-runtime/test/v64-multiwindow2.test.js

# Explicit Swift typecheck (same flags as the build script core)
SDK=$(xcrun --sdk macosx --show-sdk-path)
xcrun swiftc -typecheck -swift-version 5 -strict-concurrency=minimal \
  -target arm64-apple-macos13.0 -sdk "$SDK" \
  -framework AppKit -framework WebKit \
  packaging/macos/native/ShallHost.swift

# Same build script, isolated temp output, no profile staged
TMP=$(mktemp -d /tmp/shall-w201-multiwindow2.XXXXXX)
bash scripts/build-macos-native-host.sh --output "$TMP"
codesign --verify --deep --strict --verbose=2 "$TMP/Shall Control Center.app"
plutil -lint "$TMP/Shall Control Center.app/Contents/Info.plist"
```

Observed results: see section 3. The new test file's assertions are source contracts
(plus the optional `swiftc -typecheck` test), not live behavior.

What the new tests pin:

1. Manifest schema stores only `workspaceId` + `projectId` + frame; writes go through
   `JSONEncoder` to the v1 defaults key; cap 8 / 64 KiB / id length / dedupe; frame
   finiteness; no names/URLs/accounts persisted; primary and unverified windows are
   filtered out.
2. Restorable identity comes only from the signed-in verified snapshot (both ids);
   the manifest reader does not reference URLs or web views.
3. Restore is once-per-launch, gated on `canOpenWorkspaceWindow` + signed-in, re-matches
   every record against the current verified snapshot, skips unmatched/already-open,
   uses `openProjectInNewWindow(..., restoredFrame:)`, logs only counts, and contains no
   route builder / lifecycle / process / timer / JS-bridge token.
4. Frame validation (finite, ≥860×560, ≤16,384, intersects a screen), constrained
   apply; `windowDidMove` / `windowDidEndLiveResize` re-snapshot only registry windows.
5. Deliberate close removes only that window and rewrites the manifest; authorized
   termination snapshots the manifest before window teardown and skips a manifest write
   from `windowWillClose` when `allowTermination` is true; the original termination
   sequence (`termination requested` → recovery reset → Quick Chat close) is preserved.
6. One host/runtime counts are unchanged (1 `WKWebView(frame:)`, 1 `NSWindow(contentRect:)`,
   1 `Process()`, 1 `Timer(timeInterval:)`, 4 `runCLI(`, 1 status item, 7 `didSet`),
   forbidden-token scan over the new section, and the follow-up symbols are declared once.
7. This handoff records scope, method, limits and non-claims.
8. Optional `swiftc -typecheck` (skipped only when swiftc is unavailable / non-macOS).

## 3. Build and test evidence (this worktree)

- Existing native suite: **50 tests, 50 pass, 0 fail**.
- New follow-up suite: **8 tests, 8 pass, 0 fail** (typecheck test included on this
  machine).
- Explicit `swiftc -typecheck`: exit 0, no diagnostics.
- Temp build: `/tmp/shall-w201-multiwindow2.GseRKy/Shall Control Center.app`
- Executable SHA-256: `283b54fd5996f5a99d88088378307189d85a86200bd8a6e78a89bc4d499af127`
  (build-script output and `shasum -a 256` agreed).
- `codesign --verify --deep --strict --verbose=2`: valid on disk / satisfies its
  Designated Requirement. `plutil -lint`: OK. No profile config staged; the app was
  **not launched**; no runtime/CLI/health probe or port 3995 was touched.
- Static-only evidence; labels remain STATIC_TESTED / BUILT. Do not mark U05 passed from
  this handoff.

## 4. Limits and honest non-claims

- **No live UI verification.** No window was opened, restored, closed, moved, resized,
  minimized/reopened, quit or relaunch was observed. Desktop CUA approval was
  unavailable. In particular, whether AppKit delivers `windowWillClose` for secondary
  windows during termination (and at which point relative to `allowTermination`) is
  handled defensively in code and pinned only as source contract — it is not measured.
  A manual isolated-profile relaunch test is required before release-verified.
- **Split panes, tabs, detach/reattach, drag-drop and tab dragging are not implemented.**
  `tabbingMode = .disallowed` is unchanged; each window is still an independent
  `NSWindow`+`WKWebView`. There is no `NSWindow` tabbing or `NSWindowController` set.
- **"Reopen" here means relaunch restoration only.** There is no "Reopen Closed Window"
  command and no undo: a deliberate Cmd+W close of a secondary window forgets its record
  immediately. Restored windows appear only after the primary workspace loads and the
  signed-in project snapshot arrives, not synchronously at launch.
- **Only the top-5 signed-in project snapshot is restorable.** A previously recorded
  project that is no longer in the current snapshot is skipped and kept in the manifest
  (until a later manifest rewrite), never opened unverified. Signing in as another
  account cannot open ids that are not in that account's snapshot.
- **One restorable record per `workspaceId+projectId`.** Multiple windows opened for the
  same verified project share one record/autosave slot and collapse to one restored
  window. Untitled route windows and windows whose route does not carry a verified
  project pair are not restorable.
- **Relaunch restore tries once per launch** (`didAttemptWorkspaceWindowRestore`). If the
  first signed-in snapshot is empty/unavailable, later refreshes do not retry until the
  next launch. A sign-out then sign-in within the same launch also does not re-trigger.
- **Frame is the only restored per-window state.** `NSWindow.isRestorable` stays `false`;
  no NSWindow state restoration, scroll position, navigation state or tab set is saved.
  Invalid/off-screen frames fall back to the existing per-window frame-autosave slot
  (or the centered default). A frame on a disconnected display is not restored.
- **Manifest is not account-scoped or encrypted.** It contains only opaque workspace /
  project ids and four frame numbers in app `UserDefaults`; it is re-validated against
  the current signed-in snapshot on every restore. There is no UI toggle or dedicated
  clear command: closing all recorded project windows clears the records, and the
  defaults key can be removed manually.
- **Restore rebuilds the fixed project chat route** (`experience=chat&view=chat`), not any
  extra query state the original window may have picked up; the web client's handling
  of these query items is still assumed from the w197 route shape, not live verified.
- **Identity is captured when the window opens from its verified route.** In-window
  navigation does not re-key the manifest record; the window title on restore is
  re-derived from the current verified snapshot (no title is stored).
- **No new runtime-side or packaging work**; one host/runtime, no JS bridge, no second
  server/process/timer. A runtime restart still reloads secondaries via w197's existing
  `reloadSecondaryWorkspaceWindows()`.
- **Not merged or pushed.** Integration, register status and any manual UI pass remain
  for the Lead.

## 5. Scope check

After the scoped commit, `git diff --name-status 3e6e867..HEAD` should list exactly:

- `M packaging/macos/native/ShallHost.swift`
- `A apps/local-runtime/test/v64-multiwindow2.test.js`
- `A docs/implementation/workstreams/v64-multiwindow2.md`
