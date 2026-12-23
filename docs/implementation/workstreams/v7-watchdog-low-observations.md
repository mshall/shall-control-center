# V7 watchdog low observations — SW-448/P1-04 (W434-O1 / W434-O2)

> **Status:** FIXTURE_TESTED — W434-O1 and W434-O2 fixed in the pure watchdog reducer; scoped suites green; full workspace suite is **not green** (pre-existing stale evidence fingerprints and other baseline failures, see §6). Not merged.
> **Task:** SW-448/P1-04 · **Findings:** W434-O1, W434-O2 from SW-434/R05
> **Base:** `fe194db3` · **Branch:** `swarm/v7-watchdog-low-observations`
> **Worktree:** `.worktrees/worker-448-watchdog-low`
> **As Of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

W434-O1 and W434-O2 are fixed without changing any watchdog decision result:
precedence escalations clear a prior pending retry schedule, and quota/unsafe
guidance now includes the side-effect reconciliation hints. Safe and normal
guidance arrays are unchanged.

## 1. Scope (files changed)

| File | Change |
|---|---|
| `packages/shall-execute/src/runWatchdog.js` | Clear `run.backoff` in the `token_cap_exceeded` and unsafe-`sideEffectState` precedence escalation branches; collect unsafe side-effect guidance hints before the primary-specific guidance branches. |
| `packages/shall-execute/test/runWatchdog.precedenceCleanup.test.js` | **NEW** — 5 focused regression tests for W434-O1/O2 and unchanged normal guidance. |
| `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | Minimal defect-assertion update only: the residual W434-O1/O2 test now asserts the fixed behavior (null backoff, side-effect hints included) and is renamed/annotated as fixed by SW-448. |
| `docs/implementation/workstreams/v7-watchdog-low-observations.md` | **NEW** — this report. |

No other file was edited: no `app.js`, no v3 client, no evidence JSON, no
report evidence, no package metadata, no lockfile and no migration. No merge,
rebase, push or background server was performed.

## 2. Inputs read

- `docs/implementation/workstreams/v10-r05-watchdog-quota-validation.md` (SW-434/R05 report)
- `reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json` (W434 observations)
- `packages/shall-execute/src/runWatchdog.js`
- `packages/shall-execute/test/runWatchdog.test.js`
- `packages/shall-execute/test/runWatchdog.quotaRetry.test.js`
- `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js`
- `packages/shall-router/src/failover.js` (classifier fixtures only; not modified)

## 3. Fixes

### W434-O1 — precedence escalations now clear a prior retry schedule

Before: a retryable transient could schedule attempt 1 (`run.backoff =
{attempt:1, delayMs:1000, nextRetryAt:T0+1200}`). A later quota observation
whose primary condition was `token_cap_exceeded`, or whose `sideEffectState`
was unsafe, escalated with `decision.backoff:null` but left the old schedule in
`state.runs[*].backoff`.

Now both precedence branches set `run.backoff = null` before building the
decision:

- `primary === 'token_cap_exceeded'`;
- `!sideEffectSafe` (`in_flight`, `uncertain`, `quarantined`).

The pre-existing SW-425 `non_retryable_failure` branch already cleared the
schedule and is unchanged.

Decision semantics are preserved: `action:'escalate'`, the same `reason`
(`token_cap_exceeded` or `side_effect_<state>`), `severity:'critical'`,
`decision.backoff:null`, the same `conditions`, `reassign`/`blockedReasons`
and event sequence; `retriesUsed`, `reassignmentsUsed`, provider,
`ownershipEpoch` and the shared `retryBudget` are untouched; no
`watchdog.retry_scheduled` or `watchdog.reassign_requested` event is emitted.
After the fix the state has no dangling retry schedule.

### W434-O2 — quota/unsafe guidance includes reconciliation hints

Before: `guidanceFor()` returned the `non_retryable_failure` guidance before
reaching the unsafe-side-effect branch, so quota + unsafe `sideEffectState`
guidance omitted `do_not_retry_or_reassign_until_side_effects_are_reconciled`
and `inspect_remote_state`.

Now `guidanceFor()` first adds those two hints whenever
`sideEffectState` is not `none`/`reconciled`, then runs the existing
primary-specific branches so all prior hints are retained:

- quota (`non_retryable_failure`) + unsafe:
  `do_not_retry_or_reassign_until_side_effects_are_reconciled`,
  `inspect_remote_state`, `do_not_retry_failure`, `handoff_recommended`
  (when recommended), `preserve_checkpoint`, `escalate_to_owner` (when
  reassignment is blocked).
- `token_cap_exceeded` + unsafe: the two side-effect hints plus
  `stop_further_provider_calls_for_this_run`, `preserve_checkpoint`,
  `escalate_to_owner`.
- ordinary unsafe-side-effect guidance keeps its existing order:
  `do_not_retry_or_reassign_until_side_effects_are_reconciled`,
  `inspect_remote_state`, `preserve_checkpoint`, `escalate_to_owner`.
- safe/normal decisions are not cluttered: safe quota escalation/reassign and
  safe token-cap guidance are byte-for-byte the same arrays as before, and
  healthy/continue guidance remains empty.

## 4. New regression tests

`packages/shall-execute/test/runWatchdog.precedenceCleanup.test.js` — **5 tests**:

1. `W434-O1 token cap`: three retryable failures schedule attempt 1 at
   `T0+200` (`nextRetryAt T0+1200`); a quota observation at `T0+500` with
   `tokensUsed === tokenCap` escalates with reason `token_cap_exceeded`
   (conditions `['token_cap_exceeded','non_retryable_failure']`), clears
   `state.runs[*].backoff`, keeps `retriesUsed:1`, budget `{2,1,1}`, provider
   `primary`, reassign `null`, emits `condition_detected` + `escalated` only,
   and keeps the exact token-cap guidance.
2. `W434-O1 unsafe side effects`: loop over `in_flight`, `uncertain`,
   `quarantined`; each clears the prior backoff and escalates with
   `reason:'side_effect_<state>'`, `reassign.allowed:false`,
   `blockedReasons:['side_effect_<state>']`, unchanged retry usage/budget and
   exact quota+unsafe guidance.
3. `W434-O2 quota + unsafe guidance`: exact guidance arrays for quota+unsafe
   escalation, safe quota escalation, safe quota reassignment, and safe token
   cap; the latter three contain no side-effect hints.
4. `W434-O2 token cap + unsafe`: exact guidance includes the two side-effect
   hints and the token-cap hints; decision stays a terminal escalation with
   zero retries/reassignments and budget intact.
5. `W434-O2 ordinary unsafe guidance`: a non-quota unsafe condition keeps the
   existing hint order and clears the pending backoff.

## 5. Scoped verification

| Check | Command | Result |
|---|---|---|
| Targeted watchdog regression | `node --test packages/shall-execute/test/runWatchdog.test.js packages/shall-execute/test/runWatchdog.quotaRetry.test.js packages/shall-execute/test/runWatchdog.precedenceCleanup.test.js` | **28 tests · pass 28 · fail 0 · skipped 0 · exit 0** |
| shall-execute package | `node --test packages/shall-execute/test/*.test.js` | **117 tests · pass 116 · fail 0 · skipped 1 · exit 0** |
| Updated w434 validation | `node --test apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | **13 tests · pass 12 · fail 1** — the updated `fixed low observations (SW-448)` test passes; the single failure is the evidence-JSON fingerprint assertion (stale pins, see §6) |
| w417 evidence | `node --test apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | **8 tests · pass 7 · fail 1** — fingerprint bytes mismatch for `runWatchdog.js`; the same suite was already stale on the base `app.js` pin (see §6) |
| Full workspace suite | `TMPDIR=$(mktemp -d /tmp/shall-w448-suite.XXXXXX) npm test` | **26 workspace summaries · tests 4311 · pass 4237 · fail 5 · cancelled 0 · skipped 69 · todo 0 · exit 1 — not green** |
| Secret scan | `npm run secret-scan` | **passed — 1851 tracked text files, 0 findings** (current tree only) |

### 5.1 Full-suite status

The full suite ran once: **26 workspace summaries · tests 4311 · pass 4237 · fail 5 ·
cancelled 0 · skipped 69 · todo 0 · exit 1 — not green**. The five failures:

1. `apps/local-runtime/test/v10-r01-real-source-manifest.test.js:467` — branch-bound
   assertion `main-generated evidence must be checked on that main branch`
   (actual branch `swarm/v7-watchdog-low-observations`, expected `main`). Pre-existing
   on any feature branch; the same class was recorded by SW-434.
2. `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js:1058` —
   `fingerprint bytes mismatch for packages/shall-execute/src/runWatchdog.js`
   (pin `44741` bytes / sha256 `315c711c...`, live `45018` bytes / sha256
   `6c4780bc...`). On base the same suite was already stale on `app.js`
   (pin `996449` vs live `996764`); the SW-448 source edit adds a stale
   `runWatchdog.js` pin. Evidence JSON refresh is outside scope.
3. `apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js:1542` —
   `fingerprint bytes mismatch for reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json`
   (pin `43388` bytes, live `45698`). Not touched by SW-448; pre-existing stale
   evidence pin on the base.
4. `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js:709` —
   `fingerprint bytes mismatch for packages/shall-execute/src/runWatchdog.js`
   (pin `44741`, live `45018`). Before the SW-448 edits this same assertion
   already failed on `app.js` (`996449` vs `996764`) on the base; this suite
   already reported **12 pass / 1 fail** at base. The updated fixed-O1/O2 test
   itself passes inside this file.
5. `apps/local-runtime/test/v64-account-providers.test.js:840` — V6.5 A06 D3
   `SecureStoreError: failed to read credential` after ~25.9s in the loaded
   full run. Isolated rerun with
   `node --test --test-name-pattern='V6\.5 A06 D3' apps/local-runtime/test/v64-account-providers.test.js`
   passed **4/4** in ~14.5s; unrelated to the watchdog and likely load-sensitive
   Keychain environment. No scope file is involved.

The full suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`
(14 lines changed); it was restored with `git checkout --` before the secret
scan and commit. Live pins for the follow-up evidence refresh are
`runWatchdog.js` = `45018` bytes / sha256
`6c4780bcdf00917adb26b8c82fb57eda5479682ac1ae028cbdb8d0afe9f930db`,
`apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` = `40650`
bytes / sha256
`cdaa85c6a53176c5fc0c5dc0a09102b2d260f61ac5374b43e3ec34fc4a31ac29`,
and `apps/local-runtime/src/app.js` = `996764` bytes / sha256
`55a25327c168ff83d0325738401e5e6b4dc5e37464e9389b59651a4945f4fde1`.
The w434 evidence JSON also pins the edited w434 test, and both the w417 and
w434 JSONs pin `runWatchdog.js` and `app.js`.

## 6. Limits / follow-up

- **Fingerprint evidence is stale and out of this task's file scope.** Both
  `reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json` and
  `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` pin
  `packages/shall-execute/src/runWatchdog.js` (`44741` bytes, sha256
  `315c711c...`), and the w434 test/report are also pinned in the w434 evidence
  JSON. On base `fe194db3` both evidence suites already failed their fingerprint
  assertion because `apps/local-runtime/src/app.js` was `996449` pinned versus
  `996764` live. Editing `runWatchdog.js` (and the w434 test) necessarily makes
  those pins stale again. Refreshing the evidence JSONs / report provenance was
  **not allowed by SW-448 scope** and was not done. A follow-up evidence
  refresh task should re-pin `app.js`, `runWatchdog.js`, the edited w434 test
  and this new report if needed; until then the w434/w417 evidence suites are
  not green.
- Pure deterministic fixtures only: no live provider, worker, tool, network,
  database, scheduler or UI was exercised. This is a pure-policy contract;
  callers must still forward classifier flags.
- No action semantics changed: token cap and unsafe side effects remain
  terminal escalations; `reassign` gating is unchanged; no automatic retry or
  reassign was added.
- W434 report `v10-r05-watchdog-quota-validation.md` remains the historical
  validation snapshot (it records the low observations as unfixed); this report
  records the SW-448 fix. The evidence JSON was not modified.
- Full-suite health is reported honestly in §5.1; a passing scoped suite is
  not a claim of a green full suite, a merge, an R05 pass or a live
  qualification.
