# Shall Control Center V6.0 — implementation roadmap

**Posture:** V6 is **just started** on top of the V5 partial foundation. The three
primary tabs and a first Game Studio foundation are being implemented first;
the rest of V6 remains planned and tracked honestly.

| Phase | Scope | Status |
|---|---|---|
| V6.0 | Preserve V5/repo; merge V6 into register, roadmap, acceptance register; verify current repo/remote | Done — CP-093 |
| V6.1 | Unified premium shell: Chat / Code / Game Studio primary tabs, shared nav, contextual landing pages, light/dark/responsive polish | Partial — primary tabs, Code/Game landings, owner-approved 53B branding, themes/midnight/high-contrast, per-tab drafts and selected tab/conversation persistence (CP-093/094/104); full contextual IDE panels/visual audit pending |
| V6.2 | Universal composer: model dropdown (AUTO + catalog), permissions dropdown, persistent drafts/attachments, keyboard/drag/drop/mic | Partial — model/permissions controls enforced, per-tab drafts/persistence, attachments, keyboard; microphone/drag/drop depth pending (CP-095/098/104) |
| V6.3 | Permissions engine: Auto/Manual/Full Admin Access mapped to V4/V5 autonomy and enforced at API/tool/project/device/environment scope, revocation, audit | Delivered for prompt path — Auto/Manual/Full Admin grants, scoped expiry/revocation/audit, Manual one-shot proposals, in-flight abort (CP-095/098/103); tool-level/per-device policy depth pending |
| V6.4 | Model selection/routing: honor manual model, strict fallback policies, actual executed model display, provider capacity handling | Delivered + real Ollama execution — explicit selection, AUTO local fallback, real qwen2.5-coder:7b explicit and qwen2.5:0.5b AUTO returned answers; real AUTO HTTP404→local fallback + explicit failure no-substitution (CP-099/124/137); provider/device execution unverified |
| V6.5 | Game Studio foundation: game projects, GDD drafts/versioning, engine registry/discovery, creative provider registry, cost governance | Foundation + production — projects, GDD approval/traceability, workspace scaffold, engine discovery with real Godot 4.8 detected/configured + local Godot 4 scaffold using generated world geometry, headless-run + scripted self-test + real Web export launched in Chromium and served via runtime route (CP-118–122/127), creative catalogue, $0 budgets/cost checks, monetization sandbox, durable builds, workforce planning (CP-093/096/101/102/105/110/112/114); real engine integration pending |
| V6.6 | Playable vertical slice: original engine-supported reference game, controls, 3 levels, save, UI, audio, tests, build artifact | Playable web slice + iOS simulator shell — 3 levels, keyboard/touch, save/restore, audio, EN/AR, variants, offline, FPS, web build manifest & iOS build; Android/engine builds pending (CP-097/100/105/109) |
| V6.7 | Creative production studios: Character/World/Asset/Animation/Cinematic/Audio + variants/approvals | Delivered local procedural foundations — Character/World/Animation/Audio/Cinematic specs, safe SVG import, previews/checks/versioning, query play bindings + persisted five-asset defaults (CP-101/106/107/108/110/111/113); production-quality assets/engine export pending |
| V6.8 | Advanced game engineering: AI/NPC, multiplayer/backend, economy, monetization, automated playtesting, performance | Partial — shadow chaser, local virtual-spark monetization sandbox/entitlements, Playwright playthroughs/FPS (CP-097/102/105); AI/NPC richness, multiplayer/backend, real economy pending |
| V6.9 | Mobile release: Android/iOS builds, device testing, store prep, localization, release verification | Partial — iOS simulator wrapper built/launched (CP-100); Android debug APK built/signed and run offline on API35 emulator (CP-109/115/116); CP-157 release-signed wrapper APK via external owner keystore (v2/v3 verified); CP-180 bundletool-validated + jarsigner release-signed Play-format AAB (same owner cert); CP-184 real Godot 4.8 macOS desktop app export (ad-hoc signed, codesign verified); physical-device/Play Console upload, other engine platforms still pending |
| V6.10 | Operations: remote Game Studio, Night Shift, analytics, licensing, additional providers, cost optimization | Partial — authenticated remote game review via relay (reference game + Godot web export files) + Remote Control link (CP-102/128); Night Shift, analytics, licensing and provider expansion pending |
| V6.11 | Complete V6 acceptance/visual/regression verification, required docs and final owner report | In progress — 605 tests (604 pass, 1 skip), CP-093–117 browser QA/screenshots/evidence incl. five V6 modals axe 0/15 in light/dark/mobile (CP-117), Android/engine/device/store and V5 gaps pending |
| V6.1 BR | Owner-approved 53B branding across shell, PWA/mobile/remote, shared ShallLogo resolver, deterministic icon derivatives, migration and visual QA | Delivered for web/PWA/remote pairing/macOS icon resource (CP-094); real Dock/Finder, actual installed PWA/device and report-export surfaces pending/unverified |
| V6.1 Permissions | V6 Auto/Manual/Full Admin backend authority, scoped expiring grants, expiry/revocation/audit, explicit local model selection | Implemented + tested (CP-095/098/099/103) — Manual one-shot proposals, in-flight revocation abort, local model invocation/AUTO fallback; real Ollama ask invocation + full-admin code edit verified (CP-124/125), provider/device execution pending |
| V6.1 Game production | GDD approval/traceability, isolated workspace, provider catalogue, $0 budgets, creative studios, monetization, builds, workforce, play defaults | Implemented + browser QA (CP-096/101/102/105/106/107/108/110/111/112/113/114); engine/Android builds and production-quality assets pending |
| V6.1 Reference game | Lantern Meadows playable web slice: 3 levels, keyboard/touch, save/restore, audio, EN/AR, variants, PWA offline, measured FPS | Implemented + Playwright QA (CP-097); iOS simulator wrapper built/launched (CP-100); Android debug APK built/run offline on API35 emulator (CP-109/115/116); engine builds/physical-device/store/release matrix pending |

