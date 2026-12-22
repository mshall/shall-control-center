# V10 R08 / FR-04 — pure deterministic owner readiness report composer

> **Status:** BUILT · FIXTURE_TESTED — pure deterministic composer and tests only. **NOT WIRED · NOT MERGED.**
> **Branch:** `swarm/v10-r08-owner-readiness-report` · **Base:** `7f78224df70b744fde7d7794e8853dc581347fe7` (`7f78224`)
> **Worktree:** `.worktrees/worker-332-owner-report` · **Task:** `SW-332/R08/FR04`
> **Timeline:** built under task `SW-332/R08/FR04` (no per-leaf Timeline id was supplied in the assignment)
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

**Directive anchors read:** `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16 R08
(concise Arabic owner report, English technical identifiers, evidence appendix, only
NO-GO / LIMITED / GO, separate sandbox / general / capability / future restricted Kiorly
verdicts, missing mandatory evidence blocks unqualified GO, never claim zero defects);
the V9–V10 final scope steer **FR-04** (owner report, English technical evidence index,
before/after or capability/verdict tables, evidence, tests with failures/skips, remaining
decisions, actual qualification time, no repeated reports without meaningful changes);
the V7.1 final-report requirement (Arabic owner report with English feature names,
before/after table, previous and current evidence, activation matrix, test totals with
failures and skips, known flaky cases, package provenance, backup/rollback, time actually
observed, remaining owner actions); and the V10 Help/Release steer R08 row
(`docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16 and
`reports/evidence/v10-help-release-incorporation-2026-12-23.json`).

**Pure-core APIs read for shape compatibility:**

| Core | API read | Use in this composer |
|---|---|---|
| `packages/shall-product/src/verificationDossier.js` | `verifyVerificationDossierReport`, `VERIFICATION_DOSSIER_REPORT_SCHEMA`, scope verdicts / limitations / Kiorly boundary | A supplied dossier report is digest-checked; its per-scope verdicts become rows; a digest-invalid dossier is shown NO-GO / pending and blocks GO |
| `packages/shall-product/src/sourceToBuildManifest.js` | `SOURCE_TO_BUILD_MANIFEST_SCHEMA`, `digestSourceToBuildManifest`, candidate/repo/artifacts/signing/releaseGate fields | A supplied manifest is digest-checked; exact candidate, commit, artifacts and signing become the build table; a tampered digest or blocked gate blocks GO |
| `packages/shall-product/src/releaseProvenance.js` | `evaluateReleaseProvenance` report fields: `status`, `exactCandidateMatch`, `testReceiptVerified`, `remedies` | Consumes the structured provenance summary; `Verified` only can allow GO; `Limited` keeps LIMITED; anything else blocks GO |
| `packages/shall-product/src/helpCenter.js` | `checkHelpCoverage` report (`ok`, `summary.screens/actions/failures`) and `benchmarkHelp` report (`total`, `top1Rate`, `top3Rate`, `critical.allTop1Hit`, `reviewed`, `latency.p95Ms`) | Emits the help coverage/search table; coverage failures or H07 misses block GO, a provisional/unreviewed benchmark is a LIMITED boundary |
| `packages/shall-product/src/performanceEvidence.js` | `evaluatePerformanceEvidence` report fields: `verdict`, `contextsUsed`, `counts.gates`, `criticalGateFailed`, `releaseBlocked` (read via `git show` from sibling branch `swarm/v10-r06-performance-evidence` at `eac72f5`; that branch is not merged into this base and is not imported) | Emits the performance verdict row; only `pass` with no release block can allow GO |

No Kiorly account, credential, patient data, private project or external service was
accessed. No runtime, route, UI, persistence, packaging or release action was added.
**No real qualification day was measured or claimed.** All fixtures are synthetic.

---

## 1. Scope — three NEW files, nothing else

| File | Change |
|---|---|
| `packages/shall-product/src/ownerReadinessReport.js` | **NEW** — pure deterministic report composer (imports `node:crypto` plus the two pure in-repo readers above). |
| `packages/shall-product/test/ownerReadinessReport.test.js` | **NEW** — 24 focused `node:test` tests. |
| `docs/implementation/workstreams/v10-r08-owner-readiness-report.md` | **NEW** — this handoff. |

