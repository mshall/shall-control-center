# V7.1 P1-08 — SW-474/P1-08/R05 wired project-health route revalidation after the w455 fixes

> **Status:** **VALIDATED — F1–F4 FIXED ON THE WIRED RUNTIME · INDEPENDENT_FIXTURE_TESTED** — the existing w458 16-case wired validation now asserts the fixed contract and **16/16 pass**. **No new findings.**
> **Task ID:** SW-474/P1-08/R05 · **Branch:** `swarm/v71-p108-project-health-wired-fixes-validation` · **Base:** `a3a8a204517bb6a3d42215905808841c8d7b4d6e`
> **Worktree:** `.worktrees/worker-474-health-wire-revalidation` · **Worker:** `w474-health-wire-revalidation`
> **Timeline task:** SW-474/P1-08/R05 · **Tree:** `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0 · darwin arm64
> **Labels:** VALIDATION_ONLY · INDEPENDENT_FIXTURE_TESTED · TEMP_SQLITE · SYNTHETIC · READ_ONLY · NO_NEW_FINDINGS
>
> **Headline:** on merged main `a3a8a204` (w455 hardening + w462 independent fix validation present), the real `createApp` wired runtime answers an out-of-range finite injected clock (`8_640_000_000_000_001`, `1e20`) **500 `invalid_configuration`** with **reader 0 / handler authorize 1**, and withholds persisted `/workspace`, `D:/`, `~/` and `file:` project labels as **500 `unsafe_response`** with no echo. The F1/F2 handler-boundary probes now reject a tampered digest and a cross-project bundle with **500 `invalid_reader_result`**. All 13 unchanged cases (200 fidelity, auth/401, 405, membership/403/404, share, spoof/path matching, `:memory:`, corrupt 503, read-only bytes, wiring guard) still pass.

## 1. Scope — one existing test's defect probes + this new record + new evidence; zero source edits

| File | What it is |
|---|---|
| `apps/local-runtime/test/v7-p108-project-health-route-wired-validation.test.js` | **UPDATED** — only the F1–F4 defect probes and their test-scoped observation counters. F4's four persisted labels now assert 500 `unsafe_response` + no echo; F3's out-of-range values now assert 500 `invalid_configuration`, reader 0 / handler authorize 1 (plus the unchanged invalid string and restore 200); F1/F2 handler-boundary probes now assert 500 `invalid_reader_result` with no report/id echo. The other 13 cases are unchanged. |
| `docs/implementation/workstreams/v71-p108-project-health-wired-fixes-validation.md` | **NEW** — this revalidation record. |
| `reports/evidence/v71-p108-project-health-wired-fixes-validation-2026-12-23.json` | **NEW** — machine-readable observations, test counts, source hashes, findings and limits. |

**No source file is edited.** No edits to `app.js`, `v7ProjectHealthWiring.js`, `projectHealthRoute.js`, `projectHealthAdapter.js`, `projectHealth.js`, `principalAuthorization.js`, the w455/w462 tests or records, the w458 record, manifests or lockfiles. The w458 record remains the historical validation at its own pre-w455 base; this record supersedes its F1–F4 status. Full-suite side effects (e.g. `reports/evidence/v64-app-bundle-updater-2026-12-22.json`) were restored with `git checkout --` and are not committed.

Read-only reviewed: w455 fix `00c08480` and merge `61eb5410`, w462 independent validation `73a86e68`, the w458 wired validation test/doc/evidence, the current `projectHealthRoute.js` (digest recomputation, project binding, clock range, widened `UNSAFE_PATTERNS`), `v7ProjectHealthWiring.js`, `app.js` gate/registration, and `projectHealthAdapter.js`.

## 2. Method — the same real wired createApp runtime, refreshed probes

- Reuses the w458 fixture without changing it: temp `mkdtempSync` directory under `os.tmpdir()`, real `createApp` with a temp SQLite **file** (or `:memory:`), temp `dataDir`, `autoStartScheduler:false`, gated loopback test IdP, injected `v7Now: () => clock.now`, `v7HostResourceFacts: () => ({})`, `v7WatchdogTickMs:0`; **67** real migrations, real first-party sessions for the instance owner, same-org observer, same-tenant non-member and foreign-tenant owner; in-process `app.request('http://localhost…')` with the real `shall_web_session` cookie.
- The real central gate (`principalAuthz.authorize` through `authorizeProjectHealthGate`) and the route's handler defense-in-depth `principalAuthz.check` both run as wired; the real adapter reader runs on the file branch and the SELECT-only loader on `:memory:`.
- **F3 instrumentation (test-scoped, no source edit):** for the observed requests only, the test wraps `runtime.principalAuthz.check` (the handler's `authorizeProject`), `runtime.principalAuthz.authorize` (the central gate's direct call; internal `check → authorize` delegation is excluded by a re-entrancy counter), and temporarily observes `node:sqlite` `DatabaseSync.prototype.prepare` to count a second SQLite handle opened on the temp DB path (a unique non-`runtime.db` handle that prepares — i.e. the wired adapter reader). All wrappers are restored in `finally`. A valid-clock control in the same test proves sensitivity: 200, reader 1, handler authorize 1, gate authorize 1.
- **F1/F2 probes:** the same framework-free `createProjectHealthRouteHandler` invocation as w458, with a server-injected reader bundle and a fixed real adapter bundle/`now`; the wired HTTP positive controls still use the untouched real reader.

## 3. Observed facts

### 3.1 F3 — out-of-range finite clock (verified fixed on the wired runtime)

| Probe | Result |
|---|---|
| valid clock control (200) | 200; `readerOpens=1`; `handlerAuthorizeCalls=1`; `gateAuthorizeCalls=1` |
| `clock.now = 8_640_000_000_000_001` | **500 `project_health_route/invalid_configuration`**; body keys exactly `code,error`; no `RangeError`; no report; `cache-control: no-store`; `readerOpens=0`; handler authorize 1; gate authorize 1 |
| `clock.now = 1e20` | same: **500 `invalid_configuration`**, no report, no-store, **reader 0**, authorize 1 + gate authorize 1 |
| `clock.now = 'not-a-timestamp'` | **500 `invalid_configuration`** (unchanged); reader 0 |
| restore `clock.now = NOW` | **200** real report, `evaluatedAt = NOW`; whole-table snapshot (minus only the session heartbeat columns) identical to before the clock errors |

The old F3 behavior (500 `internal_error` from the `toISOString` RangeError) is gone. Error ordering is preserved: authorization runs once for the handler and once at the gate before the clock check; an invalid clock never opens the read-only reader connection.

### 3.2 F4 — persisted unsafe path labels (verified fixed on the wired runtime)

With the real reader producing the persisted `report.project.name` through the real wired runtime, each old F4 probe is now withheld:

| Persisted label | Result |
|---|---|
| `/workspace/w458-private/persisted-label` | **500 `unsafe_response`**, no report/provenance, no `w458-private` echo, `cache-control: no-store` |
| `D:/data/w458-private/persisted-label` | same |
| `~/private-folder/w458-private` | same |
| `file:/w458-private/persisted-label` | same |

- Error body is exactly `{code,error}`; `assertNoReport` also asserts `"report"` is absent from the text.
- Preserved controls in the same case: normal 200 contains none of the temp dataDir, dbPath, `/Users/`, `ghp_`; persisted `/Users/...` label → 500 `unsafe_response`; credential-shaped `ghp_...` label is redacted by the evaluator → 200 `project [REDACTED]` and the token never appears; restoring the benign name → 200.
- Previously these four forms were served 200 and echoed (w458 F4); the w455 widened pattern net now withholds them.

### 3.3 F1/F2 — handler boundary (verified fixed; not wired-reachable)

- **F1:** a real adapter bundle with `report.status` flipped while retaining the original format-valid 64-hex digest (`digestProjectHealth(tampered.report) !== tampered.report.digest`) → the handler is now **500 `project_health_route/invalid_reader_result`**, body keys exactly `code,error`, `cache-control: no-store`, no `report`. w458 saw 200.
- **F2:** the real `projectTwo` bundle served for the authorized `projectOne` path → **500 `invalid_reader_result`**; the body contains neither `projectOne` nor `projectTwo`, and no `report`/`provenance`. w458 saw 200 with the other project's ids.
- Positive controls through the real wired runtime are unchanged: HTTP 200 for both real projects, `report.project.id === projectId`, `provenance.projectId === projectId`, and `digestProjectHealth(body.report) === body.report.digest`.
- As in w458, F1/F2 require a server-injected reader bundle at the framework-free handler boundary; the real `createApp` wiring uses the real adapter, so they are defense-in-depth fixes, not request-reachable HTTP probes.

### 3.4 Preserved contract (13 unchanged cases, all pass)

The real `createApp` runtime still shows: 67 migrations + integrity/foreign keys + 4 real loopback-IdP sessions; owner/observer 200 fidelity with the real adapter, injected `v7Now` (+2h) and no business writes/files (only session heartbeat excluded); 401 for signed-out/forged/revoked sessions before authz and anonymous POST 401; non-member/foreign/owner-foreign/missing 404 indistinguishable with no report; role-without-read, archived project/workspace 403 and restore 200; explicit project-read share 200 and revoke 404; authorized non-GET 405 + `Allow: GET`, spoof body not echoed; query/non-identity header spoof ignored and self-asserted identity headers 400; URI-encoded ids one-decode matching, encoded slash gate 404, near-miss never 200; `:memory:` 67 migrations/200/404/503 with no writes; corrupt state 503 without repair, corrupt lifecycle 403, missing file 503 `state_unavailable`; read-only helper leaves DB/WAL bytes unchanged with only empty WAL/SHM sidecars; static wiring guard still passes.

## 4. Findings and limits

**New findings: none.** F1–F4 are verified fixed in the merged source; all previously open defect probes were refreshed to the fixed contract and pass. There is no residual failure in the revalidated wired suite.

1. **Validation only:** the only source-side change is to the validation test's defect probes + test-scoped instrumentation; no runtime/wiring/migration/source edit. The w458 record stays historical at base `1bd74817`; this record supersedes its F1–F4 status on current base `a3a8a204`.
2. **Wired runtime, in-process HTTP:** the real `createApp` app, gate, handler, adapter and sessions are used, but requests are `app.request` with loopback IdP only — no listening app port, real network/provider, browser, CSRF/origin, rate limit or concurrency load.
3. **Instrumentation is an observer, not a source seam:** F3 counters temporarily wrap existing objects/prototype methods for only the observed requests and restore them in `finally`. `reader 0` means no second read-only SQLite handle on the temp DB path reached `prepare`; `authorize 1` is `principalAuthz.check` (the handler's `authorizeProject`) and separately the gate's direct `principalAuthz.authorize`. It is not a kernel syscall audit.
4. **F1/F2 are defense-in-depth:** they are exercised via the handler with server-injected bundles; the real wired path serves only the real adapter's project-bound, digest-valid report (`createApp` has no reader-injection seam). No request-reachable F1/F2 exploit is claimed.
5. **F4 is a pattern net, not exhaustive path parsing:** revalidated the existing four persisted label forms plus `/Users` and a credential-shaped label; `D:\\`, `~\\`, `file://` variants are covered by w462's independent handler-level test, not re-probed here. Other roots/UNC/relative/encoded forms were not fuzzed; evaluator redaction remains the primary boundary.
6. **Read-only proof is unchanged from w458:** canonical whole-table snapshot minus the pre-existing session heartbeat columns, no dataDir additions, and the existing byte proof after `db.close()`. Not a syscall audit or concurrency/WAL snapshot consistency test.
7. **Synthetic only:** temp SQLite with synthetic tenants/orgs/users/accounts/memberships/roles/projects and four loopback-IdP users under `os.tmpdir()`; no owner data, provider or secret. Temp dirs are removed in `withRuntime` `finally`.
8. **Full/package suite failures are pre-existing/environmental** in untouched files (see §5); they were not fixed, skipped or suppressed.

