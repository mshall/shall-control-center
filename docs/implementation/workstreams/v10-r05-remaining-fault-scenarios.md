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

> **AMENDED 2026-12-23 by `SW-442/P1-04/R05` — G-W436-1 FIXED.** Bounded
> SQLITE_FULL retry/backoff now exists at the offline-outbox enqueue seam
> (`OfflineOutboxService.enqueueWithDiskPressureRetry`, default `[1000,2000]`
> ms then terminal `outbox/storage-full`) and at the atomic prompt-create
> transaction (`promptQueueOperations.createPrompt`, 507 with `retry` facts
> after exhaustion). `disk_pressure/bounded_retry_backoff` is now mapped with
> 1 positive observation + 1 executed broken control. Current counts:
> **3/9 scenarios pass** (disk_pressure now pass 3/3), **11/31 criteria passed,
> 20 missing, 11 observations, 11 negative controls detected, 20 missing,
> 40 blocking blockers**; report digest
> `sha256:8f663e2b206df9caf6a899b8ab2341b6690ff2edf0852860e4499d0a37df8455`
> (plan digest unchanged). Strict verdict is still **`fail`**. The w417
> evidence fingerprint was refreshed to current post-SW-434 bytes. Details:
> `docs/implementation/workstreams/v7-offline-outbox-disk-pressure-retry.md`.
> The original w436 narrative below is kept as the historical validation
> snapshot; counts in §4/§5 are updated to the SW-442 state.

> **SW-488/R05 provenance refresh — W480-F1/F2 remediation cascade.** The
> referenced w417 evidence JSON changed for the timestamp correction and doc
> supersession; this test, its evidence JSON and this doc were re-pinned.
> `fingerprintRefreshW488` carries the chain to current bytes. Counts, mappings,
> digests and verdicts are unchanged. See
> `docs/implementation/workstreams/v10-r05-evidence-timestamp-chain-fix.md`.
>
> **SW-496/R05 provenance refresh — final pin refresh for the SW-484 signing
> gate.** `app.js` changed from `997382` to `998704` bytes after the SW-488
> pins, cascading into the referenced w417 evidence JSON and this test/doc.
> `fingerprintRefreshW496` carries the chain to current bytes. The 6 scenarios
> (3 passed), 31 criteria, counts, mappings, digests and verdicts are
> unchanged. See
> `docs/implementation/workstreams/v10-r05-evidence-final-pin-refresh.md`.
>
> **SW-520/R05 provenance refresh — evidence pins after the SW-513 merge.**
> main's merge of SW-513's permission-admin change grew `app.js` from `998704`
> to `999014` bytes after the W496 pins, cascading into the referenced w417
> evidence JSON and this test/doc. `fingerprintRefreshW520` carries the chain
> to current bytes. The 6 scenarios (3 passed), 31 criteria, counts, mappings,
> digests and verdicts are unchanged. See
> `docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w513.md`.
>
> **SW-529/R05 provenance refresh — evidence pins after the SW-521 merge.**
> main's merge of SW-521's plugin health route grew `app.js` from `999014`
> to `999517` bytes after the W520 pins, cascading into the referenced w417
> evidence JSON and this test/doc. `fingerprintRefreshW529` carries the chain
> to current bytes. The 6 scenarios (3 passed), 31 criteria, counts, mappings,
> digests and verdicts are unchanged. See
> `docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w521.md`.
>
> **SW-533/R05 provenance refresh — evidence pins after the SW-531 merge.**
> main's merge of SW-531's project graph owner GET route grew `app.js` from
> `999517` to `999858` bytes after the W529 pins, cascading into the referenced
> w417 evidence JSON and this test/doc. `fingerprintRefreshW533` carries the
> chain to current bytes. The 6 scenarios (3 passed), 31 criteria, counts,
> mappings, digests and verdicts are unchanged. See
> `docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w531.md`.

>
> **SW-550/R05 provenance refresh — evidence pins after the SW-549 merge.**
> main's merge of SW-549's runtime build observation grew `app.js` from
> `999858` to `999901` bytes after the W533 pins, cascading into the referenced
> w417 evidence JSON and this test/doc. `fingerprintRefreshW550` carries the
> chain to current bytes. The 6 scenarios (3 passed), 31 criteria, counts,
> mappings, digests and verdicts are unchanged. See
> `docs/implementation/workstreams/v7-appjs-pins-after-w549.md`.

