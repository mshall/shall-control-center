# V10 R05 / SW-436 — independent validation of the three remaining zero-evidence fault scenarios

> **Status:** INDEPENDENT_REFERENCE_VALIDATED · FIXTURE_TESTED — **new tests pass; strict faultLab report verdict `fail`; R05 remains BLOCKED.**
> **Task:** `SW-436/R05` · **Branch:** `swarm/v10-r05-remaining-fault-scenarios` · **Base:** `9f84ebd676110f3de811588ae4ce7dbbd7aab207`
> **Worktree:** `.worktrees/worker-436-fault-remaining` · **Timeline:** tree `tree-5b69afa374319480`, task `SW-436/R05`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64
>
> **Evidence label:** INDEPENDENT_REFERENCE_VALIDATED / FIXTURE_TESTED for synthetic,
> safe, temp-only fault fixtures. **Not live qualification, not an R05 pass, not
> self-certification, not a GO.** No source file was edited; the commit contains
> exactly the three NEW files in §1.

## 1. Scope — three NEW files only, zero source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` | **NEW** — 6 `node:test` tests. Safe synthetic network/disk/process-loss fixtures, 10 positive records + 10 deliberately broken controls, a strict faultLab mapping gate, evidence-JSON validation, and baseline/boundary checks. |
| `docs/implementation/workstreams/v10-r05-remaining-fault-scenarios.md` | **NEW** — this handoff. |
| `reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json` | **NEW** — machine-readable facts, provenance, report counts/digest, gaps, limits and file fingerprints. |

No edit to `faultLab.js`, `offlineOutbox.js`, `migrate.js`, routes, UI, schema,
migrations, manifests, existing tests or existing evidence. No merge, rebase,
push or worktree change. `node_modules` was not written; tests resolve the
existing repository workspace install only to run.

**Inputs read (read-only):** `packages/shall-product/src/faultLab.js` and its
tests; `packages/shall-product/src/offlineOutbox.js` and its tests;
`packages/shall-store/src/migrate.js`; `apps/local-runtime/test/v7-e3-fixes.test.js`
and `apps/local-runtime/test/v7-stress-exercise.test.js` (existing SQLITE_FULL
discussion only); the w400, w417 and w425 evidence/docs
(`SW-400/R05/P0-12`, `SW-417/R05`, amendment `SW-425/P1-04/R05` finding
`G-W417-5`); `apps/local-runtime/src/promptQueueOperations.js` (storage-full
response only).

## 2. Baseline — the three w400 zero-evidence scenarios

w400 (`reports/evidence/v10-r05-faultlab-validation-2026-12-23.json`) reported
`verdict:"fail"`, `scenariosPassed:0`, `criteriaPassed:1`, and
`mappingSummary.unmappedScenarios`:

`process_loss_during_write`, `network_interruption`, `disk_pressure`,
`worker_timeout`, `model_exhaustion`, `duplicate_events`, `stalled_tool`.

w417 (`reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json`)
added 9 mapped criteria for four other scenarios and explicitly left these three
in `unmappedScenariosFromW400`. After the w425 amendment (finding `G-W417-5`,
quota-exhausted non-retryable watchdog fix), w417's evidence has report digest
`sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c` and
counts 1 scenario passed / 8 criteria passed / 23 missing / verdict `fail`; the
amendment unmapped the now-vacuous `model_exhaustion/bounded_retry_backoff`.
Neither w400 nor w417 was edited or reused as evidence for these three
scenarios.

## 3. Method — safe temp-only synthetic runtime failures

Every DB is created by `mkdtempSync` under the OS temp dir and removed in
`t.after`. Every clock value is an injected epoch constant around
`2026-12-23T10:00:00.000Z`. No host disk is filled, no real partition is
touched, no real socket is opened and no unrelated process is killed.

