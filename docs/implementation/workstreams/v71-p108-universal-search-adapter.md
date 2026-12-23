# V7.1 P1-02 — read-only SQLite -> authorized Universal Search adapter

**Status:** **BUILT · FIXTURE_TESTED** — read-only adapter, tests and handoff only. No `app.js`/HTTP route/UI/schema/migration/`index.js`/package-manifest change; the adapter is not imported anywhere yet.
**Task ID:** SW-379/P1-02 · **Timeline tree:** `tree-5b69afa374319480` (parent owns task-tree updates)
**Branch:** `swarm/v71-p108-universal-search-adapter` · **Base:** `dfd94013cbe1797dd94c52946721d171ccffd3ba` (`dfd9401`) · **Worktree:** `.worktrees/worker-379-search-adapter`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Directive anchors:** `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` P1-02; `docs/implementation/workstreams/v10-p102-universal-search.md`; `packages/shall-product/src/universalSearch.js`; `packages/shall-product/src/principalAuthorization.js`; `packages/shall-product/src/workspaceLifecycle.js`.

> **Read-only boundary:** this slice maps real persisted runtime rows into the existing pure Universal Search core. It never writes, never opens the SQLite file read-write, never calls a route or runtime mutator, and never reads the wall clock. Caller-supplied roles, owners, tenants, ACLs or records are not inputs. Unauthorized, deleted, archived, expired, unknown-ownership and missing-source categories are excluded before content is selected.

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `apps/local-runtime/src/universalSearchAdapter.js` | NEW — SQLite membership lookup, two-phase authorized record loader, core `buildUniversalSearchIndex`/`searchUniversalSearch` wrappers, content-free provenance/limits |
| `apps/local-runtime/test/v7-p108-universal-search-adapter.test.js` | NEW — 17 `node:test` tests on a real temp SQLite file with all 67 migrations applied |
| `docs/implementation/workstreams/v71-p108-universal-search-adapter.md` | NEW — this handoff |

No `app.js`, route, migration/schema, `index.js`, UI/client, scheduler, `universalSearch.js`, `principalAuthorization.js`, `workspaceLifecycle.js` or package manifest was touched. The adapter is not imported by any other module yet.

## 2. Public API

```js
import {
  UNIVERSAL_SEARCH_ADAPTER_SCHEMA,          // 'shall.universalSearchAdapter.v1'
  UNIVERSAL_SEARCH_ADAPTER_VERSION,          // 1
  UNIVERSAL_SEARCH_ADAPTER_ACCESS_SCHEMA,   // 'shall.universalSearchAdapter.access.v1'
  UNIVERSAL_SEARCH_ADAPTER_PROVENANCE_SCHEMA, // 'shall.universalSearchAdapter.provenance.v1'
  UNIVERSAL_SEARCH_ADAPTER_SOURCES_SCHEMA,  // 'shall.universalSearchAdapter.sources.v1'
  UNIVERSAL_SEARCH_ADAPTER_INDEX_SCHEMA,    // 'shall.universalSearchAdapter.index.v1'
  UNIVERSAL_SEARCH_ADAPTER_SEARCH_SCHEMA,   // 'shall.universalSearchAdapter.search.v1'
  UNIVERSAL_SEARCH_ADAPTER_CATEGORY_SOURCES, // frozen per-category descriptors + missing reasons
  UNIVERSAL_SEARCH_ADAPTER_MISSING_CATEGORIES, // ['chats','templates','plugins']
  UNIVERSAL_SEARCH_ADAPTER_LIMITATIONS,      // frozen string[]
  UNIVERSAL_SEARCH_ADAPTER_OWNERSHIP_POLICY, // frozen policy map
  UniversalSearchAdapterError,               // .code is stable, .cause may hold the SQLite error
  resolveUniversalSearchAccess,              // (db, { userId, workspaceId, accountId? }) -> frozen access
  loadUniversalSearchSources,                // (db, { userId, workspaceId, accountId?, now|clock }) -> authorized records + provenance
  buildUniversalSearchIndexFromSqlite,       // (dbPath, same options) -> { allowed, access, provenance, index }
  searchUniversalSearchFromSqlite,           // (dbPath, + query/search filters) -> { allowed, access, provenance, index, result }
  universalSearchFromSqlite,                 // alias of searchUniversalSearchFromSqlite
} from './apps/local-runtime/src/universalSearchAdapter.js';
```

