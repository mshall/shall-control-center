# V10 R02 — independent current-candidate recovery proof (R02-RECOVERY-PROOF)

> **Status:** `VERIFIED_TEST` (independent, targeted, keychain-free) for the recovery claims
> re-checked on candidate `11f90ecb`. **4 new tests / 4 pass / 0 fail.** Local commit only; **no
> R02/C4 qualification, no acceptance, no release GO.** **W581-F2 remains OPEN** (the unkeyed
> SHA-256 boundary is explicitly reproduced below); **W581-F4 remains OPEN as a whole** (only its
> `preview_sessions` slice is fixed). No product source, existing test, ledger, CP, R01 or Help
> file was edited.

**Task:** `R02-RECOVERY-PROOF` · **Worker:** `w670-r02-recovery-proof`
**Branch:** `swarm/r02-recovery-proof` · **Candidate (HEAD, unchanged base):**
`11f90ecbcee6b10e9b398b0608d044b86f965766` (local-first candidate with W581-F3 value scan,
W581-F4 preview hardening + independent audit)
**Worktree:** `.worktrees/worker-670-r02-recovery-proof` · **As of:** 2026-12-24 (Asia/Dubai)
**Audit follow-up:** independent audit `w676` on `7374f4d1` = `PASS_WITH_FINDINGS` (Low/Info
only). This revision applies its corrections in a follow-up commit on the same branch
(`W676-F1` silent-add seam wording/test, `W676-F2` report-only rewrite boundary, `W676-F3`
evidence JSON secret-scan/diff-check fields, `W676-F4` receipt `manifestSealDigest` mirror).
The candidate base is unchanged; only this worker's new test/doc/evidence are edited.
**Scope guard:** local-only; no push/PR/merge/fetch/remote/gh writes; no Keychain/SecureStore,
credentials, live devices, network, deploy or spend; synthetic temp SQLite profiles only; no full
`npm test`.

## 1. Verdict in one page

The new independent test file drives the **public** restore helpers on synthetic temp SQLite
stores built from the current migration chain. It re-verifies the recovery claims the owner
requires and marks exactly what is still not proven:

| Required claim | New independent result | Evidence label |
|---|---|---|
| Authenticated restore; encrypted archive; wrong passphrase refused; no plaintext leak | **PASS** — AES-256-GCM envelope `SHALLENC1`; archive bytes contain no `SQLite format 3` header and none of 3 plaintext sentinels or the passphrase; wrong passphrase / last-byte tamper / truncation all throw typed `ERR_BACKUP_*` with **no target**; correct passphrase restores; live source + archive unchanged; report/receipts contain no passphrase | `VERIFIED_TEST` |
| W581-F2 metadata integrity boundary | **PASS (boundary reproduced; still OPEN, not fixed)** — unlinked report/receipt edits, stale manifest seal, re-sealed facts vs DB, and post-seal DB changes are caught (`ERR_RESTORE_AUDIT_TAMPERED` / `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED`). A **fully consistent rewrite of DB facts + manifest summary + SHA-256 seal + report bytes + receipt hash chain is accepted** by `verifyRestoreRuntimeManifest`, `verifyRestoreAuditChain` and `verifyRestoreAccountEvidence`. Also a **report-only `dataComparison.dataLoss` rewrite** (records unintended loss with no DB change), once re-linked into the report/receipt chain, **passes `verifyRestoreRuntimeManifest` + `evaluateServiceRestoreEvidence` (verdict pass, 0 blockers)** | `VERIFIED_TEST` (open limit) |
| Legacy/missing-account rejection | **PASS** — current-schema account-free archive restores, `accountEvidence=null`, restoreDrill **blocked with exactly 2 `account_manifest_missing` blockers** (2 total blockers, 0 others); genuine product-db account ledger restores, `verifyRestoreAccountEvidence` ok, restoreDrill **pass / 0 blockers** | `VERIFIED_TEST` |
| Wrong key / tamper (report, manifest, audit) | **PASS (unlinked tamper)** — wrong key / tamper / truncation refused with zero target; unlinked report claim tamper and receipt tamper -> `ERR_RESTORE_AUDIT_TAMPERED`; manifest tamper -> `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED` (re-linked report-only claim rewrite is the open boundary above) | `VERIFIED_TEST` |
| Revocation / cross-user / cross-workspace denial | **PASS** — post-backup revoked account refused (`ERR_RESTORE_ACCOUNT_SECURITY_REVOKED`, no target); wrong `accountId` scope refused (`ERR_RESTORE_ACCOUNT_SECURITY_SCOPE_MISMATCH`, no target); on the **restored DB** real `PrincipalAuthorizationService` denies A->B and B->A workspace/project reads and execution targets with `authz/not-found` (404) while own scope is allowed | `VERIFIED_TEST` |
| Interrupted migration / rollback | **PASS** — a callback that writes a partial table + row + `schema_migrations` and throws -> `ERR_RESTORE_MIGRATION_FAILED`, target directory removed, live dir + archive unchanged; clean retry at the same path is ok/complete/up_to_date and the partial table is absent | `VERIFIED_TEST` |
| Duplicate / uncertain effects prevention | **PASS (bounded scope)** — restored outbox rows are `pending` with `needs_reconcile=1`, `next_attempt_at=NULL`, leases NULL; counts `entries=2, pending=2, inflight=0, leased=0, dispatchable=0`; a running prompt run is `cancelled`, `cancel_requested=1`, lease columns NULL, sealed record `pending_reconciliation/active:false/inFlight:false/replayable:false`; second restore into the existing target -> `ERR_RESTORE_TARGET_EXISTS` and target byte-identical; replay of a consumed single-use preview digest -> `409 restore/preview-required` and target byte-identical | `VERIFIED_TEST` |