>
> **SW-601/R05 — current-validation pin refresh at 3aa3f402.** Later legitimate
> merges changed the referenced w417 evidence JSON (pins refreshed), this
> test/doc and `promptQueueOperations.js` (`64723`→`66598` bytes) after the
> W550 pins; the evidence JSON records current bytes/SHA-256 through
> `fingerprintRefreshW601`. The 6 scenarios (3 passed), 31 criteria, counts,
> mappings, digests and the `fail` verdict are unchanged. See
> `docs/implementation/workstreams/v7-current-validation-pins-batch-3aa3f402.md`.

## 1. Scope — three NEW files only, zero source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` | **NEW** — 6 `node:test` tests. Safe synthetic network/disk/process-loss fixtures, 11 positive records + 11 deliberately broken controls (the 11th disk bounded-retry pair added by SW-442), a strict faultLab mapping gate, evidence-JSON validation, and baseline/boundary checks. |
| `docs/implementation/workstreams/v10-r05-remaining-fault-scenarios.md` | **NEW** — this handoff. |
| `reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json` | **NEW** — machine-readable facts, provenance, report counts/digest, gaps, limits and file fingerprints. |

At the original w436 validation there was no edit to `faultLab.js`,
`offlineOutbox.js`, `migrate.js`, routes, UI, schema, migrations, manifests,
existing tests or existing evidence. No merge, rebase, push or worktree
change. `node_modules` was not written; tests resolve the existing repository
workspace install only to run.

**SW-442 amendment scope (not part of the original w436 validation):**
`packages/shall-product/src/offlineOutbox.js` and
`apps/local-runtime/src/promptQueueOperations.js` gained the bounded retry,
the w436 test/evidence/this doc were minimally refreshed for the new mapping
and current fingerprints, and three NEW SW-442 files were added
(`apps/local-runtime/test/v7-offline-outbox-disk-pressure-retry.test.js`,
this SW-442 report `docs/implementation/workstreams/v7-offline-outbox-disk-pressure-retry.md`,
`reports/evidence/v7-offline-outbox-disk-pressure-retry-2026-12-23.json`).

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

SW-434 (merged after w436) re-pinned w417's fingerprints in that same JSON
(now 45698 bytes / `sha256:2961f4792a6f5466166c0db2ba5666a23da20ce2f55e160a0406c009bf53a3cb`)
without changing w417's report digest/counts. w436's referenced fingerprint for
that file was stale (43388 bytes) and was refreshed by SW-442.

## 3. Method — safe temp-only synthetic runtime failures

Every DB is created by `mkdtempSync` under the OS temp dir and removed in
`t.after`. Every clock value is an injected epoch constant around
`2026-12-23T10:00:00.000Z`. No host disk is filled, no real partition is
touched, no real socket is opened and no unrelated process is killed.

| Scenario | Existing unmodified seam | Injected fault (safe, temp-only) | What was actually observed |
|---|---|---|---|
| `network_interruption` | `OfflineOutboxService` on a temp SQLite DB; injected executor `execute`/`queryStatus` | An executor throws `AbortError` (`name='AbortError'`, `code='ABORT_ERR'`) to represent a response lost after send; `queryStatus` reports `not_found` or `acked`. No real network is used. | Three attempts at `T0`, `T0+1s`, `T0+3s`; retry gaps `1000, 2000` ms; `maxAttempts=3`; after attempt 3 the entry is `failed`, `nextAttemptAt=null`, `lastErrorCode='ABORT_ERR'`, and blocks its scope. An ambiguous first request applied one effect then AbortError; status reconciliation `reconciled_acked` without a second `execute`. Re-enqueue of the same `commandId`+payload returned the identical acked entry (`duplicate:true`). |
| `disk_pressure` | `OfflineOutboxService` on a temp SQLite DB (WAL via `openStore`); after SW-442 also the bounded `enqueueWithDiskPressureRetry` seam | `PRAGMA max_page_count = page_count` caps the disposable DB; a 16 KiB `enqueue` then fails with the real SQLite error `ERR_SQLITE_ERROR`, **errcode 13**, `database or disk is full` (`SQLITE_FULL`). No host disk or partition is filled. | The failed INSERT left no row and the transaction rolled back; a previously committed/reopened outbox checkpoint row survived with matching payload digest. `PRAGMA integrity_check` was `ok` after failure and after reopen. **SW-442:** `enqueueWithDiskPressureRetry` slept the bounded `[1000,2000]` ms schedule and ended in terminal `outbox/storage-full` with `exhausted:true, escalated:true, retries:2, maxRetries:2, attempts:3`; still no row, checkpoint digest intact (reopen). After `max_page_count=100000`, the same write enqueued once and both actions reached `acked`; same-`commandId` replay was `duplicate:true` byte-identical with idle dispatch and 2 effects total. |
| `process_loss_during_write` | `OfflineOutboxService` in a disposable Node child (`--input-type=module -e`) that writes a temp SQLite DB and a temp effect log | Child: enqueue a durable outbox checkpoint, claim it, apply one effect to the temp log, signal the parent, then wait forever. Parent sends **SIGKILL** to that disposable child only. Parent reopens the temp DB. | After SIGKILL: WAL mode, `integrity_check=ok`, row `inflight`/`attempts=1`, `lease_expires_at=T0+30000`, effect log count 1. `recoverInflight` returns 0 just before the lease deadline and 1 at it → `pending` + `needsReconcile:true`, `lastErrorCode='lease_expired'`. `dispatchNext` calls `queryStatus` (`acked`) and ends `reconciled_acked` with **zero** further `execute` calls; effect count stays 1. Same-`commandId` replay returns the byte-identical acked entry and dispatch is idle. |

