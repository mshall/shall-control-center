# V7.1 P0-10 — fail-closed source-root and observation-source hardening of the release-provenance route

**Status:** **BUILT · FIXTURE_TESTED — SW-435 F1 (Medium) and F2 (Low) FIXED.**
**Task:** SW-443 / P0-10 · **Timeline tree:** `tree-5b69afa374319480` (assignment task id SW-443/P0-10; no per-leaf ids were supplied)
**Branch:** `swarm/v7-p010-release-route-failclosed` · **Base:** `898035477bc6176ec022b61bf8ee05ebaec365bc` (`89803547`)
**Worktree:** `.worktrees/worker-443-release-route-fix`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, macOS 27.0.1 arm64
**Commit:** the commit that adds these files; SHA reported to the lead in the worker completion message.

> **Evidence label:** FIXTURE_TESTED (in-process HTTP route + real temp createApp runtime
> through the existing independent suite; full-suite and secret-scan results in §4).
> No merge, push, app.js change or release qualification is claimed.

## 1. Scope — four files only

| File | Change |
|---|---|
| `apps/local-runtime/src/releaseRoute.js` | **MODIFIED** — HTTP handler now requires an observable runtime root; observation-source throws propagate to the existing content-free 503. Direct helper projection contract is unchanged. |
| `apps/local-runtime/test/v7-p010-release-route-failclosed.test.js` | **NEW** — 8 focused `node:test` tests for the fail-closed behavior. |
| `apps/local-runtime/test/v7-p010-release-route-independent.test.js` | **MODIFIED (minimal)** — the two SW-435 finding probes (`FINDING SW-435-F1` / `FINDING SW-435-F2`) now assert the fixed behavior (503) instead of the old bug; both tests remain in the same file. |
| `docs/implementation/workstreams/v7-p010-release-route-failclosed.md` | **NEW** — this handoff. |

**Not touched:** `apps/local-runtime/src/app.js` (auth gate, owner-only registration
and the `SOURCE_ROOT` / `readDatabaseReadiness` closure are byte-identical),
`releaseProvenanceAdapter.js`, `packages/shall-product/src/releaseProvenance.js`,
the W428 implementer test `v7-p010-release-provenance-route.test.js`, any
migration, dependency, lockfile, UI, route path or other test. No request input
(other than the HTTP method, as before) was added.

## 2. Fixes

### SW-435-F1 — Medium (fixed) — invalid/non-existent/empty source root is now a content-free 503

**Before:** `buildReleaseProvenanceResponse` only required a non-empty string
root; the adapter treats missing files as absent observations, so a nonexistent
or empty root produced **200 Unknown** (and, in a minimal-deps composition, four
vacuous `Verified` sub-checks: identity, channelIsolation, database, source).

**Now:** the HTTP handler (`createReleaseProvenanceRouteHandler`, the only
production caller of the builder and the exact handler `app.js` registers)
passes `requireObservableRoot = true` into the internal builder. After the
adapter's read-only collection, `assertObservableRuntimeRoot` requires BOTH
root observations the adapter actually reads:

- `observations.runtime.packageJsonPresent === true` with a non-empty
  `packageJsonVersion` (readable `<root>/package.json` with a string `version`), and
- `observations.runtime.cliPresent === true` with a non-empty `cliVersion`
  (readable `<root>/scripts/shall.mjs` with a `VERSION` literal).

If either is absent the builder throws; the handler's existing catch returns the
exact content-free body

```json
{"error":"release provenance is unavailable","code":"release_provenance_route/unavailable","readOnly":true}
```

with HTTP **503**, `cache-control: no-store`, no `Allow` header, no verdict
keys (`status`, `verified`, `checks`, `report`, `missing`, `contradictions`)
and no error message/stack/path. Rejections proven in the tests: nonexistent
path, empty directory, regular file used as root, non-empty non-runtime
directory, `package.json` without `scripts/shall.mjs`, `scripts/shall.mjs`
without `package.json`, and `package.json` without a version. The same invalid
roots are 503 with the full app-like observation set (health, diagnostics,
database readiness, versions, readiness latest), so observations cannot turn an
unobservable root into 200.

