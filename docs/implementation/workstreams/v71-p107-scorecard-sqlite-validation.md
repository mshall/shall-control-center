# V7.1 P1-07 / SW-421 / R05 — independent SQLite scorecard adapter validation

> **Status:** **VALIDATION_ONLY · PASS — 40/40 recorded evaluations, 11/11 validation tests · findings F1–F3 low, no source edits, adapter unwired, not merged.** A fresh temp SQLite file with the **real 67-migration shall-store schema** + synthetic persisted lifecycle/integration documents was driven through the **real `scorecardSqliteAdapter.js`**. This is independent validation evidence, **not a certification**, release approval or routing-readiness claim.
>
> **Branch:** `swarm/v71-p107-scorecard-sqlite-validation` · **Worktree:** `.worktrees/worker-421-scorecard-validation`
> **Base:** `822a84488cef490f42b0d015b042d477f243dc72` · **Task:** `SW-421 / P1-07 / R05` · **Timeline tree:** `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64 · **Worker:** `w421-scorecard-validation`

**Inputs read:** `apps/local-runtime/src/scorecardSqliteAdapter.js` (SW-393), `apps/local-runtime/src/scorecardOutcomeAdapter.js`, `apps/local-runtime/test/v7-p107-scorecard-sqlite-adapter.test.js`, `apps/local-runtime/test/v7-p107-scorecard-adapter.test.js`, `docs/implementation/workstreams/v71-p107-scorecard-sqlite-adapter.md`, `docs/implementation/workstreams/v71-p107-scorecard-adapter.md`, `apps/local-runtime/src/lifecycleRuntime.js` / `lifecycleIntegration.js` (persisted shapes), `packages/shall-store/migrations/` (67 files), `packages/shall-store/src/migrate.js`, `packages/shall-product/src/adaptiveRoutingScorecards.js`, `packages/shall-product/src/projectHealth.js` (`redactSecrets`).

---

## 1. Scope files (new only; all inside this worktree)

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p107-scorecard-sqlite-validation.test.js` | **NEW** — independent validation: 11 `node:test` cases, 40 recorded evaluations, its own synthetic fixture builders (no helper imported from the adapter test), all assertions through the real adapter entry points. |
| `docs/implementation/workstreams/v71-p107-scorecard-sqlite-validation.md` | **NEW** — this handoff. |
| `reports/evidence/v71-p107-scorecard-sqlite-validation-2026-12-23.json` | **NEW** — generated evidence (`evaluationSummary: 40 total / 40 passed / 0 failed`, `result.ok: true`, verdict `PASS`, findings F1–F3). |

**Not edited:** no source, adapter, evaluator, route, UI, scheduler, migration, package export/manifest, dependency or lockfile. No merge, rebase, push or edit outside this worktree. Tests write nothing to the repo by default; the evidence JSON is written only when `SHALL_W421_SCORECARD_SQLITE_VALIDATION_EVIDENCE` is set.

---

## 2. Method (what the validation test does)

1. Creates a fresh `mkdtemp` SQLite file and applies the real `migrate()` from `packages/shall-store/src/migrate.js`: `applied.length === 67`, first `0001_init`, last `0067_v66_schedules`, matching the 67 `.sql` migration files. `PRAGMA journal_mode = DELETE` makes the byte comparison WAL-free.
2. Seeds `workforce_settings` with **4 synthetic** `shall.v7Lifecycle.run.v1` documents (`lr_w421_delivered`, `lr_w421_failed`, `lr_w421_pending`, `lr_w421_unrecordable`) and **1 synthetic** `shall.v7Lifecycle.integration.state.v1` document (delivered + failed candidates, an unrelated queue/candidate, an unrelated binding, `targetChecks`), 5 rows total. No real data is read or written.
3. Runs the **real** `loadScorecardSqliteSources` → `sanitize*` → `mapScorecardSqliteInput` → `buildScorecardSqliteBundle` → `buildScorecardFromSqlite` paths (read-only `DatabaseSync(..., { readOnly: true })`). `now` is injected (`2026-12-23T07:00:00.000Z`); labels are `{taskType:'coding', difficultyBucket:'standard', sensitivity:'synthetic', policyArm:'candidate'}`, policy `{minSamples:1}`.
4. Fixtures carry **22 synthetic sentinels** (prompt, prompt text, goal, title, task title, instructions, finding statement, evidence reason/expected/observed, receipt error/output/prompt, queue title, changed file, bundle, target check, other queue, block reason, cost note, unrelated binding) and two synthetic secret-shaped markers (`api_key=w421syntheticsecret0001` inside a criterion statement; `w421syntheticsecret0002` in a dropped cost receipt). They are not credentials.
5. Assertions use only the real adapter entry points; fixture builders, expected values, helper code and sentinels are own-authored here (nothing imported from `v7-p107-scorecard-sqlite-adapter.test.js`).
6. Evidence JSON is emitted from the evaluation bookkeeping; the final test writes it **before** asserting all recorded evaluations passed. Default `node --test` writes no file.

