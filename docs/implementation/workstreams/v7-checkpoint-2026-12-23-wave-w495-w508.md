# V7.1 checkpoint CP-335 — merged state at main 01662fbb (wave w495–w508)

> **Status:** DOCUMENTATION ONLY — evidence snapshot for checkpoint CP-2026-12-23-335 at main `01662fbbe4281c3ff16058169af1d377c9accb04`, superseding CP-2026-12-23-334 at `4dc52504`. No source, test or ledger file changed; no merge, rebase or push.
> **Task:** SW-508 / P0-12 · **Branch:** `swarm/v7-checkpoint-readme-cp335` · **Worktree:** `.worktrees/worker-508-checkpoint-335` · **Base/main:** `01662fbbe4281c3ff16058169af1d377c9accb04`
> **Timeline:** tree `tree-5b69afa374319480` · task **SW-508 / P0-12**
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Inputs read:** CP-334, `README.md`, first-parent history since `4dc52504`, and merged handoffs for w491, w492, w495, w498, w499, w500, w502, w503, w505 plus the CP-334 handoffs it carries (w489, w490, w494, w496).
> **Labels:** MERGED · FIXTURE_TESTED · INDEPENDENT_FIXTURE_TESTED where the cited handoff says so; **no live qualification, no release GO**.

## 0. Base note — main advanced from 4dc52504 to 01662fbb

CP-334 (w501) was merged as `428696fa`; CP-335 supersedes it at base `01662fbb` and carries the earlier merged state rather than re-auditing it. Ten first-parent merges since `4dc52504`:

| Order | Merge | Task | Work commit | What |
|---:|---|---|---|---|
| 1 | `88631d50` | w492 | `9c98abd5` | ledger follow-up 4 — 70 rows 52/10/8; W490-F1..F4 fixed; new Medium OPEN W480-F1 |
| 2 | `428696fa` | w501 | `bd6afd5c` | CP-334 docs at `4dc52504` (superseded here) |
| 3 | `3f7461c2` | w495 | `98abb561` | independent update signing-gate validation — 8 tests PASS |
| 4 | `bccf034e` | w499 | `1cec2c5e` | UI low cleanup — W477-O1/O2, W469-O1 |
| 5 | `2eebef43` | w491 | `f312269e` | independent Project Health UI Chromium audit — 2 tests PASS |
| 6 | `d419931a` | w498 | `0808fe9b` | ledger-validation pins at `88631d50` — 10+7 tests |
| 7 | `063a40b6` | w502 | `7eb61796` | ledger follow-up 5 — 70 rows 53/12/5 |
| 8 | `725cb77c` | w500 | `4949a26f` | independent H08 inventory validation — 9 always-on + 1 opt-in live test |
| 9 | `0ae7dadb` | w505 | `0cb6cb8a` | final ledger-validation pins at `063a40b6` — 10+7 tests |
| 10 | `01662fbb` | w503 | `95b6d940` | independent UI low-cleanup validation — 8 tests PASS |

## 1. Verification state at 01662fbb

| Check | Result |
|---|---|
| Full workspace suite | **Not rerun at 01662fbb.** Last full baseline is CP-333 at `0c0ee759`: **26 workspaces · 4602 tests · 4521 pass · 6 fail · 75 skipped**, exit 1; CP-332 at `5085e4bf`: **4589 · 4511 · 3 · 75**. Neither is a green claim for this base. w495's full run at its own base `a823ff34` (including its 8 new tests) was **4610 · 4527 · 8 · 75**: all 8 failures were pre-existing at `a823ff34` (2 w487 anchor pins, 1 R01, 5 stale R05 pins); the later w494/w496 refreshes addressed the stale help-anchor and R05 pin groups, R01 remains. |
| Local-runtime package at `bccf034e` (w503) | **2505 tests · 2422 pass · 10 fail · 73 skipped**; the 10 failures were 9 ledger-validation pins (fixed by w498/w505 → 10+7 green) and the R01 branch guard. Not a green claim for `01662fbb`. |
| Focused reruns at 01662fbb (this checkpoint) | ledger validation **10/10**; ledger consistency **7/7**; w495 signing-gate validation **8/8**; w503 UI validation **8/8**; w487 anchors **6/6**; w491 default **1 pass / 1 opt-in skipped**. |
| Known red 1 — R01 | `v10-r01-real-source-manifest` **6 tests → 5 pass / 1 fail**: the `main` branch guard fails on this topic branch. A read-only probe (same builder, no file written) shows the recorded source manifest is stale: **1521 files / 49,761,445 B** at `af52946e` vs **1673 files / 54,809,044 B** now (152 added, 32 changed, 0 removed, 170 commits since). Final refresh pending. |
| Known red 2 — w500 pin | `v10-h08-help-ui-inventory-validation` **10 tests → 8 pass / 1 fail / 1 skipped**: its recorded `pinnedInputs.v3ClientSha256` is the pre-w499 hash `394c5969…`; the current `v3-client.js` after w499 is `dc12b5cc…`. **w507 active.** |
| Help coverage gate | Still **RED** (unchanged): 18 critical articles unreviewed, 0/18 independent, benchmark `reviewed=false` (262 queries), `reviewed:false`. |
| App size and wiring | `apps/local-runtime/src/app.js` is **16276 lines / 998704 bytes**. `pluginHealthRoute` and `projectGraphRoute`: **0 references** in `app.js` — still unwired. Project health is wired through `v7ProjectHealthWiring.js` plus the owner UI. |
| Secret scan | Passed on the staged doc-only tree: **1994 tracked text files · 0 findings** (current tree only). |

