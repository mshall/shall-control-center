# V10 R02 — SW-563 disposable isolated-restore rehearsal (post-0069 reconciliation)

> **SUPERSEDED (partial) by SW-574:** the "still true" W563-G1/G4/G5 observations and the clean
> part of W563-G6 below describe the pre-w574 base. `w574` now physically hardens the restored
> target rows in a transaction before sealing, scrubs credentials/revokes grants, adds sealed
> `runtime.durableJobs` collections, and rejects migration-added tables not recorded in
> `schema_migrations`. See `v10-r02-isolated-restore-hardening.md`. This page remains the
> historical w563 rehearsal record (remaining wiring/account-model gaps unchanged).

> **Status:** `VALIDATION_ONLY` · `FIXTURE_TESTED` — independent synthetic rehearsal of the existing additive restore service/adapter, **reconciled after w562 merged** (migration `0069_v10_account_security`). **No source edits.** Clean restore with a **genuine granted account-security ledger passes `restoreDrill` with 0 blockers** (`provenance product-db/present`, account `{accountId:'acc_u1', consentEpoch:1, revocationEpoch:0, revoked:[]}`). A separate **no-ledger fixture remains blocked with exactly 2 `account_manifest_missing`** blockers (no inference, no zero-fill). The service/adapter remain **not runtime-wired**. Not a release qualification.

**Task:** `SW-563/R02/P0`
**Branch:** `swarm/v10-r02-disposable-restore-rehearsal`
**Post-w562 base:** `7bf4938ede403b05b587304f4625edf012001c89` (our earlier rehearsal `31b15e34` merged as `1f529557`; w562 `946850c8` merged as `96b55eb7`)
**Original base:** `d1a4d5c3d9efb6e1134d1c856c86f0efb498931a` · **Worktree:** `.worktrees/worker-563-r02-restore-rehearsal`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · synthetic temp dirs only
**Recorded evidence:** `reports/evidence/v10-r02-disposable-restore-rehearsal-2026-12-23.json` (regenerated `2026-12-23T11:26:23.445Z`)

## 1. Scope — same three audit files, updated in follow-up only

| File | Change in this follow-up |
|---|---|
| `apps/local-runtime/test/v10-r02-disposable-restore-rehearsal.test.js` | Updated to post-0069 schema; added a genuine-ledger clean-pass test and account-scope/consent/revocation gate test; legacy no-ledger case kept separately; metrics/time/data-loss and negative archive controls preserved |
| `docs/implementation/workstreams/v10-r02-disposable-restore-rehearsal.md` | This updated handoff |
| `reports/evidence/v10-r02-disposable-restore-rehearsal-2026-12-23.json` | Regenerated evidence with both legacy-blocked-2 and genuine-pass results |

