# V7.1 P1-08 — project health route wired into the real runtime (SW-445)

**Status:** **BUILT · FIXTURE_TESTED** — `GET /api/v1/v7/projects/:projectId/health` is registered on the real `createApp` runtime, behind an explicit central-auth-gate branch for project `read` (w58 membership/shares) and a read-only SQLite/in-memory reader with the injected `v7NowFn` clock. No UI/client wiring.
**Branch:** `swarm/v71-p108-project-health-route-wiring` · **Base:** `549989a6`
**Worktree:** `.worktrees/worker-445-project-health-wire` · **Task:** SW-445/P1-08 · **Timeline tree:** `tree-5b69afa374319480` (no per-task Timeline id was supplied with the assignment)
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
**Governing inputs read:** `apps/local-runtime/src/projectHealthRoute.js`, `apps/local-runtime/src/projectHealthAdapter.js`, `packages/shall-product/src/projectHealth.js`, `packages/shall-product/src/principalAuthorization.js`, `docs/implementation/workstreams/v71-p108-project-health-route.md` (w431 wiring recipe), `docs/implementation/workstreams/v71-p108-context-quality-route-wired.md` (w438 real-runtime harness), `apps/local-runtime/src/app.js` (central auth gate, context-quality wiring, `v7NowFn`, `databasePath`, `principalAuthz`).

> **Evidence label:** FIXTURE_TESTED. A temp SQLite file through all migrations, a temp dataDir and the gated loopback test IdP (verified owner + real signed-in observer + same-tenant non-member + foreign-tenant owner) exercise the real `createApp` route. The only socket is the loopback test IdP. No provider, external network, browser, real owner data or secret was touched. **Not** UI wiring: `v3-client.js` is unchanged.

## 1. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | **+1 line (16275 → 16276, under the `< 16277` budget):** +1 import; explicit project-health gate branch (2 lines, replacing the blank line before the fallthrough); the existing fallthrough `authGateDeny` call compacted from 2 lines to 1; one duplicate blank line removed; +1 `registerV7ProjectHealthRoute(app, …)` call after the Context Quality registration. The existing fallthrough comment/decision is preserved. No existing auth decision changed (only the new path is intercepted). |
| `apps/local-runtime/src/v7ProjectHealthWiring.js` | **NEW (82 lines)** — `authorizeProjectHealthGate()` explicit gate branch, `createV7ProjectHealthReader()` read-only SQLite/`:memory:` composition, `registerV7ProjectHealthRoute()` registration with `principalAuthz.check()` defense in depth |
| `apps/local-runtime/test/v7-p108-project-health-route-wired.test.js` | **NEW (687 lines, 9 `node:test` tests)** — real temp runtime black-box: owner + observer + non-member + foreign sessions, GET/405, 401/403/404, 503 corrupt/unavailable, `:memory:` branch, DB/WAL byte read-only proof, static wiring guard |
| `docs/implementation/workstreams/v71-p108-project-health-route-wired.md` | **NEW** — this handoff |

No `v3-client.js`/UI, route handler module, adapter, pure core, package
manifest, dependency, migration, lockfile or existing test was modified. No
merge, rebase, push or edit outside the worktree.

## 2. HTTP contract and auth semantics (unchanged handler from w431)

```
GET  /api/v1/v7/projects/:projectId/health → 200 JSON (any project-read-authorized principal)
                                            → 401 { error, code:'auth/not-signed-in' } (signed-out)
                                            → 404 { error, code:'authz/not-found' } (non-member / foreign / missing)
                                            → 403 { error, code:'authz/forbidden' } (role without read; archived)
POST|PUT|PATCH|DELETE|HEAD|OPTIONS
     (authorized project reader)          → 405 { error, code:'project_health_route/method_not_allowed' } + Allow: GET
persisted evidence corrupt                → 503 { error, code:'project_health_route/state_corrupt' }
persisted evidence unavailable            → 503 { error, code:'project_health_route/state_unavailable' }
```

