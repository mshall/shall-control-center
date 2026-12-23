# V7.1 P0-12 / R05 — SW-490 independent read-only accuracy audit of the V10 HIGH/MEDIUM findings ledger (audit HEAD 15c40a36)

> **Status:** **VALIDATION_ONLY · INDEPENDENT_READ_ONLY · LEDGER ACCURACY AUDIT — matrix counts reproduced exactly; 4 accuracy findings (2 Medium, 2 Low); no ledger/source edits.**
> **Task:** SW-490 / P0-12 / R05 · **Branch:** `swarm/v7-high-findings-ledger-accuracy-audit`
> **Audit base:** `15c40a3648baa239cc86149607c90b345403703e` · **Ledger pinned base:** `3dd1b201b4e85ed1c5ed2acfe805c7ecbdf0d126`
> **Worker:** w490-ledger-audit · **Worktree:** `.worktrees/worker-490-ledger-audit` · **Timeline tree:** `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Labels:** VALIDATION_ONLY · INDEPENDENT_READ_ONLY · NO_SOURCE_EDIT · NO_LEDGER_EDIT · NO_GO

## 1. Verdict

At audit HEAD `15c40a36`, the ledger's numbers reproduce exactly from the JSON rows: **69 rows · 52 FIXED_VERIFIED / 10 PARTIAL / 7 OPEN**, with **High 16/7/2 · Medium 34/3/5 · Low 2/0/0**; the JSON matrix, Markdown matrix, headline and by-source counts all agree. **108 distinct cited commits** (90 distinct 40-hex JSON tokens + 107 hex Markdown tokens, after abbreviation resolution) are all ancestors of **both** the ledger base `3dd1b201` and HEAD; **734 path references (188 distinct files)** all exist. All **52 FIXED_VERIFIED** rows have a merged fix commit, a fix doc, verification docs, and verification tests that contain real `test()` cases.

The gate picture is also correct: **R05 strict faultLab `fail` — 3/9 scenarios pass, 11/31 criteria passed, 20 missing, 6/9 blocked, 40 blocking blockers**; **R02/C4 blocked with exactly 2 `account_manifest_missing` blockers**; **Help RED — 18 critical articles, 0/18 independent review, 27/27 screens, 80/80 actions, 262-query benchmark `reviewed=false`**; **no GO**; **W378-G1 PARTIAL**, **W378-G2/G3/G4 OPEN**; **SW-395-F01 FIXED_VERIFIED**.

**Four ledger-accuracy findings were recorded** (`W490-F1` Medium, `W490-F2` Medium, `W490-F3` Low, `W490-F4` Low). None changes the 52/10/7 matrix or turns R05 into a pass. **No ledger, evidence, test or source file was edited**; the lead owns the refresh.

## 2. Findings (all open, recorded read-only)

| ID | Severity | Finding | Evidence | Recommendation |
|---|---|---|---|---|
| **W490-F1** | **Medium** | The R05 progress parenthetical in ledger §7.1 is wrong: it says `w400 (0/9) → w417 (2/9) → w436 → w442 (3/9: duplicate_events, model_exhaustion, disk_pressure)`. w417 is **1/9** (only `duplicate_events`); w436/w442's three passing scenarios are **`process_loss_during_write`, `network_interruption`, `disk_pressure`**. `model_exhaustion` and `duplicate_events` are **blocked** at w436. The top-line 3/9 · 11/31 · 20 missing · 6/9 blocked · 40 blockers is correct. | `v10-r05-additional-fault-evidence-2026-12-23.json` `report.counts.scenariosPassed=1`, `passedScenarios=["duplicate_events"]`, `blockerCount=46`; `v10-r05-remaining-fault-scenarios-2026-12-23.json` `report.counts.scenariosPassed=3`, `passedScenarios=["process_loss_during_write","network_interruption","disk_pressure"]`, `blockedScenarios` includes `model_exhaustion` and `duplicate_events`; w480 `verifiedCounts.w417/w436`. | Replace the parenthetical with `w400 (0/9) → w417 (1/9: duplicate_events) → w436 → w442 (3/9: process_loss_during_write, network_interruption, disk_pressure)`. |
| **W490-F2** | **Medium** | **Stale on arrival at HEAD.** The refresh is honestly pinned to `3dd1b201`, but it was merged at `15c40a36` after four lanes it lists as active/unmerged had merged: **w474** (project-health wired revalidation 16/16), **w480** (9/9 chain validation; findings **W480-F1 Medium / W480-F2 Low**), **w481** (9/9 **PASS**, 0 new findings — independent post-fix validation of **SW-395-F01** now exists), **w485** (full-suite baseline **4563/4485/4/74** at `c2a23416`, secret scan 1944 files/0). At base the "not merged / no independent post-fix audit" statements are true; at merge HEAD they are stale and the W480-F1/F2 findings are absent from the ledger. | `git merge-base --is-ancestor` for `3612c3a0`/`38743934` (w474), `f2889487`/`0a5d36fa` (w480), `64f85c05`/`db72d6b4` (w481), `f4970391`/`c4ae0957` (w485): in HEAD, **not** in `3dd1b201`; w481 evidence `verification.newSuite 9/9`, `findings.new=[]`; w480 `findings=[W480-F1 Medium, W480-F2 Low]`; w485 `fullSuite.totals 4563/4485/4/74`; ledger still says w481 is "active at assignment and not merged at base" and does not mention W480-F1/F2. | Refresh to the current base or add a merge-time addendum citing w474/w480/w481/w485; record that w481 independently validates SW-395-F01 (no new findings) and that W480-F1 (w417 mapping `observedAt` predates plan) / W480-F2 (stale w417 handoff counts) remain open provenance/doc findings. |
| **W490-F3** | **Low** | The Markdown limitation for `V10-R02-F01` still says **"At 86f37fc5 restoreDrill reports blocked…"** while its JSON row says **"At 3dd1b201 restoreDrill reports blocked…"** — a stale snapshot label carried into the refreshed register. | `HIGH_FINDINGS_REMEDIATION_LEDGER.md` §6 row `V10-R02-F01` vs `v10-high-findings-remediation-ledger-2026-12-23.json` row `.remainingLimitation`. The two strings differ only by that label; the JSON's `3dd1b201` matches the refreshed base. | Change the Markdown row's `86f37fc5` to `3dd1b201`. |
| **W490-F4** | **Low** | `W359-F1/F2/G1` do not state the ledger's promised **"no separate independent post-fix re-audit"** caveat. Their verification docs are the **pre-fix w359 independent validation** (which raised W359-F1/F2) plus the w366 fix doc. The w366 fix commit **`03832f52` itself rewrote the independent test's defect probes** (e.g. `queueDigest === null` → real digest; shared-resource conflict 409 → 200 blocked), so the post-fix pass is not a separate independent re-audit. The ledger's status definition says rows say when only fix-commit regression tests exist; W359-F1/F2 say only "fixture-tested only" and W359-G1 says only the OPT-IN limitation. | w359 rows `verificationNote` has no `independent`/`re-audit`; `remainingLimitation` has no caveat; `git show --name-only 03832f52` includes `apps/local-runtime/test/v7-p005-integration-queue-runtime.test.js` and the w366 doc; contrast `W376-F1` which states "No separate independent post-fix re-audit; the validator's own defect probe was flipped". | Add the same honest caveat wording to W359-F1/F2/G1 ("no separate independent post-fix re-audit; the w359 validator's probes were flipped by w366"). |

**Observation, not a finding:** the unchanged independent w374 matrix test whose name is `DEFECT W374-D1` (it is written to be red only while the bypass exists) **passes when re-run at this HEAD — 1 test / 1 pass / 0 fail**. So W374-D1 does have a post-fix independent test pass and is not in W490-F4. That rerun did not touch source.

## 3. Independently reproduced counts

| Severity | FIXED_VERIFIED | PARTIAL | OPEN | STALE_EVIDENCE | UNQUALIFIED | Total |
|---|---:|---:|---:|---:|---:|---:|
| High | 16 | 7 | 2 | 0 | 0 | 25 |
| Medium | 34 | 3 | 5 | 0 | 0 | 42 |
| Low | 2 | 0 | 0 | 0 | 0 | 2 |
| **Total** | **52** | **10** | **7** | **0** | **0** | **69** |

Recomputed from `rows[]` (not from the ledger's own matrix). The JSON `matrix.counts`, `matrix.byStatus`, `matrix.bySeverity`, `matrix.bySource`, the Markdown §3 matrix, the headline, the by-source prose and the §6 register (69 rows, same order, same status/severity/source) all match.

- Exactly the two High OPEN rows are `W350-R02-RESIDUAL`, `W378-G2`.
- The seven High PARTIAL rows are `V10-R02-F01/F02/F03/F04/F06/F08` and `W378-G1`.
- Medium OPEN: `SW-357-F2`, `W374-F2`, `W374-O1`, `W378-G3`, `W378-G4`; Medium PARTIAL: `V10-R02-F07/F09/F10`.
- `W378-G1` is **PARTIAL** (route + UI wired, source-checkout facts still missing); `W378-G2/G3/G4` are **OPEN**; `W378-G2.fixCommits=[]`; the ledger says w484 was active/not merged at base — at this HEAD w484 is **not** in the branch (it exists only on later `main`, out of this audit's scope).

## 4. Commit, path and FIXED_VERIFIED integrity

- **Commit ancestry.** All `fixCommits`, `relatedCommits`, `commit:` evidence entries and every hex token in the Markdown resolve to commits; **108 distinct commits** are ancestors of `3dd1b201` **and** of HEAD. No cited commit falls outside the ledger's own base. Every commit in the ledger is real (`git rev-parse --verify <token>^{commit}`); 90 distinct 40-hex JSON tokens and 107 distinct Markdown hex tokens (some abbreviated) were resolved and checked.
- **Evidence paths.** 734 path references across the path fields and non-commit evidence entries, 188 distinct files; all exist, are regular files, repo-relative and non-escaping. Every §6 "Verification anchor" basename maps to one of the row's own JSON path fields; every short fix-commit shown in §6 is a prefix of a JSON `fixCommits` member and the counts agree.
- **FIXED_VERIFIED artifact contract.** 52/52 have a fix commit (ancestor of base and HEAD), a fix doc, verification docs and at least one verification test; 65 distinct verification test files all contain at least one `test()` case. OPEN rows claim no fix commit; PARTIAL rows cite a fix or related commit.
- **Independent validation vs honest caveat.** Six FIXED_VERIFIED rows carry an explicit no-separate-independent-post-fix-re-audit caveat: `SW-382-F1`, `SW-395-F01`, `SW-396-F2`, `SW-396-F3`, `W376-F1`, `W414-F1`. The remaining rows cite independent-validation/audit evidence; **W359-F1/F2/G1 are the only gap** (W490-F4). W374-D1 passes its unchanged independent defect test (see §2).
- **w481 after the ledger base.** The ledger correctly says w481's audit is active/not merged **at 3dd1b201**; at HEAD `15c40a36` w481 is merged (`db72d6b4`, test `64f85c05`): 9/9 new tests PASS, 51/51 focused, **0 new findings**. The ledger has not cited it. This is the W490-F2 stale pin, not a claim that was false at its pinned base.

## 5. Gate facts re-derived from source evidence (not from the ledger)

| Gate | Re-derived fact | Source |
|---|---|---|
| R05 strict faultLab | **FAIL** — w417 **1/9** (8/31 criteria, 23 missing, 46 blockers; only `duplicate_events` passes); w436/w442 **3/9**, **11/31**, 20 missing, **6/9 blocked**, **40 blocking blockers**; passing = `process_loss_during_write`, `network_interruption`, `disk_pressure` | w417 JSON (`report.counts`, `passedScenarios`, `blockerCount`), w436 JSON (`report.counts`, `strictVerdict`, `passedScenarios`), w480 `verifiedCounts.w436.blockerCount=40`, `r05PassClaimed=false` |
| R02/C4 restore | **blocked**, `restoreDrillOk=false`, `blockerCount=2`, `blockerCounts={account_manifest_missing:2}` | `v10-r02-runtime-manifest-validation-2026-12-23.json` `verdict` |
| Help H01/H07/H08 | **RED**: `after.ok=false`, 18 critical, 18 pending review, 0/18 reviewed; 27/27 screens mapped, 80/80 actions mapped; benchmark 262 queries `reviewed=false`, top1/top3 262/262 provisional | `v10-help-coverage-2026-12-23.json` `after`/`source.reviewQueue`/`benchmark`; CP-331 checkpoint |
| Release decision | **no GO**; R05/qualification claim flags are false; CP-331 checkpoint says "No release GO" | w436/w480 claim flags; CP-331 doc; ledger §7.1 |
| W378 | G1 PARTIAL; G2/G3/G4 OPEN; G2 no fix commit | ledger JSON rows; `w484` not in HEAD |
| CP-331 baseline (at 3dd1b201) | 4527 tests · 4450 pass · 4 fail · 73 skipped at 63834e99; superseded at HEAD by w485's **4563/4485/4/74** at c2a23416 after w474 fixed three stale probes | CP-331 doc; w485 evidence |

`w474` (16/16 after w455; no findings), `w480` (9/9 chain validation; W480-F1 Medium / W480-F2 Low open), `w481` (9/9 PASS; 0 findings), and `w485` (full-suite baseline 4563/4485/4/74; secret scan 1944 files / 0 findings) were read from their merged evidence JSON/docs and are not yet reflected in the ledger (W490-F2).

## 6. Scope, method, commands

**Only three NEW files** (no edits to existing ledger, JSON, test, source, or docs):

| File | What it is |
|---|---|
| `apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` | **NEW** — 10 read-only `node:test` checks: exact counts/Markdown agreement; commit ancestry to base and HEAD; path/anchor integrity; FIXED_VERIFIED artifact contract and caveat set; gate facts vs source evidence; findings W490-F1..F4; negative controls (count flip, post-base ancestry, fake hash, removed fix commit, missing path, recorded input fingerprints). |
| `docs/implementation/workstreams/v7-high-findings-ledger-accuracy-audit.md` | **NEW** — this handoff. |
| `reports/evidence/v7-high-findings-ledger-accuracy-audit-2026-12-23.json` | **NEW** — machine-readable audit result, recomputed counts, findings, negative controls, input SHA-256/byte fingerprints, limits. |

Read-only inputs: `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md`, `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json`, `apps/local-runtime/test/v10-high-findings-ledger.test.js`, plus the w417/w436/w480/w481/w474/w485/r02/help evidence JSONs, their docs, and `git` history. No network. No full workspace suite or browser suite was run by this audit (no `node_modules` installed in this worktree); a single cited independent defect probe (W374-D1) was re-run and passed 1/1.

```bash
node --test --test-reporter=spec apps/local-runtime/test/v10-high-findings-ledger-validation.test.js
node --test --test-reporter=spec apps/local-runtime/test/v10-high-findings-ledger.test.js   # unchanged, 7/7
node scripts/secret-scan.mjs                                                              # staged tree, 0 findings
node --test --test-name-pattern='DEFECT W374-D1' apps/local-runtime/test/v7-p003-runtime-permission-matrix.test.js
```

## 7. Negative controls

1. Flipping one OPEN row to FIXED_VERIFIED changes the recomputed matrix away from 52/10/7 → detected.
2. w481's post-base `64f85c05` is in HEAD's ancestor set but **not** in `3dd1b201`'s → the ancestry test distinguishes base from HEAD.
3. A 40-character fake hash does not resolve → `fullCommit` returns null.
4. Removing `fixCommits` from a FIXED_VERIFIED row is reported as `W376-F1: no fix commit`.
5. A nonexistent evidence path is rejected, not silently accepted.
6. w417 `scenariosPassed=1`, not 2 → the W490-F1 contradiction is detectable from the source counts.
7. Recorded input byte lengths/SHA-256 match the three pinned ledger artifacts → the audit is read-only/deterministic.

## 8. Limits — what this audit does not claim

- **Read-only evidence audit, not a re-run of the fixes.** It recomputes the ledger's counts and checks ancestry/paths/artifacts against merged evidence; it does not re-run the 52 fixes, browser suites or the full workspace suite, and it does not make the ledger's statuses production-verified.
- **Audit HEAD is `15c40a36`.** `main` has later commits (w478 Project Health UI, w484 update-signing gate, w487 Help anchors) that are **not** in this branch and were not evaluated. The ledger's base `3dd1b201` is an ancestor of HEAD; the w481/w480/w474/w485 merges are in the assigned HEAD and are the basis of W490-F2.
- **No ledger or product edits.** W490-F1..F4 are left open for the lead's refresh; fixing the wording does not change 52/10/7, and **no GO, no R05 pass, no R02 qualification, no real qualification day** is claimed.
- **Timing/host:** one Darwin arm64 host, Node v24.15.0, 2026-12-23 Asia/Dubai. No network.

## 9. Lead next steps

1. Correct the R05 parenthetical (W490-F1) and `V10-R02-F01`'s stale `At 86f37fc5` label (W490-F3).
2. Add the W359-F1/F2/G1 independent-validation caveat (W490-F4).
3. Refresh or add a merge-time addendum for w474/w480/w481/w485, including w481's independent PASS for SW-395-F01 and W480-F1/F2 (W490-F2); re-check against `main` before any onward claim.
4. Keep the gate statement **R05 fail 3/9 · 11/31 · 20 missing · 6/9 blocked · 40 blockers; R02 blocked on 2 account blockers; Help RED; no GO**.

## 10. Post-audit refresh — SW-492 ledger follow-up 4 and SW-498 input-pin refresh (w498)

> **Status:** FIXTURE_TESTED / VALIDATION_ONLY PIN REFRESH — ledger validation **10/10**, ledger consistency **7/7**; ledger is now **70 rows · 52 FIXED_VERIFIED / 10 PARTIAL / 8 OPEN** (adds Medium OPEN `W480-F1`); **W490-F1..F4 fixed by SW-492**; 6 of the 11 recorded input pins re-pinned, 5 unchanged; **no ledger or product source edit by w498**.

After this audit, SW-492 (`9c98abd5`, merged at main `88631d50`) refreshed the ledger to base `5085e4bf` and fixed all four audit findings:

| Finding | Fixed state (asserted by the updated validation test) |
|---|---|
| **W490-F1** | §7.1 progression now reads `w400 (0/9) → w417 (1/9: duplicate_events) → w436 → w442 (3/9: process_loss_during_write, network_interruption, disk_pressure)`; no `w417 (2/9)` or wrong passing triple remains. |
| **W490-F2** | w474/w480/w481/w485 are recorded and are ancestors of 5085e4bf; w481's independent PASS (9/9, 0 new findings) is cited for SW-395-F01; the new Medium OPEN row `W480-F1` and Low `W480-F2` note exist; active lanes are the seven at 5085e4bf (w484, w488, w489, w490, w491, w493, w494) — w481 is no longer active/unmerged. |
| **W490-F3** | `V10-R02-F01` Markdown limitation equals its JSON row exactly at `At 5085e4bf restoreDrill reports blocked…`; the `At 86f37fc5` label is gone. |
| **W490-F4** | `W359-F1/F2/G1` carry "No separate independent post-fix re-audit; the w359 validator's defect probes were flipped by the w366 fix (03832f5)" in `remainingLimitation` and `verificationNote`; the caveated set is now 8 rows (SW-395-F01 dropped after w481; W359 trio added). |

The refreshed ledger asserts 70 rows · 52 FIXED_VERIFIED / 10 PARTIAL / 8 OPEN · High 16/7/2 · Medium 34/3/6 · Low 2/0/0; 98 distinct 40-hex JSON tokens and 122 distinct Markdown commit tokens resolve to 120 distinct commits (all ancestors of HEAD; all except the documented post-snapshot merge `3d82d077` are ancestors of the base 5085e4bf); the only non-commit hex token is the documented w417 report digest prefix `4c07f7c6…`. Path references are now 768 across 70 rows (199 distinct), verification tests 67 distinct. Gate facts are unchanged: R05 fail 3/9 · 11/31 · 20 missing · 6/9 blocked · 40 blockers; R02 blocked on 2 account blockers; Help RED; no GO.

**Input pins — six of the 11 `inputs` changed after the audit (all re-pinned to the current files):**

| Input | Before bytes | After bytes | After SHA-256 |
|---|---:|---:|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | 77185 | 90554 | `127a9c97741061ab34d41716dd1d7dc3c0a6ebcae976c86df559d016316d7392` |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | 147932 | 159506 | `f19cf240b15b2f3cd4463d473194fe34f0455cd281756f5f2833820b94ecbed5` |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | 28191 | 33580 | `f8d5403946406f550c3a3b2b9f3767f759169f341fe1bc753d181c5a69402bf9` |
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` (w417) | 50906 | 57824 | `e587a5437246296519fd3fe11d5217d37b227be04b86ad6275facf6441aecc0b` |
| `reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json` (w436) | 45680 | 50826 | `c252dd4349c8f9276fa15c25b7f3e1c9d13686f1f28c26e8fc0ffb562e9b6b71` |
| `reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json` (w480) | 24301 | 40918 | `3045a28a1441087f91e614ac8337539bdfd7bc74cd9651b0aacbc67c3a513661` |

