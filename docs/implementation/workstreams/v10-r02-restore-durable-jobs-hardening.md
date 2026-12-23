# V10 R02 — SW-582 isolated restore hardening for durable jobs, leases and claims (W563-G5 follow-up)

> **Status:** `BUILT` · `FIXTURE_TESTED` · `VERIFIED_TEST` (targeted, keychain-free) — closes the w574 §8 residual
> "other durable work tables are not in this policy" for the tables below. Not a release qualification.
> No full `npm test`, no Keychain/SecureStore/credentials test was run.

**Task:** `SW-582/R02/P0` · **Worker:** `w582-r02-durable-jobs`
**Branch:** `swarm/v10-r02-restore-durable-jobs-leases-hardening` · **Base:** `fc7e0b30d52cd3a20c6b12a1b28c25caf9081fe9`
**Worktree:** `.worktrees/worker-582-r02-durable-jobs` · **As of:** 2026-12-23 (Asia/Dubai)

## 1. Result in one page

The w574 hardening pass neutralised schedules/runs/devices/approvals/grants/credentials and the
createApp outbox. It explicitly did **not** cover `prompt_runs`, goals, compute/task leases, build
jobs, autopilot runs, claims, or the runtime-created watchdog recovery checkpoints. After this
change a restored target DB cannot silently claim, resume or reassign any of them:

- the hardening pass now covers **19 tables** (was 9): the ten new tables are
  `prompt_runs`, `goals`, `compute_leases`, `task_leases`, `game_build_jobs`, `autopilot_runs`,
  `agent_assignments`, `handoff_packages`, `worktrees`, `watchdog_recovery_checkpoints`.
- **lease/fence columns are physically cleared or fenced**; every invariant is re-checked inside the
  same `BEGIN IMMEDIATE` transaction, and any failure rolls the whole pass back (target removed).
- the sealed runtime manifest's `runtime.durableJobs.collections/counts` grew from 2 to **12
  collections** (minimal reconciliation fields only); `verifyRestoreRuntimeManifest` re-derives them
  from the actual target DB, rejects any active status / `hasLease` / unfrozen goal, and re-checks
  every hardening invariant from disk.
- createApp's **emergency stops and stop-control gates are preserved fail-closed** (restore must
  never lift a stop) and their counts are sealed in a new `runtime.blockingControls` section that the
  verifier re-derives and the adapter/drill validate. A restored prompt admission/claim is still
  blocked by the restored DB triggers.
- the adapter (`verifyServiceRuntimeManifest` / `verifyServiceRestoreHardening`) and the pure
  evaluator (`restoreDrill.checkRuntime`) validate the new collections, active-status sets, lease
  evidence and blocking-control counts. Digest-bound hardening now accepts the new changed rows.

| Fact | Result |
|---|---|
| New test file | **`v10-r02-restore-durable-jobs-hardening.test.js` · 3 tests · 3 pass · 0 fail** |
| Targeted keychain-free matrix (14 files incl. the new test, both opt-in envs set) | **89 tests · 89 pass · 0 fail · 0 skipped** |
| New hardening tables | **10** (`prompt_runs`, `goals`, `compute_leases`, `task_leases`, `game_build_jobs`, `autopilot_runs`, `agent_assignments`, `handoff_packages`, `worktrees`, `watchdog_recovery_checkpoints`) |
| Total hardening policy | **19 tables** / 12 durable-job collections |
| One seeded fixture | **19 rows changed across 11 tables** (prompt_runs 4, goals 3, compute_leases 1, task_leases 1, game_build_jobs 2, autopilot_runs 2, agent_assignments 1, handoff_packages 2, worktrees 1, watchdog checkpoints 1, devices 1) + 3 emergency stops / 1 freeze scope / 1 stop target / 1 stop event / 1 stop-control gate preserved |
| Restored manifest | `runtime.durableJobs.counts` has 12 collections · `runtime.blockingControls.counts` has 9 counts |
| Second-generation backup → restore | **idempotent**: `hardening.totals.rowsChanged = 0`, every transformation `changedCount = 0`, states stay neutralised |
| Dispatch/claim attempt after restore | real `DurablePromptScheduler` **0 worker calls**; `DeviceService.checkFence` false; `ComputeNetworkService.renewLease` rejects (`released`); `GameBuildService.runJob` rejects (`cancelled`); `AutopilotService.updateGap` rejects (`run is stopped`); `SessionHandoffService.claim` rejects (`revoked`); watchdog `resumeCheckpoint` rejects (`checkpoint-closed`); emergency/gate triggers reject restored prompt admission/claim |
| createApp schema audit | migration-only = **172** tables; real `createApp` = **182** rows in `sqlite_master` (181 non-`sqlite_%`): +4 outbox, +4 emergency-stop, +`stop_control_gates`; two more watchdog tables are created lazily on first prompt dispatch |
| Secret scan | `node scripts/secret-scan.mjs` → **0 findings** (tracked text files, current tree only) |

