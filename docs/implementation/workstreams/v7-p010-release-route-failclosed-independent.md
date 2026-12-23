# V7.1 P0-10 — independent validation of the fail-closed release-provenance route hardening

**Status:** INDEPENDENT_FIXTURE_TESTED — **PASS**. 7/7 new independent tests pass; 64/64 combined P0-10 release tests pass; **no new blocking finding**. SW-435-F1 (Medium) and SW-435-F2 (Low) are independently verified **fixed by SW-443**. No source edits.
**Task:** SW-449 / P0-10 / R05 · **Timeline tree:** `tree-5b69afa374319480` (assignment task id SW-449/P0-10/R05; no per-leaf ids were supplied)
**Branch:** `swarm/v7-p010-release-route-failclosed-validation` · **Base:** `fd84c2e24b00b3e976e731a3a505c514a37f2af9` (`fd84c2e2`, includes merge `fe194db3` of the SW-443 fix commit `4b6e8cbf`)
**Worktree:** `.worktrees/worker-449-release-failclosed-audit`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, macOS 27.0.1 arm64
**Commit:** the commit that adds these three files; its SHA is reported in the worker completion message.

> **Evidence label:** INDEPENDENT_FIXTURE_TESTED · **PASS**. Validation used only the
> exported Hono handler (`createReleaseProvenanceRouteHandler`, registered once by
> `registerReleaseProvenanceRoute`), fake deps, fixed fake clocks, and real temp
> roots created with `mkdtempSync` under `os.tmpdir()` and removed in `finally`.
> Requests were in-process `app.request()` calls: no sockets, no network, no
> child process, no createApp mutation. No source, migration, dependency,
> lockfile or existing test was changed by this validation. Auth was **not**
> re-exercised through createApp in the new suite (the prior SW-435 real-app
> auth suite was rerun as regression); the new file statically confirms the
> owner gate and `SOURCE_ROOT` wiring still exist in `app.js`.

## 1. Scope — three NEW files only

| File | What it is |
|---|---|
| `apps/local-runtime/test/v7-p010-release-route-failclosed-independent.test.js` | **NEW** — 7 top-level independent `node:test` tests: invalid-root matrix, throwing observation functions, throwing dependency getters, method gate before deps, valid minimal/app-like roots, negative controls, static wiring. |
| `docs/implementation/workstreams/v7-p010-release-route-failclosed-independent.md` | **NEW** — this handoff (method, results, findings, residual observations, limits). |
| `reports/evidence/v7-p010-release-route-failclosed-validation-2026-12-23.json` | **NEW** — machine-readable evidence. |

**Read only (never modified):** `docs/implementation/workstreams/v7-p010-release-route-failclosed.md`
(the SW-443 fix handoff), `apps/local-runtime/src/releaseRoute.js`,
`apps/local-runtime/src/releaseProvenanceAdapter.js`,
`apps/local-runtime/src/app.js`, `packages/shall-product/src/releaseProvenance.js`,
`apps/local-runtime/test/v7-p010-release-route-failclosed.test.js`,
`apps/local-runtime/test/v7-p010-release-route-independent.test.js`.

`git diff --name-only fd84c2e2 HEAD` was empty before the new files were added; after
the commit it lists exactly the three paths above. Source hashes recorded before
the commit (`sha256`): `releaseRoute.js` `643ba203518963ef2e78af82516446f3103e673ae364ac31c91db5c937eddd9e`,
`app.js` `55a25327c168ff83d0325738401e5e6b4dc5e37464e9389b59651a4945f4fde1`,
`releaseProvenanceAdapter.js` `b12deb9318541f746f0b895df5082de0800e30dd5ad018867aa64bd3ecdabcc5`;
all match base `fd84c2e2`.

## 2. Fix under validation (read-only review)

SW-443 changes only the HTTP handler path (`requireObservableRoot = true` is passed
by `createReleaseProvenanceRouteHandler` to the internal builder; the exported
`buildReleaseProvenanceResponse` helper still uses `false` for W428 compatibility):

