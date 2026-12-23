# V10 R02 — SW-574 isolated restore target hardening (W563 G1/G4/G5/G6)

> **Status:** `BUILT` · `FIXTURE_TESTED` · `VERIFIED_TEST` (targeted, keychain-free) — **FIXES** W563-G1/G4/G5, the clean part of W563-G6, and the W575-integration runtime-created `shall_offline_outbox` credential/dispatch finding. Not a release qualification. See the residual list in §8.

**Task:** `SW-574/R02/P0` · **Worker:** `w574-r02-restore-hardening`
**Branch:** `swarm/v10-r02-isolated-restore-hardening` · **Base:** `9eaffc951374da0124fbdb6df48e3f2e2e6eb1e0` · **Integration base for the outbox follow-up:** `109c804bab8f31a47bf4d04b63e6f2d2879f1a85` (contains w575)
**Worktree:** `.worktrees/worker-574-r02-restore-hardening` · **As of:** 2026-12-23 (Asia/Dubai)

## 1. Result in one page

The isolated restore now neutralises the **actual restored target DB rows inside one SQLite
transaction**, after migrations/exclusions and **before** the post-restore comparison, manifest,
receipt and return. A runtime that reads the restored DB directly can no longer find an active
schedule, a queued/running schedule run/occurrence, an active device/approval, a live permission
spending grant, or a usable compute-worker credential. The sealed runtime manifest also carries
the durable job rows (`schedule_runs` / `schedule_occurrences`) in its own sealed
`runtime.durableJobs` collections/counts; the adapter and `restoreDrill` verify that evidence.
Every changed row id **and before/after SHA-256/byte digest** is recorded in
`report.hardening`, bound into receipt epoch 2, and accepted by the evaluator only when it
exactly matches the caller-collected source/target manifests.

| Fact | Result |
|---|---|
| New hardening test file | **4 tests · 4 pass · 0 fail** (`v10-r02-isolated-restore-hardening.test.js`) |
| Targeted keychain-free matrix (13 files incl. w575 API/UI) | **86 tests · 86 pass · 0 fail · 0 skipped** (both opt-in envs set) |
| One clean fixture transformation | **14 rows changed / 8 tables** (1 schedule, 2 runs, 2 occurrences, 3 devices, 2 approvals, 1 grant, 1 spending auth, 2 compute nodes) |
| Restored manifest collections | legacy 4-collection `counts` unchanged shape; **new `runtime.durableJobs.counts = {schedule_runs:3, schedule_occurrences:4}`** |
| Restored-drill verdict with genuine account ledger | **`pass` / 0 blockers**; `checks.data.hardening.applied=true`, `rowsChanged=14`, `checks.runtime.durableJobCounts` equal the manifest |
| Second-generation backup → restore | **idempotent**: `hardening.totals.rowsChanged = 0`, all rows stay neutralised, manifest/account evidence still verify |
| `ScheduleService.tick()` on the restored DB | 0 active schedules, 0 queued, 0 runs queued — no silent restart |
| Credential scan | scans every table/column with the existing shall-backup `isSecretLikeFieldName` predicate; scrubs `compute_nodes.worker_token_hash` / `worker_token_issued_at` and the createApp-created `shall_offline_outbox.lease_token`; any future unhandled secret-like column fails closed |
| createApp-created schema | migration-only fixture sees 168→171 tables; real `createApp` adds 9 tables (4 outbox + 4 emergency-stop + stop_control_gates). `shall_offline_outbox.lease_token` was the only new secret-like column; outbox hardening + sealed `runtime.outbox` counts make the w575 API restore pass |
| Account consent/revocation gates | untouched: 0069 ledger rows/digests unchanged; account evidence verification still passes |
| Secret scan | `node scripts/secret-scan.mjs` → 0 findings |

## 2. Scope — files

