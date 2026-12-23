# V7.1 P1-08 — persisted projects + authorized manifest observations → project dependency graph adapter

**Status:** **BUILT · FIXTURE_TESTED** — read-only SQLite adapter and tests only. No `app.js`/HTTP/UI/schema/`index.js`/package-manifest change, no persistence write, no scheduler, no automatic remediation, no runtime import. The adapter is not imported anywhere yet.
**Branch:** `swarm/v71-p108-graph-runtime-adapter` · **Base:** `d73d848ff3b15665d49a4e3d6058e7f3a915cefa` · **Worktree:** `.worktrees/worker-383-graph-adapter`
**Task ID:** SW-383/P1-08 · **Timeline:** `tree-5b69afa374319480` (no per-task leaf ID was supplied in the assignment)
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Directive anchors:** `docs/implementation/workstreams/v71-p108-project-graph.md`; `packages/shall-product/src/projectDependencyGraph.js`; `packages/shall-product/src/projectHealth.js` (`redactSecrets`); `packages/shall-product/src/onboardingDiscovery.js` (npm name/version safety conventions); `packages/shall-store/migrations/0001_init.sql` (`projects`, `workspaces`, `repositories`); `packages/shall-store/migrations/0007_project_repo.sql` (`projects.repo_url`, `projects.repo_path`).

> **Read-only boundary:** this slice maps persisted projects/workspaces/repositories plus caller-supplied per-project package.json / contract observations for **authorized** projects into the existing pure `buildProjectDependencyGraph` / `assessProjectDependencyGraphChange` core. It never writes a database row, never mutates its inputs, never reads the wall clock, never reads a repository or URL, and never executes a merge, test or rollback. Every recommendation remains a descriptor (`automatic:false`, `executesActions:false`).

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `apps/local-runtime/src/projectGraphAdapter.js` | NEW — read-only SQLite loader (ID-only authorization before content), allowlisted package/contract observation parser, pure mapper, provenance/limitations, graph + change-impact bundles and SQLite convenience entry points |
| `apps/local-runtime/test/v7-p108-project-graph-adapter.test.js` | NEW — 17 `node:test` tests on temp SQLite files created by the real 67 migrations: scope/restriction precedence, redaction/content-free output, shared-contract impact, safe/unsafe rollback, injected-clock staleness, unauthorized exclusion, missing manifest unknowns, read-only byte equality |
| `docs/implementation/workstreams/v71-p108-project-graph-adapter.md` | NEW — this handoff |

No `app.js`, route, migration/schema, `index.js`, UI/client, scheduler, `projectDependencyGraph.js`, `projectHealth.js`, `package.json` or other existing file was touched. The adapter is not imported by any other module yet.

> **No dependency tables exist.** After the real 67 migrations the runtime persists `projects`, `workspaces` and `repositories` only; there is no package.json, dependency or contract table. Package/contract evidence therefore exists only when the caller supplies it per authorized project. Nothing is inferred from repository URLs, names, paths, git state or the network.

## 2. Public API

```js
import {
  PROJECT_GRAPH_ADAPTER_SCHEMA,             // 'shall.projectGraphAdapter.v1'
  PROJECT_GRAPH_ADAPTER_VERSION,            // 1
  PROJECT_GRAPH_ADAPTER_SOURCES_SCHEMA,     // 'shall.projectGraphAdapter.sources.v1'
  PROJECT_GRAPH_ADAPTER_INPUT_SCHEMA,       // 'shall.projectGraphAdapter.input.v1'
  PROJECT_GRAPH_ADAPTER_PROVENANCE_SCHEMA,  // 'shall.projectGraphAdapter.provenance.v1'
  PROJECT_GRAPH_ADAPTER_CHANGE_SCHEMA,      // 'shall.projectGraphAdapter.change.v1'
  PROJECT_GRAPH_ADAPTER_SECTIONS,           // frozen ['dependencies','devDependencies','peerDependencies','optionalDependencies']
  PROJECT_GRAPH_ADAPTER_UNKNOWNS,           // frozen token vocabulary (see §7)
  PROJECT_GRAPH_ADAPTER_LIMITATIONS,        // frozen string[] — the honesty limits in §10
  ProjectGraphAdapterError,                 // .name='ProjectGraphAdapterError', .code='project_graph/...'
  projectGraphProjectNodeId,                // (projectId) -> 'project:<projectId>'
  projectGraphContractNodeId,               // (projectId, contractKey) -> 'contract:<enc(projectId)>:<enc(contractKey)>'
  loadProjectGraphSources,                  // (db, scope) -> frozen sources snapshot
  mapProjectGraphInput,                     // (sources, observations) -> frozen { schema, version, readOnly, input, provenance, limitations }
  buildProjectGraphBundle,                  // (sources, observations, options?) -> frozen { graph, provenance, limitations, ... }
  assessProjectGraphChangeBundle,           // (sources, observations, change, options?) -> frozen { graph, impact, provenance, limitations, ... }
  buildProjectGraphFromSqlite,              // (dbPath, scope, observations, options?) -> frozen graph bundle
  assessProjectGraphChangeFromSqlite,       // (dbPath, scope, observations, change, options?) -> frozen change bundle
} from './apps/local-runtime/src/projectGraphAdapter.js';
```

