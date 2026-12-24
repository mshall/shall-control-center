# V10 R02 — W581-F4 remaining authority/claim/automation hardening

> **Status:** `BUILT` · `FIXTURE_TESTED` · `VERIFIED_TEST` (targeted, keychain-free) — the isolated
> restore hardening policy advances from the w659 `preview_sessions` slice (20 tables) to **26 tables**
> by hardening six remaining live authority/claim/automation rows. **Local commit only; not pushed,
> not merged, not independently audited and NOT a claim that W581-F4 is closed.** W581-F2/F3
> boundaries unchanged; ledger/CP/README/R01 untouched; no GO / R02-C4 qualification.
> No full `npm test`, no Keychain/SecureStore/credentials test, no real account/device/network/
> deployment/spend was used.

> **Later update — R02-W581-F4-RESIDUAL (worker `w693-r02-f4-residual`, 2026-12-24):** the policy
> is now **39 tables** (13 more hardened) and the immutable `goal_approvals` residual is now an
> explicit `restoreDrill/goal_approvals_pending_owner_reconciliation` blocker. The classification
> counts/appendix in §2.2/§2.3/§6 were updated to the 39-table state (124 remaining after the marketplace migrations 0070/0071, class R = 0).
> The rest of this document is the historical w680/w691 26-table handoff; see
> `v10-r02-w581-f4-residual.md` for the current slice. W581-F4 is still not claimed closed without
> an independent audit.

**Task:** `R02-W581-F4-REMAINDER` · **Worker:** `w680-r02-f4-remain`
**Branch:** `swarm/r02-f4-remaining` · **Base:** `fe752de864b30dff008ce35901b0619ecadb8e49`
**Worktree:** `.worktrees/worker-680-r02-f4-remain` · **As of:** 2026-12-24 (Asia/Dubai)
**Audit follow-up:** independent audit **w683** of `cd2a2214` = `PASS_WITH_FINDINGS` (Low F1–F3);
this revision fixes them in the same owned files on top of `cd2a2214` without touching audit
files, pins or R01.
**W683-F1 follow-up:** `R02-W683-F1-PROACTIVE-FAILSAFE` (worker `w691-proactive-restore`, base
`0513f919f1e58dea0c9bc4e582ad439618583466`) closes the absent-row boot path: `app.js` now arms
the proactive scheduler only from an explicit present `enabled=1` row; an absent row stays
disabled. See §2.0 and `v10-r02-w683-f1-proactive-restore-failsafe.md`. W581-F4 is still NOT closed.

## 1. Result in one page

`ISOLATED_RESTORE_HARDENING_TABLES` / `RESTORE_DRILL_HARDENING_TABLES` go from **20 → 26** tables
(equal sets, 26 unique names). Six tables with live authority, pending claims or boot-time
automation state are now neutralised before the restored target is sealed:

| Added table | What it is | Restored transition (row count unchanged) | Invariant / why safe |
|---|---|---|---|
| `device_policies` | per-device path/provider execution authority (0002 schema) | `allowed_paths_json` / `allowed_providers_json` → never-matching deny sentinels; `exec_limits_json` kept | `devices` is already revoked (primary gate); `DeviceService.checkLocalPolicy` treats **empty arrays as unrestricted**, so `[]` is NOT a deny. Sentinels strip old grants without falsifying an empty-to-unlimited meaning. |
| `project_devices` | project↔device permission payload (0001 schema) | `permissions_json` → `'{}'` (schema default); `(project_id, device_id)` mapping kept | referenced device is revoked; mapping kept for emergency-control scoping. Composite PK has no single identity column → synthetic manifest-compatible `row:0..N` changed-row ids. |
| `permission_proposals` | manual-mode one-shot permission authority | `pending` / `approved` with `consumed_at IS NULL` → `rejected`; `decided_at`/`decided_by` COALESCE; note appended | consumed and rejected proposals keep history; `claimManualProposal`/`decideProposal` no longer see pending/approved authority. CHECK has no `expired`, so the terminal non-usable value `rejected` + reason note is used. |
| `proactive_scan_settings` | boot-time scheduler enable flag (`app.js` reads it to arm the proactive scanner) | a **present** row: `enabled=0`, `updated_at` stamped; `interval_ms` kept | Row count is unchanged; **no row is inserted when absent**. Runtime boot (`app.js`) now arms only an explicit present `enabled=1` row, so an absent row stays disabled (W683-F1 follow-up, §2.0). |
| `agent_handoffs` | ready manual agent handoff task packages (separate from hardened `handoff_packages`) | `ready` → `cancelled`, `updated_at` stamped | `imported` / `cancelled` history and `result_text` untouched; a cancelled handoff is **not importable but remains owner-readable/exportable** — `discovery.js` `exportMarkdown`/`get`/`list` have no status gate. This is not an access-control change (F2). |
| `plugins` | installed extension enablement authority | `enabled=1` / `state='enabled'` → `enabled=0` / `state='disabled'`; `updated_at` stamped | installed/disabled/suspended rows, manifests, config and permissions stay; an owner must re-enable explicitly. |

