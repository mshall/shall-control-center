# V7.1 P1-08 — SW-458 independent validation of the WIRED project-health GET route

> **Status:** **VALIDATED_WITH_OPEN_FINDINGS · INDEPENDENT_FIXTURE_TESTED** — validation only; **no source edits**. **16 new tests pass** against the real temp `createApp` runtime (real SQLite through all 67 migrations, temp dataDir, loopback test IdP, real first-party sessions) and `:memory:`. No new authorization bypass or write defect was found in the w445 wiring. Carried **F1–F4** remain open; F3 and F4 were re-reproduced through the wired runtime, F1/F2 only at the framework-free handler boundary (not reachable through the createApp wiring). **G1 (route unwired) is closed** by w445.
> **Task ID:** SW-458/P1-08/R05 · **Branch:** `swarm/v71-p108-project-health-route-wired-validation` · **Base:** `1bd748179257a4cf551bd5b95306c1d8ffc61ec1`
> **Worktree:** `.worktrees/worker-458-project-health-wire-audit` · **Worker:** `w458-project-health-wire-audit`
> **Timeline task:** SW-458/P1-08/R05 · **Tree:** `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0 · darwin arm64
> **Labels:** VALIDATION_ONLY · INDEPENDENT_FIXTURE_TESTED · TEMP_SQLITE · SYNTHETIC · READ_ONLY · FINDINGS_OPEN
>
> **Headline:** the real wired route at base `1bd74817` honours the project-read contract end-to-end: owner and observer 200 with the real adapter report on the injected `v7NowFn`; signed-out/invalid/revoked session 401 before authz; same-tenant non-member, foreign owner, foreign project and missing id are indistinguishable 404 with no report; no-read role, archived project and archived workspace 403; an explicit w58 project read share grants a non-member 200 and revoking it returns 404; authorized POST/PUT/PATCH/DELETE/OPTIONS/HEAD are 405 + `Allow: GET`; 15 spoof inputs change nothing; URI-encoded ids match the gate and handler with one decode; `:memory:` and file branches both work; corrupt state is 503 with no repair and missing file 503. **Every table except the auth session heartbeat columns is byte-identical across reads/denials; the read-only reader leaves DB/WAL data bytes unchanged.**

## 1. Scope — three NEW files only, zero source edits

| File | What it is |
|---|---|
| `apps/local-runtime/test/v7-p108-project-health-route-wired-validation.test.js` | **NEW** — 16 independent `node:test` cases over the real `createApp` runtime: temp SQLite through 67 migrations (and `:memory:`), temp dataDir, loopback IdP with four real first-party sessions, real `principalAuthz` gate and handler, real adapter reader, whole-table snapshot minus the session heartbeat, byte proof, carried F1–F4 probes. |
| `docs/implementation/workstreams/v71-p108-project-health-route-wired-validation.md` | **NEW** — this validation record. |
| `reports/evidence/v71-p108-project-health-route-wired-validation-2026-12-23.json` | **NEW** — machine-readable evidence: counts, source SHAs, observations, findings, limits, verification. |

**No other file is edited.** No edits to `app.js`, `v7ProjectHealthWiring.js`, `projectHealthRoute.js`, `projectHealthAdapter.js`, `projectHealth.js`, `principalAuthorization.js`, existing w445/w431/w447 tests or docs, manifests or lockfiles. The full-suite side effect `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was restored with `git checkout --` and is not part of the commit.

Read-only reviewed: `apps/local-runtime/src/v7ProjectHealthWiring.js` (full, 82 lines), `apps/local-runtime/src/projectHealthRoute.js` (gate/authorize/validate/result paths, 610 lines), `apps/local-runtime/src/app.js` central gate + registration, `apps/local-runtime/src/projectHealthAdapter.js` (reader/provenance), `packages/shall-product/src/principalAuthorization.js` (authorize/check, share grants, workspace lifecycle), and the owner docs `v71-p108-project-health-route-wired.md` (w445), `v71-p108-project-health-route.md` (w431), `v71-p108-project-health-route-audit.md` (w447).

## 2. Method — real wired app, independent fixtures