No real process fault was injected into a worker/tool/provider, no real network
was dropped and no real disk was filled.

## 4. Mapped facts and strict gate result

Plan: `predeclareFaultLabPlan({planId:'v10-r05-remaining-fault-scenarios-mapping'})`
over the default nine scenarios at `2026-12-23T09:00:00Z`. Digest
`sha256:4613ef25aefe13debc8d32cce644bc962bfd55fd319ba1b7d78edf721e082011`.
Evaluation at the fixed clock `2026-12-23T10:10:00Z` gives report digest
`sha256:8f663e2b206df9caf6a899b8ab2341b6690ff2edf0852860e4499d0a37df8455`.
`verifyFaultLabReport(report).valid === true`; two evaluations are byte-identical.
The plan digest is unchanged (`sha256:4613ef25…`); the report digest changed
only because SW-442 added the 11th mapping (disk bounded retry/backoff).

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
| `disk_pressure` | `bounded_retry_backoff` | retries 2, maxRetries 2, delays [1000,2000], maxDelay 2000, exhausted true, escalated true | retries 3, maxRetries 2, delays [1000,2000,1000], maxDelay 2000, exhausted false, escalated false | **passed** (added by SW-442) |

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
- `disk_pressure/bounded_retry_backoff` (SW-442): `retries` is the number of
  waits actually slept, `maxRetries` is `delaysMs.length` (2), `maxDelayMs` is
  the largest delay (2000). `exhausted` is `terminalOutboxError.details.exhausted`
  after the third failed attempt; `escalated` is the terminal
  `outbox/storage-full` OutboxError (`details.escalated === true`,
  `details.terminal === true`). A write that never fit has no durable row, so
  escalation is the terminal error returned to the caller — not a failed row.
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
| Caller ignores terminal `outbox/storage-full` and manually retries after another 1000 ms (SW-442) | `disk_pressure/bounded_retry_backoff` | delays [1000,2000,1000]; retries 3 > maxRetries 2; exhausted/escalated false |

These are deliberately broken harness/caller fixtures, **not** claims that the
product has those defects. They prove the faultLab negative-control detector
distinguishes a violated invariant from a satisfied one.

### 4.4 Scenario statuses in the strict report

| Scenario | Status | Passed / missing / blocked |
|---|---|---:|
| `process_loss_during_write` | **pass** (pure gate only) | 4 / 0 / 0 |
| `network_interruption` | **pass** (pure gate only) | 4 / 0 / 0 |
| `disk_pressure` | **pass** (pure gate only, after SW-442) | 3 / 0 / 0 |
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
> 11 new SW-436 mappings (10 original + 1 added by SW-442).

Counts: 9 scenarios (3 passed, 0 failed, 6 blocked); 31 criteria (11 passed,
0 failed, 20 missing, 0 blocked); 11 observations, 11 negative controls, 11
detected, 20 missing, 0 missed; 40 blocking blockers (20 evidence-missing +
20 negative-control-missing). **Strict verdict: `fail`.** There is no
aggregate waiver path; the three scenario passes are criterion-level results from
synthetic fixtures and must not be quoted as an R05 pass or live qualification.

## 5. Findings / gaps (G-W436-1 FIXED by SW-442; others open)

