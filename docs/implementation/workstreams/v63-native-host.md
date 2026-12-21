# V6.3 Native macOS Host — AppKit + WKWebView over the canonical runtime

**Status:** BUILT · STATIC_TESTED · SMOKE_TESTED (isolated temp profile; not merged, installer not integrated)
**Branch:** `swarm/v63-native-host` · **Base:** `0046b9b`
**Owner:** `w33-native-host`

## Scope

New files only:

- `packaging/macos/native/ShallHost.swift` — native AppKit host, one `NSWindow`, one `WKWebView`, canonical CLI lifecycle.
- `scripts/build-macos-native-host.sh` — `swiftc` build, approved icon copy, generated `Info.plist`, local ad-hoc signing.
- `apps/local-runtime/test/v63-native-host-static.test.js` — source/contract tests.
- `docs/implementation/workstreams/v63-native-host.md` — this handoff.

**Not modified:** existing packaging template, `packaging/macos/README.md`, `scripts/install-macos-app.sh`, `scripts/shall.mjs`, `app.js`, `v3-client.js`, installers, and any existing docs. The staged app under `packaging/macos/native/build/Shall Control Center.app` is a verification artifact, not a tracked deliverable.

## What is implemented

- **Runtime profile.** Reads `Contents/Resources/runtime-config`, or an explicit `--config <path>` / `--profile-config <path>` / `--config=<path>` / `SHALL_HOST_CONFIG`. Required keys: `SHALL_ROOT`, `SHALL_NODE_BIN`, `SHALL_PORT`. Optional isolated-state keys: `SHALL_DATA_DIR`, `SHALL_STATE_DIR`, `SHALL_RUN_DIR`, `SHALL_LOG_DIR`.
- **Shell-style parser without a shell.** Supports `KEY=VALUE`, `export`, single quotes, double quotes, backslash escapes, whitespace and comments. It rejects unknown, duplicate, empty-required, relative, non-executable and out-of-range values, plus unresolved shell expansion. Required paths must be absolute. The root must contain `scripts/shall.mjs` and `apps/local-runtime/src/server.js`.
- **No ambient profile redirection.** The child environment is rebuilt from the parsed profile; inherited `PORT`, `SHALL_HOST`, `SHALL_ROOT`, `SHALL_NODE_BIN`, `SHALL_PORT` and `SHALL_*_DIR` values are removed. The canonical CLI runs with `SHALL_ROOT` as cwd and that profile environment, so stop/start act on the same state directories.
- **Health gate.** Uses fixed `http://127.0.0.1:<port>/api/v1/health` with an ephemeral, non-proxied `URLSession`, no cache, no redirects (redirects are refused), a short timeout, and strict JSON identity: `status == "ok"`, `app == "Shall Control Center"`, non-empty `version`, and response URL == the exact loopback health URL. A 64 KiB payload cap is applied.
- **Canonical start only.** If health is not verified, runs `node scripts/shall.mjs start --port <port> --timeout 30000` with cwd `SHALL_ROOT`. It never spawns the server directly. The CLI process has a 40 s watchdog (30 s CLI health bound plus margin); after it settles, at most 10 one-second health probes with 350 ms spacing. `/v3` is requested in the single `WKWebView` only in the success path after verified health.
- **One native window.** AppKit window with a `WKWebView` and a native starting/checking/stopping overlay. `applicationDidBecomeActive` and `applicationShouldHandleReopen` show/unminimize the window and re-verify health; if unhealthy they re-enter the same canonical start path. Hidden/minimized windows are restored with `makeKeyAndOrderFront` / `deminiaturize`.
- **Menus.** Standard application menu (About, Hide, Hide Others, Show All, Services, Quit `⌘Q`), File → Close Window (`⌘W`), Edit (Undo/Redo/Cut/Copy/Paste/Select All), and Window (Minimize `⌘M`, Zoom, Bring All to Front). Close calls `NSWindow.performClose:`; `applicationShouldTerminateAfterLastWindowClosed` is `false`, so closing the window leaves the detached runtime and the app alive. There is no auto-restart on terminate/crash.
- **Deliberate quit.** `applicationShouldTerminate` returns `.terminateLater`. If startup work is in flight, termination waits for that bounded operation to settle. It then runs `node scripts/shall.mjs stop --timeout 10000 --json` with the same profile cwd/env, a 15 s watchdog, and no `--force`. On exit code 0 it confirms health is no longer healthy (at most 6 probes); only then does it reply `true` and exit. A nonzero exit, timeout, helper signal, stop failure, or still-healthy endpoint replies `false`, keeps the app open, and shows Retry Stop / Show Logs / Keep Open. The canonical CLI itself does the PID metadata/command/health verification; the host never signals a runtime PID directly.
- **Failure UI.** Startup/config/navigation failure uses a native sheet with **Retry**, **Show Logs**, and **Quit**; the message lists the runtime log path (when known) and the host log path. **Show Logs** reveals the logs in Finder. Stop failure uses **Retry Stop**, **Show Logs**, and **Keep Open**. Retry reloads the profile and restarts the bounded health/start flow. Host diagnostics append to `~/Library/Logs/Shall Control Center/native-host.log` (mode 0600 directory/file when created).
- **Links and bridge boundary.** Same-origin (`http://127.0.0.1:<port>`) navigations stay in the one web view. Main-frame external http(s) URLs and all new-window requests (`target=_blank` / `window.open`, including same-origin ones) are cancelled in WebKit and opened with `NSWorkspace.shared.open`; non-http(s) schemes and third-party subframes are blocked. `createWebViewWith` always returns `nil`; no second web view is created. There is no `WKScriptMessageHandler`, user script, JavaScript evaluation, or generic shell bridge. Standard `alert` / `confirm` / `prompt` are implemented with native `NSAlert`s because the V3 UI uses them for owner confirmations.
- **Icon and bundle.** The build script requires the existing template `Shall.icns` to byte-equal `brand/shall-53B/derivatives/macos/Shall.icns`, copies it to `Contents/Resources/Shall.icns`, sets `CFBundleIconFile`, and the host also loads that bundle icon for `NSApp.applicationIconImage`. `Info.plist` is generated by the build script with `CFBundleExecutable=ShallHost`, bundle id `com.shall.controlcenter.personal`, version 3.1.0, minimum macOS 13.0, and local-network ATS allowance scoped to loopback.

