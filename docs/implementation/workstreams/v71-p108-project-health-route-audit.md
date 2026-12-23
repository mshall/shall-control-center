# V7.1 P1-08 — SW-447/P1-08/R05 independent validation of the project health GET route

> **Status:** **VALIDATED_WITH_OPEN_FINDINGS · FIXTURE_TESTED** — independent validation only; **no source edits**. **19 new tests pass**; related project-health suite **54/54 pass**; full suite, secret scan and scoped commit results in §5.
> **Task ID:** SW-447/P1-08/R05 · **Branch:** `swarm/v71-p108-project-health-route-validation` · **Base:** `f93819de2390dc5cc11f65ae9d0e21d1361eab31`
> **Worktree:** `.worktrees/worker-447-project-health-route-audit` · **Worker:** `w447-project-health-route-audit`
> **Timeline task:** SW-447/P1-08/R05 · **Tree:** `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0 · darwin arm64
> **Labels:** VALIDATION_ONLY · INDEPENDENT_FIXTURE_TESTED · TEMP_SQLITE · SYNTHETIC · READ_ONLY · FINDINGS_OPEN
>
> **Headline:** the real route handler at base `f93819de` passes the required contract with a real 67-migration temp SQLite, real project/membership/role rows and frozen fake verified-session contexts: 401 before authz; authz → clock → reader ordering with zero reader calls on 401/403/404/405/400; owner + observer 200; non-member/other-org/foreign/missing project identical 404; role-without-read 403; revoked membership 404; archived workspace/project and suspended account 403; malformed bundle/digest 500 `invalid_reader_result`; fixed 503/500 mapping; baseline response carries no stored prose, paths or secrets; read-only bytes unchanged; exactly one injected clock call per authorized request; in-process Hono registration works. **Four open findings (F1–F4)** are recorded and **not fixed**: report content is not bound to its digest, the bundle is not bound to the path `projectId`, an out-of-range finite numeric clock is classified `internal_error`, and the path safety net misses several absolute-path forms.

## 1. Scope — three NEW files only, zero source edits

| File | What it is |
|---|---|
| `apps/local-runtime/test/v7-p108-project-health-route-validation.test.js` | **NEW** — 19 independent `node:test` cases over the real route module, real membership authorizer and real adapter reader against temp SQLite with synthetic rows; F1–F4 tests assert current (unfixed) behaviour. |
| `docs/implementation/workstreams/v71-p108-project-health-route-audit.md` | **NEW** — this validation record (method, observed facts, findings, gaps, verification, limits). |
| `reports/evidence/v71-p108-project-health-route-validation-2026-12-23.json` | **NEW** — machine-readable evidence: counts, source SHAs, findings, limits, verification. |

**No other file is edited.** No edits to `projectHealthRoute.js`, `projectHealthAdapter.js`, `projectHealth.js`, `principalAuthorization.js`, `workspaceLifecycle.js`, `app.js`, existing tests, docs, manifests or lockfiles. The scoped commit adds only the three new files above; the full-suite side effect on `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was reverted and is not committed.

Read-only reviewed: `apps/local-runtime/src/projectHealthRoute.js` (full, 610 lines), `apps/local-runtime/src/projectHealthAdapter.js` (export surface, `assessProjectHealthFromSqlite` at 1113, provenance at 1032), `packages/shall-product/src/projectHealth.js` (`digestProjectHealth` at 1670), `packages/shall-product/src/principalAuthorization.js` (`AUTHZ_ROLE_ACTIONS`, `roleCan` at 99), `packages/shall-product/src/workspaceLifecycle.js` (`WORKSPACE_LIFECYCLE_STATE_KEY`), the owner docs `v71-p108-project-health-route.md` / `v71-p108-project-health-adapter.md` and the owner tests `v7-p108-project-health-route.test.js` / `v7-p108-project-health-adapter.test.js`.

## 2. Method — independent fixtures, real route, real membership rows

