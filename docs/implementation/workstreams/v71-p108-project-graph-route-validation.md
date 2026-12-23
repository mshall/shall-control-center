# V7.1 P1-08 — independent validation of the project dependency graph GET route handler (SW-440/P1-08/R05)

**Status:** **VALIDATED_WITH_OPEN_FINDINGS · FIXTURE_TESTED** — independent validation only. **NO source edits.** The route module stays **UNWIRED** (imported by no runtime source; `app.js`/`index.js`/package exports untouched and asserted route-free).
**Branch:** `swarm/v71-p108-project-graph-route-validation` · **Base:** `a639219b01a16dd49254e73fecab1f764219ac0f` · **Worktree:** `.worktrees/worker-440-graph-route-audit`
**Task ID:** SW-440/P1-08/R05 · **Timeline:** `tree-5b69afa374319480` (no per-task leaf ID was supplied in the assignment)
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, darwin/arm64
**Under test:** `apps/local-runtime/src/projectGraphRoute.js`; `apps/local-runtime/src/projectGraphAdapter.js`; `packages/shall-product/src/projectDependencyGraph.js`; owner docs/tests (`v71-p108-project-graph-route.md`, `v71-p108-project-graph-adapter.md`, `v7-p108-project-graph-route.test.js`, `v7-p108-project-graph-adapter.test.js`)
**Evidence:** `reports/evidence/v71-p108-project-graph-route-validation-2026-12-23.json` · **Test:** `apps/local-runtime/test/v7-p108-project-graph-route-validation.test.js`

> **Validation only:** no existing file was modified, no source/wiring/route/UI/scheduler/migration/package export was changed, and no self-certification or release-readiness claim is made. Four open findings (F1–F4) are recorded without being fixed.

## 1. Scope files (all NEW)

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p108-project-graph-route-validation.test.js` | NEW — independent validation: 16 `node:test` tests, 56 recorded evaluations |
| `docs/implementation/workstreams/v71-p108-project-graph-route-validation.md` | NEW — this validation record |
| `reports/evidence/v71-p108-project-graph-route-validation-2026-12-23.json` | NEW — machine-readable evidence: evaluations, observed values, findings, limits |

No existing source/test/doc/evidence file is part of this slice. The full-suite side effect on `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was reverted and is **not** committed.

## 2. Method — independent of the owner's test file

- **Real schema:** a fresh temp SQLite file is created with all **67 real `shall-store` migrations** (`0001_init` → `0067_v66_schedules`), then seeded with synthetic tenant / organization / 2 workspaces / 2 projects / 2 repositories. `PRAGMA journal_mode` is set to WAL before `migrate()` (as the owner test does) and switched to DELETE for byte-exact snapshots. No project-graph table exists after migration 0067.
- **Synthetic server-side observations:** one package manifest + contract + consumption for the main project, one manifest for the other project. All prose/scripts/config/token fields are sentinels; the credential-shaped token is assembled at runtime so the repository secret scanner never sees it.
- **Fake verified-session auth:** a server-resolved `authContext` shaped like the central auth gate (`kind: 'session'`, principal `accountId`/`userId`, session `accountId`, `revokedAt: null`), plus a fake `authorizeProject` decision with the `PrincipalAuthorizationService.check()` shape (`{ allowed: true }`, `{ allowed: false, status: 403|404, code }`). This is **not** a real IdP/cookie or membership-row test.
- **Injected dependencies only:** `now` is a fake injected clock; the reader is the real `buildProjectGraphFromSqlite(dbPath, { authorizedProjectIds: [projectId] }, observations, { now })` (opens `{ readOnly: true }`, SELECT only). The handler is the real `createProjectGraphRouteHandler`; a small in-process Hono check exercises `registerProjectGraphRoute`.
- **No live server, network, owner database, real account or real credential** is touched. All temp dirs are removed in `after()`.

## 3. What the evidence establishes

