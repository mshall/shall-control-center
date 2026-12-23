# V7 watchdog low-observations independent validation — SW-456/P1-04/R05

> **Status:** INDEPENDENT_FIXTURE_TESTED — **PASS, no blocking findings.** W434-O1 and W434-O2 are confirmed fixed at base `611c45e7`; **no product source edits**.
> **Task:** `SW-456/P1-04/R05` · **Validated fix:** SW-448/P1-04 (`c81f31af409701fc9bbd7596c19b76493762c90c`)
> **Base:** `611c45e78bb88308e11bd32efdb04ac0abc286dc` · **Branch:** `swarm/v7-watchdog-low-observations-validation` · **Worktree:** `.worktrees/worker-456-watchdog-low-audit`
> **Timeline:** tree `tree-5b69afa374319480`, task `SW-456/P1-04/R05`
> **As Of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

**Verdict for the Lead:** the two SW-448 low-observation fixes hold under
independent fixtures. `token_cap_exceeded` and unsafe `sideEffectState`
precedence escalations clear a prior pending `state.runs[*].backoff`; recovery
decisions and their counters/budget are identical to the equivalent no-backoff
baseline. Unsafe guidance carries both reconciliation hints plus the primary
hints, while safe/normal guidance is unchanged. The quota non-retryable /
handoff policy and the negative control both behave as expected. One
out-of-scope, non-blocking residual state-hygiene observation is recorded in
§6; it does not affect W434-O1/O2.

## 1. Scope — NEW files only

| File | Content |
|---|---|
| `packages/shall-execute/test/runWatchdog.lowObservations.validation.test.js` | **NEW** — 9 independent `node:test` tests. |
| `docs/implementation/workstreams/v7-watchdog-low-observations-validation.md` | **NEW** — this report. |
| `reports/evidence/v7-watchdog-low-observations-validation-2026-12-23.json` | **NEW** — machine-readable claims, tests, findings, limits and fingerprints. |

No existing file was modified. `sourceEditsByValidation: 0`. No product source
(`runWatchdog.js`, `failover.js`, `v7Runtime.js`, `app.js`), existing test,
existing evidence JSON, report, package, lockfile or migration was edited. No
merge, rebase, push, server or background process is part of this work.

## 2. Inputs read (read-only)

- `docs/implementation/workstreams/v7-watchdog-low-observations.md` (SW-448 report)
- `docs/implementation/workstreams/v10-r05-watchdog-quota-validation.md` (SW-434 report; W434-O1/O2 recorded there)
- `reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json` (W434 observations)
- `packages/shall-execute/src/runWatchdog.js` (fixed source, commit `c81f31af`)
- `packages/shall-execute/test/runWatchdog.precedenceCleanup.test.js` (SW-448, 5 tests)
- `packages/shall-execute/test/runWatchdog.test.js` (17 tests)
- `packages/shall-execute/test/runWatchdog.quotaRetry.test.js` (6 tests)
- `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` (updated by SW-448)
- `packages/shall-router/src/failover.js` (real classifier; read, not modified)
- Git diff `c81f31af^..c81f31af` (fix review)

## 3. Independent method

The validation test file was authored from the W434 observations, the SW-448
report and the reducer itself — not copied from the SW-448 regression file. It
uses a different policy shape (2-failure threshold, 2 000 ms base backoff,
token cap 500), its own run ID, observation sequence and fixture values.

- The two-failure transient ladder is asserted first: `continue` at `T0+100`,
  then `retry` at `T0+200` (`attempt:1`, `delayMs:2 000`,
  `nextRetryAt:T0+2 200`, `retriesUsed:1`, budget `{2,1,1}`). Every precedence
  test starts from that **pending** schedule.
- For each precedence path the test compares its decision against the
  equivalent escalation driven from a **fresh state with no prior backoff**
  (same `at`, checkpoint, alternate provider and side-effect state). Recovery
  fields (`provider`, `condition`, `severity`, `action`, `reason`,
  `checkpoint`, `backoff`, `reassign`, conditions, blocked reasons, guidance,
  thresholds) must match; only history-dependent evidence is excluded.
- State hygiene is checked explicitly: `decision.backoff:null`,
  `state.runs[*].backoff:null`, `retriesUsed`, `reassignmentsUsed`, `provider`,
  `ownershipEpoch` and the shared `retryBudget` equal the pre-observation
  values; no `retry_scheduled` or `reassign_requested` event is emitted.
- Purity is tested with a deep-frozen state **and** deep-frozen observation,
  repeated twice, with byte-identical serialized state/decision, plus a static
  token scan of `runWatchdog.js` for import/clock/random/IO surface.
- Negative control: an in-test "broken caller" lets the reducer run and then
  re-merges the previous run record's `backoff` onto the new state. A detector
  must report `run_backoff_not_cleared`; the stale state must also change the
  next decision from `retry`/attempt 2 to `wait`/`backoff_pending`. The broken
  caller exists only in the test process; no product source is mutated.
