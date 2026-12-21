# Shall Control Center V6.0 — master requirements register (merged)

**Status:** V6 addendum received and merged into the authoritative register as the
next execution phase over V5. This file is the V6 entry point; existing V2–V5
requirements remain in `UNIFIED_REQUIREMENTS_TRACEABILITY.md`,
`V5_ADDENDUM_TRACEABILITY.md` and the V5 roadmap. Not yet implemented items are
listed as pending/partial and are not claimed complete.

| ID | Requirement group | Source | Status |
|---|---|---|---|
| V6-00 | Preserve repo, history, runtime data, existing work; merge V6 into register/roadmap/backlog | §00–§01, §48 | Done for merge — V6 register/roadmap/acceptance docs created; existing V5 work preserved (CP-093) |
| V6-01 | Three peer primary tabs: Chat, Code, Game Studio; contextual shared nav; persistent tab preference; shared shell | §02–§04 | Partial — primary tab shell and Code/Game Studio landing views implemented; full contextual nav/state persistence pending |
| V6-02 | Premium Claude-inspired light/dark visual system, responsive breakpoints, themes, RTL, accessibility | §03–§05 | Partial — existing warm Shall system preserved; primary tab styling added; full themes/system/visual audit pending |
| V6-03 | Universal composer: attachments, prompt, model, permissions, microphone, send; context controls; drafts/local recovery | §06 | Partial — base composer shared by Chat/Code/Game Studio; permission/model selects visible; microphone/drag-drop/context controls and full persistence pending |
| V6-04 | Permissions dropdown exactly Auto / Manual / Full Admin Access with backend/tool/project/time/revocation enforcement | §07 | Delivered for prompt path — Auto/Manual/Full Admin backend grants, one-shot proposals, expiry/revocation/audit, in-flight abort (CP-095/098/103); tool-level per-device policy depth pending |
| V6-05 | Model dropdown AUTO + available subscription/local/custom models, capability/availability details, manual strict selection, fallback | §08–§09 | Implemented + real Ollama QA — model dropdown/catalog, strict explicit selection, AUTO local candidate/fallback; CP-139/140 Settings Sync imports installed Ollama models and refreshes composer dropdown without reload; CP-124/137 real explicit/AUTO/fallback; provider/device execution unverified |
| V6-06 | Chat premium assistant; personal conversations outside projects; rich rendering; Chat↔Code/Game continuity | §10 | Partial — existing V3 Chat preserved; tab shell present; personal-without-project and rich-response refinements pending |
| V6-07 | Code engineering environment: repo/worktree, panels, terminals, tests, previews, PR/deploy, V2–V5 tools | §11 | Partial — Code landing view links existing Backlog/Progress/Missions/Reality/Autopilot/Previews/Traceability/Actions; full IDE-style layout/panels pending |
| V6-08 | Game Studio first-class module with project, GDD, engine adapters, creative tools, workforce, budgets | §12–§48 | Partial — project records, deterministic GDD, real Godot 4.8 discovery/configure + local Godot project scaffold run headless (CP-093/118/119), creative studios, builds, play defaults, workforce; engine export/full automation pending |
| V6-09 | Engine adapters (Unreal, Unity, Godot) with real discovery, registration, verification and automation | §15–§18 | Partial — real Godot 4.8 detected/configured and a local editable Godot 4 project scaffold generated/run headless exit 0; active generated world walls/fireflies/start/exit feed its GDScript scene; verify.gd scripted completion passes headless; real Godot 4.8 Web export produced index.html/js/wasm/pck (~32.3MB), launched in Chromium, served via runtime /godot-web route with Play link + MIME/traversal tests; real ArrowRight + live trace verified (CP-118–123/126/127); CP-143/145/146 minimal scaffold real keyboard closed-loop completion seeds 11/23/47 (3/3) + R replay; CP-151 separate full three-level reference project core (3 levels/shadow/save/variants) real Godot selftest + Web export/trace; CP-152 Arabic UI/FPS; CP-153 synthesized collect/complete/stumble audio cues + M mute verified in Web export (soundEvents 2 after collecting one light, muted true); CP-154 touch/mouse d-pad real movement verified (touch 76→263.495, mouse 76→240.995); cinematic/creative query and Arabic mixed-direction polish pending; Unity/Unreal not detected; full reference engine game/automation/store export not verified |
| V6-10 | Creative provider marketplace (3D, character, animation, audio, visuals, assets, licenses) | §19 | Partial — local procedural canvas/WebAudio + catalogued unconnected providers; no external marketplace/import/generation (CP-096) |
| V6-11 | Game production workforce roles, Character/World/Asset/Animation/Cinematic/Audio studios | §20–§28 | Partial — local procedural studios, previews/checks/versioning/safe import/query play bindings; 12 game production roles + per-game planning assignments (CP-112); actual agent hiring/execution and engine binding pending |
| V6-12 | Gameplay, levels, AI/NPC, UI/UX, multiplayer/backend, economy, monetization | §29–§35 | Partial — playable web levels/controls/save/UI/variants + local virtual-spark monetization sandbox (CP-097/102); AI/NPC/multiplayer/backend and real economy pending |
| V6-13 | Automated playtesting, live playable preview, mobile performance, builds and store publishing | §36–§41 | Partial — Playwright playthrough/mobile/offline/FPS evidence; durable checkpointed web + iOS simulator wrapper + Godot minimal web scaffold export builds (CP-105/136); Android debug APK built/signed/emulator-run (CP-115/116); full engine reference game/store/physical-device runs pending |
| V6-14 | One-prompt-to-playable-game vertical slice with checkpoints and owner approvals | §42–§44 | Partial — deterministic GDD/approval plus feasible complete web reference game; one-prompt-to-engine build remains pending (CP-097) |
| V6-15 | Resource-aware production, remote Game Studio, Night Shift and cost/subscription governance | §44–§47 | Partial — $0-default game budgets, non-charging cost-check enforcement and events; remote Game Studio/Night Shift/subscription governance pending (CP-096) |
| V6-16 | Source control/asset recovery, binary strategy and explicit storage/cost implications | §49 | Pending |
| V6-17 | V6 acceptance tests 01–35, visual quality acceptance and final evidence report | §50–§54 | Pending — register created; most tests not run because capability absent |
| V6-18 | Required documentation set (33 docs) and final owner report | §53–§54 | In progress — core V6 register/roadmap/architecture docs created; module docs to be added as modules land |

| V6.1-BR | Owner-approved 53B branding: three sentinel SVGs, shared ShallLogo, theme-aware placement, derivatives, PWA/service worker, migration of legacy placeholder override, QA | V6.1 branding addendum | Integrated for web shell, remote pairing, PWA/icon routes, classic shell and macOS wrapper icon resource; visual/playwright evidence captured. Pending/unverified: actual Dock/Finder, real device/browser-tab strip/PWA install, GitHub README rendering, report/PDF branding, any non-existent Windows/Linux/iOS/Android targets; native-speaker review not relevant to artwork. |
## Non-negotiable honesty rules

- A detected engine is not a verified integration. A created project or GDD draft
  is not a playable build. A concept image is not a character pipeline.
- No real payments, live ads, public submissions, paid API calls, or production
  deployment are enabled.
- A tab/control that is visibly present but not enforced is marked partial/pending
  here and must not be promoted as complete.
