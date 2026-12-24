# V10 R02 — W581-F4 residual hardening independent audit (w694), re-audited for R02-RESTORE-REAPPROVAL (w697)

> **Status:** `PASS_WITH_FINDINGS` — w697 re-audit of **`415019289c090ab4d2e38cb8fbb94ddff03dde6b`** (w696
> `R02-RESTORE-REAPPROVAL`) against base `1b20f10f`. Every w696 claim reproduces on independent
> synthetic fixtures: `PRAGMA user_version` is the restore epoch (highest pre-restore
> `goal_approvals.rowid`, written inside the `BEGIN IMMEDIATE` hardening transaction, monotonic,
> sealed in the report/manifest), `GoalService` accepts only `rowid > epoch` for
> `#latestApproval` / `#approvalViews` / revise impact / `proof`, old approvals are inert in every
> goal state, fresh approvals work for all three scopes, a second restore invalidates prior fresh
> approvals, a lowered/raised/negative epoch is detected by the sealed re-derivation, and a
> COMMIT failure after the epoch write rolls it back. The 39-table policy, invariants, row counts
> and digests are unchanged (`goal_approvals` byte-identical, triggers intact).
>
> **One new Low finding (`W697-F1`, defense-in-depth):** a negative `PRAGMA user_version` is
> coerced to `0` ("never restored") by `GoalService.#approvalEpoch()` and by
> `readRestoreApprovalEpoch()`; after a sealed restore, `PRAGMA user_version = -1` makes
> pre-restore approvals eligible again and makes the derived reconciliation clean. The sealed
> runtime-manifest re-derivation rejects the target (`ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED`), so
> this is not a path to a restore-drill pass; it is a fail-closed gap in the service reader only.
> Details in §1.2.
>
> **W581-F4 remains OPEN pending Lead acceptance/integration; W581-F2 (symmetric/unkeyed
> SHA-256 evidence boundary) remains OPEN; W581-F3/W581-F1 behaviour unaffected. This is NOT
> R02/C4 acceptance or qualification and NOT a GO.**
>
> **Task:** `R02-RESTORE-REAPPROVAL` audit · **Worker:** `w697-reapproval-audit`
> **Subject (read-only):** `415019289c090ab4d2e38cb8fbb94ddff03dde6b` (w696), parent
> `1b20f10f` (w694 re-audit commit).
> **Audit branch:** `swarm/restore-reapproval-audit` · **Worktree:**
> `.worktrees/worker-697-reapproval-audit` · **As of:** 2026-12-24 (Asia/Dubai) · Node v24.15.0.
> **Local-first:** local-only; no push/PR/merge/remote/fetch/gh; no Kiorly; zero spend; no
> credentials, Keychain/SecureStore, live data, network or deploy; synthetic temp SQLite fixtures
> only; no browser, no full suite. w697 edited **only** the two w694 independent-audit files
> (this document and `apps/local-runtime/test/v10-r02-w581-f4-residual-independent-audit.test.js`)
> to supersede the two assertions that pinned the now-fixed old-approval acceptance; no product,
> worker-test, ledger or pin was touched.

## 1. Verdict and finding disposition

**Verdict: `PASS_WITH_FINDINGS` (one Low, defense-in-depth; no security regression of w696's stated
claims).** The independent audit test is **8/8 pass**; focused R02 matrix **193 tests · 190 pass ·
3 skipped (opt-in) · 0 fail**; `goals.test.js` **18/18**; `restoreDrill.test.js` **45/45**;
focused goals lifecycle/queue **23 tests · 22 pass · 1 skipped · 0 fail**; secret scan **0
findings**; `git diff --check` clean.

### 1.1 w696 claims — independent evidence

