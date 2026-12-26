# W878 — Founder rebranding SWARM remaining-gap audit and inventory (final post-merge refresh, r251)

> **Status:** **BUILT** (local audit deliverable only) · **FIXTURE_TESTED** (deterministic audit script + focused test + W882 game route test) · **Date:** 2026-12-26
> **Target base (integrated head):** `7e4c4a4ec5e8b4e1e75856e12ce4733efdb32378` · **Previous audit base:** `331db10276ce36297301d1df539c1072bb33b6b2` · **Branch:** `swarm/vanthor-rebrand-final-audit` · **Worktree:** `.worktrees/worker-885-rebrand-final-audit` · **Tree:** `tree-5b69afa374319480`
> **Boundary:** refreshed audit artifacts only, plus one tiny documentation-only leftover (`game/reference/README.md:1`) and its related test (`w882-game-relay-rebrand.test.js`, replacing the obsolete `test.todo` with real route assertions). **No product code, `app.js`, `v3-client.js`, allowlist or pins edits**; no push/PR/fetch/`gh`, no Kiorly, no network, credentials, spend or deploy. Local evidence: [`reports/evidence/rebrand-remaining-r251/`](../../../reports/evidence/rebrand-remaining-r251/README.md).

**Headline at integrated head `7e4c4a4e`:** all w876–w884 rebrand work is merged. The legacy-brand guard reports **4,337 findings, 4,329 allowlisted, 8 unallowed across 658 files**; the 8 unallowed are residual test/evidence/stable-log-dir literals awaiting **lead/w678 allowlist reconciliation** (plus 1 allowlist path error for the renamed bundle launcher). No product-code gap remains. After fixing the game README heading in this refresh, **only 2 genuine visible legacy strings remain — both P2 stale documentation claims in 2 files** (`README.md:105`, `docs/guides/vanthor-identity.md:149`), owned by w884/lead and outside W878's write scope. All 50 prior gap records are resolved or superseded; P0/P1 remaining = 0. **91 protected identifiers in 9 groups** must remain.

---

## 1. Scope, sources and method (final refresh)

Audited tracked files only, at integrated head `7e4c4a4e`, against:
- [`docs/guides/vanthor-identity.md`](../../guides/vanthor-identity.md) — canonical identity and stable/alias boundary;
- [`docs/guides/BRANDING.md`](../../guides/BRANDING.md) and [`brand/vanthor/`](../../../brand/vanthor/README.md);
- [`scripts/branding/check-legacy-branding.mjs`](../../../scripts/branding/check-legacy-branding.mjs) and [`scripts/branding/allowlist.json`](../../../scripts/branding/allowlist.json) (read only; not edited);
- the merged w876–w884 product source, docs, packaging, CLI and tests.

Refresh method:
1. **Three-word legacy product-name scan** — reused the guard's own `evaluateGuard` so counts match the blocking gate exactly. Every one of the **658** content-hit files got a primary classification, recommended action, reason/constraint, owner wave, variant counts, full line/column refs and allowlist metadata. `ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME` and `WAITING_ON_ACTIVE_WORKER` now have **0 files**; the previously waiting `app.js` / `v3-client.js` records were re-reviewed as stable identifiers/comments.
2. **Legacy short-form / legacy-surface scan** — standalone capitalized legacy short-name tokens and legacy surface names across tracked text files; **492 files / 3,866 mentions** are indexed. Active visible gaps are curated and line-validated at runtime; comments, protected identifiers, legacy archive files and non-product fixtures are excluded from the active-gap count.
3. **Actual surface checks (13)** — main runtime brand/health/title/manifest/icons, remote-mobile PWA, Help content, Marketplace display, macOS `Vanthor.app` packaging, Windows portable packaging, relay `/pair` + QR label, `/game/` served slice + wrappers + icon routes, current guides/README, operator CLI helpers, package metadata, formerly active worker files, and guard/allowlist residual.
4. **Tracked path-name scan** — **0** tracked paths match the legacy three-word product name (W879 migrated `packaging/macos/Shall%20Control%20Center.app` → `packaging/macos/Vanthor.app`; the binary/icon are now `Contents/Resources/Shall.icns` under the Vanthor bundle).
5. **Protected identifier inventory** — **91 stable compatibility identifiers in 9 groups**, each `mustRemain:true`, `mayDelete:false`, `recommendedAction:"keep"`; none recommended for deletion/rename. The legacy installed-bundle filename entries are now labelled `app-bundle-legacy-filename` / `app-dev-bundle-legacy-filename` (migration aliases only).
6. **Residual reconciliation capture** — read-only list of currently unallowed guard findings, allowlist errors, unused entries and raw/match counts, owned by lead/w678.

