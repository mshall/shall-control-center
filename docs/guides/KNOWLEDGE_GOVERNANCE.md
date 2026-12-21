# Knowledge Governance (engineering memory)

**Status: BUILT / FIXTURE_TESTED; governance HTTP routes wired, dedicated UI controls pending.**

`apps/local-runtime/src/app.js` retains the original v1 knowledge routes and now also exposes
project-scoped governance routes (`/api/v1/knowledge/search`, `/:id`, PATCH edit, pin/unpin/delete/restore/retention,
`/:id/versions`, `/retention/apply`); export/import v1 routes use the safe governance wrappers. The dedicated
UI does not yet render all governance controls. The module is additive and importable today:

```js
import { KnowledgeService } from './packages/shall-knowledge/src/index.js';
import {
  pinKnowledgeRecord, unpinKnowledgeRecord,
  softDeleteKnowledgeRecord, restoreKnowledgeRecord,
  getKnowledgeRecord, editKnowledgeRecord, setKnowledgeRetention,
  searchKnowledge, listKnowledgeVersions, freshnessFor,
  exportKnowledgePackage, importKnowledgePackage, applyRetention,
  KnowledgeConflictError,
} from './packages/shall-knowledge/src/governance.js';
```

From another workspace package: `@shall/shall-knowledge/src/governance.js`
(the package has no `exports` map, so the subpath resolves through the workspace link).

## Files

| File | What it adds |
| --- | --- |
| `packages/shall-store/migrations/0013_knowledge_governance.sql` | Nullable governance columns, `knowledge_record_versions`, indexes, version/cleanup triggers |
| `packages/shall-knowledge/src/governance.js` | Project-scoped governance API (this guide) |
| `packages/shall-knowledge/test/governance.test.js` | Upgrade, ownership, lifecycle, conflict, search, export/import, retention tests |
| `docs/guides/KNOWLEDGE_GOVERNANCE.md` | This guide |

No existing file was edited. `KnowledgeService` in `packages/shall-knowledge/src/index.js`
is byte-for-byte unchanged, so existing upsert / verify / list / coverage / export /
import behaviour and the existing tests are preserved. `migrate(db)` picks up `0013`
automatically.

## Data model (migration 0013)

`knowledge_records` gains five nullable columns:

| Column | Meaning |
| --- | --- |
| `pinned_at` | ISO timestamp when the record was pinned; `NULL` = not pinned |
| `retention_until` | ISO deadline; only consulted by `applyRetention` |
| `deleted_at` | Soft-delete (tombstone) timestamp; `NULL` = live |
| `deleted_reason` | Mandatory human/system reason for the soft delete |
| `updated_by` | Last governance actor (free-form string, e.g. user id) |

`knowledge_record_versions` stores superseded states:

| Column | Meaning |
| --- | --- |
| `id` | `krv_<random>` primary key |
| `record_id` | FK to `knowledge_records(id) ON DELETE CASCADE` |
| `doc_version` | `doc_version` of the **old** row (`OLD.doc_version`) |
| `snapshot_json` | Complete `OLD` row as JSON, including all new governance columns and JSON `null`s |
| `changed_by` | `NEW.updated_by` at the moment of the update (nullable) |
| `changed_at` | Timestamp the snapshot was taken |

Indexes: `idx_knowledge_record_versions_record(record_id, changed_at)`,
`idx_knowledge_project_pinned(project_id, pinned_at)`,
`idx_knowledge_project_deleted(project_id, deleted_at)`,
`idx_knowledge_project_retention(project_id, retention_until)`.

### Version trigger semantics

`trg_knowledge_records_version_au` is an `AFTER UPDATE OF content, source_uri,
classification, doc_version` trigger. It inserts the OLD row when at least one of those
four values actually changed, using `IS NOT` comparisons so `NULL` → value and value →
`NULL` (especially `source_uri`) snapshot correctly. `json_object(...)` writes explicit
JSON `null` for null columns. A same-value `UPDATE` naming a tracked column does **not**
snapshot. Updates to pin, retention, verification, deletion or actor metadata do **not**
snapshot: those are governance/lifecycle changes, not new content versions.

`changed_by` is whatever `NEW.updated_by` is after the update. `editKnowledgeRecord`
sets it from its `changedBy` argument (`COALESCE(changedBy, previous updated_by)`), so
governance edits attribute the actor. Raw SQL that does not set `updated_by` inherits
the row's previous actor (or `NULL`), and reads back as such.

