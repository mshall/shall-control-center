# V10 QA-01 / V7.1 P0-08 — pure independent evidence gate

**Status:** BUILT · FIXTURE_TESTED — pure deterministic module and tests only. **No runtime/UI/HTTP/persistence/index re-export/wiring; no claim that P0-08, QA-01, R01/R02/R07 or final qualification is complete.**
**Branch:** `swarm/v10-qa01-evidence-gate` · **Base:** `64fea9e15a2beeffd91c2cdf13102c2201edad69` (short `64fea9e`)
**Worktree:** `.worktrees/worker-293-evidence-gate`
**Timeline:** tree-5b69afa374319480 · `v9-qa01` (QA-01) · `v71-p0-08` (P0-08) · Task ID SW-293
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Directive anchors:** `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` P0-08; `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` QA-01 and §16 R01/R02/R07; `docs/implementation/CURRENT_CHECKPOINT.md` CP-2026-12-23-323 (P0-08 Pending, QA-01 Deferred, older lifecycle evidence binding is fixture-only and candidate-stale).

> **Read-in context:** the directive requires predeclared mandatory criteria and thresholds per risk before dispatch; evidence bound to exact source/deps/model/dataset/policy/build/environment/test command+version; invalidation on relevant edits; distinct reviewer identity; no self-approval or self-waiver; mandatory negative controls that really fail; declared-vs-actual diff equality; rerun against the exact integrated candidate; surfaced skipped/flaky/unsupported/missing evidence; weights only for verified outcomes; no aggregate score hiding a critical failure; fail-closed missing/stale; plain reason, remedy and retest path. This module is one additive pure core for those rules — it does not itself perform or rerun tests, authenticate reviewers or compute git diffs.

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `packages/shall-product/src/evidenceGate.js` | NEW — 1,529-line pure evidence-gate core: sealed plan, binding digests, evidence/review/waiver evaluation, deterministic explainable report |
| `packages/shall-product/test/evidenceGate.test.js` | NEW — 25 tests covering acceptance, self-review/waiver, staleness, negative controls, diff, integrated rerun, skips/flaky/unsupported/missing, weighted outcomes, blockers, report and purity |
| `docs/implementation/workstreams/v10-qa01-evidence-gate.md` | NEW — this handoff |

No `app.js`, `index.js`, migration, route, UI, scheduler, provider, lifecycle runtime, queue, integration, persistence or existing test was touched. **The module is not imported anywhere yet.** No files from another worker's scope were modified.

> **Import now:** `import { predeclareEvidencePlan, evaluateEvidenceGate, createEvidenceGate, digestEvidenceRecord } from '@shall/shall-product/src/evidenceGate.js';`

## 2. Public API

### 2.1 Exports

```js
import {
  EVIDENCE_GATE_VERSION,                    // 1
  EVIDENCE_GATE_PLAN_SCHEMA,                // 'shall.evidenceGate.plan.v1'
  EVIDENCE_GATE_REPORT_SCHEMA,              // 'shall.evidenceGate.report.v1'
  EVIDENCE_GATE_RISKS,                      // low, medium, high, critical
  EVIDENCE_GATE_DOMAINS,                    // correctness, architecture, security, performance,
                                            // accessibility, ui, data, ai, cost, recovery
  EVIDENCE_GATE_OUTCOMES,                   // passed, failed, skipped, flaky, unsupported, missing
  EVIDENCE_GATE_COMPARATORS,                // gte, gt, lte, lt, eq
  EVIDENCE_GATE_BINDING_FIELDS,             // sourceDigest, dependencies, model, dataset,
                                            // policy, build, environment
  EVIDENCE_GATE_STATUSES,                   // verified, failed, missing, stale, skipped, flaky,
                                            // unsupported, pending_review, rejected, waived, invalid
  EVIDENCE_GATE_VERDICTS,                   // pass, blocked
  EVIDENCE_GATE_WAIVER_AUTHORITIES,         // quality_owner, release_owner
  EVIDENCE_GATE_REVIEW_VERDICTS,            // approved, rejected
  EvidenceGateError,                        // Error with .code (all codes start 'evidenceGate/')
  canonicalJson,                            // canonical deterministic JSON (SHA-256 input)
  predeclareEvidencePlan,
  evaluateEvidenceGate,
  digestEvidenceRecord,
  compareEvidenceBinding,
  createEvidenceGate,
} from './packages/shall-product/src/evidenceGate.js';
```