| Requirement | Result | Evidence anchor (evaluations) |
|---|---|---|
| Handler reads only after `authorizeProject` | **PASS** — order is authorize → one clock read → reader; every 400/401/403/404/405/500 path has 0 clock / 0 reader calls; a 404 from the authorizer never reads | `happy`, `authz`, `auth`, `method`, `id` |
| 401 missing / malformed session | **PASS** — missing (undefined/null) → `401 auth/not-signed-in`; 12 malformed contexts (wrong kind, missing principal/session, empty/whitespace userId, non-string accountId, inactive, account mismatch, revoked, extras-only) → `401 auth/invalid-context`; auth is checked before method (missing auth + POST = 401) | `auth` (14 contexts) |
| 403 denied / 404 foreign | **PASS** — role-denied member → `403 authz/forbidden`; foreign/unknown project → `404 authz/not-found`; fixed body `{error, code}`, `cache-control: no-store`, zero clock/read; decision variants and thrown authz/session codes mapped; malformed decisions → 500 `invalid_authorization_result`; generic throw → 500 `internal_error` with no raw text | `authz` |
| 405 with `Allow: GET` | **PASS** — POST/PUT/PATCH/DELETE/HEAD/OPTIONS/TRACE/CONNECT/lowercase/`GET `/empty/missing → `405` + `allow: GET`, `cache-control: no-store`, zero authorize/clock/read; verified both on the framework-free handler and through Hono (HEAD has an empty body by HTTP semantics; headers still carry Allow/GET) | `method`, `hono` |
| 400 project id | **PASS** — 19 missing/malformed/whitespace/slash/backslash/control/`.`/`..`/too-long/non-string ids → `400 invalid_project_id` before authorize; exactly 160 chars passes syntax and reaches authorize once | `id` |
| 503 corrupt store | **PASS (fail closed, 503)** — garbage bytes, truncated real DB, empty file, directory path and non-existent path through the real adapter → `503` fixed body, no raw SQLite text/path; **code observed is `state_unavailable` (not the documented `state_corrupt`)** → **F1** | `errors`, `hono` (no) |
| Strict graph shape / digest / single-project scope | **PASS for the documented exact-key allowlist** — extras at bundle/graph/node/edge/source/visibility/scope/staleness/ownership/summary/cycle/provenance levels rejected (19 extras); missing fields / wrong schemas / bad limitations rejected; tampered/malformed/uppercase/stale digests rejected; foreign/empty/multi `authorizedProjectIds` and foreign-project nodes rejected even with a recomputed digest; unknown edge endpoints, duplicate node ids, clock mismatch, visibility flags rejected → fixed `500 invalid_reader_result`; all-limitations-once and digest recomputation asserted on 200 | `reader-shape`, `reader-scope`, `happy` |
| Reader extras / query / body ignored | **PASS** — attacker actor/owner/role/tenant/scope/params/query/body/headers/observations/now/dbPath extras ignored and not echoed; authorizer/clock/reader get exactly 2/0/2 args; a query/body auth context cannot rescue a missing session; frozen request survived | `extras` |
| No paths / secrets | **PASS for the baseline fixture** — 16 sentinels absent (description, product, domain, project path, repo URL/local path, script, observation, display name, email, other project/workspace/repo, token); no `/tmp/`, `example.invalid` or token-shaped substring; `[REDACTED]` present for the token-bearing label. **Safety-net gap probes** (`/workspace/...`, `D:/...`, `~/private-folder/x`, `file:/...` accepted and echoed) and a persisted `/workspace/...` project name → **F4** | `content-free`, `unsafe`, `tamper` |
| readOnly bytes / WAL unchanged | **PASS** — DELETE-mode: handler success leaves main DB SHA-256, byte length, directory entries and every table row count unchanged; a read-only handle refuses INSERT; WAL-mode with a live writer: uncheckpointed WAL-only repo is visible, main DB and `-wal` SHA-256 are unchanged across the read, sidecar set unchanged. **`-shm` bytes change (SQLite read marks)** — recorded, not hidden | `read-only` |
| One injected clock read | **PASS** — exactly 1 clock call, zero args, after authorize and before reader; Date/ms/UTC ISO/zone-qualified ISO accepted and canonicalised; 8 invalid/throwing clocks → 500 `invalid_configuration` before read, no raw text; Date.now replaced by a throwing stub during a successful call (0 calls); source scan finds no ambient clock | `clock`, `purity` |
| Negative controls: tamper reader digest / source rows | **PASS / probes recorded** — digest-only and content-without-reseal tampering → 500 `invalid_reader_result`; source-row `projects.name` token → adapter redacts (`W440 Tampered [REDACTED]`), 200 without token, digest changes; workspace name change reflected with new valid digest; deleting the authorized project row → 404 `authz/not-found`; **project→workspace link tamper → 200 with foreign workspace scope/name (F3)**; **persisted `/workspace/...` name → 200 echoed (F4)** | `reader-shape`, `tamper` |
| Unwired boundary / source purity | **PASS** — no runtime source imports `projectGraphRoute.js`; `app.js`, `index.js` and package exports do not mention it; route source imports only the graph core and the adapter; no `Date.now(`, `Math.random(`, `fetch(`, fs/http/db imports, `.exec` or mutating SQL vocabulary | `unwired`, `purity` |