**Not claimed:** R02/C4 qualified/accepted, W581-F2/F4 closed, production release, real-account
restore, Keychain/signing, network/device/backup transfer, or concurrency/race coverage.

## 2. Files added (only these; exclusive scope)

| Path | Purpose |
|---|---|
| `apps/local-runtime/test/v10-r02-recovery-proof-current.test.js` | **NEW** — 4 independent tests described below; builds its own fixtures; does not import/extend another worker test |
| `docs/implementation/workstreams/v10-r02-recovery-proof-2026-12-24.md` | **NEW** — this handoff |
| `reports/evidence/v10-r02-recovery-proof-2026-12-24.json` | **NEW (optional)** — machine-readable summary of results |

No product source, existing test, ledger, CP, R01, Help, dependency, migration or evidence payload
was edited.

## 3. What the new tests actually do

File header: `R02-RECOVERY-PROOF` 1/4 ... 4/4.

### 3.1 Test 1 — authenticated encrypted restore

- Fixture: current migration chain, profile files `brand.json` + `attachments/note.txt`, and DB
  project name seeded with distinct plaintext sentinels; `createFullDatabaseBackup` with injected
  `now`.
- Archive at rest: starts with `SHALLENC1`; **does not contain** `SQLite format 3\0`, the DB
  project-name sentinel, the profile sentinel or the passphrase; `outDir` contains only the
  `.shallenc` archive (no plaintext snapshot/DB).
- Wrong passphrase: `verifyFullDatabaseBackup` and `restoreFullDatabaseBackup` both throw
  `ERR_BACKUP_AUTH_FAILED`; target directory absent.
- Tamper: flipping the last archive byte throws `ERR_BACKUP_AUTH_FAILED` for verify and restore,
  no target. Truncating the archive throws a typed `ERR_BACKUP_*` for verify and restore, no
  target.
- Correct passphrase: `verifyFullDatabaseBackup.ok=true`; restore `ok=true`, `complete=true`;
  `dataLoss.status='measured'`, `intendedRows=0`/`intendedBytes=0` in this fixture,
  `unintendedRows=0`, `unintendedBytes=0`; `recoveryTime.status='measured'`; audit chain +
  runtime manifest ok; restored project/file content exact.
- Live source dir is byte-identical before/after all attempts; archive bytes unchanged; report +
  receipts do not contain the passphrase.
- **Observed sample (local temp, one run):** service `recoveryTime.elapsedMs = 154` ms for this
  fixture. This is a single local sample, **not** an RTO SLO or a performance claim.

### 3.2 Test 2 — W581-F2 unkeyed-SHA-256 boundary (exact)

All copies below are cloned from the same clean restored target (`ledger:true`, genuine account
ledger, clean restore verified: audit chain ok, runtime manifest ok, account evidence ok).