## Build

```bash
bash scripts/build-macos-native-host.sh
# optional isolated/staged profile:
bash scripts/build-macos-native-host.sh \
  --output /tmp/shall-native-build \
  --config /tmp/shall-native-profile/runtime-config
```

Default output: `packaging/macos/native/build/Shall Control Center.app`. The script compiles with `swiftc` (`-swift-version 5 -strict-concurrency=minimal -target <arch>-apple-macos13.0`, AppKit + WebKit), lint-checks the generated plist with `plutil -lint`, removes extended attributes, signs only with `codesign --force --timestamp=none --sign -`, and verifies with `codesign --verify --deep --strict`. It requires no paid identity, notarization, network download or third-party dependency. Without `--config` the staged app intentionally has no profile and shows a configuration alert.

## Config contract

Example installed profile:

```sh
SHALL_ROOT='/absolute/path/to/ShallControlCenter'
SHALL_NODE_BIN='/absolute/path/to/node'
SHALL_PORT='3995'
```

For isolation/testing, optional absolute state overrides are accepted (matching `scripts/shall.mjs` precedence):

```sh
SHALL_STATE_DIR='/tmp/isolated-state'
# or SHALL_DATA_DIR, SHALL_RUN_DIR, SHALL_LOG_DIR
```

`--check-config [--config <path>]` validates the effective profile and prints `configuration ok`, `port=`, `root=`, and `log=` without opening a window, contacting the network, starting a runtime or writing logs. Exit 2 means invalid/missing config.

## Verification evidence

Commands were run from this worktree on macOS 27.0.1 arm64 with Swift 6.4.2 and Node 24.15.0.

| Check | Result |
| --- | --- |
| `bash -n scripts/build-macos-native-host.sh` | PASS |
| `bash scripts/build-macos-native-host.sh` | PASS — staged `.app`, `plutil` and `codesign --verify --deep --strict` passed; ad-hoc only; final executable SHA-256 `b87bced014741d370ee5c90a5ac977b5f708c99b92538d79f79d8c754d831754` |
| Staged Info.plist | `CFBundleExecutable=ShallHost`, `CFBundleIconFile=Shall.icns`, loopback ATS, minimum macOS 13.0 |
| Staged icon | Byte-equal to approved `brand/shall-53B/derivatives/macos/Shall.icns`; both SHA-256 `5dee1c570ef7b0ee9993c12b1987f280e8824255eb9a4fe02d535a734a60adb4` |
| `--check-config` valid profile | PASS — parsed quoted/escaped state dir with a space and `export` assignment; reported configured port, resolved root, canonical runtime log path |
| `--check-config` missing profile | PASS — exit 2 with a clear configuration error |
| `--check-config` invalid cases | PASS — missing port, unknown key, port 0, relative root, duplicate key, shell expansion and unterminated quote each exited 2 with a specific error; relative `--config` path also resolved correctly |
| `--config` staging + bundle default | PASS — `build-macos-native-host.sh --config <temp>` staged the profile and no-argument `--check-config` resolved `Contents/Resources/runtime-config` |
| Isolated native launch | PASS — staging app launched with temp config and port **59330**, temp state dir; canonical start reported pid 20965; health identity verified; host log recorded `workspace loaded path=/v3` |
| Healthy-runtime reuse | PASS — seeded one canonical runtime (pid 23116), launched a no-argument staged app against it; host log showed `health verified` then `workspace loaded path=/v3` with no `canonical start`; PID stayed 23116 |
| Graceful AppKit termination | PASS — `NSRunningApplication.terminate()` was used (not a physical keypress); host log recorded `termination requested` → canonical stop exit 0 with `stopped:true`, `healthVerified:true`, `removedPidFile:true` → `stop confirmed: health endpoint is no longer healthy`; host exited and temp runtime health failed |
| Owner runtime protection | The smoke profile set `SHALL_DATA_DIR`-equivalent `SHALL_STATE_DIR` under `/tmp`; PID/log/state files were created there only. Port **3995 was never probed, signalled or modified**; no existing app/installer file was edited |
| Source/contract tests | `node --test apps/local-runtime/test/v63-native-host-static.test.js` — PASS, **9/9**, 0 failed |

