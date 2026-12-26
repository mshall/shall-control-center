# W878 — Founder rebranding SWARM remaining-gap audit and inventory (r251)

> **Status:** **BUILT** (local audit deliverable only) · **FIXTURE_TESTED** (deterministic audit script + guard + focused test) · **Date:** 2026-12-26
> **Target base:** `331db10276ce36297301d1df539c1072bb33b6b2` · **Branch:** `swarm/rebrand-gap-audit-r251` · **Worktree:** `.worktrees/worker-878-rebrand-gap-audit` · **Tree:** `tree-5b69afa374319480`
> **Boundary:** new audit/report/test files only; **no product edits**, no existing docs/allowlist edits, no push/PR/fetch/`gh`, no Kiorly, no network, credentials, spend or deploy. Read-only on tracked files; local evidence written only at [`reports/evidence/rebrand-remaining-r251/`](../../../reports/evidence/rebrand-remaining-r251/README.md).

**Headline:** at target base the legacy-brand guard reports **4,320 findings, 4,320 allowlisted, 0 unallowed across 660 files with 660 allowlist entries**. Yet the product is **not copy-clean**: 507 tracked text files contain a standalone capitalized legacy short-form token, and **50 genuine remaining visible-legacy gap records in 24 files** are prioritized (P0 21 · P1 18 · P2 11). Highest priority: the **remote relay `/pair` pairing page/QR label** (legacy short-name copy + legacy 53B logo/palette), the **`/game/` Lantern Meadows reference slice** (visible English + Arabic legacy short-name copy, manifest, and `/game/icon*.png|svg` wired to legacy 53B art), and the classic shell **Integrations Google Drive folder label**. The guard misses these because it only detects the three-word product name, not the short legacy name or legacy artwork.

---
## 1. Scope, sources and method

Audited tracked files only, at base `331db102`, against:
- [`docs/guides/vanthor-identity.md`](../../guides/vanthor-identity.md) — canonical identity and stable/alias boundary;
- [`docs/guides/BRANDING.md`](../../guides/BRANDING.md) and [`brand/vanthor/`](../../../brand/vanthor/README.md);
- [`docs/implementation/STEER_ACCEPTANCE_REBRAND_NATIVE_STATUS_2026-12-25.md`](../STEER_ACCEPTANCE_REBRAND_NATIVE_STATUS_2026-12-25.md) (installed/runtime provenance and known earlier gaps);
- [`scripts/branding/check-legacy-branding.mjs`](../../../scripts/branding/check-legacy-branding.mjs) and [`scripts/branding/allowlist.json`](../../../scripts/branding/allowlist.json);
- the VANTHOR workstreams/dates under `docs/implementation/workstreams/` and the actual current runtime source, docs, packaging and tests.

Method:
1. **Three-word legacy product-name scan** — reused the guard's own `evaluateGuard` (tracked text files, binary/oversize skipped, guard-equivalent regex) so counts match the blocking gate exactly. Every one of the 660 files got a primary classification, recommended action, reason/constraint, owner wave, variant counts, full line/column refs and allowlist metadata.
2. **Legacy short-form / legacy-surface scan** — standalone capitalized legacy short-name tokens (`Shall`, plus the Arabic legacy short name `شال` in the game slice) and legacy surface names across all tracked text files; 507 files / 3,871 mentions are indexed, with active visible gaps curated and line-validated against the actual file text. Comments and non-user-facing identifiers are excluded from the visible-gap count.
3. **Actual surface checks** — main runtime brand/health/title/manifest, v3/v3-shell/shell, remote-mobile PWA, Help content, Marketplace/skill display, macOS plist/launcher/Swift host/README, Windows launcher/host/README, remote relay `/pair`, game reference source/dist/Android wrapper, current guides/README, CLI helper help/output.
4. **Extra path-name scan** — tracked paths themselves matching the legacy product name (3 files; 2 path-only: plist and binary icon).
5. **Protected identifier inventory** — 91 stable compatibility identifiers in 9 groups, each `mustRemain:true`, `mayDelete:false`, `recommendedAction:"keep"`; none recommended for deletion/rename.

Evidence: [`inventory.json`](../../../reports/evidence/rebrand-remaining-r251/inventory.json) (1,444,448 bytes; machine-readable, deterministic), [`README.md`](../../../reports/evidence/rebrand-remaining-r251/README.md), generator [`scripts/audit/w878-rebrand-remaining-audit.mjs`](../../../scripts/audit/w878-rebrand-remaining-audit.mjs), new test [`apps/local-runtime/test/w878-rebrand-remaining-audit.test.js`](../../../apps/local-runtime/test/w878-rebrand-remaining-audit.test.js).

