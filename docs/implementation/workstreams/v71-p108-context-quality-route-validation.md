# V7.1 P1-08 — independent validation of the wired owner-only Context Quality route

**Status:** **INDEPENDENT_FIXTURE_TESTED — PASS WITH OPEN FINDINGS.** 9/9 new independent tests pass against the real wired `createApp` runtime; 3 findings are open (1 mapping gap + 2 documented/doc-accuracy limits). No source edits.
**Branch:** `swarm/v71-p108-context-quality-route-validation` · **Base:** `91d9f40021a7986120e724acd78ba5da6fb6b57e` (`91d9f400`) · **Worktree:** `.worktrees/worker-446-context-route-validation`
**Task ID:** `SW-446/P1-08/R05` · **Timeline tree:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
**Evidence JSON:** `reports/evidence/v71-p108-context-quality-route-validation-2026-12-23.json`

> **Evidence label:** INDEPENDENT_FIXTURE_TESTED — PASS WITH OPEN FINDINGS. A fresh
> temp runtime (temp SQLite FILE through all 67 migrations, temp dataDir, gated
> loopback test IdP with a verified instance owner and a real signed-in
> non-owner OBSERVER), real HTTP-created context entries and a real prompt
> requirement exercise `GET /api/v1/v7/context/quality` end to end. No provider,
> external network, browser, real owner data or secret was touched (the only
> socket is the loopback test IdP). No source file was changed.

