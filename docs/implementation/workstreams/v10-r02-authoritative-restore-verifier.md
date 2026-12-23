# V10 R02 — authoritative restore verifier (SW-420/R02)

> **Status:** `FIXTURE_TESTED` — W414-F1, W414-F2 and W414-F3 are fixed on the live code path. `verifyServiceRuntimeManifest` / `evaluateServiceRestoreEvidence` now anchor a sealed runtime manifest's restored-state claims to the actual target through `verifyRestoreRuntimeManifest`; post-emission same-length DB changes and extra unlisted target files fail closed; the real restore → adapter → `restoreDrill` verdict remains **blocked with exactly 2 `account_manifest_missing`** blockers and `checks.runtime.ok === true`.
>
> **Task:** `SW-420/R02` · **Branch:** `swarm/v10-r02-authoritative-restore-verifier` · **Base:** `85014718`
> **Worktree:** `.worktrees/worker-420-restore-verifier` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0
>
> **Not live qualification, not a restoreDrill pass, not R02 qualification.** Synthetic temp-only state; no real dataDir, owner database, real account, network or secret.

---

## 1. Scope

| File | Change |
|---|---|
| `apps/local-runtime/src/isolatedRestoreService.js` | `verifyRestoreRuntimeManifest` now also walks the target directory inventory (rejects extra unlisted files/symlinks/unexpected directories; allows expected audit files and SQLite sidecars) and returns the actual facts the adapter anchors to (`migrationCount`, `migrationsSha256`, `tablesDigest`, `tables`, `profileFilesDigest`, `profileFiles`, `databaseFile`). |
| `apps/local-runtime/src/restoreEvidenceAdapter.js` | `verifyServiceRuntimeManifest(manifest, { targetAfter, targetDir })` accepts the trusted actual target path and calls `verifyRestoreRuntimeManifest`; `mapServiceRestoreToDrillInput` / `evaluateServiceRestoreEvidence` thread `targetDir` through. Fail closed when no actual target path/context is supplied. |
| `apps/local-runtime/test/v10-r02-authoritative-restore-verifier.test.js` | **NEW** default-run real synthetic restore test for F1/F2/F3 and the unchanged 2-blocker baseline. |
| `apps/local-runtime/test/v10-r02-runtime-manifest-validation.test.js` | **Minimal W414 defect-probe updates only**: defects that are now fixed assert `ok:false` / TAMPERED; the still-informational `generatedAt` probe is unchanged. |
| `docs/implementation/workstreams/v10-r02-authoritative-restore-verifier.md` | **NEW** — this handoff. |

No edit to `app.js`, UI, routes, schema, migrations, dependencies, package manifests, `restoreDrill.js`, or the tracked W414 evidence JSON. Only synthetic temp state under the OS temp dir.

---

## 2. Fixes

### W414-F1 — medium: adapter verification was weaker than the service verifier

`verifyServiceRuntimeManifest` now requires an actual target path/context:

1. explicit `targetDir` on `verifyServiceRuntimeManifest` / `mapServiceRestoreToDrillInput` / `evaluateServiceRestoreEvidence`; if omitted, the caller-collected `targetAfter.profile.path` is used; with neither it fails closed as `runtime_manifest_authoritative_target_required`;
2. it invokes the authoritative `verifyRestoreRuntimeManifest({ targetDir })` (which re-verifies the audit chain/report, DB schema/table digests, profile files and runtime collections from disk);
3. it compares the candidate manifest's restored-state claims against the actual facts the service verifier returns: schema version/migration head/migration count/migration SHA-256, table count/rows/bytes/tables digest/exact table list, profile-file digest/exact list, database file path, and runtime counts.

New adapter problem codes: `runtime_manifest_authoritative_target_required`, `runtime_manifest_authoritative_verification_failed`, `runtime_manifest_authoritative_migration_mismatch`, `runtime_manifest_authoritative_tables_mismatch`, `runtime_manifest_authoritative_profile_files_mismatch`, `runtime_manifest_authoritative_database_file_mismatch`, `runtime_manifest_authoritative_runtime_counts_mismatch`.

Wrong profile digest, migration count/digest, per-table SHA-256, duplicate table-name set, or `databaseFile='../outside.db'` all return `ok:false, runtime:null`, so the adapter omits runtime evidence and `restoreDrill` adds `runtime_manifest_missing` instead of reporting the same baseline as a valid manifest.

The seal is still only unkeyed SHA-256 consistency (W414-F5). Runtime collection **semantics** (active/trusted flags) remain the evaluator's responsibility (W414-F4 boundary); the adapter anchors the restored-state facts and counts, not those flags.

### W414-F2 — low-medium: same-length post-emission DB content change

The adapter's restored-state comparison is now checked against the authoritative verifier's actual `tablesDigest` / table list as well as its own local checks. A same-length `UPDATE devices SET name=...` changes the actual DB table digest; `verifyRestoreRuntimeManifest` throws `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED`, the adapter returns `runtime_manifest_authoritative_verification_failed` with `runtime:null`, and `evaluateServiceRestoreEvidence` stays blocked with `runtime_manifest_missing` plus its independent `data_row_hash_mismatch` data check. Restoring the original DB bytes re-verifies cleanly.

### W414-F3 — low: extra unlisted target file not detected

`verifyRestoreRuntimeManifest` now walks the whole restored target tree (no symlink following) and rejects any file, symlink, special entry or directory outside the expected inventory with `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED`. Allowed:

- the manifest-listed profile files;
- the expected restore audit files: `restore-audit/receipts.jsonl`, `restore-audit/recovery-report.json` (and their ancestor directory);
- the restored database file plus normal SQLite sidecars `-wal`, `-shm`, `-journal`;
- the same three sidecars for manifest-listed restored SQLite profile files (e.g. `repair-audit.sqlite`).

The real synthetic restore baseline has none of those extras and still verifies; adding `attachments/credentials.json` after emission is rejected, and adding allowed DB/WAL sidecars does not cause a false positive. `generatedAt`/version metadata remain informational (not cross-bound to report timing).

---

## 3. Tests

New test: `apps/local-runtime/test/v10-r02-authoritative-restore-verifier.test.js` (default-run, timeout 300 s). It creates a temp SQLite DB through all `67` real `shall-store` migrations, a temp profile with distinct modes, secret-named live files that must be excluded, then runs the real `createFullDatabaseBackup` → `verifyFullDatabaseBackup` → `restoreFullDatabaseBackup` → report/receipts → adapter → `restoreDrill`.

Assertions include:

- real baseline: `verdict:blocked`, exactly `{account_manifest_missing:2}`, `checks.runtime.ok:true`, runtime collections mapped, `sourceBefore.runtime` absent;
- all six F1 defect clones (resealed): `verifyServiceRuntimeManifest.ok:false`, `runtime:null`, expected authoritative problem code, evaluator adds `runtime_manifest_missing` and stays blocked (account ×2 + runtime_manifest_missing ×1), no runtime mapping;
- no target path/context: fails closed with `runtime_manifest_authoritative_target_required`;
- F2: same-length DB `UPDATE` rejected by service verifier (`ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED`) and adapter; evaluator blocked with runtime missing and data-row-hash mismatch; restored bytes verify again;
- F3: extra unlisted `attachments/credentials.json` rejected; expected audit files and allowed DB/WAL sidecars accepted with no false positive; removing the extra restores ok;
- W414-F4 boundary preserved: resealed `active:true` still passes the adapter (structural) but the evaluator blocks with `runtime_active`;
- final baseline after all negatives: exactly 2 account blockers, runtime ok, target verifier ok.

Commands and results (this worktree):

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v10-r02-authoritative-restore-verifier.test.js` | **1 test, 1 pass, 0 fail** (exit 0) |
| `node --test --test-reporter=spec apps/local-runtime/test/v10-r02-runtime-manifest-proof.test.js apps/local-runtime/test/v10-r02-restore-evidence-contract.test.js apps/local-runtime/test/v10-r02-account-manifest-proof.test.js` | **11 tests, 11 pass, 0 fail** |
| `SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1 SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION_EVIDENCE=/tmp/w414-evidence-check.json node --test --test-reporter=spec apps/local-runtime/test/v10-r02-runtime-manifest-validation.test.js` | **1 test, 1 pass, 0 fail** — updated W414 probes pass; evidence written to `/tmp` so the tracked W414 evidence JSON is untouched |
| `npm test` (all workspaces) | exit 1 — local-runtime **2024 tests, 1952 pass, 8 fail, 64 skipped**, 528.8 s; all other workspaces pass. The 8 are unrelated pre-existing/environmental: **7 of the 8 failures (6 files) passed individually on rerun** (`v63-diagnostics-api`, `v64-owner-migration`, `v7-p007-readiness-independent`, `v10-r03-synthetic-portfolio-rehearsal` ×2, `v7-p001-integration`, `v7-p001-real-evidence`); the remaining `v10-r01-real-source-manifest` asserts the recorded branch literal `swarm/v10-r01-real-source-manifest` equals the current branch, so it fails on any other worker branch. None of the 8 import `restoreEvidenceAdapter.js` or `isolatedRestoreService.js`. The full run's unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json` churn was reverted. |
| `node scripts/secret-scan.mjs` | **passed: 1774 tracked text files, 0 findings** (current tree: `git ls-files --cached --others --exclude-standard`, so the new files are included) |
| `git diff --check` | clean |

The W414 opt-in run used the `SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION_EVIDENCE` override because the tracked evidence JSON is outside this slice's scope; the historical W414 doc/evidence still records the pre-fix gap findings.

---

## 4. Limits / not claimed

- Synthetic temp-only: temp SQLite DB through all 67 migrations, temp dataDir, synthetic rows/files/modes/security epochs; no owner runtime, real account, network or secret.
- The isolated restore service is additive and not runtime-wired; direct import only. No `app.js`, HTTP, UI, packaged-app or host-restart evidence.
- The seal + receipt chain are unkeyed SHA-256 consistency checks, not signatures/authentication (W414-F5). A fully consistent rewrite is not stopped by the seal; the service verifier still re-reads the actual target DB/files/inventory at verification time.
- Runtime collection semantics (`active`/`trusted`/`enabled`/…) remain the evaluator's responsibility; the adapter anchors restored-state facts and counts only (W414-F4 boundary preserved).
- `generatedAt` and versions are still informational metadata, not bound to report timing.
- The target inventory is a point-in-time check during verification; later filesystem changes require re-verification.
- `restoreDrill` remains an evidence evaluator; the real verdict is **blocked with exactly 2 `account_manifest_missing`** because the product has no account consent/revocation epoch model. **No restoreDrill pass or R02 qualification is claimed.**
- The tracked `reports/evidence/v10-r02-runtime-manifest-validation-2026-12-23.json` was not regenerated (out of scope); W414's historical doc records the old gaps.
- `inFlightWrites` stays `[]` (no persisted in-flight-write table).
