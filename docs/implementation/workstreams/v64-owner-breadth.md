# V6.5 A09 — owner breadth closure (D2) · w141-owner-breadth

**Worker:** w141-owner-breadth · **Branch:** `swarm/v64-owner-breadth` · **Base:** `8ef6190` · **Worktree:** `.worktrees/worker-141-owner-breadth`
**Date:** 2026-12-22 (Asia/Dubai)
**Timeline:** tree `tree-4f4d64d567ae884a` · tasks `v64-owner-breadth`
**Status:** BUILT + FIXTURE_TESTED (full local-runtime + root suites green). **Not merged, not pushed.**
**Closes:** `docs/implementation/workstreams/v64-simname-isolation.md` §D2 (instance-owner legacy breadth outside notifications).

## 0. Scope files (only these changed)

- `apps/local-runtime/src/app.js` — D2 gate + handler changes (see §2)
- `apps/local-runtime/test/v64-owner-breadth.test.js` — **new**, 4 real loopback-IdP + temp-SQLite-0065 tests
- `apps/local-runtime/test/v64-simname-isolation.test.js` — minimal updates: old owner-legacy expectations in test 6 and test 8 now assert the w58-filtered auth-mode owner; that also changes the two now-open routes in their A/B/C loops (state/summary + own-project progress are 200 scoped, not 403)
- `apps/local-runtime/test/v64-owner-columns.test.js` — minimal updates: auth-mode owner event-feed assertions + header comments now reflect the shared account/tenant/project predicate; B/C/D and the unconfigured-legacy block untouched
- `apps/local-runtime/test/v64-auth-route-gate.test.js` — minimal: removed only the old non-owner `state/summary` 403 entry from test 3 and added a 200 own-scoped assertion
- `apps/local-runtime/test/v64-isolation-families.test.js` — minimal: removed only the old non-owner `state/summary` 403 entry from test 10 and added a 200 own-scoped assertion; every other owner-only path stays 403 `authz/route-not-wired`
- `docs/implementation/workstreams/v64-owner-breadth.md` — this handoff

No `v3-client.js`, style, migration/schema, package index, or other production file changed. Test-file expansions were explicitly approved by the lead (they pinned the old D2 gap). Notifications were already fixed by w139 and were not touched.

## 1. Defect being closed (D2)

In auth-configured mode the instance owner session still fell through the w58 gate on
`GET /api/v1/state/summary`, `GET /api/v1/progress?projectId=<foreign>`, and the three
global event feeds, exposing other accounts' counts / prompts / events. A/B/C already got
403 `authz/route-not-wired` on summary/progress. Legacy **unconfigured** runtime (no
`authContext`) must keep the original single-owner behaviour.

## 2. What changed in `app.js`

### 2.1 `GET /api/v1/state/summary` — w58-scoped read for ANY signed-in session

- Gate (`authGateAuthorizeRequest`): `if (read && path === '/api/v1/state/summary') return null;`
  (signed-out still 401 from the earlier session gate; unconfigured auth skips the gate).
- Handler with `authContext` computes counts from `authzAccessibleIds(ctx, …)` via
  `json_each(?)` predicates **before** counting:
  - `projects` ← `authzAccessibleIds(ctx,'project','read')`
  - `devices` ← `authzAccessibleIds(ctx,'device','read')` (own user devices; explicit device share would count as accessible)
  - `workItems` ← `authzAccessibleIds(ctx,'work_item','read')` and `deleted_at IS NULL`
  - `pendingApprovals` ← `authzAccessibleIds(ctx,'approval','read')` and `status='pending'`
- `owner` now describes the **session principal** (`principal.email` / `displayName` /
  `platformRole`) for auth sessions, so a non-owner does not receive the bootstrap owner's
  identity. The instance owner gets the same values as before.
- `providers` / `models` stay the shared instance-level catalogue counts (no per-account
  ownership rows); `executionPolicies` / `spendingPolicy` / `cockpit` unchanged.
- No `authContext` → exact original global `COUNT(*)` body.

### 2.2 `GET /api/v1/progress` — explicit project read + unscoped union

- Gate: `GET/HEAD /api/v1/progress` with `?projectId=` calls
  `authzRequire(c, ctx, { type:'project', id, action:'read' })`. Foreign / cross-tenant
  ids → 404 `authz/not-found`; an explicit read share authorizes it.
- Handler with an explicit `projectId` (already authorized) → unchanged single-project
  `progress.listProgress(query)`.
