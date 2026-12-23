# V7.1 P0-12 / R05 — SW-511 ledger-validation pin refresh at main 52e37dae (SW-510 ledger follow-up 6, base 87cc1ced)

> **Status:** FIXTURE_TESTED / VALIDATION_ONLY PIN REFRESH — ledger validation **10/10**, ledger consistency **7/7**; ledger is **70 rows · 53 FIXED_VERIFIED / 12 PARTIAL / 5 OPEN** at base `87cc1ced` (High 16/8/1, Medium 35/4/4, Low 2/0/0); **no matrix row flips**; one active lane (`w509`); 3 of 11 input pins re-pinned, 8 unchanged; **no ledger or product-source edit**.
> **Task:** SW-511 / P0-12 / R05 · **Branch:** `swarm/v7-ledger-validation-pins-last` · **Base:** `52e37dae823c647cb7bd77d50709d07cf74f7752`
> **Worktree:** `.worktrees/worker-511-ledger-pins-last` · **Timeline:** tree `tree-5b69afa374319480`, task SW-511/P0-12/R05
> **As of:** 2026-12-23T12:00:00+04:00 (Asia/Dubai) · Node v24.15.0 · darwin arm64

## 1. Scope

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` | Updated for the SW-510 ledger snapshot (base `87cc1ced`): same matrix 70 rows / 53/12/5 (High 16/8/1, Medium 35/4/4, Low 2/0/0); **no matrix row flips** since `88631d50`; single active lane `w509`; low-only W477-O1/O2, W469-O1, W491-O1, SW-500-F1 fixed; W491-O2 Info and SW-487-F1/F2 OPEN. Snapshot facts: **117** JSON tokens / **167** Markdown commit tokens / **164** distinct cited commits / **814** path references / **215** distinct paths / **71** verification test files / **8** caveated rows; four documented digest prefixes. Negative controls preserved and extended (NC-1d, NC-1e). |
| `reports/evidence/v7-high-findings-ledger-accuracy-audit-2026-12-23.json` | 3 of 11 `inputs` byte/SHA pins re-pinned (ledger MD/JSON, ledger consistency test); `newFilesSha256` refreshed for the edited new files plus the new handoff doc; `inputPinRefreshW511` provenance block + one limits line added. Historical SW-490 snapshot fields and the `inputPinRefreshW498`/`inputPinRefreshW505` blocks kept. |
| `docs/implementation/workstreams/v7-high-findings-ledger-accuracy-audit.md` | §12 addendum recording the SW-510 snapshot and the SW-511 pin refresh. |
| `docs/implementation/workstreams/v7-ledger-validation-pins-last.md` | **NEW** — this record. |

No edit to the ledger MD/JSON, the ledger consistency test, the w417/w436/w480 evidence JSONs, or any product source/migration/route/UI. The branch is based on main `52e37dae` (the merge of SW-510 ledger follow-up 6); no merge, no rebase, no push.

## 2. What was stale, and the re-pinned inputs

The SW-490 audit recorded byte/SHA-256 `inputs` pins at its snapshot; SW-498 re-pinned six at ledger base `5085e4bf`; SW-505 re-pinned three at base `88631d50`. SW-510 follow-up 6 (`ed8821be`, merged `52e37dae`) then refreshed the ledger MD/JSON and the ledger consistency test to base `87cc1ced`. That changed **three** of the eleven recorded inputs; **eight** are unchanged and still match.

| Input | Before bytes | After bytes | After SHA-256 |
|---|---:|---:|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | 108060 | 126801 | `12f6fcdf1b1a29ecc223f38e94aec7c04f0ad6cde1887d2c46e16238ae1b4931` |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | 167086 | 172712 | `79bda38529d2c10befa23bca245b608433fb34c6eac4aff837c93b4a4454d60c` |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | 36984 | 38189 | `a2eed456b2d573e376f1089822d4f309af90fd3b797158a9def9fe6676f60b2c` |

- The other **8** inputs (w417, w436, w480, r02, help, w481, w474, w485) are unchanged and still match.
- **w434 has no pin in this audit.** `v10-r05-watchdog-quota-validation-2026-12-23.json` is refreshed through the w480 fingerprint chain (w488/w496), not through the ledger audit's `inputs`.
- The SW-490 audit's historical snapshot fields (`counts` 69 rows, `ledgerBaseCommit` `3dd1b201`, `baseCommit` `15c40a36`, its four `findings`) are intentionally preserved; the earlier `inputPinRefreshW498` and `inputPinRefreshW505` blocks are retained verbatim.
- `newFilesSha256` was refreshed for the validation test, the audit doc and the new handoff doc; the audit JSON itself is not in that map.

## 3. Ledger snapshot now validated (SW-510 follow-up 6, base 87cc1ced)

- **70 rows · 53 FIXED_VERIFIED / 12 PARTIAL / 5 OPEN · 0 STALE_EVIDENCE / 0 UNQUALIFIED**; High 16/8/1 · Medium 35/4/4 · Low 2/0/0; by-source unchanged. No row added or removed, **no status flips since `88631d50`**.
- **Delta read from git:** the ledger JSON at `87cc1ced` has `baseCommit` `88631d50` and the same 53/12/5 matrix; the ledger JSON at `88631d50` has `baseCommit` `5085e4bf` and 52/10/8 with the three historical flips (`W378-G2` High OPEN → PARTIAL, `W378-G3` Medium OPEN → PARTIAL, `W480-F1` Medium → FIXED_VERIFIED). The test asserts both: no flip current, the same three flips re-derivable from `5085e4bf`.
- **Active lane at 87cc1ced (not merged there):** only `w509` — independent validation of the w504 Project Health UI W491-O1 status-consistency fix. The six lanes active at `88631d50` (`w491`, `w495`, `w498`, `w499`, `w500`, `w501`) are merged; their merge commits (w491 `2eebef43`, w495 `3f7461c2`, w498 `d419931a`, w499 `bccf034e`, w500 `725cb77c`, w501 `428696fa`) are asserted ancestors of `87cc1ced`.
- **Low-only changes recorded at 87cc1ced (not matrix rows):** W477-O1, W477-O2, W469-O1 FIXED_VERIFIED (w499; independently confirmed by w503 PASS); W491-O1 fixed by w504 (w509 independent validation pending; the browser still does not recompute the digest); SW-500-F1 fixed by w507; W491-O2 Info and SW-487-F1/F2 stay OPEN.
- **117** distinct 40-hex JSON tokens and **167** distinct Markdown commit tokens resolve to **164** distinct commits; all are ancestors of HEAD and all are ancestors of base `87cc1ced`. The only non-commit hex tokens are the four documented digest prefixes `4c07f7c6…` (w417 report), `4c8b64e0…` (plan), `6ca115a9…` (w504 v3-client sha256) and `e3c25ebe…` (w500 inventory doc).
- **814** path references across 70 rows (**215** distinct files); **71** distinct verification test files across the 53 FIXED_VERIFIED rows; **8** rows carry the honest no-independent caveat: `SW-382-F1`, `SW-396-F2`, `SW-396-F3`, `W359-F1`, `W359-F2`, `W359-G1`, `W376-F1`, `W414-F1` (unchanged set).
- **W490-F1..F4 stay fixed:** R05 progression `w417 (1/9: duplicate_events)` → `w436` → `w442 (3/9: process_loss_during_write, network_interruption, disk_pressure)`; w481 independent PASS (9/9, 0 new findings) cited for `SW-395-F01`; `V10-R02-F01` Markdown/JSON agree at `At 87cc1ced`; W359 caveat present in `verificationNote` and `remainingLimitation`; `W378-G2/G3` now cite the merged w495 independent validation **PASS** (8 tests; 0 new findings; direct engine still ungated).
- **Gate facts unchanged:** R05 strict faultLab fail — **3/9 scenarios pass, 11/31 criteria passed, 20 missing, 6/9 blocked, 40 blockers**; R02 blocked on **2** `account_manifest_missing` blockers; Help **RED** (18 critical pending review, 0/18; 27/27 screens, 80/80 actions; 262-query benchmark unreviewed); **no GO**.

## 4. Verification

| Check | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` | **tests 10 · pass 10 · fail 0 · skipped 0** |
| `node --test apps/local-runtime/test/v10-high-findings-ledger.test.js` | **tests 7 · pass 7 · fail 0 · skipped 0** |
| `node scripts/secret-scan.mjs` | **passed — 0 findings** |

