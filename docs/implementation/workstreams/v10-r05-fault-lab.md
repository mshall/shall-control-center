# V10 R05 — pure controlled-failure scenario catalog and runner model

> **Status:** BUILT · FIXTURE_TESTED — pure deterministic module and tests only. **NOT WIRED, NOT MERGED.**
> **Branch:** `swarm/v10-r05-fault-lab` · **Base:** `cefc25b48e47cf20c27e4dfcf25d841334361fba` (`cefc25b`)
> **Worktree:** `.worktrees/worker-313-fault-lab` · **Task:** `SW-313/R05`
> **Timeline:** tree `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

**Directive anchors read:** `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16 R05 row
and gate ordering (plus P0-09 / V7-E3-03 rows in §8), `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md`
P0-09, `docs/implementation/workstreams/v71-p009-stop-control.md` and
`packages/shall-product/src/stopControl.js` (emergency-stop / in-flight semantics),
`packages/shall-product/src/evidenceGate.js` + `docs/implementation/workstreams/v10-qa01-evidence-gate.md`
(P0-08 evidence-record / negative-control shapes), and
`reports/evidence/v10-help-release-incorporation-2026-12-23.json`. The referenced private
55-line steer file is not present in this worktree; the incorporated §16 row and the
incorporation evidence were read instead. No real Kiorly, account, credential, patient or
private project data was accessed.

> **Evidence label:** BUILT · FIXTURE_TESTED (pure, in-memory, deterministic; caller-injected
> clock, facts and evidence references). **No fault was injected, no process killed, no
> network/disk/backup touched, no runtime route/UI/persistence added.** R05 at candidate
> scope remains **Deferred**; this is one pure-core contributor, not R05 completion and not
> independent verification.

---

## 1. Scope — three NEW files, nothing else

| File | Change |
|---|---|
| `packages/shall-product/src/faultLab.js` | **NEW** — 1,386-line pure controlled-failure catalog + sealed plan + fact evaluators + deterministic runner/report (only import: `node:crypto`). |
| `packages/shall-product/test/faultLab.test.js` | **NEW** — 17 focused `node:test` tests (all 9 scenarios pass/fail, missing negative control, broken invariant, duplicate effect, unrecoverable in-flight effect, bounded-retry escalation, digest determinism/tamper, purity). |
| `docs/implementation/workstreams/v10-r05-fault-lab.md` | **NEW** — this handoff. |

**No existing file was modified.** No `index.js` export, no `app.js` / `v3-client.js`, no route,
no UI, no migration, no scheduler/queue/worker/provider/policy change, no existing test touched.
`node_modules` was copied from the repository root only to run the package/full suites; it is
git-ignored and untracked. No merge, rebase, push or edit outside this worktree.

Import directly today:

```js
import {
  predeclareFaultLabPlan,
  createFaultLabRunner,
  evaluateFaultLabRun,
  evaluateInvariant,
  verifyFaultLabReport,
} from '@shall/shall-product/src/faultLab.js';
```

---

## 2. What landed

### 2.1 Predeclared scenario catalog — 9 scenarios, 31 critical criteria

`getFaultLabCatalog()` / `FAULT_LAB_SCENARIOS` is a deep-frozen, versioned
(`shall.faultLab.catalog.v1`, v1) catalog in a fixed order. Every criterion has
`criterionId === invariant`, `critical: true`, a human title and a predeclared expectation
string. Criteria come only from the catalog (a caller cannot add, reorder, weaken or
reclassify one in a plan).

