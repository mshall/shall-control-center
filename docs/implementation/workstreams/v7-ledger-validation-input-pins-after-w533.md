# V7.1 P0-12 / R05 — SW-535 ledger-validation input-pin refresh after SW-533 (main 1d33c7cd)

> **Status:** FIXTURE_TESTED / VALIDATION_ONLY PIN REFRESH — ledger validation **10/10**, ledger consistency **7/7**; ledger unchanged at **70 rows · 53 FIXED_VERIFIED / 12 PARTIAL / 5 OPEN** at base `87cc1ced` (High 16/8/1, Medium 35/4/4, Low 2/0/0); **no matrix row flips**; one active lane (`w509`); 3 of the 11 recorded audit input pins re-pinned (w417/w436/w480 evidence JSONs), 8 unchanged; **no ledger or product-source edit**.
> **Task:** SW-535 / P0-12 / R05 · **Branch:** `swarm/v7-ledger-validation-input-pins-after-w533` · **Base:** `1d33c7cd209e5339a2e550349c51ce30e2e38282`
> **Worktree:** `.worktrees/worker-535-ledger-pins` · **Timeline:** tree `tree-5b69afa374319480`, task SW-535/P0-12/R05
> **As of:** 2026-12-23T13:03:00+04:00 (Asia/Dubai) · Node v24.15.0 · darwin arm64

## 1. Scope

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` | SW-535 header; ledger snapshot assertions unchanged (70 rows, 53/12/5 at `87cc1ced`, High 16/8/1, Medium 35/4/4, Low 2/0/0, no matrix flips, active lane `w509`, 117/167/164 commit tokens, four digest prefixes, 814 path references / 215 distinct paths, 71 verification test files, 8 caveated rows). **NC-7a** now checks the SW-535 block (before = the SW-530 after pin) and keeps the SW-530 block as provenance continuity; NC-7..NC-7d otherwise unchanged. |
| `reports/evidence/v7-high-findings-ledger-accuracy-audit-2026-12-23.json` | 3 of 11 `inputs` byte/SHA-256 pins re-pinned (w417, w436, w480 evidence JSONs); `inputPinRefreshW535` provenance block (including the w434 chain note) and one `limits` line added; `newFilesSha256` refreshed for the edited validation test, the audit doc and the new handoff doc; the w530 handoff entry is retained and still matches. Historical SW-490 snapshot fields and the `inputPinRefreshW498`/`W505`/`W511`/`W530` blocks kept. |
| `docs/implementation/workstreams/v7-high-findings-ledger-accuracy-audit.md` | §14 addendum recording the SW-531/SW-533 evidence refresh and the SW-535 pin refresh. |
| `docs/implementation/workstreams/v7-ledger-validation-input-pins-after-w533.md` | **NEW** — this record. |

No edit to the ledger MD/JSON, the ledger consistency test, the w417/w434/w436/w480 evidence JSONs, or any product source/migration/route/UI. The branch is based on main `1d33c7cd` (the merge of SW-533); no merge, no rebase, no push.

## 2. What was stale, and what was re-pinned

SW-530 pinned the 11 audit `inputs` to the files at main `62ab8cdc` (ledger base `87cc1ced`). After that, SW-531 (`8556bcb6`, merged `8f6fa92b`) wired the project graph owner GET route and changed `apps/local-runtime/src/app.js` from **999517** to **999858** bytes (`3028c997245d65f1d12295c55d11f5d68ce2bf3a989655c34adf7ffd8f2e067d`). SW-533 (`0742e8df`, merged `1d33c7cd`) then refreshed the R05 evidence files (w417/w434/w436/w480 evidence JSONs, their tests and docs, plus the `fingerprintRefreshW533` chain blocks). The ledger MD/JSON and the ledger consistency test did not change. **Three** of the eleven audit inputs changed bytes/SHA-256 again — the w417, w436 and w480 evidence JSONs — and **eight** are unchanged and still match the SW-530 pins.

| Input | Audit pin before | After (current actual) | After SHA-256 |
|---|---:|---:|---|
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` (w417) | 62230 | 64441 | `ca61669b667d77d016495ca559f6ecde89cb0f4b4710f49e827f3090f7d00a63` |
| `reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json` (w436) | 56115 | 58777 | `15de8ac78f96eb34ad72d22e7461fdcb3ddcfc09d12f72a1bddbe035587fe82f` |
| `reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json` (w480) | 52388 | 58133 | `6028d527bbae3d342db651db77038af1489fec15caa7e3bb84a9990416104909` |

