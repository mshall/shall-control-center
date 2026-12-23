# V10 HIGH/MEDIUM findings remediation ledger — follow-up refresh at main 3dd1b201 (SW-486 / P0-12)

> **Status:** **REFRESHED · DOC/TEST VERIFIED — documentation + evidence JSON + ledger consistency test only. No product source edits.**
> **Task:** SW-486 / P0-12 · **Branch:** `swarm/v7-high-findings-ledger-followup-3`
> **Base / merged main:** `3dd1b201b4e85ed1c5ed2acfe805c7ecbdf0d126` (`3dd1b201`)
> **Previous ledger snapshot:** `86f37fc5f5414f1643c9e3adbaa47ef05ddf7ca7` (`86f37fc5`; 69 rows; SW-483; 52/10/7)
> **Timeline:** tree `tree-5b69afa374319480` · task SW-486/P0-12 · **As of:** 2026-12-23T10:30:00+04:00 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Inputs read:** the ledger MD/JSON/test, merged evidence since `86f37fc5` (w476, w477, w482, w479 CP-331), the assignment's active-lane list (w478, w480, w481, w484, w485), and the retained w462/w472/w469/w473/w468/w470 anchors.

## 1. Outcome

Refreshed `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md`,
`reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` and the snapshot pins in
`apps/local-runtime/test/v10-high-findings-ledger.test.js` from merged main `86f37fc5` to
`3dd1b201`. Every one of the 69 rows was re-evaluated against the merged evidence since
`86f37fc5`. **No matrix row changed status and no new matrix row was added.**

| Severity | FIXED_VERIFIED | PARTIAL | OPEN | STALE_EVIDENCE | UNQUALIFIED | Total |
|---|---:|---:|---:|---:|---:|---:|
| High | 16 | 7 | 2 | 0 | 0 | 25 |
| Medium | 34 | 3 | 5 | 0 | 0 | 42 |
| Low (2 legacy named rows) | 2 | 0 | 0 | 0 | 0 | 2 |
| **Total** | **52** | **10** | **7** | **0** | **0** | **69** |

Delta from `86f37fc5`: **counts unchanged 52 / 10 / 7** (High 16/7/2, Medium 34/3/5, Low 2/0/0);
by-source counts unchanged. The only flips are low-only and are **not matrix rows**: `W454-F1` and
`W460-R1` move to **FIXED_VERIFIED (independently confirmed)**.

## 2. Low-only flips at this refresh

| ID | From → To | Fix (merged before base) | Independent verification (merged at base) |
|---|---|---|---|
| `W454-F1` | Low-only fix-only/pending → **FIXED_VERIFIED (independently confirmed)** | w468 `b6d4f358` (merged `b93e035b`) — `v7CheckedReleasePayload` cross-checks top-level status/verified against the nested report and every check; honest source-checkout Unknown/false preserved; 4 always-run tests + live Chromium gate 2/2 PASS | **w477** `963f2559` (merged `730455ea`) — independent **72-row matrix** (13 accept / 59 reject, 0 failures; pre-fix validator accepted 49/59 expected-reject rows → 0 after), 8 groups; opt-in **real Chromium gate 8/8 PASS**: 6 forged-200 classes rejected with **0 badges / 0 check rows**, invalid alert, stale view cleared, focus kept; packaged Verified/true control accepted; real read restores source Unknown/false; non-owner 0 requests; one exact on-demand GET; contrast/a11y/RTL/mobile clean. Residual Low notes **W477-O1** (`unverified-package` + self-consistent all-Verified payload accepted by the shape validator) and **W477-O2** (check count/id uniqueness not validated) stay open; no W468 regression. |
| `W460-R1` | Low-only fix-only/pending → **FIXED_VERIFIED (independently confirmed)** | w470 `e2fc5c4c` (merged `84a4d5d8`) — withhold every response string/key beginning with `/` recursively (incl. `/`, `/workspace`, `/Users`, `/tmp`, `/etc`, `/workspace/x`); 9 tests (79 related pass) | **w476** `2beb7e59` (merged `1a687fe5`) — **10 tests, 185/185 recorded evaluations**, 89/89 graph suite; fresh 67-migration temp SQLite + real adapter/handler; 6 roots × 6 node kinds = **36 name cases** + 6 × 6 × 3 channels = **108 metadata/testCommands cases**, all 500 `project_graph_route/unsafe_response` with value absent (digests re-sealed); persisted `projects.name='/workspace'` withheld and DB unchanged; all 17 prior F4 forms still rejected; benign `@w460/main`, `acme/main`, mid-string metadata stay 200; auth/405 gates pass; **no new findings**; route still **UNWIRED**. |

