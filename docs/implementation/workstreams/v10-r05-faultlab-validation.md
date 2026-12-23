# V10 R05 / P0-12 — independent validation of the faultLab catalogue and partial runtime evidence mapping

> **Status:** INDEPENDENT_REFERENCE_VALIDATED · FIXTURE_TESTED — **6/6 new tests pass; mapping is partial; 0 of 9 scenarios pass.**
> **Task:** `SW-400 / R05 / P0-12` · **Branch:** `swarm/v10-r05-faultlab-runtime-validation` · **Base:** `1b1b5528a25b56fa0036ce1abae60ba86563ee00`
> **Worktree:** `.worktrees/worker-400-fault-validation` · **Timeline:** tree `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

> **Evidence label:** INDEPENDENT_REFERENCE_VALIDATED for four existing synthetic runtime
> reproductions; FIXTURE_TESTED for the pure faultLab gate-model assertions in the new test.
> **Not live qualification, not an R05 pass, not self-certification.** No source file was edited;
> the commit contains exactly the three NEW files in §1.

**Directive/inputs read (read-only):** `packages/shall-product/src/faultLab.js` and
`packages/shall-product/test/faultLab.test.js`; `docs/implementation/workstreams/v10-r05-fault-lab.md`;
the w373 readiness validation handoff and evidence
(`worker-373-readiness-validation`, commit `43d2b30`), the w376 qualification runtime validation
handoff/evidence (`worker-376-qualification-validation`, `1367430`), and the w384 Stop Control
accessibility audit handoff/evidence (`worker-384-stop-ui-a11y`, `ba8061c`); the merged w377-w363
stop/direct-execute fixes and tests; the w369 schedule-barrier fix tests and handoff; and the
w367 restore-drill evidence JSON. All are present in base `1b1b552`.

---

## 1. Scope — three NEW files only, no source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-r05-faultlab-validation.test.js` | **NEW** — 6 always-on, deterministic `node:test` tests (pure faultLab gate model; no server, no temp DB, no fault injection). |
| `docs/implementation/workstreams/v10-r05-faultlab-validation.md` | **NEW** — this handoff. |
| `reports/evidence/v10-r05-faultlab-validation-2026-12-23.json` | **NEW** — machine-readable counts, digests, mappings, real reference fingerprints, findings and limits. |

No edit to `faultLab.js`, its existing tests, runtime source, routes, UI, schema, migrations,
package manifests, existing tests or existing evidence. No merge/rebase/push. `node_modules` was
copied from the repository root only to run tests (git-ignored and untracked).

---

## 2. Catalogue validation — 9 scenarios, 31 critical criteria

The new test independently re-derives the declared matrix from the R05 contract and asserts:

| Check | Result |
|---|---|
| scenario ids exactly 9, in declared order; invariant ids exactly 9 distinct | PASS |
| per-scenario criteria exactly match the ordered matrix `4,4,3,3,3,3,3,3,5` = **31** | PASS |
| every criterion has `critical: true`; `criterionId === invariant`; title/expectation non-empty | PASS **31/31** |
| `faultLabCriterionTemplate(...).facts` equals the invariant definition facts for all 31 | PASS |
| frozen catalog/scenarios/criteria; unique (scenario, criterion) pairs | PASS |
| `FAULT_LAB_CAPABILITIES`: pure, injected-evidence-only, `runtimeWired:false`, no fault/fs/net/process/clock/random/tool/persistence | PASS |

Every scenario therefore requires a negative control for **every** criterion (all 31 are critical).
For each of the nine scenarios a subset plan with all passing observations and **no** negative
control produced `scenario.status:'blocked'`, every criterion `blocked`, `criteriaPassed:0`,
`negativeControlsRequired === negativeControlsMissing === criteria`, and `verdict:'fail'`.

### 2.1 Negative controls and no aggregate rescue

Using a pure gate-model fixture (labelled fixture-only, **not** runtime evidence):

