# V7.1 P1-08 / V8 PF-03 — authorized project dependency graph (pure core)

**Status:** **BUILT · FIXTURE_TESTED — pure deterministic module and tests only. No runtime/UI/HTTP/DB wiring, no `index.js` re-export, no V9 feature UI/routes, no unrestricted discovery, no execution/merge/rollback action.**
**Branch:** `swarm/v71-p108-project-graph` · **Base:** `64fea9e15a2beeffd91c2cdf13102c2201edad69` · **Worktree:** `.worktrees/worker-297-project-graph`
**Timeline:** `tree-5b69afa374319480` · task **SW-297/P1-08**
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Directive anchors:** `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` P1-08; `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` PF-03 (V9.0 P0, **Deferred — shared project-intelligence foundation only**); V7-C3-01..04.

> **Deferred-V9 boundary:** PF-03 remains **Deferred**. This slice is the shared pure project-intelligence core only. It adds no V9 feature UI, no HTTP route, no discovery worker, no persistence and no queue/lease enforcement. Existing P1-08/PF-03 register/crosswalk rows were **not** edited (file scope excludes them).

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `packages/shall-product/src/projectDependencyGraph.js` | NEW — pure authorized dependency graph: allowlist ingest, provenance edges, confidence/unknowns, staleness, SCC cycles, digest, change impact, merge gate, consumer tests/coordinated release/rollback recommendations, edge corrections/search |
| `packages/shall-product/test/projectDependencyGraph.test.js` | NEW — 17 tests: authorization isolation, restricted title invisibility, ownership/visibility separation, workspace/project scopes, unknown confidence, staleness by injected clock, cycles, downstream impact, incompatible vs compatible changes, release recommendations, safe/unsafe rollback, versioned corrections, all kinds, invalid input, purity |
| `docs/implementation/workstreams/v71-p108-project-graph.md` | NEW — this handoff |

No `app.js`, migration, `index.js`, UI/client, scheduler, prompt bridge, integration queue or discovery code was touched. The module is not imported anywhere yet.

> **Import now:** `import { buildProjectDependencyGraph } from '@shall/shall-product/src/projectDependencyGraph.js';`

## 2. Public API

```js
import {
  PROJECT_DEPENDENCY_GRAPH_SCHEMA,        // 'shall.projectDependencyGraph.v1'
  PROJECT_DEPENDENCY_GRAPH_CHANGE_SCHEMA, // 'shall.projectDependencyGraph.changeImpact.v1'
  PROJECT_DEPENDENCY_GRAPH_VERSION,       // 1
  PROJECT_GRAPH_NODE_KINDS,                // 12, frozen
  PROJECT_GRAPH_EDGE_KINDS,                // 9, frozen
  PROJECT_GRAPH_CONFIDENCE_LEVELS,         // ['pinned','declared','inferred','unknown']
  PROJECT_GRAPH_CONFIDENCE_RANK,           // pinned 3, declared 2, inferred 1, unknown 0
  PROJECT_GRAPH_AUTO_UNKNOWN_TOKENS,       // confidence_unknown, source_unknown, pinned_revision_missing, validation_missing
  PROJECT_GRAPH_CHANGE_COMPATIBILITIES,    // breaking | compatible | unknown
  PROJECT_GRAPH_BREAKING_CHANGE_KINDS,
  PROJECT_GRAPH_COMPATIBLE_CHANGE_KINDS,
  PROJECT_GRAPH_EDGE_CORRECTION_FIELDS,    // confidence, source, pinnedRevision, lastValidatedAt, unknowns
  DEFAULT_PROJECT_GRAPH_POLICY,            // { staleAfterDays: 30 }
  PROJECT_GRAPH_ACCESS,                    // declared access policy facts (ownershipGrantsVisibility:false, automaticActions:false)
  ProjectDependencyGraphError,             // .code
  buildProjectDependencyGraph,             // (input, options?) -> frozen graph DTO
  digestProjectDependencyGraph,            // (graph) -> 64 lowercase hex
  assessProjectDependencyGraphChange,      // (graph, change, options?) -> frozen impact DTO
  searchProjectDependencyGraph,            // (graph, query, options?) -> frozen authorized-only hits
  correctProjectDependencyGraphEdge,       // (graph, correction, options?) -> NEW frozen graph revision
} from './packages/shall-product/src/projectDependencyGraph.js';
```

