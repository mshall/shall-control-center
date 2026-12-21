# V5 Personal Memory — portable bundles and deterministic lexical retrieval

Status: **partial, service-only increment**. Scope: `packages/shall-product/src/memory.js`,
`packages/shall-product/test/memory.test.js` and this handoff. No migration, route or UI was
changed. Existing owner approval, immutable version history, lazy expiry, scope resolution and
local chat/coding injection remain in place.

## What was added

`MemoryService` now exposes three additive methods. They use only the existing
`memory_entries` / `memory_versions` tables and their append-only triggers.

### 1. Versioned export: `exportBundle({ projectId, scope, includeDeleted })`

- Returns a plain JSON-serialisable owner bundle:
  ```json
  {
    "format": "shall-personal-memory-export",
    "version": 1,
    "exportedAt": "2026-12-21T...Z",
    "filters": { "projectId": null, "scope": null, "includeDeleted": false },
    "entries": [
      {
        "id": "mem_...", "projectId": "p1", "scope": "project", "scopeRef": null,
        "title": "...", "content": "...", "kind": "explicit_owner_instruction",
        "status": "approved", "pinned": false, "expiresAt": null,
        "source": null, "sourceRef": null, "createdBy": "owner",
        "approvedBy": "owner", "approvedAt": "...", "rejectionReason": null,
        "createdAt": "...", "updatedAt": "...",
        "versions": [{ "id": "mv_...", "memoryId": "mem_...", "version": 1,
          "title": "...", "content": "...", "kind": "...", "status": "approved",
          "pinned": false, "expiresAt": null, "changedBy": "owner",
          "changeReason": "created", "createdAt": "..." }]
      }
    ],
    "integrity": { "algorithm": "sha256", "digest": "64 lowercase hex characters" }
  }
  ```
- Constants exported from `memory.js` (and therefore `src/index.js`):
  `MEMORY_EXPORT_FORMAT`, `MEMORY_EXPORT_VERSION = 1`, `MEMORY_EXPORT_LIMITS`.
- `projectId` filter returns strictly that project's entries (no implicit global/personal
  augmentation). `scope` further narrows it. With neither filter the owner gets all scopes.
- Deleted tombstones are excluded by default; pass `includeDeleted: true` for a lossless
  backup/restore bundle. Expiry is settled lazily before export so due entries export as
  `expired` with an appended `system:expiry` version.
- Entries are ordered by `project_id`, `scope`, `id`; versions are ordered by `version`.
  `exportedAt` varies per call, so only `entries` (not the whole bundle) is reproducible
  byte-for-byte. The digest covers every field except `integrity`, including `exportedAt`.
- Limits (fail closed with an explicit error): 2,000 entries, 2,000 versions per entry,
  20,000 versions total and 64 MiB serialised bundle.

### 2. Safe import: `importBundle(input, { projectIdMap, dryRun })`

`input` is a bundle object or JSON string. Returns:

```json
{
  "format": "shall-personal-memory-export", "version": 1, "importedAt": "...",
  "dryRun": false,
  "counts": { "imported": 2, "skipped": 1, "expiredOnImport": 1 },
  "imported": [/* full memory views including versions */],
  "skipped": [{ "id": "mem_...", "reason": "existing-id | duplicate-content | version-id-conflict" }]
}
```

Order of checks and behaviour:

1. **Size, JSON, format and version** are checked first. Unknown format/version is rejected;
   version 1 is the only accepted version.
2. **Integrity**: SHA-256 over canonical JSON (object keys sorted recursively) of the bundle
   without `integrity`, compared with `timingSafeEqual`. Missing or malformed integrity,
   invalid JSON and any changed field (including timestamps) are rejected.
3. **Full structural validation before any write**: scopes, kinds, statuses, booleans, text
   bounds, ISO timestamps, safe ids, contiguous version numbers, unique entry ids and
   unique version ids across the bundle, and latest-version snapshots matching the entry's
   title/content/kind/status/pinned/expiresAt.
