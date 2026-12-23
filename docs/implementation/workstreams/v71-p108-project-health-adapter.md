# V7.1 P1-08 — persisted runtime evidence → project health adapter

**Status:** **BUILT · FIXTURE_TESTED** — read-only adapter and tests only. No `app.js`/HTTP/UI/schema/`index.js`/package-manifest change, no persistence write, no scheduler, no automatic remediation. The adapter is not imported anywhere yet.
**Branch:** `swarm/v71-p108-project-health-adapter` · **Base:** `942cf56` · **Worktree:** `.worktrees/worker-360-project-health-adapter`
**Task ID:** SW-360/P1-08 · **Timeline:** tree-5b69afa374319480 (no per-task ID was supplied in the worker assignment)
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Directive anchors:** `docs/implementation/workstreams/v71-p108-project-health.md`; `packages/shall-product/src/projectHealth.js`; `apps/local-runtime/src/lifecycleRuntime.js`; `apps/local-runtime/src/lifecycleIntegration.js`; `packages/shall-product/src/integrationQueue.js`; `packages/shall-product/src/health.js`; `docs/implementation/workstreams/v71-p108-lifecycle-replay-adapter.md`; `docs/implementation/workstreams/v71-p108-context-quality-adapter.md`.

> **Read-only boundary:** this slice maps persisted evidence into the existing `evaluateProjectHealth(input, options)` core. It never writes a project, evidence row or audit row; it never calls a runtime mutator, HTTP route or git command; every returned next action remains a descriptor (`access.executesActions === false`). `ci`, `dependencies`, `coverage` and `security` are not persisted by the local runtime and always evaluate as **unknown** here — never as healthy, and never as an invented pass.

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `apps/local-runtime/src/projectHealthAdapter.js` | NEW — read-only SQLite evidence loader, pure project-health input mapper, provenance/limitations, optional evaluator bundle builder and SQLite convenience entry point |
| `apps/local-runtime/test/v7-p108-project-health-adapter.test.js` | NEW — 19 `node:test` tests using the real migration schema in temp SQLite files (actual tables/documents, real CHECK constraints) |
| `docs/implementation/workstreams/v71-p108-project-health-adapter.md` | NEW — this handoff |

No `app.js`, route, migration/schema, `index.js`, UI/client, scheduler, `projectHealth.js`, `lifecycleRuntime.js`, `lifecycleIntegration.js`, `health.js` or package manifest was touched. The adapter is not imported by any other module yet.

## 2. Public API

```js
import {
  PROJECT_HEALTH_ADAPTER_SCHEMA,                 // 'shall.projectHealthAdapter.v1'
  PROJECT_HEALTH_ADAPTER_VERSION,                // 1
  PROJECT_HEALTH_ADAPTER_INPUT_SCHEMA,           // 'shall.projectHealthAdapter.input.v1'
  PROJECT_HEALTH_ADAPTER_PROVENANCE_SCHEMA,      // 'shall.projectHealthAdapter.provenance.v1'
  PROJECT_HEALTH_ADAPTER_SOURCES_SCHEMA,         // 'shall.projectHealthAdapter.sources.v1'
  PROJECT_HEALTH_ADAPTER_SOURCES_VERSION,        // 1
  PROJECT_HEALTH_INTEGRATION_SETTINGS_KEY,       // 'v7.lifecycle.integration.state'
  PROJECT_HEALTH_INTEGRATION_STATE_SCHEMA,       // 'shall.v7Lifecycle.integration.state.v1'
  PROJECT_HEALTH_INTEGRATION_STATE_VERSION,      // 1
  PROJECT_HEALTH_INTEGRATION_QUEUE_SCHEMA,       // 'shall.integrationQueue.state.v1'
  PROJECT_HEALTH_INTEGRATION_QUEUE_VERSION,      // 1
  PROJECT_HEALTH_LIFECYCLE_SETTINGS_PREFIX,      // 'v7.lifecycle.run.'
  PROJECT_HEALTH_LIFECYCLE_SCHEMA,               // 'shall.v7Lifecycle.run.v1'
  PROJECT_HEALTH_LIFECYCLE_VERSION,              // 1
  PROJECT_HEALTH_PERSISTED_DIMENSIONS,           // ['checks','risks','delivery','ownership']
  PROJECT_HEALTH_UNBACKED_DIMENSIONS,            // ['ci','dependencies','coverage','security']
  PROJECT_HEALTH_DEFAULT_LIMITS,                 // { promptRuns:25, verificationFindings:200, proactiveFindings:200, lifecycleRuns:200, deliveries:200 }
  PROJECT_HEALTH_ADAPTER_LIMITATIONS,            // frozen string[] — the honesty limits below
  ProjectHealthAdapterError,                     // .name='ProjectHealthAdapterError', .code='project_health/...'
  mapProjectHealthInput,                         // (sources, options?) -> frozen { schema, version, readOnly, input, provenance, limitations }
  buildProjectHealthBundle,                      // (sources, options?) -> frozen { schema, version, readOnly, report, provenance, limitations }
  loadProjectHealthSources,                      // (db, projectId, options?) -> frozen shall.projectHealthAdapter.sources.v1
  assessProjectHealthFromSqlite,                 // (dbPath, projectId, options?) -> frozen bundle
} from './apps/local-runtime/src/projectHealthAdapter.js';
```

