# V10 R02 — genuine account consent/revocation security model and product-db evidence (SW-562/R02)

**Status:** `BUILT` · `FIXTURE_TESTED` · `VERIFIED_TEST` (targeted, keychain-free).
**Task:** `SW-562/R02/P0/W350-R02-RESIDUAL` · **Worker:** `w562-r02-account-model`
**Branch:** `swarm/v10-r02-account-security-model` · **Base:** `d1a4d5c3`
**Worktree:** `.worktrees/worker-562-r02-account-model`
**Timeline:** `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai)

---

## 1. Result in one page

The product now has a **genuine, persisted, account-scoped consent/revocation security
ledger** (migration `0069_v10_account_security`) and a **product-db/present account
manifest v2** emitted from actual source and restored-target rows. The **default**
`restoreEvidenceAdapter` -> `restoreDrill` flow verifies that evidence (including an
authoritative re-read of both databases) and attaches the evaluator account fields
without any caller-supplied account helper.

Measured on a clean disposable restore with real isolated-restore receipts:

| Fact | Result |
|---|---|
| Source/target `account` values | `{ accountId: 'acc_u1', consentEpoch: 1, revocationEpoch: 0, revoked: [] }` |
| Manifest provenance | `{ evidenceSource: 'product-db', productModel: 'present' }` (v2, both sides) |
| `restoreDrill` verdict | **`pass`**, **0 blockers**, `checks.security.ok=true`, `diff.identical=true` |
| Previous account blockers | `restoreDrill/account_manifest_missing ×2` → **gone only with real ledger evidence** |
| Clean restore without ledger rows | still **`blocked`**, exactly `account_manifest_missing ×2` (no inference / no zero-fill) |
| Restored target rows | `shall_accounts` **0**, `shall_account_sessions` **0**, `shall_account_security_state` **1**, audit **1** |

**W350-R02-RESIDUAL is not claimed closed here.** The two account blockers are
genuinely resolved for a clean post-0069 restore, but route/UI/app.js wiring and
independent acceptance remain outside this task (app.js/UI were not touched).
`w567` owns the Arabic brief; recommended decisions are in §8.

---

## 2. Scope — files

| File | Change |
|---|---|
| `packages/shall-store/migrations/0069_v10_account_security.sql` | **NEW** additive migration: 3 tables, append-only/monotonic/terminal triggers, `not_recorded` backfill. No FK to `shall_accounts` (the isolated snapshot empties it). |
| `packages/shall-product/src/accountSecurity.js` | **NEW** product model: ledger read/validate, digests, v2 manifest build/verify, explicit `ensureAccountSecurityState` / `grantAccountConsent` / `withdrawAccountConsent` / `revokeAccount` / `deleteAccount`, transactional audit + revocation subjects. |
| `packages/shall-product/src/accountMigration.js` | `ensureAccountForUser` creates the default `not_recorded` state row for new accounts and never resurrects a `revoked`/`deleted` account; `createSession`/`principalForAccount` deny a terminal security lifecycle. |
| `apps/local-runtime/src/isolatedRestoreService.js` | reads/validates the ledger from the archive DB and the live source DB, fails-closed account preflight gate, re-reads the restored target ledger, emits sealed `report.accountEvidence` (two v2 manifests); exported `verifyRestoreAccountEvidence({targetDir})`. |
| `apps/local-runtime/src/restoreEvidenceAdapter.js` | default flow: `verifyServiceAccountEvidence` (DB re-derivation + binding to collected source/target data row hashes) and attaches `account` to sourceBefore/sourceAfter/targetAfter. The w411 v1 caller-supplied path stays opt-in/diagnostic and is never called by the default flow. |
| `apps/local-runtime/test/v10-r02-account-security-model.test.js` | **NEW** tests: migration/backfill/triggers, transitions, clean restore pass, fail-closed gates, legacy archive, tamper controls. |
| `apps/local-runtime/test/v10-r02-account-manifest-proof.test.js` | updated the superseded "no consent/epoch schema" assertions to the new 0069 ledger; fixture has no state rows so its default path stays blocked 2 (no inference). |
| `apps/local-runtime/test/v10-r02-isolated-restore.test.js`, `...restore-drill-real-receipts.test.js`, `...backup-restore-runtime.test.js` | schema/head expectations updated to 68 migrations / `0069_v10_account_security`; table count 168→171; migration fixture now asserts the 3 new security tables; pending fixture asserts the security table absent. |
| migration-count test sweep (94 files) | exact count `67→68`, head literal → `0069_v10_account_security`, migration arrays append `0069` (0067 kept at index 66), `MIGRATION_0067` constants kept as 0067; total updated accurately because the migration directory has **68** files (0001–0067 + 0069; 0068 is unused/reserved). |

**Not touched:** `app.js`, `v3client`, `runWatchdog`, `backupStop`, queue business
source, prior migrations, `restoreDrill.js` (evaluator unchanged — the account checks
already fit). No UI/HTTP/owner action was invented from existing data.

---

## 3. Schema and transitions

### 3.1 Tables

- `shall_account_security_state` — `account_id` PK, `lifecycle_state` (`active|suspended|disabled|revoked|deleted`), `consent_state` (`not_recorded|granted|withdrawn`), `consent_epoch`, `revocation_epoch`, `revision`, `updated_at`. **No FK to `shall_accounts`** so the isolated archive can empty account identity/session rows without `PRAGMA foreign_key_check` failing; the ledger row is a permanent tombstone. Internal FKs between ledger tables only.
- `shall_account_revocation` — append-only `(account_id, subject_ref, revoked_at, reason_code)`. Deterministic subjects: `consent:withdrawn:<accountId>:<epoch>`, `account:revoked:<accountId>:<epoch>`, `account:deleted:<accountId>:<epoch>` (epoch suffix keeps repeated grant/withdraw cycles unique and append-only).
- `shall_account_security_audit` — append-only transition rows with actor, action (`consent_granted|consent_withdrawn|account_revoked|account_deleted`), before/after consent & revocation epochs and revisions, and `detail_digest = sha256(canonicalJson({accountId, action, actor}))` (no raw free text/tokens/secrets).

### 3.2 Triggers

- state `DELETE` aborts;
- state `UPDATE` rejects `account_id` change, epoch regression, non-increasing revision;
- consent-state change must advance `consent_epoch` by exactly 1 (unchanged state must not move it);
- `deleted` is final; `revoked → deleted` allowed; non-terminal resurrection aborts; moving into/between terminal states must advance `revocation_epoch` by exactly 1;
- revocation and audit `UPDATE`/`DELETE` abort.

### 3.3 Backfill / consent rules — no inference

- Migration 0069 backfills one state row per existing `shall_accounts` row:
  `lifecycle_state` projected from account status, **`consent_state='not_recorded'`, epochs 0**, no revocations, no audit. It never sets `granted`.
- New accounts after 0069 get `not_recorded` via `ensureAccountSecurityState` (called by `ensureAccountForUser`).
- Consent becomes `granted` only by an explicit call to `grantAccountConsent` with a non-empty actor (`owner:<id>` / `server:...`). No row, no request, no migration, no legacy field is read as consent. Grant is refused for terminal accounts and duplicates (no double increment).
- `withdrawAccountConsent`: `granted → withdrawn`, `consent_epoch +1`, `revocation_epoch +1`, appends `consent:withdrawn:...`, audit; a later explicit grant is allowed (pendulum) and increments consent epoch again; revoked subjects never shrink.
- `revokeAccount`: lifecycle `revoked` (terminal), `revocation_epoch +1`, appends `account:revoked:...`, audit; mirrors `shall_accounts.status='disabled'` for existing session code, and security state is also checked directly in `createSession`/`principalForAccount`. `deleteAccount`: lifecycle `deleted` (terminal), `revocation_epoch +1`, appends `account:deleted:...`.
- Every transition updates state + audit (+ revocation row) inside one SAVEPOINT; `readAccountSecurityLedger` validates audit chain arithmetic (epoch/revision counts, action ordering, state consistency, revocation set/reasons/timestamps, `updated_at`) and returns `ok:false` on any mismatch.

### 3.4 Restore / evidence gates (fail closed, before target creation)

`restoreFullDatabaseBackup` accepts optional **`accountId`**. Preflight (read-only, before target directory creation) compares archive + live source ledgers:

| Condition | Result |
|---|---|
| no ledger rows in archive and none in source | legacy/account-free path: restore proceeds; **no** account evidence emitted (blockers stay `×2`) |
| archive has rows, source has none or different account-id set | `ERR_RESTORE_ACCOUNT_SECURITY_SCOPE_MISMATCH` |
| >1 state rows and no `accountId` | `ERR_RESTORE_ACCOUNT_SECURITY_SCOPE_REQUIRED` (explicit scope required) |
| `accountId` not in archive scope | `ERR_RESTORE_ACCOUNT_SECURITY_SCOPE_MISMATCH` |
| ledger invalid/corrupt (audit chain, fields, revoked set) | `ERR_RESTORE_ACCOUNT_SECURITY_LEDGER_INVALID` |
| live source has rows but archive has none | `ERR_RESTORE_ACCOUNT_SECURITY_LEDGER_MISSING` |
| source/archive lifecycle `revoked` / `deleted` | `ERR_RESTORE_ACCOUNT_SECURITY_REVOKED` / `..._DELETED` |
| lifecycle not `active` | `ERR_RESTORE_ACCOUNT_SECURITY_NOT_ACTIVE` |
| consent not `granted` (not_recorded or withdrawn) on either side | `ERR_RESTORE_ACCOUNT_SECURITY_CONSENT_REQUIRED` |
| archive consent/revocation epoch lower than source | `ERR_RESTORE_ACCOUNT_SECURITY_EPOCH_REGRESSED` |
| archive epoch higher or revoked set differs | `ERR_RESTORE_ACCOUNT_SECURITY_EPOCH_MISMATCH` / `..._REVOCATION_LOST` / `..._LEDGER_MISMATCH` |
| source and archive ledger digests not identical | `ERR_RESTORE_ACCOUNT_SECURITY_LEDGER_MISMATCH` |
| target ledger != archive ledger / target scope differs / target gained rows | `ERR_RESTORE_ACCOUNT_SECURITY_TARGET_MISMATCH` / `..._LEDGER_MISSING` |

After the normal restore verification the restored target ledger is re-read from the
actual DB and required to equal the archive/source ledger before any evidence is
emitted. A `migrateOnRestore:false` restore stays pending and emits **no** account
evidence (same rule as the sealed runtime manifest).

### 3.5 Account evidence (v2) and verifier

- `report.accountEvidence` (schema `shall.isolated-full-restore.account-evidence.v1`,
  provenance `product-db` / `present`) contains `accountId`, `databaseFile`, and
  sealed `source` and `target` manifests (`shall.isolated-full-restore.account-manifest.v2`,
  version 2, provenance `product-db` / `present`, side, binding
  `{ archiveSha256, backupId, databaseFile }`, account `{accountId, consentEpoch,
  revocationEpoch, revoked[]}`, ledger state/digests/row hashes, SHA-256 seal over
  canonical JSON without `seal`).
- `verifyRestoreAccountEvidence({targetDir})` verifies the receipt chain (report bytes
  bound), schema/provenance/seal, then **re-reads the actual restored DB and the live
  source DB**, rebuilds both manifests byte-for-byte from the real ledger rows and
  requires source==target ledger digest and active+granted consent. A consistently
  re-sealed report/receipt that disagrees with the DB still fails.
- `verifyServiceAccountEvidence(report, {sourceBefore, sourceAfter, targetAfter, targetDir})`
  additionally requires the caller-passed `report.accountEvidence` to equal the evidence
  re-read from disk and requires the collected sourceBefore/sourceAfter/targetAfter data
  manifests to contain the exact state/revocation/audit row hashes; it also restates
  accountId equality / non-regression / revoked preservation. On any problem it returns
  `ok:false` and the default mapper attaches nothing -> evaluator stays blocked `×2`.
- `mapServiceRestoreToDrillInput` attaches the verified source account to **both**
  `sourceBefore` and `sourceAfter` (digest equality) and target account to
  `targetAfter`. It never calls `applyVerifiedServiceAccountManifests` (v1 caller-supplied).
- The SHA-256 seal is an **unkeyed consistency check**, not a signature / host
  authentication. The actual row re-derivation (not the seal) is what anchors values;
  a fully consistent rewrite of DB+report+receipts cannot be detected by these hashes.

---

## 4. Default-flow wiring

`evaluateServiceRestoreEvidence(...)` -> `mapServiceRestoreToDrillPlan` + `mapServiceRestoreToDrillInput`:
when `report.accountEvidence` exists the mapper calls the v2 verification above; only
on success does it attach `account`. There is no opt-in acknowledgement, no
caller-supplied account value, and no v1 caller-supplied helper invocation. The v1
contract helpers remain exported for the historical diagnostic and still reject v2
(`account_manifest_schema_unknown`) and product-db provenance.

`report.securitySnapshot.accountId/consentEpoch/revocationEpoch` are populated only
from verified evidence; otherwise they remain `null` with unavailable reasons.

---

## 5. Decisions taken (recommended for w567 Arabic brief)

- **D1 adopted:** isolated full-DB archive carries only the minimal non-credential
  account-security ledger (`shall_account_security_state`, `shall_account_revocation`,
  `shall_account_security_audit`). `shall_accounts`, identities, memberships/sessions,
  owner proofs, migration claims/audit, shares and all credential/session rows stay
  excluded; envelope `accountId` stays null.
- **Account scope:** `shall_accounts.id` is `accountId`; explicit `accountId` parameter
  selects one account. Exactly one state row is auto-selected; multiple accounts
  without explicit scope fail closed; source/archive account-id sets must match.
- **Consent definition:** explicit recorded consent to account-scoped backup/restore
  processing; initial/backfill `not_recorded`; only explicit product transition calls
  can change it; withdrawn/not_recorded blocks evidence/restore.
- **Epochs:** consent grant/withdraw increments `consent_epoch`; consent withdrawal,
  account revocation and deletion increment `revocation_epoch` and append subjects.
  Suspension/reinstatement transitions are not added in this slice.
- **Stale backups:** refused (source/archive ledger must be identical; no merge-forward).
- **No resurrection:** revoked/deleted terminal; no accounts/sessions/credentials/jobs
  are restored; ledger rows are tombstone evidence only; no account can log in in the
  isolated target (`shall_accounts` 0).
- **Rollback:** forward only; do not drop tables or reset epochs.

---

## 6. Tests (keychain-free, targeted; full `npm test` NOT run)

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v10-r02-account-security-model.test.js` | **5 tests, 5 pass, 0 fail**; diagnostic `SW-562 clean restore verdict: pass, blockers: 0 ({}), provenance product-db/present`; covers migration/backfill/triggers, transitions/terminal guard, clean pass, revoked/withdrawn/not_recorded/lower-epoch/corrupt-or-missing-ledger/scope, legacy archive blocked 2, tampered manifest/re-sealed report/tampered DB |
| `node --test apps/local-runtime/test/v10-r02-account-manifest-proof.test.js` | 9 pass (fixture no state rows -> blocked 2; v1 helper still diagnostic) |
| `node --test apps/local-runtime/test/v10-r02-isolated-restore.test.js` | 4 pass (updated 68-migration / 171-table / 0069 assertions) |
| `node --test apps/local-runtime/test/v10-r02-restore-evidence-contract.test.js apps/local-runtime/test/v10-r02-runtime-manifest-proof.test.js apps/local-runtime/test/v10-r02-authoritative-restore-verifier.test.js` | 3 pass (old fixtures without security rows stay blocked 2, runtime evidence still resolves) |
| `SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1 node --test apps/local-runtime/test/v10-r02-restore-drill-real-receipts.test.js` | 1 pass (updated migration fixture: 0069 tables added; pending mode has no security table) |
| `node --test packages/shall-product/test/accountMigration.test.js packages/shall-product/test/resourceShares.test.js` | 21 pass |
| `node --test packages/shall-product/test/releaseProvenance.test.js` | 33 pass (updated forward fixture 0070; base version 0069) |
| `node --test packages/shall-product/test/health.test.js packages/shall-product/test/goals.test.js` | 33 pass |
| `node --test packages/shall-store/test/store.test.js packages/shall-backup/test/backup.test.js` | 13 pass (full migration chain includes 0069) |
| `node --test apps/local-runtime/test/v66-schedules.test.js apps/local-runtime/test/v64-owner-columns.test.js apps/local-runtime/test/v64-template-owner.test.js` | 21 pass |
| `node --test apps/local-runtime/test/v7-p002-queue-goals-characterization.test.js` | 5 pass |
| `node --test apps/local-runtime/test/v7-p010-release-provenance-adapter.test.js` | 17 pass |
| `node --test apps/local-runtime/test/v5-health-api.test.js` | 1 pass (facts.migrations=68) |