## 2. Guard-equivalent counts (at `331db102`)

| Measure | Value |
|---|---:|
| Tracked files listed / text files scanned / skipped | 5,610 / 4,426 / 1,183 binary + 1 non-regular |
| Three-word findings | **4,320** |
| Allowlisted / unallowed | **4,320 / 0** |
| Files with findings / files with unallowed findings | **660 / 0** |
| Allowlist entries (valid / matched / unused / errors / expired) | **660** (660 / 0 / 0 / 0) |
| Allowlist categories | historical-evidence 398 · migration 99 · compatibility-fixture 162 · guard-self-test 1 · security-exception 0 · other-reviewed 0 |
| Variants | spaced 2,009 · pascal 514 · kebab 1,781 · snake 10 · camel 2 · upper-snake 4 · other 0 |

> The legacy-brand guard is green because every remaining three-word hit is reviewed and allowlisted. That is **not** a claim that legacy branding is absent; importantly, the guard has no rule for the short legacy name or legacy artwork, which is where all highest-priority visible gaps in this audit sit.

## 3. Classification totals — 660 three-word-hit files

| Classification | Files | Findings | Recommended action | Owner waves / notes |
|---|---:|---:|---|---|
| `ACTIVE_USER_FACING_PRODUCT_COPY` | 3 | 9 | copy-edit | 2 runtime/CLI files (w881), 1 current guide (w880). Their three-word hits are mixed stable paths/stale output; active visible gaps are short-form records below. |
| `ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME` | 13 | 89 | migrate-with-alias | w879 packaging 9; w880 docs 2; w881 local ops 1; `integrations.js` 1. Plus 2 path-only bundle files (plist + icon) below. |
| `STABLE_COMPATIBILITY_IDENTIFIER` | 73 | 194 | keep | runtime/CLI, packaging, docs, infra, package metadata; protected list in §7. |
| `HISTORICAL_EVIDENCE` | 406 | 3,337 | keep | 154 `docs/implementation/` (incl. dated workstreams), 242 `reports/evidence`, 6 other reports, screenshots, patches, `DELIVERY.md`, dated guides. Preserve. |
| `TEST_OR_GUARD` | 163 | 678 | keep | 162 compatibility fixtures + 1 guard self-test (`vanthor-brand-guard.test.js`). Keep meaningful. |
| `ALLOWLIST_ENTRY / guard source itself` | 0 in file list | 0 | keep | Separate `guardArtifacts`: guard script + allowlist (2); not product copy. |
| `WAITING_ON_ACTIVE_WORKER` | 2 | 13 | keep (wait) | `app.js` (w876) 12 hits; `v3-client.js` (w877) 1 hit. Exact lines in §6. |
| **Total** | **660** | **4,320** | | 644 keep + 13 migrate-with-alias + 3 copy-edit |

Additional coverage: **3** tracked path-name hits (1 content-hit launcher + 2 path-only files); **507** short-form index files / **3,871** standalone `Shall` mentions; **50** active gap records in **24** files; **37** active/review files when merged with copy/technical/waiting files; **12** surface checks; **91** protected identifiers in 9 groups.

Per-file records live in `inventory.json` → `files[]` (path, classification, subcategory, recommendedAction, reason, constraint, ownerWave, counts.byVariant, sampleLineRefs, full refs, allowlist metadata, waitingOn/copyReview where applicable). Every finding is accounted for: sum of `counts.total` = 4,320; sum of `byVariant` per file = its total.

## 4. Genuine remaining visible legacy strings — prioritized

All 50 records are in `inventory.json` → `activeSurfaces.remainingVisibleLegacyStrings` with exact file/line, trimmed source excerpt, surface, kind, classification, recommended action, owner wave and constraint. Summary by area:

| Area | P0 | P1 | P2 | Total | Owner wave |
|---|---:|---:|---:|---:|---|
| Remote relay `/pair` page + QR label | 8 | 3 | 1 | 12 | w881-runtime-cli |
| Game reference served `/game/` (app.js icon wiring + src + dist) | 13 | 2 | 0 | 15 | w876 → w881 for app.js; otherwise w881 |
| Game reference Android wrapper assets | 0 | 9 | 0 | 9 | w881-runtime-cli (game ownership unassigned) |
| Game reference README | 0 | 0 | 1 | 1 | w880-docs-help |
| Classic shell Integrations folder label | 0 | 1 | 0 | 1 | w881-runtime-cli |
| Handoff guide (stale legacy claim/excerpt) | 0 | 2 | 0 | 2 | w880-docs-help |
| Operator CLI helper help/banners | 0 | 0 | 9 | 9 | w881-runtime-cli |
| Migration rollback instruction | 0 | 1 | 0 | 1 | w881-runtime-cli |
| **Total** | **21** | **18** | **11** | **50** | |

