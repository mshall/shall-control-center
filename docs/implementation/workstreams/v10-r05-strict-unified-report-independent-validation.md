# V10 R05 / SW-573 — independent validation of the SW-570 strict unified nine-scenario / 31-criterion report

> **Status:** INDEPENDENT_REFERENCE_VALIDATED · FIXTURE_TESTED — **subject evidence is internally valid (evidence-level): the sealed plan/report digests recompute; 9/9 scenarios and 31/31 criteria pass; 0 failed / 0 missing / 0 blocked; 31/31 positive fact sets are non-vacuous; 31/31 deliberately broken negative controls are detected; the 31 catalog pairs are unique; the 5 w417/w560 supersessions are correct; the four historical evidence files are byte-unchanged.** New independent test: **9/9 pass**. **Two findings at base 3de37c89:** **W573-F1 (Medium)** — SW-568 changed `v7Runtime.js` after w570 and the R05 provenance pins were not refreshed, so w417 (7/8) and w434 (12/13) each fail one v7Runtime fingerprint assertion (98011 vs 99017 bytes); **W573-F2 (Low)** — w570's "SW-568 in progress / not imported" limit is superseded by the w568 merge. Evidence-level only — **not a release GO, not live qualification, not self-certification.**
> **Task:** `SW-573/R05/P0` · **Branch:** `swarm/v10-r05-strict-nine-scenario-report-validation` · **Base / HEAD:** `3de37c8983c6dbfed9a6a9979834bb75e97f4fbc` (`3de37c89`) · **Worktree:** `.worktrees/worker-573-r05-strict-audit`
> **Timeline:** tree `tree-5b69afa374319480`, task `SW-573/R05/P0` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64
> **Under test (read-only):** SW-570 strict unified report — `reports/evidence/v10-r05-strict-nine-scenario-validation-2026-12-23.json` SHA-256 `5e6ca9e79a8516a4b1ca125d402d9309184a9b6b44bcaafe2d58918e9356041f` (SW-601-refreshed current SHA-256 `5cc8c17fd9f19e43dd406490d446c481f691c99e86f157b76b8e2f2fa67309bc`, 157555 bytes; the plan/report digests are unchanged); its test `apps/local-runtime/test/v10-r05-strict-nine-scenario-validation.test.js`; its doc `docs/implementation/workstreams/v10-r05-strict-nine-scenario-report.md`; and the four source R05 evidence files w417/w436/w560/w561.
> **Plan digest:** `sha256:488b5374281227de6ca79b07d7ed779b2db8b9002900dec83e53c3ecd4fadfaa` · **Report digest:** `sha256:f765243ed9d19745439edb8910ea76db0defc83520d74ef578f151d6c0d40a86`

> **SW-601/R05 current-validation amendment at base 3aa3f402 (2026-12-23).**
> The sealed **w570 plan/report digests are unchanged**; this amendment only
> refreshes provenance pins and supersedes the stale W573-F2 wording.
> **W573-F1 is FIXED by the SW-601 pin refresh**: the current fingerprints now
> recompute through `fingerprintRefreshW601` (app.js 1001927 bytes, v7Runtime.js
> 99017 bytes, promptQueueOperations.js 66598 bytes; w417/w434/w436/w480 and
> w570/w573 evidence re-pinned). **W573-F2 is superseded/amended**: at
> 3aa3f402 SW-568's `watchdogRecovery` wiring is merged and SW-583's Steer
> route/queue UI **is shipped** in `v3-client.js`; the w570 limits remain
> retained verbatim as the w570 base-time snapshot, and the W573 test now
> asserts the current Steer UI markers rather than "Steer UI is not shipped".
> This does not rewrite the w570 evidence or any sealed report digest. See
> `docs/implementation/workstreams/v7-current-validation-pins-batch-3aa3f402.md`.

## 1. Scope — three NEW files, zero source edits

| File | Kind |
|---|---|
| `apps/local-runtime/test/v10-r05-strict-unified-report-independent-validation.test.js` | **NEW** — 9 independent `node:test` cases, pure file reads + `packages/shall-product/src/faultLab.js` only |
| `docs/implementation/workstreams/v10-r05-strict-unified-report-independent-validation.md` | **NEW** — this audit record |
| `reports/evidence/v10-r05-strict-unified-report-independent-validation-2026-12-23.json` | **NEW** — machine-readable checks, findings, test results and limits |