`git diff --check` clean. `node --check` on all modified JS clean. Full suite / keychain,
SecureStore/credentials tests were **not** run (explicit keychain stop). No owner data,
no network, no real secrets; all fixtures are temp-only synthetic.

---

## 7. Migration count ripple

The migration directory now has **68** files: `0001`–`0067`, then `0069_v10_account_security`
(`0068` is intentionally unused/reserved). `schema_migrations` count is 68 and head is
`0069_v10_account_security`; data table count is 171 (168 + 3 ledger tables).

Updated accurately (not a blind global replace): exact count/version assertions and
`migrationFiles`/`applied` lengths (94 files), explicit migration arrays append 0069
(6 files: app, backup, governance, resourceShares, accountMigration, store), head
literals for assertions/fixtures (29 files), `MIGRATION_0067` constants retained where
0067 is a real predecessor (template-owner/owner-columns), index assertions now check
`[66]=0067` and `[67]=0069`, and the partial-migration arithmetic for 0063→head
(resourceShares) changed from +4 to +5. The w411 schema subtest was updated for the
new ledger columns.

---

## 8. Limits / not claimed

- **W350-R02-RESIDUAL remains open** for runtime wiring (route/UI/app.js; explicitly
  out of this task), independent acceptance, and the wider ledger; this task measures
  the account model only.
- `restoreDrill.js` evaluator untouched. `restoreDrill` checks only the four fields;
  the product gates (consent_state, lifecycle, exact ledger equality) are stricter
  than the evaluator and enforced by the service/adapter before evidence is attached.
- Multi-account installations require an explicit `accountId` scope; no owner UI for
  grant/withdraw/revoke exists in this slice (transition APIs only; actor is a
  required string, authentication/authorization wiring is follow-up).
- Consent semantics are the minimal "backup/restore processing" definition; the
  owner-facing copy/versioning (w567 brief) and any product UI are not added here.
- Seals are unkeyed SHA-256 consistency checks; no cryptographic non-repudiation or
  host authentication is claimed. Re-derivation from actual DB rows is required and
  implemented for source + target.
- Suspension/reinstatement lifecycle transitions are not audit actions in this
  migration slice; non-active legacy states still block account evidence.
- Full npm test suite not run (keychain stop); only targeted keychain-free tests
  listed above. The 94-file count sweep was validated on sampled representative
  tests, not the whole suite.
