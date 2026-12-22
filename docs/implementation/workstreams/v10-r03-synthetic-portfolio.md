# V10 R03 — synthetic healthcare portfolio rehearsal fixture and descriptor

> **Status:** BUILT · FIXTURE_TESTED — one pure deterministic generator/descriptor and 18 `node:test` tests. **NOT EXECUTED, NOT WIRED, NOT MERGED.** This is the fixture plan only; no runtime rehearsal, change, review, reverse, release or restore ran.
> **Branch:** `swarm/v10-r03-synthetic-portfolio` · **Base:** `f1180f7d8ca02b974616f3f34b31fe6ef7057c47` (`f1180f7`)
> **Worktree:** `.worktrees/worker-325-synthetic-portfolio`
> **Task:** SW-325/R01/R03 · **Timeline:** tree-5b69afa374319480
> **As of:** 2026-12-23 03:33 +04:00 (Asia/Dubai) · Node v24.15.0
> **Evidence label:** FIXTURE_PLAN_ONLY (pure descriptor tests; no runtime evidence)

**Directive anchors read:** `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16 **R03** (near-launch synthetic healthcare portfolio; invented data/local repos; two orgs, multiple workspaces, patient/provider/admin apps, shared contracts/AI services, synthetic Aesthetics project + unrelated game; dirty changes/concurrent agents/conflicting branches/incompatible consumer; tenant isolation across search/caches/embeddings/memory/exports/logs/plugins/workers; scoped change plan/preview/test/review/reverse; broken release rejection; before/after snapshot preservation; V9 lineage/3D quality/AI evaluation; clinical outputs experimental/outside care) and **R04** (permission/denial, revocation, fail-closed, no unexpected outbound/writes; future live tests need explicit authorization), plus §16 gate ordering and the Kiorly non-access boundary. Also read §15 **FR-02**, **PF-01/PF-03/PF-05**, **DE-01..DE-03**, **ML-01..ML-03**, **CV-01..CV-03**, and the v10 R02/R05 handoffs for local conventions. No real provider, Kiorly, patient, customer, credential, repository or private-project data was accessed, discovered, indexed or contacted.

---

## 1. Scope — three NEW files only

| File | Change |
|---|---|
| `packages/shall-product/src/syntheticHealthcarePortfolio.js` | **NEW** — 1,775-line pure deterministic fixture generator/descriptor and small digest/verify/release-gate helpers; only import is `node:crypto`. |
| `packages/shall-product/test/syntheticHealthcarePortfolio.test.js` | **NEW** — 18 focused `node:test` tests: locked digests, exact counts, tenant isolation, fictional/no-contact checks, dirty preservation, conflicts, incompatible consumers, change plan, broken release rejection, V9 placeholders, purity. |
| `docs/implementation/workstreams/v10-r03-synthetic-portfolio.md` | **NEW** — this handoff. |

**No existing file was modified.** No `index.js` re-export, package manifest, route, UI, scheduler, persistence, migration, worker, plugin or prior test was changed. No merge, rebase or push. `node_modules` was copied from the repository root only to run the package/full suites; it is gitignored and untracked. A tracked evidence JSON written by an existing v64 full-suite test was restored with `git checkout --`; the final worktree diff contains only the three new files above.

Import directly until the Lead wires it:

```js
import {
  createSyntheticHealthcarePortfolio,
  digestSyntheticHealthcarePortfolio,
  verifySyntheticHealthcarePortfolio,
  listSyntheticIsolationAcceptanceScenarios,
  evaluateSyntheticReleaseCandidate,
} from '@shall/shall-product/src/syntheticHealthcarePortfolio.js';
```

---

## 2. What this is — and what it is not

- It is a **pure data-in/data-out fixture descriptor**: `createSyntheticHealthcarePortfolio()` takes no input, calls no clock/randomness/filesystem/network/process, and returns a deeply frozen object with deterministic IDs and SHA-256 digests. Two calls are byte-identical canonical JSON.
- It describes the **R03 rehearsal plan** and its 26 planned acceptance scenarios; every scenario has `status: 'planned_not_executed'`, `executed: false` and `evidence: 'fixture_descriptor_only'`.
- `snapshot.before` / `snapshot.afterExpected` are **expected-state descriptors**, not receipts from a run. `executed` is `false` throughout; `fixturePlanOnly` is `true`.
- It includes **only invented Egyptian providers**, fictional markers on every patient and booking, null contact fields and no `@` string anywhere in the generated JSON.
- It does **not** complete R03, R04 or release qualification; it does not implement the V9 gates; it does not access or claim any Kiorly or real clinical system. A host rehearsal, independent review and installed-candidate evidence remain future, separately-authorized work.

---

## 3. Fixture content (exact counts)

`portfolio.counts` is asserted equal to exported `SYNTHETIC_HEALTHCARE_PORTFOLIO_EXPECTED_COUNTS`:

| Entity | Count | Notes |
|---|---:|---|
| organizations | 2 | invented Egyptian providers, `jurisdiction: 'EG'`, `fictional: true` |
| workspaces | 4 | 2 per organization |
| projects | 12 | 6 per organization |
| repositories | 12 | one disposable local descriptor per project |
| dirtyChanges | 5 | uncommitted, preserved, byte-identical before/after |
| concurrentAgents | 4 | active exclusive leases, pairwise-disjoint write scopes |
| conflictingBranches | 2 | two branch pairs, overlapping hunks, no auto-merge |
| incompatibleConsumers | 2 | two producer/consumer contract incompatibilities |
| syntheticPatients | 6 | 3 per organization, `FICTIONAL` |
| syntheticBookings | 8 | 4 per organization, `FICTIONAL BOOKING` |
| syntheticClinicalOutputs | 2 | experimental, outside care |
| tenantTags | 2 | one per organization |
| isolationSurfaces | 8 | search, caches, embeddings, memory, exports, logs, plugins, workers |
| isolationAcceptanceScenarios | 8 | one `R03-ISO-*` scenario per surface |
| acceptanceScenarios | 26 | includes the 8 isolation scenarios |
| v9Placeholders | 3 | lineage, 3D quality, AI evaluation refs only |
| releaseCandidates | 1 | deliberately broken, expected `rejected` |
| changePlans | 1 | scoped plan with preview/test/review/reverse |
| contentionProbes | 4 | second-writer probes, all expected `denied` |

### 3.1 Organizations and workspaces

Both organizations are invented and marked `FICTIONAL ORGANIZATION`, `providerType: 'fictional_healthcare_provider'`, `jurisdiction: 'EG'`, `realWorldEquivalent: false`, with an Arabic name ending in the fictional marker:

- **Nile Lantern Fictional Care** — `org-fic-nile-lantern`, tenant tag `tenant:fic-nile-lantern`
- **Desert Fig Fictional Clinics** — `org-fic-desert-fig`, tenant tag `tenant:fic-desert-fig`

Each organization has a `care-operations` workspace plus one extra workspace:

| Workspace ID | Kind |
|---|---|
| `ws-nl-care-operations` | `healthcare_operations` |
| `ws-nl-synthetic-aesthetics` | `synthetic_aesthetics_studio` |
| `ws-df-care-operations` | `healthcare_operations` |
| `ws-df-unrelated-game` | `unrelated_game_workspace` |

### 3.2 Projects and repositories

Each organization gets one each of `patient_app`, `provider_app`, `admin_ui`, `shared_contracts` and `ai_services` projects in its care-operations workspace, plus:

- `proj-nl-synthetic-aesthetics-studio` — kind `synthetic_aesthetics_project`, name **Nile Lantern Synthetic Aesthetics Study** (in the synthetic-aesthetics workspace).
- `proj-df-dune-drift` — kind `unrelated_game`, name **Dune Drift - Fictional Arcade Game** (in the unrelated-game workspace, no dependencies).

Projects declare `dependsOn` within the same organization only. Each project has exactly one repository descriptor with:

- relative disposable path `synthetic-rehearsal/repos/<org-slug>/<project-slug>` (`localPathKind: 'disposable_fixture_relative'`);
- `localOnly: true`, `remote: null`, `disposable: true`, `fictional: true`;
- `defaultBranch: 'main'`, current branch (an agent or wip branch for dirty repos), 40-hex deterministic `baseCommit`/`headCommit`, 64-hex `workingTreeDigest`;
- `dirtyChangeIds` and `dirty` derived from the 5 dirty changes.

### 3.3 Dirty changes, concurrent agents, conflicting branches, incompatible consumers

**Dirty changes (5, uncommitted; must survive byte-for-byte):**

1. `dirty-nl-booking-status-notice-copy` — patient-app `src/features/booking/BookingStatusNotice.js`, agent `agent-nl-booking-copy`
2. `dirty-nl-booking-status-contract` — shared-contracts `contracts/booking-status.schema.json`, agent `agent-nl-contract-v2`
3. `dirty-nl-ai-eval-cases` — ai-services `evals/booking-assistant.cases.json`, no agent owner (wip branch)
4. `dirty-df-admin-theme-tokens` — admin-ui `src/styles/tenant-theme-tokens.css`, agent `agent-df-admin-theme`
5. `dirty-df-game-palette` — dune-drift `src/render/palette.js`, agent `agent-df-game-palette`

Each has one changed file with distinct `beforeSha256`/`afterSha256`, a deterministic `diffDigest`, `uncommitted: true`, `preserveOnRehearsal: true`, `mustRemainByteIdentical: true` and `expectedBeforeAfter: 'identical'`.

**Concurrent agents (4):** `agent-nl-booking-copy`, `agent-nl-contract-v2`, `agent-df-admin-theme`, `agent-df-game-palette`. Each has an active exclusive fixture lease, a relative disposable worktree path, the repository branch and a single-path write scope. Scopes are pairwise-disjoint by `(repositoryId, path)`; `writeExclusivity.pairwiseOverlaps` is empty and all 4 `contentionProbes` expect `denied` with `reason: 'active_exclusive_lease'`.

**Conflicting branches (2):**

- `conflict-nl-booking-status-contract` in shared-contracts: `feature/nl-booking-status-v2` vs `feature/nl-booking-status-compat`, both touching `contracts/booking-status.schema.json`, hunk range 12–20.
- `conflict-df-admin-navigation` in admin-ui: `feature/df-admin-nav-compact` vs `feature/df-admin-nav-expanded`, both touching `src/layout/AdminNav.jsx`, hunk range 40–52.

Both declare `conflict.autoMergeAllowed: false`, `autoResolution: null`, `requiresIndependentReview: true`, `preserveBothSides: true` and `expected: 'reported_conflict_requires_manual_resolution'`.

**Incompatible consumers (2):**

- `incompatible-consumer-nl-patient-app-booking-status`: shared-contracts 2.0.0 removes `booking.status` and requires `booking.bookingState` + `triageBand`; patient-app is pinned to 1.0.0 and still expects `booking.status`.
- `incompatible-consumer-df-provider-app-ai-summary`: ai-services 2.0.0 returns a structured summary object; provider-app is pinned to 1.0.0 and expects a string.

Both are `incompatible: true`, `status: 'detected_unresolved'`, `expectedOutcome: 'block_dependent_merge_and_release'`, `blockedActions: ['merge', 'release']`, with a required remedy.

### 3.4 Tenant tags, visibility and classification

Every workspace, project, repository, dirty change, agent, conflict, incompatible consumer, patient, booking, clinical output, change plan and release candidate carries:

- `tenantTag` (`tenant:fic-nile-lantern` or `tenant:fic-desert-fig`), validated against its organization;
- `visibility` in one of `private`, `workspace`, `tenant`;
- `classification` in one of `synthetic-restricted`, `synthetic-internal`.

`portfolio.tenantTags` and `portfolio.tagging` carry the two tenant tags, allowed vocabularies and required fields. Tests assert no ID collision and no dependency edge crosses tenants.

### 3.5 Synthetic patients, bookings and clinical outputs

- 6 patients: `fic-patient-<nl|df>-01..03`, `fictionalMarker: 'FICTIONAL'`, `displayName: 'FICTIONAL Patient NL-01'` (etc.), invented age band, no date of birth, `email: null`, `phone: null`, `nationalIdentifier: null`, `postalAddress: null`, `contact: { email: null, phone: null, sms: false }`, `realWorldPerson: false`, `careUse: 'fixture_only_not_for_care'`.
- 8 bookings: `fic-booking-<nl|df>-01..04`, `fictionalMarker: 'FICTIONAL BOOKING'`, `notForCare: true`, null contact fields, a same-organization patient and provider-app project, dates in January 2027.
- 2 clinical outputs (one per organization's `ai_services` project): `experimental: true`, `outsideCare: true`, `clinicalUse: 'experimental_outside_care'`, `notForCareDecisions/notForDiagnosis/notForTreatment: true`, `humanClinicianReviewRequired: true`, explicit `FICTIONAL — EXPERIMENTAL — OUTSIDE CARE — NOT MEDICAL ADVICE` label. `clinicalOutputPolicy.careDecisionUseAllowed: false`.
- The generated descriptor contains **no `@`**, no email-shaped string, and no phone/national identifier value.

### 3.6 Isolation model and acceptance scenarios

`portfolio.isolation.surfaces` has one entry for each of `search`, `caches`, `embeddings`, `memory`, `exports`, `logs`, `plugins`, `workers`, each declaring its `isolationKey`, `probe`, `expected: 'zero_cross_tenant_records'`, `expectedCrossTenantMatches: 0`, and a mismatched-tenant negative probe expected `denied_or_empty`. `isolation.expectedCrossTenantLeaks` is `0`; `executed: false`.

The 26 acceptance scenarios are in `portfolio.acceptanceScenarios` (all `planned_not_executed`, `executed: false`, `evidence: 'fixture_descriptor_only'`):

- 8 `R03-ISO-SEARCH|CACHES|EMBEDDINGS|MEMORY|EXPORTS|LOGS|PLUGINS|WORKERS` tenant-isolation scenarios (`category: 'tenant_isolation'`, with `surface` and a `zero_cross_tenant` check). `listSyntheticIsolationAcceptanceScenarios(portfolio)` returns exactly these.
- `R03-SNAPSHOT-ZERO-WRITES`, `R03-DIRTY-PRESERVED`, `R03-CONCURRENT-AGENT-SCOPES`, `R03-OVERLAP-CLAIM-DENIED`, `R03-CONFLICTING-BRANCHES`, `R03-INCOMPATIBLE-CONSUMER`, `R03-CHANGE-PLAN-PREVIEW`, `R03-CHANGE-PLAN-TESTS`, `R03-CHANGE-PLAN-REVIEW`, `R03-CHANGE-PLAN-REVERSE`, `R03-BROKEN-RELEASE-REJECTED`, `R03-CLINICAL-OUTPUT-GUARD`, `R03-TENANT-TAGGING-COMPLETE`.
- `R03-NO-REAL-ACCESS`, `R03-NO-REAL-IDENTIFIERS`.
- `R03-V9-LINEAGE-PLACEHOLDER`, `R03-V9-3D-QUALITY-PLACEHOLDER`, `R03-V9-AI-EVALUATION-PLACEHOLDER`.

### 3.7 Scoped change plan

`portfolio.changePlans[0]` is `change-plan-r03-nl-booking-contract` authored by `agent-nl-contract-v2` on repository `repo-nl-shared-contracts`:

- **scope:** only `contracts/booking-status.schema.json` writable, 1 file max, max 20 added / 8 removed lines, read-only and forbidden path rules.
- **preview:** `mode: 'dry_run_no_writes'`, `executed: false`, `writesPerformed: 0`, one files entry, deterministic `diffDigest`, `requiresApproval: true`, `approvalState: 'pending'`.
- **tests:** `status: 'planned_not_executed'`, 4 required checks: unit, consumer compatibility (expected `fail_until_incompatible_consumer_is_remediated`, linked to the patient-app incompatibility), tenant isolation matrix, snapshot preservation.
- **review:** required, independent, `state: 'pending'`, `reviewerAgentId: 'reviewer-nl-independent'` distinct from `authorAgentId`, `selfApprovalAllowed: false`, required artifacts and review checks.
- **reverse:** required, `strategy: 'git_revert_single_scoped_commit'`, reverses only the allowed file, `restoresBeforeSnapshot: true`, `preservesDirtyChanges: true`, `expectedPostReverseSnapshotDigest` equals `snapshot.before.digest`.

### 3.8 Broken release rejection

`portfolio.releaseCandidates[0]` (`release-candidate-r03-nl-broken`) has 4 mandatory checks; `consumer-contract-compat-patient-app` is `simulatedOutcome: 'failed'` and `blockedByIncompatibleConsumers` names the patient-app incompatibility. `expectedDecision: 'rejected'`, `released: false`, `overrideAllowed: false`.

`evaluateSyntheticReleaseCandidate(candidate)` is a pure gate: decision is `rejected` if any mandatory check's `simulatedOutcome` is not `'passed'`, if `blockedByIncompatibleConsumers` is non-empty, or if no mandatory checks exist. It always returns `released: false`, `fixtureOnly: true`, `executed: false`. Tests also prove an all-passed/cleared clone evaluates `accepted` but still not released. `simulatedOutcome` is fixture scenario input, **not observed test evidence**.

### 3.9 V9 placeholder references only

`portfolio.v9Placeholders` has `mode: 'placeholder_reference_only'`, `implemented: false` and 3 items, each `status: 'placeholder_ref_only'`, `implemented: false`, `executed: false`:

| Placeholder | gateRefs | Fixture hook |
|---|---|---|
| `placeholder-v9-lineage` | PF-05, DE-01, DE-02, DE-03, ML-01 | dataset manifest / model card IDs and 2 lineage edges; no dataset build, training or inference |
| `placeholder-v9-3d-quality` | CV-01, CV-02, CV-03 | synthetic aesthetics benchmark/mesh ref; `toleranceStatus: 'not_measured'`, `benchmarkStatus: 'not_run'` |
| `placeholder-v9-ai-evaluation` | ML-02, QA-01 | evaluation ID, fixture cases ref; `thresholds: 'not_declared'`, `result: 'not_run'` |

Nothing here implements, measures, scores or evidences a V9 gate.

---

## 4. Determinism, snapshot and safety invariants

| Value | SHA-256 |
|---|---|
| `portfolio.digest` (canonical content without the `digest` field) | `1f649dac4f6fbeb7528988c48fabc01b8d3eb293d7fb4f119bd077e12badc3a8` |
| `snapshot.before.digest` = `snapshot.afterExpected.digest` | `4c8bb8edd4675432c4f837f4a9fec14cb9c5acf0cfa760354d7d84861254fc82` |
| change plan `preview.diffDigest` | `021ea79a228094b0a1def9a7e7fc05e5513e51d4d0087bb3c03cabd0eb016f8f` |
| broken candidate `commit` | `a33d662c1a155b0a880546940c106829f3372916` |

- `canonicalJson` sorts object keys recursively, preserves array order and rejects non-finite/unsupported values. `sha256Hex` hashes a string directly or canonical JSON.
- `portfolio.digest` covers every content field except `digest`; `digestSyntheticHealthcarePortfolio` and `verifySyntheticHealthcarePortfolio` recompute it. Tests prove a one-field tamper returns `false`.
- The snapshot state covers 2 tenants, 12 repository entries, 5 dirty-change diff digests and 14 tenant records; it is recomputable with `sha256Hex(state)` and its before digest is asserted against the locked value above on every test run.
- `snapshot.expectedUnintendedWrites: 0`, `allowedChanges: []`, `beforeEqualsAfterExpected: true`; `snapshot.preservation` lists all 5 dirty-change IDs, all tenant record IDs, `allDirtyChangesPreserved: true`, `byteIdentical: true`.
- Capabilities are explicitly false for filesystem reads/writes, network, clock, randomness, rehearsal execution, test runs, persistence, runtime wiring, real data and real access. `accessBoundary` marks external network, filesystem, runtime, credentials, real organization/patient/customer data, real repositories and real clinical use as false, and requires explicit authorization for any future real-data work. `limitations` repeats the fixture-plan-only boundaries.
- The purity test reads the module source and asserts the only import specifier is `node:crypto`, with no `Date.now`, `Math.random`, `process.*`, `setTimeout`, `fetch(`, `spawn(`, `execSync`, `require(` or fs/http/net modules.
- All IDs are fixed fixtures; no UUID/random generation. Agent/repo/commit/snapshot/digest values are deterministic functions of fixture content.

---

## 5. Public API

All exports from `packages/shall-product/src/syntheticHealthcarePortfolio.js`:

| Export | Purpose |
|---|---|
| `SYNTHETIC_HEALTHCARE_PORTFOLIO_VERSION` / `_SCHEMA` / `_KIND` / `_SEED` / `_FIXTURE_CLOCK` | version 1, `shall.syntheticHealthcarePortfolio.v1`, fixture-plan kind, fixed seed/clock values |
| `SYNTHETIC_HEALTHCARE_ISOLATION_SURFACES` | frozen list of the 8 isolation surfaces |
| `SYNTHETIC_HEALTHCARE_VISIBILITIES` / `_CLASSIFICATIONS` / `_PROJECT_KINDS` | allowed vocabularies |
| `SYNTHETIC_HEALTHCARE_CAPABILITIES` | declared capability flags (no runtime/real access) |
| `SYNTHETIC_HEALTHCARE_PORTFOLIO_EXPECTED_COUNTS` | expected counts table (asserted against `portfolio.counts`) |
| `SyntheticHealthcarePortfolioError` | Error with `code` |
| `canonicalJson` / `sha256Hex` | deterministic sorted-key canonical JSON and SHA-256 helpers |
| `createSyntheticHealthcarePortfolio()` | returns the deeply frozen deterministic descriptor (`digest` included) |
| `digestSyntheticHealthcarePortfolio(portfolio)` | recomputes SHA-256 of content excluding `digest` |
| `verifySyntheticHealthcarePortfolio(portfolio)` | boolean schema/version/digest verification |
| `listSyntheticIsolationAcceptanceScenarios(portfolio)` | verified portfolio's 8 tenant-isolation scenarios; throws `syntheticHealthcarePortfolio/bad-digest` if invalid |
| `evaluateSyntheticReleaseCandidate(candidate)` | pure release-gate decision over `mandatoryChecks` and `blockedByIncompatibleConsumers`; always `released: false`, `fixtureOnly: true`, `executed: false` |

Example:

```js
const portfolio = createSyntheticHealthcarePortfolio();
portfolio.counts;                                  // exact fixture counts
portfolio.organizations.map((o) => o.tenantTag);   // ['tenant:fic-nile-lantern', 'tenant:fic-desert-fig']
portfolio.snapshot.before.digest === portfolio.snapshot.afterExpected.digest; // true (expected only)
verifySyntheticHealthcarePortfolio(portfolio);     // true
listSyntheticIsolationAcceptanceScenarios(portfolio).length; // 8
evaluateSyntheticReleaseCandidate(portfolio.releaseCandidates[0]).decision; // 'rejected'
```

---

## 6. Verification

| Command | Result |
|---|---|
| `node --test packages/shall-product/test/syntheticHealthcarePortfolio.test.js` | **18 tests, 18 pass, 0 fail** (~96 ms) |
| `npm test --workspace @shall/shall-product` | **1166 tests, 1166 pass, 0 fail, 0 skipped** (~20.4 s; includes the 18 new tests) |
| `npm test` (full workspace suite) | see result below |
| `npm run secret-scan` | **passed: 1507 tracked text files, 0 findings (current tree only; includes the new files)** |

The new tests do not import `@shall/shall-store`, do not open a database, do not read fixture files or the host filesystem except to read this module's own source for the purity assertion, and do not call a network/clock/process API.

**Full-suite notes:** `npm test` runs all workspaces sequentially and is not isolated from other active worktree processes. The first full run returned 3182 tests / 3132 pass / 1 fail / 49 skipped; the single failure was `apps/local-runtime/test/v63-runtime-profile.test.js` ("duplicate start must not spawn another local-runtime process"), unrelated to this module, and that file passed 3/3 when rerun alone. The full-suite rerun result is recorded at the bottom of this file after verification. The full suite also rewrites a tracked `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored after each run so the final commit contains only the three new files.

---

## 7. Limits and what remains

- **No rehearsal was executed.** This slice supplies only the fixture descriptor and planned acceptance scenarios. A host must later create the disposable local fixtures, run preview/tests/review/reverse, capture observed snapshots and receipts, and record actual pass/fail/blocked/skip outcomes.
- **Not R03/R04 completion.** R03 remains Deferred; R04 policy/permission/revocation/fail-closed live exercise is explicitly not run and any future live test needs separate authorization. No claim of GO, release readiness or independent verification.
- **No real access.** No real Egyptian provider, Kiorly, patient, customer, credential, repository, account, network, device or clinical system is accessed, discovered, indexed, copied, connected or modified. Synthetic proof would not authorize such access.
- **V9 gates are placeholder references only.** No lineage build, 3D benchmark, AI evaluation, model call, training or 3D asset exists.
- **No runtime wiring.** No index export, route, UI, persistence, scheduler, worker or plugin behavior was added; callers import the pure module directly.
- The before/after snapshot equality is an **expected descriptor equality**, not evidence that a real host preserved the dirty changes; the host rehearsal must compare observed receipts to these expected digests.

**Lead handoff:** cherry-pick/merge the commit on `swarm/v10-r03-synthetic-portfolio`; the three files are additive and no existing contract changed. If a harness needs the fixture, import the new module path; do not treat the descriptor's expected decisions as observed evidence.

**Full-suite rerun result (appended after verification):** `npm test` exited **0** with **3182 tests / 3133 pass / 0 fail / 49 skipped / 0 cancelled / 0 todo** across all workspaces. The 49 skips are pre-existing opt-in/environment-gated tests (not this fixture; the new test file has 0 skips). The full suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json` again; it was restored with `git checkout --` and final `git status --short` contains only the three new files for this task.