| ID | Severity | Gap |
|---|---|---|
| G-W436-1 | **High — FIXED by `SW-442/P1-04/R05`** | Bounded automatic retry now exists: `OfflineOutboxService.enqueueWithDiskPressureRetry` retries SQLITE_FULL on `[1000,2000]` ms then raises terminal `outbox/storage-full` with exhausted/escalated facts (no partial row; checkpoint preserved; restored-capacity retry idempotent); `promptQueueOperations.createPrompt` retries its atomic transaction and returns 507 with `retry` metadata after exhaustion. `disk_pressure/bounded_retry_backoff` is mapped (positive + executed broken control) and `disk_pressure` passes 3/3. See `docs/implementation/workstreams/v7-offline-outbox-disk-pressure-retry.md`. |
| G-W436-2 | **High** | **Strict verdict remains `fail`.** 20/31 criteria missing; 6/9 scenarios blocked; 40 blocking blockers. Three scenarios pass the pure faultLab gate on synthetic fixture facts. This is not an R05 pass, not a live qualification and not a GO. The six other blocked scenarios have no new mappings here. |
| G-W436-3 | **Medium** | **Synthetic seams, not production faults.** `network_interruption` uses an executor throwing `AbortError` and a status-query seam, not a real socket/fetch; `disk_pressure` uses `PRAGMA max_page_count` on a disposable temp SQLite file, not a full host disk/partition; `process_loss_during_write` SIGKILLs a disposable Node child on a temp DB, not a real worker/scheduler. No app route, scheduler, worker, tool or provider was exercised for these facts. |
| G-W436-4 | **Medium** | **Local fact mappings.** `escalated` for network backoff is the local terminal-failed-blocking-scope definition; for disk pressure it is the terminal `outbox/storage-full` error after the bounded retries (no durable row exists for a write that never fit); `acknowledged`/`recovered`/`reportedLost` are outbox row accounting, not a product job-ledger audit; the "checkpoint" is a durable outbox row. These choices are documented in §4.2, not hidden in the report. |
| G-W436-5 | **Medium** | **faultLab remains pure/unwired** (`runtimeWired:false`, `persistence:false`, `evaluatesInjectedEvidenceOnly:true`). No product route, scheduler, worker or UI reads this report; `faultLab.js` was not modified and injected faults only exist in test code. |
| G-W436-6 | **Info** | All 11 negative controls are deliberately broken harness/caller fixtures, not product-defect claims. They prove the detector rejects violations. |

## 6. Verification

```bash
# w442 fix coverage — 5 tests
node --test --test-reporter=spec \
  apps/local-runtime/test/v7-offline-outbox-disk-pressure-retry.test.js

# refreshed w436 validation — 6 tests
node --test --test-reporter=spec \
  apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js

# full workspace suite on this worktree
TMPDIR=$(mktemp -d /tmp/shall-w442-suite.XXXXXX) npm test

# tracked + untracked (excluding git-ignored) secret scan
npm run secret-scan
```

| Check | Result |
|---|---|
| New w442 test file | `node --test --test-reporter=spec apps/local-runtime/test/v7-offline-outbox-disk-pressure-retry.test.js` → **tests 5 · pass 5 · fail 0 · cancelled 0 · skipped 0 · todo 0 · exit 0**; all 5 also passed inside the full suite |
| Refreshed w436 test file | `node --test --test-reporter=spec apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` → **tests 6 · pass 6 · fail 0 · cancelled 0 · skipped 0 · todo 0 · exit 0**; all 6 also passed inside the full suite |
| Full workspace suite | `TMPDIR=$(mktemp -d /tmp/shall-w442-suite.XXXXXX) npm test` → **26 workspace summary blocks · tests 4268 · pass 4195 · fail 5 · cancelled 0 · skipped 68 · todo 0 · exit 1** (4 stable pre-existing failures at base + 1 transient loopback-IdP ECONNRESET; see below) |
| Baseline reproduction of the 3 route failures | stash changes → `node --test apps/local-runtime/test/v7-p106-plugin-health-route.test.js` → **tests 14 · pass 11 · fail 3 · exit 1** (same `available !== verified` at lines 400/704/913 on unmodified base `d714c5db`) |
| Secret scan | `npm run secret-scan` → **passed — 1837 tracked text files (includes untracked new files), 0 findings** (current tree only) |

**Honest suite status:** the final full-suite run exited 1 with five failures:
four stable pre-existing failures at base `d714c5db` in files this change did
not touch, plus one transient unrelated loopback-IdP failure. The same tree
was run twice — the earlier run had **4196 pass / 4 fail** (the transient test
passed there); the final run had 4195 pass / 5 fail.

