# V7.1 P1-08 / H05 (SW-515) — Project Health UI counter consistency (W509-O1, W509-O2)

> **Status:** **IMPLEMENTED + DEFAULT/FOCUSED/LIVE TESTS PASS** at base `139107d5` — the two W509 browser-side residual gaps are closed in `v3-client.js`. Full suite has 2 failures: one is the help-inventory `v3-client.js` hash pin invalidated by this scoped edit (needs the help slice to re-pin), one is the main-branch-only manifest guard. No functional test failure.
> **Task ID:** SW-515/P1-08/H05 · **Branch:** `swarm/v7-p108-project-health-ui-counter-consistency` · **Base:** `139107d5c5914a062ddc7c894fad35c39a73b165` · **Worktree:** `.worktrees/worker-515-health-ui-counters` · **Worker:** `w515-health-ui-counters` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64

## 1. Files changed (scoped)

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | Project Health checker: `v7PhSameJson` structural equality; classification buckets must be the exact filtered `report.reasons` entries; summary classification counters must equal the actual classification counts; freshness counts must equal evidence array lengths; freshness state and all four freshness counts must agree with the evidence observations in the report details. |
| `apps/local-runtime/test/v10-p108-project-health-ui-counter-consistency.test.js` | **NEW** — 12 VM/static tests covering W509-O1/O2, the original probes, both directions of every counter/array tie, state semantics, fresh-count derivation, and real-evaluator over-rejection guards. |
| `apps/local-runtime/test/v10-p108-project-health-ui-status-validation.test.js` | Minimal W509 KNOWN-GAP probes flipped to fixed (refused now, baseline still accepted) + header comment; the XSS fixture keeps its mutated reason and its `unhealthyReasons` copy coherent. |
| `apps/local-runtime/test/v10-p108-project-health-ui.test.js` | One fixture-coherence line in the XSS probe (`unhealthyReasons[0] = reasons[0]`) after the existing hostile reason mutation. No assertion weakened. |
| `docs/implementation/workstreams/v7-p108-project-health-ui-counter-consistency.md` | This record. |

No `app.js`, route, adapter, evaluator, CSS, manifest, lockfile or other doc edit. The W509 validation-only record (`v7-p108-project-health-ui-status-validation.md`) is left as the historical observation that opened W509-O1/O2; its two gap probes now assert the fix.

## 2. What the previous checker missed

- **W509-O1** — `v7PhCheckedPayload` checked bucket lengths/classification shapes and dimension-vs-reason counts, but never required the buckets to be the reasons they claim to classify, nor the summary classification counters to equal the real reason counts. A colluding summary+buckets pair (`blockerCount=0`, `warningCount=4`, `unhealthyReasons=[]`, duplicated `warningReasons`) was accepted while `report.reasons` still held 1 blocker; the view then painted `blockers 0 · unknown 4 · warnings 4` next to one blocker article.
- **W509-O2** — `freshness.staleCount/undatedCount/futureCount` were only matched to the mirror summary counters, not to `staleEvidence/undatedEvidence/futureEvidence` array lengths; `freshEvidenceCount` was only shape-checked (99 accepted, painted `fresh 99`). The evaluator contract (`finalizeFreshness`) ties `staleCount/undatedCount/futureCount` to those arrays, `freshEvidenceCount` to fresh `freshnessOf` registrations, and `state` to those counts: `stale` if stale/future evidence exists; `unknown` if no stale/future and (undated evidence exists or `freshEvidenceCount === 0`); otherwise `fresh`.

## 3. Fix

### 3.1 W509-O1 — classification counters and buckets (`v3-client.js:15890-15909`, `:15978-15997`)

- New `v7PhSameJson(left, right)` — structural JSON equality (object key order independent; array order significant; no coercion).
- After the existing reason/bucket shape checks, every classification bucket (`unhealthyReasons`/`unknownReasons`/`warningReasons`) must have the same length as `report.reasons.filter(reason => reason.classification === classification)` and be deep-equal entry-by-entry in the same order. Duplicate, missing, rewritten (message/category/severity/evidenceIds/owner) or reordered bucket entries are refused.
- `summary.blockerCount/unknownCount/warningCount` must equal the counts computed from `report.reasons`. Because the existing dimension loop already requires every dimension's three counts (and reasonCodes/status/severity) to equal its own filtered reasons, the summary counters now reconcile with both `report.reasons` and the sum of the eight dimension counts.
- Result: the original W509-O1 forged summary+buckets payload is refused with `ui/unexpected-shape` (status 200), and the coherent w478 baseline (`blockers 1 · unknown 4 · warnings 3` with one blocker article) remains accepted and rendered.

