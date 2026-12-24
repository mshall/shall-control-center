# V10 R02 / V7 C4 — pure deterministic backup-restore rehearsal evaluator

**Status:** BUILT · FIXTURE_TESTED — new pure core and synthetic tests only; **not imported, not routed, not persisted, not UI-wired, and not a real restore**. No claim that R02, C4, P0-09/P0-10, or release qualification is complete.
**Branch:** `swarm/v10-r02-restore-drill` · **Base:** `19d8c39457eb2f69d5201b82979acf3fbc917dbf` (short `19d8c39`)
**Worktree:** `.worktrees/worker-314-restore-drill`
**Timeline:** tree-5b69afa374319480 · task ID **SW-314/R02/C4**
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0
**Directive anchors:** `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16 **R02** (`restore backup to empty isolated profile compare data/hashes/permissions/audit; recovery without original profile`); `docs/implementation/V7_REQUIREMENTS_REGISTER.md` §4.12 **C4** (V7-C4-02/03/04: encrypted backup, staged restore, disaster drills, measured recovery time/data loss); `docs/implementation/workstreams/v7-encrypted-backup.md`; `docs/guides/BACKUP_AND_RECOVERY.md`.

> **Context read:** the steer requires a clean-profile restore comparison and measured recovery evidence. The existing C4 implementation (pure `encryptedBackup.js` + runtime wiring) produces backup/verification and restore receipts, but the register still records **no real disaster drill** for wrong key, corrupt backup, interrupted migration, a clean profile, or measured RTO/maximum data loss. This slice supplies the deterministic evaluator for those receipts; a host must still perform the actual isolated rehearsal.

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `packages/shall-product/src/restoreDrill.js` | NEW — 2,063-line pure evaluator: sealed plan, isolation/original checks, data/files/schema/audit/account/runtime/exclusion comparisons, receipt-based time/data-loss, frozen report |
| `packages/shall-product/test/restoreDrill.test.js` | NEW — 42 tests (`node:test`) covering the pass path, every required negative control, determinism, immutability, clock injection and source purity |
| `docs/implementation/workstreams/v10-r02-restore-drill.md` | NEW — this handoff |

No `index.js` re-export, package manifest, dependency, migration, HTTP route, UI, scheduler, encrypted-backup module, fixture or existing test was changed. Import directly until the Lead wires it:

```js
import {
  createRestoreDrillPlan,
  evaluateRestoreRehearsal,
  createRestoreDrill,
} from '@shall/shall-product/src/restoreDrill.js';
```

## 2. What the core checks

- **Plan safety.** The sealed plan binds a source profile, a **different** target profile, the backup archive digest and expected schema/migrations. The target must declare `isolated: true`; its path must not equal, contain, or be inside the source path; the target profile id must differ from the source. Planning throws a typed error rather than accepting an unsafe target.
- **Empty target, original unchanged.** `targetBefore.isolated === true`, `targetBefore.files` is empty and no target data rows exist. `sourceAfter` must digest identically to `sourceBefore`; absence is a blocker, not an inference. A target equal to the source (by id or path), a promoted target, a reported overwrite, or a changed original is blocked.
- **Data comparison.** Every data table and row is compared by `id`: row presence/unexpectedness, **SHA-256**, **byte length**, counts and total bytes, per-table and overall evaluator digests. Missing/extra tables, duplicate tables/rows and malformed rows block.
- **Files.** Every relative file path is compared for **SHA-256**, **byte length**, **mode** and **owner** (and group when the source declares it); missing/extra/duplicate/malformed entries block. Modes may be numeric (`0o600`) or octal strings (`'0600'`).
- **Schema and migrations.** The source schema version must be supported by the plan and not exceed the expected version; the restored schema must equal the expected version. A lower source or restored version is `schema_downgrade`; an unsupported/higher version is `schema_incompatible`. Source migrations must be a prefix of the expected chain; restored migrations must contain exactly the expected ordered chain (`migration_missing`, `migration_unexpected`, `migration_order_mismatch`, `migration_path_incompatible`). A `migrate` step outcome of `interrupted` blocks with `migration_interrupted`.
- **Audit history.** Ordered audit entries are compared by **id**, **sequence** and **hash**. Missing/unexpected/reordered ids, changed sequence/hash and broken sequence or hash chains block. `prevHash` links are verified where supplied.
- **Account consent / revocation.** Same `accountId`; restored `consentEpoch` and `revocationEpoch` must not go backwards; every source revocation id must still be present (`revocation_lost` otherwise). Advancing an epoch or adding revocations is allowed.
- **Restored runtime is inactive.** All four collections — `schedules`, `devices`, `approvals`, `inFlightWrites` — must be present. Every record must be `active: false`, `pendingReconciliation: true` with state `pending_reconciliation | revoked | dropped_replay`; schedules also `enabled: false, nextRunAt: null`; devices `trusted: false, enabled: false`; approvals `effective: false, effectiveAt: null`, `requiresReapproval: true` while pending, and never `valid: true`; in-flight writes `inFlight: false, replayable: false`. A revoked approval may have `requiresReapproval: false` (aligned with `planRuntimeRestore`), but stays inactive. Violations are reported with `{collection,index,id,field,expected,actual}` and block.
- **Available space.** `restore.space.availableBytes` must be a non-negative safe integer and `>= requiredBytes` (or the computed source data+file bytes when `requiredBytes` is omitted). Missing evidence blocks `space_unknown`; too little blocks `insufficient_space`.
- **Backup verification.** The receipt must say `outcome: 'ok'` and be bound to the plan's backup id and archive SHA-256. `wrong_key`/`auth_failed` → `backup_wrong_key`; `corrupt`/`integrity_failed`/`tampered` → `backup_corrupt`; anything else → `backup_unverified`; a mismatched id/digest → `backup_mismatch`. Decrypt/verify step outcomes add the same dedicated blockers.
- **No silent overwrite / no partial restore.** A non-empty target before restore, `restore.overwroteExisting: true`, unexpected target files, a non-completed outcome, a missing or failed required step, a skipped step, an interrupted step, a target reported complete after an abort, or any content mismatch blocks. `promoted: true`/`promotedToOriginal: true` blocks.
- **Exclusions.** `sourceBefore.excluded` and `backup.excluded` carry `{externalProjects, binaries, tokens, deviceSecrets}` path lists (all four categories required by default). Every source exclusion must be covered by the backup receipt and must not appear (exact path or directory prefix) in restored files. The report exposes the excluded paths.
- **Recovery evidence and measurement.** The report carries the plan digest, source-before/after digests, restored digest, backup/archive binding, audit digest, data/file digests, restore attempt id/outcome and ordered step outcomes. Recovery time and data loss come **only** from `receipts` (below); when absent they are `{status:"unknown"}` with null numbers and, by default, block.

## 3. Public API

### 3.1 Exports

```js
import {
  RESTORE_DRILL_VERSION,                    // 1
  RESTORE_DRILL_PLAN_SCHEMA,                // 'shall.restoreDrill.plan.v1'
  RESTORE_DRILL_REPORT_SCHEMA,              // 'shall.restoreDrill.report.v1'
  RESTORE_DRILL_VERDICTS,                   // ['pass', 'blocked']
  RESTORE_DRILL_RUNTIME_COLLECTIONS,        // schedules, devices, approvals, inFlightWrites
  RESTORE_DRILL_RUNTIME_STATES,             // pending_reconciliation, revoked, dropped_replay
  RESTORE_DRILL_EXCLUSION_CATEGORIES,       // externalProjects, binaries, tokens, deviceSecrets
  RESTORE_DRILL_REQUIRED_STEPS,             // verify_archive, decrypt, check_schema, check_space, migrate, write, verify_restored
  RESTORE_DRILL_STEP_SUCCESS_OUTCOMES,      // ok, passed
  RESTORE_DRILL_ERROR_CODES,                // typed plan/error codes
  RESTORE_DRILL_ISSUES,                     // frozen map of every blocker code ('restoreDrill/*')
  RestoreDrillError,                        // Error with .code and optional .details
  canonicalJson,                            // sorted-key canonical JSON for digests
  createRestoreDrillPlan,                   // (input, { now | clock }) -> DeepFrozen plan
  evaluateRestoreRehearsal,                 // (input, { now | clock }) -> DeepFrozen report
  createRestoreDrill,                       // ({ clock | now }) -> { plan(input), evaluate(input) }
} from './packages/shall-product/src/restoreDrill.js';
```

Every result is deeply frozen. Inputs are never mutated. Functions never read the wall clock, randomness, filesystem or network; the only import is `node:crypto` (SHA-256).

### 3.2 Plan — `createRestoreDrillPlan(input, { now | clock })`

```js
const plan = createRestoreDrillPlan({
  planId: 'drill-r02-1',
  source: { profileId: 'profile-original', path: '/profiles/original' },
  target: { profileId: 'profile-rehearsal', path: '/profiles/rehearsal-empty', isolated: true },
  backup: { id: 'backup-1', archiveSha256: '<64-hex archive sha256>' },
  expectedSchema: {
    version: 3,
    supportedBackupVersions: [2, 3],       // default [version]; every entry <= version
    migrations: ['0001_init', '0002_schedules', '0003_audit'], // full expected chain
  },
  // optional, defaults shown:
  requireMeasuredRecovery: true,
  requireMeasuredDataLoss: true,
  maxRecoveryMs: null, maxDataLossRows: null, maxDataLossBytes: null,
  requiredExclusionCategories: ['externalProjects', 'binaries', 'tokens', 'deviceSecrets'],
}, { now: T0 });                             // T0 is a caller timestamp
```

The plan is frozen and carries `planDigest = sha256(canonicalJson(plan without planDigest))`. `createdAt` comes from the injected clock. Evaluation verifies the digest; a mutated plan throws `restoreDrill/plan_digest_mismatch`. Unsafe target planning throws `restoreDrill/target_matches_source`, `restoreDrill/target_not_isolated` or `restoreDrill/unsafe_path`. No clock → `restoreDrill/clock_required`; invalid clock → `restoreDrill/invalid_clock`.

### 3.3 Evidence input — `evaluateRestoreRehearsal(input, { now | clock })`

```js
const report = evaluateRestoreRehearsal({
  plan,
  // REQUIRED (W694-F2): verified goal-approval reconciliation evidence from
  // the restored DB. Omitting it blocks (goal_approval_reconciliation_missing);
  // a malformed fact blocks (goal_approval_reconciliation_invalid).
  goalApprovalReconciliation: {
    schema: 'shall.isolated-full-restore.goal-approval-reconciliation.v1',
    pendingOwnerReconciliation: false,
    pendingDecisions: 0,
    pendingGoals: [],   // [{ goalId, scopes }]
    restoreEpoch: 0,    // optional: highest goal_approvals.rowid at restore time (PRAGMA user_version)
  },
  sourceBefore: manifest,  // source profile before the rehearsal
  sourceAfter:  manifest,  // source profile after the rehearsal (must digest identically)
  targetBefore: {          // empty isolated target before the rehearsal
    profile: { profileId: 'profile-rehearsal', path: '/profiles/rehearsal-empty' },
    isolated: true, files: [], data: { tables: [] },
  },
  targetAfter: manifest,   // restored isolated target after the rehearsal
  backup: {
    id: 'backup-1', archiveSha256: '<same sha>', outcome: 'ok',
    excluded: { externalProjects: [...], binaries: [...], tokens: [...], deviceSecrets: [...] },
  },
  restore: {
    attemptId: 'attempt-1',
    outcome: 'completed',  // anything else blocks; 'reportedComplete:true' after an abort blocks
    target: { profileId: 'profile-rehearsal', path: '/profiles/rehearsal-empty' },
    steps: [ { name: 'verify_archive', outcome: 'ok' }, /* ...all seven required steps... */ ],
    space: { availableBytes: 5_000_000 },  // requiredBytes optional: derived from source bytes
    // promoted?: false, overwroteExisting?: false, reportedComplete?: false
  },
  receipts: {
    recovery: { startedAt: T0 + 1000, finishedAt: T0 + 5000 }, // measured => elapsed 4000 ms
    dataLoss: { rows: 0, bytes: 0 },
  },
}, { now: T1 });
```

Manifest shape (both the source and restored manifests, and `sourceAfter`):

```js
{
  profile: { profileId: '...', path: '/absolute/profile/path' },
  data: { tables: [ { name: 'settings', rows: [ { id: 'theme', sha256: '<64-hex>', bytes: 4 } ] } ] },
  schema: { version: 3, migrations: ['0001_init', '0002_schedules', '0003_audit'] },
  files: [ { path: 'settings/settings.json', sha256: '<64-hex>', bytes: 16,
             mode: 0o600, owner: 'owner', group: 'staff' } ],
  audit: [ { id: 'audit-1', sequence: 1, hash: '<hash>', prevHash: null } ],
  account: { accountId: 'acct-owner', consentEpoch: 4, revocationEpoch: 7,
             revoked: ['device-revoked-1'] },
  runtime: { schedules: [...], devices: [...], approvals: [...], inFlightWrites: [...] },
  excluded: { externalProjects: [...], binaries: [...], tokens: [...], deviceSecrets: [...] },
}
```

- File/exclusion paths are relative POSIX paths. Profile paths are absolute POSIX paths, non-root and without `..`.
- `data` rows and `files` require a 64-hex SHA-256 and non-negative integer `bytes`; all comparisons are exact.
- `audit` entries need unique ids, non-negative safe-integer sequences in strictly increasing order, and non-empty hashes. If `prevHash` is supplied it must link to the previous entry's hash. Audit source before/after must be self-consistent too.
- `restore.steps` are the ordered receipt for `verify_archive, decrypt, check_schema, check_space, migrate, write, verify_restored`. Missing/duplicate/skipped/failed/interrupted steps block. `wrong_key`/`auth_failed`, `corrupt`/`integrity_failed`/`checksum_failed`, `blocked`, `interrupted`, `skipped`, `failed` and `ok`/`passed` are recognized.
- `backup.outcome`: `ok`; other recognized aliases as above.
- **`goalApprovalReconciliation` is REQUIRED evidence (W694-F2).** It is the sealed
  `shall.isolated-full-restore.goal-approval-reconciliation.v1` fact derived from the actual
  restored DB: `{ schema, pendingOwnerReconciliation: boolean, pendingDecisions: number,
  pendingGoals: [{ goalId, scopes }], restoreEpoch?: number }`. `restoreEpoch` is the approval
  watermark the restore hardening pass persisted in `PRAGMA user_version` (the highest
  `goal_approvals.rowid` at restore time): `GoalService` accepts only approvals with a later
  rowid, so pre-restore approved decisions no longer satisfy a gate and a fresh explicit owner
  approval is required. When present, `restoreEpoch` must be a non-negative safe integer; a
  malformed value (including negative) is invalid evidence and blocks.
  `pendingOwnerReconciliation` is true when the latest
  `approved` decision for any `(goal_id, current revision content_hash, scope)` is still
  present for ANY goal state (draft, paused, archived, deleted, completed, cancelled — GoalService
  `activate()`, `archive()` and `restore()` transitions can reach an approval-gated action).
  Missing/null evidence adds `goal_approval_reconciliation_missing`; wrong schema or malformed
  shape adds `goal_approval_reconciliation_invalid`; a pending fact (flag true, non-zero
  `pendingDecisions`, or non-empty `pendingGoals`) adds
  `goal_approvals_pending_owner_reconciliation` with details `{ pendingDecisions, pendingGoalIds }`.
  The service adapter only forwards the fact after the runtime manifest's sealed value verifies
  against the authoritative target re-derivation; otherwise it is omitted and the missing blocker
  applies.

### 3.4 Report shape

```js
{
  schema: 'shall.restoreDrill.report.v1', version: 1,
  planId, planDigest, checkedAt, checkedAtIso,
  verdict: 'pass' | 'blocked', ok: boolean,
  blockers: [ { code: 'restoreDrill/<issue>', message, details? } ],
  checks: {
    isolation: { ok, isolated, targetWasEmpty, originalUnchanged, promoted,
                 sourceBeforeDigest, sourceAfterDigest, targetAfterDigest,
                 targetBeforeProfile, targetAfterProfile },
    backup:    { ok, verified, outcome, id, archiveSha256, idMatches, archiveMatches },
    restore:   { ok, attemptId, outcome, steps, missingSteps, allRequiredStepsOk },
    space:     { ok, status: 'sufficient'|'insufficient'|'unknown',
                 availableBytes, requiredBytes, headroomBytes, sourceTotalBytes },
    schema:    { ok, expectedVersion, supportedBackupVersions, sourceVersion, restoredVersion,
                 expectedMigrations, sourceMigrations, restoredMigrations, downgrade, diff },
    data:      { ok, summary, tables, digests, diff },
    files:     { ok, counts, bytes, digests, diff },
    audit:     { ok, counts, digests, firstSequence, lastSequence, chainVerified, diff },
    security:  { ok, accountId, source, restored, consentEpochDelta, revocationEpochDelta, diff },
    runtime:   { ok, allInactive, counts, violations },
    goalApprovals: { ok, evaluated, pendingOwnerReconciliation, pendingDecisions, pendingGoalIds, restoreEpoch },
    exclusions:{ ok, categories, counts, backupCovered, restoredAny },
    measured:  { ok, recoveryTime, dataLoss },
  },
  diff: { identical, data, files, schema, audit, security, runtime },
  excluded: { externalProjects: [...], binaries: [...], tokens: [...], deviceSecrets: [...] },
  recoveryEvidence: { planDigest, sourceBeforeDigest, sourceAfterDigest, targetAfterDigest,
    backupArchiveSha256, backupOutcome, backupVerified, restoreAttemptId, restoreOutcome,
    restoreSteps, auditDigest, dataDigests, fileDigests,
    measuredEvidence: { recoveryTime, dataLoss } },
  recoveryTime: { status, elapsedMs, startedAt, finishedAt, startedAtIso, finishedAtIso,
                  source, maxMs, withinLimit },
  dataLoss: { status, rows, bytes, source, maxRows, maxBytes, withinLimits },
}
```

`verdict === 'pass'` iff `blockers.length === 0`. A report is data, not a claim that a real restore happened: the host must produce the evidence honestly. `diff.identical` means the content compares (data, files, schema, audit, security, runtime and goalApprovals checks) are all `ok`; runtime is expected to differ from the source because restored records are sealed inactive.

### 3.5 Recovery time and data loss — measured or unknown only

- `receipts.recovery.startedAt` and `finishedAt` may be epoch milliseconds, ISO-8601 strings or Date instances. `elapsedMs = finishedAt - startedAt` (non-negative). The evaluation clock (`checkedAt`) is **never** used for recovery duration. Invalid/missing endpoints → `recovery_time_invalid`; an inverted interval (`finishedAt < startedAt`) → invalid and unknown.
- Only when supplied does the report return `status: 'measured'` with numeric `elapsedMs` and `source: 'caller_receipt'`. Otherwise `status: 'unknown'`, `elapsedMs: null`, `startedAt/finishedAt/startedAtIso/finishedAtIso: null`, `source: null`, `withinLimit: null`. With the default `requireMeasuredRecovery: true` the absence adds `recovery_time_unknown`; with `false` it is reported unknown without blocking.
- `receipts.dataLoss` requires both non-negative integer `rows` and `bytes`; only then is it `status: 'measured'` with `source: 'caller_receipt'`. Otherwise it stays unknown with `rows: null, bytes: null` and is `data_loss_invalid` and/or `data_loss_unknown`.
- Optional plan limits (`maxRecoveryMs`, `maxDataLossRows`, `maxDataLossBytes`) add `recovery_time_exceeded` / `data_loss_exceeded` and set `withinLimit` / `withinLimits` false. A measured receipt smaller than the observed source-vs-restored missing rows/bytes adds `data_loss_understated`.
- No number is ever filled from the clock, from the plan or from defaults. A caller may report a non-zero data loss (for example, edits after the backup); it is reported as measured, not silently treated as zero.

### 3.6 Blocker codes

`RESTORE_DRILL_ISSUES` exports the complete frozen map; codes are `restoreDrill/<suffix>`. Families:

| Area | Examples |
|---|---|
| Plan/target/original | `target_not_isolated`, `target_matches_source`, `target_not_empty`, `silent_overwrite`, `target_promoted`, `original_changed`, `original_unchanged_unknown`, `source_profile_mismatch` |
| Backup | `backup_unverified`, `backup_wrong_key`, `backup_corrupt`, `backup_mismatch` |
| Restore | `restore_incomplete`, `restore_step_missing`, `restore_step_failed`, `restore_step_skipped`, `restore_step_interrupted`, `partial_reported_complete` |
| Space/schema | `space_unknown`, `insufficient_space`, `schema_incompatible`, `schema_downgrade`, `migration_missing`, `migration_unexpected`, `migration_order_mismatch`, `migration_path_incompatible`, `migration_interrupted` |
| Data/files/audit | `data_row_missing`, `data_row_hash_mismatch`, `data_row_size_mismatch`, `file_mode_mismatch`, `file_owner_mismatch`, `file_hash_mismatch`, `audit_missing`, `audit_sequence_mismatch`, `audit_hash_mismatch`, `audit_chain_broken` |
| Security/runtime | `account_mismatch`, `consent_epoch_regressed`, `revocation_epoch_regressed`, `revocation_lost`, `runtime_active`, `schedule_enabled`, `device_trusted`, `approval_effective`, `approval_valid`, `inflight_replayable` |
| Exclusions/receipts | `excluded_not_covered`, `excluded_content_restored`, `recovery_time_unknown`, `recovery_time_invalid`, `recovery_time_exceeded`, `data_loss_unknown`, `data_loss_invalid`, `data_loss_exceeded`, `data_loss_understated` |
| Goal approvals (W694-F2) | `goal_approval_reconciliation_missing`, `goal_approval_reconciliation_invalid`, `goal_approvals_pending_owner_reconciliation` |

## 4. Verification

| Check | Result |
|---|---|
| `npm test --workspace @shall/shall-product` | **1053 pass / 0 fail** (includes this file's **42 pass / 0 fail**, no skips) |
| `node --test test/restoreDrill.test.js` (package cwd) | **42 pass / 0 fail** |
| repository-wide `npm test` | exit 0 · **26 workspaces, 3053 tests, 3005 pass, 0 fail, 48 skipped (opt-in), 0 cancelled** |
| `npm run secret-scan` | passed: **1480 tracked/untracked text files, 0 findings** (current tree only) |
| scoped `git show --stat` | only the three new files in §1 |

> **W694-F2 follow-up:** `goalApprovalReconciliation` is now required evidence (see §3.3/§3.6);
> 2 tests were added for omission/invalid/pending/clean facts, so the current file has **44 tests**
> (`node --test test/restoreDrill.test.js` → 44 pass). The historical numbers above record the
> original slice.

Required controls covered by the 42 tests: identical restores pass; missing row, changed hash/bytes, changed permission/owner/group, missing/extra file, audit id/sequence/hash/order/chain mismatch fail; wrong key and corrupt backup fail; backup binding mismatch fails; incompatible schema and downgrade block; migration missing/unexpected/reordered/interrupted block; restored schedule/device active, approval effective/valid or missing reapproval, and in-flight replayable block; non-empty target, overwrite, promotion, changed original and unsafe plan targets block; an abandoned partial target stays isolated with original unchanged and is blocked; measured time/data loss are exact, absent receipts are unknown/null and block by default; limits and understatement block; plan digest tamper and missing clock throw.

## 5. Limits and explicit non-goals

- **No real restore.** No filesystem read/write, no decrypt/verify, no database, no migration, no HTTP/UI/scheduler/persistence wiring. It evaluates the caller's manifests and receipts.
- **Evidence is trusted input.** The evaluator verifies internal consistency and digests it computes (plan digest, manifest/file/audit digests) but cannot authenticate a receipt, prove a real target existed, or detect a fabricated manifest. A host/drill harness must capture the receipts honestly. This is not an independent verifier of a live system.
- **Not wired to `encryptedBackup.js`.** There is no import or automatic conversion of `createEncryptedBackup`/`previewRestore` output. A future integration must map backup manifest/runtime/security shapes to this evidence contract. No `index.js` re-export and no package dependency change.
- **Byte comparison is via caller-computed SHA-256 + byte counts**, per data row and file; raw bytes are not passed through this core.
- **Isolation is evidence-based.** The plan forbids same/containing paths and profile ids; the evaluator checks the supplied `isolated` flags and profile identities and proves `sourceBefore === sourceAfter`. It does not OS-sandbox a host or prove the host honoured it.
- **No real candidate claim.** A pass from this module is only a signal that the supplied rehearsal evidence is consistent. R02 still needs the integrated candidate, actual clean-profile drill, installed-build evidence and independent verification.
- **Scope of evidence model.** Data is tables → rows (`id, sha256, bytes`); files are regular-relative paths; audit entries are id/sequence/hash; only the four named runtime collections and the four exclusion categories are modelled. It does not inspect secret patterns, arbitrary external projects, OS metadata, symlinks, SQLite internals or live DB pages.
- **Clock.** `checkedAt` is the only use of the injected clock; recovery timing is strictly receipt-based. No `Date.now`, `Math.random`, filesystem or network use exists in the module (enforced by a test).
- **No policy overrides.** There is no flag to ignore missing evidence, force a pass, allow a downgrade, overwrite a non-empty target, promote a target, re-activate runtime records, or make an unknown measurement pass required checks.

## 6. Lead integration checklist

1. Re-export from the chosen product API (or import directly) after review; add the pure module to the integrating candidate.
2. Build a drill harness (outside this slice) that captures real pre/post source and target manifests, backup verification outcome, ordered restore steps, space observation and caller timing/data-loss receipts.
3. Run the rehearsal on a **disposable empty isolated profile**; never on the owner's original profile or real Kiorly data (synthetic fixtures only).
4. Feed the evidence here; require `verdict: 'pass'` plus zero blockers before recording a recovery-qualification row. Preserve the report as evidence with candidate/build provenance.
5. Rerun affected suites on the exact integrated candidate; R02/R07 remain pending until then.
