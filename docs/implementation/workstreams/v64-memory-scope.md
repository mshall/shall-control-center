# V6.4 A05 remaining — personal-memory routes project-scoped (w185)

**Worker:** w185-memory-scope · **Branch:** `swarm/v64-memory-scope` · **Worktree:** `.worktrees/worker-185-memory-scope`
**Base:** `c8e59b57f8c9dfd13f7dc6b99560a38c726f0720` · **Date:** 2026-12-22 (Asia/Dubai)
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-memory-scope`
**Status:** BUILT + FIXTURE_TESTED on the swarm branch (real auth-gated `createApp` + real temp SQLite migrations through 0066 + loopback test IdP only). **Not merged, not pushed; no real Google sign-in or browser E2E claimed.**

## 0. Scope files

- `packages/shall-product/src/memory.js` — additive, optional visibility parameters on the read queries (`list`, `summary`, `exportBundle`, `resolve`, `retrieve`). No behavior change when omitted (every legacy/unconfigured caller is unchanged).
- `apps/local-runtime/src/app.js` — memory visibility helpers, the route gate branches, and handler scoping/actor derivation.
- `apps/local-runtime/test/v64-memory-scope.test.js` — **new**, 6 loopback-IdP tests (4 session principals, temp SQLite 0066).
- `docs/implementation/workstreams/v64-memory-scope.md` — this handoff.
- Minimal expectation updates forced by the newly scoped unscoped export:
  - `apps/local-runtime/test/v64-isolation-last.test.js` — test 6 unscoped export now asserts 200 + readable-project entries + a valid recomputed digest (was 403 owner-only).
  - `apps/local-runtime/test/v64-isolation-families.test.js` — test 10 removed `/api/v1/memory/export` from the owner-only loop and asserts the non-owner bundle is 200 with its (empty) readable entries.

No `v3-client`/style/migration/schema/packaging/package-index/lockfile change. **No migration was added**: the slice uses the existing `memory_entries.project_id → projects` relationship (migration 0023) and the existing 0066 head. No new w58 resource type or action. No versioned doc other than this handoff was edited.

## 1. Authorization policy (auth-configured mode)

All memory routes remain behind the live-session gate: signed-out requests are 401. A session is always a DB-derived principal; body identity fields are never trusted.

**Row-scope predicate.** Every memory row with a non-NULL `project_id` is authorized through its **own** project row with the existing w58 project actions:

| Route | Session authorization (after the 401 session gate) |
|---|---|
| `GET /api/v1/memory[?projectId=&scope=&status=&kind=&pinned=&includeDeleted=]` | Explicit `projectId` → w58 project **read**; missing `projectId` → service query filtered in SQL to the caller's `authzAccessibleIds(ctx,'project','read')`. Non-owner rows use the active predicate (below). |
| `GET /api/v1/memory/summary[?projectId=]` | Explicit `projectId` → w58 project **read**; counts are computed over the same SQL-filtered readable set (never a global `COUNT`). |
| `GET /api/v1/memory/resolve?projectId=` | w58 project **read** on `projectId`; missing `projectId` keeps the handler's 400. Non-owner `resolve` excludes `project_id IS NULL` `global_engineering` rows. |
| `GET /api/v1/memory/retrieve?projectId=&q=&limit=` | w58 project **read** on `projectId`; missing `projectId` keeps the handler's 400. Non-owner `retrieve` excludes `project_id IS NULL` legacy `global_engineering` rows **in SQL before ranking/limit**. |
| `GET /api/v1/memory/:id[?projectId=]` | Row's own `project_id` → w58 project **read**; missing/foreign/unreadable row → 404 `authz/not-found`. `?projectId=` mismatch keeps the handler 404. |
| `GET /api/v1/memory/:id/versions` | Row's own `project_id` → w58 project **read**; same 404 vocabulary. |
| `POST /api/v1/memory` | Body `projectId` → w58 project **write** (for every session, owner included). Non-owner without a `projectId` → 400 `authz/invalid-request` (no new NULL-project rows). |
| `PATCH /api/v1/memory/:id` | Row's own `project_id` → w58 project **write**; body `projectId` never authorizes and its mismatch still yields the handler 404. |
| `POST /api/v1/memory/:id/{approve,reject,delete}` | Row's own `project_id` → w58 project **write**. |
| `GET /api/v1/memory/export[?projectId=&scope=&includeDeleted=]` | Explicit `projectId` keeps the w164 **project `export`** action. Unscoped is now admitted for sessions and returns only the readable projects' active entries. `includeDeleted` is forced false for every session export. |
| `POST /api/v1/memory/import` | **Still instance-owner-only** (unchanged): non-owner → 403 `authz/route-not-wired`. Not in this slice. |

**NULL-project rows are instance-owner-only (fail-closed).** Any `memory_entries` row with `project_id IS NULL` (legacy personal/`global_engineering` rows, including one whose `created_by` is the caller's own user id) is hidden from every non-owner session for list/summary/resolve/retrieve/export/by-id/versions and every mutation → 404 `authz/not-found` where the row is addressed by id. Only the instance-owner session (and the session-free legacy runtime) keeps them. This is deliberately narrower than the w58 `memory` resource's scope-based NULL handling.

**Active predicate for non-owner reads.** `list`/`summary`/`by-id`/`versions`/`export` for a non-owner session exclude status `deleted|rejected|expired` and past `expires_at` (the same `memoryActive` semantics as w58 `memory` read), evaluated in SQL **before** `list`'s `LIMIT 500` and **before** `exportBundle`'s `maxEntries`/`maxTotalVersions` caps. A rejected/deleted/expired row is 404 `authz/not-found` for a non-owner. `includeDeleted=1` cannot re-admit a revoked row for a session (exports always false). Proposed memory is still "active" and readable/exportable. Mutations do not pre-filter by status: the gate requires project write on the row's project and the service keeps its existing state-transition errors.

**Instance owner session.** Project-scoped rows still go through the same w58 project read/write predicate (the owner is **not** a wildcard across tenants/archived projects), but the owner session keeps the legacy management view inside its readable projects: all statuses for `list`/`by-id`/`versions`/`resolve`, and all NULL-project rows. Session exports still use the active predicate and exclude revoked rows (the w164 digest invariant). The **auth-unconfigured legacy runtime** (`authContext` absent) is unchanged and still global across every project/tenant for the single-owner local trust model.

**Denial vocabulary / precedence.** Missing, foreign, unreadable or revoked row/project → `404 authz/not-found` (no existence oracle); an action denied by w58 on a readable project → w58's own 403/404 (`authz/forbidden` / `authz/not-found`); missing projectId on create for a non-owner → `400 authz/invalid-request`; signed-out → 401; `memory/import` remains `403 authz/route-not-wired` for a non-owner.

**Exports and digest.** All session exports (explicit-project and unscoped) are restricted to the readable project ids in SQL, use the active predicate, drop `includeDeleted`, and recompute `sha256` over the service's canonical JSON of exactly the returned payload (`memoryExportCanonical`/`memoryExportDigest` mirror the service). The new tests validate every returned bundle with the service's own `importBundle(bundle, { dryRun: true })`. The unscoped session bundle is read-scoped (a project read share includes that project's readable entries); the explicit-project bundle keeps the stronger project `export` gate (a read share still cannot call it). Proposed entries are readable/active and therefore exported for the projects the caller can read.

**Body spoofing.** `POST /memory` for a session discards body `createdBy`/`actor`/`owner`/`ownerId`/`accountId`/`tenantId`/`approvedBy`/`approvedAt` and sets `createdBy` to the verified session actor (`'owner'` sentinel for the instance owner, else the verified `principal.userId`). So a non-owner explicit instruction stays `proposed` (never auto-approved) and is attributed to that user; the instance owner keeps the legacy approved-on-create behavior. `PATCH`/approve/reject/delete use the same server-derived actor for immutable versions (`changedBy`); `body.actor` never changes it. For id routes the gate reads the row's own `project_id`/`project_id`; for create it validates the body `projectId` with project write. A `PATCH` body `projectId` mismatch still returns the handler 404. Legacy runtime body actors/createdBy are preserved.

**Service options (additive).** `MemoryService.list`/`summary`/`exportBundle` accept `projectIds` (allow-list, `json_each` parameter), `includeUnscoped` (also admit `project_id IS NULL`), `activeOnly` (revoked/expired exclusion) — all evaluated in SQL before ordering/LIMIT/caps. `resolve`/`retrieve` accept `includeUnscoped` (default true; false → `project_id = ?` only). With no options the original SQL is byte-for-byte the legacy query.

## 2. Tests — `v64-memory-scope.test.js` (6 tests)

Harness: real auth-gated `createApp`, temp SQLite migrated through `0066_v64_template_ownership`, real loopback test IdP (`SHALL_TEST_ONLY_IDP=1` only while constructing the provider). Principals: **O** = instance owner (tenant T1, bootstrap org), **B** = `org_owner` of its own org in T1, **C** = `org_admin` in O's org (has export, not the instance owner), **D** = `org_owner` in another tenant T2.

| # | Test | Evidence |
|---|---|---|
| 1 | unscoped reads | Owner sees its org project + all 3 NULL-project rows (never B/D); B sees only its one readable project row (never NULL-project rows, including a NULL personal row with `created_by` B); C sees O's project active row but no NULL; D sees its tenant row. Explicit `?projectId=` read gating, by-id/versions 404s for foreign/NULL, summary totals are scoped per caller. 2005 newer owner-project rows inserted: B's `list` still returns its one row (predicate before `LIMIT 500`), summary stays 1, and unscoped export does not trip `maxEntries` (entries = B's active row; digest validates). |
| 2 | revoked rows | Owner project: active/rejected/deleted/expired; B project: same + proposed. B list with `includeDeleted=1` returns only active + proposed; `?status=rejected` returns none; by-id/versions for revoked → 404 authz; C is also non-owner → revoked hidden; B/C summaries exclude revoked; owner session keeps all 4 statuses in list/by-id/summary; owner + B export include active rows only. |
| 3 | mutations / shares / spoof | Non-owner create without projectId → 400 `authz/invalid-request`; create in owner project without share → 404 authz. B creates in own project with spoofed `createdBy/actor/owner/ownerId/accountId/tenantId` → 201, `createdBy` = B userId, `status` proposed, `approvedBy` null, DB `created_by` = B userId. B PATCH with body `actor:'owner'` → version `changedBy` = B userId; body `projectId` mismatch → 404 and content unchanged. B approve/reject/delete version actors = B userId. Owner create keeps `'owner'` sentinel/approved; owner may create NULL-project memory; owner cannot create in D's tenant project. Read share on owner project: list/by-id work, PATCH/POST/approve/reject/delete denied, explicit export still denied (export action), nothing changed. Read+write share: B creates in owner project (createdBy B, proposed), PATCHes, approves, rejects, deletes with `changedBy`/`approvedBy` = B userId; D cross-tenant create/patch/delete 404/403 authz. Revoke write share → next PATCH denied immediately. |
| 4 | resolve / retrieve / summary | B resolve on its project returns only the project's approved row (not NULL `global_engineering`, not owner/D); C resolve on owner project excludes owner NULL globals; owner resolve keeps the project approved + NULL global. B retrieve `q=deploy policy` (and `limit=1`) results/total/returned exclude NULL globals before ranking; C excludes NULL; owner keeps the global row and total 2. Cross-project/tenant resolve/retrieve → 404 authz; missing projectId keeps handler 400; project summary for C counts only project rows. |
| 5 | export | B unscoped (`includeDeleted=1`): only its project's active rows, no owner/D/NULL rows (including NULL personal with B's `created_by`), filters `projectId:null`, `includeDeleted:false`, digest validated via `importBundle(...,{dryRun:true})`. Scope filter and explicit `?projectId=secondProject` equal the same active set. B explicit export owner project → 404 authz (no export action). C unscoped/explicit owner project = ownerProject active rows only; no NULL. Owner unscoped = ownerProject active rows + active NULL rows (incl. legacy personal); never B/D or revoked rows; owner explicit project = project rows only. D only its row. Read share on owner project: B unscoped export unions the shared project's active rows; explicit owner-project export stays denied; revoke removes them immediately. |
| 6 | signed-out + legacy | Auth mode: all 15 memory shapes (list/summary/resolve/retrieve/export/missing-id/versions/POST/PATCH/approve/reject/delete/import) without a cookie → 401. Legacy unconfigured runtime: schema_migrations = 66 with 0066; POST `/memory` preserves body `createdBy` (`legacy-body`) and proposed; unscoped list returns every project + NULL rows; resolve/retrieve include NULL `global_engineering`; unscoped summary total counts all 4; unscoped export is the unfiltered service bundle (digest validates); PATCH keeps body `actor` (`legacy-editor`). |

Run: `node --test --test-concurrency=1 apps/local-runtime/test/v64-memory-scope.test.js` → **6 tests, 6 pass, 0 fail**.

## 3. Verification evidence (this worktree, base `c8e59b5`)

| Command | Result |
|---|---|
| `node --check apps/local-runtime/src/app.js` | pass |
| `node --check packages/shall-product/src/memory.js` | pass |
| `node --check apps/local-runtime/test/v64-memory-scope.test.js` | pass |
| `node --test --test-concurrency=1 apps/local-runtime/test/v64-memory-scope.test.js` | **6 tests, 6 pass, 0 fail** |
| `node --test --test-concurrency=1 apps/local-runtime/test/v5-memory-api.test.js apps/local-runtime/test/v5-memory-integration.test.js` | **2 tests, 2 pass, 0 fail** |
| `node --test --test-concurrency=1 apps/local-runtime/test/v64-isolation-last.test.js apps/local-runtime/test/v64-isolation-families.test.js apps/local-runtime/test/v64-owner-breadth.test.js apps/local-runtime/test/v64-isolation-remain.test.js apps/local-runtime/test/v64-owner-columns.test.js apps/local-runtime/test/v64-simname-isolation.test.js apps/local-runtime/test/v64-template-owner.test.js` | **49 tests, 48 pass, 0 fail, 1 skipped** (pre-existing opt-in live test) |
| `node --test --test-concurrency=1 packages/shall-product/test/memory.test.js packages/shall-product/test/principalAuthorization.test.js` | **22 tests, 22 pass, 0 fail** |
| `node --test --test-concurrency=1 test/*.test.js` in `apps/local-runtime` | **1012 tests, 987 pass, 0 fail, 25 skipped**, exit 0 (~204 s; log `/tmp/w185-local-runtime.log`) |
| `npm test` (root, all 26 workspace suites, final run) | **1965 tests, 1938 pass, 0 fail, 27 skipped**, exit 0 (log `/tmp/w185-root.log`); the local-runtime suite inside it was **1012 / 987 pass / 0 fail / 25 skipped** |
| `git diff --check` | clean |

Skips are the pre-existing opt-in live browser/GUI/packaged tests (no relevant env var set). No transient failures. Evidence level: **BUILT + FIXTURE_TESTED** on loopback IdP + temp SQLite 0066 only. The full local-runtime run rewrites `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored and is not in the commit.

## 4. Remaining owner-only / limits

1. **`POST /api/v1/memory/import` stays instance-owner-only.** It was not opened by this task; a non-owner gets `403 authz/route-not-wired`. Import still writes `memory_entries` WITHOUT going through the new gate (only the owner session reaches it). No import test was added beyond the signed-out 401 assertion.
2. **No new w58 resource type/action/migration.** Authorization uses existing w58 project `read`/`write`/`export` actions; direct `resourceType:'memory'` share grants are not consulted by these routes (the task's path is `project_id → projects`; direct memory shares were not opened). Rows with `project_id IS NULL` are deliberately restricted to the instance owner even when their `scope` would be readable under `principalAuthorization`'s memory rules (`workspace`/`organization`/`conversation`/`repository`/creator-only scopes) — fail-closed per the assignment.
3. **Non-owner status visibility is narrower than raw service list:** w58-active only (no rejected/expired/deleted via `includeDeleted=1`). Mutations still let project writers address the row (state-transition errors come from the service). `includeDeleted` is ignored on every session export.
4. **Unscoped session export is read-gated, explicit-project export is `export`-gated.** A project read share can download the unscoped readable bundle but cannot call `?projectId=` export (w164 behavior preserved). `memoryExportForRequest` filters in SQL before export caps and always re-signs the digest.
5. **Instance owner session is w58-project-scoped (not a global wildcard) but keeps legacy status and NULL-project visibility;** the auth-unconfigured legacy runtime remains global across tenants as before. No owner-only route outside memory was reopened.
6. **Untouched default-deny families remain** (per v64-isolation-last): `/cost`, `/cloud/inventory`, model-evolution promote/rollback, `/plugins`, `/updates/*`, `/missions/*`, `/reality/*`, template mutators, permission grant mutators, etc. Not in this slice.
7. **Not done:** no `v3-client`/Memory UI change (existing `GET /memory`, `GET /memory/summary`, `POST /memory` and export calls now work for non-owners via this gate; the UI was not browser-tested), no live Google login, no browser E2E, no packaged run. Evidence is loopback IdP + temp SQLite 0066 HTTP tests only.

## 5. Integration notes for the Lead

1. Gate block: `authGateAuthorizeRequest` — the replaced w164 memory-export block (now covers list/summary/resolve/retrieve/export, POST create, `/:id` read/PATCH, `/:id/versions`, `/:id/{approve,reject,delete}`); `memory/import` intentionally falls through to the instance-owner default.
2. Helpers just above `memoryExportForRequest`: `memorySessionScope`, `memoryRowIsRevoked`, `memoryListForRequest`, `memorySummaryForRequest`, `memoryActorForRequest`, `memoryCreateInputForRequest`; `memoryExportForRequest` now uses `memorySessionScope`, `activeOnly:true`, forces `includeDeleted:false`, recomputes `sha256`.
3. `memory.js`: `applyVisibility` (internal) + optional `projectIds/includeUnscoped/activeOnly` on `list`/`summary`/`exportBundle`; optional `includeUnscoped` on `resolve`/`retrieve`. Defaults preserve every existing call. Keep `memoryExportCanonical`/`memoryExportDigest` in sync with the service's canonical/digest logic (tests validate via `importBundle` dryRun).
4. Old expectations updated only where the previously owner-only unscoped export is now a scoped session read (`v64-isolation-last.test.js` test 6, `v64-isolation-families.test.js` test 10).
5. No merge/rebase/push; branch only. The Lead is integrator.