1. `apps/local-runtime/test/v10-r01-real-source-manifest.test.js:467` asserts a
   main-generated manifest is checked on branch `main`; this worktree is
   `swarm/v7-offline-outbox-disk-pressure-retry`, so it fails with
   `actual 'swarm/v7-offline-outbox-disk-pressure-retry' !== 'main'`.
2-4. `apps/local-runtime/test/v7-p106-plugin-health-route.test.js` lines
   358/694/893 (three SW-432 owner plugin-health route tests) fail with
   `actual 'available' !== expected 'verified'` at line 400/704/913. The
   baseline stash run above (our changes absent) reproduces exactly these
   3 failures (14 tests, 11 pass); this change does not touch that route,
   its adapter or that test.
5. `apps/local-runtime/test/v64-owner-migration.test.js:492` (final run) —
   `TypeError: fetch failed` / `ECONNRESET` from its loopback test identity
   provider HTTP request. An isolated rerun passes (**1/1, 8.8 s**) and the
   earlier full-suite run of the same code passed it; transient and unrelated.

The new w442 tests (5), refreshed w436 tests (6), offline outbox suite (29) and
the existing prompt SQLITE_FULL test all pass inside the full suite. The full
suite also rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`;
it was restored with `git checkout --` before the secret scan and is not part
of this change. No failures are waived.

### 6.1 What the evidence JSON validation checks

- Schema, task/worker/branch/base, zero source edits, exact three NEW files.
- `scope.existingFilesModified` is empty and `sourceEditsByValidation` is 0.
- Plan digest and report digest equal freshly built values; report counts equal
  the live strict evaluation (`verdict:"fail"`, 3 scenario passes, 11/31
  criteria passed, 20 missing, 40 blockers).
- Every mapping's observation and negative-control facts equal live fixture
  output; positive facts pass and negative facts fail the same invariant; refs
  and anchors resolve.
- `referencedFileFingerprints` recompute byte-for-byte and SHA-256 for
  `faultLab.js`, `offlineOutbox.js`, `migrate.js`, this test, this doc, the
  w400/w417 baseline evidence, the two read-only v7 SQLITE_FULL tests, and
  (added by SW-442) `promptQueueOperations.js`, the w442 test/doc/evidence.
- Baseline assertions: w400 genuinely had zero evidence for the three
  scenarios; w417 left them unmapped; w425/G-W417-5 is present in w417's
  amendments; faultLab capability flags stay pure.

## 7. Limits

- The original w436 validation made zero source edits and fixed no gap. SW-442
  separately fixed G-W436-1 in `offlineOutbox.js` + `promptQueueOperations.js`;
  it does not resolve R05, R01/R02/R06/R07 or any candidate qualification.
  No GO.
- Synthetic, temp-only faults only. No real network socket, host disk fill,
  partition, worker, scheduler, tool or provider was exercised.
- `disk_pressure` now passes 3/3 with `bounded_retry_backoff` mapped by SW-442;
  the six other non-target scenarios remain unmapped. Three scenarios pass the
  pure faultLab gate and only on the synthetic facts above.
- faultLab facts are a declared contract; passing them is not proof of external
  truth. `evidenceRef`/`fixtureId` are caller strings. The gate does not verify
  provider policy, a real job ledger or a real distributed exactly-once effect.
- One host (macOS arm64) and Node v24.15.0. No elapsed qualification days.
- **SW-442 wiring limit:** the outbox HTTP route in `app.js` still calls the
  synchronous `enqueue()`; the new `enqueueWithDiskPressureRetry` seam is
  available but not wired there (out of scope). The prompt-create HTTP route
  does use the new retry path.
- The three processed scenarios' "pass" rows are local gate results over
  synthetic fixtures; the strict nine-scenario verdict is **`fail`**. Do not
  quote a subset as an R05 pass.

### Next safe steps (outside this scope)

- G-W436-1's fix is recorded in
  `docs/implementation/workstreams/v7-offline-outbox-disk-pressure-retry.md`.
  A separately scoped `app.js` edit could make the outbox HTTP route await
  `enqueueWithDiskPressureRetry` and surface `outbox/storage-full` as 507.
- Resolve any faultLab mapping semantics (`escalated`, checkpoint meaning) with
  the faultLab owner before treating the three scenario passes as more than
  criterion-level synthetic evidence.
- Do not merge this as an R05 pass; do not label any subset as live
  qualification.
