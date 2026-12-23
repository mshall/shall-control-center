# V7.1 P1-07 (SW-393) — read-only SQLite → adaptive scorecard adapter

**Status:** **BUILT · FIXTURE_TESTED — new read-only SQLite loader + tests only. No `app.js`, HTTP route, UI, schema/migration, scheduler, provider call or package export was changed.**
**Branch:** `swarm/v71-p107-scorecard-sqlite-adapter` · **Base:** `53f860b` · **Worktree:** `.worktrees/worker-393-scorecard-sqlite`
**Task ID:** SW-393/P1-07
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Directive anchors read:** `docs/implementation/workstreams/v71-p107-scorecard-adapter.md`, `apps/local-runtime/src/scorecardOutcomeAdapter.js`, `apps/local-runtime/src/lifecycleRuntime.js` (workforce_settings layout), `apps/local-runtime/src/lifecycleIntegration.js` (persisted integration state layout), `packages/shall-store/migrations/` (real 67-migration schema), `packages/shall-product/src/projectHealth.js` (`redactSecrets`).

## 1. Scope files (all NEW; no existing file touched by this commit)

| File | Change |
|---|---|
| `apps/local-runtime/src/scorecardSqliteAdapter.js` | NEW — read-only SQLite loader: persisted lifecycle run + integration state → sanitized adapter inputs, then `scorecardOutcomeAdapter.buildLifecycleScorecardReport` |
| `apps/local-runtime/test/v7-p107-scorecard-sqlite-adapter.test.js` | NEW — 11 `node:test` tests against temp SQLite files with the real 67 migrations, synthetic lifecycle documents and delivered/corrected/failed integration fixtures |
| `docs/implementation/workstreams/v71-p107-scorecard-sqlite-adapter.md` | NEW — this handoff |

No `app.js`, route, migration/schema, `index.js`, UI/client, scheduler, `lifecycleRuntime.js`, `lifecycleIntegration.js`, `scorecardOutcomeAdapter.js`, `adaptiveRoutingScorecards.js`, or package manifest was modified. The loader is imported by no other module yet.

## 2. Public API

```js
import {
  SCORECARD_SQLITE_ADAPTER_SCHEMA,          // 'shall.scorecardSqliteAdapter.v1'
  SCORECARD_SQLITE_ADAPTER_VERSION,          // 1
  SCORECARD_SQLITE_SOURCES_SCHEMA,           // 'shall.scorecardSqliteAdapter.sources.v1'
  SCORECARD_SQLITE_SOURCES_VERSION,          // 1
  SCORECARD_SQLITE_ADAPTER_INPUT_SCHEMA,     // 'shall.scorecardSqliteAdapter.input.v1'
  SCORECARD_SQLITE_PROVENANCE_SCHEMA,        // 'shall.scorecardSqliteAdapter.provenance.v1'
  SCORECARD_SQLITE_LIFECYCLE_SCHEMA,         // 'shall.v7Lifecycle.run.v1'
  SCORECARD_SQLITE_LIFECYCLE_VERSION,        // 1
  SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX,     // 'v7.lifecycle.run.'
  SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY, // 'v7.lifecycle.integration.state'
  SCORECARD_SQLITE_INTEGRATION_STATE_SCHEMA, // 'shall.v7Lifecycle.integration.state.v1'
  SCORECARD_SQLITE_INTEGRATION_STATE_VERSION,// 1
  SCORECARD_SQLITE_CHAR_LIMITS,              // { identifier:160, text:200, statement:500 }
  SCORECARD_SQLITE_LIMITATIONS,              // frozen honest-limits list
  ScorecardSqliteAdapterError,               // error.code = 'scorecard_sqlite/...'
  sanitizeScorecardLifecycleDoc,             // pure content-free projection of one run doc
  sanitizeScorecardIntegrationState,         // pure projection of the persisted state for one run
  sanitizeScorecardCostReceipts,             // pure allowlist/deterministic cost receipt projection
  loadScorecardSqliteSources,                // (db, runId, { costReceipts? }) -> frozen sources
  mapScorecardSqliteInput,                   // (sources, { labels, policy, now }) -> frozen input wrapper
  buildScorecardSqliteBundle,                // (sources, { labels, policy, now }) -> frozen scorecard bundle
  buildScorecardFromSqlite,                  // (dbPath, runId, { labels, policy, now, costReceipts? }) -> bundle
} from './apps/local-runtime/src/scorecardSqliteAdapter.js';
```

