# W884 — Docs paths follow-up after W879 (evidence, 2026-12-26)

Task: FOUNDER rebranding SWARM · worker `w884-docs-paths` · branch `swarm/vanthor-docs-paths-followup` · tree `tree-5b69afa374319480`.
Base HEAD `c658fe2ebc20e8fd4d0dfe6b6a51765e457ab118` (verified clean at start; W879 packaging migration + W880 docs/Help rebrand present). Local commits on this branch only. Local-only: no push/PR/fetch/`gh`, no network, no credentials, no full L4, no allowlist/R01/pin edits.

## Result

- **`docs/guides/LOCAL_DEPLOYMENT.md`** now uses canonical `~/Applications/Vanthor Dev.app` (Development) and `~/Applications/Vanthor.app` (Stable); documents staging `$TARGET_ROOT/.shall-deploy-dev.XXXXXX` with canonical `Vanthor Dev.app`, canonical hidden backups, legacy migration backups, failed `.Vanthor Dev.app.failed-*`, rollback/restore of previous canonical and/or legacy bundles, manual rollback, Dock relocation, new receipt fields, unchanged stable ids/data/logs/DB/ports and canonical host diagnostic commands. Stale current-filename claims removed.
- **`docs/guides/MACOS_APP.md`** adds the current W879 naming/migration section and preserves the dated V6.3 (2026-12-21) installed-state record under an explicit historical legacy-snapshot label, facts unchanged. Diagnostics use canonical `Vanthor.app` paths. Live install state is not asserted.
- **`docs/guides/OWNER_QUICK_START.md`** adds an **Installed macOS app** section naming canonical Stable/Development bundles and migration/rollback. Line 10 owner checkout path is byte-identical to base HEAD; compatibility workspace/symlink names untouched.
- **`docs/implementation/workstreams/w884-docs-paths-followup.md`** is the new workstream record with sources, changes, verification and reconciliation notes.
- **No live-install claim:** W879 tooling behaviour and fixtures are documented; the owner's installed app migrates only when the Lead/owner actually runs the guarded Development deploy or Stable installer. Deployment was pending at the time of this change.

## Evidence files

| File | Contents |
|---|---|
| `summary.json` | Machine-readable scope, canonical naming, checks, guard baseline/after comparison and residuals. |
| `tests-docs-identity.txt` | Raw `node --test apps/local-runtime/test/vanthor-docs-identity.test.js` output: 11 tests, 11 pass, 0 fail, exit 0. |
| `tests-w879-packaging-migration.txt` | Raw `node --test apps/local-runtime/test/vanthor-packaging-migration.test.js` output: 5 pass, 0 fail, exit 0 (canonical packaging/migration fixtures). |
| `tests-vanthor-brand-guard.txt` | Raw guard self-test output: 7 pass, 0 fail, exit 0. |
| `tests-v63-installer.txt` | W879 installer fixture result: 14 pass, 0 fail, exit 0. Output sanitized (one raw test title names the legacy installed filename and is omitted so this new evidence file carries no unallowlisted brand literal). |
| `tests-summary.txt` | Condensed results, including environment-limited tests not evaluated and pre-existing guard residual. |
| `brand-guard.txt` | Report-only legacy-brand guard baseline (clean base HEAD) vs after; per-guide allowlisted counts; pre-existing W879 allowlist residual. No allowlist edits. |
| `r01-known-residual.txt` | Post-commit `v10-r01-real-source-manifest.test.js`: 5 pass / 1 fail on expected stale R01 source-manifest pin (fresh fileCount 2608 vs recorded 2595). |
| `secret-scan.txt` | `node scripts/secret-scan.mjs` result: 0 findings. |
| `diff-check.txt` | `git diff --check` / `git diff --cached --check`: exit 0. |

## Intentional legacy references

Legacy installed filenames, `.legacy-app.backup-*` and failed/rollback paths, the legacy health label and legacy `--about-info` history appear only in explicit migration/compatibility/rollback contexts or the dated historical V6.3 snapshot. Stable legacy-named identifiers and paths (bundle ids, host/launcher/icon names, data/log directories, database, ports, env/security names) remain documented as unchanged. The new workstream and evidence files deliberately avoid the retired three-word product literal (all variants), so no new allowlist entry is required.

## Residual / reconciliation (Lead or w678)

- **Allowlist:** edited guides remain covered by their existing entries (BG-377 37 findings, BG-379 26, BG-382 4, all allowlisted). Re-review their `reviewCondition` after guide edits. Pre-existing W879 residual remains: allowlist error BG-431 (its recorded packaging template path no longer exists after W879 moved the template to `packaging/macos/Vanthor.app`), 1 unallowed finding in `packaging/macos/Vanthor.app/Contents/MacOS/Shall`, 5 unused entries. w884 did not edit `scripts/branding/allowlist.json`.
- **R01 real-source manifest:** expected stale after tracked docs/workstream/evidence changes; Lead/w678 refresh after integration.
- **Help pins:** unaffected (no Help files touched).
- **Deployment:** still pending after integration; no live install state claimed.
- **Not evaluated here:** `branding.test.js` and `vanthor-packaging-identity.test.js` fail to load in this dependency-less worktree (`ERR_MODULE_NOT_FOUND: @shall/shall-marketplace` from `apps/local-runtime/src/marketplaceRoutes.js`); environment limitation, not a docs assertion failure.