`trg_knowledge_records_versions_ad` plus `ON DELETE CASCADE` clean history when a
legacy maintenance path hard-deletes a row. Governance itself never hard-deletes data.

### Upgrade safety

All new columns are nullable and the table/triggers/indexes are additive. A test applies
migrations `0001..0012`, inserts and verifies a knowledge record through the original
`KnowledgeService`, then runs `migrate()`: only `0013_knowledge_governance` runs, the old
row survives with `NULL` governance columns, the old service still works, and the
governance functions operate on the legacy row.

## Project ownership (fail-closed)

Every exported function except the pure `freshnessFor` helper requires an explicit
`projectId` (non-empty string, no surrounding whitespace). It must name an existing
`projects` row. Record operations look up `WHERE id = ? AND project_id = ?` and throw
the same `knowledge record not found in the explicit project` error whether the id does
not exist or belongs to another project, so one project cannot probe another's ids.
There are no default/ambient project scopes and no cross-project fallbacks. `search`,
`export` and `retention` always include `project_id = ?` in their SQL; imports reject a
package whose `projectId` differs from the explicit target.

`service` (for export/import) is optional; when omitted a `KnowledgeService(db)` is
created. A supplied service must be bound to the **same store handle** (`service.db === db`)
or the call is refused.

## API reference

All functions throw `Error` with a clear message on invalid input; none silently fall back
to another project.

| Function | Returns |
| --- | --- |
| `getKnowledgeRecord(db, { recordId, projectId, includeDeleted = false, now = new Date() })` | camelCase record view |
| `pinKnowledgeRecord(db, { recordId, projectId, pinned = true, changedBy = null })` | `{ id, pinned, pinnedAt, changed }` |
| `unpinKnowledgeRecord(db, { recordId, projectId, changedBy = null })` | same shape, `pinned: false` |
| `softDeleteKnowledgeRecord(db, { recordId, projectId, reason, changedBy = null })` | `{ id, deleted: true, alreadyDeleted, deletedAt, deletedReason }` |
| `restoreKnowledgeRecord(db, { recordId, projectId, changedBy = null })` | `{ id, deleted: false, restored, deletedAt: null }` |
| `editKnowledgeRecord(db, { recordId, projectId, content?, sourceUri?, classification?, expectedDocVersion?, expectedContentHash?, changedBy? })` | `{ id, docVersion, contentHash, changed, changedFields }` |
| `setKnowledgeRetention(db, { recordId, projectId, retentionUntil, changedBy = null })` | `{ id, retentionUntil, changed }` |
| `searchKnowledge(db, { projectId, query = null, category = null, includeDeleted = false, limit = 50, now = new Date() })` | array of record views |
| `listKnowledgeVersions(db, { recordId, projectId })` | `[{ id, recordId, docVersion, changedBy, changedAt, snapshot }]` oldest first |
| `freshnessFor(record, now = new Date(), { staleAfterDays = 90 } = {})` | `{ ageDays, stale, verified, needsVerification, basis, staleAfterDays, asOf }` |
| `exportKnowledgePackage(db, { projectId, service? })` | `shall-context-package` v1 package |
| `importKnowledgePackage(db, { projectId, service?, pkg })` | `{ projectId, imported, unchanged, total }` |
| `applyRetention(db, { projectId, now = new Date(), dryRun = false, changedBy = 'system:retention' })` | `{ projectId, now, dryRun, ids, count }` |

Constants: `DEFAULT_STALE_AFTER_DAYS` (90), `RETENTION_DELETE_REASON` (`retention_expired`),
`RETENTION_ACTOR` (`system:retention`), and the `KnowledgeConflictError` class
(`code = 'KNOWLEDGE_CONFLICT'`, `status = 409`, `conflict = true`; details such as
`expectedDocVersion`, `actualDocVersion`, `expectedContentHash`, `actualContentHash`).

### Record view (get + search)

`getKnowledgeRecord` and `searchKnowledge` return camelCase views with metadata:

```js
{
  id, projectId, repositoryId, category, content, sourceUri, gitRev,
  docVersion, contentHash, classification, approvalStatus,
  verificationStatus, verifiedAt,
  source: { uri, gitRev, repositoryId },
  pinned, pinnedAt, retentionUntil,
  deleted, deletedAt, deletedReason,
  createdAt, updatedAt, updatedBy,
  freshness: { ageDays, stale, verified, needsVerification, basis, staleAfterDays, asOf },
}
```

`getKnowledgeRecord` hides deleted records unless `includeDeleted: true` and rejects a
deleted record with `knowledge record is deleted` otherwise.

### Pin / unpin

- `pinned` defaults to `true`; `pinned: false` behaves like unpin. `unpinKnowledgeRecord`
  is a convenience wrapper.
- Idempotent: pinning an already-pinned record keeps the original `pinned_at` and returns
  `changed: false`; unpinning an unpinned record is likewise a no-op.
- Only live records (not soft-deleted) can be pinned/unpinned.
- Pin updates `updated_at`/`updated_by` (when `changedBy` is supplied) and writes
  `knowledge.pinned` / `knowledge.unpinned` audit events. No version snapshot.
- Soft delete preserves `pinned_at`; restore brings the pin state back.

### Soft delete / restore

- Soft delete requires a non-empty `reason` (trimmed before storage) and sets
  `deleted_at`, `deleted_reason`, `updated_at`, `updated_by`. Repeating it is an
  idempotent no-op (`alreadyDeleted: true`, original timestamp/reason kept).
- Nothing is removed: content, row, and version snapshots remain. Search hides tombstoned
  records unless `includeDeleted: true`. A deleted record cannot be edited, pinned, or
  have retention set; `getKnowledgeRecord(..., { includeDeleted: true })` and
  `listKnowledgeVersions` still work.
- `restoreKnowledgeRecord` clears `deleted_at` and `deleted_reason`; restoring a live
  record is a no-op (`restored: false`). `pinned_at` is preserved. `retention_until` is
  preserved too — if it is already in the past, `applyRetention` will retire the restored
  record again unless you extend/clear the deadline first.
- Both audit (`knowledge.soft_deleted`, `knowledge.restored`).

### Edit, conflicts and version history

`editKnowledgeRecord` is the only in-place content edit path. Omitted `content`,
`sourceUri`, or `classification` keep their current value (pass `sourceUri: null` to
clear a source). `gitRev`/`repositoryId` are not editable here.

Optimistic concurrency:

- Pass `expectedDocVersion` and/or `expectedContentHash`. If an expectation does not
  match the current row, a `KnowledgeConflictError` (409, code `KNOWLEDGE_CONFLICT`,
  message contains `conflict`) is thrown and nothing is written.
- The guarded `UPDATE ... WHERE id = ? AND project_id = ? AND doc_version IS ? AND
  content_hash = ? AND deleted_at IS NULL` re-checks state inside the write; zero changed
  rows is also reported as a conflict.

Lineage rules:

- `doc_version` is incremented (`current + 1`, stored as text like the existing service).
- Existing `KnowledgeService.upsert` already appends a **new row** per version of a
  `(project, category, source_uri)` lineage. In-place edit is therefore allowed only on
  the lineage **head** (highest numeric `doc_version`); older rows are immutable history
  and editing one throws a conflict (`only the current version (...) of a lineage may be
  edited`).
- Moving a record to a `source_uri` that another row already uses in the same project
  and category is a conflict (`target source lineage already exists in this project`).
- A no-op edit (`changed: false`, `changedFields: []`) writes neither row nor snapshot.

On a real change the SQLite trigger snapshots the OLD row (with the OLD `doc_version`,
content, hash, classification, source URI, and governance columns at that time), then the
row is updated. `changedFields` reports which of `content`, `classification`, `source_uri`
changed. `listKnowledgeVersions(recordId, projectId)` returns snapshots oldest first
(ownership via the current/soft-deleted record) — the current row plus these snapshots
reconstructs the record's history. Snapshot contents are parsed JSON of the old raw row
(snake_case columns). The audit event is `knowledge.edited`.

> **Pre-existing limitation (not changed here):** the original `upsert` chooses its
> lineage by `created_at DESC` and increments that row's `doc_version`. Multiple rapid
> upserts in the same millisecond can therefore reuse a `doc_version` (observed during
> this work). Governance's head lookup orders by numeric `doc_version` first, so editing
> remains deterministic on its own, but a future `upsert` can still be affected by that
> legacy tie. Fixing `upsert` was outside this scope.