`loadScorecardSqliteSources(db, runId, { costReceipts? })` takes an injected SQLite handle that exposes
`prepare()`. It issues exactly one prepared `SELECT value_json FROM workforce_settings WHERE key = ?`
(used for the lifecycle key and the integration-state key). It does not open or close the handle.

`buildScorecardFromSqlite(dbPath, runId, options)` is the end-to-end entry point. It opens
`new DatabaseSync(dbPath, { readOnly: true })`, loads the sources, builds the bundle and closes the
handle in `finally`. `options` is `{ labels, policy, now, costReceipts? }` — **all three of labels,
policy and now are required**. Unknown fields fail closed with `scorecard_sqlite/invalid_options`.

`mapScorecardSqliteInput` is the pure part: it wraps the sanitized source values and required caller
input into the object consumed by `scorecardOutcomeAdapter.buildLifecycleScorecardReport`; it performs
no database or core work. `buildScorecardSqliteBundle` calls it and runs the pure core.

### 2.1 Sources shape (deeply frozen)

```js
{
  schema: 'shall.scorecardSqliteAdapter.sources.v1', version: 1, readOnly: true,
  runId,                 // sanitized lifecycle doc runId
  lifecycleDoc,          // sanitized shall.v7Lifecycle.run.v1 projection (adapter input shape)
  integrationState,      // sanitized shall.v7Lifecycle.integration.state.v1 projection, or null
  costReceipts,          // sanitized caller cost receipts (array, [] when absent)
  provenance: {
    schema: 'shall.scorecardSqliteAdapter.provenance.v1', version: 1, readOnly: true,
    lifecycleKey, integrationKey,
    lifecycle: { found, sha256, bytes, taskCount, eventCount, receiptCount },
    integration: { found, sha256, bytes, bindingFound, candidateMatched },
    costReceipts: { source: 'absent'|'caller_supplied', count },
    charLimits: { identifier, text, statement },
  },
}
```

`sha256`/`bytes` are derived facts about the raw persisted `value_json` text (a digest, not content).
`integration.found === false` means the integration settings row is genuinely absent (then
`integrationState` is `null`), not an invented empty state.

### 2.2 Bundle shape (deeply frozen)

```js
{
  schema: 'shall.scorecardSqliteAdapter.v1', version: 1, readOnly: true,
  provenance,            // the sources provenance above
  inputs: { lifecycleDoc, integrationState, costReceipts, labels, now, policy },
  result,                // untouched shall.scorecardOutcomeAdapter.v1 report bundle
                         //   (acceptances, attempts, attemptInputs, completionInputs,
                         //    delivery, summary, ignored, notes, ledger, report)
  ledger: result.ledger,
  report: result.report, // core shall.adaptiveRouting.scorecardReport.v1
}
```

All adapter-level blockers, notes, `delivery.state`, `delivery.verified`, `ignored`, summary counts and
the pure core report are the existing `scorecardOutcomeAdapter` outputs — this layer does not
re-interpret or replace them.

## 3. What is read from SQLite (real 67-migration schema)

The loader reads only the existing durable locations (no new table/key/schema was created):

| Source | Location | Notes |
|---|---|---|
| Lifecycle run doc | `workforce_settings.key = 'v7.lifecycle.run.' + runId` | one run per call; `doc.runId` must equal the requested run |
| Integration state | `workforce_settings.key = 'v7.lifecycle.integration.state'` | persisted `queue.queues` + `bindings` doc written by `lifecycleIntegration.js` |
| Cost receipts | caller `options.costReceipts` (array or `{ [attemptId]: receipt }`) | **not persisted for scorecard outcomes in the 67 migrations**; see below |

- The schema applied by `packages/shall-store/src/migrate.js` has **67 migrations**; the fixture test
  applies all 67 into a temp SQLite file and asserts `applied.length === 67`.
- `workforce_settings` (migration `0009_workforce.sql`) is the only table read. Lifecycle documents and
  the integration state are JSON values there (the same layout used by `lifecycleRuntime.js` and
  `lifecycleIntegration.js`).
- **No scorecard cost receipt store exists after migration 0067.** `cost_records` has no lifecycle
  task/attempt/provider/model linkage, so it is deliberately **not** treated as a scorecard receipt.
  Cost only comes from explicit caller `costReceipts`. Absent → `costReceipts: []` → the adapter/core
  report `unpriced`, `costMinor: null`; unknown cost is never zero.