## 2. Scope — files

| File | Change |
|---|---|
| `apps/local-runtime/src/isolatedRestoreService.js` | 10 new hardening rules + `ISOLATED_RESTORE_HARDENING_TABLES`; 12-collection durable-job definitions and exported collection/table/active-status constants; `readRestoredBlockingControlFacts` + manifest `runtime.blockingControls`; verifier re-derives durable collections + blocking counts and re-checks every hardening invariant; `runtimeSnapshot.blockingControlCounts`; receipt epoch-2 `runtime.blockingControlCounts`; schema notes |
| `apps/local-runtime/src/restoreEvidenceAdapter.js` | imports the exported durable-job table/active-status maps; adapter now rejects any active durable record / non-cleared prompt lease / unfrozen goal; validates `runtime.blockingControls` against `targetAfter` table row counts and the authoritative re-derivation; forwards `blockingControls` into the drill input |
| `packages/shall-product/src/restoreDrill.js` | extends `RESTORE_DRILL_HARDENING_TABLES` (19) and `RESTORE_DRILL_DURABLE_JOB_COLLECTIONS` (12); per-collection `RESTORE_DRILL_ACTIVE_JOB_STATUSES`; prompt `hasLease === false` and goal `dispatchFrozen === true` checks; optional `blockingControls` consistency check / `checks.runtime.blockingControlCounts` |
| `apps/local-runtime/test/v10-r02-restore-durable-jobs-hardening.test.js` | **NEW** — real rows in every discovered table, post-restore row assertions, manifest/adapter/drill agreement, real claim attempts, idempotent replay, tamper/missing-section/rollback negative controls |
| `apps/local-runtime/test/v10-r02-isolated-restore-hardening.test.js` · `v10-r02-disposable-restore-rehearsal.test.js` | expectations updated for the 10 new zero-change transformations and the 12-collection counts (no behaviour weakened) |
| this document | **NEW** handoff |

**Not touched:** `app.js`, `v3-client`/`v3client`, `accountSecurity.js`, `workspaceTree`, render, migrations,
dependency manifests, routes/UI. No Keychain/SecureStore/credentials test or full `npm test` was run.

## 3. What the new hardening rules do

All rules run inside the existing single `BEGIN IMMEDIATE` transaction after migrations/exclusions and
before the post-hardening comparison/manifest sealing. Each rule re-checks its own 0-row invariant;
every changed row id + before/after SHA-256 + byte digest is in `report.hardening` and bound into
receipt epoch 2.

