# Shall Control Center — V6 owner report (living status)

**Date:** 2026-12-21 · **Branch:** `maturation/safety-foundation-2026-12-21`
**Overall status:** **Goal scope delivered; owner-dependent gaps documented** — the requested V5 execution, V6.0 addendum, V6.1 branding addendum and feasible reference workflow are implemented, tested and pushed. Two acceptance rows remain Partial by design (#35 full engine parity and BR-09 native-install/screen-reader), and release, paid capacity, engine scope, automation scope and monetization remain owner decisions. This is not a claim that every adjacent production concern is solved.

## Snapshot

- **Tests:** **614 total, 613 pass, 0 fail, 1 skipped**. Command: `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js`.
- **Migrations:** 61 applied on live runtime (`0001`–`0061`); readiness shows 61.
- **V6 acceptance register:** 45 rows — **42 Pass, 2 Partial (#35, BR-09), 0 Pending, 1 N/A (BR-10)**. "Pass" often means the scoped capability is verified with explicit limits recorded in the register; it is not a claim that every adjacent production concern is solved.
- **Live runtime:** `http://127.0.0.1:3995/` (restart: `node scripts/shall.mjs restart --port 3995 --timeout 30000 --json`).
- **Latest verification commit:** see git log HEAD.

## What is delivered and verified

### Unified workspace, composer, permissions, models
- Premium shell with persistent **Chat / Code / Game Studio** tabs, per-tab drafts, restored selected tab/conversation, waiting work visible in Chat and Code, Manual proposals in Action Required.
- Shared composer with model selector and Auto / Manual / Full Admin permission selector; server-enforced grants, scope/expiry/revocation/audit, in-flight abort.
- Real local **Ollama 0.40.25** QA: explicit `qwen2.5-coder:7b` returned `REAL_LOCAL_MODEL_OK` on a copied live DB; AUTO `qwen2.5:0.5b` answered 2+2=4; no stub runtime.
- **Settings → Sync installed local models** (`POST /api/v1/models/sync-local`) imports installed Ollama models into the selectable catalog with lifecycle active (real QA synced 4 installed models incl. qwen2.5:0.5b; zero console errors). Real **local fallback**: AUTO first tried a missing active model (Ollama HTTP 404) then automatically fell back to real qwen2.5:0.5b and returned `REAL_FALLBACK_OK`; explicit selection of the missing model failed with fallback disabled and no substitution. Real **Full Admin execute run**: qwen2.5-coder:7b edited an isolated git fixture `calc.js` (`a-b` → `a+b`) through read/replace/write/run_command, ran `npm test` exit 0, produced a verified checkpoint and left the work item in `testing`.

### Game Studio and reference game
- Game projects, deterministic 35-section GDD drafts/owner approval/traceability, isolated design workspace, $0 budgets/cost checks.
- Engine registry/detection: real **Godot 4.8** detected/configured at `/Applications/Godot.app`; Unity/Unreal not detected. **CP-151** added a separate full three-level Lantern Meadows reference Godot project (core: 3 levels, walls/fireflies/exit, wandering shadows, stumbles, timer, classic/twilight palette, ConfigFile save/resume, R/N/V keys) — real headless selftest `completed=3 runComplete=true` and real Web export 32,365,522 B with Chromium trace + ArrowRight movement; **CP-152** added bundled OFL Noto Sans Arabic + L language toggle (English/Arabic HUD, titles, messages), FPS/ms readout and real screenshot verification; **CP-153** adds synthesized AudioStreamWAV cues (collect/complete/stumble; 32 sound events in selftest), saved M mute toggle and real Web collect/soundEvents/mute trace; **CP-154** adds lower-strip touch/mouse d-pad (640×460 viewport, 360px world + control strip): real touch hold moved x76→263.495 and desktop mouse hold moved x76→240.995 with zero errors; creative/cinematic query pipeline and Arabic mixed-direction layout polish still pending parity. A local editable **Godot 4 project scaffold** is generated from the active generated world (walls, fireflies, start, exit), runs in **Godot 4.8 headless** with `verify.gd` scripted completion (`done=true collected=4`), exports to real Web (`index.html/js/wasm/pck`, ~32.3 MB), is served by the runtime `/godot-web` route with a UI Play link, and was launched in Chromium with real ArrowRight movement + live trace telemetry; **CP-143** real closed-loop keyboard controller completed the exported minimal scaffold (4 fireflies collected, done=true, 189 arrow-key holds, 12.7s QA, complete marker log, zero console errors); **CP-144** adds a readable completion panel (`Lights complete!` + Esc/replay guidance) and reruns succeeded; **CP-145** seed matrix 11/23/47 completed 3/3; **CP-146** adds R-to-replay (in-place reset) and verified two full completions in the same page with real keyboard (reset to start collected 0/remaining [0,1,2,3], two COMPLETE logs, zero errors; final-template matrix 189/267/298 holds, 12.7/17.7/19.9s). Remote relay review is authenticated (200 with cookie, 401 unauth, 404 traversal).
- Creative Studios: procedural **Character / World / Animation / Audio / Cinematic** assets, versions, check/approval, safe SVG import, local WebAudio preview, query play bindings (`world/character/anim/audio/cine`) and persisted five-asset play defaults + **Play this game**.
- Workforce planning: 12 game production roles, per-game assignments, optional same-org AgentOrg agent link; explicitly planning metadata only.
- Monetization: local virtual-sparks sandbox with purchases/entitlements; real payments/ads disabled.
- Durable checkpointed web/iOS-simulator/Godot-web-scaffold build jobs; real **Android debug APK** built/ad-hoc signed (62,733 B after adaptive icon fix; v2/v3 verified, no permissions) and launched offline on an API 35 arm64 emulator with touch-right movement verified (46–47 fps). **iOS simulator WKWebView** wrapper built/launched; **CP-134** added approved 53B AppIcon asset catalog (Assets.car 50,552 B, actool-compiled), observed on the iPhone 18 Pro simulator home screen and re-launched at 60 fps.
- **Lantern Meadows** original web reference: 3 levels, keyboard/touch, save/restore, audio, EN/AR, variants, offline PWA, measured FPS, deterministic tracked dist; Android/iOS wrappers bundle the same game.

### Branding and accessibility
- Only the three owner-approved 53B masters; shared `ShallLogo` resolver, themes, deterministic derivatives (web icons, maskable, ICO, ICNS, native resources), PWA/SW migration; pairing/remote assets. **CP-130 fixed blank sips data-URI icon derivatives**: PNG pixel regression test proves visible approved-orange artwork; web/PWA/Android/macOS icons rebuilt, installed macOS system icon verified via NSWorkspace, final Android APK rerun offline on API35 emulator; **CP-135** final APK home-screen dock shows the approved mascot icon; **CP-138** adaptive launcher icon (approved maskable-512 foreground + warm background, legacy fallback) verified on API35 home screen. **CP-131 branded owner report / print-to-PDF** is served at `/reports/owner` with the approved logo, live store counts, honest boundaries and Settings link; Chromium PDF export was 2 pages/136,874 B. **CP-132 GitHub README render** via GitHub API on the pushed branch shows the approved light/dark picture, current 610-test status and owner report link; remote master/icon blob hashes match local. **CP-133 PWA installability/offline** in a persistent Chrome profile: zero installability errors, manifest primary icon rendered (144x144 nonblank mascot), offline relaunch loads the branded shell; offline API polls show expected network errors.
- V5 shell/view axe audits were 0 violations across prior view states; **V6 modal axe audit**: 5 newer game modals in light desktop, dark desktop, dark mobile — 15 states, fixed 12 `select-name` issues, re-audit 0 violations.

## Honest remaining gaps

| Area | What is still missing / unverified |
|---|---|
| Reference game #35 | Full feature-parity **Godot** version of Lantern Meadows is not built; the Godot scaffold is a minimal generated-world demo, not the complete web slice. No Unity/Unreal projects or automation. Minimal Godot scaffold now completed with real keyboard closed-loop input (CP-143/145/146: seeds 11/23/47 3/3, 4 collected, done=true, zero errors; in-place R replay verified twice in one page); scripted selftest also passes. Still no full reference game parity, >3-seed/long-run matrix, human/accessibility test, Unity/Unreal or engine store/device builds. |
| Mobile | Android is debug-signed/emulator-verified with a verified home-screen dock AppIcon, but no physical devices, multiple API levels, release bundle, signing/store submission, battery/thermal/performance matrix. iOS is simulator-only ad-hoc with a verified home-screen AppIcon, but no device provisioning, App Store submission or physical-device testing. |
| Remote review | Relay auth is verified in-process; no physical phone rerun, NAT/TLS/mobile network conditions. |
| Engine production | No export presets/builds for Android/iOS/desktop from Godot; no automated human-like playthrough; real engine C#/GDScript production pipeline or Unity/Unreal integration absent. |
| Models/providers | Only local read-only ask/AUTO and one Full Admin coding edit verified; no paid provider/API calls, no provider CLI dispatch, no device execution, no real multi-model exhaustion. |
| Workforce | Roles/assignments/AgentOrg links are planning metadata only — no work-item dispatch, scheduling, execution, hiring/payment, workload/capacity accounting. |
| Creative/audio/cinematic | Procedural original specs/previews only; no production-quality AI/3D/audio/cinematic rendering, sample library, engine export or full cinematic sequence. |
| Monetization/store | Virtual-sparks sandbox only; no real payments, ads, store listing, purchase verification, licensing/subscription/tax. |
| Branding | BR-09 packaged macOS app system icon verified via NSWorkspace (CP-130), branded owner report/PDF export verified (CP-131), GitHub API rendered README verified on pushed branch with matching remote masters (CP-132); actual browser-tab home-screen install UI click and real screen-reader still unverified; BR-10 other-OS native icons N/A here. Windows/Linux packaging not built. |
| V5 modules | V5 roadmap still lists partial modules (proactive automation, missions execution, reality collection, autopilot execution, semantics/embeddings, commerce endpoints, preview streams/loop automation, compute worker install/enrollment, etc.); CP-141 added Smart Spec Builder Markdown export (PDF/AI drafting/collaboration still pending); CP-147 added Design Studio token-driven light/dark preview (safe color validation; no streaming/screenshots/diff).  |

## Owner decisions needed before claiming final delivery

1. **Release targets/signing:** which stores/devices (Play/App Store/macOS/Windows) and who owns signing keys, store accounts and privacy/compliance review.
2. **Paid capacity:** whether to connect paid model/creative providers and accept spend; default remains $0 and non-charging.
3. **Engine scope:** whether full parity is required in Godot only, or also Unity/Unreal; which export targets are release-critical.
4. **Automation scope:** whether workforce roles should dispatch real work items/agents or remain planning metadata; how much autonomous execution is authorized.
5. **Monetization:** real payments/ads/licensing decisions remain off by default.
6. **Accessibility/localisation:** required conformance level (screen-reader/manual RTL review) and supported locales beyond Arabic presentation.

## Evidence entry points

- `docs/implementation/V6_ACCEPTANCE_REGISTER.md` — row-level status and limits.
- `docs/implementation/TEST_EVIDENCE.md` — QA/evidence detail with CP IDs.
- `docs/implementation/CURRENT_CHECKPOINT.md` — chronological CP-093–129.
- `reports/evidence/` — JSON evidence: branding, shell, permissions, proposals, model routing, real Ollama, Full Admin coding, Game Studio, Creative Studios, monetization, builds, Android emulator, Godot discovery/scaffold/export/relay, axe audits.
- `reports/screenshots/` — visual evidence for shell, game, CRUD/modals, Android emulator, Godot scaffold/export.
- `reports/builds/LanternMeadows-debug.apk` — built debug APK (not release/store).
- `game/reference/android/LanternMeadows/` — Android wrapper source/assets; `game/reference/ios/` — iOS simulator wrapper source.