- The other **5** inputs (r02, help, w481, w474, w485) are unchanged and still match.
- **w434 has no pin in this audit.** `v10-r05-watchdog-quota-validation-2026-12-23.json` is refreshed through the w480 fingerprint chain (w488/w496), not through the ledger audit's `inputs`; there is no ledger-audit pin to re-pin for it.
- `inputPinRefreshW498` in the audit JSON records before/after pins and the rerun results; `newFilesSha256` was refreshed for the two edited new files. The SW-490 audit's historical snapshot fields (`counts` 69 rows, `ledgerBaseCommit` 3dd1b201, `baseCommit` 15c40a36, its four `findings`) are intentionally preserved — the four findings are now historical and fixed by SW-492.
- No assertion is weakened: NC-7 still recomputes every recorded byte/SHA-256 over 11 `inputs` (an explicit `audit.inputs.length === 11` guard was added); the negative controls NC-1..NC-7 are intact (count flip, post-base ancestry, fake hash, removed fix commit, missing path, w417 source-count contradiction, input-pin mismatch), with NC-2 now using the post-base SW-492 commits and an extra NC-1b for the new W480-F1 row.

Verification (w498 worktree, base main `88631d50`): `node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` → **10/10**, `node --test apps/local-runtime/test/v10-high-findings-ledger.test.js` → **7/7**, `node scripts/secret-scan.mjs` → 0 findings. Pins are exact only for this HEAD; any later ledger or evidence edit needs another re-pin.

