# V10 R02 — SW-563 disposable isolated-restore rehearsal

> **Status:** `VALIDATION_ONLY` · `FIXTURE_TESTED` — independent synthetic rehearsal of the existing additive restore service/adapter. **No source edits.** Clean backup → isolated restore succeeds with **unintended loss 0 rows / 0 bytes**; the real restore → adapter → restoreDrill verdict stays **blocked with exactly 2 `account_manifest_missing`** blockers at this base. The service and adapter are **not runtime-wired** and the product account model is absent. Not a restoreDrill pass and not an R02/C4 qualification.

**Task:** `SW-563/R02/P0`
**Branch:** `swarm/v10-r02-disposable-restore-rehearsal` · **Base:** `d1a4d5c3d9efb6e1134d1c856c86f0efb498931a`
**Worktree:** `.worktrees/worker-563-r02-restore-rehearsal`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · synthetic temp dirs only
**Recorded evidence:** `reports/evidence/v10-r02-disposable-restore-rehearsal-2026-12-23.json` (generated `2026-12-23T11:10:37.612Z`)

## 1. Scope — three NEW files only

| File | Purpose |
|---|---|
| `apps/local-runtime/test/v10-r02-disposable-restore-rehearsal.test.js` | NEW — 4 default-run tests: clean restore, wrong key/tamper/truncated/partial/corrupt archives, injected migration interrupt, wrong-account identity; evidence emitted only when the env path is set |
| `docs/implementation/workstreams/v10-r02-disposable-restore-rehearsal.md` | NEW — this handoff |
| `reports/evidence/v10-r02-disposable-restore-rehearsal-2026-12-23.json` | NEW — one recorded run with timings, counts, blocker counts and codes |

No source, existing test, fixture, route, migration, dependency or package manifest was changed. No Keychain/SecureStore code is imported or exercised; full `npm test` was deliberately not run.

## 2. Reproduce

```bash
# default run (4 tests; no evidence file write):
node --test --test-reporter=spec apps/local-runtime/test/v10-r02-disposable-restore-rehearsal.test.js

# regenerate the recorded evidence (same run, writes the JSON):
SHALL_V10_R02_DISPOSABLE_REHEARSAL_EVIDENCE=reports/evidence/v10-r02-disposable-restore-rehearsal-2026-12-23.json \
  node --test --test-reporter=spec apps/local-runtime/test/v10-r02-disposable-restore-rehearsal.test.js
```

`SHALL_V10_R02_DISPOSABLE_REHEARSAL_EVIDENCE=1` selects the tracked default evidence path. Without the env var the test never writes a tracked file.

## 3. What actually ran (synthetic temp state only)

- Temp SQLite DB through all **67** real `shall-store` migrations: **168 data tables**, **41 source rows / 9,649 JSON bytes** (schema_migrations counted separately).
- Temp `dataDir` with **8 allow-listed profile files / 252 bytes**, distinct modes; **4 secret-named paths** (`.env`, `credentials.json`, `attachments/.env`, `attachments/credentials.json`), one unlisted `secrets/private.txt`, and one symlink to an outside file (refused/skipped).
- Real `createFullDatabaseBackup` → `verifyFullDatabaseBackup` → `restoreFullDatabaseBackup` into a brand-new sibling target with `confirm:true` and equal `currentSecurity`; actual on-disk report/receipts; `verifyRestoreAuditChain` and `verifyRestoreRuntimeManifest` both verify.
- `restoreEvidenceAdapter` collects actual source/target DB+file manifests and maps the actual report/receipts into `restoreDrill`.
- All temp roots are removed by `t.after`; no dataDir/DB/secret outside the test was read or written.

### 3.1 Clean backup → isolated restore (recorded sample)

| Measure | Recorded value |
|---|---|
| Backup archive | **3,381,151 bytes**; backupId `full_1798016400000_fda5fe54-1699-48e4-8b01-9baa6e07c04a`; sha256 `a8b56ad85552144d29c68c64167d7c6c09b886fb2d8520c5d26a231799518b8d` |
| Schema | 67 → 67 `up_to_date`, `applied:[]`, both before/after checks passed |
| Data (source → after-policy archive → restored) | **41 rows / 9,649 B → 23 rows / 5,418 B → 23 rows / 5,418 B** |
| Measured loss | **intentional 18 rows / 4,231 B; unintended 0 rows / 0 B**; `commonTablesDigestMatched:true`; 14 excluded tables emptied |
| Profile files | **8 restored / 252 B**, modes and hashes verified; 4 excluded secret paths; 1 skipped symlink; 4 excluded file entries |
| Recovery time (service `performance.now`, scope excludes audit writes) | **93 ms** (`startedAt 2026-12-23T10:00:00.000Z` → `finishedAt …10:00:00.093Z`, equals elapsed) |
| Harness windows around the call | create **212.387 ms**, verify **53.303 ms**, restore **103.419 ms** (one loaded-host sample; not a guarantee) |
| Integrity/audit | DB integrity `ok`, FK check empty; 2-receipt audit hash chain verifies; sealed runtime manifest verifies; live dataDir byte/mode fingerprint unchanged |

