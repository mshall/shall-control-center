# V7 watchdog expired backoff cleanup — SW-459/P1-04 (W456-F1)

> **Status:** FIXTURE_TESTED — W456-F1 fixed in the pure watchdog reducer; scoped watchdog and full shall-execute package suites green. Not merged.
> **Task ID:** SW-459/P1-04 · **Finding:** W456-F1 from SW-456/P1-04/R05
> **Base:** `4cc156fbfcc277cc399171885a33ff9210949d5b` · **Branch:** `swarm/v7-watchdog-retry-exhausted-backoff-cleanup`
> **Worktree:** `.worktrees/worker-459-watchdog-expired-backoff` · **Timeline tree:** `tree-5b69afa374319480`
> **As Of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

The retry-exhausted, `safe_reassignment`-blocked escalation branch now clears
`run.backoff` (sets it to `null`) when it becomes a terminal escalation. The
decision, its reason, retries, reassignment counters, provider, ownership epoch
and shared retry budget are unchanged. A pending **future** schedule is still
preserved while `action:'wait'`, and a retry-eligible expiry still schedules the
next attempt.

## 1. Scope (files changed)

| File | Change |
|---|---|
| `packages/shall-execute/src/runWatchdog.js` | One added statement (`run.backoff = null`) plus a comment in the final blocked-`safe_reassignment` escalation branch (now line 939; branch at 934–942). |
| `packages/shall-execute/test/runWatchdog.expiredBackoffCleanup.test.js` | **NEW** — 8 focused `node:test` regressions for W456-F1 and its neighbouring retry/wait cases. |
| `packages/shall-execute/test/runWatchdog.lowObservations.validation.test.js` | **Minimal SW-456 validation update** — a header note and one `W456-F1 fixed by SW-459` defect probe (file now has 10 tests; existing 9 unchanged). |
| `docs/implementation/workstreams/v7-watchdog-expired-backoff-cleanup.md` | **NEW** — this report. |

No other file was edited. No existing evidence JSON, report, app source, other
test, package metadata, lockfile or migration was touched. No merge, rebase,
push, server or background process was part of this work. Evidence JSON
fingerprints were not refreshed (Lead refreshes them separately; see §7).

## 2. Finding and root cause

W456-F1 (Low, state hygiene) was reported by the SW-456 independent validation
at base `4cc156fb`: at the final blocked-reassignment escalation branch
(`runWatchdog.js:934-937` at base), `action:'escalate'` was recorded while the
previous `run.backoff` was left on `state.runs[*].backoff`.

Reproduced at base before the edit with a pure fixture (`T0 = 1_600_000`,
`baseBackoffMs:2_000`, `backoffFactor:2`, `maxRetriesPerRun:2`,
`globalRetryBudget:2`, `repeatedFailureThreshold:2`):

| seq | at | observation | decision | `state.runs[RUN_ID].backoff` |
|---|---|---|---|---|
| 1 | T0+100 | retryable failure | `healthy` / `continue` | `null` |
| 2 | T0+200 | retryable failure | `repeated_failure` / `retry` `backoff_scheduled`, attempt 1, nextRetryAt T0+2 200 | `{attempt:1, delayMs:2000, scheduledAt:T0+200, nextRetryAt:T0+2200}` |
| 3 | T0+2 200 | retryable failure | `repeated_failure` / `retry` `backoff_scheduled`, attempt 2, nextRetryAt T0+6 200 | `{attempt:2, delayMs:4000, scheduledAt:T0+2200, nextRetryAt:T0+6200}` |
| 4 | T0+7 000 | retryable failure | `repeated_failure` / `escalate` `checkpoint_missing`, `decision.backoff:null`; retriesUsed 2; budget `{limit:2,used:2,remaining:0}` | **stale `{attempt:2,...}` retained** |

The stale schedule is already expired at decision time (`nextRetryAt <= at`).
The `run.backoff && at < run.backoff.nextRetryAt` wait branch can therefore
never fire from it; there was no pending retry and no observed safety impact.
This was the remaining state-hygiene residual on the retry-denial path after
SW-448 fixed clearing of prior **pending** schedules on token-cap and unsafe
side-effect precedence escalations.

## 3. Fix

In the branch reached only when retries are disallowed (`maxRetriesPerRun`
reached, global retry budget exhausted, or a provider/run circuit is open) and
`safe_reassignment` does not pass its gates:

```diff
     } else if (!applyReassignment('safe_reassignment')) {
+      // Retry is not allowed and reassignment is blocked: this is a terminal
+      // escalation for the current failure streak. A schedule still present
+      // here is already expired (the wait branch above kept future ones), so a
+      // terminal decision must not leave that stale retry state behind.
+      run.backoff = null;
       action = 'escalate';
       reason = reassign.blockedReasons[0] ?? 'retry_exhausted';
     }
```

