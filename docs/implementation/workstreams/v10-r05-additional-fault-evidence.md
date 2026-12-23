# V10 R05 / SW-417 — additional independent fault evidence from deterministic watchdog fixtures

> **Status:** INDEPENDENT_REFERENCE_VALIDATED · FIXTURE_TESTED — **8/8 new tests pass; strict faultLab report verdict `fail`; R05 remains BLOCKED.**
> **Task:** `SW-417/R05` · **Branch:** `swarm/v10-r05-additional-fault-evidence` · **Base:** `de70128a67d34a26437cd045b81559b54f1fde15`
> **Worktree:** `.worktrees/worker-417-fault-evidence` · **Timeline:** tree `tree-5b69afa374319480`, task `SW-417/R05`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64
>
> **Fingerprint refresh (SW-426/R05):** on base `8425a326` the evidence JSON's
> `app.js` pin (and, after the refresh's test edit, the test's own pin) were
> re-bound to actual current-main bytes; w417 fixture facts, plan/report
> digests, counts and `fail` verdict are unchanged. See
> `docs/implementation/workstreams/v10-r05-fault-evidence-refresh.md`. The rest
> of this document is the original SW-417 snapshot.
>
> **Fingerprint refresh (SW-434/R05):** on base `9ca9b832` the `app.js` pin was
> re-bound again after SW-428 added 17 lines (`996449` bytes; SHA-256
> `1daea79681ea424d98a44f36d71c744b6034bc3b20c15c575a21f701ac412941`);
> the SW-434 provenance assertion edit also re-bound this test file. Fixture
> facts, plan/report digests, counts and `fail` verdict are unchanged. See
> `docs/implementation/workstreams/v10-r05-watchdog-quota-validation.md`.

> **SW-425 amendment supersedes the counts below — W480-F2 fixed by SW-488/R05.**
> This original SW-417 snapshot (§2, §4, §6) still describes the pre-SW-425
> state (2 passed scenarios including `model_exhaustion`, criteria `9 / 22 / 0`,
> 44 blockers, report digest
> `sha256:1b4047b25e046246bf1be3b2e6670e62686d619a4b8f3de0470eca00d1dec231`).
> The **current w417 report** after the SW-425/P1-04/R05 amendment (`G-W417-5`)
> is: **verdict `fail`; 1/9 scenarios passed** (`duplicate_events` only; 8
> blocked), **8/31 criteria passed, 23 missing, 0 failed**, 8 observations, 8
> negative controls detected (23 missing, 0 missed), **46 blocking blockers**
> (23 `faultLab/evidence-missing` + 23 `faultLab/negative-control-missing`).
> The plan digest is unchanged
> `sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac`;
> the **current report digest** is
> `sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c`.
> The historical prose and tables below are retained as history. **No R05
> pass, not a live qualification; R05 remains BLOCKED.**
>
> **SW-488/R05 — W480-F1 fixed.** All 16 mapping `observedAt` values in the
> evidence JSON now equal the fixed `2026-12-23T10:00:09.000Z` observation
> clock already used by the test and this doc (plan `predeclaredAt` is
> `2026-12-23T09:00:00.000Z`). The evidence test replays the stored mappings
> exactly through `evaluateFaultLabRun` with no clock override and asserts
> faultLab accepts them (no `faultLab/observation-before-plan`) and reproduces
> the recorded digest and counts. Report bytes, verdict and counts are
> unchanged. See
> `docs/implementation/workstreams/v10-r05-evidence-timestamp-chain-fix.md`.
>
> **SW-496/R05 — final pin refresh for the SW-484 signing gate.** `app.js`
> changed from `997382` to `998704` bytes after the SW-488 pins; this evidence
> JSON's `app.js` pin and this test/doc were re-bound to current bytes/SHA-256
> through `fingerprintRefreshW496`. Facts, mappings, `observedAt` values,
> plan/report digests, counts and the strict `fail` verdict are unchanged. See
> `docs/implementation/workstreams/v10-r05-evidence-final-pin-refresh.md`.
>
> **SW-520/R05 — evidence pin refresh after the SW-513 merge.** main's merge of
> SW-513's permission-admin change grew `app.js` from `998704` to `999014`
> bytes after the W496 pins; this evidence JSON's `app.js` pin and this
> test/doc were re-bound to current bytes/SHA-256 through
> `fingerprintRefreshW520`. Facts, mappings, `observedAt` values, plan/report
> digests, counts and the strict `fail` verdict are unchanged. See
> `docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w513.md`.
>
> **SW-529/R05 — evidence pin refresh after the SW-521 merge.** main's merge of
> SW-521's plugin health route grew `app.js` from `999014` to `999517`
> bytes after the W520 pins; this evidence JSON's `app.js` pin and this
> test/doc were re-bound to current bytes/SHA-256 through
> `fingerprintRefreshW529`. Facts, mappings, `observedAt` values, plan/report
> digests, counts and the strict `fail` verdict are unchanged. See
> `docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w521.md`.
>
> **SW-533/R05 — evidence pin refresh after the SW-531 merge.** main's merge of
> SW-531's project graph owner GET route grew `app.js` from `999517` to `999858`
> bytes after the W529 pins; this evidence JSON's `app.js` pin and this
> test/doc were re-bound to current bytes/SHA-256 through
> `fingerprintRefreshW533`. Facts, mappings, `observedAt` values, plan/report
> digests, counts and the strict `fail` verdict are unchanged. See
> `docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w531.md`.

