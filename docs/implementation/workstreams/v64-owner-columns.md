# V6.4 A05 follow-up — additive ownership columns for event feeds (w132)

**Worker:** w132-owner-columns · **Branch:** `swarm/v64-owner-columns` · **Worktree:** `.worktrees/worker-132-owner-columns`
**Base:** `3d2cb46` · **Date:** 2026-12-22 (Asia/Dubai)
**Status:** BUILT + FIXTURE_TESTED on the swarm branch (real auth-gated `createApp` + real temp SQLite migrations 0001–0065 + loopback test IdP only). **Not merged, not pushed; no live Google sign-in claimed.**

**Scope files (only these were touched):**

- `packages/shall-store/migrations/0065_v64_ownership_columns.sql` — new, additive only
- `apps/local-runtime/src/app.js` — ownership-scoped list helpers, event-actor stamping, 3 gate entries, session-aware handler changes
- `apps/local-runtime/test/v64-owner-columns.test.js` — new, 5 tests
- `docs/implementation/workstreams/v64-owner-columns.md` — this handoff
- Minimal test updates forced by the new head migration / opened feeds:
  - migration-count/head/list assertions 64 → 65 (incl. `v5-health-api`, `app.test.js`, `v64-*` head checks, `shall-product` health/accountMigration/resourceShares, `shall-backup` backup test, `shall-store` store test, `shall-knowledge` governance test)
  - `scripts/verify-backup-roundtrip.mjs` fixture rows for `model_promotion_events` / `plugin_events` / `commercial_events` now carry synthetic ownership values (and the backup-recovery test asserts they restore)
  - `apps/local-runtime/test/v64-isolation-families.test.js` and `v64-isolation-remain.test.js`: the three event feeds were previously asserted 403 `authz/route-not-wired`; they now assert 200 scoped-empty lists, and the still-owner-only paths keep their 403 assertions

No `v3-client` / Swift / packaging / package index / `packages/*/src` / other doc was edited. No `package.json` or lockfile change (only `npm ci --ignore-scripts` in this worktree). `packages/shall-product/src/ownershipBackfill.js` was NOT needed — old rows stay NULL (owner-only) and no backfill exists.

## 1. Migration 0065 — additive only

`packages/shall-store/migrations/0065_v64_ownership_columns.sql` adds nullable ownership columns and indexes; no existing row/column is rewritten or deleted.

| Table | New nullable columns | Indexes added |
|---|---|---|
| `model_promotion_events` (append-only) | `account_id`, `tenant_id`, `project_id` | `idx_model_promotion_events_account` / `_tenant` / `_project` |
| `plugin_events` | `account_id`, `tenant_id` | `idx_plugin_events_account` / `_tenant` |
| `commercial_events` (append-only; already has `tenant_id NOT NULL`) | `account_id`, `organization_id`, `project_id` | `idx_commercial_events_account` / `_org` / `_project` |

Semantics: **NULL = owner-only.** `account_id` is the verified session principal's `shall_accounts.id` (deliberately not an FK because these audit tables forbid DELETE/UPDATE); `tenant_id` the principal's tenant; `project_id` an optional explicit project scope; `organization_id` an optional organization scope (commercial only). New rows written by a session get attribution; rows written before this migration (or by any session-free/legacy path) keep NULL and never match a non-owner predicate.

### Triggers (integrity)

- `model_promotion_events` / `commercial_events`: the old unconditional append-only UPDATE trigger is dropped and replaced by `*_append_only_ownership`, which permits **only** a one-time transition of the new ownership columns from NULL to attributed (all payload columns must be `IS`-identical, tenant_id unchanged for commercial). Any later update (including clearing/changing ownership or changing `actor`) aborts with a message containing `append-only`, so the existing direct-SQL tests still pass.
- `plugin_events` previously had no UPDATE guard; `plugin_events_ownership_only_update` now allows only the same one-time attribution and locks attributed rows.
- `model_promotion_events_ownership_pair_insert` and `plugin_events_ownership_pair_insert` reject half an attribution pair (`account_id`/`tenant_id` must be both NULL or both set).
- DELETE triggers are untouched; no new table was added.

### Deliberately skipped: schema-hostile / instance-global registries

- **`game_engine_registry`** and **`game_creative_providers`** — NOT changed. Both are instance-global catalogues with global UNIQUE keys (`adapter_key, install_path` and `name`), local installed-path detection and built-in rows mixed with owner-entered rows. Adding nullable per-row ownership cannot express "shared built-in + owner custom" without changing registry semantics/uniqueness; `/game-studio/engines*` and `/game-studio/creative-providers` stay owner-only.
- **Plugins / plugin_versions / plugin config / enable / disable / update / rollback / remove** — instance-global registry, stays owner-only. Only `plugin_events` rows get attribution (events ownership only).
- **`startup_templates`, model_evolution_reviews, permission grants, unscoped outcome economics, etc.** — unchanged from w120's remaining-owner-only list (out of this slice).