## 1. Scope (exactly three NEW files; no source edits)

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p108-context-quality-route-validation.test.js` | **NEW** — 9 independent `node:test` tests (real temp runtime + real IdP owner/observer + real HTTP context entries + real prompt requirement) |
| `docs/implementation/workstreams/v71-p108-context-quality-route-validation.md` | **NEW** — this independent handoff |
| `reports/evidence/v71-p108-context-quality-route-validation-2026-12-23.json` | **NEW** — this validation's evidence record |

`git diff` is empty; no existing source, test, doc, migration, dependency or
lockfile was modified. No merge, rebase, push or edit outside the worktree.
The validation read (never edited) the w438 route-wiring handoff, the w429 route
handoff, the w396 adapter handoff, and the live sources
`apps/local-runtime/src/contextQualityRoute.js`,
`apps/local-runtime/src/contextQualityAdapter.js`,
`apps/local-runtime/src/v7ContextQualityWiring.js`,
`apps/local-runtime/src/app.js`, `apps/local-runtime/src/contextPrompt.js`,
plus `packages/shall-product/src/contextQuality.js` and
`packages/shall-product/src/contextManager.js`.

## 2. Method

- **Real runtime per test.** `createApp({ dbPath: <temp sqlite FILE>, dataDir: <temp dir>, autoStartScheduler: false, authTestIdp: <loopback IdP>, v7Now: () => clock.now, v7WatchdogTickMs: 0 })`. The SQLite file runs through all **67** migrations. One test uses `dbPath: ':memory:'`.
- **Loopback IdP owner + non-owner observer.** Two synthetic users on the gated loopback IdP. The owner is linked through `AccountMigrationService.issueOwnerProof/prepareLink/completeLink` and signs in via the real `POST /api/v1/auth/google/start` → loopback authorize (302) → `GET /api/v1/auth/google/callback` → `shall_web_session` cookie.
- **Real observer, not just any non-owner.** The second account is linked while still a legacy `org_owner` (the identity-link flow requires that), then downgraded to the documented read-only `observer` role in `users.role`, `org_members.org_role` **and** the normalized `shall_account_membership_roles` rows **before** it signs in. The test proves `GET /api/v1/auth/me` reports `signedIn:true`, `isInstanceOwner:false`, `principal.userId=u_w446_observer`, `principal.roles:['observer']`.
- **Real context entries.** Project created via `POST /api/v1/projects`; `ctx-outdated` (past `reviewAt` + interval), `ctx-missing-topic` (no topic), `ctx-r1-memory` (topic `R1`, conflicting content) created via `POST /api/v1/v7/context/entries` as the owner.
- **Real prompt requirement.** Prompt created via `POST /api/v1/prompts`; requirement `R1` created via `POST /api/v1/prompts/:id/requirements`; the server-authoritative requirement is derived with `promptCurrentRequirements(db, { authorized: true, … })` and asserted (topic `R1`, authorized, owner wording).
- **Requests are in-process `app.request()`** against the real registered route (the only real socket is the loopback IdP during sign-in). The injected app clock is fixed at `2026-12-23T00:00:00.000Z`, so repeated reads are byte-deterministic.
- **Read-only proof.** Whole-`workforce_settings` snapshot + the state row (`value_json`, `updated_at`) + every-table row digest (all columns, sorted rows) before/after owner GETs. `shall_account_sessions` is singled out for the pre-existing auth-gate heartbeat (`last_seen_at`/`idle_expires_at` only). After closing the app DB, the wired helper reader is called twice and DB + WAL bytes are hashed.
- **Spoof/leak probes.** Query parameters (`ownerId`, `owner`, `workspaceId`, `projectId`, `databasePath`, `dbPath`, `now`, `clock`, `method`, `currentRequirements`, `requirements`, `tokenEstimateMode`, `coverage`), `x-database-path`, `x-current-requirements`, `x-owner-id`, `x-workspace-id`, `x-http-method-override`, plus extra-path variants.
- **No secret markers.** Every success/error response is scanned for the synthetic context body/title sentinel, requirement wording sentinel, attacker values, private owner email/name, IdP client id/secret and the temp paths.

## 3. Results (9/9 new tests pass)

| # | Result | What the independent test proves |
|---|---|---|
| T1 | **PASS** | Owner `GET /api/v1/v7/context/quality` → **200**, `cache-control:no-store`, JSON; exact 11-key allowlist; `schema=shall.contextQualityRoute.response.v1`, `version=1`, `route={GET,/api/v1/v7/context/quality}`, `readOnly:true`, `autoApply:false`, actor from the verified session (`userId=bootstrap.owner.id`), adapter `shall.contextQualityAdapter.v1` v1. `report` / `provenance` / `correctionRoutes` **deep-equal** `assessContextQualityFromSqlite(dbPath, {}, { now: clock.now })`. Real `review_overdue` (review) and `missing_topic` (edit) corrections and a 1:1 hint array: hint schema `shall.contextQualityAdapter.routeHint.v1`, same correctionId/action order, all `requiresOwnerAction:true`, `autoApply:false`. No raw content/requirement/identity/path/secret markers; state row + all settings byte-identical; **4 concurrent owner GETs** identical and write nothing. |
| T2 | **PASS** | Real auth matrix: anonymous GET → **401 `auth/not-signed-in`**; signed-in observer GET **and** POST → **403 `authz/route-not-wired`**; forged session cookie → **401 `session/invalid`** (central gate, no report); owner GET → 200. No denial leaks report/provenance/correctionRoutes; denied and owner reads write nothing. `auth/me` independently confirms the observer's `principal.roles=['observer']` and `isInstanceOwner:false`; owner `isInstanceOwner:true`. |
| T3 | **PASS** | Owner POST/PUT/PATCH/DELETE/OPTIONS/HEAD → **405**, `allow: GET`, `cache-control:no-store`, exact `{error,code}` with `code=context_quality_route/method_not_allowed`, no report/provenance/hints; attacker body/path/owner/requirements never echoed; no write. GET after is unchanged; `x-http-method-override: POST` on GET stays 200 and identical. |
| T4 | **PASS** | Query/header spoof ignored: attack query + `x-database-path` + `x-current-requirements` leave `report`, `provenance`, `correctionRoutes` and `actor` **deep-equal** to the plain GET; attacker values never echoed; `currentRequirements` stays `[]`; `provenance.requirements.total=0`. `x-owner-id` alone → **400 `principal/self-asserted-identity`** with no report. `x-workspace-id` alone → **200, ignored** (report identical, value not echoed) — see F3. Path variants `…/quality/`, `…/quality/extra`, `…/qualityx`, `…/context//quality` → **404** with no report. State unchanged. |
| T5 | **PASS** | Corrupt/missing fail closed: malformed JSON, valid-64-hex wrong digest, wrong document schema, and structurally invalid `managerState` (entries array removed, digest recomputed) → **503 `context_quality_route/state_corrupt`**; deleted state row → **503 `context_quality_route/state_unavailable`**. Every error body is exactly `{code,error}`, `cache-control:no-store`, no report/provenance/hints, no raw state/SQL/key/path echo, and **no repair write** (row byte-identical). Restoring the original row returns **200** again. |
| T6 | **PASS (finding F1)** | A persisted digest that is **not 64 hex** makes the adapter emit `context_quality/invalid_state_digest`. At base `91d9f400` (no w444) it is **not** in `STATE_CORRUPT_CODES`, so the route returns **500 `context_quality_route/internal_error`** — still fail closed: exact `{code,error}`, `no-store`, no report/provenance, stored digest never echoed, no write. The test reads the live route source and will expect **503 `state_corrupt`** if the w444 whitelist entry is present. |
| T7 | **PASS** | No writes: after two owner GETs, **every table's full row digest is identical** except the documented `shall_account_sessions.last_seen_at`/`idle_expires_at` auth-gate heartbeat (normalized rows identical); the state row is byte-identical. Then, with the app DB closed, two helper reads give deep-equal bundles and leave the SQLite file **and non-empty WAL bytes** unchanged. |
| T8 | **PASS** | In-memory runtime (`dbPath: ':memory:'`): owner GET → **200**, `provenance.state.digestVerified:true`, real corrections/hints, equals `buildContextQualityBundle(loadPersistedContextState(db).document, {}, { now: clock.now })` for report/provenance/correctionRoutes; no markers; state row unchanged; observer 403, anonymous 401, owner POST 405 + `Allow: GET`. |
| T9 | **PASS** | Static wiring: `registerV7ContextQualityRoute(app, …)` appears exactly once with `now: v7NowFn` / `isOwner: authIsInstanceOwner`; the wiring never invents a clock (`Date.now`/`new Date` absent), reads no request field, has no write API; the route module has no direct sqlite/fs/network import or `fetch`, no wall clock, and registers exactly one `app.all(CONTEXT_QUALITY_ROUTE_PATH)` (not `app.get`); v3-client has no Context Quality UI (route-only). |

