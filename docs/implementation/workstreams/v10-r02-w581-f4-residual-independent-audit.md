# V10 R02 — W581-F4 residual hardening independent audit (w694), re-audit of the W694-F1/F2 fix

> **Status:** `PASS` — re-audit of **`a726ad21cfa72340e4664d3567426e44ab0c71ca`** (w693 fix on top of
> `80934839`) confirms both first-audit findings are fixed: W694-F1 (Medium, draft/any-state
> goal-approval residual) and W694-F2 (Low, bare-evaluator omission). No open audit finding remains
> on this slice. The original w693 slice (`80934839`) was `PASS_WITH_FINDINGS`; its 39-table policy,
> 13 UPDATE-only rules, digest/history honesty, tamper detection, real-service denial and rollback
> all still reproduce unchanged under the fix. **W581-F4 remains OPEN pending Lead
> acceptance/integration; W581-F2 remains OPEN; W581-F3/W581-F1 behaviour unaffected; this is NOT
> R02/C4 acceptance or qualification and NOT a GO.**
>
> **Task:** `R02-W581-F4-RESIDUAL-AUDIT` · **Worker:** `w694-r02-f4-residual-audit`
> **Subject (read-only):** `a726ad21cfa72340e4664d3567426e44ab0c71ca` (W694-F1/F2 fix) whose parent is
> `8093483971b254a3d48a6d77e2b9ca4815f54bac` (w693 residual hardening); base
> `c55aa2f493db8e9d8ea074167ade044482f08704`.
> **Audit branch:** `swarm/r02-f4-residual-audit` (first audit commit `3a5974b3`; this re-audit is a
> new commit on top that touches only the two audit files). **Worktree:**
> `.worktrees/worker-694-r02-f4-residual-audit` · **As of:** 2026-12-24 (Asia/Dubai) · Node v24.15.0
> **Local-first:** local-only; no push/PR/merge/remote/fetch/gh; no Kiorly; zero spend; no
> credentials, Keychain/SecureStore, live data, network or deploy; synthetic temp SQLite fixtures
> only; no browser, no full suite. The audit made no product edit: the fix was temporarily overlaid
> from `a726ad21` only to run the tests and then reset on the audit branch, which contains only the
> two audit files on top of the first audit commit.

## 1. Verdict and finding disposition

**Verdict: `PASS` (re-audit after fix).** Both first-audit findings are independently confirmed fixed
in the updated audit test (5/5 pass), and all original PASS evidence was re-established with the fix
overlay: registries 39/39, 13 UPDATE-only rules, counts/digests, `goal_approvals` byte-identical,
all-state sealed reconciliation, tamper rejection, adapter forwarding, real-service denial and
new-rule rollback. Focused keychain-free R02 matrix: 188 tests, 185 pass, 3 skipped (opt-in), 0 fail;
`restoreDrill.test.js`: 44/44.

| Finding | Severity | Status at `a726ad21` | Independent evidence |
|---|---|---|---|
| `W694-F1` — draft goal with an approved current-revision dispatch decision is not reconciled; drill passed; `activate()` → `claimDispatch()` succeeded with the old approval | **Medium** | **FIXED** | `readRestoredGoalApprovalReconciliation` no longer has a `goals.state` filter (`isolatedRestoreService.js`: approval query now only `decision='approved'`, current-revision hash, latest by rowid). Independent fixture with draft approved dispatch: `pendingOwnerReconciliation:true`, `pendingDecisions:1`, `pendingGoals:[{goalId,scopes:['dispatch']}]`; adapter→drill `blocked` with only `restoreDrill/goal_approvals_pending_owner_reconciliation`, details 1 + the draft goal id. A draft-free fixture still shows the old approval reaching `claimDispatch()` after explicit `activate()` on a probe copy (evidence-level blocker, not a GoalService rewrite). Terminal/archived approved goals are also pending; rejected-after-approved, rejected-only and old-revision stay clean. |
| `W694-F2` — bare `evaluateRestoreRehearsal` input omitting the reconciliation fact got `evaluated:false, ok:true` and could `verdict:'pass'` | **Low** | **FIXED** | `checkGoalApprovalReconciliation` now adds `restoreDrill/goal_approval_reconciliation_missing` for `undefined`/`null` and `restoreDrill/goal_approval_reconciliation_invalid` for wrong schema / malformed `pendingDecisions` or `pendingGoals`; both return `checks.goalApprovals.ok:false`, `verdict:'blocked'`. Independent clean fixture: explicit zero fact → `verdict:'pass'`, 0 blockers, `checks.goalApprovals.evaluated:true, ok:true`; the same clean input with the fact deleted → blocked only by the missing code. Adapter also now requires the reconciliation schema string (`verifyServiceRuntimeManifest`). |