| Area | How (all synthetic, under `os.tmpdir()`; no app server socket, network, IdP, cookie, provider or real owner data) | Result |
|---|---|---|
| Real schema | fresh temp `health.sqlite`; `migrate()` applies **67** real SQL migrations (0001→0067); WAL set for migration then `PRAGMA journal_mode = DELETE`; `schema_migrations` 67 rows; `PRAGMA foreign_key_check` empty; directory holds only `health.sqlite`; read-only `DatabaseSync` refuses `UPDATE` | **67 migrations; DELETE; no sidecars; write refused** |
| Real project/membership rows | synthetic tenants (2) / orgs (3) / workspaces (3) / users (6) / `shall_accounts` (6) / `shall_account_memberships` (5) / `shall_account_membership_roles` (5) / projects (3) / repository / prompt run / verification run + finding / proactive finding | mapped matrix below |
| Auth contexts | **deep-frozen fake verified-session objects** in the central gate shape `{kind:'session', principal:{accountId,userId,tenantId,status:'active',displayName,email,...}, session:{id,accountId,revokedAt:null}}`; 14 missing/malformed variants for 401 | accepted 200 / rejected 401 as tabled |
| Authorizer | **real `createProjectMembershipAuthorizer({ db })`** over a `new DatabaseSync(path, { readOnly: true })` handle; re-reads project/user/account/membership/role rows and `workspace_lifecycle_v1` on every call (no cache) | 200/403/404 rows below |
| Reader | **real `assessProjectHealthFromSqlite(path, projectId, { now })`** (opens the file `{ readOnly: true }`, SELECT-only); deliberately injected malformed/tampered bundles and thrown errors only in the negative tests | real 200 report; rejects as tabled |
| Injected clock | fake `now()` counted by a wrapper (`Date`, epoch-ms, UTC ISO and zone-qualified ISO forms tested); request-supplied `now`/`evaluatedAt` are ignored | **1 call** per authorized request |
| Ordering spy | wrappers push `authorize` / `now` / `read` into an `events` array and keep call counters; success order asserted exactly `authorize → now → read` | denials: reader 0, clock 0 |
| HTTP | in-process `Hono` `app.request()` through `registerProjectHealthRoute` (no listening socket) | 200 / 401 / 404 / 405 + `Allow: GET` / router 404 |
| Read-only bytes | `readdirSync` + SHA-256 of every file in the temp dir before and after two 200 reads and after denial matrices; three-request budget assertions | **identical listing + hashes; only `health.sqlite`** |

## 3. Observed facts

### 3.1 Authentication + authorization order

- Order on success: `['authorize', 'now', 'read']`; two owner/observer requests produce `authorize, now, read, authorize, now, read` with authorizer 2 / clock 2 / reader 2 and reader args exactly `{ now: '2026-12-23T10:00:00.000Z' }`.
- **401 (14 contexts)** — missing `authContext` (undefined/null) → `auth/not-signed-in`; non-object, wrong `kind` (`legacy-bootstrap`), `principal:null`, `session:null`, empty/whitespace `userId`, empty `accountId`, `principal.status:'suspended'`, `session.accountId` mismatch and `session.revokedAt` present → `auth/invalid-context`; `cache-control: no-store`; body keys exactly `code,error`. **authorize 0, clock 0, reader 0.**
- **Auth before method:** missing auth + `POST` → **401** (not 405). Authenticated POST + malformed id → **405** (method before id). 14+1 auth-invalid requests never invoked the authorizer.
- **403/404:** authorizer ran once, clock 0, reader 0. After the six 404 denials and the 403 no-read denial, counts were authorizer 10 / clock 2 / reader 2 (only the two prior 200s).
- **405 (6 methods: POST, PUT, PATCH, DELETE, HEAD, OPTIONS):** `project_health_route/method_not_allowed`, `allow: GET`, `cache-control: no-store`, no authorize/clock/reader.
- **400 (16 ids: undefined, null, '', ' ', padded, `p/health`, backslash, `../`, `.`, `..`, 161 chars, NUL, newline, 42, {}):** `project_health_route/invalid_project_id`, no authorize/clock/reader. Exactly 160-char id is not among the rejected (syntax cap is `>` 160).

### 3.2 Membership / role / lifecycle matrix (real rows, same handler instance)

| Subject | Authorizer result | HTTP |
|---|---|---|
| active `org_owner` membership in project org | allowed | **200** |
| active `observer` membership in project org (`roleCan('observer','read')`) | allowed | **200** |
| active membership with role `guest_contractor` (not a built-in role → no read grant) | deny | **403** `authz/forbidden` |
| active account, no membership row | deny | **404** `authz/not-found` |
| member of a different org in the same tenant | deny | **404** |
| member of a foreign-tenant org | deny | **404** |
| owner asking another org's project (same tenant) | deny | **404** |
| owner asking a foreign project | deny | **404** |
| owner asking a non-existent project | deny | **404** |
| membership `status='revoked'` (same handler) | deny | **404** |
| real `workspace_lifecycle_v1` archived marker for the project workspace | deny | **403** |
| `projects.status='archived'` | deny | **403** |
| `shall_accounts.status='suspended'` | deny | **403** |
| restored account/project after all denials (positive control) | allowed | **200** |