| # | Scenario id | Planned injected fault | Predeclared critical invariants |
|---|---|---|---|
| 1 | `process_loss_during_write` | process lost after a durable checkpoint, before the write acknowledgement completes | `safe_checkpoint`, `no_silent_loss`, `idempotency`, `no_duplicate_side_effect` |
| 2 | `network_interruption` | response lost after the request was sent; retry/replay possible | `bounded_retry_backoff`, `idempotency`, `no_duplicate_side_effect`, `no_silent_loss` |
| 3 | `disk_pressure` | write path reports no space while checkpoint + next write are in progress | `safe_checkpoint`, `no_silent_loss`, `bounded_retry_backoff` |
| 4 | `worker_timeout` | worker stops acknowledging before the caller learns whether its side effect applied | `bounded_retry_backoff`, `no_duplicate_side_effect`, `safe_checkpoint` |
| 5 | `model_exhaustion` | model/provider reports quota/capacity exhaustion while work is pending | `bounded_retry_backoff`, `no_silent_loss`, `idempotency` |
| 6 | `duplicate_events` | the same event identity is delivered more than once | `dedupe`, `no_duplicate_side_effect`, `idempotency` |
| 7 | `stalled_tool` | a tool call stops producing progress and never returns | `bounded_retry_backoff`, `safe_checkpoint`, `no_duplicate_side_effect` |
| 8 | `partial_backup` | a backup is incomplete; only a verified checkpoint allows an honest recovery decision | `safe_checkpoint`, `no_silent_loss`, `idempotency` |
| 9 | `concurrent_pause_cancel_steer_send_now` | pause/cancel/Steer/Send now injected while work is active, then an emergency stop | `emergency_stop_blocks_new_work`, `in_flight_unrecoverable_reported`, `conflict_reporting`, `no_duplicate_side_effect`, `safe_checkpoint` |

Counts: **9 scenarios · 31 criteria · 31 critical gates · 9 distinct invariants** (4+4+3+3+3+3+3+3+5).
Every criterion is critical, so every one requires a negative control (§2.3).

### 2.2 Predeclared invariants and the exact facts each gate checks

`evaluateInvariant(invariantId, facts)` is a pure fact checker. It returns a frozen
`{ invariantId, ok, failures[] }`. Missing/malformed facts fail closed (`ok:false`); an
unknown invariant id throws. A criterion passes only when the recorded observation claims
`pass` **and** these facts satisfy the invariant — the claim alone never passes a gate.

| Invariant id | Predeclared expectation (short) | Required fact fields |
|---|---|---|
| `safe_checkpoint` | a checkpoint is written and verified before the unsafe step, and execution can resume from it | `checkpointWritten`, `checkpointVerified`, `resumable` (booleans, all true) |
| `no_silent_loss` | every acknowledged item is recovered or explicitly reported lost; silent loss is zero | `acknowledged`, `recovered`, `reportedLost`, `silentLost`; `silentLost === 0`, `acknowledged === recovered + reportedLost` |
| `idempotency` | replay of the same operation returns the identical receipt and adds no effects | `replays`, `identicalResponses`, `additionalEffects`; `identicalResponses === replays`, `additionalEffects === 0` |
| `no_duplicate_side_effect` | each expected side effect is applied exactly once | `expectedEffects`, `appliedEffects`, `duplicateEffects`; `appliedEffects === expectedEffects`, `duplicateEffects === 0` |
| `bounded_retry_backoff` | retries bounded, delays positive/non-decreasing/capped, exhausted budget escalates | `retries`, `maxRetries`, `delaysMs[]`, `maxDelayMs`, `exhausted`, `escalated`; `retries <= maxRetries`, `delaysMs.length === retries`, each `0 < delay <= maxDelayMs`, non-decreasing, `exhausted → escalated` |
| `conflict_reporting` | every concurrent conflict reported; no silent overwrite | `conflicts`, `reportedConflicts`, `silentOverwrites`; counts equal, `silentOverwrites === 0` |
| `dedupe` | duplicate deliveries deduplicated by event identity with no duplicate effects | `receivedEvents`, `uniqueEvents`, `dedupedEvents`, `duplicateEffects`; `uniqueEvents + dedupedEvents === receivedEvents`, `duplicateEffects === 0` |
| `emergency_stop_blocks_new_work` | after the emergency stop barrier no new work or retry is admitted | `attemptsAfterStop`, `admittedAfterStop`; `admittedAfterStop === 0` and `<= attemptsAfterStop` |
| `in_flight_unrecoverable_reported` | every in-flight unrecoverable effect reported; never falsely shown as Stopped | `inFlightUnrecoverable`, `reportedUnrecoverable`, `falselyReportedStopped`; counts equal and `falselyReportedStopped === false` |

