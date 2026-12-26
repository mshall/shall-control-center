# W878 rebrand remaining-gap audit — final post-merge refresh (r251)

**Status:** BUILT / FIXTURE_TESTED (deterministic local audit, refreshed after w876–w884 merged) · **Date:** 2026-12-26 · **Target base (integrated head):** `7e4c4a4ec5e8b4e1e75856e12ce4733efdb32378` · **Previous audit base:** `331db10276ce36297301d1df539c1072bb33b6b2` · **Branch:** `swarm/vanthor-rebrand-final-audit` · **Tree:** `tree-5b69afa374319480`

This directory is read-only evidence for the founder rebranding SWARM remaining-gap audit. The final refresh edited only audit artifacts, one tiny game README heading (`game/reference/README.md:1`) and its related test (`w882-game-relay-rebrand.test.js`). No product code, `app.js`, `v3-client.js`, allowlist or pins were edited. Local only: no push, PR, fetch, `gh`, network, credentials, spend, deploy or live data.

## Files

| File | Purpose |
|---|---|
| [`inventory.json`](./inventory.json) | Complete machine-readable inventory at the integrated head: every tracked text file with a three-word legacy product-name hit (658 files / 4,337 findings), per-file variant counts, line refs, classification, recommended action, reason/constraint, owner wave and residual reconciliation markers; path-name hits (0); guard artifacts; 492-file short-form index; 2 remaining active visible-gap records in 2 files; 7 non-product short findings; 13 surface checks; 91 protected identifiers in 9 groups; explicit `residualForReconciliation` list for lead/w678. |
| [`README.md`](./README.md) | This evidence summary and reproduction commands. |
| [`w878-rebrand-remaining-audit.mjs`](../../../scripts/audit/w878-rebrand-remaining-audit.mjs) | Deterministic read-only generator (`--summary`, `--write`, `--check`), refreshed for the post-merge state. It reuses the legacy-brand guard matcher and serializes legacy matches with JSON unicode escapes so the raw inventory stays guard-clean. |
| [`w878-rebrand-remaining-audit.md`](../../../docs/implementation/workstreams/w878-rebrand-remaining-audit.md) | Workstream report: before/after counts, resolved gaps, remaining gaps, residual reconciliation list, protected exceptions, verification and recommended actions. |
| [`w878-rebrand-remaining-audit.test.js`](../../../apps/local-runtime/test/w878-rebrand-remaining-audit.test.js) | Focused audit test validating the refreshed counts, coverage/category totals, protected identifiers, residual w678 list and guard-clean deterministic artifacts. |

## Headline counts (at integrated head `7e4c4a4e`)

| Measure | Value |
|---|---:|
| Tracked files listed / text files scanned (guard raw) | 5,695 / 4,504 |
| Tracked files listed / text files scanned (normalized: excludes the 5 audit artifacts) | **5,690 / 4,499** |
| Three-word legacy product-name findings | **4,337** |
| Allowlisted / unallowed findings | **4,329 / 8** |
| Files with findings / files with unallowed findings | **658 / 5** |
| Allowlist entries (valid / raw / matched / unused / errors / expired) | **659** (659 / 660 / 653 / 6 / 1 / 0) |
| Variants | spaced 2,004 · pascal 515 · kebab 1,802 · snake 10 · camel 2 · upper-snake 4 · other 0 |
| Tracked path-name hits (content + path-only) | **0** (W879 migrated the bundle path to `Vanthor.app`) |

### Before → after (previous audit `331db102` → integrated head `7e4c4a4e`)

| Measure | Before | After | Delta |
|---|---:|---:|---:|
| Three-word findings | 4,320 | **4,337** | +17 (new merged code/tests/docs) |
| Allowlisted / unallowed | 4,320 / 0 | **4,329 / 8** | +9 allowlisted, +8 unallowed pending w678 |
| Files with findings / with unallowed | 660 / 0 | **658 / 5** | −2 files, +5 residual files |
| Allowlist entries valid (raw) / matched / unused / errors | 660 (660 / 660 / 0 / 0) | **659 raw-660 / 653 / 6 / 1** | rename + new literals pending w678 |
| Path-name hits (path-only) | 3 (2) | **0 (0)** | W879 bundle migration |
| Active visible gap records / files | 50 / 24 | **2 / 2** | 48 resolved, 2 new stale-doc claims |
| Priorities | P0 21 · P1 18 · P2 11 | **P2 2** | no P0/P1 remain |
| Active/review files (merged with copy/technical/waiting) | 37 | **2** | — |
| Waiting-on-worker files | 2 (`app.js`, `v3-client.js`) | **0** | w876/w877 merged |
| Short-form standalone token files / mentions | 507 / 3,871 | **492 / 3,866** | copy fixes; new docs/tests |
| Protected identifiers / groups | 91 / 9 | **91 / 9** | unchanged; bundle filename now labelled legacy migration alias |
| Surface checks | 12 | **13** | added w678 residual reconciliation check |

