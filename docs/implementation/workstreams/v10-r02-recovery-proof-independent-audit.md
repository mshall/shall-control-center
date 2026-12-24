# V10 R02 — independent audit of w670 recovery-proof (R02-RECOVERY-AUDIT)

> **Status:** `PASS_WITH_FINDINGS` — w670's new recovery-proof test file, handoff and evidence JSON
> were independently re-run and their required recovery claims re-probed on candidate `7374f4d1`.
> **No product, schema or existing-test defect was found in the audited commit.** Four
> documentation/coverage findings are Low/Info only (`W676-F1`..`W676-F4`). **W581-F2 remains
> OPEN** (the unkeyed SHA-256 boundary reproduced again, wider than w670 documented); **W581-F4
> remains OPEN as a whole**. **AI independent audit — NOT R02/C4 qualification, acceptance or a
> release GO.**
>
> **Task:** `R02-RECOVERY-AUDIT` · **Worker:** `w676-r02-recovery-audit`
> **Subject (read-only):** `7374f4d190676a854851fe93ab2286624d21003c` — w670
> `test(r02): independently verify recovery proof on 11f90ecb (R02-RECOVERY-PROOF)`
> **Base:** `11f90ecbcee6b10e9b398b0608d044b86f965766`
> **Branch:** `swarm/r02-recovery-audit` · **Worktree:** `.worktrees/worker-676-r02-recovery-audit`
> **As of:** 2026-12-24 (Asia/Dubai) · Node v24.15.0 · macOS arm64
> **Local-first / acceleration steer (8 max):** local-only; no push/PR/merge/remote/fetch/gh
> writes; no Kiorly; zero spend; Keychain STOP; no heavy/full suite/browser; targeted
> keychain-free only; synthetic temp SQLite fixtures; new audit files only; no product, existing
> test, doc, ledger, CP, R01 or Help edit.

## 1. Verdict and findings

**Verdict: `PASS_WITH_FINDINGS`** for the w670 subject. Its 4 tests are 4/4 green, its 4 required
claim groups reproduce independently in a new 4-test audit file, and its stated matrix/backup
counts reproduce exactly. All findings are outside the audited recovery code and do not change
the required verification results.

| Issue | Severity | Introduced by w670? | Finding | Recommendation |
|---|---|---|---|---|
| `W676-F1` | **Low** — documentation accuracy | **Yes (new handoff only)** | w670 handoff §5.4 (lines 220–225) repeats the pre-w574 `W563-G6` note that a custom migration callback adding a table but returning `[]` / recording no `schema_migrations` row is **accepted**. At this candidate it is **REFUSED**: `ERR_RESTORE_SCHEMA_MISMATCH` ("migration callback added tables without recording any schema_migrations row") after the whole target is removed. The guard is in `isolatedRestoreService.js:3535-3545` and was added by w574 `630cce85` (before w670). | Correct the w670 gap note to "re-probed: seam refused at this candidate" (or drop it); do **not** list it as an open remaining gap. |
| `W676-F2` | **Low** — claim precision / coverage | **Yes (new handoff wording + test coverage only)** | w670 handoff §3.2 (lines 92–94) says, because `verifyRestoreRuntimeManifest` re-derives every table/file/runtime fact, "a report/manifest edit must be paired with a matching DB change". A **report-only claim rewrite needs no DB change**: editing `report.dataComparison.dataLoss` `unintendedRows 0→7` (and `rows +7`, balanced breakdown), then re-linking report bytes and the receipt hash, yields `verifyRestoreAuditChain.ok`, `verifyRestoreRuntimeManifest.ok`, `verifyRestoreAccountEvidence.ok` **and** the full `evaluateServiceRestoreEvidence` **pass / 0 blockers** with the forged `unintendedRows: 7` reported as measured. This is the same open **W581-F2** unkeyed-SHA-256 boundary, not a new product defect; it is broader than the manifest-fact rewrite w670 exercised. | Do not describe the boundary as only manifest facts that require a matching DB change. Record the self-reported report-claim surface (dataLoss/recoveryTime etc. are not re-derived) under W581-F2. W581-F2 stays OPEN. |
| `W676-F3` | **Info** — test fidelity / wording | **Yes (new test only)** | w670 test 2(f) calls its rewrite "fully consistent" but `mutateReportAndRepack` (`v10-r02-recovery-proof-current.test.js:241-256`) does **not** update `receipts[1].runtime.manifestSealDigest`; the receipt still carries the old seal digest after the report manifest was resealed. No verifier reads that field (it is written once). This audit re-ran the rewrite with that receipt field **also** updated and all three service verifiers still accept; with the original `sourceBefore` baseline the full evaluator still blocks with `restoreDrill/data_row_hash_mismatch`. | Optionally update the field in the test to make "fully consistent" literal (and/or note it is unanchored). Verdict unchanged — the boundary conclusion holds. |
| `W676-F4` | **Info** — evidence bookkeeping | **Yes (new doc only)** | w670 handoff §4 (lines 206–207) says `node scripts/secret-scan.mjs` and `git diff --check` results "are recorded in the final report and the optional evidence JSON". The optional evidence JSON contains no secret-scan or diff-check field (only `checks`/`tests`/`remainingGaps`). No result values are present anywhere in the 3 committed files. | Add the two result fields to the evidence JSON or drop the promise. This audit ran both on the audited tree: secret scan passed (0 findings), `git diff --check` clean. |

