# V10 QA-01 / V7.1 P0-08 — persisted lifecycle evidence -> evidenceGate adapter

**Status:** **BUILT · FIXTURE_TESTED** — pure read-only adapter and tests only. **No app.js/HTTP/UI/schema/persistence/index wiring, no execution authority and no mutation of lifecycle state, evidence, approvals or budget.**
**Branch:** `swarm/v10-qa01-lifecycle-evidence-adapter` · **Base:** `2cbcaf5` · **Worktree:** `.worktrees/worker-335-evidence-adapter`
**Task ID:** SW-335 / QA-01 / P0-08 · **Timeline:** tree-5b69afa374319480
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Directive anchors:** `docs/implementation/workstreams/v10-qa01-evidence-gate.md`; `docs/implementation/workstreams/v71-p006-provider-evidence.md`; `docs/implementation/workstreams/v71-p108-lifecycle-replay-adapter.md`; `docs/implementation/workstreams/v7-p001-lifecycle.md`; `docs/implementation/workstreams/v7-p001-integration.md`; `docs/implementation/workstreams/v7-p001-real-evidence.md`; `packages/shall-product/src/evidenceGate.js`; `apps/local-runtime/src/lifecycleRuntime.js`; `apps/local-runtime/src/lifecycleIntegration.js`; `apps/local-runtime/src/lifecycleEvidence.js`.

**Design choice:** this adapter maps into `evidenceGate` (predeclared plan + evaluation input), not `providerEvidence` requirements. Lifecycle evidence carries no provider-tier qualification (`authenticated`/endpoint/package/device/sustained) and is local deterministic evidence; claiming a provider tier from it would invent facts. `providerEvidence` remains its own pure core.

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `apps/local-runtime/src/lifecycleEvidenceAdapter.js` | NEW — pure mapper from a persisted lifecycle run document + optional integration state snapshot into an evidenceGate plan/evaluation input, and an evidenceGate evaluation bundle; optional read-only SQLite loader |
| `apps/local-runtime/test/v7-p108-lifecycle-evidence-gate.test.js` | NEW — 14 tests with a real `createV7LifecycleRuntime` run driven through the real `createV7LifecycleIntegration` and real git into `delivered`, real persisted evidence/receipt shapes, all negative controls and a temp SQLite file |
| `docs/implementation/workstreams/v10-qa01-lifecycle-evidence-adapter.md` | NEW — this handoff |

No `app.js`, route, schema/migration, `index.js`, UI/client, scheduler,
`lifecycleRuntime.js`, `lifecycleIntegration.js`, `lifecycleEvidence.js`,
`evidenceGate.js`, `providerEvidence.js`, package manifest, crosswalk or
checkpoint was edited. The adapter is not imported anywhere else yet.

## 2. Public API

```js
import {
  LIFECYCLE_EVIDENCE_ADAPTER_SCHEMA,             // 'shall.lifecycleEvidenceAdapter.v1'
  LIFECYCLE_EVIDENCE_ADAPTER_VERSION,             // 1
  LIFECYCLE_EVIDENCE_PROVENANCE_SCHEMA,           // 'shall.lifecycleEvidenceAdapter.provenance.v1'
  LIFECYCLE_EVIDENCE_DELIVERY_SCHEMA,             // 'shall.lifecycleEvidenceAdapter.delivery.v1'
  LIFECYCLE_EVIDENCE_LIFECYCLE_SCHEMA,            // 'shall.v7Lifecycle.run.v1'
  LIFECYCLE_EVIDENCE_LIFECYCLE_KEY_PREFIX,        // 'v7.lifecycle.run.'
  LIFECYCLE_EVIDENCE_INTEGRATION_STATE_SCHEMA,    // 'shall.v7Lifecycle.integration.state.v1'
  LIFECYCLE_EVIDENCE_INTEGRATION_SETTINGS_KEY,    // 'v7.lifecycle.integration.state'
  LIFECYCLE_EVIDENCE_DEFAULT_MAX_AGE_MS,          // 86_400_000 (24 h adapter default)
  LIFECYCLE_EVIDENCE_UNRECORDED_TEST_VERSION,     // 'unrecorded'
  LIFECYCLE_EVIDENCE_SOURCE_DIGEST_KIND,          // 'shall.lifecycleEvidenceAdapter.source.v1'
  LifecycleEvidenceAdapterError,                  // .code starts 'lifecycle_evidence/'
  lifecycleEvidenceCriterionId,                    // (taskId, criterionId) -> 'lifecycle:<taskId>:<criterionId>'
  verifyLifecycleEvidenceDelivery,                 // (lifecycleDoc, integrationState?) -> frozen delivery check
  evaluateLifecycleEvidenceGate,                   // (lifecycleDoc, options) -> frozen adapter bundle
  mapLifecycleEvidenceGateInput,                   // (lifecycleDoc, options) -> frozen { input|null, missingFacts, blockers, ... }
  loadLifecycleEvidenceSources,                    // (dbHandle, runId) -> frozen { lifecycleDoc, integrationState }
  evaluateLifecycleEvidenceFromSqlite,             // (dbPath, runId, options) -> frozen adapter bundle (readOnly connection)
} from './apps/local-runtime/src/lifecycleEvidenceAdapter.js';
```

