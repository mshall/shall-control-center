# V10 R02 — account consent/revocation manifest proof (SW-411/R02)

**Status:** `BUILT` · `FIXTURE_TESTED` · `VERIFIED_TEST` — **verdict: the product has no honest account consent/revocation epoch model.** Real accountId / consentEpoch / revocationEpoch / revoked[] values cannot be derived from the actual backed-up or restored product evidence. The real synthetic restore → adapter → restoreDrill verdict therefore **stays `blocked` with exactly 2 blockers: `account_manifest_missing` ×2**. No epoch is repurposed, nothing is fabricated, the service does not emit an account manifest, and **no restoreDrill pass / R02 qualification is claimed**.

What was added is a pure, **explicitly caller-supplied** sealed account-manifest contract (schema, SHA-256 seal over canonical JSON, actual-manifest binding, strict verifier) plus an opt-in adapter helper that is **not called by the default adapter flow**. It exists to document the exact shape a future real product model must emit and to exercise the evaluator contract in synthetic tests. Values are marked `provenance: { evidenceSource: 'caller-supplied', productModel: 'absent' }`.

**Branch:** `swarm/v10-r02-account-consent-revocation-manifest` · **Base:** `f0616518` · **Worktree:** `.worktrees/worker-411-account-manifest`
**Task:** `SW-411/R02` · **Timeline:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0
**Inputs:** w398 doc/test (`v10-r02-runtime-manifest-proof.md`, blocked 2), w372 doc, `apps/local-runtime/src/isolatedRestoreService.js`, `restoreEvidenceAdapter.js`, `packages/shall-product/src/restoreDrill.js` (account checks lines 1667–1771), `packages/shall-backup/src/encryptedBackup.js`, `apps/local-runtime/src/v7ContextBackup.js`, migrations 0062/0064/0067.

## 1. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/src/restoreEvidenceAdapter.js` | Modified **additively** — new sealed account-manifest contract section only: `RESTORE_EVIDENCE_ACCOUNT_MANIFEST_SCHEMA`, `RESTORE_EVIDENCE_ACCOUNT_MANIFEST_VERSION`, `RESTORE_EVIDENCE_ACCOUNT_MANIFEST_PROVENANCE`, `accountEvidenceBindingDigest`, `createSealedAccountManifest`, `verifyServiceAccountManifest`, `applyVerifiedServiceAccountManifests`. `mapServiceRestoreToDrillInput` / `evaluateServiceRestoreEvidence` / `verifyServiceRuntimeManifest` are **unchanged**. |
| `apps/local-runtime/test/v10-r02-account-manifest-proof.test.js` | **NEW** — real restore schema/data inspection; default path stays blocked 2; caller-supplied contract shape; tamper/mismatch/unknown negative controls; resealed-tamper evaluator blocks. |
| `docs/implementation/workstreams/v10-r02-account-manifest-proof.md` | **NEW** — this handoff. |

**Not changed:** `isolatedRestoreService.js` (no honest emission is possible → no contract gap to fill), `packages/shall-product/src/restoreDrill.js` (evaluator untouched), every existing test (blocker expectation 2 is already correct), `app.js`, UI, routes, migrations, dependencies, manifests, indexes. No new file under `restore-audit/`.

## 2. Why real values cannot be derived — actual persisted schema / data flow

Inspected the full 67-migration schema (168 tables) and the real backup/restore flows. There is **no** table or column whose name contains `consent` or `epoch`.