No other defect was found in the audited diff. The subject added **only** three files
(`git diff --name-only 11f90ecb..7374f4d1`: the test, the handoff and the evidence JSON; +1343
lines, no modifications). No product source, existing test, ledger, CP, R01 or Help file was
touched. The w670 test file does not import another worker's test — this audit's file does not
import w670's test either.

## 2. What was independently verified

New independent file:
`apps/local-runtime/test/v10-r02-recovery-proof-independent-audit.test.js` — builds its own
fixtures (current migration chain from zero, two profile files, two tenants where needed, synthetic
outbox + prompt_runs rows, genuine 0069 account-security ledger) and asserts:

| Required claim | Independent probe | Result |
|---|---|---|
| Encrypted archive wrong key / tamper / truncation fail closed with no target | **12** envelope mutations: magic byte; header length; header IV (AAD-bound); header `payloadBytes`; first & middle ciphertext bytes; GCM tag; trailing byte; 1-byte truncation; half truncation; within-header-length truncation; empty file. Wrong passphrase; pre-existing-target safety. | **PASS** — every mutation throws a typed `ERR_BACKUP_*` for both verify and restore, no target appears, no message contains the passphrase. `ERR_BACKUP_AUTH_FAILED` for wrong key and bad ciphertext/tag/IV. Wrong-key restore and a valid restore into an unrelated pre-existing target both leave that target byte-identical (wrong key untouched; valid archive = `ERR_RESTORE_TARGET_EXISTS`). Correct pass restores; audit chain + runtime manifest ok; live source and archive bytes unchanged; archive starts `SHALLENC1`, no SQLite header, no DB/profile/passphrase sentinel, outDir holds only the one `.shallenc` archive. |
| W581-F2 boundary full consistent rewrite; unkeyed SHA-256; keyed MAC proposal only, no credential implemented | Truly consistent rewrite of `projects.name` (same byte length) with DB row + summary + manifest seal + report bytes + receipt artifact/hash **+ `receipt.runtime.manifestSealDigest`** all recomputed. Separately a report-only `dataLoss` claim rewrite with no DB change. Source-level check for keyed-MAC identifiers; seal algorithm assertions. | **PASS (OPEN limit)** — all `verifyRestoreAuditChain` / `verifyRestoreRuntimeManifest` / `verifyRestoreAccountEvidence` return ok after the truly consistent rewrite (evaluator with original source baseline blocks `restoreDrill/data_row_hash_mismatch`). Report-only unseen data-loss claim is accepted by all three verifiers **and** the full evaluator (pass / 0 blockers, forged `unintendedRows: 7` measured). Seals are `algorithm: 'sha256'`, `canonicalization: 'canonicalJson'`; the recovery source contains none of `createHmac`, `hkdf`, `HKDF`, `sealKeyed`, `evidencePassphrase` — keyed MAC remains a **proposal only**, W581-F2 **OPEN**. |
| Account gates: legacy blocked exactly 2; genuine ledger pass; revocation/scope mismatch; restored-DB cross-user/workspace denial | Account-free fixture → restore + evaluation; genuine ledger fixture → restore + evaluation; live post-backup `revokeAccount`; wrong `accountId`; two-account archive with/without explicit scope; source gained a ledger after an account-free archive; stale `currentSecurity` epoch. Pre-backup first-party session token on restored DB. Real `AccountMigrationService` + `PrincipalAuthorizationService` on restored DB. | **PASS** — account-free: ok restore, `accountEvidence=null`, evaluation `blocked`, **exactly 2** blockers and both `account_manifest_missing`, security check false. Genuine ledger: `pass`, 0 blockers, `checks.security.accountId=acc_w676_a`. Revoked → `ERR_RESTORE_ACCOUNT_SECURITY_REVOKED` no target. Wrong scope → `ERR_RESTORE_ACCOUNT_SECURITY_SCOPE_MISMATCH` no target. Two accounts without scope → `ERR_RESTORE_ACCOUNT_SECURITY_SCOPE_REQUIRED` no target; with scope B → ok, account evidence accountId B. Archive missing a ledger while live source has one → `ERR_RESTORE_ACCOUNT_SECURITY_LEDGER_MISSING` no target. Stale currentSecurity → `ERR_RESTORE_SECURITY_EPOCH_STALE` no target. Pre-backup session token: restored DB has 0 `shall_account_sessions` / 0 `shall_accounts`; `authenticateRequest` throws code `session/invalid` 401. Restored DB: own workspace/project read allowed for A and B; A↔B workspace/project reads denied `authz/not-found` 404; `assertExecutionTarget(A → B workspace/project)` denied `authz/not-found`. |
| Interrupted migration rollback / clean retry | Callback adds probe table + row + `schema_migrations` row then throws; then the add-table-return-`[]` seam re-probe; clean retry into the same path. | **PASS** — `ERR_RESTORE_MIGRATION_FAILED`, target removed, live dir + archive bytes unchanged; clean retry `ok/complete`, `schema.status='up_to_date'`, `applied=[]`, audit+manifest ok, neither probe table present, `schema_migrations` count = current. **Seam re-probe:** `ERR_RESTORE_SCHEMA_MISMATCH` and target removed (contradicts w670 §5.4 — `W676-F1`). |
| Outbox `pending`/`needs_reconcile`, no leases; running prompt cancelled; 12 durable collections sealed; existing target error; preview digest apply/replay no mutation | Three outbox rows (`pending`, `inflight`, terminal `acked`) and three prompt_runs (`running`, `waiting`, terminal `completed`); sealed manifest registry; unrelated existing target; coordinator preview→apply→replay. | **PASS** — after restore: `acked` preserved (state/needs_reconcile/next_attempt unchanged); pending+inflight → `pending`, `needs_reconcile=1`, `next_attempt_at=NULL`, both lease columns NULL; invariant 0. running+waiting → `cancelled`, `cancel_requested=1`, reason `isolated restore: pending owner reconciliation`, `completed_at` set, all three lease columns NULL; `completed` keeps status/completed_at. Sealed outbox counts `entries=3,pending=2,acked=1,inflight=0,leased=0,dispatchable=0`; `durableJobs.sealed=true/pendingReconciliation=true`, `Object.keys` of collections equals the exported 12-collection registry exactly, `counts.prompt_runs=3`, every record `state:'pending_reconciliation', active:false, replayable:false`; running record `cancelRequested:true, inFlight:false, hasLease:false`. Existing unrelated target → `ERR_RESTORE_TARGET_EXISTS` and byte-identical. Preview did not create target; apply `restored:true, verdict:'pass', blockers:[]`; replay of consumed digest → `restore/preview-required` 409, target byte-identical. |