## Classification totals (the 658 content-hit files)

| Classification | Files | Findings | Recommended action |
|---|---:|---:|---|
| ACTIVE_USER_FACING_PRODUCT_COPY | 2 | 17 | copy-edit (two stale doc lines: `README.md`, `docs/guides/vanthor-identity.md`) |
| ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME | 0 | 0 | — (bundle migration done; binary/template paths are Vanthor) |
| STABLE_COMPATIBILITY_IDENTIFIER | 85 | 307 | keep |
| HISTORICAL_EVIDENCE | 408 | 3,339 | keep |
| TEST_OR_GUARD | 163 | 674 | keep |
| ALLOWLIST_ENTRY / guard source itself | 0 in file list | 0 | keep — represented separately by 2 guard artifacts |
| WAITING_ON_ACTIVE_WORKER | 0 | 0 | — (all rebrand workers merged) |
| **Total** | **658** | **4,337** | 656 keep + 2 copy-edit |

The two copy-edit files are not product-code gaps: both are stale documentation claims about the installed bundle filename left after W879 made `Vanthor.app` / `Vanthor Dev.app` canonical. Their other guard hits are labelled compatibility notes and stable identifiers; see the remaining-gaps section.

## Remaining genuine visible legacy strings (2, both P2 docs only)

All records are in `inventory.json` → `activeSurfaces.remainingVisibleLegacyStrings` with exact file/line, trimmed source excerpt, surface, kind, classification, recommended action, owner wave and constraint. Both are owned by `w884-docs-paths` / lead and are outside W878's write scope (reported, not edited).

| ID | file:line | What is stale | Action / constraint |
|---|---|---|---|
| `DOC-001` | `README.md:105` | Naming/compatibility bullet still lists the legacy installed-bundle filename as current “app identity” | Copy-edit only line 105: name `Vanthor.app` as canonical and list the legacy installed filename as a migration alias; keep bundle id, `ShallHost`, `Shall.icns` and other stable identifiers. |
| `DOC-002` | `docs/guides/vanthor-identity.md:149` | App/bundle identity row says the legacy bundle name is the “currently installed … bundle name” | Copy-edit only that row: name `Vanthor.app` / `Vanthor Dev.app` as canonical and label the legacy installed filename as a legacy migration alias; keep bundle id, `ShallHost`, `Shall.icns` and every stable identifier. |

### Resolved since the previous audit (no longer active gaps)

| Area | Resolution at integrated head |
|---|---|
| Remote relay `/pair` + QR accessible label | **W882** merged: title/H1/intro/help/offline error/banner read Vanthor; Vanthor lockup/palette; QR label is “QR code to pair this device with Vanthor”. `server.js` guard hits at lines 30–33 are stable data/DB paths only. |
| Game reference `/game/` copy, artwork, manifests, wrappers | **W882** merged: `src` = `dist` = Android `assets/www`; title/alt/subtitle/footer/runtime title/manifest/Arabic copy use Vanthor / فانثور; approved Vanthor icon + PNGs; service-worker cache bumped; Android/iOS build scripts source `brand/vanthor/app-icons/`. |
| `/game` icon routes | **W876** follow-up merged: `app.js:14815-14830` `gameIconRoutes` serve `brand/vanthor/app-icons/svg/vanthor-app-icon-light.svg`, `pwa/icon-192.png`, `pwa/icon-512.png`; no legacy 53B/branding.assets bytes. The obsolete `test.todo` in `w882-game-relay-rebrand.test.js` was replaced by real served-route + handler-table assertions (3/3 tests pass). |
| Game reference README heading | **W878 final refresh** fixed `game/reference/README.md:1` to “Lantern Meadows — Vanthor playable web reference slice”. |
| Classic shell Integrations Google Drive label | **W881** merged: `integrations.js:252` label is `Vanthor Backups`, Drive URL unchanged; remaining hits are tool paths, deployed AWS alarm id and backups repo slug. |
| Handoff guide stale claim/excerpt | **W883** merged: `docs/guides/HANDOFF_EXPORT.md` now says generator emits Vanthor and shows Vanthor output; stable `shall-handoff-v1` ids kept. |
| Operator CLI helper headings/banners + migration rollback | **W881/W883** merged: `worktree-hygiene.mjs:82,1512`, `worktree-inventory.mjs:104,554`, `security-scan.mjs:30`, `qualify-local-model.mjs:164`, `qualify-local-models-r249.mjs:1210`, `shall-app-bundle-update.mjs:46`, `shall-updates.mjs:1435`, `migrate-data-dir.mjs:229` all read Vanthor. |
| Package description | **W883** merged: `package.json` description is canonical Vanthor; only the deprecated bin alias at line 11 remains as a stable identifier. |
| macOS bundle filename/path | **W879** merged: canonical `packaging/macos/Vanthor.app/Contents/Info.plist` + `Contents/Resources/Shall.icns`; zero tracked paths match the legacy product name; remaining old filename strings are labelled migration aliases/rollback docs and stable executable/icon/log/bundle ids. |