**No existing file was modified.** No `index.js` re-export, no `app.js` / `v3-client.js`,
no route, UI, migration, scheduler, provider, policy, signing, storage or test changed.
No dependency or lockfile change. No merge, rebase, push or edit outside this worktree.

Import directly today:

```js
import {
  composeOwnerReadinessReport,
  composeOwnerReadinessMarkdown,
  digestOwnerReadinessReport,
  verifyOwnerReadinessReport,
  OWNER_READINESS_REPORT_SCHEMA,
  OWNER_READINESS_VERDICTS,
  OWNER_READINESS_CAPABILITIES,
} from '@shall/shall-product/src/ownerReadinessReport.js';
```

---

## 2. API

| Export | Purpose |
|---|---|
| `composeOwnerReadinessReport(input, options?)` | Deep-frozen report object containing the Markdown, structured sections, evidence index, issues, missing inputs and `digest`. `options.now` is an optional injected timestamp; ambient time is never read. |
| `composeOwnerReadinessMarkdown(input, options?)` | Convenience returning only `report.markdown`. |
| `digestOwnerReadinessReport(report)` | `sha256:` over canonical JSON of the whole report except `digest` (Markdown included). |
| `verifyOwnerReadinessReport(report)` | Recomputes the digest and checks non-negotiable invariants (allowed verdicts, one NO-GO Kiorly boundary row, `kiorly.realAccessAuthorized === false`, overall/verdict consistency). Never throws for a malformed report; returns `{ valid, digest, expectedDigest, reason }`. |
| `canonicalJson(value)` | Deterministic JSON with UTF-16 code-unit-sorted object keys. |
| `redactOwnerReportText(value)` | Redacts secret-looking values and absolute machine paths in caller text. |
| `OwnerReadinessReportError` | Typed `code` for invalid input/options (`ownerReadinessReport/invalid-input`, `ownerReadinessReport/invalid-options`, `ownerReadinessReport/invalid-report`). |
| `OWNER_READINESS_REPORT_SCHEMA` / `_VERSION` | `shall.ownerReadinessReport.v1` / `1`. |
| `OWNER_READINESS_VERDICTS` | Exactly `['NO-GO', 'LIMITED', 'GO']`. |
| `OWNER_READINESS_SCOPE_KINDS` | `['sandbox', 'general', 'capability']`. |
| `OWNER_READINESS_KIORLY_SCOPE_ID` | `future-restricted-kiorly-review` (reserved; always NO-GO). |
| `OWNER_READINESS_DEFAULT_QUALIFICATION_DAYS` | `14`. |
| `OWNER_READINESS_UNKNOWN` | `pending / unknown`. |
| `OWNER_READINESS_CAPABILITIES` | Honest capability flags: no filesystem, network, processes, wall clock, randomness, signatures, runtime wiring, persistence or Kiorly access. |
| `OWNER_READINESS_REPORT_LIMITS` | Fixed report-limits lines included in every report. |

### 2.1 Structured input

Every field is optional in the sense that omission is handled honestly; mandatory
report inputs that are absent make the verdict NO-GO and appear as `pending / unknown`.

