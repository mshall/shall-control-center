# V7.1 P0-10 / G1 — W468 fix for W454-F1: reject a forged nested evaluator report in the Release Provenance UI

**Status:** **BUILT · FIXTURE_TESTED — W454-F1 FIXED; live Chromium gate PASS.** The client payload validator now refuses a nested-report-only forgery (top-level stays source-checkout Unknown/false while `report.status`/`report.verified` and all checks are flipped to Verified), clears any previous live view and paints the invalid-payload alert with no badges. The honest source-checkout payload (8 checks, only `database` Verified) is preserved. Not merged; the Lead integrates. Not a release qualification.
**Branch:** `swarm/v7-p010-release-ui-nested-forgery-fix` · **Base:** `25413db8` · **Worktree:** `.worktrees/worker-468-release-ui-forgery`
**Task:** `SW-468/P0-10` · **Timeline tree:** `tree-5b69afa374319480` (no leaf id supplied by the Lead)
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64

> **Evidence label:** FIXTURE_TESTED (default VM tests) + independent live Chromium gate PASS (emulated forged responses only). No real installer, packaged candidate, codesign/notarytool, owner data, credential, external network or release GO is involved.

## 1. Finding fixed (W454-F1, low, open in the w454 handoff)

The w454 independent validation recorded that `v7CheckedReleasePayload` checked
only the top level for a source checkout:
`if (raw.runtimeKind === 'source-checkout' && (raw.status !== 'Unknown' || raw.verified !== false)) return bad();`
It then shape-checked `report.status`, `report.verified` and each check's
`status`/`ok` without cross-checking them. A response that kept
`runtimeKind:'source-checkout'`, `status:'Unknown'`, `verified:false` but flipped
the nested evaluator report to `Verified`/`verified:true` with all 8 checks
`Verified`/`ok:true` was accepted and painted 9 "Verified" badges (green
"Evaluator report status Verified", "Checks Verified 8 of 8"). The authoritative
top-level KPI stayed Unknown, but the page contradicted its own honesty line.

This branch fixes that client-side defense-in-depth gap. **This handoff supersedes
the open W454-F1 entry in `docs/implementation/workstreams/v7-p010-release-provenance-ui-validation.md`
and its evidence JSON (those historical validation artifacts are left unchanged
by this slice).** It also supersedes the w439 assertion at
`apps/local-runtime/test/v10-p010-release-provenance-ui.test.js:702` (test title
"...status-only wording is left to the server"), which previously accepted
`status:'Verified'`, `verified:false` with a `Verified`/`verified:true` report.
The Lead approved that one-line assertion update (option (a), 2026-12-23) because
the same payload painted the green nested Verified badge.

## 2. Files changed (scoped)

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | **MODIFIED** — `v7CheckedReleasePayload` cross-field invariants + `V7_RELEASE_STATUS_RANK` / `v7ReleaseWorstStatus` helper. No renderer, layout, CSS, route, app.js or request changes. |
| `apps/local-runtime/test/v10-p010-release-ui-nested-forgery.test.js` | **NEW** — 4 always-run fake-fetch VM tests over the real `v3-client.js` source (no browser, no opt-in gate). |
| `apps/local-runtime/test/v10-p010-release-provenance-ui.test.js` | **MODIFIED (minimal, Lead-approved scope exception)** — the one line-702 assertion + 2-line comment; no other assertion weakened. |
| `apps/local-runtime/test/v10-p010-release-provenance-ui-validation.test.js` | **MODIFIED (minimal)** — nested-forgery probe now asserts rejection (view false, invalid alert, 0 badges/check rows, cleared stale KPI text, initial button label) and records `W454-F1` as `fixed`; no other check changed. |
| `docs/implementation/workstreams/v7-p010-release-ui-nested-forgery-fix.md` | **NEW** — this handoff. |

`git diff --stat` (tracked): source 3 files. No `app.js`, route, adapter, styles,
w454 validation doc/evidence/screenshots, or any other file was edited. The live
gate was run with `SHALL_V10_P010_RELEASE_UI_VALIDATION_EVIDENCE` and
`..._SCREENSHOT_DIR` pointed at `/tmp/w468-live` so the tracked w454 evidence and
screenshots were not modified.

## 3. Validator invariants added (route-contract mirror, fail closed)