`options` is a plain object; unknown keys fail closed. `now` or `clock()` is
**required** (no wall clock). Accepted options:

| Option | Meaning |
|---|---|
| `now` / `clock` | injected evaluation time (required) |
| `integrationState` | optional persisted `shall.v7Lifecycle.integration.state.v1` snapshot, e.g. `integration.snapshot()` |
| `gateId` | optional evidenceGate gate id, default `lifecycle-evidence:<runId>` |
| `maxAgeMs` | optional freshness ceiling, default **24 h** |
| `declaredChangedFiles` | optional predeclared file list; default = sorted unique `artifact_sha256` names in the persisted acceptance criteria |
| `bindingFacts` | `{ dependencies, dataset }` — exact recorded facts the lifecycle document does not persist; both required for a pass |
| `currentBinding` | optional full/partial binding override used to model a later edit (e.g. `{ sourceDigest: 'sha256:…' }`); omitted fields stay derived |
| `testVersions` | optional `{ [gateCriterionId]: version }` recorded tool/test version; otherwise derived from the recorded receipt (see §3.4) |
| `negativeControls` | required array of recorded negative-control results: `{ criterionId, id, command, version, outcome, observedAt?, exitCode? }` |

Import now:

```js
import { evaluateLifecycleEvidenceGate } from './apps/local-runtime/src/lifecycleEvidenceAdapter.js';

const bundle = evaluateLifecycleEvidenceGate(lifecycleDoc, {
  now: EVAL_AT,
  integrationState: integrationSnapshot,       // optional but cross-checked when supplied
  bindingFacts: { dependencies: 'sha256:…', dataset: 'dataset:…' },
  negativeControls: [
    { criterionId: 'lifecycle:task-impl:crit-tests', id: 'neg-tests', command: '…', version: '…', outcome: 'failed' },
    // …one recorded negative control per criterion (all criteria, including artifact criteria)
  ],
});
bundle.verdict === 'pass' // only when report.verdict === 'pass' AND no adapter blocker / missing fact
```

### 2.1 Bundle (`shall.lifecycleEvidenceAdapter.v1`)

```js
{
  schema, version: 1, readOnly: true, autoApply: false,
  runId, gateId, evaluatedAt,
  verdict: 'pass' | 'blocked',      // authoritative adapter verdict
  gateVerdict: 'pass' | 'blocked' | null,
  report: <evidenceGate report> | null,   // null when a required input fact is missing
  input: { plan, evidence, reviews, waivers: [], candidate, currentBinding } | null,
  plan: <sealed evidenceGate plan> | null,
  candidate: { id, sourceDigest, integrated: true, integrationId, actualChangedFiles } | null,
  binding: <7-field binding> | null,
  currentBinding: <7-field binding> | null,
  blockers: [...adapterBlockers, ...report.blockers],
  adapterBlockers: [...],
  missingFacts: ['binding.dependencies', 'negativeControls:lifecycle:…', …],
  provenance: { ... },
  notes: [ ...constant honesty notes... ],
}
```

`bundle.report` is the pure evidenceGate report over mapped records. The
adapter-level `bundle.verdict` is authoritative: it is `blocked` whenever
`report` is null, a negative control for any criterion is missing, a binding
fact is missing, reviewer independence fails, or the delivery proof fails. An
early blocked bundle has `report: null`, `plan: null`, `input: null` and lists
every adapter blocker + missing fact.