Success body is the w431 route allowlist only: `schema`
(`shall.projectHealthRoute.response.v1`), `version:1`,
`route:{method:'GET', path:'/api/v1/v7/projects/:projectId/health'}`,
`readOnly:true`, `actor:{source:'verified_session', userId, accountId}` (from
the verified server context only), `projectId`, `adapter` schema/version,
`report` (`shall.projectHealth.v1`), `provenance`, `limitations`. Every success
and error response is `cache-control: no-store`. `ci`, `dependencies`,
`coverage`, `security` stay `unknown` (not persisted).

**Auth policy = project-scoped `read` through w58 organization membership and
explicit shares, not instance-owner-only.** This is the default w431 policy,
so an active member with a read-granting role (including `observer`) gets 200.
An instance owner is **not** a wildcard: an owner outside the project's
organization/tenant gets 404. This matches the task wording "respect project
membership roles (w431 docs)"; the w431 §8.4 stricter instance-owner-only
alternative was intentionally **not** used.

**Per-request flow:**

1. The existing central session gate (V6.4 §5) resolves the session cookie to a
   server-derived `authContext` (`kind:'session'`) and stores it on `c`; a
   signed-out request gets the gate's **401 `auth/not-signed-in`** before any
   route code runs.
2. `authGateAuthorizeRequest` reaches the new explicit branch (app.js
   `authorizeProjectHealthGate(c, ctx, authzRequire)`): it matches only
   `/api/v1/v7/projects/<one segment>/health`, (URI-)decodes the segment exactly
   like the other project routes, and calls
   `authzRequire(c, ctx, { type:'project', id, action:'read' })`, i.e.
   `principalAuthz.authorize(...)` (w58 membership + explicit shares). Denials
   are returned before the handler and **before the instance-owner default
   fallthrough**. A non-member/foreign/missing project gets the w58 canonical
   **404 `authz/not-found`**; a membership with roles but no read grant or an
   archived project gets **403**.
3. Only an authorized request continues to the handler (`registerProjectHealthRoute`
   registers `app.all`, so an authorized reader's non-GET reaches the handler's
   explicit **405 + `Allow: GET`**).
4. Defense in depth: the handler re-validates the verified context and calls
   `authorizeProject(projectId)` again, wired to
   `principalAuthz.check(ctx, { type:'project', id: projectId, action:'read' })`
   (same w58 semantics including shares) before the injected clock and reader.

No request field is an input to identity, project selection, path or clock:
the path is the handler's route param, the actor is the verified session, the
clock is the app's injected `v7NowFn`. Request body/query do not reach the
handler at all (`method`, `authContext`, route param only).

## 3. Wiring (`app.js` + `v7ProjectHealthWiring.js`)

- **`app.js:135`** imports `authorizeProjectHealthGate` /
  `registerV7ProjectHealthRoute` from the new helper (helper name has no
  `projectHealthAdapter`/`projectHealthRoute` symbol in app.js; a helper
  indirection keeps the line budget, same pattern as w438).
- **`app.js:3552`** (just before the existing owner-only default fallthrough):

  ```js
  const v7HealthGate = authorizeProjectHealthGate(c, ctx, authzRequire);
  if (v7HealthGate !== undefined) return v7HealthGate;
  ```

  `undefined` = path not matched (normal fallthrough); `null` = authorized
  (handler proceeds); a Response = denial returned. This branch runs for owners
  and non-owners alike.
- **`app.js:8431`** (after the Context Quality registration; `v7NowFn` is
  defined at ~line 6727 and `principalAuthz` at ~line 1164):

  ```js
  registerV7ProjectHealthRoute(app, { databasePath, db, now: v7NowFn, principalAuthz });
  ```

The helper:

```js
createV7ProjectHealthReader({ databasePath, db })
  → (projectId, { now }) =>
      databasePath === ':memory:'
        ? buildProjectHealthBundle(loadProjectHealthSources(db, projectId), { now })
        : assessProjectHealthFromSqlite(databasePath, projectId, { now })
```

- **Real file runtime:** `assessProjectHealthFromSqlite` opens the runtime
  SQLite file with `new DatabaseSync(dbPath, { readOnly: true })` and runs the
  SELECT-only adapter loader, closing it in `finally`.
- **In-memory runtime (`dbPath: ':memory:'`):** a second connection cannot see
  the store, so the helper uses the same read-only loader on the already-open
  runtime handle (`loadProjectHealthSources(db, projectId)` →
  `buildProjectHealthBundle`). SELECTs only.
- **Clock:** `v7NowFn` is passed as the handler's `now` dependency. The handler
  canonicalizes it to an ISO instant and passes that `now` to the reader;
  `report.evaluatedAt` must equal it (the handler rejects a mismatched clock).
  The helper never calls `Date.now`/`new Date` and has no fallback clock.
- **Registration:** `registerProjectHealthRoute(app, deps)` uses `app.all`
  (not `app.get`) exactly as w431 designed, so an authorized non-GET reaches
  the handler's 405/`Allow: GET`; `authorizeProject` is
  `principalAuthz.check(ctx, { type:'project', id: projectId, action:'read' })`.
  `registerV7ProjectHealthRoute` throws `TypeError` at construction when
  `principalAuthz.check` is missing (fail loud on a wiring mistake).
- **Read-only:** no mutator, history/audit row, scheduler or approval is
  invoked. Every next action in the report remains a descriptor. The only
  write observed during an authenticated request is the pre-existing auth
  gate's session slide (`shall_account_sessions.last_seen_at/idle_expires_at`),
  not this route (see §4 T1/T6 and §5).

## 4. Tests and evidence

