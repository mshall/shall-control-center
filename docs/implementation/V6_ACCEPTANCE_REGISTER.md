# Shall Control Center V6.0 — mandatory acceptance register

All 35 V6 end-to-end tests are tracked here. Current statuses are honest.
CP-097 delivers a playable web reference slice; native engine/mobile/store and
external creative-provider integrations remain pending.

| Test | Scenario | Status | Evidence / blocker |
|---|---|---|---|
| 01 | Three primary tabs visible/open/retain independent state | Pass (browser QA) | CP-104 per-tab composer drafts (chat/code/game keys), primaryTab persists across reload; each tab keeps its own draft/conversation/work context; screenshots/evidence |
| 02 | Chat continuity across tab switches | Pass (browser QA) | CP-104 Chat draft/conversation restored after switching Code/Game and reload; waiting prompt/message remained; no console errors |
| 03 | Active execution continuity across tab switches | Pass (waiting/active work) | CP-104 waiting manual prompt stays in Chat and appears under Code active work before/after tab switches/reload; real running local model absent in QA |
| 04 | Permission selector + backend enforcement | Pass (prompt path) | Auto/Manual/Full Admin backend mapping; browser QA + API tests CP-095 |
| 05 | Manual mode produces reviewable proposal first | Pass (action-scope proposal) | CP-098 Manual execute/autonomous creates waiting prompt + pending action proposal (exact requested action/mode/project/expiry), visible in Chat + Action Required; approve once queues and consumes once, reject cancels; code-diff preview not generated |
| 06 | Auto mode avoids unnecessary approval interruptions | Pass (prompt gate) | CP-098 Auto execute creates queued prompt with no manual proposal/approval; existing policy approvals still apply where required |
| 07 | Full Admin scoped operations | Pass (real full-admin code edit) | CP-095/103 project-scoped expiring grant + per-turn recheck; CP-124 real local ask; CP-125 real qwen2.5-coder:7b full-admin execute run edited calc.js (a-b → a+b) via read_file/replace_text/write_file/run_command, npm test exit 0, checkpoint verified/calc.js changed, stage testing |
| 08 | Permission revocation honored | Pass (abort tested; provider signal wired) | CP-103 revoke removes active grant, aborts active Full Admin model turn via AbortSignal and blocks further operations; provider CLI gets combined abort signal + post-dispatch guard (real provider not run) |
| 09 | Individual model invoked | Pass (real Ollama invocation) | CP-099 explicit local binding (stubbed tests); CP-124 real Ollama 0.40.25 qwen2.5-coder:7b active live-catalog model invoked via explicit modelId on copied live DB → completed, output REAL_LOCAL_MODEL_OK, 9.07s; also qwen2.5:0.5b via temp DB |
| 10 | Automatic capability routing | Pass (existing V5 router + V6 pipeline; real AUTO run) | Existing V5 routing tests preserved; CP-099 AUTO pipeline/stubbed fallback; CP-124 AUTO with real Ollama qwen2.5:0.5b completed “2 + 2” → “4” via local chat |
| 11 | Model exhaustion fallback | Pass (AUTO; stubbed local models) | CP-099 AUTO tries next eligible local model after failure; discovered/external not used; no paid fallback; all-fail returns waiting; real multi-model exhaustion not induced (CP-124 real success covers normal path) |
| 12 | Strict model selection no fallback | Pass (stubbed failure + real explicit success) | CP-099 explicit failure reports/calls zero other models; CP-124 real explicit qwen2.5-coder:7b returned exact REAL_LOCAL_MODEL_OK, no substitution; unsupported/missing choices 400; real execution-mode override not yet run. |
| 13 | Engine discovery/registration capabilities | Pass (real Godot detection/registry/configure; automation not verified) | CP-118 Godot 4.8 installed at /Applications/Godot.app: discovery found Godot detected with version/path, Unity/Unreal not_detected; configure toggle persisted; game targets godot; capabilities automationVerified=false; no engine project/build |
| 14 | Missing engine onboarding | Pass (missing-engine callout + concept/GDD without engine) | CP-093/118: Unity/Unreal not_detected with useful callout; concept/GDD workflow works without engine; Godot now detected/configured; no engine automation/build |
| 15 | Isolated game project creation | Pass (design workspace + optional Godot project) | CP-096 isolated data-dir design workspace/GDD; CP-119/120 for a configured Godot game, Create/refresh Godot project writes project.godot/main.tscn/main.gd/world.json/README; active generated world walls/fireflies/start/exit feed the scene, and Godot 4.8 runs it headless (exit 0, marker); CP-121 verify.gd scripted completion (collected 4, done=true, exit 0); CP-122 real Godot 4.8 Web export launched; CP-127 persisted export served by runtime /godot-web route with Play link, MIME/traversal tests, Chromium canvas + trace; CP-123 real ArrowRight key moved Godot player; CP-126 exported build exposes live `window.__shallGodotTrace` position/remaining/done and trace x moved 68→163.333 with remaining [0,1,2,3]; scripted selftest still passes; manual full completion not reliably automated, minimal demo only |
| 16 | GDD generation/traceability | Pass (draft/approval) | CP-096 deterministic 35-section GDD, traceability source/input/engine/platforms, latest-version owner approval + approver/note; no section editor/signature |
| 17 | Character creation/import | Pass (procedural + safe import + play binding) | CP-101 Character Studio deterministic SVG/safe import; CP-107 Play with character link loads validated character SVG in game (`characterLoaded=true`), real movement retained; CP-108/113 per-game active defaults persist (incl. audio/cinematic) and Play this game binds them |
| 18 | Animation apply/check | Pass (clip + check + play binding) | CP-101 creation/check/approval; CP-107 Play with animation link loads hop clip keyframes into game; CP-108 active animation persists with matching character and Play this game loads `glide`; not an engine graph |
| 19 | World/environment build | Pass (generated world playable) | CP-101 World Studio deterministic seed/theme spec/preview; CP-106 generated world link opens reference game with validated query world and completes; CP-108/113 per-game active world persists and Play this game loads generated world |
| 20 | Gameplay movement/interaction/completion | Pass (web slice) | CP-097 Lantern Meadows: keyboard/touch movement, firefly collect, shadow stumble, exit completion verified |
| 21 | Three distinct levels | Pass (web slice) | First Light / Babbling Brook / Moonlit Grove with distinct walls/fireflies/shadow; QA all_complete |
| 22 | Save and restore | Pass (web slice) | localStorage reload restores position/collected/level; offline reload also verified |
| 23 | Game UI | Pass (web slice) | Canvas + HUD (level/fireflies/time/stumbles/FPS), keyboard + touch D-pad, mute/reset/next/restart; screenshots |
| 24 | Audio | Pass (web synthesis + Audio Studio binding) | CP-097 WebAudio collect/complete/stumble tones; CP-110 audio cue spec/preview; CP-111 generated cue loaded via `?audio=` played on collection; CP-113 active audio binds through Play this game; mutable mute, no external samples |
| 25 | English/Arabic game presentation | Pass (machine-authored) | Arabic title/HUD/instructions + RTL verified; native-speaker review pending |
| 26 | Offline behavior | Pass (web slice) | Dedicated service worker cache, controller/ready, offline reload with zero failed requests |
| 27 | Performance measurements | Pass (headless Chrome) | Real rAF metrics ~60 fps / 16.67 ms avg over ~200 frames; actual low-end/mobile device matrix pending |
| 28 | Android build | Pass (signed debug APK + offline API35 emulator run) | CP-109 source/assets; CP-115/130 final debug APK 54,364 B SHA cf62e0cd… (SDK 35, ad-hoc signed, v2/v3 verified, no INTERNET); CP-116 prior build offline API35 emulator 46–47fps/touch moved fox; physical device/release/store pending |
| 29 | iOS project/build | Pass (simulator wrapper + approved AppIcon) | CP-100 WKWebView shell + build; ad-hoc arm64 iOS 17 simulator app built/installed/launched on booted iPhone 18 Pro at 60 fps; CP-134 actool-compiled AppIcon asset catalog (Assets.car 50,552 B), simulator home screen shows 53B icon and relaunch runs at 60 fps; device signing/App Store not attempted |
| 30 | Monetization sandbox | Pass (local virtual sparks) | CP-102 sandbox default off; virtual sparks earn/spend/ledger/entitlements; real payments/ads forced off and rejected; purchase insufficient/duplicate rules + UI QA |
| 31 | Game variants | Pass (web slice) | Classic/Twilight palette + shadow speed, variant switch restarts and persists; QA verified |
| 32 | Remote Control game review | Pass (relay proxy; no physical phone rerun) | CP-102 authenticated remote session fetches `/game/` + game.js via relay, unauth `/game/` 401; CP-128 relay test also authenticates `/godot-web/<id>/index.html` + wasm (x-shall-runtime) with unauth 401 and traversal 404; Remote Control view links review; physical phone not re-run |
| 33 | Cost limit enforcement | Pass (non-charging) | CP-096 game budget $0 default, set cap, cost-checks deny above remaining without provider call, events/audit, UI modal; actual paid calls not implemented/enabled |
| 34 | Build interruption recovery | Pass (checkpointed feasible targets) | CP-105 durable build jobs for web reference and iOS simulator wrapper; interruption leaves completed checkpoints, resume skips them; test covers interrupted→resume/failure, UI runs real web build to 3/3 done |
| 35 | Complete playable reference game | Partial (web + iOS simulator + Android debug emulator) | CP-097 three-level playable web slice; CP-100 iOS WKWebView simulator wrapper built/launched; CP-115/116 Android debug APK built and run offline on API35 emulator (46–47fps, touch movement); engine builds, physical device/store, real monetization pending |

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
| BR-06 | Icon derivatives 16/32/48/ICO/180/192/512/maskable/iconset/ICNS generated from mark; packaging Info.plist resource | Pass (CP-130: nonblank visible approved-orange pixel test; built-in ICNS matches; actual macOS system icon rendered via NSWorkspace; live Dock hover not screenshotted) | `branding.test.js`; build command |
| BR-07 | Pairing/remote relay serves approved mark and public assets | Pass | `v3-remote-relay.test.js` |
| BR-08 | 1440/1728/768/393/430/landscape/200% zoom; English/Arabic RTL; zero overflow/errors | Pass (Playwright emulation) | `v61-branding-qa.json`; screenshots |
| BR-09 | Actual browser-tab visual, home-screen install, PWA relaunch, real screen-reader, packaged-app Dock/Finder, GitHub README render, report/PDF branding | Partial | CP-130 fixed blank icons; packaged macOS app icon verified via NSWorkspace; CP-131 branded `/reports/owner` report + Chromium PDF export verified; CP-132 GitHub API rendered README on pushed branch includes approved picture/current status, remote master hashes match; CP-133 Chrome persistent profile reports zero installability errors, renders manifest primary icon (144x144 nonblank mascot) and offline relaunch loads branded shell; actual browser-tab home-screen install UI click and real screen-reader still unverified |
| BR-10 | Windows/Linux/iOS/Android native icons | Not applicable (no such targets in checkout) | Roadmap/architecture |