### 2.1 Call sequence

1. `loadProjectGraphSources(db, scope)` — selects only allowlisted project/workspace/repository rows from an existing `node:sqlite` handle (the caller is expected to have opened it read-only, e.g. `new DatabaseSync(path, { readOnly: true })`). Returns a deeply frozen `shall.projectGraphAdapter.sources.v1` snapshot. `sources.source === 'sqlite'`.
2. `mapProjectGraphInput(sources, observations)` — pure allowlisted mapping to `{ scope, nodes, edges }` with provenance/limitations. No I/O, no clock.
3. `buildProjectGraphBundle(sources, observations, options?)` — maps and calls `buildProjectDependencyGraph(input, options)`. `options` passes through unchanged: `{ now | clock, staleAfterDays?, policy?: { staleAfterDays } }`. Missing clock throws the core's `ProjectDependencyGraphError` with code `missing_clock`.
4. `assessProjectGraphChangeBundle(sources, observations, change, options?)` — the same graph plus `assessProjectDependencyGraphChange(graph, change, options)`. The core change shape is documented in `v71-p108-project-graph.md` §5; `change.apiNodeId` is a visible node id (e.g. `projectGraphContractNodeId('p-identity', 'orders-api')`). `previousRevision` falls back to the API node's `previousRevision`.
5. `buildProjectGraphFromSqlite(dbPath, scope, observations, options?)` / `assessProjectGraphChangeFromSqlite(dbPath, scope, observations, change, options?)` — open `new DatabaseSync(dbPath, { readOnly: true })`, load → map → build/assess, close in `finally`. They never write.

The same injected `options` object is passed to both core calls in `assessProjectGraphChangeBundle` (a `clock` function is therefore called once by each core call). The adapter itself never reads `Date.now`, a bare `new Date()` or any ambient clock.

### 2.2 `ProjectGraphAdapterError.code` values

`project_graph/invalid_scope`, `project_graph/empty_authorized_scope`, `project_graph/invalid_db`, `project_graph/invalid_db_path`, `project_graph/sqlite_open_failed`, `project_graph/sqlite_read_failed`, `project_graph/invalid_sources`, `project_graph/invalid_observations`, `project_graph/invalid_observation`, `project_graph/duplicate_observation`, `project_graph/duplicate_contract`, `project_graph/conflicting_contract_consumption`, `project_graph/node_id_collision` (internal guard).

Core `ProjectDependencyGraphError` codes (`missing_clock`, `invalid_clock`, `invalid_policy`, `invalid_change`, `unknown_api_node`, …) propagate unchanged from the bundle / SQLite entry points.

## 3. Authorization (scope resolved before content)

`scope` (all optional, at least one allowlist non-empty):

```js
{
  authorizedProjectIds?: string[],
  authorizedWorkspaceIds?: string[],
  authorizedRepoIds?: string[],
  restrictedProjectIds?: string[],
  restrictedWorkspaceIds?: string[],
  restrictedRepoIds?: string[],
}
```

**Resolution model (documented deliberately):** the three allowlist routes are a union. `authorizedProjectIds` authorizes that project; `authorizedWorkspaceIds` authorizes the workspace and the projects in it; `authorizedRepoIds` authorizes the repository's owning project. The **effective project set** is the union of those routes. From it the adapter derives the effective workspace set (explicitly authorized workspaces plus the workspaces of effective projects) and the effective repository set (every repository of an effective project). Because the pure graph core requires every repository-scoped record to carry an allowlisted repository id, the adapter passes the resolved workspace/repository/project ids as the core scope. **Restricted ids always win**: a restricted project is removed even when allowlisted; a restricted workspace removes its projects even when a project/repo route would authorize them; a restricted repository never contributes an allowlist route and never becomes an effective repository. A workspace allowlist whose projects are all restricted still yields a workspace-only graph.

