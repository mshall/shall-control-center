# V10 HIGH/MEDIUM findings remediation ledger — follow-up refresh at main 87cc1ced (SW-510 / P0-12)

> **Status:** **REFRESHED · DOC/TEST VERIFIED — documentation + evidence JSON + ledger consistency test only. No product source edits.**
> **Task:** SW-510 / P0-12 · **Branch:** `swarm/v7-high-findings-ledger-followup-6`
> **Base / merged main:** `87cc1ced895b792799eea1c44ce62c2898e344d1` (`87cc1ced`)
> **Previous ledger snapshot:** `88631d50806a1e7729da5533202d021463078bd8` (`88631d50`; 70 rows; SW-502; 53/12/5)
> **Timeline:** tree `tree-5b69afa374319480` · task SW-510 / P0-12 · **As of:** 2026-12-23T11:55:00+04:00 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Inputs read:** the ledger MD/JSON/test; merged evidence since `88631d50` (w495, w499, w491, w498, w500, w505, w503, w504, w507, w501, w508; w502 is the previous snapshot) and the active-lane list (w509).

## 1. Outcome

Refreshed `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md`,
`reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` and the snapshot pins in
`apps/local-runtime/test/v10-high-findings-ledger.test.js` from merged main `88631d50` to
`87cc1ced`. Every row was re-evaluated against the merged evidence since `88631d50`.

| Severity | FIXED_VERIFIED | PARTIAL | OPEN | STALE_EVIDENCE | UNQUALIFIED | Total |
|---|---:|---:|---:|---:|---:|---:|
| High | 16 | 8 | 1 | 0 | 0 | 25 |
| Medium | 35 | 4 | 4 | 0 | 0 | 43 |
| Low (2 legacy named rows) | 2 | 0 | 0 | 0 | 0 | 2 |
| **Total** | **53** | **12** | **5** | **0** | **0** | **70** |

**No matrix row flipped.** Counts are unchanged from `88631d50`: **70 rows — 53 FIXED_VERIFIED /
12 PARTIAL / 5 OPEN**; High **16/8/1**, Medium **35/4/4**, Low **2/0/0**; by-source unchanged
(w480=1; no rows added or removed). `W491-O1` is a Low observation, **not** a matrix row.

**Low-only changes at `87cc1ced` (all outside the matrix):**

| ID | Severity | Before → after | Evidence |
|---|---|---|---|
| `W477-O1` | Low | OPEN → **FIXED_VERIFIED (independently confirmed)** | w499 `1cec2c5e` (merged `bccf034e`) rejects `unverified-package` all-Verified without `help_packaging_unverified`; w503 `95b6d940` (merged `01662fbb`) independent validation **PASS** (W503-C1). |
| `W477-O2` | Low | OPEN → **FIXED_VERIFIED (independently confirmed)** | w499 rejects zero checks and duplicate/empty check ids, accepts ≥1 unique id; w503 PASS (W503-C2). |
| `W469-O1` | Low | OPEN → **FIXED_VERIFIED (independently confirmed)** | w499 makes the CQ KPI read **"not observed"** with no bold numeric zero, reported-0 subtext and honesty paragraph kept; w503 PASS (W503-C7; real route `currentRequirements: []`). |
| `W491-O1` | Low | OPEN → **FIXED by w504 — fix-commit tests only; w509 independent validation pending** | w491 audit found a coherent healthy flip accepted by the browser checker; w504 `14cd727a` (merged `112b62b9`) derives status/severity from reasons, rejects healthy with blockers/unknowns/warnings and cross-checks dimension/summary counters; 8 tests; live w491 2/2 + w478 E2E 8/8. Residual: browser still does not recompute the digest. |
| `W491-O2` | Info | stays **OPEN** | Observer route 200 vs owner-only client gate; inherited w478 F3 policy. |
| `SW-500-F1` | Low | OPEN → **FIXED by SW-507** | w500 found the inventory doc named the absent `counts.missingBySurface`; w507 `49a17aad` (merged `87cc1ced`) fixed the sentence to `inventory.surfaces[].missingHelpHooks`; counts unchanged. |

