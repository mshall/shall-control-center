# V10 R02 — W581-F4 residual authority hardening (39 tables) + goal-approvals blocker

> **Status:** `BUILT` · `FIXTURE_TESTED` · `VERIFIED_TEST` (targeted, keychain-free) — isolated
> restore hardening advances from the w680/w691 **26-table** policy to **39 tables** by hardening
> the 13 former class-R authority/claim tables, reclassifies the 2 inert remainder tables, and adds
> an explicit `restoreDrill/goal_approvals_pending_owner_reconciliation` blocker for the immutable
> append-only `goal_approvals` residual. **Local commit only; not pushed, not merged, not
> independently audited, and NOT a claim that W581-F4 is closed.** W581-F2/F3/F1 boundaries
> unchanged; ledger/CP/R01/UX/help/pins untouched; no GO / R02-C4 qualification.
> No full `npm test`, no browser, no Keychain/SecureStore/credentials, no real account/device/
> network/deployment/spend was used.
>
> **Audit follow-up (W694):** independent audit of `80934839` = `PASS_WITH_FINDINGS` — W694-F1
> (Medium) and W694-F2 (Low) are fixed on top of it in this same branch/worktree; W581-F4 stays
> OPEN pending re-audit. See §2.1/§2.2/§5.3.
>
> **Reapproval follow-up (W696, `R02-RESTORE-REAPPROVAL`):** the restored runtime now requires
> fresh explicit owner approval. Restore hardening raises a persistent approval watermark
> (`PRAGMA user_version` = the highest `goal_approvals.rowid` at restore time); `GoalService`
> accepts only approvals appended after that epoch for `dispatch`/`resume`/`complete`, `view`
> hides stale decisions and `proof` marks each decision `eligible`. Pre-restore approvals stay
> byte-identical in the append-only ledger but no longer satisfy any gate; a fresh explicit
> `approve()` after the restore does. W581-F4 stays OPEN pending independent re-audit; the
> pre-W696 independent audit's "old approval still satisfies" assertions are superseded. See §2.3/§5.4.

**Task:** `R02-W581-F4-RESIDUAL` · **Worker:** `w693-r02-f4-residual`
**Branch:** `swarm/r02-f4-residual-residual` · **Base:** `c55aa2f493db8e9d8ea074167ade044482f08704`
**Worktree:** `.worktrees/worker-693-r02-f4-residual` · **As of:** 2026-12-24 (Asia/Dubai)

## 1. Result in one page

`ISOLATED_RESTORE_HARDENING_TABLES` and `RESTORE_DRILL_HARDENING_TABLES` go **26 → 39** (equal,
unique sets). Thirteen UPDATE-only rules neutralise the former class-R live authority / economic
claims **before the restored target is sealed** (same single `BEGIN IMMEDIATE` hardening
transaction, same engine: unchanged row count, `changes` equals observed changed rows, invariant
`... .c = 0`, before/after SHA-256 + byte digests).