**No self-certification:** the verdict only says the 40 recorded validation checks passed. The evidence `result.note` and `scope.selfCertification: false` state it is not a certification; the adapter remains unwired (`unwired` evaluation).

---

## 3. Results (from the recorded evidence)

### 3.1 Real schema, adapter surface, unwired

| Check | Observed |
|---|---|
| Migrations on temp SQLite | **67 applied** (`0001_init` … `0067_v66_schedules`), equal to the 67 migration files |
| Seeded `workforce_settings` rows | **5** (4 lifecycle docs + 1 integration state); `tableCount: 169`; **no table name contains `scorecard`** (no persisted scorecard receipt store) |
| Exports | schema/version constants, 7 functions, frozen 7-item `SCORECARD_SQLITE_LIMITATIONS`, char limits `{identifier:160,text:200,statement:500}` |
| **Unwired** | **77** runtime source files scanned → **0** importers of `scorecardSqliteAdapter`; `app.js` and `index.js` mention no scorecard; `apps/local-runtime/package.json` exports mention no scorecard |

### 3.2 Read-only boundary (bytes / rows unchanged)

| Check | Observed |
|---|---|
| File SHA-256 before → after `loadScorecardSqliteSources` + `buildScorecardFromSqlite` | `13c106d765cb0ba814865ffde3fc3c609a3536f9217e96820a89bfbd1f4eeef4` → **identical** (`2,523,136` bytes) |
| Table row counts (all 169 tables) + `workforce_settings` rows | identical; `settingsRows: 5`, `settingsSha256: 39844cdeb98b727d1a01841163b40a39b66cc203541c082cb610535681c49bfe`; directory entries still only `scorecard.db` (no `-wal`/`-shm`) |
| Read-only handle refuses `INSERT` | throws; bytes still identical; rows still 5 |
| Adapter source scan | **1** `.prepare(...)` (a single `SELECT value_json FROM workforce_settings WHERE key = ?`), opens `new DatabaseSync(dbPath, { readOnly: true })`, no `exec`/`run`, no mutating SQL vocabulary, no `Date.now`/`new Date()`/`Math.random`/network |

### 3.3 Sanitized projection + redaction

- All **22 sentinels** and the raw secret marker are absent from `JSON.stringify(sources)` and from the full bundle (`inputs`, `result`, `ledger`, `report`); `[REDACTED]` is present.
- Dropped content keys confirmed absent: lifecycle top-level `title, goal, prompt, promptText, blockReason, description, revision, updatedAt`; task `title, instructions, description, outcome`; receipt `errorSummary, error, outputDigest, prompt, promptText`; evidence `reason, expected, observed`; finding `statement, severity, status`. Unknown event types are dropped (4 adapter-read events kept from 5).
- Acceptance criterion prose is retained only after redaction and bounded to 500 chars: `artifact matches the accepted sha api_key=[REDACTED]`; the second criterion is unchanged; the raw secret marker never appears.
- Integration projection keeps only `queue-w421-delivered` and binding `lr_w421_delivered`; `targetChecks`, unrelated queue/candidate/binding and all their sentinels are dropped; `bindingFound: true`, `candidateMatched: true`.
- Equality-safe identifier projection: a 229-char identity/role becomes `sha256:<64 hex>`, remains equal across task role/identity and review role/identity, raw doc JSON unchanged.
- A raw parsed doc is not mutated by sanitization; `JSON.stringify(sanitizeScorecardLifecycleDoc(doc))` keeps equality semantics.

### 3.4 Delivered → corrected → verified