Still open and unchanged: `SW-487-F1` Medium OPEN (no dedicated Help content for Release
Provenance / Context Quality / Project Health), `SW-487-F2` Low OPEN (data-help-id only, no `?`
triggers), `W491-O2` Info, `W469-O2` Info.

## 2. Merged evidence since 88631d50 (recorded, no matrix flip)

| Item | Merged fact |
|---|---|
| **w495 update signing gate independent validation** `3f7461c2` | Validation-only (3 new files), **8 tests · 8 pass · 0 new findings**. No trust → **503 `update_signing_unavailable`** on check/preview/apply before engine effects with the whole update-root snapshot unchanged (GET status 200 read-only; 9 invalid registries + invalid clock fail closed). A signed candidate is accepted once through check → preview → apply; **24-case** source tamper/trust matrix at check with exact codes and unchanged tree; 12 preview + 6 apply staged manifest/envelope tamper cases; injected-clock expiry at apply; token survives refusals then applies; `app.js` 16276 lines / 998704 bytes with exactly 3 gate calls before their engine calls. **Residual case 8:** the direct `scripts/shall-updates.mjs` engine still accepts an unsigned candidate — CLI/direct engine ungated (documented residual, not a regression). **W378-G2 and W378-G3 stay PARTIAL at the owner content-update routes only; W378-G4 stays OPEN**; no production key/certificate, no codesign/notarization/Authenticode; `releaseProvenance` still ignores `teamIdentifier`. |
| **w499 UI low cleanup** `bccf034e` + **w503 independent validation** `01662fbb` | w499 `1cec2c5e` changed `v3-client.js` only (W477-O1/O2, W469-O1). **w503 PASS — no findings, 8 tests**: 30-row matrix **11 accept / 19 reject**; pre-fix validator accepted **11 of 19** boundary rejects → **0 after**; VM fail-closed state machine (one exact GET, stale cleared, invalid alert, no badges, recovery); real adapter `help_packaging_unverified` capped `Mismatched`/`false`; real CQ route `currentRequirements: []` / `provenance.requirements.total: 0`. Prior real-Chromium gates rerun PASS (W477 8/8, CQ validation 2/2, release validation 2/2, release E2E 6/6, CQ E2E 6/6). Limit: client-side shape validation, not payload authentication; **W469-O2 Info** stays open. |
| **w491 Project Health UI independent audit** `2eebef43` | Independent real-Chromium audit at base `5085e4bf`: 2 tests (static + opt-in live), live **2/2 PASS**, **no new functional/authorization/read-only/fail-closed/a11y/layout defect**; zero PH requests before click through one 15 s poll tick, one zero-input GET for the listed id, 15 wrong-project/dishonest-200 cases refused (each with recovery), real corrupt-state 503 clears stale, non-owner contexts 0 requests, contrast light 425 / dark 425 text elements with 0 violations, focus/ARIA/RTL/mobile pass. Findings: **W491-O1 Low** (coherent healthy flip with blocker reasons accepted; no digest recompute) and **W491-O2 Info** (observer route 200 vs owner-only client gate, inherited w478 F3). |
| **w504 Project Health UI status/severity honesty fix** `112b62b9` | `14cd727a` changes `v3-client.js` only (73 insertions, 1 deletion; final sha256 `6ca115a9…`, 2,509,193 bytes): `v7PhCheckedPayload` derives overall status/severity from the report's own reasons (any blocker → unhealthy; else unknown → degraded → healthy), refuses healthy with blockers/unknowns/warnings, requires each dimension's status/severity/counts/reasonCodes to agree with its reasons, and cross-checks summary coverage/risk/CI/owner/delivery/freshness counters. **8 tests · 8 pass**; focused PH regressions 107 tests · 105 pass · 0 fail · 2 opt-in skipped; live w491 Chromium 2/2 (flip probe now rejected; findings W491-O1 FIXED / W491-O2 OPEN_OBSERVATION); w478 live E2E 8/8; full local-runtime suite 2507 · 2423 pass · **10 fail** · 74 skipped — the 10 failures are pre-existing untouched ledger-validation (9) + R01 branch guard (1). **Residual limit: browser does not recompute the canonical SHA-256 digest; coherence only, mirrored rules can drift. w509 independent validation pending.** |
| **w500 H08 inventory validation** `725cb77c` + **w507 pin refresh** `87cc1ced` | w500 `4949a26f` (9 always-on + 1 opt-in live test) independently recomputed from raw rows: **931 controls / 893 hooked / 38 missing / 95.92% RED**, 74 surfaces (73 with controls, 69 with any hook), 261 expanded specs / 261 unique selectors / 117 distinct helpIds, 98 `?` triggers; Project Health `<select data-v7ph-project>` is the 38th missing; Help `reviewed:false`, 23 articles / 18 critical, **0/18 independent review**, benchmark 262 `reviewed=false`; no dedicated Release Provenance / Context Quality / Project Health content; 5 new-UI controls have no `?` trigger; **SW-487-F1 Medium OPEN, SW-487-F2 Low OPEN**; Low **SW-500-F1** doc field-name error. **w507** `49a17aad` re-pinned all **7** recorded input hashes (v3-client `6ca115a9…` after w499+w504; inventory doc `e3c25ebe…`), made only the live wrapper variance-aware for the documented **±1 Git-plugin fixture** (`view:plugins:discover` only; **missing stays 38**; static stays strict 931/893/38), fixed the SW-500-F1 sentence, and recorded the audit-vs-validation v3-client pin difference. w500: 9 static pass + 1 opt-in live; live Chromium rerun reproduced 931/893/38, 98 `?` with negative control. w507: default 10 tests · 9 pass · 1 skipped; live **10/10** (raw harness 930/892/38 variant accepted only within documented ±1); focused help 81 tests · 70 pass · 0 fail · 11 skipped; combined 91 · 79 pass · 0 fail · 12 skipped; `check-help-coverage` exit 1 RED; secret scan 1996 files / 0 findings. **No help content reviewed; no verifiedAt; no GO.** |
| **w498 `d419931a` + w505 `0ae7dadb` ledger-validation pin refreshes** | w498 `0808fe9b` and w505 `0cb6cb8a` refreshed only the w490 independent ledger-validation test/audit pins: **10/10 validation + 7/7 consistency** at `88631d50`; w505 validated the 70-row 53/12/5 ledger (106 JSON tokens / 141 MD commit tokens → 139 distinct commits, 793 path references / 206 distinct files, 69 verification tests, 8 caveated rows, 3 of 11 input pins re-pinned). **These pins are exact only for the `88631d50` ledger merged at `063a40b6` and are now stale-later** — see §4. |
| **w501 CP-334 `428696fa`, w508 CP-335 `49789f22`, w502 `063a40b6` (previous snapshot)** | CP-334 (`bd6afd5c`) and CP-335 (`3c540a49`) are docs-only checkpoints at `4dc52504` and `01662fbb`. CP-335: full workspace suite **not rerun at 01662fbb** (last baseline CP-333 at `0c0ee759`: 4602 tests · 4521 pass · 6 fail · 75 skipped); R01 source manifest still stale (1521 files / 49,761,445 B at `af52946e` vs 1673 files / 54,809,044 B at `01662fbb`); `app.js` 16276 lines / 998704 bytes; pluginHealthRoute/projectGraphRoute 0 references; secret scan 1994 files / 0 findings. w502 `7eb61796` produced the previous `88631d50` snapshot (53/12/5). |