Direct file import only — no package export was added. `userId` must come from the already-authenticated session at the integration boundary. The adapter re-verifies account + membership + role rows; it does not authenticate a request and must never receive `userId` straight from an untrusted body.

### 2.1 Call sequence

1. `resolveUniversalSearchAccess(db, { userId, workspaceId, accountId? })` — pure SELECT lookup of the persisted authority rows. No record content is touched. `db` is a caller-opened `node:sqlite` `DatabaseSync` handle.
2. `loadUniversalSearchSources(db, { userId, workspaceId, accountId?, now|clock })` — runs the authority lookup, then authorizes source metadata before selecting any content column. Returns frozen `{ schema, version, generatedAt, readOnly: true, access, records, provenance }`.
3. `buildUniversalSearchIndexFromSqlite(dbPath, options)` — opens `new DatabaseSync(dbPath, { readOnly: true })`, loads, builds the pure `shall.universalSearch.index.v1` index, closes in `finally`. Returns frozen `{ schema, version, generatedAt, readOnly: true, allowed, access, provenance, index }`.
4. `searchUniversalSearchFromSqlite(dbPath, options)` — same plus a pure `searchUniversalSearch(index, query, options)` call. Returns frozen `{ schema, version, generatedAt, readOnly: true, allowed, access, provenance, index, result }`; `result` is the unmodified `shall.universalSearch.result.v1` object from the pure core.

`loadUniversalSearchSources` accepts only `{ userId, workspaceId, accountId?, now|clock }`; it does not accept `query` or search filters. Build accepts the same set. Search additionally accepts `query`, `categories`/`category`, `types`/`type`, `projectIds`/`projectId`, `tags`/`tag`, `updatedWithinDays`/`recentDays`, `filters`, `limit`, `offset`, `sort` — the exact filter vocabulary the pure core already validates. Any other option name is rejected with `universalSearchAdapter/invalid-options`; a body cannot smuggle `role`, `roles`, `isOwner`, `ownerId`, `tenantId`, `workspaceMembers`, `records`, etc.

`now` and `clock` are mutually exclusive and one is **required** on load/build/search. The resolved value is normalised once for the whole call (index `builtAt`, result `generatedAt`, provenance `generatedAt`, memory expiry, core `updatedWithinDays`). `clock` is called exactly once. Omitting both throws `universalSearchAdapter/invalid-clock`; the adapter never reads `Date.now()`.

### 2.2 Access shape

```js
{
  schema: 'shall.universalSearchAdapter.access.v1', version: 1,
  userId, workspaceId,
  accountId: string | null, organizationId: string | null, tenantId: string | null,
  membershipId: string | null, roles: string[],       // sorted persisted role names
  verifiedMembership: boolean, readAllowed: boolean,
  workspaceLifecycle: 'active' | 'archived' | 'invalid' | null,
  allowed: boolean, reason: string, basis: 'verified-membership' | null
}
```

`reason` is `allowed` or one of, in evaluation order: `user-not-found`, `user-inactive`, `account-missing`, `account-mismatch`, `account-inactive`, `workspace-not-found`, `tenant-mismatch`, `membership-missing`, `membership-inactive`, `membership-revoked`, `role-not-allowed`, `workspace-lifecycle-invalid`, `workspace-archived`. A denied result is still a frozen descriptor, never content.

### 2.3 Result wrapper shape

```js
{
  schema: 'shall.universalSearchAdapter.search.v1', version: 1,
  generatedAt: '<injected now as ISO>', readOnly: true,
  allowed: boolean, access, provenance,
  index, // shall.universalSearch.index.v1 (empty: recordCount 0 when denied)
  result // shall.universalSearch.result.v1 (total 0 / empty when denied)
}
```

