# V7.1 P1-08 — project health evaluator (pure core)

**Status:** **BUILT · FIXTURE_TESTED — pure deterministic module and tests only. No runtime/UI/HTTP/DB wiring, no `index.js` re-export, no persistence, no automatic remediation.**
**Branch:** `swarm/v71-p108-project-health` · **Base:** `48f0686aad119ab9beac68012c645424acb75b8e` · **Worktree:** `.worktrees/worker-342-project-health`
**Timeline:** `tree-5b69afa374319480` · task **SW-342/P1-08**
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Directive anchors:** `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` P1-08; `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` V7-C3-01..04; `docs/implementation/workstreams/v71-p108-project-graph.md`.

> **Pure-core boundary:** this slice adds a project-health evaluator only. It is not wired to the runtime, HTTP, UI, persistence, scheduler, integration queue or the dependency graph. It never fetches evidence, runs checks, mutates a project or executes a next action. P1-08 remains **Partial**.

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `packages/shall-product/src/projectHealth.js` | NEW — pure deterministic project health evaluator: per-dimension evaluation (CI, checks, risks, delivery, dependencies, ownership, coverage, security), blocker/unknown/warning reasons, next-action descriptors, owner resolution, freshness audit, trend vs a prior snapshot, redaction, canonical digest |
| `packages/shall-product/test/projectHealth.test.js` | NEW — 19 tests: healthy, determinism/order independence, injected clock, failing mandatory CI and checks, optional CI, open critical/high risks, stale/critical dependencies, unknown sections, missing/inactive owners, security posture/staleness, coverage, undated/future/stale evidence, delivery recency, trend, redaction, hard gate, invariants, validation errors, purity |
| `docs/implementation/workstreams/v71-p108-project-health.md` | NEW — this handoff |

No existing file (no `index.js`, `app.js`, UI/client, OpenAPI, migration, scheduler, integration queue or dependency-graph file) was modified. The module is not imported anywhere yet.

> **Import now:** `import { evaluateProjectHealth } from '@shall/shall-product/src/projectHealth.js';`

## 2. Public API

```js
import {
  PROJECT_HEALTH_SCHEMA,                  // 'shall.projectHealth.v1'
  PROJECT_HEALTH_VERSION,                 // 1
  PROJECT_HEALTH_KIND,                    // 'shall.project-health'
  PROJECT_HEALTH_REDACTED,                // '[REDACTED]'
  PROJECT_HEALTH_STATUSES,                // ['healthy','degraded','unknown','unhealthy']
  PROJECT_HEALTH_STATUS_RANK,             // healthy 0, degraded 1, unknown 2, unhealthy 3
  PROJECT_HEALTH_SEVERITIES,              // ['none','low','medium','high','critical','unknown']
  PROJECT_HEALTH_SEVERITY_RANK,           // none 0, low 1, medium 2, unknown 2, high 3, critical 4
  PROJECT_HEALTH_TREND_DIRECTIONS,        // ['improving','stable','declining','unknown']
  PROJECT_HEALTH_DIMENSIONS,              // ci, checks, risks, delivery, dependencies, ownership, coverage, security
  PROJECT_HEALTH_REASON_CLASSIFICATIONS,  // ['blocker','unknown','warning']
  PROJECT_HEALTH_REASON_CLASSIFICATION_RANK,
  PROJECT_HEALTH_REASON_CATALOG,          // frozen map: 58 reason codes -> {code, category, classification, severity, message, action}
  PROJECT_HEALTH_ACCESS,                  // readOnly:true, automatic:false, executesActions:false, ...
  PROJECT_HEALTH_POLICY_FIELDS,           // 5 overridable policy fields
  DEFAULT_PROJECT_HEALTH_POLICY,
  ProjectHealthError,                     // .name = 'ProjectHealthError' · .code
  evaluateProjectHealth,                  // (input, options?) -> frozen project health DTO
  digestProjectHealth,                    // (health) -> 64 lowercase hex (digest field excluded)
  redactSecrets,                          // (value, maxLength=500, markers=[]) -> bounded redacted string
} from './packages/shall-product/src/projectHealth.js';
```

`evaluateProjectHealth(input, options = {})`:

- `options.now` (`string | number | Date`) or `options.clock` (function returning one) is **mandatory**. Missing throws `missing_clock`; invalid value/throw/non-function throws `invalid_clock`. The clock is called at most once.
- `options.policy` (object) or the same top-level fields override defaults: `staleAfterHours` (24), `securityStaleAfterHours` (24), `dependencyStaleAfterHours` (168), `deliveryWindowDays` (14), `minimumCoveragePercent` (70). Values must be non-negative finite numbers; coverage target must be 0–100. Invalid throws `invalid_policy`.
- `options.previous` is a prior `evaluateProjectHealth` DTO (or a minimal `{ status, severity, evaluatedAt?, reasons? }` summary) used to compute `trend`. A prior DTO carrying `digest` is recomputed and rejected with `previous_digest_mismatch` when tampered; malformed previous throws `invalid_previous`.
- `options.sensitiveMarkers` (array of non-empty strings) are extra literal markers scrubbed from every free-text field.
- `input` must be a plain object (`invalid_input` otherwise). A wrong-typed section (for example `owners: 'name'`, `ci: 42`, `dependencies: 'x'`, `security: 'passing'`) throws `invalid_input`. A malformed item timestamp is **not** an error — it becomes `undated` unknown evidence.

`ProjectHealthError.code` values: `invalid_input`, `invalid_options`, `missing_clock`, `invalid_clock`, `invalid_policy`, `invalid_previous`, `previous_digest_mismatch`, `invalid_health`.

Returned DTOs are deeply frozen and never reference input objects. The input is never mutated (asserted by JSON snapshot before/after in tests).

## 3. Input contract

Every section is optional in shape but **missing is unknown** (not healthy). An explicit empty array means "supplied and there are none"; the two are deliberately different (`checks: []` / `risks: []` / `dependencies: []` are healthy-empty, while omitted sections produce an unknown reason). All timestamps are ISO 8601 (or anything `Date.parse` accepts) and are evaluated against the injected clock.

```js
evaluateProjectHealth({
  project: { id?, name?, repository?, defaultBranch? } | 'Project name',

  owner: 'Avery Owner' | { id?, name, role? },     // shorthand primary accountable owner
  owners: [{ id?, name, role?, primary?, active? }], // active defaults true; `owner` adds a primary owner

  ci: { runs: [{ id?, workflow?, name?, mandatory?=true, conclusion?/status?/result?/outcome?,
                 completedAt?/finishedAt?/observedAt?/startedAt?, url?, owner? }] },
      // or the runs array directly; mandatory defaults true unless explicitly false

  checks: [{ id?, name?, mandatory?=true, conclusion?/status?/result?, completedAt?/observedAt?, url?, owner? }],
      // or { checks: [...] }; mandatory defaults true unless explicitly false

  risks: [{ id?, title?, severity: 'critical'|'high'|'medium'|'low', status?='open',
            owner?, openedAt?, dueAt?, url? }],
      // closed-like statuses: closed/resolved/mitigated/fixed/done/accepted/dismissed; missing status = open

  delivery: { deliveries: [{ id?, version?, outcome?/status?/conclusion?, completedAt?/deployedAt?/deliveredAt?,
                             owner?, url? }] },
      // or the deliveries array; recency window is policy.deliveryWindowDays ending at options.now

  dependencies: [{ id?, name?, version?, latestVersion?, outdated?,
                   lastCheckedAt?/checkedAt?, stale?, vulnerabilities?: {critical?,high?,total?} | number,
                   owner?, url? }],

  coverage: { percent?/linePercent?/lines?, observedAt?/measuredAt?, stale? } | 0..100,

  security: { posture?/status?: 'passing'|'attention'|'failing'|'unknown',
              criticalFindings?/critical?, highFindings?/high?, observedAt?/scannedAt?,
              stale?, secretScan?: { conclusion?/result?/outcome?/status? } | string },

  // optional convenience not used for scoring:
  // freshness is derived from the evidence timestamps above (see §7).
}, { now | clock, policy?, previous?, sensitiveMarkers? })
```

Status/outcome aliases are normalized: passing (`success`, `succeeded`, `passed`, `passing`, `pass`, `green`, `ok`), failing (`failure`, `failed`, `failing`, `timed_out`, `timeout`, `action_required`, `startup_failure`, `error`), pending (`pending`, `queued`, `in_progress`, `running`, `waiting`, `cancelled`, `canceled`), skipped (`skipped`, `neutral`, `not_applicable`), otherwise unknown. Risk severities accept `critical/high/medium/low` plus common aliases (`blocker`, `sev1..sev4`, `p0..p3`, `moderate`, `minor`); an unrecognized/missing severity on an open risk is unknown, not assumed low.