## 3. Gates retained unchanged (verified current at 87cc1ced)

- **R05 strict faultLab: FAIL** — **3/9 scenarios pass, 11/31 criteria passed, 20 missing,
  6/9 blocked, 40 blocking blockers**; w417 is still fail (1/9, 8/31, 23 missing, 46 blockers);
  `faultLab` pure/unwired. w496 refreshed pins (36/36 scoped, 109/109 related, 48 fingerprints).
  w495/w499/w504/w507 did not change these facts.
- **R02/C4 restore: blocked** with exactly **2 `account_manifest_missing` blockers**;
  isolated-restore service not runtime-wired; **W350-R02-RESIDUAL OPEN**; six High w350 rows stay
  PARTIAL; w489 is design-only (13 owner decisions, no code).
- **Help: RED** — **18 critical articles pending independent review (0/18)**; coverage 27/27 screens ·
  80/80 actions; benchmark 262 `reviewed=false`; **H08 931 controls / 893 hooked / 38 missing /
  95.92% RED** (w500 independently reproduced; w507 re-pinned, missing stays 38). **SW-487-F1 Medium
  OPEN** (no dedicated Release Provenance / Context Quality / Project Health content),
  **SW-487-F2 Low OPEN**. No content review.
- **0 real qualification days**; all windows are fixture arithmetic.
- **W378-G2 PARTIAL / W378-G3 PARTIAL at the owner content-update routes only; W378-G4 OPEN.**
  w495 independent validation PASS (8 tests, 0 new findings); no production key; missing trust →
  503; **CLI/direct `scripts/shall-updates.mjs` engine still ungated**; no codesign/notarytool/
  Authenticode; `releaseProvenance` still ignores `teamIdentifier`.