### 1.1 Why NOT `goal_approvals` (the third w661/w676 example)

`goal_approvals` looks like live authority (an `approved` row satisfies the goals
`dispatch`/`resume`/`complete` approval gate). It is **append-only by schema triggers**:
`trg_goal_approvals_no_update` and `trg_goal_approvals_no_delete` raise
`goal_approvals is append-only` on any UPDATE/DELETE (migration `0063_v65_goals.sql`). A draft rule
was tried and the real restore **failed closed** with `ERR_RESTORE_HARDENING_FAILED`
(`goal_approvals is append-only`) and rolled back / removed the target. Bypassing the triggers
would violate the schema's immutability contract (and the row-count invariant), so the rule was
removed and `goal_approvals` is explicitly classified as immutable history (class **H**) below.

> **Residual (documented for the independent audit):** a restored `paused` goal that already had an
> `approved` approval for its current revision can still satisfy the goals approval gate *if the
> owner later explicitly resumes/advances that goal*. The w574 `goals` rule pauses non-terminal
> goals and sets `dispatch_frozen=1`, so nothing dispatches automatically; any revision change
> invalidates old approvals. Closing this residual needs an owner-reconciliation design that does
> not rewrite append-only decision history — it is not claimed here.

## 2. Rules added (exact SQL / invariants)

All six rules run in the existing single `BEGIN IMMEDIATE` hardening transaction after
migrations/exclusions and before the post-hardening credential value scan + sealing. They use the
same engine: changed row ids are recorded with before/after SHA-256 + byte digests, the row count
must not change, SQLite `changes` must equal the observed changed-row count, and the invariant
(`... .c` must be 0) must hold or the restore rolls back and removes the target.

```sql
-- device_policies (idColumn device_id)
UPDATE device_policies SET allowed_paths_json = ?, allowed_providers_json = ?
 WHERE allowed_paths_json <> ? OR allowed_providers_json <> ?;
-- params: ["/__shall-isolated-restore-denied__"], ["shall-isolated-restore-denied-provider"] twice
-- invariant: COUNT(*) WHERE allowed_paths_json <> deny_paths OR allowed_providers_json <> deny_providers = 0

-- project_devices (idColumn: null -> manifest-compatible synthetic row ids)
UPDATE project_devices SET permissions_json = '{}' WHERE permissions_json <> '{}';
-- invariant: COUNT(*) WHERE permissions_json <> '{}' = 0

-- permission_proposals
UPDATE permission_proposals SET
  state = 'rejected',
  decided_at = COALESCE(decided_at, ?),
  decided_by = COALESCE(decided_by, ?),
  decision_note = CASE WHEN decision_note IS NULL OR decision_note = '' THEN ? ELSE decision_note || ' | ' || ? END
 WHERE state IN ('pending', 'approved') AND consumed_at IS NULL;
-- params: [at, 'isolated-restore', HARDENING_REASON, HARDENING_REASON]
-- invariant: COUNT(*) WHERE state IN ('pending','approved') AND consumed_at IS NULL = 0

-- proactive_scan_settings
UPDATE proactive_scan_settings SET enabled = 0, updated_at = ? WHERE enabled <> 0;
-- invariant: COUNT(*) WHERE enabled <> 0 = 0

-- agent_handoffs
UPDATE agent_handoffs SET status = 'cancelled', updated_at = ? WHERE status = 'ready';
-- invariant: COUNT(*) WHERE status = 'ready' = 0

-- plugins
UPDATE plugins SET enabled = 0,
  state = CASE WHEN state = 'enabled' THEN 'disabled' ELSE state END,
  updated_at = ?
 WHERE enabled <> 0 OR state = 'enabled';
-- invariant: COUNT(*) WHERE enabled <> 0 OR state = 'enabled' = 0
```

`schemaNotes` gains `devicePolicies`, `projectDevices`, `permissionProposals`,
`proactiveScanSettings`, `agentHandoffs`, `plugins`. Report/receipt/manifest counts now say
`tablesInPolicy=26`; `invariantsChecked` counts present policy tables (24 for a migrate-only
fixture: `shall_offline_outbox` and `watchdog_recovery_checkpoints` are runtime-created and absent).

### 2.0 F1 audit follow-up — the `proactive_scan_settings` row-absent case (closed at boot, W683-F1)

`proactive_scan_settings` is a single optional preference row (`id='default'`); migration 0044
does not seed it. The rule above only **disables a present row**. When the table has zero rows the
UPDATE changes nothing. The earlier boot predicate then fell back to
`Number(effectiveProactiveInterval) > 0`, so the default
`proactiveScanIntervalMs = Number(process.env.SHALL_PROACTIVE_SCAN_MS ?? 300000)` let a restored
absent-row target initialise the scheduler as enabled (audit w683 finding F1).

