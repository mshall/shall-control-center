# V7.1 P0-10 — independent validation of the owner-only release-provenance route

**Status:** INDEPENDENT_FIXTURE_TESTED — **10/10 new independent tests pass**; **1 Medium + 1 Low finding OPEN**; **no source edits**.
**Task:** SW-435 / P0-10 / R05 · **Timeline tree:** `tree-5b69afa374319480` (no per-leaf ids were supplied; the assignment task id is SW-435/P0-10/R05)
**Branch:** `swarm/v7-p010-release-route-independent` · **Base:** `9ca9b8323453c10c2ca5afb5dc6c89c836b4be3f` (`9ca9b832`)
**Worktree:** `.worktrees/worker-435-release-route-audit`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, macOS 27.0.1 arm64
**Commit:** the commit that adds these three files; its SHA is reported in the worker completion message.

> **Evidence label:** INDEPENDENT_FIXTURE_TESTED · **PASS WITH OPEN FINDINGS**. A real
> `createApp` runtime, a temp SQLite file through all 67 migrations, a temp
> dataDir and the gated loopback test IdP (verified owner + a real signed-in
> non-owner in a second account) were exercised against the real route
> `/api/v1/v7/release/provenance`. No source file, migration, dependency,
> lockfile or existing test was changed. This is independent validation only:
> **F1 (Medium) and F2 (Low) remain open** and are not fixed here.

## 1. Scope — three NEW files, no source edits

| File | What it is |
|---|---|
| `apps/local-runtime/test/v7-p010-release-route-independent.test.js` | **NEW** — 10 top-level independent `node:test` tests: real temp runtime + all-migration SQLite + temp dataDir + loopback IdP owner/non-owner; auth matrix; input injection; file/DB/fetch/child-process traps; readiness history; fail-closed 503; both open findings; static wiring. |
| `docs/implementation/workstreams/v7-p010-release-route-independent.md` | **NEW** — this handoff (method, results, findings, limits). |
| `reports/evidence/v7-p010-release-route-independent-2026-12-23.json` | **NEW** — machine-readable evidence. |

**Read only (never modified):** `apps/local-runtime/src/releaseRoute.js`,
`apps/local-runtime/src/app.js` (central auth gate, route registration and
closure), `apps/local-runtime/src/releaseProvenanceAdapter.js`,
`packages/shall-product/src/releaseProvenance.js` (pure evaluator `buildCheck`
and candidate checks), `packages/shall-product/src/authIdentity.js` (loopback
IdP), `packages/shall-product/src/accountMigration.js`,
`apps/local-runtime/src/v7ReadinessHistory.js`,
`docs/implementation/workstreams/v7-p010-release-provenance-route.md`,
`docs/implementation/workstreams/v7-p010-release-provenance-adapter.md`,
`apps/local-runtime/test/v7-p010-release-provenance-route.test.js`.

No existing file, migration, dependency, lockfile, package index, UI, route or
test was changed. No merge, rebase, push or edit outside this worktree.

## 2. Method

- **Real temp runtime per test:** fresh `mkdtemp` dir with a temp SQLite **file**
  at `dbPath` and that dir as `dataDir`, `autoStartScheduler:false`,
  `v7HostResourceFacts:()=>({})`, `authTestIdp:provider`. The temp SQLite is
  through every migration: `schema_migrations` count equals the number of
  `packages/shall-store/migrations/*.sql` files (67).
- **Loopback IdP owner + non-owner:** `startLoopbackTestIdentityProvider` with
  two synthetic users; `SHALL_TEST_ONLY_IDP=1` only around its start; real
  Google auth env is set for the runtime. The owner identity is linked through
  `AccountMigrationService.issueOwnerProof/prepareLink/completeLink` (synthetic
  test verifier), then signed in via the real route sequence
  `POST /api/v1/auth/google/start` → loopback `GET /authorize` (302) →
  `GET /api/v1/auth/google/callback` → `shall_web_session` cookie. For the
  non-owner a second org/user/workspace is created in the same tenant, the
  second subject is linked to that user, and sign-in uses the IdP's
  `test_user=1` selector. The test asserts the second account is not the
  instance owner.