**Authority signal is `allowed` / `access.allowed`.** For a denied caller the wrapper builds the pure core index/search from zero records with the requested principal ids, so the pure `result.denied` remains `false` (the core identity check passes); consumers must gate on the wrapper's `allowed`/`access` fields. No denied title, body, count, id or vocabulary reaches the index or result.

### 2.4 Error codes

`UniversalSearchAdapterError.code` is one of: `universalSearchAdapter/invalid-options`, `invalid-store`, `sqlite-open-failed`, `store-error`, `invalid-clock`, `invalid-user`, `invalid-workspace`, `invalid-account`. SQLite failure messages are replaced with a stable code; the underlying error is on `.cause` for server-side diagnosis. Pure-core errors (`universalSearch/invalid-query`, `invalid-filter`, `invalid-category`, `invalid-limit`, `invalid-offset`, `invalid-sort`, …) propagate unchanged from the search/build call.

## 3. Authorization (persisted rows only, fail closed)

For the requested `workspaceId` and `userId`, in order:

1. `users`: row exists and `status = 'active'`.
2. `shall_accounts`: row for `user_id`, `status = 'active'`. If the caller supplied `accountId`, it must equal this derived account id.
3. `workspaces w JOIN organizations o ON o.id = w.org_id`: workspace exists; `o.tenant_id = users.tenant_id`.
4. `shall_account_memberships`: row for `(account.id, workspace.org_id)`; `status = 'active'` and `revoked_at` is NULL/blank.
5. `shall_account_membership_roles`: at least one persisted role for that membership where `roleCan(role, 'read')` is true (imported from `principalAuthorization.js`; unknown roles grant nothing). Roles are sorted; `roles` is never caller-supplied.
6. `workforce_settings['workspace_lifecycle_v1']`: missing = active; `archived[workspaceId]` present = `workspace-archived`; invalid JSON / non-record / non-record `archived` = `workspace-lifecycle-invalid` → denied for every request. Mirrors `PrincipalAuthorizationService.#workspaceState()`.

There is **no fallback to legacy `org_members`** and no fallback to `users.role`. A user with an active account but no membership row is denied; a legacy `org_members` row without a normalized account/membership is denied (`account-missing`). No cache is used: revoking a membership or deleting the last read role denies the very next call.

Explicit `shall_resource_shares` grants are **not** consulted in this slice. A share-only principal is denied; document that as a known gap if share-aware search is required later.

## 4. Real persisted sources

| Category | Available | Source table(s) | Indexed (allowlisted) fields | Authorization / exclusions |
|---|---|---|---|---|
| `projects` | yes | `projects` | title=`name`; description=`description ?? product_name`; `projectId`=id; createdAt | only `workspace_id = requested workspace`; `status` archived/deleted/revoked excluded. No `updated_at` column exists, so core recency falls back to `created_at`. |
| `prompts` | yes | `prompt_runs` (+ `conversations` metadata for parent check) | title=`title` or first 120 redacted chars of `prompt_text` or id; body=`prompt_text`; `model`; `projectId`; createdAt/updatedAt | project must be an active project in the requested workspace; a prompt with `conversation_id` needs that conversation to be non-archived and non-deleted. `output_text`, `error`, `steps_json`, `context_json`, `metadata_json` are never selected. |
| `tasks` | goals only | `goals` + current `goal_revisions` | `type='goal'`; title; body=current revision `objective`; `projectId`; createdAt/updatedAt | goal must be in the requested workspace, state not archived/deleted/revoked, `archived_at` and `deleted_at` blank, and `project_id` (if set) an active project in the workspace. Only the `objective` string is read from `content_json`; `requiredCredentials`, checkpoints and every other revision field are dropped before indexing. `work_items` are **not** indexed. |
| `memory` | yes | `memory_entries` | title; body=`content`; `scope`; `projectId` (resolved parent when scope names one); createdAt/updatedAt | `status='approved'` only; `expires_at` absent or strictly after injected now (invalid/expired excluded); scope must resolve to the principal (see §4.1). `pinned` is not consulted. Proposed/rejected/expired/deleted excluded. |
| `files` | metadata only | `attachments` | title=`filename`; `mimeType`=`mime`; `extension` derived from filename; `projectId`; createdAt | active project in requested workspace. Attachment bytes are never read; `path`, `sha256`, `size_bytes` are not selected or indexed. |
| `chats` | **no** | — | — | `reason: 'no-persisted-message-source'`. `conversations` has only titles; titles are read as metadata for the prompt parent check but are not indexed as chats. |
| `templates` | **no** | — | — | `reason: 'legacy-template-ownership-unverified'`. |
| `plugins` | **no** | — | — | `reason: 'instance-global-owner-only'`. `plugins` has no workspace/account ownership columns; its config/manifest are never read. |