| Former R table | Restored transition (row count unchanged) | Why safe / invariant |
|---|---|---|
| `agent_definitions` | `lifecycle_status='active'` → `paused` | `AgentOrg.assign` and role selection refuse a non-active agent; `paused` is the same reversible lifecycle pause emergency control writes; scopes/budgets/policies kept |
| `agent_integrations` | `enabled` and `selected` → 0; `updated_at` stamped | `setAgentEnabled` requires `selected`, the UI treats enabled as ready; installation/health/capability inventory kept; owner re-selects/enables |
| `feature_overrides` | `enabled=1` → 0; `updated_at` stamped | `CommercialReadinessService.getPlanFeature` returns `allowed=false` for a disabled override; limit/source/expiry history kept |
| `game_budgets` | `monthly_limit_cents` → 0; `updated_at` stamped | `checkCostIntent` allows `amountCents <= max(0, limit - spent)`; zero limit denies every positive amount; `spent_cents`/`currency` kept |
| `game_monetization_policies` | `sandbox_enabled=1` → 0; `updated_at` stamped | `earnSandboxSparks`/`purchaseSandboxProduct` require the sandbox flag; `real_payments_enabled`/`ads_enabled` stay schema-CHECK-forced 0 |
| `game_sandbox_entitlements` | every `product_id` prefixed with the never-matching revoked-entitlement sentinel (`__shall-isolated-restore-revoked-entitlement__:`); original id remains after the prefix | `getMonetization` no longer matches a `MONETIZATION_PRODUCTS` id (`owned=false`); `source`/`granted_at` kept; composite-PK synthetic ids stay aligned because a common prefix preserves sorted-JSON order; applied to every row whenever any row is un-prefixed so the rule is idempotent |
| `game_sandbox_wallets` | `balance_sparks` → 0; `updated_at` stamped | sandbox balance is economic state; `game_sandbox_ledger` history is preserved unchanged |
| `model_champions` | `model_identifier` → never-matching `__shall-isolated-restore-revoked-champion__`; `updated_at` stamped | routers only prefer/boost a champion whose identifier matches a live local model; `model_version`/`promoted_at`/`review_id` history kept; standard live ranking applies |
| `model_installations` | `state` → `pending_reconciliation` (non-installed) | no schema CHECK on state; the `/api/v1/models` installation list is display metadata (routers never read it); path/disk/mem/installed_at kept; composite-PK synthetic ids stable (state follows the unique key) |
| `objectives` | non-draft/non-terminal `mission_status` → `suspended`; `status` → `blocked`; `updated_at` stamped | `MissionService.authorizeExecution/queueSteps/startStep/...` refuse a suspended mission; `mission_events` (including any prior execution authorization) is history and stays; draft/terminal/suspended rows untouched |
| `project_agent_availability` | `enabled` → 0; `updated_at` stamped | documented as not yet wired to routing, so defensive fail-closed hardening; the `(project_id, agent_key)` mapping stays |
| `providers` | `auth_status` → `not_authenticated`; `eligibility_json` → `'{}'` | `auth_status='authenticated'` and `eligibility_json.unattendedEligible` are the two live gates (router candidate query, `ExecutionService.providerEligibility`, `evaluateAdapter`); provider rows/kind/display-name kept; owner must re-authenticate |
| `tenant_plans` | `status='active'` → `suspended`; `updated_at` stamped | `getPlanFeature` returns `allowed=false` (`plan is suspended`); edition/assignment history kept |

The two remaining w680 class-R rows were reclassified, not hardened:

- `benchmark_runs` → **H** (write-only benchmark outcome evidence from `recordSuiteResult`; no
  runtime code reads or dispatches it).
- `work_items` → **P** (planning/workflow state; the `stage` CHECK gates flow transitions only —
  no execution gate or candidate query reads it; provider/model/device policy columns are
  constraints, not live grants).

Class R is now empty. Classification counts after this slice: **H 51 · P 42 · C 18 · R 0 · I 5 ·
A 3 · F 1 = 120** remaining tables (`171 data − 37 migration policy − 14 row-excluded`). See
`v10-r02-w581-f4-remaining.md` §2.2/§6 for the updated appendix.

## 2. goal_approvals — append-only decision history, explicit blocker (not a rewrite)

`goal_approvals` is append-only by schema triggers (`trg_goal_approvals_no_update` /
`trg_goal_approvals_no_delete` raise `goal_approvals is append-only`). Restore still NEVER
INSERTs, UPDATEs or DELETEs it, and it is not in either hardening table list.

The residual was exactly: after the goals rule pauses a goal, an `approved` decision for the
goal's **current revision** still satisfies `GoalService.#approvalPolicyBlockers` if the owner
later explicitly resumes the goal (`dryRunResume`/`resume` and the `dispatch`/`complete` gates read
the latest decision for `(goal_id, revision_hash, scope)`).

**W696 update:** this runtime reuse is now closed — GoalService ignores approvals at or below the
restore epoch (see §2.3). Pre-restore approved decisions are still recorded in the immutable
append-only ledger and still reported as pending owner reconciliation by the restore-drill
evidence until the owner records a fresh explicit decision.

### 2.1 New verified fact

`readRestoredGoalApprovalReconciliation(db)` in `isolatedRestoreService.js` (schema
`shall.isolated-full-restore.goal-approval-reconciliation.v1`) mirrors that gate exactly:

- **ANY goal state** (no state filter) whose current revision row
  (`goal_revisions.version = goals.current_revision`) has a `goal_approvals.revision_hash` equal
  to its `content_hash`;
- for each `(goal_id, revision_hash, scope)`, only the **latest** decision by `rowid` is read
  (same ordering as `GoalService.#latestApproval`);
- only `decision='approved'` rows count. A latest rejection or an old-revision approval (hash
  mismatch) does not.