| File | Change |
|---|---|
| `apps/local-runtime/src/isolatedRestoreService.js` | Transactional `applyRestoreHardening` pass + credential scan; durable-job manifest section; hardening report/receipt fields; digest-bound transformation evidence; G6 unrecorded-table rejection; verifier re-derives `runtime.durableJobs`; new `ISOLATED_RESTORE_HARDENING_SCHEMA/POLICY/TABLES` exports; new error codes `ERR_RESTORE_HARDENING_FAILED`, `ERR_RESTORE_CREDENTIAL_COLUMN_UNHANDLED` |
| `apps/local-runtime/src/restoreEvidenceAdapter.js` | `verifyServiceRestoreHardening` (digest-exact source→target explanation); `verifyServiceRuntimeManifest` requires/checks `runtime.durableJobs`; mapper forwards verified `hardening` and `targetAfter.durableJobs` only after verification |
| `packages/shall-product/src/restoreDrill.js` | digest-bound `input.hardening` acceptance for changed rows (no blanket table/row exemption); optional `targetAfter.durableJobs` runtime checks; new `hardening_evidence_invalid` issue; new exported hardening/durable-job constants |
| `apps/local-runtime/test/v10-r02-isolated-restore-hardening.test.js` | **NEW** — real post-restore row assertions, manifest/adsapter/drill agreement, idempotent replay, no-restart tick, and negative controls |
| Existing restore tests (5 files) | Old vulnerable-state / step-count / changed-row expectations updated to the hardened reality; manual raw-receipt drill passes digest-bound hardening evidence |
| this document | **NEW** handoff |

**Not touched:** `app.js`, `v3client`/`v3-client.js`, `accountSecurity.js`, migrations, dependency
manifests, routes/UI. No Keychain/SecureStore/credentials test or full `npm test` was run.

## 3. Target hardening pass (W563-G1/G4/G5)

### 3.1 Where and how

In `restoreFullDatabaseBackup`, after `migrations(db)` + `applyExcludedTablePolicy(db)` and before
`vacuumAndClose`, the service now:

1. snapshots the post-migration/pre-hardening summary (`preHardeningSummary`);
2. runs `applyRestoreHardening(db, { at: startedAt })` inside **one `BEGIN IMMEDIATE` transaction** — a
   failing statement/SQLite invariant rolls the whole pass back and throws
   `ERR_RESTORE_HARDENING_FAILED` (target is removed by the existing failure cleanup);
3. re-checks every table invariant inside the transaction, then commits and VACUUMs;
4. re-opens the target read-only, requires the archived snapshot to equal the **pre-hardening**
   snapshot, then requires the post-hardening summary to differ from it only in the reported
   hardening tables/row counts;
5. only then builds the sealed runtime manifest, audit receipts and returns.

The pass is a real row rewrite (not manifest-only): the row digests in the sealed
`restoredState.tables` change and `verifyRestoreRuntimeManifest` re-derives the hardened rows
from disk. A row changed after emission is rejected (`ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED`).

### 3.2 Rules (all preconditions are re-checked as a 0-row invariant after UPDATE)

| Table | Physical rewrite | Transaction invariant | Manifest view |
|---|---|---|---|
| `schedules` | `state='active'` → `state='paused'`, `paused_at=restore time`, `paused_by=NULL`, `pause_reason='isolated restore: pending owner reconciliation'`, `revision+1`, `updated_at` | 0 active schedules | `planRuntimeRestore` copy: `state=pending_reconciliation`, `active=false`, `enabled=false`, `nextRunAt=null` |
| `schedule_runs` | `queued`/`running` → `status='cancelled'`, `finished_at=COALESCE(finished_at, restore time)`, `error=COALESCE(error, reason)` | 0 queued/running runs | `runtime.durableJobs.collections.schedule_runs`; every record `state=pending_reconciliation`, `active=false`, `inFlight=false`, `replayable=false` |
| `schedule_occurrences` | `queued`/`running` → `status='cancelled'`, `completed_at=restore time`, `updated_at` | 0 queued/running occurrences | `runtime.durableJobs.collections.schedule_occurrences`; same sealed/inactive record contract |
| `devices` | every non-revoked device (and revoked without timestamp) → `state='revoked'`, `revoked_at=COALESCE(revoked_at, restore time)` | 0 devices not revoked / missing timestamp | `planRuntimeRestore` copy: `state=revoked`, `active=false`, `trusted=false`, `enabled=false`, original `revokedAt` preserved |
| `approvals` | `pending`/`approved` → `status='invalidated'`; rejected/expired/invalidated stay inert | 0 pending/approved approvals | `state=pending_reconciliation`, `effective=false`, `effectiveAt=null`, `requiresReapproval=true` |
| `permission_grants` | every grant with `revoked_at IS NULL` → `revoked_at=restore time`, `revoked_reason='isolated restore: pending owner reconciliation'`; old revocations/reasons preserved | 0 `revoked_at IS NULL` | n/a (report counts) |
| `spending_authorizations` | every row with `revoked_at IS NULL` → `revoked_at=restore time`; old revocations preserved | 0 `revoked_at IS NULL` | n/a (report counts) |
| `compute_nodes` | `worker_token_hash=NULL`, `worker_token_issued_at=NULL` where present; node `status` preserved | 0 non-null worker credentials | n/a (report counts) |
| `shall_offline_outbox` (createApp-created, no `id`: row identity is `seq`) | `inflight` → `pending`; every `pending`/`inflight` row gets `needs_reconcile=1`, `next_attempt_at=NULL`; `lease_token=NULL`, `lease_expires_at=NULL` on **every** row; `updated_at` set; `failed`/`conflict`/`acked` stay terminal | 0 inflight, 0 leased, 0 dispatchable pending entries | sealed `runtime.outbox` counts (`present:true`, `entries/pending/...`, `inflight/leased/dispatchable:0`, attachments counts) |

