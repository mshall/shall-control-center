# V6.5 native Dock menu + opt-in Quick Chat over the single host window

**Status:** BUILT · STATIC_TESTED (2026-12-21; not merged; no live Dock/hotkey interaction was exercised)
**Branch:** `swarm/v65-native-dock-quickchat` · **Base:** `6041055`
**Owner:** `w57-native-dock-quickchat`

## Scope

Only these files are touched:

- `packaging/macos/native/ShallHost.swift` — `applicationDockMenu`, one floating `NSPanel` Quick Chat surface, an opt-in Carbon `RegisterEventHotKey` shortcut, and loopback-only account/target/prompt calls.
- `apps/local-runtime/test/v65-native-dock-quickchat.test.js` — new static/source-contract tests (9 tests).
- `docs/implementation/workstreams/v65-native-dock-quickchat.md` — this handoff.

**Not modified:** `apps/local-runtime/src/**`, `v3-client.js`, `app.js`, `scripts/build-macos-native-host.sh`, `scripts/shall.mjs`, other docs, the packaging template, installer, owner profile, or port 3995. Nothing was merged or pushed; no app was launched; the build went to a temp `--output` directory with **no profile staged**.

## What is implemented

### Dock application menu (`applicationDockMenu`)

Returned fresh from the delegate on every Dock menu open; `autoenablesItems = false`, explicit `isEnabled`, every action is an `@objc` method on `AppDelegate` with `target = self`.

| Item | Behaviour |
| --- | --- |
| **New Chat** | Route `experience=chat&view=chat` with no `conversationId` → fresh conversation in the target project. |
| **New Coding Session** | Route `experience=code&view=code`. |
| **New Game** | Route `experience=game&view=game` (Game Studio). |
| **Recent Projects** | Submenu of at most **5** projects, only after a verified signed-in session (see below). |
| **Show Progress** | Route `view=progress`. |
| **Action Required** | Route `view=actions`. |
| **Pause/Resume Work** | **Visibly disabled** — the canonical `scripts/shall.mjs` has only `status/start/stop/restart/doctor/logs/help`; there is no pause or resume verb. No new CLI verb or scheduler was invented. |
| **Remote Control** | Route `view=remote`. |
| **Settings…** | Route `view=settings`. |
| **Quick Chat…** | Opens/raises the floating panel. |
| **Quick Chat Hotkey** | Submenu: Off (default), `⌥ Space`, `⌃⌥ Space`, `⌘⇧ Space`; radio state + failure note. |
| **Quit Shall Control Center** | Writes a host-log line then `NSApp.terminate(nil)` — the exact Cmd+Q / existing canonical stop path. |

All navigation destinations are disabled unless the host is `phase == .ready`, `hasLoadedWorkspace`, and not stopping/terminating/alerting. **Same host/window/navigation:** the action builds `config.workspaceURL` + query (`workspaceId`, `experience`, `view`, `projectId`), re-checks it with the existing `isAllowedWorkspaceURL`, calls the existing `showMainWindow()` and loads it in the **same single `WKWebView`**. No second WKWebView, no `NSWindow`, no JS evaluation/bridge, no shell. The existing Cmd+Q/Cmd+W menus, main menu, single status item, single-window behaviour and profile parsing are untouched.

### Account and recent-project context (fail-closed)

- The native host reads the first-party session cookie from the **shared WebKit cookie jar** (`WKWebsiteDataStore.default().httpCookieStore.getAllCookies`) and forwards only cookies for the exact loopback host `127.0.0.1` / matching request path to its own URLSession request. Cookies are never logged, stored or written anywhere.
- `GET /api/v1/auth/status` → only when `signedIn == true` does it call `GET /api/v1/auth/me` (`principal.displayName`, `email`).
- Only then: `GET /api/v1/workspaces` → `GET /api/v1/projects`; projects whose `workspaceId` is not a returned workspace are dropped; the first **5** (server order: newest first) are kept.
- Any non-signed-in state (`signedOut`, `unavailable`, `checking`, legacy/unconfigured local-only runtime) is rendered as neutral copy (`Account: Not signed in` / `Checking…` / `Status unavailable`, `Target: —`, menu note `Sign in to Shall to see recent projects`). It never falls back to legacy bootstrap data and never shows project names. This is stricter than the web client's legacy local-only mode on purpose.
- The target project prefers the server's `active: true` project, else the first returned project. `New … / Show Progress / …` use this target; clicking a recent project uses that project. When no authorized target is loaded yet the action waits for the in-flight context read (pending destination) or simply shows the main window — it never guesses a workspace.
- Context is refreshed after `/v3` loads, on app activation, on status-menu open, on Dock-menu open (for the next open — the returned menu is synchronous from the last verified snapshot), after panel show and on API success. Stale completions are ignored via a serial; lifecycle transitions abandon in-flight reads.
- `AppDelegate` also observes the shared `WKHTTPCookieStore` (`cookiesDidChange`). A sign-in/sign-out cookie change immediately drops cached account/project names (`checking`, empty projects, no target), invalidates the in-flight read serial and re-asks `/auth/status`, so stale signed-in names are not kept after sign-out.
- Requests use a dedicated ephemeral `URLSession` (no shared cookie storage, `httpShouldSetCookies=false`, no cache, no proxy), same `NoRedirectDelegate` no-redirect policy, 4 s request timeout, 256 KiB response cap, and `config.loopbackAPIURL(path:)` accepts only `/api/v1/...` paths (no query/fragment/`..`).