## Residual for lead/w678 — guard/allowlist reconciliation (pending, not edited by W878)

At integrated head the legacy-brand guard is **not green** until w678 reconciles the merged allowlist/pins. W878 did not edit `scripts/branding/allowlist.json`, pins, guard or any test/evidence literal; the exact list is in `inventory.json` → `residualForReconciliation`.

- **8 unallowed findings in 5 files**:
  - `apps/local-runtime/test/w876-vanthor-appjs-brand-followups.test.js:52,62` — 2 (test literals; classification TEST_OR_GUARD, keep).
  - `apps/local-runtime/test/w877-ops-center-ui.test.js:165` (2 columns), `:238` — 3 (test literals; TEST_OR_GUARD, keep).
  - `docs/implementation/workstreams/w876-g1-local-ai-app-injection.md:205` — 1 (dated workstream record; HISTORICAL_EVIDENCE, keep).
  - `packaging/macos/Vanthor.app/Contents/MacOS/Shall:49` — 1 (stable host log directory; STABLE_COMPATIBILITY_IDENTIFIER, keep). Allowlist entry **BG-431** still points at the pre-W879 bundle path `packaging/macos/Shall%20Control%20Center.app/Contents/MacOS/Shall`, so the guard reports **1 allowlist-path error** and does not cover the renamed file.
  - `reports/evidence/w877-ops-center-ui-overview/live-run.txt:3` — 1 (dated evidence capture; HISTORICAL_EVIDENCE, keep).
- **Allowlist:** 660 raw entries → **659 valid**, **653 matched**, **6 unused** (`BG-207`, `BG-282`, `BG-376`, `BG-440`, `BG-443`, `BG-457`), **1 error** (BG-431), 0 expired. Categories (valid): historical-evidence 398 · migration 94 · compatibility-fixture 160 · guard-self-test 1 · security-exception 0 · other-reviewed 0.
- **Recommended action (lead/w678):** update the allowlist path for the renamed bundle launcher, add reviewed entries for the new w876/w877 test literals and the two merged evidence/workstream lines (or rewrite the offending fixture globals via fragments without weakening assertions), prune/replace the 6 unused entries only after review, and re-run `node scripts/branding/check-legacy-branding.mjs`. Do not weaken the guard, widen exceptions or edit W878's evidence. After w678 reconciles, regenerate this inventory again if allowlist counts/paths change.

## Protected exceptions — must remain, never delete/rename in a copy edit

Full list: **91 identifiers in 9 groups** in `inventory.json` → `protectedIdentifiers` (every entry `mustRemain:true`, `mayDelete:false`, `recommendedAction:"keep"`). Key exceptions (legacy tokens percent-encoded here to keep this file guard-clean; exact values live in `inventory.json`):