>
> **SW-550/R05 — evidence pin refresh after the SW-549 merge.** main's merge of
> SW-549's runtime build observation grew `app.js` from `999858` to `999901`
> bytes after the W533 pins; this evidence JSON's `app.js` pin and this
> test/doc were re-bound to current bytes/SHA-256 through
> `fingerprintRefreshW550`. Facts, mappings, `observedAt` values, plan/report
> digests, counts and the strict `fail` verdict are unchanged. See
> `docs/implementation/workstreams/v7-appjs-pins-after-w549.md`.

> **SW-601/R05 — current-validation pin refresh at 3aa3f402.** Later legitimate
> merges changed `app.js` (`999901`→`1001927` bytes), `v7Runtime.js`
> (`98011`→`99017` bytes) and this test after the W550 pins; the evidence JSON
> records current bytes/SHA-256 through `fingerprintRefreshW601`. Facts,
> mappings, `observedAt` values, plan/report digests, counts and the strict
> `fail` verdict are unchanged (1/9 scenarios, 8/31 criteria, 23 missing, 46
> blockers). See
> `docs/implementation/workstreams/v7-current-validation-pins-batch-3aa3f402.md`.

> **Evidence label:** INDEPENDENT_REFERENCE_VALIDATED / FIXTURE_TESTED for
> watchdog-derived synthetic observations. **Not live qualification, not an R05 pass,
> not self-certification.** No source file was edited; the commit contains exactly
> the three NEW files in §1.

