# V10 R05 / SW-434 — independent validation of the SW-425 watchdog quota-exhausted policy

> **Status:** INDEPENDENT_FIXTURE_TESTED — **PASS with two LOW observations (W434-O1, W434-O2); no product source edits.**
> **Task:** `SW-434/R05` · **Validated task:** `SW-425/P1-04/R05` (merge `5947d9e8`)
> **Base:** `9ca9b8323453c10c2ca5afb5dc6c89c836b4be3f` (includes the SW-428 `app.js` +17-line merge)
> **Branch:** `swarm/v10-r05-watchdog-quota-validation` · **Worktree:** `.worktrees/worker-434-watchdog-validation`
> **Timeline:** tree `tree-5b69afa374319480`, task `SW-434/R05`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

> **SW-488/R05 provenance refresh — W480-F1/F2 remediation cascade.** The w417
> evidence JSON, w417 test and w417 doc changed for the timestamp correction and
> doc supersession; this test, its evidence JSON and this doc were re-pinned.
> `fingerprintRefreshW488` carries the chain to current bytes. Counts, claims,
> facts, digests and verdicts are unchanged. See
> `docs/implementation/workstreams/v10-r05-evidence-timestamp-chain-fix.md`.
>
> **SW-496/R05 provenance refresh — final pin refresh for the SW-484 signing
> gate.** `app.js` changed from `997382` to `998704` bytes after the SW-488
> pins; the cascaded w417 test/evidence/doc and this test/evidence/doc were
> re-pinned. `fingerprintRefreshW496` carries the chain to current bytes.
> Counts, claims, facts, digests and verdicts are unchanged. See
> `docs/implementation/workstreams/v10-r05-evidence-final-pin-refresh.md`.
>
> **SW-520/R05 provenance refresh — evidence pins after the SW-513 merge.**
> main's merge of SW-513's permission-admin change grew `app.js` from `998704`
> to `999014` bytes after the W496 pins; the cascaded w417
> test/evidence/doc and this test/evidence/doc were re-pinned.
> `fingerprintRefreshW520` carries the chain to current bytes. Counts, claims,
> facts, digests and verdicts are unchanged. See
> `docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w513.md`.
>
> **SW-529/R05 provenance refresh — evidence pins after the SW-521 merge.**
> main's merge of SW-521's plugin health route grew `app.js` from `999014`
> to `999517` bytes after the W520 pins; the cascaded w417
> test/evidence/doc and this test/evidence/doc were re-pinned.
> `fingerprintRefreshW529` carries the chain to current bytes. Counts, claims,
> facts, digests and verdicts are unchanged. See
> `docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w521.md`.
>
> **SW-533/R05 provenance refresh — evidence pins after the SW-531 merge.**
> main's merge of SW-531's project graph owner GET route grew `app.js` from
> `999517` to `999858` bytes after the W529 pins; the cascaded w417
> test/evidence/doc and this test/evidence/doc were re-pinned.
> `fingerprintRefreshW533` carries the chain to current bytes. Counts, claims,
> facts, digests and verdicts are unchanged. See
> `docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w531.md`.

>
> **SW-550/R05 provenance refresh — evidence pins after the SW-549 merge.**
> main's merge of SW-549's runtime build observation grew `app.js` from
> `999858` to `999901` bytes after the W533 pins; the cascaded w417
> test/evidence/doc and this test/evidence/doc were re-pinned.
> `fingerprintRefreshW550` carries the chain to current bytes. Counts, claims,
> facts, digests and verdicts are unchanged. See
> `docs/implementation/workstreams/v7-appjs-pins-after-w549.md`.

>
> **SW-601/R05 — current-validation pin refresh at 3aa3f402.** Later legitimate
> merges changed `app.js` (`999901`→`1001927`), `v7Runtime.js`
> (`98011`→`99017`), the w417 JSON/test/doc and this test/doc after the W550
> pins; the evidence JSON records current bytes/SHA-256 through
> `fingerprintRefreshW601`. Counts, claims, facts, digests and verdicts are
> unchanged. See
> `docs/implementation/workstreams/v7-current-validation-pins-batch-3aa3f402.md`.