- **Real route, in-process HTTP:** `app.request('http://localhost…')` against
  the route registered by `createApp` at the end of its wiring. The only
  network hop is the loopback IdP during sign-in; global `fetch` is trapped
  (0 calls allowed) around every provenance request.
- **Read-only traps:** `fetch` (count/throw); `ChildProcess.prototype.spawn`
  (async spawn/execFile) plus the internal `process.binding('spawn_sync')`
  spawn hook (execFileSync/spawnSync). The trap is self-checked with
  `/bin/echo` before route calls and reset; the route calls then must show
  0 async and 0 sync spawns. File inventory is sha256+bytes+mode of every file
  under the temp dataDir; SQLite `-shm` is excluded because any SQLite read
  updates its transient read marks. Per-table row digests cover every
  non-internal SQLite table.
- **Determinism:** responses are compared after removing only the per-request
  server clock fields `capturedAt`/`evaluatedAt` (and `report.evaluatedAt`).
  All facts/checks/missing/contradictions are compared exactly.
- **Auth session heartbeat attribution:** with auth configured, the central
  session gate updates the caller's own `shall_account_sessions.last_seen_at`
  and `idle_expires_at` on every authenticated request before the route runs.
  Auth-mode comparisons therefore exclude `shall_account_sessions`; the test
  separately asserts those are the only changed columns and that a read-only
  control route also produces the heartbeat. The legacy (auth-unconfigured)
  runtime has no such change and is compared over every file and table.

### Auth matrix exercised (all real HTTP methods on the route)

`GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`:

- signed-out → **401 `auth/not-signed-in`** (all 7; no verdict/checks);
- real signed-in non-owner → **403 `authz/route-not-wired`** (all 7; no
  verdict/checks);
- owner → GET **200** with the honest source-checkout body; HEAD **200** with
  empty body; POST/PUT/PATCH/DELETE/OPTIONS → **405** with `Allow: GET, HEAD`.

## 3. What the independent suite verified (all PASS)