| Input field | Shape |
|---|---|
| `reportId?`, `asOf?` | Report identifier and caller-supplied timestamp. If `asOf` is absent an injected `options.now` is used; otherwise the report shows `pending / unknown`. |
| `verdicts` / `scopeVerdicts` / `scopes` | Array of `{ scopeId, kind, capabilityId?, label?, verdict, status?, limitations?, blockers? }`, or `{ sandbox, general, capabilities }` map. `verdict` is only `NO-GO`, `LIMITED` or `GO`. |
| `dossier` | A `verificationDossier` report: digest-checked; `scopes[].verdict` used; a digest-invalid report is shown NO-GO / pending. |
| `build` | `{ candidateId, buildId, sourceRevision, builtAt?, artifactName, artifactSha256, signing }` or `{ candidate, repo, artifacts, signing, releaseGate }`. |
| `manifest` | A `sourceToBuildManifest.v1` manifest: schema and digest verified, candidate/repo/artifacts/signing/releaseGate extracted. |
| `provenance` | `releaseProvenance` summary: `{ status, exactCandidateMatch?, testReceiptVerified?, verified?, remedies? }`. |
| `tests` | `{ total?, passed, failed, skipped, mandatorySkipped? }` (aliases `pass` / `fail` / `skip` also accepted). All numbers must be non-negative integers; `total` must equal their sum when supplied. |
| `defects` | Array of `{ defectId?, severity, status, title? }` (`severity`: critical/high/medium/low; status: open/closed aliases) **or** a summary `{ open: {critical,high,medium,low}, closed?: {…} }`. |
| `help` | `{ coverage, search }` using the `checkHelpCoverage` and `benchmarkHelp` report shapes (top-level `helpCoverage` / `helpSearch` also accepted). |
| `performance` | A `performanceEvidence` evaluation summary: `verdict` (pass/fail/incomplete/unverified), `contextsUsed`, `counts.gates`, `releaseBlocked`, `criticalGateFailed`. |
| `elapsedQualificationDays` | Number of caller-supplied elapsed days (or `{ days, requiredDays }`, or a raw `qualificationRunner`-style `elapsed` with `wallMs` / `requiredMs`). `requiredQualificationDays` defaults to **14**. |
| `evidencePaths` | Array of repo-relative POSIX path strings or `{ path, label? }`. Absolute, `..`, URL, drive-letter, backslash, whitespace/unsafe, secret-looking paths are withheld. |
| `nextDecisions`, `safeActions`, `prohibitedActions`, `rollback`, `ownerActions` | String arrays (or ordered objects with a text field; `rollback` may be a string or `{ steps }`). Order is preserved and exact duplicates are removed. |
| `beforeAfter?` | Array of `{ capability, before, after, verdict? }` for the optional before/after table. |
| `limitations?` | Additional caller boundaries (strings); any limitation caps an otherwise GO at LIMITED. |
| `mandatoryRequirements` / `mandatory` / `requirements` | Array of `{ id, status?, verdict?, passed?, satisfied?, mandatory? }`; `missingMandatory` adds unmet ids directly. Any unmet mandatory requirement blocks GO. |

`verdicts` examples:

```js
verdicts: [
  { scopeId: 'sandbox', kind: 'sandbox', verdict: 'GO' },
  { scopeId: 'general', kind: 'general', verdict: 'LIMITED', limitations: ['No packaged Windows runtime smoke.'] },
  { scopeId: 'capability:help', kind: 'capability', capabilityId: 'help', verdict: 'GO' },
]
```

### 2.2 Returned report object (main fields)

`schema`, `version`, `reportId`, `asOf`, `verdict`, `status`, `overall { verdict, status,
blockers, missing, limitations }`, `verdicts` (scope rows **plus** the reserved Kiorly
row), `scopeVerdicts`, `sandboxVerdict`, `generalVerdict`, `capabilityVerdicts`,
`kiorly { verdict:'NO-GO', realAccessAuthorized:false, accessAuthorized:false,
syntheticRehearsalOnly:true, syntheticSuccessGrantsAccess:false, reason }`, `build`,
`provenance`, `tests`, `defects`, `help`, `performance`, `qualification`, `evidenceIndex`,
`withheldEvidencePaths`, `beforeAfter`, `nextDecisions`, `safeActions`,
`prohibitedActions`, `rollback`, `ownerActions`, `limitations`, `missing`, `mandatory`,
`issues` (`{ code, message, severity }`), `blockers` (codes), `reportLimits`, `markdown`,
`digest`.

---

## 3. What the composer guarantees

### 3.1 Only NO-GO / LIMITED / GO

* Verdict values in `verdict` / `overall.verdict` / every verdict row are only
  `NO-GO`, `LIMITED`, `GO`; invalid input verdicts are never echoed and become
  NO-GO / pending with a blocker.
* The overall verdict is the **worst** supplied scope verdict, further capped by gates.
  A sandbox success never raises general.
