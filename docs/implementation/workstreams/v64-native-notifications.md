# V6.4 U03 — native macOS notification host wiring

**Worker:** w79-native-notifications · **Branch:** `swarm/v64-native-notifications` · **Base:** `2f060b8`
**Timeline:** tree-4f4d64d567ae884a · task v64-native-notifications
**Status:** BUILT + STATIC_TESTED (Swift host source and Node source-contract tests only). **Not merged or pushed.**
**Evidence labels:** BUILT (temp `--output` build + ad-hoc sign), STATIC_TESTED (source-contract tests). No live OS prompt, delivery or click was exercised.

Scope files (the only files changed):

- `packaging/macos/native/ShallHost.swift`
- `apps/local-runtime/test/v64-native-notifications.test.js` (new)
- `docs/implementation/workstreams/v64-native-notifications.md` (new)

**Not modified:** `apps/local-runtime/src/app.js`, `apps/local-runtime/src/v3-client.js`, `packages/shall-product/src/notificationPolicy.js`, the build script, `Info.plist`, existing tests or docs. The only runtime route read by this wiring is the existing project-scoped `GET /api/v1/notifications` route, read-only.

## 1. What this wiring does

| Requirement | Implementation in `ShallHost.swift` | Static evidence in the new test |
| --- | --- | --- |
| Explicit opt-in only; permission requested only by a user action | Status bar and Dock menu item → `nativeNotificationsMenuAction` → `enableNativeNotificationsOnExplicitAction` → only after `authorizationStatus == .notDetermined` → `requestNativeNotificationAuthorization` → `requestAuthorization(options: [.alert])`. The single call site is in that explicit chain. | `permission is requested only from the explicit opt-in menu action…` (one `requestAuthorization` call, two menu selectors, helper call count = 2 = declaration + one call) |
| Never at startup / activation / timer / navigation / click | `applicationDidFinishLaunching` only calls `configureNativeNotifications()`: loads the stored boolean opt-in, sets `UNUserNotificationCenter.current().delegate = self`, and performs a read-only `getNotificationSettings` status query. `requestAuthorization` appears only in `requestNativeNotificationAuthorization`. | Same test: launch, configure, status refresh, timer, refresh, menu-open, click and delegate blocks contain no `requestAuthorization` |
| No automatic re-ask after denial | `.denied` branch only calls `presentNativeNotificationDeniedAlert()` (Open System Settings… / Not Now). It never reaches the request helper. `enableNativeNotificationsOnExplicitAction` requests only from `.notDetermined`; after a denied prompt the stored opt-in is reset to false. A `nativeNotificationRequestInFlight` guard stops double prompts. | `a denied permission is never auto-requested again…` |
| Generic title-only payload | Fixed `content.title = "New activity in Shall"`, `body = ""`, `subtitle = ""`, `userInfo = ["kind": "generic"]`. The in-app row's `title`, `body`, `ref_id`, `severity`, `type` and timestamps are never copied. | `the OS payload is generic, title-only, silent…` (no `row["title"]` etc.; only `row["id"]` is read) |
| Silent / no private body or resources on the lock screen | `content.sound = nil`, no attachments, `content.interruptionLevel = .passive` on macOS 12+ (build target is macOS 13), foreground `willPresent` returns `[.banner, .list]` with no sound option, `requestAuthorization` asks only for `[.alert]`. | Same test: exact body/subtitle/sound/userInfo/interruptionLevel assertions, no `.sound` in `willPresent`, only two query items (`projectId`, `unread=1`) |
| Click opens the same main window route for the generic kind, with no sensitive content | `UNUserNotificationCenterDelegate.didReceive`: only `actionIdentifier == UNNotificationDefaultActionIdentifier` and `userInfo["kind"] == "generic"` call `openMainRouteFromGenericNotification()`: `showMainWindow()` on the one existing `NSWindow`/`WKWebView`, then load `config.workspaceURL` — the plain `/v3` main route. No notification id, project id or other value is placed in the URL. If the workspace is not ready it uses the existing `beginEnsure` path (which loads `/v3`). Dismiss/other actions do nothing. | `native notifications reuse the single window…` (same window, `/v3`, no `URLQueryItem`/ids in the click handler) |
| Reuse the existing single timer and one-app model | `pollNativeNotificationsIfNeeded()` is called at the end of the existing `refreshMenuBarHealthFromProbe()` — the one 5-second `Timer(timeInterval: 5.0, repeats: true)` callback. No new timer, window, panel, webview, JS bridge, process or CLI invocation. The notification section adds none of these. | `native notifications reuse the single window…` (counts: one WKWebView, one NSWindow, one Timer, one Process, one NSStatusItem, three `runCLI` call sites) |
| Poll only after opt-in + allowed authorization | Guard: `nativeNotificationsOptIn, nativeNotificationAuthorization.allowsDelivery` plus `phase == .ready`, `hasLoadedWorkspace`, `quickChatTarget`, and no alert/stop/termination/poll in flight. | `the existing timer polls only after opt-in with allowed authorization…` |
| No private data from the existing notification API | `GET http://127.0.0.1:<port>/api/v1/notifications?projectId=<verified quickChatTarget.id>&unread=1` via the existing validated `/api/v1/` loopback path helper (new `queryItems` overload) and the existing WebKit loopback cookie header + ephemeral no-redirect URLSession. Response ≤ 256 KiB. Only opaque `id` strings matching `[A-Za-z0-9][A-Za-z0-9._:-]*` (≤128 chars) are consumed. | Same test: GET only, two query items, only `row["id"]`, `quickChatCookieHeader(forPath:)` |
| No startup spam / no duplicates | First successful poll defines `nativeNotificationSeenIds` from the current unread ids and delivers nothing (`nativeNotificationPrimed`). Later polls deliver once for any new opaque id, then union the seen set (capped at 500). One generic notification per poll batch. | Same test: `primed` guard precedes delivery; `fresh` filtering; `delivered count=` log line |
| Account switch clears native state | `cookiesDidChange` calls `resetNativeNotificationsForAccountChange()` → increments the poll serial, clears primed/seen/project state, `removeAllDeliveredNotifications()` and `removeAllPendingNotificationRequests()`. Disabling also removes delivered + pending and resets opt-in. | Same test: cookie-change call, delivered/pending removal, poll serial guard |
| Minimal controls in menu bar and Dock | Status menu: `Enable Native Notifications…` / `Native Notifications: Open System Settings…` / `Disable Native Notifications` plus `Send Test Notification`; Dock menu builds the same items. `refreshMenuBarPresentation()` updates the status item title/check state and enables the test item only with opt-in + allowed authorization. `menuWillOpen` re-reads settings (read-only). | `the status bar menu and the Dock menu expose the opt-in controls…` |
| No secrets / private text in logs | Notification-section host log lines contain only counts/statuses; no title, body, project id, cookie, email, token or password. No `print`/`NSLog` added. | Same test: every `HostLog.shared.write` line is checked; no `print`/`NSLog` in the notification section |