### 2.1 Call sequence

1. `loadProjectHealthSources(db, projectId, limits?)` — read SELECT-only evidence from an existing `node:sqlite` handle (the caller is expected to have opened it `{ readOnly: true }`, e.g. `new DatabaseSync(path, { readOnly: true })`).
2. `mapProjectHealthInput(sources, options?)` — pure mapping to the evaluator's input plus provenance/limitations. No I/O, no clock.
3. `buildProjectHealthBundle(sources, options?)` — maps and calls `evaluateProjectHealth(input, options)`. The evaluator's options pass through unchanged: `{ now?, clock?, policy?, previous?, sensitiveMarkers? }` plus the core's top-level policy fields. The evaluator enforces the injected clock: missing `now`/`clock` throws `ProjectHealthError('missing_clock')`; it is never defaulted to `Date.now()`.
4. `assessProjectHealthFromSqlite(dbPath, projectId, options?)` — `new DatabaseSync(dbPath, { readOnly: true })` → load → map → evaluate → close (`finally`). It never writes and leaves the database file bytes unchanged.

Loader-only limit options: `{ promptRuns?, verificationFindings?, proactiveFindings?, lifecycleRuns?, deliveries? }` (positive integers 1–5000; invalid values throw `project_health/invalid_options`). Limits default to `PROJECT_HEALTH_DEFAULT_LIMITS`. The same options object is passed to the evaluator, which ignores those adapter-only keys.

### 2.2 `ProjectHealthAdapterError.code` values

`project_health/invalid_db`, `project_health/invalid_db_path`, `project_health/sqlite_open_failed`, `project_health/sqlite_read_failed`, `project_health/invalid_project_id`, `project_health/project_not_found`, `project_health/invalid_sources`, `project_health/invalid_options`, `project_health/invalid_integration_state`.

Core evaluator errors (`ProjectHealthError`: `missing_clock`, `invalid_clock`, `invalid_policy`, `invalid_previous`, `previous_digest_mismatch`, …) propagate unchanged from `buildProjectHealthBundle`/`assessProjectHealthFromSqlite`.

## 3. Persisted sources → evaluator sections

Only these real persisted sources are read. Everything else is omitted (unknown). Every source row is selected with explicit columns; free-text bodies are never selected.

