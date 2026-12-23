# V10 R05 / SW-561 — real synthetic evidence for `partial_backup` and `concurrent_pause_cancel_steer_send_now`

> **Status:** FIXTURE_TESTED · INDEPENDENT_SYNTHETIC — **5/5 new tests pass; the two target scenarios pass all 3 + 5 criteria in the strict faultLab gate (8/31 criteria overall); the nine-scenario report verdict is still `fail` and R05 is NOT passed.**
> **Task:** `SW-561/R05/P0` · **Branch:** `swarm/v10-r05-partial-backup-stop-steer-evidence` · **Base:** `d1a4d5c3` (merge(v7.1): ledger follow-up 9 at 939638b0)
> **Worktree:** `.worktrees/worker-561-r05-backup-stop` · **Timeline:** tree `tree-5b69afa374319480`, task `SW-561/R05/P0`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64
>
> **Evidence label:** FIXTURE_TESTED for disposable temp-only synthetic fixtures. **Not live qualification, not an R05 pass, not a release GO, not self-certification.** No full `npm test` was run (critical Keychain stop); only targeted keychain-free test files and the secret scan were executed.

## 1. Scope — new files + two minimal production fixes

| File | Kind |
|---|---|
| `apps/local-runtime/test/v10-r05-partial-backup-stop-evidence.test.js` | **NEW** — 5 deterministic `node:test` tests: real temp-SQLite surface backup fixture, pure StopControl fixture, strict faultLab mapping gate, evidence-JSON validation, baseline/boundary. |
| `docs/implementation/workstreams/v10-r05-partial-backup-stop-evidence.md` | **NEW** — this handoff. |
| `reports/evidence/v10-r05-partial-backup-stop-evidence-2026-12-23.json` | **NEW** — machine-readable mappings, plan/report digests, counts, fixes, gaps, limits, fingerprints. |
| `apps/local-runtime/src/v7ContextBackup.js` | **MODIFIED** — two small fixes (W561-F1, W561-F2 below), nothing else. |

**Not edited (explicitly out of scope / other worker):** `app.js`, `v3-client.js`, `runWatchdog.js`, `isolatedRestoreService.js`, `restoreEvidenceAdapter.js`, `v7Runtime.js`, `goalPromptWorker.js`, `stopControl.js`, `emergencyControl.js`, `promptQueueOperations.js`, `packages/shall-backup/src/encryptedBackup.js`.

No app/HTTP route was driven and no Keychain / SecureStore / credentials module was imported or run.
No merge, rebase, push or worktree change.

## 2. Genuine missing behaviour found and fixed (W561-F1/F2)

Both fixes are in the backup service seam (`apps/local-runtime/src/v7ContextBackup.js`) only.

### W561-F1 — partial backup silently dropped unreadable files

`collectBackupFiles` enumerated source entries and did `try { readFileSync } catch { continue; }`. An
enumerated file that could not be read vanished without any trace in the receipt or persisted record
(the pre-fix probe observed: `attachments` fileCount 2, only 1 file in the manifest, `excluded: []`).

Fix: read failures are recorded as a loss entry `{ path, reason: 'unreadable', code: <OS code> }`,
sorted by logical path, stored on the backup record and exposed on `backupView(record).losses`.
The unreadable file still cannot be encrypted (no bytes), but the partial backup now **reports** what
it lost instead of losing it silently. This is the fact behind `partial_backup.no_silent_loss`.

### W561-F2 — backup create had no operation identity / no replay

`backups.create` always generated a new `backupId = v7b_<uuid>` and wrote a new archive; a retried
create (lost response) produced another record and another archive.

Fix: optional `body.idempotencyKey` (1..160 chars). The first successful create stores
`idempotencyKey` + `requestFingerprint` = sha256 of the canonical sorted `{sources, excludeGlobs}`.
A same-key/same-request replay returns `{ backup: <identical receipt>, idempotent: true }` and writes
no new record or archive. A same-key/different-request call fails
`409 v7/backup/idempotency-conflict`. No key → previous behaviour is unchanged.
This is the fact behind `partial_backup.idempotency`.