| Table | Physical rewrite | Invariant (must be 0) |
|---|---|---|
| `prompt_runs` | `queued`/`running`/`waiting` → `status='cancelled'`, `cancel_requested=1`, `cancel_reason=COALESCE(old, reason)`, `completed_at=COALESCE(old, restore time)`, `updated_at=restore time`; **all** rows get `lease_owner=NULL`, `lease_expires_at=NULL`, `heartbeat_at=NULL` (a terminal row with stale lease columns is also cleared); terminal status/text/history preserved | active status rows OR any lease column non-NULL |
| `goals` | `active`/`pausing`/`waiting`/`blocked`/`needs_action`/`verifying` → `state='paused'`, `dispatch_frozen=1`, `paused_at=COALESCE(old, restore time)`, `state_reason=reason`, `updated_at`; any other non-draft non-terminal goal with `dispatch_frozen<>1` is frozen; draft/terminal goals keep state/history | active-ish state OR (non-draft/non-terminal AND `dispatch_frozen<>1`) |
| `compute_leases` | `active` → `status='released'`, `updated_at` (same terminal transition `EmergencyControlService` uses); released/expired/completed history kept | `status='active'` |
| `task_leases` | `held` → `state='fenced'`; **fencing_token is preserved** — it is NOT NULL with `UNIQUE(work_item_id, fencing_token)` and `fencing_counters.next_token` must stay monotonic; a fenced row can never satisfy `checkFence()` | `state='held'` |
| `game_build_jobs` | `queued`/`running` → `status='cancelled'`, `error=COALESCE(old, reason)`, `completed_at=COALESCE(old, restore time)`, `updated_at`; `completed`/`failed`/`cancelled`/`interrupted` history kept (interrupted is resumable only through an explicit owner `runJob`) | `status IN ('queued','running')` |
| `autopilot_runs` | `open`/`drafted`/`correcting`/`verifying` → `status='stopped'`, `stopped_reason=COALESCE(old, reason)`, `updated_at`; `verified`/`stopped` history kept. `autopilot_gaps` are not rewritten; a stopped run makes `updateGap`/`executePlan` refuse work | active statuses |
| `agent_assignments` | `assigned` → `status='released'` (no timestamp column); released history kept | `status='assigned'` |
| `handoff_packages` | `ready`/`claimed` → `status='revoked'`, `revoked_at=COALESCE(old, restore time)`, `revoked_reason=COALESCE(old, reason)`, `updated_at`; an old revoked reason/time is preserved | `status IN ('ready','claimed')` |
| `worktrees` | `active` → `state='abandoned'`, `released_at=COALESCE(old, restore time)`; a source-machine path must never be silently reused on the restored target; released history kept | `state='active'` |
| `watchdog_recovery_checkpoints` (runtime-created, lazy) | `open` → `status='lost'`, `result_json` = canonical `{"reason":"…"}`, `result_digest='sha256:'+sha256(canonical result)`, `completed_at`/`updated_at` set as **epoch ms** (the table's integer columns), `owner_worker=NULL`, `fence_epoch=fence_epoch+1` (old workers' fencing token stale). `completed`/`lost` history and ALL `watchdog_recovery_receipts` are preserved | `status='open'` |

`schemaNotes` in the report records these physical-vs-manifest truths (including why the task
fencing token is kept and why `interrupted` build jobs are not rewritten).

## 4. Manifest / verifier / adapter / evaluator contract

`runtime.durableJobs` (same sealed manifest object; SHA-256 seal covers it):

```json
{
  "sealed": true,
  "pendingReconciliation": true,
  "collections": {
    "schedule_runs": [], "schedule_occurrences": [],
    "prompt_runs": [{"id":"pr_queued","projectId":"p1","status":"cancelled",
      "cancelRequested":true,"attempts":0,"hasLease":false,
      "state":"pending_reconciliation","active":false,"pendingReconciliation":true,
      "inFlight":false,"replayable":false}],
    "goals": [{"id":"g_active","workspaceId":"w1","status":"paused","dispatchFrozen":true,"roundsUsed":0,"state":"pending_reconciliation","active":false,"pendingReconciliation":true,"inFlight":false,"replayable":false}],
    "compute_leases": [], "task_leases": [], "game_build_jobs": [], "autopilot_runs": [],
    "agent_assignments": [], "handoff_packages": [], "worktrees": [],
    "watchdog_recovery_checkpoints": []
  },
  "counts": {"schedule_runs":0,"schedule_occurrences":0,"prompt_runs":1,"goals":1,"compute_leases":0,"task_leases":0,"game_build_jobs":0,"autopilot_runs":0,"agent_assignments":0,"handoff_packages":0,"worktrees":0,"watchdog_recovery_checkpoints":0}
}
```