Why this is safe:

- The `else if (run.backoff && at < run.backoff.nextRetryAt)` branch is
  evaluated **before** this branch, so a pending future schedule still returns
  `wait` / `backoff_pending` with `decision.backoff` populated and state
  unchanged.
- A retry-eligible expiry still reaches the `retry` branch above and replaces
  the old schedule with the next attempt; only the terminal blocked branch
  clears it.
- If `applyReassignment('safe_reassignment')` succeeds, the existing reassign
  path already cleared `run.backoff` and still wins (`action:'reassign'`,
  `reason:'safe_reassignment'`).
- Terminal paths were already clearing their schedule for
  `token_cap_exceeded`, unsafe `sideEffectState`, and non-retryable failure;
  healthy progress clears it too. This branch was the only remaining terminal
  escalation without the cleanup.
- Action, reason, severity, guidance, blocked reasons, retriesUsed,
  reassignmentsUsed, provider, ownershipEpoch, `decision.backoff:null` and the
  shared `retryBudget` are unchanged. No event is added or removed.

## 4. Tests

### 4.1 NEW `runWatchdog.expiredBackoffCleanup.test.js` — 8 tests

1. **W456-F1 retry-exhausted blocked reassignment** — exact retry ladder
   (attempt 1 at T0+200 → attempt 2 at T0+2 200, nextRetryAt T0+6 200), then
   failure at T0+7 000: `escalate`/`checkpoint_missing`/`repeated_failure`, no
   reassignment, `decision.backoff:null`, `state.runs[RUN_ID].backoff:null`,
   retriesUsed 2, budget `{2,2,0}`, blocked reasons
   `[checkpoint_missing,global_retry_budget_exhausted,alternate_provider_required]`.
   The resulting state and decision are byte-identical to the same observation
   on the equivalent state whose expired schedule was already cleared; events
   are only `watchdog.escalated`. Also checks deep-frozen prior state and
   observation are untouched and repeated application is deterministic.
2. **Future backoff preserved while waiting** — failure at T0+700 returns
   `wait` / `backoff_pending`, `decision.backoff: {attempt:1,delayMs:2000,nextRetryAt:T0+2200,remainingMs:1500}`,
   state backoff still `{attempt:1,...,scheduledAt:T0+200}`; retriesUsed stays
   1 and budget `{2,1,1}` is unchanged; a second wait at T0+1 500 still keeps
   the same state schedule.
3. **Retry-eligible expiry** — at T0+2 200 attempt 1 expires and attempt 2 is
   scheduled (`delayMs:4000`, nextRetryAt T0+6 200, retriesUsed 2, budget
   consumed to `{2,2,0}`); the state backoff is the new attempt, not cleared.
4. **Global retry-budget exhaustion with retries still available**
   (`maxRetriesPerRun:3`, `globalRetryBudget:1`) — blocked reassignment clears
   the expired schedule, keeps retriesUsed 1 and budget `{limit:1,used:1,remaining:0}`.
5. **`maxRetriesPerRun` exhaustion with shared budget remaining**
   (`maxRetriesPerRun:1`, `globalRetryBudget:10`) — blocked reassignment
   (checkpoint missing / alternate provider required) clears the expired
   schedule and preserves budget `{limit:10,used:1,remaining:9}`.
6. **Opened provider or run circuit** — both a provider-and-run-open scenario
   (`reason:'run_circuit_open'`) and a provider-only-open scenario
   (`reason:'checkpoint_missing'`, run circuit closed) clear the expired
   schedule, preserve retriesUsed 1 and budget `{2,1,1}`, and expose the
   circuit state in the decision.
7. **Terminal state stays backoff-free** — the next failed observation after
   the cleared escalation stays `escalate`, keeps `backoff:null` in decision
   and state, consumes no retry, and emits no retry/wait event.
8. **Negative control** — an in-test damaged state that re-attaches the prior
   expired schedule is detected as `run_backoff_not_cleared`; the fixed result
   has no violations. Only the test-process copy is damaged; no source is
   mutated.

### 4.2 Minimal SW-456 validation update

`runWatchdog.lowObservations.validation.test.js` now has one added
`W456-F1 fixed by SW-459` test. It reuses the file's existing `pendingRetry()`
fixture and `precedenceHygieneViolations()` detector to drive attempt 2 and the
T0+7 000 blocked escalation, then asserts `state.runs[RUN_ID].backoff:null`,
`decision.backoff:null`, unchanged retries/budget/counters and no
retry/reassign events. The prior 9 tests and the validation-only report are
unchanged; the added header comment points at the fixed residual. (The old
SW-456 report at `v7-watchdog-low-observations-validation.md` remains a
historical snapshot and was not edited.)

## 5. Verification results