**Adversarial validator probes (not endorsed — findings):** a syntactically-shaped bundle with a **recomputed digest** is accepted (200) with: wrong field types (`node.stale` string, `node.visibility.authorized` string), invalid kind/confidence enums, a 5000-char node name, duplicate edge ids, contradictory summary/staleness/visibility counts, non-existent stale/ownership/cycle references, negative/mismatched provenance counters and an arbitrary appended provenance note, foreign workspace/repository scope ids and foreign `workspaceId`/`repoId` on a MAIN/null-project node. Recorded as **F2/F3**.

## 4. Findings (open; recorded, not fixed)

| ID | Severity | Finding | Evidence |
|---|---|---|---|
| **F1** | Medium | **Corrupt SQLite store is reported as `state_unavailable`, not `state_corrupt`.** Through the real adapter, garbage/truncated/empty files yield 503 with `project_graph_route/state_unavailable`. `queryAll` wraps `node:sqlite` `ERR_SQLITE_ERROR` (errcode 26) as `ProjectGraphAdapterError('project_graph/sqlite_read_failed')` and drops `errcode`; the route's raw `errcode===26` corrupt branch only fires for unwrapped errors (a unit fake). Fail-closed 503 is preserved, but the documented classification is not met on the real path. | `observed.errors.corruptStore`, `observed.errors.mapping`; evaluation `errors: finding F1` |
| **F2** | Medium | **Reader validator is exact-key but not full-type/enum/count/duplicate/referential; provenance is neither value-bounded nor digest-covered.** See adversarial probes above. A buggy/compromised injected reader can pass semantically invalid or unbounded content. **Not request-reachable** — the reader is server-owned and normally returns the adapter/core DTO. | `observed.boundary.types`, `.invariants`, `.provenance` |
| **F3** | Medium | **Single-project scope is enforced only for `authorizedProjectIds` and non-null `node.projectId`; workspace/repository scope is trusted.** Foreign `authorizedWorkspaceIds`/`authorizedRepositoryIds` entries and foreign `workspaceId`/`repoId` pass. A real temp-SQLite `projects.workspace_id` tamper yields 200 with `authorizedWorkspaceIds: ['ws-w440-other']` and echoes the foreign workspace name. Relies on adapter/core and consistent persisted project→workspace links. | `observed.boundary.scope`, `observed.tamper.workspaceLink` |
| **F4** | Medium | **Content-free safety net misses path forms outside its fixed root list.** `/workspace/...`, `D:/data/...`, `~/private-folder/x`, `file:/...` pass validation and are echoed; a persisted `projects.name = '/workspace/w440-secret-path'` yields 200 and that path in the response. Only `/Users`, `/home`, `/tmp`, … roots and backslash Windows drives are matched; adapter label redaction handles credential-shaped tokens, not arbitrary paths. | `observed.unsafe.gapAccepted`, `observed.tamper.pathName` |

Common notes: none of F2–F4 is reachable through request input in the current unwired module; they are defense-in-depth / contract gaps requiring a buggy or compromised injected reader or an inconsistent persisted source row. No baseline sentinel path or secret leaked, and `/Users/...` + token-shaped probes were withheld (`observed.unsafe.withheld`). Suggested hardening is in each finding's `recommendation` in the evidence JSON.

## 5. Focused evidence run

```bash
SHALL_W440_PROJECT_GRAPH_ROUTE_VALIDATION_EVIDENCE=reports/evidence/v71-p108-project-graph-route-validation-2026-12-23.json \
  node --test apps/local-runtime/test/v7-p108-project-graph-route-validation.test.js
```