- `state:'pending_reconciliation'` is the **sealed disposition**; `status` is the physical table
  value. Collection records carry only reconciliation-relevant fields — never prompt text, package
  payloads, filesystem paths or credentials.
- Active status sets (shared by the service and adapter; duplicated in the pure drill package):
  prompt_runs `queued|running|waiting`; goals
  `active|pausing|waiting|blocked|needs_action|verifying`; compute_leases `active`; task_leases
  `held`; game_build_jobs `queued|running`; autopilot_runs `open|drafted|correcting|verifying`;
  agent_assignments `assigned`; handoff_packages `ready|claimed`; worktrees `active`;
  watchdog checkpoints `open`; schedule runs/occurrences `queued|running`.
- **Service verifier** (`verifyRestoreRuntimeManifest`) re-derives all 12 collections + counts from
  the actual target DB, requires seal equality, then re-reads every `HARDENING_RULES` invariant
  (19 tables, skipping absent tables) and rejects any remaining active/unsafe row. It also
  re-derives `runtime.blockingControls.counts` and requires equality and a consistent
  active = requested + confirmed split.
- **Adapter** (`verifyServiceRuntimeManifest`) loops the 12 collections; requires every record to
  be `state=pending_reconciliation`, `active=false`, `pendingReconciliation=true`, `inFlight=false`,
  `replayable=false`, status outside the active set, prompt `hasLease===false`, and non-inert goals
  `dispatchFrozen===true`; compares collection lengths with the actual target table row counts;
  anchors counts with the authoritative verifier. It validates `runtime.blockingControls` row
  counts against the five restored target tables and forwards it only when everything verifies.
- **Evaluator** (`restoreDrill.checkRuntime`) now loops 12 durable collections with the same
  pending/active/inFlight/replayable rules plus per-collection active-status checks and prompt/goal
  lease/frozen checks. When `targetAfter.blockingControls` is present it must be sealed + preserved
  with an internally consistent active/resumed split. `checks.runtime.durableJobCounts` now has 12
  keys and `checks.runtime.blockingControlCounts` is reported.
- `report.runtimeSnapshot.blockingControlCounts` and receipt epoch-2
  `runtime.blockingControlCounts` carry the same sealed facts; the pending (migrateOnRestore=false)
  path reports all 12 durable counts as table row counts (or null when a table is absent) and
  blocking counts null, as before.
- Backward compatibility: manifests emitted before this change lack the new collections/fields and
  now fail closed (treated as tampered / invalid); they are not accepted as evidence.

### 4.1 Preserved fail-closed emergency controls

`emergency_stops`, `emergency_freeze_scopes`, `emergency_stop_targets`, `emergency_stop_events` and
`stop_control_gates` are **not executable work**. Clearing an active stop/barrier on restore would
lift a safety stop and silently allow work, so restore preserves these rows byte-for-byte (the
existing table digests plus the new manifest counts prove it). The manifest gains:

```json
"blockingControls": {
  "present": true, "sealed": true, "preserved": true,
  "policy": "active emergency stops and stop-control barriers are fail-closed safety controls; restore preserves them so it can never lift a stop. Owner resume remains explicit.",
  "counts": {
    "emergencyStops": 3, "emergencyStopsRequested": 1, "emergencyStopsConfirmed": 1,
    "emergencyStopsResumed": 1, "emergencyStopsActive": 2,
    "emergencyFreezeScopes": 1, "emergencyStopTargets": 1, "emergencyStopEvents": 1,
    "stopControlGates": 1
  }
}
```

