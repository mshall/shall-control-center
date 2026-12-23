# V7 UI low cleanup independent validation — SW-503/P1-01/P1-08/H05/R05

> **Status:** INDEPENDENT_FIXTURE_TESTED — **PASS, no blocking findings against the fix.** W477-O1, W477-O2 and W469-O1 are independently confirmed fixed at base `bccf034e`; **no product source edits**.
> **Task:** `SW-503/P1-01/P1-08/H05/R05` · **Validated fix:** SW-499/P1-01/P1-08/H05 (`1cec2c5e5bae67fcc8f75f0945f1d02b392c5f13`, merged by `bccf034e4c850fb361b154cdea602517bb43e37e`)
> **Base:** `bccf034e4c850fb361b154cdea602517bb43e37e` · **Branch:** `swarm/v7-ui-low-cleanup-validation` · **Worktree:** `.worktrees/worker-503-ui-low-audit`
> **Timeline:** tree `tree-5b69afa374319480`, task `SW-503/P1-01/P1-08/H05/R05`
> **As Of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

**Verdict for the Lead:** the SW-499 client-side fixes hold under independent
fixtures. `v7CheckedReleasePayload` refuses an `unverified-package` payload
that claims an all-Verified result without the real adapter's
`help_packaging_unverified` contradiction, refuses zero checks and duplicate
check ids, accepts the adapter-shaped capped `Mismatched`/`false` result, one
unique check and nine unique checks, keeps the pure packaged Verified/true
control accepted, and keeps a source checkout at `Unknown`/`false`. The
Context Quality KPI reads exactly **Current requirements observed** /
**not observed**, contains no bold numeric zero, and preserves the reported-0
subtext and honesty paragraph while the real route reports
`currentRequirements: []` and `provenance.requirements.total: 0`.

## 1. Scope — NEW files only

| File | Content |
|---|---|
| `apps/local-runtime/test/v10-ui-low-cleanup-validation.test.js` | **NEW** — 8 independent `node:test` tests: static anchors, 30-row validator matrix, pre-fix sensitivity, VM fail-closed state machine, real adapter premise, real adapter/route CQ honesty. |
| `docs/implementation/workstreams/v7-ui-low-cleanup-validation.md` | **NEW** — this report. |
| `reports/evidence/v7-ui-low-cleanup-validation-2026-12-23.json` | **NEW** — machine-readable claims, test results, findings, limits and fingerprints. |