- **Plugin Health / Project Graph route handlers remain UNWIRED** (0 `app.js` references);
  Project Health route + owner UI wired (w491 audit PASS; W491-O1 fixed by w504; w509 pending).
- **Default flags OFF** — boundary facade and w366 G1 integration approval stay opt-in; no flag
  enabled for this evidence.
- **SW-395-F01 stays FIXED_VERIFIED as flag-ON fail-closed only; w481 independent validation PASS.**
- **No GO.** No full-suite rerun at `87cc1ced` (CP-335 at `01662fbb` also did not rerun it); latest
  full baseline CP-333 `0c0ee759`: 4602/4521/6/75. w504's local-runtime run was 2507/2423/10/74
  (pre-existing ledger-validation + R01 failures). No green claim.

## 4. Stale-later: w490/w498/w505 validation test (NOT edited here)

`apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` (and the w490 accuracy-audit
evidence/JSON it validates) still pin the **`88631d50` ledger merged at `063a40b6`** — exact
counts, active lanes, ledger byte/SHA pins and the `At 88631d50` wording. This refresh did **not**
edit those files (owned by w490/w498/w505; scope is the ledger MD/JSON/test only). Running the
unchanged validation test against the refreshed ledger now reports **tests 10 · pass 3 · fail 7**:
the failures are the stale snapshot pins (counts, base ancestry, path/verification counts,
active-lane list, `At 88631d50` wording, input byte pins, negative-control pin). This is expected
stale-later, not a finding in the ledger: **a follow-up validation pin refresh is required**
before the independent validation test can be green again. It remains a valid historical record of
the `88631d50` snapshot; do not read its pins as current.

## 5. Scope files (only these four)