4. **Approval coherence**: `proposed` must not carry approval provenance; `approved` requires
   `approvedBy` + `approvedAt`; `rejected` requires a rejection reason and no approval
   provenance; `expired` requires expiry + approval provenance and a due `expiresAt`.
   Temporary context always requires `expiresAt`. Existing approvals and all recorded
   `approvedBy` / `approvedAt` / `changedBy` / `changeReason` / timestamps are preserved
   verbatim. Proposed and rejected entries are never promoted by import.
5. **Stale approvals**: an exported `approved` entry whose `expiresAt` has passed by import
   time is inserted as `expired`; a new version is appended (`system:expiry`,
   `Memory expired at its configured time`) rather than rewriting history. Already-expired
   entries and rejected/proposed/deleted entries keep their exported status.
6. **Dedupe / conflicts (never overwrite)**:
   - same memory id already present -> skipped `existing-id`;
   - same logical content fingerprint already present (or earlier in this bundle) -> skipped
     `duplicate-content`. The fingerprint is project id + scope + scopeRef + kind + title +
     content with Unicode NFKC, lower-case folding and collapsed whitespace. It deliberately
     ignores status, so an active copy cannot resurrect a deleted/rejected entry and an
     unrelated project with identical text is not treated as a duplicate;
   - a version id already owned by another memory -> skipped `version-id-conflict`.
   Skips are reported; the rest of a valid bundle imports. There is no overwrite/merge mode.
7. **Project scoping**: a bundle `projectId` must already exist in the destination or be
   mapped explicitly with `projectIdMap: { sourceProjectId: destinationProjectId }`; each
   destination must exist. Distinct exported projects may not be mapped to the same
   destination (fails closed to avoid collapsing isolation). Global-only scopes still cannot
   be project-scoped. A project id left unmapped but already existing in the destination is
   accepted as-is. `projectIdMap` is validated before any insert.
8. **Atomic + dry-run**: pre-validation happens before writes; inserts/expiry run in a
   SQLite `SAVEPOINT` and roll back on any error. `dryRun: true` performs the same checks and
   simulated inserts inside the savepoint, returns the result, then rolls back, so previews
   leave no entries or versions behind.

**Integrity boundary:** the SHA-256 digest is unkeyed. It detects accidental corruption and
edits made without recomputing it, but it is **not an authenticity signature**. Anyone who
can alter a bundle can reseal it, including inventing a coherent approved entry. Import is an
explicit owner action and must only accept owner-supplied bundles over an authenticated,
CSRF-protected route. Do not describe the digest as proof of origin or independent approval.
The bundle is plaintext JSON and may contain sensitive personal memory; no encryption or
redaction is performed here.

### 3. Deterministic lexical retrieval: `retrieve({ projectId, query, limit })`

- `projectId` is required and must exist. The visibility boundary is exactly the existing
  `resolve()` boundary: `status = 'approved'` plus `(project_id = projectId OR (project_id IS
  NULL AND scope = 'global_engineering'))`. Personal, org/workspace/role/agent scopes, other
  projects, proposed/rejected/deleted/expired entries are never returned. Expiry is settled
  before querying.
- `query` is optional (empty = approved-memory browse). It is NFKC-normalised, lower-cased
  and split into Unicode letter/number tokens. No stemming, synonym expansion, fuzzy match,
  embedding or semantic ranking. Every query term must occur as a whole token in title or
  content (`match: 'all'`). Hyphenated words split into tokens.
- Score is deterministic: term occurrences in title x3 plus term occurrences in content x1.
  Ties break by pinned desc, updatedAt desc, id asc. With no query all scores are 0 and the
  same pinned/updated/id order applies. Returned `terms` are de-duplicated lowercase tokens.
- Returns `{ projectId, query, terms, mode: 'lexical', semantic: false, match: 'all',
  scoring, total, returned, results }`; each result is the memory view plus integer `score`
  (no version history). `total` is the count before `limit`.
- Input bounds: query at most 500 characters and must contain a letter/number when non-empty;
  `limit` integer 1..50 (default 20). Failure returns the service error messages, not silently
  loose matching.

## Local injection preserved