- **16 tests · 16 pass · 0 fail · 0 skipped** (≈7.4 s).
- **56 recorded evaluations · 56 passed · 0 failed** (`evaluationSummary`).
- `result.verdict: VALIDATED_WITH_OPEN_FINDINGS`, `findings: 4`, `observed` groups: schema, happy, extras, auth, method, id, authz, clock, reader, unsafe, errors, readOnly, tamper, boundary, hono.
- The default focused run is opt-in for evidence output: without the env var nothing is written into the repository.
- The evidence JSON also carries `externalVerification` (focused run, local-runtime full suite, repo-wide suite, secret scan, scope check); the suite numbers above were appended after the evidence-producing run.
- Owner's focused route test (unchanged) was also run at base: **13 tests, 13 pass**.

## 6. Full suite and secret scan

- **Full local-runtime suite** — `npm test --workspace @shall/local-runtime --if-present`: **2173 tests, 2106 pass, 1 fail, 66 skipped**, exit 1. The single failure is the pre-existing branch-dependent evidence guard `test/v10-r01-real-source-manifest.test.js:390` ("main-generated evidence must be checked on that main branch": actual `swarm/v71-p108-project-graph-route-validation`, expected `main`). It does not import the route module. 66 skipped are pre-existing.
- **Side effect:** that full run rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (updater timestamps/digests); the file was restored with `git checkout --` and is not part of this commit.
- **Repo-wide `npm test`**: **26 workspace test scripts ran · 4259 tests · 4190 pass · 1 fail · 68 skipped**, exit 1. The only failure is the same pre-existing `@shall/local-runtime` v10-r01 branch guard; every other workspace suite passed and the new validation test ran inside the local-runtime suite (16/16). The same v64 evidence side effect was reverted again.
- **Secret scan** — `npm run secret-scan`: passed, **0 findings** (1831 tracked text files at time of run; includes the new test, doc and evidence file). Synthetic credential strings are assembled at runtime, never stored literally.

## 7. Limits

1. **No source changes; route remains unwired.** No live HTTP route exists in `app.js`; validation uses the real handler + real adapter + real SQLite in-process, plus a Hono `app.request` check of the thin registration helper. The central auth gate / `principalAuthz.check` wiring is not validated.
2. **Fake auth:** verified-session `authContext` and `authorizeProject` decisions are fakes shaped like the app contract; no IdP, cookie, session table or real membership rows. 403/404 semantics remain dependent on the injected authorizer.
3. **Synthetic fixtures:** fresh temp SQLite with the real 67 migrations and synthetic rows/observations only; no owner database, real account, network or credential. Temp dirs removed.
4. **Read-only nuance:** DELETE-mode byte/dir/row exact; WAL-mode main DB and `-wal` hashes exact while a writer is open (WAL-only row visible), but SQLite changes `-shm` read marks and a read is not a snapshot lock.
5. **Digest is unkeyed SHA-256** recomputed independently; it detects changed content, not a writer who can rewrite both content and digest.
6. **Adversarial probes are reader-level/source-row-tamper probes**, not request-level exploits. F2–F4 are open contract/defense gaps for a buggy/compromised server-side reader or inconsistent persisted link; they do not block the fail-closed guarantees demonstrated above.
7. **Corrupt-store classification (F1)** is a mismatch (503 + `state_unavailable` vs documented `state_corrupt`) through the real adapter; the raw `errcode===26` -> `state_corrupt` branch works only on an unwrapped error from a unit fake.
8. **Clock** is a fake injected function; its one-read count/arg order is observed via the harness and `Date.now()` was dynamically stubbed to throw during one successful call. Source scan also finds no ambient clock use.
9. **Full-suite failures/skips are pre-existing/environment** (branch guard, skips) and were not fixed or suppressed. The full run's unrelated evidence side effect was reverted.
10. **Evidence JSON is generated only when the env var is set**; that file plus this doc and the test file are the only committed changes. No self-certification, release approval or routing-readiness claim.

## 8. Handoff

- Lead/integrator may merge this validation slice as evidence-only; it does not change runtime behaviour, wiring or migrations.
- Recommended follow-ups (separate owner tasks, not done here): harden `validateAdapterBundle` per F2/F3 and the path policy per F4, and preserve a corrupt cause/code per F1. Until then treat the "strict shape" / "no paths" claims as exact-key + fixed-pattern limits, documented above.
- Base commit: `a639219b01a16dd49254e73fecab1f764219ac0f`; validation commit SHA is reported in the worker handoff message and is the tip of `swarm/v71-p108-project-graph-route-validation`.