| Health section | Persisted source (real schema) | What is copied (content-free) |
|---|---|---|
| `project` | `projects` + `workspaces`; first `repositories` row by id | `projects.id`, `projects.name`; `repositories.owner/name` as `owner/name`, `default_branch`; no URL, path, description or status is copied into the input |
| `ownership` | `org_members m JOIN users u ON u.id=m.user_id WHERE m.org_role='org_owner'` for the project workspace's `org_id` | `users.id`, `users.display_name`, `active = (users.status='active' AND users.role='org_owner')`; evaluator role is `'owner'`. This is the same owner relation `workspaceLifecycle` requires (active `org_owner`). No email/token is read |
| `checks` (prompt runs) | `prompt_runs` for `project_id`, latest `promptRuns` (25) by `COALESCE(completed_at, updated_at, started_at, created_at) DESC, id DESC` | `id/status/created_at/started_at/completed_at/updated_at` only. Mapped to mandatory execution checks named `prompt_run:<id>`. `prompt_text`, `title`, `output_text`, `error`, `steps_json`, `context_json`, `metadata_json` are never selected |
| `checks` (integration) | project-scoped lifecycle integration state (`workforce_settings['v7.lifecycle.integration.state']`) queue candidates for the project's queue targets | latest check-bearing candidate per target: `integrated.checks` (at `verifiedAt`) or failed `validation.stage='combined_checks'` checks (at `validation.at`), plus missing required check names. Only check `name` + `passed` + timestamp are copied; `message` (may contain output) is stripped by the loader |
| `checks` (lifecycle) | persisted lifecycle run document `delivery.checks` for `status:'delivered'` | only `name`/`passed`; used as that target's check evidence when newer than the queue candidate's evidence |
| `risks` | `verification_findings` joined to `verification_runs` for the project where `f.status IN ('open','fixed')`; `proactive_findings` where `status IN ('open','acknowledged','snoozed')` | finding `id`, stored `severity`, stored `status` (verification `fixed` is mapped to open because it still awaits independent verification; `verified`/`accepted_risk`/`resolved`/`dismissed` are never loaded); `created_at` (verification) or `first_detected_at`/`created_at` (proactive); proactive `owner` text when stored. Titles/details/summaries/evidence are never selected |
| `delivery` | delivered lifecycle run documents (`status:'delivered'` and `delivery.status:'delivered'`) and integration queue candidates for the project's targets: `integrated` → passed; `conflict` → failed | `runId` / `candidateId`, `integratedSha` / `candidateSha`, `deliveredAt`/`verifiedAt`/`validation.at`/`updatedAt`. Lifecycle delivered is passed only when `integratedSha === verifiedRefSha` and it is a full 40/64-hex sha; otherwise `unknown`. Integrated candidates already represented by the same integratedSha as a lifecycle delivery are deduped |
| `ci` | **none persisted** | section omitted → `ci_evidence_missing` unknown. Never derived from prompt runs or integration checks |
| `dependencies` | **none persisted** | section omitted → `dependency_evidence_missing` unknown. No package file or network audit is read |
| `coverage` | **none persisted** | section omitted → `coverage_missing` unknown. No percentage is inferred |
| `security` | **none persisted** | section omitted → `security_evidence_missing` unknown. No posture, finding count, secret-scan outcome or security finding is inferred |

### 3.1 Prompt run status mapping (execution checks, not CI)

`prompt_runs.status` → evaluator check `outcome`:

| persisted status | outcome | evaluator effect (mandatory check) |
|---|---|---|
| `completed` | `passed` | healthy when fresh |
| `failed` | `failed` | `mandatory_check_failed` blocker → unhealthy |
| `blocked` | `failed` | `mandatory_check_failed` blocker → unhealthy (a blocked run did not complete) |
| `queued`, `running`, `waiting` | `pending` | `mandatory_check_pending` unknown |
| `cancelled` | `skipped` | evaluator treats a skipped mandatory check as pending/unknown |
| anything else (direct sources only; the schema CHECK prevents it in SQLite) | `unknown` | `check_status_unknown` unknown |

Each check gets `id`/`name = prompt_run:<id>`, `mandatory: true`, `completedAt = completed_at` (when present) and `observedAt = updated_at ?? started_at ?? created_at`. The evaluator's freshness policy decides stale/undated/future. Old prompt runs outside the limit are not evaluated; non-terminal states are not guessed.

> **Note (semantics):** these are work-execution outcome checks, clearly named `prompt_run:<id>`. They are **not** CI workflows or test results. A failing prompt run is treated as a failing mandatory check because the runtime stores no separate CI/check table. The limitation is repeated in every bundle.

### 3.2 Integration queue target matching and "latest"

A queue target is `integrationTargetKey({ repository, targetBranch })` = `<normalized repository>#<branch>`. The adapter only considers targets it can name from the project's persisted data:

- each project lifecycle run's `integration.repository` + `integration.targetBranch`;
- project-scoped `bindings[*].repository` + `targetBranch` (bindings are kept only when the runId belongs to a loaded lifecycle run of this project; loader filters before returning);
- each project `repositories` row: `local_path`, `url`, `owner/name` × `default_branch` (invalid forms are ignored, never guessed).

Queues are selected only when their `key` (or normalized `target`) equals one of those targets. Queues of other repositories/projects are excluded by the loader. If no target can be named, no integration queue evidence is used.

For each relevant target, the adapter chooses the **latest check-bearing evidence** (by parsed timestamp, then stable candidate id):
1. an `integrated` candidate with `integrated.checks` at `integrated.verifiedAt`;
2. or a failed candidate with `validation.status='failed' && validation.stage='combined_checks'` with `validation.checks` at `validation.at`;
3. plus a delivered lifecycle run's `delivery.checks` (at `deliveredAt`/`verifiedAt`) when it is newer.

