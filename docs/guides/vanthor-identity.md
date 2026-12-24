# Vanthor Identity — name, language usage and compatibility

**Status:** current canonical identity guidance for product copy and documentation.
This guide fixes the product name, language usage and compatibility boundary. The
visual identity authority is
[`brand/vanthor/brand-guidelines.md`](../../brand/vanthor/brand-guidelines.md);
palette and semantic token values are defined once in
[`brand/vanthor/design-tokens.json`](../../brand/vanthor/design-tokens.json).
The asset index is [`brand/vanthor/README.md`](../../brand/vanthor/README.md).

## Canonical identity

| Element | Canonical value |
|---|---|
| Product name (English) | **Vanthor** |
| Product name (Arabic) | **فانثور** |
| Positioning | **The Unified AI Operating Platform** |
| Tagline | **Intelligence. Under Your Command.** |
| Symbol | **Collective symbol** — [`brand/vanthor/svg/vanthor-symbol.svg`](../../brand/vanthor/svg/vanthor-symbol.svg) |
| Wordmark | **Custom Futuristic wordmark** — [`brand/vanthor/svg/vanthor-wordmark.svg`](../../brand/vanthor/svg/vanthor-wordmark.svg) |
| Lockups | [`vanthor-horizontal.svg`](../../brand/vanthor/svg/vanthor-horizontal.svg), [`vanthor-vertical.svg`](../../brand/vanthor/svg/vanthor-vertical.svg), with light/dark variants in the same directory |
| App icons | [`brand/vanthor/app-icons/`](../../brand/vanthor/app-icons/) |

Use the wording exactly: **Vanthor** (one word, capital V), **The Unified AI
Operating Platform** (title case), and **Intelligence. Under Your Command.**
(two sentences, both periods). The legacy name is never a subtitle.

The prose tagline is title case. The outlined tagline inside the approved
vertical lockup is fixed artwork — `INTELLIGENCE. UNDER YOUR COMMAND.` — and is
never edited, re-cased, retyped, translated or localised. If the tagline is
meaningful in context, expose the prose wording as real text next to the
lockup, because the outlined paths are not read by screen readers.

### Brand artwork

- The approved symbol is the Collective symbol. The approved wordmark is the
  Custom Futuristic wordmark. Use the files in `brand/vanthor/svg/`; do not
  redraw, retype, recolor, crop, mirror or stretch them.
- Prefer the horizontal or vertical lockup for product surfaces and the symbol
  for compact placements. Choose the light or dark variant for the surface
  behind it, as specified in
  [`brand/vanthor/brand-guidelines.md`](../../brand/vanthor/brand-guidelines.md).
- Palette tokens and their approved values live only in
  [`brand/vanthor/design-tokens.json`](../../brand/vanthor/design-tokens.json).
  Link to that file; do not copy hex values or invent a competing palette.
- `brand/vanthor/` is the canonical identity directory. The older
  `brand/shall-53B/` and `brand/shall-logo/` assets remain in place as legacy
  compatibility artifacts for existing code, tests and rollback; they are not
  the current identity and must not be used for new copy or screens.

## Writing the name

- English: write **Vanthor**, one word. Do not translate, abbreviate, hyphenate
  or expand it into a different product name.
- Arabic-localized copy: write **فانثور**. It is the product name, not a
  transliteration instruction; do not alter the letters, add diacritics or
  substitute a phonetic spelling.
- Bilingual copy may introduce the Arabic name with the English name in
  parentheses — `فانثور (Vanthor)` — and then continue in the document language.
  Keep code, identifiers, paths, commands and URLs in their stable form.
- Use the positioning and tagline as given above. Do not create conflicting
  Arabic translations of the positioning or tagline; localized copy may carry
  the English positioning/tagline verbatim next to the Arabic name.

## Arabic and RTL usage

- Set `lang="ar"` and `dir="rtl"` on Arabic-localized content; keep
  `lang="en"` on the Latin product name and identifiers.
- In mixed-direction text, isolate the Latin name with `<bdi>Vanthor</bdi>` or
  a `dir="ltr"` span. Do not insert invisible bidi control characters.
- Use logical CSS properties (`margin-inline-start`, `padding-inline-end`,
  `text-align: start`) so the layout follows the document direction. Do not
  mirror artwork or icons to fake RTL: the Collective symbol is
  direction-neutral and the wordmark is never flipped or transformed with
  `scaleX(-1)` or `rotateY(180deg)`.
- The approved wordmark is the Latin Custom Futuristic wordmark. Do not
  mirror it, replace it with Arabic lettering or re-typeset it; render the
  Arabic name **فانثور** as text in an Arabic-capable approved type choice.
- Numbers, versions, flags and paths stay LTR in their own isolated spans.
- The name is **فانثور** — six letters in logical order: ف ا ن ث و ر
  (U+0641 U+0627 U+0646 U+062B U+0648 U+0631). Tests assert this exact code
  point sequence, not a visually similar spelling.

## Compatibility: legacy names are aliases only

The legacy product name **“Shall Control Center”** and its short form
**“Shall”** (and legacy surface names such as “Shall Marketplace”,
“Shall Design System” and the “Shall 53B” brand era) are **compatibility
aliases only**. They are not the current product name. Keep them only where
they are required:

- in dated historical records: audits, evidence, changelog entries, archived
  implementation workstreams and previously recorded status snapshots;
- in a clearly labelled compatibility, legacy or migration note (such as this
  one) that explains the alias;
- in stable technical identifiers and literals that are listed below.

Never present a legacy name as current branding, a current heading, a current
product description or a new UI string. If current copy must mention the old
name, label it “legacy name (compatibility alias)” in the same sentence.

Historical records are preserved, not rewritten. Add a new forward-dated note
or workstream when status changes instead of editing an old dated record.

## Stable identifiers that must not change

Renaming the product does not rename packages, commands, routes, environment
variables, headers, data, storage paths, bundle identifiers or wire formats.
These names remain exactly as written in code and existing configuration:

| Area | Stable identifiers (unchanged) |
|---|---|
| Packages and imports | `@shall/*`, `packages/shall-*` (e.g. `@shall/shall-store`, `packages/shall-providers/src/discovery.js`) |
| Commands and scripts | `scripts/shall.mjs`, `scripts/ensure-shall-workspace.mjs`, `make start`/`make stop`/`make status`/`make doctor` |
| Security and configuration environment variables | `SHALL_API_TOKEN`, `SHALL_ALLOW_REMOTE`, `SHALL_BACKUP_PASSPHRASE`, `SHALL_DATA_DIR`, `SHALL_ROOT`, `SHALL_HOST`, `SHALL_PORT`, `SHALL_NODE_BIN`, `SHALL_AGENT_ADAPTERS_FILE` and the other `SHALL_*` variables |
| Security headers and trust boundary | `x-shall-token`, `X-Shall-Api-Token` (header name `x-shall-token`), `x-shall-runtime` |
| Routes and API surface | all `/api/v1/...` routes; API request/response field names |
| Data, storage and formats | `~/Library/Application Support/shall-control-center/`, `~/Library/Logs/Shall Control Center/`, `shall.v3.*` browser keys, `shall-handoff-v1`, `shall-context-package`, `shall-control-center.db` |
| App and bundle identity | bundle id `com.shall.controlcenter.personal`, host `ShallHost`, `Shall.icns`, the currently installed `Shall Control Center.app` bundle name |
| Repository, flags and skills | repository `mshall/shall-control-center`, the `SHALL_MARKETPLACE` feature flag, the installed skill id `shall-marketplace` (display name: Vanthor Marketplace) |
| Runtime health identifier | the health `app` field value `Shall Control Center` |

**Security identifiers are explicitly unchanged.** In particular
`SHALL_API_TOKEN`, `SHALL_ALLOW_REMOTE`, `x-shall-token` /
`X-Shall-Api-Token`, `x-shall-runtime`, `SHALL_BACKUP_PASSPHRASE`,
`SHALL_DATA_DIR` and `SHALL_ROOT` keep their existing names, spelling and
meaning. Changing any of them is a breaking configuration/security migration
that needs its own reviewed dual-read/deprecation plan — not a documentation
rename. The security policy is in
[`SECURITY.md`](../../SECURITY.md) and
[`SECURITY_AND_PRIVACY.md`](SECURITY_AND_PRIVACY.md).

## Migration guidance

1. **Display copy:** use Vanthor (فانثور in Arabic-localized copy) and the
   canonical positioning/tagline. Update prose and headings; leave code spans,
   literal identifiers, commands and links intact.
2. **Do not run a blind global replacement.** A find/replace of “Shall” would
   corrupt `SHALL_*` variables, `@shall/*` imports, `scripts/shall.mjs`,
   storage paths, routes, headers and wire formats. Replace visible product
   names in prose only, with review.
3. **No data migration is needed for the name change.** Do not move or rename
   the data directory, database, logs, localStorage keys, session cookies or
   any stored value. Existing installs and configuration keep working.
4. **Legacy files stay linked while referenced.** `brand/shall-53B/` assets,
   historical documents and old workstream records remain where they are.
   Supersede them with a pointer; do not delete or rewrite them.
5. **One source of truth:** visual rules in
   [`brand/vanthor/brand-guidelines.md`](../../brand/vanthor/brand-guidelines.md),
   tokens in [`brand/vanthor/design-tokens.json`](../../brand/vanthor/design-tokens.json),
   the documentation/implementation orientation in
   [`BRANDING.md`](BRANDING.md), and the naming/language rules here.
6. **Rollback:** revert the documentation change. No identifier, data or
   security value changed, so there is nothing to migrate back.

## Applying this guide

[`README.md`](../../README.md) carries the public product identity and the
compatibility summary. [`BRANDING.md`](BRANDING.md) maps the brand contract to
the documentation, and [`DESIGN_SYSTEM.md`](DESIGN_SYSTEM.md) points interface
work at the canonical tokens. Product-facing guides in this directory use the
Vanthor name in prose while keeping the stable identifiers above.

The deterministic guard is
[`apps/local-runtime/test/vanthor-docs-identity.test.js`](../../apps/local-runtime/test/vanthor-docs-identity.test.js).
It checks the canonical identity strings and Arabic code points, brand-contract
links and files, the absence of unintended visible legacy names in owned
current guides, and that the compatibility identifiers, legacy asset paths and
historical records were not removed by a global replacement.