Evidence: [`inventory.json`](../../../reports/evidence/rebrand-remaining-r251/inventory.json) (1,417,250 bytes; deterministic, guard-clean raw JSON), [`README.md`](../../../reports/evidence/rebrand-remaining-r251/README.md), generator [`scripts/audit/w878-rebrand-remaining-audit.mjs`](../../../scripts/audit/w878-rebrand-remaining-audit.mjs), test [`apps/local-runtime/test/w878-rebrand-remaining-audit.test.js`](../../../apps/local-runtime/test/w878-rebrand-remaining-audit.test.js).

## 2. Guard-equivalent counts — before → after

| Measure | Previous base `331db102` | Integrated head `7e4c4a4e` | Delta |
|---|---:|---:|---|
| Tracked files listed / text scanned (guard raw) | 5,615 staged / 4,431 | 5,695 / 4,504 | merged files |
| Tracked files listed / text scanned (normalized: excludes 5 audit artifacts) | 5,610 / 4,426 | **5,690 / 4,499** | +80 / +73 |
| Three-word findings | 4,320 | **4,337** | +17 |
| Allowlisted / unallowed | 4,320 / 0 | **4,329 / 8** | +9 / +8 |
| Files with findings / files with unallowed | 660 / 0 | **658 / 5** | −2 / +5 |
| Allowlist valid entries (raw) | 660 (660) | **659** (660 raw) | −1 valid; 1 error |
| Allowlist matched / unused / errors / expired | 660 / 0 / 0 / 0 | **653 / 6 / 1 / 0** | pending w678 |
| Allowlist categories (valid) | historical 398 · migration 99 · compatibility 162 · guard-self 1 | historical 398 · migration 94 · compatibility 160 · guard-self 1 | — |
| Variants | spaced 2,009 · pascal 514 · kebab 1,781 · snake 10 · camel 2 · upper-snake 4 | **spaced 2,004 · pascal 515 · kebab 1,802 · snake 10 · camel 2 · upper-snake 4** | — |
| Tracked path-name hits (path-only) | 3 (2) | **0 (0)** | W879 bundle migration |
| Active visible gap records / files | 50 / 24 | **2 / 2** | 48 resolved; 2 new stale-doc lines |
| Priorities | P0 21 · P1 18 · P2 11 | **P0 0 · P1 0 · P2 2** | no P0/P1 remain |
| Active/review files (merged) | 37 | **2** | — |
| WAITING_ON_ACTIVE_WORKER files / findings | 2 / 13 | **0 / 0** | w876/w877 merged |
| Short-form standalone token files / mentions | 507 / 3,871 | **492 / 3,866** | copy fixes + new docs/tests |
| Non-product short findings | 4 | **7** | documented separately |
| Protected identifiers / groups | 91 / 9 | **91 / 9** | counts unchanged; bundle status updated |
| Surface checks | 12 | **13** | added w678 reconciliation check |

> The guard is **not green at `7e4c4a4e`**: 8 unallowed findings + 1 allowlist error remain for lead/w678. That is intentionally recorded, not hidden; W878 did not edit the allowlist, pins, guard or offending literals.

## 3. Classification totals — 658 three-word-hit files

| Classification | Files | Findings | Recommended action | Notes |
|---|---:|---:|---|---|
| `ACTIVE_USER_FACING_PRODUCT_COPY` | 2 | 17 | copy-edit | `README.md` (stale app-identity line 105) and `docs/guides/vanthor-identity.md` (stale “currently installed” line 149) only; owner w884/lead, outside W878 scope. All other hits in those files are labelled compatibility notes. |
| `ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME` | 0 | 0 | — | No active technical display/filename gap remains; W879 migrated the bundle to `Vanthor.app` / `Vanthor Dev.app`. |
| `STABLE_COMPATIBILITY_IDENTIFIER` | 85 | 307 | keep | Data/profile/log/DB paths, env vars, headers, routes, package scope, bundle/host/icon names, migration aliases, documented compatibility notes, old comments. |
| `HISTORICAL_EVIDENCE` | 408 | 3,339 | keep | `docs/implementation/` (dated workstreams incl. new W876/W877 records), `reports/evidence`, other reports, screenshots, patches, `DELIVERY.md`, dated guides. Preserve. |
| `TEST_OR_GUARD` | 163 | 674 | keep | Compatibility fixtures + guard self-test; includes 5 unallowed test literals pending w678. Keep meaningful. |
| `ALLOWLIST_ENTRY / guard source itself` | 0 in file list | 0 | keep | Separate `guardArtifacts`: guard script + allowlist (2); not product copy. |
| `WAITING_ON_ACTIVE_WORKER` | 0 | 0 | — | w876–w884 all merged; class retained in definitions with zero files. |
| **Total** | **658** | **4,337** | 656 keep + 2 copy-edit | |

Additional coverage: **0** tracked path-name hits; **492** short-form index files / **3,866** standalone token mentions; **2** active gap records in **2** files; **7** non-product short findings; **2** active/review files; **13** surface checks; **91** protected identifiers in 9 groups; **8** unallowed residual findings in **5** files for w678.