- `options` for `buildProjectDependencyGraph`: `now` **or** `clock` (injected clock is MANDATORY), `staleAfterDays?` or `policy: { staleAfterDays? }`. Missing clock throws `missing_clock`; invalid clock throws `invalid_clock`.
- `options` for `assessProjectDependencyGraphChange` / `correctProjectDependencyGraphEdge`: injected clock (`now` or `clock`).
- `ProjectDependencyGraphError` codes include: `missing_scope`, `invalid_scope`, `empty_scope`, `invalid_input`, `missing_clock`, `invalid_clock`, `invalid_policy`, `invalid_node_kind`, `invalid_node_name`, `invalid_node_owner`, `invalid_node_path`, `invalid_node_version`, `invalid_node_revision`, `missing_node_scope`, `invalid_node_metadata`, `invalid_unknowns`, `invalid_test_commands`, `invalid_edge_id`, `invalid_edge_kind`, `invalid_edge_endpoint`, `invalid_edge_source`, `invalid_edge_confidence`, `invalid_pinned_revision`, `invalid_last_validated_at`, `duplicate_node_id`, `duplicate_edge_id`, `unknown_edge_endpoint`, `invalid_graph`, `graph_digest_mismatch`, `invalid_change`, `invalid_change_compatibility`, `unknown_api_node`, `invalid_query`, `invalid_search_fields`, `invalid_search_limit`, `invalid_correction`, `empty_correction`, `correction_field_not_allowed`, `unknown_edge`.
- Returned DTOs are deeply frozen and never reference input objects. The input is never mutated (a test compares a byte snapshot before/after).

## 3. Input contract and authorization

```js
buildProjectDependencyGraph({
  scope: {
    authorizedRepoIds: ['repo-identity', 'repo-billing'],  // required unless a workspace/project allowlist is non-empty
    authorizedWorkspaceIds?: [],
    authorizedProjectIds?: [],
    restrictedRepoIds?: [], restrictedWorkspaceIds?: [], restrictedProjectIds?: [],
  },
  nodes: [ /* node records */ ],
  edges: [ /* edge records */ ],
}, { now | clock, staleAfterDays?: 30 });
```

### Authorization gate (applied BEFORE validation)

- A record is visible only when its **repository id** is allowlisted. Workspace/project allowlists only authorize records that carry no repository id; supplied workspace/project allowlists additionally narrow repo-scoped records. A record with no repoId/workspaceId/projectId is never authorized (ownership alone grants nothing).
- `repository` / `workspace` / `project` nodes may use their own `id` as the scope id (e.g. a repository node `{ id: 'repo-a', kind: 'repository' }` is gated by `authorizedRepoIds: ['repo-a']`).
- **Restricted lists always win**, even when the same id is also allowlisted; restricted ids are filtered out of the echoed `scope` lists.
- Unauthorized records are dropped **before** field validation, so garbage restricted records cannot throw or leak through error messages. Only aggregate counters survive: `summary.opaqueExcludedNodeCount` / `opaqueExcludedEdgeCount`. No hidden id, title, path, owner or edge endpoint is mirrored anywhere — asserted by `JSON.stringify(graph)` containing no restricted name/id/path/owner.
- An edge is kept only when **both endpoints are visible nodes** and its own repository scope (when present) passes the gate. Dangling edges and edges into hidden repositories are dropped and counted opaquely.
- `visibility` is a graph/node-level authorization fact; `owner`/`team` and the `ownership` index are metadata only. `graph.visibility.ownershipGrantsVisibility === false`; `graph.ownership.policy === 'metadata_only_separate_from_visibility'`.
- `searchProjectDependencyGraph(graph, query, { fields?, limit? } ≤ 500)` searches only `graph.nodes` from the already-authorized graph (default fields `id,name,path,kind,owner,team`). It can never return a hidden title/owner.

## 4. Graph DTO (`shall.projectDependencyGraph.v1`)