| Claim | Evidence (w697, independent fixtures) |
|---|---|
| `PRAGMA user_version` is the restore epoch = `MAX(prev, MAX(goal_approvals.rowid))` inside the `BEGIN IMMEDIATE` hardening transaction | `applyRestoreGoalApprovalEpoch` is called inside `applyRestoreHardening`'s try block after all 39 rules, before `COMMIT`; it refuses negative/out-of-range `previousEpoch` and rowids > `0x7fffffff`. Restore target reads `user_version == source MAX(rowid)` (12 in the main independent fixture; 11 in the w696 fixture). `hardening.goalApprovalEpoch` reports `{schema: shall.isolated-full-restore.goal-approval-epoch.v1, previousEpoch, epoch, changed, approvalRows, invalidatedApprovals}` and equals the sealed `goalApprovalReconciliation.restoreEpoch`. |
| Epoch is sealed in the report, runtimeManifest and audit chain | `report.hardening.goalApprovalEpoch`, `report.runtimeManifest.goalApprovalReconciliation.restoreEpoch` and `report.goalApprovalReconciliation.restoreEpoch` are present and equal. `verifyRestoreAuditChain` is `ok:true`; the report SHA is bound in the receipt (and the keyed authenticity covers the report). `verifyRestoreRuntimeManifest({targetDir,passphrase})` re-derives the fact from the DB and is `ok:true`. A resealed manifest claiming `pendingOwnerReconciliation:false/0/[]` is rejected with `runtime_manifest_goal_approval_reconciliation_mismatch`. |
| Tamper re-derivation: lowering/raising the epoch is detected | On a clean fixture where pending is `false` before and after (`restoreEpoch=2`), `PRAGMA user_version = 0` still fails `verifyRestoreRuntimeManifest` with `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED` / `goal-approval reconciliation facts do not match` — isolating the epoch anchor. On the pending fixture `user_version = sealed+7` keeps pending identical (only `restoreEpoch` differs) and is rejected; `user_version = -1` is also rejected. `verifyServiceRuntimeManifest` returns `ok:false` (includes `runtime_manifest_authoritative_verification_failed`) and forwards `goalApprovalReconciliation:null`. |
| `GoalService` accepts only `rowid > epoch` for `#latestApproval` / `#approvalViews` / impact / proof | Code review: the four approval reads in `goals.js` all add `rowid > this.#approvalEpoch()` (`#latestApproval`, `#approvalViews`, revise's `previousApprovals`, and `proof()` maps `eligible`). `view.approvals` hides pre-epoch rows; `proof()` keeps the immutable history and marks `eligible:false`; `proof.approvalEpoch` equals the epoch; `approve()` never moves the epoch. |
| Strict boundary, never-restored DB unchanged | Independent boundary test: approval rowid `R`; `user_version=R` → `dryRunResume.eligible:false` (`approval_required`), `pendingDecisions>0`; `user_version=R-1` → eligible; `user_version=0` → eligible. After restore a fresh approval has `rowid=epoch+1` and works. w696's independent-of-restore test also passes. |
| Old approvals blocked in every goal state; fresh approval works for all scopes | Independent fixture: paused (stale resume blocked → fresh resume resumes); completed → archive → restore → paused (stale resume blocked → fresh works); archived → restore → paused (same); draft → activate succeeds but stale dispatch `checkDispatch.allowed:false` / `claimDispatch` throws `goals/dispatch-blocked` → fresh dispatch unlocks; paused multiScope with stale dispatch+complete: fresh resume works but stale dispatch still blocked, verification is reached, stale complete is refused (`goals/approval-required`), fresh complete completes. `proof()` shows pre-epoch rows `eligible:false`. w696's own all-state test is 2/2 pass. |
| Second restore is monotonic and invalidates earlier fresh approvals | Independent two-restore run: restore 1 epoch 12 → fresh resume approval rowid 13 → active; restore 2 reports `previousEpoch:12`, `epoch:13`, `changed:true`, `invalidatedApprovals:1`; the rowid-13 approval is stale (dryRunResume false, resume throws `goals/resume-blocked`), a second fresh approval resumes; pre-restore ledger rows stay byte-identical. Sealed second target verifies. |
| Rollback: epoch write is inside the transaction | Independent test: (a) on a DB copy, `BEGIN IMMEDIATE` → `UPDATE feature_overrides` → `PRAGMA user_version=7` → COMMIT fails on a deferred FK (`FOREIGN KEY constraint failed`) → `ROLLBACK` → `user_version` back to `0` and row restored; (b) the same deferred-FK source makes the real restore fail with `ERR_RESTORE_HARDENING_FAILED` / `restored target hardening failed and was rolled back` after the epoch write, target removed; (c) a clean retry restores with epoch 0→12 and sealed verification `ok:true`. |
| No schema/table/row change; 39 tables/invariants/digests exact | Main independent fixture: `tablesInPolicy 39`, `transformations 39`, `invariantsChecked 37`, `tablesChanged 14`, `rowsChanged 20` unchanged; no `goal_approvals` transformation; rows deep-equal source for `goal_approvals`, `goal_revisions`, `goal_events`, `work_items`, `game_sandbox_ledger`, `models`; both append-only triggers intact; `verifyServiceRestoreHardening` `ok:true`; `PRAGMA integrity_check ok`, `foreign_key_check []`. `user_version` is the only non-row state written (databaseSummary excludes the header). |
| restoreDrill validates `restoreEpoch` and keeps blocking stale approvals | `checkGoalApprovalReconciliation` accepts optional non-negative-safe-integer and returns it as `checks.goalApprovals.restoreEpoch`; malicious values (`-1`, `1.5`, `'7'`, `null`, `>MAX_SAFE_INTEGER`) add `goal_approval_reconciliation_invalid` and `evaluated:false` (restoreDrill.test.js 45/45). Pending facts still block with `goal_approvals_pending_owner_reconciliation`; adapter forwards the verified fact with `restoreEpoch`. |
| Adapter validation | `verifyServiceRuntimeManifest` validates `restoreEpoch` when present, and its authoritative comparison covers the whole `goalApprovalReconciliation` object (epoch included); a tampered DB drops the runtime evidence (`ok:false`, reconciliation `null`). A missing field in a forged manifest is caught by the canonical comparison because the authoritative derivation always includes it. |

### 1.2 Findings

| ID | Severity | Status | Finding / evidence |
|---|---|---|---|
| `W697-F1` | **Low** (defense-in-depth) | **OPEN** | `GoalService.#approvalEpoch()` (`Number.isSafeInteger(value) && value > 0 ? value : 0`) and `readRestoreApprovalEpoch()` (`... && value >= 0 ? value : 0`) coerce a negative `PRAGMA user_version` to `0` = "never restored". Independent fixture: approval at rowid `R`; `PRAGMA user_version=-1` → `dryRunResume.eligible:true` (the old resume approval is accepted) and `readRestoredGoalApprovalReconciliation` → `{restoreEpoch:0, pendingOwnerReconciliation:false}`. `applyRestoreGoalApprovalEpoch` itself rejects a negative previous epoch (so a later restore does not launder it) and `restoreDrill` rejects negative `restoreEpoch`, so only the service/reader read path is fail-open. The sealed runtime-manifest re-derivation still rejects the target for `-1` with `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED` (verified), so there is no restore-drill pass and no change to W581-F2's boundary. Fix suggestion: fail closed in both reader helpers on out-of-range/negative values (return an invalid sentinel / throw / make the drill fact invalid) as the writer already does. |
| `W694-F1` | Medium | **FIXED** (w694 `a726ad21`), runtime-reuse part superseded by w696 | Draft/any-state pending reconciliation still blocks; w697 additionally confirms the old approval no longer satisfies `claimDispatch` after `activate()` (fresh approval required). |
| `W694-F2` | Low | **FIXED** (w694 `a726ad21`) | Required/valid reconciliation fact unchanged: omitted → `goal_approval_reconciliation_missing`, malformed → `goal_approval_reconciliation_invalid`; clean explicit zero still passes. |
| `W581-F2` | Boundary | **OPEN (unchanged)** | Symmetric/unkeyed SHA-256 seal surface. The epoch inherits this boundary: `verifyRestoreRuntimeManifest.ok` is true only with keyed authenticity (`authenticated===true`) when a passphrase is supplied; without it the test reports `consistencyOk` but not `ok`. No new keying claim is made by w696. |

The earlier w694 independent-audit assertions that a restored old approval *still satisfies*
`dryRunResume` / `claimDispatch` (previous lines 749/755/907) pinned the fixed vulnerability and now
fail by design; w697 rewrote them to assert stale → blocked and fresh → allowed, and added the
epoch-specific tests (§3). No product/worker-test edit was made.

## 2. Subject diff reviewed (w696 `41501928` vs base `1b20f10f`)

`git diff --shortstat 1b20f10f..41501928` = **9 files changed, +874 / −47**.

- `apps/local-runtime/src/isolatedRestoreService.js` (+66/−3): new
  `ISOLATED_RESTORE_GOAL_APPROVAL_EPOCH_SCHEMA`; `readRestoreApprovalEpoch`; the reconciliation
  fact now includes `restoreEpoch` and its query only counts latest approved current-revision
  decisions at `rowid <= epoch`; `applyRestoreGoalApprovalEpoch(db, existing)` computes
  `MAX(previousEpoch, MAX(goal_approvals.rowid))`, writes `PRAGMA user_version` only when it
  changes, and returns previous/epoch/changed/approvalRows/invalidatedApprovals; called inside
  `applyRestoreHardening`'s `BEGIN IMMEDIATE` transaction and included in its report
  (`goalApprovalEpoch`); policy text updated.
- `apps/local-runtime/src/restoreEvidenceAdapter.js` (+4/−1): `verifyServiceRuntimeManifest`
  validates `goalApprovalReconciliation.restoreEpoch` (safe integer ≥ 0) when present; the
  existing authoritative-re-derivation comparison covers it.
- `packages/shall-product/src/goals.js` (+23/−5): `#approvalEpoch()` reads `PRAGMA user_version`;
  `#latestApproval` / `#approvalViews` / revise's previous-approval count filter
  `rowid > epoch`; `proof()` returns `approvalEpoch` and per-row `eligible` (rowid > epoch).
- `packages/shall-product/src/restoreDrill.js` (+12/−5): optional `restoreEpoch` validated and
  returned in `checks.goalApprovals`; pending still blocks; message updated.
- Tests/docs: new worker test `v10-r02-restore-reapproval.test.js` (+584), worker residual test
  updated for stale/fresh behavior (+51/−17), restoreDrill tests (+38); docs
  `v10-r02-restore-drill.md`, `v10-r02-w581-f4-residual.md`.
- No schema migration, no new table, no goal_approvals rewrite/trigger change, no policy-table
  change (39 tables unchanged).

w697 changed only the two independent-audit files named in the status header (+427/−21 in the
test; this document rewritten).

## 3. What w697 independently verified (own fixtures; no import of worker tests)

Test file: `apps/local-runtime/test/v10-r02-w581-f4-residual-independent-audit.test.js`
(**8 tests · 8 pass · 0 fail**). It reuses its own w694 fixture builder (synthetic tenants/users/
projects/providers/games/goals in a temp SQLite store; no Keychain, no network).

1. `R02-W581-F4-RESIDUAL independent audit: registries are the same 39 unique tables; …` (static).
2. `… 13 new UPDATE rules restore into deny; goal_approvals stays byte-identical … block in any
   goal state; real services refuse` — **updated**: epoch == max source rowid, `hardening.
   goalApprovalEpoch` assertions, `user_version` on target; old approvals stale for paused,
   completed→archive→restore, archived→restore, draft→activate, multiScope resume+dispatch+complete;
   fresh approvals unlock each gate; `proof()` eligible flags; tamper block (lowered 0, raised
   `epoch+7`, `-1`) at the end. Includes the isolated-epoch-anchor assertion on the clean fixture
   in test 4.
3. `… W694-F1 fixed … W697: the restored approval is stale and a fresh approval unlocks
   claimDispatch` — **updated**: activate works, stale dispatch blocked (`approval_required` /
   `goals/dispatch-blocked`), no silent approval, fresh approval → claimDispatch claimed; control
   draft without approval still blocked.
4. `… W694-F2 fixed …` — unchanged clean/missing/malformed assertions; **added** clean-fixture
   epoch tamper (pending stays `false` after `user_version=0`, seal still rejects because
   `restoreEpoch` changed).
5–8. w694's abort/invariant rollback test unchanged; new W697 tests:
   - never-restored epoch 0 + strict boundary + negative-user_version coercion (finding W697-F1);
   - second restore monotonic (previous 12 → 13), `invalidatedApprovals:1`, fresh-after-restore-1
     approval stale, new fresh works, ordered ledger slice byte-identical, sealed target verifies;
   - deferred-FK COMMIT failure after epoch write: manual transaction rollback restores
     `user_version 0`; real restore `ERR_RESTORE_HARDENING_FAILED`, message, target removed; clean
     retry epoch 0→12 and `verifyRestoreRuntimeManifest.ok:true`.

Concurrency note (review-level, no stress test claim): the hardening transaction runs on a private
temp DB (`DatabaseSync(tempDbPath)`), `BEGIN IMMEDIATE` serialises it, and the file is renamed into
the new isolated target only after `COMMIT`/`VACUUM`/verification. There is no concurrent reader of
that temp path; two restores write distinct target directories. After publication the epoch and
all row hardening are atomic. A GoalService reader on the live DB is unaffected until a restore
target is promoted (outside this service).

## 4. Regression scope and commands (keychain-free, no browser, no full suite)

| Command (cwd = repo/worktree root unless noted) | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-r02-w581-f4-residual-independent-audit.test.js` | **8 tests · 8 pass · 0 fail** |
| `node --test apps/local-runtime/test/v10-r02-restore-reapproval.test.js` (worker test, unchanged) | **2 tests · 2 pass · 0 fail** |
| `node --test $(ls apps/local-runtime/test/v10-r02-*.test.js \| grep -v -E 'account-security-browser-e2e\|account-security-runtime-ui-validation\|account-terminal-rtl-validation')` | **193 tests · 190 pass · 3 skipped (opt-in) · 0 fail** |
| `node --test packages/shall-product/test/goals.test.js` | **18 tests · 18 pass · 0 fail** |
| `node --test packages/shall-product/test/restoreDrill.test.js` | **45 tests · 45 pass · 0 fail** |
| `node --test apps/local-runtime/test/v65-goals-lifecycle.test.js apps/local-runtime/test/v65-goals-lifecycle-e2e.test.js apps/local-runtime/test/v65-goals-queue-api.test.js apps/local-runtime/test/v7-p002-queue-goals-characterization.test.js` | **23 tests · 22 pass · 1 skipped · 0 fail** |
| `node scripts/secret-scan.mjs` | **passed: 2430 tracked text files, 0 findings** |
| `git diff --check` | **clean** |

Full `npm test`, browser/UI validation files, account-security browser/e2e and terminal-RTL files
were intentionally not run. W581-F1/F2/F3 targeted tests were exercised inside the focused R02 set
with no failure; w696 does not touch their scanners.

## 5. How to reproduce

```sh
# from the audit worktree at 41501928 + the w697 audit commit:
node --test apps/local-runtime/test/v10-r02-w581-f4-residual-independent-audit.test.js
node --test apps/local-runtime/test/v10-r02-restore-reapproval.test.js
node --test packages/shall-product/test/goals.test.js packages/shall-product/test/restoreDrill.test.js
git diff --check
node scripts/secret-scan.mjs
```

The audit test builds its own temp SQLite fixtures; no environment variables, keys or network are
needed. The only edge-fixture trick is a synthetic deferred foreign key (`w697_deferred_fk_probe`
on `feature_overrides(id, enabled)`) that makes COMMIT fail after the epoch write; it is created
only inside the temp fixture and never in product code.

## 6. Limits / not claimed

- **W581-F4 remains OPEN** pending Lead acceptance/integration; w697 closes only the independent
  audit of `R02-RESTORE-REAPPROVAL`, not the program.
- **W697-F1 (Low) is OPEN**, defense-in-depth; the sealed manifest still detects the tampered
  header and no drill pass is claimed. A direct `GoalService` caller that skips the sealed
  verification is uncovered, exactly as it is for any DB-header tamper (including lowering to 0).
- **W581-F2** (unkeyed/symmetric SHA-256 evidence surface) is unchanged and OPEN; the epoch seal
  inherits that boundary. The keyed authenticity path (`passphrase`) was used for every `ok:true`
  runtime-manifest check in this audit.
- `PRAGMA user_version` is a 32-bit application field; a `goal_approvals` rowid >
  `0x7fffffff` makes the restore fail closed (not reachable in fixtures). The repo has no other
  `user_version` writer (grepped `.js/.sql/.md`).
- `restoreEpoch` is **optional** in `restoreDrill` evidence for pre-w696 callers (documented); a
  w696+ service manifest always carries it and an alteration/removal is caught by the
  authoritative canonical comparison. The bare evaluator still trusts caller-supplied facts
  once present and shaped (the w694 boundary); use `evaluateServiceRestoreEvidence`.
- The drill keeps blocking until fresh explicit approval by design; no owner-reconciliation
  UI/API was added, and the sealed report describes restore-time state (re-deriving after
  post-restore changes is the pre-existing w694 evidence boundary).
- Fixtures are synthetic temp SQLite files only; no real DB, Keychain, credential, live account,
  device, network or deployment was touched. No R02/C4 acceptance, qualification, release GO,
  ledger/CP change, remote, merge or push.