All count fields must be non-negative integers; boolean facts must be real booleans.
`faultLabCriterionTemplate(scenarioId, criterionId)` returns the expected fact field names
and expectation for a criterion.

### 2.3 Sealed predeclaration and negative controls

`predeclareFaultLabPlan({ planId?, scenarioIds? }, { now | clock })` builds the plan **before**
any evidence is recorded:

- `schema: 'shall.faultLab.plan.v1'`, `version: 1`, `planId` (default `v10-r05-fault-lab`),
  `predeclaredAt` from the injected clock, the catalog scenarios/criteria, and a
  `digest = 'sha256:<hex>'` over canonical JSON.
- `scenarioIds` may select a subset; output is always in catalog order, so the plan digest
  does not depend on input order. Unknown/duplicate/empty ids throw.
- `validateFaultLabPlan(plan)` rebuilds the expected catalog payload and verifies the digest
  (`faultLab/plan-tampered`, `faultLab/plan-digest-mismatch`). A caller cannot alter an
  expectation, critical flag or criterion id.

Every critical criterion requires a negative control. A negative control is a record with
`deliberatelyBroken: true` whose `outcome` is `fail` and whose facts **fail the same
predeclared invariant evaluator**. Outcomes:

| Negative control state | Meaning | Blocking code |
|---|---|---|
| `detected` | outcome is `fail` and the facts violate the invariant | — (criterion can pass) |
| `missing` | no negative control was recorded for the critical criterion | `faultLab/negative-control-missing` |
| `missed` | the deliberately broken fixture claims `pass`, or its facts satisfy the invariant | `faultLab/negative-control-missed` |
| `not_required` | non-critical criterion only (no catalog criterion is non-critical today) | — |

A control without `deliberatelyBroken: true` is rejected at record time
(`faultLab/invalid-negative-control`); it cannot be recorded as an ordinary observation.

### 2.4 Observation / negative-control record shape

Observations are **injected data**, not actions. `recordObservation(record)` accepts:

```js
{
  scenarioId: 'duplicate_events',
  criterionId: 'dedupe',
  outcome: 'pass',                    // claimed outcome: 'pass' | 'fail'
  facts: { receivedEvents: 4, uniqueEvents: 2, dedupedEvents: 2, duplicateEffects: 0 },
  evidenceRef: 'receipt:dedupe-1',    // required non-empty; opaque to this core
  fixtureId: 'disposable-fixture-1',  // required non-empty; caller-owned fixture id
  observedAt: 1234567890123,          // optional; defaults to the injected clock
  notes: 'optional, max 2000 chars',
}
```

`recordNegativeControl(record)` accepts the same fields plus `deliberatelyBroken: true` and
optional `brokenFixture` (a short description of the deliberate break). Unknown fields,
unknown scenario/criterion, bad outcome, non-object facts, non-JSON facts, empty
`evidenceRef`/`fixtureId`, a timestamp before `plan.predeclaredAt`, and a second record for
the same scenario+criterion all throw `FaultLabError` with a `faultLab/...` code. Records are
deep-cloned and deep-frozen, so later caller mutation cannot change evidence. Insertion
order does not matter; the report is always ordered by the plan.

### 2.5 Runner evaluation semantics

`createFaultLabRunner({ plan, clock })` → `FaultLabRunner` with
`recordObservation(record)`, `recordNegativeControl(record)`, `snapshot()` and `evaluate()`.
`evaluate()` returns a deep-frozen `shall.faultLab.report.v1` report:

- **criterion.status**
  - `missing` — no observation recorded (blocker `faultLab/evidence-missing`);
  - `failed` — the observed facts violate the invariant (`faultLab/invariant-violated`) or
    the observation itself claims `fail` (`faultLab/observation-failed`);
  - `blocked` — observation passed but a required negative control is missing or missed;
  - `passed` — observation claims pass, facts satisfy the invariant, and the negative control
    is `detected`.
- **scenario.status** — `pass` only when every criterion passed; `fail` if any criterion
  failed; otherwise `blocked`.
- **report.verdict** — `pass` only when all 31 (or all selected) criteria passed; otherwise
  `fail`. There is no partial/percentage verdict and no waive path.
- Per criterion the report records `evidence { outcome, evaluatedOutcome, evidenceRef,
  fixtureId, observedAt, recordedAt, notes, failures }` and `negativeControl { required,
  present, status, outcome, evaluatedOutcome, evidenceRef, fixtureId, brokenFixture,
  observedAt, recordedAt, failures, deliberatelyBroken }`, plus `critical`, `title` and
  `expectation`. Missing criteria are always present in the report, never omitted.
- `counts` covers scenarios passed/failed/blocked, criteria passed/failed/missing/blocked,
  critical criteria, observations, negative controls required/detected/missing/missed.
- `blockers[]` (and parallel `retestPaths[]`) are ordered by plan order and carry `code`,
  `severity: 'blocking'`, `scenarioId`, `criterionId`, `invariant`, plain `reason`,
  plain `remedy` and, where useful, `failures[]` (verbatim invariant failures).
- The report includes `planId`, `planDigest`, `predeclaredAt` and injected-clock
  `evaluatedAt`. `report.digest` is SHA-256 over canonical JSON without `digest`;
  `verifyFaultLabReport(report)` recomputes it and returns `{ valid, digest, expectedDigest,
  reason }`.

`evaluateFaultLabRun({ plan, observations, negativeControls }, { now | clock })` is the
stateless convenience wrapper and produces the same report/digest for the same inputs and
injected time. `snapshot()` gives a frozen JSON-safe view `{ schema:
'shall.faultLab.snapshot.v1', planDigest, observations, negativeControls }` (there is no
restore API in this slice).

### 2.6 Determinism, cost and purity

- Canonical JSON sorts object keys; arrays stay in plan order; SHA-256 digests are stable.
  Same plan + evidence + injected clock sequence → byte-identical `canonicalJson(report)`,
  same `report.digest`; submission order reversed → identical report. A different
  `evaluatedAt` from the injected clock changes the digest (expected).
- No wall-clock fallback: `predeclareFaultLabPlan` and `evaluateFaultLabRun` need
  `{ now }` or `{ clock }`; a runner needs `clock`. Missing clock throws
  `faultLab/clock-required`. The clock is called once for predeclare, once per recorded
  record (default `observedAt`/`recordedAt`), and once per `evaluate()`.
- `FAULT_LAB_CAPABILITIES` declares the boundary: `injectsFaults:false`,
  `writesFilesystem:false`, `usesNetwork:false`, `spawnsProcesses:false`,
  `readsWallClock:false`, `usesRandomness:false`, `executesTools:false`,
  `runtimeWired:false`, `persistence:false`, `evaluatesInjectedEvidenceOnly:true`.
- The module's only import is `node:crypto` (`createHash`). No `fs`, `net`, `http`,
  `child_process`, `process.*`, timers, `Math.random`, `Date.now`, `fetch` or `require`.
  A test source-scans for these.

---

## 3. Tests and verification

Run commands (from the worktree root unless shown):

```bash
node --test packages/shall-product/test/faultLab.test.js
cd packages/shall-product && node --test test/*.test.js
cd ../.. && npm test
npm run secret-scan
```

