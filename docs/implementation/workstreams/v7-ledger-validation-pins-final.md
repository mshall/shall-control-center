# V7.1 P0-12 / R05 — SW-505 ledger-validation pin refresh at main 063a40b6 (SW-502 ledger follow-up 5, base 88631d50)

> **Status:** FIXTURE_TESTED / VALIDATION_ONLY PIN REFRESH — ledger validation **10/10**, ledger consistency **7/7**; ledger is **70 rows · 53 FIXED_VERIFIED / 12 PARTIAL / 5 OPEN** at base `88631d50` (High 16/8/1, Medium 35/4/4, Low 2/0/0); flips **W378-G2/G3 OPEN → PARTIAL** and **W480-F1 OPEN → FIXED_VERIFIED**; 3 of 11 input pins re-pinned, 8 unchanged; **no ledger or product-source edit**.
> **Task:** SW-505 / P0-12 / R05 · **Branch:** `swarm/v7-ledger-validation-pins-final` · **Base:** `063a40b69dad523aa7dcd835ea7eefeff3fb74aa`
> **Worktree:** `.worktrees/worker-505-ledger-pins-final` · **Timeline:** tree `tree-5b69afa374319480`, task SW-505/P0-12/R05
> **As of:** 2026-12-23T11:05:00+04:00 (Asia/Dubai) · Node v24.15.0 · darwin arm64

## 1. Scope

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` | Updated for the SW-502 ledger snapshot (base `88631d50`): 70 rows / 53/12/5, High 16/8/1, Medium 35/4/4, Low 2/0/0; flips W378-G2 and W378-G3 OPEN → PARTIAL, W480-F1 OPEN → FIXED_VERIFIED; six active lanes at 88631d50; 106 JSON tokens / 141 Markdown commit tokens / 139 distinct cited commits / 793 path references / 206 distinct paths / 69 verification test files / 8 caveated rows. Negative controls preserved and extended. |
| `reports/evidence/v7-high-findings-ledger-accuracy-audit-2026-12-23.json` | 3 of 11 `inputs` byte/SHA pins re-pinned (ledger MD/JSON, ledger consistency test); `newFilesSha256` refreshed for the two edited new files; `inputPinRefreshW505` provenance block + one limits line added. Historical SW-490 snapshot fields and the `inputPinRefreshW498` block kept. |
| `docs/implementation/workstreams/v7-high-findings-ledger-accuracy-audit.md` | §11 addendum recording the SW-502 snapshot and the SW-505 pin refresh. |
| `docs/implementation/workstreams/v7-ledger-validation-pins-final.md` | **NEW** — this record. |

No edit to the ledger MD/JSON, the ledger consistency test, the w417/w436/w480 evidence JSONs, or any product source/migration/route/UI. The branch is based on main `063a40b6` (the merge of SW-502 ledger follow-up 5 and the SW-498 pin refresh); no merge, no rebase, no push.

## 2. What was stale, and the re-pinned inputs

The SW-490 audit recorded byte/SHA-256 `inputs` pins at its snapshot; SW-498 re-pinned six of them at ledger base `5085e4bf`. SW-502 follow-up 5 (`7eb61796`, merged `063a40b6`) then refreshed the ledger MD/JSON and the ledger consistency test to base `88631d50` (70 rows 53/12/5). That changed **three** of the eleven recorded inputs; **eight** are unchanged and still match.

| Input | Before bytes | After bytes | After SHA-256 |
|---|---:|---:|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | 90554 | 108060 | `7abdb85b4b63c2ec9c424bd35f035e699ec8529ab51cfe54b3044a600a39a6b7` |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | 159506 | 167086 | `f9d9d3c59d93d8c7ba0ee46c5e4377c63685855019ec5ce1d569ec7585b2591c` |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | 33580 | 36984 | `7c262c5f0d3e25206010a6600befd08835011c43af824cf5c3b186495b33b8c6` |

- The other **8** inputs (w417, w436, w480, r02, help, w481, w474, w485) are unchanged and still match.
- **w434 has no pin in this audit.** `v10-r05-watchdog-quota-validation-2026-12-23.json` is refreshed through the w480 fingerprint chain (w488/w496), not through the ledger audit's `inputs`.
- The SW-490 audit's historical snapshot fields (`counts` 69 rows, `ledgerBaseCommit` `3dd1b201`, `baseCommit` `15c40a36`, its four `findings`) are intentionally preserved; the earlier `inputPinRefreshW498` block is retained verbatim.
- `newFilesSha256` was refreshed for the validation test and the audit doc (the two edited new files); the audit JSON itself is not in that map.

## 3. Ledger snapshot now validated (SW-502 follow-up 5, base 88631d50)

- **70 rows · 53 FIXED_VERIFIED / 12 PARTIAL / 5 OPEN · 0 STALE_EVIDENCE / 0 UNQUALIFIED**; High 16/8/1 · Medium 35/4/4 · Low 2/0/0; by-source unchanged. No row added or removed.
- **Three flips from the previous ledger base `5085e4bf` (52/10/8), read from git:** `W378-G2` High OPEN → **PARTIAL** and `W378-G3` Medium OPEN → **PARTIAL** (w484 `26f86857`, merged `a823ff34` — the owner content-update signing gate only; CLI/direct engine ungated; w495 independent validation pending); `W480-F1` Medium OPEN → **FIXED_VERIFIED** (w488 `215ba596`, merged `bec43408`, plus w496 `c265693f`, merged `1ce9bd79`). `W378-G4` stays OPEN; `W480-F2` is a Low note, not a matrix row.
- **Active lanes at 88631d50 (not merged there):** `w491`, `w495`, `w498`, `w499`, `w500`, `w501`. The previous seven at `5085e4bf` (`w484`, `w488`, `w489`, `w490`, `w491`, `w493`, `w494`) are no longer listed as active/unmerged, except `w491` which is still active.
- **106** distinct 40-hex JSON tokens and **141** distinct Markdown commit tokens resolve to **139** distinct commits; all are ancestors of HEAD and all are ancestors of base `88631d50` (the earlier post-snapshot w490 exception `3d82d077` is now inside the base). The only non-commit hex tokens are the documented digest prefixes `4c07f7c6…` (w417 report) and `4c8b64e0…` (plan).
- **793** path references across 70 rows (**206** distinct files); **69** distinct verification test files across the 53 FIXED_VERIFIED rows; **8** rows carry the honest no-independent caveat: `SW-382-F1`, `SW-396-F2`, `SW-396-F3`, `W359-F1`, `W359-F2`, `W359-G1`, `W376-F1`, `W414-F1` (unchanged set).
- **W490-F1..F4 stay fixed:** R05 progression `w417 (1/9: duplicate_events)` → `w436` → `w442 (3/9: process_loss_during_write, network_interruption, disk_pressure)`; w481 independent PASS (9/9, 0 new findings) cited for `SW-395-F01`; `V10-R02-F01` Markdown/JSON agree at `At 88631d50`; W359 caveat present in `verificationNote` and `remainingLimitation`.
- **Gate facts unchanged:** R05 strict faultLab fail — **3/9 scenarios pass, 11/31 criteria passed, 20 missing, 6/9 blocked, 40 blockers**; R02 blocked on **2** `account_manifest_missing` blockers; Help **RED** (18 critical pending review, 0/18; 27/27 screens, 80/80 actions; 262-query benchmark unreviewed); **no GO**.

## 4. Verification

| Check | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` | **tests 10 · pass 10 · fail 0 · skipped 0** |
| `node --test apps/local-runtime/test/v10-high-findings-ledger.test.js` | **tests 7 · pass 7 · fail 0 · skipped 0** |
| `node scripts/secret-scan.mjs` | **passed — 0 findings** |