| Area | How (all synthetic, under `os.tmpdir()`; one loopback IdP socket only) | Result |
|---|---|---|
| Runtime | real `createApp({ dbPath, dataDir, autoStartScheduler:false, authTestIdp:provider, v7Now:()=>clock.now, v7HostResourceFacts:()=>({}), v7WatchdogTickMs:0 })`; temp dir `shall-w458-p108-wired-*` | real app, real routes, real gate, real handler |
| Schema | `db.prepare('SELECT COUNT(*) FROM schema_migrations')` = **67**; `PRAGMA foreign_key_check` empty; `PRAGMA integrity_check` = ok | 67 migrations on file and `:memory:` |
| Sessions | `startLoopbackTestIdentityProvider` + real `/api/v1/auth/google/start` → IdP authorize (loopback 127.0.0.1) → callback → real `shall_web_session` cookie; `linkIdentity` via `AccountMigrationService` | 4 real sessions: owner, observer (normalized `observer` role), same-tenant other-org owner (non-member), foreign-tenant owner |
| HTTP | in-process `app.request('http://localhost…')` with the real cookie; no listener for the app; the only socket is the loopback test IdP authorize URL | 16 cases below |
| Authz | real central gate (`authGateAuthorizeRequest` → `authorizeProjectHealthGate` → `principalAuthz.authorize`) plus handler `principalAuthz.check`; real `shall_account_memberships` / `shall_account_membership_roles` / project status / `workspace_lifecycle_v1` / `shall_resource_shares` rows | 200/401/403/404 matrix |
| Reader | real `assessProjectHealthFromSqlite(dbPath, projectId, {now})` for files; real `buildProjectHealthBundle(loadProjectHealthSources(db, projectId), {now})` for `:memory:` | report/provenance deep-equal the adapter; digest recomputes |
| Clock | injected `v7Now` (counted via the runtime object); +2h changes `evaluatedAt` and the expected adapter digest | one clock authority |
| Read-only snapshot | all non-`sqlite_%` tables, every row, count + SHA; ONLY `shall_account_sessions.last_seen_at` / `idle_expires_at` removed (the pre-existing auth gate slides those on every authenticated request) | unchanged across 200s, denials, 503s and clock errors |
| Byte proof | after `runtime.db.close()`: main DB SHA + WAL data SHA before/after two direct wired-reader reads | DB bytes + WAL data unchanged; repeated reads stable |
| Corrupt/absent | invalid JSON in `v7.lifecycle.integration.state` (file and memory); `workspace_lifecycle_v1` invalid JSON; rename the SQLite file while the runtime handle is open | 503 `state_corrupt`; 403 fail closed; 503 `state_unavailable` |
| Carry-over probes | `createProjectHealthRouteHandler` called directly with real adapter bundles for F1/F2; persisted project labels for F4; out-of-range clock for F3 | F1–F4 still reproduce (see §4) |

## 3. Observed facts

### 3.1 Real fixture / migrations / sessions

- Real `createApp` runtime on a temp SQLite file; **67** `schema_migrations` rows; `PRAGMA integrity_check` = `ok`; `PRAGMA foreign_key_check` = `[]`; temp `dataDir` with `runtime.sqlite` (+ WAL/SHM), `attachments/`, `v7-remote-control.replay-seed`.
- Exactly **4** live `shall_account_sessions` rows after the four loopback-IdP sign-ins (one per linked identity). `/api/v1/auth/me` is 200 for owner and observer; the observer's normalized membership role set is exactly `['observer']`.
- The fixture's foreign tenant/org/workspace/project exists; the foreign owner reads it 200 while the same-tenant non-member is 404.

### 3.2 Owner + observer 200 fidelity / clock / snapshot