**Verdict for the Lead:** the SW-425 core policy holds under independent
purity-only fixtures. A first `quota_exhausted` observation with
`retryable:false` immediately becomes `non_retryable_failure`: the reducer
escalates (reason `handoff_recommended` when `handoffRecommended:true`, else
`non_retryable_failure`) or safely reassigns when a handoff is recommended and
all gates pass; it never schedules a retry, never increments `retriesUsed`,
and leaves the shared retry budget untouched on escalation. A prior pending
backoff is cleared on the quota path. Unsafe `sideEffectState` and the token
cap take precedence over handoff. `retryable:true` transients keep the
legacy bounded `[1000, 2000]` retries. Classification flags validate, persist
across omitted-flag same-streak observations, and reset on a different
signature, real progress, success or `failure:null`. Omitted flags keep the
legacy ladder. Two low-severity state-hygiene/guidance observations remain
(below); neither causes an automatic retry or reassign.

## 1. Scope

**NEW (3):**

| File | Content |
|---|---|
| `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | **NEW** — 13 independent `node:test` tests (12 behaviour tests + 1 evidence/provenance test) |
| `docs/implementation/workstreams/v10-r05-watchdog-quota-validation.md` | **NEW** — this report |
| `reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json` | **NEW** — machine-readable claims, observations, limits, verification and fingerprints |

**Minimal w417 fingerprint-provenance refresh (allowed by the assignment; nothing else):**

| File | Change |
|---|---|
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` | Re-pinned `apps/local-runtime/src/app.js` to current bytes/SHA-256 and the w417 test to its new hash after the assertion edit; added a `fingerprintRefreshW434` block. Facts, mappings, plan/report digests, counts, verdict unchanged. |
| `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | Header note + `fingerprintRefreshW434` chain assertions only. Still 8 tests; no fixture, mapping, invariant, report or digest logic changed. |
| `docs/implementation/workstreams/v10-r05-additional-fault-evidence.md` | Top note pointing at this SW-434 refresh; original w417 text remains the historical snapshot. |

No product source (`runWatchdog.js`, `failover.js`, `v7Runtime.js`, `app.js`),
package, migration, UI, lockfile or other test was edited. **`sourceEditsByValidation: 0`.**
No merge, rebase, push, server or background process is part of this work.

## 2. Inputs read (read-only)

- `docs/implementation/workstreams/v7-watchdog-quota-retry.md` (w425 fix report)
- `packages/shall-execute/src/runWatchdog.js` and `packages/shall-execute/test/runWatchdog.quotaRetry.test.js` (w425, 6 tests)
- `packages/shall-execute/test/runWatchdog.test.js` (existing watchdog suite, 17 tests)
- `packages/shall-router/src/failover.js` (`classifyProviderFailure`; read, not modified)
- `docs/implementation/workstreams/v10-r05-additional-fault-evidence.md`,
  `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js`,
  `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` (w417 + w425 amendment)
- `docs/implementation/workstreams/v10-r05-fault-evidence-refresh.md` (w426 provenance)
- `apps/local-runtime/src/v7Runtime.js` `observeWatchdog` / `observePromptOutcome` and
  `apps/local-runtime/src/app.js` (caller/limit review only; no call path added)
- Git: `9ca9b832` merge, `01607a04` (SW-428 `app.js` +17 insertions), `3fe28ff0`
  (SW-425 fix), `5947d9e8` (w425 merge), `d8b7d3c6` (w426 refresh)

## 3. Method

Pure reducer and real classifier only; no clock, timers, randomness, fs, network,
child process, worker, tool or provider call is made by the exercised code. Every
observation carries an injected `at`, a fixed `seq`, and synthetic failure flags.
The real `classifyProviderFailure()` output is asserted for the quota, rate-limit
and unknown/quota-less cases. The core fixture policy uses
`maxRetriesPerRun:2`, `globalRetryBudget:2`, `maxReassignments:1`,
`repeatedFailureThreshold:3`, `baseBackoffMs:1000`, `backoffFactor:2`,
`tokenCap:100`, and high heartbeat/no-progress/circuit thresholds so only the
condition under test is active.

Two independent state objects are driven with identical observations to assert
determinism, and a frozen state/observation pair is passed through
`applyWatchdogObservation` to prove the input object graph is not mutated. A
static scan of `runWatchdog.js` confirms no `import` declarations and no
`Date.now`, `new Date`, `Math.random`, timers, `process.`, `fetch(`, `require(`,
`child_process`, or `node:fs|http|net` tokens.

## 4. Verified claims (all PASS)

| ID | Claim | Independent result |
|---|---|---|
| W434-C1 | `classifyProviderFailure` returns `quota_exhausted`, `retryable:false`, `handoffRecommended:true`; `rate_limited` is `retryable:true`; `unknown` is `false/false`. | **PASS** — asserted against the real classifier. |
| W434-C2 | First quota failure (below `repeatedFailureThreshold`) is `non_retryable_failure`; escalates immediately when the handoff gates block, reason `handoff_recommended`. | **PASS** — `consecutiveFailures:1`, `action:'escalate'`, `backoff:null`, `reassign.blockedReasons` includes `checkpoint_missing` and `alternate_provider_required`; events `condition_detected`, `checkpoint_recommended`, `escalated`. |
| W434-C3 | No retry is ever scheduled for quota; `retriesUsed` stays 0; escalation leaves the shared budget intact. | **PASS** — 6 repeated quota failures: condition stays `non_retryable_failure` even after `repeated_failure` joins `conditions`, zero `watchdog.retry_scheduled`, `retriesUsed:0`, budget `{limit:2,used:0,remaining:2}`, later events empty. |
| W434-C4 | With `handoffRecommended:true` and safe gates, the quota failure hands off by `reassign` with reason `handoff_recommended`; retries remain 0; reassignment spends one shared budget unit; a second quota failure hits `reassign_limit_reached`. | **PASS** — provider `primary`→`secondary`, `allowed:true`, `ownershipEpoch:2`, `retriesUsed:0`, budget `{2,1,1}`, `reassign_requested` (never `retry_scheduled`). |
| W434-C5 | `handoffRecommended:false` (or omitted) retryable:false escalates with reason `non_retryable_failure` and does not reassign, even with checkpoint + alternate. | **PASS** — `unknown` classifier and an explicit retryable:false/omitted-handoff case: `reassign:null`, no retry/reassign events, budget intact, guidance has `do_not_retry_failure` and `escalate_to_owner` and no `handoff_recommended`. |
| W434-C6 | Unsafe `sideEffectState` (`in_flight`, `uncertain`, `quarantined`) takes precedence over quota handoff: escalate with reason `side_effect_<state>`, no reassign/retry, budget intact. | **PASS** — even with checkpoint + alternate, `action:'escalate'`, `reassign.allowed:false`, `reassign.blockedReasons:[side_effect_<state>]`; `none`/`reconciled` still safely reassign. |
| W434-C7 | Token cap takes precedence over quota handoff: condition/reason `token_cap_exceeded`, no reassign/retry. | **PASS** — `tokensUsed === tokenCap` with checkpoint + alternate: `conditions:['token_cap_exceeded','non_retryable_failure']`, `reason:'token_cap_exceeded'`, `reassign:null`, budget intact; `tokenCap-1` still follows the quota handoff path. |
| W434-C8 | `retryable:true` transient still gets bounded retries `[1000, 2000]` and escalates only after the retry budget. | **PASS** — real `rate_limited` flags: actions `continue, continue, retry, retry, escalate`; delays `[1000,2000]`; `nextRetryAt` `T0+1200` then `T0+3200`; 2 `retry_scheduled`; retry budget `{2,2,0}`; no reassign; same ladder for retryable:true with handoff:false. |
| W434-C9 | A quota failure during a pending retry backoff clears the pending schedule and escalates immediately; no retry even past the old `nextRetryAt`. | **PASS** — transient retry at `T0+200` (`nextRetryAt:T0+1200`, used 1) then quota at `T0+500`: `decision.backoff:null`, `state...backoff:null`, `retriesUsed` stays 1, budget `{2,1,1}`, no `retry_scheduled`; also true for the safe-handoff variant (budget `{2,2,0}`, provider secondary). |
| W434-C10 | Flags validate as booleans; omitted-flag same-streak observations persist them; the latest explicit classification governs; they reset on a different signature, real progress, success and `failure:null`. | **PASS** — non-booleans throw `watchdog/invalid-observation`; omitted same-signature keeps `false/true`; explicit handoff:false overrides; explicit retryable:true restores `repeated_failure`→retry on the third failure; all four resets leave `lastFailureRetryable`/`lastFailureHandoffRecommended` `null` and the consecutive count 0 (signature change leaves count 1). |
| W434-C11 | Omitted flags keep the legacy `repeated_failure` ladder; a signature named `quota_exhausted` without flags does not imply non-retryable. | **PASS** — legacy `{signature:'quota_exhausted',kind:'quota_exhausted'}`: `continue, continue, retry, retry, escalate` with `[1000,2000]`, 2 `retry_scheduled`, budget `{2,2,0}`, reason `reassign_limit_reached` (maxReassignments 0); action/condition/reason/delay sequence equals the explicitly retryable:true case. |
| W434-C12 | The reducer is pure: inputs unmutated, deterministic, no clock/random/IO/import surface. | **PASS** — deep-frozen state + observation, snapshot equality before/after, two identical state machines produce byte-identical serialized state/decision and equal events; static token scan clean. |

## 5. Low-severity observations (documented; no source edit)

### W434-O1 — Low — precedence escalations leave a prior pending backoff in `state.runs[*].backoff`

After a legitimate retryable retry is scheduled (`retry` at `T0+200`, used 1,
`nextRetryAt:T0+1200`), a quota observation at `T0+500` with
`sideEffectState:'uncertain'` (plus checkpoint + alternate) returns
`action:'escalate'`, `reason:'side_effect_uncertain'`, `decision.backoff:null`
and emits no `watchdog.retry_scheduled` — but
`decision.state.runs[runId].backoff` still contains the old
`{attempt:1,delayMs:1000,nextRetryAt:T0+1200}`. The same stale schedule remains
when the quota observation is at `tokensUsed === tokenCap` and the reason is
`token_cap_exceeded`.

The SW-425 pure quota path (`non_retryable_failure` branch) **does** clear
`run.backoff`, and the dominant precedence condition keeps the action
`escalate` (no retry occurs, `decision.backoff` is `null`). This is therefore a
low-severity state-hygiene observation, not a retry-policy regression. It is
asserted in the residual test so the evidence is reproducible.

### W434-O2 — Low — quota + unsafe `sideEffectState` guidance omits side-effect-specific hints

When `primary === 'non_retryable_failure'` and `sideEffectState` is unsafe,
`guidanceFor()` checks the non-retryable branch before the unsafe-side-effect
branch. The decision correctly returns `action:'escalate'` and
`reason:'side_effect_<state>'` with `blockedReasons:[side_effect_<state>]`, and
guidance still includes `do_not_retry_failure`, `handoff_recommended`,
`preserve_checkpoint` and `escalate_to_owner` — but it does **not** include
`do_not_retry_or_reassign_until_side_effects_are_reconciled` or
`inspect_remote_state`, which the ordinary unsafe-side-effect path emits.

This is a guidance specificity gap only: no unsafe retry/reassign is chosen
(`action:'escalate'`; `reassign.allowed:false`). No safety claim is weakened.

## 6. w417 fingerprint-provenance refresh (minimal; facts/digests unchanged)

On base `9ca9b832`, the w417 evidence test failed only its first stale pin:

```
AssertionError [ERR_ASSERTION]: fingerprint bytes mismatch for apps/local-runtime/src/app.js
  995342 !== 996449
```

SW-428 (`01607a04`, merged by `9ca9b832`) added 17 lines to
`apps/local-runtime/src/app.js`: 995342 bytes /
`4d3b7e8339e54cd424639c48a6b151c73d9ee9a280d181273576022898e1efca` →
**996449 bytes / `1daea79681ea424d98a44f36d71c744b6034bc3b20c15c575a21f701ac412941`**.
Before this refresh the other eight w417 fingerprints already matched; w425 had
correctly re-bound `runWatchdog.js` (44741 bytes /
`315c711c77c72cc1c2d415b77593d3c9489e16e6a787a4732c44e0a0b9055b37`) and the w417 test.

The refresh:

- re-pinned `apps/local-runtime/src/app.js` to the actual current bytes/SHA-256;
- re-pinned the w417 test file after its provenance-assertion edit (and recorded
  both steps in a new `fingerprintRefreshW434` block with
  `factsChanged:false`, `countsChanged:false`, `sourceEdits:0`);
- kept the SW-426 `after` values as recorded history, and changed the w417 test
  assertion to walk the chain `SW-426 after → SW-434 before → SW-434 after →
  referencedFileFingerprints` for both changed paths;
- added a top note to the w417 report.

**Unchanged:** all fixture facts, all mappings/negative controls, plan digest
`sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac`,
report digest `sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c`,
counts (`1` scenario passed, `8` blocked, `8/31` criteria passed, `23` missing,
`46` blockers; observations 8, negative controls 8), and verdict **`fail`**.
The w417 evidence test now runs **8 tests · pass 8 · fail 0 · skipped 0**.

## 7. Verification

| Check | Command | Result |
|---|---|---|
| New independent validation | `node --test apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | **13 tests · pass 13 · fail 0 · skipped 0 · exit 0** (13/13 also passed inside the full suite) |
| w417 evidence suite | `node --test apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | **8 · pass 8 · fail 0 · skipped 0 · exit 0** (facts/digests unchanged; provenance refreshed; 8/8 also passed inside the full suite) |
| w425 regression | `node --test packages/shall-execute/test/runWatchdog.quotaRetry.test.js` | **6 · pass 6 · fail 0** |
| Existing watchdog | `node --test packages/shall-execute/test/runWatchdog.test.js` | **17 · pass 17 · fail 0** |
| Failover classifier | `node --test packages/shall-router/test/failover.test.js packages/shall-router/test/failoverRouting.test.js` | **20 + 14 · all pass · fail 0** |
| Full workspace suite | `TMPDIR=$(mktemp -d /tmp/shall-w434-suite.XXXXXX) npm test` | **26 workspace summary blocks · tests 4217 · pass 4147 · fail 2 · cancelled 0 · skipped 68 · todo 0 · exit 1 — not green** (two pre-existing failures; the new 13 and w417 8 passed inside the suite) |
| Isolated rerun of the two failures | `TMPDIR=$(mktemp -d …) node --test --test-reporter=spec apps/local-runtime/test/v10-r01-real-source-manifest.test.js apps/local-runtime/test/v7-p007-readiness-fixes-independent.test.js` | **13 · pass 11 · fail 2 · skipped 0 · exit 1** — both reproduce deterministically without any SW-434 file involved |
| Secret scan | `npm run secret-scan` | **passed — 1817 tracked text files, 0 findings** (current tree only) |

### 7.1 Full-suite status (honest, not green)

The full suite exited 1 with exactly two failures, both pre-existing and outside
this scope; neither touches the SW-425 watchdog fix, the w417 evidence test or the
new SW-434 test file:

1. `apps/local-runtime/test/v10-r01-real-source-manifest.test.js:467` —
   `committed real evidence: digest verifies, source manifest re-hashes to the
   current tracked tree, and the gate is honestly blocked` fails with
   `AssertionError [ERR_ASSERTION]: main-generated evidence must be checked on
   that main branch` — actual `swarm/v10-r05-watchdog-quota-validation`, expected
   `main`. This is a branch-bound assertion; this validation branch is not main.
   The same class of assertion was already recorded by w417/w425/w426 on their
   branches. No evidence was edited to force a pass.
2. `apps/local-runtime/test/v7-p007-readiness-fixes-independent.test.js:1140` —
   `SW-410 independent F4: readiness history is in-memory only ...` fails with
   `checkNumber resets: history is per app instance` — `5 !== 1`. Base
   `9ca9b832` contains SW-409 persisted readiness history, so this old
   in-memory-reset expectation is stale; w425/w426 recorded the same failure on
   base `8425a326`.

`reports/evidence/v64-app-bundle-updater-2026-12-22.json` was rewritten by the
full suite and restored with `git checkout --` before the secret scan and commit.

The exact results are also in
`reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json`.

## 8. Limits

- Pure deterministic fixtures only: no live provider/quota response, worker,
  tool, scheduler, network fault, database or UI was executed.
- The fix is a pure-policy contract: the built-in
  `apps/local-runtime/src/v7Runtime.js` `observePromptOutcome()` still builds
  `{signature, kind}` without calling `classifyProviderFailure`; it and other
  legacy callers keep legacy behavior until a caller forwards the flags. No
  caller was added by SW-425 or by this validation; no automatic dispatch is
  claimed. `runWatchdog.js` does not import or call the classifier.
- `handoffRecommended` only chooses the reason/gate path for a `retryable:false`
  failure; it does not turn a `retryable:true` transient into a no-retry
  failure. A reassignment is advisory, requires every existing safety gate,
  and consumes one shared retry-budget unit.
- W434-O1/O2 are low-severity observations, not fixes. No source was edited to
  address them.
- Fingerprints are snapshots of this base. Any later edit to a fingerprinted
  file makes the new validation evidence test fail until refreshed.
- Full-suite health is reported exactly, including any pre-existing failures;
  a failing full suite is not waived by this passing scoped validation.
- This is not an R05 pass, not a live qualification, not a GO and not
  self-certification. The w417 strict faultLab report remains **`fail`**
  (1/9 scenarios, 8/31 criteria, R05 blocked).