All outputs and exported constant arrays are frozen. Inputs are never mutated. No filesystem, network, database, process, timer or randomness APIs are used; the only import is `node:crypto` for SHA-256. **There is no wall-clock fallback:** every call needs an injected `now` or the results-throwing `clock` in the second options argument; `createEvidenceGate({ clock })` is the configured convenience wrapper and is stateless between calls (`predeclare(input)`, `evaluate(input)`).

### 2.2 Minimal use

```js
const plan = predeclareEvidencePlan({
  gateId: 'release-qualification',
  dispatchAt: DISPATCH_AT,            // epoch ms / ISO / Date; must be strictly after predeclaredAt
  maxAgeMs: 60 * 60 * 1000,
  requiredDomains: ['correctness', 'security'],
  declaredChangedFiles: ['src/a.js'],
  criteria: [{
    id: 'unit', title: 'Unit check passes', domain: 'correctness', risk: 'high',
    weight: 1,                         // default 1; mandatory defaults true
    threshold: { metric: 'passRate', comparator: 'gte', value: 1 },
    test: { command: 'npm run test:unit', version: 'node:test@24.15.0' },
    negativeControls: [{ id: 'injected-defect', command: 'npm run negative:inject', version: 'control@1' }],
  }],
}, { now: PREDECLARED_AT });

const evidence = {
  id: 'ev-unit-1', criterionId: 'unit', implementerId: 'worker-1',
  outcome: 'passed', observedAt: OBSERVED_AT,
  binding: { sourceDigest, dependencies, model, dataset, policy, build, environment },
  test: { command: 'npm run test:unit', version: 'node:test@24.15.0' },
  metrics: { passRate: 1 },
  negativeControls: [{ id: 'injected-defect', command: 'npm run negative:inject', version: 'control@1', outcome: 'failed' }],
  integrated: true, integrationId: 'integration-a',
};
const review = {
  id: 'review-unit-1', reviewerId: 'reviewer-1', criterionId: 'unit', evidenceId: evidence.id,
  evidenceDigest: digestEvidenceRecord(evidence), candidateDigest: sourceDigest,
  verdict: 'approved', reviewedAt: REVIEWED_AT,
};
const report = evaluateEvidenceGate({
  plan, evidence: [evidence], reviews: [review], waivers: [],
  candidate: { id: 'candidate-a', sourceDigest, integrated: true, integrationId: 'integration-a',
               actualChangedFiles: ['src/a.js'] },
  currentBinding: { sourceDigest, dependencies, model, dataset, policy, build, environment },
}, { now: EVALUATED_AT });
// report.verdict === 'pass' only when report.blockers.length === 0
```

## 3. Contracts

### 3.1 Plan (`predeclareEvidencePlan(input, { now | clock })`)