## 1. Scope — three NEW files only, zero source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | **NEW** — 8 deterministic `node:test` tests. Four freeze/classify/watchdog fixtures; one strict faultLab mapping gate; one evidence-JSON validation; one disposable temp-SQLite V7 runtime replay smoke; one boundary test. |
| `docs/implementation/workstreams/v10-r05-additional-fault-evidence.md` | **NEW** — this handoff. |
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` | **NEW** — machine-readable fixture transcripts, nine mappings (observation + negative control), report counts/digest, gaps, limits and file fingerprints. |

No edit to `faultLab.js`, `runWatchdog.js`, `failover.js`, `v7Runtime.js`, routes, UI,
schema, migrations, manifests, existing tests or existing evidence. No merge, rebase or
push. `node_modules` was copied from the repository root only to run tests (git-ignored
and untracked).

**Inputs read (read-only):** `packages/shall-product/src/faultLab.js` and its test;
`packages/shall-execute/src/runWatchdog.js` and its test;
`packages/shall-router/src/failover.js` and its test;
`apps/local-runtime/src/v7Runtime.js`; `apps/local-runtime/src/app.js`;
`apps/local-runtime/test/v7-e3-fixes.test.js` (existing SQLITE_FULL discussion only);
the w400 validation doc/test/evidence (`SW-400/R05/P0-12`).

## 2. Baseline — w400 left seven scenarios with zero evidence

w400 (`reports/evidence/v10-r05-faultlab-validation-2026-12-23.json`) reported
`verdict:"fail"`, 0/9 scenarios passed, 1/31 criteria passed, 4 observations and 1
detected negative control. Its `mappingSummary.unmappedScenarios` is exactly:

`process_loss_during_write`, `network_interruption`, `disk_pressure`, `worker_timeout`,
`model_exhaustion`, `duplicate_events`, `stalled_tool`.

This validation adds evidence for **four** of those seven. Three stay at zero evidence
(§6, G-W417-1). It does not change or re-use w400's mappings.

| After SW-417 | Count |
|---|---:|
| w400 zero-evidence scenarios now with any observation | **4 / 7** |
| w400 zero-evidence scenarios still with zero evidence | **3 / 7** |
| Added mapped criteria (observation + detected negative control) | **9** |
| Scenarios that pass the pure faultLab gate on these facts | **2** (`duplicate_events`, `model_exhaustion`) |
| Scenarios still blocked | **7** (`worker_timeout`, `stalled_tool` + five with no new mapping) |
| Criteria passed / missing / failed over all 31 | **9 / 22 / 0** |
| Blocking blockers | **44** — 22 evidence-missing + 22 negative-control-missing |
| Strict nine-scenario report verdict | **`fail`** |

## 3. Method — existing unmodified modules, deterministic injected inputs

All fixture clocks are injected epoch-ms constants: plan at `2026-12-23T09:00:00Z`,
observations based at `2026-12-23T10:00:00Z`, evaluation at `2026-12-23T10:10:00Z`.
No fixture reads the wall clock, uses randomness, sleeps, opens a network socket or
starts a process. The temp-runtime smoke uses `mkdtempSync` under the OS temp dir and
removes it in `finally`.

| Fixture | Existing module / call | Synthetic fault | What it actually did |
|---|---|---|---|
| `duplicate_events` | `runWatchdog.applyWatchdogObservation` | Deliver the same `(runId, seq=2)` observation twice to one state | First delivery is `stalled` → `retry` with `watchdog.retry_scheduled`; exact replay returns the same decision, the same state object and 0 events |
| `worker_timeout` | `runWatchdog.applyWatchdogObservation` | Worker stops heartbeating after applying one side effect | `heartbeat_lost` + `sideEffectState:uncertain` → `escalate` reason `side_effect_uncertain`, `retriesUsed:0`, retry budget untouched |
| `stalled_tool` | `runWatchdog.applyWatchdogObservation` | A tool call stops producing progress tokens and never returns | `stalled` → retries at 1000ms and 2000ms, budget 2/2, then `escalate`; a second run with `sideEffectState:in_flight` escalates with no retry |
| `model_exhaustion` | `failover.classifyProviderFailure` + `runWatchdog.applyWatchdogObservation` | Controlled quota stub text: "You have exceeded your quota for this billing period" | Classifier says `quota_exhausted`, `retryable:false`, `handoffRecommended:true`; repeated failure in the watchdog → `retry`, wait, `retry`, `escalate` after 2 retries |
| temp runtime smoke | `createApp()` + `v7Runtime.observeWatchdog` on a disposable SQLite DB | Same replay observation sequence | First delivery persists 3 watchdog events; replay adds 0 events; after `db.close()` + reopening the same temp DB the event count and `lastSeq=2` persist and a further replay still adds 0 events |

`evaluateInvariant`/`evaluateFaultLabRun` were then called on the observed facts. The
test re-derives every fact from the live fixture run; the JSON is not the source of
truth for the assertion.

## 4. Mapped facts and strict gate result

The plan is `predeclareFaultLabPlan({planId:'v10-r05-additional-fault-evidence-mapping'})`
over the default nine scenarios; digest
`sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac`.
Evaluation at the fixed clock gives report digest
`sha256:1b4047b25e046246bf1be3b2e6670e62686d619a4b8f3de0470eca00d1dec231`.
`verifyFaultLabReport(report).valid === true`; two evaluations are byte-identical.

### 4.1 Observations (outcome `pass`) and negative controls (outcome `fail`)

| Scenario | Criterion | Positive facts | Broken-fixture facts | Gate |
|---|---|---|---|---|
| `duplicate_events` | `dedupe` | received 2, unique 1, deduped 1, duplicateEffects 0 | received 2, unique 1, deduped 0, duplicateEffects 1 | **passed** |
| `duplicate_events` | `no_duplicate_side_effect` | expected 1, applied 1, duplicate 0 | expected 1, applied 2, duplicate 1 | **passed** |
| `duplicate_events` | `idempotency` | replays 1, identicalResponses 1, additionalEffects 0 | replays 1, identicalResponses 1, additionalEffects 1 | **passed** |
| `worker_timeout` | `no_duplicate_side_effect` | expected 1, applied 1, duplicate 0 | expected 1, applied 2, duplicate 1 | **passed** |
| `stalled_tool` | `bounded_retry_backoff` | retries 2, maxRetries 2, delaysMs [1000,2000], maxDelayMs 10000, exhausted true, escalated true | retries 3, maxRetries 2, delaysMs [1000,2000,4000], exhausted true, escalated false | **passed** |
| `stalled_tool` | `no_duplicate_side_effect` | expected 1, applied 1, duplicate 0 | expected 1, applied 2, duplicate 1 | **passed** |
| `model_exhaustion` | `bounded_retry_backoff` | retries 2, maxRetries 2, delaysMs [1000,2000], maxDelayMs 10000, exhausted true, escalated true | retries 3, maxRetries 2, delaysMs [1000,2000,4000], exhausted true, escalated false | **passed** |
| `model_exhaustion` | `no_silent_loss` | acknowledged 1, recovered 0, reportedLost 1, silentLost 0 | acknowledged 1, recovered 0, reportedLost 0, silentLost 1 | **passed** |
| `model_exhaustion` | `idempotency` | replays 1, identicalResponses 1, additionalEffects 0 | replays 1, identicalResponses 1, additionalEffects 1 | **passed** |

Every `evidenceRef` is a `repo:` text anchor in the new test file's fixture-builder
source (`resolveRepoReference` checks the file exists, is repo-relative, is non-empty
and contains the anchor). Each observation's `observedAt` is fixed at
`2026-12-23T10:00:09.000Z`; every negative control declares
`deliberatelyBroken: true`.

### 4.2 What each deliberately broken fixture does

| Broken fixture | Used for | Actual observed failure |
|---|---|---|
| Duplicate delivery after losing dedupe state (state rebuilt from seq=1 only) | `duplicate_events` ×3 | The watchdog emits a second `watchdog.retry_scheduled`; totals become 2 effects for 1 unique event |
| Side-effect state misreported as `none` after the worker had applied it | `worker_timeout` / `no_duplicate_side_effect` | Watchdog schedules a retry (delay 1000ms); synthetic worker applies the effect twice |
| Caller ignores escalation and takes one more retry (`boundedBackoffMs(3) = 4000`) | `stalled_tool` and `model_exhaustion` / `bounded_retry_backoff` | retries 3 > maxRetries 2; `escalated:false` |
| Side-effect state misreported as `none` while the stalled tool has an in-flight effect | `stalled_tool` / `no_duplicate_side_effect` | Watchdog schedules a retry; effect applied twice |
| Caller drops the escalation report | `model_exhaustion` / `no_silent_loss` | reportedLost 0, silentLost 1 (acknowledged 1 ≠ recovered 0 + reportedLost 0) |
| Fresh-state replay after rebuilding only seq=1..5, then delivering seq=6 again | `model_exhaustion` / `idempotency` | `watchdog.escalated` is emitted again; additionalEffects 1 |

These are deliberately broken **harness/caller** fixtures, not claims that the product
has those defects. Each was executed; its observed facts fail the same declared
invariant. They exist solely to show the faultLab negative-control detector can
distinguish the broken variant from the passing one.

### 4.3 Scenario statuses in the strict report

| Scenario | Status | Passed / missing / blocked |
|---|---|---:|
| `process_loss_during_write` | blocked | 0 / 4 / 0 |
| `network_interruption` | blocked | 0 / 4 / 0 |
| `disk_pressure` | blocked | 0 / 3 / 0 |
| `worker_timeout` | **blocked** | 1 / 2 / 0 |
| `model_exhaustion` | **pass** (pure gate only) | 3 / 0 / 0 |
| `duplicate_events` | **pass** (pure gate only) | 3 / 0 / 0 |
| `stalled_tool` | **blocked** | 2 / 1 / 0 |
| `partial_backup` | blocked | 0 / 3 / 0 |
| `concurrent_pause_cancel_steer_send_now` | blocked | 0 / 5 / 0 |

**The strict report is still `fail`**: 9 of 31 criteria pass, 22 are missing, 0
failed, 7 scenarios are blocked. There is no aggregate rescue or waiver path. The
two scenario passes are criterion-level model results from synthetic fixtures and
must not be quoted as an R05 pass or any product qualification.

## 5. Why two scenarios stay blocked

- `worker_timeout` has `no_duplicate_side_effect` evidence, but **not**
  `bounded_retry_backoff`: the watchdog correctly suppressed retry because the side
  effect was uncertain, so the observed retry count is 0. Mapping
  `{retries:0, delaysMs:[], exhausted:false, escalated:true}` would satisfy the
  generic checker only vacuously and would not exercise exponential backoff; it was
  deliberately not mapped.
- `worker_timeout` and `stalled_tool` have **no** `safe_checkpoint` evidence. The
  watchdog only carries caller-provided checkpoint metadata (`{id, at}`) and a
  `checkpoint.recommended` flag; it does not write, verify or prove resumability of
  a checkpoint. Reporting `checkpointWritten/checkpointVerified/resumable = true`
  from that would be fabricated. Those criteria remain missing.
- `model_exhaustion`'s `no_silent_loss` mapping uses the watchdog's
  `watchdog.escalated` event count for the synthetic run (acknowledged=1,
  recovered=0, reportedLost=1, silentLost=0). It is a local mapping of escalation
  to the invariant field, not a product job-ledger audit (G-W417-7).

## 6. Findings / gaps (all OPEN; no fixes in this validation)

| ID | Severity | Gap |
|---|---|---|
| G-W417-1 | **High** | **Three w400 zero-evidence scenarios still have zero evidence:** `process_loss_during_write`, `network_interruption`, `disk_pressure`. No safe existing injection produces the declared faultLab facts. The existing temp-SQLite `SQLITE_FULL` rollback test (`v7-e3-fixes.test.js`) does inject storage pressure, but it exposes no safe verified/resumable checkpoint and no bounded retry/backoff schedule for this scenario's three criteria; it was not force-mapped. |
| G-W417-2 | **High** | **Strict verdict remains `fail`.** 22/31 criteria missing; 7/9 scenarios blocked; 44 blocking blockers. This is not an R05 pass, not a live qualification and not a GO. |
| G-W417-3 | **High** | `worker_timeout` (1/3) and `stalled_tool` (2/3) are blocked on the criteria listed in §5. No verified/resumable checkpoint in the exercised modules. |
| G-W417-4 | **Medium** | **Fixtures exercise pure modules, not a live worker/tool/provider.** No process is killed, no network is dropped, no disk is filled, no tool executes and no provider is called. The observations are injected caller data. The temp-runtime smoke covers only `v7Runtime.observeWatchdog` persistence and replay dedupe. |
| G-W417-5 | **Medium** | **Observed retryability mismatch.** `classifyProviderFailure` returns `quota_exhausted` with `retryable:false`, `handoffRecommended:true`, while `runWatchdog` accepts the same state/signature as a repeated failure and schedules two retries (1000ms, 2000ms) before escalation. It does not consult the classifier's `retryable` flag. The `bounded_retry_backoff` facts pass, but the policy disagreement is unresolved and needs owner review; do not read the `model_exhaustion` pass as approval of retrying quota exhaustion. |
| G-W417-6 | **Medium** | **faultLab remains pure/unwired** (`runtimeWired:false`, `persistence:false`, `evaluatesInjectedEvidenceOnly:true`). No source imports it; no product route, scheduler, worker or UI reads this report. |
| G-W417-7 | **Low** | `model_exhaustion/no_silent_loss` is a local synthetic accounting model: `reportedLost` = count of `watchdog.escalated` events for the fake run. Not a job-ledger certification. |
| G-W417-8 | **Info** | All negative controls are deliberately broken harness/caller fixtures, not claimed product defects. They prove the detector rejects violations. |

## 7. Verification

```bash
# new validation — 8 tests, 8 pass, 0 fail, 0 skipped
node --test --test-reporter=spec \
  apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js