- Sensitivity check (mutation): the same new test file was run in a temporary
  directory against the pre-fix `runWatchdog.js` from `c81f31af^`. It failed
  **6 of 9 tests** there (exit 1), while all 9 pass on the fixed base. The
  temporary directory was removed; the worktree source stayed untouched.

## 4. Verified claims (all PASS on fixed base `611c45e7`)

| ID | Claim | Independent result |
|---|---|---|
| W456-C1 | The real classifier gives `quota_exhausted` with `retryable:false` / `handoffRecommended:true` and `rate_limited` with `retryable:true`; condition priority puts token cap before non-retryable before the lower conditions. | **PASS** — asserted directly against `classifyProviderFailure`; safe states are exactly `none`/`reconciled`, unsafe states are `in_flight`/`uncertain`/`quarantined`. |
| W456-C2 | `token_cap_exceeded` precedence clears a pending `state.runs[*].backoff`, keeping its decision semantics and counters/budget unchanged. | **PASS** — 2-failure pending retry then quota+tokens at cap: `action:escalate`, `reason:token_cap_exceeded`, conditions `['token_cap_exceeded','non_retryable_failure']`, severity `critical`, `decision.backoff:null`, `reassign:null`, `state.backoff:null`, `retriesUsed:1`, `reassignmentsUsed:0`, provider/epoch unchanged, budget `{2,1,1}`, events only `condition_detected`+`escalated`. Recovery view equals the fresh no-backoff baseline; safe token-cap guidance is `[stop_further_provider_calls_for_this_run,preserve_checkpoint,escalate_to_owner]`. |
| W456-C3 | Unsafe `sideEffectState` precedence clears a pending backoff for all three unsafe states and leaves the decision/counters/budget intact. | **PASS** — loop over `in_flight`, `uncertain`, `quarantined`: condition `non_retryable_failure`, `action:escalate`, `reason:side_effect_<state>`, `decision.backoff:null`, `state.backoff:null`, exact `reassign` with `allowed:false` and `blockedReasons:[side_effect_<state>]`, `retriesUsed:1`, `reassignmentsUsed:0`, budget `{2,1,1}`, provider/epoch unchanged, same two events and no retry/reassign event. Recovery view equals the fresh baseline. |
| W456-C4 | Token cap plus an unsafe `sideEffectState` keeps token-cap precedence, clears the pending backoff and emits both hint families. | **PASS** — `quarantined` + tokens at cap after pending retry: condition/reason `token_cap_exceeded`, conditions `['token_cap_exceeded','non_retryable_failure']`, `reassign:null`, backoff null in decision and state, retries/budget unchanged, guidance `[do_not_retry_or_reassign_until_side_effects_are_reconciled,inspect_remote_state,stop_further_provider_calls_for_this_run,preserve_checkpoint,escalate_to_owner]`. Recovery view equals the fresh baseline. |
| W456-C5 | Unsafe quota/token-cap guidance includes `do_not_retry_or_reassign_until_side_effects_are_reconciled` and `inspect_remote_state` plus the primary hints; safe/normal guidance is not cluttered. | **PASS** — unsafe quota guidance is `[do_not_retry_or_reassign_until_side_effects_are_reconciled,inspect_remote_state,do_not_retry_failure,handoff_recommended,preserve_checkpoint,escalate_to_owner]`; healthy/continue and safe retry guidance is `[]`; safe quota escalation/reassign, reconciled reassign and safe token cap contain no side-effect hint. |
| W456-C6 | The quota non-retryable/handoff policy is unchanged: first quota may safely reassign once, later quotas escalate without retry, blocked and `handoffRecommended:false`/omitted handoff paths escalate, and repeated quotas never retry. | **PASS** — first quota with checkpoint+alternate reassigns to secondary (`ownershipEpoch:2`, `retriesUsed:0`, `reassignmentsUsed:1`, budget `{2,1,1}`, `reassign_requested`, no retry); second quota escalates `handoff_recommended` with blocked reasons `[reassign_limit_reached,alternate_provider_required]`; blocked handoff escalates `handoff_recommended`; explicit `handoffRecommended:false` and omitted handoff escalate `non_retryable_failure` with `reassign:null`; four repeated no-handoff quotas stay `non_retryable_failure` with `retriesUsed:0`, budget `{2,0,2}`, zero retry events and no `handoff_recommended` hint. |
| W456-C7 | Ordinary non-quota unsafe guidance still starts with the same two hints and existing order. | **PASS** — repeated failure + `uncertain` after a pending retry escalates `side_effect_uncertain` with guidance `[do_not_retry_or_reassign_until_side_effects_are_reconciled,inspect_remote_state,preserve_checkpoint,escalate_to_owner]` and clears the pending state backoff. |
| W456-C8 | Purity preserved: frozen inputs are untouched, positive cases are deterministic, reducer source has no import/clock/random/IO surface. | **PASS** — deep-frozen pending state + deep-frozen observation for token cap, token cap+quarantined and each unsafe state; JSON snapshots before/after equal, two applications yield identical serialized state/decision/events, input reference is not returned; static scan clean. |
| W456-C9 | Negative control: a deliberately broken caller that re-applies the prior backoff is detected, and the leftover schedule has an observable consequence. | **PASS** — the hygiene detector returns `[]` on the fixed result and `['run_backoff_not_cleared']` on the broken state for both unsafe and token-cap paths. After `reconciled` + a later condition before the old `nextRetryAt`, fixed state retries attempt 2 (`delayMs:4 000`, `nextRetryAt:T0+5 000`, budget `{2,2,0}`) while broken state returns `wait`/`backoff_pending` with the stale attempt-1 schedule. |