## 4. Findings (all open; no source fix in this validation slice)

### F1 — Low — `invalid_state_digest` maps to 500 `internal_error`, not 503 `state_corrupt` (base without w444)

- **Observed:** after setting `doc.digest` to a non-64-hex string, `assessContextQualityFromSqlite` throws code `context_quality/invalid_state_digest`; the live route returns **500 `context_quality_route/internal_error`**.
- **Cause:** `STATE_CORRUPT_CODES` in `apps/local-runtime/src/contextQualityRoute.js` lists `state_invalid_json`, `state_digest_mismatch`, `unsupported_state_schema`, `invalid_state` but **not** `context_quality/invalid_state_digest`. This is the gap already documented in the w438 handoff §5; w444 (corruption-code whitelist) is not merged at this base.
- **Impact:** fail closed (no report/provenance, no write, no echo) but the documented 503 contract does not hold for exactly this malformed-digest shape. 500 is arguably an internal-error classification, not a data leak.
- **Fix direction:** add `'context_quality/invalid_state_digest'` to `STATE_CORRUPT_CODES`. The T6 test checks the live source and automatically expects 503 once that fix is present.

### F2 — Low / documented limitation — HTTP route is persisted-state-only; a real prompt requirement is not observed

- **Observed:** with a real prompt requirement `R1` created through the real prompt-requirements route (`promptCurrentRequirements(..., {authorized:true})` yields 1 record), the owner GET report has `currentRequirements: []`, `ignoredRequirements: []`, `provenance.requirements.total: 0`, no `current_requirement_overrides_memory` contradiction and no `overridden_by_current_requirement` correction. Calling the same adapter **with** `{ currentRequirements: current }` on the same persisted document yields the requirement, the contradiction (`winnerId` = requirement id, entry `ctx-r1-memory`) and that extra correction.
- **Cause:** the wired `createV7ContextQualityReader`/`readQuality()` passes `{}` (no observations) by design; w429 §7 / w438 §5 explicitly document "no current requirements / retrieval observations / coverage are attached".
- **Impact:** the route cannot surface requirement-override contradictions to an owner/UI until a future server-authoritative observation composition is added (never from request fields). Matches the documented scope; not a regression and no requirement text leaks (query-supplied requirements are ignored too).
- **Note:** this is the one place where "real requirements" matters to a report; it is recorded as a limitation/finding so the Lead does not treat the route as closing the requirement-observation part of P1-08.

### F3 — Low / doc accuracy — `x-workspace-id` is not rejected by the w58 guard when sent alone