| Tamper / rewrite | Result |
|---|---|
| Raw report claim edit (`dataComparison.dataLoss.unintendedRows = 7`) without re-hashing | `verifyRestoreAuditChain` -> `ERR_RESTORE_AUDIT_TAMPERED`; `verifyRestoreRuntimeManifest` -> same |
| Receipt field edit (`receipts[1].dataLoss.rows += 1`) without re-hashing | `verifyRestoreAuditChain` -> `ERR_RESTORE_AUDIT_TAMPERED` |
| Report + receipt re-hashed so the **audit chain is internally consistent**, manifest `restoredState.rowCount += 1`, **seal not recomputed** | chain ok; `verifyRestoreRuntimeManifest` -> `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED` (digest mismatch) |
| Same but **seal recomputed** over the changed facts while the actual DB is unchanged | chain ok; `verifyRestoreRuntimeManifest` -> `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED` (re-derived facts disagree) |
| Restored DB row changed (`projects.name`) with report/manifest unchanged | `verifyRestoreRuntimeManifest` -> `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED` |
| **Fully consistent rewrite**: DB project name changed to a same-byte-length value; table summary (rows/bytes/SHA-256 per table, counts, tables digest) recomputed exactly from the DB; manifest facts + SHA-256 seal + report bytes + receipt artifact hash/bytes + receipt hash recomputed; `receipts[1].runtime.manifestSealDigest` mirror updated too (`W676-F4`) | `verifyRestoreAuditChain.ok=true`, `verifyRestoreRuntimeManifest.ok=true`, `verifyRestoreAccountEvidence.ok=true`; the rewritten DB value is what the sealed manifest now claims |
| **Report-only claim rewrite (`W676-F2`)**: `dataComparison.dataLoss.rows = intentionalRows + 7`, `unintendedRows = 7`; report hash in receipt + receipt hash re-linked; **DB untouched** | `verifyRestoreAuditChain.ok=true`; `verifyRestoreRuntimeManifest.ok=true`; `evaluateServiceRestoreEvidence` -> **verdict `pass`, 0 blockers** with no actual row loss; report fields outside the sealed runtime manifest are not re-derived |

Why these rows matter: the seals are **unkeyed** `sha256(canonicalJson(payload))` (runtime
manifest `seal.algorithm='sha256'`, receipt `receiptHash`, report SHA-256 in the receipt artifact,
account manifest v2 `seal`). They detect **accidental corruption and inconsistent/partial edits**
(and `verifyRestoreRuntimeManifest` re-derives the runtime-manifest facts from the target DB and
files). **It does not re-derive report-only fields outside that manifest** — e.g.
`dataComparison.dataLoss` can claim unintended loss with no DB change once the report hash and
receipt hash are re-linked (the `W676-F2` observation; test 2(g)). Therefore do **not** read the
previous wording as "a report edit must be paired with a matching DB change": the open
`W581-F2` boundary is **broader than the DB-consistent rewrite and includes report-only claim
rewrites**. They are **not a signature / host-authenticated evidence**: an attacker with write
access to the target directory can recompute every digest and re-link the chain. This is the
documented `W581-F2` open limit, not a new finding. No signed/keyed seal code exists in the
candidate. Note also that `receipts[1].runtime.manifestSealDigest` is a mirror field the
verifiers do not compare; the first revision (`7374f4d1`) left it stale after the consistent
rewrite, `W676-F4` noted this, and the test now shows the stale mirror still verifies then
updates it (and re-hashes the receipt) for a truly consistent rewrite.

#### Keyed authentication feasibility (assessment only; NOT implemented)

**Feasible without a new credential or Keychain — but only as an owner-passphrase keyed MAC, and
it requires product edits.**

- **Existing material:** the backup passphrase is already owner-supplied to
  `createFullDatabaseBackup` / `verifyFullDatabaseBackup` and is present in memory during
  `restoreFullDatabaseBackup`. `packages/shall-backup` already derives an AES-256-GCM key via
  scrypt (random salt in the archive) and authenticates the archive. No new passphrase, no
  Keychain/OS keystore, no asymmetric key is required for a symmetric MAC keyed by the **same**
  passphrase (re-entered by the owner when verifying).