| # | Check | Result |
|---|---|---|
| 1 | **Owner GET shape/status**: 200, `cache-control:no-store`, JSON; schema `shall.releaseProvenanceRoute.v1`, version 1, `readOnly:true`, `runtimeKind:'source-checkout'`, `status:'Unknown'`, `verified:false`, `contradictions:[]`; `report.status:'Unknown'`, `report.verified:false`, `exactCandidateMatch:false`, `testReceiptVerified:false`. Exact top-level/report/check keys (curated projection only). | **PASS** |
| 2 | **Missing facts**: `missing.records` exactly `installed, available, tested, testReceipt` (the real running record is present); `missing.fields.running` exactly `build, commit, channel, artifactSha256, packageManifestSha256, effectiveFlags, signing` before any readiness check. | **PASS** |
| 3 | **Checks/remedies**: all 8 ids present; statuses `observations Unknown/observation_missing`, `identity Unknown/candidate_incomplete`, `testReceipt Unknown/test_receipt_missing`, `channelIsolation Unknown/placement_incomplete`, `database Verified` (real 67-migration consistency only), `source Unknown/source_state_unknown`, `signing Unknown/signing_state_unknown`, `update Unknown/available_missing`; `ok === (status==='Verified')`; findings/remedy shapes; non-empty remedies + limitations. | **PASS** |
| 4 | **No paths/secrets/raw inputs**: response text carries no repo root, temp dataDir, OS temp dir, `/Users/`, `dataDir`, `dataProfile`, `CLIENT_ID`, synthetic `CLIENT_SECRET`, user emails or session token; no keyed `input`, `observations`, `runtime`, `health`, `diagnostics`, `evidence`, `policy`, `candidate`, `attestations`, `root` blocks. | **PASS** |
| 5 | **Auth matrix** (above) for all 7 methods; owner GET/HEAD still 200/200; non-session tables unchanged across the whole 401/403/owner matrix. | **PASS** |
| 6 | **Owner write methods** POST/PUT/PATCH/DELETE/OPTIONS → 405 with exactly `Allow: GET, HEAD` split, `code:'release_provenance_route/method_not_allowed'`, `readOnly:true`, no `status`/`verified`/`checks`, request body never echoed; `x-http-method-override: GET` on POST remains 405; GET after is semantically identical; **no non-auth SQLite table row changed**. | **PASS** |
| 7 | **Query/header injection**: `runtimeRoot`, `packageInfoPath`, `packageManifestPath`, `packageManifest`, `artifactSha256`, `now=2030…`, `channel`, `ownerId`, `status`, `verified`, `attestations`, `observations` in query and non-identity `x-shall-*`/`x-*` headers change nothing (semantic view identical); supplied `now` is not used; sentinel never echoed; `x-shall-owner-id` is refused by the trust fence with **400 `principal/self-asserted-identity`** (no verdict); 4 concurrent distinct-sentinel requests are isolated; 3 sequential repeats are semantically deterministic. | **PASS** |
| 8 | **Read-only in legacy runtime**: GET ×3 (plain + injected query), HEAD, POST/PUT/PATCH/DELETE/OPTIONS → every file (main SQLite, WAL, all non-SQLite; only `-shm` excluded) and every table row digest identical; **0 fetch, 0 async child spawn, 0 sync child spawn** during any route call (trap self-check passed). | **PASS** |
| 9 | **Readiness history**: fresh runtime has no `v7.readiness.history.v1` row; 3 provenance GETs still do not create it; a `GET /api/v1/v7/readiness` records its own check (checkNumber 1) and adds `effectiveFlags` as observed; a provenance GET afterwards leaves `value_json` **and** `updated_at` byte-identical; 3 more provenance GETs unchanged; a second readiness GET records checkNumber 2 (existing readiness design) and provenance GETs again leave it untouched. | **PASS** |
| 10 | **Fail-closed 503 (structural invalid root/clock/collector)**: empty/blank/missing/null/numeric `runtimeRoot`, throwing `runtimeRoot` getter, invalid/missing clock and throwing `runtimeVersion` getter each return exact `{error:'release provenance is unavailable',code:'release_provenance_route/unavailable',readOnly:true}` with `cache-control:no-store`, no `Allow`, no verdict keys, no message/path/sentinel leak; a request query `runtimeRoot` cannot rescue an invalid server root. | **PASS** |
| 11 | **Static wiring**: helper contains no write/network/child-process API and reads no request input except `c.req.method`; one `app.all` registration; methods exactly `GET,HEAD`; `app.js` registers once, names the auth-gate path once, keeps `authIsInstanceOwner` + the 403 `authz/route-not-wired` branch, passes `runtimeRoot: SOURCE_ROOT`, `databaseReadiness: readDatabaseReadiness`, `readinessLatest: () => v7Readiness.latest()`. | **PASS** |
| 12 | **Findings**: F1 and F2 (below) are confirmed by independent tests that assert the current behaviour. | **OPEN** |

### Two read-only nuances (not findings)

- **Readiness GET writes its own history.** `GET /api/v1/v7/readiness` always
  records a new history row by design (the history wrapper calls `record()` on
  every `check()`); `GET /api/v1/v7/readiness/history` is read-only and was
  used as the heartbeat-attribution control. The provenance GET calls only
  `latest()` and never records history — verified before and after a readiness
  snapshot exists.
- **Auth session heartbeat.** In auth-configured mode, every authenticated
  request (including the 403/405 paths and a control read) heartbeats
  `shall_account_sessions.last_seen_at` / `idle_expires_at` in the central auth
  gate before route dispatch. That is the only DB change observed; the legacy
  runtime proves the route itself changes nothing.

## 4. Findings (OPEN — no source fix in this validation slice)

### SW-435-F1 — **Medium** — invalid/non-existent source root is not fail-closed 503; a minimal-deps composition reports vacuous Verified sub-checks

