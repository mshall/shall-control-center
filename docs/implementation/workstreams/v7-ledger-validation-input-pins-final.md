# V7.1 P0-12 / R05 — SW-530 ledger-validation input-pin refresh at main 62ab8cdc

> **Status:** FIXTURE_TESTED / VALIDATION_ONLY PIN REFRESH — ledger validation **10/10**, ledger consistency **7/7**; ledger unchanged at **70 rows · 53 FIXED_VERIFIED / 12 PARTIAL / 5 OPEN** at base `87cc1ced` (High 16/8/1, Medium 35/4/4, Low 2/0/0); **no matrix row flips**; one active lane (`w509`); 3 of the 11 recorded audit input pins re-pinned (w417/w436/w480 evidence JSONs), 8 unchanged; **no ledger or product-source edit**.
> **Task:** SW-530 / P0-12 / R05 · **Branch:** `swarm/v7-ledger-validation-input-pins-final` · **Base:** `62ab8cdc2555970f8b0b5b5333c439b0ef75daf0`
> **Worktree:** `.worktrees/worker-530-ledger-pins` · **Timeline:** tree `tree-5b69afa374319480`, task SW-530/P0-12/R05
> **As of:** 2026-12-23T12:45:00+04:00 (Asia/Dubai) · Node v24.15.0 · darwin arm64

## 1. Scope

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` | SW-530 header; ledger snapshot assertions unchanged (70 rows, 53/12/5 at `87cc1ced`, High 16/8/1, Medium 35/4/4, Low 2/0/0, no matrix flips, active lane `w509`, 117/167/164 commit tokens, four digest prefixes, 814 path references / 215 distinct paths, 71 verification test files, 8 caveated rows). Negative controls preserved and extended (NC-7a..NC-7d). |
| `reports/evidence/v7-high-findings-ledger-accuracy-audit-2026-12-23.json` | 3 of 11 `inputs` byte/SHA-256 pins re-pinned (w417, w436, w480 evidence JSONs); `inputPinRefreshW530` provenance block (including the w434 chain note) and one `limits` line added; `newFilesSha256` refreshed for the edited validation test, the audit doc and the new handoff doc; the w511 handoff entry is retained and still matches. Historical SW-490 snapshot fields and the `inputPinRefreshW498`/`W505`/`W511` blocks kept. |
| `docs/implementation/workstreams/v7-high-findings-ledger-accuracy-audit.md` | §13 addendum recording the SW-520/SW-529 evidence refresh and the SW-530 pin refresh. |
| `docs/implementation/workstreams/v7-ledger-validation-input-pins-final.md` | **NEW** — this record. |

No edit to the ledger MD/JSON, the ledger consistency test, the w417/w434/w436/w480 evidence JSONs, or any product source/migration/route/UI. The branch is based on main `62ab8cdc` (the merge of SW-529); no merge, no rebase, no push.

## 2. What was stale, and what was re-pinned

SW-511 pinned the 11 audit `inputs` to the files at main `52e37dae` (ledger base `87cc1ced`). After that, SW-520 (`66046b18`, merged `e43b93f4`) and SW-529 (`52d633ea`, merged `62ab8cdc`) refreshed the R05 evidence files (w417/w434/w436/w480 evidence JSONs, their tests and docs) after the SW-513/SW-521 `app.js` changes. The ledger MD/JSON and the ledger consistency test did not change. **Three** of the eleven audit inputs changed bytes/SHA-256 — the w417, w436 and w480 evidence JSONs — and **eight** are unchanged and still match.

| Input | Audit pin before | After (current actual) | After SHA-256 |
|---|---:|---:|---|
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` (w417) | 57824 | 62230 | `079db5542a030831a063546d963941c404b237e227a9a9a29b9e21e472447a1a` |
| `reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json` (w436) | 50826 | 56115 | `7def04c478c1f7e9ae3505cda5c6b09893f8f19bded126f66f27fe3ab843fd7a` |
| `reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json` (w480) | 40918 | 52388 | `38eb992a95f025994e4beae19ef2a191c7b13ad52f3c6cb1a64a025d00cf2042` |