- Success body has exactly the 10-key route allowlist (`actor`, `adapter`, `limitations`, `projectId`, `provenance`, `readOnly`, `report`, `route`, `schema`, `version`), `schema: shall.projectHealthRoute.response.v1`, `version: 1`, `route.path: /api/v1/v7/projects/:projectId/health`, `readOnly: true`, `cache-control: no-store`.
- `actor.source:'verified_session'`, `actor.userId`/`accountId` from the server-resolved session; observer's actor is the observer (not the owner). Owner and observer reports are deep-equal and share the same digest.
- `body.report` and `body.provenance` deep-equal `assessProjectHealthFromSqlite(dbPath, projectId, { now: iso(clock.now) })`; `digestProjectHealth(body.report) === body.report.digest`; `report.project.id === projectId`.
- `report.evaluatedAt === iso(clock.now)`; moving the injected clock +2h moves `evaluatedAt`, changes the digest, and the response again deep-equals the adapter; the request never supplies a clock value.
- **No writes:** canonical whole-table snapshot (all tables, all rows, count + SHA, minus only the two session heartbeat columns) is identical before/after owner GET, observer GET and the clock-moved GET. No dataDir file is added or removed by the GETs. (The auth gate's `resolveSession` updates only `shall_account_sessions.last_seen_at` / `idle_expires_at`.)

### 3.3 Auth / authorization matrix (all through the real gate)

| Subject / action | Observed |
|---|---|
| signed-out `GET` | **401** `auth/not-signed-in`, body keys exactly `code,error`, no report, `cache-control: no-store` |
| signed-out `POST` | **401** (the session gate precedes the handler 405) |
| forged `shall_web_session` cookie | **401**, no report |
| observer session revoked in `shall_account_sessions` | **401** with the previously-200 cookie; restoring `revoked_at = NULL` → **200** |
| owner `GET`, observer `GET` | **200** (see §3.2) |
| same-tenant non-member `GET` owner project | **404** `authz/not-found`, no report |
| foreign-tenant owner `GET` owner project | **404**, body byte-identical to the non-member body |
| instance owner reading the foreign project | **404** `authz/not-found` (owner is not a wildcard) |
| observer reading the foreign project | **404** `authz/not-found` |
| missing project id | **404** `authz/not-found` |
| observer role changed to `billing_auditor` (no read) | **403** `authz/forbidden`, `details.action:'read'`; restore `observer` → **200** |
| project `status='archived'` | **403** `authz/resource-archived`; restore active → **200** |
| workspace `workspace_lifecycle_v1` archived marker | **403** `authz/resource-archived` at the gate (before handler/reader); restore → **200** |
| explicit `shall_resource_shares` project `read` grant to the non-member | **200** with the non-member actor; `revoked_at` set → **404** |
| owner/observer `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS` | **405** `project_health_route/method_not_allowed`, `allow: GET`, `cache-control: no-store`, no report; request body not echoed |
| owner `HEAD` | **405** + `allow: GET` (not treated as GET; no body) |
| non-member `POST` | **404** `authz/not-found` (authz precedes the handler 405) |

- Denial bodies from the central w58 gate are `{ error, code, details: { type:'project', id:<path-supplied id>[, action:'read'] } }`. The only id present is the id the caller already put in the path; no other project/user/owner id is echoed. This is the gate's own shape (acknowledged in w445 §5), not the handler's two-key `{error, code}`. No report/provenance on any denial; `cache-control: no-store` checked on the sampled denials.
- **Spoof ignored:** a spoof query (`ownerId`, `userId`, `accountId`, `role`, `isOwner`, `projectId`, `databasePath`, `now`, `evaluatedAt`) plus non-identity headers (`x-database-path`, `x-project-id`, `x-actor`) changes nothing: owner report deep-equals the plain GET; an observer claiming the owner's ids still returns the observer actor; a non-member with the same inputs stays 404. **5 self-asserted identity headers** (`x-owner-id`, `x-user-id`, `x-account-id`, `x-shall-role`, `x-principal`) are rejected by the pre-existing app-wide guard with **400 `principal/self-asserted-identity`**, before the route, and the sentinel value never appears in the response.

### 3.4 Auth-gate path matching — encoded ids and near-miss shapes

- Real projects whose ids need encoding were inserted and fetched with `encodeURIComponent`: `p w458 space`, `p%w458 pct`, `p+w458 plus`, `p#w458 hash`, `p?w458 query`, `p&w458 amp`, `pé w458`. For every id: **owner 200**, **observer 200**, **non-member 404**; success `body.projectId === id` (one decode reaches the handler and the gate's `{type:'project', id, action:'read'}` agrees). A `%25` id (`p%w458 pct`) round-trips through Hono's preserved-percent path decoding and `decodeURIComponent` without double-decoding drift.
- A percent-encoded health literal (`…/%68ealth`) is decoded by Hono to the same path: owner **200**, non-member **404** (gate and handler both see the decoded path).
- An encoded slash in the id (`/api/v1/v7/projects/p%2Fw458/health`) reaches the gate's single decode as id `p/w458` (no such project): owner **404** `authz/not-found`, non-member **404**, no report. The gate's 404 precedes the handler's id validation (the handler would answer 400 `invalid_project_id`), i.e. denied callers never reach the parser.
- Near-miss shapes never return 200 and never serve a report to a non-member: trailing slash, `/health/x`, double slash before/after the id, uppercase `/HEALTH`, `/healthz`, `/%2e%2e/health`, `/../health` (owner 404 and non-member 403 `authz/route-not-wired` where the URL-normalised path no longer matches the health route). The gate's exact-shape regex is consistent with Hono's route matching.

### 3.5 Corrupt / unavailable state (file and `:memory:`)

- `v7.lifecycle.integration.state` set to invalid JSON → owner **503 `project_health_route/state_corrupt`** on both the file and `:memory:` runtimes, `cache-control: no-store`, no report/provenance, no raw JSON/sqlite/path text. The stored value is unchanged after the request (no repair), and the whole-table snapshot (minus heartbeat) is unchanged; deleting it → **200**.
- Invalid `workspace_lifecycle_v1` JSON is read by the central w58 gate itself: **403 `authz/resource-archived`** fail-closed before the handler/reader (not a 503); restoring it → **200**.
- Renaming the SQLite file while the runtime handle is open → **503 `project_health_route/state_unavailable`** (reader opens by path, read-only), no path echo; restoring → **200**.
- `:memory:` uses `loadProjectHealthSources(db, projectId)` + `buildProjectHealthBundle(…, {now})` on the open handle; owner/observer 200, report/provenance deep-equal that direct bundle, non-member 404, no business-table writes, corrupt state 503.

### 3.6 Read-only bytes

- After an authenticated HTTP 200, `runtime.db.close()`, then two reads through the wired `createV7ProjectHealthReader({ databasePath, db:null })`: returns deep-equal bundles equal to the direct adapter report; **main SQLite file SHA is unchanged** and **WAL data bytes are unchanged** (no frames added). A read-only open of a WAL-mode DB after close can create an empty `-wal` and the shared-memory `-shm`; those carry no durable DB data, and no other file appears.
- The snapshot proof covers logical writes; the byte proof covers the read-only reader after the writer connection is closed. Authenticated HTTP cannot leave the whole file byte-identical because the pre-existing auth gate's session heartbeat is a WAL write; that is the only mutation.

### 3.7 Content safety

- A normal 200 contains none of the temp dataDir path, `dbPath`, `/Users/`, or `ghp_`; the real evaluator applies redaction.
- A persisted `/Users/w458-private/leaked-label` project name → **500 `project_health_route/unsafe_response`**, no report, no path text, `cache-control: no-store`.
- A persisted credential-shaped project label `project ghp_W458SyntheticSecretToken1234` is **redacted by the real evaluator** → **200** with `report.project.name = "project [REDACTED]"`; the token never appears in the response (not a 500).
- **F4 (open, carried):** persisted labels `/workspace/w458-private/persisted-label`, `D:/data/w458-private/persisted-label`, `~/private-folder/w458-private`, `file:/w458-private/persisted-label` are **served 200 and echoed** in `report.project.name` through the real reader and wired runtime; `digestProjectHealth(report)` still matches. The route's fixed `UNSAFE_PATTERNS` root list does not cover these forms.

## 4. Findings

### 4.1 Carried findings from w447 (still OPEN — not fixed by w445/w458)

| ID | Severity | Status in this validation | Finding | Evidence |
|---|---|---|---|---|
| **F1** | Medium (defense-in-depth) | **OPEN — reproduced at the framework-free handler boundary only** | The handler's bundle validator format-checks the 64-hex digest but never recomputes `digestProjectHealth(report)`. A tampered report that keeps the original digest is served 200; the served digest no longer matches the report. | w458 test `FINDING F1/F2 (open)…`: real adapter bundle with `report.status` flipped → handler 200, `digestProjectHealth(body.report) !== body.report.digest`. Not reachable through the wired `createApp`: the reader is the real adapter, and HTTP 200 recomputes its digest and binds `report.project.id`/`provenance.projectId` to the path id (positive checks in the same test). |
| **F2** | Medium (defense-in-depth) | **OPEN — reproduced at the framework-free handler boundary only** | The handler does not bind the bundle to the path `projectId`: another project's real bundle is served 200 under the authorized path id (`body.projectId = path id`, `report.project.id`/`provenance.projectId = other id`). | w458 test `FINDING F1/F2 (open)…`: `projectTwo` bundle served for `projectOne` → 200, report/provenance point at `projectTwo`. Not reachable through wired `createApp` (real reader selects the requested project; HTTP 200 asserts both ids equal the path id). |
| **F3** | Low (error classification; fail-closed) | **OPEN — reproduced through the real wired runtime** | An out-of-range finite numeric injected clock (`8_640_000_000_000_001`, `1e20`) yields **500 `project_health_route/internal_error`**, not the documented `invalid_configuration`; `new Date(ms).toISOString()` throws `RangeError` outside the inner clock guard. An invalid clock *string* is correctly 500 `invalid_configuration`. Restoring the clock → 200. | w458 test `FINDING F3 (open) through the wired runtime…`; no report; `cache-control: no-store`; snapshot minus heartbeat unchanged. |
| **F4** | Medium (defense-in-depth path policy) | **OPEN — reproduced through the real wired runtime** | The fixed unsafe-content scan misses path forms outside its root list: persisted project labels `/workspace/…`, `D:/…`, `~/…`, `file:/…` are accepted **200** and echoed in `report.project.name`. `/Users/…` is correctly withheld **500**. | w458 test `content safety…`; four persisted labels through the real reader/runtime. |

- No new authorization-bypass, write, or leak finding was found in the w445 wiring. **G1 (route unwired) is CLOSED**: real `createApp` HTTP now serves the health route and enforces project-read authz.
- Suggested fixes (not applied; separate owner task): F1 recompute/compare `digestProjectHealth(report)`; F2 require `report.project.id === projectId` and `provenance.projectId === projectId`; F3 validate the finite-ms range inside `injectedNowIso` → `invalid_configuration`; F4 widen the path policy (or explicitly document the exact root list and persisted-label caveat).

### 4.2 Non-defect observations / documentation nuances

- **O1 — gate denial body includes `details`.** The real w58 gate emits `{error, code, details:{type:'project', id:<path id>[, action:'read']}}` for 403/404, so the w445 contract shorthand `{error, code}` (and "no project id") is only exactly true for the handler-level routes, not the gate branch. Only the caller-supplied path id is echoed; no report or other id. w445 §5 acknowledges "the gate's own shape".
- **O2 — encoded-slash id is a 404, not a 400.** Because the central gate authorizes the decoded segment before the handler's `normalizeProjectId`, `/api/v1/v7/projects/p%2Fw458/health` (nonexistent `p/w458`) returns the gate's 404 `authz/not-found` to an authorized owner rather than the handler's 400 `invalid_project_id`. No report/bypass; fail closed.
- **O3 — corrupt `workspace_lifecycle_v1` is 403, not 503.** It is consumed by the w58 gate as archived state and fails closed with `authz/resource-archived` before the reader. Health-evidence corruption (`v7.lifecycle.integration.state`) is the 503 `state_corrupt` path (file and memory).
- **O4 — read-only open sidecars.** Opening a closed WAL-mode SQLite file `{readOnly:true}` can create an empty `-wal` and the shared-memory `-shm`. No durable DB/WAL data byte changes; the DB file SHA is identical.

## 5. New tests — 16 cases

Command: `node --test --test-reporter=spec apps/local-runtime/test/v7-p108-project-health-route-wired-validation.test.js` → **16 tests · 16 pass · 0 fail · 0 skipped**, exit 0 (~21.3 s).

1. fixture: real `createApp` temp SQLite/dataDir, 67 migrations, integrity/foreign keys, 4 real loopback-IdP sessions, observer role, `/api/v1/auth/me`, foreign project control.
2. owner + observer 200 fidelity, adapter deep-equal, digest recompute, injected clock (+2h), whole-table snapshot minus session heartbeat unchanged, no new dataDir file.
3. signed-out / forged-cookie / revoked-session 401 before authz; anonymous POST 401 not 405; restore.
4. membership matrix: owner/observer 200; same-tenant non-member + foreign owner 404 byte-identical; owner/observer foreign project 404; missing 404; no report; denial snapshot unchanged.
5. role without read → 403, archived project → 403, archived workspace → 403; each restore → 200.
6. explicit w58 project read share → non-member 200; revoke → 404.
7. non-GET → 405 + `Allow: GET` (POST/PUT/PATCH/DELETE/OPTIONS/HEAD); signed-out POST 401; non-member POST 404; body spoof not echoed.
8. query + non-identity header spoof ignored; observer stays observer; non-member 404; 5 self-asserted identity headers → 400 guard, no report.
9. URI-encoded ids (space/%/+/#/?/&/unicode) match gate+handler with one decode → owner/observer 200, non-member 404; `%68ealth`; encoded slash → gate 404; near-miss paths never 200/report.
10. `:memory:`: 67 migrations, owner/observer 200 deep-equal `buildProjectHealthBundle(loadProjectHealthSources(...))`, non-member 404, corrupt state 503, snapshot unchanged.
11. file corrupt integration state → 503 no repair/leak/snapshot change; corrupt `workspace_lifecycle_v1` → 403 fail closed; missing SQLite file → 503 `state_unavailable`; restore → 200.
12. read-only helper after `db.close()`: two reads stable, equal adapter, DB SHA + WAL data unchanged; only empty `-wal`/`-shm` sidecars may appear.
13. content safety: normal 200 no dataDir/path/`/Users/`/`ghp_`; `/Users` label → 500; `ghp_` label redacted (200 `[REDACTED]`, no token); **F4** four persisted path forms → 200 echoed (open).
14. **F3**: out-of-range finite clock → 500 internal_error (not invalid_configuration); invalid string → invalid_configuration; restore 200; snapshot unchanged.
15. **F1/F2**: tampered digest / cross-project bundle at the handler boundary; wired HTTP 200 positive digest + project binding.
16. wiring guard: app.js **16276 < 16277** lines, one registration after `const v7NowFn`, one gate branch before the owner fallthrough, helper read-only real-adapter composition, no UI `projectHealth` reference.

## 6. Verification (final)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-p108-project-health-route-wired-validation.test.js` | **16 tests · 16 pass · 0 fail · 0 skipped**, exit 0 (21.3 s) |
| focused suite: new file + w445 wired + w431 route + adapter + w447 validation (`node --test --test-concurrency=2 …`) | **79 tests · 79 pass · 0 fail · 0 skipped**, exit 0 (125.4 s) — 16 + 9 + 16 + 19 + 19 |
| local-runtime package: `node --test --test-concurrency=2 test/*.test.js` (from `apps/local-runtime`) | **2316 tests · 2245 pass · 3 fail · 68 skipped · 0 cancelled**, exit 1; all 16 W458 tests passed inside the run; 3 failures pre-existing/unrelated (below) |
| full repo: `npm test` (26 workspaces) | **exit 1 — 4407 tests · 4333 pass · 4 fail · 70 skipped · 0 cancelled**; all 16 W458 tests passed inside the run; 3 pre-existing evidence failures + 1 concurrency flake (below) |
| `node scripts/secret-scan.mjs` | **passed: 1879 tracked text files, 0 findings (current tree only)**, exit 0 (all three NEW files staged) |
| `git status --short` / `git diff --cached --check` | **three NEW files only (staged); no other tracked change; whitespace check clean**; scoped commit created after this record on `swarm/v71-p108-project-health-route-wired-validation` (SHA reported to lead) |

### 6.1 Package-suite failures (all unrelated to this slice; reproducible standalone)

- `v10-r01-real-source-manifest.test.js:390` — "main-generated evidence must be checked on that main branch": this validation runs on `swarm/v71-p108-project-health-route-wired-validation`, while the committed evidence expects `main` (same class as w447).
- `v10-r05-additional-fault-evidence.test.js:1006` and `v10-r05-watchdog-quota-validation.test.js:689` — recorded `referencedFileFingerprints` byte count **44741** vs live `packages/shall-execute/src/runWatchdog.js` **45018**; the file is untouched by this slice and `git show HEAD:packages/shall-execute/src/runWatchdog.js | wc -c` = 45018 = live, so the stored evidence is stale at base. Re-ran the three files standalone: 27 tests, 24 pass, 3 fail (same three).
- All 16 new tests passed in this package run; no new failure was introduced. The suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a side effect; restored with `git checkout --` before staging.

### 6.2 Full-repo run (`npm test`, 26 workspaces) — exit 1

- **Totals: 4407 tests · 4333 pass · 4 fail · 70 skipped · 0 cancelled.** All 16 W458 tests passed inside this run too. Every workspace reported; only `@shall/local-runtime` had failures.
- The same three stale-evidence failures as §6.1 (branch-name `main` expectation; two `runWatchdog.js` fingerprint 44741-vs-45018 assertions).
- 1 concurrency flake: `v64-owner-migration.test.js:492` failed inside the full run with `TypeError: fetch failed` / `ECONNRESET`; standalone rerun **14/14 pass** (6.7 s). Same class w447 saw on that file.
- No file of this slice is involved in any failure; full run side effect restored with `git checkout -- reports/evidence/v64-app-bundle-updater-2026-12-22.json`.

## 7. Limits of this validation

1. **Synthetic only**: temp SQLite with real migrations, synthetic tenants/orgs/users/accounts/memberships/roles/projects, four loopback-IdP synthetic users; no live Google/provider, browser, real owner data, production exposure or secrets. Temp dirs removed in `withRuntime` `finally`.
2. **No source changes; F1–F4 remain OPEN.** F1/F2 are reproduced at the framework-free handler boundary only (createApp has no reader-injection seam, and the wired real adapter computes the digest and selects the requested project); F3/F4 are reproduced through the wired runtime. No fix is attempted or claimed.
3. **HTTP is in-process** (`app.request`) with real cookies/session rows; the only socket is the loopback test IdP. No listening app port, CSRF/origin/cross-site or real network round trip, rate limit, concurrency or load test is exercised.
4. **Read-only proof** is a canonical whole-table row snapshot plus DB file SHA/WAL-data SHA after closing the writer; not a kernel syscall audit. The auth gate's session-heartbeat UPDATE is expected and excluded by column; authenticated HTTP therefore does not leave the whole SQLite file byte-identical.
5. **Baseline**: all results are at base `1bd74817` in this worktree; line numbers/hashes can drift after fixes. Full-suite failures/skips are pre-existing/environmental and were not fixed or suppressed.
6. **Not re-tested**: all 19 w431 handler cases from w447, broader w58 share matrix beyond one read grant/revoke, audio/browser/UI (out of scope), and the legacy auth-unconfigured 401-to-everyone mode.

## 8. Handoff

- Lead/integrator may merge this slice as evidence-only (three NEW files); it changes no runtime behaviour, wiring, migration or existing test.
- Recommended follow-ups (separate owner task, not done here): harden `isValidAdapterBundle` per F1/F2, normalize out-of-range clocks per F3, widen/document the path policy per F4. Re-run this validation after a fix (the F3/F4 tests assert current behaviour and will fail when fixed, requiring an evidence refresh).
- G1 is closed by w445; the real `createApp` route is exercised end-to-end by the 16 new cases. Base commit `1bd748179257a4cf551bd5b95306c1d8ffc61ec1`; validation commit SHA is reported to the lead and is the tip of `swarm/v71-p108-project-health-route-wired-validation`.
