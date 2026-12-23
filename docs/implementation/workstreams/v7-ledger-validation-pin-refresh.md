# V7.1 P0-12 / R05 — SW-498 ledger-validation pin refresh after w488/w496 and the SW-492 ledger refresh

> **Status:** FIXTURE_TESTED / VALIDATION_ONLY PIN REFRESH — ledger validation **10/10**, ledger consistency **7/7** at main `88631d50`; ledger refreshed to **70 rows · 52 FIXED_VERIFIED / 10 PARTIAL / 8 OPEN** (adds Medium OPEN `W480-F1`); **W490-F1..F4 fixed by SW-492**; 6 of 11 input pins re-pinned, 5 unchanged; **no ledger or product-source edit**.
> **Task:** SW-498 / P0-12 / R05 · **Branch:** `swarm/v7-ledger-validation-pin-refresh` · **Base:** `88631d50806a1e7729da5533202d021463078bd8`
> **Worktree:** `.worktrees/worker-498-ledger-test-pins` · **Timeline:** tree `tree-5b69afa374319480`, task SW-498/P0-12/R05
> **As of:** 2026-12-23T10:54:00+04:00 (Asia/Dubai) · Node v24.15.0 · darwin arm64

## 1. Scope

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` | Updated for the SW-492 ledger snapshot (base `5085e4bf`): 70 rows / 52/10/8, new Medium OPEN `W480-F1`, W490-F1..F4 now asserted fixed, counts 768 refs / 199 paths / 67 verification tests / 120 commits / 98 JSON tokens / 122 MD commit tokens + documented digest prefix `4c07f7c6`. Same 10 test cases; all negative controls kept (NC-1..NC-7 + NC-1b for W480-F1); `audit.inputs.length === 11` guard added. |
| `reports/evidence/v7-high-findings-ledger-accuracy-audit-2026-12-23.json` | 6 of 11 `inputs` byte/SHA pins re-pinned; `newFilesSha256` refreshed for the two edited new files; `inputPinRefreshW498` provenance block + one limits line added. Historical 69-row audit snapshot fields kept. |
| `docs/implementation/workstreams/v7-high-findings-ledger-accuracy-audit.md` | §10 addendum recording the SW-492 fix state and the pin refresh. |
| `docs/implementation/workstreams/v7-ledger-validation-pin-refresh.md` | **NEW** — this record. |

No edit to the ledger MD/JSON, the ledger consistency test, the w417/w434/w436/w480 evidence JSONs, or any product source/migration/route/UI. The branch was fast-forwarded from the assigned base `1ce9bd79` to main `88631d50` (`git merge --ff-only main`) so the refreshed ledger and its ledger test are present; no merge commit, no rebase, no push.

## 2. What was stale, and the re-pinned inputs

The SW-490 audit recorded byte/SHA-256 `inputs` pins at its snapshot. w488 (W480-F1/F2 timestamp fix), w496 (final `app.js` fingerprint refresh) and SW-492 follow-up 4 (`9c98abd5`, merged `88631d50`, ledger refresh to base `5085e4bf`) changed six of the eleven recorded inputs. Keys: 11 `inputs` re-pinned, 5 unchanged (r02, help, w481, w474, w485).

| Input | Before bytes | After bytes | After SHA-256 |
|---|---:|---:|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | 77185 | 90554 | `127a9c97741061ab34d41716dd1d7dc3c0a6ebcae976c86df559d016316d7392` |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | 147932 | 159506 | `f19cf240b15b2f3cd4463d473194fe34f0455cd281756f5f2833820b94ecbed5` |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | 28191 | 33580 | `f8d5403946406f550c3a3b2b9f3767f759169f341fe1bc753d181c5a69402bf9` |
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` (w417) | 50906 | 57824 | `e587a5437246296519fd3fe11d5217d37b227be04b86ad6275facf6441aecc0b` |
| `reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json` (w436) | 45680 | 50826 | `c252dd4349c8f9276fa15c25b7f3e1c9d13686f1f28c26e8fc0ffb562e9b6b71` |
| `reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json` (w480) | 24301 | 40918 | `3045a28a1441087f91e614ac8337539bdfd7bc74cd9651b0aacbc67c3a513661` |

- The other **5** inputs (r02, help, w481, w474, w485) are unchanged and still match.
- **w434 has no pin in this audit.** `reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json` is refreshed through the w480 fingerprint chain (w488/w496), not through the ledger audit's `inputs`; there is no ledger-audit pin to re-pin for it.
- The SW-490 audit's historical snapshot fields (`counts` 69 rows, `ledgerBaseCommit` `3dd1b201`, `baseCommit` `15c40a36`, its four `findings`) are intentionally preserved; the test asserts them as the historical snapshot and asserts the current ledger separately at base `5085e4bf` / HEAD.
- `newFilesSha256` was refreshed for the validation test and the audit doc (the two edited new files); the JSON itself is not in that map.

