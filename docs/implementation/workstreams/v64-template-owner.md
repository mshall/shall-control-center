# V6.4 A05 template ownership — custom startup templates scoped by verified account + same-tenant admin (w181)

**Worker:** w181-template-owner · **Branch:** `swarm/v64-template-owner` · **Worktree:** `.worktrees/worker-181-template-owner`
**Base:** `468facc8a15fd75448d2f9593fbf0f9629c69fca` · **Date:** 2026-12-22 (Asia/Dubai)
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-template-owner`
**Status:** BUILT + FIXTURE_TESTED on the swarm branch (real auth-gated `createApp` + real temp SQLite migrations through 0066 + loopback test IdP only). **Not merged, not pushed; no real Google sign-in or browser E2E claimed.**

## 0. Scope files

- `packages/shall-store/migrations/0066_v64_template_ownership.sql` — **new** additive ownership migration for `startup_templates`.
- `packages/shall-product/src/templates.js` — optional verified `accountId`/`tenantId` on template creates; version ownership inheritance; family-scoped latest-version list.
- `apps/local-runtime/src/app.js` — template ownership policy helpers, auth-gate branch, registry list filter, session-derived mutation input / actor.
- `apps/local-runtime/test/v64-template-owner.test.js` — **new**, 4 loopback-IdP / temp-SQLite-0066 tests (six principals, two tenants).
- `apps/local-runtime/test/v64-actor-template.test.js` — test 4 updated to the 0066 model (legacy free-text row still ignored; session create now stamps the verified account/tenant).
- `apps/local-runtime/test/v64-isolation-remain.test.js` — template block in test 7 updated to creator + same-tenant admin scope (D cross-tenant 404, B create 201 with verified account).
- Minimal migration-count/head expectation updates (65 → 66 / head `0066_v64_template_ownership` / `0065` still recorded) in existing tests that run migrations:
  `apps/local-runtime/test/{app,v5-health-api,v64-backup-recovery,v64-capture-live-e2e,v64-exec-env,v64-exec-isolation,v64-execute-share,v64-isolation-last,v64-owner-columns,v64-my-shares,v64-myshares-live-e2e,v64-owner-migration-live-e2e,v64-security-matrix,v64-shares-api,v64-shares-live-e2e,v64-shares-shared-write,v64-simname-isolation,v64-spec-approval,v65-concurrency-stress}.test.js`,
  `packages/shall-backup/test/backup.test.js`, `packages/shall-knowledge/test/governance.test.js`,
  `packages/shall-product/test/{accountMigration,resourceShares,health}.test.js`, `packages/shall-store/test/store.test.js`.
- `docs/implementation/workstreams/v64-template-owner.md` — this handoff.

No `v3-client`, style, other production file, package index, lockfile or other doc was edited. The worktree had no `node_modules`; `npm ci --ignore-scripts --no-audit --no-fund` was run **inside the worktree** (`node_modules/` is git-ignored and not in the diff). `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was rewritten by the full local-runtime suite and restored (`git checkout --`); not in the diff.

## 1. Migration 0066 (additive only)

`startup_templates` gains nullable `account_id` (the verified creator's `shall_accounts.id`) and `tenant_id` (that principal's tenant), plus `idx_startup_templates_account(account_id, name)` and `idx_startup_templates_tenant(tenant_id, name)`.

- **Legacy custom rows keep NULL ownership**; NULL is a fail-closed *instance-owner-only* marker, never "public". `created_by` stays legacy free-text provenance and is never consulted for authorization.
- **Built-in rows keep `builtin = 1` and NULL ownership** (shared static guidance for every signed-in session).
- Two triggers enforce integrity: `startup_templates_ownership_pair_insert` rejects a half-attributed INSERT (account/tenant must be both present or both NULL); `startup_templates_ownership_immutable_update` rejects any later ownership change (no UPDATE can attribute a legacy row or move a template between accounts/tenants). Non-ownership columns stay updatable.
- No existing row is rewritten/deleted; no backfill. Verified head count becomes **66** migrations.

## 2. Policy (auth-configured mode, live session only)

Helpers in `app.js`: `templateRowOwnership`, `templateHasVerifiedOwnership`, `templateTenantAdmin`, `templateVisibleToSession`, `templateManageableBySession`, `templateMutationInput`.