**Follow-up fix (R02-W683-F1-PROACTIVE-FAILSAFE):** `app.js` now computes
`proactiveScheduleInitiallyEnabled = Boolean(savedProactiveSchedule?.enabled)`. Only an explicit,
present `enabled=1` row may auto-arm the scheduler at boot. An absent row (or `enabled=0`) is
disabled, whatever the interval default is; the `interval>0` env default is no longer an enable
signal. The scheduler object is still constructed when the effective interval is >0, so the
owner can explicitly opt in through the existing
`POST /api/v1/intelligence/scan/schedule` route (the UI Pause/Resume/Interval control), which
persists the `enabled=1` row and starts the timer. A present saved `enabled=1` row still starts
at boot and a present `enabled=0` row stays off.

**Why not insert a disabled row:** the hardening engine's fundamental invariant is unchanged row
counts (`before.size === after.size`, SQLite `changes` must equal observed changed rows, digests
need a before-image) and `verifyRestoreHardeningOutcome` rejects `row-count-changed`; the
`restoreDrill` evidence contract also treats an added row as `data_row_unexpected` (its hardening
claims require both a before and after digest). The fix therefore leaves the 26-table
UPDATE-only hardening rule and the evidence contract untouched. The boot predicate is the
minimal fail-closed gate and needs no restoration marker or filesystem artifact.

**Behaviour change (explicit):** un-restored fresh/existing profiles with no settings row also
start disabled, because they have no explicit owner opt-in either. The env/option interval still
defines the scheduler interval for a later explicit enable. Profiles with a saved row keep their
saved `enabled` value (enabled=1 still auto-arms; enabled=0 stays off). The focused test
`v10-r02-w683-f1-proactive-restore-failsafe.test.js` boots the real `createApp` path against a
restored absent-row target (predicate false, no timer), proves a present `enabled=1` row still
arms, proves an explicit POST enable persists `enabled=1`/starts the timer, and proves a restored
present `enabled=1` row is hardened to 0 and boots disabled.

### 2.1 Engine addition for composite primary keys

`project_devices` has PK `(project_id, device_id)` and no `id` column. The evidence manifests give
such tables synthetic `row:0..N` identity from the sorted full-row JSON. `tableRowDigestMap` now
accepts an explicit `idColumn: null` and mirrors that identity exactly, so the hardening report's
`changedRows` / digests equal the source→target manifest diff (verified: both seeded rows appear as
`['row:0','row:1']`). `project_devices` JSON ordering is determined by `project_id,device_id`
(the unique PK), so changing only `permissions_json` cannot reorder the synthetic ids. All other
rules keep their previous explicit identity column (default `id`); nothing about unknown tables is
guessed.

### 2.2 Classification of the rest of the schema (why not all tables are mutated)

Fresh `migrate()` creates **176** tables = `schema_migrations` + 175 data tables (two more policy
tables are runtime-created: `shall_offline_outbox`, `watchdog_recovery_checkpoints`). At the
current **39-table** policy: **39** hardening-policy tables (37 migration + 2 runtime) + **14**
row-excluded tables + **124** remaining tables classified below. Classification method: all 124
names were read from a fresh migrated schema and each is listed once.

Class codes (counts are current after the w693 residual slice):

- **H — history / evidence (51)**: append-only, immutable snapshot or terminal outcome record.
  Preserved, not rewritten. `goal_approvals` is H because of its triggers (w693 adds the explicit
  pending-reconciliation blocker rather than rewriting it); `benchmark_runs` is H (write-only
  benchmark outcome evidence, no reader/dispatcher); preview_* children are H/P as decided in w659.
- **P — project / planning / content state (42)**: project data, decisions, requirements, review
  records; not a restore-time execution authority. `work_items` is P (stage is workflow metadata
  only; no runtime execution gate or candidate query reads it; the policy columns are constraints,
  not live grants).
- **C — configuration / catalogue / template / preference (22)**: describes options or plans, not
  a live grant; preserved.
- **R — residual live-ish authority / economic metadata (0)**: **empty**. The 13 former class-R
  tables were hardened by w693 (see `v10-r02-w581-f4-residual.md`); the other two were reclassified
  as H/P above.
- **I — identity / membership reference data (5)**: unchanged; no identity/session rows are
  restored by the excluded list (sessions/invites/pairing tokens/accounts/memberships etc. are
  emptied by `EXCLUDED_TABLE_ROWS`). This is a pre-existing boundary, not a new identity hardening.
- **A — account-security evidence/state (3)**: deliberately retained fail-closed account evidence
  (unchanged by this slice).
- **F — monotonic fencing state (1)**: `fencing_counters` is preserved by design because the
  `task_leases` hardening fences leases while keeping the NOT NULL/UNIQUE fencing token and the
  monotonic counter.

### 2.3 Residual live-ish tables (class R) — resolved by the w693 residual slice