**W694-F1 (Medium) fix — no state filter.** The first revision filtered `goals.state='paused'`.
The audit showed a **draft** goal can legally hold an approved current-revision `dispatch`
decision (approve() accepts any non-terminal goal); after restore it stays draft, the fact
reported 0, the drill passed, and on a writable copy `GoalService.activate()` (which does not
run the approval preflight) followed by `claimDispatch()` succeeded with the old approval. The
same reachability exists from every other state: `archive()` accepts any non-deleted state,
`restore()` returns archived/deleted goals to paused, and `resume()` then accepts a current
approved resume decision. The query is therefore state-independent; pendingGoals/goalIds now
report draft/paused/completed/etc. goals alike. The probe copy in the main test still proves the
old approval would satisfy `activate()→claimDispatch()` (draft) and
`archive()→restore()→resume()` (completed) — which is exactly why the restore-drill blocks them.

The deterministic fact object carries
`{ schema, pendingOwnerReconciliation: boolean, pendingDecisions: number,
pendingGoals: [{ goalId, scopes }], policy }` (no approver PII).

### 2.2 Where it is sealed and verified

- **Restore** computes the fact from the actual restored DB after hardening and puts it in the
  sealed runtime manifest (`runtimeManifest.goalApprovalReconciliation`) and the recovery report
  (`report.goalApprovalReconciliation`).
- **`verifyRestoreRuntimeManifest`** re-derives it from the actual restored DB and throws
  `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED` when the sealed value does not match.
- **`verifyServiceRuntimeManifest`** validates the manifest fact shape and compares it to the
  authoritative re-derivation (`runtime_manifest_goal_approval_reconciliation_invalid` /
  `..._mismatch`); only then does it forward `goalApprovalReconciliation` into the adapter input.
- **`restoreDrill`** has a new check category `checks.goalApprovals`
  (`checkGoalApprovalReconciliation`). When the fact says pending (or any pending count / goal is
  non-zero) it adds issue code
  `restoreDrill/goal_approvals_pending_owner_reconciliation`, so the evaluator report is
  `verdict: 'blocked'`, `ok: false` — not a silent pass.
- **W694-F2 (Low) fix — the fact is REQUIRED evidence.** A bare `evaluateRestoreRehearsal(input)`
  that omitted `goalApprovalReconciliation` used to evaluate `evaluated:false, ok:true` and could
  pass. Now omission/null adds `restoreDrill/goal_approval_reconciliation_missing`, wrong schema
  or malformed shape adds `restoreDrill/goal_approval_reconciliation_invalid` (the fact must
  carry the schema string, boolean `pendingOwnerReconciliation`, safe-integer `pendingDecisions`
  and a valid `pendingGoals` array). All direct-evaluator test inputs now pass an explicit zero
  fact; missing/unknown runtime manifests lose the adapter-forwarded fact and therefore get the
  missing blocker on top of `runtime_manifest_missing`. The field is documented in
  `v10-r02-restore-drill.md` §3.3/§3.4/§3.6.
- The blocked report records `details: { pendingDecisions, pendingGoalIds }`.

The blocker is not a security rewrite: the approval rows stay byte-identical and the owner can
still explicitly resume the goal. The restore-drill evidence is blocked **pending explicit owner
reconciliation**. No reconciliation UI/API is added here.

### 2.3 W696 runtime reapproval — restore epoch in `PRAGMA user_version`

The residual was runtime-level: the evidence-level drill blocker did not stop `GoalService` from
accepting a pre-restore approved decision after an explicit transition. `R02-RESTORE-REAPPROVAL`
closes that without touching `goal_approvals` rows (byte-identical, row count unchanged, both
append-only triggers intact):

- **Marker:** the existing `goals` hardening rule's transaction also runs
  `applyRestoreGoalApprovalEpoch`: it sets SQLite application metadata
  `PRAGMA user_version = MAX(current epoch, MAX(goal_approvals.rowid))`. This is not a row and
  not a table, so the row-count / changed-row digest / invariant engine is unchanged
  (`tablesInPolicy` stays 39, `rowsChanged` and `transformations` counts are unchanged).
  A never-restored DB keeps SQLite's default `user_version = 0`, so all existing approvals stay
  eligible — normal behaviour is unchanged. The value is monotonic: a later restore raises it
  again, invalidating approvals that were fresh after the previous restore.