**CI runs are evaluated per workflow.** Only the latest run per `workflow` (by timestamp, then id) is `current` and counts toward status; older runs remain in `dimensions.ci.runs` with `current: false`, are counted as `superseded`, and never block. All current runs are freshness-checked. Checks, risks, dependencies and deliveries are evaluated as supplied (sorted deterministically by id / severity / timestamp).

## 4. Status decision rules

Overall status is decided from the classified reason set:

1. any **blocker** reason → `unhealthy`; `severity` = worst blocker severity
2. else any **unknown** reason → `unknown`; `severity` = `'unknown'`
3. else any **warning** reason → `degraded`; `severity` = worst warning severity
4. else → `healthy`; `severity` = `'none'`

`healthy === (status === 'healthy')`. A snapshot can therefore only be healthy when **all** of these hold: every section supplied; mandatory + optional CI green and fresh; mandatory + optional checks green and fresh; no open risk; a successful delivery inside the delivery window; every dependency fresh, current and vulnerability-free; an active accountable owner; coverage at/above target and fresh; security passing, fresh and without critical/high findings; no stale/undated/future evidence.

**Blocker reason codes (9):**

| Code | Category | Trigger |
|---|---|---|
| `mandatory_ci_failed` | ci | current mandatory CI workflow outcome failed |
| `mandatory_check_failed` | checks | mandatory check failed |
| `critical_risk_open` | risks | open risk with severity `critical` |
| `dependency_critical_vulnerability` | dependencies | a dependency reports ≥1 critical vulnerability |
| `owner_missing` | ownership | no active owner record |
| `security_posture_failing` | security | security posture `failing` |
| `security_critical_findings` | security | `criticalFindings > 0` |
| `security_evidence_stale` | security | security evidence older than `securityStaleAfterHours`, or `stale: true` |
| `secret_scan_failed` | security | optional `secretScan` status failed |

**Unknown reason codes (28)** cover missing sections (`*_evidence_missing` / `coverage_missing`), undated/future evidence, pending/skipped mandatory CI or checks, unknown CI/check outcomes, unknown risk severity, invalid/missing coverage, unknown security posture, undated security/dependency evidence, undated deliveries, unknown delivery outcome and unknown secret-scan status. An unknown is never converted to a pass.

**Warning reason codes (21)** cover optional CI/check failures or pending states, open high/medium/low risks, overdue risks, ownerless critical/high risks, stale non-security evidence, coverage below target, stale/outdated/explicitly-stale dependencies, dependency high/other vulnerabilities, no recent delivery, recent failed delivery, security attention posture, high security findings.

The full frozen `PROJECT_HEALTH_REASON_CATALOG` maps each of the 58 codes to `{code, category, classification, severity, message, action}`; messages/actions are static strings, never interpolated input text.

Each `reason` is `{ code, category, classification: 'blocker'|'unknown'|'warning', severity, message, evidenceIds: [...], owner: ownerRef|null }`. `reasons` is sorted by classification (blocker → unknown → warning), then severity descending, then code. `unhealthyReasons` / `unknownReasons` / `warningReasons` are exact partitions of `reasons`.

`nextActions` is one descriptor per reason, in `reasons` order: `{ id: 'action:<code>', code, category, priority: severity, action, reasonCodes: [code], evidenceIds, owner }`. Owner selection for a reason: the first contributing item owner (sorted evaluation order), else the project primary owner, else `null`. Healthy snapshots have `nextActions: []`. Actions are never executed.

## 5. Output DTO (`shall.projectHealth.v1`)

