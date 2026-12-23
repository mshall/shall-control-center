# V7 P00b / SW-425 P1-04 R05 — watchdog quota retry policy fix (G-W417-5)

**Status:** BUILT · FIXTURE_TESTED (pure watchdog + failover-classifier tests) · **full suite not green — see §6** · no live provider/worker run, no app.js/v3-client change, no scheduler wiring claim.
**Task:** SW-425/P1-04/R05 · **Tree:** tree-5b69afa374319480
**Branch:** `swarm/v7-p00b-watchdog-quota-retry` · **Base:** `8425a326` · **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0

## 1. Finding and root cause

w417 finding **G-W417-5** compared two pure modules:

- `packages/shall-router/src/failover.js` → `classifyProviderFailure()` returns
  `quota_exhausted` with `retryable: false`, `handoffRecommended: true`.
- `packages/shall-execute/src/runWatchdog.js` only accepted
  `failure: { signature, kind }`. It never received the classifier's
  retryability/handoff flags, so once `repeated_failure` fired it scheduled the
  normal two retries (1000 ms, 2000 ms) before escalating.

The classifier was already correct and was **not changed**. The defect was the
watchdog observation/recovery contract ignoring the classifier's policy.

## 2. Files changed (scoped)

| File | Change |
|---|---|
| `packages/shall-execute/src/runWatchdog.js` | Fix + docs/comments in the pure reducer. |
| `packages/shall-execute/test/runWatchdog.quotaRetry.test.js` | **NEW** regression test — 6 tests. |
| `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | Minimal w417 defect-fixture/assertion update (G-W417-5) and honest re-mapping. |
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` | Refreshed mapping facts, strict-report digest/counts, source fingerprints, amendment note; still verdict `fail`. |
| `docs/implementation/workstreams/v7-watchdog-quota-retry.md` | This handoff. |

No `app.js`, `v3-client`, scheduler, failover source, migration, or UI file was
touched. `docs/implementation/workstreams/v10-r05-additional-fault-evidence.md`
is left as the historical w417 document; this doc supersedes its G-W417-5 open
finding.

## 3. Fix

`observation.failure` now accepts two optional booleans in addition to
`signature` / `kind`:

```js
failure: {
  signature, kind,
  retryable: classification.retryable,             // optional boolean
  handoffRecommended: classification.handoffRecommended, // optional boolean
}
```

- Non-boolean values throw `watchdog/invalid-observation`.
- Flags are kept across an omitted-flag observation of the **same failure
  streak** (a later observation without the fields cannot re-enable retry),
  reset on a different signature, `failure: null`, real progress, or success.
  The latest explicit classification governs within a streak.
- A `retryable: false` failure adds condition **`non_retryable_failure`** to
  `CONDITION_PRIORITY` (after `token_cap_exceeded`, before `heartbeat_lost`)
  **as soon as the first classified failure is observed**, not after the
  repeated-failure threshold. No retry is scheduled and no retry budget is
  consumed.

Recovery ladder for `non_retryable_failure` (after the existing token-cap and
unsafe-side-effect guards, before any backoff wait/retry):

| Classifier flags | Gate result | Decision |
|---|---|---|
| `retryable:false`, `handoffRecommended:true` | safe reassignment gates pass (checkpoint, distinct alternate, safe side effects, circuits, unused reassignment slot, remaining global budget) | `action:'reassign'`, `reason:'handoff_recommended'`; consumes one shared budget unit as any reassign does; `ownershipEpoch` increments; `retry_scheduled` is never emitted |
| `retryable:false`, `handoffRecommended:true` | any reassignment gate blocks | `action:'escalate'`, `reason:'handoff_recommended'`, `reassign.blockedReasons` explains the gate |
| `retryable:false`, `handoffRecommended:false` | n/a | `action:'escalate'`, `reason:'non_retryable_failure'`, `reassign:null` |
| `retryable:true` (e.g. `rate_limited`, `busy`, `offline`), even with `handoffRecommended:true` | normal ladder | **unchanged** `retry` with bounded exponential backoff, `wait`, then reassign/escalate |
| flags omitted (legacy callers) | normal ladder | **unchanged** legacy `repeated_failure` retry/backoff behavior |

A quota failure that arrives while a retry backoff is pending clears the
pending `run.backoff` and escalates immediately instead of returning `wait`.
An unsafe `sideEffectState` still wins: it escalates with
`side_effect_<state>` before handoff/retry.

Diagnostics/evidence additions: `lastFailureRetryable` and
`lastFailureHandoffRecommended` (true/false/null) next to
`lastFailureSignature`; `non_retryable_failure` guidance includes
`do_not_retry_failure`, optionally `handoff_recommended`, `preserve_checkpoint`,
and `escalate_to_owner` when reassignment is not allowed.