Deliberate schema truths recorded in the report's `schemaNotes`:

- the 68-migration schema has **no `enabled`/`next_run_at` columns** for schedules and no
  `active`/`trusted` columns for devices — those fields exist only in the sealed manifest copies
  (`enabled=false`, `nextRunAt=null`, `trusted=false`);
- `schedule_runs` / `schedule_occurrences` have **no `pending_reconciliation` enum value**; the
  physical status is `cancelled`, the manifest `state` is `pending_reconciliation`;
- **pending** (never queued) occurrences are left `pending`: they cannot be claimed by the
  executor while the schedule is paused, and only `queued`/`running` rows are an in-flight job.
  An owner resume after reconciliation is required to make them due again;
- the schema has **no persisted in-flight-write table**, so `runtime.collections.inFlightWrites`
  remains `[]`; no record is fabricated and nothing else is silently restarted.
- `createApp` adds runtime tables beyond the migrations (checked: 181 tables vs 172 in a
  migration-only DB). The 4 `shall_offline_outbox*` tables are a durable write queue; the
  hardening rule seals the entry table so `OutboxService.dispatchNext()` sees no candidate
  (verified with a real `OfflineOutboxService` call and a counting executor: `dispatched:false`,
  zero executor calls). `shall_offline_outbox_attachments` rows are preserved (incomplete count in
  the sealed manifest); they cannot progress without an outbox entry dispatch. The other
  createApp tables (emergency stop/gates) are not part of this policy — see §8.

### 3.3 Credential scan (W563-G4)

`scanRestoreCredentialColumns(db)` walks every table (excluding the 14 already-emptied
`EXCLUDED_TABLE_ROWS`) and applies the existing shall-backup `isSecretLikeFieldName` column-name
predicate. At this schema the only non-excluded secret-like columns are:

- **scrubbed**: `compute_nodes.worker_token_hash`, `compute_nodes.worker_token_issued_at`;
- **scrubbed**: `shall_offline_outbox.lease_token` (the lease token is NULLed by the outbox rule;
  its `lease_expires_at` companion is also NULLed — it is not secret-like by name and is not in
  the scan list). This was the missing runtime-created column found by the w575 createApp API
  test;
- **named non-credential allow-list** (ids/counters/counts): `design_tokens.token_type`,
  `execution_contexts.session_id`, `fencing_counters.next_token`, `preview_*.session_id`,
  `resource_usage.tokens_input`, `resource_usage.tokens_output`, `task_leases.fencing_token`;
- **anything else** → `ERR_RESTORE_CREDENTIAL_COLUMN_UNHANDLED`, target removed (fail closed).

The scan is column-name only (JSON column values are not credential-scanned — see §8). Excluded
identity/session/share tables stay excluded exactly as before; the 0069 account-security ledger
(state/revocation/audit) is retained intact because it is non-credential consent/revocation
tombstone evidence required by the account gates.

### 3.3b Runtime-created outbox (w575 integration follow-up)

`shall_offline_outbox` is created by `createApp`'s `OfflineOutboxService`, not by a migration, so
it was absent from the w574 migration-only fixture. The scan failed closed on its
`lease_token` (`ERR_RESTORE_CREDENTIAL_COLUMN_UNHANDLED`) and the real w575 API restore returned
400. The fix is deliberately NOT an allow-list bypass: `lease_token` is in the **scrubbed**
column set and the table has a real hardening rule/invariant (row identity `seq`, since the table
has no `id` column — the adapter manifest collector now prefers a single-column primary key when
no `id` exists).

