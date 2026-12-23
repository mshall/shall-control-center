# V7 watchdog expired backoff cleanup independent validation — SW-463/P1-04/R05

> **Status:** INDEPENDENT_FIXTURE_TESTED — **PASS, no blocking or non-blocking findings against the fix.** SW-459 W456-F1 fix independently confirmed at base `cc761533`; **no product source edits**.
> **Task:** `SW-463/P1-04/R05` · **Validated fix:** SW-459/P1-04 (`7e35e6f6c712b787588fe146e37ef9500efcc49b`, merged at `cc7615339123f433d8948048e5ad1723ba60d344`)
> **Base:** `cc7615339123f433d8948048e5ad1723ba60d344` · **Branch:** `swarm/v7-watchdog-expired-backoff-validation` · **Worktree:** `.worktrees/worker-463-watchdog-backoff-audit`
> **Timeline:** tree `tree-5b69afa374319480`, task `SW-463/P1-04/R05`
> **As Of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

**Verdict for the Lead:** the SW-459 fix holds under independent
fixtures. `state.runs[*].backoff` is cleared only on the final
retry-exhausted, `safe_reassignment`-blocked escalation, and only when the
schedule is already expired (including the exact `at === nextRetryAt` boundary).
Action, reason, severity, guidance, blocked reasons, retry/reassignment
counters, provider, ownership epoch, retry budget and the emitted events are
identical to the equivalent no-backoff baseline; a pre-fix run produces a
byte-identical decision and event list, differing only by the stale
`state.runs[*].backoff`. A still-future schedule is preserved while waiting
(even with retries and shared budget exhausted), a retry-eligible expiry still
schedules the next attempt, safe reassignment still wins through its gates,
deep-frozen inputs are untouched and both negative controls fire.

## 1. Scope — NEW files only

| File | Content |
|---|---|
| `packages/shall-execute/test/runWatchdog.expiredBackoffCleanup.validation.test.js` | **NEW** — 14 independent `node:test` tests. |
| `docs/implementation/workstreams/v7-watchdog-expired-backoff-cleanup-validation.md` | **NEW** — this report. |
| `reports/evidence/v7-watchdog-expired-backoff-cleanup-validation-2026-12-23.json` | **NEW** — machine-readable claims, test results, findings, limits and fingerprints. |

No existing file was modified. `sourceEditsByValidation: 0`. No product source
(`runWatchdog.js` and nothing else), existing test, existing evidence JSON,
report, package, lockfile or migration was edited. No merge, rebase, push,
server or background process is part of this work.

## 2. Inputs read (read-only)

