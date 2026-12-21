# Shall Control Center V6.0 — mandatory acceptance register

All 35 V6 end-to-end tests are tracked here. Current statuses are honest: most are
not started because the required capability does not exist yet.

| Test | Scenario | Status | Evidence / blocker |
|---|---|---|---|
| 01 | Three primary tabs visible/open/retain independent state | Partial | CP-093 browser QA: tabs render, switch Code/Game/Chat, stored primaryTab; independent full workspace state still limited |
| 02 | Chat continuity across tab switches | Partial | CP-093 verified return to chat view/composer; draft persistence/full context/scroll acceptance still pending |
| 03 | Active execution continuity across tab switches | Pending | Existing scheduler preserved; V6 tab continuity test pending |
| 04 | Permission selector + backend enforcement | Pass (prompt path) | Auto/Manual/Full Admin backend mapping; browser QA + API tests CP-095 |
| 05 | Manual mode produces reviewable proposal first | Partial | Manual is enforced read/plan/proposal only; execute/autonomous rejected with explanation. No reviewable diff/proposal approval workflow yet. |
| 06 | Auto mode avoids unnecessary approval interruptions | Pending | No V6 enforcement |
| 07 | Full Admin scoped operations | Partial | Explicit project-scoped expiring grant; API/prompt/context binding tested; local-coder per-turn recheck wired. Actual full-admin code-editing run not exercised (no local model installed in QA). |
| 08 | Permission revocation honored | Partial | Revoke removes active grant immediately; subsequent submissions fail; contract in browser/API tests. Revocation mid-provider-CLI dispatch is not interruptive yet. |
| 09 | Individual model invoked | Pending | Selector lists catalog; not wired to invocation |
| 10 | Automatic capability routing | Pending | Existing V5 router present, V6 acceptance not run |
| 11 | Model exhaustion fallback | Pending | Not implemented in V6 selector |
| 12 | Strict model selection no fallback | Partial (conversational) | Explicit local model binds capacity_json; unsupported/unavailable choices 400 with explanation; no substitution; execution-mode override wired pending actual local-model run. |
| 13 | Engine discovery/registration capabilities | Partial | Filesystem discovery + registry + configure toggle; no real engine integration verified |
| 14 | Missing engine onboarding | Partial | CP-093 real Mac discovery: Godot/Unity/Unreal not_detected; useful callout and concept/GDD workflow works without engine |
| 15 | Isolated game project creation | Pass (design scaffold) | CP-096 creates isolated data-dir game design workspace with manifest/README/GDD under explicit project; no engine project scaffold yet |
| 16 | GDD generation/traceability | Pass (draft/approval) | CP-096 deterministic 35-section GDD, traceability source/input/engine/platforms, latest-version owner approval + approver/note; no section editor/signature |
| 17 | Character creation/import | Pending | Character Studio not implemented |
| 18 | Animation apply/check | Pending | Animation Studio not implemented |
| 19 | World/environment build | Pending | World Studio not implemented |
| 20 | Gameplay movement/interaction/completion | Pending | No playable game |
| 21 | Three distinct levels | Pending | No level generation |
| 22 | Save and restore | Pending | No game |
| 23 | Game UI | Pending | No game |
| 24 | Audio | Pending | No audio studio/game |
| 25 | English/Arabic game presentation | Pending | No game localization |
| 26 | Offline behavior | Pending | No game |
| 27 | Performance measurements | Pending | No game/runtime |
| 28 | Android build | Pending | No engine/build pipeline |
| 29 | iOS project/build | Pending | No engine/build pipeline |
| 30 | Monetization sandbox | Pending | Not implemented |
| 31 | Game variants | Pending | Not implemented |
| 32 | Remote Control game review | Pending | V5 remote control exists; Game Studio review not implemented |
| 33 | Cost limit enforcement | Pass (non-charging) | CP-096 game budget $0 default, set cap, cost-checks deny above remaining without provider call, events/audit, UI modal; actual paid calls not implemented/enabled |
| 34 | Build interruption recovery | Pending | No build pipeline |
| 35 | Complete playable reference game | Pending | No playable game/build claimed |

This register is a live document: only mark a test passed after running the actual
scenario and recording evidence here and in `TEST_EVIDENCE.md`.


## V6.1 owner-approved branding addendum checks

| Check | Scenario | Status | Evidence |
|---|---|---|---|
| BR-01 | Three originals present, byte-intact, hashes match, XML-safe, viewBox/aspect/dimensions manifest-consistent | Pass | `branding.test.js`; manifest |
| BR-02 | Shared resolver theme/surface tone/mixed-tones, sizes, accessible naming/decorative, no mirror | Pass | `branding.test.js`; browser QA mixed/rtl |
| BR-03 | Shell uses official logo in light/dark/midnight/high-contrast/system live switch; collapsed mark; mobile mark; no old S welcome placeholder | Pass (browser emulation) | `v61-branding-qa.json`; screenshots |
| BR-04 | Legacy brand.json placeholder migrated with backup; custom fields/override preserved | Pass | `branding.test.js` |
| BR-05 | Branding routes serve exact MIME/bytes, manifest icon paths/sizes, PWA/SW cache migration | Pass | `branding.test.js`; `app.test.js`; browser QA cacheMigration |
| BR-06 | Icon derivatives 16/32/48/ICO/180/192/512/maskable/iconset/ICNS generated from mark; packaging Info.plist resource | Pass (static/native metadata); actual Dock/Finder presentation unverified | `branding.test.js`; build command |
| BR-07 | Pairing/remote relay serves approved mark and public assets | Pass | `v3-remote-relay.test.js` |
| BR-08 | 1440/1728/768/393/430/landscape/200% zoom; English/Arabic RTL; zero overflow/errors | Pass (Playwright emulation) | `v61-branding-qa.json`; screenshots |
| BR-09 | Actual browser-tab visual, home-screen install, PWA relaunch, real screen-reader, packaged-app Dock/Finder, GitHub README render, report/PDF branding | Pending/not verified | — |
| BR-10 | Windows/Linux/iOS/Android native icons | Not applicable (no such targets in checkout) | Roadmap/architecture |