The sealed manifest gains an optional sibling section, always emitted by the service:

```json
"runtime": {
  "outbox": {
    "present": true, "sealed": true, "pendingReconciliation": true,
    "counts": { "entries": 2, "pending": 2, "inflight": 0, "acked": 0, "failed": 0,
                "conflict": 0, "leased": 0, "dispatchable": 0, "attachments": 0,
                "attachmentsIncomplete": 0 }
  }
}
```

For migration-only fixtures `present:false` with all-zero counts (so the 11 existing restore
tests are unchanged in their legacy collections/counts). `verifyRestoreRuntimeManifest`
re-derives the counts from the actual DB and rejects a manifest that mismatches, or any restored
outbox with inflight/leased/dispatchable > 0. The adapter requires the section when present in a
service manifest and checks those zeros plus the target table row count; it also compares counts
to the authoritative verifier. `restoreDrill.checkRuntime` validates
`targetAfter.outbox` (when present) and reports `checks.runtime.outboxCounts`.

The real `createApp` regression (`v10-r02-isolated-restore-hardening.test.js`) creates the app
with a temp SQLite/dataDir, enqueues a plain pending and a leased inflight outbox entry through
`runtime.offlineOutbox`, grants the account ledger, backs up/restores, and asserts: the lease
token marker is gone from DB bytes; both rows are `pending`, `needs_reconcile=1`,
`next_attempt_at=NULL`, with NULL lease fields; `runtime.outbox.present=true` with the counts
above; `OfflineOutboxService.dispatchNext()` returns `dispatched:false` with zero executor
calls. This is the regression for "a fresh migrate-only fixture missed the createApp tables".

### 3.4 Durable job manifest (W563-G5)

`runtime.durableJobs` is nested under the same manifest seal (digest covers it):

```json
{
  "sealed": true,
  "pendingReconciliation": true,
  "collections": {
    "schedule_runs": [{ "id": "run1", "scheduleId": "sch1", "occurrenceId": "occ1", "attempt": 1,
                        "status": "cancelled", "requiresApproval": false, "state": "pending_reconciliation",
                        "active": false, "pendingReconciliation": true, "inFlight": false, "replayable": false }],
    "schedule_occurrences": [{ "id": "occ1", "scheduleId": "sch1", "status": "cancelled",
                               "nominalAt": "…", "state": "pending_reconciliation", "active": false,
                               "pendingReconciliation": true, "inFlight": false, "replayable": false }]
  },
  "counts": { "schedule_runs": 1, "schedule_occurrences": 1 }
}
```

The legacy `runtime.collections` / `runtime.counts` (schedules/devices/approvals/inFlightWrites)
keep their existing shape. `verifyRestoreRuntimeManifest` re-reads both durable-job tables and
rejects any missing/mismatched durable section. The adapter requires the section and anchors its
counts against the collected target tables and the authoritative verifier. `restoreDrill` checks
every durable record (pending_reconciliation, active=false, inFlight=false, replayable=false, no
queued/running status) and reports `checks.runtime.durableJobCounts`.

## 4. Transformation evidence in the report / receipts

`report.hardening` (`schema: shall.isolated-full-restore.hardening.v1`, `policy:
shall.isolated-full-restore.hardening-policy.v1`):

- `applied:true`, `transactional:true`, `at` (restore start time);
- `transformations[]`: `{table, present, changedRows[], changedCount, columns[], rule, before, after,
  changedRowDigests:[{id, beforeSha256, afterSha256, beforeBytes, afterBytes}]}` — one entry per
  hardening table (even 0 changes), with per-row digests bound to the real pre/post rows;
- `totals`: tables changed, rows changed, invariants checked, credential columns scrubbed;
- `credentialScan`: secret-like columns found, scrubbed, allow-listed non-credentials,
  excluded-table columns, heuristic note;
- `bytesBefore` / `bytesAfter` / `byteDelta` and `schemaNotes`.