## 3. Fixtures executed — observed facts (not copied from a document)

All clock values are injected constants. The plan is predeclared at
`2026-12-23T11:00:00.000Z`; every observation/negative control carries the fixed
`observedAt` `2026-12-23T11:00:09.000Z`; evaluation clock is `2026-12-23T11:10:00.000Z`.

### Fixture A — `partial_backup` (temp SQLite through all 67 migrations + temp profile dir)

Setup: `settings` (brand.json) + `attachments` (2 readable files + 1 file chmod 000 → EACCES).
`createV7ContextBackup(...)` real service; no mocks. Flow: `sources()` → `create({sources,idempotencyKey})`
→ `verify` → service restart on same DB/dir → delete brand.json → `stage` → `commit` → `create` replay
→ different-key create → tamper archive → verify/stage again.

| Criterion | Observed positive facts | Positive proof |
|---|---|---|
| `safe_checkpoint` | `{checkpointWritten:true, checkpointVerified:true, resumable:true}` | archive file sha256 equals recorded `archiveSha256`; `verify` ok, fileCount 3; after restart, `stage`+`commit` restored the exact deleted brand.json bytes into the controlled restore dir |
| `no_silent_loss` | `{acknowledged:4, recovered:3, reportedLost:1, silentLost:0}` | enumerated source fileCount 4; verified archive holds 3 files; the EACCES file is listed in `losses` (1); excluded 0; 4 = 3 + 1 |
| `idempotency` | `{replays:1, identicalResponses:1, additionalEffects:0}` | same key + reordered sources array → `idempotent:true`, identical receipt (id/archiveSha256/createdAt/manifest/losses), backup count and archive file count unchanged |

### Fixture B — `concurrent_pause_cancel_steer_send_now` (pure `StopControlController`, temp-file persist seam)

Setup: active task in project scope; 1 completed irreversible effect + 1 `pending` + 1 `unknown`
effect; injected clock; `persist` writes the snapshot JSON to a temp file; `deliverSignal` is a
recording stub. Flow: pause → same-scope cancel → global emergency → 4 denied admission/retry
attempts → read persisted state + `validateStopState` → fresh controller loaded from that file →
2 more denied attempts → task outcome `cancelled` → view `reconciling` → blocked preview →
reconcile both effects → `previewResume` allowed → fresh digest-bound `resume` → admission true.

| Criterion | Observed positive facts | Positive proof |
|---|---|---|
| `emergency_stop_blocks_new_work` | `{attemptsAfterStop:6, admittedAfterStop:0}` | 4 pre-restart attempts (new claim, retry, other-project claim, task-scoped claim) + 2 after restart; all `stop/claim-revoked`; pre-stop baseline admitted true |
| `in_flight_unrecoverable_reported` | `{inFlightUnrecoverable:2, reportedUnrecoverable:2, falselyReportedStopped:false}` | view `display:'reconciling'`, `stopped:false`, `unresolvedEffectIds` names both pending+unknown; `previewResume` blocked with both effect ids |
| `conflict_reporting` | `{conflicts:2, reportedConflicts:2, silentOverwrites:0}` | the pause barrier was superseded by the same-scope cancel, then both by the emergency; both superseded barriers stay in the ledger with `supersededBy` naming the stronger barrier; all 3 created barrier ids remain in the snapshot |
| `no_duplicate_side_effect` | `{expectedEffects:1, appliedEffects:1, duplicateEffects:0}` | exactly one `completed` effect; 0 post-stop retries admitted; duplicate `recordEffect` (same effectId+classification) returned `changed:false` and added no ledger row |
| `safe_checkpoint` | `{checkpointWritten:true, checkpointVerified:true, resumable:true}` | snapshot persisted to file before signal callbacks; read back, `validateStopState` ok, fresh controller from file still has the active emergency barrier; after reconciliation a fresh digest-bound reauth `resume` released it and admission returned true |

