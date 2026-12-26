# W884 — Docs paths follow-up after W879 (macOS app filename migration)

> **Status:** COMPLETE (local-only docs and evidence) · **Task:** FOUNDER rebranding SWARM · **Tree:** `tree-5b69afa374319480`
> **Worker:** `w884-docs-paths` · **Branch:** `swarm/vanthor-docs-paths-followup`
> **Worktree:** `.worktrees/worker-884-docs-paths` · **Base HEAD:** `c658fe2ebc20e8fd4d0dfe6b6a51765e457ab118` (verified; branch/worktree clean at start)
> **As of:** 2026-12-26 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Evidence:** [`reports/evidence/w884-docs-paths-followup/`](../../../reports/evidence/w884-docs-paths-followup/README.md)
> **Scope:** `docs/guides/MACOS_APP.md`, `docs/guides/LOCAL_DEPLOYMENT.md`, `docs/guides/OWNER_QUICK_START.md`, this new workstream file and the new evidence directory only. Local-only: no push/PR/fetch/`gh`, no Kiorly, no network, zero spend/credentials, no full L4, no allowlist/R01/pin edits.

## 1. Answer first

**The three owner-facing guides now describe the W879 canonical app filenames and the legacy-filename migration path.** New builds, packages and installs use `Vanthor.app` (Stable) and `Vanthor Dev.app` (Development). The pre-W879 installed filenames are described only as migration aliases with hidden backups and rollback, never as the current filename.

- **`LOCAL_DEPLOYMENT.md`** — canonical filename table for Development and Stable; staging (`$TARGET_ROOT/.shall-deploy-dev.XXXXXX` containing `Vanthor Dev.app`), backup (`.Vanthor Dev.app.backup-*` for a previous canonical install, `.legacy-app.backup-*` pattern for a migrated legacy install), failed (`.Vanthor Dev.app.failed-*`) and rollback patterns updated; legacy migration and manual rollback explained; Dock relocation, receipt fields, preconditions, host commands and non-goals updated. Stale claims that the old installed filename is the current technical filename were removed or marked as migration aliases.
- **`MACOS_APP.md`** — the dated V6.3 (2026-12-21) installed-state record is preserved as a clearly labelled historical legacy snapshot (facts unchanged), with a new current section describing W879 canonical naming, migration, rollback and unchanged stable identifiers. Safe repair/diagnostics commands now use canonical `Vanthor.app` paths and state the legacy paths are migration aliases only.
- **`OWNER_QUICK_START.md`** — added an **Installed macOS app** section naming `~/Applications/Vanthor.app` (Stable) and `~/Applications/Vanthor Dev.app` (Development) with the migration note. The literal owner checkout path remains on line 10 unchanged; stored workspace/symlink compatibility names are untouched.
- **Stable identifiers unchanged and documented:** bundle ids `com.shall.controlcenter.personal` / `com.shall.controlcenter.dev`, host executable `ShallHost`, launcher `Shall`, icon `Shall.icns`, the unchanged data directories under `~/Library/Application Support/`, the unchanged launcher log directory under `~/Library/Application Support/` and host log directories under `~/Library/Logs/`, the unchanged runtime database filename, ports `3995`/`3996`, and `SHALL_*` environment/security names (stable legacy-named paths and database are spelled out in the guides). No data migration is required.
- **Live install state is not claimed.** The guides record W879 tooling behaviour and fixture coverage only. The owner's installed app is migrated only when the Lead/owner actually runs the guarded Development deploy or Stable installer; at the time of this docs change that deployment was still pending. No statement says `Vanthor.app` / `Vanthor Dev.app` is already installed live.

## 2. Files changed