**Two-phase SQLite read:**

1. **ID-only phase** — `SELECT id, workspace_id FROM projects`, `SELECT id FROM workspaces`, `SELECT id, project_id FROM repositories`. These tuples resolve the effective allowlists and the opaque excluded counts. No name, description, URL or path is read yet.
2. **Content phase** — `WHERE id IN (…)` selects only the allowlisted columns for the resolved ids: workspaces `id, name`; projects `id, workspace_id, name`; repositories `id, project_id, provider, owner, name, default_branch`.

**Never selected from SQLite:** `projects.product_name`, `projects.description`, `projects.domain`, `projects.kind`, `projects.status`, `projects.created_at`, `projects.repo_url`, `projects.repo_path`, `projects.template_id`, `projects.template_version`, `projects.queue_last_dispatched_at`; `repositories.url`, `repositories.local_path`, `repositories.created_at`; every other table (`prompt_runs`, knowledge, users/emails, sessions, etc.). Rows outside the effective scope survive only as `sources.excluded.{projects,workspaces,repositories}` aggregate counts (table total minus loaded rows).

**Observations are gated too:** `mapProjectGraphInput` re-derives the authorized project ids from the sources snapshot. An observation for any other project is dropped **before reading any field other than its `projectId`** (array form) or before touching the value at all (object-keyed form). Its content cannot throw, leak or create nodes. A caller-constructed sources object cannot re-introduce an unauthorized row: the mapper filters sources by the scope ids again before using them.

The loader redacts/bounds labels before returning the snapshot, so even the intermediate `sources` object is content-free. The mapper redacts again when composing labels such as `owner/name`.

## 4. Caller-supplied observations (the only package/contract source)

`observations` is `null` / `undefined` (no observations), an array, or a plain object keyed by `projectId` (a declared `projectId` field must match the key). Only authorized-project entries are read. Duplicate observations for one authorized project throw `project_graph/duplicate_observation`.

```js
{
  projectId: 'p-identity',              // authorization gate; array form required
  observedAt?: '2026-12-22T22:00:00.000Z', // when the manifest snapshot was observed
  revision?: '<observed project/repository revision>',
  previousRevision?: '<prior revision>',
  packageJson?: { name, version, dependencies, devDependencies, peerDependencies, optionalDependencies } | '<raw JSON text>',
  contracts?: [{
    key,                                 // safe contract key (see below), unique per project
    kind: 'api_spec' | 'event' | 'schema', // aliases: api/api_spec/contract/openapi, event/events, schema/json_schema/db_schema
    name?, version?, revision?, previousRevision?, observedAt?,
  }],
  consumes?: [{
    ownerProjectId, contractKey,         // aliases: projectId, key
    revision?, observedAt?,
  }],
}
```

**Allowlisted fields only.** Everything else on an observation / packageJson / contract / consume entry is ignored and never copied (e.g. package scripts, env, config, arbitrary notes, contract descriptions).

- `packageJson` may be a plain object or JSON text (≤ 1,000,000 chars). JSON parse failure / non-object → `package_manifest_invalid`. Missing/null → `package_manifest_missing`. Object present but no safe `name` → `package_name_missing`.
- Package names mirror the onboarding-discovery normalizer: `/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i`, trimmed, lowercased, ≤ 214 chars, and must not look like a secret. Invalid names are omitted and counted.
- `packageJson.version` must match the onboarding-discovery safe version spec (`^`, `~`, semver, `workspace:`/`*`/`latest`/`next`); otherwise it becomes `null` and is counted. Dependency **values must be strings**, but the declared range itself is never copied into the graph. A non-string value is omitted and counted.
- Each dependency section is read (`dependencies`, `devDependencies`, `peerDependencies`, `optionalDependencies`); the same dependency in several sections collapses to one edge (runtime > development > peer > optional) and is counted as `duplicateDependencyDeclarations`. Self-dependencies are skipped (`selfDependencies`).
- Contract `key` must match `/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/` and not look like a secret. A duplicate key inside one authorized project throws `project_graph/duplicate_contract`. Invalid kind/key entries are counted in `omitted.contracts` and skipped.
- `consumes` references may point anywhere, but an edge is created **only** when they resolve to a contract declared by an authorized project; otherwise `omitted.unresolvedConsumptions` is incremented and no edge/node is created. Identical duplicate references collapse; conflicting revision/timestamp for the same reference throws `project_graph/conflicting_contract_consumption`.
- Timestamps (`observedAt`) accept a valid date string/number/Date and are normalized to ISO; invalid/missing values become `null` (never `created_at`, never now). `revision` / `previousRevision` are trimmed strings ≤ 200 chars or finite numbers stringified; otherwise `null`.