No source, existing test, fixture, route, migration, dependency or package manifest was changed. No Keychain/SecureStore code is imported or exercised; full `npm test` was deliberately not run. The branch was fast-forwarded onto integrated main (only to pick up w562's migration 0069/service changes), then only these files were edited.

## 2. Reproduce

```bash
# default run (5 tests; no evidence file write):
node --test --test-reporter=spec apps/local-runtime/test/v10-r02-disposable-restore-rehearsal.test.js

# regenerate the recorded evidence:
SHALL_V10_R02_DISPOSABLE_REHEARSAL_EVIDENCE=reports/evidence/v10-r02-disposable-restore-rehearsal-2026-12-23.json \
  node --test --test-reporter=spec apps/local-runtime/test/v10-r02-disposable-restore-rehearsal.test.js
```

`SHALL_V10_R02_DISPOSABLE_REHEARSAL_EVIDENCE=1` selects the tracked default evidence path. Without the env var the test never writes a tracked file.

## 3. Post-0069 schema and the two separate fixture outcomes

`migrate(db)` now applies **68 migrations**, head **`0069_v10_account_security`**, and the restored data table count is **171** (168 prior tables + the 3 account-security ledger tables). The 3 tables are present (`shall_account_security_state`, `shall_account_revocation`, `shall_account_security_audit`); all 6 epoch columns exist in the state/audit tables; the migration text contains the account epoch model. This replaces the old 67-migration / 168-table / account-model-absent expectations from the original rehearsal.

### 3.1 Legacy no-ledger fixture at post-0069 schema — still blocked exactly 2

This fixture seeds account rows after migration (so 0069's backfill has no rows to touch) and inserts **zero** account-security state/audit/revocation rows. It is the "no ledger rows" legacy/account-free path, now with the new schema present:

- Verified snapshot: 68 migrations; 168→**171** tables; ledger row counts `state=0, revocation=0, audit=0`.
- Restore succeeds: **41 source rows / 9,649 B → 23 restored rows / 5,418 B**; intentional loss **18 rows / 4,231 B**; **unintended loss 0 rows / 0 B**; 14 excluded tables emptied; 8 profile files / 252 B; 4 secret paths excluded; 1 skipped symlink.
- Service recovery **80 ms**; harness create 162.953 ms / verify 36.720 ms / restore 92.861 ms (one sample).
- `restoreDrill` **blocked**, `blockers.length===2`, counts exactly **`{account_manifest_missing:2}`**; runtime/other checks ok, security check not ok. `sourceBefore.account`/`targetAfter.account` remain undefined; no account evidence is fabricated. **No regression of the legacy contract.**

### 3.2 Genuine granted account ledger — restoreDrill pass, 0 blockers

Same synthetic fixture plus explicit product-ledger transition calls: `ensureAccountSecurityState(acc_u1)` then `grantAccountConsent(acc_u1, owner:u1)` at `2026-12-23T00:10:00Z`; the ledger carries one state row and one consent audit row, zero revocations. No caller-supplied helper is used.

| Measure | Recorded value |
|---|---|
| Archive | **3,436,607 B**; backupId `full_1798016400000_40bf44bc-2023-4d00-a84f-c9a3c1cb301a`; sha256 `9f89913bd39ab9a23d42c35c0bb3a001ef27aa2b51d535edba7ce5b6e5fbf867` |
| Schema | **68 → 68** `up_to_date`, `applied:[]`; snapshot 171 tables |
| Data (source → restored) | **43 rows / 10,192 B → 25 rows / 5,961 B**; intentional exclusions **18 rows / 4,231 B**; **unintended 0 / 0**; digest matched |
| Ledger retained | `shall_account_security_state=1`, `shall_account_security_audit=1`, `shall_account_revocation=0`; **`shall_accounts=0`**, **`shall_account_sessions=0`**; all 14 excluded tables empty |
| Profile files | 8 restored / 252 B; 4 excluded secret paths; 1 skipped symlink |
| Recovery time | **96 ms** service `performance.now`; harness wall create 124.385 ms / verify 40.726 ms / restore 107.993 ms (single sample) |
| Account evidence | schema `shall.isolated-full-restore.account-evidence.v1`; provenance **`{evidenceSource:'product-db', productModel:'present'}`**; both manifests are v2 `shall.isolated-full-restore.account-manifest.v2`; account **`{accountId:'acc_u1', consentEpoch:1, revocationEpoch:0, revoked:[]}`** on source and target; ledger digests equal |
| Verification | `verifyRestoreAccountEvidence({targetDir})` ok; `verifyRestoreAuditChain` ok; `verifyRestoreRuntimeManifest` ok; `verifyServiceAccountEvidence(...)` ok |
| restoreDrill | **`verdict:'pass'`, `ok:true`, `blockers:[]`**, all checks ok (incl. `security.ok=true`, `runtime.ok=true`), `diff.identical=true` |

Both clean fixtures preserve the measured metrics/time/data-loss assertions; the only differences are the genuine ledger rows/bytes (source 41→43 rows, restored 23→25 rows) and the account evidence. Evidence JSON carries both scenarios separately: `legacyNoLedgerRestoreBlocked2` and `genuineLedgerRestorePass`.

## 4. Negative archive / security controls (unchanged, still green post-0069)

Each case was exercised through both `verifyFullDatabaseBackup` and `restoreFullDatabaseBackup` into its own brand-new target. Every case threw the same code from verify and restore, left the target **absent**, left the live dataDir fingerprint unchanged and left the original archive sha unchanged.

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

Rollback/cleanup is unchanged: after failures the retry path was left absent; the correct archive then restored successfully, and a second restore into the existing target refused with `ERR_RESTORE_TARGET_EXISTS` while its fingerprint stayed unchanged. Original archive stayed the only file in `archives/`.

## 5. Interrupted / partial migration through the existing seam (still green post-0069)

| Case | Code | Target after |
|---|---|---|
| callback creates probe table/row and inserts `9999_w563_interrupted` into `schema_migrations`, then throws | `ERR_RESTORE_MIGRATION_FAILED` | removed |
| callback creates a probe table and returns `['9999_w563_claimed_but_not_recorded']` (post-migration schema list differs) | `ERR_RESTORE_SCHEMA_MISMATCH` | removed |

Clean retry with the canonical runner into the **same target path** succeeds (now **68** migrations, probe absent). Live dataDir and archive unchanged. **W563-G6** remains: a custom callback that adds a table but records no `schema_migrations` row and returns `[]` is accepted (unchanged migration list + added tables allowed); use the canonical runner / record every applied migration. Cleanup is best-effort removal of the brand-new target, not transactional in-place rollback.

## 6. Post-0069 account identity / consent / revocation gates

Tested with genuine 0069 ledger rows (not the v1 caller-supplied helper). Every refusal is pre-target, leaves the target absent, and was run through the real service:

| Scenario | Result |
|---|---|
| single-account granted ledger (`acc_u1`), restore asks `accountId:'acc_u2'` (wrong account scope) | `ERR_RESTORE_ACCOUNT_SECURITY_SCOPE_MISMATCH` |
| multi-account granted ledger (`acc_u1` + `acc_u2`), no explicit `accountId` | `ERR_RESTORE_ACCOUNT_SECURITY_SCOPE_REQUIRED` |
| same multi-account fixture, explicit `accountId:'acc_u2'` | restore ok; report account evidence accountId `acc_u2`, source account `{accountId:'acc_u2', consentEpoch:1, revocationEpoch:0, revoked:[]}`; `verifyRestoreAccountEvidence` ok |
| `consent_state='not_recorded'` | `ERR_RESTORE_ACCOUNT_SECURITY_CONSENT_REQUIRED` |
| `consent_state='withdrawn'` | `ERR_RESTORE_ACCOUNT_SECURITY_CONSENT_REQUIRED` |
| lifecycle `revoked` at backup | `ERR_RESTORE_ACCOUNT_SECURITY_REVOKED` |
| source revoked after backup | `ERR_RESTORE_ACCOUNT_SECURITY_REVOKED` |
| source consent epoch advanced after backup (withdraw + regrant) | `ERR_RESTORE_ACCOUNT_SECURITY_EPOCH_REGRESSED` |
| live source ledger damaged after backup (audit row deleted) | `ERR_RESTORE_ACCOUNT_SECURITY_LEDGER_INVALID` |
| envelope `accountId` added by re-encryption (archive otherwise valid) | `ERR_RESTORE_ARCHIVE_META_MISMATCH` from verify and restore; target absent |

The envelope remains account-free; **genuine account identity comes from the product-db ledger evidence**. W562's account model is present and independently exercised here; `W563-G2` (account model absent, blocked 2) is **SUPERSEDED by w562**.

**Remaining w562 gaps (W563-G7):** the account model is not runtime/API/UI wired (see §8); multi-account restore requires an explicit `accountId`; `grantAccountConsent`/`withdrawAccountConsent`/`revokeAccount` are API-only with a required caller-supplied actor and no owner UI/authenticated route; consent is the minimal backup/restore-processing definition (owner-facing copy pending w567); suspension/reinstatement has no audit transition; `restoreDrill.js` is unchanged and seals remain unkeyed SHA-256 consistency checks; W350-R02-RESIDUAL / independent acceptance remains open.

## 7. Revoked grants / credentials and silent job restart checks (unchanged findings)

**Explicitly excluded state is gone after restore (verified from restored DB):** all **14** `EXCLUDED_TABLE_ROWS` have **0 rows** (12 account/identity/session tables plus `shall_resource_shares` + audit). Revoked/active sessions, account identities/sessions, owner proofs, migration claims/audit and a revoked share were seeded; their marker strings are absent from restored DB bytes, restored tree, archive bytes/manifest. Secret-named profile files absent; symlink skipped. The 0069 ledger is retained as non-credential tombstone evidence (state+audit rows) while `shall_accounts` and `shall_account_sessions` stay zero.

**Retained authorization/credential material (W563-G4, still true after w562):**

| Retained after restore | Observed |
|---|---|
| `permission_grants.pg_revoked` (full_admin) | restored, `revoked_at` + reason preserved → still revoked |
| `permission_grants.pg_active` (full_admin, future expiry) | restored active (`revoked_at IS NULL`) |
| `spending_authorizations.sp_revoked` | restored, `revoked_at` preserved |
| `compute_nodes.cn1` (`status='revoked'`) | restored with `worker_token_hash` credential hash intact |

The explicit excluded-table policy is strong for account/session/share rows, and w562 now adds the account consent/revocation ledger gate, but there is no general credential scrub or current-revocation filtering for `permission_grants`, `spending_authorizations`, or `compute_nodes.worker_token_hash`. Revoked account lifecycle is refused before target; revoked flags on retained rows survive.

**Runtime/job sealing is evidence-only (W563-G1/G5, still true):**

- Sealed manifest counts `{schedules:1, devices:3, approvals:1, inFlightWrites:0}`; manifest copies mark schedule `sch1` pending_reconciliation/inactive/disabled/nextRunAt null; devices d1/drev revoked, d2 pending_reconciliation, all inactive/untrusted; approval ap1 ineffective.
- The restored DB rows are unchanged: `schedules.state='active'`, `schedule_runs.status='queued'`, `schedule_occurrences.status='queued'`, `devices` still d1 online / d2 pending_enrollment / drev revoked, approval pending. No runtime row is rewritten. `schedule_runs`/`schedule_occurrences` are not in manifest collections; `inFlightWrites` is `[]`.
- Service/adapter import no `child_process`/`worker_threads`/spawn/execFile/fork; active Node resource list before/after unchanged (no `ChildProcess`); no scheduler/job process started by the call. Any future runtime must honour the manifest and reconcile/ignore queued rows before activating anything.

## 8. Exact wiring / runtime / API / UI gaps at this base

- **96** source `.js` files under `apps/local-runtime/src` scanned (excluding the two modules); **0 files reference** `isolatedRestoreService` or `restoreEvidenceAdapter`.
- `app.js`, `server.js`, `index.js`, `v3-client.js`: no import of either module → **no HTTP route, no UI handler, no app integration**. w562 also added only `accountSecurity.js` API/transitions; no app/UI wiring for grant/withdraw/revoke. Existing app restore routes are unrelated legacy/V7 routes and were not exercised.
- No index/export wiring; the only importers are tests. Runtime boot, scheduler/executor wiring and API/UI verification remain unbuilt.
- No scheduler/process code path exists in the service; synchronous call spawns nothing.

## 9. Findings

| ID | Severity | Finding |
|---|---|---|
| **W563-G1** | high | Runtime sealing is **evidence-only**: restored DB still has active schedules, queued schedule runs/occurrences and original device states; manifest marks copies inactive but no row is rewritten. No process starts (and no runtime wiring). |
| **W563-G2** | info · **SUPERSEDED by w562** | Account consent/revocation epoch model was absent at `d1a4d5c3` (67 migrations) and real restore was blocked 2. Now present via `0069` and `accountSecurity.js`: genuine granted ledger fixture **passes restoreDrill with 0 blockers** (`product-db/present`); no-ledger fixture still blocked 2. Remaining w562 gaps in G7. |
| **W563-G3** | medium | Additive isolated-restore service/adapter **unwired**: 0 imports in app/server/index/v3-client, no route/UI; w562's account transition APIs also have no owner UI/route. |
| **W563-G4** | medium | Credential/revocation scope is not universal: 14 explicit account/session/share tables emptied though `compute_nodes.worker_token_hash` and retained `permission_grants` / `spending_authorizations` rows (revoked and active) restore. Revoked flags survive; no general credential scrub/current-grant revocation gate. |
| **W563-G5** | medium | Durable job rows (`schedule_runs`, `schedule_occurrences` queued) are not sealed or represented; runtime collections only list schedules/devices/approvals and `inFlightWrites=[]`. |
| **W563-G6** | low | Custom `migrations` callback that adds a table without recording `schema_migrations` is accepted (unchanged migration list + added tables allowed); integrator must use canonical runner / record applied migrations. |
| **W563-G7** | medium | Remaining w562 account-model limits: no runtime/route/UI wiring; multi-account requires explicit `accountId`; transition APIs require caller-supplied actor and no authenticated owner UI; consent semantics minimal pending w567; no suspension/reinstatement audit transitions; evaluator unchanged; unkeyed SHA-256 seals; independent acceptance/W350-R02-RESIDUAL open. |

## 10. Verification (this worktree, post-0069)

| Command | Result |
|---|---|
| `SHALL_V10_R02_DISPOSABLE_REHEARSAL_EVIDENCE=reports/evidence/v10-r02-disposable-restore-rehearsal-2026-12-23.json node --test --test-reporter=spec apps/local-runtime/test/v10-r02-disposable-restore-rehearsal.test.js` | **5 tests · 5 pass · 0 fail** (~5.57 s); evidence written |
| Targeted keychain-free matrix (new test + `v10-r02-account-security-model`, `v10-r02-isolated-restore`, `v10-r02-runtime-manifest-proof`, `v10-r02-restore-evidence-contract`, `v10-r02-account-manifest-proof`, `v10-r02-authoritative-restore-verifier`, `v10-r02-restore-drill-real-receipts`, `v10-r02-runtime-manifest-validation`, `packages/shall-product/test/restoreDrill.test.js`) | **70 tests · 68 pass · 0 fail · 2 skipped** (~8.29 s); skips are the two existing opt-in gates (env not set) |
| `node scripts/secret-scan.mjs` | **passed: 2125 tracked text files, 0 findings** (current tree only) |
| `git diff --cached --check` / scoped stat | clean; **3 modified audit files, +811 / −367**, no source edits |

**Not run (deliberate keychain stop):** full `npm test`, any Keychain/SecureStore/credentials test, and the app-importing opt-in `v10-r02-backup-restore-runtime` drill. No assertion is made about them.

## 11. Limits / not claimed

- Synthetic temp SQLite/dataDir, synthetic rows/files/modes/epochs; no owner/real data, network, account or secret. One host, one clock sample; timings are not guarantees.
- The additive path is **not wired**; no runtime boot, process, HTTP route, UI, packaged app or host restart was tested. Restore service is synchronous; target must be brand-new outside liveDataDir.
- `restoreDrill` is an evidence evaluator; it cannot authenticate receipts. Runtime seal and receipt chain are unkeyed SHA-256 consistency checks. The account evidence seal is also unkeyed; its protection comes from the authoritative source+target DB row re-derivation (`verifyRestoreAccountEvidence`) — a fully consistent rewrite of DB+report+receipts is not detectable by hashes.
- 0069 account-model positive result is only for a **granted** ledger with active lifecycle; no-ledger legacy deliberately stays blocked 2. The genuine model does not close w562's remaining wiring/UI/owner-decision gaps.
- Data-loss figures include intentional policy exclusions; "unintended loss 0" refers to the verified retained-table snapshot at restore time. The account-security ledger rows are retained intentionally (they are non-credential tombstones), not loss.
- Cleanup is best-effort removal of the target directory after a failure (not transactional in-place rollback). Custom migration callbacks are trusted; use the canonical runner.
- Previous w350/w367/w398 findings about unwired path and evidence-only sealing remain; w562 supersedes only the account-model-absent finding. No R02/C4 qualification, no release GO.