## 5. Verification

Final results on `a3a8a204` in this worktree, after the staged change set (no source edits):

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p108-project-health-route-wired-validation.test.js` | **16 tests · 16 pass · 0 fail · 0 skipped**, exit 0 (2.65 s) |
| focused project-health suite — 8 files: the wired validation + wired/route/adapter/route-validation/route-fixes/route-fixes-validation tests + product `projectHealth.test.js` | **108 tests · 108 pass · 0 fail · 0 skipped**, exit 0 (16.8 s) |
| local-runtime package: `cd apps/local-runtime && node --test --test-concurrency=2 test/*.test.js` | **2389 tests · 2318 pass · 1 fail · 70 skipped · 0 cancelled**, exit 1; all 16 wired tests passed (log lines 2261–2276); 1 unrelated branch-name failure (§5.1) |
| full repo: `npm test` (root, 26 workspaces) | **exit 1 — 4512 tests · 4438 pass · 2 fail · 72 skipped · 0 cancelled**; all 16 wired tests passed (log lines 4658–4673); 2 unrelated failures (§5.1) |
| `node scripts/secret-scan.mjs` (three scoped files staged) | **passed · 1922 tracked text files · 0 findings (current tree only)**, exit 0 |
| `git diff --cached --check` / `git status --short` | clean; staged scope is exactly the three files in §1 |

### 5.1 Package/full failures (untouched files; pre-existing/environmental)

1. `v10-r01-real-source-manifest.test.js:467` — "main-generated evidence must be checked on that main branch": actual branch `swarm/v71-p108-project-health-wired-fixes-validation` vs expected `main` (same on-branch guard w458 saw; unrelated).
2. `v64-owner-migration.test.js:492` — `TypeError: fetch failed` / `ECONNRESET` inside the full run only; standalone rerun **14/14 pass** (1.6 s), the same concurrency-flake class w458 saw.

The package run failed only on (1). The full run also hit (2) once. Both runs rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a side effect; restored with `git checkout --` before staging and not part of the commit. All 16 wired tests passed inside both runs.

## 6. Handoff

- Independent revalidation result: **PASS, no new findings**. The w458 wired validation's F1–F4 probes now match the merged w455 fixed contract and the full 16-case wired suite passes on `a3a8a204`.
- Lead/integrator may take this branch as validation evidence. It changes no runtime behaviour, wiring, migration or existing source test outside the scoped defect probes.
- The branch is not merged, rebased or pushed; the commit SHA is reported to the lead and is the tip of `swarm/v71-p108-project-health-wired-fixes-validation`.