Per-file records live in `inventory.json` → `files[]`. Every finding is accounted for: sum of `counts.total` = 4,337 (4,329 allowlisted + 8 unallowed); sum of `byVariant` per file = its total. Files with residual findings carry `allowlist.allowlisted:false`, `allowlist.unallowed`, `reconciliation` marker and `ownerWave:"w678-allowlist-reconcile"` on residual findings.

## 4. Remaining genuine visible legacy strings — both P2 documentation-only

All remaining records are in `inventory.json` → `activeSurfaces.remainingVisibleLegacyStrings` with exact file/line, trimmed source excerpt, surface, kind, classification, recommended action, owner wave and constraint. They are stale current-state statements left after W879 changed the canonical installed bundle name to `Vanthor.app` / `Vanthor Dev.app`.

| ID | file:line | What is still legacy | Action / constraint | Owner |
|---|---|---|---|---|
| `DOC-001` | `README.md:105` | Naming/compatibility bullet still lists `Shall%20Control%20Center.app` as current “app identity” | Copy-edit only line 105: name `Vanthor.app` as canonical and list the legacy installed filename as a migration alias; keep bundle id `com.shall.controlcenter.personal`, `ShallHost`, `Shall.icns` and all other compatibility identifiers. | w884-docs-paths / lead (outside W878 scope) |
| `DOC-002` | `docs/guides/vanthor-identity.md:149` | App/bundle identity row says “the currently installed `Shall%20Control%20Center.app` bundle name” | Copy-edit only that row: name `Vanthor.app` / `Vanthor Dev.app` as canonical and label the legacy installed filename as a legacy migration alias; keep bundle id, `ShallHost`, `Shall.icns` and every stable identifier. | w884-docs-paths / lead (outside W878 scope) |

Priorities: **P0 0 · P1 0 · P2 2**. No relay, game, CLI, handoff-guide, package or integrations visible gap remains. `MACOS_APP.md`, `LOCAL_DEPLOYMENT.md`, `packaging/macos/README.md`, `AGENTS.md`, `README.md:95-107` (other bullets), `SECURITY.md` and `docs/guides/vanthor-identity.md` compatibility/snapshot sections are explicitly labelled legacy/migration notes or stable identifiers, not current branding.

### 4.1 Non-product short-form mentions (7; not active gaps)

Recorded in `inventory.json` → `activeSurfaces.nonProductShortFindings`:

| File:line | Mention | Classification / action |
|---|---|---|
| `scripts/qa/v5-swarm-ui-smoke.mjs:282` | stale `Shall Design Studio` selector in old QA smoke script | TEST_OR_GUARD · optional copy-edit only if script still used |
| `scripts/verify-local-agent.mjs:566` | git-author fixture `Shall Live Agent Fixture` | TEST_OR_GUARD · keep fixture behavior |
| `scripts/build-lantern-android.mjs:44` | debug-keystore certificate subject `O=Shall` | TEST_OR_GUARD · build metadata, keep |
| `.github/workflows/ci-hygiene.yml:31` | internal CI step display name “stale Shall ci/security runs” | STABLE · optional internal copy-edit, not shipped copy |
| `infrastructure/aws/relay/main.tf:36` | deployed Terraform resource description “Shall relay: owner CIDR only…” | STABLE · keep deployed infra metadata |
| `packages/shall-store/migrations/0070_v8_marketplace_assets.sql:1` | historical migration header comment | HISTORICAL_EVIDENCE · keep |
| `packages/shall-store/migrations/0071_v8_marketplace_favorites_collections.sql:1` | historical migration header comment | HISTORICAL_EVIDENCE · keep |

All other standalone mentions are code comments (e.g. `server.js:1`, `v3-client.js:39` intentional harness marker, `vanthorIdentity.js` legacy fallback comments), the legacy artwork archive (`brand/shall-53B/`, `brand/shall-logo/`), protected identifiers/paths, or legacy health/config fallbacks. The game README heading found during this refresh was fixed in scope (`game/reference/README.md:1` → “Lantern Meadows — Vanthor playable web reference slice”).

## 5. Resolved since the previous audit — no longer active gaps