`receipt2` (isolated-restore epoch) carries `hardening` (schema/policy/applied/transactional/at,
totals, per-table `changedCount`/`changedRows`, byte delta) and `runtime` (manifest seal digest,
legacy counts, durable-job counts); the report bytes are hashed into `receipt2` as before.
`dataComparison.hardening` summarises the same counts and states that
`commonTablesDigestMatched` refers to the verified **pre-hardening** snapshot while
`dataComparison.restored` is the actual post-hardening target summary. `dataLoss` still measures
policy exclusions against the pre-hardening snapshot (row count unchanged by hardening); the
hardening byte delta is reported separately.

New error codes in `ISOLATED_RESTORE_ERROR_CODES`:
`ERR_RESTORE_HARDENING_FAILED`, `ERR_RESTORE_CREDENTIAL_COLUMN_UNHANDLED`.

## 5. Adapter / restoreDrill contract

- `verifyServiceRestoreHardening(report, {sourceBefore, targetAfter})` (new exported adapter
  helper) requires the hardening schema, `applied`/`transactional`, an exact match between the
  claimed changed-row set and the source→restored row diffs for the 9 allowed tables (incl.
  `shall_offline_outbox`), and exact
  **before/after SHA-256 + byte** equality for every claimed row. Any extra changed row outside
  the allow-list or an inconsistent digest fails the verification. Sanctioned row-excluded tables
  are skipped (the evaluator's own row-exclusion check covers them).
- `mapServiceRestoreToDrillInput` forwards `input.hardening` **only** when that verification
  succeeds and `targetAfter.durableJobs` only when the runtime manifest verification succeeds.
  The verified `runtime.outbox` facts are forwarded the same way as `targetAfter.outbox`.
  If absent/invalid, the evaluator keeps its normal `data_row_hash_mismatch` /
  `data_row_size_mismatch` blockers and shows no hardening exemptions.
- `restoreDrill.checkData` accepts a changed row only if the claim's exact before/after digest and
  byte length match the observed source/target rows. It records accepted rows as
  `summary.rows.hardened` / `diff.hardenedRows`, leaves unsanctioned changes in
  `summary.rows.changed` with the normal blockers, and adds `hardening_evidence_invalid` for an
  invalid/duplicate/unused claim. A blanket table or row-id exemption is no longer possible.
- `restoreDrill.checkRuntime` validates `targetAfter.durableJobs` (when present) with the same
  inactive/pending rules plus inFlight/replayable checks; tests without the section stay
  backward-compatible. It also validates optional `targetAfter.outbox` (sealed,
  pendingReconciliation, `inflight`/`leased`/`dispatchable` all 0) and reports
  `checks.runtime.outboxCounts`.
- `collectRestoreDrillDataManifest` now uses a single-column primary key as stable row identity
  when there is no `id` column (e.g. outbox `seq`); composite/keyless tables keep the synthetic
  sorted-JSON ids. This is what lets digest-bound hardening evidence cover the createApp outbox.
- The new `restoreDrill` issue code is `hardening_evidence_invalid`; exported constants are
  `RESTORE_DRILL_HARDENING_SCHEMA`, `RESTORE_DRILL_HARDENING_TABLES`,
  `RESTORE_DRILL_DURABLE_JOB_COLLECTIONS`.

## 6. W563-G6 — unrecorded migration tables

After the migration callback returns, the service now compares the post-migration table set with
the archived snapshot. If the callback added tables **and recorded no `schema_migrations` row**
(`applied.length === 0`), the restore fails with `ERR_RESTORE_SCHEMA_MISMATCH` and the target is
removed. This closes the exact previously accepted silent-migration hole. Residual limitation:
a callback that records one migration **and also** adds another unrecorded table still cannot be
attributed table→migration; use the canonical shall-store migrate runner.

## 7. Verification

```bash
# new hardening tests (4 tests)
node --test apps/local-runtime/test/v10-r02-isolated-restore-hardening.test.js

# targeted keychain-free matrix (13 files, 86 tests) with both opt-in envs set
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
  packages/shall-product/test/restoreDrill.test.js

node scripts/secret-scan.mjs   # passed, 0 findings
```

Result on this worktree: **4/4** new tests, **86/86** matrix tests (0 fail, 0 skipped; the two
opt-in envs were set), secret scan passed, `git diff --check` clean. The opt-in evidence JSONs
were regenerated by those runs and then reverted so the commit stays scoped to source/tests/docs.

New negative controls in the new test file:

- digest-tampered hardening claim → adapter refuses it, eval blocked with
  `restoreDrill/data_row_hash_mismatch`, `input.hardening` absent;
- hardening claim deleted → eval blocked on the changed target rows;
- post-seal re-activation of the restored schedule in a target copy →
  `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED`; mutated target manifest rejected; drill blocked;
- injected BEFORE UPDATE trigger aborts the hardening UPDATE → `ERR_RESTORE_HARDENING_FAILED`,
  transaction rolled back, target absent, archive sha unchanged;
- migration callback adding a probe table without a `schema_migrations` row →
  `ERR_RESTORE_SCHEMA_MISMATCH`, target absent;
- live DB with an unhandled `w574_future_credentials.token_hash` column → backup succeeds but
  restore fails closed with `ERR_RESTORE_CREDENTIAL_COLUMN_UNHANDLED`, target absent;
- second-generation backup → restore shows `hardening.totals.rowsChanged = 0` (idempotent) and
  every runtime row remains neutralised.
- **createApp runtime-schema regression**: a real `createApp` temp DB (181 tables vs 172
  migrate-only) with a real `OfflineOutboxService` pending + leased-inflight entry restores
  successfully: lease-token bytes gone, both entries pending/needs_reconcile=1/next_attempt_at
  NULL, sealed `runtime.outbox.counts` has inflight=leased=dispatchable=0, and
  `OfflineOutboxService.dispatchNext()` returns dispatched:false with zero executor calls.

Existing tests updated only where they asserted the old vulnerable state: w563 rehearsal
physical-row assertions/evidence and finding texts; w398 runtime-manifest-proof and w414
validation device-state expectations (hardened devices are now `revoked`); evidence-contract
step-count (+1 `harden_restored_runtime` step); w367 real-receipts kept-table identity (hardening
tables keep row count, not digest) plus its digest-bound hardening evidence.
Also updated for the merged w575 integration: the w563 rehearsal's "no source references the
service/adapter" assertion now expects `v7RestoreWiring.js` (the owner route/UI wiring) and its
w563-G3 finding is marked SUPERSEDED by w575.

## 8. Limits / remaining gaps (not claimed closed)

- **Wiring**: w575 (merged `5e25571a`) wires owner-only readiness/preview/apply route + Settings
  UI through `v7RestoreWiring.js`; w574's changes were validated against its real createApp API
  test. Restored runtime is never started (`restoredRuntimeStarted:false`), and there is no
  scheduler boot path in this work.
- **Seals are unkeyed SHA-256 consistency checks**; digest-bound hardening raises the bar for
  accidental/inconsistent claims (a mutated target row no longer hides behind a row-id
  allow-list) but a fully consistent rewrite of DB + report + receipts is still not detectable.
- **Credential scan is column-name based** (`isSecretLikeFieldName`), not JSON-value/secret regex
  scanning. JSON columns such as plugin config/settings can still contain user-supplied strings;
  only named credential columns are scrubbed. Unknown secret-like column names fail closed.
- **Other durable work tables are not in this policy**: `compute_leases`, `task_leases`,
  `game_build_jobs`, `autopilot_runs`, etc. W563-G5 named only schedule runs/occurrences; nodes
  are credential-scrubbed and devices are revoked, but those other tables were not rewritten or
  added to the manifest. A future runtime must reconcile them (out of scope here). The
  createApp `shall_offline_outbox` is now covered; the createApp emergency-stop/gate tables and
  `shall_offline_outbox_attachments.state='uploading'` are not separately rewritten (uploads
  cannot progress while their parent entry is non-dispatchable).
- **Pending occurrences stay pending** by design (only queued/running cancelled). They cannot be
  claimed while the schedule is paused; an owner resume is required.
- No live restore/promotion, no process / scheduler boot, no packaged app or host restart test.
  `migrateOnRestore:false` pending restores also get the hardening rewrite when tables exist but
  emit no sealed manifest (existing honesty rule).
- Manifest schema string/version stays v1 for the legacy four-collection contract; the new
  durable section is required by the w574 verifier (older manifests lacking it are treated as
  tampered). Data-loss accounting still uses the pre-hardening snapshot; hardening byte delta is
  reported separately, not as loss.
- No full `npm test`, no Keychain/SecureStore/credentials tests, no app-importing opt-in
  `v10-r02-backup-restore-runtime` drill was run (deliberate keychain stop).