| File | Change |
|---|---|
| `docs/guides/LOCAL_DEPLOYMENT.md` | Canonical filename table; canonical staging/backup/failed patterns; legacy migration and manual rollback subsection; expanded rollback steps; Dock legacy-tile relocation; receipt fields (`legacyAppBackup`, `legacyAppMigrated`); preconditions for canonical + legacy paths; canonical host `--about-info` commands; test coverage and non-goals corrected. |
| `docs/guides/MACOS_APP.md` | New current W879 naming/migration section with canonical table and live-state honesty note; V6.3 record moved under a labelled legacy-snapshot heading with its dated facts preserved; safe repair/diagnostics commands use canonical `Vanthor.app` paths. |
| `docs/guides/OWNER_QUICK_START.md` | New **Installed macOS app** section (canonical filenames, bundle ids, ports, migration/rollback pointer, no data migration). Line 10 checkout path and compatibility workspace/symlink names unchanged. |
| `docs/implementation/workstreams/w884-docs-paths-followup.md` | This workstream record (new file). |
| `reports/evidence/w884-docs-paths-followup/` | New evidence directory: inventory/summary, test outputs, guard/diff/secret/R01 residuals. |

**Not edited:** any other guide or doc, tests, scripts, packaging source, `scripts/branding/allowlist.json`, existing pins or R01 evidence. No merge, push, PR, fetch or `gh`.

## 3. Accuracy sources

- W879 commit `c9aa5f46085a1d9b8c753a7a302c4481b0612f3f`, merged at base HEAD `c658fe2e` (W879 packaging/app migration).
- W879 source read: `scripts/deploy-macos-dev.sh`, `scripts/local/deploy-macos-dev-helpers.mjs`, `scripts/install-macos-app.sh`, `scripts/build-macos-native-host.sh`, `scripts/package-macos-dmg.sh`, `scripts/v64-package-helpers.mjs`, `packaging/macos/README.md`, and the W879 tests (`vanthor-packaging-migration.test.js`, `v63-installer.test.js`, `vanthor-about-deploy.test.js`).
- W880 workstream and evidence read: [`w880-docs-help-rebrand.md`](w880-docs-help-rebrand.md), [`reports/evidence/w880-docs-help-rebrand-2026-12-26/`](../../../reports/evidence/w880-docs-help-rebrand-2026-12-26/README.md). W880 explicitly deferred installed-path refresh until W879 integrated; this workstream performs that refresh.

Key verified script facts reflected in the guides:

- `v64-package-helpers.mjs` channel plan: `appFileName` `Vanthor.app` (Stable) / `Vanthor Dev.app` (Development), with `legacyAppFileName` migration aliases; `build-macos-native-host.sh` builds `Vanthor.app` from template `packaging/macos/Vanthor.app`.
- `install-macos-app.sh`: canonical target `Vanthor.app`, legacy migration source handled only as an owned bundle; hidden backup names `.<bundle>.app.backup-<timestamp>-<pid>[-<n>]`; failed install restores every moved bundle; unrelated canonical or legacy bundle refuses.
- `deploy-macos-dev.sh`: canonical target `Vanthor Dev.app`, legacy source accepted as migration alias; backups `.Vanthor Dev.app.backup-*` and `.legacy-app.backup-*` (optional `-<n>` collision suffix); failed canonical bundle `.Vanthor Dev.app.failed-*`; rollback restores canonical and/or legacy previous bundle; receipt carries `legacyAppBackup` and `legacyAppMigrated`.
- `deploy-macos-dev-helpers.mjs`: legacy health label accepted only while migrating; process scan covers both canonical and legacy installed paths; Dock update relocates a matched legacy tile URL to the canonical `Vanthor Dev.app`.
- Persisted ids/paths/ports/env names unchanged as listed in §1; no data migration.

## 4. Deliberate preservation

- **Dated history:** all V6.3 (2026-12-21) installed-state facts, verification steps and Dock re-pin record are preserved as written under explicit historical/legacy-snapshot labels in `MACOS_APP.md`.
- **Owner checkout line:** `docs/guides/OWNER_QUICK_START.md` line 10 is byte-identical to base HEAD (literal owner checkout path, real path/workspace compatibility).
- **Compatibility names:** stored DSH workspace `Shall`, project symlink name and other stable identifiers remain unchanged; only app bundle filename references moved to canonical Vanthor names.
- **Legacy names:** appear only in explicit migration/compatibility notes, stable technical paths or the dated historical snapshot. All legacy guard occurrences in the three edited guides remain covered by their existing allowlist entries (see §6).
- **New files avoid the retired three-word product literal** so no new allowlist entry is needed for this workstream or evidence.

## 5. Verification

Run in the worktree on 2026-12-26 (Node v24.15.0, darwin arm64, offline). Raw/sanitized outputs are in the evidence directory.

