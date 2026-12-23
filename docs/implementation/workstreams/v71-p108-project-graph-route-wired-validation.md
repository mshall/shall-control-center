# V7.1 P1-08 — independent validation of the WIRED project-graph GET route (SW-543/P1-08/G2/R05)

**Status:** **WIRED_GRAPH_ROUTE_INDEPENDENTLY_VALIDATED_NO_NEW_FINDING · FIXTURE_TESTED** — independent validation only, **NO source edits**. The SW-531 wiring is exercised through the real `createApp` runtime: a temp SQLite file through all 67 real migrations + a temp dataDir + the gated loopback test IdP + real first-party sessions for the instance owner, a same-org observer, a same-tenant other-org owner (non-member) and a foreign-tenant owner. The route's exact project-`read` gate, handler authorization, trusted `expectedProjectScope` anchor, read-only reader and error mappings all pass. **No new defect was found in the tested scope**; two previously documented anchor/share limits were re-observed and recorded (W543-DL1, W543-DL2), not fixed.
**Task:** SW-543/P1-08/G2/R05 · **Branch:** `swarm/v71-p108-project-graph-route-wired-validation` · **Base / HEAD:** `5ff0e8eef2f505a790afccfcfed7eb75502b310d` · **Worktree:** `.worktrees/worker-543-graph-route-audit`
**Timeline:** `tree-5b69afa374319480` · task `SW-543/P1-08/G2/R05` · **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, darwin/arm64
**Under test (read-only):** `apps/local-runtime/src/v7ProjectGraphWiring.js`; `apps/local-runtime/src/projectGraphRoute.js`; `apps/local-runtime/src/projectGraphAdapter.js`; `packages/shall-product/src/projectDependencyGraph.js`; the `app.js` graph gate branch/registration; the SW-531 wiring record `docs/implementation/workstreams/v71-p108-project-graph-route-wiring.md` and its `v7-p108-project-graph-route-wired.test.js`.
**Evidence:** `reports/evidence/v71-p108-project-graph-route-wired-validation-2026-12-23.json` (64 recorded evaluations, 64 passed, 0 failed) · **Test:** `apps/local-runtime/test/v7-p108-project-graph-route-wired-validation.test.js` (NEW, 16 `node:test` tests)

> **Validation only:** no existing source/test/doc/evidence file was modified; only the three NEW files below are part of this slice. The full-suite side effect on `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was reverted with `git checkout --` and is not committed. No live server, watcher, port, owner database, real account or real credential remains.

>
> **SW-550/R05 provenance re-pin (2026-12-23, after SW-549 merge `eaea4553`).** SW-549's runtime build observation changed `apps/local-runtime/src/app.js` from **999858** bytes (`3028c997245d65f1d12295c55d11f5d68ce2bf3a989655c34adf7ffd8f2e067d`) to **999901** bytes (`f56818bfb9ce62cbe33628bd77b231706a1f978bdf2613e918cc083a7b749034`). The single `apps/local-runtime/src/app.js` entry in `BASE_SOURCE_DIGESTS` and in `observed.source.baseSourceDigests` was re-pinned to the current SHA-256; the other four graph-route source digests are unchanged. `runtimeBuildInfo.js` (new in SW-549) is not added to the graph-route digest guard — it is unrelated to the validated project-graph route and the guard is the validated five-file set. `baseCommit`/`validatedSourceCommit` remain `5ff0e8eef2f505a790afccfcfed7eb75502b310d` as the original validation commit. **Findings, 64 evaluations, counts, assertions and verdict are unchanged**; no product source was edited. See `docs/implementation/workstreams/v7-appjs-pins-after-w549.md`.

> **SW-601/R05 provenance re-pin (2026-12-23, base 3aa3f402).** Later legitimate
> merges changed `apps/local-runtime/src/app.js` from **999901** bytes
> (`f56818bfb9ce62cbe33628bd77b231706a1f978bdf2613e918cc083a7b749034`) to
> **1001927** bytes
> (`b364e7870e70419e47bdcced0e05e4d54b342349a8bead37eaf83fee4faac185`), still
> 16276 lines. Only the `apps/local-runtime/src/app.js` entry in
> `BASE_SOURCE_DIGESTS` and in `observed.source.baseSourceDigests` was re-pinned;
> the other four validated graph-route source digests are unchanged and
> `runtimeBuildInfo.js` is intentionally not added to the five-file guard.
> `provenanceRefreshW601` records the change. Findings (W543-DL1, W543-DL2),
> **64/64 evaluations**, counts, assertions and the verdict are unchanged;
> `baseCommit`/`validatedSourceCommit` remain `5ff0e8eef2f505a790afccfcfed7eb75502b310d`
> as the original validation commit. See
> `docs/implementation/workstreams/v7-current-validation-pins-batch-3aa3f402.md`.

## 1. Scope files (all NEW)

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p108-project-graph-route-wired-validation.test.js` | **NEW** — independent w543 harness + 16 `node:test` tests, 64 recorded evaluations |
| `docs/implementation/workstreams/v71-p108-project-graph-route-wired-validation.md` | **NEW** — this validation record |
| `reports/evidence/v71-p108-project-graph-route-wired-validation-2026-12-23.json` | **NEW** — machine-readable evaluations, observed values, findings, limits, external verification |

