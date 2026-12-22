# V6.4 A05 actor-template — service attribution + own-scoped outcome-economics reads (w169)

**Worker:** w169-actor-template · **Branch:** `swarm/v64-actor-template` · **Worktree:** `.worktrees/worker-169-actor-template`
**Base:** `69ed76f` (`69ed76f05b453ede44e463d8da16268c2783d12a`) · **Date:** 2026-12-22 (Asia/Dubai)
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-actor-template`
**Status:** BUILT + FIXTURE_TESTED on the swarm branch (real auth-gated `createApp` + real temp SQLite migrations through 0065 + loopback test IdP only). **Not merged, not pushed; no real Google sign-in or browser E2E claimed.**

## 0. Scope files

- `apps/local-runtime/src/app.js` — pass the verified session actor into the service attribution points; own-attributed unscoped outcome-economics lists; gate rule for unscoped usage.
- `packages/shall-product/src/commercialReadiness.js` — `createEdition` accepts an optional `actor`.
- `packages/shall-product/src/designStudio.js` — `createSystem` / `addAnnotation` accept an optional `createdBy`.
- `packages/shall-product/src/outcomeEconomics.js` — `recordOutcome` / `recordUsage` accept an optional `createdBy`; `listOutcomes` / `listUsage` accept an optional exact `createdBy` predicate.
- `apps/local-runtime/test/v64-actor-template.test.js` — **new**, 5 loopback-IdP / temp-SQLite-0065 tests.
- `apps/local-runtime/test/v64-isolation-families.test.js`, `apps/local-runtime/test/v64-isolation-remain.test.js` — minimal expectation updates forced by the unscoped outcome-economics lists no longer being owner-only (see §3).
- `docs/implementation/workstreams/v64-actor-template.md` — this handoff.

No `v3-client`, style, migration/schema, package index, lockfile or other production file was edited. No migration was added. The worktree had no `node_modules` (Node resolved `@shall/*` from the main checkout), so `npm ci --ignore-scripts --no-audit --no-fund` was run **inside the worktree**; `node_modules/` is git-ignored and not in the diff. `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was rewritten by the full local-runtime suite and restored (`git checkout --`) — not in the diff.

## 1. Fixed matrix (auth-configured mode; legacy unconfigured below)

"Session actor" = `sessionActorForRequest(c)` = the literal `'owner'` sentinel for the instance-owner session, otherwise the verified `principal.userId`. A request-body `actor`/`createdBy` is never used on these routes.

| Surface | Before | After |
|---|---|---|
| `POST /api/v1/commercial/editions` → `createEdition` | `commercial_editions.created_by` and the `edition_created` event `actor` were hard-coded `'owner'` in the service; only 0065 `account_id`/`tenant_id`/`organization_id`/`project_id` were session-stamped | Route passes the session actor; `created_by` in the response/row and the event `actor` are the verified user id (owner session keeps `'owner'`). Body `actor`/`createdBy` spoof ignored. 0065 stamping unchanged. |
| `POST /api/v1/design/systems` → `createSystem` | omitted `created_by` → column default `'owner'` | Route passes `createdBy = session actor`; response `createdBy` and `design_systems.created_by` are the verified user id (owner keeps `'owner'`). Body `createdBy` ignored. |
| `POST /api/v1/design/systems/:id/annotations` → `addAnnotation` | INSERT hard-coded `created_by = 'owner'` | Route passes `createdBy = session actor`; `design_annotations.created_by` and the returned annotation `createdBy` are the verified user id (owner keeps `'owner'`). Body `createdBy` ignored. |
| `POST /api/v1/outcome-economics/outcomes` → `recordOutcome` | omitted `created_by` → column default `'owner'` | Route passes `createdBy = session actor`; response `createdBy` and `outcome_events.created_by` are the verified user id (owner keeps `'owner'`). Body `createdBy` ignored. |
| `POST /api/v1/outcome-economics/usage` → `recordUsage` | omitted `created_by` → column default `'owner'` | Same: verified session user (owner `'owner'`), body ignored. `captureUsageBatch` is untouched and keeps the `'capture'` provenance sentinel (used by `decodeUsageEvidence` to classify captured vs manual rows). |
| `GET /api/v1/outcome-economics/outcomes` (no `projectId`) | any non-owner → `403 authz/route-not-wired`; the owner session got the global list | Any signed-in session; SQL `created_by = session actor` **before `ORDER BY … LIMIT 1000`**. Owner session sees only its own `'owner'` rows (not B/D rows, not `'capture'` rows). Direct `GET /outcomes?projectId=` is unchanged: project **read** gate, rows not filtered by `created_by`. |
| `GET /api/v1/outcome-economics/usage` (no `projectId`) | any non-owner → `403 authz/route-not-wired`; the owner session got the global list | Session needs the tenant-wide w58 **`cost`** authority (`authzTenantCostAllowed`: an org_owner of an organization in its own tenant) → otherwise `403 authz/forbidden`; then SQL `created_by = session actor` before LIMIT 1000. Owner session is not a wildcard. Direct `GET /usage?projectId=` is unchanged: project **cost** gate, no `created_by` filter. |
| `GET /templates` + `GET /templates/:id…` custom rows | builtin shared; custom owner-only | **Unchanged.** No safe mapping was implemented: `startup_templates.created_by` is legacy free text, historically body-supplied and never an account FK. New test proves that a custom template whose `created_by` text equals B's verified user id is still invisible/403 to B. |
| Commercial tenant-wide reads (`GET /commercial/editions|plan|overview|check`) | tenant + `cost` gate | **Unchanged after review** — see §4.2; the schema has no org/account column on editions/plan/overrides. `GET /commercial/events` already uses the 0065 account/org/project predicate. |
| Outcome economics `GET /analytics|joins` | explicit `projectId` + project `cost` | Unchanged. Capture route unchanged (project `cost`, `created_by='capture'`). |

Denial vocabulary is unchanged: explicit foreign/cross-tenant project → existing `403/404 authz/*`; same-tenant role without cost → `403 authz/forbidden`; signed-out → `401`; routes still on the owner fallthrough (`/cost`, plugin registry, custom template mutations, proof-bound grants, etc.) → `403 authz/route-not-wired`.

### Legacy / unconfigured path (no `authContext`)

The handlers now explicitly pass `createdBy: sessionActorForRequest(c) ?? 'owner'` / `actor: sessionActorForRequest(c) ?? 'owner'`, so the legacy unconfigured path keeps exactly the old `'owner'` sentinel and **still ignores** body `createdBy`/`actor` on these routes. `listOutcomes`/`listUsage` receive `createdBy: null` when there is no `authContext` (or when an explicit `projectId` is present), so the legacy unscoped lists remain global (including `'capture'` rows). Service defaults (`actor='owner'`, `createdBy='owner'`, `createdBy=null`) keep package-level/legacy callers byte-compatible.

## 2. Service API changes (backward compatible)

- `CommercialReadinessService.createEdition({ … , actor = 'owner' })` — trims via `actorText(actor)` and uses it for `commercial_editions.created_by` and the `edition_created` event `actor`. Default `'owner'`.
- `DesignStudioService.createSystem({ … , createdBy = 'owner' })` and `addAnnotation(systemId, { … , createdBy = 'owner' })` — validate with `text(..., 160)` and write the `created_by` column explicitly. Default `'owner'`.
- `OutcomeEconomicsService.recordOutcome({ … , createdBy = 'owner' })` / `recordUsage({ … , createdBy = 'owner' })` — write `created_by` explicitly (previously relied on the SQL column default). `captureUsageBatch` unchanged (`'capture'`).
- `OutcomeEconomicsService.listOutcomes({ …, createdBy = null })` / `listUsage({ …, createdBy = null })` — optional exact `AND created_by = ?` predicate added in SQL before `ORDER BY … LIMIT 1000`. When an explicit `projectId` is given the route passes `createdBy: null` (project authorization remains the boundary).

## 3. Tests — `v64-actor-template.test.js` (5 tests)

Harness: real auth-gated `createApp`, temp SQLite migrated through `0065_v64_ownership_columns`, real loopback test IdP (`SHALL_TEST_ONLY_IDP=1` only while constructing the provider). Principals: **O** = instance owner (tenant T1); **B** = `org_owner` of its own org in T1 (has `cost`); **C** = `org_admin` in O's org (no cost); **D** = `org_owner` in tenant T2.

| # | Test | Evidence |
|---|---|---|
| 1 | commercial `createEdition` actor | owner edition → `createdBy/created_by/event.actor='owner'`, `account_id=O`; B edition with body `actor`/`createdBy` spoof → response `createdBy=B userId`, row `created_by=B userId`, event `actor=B userId`, `tenant_id=T1`, `account_id=B`; D → own T2 + D userId; C (org_admin) 403 `authz/forbidden`, no row. |
| 2 | design studio attribution | B creates system with body `createdBy` spoof → response/row = B userId; B annotation → annotation `createdBy`/row = B userId; owner system + annotation keep `'owner'` even with spoofed body; D annotating B's system → 403/404 authz and no annotation row written. |
| 3 | outcome economics attribution + unscoped lists | B outcome/usage created with spoofed `createdBy` → B userId (response + row); owner → `'owner'`; D → D userId; capture row keeps `'capture'`. Seeded **1010 newer** owner outcome/usage rows prove the own-attribution predicate runs **inside SQL before LIMIT 1000** (B's older row still returned). B unscoped outcomes = own row only; C outcomes 200 empty (non-cost data); D = own D row. Unscoped usage: C 403 `authz/forbidden`, B = own manual row only (no capture, no owner rows), D = own row. Owner unscoped outcomes/usage = 1000 rows, all `createdBy='owner'`, never B/D/capture. Explicit project share: B with read share on O's project gets 1000 project rows including owner-attributed and seeded `created_by` rows (no `created_by` filter for explicit projectId). Signed-out → 401. |
| 4 | template free-text is not an ownership map | Owner creates custom template with `createdBy` = B's verified userId → B list shows builtin only, B GET custom → 403 `authz/route-not-wired`, owner GET 200; B create (body `createdBy: 'owner'`) still 403 `authz/route-not-wired`. |
| 5 | legacy unconfigured | no auth env: commercial edition/event, design system + annotation, outcome/usage all keep `'owner'` and ignore body spoof; capture keeps `'capture'`; legacy unscoped outcomes/usage lists stay global and include the capture row. |

Run: `node --test --test-concurrency=1 test/v64-actor-template.test.js` → **5 tests, 5 pass, 0 fail**.

Existing test expectation edits (minimal; only where the old assertion encoded owner-only for the now own-scoped unscoped lists):

- `v64-isolation-families.test.js` (test 7): `/api/v1/cost` stays `403 authz/route-not-wired`; the old `/outcome-economics/usage` entry in the owner-only loop is replaced by assertions that unscoped `outcomes` and `usage` return `200` with `[]` for B (own-attributed, no rows seeded).
- `v64-isolation-remain.test.js` (test 7): unscoped `usage` assertion changes from `403 route-not-wired` to `200` + empty `usage`; (test 8): the `deniedPaths=['/outcome-economics/usage']` 403 loop is replaced by own-scoped `200 []` assertions for `usage` and `outcomes`, comment updated. Signed-out 401 list unchanged.

## 4. Review of remaining tenant-wide / ownership-less reads (honest limits)

1. **`startup_templates.created_by` remains untrusted free text → custom templates stay owner-only.** It was historically body-supplied (`'owner'` / `'builtin'` / arbitrary text), has no account FK, and cannot be validated as an ownership predicate. A new test pins that even `created_by = <B verified userId>` does not grant B visibility. Built-in rows stay shared; custom template reads/exports and all template mutations stay on the owner fallthrough. A real per-account template owner needs a schema follow-up.
2. **Commercial bookkeeping stays tenant-wide + `cost`.** `commercial_editions`, `tenant_plans`, `feature_overrides` carry `tenant_id` only (no org/account/creator column). Any `org_owner` (the w58 `cost` role) of an organization in the caller's own tenant can read/manage the tenant entitlement book; narrowing by `created_by` would break a tenant plan/override created by another admin. `GET /commercial/events` is already narrowed to the account / readable organization / readable project predicate (0065). No further schema-compatible narrowing was identified.
3. **`created_by='capture'` rows are provenance, not an actor.** They were written by whatever session (possibly another account/tenant) called `captureUsageBatch`. Session unscoped lists match only `created_by = <session actor>`, so capture rows are visible only through an explicit projectId (project `cost` gate) and through the legacy unconfigured list — never through a session's unscoped owner list.
4. **Pre-existing auth-mode outcome rows** created before this change carry `'owner'` (manual) or `'capture'`. There is no backfill; non-owner sessions cannot own them. Unscoped lists for non-owners are therefore empty until they create new rows (now correctly attributed).
5. **Unscoped outcomes (non-cost) are now readable by any signed-in session (own rows only). Unscoped usage needs tenant `cost` authority (own rows only).** `analytics`/`joins` still require an explicit `projectId` + project `cost`. Shares never grant `cost`.
6. **Unchanged owner-only families:** `/api/v1/cost` + `/cloud/inventory` (instance-wide AWS account and providers without per-tenant ownership), plugin registry/config/update/rollback, `/updates/*`, model-evolution promote/rollback (`model_champions` global singleton PK), grants mutations, `/memory/*` unscoped routes (they have `project_id` and could in principle be union-scoped over readable projects like `progress`, but that needs per-service limit/filter work and is outside this minimal actor fix), `/missions/*`, `/reality/*`, `/autopilot/*`, `/compute/*`, `/variants/*`, `/synthetic/*`, `/repairs/*`, custom `/templates` rows. No new w58 resource type/action or migration was added.
7. **No schema change, no UI (`v3-client.js`), no CSRF/rate-limit change, no browser/real-IdP E2E.** Only loopback test IdP + temp SQLite 0065 claimed. Legacy unconfigured behaviour (and package-level service defaults) unchanged apart from the explicit `'owner'` value passed from the legacy route path.
8. `CommercialReadinessService.createEdition`'s `actor` is validated by `actorText` to ≤160 chars — a `principal.userId` longer than that would throw (current user ids are short `u_…` values).

## 5. Verification evidence (this worktree, base `69ed76f`)

| Command | Result |
|---|---|
| `node --check apps/local-runtime/src/app.js` + the three changed `packages/shall-product/src/*.js` + new test | pass |
| `node --test --test-concurrency=1 test/v64-actor-template.test.js` (in `apps/local-runtime`) | **5 tests, 5 pass, 0 fail** (~0.8 s) |
| `node --test --test-concurrency=1 test/v64-actor-template.test.js test/v64-isolation-last.test.js test/v64-isolation-families.test.js test/v64-isolation-remain.test.js test/v64-owner-columns.test.js test/v64-owner-breadth.test.js test/v64-auth-route-gate.test.js test/v64-simname-isolation.test.js` | **54 tests, 53 pass, 0 fail, 1 skipped** (pre-existing opt-in live test) |
| `cd apps/local-runtime && node --test --test-concurrency=1 test/*.test.js` | **972 tests, 949 pass, 0 fail, 23 skipped**, exit 0 (~208 s; log `/tmp/w169-local-runtime.log`) |
| `npm test` (root, all workspaces) | **1925 tests, 1900 pass, 0 fail, 25 skipped**, exit 0 (log `/tmp/w169-root.log`) |
| `git diff --check` | clean |

Skips are the pre-existing opt-in live browser/GUI/packaged tests (no relevant env var set). This branch adds the 5 new tests to the base (972 total in local-runtime, 1925 across the root workspaces). Evidence level: **BUILT + FIXTURE_TESTED**.

## 6. Integration notes for the Lead

1. Core edits are in `app.js` handler/route lines for commercial editions, design systems/annotations, outcome-economics POST/GET; the gate change is only the unscoped outcome-economics read branch (~line 2614).
2. Service changes are additive optional parameters only: `createEdition(actor)`, `createSystem(createdBy)`, `addAnnotation(createdBy)`, `recordOutcome(createdBy)`, `recordUsage(createdBy)`, `listOutcomes(createdBy)`, `listUsage(createdBy)`. Update `app.js` if `sessionActorForRequest` semantics ever change (the outcome unscoped list passes its value as `createdBy`).
3. `listOutcomes`/`listUsage` keep the existing `LIMIT 1000` + sort; the `createdBy` predicate is placed before `from`/`to`/`costClass` and before the limit. If those signatures gain new options, keep `createdBy` in SQL (not JS post-filter).
4. If `OutcomeEconomicsService.captureUsageBatch` provenance classification changes, keep the `'capture'` sentinel in mind: unscoped session lists intentionally do not match it.
5. Test expectations updated only in `v64-isolation-families.test.js` / `v64-isolation-remain.test.js` as listed in §3. No other old test changed.
6. Branch only — no merge/rebase/push; the Lead is integrator.
