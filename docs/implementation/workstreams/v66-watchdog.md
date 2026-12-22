# V6.6 / V7 B4 — Run watchdog: bounded backoff, retry budget, circuit breakers

**Status:** BUILT · FIXTURE_TESTED — pure deterministic state machine + fake-clock tests; **no app.js, scheduler, `index.js` or migration change, no UI change** (Lead follow-up wiring is required).
**Branch:** `swarm/v66-watchdog` · **Base:** `cc1fc62` · **As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0
**Timeline:** tree-5b69afa374319480 · task `b4-reliability`

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `packages/shall-execute/src/runWatchdog.js` | NEW — pure deterministic watchdog reducer + helpers |
| `packages/shall-execute/test/runWatchdog.test.js` | NEW — 17 fake-clock tests (all scenarios below) |
| `docs/implementation/workstreams/v66-watchdog.md` | This handoff |

> **Note:** `packages/shall-execute/src/index.js` was not modified (read-only scope for this slice). Until the Lead adds the re-export, import the module directly, e.g. `import { createWatchdogState, applyWatchdogObservation } from '@shall/shall-execute/src/runWatchdog.js'`.

---

## 2. What is implemented (B4 bullet 7)

- **Observations:** heartbeat, actual progress tokens, diff digest, tool calls (cumulative and/or incremental), token usage, failure signature, success, checkpoint, side-effect state, alternate provider, reassign permission. Every timestamp comes from the caller via `observation.at` (fake clock); the module never reads a clock, uses randomness, timers, fs, network or process signals.
- **Classification** (priority order, highest first — `CONDITION_PRIORITY`):
  `token_cap_exceeded` → `heartbeat_lost` → `runaway_tool_loop` → `repeated_failure` → `stalled` → `repeated_diff`.
  When no adverse condition fires, the run is `healthy`; if the run has outlived `noProgressTimeoutMs` but is still producing progress tokens it is classified `long_build` and gets `continue` (a long build is never a stall).
- **Bounded backoff:** deterministic 1-based exponential `boundedBackoffMs(attempt, policy)` = `min(maxBackoffMs, floor(baseBackoffMs * backoffFactor^(attempt-1)))`. Retry scheduling consumes 1 retry count and 1 global retry budget unit; a pending backoff produces `action: 'wait'` and consumes nothing.
- **Checkpoint recommendation:** every adverse condition sets `decision.checkpoint.recommended = true` with a reason. Crossing `tokenCap * tokenWarnRatio` while otherwise healthy also recommends a checkpoint (`reason: 'token_warning'`, severity `warning`, action `continue`).
- **One safe reassignment where allowed:** after retries are exhausted or circuits block retry, the watchdog evaluates a single reassignment. It is allowed only when all of: `< maxReassignments` (default 1), caller reports `reassignAllowed !== false`, the **run** circuit is not open, the side-effect state is safe (`none`/`reconciled`), a **confirmed checkpoint** is available, global retry budget remains, a distinct `alternateProvider` is reported and that provider's circuit is not open. On `action: 'reassign'` the decision carries `fromProvider`, `toProvider`, `checkpointId`, `invalidatePreviousWorker: true`, and the incremented `ownershipEpoch`; the run's provider switches to the alternate.
- **Escalation with diagnostics:** if no automatic recovery is allowed, `action: 'escalate'`, `severity: 'critical'`, and `diagnostics` carries triggered conditions, evidence counters, thresholds, per-provider/per-run circuits before and after recovery, `blockedReasons`, global retry budget and operator `guidance`.
- **Global retry budget:** one shared counter in the coordinator state (`retryBudget: { limit, used, remaining }`). **Both** a scheduled retry and a reassignment consume one unit. Zero remaining blocks retries and reassignments for every run (`global_retry_budget_exhausted`).
- **Circuit breakers:** per-provider and per-run breakers driven by `observation.failure` (bumps consecutive failures) and `observation.success === true` (resets/closes). Threshold + cooldown give `closed → open → half_open`; an open circuit blocks automatic recovery for the current condition; a half-open circuit allows a probe retry (`reason: 'retry_probe_after_half_open'`); a failure during half-open re-opens for a fresh cooldown; a success closes both breakers. A circuit never stops an actively progressing run by itself (`condition: 'healthy'`, `action: 'continue'`).
- **Never kill or duplicate external side effects:** the action vocabulary is `continue | retry | wait | reassign | escalate | ignore`. There is no kill action. While `sideEffectState` is `in_flight`, `uncertain` or `quarantined` the watchdog skips **both** retry and reassignment and escalates (`reason: 'side_effect_<state>'`) with `guidance` (`do_not_retry_or_reassign_until_side_effects_are_reconciled`, `inspect_remote_state`, `preserve_checkpoint`, `escalate_to_owner`). A checkpoint alone is not sufficient. Only `none` and `reconciled` are safe.
- **Structured outputs:** every call returns `{ state, decision, events }`; decisions and events are plain JSON with stable schemas (`shall.watchdog.decision.v1`, `shall.watchdog.event.v1`).