* `sandbox` and `general` verdict rows are required for an unqualified GO; a missing
  one is a NO-GO / pending row and a missing input blocker. Every supplied capability is
  a separate row; any capability verdict caps the overall too.
* A `LIMITED` scope must carry at least one explicit limitation. A `LIMITED` without a
  limitation, or a limited flag without a detail, becomes NO-GO
  (`limited_without_boundaries`). A GO that arrives with limitations is capped at
  LIMITED with those boundaries (`go_with_boundaries`).
* A scope with blockers / pending items is NO-GO.

### 3.2 Missing mandatory evidence blocks unqualified GO

The following missing inputs are shown as `pending / unknown` and block GO:
scope verdicts (including missing sandbox/general), `build`, `provenance`, `tests`,
`defects`, `help.coverage`, `help.search`, `performance`,
`elapsedQualificationDays`, `evidencePaths`, `nextDecisions`, `safeActions`,
`prohibitedActions`, `rollback`, `ownerActions`, plus any missing build fields
(candidate, build, source revision, artifact name, SHA-256, signing), missing coverage
sub-counts or missing search threshold fields. No value is filled with a guess.

Additional gates that force NO-GO: any failed test, mandatory skipped test, empty test
run, inconsistent test totals, invalid defect severity/status, open critical/high
defect, help coverage not ok/failures/missing maps, search top-3 below 95% / critical
top-1 miss / fewer than 50 queries / warm p95 above 200 ms, non-pass performance,
provenance other than Verified, tampered dossier or manifest digest, blocked manifest
gate, unsafe evidence path, rejected Kiorly claim, malformed input fields.

Gates that cap at **LIMITED** (with an explicit limitation): optional test skips,
partial elapsed qualification below the required days, unreviewed help benchmark,
ad-hoc/unsigned or unverified/not-notarized signing, `Limited` release provenance,
dossier `limited`, caller-supplied limitations.

### 3.3 Kiorly boundary is unconditional

`report.kiorly` is always present with verdict **NO-GO**, `realAccessAuthorized:false`,
`accessAuthorized:false`, `syntheticRehearsalOnly:true` and
`syntheticSuccessGrantsAccess:false`. A dedicated NO-GO row is always appended to
`verdicts`. Any input claiming Kiorly access or a Kiorly verdict other than NO-GO
(a `kiorlyAccessAuthorized` flag, a Kiorly scope, or `verdicts.kiorly: 'GO'`) adds
`kiorly_claim_rejected`, blocks GO and is never echoed as an allowed verdict.
`verifyOwnerReadinessReport` rejects a re-digested report that changes the Kiorly
boundary. **Even synthetic success grants no Kiorly access.**

### 3.4 No claimed zero defects

Defects are reported by severity with open/closed counts and open critical/high ids;
open critical/high blocks GO. Empty or missing defect data is explicitly shown as
unknown / `pending / unknown`, not as proof of absence. Every rendered defects section
states: *"No defect-free claim is made; counts reflect only supplied records."* The
composer never emits a zero-defect / defect-free promise.

### 3.5 Arabic summary + English technical evidence index

The Markdown begins with:

1. title, report ID, supplied timestamp and schema;
2. **Arabic executive summary** (`## الملخص التنفيذي — Arabic executive summary`) with
   English technical identifiers: overall verdict, missing mandatory inputs, unmet
   mandatory requirements, blockers, sandbox / general / each capability, the always
   NO-GO Kiorly line, tests, defects, help coverage/search, performance, elapsed
   qualification, rollback and next decision;
3. **capability and verdict table** (scope kind, scope id, label, verdict, status,
   boundaries/blockers) including the reserved Kiorly row;
4. **build and exact artifact** table (candidate, build, version, source revision/tree,
   branch, channel, built-at, artifact name + SHA-256, signing, manifest gate/integrity,
   release provenance);
5. optional **before / after** table from `beforeAfter`;
6. **tests**, **defects by severity**, **help coverage/search**, **performance and
   elapsed qualification** tables;
7. **next decisions**, **safe actions**, **prohibited actions**, **rollback** (numbered),
   **owner actions**;