## 2. Merged state by workstream

### 2.1 HIGH_FINDINGS ledger — w492 follow-up 4, w502 follow-up 5, w498/w505 pins

`w492` (work `9c98abd5`, merged `88631d50`) refreshed the ledger from `3dd1b201` to `5085e4bf` at **70 rows — 52 FIXED_VERIFIED · 10 PARTIAL · 8 OPEN** (High 16/7/2, Medium 34/3/6, Low 2/0/0), added the new Medium OPEN row `W480-F1`, and fixed **W490-F1..F4** (R05 progression prose, stale active lanes, `V10-R02-F01` date mismatch, W359 caveat). 7 tests; secret scan 1958 files / 0 findings.

`w502` (work `7eb61796`, merged `063a40b6`) is the final ledger refresh, from `5085e4bf` to `88631d50`:

| Severity | FIXED_VERIFIED | PARTIAL | OPEN | Total |
|---|---:|---:|---:|---:|
| High | 16 | 8 | 1 | 25 |
| Medium | 35 | 4 | 4 | 43 |
| Low (2 legacy named rows) | 2 | 0 | 0 | 2 |
| **Total** | **53** | **12** | **5** | **70** |

The three flips: **W378-G2** High OPEN → PARTIAL and **W378-G3** Medium OPEN → PARTIAL (w484 owner update signing gate only; CLI/direct engine ungated; releaseProvenance still ignores `teamIdentifier`), and **W480-F1** Medium OPEN → FIXED_VERIFIED (w488 + w496). **W378-G4 stays OPEN; the only open High row is `W350-R02-RESIDUAL`.** W490-F1..F4 remain fixed. 7 tests; secret scan 1977 files / 0 findings. The snapshot's metadata stays at base `88631d50`: its active-lane list and "w495 pending" wording predate the w495/w499/w491/w500 merges recorded below; w505 validated that snapshot, it did not refresh its content.

The pins:

| Run | Merge | Result |
|---|---|---|
| w498 pin refresh at `88631d50` | `d419931a` (`0808fe9b`) | ledger validation **10/10**, consistency **7/7**; ledger 70/52/10/8; 120 commits / 768 paths verified; 6 of 11 audit input pins re-pinned, 5 unchanged; negative controls retained |
| w505 final pin refresh at `063a40b6` | `0ae7dadb` (`0cb6cb8a`) | ledger validation **10/10**, consistency **7/7**; ledger 70/53/12/5 (High 16/8/1, Medium 35/4/4, Low 2/0/0); **139 distinct commits** (106 JSON tokens / 141 Markdown commit tokens), **793 path references / 206 distinct files**, 69 verification test files, 8 caveated rows; 3 of 11 input pins re-pinned, 8 unchanged; negative controls NC-1…NC-7 preserved and extended |

### 2.2 W378 update signing gate independent validation — w495 (merged `3f7461c2`, work `98abb561`)

Validation-only, three new files, **no source edits**; **8 tests · 8 pass · 0 fail · 0 skipped**. **0 new findings.**

- No trust: **503 `update_signing_unavailable`** on check/preview/apply before any engine effect, whole update-root snapshot unchanged; GET status stays 200 read-only; 9 invalid registries and invalid clock fail closed.
- Independently signed candidate accepted once through check → preview → apply; `app.js` 16276 lines, exactly 3 verify calls each before its engine call; 0 fetch.
- **24-case** source-candidate tamper matrix at check with exact codes and unchanged tree; **12 preview + 6 apply** staged manifest/envelope tamper cases; injected-clock expiry at apply; token survives refusals then applies.
- **Residual (case 8):** the direct `scripts/shall-updates.mjs` engine still accepts an unsigned candidate — **CLI/direct engine ungated, not a regression**. No production key/certificate; **W378-G2 and W378-G3 PARTIAL at the owner update routes only; W378-G4 OPEN**; no codesign/notarization/Authenticode.
- `SW-484` suite plus validation: 15/15. Its full run at base `a823ff34`: 4610 tests / 4527 pass / 8 fail / 75 skipped — all 8 pre-existing and later refreshed by w494/w496 except R01 (see §1).

