# V10 R05 / SW-570 — strict unified nine-scenario faultLab plan+report

> **Status:** INDEPENDENT_REFERENCE_VALIDATED · FIXTURE_TESTED — **strict unified faultLab verdict `pass`: 9/9 scenarios, 31/31 criteria, 0 failed / 0 missing / 0 blocked, 0 blockers; all 31 negative controls detected.** Evidence-level only — **not a release GO, not live qualification, not self-certification.**
> **Task:** `SW-570/R05/P0` · **Branch:** `swarm/v10-r05-strict-nine-scenario-report` · **Base:** `55001ff5`
> **Worktree:** `.worktrees/worker-570-r05-strict-report` · **Timeline:** tree `tree-5b69afa374319480`, task `SW-570/R05/P0`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64
>
> **Evidence label:** INDEPENDENT_REFERENCE_VALIDATED · FIXTURE_TESTED. This is an
> independent validation/report slice: no product source was edited, no historical
> evidence file was modified, and no full `npm test` was run (critical Keychain stop).
>
> **SW-601/R05 — current-validation pin refresh at 3aa3f402 (snapshot amendment, no fact/digest change).**
> Later legitimate merges changed `promptQueueOperations.js` (64723→66598 bytes)
> and this test/doc after the W570 pins; the evidence JSON's 22 referenced and
> 5 source-evidence fingerprints were recomputed, `historicalReportsUnchanged`
> carries the refreshed w417/w436 SHA-256 (same plan/report digests, counts and
> fail verdicts), and `provenanceRefreshW601` records the refresh. The sealed
> plan/report digests (`sha256:488b5374...` / `sha256:f765243e...`) and the
> 9/9 scenarios, 31/31 criteria, 0 blocked strict report are unchanged. The
> W570 limits remain the W570 base-time snapshot: at 3aa3f402 SW-568 has wired
> `watchdogRecovery` and SW-583 has shipped the Steer UI, so the
> "in progress / not shipped / not wired" sentences are history, not current
> (W573-F2, amended by SW-601). See
> `docs/implementation/workstreams/v7-current-validation-pins-batch-3aa3f402.md`.

## 1. Scope — exactly three NEW files, zero source edits

| File | Kind |
|---|---|
| `apps/local-runtime/test/v10-r05-strict-nine-scenario-validation.test.js` | **NEW** — 8 focused `node:test` tests composing and validating the strict unified report. |
| `docs/implementation/workstreams/v10-r05-strict-nine-scenario-report.md` | **NEW** — this handoff. |
| `reports/evidence/v10-r05-strict-nine-scenario-validation-2026-12-23.json` | **NEW** — the unified sealed plan + full strict report + all 31 mappings, pins and limits. |

**Not edited:** any `src/` file, `app.js`, `v3-client.js`, `runWatchdog.js`,
`watchdogRecovery.js`, `v7ContextBackup.js`, `faultLab.js`, and all four historical
evidence files (`w417`, `w436`, `w560`, `w561`) or their tests/docs. No merge,
rebase, push or worktree change. Keychain/SecureStore/credentials code was not
imported or executed. No full-suite `npm test` was run.

## 2. What changed versus the historical partial reports

The historical reports all predeclared the same sealed catalog (9 scenarios,
31 critical criteria) but only their own slices were mapped:

| Report | Task | Scenarios | Criteria | Missing | Neg. controls detected | Verdict |
|---|---|---:|---:|---:|---:|---|
| `v10-r05-additional-fault-evidence` | SW-417 | 1/9 | 8/31 | 23 | 8 | fail |
| `v10-r05-remaining-fault-scenarios` | SW-436 | 3/9 | 11/31 | 20 | 11 | fail |
| `v10-r05-watchdog-stall-exhaustion-evidence` composite | SW-560 | 7/9 | 23/31 | 8 | 23 | fail |
| `v10-r05-partial-backup-stop-evidence` | SW-561 | 2/9 | 8/31 | 23 | 8 | fail |
| **NEW unified report (this task)** | **SW-570** | **9/9** | **31/31** | **0** | **31** | **pass** |

