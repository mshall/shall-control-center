# V7.1 P1-08 — owner-only Context Quality route wiring

**Status:** **BUILT · FIXTURE_TESTED — `GET /api/v1/v7/context/quality` is registered on the real `createApp` runtime; UI F1 is only partially closed (route-only).**
**Branch:** `swarm/v71-p108-context-quality-route-wiring` · **Base:** `a6a21a987098b3baf429b830e72440805b19f80a` (`a6a21a98`)
**Worktree:** `.worktrees/worker-438-context-route-wire` · **Task:** `SW-438/P1-08` · **Timeline tree:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64

> **Evidence label:** FIXTURE_TESTED. A temp SQLite file through all migrations, a
> temp dataDir and the gated loopback test IdP (verified owner + real signed-in
> non-owner) exercise the real `createApp` route against real ContextManager state
> written through the existing owner HTTP routes. No provider, external network,
> browser, real owner data or secret was touched (the only socket is the loopback
> test IdP). This is **not** UI wiring: `v3-client.js` is unchanged and still has
> no Context Quality surface.

**Governing files read:** `apps/local-runtime/src/contextQualityRoute.js`,
`apps/local-runtime/src/contextQualityAdapter.js`,
`packages/shall-product/src/contextQuality.js`,
`docs/implementation/workstreams/v71-p108-context-quality-route.md` (w429 wiring
steps), `apps/local-runtime/src/app.js` (central auth gate, context routes,
release-route wiring, `v7NowFn`, `databasePath`, `authIsInstanceOwner`),
`apps/local-runtime/test/v7-p010-release-provenance-route.test.js` (real-runtime
auth harness), `apps/local-runtime/test/v7-p108-context-quality-runtime.test.js`.

## 1. Scope (two modified/new source files + test + this doc)

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | **+3 lines only** (16272 → **16275**, under the `< 16277` budget): one helper import and one `registerV7ContextQualityRoute(app, …)` call after the existing context-diagnostics route |
| `apps/local-runtime/src/v7ContextQualityWiring.js` | **NEW** — tiny `readQuality` composition (real SQLite file opened read-only, or the `:memory:` SELECT-only branch) + `registerV7ContextQualityRoute` wrapper |
| `apps/local-runtime/test/v7-p108-context-quality-route-wired.test.js` | **NEW** — 7 `node:test` tests against the real temp runtime: owner 200 report fidelity, auth gate, 405 methods, corrupt/missing state 503, memory runtime, file read-only bytes, static wiring guard |
| `docs/implementation/workstreams/v71-p108-context-quality-route-wired.md` | **NEW** — this handoff |

No v3-client/UI, route handler module, adapter, pure core, package manifest,
dependency, migration, lockfile or existing test was modified. No merge,
rebase, push or edit outside the worktree.

**Existing static test wording is stale (not changed — out of scope).**
`v7-p108-context-quality-runtime.test.js` T8 still asserts that `app.js` has no
`contextQualityAdapter` symbol and no literal `/api/v1/v7/context/quality`. Both
remain true here because `app.js` imports only `v7ContextQualityWiring.js`
(which imports the adapter) and relies on the existing owner-only gate
fallthrough rather than a route-path literal. That test is green **unchanged**
but its title ("no runtime route or UI imports …") no longer describes the
route; the Lead should replace that finding with the route-only status below.

## 2. Route contract (unchanged handler from w429)

```
GET  /api/v1/v7/context/quality  → 200 JSON (owner)
                                   → 401 { error, code:'auth/not-signed-in' } (signed-out)
                                   → 403 { error, code:'authz/route-not-wired' } (signed-in non-owner)
POST|PUT|PATCH|DELETE|HEAD|OPTIONS
        (authenticated owner)     → 405 { error, code:'context_quality_route/method_not_allowed' } + Allow: GET
persisted state corrupt            → 503 { error, code:'context_quality_route/state_corrupt' }
persisted state missing/unreadable → 503 { error, code:'context_quality_route/state_unavailable' }
```

Success body is exactly the handler allowlist: `schema` (`shall.contextQualityRoute.response.v1`),
`version:1`, `route:{method:'GET', path:'/api/v1/v7/context/quality'}`,
`readOnly:true`, `autoApply:false`, `actor:{source:'verified_session', userId,
accountId}`, `adapter:{schema:'shall.contextQualityAdapter.v1', version:1}`,
`report`, `provenance`, `limitations`, `correctionRoutes`. Every success and
error response sends `cache-control: no-store`; errors omit the report,
provenance and correction routes.

- **Auth:** the existing central gate runs first and is already strictly
  instance-owner-only for this path through its final default-deny fallthrough
  (`authIsInstanceOwner(ctx)` only). No new explicit gate branch was added —
  the w429 route doc agrees none is needed. A signed-out data request gets
  **401** from the session gate; a signed-in **non-owner** gets **403
  `authz/route-not-wired`** for every method (including POST, which is the
  documented central-gate behaviour); the DB instance owner proceeds.
