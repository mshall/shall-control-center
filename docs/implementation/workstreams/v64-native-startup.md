# V6.4 D05/D07 — native macOS host: opt-in Launch at Login + bounded automatic runtime recovery

**Worker:** w124-native-startup · **Branch:** `swarm/v64-native-startup` · **Base:** `bdc0f7b`
**Timeline:** tree-4f4d64d567ae884a · task v64-native-startup
**Status:** BUILT + STATIC_TESTED (Swift host source, Node source-contract tests, temp `--output` swiftc build). **Not merged or pushed.**
**Evidence labels:** BUILT (temp `--output` build + ad-hoc sign), STATIC_TESTED (source-contract tests). No live Login Item approval/registration, no real sign-in login launch, no crash injection, no automatic-recovery timing and no lock/unlock event was observed in a running window.

Scope files changed:

- `packaging/macos/native/ShallHost.swift` (D05 + D07 wiring)
- `apps/local-runtime/test/v64-native-startup.test.js` (new)
- `docs/implementation/workstreams/v64-native-startup.md` (new, this file)
- `apps/local-runtime/test/v63-native-host-static.test.js` (one pre-existing assertion, lead-approved)
- `apps/local-runtime/test/v63-native-menubar.test.js` (one pre-existing assertion, lead-approved)

**Lead-approved static-contract exception (only these two assertions changed):** both files previously asserted `assert.doesNotMatch(swift, /launchctl|SMAppService|KeepAlive/)` (the old "host has no login item" contract). D05 now wires `ServiceManagement.SMAppService`, which that regex can never allow. `SMAppService` was removed from each regex; `launchctl` and `KeepAlive` stay forbidden, and every other assertion is untouched. The old lines were at `v63-native-host-static.test.js:151` and `v63-native-menubar.test.js:258`.

Not modified: `scripts/build-macos-native-host.sh`, `Info.plist`, the app template, `scripts/shall.mjs`, any Node runtime module, the pure `startupPolicy.js` model, existing routes/settings/DB migrations, other tests or docs. No installed app, installed runtime, owner profile or owner runtime was touched.

---

## 1. D05 — Launch at Login (opt-in, explicit action only, honest OS state)

`import ServiceManagement` is added at the top of `ShallHost.swift`. `SMAppService` auto-links `ServiceManagement.framework`; the build script did not need a change (verified with `otool -L`).

### Defaults and call sites

| Item | Source |
| --- | --- |
| Stored opt-in | `UserDefaults.standard.bool(forKey: "shall.launchAtLogin.optIn")` — a missing key is `false`; `launchAtLoginOptIn` starts `false` |
| Launch | `applicationDidFinishLaunching` → `configureLaunchAtLogin()` — reads the stored boolean and the real OS status only |
| Menu open | `menuWillOpen` → `refreshLaunchAtLoginStatus()` — read-only status re-read |
| Status read | exactly one `SMAppService.mainApp.status` switch in `currentLaunchAtLoginStatus()` (guarded `if #available(macOS 13.0, *)`) |
| Register | exactly one call, `try SMAppService.mainApp.register()` in `enableLaunchAtLogin()` |
| Unregister | exactly one call, `try SMAppService.mainApp.unregister()` in `disableLaunchAtLogin()` |

The two mutating helpers are reachable only from `@objc launchAtLoginMenuAction(_:)`, which is exposed by exactly one status-bar menu item (`#selector(launchAtLoginMenuAction(_:))` count = 1). The item is not added to the Dock menu. `applicationDidFinishLaunching`, `configureLaunchAtLogin`, `refreshLaunchAtLoginStatus`, the timer and the notification polling never register or unregister.

`launchAtLoginActionInFlight` blocks a second register/unregister while one is in flight.

### Honest states (never inferred from the stored opt-in)

| `SMAppService.mainApp.status` | Menu title | Menu state | Explicit click |
| --- | --- | --- | --- |
| `.notRegistered` | `Launch at Login` | off | `register()`; stored opt-in set true only after success |
| `.enabled` | `Disable Launch at Login` | on | `unregister()`; stored opt-in set false only after success |
| `.requiresApproval` | `Launch at Login: Needs Approval — Open System Settings…` | mixed | opens `x-apple.systempreferences:com.apple.LoginItems-Settings.extension`; does not re-register |
| `.notFound` / `@unknown default` / macOS < 13 | `Launch at Login: Unavailable` | off, item disabled | nothing is started |
| error thrown by register/unregister | `Launch at Login: Error — View…` | off | warning alert with the localized error, then status re-read |