- **Smallest design (proposal):**
  1. At restore, derive a **separate** MAC subkey from the passphrase with HKDF-SHA256
     (`domain separation` label e.g. `shall.restore-evidence.hmac.v1`, fresh per-evidence random
     salt). Do **not** reuse the AES-GCM key; never store/write the passphrase, derived key or a
     key-check value in the report, archive or logs.
  2. Store only a safe descriptor + salt + `HMAC-SHA256` tag in the recovery report/manifest:
     e.g. `sealKeyed: { scheme:'hmac-sha256', kdf:'hkdf-sha256', salt, info, tag }`, where the MAC
     covers the manifest's unsigned canonical payload digest **and** the archive sha256 / receipt
     tip (or a single root object that binds report + runtime manifest + account manifest).
  3. Add an optional verifier input (e.g. `verifyRestoreRuntimeManifest({targetDir, evidencePassphrase})`
     or a new `verifyRestoreEvidenceAuthenticity({targetDir, passphrase})`) that re-derives the
     key and compares the tag with `timingSafeEqual`. Callers **without** the passphrase keep the
     current unkeyed consistency-only result and must not label it "authenticated/signed".
  4. UI/route reuse: the owner already types the passphrase for preview/apply, so the immediate
     post-restore verification can reuse it in memory. Later verification must prompt the owner to
     re-enter the same backup passphrase; nothing is persisted.
- **Limits of that design:** symmetric MAC only proves possession of the passphrase; anyone who
  knows the passphrase can forge. If the passphrase is lost, the archive is already unrecoverable
  and keyed evidence cannot be verified. Unattended verification without re-entering the
  passphrase is not possible; that would need an OS-held key (Keychain) or a new signing key —
  both outside the current stop/no-new-credential steer.
