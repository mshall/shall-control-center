# V7.1 checkpoint CP-336 — merged state at main 1ee68220 (wave w504–w512)

> **Status:** DOCUMENTATION ONLY — evidence snapshot for checkpoint CP-2026-12-23-336 at main `1ee68220aa59e7c9d7d93cb9702e9535d9b2fa1a`, superseding CP-2026-12-23-335 at `01662fbb`. This docs commit precedes the evidence-only R01 source-manifest refresh in the same lane; no source, test or ledger file changed; no merge, rebase or push.
> **Task:** SW-512 / P0-10 / R01 / P0-12 · **Branch:** `swarm/v7-final-checkpoint-and-source-manifest` · **Worktree:** `.worktrees/worker-512-final-cp-manifest` · **Base/main:** `1ee68220aa59e7c9d7d93cb9702e9535d9b2fa1a`
> **Timeline:** tree `tree-5b69afa374319480` · task **SW-512 / P0-10 / R01 / P0-12**
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Inputs read:** CP-335, `README.md`, first-parent history since `01662fbb`, and merged handoffs for w504, w507, w508, w509, w510, w511 plus the CP-335/334 handoffs it carries (w491, w495, w496, w498, w499, w500, w502, w503, w505, w489, w490, w494).
> **Labels:** MERGED · FIXTURE_TESTED · INDEPENDENT_VALIDATION PASS where the cited handoff says so; **no live qualification, no release GO**.

## 0. Base note — main advanced from 01662fbb to 1ee68220

CP-335 (w508) was merged as `49789f22`; CP-336 supersedes it at base `1ee68220` and carries the earlier merged state rather than re-auditing it. Six first-parent merges since `01662fbb`:

| Order | Merge | Task | Work commit | What |
|---:|---|---|---|---|
| 1 | `112b62b9` | w504 | `14cd727a` | Project Health UI status/severity honesty fix (W491-O1) — 8 tests |
| 2 | `49789f22` | w508 | `3c540a49` | CP-335 docs + README at `01662fbb` (superseded here) |
| 3 | `87cc1ced` | w507 | `49a17aad` | H08 validation pins after w499/w504 — 7 input hashes, ±1 Git-plugin live variance, SW-500-F1 doc fix |
| 4 | `bbb642e0` | w509 | `c28c5cf4` | independent Project Health UI status validation — 13 tests PASS; Low W509-O1/O2 |
| 5 | `52e37dae` | w510 | `ed8821be` | ledger follow-up 6 at `87cc1ced` — 70 rows 53/12/5, no flips |
| 6 | `1ee68220` | w511 | `3a1d8e5e` | final ledger-validation pins for the w510 ledger — 10/10 + 7/7 |

## 1. Verification state at 1ee68220

| Check | Result |
|---|---|
| Full workspace suite | **Not rerun at 1ee68220.** Historical baselines only: CP-333 at `0c0ee759` — **26 workspaces · 4602 tests · 4521 pass · 6 fail · 75 skipped**, exit 1; CP-332 at `5085e4bf` — **4589 · 4511 · 3 · 75**. Neither is a green claim for this base. |
| Targeted reruns at 1ee68220 (this checkpoint) | ledger validation **10/10**; ledger consistency **7/7**; w504 status-fix **8/8**; w509 independent validation **13/13**; H08 validation default **10 tests → 9 pass / 1 skipped** (live wrapper is opt-in). All in this worktree on Node v24.15.0. |
| w509 local-runtime run at `112b62b9` | **2538 tests · 2461 pass · 2 fail · 75 skipped** (~359 s). Both failures pre-existed and did not read the new files: the w500 H08 validation `v3ClientSha256` pin (fixed by w507 → `6ca115a9…`) and the R01 main-generated branch guard. All 26 package suites: **26/26 exit 0 · 2110 tests · 2108 pass · 0 fail · 2 skipped**. |
| w504 local-runtime run at its base | **2507 tests · 2423 pass · 10 fail · 74 skipped** (~355 s) — 9 stale `v10-high-findings-ledger-validation` pins (since refreshed by w498/w505/w511) + the R01 branch guard, none in Project Health. Focused PH **107 tests · 105 pass · 0 fail · 2 skipped**; live w491 Chromium **2/2**; w478 live E2E **8/8**; all package suites **26/26 · 2110 · 2108 · 0 · 2**. |
| Known red at this docs commit — R01 | `v10-r01-real-source-manifest` **6 tests → 5 pass / 1 fail**: the committed evidence is main-generated and its source manifest is stale after the source merges (recorded **1521 files / 49,761,445 B** at `af52946e`; reads "main-generated evidence must be checked on that main branch" here). **Final R01 manifest refresh is pending in this lane as a separate evidence-only commit**; its stats and digest are deliberately not recorded in these docs. |
| w507 H08 / help coverage | default **10 tests · 9 pass · 1 skipped**; live (opt-in) **10/10**; focused help **81 tests · 70 pass · 0 fail · 11 skipped**; combined **91 · 79 · 0 · 12**. `check-help-coverage` **exit 1 RED** unchanged. Help gate: **RED — 18 critical articles unreviewed, 0/18 independent, benchmark 262 `reviewed=false`**. |
| App size and wiring | `apps/local-runtime/src/app.js` **16276 lines / 998704 bytes**; `v3-client.js` **2,509,193 bytes**, sha256 `6ca115a9e846420a050811e020f08a72b37bcdd7b3695c0f1e5bf46564cf75cf` (after w499 + w504). `pluginHealthRoute` and `projectGraphRoute`: **0 `app.js` references — unwired**; project-health route (`v7ProjectHealthWiring.js`) + owner UI wired. |
| Secret scan | Passed on the staged docs-only tree: **2003 tracked text files · 0 findings** (current tree only), exit 0. |