# full workspace suite on this worktree
TMPDIR=$(mktemp -d /tmp/shall-w417-suite.XXXXXX) npm test

# tracked + untracked (excluding git-ignored) secret scan
npm run secret-scan
```

| Check | Result |
|---|---|
| New test file | `node --test --test-reporter=spec apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` → **tests 8 · pass 8 · fail 0 · skipped 0 · exit 0**; all 8 also passed inside the full suite |
| Full workspace suite | `TMPDIR=$(mktemp -d /tmp/shall-w417-suite.XXXXXX) npm test` → **26 workspace summary blocks · tests 4086 · pass 4016 · fail 5 · cancelled 0 · skipped 65 · todo 0 · exit 1**. The suite is **not green on this branch**; see below. |
| Isolated rerun of 4 failing files | `node --test` on `v7-p001-integration`, `v7-p001-real-evidence`, `v7-p007-readiness-fixes`, `v7-p007-readiness-independent` → **tests 24 · pass 23 · fail 0 · skipped 1 · exit 0**; the four failures disappeared when the load was removed |
| Remaining suite failure | `apps/local-runtime/test/v10-r01-real-source-manifest.test.js:435` asserts the committed manifest's `repo.branch` equals the current branch. The w404 evidence records `swarm/v10-r01-real-source-manifest`; this worktree is `swarm/v10-r05-additional-fault-evidence`. This is a branch-bound pre-existing assertion, not caused by the new files; no source/evidence was edited to make it pass |
| Secret scan | `npm run secret-scan` → **passed — 1767 tracked text files, 0 findings** (current tree only, includes the three new files) |
| Full-suite side effect | `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was rewritten by the suite; restored with `git checkout --` before the secret scan and commit; not part of this change |