```
{
  schema, version, graphRevision, generatedAt,
  visibility: { policy:'authorized_scope_only', ownershipGrantsVisibility:false, restrictedScopePrecedence:true, visibleNodeCount },
  scope: { authorizedRepositoryIds, authorizedWorkspaceIds, authorizedProjectIds, ownershipGrantsVisibility:false, restrictedScopeIdsExposed:false },
  policy: { staleAfterDays },
  nodes, edges, cycles,
  staleness: { evaluatedAt, staleAfterDays, staleEdgeIds, staleNodeIds, staleEdgeCount, staleNodeCount },
  ownership: { policy:'metadata_only_separate_from_visibility', byOwner:[{owner,nodeIds}], unownedNodeIds },
  summary: { nodeCount, edgeCount, nodesByKind, edgesByKind, confidence, unknownConfidenceEdgeCount, unknownConfidenceEdgeIds,
             staleEdgeCount, staleNodeCount, cycleCount, cyclicNodeCount, ownedNodeCount, unownedNodeCount,
             opaqueExcludedNodeCount, opaqueExcludedEdgeCount },
  corrections: [],
  digest, // sha256 of canonical JSON without the digest field
}
```

Nodes are sorted by `id`, edges by `id`; counts include every enum key in fixed order. Same data in any input ordering yields a byte-equivalent canonical graph/digest.

**Node** (`nodes[]`): `{ id, kind, repoId, workspaceId, projectId, name, path, version, revision, previousRevision, owner, team, testCommands, unknowns, lastValidatedAt, stale, staleReasons, metadata, visibility:{authorized:true,policy:'authorized_scope_only'}, inCycle }`. `metadata` is an allowlist copy of scalar values only (nested objects rejected). Node-time staleness uses the same injected clock rules as edges.

**Node kinds (12):** `repository`, `workspace`, `project`, `manifest`, `import`, `api_spec`, `event`, `schema`, `shared_package`, `version_constraint`, `migration`, `deployment`. Aliases such as `api`, `package`, `deploy`, `repo`, `constraint` normalize.

**Edge** (`edges[]`, direction `from -> to` = **consumer/dependent -> dependency**):
`{ id, kind, from, to, source:{kind,ref}, confidence, confidenceRank, pinnedRevision, unknowns, lastValidatedAt, stale, staleReasons, inCycle }`.

**Edge kinds (9):** `depends_on`, `imports`, `consumes_api`, `consumes_event`, `uses_schema`, `migrates_schema`, `constrains_version`, `deploys`, `validates`. Alias `import`→`imports`, `deploy`→`deploys`, etc.

- `source`: string (→ `{kind:'reference',ref}`) or `{kind,ref}`; a missing source stays `{kind:'unknown',ref:null}` plus unknown token `source_unknown`.
- `confidence`: `pinned` (rank 3) > `declared` (2) > `inferred` (1) > `unknown` (0). Missing/blank confidence is **`unknown`**, never assumed pinned, plus token `confidence_unknown`. Invalid strings throw `invalid_edge_confidence`.
- `pinnedRevision` is the revision of the **target dependency** the edge was validated against. Missing → `null` + `pinned_revision_missing`.
- `unknowns` is a sorted unique array of caller tokens plus derived tokens: `confidence_unknown`, `source_unknown`, `pinned_revision_missing`, `validation_missing`.
- `lastValidatedAt`: ISO normalized or `null`.

### Staleness (`stale: true` when any `staleReasons` entry)

| Reason | Rule |
|---|---|
| `never_validated` | `lastValidatedAt` missing |
| `validation_expired` | `now - lastValidatedAt > staleAfterDays` (default 30 days) |
| `validation_in_future` | `lastValidatedAt > now` |
| `revision_unpinned` | target node has no revision and edge is unpinned, or target has revision and edge pin is missing |
| `revision_mismatch` | edge `pinnedRevision` differs from target node `revision` |
| `revision_unverifiable` | edge is pinned but target node has no revision |

The clock is injected; the same edge data is fresh or stale depending only on `now`/`clock`.

### Cycles