## 5. Graph mapping

The mapper returns frozen `{ schema, version, readOnly, input: { scope, nodes, edges }, provenance, limitations }`; `buildProjectGraphBundle` passes `input` to the core and returns frozen `{ schema, version, readOnly, graph, provenance, limitations }`; the change bundle adds `impact`.

### 5.1 Nodes (all deterministic, sorted by id)

| kind | node id | fields copied |
|---|---|---|
| `workspace` | `workspace:<workspaceId>` | `workspaceId`, redacted/bounded `name`; `lastValidatedAt:null` |
| `repository` | `repository:<repoId>` | `repoId` (own), project/workspace ids, redacted `owner/name` label; `lastValidatedAt:null` |
| `project` | `project:<projectId>` (`projectGraphProjectNodeId`) | workspace/project ids + primary repoId, redacted `name`, `revision` / `previousRevision` (from the observation), `version` (package version), `lastValidatedAt` (observation time), unknown tokens (§7) |
| `manifest` | `manifest:<projectId>:package.json` | `path:'package.json'`, `version`, `revision`, `lastValidatedAt`; only when a valid packageJson object was observed; `package_name_missing` unknown when no package name |
| `shared_package` | `package:<name>` when exactly one authorized project declares that package name; else `package:<projectId>:<name>` | validated npm `name`, package `version`, observed `revision`, `lastValidatedAt`; external/unowned package nodes are per consumer with `lastValidatedAt:null` |
| contract (`api_spec` / `event` / `schema`) | `contract:<enc(projectId)>:<enc(contractKey)>` (`projectGraphContractNodeId`) | redacted `name`, `version`, `revision`, `previousRevision`, `lastValidatedAt` |

- Every project-scoped node carries `projectId`, `workspaceId` and `repoId = primary repository id` (the lexicographically first authorized repository of that project, or `null` when the project has none / all are restricted). Additional repositories exist as their own repository nodes but have no structural edge. This is the repository reported by impact `affectedRepos` for that consumer.
- Node `owner`/`team`/`testCommands` are absent (core defaults: ownerless, no commands). `unknowns` are present where stated.
- No structural edges are created (no workspace→project, project→repository, project→manifest, or contract-ownership edge). Edges exist **only** from observed dependencies/contracts.

### 5.2 Edges

| edge | id | from → to | record |
|---|---|---|---|
| package dependency | `dependency:<projectId>:<dependencyName>` | `project:<consumer>` → package node | kind `depends_on`; `source:{kind:'package_json', ref:'package.json#<section>'}`; `confidence:'declared'`; `pinnedRevision:null`; `lastValidatedAt: observation.observedAt ?? null` |
| contract consumption | `contract-use:<enc(consumer)>:<enc(owner)>:<enc(contractKey)>` | `project:<consumer>` → contract node | kind `consumes_api` / `consumes_event` / `uses_schema` from the contract kind; `source:{kind:'contract_observation', ref:'contracts#consumes'}`; `confidence:'declared'`; `pinnedRevision: consume.revision ?? null`; `lastValidatedAt: consume.observedAt ?? observation.observedAt ?? null` |

Package-edge unknown tokens added by the adapter: `dev_dependency` / `peer_dependency` / `optional_dependency` (non-runtime section), `external_package` (no authorized project declares that package name), `ambiguous_package_name` (>1 authorized project declares it; the edge targets the per-consumer `package:<projectId>:<name>` node instead of guessing an owner). The core then derives its normal tokens (`pinned_revision_missing`, `validation_missing`, …) from the emitted record.

## 6. Staleness and confidence (honest by construction)

