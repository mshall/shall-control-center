# VANTHOR-DOCS-LOCALIZATION — Vanthor identity, language usage and documentation compatibility

**Branch:** `swarm/vanthor-docs-localization` · **Base:** `ceec52326149c96ffb39345fc14c515e673fa40d` · **Owner:** w706-docs-localization · **Date:** 2026-12-25 (Asia/Dubai)
**Evidence labels:** BUILT; FIXTURE_TESTED (focused guard in a disposable probe with w702's brand contract and w704's CLI identity overlaid); integration/full-suite UNVERIFIED.
**Constraints honoured:** local-only; no push, PR, merge, fetch, gh, network, spend, credentials, Keychain, deploy or live data. Documentation and one read-only test only.

## Scope and files

Documentation-only rebrand to the canonical Vanthor identity, with Arabic name usage/RTL guidance, an explicit compatibility boundary and a deterministic guard. This workstream edits documentation and its test; it does not edit runtime, package, CLI, route, UI, database, brand-asset, report or changelog files. The canonical CLI/environment changes are w704's code work (`b0efdd9f`, `9436810b`) and are documented here from its committed source and help output.

Modified (18):

- Top level: `AGENTS.md`, `README.md`, `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `DELIVERY.md`
- Guides: `docs/guides/BRANDING.md`, `docs/guides/DESIGN_SYSTEM.md`, `docs/guides/OWNER_QUICK_START.md`, `docs/guides/MACOS_APP.md`, `docs/guides/OPERATIONS_CLI.md`, `docs/guides/PRIVATE_REMOTE_ACCESS.md`, `docs/guides/SECURITY_AND_PRIVACY.md`, `docs/guides/DEEPSEEK_INTEGRATION.md`, `docs/guides/HANDOFF_EXPORT.md`, `docs/guides/SHALL_MARKETPLACE_SKILL.md`, `docs/guides/V6_GAME_STUDIO_FOUNDATION.md`, `docs/guides/BACKUP_AND_RECOVERY.md`

New (3):

- `docs/guides/vanthor-identity.md` — canonical name, language/RTL usage, compatibility and migration guide
- `docs/implementation/workstreams/vanthor-docs-localization.md` — this record
- `apps/local-runtime/test/vanthor-docs-identity.test.js` — deterministic documentation guard (8 tests)

Not touched: `docs/implementation/**` other than this new workstream; `reports/**`; `CHANGELOG.md`; `docs/archive/**`; brand assets/guidelines owned by w702 (`brand/vanthor/**`, `docs/brand/**`); UI source; package/CLI files; pins/R01; global `~/.dsh` instruction files.

Follow-ups (same branch, Lead requests):

- Root `AGENTS.md` — the only repo-local agent instruction file found — now states that Vanthor is the canonical product identity and carries the same compatibility boundary, while all of its existing rules are preserved unchanged and legacy-name mentions remain only in the explicit naming/compatibility paragraph. No other instruction file or unrelated instruction was altered.
- w704 CLI follow-up: `docs/guides/OPERATIONS_CLI.md` (plus README, `vanthor-identity.md`, `OWNER_QUICK_START.md`, `MACOS_APP.md`, `SECURITY.md`, `SECURITY_AND_PRIVACY.md`, `AGENTS.md`, `PRIVATE_REMOTE_ACCESS.md`, `BACKUP_AND_RECOVERY.md`) documents the canonical `vanthor` command, the deprecated `shall-control-center` alias, the still-working `node scripts/shall.mjs …` path, canonical `VANTHOR_*` CLI configuration variables with legacy `SHALL_*` fallback for exactly six names, and the legacy-only security/profile exceptions. Only options present in w704's `--help` are documented.

## Canonical identity documented

- Product name (English): **Vanthor**; Arabic-localized name: **فانثور** (U+0641 U+0627 U+0646 U+062B U+0648 U+0631).
- Positioning: **The Unified AI Operating Platform**.
- Prose tagline: **Intelligence. Under Your Command.** The outlined tagline inside the approved vertical lockup is fixed uppercase artwork (`INTELLIGENCE. UNDER YOUR COMMAND.`) and is never edited, re-cased, translated or retyped. Lead confirmed this prose/artwork distinction; w702 owns the artwork wording in `brand/vanthor/brand-guidelines.md`.
- Symbol: **Collective symbol**; wordmark: **Custom Futuristic wordmark**.
- Brand authority and palette: `brand/vanthor/README.md`, `brand/vanthor/brand-guidelines.md`, `brand/vanthor/design-tokens.json`, `brand/vanthor/svg/vanthor-{symbol,wordmark,horizontal,vertical}.svg` (+ light/dark variants) and `brand/vanthor/app-icons/`. Documentation links these files and does not duplicate or invent palette values.
- `README.md` uses `# Vanthor` plus the approved horizontal light/dark lockup, the positioning and the tagline; it links the identity guide and the canonical brand contract.

## Compatibility boundary

Legacy names — “Shall Control Center”, “Shall”, “Shall Marketplace”, “Shall Design System”, the “Shall 53B” brand era — are documented as **compatibility aliases only**. They may appear in historical/audit/evidence records, in a labelled compatibility/migration note, or as stable identifiers; never as current headings or current product copy.

`README.md` (“Naming and compatibility”) and `docs/guides/vanthor-identity.md` (“Identifiers: canonical names and stable compatibility names”) list the boundary:

- Canonical CLI and CLI-configuration names with legacy fallback: the `vanthor` command (`shall-control-center` deprecated alias; `node scripts/shall.mjs …` still works) and six `VANTHOR_*` variables — `VANTHOR_DATA_DIR`, `VANTHOR_STATE_DIR`, `VANTHOR_RUN_DIR`, `VANTHOR_LOG_DIR`, `VANTHOR_HOST`, `VANTHOR_PROFILE_CONFIG` — with the same-suffix `SHALL_*` fallback. A canonical variable that is present wins even when empty; the legacy fallback applies only when the canonical variable is absent. Only these six are aliased.
- Security identifiers explicitly unchanged and legacy-only (never aliased): `SHALL_API_TOKEN`, `SHALL_ALLOW_REMOTE`, `SHALL_BACKUP_PASSPHRASE`, `x-shall-token` / `X-Shall-Api-Token`, `x-shall-runtime`. No `VANTHOR_*` security alias exists.
- Legacy-only runtime/profile names: `SHALL_ROOT`, `SHALL_NODE_BIN`, `SHALL_PORT` (profile-file keys), `PORT`, `SHALL_COCKPIT_AUTOSTART`, `SHALL_MARKETPLACE`, `SHALL_AGENT_ADAPTERS_FILE`, scheduler/resource `SHALL_*` variables. The child runtime keeps the `SHALL_DATA_DIR` / `SHALL_HOST` variable names.
- Stable identifiers: workspace packages/imports (`@shall/*`, `packages/shall-*`; root package name `vanthor` with `bin` names `vanthor` and deprecated `shall-control-center`), script paths (`scripts/shall.mjs`, `scripts/ensure-shall-workspace.mjs`), routes (`/api/v1/*`), storage/formats (`~/Library/Application Support/shall-control-center/`, `shall.v3.*`, `shall-handoff-v1`, `shall-context-package`), bundle/app identity (`com.shall.controlcenter.personal`, `ShallHost`, `Shall.icns`, current `Shall Control Center.app`), repository/slug `mshall/shall-control-center`, installed skill id `shall-marketplace`, and the health `app` field (CLI accepts canonical `Vanthor` and legacy `Shall Control Center` channel values).

No data migration is required for the name change. The docs explicitly forbid a blind global replacement and a blanket `SHALL_` → `VANTHOR_` rename: only the six CLI configuration variables are aliased. `brand/shall-53B/`, `brand/shall-logo/`, historical records, evidence and changelog entries remain in place.

## Language and RTL

`docs/guides/vanthor-identity.md` defines: English **Vanthor**; Arabic-localized **فانثور**; `lang="ar"` / `dir="rtl"` for Arabic content; isolate the Latin name with `<bdi>Vanthor</bdi>` / `dir="ltr"`; logical CSS properties; never mirror or flip the wordmark/symbol; no invisible bidi control characters in source. The file documents the exact six-letter code-point sequence and the prose-vs-artwork tagline casing.

## Guard test — `apps/local-runtime/test/vanthor-docs-identity.test.js`

Deterministic, read-only, Node built-ins only (no network/spend/credentials). Eight tests:

1. canonical identity strings appear in `README.md`, `docs/guides/vanthor-identity.md`, `docs/guides/BRANDING.md`; README uses the canonical lockup files, not the legacy hero;
2. Arabic name is exactly **فانثور** with the six approved code points, wrong spellings are rejected, RTL rules (`lang="ar"`, `dir="rtl"`, `<bdi>`, logical CSS, no bidi controls) are present;
3. the seven stable `brand/vanthor` contract files exist and docs reference the contract paths (plus horizontal light/dark variants and `app-icons/`); `design-tokens.json` names Vanthor;
4. every relative Markdown/HTML link in all owned docs resolves inside the repository;
5. visible legacy product names in owned docs (including root `AGENTS.md`) appear only in paragraphs/headings that are explicitly legacy/compatibility/migration/historical contexts (code spans and fences are excluded because they are stable identifiers/literals);
6. compatibility sections list stable identifiers (including security identifiers) unchanged and state no data migration;
7. CLI identity: canonical `vanthor` command and deprecated `shall-control-center` alias; all six canonical `VANTHOR_*` names with their `SHALL_*` fallbacks in `OPERATIONS_CLI.md`, `vanthor-identity.md`, README and AGENTS; canonical-wins-even-when-empty rule; only the six implemented `VANTHOR_*` tokens exist anywhere in owned docs; security/secret/profile identifiers stay legacy-only;
8. no destructive global replacement: stable script/legacy-asset/historical paths survive; root package is `vanthor` with both bins on `apps/local-runtime/bin/vanthor.mjs`; workspace scope stays `@shall/*` (`@shall/local-runtime`, `@shall/shall-store`); renamed-token artifacts (`Vanthor_API_TOKEN`, `@vanthor/`, `scripts/vanthor.mjs`, `Vanthor Control Center`, …) are absent; `CHANGELOG.md` and historical checkpoint text are untouched.

### Verification (local)

```bash
node --test apps/local-runtime/test/vanthor-docs-identity.test.js
node scripts/secret-scan.mjs
git diff --check
```

- Disposable probe with w702's `brand/vanthor/**` and w704's CLI identity files (commits `b0efdd9f`, `9436810b`) overlaid: **8 tests · 8 pass · 0 fail · 0 skipped**. The probe was outside the committed tree and was removed; neither w702's nor w704's files are committed here.
- On this branch alone before Lead integrates w702 + w704: **5 pass / 3 fail** — only the brand-file existence check, the brand-link check and the `vanthor` package/bin assertion (`package.json` still names `shall-control-center` here). These are integration dependencies, not docs regressions. **Lead must merge w702 and w704 before the final guard rerun.**
- `node scripts/secret-scan.mjs`: **passed — 0 findings** (current tree).
- `git diff --check`: **exit 0**, no whitespace errors.
- No full test suite was run (local shallow slice); the existing `branding.test.js` and other suites were not rerun.

## Remaining allowed legacy references

- Historical records left untouched: `docs/implementation/**` (except this new file), `reports/**`, `CHANGELOG.md`, dated guides (`ACCESSIBILITY_PERFORMANCE_REPORT.md`, `VISUAL_QA_REPORT.md`, `MIGRATION_TEST_EVIDENCE.md`) and all prior commits.
- Legacy assets preserved: `brand/shall-53B/**`, `brand/shall-logo/**`; existing code/tests still import them.
- Stable identifiers/literals and legacy fallbacks listed above (env vars, headers, packages, paths, routes, wire formats, bundle id, health `app` values, CLI file name).
- Code-owned user-facing strings outside this scope still contain the legacy name and were deliberately not changed: the manual-handoff notice in `packages/shall-providers/src/discovery.js`, game-studio provider display labels in `packages/shall-product/src/gameStudio.js`, and the runtime brand/health `app` value and startup log in `apps/local-runtime/src/brand.js` / `server.js` (w704's CLI accepts both names; its own help/version/status text is canonical). The handoff guide labels the quoted legacy output as a compatibility note. Turning these display strings into Vanthor copy needs a code-owner change (and, for the handoff notice, wire-format review).
- Root `AGENTS.md` uses Vanthor as the canonical product identity; its legacy-name mentions remain only in its labelled naming/compatibility paragraph and stable identifier literals.
- `brand/shall-53B/` source hashes, 53B screenshots and the old `docs/guides/BRANDING.md` text are preserved in git history and `reports/evidence/v61-branding-qa-2026-12-21.json`. `Makefile`'s header comment still names the legacy product (not owned by this workstream).

## Remaining work (Lead)

1. Merge w702's `brand/vanthor/**` and w704's CLI identity commits (`b0efdd9f`, `9436810b`) before this branch's final verification, then rerun `node --test apps/local-runtime/test/vanthor-docs-identity.test.js` — expected 8/8 green with the contract files and `vanthor` package/bin metadata present.
2. Review the prose/artwork tagline casing note and align w702's guideline wording (Lead action; artwork is not edited here).
3. Do not merge this branch ahead of w702/w704; no push/PR/merge was performed by w706.