First-audit object: `80934839` → `PASS_WITH_FINDINGS` (W694-F1 Medium, W694-F2 Low). The fix commit
`a726ad21` is a direct child of `80934839` on the worker branch `swarm/r02-f4-residual-residual` and
touches 12 files (+414/−73): 3 product files, 3 docs, 6 tests. It does not touch the 13 hardening
rules; the product diff is only the goal-approval reconciliation query/policy text, the adapter
schema check, and the `restoreDrill` required-fact/invalid validation.

### Remaining boundaries (not findings; no product change made by this audit)

- The blocker is **evidence-level**. `goal_approvals` stays append-only and is never rewritten;
  `GoalService` still accepts an old approved current-revision decision after an explicit owner
  transition: draft `activate()` → `claimDispatch()` (probe verified), paused `resume()`, and
  completed/archived `archive()/restore()` → `resume()` (probe verified why terminal/archived are
  now pending). An owner reconciliation UI/API does not exist. A restore with any such approval is
  `blocked` until owner reconciliation is designed/chosen.
- The **bare evaluator is an evidence evaluator**: with the fact present and shaped correctly it
  trusts caller-supplied facts (the adapter path anchors them to the target DB via the sealed
  runtime manifest and authoritative re-derivation). The fix makes absence/malformation block; it
  does not and cannot make a bare caller-supplied all-false fact authentic. Use
  `evaluateServiceRestoreEvidence` for anchored evidence.
- **W581-F2** (unkeyed SHA-256 report surface) is unchanged and OPEN. **W581-F3** and **W581-F1**
  targeted tests pass; no source touched by this fix affects them.
- The never-matching champion/entitlement sentinels remain pragmatic constants, not cryptographic
  guarantees (unchanged from the first audit).
- **W581-F4 overall remains OPEN** until Lead acceptance/integration; no R02/C4 acceptance, no GO.

## 2. Subject diff reviewed

First audit: `git diff c55aa2f4..80934839` — 15 files, +1682/−141; 13 new hardening rules, sealed
goal-approval reconciliation, adapter forwarding, restoreDrill check, docs/tests.

Fix re-audit: `git diff 80934839..a726ad21` — 12 files, +414/−73:

- `apps/local-runtime/src/isolatedRestoreService.js`: removes `WHERE g.state = 'paused'` from
  `readRestoredGoalApprovalReconciliation`; policy/comment text now says ANY goal state (draft
  activate, archive/restore, terminal history all reach the approval gate); schema-shape unchanged.
- `apps/local-runtime/src/restoreEvidenceAdapter.js`: requires
  `goalApprovalReconciliation.schema === ISOLATED_RESTORE_GOAL_APPROVAL_RECONCILIATION_SCHEMA`
  in addition to the existing boolean/count/array shape checks.
- `packages/shall-product/src/restoreDrill.js`: exports
  `RESTORE_DRILL_GOAL_APPROVAL_RECONCILIATION_SCHEMA`; new issue suffixes
  `goal_approval_reconciliation_missing` / `goal_approval_reconciliation_invalid`; missing/null and
  wrong-schema/malformed facts now block; `pendingGoals` entries require a non-empty string
  `goalId` and optional array of non-empty string `scopes`; pending predicate unchanged (true flag
  OR `pendingDecisions > 0` OR any pending goal id); message now says "goal(s)" not "paused goal(s)".
- Tests/docs: 4 focused residual tests (new `W694-F1` draft test), `restoreDrill.test.js` 42→44
  (missing/invalid/pending/clean explicit zero), shared evidence helpers gain the explicit zero
  fact; 5 existing R02 tests add the now-expected missing blocker where runtime evidence is absent;
  docs `v10-r02-restore-drill.md` §3.3/§3.4/§3.6 document the required field and issue codes;
  `v10-r02-w581-f4-residual.md` records the audit follow-up and updated counts.

The audit branch does not commit any of these files: they were overlaid temporarily from
`a726ad21` to run the tests and then restored to the audit branch state (`3a5974b3`), so the
follow-up audit commit contains only the updated audit test and this document. Re-run the audit by
applying the same overlay (`git checkout a726ad21 -- <12 paths>`) or by checking out the worker
branch and copying the two audit files.