---

## 11. Post-audit refresh — SW-502 ledger follow-up 5 and SW-505 input-pin refresh (w505)

> **Status:** FIXTURE_TESTED / VALIDATION_ONLY PIN REFRESH — ledger validation **10/10**, ledger consistency **7/7**; ledger is now **70 rows · 53 FIXED_VERIFIED / 12 PARTIAL / 5 OPEN** at base `88631d50` (High 16/8/1, Medium 35/4/4, Low 2/0/0); **W378-G2/G3 OPEN → PARTIAL, W480-F1 OPEN → FIXED_VERIFIED**; 3 of the 11 recorded input pins re-pinned, 8 unchanged; **no ledger or product source edit by w505**.

SW-502 (`7eb61796`, merged at main `063a40b6`) refreshed the ledger from base `5085e4bf` (70 rows 52/10/8) to base `88631d50` (70 rows 53/12/5); no row was added or removed. The validation test now asserts the 88631d50 snapshot, the exact flip set read from the previous ledger in git, and the six active lanes at 88631d50 (`w491`, `w495`, `w498`, `w499`, `w500`, `w501`).

| ID | Severity | Flip at 88631d50 | Evidence |
|---|---|---|---|
| `W378-G2` | High | OPEN → **PARTIAL** | w484 `26f86857` (merged `a823ff34`) — owner content-update update-signing gate only; CLI/direct engine ungated; w495 independent validation pending |
| `W378-G3` | Medium | OPEN → **PARTIAL** | w484 same gate — update gate only; `releaseProvenance` signing model still OPEN |
| `W480-F1` | Medium | OPEN → **FIXED_VERIFIED** | w488 `215ba596` (merged `bec43408`) + w496 `c265693f` (merged `1ce9bd79`) cascading pins |

- **W490-F1..F4 stay fixed** at the new snapshot: R05 progression unchanged (`w417 1/9 duplicate_events` → `w442 3/9`); w481 independent PASS (9/9, 0 new findings) still cited for `SW-395-F01`; `V10-R02-F01` Markdown/JSON agree at `At 88631d50`; W359-F1/F2/G1 carry the no-separate-independent-post-fix-re-audit caveat.
- Snapshot facts: **106** distinct 40-hex JSON tokens and **141** distinct Markdown commit tokens resolve to **139** distinct commits; all are ancestors of HEAD and of base `88631d50` (the earlier post-snapshot w490 exception `3d82d077` is now inside the base). The only non-commit hex tokens are the documented digest prefixes `4c07f7c6…` (w417 report) and `4c8b64e0…` (plan). **793** path references across 70 rows (**206** distinct files); **69** distinct verification test files across the 53 FIXED_VERIFIED rows; **8** rows carry the honest no-independent caveat (unchanged set).
- Gate facts unchanged: R05 fail 3/9 · 11/31 · 20 missing · 6/9 blocked · 40 blockers; R02 blocked on 2 account blockers; Help RED; **no GO**.

**Input pins — three of the 11 `inputs` changed after the SW-498 refresh (all re-pinned to the current files):**

| Input | Before bytes | After bytes | After SHA-256 |
|---|---:|---:|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | 90554 | 108060 | `7abdb85b4b63c2ec9c424bd35f035e699ec8529ab51cfe54b3044a600a39a6b7` |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | 159506 | 167086 | `f9d9d3c59d93d8c7ba0ee46c5e4377c63685855019ec5ce1d569ec7585b2591c` |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | 33580 | 36984 | `7c262c5f0d3e25206010a6600befd08835011c43af824cf5c3b186495b33b8c6` |

- The other **8** inputs (w417, w436, w480, r02, help, w481, w474, w485) are unchanged and still match. `w434` still has no ledger-audit pin.
- `inputPinRefreshW505` in the audit JSON records before/after pins and rerun results; `newFilesSha256` was refreshed for the two edited new files. The SW-490 audit's historical snapshot fields (`counts` 69 rows, `ledgerBaseCommit` 3dd1b201, `baseCommit` 15c40a36, its four `findings`) remain preserved; the earlier `inputPinRefreshW498` block is retained.
- Negative controls preserved and extended: NC-1 flips `W378-G2` PARTIAL → FIXED_VERIFIED; NC-1b reverts `W480-F1` FIXED_VERIFIED → OPEN and NC-1c reverts `W378-G3` PARTIAL → OPEN (both break the 53/12/5 matrix); NC-2 uses the post-base SW-502 commits `7eb61796`/`063a40b6`; NC-3 fake hash; NC-4/NC-4b remove a fix commit / verification doc from a FIXED_VERIFIED row; NC-5 missing path; NC-6 w417 source-count contradiction; NC-7 recomputes all 11 recorded input pins.

Verification (w505 worktree, base main `063a40b6`): `node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` → **10/10**, `node --test apps/local-runtime/test/v10-high-findings-ledger.test.js` → **7/7**, `node scripts/secret-scan.mjs` → 0 findings. Pins are exact only for this HEAD; any later ledger or evidence edit needs another re-pin. Handoff: `docs/implementation/workstreams/v7-ledger-validation-pins-final.md`.

---

## 12. Post-audit refresh — SW-510 ledger follow-up 6 and SW-511 input-pin refresh (w511)

> **Status:** FIXTURE_TESTED / VALIDATION_ONLY PIN REFRESH — ledger validation **10/10**, ledger consistency **7/7**; ledger is **70 rows · 53 FIXED_VERIFIED / 12 PARTIAL / 5 OPEN** at base `87cc1ced` (High 16/8/1, Medium 35/4/4, Low 2/0/0); **no matrix row flips**; one active lane (`w509`); 3 of the 11 recorded input pins re-pinned, 8 unchanged; **no ledger or product source edit by w511**.

SW-510 (`ed8821be`, merged at main `52e37dae`) refreshed the ledger from base `88631d50` to base `87cc1ced`; the matrix is unchanged (no row added/removed, no status flip). Low-only changes are recorded in §7.2 but are not matrix rows: `W477-O1`, `W477-O2`, `W469-O1` FIXED_VERIFIED (w499; independently confirmed w503 PASS), `W491-O1` fixed by w504 (w509 independent validation pending), `SW-500-F1` fixed by w507; `W491-O2` Info and `SW-487-F1/F2` stay OPEN.

- **Active lane at 87cc1ced:** only `w509` (independent validation of the w504 Project Health UI W491-O1 status-consistency fix). The six lanes active at 88631d50 (`w491`, `w495`, `w498`, `w499`, `w500`, `w501`) are merged; the validation test asserts their merge commits are ancestors of 87cc1ced. The previous snapshot (read via `git show 87cc1ced:...ledger.json`) records those six.
- **W490-F1..F4 stay fixed** at the new snapshot: R05 progression unchanged; w481 independent PASS cited for SW-395-F01; V10-R02-F01 Markdown/JSON agree at `At 87cc1ced`; W359-F1/F2/G1 carry the no-separate-independent-post-fix-re-audit caveat.
- Snapshot facts: **117** distinct 40-hex JSON tokens and **167** distinct Markdown commit tokens resolve to **164** distinct commits; all are ancestors of HEAD and of base `87cc1ced`. The only non-commit hex tokens are the four documented digest prefixes `4c07f7c6…` (w417 report), `4c8b64e0…` (plan), `6ca115a9…` (w504 v3-client sha256) and `e3c25ebe…` (w500 inventory doc). **814** path references across 70 rows (**215** distinct files); **71** distinct verification test files across the 53 FIXED_VERIFIED rows; **8** rows carry the honest no-independent caveat (unchanged set).
- Gate facts unchanged: R05 fail 3/9 · 11/31 · 20 missing · 6/9 blocked · 40 blockers; R02 blocked on 2 account blockers; Help RED; **no GO**.

**Input pins — three of the 11 `inputs` changed after the SW-505 refresh (all re-pinned to the current files):**

| Input | Before bytes | After bytes | After SHA-256 |
|---|---:|---:|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | 108060 | 126801 | `12f6fcdf1b1a29ecc223f38e94aec7c04f0ad6cde1887d2c46e16238ae1b4931` |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | 167086 | 172712 | `79bda38529d2c10befa23bca245b608433fb34c6eac4aff837c93b4a4454d60c` |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | 36984 | 38189 | `a2eed456b2d573e376f1089822d4f309af90fd3b797158a9def9fe6676f60b2c` |