The four historical reports are byte-unchanged (file SHA-256, plan digest and report
digest are pinned in the new test; the historical verdicts stay `fail`).

## 3. Composition — one observation + one detected negative control per criterion

The unified dataset is the disjoint union of the latest mapping of every
(scenario, criterion) pair:

| Source evidence | Task | Mappings retained | Detail |
|---|---|---:|---|
| `reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json` | SW-436 | 11 | all: `process_loss_during_write` 4, `network_interruption` 4, `disk_pressure` 3 |
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` | SW-417 | 3 | `duplicate_events` 3 only |
| `reports/evidence/v10-r05-watchdog-stall-exhaustion-evidence-2026-12-23.json` | SW-560 | 9 | `worker_timeout` 3, `stalled_tool` 3, `model_exhaustion` 3 |
| `reports/evidence/v10-r05-partial-backup-stop-evidence-2026-12-23.json` | SW-561 | 8 | `partial_backup` 3, `concurrent_pause_cancel_steer_send_now` 5 |
| **Total** | | **31** | **31 unique pairs = 31 catalog criteria; no duplicate pair** |

### 3.1 Supersession — no conflicting facts inside the unified report

Five older w417 mappings overlap w560 pairs and are **excluded** from the unified
dataset (their historical file and report are unchanged). The unified report uses
the newer w560 fixture for every one of them:

| Pair | old w417 fixture → w560 fixture |
|---|---|
| `worker_timeout/no_duplicate_side_effect` | `w417-worker-timeout-uncertain-side-effect` → `w560-worker-timeout-fenced-receipt-single-effect` |
| `stalled_tool/bounded_retry_backoff` | `w417-stalled-tool-backoff` → `w560-stalled-tool-no-progress-retry` |
| `stalled_tool/no_duplicate_side_effect` | `w417-stalled-tool-inflight-effect` → `w560-stalled-tool-fenced-receipt-single-effect` |
| `model_exhaustion/no_silent_loss` | `w417-model-exhaustion-quota-stub` → `w560-model-exhaustion-checkpoint-recovered-after-capacity-return` |
| `model_exhaustion/idempotency` | `w417-model-exhaustion-quota-stub` → `w560-model-exhaustion-durable-receipt-replay` |

Four of the five facts pairs are identical. The one difference is
`model_exhaustion/no_silent_loss`: w417 observed `{acknowledged:1, recovered:0,
reportedLost:1, silentLost:0}` (the acknowledged work is reported lost honestly),
while w560 observed `{acknowledged:1, recovered:1, reportedLost:0, silentLost:0}` (a
checkpointed turn is recovered after capacity returns). These are two different
executed fixture conditions, both satisfying the invariant — not two contradictory
measurements of the same run. The unified report uses w560's newer fixture only;
there is exactly one observation and one negative control per pair.

`w425` (quota retry policy fix) and `w434` (its independent validation, 13 tests)
contributed no mapping to the 31; their evidence stays as supporting lineage for
the watchdog quota/retry behaviour used by the w560 fixtures.

## 4. Unified sealed plan and strict report

- Plan: `predeclareFaultLabPlan({ planId: 'v10-r05-strict-nine-scenario-unified-mapping' }, { now: 2026-12-23T09:00:00.000Z })`.
  The plan reuses the identical sealed 9-scenario / 31-critical-criterion catalog.
  Its `predeclaredAt` is the original predeclaration clock of the earliest source
  plans (w417/w436) so that **no observation timestamp needed to be rewritten**:
  retained observations keep their original `observedAt` (w417/w436
  `10:00:09Z`, w560 `10:45:09Z`, w561 `11:00:09Z`).
- Evaluation/recorded clock: injected fixed `2026-12-23T11:16:00.000Z` for every
  `recordedAt` and `evaluatedAt`; no wall-clock read.

| Field | Value |
|---|---:|
| plan digest | `sha256:488b5374281227de6ca79b07d7ed779b2db8b9002900dec83e53c3ecd4fadfaa` |
| report digest | `sha256:f765243ed9d19745439edb8910ea76db0defc83520d74ef578f151d6c0d40a86` |
| scenarios 9 · passed / failed / blocked | **9 / 0 / 0** |
| criteria 31 · passed / failed / missing / blocked | **31 / 0 / 0 / 0** |
| critical criteria / observations / negative controls | 31 / 31 / 31 |
| negative controls required / detected / missing / missed | **31 / 31 / 0 / 0** |
| blockers / retest paths | **0 / 0** |
| verdict | **`pass`** |
| `verifyFaultLabReport(report).valid` | **`true`** |

All nine scenarios report `status: "pass"` with all criteria `status: "passed"`:

| Scenario | Criteria | Status |
|---|---:|---|
| `process_loss_during_write` | 4 | pass |
| `network_interruption` | 4 | pass |
| `disk_pressure` | 3 | pass |
| `worker_timeout` | 3 | pass |
| `model_exhaustion` | 3 | pass |
| `duplicate_events` | 3 | pass |
| `stalled_tool` | 3 | pass |
| `partial_backup` | 3 | pass |
| `concurrent_pause_cancel_steer_send_now` | 5 | pass |

## 5. Mapped criteria (31/31) — executed positive facts and detected controls

Each row also has a deliberately broken negative control whose facts fail the same
invariant (`evaluateInvariant(...).ok === false`), and whose recorded outcome is
`fail`, so faultLab marks it `detected`. All 31 `evidenceRef`s carry a
`repo:<test>#<anchor>` positive/negative anchor that resolves in the executed source
test file.