| Scenario | Existing unmodified seam | Injected fault (safe, temp-only) | What was actually observed |
|---|---|---|---|
| `network_interruption` | `OfflineOutboxService` on a temp SQLite DB; injected executor `execute`/`queryStatus` | An executor throws `AbortError` (`name='AbortError'`, `code='ABORT_ERR'`) to represent a response lost after send; `queryStatus` reports `not_found` or `acked`. No real network is used. | Three attempts at `T0`, `T0+1s`, `T0+3s`; retry gaps `1000, 2000` ms; `maxAttempts=3`; after attempt 3 the entry is `failed`, `nextAttemptAt=null`, `lastErrorCode='ABORT_ERR'`, and blocks its scope. An ambiguous first request applied one effect then AbortError; status reconciliation `reconciled_acked` without a second `execute`. Re-enqueue of the same `commandId`+payload returned the identical acked entry (`duplicate:true`). |
| `disk_pressure` | `OfflineOutboxService` on a temp SQLite DB (WAL via `openStore`) | `PRAGMA max_page_count = page_count` caps the disposable DB; a 16 KiB `enqueue` then fails with the real SQLite error `ERR_SQLITE_ERROR`, **errcode 13**, `database or disk is full` (`SQLITE_FULL`). No host disk or partition is filled. | The failed INSERT left no row and the transaction rolled back; a previously committed/reopened outbox checkpoint row survived with matching payload digest. `PRAGMA integrity_check` was `ok` after failure and after reopen. After `max_page_count=100000`, the same write enqueued and both actions reached `acked`. |
| `process_loss_during_write` | `OfflineOutboxService` in a disposable Node child (`--input-type=module -e`) that writes a temp SQLite DB and a temp effect log | Child: enqueue a durable outbox checkpoint, claim it, apply one effect to the temp log, signal the parent, then wait forever. Parent sends **SIGKILL** to that disposable child only. Parent reopens the temp DB. | After SIGKILL: WAL mode, `integrity_check=ok`, row `inflight`/`attempts=1`, `lease_expires_at=T0+30000`, effect log count 1. `recoverInflight` returns 0 just before the lease deadline and 1 at it → `pending` + `needsReconcile:true`, `lastErrorCode='lease_expired'`. `dispatchNext` calls `queryStatus` (`acked`) and ends `reconciled_acked` with **zero** further `execute` calls; effect count stays 1. Same-`commandId` replay returns the byte-identical acked entry and dispatch is idle. |

No real process fault was injected into a worker/tool/provider, no real network
was dropped and no real disk was filled.

## 4. Mapped facts and strict gate result

Plan: `predeclareFaultLabPlan({planId:'v10-r05-remaining-fault-scenarios-mapping'})`
over the default nine scenarios at `2026-12-23T09:00:00Z`. Digest
`sha256:4613ef25aefe13debc8d32cce644bc962bfd55fd319ba1b7d78edf721e082011`.
Evaluation at the fixed clock `2026-12-23T10:10:00Z` gives report digest
`sha256:3163f1420eaf313e2a22741ce14c1120e996ffc8f7ae8db224312a3bbab6b4b5`.
`verifyFaultLabReport(report).valid === true`; two evaluations are byte-identical.

### 4.1 Observations (`outcome:"pass"`) and deliberately broken controls (`outcome:"fail"`)

| Scenario | Criterion | Positive facts | Broken-fixture facts | Gate |
|---|---|---|---|---|
| `process_loss_during_write` | `safe_checkpoint` | written true, verified true, resumable true | written false, verified false, resumable false | **passed** |
| `process_loss_during_write` | `no_silent_loss` | acknowledged 1, recovered 1, reportedLost 0, silentLost 0 | acknowledged 1, recovered 0, reportedLost 0, silentLost 1 | **passed** |
| `process_loss_during_write` | `idempotency` | replays 1, identicalResponses 1, additionalEffects 0 | replays 1, identicalResponses 1, additionalEffects 1 | **passed** |
| `process_loss_during_write` | `no_duplicate_side_effect` | expected 1, applied 1, duplicate 0 | expected 1, applied 2, duplicate 1 | **passed** |
| `network_interruption` | `bounded_retry_backoff` | retries 2, maxRetries 2, delays [1000,2000], maxDelay 10000, exhausted true, escalated true | retries 3, maxRetries 2, delays [1000,2000,1000], maxDelay 10000, exhausted false, escalated false | **passed** |
| `network_interruption` | `idempotency` | replays 1, identicalResponses 1, additionalEffects 0 | replays 1, identicalResponses 1, additionalEffects 1 | **passed** |
| `network_interruption` | `no_duplicate_side_effect` | expected 1, applied 1, duplicate 0 | expected 1, applied 2, duplicate 1 | **passed** |
| `network_interruption` | `no_silent_loss` | acknowledged 2, recovered 1, reportedLost 1, silentLost 0 | acknowledged 2, recovered 1, reportedLost 0, silentLost 1 | **passed** |
| `disk_pressure` | `safe_checkpoint` | written true, verified true, resumable true | written false, verified false, resumable false | **passed** |
| `disk_pressure` | `no_silent_loss` | acknowledged 2, recovered 2, reportedLost 0, silentLost 0 | acknowledged 2, recovered 1, reportedLost 0, silentLost 1 | **passed** |