### Floating Quick Chat panel

- A private `QuickChatPanel: NSPanel` (`titled`, `closable`, **`nonactivatingPanel`**), `isFloatingPanel = true`, `level = .floating`, `hidesOnDeactivate = false`, `becomesKeyOnlyIfNeeded = false`, joins all Spaces / full-screen auxiliary, released-when-closed false. Only one panel instance is lazily created; **there is no second WKWebView and no web content**.
- Shows verified account (`Account: name · email`) and target (`Target: project · workspace`), honest `currentRuntimeReadout()` text, a 4000-character capped multi-line prompt editor, status line and buttons: **Queue Next** (⌘↩), **New**, **Paste**, **Status**, **Pause**, **Open in Shall**.
- **Queue Next** (owner click / ⌘↩ only) → `POST /api/v1/prompts` on loopback with `projectId`, trimmed `promptText`, title = first line prefix(100), `mode: "ask"`, `priority: "medium"`, `permissionMode: "auto"`, `queueOnly: false`, fresh `commandId` UUID. It is disabled unless `phase == .ready`, signed in, target loaded, not busy. Success clears the editor and shows the returned id / queue position / status.
- **New** clears the editor (nothing sent). **Paste** is the only place `NSPasteboard.general` is read — only on the explicit click, never at open/refresh; content is not logged. **Status** does `GET /api/v1/prompts/:id` (last prompt queued from Quick Chat). **Pause** does `POST /api/v1/prompts/:id/pause` with `projectId` and is enabled only for the last prompt whose known status is `queued` (the API supports pause for queued work only; resume stays in Shall — the prompt shows "Resume it in Shall when ready"). Errors show the server's message/HTTP code.
- **Open in Shall** closes the panel, shows the window and navigates the single WKWebView to the target project's chat route (or, when unavailable, runs the existing ensure path).
- **Escape** is handled in the panel (`performKeyEquivalent` keyCode 53 + `cancelOperation`) and in the input `NSTextView` subclass (`keyDown` 53), closing the panel and restoring focus to the previous app via `NSRunningApplication.activate(options: [])` (or the main window if the host was active). The previous frontmost app is captured at show time.
- **Lock/sleep:** `showQuickChatPanel` checks `CGSessionCopyCurrentDictionary()["CGSSessionScreenIsLocked"]` and refuses to show; `NSWorkspace` `sessionDidResignActiveNotification`, `screensDidSleepNotification`, `willSleepNotification` close a visible panel. (No `NSDistributedNotificationCenter`.)
- No background clipboard access, no screen capture APIs, no screen recording permission, no JS bridge, no shell. Prompt text is never logged.

### Opt-in configurable app-wide hotkey (Carbon)

- `import Carbon`; uses `InstallEventHandler(GetApplicationEventTarget(), …)` for `kEventClassKeyboard` / `kEventHotKeyPressed`, `GetEventParameter` (`kEventParamDirectObject` / `typeEventHotKeyID`), `RegisterEventHotKey(UInt32(kVK_Space), modifiers, EventHotKeyID(signature: 0x5143_4854, id: 1), GetApplicationEventTarget(), 0, &ref)` and `UnregisterEventHotKey`.
- **Off by default.** Preference is `UserDefaults.standard` key `shall.quickChat.hotkey` (values `off`, `option-space`, `control-option-space`, `command-shift-space`); missing/unknown value = `.off`, and no hotkey is registered until the owner picks one in the Dock submenu. Choice is persisted on selection and applied immediately (unregister then register).
- Presets: `⌥ Space`, `⌃⌥ Space`, `⌘⇧ Space`. If registration fails (e.g. shortcut owned by another app) a `quickChatHotKeyFailure` note appears in the submenu and an informational alert is shown; nothing is claimed as registered. Success/failure is logged without any key content.
- The Carbon handler async-dispatches to the main queue and toggles the panel (close/restore focus if visible, else show). It is guarded by launch/terminating/stopping/pending/alert state.
- **No global key monitor** (`addGlobalMonitorForEvents`, `addLocalMonitorForEvents`, `CGEvent`, `NSEvent.add*`), no new `Timer` (still exactly one host UI timer), no new `Process`. The shortcut requires no Accessibility permission and adds no login helper.

## Build

```bash
bash scripts/build-macos-native-host.sh --output /tmp/shall-native-dock-quickchat-build-232022
```

