# V10 QA-01 / SW-357-F2 — W650-F1 fix: full-catalog coverage gate for permissionRehearsal

> **Status:** **FIXED · FIXTURE_TESTED** (local-only; no push / PR / merge / remote / Kiorly) — **not a release qualification; no QA-01/R02/C4/R04/R05 acceptance; no GO.**
> **Task:** `QA01-PERMISSION-REHEARSAL-W650-F1-FIX` (w651) · **Branch:** `swarm/v10-qa01-rehearsal-coverage-fix` · **Base:** `0cf8da9d7ae3a5a065124a69f4486959bb407fd6` (w649 wiring + w650 audit) · **Worktree:** `.worktrees/worker-651-rehearsal-coverage-fix` · **As of:** 2026-12-24 (Asia/Dubai)
> **Scope rule obeyed:** local-only; no push / PR / merge / remote / Kiorly; no Keychain / SecureStore / credentials / real data / external network / live browser; synthetic in-memory SQLite fixtures only; no full `npm test`; no packages changes (pure `permissionRehearsal` core untouched).

---

## 1. Finding fixed — W650-F1 (Low)

The w650 audit found that a valid sealed **subset** permissionRehearsal plan (for example 1 of 68 scenarios) yields a pure `verdict: 'pass'`; the w649 wiring then set `permissionRehearsal.status: 'pass'` and `wired: true`, and the four-core aggregate accepted it as the fourth pass while `cores[].sizes.scenarios` still showed 68 and the report showed `scenarioCount: 1`. The limitations did not disclose that coverage was partial.

**Fix (gate/wiring only; pure core unchanged):**

- Coverage is derived from the **verified pure report's evaluated scenario ids**, never trusted from input: all 68 `PERMISSION_REHEARSAL_SCENARIO_IDS` must appear exactly once with no missing, unexpected or duplicate id.
- A valid sealed subset plan remains **evaluated honestly**: `wired: true`, `reportStatus`/`verdict` keep the pure `pass`, report counts keep `scenarioCount: 1`, `summary.total: 1`, but the core/wrapper status is **`blocked`** with the fixed reason **`permission_rehearsal_incomplete_coverage`**.
- `aggregateQualificationStatus` now requires positive full-coverage evidence from the compact rehearsal report (`coverageComplete === true`, `catalogScenarios === 68`, `scenarioCount === catalogScenarios`) in addition to four evaluated passes. A `pass` status word without that evidence fails closed with `permission_rehearsal_incomplete_coverage`.
- A full sealed plan (all 68) and an **omitted plan** (pure core evaluates the full default catalog) still reach core `pass` and overall aggregate `pass` when the other three wired cores are evaluated and pass.
- Fail / pending / blocked semantics are unchanged: a subset fail/pending/blocked keeps `permission_rehearsal_failed` / `permission_rehearsal_pending` / `permission_rehearsal_blocked` (still `blocked`, never `pass`), and its coverage fields still honestly say `coverageComplete: false`.
- Extra / duplicate plan scenario ids are still rejected by the pure sealed-plan validation before evaluation (`wired: false`, `corruptionReason: 'plan_invalid'`, `permissionRehearsal/unknown-scenario` or `permissionRehearsal/duplicate-scenario-id`).

### Explicit coverage fields (compact report and core descriptor)

| Field | Meaning |
|---|---|
| `scenarioCount` | number of scenarios actually evaluated (report scope) |
| `catalogScenarios` | sealed catalog size — always 68 |
| `coverageComplete` | `true` only when the evaluated ids equal the full catalog exactly |
| `missingCatalogScenarioCount` | catalog ids absent from the evaluated scope |
| `unexpectedScenarioCount` | evaluated ids not in the catalog |
| `duplicateScenarioCount` | repeated evaluated ids |

`cores[].sizes.scenarios` remains the **catalog size** (68), not the evaluated scope; the new `cores[].scenarioCount` is the evaluated scope.

### Text updated

- `V7_QUALIFICATION_EVIDENCE_LIMITATIONS`: new full-catalog coverage line (68, subset plan blocked with `permission_rehearsal_incomplete_coverage`, `scenarioCount` = evaluated scope, `sizes.scenarios` = catalog size) and the pass-gate line now names partial coverage as a blocker.
- `gapsText()` permissionRehearsal gap: full-catalog coverage requirement and subset-plan honesty.
- `provenance` adds `permissionRehearsalCoverage: 'full_catalog_required_for_pass'`, `permissionRehearsalCatalogScenarios: 68`, `permissionRehearsalSizeSemantics: 'sizes.scenarios_is_catalog_size_not_evaluated_scope'`.
- permissionRehearsal core `note` states the coverage condition when wired.

---

## 2. Files changed