### Search

`searchKnowledge(db, { projectId, query?, category?, includeDeleted = false, limit = 50, now? })`:

- Explicit project + optional category filter; invalid category throws
  `unknown context category`.
- `query` (trimmed; empty string = no text filter) matches `content` or `source_uri`
  case-insensitively via `LIKE ... ESCAPE '\'`. `\`, `%`, and `_` in the query are
  escaped and matched literally — searching `100%`, `a_b`, or `C:\docs` matches only
  those literal strings. `%` or `_` alone do not match everything.
- Deleted records are excluded unless `includeDeleted: true`.
- `limit` must be an integer 1..500 (default 50); anything else throws.
- Ordering: pinned first, then most recently updated (`COALESCE(updated_at, created_at) DESC`),
  then `created_at DESC, id ASC`. No relevance score is computed.
- Results are record views including `source`, `pinned`/`pinnedAt`, `verificationStatus`/
  `verifiedAt`, and `freshness`.

### Freshness

`freshnessFor(record, now, { staleAfterDays = 90 })` is pure and accepts a raw
snake_case row or a camelCase view. Clock basis:

1. `verified_at` when present (after a successful verification),
2. otherwise `updated_at`,
3. otherwise `created_at`.

Returns `ageDays` = whole days since that basis clamped at 0 for future timestamps,
`stale` = `ageDays > staleAfterDays` (missing timestamps count as stale),
`verified` = `verification_status === 'verified'`, `needsVerification = !verified`,
`basis` (`verified_at` / `updated_at` / `created_at` / `null`), `staleAfterDays`, and
`asOf`. `stale` is purely age-based; an old verified record can be stale while
`verified` stays true, and a recent unverified record is not stale but is flagged
`needsVerification`. Invalid `now` or negative threshold throws.

### Retention

`applyRetention(db, { projectId, now = new Date(), dryRun = false, changedBy = 'system:retention' })`:

Eligible rows are exactly those in the project with `deleted_at IS NULL`,
`pinned_at IS NULL`, a non-null parseable `retention_until`, and
`julianday(retention_until) < julianday(now)` (strictly before `now`; the boundary is not
retired). Already-deleted, pinned, future-deadline, no-deadline, and other-project rows
are never selected.

- `dryRun: true` returns the candidate `ids` (ordered by `retention_until`, `id`) and
  `count` without writing anything (no timestamps, no audit).
- Apply soft-deletes those rows with `deleted_at = now`, `deleted_reason =
  'retention_expired'`, `updated_by = changedBy` (default `system:retention`), all in
  one savepoint, and audits one `knowledge.retention_applied` event with the ids.
- **Only soft delete.** There is no hard-delete code path in governance. Verified records
  are retired too when they are expired, unpinned, and live — they stay in the table with
  `verification_status = 'verified'`, content and version history intact, and can be
  restored with `restoreKnowledgeRecord`. If a future policy wants to exempt verified
  records, add it explicitly; this module does not.
- Restoring a retention-deleted record keeps its old `retention_until`, so a later
  `applyRetention` with the same clock will retire it again; call
  `setKnowledgeRetention` to extend/clear first.
- `setKnowledgeRetention(db, { recordId, projectId, retentionUntil, changedBy })` sets an
  ISO-normalised deadline on a live record, or clears it with `null`/omitted. It is
  idempotent, audits `knowledge.retention_set` / `knowledge.retention_cleared`, and never
  snapshots content. Invalid dates and deleted/cross-project records are rejected.

### Export / import

The portable format is unchanged: `shall-context-package` version 1 with `projectId`,
`exportedAt`, `records`, and `packageHash = sha256(JSON.stringify(records))`.

`exportKnowledgePackage(db, { projectId, service? })`:

- Requires an existing explicit project and a service bound to the same store handle.
- Wraps `service.exportPackage(projectId)` (same record fields/format), then removes
  records that are soft-deleted in that project (multiset match on category, source URI,
  docVersion, contentHash) and recomputes `packageHash`. The unchanged legacy
  `KnowledgeService.exportPackage` still includes tombstoned rows; use the governance
  export for live-only packages.
- Pin and retention state are local governance metadata and are intentionally **not**
  part of the v1 package (nor is version history).

`importKnowledgePackage(db, { projectId, service?, pkg })`:

- Validates first, then delegates to `KnowledgeService.importPackage` inside a
  savepoint, returning `{ projectId, imported, unchanged, total }`.
- Rejects before writing: bad `format`/`version`, missing or mismatched
  `pkg.projectId` (`package projectId must match the explicit projectId`), non-array
  `records`, missing/wrong `packageHash` (`hash mismatch`), and any record with an
  unknown category, blank content, invalid classification, wrong-typed `sourceUri`/
  `gitRev`/`docVersion`, invalid `verificationStatus`, or `sha256(content) !==
  contentHash` (`integrity failure`). Pre-validation plus the savepoint means a bad
  record in the middle leaves **no partial import**.
- Ownership is fail-closed: a package exported by project A has `pkg.projectId = A`;
  importing it with an explicit project B is refused and nothing is written. A package
  with no `projectId` is refused. Packages are integrity-protected by hash, not signed:
  a party who can rewrite both `projectId` and `packageHash` can forge a package for a
  target project, so only import packages from a trusted source.
- Delegated behaviour/caveat: the legacy `importPackage` upserts through
  `KnowledgeService.upsert`. If a lineage's latest row is soft-deleted and the incoming
  content is identical, `upsert` reports it unchanged, so import does **not** resurrect
  identical tombstoned content (it stays deleted; use `restoreKnowledgeRecord`
  explicitly). Different content creates a new live version as before.

## Audit events

Governance writes one `audit_events` row per effective mutation, with `project_id` set
and a JSON payload: `knowledge.pinned`, `knowledge.unpinned`, `knowledge.soft_deleted`,
`knowledge.restored`, `knowledge.edited`, `knowledge.retention_set`,
`knowledge.retention_cleared`, `knowledge.retention_applied`. No audit rows are written
for idempotent no-ops, dry runs, reads, or rejected/failed calls (savepoints roll back
both the mutation and its audit row). The existing `knowledge.verified` event from
`verify` is unchanged.

## Not wired yet / integration notes

- **No HTTP routes, UI, or permissions layer** use these functions yet. They are
  library building blocks; `app.js` was intentionally not edited. The existing endpoints
  continue to expose the legacy `KnowledgeService` semantics (they still list/export
  soft-deleted rows, have no pin/retention/search/edit/version endpoints).
- `KnowledgeService.list`, `coverage`, `exportPackage`, `upsert`, and `verify` themselves
  remain deletion-unaware and project-scope-by-argument only. Use governance `search` /
  `exportKnowledgePackage` for live views. A future route layer should pass the already
  validated explicit `projectId` and map `KnowledgeConflictError` to HTTP 409 (missing
  records -> 404, invalid input -> 400).
- `verify` does not create a version snapshot (verification is metadata, not content);
  pin/delete/restore/retention do not either.
- Concurrent writers are serialized by SQLite; the edit path additionally uses a guarded
  UPDATE and savepoints. Multi-process callers still need the normal busy-timeout/retry
  handling used by the rest of the store.

## Verification

```bash
node --test packages/shall-knowledge/test/*.test.js
```

At the time of writing: 18 tests pass (12 new governance tests + the 6 unchanged
existing knowledge tests). Coverage includes: 0012→0013 upgrade on populated data,
schema/trigger creation, ownership rejection for every operation in both directions,
pin/unpin idempotence, soft delete/restore, LIKE escaping (`%`, `_`, `\`), stale-edit
conflicts and `KnowledgeConflictError`, OLD-row snapshots and NULL transitions, raw-SQL
trigger behaviour, non-tracked updates not snapshotting, historical-head and
source-lineage conflicts, freshness math, export filtering + hash, import project
mismatch/tamper/invalid-record atomicity, and retention dry-run/apply skipping pinned,
future, boundary, deleted, and foreign-project rows.

A full `npm test` run was also made. Every suite passes except four **hard-coded
migration expectations** outside this change's file scope, which the integrator must
update when `0013` lands (they fail only because they still list/count the 12 migrations
through `0012`):

- `packages/shall-store/test/store.test.js:8` — expected `migrate()` result array
- `packages/shall-backup/test/backup.test.js:27,31,66` — migration count `12` and list
- `apps/local-runtime/test/app.test.js:47` — `/api/v1/readiness` migrations list

Those files were deliberately not edited (exclusive scope).
