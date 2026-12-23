# V7.1 H01–H08 independent validation — SW-525-F1 Context Quality Help KPI wording refresh (help source v1.4.1)

> **Status:** **INDEPENDENT_FIXTURE_TESTED — PASS, no blocking findings against the w538 fix.** Help source v1.4.1 is 455747 bytes / `fbe11368…`; v1.4.0 → v1.4.1 changes only `version`, `reviewNote`, the EN+AR `context-quality#current-requirements` text and the two Context Quality examples. EN+AR sections + both examples now match the shipped KPI (`Current requirements observed` / `not observed`, reported count only in the sub-line); old wording is gone and the honest `currentRequirements is not observed` caveat persists. Counts stay 26 / 18 / 127+127 / 52; reviewed:false, 18 critical / 0 independent, benchmark unreviewed, coverage RED; H08 stays 935 / 898 / 37 / 96.04% RED / 102 `?` triggers; v3-client stays `6430b63c…`. **No source/help edits, no content review and no release claim.**
>
> **Task:** SW-545 / H01–H08 / SW-525-F1 / R05 · **Validated fix:** w538 SW-538 / H01–H08 / SW-525-F1 (`8c7a0a47551bf31a948f2555a3784d2bae2ba319`, merged by `53973518a6e00ba258e73dbbb1dedce019a06426`)
> **Branch:** `swarm/v7-help-context-kpi-wording-validation` · **Worktree:** `.worktrees/worker-545-help-wording-audit` · **Base:** `53973518a6e00ba258e73dbbb1dedce019a06426`
> **Timeline:** tree `tree-5b69afa374319480`, task `SW-545/H01-H08/SW-525-F1/R05` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Superseded pin note (SW-551 after w548):** this w545 validation record stays historical — w548 (`3181aa43`, merged `b38e336c`) later moved `v3-client.js` from the w545 snapshot `6430b63c…` (2,522,725 B) to `1d14cca5…` (2,526,888 B, Project Health CI/delivery validator only). Help source v1.4.1 `fbe11368…`, KPI wording, counts and review state are unchanged; see `v7-help-pins-after-w548.md`.

**Verdict for the Lead:** the w538 wording fix holds under a fresh, independent,
read-only check derived from the current source, git objects and the real
help helpers. The shipped `apps/local-runtime/src/v3-client.js` KPI renders the
label **Current requirements observed** with the value **not observed** and the
reported count only in the sub-line; the EN + AR Help section and both synthetic
examples now say exactly that, the two old phrases named by SW-525-F1 are absent,
and the honesty caveat is preserved. The pre-fix v1.4.0 source fails the same
checks (sensitivity), while every count, review state, H08 number and the 11
pinned search rows are unchanged.

## 1. Scope — NEW files only

| File | Content |
|---|---|
| `apps/local-runtime/test/v10-help-context-kpi-wording-validation.test.js` | **NEW** — 9 independent `node:test` tests: source identity, v1.4.0→v1.4.1 diff scope + counts, shipped KPI markup, EN+AR wording/examples verdict, pre-fix sensitivity, review state + coverage gate, H08 recomputation, 11-row search parity, optional temp bundle rebuild/verify. |
| `docs/implementation/workstreams/v7-help-context-kpi-wording-validation.md` | **NEW** — this report. |
| `reports/evidence/v7-help-context-kpi-wording-validation-2026-12-23.json` | **NEW** — machine-readable claims, fingerprints, test results, limits. |

No existing file was modified in the validation commit. **sourceEditsByValidation: 0**;
no help source, product source (`v3-client.js`, routes/adapters), existing test,
pin, evidence JSON, hook/trigger/inventory file, report, package or lockfile was
edited by this slice. No merge, rebase, push or background process is part of it.
The validation test only writes inside a `mkdtempSync(os.tmpdir())` directory and
removes it in a `finally` block; it never writes tracked files.

## 2. Inputs read (read-only)