| Fact | Observed |
|---|---|
| Attempt states | **`rejected` → `verified`** (2 attempts, both recordable) |
| Rejected outcome | `independentAcceptance: 'reject'`, `regressions: ['fd-w421-1']`, provider `fixture-provider`, model `fixture-coder-v1` |
| Verified outcome | `independentAcceptance: 'accept'`, `acceptedByReview: true`, reviewer `reviewer-w421`, `userAcceptance: 'unknown'`, `retryOf = attempts[0].attemptId`, `retries: 1` |
| Summary | taskCount 1 · acceptanceCount 1 · attemptCount 2 · recordableAttempts 2 · unrecordable 0 · verified 1 · rejected 1 · pending 0 · failed 0 · completedAttempts 2 · costReceiptFailures 0 · unpricedAttempts 2 |
| Ledger / report | 1 acceptance, 2 ledger attempts; report schema `shall.adaptiveRouting.scorecardReport.v1`; `generatedAt = NOW`; totals attempts 2, verifiedOutcomes 1, rejectedOutcomes 1 |
| Delivery | `state: 'verified'`, `verified: true`, `reasons: []`, `corroboratedByIntegrationState: true`, candidate `cand_w421_delivered`, `integratedSha` = `3`×40, requiredChecks `['feature-tests']`, check passed |
| Determinism / freeze | rebuild byte-identical (serialized SHA-256 `b4884003d21c6df276f833381a22c780f5bec02c941e618648d1296a70872144`); bundle/result/attempt/report/provenance frozen |

### 3.5 Failed / conflict / inconsistent delivery (separate from independent acceptance)

| Scenario | Delivery | Independent acceptance |
|---|---|---|
| `lr_w421_failed`: candidate `conflict`, `validation.status: 'failed'`, `code: combined_check_failed`, lifecycle `integration.lastOutcome.type: integration_blocked` | `state: 'failed'`, `verified: false`, runStatus `ready_for_integration`, corroborated true, reasons `['combined_check_failed','integration_validation_combined_checks']` | attempt stays **`verified`**; report verifiedOutcomes 1 |
| Persisted candidate `integrated.integratedSha` tampered (copy of the DB) | `state: 'inconsistent'`, `verified: false`, reason `integration_integrated_sha_mismatch` | attempt stays **`verified`** |
| Persisted candidate `status` changed to `queued` | `state: 'inconsistent'`, `verified: false`, reason `integration_candidate_not_integrated` | attempt stays **`verified`** |

### 3.6 Missing provider/model and missing review (null/blockers, no fabrication)

| Scenario | Observed |
|---|---|
| Pending review (`lr_w421_pending`, worker receipt only) | 1 attempt, state **`pending`**, `outcome: null`, blocker **`review_outcome_missing`**, completionInputs 0, summary pending 1 / verified 0, report totals.verifiedOutcomes 0, cost `unpriced`/`costMinor: null` |
| Unrecordable (`lr_w421_unrecordable`, receipt `provider: null, model: null`) | state **`unrecordable`**, `recordable: false`, `provider: null`, `modelVersion: null`, blockers `provider_missing`, `model_version_missing` (+ `review_outcome_missing`), attemptInputs 0, completionInputs 0, report totals.attempts 0, groups 0 |

### 3.7 Cost: absent null vs explicit receipts

| Scenario | Observed |
|---|---|
| No `costReceipts` | provenance `source: 'absent'`, count 0; both attempts cost `{status:'missing', costBasis:'unpriced', costMinor:null}`; summary unpricedAttempts 2; report series `totalCostMinor: null`, `costComplete: false`, flag `unpriced_not_free` |
| Explicit measured array receipts 40 (attempt 1) + 60 (attempt 2), matching provider/model | paid: provenance `caller_supplied`, count 2; attempts measured 40 / 60; summary unpriced 0, failures 0; report `totalCostMinor: 100`, `costPerVerifiedOutcomeMinor: 100`, `failedAttemptCostMinor: 40`, `costComplete: true`, `unpriced_not_free` gone; sentinel note + secret token dropped |
| Object-keyed receipts keyed by `lcscore:<run>:p1:task-impl:a<n>` | linked by adapter `attemptId`; measured 40 + 60 → total 100 |
| Provider metadata mismatch (`another-provider`) | attempt cost `{status:'metadata_mismatch', reason:'cost_receipt_provider_mismatch', costBasis:'unpriced', costMinor:null}`; summary costReceiptFailures 1; report still `unpriced_not_free` |

### 3.8 Bad labels / policy / now (fail closed)

| Input | Error / result |
|---|---|
| missing labels, missing policy, missing now | `ScorecardSqliteAdapterError`: `scorecard_sqlite/missing_labels`, `scorecard_sqlite/missing_policy`, `scorecard_sqlite/missing_now` (map, bundle and end-to-end entry points); unknown option `scorecard_sqlite/invalid_options`; bad sources `scorecard_sqlite/invalid_sources` (10 codes checked) |
| unknown label field / non-object labels | `LifecycleScorecardAdapterError` `scorecardOutcome/invalid-labels` |
| sensitivity `internal` | blockers include `label_sensitivity_not_allowed`; acceptanceCount 0, recordableAttempts 0 |
| missing per-task labels | blockers `label_task_type_missing`, `label_policy_arm_missing`; zero acceptance/recordable attempts; no guesses |
| policy `{minSamples:0}` or unknown policy field | `AdaptiveRoutingScorecardError` `adaptiveRouting/invalid-policy` |
| now `'definitely-not-a-clock'` | `AdaptiveRoutingScorecardError` `adaptiveRouting/invalid-time` |
| now `T(1)` before first dispatch (`T(5)`) | `AdaptiveRoutingScorecardError` `adaptiveRouting/future-timestamp` |