Before-detail (recorded in `changedInputs[].before`): w417 `57824 / e587a5437246296519fd3fe11d5217d37b227be04b86ad6275facf6441aecc0b`, w436 `50826 / c252dd4349c8f9276fa15c25b7f3e1c9d13686f1f28c26e8fc0ffb562e9b6b71`, w480 `40918 / 3045a28a1441087f91e614ac8337539bdfd7bc74cd9651b0aacbc67c3a513661`.

- The other **8** inputs (ledger MD, ledger JSON, ledger consistency test, r02, help, w481, w474, w485) are unchanged and still match their recorded pins.
- **w434 has no pin in this audit.** `reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json` is refreshed through the w480 fingerprint chain (`fingerprintRefreshW520` / `fingerprintRefreshW529`), not through the ledger audit's `inputs`. The validation test cross-checks the w434 and w480 fingerprints for the refreshed w417 evidence JSON (and the w480 fingerprint for w436) against the audit pins — all agree.
- Intermediate evidence pin transitions (history only; verified from the refreshed evidence blocks): w417 `57824 → 60029 → 62230`, w436 `50826 → 53470 → 56115`, w480 evidence JSON `40918 → 46655 → 52388`. The audit's recorded `before` equals the SW-511 pin, and `after` equals the current file.

## 3. Ledger snapshot re-validated (unchanged, SW-510 follow-up 6 at base 87cc1ced)

- **70 rows · 53 FIXED_VERIFIED / 12 PARTIAL / 5 OPEN · 0 STALE_EVIDENCE / 0 UNQUALIFIED**; High 16/8/1 · Medium 35/4/4 · Low 2/0/0; by-source unchanged. No row added or removed, **no status flips since `88631d50`**; the three historical flips from `5085e4bf` (`W378-G2`, `W378-G3`, `W480-F1`) are still re-derivable from git.
- **Active lane at 87cc1ced:** only `w509` (not merged at base). The six lanes active at `88631d50` (`w491`, `w495`, `w498`, `w499`, `w500`, `w501`) merged and their merge commits are asserted ancestors of `87cc1ced`.
- **Snapshot facts:** 117 distinct 40-hex JSON tokens and 167 distinct Markdown commit tokens resolve to 164 distinct commits; all are ancestors of HEAD and of base `87cc1ced`. The only non-commit hex tokens are the four documented digest prefixes `4c07f7c6…`, `4c8b64e0…`, `6ca115a9…`, `e3c25ebe…`. 814 path references across 70 rows (215 distinct files); 71 distinct verification test files across the 53 FIXED_VERIFIED rows; 8 caveated rows (`SW-382-F1`, `SW-396-F2`, `SW-396-F3`, `W359-F1`, `W359-F2`, `W359-G1`, `W376-F1`, `W414-F1`).
- **W490-F1..F4 stay fixed:** R05 progression `w417 (1/9: duplicate_events)` → `w436` → `w442 (3/9: process_loss_during_write, network_interruption, disk_pressure)`; w481 independent PASS (9/9, 0 new findings) cited for `SW-395-F01`; `V10-R02-F01` Markdown/JSON agree at `At 87cc1ced`; W359 caveat present in `verificationNote` and `remainingLimitation`.
- **Gate facts unchanged:** R05 strict faultLab **fail** — 3/9 scenarios pass, 11/31 criteria passed, 20 missing, 6/9 blocked, 40 blockers; R02 blocked on **2** `account_manifest_missing` blockers; Help **RED** (18 critical pending review, 0/18; 27/27 screens, 80/80 actions; 262-query benchmark unreviewed); **no GO**. R05 remains BLOCKED; not a pass or qualification.
- SW-520/SW-529 did not change any fixture fact, mapping, `observedAt`, plan/report digest, count or verdict (w417 report digest `4c07f7c6…`, plan digest `4c8b64e0…`; w417 1/9 scenarios, 8/31 criteria, 23 missing, 46 blockers; w436 3/9, 11/31, 20 missing, 40 blockers; w434 13/13; 48 current fingerprints recompute; 36/36 scoped R05 evidence tests).