The historical w680 list (`agent_definitions`, `agent_integrations`, `benchmark_runs`,
`feature_overrides`, `game_budgets`, `game_monetization_policies`, `game_sandbox_entitlements`,
`game_sandbox_wallets`, `model_champions`, `model_installations`, `objectives`,
`project_agent_availability`, `providers`, `tenant_plans`, `work_items`) was addressed in
`R02-W581-F4-RESIDUAL`: 13 were added to the 39-table hardening policy (UPDATE-only rules), and
`benchmark_runs`/`work_items` were reclassified as H/P above. See
`v10-r02-w581-f4-residual.md` for the exact SQL, invariants and the `goal_approvals` blocker. Class
R is empty. `game_workforce_assignments` stays class C (its API says assignments do not execute
agents/grant permissions or hire/pay anyone). `users`/`org_members`/`workspaces` are class I:
restoring a DB has no `sessions`/`shall_account_sessions` rows, and credentials/Keychain are out of
scope and never touched.

## 3. Scope — files changed

| File | Change |
|---|---|
| `apps/local-runtime/src/isolatedRestoreService.js` | adds 6 tables to `ISOLATED_RESTORE_HARDENING_TABLES`; 6 rules + invariants; sentinel constants; `schemaNotes` entries; `tableRowDigestMap` accepts `idColumn:null` synthetic manifest identities; W683-F1 follow-up: `proactive_scan_settings` rule/schemaNotes wording now points at the boot predicate (still UPDATE-only, no row insert) |
| `apps/local-runtime/src/app.js` | W683-F1 follow-up: the one-line proactive boot predicate now arms only from a present saved `enabled=1` row (`Boolean(savedProactiveSchedule?.enabled)`); absent row = disabled, no more `interval>0` fallback. Line budget stays 16284. |
| `packages/shall-product/src/restoreDrill.js` | `RESTORE_DRILL_HARDENING_TABLES` gains the same 6 names (26) |
| `apps/local-runtime/test/v10-r02-w581-f4-remaining-hardening.test.js` | **NEW** focused keychain-free fixture: seeds all six rule families + positive/negative rows, real `GoalService`/`PermissionService`/`DeviceService` checks, report/receipt/manifest/evaluator pass, composite-id digests, append-only `goal_approvals` untouched; W683-F1 follow-up: the absent-row test now asserts the fail-closed boot predicate instead of pinning the old residual |
| `apps/local-runtime/test/v10-r02-w683-f1-proactive-restore-failsafe.test.js` | **NEW** 3-test focused boot test: real `createApp` on a restored absent-row target is disabled; present `enabled=1` on an un-restored profile still arms; explicit POST enable persists/starts; restored present `enabled=1` is hardened to 0 and boots disabled |
| `apps/local-runtime/test/v10-r02-w581-f4-preview-hardening.test.js` | `tablesInPolicy` 20→26 |
| `apps/local-runtime/test/v10-r02-isolated-restore-hardening.test.js` | transformation list gains 6 zero-change entries; counts 20→26 |
| `apps/local-runtime/test/v10-r02-isolated-restore-hardening-wiring-validation.test.js` | counts 20→26; expected table list now 26 |
| `apps/local-runtime/test/v10-r02-restore-durable-jobs-hardening.test.js` | registry slice + expected transformation list gain the 6 new entries (zero changes there) |
| `apps/local-runtime/test/v10-r02-w581-f4-independent-audit.test.js` | count expectations 20→26; its fixture seeded `device_policies`/`project_devices` rows now expected hardened (rowsChanged 6→8, tablesChanged 1→3, invariants 19→25; watchdog clean case 7→9/4 tables/26 invariants); goal_approvals stays outside policy |
| this doc | **NEW** handoff (updated for W683-F1 follow-up) |
| `docs/implementation/workstreams/v10-r02-w683-f1-proactive-restore-failsafe.md` | **NEW** W683-F1 follow-up handoff |

**Not touched:** ledger rows, `CURRENT_CHECKPOINT.md`, `README`, R01, Help, migration SQL,
dependencies, UI/help source, historical evidence JSON, v3/UX/help/local scripts/pins. No remote,
fetch, push, PR, merge, deploy, network, credentials or real data. Only synthetic temp fixtures.
The w680 restore fixtures never started a restored runtime; the W683-F1 follow-up focused test
boots the real `createApp` on an isolated restored target only to exercise the proactive scheduler
boot predicate (all timers stopped; no account/Keychain/network). It does not activate/launch the
product server or the restore API route flow.

## 4. Verification performed (all targeted, keychain-free, synthetic temp dirs)