## 2. Permission / opt-in details

- Stored preference: `UserDefaults.standard.bool(forKey: "shall.nativeNotifications.optIn")` — a missing key is `false`; `nativeNotificationsOptIn` starts `false`.
- `configureNativeNotifications()` runs in `applicationDidFinishLaunching` after the window is created. It sets the notification-center delegate (required before launch completes for click delivery) and calls `refreshNativeNotificationPermissionStatus()` (a read-only `getNotificationSettings`). It does **not** call `requestAuthorization`.
- The single user control is `@objc nativeNotificationsMenuAction(_:)`, wired as `#selector(nativeNotificationsMenuAction(_:))` in exactly two places: `buildStatusItem()` and `buildDockMenu()`.
  - If OS status is `.denied`: alert explaining System Settings → optional `NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension"))`. Never a request.
  - If already opted in and OS allows (`.authorized`/`.provisional`): turns opt-in off and withdraws delivered/pending notifications.
  - Otherwise: sets opt-in true, reads settings, and only when OS status is `.notDetermined` calls `requestAuthorization(options: [.alert])`.
- After a denial the stored opt-in goes back to false and no further request is made automatically. `presentNativeNotificationDeniedAlert()` is only reached from a later explicit menu click (or a race where settings are already denied).
- `Send Test Notification` is an explicit item enabled only when opt-in is true and the OS status allows delivery; it sends the same fixed, generic, title-only payload.

## 3. Trigger / polling details and limits

- The only trigger source wired here is the existing project-scoped in-app notifications route `GET /api/v1/notifications?projectId=…&unread=1`, using the project id in the already-verified `quickChatTarget` (obtained by the existing `/api/v1/auth/status` → `/api/v1/auth/me` → `/api/v1/workspaces` → `/api/v1/projects` context flow). The host sends the existing loopback cookie header and never logs it.
- Poll path: `refreshMenuBarHealthFromProbe()` (the existing 5 s timer callback) → `pollNativeNotificationsIfNeeded()` → `completeNativeNotificationPoll(...)` → `deliverGenericNativeNotification(identifier:)`. Failures and non-200 responses log no body content. Only a 200 JSON `notifications` array is processed.
- The first successful poll records the current unread ids without notifying. That avoids notifying about older unread rows at launch or after an account/project reset. New ids seen on later polls produce one generic notification per batch (`shall.generic.<opaqueId>` identifier; not displayed).
- `willPresent` returns `[.banner, .list]` (no sound) so the same title-only notification is also shown while the app is foreground.
- A click only opens the plain `/v3` main route in the existing window. No per-notification detail route, no ids in the URL, no data beyond the fixed generic kind in `userInfo`.