## 2. Fixed matrix (what is now authorized, and how)

All new gate branches are immediately before the `V6.4 O01 offline outbox` block and only match **GET/HEAD** on the exact list paths. Everything else (including promote/rollback, plugin mutators, commercial mutators) still falls through to the instance-owner-only default deny.

| Family | Route(s) newly opened to any signed-in session | Non-owner session SQL predicate (before LIMIT) | Writes (session-only) |
|---|---|---|---|
| Model evolution events | `GET /api/v1/model-evolution/events[?taskCategory=]` | `(account_id = :acct AND tenant_id IN (NULL, :tenant)) OR project_id IN (w58-readable project ids)` — ORDER BY created_at ASC, rowid ASC `LIMIT 500` | `POST /reviews/:id/promote` and `POST /champions/:category/rollback`: `actor` = session user id (instance owner keeps `'owner'` sentinel; body `actor` ignored), then one-time stamp `account_id = session account`, `tenant_id = session tenant`, `project_id` = optional validated body `projectId` (must be a project in the session tenant). |
| Plugin events | `GET /api/v1/plugins/:id/events` | `plugin_id = :id AND account_id = :acct AND tenant_id IN (NULL, :tenant)` — ORDER BY created_at DESC, rowid DESC `LIMIT 100` | All plugin mutators stay owner-only; in a session they stamp the rows they created (`account_id`/`tenant_id`). Legacy/unconfigured writes leave NULL. |
| Commercial events | `GET /api/v1/commercial/events` | `tenant_id = :tenant AND (account_id = :acct OR organization_id IN (w58-readable org ids) OR project_id IN (w58-readable project ids))` — ORDER BY created_at ASC, rowid ASC `LIMIT 500` | `POST /commercial/editions`, `/plan`, `/overrides`, `/overrides/clear`: one-time stamp `account_id`, `organization_id`/`project_id` from optional validated body scope; `assignedBy`/`actor` text = session (instance owner `'owner'`, body spoof ignored) |

**Instance owner / legacy unconfigured path is unchanged:** both call the existing service (`modelEvolution.events`, `plugins.events`, `commercial.listEvents`) and see the whole feed including NULL rows. `plugins.events` still returns 404 for a missing plugin to the owner; a non-owner session gets the same empty `{ events: [] }` for existing-but-unattributed and missing plugins (no existence oracle). Non-owner event views omit the new ownership columns and match the legacy response shape.

### Denials kept (no privilege escalation)

- Model-evolution: reviews list/get/create, measurements, evaluate, champions, summary, promote, rollback — 403 `authz/route-not-wired` for a non-owner (only `/events` opened).
- Plugins: list/get/install/configure/enable/disable/suspend/update/rollback/remove — 403; only `/plugins/:id/events` opened.
- Commercial: editions/plan/overview/check/override mutations — 403; only `/commercial/events` opened.
- Scope injection: a body `projectId`/`organizationId` from another tenant is rejected `400 authz/invalid-request` **before** the service writes (tested for model rollback and commercial edition). Query parameters (`tenantId`, `accountId`, `projectId`) never retitle the commercial scope.

## 3. Verification (this worktree, base `3d2cb46`)

- `node --check apps/local-runtime/src/app.js` — pass.
- `node --check apps/local-runtime/test/v64-owner-columns.test.js` — pass.
- `node --test --test-concurrency=1 test/v64-owner-columns.test.js` → **5 tests, 5 pass, 0 fail** (~0.8 s): migration 0065 additive upgrade + trigger invariants; model-evolution feed; plugin events; commercial events; unconfigured legacy runtime.
- `node --test --test-concurrency=1 test/v64-isolation-families.test.js test/v64-isolation-remain.test.js` → **18 tests, 18 pass, 0 fail**.
- `node --test --test-concurrency=1 test/v5-model-evolution-api.test.js test/v5-commercial-api.test.js test/v3-product-api.test.js` → 6 pass.
- `node --test --test-concurrency=1 apps/local-runtime/test/v64-backup-recovery.test.js packages/shall-backup/test/backup.test.js packages/shall-backup/test/app-state-roundtrip.test.js` → 19 pass, incl. `V6.4 backup/recovery verified: 169 tables · 265 rows · 65 migrations · 40 checks · verdict=verified`; restored ownership rows asserted (`ownershipColumnsRestored`).
- `cd apps/local-runtime && node --test --test-concurrency=1 test/*.test.js` → **830 tests, 813 pass, 0 fail, 17 skipped**, exit 0 (~158 s, log `/tmp/w132-local-runtime-test.log`). Skips are the pre-existing opt-in live browser/GUI/packaged tests.
- `npm test` (root, all workspaces, log `/tmp/w132-root-test.log`) → **1779 tests, 1760 pass, 0 fail, 19 skipped**, exit 0 (26 workspace test scripts; local-runtime block 830 / 813 pass / 17 skipped).
- Final re-run after only a test-title/comment wording edit: `node --test --test-concurrency=1 test/v64-isolation-families.test.js test/v64-isolation-remain.test.js test/v64-owner-columns.test.js` → **23 tests, 23 pass, 0 fail**.