`mapLifecycleEvidenceGateInput` returns the exact `bundle.input` (so
`evaluateEvidenceGate(mapped.input, { now })` reproduces the same
`reportDigest`) or `input: null` with the blocked reasons.

### 2.2 `verifyLifecycleEvidenceDelivery(lifecycleDoc, integrationState?)`

Frozen `{ schema, verified, reasons[], runId, status, candidateId, candidateSha,
baseSha, integratedSha, verifiedRefSha, repository, targetBranch, changedFiles,
checks:[{name,passed}], integrationStateSupplied }`. `verified:true` requires:

- `doc.status === 'delivered'`, `delivery.status === 'delivered'`;
- full 40/64-hex `integratedSha`, `verifiedRefSha === integratedSha` (proven target ref);
- `delivery.candidateId === integration.candidateId`, delivery/integration repository and targetBranch match;
- `integration.phase === 'delivered'`, its integratedSha === delivery.integratedSha, full candidate/base SHAs;
- the latest persisted `integration_delivered` event names the same candidate and integrated SHA;
- `delivery.checks` is a non-empty array of `{name, passed}` and its name set equals the persisted `integration.checks` definitions;
- the integration binding has a normalized, non-empty actual `changedFiles` list;
- when the integration state snapshot is supplied: its binding/candidate agree on candidate, repository, targetBranch, changedFiles, integratedSha and verifiedRefSha; the queue candidate `status === 'integrated'`; candidate/base/integrated SHAs match; and its `candidate.integrated.checks` exactly match `delivery.checks`.

Missing fields, a bad `verifiedRefSha`, an unfinished queue candidate or any
disagreement produces specific reason codes (e.g. `verified_ref_sha_mismatch`,
`integration_state_integrated_sha_mismatch`,
`integration_state_changed_files_mismatch`) and `verified:false`. The function
never reads git or files; it only cross-checks persisted records.

## 3. Mapping contract

### 3.1 Criteria and predeclaration

Every persisted `task.acceptanceCriteria[]` entry becomes one mandatory,
weight-1, high-risk, `correctness` evidenceGate criterion with id
`lifecycle:<taskId>:<criterionId>` (`lifecycleEvidenceCriterionId`).

| lifecycle verification | gate threshold | gate test identity |
|---|---|---|
| `type:'test'` | `exit_code eq expectExitCode` (default 0) | declared `command`; version from the recorded receipt |
| `type:'artifact_sha256'` | `artifact_sha256_match eq 1` | `{ command: 'artifact-sha256:<name>', version: 'expected-sha256:<sha256>' }` — an opaque gate predicate identity, never an executed command |

`predeclaredAt` = timestamp of the latest persisted `run_planned` /
`plan_edited` event whose `planRevision` is the current `doc.planRevision`;
`dispatchAt` = timestamp of the earliest `task_dispatch_intent` /
`review_dispatch_intent` event for that same revision. Both are required and
must satisfy predeclaredAt < dispatchAt. Missing events block
(`predeclaration_event_missing`, `dispatch_event_missing`,
`criteria_not_predeclared_before_dispatch`).

**Declared vs actual diff.** Default `declaredChangedFiles` is the sorted
unique names from `artifact_sha256` criteria; a caller that predeclared a
broader file list supplies `options.declaredChangedFiles`. `actualChangedFiles`
is the normalized list from the integration queue candidate when state is
supplied, else `doc.integration.changedFiles`; the state binding and
`doc.integration.changedFiles` must equal it. The pure gate compares the two
sets exactly (`report.diff`, blocker `changed_files_mismatch`).

### 3.2 Worker evidence

For each criterion the adapter selects **only** the final attempt:

- `doc.evidence[]` entry with the task/criterion, `attempt === task.attempt`,
  not stale, phase not `review` (source implementation/correction);
- the latest-attempt `task.attemptArtifacts` must belong to the current
  `planRevision`/attempt, and its `tests[]` (by verification name) or
  `artifacts[]` (by name) must exist with the recorded command/exit or SHA.

EvidenceGate metrics come from those recorded observations only:

- test: `exit_code` = recorded receipt exitCode; outcome `passed` only when the
  receipt exit equals the worker-evidence exit and the criterion's
  `expectExitCode`; `test.command` is the recorded receipt command (a mismatch
  with the declared command is left for evidenceGate to reject);
- artifact: `artifact_sha256_match` = 1 only when recorded evidence and receipt
  SHA equal the predeclared `verification.sha256`.

If there is no worker evidence entry, no receipt, a non-integer exit code, or
no `observed` observation, **no gate evidence record is emitted** — the gate
then reports `evidence_missing`. `satisfied:true` / a passed review verdict /
model text alone never becomes evidence. Missing evidence is never fabricated.

`evidence.observedAt` = persisted `doc.evidence[].at`. `evidence.id` =
`lifecycle-evidence:<taskId>:<criterionId>:<attempt>`,
`implementerId` = the task's declared `identity`, and `evidenceRef` = the
source evidence entry id. Old attempts remain in the document but are ignored
by the `attempt === task.attempt` filter (covered by the correction test).

**Integrated rerun.** For a test criterion the gate's `integrated` flag is
`true` only when `doc.delivery.checks` contains the exact
`criterion:<runId>:<taskId>:<criterionId>` check. If that check is `passed:false`
the mapped outcome becomes `failed` and blocks (`evidence_failed`); if the
check is absent, `integrated:false` blocks (`evidence_not_integrated`). For an
artifact criterion, `integrated` requires the final
`doc.integration.bundle` hash for that name to equal the expected SHA-256.
`integrationId` is the delivered `candidateId`; `candidate.integrationId`
matches it.

### 3.3 Independent reviewer

A review record is created only when all of these persisted facts exist:

- final `reviewState.lastResult` has `attempt === reviewState.attempt`,
  `verdict:'pass'`, `criteriaSatisfied:true`;
- an accepted, completed review `prompt_outcome` receipt exists for that
  attempt with `verdict:'pass'`, `criteriaSatisfied:true`, its
  `reviewerIdentity` equal to `doc.review.identity` (and role equal when
  present), and its `promptId` equal to `reviewState.promptId`;
- the reviewer's **own** recorded review evidence entry (phase/source `review`)
  for that attempt and criterion is satisfied with the same expected
  exit code/SHA-256.

Then `reviews[]` binds `reviewerId` = the receipt's recorded reviewer identity,
`evidenceDigest` = `digestEvidenceRecord(mapped evidence)`,
`candidateDigest` = current source digest, verdict `approved`, and
`reviewedAt` = the receipt timestamp. If any fact is missing there is no
review record → the gate reports `pending_review` /
`independent_review_missing`. EvidenceGate itself rejects
`reviewerId === implementerId` (`self_review_rejected`). The adapter also
blocks `reviewer_not_independent` when the recorded reviewer identity/role
collides with any implementing identity or role (NFKC/case/space-normalised).

### 3.4 Test command + version + exit receipt

The lifecycle evidence receipt persists `{ name, command, exitCode,
outputSha256 }` but **no test-runner/tool version**. The gate's opaque
`test.version` therefore defaults to the exact recorded command-receipt token:

- `recorded-output-sha256:<outputSha256>` when the recorded receipt/evidence
  carries a 64-hex output hash (the normal case);
- `recorded-exit-code:<exitCode>` when only the exit is available;
- `unrecorded` when no receipt exists.

The same token is put in the predeclared criterion and its evidence record, so
an edited output hash invalidates the match. A caller that captured a real
tool/test version passes `options.testVersions[gateCriterionId]`; that value
replaces the derived token. Artifact predicates use
`expected-sha256:<sha>` (the predeclared expected hash). This is a comparison
identity, not a claim about installed tooling.

### 3.5 Negative controls are mandatory

For **every** criterion (both test and artifact), the caller must supply at
least one recorded negative-control result in `options.negativeControls`.
Missing → `missingFacts: 'negativeControls:<gateCriterionId>'`, blocker
`negative_control_required` and a blocked bundle with no plan. Supplied
controls are predeclared with exact `{id, command, version}` and their recorded
`outcome` is passed to the gate. Only `outcome:'failed'` satisfies the gate;
`passed` gives `negative_control_did_not_fail`, and skipped/flaky/unsupported
or missing give their own gate reason code. Controls with a different
command/version, duplicates, malformed entries or unknown criterion ids are
rejected (typed adapter error or gate error). Controls are never auto-generated
from the positive test.

