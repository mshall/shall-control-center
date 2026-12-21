# Shall Control Center V6.3 — Acceptance Register (18 scenarios)

Baseline: `maturation/safety-foundation-2026-12-21`, integration `0046b9b`; no V6.3 scenario Passed yet.

| ID | Scenario | Status | Evidence / remaining |
|---|---|---|---|
| 01 | Reproduce original bundle-root error; fixed path in source + installed bundle incl. spaces/Unicode | Partial | defect confirmed; w34 installer/launcher tests 11 pass incl spaces/apostrophe/Unicode; native installed bundle resolves own config/icon and codesign valid; final installed path identity verified |
| 02 | Cold launch with no runtime: one Dock click starts one service, one working window | Partial | native installed app full quit then cold launch via LaunchServices started one runtime (77789) and loaded /v3; actual Dock click not yet observed (old Chrome pin) |
| 03 | Rapid repeated clicks + simultaneous CLI launch: one service/scheduler | Pending | w32 lifecycle/CLI + w33 single-instance/window |
| 04 | Warm launch/minimize/hide/close-reopen restores expected window, no duplicates | Partial | installed native host warm launch reused owner runtime 3995 (pid 84072) and loaded /v3 with one host; minimize/hide physical actions not driven |
| 05 | Cmd+W with running synthetic task preserves work when background enabled; background disabled safe handling | Pending | w33 + background setting; synthetic isolated runtime |
| 06 | Cmd+Q during work options; Cancel intact; confirmed quit stays stopped beyond recovery interval | Partial | actual installed app quit via Apple event with idle runtime: host gone, runtime stopped, health down; then cold launch works. Active-work confirm/Cancel and physical Cmd+Q not observed |
| 07 | After genuine full quit, reopen via actual pinned icon without Terminal; interactive Chat/Code/Game Studio | Partial/Blocked | actual installed app full quit→cold launch via LaunchServices works and loads /v3; actual pinned Dock icon still old Chrome shortcut, so NOT yet Yes for exact pinned-Dock click; Chat/Code/Game interactive after reopen not driven |
| 08 | Healthy existing service reused; different HTTP-200 service on expected port rejected untouched | Partial | w32 profile/identity tests cover reuse + metadata/command identity; specific different HTTP-200 service on expected port needs added evidence |
| 09 | Configured 3995 and CLI default 3985 cannot create duplicate services on one data profile | Partial | w32 merged (`d6d91fd`, 3 tests): profile 3995 wins over 3985, healthy existing 3995 reused even caller requests 3985 (exit 3, no spawn); installed legacy config status verified |
| 10 | Missing Node/config, moved checkout, stale PID/lock, slow startup, unavailable dependency, timeout each give useful recovery | Partial | w32 parser/validation tests + w37 diagnostics evaluator (33 tests) merged, additive health dataProfile added; no collector/HTTP/UI diagnostics route or live failure UI flow yet |
| 11 | Bounded recovery from isolated crash incl. crash loop and intentional stop; no duplicated prompt/external action | Pending | Not built yet; recovery policy + tests |
| 12 | Login startup enabled/disabled/approval pending/start minimized; distinguish simulation from real sign-in | Pending | Not built yet; real sign-in manual observation required for Passed |
| 13 | Interrupted task recovery, revoked permission, unsent draft restore, no Full Admin revival | Pending | existing runtime guards partly; V6.3 recovery verification outstanding |
| 14 | Menu bar actions match runtime; separately owned local AI survives quit | Partial | w40 merged: status item/menu actions/state/restart/logs/quit static+compile tests 18 pass; no live menu interaction; local AI ownership not verified |
| 15 | Remote continuity after window close, truthful offline after full quit, wake/reconnect | Pending | V6.2 QR/relay still partial/not wired; no real remote verification |
| 16 | Upgrade older staging install preserves data/preferences; rollback without loss | Pending | w34 backup/rollback installer tests + actual staging rehearsal |
| 17 | Actual Dock target, Finder location, bundle identity, approved 53B icon, no second persistent Chrome window | Pending | Baseline pin is Chrome app; final re-pin/location must be observed |
| 18 | No paid activation, unrelated termination, duplicate login item, unauthorized exposure, sensitive logs | Pending | Verify runtime ownership/redacted rotating logs/installer safety; no paid actions taken |

## Honest reporting rule

A syntax check, CLI start, mock or emulator does not establish manual Dock cold-start or Launch at Login. Report those separately and keep Blocked/Pending until observed. The current owner runtime on 3995 must not be stopped for tests without explicit safe scheduling.