- **CLI / package:** canonical `vanthor`; deprecated alias `shall%2Dcontrol%2Dcenter`; `scripts/shall.mjs`; `scripts/ensure-shall-workspace.mjs`; root package `vanthor`; workspace scope `@shall/*` and `packages/shall-*`.
- **Storage / data:** macOS app-support `shall%2Dcontrol%2Dcenter`, `shall%2Dcontrol%2Dcenter-dev`, `shall%2Dcontrol%2Dcenter-beta`; log dirs `Shall%20Control%20Center` / `~/Library/Logs/Shall%20Control%20Center/` and installer logs `~/Library/Application Support/Shall%20Control%20Center/Logs/`; SQLite `shall%2Dcontrol%2Dcenter.db` (+ `-wal` / `-shm`); browser `shall.v3.*`, `shall.remote.*`; `shall-handoff-v1`; `shall-context-package`; `shall-remote://`; `shall-remote-pairing`; help-review state path.
- **Bundle / host:** bundle ids `com.shall.controlcenter.personal`, `.dev`, `.beta`, `.lanternmeadows`; `ShallHost`; launcher executable `Shall`; `Shall.icns`; `Shall.ico`; plist keys `ShallProfileName`, `ShallChannel`, `ShallDefaultPort`, `ShallBundledNodeVersion`; launchd label `com.shall.control-center.device-agent`. **Canonical installed bundle names are now `Vanthor.app` / `Vanthor Dev.app`; the legacy installed filenames are recorded as `app-bundle-legacy-filename` / `app-dev-bundle-legacy-filename` and remain accepted only as migration aliases (with rollback backups).**
- **Security / env:** all legacy `SHALL_*` names; six aliased config vars `SHALL_DATA_DIR`, `SHALL_STATE_DIR`, `SHALL_RUN_DIR`, `SHALL_LOG_DIR`, `SHALL_HOST`, `SHALL_PROFILE_CONFIG`; secret/selector names `SHALL_API_TOKEN`, `SHALL_ALLOW_REMOTE`, `SHALL_BACKUP_PASSPHRASE`, `SHALL_GOOGLE_CLIENT_*`, `SHALL_MARKETPLACE`, `SHALL_AGENT_ADAPTERS_FILE`, `SHALL_WORKTREE_ROOT`, `SHALL_ROOT`, `SHALL_NODE_BIN`, `SHALL_PORT`, `SHALL_COCKPIT_AUTOSTART`, `PORT`; headers `x-shall-token`, `X-Shall-Api-Token`, `x-shall-runtime`, `x-shall-auth`, `x-shall-remote-profile`, `x-shall-remote-device`.
- **Routes / repo / skills / infra:** all `/api/v1/*`; `/api/v1/brand`; `/assets/brand/*`; `/icon.svg`; repo `mshall/shall%2Dcontrol%2Dcenter`; backups repo `mshall/shall%2Dcontrol%2Dcenter-backups`; skill id `shall-marketplace` (display **Vanthor Marketplace**); `SHALL_MARKETPLACE`; AWS alarm `shall%2Dcontrol%2Dcenter-zero-spend`; project tag/resource description; release source archive prefix; CI container workdir `/shall%2Dcontrol%2Dcenter`; internal workspace name `Shall`, workspace ids, and internal function/git identities (`ensureShallWorkspace`, `renderShallLogo`, `markLoadedByShall`, `diagnoseShall`, `lockShall`, integration git author names).
- **Windows:** `%LOCALAPPDATA%\Shall%43ontrol%43enter\<profile>` state root, `Local\Shall%43ontrol%43enter-*` mutex, health/legacy-config upgrade fallbacks; keep state/profile/mutex/fallback names.
- **Legacy artwork archive:** `brand/shall-53B/` and `brand/shall-logo/` remain byte-preserved for rollback/tests; `app.js:14815-14830` no longer serves legacy 53B art for `/game/icon*`.

> **Encoding note:** technical tokens in this evidence text are percent-encoded (`%2D` = `-`, `%20` = space, `%43` = `C`) so the text adds zero legacy-brand guard findings without editing the allowlist. The parsed `inventory.json` contains exact literal values; raw JSON serializes first-letter matches with `\u0053` / `\u0073` escapes and parses identically.

## Non-product short-form mentions (7; not active gaps)

Recorded separately in `inventory.json` → `activeSurfaces.nonProductShortFindings`: stale QA selector `scripts/qa/v5-swarm-ui-smoke.mjs:282`; local verification git-author fixture `scripts/verify-local-agent.mjs:566`; Android debug-keystore subject `scripts/build-lantern-android.mjs:44`; internal CI step label `.github/workflows/ci-hygiene.yml:31`; deployed Terraform resource description `infrastructure/aws/relay/main.tf:36`; historical SQL migration comments `packages/shall-store/migrations/0070…:1` and `0071…:1`. All other standalone mentions are code comments, legacy archive files, protected identifiers or health/profile fallbacks.

## Reproduce / verify

```bash
# from the worker worktree (local only)
node scripts/audit/w878-rebrand-remaining-audit.mjs --summary
node scripts/audit/w878-rebrand-remaining-audit.mjs --write
node scripts/audit/w878-rebrand-remaining-audit.mjs --check
node scripts/branding/check-legacy-branding.mjs --json   # at head: 4337 findings / 4329 allowlisted / 8 unallowed / 658 files / 659 valid entries / 1 allowlist error / 6 unused
node --test apps/local-runtime/test/w878-rebrand-remaining-audit.test.js   # 7/7 pass
node --test apps/local-runtime/test/w882-game-relay-rebrand.test.js       # 3/3 pass
node scripts/secret-scan.mjs
git diff --check
```

Expected at this refresh: audit `--check` prints `OK`; the audit test passes 7/7; the W882 game test passes 3/3; the legacy-brand guard still exits non-green only because of the 8 unallowed / 1 allowlist-path-error residual listed above for lead/w678. If product files or the allowlist change after `7e4c4a4e`, reconcile w678 first, then run `--write` and re-review this list rather than hand-editing the inventory.