- **Observed:** `x-owner-id` alone → 400 `principal/self-asserted-identity`; **`x-workspace-id` alone → 200**, but the header is ignored (report/provenance/hints/actor deep-equal to the plain GET and the value is not echoed).
- **Cause:** `SELF_ASSERTED_IDENTITY_HEADERS` in `packages/shall-product/src/accountMigration.js` does not include `x-workspace-id` (workspace is not an identity word). The w438 handoff §2/§4 wording "x-owner-id / x-workspace-id self-asserted headers are rejected (400)" is only true when x-owner-id is also sent (w438's test sent both together).
- **Impact:** no security effect for this route — no request field is an input to the handler (`readQuality()` takes zero args), the report is identical and the value is never echoed. Only the handoff wording is inaccurate.
- **Fix direction:** correct the w438 wording (or add `x-workspace-id` to the guard if a broader policy decision says so — not done here).

## 5. Commands and results

From the worktree root (Node v24.15.0):

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p108-context-quality-route-validation.test.js` | **9 tests · 9 pass · 0 fail** (~1.7 s) |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p108-context-quality-route-validation.test.js apps/local-runtime/test/v7-p108-context-quality-route-wired.test.js apps/local-runtime/test/v7-p108-context-quality-route.test.js apps/local-runtime/test/v7-p108-context-quality-runtime.test.js apps/local-runtime/test/v7-p108-context-quality-adapter.test.js apps/local-runtime/test/v7-p108-context-quality-hints-fix.test.js` | **50 tests · 50 pass · 0 fail** |
| full workspace suite (`npm test`) | **26 workspace summaries · 4306 tests · 4230 pass · 7 fail · 69 skipped · 0 cancelled · exit 1** (~294 s) — 7 pre-existing/environmental failures, see §6; the 9 W446 tests passed inside this run |
| `npm run secret-scan` | **passed: 1849 tracked text files, 0 findings (current tree only), exit 0** — after all three NEW files existed |

## 6. Full suite and secret scan

Command (from worktree root): `npm test` (runs the 26 workspace test scripts).
Totals: **4306 tests · 4230 pass · 7 fail · 69 skipped · 0 cancelled · exit 1** (~294 s).
All **9 W446 tests passed inside this run**, as did all 50 related context-quality tests.

The 7 failures are pre-existing baseline/environmental failures unrelated to this slice (this validation adds only a test + docs; `git diff` is empty):

| Failures | Cause |
|---|---|
| 1 × `v10-r01-real-source-manifest.test.js` | Committed evidence asserts `branch === 'main'`; current branch is `swarm/v71-p108-context-quality-route-validation`. Fails alone (branch). |
| 1 × `v10-r05-additional-fault-evidence.test.js` | Stale `app.js` evidence fingerprint: 996449 vs actual 996764 (w438's route wiring changed `app.js` on this base; w438 reported this failure). |
| 1 × `v10-r05-remaining-fault-scenarios.test.js` | Stale fingerprint of `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json`: 43388 vs 45698 (cascading snapshot mismatch). |
| 1 × `v10-r05-watchdog-quota-validation.test.js` | Stale `app.js` evidence fingerprint: 996449 vs 996764. |
| 3 × `v7-p106-plugin-health-route.test.js` | Expects plugin health status `verified` but gets `available`. Reran alone: `tests 14 · pass 11 · fail 3` — pre-existing at base `91d9f400`, not a concurrency flake and unrelated to Context Quality. |

The full suite touched `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (timestamp churn); it was restored with `git checkout --` before the scoped commit, so only the three NEW files are staged.

Secret scan after all three NEW files existed: `npm run secret-scan` → `secret scan passed: 1849 tracked text files, 0 findings (current tree only)`, exit 0.

## 7. Limits / not claimed

- **No source edit / no merge.** Validation only. The F1/F2/F3 findings are not fixed here; F1 depends on w444.
- **Route-only closure.** The UI (`v3-client.js`) still has no Context Quality surface; this validates the HTTP route only.
- **Persisted-state-only.** No current requirements, retrieval metadata or coverage observations are composed by the wired closure (documented; F2).
- **Auth-mode DB byte proof.** With auth configured, the central auth gate heartbeats `shall_account_sessions.last_seen_at`/`idle_expires_at` on each authenticated request (pre-existing auth behavior, not the route). Therefore the whole-DB table snapshot excludes only that table's row digest and separately proves normalized session rows identical; the route's own state row and every other table are byte/row-identical. The post-close helper reader proves the SQLite file + WAL bytes are read-only.
- **In-process HTTP.** Requests use `app.request()` (no real socket except the loopback IdP); concurrency is 4 in-process GETs. No browser/UI, provider, external network, packaged app or long-running loop was tested.
- **Observer path.** The observer account is created by linking a legacy `org_owner` (the migration identity-link flow's requirement) and then downgraded to `observer` in legacy + normalized role tables before sign-in; `/api/v1/auth/me` confirms the role. This is the real centralized auth path for a read-role observer.
- **Clock.** The app clock is fixed through the injected `v7Now` option; this is the same seam the production wiring uses. No request clock is accepted.
- **Inherited adapter limits** (unkeyed SHA-256 state/content hashes, unknown token estimates, no snapshot lock, pure correction hints) carry through unchanged.
- **Stale existing test title (out of scope, noted by w438):** `v7-p108-context-quality-runtime.test.js` T8 still asserts no runtime route imports the adapter and passes only because `app.js` imports the wiring helper; the title is stale, not this slice.
- **Evidence write.** The full suite may touch `reports/evidence/v64-app-bundle-updater-2026-12-22.json` timestamps; any such unrelated modification is restored before the scoped commit (then only the three NEW files are staged).