- `assertObservableRuntimeRoot(observations)` requires **both** adapter-read root
  facts: `runtime.packageJsonPresent === true` with a non-empty string
  `packageJsonVersion`, **and** `runtime.cliPresent === true` with a non-empty
  string `cliVersion`. Any missing/empty/unreadable value throws, and the
  handler's catch returns the exact body
  `{"error":"release provenance is unavailable","code":"release_provenance_route/unavailable","readOnly":true}`
  with **503**, `cache-control: no-store`, **no `Allow`**, and no verdict key.
- `readSource()` no longer catches: a throw from `health`, `databaseReadiness`,
  `readinessLatest`, or a dependency property getter reaches the same 503
  (the error message/stack/path is never returned).
- The method gate is still before the `try`: any method other than GET/HEAD
  returns **405** with `allow: GET, HEAD` and the exact body
  `{"error":"method not allowed","code":"release_provenance_route/method_not_allowed","readOnly":true}`.
- `HEAD` on a 503 has a 503 status and empty body; HEAD on a valid root is 200
  empty. GET/HEAD are the only reads; `app.all` registers the one route.

No source change was made or proposed by this validation.

## 3. Independent test design — 7 tests

1. **F1 invalid-root matrix** — 13 unobservable root fixtures × **minimal** and
   **full app-like** deps × GET and HEAD. Each response must be the exact
   content-free 503 (3 keys only, no verdict keys, no `Verified` text, no
   sentinel, no temp/base/`/Users/` path) and HEAD must be 503 with an empty
   body. A query string carrying `runtimeRoot`, `status=Verified`,
   `verified=true`, and a future `now` cannot rescue an empty root.
2. **F2 throwing functions** — `databaseReadiness`, `health`, and
   `readinessLatest` each throw an `Error` containing a path + sentinel; also a
   bare-string throw and a plain-object throw. GET and HEAD both 503 exact.
   Healthy control: the same app-like composition still returns 200
   Unknown/verified:false and does not leak the health `dataDir`/extra-field
   sentinel.
3. **F2 throwing getters** — a throwing getter for each of `health`,
   `databaseReadiness`, `readinessLatest`, `now`, `runtimeVersion`,
   `packageVersion` and `runtimeRoot` (7 keys) → GET and HEAD 503 exact
   (14 requests).
4. **Method gate** — with a Proxy deps object that increments a counter and
   throws on **every** property read (`get`, `has`, `ownKeys`), POST/PUT/PATCH/
   DELETE/OPTIONS all return exact 405 with `Allow: GET, HEAD`, no body echo,
   and **zero dependency reads**. POST with `x-http-method-override: GET` stays
   405. A GET on the same Proxy then reaches deps and gets the content-free 503.
   Positive control on a valid root: the five write methods stay 405, GET 200
   Unknown, HEAD 200 empty.
5. **Valid observable roots** — a real temp root with `package.json`
   `version: '0.1.0'` and `scripts/shall.mjs` `export const VERSION = '0.1.0'`
   (plus secret sentinel text in extra package fields, notes and a CLI comment)
   answers **200** with `runtimeKind: 'source-checkout'`, authoritative
   `status: 'Unknown'`, `verified: false`, `report.status: 'Unknown'`,
   `report.verified: false`, `exactCandidateMatch: false`,
   `testReceiptVerified: false`; both minimal deps and app-like deps. No
   sentinel/root/base/`tmpdir()`/`/Users/` text; no raw
   `dataDir`/`observations`/`input`/`runtime`/`root`/`evidence` blocks
   (top-level or nested key). Repeated GET is deterministic after removing
   only `capturedAt`/`evaluatedAt`/`report.evaluatedAt`; query injection is
   ignored; HEAD is 200 empty.
6. **Negative controls** — on one handler, a valid root answers 200, then
   removing `package.json` → 503, restoring → 200, removing
   `scripts/shall.mjs` → 503, restoring → 200, removing the version → 503,
   restoring → 200. This shows observability is re-read per request and not
   cached. A throwing handler followed by a separate healthy handler still
   gets 200 Unknown/verified:false.