Command (worktree root, Node v24.15.0):

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-p108-project-health-route-wired.test.js` | **9/9 pass**, exit 0 |
| `node --test --test-concurrency=2` on `v7-p108-project-health-route.test.js`, `v7-p108-project-health-adapter.test.js`, `v7-p108-project-health.test.js`, `v64-auth-route-gate.test.js`, `v7-p108-context-quality-route-wired.test.js`, `v7-p010-release-provenance-route.test.js` | **57/57 pass** |
| `node --test` on the new file + `v7-p002-mission-extraction.test.js` + `v7-p007-readiness-history.test.js` + `v7-p010-release-provenance-route.test.js` + `v7-p108-context-quality-route-wired.test.js` + `v7-p108-project-health-route.test.js` after the final app.js formatting tweak (16276 lines) | **59/59 pass** |
| `node scripts/secret-scan.mjs` | **passed: 1846 tracked text files, 0 findings (current tree only)** (re-run after staging the new files — see §6) |
| Full local-runtime suite | see §6 (honest accounting) |

What the 9 new tests prove against the real app:

1. **Owner GET fidelity / clock / no writes** — real project via owner HTTP
   `POST /api/v1/projects`; `GET /api/v1/v7/projects/:id/health` returns exactly
   the 10-key allowlist, `cache-control: no-store`, `actor.source:'verified_session'`,
   actor userId = session principal, `report`/`provenance` deep-equal a direct
   `assessProjectHealthFromSqlite(dbPath, projectId, { now: iso(clock.now) })`
   bundle; `evaluatedAt` = injected instant, unknown dims stay `unknown`; moving
   `clock.now` by 2h moves `report.evaluatedAt` and the direct bundle matches
   again (proves `v7NowFn` is the reader clock, not wall time). Whole business
   table fingerprint (all tables except `shall_account_sessions`, rows + SHA)
   is unchanged across both GETs; no temp path/`/Users/` echo.
2. **Auth gate** — signed-out GET → **401 `auth/not-signed-in`**; a real
   signed-in **observer** (same org, membership role `observer`) → **200** with
   actor userId = observer (not owner); a real same-tenant other-organization
   owner and a real other-tenant owner → identical **404 `authz/not-found`**
   bodies with no report; the instance owner reading the foreign project → 404;
   changing the observer's normalized membership role to a non-read role → **403
   `authz/forbidden`**, restoring `observer` → 200; archived project → 403.
3. **GET only** — authorized POST/PUT/PATCH/DELETE/OPTIONS → **405** with
   `allow: GET`, `cache-control: no-store`, fixed code
   `project_health_route/method_not_allowed`, no report/provenance; HEAD → 405.
   Request query (`ownerId`, `projectId`, `databasePath`, `now`, `evaluatedAt`)
   and `x-database-path`/`x-project-id` headers do not change report/actor and
   are not echoed; report equals the plain GET.
4. **503 corrupt / unavailable** — inserting invalid JSON under
   `v7.lifecycle.integration.state` → **503 `state_corrupt`**, fixed body, no
   raw JSON/SQLite text, no repair (the corrupt value stays); delete → 200.
   Temporarily renaming the SQLite file → **503 `state_unavailable`** with no
   report/path echo (authorizer's open handle still works; the reader cannot
   open the missing file); restore → 200.
5. **In-memory runtime** — with `dbPath: ':memory:'`, owner 200, observer 200,
   non-member 404 via the memory branch; business-table fingerprint unchanged.
6. **Read-only file bytes** — after closing the runtime connection, the helper
   file reader called twice yields stable deep-equal bundles equal to the
   direct adapter; main SQLite file and WAL bytes are unchanged.
7. **Static wiring guard** — app.js line count **`16276 < 16277`**, exactly one
   `registerV7ProjectHealthRoute(app`, exactly one
   `authorizeProjectHealthGate(c, ctx, authzRequire)` occurrence, import from
   `./v7ProjectHealthWiring.js`, registration after `const v7NowFn =`, gate call
   before the owner fallthrough; helper has the `:memory:` branch, uses
   `loadProjectHealthSources(db, projectId)`, `assessProjectHealthFromSqlite(databasePath, projectId, { now })`
   and `principalAuthz.check(ctx, {`; helper code has no `Date.now`, no
   request-field reads and no write APIs; `v3-client.js` has no `projectHealth`.
8. **Construction fail-closed** — `registerV7ProjectHealthRoute(fakeApp, {})`
   throws `/principalAuthz\.check/` before registering.
9. **Gate helper contract** — allows only the exact
   `/api/v1/v7/projects/<segment>/health` shape, calls the gate with
   `{type:'project', id, action:'read'}`, decodes an encoded segment like the
   w58 project routes, returns the gate denial object unchanged, and returns
   `undefined` (no authorize call) for other paths.

## 5. Limits / not claimed

- **No UI/client wiring.** `v3-client.js` is unchanged; there is no project
  health panel/selector in this slice.
- **Legacy auth-unconfigured runtime:** when no Google auth/test gate is
  configured, the gate does not set `authContext`; the handler requires a
  verified session context, so the route answers **401 to everyone** (same
  fail-closed behaviour documented by w431). No legacy owner context was
  synthesized. This mode has no automated test here.
- **Project policy is organization membership + shares (w58).** There is no
  per-project membership table; an active membership whose role grants read
  (all eight built-in roles, including `observer`) can read. The instance
  owner is not a wildcard for a foreign tenant/org project. This slice does not
  ship the stricter instance-owner-only alternative.
- **Read-only excludes the pre-existing auth-session slide.** Every
  authenticated request updates `shall_account_sessions.last_seen_at` /
  `idle_expires_at` in `resolveSession` before the auth gate — that is the auth
  subsystem, not this route. The new tests fingerprint every other table and
  prove the helper's file reader leaves DB/WAL bytes untouched after closing
  the runtime connection. No project evidence, workforce_settings, project,
  prompt/verification/proactive, repository or audit row changes.
- **No snapshot lock/history/audit.** Point-in-time read; no cache, scheduler,
  trend history or audit row is written by this route.
- **Error/response boundaries are the w431 handler's**: fixed messages/codes,
  final safety net withholds absolute paths/credential-shaped tokens with 500;
  corrupt/unavailable SQLite errors map to fixed 503s. The pre-existing w58
  gate's 403/404 bodies for this path are the gate's own shape (same as other
  project routes), not the handler's `{error, code}` contract; no report is
  returned on any denial. The gate branch is checked for both allowed and
  denied callers before the handler's parser.
- **`:memory:` branch** uses the existing open handle's SELECT-only loader (a
  second connection would see an empty store); file-backed branch opens
  `{readOnly:true}`.
- **No rate limit/CSRF change**; the route relies on the existing same-origin
  fences and first-party session gate.
- **No merge/push/UI evidence.** Worker branch only; Lead is integrator.
- **Evidence snapshots that hash app.js** may need Lead regeneration after
  merge (see §6); they are not route regressions.

## 6. Full-suite run (honest accounting)

Command (from `apps/local-runtime`):
`node --test --test-concurrency=2 test/*.test.js` (log `/tmp/w445-local-runtime-test.log`).

**Totals: 2219 tests, 2146 pass, 7 fail, 66 skipped, 0 cancelled, exit 1.**
All 9 new W445 tests passed inside this run.

This full run was at the 16275-line app.js state. The final commit is 16276 lines (restored the two original fallthrough comment lines, removed one blank line); after that formatting-only tweak the line-budget/route subset was re-run: **59/59 pass** (see §4).

The 7 failures are pre-existing / generated-evidence drift, not route regressions:

| Failures | Cause | Evidence |
|---|---|---|
| `v10-r01-real-source-manifest.test.js` "committed real evidence …" | Evidence was generated on `main`; this is a swarm branch (`main-generated evidence must be checked on that main branch`). Same class of failure w431/w438 reported. | No file of this slice is involved. |
| `v10-r05-additional-fault-evidence.test.js`, `v10-r05-remaining-fault-scenarios.test.js`, `v10-r05-watchdog-quota-validation.test.js` | Generated evidence snapshots record `app.js` at 996449 bytes (and older evidence hashes), but the **base** `549989a6` `app.js` is already 996764 bytes; after this slice it is 996972 bytes (+208). The snapshots were stale on the base branch, not caused by this slice. | `git show 549989a6:apps/local-runtime/src/app.js \| wc -c` → 996764; recorded 996449. Re-run after Lead regenerates the snapshots and updates the branch-name expectations on the integration branch. |
| `v7-p106-plugin-health-route.test.js` 3 × `'available' !== 'verified'` (owner GET / injected now / live verification) | Re-ran the file standalone with the `app.js` change temporarily stashed (`git stash` of only `app.js`, then restored): the same **3 of 14** tests fail at base. The test is an in-process Hono route test that does not import `app.js` and its `pluginHealth*` sources were not touched by this slice. | Reproduced at base with the app.js diff removed; not a regression of this slice. |

Note: the existing updater test rewrites
`reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a side effect; that
modification was reverted and is **not** in this commit. No evidence file was
modified by this slice.

Secret scan (will be re-run after `git add` so the new files are tracked by the
scanner — final output recorded in the completion message).

## 7. Worker handoff

- Lead reviews/merges the four files in §1 (`app.js` + 3 NEW files); branch
  `swarm/v71-p108-project-health-route-wiring`, base `549989a6`.
- No merge, rebase, push, branch delete or worktree cleanup was performed.
- Evidence labels only: **BUILT · FIXTURE_TESTED** (not MERGED; no live auth
  round-trip, browser, UI or real owner data; no production exposure claimed).
- Suggested follow-ups (out of this slice): optional UI/selector, legacy-mode
  explicit decision, rate limit/audit, regeneration of app.js-hash evidence
  snapshots.