Tarjan-style Kosaraju SCC detection, iterative and deterministic over sorted ids. `cycles[]`: `{ id: 'cycle-1'…, nodeIds, edgeIds, length, selfLoop }`, one entry per cyclic strongly connected component (including a self-loop as a length-1 cycle), ordered by smallest node id. `inCycle` marks affected nodes/edges; `summary.cycleCount` / `cyclicNodeCount`.

## 5. Contract change impact (`shall.projectDependencyGraph.changeImpact.v1`)

```js
assessProjectDependencyGraphChange(graph, {
  apiNodeId,                     // MUST be a visible node in the authorized graph
  kind,                          // single change kind
  // or changes: [{ kind, symbol? }, ...]  (mixed set takes the worst classification)
  symbol?, field?, endpoint?,
  compatibility?,                // optional explicit 'breaking' | 'compatible' | 'unknown'
  previousRevision? | priorRevision?, // rollback target; falls back to api node previousRevision
  summary?,
}, { now | clock });
```

**Classification** (kinds normalized lower-case/underscores; unknown kind → `unknown`):
- Breaking: `remove`, `remove_endpoint`, `remove_field`, `remove_event`, `remove_schema_field`, `rename*`, `type_change`, `change_type`, `narrow*`, `restrict`, `make_required`, `add_required*`, `remove_enum_value`, `enum_remove`, `change_semantics`, `incompatible`.
- Compatible: `add`, `add_endpoint`, `add_field`, `add_optional*`, `add_event`, `add_enum_value`, `enum_add`, `deprecate`, `widen*`, `relax`, `documentation`, `docs`, `fix_description`, `compatible`.
- Mixed sets: any breaking → `breaking`; else any unknown → `unknown`; else `compatible`. `derivedCompatibility` is always reported.
- Explicit `compatibility` can upgrade an unknown kind, but a declared `compatible` **cannot downgrade a known breaking kind** (`compatibilitySource: 'derived_conservative'`).

**Affected consumers** — reverse reachability over authorized edges from the API node:
`affectedConsumers[]`: `{ nodeId, kind, name, repoId, direct, depth, path:[consumer,…,api], viaEdgeIds:[…], confidence }` sorted by `(depth, nodeId)`. `confidence` is the **weakest edge confidence along the path** (unknown is never upgraded). `affectedRepos` sorted unique. Hidden/restricted consumers cannot appear because they were never ingested; edges into hidden APIs were dropped. `affectedConsumerCount`, `api:{id,name,kind,repoId,revision}`, `change:{kinds,symbols,summary}`, `automatic:false`, `executesActions:false`, `graph:{schema,graphRevision,digest}`.

**Merge gate** (`mergeGate`):
- `compatibility === 'breaking'` → `decision:'blocked'`, `blocked:true`, `blocksIncompatibleMerge:true`, reasons include `breaking_contract_change` (+ `affected_authorized_consumers` when count > 0). Blocks even with zero known consumers.
- `compatibility === 'unknown'` → **blocked** (`unknown_contract_compatibility_requires_owner_review`).
- `compatibility === 'compatible'` → `decision:'allowed'`, `blocked:false`, `blocksIncompatibleMerge:false`, reason `compatible_contract_change`.
- `requiresConsumerTests` / `requiresCoordinatedRelease` true when consumers exist.

**Recommendations** (`recommendations`, descriptors only — nothing is executed):
- `consumerTests[]`: `{ consumerId, repoId, name, required:true, confidence, commands }` where `commands` comes from the consumer node's `testCommands` (may be `[]`); `providerContractTests:{nodeId,required:true,commands}` from the API node.
- `coordinatedRelease`: `{ required, strategy, acyclic, order, unresolvedNodeIds, cycleNodeIds, phases }`.
  - `order` is a deterministic dependency-first topological order over the affected subgraph (`priority = (depth, id)`): provider API first, then direct consumers, then deeper consumers. Cycles leave nodes in `unresolvedNodeIds` and set `acyclic:false`.
  - Breaking phases: `publish_new_contract_keep_previous_available` → `migrate_consumers_in_dependency_order` → `run_consumer_contract_tests` → `remove_previous_contract_after_all_consumers_validated`. Compatible phases: `release_additive_contract` → `adopt_compatible_contract` → `run_consumer_contract_tests`. Unknown: `hold_merge_and_classify_contract_change`. Cycles append `break_cycle_or_use_owner_approved_atomic_release`.
