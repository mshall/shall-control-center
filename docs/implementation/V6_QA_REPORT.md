# V6.0 QA report — first implementation slice

**Date:** 2026-12-21 · **Commit basis:** V6 slice CP-093 · **Evidence:** `reports/evidence/v6-shell-game-studio-2026-12-21.json`, `reports/screenshots/v6-shell-game-studio.png`.

## Delivered in this slice

- Persistent primary tabs **Chat / Code / Game Studio** at the top of the existing sidebar, with stored active tab (`shall.v3.primaryTab`) and Arabic tab labels.
- New **Code** landing view linking Backlog, Progress, Missions, Reality, Autopilot, Previews, Traceability and Action Required plus active queued/running prompt summary; shared composer visible.
- New **Game Studio** landing view: create a game project, create/version deterministic draft GDDs, open GDD sections in a modal, discover local engines, and configure detected engine adapter rows.
- Shared composer now shows a **model select** (AUTO first, catalog options populated from `/api/v1/models` when present) and the exact **permissions dropdown** labels Auto / Manual / Full Admin Access, persisted per browser as preferences.
- Game Studio runtime: `GameStudioService`, migration `0047_v6_game_studio` tables `game_projects`, `game_design_docs`, `game_engine_registry`; `/api/v1/game-studio` project/GDD/engine routes.
- V6 requirements, roadmap, acceptance register and unified architecture docs created and linked from the unified traceability index and README.

## Real browser QA (Playwright, 1440×1000 light)

- Three primary tabs visible; Code opens Code workspace with composer visible; Game Studio opens Game Studio home with composer visible; Chat returns to chat view; `shall.v3.primaryTab` updated.
- Permissions options exactly `Auto`, `Manual`, `Full Admin Access`; model first option `AUTO — Recommended automatic routing`.
- Typing an original game concept into the shared composer from Game Studio created a game project + draft GDD version 1; API returned project with `platforms ["android","ios"]`, `engine "auto"` and 35 sections + assumptions.
- Open GDD modal showed version 1 draft, `gameTitle`, `coreGameplayLoop` sections and assumptions.
- Discover engines returned Godot/Unity/Unreal rows all `not_detected` on this Mac (honest onboarding state; no engine installation detected).
- Zero console errors / horizontal overflow in tested states.

## Automated tests

`node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js` → **579 tests, 578 pass, 0 fail, 1 skipped**.
New `gameStudio.test.js` covers project creation, deterministic GDD versions/assumptions, engine discovery/configure/not-detected rejection, validation errors.

## Honest limits (must not be read as completed V6)

- Permissions selection is persisted preference only — **backend/tool/project/time enforcement and revocation are not implemented yet**.
- Model selection is populated from the model catalog and persisted — **manual model invocation, fallback policy, strict mode and router integration are not wired yet**.
- Game Studio has project/GDD draft and adapter registry only. **No engine project creation, compile/build, character/world/animation/audio studio, level generation, automated playtest, performance measurement, Android/iOS build, store submission, monetization or remote Game Studio review exists yet.**
- GDD is a deterministic scaffold, not AI-authored design; engine detection is filesystem/Info.plist inspection only, automation is explicitly `automationVerified: false`.
- No playable game/reference build exists yet; V6 acceptance tests 03–12, 17–35 remain pending/partial in `V6_ACCEPTANCE_REGISTER.md`.

## V6.1 branding slice (CP-094)

Owner-approved 53B masters were copied byte-for-byte into `brand/shall-53B/`, parsed and hash-validated. The shared `ShallLogo` resolver/renderer is now used by both shells; theme-aware placement, collapsed/mobile mark, settings wordmark, welcome mark, RTL non-mirroring, PWA assets, service-worker cache migration, remote pairing mark and macOS ICNS packaging were implemented. Legacy `brand.json` placeholder overrides migrate with a recoverable `.bak`; other fields and intentional overrides are preserved.

Real Playwright QA: 9-panel evidence set across light/dark/midnight/high-contrast/system, collapsed, mobile, landscape, 200% zoom, mixed-tone panel, Arabic RTL, welcome mark and service-worker cache migration; zero console errors/overflow. `node scripts/build-brand-assets.mjs --check` re-generated 20 derivatives. Full evidence: `docs/guides/BRANDING.md`, `reports/evidence/v61-branding-qa-2026-12-21.json`, `reports/screenshots/v61-branding-contact-sheet.png`.

**Not verified / pending:** actual Dock/Finder rendering, browser tab strip/home-screen install/PWA relaunch, real remote device/screen-reader, GitHub README rendering, report/PDF branding. No Windows/Linux/iOS/Android packager target exists in this checkout (not applicable, not invented).