New file tests (`apps/local-runtime/test/v64-owner-columns.test.js`) use a real auth-gated `createApp` on a temp SQLite file (real migrations 0001–0065) and the real loopback test IdP (`SHALL_TEST_ONLY_IDP=1`): A = instance owner, B = `org_owner` of its own org in the same tenant, D = `org_owner` in another tenant.

| # | Test | Proves |
|---|---|---|
| 0 | migration 0065 additive upgrade | apply 0001–0064, insert legacy NULL rows, migrate → 65; columns/indexes exist; legacy rows + NULL untouched; payload UPDATE rejected with `/append-only/`; one-time ownership UPDATE accepted then locked; half-pair INSERT rejected; plugins/registries untouched; FK check clean |
| 1 | model-evolution events | owner-session promote/rollback stamp account/tenant/project; body actor spoof ignored; B sees only own-account + readable-project rows; owner sees NULL legacy + global feed; D only its tenant's row; taskCategory filter combined; 500 newer hidden rows do not evict B's rows; cross-tenant scope 400 no-write; all other model-evolution routes 403 |
| 2 | plugin events | owner install event stamped; B only own-account rows (wrong-tenant row excluded); owner sees NULL legacy; D own row only; missing plugin = 200 empty for B vs 404 for owner; 100 newer hidden rows do not evict B's row; all plugin registry/config mutations 403 and state unchanged |
| 3 | commercial events | edition/plan/override set/clear stamp account + org derived from project; body assignedBy/actor spoof ignored; B sees account/org/project-attributable rows only; owner sees NULL legacy and same-tenant rows; D only its tenant; query tamper ignored; 500 hidden older rows do not evict B's rows; cross-tenant scope 400 no-write; other commercial reads/mutations 403 |
| 4 | unconfigured legacy runtime | gate off; plugin install + commercial edition write rows with NULL ownership; legacy GET lists still return them; legacy model-evolution feed returns NULL row |

## 4. Attribution / limit notes

- SQL predicates run **before** each service's existing LIMIT (model events 500 ASC, plugin events 100 DESC, commercial events 500 ASC). Constants mirror the service limits in `packages/shall-product/src/modelEvolution.js` (`LIMIT 500`), `packages/shall-plugins/src/index.js` (`limit 100`) and `packages/shall-product/src/commercialReadiness.js` (`LIMIT 500`) — update the helper if a service limit changes.
- New rows are attributed by an `UPDATE ... WHERE rowid > before AND rowid <= ceiling AND ownership IS NULL` immediately after the synchronous service call. No `await`/I/O happens between the ceiling snapshot, the service insert and the stamp. Legacy rows (older rowids) are never touched.
- Ownership stamping only happens when `c.get('authContext')` exists. Services called directly (product tests, future non-HTTP writers) continue to insert rows with NULL ownership → owner-only by construction.
- Optional scoped request fields (`projectId` / `organizationId`) are additive and validated against the session tenant; they are ignored by the unconfigured legacy path (as any unknown body field was before).
- No new w58 action/type was added; `org_admin` still gets no extra route; shares do not grant any of these mutations. No UI update, no CSRF/rate-limit changes, no per-record audit beyond the existing event rows.
- The migration is a one-way live schema upgrade (ALTER TABLE ADD COLUMN); old binaries do not know the columns, so no rollback script is provided. Re-running raw 0065 SQL is not a no-op (SQLite has no `ADD COLUMN IF NOT EXISTS`); the migration runner's `schema_migrations` guard prevents re-execution.

## 5. Integration notes for the Lead

1. All new gate entries sit right before the outbox block; earlier w104/w120 rules still return first. The instance-owner fallthrough is unchanged.
2. Helpers added just above `authGateAuthorizeRequest`: `eventRowIdCeiling`, `sessionActorForRequest`, `eventScopeForRequest`, `stampModelPromotionEvents`, `stampCommercialEvents`, `stampPluginEvents`, `modelEvolutionEventsForRequest`, `pluginEventsForRequest`, `commercialEventsForRequest`.
3. Handlers changed for session-aware attribution/filtering: 7 plugin mutators + plugin events GET; model-evolution promote/rollback/events GET; 4 commercial mutators + commercial events GET.
4. Migration 0065 replaces two old trigger names on `model_promotion_events` / `commercial_events`; anything grepping for those exact trigger names should check the new names. The triggers still contain `append-only` in their abort text.
5. Still owner-only / not addressed: game engine + creative-provider registries, plugin registry/config, model-evolution reviews/champions/summary, commercial editions/plan/overview/check/mutators, all other families listed as remaining in `v64-isolation-remain.md` §2. No UI change was made to expose the newly opened event feeds.