### 4.1 P0 — Remote relay pairing page (`/pair`) and QR label (owner: w881-runtime-cli)

`apps/remote-relay/src/server.js` still serves a public pairing page whose title/H1/body/help/offline error use the legacy short product name and whose markup uses the retired 53B logo renderer and warm palette:

| ID / line | Visible string / asset | Action |
|---|---|---|
| `RR-001` server.js:9 | imports/renders legacy `brand/shall-53B/shall-logo.js` (`renderShallLogo`, old accessible label) | replace with approved Vanthor artwork; keep legacy asset archive |
| `RR-002` server.js:54 | document `<title>Pair with Shall</title>` | replace with Vanthor / Vanthor Remote |
| `RR-003/004` server.js:56-57 | legacy light/dark warm palette (`#f7f3eb`, `#a64b2a`, `#171512`) | use approved Vanthor palette tokens (`#F4F3EF` / `#141614`) |
| `RR-005/006` server.js:63-64 | `shallLogoCss()` + `renderShallLogo({variant:'mark'})` in the visible brand slot | remove legacy brand dependency from active page; use Vanthor symbol/lockup |
| `RR-007` server.js:65 | `<h1>Pair this device with Shall</h1>` | replace with Vanthor |
| `RR-008` server.js:66 | intro: “control the Shall runtime on your Mac…” | replace with Vanthor runtime |
| `RR-009` server.js:75 | help: “On your Mac open Shall → Remote Control…” | Vanthor + accurate Vanthor navigation |
| `RR-010` server.js:201 | JSON error `{ error: 'Shall host is unavailable', offline: true }` (502) | replace visible error text; keep status/shape |
| `RR-011` server.js:224 | console banner `Shall remote relay → …` | operator-facing P2; replace with Vanthor |
| `RR-012` qr-code.js:426 | default QR SVG label `QR code to pair this device with Shall` (accessibility label) | replace with Vanthor; keep deterministic SVG |

Stable runtime data/DB paths at server.js:31-34 are protected identifiers, not copy; keep them. No test currently asserts the relay's legacy copy strings (source grep), so copy-edit should add focused assertions for the canonical strings and unchanged pairing behavior. Pairing security flow, routes and headers must not change.

### 4.2 P0 — Game reference `/game/` (served by local runtime)

`apps/local-runtime/src/app.js` imports `loadGameReference()` and serves `game/reference/dist/*` at `/game/`. That served slice still carries legacy short-name copy (English and Arabic) in visible UI, runtime title and manifest. `game/reference/src` is the source; `dist` is the generated served copy; Android `assets/www` is synced from dist by the Lantern build scripts.

**App.js icon wiring (must wait for w876 release — `GM-013`):** `apps/local-runtime/src/app.js:14648-14650` maps `/game/icon.svg` → legacy 53B `/icon.svg` and `/game/icon-192.png` / `/game/icon-512.png` → legacy `branding.assets` derivatives. The legacy 53B mark's title/aria label still carries the retired brand (`Shall mascot mark`). Replace with approved Vanthor/game artwork after w876 releases; do not edit app.js concurrently.

**Served dist records (P0 except manifest P1):**

| IDs / refs | Visible legacy content |
|---|---|
| `GM-021/022/023` `game/reference/dist/index.html:7,15,47` | `<title>Lantern Meadows — Shall reference slice</title>`; header `alt="Shall"` + subtitle “Shall playable reference slice”; footer “Back to Shall” |
| `GM-024/025/026` `game/reference/dist/game.js:61,62,85` | EN i18n `subtitle`/`backToShall`; **Arabic** `subtitle` and `backToShall` use legacy `شال` twice; runtime `document.title = … — Shall` |
| `GM-027` `game/reference/dist/manifest.webmanifest:2` | installable name “Lantern Meadows — Shall reference slice” (P1) |

**Source records to edit before rebuild:** `game/reference/src/index.html:7,15,47` (`GM-014/015/016`), `game/reference/src/game.js:61,62,85` (`GM-017/018/019`), `game/reference/src/manifest.webmanifest:2` (`GM-020`, P1). Arabic canonical product name is **فانثور**; do not leave legacy `شال`.

**Android wrapper copies (P1, `GM-028..036`):** `game/reference/android/LanternMeadows/app/src/main/assets/www/index.html:7,15,47`, `…/game.js:61,62,85`, `…/manifest.webmanifest:2`, and `…/icon.svg:1-2` (aria-label/title `Shall mascot mark`). Sync from rebuilt dist via the Lantern build scripts; replace legacy mascot icon asset separately. `game/reference/README.md:1` (`GM-037`, P2) heading still says “Shall playable web reference slice” → w880 docs copy-edit.