### 3.6 Binding — seven exact fields from lifecycle evidence fields

The evidence-time binding is derived from the persisted delivery facts; a
changed `currentBinding` override is compared by evidenceGate field-by-field
(any mismatch → `evidence_stale_binding`, naming the field).

| Field | Derived from (`delivery` = verified delivery inspection) |
|---|---|
| `sourceDigest` | `sha256` of canonical JSON `{kind, runId, correlationId, planRevision, planDigest, goalDigest, baseSha, candidateSha, integratedSha, changedFiles, artifacts:[{name,sha256}]}` (adapter-defined exact source identity; **not** a git tree id) |
| `dependencies` | **caller-supplied exact `options.bindingFacts.dependencies`** — lifecycle does not persist it; missing blocks |
| `model` | model (and provider when recorded) from the accepted final worker receipt for every task + the accepted final review receipt; any missing model blocks |
| `dataset` | **caller-supplied exact `options.bindingFacts.dataset`** — lifecycle does not persist it; missing blocks |
| `policy` | owner authorization grant: `{grantId, authorizedBy, authorizedAt, mode, planRevision, planDigest, goalDigest}`; requires a non-revoked grant matching the current plan/goal |
| `build` | `{baseSha, candidateSha, integratedSha, artifacts:[{name,sha256}]}` from the integration bundle |
| `environment` | `{runId, correlationId, tenantId, projectId, workspaceId, repository, targetBranch, targetRef}` plus optional persisted `execution` fields (repositoryId/branch/worktreeId/baseBranch) |

The exact candidate is `candidate = { id: candidateId, sourceDigest:
currentBinding.sourceDigest, integrated:true, integrationId: candidateId,
actualChangedFiles }`. When a caller overrides `currentBinding.sourceDigest`
(and only then) the candidate digest follows the override so evidenceGate
performs its normal stale check instead of throwing candidate_source_mismatch.
Unknown `currentBinding` fields are rejected. Missing required binding facts
give `binding_fact_missing` and `missingFacts: ['binding.*']`.

### 3.7 Delivery proof and integration state

`verifyLifecycleEvidenceDelivery` is called on every evaluation; any reason
adds a delivery blocker and returns `report:null` (no partial gate pass).
`doc.status:'delivered'` alone is never accepted. With the persisted snapshot,
the queue candidate's `integrated` record and checks are compared exactly.
Without the snapshot the lifecycle delivery record + bundle + changedFiles are
still checked (provenance `integrationStateSupplied:false`); supplying the
snapshot is optional but stricter.

### 3.8 Redaction / immutability / purity

- Never copied: `title`, `goal.statement`, task `title`/`instructions`,
  criterion `statement`, finding `statement`, `blockReason`, `lastDispatchError`,
  PR draft text, worker output, review notes, integration `ownershipToken`,
  queue check `message`/output, and any other free text. Criterion titles are
  generated from ids; review/evidence notes contain only ids, attempt numbers
  and type words. The test injects one sentinel into every one of those fields
  and asserts the serialized bundle does not contain it.
- The input lifecycle doc, snapshot and options are never mutated; every
  returned object/array is deeply frozen (including the input plan and report).
- No `Date.now`, `new Date()` (only `new Date(injectedEpoch)` formatting), no
  `Math.random`, no fetch/network, no filesystem write, no child process. The
  only imports are `node:crypto`, `node:sqlite` and pure evidenceGate helpers.
  Every digest is unkeyed SHA-256 tamper-evidence, not a signature.
- Same doc/options/now → identical reportDigest; `now` and `clock:()=>now`
  yield the same report.

### 3.9 Optional SQLite loader

`loadLifecycleEvidenceSources(db, runId)` only runs
`SELECT value_json FROM workforce_settings WHERE key = ?` for
`v7.lifecycle.run.<runId>` and `v7.lifecycle.integration.state`; missing run →
`lifecycle_evidence/run_not_found`. `evaluateLifecycleEvidenceFromSqlite(dbPath,
runId, options)` opens `new DatabaseSync(dbPath, { readOnly: true })`, loads,
evaluates and closes. The tests write the real documents to a temp SQLite file
and assert its SHA-256 is identical before and after the read-only loader.