- All six 404 bodies are byte-identical (fixed body, no project id/user id), and none echoes other/foreign/missing project ids.
- Request-supplied `actor`, `principal`, `role`, `isOwner`, `ownerId`, `userId`, `accountId`, `tenantId`, `headers` cannot elevate a non-member (still 404, fixed body). An allowed observer request carrying owner actor fields still returns the observer's session actor; response actor is always `{source:'verified_session', userId, accountId}` from the validated context.

### 3.3 Injected clock

- Exactly **1** clock call per authorized request, made after authorization and before the reader; reader is called with only `{ now }`. Request-supplied `now`/`evaluatedAt: '1999-01-01T00:00:00.000Z'` are ignored (`report.evaluatedAt` stays the injected instant).
- Changing the injected clock by +1 h changes `report.evaluatedAt` and the report digest; the same state + same instant yields the same digest for owner and observer.
- `Date`, epoch-ms, UTC ISO `...Z` and zone-qualified `+04:00` forms all normalize to `2026-12-23T10:00:00.000Z`.
- 7 invalid clocks (`'not-a-timestamp'`, zone-less datetime, `new Date(NaN)`, null, undefined, `{}`, throwing clock with a `/Users/...` path) → **500 `project_health_route/invalid_configuration`**, body keys `code,error`, no path, clock 1, reader 0.
- **F3:** finite numeric values just past the JS Date range (`8_640_000_000_000_001`, `1e20`) → **500 `project_health_route/internal_error`** (fail-closed), not the documented `invalid_configuration`; see F3.

### 3.4 Reader result validation

- Positive control: the untouched real bundle at the injected now is accepted **200**; `report.digest` equals independent `digestProjectHealth(report)`.
- **33 malformed bundle/digest cases** all → **500 `project_health_route/invalid_reader_result`**, body keys exactly `code,error`, `cache-control: no-store`, no partial report, clock 1 / reader 1:
  - digest: 63 chars, 65 chars, uppercase, non-hex, leading space, missing, non-string;
  - `evaluatedAt` one ms earlier or a request-style timestamp;
  - access: `readOnly:false`, `executesActions:true`, `mutatesProject:true`, `grantsAuthorization:true`, access missing;
  - report kind/schema/version wrong, report missing;
  - bundle schema/version wrong, `readOnly:false`; provenance schema/version wrong, `readOnly:false`, missing;
  - limitations: empty, blank, non-string entry, 501 chars, not an array;
  - bundle null / string / `{}`.
- Failure mapping (**18** injected throws / raw errors) is fixed and never echoes raw text, SQL, paths or ids:
  - 503 `state_unavailable`: `sqlite_read_failed`, `sqlite_open_failed`, `invalid_db`, `invalid_db_path`, wrapped `sqlite_read_failed` object, raw `ERR_SQLITE_ERROR` errcode 5 (6 cases);
  - 503 `state_corrupt`: `invalid_integration_state`, `invalid_sources`, `invalid_input`, `invalid_health`, `previous_digest_mismatch`, raw `ERR_SQLITE_ERROR` errcode 26 (6);
  - 404 `project_health_route/project_not_found` (`project_health/project_not_found`), 404 `authz/not-found` (thrown), 403 `authz/forbidden` (thrown);
  - 500 `invalid_configuration` (`project_health/invalid_options`, thrown `missing_clock`), 500 `internal_error` (generic Error).
- Real corrupt SQLite bytes (overwrite the fixture file with garbage; authorizer fails during `prepare`): **fail-closed 503/500**; test allowed both, independent `node:sqlite` probe observed `ERR_SQLITE_ERROR` + `errcode 26`, which the route maps to **503 `state_corrupt`**; reader not called, clock not called, no `sqlite`/path text in the body, `cache-control: no-store`.
- 5 malformed/throw authorizer results (throw, null, `{allowed:'true'}`, `{}`, `[]`) → 500/403 fail-closed, reader 0, clock 0, no raw text.

### 3.5 Content-free 200 + safety net