- The other **8** inputs (w417, w436, w480, r02, help, w481, w474, w485) are unchanged and still match. `w434` still has no ledger-audit pin.
- `inputPinRefreshW511` in the audit JSON records before/after pins and rerun results; `newFilesSha256` was refreshed for the edited validation test and this audit doc, and records the new handoff doc. The SW-490 audit's historical snapshot fields (`counts` 69 rows, `ledgerBaseCommit` `3dd1b201`, `baseCommit` `15c40a36`, its four `findings`) and the `inputPinRefreshW498`/`inputPinRefreshW505` blocks are preserved.
- Negative controls preserved and extended: NC-1 flips `W378-G2` PARTIAL → FIXED_VERIFIED; NC-1b reverts `W480-F1` FIXED_VERIFIED → OPEN and NC-1c reverts `W378-G3` PARTIAL → OPEN (all break 53/12/5); **NC-1d** proves the no-flip SW-510 delta is load-bearing (a single status change makes the delta non-empty); **NC-1e** says the previous snapshot's six active lanes are not the single `w509` lane; NC-2 uses the post-base SW-510 commits `ed8821be`/`52e37dae`; NC-3 fake hash; NC-4/NC-4b remove a fix commit / verification doc; NC-5 missing path; NC-6 w417 source-count contradiction; NC-7 recomputes all 11 recorded input pins.

**Residual observation (Low, ledger content, not edited by w511):** the refreshed ledger's §5.4 w490 note still says the w490 audit is "an ancestor of this base `88631d50`" and "not ... evidence ... at `88631d50`". That is the historical base, but the phrase "this base" now reads stale at `87cc1ced` (the current base is stated in the header, and w490 is an ancestor of it). It changes no count, status, path or gate fact; out of scope for this validation-only pin refresh; left for the lead/ledger owner.

Verification (w511 worktree, base main `52e37dae`): `node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` → **10/10**, `node --test apps/local-runtime/test/v10-high-findings-ledger.test.js` → **7/7**, `node scripts/secret-scan.mjs` → 0 findings. Pins are exact only for this HEAD; any later ledger or evidence edit needs another re-pin. Handoff: `docs/implementation/workstreams/v7-ledger-validation-pins-last.md`.

---

## 13. Post-audit refresh — SW-520/SW-529 R05 evidence refresh and SW-530 input-pin refresh (w530)

> **Status:** FIXTURE_TESTED / VALIDATION_ONLY PIN REFRESH — ledger validation **10/10**, ledger consistency **7/7**; ledger unchanged at **70 rows · 53 FIXED_VERIFIED / 12 PARTIAL / 5 OPEN** at base `87cc1ced` (High 16/8/1, Medium 35/4/4, Low 2/0/0); **no matrix row flips**; one active lane (`w509`); 3 of the 11 recorded input pins re-pinned (w417/w436/w480 evidence JSONs), 8 unchanged; **no ledger or product source edit by w530**.

After the SW-511 refresh, SW-520 (`66046b18`, merged `e43b93f4`) and SW-529 (`52d633ea`, merged `62ab8cdc`) refreshed the R05 evidence files: w417/w434/w436/w480 evidence JSONs, their tests and docs, plus the `fingerprintRefreshW520`/`fingerprintRefreshW529` chain blocks. The ledger MD/JSON and the ledger consistency test were not touched — still 70 rows at base `87cc1ced` with 53 FIXED_VERIFIED / 12 PARTIAL / 5 OPEN. The counts, cited commits, paths, gate facts and W490-F1..F4 facts asserted in §12 are unchanged.

**Input pins — three of the 11 `inputs` changed after the SW-511 refresh (w417, w436, w480 evidence JSONs; all re-pinned to current actual):**

| Input | Before bytes | After bytes | After SHA-256 |
|---|---:|---:|---|
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` (w417) | 57824 | 62230 | `079db5542a030831a063546d963941c404b237e227a9a9a29b9e21e472447a1a` |
| `reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json` (w436) | 50826 | 56115 | `7def04c478c1f7e9ae3505cda5c6b09893f8f19bded126f66f27fe3ab843fd7a` |
| `reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json` (w480) | 40918 | 52388 | `38eb992a95f025994e4beae19ef2a191c7b13ad52f3c6cb1a64a025d00cf2042` |

- The other **8** inputs (ledger MD, ledger JSON, ledger consistency test, r02, help, w481, w474, w485) are unchanged and still match.
- **w434 has no pin in this audit.** `reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json` is refreshed through the w480 fingerprint chain (`fingerprintRefreshW520`/`W529`), not through the ledger audit's `inputs`; there is no ledger-audit pin to re-pin for it. The validation test cross-checks w434's and w480's recorded fingerprints for the refreshed w417/w436 JSONs against the audit input pins.
- `inputPinRefreshW530` in the audit JSON records the three before/after pins, `unchangedInputCount: 8`, the unchanged ledger snapshot facts and the w520/w529 chain; `newFilesSha256` was refreshed for the edited validation test and this audit doc and now also records the new handoff doc. The SW-490 audit's historical snapshot fields (`counts` 69 rows, `ledgerBaseCommit` `3dd1b201`, `baseCommit` `15c40a36`, its four `findings`) and the `inputPinRefreshW498`/`W505`/`W511` blocks are preserved.
- Negative controls preserved and extended: NC-1/1b/1c count flips; NC-1d no-flip SW-510 delta; NC-1e active-lane change; NC-2 post-base SW-510 ancestry; NC-3 fake hash; NC-4/NC-4b missing artifact; NC-5 missing path; NC-6 w417 source-count contradiction; NC-7 recomputes all 11 recorded input pins; **NC-7a** checks the SW-530 block's three before/after pins and that the other 8 inputs are unchanged; **NC-7b** cross-checks the w480 chain and w434 watchdog fingerprints for the refreshed w417/w436 JSONs; **NC-7c** detects a mutated pin digest; **NC-7d** recomputes every `newFilesSha256` entry.

Verification (w530 worktree, base main `62ab8cdc`): `node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` → **10/10**, `node --test apps/local-runtime/test/v10-high-findings-ledger.test.js` → **7/7**, `node scripts/secret-scan.mjs` → 0 findings. Pins are exact only for this HEAD; any later ledger or evidence edit needs another re-pin. Handoff: `docs/implementation/workstreams/v7-ledger-validation-input-pins-final.md`.

---

## 14. Post-audit refresh — SW-531/SW-533 R05 evidence refresh and SW-535 input-pin refresh (w535)

> **Status:** FIXTURE_TESTED / VALIDATION_ONLY PIN REFRESH — ledger validation **10/10**, ledger consistency **7/7**; ledger unchanged at **70 rows · 53 FIXED_VERIFIED / 12 PARTIAL / 5 OPEN** at base `87cc1ced` (High 16/8/1, Medium 35/4/4, Low 2/0/0); **no matrix row flips**; one active lane (`w509`); 3 of the 11 recorded input pins re-pinned (w417/w436/w480 evidence JSONs), 8 unchanged; **no ledger or product source edit by w535**.

After the SW-530 refresh, SW-531 (`8556bcb6`, merged `8f6fa92b`) wired the project graph owner GET route and changed `app.js` from 999517 to **999858** bytes (`3028c997245d65f1d12295c55d11f5d68ce2bf3a989655c34adf7ffd8f2e067d`). SW-533 (`0742e8df`, merged `1d33c7cd`) then refreshed the R05 evidence files: w417/w434/w436/w480 evidence JSONs, their tests and docs, plus the `fingerprintRefreshW533` chain blocks (36/36 scoped R05 evidence tests, 48 current fingerprints). The ledger MD/JSON and the ledger consistency test were not touched — still 70 rows at base `87cc1ced` with 53 FIXED_VERIFIED / 12 PARTIAL / 5 OPEN. The counts, cited commits, paths, gate facts and W490-F1..F4 facts asserted in §12 are unchanged.

**Input pins — three of the 11 `inputs` changed after the SW-530 refresh (w417, w436, w480 evidence JSONs; all re-pinned to current actual):**

| Input | Before bytes | After bytes | After SHA-256 |
|---|---:|---:|---|
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` (w417) | 62230 | 64441 | `ca61669b667d77d016495ca559f6ecde89cb0f4b4710f49e827f3090f7d00a63` |
| `reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json` (w436) | 56115 | 58777 | `15de8ac78f96eb34ad72d22e7461fdcb3ddcfc09d12f72a1bddbe035587fe82f` |
| `reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json` (w480) | 52388 | 58133 | `6028d527bbae3d342db651db77038af1489fec15caa7e3bb84a9990416104909` |

- The other **8** inputs (ledger MD, ledger JSON, ledger consistency test, r02, help, w481, w474, w485) are unchanged and still match.
- **w434 has no pin in this audit.** `reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json` is refreshed through the w480 fingerprint chain (`fingerprintRefreshW533`), not through the ledger audit's `inputs`; there is no ledger-audit pin to re-pin for it. The validation test cross-checks w434's and w480's recorded fingerprints for the refreshed w417/w436 JSONs against the audit input pins.
- `inputPinRefreshW535` in the audit JSON records the three before/after pins, `unchangedInputCount: 8`, the unchanged ledger snapshot facts and the w531/w533 chain; `newFilesSha256` was refreshed for the edited validation test and this audit doc and now also records the new handoff doc. The SW-490 audit's historical snapshot fields (`counts` 69 rows, `ledgerBaseCommit` `3dd1b201`, `baseCommit` `15c40a36`, its four `findings`) and the `inputPinRefreshW498`/`W505`/`W511`/`W530` blocks are preserved.
- Negative controls preserved and extended: NC-1/1b/1c count flips; NC-1d no-flip SW-510 delta; NC-1e active-lane change; NC-2 post-base SW-510 ancestry; NC-3 fake hash; NC-4/NC-4b missing artifact; NC-5 missing path; NC-6 w417 source-count contradiction; NC-7 recomputes all 11 recorded input pins; **NC-7a** checks the SW-535 block's three before/after pins, that they equal the SW-530 after pins, and that the other 8 inputs are unchanged; **NC-7b** cross-checks the w480 chain and w434 watchdog fingerprints for the refreshed w417/w436 JSONs; **NC-7c** detects a mutated pin digest; **NC-7d** recomputes every `newFilesSha256` entry.