### What the watchdog still does not do

The reducer remains pure: no clock, timers, randomness, fs, network, process
signals, dispatch, kill, persistence or provider calls. `reassign`/`escalate`
remain advisory decisions. `packages/shall-router/src/failover.js` was not
modified, so there is no hidden classifier call or new side effect. The
existing runtime `observeWatchdog` path passes the observation through
unchanged apart from existing identity stripping, so callers can supply the
new flags; no caller was added.

**Limit:** the built-in runtime `observePromptOutcome` mapping still builds
`{ signature, kind }` without running `classifyProviderFailure`; it therefore
keeps legacy behavior until a caller feeds it classifier flags. This fix is the
pure-policy contract + fixtures, not a scheduler/app.js integration.

## 4. w417 fixture and faultLab mapping correction

The old w417 quota fixture passed only `{ signature: 'quota_exhausted', kind:
'quota_exhausted' }`; after this fix that is indistinguishable from a legacy
caller that omitted classifier flags. The fixture now forwards
`retryable`/`handoffRecommended` from the real `classifyProviderFailure()`
result.

New executed quota fixture (3 healthy observations, then one quota failure):

| Check | Before (w417) | After (this fix) |
|---|---|---|
| Actions | `continue, continue, retry, wait, retry, escalate` | `continue, continue, continue, escalate` |
| Final condition | `repeated_failure` | `non_retryable_failure` |
| Final reason | reassign block (`reassign_limit_reached`) | `handoff_recommended` |
| Retries scheduled | 2 (`1000, 2000` ms) | **0** |
| Retries used / budget remaining | 2 / 0 | **0 / 2** |
| Final events | `watchdog.escalated` | `watchdog.condition_detected`, `watchdog.checkpoint_recommended`, `watchdog.escalated` |
| Replay events (same seq on same state) | 0 | 0 |
| Broken lost-state replay effects | 1 | 1 |

`model_exhaustion` faultLab mapping is kept **honest, not weaker**:

- `no_silent_loss` and `idempotency` still pass and stay mapped.
- `bounded_retry_backoff` is **no longer mapped** for `model_exhaustion`. Its
  observed `retries` is now 0; the generic checker would pass with
  `delaysMs: []` vacuously and would not exercise backoff — the same rationale
  w417 already used to leave `worker_timeout/bounded_retry_backoff` unmapped.
  The fixture still records its zero-retry facts and its broken-caller control
  (ignores `retryable:false`, retries twice, exhausts budget without
  escalation) fails `evaluateInvariant('bounded_retry_backoff', ...)`.
- Strict report after the honest re-map: **verdict still `fail`**, scenarios
  passed `1` (only `duplicate_events`), blocked `8`, criteria passed `8/31`,
  missing `23`, blockers `46` (23 evidence-missing + 23 negative-control-missing).
  `model_exhaustion` is 2/3 (`blocked`, missing `bounded_retry_backoff`).
  Report digest `sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c`.
- This is **not** an R05 pass or live qualification. No evidence was weakened;
  the map was reduced because the old positive depended on the buggy retry.

## 5. New regression coverage (`runWatchdog.quotaRetry.test.js`)

1. Real quota text → `classifyProviderFailure` `quota_exhausted`/false/true →
   first failure: `non_retryable_failure` / `escalate` /
   `handoff_recommended`, 0 retries, budget still `{used:0, remaining:2}`,
   events only condition_detected + checkpoint_recommended + escalated; later
   quota failures stay escalated with no events and no budget movement.
2. Same flags with a safe checkpoint + alternate provider →
   `action:'reassign'`, `reason:'handoff_recommended'`, `retriesUsed:0`,
   ownershipEpoch 2, one budget unit, `watchdog.reassign_requested` (no
   retry_scheduled); second quota failure hits `reassign_limit_reached` and
   escalates.
3. **Negative control `retryable:true`** (real `rate_limited` text, also
   `handoffRecommended:true`) still goes
   `continue, continue, retry, retry, escalate` with delays `[1000, 2000]`,
   consumes the 2-unit budget, emits 2 retry_scheduled + 1 escalated.
4. `retryable:false, handoffRecommended:false` (`unknown`) → escalate
   `non_retryable_failure`, `reassign:null`, no retry/reassign, guidance no
   handoff.
5. Quota failure during a pending retry backoff → immediate escalate,
   `decision.backoff:null`, `run.backoff` cleared, retriesUsed stays 1 and no
   retry is scheduled even past the old nextRetryAt.
