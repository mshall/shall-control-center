# V10 HIGH/MEDIUM findings remediation ledger — follow-up refresh at main 5085e4bf (SW-492 / P0-12)

> **Status:** **REFRESHED · DOC/TEST VERIFIED — documentation + evidence JSON + ledger consistency test only. No product source edits.**
> **Task:** SW-492 / P0-12 · **Branch:** `swarm/v7-high-findings-ledger-followup-4`
> **Base / merged main:** `5085e4bf2a2d3c1d8e7092441c31045f333e27f1` (`5085e4bf`)
> **Previous ledger snapshot:** `3dd1b201b4e85ed1c5ed2acfe805c7ecbdf0d126` (`3dd1b201`; 69 rows; SW-486; 52/10/7)
> **Timeline:** tree `tree-5b69afa374319480` · task SW-492/P0-12 · **As of:** 2026-12-23T10:45:00+04:00 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Inputs read:** the ledger MD/JSON/test; merged evidence since `3dd1b201` (w481, w480, w474, w478, w485, w482, w479/486 docs); the running-lane list (w484, w488, w489, w490, w491, w493, w494); retained w462/w468/w470/w472/w476/w477 anchors.

## 1. Outcome

Refreshed `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md`,
`reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` and the snapshot pins in
`apps/local-runtime/test/v10-high-findings-ledger.test.js` from merged main `3dd1b201` to
`5085e4bf`. Every row was re-evaluated against the merged evidence since `3dd1b201`.

| Severity | FIXED_VERIFIED | PARTIAL | OPEN | STALE_EVIDENCE | UNQUALIFIED | Total |
|---|---:|---:|---:|---:|---:|---:|
| High | 16 | 7 | 2 | 0 | 0 | 25 |
| Medium | 34 | 3 | 6 | 0 | 0 | 43 |
| Low (2 legacy named rows) | 2 | 0 | 0 | 0 | 0 | 2 |
| **Total** | **52** | **10** | **8** | **0** | **0** | **70** |

Delta from `3dd1b201`: **69 → 70 rows**; **52/10/7 → 52/10/8** (High 16/7/2 unchanged;
Medium 34/3/6; Low 2/0/0 unchanged); by-source adds `w480=1`. The only move is the
**new Medium OPEN row `W480-F1`** from the w480 R05 evidence-chain validation — it is a
finding addition, **not a status flip**. **No existing matrix row flips.** The corresponding
Low `W480-F2` is recorded in §7.2 of the ledger (not a matrix row).

## 2. New row, confirmations and merged facts at this refresh