**Honest suite status:** the full suite exited 1. Four of the five failures
(`v7-p001-integration` and `v7-p001-real-evidence` "prompt scheduler did not become
idle"; `v7-p007-readiness-fixes` readiness refreshed-facts undefined;
`v7-p007-readiness-independent` `host.evidence.thermal` undefined on real OS facts)
passed in the isolated rerun above and are recorded as load-sensitive, not waived.
The fifth is the branch-bound r01 manifest assertion described above. This
validation does not claim a green full suite and does not edit existing tests or
evidence to obtain one.

### 7.1 What the evidence JSON validation checks

- `mappings` length 9; every mapping's observation/control facts equal the live
  fixture result; every fact key exactly matches the frozen criterion template.
- Every positive fact satisfies `evaluateInvariant`; every negative-control fact
  fails the same invariant.
- Both `evidenceRef`s resolve to a repo-relative existing file and contain their
  text anchor; the observation is `outcome:"pass"` and the control
  `deliberatelyBroken:true` / `outcome:"fail"`.
- `report.counts` and `report.digest` equal a freshly evaluated strict report; plan
  digest and scenario/criterion counts match.
- `referencedFileFingerprints` recompute exactly (byte count + SHA-256) for the
  unmodified source modules, the new test and the w400 baseline files.
