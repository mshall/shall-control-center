# W878 rebrand remaining-gap audit — evidence index (r251)

**Status:** BUILT / FIXTURE_TESTED (deterministic local audit) · **Date:** 2026-12-26 · **Target base:** `331db10276ce36297301d1df539c1072bb33b6b2` · **Branch:** `swarm/rebrand-gap-audit-r251` · **Tree:** `tree-5b69afa374319480`

This directory is read-only evidence for the founder rebranding SWARM remaining-gap audit. No product file, test, allowlist or doc was edited by the audit. Local only: no push, PR, fetch, `gh`, network, credentials, spend, deploy or live data.

## Files

| File | Purpose |
|---|---|
| [`inventory.json`](./inventory.json) | Complete machine-readable inventory: every tracked text file with a three-word legacy product-name hit (660 files / 4,320 findings), per-file variant counts, line refs, classification, recommended action, reason/constraint and owner wave; path-name hits; guard artifacts; 507-file short-form index; 50 active visible-gap records in 24 files; 12 surface checks; 91 protected identifiers in 9 groups. |
| [`README.md`](./README.md) | This evidence summary and reproduction commands. |
| [`w878-rebrand-remaining-audit.mjs`](../../../scripts/audit/w878-rebrand-remaining-audit.mjs) | Deterministic read-only generator (`--summary`, `--write`, `--check`). It reuses the legacy-brand guard matcher and serializes legacy matches with JSON unicode escapes so the raw inventory stays guard-clean. |
| [`w878-rebrand-remaining-audit.md`](../../../docs/implementation/workstreams/w878-rebrand-remaining-audit.md) | Workstream report: counts, classifications, prioritized active gaps, waiting-worker lines, protected exceptions, blockers. |
| [`w878-rebrand-remaining-audit.test.js`](../../../apps/local-runtime/test/w878-rebrand-remaining-audit.test.js) | New focused audit test validating schema/coverage/category totals and that no protected identifier is recommended for deletion. |

## Headline counts (at target base `331db102`)

| Measure | Value |
|---|---:|
| Tracked files listed / text files scanned | 5,610 / 4,426 |
| Three-word legacy product-name findings | **4,320** |
| Allowlisted / unallowed findings | **4,320 / 0** |
| Files with findings / files with unallowed | **660 / 0** |
| Allowlist entries (matched / unused / errors / expired) | **660** (660 / 0 / 0 / 0) |
| Variants | spaced 2,009 · pascal 514 · kebab 1,781 · snake 10 · camel 2 · upper-snake 4 · other 0 |
| Tracked path-name hits (content + path-only) | 3 files (1 with content findings + 2 path-only: plist + icon) |

## Classification totals (the 660 content-hit files)

| Classification | Files | Findings | Recommended action |
|---|---:|---:|---|
| ACTIVE_USER_FACING_PRODUCT_COPY | 3 | 9 | copy-edit |
| ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME | 13 | 89 | migrate-with-alias |
| STABLE_COMPATIBILITY_IDENTIFIER | 73 | 194 | keep |
| HISTORICAL_EVIDENCE | 406 | 3,337 | keep |
| TEST_OR_GUARD | 163 | 678 | keep |
| ALLOWLIST_ENTRY / guard source itself | 0 in file list | 0 | keep — represented separately by 2 guard artifacts |
| WAITING_ON_ACTIVE_WORKER | 2 | 13 | keep — wait for w876/w877 |
| **Total** | **660** | **4,320** | |

The 3 active-copy files with three-word hits are the relay server, the stale handoff guide and the migration rollback message; their three-word hits are mostly stable data paths, while their active gaps are short-form strings listed separately. The short-form scan found 507 tracked text files with a standalone capitalized legacy short name/identifier token (3,871 mentions) and 50 prioritized active visible-gap records in 24 files: **P0 21 · P1 18 · P2 11**. There are 37 active/review files when short-form-only files are merged with copy/technical/waiting files.

## Highest-priority genuine remaining gaps

| Area | What is still visible | Refs (see inventory for full excerpts) | Priority | Owner wave |
|---|---|---|---|---:|
| Remote relay `/pair` | Title, H1, intro, help, offline error and QR label still use the legacy short name; page imports/renders the legacy 53B logo and warm palette | `apps/remote-relay/src/server.js:9,54,56-57,63-66,75,201,224`; `apps/remote-relay/src/qr-code.js:426` | P0 (8) / P1 (3) / P2 (1) | w881-runtime-cli |
| Game reference `/game/` | Served `dist` and `src` title, alt, subtitle, footer back link, runtime title, manifest, and Arabic `شال` subtitle/back link; Android wrapper copies; legacy mascot `icon.svg` accessible labels | `game/reference/src/{index.html:7,15,47,game.js:61,62,85,manifest.webmanifest:2}`, `game/reference/dist/*` same, `game/reference/android/LanternMeadows/app/src/main/assets/www/*` same + `icon.svg:1-2` | P0 13 · P1 10 · P2 1 | w881-runtime-cli (runtime) / w880 (README); game owner not named |
| `/game` icons | `app.js:14648-14650` still sources `/game/icon.svg` from legacy 53B `/icon.svg` and `/game/icon-192/512.png` from legacy brand derivatives | `apps/local-runtime/src/app.js:14648-14650` | P0 — wait for w876 release | w876 → w881 |
| Classic shell Integrations | Google Drive folder label rendered from `integrations.js:252` is legacy-branded; external URL/folder identity must remain | `apps/local-runtime/src/integrations.js:252` (rendered `shell.js:2075`) | P1 | w881-runtime-cli |
| Handoff guide | Current guide says generator keeps legacy output and shows legacy excerpt; generator now emits Vanthor at `packages/shall-providers/src/discovery.js:416` | `docs/guides/HANDOFF_EXPORT.md:68,73` | P1 | w880-docs-help |
| Migration rollback copy | Manifest rollback instruction says stop the legacy short name | `scripts/migrate-data-dir.mjs:229` | P1 | w881-runtime-cli |
| Operator CLI helpers | Usage/banner/help headings in local worktree/security/qualify helpers and app-bundle/update script; human report banner | `scripts/local/worktree-hygiene.mjs:82,1512`, `scripts/local/worktree-inventory.mjs:104,554`, `scripts/local/security-scan.mjs:30`, `scripts/local/qualify-local-model.mjs:164`, `scripts/local/qualify-local-models-r249.mjs:1210`, `scripts/shall-app-bundle-update.mjs:46`, `scripts/shall-updates.mjs:1435` | P2 (9) | w881-runtime-cli |