- **Confidence:** every adapter-created edge is `declared`. The adapter never emits `pinned`, `inferred` or an edge with `confidence:'unknown'`. It emits no edge for data it did not observe.
- **`pinnedRevision`:** only from `consumes[].revision`. `package.json` ranges and `packageJson.version` are not pins, so package dependency edges keep `pinnedRevision:null` and the core reports `revision_unpinned` (or `revision_unverifiable`/`revision_mismatch` for contract edges when the contract node revision is missing/differs). A contract consumption with a matching revision and a fresh timestamp is clean.
- **`lastValidatedAt`:** only the caller-supplied observation time. Missing/invalid timestamp stays `null` → core `never_validated` + `validation_missing`; a future timestamp → `validation_in_future`; older than the policy (`staleAfterDays`, default 30) → `validation_expired`. Custom `staleAfterDays` / `policy` options pass through.
- **Injected clock:** no ambient time. `options.now` or `options.clock` is mandatory for the core; omitting both throws `missing_clock`. The same observations evaluated at a later `now` become stale.
- **Structural nodes:** workspace/repository (no validation timestamp exists) and external package nodes (package not observed) have `lastValidatedAt:null` → `stale:true` / `never_validated`. They are never presented as fresh.
- **Missing data is unknown, never healthy/invented:** no observation → `package_manifest_missing` on the project node, no manifest/package/contract nodes and zero edges for that project; invalid JSON → `package_manifest_invalid`; nameless package → `package_name_missing` (observed dependency names may still create edges); unresolved contract reference → no edge. `summary.confidence` counts therefore only declared edges (in the fixture: `pinned:0`, `declared:3`, `inferred:0`, `unknown:0`).

## 7. Unknown-token vocabulary and provenance

`PROJECT_GRAPH_ADAPTER_UNKNOWNS`:

| key | token | attached to |
|---|---|---|
| `manifestMissing` | `package_manifest_missing` | project node (no observation / no packageJson) |
| `manifestInvalid` | `package_manifest_invalid` | project node (invalid JSON / non-object packageJson) |
| `packageNameMissing` | `package_name_missing` | project node and manifest node (safe package name absent) |
| `devDependency` | `dev_dependency` | package dependency edge (devDependencies section) |
| `peerDependency` | `peer_dependency` | package dependency edge (peerDependencies section) |
| `optionalDependency` | `optional_dependency` | package dependency edge (optionalDependencies section) |
| `externalPackage` | `external_package` | package dependency edge to a per-consumer external package node |
| `ambiguousPackageName` | `ambiguous_package_name` | package dependency edge when >1 authorized project declares the package name |

`mapProjectGraphInput` provenance (frozen, no raw content):

```
{
  schema: 'shall.projectGraphAdapter.provenance.v1', version: 1, readOnly: true,
  scope: { projects, workspaces, repositories, excludedProjects, excludedWorkspaces, excludedRepositories },
  observations: { supplied, authorized, excluded, withPackageJson, missingManifest, invalidManifest, projectsWithoutObservation },
  mapped: { nodes, edges, projects, workspaces, repositories, manifestNodes, packageNodes, contractNodes,
            packageDependencyEdges, contractConsumptionEdges },
  omitted: { dependencyNames, dependencyEntries, packageVersions, contracts, consumptions, selfDependencies,
             duplicateDependencyDeclarations, unresolvedConsumptions, conflictingConsumptions, ambiguousPackageNames,
             packageNameMissing },
  notes: [ '…counter-based English notes…' ],
}
```

`observations.excluded` counts supplied entries that could not be attributed to an authorized project (unauthorized id, missing/invalid id, non-object array entry). It never includes their ids or content. `omitted.*` are aggregate counters only — raw omitted values are never copied. `notes` are fixed English templates with numbers.

## 8. Content-free output and redaction

- Only ids, redacted/bounded labels, validated npm names/versions, fixed provenance tokens and numeric counters reach the graph/bundle.
- Every `name`/`version`/`source.ref` label passes through `redactSecrets(value, max)` (`[REDACTED]`, bounded to 160/80/200 chars). Secrets such as `ghp_…` inside a project/workspace/contract name become `[REDACTED]`; the raw token is absent from the sources snapshot, mapped input, graph and provenance. Long labels are capped.
- Package dependency values, package scripts, package config/env, project description/product_name/domain, repository URL/local_path, arbitrary observation fields and contract descriptions are never selected or copied.
- `input.scope` contains only effective authorized id lists and the caller's restricted id lists; core `graph.scope` echoes only effective authorized ids (`restrictedScopeIdsExposed:false`). Unauthorized rows/observations are absent and represented only by opaque aggregate counts (`sources.excluded.*`, `provenance.observations.excluded`).
- No hashing of manifest bodies, no raw text excerpts, no snippets.