| File | Change |
|---|---|
| `apps/local-runtime/src/v7QualificationWiring.js` | Coverage derivation, report/core fields, subset gate reason, aggregate coverage gate, limitations/gaps/provenance/note text. **No packages changes.** |
| `apps/local-runtime/test/v10-qa01-rehearsal-coverage-fix.test.js` | **NEW** focused regression (5 tests): subset 1/68, aggregate gate, fail/pending/blocked subset, extra/duplicate plan ids, limitations/gaps/provenance. |
| `apps/local-runtime/test/v10-qa01-permission-rehearsal-wiring.test.js` | w649 suite updated: new report/core fields, coverage assertions, aggregate gate coverage evidence; new no-coverage/subset-pass gate cases. |
| `apps/local-runtime/test/v10-qa01-permission-rehearsal-wiring-independent-audit.test.js` | w650 audit updated: **W650-F1 pin flipped to fixed expectation**, report key/summary invariants, independent coverage helper, four-core gate source pin, provenance/limitations assertions. |
| `apps/local-runtime/test/v10-qa01-qualification-evidence-wiring.test.js` | w564/w625 provenance deep-equal updated for the 3 new provenance keys. |
| `apps/local-runtime/test/v10-qa01-verification-dossier-wiring-independent-audit.test.js` | w646 audit provenance deep-equal updated for the 3 new provenance keys; aggregate-gate source regex updated for the coverage conjunct. |
| `docs/implementation/workstreams/v10-qa01-rehearsal-coverage-fix.md` | **NEW** this record. |
| `docs/implementation/workstreams/v10-qa01-permission-rehearsal-wiring-independent-audit.md` | Addendum §8: W650-F1 fixed by w651; original audit finding retained as history. |

Not edited: `packages/**` (pure `permissionRehearsal` / `verificationDossier` untouched), ledger, CP, README, R01, existing evidence JSON, `v3-client.js`, `app.js`, Help source/content, w647/w648 source. No dependency/worktree/branch change; no merge/rebase/push.

---

## 3. Verification — targeted, keychain-free only (from this worktree)

| Command (from `apps/local-runtime` unless noted) | Result |
|---|---|
| `node --test test/v10-qa01-permission-rehearsal-wiring-independent-audit.test.js` | **11 tests · 11 pass · 0 fail** (w650 audit; F1 now fixed) |
| `node --test test/v10-qa01-permission-rehearsal-wiring.test.js` | **8 tests · 8 pass · 0 fail** (w649) |
| `node --test test/v10-qa01-rehearsal-coverage-fix.test.js` | **5 tests · 5 pass · 0 fail** (**NEW**) |
| `node --test test/v10-qa01-verification-dossier-wiring.test.js` | **7 tests · 7 pass · 0 fail** (w645) |
| `node --test test/v10-qa01-verification-dossier-wiring-independent-audit.test.js` | **13 tests · 13 pass · 0 fail** (w646) |
| `node --test test/v10-qa01-dossier-o1-fix.test.js` | **5 tests · 5 pass · 0 fail** (w647) |
| `node --test test/v7-p012-qualification-ui.test.js` | **6 tests · 6 pass · 0 fail** (w648) |
| `node --test test/v10-qa01-qualification-evidence-wiring.test.js` | **14 tests · 14 pass · 0 fail** (w564/w625) |
| `node --test test/v10-high-findings-ledger.test.js test/v10-high-findings-ledger-validation.test.js` | **17 tests · 17 pass · 0 fail** (7 + 10 ledger) |
| `node --test test/v10-help-new-ui-triggers.test.js test/v10-h08-help-ui-inventory-validation.test.js test/v7-help-pwr-v144.test.js test/v10-help-pwr-v145-independent.test.js test/v10-help-new-ui-content-validation.test.js` | **53 tests · 52 pass · 0 fail · 1 skipped** (pre-existing opt-in live Chromium Help rerun not run) |
| **Runtime targeted total** | **139 tests · 138 pass · 0 fail · 1 skipped** |
| `node --test test/permissionRehearsal.test.js test/verificationDossier.test.js` (from `packages/shall-product`) | **35 tests · 35 pass · 0 fail** (19 + 16 pure cores; unchanged) |
| **Grand total** | **174 tests · 173 pass · 0 fail · 1 skipped** |

No full `npm test`; no Keychain/SecureStore/credential test; no external network; no real accounts or live browser.

---

## 4. Remaining limits (unchanged; explicitly NOT claimed)

| Item | State |
|---|---|
| Core coverage | **4/5 wired** — evidenceGate, ownerReadinessReport, verificationDossier, permissionRehearsal; **faultLab unwired / not_run**. |
| Producer / UI | **None** — no producer route, UI, scheduler or CLI seeds `v7.qualification.permissionRehearsal.v1`; reader only reads an existing persisted row. |
| Digest trust | Unkeyed SHA-256 canonical JSON for bundle and report; replay/count/coverage consistency, not a signature; a local writer who rewrites the row and recomputes the digest is not detected. |
| Acceptance | **No** QA-01, R02, C4, R04, R05 or R07 acceptance; 0 real qualification days; **no GO**; not a release qualification. |
| Overall `pass` | Still unreachable via current persisted wiring because ownerReadinessReport is NO-GO (build/provenance/test/help/performance/scope facts are not persisted). |
| Permission rehearsal meaning | Pure core evaluates caller-supplied persisted claims only; no live test is executed, no authorization is granted. Coverage means each catalog scenario was evaluated, not that a live test really happened. |
| AUTH/V7 scope | No ledger, CP, README, R01, existing evidence JSON, v3-client or Help edits; those records remain historical. |
| Pre-existing skipped test | 1 opt-in live Chromium Help rerun (not run; unchanged). |