## 5. Negative controls preserved and extended

NC-1 flips `W378-G2` PARTIAL → FIXED_VERIFIED and the recomputed matrix differs from 70/53/12/5; NC-1b reverts `W480-F1` FIXED_VERIFIED → OPEN and NC-1c reverts `W378-G3` PARTIAL → OPEN (all break the counts); **NC-1d** proves the SW-510 no-flip delta is load-bearing (the previous-snapshot status map read from git equals the current one; one status mutation makes the delta non-empty); **NC-1e** checks the previous snapshot's six active lanes are not the single `w509` lane at 87cc1ced; NC-2 checks the post-base SW-510 commits (`ed8821be`, `52e37dae`) are in HEAD but NOT in base `87cc1ced` (ancestry detection); NC-3 a fake hash is not a commit; NC-4 removes `fixCommits` from `W376-F1` and is flagged; NC-4b removes `verificationDocs` from `W480-F1` and is flagged; NC-5 a nonexistent evidence path is rejected; NC-6 the w417 source counts (1, not 2) expose a contradiction; NC-7 recomputes all 11 recorded input byte/SHA-256 pins (and asserts the count is 11). No assertion was dropped or weakened.

## 6. Limits and residual observation

- Validation-only: it re-derives counts, the no-flip delta, ancestry, paths, artifact contract and gate facts from the merged ledger and source evidence; it does not re-run the fixes, browser suites or the full workspace suite, and it does not turn any status into production-verified.
- **No ledger edit by w511.** The 87cc1ced ledger refresh was made by SW-510 (`ed8821be`, merged `52e37dae`); this worker only updated the ledger-validation test, the audit evidence JSON pins/provenance and docs. No claim is made for the one active lane at base (`w509`).
- **Residual observation (Low, ledger content — not edited, out of scope):** the refreshed ledger's §5.4 w490 note still says the w490 audit is "an ancestor of this base `88631d50`" and "not ... evidence ... at `88631d50`". That is the historical base, but the phrase "this base" now reads stale at `87cc1ced` (the current base is stated in the header, and w490 is an ancestor of it). It changes no count, status, path or gate fact. The validation test no longer asserts that stale "this base 88631d50" sentence; instead it asserts the `**Previous snapshot:** 88631d50 … (70 rows; SW-502; 53/12/5)` header and w490's historical-audit wording. Left for the lead/ledger owner.
- Pins are exact only for main `52e37dae` plus this validation-only commit. Any later ledger or evidence edit needs another pin refresh.
- R05/R02/Help remain blocked and there is **no GO**, no R05 pass, no R02 qualification and no real qualification day.
- One host (darwin arm64), Node v24.15.0. Lead is the integrator; no push.