| Area | Previous records | Resolution at integrated head |
|---|---|---|
| Remote relay `/pair` + QR label | 12 (RR-001..012; P0 8/P1 3/P2 1) | **W882** merged: title `Pair with Vanthor`, H1/intro/help/offline error/banner, approved Vanthor lockup/palette; QR accessible label Vanthor. Remaining 4 guard hits (`apps/remote-relay/src/server.js:30-33`) are stable data/DB paths only. |
| Game reference `/game/` copy, manifests, Arabic copy, icons, wrappers | 15 src/dist/app.js + 9 Android + 1 README | **W882 + W876 follow-up** merged: `game/reference/src` = `dist` = Android `assets/www`; `index.html:7,15,47`, `game.js:61-62,85`, `manifest.webmanifest:2` Vanthor / فانثور; approved Vanthor artwork/icons; service-worker cache bumped; Android/iOS build scripts source `brand/vanthor/app-icons/`; `/game` icon routes `app.js:14815-14830` use approved Vanthor SVG + PWA PNGs. README fixed by this refresh. |
| `/game` icon wiring in `app.js` | GM-013 P0 waiting on w876 | **W876** released and merged: `gameIconRoutes` serve `brand/vanthor/app-icons/svg/vanthor-app-icon-light.svg`, `brand/vanthor/app-icons/pwa/icon-192.png`, `.../icon-512.png`; obsolete `test.todo` in `w882-game-relay-rebrand.test.js` replaced by real served-route + handler-table assertions (3/3 pass). |
| Classic shell Integrations Drive folder label | UI-038 P1 | **W881** merged: `apps/local-runtime/src/integrations.js:252` label is `Vanthor Backups`, Drive folder URL unchanged. Guard hits at 17,126,218,257 are tool PATH, deployed AWS alarm id and backups repo slug (stable identifiers). No network verification of the external Drive folder name was performed or claimed. |
| Handoff guide stale claim/excerpt | DOC-039/040 P1 | **W883** merged: `docs/guides/HANDOFF_EXPORT.md:68,73` now says generator emits Vanthor and shows Vanthor output; stable `shall-handoff-v1` identifier retained. |
| Operator CLI helper headings/banners | CLI-041..049 P2 | **W881/W883** merged: `scripts/local/worktree-hygiene.mjs:82,1512`, `worktree-inventory.mjs:104,554`, `security-scan.mjs:30`, `qualify-local-model.mjs:164`, `qualify-local-models-r249.mjs:1210`, `scripts/shall-app-bundle-update.mjs:46`, `scripts/shall-updates.mjs:1435` all read Vanthor. |
| Migration rollback instruction | CLI-050 P1 | **W881** merged: `scripts/migrate-data-dir.mjs:229` reads “Stop Vanthor, set SHALL_DATA_DIR…”. Remaining hits at 30,31,184 are stable DB basenames. |
| Package description former-name note | copy review | **W883** merged: `package.json` description canonical Vanthor; only deprecated bin alias at line 11 remains (stable identifier). |
| macOS bundle technical filename/path | 13 technical files + 2 path-only + path hits 3 | **W879** merged: canonical `packaging/macos/Vanthor.app` + `Vanthor Dev.app`; installer/deploy migrate legacy installed bundle → hidden backup → canonical app; stable bundle ids, `ShallHost`, launcher executable `Shall`, `Shall.icns`, log/data dirs, DB basename unchanged. Tracked legacy path hits = 0. Remaining old filename strings are labelled migration aliases/rollback docs and legacy health fallbacks. |
| `app.js` / `v3-client.js` active-worker wait | WAITING 2 files / 13 findings | **w876/w877** merged; neither has visible legacy copy. `app.js` 12 hits (lines 260,264,290,291,296-299,301,994) are stable data/profile/keychain/DB identifiers/comments; `v3-client.js:39` is a legacy header comment kept because 54 UI harnesses slice from it. |

## 6. Residual for lead/w678 — guard/allowlist reconciliation (pending)

At `7e4c4a4e` the guard is **CONFIG ERROR / non-green** until w678 reconciles the merged allowlist/pins. Exact machine-readable list: `inventory.json` → `residualForReconciliation`; summary `inventory.json` → `summary.residual`.

**8 unallowed findings in 5 files:**

| file:line | Count | Classification / action | Needed for w678 |
|---|---:|---|---|
| `apps/local-runtime/test/w876-vanthor-appjs-brand-followups.test.js:52,62` | 2 | TEST_OR_GUARD · keep | New test literals; add reviewed allowlist entries or express them via fragments without weakening assertions. |
| `apps/local-runtime/test/w877-ops-center-ui.test.js:165` (2 columns), `:238` | 3 | TEST_OR_GUARD · keep | New test literals; same reconciliation. |
| `docs/implementation/workstreams/w876-g1-local-ai-app-injection.md:205` | 1 | HISTORICAL_EVIDENCE · keep | Dated workstream record literal; preserve the record (allowlist entry or reviewed encoding). |
| `packaging/macos/Vanthor.app/Contents/MacOS/Shall:49` | 1 | STABLE_COMPATIBILITY_IDENTIFIER · keep | Stable host log directory in the renamed canonical bundle; **allowlist entry BG-431 still points at the removed pre-W879 path**, causing 1 `allowlist-path` error and leaving this stable line uncovered. Repoint BG-431 to the renamed file. |
| `reports/evidence/w877-ops-center-ui-overview/live-run.txt:3` | 1 | HISTORICAL_EVIDENCE · keep | Dated evidence capture literal; preserve (allowlist entry or reviewed encoding). |