- **Disposition:** does not need a new credential/Keychain and is cryptographically feasible;
  implementing it touches the service report schema, verifier API, wiring/readiness/audit path,
  docs and tests. **Not implemented here** (product source / existing tests are out of this
  worker's scope). `W581-F2` stays **OPEN**.

### 3.3 Test 3 — account evidence outcomes, revocation/scope, restored-DB authorization

- **Account-free (current-schema) archive:** restore succeeds (`complete=true`) and
  `accountEvidence` is `null` (no account evidence fabricated). `collectRestoreDrillManifest` +
  `evaluateServiceRestoreEvidence` -> `verdict='blocked'`, `ok=false`, **blockers.length = 2**,
  blocker counts `{"account_manifest_missing":2}` (no other code). `checks.security.ok=false`;
  `checks.runtime.ok=true`, `checks.data.ok=true`.
- **Genuine product-db ledger:** archive carries a real `shall_accounts` row + account security
  state + explicit granted consent (migration 0069); restore ok, `accountEvidence.accountId =
  acc_w670`, `verifyRestoreAccountEvidence.ok=true`; evaluation -> `verdict='pass'`, `ok=true`,
  **0 blockers**, `checks.security.ok=true`.
- **Post-backup revocation:** revoke the live source account after backup; restore ->
  `ERR_RESTORE_ACCOUNT_SECURITY_REVOKED`; target absent.
- **Wrong account scope:** request `accountId='acc_w670_other'` for an archive whose ledger scope
  is `acc_w670`; restore -> `ERR_RESTORE_ACCOUNT_SECURITY_SCOPE_MISMATCH`; target absent.
- **Restored-DB cross-user/cross-workspace denial:** a two-tenant fixture (A and B each with
  org/workspace/user/project) is restored; after restore, account/session tables are empty as
  designed. Fresh local accounts/sessions are created **in the restored DB** through the real
  `AccountMigrationService.ensureAccountForUser` / `createSession`, then real
  `PrincipalAuthorizationService` checks run on the restored store: own workspace/project reads
  allowed; A -> B and B -> A workspace/project reads are denied `authz/not-found` (404);
  `assertExecutionTarget(ctxA, {workspaceId:'w_w670_b', projectId:'p_w670_b'})` is denied
  `authz/not-found`.
- **W581-F4 wording note:** the assignment line labels "legacy/missing account rejection" under
  W581-F4. The ledger defines W581-F4 as other stateful/session-like rows copied (previously
  `preview_sessions.status='active'`); the legacy/missing-account result is a separate R02 proof
  gate. This test does not close W581-F4. (The earlier independent audit recorded this wording
  drift as `W661-F1`.)

### 3.4 Test 4 — rollback, uncertain effects, duplicate prevention

- **Interrupted migration:** callback `CREATE TABLE w670_interrupted_probe`, inserts one row,
  inserts `schema_migrations` `9999_w670_interrupted`, then throws. Restore ->
  `ERR_RESTORE_MIGRATION_FAILED`; target dir removed; live dir tree + archive bytes unchanged.
  Clean retry into the same path: `ok=true`, `complete=true`, `schema.status='up_to_date'`,
  `applied=[]`, audit chain + runtime manifest ok, `schema_migrations` count =
  `EXPECTED_SCHEMA_VERSION`, probe table absent.
- **Silent-add migration callback (`W676-F1`):** at the current candidate a callback that does
  `CREATE TABLE w670_silent_add_probe` and returns `[]` (no `schema_migrations` row) is
  **refused** with `ERR_RESTORE_SCHEMA_MISMATCH` ("migration callback added tables without
  recording any schema_migrations row"); `details.addedTables=['w670_silent_add_probe']`;
  target dir removed; live dir + archive unchanged. This supersedes the older pre-w574 w563
  seam note: at 11f90ecb the silent add is not accepted.
- **Outbox uncertainty/duplicate prevention:** 2 seeded rows (one `pending` with
  `needs_reconcile=0`, one `inflight` with lease token/expiry). After restore both are `pending`,
  `needs_reconcile=1`, `next_attempt_at IS NULL`, `lease_token IS NULL`,
  `lease_expires_at IS NULL`; sealed runtime manifest counts: `entries=2, pending=2,
  inflight=0, leased=0, dispatchable=0`; invariant query returns 0.
- **Queued durable job:** a running `prompt_runs` row is restored as `status='cancelled'`,
  `cancel_requested=1`, `cancel_reason='isolated restore: pending owner reconciliation'`,
  `completed_at` set, all three lease columns NULL; sealed `runtime.durableJobs.collections`
  has all **12** collections; `prompt_runs` record has `status:'cancelled'`,
  `cancelRequested:true`, `state:'pending_reconciliation'`, `active:false`, `inFlight:false`,
  `replayable:false`, `hasLease:false`.
- **Duplicate restore:** restore again into the already-restored target ->
  `ERR_RESTORE_TARGET_EXISTS`; target tree fingerprint byte-identical.
- **Single-use preview digest:** `createV7RestoreCoordinator` preview -> apply with
  `confirm:true` + returned digest -> `restored:true`, `verdict:'pass'`, 0 blockers, runtime
  manifest verifies. Replaying the same apply body + consumed digest ->
  `V7RestoreWiringError` code `restore/preview-required` (409); target tree byte-identical;
  preview had not created the target.

## 4. Verification commands and counts (targeted, keychain-free)

All commands from the worktree; candidate base unchanged; synthetic temp dirs only.

| Command (cwd `apps/local-runtime` unless noted) | Tests | Pass | Fail | Skipped |
|---|---:|---:|---:|---:|
| `node --test test/v10-r02-recovery-proof-current.test.js` | 4 | 4 | 0 | 0 |
| `node --test $(ls test/v10-r02-*.test.js \| grep -v -E 'account-security-browser-e2e\|account-security-runtime-ui-validation\|account-terminal-rtl-validation')` | 147 | 144 | 0 | 3 |
| same 3 opt-in files with `SHALL_V10_R02_BACKUP_DRILL=1`, `SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1`, `SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1`; all `*_EVIDENCE` paths redirected to a temp dir outside the repo | 3 | 3 | 0 | 0 |
| `node --test packages/shall-backup/test/*.test.js` (repo root) | 65 | 65 | 0 | 0 |
| `node --test packages/shall-product/test/restoreDrill.test.js` (repo root) | 42 | 42 | 0 | 0 |

The 3 skipped tests in the default R02 matrix are exactly the env-gated opt-in files which pass
with the flags above. The 3 Chromium/account-security validation files were not run
(keychain/browser scope outside this steer). No full `npm test` was run.
- `node scripts/secret-scan.mjs` -> **passed: 2366 tracked text files, 0 findings** (current
  tree only).
- `git diff --cached --check` -> **clean** (no whitespace errors).
Both results are recorded in the optional evidence JSON (`secretScan`, `diffCheck`; `W676-F3`).

## 5. Remaining gaps / blockers (not closed by this work)

1. **W581-F2 remains OPEN (broader than a DB-consistent rewrite).** The unkeyed SHA-256 boundary
   is reproduced by test 2: a fully consistent DB+manifest+seal+report+receipt rewrite is
   accepted, **and** a report-only `dataComparison.dataLoss` rewrite re-linked into the
   report/receipt chain passes the evaluator with no DB change (`W676-F2`; report fields outside
   the sealed runtime manifest are not re-derived). A keyed MAC design using the existing backup
   passphrase is proposed above but **not implemented** (product edits required). Do not treat
   any "ok" verifier result as host-authenticated evidence or non-repudiation.
2. **W581-F4 remains OPEN as a whole.** This worker only re-verified the legacy/missing-account
   outcomes; the `preview_sessions` slice was fixed by w659 and audited by w661. Other
   stateful/session-like rows outside the 20-table hardening policy (`device_policies`,
   `project_devices`, `goal_approvals`, etc.) are still copied verbatim; not audited here.
3. **No R02/C4 qualification, acceptance or GO.** No production release claim.
4. **Bounded negative probes only.** The interrupted-migration probe is a synchronous thrown
   callback, not a process crash/kill/power loss mid-write; same for the rollback timing.
   **Corrected per `W676-F1`:** the earlier statement that a custom migration callback adding a
   table with `return []` is accepted was from the pre-w574 w563 record and is not current
   behaviour. At this candidate (11f90ecb) it is **refused** with
   `ERR_RESTORE_SCHEMA_MISMATCH` and target removal (isolatedRestoreService
   `migrations && applied.length === 0` added-table check); test 4 now probes this directly.
   The canonical migration runner remains the safe path.
5. **Single-threaded / sequential only.** No concurrency, two-writer, cross-process or crash
   recovery tests; no filesystem failure injection (disk full/timeout) beyond the existing
   suites.
6. **Cross-user/cross-workspace denial is DB-level.** The restored-DB authorization proof uses
   real `AccountMigrationService` + `PrincipalAuthorizationService` directly on the restored
   SQLite store with fresh local accounts/sessions; it is not an HTTP route or Chromium UI test.
   Account identity/session rows remain excluded from the archive (restored `shall_accounts` is
   empty by design; only the account-security ledger tombstone is retained).
7. **RTO/RPO:** one local sample service `recoveryTime.elapsedMs=154ms` in the `7374f4d1` run
   (re-run samples 95-168 ms) with measured unintentional loss 0 and intentional excluded rows 0
   in the small fixture; not an SLO and not a production performance claim.
8. **No Keychain/SecureStore/credentials/live-device/network/deploy/spend.** The 3 excluded
   Chromium/account-security files and any full-suite/live path were intentionally not run.

## 6. Independent audit follow-up — w676 (Low/Info only)

`w676` audited `7374f4d1` and returned `PASS_WITH_FINDINGS` (Low/Info only; not R02/C4
acceptance, no GO). This follow-up edits only the three files added by this worker; candidate
base `11f90ecb` and all product/audit/other files are untouched.

| Finding | Resolution in this follow-up |
|---|---|
| `W676-F1` | Corrected stale pre-w574 seam wording: at the current candidate a migration callback that adds a table with `return []` is **refused** with `ERR_RESTORE_SCHEMA_MISMATCH` and target removal (see §3.4 and test 4's new silent-add case). |
| `W676-F2` | Amended the W581-F2 wording: a **report-only** `dataComparison.dataLoss` rewrite, re-linked into report/receipt hashes, passes `verifyRestoreRuntimeManifest` and `evaluateServiceRestoreEvidence` (pass, 0 blockers) with **no DB change**. Test 2(g) now demonstrates this; report fields outside the sealed runtime manifest are not re-derived. |
| `W676-F3` | Evidence JSON now carries `secretScan` and `diffCheck` results, and §4 states them explicitly. |
| `W676-F4` | The consistent-rewrite test now notes that `receipts[1].runtime.manifestSealDigest` is an unchecked mirror that was left stale at `7374f4d1`; it first shows the stale mirror still verifies, then updates the mirror and re-hashes the receipt for a truly fully consistent rewrite. |

Re-verification after these edits: `node --test test/v10-r02-recovery-proof-current.test.js`
**4 tests / 4 pass / 0 fail / 0 skipped**; keychain-free R02 matrix **147 / 144 pass / 3 skipped
/ 0 fail**; secret-scan **2366 tracked text files / 0 findings**; `git diff --cached --check`
clean. The follow-up commit SHA is reported to the Lead.