## 2. Merged state by workstream

### 2.1 Project Health UI W491-O1 (Low) fix — w504 (merged `112b62b9`) and w509 independent validation (merged `bbb642e0`)

**w504** (`14cd727a`) changed `apps/local-runtime/src/v3-client.js` only — **73 insertions, 1 deletion**; final size **2,509,193 bytes**, sha256 `6ca115a9…`. `v7PhCheckedPayload` now:

- derives the overall status/severity from the report's own reasons (any blocker → `unhealthy`; else unknown → `unknown`; else warning → `degraded`; else `healthy`), using the evaluator's severity rank table; refuses `healthy` with blockers/unknowns/warnings;
- requires each of the 8 dimensions' `status`/`severity`/`blockerCount`/`unknownCount`/`warningCount`/`reasonCodes` to agree with that dimension's own reasons;
- cross-checks summary CI/check/risk/dependency/owner/coverage/delivery/evidence counters against the dimension details and freshness counts.

Matching changes are test-only: new `v10-p108-project-health-ui-status-fix.test.js` (**8 tests**), the w491 defect probe now asserts refusal, and two w478 old-acceptance fixtures were made coherent per the new rules. **8/8**; focused PH regressions **107 tests · 105 pass · 0 fail · 2 opt-in skipped**; live w491 Chromium **2/2** (flip probe now rejected; findings W491-O1 FIXED / W491-O2 OPEN_OBSERVATION); w478 live E2E **8/8**.

**w509** (`c28c5cf4`) is validation-only (new test/doc/evidence JSON; no source edits) at base `112b62b9`. **13 tests · 13 pass**, independent of the w504 test, loading the real source block in a Node VM. Results:

- the exact W491-O1 forged healthy flip is refused (`ui/unexpected-shape`, 200); `ui.ph` stays null, a previously loaded good snapshot is cleared on a later forged read, and the real `loadSettingsV7ProjectHealth` path paints nothing; valid payloads accepted;
- **83-case dishonest matrix** (9 overall + 51 per-dimension + 23 summary) — the **unfixed `01662fbb` parent leaks 70/83, fixed source leaks 0/83**;
- derivation precedence/severity rank matches the exported evaluator table; real-evaluator healthy/unknown/degraded reports accepted; XSS render smoke passes; focused PH 7 files **61 tests · 59 pass · 0 fail · 2 skipped**; live w491 gate re-run 2/2.

**Residual findings (Low, OPEN_OBSERVATION, defense-in-depth — validation-only scope, not fixed):**

| ID | Finding |
|---|---|
| **W509-O1** | Summary classification counters/buckets are not tied to the classification counts of `report.reasons` (`summary.blockerCount=0`, duplicated warning bucket etc. accepted while a blocker reason is still painted). Recommended follow-up: compare summary classification counts to the sum of dimension counts / reasons classifications. |
| **W509-O2** | Freshness counts are not tied to the evidence arrays (`freshness.staleCount=1` with `staleEvidence=[]` accepted; `freshEvidenceCount` only shape-checked). Recommended follow-up: compare counts to array lengths. |

**Digest residual (unchanged):** the browser checker does **not** recompute the canonical SHA-256 digest — a coherent report with a stale digest is still accepted by the browser; the real route recomputes and compares it before serving (`apps/local-runtime/src/projectHealthRoute.js:448-455`, called at `:613`). Mirrored evaluator rules can drift; the default w509 test is VM/static; coherent fixtures are synthetic.

### 2.2 H08 help validation pins — w507 (merged `87cc1ced`, work `49a17aad`)

Final base/main `112b62b9` (the branch was fast-forwarded from its assigned base `725cb77c` before committing). Validation-only plus a doc sentence; **no product source or help-content edit**.