A second full test-matrix run produced a 234 ms service recovery sample with the same row/byte counts — timings vary per run; the committed JSON holds one exact sample.

### 3.2 Baseline restoreDrill verdict at this base

Actual restore → adapter → `restoreDrill`:

- `verdict: blocked`, `ok:false`, **`blockers.length === 2`**, blocker counts **`{account_manifest_missing: 2}`** exactly.
- Checks: `isolation`, `backup`, `restore`, `space`, `schema`, `data`, `files`, `audit`, `runtime`, `exclusions`, `measured` all **ok**; `security` **not ok** solely because account evidence is absent.
- `targetAfter.runtime` equals the sealed manifest collections; `checks.runtime.ok === true`, `allInactive === true`.
- `sourceBefore.account` and `targetAfter.account` are **undefined** — the adapter does not invent them.
- The **account model is absent at this base**: 67 migrations, head `0067_v66_schedules`, zero `shall_account_security_state` / `shall_account_revocation` / `shall_account_security_audit` tables, zero consent/revocation-epoch columns, and no epoch mention in the migration text. (w562 is a separate unmerged branch at this base; nothing from it is assumed here.)

## 4. Negative archive / security controls

Each case was exercised through both `verifyFullDatabaseBackup` and `restoreFullDatabaseBackup` into its own brand-new target. Every case threw the same code from verify and restore, left the target **absent**, left the live dataDir byte/mode fingerprint unchanged and left the original archive sha unchanged.

| Case | Code |
|---|---|
| wrong passphrase | `ERR_BACKUP_AUTH_FAILED` |
| tampered last byte (GCM tag) | `ERR_BACKUP_AUTH_FAILED` |
| truncated archive (half file) | `ERR_BACKUP_TRUNCATED` |
| empty archive file | `ERR_BACKUP_MALFORMED` |
| garbage bytes | `ERR_BACKUP_MALFORMED` |
| valid envelope but missing `restore-meta/database.sqlite` | `ERR_RESTORE_ARCHIVE_NOT_FULL_DATABASE` |
| valid envelope but missing `restore-meta/manifest.json` | `ERR_RESTORE_ARCHIVE_NOT_FULL_DATABASE` |
| re-encrypted archive with truncated DB payload | `ERR_RESTORE_ARCHIVE_META_MISMATCH` |
| re-encrypted archive with corrupt meta JSON | `ERR_RESTORE_ARCHIVE_META_MISMATCH` |
| `currentSecurity.access` epoch ahead of backup | `ERR_RESTORE_SECURITY_EPOCH_STALE` |
| `currentSecurity.revoked` has an id unknown to the backup | `ERR_RESTORE_SECURITY_EPOCH_STALE` |

**Rollback/cleanup:** after the failures, a wrong-key call to a fresh `retry-target` left it absent; the correct archive then restored successfully into that same path (service recovery 83 ms), and a second restore into the now-existing target refused with `ERR_RESTORE_TARGET_EXISTS` while its fingerprint stayed unchanged. The original archive remained the only file in `archives/`.

## 5. Interrupted / partial migration through the existing seam

`restoreFullDatabaseBackup({ migrations })` is a real, synchronous seam (default is the canonical shall-store runner). Synthetic callbacks exercised it:

| Case | Code | Target after |
|---|---|---|
| callback creates probe table/row and inserts `9999_w563_interrupted` into `schema_migrations`, then throws | `ERR_RESTORE_MIGRATION_FAILED` | removed |
| callback creates a probe table and returns `['9999_w563_claimed_but_not_recorded']` (post-migration schema list differs) | `ERR_RESTORE_SCHEMA_MISMATCH` | removed |

Clean retry with the canonical runner into the **same target path** removed by the first failure succeeded (`up_to_date`, 67 migrations, probe table absent, **75 ms** service recovery). Live dataDir and archive sha were unchanged by every failure.

**Observed seam limit (W563-G6):** a callback that adds a table but records no `schema_migrations` row and returns `[]` is accepted, because the migration list is unchanged and added tables are allowed. That is a trusted-callback limitation, not a claim the canonical runner is wrong. An integrator must pass the canonical runner (or record every applied migration). Cleanup is "remove the brand-new target directory" (best effort `rmSync` in the catch), not an in-place transactional rollback; there is no staging/promotion. A failure could leave a partial target only if that best-effort removal itself failed — not simulated here.

