# V10 QA-01 / SW-357-F2 — verificationDossier wiring (third slice)

> **Status:** BUILT · TARGETED_TESTS_PASS (keychain-free) · **SW-357-F2 remains PARTIAL — three of five pure cores are wired from real persisted inputs; permissionRehearsal and faultLab remain not wired.**
>
> **Task:** `QA01-DOSSIER-WIRING` · **Branch:** `swarm/v10-qa01-dossier-wiring` · **Base:** `1f11c96e`
> **Worktree:** `.worktrees/worker-645-qualification-dossier`
> **Date:** 2026-12-24 (Asia/Dubai)

## 1. What this slice changes

The first two slices wired `lifecycleEvidenceAdapter -> evidenceGate` and
`ownerReadinessReport` and exposed the owner-only, read-only
`GET /api/v1/v7/qualification/evidence`. This slice wires the third pure core,
`verificationDossier`, from ONE strictly validated persisted dossier input
bundle and folds it into the same response, aggregation, provenance, gaps and
limitations.

Files changed (only these four):

| File | Change |
|---|---|
| `apps/local-runtime/src/v7QualificationWiring.js` | New strict persisted dossier input contract + `digestV7QualificationDossierInput`; `evaluateVerificationDossierWired()`; compact sanitized report summary; `verificationDossier` response section and `cores[verificationDossier]`; overall pass now requires all three wired cores; other two core descriptors unchanged; updated limitations/gaps/provenance/statusReasons/notes. |
| `apps/local-runtime/test/v10-qa01-qualification-evidence-wiring.test.js` | Updated only the assertions this change moves (absent-dossier statusReasons, provenance object, static wiring markers) and added the W630 real-`createApp` seeded-dossier route test (owner/non-owner/signed-out, spoofing, read-only, direct-reader equality). |
| `apps/local-runtime/test/v10-qa01-verification-dossier-wiring.test.js` | New focused suite: absent row, valid sealed GO bundle on a real temp-file DB, LIMITED, pending NO-GO, blocked NO-GO, corrupt/missing-digest/mismatch/invalid-plan/evaluate-throw cases, canonical digest, sanitization, read-only/determinism. |
| `docs/implementation/workstreams/v10-qa01-verification-dossier-wiring.md` | This handoff. |

Unchanged: `app.js` and `v3-client.js` (zero diff — the existing route already
calls the zero-argument reader), route path/method (`GET
/api/v1/v7/qualification/evidence`), response schema/version, owner-only auth
contract, no-request-inputs rule, the 50-run lifecycle bound, and the other
four core descriptors' shapes (except the dossier descriptor that this slice
wires).

No new write route, UI, scheduler, seeding, network, real account/device or
credential code was added.

## 2. Persisted input contract (the ONLY dossier input)

- **Store:** `workforce_settings` row with key **`v7.qualification.dossier.v1`**
  (`V7_QUALIFICATION_DOSSIER_STATE_KEY`). This is NOT the qualification
  runtime state key (`v7.qualification.state.v1`), which is untouched.
- **Schema:** **`shall.v7QualificationDossierInput.v1`**, version `1`
  (`V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA` / `..._VERSION`).
- **Strict top-level key set** (`V7_QUALIFICATION_DOSSIER_INPUT_KEYS`):
  `schema`, `version`, `plan`, `candidate`, `evidence`, `attestations`,
  `defects`, `priorFindings`, `priorGates`, `digest`.
  Unknown keys, missing required keys, wrong `schema`/`version`, wrong field
  types (`plan`/`candidate` objects; the five records arrays) → blocked
  `input_schema`.
- **`plan`** is the sealed plan from the pure
  `predeclareVerificationDossierPlan` (ten required areas, scope matrix,
  policy, digest). `validateVerificationDossierPlan` is run before evaluation;
  a bad plan is blocked `plan_invalid` (with the safe pure error code, e.g.
  `verificationDossier/plan-tampered`).