| Probe | Observed |
|---|---|
| all 31 passing observations + 31 detected controls | `verdict:pass`, 31 passed, 0 blockers |
| remove one required control, observation facts still pass | that criterion `blocked` (`missing`); **30 passed cannot rescue** — verdict `fail`, 8 scenarios pass / 1 blocked |
| control claims `fail` but its facts satisfy the invariant | `missed`, criterion `blocked`, `negativeControlsMissed:1`, verdict `fail` |
| control claims `pass` but its facts break the invariant | `missed`, criterion `blocked`, verdict `fail` |
| one observation has facts violating a critical invariant | criterion `failed` (`faultLab/invariant-violated`), scenario `fail`; 30/31 passed cannot rescue: verdict `fail` |
| one observation omitted | criterion `missing`; 30 passed cannot rescue; all 31 criteria still present in report; verdict `fail` |

So missing or failed critical criteria always block the criterion/scenario/verdict; there is no
waive path, score ratio, or aggregate-rescue rule in the model.

---

## 3. Runtime evidence mapping — four existing synthetic reproductions, no fabricated controls

`REPRODUCTIONS` in the new test maps **four** reproductions from distinct committed files into
faultLab input. Each `evidenceRef` is a `repo:<relative-path>#<marker-or-JSON-pointer>`; the test
asserts the path is inside the repository, exists, is non-empty, and that the marker or JSON
pointer resolves. It also asserts the exact source assertion substrings and derived facts. None of
these mappings is a newly injected fault.

| # | Existing synthetic reproduction / source | faultLab scenario → criterion | Mapped facts | faultLab result |
|---|---|---|---|---|
| M1 | **w377 / W374-D1** direct execute: a project-scoped pause returns 409 `stop/claim-revoked` before the runner; `calls.length === 0`, `execution_contexts === 0`. Source: `apps/local-runtime/test/v7-direct-execute-spending.test.js` (W374-D1 project-scoped pause test; merged with the w363 stop fixes). | `concurrent_pause_cancel_steer_send_now` → `emergency_stop_blocks_new_work` | `attemptsAfterStop:1, admittedAfterStop:0` (one post-pause POST, zero admitted) | facts pass; **blocked — no negative control** |
| M2 | **w369 / W362-F1** schedule barrier: three barrier ticks keep the run queued at attempt 1 (`claimed:0`, `barrierDeferred:1` each); after resume exactly one prompt / one worker call / one succeeded run; later ticks claim 0. Source: `apps/local-runtime/test/v7-schedules-defect-fixes.test.js` (default retryMax=1 test). | `concurrent_pause_cancel_steer_send_now` → `no_duplicate_side_effect` | `expectedEffects:1, appliedEffects:1, duplicateEffects:0` | facts pass; **blocked — no negative control** |
| M3 | **w367 / R02 restore drill** on the real isolated restore service: backup verified, restore complete and schema verified; wrong passphrase and a tampered archive both fail `ERR_BACKUP_AUTH_FAILED` and leave **all targets absent**. Source: committed `reports/evidence/v10-r02-restore-drill-real-receipts-2026-12-23.json`. | `partial_backup` → `safe_checkpoint` | positive `{checkpointWritten:true, checkpointVerified:true, resumable:true}`; negative control `{checkpointWritten:true, checkpointVerified:false, resumable:false}`, `deliberatelyBroken:true` | facts pass; negative control **detected**; **criterion passed** |
| M4 | **w356 / v7.1 P0-09 stop-control independent validation** (w363 fixes in base): after one pending and one unknown effect, `unresolvedEffectIds` has both (length 2), view is `reconciling` with `stopped:false`, resume is blocked with both ids. Source: `apps/local-runtime/test/v7-p009-stop-independent-validation.test.js` + `reports/evidence/v7-p009-stop-independent-validation-2026-12-23.json` (`C08`). | `concurrent_pause_cancel_steer_send_now` → `in_flight_unrecoverable_reported` | `inFlightUnrecoverable:2, reportedUnrecoverable:2, falselyReportedStopped:false` | facts pass; **blocked — no negative control** |