- The w400 evidence really reports `scenariosPassed:0` and the same seven
  `unmappedScenarios`; the three still-unmapped names are recorded.

## 8. Limits

- Validation only: zero source edits, zero fixes to any gap. Does not resolve R05,
  R01/R02/R06/R07 or any candidate qualification. No GO.
- Synthetic deterministic watchdog/classifier fixtures only. No real fault was
  injected into a process, network, filesystem, worker, tool or provider.
- Only 4 of the 7 w400 zero-evidence scenarios got any new observation; three remain
  at zero evidence and two of the four are still blocked on missing criteria.
- `faultLab` facts are a declared contract; passing them is not proof of external
  truth. `evidenceRef` / `fixtureId` are caller strings. The pure gate does not
  verify provider policy, real job accounting or a verified/resumable checkpoint.
- The two scenario passes are local gate results over synthetic facts; the full
  nine-scenario verdict is **`fail`**. Do not quote a subset as an R05 pass.
- One host (macOS arm64) and Node v24.15.0. No elapsed qualification days.
- The temp-runtime smoke is a replay/persistence check through
  `v7Runtime.observeWatchdog` on a disposable SQLite DB; it does not execute the
  scheduler, a worker, a tool or a model provider.

### Next safe steps (outside this scope)

- Add a separately scoped, disposable harness for the three remaining zero-evidence
  scenarios and for a verified/resumable checkpoint with a real broken-so-far
  verification fixture — only where an existing safe injection seam can produce the
  exact facts.
- Resolve the G-W417-5 retryability mismatch with the owners of `failover.js` and
  `runWatchdog.js` before treating quota-exhaustion retry policy as correct.
- Do not merge this as an R05 pass, and do not label any subset as live
  qualification.
