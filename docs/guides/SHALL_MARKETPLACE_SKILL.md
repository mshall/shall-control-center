# Vanthor Marketplace — agent skill (stable DSH skill id `shall-marketplace`)

Installed at `~/.dsh/skills/shall-marketplace/SKILL.md`. The installed folder and skill id are the stable compatibility identifier `shall-marketplace`; the current display name is **Vanthor Marketplace** (legacy display name: Shall Marketplace — compatibility alias only). Body below (frontmatter in the installed file).

  agent skill, workflow, plugin) and you should discover or register one in Vanthor Marketplace
  (Vanthor). Search before building; reuse before duplicating; contribute generic reusable value
  back. Covers the Phase 1 registry (SHALL_MARKETPLACE=1), visibility scopes, provider adapters and the
  contribution flow. Internal/private by default.
---

# Vanthor Marketplace (Vanthor)

Vanthor Marketplace is the internal registry for reusable assets inside Vanthor. It is
private by default. Phase 1 = registry + UI (behind `SHALL_MARKETPLACE=1`); Phase 2 = provider adapters
(21st, ui8, horizonx, uberdesigner, spline, forge-ui8); Phase 3 = Chat/Code/Game Studio entry points.

## Before building anything reusable
1. Search the marketplace registry first: `GET /api/v1/marketplace/assets` (query `category`, `tag`,
   `provider`, `q`, `scope`, `scopeId`). 13 categories (ui_component, website_template, mobile_template,
   3d_asset, motion_vfx, game_asset, design_system, code_library, project_starter, ai_skill, workflow,
   plugin_integration, ai_development).
2. Search the target project's approved assets, then workspace, then global. Only then try a provider
   catalog (the six MCP integrations; load only the needed tool, read-only discovery first).
3. Compare candidates on compatibility, quality, accessibility, performance and licence; prefer an
   existing internal asset. Do not add a new dependency when an internal asset is superior.
4. Register what you reuse: `POST /api/v1/marketplace/assets` with `name, category, description, tags,
   sourceProvider, sourceRef, visibilityScope, scopeId, version`. Duplicate detection is by
   (`source_provider`, `source_ref`).
5. Adapters: read-only provider descriptors at `GET /api/v1/marketplace/providers`. Adapters are
   structural (`list/get/preview/fetch`) — provider calls need the DSH MCP layer, no bulk downloads.

## Visibility & isolation (never break these)
- Scopes: `private` (owner), `project`, `workspace`, `shared`, `global` (scopeId required for project/workspace).
- Never publish Kiorly/Aesthetics confidential logic, clinical algorithms, patient data or paid raw
  assets into a global scope. No patient data or credentials to external providers.
- Public distribution of marketplace content needs founder approval; internal/private by default.

## Contribution (Phase 4 target)
Discovery → candidate registration → duplicate detection → classification → compatibility → security
validation → usage eligibility → preview → approval policy → publication. Generic reusable capabilities
only; project-specific IP stays private.

## Subscription & context discipline
- On-demand provider discovery only; no speculative fetches, no bulk downloads, no purchases.
- Track useful quota readings (ProviderRegistry.noteQuota) and reuse cached results.
- Load only task-relevant metadata; never dump the whole catalog into context.