| File | Change |
|---|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | Header/metadata to `87cc1ced`; headline + §5.6 (w495/w503/w491/w504/w500/w507/w498/w505/w501/w508/w502); §7.1 gate table refreshed (Help, full-suite/CP-335, Project Health, Update signing gate, Context Quality UI, active lanes); §7.2 low table (W477-O1/O2 and W469-O1 FIXED_VERIFIED; W491-O1 FIXED w504 / W491-O2 Info open; SW-500-F1 FIXED); register rows re-pinned to the new base and updated limitations; §8-§10 limits/delta updated; stale-later note for w505. |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | `baseCommit` `87cc1ced…`, `previousBaseCommit` `88631d50…`, branch `…-followup-6`, `asOf` `2026-12-23T11:55:00+04:00`, `refreshTaskId` `SW-510 / P0-12`; matrix unchanged (53/12/5; High 16/8/1; Medium 35/4/4; Low 2/0/0); rows updated with w495 PASS, w491 PASS + w504 W491-O1 fix, w499/w503 low confirmations, w500/w505/w507 facts; activeWorkstreams = w509; scopeNote refreshed. |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | Snapshot pins: base `87cc1ced`, previous base `88631d50`, branch, as-of, `refreshTaskId`, one active lane w509; counts unchanged; new assertions for w495 PASS, w491 PASS, w504 W491-O1, w503 PASS, w500/w507, the FIXED low rows and the stale-later note. Same 7 tests. |
| `docs/implementation/workstreams/v7-high-findings-ledger-followup-6.md` | This record. |

No product source, migration, dependency, lockfile, route, UI, README, checkpoint, or w490/w498/w505
validation test/audit evidence was edited.

## 6. Verification (this worktree)

```bash
node --test --test-reporter=spec apps/local-runtime/test/v10-high-findings-ledger.test.js
# 7 tests · 7 pass · 0 fail · 0 skipped · exit 0

npm run secret-scan
# secret scan passed: 1998 tracked text files, 0 findings (current tree only), exit 0
```

The focused ledger test validates exact schema/task/branch/as-of/base, unique rows, every evidence
path exists, every cited commit is an ancestor of `baseCommit`, FIXED_VERIFIED rows carry a fix
commit + fix doc + verification doc/test, OPEN rows carry no fix commit, matrix recomputation
matches JSON and Markdown, the register matches the JSON in order, named open/partial High rows and
caveats are pinned, the new w495/w491/w503/w504/w500/w507 facts are pinned, and the derivation
does not use the clock.

`apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` was run read-only to confirm
the stale-later state: **10 tests · pass 3 · fail 7** (all stale `88631d50` snapshot pins; NOT
edited here).

## 7. Limits

- Docs/evidence verification only: no independent audit, product suite or Chromium run was re-run
  by this refresh beyond the ledger test and the secret scan. It trusts the merged handoffs/tests
  and records where only fix-commit regression tests exist.
- **No matrix row changed**; `W491-O1` is Low and is *not* counted. Low entries are recorded in
  §7.2 and are not matrix rows.
- **W491-O1 fix has fix-commit tests only** (w504 8 tests + the w491 live-probe update + w478 E2E);
  **w509 independent validation is pending** and is NOT cited. The browser still does not recompute
  the canonical SHA-256 digest (coherence only; mirrored evaluator rules can drift).
- **w495** independently validated only the owner content-update gate; direct engine remains
  ungated and the W378-G2/G3 partial/w378-G4 open picture is unchanged.
- **w505 independent validation test now has stale pins** (88631d50 ledger at 063a40b6);
  deliberately NOT edited here. A follow-up pin refresh is required before it is green again.
- **w507 pins** are exact only for `112b62b9` plus the w507 commit; any later edit to v3-client,
  help source or H08 evidence needs another pin refresh. The ±1 live variance is limited to the
  documented Git-plugin rows; missing stays 38 and static validation stays strict 931/893/38.
- Active lane **w509** is recorded from the assignment only; no unmerged branch state is used as
  evidence and no claim is made from it.
- R05 / R02 / Help / qualification remain blocked as recorded; no gate was promoted and no GO is
  claimed. No full-suite rerun at `87cc1ced` (latest CP-333: 4602/4521/6/75 at `0c0ee759`).
- No merge, rebase or push was performed; the lead is the integrator.