7. **Static independent** — exactly one `app.all(RELEASE_PROVENANCE_ROUTE_PATH)`
   registration; exactly one `c.req.` read (`c.req.method`); no
   query/param/header/body read; no write/network/child-process API or extra
   import in the route module; `app.js` still has one `registerReleaseRoute`
   call, the owner gate (`authIsInstanceOwner`) and `authz/route-not-wired`,
   and passes `runtimeRoot: SOURCE_ROOT`, `health: runtimeHealthIdentity`,
   `databaseReadiness: readDatabaseReadiness`, and
   `readinessLatest: () => v7Readiness.latest()`.

### 3.1 Invalid-root fixtures (13)

nonexistent path; empty directory; regular file as root; non-runtime directory
containing a valid-looking nested checkout (`nested/package.json` +
`nested/scripts/shall.mjs`) and a sentinel note; `package.json` only;
`scripts/shall.mjs` only; `package.json` without a version; blank version;
numeric (non-string) version; malformed `package.json` JSON;
`scripts/shall.mjs` without a `VERSION` literal; blank CLI `VERSION`; and
`package.json` present as a directory. Every fixture root is created inside a
fresh temp dir and deleted in a `finally` block.

## 4. Results

### 4.1 Test commands

| Command | Tests | Pass | Fail | Skipped | Exit |
|---|---:|---:|---:|---:|---:|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p010-release-route-failclosed-independent.test.js` | 7 | 7 | 0 | 0 | 0 |
| `node --test --test-reporter=spec` on the 6 P0-10 release files (adapter, route, runtime, independent, failclosed, failclosed-independent) | 64 | 64 | 0 | 0 | 0 |
| `npm test` (full workspace) | 4314 | 4238 | 7 | 69 | 1 |
| `npm run secret-scan` | 1853 tracked text files | 0 findings | — | — | 0 |

The 64-test run includes the earlier SW-435 real-`createApp` suite and SW-443
fix tests, so the real auth matrix (401 signed-out / 403 non-owner / 405 owner)
and the read-only traps were rerun as regression evidence. The new W449 tests
do not re-run createApp/auth (see §5).

### 4.2 Findings

- **SW-435-F1 (Medium) — independently verified FIXED by SW-443.** All 13
  invalid/unobservable roots, with minimal and app-like deps, return the exact
  content-free 503 for GET and HEAD; an invalid root never reaches a 200
  Unknown/Verified response; query input cannot rescue it. The 200 → 503 → 200
  file-removal control shows the gate reads the root on each request.
- **SW-435-F2 (Low) — independently verified FIXED by SW-443.** Throwing
  `databaseReadiness`, `health`, `readinessLatest` functions (including
  non-Error throws) and throwing dependency getters return the exact 503 for
  GET and HEAD; no sentinel/path/error message/stack is echoed.
- **New blocking findings: none.** Method gate precedence, exact `Allow:
  GET, HEAD`, valid-root 200 Unknown (never overall Verified), and no
  path/secret/raw-block leaks all pass.
- **Residual observation SW-449-R1 (Low, documented, non-blocking):** with a
  *valid* observable root and only minimal deps (no health/diagnostics/db
  observations), the authoritative overall is `Unknown`/`verified:false`, but
  individual `report.checks` rows for `identity`, `channelIsolation`,
  `database`, and `source` can still read `Verified` (observed while probing
  the valid-minimal case). SW-443 §5 explicitly lists this evaluator-vacuity
  semantics as out of scope and unchanged; it is not a regression introduced
  by the fix and it does not produce an invalid-root 200. It remains a
  follow-up if per-check vacuous `Verified` rows must also be eliminated.

### 4.3 Full-suite failures

`npm test` produced **26 workspace summaries, 4314 tests, 4238 pass, 7 fail, 69 skipped,
0 cancelled, exit 1**. The seven new W449 tests and all P0-10 release tests passed
inside that run (`W449 ...` lines in the full-suite log). All 7 failures are outside
the files in scope:

| Failing test | Cause | Control rerun |
|---|---|---|
| `v10-r01-real-source-manifest.test.js` — committed real evidence | asserts the branch is `main`; this worktree is on `swarm/v7-p010-release-route-failclosed-validation` (branch-gated, same as w443/w435). | not rerun |
| `v10-r03-synthetic-portfolio-rehearsal.test.js` — 2 tests (stable projection; temp cleanup) | shared-`TMPDIR` collision: concurrent workers were running the same file, so `cleanup.remainingSamePrefixEntries` saw a live `shall-v10-r03-sw352-*` dir from another run (1 vs 0). | with an isolated `TMPDIR`: **20/20 pass, exit 0** |
| `v10-r05-additional-fault-evidence.test.js` — evidence JSON validates | stale committed `app.js` fingerprint: 996449 actual vs 996764 expected; `app.js` is untouched vs base and identical to SW-443's pre-existing failure. | not rerun (deterministic stale evidence) |
| `v10-r05-remaining-fault-scenarios.test.js` — evidence JSON validates | stale committed evidence JSON fingerprint 43388 vs 45698 (same as SW-443). | not rerun (deterministic stale evidence) |
| `v10-r05-watchdog-quota-validation.test.js` — evidence JSON: fingerprints/scope/claims | same stale `app.js` fingerprint 996449 vs 996764. | not rerun (deterministic stale evidence) |
| `v64-owner-migration.test.js` — V6.4 owner migration: identity collision, missing/expired ticket and verifier failure fail closed | transient `fetch failed` / `ECONNRESET` under full-suite concurrent load. | alone: **14/14 pass, exit 0** |

No failing test references the new files. Full-suite side effect: existing tests
rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored
to HEAD and `git status` then showed only the new files.

### 4.4 Secret scan

`npm run secret-scan` after all three files existed: **passed: 1853 tracked text
files, 0 findings (current tree only)**, exit 0. This scans the current tree, not
git history.

## 5. Limits

- **Exported handler only, fake deps + real temp roots.** No `createApp` seam
  exists for `runtimeRoot`; invalid roots and throwing sources are exercised
  through `createReleaseProvenanceRouteHandler` / `registerReleaseProvenanceRoute`
  on a plain Hono app (the same handler `app.js` registers), not by mutating a
  real runtime. `createApp` is not started in the new file.
- **Auth was not re-tested via createApp in the new file.** The new suite only
  statically checks the owner gate and `SOURCE_ROOT` wiring in `app.js`; the
  prior SW-435 real-app auth/read-only suite was rerun (64-test aggregate) and
  passes. No app.js diff vs base.
- **Invalid-root definition is checkable observability, not authenticity.** A
  readable `package.json` with a string version plus a readable
  `scripts/shall.mjs` with a quoted `VERSION` is accepted; a deliberately
  crafted directory with those two files would qualify. No git/codesign/
  notarytool/Gatekeeper proof, no packaged candidate, install, update or
  network is exercised.
- **Direct helper contract unchanged.** `buildReleaseProvenanceResponse`
  (outside the handler) still projects an empty root for W428 helper-level
  compatibility; the fail-closed gate is in the HTTP handler (the production
  path). This validation specifically targets the handler.
- **Synchronous observation sources.** Promises returned by source functions
  are not awaited (existing contract); rejected promises were not tested.
- **No real sockets/UI/OS/package work.** Requests are in-process
  `app.request()`; no browser, UI, update engine, real signature check or
  long-running loop was tested. No merge/push/deploy/release-GO claim.
- **Residual per-check vacuity** as listed in §4.2 (SW-449-R1): the overall
  status is Unknown/verified:false, but minimal-deps `report.checks` can still
  show `Verified` rows; unchanged from the documented SW-443 limit.
- **Full-suite pre-existing failures** are unrelated to these three new files
  and are listed in §4.3; this validation does not claim a fully green
  workspace. The secret scan is current-tree only (not history).

## 6. Files and commit

The commit adding these three NEW files is on
`swarm/v7-p010-release-route-failclosed-validation`, base
`fd84c2e24b00b3e976e731a3a505c514a37f2af9`, worktree
`.worktrees/worker-449-release-failclosed-audit`. Its SHA is reported in the
worker completion message. `git show --stat HEAD` lists exactly the three paths
in §1; no existing source/test/doc/evidence file is modified.