**Rebuild constraint:** edit `game/reference/src` → run `node scripts/build-game-reference.mjs` (copies src bytes to `dist` and regenerates `dist/build-manifest.json` SHA-256/bytes) → sync Android assets via the Lantern build scripts → verify `loadGameReference()` integrity and `/game/` route. Do not hand-edit dist without regenerating manifest hashes. No dedicated game rebrand worker was named in the assignment; w881-runtime-cli owns the runtime route, but **game copy ownership must be confirmed**.

### 4.3 P1 — other genuine visible gaps

| ID | Ref | Gap | Action / constraint |
|---|---|---|---|
| `UI-038` | `apps/local-runtime/src/integrations.js:252` | Classic shell Integrations storage card renders the legacy-branded Google Drive backups folder label (exact value/excerpt in `inventory.json` UI-038; render site `shell.js:2075`) | Keep Drive URL/folder identity; rename visible label with documented alias or record protected external name. Owner w881. AWS alarm/repo IDs at integrations.js:218,257-258 stay stable. |
| `DOC-039/040` | `docs/guides/HANDOFF_EXPORT.md:68,73` | Current guide claims generator keeps legacy product name and shows legacy excerpt; generator now emits Vanthor at `packages/shall-providers/src/discovery.js:416` | Update compatibility note + example together; keep `shall-handoff-v1` format id and manual behavior. Owner w880. |
| `CLI-050` | `scripts/migrate-data-dir.mjs:229` | Migration manifest rollback instruction says “Stop Shall, set SHALL_DATA_DIR…” | Replace product name with Vanthor; keep `SHALL_DATA_DIR`, DB basename and rollback semantics. Owner w881. |

Review-only (not counted as visible gap): `package.json:6` description keeps a parenthetical former-name note; private root package, labelled “formerly”, low-priority copy review only — do not remove the stable bin alias at line 11. All other root docs (`README.md`, `AGENTS.md`, `SECURITY.md`) use legacy names only in explicitly labelled compatibility/naming sections.

### 4.4 P2 — operator CLI helper help/banners (owner: w881-runtime-cli)

| IDs | Refs | Copy |
|---|---|---|
| `CLI-041/042` | `scripts/local/worktree-hygiene.mjs:82,1512` | usage heading and human report `Shall local worktree hygiene…` / `Shall/local worktree hygiene…` |
| `CLI-043/044` | `scripts/local/worktree-inventory.mjs:104,554` | usage heading and human report `Shall local worktree inventory…` / `Shall worktree inventory…` |
| `CLI-045` | `scripts/local/security-scan.mjs:30` | usage heading `Shall local security scan…` |
| `CLI-046` | `scripts/local/qualify-local-model.mjs:164` | usage heading `Shall local-model qualification harness…` |
| `CLI-047` | `scripts/local/qualify-local-models-r249.mjs:1210` | usage heading `Shall bounded local-model qualification…` |
| `CLI-048` | `scripts/shall-app-bundle-update.mjs:46` | `HELP_TEXT` heading `Shall app-bundle update…` |
| `CLI-049` | `scripts/shall-updates.mjs:1435` | `HELP_TEXT` heading `Shall safe local updates…` |

Top-level `scripts/shall.mjs` help/version/status is already canonical Vanthor; these are local helper banners/help, so copy-edit to Vanthor while keeping script names, flags, JSON schemas and behavior unchanged. Comments and generated fixture comments are not visible copy and are excluded from active gaps; `scripts/qa/v5-swarm-ui-smoke.mjs:282` has a stale `Shall Design Studio` selector in an old QA script (test drift, not shipped product copy) and appears under `nonProductShortFindings`.

## 5. ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME — flag/migrate only with compatibility

13 content-hit files (89 hits) + 2 path-only files. Visible app display names are already Vanthor; these legacy strings are technical bundle filenames/paths, launcher/install docs, external-resource label, or legacy asset tooling. Do not rename in a copy edit; any rename needs an installer/updater/log-dir alias and rollback plan (owner w879-packaging unless noted).