**Why only one negative control:** M3 uses the committed service negative controls — the wrong
passphrase / tampered archive are deliberate broken-fixture runs recorded in the same evidence
JSON (`negativeControls.wrongPassRestore`, `.tamperedRestore`, `.allTargetsAbsent:true`). No
existing runtime test provides a *deliberately broken* fixture for the stop barrier, schedule
barrier or unresolved-effect mappings whose facts would violate the same faultLab invariant.
None was invented. Those three criteria are therefore blocked for a missing control; the existing
negative controls were not stretched to cover different criteria.

`restoreEvidence.evaluation.verdict` remains **`blocked` with 27 blockers** (`checks.restore:false`,
`space:false`, etc., including `data_row_missing:15` from intentional exclusions). M3's
`safe_checkpoint` fact mapping is a local criterion-level observation of service-level
verify/restore facts; it does **not** override or pass the restoreDrill evaluator and is not an
R02/restore qualification. The new test asserts this blocked verdict so the limit cannot be lost.

---

## 4. Honest mapped report (deterministic; injected clock only)

Plan: `predeclareFaultLabPlan({planId:'v10-r05-faultlab-validation-mapping'}, {now:2026-12-23T02:00:00.000Z})`
`planDigest = sha256:f544f61c7cab14980a55616fa63b502c8cc0e735a27b23a2e0333cac3f26a4d8`
Evaluation at `2026-12-23T02:05:00.000Z`; four observations at `T0+1500`, one control at `T0+2000`.

`reportDigest = sha256:230b97c0d57f9db331bebfd0c1f9b969a977a4359d510a37bfc81d3593672e41`

| count | value |
|---|---:|
| scenarios | 9 |
| scenarios passed / failed / blocked | **0 / 0 / 9** |
| criteria / critical | 31 / 31 |
| criteria passed / failed / missing / blocked | **1 / 0 / 27 / 3** |
| observations | 4 |
| negative controls recorded | 1 |
| negative controls required / detected / missing / missed | **31 / 1 / 30 / 0** |
| blockers (all `blocking`) | **57** — 27 `faultLab/evidence-missing` + 30 `faultLab/negative-control-missing` |
| verdict | **`fail`** |

`verifyFaultLabReport(report).valid === true`; a second evaluation with the same inputs and clock
returns byte-identical JSON and the same digest. The report still lists all 31 criteria and all
nine scenarios; none is omitted.

### 4.1 Scenario-level picture

| Scenario | Observed criteria | Scenario status / what remains |
|---|---|---|
| `concurrent_pause_cancel_steer_send_now` | **3** — `emergency_stop_blocks_new_work`, `no_duplicate_side_effect`, `in_flight_unrecoverable_reported` (all facts pass; all **blocked** waiting for negative controls) | blocked; `conflict_reporting`, `safe_checkpoint` missing; all 5 need negative controls |
| `partial_backup` | **1 passed** — `safe_checkpoint` (observation + detected negative control) | blocked; `no_silent_loss`, `idempotency` missing and have no negative control |
| `process_loss_during_write` | 0 | blocked — all 4 missing; pure/pending |
| `network_interruption` | 0 | blocked — all 4 missing; pure/pending |
| `disk_pressure` | 0 | blocked — all 3 missing; pure/pending |
| `worker_timeout` | 0 | blocked — all 3 missing; pure/pending |
| `model_exhaustion` | 0 | blocked — all 3 missing; pure/pending |
| `duplicate_events` | 0 | blocked — all 3 missing; pure/pending |
| `stalled_tool` | 0 | blocked — all 3 missing; pure/pending |