- **Defense in depth:** the handler re-checks the injected
  `authIsInstanceOwner` on the verified server `authContext` before any read and
  again returns 401 for a missing/malformed context.
- **Method:** registered with `app.all` (not `app.get`) so an authenticated owner
  sending another method reaches the handler's explicit **405 + Allow: GET**
  instead of a Hono 404.
- **No request inputs:** the handler is called as
  `handler({ method: c.req.method, authContext: c.get('authContext') ?? null })`.
  `readQuality()` takes zero arguments; query/body/header values never select a
  database path, workspace, owner, clock or observation set. The existing w58
  guard also rejects self-asserted `x-owner-id` / `x-workspace-id` headers (400).

## 3. Wiring (`app.js` + `v7ContextQualityWiring.js`)

`app.js` registers the helper immediately after the existing
`GET /api/v1/v7/context/diagnostics` handler (all of `databasePath` ~line 891,
`authIsInstanceOwner` ~line 1367 and `v7NowFn` ~line 6725 are in scope):

```js
registerV7ContextQualityRoute(app, { databasePath, db, now: v7NowFn, isOwner: authIsInstanceOwner });
```

The helper builds the zero-argument reader:

```js
export function createV7ContextQualityReader({ databasePath, db, now } = {}) {
  return function readContextQuality() {
    const options = { clock: now };
    if (databasePath === ':memory:') {
      const loaded = loadPersistedContextState(db);
      return buildContextQualityBundle(loaded.document, {}, options);
    }
    return assessContextQualityFromSqlite(databasePath, {}, options);
  };
}
```

- **Real file runtime:** `assessContextQualityFromSqlite(databasePath, {}, { clock })`
  opens the runtime SQLite file with `{ readOnly: true }` and issues only the one
  `SELECT`, validating schema and the stored state digest.
- **In-memory runtime (`dbPath: ':memory:'`):** the file cannot be reopened, so the
  helper uses the same read-only mapper (`loadPersistedContextState(db)` →
  `buildContextQualityBundle`) on the already-open connection (one SELECT).
- **Clock:** the app's injected `v7NowFn` is always passed as `clock`; the wiring
  never calls `Date.now`/`new Date` and never substitutes a fallback. Missing or
  invalid clocks fail closed through the adapter/core (`contextQuality/missing-clock`
  / `invalid-options` → 500 `context_quality_route/invalid_configuration`).
- **Read-only:** no mutator, no history row, no approval/apply. The quality
  report's `correctionRoutes` are pure descriptors (`requiresOwnerAction:true`,
  `autoApply:false`); no HTTP request is made by the route.
- **No observations added:** the default wiring passes `{}` for inputs, so the
  report is persisted-state-only (entries + derived hashes). It does not attach
  `promptCurrentRequirements`, retrieval metadata or coverage.

## 4. Tests and evidence