No source/wiring/route/adapter/core/UI/scheduler/migration/package-export file was changed. Base source SHA-256 digests are recorded in the evidence (`observed.source.baseSourceDigests`) and re-asserted before/after the run.

## 2. Method — independent of the SW-531 owner test

- **Real runtime fixture:** `createApp({ dbPath, dataDir, autoStartScheduler:false, authTestIdp:provider, v7Now:()=>clock.now, v7HostResourceFacts:()=>({}), v7WatchdogTickMs:0 })` in a fresh temp dir `shall-w543-p108-*`. 67 real `schema_migrations`, `PRAGMA integrity_check=ok`, empty `PRAGMA foreign_key_check`. A separate `:memory:` run also has 67 migrations.
- **Real auth:** `startLoopbackTestIdentityProvider` + real `/api/v1/auth/google/start` → loopback IdP authorize → callback → real `shall_web_session` cookie; `AccountMigrationService` owner link for owner/observer/nonmember/foreign users. Observer is normalized role `observer`; non-member is a same-tenant other-organization owner; foreign is another tenant. The only socket is the loopback IdP; a wrapped `globalThis.fetch` proves a graph GET makes **0** fetch calls.
- **Real request path:** in-process `app.request('http://localhost...')` with the real session cookie. Real central gate (`authGateAuthorizeRequest` → `authorizeProjectGraphGate` → `principalAuthz.authorize`) and real handler (`principalAuthz.check`) plus the real `createTrustedProjectScopeResolver`. The authorization flow was **instrumented** by wrapping `runtime.principalAuthz.authorize/check/accessibleIds` for a request and recording the exact `{type,id,action}` requests.
- **Real reader:** files use `buildProjectGraphFromSqlite(dbPath, {authorizedProjectIds:[projectId]}, null, {now})`; `:memory:` uses `buildProjectGraphBundle(loadProjectGraphSources(db, scope), null, {now})` — both compared deep-equal to the HTTP response graph/provenance/digest.
- **Injected clock:** app `v7Now`; +2h moves `graph.generatedAt` / `staleness.evaluatedAt` / digest with exact direct-adapter parity.
- **Synthetic data only:** new `w543` tenant/org/workspace/project/repository rows and runtime-assembled sentinels; no real owner data, credential or external provider. Temp dirs and the loopback provider are removed in `finally`.
- **Independent harness:** own fixture ids, assertion helpers, snapshot helpers, capture/invoke helpers and evidence bookkeeping; it does not import or reuse the SW-531 test.

## 3. What the evidence establishes