## 4. Tests

Command:

```bash
cd apps/local-runtime
node --test test/v7-p108-lifecycle-evidence-gate.test.js
```

The tests build their fixtures with the **real** `createV7LifecycleRuntime`
(minimal temp SQLite schema: canonical `workforce_settings` + owner/project
scope rows) and the **real** `createV7LifecycleIntegration` on temp git
repos/clones with the real git binary. The injected bits are deterministic
prompt dispatch, worker/reviewer lifecycle results and the combined-check
command runner (exit 0). No network/provider/real repository is used.

| # | Coverage |
|---|---|
| 1 | A real delivered lifecycle doc maps to evidenceGate and passes: 3 mandatory criteria verified (2 artifact + 1 test), diff matches, `recorded-output-sha256` test version, recorded negative controls fail as required, independent `reviewer-1` ≠ `engineer-1`, integrated checks/evidence, policy/build/environment binding, predeclaredAt/dispatchAt from persisted events, immutable + frozen, mapped input re-evaluates to the same reportDigest |
| 2 | Real defect → correction → re-review → delivery (attempt 2) passes using only the final attempt evidence; old attempt evidence is present in the doc but ignored |
| 3 | Reviewer identity = implementer blocks: `self_review_rejected`, `reviewer_not_independent`, pending_review, verifiedWeight 0 |
| 4 | `satisfied:true` with `observed:null` (claimed only) yields no evidence records, all criteria missing, blockers `evidence_missing` |
| 5 | Actual diff vs declared: narrowed declared list → unexpected `test.mjs`; widened with `ghost.mjs` → missing `ghost.mjs`; queue changedFiles drift → delivery blocker; all blocked |
| 6 | Post-evidence sourceDigest / dependencies edit → stale criteria naming `sourceDigest` / `dependencies`; too-small `maxAgeMs` → `evidence_expired`; blocked |
| 7 | Integrated combined check `passed:false` (doc + snapshot) → that criterion `failed` with `evidence_failed`, `mandatoryUnverified:1` while 2 others stay verified; gate blocked |
| 8 | Empty `attemptArtifacts.tests` → test criterion `missing`/`evidence_missing`; removing the reviewer's own review evidence → all `pending_review`/`independent_review_missing` |
| 9 | Missing negative control → blocked, no report, `negative_control_required` + missing fact; a `passed` control → gate `negative_control_did_not_fail` |
| 10 | Missing `bindingFacts` → blocked, no report, missing `binding.dependencies` + `binding.dataset`, `binding_fact_missing`, input null |
| 11 | Delivery proof: real verified; works without snapshot; `verifiedRefSha` tamper → blocked; queue integratedSha tamper → blocked |
| 12 | Sentinel injected into title/goal/task title/instructions/criterion statement/PR title/findings/blockReason/lastDispatchError/ownershipToken/check messages is absent from the serialized bundle; generated titles are id-derived |
| 13 | Determinism/purity: same digest twice, `now` vs `clock` equal, inputs unchanged, deep-frozen output, map/direct evidenceGate digest equal; missing clock, unknown option, wrong schema, bad bindingFacts throw typed errors; source scan bans wall clock/random/fetch/writes |
| 14 | Temp SQLite: read-only evaluate reproduces the direct reportDigest; `loadLifecycleEvidenceSources` frozen; database SHA-256 unchanged before/after; missing run → typed `run_not_found` |

### Observed results (this worktree, Node v24.15.0)

| Command | Result |
|---|---|
| `cd apps/local-runtime && node --test test/v7-p108-lifecycle-evidence-gate.test.js` | **14 tests, 14 pass, 0 fail** (~2–4 s) |
| `npm test --workspace=@shall/local-runtime` | **1468 tests, 1420 pass, 1 fail, 47 skipped** (exit 1) — see pre-existing failure note below |
| `npm test` (full workspace) | **3370 tests, 3320 pass, 1 fail, 49 skipped** across 26 workspaces (exit 1) — the same single pre-existing failure |
| `npm run secret-scan` | **passed: 1537 tracked text files, 0 findings** (current tree only) |