- **`digest`** is `sha256:<64 lowercase hex>` computed over the pure core's
  **`canonicalJson`** of the bundle **without** its `digest` field. The helper is
  exported as **`digestV7QualificationDossierInput(bundle)`**. canonical JSON
  sorts object keys, so the digest is independent of the JSON text key order.
  Missing/malformed digest → `input_digest`; mismatch → `input_digest_mismatch`.
  The digest is **unkeyed** (no secret/HMAC/signature): it detects internal
  inconsistency and drift, not a local writer who can rewrite the row and
  recompute it. The pure dossier core does not verify signatures either.
- The bundle contains exactly the pure evaluator inputs; nothing is synthesised
  from lifecycle evidence, qualification state, request fields or defaults.
  `evaluateVerificationDossier` is called with `{ plan, candidate, evidence,
  attestations, defects, priorFindings, priorGates }` and `{ now: nowMs }` (the
  injected runtime clock).
- **There is no producer.** No production code seeds this row; no write route,
  scheduler or UI writes it. It must already exist locally. A store without the
  row stays `not_run` for this core, and the response schema is unchanged.

Tests seed only temp/in-memory DBs. The digest helper is pure and writes
nothing.

## 3. Evaluation flow and status mapping

`evaluateVerificationDossierWired(db, nowMs)` in `v7QualificationWiring.js`
reads the single row with `SELECT value_json FROM workforce_settings WHERE key=?`
and never writes.

| Persisted state | wired | status | statusReasons for this core | report |
|---|---|---|---|---|
| no row | false | `not_run` | `['no_verification_dossier_input']` | null |
| bad JSON / non-object / schema/type error | false | `blocked` | `['verification_dossier_unreadable']` | null |
| missing/malformed digest (`input_digest`) or mismatch (`input_digest_mismatch`) | false | `blocked` | `['verification_dossier_unreadable']` | null |
| invalid sealed plan (`plan_invalid`) | false | `blocked` | `['verification_dossier_unreadable']` | null |
| pure evaluator throws (`evaluate_failed`, e.g. candidate built after the injected clock) | false | `blocked` | `['verification_dossier_evaluation_failed']` | null |
| report digest verification fails (`report_unverified`) | false | `blocked` | `['verification_dossier_report_unverified']` | null |
| report.status `verified` AND report.verdict `GO` | true | `pass` | `[]` | compact summary |
| report.status `limited` (verdict `LIMITED`) | true | `blocked` | `['verification_dossier_limited']` | compact summary |
| report.status `pending` (verdict `NO-GO`, e.g. missing independent review) | true | `blocked` | `['verification_dossier_pending']` | compact summary |
| report.status `blocked` (verdict `NO-GO`) | true | `blocked` | `['verification_dossier_no_go']` | compact summary |

- The report is always checked with `verifyVerificationDossierReport(report)`
  before it is reported; only a valid report is summarized.
- `wired: true` means the exact persisted bundle passed schema + plan +
  integrity validation and the pure evaluator actually returned a verified
  report in this response. Corrupt input is `wired: false, report: null`.
- Malformed input is never repaired, reset or rewritten. The `value_json` row
  is byte-identical before/after every read (`workforce_settings` snapshot
  equality in tests).
- `statusReasons` are safe fixed codes. `corruptionReason` is one of:
  `state_unreadable`, `input_parse`, `input_schema`, `input_digest`,
  `input_digest_mismatch`, `plan_invalid`, `evaluate_failed`, `report_unverified`.
  `evaluationErrorCode` optionally carries a whitelisted pure error code that
  matches `/^verificationDossier\/[a-z0-9-]{1,60}$/`; no error message or raw
  input is echoed.
- `inputIntegrityVerified: true` only after the canonical digest matched;
  `source.inputDigest` carries the well-formed declared digest (null when
  absent/malformed).

### 3.1 Response additions

Top-level `evidence.verificationDossier`:

```
{
  wired, status, statusReasons,
  source: { key, schema, statePresent, inputDigest, inputIntegrityVerified },
  corruptionReason, evaluationErrorCode,
  reportStatus,   // null | 'verified' | 'limited' | 'pending' | 'blocked' (pure report.status)
  verdict,        // null | 'GO' | 'LIMITED' | 'NO-GO'
  report          // null or the compact summary below
}
```

`report` compact summary — safe codes/counts/digests/verdicts only:

- `schema`, `version`, `planDigest`, `digest`, `reportVerified`,
  `evaluatedAt`, `status`, `verdict`, `kiorlyAccessAuthorized` (always false),
  `blockerCount`, `blockerCodes` (unique sorted pure blocker codes),
  `pendingCount`, `pendingCodes` (unique sorted pure pending codes),
- `counts`: `scopes`, `scopesByStatus {pending,blocked,limited,verified}`,
  `scopesByVerdict {NO-GO,LIMITED,GO}`, `areasRequired`, `areasVerified`,
  `areasPending`, `areasBlocked`, `evidenceRecords`, `acceptedEvidenceRecords`,
  `attestations`, `acceptedAttestations`, `rejectedAttestations`, `blockers`,
  `pending`, `defects`, `openDefects`, `blockingDefects`, `priorFindings`,
  `requiredPriorFindings`, `satisfiedPriorFindings`, `blockingPriorFindings`,
  `priorGates`, `appliedPriorGates`.

Never copied: dossier id, candidate ids/build ids/build hash/source revision/
labels/version, scope ids/kinds/capability ids/labels/limitations, evidence ids/
refs/notes/checks, attestation ids/reviewer ids/names/vendor ids/signatures/
assignment refs/notes, defect or finding titles/details, prior-gate reasons,
blocker/pending reason prose, rejection details, the kiorly block or boundary,
or the full report. Tests plant sentinels in every such field and assert none
appears in the serialized response.

`evidence.cores[]` entry (index 1, same order as before):

```
{
  id: 'verificationDossier', wired, status, via: 'evaluateVerificationDossier',
  schema, version,
  sizes: { areas: 10, verdicts: ['NO-GO','LIMITED','GO'] },
  statusReasons, reportStatus, verdict,
  inputDigest, planDigest,
  reportDigest,             // null unless a verified report exists
  blockerCount, pendingCount,
  counts,                   // same safe counts object as report.counts
  corruptionReason, evaluationErrorCode,
  note                      // honest fixed text for wired / blocked / not_run
}
```

The other core descriptors (evidenceGate, ownerReadinessReport,
permissionRehearsal, faultLab) are unchanged; permissionRehearsal and faultLab
remain `wired: false, status: 'not_run'`.

### 3.2 Overall aggregation (now three wired cores)

`aggregateQualificationStatus({ lifecycle, owner, dossier })`:

- `not_run` only when no core was evaluated (no lifecycle runs, no qualification
  plan, no dossier input). Its `statusReasons` now also include
  `no_verification_dossier_input`.
- `pass` **only when all three wired cores were evaluated and all three are
  `pass`**: lifecycle evidenceGate pass, ownerReadinessReport GO, and
  verificationDossier report status `verified` + verdict `GO`.
- Anything else with at least one evaluated core is `blocked`, with the sorted
  union of all core statusReasons (and `wired_cores_incomplete` only if none).
- Consequence: a valid sealed dossier GO alone is **not** an overall pass; the
  response stays `blocked` with `['no_lifecycle_runs', 'no_qualification_plans']`
  until the lifecycle gate and owner readiness also evaluate and pass. There
  are still no real persisted inputs that make all three pass today.
- New statusReasons emitted by the dossier core: `no_verification_dossier_input`,
  `verification_dossier_unreadable`, `verification_dossier_evaluation_failed`,
  `verification_dossier_report_unverified`, `verification_dossier_limited`,
  `verification_dossier_pending`, `verification_dossier_no_go`.

### 3.3 Provenance / limitations / gaps / counts