**Evidenced now (partial, criterion-level only):** `concurrent_pause_cancel_steer_send_now` (3 of 5
criteria, facts pass, all blocked by missing negative controls) and `partial_backup` (1 of 3
criteria, passed with detected control). **Not evidenced now:** 27 criteria and all 7 other
scenarios. **No scenario passes.** **faultLab remains pure and unwired**: a source scan in the
new test finds no `faultLab.js` import in `apps/local-runtime/src/app.js`, `server.js` or
`v3-client.js`; `runtimeWired:false`, `persistence:false`.

### 4.2 w373 / w376 / w384 inputs — read but not mapped

- **w373 readiness validation** (8 tests; real OS host facts, readiness/controls) found F1 (boot
  host facts frozen/labelled fresh), F2 budget flag without limits, F3 egress optional, F4
  in-memory recheck, F5 read side effect. Its synthetic host-fact/readiness probes are not a
  faultLab scenario criterion and do not emit the faultLab facts (e.g. a low-disk readiness
  degradation is not a persistence-write `disk_pressure` fault with checkpoint/retry facts).
  Not mapped; F1/F2/F3 remain readiness findings, not R05 evidence.
- **w376 qualification runtime validation** (17 tests; 1 High / 2 Low) found unattended readiness
  not re-enforced mid-run (F1), overlapping qualification days double-count (F2), pause-after-gap
  guidance (F3). These are qualification claim-validation findings and contain **0 real
  qualification days**; they emit no faultLab facts and are not mapped.
- **w384 Stop Control UI accessibility audit** (132 checks, 127 pass, 31/31 contract; 10 findings)
  exercised real stop states including unresolved effects, blocked resume, a real 503 tampered
  state and an injected nameless-button negative control. It is UI/a11y evidence, not numeric
  faultLab facts; not mapped. (It supports the stop-path directionality only.) Its nameless-button
  control is not a faultLab negative control for any invariant.

No claim from w373/w376/w384 is reclassified as faultLab evidence.

---

## 5. Findings / gaps (all OPEN; no fixes in this validation)

| ID | Severity | Gap |
|---|---|---|
| G1 | **High** | **R05 is not satisfied.** 0/9 scenarios pass; only 4/31 criteria have mapped observations (3 blocked, 1 passed) and 27 criteria are missing. Do not claim R05 completion or live qualification. |
| G2 | **High** | **Negative controls are missing for 30/31 criteria.** Three mapped criteria (stop barrier, schedule barrier, stop unresolved effects) have passing facts but no real deliberately broken fixture for the same invariant; they stay blocked. Only the restore M3 criterion has a detected control. Do not reuse unrelated failures as controls. |
| G3 | **High** | **Seven scenarios have no runtime evidence mapped at all:** `process_loss_during_write`, `network_interruption`, `disk_pressure`, `worker_timeout`, `model_exhaustion`, `duplicate_events`, `stalled_tool`. No available runtime harness injects the declared faults with those faultLab fact shapes. In particular **no ENOSPC/disk-full persistence fault reproduction was found**; readiness/low-disk probes are not this scenario. A routing quota-exhaustion test exists but does not expose the `bounded_retry_backoff` delay/retry schedule facts, so it was not force-mapped. |
| G4 | **Medium** | **M3 is local only.** `restoreEvidence.evaluation.verdict` is `blocked` with 27 blockers (15 intentional row exclusions, missing ordered steps/space/account manifest/runtime manifest); `checks.restore:false`. `safe_checkpoint` passing at faultLab criterion level is **not** a restoreDrill pass and not an R02 qualification. |
| G5 | **Medium** | **Pure/unwired.** No runtime source imports `faultLab.js`; there is no plan/report persistence, route, UI, scheduler or harness integration. This validation invokes the pure module directly from a test only. |
| G6 | **Low** | **Non-critical/`not_required` path unreachable in the declared catalog** — all 31 criteria are critical, so the non-critical branch exists in code but no declared criterion exercises it. |
| G7 | **Low** | **Reference resolution is validation-test-only.** faultLab itself only carries opaque `evidenceRef` strings and never resolves/verifies them; digests are unkeyed SHA-256 (tamper-evidence, not signatures). This test's `repo:`+marker/JSON-pointer resolver enforces that our four refs exist; that guarantee is not part of faultLab. |
| G8 | **Info** | The mapped facts are coarse aggregate counts/booleans derived from existing assertions/evidence, not a new independent fault injection. No timing, real restart, network/disk/process fault, or full scenario was exercised. w373/w376/w384 do not supply faultLab fact sets. |