**Not edited:** any `src/` file, `app.js`, `v3-client.js`, `watchdogRecovery.js`, `watchdogRecoveryWiring.js`, `v7Runtime.js`, `goalPromptWorker.js`, `v7ContextBackup.js`, `faultLab.js`; the w570 test/doc/evidence; any of the four historical evidence files or their tests/docs. No merge, rebase, push or worktree change. No full `npm test`; no Keychain/SecureStore/credentials test was run or imported.

## 2. Independent re-verification (own test, not w570's helpers)

The new test reads the committed w570 evidence and source files and re-derives the plan/report through the pure `faultLab.js` API with its own canonical-JSON SHA-256 implementation, its own mapping/anchor/fixture resolution and its own negative controls. All nine cases pass.

| Check | Independent result |
|---|---|
| **Sealed plan** | **PASS** — `validateFaultLabPlan` accepts the plan; `digestFaultLabPlan` and the test's own canonical SHA-256 both equal `sha256:488b5374281227de6ca79b07d7ed779b2db8b9002900dec83e53c3ecd4fadfaa`; the committed plan deep-equals a fresh `predeclareFaultLabPlan({ planId: 'v10-r05-strict-nine-scenario-unified-mapping' }, { now: 09:00:00Z })`; planId `v10-r05-strict-nine-scenario-unified-mapping`, 9 scenarios / 31 all-critical criteria, pairs exactly equal `getFaultLabCatalog()`, 31 unique pairs |
| **Sealed report** | **PASS** — `verifyFaultLabReport(...).valid === true`; `digestFaultLabReport` and the test's own SHA-256 both equal `sha256:f765243ed9d19745439edb8910ea76db0defc83520d74ef578f151d6c0d40a86`; report `planDigest` equals the plan digest, `planId`/`predeclaredAt`/`evaluatedAt` (`2026-12-23T11:16:00Z`) match |
| **Strict counts** | **PASS** — scenarios 9 / 9 pass / 0 failed / 0 blocked; criteria 31 / 31 passed / 0 failed / 0 missing / 0 blocked; observations 31; negative controls 31 required / 31 detected / 0 missing / 0 missed; blockers 0; retestPaths 0; verdict `pass`; every criterion is `passed` with positive `outcome/evaluatedOutcome pass`, empty failures, and negative control `detected` / `outcome fail` / `evaluatedOutcome fail` / `deliberatelyBroken true` |
| **Exact rebuild** | **PASS** — a fresh runner on `evidence.plan` + all 31 `evidence.mappings` at `evidence.report.evaluatedAt` returns a report deep-equal to the committed `evidence.report` (and the same report again from a fresh catalog plan) |
| **Composition** | **PASS** — 36 source mappings across w436 (11) / w417 (8) / w560 (9) / w561 (8) have 31 unique pairs, 5 overlaps; every one of the 31 unified mapping objects is deep-equal to its authoritative source mapping (facts, refs, fixtures, timestamps, notes); no source overlap except w417∩w560 = the 5 expected pairs |
| **Supersession** | **PASS** — the 5 excluded old w417 pairs are `worker_timeout/no_duplicate_side_effect`, `stalled_tool/bounded_retry_backoff`, `stalled_tool/no_duplicate_side_effect`, `model_exhaustion/no_silent_loss`, `model_exhaustion/idempotency`; each ledger entry matches old w417/new w560 fixtureId and facts; the unified mapping for each pair is the newer w560 mapping; only `model_exhaustion/no_silent_loss` facts differ (`{acknowledged:1,recovered:0,reportedLost:1,silentLost:0}` → `{acknowledged:1,recovered:1,reportedLost:0,silentLost:0}`); both satisfy the invariant; no conflicting duplicate pair |
| **Non-vacuous positives** | **PASS** — for all 31, positive fact keys exactly equal `faultLabCriterionTemplate(...).facts` (and invariant matches); the invariant evaluator returns `ok: true`; an independent non-vacuity predicate per invariant confirms real values (e.g. `acknowledged > 0`, `replays > 0`, `expectedEffects > 0`, `retries > 0` with retries === maxRetries, exhausted/escalated true, delays positive/bounded, `attemptsAfterStop > 0`, `conflicts > 0`, `inFlightUnrecoverable > 0`, checkpoint written/verified/resumable) |
| **Negative controls** | **PASS** — for all 31, negative fact keys exactly equal the template; `deliberatelyBroken: true`; non-empty `brokenFixture`; `outcome: fail`; `evaluateInvariant` returns `ok: false` with failures; facts differ from the positive facts; fixtureId differs from the positive fixtureId; each negative fact field keeps the positive field's type; 29 distinct positive/negative fixture pairs across 31 criteria |
| **Anchors / fixtures** | **PASS** — all 62 evidenceRefs are `repo:<one of the four executed source test files>#<anchor>`; anchor names its scenario and `positive`/`negative`; literal anchor present in the file (or the exact w561 `W561_ANCHOR ${spec.scenarioId} …` template line plus actual scenario check); all 62 fixtureIds occur as quoted literals inside an enclosing JS spec object whose `scenarioId` and `criterionId` match the mapping; source tests exist, are non-empty and contain `node:test` cases |
| **Historical evidence unchanged** | **PASS** — SHA-256 of all four files equals the w570 pins and the pinned constants; compact plan summaries rebuild the full catalog plan digest from planId/predeclaredAt; full historical reports rebuilt from their own mappings at their recorded clocks reproduce the pinned report digests (w560 composite rebuilt from w436+w417-duplicate reused mappings re-observed at 10:45:09Z plus w560's 9); all counts/verdict `fail` match; all w570 source and referenced-file fingerprints recompute (w570 test, doc, faultLab.js, 4 source evidence files, w434, source tests, runtime paths) |
| **Tamper / removal** | **PASS** — a one-count report tamper and a removed criterion fail `verifyFaultLabReport`; a changed plan field throws `faultLab/plan-tampered` even after re-digesting, a bad digest throws `faultLab/plan-digest-mismatch`; dropping one mapping yields `verdict fail` with 30 passed / 1 missing / 1 negative control missing, scenariosPassed 8; dropping only an observation yields 30 passed / 1 missing, 30 observations, 31 detected controls, 1 evidence-missing blocker; dropping only a negative control yields 30 passed / 1 blocked criterion / 1 blocked scenario / 1 negative-control-missing; tampering `duplicate_events/dedupe` facts to `dedupedEvents:0` yields a failed criterion, failed scenario, `faultLab/invariant-violated`, verdict fail; a fake control whose facts are the positive facts yields `negativeControlsMissed 1`, criterion blocked, `faultLab/negative-control-missed` |
| **Evidence-level limits** | **PASS except stale snapshot wording (W573-F2)** — `strictFaultLabVerdict pass`, `qualificationClaimed false`, `releaseGoClaimed false`, `sourceEditsByValidation []`, `scope.productionFilesEdited []`, `scope.historicalFilesEdited []`, `verification.fullSuiteRun false`, `verification.keychainTestsRun false`; limits record evidence-level only/NOT a release GO, synthetic temp fixtures, no live fault/keychain, Steer not shipped/not exercised, queue runtime and HTTP routes NOT driven, negative controls deliberately broken; see §3 for the superseded SW-568 sentence |

## 3. Findings (open; no source or historical file was edited by this audit)

| ID | Severity | Status | Finding | Evidence / effect |
|---|---|---|---|---|
| **W573-F1** | **Medium** (provenance at HEAD) | **OPEN** | **R05 historical provenance pins are stale at validation base 3de37c89 after the SW-568 merge.** w570's cited targeted verification (`68 tests, 68 pass`) was true at its own base `55001ff5`; at HEAD `v10-r05-additional-fault-evidence.test.js` is **7/8 pass** and `v10-r05-watchdog-quota-validation.test.js` is **12/13 pass**. Each fails only its evidence-JSON fingerprint assertion: `fingerprint bytes mismatch for apps/local-runtime/src/v7Runtime.js 98011 !== 99017` (current file 99017 bytes; historical evidence records 98011 bytes / SHA-256 `c4f29bca…`). SW-568 commit `f40241ab` added 15 lines to `v7Runtime.js` (98011→99017 bytes) and 6,331 bytes to `goalPromptWorker.js` (18073→24404), merged at `3de37c89`; the w568 doc §4 had disclosed the failing pins and asked the integrator to refresh in a dedicated step, but no evidence/doc pin refresh landed. w570's own 8 tests still pass because w570 never pinned `v7Runtime.js` or `goalPromptWorker.js` in its referenced fingerprints. | `node --test apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` → tests 8, pass 7, fail 1; `…/v10-r05-watchdog-quota-validation.test.js` → tests 13, pass 12, fail 1. w570's listed 8 files at HEAD: **66 pass / 2 fail / 0 skipped of 68**. The sealed w570 plan/report/counts are unaffected and remain independently valid (this audit passes). **Impact:** w570's `verification` table and its 68/68 reproduction line are base-time snapshots and do not reproduce at HEAD; do not cite them as current. A separate pin-refresh slice is required; this validation must not edit the frozen evidence or source. |
| **W573-F2** | **Low** (stale snapshot wording) | **OPEN** | **w570's wiring-limit sentence is superseded by the SW-568 merge.** w570 `limits[1]` and doc §8 W570-L2 say "watchdogRecovery (SW-568) is in progress and is not imported by `apps/local-runtime/src/v7Runtime.js`, `app.js` or `goalPromptWorker.js` … no HTTP/worker path calls the durable methods". At base `3de37c89`, SW-568 is merged: `v7Runtime.js` imports `createWatchdogRecoveryRuntime` from `watchdogRecoveryWiring.js` (line 52), creates it per runtime (line 532), exposes `watchdogRecovery` (line 2079); `goalPromptWorker.js` calls/uses `watchdogRecovery` (lines 63, 179); the w568 keychain-free wiring test is **5/5 pass**. The sentence was true at w570 base `55001ff5`, is preserved unchanged as history, and is not a claim this audit certifies for HEAD. | Source inspection + `git show` (`f40241ab`, `3de37c89`) + `node --test apps/local-runtime/test/v10-r05-watchdog-recovery-wiring.test.js` → 5 pass. No effect on plan/report/counts/digests; w570's referenced fingerprints do not include the two files changed by w568, so its 8 tests still pass. **Impact:** cite w568's handoff for current wiring status; w570 remains evidence-only. |

**No other finding.** In particular the seal, catalog, counts, non-vacuity, negative controls, anchor/fixture resolution, supersession ledger, historical byte-identity and tamper/removal behaviour all re-verified as above. `Steer` is still absent from the current `v3-client.js`; no Steer UI arm, queue runtime/send-now/revision-conflict path, or HTTP route was driven by this or the w570 evidence.

## 4. Targeted keychain-free verification at base 3de37c89

Every command below was run from this worktree; no full `npm test`, no Keychain/SecureStore/credentials test. The new test uses only Node builtins and `faultLab.js` (a pure module).

| Command | Tests | Pass | Fail | Note |
|---|---:|---:|---:|---|
| `node --test packages/shall-product/test/faultLab.test.js` | 17 | 17 | 0 | pure gate |
| `node --test apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | 8 | 7 | 1 | **W573-F1** v7Runtime pin (98011 vs 99017) |
| `node --test apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | 13 | 12 | 1 | **W573-F1** v7Runtime pin |
| `node --test apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` | 6 | 6 | 0 | w436 |
| `node --test apps/local-runtime/test/v10-r05-watchdog-stall-exhaustion-evidence.test.js` | 5 | 5 | 0 | w560 |
| `node --test apps/local-runtime/test/v10-r05-partial-backup-stop-evidence.test.js` | 5 | 5 | 0 | w561 |
| `node --test apps/local-runtime/test/v10-r05-strict-nine-scenario-validation.test.js` | 8 | 8 | 0 | w570 subject tests |
| `node --test packages/shall-execute/test/runWatchdog.quotaRetry.test.js` | 6 | 6 | 0 | w425 quota policy |
| `node --test apps/local-runtime/test/v10-r05-strict-unified-report-independent-validation.test.js` | 9 | 9 | 0 | **this audit** |
| **Total (w570's 8 files + new audit test)** | **77** | **75** | **2** | 2 pre-existing provenance-pin failures, both W573-F1 |
| supplemental: `node --test apps/local-runtime/test/v10-r05-watchdog-recovery-wiring.test.js` | 5 | 5 | 0 | confirms SW-568 wiring at HEAD |
| `node scripts/secret-scan.mjs` | — | — | — | `secret scan passed: 2120 tracked text files, 0 findings (current tree only)` (pre-commit) |

`git diff --exit-code 7f064c38..HEAD -- <four historical evidence files>` is empty: the historical evidence bytes are unchanged between the w570 commit and this validation base (the later merge history touches no resulting bytes). `git diff --check` is clean; the final commit contains only the three NEW files listed in §1.

## 5. Limits (honest)

- **Evidence-level only.** The strict `pass` is over synthetic fixture facts and a predeclared catalog; it is **not** a release GO, live qualification, self-certification or production proof. This audit re-validates the evidence artifact, not product behaviour.
- **Predeclaration is inherited, not freshly temporal.** The unified plan reuses the earliest source predeclaration clock (`2026-12-23T09:00:00Z`) and each retained mapping keeps its original observedAt; the unified plan is composed after the source evidence exists. Its digest seals canonical content but is not a signature or an external timestamp. w570 documents this in W570-L8; this audit confirms it and does not claim otherwise.
- **Synthetic fixtures only.** Disposable temp SQLite/profile/state files and pure reducers/fixtures; no live provider, worker, network, host-disk fault, or credentials; no Keychain/SecureStore touched; no full suite.
- **Negative controls** are deliberately broken harness/caller fixtures — they demonstrate the invariant evaluator detects breakage, not that the product currently has those defects.
- **Steer / queue / HTTP not driven.** w561's G-W561-1/-2 limits stand: Steer UI is absent in this build and its scenario arm was not exercised; queue runtime (promptQueueOperations, send-now, revision-conflict) and HTTP routes were not driven; w560/w561 module-level pure fixtures only. Backup `losses` remain visible on the record/view only, not rendered by the backup UI/restore evidence adapter (as checked at this base).
- **Current provenance is not clean (W573-F1).** The historical pin tests that w570 cited do not all pass at HEAD because SW-568 changed `v7Runtime.js`; this audit did not repin or edit historical evidence. The w570 strict report itself remains self-consistent and independently reproducible.
- **Current wiring differs from the w570 snapshot (W573-F2).** SW-568 is merged at HEAD; use its handoff for current wiring status. B4 watchdog decisions stay advisory; the w568 dispatch boundary enforces checkpoint/fence/receipt only; its two-generals/at-least-once caveats remain.
- **Test scope.** The w570 test was run read-only (no `W570_WRITE_EVIDENCE`); no evidence was regenerated. The new audit does not run nested tests from inside the test file; its results are recorded here and in the evidence JSON from the actual targeted commands above.

## 6. Reproduction

```bash
cd .worktrees/worker-573-r05-strict-audit
node --test apps/local-runtime/test/v10-r05-strict-unified-report-independent-validation.test.js   # 9 pass
node --test apps/local-runtime/test/v10-r05-strict-nine-scenario-validation.test.js                # 8 pass
node --test apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js                     # 7 pass, 1 fail (W573-F1)
node --test apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js                     # 12 pass, 1 fail (W573-F1)
node --test apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js                     # 6 pass
node --test apps/local-runtime/test/v10-r05-watchdog-stall-exhaustion-evidence.test.js            # 5 pass
node --test apps/local-runtime/test/v10-r05-partial-backup-stop-evidence.test.js                  # 5 pass
node --test packages/shall-product/test/faultLab.test.js                                          # 17 pass
node --test apps/local-runtime/test/v10-r05-watchdog-recovery-wiring.test.js                      # 5 pass (supplemental)
node scripts/secret-scan.mjs
```