- Provenance gains `verificationDossierStateKey: 'v7.qualification.dossier.v1'`,
  `verificationDossierStateSchema: 'shall.v7QualificationDossierInput.v1'`,
  `verificationDossierDigest: 'sha256_canonical_json_without_digest'`; `source`
  becomes `'persisted_v7_lifecycle_runs_qualification_state_and_dossier_input'`.
  Existing keys unchanged.
- The fixed limitations now say **all three wired cores** are required for
  `pass`, name verificationDossier's persisted bundle, state the absent/no
  producer/unkeyed-digest boundary, and remove the old "verificationDossier
  unwired" wording. Two limitation lines were extended for the dossier input
  and one was added.
- `gaps[0]` now describes the dossier wiring instead of "pure core only (not
  wired)". `gaps.length` stays 5. permissionRehearsal/faultLab gap lines are
  unchanged (still not wired).
- `summary` (lifecycle counts) is unchanged. Core `sizes` are unchanged; no
  count is invented.

## 4. What is STILL not wired / NOT claimed

| Item | Status |
|---|---|
| `verificationDossier` | wired (this slice) only when its verified persisted bundle exists at `v7.qualification.dossier.v1`; absent → `not_run` |
| `permissionRehearsal` | **not wired** — 68 scenarios need live scoped authorization evidence + negative controls |
| `faultLab` | **not wired** — 9 scenarios / 31 critical criteria / 9 invariants need injected fault runs |
| Dossier input producer | **none** — no write route, UI, scheduler or CLI seeds the bundle; tests seed temp DBs only |
| v3-client dedicated dossier UI | **none** — the renderer is data-driven over `cores[]` (so it will paint the dossier `wired`/`status`/`note` and passes payload validation), but its intro copy still names only lifecycle runs + qualification state and there is no dossier summary panel; `v3-client.js` untouched |
| `SW-357-F2` | still **PARTIAL — 3 of 5 pure cores wired** |
| Ledger / CP / README / R01 / earlier slice docs | **not edited** here (per scope); they may still say 2 of 5 wired — lead/integrator follow-up |
| Acceptance | **no** QA-01, R02, C4, R04, R05 or R07 acceptance; **0 real qualification days**; **no GO**; nothing here is a release qualification |

The R01 real-source-manifest evidence was deliberately not refreshed (out of
scope, not edited). Its source hashes must be refreshed by the integrator
after this branch is committed/merged; until then the R01 current-tree
re-hash test will report stale source facts.

Residual trust boundary: `workforce_settings` is local and user-writable, so
the unkeyed SHA-256 digest (like the existing lifecycle/qualification seals)
detects internal inconsistency but not a local writer who rewrites the row and
recomputes the digest. The pure dossier core's capability flags still say it
does not verify signatures, performs no reviews and grants no Kiorly access.
Kiorly remains never authorized (`kiorlyAccessAuthorized: false`).

## 5. Verification (keychain-free; full `npm test` NOT run)

Run from `apps/local-runtime` unless a path says otherwise:

```
node --test test/v10-qa01-qualification-evidence-wiring.test.js
node --test test/v10-qa01-verification-dossier-wiring.test.js
node --test ../../packages/shall-product/test/verificationDossier.test.js
node --test test/v7-p012-qualification-runtime.test.js test/v7-p012-qualification-fixes.test.js test/v7-p012-qualification-runtime-independent.test.js test/v7-p012-qualification-ui.test.js
node --test test/v10-high-findings-ledger.test.js test/v10-high-findings-ledger-validation.test.js
```

| Suite | Result |
|---|---|
| `test/v10-qa01-qualification-evidence-wiring.test.js` | **14 tests · 14 pass · 0 fail** (13 previous incl. updated pins + new W630 real-app dossier test) |
| `test/v10-qa01-verification-dossier-wiring.test.js` (new) | **7 tests · 7 pass · 0 fail** |
| `packages/shall-product/test/verificationDossier.test.js` | **16 tests · 16 pass · 0 fail** |
| qualification runtime/fixes/independent/UI suites | **37 tests · 37 pass · 0 fail** (9 + 5 + 17 + 6) |
| high-findings ledger + ledger validation | **17 tests · 17 pass · 0 fail** (7 + 10) |