**Pre-existing failure (not caused by this slice):** the only failing test is
`apps/local-runtime/test/v10-h03-help-reaudit.test.js` → "F-002 re-audit: help
search is described as an unwired offline core, never as a usable UI in any
section". It asserts that `apps/local-runtime/src/app.js` does not match
`/helpCenter|helpUiController|contextualHelp/`, but **base `2cbcaf5` already
contains `helpCenter` at `app.js:121`** (from the merged help runtime API
commit `fe28d58`). This slice only adds three new files and does not touch
`app.js` or that test; the failure is left for the integrator to resolve in the
relevant branch. Every one of the 14 new tests passed inside both the runtime
package run and the full workspace run.

The runtime/full-suite runs rewrite the known unrelated timestamp churn in
`reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it is reverted with
`git checkout --` and is not part of this commit. No servers, watchers or
background jobs are left running.

## 5. Limits — what this is NOT

1. **Not wired.** No route, UI, scheduler hook, index export or runtime calls
   this adapter; QA-01 / P0-08 remain Partial overall. This is an additive pure
   bridge only.
2. **Does not run anything or authenticate anyone.** It does not execute tests,
   re-hash workspace/git files, recompute diffs, call providers, verify
   signatures or authenticate reviewer/implementer identities. Reviewer ids,
   model names, check results, SHAs and timestamps are persisted metadata
   checked for internal consistency (unkeyed SHA-256 tamper-evidence only). A
   caller able to fabricate the whole lifecycle document can produce a
   consistent report.
3. **Not every input fact is persisted by lifecycle.** Dependencies, dataset
   and negative-control runs are caller-supplied exact facts and missing ones
   block. A real tool/test version is not persisted either: the gate's
   `test.version` defaults to the recorded output-SHA token; supply
   `testVersions` for a real version. This is honest but means a pass requires
   the caller to have recorded those extra facts.
4. **Predeclaration is reconstructed from persisted event timestamps.** The
   lifecycle doc does not store the evidenceGate plan digest at plan time; the
   adapter projects the persisted acceptance criteria into the gate plan and
   uses the `run_planned`/`plan_edited` + first-dispatch event times. It
   cannot prove the mapping was physically sealed before dispatch.
5. **Binding is a derived, adapter-defined identity.** `sourceDigest` is a
   SHA-256 over persisted candidate/source facts, not a git tree object id.
   `dependencies`/`dataset` must be supplied. The binding compares exactly,
   but a caller changing the lifecycle doc itself (e.g. rewriting a SHA in the
   persisted doc) also changes the derived binding; staleness detection relies
   on comparing against the separately supplied `currentBinding`.
6. **Integrated rerun is the persisted combined check.** It is the queue's
   check result (`criterion:<runId>:<taskId>:<criterionId>`) on the integrated
   commit; the adapter does not re-run that command. A missing check blocks as
   `evidence_not_integrated`; a false check becomes `evidence_failed`.
7. **Artifact criteria use a synthetic gate test identity.** `artifact-sha256:<name>`
   / `expected-sha256:<sha>` is an opaque predicate identifier for
   evidenceGate, not a command that ran. Negative controls are still required
   for artifact criteria too.
8. **All lifecycle criteria must have negative controls**; there is no
   optional-criterion policy. The adapter always maps criteria as mandatory,
   high risk, correctness, weight 1; domain/risk beyond that are not persisted
   in lifecycle.
9. **Default declared files come from artifact criteria.** If the owner's
   predeclared file set was broader than the artifact criterion names, pass
   `options.declaredChangedFiles` or the gate will report a mismatch. This is
   fail-closed, not a false pass.
10. **Latest attempt only.** Evidence from earlier attempts, stale plan edits
    and resumed runs is filtered out (not reported as history by this
    adapter). `maxAgeMs` defaults to 24 h; older evidence is stale.
11. **Read-only loader reads only `workforce_settings`.** It does not open the
    lifecycle runtime, never writes, and treats a missing integration-state
    row as null. Integration-state shape validation is strict when supplied.
12. **No aggregate softening.** Every criterion is mandatory; any failing
    criterion blocks regardless of weighted percent. Optional criteria/waivers
    are not used (waivers: []).
