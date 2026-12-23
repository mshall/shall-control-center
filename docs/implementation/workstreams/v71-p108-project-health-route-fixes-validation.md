# V7.1 P1-08 — SW-462/P1-08/R05 independent validation of the w455 project health route fixes

> **Status:** **VALIDATED — F1–F4 FIXED · INDEPENDENT_FIXTURE_TESTED** — 5 new independent tests pass; related project-health suite **92/92 pass**; **no new findings**.
> **Task ID:** SW-462/P1-08/R05 · **Branch:** `swarm/v71-p108-project-health-route-fixes-validation` · **Base:** `cc7615339123f433d8948048e5ad1723ba60d344`
> **Worktree:** `.worktrees/worker-462-project-health-fixes-audit` · **Worker:** `w462-project-health-fixes-audit`
> **Timeline task:** SW-462/P1-08/R05 · **Tree:** `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0 · darwin arm64
> **Labels:** VALIDATION_ONLY · INDEPENDENT_FIXTURE_TESTED · TEMP_SQLITE · SYNTHETIC · READ_ONLY · NO_NEW_FINDINGS
>
> **Headline:** the w455 fixes are independently confirmed on the merged route at `cc761533`: a recomputed report digest rejects tampered status and nested content (`500 invalid_reader_result`); a real other-project bundle plus missing/mismatched `report.project.id` or `provenance.projectId` is rejected without echoing ids (`500 invalid_reader_result`); out-of-range, infinite and NaN numeric clocks are `500 invalid_configuration` with **reader 0**; and `/workspace`, `D:/`, `D:\`, `~/`, `~\`, `file:/` and `file://` paths are `500 unsafe_response`. A real 67-migration temp SQLite bundle + real membership authorizer still returns 200; 401/405 ordering, `Allow: GET` and unchanged bytes are preserved.

## 1. Scope — three NEW files only, zero source edits

| File | What it is |
|---|---|
| `apps/local-runtime/test/v7-p108-project-health-route-fixes-validation.test.js` | **NEW** — 5 independent `node:test` cases over the real route handler, real DB-membership authorizer and real SQLite adapter on a freshly migrated temp database. |
| `docs/implementation/workstreams/v71-p108-project-health-route-fixes-validation.md` | **NEW** — this validation record. |
| `reports/evidence/v71-p108-project-health-route-fixes-validation-2026-12-23.json` | **NEW** — machine-readable observations, test counts, source hashes, findings and limits. |