- All **7** recorded input hashes re-pinned to actual: final `v3-client.js` **6ca115a9… / 2,509,193 bytes** (after w499 `dc12b5cc…` then w504 `6ca115a9…`), inventory doc `e3c25ebe…`; the other 5 unchanged. `AUDIT.pinnedInputs.v3ClientSha256` stays `394c5969…` as the historical w487 snapshot pin, with the audit-vs-validation difference asserted.
- Only the **opt-in live wrapper** is variance-aware for the documented **±1 Git-plugin fixture** (`view:plugins:discover` only) — **missing stays 38**; the static validation remains strict **931/893/38**.
- **SW-500-F1 Low** fixed in `docs/implementation/workstreams/v10-h08-help-ui-inventory.md:35`: per-surface missing counts now point at `inventory.surfaces[].missingHelpHooks` (sum 38, 11 surfaces), not the absent `counts.missingBySurface`; evidence status `FIXED_BY_SW-507`.
- Re-parsing still gives 261 expanded/unique hook selectors, 117 distinct helpIds, 98 `?` triggers, 74 surfaces; committed inventory still **931 controls / 893 hooked / 38 missing / 95.92% RED**. **No help content reviewed / no `verifiedAt`.** Focused help 81 · 70 · 0 · 11; combined 91 · 79 · 0 · 12; secret scan 1996 files / 0 findings.
- **SW-487-F1 Medium OPEN** (no dedicated Release Provenance / Context Quality / Project Health help content) and **SW-487-F2 Low OPEN** (no `?` triggers) remain open; F3 resolved by w494.

### 2.3 HIGH_FINDINGS ledger follow-up 6 — w510 (merged `52e37dae`, work `ed8821be`) and final validation pins — w511 (merged `1ee68220`, work `3a1d8e5e`)

**w510** refreshed the ledger MD/JSON and the ledger consistency test from `88631d50` to base `87cc1ced`. **No matrix row flipped**; the matrix is unchanged from CP-335:

| Severity | FIXED_VERIFIED | PARTIAL | OPEN | Total |
|---|---:|---:|---:|---:|
| High | 16 | 8 | 1 | 25 |
| Medium | 35 | 4 | 4 | 43 |
| Low (2 legacy named rows) | 2 | 0 | 0 | 2 |
| **Total** | **53** | **12** | **5** | **70** |

- Low-only changes (outside the matrix): **W477-O1, W477-O2, W469-O1** OPEN → FIXED_VERIFIED (w499 fix, independently confirmed by w503); **W491-O1** OPEN → FIXED by w504 (snapshot records w509 independent validation pending; w509 later merged at `bbb642e0`, recorded in §2.1 above); **SW-500-F1** OPEN → FIXED by w507. **W491-O2 Info**, **W469-O2 Info**, **SW-487-F1 Medium**, **SW-487-F2 Low** stay OPEN.
- The only open High row remains **`W350-R02-RESIDUAL`**; the snapshot predates the w509/w511 merges it records as pending and keeps its `At 87cc1ced` wording.
- **w511** re-pinned only the ledger-validation test, the w490 audit evidence JSON (3 of 11 input pins re-pinned, 8 unchanged) and two docs; **no ledger or product-source edit**. Verified at `52e37dae`: **10/10 validation + 7/7 consistency**. Snapshot facts: **117 JSON tokens / 167 Markdown commit tokens → 164 distinct commits**; **814 path references / 215 distinct paths**; 71 verification test files; 8 caveated rows; 4 documented digest prefixes; negative controls retained and extended (NC-1d no-flip delta, NC-1e previous active-lane list). Secret scan passed (0 findings).
- Residual Low (ledger content, not edited): the ledger's §5.4 w490 note still says "this base `88631d50`" (historical base wording; header/base fields are correct). Pins are exact only for `52e37dae` plus the validation-only commit.

### 2.4 CP-335 docs (w508) and carried CP-335/334 facts

- **w508** CP-335 docs at `01662fbb` (merge `49789f22`, work `3c540a49`) — superseded by this CP-336.
- **Carried from CP-335/334 (not re-audited here):** w496 R05 final pins **36/36** (w417 8/8 · w434 13/13 · w436 6/6 · chain 9/9), **109/109** related, **48** fingerprints, `app.js` 16276 lines / 998704 bytes, W480-F1/F2 fixed; strict R05 verdict **fail 3/9 scenarios · 11/31 criteria · 20 missing · 40 blocking blockers** (w417 also fail 1/9 · 8/31 · 23 missing · 46 blockers), `faultLab` pure/unwired. **R02** design only by w489 — 3 proposed tables (`shall_account_security_state`, `shall_account_revocation`, `shall_account_security_audit`), 13 owner decisions, no code/migration — with **exactly 2 `account_manifest_missing` blockers** (`sourceBefore.account`, `targetAfter.account`), `W350-R02-RESIDUAL` OPEN. Help **RED 18 critical / 0 independent**, H08 **931/893/38 / 95.92% RED**. **0 real qualification days.** **W378-G2/G3 PARTIAL at the owner update routes only, W378-G4 OPEN**; `releaseProvenance` still ignores `teamIdentifier`; direct `scripts/shall-updates.mjs` engine ungated; w495 signing-gate validation PASS 8. Prior checkpoints: w493 CP-332 at `0c0ee759`, w497 CP-333 at `4dc52504`, w501 CP-334 at `4dc52504`, w508 CP-335 at `01662fbb`.