---

## 6. Verification

```bash
# new validation: 6 tests · 6 pass · 0 fail · 0 skipped
node --test --test-reporter=spec apps/local-runtime/test/v10-r05-faultlab-validation.test.js

# existing synthetic runtime reproductions referenced by the mapping (re-run on this base)
node --test apps/local-runtime/test/v7-direct-execute-spending.test.js \
  apps/local-runtime/test/v7-p009-stop-independent-validation.test.js \
  apps/local-runtime/test/v7-schedules-defect-fixes.test.js
# 40 tests · 40 pass · 0 fail · 0 skipped

# w367 restore evidence reproduction (opt-in; evidence path overridden to a temp file)
SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1 \
SHALL_V10_R02_RESTORE_DRILL_RECEIPTS_EVIDENCE=../../../../../../../../private/tmp/w400-restore-evidence.json \
node --test apps/local-runtime/test/v10-r02-restore-drill-real-receipts.test.js
# 1 test · 1 pass · 0 fail · 0 skipped; restoreDrill verdict blocked, 27 blockers
```

The final workspace-level checks are below; `reports/evidence/v10-r05-faultlab-validation-2026-12-23.json`
holds the exact digests and file fingerprints of every referenced source.

| Check | Result |
|---|---|
| `TMPDIR=$(mktemp -d /tmp/shall-w400-suite.XXXXXX) npm test` | **26 workspace blocks · tests 3966 · pass 3903 · fail 0 · cancelled 0 · skipped 63 · exit 0** (includes the 6 new tests) |
| `npm run secret-scan` | **passed — 1721 tracked text files, 0 findings** (current tree, includes untracked new files) |
| full-suite side effect | `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was rewritten by the suite; restored with `git checkout --` before commit, not part of this change |

The 63 skips are pre-existing/opt-in (same class as prior handoffs); the new validation file has
0 skipped and all 6 pass. No test failed; no failure was waived or retried to hide it. The final
worktree has only the three new files in §1.

---

## 7. Limits

- Validation only; **zero source edits**, zero fixes to any open gap. Does not resolve R05,
  R01/R02/R06/R07 or any candidate qualification; no GO verdict, no live qualification.
- Four mappings are not a fault harness. Facts come from existing synthetic tests/evidence via
  asserted source anchors and the committed JSON; this validation did not re-run them inside its
  own test process (they were re-run separately, §6). The pure gate-model fixtures are not runtime
  evidence.
- No actual fault injection, process kill, network drop, disk fill, worker timeout, provider
  exhaustion, duplicate delivery, stalled tool, backup damage or pause/cancel/Steer/Send-now
  concurrency beyond what existing tests recorded.
- One host (macOS arm64, Node v24.15.0) and one clock; facts are deterministic fixtures, not
  performance measurements. No real elapsed qualification days.
- `evidenceRef` and fixture ids are caller data; a caller able to fabricate internally consistent
  facts can make faultLab pass a criterion. The gate model is not a proof of external truth.
- Existing restore evidence is from the w367 run; the re-run reproduced the same key booleans
  and 27 blockers but new ids/paths/digests (expected). Tests assert booleans/outcome/blocker
  count, not volatile ids.

### Next safe steps (outside this scope)

- Build a separately scoped disposable-fault harness with a real deliberately broken fixture
  (negative control) per critical criterion, then feed its facts into faultLab.
- Cover the seven missing scenarios and the missing `partial_backup` criteria; then re-run the
  full suite/secret scan and independent review on the exact candidate.
- Do not merge this validation as an R05 pass and do not label any subset as live qualification.