Verification (w535 worktree, base main `1d33c7cd`): `node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` → **10/10**, `node --test apps/local-runtime/test/v10-high-findings-ledger.test.js` → **7/7**, the four SW-533 R05 evidence tests → **36/36**, `node scripts/secret-scan.mjs` → 0 findings. Pins are exact only for this HEAD; any later ledger or evidence edit needs another re-pin. Handoff: `docs/implementation/workstreams/v7-ledger-validation-input-pins-after-w533.md`.

---

## 15. Post-audit refresh — SW-536 ledger follow-up 7 and SW-537 snapshot/pin refresh (w537)

> **Status:** FIXTURE_TESTED / VALIDATION_ONLY SNAPSHOT+PIN REFRESH — ledger validation **10/10**, ledger consistency **7/7**; ledger now **70 rows · 56 FIXED_VERIFIED / 11 PARTIAL / 3 OPEN** at base `9bc5ccd1` (High 16/8/1, Medium 38/3/2, Low 2/0/0); **three matrix flips** (`W374-F2`, `W374-O1`, `W378-G3` → `FIXED_VERIFIED`); **no active lane at assignment**; 3 of the 11 recorded input pins re-pinned, 8 unchanged; **no ledger or product source edit by w537**.

SW-536 (`1e35f8b3`, merged at main `6175e59c`) refreshed the ledger from base `87cc1ced` (70 rows 53/12/5, High 16/8/1, Medium 35/4/4, Low 2/0/0) to base `9bc5ccd1`; no row was added or removed. The validation test now asserts the 9bc5ccd1 snapshot, the exact three-flip delta read from the previous ledger in git, the previous no-flip delta (88631d50 → 87cc1ced) and the older three flips (5085e4bf → 88631d50), and the active-lane chain (none at 9bc5ccd1; one `w509` at 87cc1ced; six at 88631d50).

| ID | Severity | Flip at 9bc5ccd1 | Evidence |
|---|---|---|---|
| `W374-F2` | Medium | OPEN → **FIXED_VERIFIED** | w513 `36dd795c` (merged `f3c1d5c5`) + independent w523 `eb0e2d69` (merged `1f0153e8`; 4 tests PASS, pre-fix 1 pass / 3 fail) |
| `W374-O1` | Medium | OPEN → **FIXED_VERIFIED** | w514 `8d9f1906` (merged `00a535e0`) + independent w518 `b517e94b` (merged `3a80e030`; 9 tests PASS); W374-O2 remains a documented OPEN limit |
| `W378-G3` | Medium | PARTIAL → **FIXED_VERIFIED** | w517 `b3ec010f` (merged `60bbdf46`) + w519 `dd84b8fe` (merged `c0e051b6`; independent core 16 tests PASS) + w526 `cd4fb886` (merged `68c568bb`; 11 tests fix W519-F1/F2/F3 lows); caveat: no independent post-fix audit of w526 |