## 3. Still blocked / undelivered at 1ee68220

| Gate | State |
|---|---|
| **R05 fault lab** | strict **fail: 3/9 scenarios · 11/31 criteria · 20 missing · 40 blocking blockers**; w417 also fail **(1/9 · 8/31 · 23 missing · 46 blockers)**; `faultLab` pure/unwired. Pin refresh is not a pass. |
| **R02 restore** | blocked with **exactly 2 `account_manifest_missing` blockers**; w489 design only, waiting on 13 owner decisions; isolated-restore service not runtime-wired. |
| **Help H01–H08** | gate **RED: 18 critical unreviewed (0/18 independent review)**; benchmark 262 `reviewed=false`; H08 **931 controls / 893 hooked / 38 missing / 95.92% RED** at final client `6ca115a9…`; **SW-487-F1 Medium OPEN**, **SW-487-F2 Low OPEN**; no content review. |
| **Project Health UI residual** | W491-O1 **FIXED, independently verified** (w509 PASS 13 tests; 83-case matrix 70/83 → 0); **W509-O1 / W509-O2 Low OPEN_OBSERVATION** (browser count/array cross-checks); browser digest not recomputed (route does). W491-O2 Info open. |
| **P0-12 real qualification** | **0 real qualification days** — fixture clocks only. |
| **W378-G2 / G3 / G4** | G2/G3 **PARTIAL at the owner update routes only** (missing trust → 503; w495 independent PASS 8); CLI/direct engine and staged unsigned engine path still ungated; G4 OPEN; no production key, no codesign/notarization/Authenticode. |
| **Route wiring** | `pluginHealthRoute` and `projectGraphRoute`: **0 `app.js` references — unwired**; project-health route wired (via `v7ProjectHealthWiring.js`) + owner UI w478. |
| **Flags** | all opt-in V7/V10 runtime flags remain **default OFF**. |
| **Ledger** | snapshot **70 rows — 53 FIXED_VERIFIED · 12 PARTIAL · 5 OPEN** at base `87cc1ced` (High 16/8/1, Medium 35/4/4, Low 2/0/0); only open High `W350-R02-RESIDUAL`; validated by w511 pins at `52e37dae`; snapshot predates w509 and w511. |
| **R01 source manifest** | **stale at this docs commit** (recorded 1521 files / 49,761,445 B at `af52946e`); final refresh is the separate evidence-only commit of this lane. |
| **Release** | **No release GO**; signing/live/external qualification not claimed. |

## 4. Active lanes at 1ee68220

**w512** — this CP-336 checkpoint/README (docs-only commit) and the final R01 source-manifest refresh (separate `reports/evidence/` commit; reports are excluded from the manifest so the recorded tree hash stays valid). No other lane is active at this base.

## 5. Limits

- This is a **documentation snapshot** of merged handoffs plus direct tree/git checks and focused test reruns at `1ee68220`; it is not a new independent audit. The full workspace suite was **not** rerun at this base; the last full baselines are historical and are not green claims.
- Focused reruns at `1ee68220` cover only the listed test files on this one host/day: ledger validation, ledger consistency, w504 status-fix, w509 independent validation and the default H08 validation (live Chromium wrapper skipped). The opt-in live runs and full local-runtime runs quoted above are the cited w504/w507/w509 handoff results at their bases, not reruns at this base.
- **R01 remains known red at this docs commit**; its final refresh and stats/digest are recorded only by the following evidence-only commit, not in these docs. No final full-suite green claim is made.
- Ledger and validation-pin results are docs/evidence verification: w511 re-derives counts, ancestry, paths and pins from the merged ledger/evidence; no fix, browser suite or full suite was rerun for it. Its pins are exact only for `52e37dae` plus its validation-only commit.
- `W509-O1`/`W509-O2` are Low browser-side defense-in-depth residuals; the digest is not recomputed in the browser (the route recomputes). No route/adapter/evaluator source changed in this lane.
- Help content is unreviewed; R05/R02/qualification/W378 values are latest recorded merged evidence, not fresh live qualification. No GO, real qualification day, live credential, external access or signing/notarization is claimed.