Unavailable categories are named in `provenance.missingCategories` (`['chats','templates','plugins']`) and each has `available:false`, `source:null`, a non-empty `reason` and `count:0`. `tasks` is available only through goals (not a full task index).

### 4.1 Memory scope resolution

The adapter is stricter than a bare "project_id exists" check: the persisted `scope` is the first-class visibility decision. A `project_id` column, when set, must also be an authorized active project in the requested workspace.

| `scope` | Rule |
|---|---|
| `workspace` | `scope_ref === requested workspaceId` |
| `organization` | `scope_ref === verified organizationId` (from the workspace row) |
| `project` | `scope_ref` (or `project_id`) is an active project in the requested workspace; if `project_id` is also set it must agree |
| `repository` | `scope_ref` resolves (`repositories.id → project_id`) to an active project in the requested workspace; `project_id` if set must agree |
| `conversation` | `scope_ref` resolves to a non-archived, non-deleted conversation in the requested workspace; `project_id` if set must agree |
| `personal`, `agent`, `role`, `temporary_session`, `global_engineering` | creator-owned: persisted `created_by === verified userId` exactly; `project_id` if set must be an active project in the workspace |
| unknown / any other value | excluded |

`global_engineering` is treated as creator-owned here (matching `principalAuthorization`), not as an unscoped project-wide set — a documented conservative choice. Legacy `created_by = 'owner'`, NULL or arbitrary free text is **never** mapped to the real owner.

## 5. Authorization before content (two-phase reads)

Authorization is applied on metadata rows first; any excluded id is removed **before** a content-bearing SELECT is prepared:

- **projects**: `SELECT id, status FROM projects WHERE workspace_id = ?` → content `SELECT id, name, product_name, description, created_at ... WHERE id IN (json_each(authorizedIds))`.
- **prompt_runs**: metadata `id, project_id, conversation_id, created_at, updated_at` → content `SELECT id, title, prompt_text, model ... WHERE id IN (authorized prompt ids)`.
- **goals**: metadata `id, project_id, state, current_revision, archived_at, deleted_at, ...` → `SELECT id, title FROM goals WHERE id IN (authorized goal ids)`; revision objective only for those ids.
- **memory_entries**: metadata `id, project_id, scope, scope_ref, status, expires_at, created_by, created_at, updated_at` → `SELECT id, title, content FROM memory_entries WHERE id IN (authorized approved memory ids)`.
- **attachments**: metadata `id, project_id, created_at` → `SELECT id, filename, mime FROM attachments WHERE id IN (authorized attachment ids)`.
- **denied access**: returns before any record-table query at all (`projects`, `prompt_runs`, `goals`, `memory_entries`, `attachments`, `conversations`, `repositories`, `plugins` are not queried).

The test suite wraps the database handle to record every SQL call and asserts the content SELECTs receive only the authorized id sets (excluded/deleted ids are absent) and every statement starts with `SELECT`.

## 6. Unknown / unpinned ownership and the "unknown" categories

No ownership is guessed from free text:

- personal-like memory (`personal`, `agent`, `role`, `temporary_session`, `global_engineering`) requires `created_by === verified userId`; legacy `created_by='owner'` or NULL is excluded;
- `workspace`/`organization`/`project`/`repository`/`conversation` memory with NULL or dangling `scope_ref` (and no resolvable parent) is excluded;
- `plugins` (instance-global, no workspace ownership) are excluded for membership principals rather than treated as workspace data;
- attachment record ownership is the active project parent; the storage path is never trusted or displayed;
- explicit `shall_resource_shares` grants are not interpreted as membership.

`provenance.ownershipPolicy` carries the same statements in machine-readable form. `provenance.categories` marks unavailable categories as needing an authorized source before they can be indexed.

## 7. Provenance, counts and limitations

Every load/build/search returns content-free `provenance`:

```js
{
  schema: 'shall.universalSearchAdapter.provenance.v1', version: 1,
  generatedAt, readOnly: true, contentFree: true,
  access: { allowed, reason, basis, verifiedMembership },
  indexed, // total records (matches index.recordCount in build/search)
  categories: {
    projects: { available, source, fields, note?, count },
    chats: { available: false, source: null, fields: [], reason, count: 0 },
    // … one entry for every UNIVERSAL_SEARCH_CATEGORIES key, in core order
  },
  missingCategories: ['chats','templates','plugins'],
  ownershipPolicy, limitations
}
```

`provenance.categories[category].count` equals `index.counts[category]` in build/search results; `provenance.indexed` equals `index.recordCount`. For a denied call every count is 0. Provenance contains no titles, bodies, ids, vocabulary or sentinel values. `UNIVERSAL_SEARCH_ADAPTER_LIMITATIONS` is a frozen list of the honesty limits: read-only SELECTs, membership rows required, body spoof rejected, no share consultation, lifecycle fail-closed, indexed categories and missing categories, sensitive fields never indexed, memory approval/expiry/scope rules, unknown ownership excluded, pinned ignored for ranking, injected time only, no cache.

## 8. Read-only, time and determinism invariants

- Only `db.prepare(sql).all/get` SELECT statements are issued. No `exec`, `.run`, PRAGMA, migration, temp table, ATTACH, cache or filesystem write. `new DatabaseSync(dbPath, { readOnly: true })` is closed in `finally`.
- No `Date.now`, implicit `new Date()`, `Math.random`, `fetch`, timers, `process.*`, fs/net imports or environment reads. `new Date(ms).toISOString()` only normalises the injected instant.
- `index.builtAt === result.generatedAt === provenance.generatedAt === injected now` (ISO). `updatedWithinDays` and memory expiry use that same instant.
- Same injected now + unchanged DB ⇒ same index/result digest, order, snippets and highlights. The pure core produces bilingual normalization, snippets/highlights, groups and digests; the adapter adds no ranking of its own.
- Input records are not mutated (new mapped objects); outputs are deeply frozen. Attachment `sha256`/`size_bytes`/`path` rows stay untouched; the SQLite file bytes, size and directory listing are identical before/after adapter calls in the test suite.

## 9. Tests

`apps/local-runtime/test/v7-p108-universal-search-adapter.test.js` (17 tests, real temp SQLite via `packages/shall-store/src/migrate.js` → exactly 67 migrations, then `PRAGMA journal_mode = DELETE`):