- `launchAtLoginStatus` is updated only from the OS status after every action. `.enabled` is never claimed from intent, and `.requiresApproval` is never shown as enabled.
- **Errors are surfaced**: a failed `register()`/`unregister()` is caught, `launchAtLoginError` is set, a diagnostic log line is written, the status-bar item becomes `… Error — View…`, and `presentLaunchAtLoginError()` shows a warning `NSAlert` (`Launch at Login could not be changed`) with the error text, a pointer to System Settings → General → Login Items, and `Open Login Items…` / `OK`.
- The helper opens the real Login Items pane URL (`x-apple.systempreferences:com.apple.LoginItems-Settings.extension`) with `NSWorkspace.shared.open`.

## 2. D07 — bounded automatic runtime crash recovery

The host still owns **one** `NSWindow`, **one** `WKWebView`, **one** `NSStatusItem`, **one** 5-second `Timer`, **one** `Process` (the canonical CLI runner) and **three** `runCLI(arguments: arguments …)` call sites (start / stop / restart). Recovery adds none of these and no new CLI command: the only canonical start remains `scripts/shall.mjs start --port <port> --timeout 30000` inside `startRuntime`.

### Flow

1. `refreshMenuBarHealthFromProbe()` — the callback of the single existing 5 s UI timer — now passes the `probeHealth` result to `observeHealthForRecovery(result)` (epoch-gated; a probe that started before a lifecycle epoch change is ignored).
2. `observeHealthForRecovery` acts only when **all** hold: result is `.unhealthy`; `phase == .ready`; `didFinishLaunching`; `!allowTermination`; `!isStopping`; `!pendingTermination`; `!alertIsVisible`; `automaticRecoveryHadHealthyRuntime` was set by a verified healthy probe / ensure success in this app run; not already waiting/in-flight/exhausted; and the session is not locked or suspended. Otherwise it returns silently.
3. `armAutomaticRecovery()` requires `config != nil` and the same gates, then uses `delay = automaticRecoveryBackoffSeconds[automaticRecoveryFailures]` = **2.0, 4.0, 8.0 s**. It increments a generation token, sets `automaticRecoveryWaiting = true`, moves `phase = .failed` (honest menu readout; keeps the existing Restart/Open gates; stops a second overlapping arm), shows the overlay copy and schedules `DispatchQueue.main.asyncAfter` — no new `Timer`, no `DispatchSourceTimer`.
4. `runAutomaticRecoveryAttempt(generation:)` rejects a stale generation, re-checks all gates and the lock, then sets `automaticRecoveryInFlight = true` and calls the existing `beginEnsure(reloadConfiguration: false)`.
5. `beginEnsure` **re-probes health first** (`probeHealth(config, timeout: 1.5)`): a still-healthy runtime is reused (`finishEnsureReady`) and only an `.unhealthy` result calls `startRuntime` → canonical `start` CLI → the existing bounded 10-probe health gate. Recovery therefore never spawns a runtime without a fresh unhealthy probe, and the canonical CLI itself refuses a second managed instance (exit code 3, `already running`) when a healthy managed process is found.
6. `finishEnsureReady` on success calls `noteAutomaticRecoveryRecovered()`: resets failures/exhausted/waiting/paused flags, logs the count, hides the recovery menu line; `automaticRecoveryHadHealthyRuntime` is set true again.
7. `failEnsure` intercepts **only** when `automaticRecoveryInFlight` is true: it clears `operationToken`, calls `noteAutomaticRecoveryAttemptFailed(message)` and returns before the modal `presentStartupFailure`/`NSAlert` path. The failure handler increments `automaticRecoveryFailures`, logs the clipped detail, and:
   - while `failures < 3`: sets `phase = .failed` and calls `armAutomaticRecovery()` for the next 4 s / 8 s slot;
   - at `failures == 3` (`!< automaticRecoveryMaxAttempts`): sets `automaticRecoveryExhausted = true`, clears waiting, bumps the generation, shows `Automatic recovery stopped after 3 attempts. Use Restart Shall or Open Shall from the menu bar to try again.` on the overlay, logs the stop and sets the menu line `Recovery: stopped after 3 attempts — use Restart Shall`. No further attempt is scheduled.
8. A non-recovery failure (startup, manual restart, manual Open/activation after exhausted) still uses the existing `failEnsure` → `presentStartupFailure` Retry/Show Logs/Quit alert.

The Swift constants are kept aligned with the pure V6.3 model (`packages/shall-product/src/startupPolicy.js` `RECOVERY_LIMITS`): max 3 automatic attempts, base 2 s, exponential 2/4/8 s. The new test imports `RECOVERY_LIMITS` and compares both values, so drift fails the test. The pure module itself is unchanged.

### State, overlay and menu readout