Commands run from the worktree root (Node v24.15.0):

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-p108-context-quality-route-wired.test.js` | **7/7 pass** |
| `node --test apps/local-runtime/test/v7-p108-context-quality-route.test.js apps/local-runtime/test/v7-p108-context-quality-runtime.test.js apps/local-runtime/test/v7-p010-release-provenance-route.test.js` | **28/28 pass** |
| `node --test apps/local-runtime/test/v64-auth-route-gate.test.js apps/local-runtime/test/v64-auth-runtime.test.js apps/local-runtime/test/v7-p007-readiness-history.test.js apps/local-runtime/test/v7-p002-mission-extraction.test.js` | **31/31 pass** |
| `node scripts/secret-scan.mjs` | **passed: 1824 tracked text files, 0 findings (current tree only)** |
| Full `node --test test/*.test.js` in `apps/local-runtime` | **2138 tests: 2048 pass, 24 fail, 66 skipped** — see §6 for the honest breakdown (22 parallel-worker flakes passed isolated; 2 stale generated-evidence snapshots) |

What the 7 new tests prove against the real app:

1. **Owner 200 fidelity** — real ContextManager state (outdated + missing-topic
   entries with a content sentinel) produces a `200` with exactly the 11-key
   response; `report` / `provenance` / `correctionRoutes` deep-equal a direct
   `assessContextQualityFromSqlite(dbPath, {}, { now: clock.now })` bundle, so
   the injected `v7Now` clock is genuinely used; real `review_overdue` and
   `missing_topic` correction hints exist; raw context title/content, owner
   email/name are absent; the state row (`value_json`, `updated_at`) and the
   whole `workforce_settings` table are byte/row-identical afterwards.
2. **Auth gate** — signed-out GET `401 auth/not-signed-in`; real signed-in
   non-owner GET `403 authz/route-not-wired`; signed-out/non-owner POST also
   401/403; no report on denials; owner 200; rejected calls and the owner read
   leave the state row unchanged.
3. **Owner non-GET** — POST/PUT/PATCH/DELETE/OPTIONS → `405` with `allow: GET`,
   no-store, code `context_quality_route/method_not_allowed`, no report/provenance/
   correctionRoutes and no echo of attacker paths/ids; HEAD → 405 + `allow: GET`.
   Query/`x-database-path`/body/clock spoof fields do not change the report,
   actor or correction routes; `x-owner-id`/`x-workspace-id` self-asserted
   headers are rejected by the existing w58 guard (400, no report).
4. **Corrupt/missing state fail closed** — malformed JSON and a valid-hex wrong
   digest → `503 context_quality_route/state_corrupt` with only fixed `{error,
   code}`, no report/provenance, no raw JSON/SQLite text and no repair write;
   deleted state row → `503 context_quality_route/state_unavailable`, internal
   state key not echoed; restoring the original row returns `200` again.
5. **In-memory runtime** — `dbPath: ':memory:'` owner gets the real report +
   provenance + limitations + correction routes via the memory branch, non-owner
   403, state row unchanged.
6. **Read-only file proof** — after closing the runtime connection, the helper's
   reader twice returns deep-equal bundles and leaves the DB file bytes (and any
   non-empty WAL bytes) unchanged.
7. **Static wiring guard** — `app.js` line count `16275 < 16277`, helper
   registered exactly once with `now: v7NowFn` / `isOwner: authIsInstanceOwner`,
   no `Date.now`/request-field/file-write code in the helper, and no
   `contextQuality` symbol in `v3-client.js`.

## 5. Limits / not claimed

- **UI F1 is only partially closed — route-only.** The owner server route is now
  reachable from the running app and covered end-to-end. `apps/local-runtime/src/v3-client.js`
  is unchanged: there is still no Context Quality UI panel/copy/client call.
  `SW-396-F1` should be re-labelled "route wired; UI open".
- **Legacy auth-unconfigured runtime:** the handler requires a verified
  `authContext`; when auth is unconfigured the gate does not run and the route
  answers 401 to everyone (intentional fail-closed, same as w429 documented).
  No server-side legacy owner context was synthesized.
- **No current requirements / retrieval observations / coverage** are attached
  (persisted-state-only report); adding server-authoritative observations later
  is outside this slice and must never come from request fields.
- **Corrupt-code whitelist gap (pre-existing w429 file, not edited here):**
  the adapter can also emit `context_quality/invalid_state_digest` when a stored
  digest string is not 64 hex chars. That code is not in
  `STATE_CORRUPT_CODES` in `contextQualityRoute.js`, so that specific malformed-
  digest shape maps to `500 context_quality_route/internal_error` (still fail
  closed, no report) rather than `503 context_quality_route/state_corrupt`.
  Malformed JSON, valid-hex wrong digest, wrong schema, invalid state and a
  missing row all map to 503 (and are tested). A one-line addition of
  `context_quality/invalid_state_digest` to that Set is the recommended follow-up.
- **Inherited adapter limits:** unkeyed SHA-256 state digest and derived content
  hashes, unknown token estimates (0 in the core, provenance says unknown),
  excluded entries only by id, pure route hints, one unlocked read (no snapshot).
  No auto-apply, approval, edit, pin, revoke, expiry, delete or rebuild is
  performed by this route.
- **No new test for legacy auth-unconfigured mode or UI** in this slice.

## 6. Full-suite run (honest accounting)

Command (from `apps/local-runtime`): `node --test test/*.test.js`.
Totals: **2138 tests, 2048 pass, 24 fail, 66 skipped, 0 cancelled** (~247s).
The 7 new W438 tests all passed inside this run.

The 24 failures are not route regressions:

| Failures | Cause | Evidence |
|---|---|---|
| 20 × `v10-r03-synthetic-portfolio-rehearsal.test.js` | Another worker ran the same test file concurrently and removed its shared fixed temp rehearsal directory (`…/shall-v10-r03-sw352-U6L4tv/…`); the tests failed fast with ENOENT on `.git/HEAD` | Reran the file alone afterwards: **20/20 pass** |
| 1 × `v63-runtime-profile.test.js` ("duplicate start must not spawn another local-runtime process") | Other workers' local-runtime test servers were alive in parallel (`ps` showed unrelated worktree servers), so the process-inventory assertion saw an extra pid | Reran the file alone: **3/3 pass** |
| 1 × `v64-owner-migration.test.js` (`fetch failed / ECONNRESET`) | Loopback test-IdP contention while other test suites ran simultaneously | Reran the file alone: **14/14 pass** |
| 1 × `v10-r01-real-source-manifest.test.js` | Committed source-manifest evidence re-hashes to the pre-change tree; `app.js` now differs | Generated evidence snapshot; expected after any tracked source change |
| 1 × `v10-r05-additional-fault-evidence.test.js` | Evidence fingerprint records `app.js` at 995342 bytes; current `app.js` is 996764 bytes (`base 996449` + 315 bytes / 3 lines) | Generated evidence snapshot; expected after any `app.js` change |

The two generated-evidence failures need a Lead/integrator regeneration of
`reports/evidence/v10-r01-real-source-manifest-2026-12-23.json` and
`reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` after the
merge; regenerating them inside a worker branch would conflict with other
workers and is outside this slice. No evidence file was modified.