---

## 3. Public API (`packages/shall-execute/src/runWatchdog.js`)

```js
import {
  createWatchdogState,            // (policyOverrides?) -> coordinator state
  applyWatchdogObservation,       // (state, observation) -> { state, decision, events }  (pure; input state untouched)
  deserializeWatchdogState,       // (json|object) -> state (validated)
  serializeWatchdogState,         // (state) -> canonical JSON string (sorted keys)
  serializeWatchdogDecision,      // (decision) -> canonical JSON string
  stableStringify,                // canonical JSON for any JSON value
  boundedBackoffMs,               // (attempt, policyOverrides?) -> ms
  normalizeWatchdogPolicy,        // (overrides?) -> full policy; unknown keys throw
  RunWatchdog,                    // stateful facade: observe(obs), serialize(), static restore(str), .state
  // constants
  STATE_SCHEMA, DECISION_SCHEMA, EVENT_SCHEMA, CONDITION_PRIORITY,
  SIDE_EFFECT_STATES, SAFE_RECOVERY_SIDE_EFFECT_STATES, CIRCUIT_STATES,
  DEFAULT_WATCHDOG_POLICY,
} from './runWatchdog.js';
```

### 3.1 Observation fields

| Field | Type | Meaning |
|---|---|---|
| `seq` | positive int, required | Idempotency key within a run. Replaying the exact last observation returns the stored decision/state and emits no events. Reusing a seq with different content throws `watchdog/seq-conflict`. Older seq → `action: 'ignore'`, `reason: 'stale_observation'`, state unchanged. |
| `at` | finite ms number, required | Injected clock. Must be ≥ the previous observation's `at` for a newer seq (`watchdog/clock-regression`). |
| `runId` | non-empty string, required | Run identity. |
| `provider` | non-empty string, required on first obs | Current provider. Must match the run's provider afterwards (`watchdog/provider-mismatch`); it only changes through a watchdog reassignment decision. |
| `heartbeatAt` | ms ≤ `at`, optional | Last heartbeat. Omitted/undefined ⇒ `at` itself counts as a heartbeat. Only an explicit stale value can produce `heartbeat_lost`. Heartbeat does **not** reset the stall timer. |
| `progressTokens` | non-decreasing int, optional | Cumulative count of **actual** progress (completed checklist items, files written, test progress, build output milestones…). Only an increase resets the no-progress timer. First observation sets the baseline (not counted as an advance). |
| `diffDigest` | non-empty string or null, optional | Current diff digest; `null` clears. `sameDiffCount` starts at 1 on a new digest and increments only when the same digest is reported alongside new tool activity and **without** progress-token advancement. Digest change / progress advance / success reset the streak. |
| `toolCalls` | non-decreasing int, optional | Cumulative tool-call total (activity + loop-rate analysis). |
| `newToolCalls` | `[{ name, argsDigest? }]`, optional | Tool calls since the previous observation; appended to a sliding window (`toolLoopWindowMs`). |
| `tokensUsed` | non-decreasing int, optional | Cumulative tokens for the run. |
| `failure` | `null` or `{ signature, kind? }`, optional | `null` clears the failure streak. An object bumps consecutive identical-signature failures and both circuit breakers. Absent = no change. Single failure below threshold is not a condition. |
| `success` | boolean, optional | `true` clears failure/diff/tool-window streaks and resets both breakers (emits `circuit_closed`). |
| `checkpoint` | `null` or `{ id, at? }`, optional | Confirmed checkpoint (required for reassignment). |
| `sideEffectState` | `'none'｜'in_flight'｜'uncertain'｜'quarantined'｜'reconciled'`, optional | Latest external side-effect state. Only `none`/`reconciled` permit automatic recovery. Defaults to `none` — **callers must report in-flight/uncertain/quarantined work before any recovery is considered.** |
| `alternateProvider` | non-empty string or null, optional | Distinct provider offered for reassignment; remembered on the run. |
| `reassignAllowed` | boolean, optional (default `true`) | Caller/policy veto for reassignment. |

**Counters are cumulative for the run lifetime.** `progressTokens`, `toolCalls` and `tokensUsed` must not decrease (`watchdog/counter-regression`). After a reassignment the caller must keep reporting run-lifetime totals (or start a new `runId`).