### 3.9 Tamper / missing-row handling

| Row state | Result |
|---|---|
| Missing lifecycle row (`lr_w421_does_not_exist`) | `scorecard_sqlite/run_not_found` |
| Invalid lifecycle JSON / stored runId mismatch / wrong schema | `invalid_lifecycle_json` / `lifecycle_run_mismatch` / `invalid_lifecycle_doc` (typed `ScorecardSqliteAdapterError`) |
| Invalid integration JSON | `scorecard_sqlite/invalid_integration_json` |
| Missing integration row | `provenance.integration.found: false`, `sha256: null`, `bytes: 0`; doc-only delivery `verified: true` but `corroboratedByIntegrationState: false` and note prefix `integration_state_not_supplied:` (documented doc-only mode) |
| Delivery `verifiedRefSha` tampered | `state: 'inconsistent'`, `verified: false`, reason `verified_ref_sha_mismatch` |
| Missing integration binding | `state: 'inconsistent'`, reason `integration_binding_missing` |
| Missing candidate | `state: 'inconsistent'`, reason `integration_candidate_missing` |
| Same candidate in two queues (sanitizer keeps both queues to stay ambiguous) | `state: 'inconsistent'`, reasons `integration_candidate_missing` + `integration_candidate_ambiguous`; both queues kept |

### 3.10 Findings (recorded only; no source edits)

| ID | Severity / status | Finding |
|---|---|---|
| **F1** | low · open | `mapScorecardSqliteInput` / `buildScorecardSqliteBundle` / `buildScorecardFromSqlite` **freeze the caller-owned `labels` and `policy` objects in place** (fresh objects satisfy `Object.isFrozen(...) === true` after the call, then mutation throws in strict mode) because the bundle embeds them by reference and `deepFreeze`s the wrapper. Values are unchanged, but this contradicts the sqlite-adapter handoff wording that caller labels/policy are "not mutated by this layer". Recommendation: clone labels/policy before freezing, or correct the wording. |
| **F2** | low · documented-limit | A `runId` **changed by redaction** (e.g. `lr_w421-secret=abcd1234`, length 23 → sanitized `sha256:…`) has the raw persisted binding present yet `provenance.integration.bindingFound: false`; delivery becomes `inconsistent` / `integration_binding_missing` even though the raw binding and integrated candidate agree. Fail-closed and already a documented limit. Note the doc's "very long runId" example is not reachable: `loadScorecardSqliteSources` rejects `runId.length > 160` with `scorecard_sqlite/invalid_run_id`; the reachable trigger is a redaction-changing runId. |
| **F3** | low · open | A **present integration row with non-string (`BLOB`) `value_json`** is indistinguishable from an absent row: `provenance.integration.found: false`, `integrationState: null`, then **doc-only delivery `verified: true`** with `corroboratedByIntegrationState: false` and the `integration_state_not_supplied:` note — rather than `invalid_integration_json`. (`value_json` is `NOT NULL`, so NULL is impossible.) A corrupt/typed-wrong row bypasses the invalid-JSON path and loses the corruption signal. Recommendation: fail on a present non-string row (or document the equivalence). |

No high/critical finding was observed: no false `verified` for a failed/inconsistent record, no fabricated provider/model/review/cost fact, no marker/sentinel leak, no DB byte change while going through the read-only entry point, and no scorecard adapter wiring.

---

## 4. Verification (commands and results)

Environment: Node v24.15.0 · darwin arm64. Commands run from this worktree root unless noted.