| Command (cwd `apps/local-runtime` unless noted) | Result |
|---|---|
| `node --test test/v10-r02-w581-f4-remaining-hardening.test.js` | **2 tests · 2 pass · 0 fail** |
| `node --test test/v10-r02-w683-f1-proactive-restore-failsafe.test.js` | **3 tests · 3 pass · 0 fail** |
| `node --test test/v10-r02-w581-f4-preview-hardening.test.js test/v10-r02-isolated-restore-hardening.test.js` | **5 tests · 5 pass · 0 fail** |
| `node --test test/v10-r02-w581-f4-independent-audit.test.js` | **2 tests · 2 pass · 0 fail** |
| `node --test test/v10-r02-isolated-restore-hardening-wiring-validation.test.js test/v10-r02-restore-durable-jobs-hardening.test.js` | **9 tests · 9 pass · 0 fail** |
| `node --test $(ls test/v10-r02-*.test.js \| grep -v -E 'account-security-browser-e2e\|account-security-runtime-ui-validation\|account-terminal-rtl-validation')` | **173 tests · 170 pass · 3 skipped (opt-in env-gated) · 0 fail** |
| same 3 opt-in files with `SHALL_V10_R02_BACKUP_DRILL=1`, `SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1`, `SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1` + temp evidence paths | **3 tests · 3 pass · 0 fail** |
| `node --test ../../packages/shall-product/test/restoreDrill.test.js` (from apps/local-runtime) | **42 tests · 42 pass · 0 fail** |
| `node --test test/v5-product-api.test.js test/v5-proactive-os-notify.test.js test/v5-proactive-webhook-api.test.js test/v66-schedules.test.js test/v7-schedule-executor.test.js test/v7-schedules-defect-fixes.test.js test/v7-schedules-executor-independent.test.js test/v7-schedules-ui.test.js ../../packages/shall-product/test/proactive.test.js` | **79 tests · 79 pass · 0 fail** |
| `node scripts/secret-scan.mjs` (repo root, staged tree) | **passed: 2423 tracked text files, 0 findings** (current tree only) |
| `git diff --check` (incl. staged) | clean |

### 4.1 What the focused test proves

- **Registries**: 26 unique entries in both `ISOLATED_RESTORE_HARDENING_TABLES` and
  `RESTORE_DRILL_HARDENING_TABLES`, equal sets; the six added names are not in
  `EXCLUDED_TABLE_ROWS`; `goal_approvals` and preview child evidence are not in the allow-list.
- **device_policies**: both seeded rows become `allowed_paths_json='["/__shall-isolated-restore-denied__"]'`
  and `allowed_providers_json='["shall-isolated-restore-denied-provider"]'`; `exec_limits_json`
  preserved; `DeviceService.checkLocalPolicy` on the restored target denies the revoked device;
  in a copied DB after un-revoking the device, the old path is denied (`path outside authorized
  scope`) and the old provider is denied (`provider not permitted`). Sentinels are not `[]`.
- **project_devices**: both rows' `permissions_json` become `'{}'`, mapping/PK preserved; changed
  rows reported as `['row:0','row:1']`, digest-bound in manifest/evaluator; verify passes.
- **goal_approvals**: all four decisions (approved live-revision, rejected, terminal-goal approved,
  old-revision approved) are byte-identical to source; 2 append-only triggers still present;
  restore does not attempt to mutate them. The real `GoalService.get` sees the restored goal
  `paused` (not dispatchable).
- **permission_proposals**: pending and approved-unconsumed → `rejected`; `decided_at`/`decided_by`
  are COALESCE-preserved for the approved row and filled for pending; existing notes kept and
  appended; `consumed` and pre-existing `rejected` rows are byte-identical. Real
  `PermissionService.getProposal` returns `rejected`; `claimManualProposal` throws before any
  consume.
- **proactive_scan_settings (PRESENT row)**: `enabled=0`, `interval_ms` preserved,
  `updated_at` = restore time. **W683-F1 follow-up (absent row)**: with the row absent at source,
  restore succeeds with `proactive_scan_settings.present=true`, `changedCount=0`, target still
  has **0 rows** (no inserted row; invariants/evidence untouched) and the app.js boot predicate
  is now `Boolean(saved?.enabled)` = **false**. The new focused test boots the real `createApp`
  on the restored target: scheduler exists (interval 300000) but `status().enabled=false` and
  `timer=null`; `POST /api/v1/intelligence/scan/schedule {enabled:true,intervalMs:60000}` returns
  200 and persists the `enabled=1` row and starts the timer. A fresh rowless profile is disabled
  too; an un-restored profile with a saved row `enabled=1` still auto-arms at boot (a saved row
  with `enabled=0` stays off); a restored present `enabled=1` row is hardened to `enabled=0` and
  boots disabled.
- **agent_handoffs**: `ready` → `cancelled` (updated_at stamped, package text preserved);
  `imported` (result text) and `cancelled` history byte-identical. **F2**: the cancelled row's
  `task_package_json` is still present and `discovery.js` `exportMarkdown`/`get`/`list` have no
  status gate — the restored cancelled handoff remains owner-readable/exportable; only
  `importResult` refuses it. The wording is "not importable", not "inaccessible".
- **plugins**: `plg_enabled` (enabled/enabled) and `plg_suspended_enabled` (enabled/suspended) are
  disabled; `plg_enabled.state='disabled'`, `plg_suspended_enabled.state='suspended'`;
  installed/disabled/suspended rows byte-identical; manifest/config/permissions retained.