**Allowlist state:** 660 raw entries → **659 valid**, **653 matched**, **6 unused** (`BG-207`, `BG-282`, `BG-376`, `BG-440`, `BG-443`, `BG-457`), **1 error** (`BG-431` `allowlist-path`: `packaging/macos/Shall%20Control%20Center.app/Contents/MacOS/Shall` does not exist), **0 expired**. Categories (valid): historical-evidence 398 · migration 94 · compatibility-fixture 160 · guard-self-test 1 · security-exception 0 · other-reviewed 0.

**Recommended action:** lead/w678 should (1) repoint BG-431 to the renamed launcher, (2) add reviewed entries for the new test/evidence literals or rewrite fixtures via fragments preserving assertions, (3) prune or reassign the 6 unused entries only after review, (4) re-run `node scripts/branding/check-legacy-branding.mjs`, then regenerate this inventory if allowlist counts/paths change. **Do not weaken the guard, add blanket exceptions, or edit W878's evidence.** W878 edited no allowlist/pin/guard/test-literal file in this refresh.

## 7. Protected exceptions — must remain and stay documented

Full structured list: `inventory.json` → `protectedIdentifiers` (9 groups, 91 identifiers; every entry `mustRemain:true`, `mayDelete:false`, `recommendedAction:"keep"`; legacy tokens percent-encoded here, exact values in JSON):

| Group | Count | Representative protected identifiers |
|---|---:|---|
| CLI and package bin | 5 | canonical `vanthor`; deprecated alias `shall%2Dcontrol%2Dcenter`; `scripts/shall.mjs`; `scripts/ensure-shall-workspace.mjs`; root package `vanthor` |
| Workspace scope/assets | 5 | `@shall/*`; `packages/shall-*`; `brand/shall-53B/`; `brand/shall-53B/shall-logo.js`; `ShallLogo` / `renderShallLogo` / `shallLogoCss` |
| Environment variables | 18 | six aliases `SHALL_DATA_DIR`, `SHALL_STATE_DIR`, `SHALL_RUN_DIR`, `SHALL_LOG_DIR`, `SHALL_HOST`, `SHALL_PROFILE_CONFIG`; `SHALL_API_TOKEN`, `SHALL_ALLOW_REMOTE`, `SHALL_BACKUP_PASSPHRASE`, `SHALL_GOOGLE_CLIENT_*`, `SHALL_MARKETPLACE`, `SHALL_AGENT_ADAPTERS_FILE`, `SHALL_WORKTREE_ROOT`, `SHALL_ROOT`, `SHALL_NODE_BIN`, `SHALL_PORT`, `SHALL_COCKPIT_AUTOSTART`, `PORT` |
| Security headers/routes | 10 | `x-shall-token`, `X-Shall-Api-Token`, `x-shall-runtime`, `x-shall-auth`, `x-shall-remote-profile`, `x-shall-remote-device`; `/api/v1/*`; `/api/v1/brand`; `/assets/brand/*`; `/icon.svg` |
| Storage/DB/browser keys | 15 | `shall%2Dcontrol%2Dcenter`, `-dev`, `-beta` app-support dirs; `Shall%20Control%20Center` log dirs; `shall%2Dcontrol%2Dcenter.db` (+ `-wal`/`-shm`); `shall.v3.*`; `shall.remote.*`; `shall-handoff-v1`; `shall-context-package`; `shall-remote://`; `shall-remote-pairing`; help-review state path |
| Bundle/host/launcher/icon | 15 | bundle ids `com.shall.controlcenter.personal` (+ `.dev`, `.beta`, `.lanternmeadows`); `ShallHost`; launcher executable `Shall`; `Shall.icns`; `Shall.ico`; **legacy installed filenames now `app-bundle-legacy-filename` / `app-dev-bundle-legacy-filename` (migration aliases only; canonical installed names `Vanthor.app` / `Vanthor Dev.app`)**; plist keys `ShallProfileName`, `ShallChannel`, `ShallDefaultPort`, `ShallBundledNodeVersion`; launchd `com.shall.control-center.device-agent` |
| Windows state/fallback | 5 | `%LOCALAPPDATA%\Shall%43ontrol%43enter\<profile>` state root; `Local\Shall%43ontrol%43enter-*` mutex; Windows/Swift/CLI accepted legacy health/config fallbacks (upgrade-only) |
| Repository/flags/skill/infra | 9 | `mshall/shall%2Dcontrol%2Dcenter`; backups repo; `shall-marketplace` (display **Vanthor Marketplace**); `SHALL_MARKETPLACE`; AWS alarm `shall%2Dcontrol%2Dcenter-zero-spend`; AWS project tag; release archive prefix; CI container workdir `/shall%2Dcontrol%2Dcenter` |
| Workspace/internal code ids | 9 | internal workspace name `Shall`; `p%5Fshall%5Fcontrol%5Fcenter`; `repo%5Fshall%5Fcontrol%5Fcenter`; `ensureShallWorkspace`; `renderShallLogo`; `markLoadedByShall`; `diagnoseShall`; `lockShall`; internal integration git author names |