## 5. Verification results

| Check | Command | Result |
|---|---|---|
| New independent test | `node --test packages/shall-execute/test/runWatchdog.lowObservations.validation.test.js` | **9 tests · pass 9 · fail 0 · skipped 0 · exit 0** |
| Targeted watchdog suite | `node --test packages/shall-execute/test/runWatchdog.test.js packages/shall-execute/test/runWatchdog.quotaRetry.test.js packages/shall-execute/test/runWatchdog.precedenceCleanup.test.js` | **28 tests · pass 28 · fail 0 · skipped 0 · exit 0** |
| Full shall-execute package (includes new file) | `npm test --workspace @shall/shall-execute` | **126 tests · pass 125 · fail 0 · cancelled 0 · skipped 1 · exit 0** (the 1 skip is the existing vendor/cezar test: submodule not initialized in this checkout) |
| Secret scan | `npm run secret-scan` | **passed — 0 findings** (current tree, includes the three new files; exact tracked-file count recorded in the evidence JSON) |
| Mutation check against pre-fix source | same new test copied to a temp tree with `runWatchdog.js` from `c81f31af^` | **9 tests · pass 3 · fail 6 · exit 1** — the test is sensitive to the actual fix; temp tree removed, no worktree edit |
| SW-434 updated validation (supplementary) | `node --test apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | 13 tests · pass 12 · fail 1 — the SW-448 `fixed low observations` test passes; the remaining failure is the pre-existing evidence fingerprint pin for `runWatchdog.js` (stale after SW-448; documented in the SW-448 report, not caused by this validation) |

The full **workspace** suite was not re-run for this validation; the assignment
requested the full package suite and the secret scan. The SW-448 report records
the workspace suite as not green because of pre-existing failures and stale
evidence pins; this report makes no claim that the workspace suite is green.

## 6. Findings

**No blocking, medium or high findings.** W434-O1 and W434-O2 are fixed and
independently reproducible at base `611c45e7`.

| ID | Severity | Status | Finding |
|---|---|---|---|
| W456-F1 | Low (state hygiene, **out of W434-O1/O2 scope**) | Open pre-existing residual; not fixed (validation only) | An **expired** retry schedule can remain in `state.runs[*].backoff` on the retry-exhausted `safe_reassignment`-blocked escalation path at `runWatchdog.js:935`. After retries 1 and 2 (`nextRetryAt:T0+6 200`) and a failure at `T0+7 000`, `decision.backoff` is `null` and action is `escalate` (`reason:'checkpoint_missing'`), `retriesUsed:2`, budget `{2,2,0}`, but `state.runs[RUN_ID].backoff` still holds attempt 2. Because `nextRetryAt <= lastAt <= at`, the `run.backoff && at < nextRetryAt` wait branch can never fire from it, so there is **no pending retry and no safety impact**; W434-O1 is specifically about clearing a **prior pending** schedule on token-cap/unsafe precedence, which passes. Optional follow-up: clear `run.backoff` in that final blocked-reassignment escalation branch too. |

Additional notes (not findings against SW-448):

- SW-434's validation suite still has one stale fingerprint failure for
  `runWatchdog.js`; SW-448 documented this as out of its file scope and did not
  refresh the SW-434/SW-417 evidence JSONs. This validation did not edit them.
- The new evidence JSON is a snapshot of fingerprints at base `611c45e7`; it is
  not a CI gate and will become stale if later commits touch those files.

## 7. Limits

- Pure deterministic fixtures only: no live provider/quota response, worker,
  tool, network, database, scheduler, UI or timer was exercised.
- The negative control is an in-test broken caller double; no product source
  was mutated. Its detector targets the terminal precedence escalation
  invariants (action escalate, backoff cleared, counters/budget unchanged).
- Only the pure reducer + real classifier were exercised. The `v7Runtime`
  caller path was not driven, and no caller-side dispatch behavior is claimed.
- The full workspace test suite was not re-run; only the full
  `packages/shall-execute` package suite, targeted watchdog suites, the
  supplementary SW-434 validation and the secret scan were run.
- Branch base `611c45e7` already contains the merged SW-448 fix commit
  `c81f31af`; validation commit hash is reported by the worker to the Lead and
  is recorded in its completion message (a file cannot contain its own commit
  hash).
- This is an independent fixture validation of the low-observation fix; it is
  not a merge, not a full workspace qualification and not self-certification.
