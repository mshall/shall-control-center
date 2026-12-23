# V7.1 P1-08 / H05 (SW-509) — independent validation of the Project Health UI status fix (W491-O1)

> **Status:** **INDEPENDENT_VALIDATION — PASS for W491-O1** at `112b62b9` (SW-504 fix `14cd727a` present). 13/13 new VM/static tests pass; the forged healthy flip is refused with `ui/unexpected-shape` and leaves `ui.ph` null; 83/83 dishonest payload variants are refused while the unfixed parent leaks **70/83**. No product source was edited. **Two residual Low defense-in-depth findings remain (W509-O1, W509-O2)** — reported, not fixed here (validation-only scope, new files only).
> **Task ID:** SW-509/P1-08/H05/R05 · **Branch:** `swarm/v7-p108-project-health-ui-status-validation` · **Base:** `112b62b931a20c303958bdc567c01dac8eef2189` · **Fix commit:** `14cd727a` · **Pre-fix parent:** `01662fbbe4281c3ff16058169af1d377c9accb04`
> **Worktree:** `.worktrees/worker-509-health-status-audit` · **Worker:** `w509-health-status-audit` · **Timeline:** `tree-5b69afa374319480` (task `SW-509/P1-08/H05/R05`) · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64

## 1. Files — NEW only, no source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-p108-project-health-ui-status-validation.test.js` | **NEW** — 13 independent tests (VM/static default, no browser/network/credentials). |
| `docs/implementation/workstreams/v7-p108-project-health-ui-status-validation.md` | **NEW** — this record. |
| `reports/evidence/v7-p108-project-health-ui-status-validation-2026-12-23.json` | **NEW** — structured evidence. |

No `v3-client.js`, route, adapter, evaluator, CSS, manifest, lockfile or existing test/doc/evidence edit. The w504 status-fix test/doc and the w491 validation test/doc were read but left untouched.

## 2. Method — independent of the w504 test, real source in a Node VM

- Loads the **real** Project Health block from `apps/local-runtime/src/v3-client.js` (marker `// ---- V7.1 P1-08 Project Health (read-only, on demand)` to `function v7StopKindMeta(`) into a `node:vm` context with only `v7IsRecord`/`v7ShapeError` (checker) and the shipped `esc` line plus tiny `v7FmtInt`/`v7FmtWhen`/`v7SectionShell` stubs for `v7PhViewHtml` smoke.
- Fixture: the real-shape 8-reason w478 `PH_FIXTURE` extracted from the existing UI test file, unchanged: `status unhealthy · severity high · healthy false · 1 blocker / 4 unknown / 3 warning · 4/8 dimensions unknown (ci, dependencies, coverage, security)`.
- Also loads the **unfixed** `01662fbb:apps/local-runtime/src/v3-client.js` block via `git show` for pre-fix sensitivity (asserts no `v7PhDerivedStatus` exists there).
- Coherent accepted reports come from the **real evaluator** (`evaluateProjectHealth`) on independent synthetic inputs; the envelope/provenance builder is this test's own (all nine sections supplied).
- Dishonest matrices are derived from the evaluator contract (status precedence/severity rank exported by `packages/shall-product/src/projectHealth.js`), not from the fix diff.

## 3. Verified results

### 3.1 W491-O1 — forged healthy flip is refused (fixed)

- Exact W491-O1 forgery: `report.status='healthy'`, `healthy=true`, `severity='none'`, marker project name, **the original 8 reasons (1 blocker: `mandatory_check_failed`, checks/high) and the ORIGINAL stale digest unchanged**.
- Result: `v7PhCheckedPayload` → `kind 'invalid'`, `code 'ui/unexpected-shape'`, `status 200`, message `Project Health returned an unexpected payload; it is treated as unavailable.`
- Real on-demand loader (`loadSettingsV7ProjectHealth` from the same block) in a VM with a mocked `api`: returns `false`, `ui.ph === null` (no snapshot), `ui.phError.kind='invalid'`, `code='ui/unexpected-shape'`, `status=200`, `ui.phLoading=false`, `ui.phLoadedAt=null`. A previously loaded good snapshot is cleared on a later forged read. A valid payload is accepted into `ui.ph` (`accepted===true`, `ui.ph===payload`, `ui.phError===null`).
- Live Chromium re-run of the existing opt-in w491 gate at this base: `ok:true`, 2 tests pass, 15 rejected-payload probes refused, finding probe `coherentHealthyFlip`: `accepted:false, rejected:true, errorKind:'invalid', staleDigestDisplayed:false, blockerReasonsShown:0, activeId:'v3-v7-project-health-refresh'`; findings `[W491-O1 FIXED, W491-O2 OPEN_OBSERVATION (inherited Info)]`. Browser 161.0.8219.4, 26.9 s. Evidence/screenshots went to `/tmp` only (not committed).

