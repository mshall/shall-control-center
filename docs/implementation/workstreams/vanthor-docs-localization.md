# VANTHOR-DOCS-LOCALIZATION — Vanthor identity, language usage and documentation compatibility

**Branch:** `swarm/vanthor-docs-localization` · **Base:** `ceec52326149c96ffb39345fc14c515e673fa40d` · **Owner:** w706-docs-localization · **Date:** 2026-12-25 (Asia/Dubai)
**Evidence labels:** BUILT; FIXTURE_TESTED (focused guard, with the w702 brand contract as a temporary untracked probe); integration/full-suite UNVERIFIED.
**Constraints honoured:** local-only; no push, PR, merge, fetch, gh, network, spend, credentials, Keychain, deploy or live data. Documentation and one read-only test only.

## Scope and files

Documentation-only rebrand to the canonical Vanthor identity, with Arabic name usage/RTL guidance, an explicit compatibility boundary and a deterministic guard. No runtime, package, CLI, route, UI, database, brand-asset, report or changelog file was edited.

Modified (16):

- Top level: `README.md`, `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `DELIVERY.md`
- Guides: `docs/guides/BRANDING.md`, `docs/guides/DESIGN_SYSTEM.md`, `docs/guides/OWNER_QUICK_START.md`, `docs/guides/MACOS_APP.md`, `docs/guides/OPERATIONS_CLI.md`, `docs/guides/PRIVATE_REMOTE_ACCESS.md`, `docs/guides/SECURITY_AND_PRIVACY.md`, `docs/guides/DEEPSEEK_INTEGRATION.md`, `docs/guides/HANDOFF_EXPORT.md`, `docs/guides/SHALL_MARKETPLACE_SKILL.md`, `docs/guides/V6_GAME_STUDIO_FOUNDATION.md`

New (3):

- `docs/guides/vanthor-identity.md` — canonical name, language/RTL usage, compatibility and migration guide
- `docs/implementation/workstreams/vanthor-docs-localization.md` — this record
- `apps/local-runtime/test/vanthor-docs-identity.test.js` — deterministic documentation guard (7 tests)

Not touched: `docs/implementation/**` other than this new workstream; `reports/**`; `CHANGELOG.md`; `docs/archive/**`; brand assets/guidelines owned by w702 (`brand/vanthor/**`, `docs/brand/**`); UI source; package/CLI files; pins/R01.

## Canonical identity documented

- Product name (English): **Vanthor**; Arabic-localized name: **فانثور** (U+0641 U+0627 U+0646 U+062B U+0648 U+0631).
- Positioning: **The Unified AI Operating Platform**.
- Prose tagline: **Intelligence. Under Your Command.** The outlined tagline inside the approved vertical lockup is fixed uppercase artwork (`INTELLIGENCE. UNDER YOUR COMMAND.`) and is never edited, re-cased, translated or retyped. Lead confirmed this prose/artwork distinction; w702 owns the artwork wording in `brand/vanthor/brand-guidelines.md`.
- Symbol: **Collective symbol**; wordmark: **Custom Futuristic wordmark**.
- Brand authority and palette: `brand/vanthor/README.md`, `brand/vanthor/brand-guidelines.md`, `brand/vanthor/design-tokens.json`, `brand/vanthor/svg/vanthor-{symbol,wordmark,horizontal,vertical}.svg` (+ light/dark variants) and `brand/vanthor/app-icons/`. Documentation links these files and does not duplicate or invent palette values.
- `README.md` uses `# Vanthor` plus the approved horizontal light/dark lockup, the positioning and the tagline; it links the identity guide and the canonical brand contract.

## Compatibility boundary

Legacy names — “Shall Control Center”, “Shall”, “Shall Marketplace”, “Shall Design System”, the “Shall 53B” brand era — are documented as **compatibility aliases only**. They may appear in historical/audit/evidence records, in a labelled compatibility/migration note, or as stable identifiers; never as current headings or current product copy.

`README.md` (“Naming and compatibility”) and `docs/guides/vanthor-identity.md` (“Compatibility: legacy names are aliases only” / “Stable identifiers that must not change”) list the stable identifiers, including the explicitly unchanged security identifiers:

- `SHALL_API_TOKEN`, `SHALL_ALLOW_REMOTE`, `SHALL_BACKUP_PASSPHRASE`, `SHALL_DATA_DIR`, `SHALL_ROOT`, `SHALL_PORT`, `SHALL_HOST`, `SHALL_NODE_BIN`, other `SHALL_*` variables
- `x-shall-token` / `X-Shall-Api-Token`, `x-shall-runtime`
- packages/imports (`@shall/*`, `packages/shall-*`), scripts (`scripts/shall.mjs`, `scripts/ensure-shall-workspace.mjs`), routes (`/api/v1/*`)
- storage/formats (`~/Library/Application Support/shall-control-center/`, `shall.v3.*`, `shall-handoff-v1`, `shall-context-package`), bundle/app identity (`com.shall.controlcenter.personal`, `ShallHost`, `Shall.icns`, current `Shall Control Center.app`), repository/slug `mshall/shall-control-center`, `SHALL_MARKETPLACE`, installed skill id `shall-marketplace`, and the health `app` identifier `Shall Control Center`

No data migration is required for the name change; no code, storage, route, CLI, package or security value was renamed. The docs explicitly forbid a blind global replacement. `brand/shall-53B/`, `brand/shall-logo/`, historical records, evidence and changelog entries remain in place.

## Language and RTL

`docs/guides/vanthor-identity.md` defines: English **Vanthor**; Arabic-localized **فانثور**; `lang="ar"` / `dir="rtl"` for Arabic content; isolate the Latin name with `<bdi>Vanthor</bdi>` / `dir="ltr"`; logical CSS properties; never mirror or flip the wordmark/symbol; no invisible bidi control characters in source. The file documents the exact six-letter code-point sequence and the prose-vs-artwork tagline casing.

## Guard test — `apps/local-runtime/test/vanthor-docs-identity.test.js`

Deterministic, read-only, Node built-ins only (no network/spend/credentials). Seven tests:

1. canonical identity strings appear in `README.md`, `docs/guides/vanthor-identity.md`, `docs/guides/BRANDING.md`; README uses the canonical lockup files, not the legacy hero;
2. Arabic name is exactly **فانثور** with the six approved code points, wrong spellings are rejected, RTL rules (`lang="ar"`, `dir="rtl"`, `<bdi>`, logical CSS, no bidi controls) are present;
3. the seven stable `brand/vanthor` contract files exist and docs reference the contract paths (plus horizontal light/dark variants and `app-icons/`); `design-tokens.json` names Vanthor;
4. every relative Markdown/HTML link in all owned docs resolves inside the repository;
5. visible legacy product names in owned docs appear only in paragraphs/headings that are explicitly legacy/compatibility/migration/historical contexts (code spans and fences are excluded because they are stable identifiers/literals);
6. compatibility sections list stable identifiers (including security identifiers) unchanged and state no data migration;
7. no destructive global replacement: stable script/package/legacy-asset/historical paths survive, package names stay `shall-control-center` / `@shall/shall-store`, renamed-token artifacts (`Vanthor_API_TOKEN`, `@vanthor/`, `scripts/vanthor.mjs`, `Vanthor Control Center`, …) are absent, and `CHANGELOG.md` / historical checkpoint text is untouched.

### Verification (local)

```bash
node --test apps/local-runtime/test/vanthor-docs-identity.test.js
node scripts/secret-scan.mjs
git diff --check
```

- With the w702 brand contract temporarily copied read-only from w702's worktree to untracked `brand/vanthor/` and removed before commit: **7 tests · 7 pass · 0 fail · 0 skipped**. This is the focused green probe.
- On this branch alone before Lead integrates w702: 5 pass / 2 fail, only the brand-file existence and brand-link checks, because `brand/vanthor/**` is w702's scope and is not committed here. **Lead must merge w702 before the final guard rerun.**
- `node scripts/secret-scan.mjs`: **passed — 0 findings** (current tree).
- `git diff --check`: **exit 0**, no whitespace errors.
- No full test suite was run (local shallow slice); the existing `branding.test.js` and other suites were not rerun.

## Remaining allowed legacy references

- Historical records left untouched: `docs/implementation/**` (except this new file), `reports/**`, `CHANGELOG.md`, dated guides (`ACCESSIBILITY_PERFORMANCE_REPORT.md`, `VISUAL_QA_REPORT.md`, `MIGRATION_TEST_EVIDENCE.md`) and all prior commits.
- Legacy assets preserved: `brand/shall-53B/**`, `brand/shall-logo/**`; existing code/tests still import them.
- Stable identifiers/literals listed above (env vars, headers, packages, paths, routes, wire formats, bundle id, health `app` value, CLI file name).
- Code-owned user-facing strings outside this scope still contain the legacy name and were deliberately not changed: e.g. the manual-handoff notice in `packages/shall-providers/src/discovery.js`, game-studio provider display labels in `packages/shall-product/src/gameStudio.js`, and CLI/health strings in `scripts/shall.mjs`. The handoff guide labels the quoted legacy output as a compatibility note. Turning these display strings into Vanthor copy needs a code-owner change (and, for the handoff notice, wire-format review).
- `AGENTS.md` (not owned by this workstream) still uses the legacy product name; it was left untouched.
- `brand/shall-53B/` source hashes, 53B screenshots and the old `docs/guides/BRANDING.md` text are preserved in git history and `reports/evidence/v61-branding-qa-2026-12-21.json`.

## Remaining work (Lead)

1. Merge w702's `brand/vanthor/**` (and docs/brand, generator, tests) before this branch's final verification, then rerun `node --test apps/local-runtime/test/vanthor-docs-identity.test.js` — expected 7/7 green with the contract files present.
2. Review the prose/artwork tagline casing note and align w702's guideline wording (Lead action; artwork is not edited here).
3. Do not merge this branch ahead of w702; no push/PR/merge was performed by w706.