| Surface | Policy |
|---|---|
| Built-in (`builtin = 1`) list / get / preview / export / scaffold / scaffold-export | Shared static guidance for **every signed-in session**, unchanged. |
| Built-in mutations (`versions`, `duplicate`, `instantiate`) | **Instance-owner session only** (unchanged; non-owner → `403 authz/forbidden`). |
| Verified custom row (account_id + tenant_id present) | Read/manage when the session is the **creator account** OR an active **org_owner / org_admin** of an organization in the **same tenant** (fresh DB check over the same normalized `shall_account_memberships` + `shall_account_membership_roles` tables w58 uses). |
| Same-tenant session that is neither creator nor org_owner/org_admin | `403 authz/forbidden` (same-tenant role denial, w58 vocabulary). |
| Cross-tenant session (any template read/get/preview/export/scaffold or version/duplicate/instantiate) | `404 authz/not-found` (no existence oracle; the instance owner is **not** a cross-tenant wildcard). |
| Legacy NULL-ownership custom row | **Instance-owner session only** (legacy unconfigured runtime keeps its global legacy path). Every other session, including same-tenant org_owner/org_admin, sees `404 authz/not-found` and it is absent from list. |
| Explicit project/workspace read or write shares | **Never consulted.** Shares cannot grant custom-template read or manage; tested with live read + read/write project shares. |
| `GET /api/v1/templates` | Any signed-in session; the handler filters the catalogue with the same predicate (built-ins always included). `list()` now computes the latest version **per `(name, builtin, account_id, tenant_id)` family** (NULL-safe `IS`), so another account's same-name custom template — or a custom template named like a built-in — cannot hide a family the caller can see. |
| `POST /api/v1/templates`, `POST /api/v1/templates/import` | Any live session may create/import a template it owns. Ownership is `ctx.principal.accountId` / `ctx.principal.tenantId`; `createdBy` is the session actor (instance owner keeps `'owner'`); body `createdBy`/`actor`/`accountId`/`tenantId`/`owner`/`ownerId`/`tenant` spoof is ignored. Ownership ids are stripped even on the legacy path. |
| `POST /:id/versions` | Manage check on the source. The new row **inherits the source row's account_id/tenant_id** (a version stays in the same template family and can never widen a legacy NULL row into tenant visibility); `created_by` = verified session actor (owner sentinel kept). |
| `POST /:id/duplicate` | Manage check on the source. New name/family row is stamped with the **acting** verified account/tenant; `created_by` = session actor. |
| `POST /:id/instantiate` | Manage check on the template + w58 **workspace write** on the explicit target workspace (body/query). The existing `explicitProjectWorkspaceInput` + workspace-lifecycle rule (now with `ownerIdForRequest(c)`) still applies; `actor` = verified session actor (body `actor` ignored); the created specification's `created_by` is the verified user id. `active_project` navigation state is still set (existing project-creation behaviour; not an authorization input). |

**Unconfigured legacy runtime:** service paths, `'owner'` sentinel, body `createdBy` on template creates, and global legacy lists are unchanged; the only tightening is that caller-supplied `accountId`/`tenantId` are never passed through to the new columns (they stay NULL). Legacy NULL rows remain visible there.

**Service API (backward compatible):** `TemplateService.create`, `duplicate`, `importTemplate` accept optional `accountId` + `tenantId` (must be both present or both null; package-level defaults keep NULL). `createVersion` reads the source row's ownership from the DB (no new parameters). No existing method defaults change.

### Why this is the safe minimal policy

- There is no w58 template resource type and no shareable template type; adding one would widen the share/authorization matrix and need a migration/contract across services. Ownership-by-column + tenant-role check keeps all existing w58 roles, shares and gates untouched.
- Only creator-account and the two tenant administrative roles gain access; an ordinary same-tenant member (engineer) gets nothing for another account's template.
- Tenant admins are checked from fresh normalized membership rows (not a request-supplied role), matching the `AUTHZ_ROLE_ACTIONS` org_owner/org_admin roles. `org_admin` is the existing administrative role (not `cost`); lower roles never pass.
- The version-inheritance rule prevents laundering a legacy owner-only row into tenant-wide visibility through an edit.

## 3. Tests — `v64-template-owner.test.js` (4 tests)

