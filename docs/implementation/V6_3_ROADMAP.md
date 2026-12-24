# Vanthor V6.3 — macOS Dock launch, background work and recovery

**Status:** active program merged into the V2–V6.2 roadmap at baseline `ae9bee8` / integration `0046b9b`, branch `maturation/safety-foundation-2026-12-21`. V6.3 priorities govern the installed macOS app, runtime authority, window/Dock lifecycle, background work, crash recovery and installer migration. Private owner brief paths and personal paths are excluded from this distributable summary.

## Owner acceptance contract

After a deliberate full Quit, one click on the correct pinned Dock icon must start/reuse the one authoritative local runtime, wait for readiness, and open the working Shall UI without Terminal or manual server startup. Warm click restores/focuses the existing window without a second runtime/scheduler. Close window with background enabled keeps approved work running. Cmd+Q is a deliberate full shutdown that stays stopped until explicit launch or enabled login launch. Login startup and crash recovery are separate; Dock click works with both off. Never claim Yes until the exact cold Dock path is observed on the installed app.

## Verified baseline (2026-12-21, non-sensitive)

- Active development root is `/Users/shall/Documents/Peraonal/Work/ShallControlCenter` (spelling preserved). Remote `mshall/shall-control-center` (since renamed `mshall/vanthor`); branch above. Current installed local launcher bundle: `~/Applications/Shall Control Center.app`, bundle id `com.shall.controlcenter.personal`, executable `Shall`; config file `Contents/Resources/runtime-config` had `SHALL_ROOT` pointing to active checkout, `SHALL_NODE_BIN=/usr/local/bin/node`, `SHALL_PORT=3995`.
- Existing launcher shell at `packaging/macos/Shall Control Center.app/Contents/MacOS/Shall` computes `APP_ROOT` with THREE parent traversals (`../../..`) from Contents/MacOS, resolving to the directory CONTAINING the .app and looking for `~/Applications/Contents/Resources/runtime-config` — confirmed defect. It also suppresses CLI output to `/tmp/shall-macos-app-launch.log` and opens default browser externally; it is an interim wrapper, not native Dock/window lifecycle.
- Existing pinned Dock target remains the Chrome app shortcut at `~/Applications/Chrome Apps.localized/Shall Control Center.app`, bundle id `com.google.Chrome.app.bpmfckkdbffblamdhgppcgdmhngbicea`. It only opens `http://127.0.0.1:3995/`; repairing the local launcher alone does not change that pin. Pinned target must be verified separately; manual owner Dock re-pin may be required.
- Runtime health on loopback 3995 was OK (`status:ok`, app Shall Control Center (the product name at the time; now Vanthor), version 0.1.0) during baseline; existing owner runtime was left untouched. CLI authority is `scripts/shall.mjs` (lock + metadata + command/health identity); generic default port is 3985 while configured profile is 3995 — precedence must make the configured profile win.
- No V6.3 acceptance scenario is marked Passed yet. Genuine Dock cold-start must be observed after installing the native app; Launch at Login must be tested separately through actual sign-in if claimed.

## Workstreams (exclusive swarm branches)

| ID | Workstream | Exclusive ownership | Status |
|---|---|---|---|
| w32 | Runtime profile/precedence + single-runtime CLI | `scripts/shall.mjs` + new tests/handoff | merged `2bbcd6d` as `d6d91fd` |
| w33 | Native Swift/AppKit WKWebView host + build script | new `packaging/macos/native/**`, `scripts/build-macos-native-host.sh` + test/handoff | merged `9ee84ec` as `11b7f47` |
| w34 | Launcher bundle-root fix + safe staging installer | packaging launcher/installer/README + new tests/handoff | merged `a1d95f2` as `5d5d8be` + reuse/native integration fixes `60f7193`,`6efb9aa`,`683c72d` |
| Lead | baseline/roadmap, integration, actual staged/installed app, Dock/one-click acceptance, evidence | main checkout | active |

## Required implementation sequence

1. Fix bundle-root defect and config validation; configure effective 3995 profile; preserve old app/data before replacing.
2. Centralize runtime decisions in CLI; build native AppKit/WKWebView host; install staged then promoted bundle; verify source and installed bundle separately (spaces/Unicode/minimal PATH).
3. Verify cold/warm/reopen/minimize/hide/close-window/Cmd+Q/Cancel paths with isolated temp profile+port where disruptive; never stop owner's active runtime just for tests. Real installed-app verification against 3995 happens only when safe/authorized.
4. Verify Dock pinned target, Finder location, icon/app identity, old Chrome shortcut availability/rollback; if manual Dock drag/re-pin is required, provide owner steps and keep row Blocked until observed.
5. Add Settings → General → Startup & Background, menu-bar status, diagnostics, login-item registration status, crash-loop/recovery controls aligned with V6.2 Settings; preserve existing preferences. Record actual login status and separate real sign-in result.
6. Full 18-case acceptance register `V6_3_ACCEPTANCE_REGISTER.md`; report exact branch/commit, installed path, Dock target, endpoint, confirmed settings and unresolved manual actions.

## Definition of done

Working installed application + source changes + tests + actual evidence + short owner guide/rollback. Report final answer to “After I fully quit Shall, can I reopen it with one click on the pinned Dock icon?” as Yes only after observing exact cold-start one-click path (or honest Blocked/manual step). Launch at Login needs real sign-in observation separately.
| w37 | Diagnose Shall runtime evaluator | new `runtimeDiagnostics.js` + tests/handoff | merged `ccd9c49` as `6f130c2`; w41 API/UI merged `9a70b9d` |

Menu-bar status integration w40 merged `9fa4e67` via merge `12dd61b` (CP-202); installed app rebuild pending.