## 3. Ledger snapshot now validated (SW-492 follow-up 4, base `5085e4bf`)

- **70 rows · 52 FIXED_VERIFIED / 10 PARTIAL / 8 OPEN · 0 STALE_EVIDENCE / 0 UNQUALIFIED**; High 16/7/2 · Medium 34/3/6 · Low 2/0/0; by-source gains `w480=1`. The only move from 69 rows is the **new Medium OPEN `W480-F1`** (w480 evidence-chain validation) — no existing row flips.
- **98** distinct 40-hex JSON tokens and **122** distinct Markdown commit tokens resolve to **120** distinct commits; all are ancestors of HEAD and all but the documented post-snapshot merge `3d82d077` are ancestors of base `5085e4bf` (the ledger JSON cites no post-base commit). The only non-commit hex token is the documented w417 report digest prefix `4c07f7c6…`.
- **768** path references across 70 rows (**199** distinct files); **67** distinct verification test files across the 52 FIXED_VERIFIED rows; **8** rows carry the honest no-independent caveat: `SW-382-F1`, `SW-396-F2`, `SW-396-F3`, `W359-F1`, `W359-F2`, `W359-G1`, `W376-F1`, `W414-F1` (`SW-395-F01` dropped after the independent w481 validation; W359 trio added by W490-F4).
- **W490-F1..F4 fixed by SW-492 and asserted fixed:** R05 progression now `w417 (1/9: duplicate_events)` / `w436 → w442 (3/9: process_loss_during_write, network_interruption, disk_pressure)`; w474/w480/w481/w485 recorded at base, w481 PASS (9/9, 0 new findings) cited for SW-395-F01, `W480-F1` new Medium OPEN row + `W480-F2` Low note, active lanes are the seven at `5085e4bf` (w484, w488, w489, w490, w491, w493, w494); `V10-R02-F01` MD/JSON agree at `At 5085e4bf`; W359 caveat present in `verificationNote` and `remainingLimitation`.
- **Gate facts unchanged:** R05 strict faultLab fail — **3/9 scenarios pass, 11/31 criteria passed, 20 missing, 6/9 blocked, 40 blockers**; R02 blocked on **2** `account_manifest_missing` blockers; Help **RED** (18 critical pending review, 0/18; 27/27 screens, 80/80 actions; 262-query benchmark unreviewed); **no GO**; W378-G2/G3/G4 OPEN; W378-G1 PARTIAL.

## 4. Verification

| Check | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` | **tests 10 · pass 10 · fail 0 · skipped 0** |
| `node --test apps/local-runtime/test/v10-high-findings-ledger.test.js` | **tests 7 · pass 7 · fail 0 · skipped 0** |
| `node scripts/secret-scan.mjs` | **passed — 0 findings** |

## 5. Negative controls preserved

NC-1 flips OPEN `W378-G2` → FIXED_VERIFIED and the recomputed matrix differs from 70/52/10/8; NC-1b flips the new `W480-F1` OPEN row and also breaks the counts; NC-2 checks the post-base SW-492 commits (`9c98abd5`, `88631d50`) are in HEAD but NOT in base `5085e4bf` (ancestry detection); NC-3 a fake hash is not a commit; NC-4 removing `fixCommits` from `W376-F1` is flagged; NC-5 a nonexistent evidence path is rejected; NC-6 the w417 source counts (1, not 2) expose a contradiction; NC-7 recomputes all 11 recorded input byte/SHA-256 pins (and asserts the count is 11). No assertion was dropped or weakened.

## 6. Limits

- Validation-only: it re-derives counts, ancestry, paths, artifact contract and gate facts from the merged ledger and source evidence; it does not re-run the 52 fixes, browser suites or the full workspace suite, and it does not turn any status into production-verified.
- **No ledger edit by w498.** The W490-F1..F4 wording fixes were made by SW-492; this worker only updated the ledger-validation test, the audit evidence JSON pins/provenance and docs. No claim is made for the still-active lanes at base (w484, w488, w489, w490, w491, w493, w494).
- Pins are exact only for main `88631d50` plus this validation-only commit. Any later ledger or evidence edit needs another pin refresh.
- R05/R02/Help remain blocked and there is **no GO**, no R05 pass, no R02 qualification and no real qualification day.
- One host (darwin arm64), Node v24.15.0. Lead is the integrator; no push.