## 4. Verification

| Check | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` | **tests 10 · pass 10 · fail 0 · skipped 0** |
| `node --test apps/local-runtime/test/v10-high-findings-ledger.test.js` | **tests 7 · pass 7 · fail 0 · skipped 0** |
| `node scripts/secret-scan.mjs` | **passed — 0 findings (2035 tracked text files)** |

## 5. Negative controls preserved and extended

NC-1 flips `W378-G2` PARTIAL → FIXED_VERIFIED; NC-1b reverts `W480-F1` FIXED_VERIFIED → OPEN and NC-1c reverts `W378-G3` PARTIAL → OPEN (all break 53/12/5); NC-1d proves the SW-510 no-flip delta is load-bearing; NC-1e checks the previous snapshot's six active lanes are not the single `w509` lane; NC-2 checks the post-base SW-510 commits (`ed8821be`, `52e37dae`) are in HEAD but NOT in base `87cc1ced`; NC-3 a fake hash is not a commit; NC-4 removes `fixCommits` from `W376-F1`; NC-4b removes `verificationDocs` from `W480-F1`; NC-5 a nonexistent evidence path is rejected; NC-6 the w417 source counts (1, not 2) expose a contradiction; NC-7 recomputes all 11 recorded input pins. Added: **NC-7a** verifies the SW-530 block's three before/after pins (before = the SW-511 audit pin, after = the current input pin; bytes and SHA changed) and `unchangedInputCount: 8`; **NC-7b** cross-checks the w480 chain and w434 watchdog fingerprints for the refreshed w417/w436 JSONs against the audit pins; **NC-7c** mutates one pin digest and confirms it no longer matches; **NC-7d** recomputes every `newFilesSha256` entry. No assertion was dropped or weakened.

## 6. Limits and residual observations

- Validation-only: re-derives counts, the no-flip delta, ancestry, paths, artifact contract and gate facts from the merged ledger and source evidence; it does not re-run the fixes, R05 fault fixtures, browser suites or the full workspace suite, and it does not turn any status into production-verified.
- **No ledger edit by w530.** The 87cc1ced ledger snapshot was last refreshed by SW-510 (`ed8821be`, merged `52e37dae`); this worker only updated the ledger-validation test, the audit evidence JSON pins/provenance, the audit doc addendum and this handoff doc. No claim is made for the one active lane at base (`w509`).
- **w434 is not an audit input** and still has no ledger-audit pin; it is covered only through the w480 chain / w434 own fingerprints, which the test cross-checks for the refreshed w417 JSON.
- **Out of scope, not regenerated:** `reports/evidence/v10-r01-real-source-manifest-2026-12-23.json`. Its test has a main-branch guard (fails on a topic branch by design), and its recorded source hashes for the edited validation test, audit doc and new handoff doc will be stale until the lead's checkpoint refresh. No source manifest was edited here.
- The low residual ledger observation recorded by w511 (§5.4 w490 note says "an ancestor of this base `88631d50`") is unchanged because the ledger is unchanged and out of scope; it affects no count, status, path or gate fact.
- Pins are exact only for main `62ab8cdc` plus this validation-only commit. Any later ledger or evidence edit needs another pin refresh.
- R05 remains BLOCKED (w417 fail 1/9, 8/31, 23 missing, 46 blockers; w436 fail 3/9, 11/31, 20 missing, 40 blockers), R02 is blocked, Help is RED and there is **no GO**, no R05 pass, no R02 qualification and no real qualification day.
- One host (darwin arm64), Node v24.15.0. Lead is the integrator; no push, no merge.