| Check | Command | Result |
|---|---|---|
| New validation test (default) | `node --test --test-reporter=spec apps/local-runtime/test/v7-p107-scorecard-sqlite-validation.test.js` | **11 tests · 11 pass · 0 fail**, ~4.6 s; writes no file by default |
| Evidence run | `SHALL_W421_SCORECARD_SQLITE_VALIDATION_EVIDENCE=reports/evidence/v71-p107-scorecard-sqlite-validation-2026-12-23.json node --test --test-reporter=spec apps/local-runtime/test/v7-p107-scorecard-sqlite-validation.test.js` | **11 tests · 11 pass · 0 fail**, ~4.8 s; evidence **40/40 evaluations pass**, `result.ok: true`, verdict `PASS` |
| Existing scorecard focused suites (baseline, before new test) | `node --test apps/local-runtime/test/v7-p107-scorecard-sqlite-adapter.test.js apps/local-runtime/test/v7-p107-scorecard-adapter.test.js` | **31 tests · 31 pass · 0 fail**, ~45.5 s |
| All three scorecard suites together | `node --test apps/local-runtime/test/v7-p107-scorecard-sqlite-validation.test.js apps/local-runtime/test/v7-p107-scorecard-sqlite-adapter.test.js apps/local-runtime/test/v7-p107-scorecard-adapter.test.js` | **42 tests · 42 pass · 0 fail · 0 skipped**, ~2.0 s |
| Full workspace suite | `npm test` | **exit 1 — 4,115 tests · 4,046 pass · 2 fail · 67 skipped.** Both failures are in untouched existing tests: `v10-r01-real-source-manifest.test.js:435` asserts the committed source-manifest branch (`swarm/v10-r01-real-source-manifest`) equals the current branch (`swarm/v71-p107-scorecard-sqlite-validation`) and fails standalone for any other branch; `v64-owner-migration.test.js:492` hit a transient `fetch failed / ECONNRESET` in the concurrent run and **passes standalone (14 tests · 14 pass · 0 fail, exit 0)**. `@shall/local-runtime`: 2,035 tests · 1,968 pass · 2 fail · 65 skipped; all other workspaces passed. |
| Secret scan (current tree, includes the 3 new files) | `node scripts/secret-scan.mjs` | **passed — 1777 tracked text files, 0 findings** |

The full-suite run regenerated the tracked `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with `git restore` and is not part of this commit. The branch-sensitive source-manifest test was not modified; its failure is pre-existing on a worker branch (it compares the committed manifest branch with `git branch --show-current`).

---

## 5. Limits / remaining work

- **Not merged, not pushed, not independently reviewed.** Integrator must merge `swarm/v71-p107-scorecard-sqlite-validation` and re-run the focused suites. Only the 3 new files are in scope; no existing file was modified.
- **Validation only, not certification.** No source behaviour was changed by this slice and the adapter remains unwired: **77** runtime source files scanned, **0** importers; no route, UI, scheduler, persistence, package export or provider call exists. G1/G2/G3/routing readiness remain open elsewhere.
- **Synthetic temp SQLite only.** Four synthetic lifecycle docs + one synthetic integration state seeded into a fresh temp DB through the real 67 migrations; no real owner DB, real account, network, scheduler or credential was touched. Temp dirs were removed.
- **Record verification only.** The validation checks the sanitized persisted records through the adapter; it does not prove a review was really independent, a git ref moved, an artifact hash is true, a lifecycle digest is intact or actor authority exists. Delivery is separate from independent acceptance; `userAcceptance` stays `unknown`.
- **Cost is caller-supplied only.** No scorecard cost receipt table exists after 67 migrations; absent stays unpriced/null and is never zero. No FX, price lookup, estimation or summing of distinct receipts exists or was tested.
- **Read-only proof is WAL-free.** Byte hashes are asserted on a `journal_mode = DELETE` temp database (no `-wal`/`-shm`). A WAL-mode database may have SQLite-managed sidecars. A caller-supplied `db` handle is trusted to be read-only.
- **Findings are recorded, not fixed.** F1 (caller objects frozen in place), F2 (redaction-changed runId loses binding corroboration; doc example inaccurate), F3 (non-string integration row treated as absent) are low severity and remain open/documented in the evidence JSON.
- **One-run scope of the adapter unchanged.** It reads one lifecycle run per call; no multi-run ledger, experiment/workload, routing action or persistence was validated because none is implemented.

---

## 6. Handoff / next lead steps

- **Merge** `swarm/v71-p107-scorecard-sqlite-validation` (new files only) and re-run the new validation test plus the existing scorecard suites.
- **Evidence:** `reports/evidence/v71-p107-scorecard-sqlite-validation-2026-12-23.json` (`evaluationSummary: 40 total / 40 passed / 0 failed`; findings F1–F3; limits above).
- **Commit SHA** is recorded in the worker completion report (not embedded here — embedding it would change the commit).
- **Suggested follow-up ownership (not in this slice):** decide whether to fix F1/F3 wording/code in a separate source-owning slice; keep F2 fail-closed; consider wiring only after a separate review.