## 5. Negative controls preserved and extended

NC-1 flips `W378-G2` PARTIAL → FIXED_VERIFIED and the recomputed matrix differs from 70/53/12/5; NC-1b reverts `W480-F1` FIXED_VERIFIED → OPEN and NC-1c reverts `W378-G3` PARTIAL → OPEN (both break the counts); NC-2 checks the post-base SW-502 commits (`7eb61796`, `063a40b6`) are in HEAD but NOT in base `88631d50` (ancestry detection); NC-3 a fake hash is not a commit; NC-4 removes `fixCommits` from `W376-F1` and is flagged; NC-4b removes `verificationDocs` from the newly FIXED_VERIFIED `W480-F1` and is flagged; NC-5 a nonexistent evidence path is rejected; NC-6 the w417 source counts (1, not 2) expose a contradiction; NC-7 recomputes all 11 recorded input byte/SHA-256 pins (and asserts the count is 11). No assertion was dropped or weakened.

## 6. Limits

- Validation-only: it re-derives counts, flips, ancestry, paths, artifact contract and gate facts from the merged ledger and source evidence; it does not re-run the fixes, browser suites or the full workspace suite, and it does not turn any status into production-verified.
- **No ledger edit by w505.** The 88631d50 ledger refresh was made by SW-502 (`7eb61796`, merged `063a40b6`); this worker only updated the ledger-validation test, the audit evidence JSON pins/provenance and docs. No claim is made for the six active lanes at base (`w491`, `w495`, `w498`, `w499`, `w500`, `w501`).
- Pins are exact only for main `063a40b6` plus this validation-only commit. Any later ledger or evidence edit needs another pin refresh.
- R05/R02/Help remain blocked and there is **no GO**, no R05 pass, no R02 qualification and no real qualification day.
- One host (darwin arm64), Node v24.15.0. Lead is the integrator; no push.