- The real 200 response JSON contains **none** of 13 sentinels: prompt text/title/output/error, verification title/detail, proactive summary, repository local path, repo URL (user:password), password, `ghp_…` token in the project name, session display name, session email. Also absent: field names `prompt_text`, `output_text`, `local_path`, `reproducible_evidence`, `evidence_json`.
- Evaluator redaction is applied (`report.redaction.applied === true`, `redactedValues > 0`); project name shows `[REDACTED]`, no `ghp_`.
- Extra sibling bundle fields (`secretExtra`, `input`) are dropped by the allowlist; response has no `input`/`sources`/`localPath` and no `limitations` inside `adapter`.
- Safety net withholds a bundle whose report label contains `/Users/w447-private/...` or a `ghp_...` token → **500 `project_health_route/unsafe_response`**, no leak.
- **F4:** the fixed `UNSAFE_PATTERNS` root list misses `/workspace/...`, `D:/...` (forward slash), `~/...` and `file:/...`; those pass and are echoed **200**; a persisted project label `'/workspace/w447-private/persisted-label'` read through the **real** reader also returns 200 with the path in `report.project.name`.

### 3.6 Findings (open; recorded, not fixed)

| ID | Severity | Finding | Evidence (`applies to`) |
|---|---|---|---|
| **F1** | **Medium** (defense-in-depth / contract integrity) | **Digest is format-checked only (64 lowercase hex), never recomputed.** A reader bundle whose `report.status` is changed to `'healthy'` while keeping the original valid digest is served **200**; `digestProjectHealth(response.report) !== response.report.digest`. `isValidAdapterBundle` never verifies content↔digest binding. | `projectHealthRoute.js:418` (regex) vs `digestProjectHealth` at `projectHealth.js:1670`; test `FINDING F1` |
| **F2** | **Medium** (defense-in-depth / project binding) | **The bundle is not bound to the path `projectId`.** Serving the *other* project's real bundle (valid digest, same injected now) for the authorized `PROJECT_ID` path returns **200** with `body.projectId = PROJECT_ID` but `report.project.id` and `provenance.projectId = p-other-w447`; the reader (not the route) chooses the project. The owner is directly denied that other project with 404 by the real authorizer. | `projectHealthRoute.js:409-429` (validator), `:552-569` (response assembly); test `FINDING F2` |
| **F3** | **Low** (error classification only; fail-closed) | **An out-of-range finite numeric injected clock yields 500 `internal_error` instead of the documented `invalid_configuration`.** `injectedNowIso` accepts any finite number then `new Date(ms).toISOString()` throws `RangeError`; the outer catch returns `internal_error` (reader still not called). Doc §4.2 says an invalid clock → `project_health_route/invalid_configuration`. | `projectHealthRoute.js:190-207` (`injectedNowIso`, `new Date(ms).toISOString()` at 206), outer catch `:579-581`; test `FINDING F3` |
| **F4** | **Medium** (defense-in-depth path policy; doc's "absolute paths" wording overbroad) | **The final unsafe-content scan misses path forms outside its fixed root list** (`/workspace/...`, `D:/...`, `~/...`, `file:/...`). Injected report labels with those forms are accepted 200 and echoed; a persisted project label of that shape passes through the real reader and is echoed 200. Only the listed roots (`/Users`, `/home`, `/tmp`, …), backslash drive paths, `file://` and the token families are matched. | `projectHealthRoute.js:435-460` (`UNSAFE_PATTERNS`, `containsUnsafeText`), usage `:574-577`; test `FINDING F4` |

- **F1 and F2 are not request-reachable** in the current unwired module: the reader is a server-owned injected dependency and the real adapter computes a real digest and selects the requested project. They matter if a reader is buggy/mis-wired/compromised or a caller wires a cross-project reader. Neither changes the authz/401/403/404 guarantees or the baseline content-free result.
- Suggested fixes (not applied): F1 recompute `digestProjectHealth(report)` and reject mismatch with `invalid_reader_result`; F2 require `report.project.id === projectId` (and `provenance.projectId` if present); F3 clamp/validate the ms range inside `injectedNowIso` and return null → `invalid_configuration`; F4 widen the path policy (or explicitly document the exact root list and the persisted-label caveat).

### 3.7 Gaps (not separate findings)

| ID | Gap / limit |
|---|---|
| **G1** | **Route is unwired.** At base `f93819de`, `apps/local-runtime/src/app.js` contains no `projectHealthRoute`/`projectHealthAdapter` import, no `/api/v1/v7/projects/` path and no registration; no central auth-gate branch. Validation is handler-level + in-process Hono only. The Lead owns the app.js + auth-gate wiring and re-validation with real gate/session lifecycle. |
| **G2** | **Membership policy, not instance-owner-only.** The standalone `createProjectMembershipAuthorizer` grants any active organization membership whose role grants `read` (all eight built-in roles including `observer`); it does not consult w58 `resourceShareService` shares. This matches the owner doc's w58 choice; the instance-owner-only alternative in doc §8.4 was not exercised here. |
| **G3** | **No live auth/session lifecycle, cookie, CSRF/origin, IdP round trip, audit/log row, rate limit or concurrency snapshot.** Fake verified-session contexts only; no server socket; no database snapshot transaction; report is point-in-time. |

### 3.8 In-process Hono registration

- `registerProjectHealthRoute` + `app.request`: owner GET **200**, observer GET **200** (observer actor), no auth **401 `auth/not-signed-in`**, non-member **404**, POST **405** + `allow: GET`, unrelated path **404** (only the health route is registered). `cache-control: no-store` on success; body `evaluatedAt` = injected now.

## 4. Tests — 19 new cases

Run: `node --test --test-reporter=spec apps/local-runtime/test/v7-p108-project-health-route-validation.test.js` → **19 tests / 19 pass / 0 fail / 0 skipped**.

1. fixture: real 67-migration temp SQLite, row counts, delete journal mode, foreign_key_check empty, read-only handle refuses UPDATE.
2. owner + observer 200: verified-session actor, allowlisted report, one clock call, reader after authz, bytes unchanged, owner/observer same digest.
3. 401: 14 missing/invalid contexts before authorizer/clock/reader; invalid auth beats POST/405.
4. membership matrix: owner/observer 200, non-member/other-org/foreign/missing 404, unknown role 403; forged fields cannot elevate; positive control.
5. revoked membership 404; archived workspace, archived project, suspended account 403; no clock/reader call; same handler re-reads DB; restore → 200.
6. 405 for 6 methods + `Allow: GET`, method before id; 16 malformed ids 400; no authorize/clock/reader.
7. single injected now: one call per authorized request after authz; reader gets canonical ISO; request timestamps ignored; Date/ms/ISO forms.
8. 33 invalid bundle/digest cases → 500 `invalid_reader_result`, no partial report.
9. **FINDING F1**: tampered report body keeping the original digest is served 200; recomputed digest differs.
10. **FINDING F2**: other project's real bundle served 200 under this path's `projectId`; direct access to that other project is 404.
11. **FINDING F3**: out-of-range finite numeric clock → 500 `internal_error` instead of `invalid_configuration`.
12. content-free 200: 13 sentinels + field names absent; redaction applied; extra fields dropped; `/Users/...` and token labels withheld 500.
13. **FINDING F4**: `/workspace/...`, `D:/...`, `~/...`, `file:/...` labels accepted 200 and echoed (mutated bundle and persisted label via real reader).
14. reader failure mapping: 18 cases → 503/404/403/500 fixed bodies, no raw text/SQL/path/id.
15. 7 invalid clocks → 500 `invalid_configuration`, no reader call, no leaked path.
16. real corrupt SQLite bytes → fail-closed 503/500 (observed 503 `state_corrupt`), no path/`sqlite` text, reader 0.
17. 5 malformed/throwing authorizer results → fail-closed, reader 0, clock 0, no raw text.
18. in-process Hono registration (200/401/404/405 + Allow/router 404).
19. gap G1: `app.js` at base has no import/registration/path reference; route/adapter modules are real and adapter opens SQLite `{readOnly:true}`.

## 5. Verification (final)

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p108-project-health-route-validation.test.js` | **19 tests · 19 pass · 0 fail · 0 skipped**, exit 0 (15.0 s) |
| related focused suite: owner route + owner adapter + this validation (`node --test ... v7-p108-project-health-route.test.js ... v7-p108-project-health-adapter.test.js ... v7-p108-project-health-route-validation.test.js`) | **54 tests · 54 pass · 0 fail · 0 skipped**, exit 0 (25.9 s; 16 route + 19 adapter + 19 validation) |
| full suite: `npm test` (root, 26 workspaces) | **exit 1 — 4317 tests · 4243 pass · 5 fail · 69 skipped**; all 19 validation tests passed inside this run; 5 failures pre-existing/unrelated (below) |
| `node scripts/secret-scan.mjs` | **passed: 1850 tracked text files, 0 findings** (current tree only; includes the three new files), exit 0 |
| `git status --short` / `git diff --cached --check` | **three NEW files only (staged); no other tracked change; whitespace check clean**; scoped commit created after this record on `swarm/v71-p108-project-health-route-validation` (SHA in the worker handoff message, not self-embedded) |

- Evidence JSON: `reports/evidence/v71-p108-project-health-route-validation-2026-12-23.json` (same counts, findings, limits, source SHAs).
- The full-suite side effect `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was restored with `git checkout --` and is not part of the commit.

### 5.1 Full-suite failures (all unrelated; none in project-health code)

- **Pre-existing deterministic (4):** `v10-r01-real-source-manifest.test.js:390` fails because its committed evidence expects branch `main` while this validation branch is `swarm/v71-p108-project-health-route-validation`; three w10-r05 evidence tests fail on **stale recorded fingerprints** — `v10-r05-watchdog-quota-validation.test.js:690` and `v10-r05-additional-fault-evidence.test.js:1006` record `app.js` bytes 996449 vs live 996764, and `v10-r05-remaining-fault-scenarios.test.js:1463` records evidence-JSON bytes 43388 vs live 45698. All four fail standalone too. The base blob sizes (`git show HEAD:...|wc -c`: app.js 996764; evidence JSON 45698) equal the live files, so the mismatch is in the stored evidence, not this validation (no tracked file was modified).
- **Concurrency flake (1):** `v64-owner-migration.test.js:492` failed with `fetch failed / ECONNRESET` inside the full run; standalone rerun **14/14 pass** (19.1 s).
- The local-runtime workspace summary was 2231 tests · 2159 pass · 5 fail · 67 skipped; the other 25 workspaces had 0 failures (2086 tests, 2084 pass, 2 skipped). The full run rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; restored with `git checkout --` before commit.

## 6. Limits of this validation

1. **Synthetic only**: temp SQLite with real migrations, synthetic tenants/orgs/users/accounts/memberships/roles/projects/repositories/prompt/verification/proactive rows; fake verified-session contexts; no IdP, cookie, session table lifecycle, network, provider, real credential or owner data. Temp dirs removed in `t.after`.
2. **No source changes; findings F1–F4 are OPEN.** The finding tests assert the current behaviour; a fix will fail those assertions and requires updating this validation evidence (a fix is not part of this task). No self-certification or release-readiness claim.
3. **Unwired (G1):** `app.js` is checked as text only; the real central auth gate, auth-context production, route classification and cookie/CSRF behavior are not exercised. Handler-level fake auth contexts and in-process Hono registration only.
4. **Authorizer policy is w58 organization membership** (observer allowed); explicit resource shares, instance-owner-only policy and real `principalAuthz.check` wiring are not revalidated.
5. **Adversarial F1/F2/F4 probes are reader-level or persisted-label tamper probes**, not request-reachable exploits: the injected reader is server-owned and normally returns the real adapter/core DTO. They show the route's validation/defense boundary is narrower than its "validates the returned bundle" / "absolute paths" wording.
6. **Read-only proof** is file sha256 + directory listing + read-only handle refusal, not a kernel syscall audit; no concurrent writer/WAL-snapshot consistency test (journal_mode DELETE; no `-wal`/`-shm`/`-journal` sidecar was present).
7. **Clock** is a fake injected function; only the forms listed in §3.3 are probed; no ambient-clock sabotage stub was used here (owner test covers the injected-only contract).
8. **Failure mapping** is probe-based over the listed codes; not a fuzz of every error shape. The corrupt-SQLite test allowed 503 or fail-closed 500; the observed path is 503 `state_corrupt` via the authorizer's raw `ERR_SQLITE_ERROR` errcode 26.
9. **Full-suite failures/skips (if any)** are pre-existing/environmental and were not fixed or suppressed; see §5/evidence JSON for the exact run record.
10. **Line numbers** are at base `f93819de` and can drift after fixes.

## 7. Handoff

- Lead/integrator may merge this slice as evidence-only (three NEW files); it changes no runtime behaviour, wiring, migration or existing test.
- Recommended follow-ups (separate owner tasks, not done here): harden `isValidAdapterBundle` per F1/F2 (recompute digest, bind `report.project.id`/`provenance.projectId` to the path id), normalize out-of-range clocks per F3, and widen/document the path policy per F4.
- Route remains **unwired** (G1): the Lead still owns the `app.js` + auth-gate branch plus a real gate/session re-validation before exposing the endpoint.
- Base commit `f93819de2390dc5cc11f65ae9d0e21d1361eab31`; validation commit SHA is reported in the worker handoff message and is the tip of `swarm/v71-p108-project-health-route-validation`.