New in-memory state: `automaticRecoveryFailures`, `…InFlight`, `…Waiting`, `…Exhausted`, `…HadHealthyRuntime`, `…SuspendedForSession`, `…PausedBySession`, `…LastFailure`, `…Generation`. **None of it is persisted**; a host relaunch starts with a clean, off recovery budget (the crash-loop breaker is not durable across app restarts — see Limits).

| State | Overlay (`showOverlay`, `busy: false`) | Status-bar line (`statusRecoveryItem`, disabled) |
| --- | --- | --- |
| scheduled, attempt 1/2/3 | `The local runtime is unavailable. Automatic recovery attempt N of 3 starts in X seconds…` | `Recovery: attempt N of 3 scheduled…` |
| attempt running | existing ensure overlay (`Starting the local runtime…` etc.) | `Recovery: attempt N of 3 in progress…` |
| paused by lock/inactive session | `Automatic recovery is paused while the session is locked. It resumes after unlock.` | `Recovery: paused while the session is locked` |
| exhausted | `Automatic recovery stopped after 3 attempts. Use Restart Shall or Open Shall from the menu bar to try again.` | `Recovery: stopped after 3 attempts — use Restart Shall` |
| normal / recovered | — | item hidden (`isHidden = true`, title `""`) |

`statusRecoveryItem` is created in `buildStatusItem()` directly under the runtime state line, is disabled, and is hidden until `automaticRecoveryMenuTitle()` returns non-nil; `refreshMenuBarPresentation()` sets its title and hidden flag. No new `didSet` observers were added (the 7 existing ones are unchanged).

### User intent, stopping and lock gating

- **Quit**: `applicationShouldTerminate` writes `termination requested` and then calls `resetAutomaticRecoveryState(forgetHealthyRuntime: true)` before the existing stop path. The generation bump makes any pending backoff closure inert; `isStopping`/`allowTermination`/`pendingTermination` guards in every recovery function also block it. A deliberate Quit/Stop is never auto-restarted.
- **Stop**: `beginStop(config:)` calls `resetAutomaticRecoveryState(forgetHealthyRuntime: true)` right after its guard.
- **Manual Restart**: `beginRestart(config:)` resets the same state after its guard (a successful manual restart sets `automaticRecoveryHadHealthyRuntime` again via `finishEnsureReady`).
- **Locked / inactive session**: `installQuickChatObservers` registers a second selector `workspaceSessionActivityChangedForRecovery(_:)` for `sessionDidResignActiveNotification`, `screensDidSleepNotification`, `willSleepNotification` (suspend/cancel), `didWakeNotification` and `sessionDidBecomeActiveNotification` (resume). The existing `workspaceSessionWillSleepOrLock(_:)` handler is untouched (its exact source shape is still asserted by v65). On resign/sleep a pending backoff is cancelled (`automaticRecoveryWaiting = false`, generation bump, `automaticRecoveryPausedBySession = true`); the due attempt also re-checks `systemSessionIsLocked()` and pauses instead of starting. `resumeAutomaticRecoveryAfterSessionReturns()` re-arms only after wake/unlock from the paused state, keeping the same failure counter/budget. Nothing starts while locked.
- **Explicit user involvement during backoff**: `beginEnsure` (Open Shall / Dock reopen / app activation) converts the pending wait into the same bounded attempt (`automaticRecoveryInFlight = true`, generation bump) instead of bypassing the counter; while paused it resumes the same budget (and returns without starting if still locked). Opening the app after exhaustion resets the bounded budget via `resetAutomaticRecoveryForManualEnsure()` (explicit re-arm); the healthy-runtime precondition stays because it was already verified.

### What the code does not do

- It does not register a login item at launch, activation, menu open, timer tick or recovery.
- It does not start a runtime while `isStopping`, `pendingTermination`, `allowTermination`, `alertIsVisible`, `phase == .ensuring`, `operationToken != nil`, `activeCLI != nil`, or while the session is locked/inactive.
- It does not auto-recover a runtime that was never verified healthy in this app run (for example an initial startup failure).
- It does not fork a recovery process, add a scheduler/daemon, run `launchctl`, persist a `KeepAlive` plist, or add a second WKWebView/window/panel/timer.
- It does not resume uncertain task effects; recovery only starts the existing runtime. The pure `startupPolicy.js` review queue/no-replay rules are not wired in the host (unchanged by this workstream).

---

## 3. Verification (observed in this worktree)

Node v24.15.0 · macOS 27.0.1 (arm64) · `swiftc` from the Xcode Command Line Tools.

```bash
node --test \
  apps/local-runtime/test/v64-native-startup.test.js \
  apps/local-runtime/test/v63-native-host-static.test.js \
  apps/local-runtime/test/v63-native-menubar.test.js \
  apps/local-runtime/test/v64-native-notifications.test.js \
  apps/local-runtime/test/v65-native-dock-quickchat.test.js
```