**Rules:** security/secret names (`SHALL_API_TOKEN`, `SHALL_ALLOW_REMOTE`, `SHALL_BACKUP_PASSPHRASE`, headers) are unchanged and have no `VANTHOR_*` alias; only the six CLI config vars are aliased and `SHALL_*` remains the fallback when canonical is absent. No data migration is needed or recommended: do not move/rename app-support dirs, DB, logs, browser keys, bundle ids, cookie/pairing scheme or router/API fields. Bundle/icon/launcher filename changes need a reviewed dual-read/alias installer migration; pass-the-guard is not license to delete identifiers. Guard artifacts themselves: `scripts/branding/check-legacy-branding.mjs` and `scripts/branding/allowlist.json` are recorded separately (`guardArtifacts`) and not product copy; this audit does not edit the allowlist.

> **Encoding note for new text:** legacy technical tokens in this report are percent-encoded (`%2D` hyphen, `%20` space, `%43` C, `%5F` underscore) so this report adds zero guard findings without allowlist edits. `inventory.json` holds exact decoded values; raw JSON encodes first-letter matches with JSON `\u0053`/`\u0073` escapes and parses identically (verified by test + guard).

## 8. Surface verification matrix (13 checks at `7e4c4a4e`)

| Surface | Status | Evidence / note |
|---|---|---|
| Main local runtime UI (`/`, `/v3`, `/classic`) brand/health/title/manifest/icons | **PASS_WITH_NOTES** | `app.js:389` `VANTHOR_IDENTITY`; `:13020` health `appName` from brand; `:14754-14769` Vanthor manifest/icons; `:14815-14830` approved Vanthor `/game/icon*`; `integrations.js:252` Vanthor Backups label; `v3-shell.js` no hits; `shell.js:1,198` Vanthor lockup. Remaining `app.js` guard hits are stable identifiers/comments; `v3-client:39` comment only. |
| Remote mobile PWA (`/remote/` index/manifest/app/sw) | **PASS** | `remote-mobile/index.html:6-33` Vanthor Remote; manifest Vanthor Remote; only stable `shall.remote.*` keys, `shall-remote://` scheme and old cache cleanup. No legacy copy. |
| Help content (`docs/help/shall-help.v1.json` + review docs) | **PASS** | Vanthor help copy; W880 strengthened docs/Help identity guard; stable file name/help-review state paths technical; human review status untouched. |
| Marketplace / installed skill display | **PASS** | `SHALL_MARKETPLACE_SKILL.md:1,3,11` Vanthor Marketplace with stable `shall-marketplace` id; package description and `app.js:10211` Vanthor Marketplace; only historical SQL comments 0070/0071 mention old surface name. External `~/.dsh/skills/shall-marketplace/SKILL.md` not read. |
| macOS packaging (`Vanthor.app`), launcher, icon, Swift host, README | **PASS_WITH_TECHNICAL_FILENAME_MIGRATION** | `packaging/macos/Vanthor.app/Contents/Info.plist:7-8` display/name Vanthor, executable `Shall`, icon `Shall.icns`, stable bundle id; launcher `:49` stable log dir; Swift host `:38,1839` stable log dir + upgrade-only fallback; README/docs document legacy installed filename only as migration alias/rollback. Guard hit at launcher `:49` needs allowlist repoint (BG-431) by w678. |
| Windows portable launcher/host/README | **PASS_WITH_STABLE_IDENTIFIERS** | `launcher-host.mjs:40-56` canonical Vanthor names first; `launch.ps1:53` legacy health fallback, 109/172 state dir/mutex; README stable data dirs; `v64-package-helpers.mjs:43-65` display Vanthor. No Windows run claimed. |
| Remote relay `/pair` + QR label | **PASS** | W882: `server.js:64` title, `:76-77` H1/intro, `:86` help, `:212` error, `:235` banner; `:52-64` Vanthor lockup/palette; `qr-code.js:426` Vanthor accessible label; `:30-33` stable data/DB paths only. |
| Game reference `/game/` (src + dist + Android/iOS wrappers + icons) | **PASS** | W882 + W876: `src/index.html:7,15,47`, `game.js:61-62,85`, `manifest.webmanifest:2` Vanthor / فانثور; dist regenerated and matches; Android `assets/www` synced with approved Vanthor icons; `app.js:14815-14830` Vanthor icon routes; `game/reference/README.md:1` fixed by W878 refresh. No legacy short name or 53B artwork in game files. |
| Docs guides / root README / AGENTS / SECURITY | **PARTIAL** | Only the two P2 stale current-state lines remain: `README.md:105`, `docs/guides/vanthor-identity.md:149` (owner w884/lead, outside W878 scope). `HANDOFF_EXPORT.md` updated by W883; `LOCAL_DEPLOYMENT.md`, `MACOS_APP.md`, `packaging/macos/README.md` are labelled migration/snapshot docs; README/AGENTS/SECURITY compatibility sections labelled; dated evidence preserved. |
| Operator CLI helpers / scripts | **PASS_WITH_STABLE_IDENTIFIERS** | W881/W883 merged: all previously recorded helper headings/banners/HELP_TEXT and migration rollback read Vanthor (see §5). Remaining guard hits are stable paths/profile/health fallbacks/comments. Non-product QA selector/fixture/CI-label mentions appear under `nonProductShortFindings`. |
| Package metadata / descriptions | **PASS** | `package.json:2-6` name/displayName/description canonical Vanthor; only deprecated bin alias at line 11 is a guard hit; package-lock alias records stable. |
| `app.js` / `v3-client.js` formerly active worker files | **PASS_WITH_STABLE_IDENTIFIERS_AND_COMMENTS** | w876/w877 merged/released. `app.js` 12 guard hits at 260,264,290,291,296-299,301,994 are stable data/profile/keychain/DB identifiers/comments, no visible copy; `v3-client.js:39` comment retained as UI-harness slice marker, `renderShallLogo` stubs 51-60, no visible copy. No waiting worker remains. |
| Legacy-brand guard / allowlist reconciliation (w678) | **RECONCILE_PENDING_W678** | 8 unallowed in 5 files; 1 allowlist path error BG-431; 6 unused entries; 653/659 valid entries matched. Exact list in §6 and `inventory.json.residualForReconciliation`. W878 edited no allowlist/pin/guard. |