**No other file is edited.** No edits to `projectHealthRoute.js`, `projectHealthAdapter.js`, `projectHealth.js`, `v7ProjectHealthWiring.js`, `app.js`, existing tests/docs/manifests/lockfiles or migrations. The scoped commit adds only the three files above; the full-suite side effect on `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was restored with `git restore` and is not committed.

Read-only reviewed: the w455 fix record `v71-p108-project-health-route-fixes.md` and its new test, the w447 validation record and open findings F1–F4, the merged `projectHealthRoute.js` (650 lines), `v7ProjectHealthWiring.js`, the `digestProjectHealth` implementation in `packages/shall-product/src/projectHealth.js`, the w455 fix commit `00c08480` / merge `61eb5410`, and the existing owner route/adapter tests.

## 2. Method — independently written fixture, real route/authorizer/reader

- Fresh `mkdtempSync` fixture per test under `os.tmpdir()`: `health.sqlite` built with the real `migrate()` (**67** SQL migrations), `PRAGMA journal_mode` WAL then **DELETE**, `PRAGMA foreign_key_check` empty, `schema_migrations` **67** rows.
- Synthetic rows (new ids, not w455's ids): 1 tenant, 1 organization, 1 workspace, 1 active `org_owner` user/account/membership/role, and **2 projects in the same organization** (`p-health-w462-audit`, `p-other-w462-audit`). The same owner is therefore legitimately authorized for both projects, making the cross-project bundle probe a project-binding test rather than an authorization test.
- Deep-frozen fake verified-session auth context in the central gate shape (`kind:'session'`, principal, session); no live IdP, cookie/CSRF, server socket, network, provider or owner data.
- **Real** `createProjectMembershipAuthorizer({ db })` over a `new DatabaseSync(path, { readOnly: true })` handle; **real** `assessProjectHealthFromSqlite(path, projectId, { now })`; **real** `createProjectHealthRouteHandler` (no mocking of the validated source). Dependency wrappers count calls and record `authorize → now → read` events.
- Forged/tampered bundles are injected only through the reader dependency in the negative cases; the positive controls use the untouched real reader output.
- Read-only proof: `readdirSync` + SHA-256 of every file in the fixture directory before and after requests, only `health.sqlite` present, read-only DB handle refuses `UPDATE`.
- The test file does not import or share helpers with the w455 or w447 tests; assertions and fixture are new.

## 3. Observed facts

### 3.1 F1 — report digest is recomputed (verified fixed)

Starting from the real 200 bundle (`report.digest === digestProjectHealth(report)`, 64 lowercase hex), each mutation below retained a **format-valid 64-lowercase-hex digest** that no longer matched the recomputed digest. Each returned **500 `project_health_route/invalid_reader_result`** with body keys exactly `{code,error}`, `cache-control: no-store`, no `report`/`provenance` and no echo of the nested tamper sentinel. Reader was called once per case (authorize 1 / now 1 / read 1).

| Tampered report field (old digest kept) | Recomputed digest differs | Route outcome |
|---|---|---|
| top-level `status` (flipped) | yes | 500 `invalid_reader_result` |
| nested `summary.reasonCount` (+1) | yes | 500 `invalid_reader_result` |
| nested `reasons[0].message` (sentinel text) | yes | 500 `invalid_reader_result` |
| nested `dimensions.coverage.status` (flipped) | yes | 500 `invalid_reader_result` |
| nested `policy.staleAfterHours` (+1) | yes | 500 `invalid_reader_result` |
| `digest` last character (content unchanged) | yes (recompute = original) | 500 `invalid_reader_result` |

- **Pre-fix sensitivity:** all tampered reports still satisfied the old format-only gate (`/^[0-9a-f]{64}$/`, w447 F1), so that gate could not reject them; recomputation now does.
- **Boundary observed:** recomputing the digest for the same tampered status is accepted **200** again. The check binds report bytes to the digest, not semantics; this is the documented limit, not a regression.

### 3.2 F2 — bundle is bound to the authorized path projectId (verified fixed)

- The **real** other-project bundle from `assessProjectHealthFromSqlite(path, p-other-w462-audit, { now })` has `report.project.id === provenance.projectId === p-other-w462-audit` and a valid matching digest. A direct request for its own path returns **200** with matching ids (positive control).
- Serving that same real other-project bundle for the authorized `p-health-w462-audit` path returns **500 `project_health_route/invalid_reader_result`**. Body JSON and headers contain **neither project id**, no `report`, no `provenance`; authorizer 1 / now 1 / reader 1.
- The following mutations of the authorized project's real bundle were rejected **500 `invalid_reader_result`** with no id echo. For the two report-id cases the digest was **recomputed and matched**, proving the rejection is project binding, not F1; for provenance cases the report digest was already valid.

| Case | Report digest still valid | Outcome |
|---|---|---|
| `report.project.id` missing (digest recomputed) | yes | 500 `invalid_reader_result` |
| `report.project.id` changed to the other project (digest recomputed) | yes | 500 `invalid_reader_result` |
| `provenance.projectId` missing | yes | 500 `invalid_reader_result` |
| `provenance.projectId` changed to the other project | yes | 500 `invalid_reader_result` |

The authorized project's untouched real bundle still returns **200** with matching ids.

### 3.3 F3 — numeric clock range (verified fixed)

For `8640000000000001`, `-8640000000000001`, `1e20`, `-1e20`, `Infinity`, `-Infinity`, `NaN` and `Number.MAX_VALUE` as the injected numeric clock: **500 `project_health_route/invalid_configuration`**, body keys exactly `{code,error}`, `cache-control: no-store`, no `RangeError` text, **authorize 1 / now 1 / reader 0**, events exactly `['authorize','now']`.

- In-range epoch milliseconds (`NOW_MS`) still normalize to the injected ISO instant and return **200** (authorize 1 / now 1 / read 1; events `authorize → now → read`).
- Ordering preserved: unauthenticated request with `Infinity` clock returns **401 `auth/not-signed-in`** with authorize 0 / now 0 / reader 0.

### 3.4 F4 — unsafe path forms (verified fixed)

With a **valid recomputed digest**, each of these labels in `report.project.name` returned **500 `project_health_route/unsafe_response`**, fixed `{code,error}` body, `cache-control: no-store`, no sentinel echo, reader 1:

`/workspace/w462-private/leak` · `D:/data/w462-private/leak` · `D:\data\w462-private\leak` · `~/private-folder/w462-private` · `~\private-folder\w462-private` · `file:/w462-private/leak` · `file://w462-private/leak` (plus `file:///w462-private/leak`).