| Field | Rule |
|---|---|
| `gateId` | non-empty id |
| `dispatchAt` | timestamp (epoch ms, ISO or Date) strictly after injected `predeclaredAt`; otherwise `evidenceGate/criteria_not_predeclared_before_dispatch` |
| `maxAgeMs` | positive safe-integer freshness ceiling for every evidence record |
| `requiredDomains` | non-empty unique list from the ten QA-01 domains; **every required domain must have at least one mandatory criterion** or `evidenceGate/required_domain_not_covered` |
| `declaredChangedFiles` | workspace-relative file list; normalized (`\` → `/`, `./` and duplicate separators removed, deduped, sorted); absolute paths/traversal rejected; explicit `[]` allowed |
| `criteria[]` | non-empty unique ids; each: `id`, `title`, `domain`, `risk`, `mandatory` (default true), `weight` (default 1, finite > 0), `threshold { metric, comparator, value }`, `test { command, version }`, optional `description`, optional `negativeControls[] { id, command, version }` |

- **Critical-risk criteria cannot be optional** (`evidenceGate/critical_criterion_must_be_mandatory`).
- Criteria are sorted deterministically (critical → high → medium → low, then id) and the whole plan is deeply frozen with a `planDigest` over canonical JSON. Changing any field without recomputing the digest yields `evidenceGate/plan_digest_mismatch` on evaluation; a tampered weight never silently evaluates.
- Predeclaration time is caller-injected and sealed into the digest. The pure core can enforce ordering and detect edits over supplied data; it cannot prove when a caller physically wrote the file.
- Unknown fields anywhere fail closed (`evidenceGate/invalid-input`); duplicate ids fail with a specific code.

### 3.2 Evidence record

| Field | Rule |
|---|---|
| `id`, `criterionId`, `implementerId` | non-empty; `criterionId` must exist in the sealed plan |
| `outcome` | `passed | failed | skipped | flaky | unsupported | missing` — only `passed` can progress to thresholds |
| `observedAt` | required timestamp; `expiresAt` optional timestamp |
| `binding` | all seven fields required: `sourceDigest`, `dependencies`, `model`, `dataset`, `policy`, `build`, `environment` (see below) |
| `test` | exact `{ command, version }`; both must equal the criterion's predeclared test or the criterion becomes `invalid` with `test_command_mismatch` / `test_version_mismatch` |
| `metrics` | object of finite numbers keyed by metric name; threshold metric missing/non-numeric → `threshold_metric_missing` |
| `negativeControls` | array `{ id, command, version, outcome, observedAt?, exitCode? }`; every predeclared control must be present with the exact command/version and `outcome === 'failed'` |
| `integrated` / `integrationId` | evidence must be `integrated: true` with the same `integrationId` as the candidate |
| `evidenceRef?`, `notes?` | optional inspectable reference / free text; included in the evidence digest |

**Binding normalization:** `sourceDigest` is a non-empty string; `dependencies` is a non-empty digest string, an array of strings or `{ name, version?, digest? }` objects (sorted/deduped canonically by canonical JSON) or an explicit map; `model` / `dataset` / `policy` / `build` / `environment` are non-empty strings or non-empty objects. Comparison is per field over canonical JSON, so key order is irrelevant and only exact value changes matter.

**Digest:** `digestEvidenceRecord(record)` is `sha256:` + SHA-256 of canonical JSON of the normalized record (all fields, null-filled optional fields). Any content change — outcome, metric, timestamp, binding, test, negative controls, integration binding — changes the digest and invalidates a review bound to it. This is an integrity aid, **not a cryptographic signature or an authenticated attestation**.

**Latest attempt:** records for a criterion are ordered by `observedAt` descending, tie-broken by id descending. Only the latest record is evaluated for verification; older records remain in `criterion.history` and non-passing outcomes remain visible in `report.surfaces`.

### 3.3 Review record

`{ id, reviewerId, criterionId, evidenceId, evidenceDigest, candidateDigest, verdict: 'approved' | 'rejected', reviewedAt, notes? }`

For a review to be valid it must: reference the selected evidence and pass its exact `evidenceDigest`; carry `candidateDigest === candidate.sourceDigest`; have `reviewedAt` at or after `observedAt` and not after evaluation `now`; and have a normalized `reviewerId` different from the selected evidence's `implementerId` (NFKC, trim, lower-case, collapsed whitespace). Any valid rejection blocks. If no valid approval exists the criterion is `pending_review`, with `self_review_rejected` when the only attempt was the implementer. All review attempts are returned with `accepted` and reason codes in `report.reviewOutcomes`. A review for stale/failed evidence has no effect (`criterion_not_verified`).

### 3.4 Waiver record

`{ id, criterionId, actorId, authority: 'quality_owner' | 'release_owner', reason, approvedAt, expiresAt? }`

- A waiver is accepted only for a **non-mandatory** criterion, by an allowed authority, not by any implementer of that criterion (`self_waiver_rejected`), not future-dated, not expired. Every waiver outcome is in `report.waiverOutcomes`.
- **Mandatory criteria cannot be waived** (`mandatory_criterion_cannot_be_waived`) — not by the implementer, not by the quality/release owner.
- An accepted waiver marks the criterion `waived`, **not** verified: `verified:false`, `countedWeight:0`, no verified weight. It is surfaced as accepted risk (`waived_by_authority`) with its justification. Rejected waivers never change a verdict.

### 3.5 Candidate and current binding

```js
candidate = {
  id, sourceDigest, integrated: true, integrationId, actualChangedFiles: [...],
}
currentBinding = { sourceDigest, dependencies, model, dataset, policy, build, environment }
```

- `candidate.sourceDigest` must equal `currentBinding.sourceDigest` or evaluation throws `evidenceGate/candidate_source_mismatch`.
- If `candidate.integrated !== true` (or `candidate.integrationId` is absent when true) evidence cannot verify: mandatory criteria become `stale` with `candidate_not_integrated` (or candidate validation fails closed for missing integration id). `integrated:true` evidence with `integrationId` not equal to the candidate's → `evidence_integration_mismatch`; `integrated:false` evidence → `evidence_not_integrated`.
- `actualChangedFiles` is normalized/sorted. It must equal `plan.declaredChangedFiles` exactly; any unexpected or missing path yields the gate blocker `changed_files_mismatch` (`severity:'blocker'`, `risk:'critical'`, `hasCriticalBlocker:true`) with both arrays in `report.diff`.

### 3.6 Evaluation input

```js
evaluateEvidenceGate({ plan, evidence?, reviews?, waivers?, candidate, currentBinding }, { now | clock })
```

`evidence`, `reviews`, `waivers` default to `[]` (no evidence means mandatory criteria are `missing` and the verdict is blocked). Unknown fields, duplicate evidence/review/waiver ids, unknown evidence criterion ids and malformed values throw `EvidenceGateError` with `.code` starting `evidenceGate/`. A missing clock throws `evidenceGate/missing-clock`.

## 4. Verdict and weight rules

1. **Staleness/invalidation (fail closed).** For the latest evidence, the evaluated binding is compared with `currentBinding` over all seven fields; a mismatch gives `status:'stale'`, `mismatchedBindingFields` naming every changed field, and blocker `evidence_stale_binding`. Other invalidation: missing record → `missing`; failed/skipped/flaky/unsupported/missing outcome → its own status and `evidence_<outcome>`; expired by `maxAgeMs` or `expiresAt` → stale `evidence_expired` / `evidence_expired_explicit`; observed before predeclaration or dispatch → invalid; future observation → invalid; wrong test command/version → invalid.
2. **Thresholds.** `gte`, `gt`, `lte`, `lt`, `eq` are applied to the numeric metric; unmet → `status:'failed'`, code `threshold_not_met` (`0`/`false` are evidence, absent/non-numeric is missing — never silently coerced). The plain reason includes metric, comparator, threshold and measured value.
3. **Mandatory negative controls.** Every predeclared control must be reported with matching command/version and `outcome:'failed'`. Passing (`negative_control_did_not_fail`), skipped, flaky, unsupported, missing, wrong command or wrong version all block the criterion. A passing control shows `failsAsRequired:false`.
4. **Independent review.** Only an approved, valid, bound review makes a technically passing criterion `verified`. A valid `rejected` review yields `rejected`; no valid approval yields `pending_review`; self-review is rejected with `self_review_rejected` and never verifies. Review identity and roles are caller-supplied metadata; this core does not authenticate humans/agents.
5. **Weights and aggregate.** `scoring.verifiedWeight` is the sum of `weight` for `status:'verified'` criteria only; unverified, waived, failed, stale and all other non-verified criteria contribute `countedWeight:0`. `verifiedPercent = round(verifiedWeight / declaredWeight * 100, 2)` is informational and never decides the verdict. **The verdict is `pass` only when `blockers.length === 0`.** A mandatory failed criterion blocks regardless of a high percentage (e.g. 90% verified with failing critical integrated contract → `blocked`, `hasCriticalBlocker:true`).
6. **Optional criteria.** Non-mandatory criteria are weighted evidence but are not gate blockers: an unverified optional criterion appears as `warnings`, loses its weight, and is never called verified. This is how weights can inform progress without allowing a green aggregate to override a mandatory failure. Critical-risk criteria cannot be optional, so a critical failure cannot be made optional.
7. **Missing/stale surfaces.** `report.surfaces` has `skipped`, `flaky`, `unsupported`, `missing`, `stale`, each item naming criterion, evidence, observedAt and whether it is the current (latest) evidence. Superseded skipped/flaky records stay in `criterion.history` as well. None of these are counted in verified weight.
8. **Explainability.** Every blocker/warning has `code`, `severity`, `scope` (`gate` or `criterion`), `criterionId`/`domain`/`risk`/`mandatory`, plain `reason`, plain `remedy`, and `retest: { command, version } | null`. `criterion.reasons`, `reasonCodes`, `remedy`, `test`, `threshold`, `retest` and `report.retestPaths` (one per blocking criterion) give the inspectable retest path. `report.planDigest` binds to the sealed plan, `report.bindingDigest` to current binding, each evidence has `evidenceDigest`, and `report.reportDigest` is the SHA-256 over the canonical report.
9. **Determinism/purity.** Same input + same injected `now` → deep-equal report and identical reportDigest, independent of evidence/review/waiver array order. All outputs are deeply frozen; inputs are not mutated; no filesystem/network/wall-clock/randomness calls occur. `report.evaluatedAt`, evidence `observedAt`/`expiresAt` and review `reviewedAt` are caller-supplied epoch-ms data.

### Report at a glance

`report` contains: `schema`, `version`, `gateId`, `evaluatedAt`, `verdict` (`pass`|`blocked`), `passed`, `planDigest`, `predeclaredAt`, `dispatchAt`, `maxAgeMs`, `requiredDomains`, `declaredChangedFiles`, `candidate`, `binding`, `bindingDigest`, `diff { matches, declared, actual, unexpected, missing }`, `scoring { method:'verified_outcomes_only', declaredWeight, verifiedWeight, unverifiedWeight, verifiedPercent, mandatoryCriteria, mandatoryVerified, mandatoryUnverified, optionalCriteria, optionalVerified, statusCounts }`, `criteria[]`, `blockers[]`, `warnings[]`, `surfaces`, `reviewOutcomes[]`, `waiverOutcomes[]`, `retestPaths[]`, `hasCriticalBlocker`, `reportDigest`.

Each `criteria[]` result carries `id/title/domain/risk/mandatory/weight/threshold/test/status/verified/countedWeight/blocking/reasonCodes/reasons/remedy/retest/mismatchedBindingFields/evidence/review/waiver/negativeControls/history`. `criterion.evidence` holds the selected evidence digest, metrics, negative controls, override/integration metadata and reference (not a trust assertion); `criterion.history` stays inspectable.

## 5. Tests and verification

Command: `node --test packages/shall-product/test/evidenceGate.test.js` → **25 tests, 25 pass, 0 fail** (duration ~0.27s in this fixture). The 25 tests:

1. predeclares a sealed immutable plan strictly before dispatch
2. requires a mandatory criterion for every declared quality domain and critical criteria mandatory
3. passes only after verified threshold evidence and independent review
4. rejects implementer self-review and does not verify without an independent reviewer
5. implementer cannot self-approve or waive a mandatory failing criterion
6. waives only non-mandatory criteria with qualified independent authority and excludes their weight
7. invalidates evidence on every relevant binding edit and names the changed fields (all 7 fields individually)
8. invalidates wrong predeclared test command or test version
9. expires evidence using the injected clock and explicit expiry
10. surfaces skipped, flaky, unsupported and missing evidence and never verifies it
11. blocks mandatory criteria with no evidence at all
12. mandatory negative controls must actually fail; passing, skipped or absent controls block
13. declared changed files must equal the actual integrated diff
14. requires evidence against the exact integrated candidate, not a pre-integration run
15. a failing integrated contract blocks despite green units and a high aggregate score
16. a budget breach or failed restore blocks even when other criteria are green
17. counts weights only for verified outcomes and keeps optional failures as warnings
18. report is explainable, deterministic, JSON-safe and bound to its digest
19. rejects a tampered plan and malformed evidence fails closed
20. reviews must bind to the evidence digest, candidate digest and follow the observation
21. uses the latest attempt and surfaces superseded skipped or flaky runs in history
22. threshold comparators behave deterministically
23. pure core never mutates inputs, reads a wall clock or uses randomness
24. createEvidenceGate binds an injected clock and remains stateless between calls
25. published constants and common export helpers are stable

| Verification | Result |
|---|---|
| `node --test packages/shall-product/test/evidenceGate.test.js` | 25 / 25 pass, 0 fail |
| `npm test -w @shall/shall-product` | 848 / 848 pass, 0 fail, 0 skipped (includes the 25 new evidenceGate tests) |
| `npm test` (full workspace) | 2815 tests, 2768 pass, 0 fail, 47 skipped, exit 0 (second full run) |
| `npm run secret-scan` | passed: 1430 tracked text files, 0 findings (current tree only) |

No test was skipped in the new evidenceGate suite. The purity test freezes the whole input, records zero `Date.now` and `Math.random` calls during evaluation/predeclaration, and source-scans the module for prohibited imports/calls; the clock test asserts exactly one clock call per evaluation.

**Full-run note:** the first full workspace run had 2815 tests / 2767 pass / 1 fail / 47 skipped — one transient loopback `ECONNRESET` fetch failure in `apps/local-runtime` `test/v64-owner-migration.test.js` (an untouched existing test). Its isolated rerun passed 14/14, and the second full `npm test` run was fully green: 2815 tests, 2768 pass, 0 fail, 47 skipped, exit 0. Our three new files do not import or modify runtime code; the flake is recorded for honesty, not attributed to evidenceGate.

## 6. Limits and what this is NOT

- **Not runtime wiring.** No index re-export, route, UI, DB/SQLite persistence, scheduler, provider, lifecycle, queue, integration queue or repair path calls this module. No default flag/activation surface. No mutation or side effect outside returned frozen data.
- **Not real verification.** The core evaluates caller-submitted evidence. It does not run tests, reproduce artifacts, recompute git diffs/hashes of source files, prove dependencies or verify installed artifacts. The caller must supply honest `binding`, `actualChangedFiles`, outcomes, timings and review records.
- **Trust boundary.** Hashes/digests are unkeyed SHA-256 (tamper-evidence, not signatures), reviewer and implementer ids/roles are metadata (not authenticated identities), plan `predeclaredAt`/`dispatchAt`, evidence timestamps and metrics are caller-supplied through the injected clock. A malicious caller able to fabricate all inputs can fabricate a consistent report; this core enforces internal consistency and blocking rules only. It does not replace independent human/agent authentication or CI attestation.
- **No automatic test rerun.** "Require rerun" is enforced by exact `sourceDigest` + integration binding + freshness + stale invalidation: stale/integrated-mismatch evidence cannot be verified, and the report gives the command/version remedy and retest path. A real rerunner is out of scope.
- **Review granularity** is per criterion/evidence digest; there is no one-click whole-release sign-off object, no multi-reviewer quorum (any valid rejection wins) and no policy for reviewer qualifications beyond distinct identity.
- **Waivers** are non-mandatory only and never convert to verified weight; there is no expiry-extension or release-level risk-acceptance workflow, no approve-once token persistence. Waiver authority strings are not authenticated.
- **Policy choices left to callers:** which domains are `requiredDomains` (must be non-empty), threshold metrics/comparators/values, weights, evidence freshness `maxAgeMs`, negative-control commands and the declared file set. Risk levels and domains are validated enumerations; a risk domain without a mandatory criterion in `requiredDomains` fails plan creation, but the caller must choose a complete domain list (QA-01's full ten-area matrix is not automatically required).
- **Latest-evidence semantics:** an older failed/flaky/skipped record is history and is surfaced, but a newer passing reviewed record for the same current binding is the one evaluated as the latest attempt. A newer flaky/failed record overrides an older pass. Ties in `observedAt` break by id descending.
- **Paths** are workspace-relative POSIX-ish file paths; absolute paths, drive-prefixed paths, `..`, trailing slash and directory entries are rejected; comparison is case-sensitive and sorted. There is no git rename detection.
- **No runtime/status claim.** P0-08 remains Partial/Pending and QA-01 remains deferred until this core is wired into a real lifecycle and independent evidence is produced at the exact integrated candidate. CP-2026-12-23-323 remains the checkpoint of record; this new core does not update it by scope assignment.
- **Evidence counts are package/fixture tests only.** They are not a final release qualification, not real elapsed time, and do not replace R01–R08 or independent installed-candidate verification.

## 7. Next integration seam (not done)

A future, separately scoped runtime worker may bind this pure evaluator to lifecycle/integration records: record predeclared criteria before dispatch; capture exact source/dependency/model/dataset/policy/build/environment digests and the test command/version; run tests and negative controls on the exact integrated candidate; create independent reviewer records with evidence digests; compare actual git diff with the declared change set; persist reports. That work needs separate ownership, authorization, persistence and audit design and must not be assumed by this pure core.