### 3.2 W509-O2 — freshness counters (`v3-client.js:16064-16101`)

- `freshness.staleCount/undatedCount/futureCount` must each equal the length of their own evidence array.
- `freshness.state` must match the evaluator's `finalizeFreshness` contract given those counts and `freshEvidenceCount` (`stale` requires stale or future evidence; a non-stale state must not have any; `fresh` requires no undated evidence and fresh > 0; `unknown` requires undated > 0 or fresh === 0).
- All four freshness counts are derived from the observations the report itself shows and must equal that tally:
  - `dimensions.ci.runs`: only `current === true` runs count (superseded runs were never registered by the evaluator);
  - every `dimensions.checks.checks` row;
  - every `dimensions.dependencies.dependencies` row;
  - one observation for `dimensions.coverage.freshness` and one for `dimensions.security.freshness` when that field is non-null.
  Each observation's `freshness` must be one of `fresh|stale|undated|future`; the three arrays must exist, and every counted row must be an object. `freshEvidenceCount` is no longer a trusted free-standing number: it must equal the number of fresh observations (e.g. 5 for a fully fresh evaluator report: CI + check + dependency + coverage + security; 2 for the w478 fixture: its two fresh checks).
- Result: count=1 with an empty evidence array (summary mirrored), a cleared/duplicated evidence array with the old count, any other fresh count, a stale/undated/future item whose tally no longer matches, wrong item freshness states, and a mismatched `freshness.state` are all refused. Real evaluator stale/undated/future reports with non-empty arrays remain accepted.

## 4. Tests and evidence

All commands run from the worker worktree on Node v24.15.0.

| Run | Result |
|---|---|
| `node --test test/v10-p108-project-health-ui-counter-consistency.test.js` (in `apps/local-runtime`) | **12 tests · 12 pass · 0 fail · 0 skipped** |
| `node --test test/v10-p108-project-health-ui-status-validation.test.js` (updated gap probes) | **13 tests · 13 pass · 0 fail · 0 skipped**; pre-fix sensitivity still `70/83 → 0/83` |
| Focused Project Health UI files (counter-consistency, status-validation, status-fix, w478 UI, w491 validation) | **43 tests · 41 pass · 0 fail · 2 skipped** (the two opt-in live gates) |
| All 12 Project Health test files (`*project-health*.test.js`) | **132 tests · 130 pass · 0 fail · 2 skipped** |
| All package suites (`node --test test/*.test.js` per package with tests) | see §4.1 |
| Full local-runtime suite (`node --test --test-concurrency=2 test/*.test.js`) | see §4.1 |
| `node scripts/secret-scan.mjs` | see §4.1 |
| Opt-in live Chromium gate (`SHALL_V10_P108_PROJECT_HEALTH_UI_VALIDATION=1`, evidence to `/tmp`) | see §4.1 |
| One-off base sensitivity (VM, not committed as a test): original W509-O1 forgery + W509-O2 `staleCount=1`/empty array + `freshEvidenceCount=99` | **base `139107d5`: accepted ×3; fixed source: refused ×3** |

### 4.1 Full-suite / package / secret-scan evidence

- **All 26 package suites** (`cd packages/<name> && node --test test/*.test.js`, sequential): **26/26 exit 0 · 2110 tests · 2108 pass · 0 fail · 2 skipped · 0 cancelled**.
- **Full local-runtime suite** (`node --test --test-concurrency=2 test/*.test.js`, Node v24.15.0): **exit 1 · 2550 tests · 2473 pass · 2 fail · 75 skipped · 0 cancelled** (≈519.9 s). The 12 new tests are included; the base run had 2538 tests. The two failures are:
  1. `v10-h08-help-ui-inventory-validation.test.js` — "v3ClientSha256 equals the current actual sha256 of apps/local-runtime/src/v3-client.js". Its `pinnedInputs.v3ClientSha256 = 6ca115a9…` was the base `139107d5` file hash; this slice's scoped `v3-client.js` edit changes the actual hash to `fd841b17…`. **A help-inventory re-pin is required whenever `v3-client.js` changes**; that file/evidence is outside this slice's scope (help worker w516 / integrator must re-pin; do not weaken the assertion). This failure is caused by the scoped edit and did not exist at base.
  2. `v10-r01-real-source-manifest.test.js` — "main-generated evidence must be checked on that main branch" (`actual 'swarm/v7-p108-project-health-ui-counter-consistency'` vs `expected 'main'`): the documented main-only manifest check, expected to fail on any worker branch (same as W504), not caused by this slice.