1. fixture uses all 67 real migrations; adapter schema/version exports.
2. owner finds own workspace data in English with snippets/highlights/groups and injected timestamps.
3. Arabic diacritic-folded query finds authorized memory + prompt; plain form works too.
4. nonowner without an active membership is denied before any record-table query/content read.
5. denial reasons: missing membership, wrong org, legacy-only, revoked membership, no role, missing user.
6. body-supplied roles/owners/records rejected; `accountId` must match derived account.
7. second active member sees shared workspace data but never the owner's personal memory/secret; owner never sees the member's private memory.
8. deleted/archived/expired/proposed/unpinned/dangling/other-workspace records are excluded and never reach content SELECTs (recording DB handle).
9. membership revocation, stale `revoked_at`, removed read role take effect on the next call.
10. workspace archive markers honoured; corrupt lifecycle state fails closed; wrong shape fails closed.
11. secret-like text redacted in index/snippets; prompt output/error, goal requiredCredentials, plugin config, attachment path never indexed.
12. SQLite bytes SHA-256/size/dir listing unchanged; attachment sha/size/path rows unchanged.
13. injected now required, clock called once, `updatedWithinDays` honour injected now, later now changes generatedAt/builtAt.
14. provenance content-free, missing categories/reasons, counts equal index counts, denied counts zero.
15. deterministic digests; blank query returns empty without dumping records.
16. invalid store/path/identity/options error codes.
17. source scan: SELECT-only, readOnly, no wall clock, random, timers, network, process, PRAGMA or mutating SQL.

### Full checks

Observed in this worktree on 2026-12-23 (Asia/Dubai), Node v24.15.0:

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-p108-universal-search-adapter.test.js` | **17 tests · 17 pass · 0 fail · 0 skipped** |
| `npm test --workspace=@shall/local-runtime` | **1753 tests · 1696 pass · 0 fail · 57 skipped · 0 cancelled** (exit 0) |
| `npm test` (repo root, all 26 workspaces) | **3775 tests · 3716 pass · 0 fail · 59 skipped · 0 cancelled** (exit 0) |
| `node --check` on both new JS files | PASS |
| `npm run secret-scan` | **passed: 1658 tracked text files, 0 findings** (current tree only) |

The first full-suite run hit two failures in the unrelated `v10-r03-synthetic-portfolio-rehearsal.test.js` because another swarm worker's concurrent run created a temp directory with the same `shall-v10-r03-sw352-*` prefix while that test counted remaining entries. Re-running that file in isolation passed **20/20**, and the second full root run above passed with zero failures. No file outside this slice was changed by this worker; the full-suite timestamp churn in `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was reverted to `HEAD` before this commit.

## 10. Known gaps / handoff

- **Not wired:** no `app.js` import, HTTP route, UI/components, `index.js` re-export, scheduler or package export. The adapter is additive and safe to import directly.
- **Not indexed:** chats (no persisted message source), templates (legacy unverified ownership), plugins (instance-global owner-only), work_items/tasks beyond goals. A later slice should add explicit sources plus provenance, not infer them from other tables.
- **Not consulted:** `shall_resource_shares`; share-only principals are denied. A later slice can load valid share grants into the authorized workspace/project id sets (with expiry at injected now) and should extend `access.reason` accordingly.
- **No cross-workspace index:** one call is bound to one verified workspace/user pair. Multiple calls or a caller-level union would be a later wiring choice.
- **Sensitive fields deliberately omitted:** prompt `output_text`/`error`/`steps_json`/`context_json`, goal `requiredCredentials`/checkpoints, attachment bytes/path/sha256/size, plugin config/manifest, memory version history. `prompt_runs.prompt_text` and approved memory `content` are indexed/redacted because they are the user-visible searchable content; the pure core's bounded secret redaction runs over all indexed fields and snippets.
- **`result.denied` caveat:** for adapter-denied callers the pure result's `denied` is `false`; gate on wrapper `allowed`/`access.allowed` (see §2.3).
- **No direct HTTP/UI test** (out of scope): verification is the isolated temp-SQLite fixture suite + package/full regression suites + secret scan.

Suggested integration after merge: an authenticated route takes the session's verified `userId`/`workspaceId` and injects `now`, calls `searchUniversalSearchFromSqlite(dbPath, { userId, workspaceId, query, ...filters, now })`, returns `{ allowed, access, result, provenance }`. Gate on `allowed`; never accept `userId`, `role`, `ownerId`, `tenantId` or `workspaceMembers` from the request body. If denied, return an empty/404-shaped response. No server, watcher or background job was left running by this worker.