## 9. Tests and evidence

Fixtures use a temp SQLite file created by the real migration runner (all **67** migrations) with synthetic tenants/organizations/workspaces/projects/repositories: two authorized projects (an API owner + a billing consumer), one hidden project and one restricted project, plus real persisted `description`/`repo_url`/`repo_path`/`url`/`local_path` sentinel values and package/contract secret sentinels. Observations are synthetic; no real repository, network, owner data or secret is touched.

Commands run from the worktree (2026-12-23, Asia/Dubai, Node v24.15.0):

```bash
cd apps/local-runtime && node --test test/v7-p108-project-graph-adapter.test.js
cd apps/local-runtime && npm test
npm test
npm run secret-scan
```

- `node --test test/v7-p108-project-graph-adapter.test.js` → **17 tests, 17 pass, 0 fail**.
- `apps/local-runtime` package `npm test` (run with an isolated `TMPDIR` while other agents were testing concurrently) → **1778 tests, 1719 pass, 58 skipped, 1 fail**. The single failure was the pre-existing `v7-p001-real-evidence` "prompt scheduler did not become idle" timeout under concurrent load; that test file alone passes 5/5. An earlier shared-`TMPDIR` run added two `v10-r03-synthetic-portfolio-rehearsal` same-prefix temp-dir collisions and one transient `v63-runtime-profile` duplicate-process check (that file alone passes). None of these tests imports or touches the new, unwired adapter.
- full workspace `npm test` (isolated `TMPDIR`) → **exit 0; 3800 tests, 3740 pass, 0 fail, 60 skipped, 0 cancelled across 26 test summary blocks** (includes the 17 new adapter tests).
- `npm run secret-scan` → **passed: 1664 tracked text files, 0 findings (current tree only)**.

Test run side effect: the existing full suite rewrites `reports/evidence/v64-app-bundle-updater-2026-12-22.json` timestamps/bytes; it was restored with `git checkout --` so the commit contains only the three NEW scope files.

Test coverage highlights:

1. Real 67 migrations; loader returns only authorized project/workspace/repository rows; redacted labels; excluded counts are opaque; no URL/path/description/hidden name in the sources snapshot; workspace- and repo-scope resolution.
2. Restricted ids always win (project/workspace/repo, including allowlist+restricted overlap); invalid scopes throw `invalid_scope`; a restricted repo leaves the explicitly authorized project visible with `repoId:null` and no repository node.
3. Mapping only emitted observed package dependencies + contract consumption: node/edge ids, `declared` confidence, source refs, pinned revision only on contract consumption; 12 nodes / 3 edges; `devDependency`/`external_package` tokens; `lastValidatedAt` from the observation.
4. Frozen deterministic graph; reversed observation/consumes order, keyed-map form and JSON-text packageJson produce the same digest; `digestProjectDependencyGraph(graph) === graph.digest`; inputs not mutated.
5. Impact on the shared contract node: one authorized direct consumer (billing), correct path/edge/depth, `affectedRepos:[billing repo]`, breaking blocks / compatible allows / unknown blocks; no hidden consumer; consumer test commands remain `[]`; `automatic:false`.
6. Rollback: safe only with a pinned affected path + previous revision; provider-first then consumer, consumer tests, revalidate; unpinned or missing-previous-revision or unknown-compatibility variants are unsafe with the expected blockers; never automatic.
7. Injected clock: fresh at `now`, `validation_expired` at `now+40d`, custom `staleAfterDays:0`, clock function accepted, missing clock throws `missing_clock`; undated edges/nodes are `never_validated` + `validation_missing`; future timestamps `validation_in_future`; confidence stays declared.
8. Missing observation/missing packageJson/invalid JSON/nameless package are explicit unknown tokens with zero invented edges from that project (nameless still allows observed dependency-name edges); provenance counters record them.
9. Authorization before observation content: throwing getters on unauthorized array/map entries are never invoked; duplicates for unauthorized projects are just excluded; authorized duplicate throws.
10. Content-free/redaction: secret-like tokens in persisted project/contract names become `[REDACTED]`; description/url/path/scripts/env/observation sentinels never appear in sources, mapped input, graph or provenance; long labels bounded.
11. Read-only SQLite: prepare spy sees SELECT-only statements and never `description`/`repo_url`/`repo_path`/`local_path`/`url`/`prompt_text`/`secret`/`email`; SHA-256 bytes identical before/after build+assess; directory listing unchanged (no WAL/shm/journal); `journal_mode` remains `delete`.
12. Invalid db/dbPath/missing file/unmigrated db, invalid sources/observations, duplicate observation, mismatched keyed projectId, non-object authorized observation and duplicate contract key throw the documented adapter error codes.
13. Malformed entries (unsafe names, non-string dependency value, invalid version, invalid contract key/kind, unresolved references) are omitted with counters; raw values absent from JSON.
14. Duplicate dependency sections collapse to one edge with runtime precedence; identical duplicate consumptions collapse; conflicting consumption throws; event/schema contract kinds map to `consumes_event`/`uses_schema`.
15. Unresolved contract consumptions (hidden owner, unknown key, restricted owner) create no edge and leak no ids/keys.
16. Ambiguous package names across authorized projects use per-consumer package nodes + `ambiguous_package_name` instead of guessing an owner.
17. Source purity: no ambient clock/randomness/process/timers/network/fs/require; exactly three imports (`node:sqlite`, graph core, `redactSecrets`); documented entry points and frozen limitations.

