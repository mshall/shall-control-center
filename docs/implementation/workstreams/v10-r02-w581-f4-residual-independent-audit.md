# V10 R02 — W581-F4 residual hardening independent audit (w694)

> **Status:** `PASS_WITH_FINDINGS` — all declared w693 behaviours (39-table equality, 13 UPDATE-only
> rules, append-only `goal_approvals` untouched, latest-approved paused-goal reconciliation sealed in
> report/runtime-manifest, adapter forwarding, restoreDrill blocker, rollback) were independently
> reproduced with own fixtures. **Two residual findings** (`W694-F1` Medium, `W694-F2` Low) show a
> narrower residual authority and an evidence-contract omission not covered by the worker test.
> Neither invalidates the 13 rules. **W581-F4 overall remains OPEN; W581-F2 remains OPEN; W581-F3 and
> W581-F1 behaviour are unaffected. This is NOT R02/C4 acceptance or qualification and NOT a GO.**
>
> **Task:** `R02-W581-F4-RESIDUAL-AUDIT` · **Worker:** `w694-r02-f4-residual-audit`
> **Subject (read-only):** `8093483971b254a3d48a6d77e2b9ca4815f54bac` — w693 `fix(runtime): harden 13 residual restore authority tables and block pending goal approvals (R02-W581-F4-RESIDUAL)`
> **Base:** `c55aa2f493db8e9d8ea074167ade044482f08704` · **Branch:** `swarm/r02-f4-residual-audit`
> **Worktree:** `.worktrees/worker-694-r02-f4-residual-audit` · **As of:** 2026-12-24 (Asia/Dubai) · Node v24.15.0
> **Local-first:** local-only; no push/PR/merge/remote/fetch/gh; no Kiorly; zero spend; no credentials,
> Keychain/SecureStore, live data, network or deploy; synthetic temp SQLite fixtures only; no browser,
> no full suite. The only files added by this audit are the new independent test and this document.
> No product code, existing test, doc, ledger or pin was edited by the audit.

## 1. Verdict and findings

**Verdict: `PASS_WITH_FINDINGS` for the w693 declared slice.** The 26 → 39 table policy, every one of
the 13 new transitions/invariants, row-count/digest honesty, `goal_approvals` byte preservation,
sealed reconciliation re-derivation + tamper rejection, adapter forwarding, blocker details, real
service denial, fail-closed rollback and the W581-F1/F2/F3 regression matrices were independently
reproduced (new audit test 4/4 pass; focused keychain-free R02 186 tests 183 pass / 3 skipped / 0 fail;
`restoreDrill.test.js` 42/42). Details in §2–§4.