`SW-453-F1` remains **FIXED_VERIFIED (independently verified)** via w464 fix + w472 validation
(route handler still unwired). `W469-O1` (KPI wording) stays an OPEN low observation, `W469-O2`
Info; **`W477-O1`/`W477-O2` are newly recorded open Low defense-in-depth notes** (not matrix rows).

## 3. Other merged facts recorded (no matrix status change)

| Item | Merged fact |
|---|---|
| w476 independent graph bare-root validation | **PASS** — 10 tests, 185/185 evaluations, 89/89 graph suite; `W460-R1` confirmed fixed by w470; no new findings; graph route still unwired (0 `app.js` references). Merged `1a687fe5`. |
| w477 independent release forgery validation | **PASS** — 72-row matrix + real Chromium gate 8/8; `W454-F1` confirmed fixed by w468; residual W477-O1/O2 low notes; source checkout stays Unknown/false; G2/G3/G4 remain open. Merged `730455ea`. |
| w482 second R05 fault-evidence fingerprint refresh | `1c4145d3` (merged `c2a23416`): re-pins after w473's `app.js` change (997349 → 997382 bytes) and self-pin cascades; provenance chain SW-426 → SW-434 → SW-471 → SW-482. **w417 8/8 · w434 13/13 · w436 6/6 = 27/27 green**; facts, mappings, counts and digests unchanged; strict verdict still **`fail`**. |
| w479 CP-331 checkpoint | `19a4a533` (merged `86f37fc5`): wave w461–w479 docs snapshot at main 63834e99. Full workspace suite 26 summaries — **4527 tests · 4450 pass · 4 fail · 73 skipped** (main-only branch guard + 3 stale w458 pre-w455 defect probes); help `npm run check:help` **RED** (18 critical articles, 0/18 independent review, coverage 27/27 screens · 80/80 actions, benchmark 262 `reviewed=false`); `projectGraphRoute`/`pluginHealthRoute` 0 `app.js` references; secret scan 1928 tracked files / 0 findings; **0 real qualification days**; **no GO**. w479 listed w476/w477 pending; both are now merged and PASS. |
| Retained confirmations | w462 `73a86e68` project-health F1–F4; w458 `0e917353` wired health validation; w469 `5ec2e5a8` Context Quality UI independent audit PASS; w472 `77d4e773` plugin-health `SW-453-F1` independently confirmed; w467 `9b0ffefa` HTTP outbox; w460 `3ff386e2` project-graph F1–F4; w473 `a898508c` plugin-action boundary flag-ON closure; w468/w470 low fixes. All remain cited; none was re-run by this docs refresh. |
| Active at assignment (no claim) | **w478** Project Health UI; **w480** R05 evidence audit; **w481** plugin-action audit; **w484** update signing gate; **w485** full-suite baseline audit. **Not merged at 3dd1b201**; the ledger records them as active lanes only. |

## 4. Unchanged gates / caveats (verified current at 3dd1b201)

- **R05 strict faultLab: FAIL** — **3/9 scenarios pass, 11/31 criteria passed, 20 missing,
  6/9 scenarios blocked, 40 blocking blockers**; w471/w482 refreshed fingerprints (27/27 green) but
  facts, mappings, counts and verdict unchanged; faultLab pure/unwired. Not an R05 pass.
- **R02/C4 restore: blocked** with exactly **2** `account_manifest_missing` blockers;
  isolated-restore service not runtime-wired; **W350-R02-RESIDUAL OPEN**; six High w350 rows stay
  PARTIAL.
- **Help: RED** — 18 critical articles, **0/18 independent review**; coverage 27/27 screens ·
  80/80 actions; benchmark unreviewed (262 queries `reviewed=false`).