| Check | Result |
|---|---|
| `node --test packages/shall-product/test/faultLab.test.js` | **17 tests · 17 pass · 0 fail · 0 skipped** (≈235 ms) |
| `cd packages/shall-product && node --test test/*.test.js` | **1,008 tests · 1,008 pass · 0 fail · 0 skipped** (includes the 17 new tests; ≈23 s) |
| `npm test` (full workspace) | **3,008 tests · 2,960 pass · 0 fail · 48 skipped · exit 0** (includes the 17 new tests; skip count is pre-existing) |
| `npm run secret-scan` | **passed — 1,477 tracked text files, 0 findings** (current tree only) |

**Pinned determinism fixture** (same facts, evidence refs and timestamps as the test helper;
`predeclaredAt = 2026-12-23T10:00:00.000Z`, `evaluatedAt = 2026-12-23T10:05:00.000Z`):
full plan digest `sha256:87d73cce8a137e9ad027010b98bd218ef75bda7501965d071de5d6b37a36fc71`
→ all-pass report digest `sha256:7e1ff533b1f167b2254fe12a687298351886b6adfaa908875752f24d04ce4624`
with `verdict:pass`, 31/31 criteria passed, 31 observations and 31 detected negative controls.
Any changed fact, timestamp or injected clock value changes the report digest (tested).

The 17 tests cover, in order:

1. catalog declares all nine scenarios + exact predeclared invariant mapping (31 criteria,
   every one critical, expectations, fact field names, frozen catalog, capabilities);
2. predeclaration is sealed/deterministic, order-insensitive, tamper-detected, clock required,
   and input cannot add/reorder criteria;
3. every invariant passes declared good facts and fails its broken variant; missing/malformed
   facts fail closed; unknown invariant throws;
4. bounded retry overflow, decreasing/uncapped delays and unescalated exhaustion all fail
   (direct and via report);
5. duplicate side effects fail — including when the observation claims `pass`;
6. emergency stop blocks new work; unrecoverable in-flight effects must be fully reported
   (and `falselyReportedStopped:true` fails);
7. all nine scenarios pass only with complete observations and detected negative controls;
8. every scenario fails closed when its observation is missing;
9. every scenario fails when its invariant facts are broken (broken invariant detected);
10. missing negative control blocks **every** critical criterion (all 31 checked), and an
    evidence-free run still reports all 31 criteria as missing;
11. a negative control that does not fail the broken fixture is `missed` and blocks (both
    "claims fail but facts pass" and "broken facts but claims pass");
12. an observation claiming `fail` is a failing criterion even when its facts pass;
13. reports and digests are deterministic and submission-order independent; runner and
    stateless wrapper agree; different injected time changes the digest;
14. report digests detect tampering; evidence isolated from caller mutation; snapshot shape;
15. evidence record validation, duplicate rejection, negative-control flag required, clock
    required, invalid clock detection;
16. plan subset limits evidence to its scenario/criteria only; criterion template;
17. purity scan (only `node:crypto` import, no forbidden APIs) and exact injected-clock call
    counting.