Before-detail (recorded in `changedInputs[].before`): w417 `62230 / 079db5542a030831a063546d963941c404b237e227a9a9a29b9e21e472447a1a`, w436 `56115 / 7def04c478c1f7e9ae3505cda5c6b09893f8f19bded126f66f27fe3ab843fd7a`, w480 `52388 / 38eb992a95f025994e4beae19ef2a191c7b13ad52f3c6cb1a64a025d00cf2042`.

- The other **8** inputs (ledger MD, ledger JSON, ledger consistency test, r02, help, w481, w474, w485) are unchanged and still match their recorded pins.
- **w434 has no pin in this audit.** `reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json` is refreshed through the w480 fingerprint chain (`fingerprintRefreshW533`), not through the ledger audit's `inputs`. The validation test cross-checks the w434 and w480 fingerprints for the refreshed w417 evidence JSON (and the w480 fingerprint for w436) against the audit pins — all agree.

## 3. Ledger snapshot re-validated (unchanged, SW-510 follow-up 6 at base 87cc1ced)

- **70 rows · 53 FIXED_VERIFIED / 12 PARTIAL / 5 OPEN · 0 STALE_EVIDENCE / 0 UNQUALIFIED**; High 16/8/1 · Medium 35/4/4 · Low 2/0/0; by-source unchanged. No row added or removed, **no status flips since `88631d50`**; the three historical flips from `5085e4bf` (`W378-G2`, `W378-G3`, `W480-F1`) are still re-derivable from git.
- **Active lane at 87cc1ced:** only `w509` (not merged at base). The six lanes active at `88631d50` (`w491`, `w495`, `w498`, `w499`, `w500`, `w501`) merged and their merge commits are asserted ancestors of `87cc1ced`.
- **Snapshot facts:** 117 distinct 40-hex JSON tokens and 167 distinct Markdown commit tokens resolve to 164 distinct commits; all are ancestors of HEAD and of base `87cc1ced`. The only non-commit hex tokens are the four documented digest prefixes `4c07f7c6…`, `4c8b64e0…`, `6ca115a9…`, `e3c25ebe…`. 814 path references across 70 rows (215 distinct files); 71 distinct verification test files across the 53 FIXED_VERIFIED rows; 8 caveated rows (`SW-382-F1`, `SW-396-F2`, `SW-396-F3`, `W359-F1`, `W359-F2`, `W359-G1`, `W376-F1`, `W414-F1`).
- **W490-F1..F4 stay fixed:** R05 progression `w417 (1/9: duplicate_events)` → `w436` → `w442 (3/9: process_loss_during_write, network_interruption, disk_pressure)`; w481 independent PASS (9/9, 0 new findings) cited for `SW-395-F01`; `V10-R02-F01` Markdown/JSON agree at `At 87cc1ced`; W359 caveat present in `verificationNote` and `remainingLimitation`.
- **Gate facts unchanged:** R05 strict faultLab **fail** — 3/9 scenarios pass, 11/31 criteria passed, 20 missing, 6/9 blocked, 40 blockers; R02 blocked on **2** `account_manifest_missing` blockers; Help **RED** (18 critical pending review, 0/18; 27/27 screens, 80/80 actions; 262-query benchmark unreviewed); **no GO**. R05 remains BLOCKED; not a pass or qualification.
- SW-531/SW-533 did not change any fixture fact, mapping, `observedAt`, plan/report digest, count or verdict (w417 report digest `4c07f7c6…`, plan digest `4c8b64e0…`; w417 1/9 scenarios, 8/31 criteria, 23 missing, 46 blockers; w436 3/9, 11/31, 20 missing, 40 blockers; w434 13/13; 48 current fingerprints recompute; 36/36 scoped R05 evidence tests at SW-533).