### 3.2 Derivation rules — precedence and severity rank

- `v7PhDerivedStatus(reasons)` exercised: `[] → healthy`; warnings → `degraded`; unknown+warnings → `unknown`; blocker+unknown+warnings → `unhealthy`; order-independent (warning critical first + blocker low → unhealthy).
- `v7PhDerivedSeverity`: `healthy→none`, `unknown→unknown`; `unhealthy` = max **blocker** severity (a warning `critical` does not raise it); `degraded` = max **warning** severity (a blocker does not raise it); rank table `none 0, low 1, medium 2, unknown 2, high 3, critical 4` deep-equals the evaluator's exported `PROJECT_HEALTH_SEVERITY_RANK`; equal ranks keep the first reason (strict `>`), matching evaluator `maxSeverity`.
- Payload-level: `overallCases()` (9) refused — healthy flip, healthy+high, degraded-with-blockers, unknown-with-blockers, severity low/critical/unknown, `healthy:true` alone, `healthy:false` on healthy status.

### 3.3 Per-dimension own-reason agreement — 51-row matrix, all refused

For every one of the 8 dimensions (`ci, checks, risks, delivery, dependencies, ownership, coverage, security`): status/severity relabelled, severity tampered, `blockerCount/unknownCount/warningCount +1`, `reasonCodes` tampered (6 each = 48). Plus reason category outside the eight (`other`), a blocker reason moved to another dimension, and not-persisted `ci` relabelled degraded → **51/51 refused**. The dimension loop uses `dim.reasonCodes` equality against the dimension's own reasons in report order and derives dimension status/severity from that own-reason list.

### 3.4 Summary counters vs dimensions / freshness — 23-row matrix, all refused

`summary.failingMandatoryCiCount / failingMandatoryCheckCount / openRiskCount / openCriticalRiskCount / staleDependencyCount / activeOwnerCount / coveragePercent / latestDeliveryAt / staleEvidenceCount / undatedEvidenceCount / futureEvidenceCount` changed one at a time; the mirror dimension side changed one at a time (`ci/checks/risks/dependencies.counts` fields, ownership activeOwnerCount, coverage percent, delivery latestDeliveryAt); and the four `counts` records removed → **23/23 refused**. Current matching values are accepted (baseline positive control).

### 3.5 Positive controls / over-rejection guards accepted

- Real 8-reason unhealthy/high fixture accepted unchanged; wrong expected project id refused.
- Real evaluator **healthy** output: `status healthy/severity none/healthy true`, 0 reasons, all 8 dims healthy/none/[] → accepted.
- Real evaluator **unknown** output (coverage input deleted): `unknown/unknown/false`, `coverage_missing` → accepted.
- Real evaluator **degraded** output (coverage 40): `degraded/medium/false`, `coverage_below_target` → accepted.
- Reverse flip of the coherent healthy envelope to `unhealthy/high` with zero reasons → refused.

### 3.6 XSS / render smoke

- Accepted fixture with hostile strings injected in `project.name/repository/defaultBranch`, `owner.name/role`, a reason `message`/`evidenceIds`/`owner`, a next-action `action`/`evidenceIds`/`owner`, `limitations[0]`, `provenance.notes`, provenance `sources`: `v7PhViewHtml` contains **no raw `<img` / `<script`** and does not contain either raw payload; the escaped text (`&lt;img …&lt;/script&gt;…`) is present (uses the shipped `esc` line).
- Normal render smoke: `data-v7ph-view="1"`, `data-v7ph-status="unhealthy"`, status badge, digest, honesty copy (`Unknown is not healthy`), `4 of 8 dimensions unknown`; exactly 8 dimension articles, 8 reason articles, 8 action articles, 4 unknown rows; no `<script`.