- A missing integration row yields `integrationState: null` and `provenance.integration.found: false`;
  the adapter's doc-only delivery check is kept and explicitly noted in `result.notes`
  (`integration_state_not_supplied: ...`, `corroboratedByIntegrationState: false`).
- The loader handles one run per call. It does not list/merge multiple runs or build a multi-run ledger.

## 4. Mapping contract

### 4.1 Read-only boundary

- Only `db.prepare('SELECT ...').get(...)` is issued (one prepared statement, twice executed).
  There is no `exec`, no statement `run()`, no transaction, no mutating SQL word, no file write.
  Tested by a source scan plus before/after file SHA-256, byte length and row-count checks.
- The convenience entry opens exactly `new DatabaseSync(dbPath, { readOnly: true })` and closes it in
  `finally`. A caller-supplied handle is trusted to be read-only (documented limit).
- Tests assert the SQLite file bytes are unchanged across `loadScorecardSqliteSources` and
  `buildScorecardFromSqlite`, and that a read-only handle refuses a write attempt without changing
  the file. The temp fixture is switched to `PRAGMA journal_mode = DELETE` before reading so no
  WAL/SHM sidecars are involved in the exact byte comparison.
- No wall clock (`Date.now`/`new Date()`), `Math.random`, network/fetch, timer or process access exists
  in the module. `now` is required caller input passed through to the pure core.

### 4.2 Content-free projection + redaction

`lifecycleDoc` and `integrationState` in the sources are **new sanitized projections**, never the
parsed raw row values. Only fields `scorecardOutcomeAdapter` reads are retained:

- lifecycle: `schema`, `version`, `runId`, `correlationId`, `status`, `planRevision`, `createdAt`;
  tasks (`id`, `attempt`, `identity`, `role`, `acceptanceCriteria[{id,statement}]`); events of only
  `run_planned`, `plan_edited`, `task_dispatch_intent`, `outcome_rejected`, `integration_delivered`
  with only the fields the adapter reads; `prompt_outcome` receipts of phase
  `implement`/`correction`/`review` with only binding fields (`attempt`, `promptId`, `promptStatus`,
  `accepted`, `verdict`, `reviewerIdentity`, `reviewerRole`, `provider`, `model`, `evidenceDigest`,
  `findingsCount`, `at`, `workerOwner`, `code`, `taskId`); evidence (`source`, `phase`, `taskId`,
  `attempt`, `criterionId`, `satisfied`, `stale`); findings (`id`, `taskId`, `criterionId`, `attempt`,
  `stale`); `review.{identity,role}`; integration/delivery fields the adapter compares/checks.
- Dropped (never copied): `title`, `goal`, task `title`/`instructions`, finding `statement`,
  evidence `reason`/`expected`/`observed`, receipt `errorSummary`/`outputDigest`, `blockReason`,
  changed file lists, integration binding `bundle`, candidate `title`/`author`/`resourceKeys`/rebases/
  events, unrelated queue candidates/bindings, `targetChecks`, etc.
- Free text passes `redactSecrets` (from `projectHealth.js`) with bounded lengths
  (`identifier:160`, `text:200`, `statement:500`). An identifier that redaction trims, truncates or
  masks becomes a stable `sha256:<hex>` token, so equality between compared identities is preserved
  instead of collapsing to a truncated prefix. Only strings that redaction leaves unchanged are kept.
- **Acceptance criterion statements** (redacted, bounded) are the single retained prose because the
  scorecard core requires a criterion `description` and the upstream adapter reads
  `task.acceptanceCriteria[].statement`. Because this is a sanitized projection, acceptance digests
  differ from hashing the unredacted raw doc; that is intentional and documented.
- Non-record entries in a check array are kept as `null` (not dropped): the adapter's `checkPassed`
  treats them as a failed check, so dropping them could turn a failed gate into a pass.
- Integration state projection keeps only the run's binding and the queue entries whose candidate is
  that run's candidate (all matching queues, so adapter ambiguity detection still works); other
  queues/candidates are dropped.
- Tests seed synthetic sentinel text (goal/title/instructions/finding statement/evidence reason/
  receipt error/queue title/changed files/bundle/unrelated candidate) and assert none of it appears
  in the serialized sources or bundle; a secret-shaped marker inside a criterion statement is
  asserted to appear only as `[REDACTED]`.