- A path placed in a nested allowlisted field (`reasons[0].message`) is also withheld **500 `unsafe_response`** — the scan covers the whole allowlisted body, not only the project name.
- **Persisted-label control through the real reader:** a separate fixture whose seeded project name is `/workspace/w462-private/persisted-label` is echoed by the real adapter (`report.project.name` equals the label, digest valid) and the real route still withholds it **500 `unsafe_response`** with no path echo (authorize 1 / now 1 / reader 1).
- Negative controls: benign labels `W462 Health Project` and `https://example.invalid/w462-public-docs` return **200** and are echoed.

### 3.5 Preserved contract (real 67-migration temp SQLite)

- Fixture checks: `schema_migrations` 67, `journal_mode = delete`, `PRAGMA foreign_key_check` empty, directory contains only `health.sqlite`; the read-only handle refuses an `UPDATE` and the directory hash is unchanged afterward.
- Owner GET returns **200**: `cache-control: no-store`, `readOnly:true`, actor is exactly `{source:'verified_session', userId, accountId}` (no display name/email), `projectId`, `report.project.id` and `provenance.projectId` all equal the authorized id, `report.evaluatedAt` equals `NOW_ISO`, `report.digest === digestProjectHealth(report)`, calls `authorize 1 / now 1 / read 1`, events exactly `['authorize','now','read']`.
- Missing auth → **401 `auth/not-signed-in`**; malformed auth kind → **401 `auth/invalid-context`**; missing auth + POST → **401** (auth before method); authenticated POST with an invalid id → **405 `project_health_route/method_not_allowed`**, `Allow: GET` (method before id/authorizer). None of the rejected requests increments authorize/now/read.
- A second valid read is **200**; after all requests the directory listing and every SHA-256 hash are identical to the pre-request snapshot (no writes or sidecars).
- Wiring note: `app.js` imports `v7ProjectHealthWiring.js` (SW-445) and calls `registerV7ProjectHealthRoute` at line 8432; this validation is handler-level (real handler, authorizer, reader) and does not re-exercise the live HTTP server/auth gate.

### 3.6 Pre-fix sensitivity (ad hoc, outside the committed test)

The pre-fix blob `015fa8d4:apps/local-runtime/src/projectHealthRoute.js` was loaded from git into an `os.tmpdir()` module (relative imports rewritten to absolute file URLs) with mocked dependencies; no repo file changed. The same probes produced the pre-fix findings and the fixed route now rejects them:

| Probe | Pre-fix `015fa8d4` | Fixed `cc761533` (this test) |
|---|---|---|
| untampered bundle | **200**, digest matches | **200** |
| tampered `report.status`, old digest | **200**, returned `healthy` with digest mismatch | **500 `invalid_reader_result`** |
| real-other project bundle | **200** with path id `p-health-w462-audit` but `report.project.id = p-other-w462-audit` | **500 `invalid_reader_result`** |
| out-of-range clock `8640000000000001` | **500 `internal_error`**, reader calls unchanged (3 before / 3 after) | **500 `invalid_configuration`**, reader 0 |
| `/workspace/w462-private/leak` label | **200**, path echoed | **500 `unsafe_response`** |

This matches the w447 F1–F4 findings. The pre-fix runs used mocked deps (not the real fixture) and are sensitivity evidence only, not part of the 5 committed tests.

## 4. Findings and limits

**New findings: none.** F1, F2, F3 and F4 are verified fixed in the merged source; no residual failure was observed in the required probes.