6. Non-boolean flags throw; an omitted-flag same-signature observation keeps
   prior false/true; success clears both fields.

## 6. Verification (this worktree, Node v24.15.0)

| Check | Command | Result |
|---|---|---|
| New regression | `node --test packages/shall-execute/test/runWatchdog.quotaRetry.test.js` | **6 tests · pass 6 · fail 0 · skipped 0 · exit 0** |
| Existing watchdog | `node --test packages/shall-execute/test/runWatchdog.test.js` | **17 · pass 17 · fail 0** |
| shall-execute package | `node --test packages/shall-execute/test/*.test.js` | **112 tests · pass 111 · fail 0 · skipped 1 · exit 0** |
| shall-router package | `node --test packages/shall-router/test/*.test.js` | **58 · pass 58 · fail 0 · exit 0** |
| w417 evidence test | `node --test apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | **8 · pass 8 · fail 0 · exit 0** (report digest/counts above; evidence JSON/fingerprints match) |
| Full workspace suite | `TMPDIR=$(mktemp -d /tmp/shall-w425-suite.XXXXXX) npm test` | **26 workspace blocks · tests 4174 · pass 4104 · fail 3 · skipped 67 · cancelled 0 · todo 0 · exit 1 — not green** |
| Secret scan | `npm run secret-scan` | **passed — 1802 tracked text files, 0 findings** |

Full-suite failures are not caused by this diff; no out-of-scope repair was
made:

1. `apps/local-runtime/test/v10-r01-real-source-manifest.test.js:363` —
   committed w404 manifest records `repo.branch:
   swarm/v10-r01-real-source-manifest`; the test asserts the current branch
   equals it. Branch-bound pre-existing assertion (also recorded by w417).
2. `apps/local-runtime/test/v64-owner-migration.test.js:492` — `fetch failed`
   / `ECONNRESET` under full-suite load; the same file passed in the isolated
   three-file rerun.
3. `apps/local-runtime/test/v7-p007-readiness-fixes-independent.test.js:1038`
   — F4 expects `checkNumber` to reset to 1 after restart, observed 5. Base
   `8425a326` already contains commit `6473a5e4` (SW-409, persisted readiness
   history with monotonic checkNumber); this stale old-test expectation is
   unrelated to watchdog/quota and fails in isolation too.

Isolated rerun of the three failing files:
`TMPDIR=$(mktemp -d …) node --test --test-reporter=spec <3 files>` →
**27 tests · pass 25 · fail 2** (r01 branch-bound + readiness F4); the v64
network flake passed. The suite was already not green on the base; **do not
label this green or R05 pass**.

Full suite side effect: `reports/evidence/v64-app-bundle-updater-2026-12-22.json`
was rewritten by the suite; restored with `git checkout --` before the secret
scan and commit. The temporary git-ignored `node_modules` symlink used to run
the local-runtime tests was removed before commit.

### Hidden-call check

- Production imports of `runWatchdog.js`: only
  `apps/local-runtime/src/v7Runtime.js` (existing `observeWatchdog` pass-through
  and existing prompt observation path); no new caller was added.
- `grep` for `classifyProviderFailure` consumers shows only the failover module,
  failover tests, failover routing, and the w417 validation test; the watchdog
  does not call it itself.
- Existing watchdog purity test still passes: source contains no
  `Date.now`, `new Date`, `Math.random`, timers, fs, net, http, child_process,
  `fetch(`, or process kill/exit.
- `runWatchdog.js` diff adds no imports and no I/O; it only reads optional
  observation flags and returns decisions/events.

## 7. Limits

- Pure deterministic fixtures only; no live provider call, quota response,
  worker, network fault, app wiring or UI behavior was executed.
- The fix relies on callers forwarding `retryable`/`handoffRecommended` from
  `classifyProviderFailure`; the existing prompt-outcome mapping still omits
  them. Legacy callers that omit flags keep the old retry behavior by design.
- `handoffRecommended` controls only the reason/gate path for a
  non-retryable failure; it does not turn a retryable transient failure into a
  no-retry failure (rate_limited/busy/offline retry policy preserved).
- A reassignment is still advisory and still requires the existing safety
  gates; no automatic dispatch is claimed.
- Full suite is not green for the three pre-existing/unrelated reasons above;
  secret scan current-tree-only passed. No R05 pass, GO, or merged state is
  claimed. Only the Lead/Integrator may merge.

---
### Next safe action

Lead/Integrator: review this scoped diff + evidence amendment, then merge the
branch and treat G-W417-5 as resolved **only after** the Lead's own integration
verification; keep R05 strict verdict `fail` until the remaining 23 missing
criteria have honest evidence.
