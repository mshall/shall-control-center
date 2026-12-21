# V5 Universal Context Graph — deterministic incremental indexing

**Workstream:** worker-7 / `swarm/context-incremental` · **Date:** 2026-12-21
**Branch base:** `bbd4fc4` · **Scope files (only):**
`packages/shall-product/src/contextGraph.js`, `packages/shall-product/test/contextGraph.test.js`, this document.

## Gap closed

`ContextGraphService.index()` previously re-upserted **every** observed node and edge on every call: each accepted edge, criterion, finding, spec row and capability was `UPDATE`d (content + `last_seen_at`) even when its canonical source record had not changed, and there was no way for a caller to see what an index run would or did change. This workstream adds deterministic, content-fingerprint incremental indexing on top of the existing SQLite schema (no migration, no new table, no change to `context_nodes`/`context_edges`).

## Service API (packages/shall-product/src/contextGraph.js)

### `index({ projectId, mode = 'incremental' })`

- `mode: 'incremental'` (default) — reads the same nine canonical sources as before, but writes only nodes/edges that are new, whose observed content fingerprint changed, or that return from `stale`. Unchanged rows are not touched at all (no `UPDATE`, so their `lastSeenAt` is preserved).
- `mode: 'full'` — the pre-change behaviour: rewrite/heartbeat every observed node and edge. Use for an explicit full refresh.
- Existing fields are preserved with the same meaning: `projectId`, `indexedAt`, `nodesSeen` (observed nodes in the current canonical snapshot), `edgesSeen`, `staleNodes`/`staleEdges` (newly marked stale in this run), `summary`.
- Additive fields:

```js
{
  projectId, mode, indexedAt,
  nodesSeen, edgesSeen, staleNodes, staleEdges,
  changes: {
    nodes: { created, updated, unchanged, revived },   // revived ⊆ updated (stale → fresh)
    edges: { created, updated, unchanged, revived },
  },
  sources: {                        // per canonical source table
    prompt_runs: { scanned, created, updated, unchanged, stale,
                   edges: { created, updated, unchanged } },
    // … acceptance_criteria, prompt_requirements, verification_runs,
    //    verification_findings, objectives, specifications,
    //    spec_requirements, reality_capabilities (always all nine keys)
  },
  changedSources: ['acceptance_criteria'],   // created/updated nodes or edges, or newly stale nodes
  summary,                          // same shape as summary({ projectId })
}
```

### `previewIndex({ projectId, mode = 'incremental' })`

Read-only dry run of the same planning pass: returns `{ projectId, mode, upToDate, nodesSeen, edgesSeen, staleNodes, staleEdges, changes, sources, changedSources, summary }`. `upToDate === true` means the next incremental `index()` would write nothing and mark nothing stale. **No rows are written by preview.** A UI can use this for an "out of date" badge before offering Re-index.

### `capabilities()`

Returns `{ incrementalIndex: true, indexModes: ['incremental','full'], staleDetection: true, semanticSearch: false, embeddings: false, savedViews: false, note }` — an explicit, testable capability boundary.

### `search({ projectId, q })`

Unchanged literal matching (case-insensitive substring over label/summary/source_id). Now additionally returns `semanticSearch: false` and the exported `CONTEXT_SEARCH_BOUNDARY` note: *"Literal case-insensitive substring matching over node labels, summaries and source ids only; no embeddings, vector index or semantic search."*

### Unchanged APIs

`nodes`, `node`, `edges`, `link`, `impact`, `summary` keep their shapes and behaviour. `link()` still writes explicit inferred/observed edges through the old upsert path; indexing never touches inferred links.

## Algorithm

1. Load existing project-scoped `context_nodes` / `context_edges` rows once into maps keyed by `(node_type, source_id)` and `(from, to, relation, provenance)` (the two table UNIQUE keys).
2. Read the nine canonical sources with the exact same SELECTs and field derivations as before (labels, summaries, metadata, edge evidence/sourceRef unchanged).
3. For each planned node compute a SHA-256 fingerprint of canonical JSON over `{ nodeType, sourceId, label, summary, sourceRef, metadata, observed, stale }`; for each observed edge over `{ fromNodeId, toNodeId, relation, provenance, confidence, evidence, sourceRef, stale }`. **Timestamps are excluded.**
4. Compare with the fingerprint recomputed from the persisted row. No stored fingerprint column is required, and rows written by the pre-change code compare equal on the first incremental run after deploy. Existing row ids are reused, so node/edge identity and `firstSeenAt` are preserved.
5. Plan statuses: `created` (no row), `unchanged` (fingerprint equal, incremental mode), `updated` (new/changed content, stale row reviving, or any row in `full` mode). `revived` flags stale → fresh transitions (subset of `updated`).
6. Observed nodes/edges present in the stored graph but absent from the canonical snapshot are marked `stale = 1` (never deleted). Inferred edges are skipped by stale detection. New rows are inserted before edges, so FK order holds.
7. `index()` applies the plan inside one `BEGIN IMMEDIATE`…`COMMIT` transaction (skipped if the caller already owns a transaction).
8. Return the stats above plus a fresh `summary`.