## 10. Limits (explicit — not claimed)

- **Not wired.** No `app.js`, route, UI, `index.js`, scheduler, integration queue or runtime caller imports this adapter. No persisted adapter state, no lease, no migration, no discovery, no enforcement.
- **Caller-supplied evidence is trusted as observed.** The runtime persists no dependencies/contracts; the adapter cannot verify the caller actually read the manifest under the same authorization. Scope gating only ensures the mapping accepts evidence for authorized project ids. The adapter is not a tenant security boundary by itself and performs no authentication.
- **Only package.json name/version/dependency names are used.** No lockfile, resolved version, workspace protocol resolution, registry lookup, transitive resolution or version-constraint nodes. Dependency ranges are not copied; package edges always have `pinnedRevision:null` (staleness by revision is reported). `shared_package` here means an observed npm package name node, not a verified published package.
- **Contracts are caller-observed.** Kinds limited to `api_spec` / `event` / `schema`; alias mapping is explicit. No OpenAPI/event/schema parsing, no compatibility analysis beyond the core's change-kind list, no runtime contract validation. Missing/unsupported contracts yield no node/edge, only counters.
- **No owner/team/test commands.** The graph has no ownership metadata from SQLite (all nodes unowned in core terms) and no test commands (impact `consumerTests[].commands` is `[]`). Workspace/repository get no `lastValidatedAt` → always `never_validated` stale.
- **Primary-repository simplification.** A project-scoped node/consumer carries only the lexicographically first authorized repository id; other repository rows are still repository nodes but have no structural edge. `affectedRepos` lists that primary repo id only.
- **Snapshot only, no persistence/signature.** The adapter is deterministic for a given `now`, sources and observations; it has no incremental crawl, no tamper-proof signature (core digest is an unkeyed integrity checksum), no correction workflow. No owner-supplied edge corrections; caller-supplied provenance cannot be corrected here.
- **Redaction is pattern-based.** `redactSecrets` covers common secret shapes; it is a safety net, not a guarantee that every possible sensitive string is detected. Unknown/extra observation fields are never copied, which is the primary content boundary. Opaque database/caller ids (project/workspace/repository/contract keys, revisions) are copied as identifiers because authorization and edge matching depend on exact equality; revision values that look like known secret tokens are rejected (`null`) instead of copied.
- **SQLite is read-only and SELECT-only, but WAL caveat:** opening a WAL-mode DB read-only may still need/read existing sidecar files; the adapter never writes them. The byte-equality test uses `journal_mode=DELETE` (set by the fixture) so no sidecar appears.
- **Impact/rollback are descriptors only.** `automatic:false`, `executesActions:false`; nothing is merged, released, reverted or tested. `rollback.safe` is a pinned-revision precondition of this snapshot, not a guarantee.
- **Deferred work:** runtime/route wiring, UI, real manifest reading under runtime authorization, incremental re-indexing, transitive dependency resolution/lockfile pins, ownership mapping, integration-queue merge gate use, and all V9 PF-03 features remain deferred. P1-08 remains Partial.