### 2.3 UI low cleanup (w499, merged `bccf034e`) and independent validation (w503, merged `01662fbb`)

`w499` (`1cec2c5e`) changed only `v3-client.js`, matching tests and its handoff:

| Finding | Fix |
|---|---|
| **W477-O1** | An `unverified-package` payload claiming all-Verified without the real adapter's `help_packaging_unverified` contradiction is refused; the adapter-shaped capped `Mismatched`/`false` payload is accepted. |
| **W477-O2** | Zero checks and duplicate/empty check ids are refused; ≥1 unique non-empty check id is accepted (not fixed to 8/9). |
| **W469-O1** | Context Quality KPI shows **Current requirements observed / not observed** with no bold numeric zero; reported-0 subtext and honesty paragraph kept. |

W477 matrix **76 rows · 13 accept / 63 reject**; focused default 23 pass / 0 fail / 5 skipped; live gates: W477 8/8, CQ audit 2/2, release E2E 6/6, CQ E2E 6/6, original release validation 2/2; package run at its base `1ce9bd79`: **2489 tests · 2412 pass · 4 fail · 73 skipped** (the 4 pre-existing: 2 w487 anchor pins, 1 ledger-validation pin, R01 branch guard).

`w503` (`95b6d940`) is the independent validation at base `bccf034e`, **8 tests · 8 pass**: 30-row matrix **11 accept / 19 reject**; pre-fix sensitivity **11 of 19 boundary rejects accepted before, 0 after**; VM fail-closed state machine (one exact GET, stale cleared, alert, no badges, recovery); real adapter premise and real CQ route honesty (`currentRequirements: []`, `provenance.requirements.total: 0`); static anchors. Focused default (6 prior files + new): **36 tests · 31 pass · 0 fail · 5 skipped (opt-in)**; prior real-Chromium gates rerun PASS (W477 **8/8**, CQ validation 2/2, release validation 2/2, release E2E 6/6, CQ E2E 6/6). **No findings** against the fix; W469-O2 Info (RTL numeric typography) remains open. Its package run at `bccf034e`: 2505 / 2422 / 10 fail / 73 skipped (see §1). Limits: client-side shape validation, not payload authentication; self-consistent fabricated `packaged` Verified payload remains structurally indistinguishable.

### 2.4 H08 help inventory independent validation — w500 (merged `725cb77c`, work `4949a26f`)

New validation-only files: static + live. **9 always-on tests + 1 opt-in live wrapper** (default: 10 tests · 9 pass · 1 skipped at its base; with live: 10/10). Re-derived from raw rows: **931 controls / 893 hooked / 38 missing / 95.92% RED**; 74 surfaces (73 with controls, 69 with any hook), 261 expanded hook specs / 117 distinct helpIds, 98 `?` triggers; Project Health `<select data-v7ph-project>` is the 38th missing; fresh live Chromium rerun at `7afad40e` reproduced 931/893/38, 98 `?` and the negative control. Help state: `reviewed:false`, 23 articles / 18 critical, 0 have `verifiedAt`, independent review **0/18**, benchmark 262 `reviewed=false`. No dedicated Release Provenance / Context Quality content; no `?` trigger on the new controls; **SW-487-F1 Medium and SW-487-F2 Low stay OPEN**; F3 resolved by w494. **New Low `SW-500-F1` (open, docs):** inventory doc names `counts.missingBySurface`, which does not exist; use `inventory.surfaces[].missingHelpHooks` (sum 38) — **w507 active**.

### 2.5 Project Health UI independent audit — w491 (merged `2eebef43`, work `f312269e`)

Base `5085e4bf`; no source edits. **2 tests (static + opt-in live), live 2/2 PASS, default 1 pass / 1 skip.** Fresh Chromium over a temp runtime + loopback IdP: zero Project Health requests before selection/click (through one 15 s poll tick), selection alone sends nothing, exactly one zero-input GET to the listed project's path; real report/provenance/unknowns render read-only; wrong-project payload plus **14** dishonest-200 cases refused from a painted real report with recovery; real corrupt-state 503 clears stale and recovers; auth matrix, contrast (light 425 / dark 425, 0 violations), focus, ARIA, RTL/mobile, no external request. No new functional/authorization/read-only/fail-closed/layout/a11y defect. Findings:

- **W491-O1 Low (OPEN)** — browser checker validates field consistency but does not cross-check overall status against blocker reasons (or recompute the digest): a coherent healthy flip with blocker reasons and stale digest is accepted and painted as `healthy`. The route recomputes the digest, so this is a defense-in-depth gap only. **w504 active fix.**
- **W491-O2 Info** — an observer with project read grant gets route **200**, while the shared V7 Controls owner-only client gate hides the panel (0 UI requests); inherited w478 F3 policy, unchanged.

### 2.6 Checkpoint docs and carried CP-334 facts

- `w501` CP-334 docs at `4dc52504` (merge `428696fa`, work `bd6afd5c`), superseded by this CP-335.
- **Carried from CP-334 at `4dc52504` (not re-audited here):** w489 R02 design only — 3 proposed tables (`shall_account_security_state`, `shall_account_revocation`, `shall_account_security_audit`), **13 owner decisions**, no code/migration, exactly **2 `account_manifest_missing` blockers**, `W350-R02-RESIDUAL` OPEN; w490 ledger accuracy audit (10 tests, 69 rows 52/10/7) whose W490-F1..F4 were fixed by w492; w496 R05 final pins **36/36** (w417 8/8 · w434 13/13 · w436 6/6 · chain 9/9), **109/109** related, **48** fingerprints, `app.js` 16276 lines / 998704 bytes, **W480-F1/F2 fixed** with facts/digests unchanged; w494 H08 refresh 931/893/38/95.92% RED; w493 CP-332 at `0c0ee759` and w497 CP-333 at `4dc52504`; retained w496/w487/w484/w488/w481/w476/w477/w474/w478 merges (w487 anchors audit 6/6 independent read-only; w484 update signing gate; w488 R05 timestamp fix; w481 plugin-action boundary 9/9; w476 graph roots 10 tests; w477 release UI; w474 project-health wired revalidation 16/16; w478 Project Health owner UI).

## 3. Still blocked / undelivered at 01662fbb

| Gate | State |
|---|---|
| **R05 fault lab** | strict **fail: 3/9 scenarios · 11/31 criteria · 20 missing · 40 blocking blockers**; w417 also fail **(1/9 · 8/31 · 23 missing · 46 blockers)**; `faultLab` pure/unwired. Pin refresh is not a pass. |
| **R02 restore** | blocked with **exactly 2 `account_manifest_missing` blockers**; w489 design only, waiting on 13 owner decisions. |
| **Help H01–H08** | gate **RED: 18 critical unreviewed (0/18 independent review)**; H08 **931/893/38 (95.92% RED)** independently reproduced; SW-487-F1 Medium and F2 Low remain open; Low SW-500-F1 doc field pending w507. |
| **P0-12 real qualification** | **0 real qualification days** — fixture clocks only. |
| **W378-G2 / G3 / G4** | G2/G3 **PARTIAL at the owner update routes only** (w484; missing trust → 503; w495 independent PASS; CLI/direct engine and staged unsigned engine path still ungated); G4 OPEN; no production key, no codesign/notarization/Authenticode. |
| **Route wiring** | `pluginHealthRoute` and `projectGraphRoute`: **0 `app.js` references — unwired**; project-health route wired (via `v7ProjectHealthWiring.js`) + owner UI w478. |
| **Flags** | all opt-in V7/V10 runtime flags remain **default OFF**. |
| **Ledger** | final snapshot **70 rows — 53 FIXED_VERIFIED · 12 PARTIAL · 5 OPEN** at base `88631d50`; only open High `W350-R02-RESIDUAL`; validated by w505 pins; snapshot predates w495/w499/w491/w500 merges. |
| **Release** | **No release GO**; signing/live/external qualification not claimed. |

## 4. Active named lanes at 01662fbb

**w504** health UI status consistency fix (W491-O1) · **w507** H08 validation pin/doc refresh (w500 v3-client pin, SW-500-F1) · **w508** this checkpoint/README (docs only).

## 5. Limits

- This is a **documentation snapshot** of merged handoffs plus direct tree/git checks at `01662fbb`; it is not a new independent audit. The full workspace suite was not rerun at this base; the last full baselines are recorded and are not green claims.
- Focused reruns at `01662fbb` cover only the listed test files on this one host/day. **R01 source manifest and the w500 v3-client pin remain known red**; no full-suite total or green claim is inferred. The manifest probe is a read-only rebuild (same builder, historical `now`/channel) and was not committed.
- Ledger and validation-pin results are docs/evidence verification: w505 re-derives counts, ancestry, paths and pins from the merged ledger/evidence; no fix, browser suite or full suite was rerun for it. Its pins are exact only for `063a40b6` plus its validation commit, and the ledger snapshot stays at base `88631d50`.
- Help content is unreviewed; R05/R02/qualification/W378 values are latest recorded merged evidence, not fresh live qualification. No GO, real qualification day, live credential, external access or signing/notarization is claimed.