### 3.2 Decision shape

```json
{
  "schema": "shall.watchdog.decision.v1",
  "runId": "run-1", "seq": 7, "at": 1006000, "provider": "provider-a",
  "condition": "stalled",
  "severity": "warning",
  "action": "retry",
  "reason": "backoff_scheduled",
  "checkpoint": { "recommended": true, "reason": "stalled", "available": false, "checkpointId": null },
  "backoff": { "attempt": 1, "delayMs": 1000, "nextRetryAt": 1007000, "remainingMs": 1000 },
  "reassign": null,
  "circuits": {
    "provider": { "state": "closed", "allowRequest": true, "probe": false, "failures": 0, "failureThreshold": 4, "openedAt": null, "nextProbeAt": null, "retryAfterMs": 0 },
    "run": { "state": "closed", "allowRequest": true, "probe": false, "failures": 0, "failureThreshold": 5, "openedAt": null, "nextProbeAt": null, "retryAfterMs": 0 }
  },
  "diagnostics": {
    "conditions": ["stalled"],
    "evidence": { "elapsedMs": 6000, "sinceHeartbeatMs": 0, "sinceProgressMs": 6000, "progressTokens": 10, "sameDiffCount": 0, "consecutiveFailures": 0, "lastFailureSignature": null, "tokensUsed": 0, "toolWindowCount": 1, "identicalToolRepeatCount": 1, "toolCallsTotal": 1, "sideEffectState": "none", "checkpointId": null, "alternateProvider": null, "reassignAllowed": true, "retriesUsed": 1, "reassignmentsUsed": 0, "ownershipEpoch": 1 },
    "retryBudget": { "limit": 4, "used": 1, "remaining": 3 },
    "thresholds": { "heartbeatTimeoutMs": 60000, "noProgressTimeoutMs": 300000, "repeatedDiffThreshold": 3, "repeatedFailureThreshold": 3, "maxToolCallsPerWindow": 30, "maxIdenticalToolCalls": 3, "tokenCap": 200000, "maxRetriesPerRun": 2, "maxReassignments": 1 },
    "circuitsBeforeRecovery": { "provider": {}, "run": {} },
    "blockedReasons": [],
    "guidance": []
  }
}
```

`action`: `continue` (healthy/long build/token-warning checkpoint) · `retry` (backoff scheduled) · `wait` (backoff pending; nothing consumed) · `reassign` (safe single reassignment) · `escalate` (operator action, diagnostics attached) · `ignore` (stale seq).
`condition`: `healthy` · `long_build` · `stalled` · `heartbeat_lost` · `repeated_diff` · `repeated_failure` · `runaway_tool_loop` · `token_cap_exceeded`.
`reassign` (when evaluated) = `{ allowed, reason, blockedReasons, fromProvider, toProvider, checkpointId, invalidatePreviousWorker, ownershipEpoch }`; `blockedReasons` is a deterministic list among: `reassign_limit_reached`, `reassignment_not_allowed`, `run_circuit_open`, `side_effect_<state>`, `checkpoint_missing`, `global_retry_budget_exhausted`, `alternate_provider_required`, `alternate_provider_circuit_open`. When reassignment is allowed: `reason: 'safe_reassignment'`, `invalidatePreviousWorker: true`, `ownershipEpoch` already incremented in state and in the decision. `reassign` is `null` when retries are still being scheduled and for token-cap escalations.

### 3.3 Events

Emitted only on transitions, in deterministic order; every event has `{ schema: 'shall.watchdog.event.v1', type, at, seq, runId, provider, data }`.

`watchdog.condition_detected` · `watchdog.recovered` · `watchdog.long_build_acknowledged` · `watchdog.checkpoint_recommended` · `watchdog.retry_scheduled` · `watchdog.retry_waiting` · `watchdog.reassign_requested` · `watchdog.escalated` · `watchdog.circuit_opened` · `watchdog.circuit_closed`.

`circuit_opened.data = { circuit: 'provider'|'run', key, failures, openedAt }`; `circuit_closed.data = { circuit, key, previousState, failures: 0 }`. Replaying the last observation emits `events: []` (callers must key their logs by `(runId, seq)` too).

### 3.4 Recovery ladder (order matters)