| Requirement | Result | Evidence anchor (evaluations) |
|---|---|---|
| Real temp createApp SQLite, 67 migrations, dataDir, loopback owner/observer/nonmember/foreign | **PASS** — 67 migrations, integrity ok, 0 FK rows, 4 live first-party sessions, observer normalized role `observer`, foreign project readable by its own owner | `fixture` (3 evaluations) |
| Owner + observer 200 graph shape/scope/digest equal direct adapter | **PASS** — exact 10-key route response; actor from session; owner/observer graph+provenance deep-equal to `buildProjectGraphFromSqlite(..., null, {now})`; scope = one project, one workspace, sorted repository ids; `digestProjectDependencyGraph(graph) === graph.digest`; observer actor is the observer, graph/provenance identical | `graph` (6 evaluations) |
| Honest empty graph / observations null | **PASS** — nodes = project + workspace + repositories only (4 nodes), 0 edges, project unknown `package_manifest_missing`, `provenance.observations = {supplied:0, authorized:0, excluded:0, withPackageJson:0, missingManifest:0, invalidManifest:0, projectsWithoutObservation:1}`, `mapped.manifestNodes/packageNodes/contractNodes = 0`; other projects only as aggregate `excludedProjects` count | `graph` |
| Content-free 200 | **PASS** — no dataDir, `/Users/`, repository URL sentinel, `local_path`, persisted `description`/`domain`/`product_name`/repository `local_path` sentinel, or attacker token echoed; provenanceDigest not echoed | `graph` |
| Wrong project / cross-project isolation | **PASS** — A's response contains neither B's id, repository id nor project name; B likewise; `provenance.scope.projects=1`; excluded projects aggregate only | `wrongProject` (2) |
| Central gate: signed-out 401, observer 200, nonmember/foreign 404, role 403, archived 403, missing 404 | **PASS** — signed-out `401 auth/not-signed-in` before any handler work; forged cookie 401; same-tenant non-member and foreign-tenant bodies are **deep-equal** 404 `authz/not-found` (gate `details.id` echoes only the caller-supplied id); owner foreign/missing 404; role→`billing_auditor` gives 403 `authz/forbidden` then restore 200; archived gives 403 `authz/resource-archived` then restore 200 | `auth` (6) |
| Live bad id 400 | **PASS** — live whitespace segment → gate `400 authz/invalid-request` (gate precedes handler); live oversized id 404, live `%2F` id 404, no 200; the handler-level `400 project_graph_route/invalid_project_id` (12 bad ids) is verified through the real wiring-captured handler before authorization/clock | `auth`, `handler` |
| Exact handler/project-read gate | **PASS (instrumented)** — owner flow: gate `authorize({type:'project', id, action:'read'})` → handler `check(same)` (which internally calls authorize once) → anchor `accessibleIds(project read)` + `accessibleIds(workspace read)`. Non-member: 1 authorize, 0 check, 0 accessibleIds. Authorized non-GET: 0 handler check. No write/other resource type appears | `authFlow` (4) |
| Non-GET → 405 + `Allow: GET` | **PASS** — owner POST/PUT/PATCH/DELETE/OPTIONS/HEAD all 405 `project_graph_route/method_not_allowed`, `allow: GET`, `cache-control: no-store`, no graph; observer POST 405; anonymous POST 401 (auth before method); nonmember POST 404 (gate before method); no business row written | `methods` (5) |
| Handler contract: 401 missing/invalid context, 400 bad id, 405, 500 no anchor | **PASS** — missing auth 401 `auth/not-signed-in`, 5 malformed contexts 401 `auth/invalid-context`; 12 malformed ids 400 before any authorize/clock/read; POST/PUT/DELETE/HEAD 405; valid 160-char id reaches authorize once → 404; no trusted anchor (`accessibleIds=[]`, no share) → 500 `invalid_configuration` with authorize attempted once and **0 clock reads** | `handler` (5) |
| Corrupt / unavailable DB → 503 | **PASS** — live rename of the SQLite file → 503 `state_unavailable` (fixed `{error,code}`, no path/sqlite), restore → 200 identical graph; garbage bytes through the real wiring helper/real principalAuthz/real anchor/real read-only reader → 503 `state_corrupt`, fixed body, no path/sqlite/repo-id echo; live route unaffected afterwards → 200 | `errors` (4) |
| Unsafe persisted label → 500 | **PASS** — persisted project names `/workspace/...`, `/Users/...`, `D:/...`, `~/...` each → 500 `unsafe_response`, body only `{error,code}`, label not echoed, DB value untouched (never repaired); persisted workspace/repository path labels also 500; a runtime-assembled credential-shaped token is redacted (200 `[REDACTED]`) or withheld, never echoed; restore → 200 | `unsafe` (4) |
| `:memory:` branch | **PASS** — 67 migrations; owner/observer 200 equal the SELECT-only memory-builder bundle (graph+provenance); observations null; non-member 404; anonymous 401; no `runtime.sqlite` file; no business row written | `memory` (4) |
| readOnly DB/WAL bytes unchanged | **PASS** — wired handler (authorize+anchor+read+validate) returns 200 under SQLite `PRAGMA query_only=ON` and writes no row; after `runtime.db.close()` two real wired file-reader reads are stable and leave main-DB SHA-256 and WAL data SHA-256 unchanged; only empty `-shm`/`-wal` sidecars may appear (`wal` size 0 before/after); a read-only handle refuses INSERT and changes no byte | `readOnly` (3) |
| Trusted `expectedProjectScope` anchor | **PASS** — resolver on real rows returns `{authorizedWorkspaceIds:[workspace], authorizedRepositoryIds:[sorted repos]}` for owner and observer; null for nonmember, foreign, missing id, role-removed observer. A project→workspace tamper to a workspace outside the principal's scope → resolver null and live 404 (no graph). A tamper to a second workspace the principal already reads → 200 with that workspace scope/name (**documented limit W543-DL1**). Anchor/reader race (repository inserted inside injected `now`, after anchor, before reader) → **500 invalid_reader_result**, no repo-id echo, next consistent request 200; same for a workspace move inside `now` → 500 invalid_reader_result then 200 | `anchor` (7) |
| Direct project share anchor fallback (real DB rows) | **PASS** — real `ResourceShareService.createShare(project, read)` to the same-tenant non-member: before 404 → after 200 (actor is non-member, graph equals owner graph); `accessibleIds(workspace, read)` does **not** include the owner workspace, proving the exact project-share fallback anchored it; `revokeShare` → next GET 404; owner still 200 | `share` (4) |
| Spoof ignored | **PASS** — 13 query spoof keys and 4 non-identity spoof headers leave the baseline graph unchanged and echo no sentinel; `x-shall-owner-id` / `x-user-id` / `x-role` → 400 `principal/self-asserted-identity`, no graph; 0 `fetch()` calls during graph GETs; static sources import no network module and call no fetch | `spoof` (3) |
| Static wiring guard / no source edits | **PASS** — `app.js` 16,276 lines (<16,277), exactly 1 graph gate branch and 1 registration, after project health/v7NowFn and before owner fallthrough; graph path not in `authPublicApiPaths`; helper has `:memory:` branch, single-project scope, null observations, no `Date.now`, no request-field reads, no fs writes; 5 base source SHA-256 digests unchanged before/after | `source` (4) |