## 6. Revoked grants / credentials and silent job restart checks

**Explicitly excluded state is gone after restore (verified from the restored DB, not just the report):**

- All **14** `EXCLUDED_TABLE_ROWS` exist with **0 rows**. This includes 12 account/identity/session tables plus `shall_resource_shares` and `shall_resource_share_audit`.
- Fixture included revoked and active sessions, an account session with `revoked_at`, account identities, owner proofs, migration claims/audit, and a revoked resource share + audit. Their marker strings are absent from restored DB bytes, restored tree, archive bytes/manifest and created manifest.
- Secret-named profile files are absent (4 excluded paths; symlink skipped).

**Retained authorization/credential material was NOT universally removed — finding W563-G4:**

| Retained after restore | Observed state |
|---|---|
| `permission_grants.id='pg_revoked'` (full_admin, future expiry) | row restored; `revoked_at` + revoked_reason preserved → still revoked |
| `permission_grants.id='pg_active'` (full_admin, future expiry) | row restored active (`revoked_at IS NULL`) |
| `spending_authorizations.id='sp_revoked'` | row restored; `revoked_at` preserved |
| `compute_nodes.id='cn1'` (`status='revoked'`) | row restored with its `worker_token_hash` credential hash intact |

So "revoked flags survive" for retained rows, but the service has no general credential scrub and no current-revocation filtering for these tables. The `currentSecurity` gate covers only the shall-backup `{access,device,publication}` domains — not account consent or permission-grant revocations. The explicit excluded-table policy is strong for account/session/share rows; it is not a universal "never restores credentials/revoked grants" guarantee.

**Runtime/job sealing is evidence-only — findings W563-G1 / G5:**