```
{
  schema, version, kind,
  evaluatedAt,                       // ISO from injected clock
  project: { id, name, repository, defaultBranch },
  policy: { staleAfterHours, securityStaleAfterHours, dependencyStaleAfterHours, deliveryWindowDays, minimumCoveragePercent },
  status, severity, healthy,
  trend: { direction, comparable, previous, statusChanged, severityChanged, severityDelta, addedReasonCodes, resolvedReasonCodes },
  owner: { id, name, role } | null,  // primary accountable owner
  summary: { reasonCount, blockerCount, unknownCount, warningCount, failingMandatoryCiCount,
             failingMandatoryCheckCount, openRiskCount, openCriticalRiskCount, staleDependencyCount,
             staleEvidenceCount, undatedEvidenceCount, futureEvidenceCount, activeOwnerCount,
             coveragePercent, latestDeliveryAt },
  reasons, unhealthyReasons, unknownReasons, warningReasons,
  nextActions,
  dimensions: {
    ci: { status, severity, reasonCodes, blockerCount, unknownCount, warningCount,
          runs: [{id, workflow, mandatory, outcome, current, observedAt, ageHours, freshness, stale, url, owner}],
          latestWorkflowRuns, counts, failingMandatoryRunIds, staleRunIds },
    checks: { ..., checks: [...], counts, failingMandatoryCheckIds, failingCheckIds },
    risks: { ..., risks: [{id,title,severity,status,open,owner,dueAt,openedAt,overdue,url}], counts, openRiskIds, openCriticalRiskIds, overdueRiskIds },
    delivery: { ..., deliveries, counts, windowDays, windowStart, lastSuccessfulDeliveryAt, latestDeliveryAt },
    dependencies: { ..., dependencies: [{id,name,version,latestVersion,outdated,stale,freshness,observedAt,ageHours,vulnerabilities:{critical,high,total},url,owner}],
                    counts, staleDependencyIds, outdatedDependencyIds, vulnerableDependencyIds },
    ownership: { ..., owners: [{id,name,role,primary,active}], activeOwnerCount, primaryOwner, missing },
    coverage: { ..., percent, targetPercent, observedAt, ageHours, freshness, stale, belowTarget },
    security: { ..., posture, criticalFindings, highFindings, observedAt, ageHours, freshness, stale, secretScan },
  },
  freshness: { evaluatedAt, thresholds, staleEvidence, undatedEvidence, futureEvidence,
               staleCount, undatedCount, futureCount, freshEvidenceCount, state },
  redaction: { applied, redactedValues },
  access: PROJECT_HEALTH_ACCESS,
  digest,                            // sha256 of canonical JSON without the digest field
}
```

Dimension status uses the same blocker > unknown > warning ordering; `dimension.reasonCodes` lists that dimension's reasons in global `reasons` order. `counts` are fixed-shape numeric counters. Every `dimensions.*` list is deterministically sorted. The DTO never contains raw input objects.

## 6. Trend and digest

- No `previous` → `trend.direction === 'unknown'`, `comparable: false`, empty added/resolved lists.
- With `previous`: direction compares `PROJECT_HEALTH_STATUS_RANK` first (`healthy 0 < degraded 1 < unknown 2 < unhealthy 3`); if status is equal, compares severity ranks. Negative delta → `improving`, positive → `declining`, zero → `stable`. `severityDelta = severityRank(current) - severityRank(previous)` (positive is worse).
- `addedReasonCodes` / `resolvedReasonCodes` compare current reason codes to `previous.reasons[].code` (or `previous.reasonCodes` when a minimal summary is given). `trend.previous` echoes `{status, severity, evaluatedAt}`.
- A previous full DTO with `digest` is integrity-checked; a mismatch throws `previous_digest_mismatch`. A minimal summary without `digest` is accepted.
- `digestProjectHealth(health)` recomputes SHA-256 over canonical JSON with sorted keys and the `digest` field excluded. It throws `invalid_health` for a non-DTO.

## 7. Freshness

Every timestamped evidence item is classified against the injected clock and the policy window (strict `age > threshold` is stale):

| Category | Timestamp source | Window |
|---|---|---|
| CI (current runs only) | `completedAt` → `finishedAt` → `observedAt` → `updatedAt` → `startedAt` | `staleAfterHours` |
| checks | `completedAt` → `finishedAt` → `observedAt` → `updatedAt` → `startedAt` | `staleAfterHours` |
| coverage | `observedAt` → `measuredAt` → `recordedAt` → `updatedAt` → `generatedAt` | `staleAfterHours` |
| dependencies | `lastCheckedAt` → `checkedAt` → `observedAt` → `validatedAt` → `updatedAt` | `dependencyStaleAfterHours` |
| security | `observedAt` → `scannedAt` → `completedAt` → `lastScanAt` → `updatedAt` | `securityStaleAfterHours` |
| delivery | `completedAt` → `deployedAt` → `deliveredAt` → `finishedAt` → `observedAt` → `startedAt` | `deliveryWindowDays` (recency; not added to `staleEvidence`) |