Representative host-log evidence (UTC; temp paths omitted):

```text
native host launched pid=<host>
configuration loaded from /tmp/.../runtime-config: port=59330 root=.../worktree
health unavailable (health request failed (NSURLError -1004)); invoking canonical start
canonical start finished: canonical CLI exited with code 0
post-start health verified version=0.1.0 after 1 probe(s)
loading verified loopback workspace path=/v3 port=59330
workspace loaded path=/v3
termination requested
canonical stop finished: canonical CLI exited with code 0
stop confirmed: health endpoint is no longer healthy
```

The final clean build was re-run without `--config`, so the staging app under `packaging/macos/native/build` contains no smoke profile. Its executable SHA-256 is `b87bced014741d370ee5c90a5ac977b5f708c99b92538d79f79d8c754d831754`. The static test does not compile Swift or require Xcode, so the default suite stays portable; compilation and smoke were run separately as above.

## Limits and not-yet-integrated work

- **Installer integration is not done.** `scripts/install-macos-app.sh` and the existing browser-wrapper template remain untouched. Installing the repo today still produces the old browser-hosted wrapper. A follow-up integration should build/stage the native host (or copy the verified staged bundle), write the profile after install, keep the approved icon, and decide whether the native host replaces the existing `Shall` script executable (the native executable is named `ShallHost`; the existing wrapper uses `Shall`). Do not ship both as competing launch paths.
- **Ad-hoc local signing only.** No Developer ID, notarization, App Store packaging, launch-at-login/agent service, updater or App Sandbox entitlement is included. Gatekeeper behavior for a distributed/transferred build is untested.
- **Smoke was an isolated launch/health/load/quit run.** A physical `⌘Q` keypress, `⌘W` window close followed by Dock reopen, hide/minimize restoration, and an actual external-link click were not driven interactively in this delegated session (desktop app approval was unavailable). Their source contracts are covered by the static tests: `performClose:`, no stop on window close, `applicationShouldHandleReopen`/`applicationDidBecomeActive`, `NSWorkspace.open`, cancel policies and single-WKWebView count. A manual UI pass is recommended before marking a release-level native-host gate verified.
- **Startup failure alert retry/log UI** is statically covered; forcing port conflict/timeout and clicking every alert button was not performed in the smoke.
- **Port fallback.** The host always targets the configured port for its verified `/v3` URL. If the canonical CLI falls back to another port because the configured port is busy, the host's bounded health check fails (the CLI output is shown in the alert) instead of navigating to an unconfigured origin. On quit the canonical stop still uses profile state, and any managed runtime it verifies can be stopped; a port-conflict recovery flow is future work.
- **Trust boundary.** The health check proves the loopback app identity/version; it is not a cryptographic attestation against another same-user local process that deliberately imitates the health JSON. The canonical CLI's stop path independently verifies PID metadata, command line and health.
- **No second runtime and no crash restart** are by construction: only `node scripts/shall.mjs start` is spawned; start is bounded/serialized by this app; stop/cancel flows never auto-start. A WebKit renderer crash triggers re-verification and reload only if health is still verified; it never restarts the runtime.

## Suggested integration checks for the Lead

1. Review the diff of the four new files only; do not merge the untracked `packaging/macos/native/build`.
2. Re-run `node --test apps/local-runtime/test/v63-native-host-static.test.js` and `bash scripts/build-macos-native-host.sh`.
3. In an isolated profile, launch the staged app, verify `/v3` loads, close the window (runtime remains), reopen via Dock (window returns/health re-verified), then Quit and confirm the temp port stops and the host log shows stop confirmation.
4. After separate installer work, run a manual GUI pass on a real owner profile.