## 9. Verification and reproducibility

Commands from this worker worktree (local only; no network):

```bash
node scripts/audit/w878-rebrand-remaining-audit.mjs --summary
node scripts/audit/w878-rebrand-remaining-audit.mjs --write
node scripts/audit/w878-rebrand-remaining-audit.mjs --check
node scripts/branding/check-legacy-branding.mjs --json
node --test apps/local-runtime/test/w878-rebrand-remaining-audit.test.js
node --test apps/local-runtime/test/w882-game-relay-rebrand.test.js
node scripts/secret-scan.mjs
git diff --check
```

Recorded results at this refresh:
- Guard at integrated head `7e4c4a4e`: raw scan **5,695 listed / 4,504 text scanned / 1,190 binary + 1 non-regular skipped**; **4,337 findings / 4,329 allowlisted / 8 unallowed across 658 files; 659 valid entries (653 matched, 6 unused), 1 allowlist-path error, 0 expired** — exit non-green only because of the w678 residual in §6. Audit artifacts add **0** findings; the inventory normalizes the 5 audit artifacts out of listed/scanned (5,690 / 4,499). Two runs of the generator are byte-identical.
- `--summary`: files listed 5,690 / scanned 4,499; 4,337 findings / 4,329 allowlisted / 8 unallowed across 658 files; classifications: ACTIVE_USER_FACING_PRODUCT_COPY 2 files (17 findings), ACTIVE_TECHNICAL 0, STABLE 85 (307), HISTORICAL 408 (3,339), TEST_OR_GUARD 163 (674), WAITING 0; actions copy-edit 2 / keep 656; short-form 492 files / 3,866 mentions; active gap records 2 in 2 files (P2 2); non-product short 7; active files 2; path hits 0; protected identifiers 91 in 9 groups; residual for lead/w678: 8 unallowed in 5 files, 1 allowlist error, 6 unused entries.
- `--check`: **OK** — `reports/evidence/rebrand-remaining-r251/inventory.json` matches deterministic generation (written 1,417,250 bytes).
- Focused audit test `apps/local-runtime/test/w878-rebrand-remaining-audit.test.js`: **7 tests / 7 pass / 0 fail / 0 skipped** — pinned post-merge counts, all 658 records/refs/variants consistent, allowlist mapping (653 files allowlisted / 5 residual with reconciliation marker), protected identifiers `mustRemain`/no delete, only two P2 docs gaps and no relay/game/CLI gaps, explicit w678 residual list, guard-clean deterministic re-serialization.
- Related game test `apps/local-runtime/test/w882-game-relay-rebrand.test.js`: **3 tests / 3 pass / 0 fail / 0 skipped / 0 todo** — source/dist/served `/game/` Vanthor copy + approved artwork, Android/iOS wrapper sync, and the new real route test: `/game/icon.svg`, `/game/icon-192.png`, `/game/icon-512.png` return 200 with expected content types, `cache-control: no-cache`, bytes equal to the approved `brand/vanthor/app-icons/...` sources, and the `gameIconRoutes` handler table references only approved Vanthor sources (no legacy 53B/branding.assets).
- Secret scan `node scripts/secret-scan.mjs`: **exit 0 — secret scan passed: 4,502 tracked text files, 0 findings (current tree only)**.
- `git diff --check`: **clean (exit 0)**. `git status` changes are limited to the assigned scope: audit script, audit test, inventory JSON, evidence README, workstream report, `game/reference/README.md`, `w882-game-relay-rebrand.test.js`.

