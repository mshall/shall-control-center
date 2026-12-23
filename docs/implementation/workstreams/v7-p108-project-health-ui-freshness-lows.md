# V7.1 P1-08 / H05 (SW-532) — Project Health UI freshness lows (W524-O1, W524-O2)

> **Status:** **FIXED — VM/static validated** on base `46310499`: the two Low defense-in-depth observations from the SW-524 validation (W524-O1, W524-O2) are closed in the browser Project Health checker. The new `v10-p108-project-health-ui-freshness-lows` test file is **10/10 pass**; **11/11** W524-O1/O2 forgeries accepted by `46310499` are refused by the fixed source (`0/11` leak). The w478 fixture and all nine coherent real-evaluator scenarios remain accepted. The documented digest non-recompute limit is unchanged (route still recomputes before serving).
> **Task ID:** SW-532/P1-08/H05 · **Branch:** `swarm/v7-p108-project-health-ui-freshness-lows` · **Base:** `46310499f3951fc0a4348201c060296d07b456ce`
> **Worktree:** `.worktrees/worker-532-health-ui-lows` · **Worker:** `w532-health-ui-lows` · **Tree:** `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64

## 1. Files changed

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | **FIX** — freshness-evidence entry shape validator; coverage/security freshness↔evidence equivalence + observation-field consistency; CI `current` strict boolean; freshness-issue view renders string-typed fields only. |
| `apps/local-runtime/test/v10-p108-project-health-ui-freshness-lows.test.js` | **NEW** — 10 VM/static tests for W524-O1/O2, positive controls (w478 + 9 real-evaluator scenarios + extra evaluator edge cases), view safety, pre-fix sensitivity. |
| `apps/local-runtime/test/v10-p108-project-health-ui-counter-consistency-validation.test.js` | Minimal KNOWN-GAP probe update only (two `residual W524-*` test blocks now assert refusal; header/section comments updated). No other w524 test logic changed. |
| `docs/implementation/workstreams/v7-p108-project-health-ui-freshness-lows.md` | **NEW** — this record. |

No other production source, route, adapter, evaluator, package, ledger, help pin, fixture or evidence file was edited. The w515 test and the w478 fixture were left untouched (their coherent reports still pass unchanged).

## 2. Fix — what changed and why

### 2.1 W524-O1 — coverage/security freshness is tied to evidence; CI `current` is a strict boolean

- **Coverage/security evidence equivalence** (`v3Client.js:16127-16161`). Each dimension contributes one optional observation; `hasFreshness` (`freshness` not null/undefined) must equal `hasEvidence`:
  - coverage: `dimensions.coverage.percent` is set (`!== null && !== undefined`);
  - security: `dimensions.security.reasonCodes` does **not** contain `security_evidence_missing` (the evaluator adds that code exactly when the security section is missing; a supplied-but-empty record is `security_evidence_undated`, not missing).
- **Honest no-evidence branch.** When freshness is null the dimension must still look absent: `status === 'unknown'`, `stale === false`, `observedAt === null`, `ageHours === null`; and for security `posture === 'unknown'`, `criticalFindings === 0`, `highFindings === 0`, `secretScan === null`. This stops nulling freshness **and** the stale flags/observation from slipping through, and rejects phantom posture/freshness on missing evidence.
- **With-evidence branch.** `freshness` must be a known state (existing `hasOwnProperty` check), `stale` must equal `freshness === 'stale'`, and the observation shape must follow the evaluator's `freshnessOf`:
  - `fresh` / `stale`: `observedAt` is an ISO date and `ageHours` is a finite non-negative number;
  - `undated`: `observedAt === null` and `ageHours === null`;
  - `future`: `observedAt` is an ISO date and `ageHours === null`.
- **CI `current` strict boolean** (`v3Client.js:16118`). Every `dimensions.ci.runs[]` must have `typeof current === 'boolean'`. Previously only `current === true` was counted and a missing/string/number `current` was silently treated as not-current. Only a boolean `true` now contributes to the tally.
- **Effect on the original probes:** the W524-O1 `stale`-coverage report with `coverage.freshness=null`, cleared stale evidence/count/summary and `state='fresh'` is refused (`ui/unexpected-shape`, 200); the w478 phantom coverage (`coverage.freshness='fresh'`, `freshEvidenceCount=3`) is refused; the equivalent security hidden/phantom probes and all non-boolean CI `current` values are refused. Honest `coverage-missing`, `no-evidence`, w478 (missing coverage/security), `undated`, `future` and `mixed-stale-undated` evaluator reports remain accepted.

### 2.2 W524-O2 — freshness evidence entries are shape-validated; view renders safe strings only

- **Entry validator** `v7PhFreshnessEvidenceOk(entry, bucket)` (`v3Client.js:15826-15852`) runs for every `staleEvidence` / `undatedEvidence` / `futureEvidence` entry (`v3Client.js:16085`). An entry must be a plain record (not primitive/array/null) with **exactly** the evaluator's five fields: `category`, `id`, `observedAt`, `ageHours`, `reason`. `category` must be one of `ci`, `checks`, `dependencies`, `coverage`, `security`, `delivery`; `id` a non-empty string ≤ 160 chars; `reason` a string. Bucket shapes:
  - stale: reason `evidence_older_than_policy` or `caller_marked_stale`, category not `delivery`, valid ISO `observedAt`, finite `ageHours >= 0`;
  - undated: reason `timestamp_missing_or_invalid`, `observedAt === null`, `ageHours === null`;
  - future: reason `timestamp_in_future`, valid ISO `observedAt`, `ageHours === null`.
- **Effect:** `42`, `{}`, `['x']`, partial/forged `{category,id,reason}` records, extra/missing fields, wrong category/reason, wrong timestamp/age shape are all refused even when the array length still equals the count and the item tally. Real evaluator entries (`{category,id,observedAt,ageHours,reason}` exactly) remain accepted.
- **View safety** (`v3Client.js:16326-16331`, used at `:16369`). The freshness-issues list now maps entries through `v7PhFreshnessIssueHtml`: a non-record becomes the fixed text `unrecognized evidence entry`; `category`/`id` are used only when `typeof === 'string'` (category fallback `evidence`), all `esc(...)`-escaped. The old `String(entry)` / `String(entry.category ...)` coercion is gone. Calling the view directly with a forged entry no longer renders `<li>42</li>` or `[object Object]`.

## 3. Verification and evidence

| Run | Result |
|---|---|
| `node --test test/v10-p108-project-health-ui-freshness-lows.test.js` (apps/local-runtime) | **10 tests · 10 pass · 0 fail · 0 skipped · 0 cancelled** (≈0.09 s) |
| `node --test test/v10-p108-project-health-ui-counter-consistency-validation.test.js` (w524 probes updated) | **15 tests · 15 pass** (the two W524 probes now assert refusal; pre-fix diagnostics unchanged: 23/23→0/23 and 70/83→0/83) |
| `node --test test/v10-p108-project-health-ui-counter-consistency.test.js` (w515, untouched) | **12 tests · 12 pass** |
| `node --test test/*project-health*.test.js` (13 files) | **157 tests · 155 pass · 0 fail · 2 skipped · 0 cancelled** (≈3.8 s; 2 skipped = opt-in live gates) |
| Full local-runtime (`node --test --test-concurrency=2 test/*.test.js`) | **exit 1 · 2653 tests · 2572 pass · 6 fail · 75 skipped · 0 cancelled** (≈247.9 s) — accounting in §4 |
| All 26 package suites (`cd packages/<name> && node --test test/*.test.js`, sequential) | **26/26 exit 0 · 2110 tests · 2108 pass · 0 fail · 2 skipped · 0 cancelled** (≈31.7 s summed duration) |
| `node scripts/secret-scan.mjs` (after staging the 4 files) | **passed — 2041 tracked text files · 0 findings (current tree only)** (exit 0) |
| Opt-in live Chromium gate | **not run** (optional in this slice; default tests are VM/static, no browser/network/credentials) |

### 3.1 Full-suite / package / secret-scan accounting

- Full-suite failures **caused by this expected source change**: 3 help-pin assertions pin the previous `v3-client.js` SHA-256 (`fe9ccad8…` at base `46310499`; now `6430b63c…`):
  1. `v10-h08-help-ui-inventory-validation.test.js` — "SW-527 reachability …" (`pinnedInputs.v3ClientSha256`);
  2. `v10-h08-help-ui-inventory-validation.test.js` — "SW-527 validation evidence …" (`v3ClientSha256 equals the current actual sha256`);
  3. `v10-help-new-ui-triggers.test.js` — "SW-527 pins …".
  These pin files are outside SW-532 scope; the parallel ledger-pins worker must re-pin the `v3ClientSha256` inputs. No other SW-532-caused failure.
- Full-suite failures **pre-existing at base / environment** (do not read the changed source):
  4. `v10-high-findings-ledger-validation.test.js` — "negative controls …": `v10-r05-additional-fault-evidence-2026-12-23.json` recorded byte length 57824 vs actual (pre-existing pin drift at base).
  5. `v10-r01-real-source-manifest.test.js` — "committed real evidence …": main-only guard expects branch `main` (branch is the worker branch).
  6. `v7-p003-egress-consume-once-validation.test.js` — "W518 pre-fix sensitivity (runtime)": the temp shadow tree expects `REPO_ROOT/node_modules`, which lives at the main checkout, not a worker worktree.
- **Side effect reverted:** the full-suite updater rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; reverted with `git checkout --` and not staged/committed.
- All 26 package suites passed (exit 0): 2110 tests, 2108 pass, 0 fail, 2 skipped, 0 cancelled.
- Secret scan after staging the four files: passed, 2041 tracked text files, 0 findings (current tree only), exit 0.

### 3.2 Pre-fix sensitivity (same probes against both blocks)

The new test loads `git show 46310499:apps/local-runtime/src/v3-client.js` into the same VM and runs the **same 11 probes** through both checkers; it emits `pre-fix leaks 11/11; fixed leaks 0/11` and asserts both.

| Probe | 46310499 | fixed |
|---|---|---|
| W524-O1 nulled coverage freshness (stale audit cleared, state `fresh`) | accepts | rejects |
| W524-O1 phantom fresh coverage on w478 | accepts | rejects |
| W524-O1 nulled security freshness (mixed stale/undated) | accepts | rejects |
| W524-O1 phantom fresh security on no-evidence | accepts | rejects |
| W524-O1 CI `current = "true"` (tally adjusted) | accepts | rejects |
| W524-O2 staleEvidence `[42]` / `[{}]` / partial forged record / `[["x"]]` | accepts | rejects |
| W524-O2 undatedEvidence `[42]` / futureEvidence `[42]` | accepts | rejects |

## 4. Limits (recorded honestly)

1. **Digest still not recomputed in the browser** (pre-existing SW-504/509/515/524 documented limit; unchanged). The route recomputes and compares `digestProjectHealth(report) === report.digest` before serving.
2. **Evidence-entry validation is shape-only.** It checks record fields, allowed category, reason/bucket consistency and timestamp/age shape; it does **not** cross-match an entry's `category`/`id`/`observedAt`/`ageHours` to a detail row or recompute ages. A shape-valid but invented entry id would still pass; this is the same per-item-content boundary documented by the w515/524 records, not newly introduced.
3. **The freshness↔evidence equivalence is the evaluator contract**, derived from dimension fields rather than provenance: `coverage.percent !== null` and the absence of `security_evidence_missing`. Provenance `sections.*.supplied` is not used because the real adapter marks coverage/security `not_persisted` while synthetic evaluator envelopes mark every section supplied.
4. **Pre-existing out-of-scope observation found while writing positive controls:** the browser tally counts CI/checks/dependencies/coverage/security observations only, while the evaluator's `finalizeFreshness` also puts `delivery`-category undated/future rows into the evidence arrays/counts. A real evaluator report containing an undated delivery is therefore rejected by the existing tally check (a pre-existing over-rejection, unrelated to W524-O1/O2; not changed in this slice). The new entry shape validator accepts the `delivery` category in undated/future buckets so it does not add to that issue.
5. **Fixtures are synthetic** (w478 real-shape fixture + real evaluator on synthetic inputs; no real owner data, provider, credential or external network). No live Chromium gate was run; no browser proof is claimed.
6. **Matrices are targeted, not exhaustive fuzzing**: coverage/security equivalence + field consistency, CI `current` types, all three evidence buckets and the view. Other report validators and routes were not modified.
7. **Full-suite/package results** see §3.1: 3 expected `v3-client` hash-pin failures for the ledger-pins worker, 3 pre-existing base/worktree failures; no SW-532-caused project-health failure.

## 5. Commit

Scoped commit on `swarm/v7-p108-project-health-ui-freshness-lows` (base `46310499`): the four files in §1 only. SHA reported to the Lead (not embedded here to avoid self-reference).
