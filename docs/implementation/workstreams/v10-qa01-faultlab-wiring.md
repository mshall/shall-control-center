# V10 QA-01 / SW-357-F2 — W652: fifth pure core faultLab wired; qualification-evidence UI copy updated

> **Status:** **FIXED_LOCALLY · FIXTURE_TESTED** — 5/5 pure qualification cores are now wired into the owner-only, read-only qualification evidence route: evidenceGate, ownerReadinessReport, verificationDossier, permissionRehearsal and faultLab. **166 targeted keychain-free tests: 165 pass, 0 fail, 1 opt-in live test skipped** (including ledger 7+10 and CI governance 7). **Local commit only** — no push / PR / merge / remote / Kiorly. **No QA-01 / R02 / C4 / R04 / R05 / R07 acceptance; 0 real qualification days; no GO; not a release qualification.**
> **Task:** `QA01-FAULTLAB-WIRING` (w652) · **Branch:** `swarm/v10-qa01-faultlab-wiring` · **Base:** `72a6e2d67b5372d29a56319c9ed86ac3a304a743` · **Worktree:** `.worktrees/worker-652-faultlab-wiring` · **As of:** 2026-12-24 (Asia/Dubai) · Node v24.15.0 · macOS
> **Scope:** wire the fifth pure core, faultLab, into the existing read-only owner qualification reader/route and update the v3-client qualification-evidence UI copy/current pins. No ledger row, CP, README, R01 manifest, Help source/content, app.js route, wiring producer or write path change. The pure `faultLab.js` core is not changed.

---

## 1. What changed

`apps/local-runtime/src/v7QualificationWiring.js` now reads one more
`workforce_settings` row, read-only (`SELECT value_json ... WHERE key = ?`):

| Item | Value |
|---|---|
| State key | `v7.qualification.faultLab.v1` |
| Input schema | `shall.v7QualificationFaultLabInput.v1` (version `1`) |
| Exact top-level keys (all required) | `schema`, `version`, `plan`, `observations`, `negativeControls`, `digest` |
| Pure input passed on | only `plan`, `observations`, `negativeControls` — the exact three fields `evaluateFaultLabRun` accepts |
| Bundle digest | unkeyed `sha256:` over canonical JSON with the `digest` field removed — order-independent, strict 64-hex |
| Plan | required object; must pass `validateFaultLabPlan` (sealed catalog equality and plan digest; tamper → `plan_invalid` + safe pure error code) |
| Evaluation | `evaluateFaultLabRun(pureInput, { now: nowMs })` with the injected runtime clock. No fault is injected, no scenario is run, no observation is recorded and no negative control is executed by this route. |

Input handling follows the w645/w647/w649 pattern:

- the existing **bounded duplicate-member scanner** (`scanV7QualificationDossierInputJson`) is reused before `JSON.parse`; raw duplicate object member names at any depth (including escaped spellings) → `input_duplicate_member`, never last-wins;
- strict schema/type checks → `input_schema`; malformed JSON / missing digest / digest mismatch have their own fixed safe reasons (`input_parse`, `input_digest`, `input_digest_mismatch`);
- plan validation failure → `plan_invalid`; evaluation throw → `evaluate_failed` (only a whitelisted `faultLab/<slug>` error code); report integrity failure → `report_unverified`;
- every corrupt case is `wired:false`, `status:'blocked'`, `report:null`, a fixed `corruptionReason` and a fixed safe `fault_lab_*` status reason; the row is never repaired, rewritten or reset;
- absent row → `wired:false`, `status:'not_run'`, `report:null`, reason `no_fault_lab_input`.

### Report integrity

The pure faultLab API exports `verifyFaultLabReport` and embeds `report.digest`
(`sha256:` over the canonical report without the digest). The wiring:

1. calls `verifyFaultLabReport(report)` and requires its digest to be valid;
2. replays `evaluateFaultLabRun` at the same injected clock and requires the
   canonical JSON of the report and replay to be byte-identical;
3. checks the report schema/version, plan digest, verdict enum, scenario
   statuses, criterion statuses, negative-control statuses, recomputed counts,
   scenario status derivation and verdict (`pass` iff all criteria passed with
   a non-empty evaluation) against the sealed catalog criterion identity
   (scenarioId, criterionId, invariant, critical).

`reportVerified:true` means those local consistency/replay checks passed; it
is not a signature or an authorship proof.

### Full sealed-catalog coverage

A pure `verdict:'pass'` alone is not enough. Coverage is derived only from the
criteria present on the verified report, against the sealed catalog:

- all **9** `FAULT_LAB_SCENARIO_IDS` present exactly once;
- all **31** catalog `(scenarioId, criterionId)` pairs present exactly once
  with the catalog invariant and `critical:true`;
- all **9** distinct `FAULT_LAB_INVARIANT_IDS` covered;
- **31** critical criteria, no missing / unexpected / duplicate scenario,
  criterion or invariant.

The reported coverage fields are:
`coverageComplete`, `catalogScenarios` (9), `catalogInvariants` (9),
`catalogCriteria` (31), `catalogCriticalCriteria` (31), `scenarioCount`,
`criterionCount`, `invariantCount`, `criticalCriteriaCount`,
`missingCatalogScenarioCount`, `missingCatalogCriterionCount`,
`missingCatalogInvariantCount`, `unexpectedScenarioCount`,
`duplicateScenarioCount`, `unexpectedCriterionCount`,
`duplicateCriterionCount`. `sizes.scenarios` stays the catalog size (9), not
the evaluated scope.

A valid sealed subset plan is still evaluated and reported honestly
(`wired:true`, its own verdict and counts), but its core status is `blocked`
with `fault_lab_incomplete_coverage` and the overall status can never pass.

### Honest result mapping

| Pure result | Wired | Wrapper status | statusReasons |
|---|---|---|---|
| `verdict:'pass'`, full coverage | `true` | `pass` | `[]` |
| `verdict:'fail'`, full coverage | `true` | `blocked` | `fault_lab_failed` |
| `verdict:'pass'`, partial coverage | `true` | `blocked` | `fault_lab_incomplete_coverage` |
| `verdict:'fail'`, partial coverage | `true` | `blocked` | `fault_lab_failed`, `fault_lab_incomplete_coverage` |

Wired is true only when the persisted bundle was actually evaluated and the
report passed the integrity checks.

### Response integration

- **`evidence.faultLab`** — `{wired,status,statusReasons,source,corruptionReason,evaluationErrorCode,reportStatus,verdict,report}` plus the coverage fields above; `source` has `{key,schema,statePresent,inputDigest,inputIntegrityVerified}`.
- **`evidence.cores[faultLab]`** — wired/status/via (`evaluateFaultLabRun`)/note/sizes (`{scenarios:9,invariants:9,criticalCriteria:31}`) plus statusReasons, reportStatus, verdict, inputDigest, planDigest, reportDigest, safe counts, blockerCount, safe blocker codes, coverage fields, corruptionReason and evaluationErrorCode.
- **Sanitized report summary only** — schema/version, planDigest, digest, reportVerified, predeclaredAt, evaluatedAt, verdict, coverage fields, 16 safe counts, blockerCount, safe blocker codes, retestPathCount, safe retest codes. No scenario title, fault description, injected fault detail, criterion expectation, evidence ref, fixture id, notes, planId or other free text is copied into the response.
- **Overall gating** — `pass` now requires all five wired cores to be evaluated and `pass` (`evidenceGate`, `ownerReadinessReport`, `verificationDossier`, `permissionRehearsal`, `faultLab`) and requires full sealed-catalog coverage for permissionRehearsal (68 scenarios) and faultLab (9 scenarios / 9 invariants / 31 critical criteria). `faultLab` coverage false or inconsistent blocks with `fault_lab_incomplete_coverage`. `aggregateQualificationStatus` remains exported as a pure helper so this gate is pinned directly in tests.
- **Limitations / gaps / provenance** — fixed limitations and gaps now name all five wired cores and say no pure core is left unwired, describe the faultLab schema/duplicate/digest/no-injection/coverage/unkeyed limits, and provenance adds `faultLabStateKey`, `faultLabStateSchema`, `faultLabDigest`, `faultLabCoverage`, `faultLabCatalogScenarios`, `faultLabCatalogInvariants`, `faultLabCatalogCriteria`, `faultLabCatalogCriticalCriteria` and `faultLabSizeSemantics` plus the new source identifier.
- **Unchanged contract** — owner-only auth, GET-only, zero-argument reader, no request-supplied input, SELECT-only reads and the one existing app.js route registration are untouched. `app.js` is not edited; there is no write route and no UI/CLI/scheduler producer for this persisted bundle.

### v3-client qualification-evidence UI

