# V10 R07 / R08 — pure independent-verification dossier core

> **Status:** BUILT · FIXTURE_TESTED — pure deterministic module and tests only. **NOT WIRED, NOT MERGED.**
> **Branch:** `swarm/v10-r07-independent-verification-dossier` · **Base:** `804ad13`
> **Worktree:** `.worktrees/worker-320-verification-dossier` · **Task:** `SW-320/R07/R08`
> **Timeline:** tree `tree-5b69afa374319480` (task IDs supplied as `SW-320/R07/R08`)
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

**Directive anchors read:** `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16
R07 and R08 rows, the §16 gate-ordering table (`R07–R08` row), the §16 Kiorly
non-access boundary, `docs/implementation/workstreams/v10-help-core.md`
(incorporation context), `reports/evidence/v10-help-release-incorporation-2026-12-23.json`,
and the existing pure cores `packages/shall-product/src/evidenceGate.js`
(evidence/review conventions), `faultLab.js` (pure-core style), `releaseProvenance.js`,
`qualificationRunner.js` and `helpQuality.js`. The referenced private 55-line V10
steer file is not present in this worktree; the incorporated §16 rows were read
instead. **No real Kiorly, account, credential, patient, private project or
external service was accessed.**

> **Evidence label:** BUILT · FIXTURE_TESTED (pure, in-memory, deterministic; caller-injected
> candidate facts, records and clock). **No real review happened, no candidate was
> installed or inspected, no artifact hash was computed, no signature was created
> or verified, and no runtime/UI/route/persistence was added.** R07 and R08 remain
> **Deferred / pending** at candidate scope; this is one pure-core contributor,
> not R07/R08 completion and not a GO for the project.

---

## 1. Scope — three NEW files, nothing else

| File | Change |
|---|---|
| `packages/shall-product/src/verificationDossier.js` | **NEW** — 1,691-line pure verification-dossier plan/evaluate/verify core (only import: `node:crypto`). |
| `packages/shall-product/test/verificationDossier.test.js` | **NEW** — 16 focused `node:test` tests (902 lines). |
| `docs/implementation/workstreams/v10-r07-verification-dossier.md` | **NEW** — this handoff. |

**No existing file was modified.** No `index.js` export, no `app.js` / `v3-client.js`,
no route, UI, migration, scheduler, provider, policy, signing, storage or existing
test touched. `node_modules` was copied from the repository root only to run the
package/full suites; it is git-ignored and untracked. No merge, rebase, push or
edit outside this worktree.

Import directly today:

```js
import {
  predeclareVerificationDossierPlan,
  validateVerificationDossierPlan,
  evaluateVerificationDossier,
  digestVerificationDossierPlan,
  digestVerificationDossierReport,
  verifyVerificationDossierReport,
  VERIFICATION_DOSSIER_AREAS,
  VERIFICATION_DOSSIER_VERDICTS,
  VERIFICATION_DOSSIER_CAPABILITIES,
} from '@shall/shall-product/src/verificationDossier.js';
```

---

## 2. What landed

### 2.1 Fixed ten-area review matrix and scope model

`VERIFICATION_DOSSIER_AREAS` is a deep-frozen, fixed-order list and every plan
must carry exactly this matrix (a plan cannot add, remove, reorder or weaken an area):

`functional`, `architecture`, `security`, `performance`, `accessibility`, `ui`,
`data`, `ai`, `cost`, `recovery`.

A scope in the predeclared plan is one of three kinds — `sandbox`, `general` or
`capability` (with a unique `capabilityId`, default scope id `capability:<id>`).
Scope ids are normalized and sorted (sandbox → general → capability); they cannot
contain `kiorly` (case-insensitive) — that name is reserved for the always-NO-GO
boundary object.

A scope may be marked `limited: true` **only with at least one explicit
`limitations` string**. A limited scope can never earn `GO`: full independent
coverage yields `LIMITED` and echoes the declared limitations. `limitations`
without `limited: true` is rejected. A sandbox scope that is not marked limited
may earn `GO` **for that sandbox scope only**; this core never equates it with
general qualification.

### 2.2 Sealed plan

`predeclareVerificationDossierPlan(input, { now | clock })` builds:

```js
{
  schema: 'shall.verificationDossier.plan.v1',
  version: 1,
  dossierId,                 // default 'v10-r07-r08-verification-dossier'
  predeclaredAt,             // injected clock only
  requiredAreas: [...10],    // fixed
  scopes: [{ scopeId, kind, capabilityId, label, limited, limitations }],
  policy: { maxAgeMs },      // default 24h (86,400,000 ms), positive integer only
  digest,                    // sha256 over canonical JSON without digest
}
```

`validateVerificationDossierPlan(plan)` re-checks schema/version, the fixed area
matrix, scope shape, policy and digest; weakening the matrix throws
`verificationDossier/plan-tampered`, a stale digest throws
`verificationDossier/plan-digest-mismatch`. The clock is **required**; the plan
never reads the wall clock.

### 2.3 Candidate exact build/hash binding

`evaluateVerificationDossier(input, { now | clock })` takes a caller-supplied
candidate:

```js
{
  candidateId, buildId, buildHash,     // buildHash must be sha256:<64 lowercase hex>
  builtAt,                             // epoch ms / ISO timestamp / Date; must be <= now
  implementerIds: ['impl-alice', ...], // non-empty; identities for self-review checks
  sourceRevision?, label?, version?    // optional strings
}
```

**Every** evidence record and reviewer attestation must carry the same
`candidateId`, `buildId` and `buildHash`; a record bound to an older build or
another candidate is rejected (`evidence_binding_mismatch` blocker or an
attestation rejection), never silently reused.

### 2.4 Evidence records and mandatory blockers

Evidence accepted by the evaluator:

```js
{
  evidenceId, scopeId, area,           // area must be one of the ten
  candidateId, buildId, buildHash,     // exact candidate binding
  status: 'passed' | 'failed' | 'skipped' | 'inconsistent',
  observedAt,
  evidenceRefs: ['receipt:...'],       // non-empty opaque refs
  checks?: [{ checkId, status }],      // status: passed | failed | skipped
  notes?,
}
```

An evidence record is an accepted pass only when it is bound to the exact
candidate, reports `passed`, has no contradicting `checks` entry, is not a future
observation, is not older than `policy.maxAgeMs`, and is at or after
`candidate.builtAt`. Aggregate `evidenceStatus` per scope/area is one of
`passed`, `failed`, `skipped`, `stale`, `inconsistent`, `missing`.

Blocking codes (all are `severity: 'blocking'` and force the scope to `NO-GO`):

| Code | Trigger |
|---|---|
| `evidence_missing` | No evidence record is mapped to a required scope/area pair. |
| `evidence_failed` | The mapped evidence reports `failed`. |
| `evidence_skipped` | The mapped evidence was skipped (a skip is not a pass). |
| `evidence_inconsistent` | Status `inconsistent`, a `passed` claim contradicts a `checks` entry, or `observedAt` is later than evaluation time. |
| `evidence_stale` | `observedAt < candidate.builtAt`, or older than `policy.maxAgeMs`. |
| `evidence_binding_mismatch` | Evidence binds to a different candidateId / buildId / buildHash. |
| `critical_defect_open` / `high_defect_open` | An open defect severity `critical` / `high`. |
| `prior_finding_not_rechecked` | A prior critical/high finding has no recheck record. |
| `prior_finding_unresolved` | Recheck outcome is `unresolved`. |
| `prior_finding_recheck_evidence_missing` | Recheck has no evidenceRefs. |
| `regression_protection_missing` | Recheck has no `regressionProtectionRefs` (regression-protection evidence). |
| `prior_finding_recheck_not_independent` | Recheck reviewer identity equals an implementer. |
| `prior_finding_binding_mismatch` | Recheck binds a different candidate/build/hash. |
| `prior_finding_recheck_stale` / `prior_finding_recheck_inconsistent` | Recheck predates the build or is older than max age / is from the future. |
| `prior_gate_no_go` | A stricter prior gate caps the scope at NO-GO. |

Missing evidence is always reported per required pair; no silent skip/waiver path
exists. Medium/low or closed defects are reported in `defects[]` but do not block.

### 2.5 Independent reviewer attestation

A reviewer attestation is an explicit record, not a boolean on evidence:

```js
{
  attestationId,
  reviewerId, reviewerName?, vendorId?,
  independent: true, cleanContext: true,          // required booleans; true to count
  scopeId, area,                                  // assigned review scope/area
  candidateId, buildId, buildHash,                // exact candidate binding
  verdict: 'approved' | 'rejected',
  attestedAt,
  signature: 'sig:...',                           // required non-empty opaque string
  evidenceRefs: ['ev:...'],                       // must be evidenceIds of valid passing evidence
  assignmentRef?, notes?,
}
```

To count, an attestation must be candidate-bound, `independent === true`,
`cleanContext === true`, `verdict === 'approved'`, signed (non-empty `signature`),
attested between `candidate.builtAt` and evaluation time and within
`policy.maxAgeMs`, after the referenced evidence was observed, and every
`evidenceRefs` entry must be a **valid passing evidence id mapped to the same
scope/area**. `reviewerId` is normalized (trim + lowercase) and compared with
every `implementerIds` entry; a match rejects the attestation as self-review.

Rejected attestations are listed in `attestationRejections[]` with codes such as
`self_review`, `not_independent`, `context_not_clean`, `review_rejected`,
`binding_mismatch`, `stale`, `from_future`, `before_evidence`,
`evidence_ref_mismatch`, `evidence_not_passing`. If an area has **no accepted
attestation** it is `pending` (never GO) with one of:
`independent_review_missing`, `self_review_invalid`,
`reviewer_not_independent`, `reviewer_context_not_clean`, `review_rejected`,
`review_binding_mismatch`, `attestation_stale`, `attestation_from_future`,
`attestation_before_evidence`, `attestation_evidence_ref_missing`,
`attestation_evidence_ref_mismatch`, `attestation_evidence_not_passing`.
A stray invalid attestation next to a valid independent one is recorded but does
not by itself invalidate the valid review.

### 2.6 Defects and prior critical/high findings

`defects[]` records `{ defectId, severity, status: 'open'|'closed', scopeId?, area?, title?, evidenceRefs? }`.
Open `critical`/`high` defects block every applicable scope (scopeId omitted =
all declared scopes). Medium/low or closed defects are reported only.

`priorFindings[]` records `{ findingId, severity, scopeId?, area?, title?, recheck? }`.
**Every prior critical/high finding** must have a recheck bound to the exact
candidate with an independent reviewer (not in `implementerIds`), `outcome:
'resolved'`, non-empty `evidenceRefs` and non-empty `regressionProtectionRefs`,
and a reviewedAt within the freshness window. Missing, unresolved, stale,
self-reviewed, wrongly-bound or evidence-free rechecks produce the blocker codes
in §2.4. Medium/low findings are reported with `recheckStatus: 'not_required'`.
`priorFindings[].recheckStatus` is `satisfied` / `missing` / `unresolved` /
`invalid` / `not_required`.

### 2.7 Verdict calculation

Per scope, before prior gates, `computedVerdict` is:

1. `NO-GO` if the scope has **any** blocker or **any** pending review deficiency;
2. otherwise `LIMITED` if the scope was declared `limited: true` (with explicit limitations);
3. otherwise `GO` (all ten areas have accepted independent review of valid passing evidence).

Scope `status` is `blocked` / `pending` / `limited` / `verified` accordingly.
Then **stricter prior gates** are applied from `priorGates[]`:

```js
{ gateId, verdict: 'NO-GO'|'LIMITED'|'GO', scopeId?, reason? } // scopeId '*' (default) = all scopes
```

The strictest applicable gate caps the scope: a prior `NO-GO` adds
`prior_gate_no_go`, makes the scope `blocked`/`NO-GO` (fresh evidence cannot
silently lift it); a prior `LIMITED` caps an otherwise `GO` scope at `LIMITED`
(`limited`). A prior `GO` never raises a scope. Gate caps are exposed as
`scope.priorGateCap` and `scope.appliedPriorGateIds`.

`report.verdict` is the strictest non-Kiorly scope verdict
(`NO-GO` < `LIMITED` < `GO`); `report.status` is `blocked` if any scope is
blocked, else `pending` if any is pending, else `limited` if any is limited,
else `verified`. `report.blockers[]` and `report.pending[]` are deterministic,
plan-ordered lists with `code`, `scopeId`, `area`, `reason`, `remedy` and the
relevant id (`evidenceId`, `attestationId`, `defectId`, `findingId`, `gateId`).

### 2.8 Kiorly boundary — always NO-GO, never real access

The report always contains:

```js
kiorly: {
  scopeId: 'future-restricted-kiorly-review',
  state: 'not_authorized',
  verdict: 'NO-GO',
  realAccessAuthorized: false,
  syntheticRehearsalOnly: true,
  syntheticSuccessGrantsAccess: false,
  ...
}
kiorlyAccessAuthorized: false
```

Kiorly cannot be declared as a plan scope, capability id or prior-gate scope
(rejected as a reserved/unknown scope). Evidence and attestation records cannot
map to it. Even a fully independently verified synthetic rehearsal leaves
`kiorly.verdict === 'NO-GO'` and `realAccessAuthorized === false`. This core
never contacts Kiorly and cannot authorize any future access; any Kiorly step
requires a separate explicit owner decision and restricted plan.

### 2.9 Determinism, purity and tamper evidence

- Canonical JSON sorts object keys; arrays are ordered by plan scope order, the
  fixed area order and then id. Input array order (evidence, attestations,
  defects, findings, gates) does not change the report or digest; reordered
  inputs produce byte-identical canonical JSON. Input objects are never mutated
  (evaluation works on deep-frozen inputs).
- `report.digest` is SHA-256 over canonical report JSON without `digest`;
  `verifyVerificationDossierReport(report)` recomputes it and returns
  `{ valid, digest, expectedDigest, reason }` without throwing on malformed
  reports. `digestVerificationDossierReport` / `digestVerificationDossierPlan`
  expose the raw digest calculation. The plan digest detects plan changes.
- All times come from caller data or an injected `now`/`clock`; the clock is
  called once for predeclare and once for evaluate. Missing clock throws
  `verificationDossier/clock-required`.
- The only import is `node:crypto` (`createHash`). No `fs`, `net`, `http`,
  `child_process`, `process.*`, timers, `Date.now`, `Math.random`, `new Date`,
  `fetch` or `require`. `VERIFICATION_DOSSIER_CAPABILITIES` declares the boundary
  (`readsFilesystem:false`, `usesNetwork:false`, `readsWallClock:false`,
  `usesRandomness:false`, `performsReviews:false`, `signsAttestations:false`,
  `verifiesSignatures:false`, `runtimeWired:false`, `persistence:false`,
  `grantsKiorlyAccess:false`, `evaluatesInjectedEvidenceOnly:true`).

### 2.10 Report shape

Top-level: `schema` (`shall.verificationDossier.report.v1`), `version`,
`dossierId`, `planDigest`, `evaluatedAt`, `candidate`, `status`, `verdict`,
`kiorlyAccessAuthorized`, `kiorly`, `scopes[]`, `blockers[]`, `pending[]`,
`attestationRejections[]`, `evidence[]` (normalized + `accepted`/`codes`),
`attestations[]` (normalized + `accepted`/`rejectionCodes`), `defects[]` (with
`appliesTo`/`blocking`), `priorFindings[]` (with `requiredRecheck`,
`recheckStatus`, `issueCodes`, `recheck`), `priorGates[]` (with `appliesTo`,
`applied`), `counts`, `boundary`, `digest`.

Each `scopes[]` entry: `scopeId`, `kind`, `capabilityId`, `label`, `limited`,
`limitations`, `status`, `verdict`, `computedVerdict`, `priorGateCap`,
`appliedPriorGateIds`, `blockerCodes`, `pendingCodes`, `areaCounts`, and
`areas[]` of `{ area, title, status, evidenceStatus, reviewStatus, evidenceIds,
validEvidenceIds, acceptedAttestationIds, rejectedAttestationIds, issueCodes }`.

---

## 3. Tests and verification

Run commands (from the worktree root unless shown):

```bash
node --test packages/shall-product/test/verificationDossier.test.js
cd packages/shall-product && node --test test/*.test.js
cd ../.. && npm test
npm run secret-scan
```

| Check | Result |
|---|---|
| `node --test packages/shall-product/test/verificationDossier.test.js` | **16 tests · 16 pass · 0 fail · 0 skipped** |
| `cd packages/shall-product && node --test test/*.test.js` | **1,101 tests · 1,101 pass · 0 fail · 0 skipped** (includes the 16 new tests) |
| `npm test` (full workspace) | **3,103 tests · 3,054 pass · 0 fail · 49 skipped · exit 0** (all 49 skips pre-existing in untouched packages: shall-execute 1, shall-plugins 1, local-runtime 47; no new test skipped) |
| `npm run secret-scan` | **passed — 1,494 tracked text files, 0 findings** (current tree only, after commit) |

**Side-effect cleanup:** the existing `v64-app-bundle-updater` test rewrote
`reports/evidence/v64-app-bundle-updater-2026-12-22.json` with new timestamps
during the full run. It was restored with `git checkout --` afterwards; the final
worktree diff is exactly the three new files in §1.

**Pinned determinism fixture** (general-only plan; `predeclaredAt =
2026-12-23T10:00:00.000Z`, build at 10:05, evidence at 10:10, attest at 10:12,
evaluated at 10:20; buildHash `sha256:aaaa…aaaa`, all ten areas passed and
independently attested):
plan digest `sha256:6c5cf317afe32b71168a7e08c9b52512909f66e9d7c39b11a482c08eccaecd70`
→ report digest `sha256:efc0e173ee2c299794251d84ba7311ce8e3a5493f96649d208eb9d9f134549a7`
with `verdict:GO`, `status:verified`, 0 blockers, 0 pending, 10/10 areas verified.
Any changed record, timestamp or injected clock value changes the digest (tested).

The 16 tests cover, in order:

1. plan seals the fixed ten-area matrix, scope kinds, explicit limitations, deterministic
   digest, injected clock, rejects Kiorly-named scopes and tamper on the plan;
2. GO only with all ten areas independently attested, fresh, exact-candidate evidence
   and zero blockers; dropping one evidence record blocks; dropping one attestation
   leaves the review pending (NO-GO);
3. per-scope verdicts: limited sandbox = LIMITED, general = GO, capability = GO,
   strictest scope verdict surfaced, Kiorly always NO-GO/no access; limited without
   limitations rejected; explicit limited flag governs LIMITED;
4. missing reviewer, self-review (whitespace/case normalized), `independent:false`
   and `cleanContext:false` all stay pending and NO-GO; missing signature/reviewer
   fails closed as invalid input;
5. stray invalid attestation does not invalidate an otherwise valid independent review
   (recorded in attestationRejections);
6. attestation must reference mapped passing evidence, bind the exact candidate, be
   attested after that evidence, approve (not reject), and reference real evidence ids;
7. failed / skipped / inconsistent / wrongly-bound / self-contradictory-check evidence
   all block GO;
8. stale, pre-build and future evidence block; plan `maxAgeMs` is enforced; stale
   attestation stays pending;
9. open critical or high defect blocks; medium/low or closed defects are reported only;
10. prior critical/high findings require independent recheck + regression-protection
    evidence; unresolved/missing/self/binding-mismatch recheck blocks; satisfied recheck
    allows GO; medium findings are not required;
11. stricter prior gates: prior NO-GO blocks and cannot be lifted; prior LIMITED caps
    GO; prior GO does not raise; scope-targeted gates only cap that scope;
12. synthetic success never authorizes real Kiorly access; Kiorly-named scope/capability/
    gate targets are rejected;
13. report digest detects tampering (verdict, candidate hash, Kiorly flag, digest) and
    plan digest detects plan tampering;
14. determinism, order independence, deep-frozen input tolerance, time-sensitive
    digest, duplicate/unknown-scope/malformed-record/clock failures;
15. purity scan (only `node:crypto` import, no forbidden filesystem/network/process/
    wall-clock/random APIs, capability flags);
16. injected clock call counting (one call for predeclare, one for evaluate).

---

## 4. Honest limits — what this does NOT prove

- **Pure core only; not verification.** This module plans and evaluates records. It
  does not inspect the installed candidate, compute its artifact hash, run any
  check, perform a review, sign or verify a signature, or reach any external
  service. All candidate facts, evidence, attestations, defects, findings, gates
  and timestamps are caller-supplied/injected data. It is not wired and not merged.
- **Trust boundary.** A caller able to fabricate a complete consistent record set
  can produce a passing report. `signature` is only a required non-empty opaque
  string; there is no cryptographic signature verification, key ceremony, reviewer
  authentication, vendor accreditation or conflict-of-interest proof. `independent`
  and `cleanContext` are asserted booleans (must be true), and reviewer identity
  is only a normalized string distinct from candidate implementerIds. The unkeyed
  SHA-256 digest is tamper-evidence, not an authenticity proof.
- **No artifact authenticity.** `buildHash` must be a `sha256:<64 hex>` digest but
  this core never computes it from a package or proves that the running artifact
  matches it. Binding a candidate to the real installed build is R01/R07 work
  outside this core.
- **No real elapsed time.** Staleness uses `policy.maxAgeMs` against injected
  timestamps; it measures no real elapsed window, response time, cost, memory or
  battery, and does not satisfy R06.
- **Not enforcement.** Dossier reports are deep-frozen return values with no
  persistence, snapshot/restore, append-only log, approval workflow or UI. Any
  consumer that uses a report must apply its verdict; this module does not gate
  a real release path or modify `evidenceGate`/`qualificationRunner`.
- **Prior gates and findings are data.** They are not read from external trackers;
  the core cannot know about a stricter gate or unresolved finding that a caller
  omitted. It also cannot decide whether a declared limited scope's `limitations`
  are complete or whether a sandbox scope is a legitimate sandbox.
- **Kiorly boundary is structural, not an access system.** The report always says
  NO-GO / no real access and Kiorly cannot be declared as a scope; the module has
  no ability to grant, check or revoke access and never touches Kiorly.
- **Status.** R07 and R08 remain deferred/pending at candidate scope. This is
  BUILT · FIXTURE_TESTED pure-core work only. It does not satisfy R01/R02/R05/R06,
  does not replace independent verification, and does not make any GO claim for
  the product or Kiorly. A fixture report that says GO is a test of the evaluator,
  not evidence about the project.

## 5. Next safe steps (outside this scope)

- Wire evidence from the P0-08 evidence gate, release provenance and R05 fault
  lab into a real candidate dossier and supply actual reviewer attestations and
  prior-finding rechecks for an exact, installed artifact; that needs separate
  scope, ownership and real independent resources.
- Add a separately scoped signature-verification adapter (never fake a signature)
  and an append-only evidence store; this core deliberately stays pure.
- Re-run the affected suites on the exact integrated candidate before any GO;
  keep R01/R02/R05/R06/R07/R08 status pending until real independent evidence
  exists. Any future Kiorly step requires a separate explicit owner decision.