| # | Scenario / criterion | Source | Positive facts |
|---:|---|---|---|
| 1 | `process_loss_during_write/safe_checkpoint` | w436 | `{checkpointWritten:true, checkpointVerified:true, resumable:true}` |
| 2 | `process_loss_during_write/no_silent_loss` | w436 | `{acknowledged:1, recovered:1, reportedLost:0, silentLost:0}` |
| 3 | `process_loss_during_write/idempotency` | w436 | `{replays:1, identicalResponses:1, additionalEffects:0}` |
| 4 | `process_loss_during_write/no_duplicate_side_effect` | w436 | `{expectedEffects:1, appliedEffects:1, duplicateEffects:0}` |
| 5 | `network_interruption/bounded_retry_backoff` | w436 | `{retries:2, maxRetries:2, delaysMs:[1000,2000], maxDelayMs:10000, exhausted:true, escalated:true}` |
| 6 | `network_interruption/idempotency` | w436 | `{replays:1, identicalResponses:1, additionalEffects:0}` |
| 7 | `network_interruption/no_duplicate_side_effect` | w436 | `{expectedEffects:1, appliedEffects:1, duplicateEffects:0}` |
| 8 | `network_interruption/no_silent_loss` | w436 | `{acknowledged:2, recovered:1, reportedLost:1, silentLost:0}` |
| 9 | `disk_pressure/safe_checkpoint` | w436 | `{checkpointWritten:true, checkpointVerified:true, resumable:true}` |
| 10 | `disk_pressure/no_silent_loss` | w436 | `{acknowledged:2, recovered:2, reportedLost:0, silentLost:0}` |
| 11 | `disk_pressure/bounded_retry_backoff` | w436 | `{retries:2, maxRetries:2, delaysMs:[1000,2000], maxDelayMs:2000, exhausted:true, escalated:true}` |
| 12 | `duplicate_events/dedupe` | w417 | `{receivedEvents:2, uniqueEvents:1, dedupedEvents:1, duplicateEffects:0}` |
| 13 | `duplicate_events/no_duplicate_side_effect` | w417 | `{expectedEffects:1, appliedEffects:1, duplicateEffects:0}` |
| 14 | `duplicate_events/idempotency` | w417 | `{replays:1, identicalResponses:1, additionalEffects:0}` |
| 15 | `worker_timeout/bounded_retry_backoff` | w560 | `{retries:2, maxRetries:2, delaysMs:[1000,2000], maxDelayMs:10000, exhausted:true, escalated:true}` |
| 16 | `worker_timeout/safe_checkpoint` | w560 | `{checkpointWritten:true, checkpointVerified:true, resumable:true}` |
| 17 | `worker_timeout/no_duplicate_side_effect` | w560 | `{expectedEffects:1, appliedEffects:1, duplicateEffects:0}` |
| 18 | `stalled_tool/bounded_retry_backoff` | w560 | `{retries:2, maxRetries:2, delaysMs:[1000,2000], maxDelayMs:10000, exhausted:true, escalated:true}` |
| 19 | `stalled_tool/safe_checkpoint` | w560 | `{checkpointWritten:true, checkpointVerified:true, resumable:true}` |
| 20 | `stalled_tool/no_duplicate_side_effect` | w560 | `{expectedEffects:1, appliedEffects:1, duplicateEffects:0}` |
| 21 | `model_exhaustion/bounded_retry_backoff` | w560 | `{retries:2, maxRetries:2, delaysMs:[1000,2000], maxDelayMs:10000, exhausted:true, escalated:true}` |
| 22 | `model_exhaustion/no_silent_loss` | w560 | `{acknowledged:1, recovered:1, reportedLost:0, silentLost:0}` |
| 23 | `model_exhaustion/idempotency` | w560 | `{replays:1, identicalResponses:1, additionalEffects:0}` |
| 24 | `partial_backup/safe_checkpoint` | w561 | `{checkpointWritten:true, checkpointVerified:true, resumable:true}` |
| 25 | `partial_backup/no_silent_loss` | w561 | `{acknowledged:4, recovered:3, reportedLost:1, silentLost:0}` |
| 26 | `partial_backup/idempotency` | w561 | `{replays:1, identicalResponses:1, additionalEffects:0}` |
| 27 | `concurrent_pause_cancel_steer_send_now/emergency_stop_blocks_new_work` | w561 | `{attemptsAfterStop:6, admittedAfterStop:0}` |
| 28 | `concurrent_pause_cancel_steer_send_now/in_flight_unrecoverable_reported` | w561 | `{inFlightUnrecoverable:2, reportedUnrecoverable:2, falselyReportedStopped:false}` |
| 29 | `concurrent_pause_cancel_steer_send_now/conflict_reporting` | w561 | `{conflicts:2, reportedConflicts:2, silentOverwrites:0}` |
| 30 | `concurrent_pause_cancel_steer_send_now/no_duplicate_side_effect` | w561 | `{expectedEffects:1, appliedEffects:1, duplicateEffects:0}` |
| 31 | `concurrent_pause_cancel_steer_send_now/safe_checkpoint` | w561 | `{checkpointWritten:true, checkpointVerified:true, resumable:true}` |