- **0 real qualification days**; all windows are fixture arithmetic.
- **W378-G2 OPEN** — no update signature/notarization/provenance gate merged; the w484 update-signing
  lane was active at assignment and is not merged at base (no claim). W378-G1 PARTIAL; G3/G4 OPEN.
- **Default flags OFF** — boundary facade and w366 G1 integration approval stay opt-in; no flag was
  enabled for this evidence.
- **Unwired routes** — `pluginHealthRoute` and `projectGraphRoute` have **0 references in
  `app.js`**; Project Health route is wired but has **no UI at 3dd1b201** (w478 active, not merged).
- **SW-395-F01** stays FIXED_VERIFIED as flag-ON fail-closed only; fix-commit tests (10), no
  independent post-fix audit merged at base; w481 active plugin-action audit is not evidence.
- **No GO.**
- CP-331 baseline: full suite 4527/4450/4/73 (branch guard + 3 stale w458 probes), help RED,
  no GO — recorded as-is, no gate promoted.

## 5. Scope files (only these four)

| File | Change |
|---|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | Re-based metadata to `3dd1b201`; counts unchanged 52/10/7; new §5.3 (w477/w476 confirmations, w482 refresh, w479 CP-331, active lanes); headline/gate/limits/next-refresh updated; W454-F1/W460-R1 low rows become independently confirmed; W477-O1/O2 added; w476/w477 validation anchors added to W378-G1 and SW-440-F1..F4; active-lane notes on W378-G2, SW-395-F01, SW-447-F1/F2/F4. |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | `baseCommit` `3dd1b201…`, `previousBaseCommit` `86f37fc5…`, branch `…-followup-3`, asOf, `refreshTaskId` `SW-486 / P0-12`; new `activeWorkstreams` array (5 unmerged lanes); w476/w477 validation docs/tests/commits added to W378-G1 and SW-440-F1..F4; notes updated for W378-G2 (w484 active), SW-395-F01 (w481 active), SW-447-F1/F2/F4 (w478 active); snapshot base prose updated; matrix recomputed unchanged 52/10/7. |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | Snapshot pins: base `3dd1b201`, previous base `86f37fc5`, branch, as-of, `refreshTaskId` `SW-486 / P0-12`, counts 52/10/7; activeWorkstreams pins; w476/w477 confirmation anchors; w482 27/27 + CP-331 4527/4450/4/73 pins; W454-F1/W460-R1 independently confirmed low rows; W477-O1/O2; active-lane notes on W378-G2/SW-395-F01/SW-447 rows. |
| `docs/implementation/workstreams/v7-high-findings-ledger-followup-3.md` | This record. |

No product source, migration, dependency, lockfile, route, UI, README, checkpoint or other test was edited.

## 6. Verification (this worktree)

```bash
node --test --test-reporter=spec apps/local-runtime/test/v10-high-findings-ledger.test.js
# 7 tests · 7 pass · 0 fail · 0 skipped · exit 0

npm run secret-scan
# secret scan passed: 1944 tracked text files, 0 findings (current tree only), exit 0
```

The focused ledger test validates exact schema/task/branch/as-of/base, unique rows, every evidence
path exists, every cited commit is an ancestor of `baseCommit`, FIXED_VERIFIED rows carry a fix
commit + fix doc + verification doc/test, OPEN rows carry no fix commit, matrix recomputation
matches the JSON and Markdown matrices, the register matches the JSON in order, named open/partial
High rows and caveats are pinned, and the derivation does not use the clock.

## 7. Limits

- Docs/evidence verification only: no independent audit, product suite or Chromium run was re-run
  by this refresh beyond the ledger test and the secret scan. It trusts the merged handoffs/tests
  and records where only fix-commit regression tests exist.
- Low-only findings stay outside the matrix. w477's W477-O1/O2 residual low notes are recorded as
  open observations, not fixed.
- Active lanes (w478, w480, w481, w484, w485) are recorded from the assignment only; no unmerged
  branch state is used as evidence and no claim is made from them.
- `SW-395-F01` closure remains flag-ON fail-closed only (no real-runtime remote allow, no egress
  approval allow, no production host-metadata map, no independent post-fix audit); not P0-11
  completion and no flag is enabled.
- R05 / R02 / Help / qualification remain blocked as recorded; no gate was promoted and no GO is
  claimed.
- No merge, rebase or push was performed; the lead is the integrator.