| Evaluator field (`restoreDrill` `normalizeAccount`) | What the product actually persists / flows | Honest verdict |
|---|---|---|
| `accountId` | `shall_accounts.id` (`acc_<user>`) exists only in `0062_v64_accounts_identity.sql:16`; `shall_accounts`, `shall_account_identities`, `shall_account_memberships`, `shall_account_membership_roles`, `shall_account_sessions`, `shall_account_owner_proofs`, `shall_account_migration_claims`, `shall_account_migration_audit` are all in `EXCLUDED_IDENTITY_AND_SESSION_TABLES` (`isolatedRestoreService.js:72`), emptied in the archive, plus the account-dependent share tables (`:93`). `verifyArchiveInternal` rejects an account-bound archive (`:1126`). In the test the source has 2 `shall_accounts` rows, the restored target has **0**. | **No source.** Legacy `users` rows do remain, but `users.id` is not an accountId, and reconstructing `acc_<user id>` from the 0062 backfill rule would synthesize an excluded account row (many users exist; no attested account state). The archive is deliberately not account-bound. |
| `consentEpoch` | No consent table/column anywhere in 67 migrations. The only consent concept is the capture preview state machine (`capturePolicy.js` / `captureService.js`) — in-memory, per-preview `consent`/`revoke`, never persisted, not an account epoch. | **Absent.** |
| `revocationEpoch` | No single account revocation epoch. The only durable epochs are **three domain epochs**: `security.epochs.{access,device,publication}` from `normalizeSecurityMetadata` (`encryptedBackup.js:595-623`; unknown keys rejected). They live in the persisted V7 backup security ledger (`workforce_settings` key `v7.backup.state.v1`, `v7ContextBackup.js`; written through `POST /api/v1/v7/backups/security`, `app.js:8734`). | **Absent; repurposing one/three domain epochs as an account epoch is forbidden.** |
| `revoked[]` | Real revocation evidence exists, but at **domain / record scope**: `devices.state='revoked'` + `devices.revoked_at` (fixture: `d1` revoked, `d2` pending); also `permission_grants.revoked_at`, `handoff_packages.revoked_at`, `spending_authorizations.revoked_at`, and `sessions` / `shall_account_sessions` / `remote_sessions` / `shall_resource_shares.revoked_at` (the account/session/share tables are policy-excluded). `v7ContextBackup.resolveSecurity` (`:686-712`) merges `device:<id>` revocations from revoked `devices` rows into the ledger's `revoked[]`. | **No account-level revoked[] source.** The account manifest's list is account-scoped; the device/ledger list must not be silently re-labelled. |

Other identifiers named `epoch` exist but are unrelated: `v3-client.js` `state.auth.epoch` is a client-side session generation (clears stale responses), and the `autoTeam` ownership `epoch` is a per-plan write-authority counter — neither is account-scoped and neither is a consent or revocation epoch. They were checked and not used.

`report.securitySnapshot` (`isolatedRestoreService.js:1735-1750`) already records the truth: `revocationDomains: ['access','device','publication']`, `revokedIds: ['device:d1']` (the real ledger ids), and typed `accountId: null`, `consentEpoch: null`, `revocationEpoch: null` with `unavailableFields` reasons. The service emits **no** `accountManifest` property. The new test asserts all of this against the actual source and restored SQLite schemas/rows (§5).

**Therefore the branch takes the honest negative path:** no `isolatedRestoreService.js` emission, no adapter auto-mapping, blockers stay 2.

## 3. Deliverable — sealed account manifest contract (caller-supplied only, product model absent)

All helpers are exported from `apps/local-runtime/src/restoreEvidenceAdapter.js`. They are pure (no DB, no filesystem, no service call).

### 3.1 Schema `shall.isolated-full-restore.account-manifest.v1`

```json
{
  "schema": "shall.isolated-full-restore.account-manifest.v1",
  "version": 1,
  "provenance": { "evidenceSource": "caller-supplied", "productModel": "absent" },
  "side": "source | target",
  "binding": {
    "profileId": "<collected manifest profile.profileId>",
    "evidenceDigest": "<sha256(canonicalJson(accountBindingEvidence(manifest)))>"
  },
  "account": {
    "accountId": "<non-empty string>",
    "consentEpoch": 0,
    "revocationEpoch": 0,
    "revoked": ["<subject id>", "..."]
  },
  "seal": { "algorithm": "sha256", "canonicalization": "canonicalJson", "digest": "<hex64>" }
}
```

- `binding` ties the manifest to the **actual collected evidence** on that side. `accountBindingEvidence` = `{ profileId, profilePath, schema, data, files, audit }` of the caller-collected restoreDrill manifest; `account`, `runtime`, `isolated`, adapter-added `excluded`/`excludedData` are excluded from the projection. `profileId` is also checked separately.
- `seal.digest = sha256(canonicalJson(manifest without seal))`, exactly like the w398 runtime manifest. It is an **unkeyed integrity check, not a signature or authentication**.
- `provenance` must be exactly caller-supplied + productModel absent; that is the marker that these values are **not** product evidence.