8. **limitations and boundaries**, **report limits**;
9. **English technical evidence index** appendix with `E1…En` refs and only validated
   repo-relative paths (labelled "Supports"), then withheld entries shown as
   `pending / unknown (path withheld)`.

No repeated section filler: lists are de-duplicated, evidence is de-duplicated and
sorted, scope rows are sorted (sandbox → general → capability by id, then Kiorly), and
section headings are unique. Caller order is preserved for actions and rollback.

### 3.6 Secrets and real paths

All input-derived text passes secret-pattern redaction (private keys, bearer tokens,
GitHub/Slack/Google/AWS-style keys, `sk-…` keys, JWTs, credential URLs, key=value
secrets) and absolute path redaction (`/Users/…`, `/home/…`, `/private/…`, `/var/…`,
`/tmp/…`, `/Volumes/…`, `/Applications/…`, drive-letter paths, `file://`).
Evidence paths are stricter: only repo-relative POSIX paths without `.`/`..`, drive
letters, URLs, backslashes, whitespace or secret-looking content are accepted. An
unsafe path is withheld from both structured output and Markdown and adds
`evidence_path_withheld` (blocks GO). The test fixture asserts that no secret or
absolute path fragment appears in the rendered Markdown or JSON report.

### 3.7 Determinism and integrity

* No wall clock, randomness, filesystem, network, subprocess or environment access.
  `options.now` / input `asOf` are caller-supplied only.
* Same input (and options) → byte-identical Markdown and same digest. Scope rows and
  evidence are order-insensitive; action lists preserve supplied order and de-duplicate.
* Inputs are never mutated; returned report, verdict rows, evidence entries and digest
  are deep-frozen.
* `digest` is `sha256:` over canonical JSON of the whole report except `digest`. It
  covers Markdown. `verifyOwnerReadinessReport` recomputes it and checks invariants.
  This is an **unkeyed integrity check, not a signature, independent review or approval**.

---

## 4. Report shape example

```js
const report = composeOwnerReadinessReport({
  reportId: 'owner-readiness-fixture',
  asOf: '2026-12-23T12:00:00.000Z',
  verdicts: [
    { scopeId: 'sandbox', kind: 'sandbox', verdict: 'GO' },
    { scopeId: 'general', kind: 'general', verdict: 'GO' },
  ],
  build: { candidateId: 'candidate-v10-rc1', buildId: 'build-1', sourceRevision: '7f78224',
    artifactName: 'Shall-Control-Center-1.0.0.dmg', artifactSha256: 'sha256:' + 'a'.repeat(64),
    signing: { mode: 'developer-id', developerId: true, notarized: true, verified: true } },
  provenance: { status: 'Verified', exactCandidateMatch: true, testReceiptVerified: true },
  tests: { total: 10, passed: 10, failed: 0, skipped: 0 },
  defects: [],
  help: { coverage: { ok: true, summary: { screens: { total: 10, mapped: 10, missing: 0 },
    actions: { total: 20, mapped: 20, missing: 0 }, failures: 0 } },
    search: { total: 100, top1Rate: 0.96, top3Rate: 0.98, critical: { allTop1Hit: true },
      reviewed: true, latency: { p95Ms: 12 } } },
  performance: { verdict: 'pass', contextsUsed: ['packaged'], counts: { gates: 14 } },
  elapsedQualificationDays: 14,
  evidencePaths: ['reports/evidence/v10-r08-owner-readiness-report.json'],
  nextDecisions: ['Decide whether to approve the restricted release candidate.'],
  safeActions: ['Read the report and inspect the evidence index.'],
  prohibitedActions: ['Do not connect to Kiorly or claim real access.'],
  rollback: ['Restore the previous signed build and confirm its digest.'],
  ownerActions: ['Record an explicit decision for each pending scope.'],
});
// report.verdict === 'GO' in this fully supplied synthetic fixture only.
```

A complete GO fixture produced a 5,031-character Markdown report with digest
`sha256:58c0a54595d3f0472885f2cb2b3a39f7925e85bafa17ba6a8e77db64e20989f2`
(fixture logic evidence only; not a product verdict and not a real qualification).