Run from this worktree on macOS 27.0.1 arm64 (`swiftc` 6.4.2, Node 24.15.0). Same script (unmodified) compiled with `-O -whole-module-optimization -swift-version 5 -strict-concurrency=minimal -target arm64-apple-macos13.0 -framework AppKit -framework WebKit`; Carbon auto-links from `import Carbon` without a build-script change. Generated `Info.plist` passed `plutil -lint` (`LSUIElement=false`), ad-hoc `codesign --verify --deep --strict` passed (`valid on disk` / `satisfies its Designated Requirement`).

- Output: `/tmp/shall-native-dock-quickchat-build-232022/Shall Control Center.app`
- **Executable SHA-256:** `ab377f115d6731d0b320acb82513cb14c09907a037427c9345bf03671130d016` (recomputed with `shasum -a 256`)
- **Profile config: not staged.** No runtime, CLI, health probe or port was touched; owner port 3995 was never contacted.
- `--check-config` with a temp profile: `configuration ok`, port/root/log printed, exit 0 (no window/network/runtime started).

## Verification

| Check | Result |
| --- | --- |
| `node --test apps/local-runtime/test/v65-native-dock-quickchat.test.js` | PASS — **9/9** |
| `node --test apps/local-runtime/test/v63-native-host-static.test.js apps/local-runtime/test/v63-native-menubar.test.js` | PASS — **18/18** (legacy contracts still green) |
| `node --test apps/local-runtime/test/v64-package.test.js apps/local-runtime/test/v63-installer.test.js apps/local-runtime/test/v63-runtime-profile.test.js` | PASS — **20/20** |
| `node --test apps/local-runtime/test/v63-*.test.js apps/local-runtime/test/v64-*.test.js apps/local-runtime/test/v65-*.test.js` | PASS — **123/123**, 0 failed |
| `bash scripts/build-macos-native-host.sh --output /tmp/...` | PASS — source compiled clean (no warnings), plist/signature OK, SHA-256 above |

Coverage added (all static, no GUI): Dock item titles/selectors/targets and disabled pause entry; canonical Quit; loopback route URL construction with `isAllowedWorkspaceURL`, same window `showMainWindow` + `webView.load`, no second WKWebView/NSWindow/JS; auth-status→signedIn→auth/me→workspaces→projects ordering and neutral signed-out branches; top-5 cap / workspace filter; no account/project/prompt text in host logs; NSPanel flags and all six buttons + ⌘↩; rate-limited prompt (4000) and POST body; single clipboard read only in the Paste action; no screen capture; Escape in panel and text view; restore-focus via `previous.activate(options: [])`; lock check + workspace sleep/lock notifications; Carbon register/unregister/event handler; default-off UserDefaults preference and presets; no global monitors, still one timer/Process/`runCLI` count; unchanged menus/status item/Cmd+Q/Cmd+W; handoff.

## Limits and intentionally unverified work

- **No live UI pass.** The app was compiled to a temp bundle but not launched. The Dock menu was not opened/clicked, no recent-project menu was observed, the panel was not rendered, no physical hotkey was pressed, and Escape/focus restoration, lock handling and Carbon registration success were **not interactively tested**. These are source contracts only; a manual isolated-profile pass is required before calling this release-verified. In particular, Carbon registration may fail if `⌥ Space` is owned by another app — the failure path is implemented, but which shortcut is actually free on this Mac was not tested.
- **Panel key focus while another app is frontmost** relies on `nonactivatingPanel` + `orderFrontRegardless()` + `makeKey()` and was not interactively confirmed.
- **Canonical CLI has no pause/resume.** The Dock entry is visibly disabled; the Quick Chat **Pause** button uses the existing HTTP `/api/v1/prompts/:id/pause` route for the last queued prompt only. There is no native resume action (the runtime has no prompt resume route; resume stays in Shall). No app-wide pause/resume was added.
- **Recent projects are a cached snapshot.** `applicationDockMenu` returns synchronously from the last verified context; a refresh started while opening is for the next open. On first launch the menu may show `Checking account…` until `/v3` has loaded and the async auth/workspace read completes.
- **Legacy/unconfigured local-only runtimes** are treated as neutral signed-out for native Dock projects/Quick Chat (stricter than the web client). A signed-in session is required to list projects or queue from native surfaces.
- **Auth is whatever the runtime's `/auth/status` + `/auth/me` report**; this host forwards the shared WKWebView session cookie and does not add a new auth mechanism. It does not read page localStorage or evaluate JS.
- **Prompt submission uses the runtime's existing POST `/api/v1/prompts`** with default ask mode; it does not pass attachments, model selection or project context beyond `projectId`/`conversationId`-less new prompt. Manual-approval / permission outcomes are shown as the server's returned status/error text only.
- **No installer or packaging change.** The build script and installed app template were not modified; integration is for the Lead. No merge, no push, no main edits.
- Ad-hoc signing only, as before; notarization/Developer ID/App Store are out of scope.