### 3.2 Exports / behavior

| Export | Behavior |
|---|---|
| `RESTORE_EVIDENCE_ACCOUNT_MANIFEST_SCHEMA` / `_VERSION` / `_PROVENANCE` | Frozen constants above. |
| `accountEvidenceBindingDigest(actualManifest)` | `sha256(canonicalJson({profileId, profilePath, schema, data, files, audit}))`. Any change to actual schema/data/files/audit after sealing invalidates the binding. |
| `createSealedAccountManifest({ account, side, actualManifest })` | Pure fixture/contract helper. Validates account fields, requires `actualManifest.profile.profileId`, normalizes/dedupes/sorts `revoked`, binds to the actual manifest, seals. Throws on invalid account/side/missing profileId. |
| `verifyServiceAccountManifest(manifest, { side, actualManifest })` | → `{ ok, problems, account }`. Requires known schema+version, exact provenance, valid SHA-256 seal, valid account fields, expected `side`, and `binding.profileId`/`binding.evidenceDigest` equal to the actual manifest. Any problem → `ok:false`, `account:null`. |
| `applyVerifiedServiceAccountManifests(input, { sourceManifest, targetManifest, acknowledgeProductModelAbsent:true })` | **Opt-in contract helper, never called by default flow.** Requires explicit `acknowledgeProductModelAbsent === true`, verifies both manifests against `input.sourceBefore` / `input.targetAfter`, and only then attaches the source account to **sourceBefore and sourceAfter** (so the evaluator's original-unchanged digest comparison stays equal) and the target account to `targetAfter`. On any problem returns the **original input unchanged** → evaluator still reports `account_manifest_missing` ×2. |

Verifier problem codes (all fail closed): `account_manifest_missing`, `account_manifest_schema_unknown`, `account_manifest_version_unknown`, `account_manifest_provenance_invalid`, `account_manifest_seal_invalid`, `account_manifest_seal_mismatch`, `account_manifest_side_invalid`, `account_manifest_side_mismatch`, `account_manifest_binding_invalid`, `account_manifest_binding_mismatch`, `account_manifest_actual_manifest_required`, `account_manifest_account_invalid`, `account_manifest_account_id_invalid`, `account_manifest_consent_epoch_invalid`, `account_manifest_revocation_epoch_invalid`, `account_manifest_revoked_invalid`. Apply prefixes each with `source:` / `target:`; missing acknowledgement returns `account_manifest_product_model_absent_not_acknowledged`.

`restoreDrill` itself is untouched and still enforces its own semantic checks on any attached values: `account_mismatch`, `consent_epoch_regressed`, `revocation_epoch_regressed`, `revocation_lost`.

## 4. Runtime verdict — unchanged, `blocked` with 2 blockers

Real synthetic fixture (67-schema temp SQLite + temp dataDir), complete isolated restore with the real V7 security metadata (`epochs {access:3, device:4, publication:5}`, `revoked [{id:'device:d1', subject:'d1'}]`), then w398's sealed runtime manifest verified and mapped:

| Check / fact | Result |
|---|---|
| `checks.runtime.ok` / `allInactive` | **true** — w398's sealed runtime manifest still verifies (no regression) |
| `checks.security.ok` | **false** |
| `input.sourceBefore.account` / `sourceAfter.account` / `targetAfter.account` | **undefined** (nothing attached, nothing derived) |
| `report.accountManifest` | **undefined** — service emits no account manifest |
| `report.securitySnapshot.accountId/consentEpoch/revocationEpoch` | **null / null / null** with `unavailableFields` reasons |
| verdict / blockers | **`blocked`**, exactly **2**, both `restoreDrill/account_manifest_missing` |
| `diff.identical` | false |

**Contract-only (NOT product proof):** in the new test, two sealed **caller-supplied** manifests (same synthetic `accountId`, `consentEpoch: 7`, `revocationEpoch: 4`, `revoked: ['d1']`, bound to the actual source/target manifests, `productModel:'absent'`, explicit `acknowledgeProductModelAbsent:true`) verify and attach; evaluating that input yields `verdict:'pass'`, 0 blockers, `checks.security.ok:true`. This only exercises the evaluator/adapter contract — it is synthetic, explicitly marked product-model-absent, and is **not** R02 evidence or a restoreDrill pass for real data. The default real-evidence path (and every helper refusal) remains blocked 2.

## 5. Test — `v10-r02-account-manifest-proof.test.js`

Subtests (single real-restore fixture, ~8.7 s):

| Subtest | Asserts |
|---|---|
| A. actual persisted schema/data | Across all 67-migration tables: no `consent`/`epoch` table or column in source or restored DB; source `shall_accounts` 2 → restored 0 (identities 1 → 0; collected data manifests `shall_accounts` 2 → 0); real `devices.revoked_at` exists and `d1` is `state:'revoked'`, `d2` pending; `securitySnapshot` typed nulls + domain epochs + real `revokedIds ['device:d1']`; no `report.accountManifest`. |
| B. default real-evidence path | no `account` on any side; runtime check ok (w398 no regression); security false; verdict blocked, exactly `{account_manifest_missing:2}`; re-mapping still 2. |
| C. caller-supplied contract shape | schema/version/provenance exact; side; binding profileIds + actual `accountEvidenceBindingDigest`; canonical SHA-256 seal recomputation; verify returns normalized account. |
| D. contract-only exercise | no acknowledgement → refused with `account_manifest_product_model_absent_not_acknowledged`, input object unchanged → still blocked 2; with explicit acknowledgement → attaches to sourceBefore/sourceAfter/targetAfter (original input not mutated); **synthetic** evaluation passes (`checks.security.ok`, `diff.identical`). Diagnostic marks it contract-only. |
| E. tamper without reseal | mutated `consentEpoch` → `account_manifest_seal_mismatch`, `account:null`; apply refuses, original input unchanged, evaluator blocked 2. |
| F. mismatch controls | wrong side → `side_mismatch`+`binding_mismatch`; swapped pair refused; source manifest against target actual → binding mismatch; actual target evidence changed after sealing (row sha) → binding mismatch; changed actual manifest refused with `target:` problem. |
| G. unknown / invalid | unknown schema+version (stale **and** fully resealed) → schema/version unknown; fake provenance (`product-db`/`present`) resealed → `provenance_invalid`; malformed/missing seal; bad binding digest; missing actualManifest; invalid accountId/consentEpoch/revocationEpoch/revoked (create throws + verify codes); missing manifests; no acknowledgement. All return input unchanged/blocked 2. |
| H. resealed account tampering | validly sealed+bound target variants still blocked by `restoreDrill`: different `accountId` → `account_mismatch`; lower consentEpoch → `consent_epoch_regressed`; lower revocationEpoch → `revocation_epoch_regressed`; revoked `[]` → `revocation_lost`; direct input tampering → `account_manifest_missing`. |

## 6. What genuine wiring would require before blockers may drop 2→0

This branch deliberately does not do any of it (all are product changes outside this scope):

1. **Persist a real account-scoped security model** (new migration, owned elsewhere): e.g. `shall_account_security_state(account_id PK → shall_accounts(id), consent_epoch INTEGER NOT NULL CHECK ≥ 0, revocation_epoch INTEGER NOT NULL CHECK ≥ 0, updated_at)` plus an account-scoped revocation list table (subject, reason, revoked_at). Increment `consent_epoch` on consent grant/withdraw transitions and `revocation_epoch` on revocation transitions, transactionally in the same product command; use `shall_accounts.id` as `accountId`. Without such rows the evaluator's four fields remain unsupported.
2. **Decide isolated-archive account evidence retention.** Today `shall_account*` tables are emptied by policy and `verifyArchiveInternal` rejects an account-bound archive. Either include the account security state (or a separately sealed, product-produced account evidence artifact) in the backup/restore path, or keep archives account-free and accept that `accountId` stays unknown forever. The policy decision is a prerequisite, not an adapter detail.
3. **Emit from actual evidence in `isolatedRestoreService`:** after the existing verify step and from real source/restored rows only, build an **account manifest from a new product-source schema version** (e.g. `…account-manifest.v2` with `provenance.evidenceSource:'product-db'` / `productModel:'present'`, exact naming to be defined), with `binding` computed over the actual collected restoreDrill manifest and the SHA-256 seal. The service must not accept caller-provided epochs as "product evidence".
4. **Adapter:** verify the new provenance (reject the v1 caller-supplied marker in the default flow), verify the seal and against the actual `sourceBefore`/`targetAfter` binding, then attach source account to `sourceBefore`+`sourceAfter` and target account to `targetAfter`. Keep all existing evaluator checks untouched.
5. **Qualification:** add a real-evidence test proving values are read from restored DB rows, source→target monotonic/preserved, and every tamper/mismatch/unknown control blocks. Only then could the real blockers go 2→0 — and only if every other check (runtime, data, files, audit, …) is already ok. It must not be called a pass on this branch.

## 7. Verification commands / results (this worktree)

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v10-r02-account-manifest-proof.test.js` | **9 tests (1 parent + 8 subtests), 9 pass, 0 fail**; diagnostics: `REAL runtime verdict: blocked (2 blockers: {"account_manifest_missing":2})`; `CONTRACT-ONLY PASS (caller-supplied, productModel absent) — default real evidence remains blocked 2` |
| `node --test apps/local-runtime/test/v10-r02-runtime-manifest-proof.test.js apps/local-runtime/test/v10-r02-restore-evidence-contract.test.js packages/shall-product/test/restoreDrill.test.js` | **44 pass, 0 fail** (w398 1, w372 1, restoreDrill 42; no existing expectation changed) |
| `npm test` (all workspaces) | see §7.1 |
| `node scripts/secret-scan.mjs` | see §7.1 |
| `git diff --check` | clean |

### 7.1 Full suite / secret-scan

- `npm test` (all workspaces) first sequential run: **exit 1** — every workspace suite reported **0 failures except one known-transient test** in `apps/local-runtime`: `v64-owner-migration.test.js` (`V6.4 owner migration: ... fail closed`) failed with `TypeError: fetch failed` / `ECONNRESET` after 12.9 s. The local-runtime totals were **1987 tests · 1923 pass · 1 fail · 63 skipped · 0 cancelled**; all other workspaces 0 fail (e.g. product 1438 pass, execute etc.). Other worker agents were running full suites on the same machine at the same time (the same transient was recorded by w398 for this file).
- Re-running `node --test test/v64-owner-migration.test.js` alone: **14 pass, 0 fail** (23.2 s) — the failure is the known `fetch`/`ECONNRESET` transient, not caused by this change (this branch only adds an unused-by-default helper section to `restoreEvidenceAdapter.js`).
- `node scripts/secret-scan.mjs` (after staging the three files): **passed: 1750 tracked text files, 0 findings** (current tree only).
- `git diff --cached --check`: clean.

## 8. Limits / not claimed

- **No genuine account evidence exists.** The runtime path is still **blocked** with `account_manifest_missing` ×2; no restoreDrill pass and **no R02 qualification** are claimed.
- The sealed account manifest contract is **caller-supplied only**, provenance `productModel:'absent'`. It is not wired into `mapServiceRestoreToDrillInput`, `evaluateServiceRestoreEvidence`, `app.js`, HTTP or UI; `createSealedAccountManifest` is a pure fixture/contract helper.
- The seal is unkeyed SHA-256 consistency (not a signature); provenance is self-declared. The test's contract-only pass therefore proves only the evaluator/adapter contract, never that values are real.
- Domain revocation evidence (devices rows, V7 backup security ledger, other `revoked_at` columns) is real but deliberately not repurposed as account `revoked[]`; the three domain epochs are not an account `revocationEpoch`; capture consent is in-memory and not an epoch.
- Synthetic temp-only fixture (67 migrations, synthetic rows/files/security metadata). No owner runtime, real account, network or real secret. No `app.js` / UI / migration edit; no new dependencies.
- `restoreDrill.js` and its 42 tests were not modified; w398/w372 tests pass unchanged. A pending restore still carries its prior honest blockers.