| Issue | Severity | Introduced by w693? | Finding | Recommendation |
|---|---|---|---|---|
| `W694-F1` | **Medium** — residual authority misses a state | **Yes (new blocker predicate is paused-only)** | `readRestoredGoalApprovalReconciliation` filters `g.state = 'paused'` (`apps/local-runtime/src/isolatedRestoreService.js:848`). The existing `goals` hardening rule deliberately leaves **draft** goals untouched (`state NOT IN ('draft',…)`). `GoalService.approve` only rejects terminal goals (`#assertWorkOpen`), so a draft goal can legitimately carry an `approved` current-revision `dispatch`/`complete`/`resume` decision. After restore that draft is still `draft` with the approval row intact; `readRestoredGoalApprovalReconciliation` reports `pendingOwnerReconciliation:false, pendingDecisions:0`, and the full adapter→drill evaluation is **`verdict:'pass', 0 blockers`**. On a writable copy of that sealed-clean target, the owner can `GoalService.activate()` (no `dispatch` approval blocker on activation) and then `claimDispatch()` succeeds with the pre-restore approval alone; no new `goal_approvals` row is created. This is the same residual class the w693 blocker was added for, only reachable through draft → activate instead of paused → resume. | Extend the reconciliation predicate beyond paused: include any non-terminal goal whose latest approved current-revision decision can still satisfy a reachable approval gate (at minimum `draft` + `paused`; terminal/old-revision/latest-rejected stay clean), or require explicit owner re-approval on draft activation. Add the draft case to the focused test. `W694-F1` is a coverage gap in the new blocker, not a defect in the 13 hardening transitions. |
| `W694-F2` | **Low** — evidence API fail-open on omission | **Yes (new optional fact)** | `evaluateRestoreRehearsal` is the public evidence evaluator (`packages/shall-product/src/restoreDrill.js:2159`, `:2161`). When `input.goalApprovalReconciliation` is absent, `checkGoalApprovalReconciliation` returns `evaluated:false` and adds **no** blocker; `collect()` marks `checks.goalApprovals.ok=true`, `diff.identical` includes `goalApprovals.ok`, and the report can be `verdict:'pass', ok:true, blockers:[]` even though a sealed paused-goal approval was pending. The independent test removes the field from a blocked adapter input and observes exactly that. The service path (`evaluateServiceRestoreEvidence` → `verifyServiceRuntimeManifest` → authoritative re-derivation) always forwards the fact and is **not** affected; this is the bare evaluator / caller-built-input contract. Similarly the bare evaluator trusts caller-supplied facts (a forged all-false object passes) — expected for a caller-evidence evaluator, but it means the fact is only authoritative when routed through the adapter. `docs/implementation/workstreams/v10-r02-restore-drill.md` §3.3 was also not updated with the new top-level field. | Fail closed on absence: add a missing-fact blocker when a restored runtime is present (or make `evaluated:false` prevent `verdict:'pass'`), and document the new input field in the restore-drill evidence schema. Keep the adapter anchoring unchanged. |

### Notes that are not findings

- `pendingDecisions` counts **latest approved** `(goal_id, revision_hash, scope)` rows (4 in the
  independent fixture: one `resume`, one `resume` after an earlier rejection, two scopes for one
  goal). A latest rejection after an earlier approval is clean; a latest approval after an earlier
  rejection is pending; terminal and old-revision approvals are clean. `pendingGoals` carries
  `{ goalId, scopes }`, sorted deterministically; the drill blocker repeats `pendingDecisions` and
  `pendingGoalIds` in `details`. Verified.
- The reconciliation reports any latest approved scope on a paused goal even where the policy is
  narrower (`approvalPolicy.requiredFor`); that is an over-block, not a fail-open.
- `goal_approvals` is never in either hardening list, is byte-identical before/after restore and both
  `trg_goal_approvals_no_update` / `trg_goal_approvals_no_delete` survive. Restore performs no
  INSERT/UPDATE/DELETE on it. History rows (`goal_revisions`, `goal_events`, `work_items`,
  `game_sandbox_ledger`, `models`) are byte-identical too.