**Test:** `FINDING SW-435-F1: a nonexistent or empty source root returns 200 with vacuous Verified sub-checks instead of fail-closed 503`

**Observed (handler-level, exact production route module `registerReleaseProvenanceRoute`):**

- `{ now, runtimeRoot: <nonexistent path> }` and `{ now, runtimeRoot: <empty existing dir> }`
  both return **HTTP 200** (not the requested 503). `runtimeKind:'source-checkout'`,
  top-level `status:'Unknown'`, `verified:false` (no Verified release claim),
  `missing.records` includes `running`, `missing.fields` is `{}`.
- In that minimal-deps composition `report.checks` reports **`identity`,
  `channelIsolation`, `database` and `source` as `Verified` (`ok:true`, empty
  findings)** while every candidate record is absent — vacuous green sub-checks.
  `observations`, `signing` and `testReceipt` remain Unknown.
- With the observations the real `app.js` wiring always passes (health,
  database readiness with 67 migrations, versions, readiness latest) the same
  invalid root still returns **200 Unknown**, now with honest `identity
  Unknown/candidate_incomplete`, `source Unknown/source_state_unknown` and the
  usual missing running fields — still **not 503**.

**Cause (read-only analysis):** `buildReleaseProvenanceResponse` only requires
the root to be a non-empty string; the adapter's `readFileBytes` treats missing
files/paths as absent, yielding `source-checkout` with missing observations.
The pure evaluator's `buildCheck` returns `Verified` when `issues.length === 0`,
so with no candidate present and no issues the specific checks become Verified;
the overall verdict is still Unknown because other checks are Unknown.

**Impact:** the literal requirement "fail-closed 503 if source root invalid" is
met only for an empty/blank/non-string root or a throwing root getter (test 10),
not for a non-existent/unreadable directory. The overall verdict stays
Unknown/`verified:false`, so there is no false release verification; but a UI
that renders individual checks could show four green "Verified" rows from a
minimal-deps invalid root. The production `createApp` wiring passes
`SOURCE_ROOT` and always supplies health/diagnostics, so there it would stay
Unknown with honest sub-checks rather than vacuous Verified.

**Fix direction (not implemented here):** reject a non-existent/unreadable
source root with the same content-free 503 (or require a readable root
observation); make the pure evaluator treat an absent candidate as
Unknown/Blocked rather than vacuously Verified.

### SW-435-F2 — **Low** — a throwing observation source becomes a missing fact (200 Unknown), not the documented 503

**Test:** `FINDING SW-435-F2: a throwing observation source becomes a missing observation (200 Unknown), not the documented 503`

**Observed:** with app-like deps and a `databaseReadiness()` source that throws
a path-bearing error, the route returns **HTTP 200** `status:'Unknown'`,
`verified:false`, `database` check `Unknown/database_migration_missing`; the
thrown message/path is not echoed. The route doc says "an invalid server clock,
missing required dependency or any collector/evaluator throw is caught and
answered 503". `readSource()` deliberately catches
`health`/`databaseReadiness`/`readinessLatest` throws and turns them into
missing observations. Overall verdict stays honest Unknown (never Verified),
but this is not the documented 503. The invalid `runtimeVersion` getter that is
not behind `readSource` does return 503 (test 10).

**Fix direction:** either document this as "missing observation" semantics, or
propagate an observation-source failure to the 503 catch. Not changed here.

## 5. Limits and gaps

- **No createApp seam for `runtimeRoot`.** `app.js` passes the module constant
  `SOURCE_ROOT` (static assertion); there is no request- or createApp-level
  override. F1/F2 and the structural-503 cases were therefore exercised through
  the exported route module (`registerReleaseProvenanceRoute` on a Hono app —
  the same handler `app.js` registers), not by mutating the real runtime's
  root. The real createApp wiring was exercised black-box for owner/non-owner
  GET/HEAD/405 and static-checked for the exact closure.
- **Strict file snapshot is legacy-mode.** In auth mode the central auth gate's
  session heartbeat touches `shall_account_sessions.last_seen_at` /
  `idle_expires_at` before the route; auth-mode tests exclude that table and
  assert only those two columns change (control route shows the same
  heartbeat). Legacy-mode tests (auth unconfigured) compare every file and
  every table exactly.