- `docs/implementation/workstreams/v7-help-context-kpi-wording.md` (w538 report) and the five w538-changed test files (`v10-help-new-ui-content-validation.test.js`, `v10-h08-help-ui-inventory-validation.test.js`, `v10-help-new-ui-anchors-audit.test.js`, `v10-h03-help-reaudit.test.js`, `v10-h07-packaged-help-search.test.js`)
- `docs/help/shall-help.v1.json` (v1.4.1) — read directly; the pre-fix v1.4.0 object comes from `git show 8c7a0a47^:docs/help/shall-help.v1.json`, not from a hand-edited fixture
- `apps/local-runtime/src/v3-client.js` (the shipped KPI markup; hash unchanged from `8c7a0a47^`)
- `packages/shall-product/src/helpCenter.js`, `helpQuality.js`, `helpBundle.js` (real `buildHelpIndex`, `searchHelp`, `benchmarkHelp`, `checkHelpCoverage`, `auditHelpQuality`, `helpSourceHash`)
- `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` (935 raw rows; hash equals `8c7a0a47^`), `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` (w538 pins)
- `reports/evidence/v7-help-new-ui-dedicated-content-validation-2026-12-23.json` **at `8c7a0a47^`** for the 11 pre-existing w525 search rows
- `scripts/build-help-bundle.mjs`, `scripts/check-help-coverage.mjs`
- `git diff --name-only 8c7a0a47^ 8c7a0a47` — the fix commit touches 10 files; it does not touch `v3-client.js` or the H08 inventory

## 3. Independent method

- **Identity and git-derived baseline.** Re-hash the current source (bytes +
  sha256) and the semantic `helpSourceHash`; read the old v1.4.0 source from
  `8c7a0a47^` and compare bytes/sha/semantic hash. Re-hash the client and the
  H08 inventory both from the working tree and from `8c7a0a47^`.
- **Structural diff.** Walk the two parsed JSON trees (`v1.4.0` vs `v1.4.1`)
  and assert the changed leaf paths are exactly six: `/version`, `/reviewNote`,
  the EN current-requirements `text`, the AR current-requirements `text`, and the
  EN + AR Context Quality example `text`. Article order, ids, anchors, headings
  and all other objects are identical.
- **Independent wording verdict.** A small pure predicate set built from the
  required post-fix state (label/value, reported count only in the sub-line,
  old phrases absent, honest caveat present) is evaluated against both v1.4.0 and
  v1.4.1. It returns `false` on v1.4.0 (sensitivity) and `true` on v1.4.1.
- **Shipped KPI cross-check.** Parse the single
  `data-v7cq-kpi="requirements"` markup in `v3-client.js` into label, bold value
  and sub-line; assert the label `Current requirements observed`, the value
  `not observed`, the `(reported …)` count only in the sub-line, no numeric `0`
  in label/value, and no old label.
- **Review / gate re-derivation.** Call the real `auditHelpQuality`,
  `benchmarkHelp` (262 queries, `measureLatency:false`), `checkHelpCoverage`, and
  the real `check-help-coverage.mjs` CLI (strict = exit 1; `--structural-only` =
  exit 0). Assert the counts, codes and `ok:false` facts from their returned
  objects, not from a copied report.
- **H08 recomputation.** Recompute from the committed 935 raw inventory rows:
  total controls, rows carrying a `helpId` / `data-help-id` hook, missing rows,
  coverage percentage and `?` trigger count; cross-check the embedded counts and
  the w538 evidence record. Confirm the inventory and client hashes equal
  `8c7a0a47^`.
- **Search parity.** Run `searchHelp` for all 11 w525 rows on both the pre-fix
  and fixed indexes; require equal total / top article / top section / top score
  / deep link / locale and no fallback. The expected values are read from the
  w525 validation evidence at `8c7a0a47^`.
- **Optional temp bundle.** Build + `--verify` into a fresh `os.tmpdir()`
  directory with `--now 2026-12-23T00:00:00Z`, assert the reproduced digests and
  counts, then remove the directory. No generated artifact is committed.

## 4. What was verified

