# V7 UI low cleanup — W477-O1/O2 and W469-O1

**Status:** FIXTURE_TESTED — focused default tests and opt-in real-Chromium gates pass; not an independent re-audit, not a release qualification.
**Task:** SW-499/P1-01/P1-08/H05
**Branch:** `swarm/v7-ui-release-context-low-cleanup` · **Base:** `1ce9bd7991508fca1b86f6f34e069569c26c417b`
**Worktree:** `.worktrees/worker-499-ui-low-cleanup`
**As of:** 2026-12-23 (Asia/Dubai)

## 1. Scope and result

Only `apps/local-runtime/src/v3-client.js`, the matching always-run/live tests, and this workstream doc changed. `app.js`, help content, `v3-style.css`, the ledger and evidence JSON files were not changed.

| Finding | Before | After |
|---|---|---|
| **W477-O1** | A self-consistent `runtimeKind: 'unverified-package'` payload with `Verified`/`true` at the report and top level and no contradictions was accepted. | `unverified-package` must carry the real adapter's `help_packaging_unverified` contradiction. Its absence, or an unrelated contradiction such as `signing_claim_conflict`, is refused. The real adapter-shaped payload stays consistent: report `Verified`/`true` capped by the contradiction at top-level `Mismatched`/`false`; a payload capped to `Blocked` also stays consistent. |
| **W477-O2** | `report.checks: []` and duplicate check ids were accepted when the rest of the report agreed. | A valid report requires at least one check and unique, non-empty string check ids. `>=1` unique check with consistent verdict is accepted (not restricted to exactly 8/9). |
| **W469-O1** | The Context Quality KPI showed the label "Current prompt requirements observed" above a bold `0`, although the route does not observe current requirements. | The KPI now shows **Current requirements observed** with the prominent value **not observed**, and the subtext says **Route does not observe currentRequirements (reported 0)**. The raw reported count, ignored count, provenance total and existing honesty paragraph remain visible. |

Prior contracts preserved: a source checkout is still accepted only as `Unknown`/`false` at both levels; the W454-F1 forged nested report and all prior W477 rejected classes still fail closed; the pure packaged `Verified`/`true` fixture (8 unique checks, exact candidate match, verified test receipt, no contradictions) remains accepted; no release claim/action or request surface was added.

## 2. Implementation notes

- `v7CheckedReleasePayload` now has a named `V7_RELEASE_PACKAGING_CONTRADICTION = 'help_packaging_unverified'`.
- It rejects `raw.report.checks.length === 0` and tracks ids in a `Set` to reject duplicates.
- For `runtimeKind === 'unverified-package'`, it requires a record contradiction with that exact code before the existing derived-status/derived-verified checks cap and clear the verdict. The generic `ui/unexpected-shape` fail-closed error path is unchanged.
- `v7CqViewHtml` replaced the numeric requirements KPI value with a literal `not observed` value. The honesty paragraph, reported number, ignored number and provenance total are unchanged.

## 3. Test updates

- **W477 matrix:** original 72 rows are unchanged (**13 accept / 59 reject**). Four expected-reject rows were added in the new `runtime-kind-and-check-identity` group: unverified-package `Verified` with no contradiction; unverified-package `Verified` capped by an unrelated contradiction; zero checks; duplicate check ids. Current matrix is **76 rows: 13 accept / 63 reject**.
- **W477 residual observation test** now asserts the former lows are refused, and adds positive controls for the capped unverified-package payload and a one-unique-check payload.
- **W477 opt-in Chromium gate** now includes three additional emulated forged responses for the O1/O2 shapes; it asserts no view, 0 badges, invalid alert, stale content cleared and recovery for all nine forged cases.
- **Release UI tests** add direct validator assertions for the new checks and keep the existing pure packaged-Verified positive control.
- **Context Quality tests** assert the exact KPI value is `not observed`, no bold `0` is present, and the subtext/label/reported number remain honest. The W469 audit finding metadata records W469-O1 as fixed in W499; the Info RTL observation W469-O2 is unchanged and open.

## 4. Verification

Commands were run from the worktree root on Node v24.15.0, darwin arm64; opt-in evidence/screenshots were redirected to `/tmp` so tracked evidence files were not rewritten.