All checks from the winning evidence are mapped with `id`/`name` = persisted check name (`criterion:<runId>:<taskId>:<criterionId>`), `mandatory:true`, `outcome = passed===true ? 'passed' : passed===false ? 'failed' : 'unknown'`, `completedAt = evidence timestamp`. For failed combined checks, `validation.missingRequiredChecks` are added as failed mandatory checks; if the validation is failed but no mapped/missing check is failed, one synthetic `integration_validation:<candidateId>` failed check is added. Older check-bearing candidates for the same target are superseded (latest-per-target), mirroring "latest CI run per workflow".

### 3.3 Delivery record mapping

- Lifecycle delivered doc → `{ id: 'lifecycle_delivery:<runId>', version: integratedSha, outcome: 'passed' | 'unknown', completedAt: deliveredAt ?? verifiedAt }`. Outcome passes only with a full 40/64-hex `integratedSha` equal to `verifiedRefSha`.
- Integration candidate `status:'integrated'` with `integrated` → `{ id:'integration_candidate:<candidateId>', version: integrated.integratedSha ?? candidateSha, outcome:'passed', completedAt: integrated.verifiedAt ?? updatedAt }`. Skipped when its sha is already represented by a lifecycle delivery.
- Integration candidate `status:'conflict'` → `{ id:'integration_candidate:<candidateId>', version: candidateSha, outcome:'failed', completedAt: validation.at ?? updatedAt }` — a failed delivery attempt.
- `queued`/`integrating`/`rejected` candidates and ordinary prompt completions are not deliveries.
- `input.delivery = { deliveries: [...] }` is supplied whenever a delivery source was available (a lifecycle list was queried, or an integration state exists), even when the list is empty → the core reports `no_recent_delivery` (warning). If neither source exists, `delivery` is omitted → `delivery_evidence_missing` (unknown).
- Records are sorted by completion time desc then id and limited to `sources.limits.deliveries` (default 200). The evaluator's `deliveryWindowDays` decides recency and `recent_delivery_failed`.

### 3.4 Risk mapping details

- Verification findings: `id = verification_finding:<finding.id>`, `status:'open'`, stored `severity` (missing/invalid severity is passed as missing/raw text → evaluator `risk_severity_unknown`, never assumed low), `openedAt = created_at`. No owner is persisted on verification findings, so a high/critical one produces `risk_owner_missing`; no owner is invented.
- Proactive findings: `id = proactive_finding:<finding.id>`, `status:'open'`, stored `severity`, stored `owner` only if non-empty, `openedAt = first_detected_at ?? created_at`.
- A source array present but empty is `risks: []` — the evaluator's documented "supplied and there are none" (healthy risk dimension). A missing (`null`/undefined) source array is omitted → `risk_evidence_missing` unknown. The loader returns `[]` for a readable table with no rows and `null` + `unavailable` entry when a table cannot be read.
- `fixed` verification findings remain open here because `HealthService.diagnose` counts `open` + `fixed` as still awaiting independent verification; `verified` and `accepted_risk` do not block.

### 3.5 What is intentionally NOT used

- **`audit_events`**: `HealthService.diagnose` is computed transiently (not persisted), and the `health.repair_*` audit rows record plan/apply/result/rollback of an explicit repair — not current project health. They are not read.
- **`HealthService.diagnose` live checks**: live PRAGMA/backup/lease checks are not persisted snapshots and would need a wall-clock/DB probe; this adapter has no clock and does not call the service. It maps their persisted equivalents where they exist (failed/blocked prompts, open verification findings, high/critical proactive findings, delivered integrations).
- **ContextManager state (`v7.context.state.v1`)**: no project health evidence (quality is a separate core). Not read.
- **Plugin health probes**: in-memory (localhost adapter probes), not persisted; not read.
- **`work_items`, `challenge_reviews`, `checkpoints`, `goals`**: not used in this slice; they mix backlog/review/planning data with no direct health semantics. Documented limitations rather than guessed mapping.

## 4. Sources snapshot (`shall.projectHealthAdapter.sources.v1`)

`loadProjectHealthSources(db, projectId, options?)` returns a deeply frozen, project-scoped, content-free snapshot:

```js
{
  schema: 'shall.projectHealthAdapter.sources.v1', version: 1, projectId,
  project: { id, name, workspaceId, status },
  repositories: [{ id, owner, name, url, defaultBranch, localPath }],
  owners: [{ id, name, active }],
  promptRuns: [{ id, status, createdAt, startedAt, completedAt, updatedAt }] | null,
  verificationFindings: [{ id, runId, severity, status, createdAt }] | null,
  proactiveFindings: [{ id, severity, status, owner, openedAt }] | null,
  lifecycleRuns: [{ runId, status, updatedAt,
    delivery: { status, integratedSha, verifiedRefSha, deliveredAt, verifiedAt, candidateId, checks:[{name,passed}] } | null,
    integration: { candidateId, repository, targetBranch } | null }] | null,
  integrationState: { schema, version, queue:{schema,version,queues:{...candidate projection...}}, bindings:{runId:{runId,repository,targetBranch,candidateId}} } | null,
  unavailable: ['promptRuns', 'owners', ...], // optional tables that could not be read
  limits: { promptRuns, verificationFindings, proactiveFindings, lifecycleRuns, deliveries },
  truncated: { promptRuns, verificationFindings, proactiveFindings, lifecycleRuns },
  unreadable: { lifecycleRuns, lifecycleRunsOtherProject },
}
```

- `null` means a source could not be read/queried (absent), `[]` means the source was read and has no rows. `unavailable` names the optional queries that failed (so the mapper can add a provenance note); an unavailable source is never an empty healthy list.
- Lifecycle docs are read from `workforce_settings WHERE key LIKE 'v7.lifecycle.run.%'`; the loader validates `schema/version/runId` and `doc.projectId === projectId`, ignores other-project docs (counted in `unreadable.lifecycleRunsOtherProject`), counts unreadable/corrupt docs (`unreadable.lifecycleRuns`), maps only `runId/status/updatedAt/delivery/integration`, sorts by `updatedAt` desc then runId and slices to `lifecycleRuns`.
- The integration document is read from `workforce_settings['v7.lifecycle.integration.state']`. Schema/version/shape are validated; malformed JSON or an unsupported shape throws `project_health/invalid_integration_state` (fail closed). The returned view is project-scoped: bindings are filtered to the project's lifecycle runIds, queues are filtered to the computed targets, and candidates are stripped to `id/status/candidateSha/enqueuedAt/updatedAt/integrated{integratedSha,candidateSha,baseSha,verifiedAt,checks}/validation{status,stage,at,reportedPass,checks,missingRequiredChecks}`. `title`, `changedFiles`, `author`, events, messages and outputs are dropped.
- If a repository row exists but `repositories` cannot be read, `unavailable` includes `repositories`. Missing optional tables don't throw; the main `projects`/`workspaces` read failing throws `project_health/sqlite_read_failed`; unknown `projectId` throws `project_health/project_not_found`.
- No source object is mutated; the bundle/mapper outputs are deep-frozen.

### 4.1 Provenance (`shall.projectHealthAdapter.provenance.v1`)

```js
{
  schema: 'shall.projectHealthAdapter.provenance.v1', version: 1, readOnly: true,
  projectId: '<redacted id or null>',
  sections: {
    project, ci, checks, risks, delivery, dependencies, coverage, security, ownership
    // each: { supplied: boolean, reason: null|'not_persisted'|'source_unavailable'|'no_rows', sources: string[] }
  },
  observed: {
    repositories: number|null,
    owners: { rows: number|null, active: number|null },
    promptRuns: { rows, checks, byStatus: {completed,failed,blocked,queued,running,waiting,cancelled,other}, truncated },
    verificationFindings: { rows, truncated },
    proactiveFindings: { rows, truncated },
    lifecycleRuns: { rows, truncated, unreadable },
    integration: { integrationTargets, integrationQueues, integrationCandidates, integrationCheckSets, lifecycleCheckSets },
    deliveries: { rows, truncated },
  },
  notes: string[],   // dynamic notes: unavailable source names, truncation, unreadable lifecycle count
}
```

The bundle also has top-level `limitations` = `PROJECT_HEALTH_ADAPTER_LIMITATIONS` (constant; see §7). Provenance contains counts only — no owner names, project names, titles, URLs, check names or ids. `sections.*.supplied` is `false` for all four unbacked dimensions with `reason: 'not_persisted'`.

## 5. Report and bundle

`buildProjectHealthBundle(sources, options?)` returns:

```js
{
  schema: 'shall.projectHealthAdapter.v1', version: 1, readOnly: true,
  report: { ...deeply frozen shall.projectHealth.v1 DTO from evaluateProjectHealth(...) },
  provenance: { ...provenance above... },
  limitations: [...PROJECT_HEALTH_ADAPTER_LIMITATIONS],
}
```

