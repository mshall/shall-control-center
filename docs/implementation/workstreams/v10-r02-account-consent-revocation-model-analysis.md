# V10 R02 — account consent/revocation epoch model: residual blocker analysis and minimal design (SW-489/R02)

**Status:** `ANALYSIS_ONLY` · `DESIGN_ONLY` — read-only investigation; **no source, migration, schema, test, app.js, route or UI edit**. The real synthetic restore → adapter → restoreDrill verdict remains **`blocked` with exactly 2 blockers: `restoreDrill/account_manifest_missing` ×2** (`sourceBefore` + `targetAfter`). **No restoreDrill pass, no R02/C4 qualification, no source change was made.**

**Task:** `SW-489/R02/W350-R02-RESIDUAL` · **Worker:** `w489-r02-account-model`
**Branch:** `swarm/v10-r02-account-consent-model-analysis` · **Base:** `15c40a36` · **Worktree:** `.worktrees/worker-489-r02-account-model`
**Timeline:** `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · SQLite 3.51.3
**Deliverables (only two new files):** this handoff + `reports/evidence/v10-r02-account-consent-revocation-model-analysis-2026-12-23.json`
**Inputs:** w411 `v10-r02-account-manifest-proof.md`, w398 `v10-r02-runtime-manifest-proof.md`, w420 `v10-r02-authoritative-restore-verifier.md`, `isolatedRestoreService.js`, `restoreEvidenceAdapter.js`, `restoreDrill.js`, `encryptedBackup.js`, `v7ContextBackup.js`, account/revocation migrations and `accountMigration.js`.

---

## 1. Bottom line

| Question | Answer at base `15c40a36` |
|---|---|
| Exact residual blockers | **2**, both `restoreDrill/account_manifest_missing`: one for `sourceBefore.account` (absent) and one for `targetAfter.account` (absent). Everything else (runtime included) is `ok`. |
| Can the sealed caller-supplied helper close them? | **No.** It is an explicitly opt-in, explicitly *caller-supplied* contract with self-declared `provenance.productModel:'absent'` and an unkeyed SHA-256 seal. Its contract-only "pass" in w411 is a diagnostic, not product evidence. |
| Why is there no honest value? | The product persists no account-scoped consent state or consent epoch, no account-scoped revocation epoch/list, and the isolated full-DB backup/restore deliberately removes every account row (restored target has **0** accounts). No product source exists for `accountId`/`consentEpoch`/`revocationEpoch`/`revoked[]`. |
| Can the blockers be addressed? | **Yes, but only after a product decision and future code**: persist a minimal account-scoped security ledger (consent + revocation epochs + revocation subjects + digest manifest), let the isolated archive carry *that ledger only* (no accounts/credentials/sessions), and derive the evaluator's `account` from real DB rows via a new product-evidence manifest. |
| If the archive must stay account-free? | Then **both blockers remain permanently**. The evaluator's account contract cannot be met honestly; record BLOCKED (or the owner changes the acceptance contract, which is a policy decision, not a clarification). |
| What does this task change? | Nothing in code or verdict. Only this analysis + evidence JSON. `W350-R02-RESIDUAL` stays OPEN; runtime wiring (route/UI/app.js) is still absent. |

**The central distinction:** `account_manifest_missing` is an **evidence-contract** signal, not a failed restore. Closing it requires *product state the product does not have*, not a better adapter, a new seal, or a looser evaluator.

---

## 2. The exact R02 final blocker (verified at `15c40a36`)

### 2.1 The evaluator's exact requirement

`packages/shall-product/src/restoreDrill.js`:

- `normalizeAccount(container, side, add)` (lines 1667–1715) reads `container.account`. If it is absent, it adds **`account_manifest_missing`** and returns `null`. It requires a non-empty `accountId`, non-negative safe-integer `consentEpoch`, non-negative safe-integer `revocationEpoch`; `revoked` is optional (undefined = `[]`) but must be an array of non-empty strings / `{id|subject}` objects if present.
- `checkSecurity(input, add)` (lines 1717–1771) calls `normalizeAccount` exactly twice: on **`input.sourceBefore`** (`side:'sourceBefore'`) and on **`input.targetAfter`** (`side:'targetAfter'`). These are the **only two** missing-manifest sites → exactly **2** blockers.
- If both exist it then enforces: same `accountId` (`account_mismatch`), `restored.consentEpoch >= source.consentEpoch` (`consent_epoch_regressed`), `restored.revocationEpoch >= source.revocationEpoch` (`revocation_epoch_regressed`), and every `source.revoked` id still present (`revocation_lost`). Advancing an epoch / adding revocations is allowed.
- `sourceBefore` and `sourceAfter` must digest identically (lines 759–765), so any account value attached to `sourceBefore` must be attached identically to `sourceAfter`; otherwise `original_changed` is added. w411's helper attaches the source account to both for that reason.
- blocker codes are emitted with the `restoreDrill/` prefix; the proof-test diagnostic groups by suffix showing `{"account_manifest_missing":2}`.

Shape the evaluator wants (both sides):

```json
{ "accountId": "<stable non-empty string>", "consentEpoch": 0, "revocationEpoch": 0, "revoked": [] }
```

### 2.2 What is actually true at `15c40a36`

| Check | State at base |
|---|---|
| `sourceBefore.account` | **absent** — adapter deliberately omits it; service emits no account manifest |
| `targetAfter.account` | **absent** — same |
| `report.securitySnapshot.accountId` / `consentEpoch` / `revocationEpoch` | typed **`null` / `null` / `null`** with `unavailableFields` reasons (`isolatedRestoreService.js` 1805–1822) |
| `report.accountManifest` / `report.accountEvidence` | **does not exist** |
| `restoreDrill` verdict | **`blocked`**, 2 blockers: `restoreDrill/account_manifest_missing` ×2 |
| `checks.security.ok` | `false` |
| every other check including `checks.runtime.ok` | `ok` (w398 sealed runtime manifest + w420 authoritative target verification) |
| isolated archive envelope `accountId` | `null`; `verifyArchiveInternal` rejects any archive that carries an account id (`isolatedRestoreService.js:1126`) |
| restored target `shall_accounts` rows | **0** (source has 2 in the w411 fixture; all account rows are excluded) |

Re-run at this base (this worktree):

- `node --test --test-reporter=spec apps/local-runtime/test/v10-r02-account-manifest-proof.test.js` → **9 tests, 9 pass, 0 fail**; diagnostics: `REAL runtime verdict: blocked (2 blockers: {"account_manifest_missing":2}); account evidence absent in product schema`.
- `node --test --test-reporter=spec apps/local-runtime/test/v10-r02-authoritative-restore-verifier.test.js` → **1 test, 1 pass, 0 fail**; test name states "real verdict stays blocked with exactly 2 account blockers".

### 2.3 The two blockers are different work

| Blocker | What it would take to produce it honestly |
|---|---|
| `sourceBefore.account` (1) | A product-persisted account security state read from the **actual source DB** before restore: stable account id, consent epoch, revocation epoch, revoked subjects. The evaluator already has source DB access via caller-collected manifests; the missing thing is the product rows. |
| `targetAfter.account` (1) | The **restored target DB** must contain the same product account security state (or a verifier-anchored product manifest the restored target actually attests). The isolated archive currently strips every account row and rejects account-bound archives, so the target has nothing to read. This is an archive-policy decision first (see §6.1, OD-1). |

Fixing only the source side would leave the verdict `blocked` with 1 blocker (`targetAfter`). There is no way to get both from the existing archive.

---

## 3. Why the sealed caller-supplied account helper is not product proof

`apps/local-runtime/src/restoreEvidenceAdapter.js` (lines 600–842) contains a pure, opt-in contract:

- `RESTORE_EVIDENCE_ACCOUNT_MANIFEST_SCHEMA = 'shall.isolated-full-restore.account-manifest.v1'`, with `provenance = { evidenceSource: 'caller-supplied', productModel: 'absent' }`.
- `createSealedAccountManifest({account, side, actualManifest})` seals a caller-provided account snapshot bound to the caller-collected manifest (`profileId` + `accountEvidenceBindingDigest`).
- `verifyServiceAccountManifest(...)` checks schema/version, the exact `caller-supplied` + `productModel:'absent'` provenance, an unkeyed SHA-256 seal over `canonicalJson(manifest without seal)`, account field validity, the expected `side`, and the binding.
- `applyVerifiedServiceAccountManifests(input, {sourceManifest, targetManifest, acknowledgeProductModelAbsent:true})` is **never called by `mapServiceRestoreToDrillInput` / `evaluateServiceRestoreEvidence` / the default flow**. It requires the caller to explicitly acknowledge the product model is absent and otherwise returns the input unchanged.
- `open`/`verify`/`apply` reject on any problem and leave `account` absent → evaluator stays blocked 2.

The w411 proof test's "contract-only pass" (tamper → seal mismatch; validly sealed account values → evaluator contract passes) **only exercises the evaluator/adapter logic**. It does not make the values product evidence.

| Property | Caller-supplied helper | What genuine product proof would need |
|---|---|---|
| Source of values | the caller's function argument | persisted product rows written by a product transition |
| Provenance | **self-declared** `caller-supplied` / `productModel:'absent'` | product-derived, e.g. `product-db` / `productModel:'present'`, read by the product |
| Seal | unkeyed SHA-256 over canonical JSON — anyone can recompute; **not a signature** | the seal is only an integrity/consistency check; a verifier must re-derive values from the actual DB/rows at verification time (as w420 does for the runtime manifest) |
| Binding | to the caller-collected manifest digest; that manifest is itself caller-supplied | to the real source/target DB and the actual restore audit chain; re-read the DB after restore |
| Default path | not called; explicit acknowledgement required | default adapter must obtain it without any "product model absent" acknowledgement |
| Can the evaluator tell it is synthetic? | **No** — `normalizeAccount` only compares values; it cannot authenticate | provenance/schema must be rejected unless the product evidence path produced it; the verifier must independently recompute |
| Epistemic status | contract fixture / diagnostic only | usable as evidence only after product state exists and is independently re-derived |

**Conclusion:** calling `applyVerifiedServiceAccountManifests(..., { acknowledgeProductModelAbsent: true })` on real receipts to flip the verdict would be **fabricating evidence** (a caller-chosen accountId/epochs). w411 already says the test pass is "NOT product proof and NOT an R02 qualification". Setting `revoked:[]`, `consentEpoch:0`, `revocationEpoch:0` to satisfy field presence with no semantics would be equally hollow.

Nothing in this analysis upgrades that helper. A future product-evidence manifest must **not** be the v1 caller-supplied schema/provenance; v1 should stay rejected in the default path.

---

## 4. What the product actually has at `15c40a36`

### 4.1 Account schema and lifecycle (migration `0062_v64_accounts_identity.sql`)

| Table | Relevant columns / facts |
|---|---|
| `shall_accounts` | `id TEXT PK` (deterministic `acc_<users.id>` backfill), `user_id UNIQUE → users(id)`, `status CHECK IN ('active','suspended','disabled')`, `created_at`, `updated_at` |
| `shall_account_identities` | issuer/subject linkage (`UNIQUE(issuer,subject)`); no email identity key |
| `shall_account_memberships` | `status IN ('active','suspended','revoked')`, `revoked_at` |
| `shall_account_membership_roles` | role grants |
| `shall_account_sessions` | hash-only token, idle/absolute expiry, `revoked_at`, `revoked_reason` |
| `shall_account_owner_proofs` | one-time owner proof hashes |
| `shall_account_migration_claims` | claim state (`pending`,`linked`,`rolled_back`,`aborted`), rollback fields |
| `shall_account_migration_audit` | **only** the migration-specific audit (`proof_issued`,`claim_prepared`,`link_committed`,`link_rolled_back`), append-only triggers |

Facts that matter for a future epoch model:

- There is **no `deleted` lifecycle state and no account delete path** found in the code (`DELETE FROM shall_accounts` does not appear). There is no tombstone. A deleted account cannot be represented today.
- `ensureAccountForUser` (`packages/shall-product/src/accountMigration.js:687`, `UPDATE shall_accounts SET status = ? ...` at line 697) **derives account status from `users.status` on every call**. If a revocation/consent model is added only via `shall_accounts.status`, this path could flip such an account back to `active`; a future model must make its own terminal/consent state authoritative over this projection.
- Sessions and account rows are identity/session data; they are **excluded** from the isolated full-DB archive (below). Revoking a session is **not** an account consent/revocation epoch.
- `audit_events` (generic) has no hash chain and no append-only triggers; `shall_account_migration_audit` has append-only triggers but its `event` CHECK only allows the four migration events, so it cannot carry consent/revocation events without a non-additive table rebuild.

### 4.2 Consent

- The only "consent" concept is the **capture preview** state machine (`captureService.js` / `capturePolicy.js`): a per-preview, **in-memory** `previewed → … → consented → dispatched/revoked/expired` flow. It is not persisted, not account-scoped, not an epoch, and is lost on restart. It must not be repurposed.
- A schema probe over a fresh DB after all 67 migrations (169 tables including `schema_migrations`; **168 data tables**) finds **zero table names or column names matching /consent|epoch/i**. There is no consent history table, no consent revocation record, no consent epoch counter.
- **There is therefore no honest `consentEpoch` value today.**

### 4.3 Revocation and epochs

| What exists | Scope / semantics | Why it is not the R02 field |
|---|---|---|
| `workforce_settings` key `v7.backup.state.v1` ledger: `security.epochs.{access,device,publication}` | three **domain** epochs for the V7 backup path; `normalizeSecurityMetadata` (`encryptedBackup.js:595`) rejects unknown fields/domains | **not** one account revocation epoch; **no consent epoch at all**; repurposing is forbidden |
| ledger `security.revoked[]` (ids such as `device:d1`, subject `d1`) | device / domain revocations; `resolveSecurity` merges revoked `devices` rows | not an account-scoped revocation list; IDs `device:<id>` are a different namespace from account subjects |
| record-level `revoked_at` columns | `devices`, `sessions`, `shall_account_sessions`, `remote_sessions`, `shall_account_memberships`, `shall_resource_shares` (+audit), `permission_grants`, `handoff_packages`, `spending_authorizations`, … | per-record, multi-scope; not a single account-scoped, monotonic, append-only list |
| `shall_accounts.status` | `active`/`suspended`/`disabled` (no `deleted`) | no epoch, no tombstone, can be re-derived by `ensureAccountForUser` |

**There is no account-scoped revocation list or `revocationEpoch` today.** Neither the three domain epochs nor capture consent can be honestly relabelled as the R02 account fields.

### 4.4 Account handling by backup/restore path — three different stories

| Path | What it does with accounts | Evidence available | Relevance to R02 |
|---|---|---|---|
| **Isolated full-DB service** (`isolatedRestoreService.js`) | `EXCLUDED_IDENTITY_AND_SESSION_TABLES` (12 tables incl. `shall_accounts`, identities, memberships, sessions, owner proofs, migration claims/audit, `sessions`, `invites`, `pairing_tokens`, `remote_sessions`) and `EXCLUDED_ACCOUNT_DEPENDENT_TABLES` (`shall_resource_shares`, `shall_resource_share_audit`) are **emptied** from the snapshot; restore refuses non-empty excluded tables; **rejects any archive with envelope `accountId` non-null** (`:1126`); `securitySnapshot` account fields are typed null | real restore succeeds with **0 restored account rows**; no account manifest emitted | **This is the path that produces the 2 blockers.** |
| **V7 encrypted context backup** (`v7ContextBackup.js` → `encryptedBackup.js`) | safe JSON snapshot excludes only `pairing_tokens`, `sessions`, `shall_account_sessions`, `shall_account_owner_proofs`, `remote_sessions`, `invites`; **`shall_accounts`, identities, memberships, migration claims/audit remain in the snapshot** (w350 finding **V10-R02-F06**); envelope `accountId = ownerUserId` = **bootstrap owner's legacy `users.id`** (`:1106`; preview checks `expectedAccountId`, `:1001`); has the three domain epochs | snapshot is a redacted JSON artifact, not a full restore source; no consent epoch, no account revocation epoch | **Not account-free** (F06) and its `accountId` is a legacy user id, not `shall_accounts.id`. Cannot be used for `restoreDrill.accountId`. |
| **Legacy full-DB backup** (`packages/shall-backup` `createBackup`) | includes every table incl. sessions and all account tables (w350 finding **V10-R02-F08**), no security gate | not the additive isolated-restore candidate | different path; not R02 evidence |

**So "the encrypted backup excludes accounts" is true only for the isolated full-DB path.** The V7 safe snapshot still contains account/identity linkage rows and an account ownership tag. Any new account security ledger must also be classified for the V7 snapshot — do not assume it is automatically redacted.

### 4.5 Structural constraints a future model must respect (from the code)

1. **New tables are auto-included in the isolated archive.** `createFullDatabaseBackup` snapshots the DB and only removes the explicit `EXCLUDED_TABLE_ROWS`. A new `shall_account_security_state`/revocation table is included unless it is added to that list. Adding it to the exclusion list would strip the row the evaluator needs → target evidence impossible.
2. **A SQL foreign key from the new security table to `shall_accounts` breaks the snapshot.** `applyExcludedTablePolicy` (`isolatedRestoreService.js:437`) deletes `shall_accounts` rows (and the other excluded tables), then runs `PRAGMA foreign_key_check` (`:455`) and throws `DB_FOREIGN_KEY_VIOLATION` on any dangling reference. If the security rows are kept while accounts are removed, the new table cannot have an FK to `shall_accounts`; a FK between the new security tables themselves is fine. Integrity must be enforced by the service/transaction (and, if desired, by a live-DB trigger that is harmless in a restored target).
3. **The archive envelope must stay account-free in the existing sense.** `verifyArchiveInternal` rejects envelope `accountId != null` (`:1126`). The product account evidence would be in DB rows + its own manifest inside the encrypted archive/report — **not** the envelope ownership tag.
4. **Evaluator account scope is a single account object per side.** There is no per-row list. A profile with multiple accounts (the w411 fixture has two `shall_accounts` rows) must choose an explicit scope/aggregate or the evaluator contract must change (OD-3).
5. **`sourceBefore`/`sourceAfter` digest equality** means any account attached to sourceBefore must be attached identically to sourceAfter (w411 helper already does this).
6. **Seals are unkeyed SHA-256 consistency checks** everywhere in this path (runtime manifest, account manifest, restore-audit chain). They are not signatures. Verification must also **re-read actual state** (as `verifyRestoreRuntimeManifest` / w420 does) or the seal is only a self-consistent rewrite barrier (W414-F5).

---

## 5. What a genuine product model must satisfy

A future model is only "product evidence" if all of these hold:

1. **Persisted product state**, created by a versioned migration, not a caller argument or fixture.
2. **Account-scoped**, stable id derived from the product account (`shall_accounts.id` or an explicitly defined scoped ref), with an explicit decision for multi-account installations.
3. **Consent epoch**: an integer that advances, transactionally with the real consent transition, on every grant/withdraw; never decreases through restore; has an honest definition of what "consent" means (today none exists).
4. **Revocation epoch**: an integer that advances transactionally on every account-scoped revocation transition; never decreases through restore.
5. **Append-only revocation list** of subject ids that never shrinks through restore; revoked/deleted states are terminal and never resurrect as active.
6. **Carried by the restore evidence**: the restored target must actually contain the state (or a verifier-anchored product manifest bound to it), so `targetAfter.account` can be read from real rows after restore. The evaluator stays untouched.
7. **Derived by the product, not the caller**: default adapter path must not consume caller-supplied values; it reads/re-verifies the actual source and restored target DB rows.
8. **Fail closed**: missing/unknown/tampered evidence ⇒ `account_manifest_missing` (or the new verifier's fail-closed blocker) remains; never zero-fill.
9. **Does not repurpose** the capture consent state, the three backup domain epochs, `sessions.revoked_at`, `shall_accounts.status`, or arbitrary `epoch` fields (e.g. client auth epoch, autoTeam epoch).
10. **Auditable**: transitions append immutable audit records; restore side records what evidence was verified.

---

## 6. Proposed minimal safe design (proposed only — **not implemented here**)

> **Nothing in this section is applied.** No migration exists, no table is created, no adapter mapping is changed. The names below are proposals for an implementing lane and its owner decision.

### 6.0 First: owner policy decision (blocks all implementation)

**D1 (recommended if R02 is to become honestly addressable):** keep `shall_accounts` and all identity/session/share rows excluded, and allow the isolated full-DB archive to carry **only a minimal, non-credential account-security ledger** (per-account security state + account-scope revocation subjects + audit/digest evidence). No identities, credentials, sessions, owner proofs, memberships, shares, or plaintext profile data beyond the existing allowlist.

**D2 (status quo):** keep the isolated archive account-free. Then the account fields stay unavailable, the 2 blockers **remain**, and R02/C4 cannot be qualified. A policy change to the evaluator's account contract (e.g. "account-free restore is acceptable") would be a separate owner decision and is **not** in this design.

The rest of §6 assumes D1 is approved.

### 6.1 Tables / columns (illustrative DDL only — not a migration file)

Migration name/path is **not allocated here**. Existing head is `0067_v66_schedules`; the implementing lane needs the next free prefix allocated by the Lead (other lanes may own it). Additive only, `IF NOT EXISTS`, no edits to prior migrations.

**A. `shall_account_security_state` — current per-account security state (permanent row, tombstone by design, no FK to `shall_accounts` — see §4.5/2)**

```sql
CREATE TABLE IF NOT EXISTS shall_account_security_state (
  account_id TEXT PRIMARY KEY CHECK (length(trim(account_id)) > 0), -- shall_accounts.id (or an explicitly chosen account_ref)
  lifecycle_state TEXT NOT NULL
    CHECK (lifecycle_state IN ('active','suspended','disabled','revoked','deleted')),
  consent_state TEXT NOT NULL DEFAULT 'not_recorded'
    CHECK (consent_state IN ('not_recorded','granted','withdrawn')),
  consent_epoch INTEGER NOT NULL DEFAULT 0 CHECK (consent_epoch >= 0),
  revocation_epoch INTEGER NOT NULL DEFAULT 0 CHECK (revocation_epoch >= 0),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at TEXT NOT NULL
);
```

- The row is **never deleted** and survives account deletion (tombstone).
- `lifecycle_state` mirrors/authorises the account's security lifecycle; it does not replace `shall_accounts.status` for general UI, but a terminal value must win over the legacy status projection (§4.1).
- `consent_state='not_recorded'` for backfilled accounts — migration must **not** fabricate "granted" consent.
- No FK to `shall_accounts`; internal FK from revocation to this table is fine.

**B. `shall_account_revocation` — append-only account-scope revocation subjects**

```sql
CREATE TABLE IF NOT EXISTS shall_account_revocation (
  account_id TEXT NOT NULL REFERENCES shall_account_security_state(account_id) ON DELETE RESTRICT,
  subject_ref TEXT NOT NULL CHECK (length(trim(subject_ref)) > 0),
  revoked_at TEXT NOT NULL,
  reason_code TEXT NOT NULL
    CHECK (reason_code IN ('consent_withdrawn','account_revoked','account_deleted')),
  PRIMARY KEY (account_id, subject_ref)
);
CREATE TRIGGER IF NOT EXISTS trg_shall_account_revocation_no_update
BEFORE UPDATE ON shall_account_revocation
BEGIN SELECT RAISE(ABORT, 'shall_account_revocation is append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_shall_account_revocation_no_delete
BEFORE DELETE ON shall_account_revocation
BEGIN SELECT RAISE(ABORT, 'shall_account_revocation is append-only'); END;
```

- Revocation subjects are **stable strings** (the product's account/subject ids, or an explicitly documented pseudonymous ref; see OD-4). `revoked[]` in the manifest is the sorted set of `subject_ref` for that account.
- Keep this list **account-scope only**; if the owner wants device/other revocations included, that is a separate scope decision (OD-8) — do not silently merge the domain ledger.

**C. `shall_account_security_audit` — append-only transition audit (reuse the `shall_account_migration_audit` trigger pattern)**

```sql
CREATE TABLE IF NOT EXISTS shall_account_security_audit (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  account_id TEXT NOT NULL,
  actor TEXT NOT NULL,                 -- authenticated actor id or 'system'
  action TEXT NOT NULL CHECK (action IN
    ('consent_granted','consent_withdrawn','account_suspended','account_reinstated',
     'account_revoked','account_deleted')),
  consent_epoch_before INTEGER NOT NULL,
  consent_epoch_after INTEGER NOT NULL,
  revocation_epoch_before INTEGER NOT NULL,
  revocation_epoch_after INTEGER NOT NULL,
  detail_digest TEXT NOT NULL CHECK (length(detail_digest) = 64)  -- sha256 of canonical detail; no raw free text/secrets
);
-- + BEFORE UPDATE / BEFORE DELETE triggers that RAISE(ABORT)
```

- Written in the **same transaction** as the state/revision change. `audit_events` is generic and has no append-only triggers, so it is not sufficient as the authoritative record (a summary mirror is optional).
- No secrets, raw tokens, free-text emails or free-text reasons in `detail_digest`'s canonical detail.

**D. Digest manifest — derived evidence, not a duplicate state table**

The minimal option is to compute the digest at emission/verification time from the rows (no extra table). If the owner wants tamper-evident history inside the DB, an **optional** append-only `shall_account_security_manifest(account_id, revision, digest, recorded_at, PRIMARY KEY(account_id,revision))` journal can record the per-revision digest; that is hardening, not required for the first honest manifest.

**Enforced monotonicity / non-resurrection triggers (illustrative):**

```sql
CREATE TRIGGER IF NOT EXISTS trg_shall_account_security_state_no_delete
BEFORE DELETE ON shall_account_security_state
BEGIN SELECT RAISE(ABORT, 'shall_account_security_state rows are permanent'); END;

CREATE TRIGGER IF NOT EXISTS trg_shall_account_security_state_monotonic
BEFORE UPDATE ON shall_account_security_state
WHEN NEW.account_id <> OLD.account_id
  OR NEW.consent_epoch < OLD.consent_epoch
  OR NEW.revocation_epoch < OLD.revocation_epoch
  OR NEW.revision <= OLD.revision
BEGIN SELECT RAISE(ABORT, 'account security epochs/revision must not regress'); END;

CREATE TRIGGER IF NOT EXISTS trg_shall_account_security_state_consent_epoch
BEFORE UPDATE OF consent_state ON shall_account_security_state
WHEN NEW.consent_state <> OLD.consent_state AND NEW.consent_epoch <= OLD.consent_epoch
BEGIN SELECT RAISE(ABORT, 'a consent-state transition must advance consent_epoch'); END;

CREATE TRIGGER IF NOT EXISTS trg_shall_account_security_state_terminal
BEFORE UPDATE OF lifecycle_state ON shall_account_security_state
WHEN OLD.lifecycle_state IN ('revoked','deleted') AND NEW.lifecycle_state <> OLD.lifecycle_state
BEGIN SELECT RAISE(ABORT, 'revoked/deleted account state is terminal'); END;
```

(`account_revoked` / `account_deleted` transitions must also advance `revocation_epoch` and insert the matching revocation row; enforce in the service transaction, and optionally add a trigger for the epoch bump.)

### 6.2 Epoch transition rules (the definition is an owner decision — see OD-2/OD-5)

| Product event | lifecycle_state | consent_state | consent_epoch | revocation_epoch | revocation row |
|---|---|---|---|---|---|
| account created / migration backfill | active / mapped | `not_recorded` | 0 (no increment) | 0 | none |
| explicit consent grant | unchanged | granted | **+1** | unchanged | none |
| consent withdrawn | withdrawn | **+1** | **+1** (if treated as revocation; owner decides) | add `consent_withdrawn` subject | |
| account suspended | suspended | unchanged | unchanged (or +1 — owner) | unchanged | optional |
| account reinstated (only if not terminal, consent granted) | active | unchanged | unchanged | unchanged | none |
| account revoked | revoked (terminal) | unchanged | unchanged | **+1** | add `account_revoked` |
| account deleted | deleted (terminal) | unchanged | unchanged | **+1** | add `account_deleted` |
| session/device/share revocation | unchanged | unchanged | unchanged | **unchanged by default** (separate domains; OD-8) | separate record |

- Every increment and the matching audit row are in **one SQLite transaction** (SQLite single-writer; `BEGIN IMMEDIATE` or the service's existing transaction helper).
- `consentEpoch`/`revocationEpoch` are **per-account monotonic counters**; the evaluator compares restored vs source per manifest. A restore can never set them lower (see §6.4).
- Do not add epoch increments to paths that are not account-scoped transitions (would make the number meaningless). Do not derive epochs from counts of unrelated rows.
- `ensureAccountForUser` and any status projection must not re-activate a `revoked`/`deleted`/`consent_state='withdrawn'` account (fix in that lane).

### 6.3 Account evidence manifest (product-source v2, proposed)

Keep the w411 v1 caller-supplied schema **rejected in the default path**. Add a new product-source manifest, e.g. schema `shall.isolated-full-restore.account-manifest.v2` (name to be finalised):

```json
{
  "schema": "shall.isolated-full-restore.account-manifest.v2",
  "version": 2,
  "provenance": { "evidenceSource": "product-db", "productModel": "present" },
  "side": "source | target",
  "account": { "accountId": "<stable id>", "consentEpoch": 0, "revocationEpoch": 0, "revoked": ["<subject_ref>", "..."] },
  "evidence": {
    "stateTable": "shall_account_security_state",
    "stateRows": 1,
    "stateRowsDigest": "<sha256(canonicalJson(selected state rows))>",
    "revocationTable": "shall_account_revocation",
    "revocationRows": 1,
    "revocationRowsDigest": "<sha256(canonicalJson(selected revocation rows))>",
    "evidenceDigest": "<sha256(canonicalJson({schema, side, account, stateRowsDigest, revocationRowsDigest}))>"
  },
  "binding": { "profileId": "<collected manifest profileId>", "evidenceDigest": "<sha256(canonicalJson(actual collected manifest projection))>" },
  "seal": { "algorithm": "sha256", "canonicalization": "canonicalJson", "digest": "<hex64 over manifest without seal>" }
}
```

- `account.accountId` should be the product account id the owner chose (OD-3/OD-4), **not** `ownerUserId` and **not** the encrypted-envelope `accountId` (which is the legacy user id in the V7 path).
- `evidenceDigest`/`stateRowsDigest` are consistency bindings, not authentication. Unkeyed seals cannot stop a fully consistent rewrite.
- The **adapter must not trust the manifest**. Like w420's runtime path, it must re-read the actual source DB and the actual restored target DB (a new `verifyRestoreAccountEvidence({targetDir, ...})` should re-derive state/revocations from disk after verifying the audit chain) and compare rows, counts, digests and the normalized account values; the service should also re-derive before emitting. Any mismatch → manifest rejected → `account` omitted → the evaluator blocks.
- New provenance/schema is rejected by the existing v1 verifier (`account_manifest_schema_unknown`), so no accidental acceptance.
- Do not reuse the v1 `applyVerifiedServiceAccountManifests` path in the default flow; keep it as diagnostic/fixture only (or remove it later — OD-11).

### 6.4 Restore semantics (the safety core)

1. **What goes into the archive.** Under D1: only `shall_account_security_state`, `shall_account_revocation`, `shall_account_security_audit` (and optional manifest journal) are added to the acceptable account-scope payload. `shall_accounts`, identities, memberships, sessions, owner proofs, claims/audit, shares remain excluded exactly as today. Envelope `accountId` stays **null** (the account evidence lives in DB rows + its own manifest, not in the ownership tag).
2. **Preflight gate (fail closed).** Before creating the isolated target, compare the archive's account security ledger with the host's **current** ledger (the same product source):
   - account id/scope mismatch → refuse (`account_scope_mismatch` or equivalent);
   - archive `consent_epoch` < current → refuse (consent regression);
   - archive `revocation_epoch` < current → refuse (revocation regression);
   - any current account revocation subject missing from the archive → refuse (revocation lost);
   - archive schema has no security rows (old backup / pre-model backup) → **refuse as lacking account evidence** (or at minimum keep the drill blocked; do not synthesize rows).
   This is the account-scoped analogue of `evaluateRestoreSecurityGate`, and **does not replace or alter** the existing access/device/publication domain gate. **Recommended: refuse**, not merge-forward (§6.4.3).
3. **No merge-forward by default.** Merging live tombstones into restored rows would change restored data after the archive and break the evaluator's data equality checks; it would need an explicit contract change. Keep restore byte-faithful; refuse stale archives instead.
4. **Restored target evidence.** After restore, read the restored `shall_account_security_state`/`shall_account_revocation` rows (actual DB) and produce `targetAfter.account`. Because the archive is emitted from source rows, a fresh archive gives equal values; the evaluator accepts equal or advancing epochs / superset revocations.
5. **No resurrection.**
   - The restored target has **no `shall_accounts` rows** under this design — no account can be active or log in in the isolated target. The security ledger is tombstone evidence, not an account.
   - `revoked`/`deleted` lifecycle states are terminal; `consent_state='withdrawn'` cannot become `granted` via restore. Activation requires a new explicit, audited product transition (new epoch), never a restore.
   - If a later flow ever restores accounts themselves, it must require fresh authentication/explicit re-activation and re-run the same gate; accounts are **not** restored by this design. Do not use the security state as an authentication record.
   - No automatic promotion of an isolated target can ignore the host's newer ledger; any promotion path must re-query current state and fail closed.
6. **Pending / schema-pending restores.** `migrateOnRestore:false` remains pending/blocked; account evidence must not be emitted as verified for a pending restore (`runtimeManifest` precedent: only a fully verified restore emits verified evidence).
7. **Old backups.** A 67-migration (pre-model) archive has no security tables. If `migrateOnRestore:true` applies the new migration to the restored DB, backfill selects from `shall_accounts` which is empty in the archive → zero security rows → evidence absent → **blocked** (correct fail-closed). Older backups cannot gain account evidence by migration; re-backup after the model exists.
8. **Evaluator untouched.** All `restoreDrill` account checks stay exactly as they are; the adapter maps verified values only. No zero-filling, no dropping a check, no evaluator relaxation.
9. **`account` attachment.** If the adapter attaches source account to `sourceBefore`, attach the same value to `sourceAfter` to preserve the original-unchanged digest comparison (w411 helper's rule). `targetAfter.account` comes from the restored DB.

### 6.5 Audit logging

- Product transitions append a `shall_account_security_audit` row in the same transaction (before/after epochs, actor, action, digest). Append-only triggers; never updated or deleted.
- `audit_events` may get a summary mirror for UI visibility, but it is not the authoritative audit (no triggers/chain).
- Restore: include `report.accountEvidence` (schema/provenance/digests) in the recovery report that the existing receipt hash chain binds; add a verification outcome (ok / blocker code) to the restore audit evidence. The existing `restore-audit/receipts.jsonl` chain must remain verifiable.
- Never log raw tokens, credentials, passphrases or free-text personal data. `detail_digest` covers canonical detail only.
- Record who changed consent/revocation (actor) and when (`updated_at` / `at`); whether to expose consent state in UI is an owner decision (OD-2).

### 6.6 Migration considerations

- **Next free prefix**, allocated by the Lead; do **not** assume `0068` is free. File name illustrative only. Additive `CREATE TABLE/INDEX/TRIGGER IF NOT EXISTS` only; no column/trigger change to existing tables.
- **Backfill** (same migration, `INSERT OR IGNORE`): one `shall_account_security_state` row per existing `shall_accounts` row with epochs `0`, `consent_state='not_recorded'`, `lifecycle_state` mapped `active→active`, `suspended→suspended`, `disabled→disabled`. No fabricated consent; no inferred revocations (`shall_account_revocation` starts empty).
- **No FK to `shall_accounts`** (see §4.5/2) — else the isolated snapshot's post-exclusion `PRAGMA foreign_key_check` fails as soon as rows are included. Internal FKs between the new tables are fine.
- **Do not add the new tables to `EXCLUDED_TABLE_ROWS`** if they must provide target evidence (new tables are otherwise auto-included). This is the explicit policy change D1. The hard-coded exclusion arrays in `isolatedRestoreService.js` / tests ("14 tables") need care: included security tables are not exclusions and must not alter the 15-row exclusion accounting.
- **Runner:** `packages/shall-store/src/migrate.js` wraps each migration in `BEGIN…COMMIT`. New migration must be re-runnable (IF NOT EXISTS) and safe on an empty DB and on a DB migrated from 0067.
- **Schema-version ripple:** many tests hard-code `67` (e.g. `v10-r02-isolated-restore.test.js` asserts schemaVersion/migrations 67 and `SELECT COUNT(*) FROM schema_migrations = 67`; a heuristic grep finds ~68 test files with schema/67 assumptions). The implementing lane must sweep those expectations to the new head; do not edit them in this analysis. w411/w420 tests derive `EXPECTED_MIGRATIONS` from the migration directory, so they adapt automatically.
- **Restore with `migrateOnRestore`:** the migration runs on the restored DB; because excluded `shall_accounts` is empty there, any backfill yields zero security rows for an old archive (honest blocked), while an archive that already carried the model's rows restores identical rows (schema comparison accounts for added tables). `migrateOnRestore:false` stays pending.
- **Rollback:** forward-only. There is no `down` migration. If the feature must be rolled back, leave the tables (old code ignores them) and stop emitting/reading the evidence; do not drop tables or reset epochs. Dropping would destroy the monotonic history and re-open resurrection. Take a normal pre-migration DB backup; verify `PRAGMA integrity_check` + `foreign_key_check` after migration.

### 6.7 Rollback (product + restore)

- Code rollback: old code ignores the new tables; the evidence simply becomes unavailable again → blocked 2 (safe, fail-closed).
- Do not reset `consent_epoch`/`revocation_epoch` or delete revocation rows during rollback — monotonicity and tombstones are the point.
- Restore abort/refusal leaves the live dataDir untouched (existing service guarantee); the preflight account gate is read-only.
- Any future removal of the account model is a data-retention decision (owner), not a drop migration.

### 6.8 Test matrix / failure cases a future lane must add

| # | Case | Expected |
|---|---|---|
| T1 | Fresh DB → migrate to new head | 3 tables exist; existing accounts backfilled with epochs 0/`not_recorded`; `integrity_check` ok, `foreign_key_check` 0; re-running migration is a no-op; `schema_migrations` head increments |
| T2 | 67→new upgrade | existing data untouched; backfill count = `shall_accounts` count; no consent fabricated |
| T3 | Raw SQL epoch decrease | trigger ABORT; `DELETE` on state/revocation/audit | trigger ABORT |
| T4 | Consent grant/withdraw | `consent_epoch` increments exactly once per transition; audit row atomic; audit append-only |
| T5 | Account revoke/delete | `revocation_epoch` increments; revocation row appended; lifecycle terminal; `ensureAccountForUser` cannot set active again |
| T6 | Service/adapter derive from actual DB | v2 manifest `provenance product-db`; values equal actual source/restored rows; re-derivation after changing a row fails closed |
| T7 | Caller-supplied v1 manifest | still rejected in default path (`schema_unknown`/provenance invalid); default verdict untouched |
| T8 | Archive inclusion + FK | archive includes only the security ledger; `shall_accounts` etc. still empty in restored DB; `foreign_key_check` passes; envelope `accountId` remains null |
| T9 | Stale backup | archive consentEpoch or revocationEpoch lower, or current revocation missing → preflight refuses with typed code; no target created |
| T10 | Revoked/deleted account in live state | restore of an older backup cannot make it active; consent withdrawn remains withdrawn; no account rows restored |
| T11 | Cross-account / wrong scope | account id mismatch → `account_mismatch`; blocked |
| T12 | Missing/old evidence | pre-model archive with `migrateOnRestore:true` → zero security rows → `account_manifest_missing` ×2 (not pass); pending restore not verified |
| T13 | Tamper | change a state/revocation row + recompute unkeyed seal → authoritative verifier re-read rejects; epoch decrease → `consent_epoch_regressed` / `revocation_epoch_regressed`; missing revocation → `revocation_lost` |
| T14 | Recovery | after a fresh real restore of a post-model archive, blockers drop 2→0 **only if all other checks are already ok** (synthetic: expected `pass`); independent acceptance still required |
| T15 | Multi-account (per OD-3 decision) | chosen scope behavior covered; no accidental single-account assumption |
| T16 | V7 safe snapshot classification | new tables' rows appear/are redacted per OD-10; documented behaviour asserted |
| T17 | Existing suites | w411/w420/w398/w372 tests + all 42 restoreDrill tests still pass; updated schema-count tests pass |

### 6.9 Security threats and mitigations

| Threat | Why it bites here | Mitigation |
|---|---|---|
| Fabricated account values | caller can supply/ask for any `accountId`/epochs; unkeyed seals are recomputable; evaluator only compares | product rows only; new product-source provenance; reject v1 in default flow; service/adapter re-read actual DB rows and re-derive |
| Stale backup replay resurrects revoked/deleted account or old consent | restoring an old DB returns old epochs/revoked[]; current policy's domain gate does not cover account state | account-scoped preflight gate compares archive vs current host ledger; fail closed on lower epochs or missing revocations; evaluator catches after the fact too |
| Revocation list shrink / delete-then-recreate | revocations are the only memory of a revocation | append-only triggers; state rows permanent; no DELETE; terminal lifecycle guard; no resurrection via restore |
| Account takeover via restore | restoring an older backup could revive sessions/credentials | sessions/identity/credentials stay excluded; accounts are never restored; no account can log in in target |
| PII leak from archive | raw `shall_accounts.id` (`acc_<user id>`) and revocation subjects would now sit in the encrypted archive; V7 safe snapshot already includes account/identity rows (F06); legacy path includes sessions (F08) | encryption is not redaction; decide raw vs pseudonymous refs (OD-4); do not add profiles/identities; fix/classify F06 and F08 separately |
| Confused identifier | encrypted-backup envelope `accountId` is a legacy `users.id` ownership tag; the evaluator wants an account id (and `shall_accounts.id` is `acc_<id>`) | keep them separate; never reuse envelope field as `restoreDrill.accountId`; document naming/rename (OD-9) |
| Replay/reorder/duplicate transitions | duplicate consent grant could double-advance; concurrent writers could lose an increment | transactional state update + audit; unique keys/idempotency; revision CAS/integer monotonic guard; `BEGIN IMMEDIATE` |
| Epoch overflow/wrap | epoch must be safe integer | SQLite 64-bit integers but JS `Number.isSafeInteger` in evaluator; refuse values above MAX_SAFE_INTEGER; keep counters well below |
| Unauthenticated host | all seals/hashes here are unkeyed; consistent rewrite is not prevented | state threat model clearly (W414-F5): evidence checker, not host authentication; authoritative re-read from disk; no cryptographic non-repudiation claimed |
| Confused deputy in runtime wiring | new evidence could be attached by a caller-supplied manifest path | adapter must only attach verified product evidence; no caller-supplied values in default flow; route/UI wiring lane must use the safe default |
| Rollback abuse | reverting code to reset epochs | never reset/tombstone-delete; forward-only; old code → blocked |

### 6.10 How the two blockers become addressable — or stay blocked

**If the owner approves D1 (minimal account-security ledger in the archive):**

- `sourceBefore.account` becomes honestly producible after migration + product transitions exist: the adapter reads the real source DB rows (v2 manifest + re-derivation) and attaches `{accountId, consentEpoch, revocationEpoch, revoked}`.
- `targetAfter.account` becomes honestly producible because the archive now carries the security ledger rows (no accounts/credentials), restore leaves them intact and not excluded, and the adapter reads them from the actual restored target DB. No FK break (see §4.5).
- On a fresh post-model backup/restore with all other checks already ok (they are at base after w420), `checkSecurity` gets equal account ids and epochs and preserved revocations → `checks.security.ok=true` and the synthetic drill could become `pass` with 0 blockers. **Only then**, and only if the test is a real-receipt synthetic drill, independent review accepts it, and runtime wiring exists.
- This task does **not** flip any of that; it only makes it addressable by a future implementing lane.

**If the owner keeps the archive account-free (D2):**

- `sourceBefore.account` cannot be supplied honestly (no rows/epochs); `targetAfter.account` cannot exist (0 restored account rows, archive rejects accountId).
- Both `account_manifest_missing` blockers **remain permanently**. R02/C4 stays unqualified.
- Do **not** substitute caller-supplied values, zero-fill, reinterpret the 3 domain epochs, or change the evaluator without an explicit owner decision. A change of acceptance criteria (e.g. "account-free restore may be accepted") is an owner policy decision outside this design, not an engineering fix.

**Still open regardless (not solved by any account model):** `W350-R02-RESIDUAL` also calls for wiring the additive isolated-restore service/adapter into a route/UI/app.js and rerunning the real-receipt drill. No route/UI wiring exists at `15c40a36`; this analysis did not touch it. So even after the account model is implemented, R02/C4 qualification needs wiring + independent acceptance.

### 6.11 Proposed future lane split (not started here)

1. **Owner decisions** (OD-1…OD-12) recorded before code.
2. **Lane A — product account-security model**: migration + transitions/triggers + audit + `ensureAccountForUser` guard; migration/unit tests.
3. **Lane B — restore evidence**: include the security ledger in the isolated archive per D1; product-source v2 manifest emitted from actual rows + authoritative re-derivation; adapter default mapping (read actual DB, reject caller-supplied); tests incl. real-receipt drill; update schema-67 expectations.
4. **Lane C — wiring**: route/UI/app.js for isolated restore and evidence (separate W350-R02-RESIDUAL work), independent validation.
5. **Independent audit** of the real-receipt drill before any pass/qualification claim.

---

## 7. Findings

| ID | Severity | Finding | Evidence |
|---|---|---|---|
| W489-F01 | info (confirms) | At `15c40a36` the default real-evidence path is still `blocked` with exactly 2 `restoreDrill/account_manifest_missing` (sourceBefore, targetAfter); runtime check ok; no account evidence emitted | re-run of w411 and w420 tests; `restoreDrill.js:1667–1771`; `securitySnapshot` typed nulls |
| W489-F02 | gap | No product account-scoped consent state/epoch exists: 67 migrations, 168 data tables, **0** /consent|epoch/ table/column hits; capture consent is in-memory and per-preview | fresh schema probe; w411 doc; captureService/capturePolicy |
| W489-F03 | gap | No account-scoped revocation epoch/list; only 3 domain epochs, record-level `revoked_at` columns, and `shall_accounts.status` with no terminal tombstone/deletion; `ensureAccountForUser` re-derives status from `users.status` (potential re-activation path) | `encryptedBackup.js:66,595,627`; `0062` migration; `accountMigration.js:687–698`; no `DELETE FROM shall_accounts` |
| W489-F04 | gap | Backup paths disagree on accounts: isolated full-DB excludes 12 identity/session + 2 share tables and rejects envelope accountId (target 0 accounts); V7 safe snapshot retains shall_account/identity rows (F06) and sets envelope accountId=legacy owner `users.id`; legacy full-DB includes everything (F08) | `isolatedRestoreService.js:72–101,1126`; `v7ContextBackup.js:118–122,1001,1106`; w350 doc findings F06/F08 |
| W489-F05 | gap | Caller-supplied sealed v1 helper cannot be product proof: self-declared `productModel:'absent'`, unkeyed seal, opt-in acknowledgement, never in default flow, evaluator cannot authenticate; its contract-only pass is diagnostic | `restoreEvidenceAdapter.js:600–842`; w411 §4–§6/§8 |
| W489-F06 | design constraint | Including account security rows while `shall_accounts` stays excluded requires **no FK to shall_accounts**; `applyExcludedTablePolicy` runs `PRAGMA foreign_key_check` after deleting account rows and would throw. New tables are auto-included unless listed in `EXCLUDED_TABLE_ROWS` | `isolatedRestoreService.js:437–460`, 72–101; snapshot flow |
| W489-F07 | gap | Evaluator account scope is a single account object; a profile may have multiple `shall_accounts` rows → owner must define scope/aggregate or extend contract | `restoreDrill.js:1667–1715`; w411 fixture has 2 accounts |
| W489-F08 | defect-risk | Two different `accountId` notions: encrypted envelope `accountId` = `ownerUserId` (legacy `users.id`) while product account id is `shall_accounts.id` (`acc_<user id>`). Reusing the envelope id as `restoreDrill.accountId` would be wrong | `v7ContextBackup.js:1001,1106`; migration `0062` backfill; `encryptedBackup.js` manifest accountId |
| W489-F09 | defect-risk | The V7 safe snapshot still contains account/identity rows (F06); any new consent/security ledger must be explicitly classified for that path (likely sensitive; owner decision), not assumed account-free | `v7ContextBackup.js:118–122,230`; w350 test/evidence; w350 doc F06 |
| W489-F10 | gap | Additive isolated-restore service/adapter are still not runtime-wired (no route/UI/app.js); `W350-R02-RESIDUAL` remains OPEN beyond the account model | ledger row; w411/w420/w398 docs; no route diff |
| W489-F11 | design constraint | Migration ripple: schema head is `0067`; ~68 test files carry schema/67 assumptions; a new migration lane must sweep them; `migrate` wraps migrations in a transaction | grep; `packages/shall-store/src/migrate.js`; `v10-r02-isolated-restore.test.js` |
| W489-F12 | note | `consentEpoch:0` / `revocationEpoch:0` supplied only to fill fields, with no real consent/revocation semantics, would defeat the purpose even if evaluator-valid. Owner must define what epoch 0 means (e.g. "no consent recorded") and whether it is acceptable | evaluator accepts 0; product has no consent definition |

---

## 8. Open decisions for the owner (before implementation)

| ID | Decision | Options / recommendation |
|---|---|---|
| OD-1 | **Archive inclusion policy** | D1: allow only a minimal account-security ledger (no accounts/identities/sessions/credentials) into the isolated full-DB archive — **recommended to make R02 honestly addressable**. D2: keep archives account-free → blockers stay forever. |
| OD-2 | **Definition of account "consent"** | e.g. explicit account-holder consent to account-scoped backup/restore processing; who grants/withdraws, where shown, what withdrawal means. Initial/backfill state `not_recorded`. Cannot be capture consent. If no consent concept is approved, say so — do not emit a hollow `consentEpoch:0` and call it a model. |
| OD-3 | **Account scope / multi-account** | owner account only; a profile-level security scope aggregating all accounts; or extend evaluator contract. Evaluator takes one `account` object. Recommendation: define the scope explicitly (e.g. owner account, with `revoked[]` carrying account-scope tombstones) and add a multi-account test. |
| OD-4 | **Identifier in the archive** | `shall_accounts.id` (readable, links to legacy user id) vs a documented pseudonymous `account_ref`/HMAC. Hash is pseudonymization, not anonymization. Recommend minimize raw identity if D1 approved. |
| OD-5 | **What increments each epoch** | consent grant/withdraw → consentEpoch (+1 each). revocationEpoch: account revoke/delete (+1); consent withdrawal? suspension? session revoke-all? Recommend account-lifecycle only, explicit table in §6.2. |
| OD-6 | **Lifecycle semantics** | Add `deleted` state? terminal `revoked`/`deleted` and no reactivation? map existing `disabled` how? should suspended/disabled restore as non-active? Recommend only `active` + consent granted + not revoked may ever activate; never on restore. |
| OD-7 | **Stale backup policy** | refuse restore when archive epochs/revocations are older than current (recommended, aligns with existing domain gate) vs merge-forward reconciliation (needs evaluator/contract change; not minimal). |
| OD-8 | **Revocation list scope** | account-lifecycle tombstones only (recommended, matches "account revocation") vs include device/session/share/domain revocations in `revoked[]` (large change; must not silently relabel the 3 domain epochs or device ledger). |
| OD-9 | **Envelope `accountId` naming/ownership** | keep the legacy `users.id` ownership tag as-is, rename it, or add a separate account field; do not conflate with the evaluator accountId. Existing V7 backups must stay verifiable. |
| OD-10 | **Redaction in the other backup paths** | what to do with F06 (V7 safe snapshot retains account/identity rows) and F08 (legacy full DB includes sessions) — classify the new security ledger (include/redact/exclude) and decide whether to fix those findings as part of this model or separately. |
| OD-11 | **Fate of the w411 caller-supplied helper** | keep as exported diagnostic/contract fixture with `productModel:'absent'`, or remove after v2. Must never be in the default flow. |
| OD-12 | **Acceptance / qualification criterion + wiring** | If D2, formally record that R02 remains blocked/acceptance changed; if D1, fund the route/UI/app.js wiring + independent real-receipt validation that W350-R02-RESIDUAL also needs. Who signs off (independent reviewer)? |
| OD-13 | **Audit/PII details** | audit retention (append-only forever?), actor identity format, whether consent/revocation is shown in UI, consent text/versioning. |

---

## 9. Verification, evidence and limits (this worktree)

| Check | Result |
|---|---|
| Worktree / branch / base | `.worktrees/worker-489-r02-account-model` · `swarm/v10-r02-account-consent-model-analysis` · `15c40a3648baa239cc86149607c90b345403703e` |
| `node --test --test-reporter=spec apps/local-runtime/test/v10-r02-account-manifest-proof.test.js` | tests 9 · pass 9 · fail 0; diagnostic: `REAL runtime verdict: blocked (2 blockers: {"account_manifest_missing":2}); account evidence absent in product schema`; contract-only pass marked NOT product proof |
| `node --test --test-reporter=spec apps/local-runtime/test/v10-r02-authoritative-restore-verifier.test.js` | 1 test · pass · blocked with exactly 2 account blockers |
| Fresh schema probe (temp DB, all 67 migrations) | migrations 67 · tables incl. `schema_migrations` 169 · data tables 168 · `/consent|epoch/` table/column hits **0** |
| `node scripts/secret-scan.mjs` | see evidence JSON `verification.secretScan` (run after the two new files; expect 0 findings) |
| `git diff --check` | clean (see evidence JSON) |
| Full suite | **not run** for this read-only analysis (no source/test change; targeted baseline tests only) |
| Commit | only the two NEW files staged and committed; no existing file modified |

**Limits / not claimed:**

- Analysis and design only; **no code, migration, schema, adapter, service, route, UI, test or app.js change**. Nothing here closes or moves the evaluator verdict.
- Evidence is grounded in the base `15c40a36` tree and w398/w411/w420 docs plus re-run tests; no independent validation of a new model exists.
- All fixtures/tables/probes are synthetic temp-only; no real account, owner runtime, Kiorly data, network, or secret was touched. No real account/identity value is reproduced in the doc or evidence.
- Table/column/migration/file names in §6 are **proposed**; the migration prefix is unallocated and owner decisions are unresolved. SQL is illustrative, not applied or executed.
- The proposed design does **not** prove a synthetic drill must pass: that requires the future implementation, all other checks still ok, independent acceptance, and the still-missing runtime wiring.
- `W350-R02-RESIDUAL` stays OPEN and the high-findings ledger was **not edited** (only two files were in scope).
- Seals/hashes in this path are unkeyed consistency checks, not signatures; no cryptographic non-repudiation or host authentication is claimed.

---

## Appendix A — key source anchors at `15c40a36`

| Concern | File / lines |
|---|---|
| Account requirement + blocker | `packages/shall-product/src/restoreDrill.js:1667–1715` (`normalizeAccount`), `:1717–1771` (`checkSecurity`), `:759–765` (sourceBefore/sourceAfter digest) |
| Caller-supplied manifest contract | `apps/local-runtime/src/restoreEvidenceAdapter.js:600–620` (comment), `:622–627` (schema/provenance), `:699–731` (create), `:741–793` (verify), `:808–841` (opt-in apply) |
| Excluded account tables | `apps/local-runtime/src/isolatedRestoreService.js:72–101` (12 + 2 arrays), `:437–460` (`applyExcludedTablePolicy` + `foreign_key_check`) |
| Account-bound archive rejection | `apps/local-runtime/src/isolatedRestoreService.js:1126` |
| Security snapshot typed nulls | `apps/local-runtime/src/isolatedRestoreService.js:1805–1822` |
| Domain epochs + gate | `packages/shall-backup/src/encryptedBackup.js:66` (`REVOCATION_EPOCH_DOMAINS`), `:595–620` (`normalizeSecurityMetadata`), `:627–663` (`evaluateRestoreSecurityGate`) |
| V7 safe snapshot excludes only sessions/tokens | `apps/local-runtime/src/v7ContextBackup.js:118–122` |
| V7 envelope accountId = ownerUserId | `apps/local-runtime/src/v7ContextBackup.js:1106`; preview `:1001` |
| Account schema / statuses | `packages/shall-store/migrations/0062_v64_accounts_identity.sql:16–174` (shall_accounts `:16–22`; sessions `:60–76`; migration audit + triggers `:124–146`) |
| Status projection risk | `packages/shall-product/src/accountMigration.js:687–698` (`ensureAccountForUser`) |
| Migration runner | `packages/shall-store/src/migrate.js` (BEGIN/COMMIT per file) |

**Cross-references:** `v10-r02-account-manifest-proof.md` (w411), `v10-r02-runtime-manifest-proof.md` (w398), `v10-r02-authoritative-restore-verifier.md` (w420), `v10-r02-restore-evidence-contract.md` (w372), `v10-r02-backup-restore-runtime.md` (w350 F06/F08), `HIGH_FINDINGS_REMEDIATION_LEDGER.md` (`W350-R02-RESIDUAL`).