1. `token_cap_exceeded` → `escalate` (terminal for automatic recovery; no retry/reassignment; guidance `stop_further_provider_calls_for_this_run`, `preserve_checkpoint`, `escalate_to_owner`). Token warning below the cap → `continue` + checkpoint recommended.
2. `sideEffectState ∉ {none, reconciled}` → `escalate` with `reason: 'side_effect_<state>'`; **no retry and no reassignment**; evaluation lists blocked reasons.
3. Pending backoff (`at < nextRetryAt`) → `wait` (no budget/count consumed).
4. Retry allowed when `retriesUsed < maxRetriesPerRun` **and** `retryBudget.remaining > 0` **and** provider circuit ≠ `open` **and** run circuit ≠ `open` → increment `retriesUsed`, consume 1 budget, set `backoff = { attempt, delayMs, scheduledAt, nextRetryAt }`, `action: 'retry'`. A half-open circuit is allowed and is reported as `reason: 'retry_probe_after_half_open'`.
5. Else evaluate the single safe reassignment (conditions in §2). On success: switch `run.provider`, increment `reassignmentsUsed` and `ownershipEpoch`, clear backoff, consume 1 budget, `action: 'reassign'`.
6. Else `action: 'escalate'`, `reason` = first blocked reason (e.g. `checkpoint_missing`, `reassign_limit_reached`, `run_circuit_open`, `global_retry_budget_exhausted`, `alternate_provider_required`, `alternate_provider_circuit_open`), full diagnostics attached.

A healthy observation clears the pending backoff but **not** `retriesUsed`, `reassignmentsUsed` or the global budget (they bound the whole run lifetime; retry counts are not reset by reassignment).

---

## 4. Policy defaults (`DEFAULT_WATCHDOG_POLICY`, frozen; overrides validated; unknown keys throw `watchdog/invalid-policy`)

| Key | Default | Meaning |
|---|---|---|
| `heartbeatTimeoutMs` | `60000` | no heartbeat for ≥ this → `heartbeat_lost` |
| `noProgressTimeoutMs` | `300000` | no progress-token advance for ≥ this → `stalled`; also the “long build” horizon |
| `repeatedDiffThreshold` | `3` | same diff digest with tool activity & no progress advance → `repeated_diff` |
| `repeatedFailureThreshold` | `3` | consecutive identical failure signatures → `repeated_failure` |
| `toolLoopWindowMs` | `60000` | sliding tool-call window |
| `maxToolCallsPerWindow` | `30` | window length **>** this → `runaway_tool_loop` |
| `maxIdenticalToolCalls` | `3` | any `(name,argsDigest)` repeated **≥** this in window → `runaway_tool_loop` |
| `tokenCap` | `200000` | `tokensUsed ≥ tokenCap` → `token_cap_exceeded` |
| `tokenWarnRatio` | `0.8` | proactive checkpoint warning at `tokenCap * ratio` |
| `baseBackoffMs` / `backoffFactor` / `maxBackoffMs` | `1000` / `2` / `60000` | deterministic bounded exponential backoff |
| `maxRetriesPerRun` | `2` | per-run retry assignments (lifetime) |
| `maxReassignments` | `1` | safe reassignments per run |
| `globalRetryBudget` | `4` | shared retries + reassignments across all runs |
| `providerFailureThreshold` / `providerCooldownMs` | `4` / `60000` | per-provider breaker |
| `runFailureThreshold` / `runCooldownMs` | `5` / `120000` | per-run breaker |

Thresholds are inclusive for timeouts/diff/failure/token; tool rate uses `>`; identical-call repeat uses `≥`. `providerCooldownMs`/`runCooldownMs` may be `0` (immediate half-open). `tokenWarnRatio` must be in `(0, 1]`.

---

## 5. State & wiring notes (Lead follow-up — **not done in this slice**)

- Coordinator state is `{ schema: 'shall.watchdog.state.v1', policy, retryBudget: { limit, used, remaining }, runs: { [runId]: RunState }, providers: { [provider]: { failures, openedAt } } }`. It contains the last decision and last observation digest per run, so **replaying the last observation after `deserializeWatchdogState(serializeWatchdogState(state))` returns the original decision and emits no new events**.
- `applyWatchdogObservation` clones the input state (`JSON.parse(JSON.stringify(...))`), returns the new state and never mutates the previous one. `RunWatchdog` is a thin facade over the same reducer (`observe`, `serialize`, `RunWatchdog.restore`).
- **No scheduler/app wiring was added.** The Lead / w207 owner must in `app.js`/scheduler: create the coordinator state, persist it (existing metadata JSON is enough; this module has no DB dependency), build observations from the active run (clock, heartbeat, progress tokens, diff digest, tool calls, tokens, failure/success, checkpoint, side-effect state, alternate provider), apply decisions and emit events to the audit log. No migration or app.js change belongs to this slice.
- **When acting on a decision:** `reassign` is advisory: the caller must invalidate the previous worker's write authority (lease/ownership token using the decision's incremented `ownershipEpoch`) **before** dispatching from the checkpoint, and must not dispatch duplicate external side effects. `escalate` is not permission to kill anything: there is no kill action. Callers must reconcile `uncertain`/`quarantined` external actions before any retry.
- Optional Lead follow-up: re-export the new symbols from `packages/shall-execute/src/index.js` (existing file, not modified here).
- Suggested observation mapping: `progressTokens` should increment only for real progress (completed tool steps / verified file writes / test or build milestones); heartbeats/log lines alone must not increment it, or stalls will be masked. Report `failure` only for attempt-level failures you want classified and counted toward breakers; report `sideEffectState` truthfully before every recovery decision.