`freshness` records `staleEvidence[]`, `undatedEvidence[]` and `futureEvidence[]` entries `{category, id, observedAt, ageHours, reason}`; `state` is `stale` if any stale/future item exists, `unknown` if there are undated items or no fresh timestamped evidence, otherwise `fresh`. `freshEvidenceCount` counts registered fresh items. Only current CI runs are registered; superseded runs are history. An explicit `stale: true` on a coverage, security or dependency item forces stale (registered reason `caller_marked_stale`). `ageHours` is rounded to two decimals.

Staleness is surfaced twice: inside the `freshness` audit and as a reason in the matching dimension. Stale security is a **blocker**; stale CI, check, coverage or dependency evidence is a warning (degraded, never healthy); undated/future evidence is unknown.

## 8. Redaction

Every free-text field that enters the DTO (ids, names, titles, URLs, owner names/roles, version strings) passes through `safeText` → `redactSecrets` and a length cap before storage. Patterns: PEM private-key blocks, URL userinfo and URL query/fragment (`[link details omitted]`), `Bearer`/`Basic` values, `token=…`/`password=…`/`api_key=…`-style pairs, common provider token prefixes, JWTs and long letter+digit opaque tokens. `options.sensitiveMarkers` literal markers are replaced too. `redaction.redactedValues` counts fields where redaction fired; `redaction.applied` is its boolean. Redaction runs before the digest is computed, and never changes lengths of message/action strings (those are static). Raw evidence is never copied.

## 9. Tests / evidence

Commands run from the worktree (2026-12-23, Asia/Dubai, Node v24.15.0):

```bash
cd packages/shall-product && node --test test/projectHealth.test.js
cd packages/shall-product && npm test
npm test
npm run secret-scan
```