- `rollback`: `{ recommended, safe, automatic:false, requiresOwnerApproval:true, requiresConsumerTests:true, strategy:'restore_provider_first_then_revert_consumers_deepest_first', previousRevision, blockers, unpinnedEdgeIds, pathEdgeIds, sequenceNodeIds, steps }`.
  - `safe === true` only when compatibility ≠ unknown, `previousRevision` present, affected subgraph acyclic, and every edge on affected consumer paths is pinned. Blockers: `unknown_compatibility_requires_review`, `missing_previous_revision`, `cycle_in_affected_subgraph`, `unpinned_edges_on_affected_paths`.
  - Steps: 1 restore provider revision → 2 re-run consumer contract tests → 3 restore consumer pins deepest-first (`sequenceNodeIds = [api, ...consumers by depth desc, id]`) → 4 revalidate graph. `recommended === safe && affectedConsumerCount > 0`.
  - The plan never mutates anything; a human/owner applies it.

Example (synthetic identity API):
```js
const graph = buildProjectDependencyGraph(input, { now });
const impact = assessProjectDependencyGraphChange(graph, {
  apiNodeId: 'api-identity', kind: 'remove_endpoint', symbol: 'DELETE /v1/identity/sessions',
}, { now });
// impact.affectedConsumers  -> authorized billing/profile direct + gateway/web transitive
// impact.mergeGate.blocksIncompatibleMerge -> true
// impact.recommendations.consumerTests / coordinatedRelease / rollback
```

## 6. Corrections and versioning

`correctProjectDependencyGraphEdge(graph, { edgeId, reason, actor?, patch }, { now | clock })`:
- Allowed patch fields ONLY: `confidence`, `source`, `pinnedRevision`, `lastValidatedAt`, `unknowns`. `owner`, `team`, `visibility`, `repoId` etc. throw `correction_field_not_allowed`.
- `assertGraph` verifies the SHA-256 digest and rejects tampered clones with `graph_digest_mismatch` in search/assess/correct.
- Returns a NEW deeply frozen graph with `graphRevision + 1`, re-derived unknowns/staleness (edges and nodes against this clock), recomputed cycles/summary/digest, and an appended `corrections[]` entry `{ sequence, edgeId, reason, actor, correctedAt, patch }`. The input graph object is untouched (tested by snapshot).
- Old graph revision and all nodes/ownership/visibility remain unchanged.

## 7. Tests / evidence

Commands run from the worktree (2026-12-23, Asia/Dubai, Node v24.15.0):

```bash
cd packages/shall-product && node --test test/projectDependencyGraph.test.js
cd packages/shall-product && npm test
npm test                       # full workspace
npm run secret-scan
```