No existing file was modified in the validation commit. `sourceEditsByValidation: 0`.
No product source (`v3-client.js`, context-quality or release route/adapter),
existing test, existing evidence JSON, report, package, lockfile or migration
was edited. The full package run rewrote test-generated
`reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored to
its base content with `git checkout --` before staging and is **not** part of
the validation commit. No merge, rebase or push is part of this work.

## 2. Inputs read (read-only)

- `docs/implementation/workstreams/v7-ui-release-context-low-cleanup.md` (SW-499 report)
- `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` (W477-O1/O2, W469-O1 rows)
- `apps/local-runtime/src/v3-client.js` (validators, release view and CQ view, fixed source)
- `apps/local-runtime/src/releaseProvenanceAdapter.js` and `releaseProvenance.js` (real adapter/evaluator contract)
- `apps/local-runtime/src/contextQualityAdapter.js`, `contextQualityRoute.js`, `v7ContextQualityWiring.js`, and `packages/shall-product/src/contextManager.js`
- `apps/local-runtime/test/v10-p010-release-provenance-ui.test.js`, `v10-p010-release-provenance-ui-validation.test.js`, `v10-p010-release-ui-nested-forgery.test.js`, `v10-p010-release-ui-nested-forgery-validation.test.js`, `v10-p108-context-quality-ui.test.js`, `v10-p108-context-quality-ui-validation.test.js` (prior fix/validation tests)
- `apps/local-runtime/test/v7-p108-context-quality-adapter.test.js` and `v7-p108-context-quality-route.test.js` (adapter/route contract examples only)
- `git show 1cec2c5e^:apps/local-runtime/src/v3-client.js` (pre-fix source for sensitivity)
- `git diff 1ce9bd79..1cec2c5e -- apps/local-runtime/src/v3-client.js` (SW-499 fix)
- Rerun evidence written only under `/tmp/w503-evidence/` by the existing opt-in live gates.

## 3. Independent method

The new test file was authored from the route/evaluator contract and the
W477/W469 findings, not copied from the SW-499 regression test:

- **Contract-derived fixtures.** Checks satisfy `ok === (status === 'Verified')`;
  `report.status` equals the severity-max of the check statuses
  (`Verified 0 < Limited 1 < Unknown 2 < Mismatched 3 < Blocked 4`);
  `report.verified` requires `Verified`, `exactCandidateMatch` and
  `testReceiptVerified`; adapter contradictions cap the top-level verdict at
  `Mismatched`/`false`; a source checkout stays `Unknown`/`false` at both
  levels. Fixture timestamps and labels differ from the fix's tests.
- **30-row matrix, 11 accept / 19 reject**: positive controls (source
  Unknown/false, packaged Verified/true and other non-Verified statuses, one
  unique check, nine unique checks, adapter-shaped capped unverified package,
  extra contradiction, generic contradiction cap); W477-O1/O2 reject classes;
  unchanged cross-field guards (source Verified, missing exact-match evidence,
  top/report disagreement, uncapped contradiction).
- **Pre-fix sensitivity.** The same matrix runs against
  `git show 1cec2c5e^:.../v3-client.js`. The pre-fix validator accepts exactly
  the **11 marked W477-O1/O2 boundary rejects** and still accepts every
  positive control; after the fix **19 of 19 reject rows are refused**.
- **VM fail-closed state machine.** For each of those 11 newly closed reject
  shapes, a valid source view is established, the forged payload is returned
  by a mocked fetch, and the real `loadSettingsV7Release`/rendering path must
  produce: one exact zero-input GET, `release:null`, `releaseError.invalid`/
  `ui/unexpected-shape`, alert, no view/badges/check rows/stale text, then a
  later real payload recovers. Accepted capped and single-check payloads load
  and paint their own honest counts.
- **Real adapter premise.** `evaluateReleaseProvenanceFromObservations` with
  `runtimeKind:'unverified-package'` records
  `help_packaging_unverified`, returns top `Mismatched`/`false` with a nested
  `Unknown`/`false` evaluator report, 8 unique checks, and its route-shaped
  projection passes `v7CheckedReleasePayload`. `packaged` and `source-checkout`
  do not get the packaging contradiction.
- **Real CQ adapter and route handler.** A real persisted `ContextManager`
  document with a real entry is passed through `buildContextQualityBundle`,
  then the real `createContextQualityRouteHandler` with an owner session
  context. The 200 response has `report.currentRequirements: []`,
  `ignoredRequirements: []`, `provenance.requirements.total: 0`; the same
  response passes the VM validator and the real `loadSettingsV7Cq`/view path.
  The KPI slice is checked literally for `not observed` and no bold `0`, the
  subtext exact string, and the honesty paragraph.
- **Static anchors.** The SW-499 constant, zero-check guard, `checkIds` Set,
  packaging `some` predicate and literal CQ KPI markup are present; the old
  "Current prompt requirements observed" label is absent; one zero-input GET
  call site per on-demand route; CQ wiring passes `{}` inputs to the adapter.
- **Regression and real Chromium.** All six prior default release/CQ UI
  tests run alongside the new file, then the existing opt-in real-Chromium
  gates were rerun with evidence/screenshots redirected to `/tmp` so tracked
  evidence was not rewritten.

## 4. Verified claims (all PASS on base `bccf034e`)

| ID | Claim | Independent result |
|---|---|---|
| W503-C1 | W477-O1: an `unverified-package` all-Verified payload missing `help_packaging_unverified` is rejected; an unrelated contradiction, a bare string, a wrong-case code or the code only in `limitations` does not satisfy the rule; an adapter-shaped capped `Mismatched`/`false` payload is accepted. | **PASS** — 7 W477-O1 reject rows refused with `invalid`/`ui/unexpected-shape`; 3 accept controls accepted unchanged. A packaging contradiction that did not cap the verdict is also refused. |
| W503-C2 | W477-O2: zero checks and duplicate check ids are rejected; one unique check is the accepted lower bound (not fixed at 8/9); empty/non-string ids stay refused. | **PASS** — zero checks refused for packaged Verified and capped unverified package; duplicates refused adjacent/non-adjacent/2-check/mixed-status; one unique check and nine unique checks accepted and rendered (`1 of 1`, `Checks — 9`); old empty/non-string guards still reject. |
| W503-C3 | Source checkout `Unknown`/`false` is unchanged; packaged `Verified`/`true` remains valid; existing cross-field guards and generic contradiction cap still hold. | **PASS** — source 8-check Unknown/false accepted and renders 1 Verified of 8, never "Verified by server"; packaged 8-check Verified/true accepted and renders 8 of 8; source top Verified, missing exactCandidateMatch, top/report mismatch and uncapped contradiction reject. |
| W503-C4 | Pre-fix sensitivity: the pre-SW-499 validator accepts exactly the newly closed W477-O1/O2 shapes. | **PASS** — pre-fix accepted **11 of 19** expected-reject rows, exactly the 11 marked boundary rows; all 19 rejected after. The pre-fix validator accepted all 11 positive controls, so rejection was not widened. |
| W503-C5 | Rejected boundary payloads fail closed in the live UI state machine and accepted payloads still paint. | **PASS** — for all 11 sensitive rejects: one exact GET (path, GET, body null), stale source view cleared, no badge/check row, invalid alert, no qualification claim, `releaseError.kind:invalid`/`code:ui/unexpected-shape`; real recovery and accepted capped/one-check loads render honestly. |
| W503-C6 | The real adapter's contract matches the new requirement. | **PASS** — real `evaluateReleaseProvenanceFromObservations` on minimal `unverified-package` observations: contradiction `help_packaging_unverified`, top `Mismatched`/`false`, report `Unknown`/`false`, 8 unique checks; route-shaped projection accepted by `v7CheckedReleasePayload`; `packaged` and `source-checkout` do not get the contradiction. |
| W503-C7 | W469-O1: the CQ KPI wording is exactly "not observed", no bold numeric zero, the reported-0 subtext and honesty paragraph remain, and the real route reports `currentRequirements` 0 honestly. | **PASS** — real `buildContextQualityBundle` + real route handler (real persisted ContextManager state) returns `currentRequirements: []`, `ignoredRequirements: []`, `provenance.requirements.total: 0`; VM load/render: `Current requirements observed` + `<strong>not observed</strong>` + `Route does not observe currentRequirements (reported 0) · ignored 0 · provenance.requirements.total 0`; no bold `0`; old label absent; honesty paragraph preserves `currentRequirements is not observed` and `(reported 0; provenance.requirements.total 0)`. A synthetic `reported 2` variant still says `not observed`. |
| W503-C8 | Prior forged/release/CQ UI tests still pass (default and opt-in real Chromium). | **PASS** — focused default: **36 tests, 31 pass, 0 fail, 5 skipped** (5 opt-in live tests); live reruns: W477 nested-forgery **8/8**, CQ validation **2/2**, release provenance UI validation **2/2**, release provenance UI E2E **6/6**, CQ UI E2E **6/6**. |
| W503-C9 | Package suite and secret scan are executed; pre-existing failures are separated from this validation. | **PASS (with pre-existing failures)** — `apps/local-runtime` package: **2505 tests, 2422 pass, 10 fail, 73 skipped**; the same 10 failing names occur with the new test file moved out (9 in `v10-high-findings-ledger-validation.test.js`, 1 `v10-r01-real-source-manifest.test.js` branch guard). Secret scan PASS (0 findings; count in the evidence JSON). |

## 5. Verification results

| Check | Command (from worktree root) | Result |
|---|---|---|
| New independent test | `node --test --test-reporter=spec apps/local-runtime/test/v10-ui-low-cleanup-validation.test.js` | **8 tests · pass 8 · fail 0 · skipped 0 · exit 0** · matrix 30 rows **11 accept / 19 reject**, 0 failures; pre-fix **11 of 19** reject rows accepted before, **0** after |
| Focused default suite (6 prior files + new) | `node --test --test-reporter=spec` on `v10-p010-release-provenance-ui.test.js`, `v10-p010-release-provenance-ui-validation.test.js`, `v10-p010-release-ui-nested-forgery.test.js`, `v10-p010-release-ui-nested-forgery-validation.test.js`, `v10-p108-context-quality-ui.test.js`, `v10-p108-context-quality-ui-validation.test.js`, `v10-ui-low-cleanup-validation.test.js` | **36 tests · pass 31 · fail 0 · skipped 5 · exit 0** (the 5 skips are the opt-in live tests) |
| W477 real-Chromium gate (existing, rerun) | `SHALL_V7_P010_RELEASE_UI_NESTED_FORGERY_VALIDATION=1` on `v10-p010-release-ui-nested-forgery-validation.test.js` (evidence/screenshots → `/tmp/w503-evidence/`) | **8/8 pass · 13.24 s** · matrix **76 (13 accept / 63 reject)**; **9/9** emulated forged classes → invalid alert, 0 view/0 badges, stale cleared, recovery; packaged Verified control accepted; contrast **195 light / 195 dark**, **9 targets / 0 under 24**, mobile/RTL no overflow, 0 unresolved ARIA refs / 0 nameless controls |
| W469 CQ real-Chromium audit (existing, rerun) | `SHALL_V10_P108_CONTEXT_QUALITY_UI_VALIDATION=1` on `v10-p108-context-quality-ui-validation.test.js` (→ `/tmp/w503-evidence/`) | **2/2 pass · 22.01 s** · real route 200 with `currentRequirements` **0**, provenance total **0**, a real prompt requirement exists (`promptRequirementObservedByServerReader:1`), `digestVerified:true`; KPI `not observed`; verdict names only the open Info W469-O2 |
| Release provenance UI validation (existing, rerun) | `SHALL_V10_P010_RELEASE_UI_VALIDATION=1` on `v10-p010-release-provenance-ui-validation.test.js` (→ `/tmp/w503-evidence/`) | **2/2 pass · 28.74 s** |
| Release provenance UI E2E (existing, rerun) | `SHALL_V10_P010_RELEASE_UI_E2E=1` on `v10-p010-release-provenance-ui.test.js` (→ `/tmp/w503-evidence/`) | **6/6 pass · 6.39 s** |
| Context Quality UI E2E (existing, rerun) | `SHALL_V10_P108_CONTEXT_QUALITY_UI_E2E=1` on `v10-p108-context-quality-ui.test.js` (→ `/tmp/w503-evidence/`) | **6/6 pass · 6.16 s** |
| Full local-runtime package | `npm test --workspace apps/local-runtime -- --test-reporter=dot` | **2505 tests · 2422 pass · 10 fail · 73 skipped · exit 1 · 102.71 s** — all 10 failures pre-existing at base: 9 in `v10-high-findings-ledger-validation.test.js`, 1 in `v10-r01-real-source-manifest.test.js` ("must be checked on main" branch guard); identical names with the new file moved out |
| Secret scan | `npm run secret-scan` | **PASS — 0 findings** (current tree including the three new files; exact scanned count in the evidence JSON) |

The package run is **not green** at this base. It is not presented as green:
the 10 failures are the existing ledger-validation pins and the main-branch
manifest guard; they are unrelated to the release/context UI slice and were
reproduced without the new test file. The new file's 8 tests pass inside the
2505-test package run.

## 6. Findings

**No blocking, medium, high or new low findings against the SW-499 fix.**

| ID | Severity | Status | Finding |
|---|---|---|---|
| — | — | — | None against W477-O1, W477-O2 or W469-O1 within the stated scope. |

Non-blocking observations and pre-existing limits (not defects introduced by
SW-499):

- The release validator remains **client-side shape validation defense-in-depth**, not payload authentication. A fully self-consistent fabricated `packaged` payload with at least one unique check id, `Verified`/`true`, exact-match and test-receipt flags, and all checks `Verified` is still structurally indistinguishable from an honest Verified payload. That is the pre-existing W477/W499 limit and is not closed by this validation.
- Check-id uniqueness is exact string equality. A hypothetical `unverified-package` payload remains bound to the real adapter's `help_packaging_unverified` code only as a required contradiction record; the validator does not inspect package files, receipts or signatures.
- The two package-suite failure groups are pre-existing ledger/report pin drift and a branch guard, not caused by SW-499. The full workspace suite (all `packages/*`) was not run; only the full `apps/local-runtime` package, the focused release/CQ suites, the existing opt-in Chromium gates and the secret scan were run.
- W469-O2 (RTL bidi numeric typography, Info) remains open; this validation checks only the W469-O1 wording. The existing live audit verdict still names it as the one open Info observation.
- The new test file has **no browser gate**. Real-Chromium evidence is from rerunning the prior opt-in gates, not from a new browser audit authored by W503.
- The full runtime baseline includes 10 failures; W499's earlier report recorded 4 at its pre-merge base. The difference comes from later merged ledger work at `bccf034e`, and the validation reproduces the 10 with the new file removed. No source or ledger edit was made here.

## 7. Limits

- Pure VM/static independent tests plus rerun existing real-Chromium gates;
  no new browser test, no live provider/model, no owner data, no external
  network, no production path or credential was used.
- The 30-row matrix is a focused W499 boundary matrix, not a replacement for
  the prior 76-row W477 matrix; the prior 76-row matrix was rerun and passed
  8/8 live.
- Pre-fix sensitivity uses `1cec2c5e^` source from git history (read-only
  `git show`); the test skips only if that history is unavailable.
- The `v10-high-findings-ledger-validation.test.js` / `real-source-manifest`
  failures are reported as pre-existing and were not fixed (source-edit
  prohibition).
- Evidence JSON is a snapshot of fingerprints at base `bccf034e`; it is not a
  CI gate and becomes stale if later commits touch the referenced files.
- The validation commit SHA is reported by the worker to the Lead and is not
  embedded in the new files themselves (self-referential hash).