### What counts as a changed source

- Node content fields: label/summary/sourceRef/metadata, observed/stale.
- Edge content fields owned by a record: evidence (e.g. requirement key), sourceRef (`context-graph:index`), confidence (1), stale flag. A changed edge endpoint (e.g. criterion moved to another prompt) makes the old observed edge stale and creates the new one.
- Edge revival can update an edge of an otherwise unchanged source row (e.g. prompt re-created after delete), so `changedSources` is based on node **and** edge and stale counters, not only record content diffs.

## Semantics to know (honest notes)

- **`lastSeenAt` / `lastIndexedAt` under incremental mode:** unchanged rows are not rewritten, so `node.lastSeenAt`, `edge.lastSeenAt` and `summary.lastIndexedAt` (`MAX(last_seen_at)` of observed nodes) mean *the last time that content was written (created, changed or revived)* rather than *the last time an index call ran*. The run time is `index().indexedAt` / `previewIndex()` is read-only. `full` mode restores the old heartbeat meaning.
- **No migration / no new table.** Fingerprints are derived from persisted content; the start-up schema and `schema_migrations` list are unchanged.
- **No fabricated observations:** an empty project indexes to 0 nodes/0 edges and no rows; unchanged sources write nothing; no duplicate nodes/edges are created on re-index; removed records become stale rather than remaining observed; search never expands a query semantically.
- **Limit of detection:** a re-index still scans all canonical rows for the project (cheap SELECTs, same as before). Only writes are incremental; there are no DB triggers, watchers or per-source change logs. `previewIndex` uses the same full read.
- **Manual `observed` links** are still not derived from canonical records, so a canonical re-index marks them stale exactly as the old code did (`link()`'s inferred links are never touched).
- **No scheduler or background index:** incremental `index()` still runs on demand (the V5 roadmap's "no scheduled incremental indexing" line remains true for scheduling); `previewIndex()` lets a caller check freshness before running it.
- **No semantic search, embeddings, vector index, visual canvas, saved filters/views, LLM summaries or graph database.** Those remain out of scope and are surfaced as `false` by `capabilities()`.

## Verification (scope-local)

Run from the worktree:

```bash
node --test packages/shall-product/test/contextGraph.test.js
node --test packages/shall-product/test/*.test.js
node --test apps/local-runtime/test/v5-context-graph-api.test.js
```

Results: contextGraph **8/8 pass** (2 pre-existing + 6 new); full shall-product package **85/85 pass**; existing context graph HTTP API test **1/1 pass**. All tests use in-memory synthetic stores (`:memory:`); no external services.

New tests cover: unchanged re-index (sentinel timestamps prove zero node/edge writes, ids/metadata/firstSeenAt stable); changed source (single node update, no duplicates, criterion moved → old edge stale + new edge created); stale removal and revival (same ids, inferred link preserved, no duplicate rows); empty project (0 nodes/0 edges, zero rows in store, preview up-to-date); literal-only search + capability boundary + validation errors; `previewIndex` read-only diff and `mode: 'full'` heartbeat.

## Handoff — HTTP / UI wiring (not edited here; outside this worker's file scope)

- `apps/local-runtime/src/app.js` `/api/v1/context-graph/index` currently calls `contextGraph.index({ projectId: body.projectId })`. To let users choose, forward `body.mode` (`incremental` default, `full` optional) and return the new `changes`/`sources` fields automatically (they are already in the result).
- Optional: add `GET /api/v1/context-graph/preview?projectId=…` calling `previewIndex({ projectId })` for an "out of date" indicator; `404`/`400` mapping can reuse `productError`.
- `apps/local-runtime/src/v3-client.js` toast reads `nodesSeen`/`edgesSeen`, which still exist. Consider appending `updated/created` counts from `r.changes` and using `r.indexedAt`. The summary card currently shows `summary.lastIndexedAt` as "Last indexed"; under incremental mode it is the latest content write, so label it accordingly or show the last index run time from the response instead.
- No API/UI changes were made by this workstream; the only touched files are the two source/test files and this document.

## Files

- `packages/shall-product/src/contextGraph.js` — incremental planner (`#plan`), applier (`#apply`), `previewIndex`, `capabilities`, exported `CONTEXT_INDEX_MODES` / `CONTEXT_SEARCH_BOUNDARY`, search boundary flag.
- `packages/shall-product/test/contextGraph.test.js` — six added tests; existing two untouched and still passing.
- `docs/implementation/workstreams/context-incremental.md` — this handoff.