**Valid source checkout unchanged:** the real repository root (module-derived
`SOURCE_ROOT`, package.json version `0.1.0` + `scripts/shall.mjs` VERSION
`0.1.0`) is observable and still answers **200** with `runtimeKind:
'source-checkout'`, `status:'Unknown'`, `verified:false`,
`report.status:'Unknown'`, `report.verified:false` — never Verified. The real
`createApp` runtime/auth matrix in the SW-435 independent suite is re-run and
passes (see §4).

**Deliberate contract split:** `buildReleaseProvenanceResponse(deps)` keeps its
direct-call pure projection behavior (W428's helper-level test deliberately
feeds an empty directory to that function and asserts Unknown/verified:false).
Root observability is an HTTP fail-closed gate in the handler, not a change to
the direct helper's return shape. The handler is the only production caller.
This was required to honor the assignment's "no app.js / no other test" file
scope while keeping the merged W428 suite green.

### SW-435-F2 — Low (fixed) — throwing observation sources propagate to the 503

**Before:** `readSource()` caught throws from `health`, `databaseReadiness` and
`readinessLatest`, turning them into a missing observation (200 Unknown).

**Now:** `readSource(source)` simply calls a function source or returns the
value; it never catches. Any throw from `health()`, `databaseReadiness()`,
`readinessLatest()`, or a throwing property getter now reaches the handler's
catch and returns the same exact content-free 503. No message/path/sentinel is
echoed. Proven in tests for `databaseReadiness` (the SW-435-F2 case), `health`,
`readinessLatest`, and throwing getters; HEAD also returns 503.

### Authorization / 405 invariants (unchanged)

- Auth 401/403 is enforced in `app.js` before the handler; `app.js` is untouched.
  The SW-435 independent suite's real signed-out 401 + real signed-in
  non-owner 403 matrix for GET/HEAD/POST/PUT/PATCH/DELETE/OPTIONS passes.
- The method gate stays **before** the fail-closed try in the handler: any
  method other than GET/HEAD is **405** with `Allow: GET, HEAD` and the exact
  `method_not_allowed` body even when the root is invalid or a source throws;
  `x-http-method-override: GET` on POST remains 405; request bodies are never
  echoed. GET/HEAD on a valid root stay 200 / 200-empty-body.
- The route helper still imports no write/network/child-process module or API,
  reads only `c.req.method`, and has one `app.all` registration. `app.js` still
  registers it once and keeps `authIsInstanceOwner` + the 403
  `authz/route-not-wired` branch.

## 3. Tests added / changed

**NEW `v7-p010-release-route-failclosed.test.js` — 8 tests:**

1. F1: nonexistent / empty / regular-file / non-runtime / package-only /
   scripts-only / no-version roots → exact content-free 503 (GET and HEAD),
   no verdict, no path/sentinel; query injection cannot rescue. (Fixture
   directories are created and removed inside the test; no request-driven path.)
2. F1: the full app-like observation set with an invalid root → 503.
3. F2: throwing `databaseReadiness` → 503; HEAD also 503 empty.
4. F2: throwing `health`, `readinessLatest`, and throwing getters → 503; a
   healthy composition still answers 200.
5. Valid source-checkout root: 200 Unknown / verified:false (never Verified)
   with minimal and app-like deps; no paths/raw blocks; deterministic apart
   from the server clock.
6. Method gate: POST/PUT/PATCH/DELETE/OPTIONS are 405 with Allow GET, HEAD even
   when root/source would fail closed; no body echo; GET on the same handler 503.
7. Direct helper contract: the helper still projects an empty-root observation
   while the HTTP handler refuses the same root.
8. Static: no write/network/child-process/request-input API, one registration,
   and the 405 gate precedes the fail-closed try.

**UPDATED SW-435 independent probes (same file, same test count, no other test
touched):** `FINDING SW-435-F1` and `FINDING SW-435-F2` now assert the fixed
503 behavior (exact body, no verdict/path/sentinel) and that a valid root still
returns 200 Unknown/verified:false; the F2 test now covers the three observation
sources. Comments in that test record "FIXED in SW-443 / P0-10".

## 4. Verification