### Negative controls (asserted, all pass)

- A **gate-denied** request never reaches handler `check` or anchor `accessibleIds` (instrumented), and a gate-denied POST is 404, not 405.
- A **400 bad id** never reaches authorization/clock/read (calls counted 0); an authorized **non-GET** never reaches handler authorization.
- A **missing trusted anchor** is 500 `invalid_configuration` with 0 clock reads.
- A **digest/scope mismatch at the anchor boundary** (real concurrent repo insert / workspace move) is 500 `invalid_reader_result`, never a wrong 200.
- A **bad persisted label** is withheld 500 and never repaired/echoed.
- A **query/header/body spoof** changes nothing; an identity header is rejected globally 400.
- A **direct project share** grants exactly the shared project, and revocation removes access next request.

## 4. Findings

**No new defect was found in the tested scope.** This is independent validation evidence, not a certification, release approval or routing-readiness claim.

| ID | Severity | Status | Finding | Evidence |
|---|---|---|---|---|
| **W543-DL1** | documented-limit | **REOBSERVED_NOT_A_NEW_FINDING** | **An authorized-workspace project→workspace tamper is accepted by the trusted anchor.** Moving `projects.workspace_id` to a second workspace the principal can already read yields 200 with that workspace as scope and its name in the graph. Moving it to a workspace outside the principal's read scope is denied (404, no graph). The anchor binds the current server-derived project row plus auth scope, not an immutable historical project→workspace binding. Same limit class as w450/w531. | `observed.anchor.authorizedWorkspaceTamperStatus=200`, `.authorizedWorkspaceTamperScope=['w_w543_owner_second']`, `.unauthorizedWorkspaceTamperStatus=404` |
| **W543-DL2** | documented-limit | **REOBSERVED_NOT_A_NEW_FINDING** | **A direct project-read share exposes the parent workspace context to a recipient who cannot read that workspace via `accessibleIds`.** A same-tenant non-member holding only an exact project read share gets 200 with `authorizedWorkspaceIds=[owner workspace id]` and the workspace name; `accessibleIds(workspace, read)` excludes it. The w531 wiring record documents the exact project-share fallback for the anchor. | `observed.share.afterShareStatus=200`, `.shareeWorkspaceScopeHasOwnerWorkspace=false`, `.sharedAnchor`, `.afterRevokeStatus=404` |

## 5. Focused evidence run

```bash
SHALL_W543_PROJECT_GRAPH_ROUTE_WIRED_VALIDATION_EVIDENCE=reports/evidence/v71-p108-project-graph-route-wired-validation-2026-12-23.json \
  node --test apps/local-runtime/test/v7-p108-project-graph-route-wired-validation.test.js
```