Result: **42 tests, 42 pass, 0 fail** (`v64-native-startup` 8 + `v63-native-host-static` 9 + `v63-native-menubar` 9 + `v64-native-notifications` 7 + `v65-native-dock-quickchat` 9).

The 8 new source-contract tests cover:

1. opt-in default off (`shall.launchAtLogin.optIn`, bool read, `= false`), read-only launch wiring, exactly one register / one unregister / one status call site, mutating helpers reachable only from the single status-bar action selector, status-bar-only item, in-flight guard;
2. real OS status mapping (`enabled` / `requiresApproval` → needs approval / `notRegistered` / `notFound` → unavailable / unknown → unavailable), honest titles + `.on`/`.mixed`/`.off`, approval opens Login Items instead of re-registering, unavailable disabled, caught register/unregister errors → log + menu error state + warning alert, System Settings Login Items URL;
3. automatic recovery only after a previously healthy runtime: `HadHealthyRuntime` gates, `phase == .ready` + termination/stopping/alert gates, epoch-gated observation only from the single timer probe completion, max 3 and backoff 2/4/8 aligned with `RECOVERY_LIMITS`;
4. bounded retry: delay index by failure count, generation token, `asyncAfter`, status/overlay copy, failure counter increment, exhaustion at 3 with no further arm, `failEnsure` interception before the modal alert, success reset;
5. one-window/one-webview/one-timer/one-Process invariants (counts), single canonical `start` command, `beginEnsure` health-first probe then canonical start only on unhealthy, paused/backoff resume within the same budget;
6. Quit/Stop/Restart reset (`forgetHealthyRuntime: true`), generation invalidation, lock/sleep observer registration + suspend/pause, due-attempt lock re-check, resume only from paused and unlocked, untouched Quick Chat handler;
7. overlay + status-bar recovery line (`statusRecoveryItem` hidden by default, title set in presentation), existing menu items unchanged, no alert/bridge/shell/daemon in the recovery section;
8. handoff records the scope, both lead-approved assertion edits, the branch/base/tree/task, compile evidence and honest own limits.

Compile (temp output only; no `--config`, so no profile is staged and the app was **not launched**):

```bash
bash scripts/build-macos-native-host.sh --output /tmp/shall-w124-native.BTj4nG/build
```

- exit 0, **0 warnings / 0 errors**
- built `/tmp/shall-w124-native.BTj4nG/build/Shall Control Center.app`
- executable SHA-256 `2e6fde5b6ab0d07aa2759b51c91c19fb7d9dd45b096d7e0e2a22fd850289cd64`
- `codesign --verify --deep --strict` passed; ad-hoc signature only; `plutil -lint` passed inside the script
- `otool -L` shows `/System/Library/Frameworks/ServiceManagement.framework/Versions/A/ServiceManagement` (auto-linked by `import ServiceManagement`; build script unchanged)
- the installed app and owner runtime were not touched.

## 4. Limits and honest non-claims

- **Not verified live:** the Login Item registration/approval states, the real sign-in launch, the automatic crash-recovery window and the lock/unlock suppression were not tested or exercised in a running window.
- **No live Login Item test.** No `register()`, `unregister()`, `requiresApproval` approval flow, System Settings click or `.notFound` state was exercised on this machine; no real sign-out/sign-in login launch was observed. D05 acceptance stays **Pending** until that is observed on an installed, signed bundle.
- **No live crash-recovery test.** No runtime was killed, no health loss was injected, no backoff timer fired and no automatic `start` was observed in a running window. Lock/unlock and sleep/wake events were not observed either. D07 acceptance stays **Pending**.
- Source-contract tests are static: they assert the presence/shape/ordering of Swift code and the aligned pure-policy constants; they do not execute the Swift branches, timers or `SMAppService` calls. No GUI/screenshot/interaction evidence exists.
- Recovery state is in-memory only: closing/relaunching the host resets the bounded attempt budget/exhausted state. Durable crash-loop protection across host restarts is not provided here (`startupPolicy.js` persistence is not wired).
- Recovery reuses the existing health-first ensure flow; there is no explicit runtime PID-level supervisor. The no-duplicate guarantee relies on the fresh unhealthy probe plus the canonical CLI's own "already running" refusal (exit 3), not on a new lock.
- `launchAtLoginOptIn` is stored intent only; the menu reads the real OS status every time. No settings UI, policy-document serialization or `evaluateLoginStatus`/`planInterruptedTaskResume` wiring is added.
- Not merged, not pushed. Two legacy static-contract assertions were relaxed only for `SMAppService` (lead-approved); `launchctl`/`KeepAlive` remain forbidden.