### 3.7 Pre-fix sensitivity

- `112b62b9^` resolves to the recorded pre-fix parent `01662fbb`; its source has no `v7PhDerivedStatus`. On the same **83** forged payloads (9 overall + 51 dimension + 23 summary): unfixed parent accepts **70/83**, fixed source refuses **83/83** (fixed leaks **0/83**). The parent accepts the exact W491-O1 flip; the fixed source refuses it. Matrix minimum includes the overall healthy flip, a per-dimension relabel and a summary counter mismatch.

### 3.8 Digest non-recompute — residual limit, not claimed fixed

- The extracted Project Health block has no `digestProjectHealth` / `createHash` / `sha256` / `subtle.digest` work.
- A coherent evaluator healthy report whose `project.name` is renamed **without recomputing** `report.digest` is still accepted by `v7PhCheckedPayload`.
- The real route does recompute and compare the digest before serving: `apps/local-runtime/src/projectHealthRoute.js:448-455` (`hasValidReportDigest` → `digestProjectHealth(report) === report.digest`) called at `:613`. So this is a browser defense-in-depth residual only, as w504 documented.

## 4. Findings

| ID | Severity | Status | Finding |
|---|---|---|---|
| **W491-O1** | Low | **FIXED — independently verified** | Forged healthy/healthy:true/severity:none flip with blocker reasons + stale digest is refused (`ui/unexpected-shape`, 200), no snapshot/error is painted as healthy, stale digest/blocker reasons do not survive; real loader leaves `ui.ph` null. Chromium re-run confirms. |
| **W509-O1** | Low | **OPEN_OBSERVATION** (residual, defense-in-depth) | Summary classification counters / classification buckets are not tied to the classification counts of `report.reasons`. `summary.blockerCount=0`, `summary.warningCount=4`, `unhealthyReasons=[]` and a duplicated `warningReasons` entry (classification `warning`) are accepted while `report.reasons` still has 1 blocker. `v7PhViewHtml` then paints `blockers 0 · unknown 4 · warnings 4` in the Reasons KPI while the reasons list still paints one blocker article. `v3-client.js:15945-15948` only checks bucket lengths + summary counters; the new dimension loop (`:15989-16001`) validates dimension counts but never reconciles `summary.blockerCount/unknownCount/warningCount` with the sum of dimension counts (which equals the reasons classifications). |
| **W509-O2** | Low | **OPEN_OBSERVATION** (residual, defense-in-depth) | Freshness counts are not tied to the evidence arrays. `freshness.staleCount=1` with `staleEvidence=[]` (and same for `undatedCount`/`undatedEvidence`, `futureCount`/`futureEvidence`) is accepted when `summary.*EvidenceCount` matches the forged count; the view paints `stale 1` but no `data-v7ph-freshness-issues` list exists because the list is built from array lengths. `freshness.freshEvidenceCount` is only shape-checked (99 accepted, painted as `fresh 99`). `v3-client.js:16008-16010` checks shape/count types only; `:16022-16023` matches summary counts to freshness counts, not to array lengths. |

> **Trust boundary:** both W509 findings are browser-side defense-in-depth gaps of the same class as the documented digest residual. The real route recomputes the canonical digest (`projectHealthRoute.js:448-455`, `:613`) and refuses a tampered report before it is served, so neither is a route compromise. They do not change W491-O1's fixed verdict. Because this slice is validation-only (new files only), no source change was made for W509-O1/O2; recommended follow-up is to compare summary classification counts to the sum of dimension counts and to compare freshness counts to the evidence array lengths (plus define what `freshEvidenceCount` should be).

## 5. Test runs and full/package/secret evidence