### 4.3 Missing facts stay null/blockers — never fabricated

The loader does not add, guess or default any fact. After projection it delegates all decisions to
`scorecardOutcomeAdapter`, so its blockers are preserved verbatim. Covered by tests:

- **No independent review** (`pendingReviewDoc`): `outcome: null`, `state: 'pending'`, blocker
  `review_outcome_missing`, no `completionInputs`, no verified outcome.
- **No provider/model** on the worker outcome receipt (`unrecordableDoc`): `modelVersion: null`,
  `provider: null`, `state: 'unrecordable'`, `recordable: false`, blockers `provider_missing` and
  `model_version_missing`; no attempt input/completion, report has zero attempts.
- **No cost receipt**: `attempt.cost = { costBasis:'unpriced', costMinor:null, status:'missing' }`;
  report `totalCostMinor: null`, `costComplete: false`, flag `unpriced_not_free`.
- **Delivery is separate from independent acceptance**: a reviewer-verified run with a failed
  integration candidate stays `attempt.state: 'verified'` while `delivery.state: 'failed'`.
- Delivery verification is true only when the persisted lifecycle delivery record/event and the
  persisted integration candidate/queue/binding agree (SHAs, candidate, checks); with the
  integration state row present but inconsistent, `delivery.verified: false` / `state:'inconsistent'`
  reasons are reported. With the row absent, doc-only verification is marked
  `corroboratedByIntegrationState: false` with the note above.

### 4.4 Caller labels, policy and now are required

`labels` (taskType, difficultyBucket, sensitivity, policyArm and optional `byTaskId`), `policy` and
`now` must be supplied to `mapScorecardSqliteInput` / `buildScorecardSqliteBundle` /
`buildScorecardFromSqlite`. There is no default policy and no wall clock:

| omission / unknown field | error code |
|---|---|
| no/`null` labels | `scorecard_sqlite/missing_labels` |
| no/`null` policy | `scorecard_sqlite/missing_policy` |
| no/`null` now | `scorecard_sqlite/missing_now` |
| unknown option / non-object options | `scorecard_sqlite/invalid_options` |
| sources not produced by the loader | `scorecard_sqlite/invalid_sources` |

Labels are never read from the lifecycle doc. Invalid labels (e.g. sensitivity `internal`) stay
handled by the adapter blockers (`label_sensitivity_not_allowed`, `label_task_type_missing`,
`label_policy_arm_missing`, ...): zero acceptances, zero recordable attempts, not coerced.
Core policy/clock validation errors propagate unchanged (for example `adaptiveRouting/invalid-policy`).

### 4.5 Cost receipts (caller-supplied only)

`sanitizeScorecardCostReceipts` accepts an array or an object keyed by attemptId, normalises to a
frozen array in deterministic order, keeps only adapter-read fields and drops extras (tested with a
sentinel note + secret token). Presence semantics for `attemptId`/`promptId`/`taskId`/`runId`/
`provider`/`model`/`attempt` are preserved (a present-but-invalid provider is not silently turned
into absent — it still fails the metadata comparison).

- With explicit measured receipts for both attempts (50 + 70): attempt costs are measured, report
  `totalCostMinor: 120`, `costPerVerifiedOutcomeMinor: 120`, `failedAttemptCostMinor: 50`,
  `costComplete: true`, and the `unpriced_not_free` flag is gone.
- A receipt whose provider differs from the attempt is `metadata_mismatch` / `unpriced` /
  `costMinor: null` (`cost_receipt_provider_mismatch`), summary `costReceiptFailures: 1`.
- Object-keyed receipts link by adapter attempt id (`lcscore:<runId>:p<planRevision>:<taskId>:a<n>`);
  the test asserts an object-keyed receipt keeps that `attemptId`.
- Unmatched/ambiguous receipts are left to the adapter's `ignored` list (unchanged behaviour).

### 4.6 Real 67-migration test fixtures (synthetic documents)

The test file builds four synthetic `shall.v7Lifecycle.run.v1` documents and one synthetic
`shall.v7Lifecycle.integration.state.v1` document and inserts them into `workforce_settings` in a
fresh temp SQLite file created with `migrate()` (all 67 migrations):

- `lr_w393_delivered` — **delivered after correction**: attempt 1 review defect (finding
  `fd-w393-1`) → correction attempt 2 review pass; both implementation receipts carry
  provider/model; integration candidate `integrated` with matching integrated SHA/checks; delivery
  record and `integration_delivered` event agree.