`resolve()` was not changed. Local conversational and local coding-agent paths in
`apps/local-runtime/src/app.js` still call `resolve({ projectId })`, so imported approved
memories become injectable only after commit, only in their declared project or as global
engineering standards, and are never injected from personal/other-project scopes. The scoped
service tests verify `resolve()` on imported and mapped data. Existing HTTP/injection tests
were re-run unchanged (see below).

## API / UI wiring still required (not in this commit)

1. **Routes** (`apps/local-runtime/src/app.js`, before `/api/v1/memory/:id` so `export` and
   `retrieve` are not captured as ids; `import` is POST):
   - `GET /api/v1/memory/export?projectId=&scope=&includeDeleted=1`: require explicit owner
     authorisation, project access when filtered, pass only allowed filters, return
     `exportBundle()` with `Content-Disposition: attachment` and JSON content type.
   - `POST /api/v1/memory/import`: owner-only + CSRF-protected. Accept
     `{ bundle, projectIdMap?, dryRun? }` (or an explicit raw-bundle upload), cap body size
     before parsing, validate destination project access for every `projectIdMap` target,
     call `importBundle`, return counts/imported/skipped. Recommend a dry-run preview then a
     confirmed commit. Record an owner audit event in the runtime; the service has no audit
     log for the import action itself.
   - `GET /api/v1/memory/retrieve?projectId=&q=&limit=`: reuse the same project-authorisation
     check as `/resolve`, pass `query`/`limit`, return the envelope. Keep `mode`/`semantic`
     in the response and label it “Lexical only — no semantic/embedding search”.
2. **UI** (`apps/local-runtime/src/v3-client.js` Memory view): add **Export bundle** (scope
   selector: current project / all; include deleted toggle), **Import bundle** file picker
   -> preview (`dryRun`) -> confirm, a project mapping step for source project ids (use the
   returned skipped reasons and `expiredOnImport` count visibly), and a search box backed by
   `retrieve`. Never imply semantic search, automatic approval or successful restoration of
   skipped duplicates. No existing button behaviours need changing.
3. No schema migration is needed. If an import audit record is wanted, use a new additive
   migration outside this workstream's file scope.

## Limits / non-goals

- No embeddings, semantic search, synonym matching, stemming or ranking beyond the explicit
  lexical score above. `retrieve()` is not a replacement for `resolve()` context injection.
- No signed bundles, encryption, redaction, provider/model upload or cross-tenant export.
- No overwrite/merge of an existing memory; duplicate-content dedupe can skip an incoming
  entry whose text matches a local entry (including tombstones), by design. No per-entry
  conflict resolution UI contract yet.
- No provider-CLI/subscription injection, plugin/MCP exposure, org/workspace/role/agent
  inheritance or conflict-resolution workflow; those existing V5 gaps remain.
- Import trusts coherent owner-supplied approval records (see integrity boundary); it does
  not re-run destination approval. The digest is corruption/tamper-evidence only.
- Bundle size/entry/version limits are constants in `memory.js`; API body limits must be
  configured to match or be tighter than the 64 MiB service cap.

## Verification

Run from the worker worktree on branch `swarm/memory`:

```bash
node --test packages/shall-product/test/memory.test.js
npm test -w @shall/shall-product
node --test apps/local-runtime/test/v5-memory-api.test.js apps/local-runtime/test/v5-memory-integration.test.js
```

Expected / observed:

- scoped memory tests: **7 pass, 0 fail** (the two pre-existing tests plus five new tests for
  roundtrip across all statuses including blank optional provenance; corruption/version/
  approval coherence and atomic rejection; stale-expiry append, content dedupe, tombstone
  non-resurrection and dry-run; deterministic approved-only lexical retrieval; project-scoped
  export/mapped import/isolation).
- full `@shall/shall-product` package: **120 pass, 0 fail**.
- existing V5 memory HTTP + local conversation injection tests: **2 pass, 0 fail** (coding
  injection is covered by the unchanged app path and existing suite; no app file edited).

Changes are committed only in the assigned worktree files on `swarm/memory`; lead owns
integration.