The `workforce_settings['v7.stopControl.state.v1']` JSON row (with its integrity hash) is also
preserved because `stop_control_gates` is rebuilt from it; the restored gate/emergency triggers keep
blocking prompt admission/claim (verified by a real insert + queued→running UPDATE attempt after
restore; both trigger paths reject). The new test asserts 3 stops, 1 freeze scope, 1 target, 1 event
and 1 global gate survive restore unchanged.

## 5. Inventory — why these tables, and what was reviewed but not rewritten

Discovery: migration SQL (`packages/shall-store/migrations`), all `CREATE TABLE` statements in
`apps/local-runtime/src` / `packages/*/src`, and a real temp `createApp` DB probed with
`PRAGMA table_info` (preferring status/state/lease/claim/owner/fence/heartbeat/dispatch columns).
Every table with an automatic claim path, lease/fence, dispatch gate or ownership claim is covered
above. Table rows that are only workflow metadata were deliberately left as history:

The same real temp `createApp` probe scanned all **181** non-`sqlite_%` tables with the existing
`isSecretLikeFieldName` predicate: **20** secret-like columns, all already in the w574 scrub /
non-credential allow-list / excluded-table sets. The only createApp-created secret-like column is
`shall_offline_outbox.lease_token` (scrubbed); none of the 10 newly covered tables adds a
secret-like column. Any future unknown secret-like column still fails closed with
`ERR_RESTORE_CREDENTIAL_COLUMN_UNHANDLED`.

| Reviewed table | Why not rewritten |
|---|---|
| `autopilot_gaps` | Child rows of `autopilot_runs`; the run is `stopped`, and both `updateGap` and `executePlan` refuse a stopped run (asserted by the test). |
| `verification_runs` (`open`), `verification_findings` | Review workflow state; written only by explicit owner/agent verification APIs. No lease, claim column, background consumer or automatic dispatch. |
| `synthetic_journey_runs` (`planned`) | Manually recorded synthetic test evidence; completion is by explicit API; no queue consumer. |
| `preview_sessions` / `preview_actions` / `preview_script_runs` | Interactive browser-session records; no persisted lease/claim and no automatic resumer; any live browser process is not restored. |
| `checkpoints` | Execution checkpoints are preserved history (the emergency-control contract explicitly says never rewritten); not a lease/claim. |
| `benchmark_runs` | The only writer records `completed` evidence; no scheduler/consumer claims `queued`. |
| `agent_handoffs` | Export package (`ready`→`imported`/`cancelled`) with no claim column/owner; import is an explicit route. (`handoff_packages`, which has a real `claim()`/`claimed_at` claim contract, IS covered.) |
| `objectives.mission_status`, `game_workforce_assignments`, `challenger_reviews`, `model_installations`, `backups`, `recovery_tests`, `proactive_scan_runs`, `prompt_requirements`, `acceptance_criteria` | Workflow/evidence state; no durable lease/claim/dispatch column and no automatic claim path. |
| `fencing_counters`, `projects.queue_last_dispatched_at` | Monotonic counter / fairness pointer, not ownership; kept so fencing tokens cannot be reused. |
| `workforce_settings` JSON rows other than the stop-control gate state | JS/JSON state (night shift session, qualification plans, v7 context/lifecycle, etc.) is not a table column; not rewritten by this pass — see §7. |
| `shall_account_migration_claims` (has `status`/`proof_token_hash`) | Already in `EXCLUDED_TABLE_ROWS` (rows emptied before restore). |

## 6. Verification