- **W490-F1..F4 stay fixed** at the new snapshot: R05 progression unchanged (`w417 (1/9: duplicate_events)` → `w436` → `w442 (3/9)`); w481 independent PASS (9/9, 0 new findings) cited for `SW-395-F01`; `V10-R02-F01` Markdown/JSON agree at `At 9bc5ccd1`; W359-F1/F2/G1 carry the no-separate-independent-post-fix-re-audit caveat.
- Snapshot facts: **131** distinct 40-hex JSON tokens and **222** distinct Markdown commit tokens resolve to **212** distinct commits; all are ancestors of HEAD and of base `9bc5ccd1`. The only non-commit hex tokens are the seven documented digest prefixes `4c07f7c6…` (w417 report), `4c8b64e0…` (plan), `6430b63c…` (v3-client after w534), `6ca115a9…` (w504 v3-client), `e3c25ebe…` (w500 inventory doc), `fd841b17…` (v3-client after w522) and `fe9ccad8` (w527 v3-client, quoted without an ellipsis and accepted only in that exact pinned context). **842** path references across 70 rows (**229** distinct files); **81** distinct verification test files across the 56 FIXED_VERIFIED rows; the unchanged broad CAVEAT predicate matches **16** rows now (the previous 8, four SW-440 rows whose own limitation says "no independent post-wiring audit", W378-G3 "no independent post-fix audit of w526", and SW-447-F1/F2/F4 only because their refreshed remainingLimitation repeats W524-O1/O2's "no independent post-fix audit" caveat).
- Gate facts unchanged: R05 fail 3/9 · 11/31 · 20 missing · 6/9 blocked · 40 blockers (w417 still 1/9, 8/31, 23 missing, 46 blockers); R02 blocked on 2 account blockers; Help RED (18 critical pending review, 0/18; 27/27 screens, 80/80 actions; 262-query benchmark unreviewed; H08 935/898/37 · 96.04% · 102 `?` triggers after the w534 pin refresh); **no GO**.
- Low-only at 9bc5ccd1 (not matrix rows): W509-O1/O2 FIXED_VERIFIED (w515 + independent w524 PASS, 15 tests); W491-O1 independently confirmed by w509 (13 tests; 70/83 → 0); W524-O1/O2 fixed by w532 (10 tests; no independent post-fix audit); W519-F1/F2/F3 fixed by w526 (11 tests; no independent post-fix audit); W374-O3 FIXED_VERIFIED (w513 + w523); SW-487-F2 fixed by w527 (residual aria-describedby→help 0); SW-487-F1 content FIXED_VERIFIED but Help gate RED; SW-525-F1 OPEN wording; W374-O2 documented OPEN limit; W491-O2 / W469-O2 Info open.

**Input pins — three of the 11 `inputs` changed after the SW-535 refresh (all re-pinned to the current files):**

| Input | Before bytes | After bytes | After SHA-256 |
|---|---:|---:|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | 126801 | 148987 | `bab0c79638100dcddebabf4b6cbf8ced5ab11fce92bf3cdab7e68846e285624e` |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | 172712 | 183180 | `e25b895f656006efa530a642ebe586e02851670fbf3582ca827f5a5e2f843f92` |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | 38189 | 42026 | `9ca8ac8e1779810f49061a7ffd3e9d73b7d2e8134c68c85ce526bf1b68cd10ea` |

- The other **8** inputs (w417, w436, w480, r02, help, w481, w474, w485) are unchanged and still match. `w434` still has no ledger-audit pin.
- `inputPinRefreshW537` in the audit JSON records before/after pins, the ledger refresh facts (base `9bc5ccd1`, previous base `87cc1ced`, 56/11/3, the three flips, no active lane), snapshot audit and rerun results; `newFilesSha256` was refreshed for the edited validation test and this audit doc, and records the new handoff doc. The SW-490 audit's historical snapshot fields (`counts` 69 rows, `ledgerBaseCommit` `3dd1b201`, `baseCommit` `15c40a36`, its four `findings`) and the `inputPinRefreshW498`/`W505`/`W511`/`W530`/`W535` blocks are preserved.
- Negative controls preserved and extended: NC-1 flips `W378-G2` PARTIAL → FIXED_VERIFIED; **NC-1b** reverts each of the three 9bc5ccd1 flips to its previous status (each breaks 56/11/3); **NC-1c** reverts the historical `W480-F1` flip to OPEN (still breaks the counts); **NC-1d** checks the exact three-flip 9bc5ccd1 delta and the previous no-flip 88631d50 → 87cc1ced delta (one mutation each changes the delta); **NC-1e** checks the six → one → none active-lane chain; **NC-2** uses the post-base SW-536 commits `1e35f8b3`/`6175e59c`; NC-3 fake hash; NC-4/NC-4b missing artifact; NC-5 missing path; NC-6 w417 source-count contradiction; NC-7 recomputes all 11 recorded input pins; **NC-7a** checks the SW-537 block's three before/after pins (before = the SW-511 after pin, unchanged through SW-530/SW-535), `unchangedInputCount: 8`, and the ledger refresh facts; **NC-7b** cross-checks the w480 chain and w434 watchdog fingerprints for the refreshed w417/w436 JSONs; **NC-7c** detects a mutated pin digest; **NC-7d** recomputes every `newFilesSha256` entry.

Verification (w537 worktree, base main `6175e59c`): `node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` → **10/10**, `node --test apps/local-runtime/test/v10-high-findings-ledger.test.js` → **7/7**, `node scripts/secret-scan.mjs` → 0 findings. Pins are exact only for this HEAD; any later ledger or evidence edit needs another re-pin. Handoff: `docs/implementation/workstreams/v7-ledger-validation-pins-after-w536.md`.

---

## 16. Post-audit refresh — SW-546 ledger follow-up 8 and SW-547 snapshot/pin refresh (w547)

> **Status:** FIXTURE_TESTED / VALIDATION_ONLY SNAPSHOT+PIN REFRESH — ledger validation **10/10**, ledger consistency **7/7**; ledger now **70 rows · 56 FIXED_VERIFIED / 12 PARTIAL / 2 OPEN** at base `56d2a476` (High 16/8/1, Medium 38/4/1, Low 2/0/0); **one matrix flip** (`W378-G4` Medium OPEN → PARTIAL); **no active lane at assignment**; 3 of the 11 recorded audit input pins re-pinned, 8 unchanged; **no ledger or product source edit by SW-547**.

SW-546 (`487cf5ca`, merged at main `39f1034b`) refreshed the ledger from base `9bc5ccd1` (70 rows 56/11/3, High 16/8/1, Medium 38/3/2, Low 2/0/0) to base `56d2a476`; no row was added or removed. The validation test now asserts the 56d2a476 snapshot, the exact one-flip delta read from the previous ledger in git (`W378-G4:OPEN->PARTIAL`), the preserved 9bc5ccd1 three-flip delta, the 87cc1ced no-flip delta, the 88631d50 three flips, the active-lane chain (none at 56d2a476 and at 9bc5ccd1; one `w509` at 87cc1ced; six at 88631d50) and the full cumulative history from `5085e4bf`.

| ID | Severity | Flip at 56d2a476 | Evidence |
|---|---|---|---|
| `W378-G4` | Medium | OPEN → **PARTIAL** | w539 `f554281b` (merged `7c7af8c2`) makes beta a first-class `releaseProvenance` channel alongside stable/development (three distinct frozen plans; beta Verified/upgrade/cross-channel Mismatched, not `channel_unsupported`; channel-plan collision validation; 9 tests); independent w544 `90fbcc25` (merged `8d321586`) **14 tests PASS**, pre-fix leaks confirmed. **Stays PARTIAL:** no runtime build/commit/channel/artifact observation exists; beta is caller-attested only and no beta artifact is produced (v64 packaging helpers still stable/development only); no real signing. Low W544-F1 older docs/dated snapshots stale; Info W544-O1 key order. |

- **Low-only / non-matrix changes at 56d2a476:** `SW-525-F1` OPEN → **FIXED_VERIFIED** (w538 `8c7a0a47` merged `53973518` Help source v1.4.1 455747 B / `fbe11368…`, semantic `607cd49e…`; independent w545 `921eceac` merged `46a39cd1` PASS 9 tests); `W519-F1/F2/F3` fixed by w526 and **independently confirmed by w540** `eccd4dae` (merged `ed365f46`; 8 tests PASS; 55/55 manifest + 60/60 role conflicts Mismatched; adapter conflicts flagged; pre-fix leaks); `W524-O1/O2` fixed by w532 and **independently confirmed by w541** `4b86de6d` (merged `56d2a476`; 15 tests PASS; 43/43 pre-fix forgeries → 0; nine real-evaluator scenarios reconcile); **new Low `W541-O1` OPEN** (CI `current` strict boolean not tied to latest-per-workflow; defense-in-depth, route digest protects) + pre-existing delivery-category undated/future tally residual; `W544-F1` Low OPEN; `W544-O1` Info; helper post-wiring audits: plugin-health **w542** `7da2f613` merged `4fabba9d` 13 tests PASS (2 Info: SW-542-O1/O2) and project-graph **w543** `54e17381` merged `fe5e6f37` 16 tests / 64 evaluations PASS (2 documented limits: W543-DL1/DL2). `W487-F1` content FIXED_VERIFIED but Help gate stays RED; `W374-O2` documented OPEN limit; `W491-O2` / `W469-O2` Info open.
- **W490-F1..F4 stay fixed** at the new snapshot: R05 progression unchanged (`w417 (1/9: duplicate_events)` → `w436` → `w442 (3/9)`); w481 independent PASS (9/9, 0 new findings) cited for `SW-395-F01`; `V10-R02-F01` Markdown/JSON agree (its text still quotes `At 9bc5ccd1 restoreDrill reports blocked` — residual stale-later label, no count/status defect, not edited here); W359 caveat present in `verificationNote` and `remainingLimitation`.
- **Snapshot facts:** **142** distinct 40-hex JSON tokens and **236** distinct Markdown commit tokens resolve to **231** distinct commits; all are ancestors of HEAD and of base `56d2a476`. The only non-commit hex tokens are the nine documented digest prefixes `4c07f7c6…` (w417 report), `4c8b64e0…` (plan), `607cd49e…` (Help v1.4.1 semantic digest), `6430b63c…` (v3-client after w534), `6ca115a9…` (w504 v3-client), `e3c25ebe…` (w500 inventory doc), `fbe11368…` (Help source v1.4.1 455747 B sha256), `fd841b17…` (v3-client after w522), `fe9ccad8` (w527 v3-client, quoted without an ellipsis and accepted only in that exact pinned context). **901** path references across 70 rows (**246** distinct files); **85** distinct verification test files across the 56 FIXED_VERIFIED rows; the unchanged broad CAVEAT predicate matches **9** fixed rows (`SW-382-F1`, `SW-396-F2`, `SW-396-F3`, `W359-F1/F2/G1`, `W376-F1`, `W378-G3`, `W414-F1`). SW-382-F1 joins the set because its refreshed limitation says no separate independent post-fix re-audit of the OAuth callback path was located; SW-440-F1..F4 and SW-447-F1/F2/F4 no longer match because their refreshed limitations cite independent post-wiring validation (w543 / w541). W378-G3 still records "No independent post-fix audit of w526." in its verificationNote alongside w540's confirmation.
- **Active lanes:** none at `56d2a476` (all w538–w545 merged; this SW-546 refresh is docs/evidence/test only); none at the previous 9bc5ccd1 snapshot; one (`w509`) at 87cc1ced; six (`w491`, `w495`, `w498`, `w499`, `w500`, `w501`) at 88631d50 — all re-derived from git.
- **Gates unchanged:** R05 strict faultLab **fail** — 3/9 scenarios pass, 11/31 criteria passed, 20 missing, 6/9 blocked, 40 blocking blockers (w417 still 1/9, 8/31, 23 missing, 46 blockers); R02 blocked on **2** `account_manifest_missing` blockers; Help **RED** (18 critical pending review, 0/18; 27/27 screens, 80/80 actions; 262-query benchmark unreviewed; Help source v1.4.1; H08 935 controls / 898 hooked / 37 missing / 96.04% RED, 102 `?` triggers, 264 specs; v3-client `6430b63c`); **no GO**. R05 remains BLOCKED; not a pass or qualification.

**Input pins — three of the 11 `inputs` changed after the SW-537 refresh (all re-pinned to the current files):**

| Input | Before bytes | After bytes | After SHA-256 |
|---|---:|---:|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | 148987 | 180860 | `6848678b6892f920f9e169f5b418f7546d82bd9e21a551f2265006985785e80e` |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | 183180 | 202084 | `298f342c3db596d52ee02bcbe03ecb8792374296301a499003d3a862af204ba7` |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | 42026 | 45201 | `0b2aaae7d8956d8b44d73c75227784e2ea4dfb0f7d2a7062bc7b9b497ef480e6` |

- The other **8** inputs (w417, w436, w480, r02, help, w481, w474, w485) are unchanged and still match. `w434` still has no ledger-audit pin.
- `inputPinRefreshW547` in the audit JSON records before/after pins, the ledger refresh facts (base `56d2a476`, previous base `9bc5ccd1`, 56/12/2, the one flip `W378-G4:OPEN->PARTIAL`, no active lane), snapshot audit and rerun results; `newFilesSha256` was refreshed for the edited validation test and this audit doc, and records the new handoff doc. The SW-490 audit's historical snapshot fields (`counts` 69 rows, `ledgerBaseCommit` `3dd1b201`, `baseCommit` `15c40a36`, its four `findings`) and the `inputPinRefreshW498`/`W505`/`W511`/`W530`/`W535`/`W537` blocks are preserved.
- Negative controls preserved and extended: NC-1 flips `W378-G2` PARTIAL → FIXED_VERIFIED; **NC-1b** reverts the 56d2a476 flip `W378-G4` PARTIAL → OPEN (breaks 56/12/2) and each of the three historical 9bc5ccd1 flips to its previous status; **NC-1c** reverts the historical `W480-F1` flip to OPEN (still breaks the counts); **NC-1d** checks the exact one-flip 56d2a476 delta read from git (one mutation makes it empty), the previous three-flip 87cc1ced → 9bc5ccd1 delta, and the earlier no-flip 88631d50 → 87cc1ced delta (one mutation each changes the delta); **NC-1e** checks the six → one → none → none active-lane chain; **NC-2** uses the post-base SW-546 commits `487cf5ca`/`39f1034b`; NC-3 fake hash; NC-4/NC-4b missing artifact; NC-5 missing path; NC-6 w417 source-count contradiction; NC-7 recomputes all 11 recorded input pins; **NC-7a** checks the SW-547 block's three before/after pins (before = the SW-537 after pin), `unchangedInputCount: 8`, the ledger refresh facts and snapshot audit; **NC-7b** cross-checks the w480 chain and w434 watchdog fingerprints for the refreshed w417/w436 JSONs; **NC-7c** detects a mutated pin digest; **NC-7d** recomputes every `newFilesSha256` entry.

Verification (w547 worktree, base main `39f1034b`): `node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` → **10/10**, `node --test apps/local-runtime/test/v10-high-findings-ledger.test.js` → **7/7**, `node scripts/secret-scan.mjs` → 0 findings. Pins are exact only for this HEAD; any later ledger or evidence edit needs another re-pin. Handoff: `docs/implementation/workstreams/v7-ledger-validation-pins-after-w546.md`.

---

## 17. Post-audit refresh — SW-549/SW-550 R05 evidence refresh and SW-552 input-pin refresh (w552)

> **Status:** FIXTURE_TESTED / VALIDATION_ONLY PIN REFRESH — ledger validation **10/10**, ledger consistency **7/7**; ledger unchanged at **70 rows · 56 FIXED_VERIFIED / 12 PARTIAL / 2 OPEN** at base `56d2a476` (High 16/8/1, Medium 38/4/1, Low 2/0/0); **one matrix flip** (`W378-G4` Medium OPEN → PARTIAL, since `9bc5ccd1`); no active lane; 3 of the 11 recorded input pins re-pinned (w417/w436/w480 evidence JSONs), 8 unchanged; **no ledger or product source edit by SW-552**.

After the SW-547 refresh, SW-549 (`122640b9`, merged `eaea4553`) added the server-owned runtime build observation and changed `apps/local-runtime/src/app.js` from 999858 bytes (`3028c997245d65f1d12295c55d11f5d68ce2bf3a989655c34adf7ffd8f2e067d`) to **999901** bytes (`f56818bfb9ce62cbe33628bd77b231706a1f978bdf2613e918cc083a7b749034`). SW-550 (`22f405c8`, merged `dce524db`) then refreshed the R05 evidence files: the w417/w434/w436/w480 evidence JSONs, their tests and docs, and the w543 `BASE_SOURCE_DIGESTS` app.js pin (36/36 scoped R05 evidence tests and 16/16 w543 tests green; 48 current fingerprints recompute, 22 changed and 26 unchanged). The ledger MD/JSON and the ledger consistency test were not touched — still 70 rows at base `56d2a476` with 56 FIXED_VERIFIED / 12 PARTIAL / 2 OPEN. Counts, cited commits, paths, gate facts and W490-F1..F4 facts asserted in §16 are unchanged.

**Input pins — three of the 11 `inputs` changed after the SW-547 refresh (w417, w436, w480 evidence JSONs; all re-pinned to current actual):**

| Input | Before bytes | After bytes | After SHA-256 |
|---|---:|---:|---|
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` (w417) | 64441 | 66617 | `db0ad09fb734550cd6f703a4e08d093a79a573466e075a32e7a5430932152815` |
| `reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json` (w436) | 58777 | 61420 | `389e841fd79670829431e2cb91a746d1dcfc3716282126d0544b7a4e604e4ad1` |
| `reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json` (w480) | 58133 | 63835 | `7ba4e7caa81723e1babed618218bceda7e7699d35b06d93a58d764fe74b00582` |

- The other **8** inputs (ledger MD, ledger JSON, ledger consistency test, r02, help, w481, w474, w485) are unchanged and still match.
- **w434 has no pin in this audit.** `reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json` is refreshed through the w480 fingerprint chain (`fingerprintRefreshW550`), not through the ledger audit's `inputs`; there is no ledger-audit pin to re-pin for it. The validation test cross-checks w434's and w480's recorded fingerprints for the refreshed w417/w436 JSONs against the audit input pins.
- `inputPinRefreshW552` in the audit JSON records the three before/after pins (before = the SW-535 recorded pin, unchanged through SW-537/SW-547), `unchangedInputCount: 8`, the unchanged ledger snapshot facts (base `56d2a476`, 70 rows, 56/12/2, the one flip `W378-G4:OPEN->PARTIAL`, no active lane) and the SW-549/SW-550 evidence chain; `newFilesSha256` was refreshed for the edited validation test and this audit doc and now also records the new handoff doc. The SW-490 audit's historical snapshot fields (`counts` 69 rows, `ledgerBaseCommit` `3dd1b201`, `baseCommit` `15c40a36`, its four `findings`) and the `inputPinRefreshW498`/`W505`/`W511`/`W530`/`W535`/`W537`/`W547` blocks are preserved.
- Negative controls preserved and extended: NC-1/1b/1c count flips; NC-1d the one-flip 56d2a476 delta and the historical three-flip 9bc5ccd1 delta, no-flip 87cc1ced delta and 88631d50 three flips; NC-1e active-lane chain; NC-2 post-base SW-546 ancestry; NC-3 fake hash; NC-4/NC-4b missing artifact; NC-5 missing path; NC-6 w417 source-count contradiction; NC-7 recomputes all 11 recorded input pins; **NC-7a** checks the SW-552 block's three before/after pins (before = the SW-535 after pin), `unchangedInputCount: 8`, the unchanged ledger snapshot facts and snapshot audit, and that the SW-547 ledger after pins still equal the current input pins; **NC-7b** cross-checks the w480 chain and w434 watchdog fingerprints for the refreshed w417/w436 JSONs; **NC-7c** detects a mutated pin digest; **NC-7d** recomputes every `newFilesSha256` entry.

Verification (w552 worktree, base main `dce524db`): `node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` → **10/10**, `node --test apps/local-runtime/test/v10-high-findings-ledger.test.js` → **7/7**, `node scripts/secret-scan.mjs` → 0 findings. Pins are exact only for this HEAD; any later ledger or evidence edit needs another re-pin. Handoff: `docs/implementation/workstreams/v7-ledger-validation-input-pins-after-w550.md`.

---

## 18. Post-audit refresh — SW-600 ledger follow-up 10 at 3aa3f402 (w600)

> **Status:** VALIDATION_ONLY / PIN REFRESH — ledger validation **10/10**, ledger consistency **7/7**;
> ledger refreshed to **70 rows · 66 FIXED_VERIFIED / 4 PARTIAL / 0 OPEN** at base `3aa3f402`
> (High 23/2/0, Medium 41/2/0, Low 2/0/0); **11 matrix flips** since the previous snapshot at `939638b0`;
> 3 of the 11 recorded input pins re-pinned (ledger MD/JSON/consistency test), 8 unchanged; **no
> product source edit by SW-600**.

After the SW-577/w552-era pin refresh, SW-600 re-evaluated every row at merged main `3aa3f402` using
the delivery-review wave w560–w601 (CP-340 w567): R02 account-security model (w562), restore hardening
(w574 + outbox follow-up + w582 19 tables), owner restore API/UI (w575), owner account API/UI
(w585 + w592) and independent validations w581/w598; R05 strict 9/9 · 31/31 evidence-level pass
(w570 + independent w573); watchdog recovery (w560/w568 + w572); queue/HTTP/Steer (w577 + w583 +
w590); backup/stop (w561); workspace tree (w578/w580 + w591 + w595); rich responses
(w579/w586 + w594 + w596); Help v1.4.2 (w588 + w596 triggers); CLI parity (w565 + w571).

**Flips (11):** `W350-R02-RESIDUAL` OPEN → FIXED_VERIFIED; `V10-R02-F01/F02/F03/F04/F06/F08` and
`V10-R02-F07/F09/F10` PARTIAL → FIXED_VERIFIED; `SW-357-F2` OPEN → PARTIAL. Counts: 56/12/2 →
66/4/0. **R02/C4 is NOT qualified or accepted** (legacy blocked 2 `account_manifest_missing`; W581-F2
unkeyed seals, W581-F3 column-name-only scan, W581-F4 other metadata rows; W598-F1 Medium
terminal-session gap; W598-F2 Low English-only/RTL; no production release). **R05 strict pass is
evidence-level only** (W573-F1 Medium stale pins after w568 — w601 active; W573-F2 Low stale limit
text; faultLab pure/unwired). **Help RED** (v1.4.2; H08 975/937/38 96.10% RED / 119 triggers; 17
stale help pins — w599 active). **0 real qualification days; no GO.** Active at assignment and NOT
merged at 3aa3f402: **w599** (Help 17-pin reconciliation) and **w601** (R05 runtime current-validation
pin batch).

**Input pins — three of the 11 `inputs` changed after the SW-552 refresh (ledger MD, ledger JSON,
ledger consistency test; all re-pinned to the current files):**

| Input | Before bytes | After bytes | After SHA-256 |
|---|---:|---:|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | 180860 | 206689 | `467e35c2a432439784dad3904906e7012363c91e7079a09683ad5ff5b7905d6c` |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | 202084 | 259553 | `3e1cf0fdde5bbae7a17740fca24d9db3f8b69e2eb0dc254f824527408021eb61` |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | 45201 | 25390 | `28380bd0ce800b969a2978ef6cd7adf6f9e6da78c1f3b23b8879f0953c068d31` |

- The other **8** inputs (w417, w436, w480, r02 runtime-manifest, help coverage, w481, w474, w485)
  are byte-identical to their recorded pins (unchanged and still matching). `w434` still has no
  pin in this audit.
- `inputPinRefreshW600` in the audit JSON records the three before/after pins, `unchangedInputCount:
  8`, the ledger snapshot facts (base `3aa3f402`, previous base `939638b0`, 70 rows, 66/4/0, 11 flips,
  active lanes w599/w601), the snapshot audit (178 JSON 40-hex tokens / 332 Markdown commit tokens →
  316 distinct commits; 1261 path references / 291 distinct paths; 100 verification test files; 9
  caveated rows; 12 digest prefixes) and the verification results. `newFilesSha256` was refreshed
  for the edited validation test and this audit doc and records the new follow-up-10 handoff doc.
  The SW-490 audit's historical snapshot fields (`counts` 69 rows, `ledgerBaseCommit` `3dd1b201`,
  `baseCommit` `15c40a36`, its four findings) and all earlier `inputPinRefreshW*` blocks are
  preserved.
- Negative controls extended: NC-1 flips `W378-G2` PARTIAL → FIXED_VERIFIED; NC-1b reverts
  `W350-R02-RESIDUAL` to OPEN; NC-1c reverts `SW-357-F2` to OPEN; NC-1d checks the exact 11-flip
  `939638b0` delta from git (one mutation makes it 10); NC-2 verifies the current base is not an
  ancestor of the earlier 9bc5ccd1 snapshot; NC-3 fake hash; NC-4 missing fix commit/doc/test;
  NC-5 missing path; NC-6 w570 9/9 vs w417 1/9 count contradiction; NC-7 recomputes all 11 input
  pins; NC-7a checks the SW-600 before/after pins, `unchangedInputCount: 8`, the snapshot facts and
  snapshot audit; NC-7c mutated pin digest; NC-7d recomputes every `newFilesSha256` entry.

Verification (w600 worktree, base main `3aa3f402`): `node --test
apps/local-runtime/test/v10-high-findings-ledger.test.js` → **7/7**; `node --test
apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` → **10/10**; `node
scripts/secret-scan.mjs` → 0 findings; `git diff --check` clean. Pins are exact only for this
snapshot; any later ledger or evidence edit needs another re-pin. Handoff:
`docs/implementation/workstreams/v7-high-findings-ledger-followup-10.md`.

---

## 19. Post-audit refresh — SW-618 ledger follow-up 11 at 6292561c (w618)

> **Status:** VALIDATION_ONLY / PIN REFRESH — ledger validation **10/10**, ledger consistency **7/7**;
> ledger refreshed to **70 rows · 66 FIXED_VERIFIED / 4 PARTIAL / 0 OPEN** at base `6292561c`
> (High 23/2/0, Medium 41/2/0, Low 2/0/0); **no matrix flip** since the previous snapshot at
> `3aa3f402`; 6 of the 11 recorded input pins re-pinned (ledger MD/JSON/consistency test + w417/w436/w480
> R05 evidence JSONs), 5 unchanged; **no product source edit by SW-618**.

After the SW-600 pin refresh, SW-618 re-evaluated every row at merged main `6292561c` using the
post-delivery-review wave w599–w617 (CP-341 w603): Help v1.4.3 (w611 + w614) with the w607 findings
fixed; W598-F1/F2 fixed by w604 with independent w613 PASS and the W613 lows fixed by w614; R05
W573-F1/F2 closed by w601 with w617 final pins; migration-0069 provenance identity w602; W572-O1/O2
w608; workspace-tree pointer DnD/Arabic-RTL w610 + independent w615 (2 Medium) fixed by w616; pure
synthetic PWR model w606 (not wired).

**Flips: none.** Counts stay 66/4/0. **Still PARTIAL:** W378-G1, W378-G2 (High); W378-G4, SW-357-F2
(Medium). **R02/C4 is NOT qualified or accepted** (W581-F2 unkeyed seals / W581-F3 column-name-only
scan / W581-F4 other metadata rows; legacy blocked exactly 2 `account_manifest_missing`; W598-F1/F2
fixed by w604 + independent w613; W613-F1/F2/F3 fixed w614; no production release). **R05 strict pass
is evidence-level only** (W573 closed by w601; w617 final pins; faultLab pure/unwired). **Help RED**
(v1.4.3 544,947 B / `aab487ec…`; 29 articles / 18 critical / 150+150 sections / 58 examples; H08
995/957/38 96.18% RED / 128 triggers / 324 specs / 140 helpIds; w607 independent audit 7 findings
fixed w611+w614; reviewed:false, 0/18 independent, no independent re-audit of v1.4.3). **0 real
qualification days; no GO.** **No active lane at 6292561c** — all w599–w617 merged. Full suite not
rerun (CP-339 4873/4795/1/77; Keychain stop); R01 manifest f7863895 on the CP-341 tree `658f9ad2` is
stale again after w604–w617.

**Input pins — six of the 11 `inputs` changed after the SW-600 refresh (all re-pinned to the current files):**

| Input | Before bytes | After bytes | After SHA-256 |
|---|---:|---:|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | 206689 | 225329 | `e2e879c1d031b5922e4b922bbfdda13e0db0ac7ceab981bd1696c7e0a1985d72` |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | 259553 | 261700 | `81c8b000f75c194e93c90f03d41ce39da8b4429c04ae4ba1dfcdfcd440980c06` |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | 25390 | 25749 | `f3512ed346a9b5355512288a251169bff174cda3b5036a4ef3cbaff3924d3238` |
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` | 66617 | 71904 | `083c80266f85051b65642889d8eea935c8da757cecc01d0a49fb38302fc5cad7` |
| `reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json` | 61420 | 66804 | `373e7c8ceef7dad334f8602b50ecbd77128c1e28fa3c9398163945f675ca59e3` |
| `reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json` | 63835 | 73927 | `9e6029d44d7a6dafcbd0c9a1d086fca0d73993227b2545a7ffb78ec9494bb49f` |

- The other **5** inputs (r02 runtime-manifest, help coverage, w481 plugin-action, w474
  project-health, w485 full-suite baseline) are byte-identical to their recorded pins. `w434` still
  has no pin in this audit.
- `inputPinRefreshW618` in the audit JSON records the six before/after pins, `unchangedInputCount:
  5`, the ledger snapshot facts (base `6292561c`, previous base `3aa3f402`, 70 rows, 66/4/0, 0 flips,
  no active lane) and the snapshot audit: **179 JSON 40-hex tokens / 363 Markdown commit tokens →
  346 distinct commits; 1,261 path references / 291 distinct paths; 100 verification test files;
  9 caveated rows; 17 digest prefixes**. `newFilesSha256` was refreshed for the edited validation
  test and this audit doc and records the new follow-up-11 handoff. The SW-490 audit's historical
  snapshot fields (`counts` 69 rows, `ledgerBaseCommit` `3dd1b201`, `baseCommit` `15c40a36`, its four
  findings) and all earlier `inputPinRefreshW*` blocks are preserved.
- Negative controls extended: NC-1 flips `W378-G2` PARTIAL → FIXED_VERIFIED; NC-1b reverts
  `W350-R02-RESIDUAL` to OPEN; NC-1c reverts `SW-357-F2` to OPEN; NC-1d checks the **0-flip**
  `3aa3f402` delta and the exact 11-flip `939638b0` delta from git (one mutation makes it 10); NC-2
  verifies the current base is not an ancestor of the earlier 9bc5ccd1 snapshot; NC-3 fake hash;
  NC-4 missing fix commit/doc/test; NC-5 missing path; NC-6 w570 9/9 vs w417 1/9 count contradiction;
  NC-7 recomputes all 11 input pins; NC-7a checks the SW-618 before/after pins,
  `unchangedInputCount: 5`, the snapshot facts and snapshot audit, and that the historical SW-600
  and SW-552 blocks are preserved; NC-7c mutated pin digest; NC-7d recomputes every
  `newFilesSha256` entry.

Verification (w618 worktree, base main `6292561c`): `node --test
apps/local-runtime/test/v10-high-findings-ledger.test.js` → **7/7**; `node --test
apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` → **10/10**; `node
scripts/secret-scan.mjs` → 0 findings; `git diff --check` clean. Pins are exact only for this
snapshot; any later ledger or evidence edit needs another re-pin. Handoff:
`docs/implementation/workstreams/v7-high-findings-ledger-followup-11.md`.

## 20. Post-audit refresh — SW-632 ledger follow-up 12 at 580ab2c7 (w632)

> **Status:** VALIDATION_ONLY / PIN REFRESH — ledger validation **10/10**, ledger consistency **7/7**;
> ledger refreshed to **70 rows · 66 FIXED_VERIFIED / 4 PARTIAL / 0 OPEN** at base `580ab2c7`
> (High 23/2/0, Medium 41/2/0, Low 2/0/0); **no matrix flip** since the previous snapshot at
> `6292561c`; 6 of the 11 recorded input pins re-pinned (ledger MD/JSON/consistency test + the three
> R05 evidence JSONs re-pinned by w627), 5 unchanged; **no product source edit by SW-632**.

After the SW-618 pin refresh, SW-632 re-evaluated every row at merged main `580ab2c7` using the
round-129 wave w620–w630 (CP-342 w619): PWR pure synthetic model w606 + independent audit w623
(fixed by w626) + evidence-shape fix w630 (W629-O1); read-only owner-only route + My Devices panel
w620 + independent w629 PASS with one Low (fixed by w630); Help v1.4.4 PWR-10 EN+AR article and 39
helpIds w621 + live embeds/hooks w627 (H08 1039/997/42 95.96% RED); SW-357-F2 second slice w625
wires ownerReadinessReport (still PARTIAL); w627 current-validation pins app.js 1,003,917 B
`bcfa2169…`, v3-client 2,823,579 B `915129a9…`.

**Flips: none.** Counts stay 66/4/0. **Still PARTIAL:** W378-G1, W378-G2 (High); W378-G4,
SW-357-F2 (Medium). **SW-357-F2** now wires two of five core functions (`evidenceGate` w564 +
`ownerReadinessReport` w625); verificationDossier, permissionRehearsal and faultLab remain
unwired. **PWR is read-only wired and synthetic only** (absent-default untested; no actions/probes;
Intel x86_64 untested; not a matrix row). **R02/C4 is NOT qualified or accepted** (W581-F2 unkeyed
seals / W581-F3 column-name-only scan / W581-F4 other metadata rows; legacy blocked exactly 2
`account_manifest_missing`; W598-F1/F2 fixed by w604 + independent w613; W613 lows fixed w614).
**R05 strict pass is evidence-level only**; **Help RED** (v1.4.4 601,828 B / `c4a50834…`, semantic
`12a655a3…`; 30 articles / 18 critical / 160+160 sections / 60 examples / 101 interactive entries;
H08 1039/997/42 95.96% RED / 164 triggers / 384 specs / 176 helpIds; reviewed:false, 0/18
independent; no independent re-audit of v1.4.4; PWR wording stale). **0 real qualification days;
no GO.** **No active lane at 580ab2c7** — all w620–w630 merged. Full suite not rerun (CP-339
4873/4795/1/77; Keychain stop); **R01 manifest refreshed at `e630bbb3` on the CP-342 tree
`5b83a159`** — 1,885 files / 61,736,191 B / digest `sha256:7a2abdbd…`, gate valid:false /
blocked / releaseReady:false, 5 errors / 3 pending / 6 block codes, all six effective flags false
— **stale after round-129 merges; lead refresh pending after the CI merge**.

**Input pins — six of the 11 `inputs` changed after the SW-618 refresh (all re-pinned to current files):**

| Input | Before bytes | After bytes | After SHA-256 |
|---|---:|---:|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | 225329 | 239572 | `b82c1311a2244374e017a91e16d50656c7c8ccf0d3bc73b55900a836ef097712` |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | 261700 | 263098 | `7aa2441834469f001dcc6305d7b797c78a22fa2cb06f97e6ee9a5ed9c837627c` |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | 25749 | 25877 | `743b3f4e0e622aaa7faaa0b5c3ca99ebb4a7d061fa8ff285749114c2f3517bff` |
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` | 71904 | 73249 | `e8d5a42b632abe282c8430e734c88aba8d154fc73c7d33b3968faf41ac08515f` |
| `reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json` | 66804 | 68144 | `1afe41c25e5aa7b14f51d135c4bcffeb49e9865460d6d2aaa8dc4a81db58ae3f` |
| `reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json` | 73927 | 77002 | `6a06f40666c33cd63f232f9719cd162a7f39e9700d6ee175ffa575103e7d6c05` |

- The other **5** inputs (r02 runtime-manifest, help coverage, w481 plugin-action, w474
  project-health, w485 full-suite baseline) are byte-identical to their recorded pins.
- `inputPinRefreshW632` in the audit JSON records the six before/after pins,
  `unchangedInputCount: 5`, the ledger snapshot facts (base `580ab2c7`, previous base
  `6292561c`, 70 rows, 66/4/0, 0 flips, no active lane) and the snapshot audit: **180 JSON 40-hex
  tokens / 383 Markdown commit tokens → 364 distinct commits; 1,264 path references / 292
  distinct paths; 100 verification test files; 9 caveated rows; 22 digest prefixes**.
  `newFilesSha256` was refreshed for the edited validation test and this audit doc and records the
  new follow-up-12 handoff and drift record. The SW-490 audit's historical snapshot fields
  (`counts` 69 rows, `ledgerBaseCommit` `3dd1b201`, `baseCommit` `15c40a36`, its four findings)
  and all earlier `inputPinRefreshW*` blocks are preserved.
- Negative controls unchanged in scope: NC-1 flips `W378-G2` PARTIAL → FIXED_VERIFIED; NC-1b
  reverts `W350-R02-RESIDUAL` to OPEN; NC-1c reverts `SW-357-F2` to OPEN; NC-1d checks the
  **0-flip** delta against the `6292561c` snapshot and the exact 11-flip older delta from git; NC-2
  ancestry; NC-3 fake hash; NC-4 missing fix commit/doc/test; NC-5 missing path; NC-6 w570 9/9 vs
  w417 1/9 count contradiction; NC-7 recomputes all 11 input pins; NC-7a checks the SW-632
  before/after pins, `unchangedInputCount: 5`, the snapshot facts and snapshot audit, and that the
  historical SW-618/SW-600/SW-552 blocks are preserved; NC-7c mutated pin digest; NC-7d recomputes
  every `newFilesSha256` entry.

Verification (w632 worktree, base main `580ab2c7`, keychain-free targeted only):
`node --test --test-reporter=spec apps/local-runtime/test/v10-high-findings-ledger.test.js` →
**7/7**; `node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` →
**10/10**; the four non-Linux current-validation drift files → **29 tests · 27 pass · 0 fail ·
2 opt-in skips**; `node scripts/secret-scan.mjs` → 0 findings; `git diff --check` clean. Pins are
exact only for this snapshot; any later ledger or evidence edit needs another re-pin. Handoff:
`docs/implementation/workstreams/v7-high-findings-ledger-followup-12.md`.