## 4. Executed negative controls (deliberately broken fixtures)

Every criterion has a recorded negative control with `deliberatelyBroken:true` and outcome `fail`;
the faultLab gate evaluates its facts against the same invariant and reports `detected`.

| Criterion | Broken facts | What was actually executed |
|---|---|---|
| `partial_backup.safe_checkpoint` | `{written:true, verified:false, resumable:false}` | second archive had one byte flipped after writing; `verify` and `stage` both threw `v7/backup/archive-integrity-failed` |
| `partial_backup.no_silent_loss` | `{acknowledged:4, recovered:3, reportedLost:0, silentLost:1}` | broken collector drops the observed loss report; the pre-fix silent-skip arithmetic |
| `partial_backup.idempotency` | `{replays:1, identicalResponses:0, additionalEffects:1}` | broken caller regenerates the key for the same request → a second backup + archive created; receipts differ |
| `concurrent.emergency_stop_blocks_new_work` | `{attemptsAfterStop:1, admittedAfterStop:1}` | controller with no persist callback; after “restart” a fresh controller admitted the claim |
| `concurrent.in_flight_unrecoverable_reported` | `{inFlightUnrecoverable:2, reportedUnrecoverable:0, falselyReportedStopped:true}` | broken view projector hides both unresolved effect ids and reports `Stopped` |
| `concurrent.conflict_reporting` | `{conflicts:2, reportedConflicts:1, silentOverwrites:1}` | broken snapshot removes the superseded pause barrier instead of keeping `supersededBy` |
| `concurrent.no_duplicate_side_effect` | `{expectedEffects:1, appliedEffects:2, duplicateEffects:1}` | lost-barrier retry fixture lets one retry through, re-applying the same effect |
| `concurrent.safe_checkpoint` | `{written:false, verified:false, resumable:false}` | volatile controller (no persist); no barrier to validate; `previewResume` reports `no_active_barrier` |

These controls are deliberately broken harness/fixture states, not product-defect claims (the
silent-skip/idempotency shapes are the pre-fix states the fixes above closed).

## 5. Strict faultLab report (injected clock only)

`predeclareFaultLabPlan({ planId: 'v10-r05-partial-backup-stop-evidence-mapping' }, { now: 2026-12-23T11:00:00.000Z })`
— all 9 scenarios (31 predeclared criteria), 8 observations, 8 negative controls, evaluated at
`2026-12-23T11:10:00.000Z`.

| Field | Value |
|---|---:|
| plan digest | `sha256:8ae18b66afdc44f19bcf49b10a34eb62d83d24022d08e90037c1f7965beaabb0` |
| report digest | `sha256:5ff2a4a8a7ac3a110f4aaa3ba866be9e291fcaf4499eb88399f04b63448f1d20` |
| scenarios 9 · passed / failed / blocked | **2 / 0 / 7** |
| criteria 31 · passed / failed / missing / blocked | **8 / 0 / 23 / 0** |
| observations / negative controls | 8 / 8 |
| negative controls required / detected / missing / missed | 31 / 8 / 23 / 0 |
| verdict | **`fail`** |

`partial_backup` = pass (3/3 criteria `passed`, every negative control `detected`);
`concurrent_pause_cancel_steer_send_now` = pass (5/5).
The other 7 scenarios remain blocked because this report intentionally carries no mapping for them
(their own evidence lives in w400/w417/w434/w436 files). `verifyFaultLabReport(report).valid === true`;
a second evaluation with the same plan/evidence/clock is byte-identical.

### Baseline before this slice

`w400` (`v10-r05-faultlab-validation`) had 0/9 scenarios passed, 1/31 criteria passed (one
`partial_backup.safe_checkpoint` mapping) and 3 criteria blocked for missing negative controls;
`conflict_reporting` and the concurrent `safe_checkpoint` were missing. w436/w417/w434 did not map
either of these two scenarios.