| Run | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-p108-project-health-ui-status-validation.test.js` | **13 tests · 13 pass · 0 fail · 0 skipped · 0 cancelled** (≈0.12–0.19 s) |
| Focused Project Health regression files (route, route-fixes, route-wired, w478 UI, w504 status-fix, w491 validation, this new file; 7 files) | **61 tests · 59 pass · 0 fail · 2 skipped** (the two opt-in live gates) |
| Full local-runtime suite (`cd apps/local-runtime && node --test --test-concurrency=2 test/*.test.js`) | **exit 1 · 2538 tests · 2461 pass · 2 fail · 75 skipped · 0 cancelled** (≈359.1 s; log `/tmp/w509-local-runtime-full.log`) — both failures pre-exist at base and are unrelated to SW-504/SW-509 (see §5.1) |
| All 26 package suites (`node --test test/*.test.js` per `packages/*/test`, sequential) | **26/26 exit 0 · 2110 tests · 2108 pass · 0 fail · 2 skipped · 0 cancelled** |
| Opt-in W491 live Chromium gate (`SHALL_V10_P108_PROJECT_HEALTH_UI_VALIDATION=1`, existing test re-run, evidence to `/tmp`) | **2 tests · 2 pass · 0 fail · 0 skipped** (~26.9 s) — `ok:true`; 15 rejected probes; flip probe `rejected:true`; findings `[W491-O1 FIXED, W491-O2 OPEN_OBSERVATION]` |
| `node scripts/secret-scan.mjs` (after staging the 3 scoped files) | **passed — 1998 tracked text files · 0 findings (current tree only)** (exit 0) |

### 5.1 Full-suite accounting / side effects

- **Full local-runtime suite:** exit 1, **2538 tests · 2461 pass · 2 fail · 75 skipped · 0 cancelled** (≈359.1 s; Node v24.15.0). The two failures are pre-existing at base `112b62b9` and do not read any of the three new SW-509 files:
  1. `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` (1 failure, `SW-500 validation evidence …`) — the SW-500 validation evidence pins `pinnedInputs.v3ClientSha256 = 394c5969…`, while `v3-client.js` at `112b62b9` hashes `6ca115a9…` (and at the pre-fix parent `01662fbb` it hashed `dc12b5cc…`). Reproduced in a clean `git archive 112b62b9` and in a clean `git archive 01662fbb` (also fails there) → stale pin already exists at base, not introduced by SW-504 or SW-509.
  2. `apps/local-runtime/test/v10-r01-real-source-manifest.test.js` (1 failure) — "main-generated evidence must be checked on that main branch": a worker branch `swarm/…` is expected to fail this main-only manifest check (also recorded in the w504 report).
  The w504-reported 9 ledger failures are gone at this refreshed base; no other failure remains. Full suite side effect: the pre-existing updater test rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; reverted with `git checkout --` and NOT committed. `git status --short` after revert shows only the 3 new files.
- Side effect check: `git status --short` after the full suite is recorded in the evidence JSON; any pre-existing updater-test rewrite of `reports/evidence/v64-app-bundle-updater-2026-12-22.json` is reverted with `git checkout --` and is not part of this commit.

## 6. Limits (recorded honestly)

1. **Digest is still not recomputed in the browser** (§3.8): the fix validates internal coherence, not report integrity. A coherent payload rewritten with a stale digest is accepted by the browser checker; the route recomputes/refuses before serving.
2. **W509-O1 / W509-O2 remain open** (Low, defense-in-depth, accepted today and visible in the painted view). Validation-only scope: no source edit; they need a future source slice.
3. **Default new test is VM/static level**, not a browser: it loads the real block and calls the real checker/render/loader functions. Browser proof is the opt-in live gate re-run recorded above; new-file evidence JSON itself is VM/static plus a cited external live run whose raw evidence is `/tmp` only (not committed, so not independently inspectable from the repo — it is a re-run of the existing committed gate code at this base).
4. **Fixtures are synthetic**: the unhealthy/high fixture is the real-shape w478 fixture; healthy/unknown/degraded envelopes come from the real evaluator on this test's own synthetic inputs; provenance is a shape-valid all-supplied synthetic envelope.
5. **Single fixture mutation matrix** (83 variants) is not exhaustive over every field of the payload; it covers the W491-O1 status/severity flip, dimension status/severity/counts/reasonCodes, summary-vs-dimension/freshness counters and category routing. No adversarial fuzzing/browser DOM execution was done in the default test.
6. **W491-O2** (inherited observer route 200 vs owner-only UI gate info observation) is untouched, not in this slice.
7. No route/adapter/evaluator/app.js change, no real owner data, no provider/credential/external network; the live gate uses loopback temp runtime/IdP as documented by w491.

## 7. Commit

New files only on `swarm/v7-p108-project-health-ui-status-validation`; commit SHA and final full-suite/secret-scan results are reported to the Lead (not embedded here to avoid self-reference).