### Limits

- Pure in-memory state machine only: no timers, no dispatch, no retries attempted by this module, no persistence, no network/fs. It cannot itself kill, cancel or duplicate anything; it only returns decisions/events.
- Classification coverage for stalls relies on the caller supplying real progress tokens; if the caller never advances `progressTokens`, every long-running run will legitimately classify as `stalled` at `noProgressTimeoutMs`.
- Breakers are driven only by `observation.failure` / `observation.success` — an unreported failure cannot trip them.
- `reassign` requires the caller to name a distinct `alternateProvider`; the watchdog does not choose a provider.
- Retry/reassignment counters are run-lifetime and never reset automatically; after reassignment the caller keeps reporting cumulative counters for the same `runId`.
- Tests are fixture tests with a fake clock; no live provider/model/process was exercised. Not yet wired, therefore not end-to-end verified.

---

## 6. Verification (Node v24.15.0, fake clock; run from the worktree)

```bash
node --test packages/shall-execute/test/runWatchdog.test.js
# tests 17 · pass 17 · fail 0

node --test packages/shall-execute/test/*.test.js
# tests 106 · pass 105 · fail 0 · skipped 1  (full shall-execute package suite)

node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js   # canonical full suite (Makefile `test`)
# tests 2024 · pass 1992 · fail 0 · skipped 32 · cancelled 0 · exit 0 (75.6s)
```

`node_modules` was linked locally from the repository root **only** to run tests; the symlink is git-ignored/untracked and is not committed.

### Test coverage map (17 tests)

| Requirement | Test |
|---|---|
| healthy slow run / long build not stalled | “healthy long build: steady progress tokens keep a run healthy past the no-progress timeout” |
| stalled threshold (uses progress, not heartbeat) + backoff wait + retry exhaustion | “stall threshold uses actual progress, not heartbeat: retry, bounded backoff wait, then exhaustion” |
| heartbeat loss / heartbeat alone doesn’t reset stall | “a fresh heartbeat alone does not reset the stall timer; heartbeat loss is its own condition” |
| repeated identical diffs (and progress on same diff isn’t flagged) | “repeated identical diffs trigger after tool activity, but progress on the same diff does not” |
| repeated failures + different signature resets | “repeated identical failures trigger repeated_failure; a different signature resets the streak” |
| runaway tool loop (identical repeat + call-rate + window expiry) | “runaway tool loop: repeated identical calls or excessive call rate inside the window” |
| token cap (warn then terminal escalate, no budget burn) | “excessive token use warns at the ratio then escalates at the cap without consuming retry budget” |
| bounded backoff helper + policy validation | “boundedBackoffMs is deterministic and capped; policy validation rejects typos” |
| safe reassignment after checkpoint → exactly one, then escalate | “a confirmed checkpoint and safe side effects allow exactly one reassignment, then escalation” |
| reassignment vetoes (policy, no alternate, alternate circuit open) | “reassignment can be withheld by policy, a missing alternate provider, or an open alternate circuit” |
| global retry budget shared across runs + exhaustion | “the global retry budget is shared across runs and blocks retries and reassignments when exhausted” |
| provider circuit open / half-open probe / close on success | “provider circuit opens at the failure threshold, blocks retries, probes half-open, closes on success” |
| run circuit open blocks retry | “a run circuit opens after repeated failures and blocks retry even when the provider is healthy” |
| no retry/reassign with in-flight/uncertain/quarantined side effects; reconciled allows | “no retry or reassignment while external side effects are in flight, uncertain or quarantined” |
| stable serialization, idempotent decisions, rehydration, stale/seq-conflict | “state serialization is stable and replayed decisions are idempotent across rehydration” |
| validation errors, clock/counter regression, facade | “validation errors, clock regression, counter regression and the RunWatchdog facade” |
| no clock/randomness/timers/fs/network/process signals | “module source stays pure: no wall clock, randomness, timers, fs, network or process signals” |