- **Counts**: migrate-only fixture `tablesInPolicy=26`, `transformations.length=26`,
  `invariantsChecked=24` (outbox+watchdog absent), `tablesChanged=7`, `rowsChanged=12`:
  `devices` 2, `device_policies` 2, `project_devices` 2, `permission_proposals` 2,
  `proactive_scan_settings` 1, `agent_handoffs` 1, `plugins` 2. Receipt totals equal report totals.
- **No collateral change**: every table outside policy/excluded-row set is unchanged between source
  and target manifests; `verifyServiceRestoreHardening` ok with 12 changed rows;
  `evaluateServiceRestoreEvidence` verdict `pass`, 0 blockers, 7 changed transformations;
  `verifyRestoreAuditChain` and `verifyRestoreRuntimeManifest` ok.
- **Deleted target / rollback**: rules run inside the existing single `BEGIN IMMEDIATE`
  transaction; the append-only `goal_approvals` attempt during development failed closed and
  removed the target (not left in the diff). Existing w661 SQL-abort / invariant-failure tests
  still pass against the 26-table policy (all 26 invariants checked).
- **Fail-closed unchanged**: credential column-name `ERR_RESTORE_CREDENTIAL_COLUMN_UNHANDLED` and
  the W581-F3 content-aware value scan are untouched; unknown tables are not guessed; unexpected
  table/row changes outside the allow-list are still rejected by the existing verification path.

## 5. Honest limits / remaining gaps

- **W581-F4 is NOT closed.** This is a local-first worktree commit awaiting independent
  audit/validation and Lead integration. Ledger/CP/R01/README/Help deliberately not flipped.
- **W581-F2 (unkeyed SHA-256 seals) remains OPEN** — no seal-signing code changed.
- **W581-F3 (content-aware credential value scan) unaffected** — scanner and its tests untouched.
- **R02/C4 is not qualified/accepted; no GO.**
- **W683-F1 absent `proactive_scan_settings` row (follow-up, addressed at boot)**: present rows
  are still disabled by the UPDATE-only rule, and restore still inserts no row (row-count/evidence
  invariants unchanged). `app.js` now arms the scheduler only for an explicit present `enabled=1`
  row (`Boolean(savedProactiveSchedule?.enabled)`); an absent row is disabled, so the restored
  target no longer auto-arms from the 300000ms interval default. **Remaining behaviour limit:**
  un-restored fresh/rowless profiles with no settings row also start disabled and must opt in
  through the existing `POST /api/v1/intelligence/scan/schedule` / UI control, which persists
  `enabled=1`; saved `enabled=1` rows still auto-arm and saved `enabled=0` stays off. The boot
  predicate is fixture-tested with the real `createApp` only (no full suite/browser); W581-F4 is
  still not closed.
- **F2 wording**: `agent_handoffs` cancellation prevents import and further `cancel` (requires
  ready) but is NOT an access control: `exportMarkdown`/`get`/`list` have no status gate and a
  cancelled restored handoff remains owner-readable/exportable. The hardening does not withdraw
  preserved package text.
- **HISTORICAL (superseded by w693 `v10-r02-w581-f4-residual.md`)**: the 15 class-R tables this
  w680 slice left copied verbatim are now addressed by the 39-table policy + classification (13
  hardened, 2 reclassified H/P). Class R is empty in the current appendix. `commercial_editions`
  stays class C; `goal_approvals` remains append-only and is now covered by the explicit
  `goal_approvals_pending_owner_reconciliation` blocker rather than a rewrite.
- **`goal_approvals` immutable-history residual**: as §1.1, an already-approved resume/dispatch/
  complete decision for the current revision survives and can be used after an explicit owner
  resume/complete. Goals are paused+dispatch_frozen and old-revision approvals are inert; a faithful
  fix needs a non-destructive owner-reconciliation design.
- **Local identity boundary unchanged**: `users`, `org_members`, `organizations`, `tenants`,
  `workspaces` are not hardened (class I); sessions/invites/pairing tokens/accounts are already
  excluded. No credential/Keychain/real data is involved.
- **preview_* children remain preserved evidence** per w659; a future schema that makes a child
  row operable needs a new rule.
- **Existing historical evidence JSON and older docs still record the 19/20-table behavior**;
  they were not rewritten. New behaviour is recorded here.
- Full `npm test` / full macOS suite / Chromium/account-security validation files were intentionally
  not run (keychain/browser scope). No real Keychain/SecureStore/account/device/network/deployment
  was used. The 3 env-gated R02 files passed separately with temp evidence paths, not committed.

## 6. Classification appendix — all 124 remaining tables (current 39-table policy)

Generated from a fresh `migrate()` schema minus the 39 policy tables and 14 `EXCLUDED_TABLE_ROWS`
tables (current after the w693 residual slice). Every remaining table is listed exactly once;
class reasons are in §2.2.

