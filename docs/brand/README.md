# Brand documentation — VANTHOR Phase 1

This directory indexes the founder-approved VANTHOR identity documentation. The canonical asset package and all authoritative details live under [`brand/vanthor/`](../../brand/vanthor/README.md).

| Document | What it covers |
|---|---|
| [VANTHOR brand guidelines](../../brand/vanthor/brand-guidelines.md) | approved symbol/wordmark geometry, lockup positions, tagline rules, colour and contrast, usage, accessibility, small-logo minimums, no-alteration rules |
| [VANTHOR asset README](../../brand/vanthor/README.md) | package map, exact asset paths, PWA/favicon/platform outputs, regeneration/verification commands, format pending list |
| [Design tokens](../../brand/vanthor/design-tokens.json) | approved palette, light/dark semantic tokens, independent status palette |
| [Asset manifest](../../brand/vanthor/manifest.json) | geometry, assetVersion `VANTHOR-1`, all generated file hashes and dimensions |

**Status:** Phase 1 canonical brand package generated and locally tested (local-only; no network, no credentials, no deploy). Asset version **`VANTHOR-1`**. Existing `brand/shall-53B/` and `brand/shall-logo/` assets remain untouched. Runtime route/theme/PWA integration is tracked separately by its owners.

**Ownership note:** this slice edits only `brand/vanthor/**`, `scripts/branding/generate-brand-assets.mjs`, `docs/brand/**` and `apps/local-runtime/test/vanthor-brand-assets.test.js`. `docs/guides/BRANDING.md` and `docs/guides/DESIGN_SYSTEM.md` are owned by other workers and are intentionally not edited here.

## Fast reference

- Asset version: `VANTHOR-1`; manifest: `brand/vanthor/manifest.json`.
- Palette: Obsidian `#141614`, Warm Ivory `#F4F3EF`, Graphite `#292B32`, Platinum `#DADCE5`.
- Surface convention: `-light` = artwork **for** a light surface (Obsidian ink); `-dark` = artwork **for** a dark surface (Warm Ivory ink); unsuffixed = `currentColor`.
- Tagline, only in the official vertical lockups, outlined: `INTELLIGENCE. UNDER YOUR COMMAND.`
- App icon: 1024 rounded square (`rx=224`), symbol `translate(218 218) scale(7)`; dark `#141614` field with ivory symbol, light `#F4F3EF` field with obsidian symbol.
- Status colours are independent of brand tokens and never colour brand artwork.
- Regenerate: `node scripts/branding/generate-brand-assets.mjs` · deterministic check: add `--check` · focused test: `node --test apps/local-runtime/test/vanthor-brand-assets.test.js`.