- `lr_w393_integration_failed` — review pass/verified attempt, delivery `ready_for_integration`,
  candidate `conflict` with `validation.status: 'failed'` and `combined_check_failed`; delivery
  `state: 'failed'`, reasons include `combined_check_failed` and
  `integration_validation_combined_checks`.
- `lr_w393_pending_review` — worker completed receipt only, no review receipt → pending review
  blocker.
- `lr_w393_unrecordable` — worker receipt with `provider: null, model: null` → unrecordable.
- Integration state includes delivered/failed bindings plus an unrelated queue/candidate filled with
  sentinel prose to prove it is dropped.

### 4.7 Deterministic, frozen, no input mutation

- Fixed ordering: existing arrays keep persisted order; queue keys are sorted; cost-receipt objects
  are sorted by key. No random ids or times are created here.
- `loadScorecardSqliteSources` twice and `buildScorecardFromSqlite` twice produce deep-equal,
  byte-identical JSON in tests. All returned objects are deeply frozen.
- Sanitization creates new objects and does not mutate the parsed lifecycle doc or integration state
  (tested by JSON string equality before/after). Caller labels/policy/now and cost receipts are not
  mutated by this layer.

## 5. Tests / evidence

Focused command (Node v24.15.0):

```bash
cd apps/local-runtime
node --test test/v7-p107-scorecard-sqlite-adapter.test.js
```

| Command | Result |
|---|---|
| `node --test test/v7-p107-scorecard-sqlite-adapter.test.js` | **11 tests, 11 pass, 0 fail** |
| `npm test` (apps/local-runtime package) | final root run: 1898 tests, 1838 pass, 0 fail, 60 skipped (a concurrent-only earlier run: see §5.1) |
| `npm test` (repo root, all workspaces) | exit 0 — 3920 tests, 3858 pass, 0 fail, 62 skipped |
| `npm run secret-scan` (after staging the three new files) | passed — 1705 tracked text files, 0 findings |

Focused coverage (11 `node:test` cases):

1. Export/constant surface and honest-limits list.
2. Loader reads a real 67-migration temp SQLite file: lifecycle + integration state + provenance,
   frozen, content-free projection, sentinels dropped, secret marker redacted.
3. Delivered-after-correction lifecycle: rejected→verified attempts, finding ids as regressions,
   retryOf/retries, summary counts, verified corroborated delivery, ledger + pure core report,
   measured timings/ids, deterministic rebuild, deep freeze.
4. Integration failed: failed delivery reasons, verified acceptance reported separately.
5. Missing independent review and missing provider/model: null outcome/models, blockers,
   unrecordable, zero ledger attempts.
6. Explicit cost receipts: absent unpriced/null; measured amounts flow into report totals
   (120 total / 120 per verified / 50 failed-attempt cost); metadata mismatch stays unpriced/null;
   extras dropped/redacted; object-keyed attemptId form survives.
7. Required caller labels/policy/now errors, unknown-option failures, invalid sensitivity and
   per-task label blockers (no guesses), input wrapper shape.
8. Content-free/redaction: sentinels absent, criterion statement secret masked, long identity becomes
   a stable equality-preserving hash, unrelated integration queues/candidates dropped, no mutation
   of parsed docs.
9. Missing integration row → null and doc-only delivery note; missing run, invalid path/db/runId/
   options/JSON/mismatch/schema errors fail closed with typed codes.
10. Read-only proof: file SHA-256/bytes and row count unchanged after loader + full build; read-only
    handle refuses a write; source scan has no wall clock/random/network/exec/run/mutation SQL and
    exactly one prepared SELECT; convenience entry opens `DatabaseSync({ readOnly: true })`.
11. Inconsistent integration candidate (`status: queued` while the lifecycle records delivery) →
    `delivery.verified: false`, `state: inconsistent` with `integration_candidate_not_integrated`,
    while the reviewer-verified attempt stays separate; proves sanitized state fields are still
    cross-checked.

### 5.1 Package / full test / secret scan results

- **Focused:** `node --test test/v7-p107-scorecard-sqlite-adapter.test.js` → **11 tests, 11 pass, 0 fail**.
- **Full repo (`npm test`, all workspaces, exit 0):** **3920 tests, 3858 pass, 0 fail, 62 skipped**.
  The `@shall/local-runtime` section of that final run: **1898 tests, 1838 pass, 0 fail, 60 skipped**.