- **16 tests · 16 pass · 0 fail · 0 skipped**; **64 recorded evaluations · 64 passed · 0 failed**; `result.verdict: WIRED_GRAPH_ROUTE_INDEPENDENTLY_VALIDATED_NO_NEW_FINDING`.
- All-`v7-p108-project-graph*.test.js` focused suite (9 files, all pre-existing except this one): **117 tests · 117 pass · 0 fail · 0 skipped** (≈27.4 s).
- The default focused run (no env var) writes nothing; the env var above is the only evidence write.

## 6. Full / package suites and secret scan

- **Full local-runtime package run** — `npm test --workspace @shall/local-runtime --if-present`: **exit 1 · 2,681 tests · 2,604 pass · 2 fail · 75 skipped** (≈261 s).
  - `test/v10-r01-real-source-manifest.test.js:390` — pre-existing branch guard: the main-generated source manifest expects current branch `main`, actual `swarm/v71-p108-project-graph-route-wired-validation`. Fails on every topic-branch worktree.
  - `test/v7-p003-egress-consume-once-validation.test.js:977` — pre-existing worktree environment: `main repo node_modules is available for the temp child` requires a `REPO_ROOT/node_modules` symlink at the worktree root (this worktree has no `node_modules`).
  - Neither file mentions `projectGraph`/`project_graph` (grep count 0), both are unchanged from base, and both are environment/pre-existing failures. The new W543 validation file ran inside this suite and its 16 tests passed.
  - The full run rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was **reverted** with `git checkout --` and is not in this commit.
- **Repo-wide `npm test`** — **exit 1 · 26 workspace test scripts · 4,804 tests · 4,725 pass · 2 fail · 77 skipped**. All 25 other workspaces passed; the 2 failures are exactly the two pre-existing `@shall/local-runtime` failures above. The v64 evidence side effect was reverted again.
- **Secret scan** — `npm run secret-scan` after staging the three new files: **passed — 0 findings** (run on the staged current tree; synthetic credential-shaped values are assembled at runtime, never stored literally).
- `git diff --check` clean; only the three NEW scope files are untracked/added; no live server, port, watcher or background job left behind. New test temp dirs are removed in `finally`.

## 7. Limits

- **Validation only:** the three NEW files are the only additions; base source digests were re-asserted before and after. No source/wiring/adapter/core/UI/scheduler/migration/package-export edit is part of this slice.
- **Synthetic fixtures only:** temp SQLite files with all 67 real migrations and synthetic tenant/org/workspace/project/repository rows; no real owner DB, account, credential, external network or provider was touched. The only socket is the loopback test IdP.
- **Session heartbeat nuance:** the live HTTP path always runs the pre-existing session gate, which slides `shall_account_sessions.last_seen_at`/`idle_expires_at`. Whole-table hashes therefore strip exactly those two columns; the strict main-DB/WAL byte proof is at the wired handler + file-reader boundary with `runtime.db.close()` (plus `PRAGMA query_only=ON` for the open-DB handler call).
- **Anchor limits:** the anchor is a server-derived allowlist from the CURRENT `projects.workspace_id` row, auth scope, exact project share and repository child rows — not an immutable historical binding or a signed claim (W543-DL1). A direct project-read share anchors the project plus its persisted parent workspace context (W543-DL2). Both are documented/re-observed, not new.
- **Digest is unkeyed SHA-256:** integrity, not authorship. A DB writer able to rewrite project rows, auth scope and the bundle consistently would defeat any id anchor. The anchor-mismatch negative controls use a real concurrent insert/move between the anchor query and the read-only reader via the injected clock.
- **Malformed live URLs** reach the central gate before the handler: a whitespace segment is the gate's `400 authz/invalid-request`; oversized/encoded-slash ids are 404. The handler's own `400 project_graph_route/invalid_project_id` is verified through the real wiring-captured handler.
- **Full-suite failures and the v64 side effect** are reported above; they were not fixed or suppressed (out of this slice). Evidence JSON is written only when `SHALL_W543_PROJECT_GRAPH_ROUTE_WIRED_VALIDATION_EVIDENCE` is set.

## 8. Handoff

- Integrator may merge `swarm/v71-p108-project-graph-route-wired-validation` after reviewing the three NEW files; no existing file was changed.
- The branch tip / commit SHA is reported in the worker completion message.
- Re-run this validation if `v7ProjectGraphWiring.js`, `projectGraphRoute.js`, `projectGraphAdapter.js`, the graph core, the `app.js` graph gate/registration seam or the trusted anchor/share policy changes.