1. **Validation only:** no source edit; the fix under test is w455's merge `61eb5410` on base `cc761533`. The three files in §1 are the only additions.
2. **Handler-level, not live HTTP:** real route handler/authorizer/reader plus synthetic frozen session; no server socket, live IdP, cookie/CSRF/origin, audit/log row, rate limit or concurrency snapshot. The route is wired in `app.js` via `v7ProjectHealthWiring.js` (read only, not re-run end-to-end).
3. **Synthetic:** temp SQLite with synthetic rows under `os.tmpdir()` and fake verified-session contexts; no real owner data/network/provider. Temp dirs are removed by `t.after`.
4. **Defense-in-depth scope:** F1/F2/F4 are reader-bundle or persisted-label tamper probes; the reader/authorizer are server-owned injected dependencies. They are not request-reachable exploits in the normal wiring. F3 is error classification only (both before and after fail closed with no reader).
5. **F1 is digest binding, not semantic re-evaluation:** a reader that returns semantically inconsistent content and recomputes a matching digest is accepted; this was observed (rehashed tampered status → 200) and documented.
6. **F4 is a pattern net, not exhaustive path parsing:** exactly the required forms plus `file:///` were probed; other POSIX roots, UNC `\\server\share`, relative paths and other encodings were not. The adapter/evaluator redaction remains the primary boundary.
7. **Read-only proof is snapshot hashes + read-only handles**, not a syscall audit; no concurrent-writer or WAL-snapshot consistency test.
8. **Full suite has unrelated failures** (see §5); they were not fixed, skipped or suppressed. The r03 temp-prefix failure is environmental/committed-evidence drift; the r05 fingerprint failures are stale recorded bytes; the branch-guard failure is expected off `main`; one ECONNRESET passed standalone.
9. **Pre-fix sensitivity is ad hoc** against the old `015fa8d4` blob with mocked deps; the committed 5-test file asserts fixed behavior and structural sensitivity (tampered digest remains 64 lowercase hex) only.

## 5. Verification

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p108-project-health-route-fixes-validation.test.js` | **5 tests · 5 pass · 0 fail · 0 skipped**, exit 0 (6.4 s) |
| related focused suite: new validation + w455 fixes + w447 validation + owner route + owner adapter + route-wired + product `projectHealth.test.js` | **7 files · 92 tests · 92 pass · 0 fail · 0 skipped**, exit 0 (54.1 s) |
| full suite `npm test` (root, 26 workspaces) | **exit 1 — 4433 tests · 4357 pass · 6 fail · 70 skipped**; local-runtime 2324 tests / 2250 pass / 6 fail / 68 skipped; other 25 workspaces 0 failures. All 5 new tests passed inside this run (log lines 4557–4561). |
| `node scripts/secret-scan.mjs` | **passed · 0 findings** (final tracked tree after adding the 3 files; exact count in the evidence JSON) |
| `git diff --check` | clean |
| scoped commit | **single commit adding only the 3 new files** (commit SHA in the worker report) |

### 5.1 Full-suite failures (all in untouched files; unrelated to project-health)

1. `v10-r01-real-source-manifest.test.js:390` — branch-name guard expects `main`, actual `swarm/v71-p108-project-health-route-fixes-validation` (deterministic on this swarm branch).
2. `v10-r03-synthetic-portfolio-rehearsal.test.js:2797` and `:2818` — committed evidence vs fresh rehearsal differs in `observation.cleanup.remainingSamePrefixEntries` (stored 0, live 2 in this run); physical `/tmp/shall-v10-r03-sw352-*` leftovers were 0 after the run; standalone rerun still showed the same 2 failures (environmental/temp-prefix activity; unrelated). w455/w447 saw this suite pass standalone at other times.
3. `v10-r05-additional-fault-evidence.test.js:1006` and `v10-r05-watchdog-quota-validation.test.js:689` — recorded `packages/shall-execute/src/runWatchdog.js` bytes 44741 vs live 45352 (stale evidence at base).
4. `v64-owner-migration.test.js:492` — one `fetch failed` / `ECONNRESET`; standalone rerun **14/14 pass**.

The full run modified `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a side effect; it was restored with `git restore` and is not in the scoped commit.

## 6. Handoff

- Independent validation result: **PASS, no new findings**. Lead/integrator may take this branch as validation evidence for the w455 fix; no source change is proposed.
- The scoped commit contains only the three new files; the branch has not been merged, rebased or pushed. The final worker report carries the commit SHA and evidence-report SHA-256.