## 6. Why the pass is non-vacuous

The new test asserts, for all 31 rows:

- **Exact fact-key set**: positive and negative `facts` keys equal
  `faultLabCriterionTemplate(scenario, criterion).facts` exactly (no missing template
  field, no extra filler).
- **Non-zero positive evidence**: e.g. every `bounded_retry_backoff` has `retries > 0`
  and `exhausted === true`; `dedupe` has `receivedEvents > 0` and `dedupedEvents > 0`;
  `emergency_stop_blocks_new_work` has `attemptsAfterStop > 0`; `conflict_reporting`
  has `conflicts > 0`; `in_flight_unrecoverable_reported` has
  `inFlightUnrecoverable > 0`; `no_silent_loss` has `acknowledged > 0`; `idempotency`
  has `replays > 0`; `no_duplicate_side_effect` has `expectedEffects > 0`.
- **Independent deliberately broken control**: positive and negative fixture IDs differ,
  the negative factories differ from the positive facts, the control is declared
  `deliberatelyBroken: true`, its outcome is `fail` and the *same* invariant evaluator
  returns `ok === false`; the positive returns `ok === true`.
- **Gate cannot skip**: removing one observation makes the report `fail`
  (`criteriaMissing 1`, `negativeControlsMissing 1`, 8 scenarios pass); removing one
  negative control makes that criterion `blocked`, the scenario `blocked` and the
  report `fail`. A one-count tamper invalidates `verifyFaultLabReport`.
- **Determinism**: rebuilding the same plan + 31 mappings + fixed clocks is byte-identical;
  the plan digest and report digest are pinned.