The QA qualification-evidence block in `apps/local-runtime/src/v3-client.js`
now names all five wired pure cores, including `faultLab over the persisted
v7.qualification.faultLab.v1 bundle` with absent = `not_run / not wired in
that response`, says no pure core is left unwired, and says a pass requires
all five wired cores to be evaluated and pass plus full sealed-catalog
coverage for permissionRehearsal and faultLab. The data-driven pass label
requires all five (`evidenceGate`, `ownerReadinessReport`,
`verificationDossier`, `permissionRehearsal`, `faultLab`) to be `wired:true`
and `status:'pass'`; a `pass` status missing any of the five paints “Not a
qualification pass — response status pass without all five wired cores
evaluated/pass”. The honesty note also states there is no producer route/UI
for the faultLab row yet and that faultLab fail / incomplete coverage is never
a release qualification. Help source/content and the embedded Help data are
unchanged.

## 2. Files changed

| File | Change |
|---|---|
| `apps/local-runtime/src/v7QualificationWiring.js` | **EDIT** — reads persisted `v7.qualification.faultLab.v1`, strict schema/duplicate/digest/plan validation, pure `evaluateFaultLabRun`, report digest/replay/invariant verification, full-catalog coverage fields, sanitized summary, faultLab response/core/provenance/limitations/gaps and five-core aggregate. |
| `apps/local-runtime/test/v10-qa01-faultlab-wiring.test.js` | **NEW** — focused 14-test suite: absent; valid sealed full bundle pass/fail/blocked; partial coverage blocked with safe counts; corrupt/malformed/duplicate/digest/plan/evaluate failures; sanitized sentinels; SELECT-only/read-only; owner-only zero-arg route handler auth; five-core aggregate and coverage gating. |
| `apps/local-runtime/src/v3-client.js` | **EDIT** — five-core copy, faultLab wiring/absence text, coverage requirement, data-driven pass label requires all five. |
| `apps/local-runtime/test/v10-qa01-qualification-evidence-wiring.test.js` | **EDIT** — absent faultLab reason, provenance keys/source, five-core static assertions. |
| `apps/local-runtime/test/v10-qa01-verification-dossier-wiring.test.js` | **EDIT** — absent faultLab reason, provenance source and limitations/gaps wording. |
| `apps/local-runtime/test/v10-qa01-verification-dossier-wiring-independent-audit.test.js` | **EDIT** — invariant checker accepts the faultLab section/core/provenance, five-core aggregate math, absent reason and updated static contract. |
| `apps/local-runtime/test/v10-qa01-permission-rehearsal-wiring.test.js` | **EDIT** — absent reason, provenance/limitations/gaps copy, five-core aggregate pass/coverage gating. |
| `apps/local-runtime/test/v10-qa01-permission-rehearsal-wiring-independent-audit.test.js` | **EDIT** — five-core expected aggregate, faultLab absent reason, provenance/limitations/static contract, W652 current v3 pin and pin-test decoupling. |
| `apps/local-runtime/test/v10-qa01-rehearsal-coverage-fix.test.js` | **EDIT** — gate fixtures include a full-coverage faultLab pass (coverage gate unchanged). |
| `apps/local-runtime/test/v7-p012-qualification-ui.test.js` | **EDIT** — fixtures move to five wired cores/faultLab; new copy; pass label requires all five including faultLab negative control. |
| `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | **EDIT** — current v3-client pin to W652; new `pinRefreshW652` assertions; W649 historical pin decoupled from current. |
| `apps/local-runtime/test/v10-help-new-ui-triggers.test.js` | **EDIT** — current pin to W652; new `pinRefreshW652` assertions; historical pins preserved. |
| `apps/local-runtime/test/v7-help-pwr-v144.test.js` | **EDIT** — current client identity W652 `33241 / 2831781 / 742697b4…`; frozen v1.4.6 identity unchanged. |
| `apps/local-runtime/test/v10-help-pwr-v145-independent.test.js` | **EDIT** — current client constants to W652; frozen v1.4.6 evidence identity unchanged. |
| `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` | **EDIT** — current `pinnedInputs.v3ClientSha256`; new `pinRefreshW652` block; `verdict.pinsRefreshedByW652`. All earlier pin blocks stay frozen. |
| `docs/implementation/workstreams/v10-qa01-faultlab-wiring.md` | **NEW** — this record. |

Not edited: `apps/local-runtime/src/app.js`, `packages/shall-product/src/faultLab.js`,
Help source/contextual content, H08 inventory, ledger rows,
`CURRENT_CHECKPOINT.md`, README, R01 manifest, existing evidence payloads,
earlier historical docs/pin blocks.

## 3. Verification (targeted, keychain-free, from this worktree)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-qa01-faultlab-wiring.test.js apps/local-runtime/test/v10-qa01-qualification-evidence-wiring.test.js apps/local-runtime/test/v10-qa01-verification-dossier-wiring.test.js apps/local-runtime/test/v10-qa01-verification-dossier-wiring-independent-audit.test.js apps/local-runtime/test/v10-qa01-permission-rehearsal-wiring.test.js apps/local-runtime/test/v10-qa01-permission-rehearsal-wiring-independent-audit.test.js apps/local-runtime/test/v10-qa01-dossier-o1-fix.test.js apps/local-runtime/test/v10-qa01-rehearsal-coverage-fix.test.js` | **77 tests · 77 pass · 0 fail** |
| `node --test apps/local-runtime/test/v7-p012-qualification-ui.test.js` | **6 tests · 6 pass · 0 fail** |
| `node --test apps/local-runtime/test/v10-help-new-ui-triggers.test.js apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js apps/local-runtime/test/v10-help-pwr-v145-independent.test.js apps/local-runtime/test/v7-help-pwr-v144.test.js` | **42 tests · 41 pass · 0 fail · 1 skipped** (opt-in live Chromium H08 rerun was not run) |
| `node --test packages/shall-product/test/faultLab.test.js` | **17 tests · 17 pass · 0 fail** (pure core unchanged) |
| `node --test apps/local-runtime/test/v10-high-findings-ledger.test.js apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` | **17 tests · 17 pass · 0 fail** (ledger tests 7+10; ledger rows untouched) |
| `node --test apps/local-runtime/test/v10-ci-governance.test.js` | **7 tests · 7 pass · 0 fail** |
| `git diff --check` | clean |