---

## 5. Verification

Run from the worktree (Node v24.15.0):

| Command | Result |
|---|---|
| `node --test packages/shall-product/test/ownerReadinessReport.test.js` | **24 tests / 24 pass / 0 fail / 0 skipped** (24 top-level tests; ~154 ms) |
| `npm test --workspace @shall/shall-product` | **1263 tests / 1263 pass / 0 fail / 0 skipped** (includes the 24 new tests; ~57 s) |
| `npm test` (root, all workspaces) | **exit 1 — 3319 tests / 3268 pass / 2 fail / 49 skipped across 26 workspaces**; both failures are outside this slice in `@shall/local-runtime` (see §5.2) |
| `npm run secret-scan` | **passed: 1528 tracked text files, 0 findings** |

### 5.1 What the tests verify

1. **GO full** — complete scope/evidence/test/defect/help/performance/qualification
   input yields GO with all required Markdown sections and valid digest; all verdict
   rows use only NO-GO / LIMITED / GO.
2. **Arabic/English identifiers** — Arabic executive summary contains the English
   identifiers `Sandbox`, `General use`, `capability:help`, Kiorly, tests, help/search,
   qualification, rollback and next decision.
3. **LIMITED explicit** — a LIMITED scope with a limitation is preserved, caps overall
   to LIMITED and renders its boundary; LIMITED without limitation becomes NO-GO.
4. **Missing evidence no-go** — dropping evidence paths (or other mandatory inputs)
   yields NO-GO, `pending / unknown`, missing field and `missing:<field>` blocker; no
   field is invented.
5. **Evidence appendix paths** — valid repo-relative paths appear sorted/deduplicated
   exactly once in the English technical evidence index; absolute/drive/URL/`..`/space
   paths are withheld and never appear in Markdown or JSON.
6. **Secrets** — `sk-…`, bearer-style tokens, GitHub-style tokens, an AWS-key-shaped
   test value and `password=…` are redacted; `/Users/…` and `/home/…` text paths are
   absent from the report and JSON.
7. **Kiorly no access** — clean input still has a NO-GO Kiorly row; an input claiming
   Kiorly access / `verdicts.kiorly: 'GO'` is rejected and remains NO-GO with no access;
   re-digested Kiorly tampering fails verification.
8. **Tamper / incomplete** — a real `verificationDossier` GO report composes GO; a
   digest-tampered dossier is rejected (NO-GO, scope verdicts NO-GO); a tampered
   `sourceToBuildManifest` digest is rejected; a blocked manifest gate is NO-GO.
9. **Defects** — severity counts, open critical/high block, empty/missing data stays
   unknown, no defect-free claim; summary objects and unknown status are covered.
10. **Tests** — pass/fail/skip totals, failed/mandatory-skipped/empty/inconsistent
    block GO; optional skips cap at LIMITED.
11. **Help / performance / qualification** — coverage failures, weak search/threshold
    misses, performance fail/missing, partial elapsed days; default 14-day requirement;
    explicit object days; unreviewed benchmark gives LIMITED.
12. **Determinism / integrity** — deep-equal repeat, order-insensitive sorted rows,
    no input mutation, deep-frozen report, Markdown tamper detection, injected `now`.
13. **No repeated filler** — duplicated evidence/actions/limitations are removed;
    section headings are unique; report length stays bounded.
14. **API errors / purity** — typed errors for invalid input/options; only
    `node:crypto` + the two pure in-repo readers are imported; no wall-clock,
    randomness, filesystem, network, process or `require` use.

---

## 6. Limits / what this is NOT

* **Not wired.** No route, UI, scheduler, persistence, packaging script, CLI or
  release-action integration. No existing file was changed.
* **Not a release verdict.** Every fixture is synthetic. `GO` in the GO-full test only
  demonstrates the composer's rules on fully supplied evidence. The actual current
  product qualification remains governed by the R01–R07 gates and independent review;
  this module cannot and does not self-certify R07 or R08.