## 3. What was independently verified on the overlay (all PASS)

New test: **`apps/local-runtime/test/v10-r02-w581-f4-residual-independent-audit.test.js`** (**5 tests
· 5 pass · 0 fail** against `a726ad21`; own fixtures, no import of the worker test). Run from
`apps/local-runtime`.

### 3.1 Registry / static policy (unchanged)

- `ISOLATED_RESTORE_HARDENING_TABLES.length === 39`, `RESTORE_DRILL_HARDENING_TABLES.length === 39`,
  both unique and set-equal; the 13 new names are in both, not in `EXCLUDED_TABLE_ROWS`, and no
  policy table is row-excluded. `goal_approvals` is in neither list.
- All 39 `sql:` declarations in `HARDENING_RULES` start with `UPDATE` (no INSERT/DELETE rule SQL).
- Remaining classification appendix: 120 unique tables = H 51 · P 42 · C 18 · I 5 · A 3 · F 1,
  **R 0**; `benchmark_runs` = H, `work_items` = P; none of the 13 hardened names is "remaining".

### 3.2 The 13 new rules on the independent fixture (unchanged)

One restore produced: **tablesInPolicy 39, transformations 39, invariantsChecked 37** (outbox +
watchdog absent in a migrate-only fixture), **tablesChanged 14** (devices + 13), **rowsChanged 20**;
receipts match; each `changedCount === changedRows.length === changedRowDigests.length`. The
independent adapter check `verifyServiceRestoreHardening(report,{sourceBefore,targetAfter})` was
`ok:true` — every claimed changed row id and before/after SHA-256/byte digest equals the
source/target manifests, including the three sorted-JSON composite identities.

| Table | Restored value in the fixture (history preserved) | Changed rows |
|---|---|---:|
| `agent_definitions` | active → `lifecycle_status='paused'`; `paused` row + name/policies kept | 1 |
| `agent_integrations` | `enabled=0, selected=0, updated_at` stamped; `ai_off` untouched | 2 |
| `feature_overrides` | `enabled=0`; limit/source/expiry kept | 1 |
| `game_budgets` | `monthly_limit_cents=0`; `spent_cents=125`, currency kept | 1 |
| `game_monetization_policies` | `sandbox_enabled=0`; CHECK-forced real payments/ads 0 | 1 |
| `game_sandbox_entitlements` | all 3 `product_id` prefixed; source/granted_at kept; PK unique | 3 |
| `game_sandbox_wallets` | `balance_sparks=0`; ledger unchanged | 1 |
| `model_champions` | revoked sentinel identifier; promotion history kept; no live model match | 2 |
| `model_installations` | both `state='pending_reconciliation'`; path/disk/mem/installed_at kept | 1 |
| `objectives` | active+blocked → `mission_status='suspended', status='blocked'`; draft/suspended/completed untouched | 2 |
| `project_agent_availability` | `enabled=0`; mapping kept | 1 |
| `providers` | all `auth_status='not_authenticated'`, `eligibility_json='{}'`; NULL auth handled | 2 |
| `tenant_plans` | status `suspended`; edition/assignee/note kept | 1 |

`PRAGMA integrity_check` = `ok`; `PRAGMA foreign_key_check` = `[]`; restored target unchanged.

### 3.3 `goal_approvals` and all-state reconciliation (fix behaviour)

- `goal_approvals`, `goal_revisions`, `goal_events`, `work_items`, `game_sandbox_ledger` and `models`
  rows are deep-equal source vs restored; both append-only triggers have the same names/count (2).
- `report.goalApprovalReconciliation` schema
  `shall.isolated-full-restore.goal-approval-reconciliation.v1`; `pendingOwnerReconciliation:true`,
  **`pendingDecisions:7`**, **`pendingGoals` = 6 goals** in the fixture, state-independent:
  paused resume (1); paused approve-after-reject resume (1); paused multi-scope complete+dispatch
  (2); completed/terminal resume (1); archived resume (1); draft dispatch (1). It equals
  `report.runtimeManifest.goalApprovalReconciliation` and a fresh
  `readRestoredGoalApprovalReconciliation(readOnlyDb)`.
- Clean: paused-only rejected; approved then **later rejected**; approved only on an **old
  revision** after `revise` — none appear in pending. Rejected then later approved is pending.