Every `evidenceRef` is a `repo:` text anchor in the new test file
(`#W436_ANCHOR <scenarioId> positive|negative`). `resolveRepoReference` checks
it is repo-relative, exists, is non-empty and contains the anchor. Every
negative control declares `deliberatelyBroken:true`, was executed, and its
facts fail the same predeclared invariant; each observation fact passes it.

### 4.2 Local mapping choices (transparent, not hidden)

- `safe_checkpoint` for `process_loss_during_write` is the committed outbox row
  (checksummed payload digest) that survives SIGKILL; "verified" means after
  reopen `PRAGMA integrity_check=ok` and `payloadDigest` equals the recomputed
  SHA-256 of the canonical payload; "resumable" means lease recovery plus
  status reconciliation reached `acked`.
- `safe_checkpoint` for `disk_pressure` is the outbox checkpoint row committed
  and reopened before the page-capped write; after the real `SQLITE_FULL`,
  reopen again shows the same payload digest and `integrity_check=ok`; lifting
  the page limit resumes that checkpoint to `acked`.
- `network_interruption/bounded_retry_backoff`: `maxRetries` is
  `maxAttempts - 1`. Local `escalated := state==='failed' && nextAttemptAt===null
  && resolution===null` — the entry is terminal, visible to the operator and
  blocks its scope until an explicit resolution. There is no separate
  `escalated` API in the outbox.
- `no_silent_loss`: `acknowledged` counts successfully enqueued actions;
  `recovered` counts actions that reached `acked`; `reportedLost` counts actions
  ending in the explicit `failed` state with a persisted error code. An enqueue
  that throws `SQLITE_FULL` is an explicit error, not an acknowledged success.
- `idempotency`: one same-`commandId` replay returned the byte-identical entry,
  and `dispatchNext` was idle / the effect count did not change.
- `no_duplicate_side_effect`: applied effects are counted from the temp effect
  log across the crash/reconcile; `duplicateEffects = max(0, applied - 1)`.

### 4.3 What each deliberately broken fixture does

| Broken fixture | Used for | Actual observed failure |
|---|---|---|
| Checkpoint written only to an in-memory SQLite DB, discarded | `process_loss_during_write/safe_checkpoint` | row absent after simulated loss → written/verified/resumable false |
| Crashed in-flight row + events deleted without report | `process_loss_during_write/no_silent_loss` | row absent; acknowledged 1 = recovered 0 + reportedLost 0 → silentLost 1 |
| Same payload sent under a regenerated `commandId` after recovery | `process_loss_during_write/idempotency` | effect log 1→2; identical result but additionalEffects 1 |
| `queryStatus` returns `not_found` although the crashed request already applied its effect | `process_loss_during_write/no_duplicate_side_effect` | outbox re-executes; effect log 1→2, duplicateEffects 1 |
| Caller auto-resets an exhausted retry budget with `resolve({action:'retry'})` and dispatches again | `network_interruption/bounded_retry_backoff` | retry gaps [1000,2000,1000]; retries 3 > maxRetries 2; exhausted/escalated false |
| Caller regenerates `commandId` after a lost response and resends the same payload through the outbox | `network_interruption/idempotency` | second action acked; effect count 1→2; additionalEffects 1 |
| Caller ignores `needsReconcile` and invokes `execute` again directly after AbortError | `network_interruption/no_duplicate_side_effect` | effect applied twice (expected 1, applied 2, duplicate 1) |
| Operator deletes the terminal failed row + events without reporting | `network_interruption/no_silent_loss` | acknowledged 2 = recovered 1 + reportedLost 0 → silentLost 1 |
| No checkpoint written before the page-capped SQLITE_FULL | `disk_pressure/safe_checkpoint` | after reopen expected row absent → all three booleans false |
| Caller swallows `SQLITE_FULL` and counts the failed write as acknowledged | `disk_pressure/no_silent_loss` | failed row absent; acknowledged 2 = recovered 1 + reportedLost 0 → silentLost 1 |

