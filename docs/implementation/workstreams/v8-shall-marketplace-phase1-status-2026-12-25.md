# Shall Marketplace — Phase 1 status and user guide (25 Dec 2026)

Owner: DeepSeek (Shall Control Center). Evidence labels: MERGED (code on main), FIXTURE_TESTED (unit tests), UNVERIFIED where noted. Nothing deployed; provider calls none (Phase 1 is registry-only).

## What exists on main (all merged via PRs 13–16, 18–33)
- `@shall/shall-marketplace` package: Phase 1 asset registry (`MarketplaceRegistry`).
  - categories: 13 (ui_component, website_template, mobile_template, 3d_asset, motion_vfx, game_asset, design_system, code_library, project_starter, ai_skill, workflow, plugin_integration, ai_development)
  - register (idempotent; duplicate detection by provider+source_ref), get, list (category/provider/tag/query + viewer visibility filter global/shared/own scope), setStatus
  - favorites: addFavorite/removeFavorite/listFavorites
  - collections: createCollection/listCollections/addToCollection/listCollection
- Migrations: 0070 marketplace_assets; 0071 marketplace_favorites / marketplace_collections / marketplace_collection_items.
- HTTP routes (flag `SHALL_MARKETPLACE=1`, off by default): `/api/v1/marketplace/assets` GET/POST, `/:id` GET, `/:id/status` POST; favorites GET/POST/remove; collections GET/POST, `/:id` GET, `/:id/items` POST.
- UI: `marketplace` 4th experience (chat | code | game | marketplace); sidebar mode; view with search form (+ query), category filter, register form, detail view, Validate, ★ Favorite, Favorites toggle, Collections view + create + detail + add‑to‑collection.
- Phase 2 seed: `packages/shall-marketplace/src/providers.js` — PROVIDER_IDS (6), descriptors, structural adapter check (list/get/preview/fetch), ProviderRegistry. No network calls.
- Control Center commercial terms (D‑Y): `@shall/shall-commercial-terms` — strict validator + neutral defaults + preview (PR 24).

## Tests (FIXTURE_TESTED)
- packages/shall-marketplace/test: marketplace.test.js (7) + providers.test.js (2)
- apps/local-runtime/test/marketplace-routes.test.js (2)
- packages/shall-commercial-terms/test (3)
- experience/sidebar suites: 15+12+16+10 pass. Full root `npm test` exit 0 at slices.

## How to use (owner, locally)
1. `SHALL_MARKETPLACE=1` when starting the local runtime.
2. Open the Marketplace experience (4th tab) → list (global), search box, category select, Register form (visibility private/project/workspace/shared/global).
3. Click a card → detail (category/source/version/status/validation/visibility/tags) → Validate / Favorite / Add to collection.
4. Favorites toggle → GET favorites; Collections → list/create; click a collection → items.

## Not done yet / next
- Phase 2: real provider adapters over the DSH MCP tools (on‑demand loading, quota/entitlement gates, no bulk downloads).
- Phase 3: Chat/Code/Game Studio entry points + marketplace Skill.
- Phase 4: contribution engine (candidate → duplicate → validation → approval).
- Docs/in‑app help; tests for the client UI helpers.
- Founder decisions still open: default visibility policy, auto‑approval threshold, which project may publish to shared scope.