Harness: real auth-gated `createApp`, temp SQLite migrated through `0066_v64_template_ownership`, real loopback test IdP (`SHALL_TEST_ONLY_IDP=1` only while constructing the provider). Principals: **O** = instance owner (T1, org_owner of bootstrap org); **B** = org_owner of its own org in T1; **C** = org_admin in O's org (T1); **D** = org_owner in tenant T2; **E** = engineer in O's org (T1, ordinary creator); **F** = engineer in O's org (T1, same-tenant non-admin non-creator).

| # | Test | Evidence |
|---|---|---|
| 1 | migration 0066 | upgrade from 0065 returns `[0066]`; count 66; rows preserved; columns/indexes/triggers present; legacy + builtin rows keep NULL ownership; half account/tenant INSERTs rejected; ownership UPDATEs rejected (legacy and attributed); non-ownership UPDATE still allowed; repeat migrate is a no-op; `foreign_key_check` clean. |
| 2 | read/manage scope, builtins, legacy, shares, same-name families | 66 migrations applied; builtin list/get/preview/export/scaffold OK for all six sessions; builtin versions/duplicate/instantiate denied for E (`403 authz/forbidden`) with no rows written; legacy NULL row (created_by = E's userId) hidden from E/F/B/C/D as `404 authz/not-found` and unlisted, O still 200 + listed; E creates template with body spoof → `createdBy=E userId`, row account=E account/tenant=T1; O session create keeps `'owner'` sentinel + O account/T1; list matrix E own only + builtins, F/B/C/O see tenant rows (admins), D sees builtins only; E creates T2 template → T1 sessions incl. O get 404/list-excluded; preview/export/scaffold/get matrix same as read; E/F non-creator same-tenant denied, cross-tenant 404; denied versions/duplicate write nothing; live read and read/write project shares exist (context 200) yet neither opens O's custom template (403 on all reads + versions); E's and F's same-name custom families stay independent in lists (admin sees both); a custom row named like a builtin does not hide the builtin from other tenants while both remain visible to the owner. |
| 3 | versions / duplicate / import / instantiate | B creates v2 of E's template with body actor/ownership spoof → `createdBy=B userId`, row ownership inherited from E (account E/T1), E still sees v2, F 403, D 404; list shows only latest version; E duplicates → new row stamped E account/tenant, body spoof ignored; F imports E's export → row stamped F account/tenant and E cannot read it; E cannot version a legacy row (404), O's version of it inherits NULL ownership (stays owner-only; body ownership ignored); B instantiates own template in B's workspace → 201, project template_id/version set, specification `createdBy`=B userId, project count +1, ownership unchanged; D 404, F 403, C denied workspace write; denied instantiations create no project. |
| 4 | legacy unconfigured | count 66/head 0066; list is global (builtins + custom); create keeps body `createdBy` (legacy behaviour) but writes NULL ownership despite body accountId/tenantId; import/duplicate/version inherit/keep body actor in `created_by` and NULL ownership; instantiate still creates the project/spec in the bootstrap workspace. |

Run: `node --test --test-concurrency=1 test/v64-template-owner.test.js` → **4 tests, 4 pass, 0 fail**.

## 4. Verification evidence (this worktree, base `468facc`)

| Command | Result |
|---|---|
| `node --check apps/local-runtime/src/app.js` + `node --check packages/shall-product/src/templates.js` | pass |
| `node --test --test-concurrency=1 test/v64-template-owner.test.js` (in `apps/local-runtime`) | **4 tests, 4 pass, 0 fail** |
| `node --test --test-concurrency=1 test/v64-template-owner.test.js test/v64-actor-template.test.js test/v64-isolation-remain.test.js test/v64-isolation-last.test.js test/v64-spec-approval.test.js test/v64-owner-columns.test.js test/v5-templates-api.test.js test/v5-health-api.test.js test/v64-backup-recovery.test.js test/app.test.js` (in `apps/local-runtime`) | **55 tests, 55 pass, 0 fail** (backup/recovery: 41 checks, verdict=verified) |
| affected package tests (`shall-store/store`, `shall-product/{accountMigration,resourceShares,health}`, `shall-backup/backup`, `shall-knowledge/governance`) | **61 tests, 61 pass, 0 fail** |
| `node --test --test-concurrency=1 packages/shall-product/test/templates.test.js` | **5 tests, 5 pass, 0 fail** |
| `cd apps/local-runtime && node --test --test-concurrency=1 test/*.test.js` | **1006 tests, 981 pass, 0 fail, 25 skipped**, exit 0 (~231 s; log `/tmp/w181-local-runtime.log`) |
| `npm test` (root, all 26 workspace suites) | **1959 tests, 1932 pass, 0 fail, 27 skipped**, exit 0 (log `/tmp/w181-root.log`) |
| `git diff --check` | clean |

Skips are the pre-existing opt-in live browser/GUI/packaged tests (no relevant env var set). Evidence level: **BUILT + FIXTURE_TESTED** on loopback IdP + temp SQLite 0066 only.

## 5. Limits / notes for the Lead

1. **Tenant-wide admin scope, not per-organization.** `startup_templates` records only `tenant_id` (no organization_id), so any active `org_owner` or `org_admin` membership in any organization of that tenant can read/manage every account-owned custom template in the tenant. This is the "same-tenant org_owner/org_admin" policy the assignment asked for; narrowing to one organization would need an extra `organization_id` column and is not in this slice. Templates never store secrets/credentials (they are template config only).
2. **Legacy rows are never backfilled** (ownership is immutable). Pre-0066 custom rows remain instance-owner-only; a legacy row is invisible (404, not in list) to other sessions even when its legacy `created_by` text equals their user id.
3. **Version of a legacy/builtin source stays NULL-owned.** `POST /:id/versions` on a pre-0066 custom row or a built-in yields a `builtin=0` row with NULL ownership (instance-owner-only) — deliberate fail-closed inheritance. `duplicate` / `import` / new create by a session produce account-owned rows instead.
4. **`instantiate` also needs the existing workspace rule.** Besides the template manage check and w58 workspace write, the handler's `writableOwnerWorkspace(workspaceId, ownerIdForRequest(c))` uses the same legacy workspace lifecycle service as `POST /projects` (active workspace, legacy `users.role='org_owner'` + `org_members` owner membership). Therefore an ordinary engineer creator or an org_admin with a template can manage it but can still be denied at instantiate by that pre-existing workspace rule (they may not legacily own a workspace). No new project-creation path beyond `POST /projects` was introduced.
5. **`active_project` is global navigation state** and is still set after a successful instantiate (same as project creation); it is never an authorization input.
6. **`created_by` remains legacy provenance text.** It is set to the verified actor for new rows/versions (owner sentinel for the instance owner session) but authorization uses only `account_id`/`tenant_id`/`builtin`. Pre-existing `created_by` values may be arbitrary and are ignored.
7. **No UI changes** (`v3-client.js`/styles untouched): response view shapes are unchanged (no new fields added to template JSON). No CSRF/rate-limit changes. No browser/real-IdP E2E; only loopback IdP + temp SQLite 0066. No migration-count hard-coding remains in production code.
8. **Docs left untouched (historical migration counts still say 65/head 0065):**
   `v64-actor-template.md`, `v64-capture-e2e.md`, `v64-capture-polish.md`, `v64-exec-env.md`, `v64-final-dmg5.md`–`v64-final-dmg11.md` (10,11 and 5–9), `v64-isolation-last.md`, `v64-owner-breadth.md`, `v64-owner-columns.md`, `v64-provider-ui-live-e2e.md`, `v64-restart-recovery.md`, `v64-security-matrix.md`, `v64-simname-isolation.md`, `v64-spec-approval.md`, `v65-concurrency-stress.md`, `v65-optin-r65.md`, `v65-optin-r68.md`, `v65-optin-r69.md`, `v65-optin-r71.md`, `v65-optin-r79.md` (25 files under `docs/implementation/workstreams/`, plus `reports/evidence/*` historical JSON). Per the assigned scope only this handoff doc was written.
9. **Unchanged owner-only families remain** as listed in `v64-isolation-last.md` (cost/cloud, plugin registry, updates, model promote/rollback, etc.). This slice opens only startup-template custom ownership; built-in template mutation stays owner-only.
10. **Version numbers remain global per name.** `startup_templates` still has the pre-existing `UNIQUE(name, version)` constraint and `#latestVersion(name)` stays global, so a same-name template from another owner takes the next global version number (e.g. a first custom template named like a builtin is v2). That is numbering only: list latest-version selection is family-scoped and authorization is per row, so there is no cross-account shadowing or content exposure. Renaming/rescoping the uniqueness constraint would need a table rebuild and is out of this additive slice.