## 10. Blockers, ownership and next actions

1. **lead/w678 — allowlist/pins reconciliation (the only blocker to a green guard):** repoint **BG-431** to `packaging/macos/Vanthor.app/Contents/MacOS/Shall`; add reviewed allowlist entries (or reviewed fragment-based fixtures) for the 2 + 3 new test literals in `w876-vanthor-appjs-brand-followups.test.js` / `w877-ops-center-ui.test.js` and the 2 merged dated record/evidence literals in `w876-g1-local-ai-app-injection.md:205` / `reports/evidence/w877-ops-center-ui-overview/live-run.txt:3`; prune the 6 unused entries (`BG-207`, `BG-282`, `BG-376`, `BG-440`, `BG-443`, `BG-457`) only after review; re-run the guard; regenerate this inventory if allowlist counts/paths change. Do not weaken the guard or edit W878's evidence.
2. **w884-docs-paths / lead — two P2 stale documentation lines outside W878 write scope:** copy-edit `README.md:105` and `docs/guides/vanthor-identity.md:149` so `Vanthor.app` / `Vanthor Dev.app` are canonical and the legacy installed filename is labelled a legacy migration alias; keep every stable bundle/executable/icon/log identifier unchanged. Re-run the audit `--write` + `--check` and the focused test afterward if these lines change (the two `DOC-*` records would drop to zero active visible gaps).
3. **No product-code action remains for rebrand copy:** relay `/pair`, game `/game/` + wrappers + icons, CLI helpers, handoff guide, Integrations Drive label, package description and macOS bundle migration are merged; remaining guard hits are protected identifiers, labelled compatibility/migration notes, tests/fixtures or historical records.
4. **Residual non-product review (optional, not active product copy):** stale QA selector `scripts/qa/v5-swarm-ui-smoke.mjs:282`; internal CI step label `.github/workflows/ci-hygiene.yml:31`; debug-keystore subject/fixture/infra metadata listed in §4.1; comments/legacy archive remain as history.
5. **Re-audit trigger:** any new product/test/doc/allowlist commit after `7e4c4a4e` — run the guard, then `node scripts/audit/w878-rebrand-remaining-audit.mjs --write`, review the diff, and run `--check` + the focused test. Do not hand-edit `inventory.json`.

## 11. Source index

- Evidence: [`reports/evidence/rebrand-remaining-r251/README.md`](../../../reports/evidence/rebrand-remaining-r251/README.md), [`inventory.json`](../../../reports/evidence/rebrand-remaining-r251/inventory.json)
- Generator: [`scripts/audit/w878-rebrand-remaining-audit.mjs`](../../../scripts/audit/w878-rebrand-remaining-audit.mjs)
- Audit test: [`apps/local-runtime/test/w878-rebrand-remaining-audit.test.js`](../../../apps/local-runtime/test/w878-rebrand-remaining-audit.test.js)
- Related game test: [`apps/local-runtime/test/w882-game-relay-rebrand.test.js`](../../../apps/local-runtime/test/w882-game-relay-rebrand.test.js)
- Game README fixed: [`game/reference/README.md`](../../../game/reference/README.md)
- Guidance: [`docs/guides/vanthor-identity.md`](../../guides/vanthor-identity.md), [`docs/guides/BRANDING.md`](../../guides/BRANDING.md)
- Guard: [`scripts/branding/check-legacy-branding.mjs`](../../../scripts/branding/check-legacy-branding.mjs), [`scripts/branding/allowlist.json`](../../../scripts/branding/allowlist.json)
- Earlier rebrand workstreams: `vanthor-brand-guard.md`, `vanthor-baseline-allowlist.md`, `vanthor-ui-brand.md`, `vanthor-desktop-mobile-brand.md`, `vanthor-runtime-identity.md`, `vanthor-visual-a11y-acceptance.md`, `vanthor-about-deploy.md`

**One-line state:** final post-merge audit refresh is BUILT and FIXTURE_TESTED at integrated head `7e4c4a4e`; all P0/P1 product/UI/CLI/doc gap records are resolved, only 2 P2 stale documentation lines remain (README.md:105, docs/guides/vanthor-identity.md:149; owner w884/lead), the guard is non-green solely due to 8 unallowed / 1 path-error residual for lead/w678, and 91 protected identifiers in 9 groups are recorded as keep-not-delete.