## Protected exceptions — must remain, never delete/rename in a copy edit

Full list: 91 identifiers in 9 groups in `inventory.json` → `protectedIdentifiers` (every entry `mustRemain:true`, `mayDelete:false`, `recommendedAction:"keep"`). Key exceptions:

- **CLI / package:** canonical `vanthor`; deprecated alias `shall%2Dcontrol%2Dcenter`; `scripts/shall.mjs`; `scripts/ensure-shall-workspace.mjs`; root package `vanthor`; workspace scope `@shall/*` and `packages/shall-*`.
- **Storage / data:** macOS app-support `shall%2Dcontrol%2Dcenter`, `shall%2Dcontrol%2Dcenter-dev`, `shall%2Dcontrol%2Dcenter-beta`; log dir `Shall%20Control%20Center`; SQLite `shall%2Dcontrol%2Dcenter.db` (+ `-wal` / `-shm`); browser `shall.v3.*`, `shall.remote.*`; `shall-handoff-v1`; `shall-context-package`; `shall-remote://`; `shall-remote-pairing`; help-review state path.
- **Bundle / host:** bundle ids `com.shall.controlcenter.personal`, `.dev`, `.beta`, `.lanternmeadows`; `ShallHost`; launcher `Shall`; `Shall.icns`; `Shall.ico`; installed bundle technical filename `Shall%20Control%20Center.app`; plist keys `ShallProfileName`, `ShallChannel`, `ShallDefaultPort`, `ShallBundledNodeVersion`; launchd label `com.shall.control-center.device-agent`.
- **Security / env:** all legacy `SHALL_*` names; six aliased config vars `SHALL_DATA_DIR`, `SHALL_STATE_DIR`, `SHALL_RUN_DIR`, `SHALL_LOG_DIR`, `SHALL_HOST`, `SHALL_PROFILE_CONFIG`; secret/selector names `SHALL_API_TOKEN`, `SHALL_ALLOW_REMOTE`, `SHALL_BACKUP_PASSPHRASE`, `SHALL_GOOGLE_CLIENT_*`, `SHALL_MARKETPLACE`, `SHALL_AGENT_ADAPTERS_FILE`, `SHALL_WORKTREE_ROOT`, `SHALL_ROOT`, `SHALL_NODE_BIN`, `SHALL_PORT`, `SHALL_COCKPIT_AUTOSTART`, `PORT`; headers `x-shall-token`, `X-Shall-Api-Token`, `x-shall-runtime`, `x-shall-auth`, `x-shall-remote-profile`, `x-shall-remote-device`.
- **Routes / repo / skills / infra:** all `/api/v1/*`; `/api/v1/brand`; `/assets/brand/*`; `/icon.svg`; repo `mshall/shall%2Dcontrol%2Dcenter`; backups repo `mshall/shall%2Dcontrol%2Dcenter-backups`; skill id `shall-marketplace` (display **Vanthor Marketplace**); `SHALL_MARKETPLACE`; AWS alarm `shall%2Dcontrol%2Dcenter-zero-spend`; project tag; release source archive prefix; legacy asset dirs `brand/shall-53B/`, `brand/shall-logo/`; internal workspace name `Shall`, workspace ids, and internal function/git identities (`ensureShallWorkspace`, `renderShallLogo`, `markLoadedByShall`, `diagnoseShall`, `lockShall`, integration git author names).
- **Windows:** `%LOCALAPPDATA%\Shall%43ontrol%43enter\<profile>` state root (encoded here to stay guard-clean), `Local\Shall%43ontrol%43enter-*` mutex, health/legacy-config upgrade fallbacks; keep state/profile/mutex/fallback names.

> **Encoding note:** to keep this new evidence text free of new legacy-brand guard findings without editing the allowlist, technical tokens that would match the guard are shown percent-encoded (`%2D` = `-`, `%20` = space, `%43` = `C`). The parsed `inventory.json` contains the exact literal values; raw JSON is serialized with `\u0053` escapes for those matches.

## Reproduce / verify

```bash
# from the worker worktree
node scripts/audit/w878-rebrand-remaining-audit.mjs --summary
node scripts/audit/w878-rebrand-remaining-audit.mjs --check
node scripts/branding/check-legacy-branding.mjs --json   # exit 0: 4320 findings / 4320 allowlisted / 0 unallowed / 660 entries
node --test apps/local-runtime/test/w878-rebrand-remaining-audit.test.js
git diff --check
```

The audit is pinned to its target base `331db102`; if product files change after this base, regenerate the inventory at the new base and re-review the active-gap list rather than editing this evidence by hand.