All added checks return the same `v7ShapeError('Release provenance')` (`kind:'invalid'`,
`code:'ui/unexpected-shape'`), so an offending 200 clears `ui.release`/`ui.releaseLoadedAt`
and shows only the alert. The original source-checkout top-level guard line is
unchanged (w454's static contract regex still matches).

1. **Check verdict consistency.** For every check:
   `check.ok === (check.status === 'Verified')`. Unknown/Limited/Mismatched/
   Blocked checks must be `ok:false`; only Verified checks are `ok:true`.
2. **Report status is the worst check status.** `report.status` must equal the
   severity-max of `report.checks[].status` using the evaluator's rank
   `Verified 0 < Limited 1 < Unknown 2 < Mismatched 3 < Blocked 4`.
3. **Verified requires verified:true.** `report.status === 'Verified'` requires
   `report.verified === true`, and top-level `status === 'Verified'` requires
   `verified === true`. `report.verified === true` additionally requires
   `report.status === 'Verified'` plus `exactCandidateMatch === true` and
   `testReceiptVerified === true` (the evaluator's own defensive double-check).
4. **Top-level is derived from the nested report + contradictions, never
   independent of it.** Expected top-level status = `report.status`, except that
   an adapter contradiction caps it at `Mismatched` when the report status is
   less severe than Mismatched. Expected top-level `verified = report.verified === true && contradictions.length === 0`.
   Both must match exactly. This rejects any top-level upgrade/downgrade that
   the real route cannot produce, for *any* `runtimeKind`, while preserving the
   real contradiction cap (packaged report Verified/true → top-level
   Mismatched/false + contradictions accepted).
5. **Source checkout stays Unknown/false at both levels.**
   `runtimeKind === 'source-checkout'` requires top-level
   `status:'Unknown'`/`verified:false` **and** `report.status:'Unknown'`/
   `report.verified:false`. The valid route shape (8 checks, only `database`
   Verified, 7 remedies, missing records/fields, Unknown/false) is accepted and
   rendered unchanged.
6. Existing shape/type/date/schema/array checks remain unchanged.

The check and report invariants are derived from the real evaluator in
`packages/shall-product/src/releaseProvenance.js` (`buildCheck` sets
`ok:status==='Verified'`; `worstStatus(checks)`; `verified = status==='Verified' && allRolesMatchInstalled && receiptVerified`)
and the adapter in `apps/local-runtime/src/releaseProvenanceAdapter.js` (contradictions cap status at
Mismatched and force `verified:false`; the report stays the unmodified core result).

## 4. New test — `v10-p010-release-ui-nested-forgery.test.js` (4 tests, always run)

The test loads the real `v3-client.js` slice in a Node VM (same technique as
w439, minimal fetch/DOM stubs — no Chromium) and drives the real
`v7CheckedReleasePayload`, `loadSettingsV7Release`, `settingsV7Ui`,
`v7ReleaseSectionHtml` and `v7ReleaseViewHtml`.

| Test | Covers |
|---|---|
| W454-F1 regression | Load valid source payload → prior view exists; serve top-level source-checkout Unknown/false with report Verified/true + all 8 checks Verified/ok → validator `invalid`; `loadSettingsV7Release()` returns false after exactly one GET (`/api/v1/v7/release/provenance`, no body); `ui.release:null`, `releaseLoadedAt:null`, `releaseError.kind:'invalid'`; section HTML has `data-v7release-error="1"` + `role="alert"` + "Unexpected runtime response", button "Check release provenance", **no** view/badges/check rows/KPIs/"Verified by server"/old check text/"Captured at"; a later real payload recovers to the Unknown view. |
| Honest source-checkout preserved | Validator accepts the real Unknown/false payload and returns it unchanged; render shows 1 of 8 Verified (only `database`, `ok:true`), the other 7 Unknown/`ok:false`, 7 remedy items, "Not verified"; exactly one Verified badge. |
| Top-level ↔ report agreement (any runtime kind) | Accepts honest source Unknown/false, packaged Verified/true, packaged Blocked/false, and the contradiction-capped packaged Mismatched/false; refuses packaged top-level Unknown/false over report Verified/true, status Verified with top-level verified:false, top-level Verified/true over an Unknown/false report, a capped payload staying top-level Verified/true, Verified/false or Mismatched/true, a source checkout with contradictions capped to Mismatched, top-level Limited vs report Unknown, and source-checkout top-level Verified/true. |
| Check `ok` + aggregate + flags | Refuses Unknown check ok:true, Verified check ok:false, Limited check ok:true, report.status Verified with a non-Verified check, report.status Unknown with all checks Verified, report.status Verified with report.verified:false, report.verified:true without exactCandidateMatch, report.verified:true without testReceiptVerified, report.status Unknown with report.verified:true; accepts consistent packaged Blocked/false. |

w454 validation probe update: the nested forgery is now asserted rejected
(`accepted:false`, `rejected:true`, `errorKind:'invalid'`, `hasAlert:true`,
`verifiedBadges:0`, `checkStatuses:[]`, empty status/state KPI text, button
"Check release provenance"); the live evidence records `W454-F1` status `fixed`
and `evidence.status = "INDEPENDENT_FIXTURE_TESTED — PASS (W454-F1 nested-report forgery fixed by W468); ..."`.

## 5. Commands and results

Run from the worktree root (Node v24.15.0).

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v10-p010-release-ui-nested-forgery.test.js` | **4 tests · 4 pass · 0 fail** (~0.15 s) |
| `node --test --test-reporter=spec apps/local-runtime/test/v10-p010-release-ui-nested-forgery.test.js apps/local-runtime/test/v10-p010-release-provenance-ui.test.js apps/local-runtime/test/v10-p010-release-provenance-ui-validation.test.js` | **12 tests · 10 pass · 0 fail · 2 skipped** (the 2 opt-in live gates) |
| `SHALL_V10_P010_RELEASE_UI_VALIDATION=1 node --test --test-reporter=spec apps/local-runtime/test/v10-p010-release-provenance-ui-validation.test.js` (evidence/screenshots redirected to `/tmp/w468-live`) | **2 tests · 2 pass · 0 fail · 0 skipped** (~35.4 s, Chromium 161). Probe observed: `accepted:false`, `rejected:true`, `errorKind:invalid`, `hasAlert:true`, `verifiedBadges:0`, `checkStatuses:[]`, `buttonLabel:"Check release provenance"`; `W454-F1` status `fixed`; `W454-P1..P7` pass; `ok:true`. The real source-checkout UI (Unknown/false, 8 checks, 7 remedies) still renders, forged top-level Verified is rejected, 503 clears stale, non-owner/accessibility checks still pass. |
| `npm test --workspace @shall/local-runtime` | **2367 tests · 2292 pass · 5 fail · 70 skipped · exit 1.** The new test's 4 tests pass inside this run; w439's 5 fail-closed tests and the live-skipped validation test also pass/skip as expected. The 5 failures do not touch the changed files: `v10-r01-real-source-manifest` (branch guard requires `main`; this is a feature branch), two `v10-r03-synthetic-portfolio-rehearsal` evidence/flaky temp-prefix assertions (reproduced in isolation; unrelated evidence JSON), and the two pre-existing `runWatchdog.js` frozen-fingerprint mismatches (`44741 !== 45352`) in `v10-r05-additional-fault-evidence` and `v10-r05-watchdog-quota-validation`. |
| `npm run secret-scan` | **passed: 1911 tracked text files, 0 findings (current tree only), exit 0** |
| `npm test` (root, all workspaces) | See §5.1. |

### 5.1 Full workspace suite

`npm test` from the worktree root: **26 workspace summaries · 4490 tests ·
4413 pass · 5 fail · 72 skipped · 0 cancelled · exit 1**
(`/tmp/w468-npm-test.log`). The only failing workspace is
`@shall/local-runtime`; its 5 failures are the same unrelated baseline failures
listed in §5 above (the feature-branch `v10-r01` main-only guard, two
`v10-r03-synthetic-portfolio-rehearsal` committed-evidence/flaky temp-prefix
assertions, and the two pre-existing `runWatchdog.js` frozen-fingerprint
mismatches). No failure references the changed release-UI validator or tests.
The new 4-test file and the updated w454 static test passed inside the full run;
the w454 live test stayed opted out/skipped as designed.

The full suite touched one tracked timestamp-churn file
(`reports/evidence/v64-app-bundle-updater-2026-12-22.json`); it was restored with
`git checkout --` after the run, so the commit contains only the scoped files.
`npm run secret-scan` was re-run after the code/tests/doc were in place:
**passed: 1911 tracked text files, 0 findings (current tree only), exit 0**.

## 6. Limits / not claimed

- **Defense in depth only.** The server route/adapter are unchanged; the real
  source-checkout route still returns Unknown/false. No app.js, route, adapter or
  CSS change. No server-side forgery detection is claimed.
- **Live proof uses emulated responses for the forgeries.** The w454 live audit
  is Playwright-fulfilled for the nested forgery/top-level forgery/loading/503;
  the owner/non-owner identities, real source-checkout payload and route auth
  are real loopback runtime. No real packaged candidate exists and no real
  Verified release is claimed.
- **Chrome gate only.** Headless Chromium; no physical device/native WKWebView
  or screen-reader certification.
- **No evidence/handoff regeneration.** The tracked w454 evidence JSON,
  screenshots and validation handoff are historical and unchanged; the live run
  evidence for this fix was redirected to `/tmp/w468-live` (not committed). This
  document is the record of supersession.
- **Baseline failures remain.** The unrelated `v10-r01` branch guard and the
  pre-existing `runWatchdog.js` frozen-fingerprint mismatches remain; see §5.
- **Not a release qualification.** G1's packaged candidate/signature/receipt/real
  release verification remains outside this slice.