- **Full-suite side effect:** the pre-existing updater test rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; reverted with `git checkout --` and not staged/committed. `git status --short` before the commit showed only the 5 scoped files.
- **Secret scan** (after staging the 5 scoped files): `node scripts/secret-scan.mjs` → **exit 0 · `secret scan passed: 2005 tracked text files, 0 findings (current tree only)`**.
- **Opt-in live Chromium gate** (`SHALL_V10_P108_PROJECT_HEALTH_UI_VALIDATION=1`, evidence/screenshots in `/tmp` only): **2 tests · 2 pass · 0 fail · 0 skipped** (≈35.3 s, Chromium 161.0.8219.4, `ok:true`). It exercised the real wired route + temp runtime + loopback IdP + the real fixed client: 0 requests before selection/click, one bare zero-input GET, real report rendered, dishonest payloads refused, 503 cleared/recovered, non-owner blocked. Evidence findings remain `W491-O1 FIXED`, `W491-O2 OPEN_OBSERVATION`; 15 rejected probes still refused; 7 screenshots saved to `/tmp/w515-ph-validation-shots` (not committed).

### 4.2 New test coverage (default, VM/static)

1. Baseline w478 fixture accepted; classification buckets deep-equal filtered reasons; summary counters equal actual counts and the dimension sums; freshness counts equal arrays and item tallies; rendered KPI/reason counts agree.
2. Original W509-O1 forged summary+buckets pair refused; valid report still accepted/rendered.
3. Summary classification counter matrix (0/2 blocker, 3/5 unknown, 2/4 warning, 7/9 reasonCount) refused.
4. Bucket mutation matrix: duplicate warning/unknown entry replacing a sibling with unchanged length/count, rewritten message/evidenceIds/severity/category, warning/unknown reorder — all refused.
5. Summary↔dimension collusion: hiding a blocker in summary+buckets refused; also rewriting the checks dimension counters to match the forgery refused because its own reason is still a blocker.
6. Original W509-O2 probes: each `count=1` with an empty array + mirrored summary count, and `freshEvidenceCount=99` — refused.
7. Adding an evidence row while its count stays 0, and count=1 with the array cleared — refused.
8. Real evaluator stale (`coverage.observedAt` old), undated (`coverage = {percent}`) and future (`coverage.observedAt` future) reports: non-empty evidence arrays, accepted; zeroing the count while array stays non-empty, duplicating the array row, and emptying the array with the count intact — refused.
9. `freshness.state` consistency: stale/unknown/fresh flips against real evaluator scenarios all refused.
10. `freshEvidenceCount`: 0/1/3/99 values against the fixture's 2 fresh checks refused; unknown state + fresh 0 cannot hide the 2 fresh checks; a check relabelled stale/undated, missing freshness, or nonsense freshness refused; only current CI runs count (real healthy evaluator fresh=5; marking the CI run non-current refused).
11. Coherent real-evaluator healthy / unknown / degraded / no-evidence reports accepted and reconciled (counters, buckets, dimension sums, freshness arrays/tallies/state).
12. Structural equality guard: equal JSON with a different object key order is still accepted (no false rejection).

## 5. Limits (recorded honestly)

1. **Digest is still not recomputed in the browser** — unchanged from W509 §3.8; the route recomputes and compares the canonical digest before serving, so the browser checker validates internal coherence, not report authenticity. A fully self-consistent forged report is still accepted (same trust boundary as before; a forged `digest` is not detected here).
2. **Freshness evidence-row content is not cross-matched to source items.** The fix reconciles counts with array lengths and with the per-observation freshness fields shown in the report details; it does not match each `staleEvidence`/`undatedEvidence`/`futureEvidence` object's `category`/`id`/timestamps to a source row. Such content already receives the same shape-only treatment as the rest of the detail rows.
3. **Browser-side defense-in-depth only.** No route/adapter/evaluator change; the real route already recomputes the digest. W491-O2 (inherited observer route 200 vs owner-only UI gate info observation) is untouched.
4. **Fixtures are synthetic** — the w478 real-shape fixture and real evaluator outputs on synthetic inputs; no real owner data, provider/credential or external network.
5. **Default new test is VM/static**, not a browser run. Live evidence (if run) is recorded in §4.1; any live run used only loopback temp runtime and `/tmp` evidence/screenshots.
6. **Help-inventory `v3-client.js` hash pin follow-up:** `v10-h08-help-ui-inventory-validation.test.js` pins the base `139107d5` v3-client hash `6ca115a9…`; this slice's required scoped edit moves the actual hash to `fd841b17…`. The help slice/integrator must re-pin that evidence (out of scope here; do not weaken the assertion). At base that pin was current, so this is the one new full-suite failure caused by this edit.

## 6. Commit

Scoped commit on `swarm/v7-p108-project-health-ui-counter-consistency`; final SHA is reported to the Lead (not embedded here to avoid self-reference).