`report` is the evaluator's own DTO (schema `shall.projectHealth.v1`, digest, dimensions, reasons, nextActions, freshness, redaction, access). The bundle deliberately does **not** include the mapped input or source snapshot; use `mapProjectHealthInput` when the intermediate input is needed. The evaluator receives only the mapped sections (`project`, `owners`, and whichever of `checks`/`risks`/`delivery` had real evidence); `ci`, `dependencies`, `coverage` and `security` are never supplied.

## 6. Honesty / safety evidence

- **Read-only SQL**: all statements are `SELECT` (`projects`/`workspaces`, `repositories`, `org_members`+`users`, `prompt_runs`, `verification_findings`+`verification_runs`, `proactive_findings`, `workforce_settings` lifecycle prefix and integration key). No INSERT/UPDATE/DELETE/DDL. `assessProjectHealthFromSqlite` opens `new DatabaseSync(dbPath, { readOnly: true })` and closes in `finally`. A test wraps `prepare()` and asserts every SQL string starts with `SELECT`; a second test hashes the DB file (and every sidecar file) before/after both `loadProjectHealthSources` and `assessProjectHealthFromSqlite` and asserts no file was created/changed.
- **Content-free**: `prompt_text`, `title`, `output_text`, `error`, `steps_json`, `verification_runs.title`, `verification_findings.title/detail/reproducible_evidence`, `proactive_findings.title/summary/evidence_json`, candidate `title`/`changedFiles`/messages and check `message` are never selected or copied. Tests inject unique sentinels into each of these columns and assert they are absent from the source snapshot and from the serialized bundle.
- **Redaction**: project names and owner display names pass through the evaluator's `redactSecrets`; tests place a `ghp_…`-shaped token in owner display_name and `password=…` in project name and assert they are absent from the bundle while `report.redaction.applied === true` and `[REDACTED]` appears. The adapter's provenance uses `redactSecrets` for `projectId` and never echoes labels.
- **Injected clock only**: no `Date.now`, bare `new Date(`, timers, teardown, randomness, `process`, `fetch`, fs/net/child_process import. All timestamps are persisted strings; the only time parsing is `Date.parse`. The evaluator's `now`/`clock` is mandatory and called once by the evaluator (test `now` vs `clock` produces the same digest; missing clock throws `ProjectHealthError missing_clock`).
- **No invented facts**: no CI/coverage/security/dependency evidence is synthesized. Unknown/absent status stays `unknown`. Verification `fixed` stays open because it is not independently verified. No owner is invented for ownerless findings. Severity is the stored value; unknown severities remain unknown in the evaluator.
- **Determinism**: mapping and evaluation are deterministic; the same snapshot + injected clock yields identical JSON and digest; re-ordering relevant reads is deterministic (loader sorts; evaluator sorts arrays). Input snapshots and documents are not mutated.

## 7. Limitations (constant, returned in every bundle)

1. CI is not persisted — `ci` omitted → unknown; no CI result inferred.
2. Dependency inventory/vulnerability audits are not persisted — `dependencies` omitted → unknown.
3. Coverage is not persisted — `coverage` omitted → unknown.
4. Security posture/findings/secret-scan results are not persisted — `security` omitted → unknown.
5. Ownership is active org-owner membership of the project workspace organization, not a per-project accountable-owner assignment (no such column exists).
6. Prompt-run outcomes map to mandatory execution checks `prompt_run:<id>` — work-execution outcomes, not CI/test results; only the latest `promptRuns` (25) by activity are evaluated.
7. Integration checks are latest-per-target exact-commit combined checks (or newer delivered lifecycle check evidence), not a continuous test suite; only name/passed/timestamp are copied.
8. Risks are open/fixed verification findings + active proactive findings only; their titles/summaries/evidence are never copied; missing owner stays missing.
9. Delivery is persisted lifecycle delivered docs + integrated queue candidates + conflicted candidates as failed attempts; rejected candidates and ordinary prompt completions are not deliveries.
10. Audit events / transient health diagnoses / ContextManager state / plugin health probes are not health evidence and are not read.
11. No wall clock is read; the evaluator decides freshness/recency from the injected clock.
12. Read-only: no execution, no writes, no authorization grant; next actions are descriptors only.

Additional scope limits not in the constant list:

- **No wiring.** This slice is not imported by `app.js`, has no HTTP route/UI/selector, no `index.js` export, no scheduler and no persistence/history. The Lead still owns a route/UI consumer and an authorized project selector.
- **Project-scoped input is the caller's responsibility.** `loadProjectHealthSources` reads one project by id (projects/repositories/prompt_runs/verification_runs/proactive_findings/filtered lifecycle docs). If you call `mapProjectHealthInput` with your own sources snapshot, the `integrationState` must already be scoped to that project (as the loader does); project arrays are otherwise trusted as supplied.
- **Snapshots are read sequentially without a transaction/lock.** A concurrent writer could change rows between SELECTs; no consistency snapshot, repeatable-read transaction or locking is taken. The loader does not modify the database (WAL/journal setup is left to the caller).
- **Lifecycle parsing tolerates corrupt rows by skipping them.** Invalid lifecycle JSON/schema/wrong key is counted in `sources.unreadable.lifecycleRuns` and skipped (never treated as healthy); a malformed integration-state document fails closed instead. `unreadable.lifecycleRunsOtherProject` counts valid docs that belong to another project.
- **Limits are hard caps.** `promptRuns` (25), `verificationFindings`/`proactiveFindings` (200 each), `lifecycleRuns` (200), `deliveries` (200). Older records are not evaluated; the provenance `truncated` flags/notes say so. Larger limits are caller-configurable up to 5000.
- **No `ci`/`dependencies`/`coverage`/`security` supplementation hook** exists in this slice. If another collector later supplies those, it should add an explicitly labelled observation path rather than have this adapter invent them.
- **Diagnosis-derived checks such as stale running leases are not mapped** (they require comparing `lease_expires_at` to the current clock, and the adapter is clock-free). The core evaluator's freshness handles evidence ages; operational lease health remains a live `HealthService.diagnose` concern.
- **Digest is unkeyed SHA-256** from the core evaluator (integrity aid, not a signature); no tamper-evident store is added here.
- **No mutation or auto-fix** — no repair/approval endpoint is called, no next action is executed.

## 8. Tests / evidence

Focused command run from the worktree (Node v24.15.0, 2026-12-23):

```bash
node --test apps/local-runtime/test/v7-p108-project-health-adapter.test.js
# tests 19 · pass 19 · fail 0 · skipped 0
```

Fixtures apply the **real 67 migrations** to a temp SQLite file (`packages/shall-store/src/migrate.js`; WAL is set for the migration then restored to DELETE so the read-only byte assertion sees exactly one file), then insert real-shaped rows into `tenants`, `organizations`, `workspaces`, `org_members`, `users`, `projects`, `repositories`, `prompt_runs`, `verification_runs`, `verification_findings`, `proactive_findings` and real `workforce_settings` JSON for lifecycle runs (`shall.v7Lifecycle.run.v1`) and the integration state (`shall.v7Lifecycle.integration.state.v1`). No server, network, provider, git operation or real owner data is touched.