| Check | Result |
|---|---|
| Focused default: `node --test --test-reporter=spec` over `v10-p010-release-provenance-ui.test.js`, `v10-p010-release-provenance-ui-validation.test.js`, `v10-p010-release-ui-nested-forgery.test.js`, `v10-p010-release-ui-nested-forgery-validation.test.js`, `v10-p108-context-quality-ui.test.js`, `v10-p108-context-quality-ui-validation.test.js` | **23 pass, 0 fail, 5 skipped** (the five opt-in live tests). |
| W477 live gate: `SHALL_V7_P010_RELEASE_UI_NESTED_FORGERY_VALIDATION=1` on the nested-forgery validation test | **8/8 tests pass** (25.6 s). Matrix 76 rows, **13 accept / 63 reject**, all pass. Pre-fix sensitivity: **53 of 63** expected-reject rows accepted by `b6d4f358^`, 10 already rejected, **0 accepted after**. Nine emulated forged classes → invalid alert, **0 view, 0 badges**, stale cleared, focus returned, real read recovered. Pure packaged Verified control accepted. Light and dark contrast probes both 195 checked, 0 failures; targets 9 checked / 0 under 24; mobile and RTL no overflow; 0 unresolved ARIA refs / 0 nameless controls. |
| Context Quality live audit: `SHALL_V10_P108_CONTEXT_QUALITY_UI_VALIDATION=1` | **2/2 tests pass** (26.6 s). Real route still reports `currentRequirements: 0` and provenance total 0; KPI innerText is `Current requirements observed` / `not observed` / `Route does not observe currentRequirements (reported 0) · ignored 0 · provenance.requirements.total 0`; honesty paragraph unchanged; prior forged-200, real corrupt-state 503, owner/non-owner, contrast/a11y/RTL/mobile checks pass. Verdict names the one remaining open Info observation (W469-O2). |
| Release provenance UI live E2E: `SHALL_V10_P010_RELEASE_UI_E2E=1` | **6/6 tests pass** (11.4 s), including the real-Chromium source `Unknown`/`false`, on-demand GET and a11y flow. |
| Context Quality UI live E2E: `SHALL_V10_P108_CONTEXT_QUALITY_UI_E2E=1` | **6/6 tests pass** (8.3 s). |
| Original release provenance UI validation: `SHALL_V10_P010_RELEASE_UI_VALIDATION=1` | **2/2 tests pass** (28.3 s), prior forged/pre-fix/a11y flow intact. |
| Package suite: `npm test --workspace apps/local-runtime -- --test-reporter=dot` | Exit 1: **2489 tests, 2412 pass, 4 fail, 73 skipped**. The same four tests fail with these changes stashed at this base: two `v10-help-new-ui-anchors-audit.test.js` count pins (261 vs 260), one `v10-high-findings-ledger-validation.test.js` evidence byte-length pin (57824 vs 50906), and the `v10-r01-real-source-manifest.test.js` "must be checked on main" branch guard. None is in the touched release/context files. The package run rewrote tracked `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; that test-generated change was reverted. |
| Secret scan: `npm run secret-scan` | **PASS: 1974 tracked text files, 0 findings** (current tree only, after staging the five changed files and this doc). |

## 5. Limits

- This remains **client-side shape validation defense-in-depth**, not payload authentication. A dishonest same-origin response with a self-consistent fully fabricated `packaged` payload, at least one unique check id, `Verified`/`true`, exact-match and test-receipt flags, and all checks Verified is still structurally indistinguishable from an honest Verified payload. No new signing/notarization, release qualification or G1 closure is claimed.
- The new O1 rule is tied to the real adapter contract (`help_packaging_unverified` for `unverified-package`); it does not inspect package files, signatures or receipts.
- W469-O2 (RTL mixed-direction numeric typography) is Info and remains open; W499 changes wording only.
- W477 live verification is headless Chromium over a temp runtime and loopback IdP; it is fixture-tested evidence, not a release qualification or screen-reader/translation certification.
- The focused default/live tests are fix-commit tests, not an independent post-fix audit. The ledger and `reports/evidence` artifacts were not refreshed in this scoped slice, so their recorded W477 matrix counts remain the prior 72-row snapshot.