- `docs/implementation/workstreams/v7-watchdog-expired-backoff-cleanup.md` (SW-459 fix report)
- `packages/shall-execute/test/runWatchdog.expiredBackoffCleanup.test.js` (SW-459, 8 regression tests — read for coverage only, not copied)
- `packages/shall-execute/src/runWatchdog.js` (fixed source, commit `7e35e6f6`)
- `docs/implementation/workstreams/v7-watchdog-low-observations-validation.md` (SW-456 validation that raised W456-F1)
- `packages/shall-execute/test/runWatchdog.lowObservations.validation.test.js` (SW-459's added W456-F1 probe)
- `git diff 61eb5410..cc761533 -- packages/shall-execute/src/runWatchdog.js` (the 5-line fix review)
- `reports/evidence/v7-watchdog-low-observations-validation-2026-12-23.json` and `reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json` (prior evidence shape and fingerprint context)
- Existing watchdog tests executed read-only (not edited): `runWatchdog.test.js`, `runWatchdog.quotaRetry.test.js`, `runWatchdog.precedenceCleanup.test.js`, `runWatchdog.lowObservations.validation.test.js`, `runWatchdog.expiredBackoffCleanup.test.js`

## 3. Independent method

The validation test file was authored from the W456-F1 description, the SW-459
report and the reducer source/diff — not from the SW-459 regression file. It
uses its own run id, provider names, policy shape, sequence numbers and fixture
values: `T0 = 1_700_000_000`, run
`w463-independent-expired-backoff-validation`, providers `provider-alpha` /
`provider-beta` / `provider-gamma`, `baseBackoffMs: 1500`, `backoffFactor: 2`,
`maxRetriesPerRun: 2`, `globalRetryBudget: 2`, `maxReassignments: 1`,
`repeatedFailureThreshold: 2`, heartbeat/no-progress timeouts 600 000 ms and
circuit thresholds 50 (except where a test lowers one threshold).

The shared ladder is: first transient failure at `T0+10` -> `continue`
(`healthy`); failure at `T0+20` -> `repeated_failure` -> `retry` attempt 1
(`delayMs: 1500`, `nextRetryAt: T0+1520`, budget `{2,1,1}`); failure at the
exact expiry `T0+1520` -> `retry` attempt 2 (`delayMs: 3000`,
`nextRetryAt: T0+4520`, budget `{2,2,0}`); failure at `T0+4520` (or later) ->
the terminal blocked escalation.

- **Baseline equivalence.** For the terminal escalation tests the same
  observation is applied to an otherwise identical clone whose
  `state.runs[RUN_ID].backoff` was already `null`. Serialized decision, state
  and events must be byte-for-byte equal. This isolates the cleanup as the only
  effect and proves action/reason/guidance/budget/retries/events did not change.
- **Retry-denial gates.** Each gate is exercised independently: `maxRetriesPerRun`
  exhausted with shared budget left (`maxRetriesPerRun:1`, budget `4`); shared
  budget exhausted with per-run retries left (`maxRetriesPerRun:5`, budget `1`);
  a shared budget unit consumed by **another run** (`maxRetriesPerRun:5`,
  budget `2`); an open **run** circuit (`runFailureThreshold:3`); an open
  **provider** circuit (`providerFailureThreshold:3`).
- **Expiry boundary.** Terminal escalation is asserted at `at === nextRetryAt`;
  waiting is asserted one millisecond before expiry while retries and budget are
  already exhausted. The retry-eligible case also uses the exact expiry boundary.
- **Safe reassignment.** Two cases: retry denied by `maxRetriesPerRun` while the
  shared budget and every reassign gate still pass; and retry denied by an open
  provider circuit while a checkpoint + distinct alternate provider still pass.
- **Purity.** A deep-frozen state and deep-frozen observation are driven twice
  for the escalate, wait, retry and reassign branches: JSON snapshots must be
  unchanged, returned state must be a new object, and serialized
  state/decision/events must match across repeats. A static token scan of
  `runWatchdog.js` asserts no import declarations and no clock/random/IO/process
  surface.
- **Negative controls.** (a) An in-test broken caller lets the reducer run and
  then re-attaches the prior expired `run.backoff` onto the returned state; the
  detector must report `run_backoff_not_cleared` for every retry-denial gate
  while the fixed result reports `[]`. (b) An over-clear broken caller nulls a
  still-future schedule on the wait path; the detector must report
  `future_backoff_changed`. Both doubles exist only in the test process; no
  product source is mutated.
- **Pre-fix sensitivity (temporary).** The same 14 tests were run in a transient
  `/tmp` tree against `packages/shall-execute/src/runWatchdog.js` from
  `61eb5410` (before fix `7e35e6f6`). They fail **9 of 14** there (exit 1).
  The temporary tree was removed; the worktree source was untouched. Separately,
  for the base ladder, pre-fix and fixed `decision` JSON and `events` JSON were
  byte-identical, and pre-fix state equalled fixed state after stripping only
  `state.runs[RUN_ID].backoff` (pre-fix retained
  `{attempt:2,delayMs:3000,scheduledAt:T0+1520,nextRetryAt:T0+4520}`; fixed is
  `null`).

## 4. Verified claims (all PASS on fixed base `cc761533`)

| ID | Claim | Independent result |
|---|---|---|
| W463-C1 | On retry-exhausted, blocked-`safe_reassignment` escalation at the exact expiry boundary, only `run.backoff` is cleared and everything else equals the no-backoff baseline. | **PASS** — attempt 2 `nextRetryAt:T0+4520`, retriesUsed 2, budget `{2,2,0}`; failure at `T0+4520`: `condition:repeated_failure`, `action:escalate`, `reason:checkpoint_missing`, `severity:critical`, decision/state/lastDecision backoff `null`, blocked reasons `[checkpoint_missing,global_retry_budget_exhausted,alternate_provider_required]`, guidance `[capture_checkpoint_before_reassignment,preserve_checkpoint,escalate_to_owner]`, retriesUsed 2, reassignmentsUsed 0, provider/epoch unchanged, budget `{2,2,0}`, events exactly `[watchdog.escalated]`. Serialized decision, state and events equal the no-backoff baseline. |
| W463-C2a | `maxRetriesPerRun` alone denies retry (shared budget left): expired backoff clears, budget/retry counters are untouched. | **PASS** — `maxRetriesPerRun:1`, budget `{4,1,3}`; failure at `T0+2000`: escalate `checkpoint_missing`, blocked `[checkpoint_missing,alternate_provider_required]`, state backoff `null`, retriesUsed 1, reassignmentsUsed 0, epoch 1, budget `{4,1,3}`, events exactly `[watchdog.escalated]`; baseline equality PASS. |
| W463-C2b | Global shared budget alone denies retry (per-run retries left): expired backoff clears, retriesUsed stays 1 and budget stays exhausted. | **PASS** — `maxRetriesPerRun:5`, budget `{1,1,0}`; failure at `T0+2000`: escalate `checkpoint_missing`, blocked reasons include `global_retry_budget_exhausted`, state backoff `null`, retriesUsed 1, reassignmentsUsed 0, budget `{1,1,0}`, events exactly `[watchdog.escalated]`; baseline equality PASS. |
| W463-C2c | An open run circuit denies retry: expired backoff clears, retries/budget unchanged and `run_circuit_open` remains the reason. | **PASS** — `runFailureThreshold:3`; third failure opens the run breaker: escalate `run_circuit_open`, `decision.circuits.run.state:open`, provider closed, blocked reasons `[run_circuit_open,checkpoint_missing,alternate_provider_required]`, state backoff `null`, retriesUsed 1, budget `{2,1,1}`, events `[watchdog.circuit_opened,watchdog.escalated]` (circuit `run`); baseline equality PASS. |
| W463-C2d | An open provider circuit denies retry: expired backoff clears, retries/budget unchanged and the blocked reassignment reason is reported. | **PASS** — `providerFailureThreshold:3`; escalate `checkpoint_missing`, provider circuit open / run circuit closed, blocked reasons `[checkpoint_missing,alternate_provider_required]`, state backoff `null`, retriesUsed 1, budget `{2,1,1}`, events `[watchdog.circuit_opened,watchdog.escalated]` (circuit `provider`); baseline equality PASS. |
| W463-C2e | A shared retry-budget unit consumed by another run denies retry for this expired-schedule run; the other run is untouched. | **PASS** — run B retries attempt 1 (budget `{2,1,1}`); run A retries attempt 1 consuming the last unit (`{2,2,0}`); run B failure at `T0+2000`: escalate `checkpoint_missing`, blocked `[checkpoint_missing,global_retry_budget_exhausted,alternate_provider_required]`, state backoff `null`, B retriesUsed 1 / reassignmentsUsed 0 / epoch 1, budget `{2,2,0}`, events exactly `[watchdog.escalated]`; run A's record and its provider breaker are unchanged before/after B's cleanup. |
| W463-C3 | A still-future backoff is preserved while waiting, including with retries and budget exhausted; no extra retry/budget unit. | **PASS** — attempt 1 at `T0+700` (remainingMs 820) and again at `T0+1500` (remainingMs 20): `wait`/`backoff_pending`, state backoff unchanged, retriesUsed 1, budget `{2,1,1}`, no retry event; second consecutive wait emits no new event. Attempt 2 at `T0+4519` (1 ms before `nextRetryAt`): `wait`/`backoff_pending` with `{attempt:2,delayMs:3000,nextRetryAt:T0+4520,remainingMs:1}`, state backoff unchanged, retriesUsed 2, budget `{2,2,0}`, no retry/escalate event. |
| W463-C4 | A retry-eligible expiry at the exact boundary schedules the next attempt and replaces the expired backoff instead of clearing it. | **PASS** — attempt 1 at `T0+1520`: `retry`/`backoff_scheduled`, decision backoff `{attempt:2,delayMs:3000,nextRetryAt:T0+4520,remainingMs:3000}`, state backoff `{attempt:2,delayMs:3000,scheduledAt:T0+1520,nextRetryAt:T0+4520}`, retriesUsed 2, budget `{2,2,0}`, events exactly `[watchdog.retry_scheduled]` with attempt 2 / retryBudgetRemaining 0. |
| W463-C5a | Safe reassignment still works when `maxRetriesPerRun` denies retry: reassign/safe_reassignment, provider switch, epoch bump, budget unit, no stale backoff. | **PASS** — `maxRetriesPerRun:1`, budget `{4,1,3}`; failure at `T0+2000` with checkpoint + alternate: `reassign`/`safe_reassignment` to `provider-beta`, decision reassign exactly `{allowed:true,reason:safe_reassignment,blockedReasons:[],fromProvider:provider-alpha,toProvider:provider-beta,checkpointId:cp-validation-reassign-max-retries,invalidatePreviousWorker:true,ownershipEpoch:2}`, state backoff `null`, retriesUsed 1, reassignmentsUsed 1, epoch 2, budget `{4,2,2}`, secondary breaker `{0,null}`, events `[watchdog.reassign_requested]`. |
| W463-C5b | Safe reassignment still works when an open provider circuit denies retry: reassign wins and pre-switch circuit evidence stays visible. | **PASS** — `providerFailureThreshold:3`, `maxRetriesPerRun:5`, budget `{4,1,3}`; failure at `T0+2000` with checkpoint + alternate: `reassign`/`safe_reassignment` to `provider-beta`, `diagnostics.circuitsBeforeRecovery.provider.state:open` / run closed, post decision both closed, state backoff `null`, retriesUsed 1, reassignmentsUsed 1, epoch 2, budget `{4,2,2}`, events `[watchdog.circuit_opened,watchdog.reassign_requested]`, no retry/escalate. |
| W463-C6 | Purity: deep-frozen state and observation survive each branch unchanged, repeated application is deterministic, reducer source has no import/clock/random/IO surface. | **PASS** — escalate, wait, retry and reassign scenarios with deep-frozen state + observation: JSON snapshots before/after equal, returned state is a new object, repeated serialized state/decision/events equal; static source scan finds no import declaration and none of `Date.now`, `new Date`, `Math.random`, `setTimeout`, `setInterval`, `setImmediate`, `process.`, `fetch(`, `require(`, `child_process`, `node:` builtins. |
| W463-C7 | Negative control: a broken caller that re-attaches the prior expired schedule after terminal escalation is detected for every retry-denial gate; fixed result is clean. | **PASS** — for all five terminal cases (max+shared, max only, budget only, run circuit, provider circuit): fixed detector result `[]`; broken result `['run_backoff_not_cleared']`; broken decision JSON equals fixed decision; broken state retains the prior expired schedule and differs from fixed state. |
| W463-C8 | Negative control (over-clear): a broken caller that nulls a still-future schedule on the wait path is detected, fixed wait is clean. | **PASS** — fixed wait detector `[]`; broken wait detector `['future_backoff_changed']`; fixed state keeps the prior schedule, broken state has `backoff:null` and differs serialized. |
| W463-C9 | The hardened terminal state stays backoff-free on the next failure: still escalate, no wait/retry, retries and budget unchanged. | **PASS** — after escalation at `T0+4520`, failure at `T0+5000`: `repeated_failure` / `escalate` / `checkpoint_missing`, decision and state backoff `null`, retriesUsed 2, reassignmentsUsed 0, provider/epoch unchanged, budget `{2,2,0}`, no retry/wait event and no transition event (`events: []`). |

## 5. Verification results

| Check | Command | Result |
|---|---|---|
| New independent validation test | `node --test packages/shall-execute/test/runWatchdog.expiredBackoffCleanup.validation.test.js` | **14 tests · pass 14 · fail 0 · skipped 0 · exit 0** |
| All six watchdog test files (incl. new validation) | `node --test packages/shall-execute/test/runWatchdog.expiredBackoffCleanup.test.js packages/shall-execute/test/runWatchdog.expiredBackoffCleanup.validation.test.js packages/shall-execute/test/runWatchdog.lowObservations.validation.test.js packages/shall-execute/test/runWatchdog.precedenceCleanup.test.js packages/shall-execute/test/runWatchdog.quotaRetry.test.js packages/shall-execute/test/runWatchdog.test.js` | **60 tests · pass 60 · fail 0 · skipped 0 · exit 0** |
| Full shall-execute package (includes new validation file) | `npm test --workspace @shall/shall-execute` | **149 tests · pass 148 · fail 0 · cancelled 0 · skipped 1 · todo 0 · exit 0** — the 1 skip is the existing vendor/cezar read-only test: `vendor/cezar` submodule is not initialized in this checkout |
| Pre-fix sensitivity (temporary `/tmp` tree) | same 14 tests copied next to `git show 61eb5410:packages/shall-execute/src/runWatchdog.js` | **14 tests · pass 5 · fail 9 · exit 1** — failing: C1, C2a-e, C6, C7, C9; passing (unchanged controls): C3 wait, C4 retry-eligible expiry, C5a/C5b safe reassign, C8 over-clear control. Temp tree removed; worktree source untouched. |
| Pre-fix vs fixed decision/events (base ladder) | compare `decision`/`events` JSON and state with only `run.backoff` stripped | **decisionEqual true · eventsEqual true · stateEqualAfterStrippingBackoff true** — pre-fix state retained attempt 2 (`nextRetryAt:T0+4520`), fixed state backoff `null` |
| Secret scan (current tree, includes new files) | `npm run secret-scan` | **passed — 0 findings**, tracked text files count recorded in the evidence JSON |
| Supplementary older SW-434 validation (not required, out of scope) | `node --test apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | **13 tests · pass 12 · fail 1 · exit 1** — only failure is the pre-existing evidence-JSON fingerprint pin for `packages/shall-execute/src/runWatchdog.js`: pinned bytes 44741 vs live 45352 after SW-459. Not refreshed (see §6–§7). |

The full **workspace** suite was not re-run for this validation; the assignment
requested full package tests and the secret scan. No green workspace claim is
made.

## 6. Findings

**No blocking, medium, high or low findings against the SW-459 fix.** W456-F1
is fixed and independently reproduced at base `cc761533`.

Non-blocking notes (not findings against the fix, not modified by this task):

- The older SW-434 validation
  (`apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js`) is red
  on 1 of 13 tests because its evidence JSON pins `runWatchdog.js` at 44 741
  bytes while the live fixed source is 45 352 bytes after SW-459. SW-459 already
  documented this stale pin; it is pre-existing at base and outside this
  validation's file scope. Evidence JSON fingerprints were not refreshed.
- The SW-456 validation report's W456-F1 row is a historical snapshot; the
  W456-F1 probe added to its validation test by SW-459 passes at this base.
- The new evidence JSON is a snapshot of fingerprints at base `cc761533`; it is
  not a CI gate and becomes stale if later commits touch those files.

## 7. Limits

- Pure deterministic reducer fixtures only: no live provider/quota response,
  worker, tool, network, database, scheduler, UI or timer was exercised.
- Only the pure reducer was exercised. No `v7Runtime` caller path, caller-side
  dispatch, alerting or persistence behavior is claimed.
- The negative controls are in-test broken-caller doubles; no product source
  was mutated. The pre-fix sensitivity check used a temporary `/tmp` copy of
  `61eb5410` source and was removed afterwards.
- The full workspace test suite was not re-run; only the full
  `packages/shall-execute` package suite, all six watchdog test files, the
  supplementary older validation run and the secret scan were run.
- Existing evidence JSON pins (including the SW-434 validation's
  `runWatchdog.js` fingerprint) were not refreshed; that older test remains red
  on its stale fingerprint pin as documented by SW-459 and above.
- The branch was not merged, rebased or pushed. The validation commit SHA is
  reported to the Lead in the completion message and is not embedded here (a
  file cannot contain its own commit hash).
- This is an independent fixture validation of the SW-459 fix; it is not a
  merge, not a full workspace qualification and not self-certification.