| Item | Merged fact |
|---|---|
| **NEW `W480-F1` (Medium, OPEN)** | w480 `f2889487` (merged `0a5d36fa`) independent evidence-chain validation: 9 new tests; w417 8/8, w434 13/13, w436 6/6 = **27/27 existing green**; 33/33 fingerprints exact; digests re-derived; negative controls pass. Finding: all 16 w417 mapping `observation/negativeControl.observedAt` values are `2026-12-23T06:00:09.000Z` while `plan.predeclaredAt` is `2026-12-23T09:00:00.000Z`; rebuilding from stored mappings raises `faultLab/observation-before-plan`. The documented fixed clock `10:00:09Z` re-derives the recorded report digest `4c07f7c6…`, all counts, 46 blockers and 9 statuses exactly → provenance reproducibility only; **fail verdict unchanged**. Fix lane **w488** active, not merged at base. |
| **`W480-F2` (Low, OPEN observation)** | w480: the original w417 handoff doc still quotes pre-SW-425 counts (9/22/0, 44 blockers, superseded digest); stale documentation only. Not a matrix row; w488 fix lane active. |
| **`SW-395-F01` independent validation PASS** (Medium, already FIXED_VERIFIED — no flip) | **w481** `64f85c05` (merged `db72d6b4`): 9 new tests PASS (7 real `createApp` loopback runtime + 2 exact-helper fakes), 51/51 focused, 0 new findings. Flag OFF legacy 200 (metadata not consulted, 0 audit/egress rows); flag ON unknown docker → 403 `egress_unknown` before gate/invoke/audit; local read / host-metadata `local_mutation` once (1 gate audit before invoke); `requires_approval` → 403 → exact approval 200 once → replay 403 `approval_consumed`; remote → 403 `classification_remote_prohibited`, 0 invokes, 0 egress ledger; helper fakes prove `gate → egress → invoke` order and deny/throw → 0 invoke; no token/param/URL leak. Limits: remote allow helper-level only (real runtime keeps `confidential` → remote denied), synthetic adapters, local-instance owner on loopback, single process, no policy fuzz; default OFF; not P0-11 completion. |
| **w474 wired project-health revalidation 16/16** (Medium rows already FIXED_VERIFIED — no flip) | w474 `3612c3a0` (merged `38743934`) re-ran the w458 wired 16-case validation after w455: all previously open F1–F4 probes now assert the fixed contract; **16/16 PASS**, 108/108 focused; F3 out-of-range clock → 500 `invalid_configuration` (reader 0 / handler authorize 1, no report, table unchanged); F4 persisted `/workspace`, `D:/`, `~/`, `file:` labels → 500 `unsafe_response` no echo; F1/F2 handler probes → 500 `invalid_reader_result` (defense-in-depth, not request-reachable); 13 preserved cases pass; no new findings. |
| **w478 owner Project Health UI merged** (`3ebfdab1`, merged `a644c450`) | Owner-only Settings → V7 Controls Project Health over the wired `GET /api/v1/v7/projects/:id/health`: project picker from loaded owner projects, on-demand exact GET, read-only report/dimensions/provenance/unknowns, strict fail-closed payload validation, a11y/RTL/mobile; **8 tests (7 VM + 1 live Chromium E2E)**, 12 screenshots. w478 F1/F2 stale-assertion items addressed (F1 by `5085e4bf`; F2 by w474 + `5085e4bf`); F3 observer policy documented (route 200 by existing project-read policy; V7 Controls client card owner-only → observer 0 requests); F4 picker scoped to the loaded owner project list; F5 persisted-evidence-only limits unchanged. **Independent UI audit w491 pending — no independent UI verdict yet.** |
| **lead refresh at `5085e4bf`** | `5085e4bf` updates the two stale no-UI assertions (`v7-p108-project-health-route-wired.test.js`, `v7-p108-project-health-route-wired-validation.test.js`; 4 lines, 2 files) after the w478 owner UI. No product source change. |
| **w485 read-only full-suite baseline** | `f4970391` (merged `c4ae0957`) at `c2a23416`: `npm test` exit 1 — 26 workspaces, **4563 tests · 4485 pass · 4 fail · 74 skipped** (4485+4+74=4563); 4 deterministic failures: R01 main-only branch guard + 3 stale w458 pre-w455 project-health probes; 0 load flakes; isolated retries reproduce; secret scan 1944 tracked files / 0 findings; no source/test edits. Its F2–F4 probes are addressed after by w474 (16/16) and the two stale no-UI assertions by `5085e4bf`; **no full-suite rerun at `5085e4bf`, so no green claim.** |
| **Retained at 5085e4bf** | w480 chain validation reconfirms strict R05 **fail**: 3/9 scenarios pass, 11/31 criteria passed, 20 missing, 6/9 blocked, 40 blocking blockers; w482 `1c4145d3` (merged `c2a23416`) refreshed evidence fingerprints (w417 8/8, w434 13/13, w436 6/6 = 27/27 green); w476/w477 confirmations (W460-R1, W454-F1) unchanged; w479 CP-331 (`4527/4450/4/73` at 63834e99) kept as historical snapshot. |
| **Active at assignment (not merged, no claim)** | w484 update signing gate · w488 R05 observedAt fix · w489 R02 account model design · w490 independent ledger audit · w491 Project Health UI independent audit · w493 CP-332/README checkpoint · w494 H08 help inventory refresh. |

## 2b. Post-snapshot w490 independent ledger accuracy audit — findings addressed

The w490 independent ledger accuracy audit merged at `3d82d077` **after** this ledger base
`5085e4bf`. It is not a matrix row at this snapshot (`3d82d077` is not an ancestor of
`baseCommit`), but its findings were about this ledger and are fixed in this refresh:

| ID | Finding | Fix in this refresh |
|---|---|---|
| **W490-F1** (Medium) | §7.1 R05 progression wrongly said `w417 (2/9)` and listed `duplicate_events, model_exhaustion, disk_pressure` as w436/w442 passes | Corrected to `w400 (0/9) → w417 (1/9: duplicate_events) → w436 → w442 (3/9: process_loss_during_write, network_interruption, disk_pressure)`; pinned by test (no `w417 (2/9)` remains). |
| **W490-F2** (Medium) | Ledger at its merge HEAD still listed w474/w480/w481/w485 as active/unmerged and omitted W480-F1/F2 | This refresh records w474 (16/16), w480 (9 tests; new Medium `W480-F1` OPEN + Low `W480-F2`), w481 (9 tests PASS, 0 findings — cites independent post-fix validation for `SW-395-F01`), w485 (4563/4485/4/74 baseline) and the refreshed active list (w484, w488, w489, w490, w491, w493, w494); matrix 52/10/8 with 70 rows. |
| **W490-F3** (Low) | §6 `V10-R02-F01` Markdown date said `86f37fc5` while JSON said `3dd1b201` | Markdown date aligned with JSON at `5085e4bf`; test checks MD and JSON agree and the old label is gone. |
| **W490-F4** (Low) | `W359-F1/F2/G1` lacked the no-separate-independent-post-fix-re-audit caveat (w366 `03832f5` modified the w359 validator's defect probes) | Caveat added to `remainingLimitation` and `verificationNote` in JSON and to the §6 Markdown register; pinned by test. |

w490's audit facts themselves (counts, commits, paths, gate facts) were read but no w490 evidence
file/commit is cited in a row or counted at this base (the audit commit postdates `5085e4bf`).
The lead confirmed base stays `5085e4bf`; **w484 update signing and w488 R05 observedAt fix are
not merged at base** and are recorded as pending active lanes.

## 3. Unchanged gates / caveats (verified current at 5085e4bf)

- **R05 strict faultLab: FAIL** — **3/9 scenarios pass, 11/31 criteria passed, 20 missing,
  6/9 scenarios blocked, 40 blocking blockers**; w471/w482 refreshed fingerprints and w480
  independently re-derived counts/digests (27/27 + 9 new tests; 33/33 fingerprints) — facts,
  counts and verdict unchanged; faultLab pure/unwired. **New Medium `W480-F1` OPEN** (w488 active),
  **Low `W480-F2` OPEN observation**. Not an R05 pass.
- **R02/C4 restore: blocked** with exactly **2** `account_manifest_missing` blockers;
  isolated-restore service not runtime-wired; **W350-R02-RESIDUAL OPEN**; six High w350 rows stay
  PARTIAL; w489 account consent/revocation model design lane active, not merged.
- **Help: RED** — 18 critical articles, **0/18 independent review**; coverage 27/27 screens ·
  80/80 actions; benchmark unreviewed (262 queries `reviewed=false`); w494 inventory refresh active.
- **0 real qualification days**; all windows are fixture arithmetic.
- **W378-G2 OPEN** — no update signature/notarization/provenance gate merged; w484 update-signing
  lane active, not merged. W378-G1 PARTIAL; G3/G4 OPEN.
- **W454-F1 / W460-R1 low findings remain FIXED_VERIFIED (independently confirmed)** by w477 / w476.
- **Default flags OFF** — boundary facade and w366 G1 integration approval stay opt-in; no flag was
  enabled for this evidence.
- **Unwired routes** — `pluginHealthRoute` and `projectGraphRoute` have **0 references in
  `app.js`**; Project Health route is wired **and now has the w478 owner UI** (merged `a644c450`).
- **SW-395-F01** stays FIXED_VERIFIED as flag-ON fail-closed only; **w481 independent validation
  PASS** (9 tests, 0 new findings); remote allow helper-level only; not P0-11 completion.
- **No GO.**
- w485 baseline: full suite 4563/4485/4/74 at c2a23416 (4 deterministic fixture failures); no
  full-suite rerun at 5085e4bf — recorded as-is, no gate promoted, **no green claim**.

## 4. Scope files (only these four)

| File | Change |
|---|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | Re-based metadata to `5085e4bf`; matrix 52/10/8 with 70 rows and the new Medium OPEN `W480-F1` row; new §5.4 (w481 PASS, w480 chain validation/W480-F1+W480-F2, w474 wired health 16/16, w478 owner UI, w485 baseline); headline/gate/limits/next-refresh updated; SW-395-F01 now cites independent w481; SW-447-F1/F2/F4 now cite w474/w478/5085e4bf; W378-G2 keeps w484 active; low table adds W480-F2; active-lane list updated (w484, w488, w489, w490, w491, w493, w494). |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | `baseCommit` `5085e4bf…`, `previousBaseCommit` `3dd1b201…`, branch `…-followup-4`, asOf `2026-12-23T10:45:00+04:00`, `refreshTaskId` `SW-492 / P0-12`; new `activeWorkstreams` (7 lanes); new row `W480-F1` (OPEN, medium, w480); w481/w474/w478 docs, tests and commits added to SW-395-F01 and SW-447 rows; notes/base prose re-pinned; matrix recomputed 52/10/8, total 70, medium 43, bySource +w480. |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | Snapshot pins: base `5085e4bf`, previous base `3dd1b201`, branch, as-of, `refreshTaskId` `SW-492 / P0-12`; counts 70 rows / 52/10/8 / medium 34/3/6; active workstreams; w481 validation anchors; w480 `W480-F1` new-row pins; w474/w478/w485 pins; SW-447 w491-pending pins; W480-F2 and §7.2 low pins. |
| `docs/implementation/workstreams/v7-high-findings-ledger-followup-4.md` | This record. |

No product source, migration, dependency, lockfile, route, UI, README, checkpoint or other test was edited.

## 5. Verification (this worktree)

```bash
node --test --test-reporter=spec apps/local-runtime/test/v10-high-findings-ledger.test.js
# 7 tests · 7 pass · 0 fail · 0 skipped · exit 0

npm run secret-scan
# secret scan passed: 1958 tracked text files, 0 findings (current tree only), exit 0
```

The focused ledger test validates exact schema/task/branch/as-of/base, unique rows, every evidence
path exists, every cited commit is an ancestor of `baseCommit`, FIXED_VERIFIED rows carry a fix
commit + fix doc + verification doc/test, OPEN rows carry no fix commit, matrix recomputation
matches the JSON and Markdown matrices, the register matches the JSON in order, named
open/partial High rows and caveats are pinned, the new W480-F1 row is pinned OPEN, and the
derivation does not use the clock.

## 6. Limits

- Docs/evidence verification only: no independent audit, product suite or Chromium run was re-run
  by this refresh beyond the ledger test and the secret scan. It trusts the merged handoffs/tests
  and records where only fix-commit regression tests exist.
- Adding `W480-F1` as a matrix row is a classification decision: it is a **Medium** finding from an
  independent validation workstream, matching the ledger's inclusion rule for post-snapshot
  High/Medium findings; `W480-F2` (Low) stays outside the matrix as an open observation.
- No existing row flips: w481 (SW-395-F01), w474/w478 (SW-447 rows) are added evidence for rows
  already FIXED_VERIFIED; w478's UI adds capability/evidence, not a new matrix row.
- Active lanes (w484, w488, w489, w490, w491, w493, w494) are recorded from the assignment only;
  no unmerged branch state is used as evidence and no claim is made from them. In particular, the
  Project Health UI has w478 VM + live Chromium tests but **no independent UI audit yet (w491
  pending)**.
- `SW-395-F01` closure remains flag-ON fail-closed only (remote allow helper-level only, no
  production host-metadata map, no real-runtime remote allow); not P0-11 completion and no flag is
  enabled.
- w485 baseline has **no full-suite rerun at 5085e4bf**; its 4 failures were measured at c2a23416
  and the stale probes were addressed afterwards — no green claim.
- R05 / R02 / Help / qualification remain blocked as recorded; no gate was promoted and no GO is
  claimed.
- No merge, rebase or push was performed; the lead is the integrator.