The evidence JSON carries the complete `plan` (9 scenarios / 31 criteria), the
complete `report` (with 31 criteria evidence details), all 31 `mappings`, the
supersession list, historical pins, and file fingerprints that recompute.

## 7. Verification — targeted keychain-free only

```
node --test packages/shall-product/test/faultLab.test.js
  → 17 tests · 17 pass · 0 fail
node --test apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js
  → 8 tests · 8 pass · 0 fail (w417 evidence still 8/31 fail)
node --test apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js
  → 13 tests · 13 pass · 0 fail (w434)
node --test apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js
  → 6 tests · 6 pass · 0 fail (w436 evidence still 11/31 fail)
node --test apps/local-runtime/test/v10-r05-watchdog-stall-exhaustion-evidence.test.js
  → 5 tests · 5 pass · 0 fail (w560 composite still 23/31 fail)
node --test apps/local-runtime/test/v10-r05-partial-backup-stop-evidence.test.js
  → 5 tests · 5 pass · 0 fail (w561 still 8/31 fail)
node --test packages/shall-execute/test/runWatchdog.quotaRetry.test.js
  → 6 tests · 6 pass · 0 fail (w425 quota policy)
node --test apps/local-runtime/test/v10-r05-strict-nine-scenario-validation.test.js
  → 8 tests · 8 pass · 0 fail (this validation)
node scripts/secret-scan.mjs
  → secret scan passed: 2109 tracked text files, 0 findings (current tree only)
```

Total targeted: **68 tests, 68 pass, 0 fail, 0 skipped**; **no full `npm test`
(critical Keychain stop), no Keychain/SecureStore/credentials tests, no live
provider/network/host fault.**

## 8. Limits and gaps (recorded honestly — strict pass is evidence-level only)

| ID | Severity | Limit / gap |
|---|---|---|
| W570-L1 | Medium | **Evidence-level pass, not a release GO.** The strict verdict covers synthetic fixture facts; it does not prove production behaviour or qualify R05 for release. |
| W570-L2 | Medium | **watchdogRecovery (SW-568) is in progress** and is not imported by `apps/local-runtime/src/v7Runtime.js`, `app.js` or `goalPromptWorker.js`; the existing watchdog stays advisory and no HTTP/worker path calls the durable checkpoint/fence/receipt methods yet (w560 limit). |
| W570-L3 | Medium | **Steer UI is not shipped** in this build (w561 G-W561-1): the Steer arm of `concurrent_pause_cancel_steer_send_now` was not exercised; only the StopControl pause/cancel/emergency ledger was. |
| W570-L4 | Medium | **The queue runtime (promptQueueOperations, send-now, revision-conflict) and HTTP routes were NOT driven** — module-level pure fixtures only (w561 G-W561-2); w159/w160/w189 queue evidence stays a separate source. |
| W570-L5 | Medium | Backup `losses` are visible on the backup record/view only — the backup UI, restore evidence adapter and drill evaluator do not render them (w561 G-W561-3). |
| W570-L6 | Low | Synthetic disposable temp SQLite/profile/state fixtures and pure reducers only: no live provider/worker/network/host-disk fault injection, no credentials; no Keychain/SecureStore touched, no full suite. |
| W570-L7 | Low | Negative controls are deliberately broken harness fixtures; they prove the invariant evaluator detects breakage, not that the product currently has those defects. |
| W570-L8 | Low | Plan `predeclaredAt` reuses the earliest source predeclaration clock (09:00Z) and each retained mapping keeps its original `observedAt`; no timestamp was rewritten. The w417 older mapping facts remain in the historical file (unchanged, fail). |
| W570-L9 | Low | w560's durable seam was worker-produced fixture evidence without independent post-fix review; this report re-validates only the faultLab facts and digests, not the seam implementation. |

## 9. Reproduction

```
cd .worktrees/worker-570-r05-strict-report
W570_WRITE_EVIDENCE=1 node --test apps/local-runtime/test/v10-r05-strict-nine-scenario-validation.test.js
node --test apps/local-runtime/test/v10-r05-strict-nine-scenario-validation.test.js
```

The first command regenerates the evidence JSON from the committed source evidence;
the second validates the committed evidence without rewriting it.