## 4. Verification

| Check | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` | **tests 10 · pass 10 · fail 0 · skipped 0** |
| `node --test apps/local-runtime/test/v10-high-findings-ledger.test.js` | **tests 7 · pass 7 · fail 0 · skipped 0** |
| `node --test` four SW-533 R05 evidence tests | **tests 36 · pass 36 · fail 0 · skipped 0** |
| `node scripts/secret-scan.mjs` | **passed — 0 findings** (see audit JSON `inputPinRefreshW535.verification.secretScan.scannedTextFiles`) |

## 5. Negative controls preserved and extended

NC-1 flips `W378-G2` PARTIAL → FIXED_VERIFIED; NC-1b reverts `W480-F1` FIXED_VERIFIED → OPEN and NC-1c reverts `W378-G3` PARTIAL → OPEN (all break 53/12/5); NC-1d proves the SW-510 no-flip delta is load-bearing; NC-1e checks the previous snapshot's six active lanes are not the single `w509` lane; NC-2 checks the post-base SW-510 commits (`ed8821be`, `52e37dae`) are in HEAD but NOT in base `87cc1ced`; NC-3 a fake hash is not a commit; NC-4 removes `fixCommits` from `W376-F1`; NC-4b removes `verificationDocs` from `W480-F1`; NC-5 a nonexistent evidence path is rejected; NC-6 the w417 source counts (1, not 2) expose a contradiction; NC-7 recomputes all 11 recorded input pins. **NC-7a** verifies the SW-535 block's three before/after pins (before = the SW-530 after pin, after = the current input pin; bytes and SHA changed), `unchangedInputCount: 8`, and that the preserved SW-530 block's after equals the SW-535 before; **NC-7b** cross-checks the w480 chain and w434 watchdog fingerprints for the refreshed w417/w436 JSONs against the audit pins; **NC-7c** mutates one pin digest and confirms it no longer matches; **NC-7d** recomputes every `newFilesSha256` entry. No assertion was dropped or weakened.

## 6. Limits and residual observations

- Validation-only: re-derives counts, the no-flip delta, ancestry, paths, artifact contract and gate facts from the merged ledger and source evidence; it does not re-run the fixes, R05 fault fixtures, browser suites or the full workspace suite, and it does not turn any status into production-verified.
- **No ledger edit by SW-535.** The 87cc1ced ledger snapshot was last refreshed by SW-510 (`ed8821be`, merged `52e37dae`); this worker only updated the ledger-validation test, the audit evidence JSON pins/provenance, the audit doc addendum and this handoff doc. No claim is made for the one active lane at base (`w509`).
- **w434 is not an audit input** and still has no ledger-audit pin; it is covered only through the w480 chain / w434 own fingerprints, which the test cross-checks for the refreshed w417 JSON.
- **Out of scope, not regenerated:** `reports/evidence/v10-r01-real-source-manifest-2026-12-23.json`. Its test has a main-branch guard (fails on a topic branch by design), and its recorded source hashes for the edited validation test, audit doc and new handoff doc will be stale until the lead's checkpoint refresh. No source manifest was edited here.
- Pins are exact only for main `1d33c7cd` plus this validation-only commit. Any later ledger or evidence edit needs another pin refresh.
- R05 remains BLOCKED (w417 fail 1/9, 8/31, 23 missing, 46 blockers; w436 fail 3/9, 11/31, 20 missing, 40 blockers), R02 is blocked, Help is RED and there is **no GO**, no R05 pass, no R02 qualification and no real qualification day.
- One host (darwin arm64), Node v24.15.0. Lead is the integrator; no push, no merge.