- Handler without `projectId` in auth mode → unions `progress.listProgress({…query,
  projectId})` over `authzAccessibleIds(ctx,'project','read')`, sums the category counts,
  and re-sorts merged prompts by `createdAt DESC, id DESC`. Because the same filters
  (incl. `backlogId` / `conversationId` / q / priority / dates) run inside each
  project-scoped call, a foreign backlog/conversation id cannot leak prompts. Empty
  accessible set → `{ prompts: [], counts: zero }`.
- No `authContext` → exact original single global query (legacy unchanged).

### 2.3 Event feeds — same predicate for the instance owner

Removed the `|| authIsInstanceOwner(ctx)` shortcut from all three request helpers; they
now branch only on `!ctx` (session-free legacy):

| helper | auth-session predicate (unchanged w132 rule, now applied to O too) |
|---|---|
| `modelEvolutionEventsForRequest` | `(account_id = :acct AND (tenant_id IS NULL OR tenant_id = :tenant)) OR project_id IN (w58-readable projects)` |
| `pluginEventsForRequest` | `plugin_id = :id AND account_id = :acct AND (tenant_id IS NULL OR tenant_id = :tenant)` |
| `commercialEventsForRequest` | `tenant_id = :tenant AND (account_id = :acct OR organization_id IN (w58-readable orgs) OR project_id IN (w58-readable projects))` |

Consequences for the owner session: no A/B account rows, no other-tenant rows, no
legacy NULL-ownership rows, and a missing plugin returns the same 200 `[]` as for any
other session (no existence oracle). Rows attributed to the owner's **own account**
remain visible even if their project is not readable — that is the existing w132 rule,
applied consistently, not a bypass. Unconfigured legacy still calls
`modelEvolution.events` / `plugins.events` / `commercial.listEvents` and sees the full
legacy feed unchanged. Mutators/stamps and the event-feed gate lines were not changed.

### 2.4 Explicitly not changed

`/api/v1/notifications*` (already w58 project-gated by w139), plugin registry/config,
model-evolution reviews/mutators, commercial mutators/editions/plan, provider connections,
and every other owner-only family stay as they were.

## 3. Fixed route matrix (auth-configured)

| Route | O (instance owner) before | O after | A/B/C before | A/B/C after |
|---|---|---|---|---|
| `GET /api/v1/state/summary` | 200, global counts | **200**, w58-scoped own counts | 403 route-not-wired | **200**, own scoped counts |
| `GET /api/v1/progress?projectId=<own>` | 200 | **200** (needs project read) | 403 route-not-wired | **200** |
| `GET /api/v1/progress?projectId=<foreign>` | 200 (leak) | **404 authz** | 404 authz on other's | **404 authz** |
| `GET /api/v1/progress` (unscoped) | 200, all projects | **200**, union of readable projects | 403 route-not-wired | **200**, union of readable projects |
| `GET /api/v1/model-evolution/events` | 200, all rows | **200**, account/tenant/readable-project rows | 200 filtered | 200 filtered (unchanged) |
| `GET /api/v1/commercial/events` | 200, tenant-wide | **200**, account/readable-org/readable-project rows | 200 filtered | 200 filtered (unchanged) |
| `GET /api/v1/plugins/:id/events` | 200 (404 missing plugin) | **200**, own-account rows (200 `[]` missing) | 200 filtered | 200 filtered (unchanged) |
| unconfigured legacy (all above) | original global owner | **unchanged original global owner** | n/a | n/a |

## 4. New test file — `v64-owner-breadth.test.js` (4 tests)

Harness: real auth-gated `createApp`, temp SQLite file migrated through
`0065_v64_ownership_columns`, real loopback test IdP (`SHALL_TEST_ONLY_IDP=1` only while
constructing the provider). No real Google/vendor/network/production data.

Principals: **O** = instance owner linked to `bootstrap.owner`; **A**, **B** = org_owners
of their own orgs in O's tenant; **D** = org_owner in a **different tenant**. All four
account ids are distinct. Counts are deliberately different per account:
projects 1/2/3/1, work items 1/3/6/5, pending approvals 1/2/3/4, devices 1/1/2/1, prompts
1/3/4/1 (so an unfiltered `COUNT(*)` is always visible).