- **Enforcement:** `GoalService.#approvalEpoch()` reads `PRAGMA user_version`;
  `#latestApproval` / `#approvalViews` only accept `goal_approvals` rows with `rowid > epoch`;
  `view.approvals` therefore hides stale decisions (dispatch reasons fall back to
  `approval_required`), and `proof()` reports `approvalEpoch` plus `eligible: boolean` per
  immutable approval row (history is still complete). `approve()` appends a new row with
  `rowid > epoch`, so a fresh explicit owner approval works. No approval is inserted silently.
- **Evidence:** `readRestoredGoalApprovalReconciliation` now returns and seals `restoreEpoch`
  (and its pending query only counts stale approvals at or below the epoch, so fresh approvals
  clear `pendingOwnerReconciliation` on a re-derivation). The runtime manifest re-derivation
  compares the whole fact (epoch included); the restoreDrill `goalApprovals` check validates
  `restoreEpoch` when present and reports it. Wording now says the pre-restore decisions are
  outside the restore epoch and no longer satisfy a GoalService gate — fresh explicit owner
  approval is required. The evidence-level `restoreDrill/goal_approvals_pending_owner_reconciliation`
  blocker is kept until such a fresh approval exists.
- **Tests:** `apps/local-runtime/test/v10-r02-restore-reapproval.test.js` covers draft, paused
  (resume, and resume+dispatch), archived, deleted, completed, cancelled, verifying/complete and
  hardened-active states, the fresh approval path for every scope, the unchanged
  non-restored behavior and a second-generation restore. `restoreDrill.test.js` covers epoch
  validation. The pre-W696 independent audit's old-approval-acceptance assertions now fail by
  design and need independent re-audit; worker tests were updated.
- **W697-F1 (Low) hardening:** both epoch readers now fail closed instead of coercing a negative
  `PRAGMA user_version` to 0 ("never restored"). `GoalService.#approvalEpoch()` throws
  `goals/integrity`; `readRestoreApprovalEpoch()` throws (so
  `verifyRestoreRuntimeManifest` reports tamper). Values outside SQLite's non-negative 32-bit
  `user_version` range are treated as corrupt metadata — no approval is eligible. The restore
  writer already rejected such values; fresh-approval semantics are unchanged. Covered by the
  W697-F1 test in `v10-r02-restore-reapproval.test.js`.

## 3. Rules added (exact SQL / invariants)

All 13 use the existing engine, with explicit `idColumn`s where the PK is not named `id`:
`agent_key` (`agent_integrations`), `game_id` (`game_budgets`, `game_monetization_policies`,
`game_sandbox_wallets`), `task_category` (`model_champions`), `tenant_id` (`tenant_plans`), and
`idColumn: null` for composite-PK tables (`game_sandbox_entitlements`,
`model_installations`, `project_agent_availability`) whose sorted-JSON `row:N` identities are
stable because the changed columns follow the unique key columns.

```sql
-- agent_definitions
UPDATE agent_definitions SET lifecycle_status = 'paused' WHERE lifecycle_status = 'active';
-- invariant: COUNT(*) WHERE lifecycle_status = 'active' = 0

-- agent_integrations
UPDATE agent_integrations SET enabled = 0, selected = 0, updated_at = ? WHERE enabled <> 0 OR selected <> 0;
-- invariant: COUNT(*) WHERE enabled <> 0 OR selected <> 0 = 0

-- feature_overrides
UPDATE feature_overrides SET enabled = 0, updated_at = ? WHERE enabled <> 0;
-- invariant: COUNT(*) WHERE enabled <> 0 = 0

-- game_budgets
UPDATE game_budgets SET monthly_limit_cents = 0, updated_at = ? WHERE monthly_limit_cents <> 0;
-- invariant: COUNT(*) WHERE monthly_limit_cents <> 0 = 0

-- game_monetization_policies
UPDATE game_monetization_policies SET sandbox_enabled = 0, updated_at = ? WHERE sandbox_enabled <> 0;
-- invariant: COUNT(*) WHERE sandbox_enabled <> 0 OR real_payments_enabled <> 0 OR ads_enabled <> 0 = 0

-- game_sandbox_entitlements (prefix = '__shall-isolated-restore-revoked-entitlement__:')
UPDATE game_sandbox_entitlements SET product_id = '<prefix>' || product_id
 WHERE EXISTS (SELECT 1 FROM game_sandbox_entitlements
               WHERE substr(product_id, 1, length('<prefix>')) <> '<prefix>');
-- invariant: COUNT(*) WHERE substr(product_id, 1, length('<prefix>')) <> '<prefix>' = 0
-- (prefixes every row whenever any row is un-prefixed: order-preserving, idempotent)

-- game_sandbox_wallets
UPDATE game_sandbox_wallets SET balance_sparks = 0, updated_at = ? WHERE balance_sparks <> 0;
-- invariant: COUNT(*) WHERE balance_sparks <> 0 = 0

-- model_champions (sentinel = '__shall-isolated-restore-revoked-champion__')
UPDATE model_champions SET model_identifier = '<sentinel>', updated_at = ?
 WHERE model_identifier <> '<sentinel>';
-- invariant: COUNT(*) WHERE model_identifier <> '<sentinel>' = 0

-- model_installations
UPDATE model_installations SET state = 'pending_reconciliation' WHERE state <> 'pending_reconciliation';
-- invariant: COUNT(*) WHERE state <> 'pending_reconciliation' = 0

-- objectives
UPDATE objectives SET mission_status = 'suspended', status = 'blocked', updated_at = ?
 WHERE mission_status IN ('assessing','planning','ready','active','monitoring','waiting','blocked','reviewing','verified');
-- invariant: COUNT(*) WHERE mission_status IN (<same list>) = 0

-- project_agent_availability
UPDATE project_agent_availability SET enabled = 0, updated_at = ? WHERE enabled <> 0;
-- invariant: COUNT(*) WHERE enabled <> 0 = 0

-- providers
UPDATE providers SET auth_status = 'not_authenticated', eligibility_json = '{}'
 WHERE auth_status IS NOT 'not_authenticated' OR eligibility_json <> '{}';
-- invariant: COUNT(*) WHERE auth_status IS NOT 'not_authenticated' OR eligibility_json <> '{}' = 0

-- tenant_plans
UPDATE tenant_plans SET status = 'suspended', updated_at = ? WHERE status = 'active';
-- invariant: COUNT(*) WHERE status = 'active' = 0
```