| Claim | Result | Evidence (re-derived, not copied) |
|---|---|---|
| Help source v1.4.1 identity | **PASS** | 455747 bytes; sha256 `fbe11368d12ed703bb32badf544cd072ea2d0e05bb38dd8a4d9825ee3a4802ad`; semantic `607cd49e59177237473504f35f30ceb65519113d250415e1dc7683143bce7acf` |
| Pre-fix v1.4.0 identity | **PASS** | 454661 bytes; sha256 `b86a0bc150c4ccf867581450fda73dd3e1b2f757980bbc946ace5a5b8a2c725a`; semantic `e57a242492b507371214592133330e74a9d675867b61c8deaebf8a880ce2b370` |
| v1.4.0 → v1.4.1 diff scope | **PASS** | exactly 6 leaf paths changed: `version`, `reviewNote`, EN+AR `context-quality#current-requirements` text, both Context Quality examples; nothing else in the JSON tree differs |
| Counts unchanged | **PASS** | 26 articles; 18 criticalSafety; 127 EN + 127 AR sections; 52 examples; 52 search documents / 52 localized articles; 60 errorCodes; 20 flags; 27 screens; 80 actions; 45 interactiveEntries (all equal to v1.4.0) |
| Shipped KPI markup | **PASS** | `v3-client.js:14772` (sha `6430b63c…`, 2,522,725 B, unchanged from `8c7a0a47^`): label `Current requirements observed`, `<strong>not observed</strong>`, sub-line starts `Route does not observe currentRequirements (reported …)`, also `ignored …` and `provenance.requirements.total …`; old label/`stays at zero` absent; one KPI instance |
| EN + AR Help alignment | **PASS** | EN section: label + `value is not observed` + `Any reported count (for example reported 0) appears only in the sub-line under that value` + `currentRequirements is not observed`. AR section: label + `not observed` + `reported 0` + `السطر الفرعي` + `currentRequirements`/`مش متشاف` |
| Both synthetic examples | **PASS** | EN: `labels its requirements KPI Current requirements observed with the value not observed; reported 0 appears only in the sub-line`; AR: label + `not observed` + `reported 0` + `السطر الفرعي` |
| Old wording absent | **PASS** | `current prompt requirements observed` and `stays at zero` absent from EN+AR article text and both examples; AR `بيفضل صفر`, EN `shows 0 current prompt requirements observed`, AR `بيورّي 0` also absent |
| Honest caveat preserved | **PASS** | EN section + example keep `currentRequirements is not observed`; EN section keeps `requirement-override contradictions are therefore not assessed`; AR section + example keep `currentRequirements` / `مش متشاف`; the reported count is not presented as proof of zero requirements |
| Pre-fix sensitivity | **PASS** | on `8c7a0a47^` v1.4.0 the same 8 alignment/stale checks are all `false`; old EN section has `current prompt requirements observed` + `stays at zero`, old AR has `current prompt requirements observed` + `بيفضل صفر`, examples say `shows 0 …` / `بيورّي 0 …`. The honest-caveat checks are `true` on both versions (persisted, not a fix) |
| Review state | **PASS** | `reviewed:false`; source status `baseline-authored-unreviewed`; all 26 `verifiedAt:null` and `verifiedBaseline:null`; 18 critical; `criticalWithIndependentReview:0`; reviewQueue `pending-independent-review`, `reviewed:false` |
| Quality / benchmark / coverage | **PASS (RED)** | `auditHelpQuality` `ok:false`, findings 37, criticalFindings 36, byCode 18 `missing-critical-verification` + 18 `critical-review-missing` + 1 `benchmark-unreviewed`; benchmark 262 queries `reviewed:false` (reviewer/reviewedAt null in the run); `checkHelpCoverage` `ok:false`, 18 failures all `missing-critical-verification` across the 18 critical ids; strict CLI exit 1 (`RESULT: FAIL (exit 1) — release gate RED`), `--structural-only` exit 0 (`STRUCTURAL PASS — NOT RELEASE-READY`) |
| H08 unchanged | **PASS** | recomputed from 935 raw rows: 898 hooked (`data-help-id`), 37 missing, 96.04% RED, `ok:false`; 102 `?` triggers (`helpUi.questionMarkHelpTriggers.length`, `questionMarkTriggerCount`, `checks.questionMarkHelpTriggerCount`); 74 surfaces; inventory sha `47fe2b22…` equals `8c7a0a47^`; client `6430b63c…` equals `8c7a0a47^`; w538 evidence records the same pins/counts |
| Search unchanged | **PASS** | all 11 w525 rows equal total / top article / top section / top score / deep link / result locale with `fallback.used:false` on **both** v1.4.0 and v1.4.1; 52 search documents; `context quality` EN 10 top `what` 370.9411, AR 3 top `what` 370.9411; `provenance` 3 top `release-provenance#what` 233.7143 |
| Temp bundle rebuild + verify | **PASS** | build exit 0, `ok:true`; bundle 1,723,106 B / `22dffae8…`, exportDigest `8f42cc11…`; package 5,386 B / `541876a3…`; static manifest `3257119d…`; EN page 356,095 B / `a880778e…`, AR page 441,696 B / `21947021…`; validation failures 0, warnings 20 (1 source-unreviewed + 18 critical-unreviewed + 1 benchmark-unreviewed); `review.reviewed:false`, `status:'unreviewed'`, `releaseReady:false`, `criticalVerified:0/18`; `--verify` exit 0, `ok:true`, `problems:[]`; temp dir removed |