These are deliberately broken harness/caller fixtures, **not** claims that the
product has those defects. They prove the faultLab negative-control detector
distinguishes a violated invariant from a satisfied one.

### 4.4 Scenario statuses in the strict report

| Scenario | Status | Passed / missing / blocked |
|---|---|---:|
| `process_loss_during_write` | **pass** (pure gate only) | 4 / 0 / 0 |
| `network_interruption` | **pass** (pure gate only) | 4 / 0 / 0 |
| `disk_pressure` | **blocked** | 2 / 1 / 0 |
| `worker_timeout` | blocked | 0 / 3 / 0 |
| `model_exhaustion` | blocked | 0 / 3 / 0 |
| `duplicate_events` | blocked | 0 / 3 / 0 |
| `stalled_tool` | blocked | 0 / 3 / 0 |
| `partial_backup` | blocked | 0 / 3 / 0 |
| `concurrent_pause_cancel_steer_send_now` | blocked | 0 / 5 / 0 |

> **Report scope:** this is the fresh SW-436 plan/report only. w400's four
> mappings and w417's eight mappings are **not merged** into it, so the
> non-target rows above show 0 here; that is not a statement that those
> scenarios have zero evidence globally (see §2). This report claims only the
> 10 new SW-436 mappings.

Counts: 9 scenarios (2 passed, 0 failed, 7 blocked); 31 criteria (10 passed,
0 failed, 21 missing, 0 blocked); 10 observations, 10 negative controls, 10
detected, 21 missing, 0 missed; 42 blocking blockers (21 evidence-missing +
21 negative-control-missing). **Strict verdict: `fail`.** There is no
aggregate waiver path; the two scenario passes are criterion-level results from
synthetic fixtures and must not be quoted as an R05 pass or live qualification.

## 5. Findings / gaps (all OPEN; no fixes in this validation)

| ID | Severity | Gap |
|---|---|---|
| G-W436-1 | **High** | **`disk_pressure/bounded_retry_backoff` remains missing.** `OfflineOutboxService` surfaces `SQLITE_FULL` to the caller and does not provide an automatic bounded retry/backoff schedule for storage-full errors; `promptQueueOperations` only returns a storage/full error instructing the user to free disk and retry. No delay/retry/exhaustion/escalation facts were observed for this criterion and none were manufactured. `disk_pressure` stays blocked at 2/3 criteria. |
| G-W436-2 | **High** | **Strict verdict remains `fail`.** 21/31 criteria missing; 7/9 scenarios blocked; 42 blocking blockers. Only two scenarios pass the pure faultLab gate on synthetic fixture facts. This is not an R05 pass, not a live qualification and not a GO. The six other blocked scenarios have no new mappings here. |
| G-W436-3 | **Medium** | **Synthetic seams, not production faults.** `network_interruption` uses an executor throwing `AbortError` and a status-query seam, not a real socket/fetch; `disk_pressure` uses `PRAGMA max_page_count` on a disposable temp SQLite file, not a full host disk/partition; `process_loss_during_write` SIGKILLs a disposable Node child on a temp DB, not a real worker/scheduler. No app route, scheduler, worker, tool or provider was exercised for these facts. |
| G-W436-4 | **Medium** | **Local fact mappings.** `escalated` for network backoff is the local terminal-failed-blocking-scope definition; `acknowledged`/`recovered`/`reportedLost` are outbox row accounting, not a product job-ledger audit; the "checkpoint" is a durable outbox row. These choices are documented in §4.2, not hidden in the report. |
| G-W436-5 | **Medium** | **faultLab remains pure/unwired** (`runtimeWired:false`, `persistence:false`, `evaluatesInjectedEvidenceOnly:true`). No product route, scheduler, worker or UI reads this report; `faultLab.js` was not modified and injected faults only exist in test code. |
| G-W436-6 | **Info** | All 10 negative controls are deliberately broken harness/caller fixtures, not product-defect claims. They prove the detector rejects violations. |

## 6. Verification

```bash
# new validation — 6 tests
node --test --test-reporter=spec \
  apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js

# full workspace suite on this worktree
TMPDIR=$(mktemp -d /tmp/shall-w436-suite.XXXXXX) npm test

# tracked + untracked (excluding git-ignored) secret scan
npm run secret-scan
```