```bash
node --test --test-reporter=spec apps/local-runtime/test/v7-p010-release-route-failclosed.test.js
# 8 tests, 8 pass, 0 fail, exit 0

node --test --test-reporter=spec \
  apps/local-runtime/test/v7-p010-release-route-failclosed.test.js \
  apps/local-runtime/test/v7-p010-release-route-independent.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-route.test.js
# 29 tests, 29 pass, 0 fail, 0 skipped, exit 0

node --test --test-reporter=spec \
  apps/local-runtime/test/v7-p010-release-provenance-adapter.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-route.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-runtime.test.js \
  apps/local-runtime/test/v7-p010-release-route-independent.test.js \
  apps/local-runtime/test/v7-p010-release-route-failclosed.test.js
# 57 tests, 57 pass, 0 fail, 0 skipped, exit 0
```

The 29-test run includes the real `createApp` runtime auth/injection/read-only
suite (SW-435), so auth 401/403/405, owner 200/HEAD, no-path/no-secret and
read-only file/DB/fetch/child-process traps were all exercised after the fix.

**Full workspace suite:** `npm test` — **26 workspace summaries, 4288 tests,
4213 pass, 7 fail, 68 skipped, 0 cancelled, exit 1.** All 7 failures are
pre-existing on base `89803547` and unrelated to the four changed files: the
same five test files (47 tests, 40 pass, 7 fail) produce the identical failures
when the four SW-443 changes are stashed. All 57 P0-10 release tests pass inside
the full run.

| Failing file (pre-existing on base) | Failure |
|---|---|
| `apps/local-runtime/test/v10-r01-real-source-manifest.test.js` | committed real evidence requires branch `main`; this worktree is on a swarm branch |
| `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | `apps/local-runtime/src/app.js` fingerprint `996449 !== 996764` (stale on base; `app.js` untouched) |
| `apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` | evidence JSON fingerprint `43388 !== 45698` |
| `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | `apps/local-runtime/src/app.js` fingerprint `996449 !== 996764` |
| `apps/local-runtime/test/v7-p106-plugin-health-route.test.js` | 3 SW-432 tests expect `verified`, actual `available` |

The full run rewrote the unrelated
`reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a test side
effect; it was restored to HEAD and is not committed.

**Secret scan:** `npm run secret-scan` — **passed: 1842 tracked text files,
0 findings (current tree only), exit 0** (run after all four files existed).

## 5. Limits / residual gaps

- **Root validity is checkable-observability, not an authenticity proof.**
  The route now requires the adapter's two root observations (readable
  `package.json` with a version + readable `scripts/shall.mjs` with VERSION).
  It does not run git, verify a commit, or prove the directory is a genuine
  release checkout; a deliberately crafted directory carrying those two
  readable files is accepted as an observable root. No release is qualified
  by this change (overall source-checkout verdict stays Unknown).
- **Per-check vacuity in the pure evaluator is not changed.** With a *valid*
  root but a synthetic minimal-deps composition (no health/diagnostics/db),
  `report.checks` can still show `Verified` rows for checks with no candidate
  issues while the overall verdict is Unknown/verified:false; the SW-435 F1
  invalid-root case is now 503 and `app.js` always supplies the real
  observations. Changing `buildCheck`/evaluator semantics was out of scope
  (adapter/evaluator files are not in the assignment scope).
- **Handler-only validation for W428 compatibility.** The direct exported
  `buildReleaseProvenanceResponse` still returns a projection for an empty
  root (the merged W428 helper-level test pins this); only the HTTP handler
  (the production path) enforces the observable root. Callers of the helper
  directly do not get the 503.
- **Synchronous observation sources.** Sources are called synchronously as
  before; a returned Promise/rejected Promise is not awaited (existing
  contract; not part of F1/F2).
- **No createApp seam for `runtimeRoot`.** As in the SW-435 audit, invalid
  roots and throwing sources are exercised through the exported route module
  on a Hono app (the same handler `app.js` registers); the real `createApp`
  runtime is exercised for the valid source-checkout root and the full
  auth/read-only matrix, not for a mutated root.
- **No real packaged candidate / install / codesign / Gatekeeper / network /
  update.** No merge, push, deployment, UI, G2/G3/G4 or release GO claim.
  Loopback IdP is ephemeral and closed in the existing suite; no server or
  watcher was left running.

## 6. Files & commit

`git show --stat HEAD` records exactly the four paths in §1. Base
`898035477bc6176ec022b61bf8ee05ebaec365bc`; branch
`swarm/v7-p010-release-route-failclosed`; worktree
`.worktrees/worker-443-release-route-fix`.