`schemaNotes` gains `agentDefinitions`, `agentIntegrations`, `featureOverrides`, `gameBudgets`,
`gameMonetizationPolicies`, `gameSandboxEntitlements`, `gameSandboxWallets`, `modelChampions`,
`modelInstallations`, `objectives`, `projectAgentAvailability`, `providers`, `tenantPlans`,
`goalApprovalReconciliation`.

## 4. Files changed (this slice)

| File | Change |
|---|---|
| `apps/local-runtime/src/isolatedRestoreService.js` | 13 policy entries + 13 rules/invariants; `idColumn` fixes for the new PKs; `readRestoredGoalApprovalReconciliation` + schema constant; manifest/report field; `verifyRestoreRuntimeManifest` re-derivation; `schemaNotes` |
| `apps/local-runtime/src/restoreEvidenceAdapter.js` | `verifyServiceRuntimeManifest` validates/forwards the reconciliation fact; `mapServiceRestoreToDrillInput` carries `goalApprovalReconciliation` |
| `packages/shall-product/src/restoreDrill.js` | 13 names in `RESTORE_DRILL_HARDENING_TABLES`; new issue codes + `checkGoalApprovalReconciliation` check/category `goalApprovals`; `diff.identical` includes it; W694-F2 required-fact validation (missing/invalid blockers) |
| `packages/shall-product/test/restoreDrill.test.js` | W694-F2 tests: required fact, malformed/wrong-schema invalid, pending blocks, clean explicit-zero pass; all shared evidence now carries the fact |
| `apps/local-runtime/test/v10-r02-w581-f4-residual-hardening.test.js` | **NEW** 4 focused tests: 13-table transitions + real-service denial + all-state `goal_approvals` blocker; clean pass + second-generation idempotence; W694-F1 draft→activate/claim blocker; new-rule SQL-abort/invariant fail-closed |
| existing R02 hardening/audit tests | 26→39 counts, `invariantsChecked` +13, durable-jobs expected table list/rowsChanged, and the two old "pass with live paused-goal approval" assertions now expect the explicit blocker |
| `docs/implementation/workstreams/v10-r02-w581-f4-remaining.md` | supersession note; classification counts (120 remainders, class R 0) + appendix rows updated |
| `docs/implementation/workstreams/v10-r02-restore-drill.md` | §3.3 required `goalApprovalReconciliation` field + shape/reachability; §3.4 `checks.goalApprovals`; §3.6 blocker codes |
| this doc | **NEW** handoff (W694-F1/F2 follow-up included) |