| # | Test | Evidence |
|---|---|---|
| 1 | auth-mode state/summary and progress are w58-scoped for the owner too | migration 0065 present on temp SQLite; O summary = own 1 project / 1 work item / 1 pending approval / 1 device, while global totals = 7 / 15 / 10 / 5; A/B/D get their own exact counts; every summary `owner.email` = its own principal; unscoped progress contains exactly own prompts; explicit own project works; O foreign A/B/D project ids are 403/404 `authz/*` (and no prompt ids in body); A/B/D foreign denied; A's own `backlogId`/`conversationId` filter works for A but O gets `[]` (no leak through a filter) |
| 2 | event feeds use the same account/tenant/project predicate for O | exact scoped id sets for O/A/B/D for all three feeds; O excludes A/B/D + all legacy NULL ids; `?taskCategory=` cannot widen O; A gets its own a1 category; O missing plugin → 200 `[]`; O plugin feed has only its own install + own-account rows; plugin events stay account-only after shares (test 3) |
| 3 | project read share opens only that project to O/B; owner is not a wildcard | A shares a1 (read) with O → O summary projects 2, workItems 3, pendingApprovals 3, devices still 1; O explicit a1 progress 200 with a1 prompts only, a2 still 404; O unscoped = own + a1; O model/commercial gain only `mpe/ce_w141_a1`, plugin stays account-only; A counts unchanged; B still denied a1; A also shares a2 with B → B summary 4 projects / 7 work items, sees a2 progress/model/commercial, not plugin a-events; O still denied a2; revoke O's share → O back to own-only counts, progress denied, model/commercial facts gone |
| 4 | unconfigured legacy runtime keeps original global owner behaviour | no auth env, no session: state/summary projects 2 / workItems 2 / pendingApprovals 2 / devices 2 (all projects incl the other account's); unscoped and explicit foreign progress 200; model/commercial/plugin feeds include both NULL-ownership rows and the other account's rows; other tenant/tenant filter semantics untouched |

Run: `node --test --test-concurrency=1 apps/local-runtime/test/v64-owner-breadth.test.js` → **4 tests, 4 pass, 0 fail** (~0.88 s).

## 5. Verification (this worktree, HEAD before commit = `8ef6190` + working tree)

| Command | Result |
|---|---|
| `node --check apps/local-runtime/src/app.js` + all 5 touched test files | pass |
| `node --test --test-concurrency=1 apps/local-runtime/test/v64-owner-breadth.test.js` | **4 tests, 4 pass, 0 fail** |
| `node --test --test-concurrency=1` on the 4 updated files (`v64-owner-columns`, `v64-simname-isolation`, `v64-auth-route-gate`, `v64-isolation-families`) | **29 tests, 28 pass, 0 fail, 1 skipped** (opt-in live Chromium simname test) |
| `cd apps/local-runtime && node --test --test-concurrency=1 test/*.test.js` | **882 tests, 862 pass, 0 fail, 20 skipped** (exit 0, ~154.6 s, log `/tmp/w141-local-runtime.log`) |
| `npm test` (root, all workspaces) | **1831 tests, 1809 pass, 0 fail, 22 skipped** (exit 0, log `/tmp/w141-root-test.log`) |
| `git diff --check` | clean |

## 6. Limits / notes for integrator

- **Stale D2 statements in older handoffs:** `docs/implementation/workstreams/v64-simname-isolation.md` §3 item 2 and its test-6/8 wording, and the "instance owner keeps full-feed" wording in `v64-owner-columns.md`, describe the now-closed behaviour. They were out of this worker's file scope and were **not** edited; update them at integration.
- **Unscoped progress is per-project union**: each readable project's service query still has its own SQL `LIMIT 2000`; results are merged and re-sorted, counts are summed from each project's pre-category counts. This is not a single global SQL LIMIT and could differ in a >2000-row-per-project dataset. All returned rows remain w58-readable.
- **`models` / `providers` counts stay instance-wide** (shared catalogue; not account/project data); `spendingPolicy`/`executionPolicies`/`cockpit` are unchanged config fields.
- **Event feeds keep the w132 own-account rule**: rows stamped to the caller's own account stay visible regardless of project access. O can therefore still see owner-account-attributed rows (not A/B/C's account rows). This is the "account/tenant/project rules consistently" rule, not an owner bypass.
- **No UI work / no browser E2E** for this slice: progress and state summary are now reachable by non-owner sessions, but `v3-client.js` was not changed and no live Chromium run was done. The existing opt-in simname live test was not run (out of scope for D2).
- **Test updates are minimal but intentional**: besides owner expectations, the simname A/B/C loops that listed state/summary + own-project progress among 403 routes now assert the new w58-scoped 200 behaviour; all other A/B/C owner-only assertions and all legacy-unconfigured checks remain.
- **Scope not widened further**: `/api/v1/cost`, `/api/v1/memory/*`, `/api/v1/plugins*` registry/mutators, model evolution reviews/mutators, commercial editions/plan/mutators, provider connections, repairs, updates, permissions audit, etc. remain owner-only / unchanged.
- **Evidence level:** BUILT + FIXTURE_TESTED (loopback IdP + temp SQLite 0001–0065 only); no real Google sign-in, no vendor network, no production data. Not merged/pushed.