| Check | Result |
|---|---|
| New test file | `node --test --test-reporter=spec apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` → **tests 6 · pass 6 · fail 0 · cancelled 0 · skipped 0 · todo 0 · exit 0**; all 6 also passed inside the full suite |
| Full workspace suite | `TMPDIR=$(mktemp -d /tmp/shall-w436-suite.XXXXXX) npm test` → **26 workspace summary blocks · tests 4210 · pass 4140 · fail 2 · cancelled 0 · skipped 68 · todo 0 · exit 1** |
| Isolated rerun of the two failing tests | `node --test --test-name-pattern='committed real evidence|evidence JSON validates' apps/local-runtime/test/v10-r01-real-source-manifest.test.js apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` → **tests 2 · pass 0 · fail 2 · exit 1** (both deterministic) |
| Secret scan | `npm run secret-scan` → **passed — 1819 tracked text files (includes untracked new files), 0 findings** (current tree only) |

**Honest suite status:** the full suite exited 1. Both failures are
pre-existing, deterministic baseline pins in files this change did not touch,
and both reproduce in the isolated rerun above:

1. `apps/local-runtime/test/v10-r01-real-source-manifest.test.js:467` asserts a
   main-generated manifest is checked on branch `main`; this worktree is
   `swarm/v10-r05-remaining-fault-scenarios`, so it fails with
   `actual 'swarm/v10-r05-remaining-fault-scenarios' !== 'main'`.
2. `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js:1051`
   (w417 evidence validation) compares its recorded `app.js` fingerprint to the
   current `apps/local-runtime/src/app.js`: recorded bytes `996449`, current
   bytes `995342`. The w417 evidence pin is stale at base `9f84ebd6`; this
   validation made zero source edits and did not edit w417/code to make it pass.

The new test file's six tests passed inside the full suite. The full suite also
rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was
restored with `git checkout --` before the secret scan and is not part of this
change. No failures are waived.

### 6.1 What the evidence JSON validation checks

- Schema, task/worker/branch/base, zero source edits, exact three NEW files.
- `scope.existingFilesModified` is empty and `sourceEditsByValidation` is 0.
- Plan digest and report digest equal freshly built values; report counts equal
  the live strict evaluation (`verdict:"fail"`, 2 scenario passes, 10/31
  criteria passed, 21 missing, 42 blockers).
- Every mapping's observation and negative-control facts equal live fixture
  output; positive facts pass and negative facts fail the same invariant; refs
  and anchors resolve.
- `referencedFileFingerprints` recompute byte-for-byte and SHA-256 for
  `faultLab.js`, `offlineOutbox.js`, `migrate.js`, this test, this doc, the
  w400/w417 baseline evidence, and the two read-only v7 SQLITE_FULL tests.
- Baseline assertions: w400 genuinely had zero evidence for the three
  scenarios; w417 left them unmapped; w425/G-W417-5 is present in w417's
  amendments; faultLab capability flags stay pure.

## 7. Limits

- Validation only: zero source edits and no fixes to any gap. Does not resolve
  R05, R01/R02/R06/R07 or any candidate qualification. No GO.
- Synthetic, temp-only faults only. No real network socket, host disk fill,
  partition, worker, scheduler, tool or provider was exercised.
- `disk_pressure` is still blocked (missing `bounded_retry_backoff`); the six
  other non-target scenarios remain unmapped. Only two scenarios pass the pure
  faultLab gate and only on the synthetic facts above.
- faultLab facts are a declared contract; passing them is not proof of external
  truth. `evidenceRef`/`fixtureId` are caller strings. The gate does not verify
  provider policy, a real job ledger or a real distributed exactly-once effect.
- One host (macOS arm64) and Node v24.15.0. No elapsed qualification days.
- The two processed scenarios' "pass" rows are local gate results over
  synthetic fixtures; the strict nine-scenario verdict is **`fail`**. Do not
  quote a subset as an R05 pass.

### Next safe steps (outside this scope)

- If a product owner wants `disk_pressure/bounded_retry_backoff`, add a
  separately scoped real bounded retry/escalation for storage-full errors and
  revalidate with a new deliberate negative. Do not manufacture a retry
  schedule from the manual user-retry message.
- Resolve any faultLab mapping semantics (`escalated`, checkpoint meaning) with
  the faultLab owner before treating the two scenario passes as more than
  criterion-level synthetic evidence.
- Do not merge this as an R05 pass; do not label any subset as live
  qualification.