**Not touched:** ledger rows, `CURRENT_CHECKPOINT.md`, `README`, R01, Help/UX, migration SQL,
dependencies, UI/help source, historical evidence JSON, pins. No remote, fetch, push, PR, merge,
deploy, network, credentials or real data. Synthetic temp fixtures only; the restored target is
never mutated by the test probes (service-denial probes use a copied DB).

## 5. Verification performed (targeted, keychain-free, synthetic temp dirs)

| Command (cwd `apps/local-runtime` unless noted) | Result |
|---|---|
| `node --test test/v10-r02-w581-f4-residual-hardening.test.js` | **4 tests · 4 pass · 0 fail** |
| `node --test $(ls test/v10-r02-*.test.js \| grep -v -E 'account-security-browser-e2e\|account-security-runtime-ui-validation\|account-terminal-rtl-validation')` | **183 tests · 180 pass · 3 skipped (opt-in env-gated) · 0 fail** |
| the same 3 opt-in files with `SHALL_V10_R02_BACKUP_DRILL=1`, `SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1`, `SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1` + temp evidence paths | **3 tests · 3 pass · 0 fail** |
| `node --test ../../packages/shall-product/test/restoreDrill.test.js` (from `apps/local-runtime`) | **44 tests · 44 pass · 0 fail** |
| `node scripts/secret-scan.mjs` (repo root, current staged+untracked tree before commit) | **passed: 2427 tracked text files, 0 findings** (current tree only) |
| `git diff --check` | clean |

### 5.1 What the new focused test proves

- **Registries**: 39 unique equal entries; the 13 new names are in both and not in
  `EXCLUDED_TABLE_ROWS`; `goal_approvals` stays outside both lists.
- **Row-level transitions / history** for all 13 tables: active→paused, enabled/selected cleared,
  override disabled with limit/source/expiry kept, budget limit 0 with `spent_cents` kept,
  sandbox disabled, entitlement ids prefixed with source/granted_at kept, wallet zeroed,
  champion sentinel with version/promoted_at kept, installation state pending with path/disk/mem
  kept, mission suspended with status blocked and draft/terminal/suspended rows untouched,
  availability disabled with mapping kept, provider gates cleared, tenant plan suspended with
  edition/assignment history kept.
- **`goal_approvals`**: all 5 source decisions in the main fixture byte-identical (paused
  current-revision approved resume, draft current-revision approved dispatch, rejected,
  completed-goal approved resume, old-revision approved), both triggers intact, never a hardening
  transformation. The restored paused/draft/completed states and current-revision hashes are
  asserted.
- **Sealed + re-derived blocker fact**: report/manifest facts have `pendingOwnerReconciliation=true`,
  `pendingDecisions=3`, `pendingGoals` = paused(resume) + draft(dispatch) + completed(resume); a
  read-only re-derivation on the target DB equals the report exactly.
- **Real services deny** (on a writable copy): `AgentOrg.assign` throws paused; `listAgentInventory`
  shows enabled/selected false and `setAgentEnabled` refuses; `CommercialReadinessService` plan is
  suspended and, after re-activating the plan in the probe copy, the disabled override still
  denies; `GameStudioService.checkCostIntent` denies, `earnSandboxSparks`/`purchaseSandboxProduct`
  throw, `getMonetization` shows sandbox false / 0 balance / no owned products; `MissionService
  .authorizeExecution` refuses the suspended mission; `gatherCandidates` has no authenticated
  provider candidate.
- **The residual was real (pre-W696)**: on the probe copy, `dryRunResume` reported `eligible=true`
  and `GoalService.resume` succeeded (paused); `activate()→claimDispatch()` succeeded (draft,
  W694-F1) and `archive()→restore()→resume()` succeeded (completed). Since W696 those same
  transitions block with `approval_required` until a fresh explicit approval is appended; the
  old assertions in the independent audit are superseded (§2.3).
- **Evaluator**: `evaluateServiceRestoreEvidence` → `verdict:'blocked'`, `ok:false`, exactly the
  `restoreDrill/goal_approvals_pending_owner_reconciliation` blocker, `checks.goalApprovals`
  records `evaluated:true`, `pendingDecisions:3`, the three goal ids in `pendingGoalIds`; data
  hardening check still passes with `rowsChanged=20` / 14 changed tables (`devices` + 13 new).
- **W694-F1 dedicated draft test**: a fixture whose only pending approval is a draft goal's
  approved current-revision `dispatch` decision reports `pendingDecisions=1`,
  `pendingGoals=[{goalId,scopes:['dispatch']}]`, and the evaluator blocks with that goal id; on a
  writable copy `activate()` then `claimDispatch()` returns `claimed:true` (the block is the
  restore-drill verdict).