| Check | Command | Result |
|---|---|---|
| New W456-F1 regression file | `node --test packages/shall-execute/test/runWatchdog.expiredBackoffCleanup.test.js` | **8 tests · pass 8 · fail 0 · skipped 0 · exit 0** |
| New file + updated SW-456 validation file | `node --test packages/shall-execute/test/runWatchdog.expiredBackoffCleanup.test.js packages/shall-execute/test/runWatchdog.lowObservations.validation.test.js` | **18 tests · pass 18 · fail 0 · skipped 0 · exit 0** (new 8 + validation 10) |
| All watchdog tests | `node --test packages/shall-execute/test/runWatchdog.test.js packages/shall-execute/test/runWatchdog.quotaRetry.test.js packages/shall-execute/test/runWatchdog.precedenceCleanup.test.js packages/shall-execute/test/runWatchdog.lowObservations.validation.test.js packages/shall-execute/test/runWatchdog.expiredBackoffCleanup.test.js` | **46 tests · pass 46 · fail 0 · skipped 0 · exit 0** |
| Full shall-execute package | `npm test --workspace @shall/shall-execute` | **135 tests · pass 134 · fail 0 · cancelled 0 · skipped 1 · todo 0 · exit 0** — the 1 skip is the existing vendor/cezar test (submodule not initialized in this checkout) |
| Mutation/sensitivity against pre-fix source | new file and updated validation copied to a temp tree with `runWatchdog.js` from `HEAD` (`4cc156fb`, before this edit) | **new file: 8 tests · pass 2 · fail 6 · exit 1** (the two passing controls are future-wait preservation and retry-eligible expiry); **SW-456 validation: 10 tests · pass 9 · fail 1** (only the added W456-F1 probe fails). Temp tree removed; worktree source untouched. |
| Secret scan | `npm run secret-scan` | **passed — 1881 tracked text files, 0 findings (current tree only)**, including the new scope files |
| Scoped diff check | `git diff --stat` / `git status --short` before commit | only the four scoped files; no unrelated edits or generated-file changes |
| Supplementary SW-434 validation (not required) | `node --test apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | **13 tests · pass 12 · fail 1 · exit 1** — the only failure is the pre-existing evidence-JSON fingerprint pin for `packages/shall-execute/src/runWatchdog.js` (pin 44 741 bytes vs live 45 352 after this edit). Not refreshed; outside scope. |

The existing local-runtime validation fixture pins `runWatchdog.js` bytes and is
now stale after this source edit; it is outside this task's scope and was not
refreshed (Lead refreshes evidence JSON fingerprints later).

## 6. Fixes / claims

| ID | Claim | Evidence |
|---|---|---|
| SW-459-C1 | A retry-exhausted, blocked-`safe_reassignment` escalation clears `state.runs[*].backoff` and `decision.backoff:null` while keeping action, reason, severity, capped retries, counters, provider/epoch and budget. | New test 1 (exact retry ladder, budget `{2,2,0}`, exact blocked reasons, baseline byte equality) and the added SW-456 probe. |
| SW-459-C2 | Every retry-denial gate that reaches the blocked branch clears the expired schedule: max retries, global budget exhausted, opened run/provider circuit. | New tests 4, 5, 6. |
| SW-459-C3 | A pending future schedule is never cleared while waiting; no extra retry or budget unit is consumed. | New test 2 (`wait`/`backoff_pending`, remainingMs 1500 then 700, state backoff unchanged). |
| SW-459-C4 | A retry-eligible expiry still schedules the next attempt (does not become a false terminal clear). | New test 3 (attempt 2, delayMs 4000, nextRetryAt T0+6 200). |
| SW-459-C5 | The terminal state remains clean on the next failure, and an injected stale re-attachment is detected. | New tests 7 and 8. |

## 7. Limits

- Pure deterministic reducer fixtures only: no live provider, worker, tool,
  network, database, scheduler, timer or UI was exercised. No runtime caller
  integration or dispatch behavior is claimed.
- The negative control is an in-test damaged state; no product source was
  mutated in the worktree. The pre-fix sensitivity check used a temporary copy
  of HEAD source outside the worktree and was removed afterwards.
- The full **workspace** suite was not re-run; this task ran the full
  `packages/shall-execute` package suite, all its watchdog test files, the
  updated SW-456 validation file, the mutation check and the secret scan.
- Evidence JSON and existing report fingerprints were not refreshed. A new
  source edit makes the `runWatchdog.js` pins in older evidence JSONs stale
  (as the Lead noted); refresh is left for the Lead. The old SW-456 report's
  W456-F1 row is historical and is not rewritten by this fix report.
- The branch was not merged, rebased or pushed. The commit SHA is reported to
  the Lead in the completion message (a file cannot contain its own commit
  hash).