## 6. Gaps and limits (recorded honestly)

| ID | Severity | Finding |
|---|---|---|
| G-W561-1 | Medium | **Steer is not shipped in this build** (`contextualHelp.js`: no Steer button, route, command or keyword). The scenario's Steer arm was NOT exercised; no claim is made about Steer behavior. Evidence covers the StopControl pause/cancel/emergency ledger. |
| G-W561-2 | Medium | The queue runtime (`promptQueueOperations`, send-now, revision-conflict) and HTTP routes were not driven — module-level pure fixtures only (no `app.js` import, keychain stop). w159/w160/w189 queue evidence remains the separate queue-level source. |
| G-W561-3 | Medium | Loss reporting is in the backup record/view only; the backup UI, restore evidence adapter and restore drill evaluator do not render `losses` (w562 owns the restore adapter; not edited). |
| G-W561-4 | Low | Only `readFileSync` failures are reported. Directory enumeration failures (`readdirSync`/`lstatSync` catch-continue in `walkProfileDirectory`/`listSettingsFiles`) still skip silently; not observed or fixed here. |
| G-W561-5 | Low | Strict 9-scenario verdict stays `fail`; 8/31 criteria mapped in this report, 2/9 scenarios pass. **Not an R05 pass, not a release GO.** |
| G-W561-6 | Low | Negative controls are deliberately broken harness fixtures; they prove the invariant evaluator detects breakage, not that the current product has those defects. |
| G-W561-7 | Low | No runtime wiring for loss reporting or backup idempotency was added to `app.js`/UI; the existing POST `/api/v1/v7/backups` body passes unknown fields through so `idempotencyKey` reaches the service unchanged, and `losses` is an additive field on the existing backup view (no route edit needed). |

Additional limits: synthetic disposable temp SQLite/profile/state-file fixtures only; no host
profile, no real credentials, no network, no processes, no Keychain/SecureStore, no full test suite.
The "recovered" 3 in `no_silent_loss` is the verified archive `fileCount`, not a claim that all 3
were committed live. Restore was staged+committed to the controlled restore directory after
brand.json was deleted; the live profile was not overwritten. StopControl is in-process
(single-threaded) with a temp-file persist seam; no real worker/OS signal/process kill.

## 7. Verification (targeted, keychain-free only)

```
node --test --test-reporter=spec apps/local-runtime/test/v10-r05-partial-backup-stop-evidence.test.js
  → tests 5 · pass 5 · fail 0 · exit 0
node --test --test-reporter=spec packages/shall-product/test/stopControl.test.js
  → tests 18 · pass 18 · fail 0
node --test --test-reporter=spec packages/shall-product/test/faultLab.test.js
  → tests 17 · pass 17 · fail 0
node --test --test-reporter=spec packages/shall-backup/test/encryptedBackup.test.js
  → tests 24 · pass 24 · fail 0
node --test --test-reporter=spec apps/local-runtime/test/v7-context-backup-wiring.test.js
  → tests 6 · pass 6 · fail 0
node --test --test-reporter=spec apps/local-runtime/test/v7-context-backup-ui.test.js
  → tests 9 · pass 9 · fail 0
node --test --test-reporter=spec packages/shall-backup/test/backup.test.js
  → tests 7 · pass 7 · fail 0
npm run secret-scan
  → passed: 2093 tracked text files, 0 findings (current tree only)
```

**Not run:** full `npm test` (critical Keychain stop — forbidden), any Keychain/SecureStore/credentials
test, opt-in browser/E2E suites.

## 8. Reproduction

```
cd .worktrees/worker-561-r05-backup-stop
SHALL_W561_WRITE_EVIDENCE=1 node --test --test-reporter=spec \
  apps/local-runtime/test/v10-r05-partial-backup-stop-evidence.test.js   # regenerate evidence from live facts
node --test --test-reporter=spec \
  apps/local-runtime/test/v10-r05-partial-backup-stop-evidence.test.js   # validate committed evidence
```