- W694-F1 rationale probe on the writable copy: the completed goal's old approved resume decision
  still makes `archive()` → `restore()` (paused) → `dryRunResume().eligible === true` →
  `resume()` succeed; the archived goal after `restore()` likewise has `dryRunResume().eligible ===
  true`. So the removed state filter is justified, not a false alert.
- `verifyRestoreRuntimeManifest({targetDir,passphrase})` `ok:true` re-derives the fact from the
  target DB; a resealed runtime manifest claiming `pendingOwnerReconciliation:false / 0 / []` is
  rejected by `verifyServiceRuntimeManifest` with
  `runtime_manifest_goal_approval_reconciliation_mismatch` and forwards
  `goalApprovalReconciliation: null`.
- Adapter → `evaluateServiceRestoreEvidence`: `verdict:'blocked'`, `ok:false`, **only** blocker
  `restoreDrill/goal_approvals_pending_owner_reconciliation` with
  `details.pendingDecisions:7` and the 6 goal ids; `checks.goalApprovals.evaluated:true`,
  `pendingDecisions:7`, matching `pendingGoalIds`; `checks.data.ok:true` and
  `checks.data.hardening.rowsChanged:20`.

### 3.4 W694-F1 fixed — draft fixture (independent)

Fixture: paused controls none, draft approved dispatch only (terminal approval rejected), so the
draft is the only pending decision. The restored draft is still `state='draft'` with
`dispatch_frozen=0`; the approval's `revision_hash` equals the current revision's `content_hash`.
Reconciliation `true/1/[{draft,['dispatch']}]`; evaluation `blocked` with only the pending code,
`details {pendingDecisions:1,pendingGoalIds:[draft]}`, `checks.goalApprovals{ok:false,evaluated:true}`.
On a probe copy: `activate()` → `checkDispatch().allowed:true` → `claimDispatch().claimed:true`
with the `goal_approvals` row count unchanged (no new approval), while a no-approval draft control
is `allowed:false` with `approval_required`. This is the intended evidence-level block; GoalService
itself is deliberately unchanged.

### 3.5 W694-F2 fixed — required evidence (independent)

- From the blocked adapter input: delete `goalApprovalReconciliation` → `verdict:'blocked'`,
  `blockers:['restoreDrill/goal_approval_reconciliation_missing']`,
  `checks.goalApprovals.evaluated:false, ok:false`; set it to `null` → same missing code.
- Wrong `schema` → `verdict:'blocked'`, `blockers:
  ['restoreDrill/goal_approval_reconciliation_invalid']`; malformed `pendingGoals` (non-array
  scopes / empty goalId) → same invalid code, `checks.goalApprovals.ok:false`.
- **Clean explicit zero** fixture (no paused-pending, draft approval disabled, terminal approval
  rejected): `report...pendingOwnerReconciliation:false, pendingDecisions:0, pendingGoals:[]`;
  full `evaluateServiceRestoreEvidence` → `verdict:'pass', ok:true, blockers:[]`,
  `checks.goalApprovals.evaluated:true, ok:true, pendingOwnerReconciliation:false`;
  `input.goalApprovalReconciliation` explicit zero. The same otherwise-clean input with the fact
  omitted → `verdict:'blocked'`, only `restoreDrill/goal_approval_reconciliation_missing`,
  `checks.goalApprovals.evaluated:false, ok:false`.
- Adapter validation now also requires the reconciliation schema string, so a manifest fact with
  the wrong/missing schema gets `runtime_manifest_goal_approval_reconciliation_invalid` and is
  not forwarded.

### 3.6 Real services deny (unchanged, on a writable copy)

- `AgentOrg.assign({agentId:'ag_active'})` / `selectRoleForTask(...{agentId})` throw `/paused/`;
  `listAgentInventory` enabled/selected false; `setAgentEnabled(true)` throws.
- Plan suspended; `getPlanFeature('t1','proactive_intelligence')` allowed=false; after re-activating
  the plan in the probe, the disabled override still returns allowed=false.
- `checkCostIntent('gp1',{amountCents:1}).allowed=false`; earn/purchase throw `/sandbox/`;
  `getMonetization('gp1')` sandbox false, wallet 0, no owned product, 2 revoked rows readable.
- `MissionService.authorizeExecution` on active/blocked throws `/suspended/`;
  `ExecutionService.providerEligibility('claude').eligible=false`;
  `evaluateAdapter(getAdapter('claude'), row) === 'unauthenticated'`; `gatherCandidates.providers` `[]`.
