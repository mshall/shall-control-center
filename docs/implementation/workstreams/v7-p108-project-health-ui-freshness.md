# V7.1 P1-08 / H05 (SW-548) — Project Health UI CI current tie + delivery freshness tally

> **Status:** **FIXED — VM/static validated** on base `ac8a380f`: the two Low residuals recorded by the SW-541 independent validation — **W541-O1** (CI `current` was a strict boolean but not tied to latest-per-workflow) and the **delivery-category undated/future tally residual** — are closed in the browser Project Health checker. The new `v10-p108-project-health-ui-ci-freshness` test file is **4/4 pass**; the **17** W541-O1 probes and the **4** hidden-delivery probes accepted by `ac8a380f` are refused by the fixed source (`0` leak). The unchanged w478 fixture and all real-evaluator positive scenarios remain accepted. The documented browser digest non-recompute limit is unchanged (route still recomputes before serving).
> **Task ID:** SW-548/P1-08/H05 · **Branch:** `swarm/v7-p108-project-health-ui-ci-freshness-residuals` · **Base:** `ac8a380facc6abb35d3107c5b8014e73d0c4c331`
> **Worktree:** `.worktrees/worker-548-health-ci-freshness` · **Worker:** `w548-health-ci-freshness` · **Tree:** `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64

## 1. Files changed

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | **FIX** — CI current is tied to latest-per-workflow (exactly one current per workflow), the CI current-run counters and `ci_evidence_missing`; `delivery` undated/future rows now contribute to the browser freshness tally with matching delivery detail counters. |
| `apps/local-runtime/test/v10-p108-project-health-ui-ci-freshness.test.js` | **NEW** — 4 VM/static tests: coherent real-evaluator CI/delivery positives, the W541-O1 rejection matrix, the delivery-tally rejection matrix and pre-fix sensitivity. |
| `apps/local-runtime/test/v10-p108-project-health-ui-freshness-lows-validation.test.js` | Minimal KNOWN-probe update only: the two residual test blocks now assert the fixed behavior (delivery reports accepted; W541-O1 hidden/emptied probes refused). Section comment updated. No other test logic changed. |
| `docs/implementation/workstreams/v7-p108-project-health-ui-freshness.md` | **NEW** — this record. |

No other production source, `app.js`, route, adapter, evaluator, package, manifest, ledger, help pin, fixture or evidence file was edited. The w478 fixture and the w515/w524/w532 tests are untouched and still pass.

## 2. Fix — what changed and why

### 2.1 W541-O1 — CI `current` is tied to the latest run per workflow and to the CI counts

`v7PhCheckedPayload` (`apps/local-runtime/src/v3-client.js:16115-16176`) now mirrors `evaluateCi`:

- Every `dimensions.ci.runs[]` must be a record with non-empty `workflow` and `id`, boolean `current`, a known `freshness` enum, and an observation shape matching the evaluator's `freshnessOf`: `fresh`/`stale` need an ISO `observedAt` plus finite non-negative `ageHours`; `undated` needs `observedAt:null` and `ageHours:null`; `future` needs an ISO `observedAt` and `ageHours:null`.
- Runs are grouped by `workflow`; the latest is the greatest `observedAt` (null sorts below any date), with equal timestamps broken by the lexicographically greater run id — the evaluator's sort/tie-break. **Exactly one run per workflow must be `current:true`, and it must be that latest run.** A stale latest run can no longer be relabelled `current:false`; an older run cannot be made current; two runs in one workflow cannot both be current.
- `counts.runs === runs.length`, `counts.workflows ===` distinct workflow count, `counts.currentRuns ===` the number of current runs, `counts.superseded === runs.length - currentRuns`, and `counts.stale` / `counts.undated` / `counts.future` equal the same buckets over the current runs only.
- `ci_evidence_missing` is present in `dimensions.ci.reasonCodes` **exactly when** `runs` is empty (the evaluator's two early returns: missing section or empty list). A non-empty run set always has a current run.

Effect on the recorded probes: the W541-O1 original (`stale CI run current:false` with stale evidence/count/summary cleared and state `fresh`) and its fully rebalanced variant (CI current-run counters zeroed) are both refused (`ui/unexpected-shape`, 200). `healthy` with `ci.runs=[]` and `freshEvidenceCount` lowered to 4 is refused; the same report with every CI counter zeroed and no `ci_evidence_missing` is refused by the empty-runs tie. Valid `ci-empty` / `no-evidence` / w478 reports (empty CI with `ci_evidence_missing`) remain accepted.

### 2.2 Delivery-category undated/future tally residual

Evaluator source inspected (`evaluateDelivery` / `finalizeFreshness` in `packages/shall-product/src/projectHealth.js`): a delivery row never contributes a fresh or stale observation. A null timestamp pushes a `delivery` undated evidence entry and bumps `delivery.counts.undated`; a timestamp later than the injected `now` pushes a future entry and bumps `delivery.counts.future`. Delivery rows within the delivery window (including old-but-dated ones) do not enter the freshness tally at all.

The checker (`apps/local-runtime/src/v3-client.js:16216-16236`) now mirrors that: it requires `dimensions.delivery.deliveries` to be an array, requires each row's `observedAt` to be null or ISO, adds null-`observedAt` rows to `observedFreshness.undated` and rows later than `report.evaluatedAt` to `observedFreshness.future`, and requires `dimensions.delivery.counts.undated` / `.future` to equal those row counts. It never adds delivery to fresh or stale.

Effect: real evaluator reports with an undated delivery, a future delivery, both, or delivery-only evidence are now accepted and tallied; `ac8a380f` rejected every such report as `ui/unexpected-shape`. Clearing the undated/future evidence row, count, summary and state while the delivery row is still undated/future is refused; a delivery detail counter that disagrees with its rows is refused; a non-null non-ISO `observedAt` on a delivery row is refused.

## 3. Verification

| Run | Result |
|---|---|
| `node --test test/v10-p108-project-health-ui-ci-freshness.test.js` (apps/local-runtime) | **4 tests · 4 pass · 0 fail · 0 skipped · 0 cancelled** (≈0.11 s) |
| `node --test test/v10-p108-project-health-ui-freshness-lows-validation.test.js` (the two residual traps flipped) | **15 tests · 15 pass · 0 fail · 0 skipped**; diagnostics `pre-fix leaks 43/43; fixed leaks 0/43` unchanged |
| `node --test test/*project-health*.test.js` (16 files) | **176 tests · 174 pass · 0 fail · 2 skipped · 0 cancelled** (≈3.4 s; 2 skipped are the opt-in live gates) |
| Full local-runtime (`node --test --test-concurrency=2 test/*.test.js`) | **exit 1 · 2753 tests · 2672 pass · 6 fail · 75 skipped · 0 cancelled** (≈398.8 s) — accounting below |
| All 26 package suites (`cd packages/<name> && node --test test/*.test.js`, sequential) | **26/26 exit 0 · 2111 tests · 2109 pass · 0 fail · 2 skipped · 0 cancelled** |
| Ad-hoc randomized real-evaluator probe (not committed) | **400/400** evaluator outputs accepted: random CI run counts/workflows/statuses/timestamps including ties and empty CI, and random delivery timestamp shapes |
| `node scripts/secret-scan.mjs` (after staging the 4 files) | **passed — see §3.3** |
| Opt-in live Chromium gate | **not run** (VM/static only; no browser, network or credentials) |

### 3.1 Pre-fix sensitivity

The new test loads `git show ac8a380f:apps/local-runtime/src/v3-client.js` into the same VM and runs the same probes through both checkers.

- **W541-O1 probes:** `pre-fix leaks 17/17; fixed leaks 0/17`. All 17 are accepted by `ac8a380f`: original + rebalanced stale-CI hides, older-run-current, both-runs-current, 8 CI-count mismatches (`runs`, `workflows`, `currentRuns`, `superseded`, `stale`, `undated`, `future`), emptied original + zeroed-coherent, and 4 run-shape probes (`workflow`/`id` missing, fresh run `ageHours` missing, fresh run `observedAt:null`). The non-boolean `current` regression stays refused.
- **Delivery probes:** `6/6` rejected by the fixed checker; `4` were accepted by `ac8a380f` (cleared undated audit, cleared future audit, numeric `observedAt`, non-ISO `observedAt`). The 2 delivery-counter mismatch probes were already rejected by `ac8a380f` because its tally ignored delivery rows entirely; the fixed checker rejects them through the new delivery-counter tie.
- **Positive controls:** unchanged w478 fixture; 10 real-evaluator CI scenarios (healthy, stale current CI, two runs/one workflow, three workflows with superseded runs, equal timestamp broken by greater run id, equal timestamp + equal id, undated CI, future CI, empty CI list, no evidence); 6 real-evaluator delivery scenarios (undated, future, both, old dated, delivery-only undated, delivery-only future). All accepted; freshness tally/count/state assertions match the evaluator.

### 3.2 Full-suite failures — 6, none caused by the implemented fix logic

Four are **stale `v3-client.js` SHA pins** in help/validation tests outside SW-548 file scope. The new hash is `1d14cca5faadf84bbc0f9bae033d48420c8c1d966b2c50e2102c7f1babac1ed3`; the tests/evidence pins still hold the prior `6430b63ca83896aef3abed25ee748ea4e41a99c734c286688406fd23d4e48536`:

1. `v10-h08-help-ui-inventory-validation.test.js` — "SW-527 reachability — dedicated EN+AR content is reachable from five dedicated contextual entries…" (`v3ClientSha256`).
2. `v10-h08-help-ui-inventory-validation.test.js` — "SW-527 validation evidence — hashes recomputed, counts reproduced, static pins, history retained and limits consistent" (`v3ClientSha256` actual vs pin).
3. `v10-help-context-kpi-wording-validation.test.js` — "SW-545 source identity — v1.4.1 is 455747 bytes / fbe11368…, semantic 607cd49e…; pre-fix v1.4.0 is 454661 / b86a0bc1…" (`CLIENT_SHA`).
4. `v10-help-new-ui-triggers.test.js` — "SW-527 pins — validation evidence re-pins the changed hashes; help review state stays unreviewed / RED / no release claim; archived w487 snapshot untouched" (`pinnedInputs.v3ClientSha256`).

These pin files/evidence are outside the SW-548 ownership scope and were not edited; they need the pin-refresh owner (SW-532 recorded the same hand-off at its base). No other SW-548-caused failure.

Two are **pre-existing at base / worktree environment**:

5. `v10-r01-real-source-manifest.test.js` — "committed real evidence: digest verifies, source manifest re-hashes to the current tracked tree, and the gate is honestly blocked": main-only branch guard (`actual` branch ≠ `'main'`).
6. `v7-p003-egress-consume-once-validation.test.js` — "W518 pre-fix sensitivity (runtime)": temp shadow tree expects `REPO_ROOT/node_modules`, which lives at the main checkout, not under a worker worktree.

The full-suite updater side effect rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was reverted with `git checkout --` and is not staged/committed.

### 3.3 Secret scan / working tree

`node scripts/secret-scan.mjs` after staging the four changed/new files: **passed — 2075 tracked text files · 0 findings (current tree only)** (exit 0). After the full-suite updater side-effect revert, only the four files in §1 are staged; no other tracked file is modified.

## 4. Limits (recorded honestly)

1. **Digest still not recomputed in the browser** (pre-existing documented limit; unchanged). The route recomputes and compares `digestProjectHealth(report) === report.digest` before serving.
2. **Evidence-entry validation remains shape-only for content**: entries and CI/delivery observation shapes are checked and the headline tally is tied to the dimension rows, but an entry's id/category/observedAt/ageHours is not cross-matched to its detail row, and ages are not recomputed from the clock.
3. **CI tie scope**: the fix ties `current`/freshness counts to latest-per-workflow and `ci_evidence_missing`; the broader CI outcome counters (e.g. failed/pending/optional) are still not derived from run outcomes beyond the pre-existing `summary.failingMandatoryCiCount === counts.failedMandatory` check. The W541-O1 freshness/current contract is complete; this is a pre-existing adjacent shape area, not newly opened by SW-548.
4. **Tie-break is derived from the DTO**: `observedAt` is compared as the evaluator's ISO string (its `evaluatedAt` is ISO as well), and equal timestamps break by greater run id as `evaluateCi` does. The checker cannot see sub-millisecond inputs the evaluator compared before serialising them.
5. **Fixtures are synthetic** (w478 real-shape fixture + the real evaluator on synthetic inputs; no real owner data, provider, credential or external network). No live Chromium gate was run; no browser proof is claimed.
6. **Matrices are targeted, not exhaustive fuzzing**: the committed tests cover real-evaluator positives, the W541-O1 probe matrix, delivery undated/future positives and hide/conflict probes; a 400-input ad-hoc randomized evaluator probe was also accepted 400/400.
7. **Full-suite/package results:** four help/evidence `v3-client` hash pins need the pin owner's refresh, two are pre-existing worktree/main-guard failures; all 26 package suites pass (2111 tests).

## 5. Commit

Scoped commit on `swarm/v7-p108-project-health-ui-ci-freshness-residuals` (base `ac8a380f`): the four files in §1 only. SHA reported to the Lead (not embedded here to avoid self-reference).