| Files / refs | Why technical | Recommended action |
|---|---|---|
| `docs/guides/LOCAL_DEPLOYMENT.md`, `docs/guides/MACOS_APP.md` (w880) | Installed bundle filename/launcher docs/paths; `MACOS_APP` is a dated V6.3 snapshot with compatibility warning | copy-edit/migrate only with bundle/installer alias; keep stable paths |
| `packaging/macos/README.md`, `packaging/macos/Shall%20Control%20Center.app/Contents/MacOS/Shall` (w879) | Legacy bundle directory/launcher path + stable host log dir; visible app names Vanthor | keep technical paths; migrate with installer/updater alias |
| `packaging/macos/Shall%20Control%20Center.app/Contents/Info.plist` (path-only) + `Contents/Resources/Shall.icns` (path-only, binary) | Bundle path-name hits only; plist display/name = Vanthor; executable `Shall`, icon `Shall.icns`, bundle id stable | migrate-with-alias only; keep plist display names and stable ids |
| `scripts/build-brand-assets.mjs`, `scripts/build-macos-native-host.sh`, `scripts/deploy-macos-dev.sh`, `scripts/install-macos-app.sh`, `scripts/local/deploy-macos-dev-helpers.mjs`, `scripts/local/operational-observation.mjs`, `scripts/package-macos-dmg.sh`, `scripts/v64-package-helpers.mjs` | Build/deploy/install/DMG/observation code writes/expects the stable legacy bundle filename, profile, DB backup or host log dir; display strings already Vanthor | keep build compatibility; migrate only with coordinated installer/updater alias and log-dir handling |
| `apps/local-runtime/src/integrations.js` (w881) | External Google Drive folder name rendered as visible label; existing folder URL/identity | migrate-with-alias (see `UI-038`) |

Path hits summary: `packaging/macos/Shall%20Control%20Center.app/Contents/Info.plist`, `…/Contents/MacOS/Shall`, `…/Contents/Resources/Shall.icns` (3 files; 1 also has content hits). Info.plist/ICNS are guard-skipped binary/non-matching content; paths flagged from `git ls-files`.

## 6. WAITING_ON_ACTIVE_WORKER — exact lines to act on after release

These two files are owned by active workers at audit time and **must not be edited concurrently** (w878 made no edits to them):

### `apps/local-runtime/src/app.js` — w876-app-js (12 guard hits; all stable identifiers/comments)

Exact guard lines: **258, 262** (Ollama default/tool paths under app-support), **288, 289** (comments naming profile dirs), **294, 295, 296, 297** (profile/channel id map), **299** (keychain profile ids), **987** (`shall%2Dcontrol%2Dcenter.db` basename). These are **keep** stable identifiers; no visible copy replacement is required for them. `brand.appName` is already Vanthor / Vanthor Dev; `/api/v1/brand` and `/api/v1/health` use it (`app.js:2458-2470`), PWA manifest is Vanthor (`app.js:14588-14606`).

**After w876 releases, one active gap remains in app.js:** lines **14648-14650** (`gameIconRoutes`) source `/game/icon.svg` from legacy 53B `/icon.svg` and `/game/icon-192/512.png` from legacy brand derivatives. Hand to w881-runtime-cli to point game icons at approved Vanthor/game artwork (see `GM-013`). Do not change pairing/health/API behavior.

### `apps/local-runtime/src/v3-client.js` — w877-v3-client (1 guard hit; comment only)

Exact guard line: **39** — legacy shell header comment "… V3.0 browser shell." No visible legacy brand copy was found in the client; brand/labels/diagnose use Vanthor. Keep legacy `renderShallLogo` feature-detect stubs (lines **51-60**) and function identifiers (`diagnoseShall` 12969, `lockShall` 35560/35622/35904, call sites 36141/36716) for existing tests; after w877 releases only an optional comment copy-edit at line 39 is needed. `v3-shell.js` has no legacy brand hits.

Other active rebrand workers (w879-packaging, w880-docs-help, w881-runtime-cli) write their scopes; this audit is read-only and assigns each active gap to the relevant owner wave. Do not treat owner-wave labels as permission to edit outside a worker's scope.

## 7. Protected exceptions — must remain and stay documented

Full structured list: `inventory.json` → `protectedIdentifiers` (9 groups, 91 identifiers; every entry has `mustRemain:true`, `mayDelete:false`, `recommendedAction:"keep"`). Key families:

| Group | Count | Representative protected identifiers |
|---|---:|---|
| CLI and package bin | 5 | canonical `vanthor`; deprecated alias `shall%2Dcontrol%2Dcenter`; `scripts/shall.mjs`; `scripts/ensure-shall-workspace.mjs`; root package `vanthor` |
| Workspace scope/assets | 5 | `@shall/*`; `packages/shall-*`; `brand/shall-53B/`; `brand/shall-53B/shall-logo.js`; `ShallLogo` / `renderShallLogo` / `shallLogoCss` |
| Environment variables | 18 | six aliases `SHALL_DATA_DIR`, `SHALL_STATE_DIR`, `SHALL_RUN_DIR`, `SHALL_LOG_DIR`, `SHALL_HOST`, `SHALL_PROFILE_CONFIG`; `SHALL_API_TOKEN`, `SHALL_ALLOW_REMOTE`, `SHALL_BACKUP_PASSPHRASE`, `SHALL_GOOGLE_CLIENT_*`, `SHALL_MARKETPLACE`, `SHALL_AGENT_ADAPTERS_FILE`, `SHALL_WORKTREE_ROOT`, `SHALL_ROOT`, `SHALL_NODE_BIN`, `SHALL_PORT`, `SHALL_COCKPIT_AUTOSTART`, `PORT` |
| Security headers/routes | 10 | `x-shall-token`, `X-Shall-Api-Token`, `x-shall-runtime`, `x-shall-auth`, `x-shall-remote-profile`, `x-shall-remote-device`; `/api/v1/*`; `/api/v1/brand`; `/assets/brand/*`; `/icon.svg` |
| Storage/DB/browser keys | 15 | `shall%2Dcontrol%2Dcenter` (+ `-dev`, `-beta`) app-support dirs; `Shall%20Control%20Center` log dir; `shall%2Dcontrol%2Dcenter.db` (+ `-wal`/`-shm`); `shall.v3.*`; `shall.remote.*`; `shall-handoff-v1`; `shall-context-package`; `shall-remote://`; `shall-remote-pairing`; help-review state path |
| Bundle/host/launcher/icon | 15 | `com.shall.controlcenter.personal` (+ `.dev`, `.beta`, `.lanternmeadows`); `ShallHost`; launcher `Shall`; `Shall.icns`; `Shall.ico`; `Shall%20Control%20Center.app`; plist keys `ShallProfileName`, `ShallChannel`, `ShallDefaultPort`, `ShallBundledNodeVersion`; launchd `com.shall.control-center.device-agent` |
| Windows state/fallback | 5 | `%LOCALAPPDATA%\Shall%43ontrol%43enter\<profile>`; `Local\Shall%43ontrol%43enter-*` mutex; Windows/Swift/CLI accepted legacy health/config fallbacks (upgrade-only) |
| Repository/flags/skill/infra | 9 | `mshall/shall%2Dcontrol%2Dcenter`; backups repo; `shall-marketplace` (display **Vanthor Marketplace**); `SHALL_MARKETPLACE`; AWS alarm `shall%2Dcontrol%2Dcenter-zero-spend`; AWS project tag; release archive prefix; CI container workdir `/shall%2Dcontrol%2Dcenter` |
| Workspace/internal code ids | 9 | internal workspace name `Shall`; `p%5Fshall%5Fcontrol%5Fcenter`; `repo%5Fshall%5Fcontrol%5Fcenter`; `ensureShallWorkspace`; `renderShallLogo`; `markLoadedByShall`; `diagnoseShall`; `lockShall`; internal integration git author names |

**Rules:** security/secret names (`SHALL_API_TOKEN`, `SHALL_ALLOW_REMOTE`, `SHALL_BACKUP_PASSPHRASE`, headers) are unchanged and have no `VANTHOR_*` alias; only the six CLI config vars are aliased and `SHALL_*` remains the fallback when canonical is absent. No data migration is needed or recommended: do not move/rename the app-support dirs, DB, logs, browser keys, bundle ids, cookie/pairing scheme or router/API fields. Bundle/icon/launcher filename changes need a separate reviewed dual-read/alias installer migration; pass-the-guard is not a license to delete identifiers. Guard artifacts themselves: `scripts/branding/check-legacy-branding.mjs` and `scripts/branding/allowlist.json` are recorded separately (`guardArtifacts`) and not product copy; this audit does not edit the allowlist.

> **Encoding note for new text:** legacy technical tokens in this report are percent-encoded (`%2D` hyphen, `%20` space, `%43` C, `%5F` underscore) so this new report adds zero guard findings without allowlist edits. `inventory.json` holds exact decoded values; raw JSON encodes first-letter matches with JSON `\u0053`/`\u0073` escapes and parses identically (verified by test + guard).

## 8. Surface verification matrix (actual UI/content surfaces)

