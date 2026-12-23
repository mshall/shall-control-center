# V7.1 P1-08 — project graph route fixes for w440 findings F1–F4 (SW-450/P1-08)

**Status:** **FIXED · FIXTURE_TESTED** — `projectGraphRoute.js` reader validation, error mapping and content safety net hardened; `projectGraphAdapter.js` additive errcode/cause preservation + provenance digest; route remains **UNWIRED** (no `app.js`/index/package-export/UI/migration change).
**Task:** SW-450 / P1-08 · **Branch:** `swarm/v71-p108-project-graph-route-fixes` · **Base:** `4320e879` (merge of w440 validation) · **Worktree:** `.worktrees/worker-450-graph-fixes`
**Timeline:** `tree-5b69afa374319480` (no per-task leaf ID supplied) · **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, darwin arm64
**Supersedes:** the four open findings F1–F4 in `docs/implementation/workstreams/v71-p108-project-graph-route-validation.md` and its evidence JSON. Those files are **not edited** except the minimal defect-probe updates in the validation test (see §6); their evidence JSON remains the historical baseline.
**Under test:** `apps/local-runtime/src/projectGraphRoute.js`; `apps/local-runtime/src/projectGraphAdapter.js`; real 67-migration temp SQLite; owner tests `v7-p108-project-graph-route.test.js` / `v7-p108-project-graph-adapter.test.js`.

> Read-only boundary preserved: the route still only calls injected dependencies; no writes, clock read before authorization, request-input trust, `app.js` wiring or package export was added. `expectedProjectScope` is an **optional injected** server-side anchor (see F3 and Limits).

## 1. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/src/projectGraphRoute.js` | F1 error mapping; F2 strict bundle validator + digest-covered provenance; F3 structural scope binding + optional trusted `expectedProjectScope`; F4 widened content safety net |
| `apps/local-runtime/src/projectGraphAdapter.js` | Additive: `ProjectGraphAdapterError(code, message, { errcode, cause })` and preservation in `queryAll` / `openReadOnly`; additive bundle field `provenanceDigest`; new export `digestProjectGraphProvenance` |
| `apps/local-runtime/test/v7-p108-project-graph-route-fixes.test.js` | **NEW** — 9 tests covering F1–F4 and preserved valid/auth/405/read-only behavior |
| `apps/local-runtime/test/v7-p108-project-graph-route-validation.test.js` | **minimal defect-probe update only** for fixed F1–F4 behavior (see §6) |
| `docs/implementation/workstreams/v71-p108-project-graph-route-fixes.md` | **NEW** — this handoff |

No `app.js`, `projectDependencyGraph.js`, UI, scheduler, migration, package manifest/export, evidence JSON or unrelated test was touched. No new dependency/lockfile.

## 2. F1 — corrupt SQLite → 503 `state_corrupt` (errcode/cause preserved)

- `ProjectGraphAdapterError` now accepts a third `options` object and copies a finite numeric `errcode` and the original `cause`. `queryAll` and `openReadOnly` wrap the driver error with these details instead of dropping them.
- Route `failureResult` walks the error/cause chain (`sqliteFailureKind`, depth ≤ 8, cycle-safe). For `UNAVAILABLE_CODES` it classifies **before** `state_unavailable`:
  - `errcode === 26` (SQLITE_NOTADB) or `11` (SQLITE_CORRUPT), or driver corruption text (`not a database` / `database disk image is malformed` / `malformed database schema` / `file is encrypted`) → **503 `project_graph_route/state_corrupt`**.
  - other typed SQLite failures (no errcode, errcode 5 I/O, errcode 14 cannot-open, directory open errcode 266, errcode 1 missing schema from an empty non-DB file) → **503 `project_graph_route/state_unavailable`**.
- Bodies stay the fixed `{ error, code }` pair with `cache-control: no-store`; raw driver text, SQL, table names and paths are never echoed.

Observed real-store classification after the fix (same fixture for all five):

| Store | Driver errcode | Route result |
|---|---|---|
| garbage bytes | 26 | 503 `state_corrupt` |
| truncated real fixture | 26 | 503 `state_corrupt` |
| empty file (no schema) | 1 | 503 `state_unavailable` |
| directory at db path | 266 | 503 `state_unavailable` |
| non-existent db path | 14 | 503 `state_unavailable` |

## 3. F2 — strict reader-bundle validator + digest-covered provenance

`validateAdapterBundle` now re-checks, in addition to the existing exact-key allowlists/schema/clock/digest and project-id scope:

- **Types/ranges/bounds**: node scalar fields are string|null (or non-empty string), booleans are booleans, `visibility.authorized === true`, `visibility.policy === 'authorized_scope_only'`, metadata is a scalar-valued record with bounded key count/length, `testCommands`/`unknowns`/`staleReasons` are sorted unique non-empty string arrays; names ≤ 512 chars, ids ≤ 8192, revisions/versions ≤ 256, `lastValidatedAt` is a canonical ISO instant. Limits: 10 000 nodes, 50 000 edges, 5 000 cycles, 64 metadata keys, 64 provenance notes.
- **Enums**: node kind ∈ `PROJECT_GRAPH_NODE_KINDS`; edge kind ∈ `PROJECT_GRAPH_EDGE_KINDS`; edge confidence ∈ `PROJECT_GRAPH_CONFIDENCE_LEVELS` and `confidenceRank === PROJECT_GRAPH_CONFIDENCE_RANK[confidence]`; visibility/ownership/scope policies and booleans exact.
- **Counts and derived fields recomputed from the DTO**: visibility `visibleNodeCount`; `summary.nodeCount/edgeCount/nodesByKind/edgesByKind/confidence/unknownConfidenceEdgeCount+Ids/staleEdgeCount/staleNodeCount/cycleCount/cyclicNodeCount/ownedNodeCount/unownedNodeCount`; `staleness.staleEdgeIds/staleNodeIds` + counts; `ownership.byOwner/unownedNodeIds`; node/edge `stale` + `staleReasons` (recomputed against the injected clock and `policy.staleAfterDays`); edge auto-unknown tokens (`confidence_unknown`, `source_unknown`, `pinned_revision_missing`, `validation_missing`) must be present exactly when their condition holds.
- **Duplicate + referential ids**: duplicate node/edge ids; edge endpoints exist; stale/ownership/cycle ids exist and match; `inCycle` flags equal the recomputed cyclic sets; SCC cycles are recomputed with the core's Kosaraju algorithm and compared field-by-field (id `cycle-N`, sorted node/edge ids, length, selfLoop).
- **Node/edge order**: nodes and edges must be sorted by id (the core's output order), scope arrays sorted/unique.
- **Provenance bounds + graph consistency**: every counter is a non-negative safe integer; notes are bounded non-empty strings; derivable counters equal the graph (`scope/mapped` projects/workspaces/repositories/nodes/edges/manifestNodes/contractNodes/package-dependency/contract-consumption counts; observations `supplied = authorized + excluded`, `projectsWithoutObservation = scope.projects − authorized`, manifest-state sum = authorized). `mapped.packageNodes` is bounded by shared_package node count (external placeholders are also shared_package nodes, so it is a subset, not equality).
- **Digest-covered provenance**: the adapter bundle now carries a top-level `provenanceDigest` (64 lowercase hex) = SHA-256 over canonical JSON of `provenance`, computed via the core's canonical digest in a domain-separated wrapper. `digestProjectGraphProvenance(provenance)` is exported from the adapter. The route requires the field in the exact bundle key set, recomputes it, and rejects a mismatch. `provenance` itself is unchanged and is copied to the response as before; `provenanceDigest` is bundle-only and **not** echoed, so the response schema/keys stay `shall.projectGraphRoute.response.v1`.
- All malformed/tampered bundles (including a re-sealed unkeyed graph digest) yield the same fixed **500 `project_graph_route/invalid_reader_result`** body; extra sentinel fields are never echoed. Re-sealing `provenanceDigest` alone does not bypass bounds/consistency; re-sealing `graph.digest` alone does not bypass content checks.

## 4. F3 — single-project scope binding and trusted anchor

Structural checks (always on):

- `scope.authorizedProjectIds` is exactly `[projectId]`; `scope.authorizedWorkspaceIds` has exactly one sorted unique id; `scope.authorizedRepositoryIds` is sorted/unique and bounded.
- Exactly one `workspace` node, exactly one `project` node (with `projectId === projectId`), and one `repository` node per authorized repository id.
- Every node's `workspaceId` equals the single authorized workspace id; only workspace nodes may have `projectId === null` (and must have `repoId === null`); all other nodes have `projectId === projectId`; every `repoId` is null or in the authorized repository set; repository nodes carry a unique in-scope `repoId`.
- This rejects foreign ids injected into `scope.authorizedWorkspaceIds/RepositoryIds`, a foreign `workspaceId`/`repoId` on a project/workspace/repository node, duplicate scope ids, etc.

**Self-consistent source-row tamper needs a trust anchor.** If `projects.workspace_id` is changed to another workspace in the SQLite file, the adapter bundle is internally consistent with `authorizedWorkspaceIds: [WS_OTHER]` and no structural rule can tell it is foreign. The route therefore supports an **optional** injected dependency:

```js
createProjectGraphRouteHandler({
  authorizeProject, readProjectGraph, now,
  expectedProjectScope(authContext, projectId) {
    // Server-derived trusted allowlist, e.g. from an authorization snapshot
    // independent of the project's mutable workspace link.
    return { authorizedWorkspaceIds: [wsId], authorizedRepositoryIds: [repoId, ...] };
  },
});
```

It is called once after `authorizeProject` and before the clock/reader. A valid result has exactly `authorizedWorkspaceIds` (one trimmed unique non-empty id) and `authorizedRepositoryIds` (unique non-empty ids); both graph scope arrays must equal it or the bundle is rejected with 500 `invalid_reader_result` (the fixed body never echoes the foreign scope/name). A malformed result returns 500 `invalid_configuration` before the clock/reader; a throw is mapped by `failureResult`. When the dependency is omitted (existing owner tests/back-compat) only the structural checks run — see Limits.

## 5. F4 — widened content safety net

`UNSAFE_PATTERNS` now withholds (`500 project_graph_route/unsafe_response`, fixed body, value absent):

- any POSIX-style absolute path with a segment boundary (e.g. `/workspace/...`, `/Users/...`, `/data/...`, `/usr/...`), including an explicit `/workspace` root;
- Windows drive-qualified paths with either slash (`D:/...`, `D:\...`), UNC/backslash paths;
- tilde home paths (`~/...`, `~\...`);
- `file:/...` and `file://...` URIs, plus any `scheme://...` URI;
- existing credential-shaped tokens plus `npm_...`, `pypi-...`, `xapp-...`, `SG....` families.

The scan excludes only the fixed `route.path` descriptor (`/api/v1/v7/projects/:projectId/graph`) from the object it serialises, so the route's own fixed path does not false-positive; every other response field is scanned. Valid scoped package names such as `@w450/main` and repository labels such as `acme/main` remain 200 (one slash without an absolute-path boundary). A persisted `projects.name = '/workspace/...'` is withheld, not echoed.

## 6. Tests

Focused command (from this worktree):

```bash
node --test apps/local-runtime/test/v7-p108-project-graph-adapter.test.js \
  apps/local-runtime/test/v7-p108-project-graph-route.test.js \
  apps/local-runtime/test/v7-p108-project-graph-route-validation.test.js \
  apps/local-runtime/test/v7-p108-project-graph-route-fixes.test.js
```

Result: **55 tests · 55 pass · 0 fail · 0 skipped** (4 files, ≈13.4 s).

New test file `v7-p108-project-graph-route-fixes.test.js` — **9 tests**:

1. valid 200 over real adapter: order auth → expectedScope → clock → read, exact v1 response, single-project scope, digest, no foreign name, no writes (DB bytes/dir entries/row counts unchanged), read-only handle refuses INSERT;
2. F1: real corrupt SQLite classification table, typed error `errcode`/`cause` preservation, typed/cause/message route mapping (raw SQLite text never echoed);
3. F2 types/enums/name bounds (22 probes) rejected with 500 invalid_reader_result after a re-sealed graph digest;
4. F2 duplicate ids, counts, dangling refs, stale/inCycle/unknown-token derivations (22 probes);
5. F2 provenance semantic bounds/re-sealed `provenanceDigest` and digest-mismatch/missing/malformed cases (20 probes);
6. F3 foreign scope/node ids (10 probes), source-row workspace tamper with trusted anchor → 500, documented unanchored limit, invalid expected-scope results fail closed;
7. F4 path/URI/token forms (9 forms) withheld, persisted `/workspace/...` name withheld;
8. preserved gates 401 → 405 → 400 → authz → expectedScope → clock → read, fixed bodies, Allow: GET, no clock/read on failure;
9. valid variants stay 200: no observations (manifest_missing) and a project with multiple repositories.

w440 validation test `v7-p108-project-graph-route-validation.test.js` — **16 tests**, now all passing. Only its F1–F4 defect probes/bookkeeping were updated (defect-first → fixed-first assertions, expected-scope anchor in the tamper harness, F4 gap forms expect withholding, findings status/verdict corrected, one extra `new Date` count never changed because the route uses `Reflect.construct` for canonical ISO checking). All other 15 validation tests/evaluations are untouched.

Owner tests unchanged: `v7-p108-project-graph-route.test.js` **13 tests**; `v7-p108-project-graph-adapter.test.js` **17 tests** — all pass at this branch (source-purity import allowlist still holds: the adapter adds no new import, reusing the core's digest helper).

## 7. Full suite and secret scan

- **Repo-wide `npm test`** (root, from this worktree): exit 1 — **26 workspace test scripts · 4,332 tests · 4,258 pass · 5 fail · 69 skipped**. All 55 focused graph tests (9 new + 16 updated w440 + 13 route + 17 adapter) passed inside the run. The 5 failures are all pre-existing/environmental and none imports `projectGraphRoute.js` or `projectGraphAdapter.js` (grep count 0 in each failing file):
  - `apps/local-runtime/test/v10-r01-real-source-manifest.test.js` (1): branch guard says main-generated evidence must be checked on `main`; actual `swarm/v71-p108-project-graph-route-fixes`.
  - `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js`, `v10-r05-remaining-fault-scenarios.test.js`, `v10-r05-watchdog-quota-validation.test.js` (3): committed evidence/app.js fingerprint mismatches at base (996449 vs 996764 and the 43388/45698 chained evidence); `git diff 4320e879 -- apps/local-runtime/src/app.js` is empty (`app.js` is 996764 bytes at base and here).
  - `apps/local-runtime/test/v7-p007-readiness-independent.test.js` (1, SW-373 test): `fetch failed` / `ECONNRESET` under parallel load. Isolated rerun: **7 pass, 1 opt-in skip** (exit 0).
- **Full local-runtime workspace run** (`npm test --workspace @shall/local-runtime --if-present`, on the same final tests): exit 1 — **2,246 tests · 2,174 pass · 5 fail · 67 skipped**; same five failures above (an earlier run had the same four non-flake failures and SW-373 passed then, confirming its network flake).
- **Side effect reverted:** full runs rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (unrelated timestamps/digests); restored with `git checkout --`, not staged/committed.
- **Secret scan** (`npm run secret-scan`): **passed — 1,855 tracked text files, 0 findings** (includes the new test/doc; synthetic tokens are assembled at runtime).
- No live server, port, watcher or background job remains from this work; all temp SQLite dirs are removed by the tests' `after()`.

## 8. Limits

1. **Route remains unwired; `app.js` untouched.** No live HTTP route, central auth gate, cookie/session IdP or real membership data is exercised. `expectedProjectScope` is only effective when the Lead/wiring supplies it; without it, structural scope consistency is enforced, but a *self-consistent* tampered `projects.workspace_id` link is accepted (documented and asserted in the new test). Wire a trusted scope resolver (or merge an equivalent external anchor) before claiming F3 source-row protection in production.
2. **F3 anchor is trusted injection.** Its result is validated (shape/bounds) and compared exactly to graph scope; the route cannot independently prove the resolver's values. The existing `authorizeProject` contract was not changed.
3. **Digest is unkeyed SHA-256** (graph and provenance). It detects accidental/naive tampering, not a reader that can recompute both content and digest. The strict validator is the primary guard against semantically malformed content.
4. **F1 classification** uses driver errcode 26/11 or known corruption text on typed SQLite failures; an empty file (errcode 1, missing schema) remains `state_unavailable`, not `state_corrupt`. No raw message is echoed.
5. **Additive adapter bundle shape**: `provenanceDigest` is now required by the route's exact-key allowlist. Any consumer/test that reconstructs an adapter bundle by hand must add it (all adapter-produced bundles include it; the response body does not).
6. **Validator bounds** are fixed generous limits (see §3); a future adapter/core shape change that adds fields or exceeds them requires an intentional validator update (the existing exact-key policy already required that).
7. **w440 validation doc/evidence not edited** (scope): its narrative still says findings open. This document is the superseding record; the test file's defect probes were minimally updated as allowed by the assignment.
8. **No new evidence JSON was written** (not in scope). Focused/full results are recorded below and in the handoff message.
9. Fixtures are synthetic temp SQLite files with real 67 migrations and fake session/authorizer shapes; no real owner database, real account, network or credential was touched. Temp dirs are removed by `after()`.

## 9. Handoff / integration notes

- Reviewer can diff the four source/test files in §1; `git diff --check` is clean.
- For F3 in live wiring, add (optional) `expectedProjectScope` to `registerProjectGraphRoute` deps, sourced from a trusted authorization/scope lookup rather than the mutable project row. Until then do not claim the source-row-tamper protection for the unwired route.
- The w440 evidence JSON (`reports/evidence/v71-p108-project-graph-route-validation-2026-12-23.json`) is historical; regenerate it only if desired (it is not part of this commit).
- Commit SHA is reported in the worker handoff message (tip of `swarm/v71-p108-project-graph-route-fixes`).