## 4. Verification

Run in this worktree:

```bash
node --test \
  apps/local-runtime/test/v64-native-notifications.test.js \
  apps/local-runtime/test/v63-native-host-static.test.js \
  apps/local-runtime/test/v63-native-menubar.test.js \
  apps/local-runtime/test/v65-native-dock-quickchat.test.js
```

Result: **34 tests, 34 pass, 0 fail** (`v64-native-notifications` 7 + `v63-native-host-static` 9 + `v63-native-menubar` 9 + `v65-native-dock-quickchat` 9).

Temp build (no `--config` was staged; profile not included):

```bash
bash scripts/build-macos-native-host.sh --output /tmp/shall-w79-native.0601OX/build
```

- Built `/tmp/shall-w79-native.0601OX/build/Shall Control Center.app`
- Built executable: `/tmp/shall-w79-native.0601OX/build/Shall Control Center.app/Contents/MacOS/ShallHost`
- Executable SHA-256: `5bc4eeefab239d353a1c81b79c61127159b8a3a81bcbe8ce87eccb00aba28cc4`
- Ad-hoc signed; `codesign --verify --deep --strict` passed; `plutil -lint` passed.
- `import UserNotifications` auto-links `UserNotifications.framework` (verified with `otool -L`); the build script was not changed.
- `--check-config` output was not run against a live profile in this phase; the build script's verification of the temp bundle is the build evidence.

## 5. Limits and honest non-claims

- **Live OS behavior is not live verified.** No real macOS permission prompt, allow/deny choice, banner, lock-screen presentation, System Settings navigation, Notification Center entry or click was exercised. All evidence here is source-contract tests plus a compile/link/sign. The word **not live verified** is used deliberately; this cannot pass U03 end-to-end.
- **U03 remains Partial / not passed.** The pure `notificationPolicy.js` module is **not wired** to HTTP routes, UI, DB or Swift (no JS bridge in the host). Its quiet hours, grouping/dedupe windows, digest flush, authorization recheck hook, stale action snapshots/actions, cooldown and per-account notification state are not enforced by this host wiring.
- **Trigger source is narrow.** Only the current verified Quick Chat project (`quickChatTarget`, the same up-to-five-project authenticated context used by Quick Chat) is polled through the existing project-scoped `/api/v1/notifications` route. Notifications for other projects, unattributed platform notifications, or workspaces the owner has not selected are not polled. There is no per-type generic copy mapping; every notification is the single fixed title-only "New activity in Shall".
- **Click destination.** The current `/v3` client has no per-notification route/view (`v3-client.js` does not read `/api/v1/notifications`; that list exists only in the legacy shell), so a generic click lands on the plain `/v3` main route. This is deliberate: no id or private data is put in the URL and no new route was invented.
- **No action buttons / categories / grouping / quiet hours / retry.** Only the default click and dismiss are handled. The test notification is explicit and uses the same payload builder.
- **OS settings edge cases.** `UNUserNotificationCenter` may not show a prompt again after a prior denial; the host correctly routes that case to the System Settings alert instead of calling the prompt API. The exact per-app System Settings pane URL was not live verified (the Notifications settings extension URL is used).
- **No sound** by content (`sound = nil`) and passive interruption on macOS 12+; actual banner/sound behavior also depends on the owner's macOS notification settings. The host does not set a badge or play a sound.
- **Minimum macOS:** build target is macOS 13.0; `interruptionLevel = .passive` is guarded with `#available(macOS 12.0, *)`. Not compiled for or tested on older macOS.
- **Not merged or pushed.** Integration, any app.js / v3-client notification-policy route wiring, and U03 acceptance are for the lead. No files outside the three scope files were touched.
- The policy module's own doc (`v64-notification-policy.md`) still says the host is unwired; this handoff records the host-side partial wiring only, not a policy-layer change.

## 6. Scope check

`git diff --name-status 2f060b8..HEAD` after the scoped commit lists exactly:

- `M packaging/macos/native/ShallHost.swift`
- `A apps/local-runtime/test/v64-native-notifications.test.js`
- `A docs/implementation/workstreams/v64-native-notifications.md`