- `node --test test/projectHealth.test.js` → **19 tests, 19 pass, 0 fail** (~70 ms).
- `npm test` (`shall-product`) → **1350 tests, 1350 pass, 0 fail** (includes the 19 new).
- Full workspace `npm test` → **3457 tests, 3404 pass, 0 cancelled, 52 skipped, 1 fail** across 26 summary blocks; exit 1. The single failure is the **pre-existing, unrelated** `F-002 re-audit` Help-search copy test in `apps/local-runtime/test/v10-h03-help-reaudit.test.js` (present at base `48f0686`, standalone 20 tests / 19 pass / 1 fail). It is fixed on integrated main by later commit `1c37597` (not in this worktree's base); this slice does not touch that area. `shall-product` package tests are fully green (1350/1350).
- `npm run secret-scan` → **passed: 1557 tracked text files, 0 findings** (current tree only, re-run after this doc was added).

Coverage highlights:
1. Healthy snapshot: status/severity/boolean, all 8 healthy dimensions, empty reasons/actions, trend unknown, owner, digest verify, deep freeze.
2. Determinism: byte-identical repeats, input-order independent digest (reversed runs/checks/risks/deps/deliveries/owners), input byte-snapshot unchanged; `now` vs Date-returning `clock` agree and clock called once; same data is degraded/unhealthy at a later injected clock.
3. Failing mandatory CI → unhealthy + action; optional CI failure → degraded; latest-run-per-workflow supersedes old failures (both directions); pending/missing CI unknown; CI evidence stale/undated/future.
4. Mandatory failing check → unhealthy; optional failure warning; pending/missing check; explicit empty checks healthy.
5. Open critical risk → unhealthy critical; closed/accepted not open; high/medium/low warnings; overdue; ownerless high risk; unknown severity; missing risk register unknown.
6. Stale dependency → degraded + `freshness.staleEvidence` + `staleDependencyIds`; explicit stale; critical vulnerability blocker; high vulnerability; outdated; undated; missing.
7. Missing each evidence section → unknown (never healthy); unknown outranks warnings; empty input → unhealthy with `owner_missing` plus unknowns.
8. Missing owner / inactive-only owners → unhealthy `owner_missing`, owner null, action owner null; string owner, `primary`, accountable-role fallback, and multi-owner resolution.
9. Security failing/stale → unhealthy; explicit stale; undated unknown; critical findings blocker; attention/high findings degrade; secret scan failed/unknown; missing unknown.
10. Coverage below target degraded; policy override target; stale; undated; invalid percent unknown; numeric coverage without timestamp unknown.
11. Freshness thresholds: exact threshold fresh, +1 ms stale, clock-relative policy override; undated and future evidence unknown with freshness audit entries.
12. Delivery: recent success healthy; dormant `no_recent_delivery`; recent failure; undated; future; unknown outcome; explicit empty; missing.
13. Trend: healthy→unhealthy declining, unhealthy→healthy improving, unchanged stable; minimal previous; unknown↔healthy; added/resolved codes; tampered digest rejected; invalid previous.
14. Redaction: URL credentials/query, Bearer JWT, `password=`, token prefixes and `sensitiveMarkers` all absent from JSON; redaction counters; deterministic redacted digest; `redactSecrets` unit cases.
15. Hard gate matrix: failing mandatory CI/check, open critical risk, stale/failing security, missing owner, critical dependency vulnerability, missing CI/security evidence all yield `healthy:false`.
16. Reason-catalog/DTO invariants: 58 unique codes with valid category/classification/severity/message/action; partition consistency; one action per reason in order; dimension counts/status consistency; deterministic sort.
17. Validation errors: invalid input/options/clock/policy/previous, bad section types, invalid digest input; malformed timestamps become unknown evidence rather than throwing.
18. Source purity: no `Date.now`, bare `new Date()`, `Math.random`, fs/net/http/dgram/tls/child_process imports, `fetch(`, `require(`, timers or `process.`; only `node:crypto`; injected clock used once.

## 10. Limits (explicit — not claimed)

- **Nothing is wired.** No runtime/UI/route/DB/index export/persistence/scheduler/graph integration; no host collects this evidence yet and no dashboard renders it. P1-08 leaves onboarding, runtime replay wiring, dependency-graph wiring and UI outstanding.
- **Caller-supplied evidence is trusted as data.** The evaluator does not fetch CI, query a risk register, scan dependencies, measure coverage or run security scans; freshness/accuracy are only as good as the supplied timestamps and facts. It is not an independent verifier.
- **No authentication/authorization.** Owner names/roles are unverified metadata; the module does not check identity, project scope or access. A host must enforce authorization and redaction boundaries before calling (redaction is a display-pattern safeguard, not a proof of no sensitive data).
- **Pattern-based redaction is best-effort.** Opaque secrets that do not match a pattern, and secrets embedded in structured objects not copied to the DTO, are not covered by a guarantee; never pass raw secrets in the first place.
- **Heuristic classification, not semantic analysis.** Outcome/path/label normalization is a fixed alias list; unknown labels become unknown (never assumed passing). Only latest CI run per workflow counts; supplied risk/dependency/check lists are treated as current snapshots.
- **No persistence or history.** `trend` is computed only from the single `options.previous` snapshot the caller passes; there is no stored time series, rollup or baseline. Digest is unkeyed SHA-256 (integrity check, not a signature).
- **Policy is simple and global.** One freshness window for CI/checks/coverage, one for security, one for dependencies, one delivery window, one coverage target. No per-workflow/per-owner SLA, grace periods, exclusions or waivers. `minimumCoveragePercent` only warns; no hard coverage blocker.
- **Next actions are static descriptors.** No assignee notification, due date, workflow trigger, ticket creation or automatic remediation. `owner` resolution is by caller-supplied item owner then primary owner; it is not a routing guarantee.
- **`accepted` risks are treated as not open.** This is a convention of the caller-supplied status; the module does not model acceptance approval, expiry or residual risk. A critical risk accepted without evidence would not block — callers should only use `accepted` when that is true.
- **Input caps.** String fields are bounded (ids 160 chars, free text 240, urls 300, project names/owner names 120–160); redaction input reads at most 4000 chars. There is no pagination of arbitrarily large evidence arrays.
- **Deferred work remains:** evidence collectors (CI/risk/dependencies/coverage/security/owners), authorization-scoped runtime call sites, persistence/history, UI dashboard, and wiring into P1-08 onboarding/dependency graph. P1-08 stays Partial; this slice is only a pure, tested evaluator.

**Prior claims reopened:** none. This adds an unwired pure core only; existing P1-08 partial labels remain accurate.