- The never-matching champion identifier and entitlement prefix are pragmatic sentinels, not
  cryptographic guarantees (unchanged from the worker's stated limit). After restore no champion
  identifier equals a live model identifier and no entitlement product id matches a product.
- W581-F2 (unkeyed SHA-256 report surface) is unchanged and OPEN; the audit does not claim any new
  keyed-authenticity property. The 13 rules are UPDATE-only and row-count preserving; there is no
  new insert/delete/rewrite path.

## 2. Subject diff reviewed

`git diff --name-only c55aa2f4..80934839` — 15 files, +1682/−141:

- Product/behaviour: `apps/local-runtime/src/isolatedRestoreService.js` (13 rules + invariants, 3
  composite-PK `idColumn:null` declarations, `readRestoredGoalApprovalReconciliation` + manifest and
  report field + re-derivation, `schemaNotes`), `apps/local-runtime/src/restoreEvidenceAdapter.js`
  (validate + authoritative compare + forward), `packages/shall-product/src/restoreDrill.js`
  (13 registry names, issue code, `checkGoalApprovalReconciliation`, `diff.identical`).
- Tests: the new `v10-r02-w581-f4-residual-hardening.test.js` (827 lines) and count/pass-expectation
  updates in 10 existing R02 test files; docs: `v10-r02-w581-f4-residual.md` (new) and
  `v10-r02-w581-f4-remaining.md` (classification supersession). No ledger, CP, README, R01, help/UX,
  migration, dependency, historical evidence JSON or pin changed.

No existing rule SQL, engine function, scanner, authenticity code or manifest seal shape was edited
by w693 other than the additive reconciliation field in the sealed payload. `git diff --check` clean.

## 3. What was independently verified (all PASS)

New test: **`apps/local-runtime/test/v10-r02-w581-f4-residual-independent-audit.test.js`** (4 tests,
own fixtures, no import of the worker test). Run from `apps/local-runtime`.

### 3.1 Registry / static policy

- `ISOLATED_RESTORE_HARDENING_TABLES.length === 39`, `RESTORE_DRILL_HARDENING_TABLES.length === 39`,
  both unique and set-equal; the 13 new names are in both, not in `EXCLUDED_TABLE_ROWS`, and no policy
  table is row-excluded. `goal_approvals` is in neither list.
- All 39 `sql:` declarations in `HARDENING_RULES` start with `UPDATE` (no INSERT/DELETE rule SQL).
- Remaining classification appendix: 120 unique tables = H 51 · P 42 · C 18 · I 5 · A 3 · F 1, **R 0**;
  `benchmark_runs` = H, `work_items` = P; none of the 13 hardened names is also "remaining".

### 3.2 The 13 new rules on the independent fixture

One restore produced: **tablesInPolicy 39, transformations 39, invariantsChecked 37** (outbox +
watchdog absent in a migrate-only fixture), **tablesChanged 14** (devices + 13), **rowsChanged 20**;
receipts match; each `changedCount === changedRows.length === changedRowDigests.length`. The
independent adapter check `verifyServiceRestoreHardening(report,{sourceBefore,targetAfter})` was
`ok:true` — i.e. every claimed changed row id and before/after SHA-256/byte digest equals the
source/target manifests, including the three sorted-JSON composite identities.

| Table | Restored value in the fixture (history preserved) | Changed rows |
|---|---|---:|
| `agent_definitions` | `ag_active.lifecycle_status='paused'`; same `paused` `ag_paused` row and name/policies kept | 1 |
| `agent_integrations` | `enabled=0, selected=0, updated_at` stamped for enabled and selected-only rows; `ai_off` untouched; health/display kept | 2 |
| `feature_overrides` | `enabled=0`, `limit_value=3`, `source='contract'`, `expires_at` kept | 1 |
| `game_budgets` | `monthly_limit_cents=0`, `spent_cents=125`, currency kept; zero row untouched | 1 |
| `game_monetization_policies` | `sandbox_enabled=0`; CHECK-forced real payments/ads 0; gp2 untouched | 1 |
| `game_sandbox_entitlements` | all 3 `product_id` prefixed with `__shall-isolated-restore-revoked-entitlement__:`; `source`/`granted_at` kept; composite PK unique | 3 |
| `game_sandbox_wallets` | `balance_sparks=0`, `updated_at` stamped; `game_sandbox_ledger` unchanged | 1 |
| `model_champions` | `model_identifier='__shall-isolated-restore-revoked-champion__'`, `promoted_at` kept; no match to live models | 2 |
| `model_installations` | both rows `state='pending_reconciliation'`; path/disk/mem/installed_at kept | 1 |
| `objectives` | active + blocked → `mission_status='suspended', status='blocked'`; draft/suspended/completed untouched | 2 |
| `project_agent_availability` | `enabled=0`, mapping `(p1, ai_enabled|ai_off)` kept | 1 |
| `providers` | all `auth_status='not_authenticated'`, `eligibility_json='{}'`; kinds/display kept; NULL auth handled | 2 |
| `tenant_plans` | status `suspended`; edition/assignee/note kept | 1 |

`PRAGMA integrity_check` = `ok` and `PRAGMA foreign_key_check` = `[]` on the restored target.

### 3.3 `goal_approvals` and reconciliation honesty

- `goal_approvals`, `goal_revisions`, `goal_events`, `work_items`, `game_sandbox_ledger` and `models`
  rows are deep-equal source vs restored; both append-only triggers have the same names/count (2).
- `report.goalApprovalReconciliation` schema
  `shall.isolated-full-restore.goal-approval-reconciliation.v1`; `pendingOwnerReconciliation:true`,
  `pendingDecisions:4`, `pendingGoals` = the 3 expected goal ids (`resume`; `resume`; `complete` +
  `dispatch` sorted); the four clean scenarios are absent (rejected-only; approved then later
  rejected; terminal completed goal; old revision after `revise`). A paused goal whose `resume`
  approval came **after** an earlier rejection IS pending. It equals
  `report.runtimeManifest.goalApprovalReconciliation` and equals a fresh
  `readRestoredGoalApprovalReconciliation(readOnlyDb)`.
- `verifyRestoreRuntimeManifest({targetDir,passphrase})` `ok:true` re-derives the fact from the
  target DB; the worker's earlier independent tamper assertion is mirrored: a resealed runtime
  manifest claiming `pendingOwnerReconciliation:false / 0 / []` is rejected by
  `verifyServiceRuntimeManifest` with `runtime_manifest_goal_approval_reconciliation_mismatch` and
  forwards `goalApprovalReconciliation: null`.
- Adapter → `evaluateServiceRestoreEvidence`: `verdict:'blocked'`, `ok:false`, **only** blocker
  `restoreDrill/goal_approvals_pending_owner_reconciliation` with
  `details.pendingDecisions:4` and the 3 goal ids; `checks.goalApprovals.evaluated:true`,
  `pendingDecisions:4`, matching `pendingGoalIds`; `checks.data.ok:true` and
  `checks.data.hardening.rowsChanged:20` (the data check still passes its hardening allowance).

### 3.4 Real services deny on a writable copy of the restored target

- `AgentOrg.assign({agentId:'ag_active'})` throws `/paused/`; `selectRoleForTask(probe,'wi1',{agentId})`
  throws `/paused/`. `listAgentInventory` shows enabled=false/selected=false; `setAgentEnabled(true)`
  throws `/select and save|not ready/`.
- `CommercialReadinessService.getPlan('t1').status='suspended'`;
  `getPlanFeature('t1','proactive_intelligence').allowed=false` (planStatus suspended). After
  re-activating the plan in the probe copy, the disabled override still returns `allowed=false`.
- `GameStudioService.checkCostIntent('gp1',{amountCents:1}).allowed=false`;
  `earnSandboxSparks` and `purchaseSandboxProduct` throw `/sandbox/`; `getMonetization('gp1')` shows
  `sandboxEnabled:false`, `wallet.balanceSparks:0`, no owned product, the 2 revoked entitlement rows
  readable only as history.
- `MissionService.authorizeExecution('obj_active'|'obj_blocked')` throws `/suspended/`;
  `ExecutionService.providerEligibility('claude').eligible=false`; `evaluateAdapter(getAdapter('claude'), row)`
  = `unauthenticated`; `gatherCandidates(probe).providers` is `[]`.
- Restored champions do not match any live model identifier (all `CHAMPION_SENTINEL`).

### 3.5 New-rule fail closed (different rules than the worker's abort test)

Adding a `BEFORE UPDATE` abort trigger on `providers` (new rule) to the live DB before backup:
`restoreFullDatabaseBackup` throws `ERR_RESTORE_HARDENING_FAILED` ("… rolled back", trigger text) and
the target directory is removed. Adding an `AFTER UPDATE` trigger on `feature_overrides` that
re-enables the disabled override: invariant failure
`feature_overrides left N active/unsafe row(s)`, same error code, target removed. After dropping the
triggers, a clean retry restores: 39/39 transformations, rowsChanged 20, pending reconciliation true
(4 decisions), `verifyRestoreRuntimeManifest.ok:true`.

### 3.6 Regression scope (keychain-free, no browser, no full suite)

| Command (cwd) | Result |
|---|---|
| `cd apps/local-runtime && node --test test/v10-r02-w581-f4-residual-independent-audit.test.js` | **4 tests · 4 pass · 0 fail** (includes the two finding probes) |
| `cd apps/local-runtime && node --test test/v10-r02-w581-f4-residual-hardening.test.js` | **3 tests · 3 pass · 0 fail** |
| `cd apps/local-runtime && node --test $(ls test/v10-r02-*.test.js \| grep -v -E 'account-security-browser-e2e\|account-security-runtime-ui-validation\|account-terminal-rtl-validation')` | **186 tests · 183 pass · 3 skipped (opt-in env-gated) · 0 fail** — includes W581-F2 keyed/strict, W581-F3 value-scan, W683-F1/F1-failsafe, and the new audit tests |
| `node --test packages/shall-product/test/restoreDrill.test.js` (repo root) | **42 tests · 42 pass · 0 fail** |
| `node scripts/secret-scan.mjs` (repo root) | **passed: 2428 tracked text files, 0 findings** (current tree, new untracked audit file included) |
| `git diff --check` | clean |

W581-F1 (proactive boot predicate; W683 tests), W581-F2 (keyed/strict authenticity tests) and W581-F3
(value scan tests) were exercised by the focused R02 set with no failure; the audit did not modify
them and makes no claim beyond those targeted tests. Full `npm test`, macOS/Chromium/account-security
validation files and browser flows were intentionally not run.

## 4. Reproducing the two findings (independent test names)

- `W694-F1` — test `… independent audit FINDING: a DRAFT goal carrying an approved current-revision
  dispatch decision is not reconciled; the drill passes and claimDispatch succeeds after owner
  activate`: `createFixture({withPausedPending:false})` (rejected/terminal/old-revision + a draft
  goal approved for `dispatch`), backup/restore, reconciliation `false/0/[]`,
  `evaluateServiceRestoreEvidence` `verdict:'pass'`, 0 blockers; copy target → `GoalService.activate`
  → `checkDispatch.allowed:true` → `claimDispatch.claimed:true` with the approval row count
  unchanged; control draft with no approval → `allowed:false`, `approval_required`.
- `W694-F2` — test section after the blocked evaluation: clone `evaluation.input`, delete
  `goalApprovalReconciliation`, `evaluateRestoreRehearsal(stripped,{now})` →
  `checks.goalApprovals.evaluated:false`, `checks.goalApprovals.ok:true`, `verdict:'pass'`,
  `blockers:[]` (the same input with the fact present is `blocked`).
- Finding probe locations: test file lines ~757–768 (`W694-F2`) and ~772–830+ (`W694-F1`).

## 5. Limits / not claimed

- **W581-F4 remains OPEN** pending lead integration and any follow-up; this audit does not close it
  and adds no owner-reconciliation UI/API.
- **W581-F2** (unkeyed SHA-256 report surface) is unchanged and open; **W581-F3** and **W581-F1** are
  unaffected by this slice (targeted regression only).
- No R02/C4 acceptance, qualification, release GO, ledger/CP change, remote, merge or push.
- The draft-goal finding needs an explicit owner `activate`; it is not automatic dispatch. It is
  reported at Medium because it defeats the same approval-gate semantics the paused-goal blocker is
  meant to protect and because the full drill reports `pass` with zero blockers for that state.
- `W694-F2` does not affect `evaluateServiceRestoreEvidence` (production path), which was verified to
  block and to reject a resealed zeroed manifest; it affects the bare public evaluator / any
  caller-built evidence input that omits the new field.
- The fixture targets are synthetic temp SQLite files only; no real DB, Keychain, credential, live
  account, device, network or deployment was touched.