- **Negative control**: a fixture with rejected (paused + terminal-goal) and old-revision
  approvals only has `pendingOwnerReconciliation=false`, `pendingDecisions=0`, and the evaluator
  **passes** with no blockers while still `checks.goalApprovals.evaluated=true`.
- **W694-F2**: `restoreDrill` unit tests prove omission/null → `goal_approval_reconciliation_missing`;
  wrong schema / non-integer count / bad pendingGoals entries → `goal_approval_reconciliation_invalid`;
  pending → `goal_approvals_pending_owner_reconciliation`; clean explicit-zero → pass.
- **Tamper**: resealing a forged manifest that claims zero pending approvals is rejected by
  `verifyServiceRuntimeManifest` with `runtime_manifest_goal_approval_reconciliation_mismatch`
  (the authoritative DB re-derivation wins).
- **Second generation**: a backup of the restored target restores with `rowsChanged=0` for all 39
  rules (including the entitlement prefix) — hardening is idempotent.
- **Fail closed**: a BEFORE UPDATE abort on the new `agent_definitions` rule and an AFTER UPDATE
  trigger that re-opens `tenant_plans.status='active'` both produce `ERR_RESTORE_HARDENING_FAILED`,
  roll back and remove the target; a clean retry restores with `tablesInPolicy=39`, `rowsChanged=20`
  and the pending-approval blocker. `PRAGMA integrity_check` = ok, `PRAGMA foreign_key_check` = [].

### 5.2 Existing behaviour preserved

- The fail-closed engine (single transaction, row-count check, changed-row digest binding,
  invariant check `<table> left N active/unsafe row(s)`, rollback + target removal) is unchanged.
- W581-F2 strict/keyed authenticity unchanged: the reconciliation fact lives inside the already
  keyed-authenticity-covered report/manifest; no signing code touched.
- W581-F3 content-aware credential value scan unchanged; no scanner source touched.
- F1 proactive-scan boot fail-closed (`Boolean(savedProactiveSchedule?.enabled)` and no inserted
  row) unchanged; its test passed in the suite.
- `goal_approvals` append-only triggers are untouched and no INSERT/UPDATE/DELETE is attempted.

### 5.3 W694 follow-up (fixed on top of 80934839)

- **W694-F1 (Medium, fixed):** `readRestoredGoalApprovalReconciliation` no longer filters
  `goals.state='paused'`; any state with an approved latest decision for the current revision is
  pending (draft→activate→claimDispatch and archived/deleted/completed→archive→restore→resume
  are reachable without an approval preflight). New dedicated test `W694-F1` reproduces the draft
  case, blocks it (`restoreDrill/goal_approvals_pending_owner_reconciliation`), and proves on a
  writable probe copy that the old approval would satisfy `activate()` + `claimDispatch()`.
- **W694-F2 (Low, fixed):** `goalApprovalReconciliation` is required evaluator evidence; omission
  adds `restoreDrill/goal_approval_reconciliation_missing`, malformed/wrong schema adds
  `restoreDrill/goal_approval_reconciliation_invalid`. `makeEvidence()` in the pure restoreDrill
  tests now supplies an explicit zero fact; new unit tests cover missing/invalid/pending/clean.
  Documented in `v10-r02-restore-drill.md` §3.3/§3.4/§3.6. Existing R02 exact-blocker tests that
  omit the runtime manifest now include the additional missing-fact blocker.

### 5.4 W696 verification (targeted, keychain-free, synthetic temp fixtures)

- `node --test apps/local-runtime/test/v10-r02-restore-reapproval.test.js` — **3 tests · 3 pass**:
  every restored state (draft/paused/resume+dispatch/archived/deleted/completed/cancelled/
  verifying→complete/hardened-active), blocked stale approval, fresh explicit approval for every
  scope, untouched append-only ledger + triggers, sealed `restoreEpoch`/manifest re-derivation,
  unchanged non-restored behaviour, a second-generation restore that raises the epoch again, and
  W697-F1: negative/out-of-range `PRAGMA user_version` is corrupt in both readers, the writer
  rejects the source and the sealed manifest rejects the tampered target.
- `node --test packages/shall-product/test/goals.test.js` — 18 pass.
- `node --test packages/shall-product/test/restoreDrill.test.js` — 45 pass (incl. new epoch
  validation/required-shape tests).