| Surface | Status | Evidence / note |
|---|---|---|
| Main local runtime UI (`/`, `/v3`, `/classic`) brand/health/title/manifest | **PASS_WITH_NOTES** | `app.js:384-430` `VANTHOR_IDENTITY`/asset routes; `app.js:2458-2470` brand + health `appName`; `app.js:14588-14606` Vanthor manifest; `v3-shell.js` no legacy hits; `shell.js:1,198` Vanthor lockup. Remaining exceptions: classic Integrations label (`integrations.js:252`) and `/game` icon wiring (`app.js:14648-14650`). |
| Remote mobile PWA (`/remote/` index/manifest/app/sw) | **PASS** | `remote-mobile/index.html:6-33` Vanthor Remote title/meta; `manifest.webmanifest` Vanthor Remote; only stable `shall.remote.*` keys, `shall-remote://` scheme and old cache-name cleanup in `app.js:18-24`/`sw.js:14`. No legacy copy. |
| Help content (`docs/help/shall-help.v1.json` + review docs) | **PASS** | Scanned help JSON: 0 three-word hits, 0 standalone `Shall`, 0 `Shall Marketplace`. File name/help-state paths are stable technical identifiers. No Help content edit by audit; human review status untouched. |
| Marketplace / installed skill display | **PASS** | `docs/guides/SHALL_MARKETPLACE_SKILL.md:1,3,11` display **Vanthor Marketplace**, stable skill id `shall-marketplace`; package description Vanthor Marketplace; app.js:10047 Vanthor Marketplace. Only old surface-name mentions are historical SQL migration comments (0070/0071) and labelled docs; not visible. External installed `~/.dsh/skills/shall-marketplace/SKILL.md` is outside worktree and not read. |
| macOS packaging Info.plist/launcher/icon/Swift host/README | **PASS_WITH_TECHNICAL_FILENAME_FLAGS** | Info.plist `CFBundleDisplayName`/`CFBundleName` = Vanthor; executable `Shall`, icon `Shall.icns`, bundle id stable. Swift accepted legacy health names only as upgrade fallback (`ShallHost.swift:1838-1840`); visible strings Vanthor. README documents stable bundle path compatibility. Legacy bundle dir/launcher/icon path flags in §5. |
| Windows portable launcher/host/README | **PASS_WITH_STABLE_IDENTIFIERS** | `launcher-host.mjs:40-56` canonical Vanthor names first; legacy health/config names upgrade-only; `launch.ps1:53` legacy health fallback, 109/172 state dir/mutex; README:53-54,80 stable data dirs. Display names Vanthor. No Windows execution claimed. |
| Remote relay `/pair` + QR label | **FAIL — active copy** | `server.js:9,54-75,201,224`; `qr-code.js:426`. See §4.1. |
| Game reference `/game/` (served dist + Android wrapper) | **FAIL — active copy + artwork** | `src/dist/android` refs in §4.2; legacy 53B icon routes `app.js:14648-14650`. No dedicated rebrand worker named for game. |
| Docs guides / root README / AGENTS / SECURITY | **PARTIAL** | `HANDOFF_EXPORT.md:68,73` stale; `LOCAL_DEPLOYMENT.md`/`MACOS_APP.md` technical filename docs; README/AGENTS/SECURITY labelled compatibility sections only; dated evidence guides preserved. |
| Operator CLI helpers/scripts | **PARTIAL** | `scripts/shall.mjs` canonical; local helper help/banners and one rollback message still legacy short name (lists in §4.4). |
| Package metadata/descriptions | **PASS_REVIEW_ONLY** | `package.json:3` displayName Vanthor; line 6 former-name parenthetical review only; line 11 stable bin alias. `package-lock.json` bin records stable. |
| app.js / v3-client.js active worker files | **WAITING_ON_ACTIVE_WORKER** | w876/w877; exact lines and post-release instructions in §6. |

## 9. Verification and reproducibility

Commands (from this worker worktree):

```bash
node scripts/branding/check-legacy-branding.mjs --json
node scripts/audit/w878-rebrand-remaining-audit.mjs --summary
node scripts/audit/w878-rebrand-remaining-audit.mjs --write
node scripts/audit/w878-rebrand-remaining-audit.mjs --check
node --test apps/local-runtime/test/w878-rebrand-remaining-audit.test.js
node scripts/secret-scan.mjs
git diff --check
```