- Restored champions do not match any live model identifier (all sentinel).

### 3.7 New-rule fail closed (unchanged, independent rules)

Adding a `BEFORE UPDATE` abort trigger on `providers` (new rule) to the live DB before backup:
`restoreFullDatabaseBackup` throws `ERR_RESTORE_HARDENING_FAILED` and the target directory is
removed. Adding an `AFTER UPDATE` trigger on `feature_overrides` that re-enables the disabled
override: invariant failure `feature_overrides left N active/unsafe row(s)`, same error code,
target removed. After dropping the triggers, a clean retry restores: 39/39 transformations,
rowsChanged 20, pending reconciliation true with **7** decisions across 6 goals (the same main
fixture shape), `verifyRestoreRuntimeManifest.ok:true`.

### 3.8 Regression scope (keychain-free, no browser, no full suite, overlay `a726ad21`)

| Command (cwd) | Result |
|---|---|
| `cd apps/local-runtime && node --test test/v10-r02-w581-f4-residual-independent-audit.test.js` | **5 tests · 5 pass · 0 fail** |
| `cd apps/local-runtime && node --test test/v10-r02-w581-f4-residual-hardening.test.js` | **4 tests · 4 pass · 0 fail** (worker's updated file, incl. new W694-F1 test) |
| `cd apps/local-runtime && node --test $(ls test/v10-r02-*.test.js \| grep -v -E 'account-security-browser-e2e\|account-security-runtime-ui-validation\|account-terminal-rtl-validation')` | **188 tests · 185 pass · 3 skipped (opt-in env-gated) · 0 fail** — includes W581-F2 keyed/strict, W581-F3 value-scan, W683-F1/F1-failsafe, updated shared-evidence tests, and the 5 audit tests |
| `node --test packages/shall-product/test/restoreDrill.test.js` (repo root) | **44 tests · 44 pass · 0 fail** (42 → 44: new missing/invalid/pending/explicit-zero coverage) |
| `node scripts/secret-scan.mjs` (repo root, after product reset) | passed: **0 findings** (current tree, both new audit files included) |
| `git diff --check` | clean |

W581-F1, W581-F2 and W581-F3 targeted tests were exercised by the focused set with no failure; no
source touched by `a726ad21` affects those scanners/authenticity paths. Full `npm test`, macOS /
Chromium / account-security validation files and browser flows were intentionally not run.

## 4. How to reproduce the re-audit

From the audit worktree/branch (`3a5974b3` + audit update commit), temporarily overlay the fix
without committing product files:

```sh
git diff --name-only 80934839..a726ad21 | xargs git checkout a726ad21 --
cd apps/local-runtime && node --test test/v10-r02-w581-f4-residual-independent-audit.test.js
cd ../.. && git checkout HEAD -- $(git diff --name-only 80934839..a726ad21)
```

After the reset the audit branch is again audit-only (`git status` clean, only the two audit files
differ from the first audit commit). The audit's independent tests that encode the fixes are:
`… independent audit W694-F1 fixed: a DRAFT goal … blocks the restore drill; the restored approval
still satisfies claimDispatch after owner activate`, and
`… independent audit W694-F2 fixed: clean explicit-zero reconciliation passes; the same clean input
with the fact omitted is blocked (missing), not a silent pass`. The main fixture assertion covers
7 pending decisions / 6 goals across paused, draft, completed and archived states.

## 5. Limits / not claimed

- **W581-F4 remains OPEN** pending Lead acceptance/integration. This re-audit closes only the two
  independent-audit findings; it does not close W581-F4 as a program.
- **W581-F2** (unkeyed SHA-256 report surface) is unchanged and OPEN; **W581-F3**/**W581-F1**
  unaffected (targeted regression only).
- The approval blocker is evidence-level; GoalService still accepts the immutable old approval
  after an explicit owner transition; no owner reconciliation UI/API exists and `goal_approvals`
  is never rewritten (append-only triggers intact). This is a recorded boundary, not a new finding.
- The bare evaluator trusts caller-supplied facts once present/shaped; anchoring to the restored
  DB is provided only by the service adapter/manifest path. A caller-supplied forged zero fact in
  bare mode is the pre-existing evidence-input trust boundary.
- No R02/C4 acceptance, qualification, release GO, ledger/CP change, remote, merge or push.
- Fixtures are synthetic temp SQLite files only; no real DB, Keychain, credential, live account,
  device, network or deployment was touched.