- **One earlier package-only run** (while other swarm workers also ran tests against the shared
  `os.tmpdir()`) reported **2 failures, both in the unrelated untouched
  `v10-r03-synthetic-portfolio-rehearsal.test.js`**, on `remainingSamePrefixEntries: 1` (a
  `shall-v10-r03-sw352-*` temp dir from a concurrent test run was present). That file passed
  standalone **20/20**, and the subsequent full workspace run above passed with **0 fail**, so this
  was shared-temp concurrency, not a regression from this slice. No file of that test was changed.
- **Secret scan after staging the 3 new files:** `npm run secret-scan` → **passed, 1705 tracked text
  files, 0 findings**.
- One test run regenerated the tracked file `reports/evidence/v64-app-bundle-updater-2026-12-22.json`;
  it was restored with `git restore` and is not part of this commit.

## 6. Honest limits / not delivered

1. **Unwired.** No `app.js` route, UI, scheduler, persistence or package export map change. Nothing
   calls this loader yet; the Lead can import the module directly.
2. **One run per call.** Loader/mapping operates on one lifecycle run and the single persisted
   integration state key. It does not enumerate runs, merge multiple runs into one ledger, build an
   experiment/workload, or call a provider. Multi-run ledgers need a future owner.
3. **Cost receipts are caller-supplied only.** The 67-migration schema has no scorecard cost receipt
   storage for lifecycle attempts. `cost_records`/spending state lack attempt/provider/model linkage
   and are deliberately not read as receipts. Unknown stays unpriced/null; no FX/price lookup,
   estimation, summing of distinct receipts or currency/tax logic exists here.
4. **The SQLite-sourced mapping is a sanitized projection.** Goal/title/instructions/finding
   statements/error text and other prose are intentionally absent; criterion statements survive
   only redacted/bounded because the core needs a description. Acceptance digests therefore differ
   from a raw-doc mapping (redaction/bounding changes the description). Consumers needing original
   text must read the source separately; it is never returned here.
5. **Fail-closed on malformed fields.** Invalid SHAs become null (delivery checks fail closed),
   unknown/malformed identifiers become null or a mismatch sentinel, non-record check entries stay
   as null so a failed check cannot be dropped into a pass. A redaction-changed identifier is a
   `sha256:` token: equality within the compared docs is preserved, but a sanitized lookup key that
   no longer matches raw keys (e.g. a very long runId) fails closed rather than guessing.
6. **Persisted-record verification only.** The loader validates the persisted document shapes the
   adapter validates; it does not verify a lifecycle digest/actor authority/git refs/artifact bytes
   or re-run review. Delivery is never substituted for independent acceptance; `userAcceptance` is
   always unknown; missing stale evidence never verifies. The upstream adapter's limits (reconstructed
   attempts from current-plan dispatch events, reviewer identity comparison not proof, findings →
   regressions convention, delivery record checks) still apply.
7. **Read-only guarantee is by construction + test.** The convenience entry opens
   `DatabaseSync({ readOnly: true })` and only SELECTs are prepared. A caller-supplied `db` handle is
   trusted to be read-only. The exact byte-unchanged assertion was made on a WAL-free (`journal_mode
   = DELETE`) temp file; a WAL-mode database may have separate WAL/SHM files managed by SQLite.
8. **No automatic routing / persistence.** This module returns frozen data only. Publishing the
   ledger, choosing thresholds, observation-mode routing, override/rollback and retention belong to
   the existing pure core / a future owner.

## 7. Handoff / next lead steps

- Import:
  ```js
  import { buildScorecardFromSqlite } from './apps/local-runtime/src/scorecardSqliteAdapter.js';
  ```
- Suggested wiring (not in this slice): an owner-only read path or periodic observer calls
  `buildScorecardFromSqlite(dbPath, runId, { labels, policy, now, costReceipts? })` and surfaces
  `bundle.report` + `bundle.result.delivery` / `bundle.result.summary`; pass explicit labels and
  policy (never defaults) and an injected `now`. Cost receipts (if any) must come from an explicit
  receipt producer; do not treat absence as zero.
- Verification: `cd apps/local-runtime && node --test test/v7-p107-scorecard-sqlite-adapter.test.js`.
- No shared file was edited, so this branch can be merged in any order with other new-file work.
  Commit SHA is recorded in the worker completion report.