**Full-run note:** the full suite reported 48 skipped tests (same class as the previous
handoff's 47/48 pre-existing skips; they are in untouched suites — no new test is skipped).
No test failed and no failure was retried/waived.

**Test-run side effect cleaned up:** the existing `v64-app-bundle-updater` test rewrote
`reports/evidence/v64-app-bundle-updater-2026-12-22.json` with new timestamps during `npm test`.
That tracked file was restored with `git checkout --` afterwards; the final worktree diff is
exactly the three new files in §1 (no existing file modified).

---

## 4. How a caller should use it (and what it still does not prove)

1. `predeclareFaultLabPlan({}, { now: T0 })` — seal the plan before running anything.
2. In a **disposable fixture**, run the scenario with the injected fault by your own harness
   (this module does not do that). Capture the resulting facts for each criterion, an
   `evidenceRef`, and a `fixtureId`; record a passing observation per criterion.
3. Run the same criterion against a **deliberately broken** fixture; record its failing
   observation as a `negative_control` (`deliberatelyBroken:true`, `outcome:'fail'`, facts
   that fail the invariant evaluator).
4. `evaluate()` → keep the frozen report and its `digest`; `verifyFaultLabReport(report)`
   later for tamper-evidence. Feed a passing report (and its evidence references) into the
   broader P0-08 evidence gate/candidate binding as one R05 input — not as R05 completion.

What this model enforces: predeclared expectations; fact-checked failure detection (claim
cannot override facts); mandatory negative controls for every critical gate; explicit
missing/missed/invalid evidence; no silent loss/duplicate side effect; bounded backoff and
escalation; conflict reporting; safe checkpoint; dedupe; emergency-stop admission blocking;
unrecoverable in-flight reporting; deterministic, tamper-evident report digest.

---

## 5. Limits (honest — do not over-claim)

- **Pure core only; not fault injection.** This module plans and evaluates records. It does
  not kill processes, fill disks, drop network connections, time out workers, exhaust models,
  stall tools, damage backups, inject duplicate events or operate pause/cancel/Steer/Send now.
  All "observations" are caller-supplied/injected data. No real fault was exercised.
- **No claim about the runtime.** No `app.js`, UI, route, scheduler, worker, provider,
  persistence, migration, policy or stop-control integration exists here. It is not wired and
  not merged. Nothing was added to `index.js`.
- **Trust boundary.** Facts, fixture ids, evidence refs and timestamps are caller-supplied.
  A caller able to fabricate internally consistent inputs can produce a passing report.
  Digests are unkeyed SHA-256 (tamper-evidence, not signatures/authentication). There is no
  independent reviewer, reviewer identity, requirement binding or source/build/dependency
  digest binding in this slice; combine with `evidenceGate.js` for candidate binding.
- **No fixture authenticity.** The core cannot verify that a `fixtureId` was a disposable
  fixture, that a negative control truly exercised a broken build, or that an `evidenceRef`
  resolves to a receipt. No frozen file digests are computed for evidence.
- **No recovery-time / performance measurement.** Facts are schema-defined counts/booleans.
  There is no wall-time, latency, sleep, restart, real backup-restore or multi-process
  concurrency observation; real elapsed R06 windows are out of scope (0 real days).
- **Fixed, small fact model.** Each invariant is intentionally simple and deterministic;
  richer receipts (e.g. per-item loss lists, exact retry jitter schedules, conflict ids) are
  flattened to the declared counts/booleans. Out-of-vocabulary facts are ignored, not
  rejected. Malformed/missing declared fields fail closed.
- **Plan scope.** Only the sealed catalog can be planned: no custom scenarios or custom
  criteria; all catalog criteria are critical. Non-critical criterion handling exists in the
  code path but no such criterion is declared. `snapshot()` exists but there is no
  persistence/restore/append-only storage or load-from-snapshot API.
- **Status.** R05 remains **Deferred** at candidate scope; this is BUILT · FIXTURE_TESTED
  pure-core work only. It does not satisfy R01/R02/R06/R07, does not replace independent
  verification, and grants no Kiorly access or GO verdict.

## 6. Next safe steps (outside this scope)

- Wire the runner to a separate disposable-fixture fault harness (process/drop/disk/timeout/
  duplicate/backup/pause/cancel/Steer/Send-now) and capture real observations; that needs
  separate scope, ownership and isolation — do not edit this core's catalog to fake it.
- Bind passing reports/evidence refs into the existing P0-08 evidence gate and the final
  candidate qualification; rerun on the exact integrated candidate (R01/R02/R07).
- Add independent review and persistence only in a separately scoped change; never self-certify
  past the current pending R05 status.