- `node --test test/projectDependencyGraph.test.js` → **17 tests, 17 pass, 0 fail**.
- `npm test` (`shall-product`) → **840 tests, 840 pass, 0 fail** (includes the 17 new).
- Full workspace `npm test` → exit 0; **2807 tests, 2760 pass, 0 fail, 47 skipped, 0 cancelled** across 26 test summary blocks.
- `npm run secret-scan` → **passed: 1430 tracked text files, 0 findings** (current committed tree only, re-run after this doc was added).
- Test run side effect: the existing full suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json` timestamps/bytes; it was restored with `git checkout --` so the commit contains only the three NEW scope files.

Test coverage highlights:
1. Frozen deterministic build; provenance fields on every edge; order-independent digest; input immutability.
2. Restricted/out-of-scope repositories absent from nodes, edges, ownership, search and serialized JSON; opaque aggregate counts only; deny precedence when allowlisted + restricted; ownership alone cannot authorize.
3. Ownership index separate from visibility; `visibility.ownershipGrantsVisibility === false`; owner metadata never leaks from hidden nodes.
4. Workspace/project-only authorization without a repository id; hidden workspace/project consumer edges dropped.
5. Unknown/missing confidence, source, pinned revision, validation flagged explicitly (never upgraded); unknown edge still counted as an affected consumer with `confidence:'unknown'`.
6. Staleness: fresh, expired by injected clock, revision mismatch, unpinned, never validated, future validation; clock-relative recomputation; custom window; invalid date/policy errors.
7. SCC cycles (`['a','b','c']`) + self-loop (`d`) deterministic and order-independent; cyclic nodes/edges marked; cyclic affected subgraph makes release order incomplete and rollback unsafe.
8. Downstream impact: 4 authorized consumers with exact paths, edge ids, depth, weakest confidence; hidden clinic consumer absent; leaf has 0 consumers; unknown API errors.
9. Breaking blocks / compatible allows; mixed sets take worst; unknown kind blocks; declared upgrade allowed; declared downgrade of known breaking rejected; incompatible blocks with 0 consumers too.
10. Consumer test recommendations with commands; dependency-first release order `[api, billing, profile, gateway, web]`; phase sequence.
11. Safe rollback: provider revision first, deepest consumer first, re-run tests, revalidate; explicit `previousRevision` override.
12. Unsafe rollback blockers: missing prior revision, unpinned path edge, cycle, unknown compatibility.
13. Correcting an unknown/missing-provenance edge → new revision, digest changed, old graph unchanged, nodes/visibility/ownership deep-equal, unknown/stale counts fixed; second correction appends history; forbidden fields rejected; tamper detection via digest.
14. Search: case-insensitive, field/limit options, frozen hits; narrowed scope hides API and its edges; no restricted title hits.
15. All 12 node kinds and 9 edge kinds accepted and counted; aliases normalize.
16. Invalid inputs fail closed with structured `ProjectDependencyGraphError.code`; dangling edges and garbage restricted records are opaque drops.
17. Source-level purity: no `Date.now`, bare `new Date()`, `Math.random`, `node:fs|net|http|https|dgram|tls|child_process`, `fetch`, `require`, `setTimeout`/`setInterval`, `process.`; only `node:crypto`; injected clock called once.

## 8. Limits (explicit — not claimed)

- **Nothing is wired.** No runtime/UI/route/DB/persistence/index export/integration-queue use, no discovery, no enforcement; consumers must later integrate authorization, persistence and the merge gate. No V9 feature UI/routes were added (PF-03 stays Deferred).
- **Caller-supplied metadata is trusted.** Node/edge records (owner, revision, pinnedRevision, lastValidatedAt, confidence, testCommands, `source`) come from the caller; the pure core does not parse manifests/OpenAPI/events/schemas or crawl repositories. Freshness/confidence are only as truthful as the input.
- **No identity verification/authn.** The allowlist is an authorization scope supplied by the caller; ownership strings are unverified metadata, not credentials. The pure core is not a tenant security boundary by itself.
- **Classification is a deterministic kind list, not semantic analysis.** Unknown change kinds block for review; caller-supplied explicit compatibility is trusted except for the known-breaking downgrade guard. No diff parsing or runtime contract validation.
- **No test execution / real merge / real rollback.** Recommendations are descriptors (`automatic:false`, `executesActions:false`); no commands are run and no branches are merged. Rollback `safe` means the pinned-revision preconditions hold in this snapshot, not that deployment will succeed.
- **No persistence, signatures or tamper-proof audit.** Digest is an integrity checksum (unkeyed), not a signature. Corrections and `reason`/`actor` are caller-supplied free text, stored as-is; no authentication.
- **Snapshot only.** No incremental crawl/re-indexing, no active leases/concurrency, no cross-repository search beyond the provided authorized graph. Cycles are reported as cyclic SCCs, not every simple cycle. Node staleness follows the same age rule as edges; read-only.
- **Unknowns are conservative.** Missing metadata becomes `unknown`/stale tokens rather than an error; impact includes unknown-confidence consumers. The core never invents an edge, revision, owner or validation result.
- **Deferred work remains:** wire authorized scope/visibility at runtime, real manifest/contract ingestion, incremental revisioning/leases, integration-queue merge blocking, UI/project health and V9 cross-repository features. P1-08 remains Partial.

**Prior claims reopened:** none. This adds an unwired pure core only; existing P1-08 partial / PF-03 deferred labels remain accurate.