## 5. Findings

- **No new blocking, high, medium or low finding against the w538 fix.**
  **SW-525-F1 (Low, documentation wording) → independently confirmed FIXED** in
  help source v1.4.1: the EN+AR `context-quality#current-requirements` text and
  both synthetic examples now match the shipped KPI, old wording is absent, and
  the honest caveat persists.
- **No other finding changed.** Help stays **unreviewed / RED**: `reviewed:false`,
  18 critical / 0 independent review, benchmark unreviewed (262),
  `releaseReady:false`. H08 stays 37 missing hooks / 96.04% RED / 102 `?` triggers.
  No release-Go claim is made.

## 6. Tests run (worktree root, Node v24.15.0)

| Run | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v10-help-context-kpi-wording-validation.test.js` | **9 tests · 9 pass · 0 fail · 0 skip · exit 0** |
| `node --test --test-reporter=spec apps/local-runtime/test/*help*.test.js` (after adding the validation test) | **21 files · 122 tests · 111 pass · 0 fail · 11 opt-in skipped · exit 0** |
| same help suite before adding the validation test (baseline) | 20 files · 113 tests · 102 pass · 0 fail · 11 skipped · exit 0 |
| `node --test --test-reporter=spec packages/shall-product/test/*.test.js` | **1464 tests · 1464 pass · 0 fail · 0 skipped · exit 0** |
| `node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z` | **exit 1 (expected RED)** — source v1.4.1; coverage failures 18; quality 37/36; independent 0/18; benchmark 262 `reviewed=false` |
| same with `--structural-only` | **exit 0 — STRUCTURAL PASS / NOT RELEASE-READY** |
| `node scripts/secret-scan.mjs` | passed — final tree only, 0 findings (see evidence JSON for the final count) |
| `git diff --check` | clean |

The full repository suite was not run by this slice (out of scope); only the
help-focused suite, the new validation file, the shall-product package tests,
the coverage CLI and the secret scan were run.

## 7. Limits (honest)

1. **Validation only, static/unit level.** No live browser, WKWebView,
   screen-reader, mobile, dark-theme or bidi run was performed. Help content
   remains **unreviewed**; this is not an independent content review and makes
   no release claim.
2. **H08 was recomputed, not re-run live.** 935 / 898 / 37 / 96.04% RED / 102
   triggers were re-derived from the committed 935-row H08 inventory evidence and
   its byte identity with the pre-fix parent proves the wording refresh did not
   alter it. No fresh Chromium harness run was executed in this slice.
3. **Temp bundle only.** The rebuild happened under `os.tmpdir()` and was removed
   in a `finally` block; no generated bundle/static artifact is committed (the
   repo tracks none).
4. **Pre-fix sensitivity uses git objects**, `8c7a0a47^` (v1.4.0), so it needs the
   fix commit's parent in the local git history (available in this worktree).
5. **Secret scan is the repo's current-tree scanner**, not a history scan; it is
   not a substitute for GitHub secret scanning.
6. Historical pins/docs were left untouched; the only changed files are the
   three new ones listed in §1.

## 8. Next actions for the Lead

- Integrate the three new files only; keep the validation commit additive.
- Keep **Help RED / unreviewed** — the wording fix is not an independent content
  review and does not change 18-critical / 0-independent / benchmark-unreviewed /
  coverage-RED / `releaseReady:false`.
- After merge to `main`, run the normal R01 real-source-manifest refresh as
  needed for the new tree/help-source hashes (outside this validation's scope).
