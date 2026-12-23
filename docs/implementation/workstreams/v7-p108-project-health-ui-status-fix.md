# V7.1 P1-08 / H05 (SW-504) — Project Health UI status-consistency fix (W491-O1)

> **Status:** **FIXED · FIXTURE_TESTED · LIVE_CHROMIUM_TESTED** — W491-O1 is fixed in `apps/local-runtime/src/v3-client.js`: the browser-side Project Health payload checker now derives overall status/severity from the report's own reasons, requires every dimension's status/severity/counts/reasonCodes to agree with its reasons, and cross-checks the summary coverage/risk/CI/owner/delivery/freshness counters against the dimension details. The forged "healthy" flip measured by w491 is now refused (`ui/unexpected-shape`, 200), and the stale digest/blocker reasons are not painted. No `app.js`, route, adapter, evaluator, CSS or dependency change.
> **Task ID:** SW-504/P1-08/H05 · **Branch:** `swarm/v7-p108-project-health-ui-status-consistency` · **Base / HEAD:** `2eebef43c3fccfd2118aebcf75c9b1b7fec357b2` (`2eebef43`)
> **Worktree:** `.worktrees/worker-504-health-ui-status-fix` · **Worker:** `w504-health-ui-status-fix`
> **Timeline:** `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64 · headless Chromium (Playwright `/tmp/w47-pw`)

## 1. Files changed — scoped only

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | `v7PhCheckedPayload` honesty cross-checks + `v7PhDerivedStatus` / `v7PhDerivedSeverity` / `V7_PH_SEVERITY_ORDER` helpers (the only source edit). |
| `apps/local-runtime/test/v10-p108-project-health-ui-status-fix.test.js` | **NEW** — 8 tests: real 8-reason unhealthy/high acceptance, W491-O1 forged healthy flip refusal, dishonest overall status/severity matrix, blocker-removed-but-unknowns-remain flip, dimension consistency matrix, summary/dimension/freshness counter matrix, coherent healthy/unknown/degraded reports from the real evaluator accepted, and the recorded digest non-recompute residual limit. |
| `apps/local-runtime/test/v10-p108-project-health-ui-validation.test.js` | **minimal w491 defect-probe update only (W491-O1 now fixed)** — the live healthy-flip probe now asserts rejection (`view:false`, `errorKind:invalid`, stale digest/blocker reasons not painted, focus returns) and records `W491-O1` as `FIXED`; verdict/limit text updated. No other assertion changed. |
| `apps/local-runtime/test/v10-p108-project-health-ui.test.js` | **w478 old-acceptance updates only** — the XSS fixture now also sets `dimensions.checks.reasonCodes` to its mutated reason code, and the retry test's `summary.openRiskCount=7` change now also updates `dimensions.risks.counts.{open,total,openHigh,ownerlessOpen}` so the newer coherent value is still accepted. |
| `docs/implementation/workstreams/v7-p108-project-health-ui-status-fix.md` | **NEW** — this record. |

No changes to `app.js`, `projectHealthRoute.js`, `projectHealthAdapter.js`, `packages/shall-product/src/projectHealth.js`, `v3-style.css`, manifests, lockfiles or migrations. The w491 validation *doc* and its committed evidence JSON were left untouched (not in this slice's scope); the updated live test records `W491-O1` as `FIXED` in its run evidence.

## 2. Fix — `v7PhCheckedPayload` now cross-checks the report's own honesty fields

The real evaluator (`packages/shall-product/src/projectHealth.js`) derives everything below deterministically; the browser checker now mirrors those invariants instead of only validating field types and field-local equality.

### 2.1 Overall status/severity derived from reasons

- `v7PhDerivedStatus(reasons)`: **any blocker → `unhealthy`**, else any unknown → `unknown`, else any warning → `degraded`, else `healthy`.
- `v7PhDerivedSeverity(status, reasons)`: `healthy → none`, `unknown → unknown`, `unhealthy → max severity of blocker reasons`, `degraded → max severity of warning reasons` (same rank table as the evaluator: `none 0, low 1, medium 2, unknown 2, high 3, critical 4`; first reason wins ties, matching `maxSeverity`'s strict `>`).
- Rejects `report.status !== derivedStatus`, `report.severity !== derivedSeverity`, and an explicit `status === 'healthy'` with `summary.blockerCount/unknownCount/warningCount > 0` or any blocker/unknown/warning bucket non-empty.
- Every `reason.category` must be one of the eight real dimension keys (so no reason can be hidden outside the dimension sums).

### 2.2 Per-dimension agreement

For each of `ci, checks, risks, delivery, dependencies, ownership, coverage, security`:

- `blockerCount/unknownCount/warningCount` must equal the number of that dimension's reasons by classification;
- `reasonCodes` must equal the dimension's reason codes in report order;
- `status` and `severity` must equal the value derived from that dimension's own reasons.

So a dimension cannot be relabelled healthy/unknown while its own blocker/unknown/warning reason exists; the pre-existing `provenance.sections[key].supplied===false && reason==='not_persisted' → dimensions[key].status==='unknown'` rule is preserved unchanged.

### 2.3 Summary counters must agree with the dimension details / freshness

- `failingMandatoryCiCount === dimensions.ci.counts.failedMandatory`
- `failingMandatoryCheckCount === dimensions.checks.counts.failedMandatory`
- `openRiskCount === dimensions.risks.counts.open`, `openCriticalRiskCount === dimensions.risks.counts.openCritical`
- `staleDependencyCount === dimensions.dependencies.counts.stale`
- `activeOwnerCount === dimensions.ownership.activeOwnerCount`
- `coveragePercent === dimensions.coverage.percent`
- `latestDeliveryAt === dimensions.delivery.latestDeliveryAt`
- `staleEvidenceCount/undatedEvidenceCount/futureEvidenceCount === freshness.staleCount/undatedCount/futureCount`
- `ci/checks/risks/dependencies.counts` must be records.

### 2.4 W491-O1 — fixed

- W491's live probe (base `2eebef43`) flipped only `report.status='healthy'`, `report.healthy=true`, `report.severity='none'` on the real 8-reason `unhealthy`/`high` payload (blocker reasons and stale digest unchanged) and the browser accepted it.
- After this fix the same payload is refused with status 200 / `errorKind 'invalid'` / code `ui/unexpected-shape`; no report view is painted, the previous stale digest and blocker reason nodes are gone, and focus returns to `v3-v7-project-health-refresh`.
- The w491 live audit now asserts this refusal (`checks.findingProbes.coherentHealthyFlip.accepted=false`, `rejected=true`, `staleDigestDisplayed=false`, `blockerReasonsShown=0`) and records finding `W491-O1` = `FIXED`; `W491-O2` (inherited owner-only gate info) stays an open info observation.

## 3. Tests and verification

| Run | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-p108-project-health-ui-status-fix.test.js` | **8 tests · 8 pass · 0 fail · 0 skipped** |
| Focused Project Health regressions (10 files: adapter, route, route-fixes, route-wired, w478 UI, w491 validation, new status-fix) | **107 tests · 105 pass · 0 fail · 2 skipped** (the two opt-in live gates; log `/tmp/w504-ph-focused.log`) |
| w491 live Chromium audit (`SHALL_V10_P108_PROJECT_HEALTH_UI_VALIDATION=1`, evidence `/tmp/w504-w491-live-evidence.json`) | **2 tests · 2 pass · 0 fail · 0 skipped** (~25.9 s) — flip probe `rejected:true`, 15 dishonest-200 cases still refused, findings `[W491-O1 FIXED, W491-O2 OPEN_OBSERVATION]`, evidence `ok:true` |
| w478 live Chromium E2E (`SHALL_V10_P108_PROJECT_HEALTH_UI_E2E=1`, evidence `/tmp/w504-w478-live-evidence.json`) | **8 tests · 8 pass · 0 fail · 0 skipped** (~8.0 s) — the real route payload is still accepted and rendered |
| Full local-runtime suite (`cd apps/local-runtime && node --test --test-concurrency=2 test/*.test.js`) | **exit 1 · 2507 tests · 2423 pass · 10 fail · 74 skipped · 0 cancelled · ≈354.9 s** (log `/tmp/w504-local-runtime-full.log`) — all 10 failures are pre-existing ledger/manifest consistency expectations in two untouched files, none in Project Health (§3.1) |
| All package suites (26 `packages/*/test` dirs, sequential `node --test test/*.test.js`) | **26/26 exit 0 · 2110 tests · 2108 pass · 0 fail · 2 skipped** (log `/tmp/w504-packages-detailed.log`) |
| `node scripts/secret-scan.mjs` (after staging the scoped files) | **passed — 1986 tracked text files · 0 findings (current tree only)** (exit 0) |