- Sealed runtime manifest counts: `{schedules:1, devices:3, approvals:1, inFlightWrites:0}`. Manifest copies mark schedule `sch1` `state:'pending_reconciliation', active:false, enabled:false, nextRunAt:null`; devices `d1`/`drev` `state:'revoked'`, `d2` `pending_reconciliation`, all `active:false, trusted:false`; approval `ap1` `effective:false`.
- The **restored DB rows are unchanged**: `schedules.state='active'`, `schedule_occurrences.status='queued'`, `schedule_runs.status='queued'` for `run1`, `devices` still `d1:'online', d2:'pending_enrollment', drev:'revoked'`, approval still `pending`. No runtime row was rewritten.
- `schedule_runs` / `schedule_occurrences` are **not** in the manifest collections; `inFlightWrites` is `[]` (service's declared derivation: no persisted in-flight-write table). A future executor must ignore/reconcile these durable queued rows before any runtime start.
- The service/adapter import no `child_process`/`worker_threads`/spawn/execFile/fork; active Node resource list before/after was identical (no `ChildProcess`). No scheduler or job process was started by the call. With no runtime wiring at this base, nothing can consume the restored DB.
- This confirms the documented w398 limit: sealing is evidence only and does not pause or rewrite restored rows. It is **not** a claim that a future wired runtime is safe without honouring the sealed manifest.

## 7. Wrong account identity

There is **no account identity input** on the restore service. The archive is deliberately account-free: re-encrypting the otherwise-valid archive with only `accountId:'acc_w563_wrong_account'` changed gets `ERR_RESTORE_ARCHIVE_META_MISMATCH` from both verify and restore; target absent, baseline unchanged.

Caller-supplied account manifests (explicit `acknowledgeProductModelAbsent:true`, provenance `evidenceSource:'caller-supplied', productModel:'absent'`) are **contract-only**, never used by the default flow:

- matched pair makes the evaluator contract pass — **not product evidence, not an R02/restoreDrill pass**; the default real-evidence baseline remains blocked 2;
- target `accountId` differs → blocked with `restoreDrill/account_mismatch` (`checks.security.diff.accountChanged:true`);
- target drops the source revocation → blocked with `restoreDrill/revocation_lost`;
- target `revocationEpoch` regresses → blocked with `restoreDrill/revocation_epoch_regressed`;
- swapped/side-manifest → `account_manifest_side_mismatch` + `account_manifest_binding_mismatch`; helper returns the original input unchanged, evaluator stays blocked 2.

After all controls the final real baseline is still `blocked` with exactly `{account_manifest_missing:2}`.

## 8. Exact wiring / runtime / API / UI gaps at base

- **93** source `.js` files under `apps/local-runtime/src` scanned (excluding the two modules); **0 files reference** `isolatedRestoreService` or `restoreEvidenceAdapter`.
- `app.js`, `server.js`, `index.js`, `v3-client.js`: **no import** of either module → **no HTTP route, no UI handler, no app integration**. Existing app restore routes are unrelated legacy/V7 backup routes and were not exercised.
- No source export/index wiring; the only importers are tests. Runtime boot, scheduler/executor wiring and API/UI verification remain unbuilt at this base.
- No scheduler/process code path exists in the service (static scan + unchanged active resources); its synchronous call spawns nothing.

## 9. Findings

| ID | Severity | Finding |
|---|---|---|
| **W563-G1** | high | Runtime sealing is **evidence-only**: restored DB still has active schedule, queued runs/occurrences and original device states; manifest marks copies inactive but no row is rewritten. No process starts (and no runtime wiring at base). |
| **W563-G2** | high | Product account consent/revocation epoch model absent at base (67 migrations): baseline `restoreDrill` blocked with exactly **2 `account_manifest_missing`**; archive must be account-free; no service account-identity check. |
| **W563-G3** | medium | Additive service/adapter **unwired**: 0 imports in app/server/index/v3-client, no route/UI. |
| **W563-G4** | medium | Credential/revocation scope is not universal: explicit 14 account/session/share tables are emptied, but `compute_nodes.worker_token_hash` and retained `permission_grants` / `spending_authorizations` rows (revoked and active) restore. Revoked flags survive; no general credential scrub/current-grant revocation gate. |
| **W563-G5** | medium | Durable job rows (`schedule_runs`, `schedule_occurrences` queued) are not sealed or represented in runtime collections; only schedules/devices/approvals are listed and `inFlightWrites` is `[]`. |
| **W563-G6** | low | Custom `migrations` callback that adds a table without recording `schema_migrations` is accepted (unchanged migration list + added tables allowed). Integrator must use the canonical runner or record every applied migration. |

## 10. Verification (this worktree)

| Command | Result |
|---|---|
| `SHALL_V10_R02_DISPOSABLE_REHEARSAL_EVIDENCE=reports/evidence/v10-r02-disposable-restore-rehearsal-2026-12-23.json node --test --test-reporter=spec apps/local-runtime/test/v10-r02-disposable-restore-rehearsal.test.js` | **4 tests · 4 pass · 0 fail**; recorded evidence written |
| Targeted keychain-free matrix (new test + `v10-r02-isolated-restore`, `v10-r02-runtime-manifest-proof`, `v10-r02-restore-evidence-contract`, `v10-r02-account-manifest-proof`, `v10-r02-authoritative-restore-verifier`, `v10-r02-restore-drill-real-receipts`, `v10-r02-runtime-manifest-validation`, `packages/shall-product/test/restoreDrill.test.js`) | **64 tests · 62 pass · 0 fail · 2 skipped** (~5.29 s); skipped are the two opt-in gates (`SHALL_V10_R02_RESTORE_DRILL_RECEIPTS`, `SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION` not set) |
| `node scripts/secret-scan.mjs` | **passed: 2093 tracked text files, 0 findings** (current tree only) |
| `git diff --cached --check` / scoped stat | clean; **3 NEW files, 2,001 insertions**, no source edits |

**Not run (deliberate keychain stop):** full `npm test`, any Keychain/SecureStore/credentials test, and the app-importing opt-in `v10-r02-backup-restore-runtime` drill. No assertion is made about them.

## 11. Limits / not claimed

- Synthetic temp SQLite/dataDir, synthetic rows/files/modes/epochs; no owner/real data, network, account or secret. One host, one clock sample; timings are not performance guarantees.
- The additive path is **not wired**; no runtime boot, process, HTTP route, UI, packaged app or host restart was tested. The restore service is synchronous and target must be brand-new outside liveDataDir.
- `restoreDrill` remains an evidence evaluator; it cannot authenticate receipts. The runtime seal and receipt chain are unkeyed SHA-256 consistency checks. The caller-supplied account-manifest contract pass in §7 is **not** product evidence.
- The data-loss figures include intentional policy exclusions and mark schema_migrations separately; "unintended loss 0" refers to the verified retained-table snapshot at restore time.
- Cleanup is best effort removal of the target directory after a failure (not transactional in-place rollback); rollback only removes what the call created. The service rejects existing targets.
- The migration seam test uses synthetic callbacks; only the canonical runner's normal behavior is product evidence. The silent-add observation is a seam limitation to address at integration.
- Previous w350/w367/w398 findings about unwired path, no account model and evidence-only sealing are confirmed, not fixed here. No R02/C4 qualification, no restoreDrill pass, no release GO.