## 3. Findings detail

### W676-F1 (Low) — stale migration-seam gap note in w670 §5.4

`isolatedRestoreService.js` lines 3535–3545 are an explicit guard:

```js
if (migrateOnRestore && applied.length === 0) {
  const addedWithoutMigration = preHardeningSummary.tables
    .filter((table) => !internal.meta.db.snapshot.tables.some((baseline) => baseline.name === table.name))
    .map((table) => table.name);
  if (addedWithoutMigration.length > 0) throw new IsolatedRestoreError(E.SCHEMA_MISMATCH, ...);
}
```

`git log -S 'added tables without recording any schema_migrations row'` finds w574 `630cce85`
(BEFORE w670 and before w563's handoff was written). The independent test adds
`w676_silent_seam_probe` and returns `[]`; the restore throws
`ERR_RESTORE_SCHEMA_MISMATCH` ("migration callback added tables without recording any
schema_migrations row") and the target directory is gone. The w670 `remainingGaps` line in its
evidence JSON only says this seam was "not re-probed" — it does not assert acceptance. The
handoff §5.4 does present it as a still-open limitation; fix the wording (no product change).

### W676-F2 (Low) — W581-F2 boundary is broader than "manifest facts need a DB change"

w670's claim table says a fully consistent rewrite of DB facts + manifest + seal + report +
receipt is accepted. That is correct, and this audit reproduced it **with the receipt's
`runtime.manifestSealDigest` also updated** (so the test's "fully consistent" description is now
literal, `W676-F3`).

The uncovered case is a report-only claim edit. Probe (test 2, part b, independent target):

1. clean genuine-ledger restore and `pass` drill;
2. `report.dataComparison.dataLoss.rows += 7`, `.unintendedRows += 7` (breakdown stays balanced;
   bytes unchanged);
3. rewrite `restore-audit/recovery-report.json`, update
   `receipts[1].artifacts.recoveryReport.sha256/bytes`, recompute `receiptHash`; **do not touch
   the manifest, the DB or any profile file**;
4. `verifyRestoreAuditChain` ok, `verifyRestoreRuntimeManifest` ok, `verifyRestoreAccountEvidence`
   ok, `evaluateServiceRestoreEvidence` → `verdict='pass'`, 0 blockers, evaluator's measured
   `unintendedRows: 7`.

Root cause is the already-open **W581-F2** unkeyed SHA-256 consistency chain — not a regression
introduced by w670. The finding is that w670's narrative ("so a report/manifest edit must be
paired with a matching DB change") overstates which report fields are re-derived; dataLoss,
recoveryTime and similar self-reported claims are not re-derived by any verifier. Recommendation
for the Lead: keep W581-F2 OPEN and note this wider surface in the ledger/handoff wording; no
product change was made by this audit.

### W676-F3 (Info) — "fully consistent" rewrite left receipt.runtime.manifestSealDigest stale

`mutateReportAndRepack` only rewrites `receipts[1].artifacts.recoveryReport` and
`receipts[1].receiptHash`. The service emits `receipts[1].runtime.manifestSealDigest =
runtimeManifestDigest` (same value as `report.runtimeManifest.seal.digest` and
`report.runtimeSnapshot.sealDigest`); after w670's reseal that receipt field still holds the old
digest. It is not cross-checked by `verifyRestoreAuditChain` / `verifyRestoreRuntimeManifest`
(grep shows it is only written, never read). This audit updated it as well; the same three service
verifiers accept, so the boundary conclusion is unaffected. No product defect is claimed here.

### W676-F4 (Info) — promised secret-scan / diff-check results absent from evidence JSON

Handoff §4 says those results "are recorded in the final report and the optional evidence JSON".
The JSON has no such field. Audit ran them on the audited tree: `node scripts/secret-scan.mjs`
passed on 2369 tracked text files with 0 findings; `git diff --check 11f90ecb..7374f4d1` clean;
`git diff --check` on the audit worktree clean. (No secret/credential value was printed or added.)

## 4. Commands and results

All from the assigned worktree, keychain-free, synthetic temp dirs only.

| Command | Result |
|---|---|
| `node --test test/v10-r02-recovery-proof-independent-audit.test.js` (cwd `apps/local-runtime`) | **4 tests · 4 pass · 0 fail · 0 skipped** (≈11–14 s) |
| `node --test test/v10-r02-recovery-proof-current.test.js` (cwd `apps/local-runtime`, the w670 subject) | **4 tests · 4 pass · 0 fail · 0 skipped** |
| `node --test $(ls test/v10-r02-*.test.js \| grep -v -E 'account-security-browser-e2e\|account-security-runtime-ui-validation\|account-terminal-rtl-validation')` (27 files, w670 set) | **147 tests · 144 pass · 3 skipped · 0 fail** — matches w670 exactly |
| Same matrix after adding this audit file (28 files, includes the 4 new tests) | **151 tests · 148 pass · 3 skipped · 0 fail** |
| Same 3 opt-in files with `SHALL_V10_R02_BACKUP_DRILL=1`, `SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1`, `SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1`; all `*_EVIDENCE` paths redirected to a temp dir outside the repo (relative paths — the receipts test's `join(process.cwd(), …)` treats an absolute override as repo-relative) | **3 tests · 3 pass · 0 fail** |
| `node --test packages/shall-backup/test/*.test.js` (repo root) | **65 tests · 65 pass · 0 fail** |
| `node --test packages/shall-product/test/restoreDrill.test.js` (repo root) | **42 tests · 42 pass · 0 fail** |
| `node scripts/secret-scan.mjs` (repo root) | passed — 2369 tracked text files, 0 findings (current tree only; includes the new audit file) |
| `git diff --check 11f90ecb..7374f4d1` and `git diff --check` (audit worktree) | clean |

The 3 skipped tests in the matrix are the same env-gated opt-in files that pass with the flags
above. The 3 Chromium/account-security validation files were **not** run (browser/keychain scope
outside this steer). No full `npm test` / full macOS suite was run.

## 5. Confirmed limits (unchanged, not claimed)

- **W581-F2 remains OPEN.** Restore/report/receipt/runtime-manifest/account seals are unkeyed
  SHA-256 consistency checks. This audit reproduced and widened the boundary (report-only claim
  rewrite passes the evaluator too) and found no keyed MAC in the recovery source. Keyed MAC
  using the same backup passphrase remains a **proposal only** (`W676` did not implement it and
  no new credential/Keychain material was introduced).
- **W581-F4 remains OPEN as a whole.** Only the `preview_sessions` slice was fixed by w659 and
  audited by w661; other stateful/session-like rows outside the 20-table policy remain verbatim.
  This audit did not close W581-F4 either.
- **No R02/C4 qualification, acceptance, production release or GO.** No flags, ledger, CP, R01 or
  README/Help were edited.
- Bounded probes only: synchronous thrown migration callback, not a process crash / kill /
  power-loss test; single-threaded; no concurrency/race, disk-full/timeout, HTTP or Chromium
  coverage. The restored DB authz proof is DB-level through the real product services, not an
  HTTP/UI test.
- No Keychain/SecureStore/credentials/live device/network/deploy/spend. Live data was never
  touched; every fixture is a synthetic temp SQLite profile removed by the test's `t.after`.

## 6. Files added by this audit (only these)

| Path | Purpose |
|---|---|
| `apps/local-runtime/test/v10-r02-recovery-proof-independent-audit.test.js` | **NEW** — independent 4-test audit fixture (own fixtures; does not import w670's test) |
| `docs/implementation/workstreams/v10-r02-recovery-proof-independent-audit.md` | **NEW** — this verdict/findings/evidence record |
| `reports/evidence/v10-r02-recovery-proof-independent-audit-2026-12-24.json` | **NEW (optional)** — machine-readable findings and results |

No product source, existing test, doc, ledger, CP, R01, Help, dependency or migration was edited.