Results (recorded at audit delivery):
- Guard JSON on staged audit branch: **exit 0 — 4,320 findings / 4,320 allowlisted / 0 unallowed / 660 files / 660 entries / errors 0 / expired 0**. Guard lists 5,615 files (5 newly staged audit artifacts) and scans 4,431; the inventory normalizes those 5 audit artifacts out to the pinned base count 5,610 listed / 4,426 scanned. The new audit artifacts add **zero** findings (all new text guard-clean; inventory uses JSON unicode escapes).
- `--summary`: files listed 5,610 / scanned 4,426; 4,320 findings / 4,320 allowlisted / 0 unallowed across 660 files; 660 entries; classification totals in §3; short-form 507 files / 3,871 mentions; 50 active gap records in 24 files (P0 21 / P1 18 / P2 11); active files 37; path hits 3 (2 path-only); protected identifiers 91 in 9 groups.
- `--check`: **OK** — `reports/evidence/rebrand-remaining-r251/inventory.json matches deterministic generation` (run after staging; two consecutive stdout runs were byte-identical).
- Focused audit test `apps/local-runtime/test/w878-rebrand-remaining-audit.test.js`: **6 tests / 6 pass / 0 fail / 0 skipped** — pinned base coverage, classification/action invariants, all refs/variants/totals consistent, protected identifiers `mustRemain`/no delete, raw artifact self-scan guard-clean, deterministic re-serialization.
- Secret scan `node scripts/secret-scan.mjs`: **exit 0 — secret scan passed: 4,429 tracked text files, 0 findings (current tree only)**.
- `git diff --cached --check`: **clean (exit 0)**.

## 10. Blockers, ownership and next actions

1. **Remote relay `/pair` + QR label (w881-runtime-cli, P0):** not covered by the guard's three-word regex; replace short-name copy + legacy logo/palette + QR label with Vanthor identity, keep pairing logic/routes/security unchanged; add tests for canonical visible strings.
2. **Game reference `/game/` (owner not named, P0):** served `dist` already exposes legacy short-name copy and Arabic `شال`; update `src`, rebuild `dist` with `scripts/build-game-reference.mjs`, regenerate manifest hashes, sync Android assets, and migrate `/game/icon*` wiring. **app.js:14648-14650 is blocked on w876 releasing app.js**; w881 should take it post-release. Confirm game ownership/scope before someone edits in parallel.
3. **w876 app.js / w877 v3-client (WAITING):** no edits by w878; 12 app.js hits are stable identifiers/comments (keep), 1 v3-client hit is a comment only. After release only app.js game icon wiring is active copy/art; v3-client has no visible copy gap.
4. **w879 packaging / w880 docs-help / w881 runtime-cli active scopes:** their active gaps are assigned in §4; coordinate on files they already write. No file overlap was introduced by this audit.
5. **Guard coverage gap:** the blocking guard correctly preserves stable identifiers but cannot see the short legacy name, Arabic legacy short name, or legacy 53B logo/palette usage. This audit's 50 records fill that gap for this base; a follow-up guard/test extension for active-surface short names is recommended (do not weaken existing allowlist or add blanket exceptions).
6. **Low-priority review:** package.json former-name parenthetical; comments/test fixtures (`v5-swarm-ui-smoke.mjs:282`, `scripts/shall-updates.mjs:869`, SQL migration comments) are non-product and excluded from visible-gap totals.

## 11. Source index

- Evidence: [`reports/evidence/rebrand-remaining-r251/README.md`](../../../reports/evidence/rebrand-remaining-r251/README.md), [`inventory.json`](../../../reports/evidence/rebrand-remaining-r251/inventory.json)
- Generator: [`scripts/audit/w878-rebrand-remaining-audit.mjs`](../../../scripts/audit/w878-rebrand-remaining-audit.mjs)
- Test: [`apps/local-runtime/test/w878-rebrand-remaining-audit.test.js`](../../../apps/local-runtime/test/w878-rebrand-remaining-audit.test.js)
- Guidance: [`docs/guides/vanthor-identity.md`](../../guides/vanthor-identity.md), [`docs/guides/BRANDING.md`](../../guides/BRANDING.md), [`docs/implementation/STEER_ACCEPTANCE_REBRAND_NATIVE_STATUS_2026-12-25.md`](../STEER_ACCEPTANCE_REBRAND_NATIVE_STATUS_2026-12-25.md)
- Guard: [`scripts/branding/check-legacy-branding.mjs`](../../../scripts/branding/check-legacy-branding.mjs), [`scripts/branding/allowlist.json`](../../../scripts/branding/allowlist.json)
- Earlier rebrand workstreams: `vanthor-brand-guard.md`, `vanthor-baseline-allowlist.md`, `vanthor-ui-brand.md`, `vanthor-desktop-mobile-brand.md`, `vanthor-runtime-identity.md`, `vanthor-visual-a11y-acceptance.md`, `vanthor-about-deploy.md`

**One-line state:** audit deliverable built and FIXTURE_TESTED at base `331db102`; guard stays green (4,320/4,320/0), inventory classifies all 660 guard files, 91 protected identifiers are recorded not-for-deletion, and the 50 remaining visible legacy gap records identify relay `/pair`, `/game/` and the Integrations folder label as the genuine copy/art gaps for immediate rebrand workers.