```bash
# new file (3 tests)
node --test apps/local-runtime/test/v10-r02-restore-durable-jobs-hardening.test.js

# targeted keychain-free restore matrix (14 files incl. new test), both opt-ins set
SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1 \
SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1 \
node --test \
  apps/local-runtime/test/v10-r02-isolated-restore.test.js \
  apps/local-runtime/test/v10-r02-runtime-manifest-proof.test.js \
  apps/local-runtime/test/v10-r02-runtime-manifest-validation.test.js \
  apps/local-runtime/test/v10-r02-restore-evidence-contract.test.js \
  apps/local-runtime/test/v10-r02-account-manifest-proof.test.js \
  apps/local-runtime/test/v10-r02-authoritative-restore-verifier.test.js \
  apps/local-runtime/test/v10-r02-restore-drill-real-receipts.test.js \
  apps/local-runtime/test/v10-r02-account-security-model.test.js \
  apps/local-runtime/test/v10-r02-disposable-restore-rehearsal.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore-hardening.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore-wiring.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore-ui.test.js \
  apps/local-runtime/test/v10-r02-restore-durable-jobs-hardening.test.js \
  packages/shall-product/test/restoreDrill.test.js

node scripts/secret-scan.mjs   # passed, 0 findings
```

Result: new file **3/3**, matrix **89/89** (0 fail, 0 skipped), secret scan 0 findings,
`git diff --check` clean. The two opt-in evidence JSON artifacts were regenerated by the matrix run
and reverted so the commit stays scoped to source/tests/docs.

Negative controls in the new file:

- tampered `prompt_runs` hardening digest → adapter refuses with
  `restore_hardening_row_digest_mismatch:prompt_runs`, evaluator blocked, `input.hardening` absent;
- missing `report.hardening` → evaluator blocked;
- post-seal `prompt_runs` re-activation in a target copy → `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED`;
- dropped `runtime.blockingControls` with a recomputed unkeyed seal → adapter
  `runtime_manifest_blocking_controls_missing`;
- resealed manifest with `prompt_runs[].status='queued'` → adapter
  `runtime_manifest_durable_jobs_active`;
- injected `BEFORE UPDATE` trigger on `prompt_runs` → `ERR_RESTORE_HARDENING_FAILED`, target
  absent, archive sha unchanged (whole transaction rollback);
- second-generation backup → restore → `hardening.totals.rowsChanged=0`, all states stay neutralised.

## 7. Remaining gaps / limits (not claimed closed)

- **Seals are unkeyed SHA-256 consistency checks** (unchanged): digest-bound hardening is anchored to
  re-collected manifests + authoritative DB re-derivation, but a fully consistent rewrite of
  DB + report + receipts is not detectable without a signing key.
- **Credential scan is column-name based**; JSON values are not credential-scanned (unchanged). The
  new collections copy minimal fields only (no prompt text/package payload/path).
- **JSON-valued `workforce_settings` runtime state is not rewritten**: night-shift session,
  qualification plans, v7 runtime/context/lifecycle, routing/team state, and stop-control task/signal
  bookkeeping live in JSON rows, not table columns. Their auto-executors are opt-in and default OFF
  (`autoRunNightShift`, `v7QualificationTick`, …); a restored active emergency stop/gate is preserved
  fail-closed. If an operator turns an opt-in executor on after restore without reconciling that JSON
  state, that is outside this pass — a future work item can extend hardening to those rows.
- **`interrupted` game build jobs and pending (`pending`) schedule occurrences stay as-is** by
  design: they are resumable only through an explicit owner action (or are blocked by a paused
  schedule), never automatically.
- **Worktree paths / source-machine references**: active worktree claims are abandoned so the path
  is not reused, but non-active rows are history and may still name source-machine paths.
- **Active preview sessions / mission execution state** remain workflow metadata (see §5); no
  automatic resumer exists and no lease/claim row is involved, but they are not neutralised.
- **The `watchdog_recovery_checkpoints` result digest** is computed for the constant hardening
  reason with the store's canonicalisation; the store does not validate `result_digest` on read, so
  this is evidence consistency rather than an enforcement gate (status/owner/fence are the gate).
- **No live restore/promotion, no process boot, no packaged-app or host restart test used.** The
  scheduler/claim probes ran against a read-write copy of the restored temp DB. No full `npm test`,
  no Keychain/SecureStore/credentials tests were run (deliberate keychain stop).