| # | Test | What is asserted |
|---|---|---|
| 1 | adapter exports | schema constants, persisted/unbacked dimension partition, default limits, frozen honesty limits |
| 2 | map: empty sources | all sections unsupplied/unknown, `owner_missing`, exact reason order, never healthy; deep-frozen output; source not mutated; unused unbacked dims never claimed |
| 3 | explicit empty vs missing risks | `verificationFindings: [], proactiveFindings: []` → supplied `risks: []`; missing arrays stay unknown |
| 4 | sqlite project + active org owner only | real loader snapshot; ownership healthy, risks explicit none, checks unknown; only the four unbacked dimensions absent (`not_persisted`); overall **unknown**, never healthy; frozen source |
| 5 | failed prompt run | maps two prompt runs to execution checks (`run-good` passed, `run-bad` failed) → `mandatory_check_failed`, unhealthy high, failing id `prompt_run:run-bad`; provenance counts/byStatus; prompt bodies/titles/output/error absent |
| 6 | prompt status normalization | blocked → failing (unhealthy), waiting → pending unknown, cancelled → skipped/pending, direct unknown status → `check_status_unknown` |
| 7 | critical verification finding | critical open finding → `critical_risk_open` unhealthy critical, openCritical ids; verified/accepted_risk cards ignored; `risk_owner_missing`; sentinel title/detail/summary absent; provenance risk sources |
| 8 | fixed / validated findings | verification `fixed` still counts as open high; verified/accepted_risk ignored; open+snoozed proactive active (3 open), resolved/dismissed excluded; critical/high reasons; stored proactive owner carried; risk title = id |
| 9 | owner missing / inactive | empty org_members → `owner_missing`, owner null, ownership unhealthy; suspended org owner → active false, same blocker; provenance counts show active 0 |
| 10 | integration queue checks/delivery | real target key + queue candidate projection; latest integrated candidate's two passed checks supersede older failed candidate; integrated sha is a recent delivery; failing combined check + missing required check → two failed mandatory checks (unhealthy) and failed delivery (recent delivery failure); check message/title absent |
| 11 | delivered lifecycle run | delivered lifecycle doc without integration state → `delivery.checks` supplies checks (one failed), delivery version sha; other-project lifecycle doc excluded via projectId; provenance rows; sentinels absent |
| 12 | foreign queue ignored | integration queue for another repository contributes no checks/delivery; checks missing unknown |
| 13 | limits/truncation | `promptRuns:2` returns newest two, truncated flag/notes, provenance rows; `0`, non-integer, string limits fail typed |
| 14 | secret/content-free | loader snapshot and bundle contain none of 9 content sentinels; `ghp_`-shaped owner name and `password=` project name are redacted by the evaluator (`redaction.applied`, `[REDACTED]`); provenance has no labels |
| 15 | read-only bytes | `prepare()` spy sees only SELECT (>=6 queries); `assessProjectHealthFromSqlite` equals direct bundle/digest; DB and sidecar file set + SHA-256 hashes unchanged before/after |
| 16 | fail-closed | invalid db/dbPath/project/sources/options throw typed adapter errors; missing clock/invalid clock are core `ProjectHealthError` codes; `now` vs Date-returning clock agree, clock called once |
| 17 | corrupt integration/lifecycle | invalid integration JSON/shape throws `invalid_integration_state`; two corrupt lifecycle docs counted `unreadable.lifecycleRuns` and skipped, provenance note, never healthy |
| 18 | determinism/purity | same sources+clock byte-identical digest/frozen nested reports; sources unmutated; adapter source scan: no wall clock, randomness, fetch, timers, process, fs/net import, statement `.run/.exec`, mutating SQL; `readOnly: true` open present |
| 19 | lifecycle binding target | with no repositories row, a project lifecycle binding names its queue target (`example.test/acme/binding-only#release`); the matching conflicted candidate supplies a failed mandatory check + recent failed delivery; check message absent |

### Full checks

Observed in this worktree on 2026-12-23 (Asia/Dubai), Node v24.15.0:

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-p108-project-health-adapter.test.js` | **19 tests · 19 pass · 0 fail · 0 skipped** |
| `npm test --workspace=@shall/local-runtime` | **1591 tests · 1537 pass · 0 fail · 54 skipped · 0 cancelled** (152.1 s) |
| `npm test` (repo root, all 26 workspaces) | **3613 tests · 3557 pass · 0 fail · 56 skipped · 0 cancelled**; exit 0 |
| `npm run secret-scan` | **passed: 1607 tracked text files, 0 findings** (current tree only; re-run after this doc edit) |

The runtime/full-suite runs rewrite the known unrelated timestamp-churn fixture `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was reverted with `git checkout --` and is not part of this commit. No servers, watchers or background jobs are left running.

One intermediate package rerun happened while several other swarm workers were running full suites (61 concurrent test processes) and hit two transient, unrelated failures: `v64-owner-migration.test.js` (`fetch failed / ECONNRESET`) and `v7-p001-real-evidence.test.js` (`the existing prompt scheduler did not become idle`). Both passed in isolation after the load dropped (`1/1` each) and the final clean package + full-suite reruns above passed with zero failures. Neither test file, app code they exercise, nor any related file was modified by this slice.

## 9. Handoff

- Lead: review + merge only the three NEW files; wire after merge (owner-only project selector + bundle render) if desired. No shared file was edited, no merge/push performed by this worker.
- Suggested next integration: load with `assessProjectHealthFromSqlite(dbPath, projectId, { now, clock })` or inject a `previous` DTO for trend; surface `report.status`/`reasons`/`nextActions` plus `limitations` prominently. Until CI/dependencies/coverage/security collectors exist, the report can never be healthy by design: it will stay unknown or unhealthy/degraded.
- If a later slice adds persisted CI/coverage/security/dependency evidence, extend this adapter's loader with explicit sources and provenance reasons; do not silently reinterpret prompt runs or integration checks as those dimensions.