## Near-term order

1. Finish the V6.1 shell and verify light/dark/mobile/RTL screenshots.
2. Implement server-side three-option permissions enforcement and wire composer.
3. Wire model selection to actual prompt execution and strict fallback.
4. Build Game Studio foundation (engine adapters, GDD editing, creative registry,
   budget service) then a real playable reference game if an engine/tool is installed.
5. Only then expand to creative studios, builds, store prep and live operations.

The existing V5 plan remains in `V5_ROADMAP.md`; unresolved V5 items are still
listed in `NEXT_ACTIONS.md` and `V5_QA_REPORT.md`.

## V6.2 addendum (merged 2026-12-21, baseline 57cd51b)

V6.2 Workspaces, navigation, rich writing, live durable prompt queues, configurable shortcuts, centralized Settings, QR mobile pairing, relay/Travel Mode is now active and prioritized ahead of lower-priority advanced features. See `V6_2_ROADMAP.md` and `V6_2_ACCEPTANCE_REGISTER.md`. Preserve all V2–V6.1 rows and evidence below.

## V6.3 addendum (merged 2026-12-21, integration 0046b9b)

macOS Dock launch, native AppKit host, single-runtime profile precedence, background/Cmd+Q lifecycle, bounded recovery, menu bar/diagnostics, safe staged installer and Dock migration are now active and prioritized ahead of lower-priority advanced features. See `V6_3_ROADMAP.md` and `V6_3_ACCEPTANCE_REGISTER.md`. Preserve V2–V6.2 rows/evidence.

## V6.4 addendum (merged 2026-12-21, integration f5e00a6)

Native macOS Google identity/private user workspaces, safe legacy owner migration, independent DMG Stable/Dev builds without checkout/system Node, user profile/Settings/Account & Login, startup/Dock/background, safe updates/rollback, everyday productivity/diagnostics/emergency controls are now active and prioritized. See `V6_4_ROADMAP.md` and `V6_4_ACCEPTANCE_REGISTER.md`. Preserve V2–V6.3 rows/evidence and owner data.

## V6.5 addendum (merged 2026-12-21, integration fd92cfb)

In-chat live prompt queue Edit/Delete/Send now, first-class prompt Goals, 40-plugin catalog with real adapters and honest per-row verification, connected account lifecycle, unified sidebar/catalog IA, living 53B mascot with language/theme quick controls are now active and prioritized. See `V6_5_ROADMAP.md` and `V6_5_ACCEPTANCE_REGISTER.md`. Preserve V2–V6.4 rows/evidence.