- **Readiness GET itself writes history.** The provenance GET does not. A
  readiness GET after a provenance GET still records its own new check
  (checkNumber increments). This is the existing readiness design, not a route
  write.
- **No packaged candidate, no real release verification.** Source-checkout is
  expected Unknown; the `database` check's Verified only means the applied
  migration count is consistent (67). No real install, codesign, notarytool,
  Gatekeeper, update, hardware probe, or non-loopback network was used. No
  claim of merge, deploy, release GO, G1 UI, G2/G3/G4.
- **No GET/HEAD request body was sent** (WHATWG Request forbids a body on GET).
  Body injection was exercised on POST/PUT/PATCH, which are refused 405 before
  parsing and never echo the body; `x-http-method-override: GET` on POST is
  also 405.
- **Child-process sync trap uses Node's internal `process.binding('spawn_sync')`**
  only inside the test harness, self-checked on Node v24.15.0 after its patch.
  If the binding is unavailable the trap falls back to async spawn only and the
  test records `syncTrapped:false`; on this host it was trapped and 0 sync
  spawns were observed during route calls.
- **Not tested here:** any UI, update engine, OS-level signature checks,
  request concurrency over a real socket (requests were in-process
  `app.request`), long-running loops, or real external network. The loopback
  IdP uses ephemeral loopback ports and was closed in `finally`; the scheduler
  was stopped and every temp dir removed.
- No source fix for F1/F2 was made, and neither finding is claimed fixed.

## 6. Tests, commands, results

```bash
node --test --test-reporter=spec apps/local-runtime/test/v7-p010-release-route-independent.test.js
# 10 tests, 10 pass, 0 fail, 0 skipped, exit 0

node --test --test-reporter=spec \
  apps/local-runtime/test/v7-p010-release-route-independent.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-route.test.js
# 21 tests, 21 pass, 0 fail, 0 skipped (w428's 11 + this independent 10), exit 0

npm test            # full workspace suite — result below
npm run secret-scan # result below
```

**Full-suite / secret-scan record**

- `npm test`: **26 workspace summaries, 4214 tests, 4142 pass, 4 fail, 68 skipped, 0 cancelled, exit 1**. The 10 new W435 tests and w428's 11 route tests all passed inside that run. The 4 failures are pre-existing/environmental and unrelated to this new test file (each was re-run individually):
  - `apps/local-runtime/test/v10-r01-real-source-manifest.test.js` — `committed real evidence` asserts the branch is `main`; this worktree is on `swarm/v7-p010-release-route-independent` (fails outside `main`, same as w428 noted).
  - `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` — stale evidence fingerprint for `apps/local-runtime/src/app.js` (`995342 !== 996449`, the merged w428 route changed it); already present on this base, fails alone.
  - `apps/local-runtime/test/v7-p007-readiness-fixes-independent.test.js` — SW-410 F4 still expects an in-memory readiness `checkNumber` reset to 1 after restart; the merged SW-409 persistence gives 5; fails alone.
  - `apps/local-runtime/test/v7-p007-readiness-independent.test.js` — one `fetch failed` / `ECONNRESET` flake; the file passes on individual rerun (7 pass, 1 skipped opt-in).
- `npm run secret-scan`: **passed: 1817 tracked text files, 0 findings (current tree only), exit 0** (run after all three files existed). One unrelated full-suite test rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; that incidental modification was restored to HEAD and the final `git status` has only the three NEW files.

**Commit scope:** only the three NEW files in §1 are added; no existing file
is modified. The commit SHA and final command results are reported to the
lead in the worker completion message.

## 7. Files & commit

`git show --stat HEAD` records only the three paths in §1. Base
`9ca9b8323453c10c2ca5afb5dc6c89c836b4be3f`; branch
`swarm/v7-p010-release-route-independent`; worktree
`.worktrees/worker-435-release-route-audit`.