* **Not a verifier of factual truth.** It trusts caller-supplied structured values
  except where it can deterministically check a supplied digest (`verificationDossier`,
  `sourceToBuildManifest`). It does not measure latency, rerun tests, inspect artifacts,
  verify signatures, or authenticate provenance; digest/SHA checks are unkeyed.
* **No Kiorly access, ever, from this module.** No external account, credential,
  patient data or private project is accessed. Synthetic rehearsal success cannot
  grant access.
* **Redaction is best-effort pattern sanitation.** Callers must not put real secrets
  into inputs; unsafe evidence paths are withheld rather than sanitized. Absolute paths
  in evidence are never rendered.
* **Help/search thresholds are conservative report gates** (>=50 queries, top-3 >=95%,
  all critical top-1, warm p95 <=200 ms, reviewed). They reflect H07 and may be stricter
  than a minimal caller expects; a missed/unreviewed benchmark is a boundary, not a
  hidden pass.
* **Elapsed time is supplied only.** The composer never starts a clock, fabricates days
  or converts accelerated testing into elapsed qualification time. Below the required
  days (default 14) it caps at LIMITED; missing days block GO.
* **GO requires both sandbox and general rows**, plus all mandatory sections above.
  This is deliberate: a report missing a mandatory scope is incomplete and cannot
  produce unqualified GO.
* **No repeated reports.** The composer emits one report per call; it has no state,
  no persistence and no report-history machinery. Callers decide when evidence
  meaningfully changes.

---

### 5.2 Root-suite failures observed (not caused by this slice)

The root `npm test` run was **not green**: aggregate 3319 tests / 3268 pass / 2 fail /
49 skipped across 26 workspaces; `@shall/product` itself is included as 1263/1263 pass.
The failing workspace is `@shall/local-runtime` (1442 tests / 1393 pass / 2 fail /
47 skipped):

1. **`v10-h03-help-reaudit.test.js` → “F-002 re-audit: help search is described as an
   unwired offline core, never as a usable UI in any section”** — deterministic, not
   transient. The old wording assertion requires `helpCenter|helpUiController|contextualHelp`
   to be absent from `apps/local-runtime/src/app.js`; base `7f78224` already contains
   `helpCenter` in that file after the merged H01/H06/H08 help runtime. Reproduced
   alone: 20 tests / 19 pass / 1 fail. **No existing file was changed by this slice and
   the new module is not imported by the runtime.**
2. **`v64-owner-migration.test.js` → “identity collision, missing/expired ticket and
   verifier failure fail closed”** — `fetch failed` / `ECONNRESET` in the full-suite
   run. Reran alone: **14/14 pass**; treated as a transient host/loopback failure.

The new test file, the `@shall/shall-product` workspace and the secret scan are green;
the two root-suite failures are recorded rather than hidden. This slice makes no
complete-suite-green claim.

---

## 7. Boundary

This slice is **BUILT · FIXTURE_TESTED** only. No R07/R08 completion, no R06
qualification, no product GO and no real Kiorly access are claimed.

**Scoped evidence (this branch):**

| Item | Value |
|---|---|
| Base | `7f78224df70b744fde7d7794e8853dc581347fe7` |
| Commit | the single scoped commit at branch HEAD (SHA in the worker completion message) |
| Files | 3 NEW files exactly: composer, test, this handoff; no existing file modified |
| `ownerReadinessReport.js` SHA-256 | `ada247d5e6ab874c39e50c2f92e88c4fa97db93ab97856bdb3710cc6cc851c26` |
| `ownerReadinessReport.test.js` SHA-256 | `f0549d00f40618575da3aa3b31e6b05e2e6d0081bca7f6a1e1787d8169990aa2` |
| GO-full fixture report digest | `sha256:58c0a54595d3f0472885f2cb2b3a39f7925e85bafa17ba6a8e77db64e20989f2` |
| This handoff SHA-256 | reported in the worker completion message (a file cannot contain its own digest) |
| New tests | **24 / 24 pass** |
| Package suite | **1263 / 1263 pass** |
| Root suite | **3319 / 3268 pass / 2 fail / 49 skipped** — failures outside this slice, see §5.2 |
| Secret scan | **1528 files, 0 findings** |
