# Shall Control Center V6.0 — mandatory acceptance register

All 35 V6 end-to-end tests are tracked here. Current statuses are honest: most are
not started because the required capability does not exist yet.

| Test | Scenario | Status | Evidence / blocker |
|---|---|---|---|
| 01 | Three primary tabs visible/open/retain independent state | Partial | CP-093 browser QA: tabs render, switch Code/Game/Chat, stored primaryTab; independent full workspace state still limited |
| 02 | Chat continuity across tab switches | Partial | CP-093 verified return to chat view/composer; draft persistence/full context/scroll acceptance still pending |
| 03 | Active execution continuity across tab switches | Pending | Existing scheduler preserved; V6 tab continuity test pending |
| 04 | Permission selector + backend enforcement | Pending | Select visible with exact labels; backend not enforced |
| 05 | Manual mode produces reviewable proposal first | Pending | No V6 permission/plan engine |
| 06 | Auto mode avoids unnecessary approval interruptions | Pending | No V6 enforcement |
| 07 | Full Admin scoped operations | Pending | No V6 enforcement |
| 08 | Permission revocation honored | Pending | No V6 enforcement |
| 09 | Individual model invoked | Pending | Selector lists catalog; not wired to invocation |
| 10 | Automatic capability routing | Pending | Existing V5 router present, V6 acceptance not run |
| 11 | Model exhaustion fallback | Pending | Not implemented in V6 selector |
| 12 | Strict model selection no fallback | Pending | Not implemented |
| 13 | Engine discovery/registration capabilities | Partial | Filesystem discovery + registry + configure toggle; no real engine integration verified |
| 14 | Missing engine onboarding | Partial | CP-093 real Mac discovery: Godot/Unity/Unreal not_detected; useful callout and concept/GDD workflow works without engine |
| 15 | Isolated game project creation | Partial | CP-093 created game project record via composer under explicit project + deterministic GDD draft; no engine/repo scaffold |
| 16 | GDD generation/traceability | Partial | CP-093 draft GDD v1 with 35 sections/assumptions + New GDD draft versioning; no editable traceability/approval workflow |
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
| 33 | Cost limit enforcement | Pending | No Game Studio cost governance |
| 34 | Build interruption recovery | Pending | No build pipeline |
| 35 | Complete playable reference game | Pending | No playable game/build claimed |

This register is a live document: only mark a test passed after running the actual
scenario and recording evidence here and in `TEST_EVIDENCE.md`.