### 3.1 Full-suite / package accounting

- **Full local-runtime suite:** exit 1, **2507 tests · 2423 pass · 10 fail · 74 skipped · 0 cancelled** (≈354.9 s; Node v24.15.0). All 10 failures are in `apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` (9) and `apps/local-runtime/test/v10-r01-real-source-manifest.test.js` (1), and are pre-existing ledger/manifest expectations untouched by this slice (e.g. ledger JSON has 70 rows where the test expects 69; ledger base is `5085e4bf…` where the test expects `3dd1b201…`; manifest evidence must be checked on `main` while on this worker branch). Neither test reads `v3-client.js`, the new status-fix test, or the changed UI test; the ledger JSON/Markdown files are unmodified here (`git status` shows only the 5 scoped files). Side effect of the full suite: the pre-existing updater test rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; that change was reverted with `git checkout --` and is **not** committed.
- **All package suites:** 26/26 exit 0 · **2110 tests · 2108 pass · 0 fail · 2 skipped** (shall-execute 1, shall-plugins 1).
- **Secret scan:** after staging the 5 scoped files, `passed — 1986 tracked text files, 0 findings (current tree only)` (exit 0).

## 4. Limits (recorded honestly)

1. **Digest is still not recomputed in the browser.** The checker validates shape + coherence only; it does not call the canonical SHA-256 (`digestProjectHealth`) on the displayed report. The real route recomputes and compares the digest before serving (w447 F1), so a fully rewritten coherent report with a stale digest is still accepted by the browser fallback path. The new test asserts the Project Health UI block does no hash/digest work and demonstrates the residual acceptance of a coherent report whose benign field changed without recomputing the digest. Do not read W491-O1 fixed as digest verification.
2. **Mirrored evaluator rules can drift.** `v7PhDerivedStatus`/`v7PhDerivedSeverity` mirror the current evaluator precedence/rank; if the product evaluator's status/severity derivation changes, this checker must be updated in lockstep (the new test uses real evaluator output for healthy/unknown/degraded to catch the happy-path drift).
3. **Default test path is VM-checker level**, not a browser: the new test loads the real Project Health source block into a Node VM with the two small helpers it needs and calls the real `v7PhCheckedPayload`. Browser-level proof is the opt-in live w491/w478 Chromium runs above.
4. **Coherent fixtures are synthetic**: the healthy/unknown/degraded accepted envelopes are produced by the real `evaluateProjectHealth` from synthetic inputs; their adapter provenance is a shape-valid synthetic envelope (all sections supplied). The unhealthy/high 8-reason payload is the real-shape w478 fixture (also re-validated live by w491).
5. No route/adapter/evaluator/app.js change, no real owner data, no provider/credential/external network; live runs use loopback temp runtime + IdP as documented by w491/w478.
6. W491-O2 (observer route 200 vs owner-only UI gate) is untouched and remains an inherited info observation.

## 5. Commit

Scoped commit on `swarm/v7-p108-project-health-ui-status-consistency`; commit SHA and final suite results are reported to the Lead in the completion message (this doc does not embed the commit SHA to avoid self-reference).