Key W630 coverage:

- **Absent row** (real reader, empty store): `verificationDossier` `wired:false`,
  `status:'not_run'`, `statusReasons:['no_verification_dossier_input']`,
  `report:null`; overall stays `not_run` with the three honest reasons; no row
  is inserted; repeated reads are byte-identical.
- **Valid sealed synthetic GO bundle on a real temp-file DB**: the persisted
  bundle was built with the pure `predeclareVerificationDossierPlan` + evidence
  and independent attestations for all 10 areas; reader reports
  `wired:true`, `status:'pass'`, `reportStatus:'verified'`, `verdict:'GO'`,
  `report.digest === pureReport.digest`, `report.reportVerified:true`,
  `inputIntegrityVerified:true`; counts (1 scope, 10/10 areas verified, 10
  accepted attestations, 0 blockers/pending) match the pure report; overall
  `blocked` with `['no_lifecycle_runs','no_qualification_plans']` because the
  other wired cores are not_run; sanitized of all planted sentinels.
- **LIMITED**: wired true but `status:'blocked'`, reportStatus `limited`,
  verdict `LIMITED`, reason `verification_dossier_limited`; never `pass`.
- **pending NO-GO** (one attestation removed): wired true, `reportStatus:'pending'`,
  `verdict:'NO-GO'`, blockerCount 0, pendingCode includes
  `independent_review_missing`; wiring `blocked` with
  `verification_dossier_pending`.
- **blocked NO-GO** (open critical defect with sentinel title): wired true,
  `reportStatus:'blocked'`, `verdict:'NO-GO'`, blockerCodes includes
  `critical_defect_open`, blockingDefects 1; title never echoed.
- **Corrupt/malformed cases** (each: wired false, blocked, report null, safe
  corruptionReason, row byte-identical, deterministic, no raw echo): invalid
  JSON (`input_parse`), non-object JSON/schema drift/wrong version/extra field
  (`input_schema`), missing or malformed digest (`input_digest`), digest
  mismatch (`input_digest_mismatch`), invalid sealed plan with recomputed bundle
  digest (`plan_invalid`, safe pure error code), evaluate throw via clock before
  candidate build (`evaluate_failed`, safe error code), no report leaked.
- **Real `createApp` route** (temp runtime with a seeded bundle): signed-out
  401, signed-in non-owner 403 with no evidence, verified owner 200 with
  `verificationDossier` wired true/pass GO (overall still blocked), core wired;
  query/header spoof cannot change the evidence or add dossier input; direct
  reader equals the response evidence; `workforce_settings` snapshot is
  identical after reads and after an owner POST (405).
- **Canonical digest**: matches an independent
  `sha256(canonicalJson(bundle without digest))` recomputation; order-independent
  top-level JSON key order still validates; changed content changes the digest;
  non-object input throws.
- **Static**: wiring module still has no write SQL / fetch / child_process /
  node:fs / `c.req.query|header|json|param`; `readEvidence()` stays zero-arg;
  now asserts `evaluateVerificationDossier(`, `validateVerificationDossierPlan(`,
  `verifyVerificationDossierReport(`, `canonicalJson(`, `createHash(` and the
  state key are present; permissionRehearsal/faultLab evaluators stay absent.

Existing-test edits (strictly caused by this slice): absent-dossier expected
statusReasons gained `no_verification_dossier_input` (sorted); the full
provenance `deepEqual` object gained the three dossier keys and the new `source`
string; the empty-store reader test now also asserts the
`verificationDossier` object; the static wiring markers for
`evaluateVerificationDossier`/`verifyVerificationDossierReport` flipped from
false to true. No existing assertion was weakened.

## 6. Secret scan

Repo-root `node scripts/secret-scan.mjs`:
`secret scan passed: 2296 tracked text files, 0 findings (current tree only)`.