| Check | Result |
|---|---|
| `node --test apps/local-runtime/test/vanthor-docs-identity.test.js` | **11/11 pass**, exit 0 (canonical identity, links incl. new links, visible legacy-name scan, compatibility ids, CLI identity, global-replacement scan). |
| `node --test apps/local-runtime/test/vanthor-packaging-migration.test.js` | **5/5 pass**, exit 0 (W879 canonical packaging/migration fixtures). |
| `node --test apps/local-runtime/test/vanthor-brand-guard.test.js` | **7/7 pass**, exit 0 (guard self-test). |
| `node --test apps/local-runtime/test/v63-installer.test.js` | **14/14 pass**, exit 0 (includes legacy installed-filename migration/rollback fixtures; raw output sanitized in evidence to avoid an unallowlisted brand literal in a test title). |
| `node scripts/branding/check-legacy-branding.mjs --json` | Expected pre-existing reconciliation residual: allowlist error BG-431 (its recorded packaging path no longer exists after W879 moved the template to `packaging/macos/Vanthor.app`) and the corresponding unallowed finding in `packaging/macos/Vanthor.app/Contents/MacOS/Shall`; same as base HEAD before these doc edits. All findings in the three edited guides remain allowlisted; new workstream/evidence files have 0 findings. Details in `brand-guard.txt`; no allowlist edits made. |
| `node --test apps/local-runtime/test/vanthor-historical-allowlist.test.js` | 1 failure, the same pre-existing real-guard BG-431 allowlist-path error; other tests pass. Expected Lead/w678 reconciliation, not caused by these docs. |
| `node --test apps/local-runtime/test/v10-r01-real-source-manifest.test.js` | Expected stale R01 real-source pin because tracked docs/files changed; Lead/w678 refresh after integration. See `r01-known-residual.txt`. |
| `node scripts/secret-scan.mjs` | See `secret-scan.txt` (0 findings). |
| `git diff --check` / `git diff --cached --check` | exit 0; see `diff-check.txt`. |

**Environment-limited (not evaluated):** `branding.test.js` and `vanthor-packaging-identity.test.js` could not load in this worktree because it has no `node_modules` workspace links (`ERR_MODULE_NOT_FOUND: @shall/shall-marketplace` from `apps/local-runtime/src/marketplaceRoutes.js`). This is a missing-dependency limitation of the local test environment, not an assertion failure in these docs; W879's own fixture test `vanthor-packaging-migration.test.js` ran and passed here.

## 6. Pins / allowlist / reconciliation (Lead or w678)

- **Allowlist entries for edited guides:** not edited. Report-only guard run after edits shows `docs/guides/LOCAL_DEPLOYMENT.md` → BG-377 (37 findings, all allowlisted), `docs/guides/MACOS_APP.md` → BG-379 (26, all allowlisted), `docs/guides/OWNER_QUICK_START.md` → BG-382 (4, all allowlisted). Their `reviewCondition` asks for re-review when the guide is edited; Lead/w678 should confirm the reasons still match the updated compatibility/migration wording.
- **Pre-existing W879 allowlist residual:** baseline before any w884 edit already failed the real guard with BG-431 pointing at the moved packaging template path, one unallowed finding in the canonical template executable path, and unused ids `BG-207`, `BG-282`, `BG-440`, `BG-443`, `BG-457`. w884 did not touch the allowlist; Lead/w678 should reconcile these for W879.
- **R01 real-source manifest:** refresh required after merge; w884 changed tracked docs and added workstream/evidence files without touching R01 evidence or pins.
- **Help source/review pins:** unaffected; w884 touched no Help file.
- **Live deployment still pending:** integration of this docs commit does not install the canonical app bundle. A real guarded Development deployment (or Stable install) must run and be observed before any live-installed statement is recorded; w884 claims none.

## 7. Limits / not claimed

- No live install, deployment, launch, Dock rewrite or `~/Applications` touch; no claim that the owner's installed app has migrated.
- No full L4, opt-in live tests, network, push/PR/fetch/`gh`, Kiorly, spend, credentials or external writes.
- No source, test, packaging, allowlist, R01 or pin edits; no fix for the pre-existing W879 guard/allowlist residual.