- `node --test apps/local-runtime/test/v65-goals-lifecycle.test.js`,
  `v65-goals-lifecycle-e2e.test.js`, `v7-p002-queue-goals-characterization.test.js` — 12 pass,
  1 opt-in browser test skipped.
- targeted R02 suite (3 browser/terminal-RTL files excluded): 191 tests · **186 pass** · 3 skipped
  (opt-in) · **2 fail**. The two failures are the pre-W696 independent audit assertions
  `v10-r02-w581-f4-residual-independent-audit.test.js:749/755` and `:907` that explicitly require
  the fixed vulnerability (`dryRunResume` eligible / `claimDispatch` allowed with the old
  approval after restore). The independent audit was not edited; it must be re-audited against
  this slice. All other tests passed including the remaining/residual worker tests (updated for
  the new behaviour) and the other independent audits.
- `node scripts/secret-scan.mjs` — passed, 0 findings; `git diff --check` — clean.

## 6. Honest limits / remaining gaps

- **W581-F4 is NOT closed.** This is a local-first worktree commit awaiting independent re-audit
  and Lead integration. Ledger/CP/R01/README/Help/pins deliberately not flipped.
- **W581-F2 (unkeyed SHA-256 seals) remains OPEN** — unchanged.
- **W581-F3 (content-aware credential scan) unaffected** — unchanged.
- **R02/C4 is not qualified/accepted; no GO.**
- **Owner reapproval (W696) is enforced at runtime, not only by the drill**: a restore with ANY
  goal whose current-revision latest approval is `approved` (draft, paused, archived/deleted, or
  terminal history reachable through GoalService transitions) still blocks the restore-drill
  evidence until a fresh explicit owner approval is appended. `GoalService` now rejects every
  pre-restore decision (rowid at or below the `PRAGMA user_version` restore epoch) for
  dispatch/resume/complete: the owner must call `approve()` again after the restore.
  `goal_approvals` history stays append-only and byte-identical. The pre-W696 evidence-only
  limitation (old approvals still satisfying GoalService gates) no longer holds.
- **W694-F2 boundary**: any direct caller of `evaluateRestoreRehearsal` must supply
  `goalApprovalReconciliation` (schema + booleans/counts as documented); callers that omit it
  now block. The service adapter forwards it only after verifying the sealed runtime-manifest
  fact.
- **`goal_approvals` remains immutable history** and readable; the restore target itself is still
  produced (`restoreFullDatabaseBackup` succeeds and seals the pending fact). The restore-drill
  evaluator blocks evidence-level, and (since W696) `GoalService` independently refuses
  pre-restore approvals at runtime by rowid epoch. Callers that only call
  `restoreFullDatabaseBackup` and ignore the drill do not get a pass claim from this change.
- **Sentinel semantics**: `model_champions.model_identifier` and the `game_sandbox_entitlements`
  `product_id` prefix are chosen never-matching strings, not cryptographic guarantees; they
  preserve the original strings (entitlement suffix / report before-digest) for reconciliation.
  `game_sandbox_entitlements` rows stay visible in `getMonetization().entitlements`; `owned` is
  false because the prefixed id no longer matches a product id.
- **`getPlanFeature` labels**: a disabled override still reports `source:'contract'` (the service's
  existing source label ignores `enabled`), but `allowed:false` is the gate; `limitValue` can still
  be displayed. Plan suspension is the primary gate for an active plan.
- **agent lifecycle**: `agent_definitions.lifecycle_status='paused'` is a reversible owner pause;
  a pre-existing emergency-stop resume target could in principle restore a previous status on an
  explicit owner `resumeStop` (explicit owner action, not automatic).
- **`work_items` is classified P** (planning/workflow state), not hardened: its stage gates only
  flow transitions; no execution gate reads it. `commercial_editions` stays C (configuration).
- **Identity boundary unchanged**: `users`, `org_members`, `organizations`, `tenants`,
  `workspaces` are class I; sessions/accounts/memberships remain row-excluded; no Keychain/
  credential data involved.
- **Preview_* children remain preserved evidence**; historical docs/evidence still record
  earlier 19/20/26-table counts (this doc records the current 39).
- Full `npm test` / full macOS suite / Chromium/account-security validation files were
  intentionally not run (keychain/browser scope). The targeted R02 suite was run with the three
  browser/terminal RTL files excluded; the three opt-in env-gated tests passed separately with temp
  evidence paths (not committed; generated temp evidence was removed from the worktree).