No full `npm test`, no Keychain/SecureStore/credential test, no external
network, no real accounts, no browser, no injected fault run or live test was
executed. Fixtures are synthetic in-memory SQLite and the reader has no
request-input path.

## 4. W652 pin refresh

New current v3-client identity: **33,241 lines · 2,831,781 B ·
`742697b4f5897ef618667e7045fb6567943fd41ca67af296fc906fa674c04a20`**
(was W649: 33,240 / 2,831,267 /
`0654995c52de51cb975fe2998fc9d6cc411dfbc5d72712e84aeb6e9a18dc2c16`).

`pinRefreshW652` records `by: w652-faultlab-wiring`, `task:
QA01-FAULTLAB-WIRING`, branch `swarm/v10-qa01-faultlab-wiring`, worktree
`.worktrees/worker-652-faultlab-wiring`, base
`72a6e2d67b5372d29a56319c9ed86ac3a304a743`, `changedPins:['v3ClientSha256']`,
before/after SHA/bytes/lines. The frozen `pinRefreshW649` block and all earlier
pin blocks are untouched. Unchanged inputs: Help source SHA/version 1.4.6,
H08 inventory SHA, w487 audit evidence/doc, H08 refresh/inventory docs.
`helpContentEdited:false`, `noUiHookChanges:true`,
`h08InventoryUnchanged:true`, review stays `reviewed:false`, 18 critical,
`0/18` independent, coverage RED, `noGoClaimed:true`.

## 5. Remaining limits (not claimed by this work)

| Item | State |
|---|---|
| Core coverage | **5/5 wired** — evidenceGate, ownerReadinessReport, verificationDossier, permissionRehearsal, faultLab. No pure qualification core is left unwired. |
| Fault lab producer | **None** — no write route, UI, scheduler or CLI seeds `v7.qualification.faultLab.v1`; the reader only reads an existing persisted row. A test/fixture must insert it directly. |
| Fault lab meaning | The pure core only evaluates caller-supplied persisted observations and negative-control claims. This route injects no fault, runs no scenario and records no evidence; a pass does not mean a live fault run occurred. |
| Coverage | A subset plan can be evaluated (`wired:true`, own verdict) but its core status is blocked with `fault_lab_incomplete_coverage`; only full 9-scenario / 9-invariant / 31-critical-criteria coverage can pass. |
| Digest trust | Bundle/report digests are **unkeyed** SHA-256 over canonical JSON (a local writer can rewrite and recompute); report integrity uses the pure verifier, deterministic replay and count/verdict invariants, not a signature. |
| Overall `pass` | Still **unreachable** via current persisted wiring: ownerReadinessReport stays NO-GO because build/provenance/tests/help/performance/scope facts are not persisted. The five-core gate is verified directly as a pure helper. |
| Acceptance | **No** QA-01, R02, C4, R04, R05 or R07 acceptance; 0 real qualification days; **no GO**; not a release qualification. |
| R01 / ledger / CP | R01 manifest and ledger rows intentionally untouched; no CP/README edit. The SW-357-F2 ledger row still describes the older historical wiring state; ledger tests 7+10 still pass. |
