# Vanthor — branding guide

**Status:** current brand orientation for documentation and implementation. The
canonical visual authority is [`brand/vanthor/`](../../brand/vanthor/README.md):
read [`brand-guidelines.md`](../../brand/vanthor/brand-guidelines.md) for the
approved artwork, palette and placement rules, and
[`design-tokens.json`](../../brand/vanthor/design-tokens.json) for the approved
palette and semantic tokens. This guide does not restate or override those
values.

## Canonical identity

| Element | Canonical value |
|---|---|
| Product name (English) | **Vanthor** |
| Product name (Arabic) | **فانثور** |
| Positioning | **The Unified AI Operating Platform** |
| Tagline | **Intelligence. Under Your Command.** (prose; the fixed outlined tagline in the vertical lockup artwork is `INTELLIGENCE. UNDER YOUR COMMAND.`) |
| Symbol | **Collective symbol** — `brand/vanthor/svg/vanthor-symbol.svg` |
| Wordmark | **Custom Futuristic wordmark** — `brand/vanthor/svg/vanthor-wordmark.svg` |
| Lockups | `brand/vanthor/svg/vanthor-horizontal.svg`, `brand/vanthor/svg/vanthor-vertical.svg`, with light/dark variants |
| App icons | `brand/vanthor/app-icons/` |

Naming, Arabic/RTL usage and compatibility rules are in
[`vanthor-identity.md`](vanthor-identity.md). That guide is authoritative for
copy; [`brand/vanthor/brand-guidelines.md`](../../brand/vanthor/brand-guidelines.md)
is authoritative for artwork and placement. Do not copy palette hex values or
placement rules into this guide — link to the canonical files instead.

## Canonical brand contract (`brand/vanthor/`)

| Path | Purpose |
|---|---|
| [`README.md`](../../brand/vanthor/README.md) | Asset index and entry point for the brand directory |
| [`brand-guidelines.md`](../../brand/vanthor/brand-guidelines.md) | Approved Collective symbol / Custom Futuristic wordmark usage, palette and placement rules |
| [`design-tokens.json`](../../brand/vanthor/design-tokens.json) | Approved palette, semantic and status tokens — the single source of numeric values |
| [`svg/vanthor-symbol.svg`](../../brand/vanthor/svg/vanthor-symbol.svg) | Collective symbol |
| [`svg/vanthor-wordmark.svg`](../../brand/vanthor/svg/vanthor-wordmark.svg) | Custom Futuristic wordmark |
| [`svg/vanthor-horizontal.svg`](../../brand/vanthor/svg/vanthor-horizontal.svg) · [`svg/vanthor-vertical.svg`](../../brand/vanthor/svg/vanthor-vertical.svg) | Horizontal and vertical lockups |
| `brand/vanthor/svg/*-light.svg`, `brand/vanthor/svg/*-dark.svg` | Surface-tone variants of the lockups |
| `brand/vanthor/app-icons/` | App icon exports |

Rules of use:

- Link to the `brand/vanthor/` files. Do not redraw the mark, re-typeset the
  wordmark or copy palette values into new documents; the guidelines and token
  file are the only authority.
- Pick the light or dark variant approved for the surface behind the artwork,
  following the placement rules in `brand/vanthor/brand-guidelines.md`.
- Never mirror, recolor, crop, rotate or distort the symbol or wordmark. In RTL
  layouts keep the artwork untransformed; render the Arabic product name
  **فانثور** as text instead of creating a replacement mark.
- README uses the horizontal light/dark picture. Guides normally use the name in
  prose and link to the canonical assets rather than embedding copies.

## Legacy brand boundary

The previous owner-approved 53B brand lives at `brand/shall-53B/` (with
`brand/shall-logo/`) and remains in the repository as a **legacy compatibility
artifact**. Existing implementation, tests, runtime aliases, the currently
installed macOS bundle and historical evidence may still reference it.

- Do not use legacy artwork, names or palette for new copy or screens.
- Do not delete, move or rewrite the legacy assets in this documentation
  change. Retiring them needs its own reviewed migration.
- Do not restore legacy branding strings into current prose. Where a current
  document must mention the old name, label it as a legacy name (compatibility
  alias) — see [`vanthor-identity.md`](vanthor-identity.md).
- Historical V6.1 53B implementation and QA evidence is preserved in
  `reports/evidence/v61-branding-qa-2026-12-21.json`,
  `reports/screenshots/v61-*` and git history. It documents the earlier brand,
  not current identity.

## Implementation boundary

Brand rollout in runtime, UI, desktop and packaging surfaces is owned by the
separate brand workstreams on their own branches. This documentation workstream
owns its docs and guard test only; it does not claim those code surfaces are
already migrated. Stable identifiers that must not be renamed by a docs edit
include the `/assets/brand/*` compatibility routes, `/api/v1/brand`, the
service-worker cache prefix, the existing `ShallLogo` export names, legacy
`brand/shall-53B/` paths and `Shall.icns`. Changing any of them is a breaking
code migration, not a branding rename.

## Verification

```bash
node --test apps/local-runtime/test/vanthor-docs-identity.test.js
node --test apps/local-runtime/test/branding.test.js
```

`vanthor-docs-identity.test.js` checks canonical identity strings, the Arabic
name code points, the brand-contract links and files, the absence of unintended
visible legacy product names in owned current guides and active Help content,
the unreviewed Help state (no human decisions recorded), and that stable
compatibility identifiers were not removed. The existing `branding.test.js`
keeps the legacy 53B asset integrity checks; it is not a statement of current
brand identity.