| Table | Class | Reason |
|---|---|---|
| `agent_events` | H | history / evidence record — preserved, not rewritten |
| `agent_role_versions` | H | history / evidence record — preserved, not rewritten |
| `artifact_versions` | H | history / evidence record — preserved, not rewritten |
| `audit_events` | H | history / evidence record — preserved, not rewritten |
| `backups` | H | history / evidence record — preserved, not rewritten |
| `checkpoints` | H | history / evidence record — preserved, not rewritten |
| `commercial_events` | H | history / evidence record — preserved, not rewritten |
| `context_packages` | H | history / evidence record — preserved, not rewritten |
| `cost_records` | H | history / evidence record — preserved, not rewritten |
| `device_telemetry` | H | history / evidence record — preserved, not rewritten |
| `execution_contexts` | H | history / evidence record — preserved, not rewritten |
| `game_cost_events` | H | history / evidence record — preserved, not rewritten |
| `game_sandbox_ledger` | H | history / evidence record — preserved, not rewritten |
| `goal_accepted_results` | H | history / evidence record — preserved, not rewritten |
| `goal_approvals` | H | history / evidence record — preserved, not rewritten |
| `goal_checkpoint_events` | H | history / evidence record — preserved, not rewritten |
| `goal_events` | H | history / evidence record — preserved, not rewritten |
| `goal_evidence` | H | history / evidence record — preserved, not rewritten |
| `goal_revisions` | H | history / evidence record — preserved, not rewritten |
| `goal_usage` | H | history / evidence record — preserved, not rewritten |
| `goal_verifications` | H | history / evidence record — preserved, not rewritten |
| `handoff_events` | H | history / evidence record — preserved, not rewritten |
| `knowledge_record_versions` | H | history / evidence record — preserved, not rewritten |
| `memory_versions` | H | history / evidence record — preserved, not rewritten |
| `mission_events` | H | history / evidence record — preserved, not rewritten |
| `model_eligibility_audits` | H | history / evidence record — preserved, not rewritten |
| `model_evolution_measurements` | H | history / evidence record — preserved, not rewritten |
| `model_evolution_reviews` | H | history / evidence record — preserved, not rewritten |
| `model_promotion_events` | H | history / evidence record — preserved, not rewritten |
| `model_scores` | H | history / evidence record — preserved, not rewritten |
| `outcome_events` | H | history / evidence record — preserved, not rewritten |
| `permission_events` | H | history / evidence record — preserved, not rewritten |
| `plugin_events` | H | history / evidence record — preserved, not rewritten |
| `plugin_versions` | H | history / evidence record — preserved, not rewritten |
| `preview_actions` | H | history / evidence record — preserved, not rewritten |
| `preview_captures` | H | history / evidence record — preserved, not rewritten |
| `preview_events` | H | history / evidence record — preserved, not rewritten |
| `preview_script_runs` | H | history / evidence record — preserved, not rewritten |
| `proactive_scan_runs` | H | history / evidence record — preserved, not rewritten |
| `progress_scope_events` | H | history / evidence record — preserved, not rewritten |
| `prompt_revisions` | H | history / evidence record — preserved, not rewritten |
| `reality_evidence` | H | history / evidence record — preserved, not rewritten |
| `recovery_tests` | H | history / evidence record — preserved, not rewritten |
| `resource_usage` | H | history / evidence record — preserved, not rewritten |
| `routing_decisions` | H | history / evidence record — preserved, not rewritten |
| `schedule_events` | H | history / evidence record — preserved, not rewritten |
| `spec_versions` | H | history / evidence record — preserved, not rewritten |
| `stage_transitions` | H | history / evidence record — preserved, not rewritten |
| `variant_decisions` | H | history / evidence record — preserved, not rewritten |
| `variant_measurements` | H | history / evidence record — preserved, not rewritten |
| `acceptance_criteria` | P | project / planning / content state — not a restore-time execution authority |
| `action_items` | P | project / planning / content state — not a restore-time execution authority |
| `artifacts` | P | project / planning / content state — not a restore-time execution authority |
| `attachments` | P | project / planning / content state — not a restore-time execution authority |
| `autopilot_gaps` | P | project / planning / content state — not a restore-time execution authority |
| `backlogs` | P | project / planning / content state — not a restore-time execution authority |
| `challenger_points` | P | project / planning / content state — not a restore-time execution authority |
| `challenger_reviews` | P | project / planning / content state — not a restore-time execution authority |
| `context_edges` | P | project / planning / content state — not a restore-time execution authority |
| `context_nodes` | P | project / planning / content state — not a restore-time execution authority |
| `conversations` | P | project / planning / content state — not a restore-time execution authority |
| `design_annotations` | P | project / planning / content state — not a restore-time execution authority |
| `design_components` | P | project / planning / content state — not a restore-time execution authority |
| `design_systems` | P | project / planning / content state — not a restore-time execution authority |
| `design_tokens` | P | project / planning / content state — not a restore-time execution authority |
| `game_creative_assets` | P | project / planning / content state — not a restore-time execution authority |
| `game_design_docs` | P | project / planning / content state — not a restore-time execution authority |
| `game_projects` | P | project / planning / content state — not a restore-time execution authority |
| `goal_attachments` | P | project / planning / content state — not a restore-time execution authority |
| `goal_dependencies` | P | project / planning / content state — not a restore-time execution authority |
| `knowledge_records` | P | project / planning / content state — not a restore-time execution authority |
| `memory_entries` | P | project / planning / content state — not a restore-time execution authority |
| `notifications` | P | project / planning / content state — not a restore-time execution authority |
| `objective_milestones` | P | project / planning / content state — not a restore-time execution authority |
| `preview_annotations` | P | project / planning / content state — not a restore-time execution authority |
| `proactive_findings` | P | project / planning / content state — not a restore-time execution authority |
| `product_observations` | P | project / planning / content state — not a restore-time execution authority |
| `product_opportunities` | P | project / planning / content state — not a restore-time execution authority |
| `product_sources` | P | project / planning / content state — not a restore-time execution authority |
| `projects` | P | project / planning / content state — not a restore-time execution authority |
| `prompt_requirements` | P | project / planning / content state — not a restore-time execution authority |
| `reality_capabilities` | P | project / planning / content state — not a restore-time execution authority |
| `repositories` | P | project / planning / content state — not a restore-time execution authority |
| `spec_requirements` | P | project / planning / content state — not a restore-time execution authority |
| `specifications` | P | project / planning / content state — not a restore-time execution authority |
| `synthetic_journey_runs` | P | project / planning / content state — not a restore-time execution authority |
| `variant_groups` | P | project / planning / content state — not a restore-time execution authority |
| `variants` | P | project / planning / content state — not a restore-time execution authority |
| `verification_findings` | P | project / planning / content state — not a restore-time execution authority |
| `verification_runs` | P | project / planning / content state — not a restore-time execution authority |
| `work_item_deps` | P | project / planning / content state — not a restore-time execution authority |
| `agent_roles` | C | configuration / catalogue / template / preference — not a live grant |
| `benchmark_definitions` | C | configuration / catalogue / template / preference — not a live grant |
| `collab_limits` | C | configuration / catalogue / template / preference — not a live grant |
| `commercial_editions` | C | configuration / catalogue / template / preference — not a live grant |
| `departments` | C | configuration / catalogue / template / preference — not a live grant |
| `game_creative_providers` | C | configuration / catalogue / template / preference — not a live grant |
| `game_engine_registry` | C | configuration / catalogue / template / preference — not a live grant |
| `game_workforce_assignments` | C | configuration / catalogue / template / preference — not a live grant |
| `game_workforce_roles` | C | configuration / catalogue / template / preference — not a live grant |
| `models` | C | configuration / catalogue / template / preference — not a live grant |
| `project_teams` | C | configuration / catalogue / template / preference — not a live grant |
| `routing_prefs` | C | configuration / catalogue / template / preference — not a live grant |
| `spending_policies` | C | configuration / catalogue / template / preference — not a live grant |
| `startup_templates` | C | configuration / catalogue / template / preference — not a live grant |
| `synthetic_personas` | C | configuration / catalogue / template / preference — not a live grant |
| `team_templates` | C | configuration / catalogue / template / preference — not a live grant |
| `workforce_settings` | C | configuration / catalogue / template / preference — not a live grant |
| `workload_targets` | C | configuration / catalogue / template / preference — not a live grant |
| `benchmark_runs` | H | history / evidence record — benchmark outcome rows written only by shall-benchmarks `recordSuiteResult` (completed runs); no runtime code reads/dispatches them — preserved, not rewritten |
| `work_items` | P | project / planning / content state — workflow stage metadata only gates flow transitions; no runtime execution gate reads it; policy columns are constraints, not live grants — preserved |
| `org_members` | I | identity / membership reference data — unchanged; no session rows are restored |
| `organizations` | I | identity / membership reference data — unchanged; no session rows are restored |
| `tenants` | I | identity / membership reference data — unchanged; no session rows are restored |
| `users` | I | identity / membership reference data — unchanged; no session rows are restored |
| `workspaces` | I | identity / membership reference data — unchanged; no session rows are restored |
| `shall_account_revocation` | A | account-security evidence/state — retained fail-closed by design (unchanged) |
| `shall_account_security_audit` | A | account-security evidence/state — retained fail-closed by design (unchanged) |
| `shall_account_security_state` | A | account-security evidence/state — retained fail-closed by design (unchanged) |
| `fencing_counters` | F | monotonic fencing counter — preserved by design (task_leases rule relies on it) |
| `marketplace_assets` | C | configuration / catalogue / template / preference — marketplace registry content, not a live grant |
| `marketplace_favorites` | C | configuration / catalogue / template / preference — owner favourite preference, not a live grant |
| `marketplace_collections` | C | configuration / catalogue / template / preference — owner collection metadata, not a live grant |
| `marketplace_collection_items` | C | configuration / catalogue / template / preference — collection membership content, not a live grant |
