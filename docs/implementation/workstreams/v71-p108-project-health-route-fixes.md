# V7.1 P1-08 — SW-455/P1-08 project health route fixes for w447 findings F1–F4

> **Status:** **FIXED · FIXTURE_TESTED** — the four open w447 findings are fixed in `projectHealthRoute.js`; 5 new regression tests plus the updated defect probes pass. **No app.js/v3-client wiring or UI changes.**
> **Task ID:** SW-455/P1-08 · **Branch:** `swarm/v71-p108-project-health-route-fixes` · **Base:** `611c45e78bb88308e11bd32efdb04ac0abc286dc`
> **Worktree:** `.worktrees/worker-455-project-health-fixes` · **Worker:** `w455-project-health-fixes`
> **Timeline:** `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0
> **Labels:** FIXTURE_TESTED · SYNTHETIC · READ_ONLY · F1_F2_F4_DEFENSE_IN_DEPTH · F3_ERROR_CLASSIFICATION

**Headline:** the route now recomputes `report.digest` against the exact report being returned (F1), rejects a reader bundle unless `report.project.id` and `provenance.projectId` both equal the authorized path `projectId` (F2), classifies an out-of-range numeric injected clock as **500 `project_health_route/invalid_configuration`** (F3), and withholds `/workspace`, `D:/`, `~/` and `file:/` path forms (F4). Valid 200, 401/403/404/405 ordering, `Allow: GET`, `cache-control: no-store` and read-only bytes are preserved. The route remains unwired in `app.js` (w447 G1, unchanged).

## 1. Files changed — scoped only

| File | Change |
|---|---|
| `apps/local-runtime/src/projectHealthRoute.js` | F1 recomputed digest check, F2 project/provenance binding, F3 clock range guard, F4 widened `UNSAFE_PATTERNS`. |
| `apps/local-runtime/test/v7-p108-project-health-route-fixes.test.js` | **NEW** — 5 regression tests (F1–F4 plus a real-SQLite preserved-contract test). |
| `apps/local-runtime/test/v7-p108-project-health-route-validation.test.js` | **minimal w447 defect-probe update only** — F1–F4 tests now assert the fixed behaviour. |
| `docs/implementation/workstreams/v71-p108-project-health-route-fixes.md` | **NEW** — this record. |

No changes to `projectHealthAdapter.js`, `projectHealth.js`, `app.js`, `v3-client`, manifests, lockfiles, migrations or other tests. `projectHealthRoute.js` is the only source file changed.

## 2. Fixes

### F1 — report digest recomputed (500 `invalid_reader_result`)

- Imports `digestProjectHealth` from `packages/shall-product/src/projectHealth.js`.
- After the response body is built by explicit allowlist and cloned, `hasValidReportDigest(body.report)` recomputes the canonical SHA-256 and requires `digestProjectHealth(body.report) === body.report.digest`.
- The old format-only check (64 lowercase hex) remains as an early shape check; it is no longer the only digest check.
- A tampered status, summary count or label with an unchanged old digest is rejected **500 `project_health_route/invalid_reader_result`** with a fixed `{code,error}` body and `cache-control: no-store`.
- The check binds content integrity only; it does not re-run semantic evaluation of the DTO (a tampered DTO with a recomputed matching digest is accepted — this is the documented boundary of a digest check).

### F2 — bundle bound to the authorized path projectId (500 `invalid_reader_result`)

- `isValidAdapterBundle(bundle, nowIso, projectId)` now requires `report.project.id === projectId` and `provenance.projectId === projectId`.
- A real bundle for another project (valid digest, same injected instant) is rejected before any report is returned; the fixed error message does not echo the other project id.
- Missing `report.project.id` or `provenance.projectId` also fails closed. The positive-control matching bundle remains 200.

### F3 — out-of-range numeric clock is `invalid_configuration`

- `injectedNowIso` rejects finite numeric values outside the ECMAScript Date range (`|ms| > 8_640_000_000_000_000`) and wraps `new Date(ms).toISOString()` in a catch, returning `null`.
- The handler already maps `null` to **500 `project_health_route/invalid_configuration`**; no reader call occurs and authorization/clock ordering is unchanged.
- Non-finite numbers (`NaN`, `Infinity`) take the same path. In-range epoch milliseconds still normalize to the canonical ISO instant.

### F4 — wider path safety net (500 `unsafe_response`)

`UNSAFE_PATTERNS` now covers:

| Form | Detection added |
|---|---|
| `/workspace/...` | Added `workspace` to the POSIX root list. |
| `D:/...`, `d:\...` | Drive-letter paths accept `/` or `\` and require a non-identifier boundary before the letter, avoiding `http://` false matches. |
| `~/...`, `~\...` | Home-relative path pattern. |
| `file:/...`, `file://...` | `file:` URI pattern accepts one or two slashes, case-insensitive. |

The final safety scan still runs on the allowlisted response body, so extra bundle fields are never scanned/echoed. A payload with an unsafe path is withheld as **500 `unsafe_response`** regardless of digest state; safe-looking content with a stale digest is **500 `invalid_reader_result`** (see §3).

## 3. Ordering decision: content safety before stale-digest rejection

The candidate response body is checked by `containsUnsafeText` before the digest is recomputed. An unsafe report is therefore never returned; an unsafe payload with a stale digest gets `unsafe_response`, while a safe-looking stale-digest payload gets `invalid_reader_result`. This preserves the existing safety-net contract/tests in the owner route test that mutate a report label without recomputing the digest and expect `unsafe_response`.

Both paths are 500, content-free fixed errors, no partial report and `cache-control: no-store`. The new F1 test uses safe content (status/summary) so it exercises the digest rejection itself; the updated F4 tests recompute the digest so they exercise the widened safety net independently of F1.

## 4. Tests

- New file `v7-p108-project-health-route-fixes.test.js` — **5 tests / 5 pass**:
  1. F1 valid 200; tampered `status` and nested `summary.reasonCount` with old digest → 500 `invalid_reader_result`; no report; recomputed digest accepted again (proves digest binding).
  2. F2 other-project bundle (valid digest), report/provenance id mismatch with valid report digest, missing ids → 500 `invalid_reader_result`; matching id → 200.
  3. F3 `±8_640_000_000_000_001` / `±1e20` / `Infinity` / `NaN` numeric clocks → 500 `invalid_configuration`, authorize 1 / now 1 / read 0; in-range epoch ms → 200 at the canonical instant.
  4. F4 seven probes (`/workspace/...`, `D:/...`, `d:\...`, `~/...`, `~\...`, `file:/...`, `FILE:///...`) with recomputed digest → 500 `unsafe_response`; benign label → 200.
  5. Preserved contract against a real 67-migration temp SQLite + real `createProjectMembershipAuthorizer` + real `assessProjectHealthFromSqlite`: valid 200 with matching ids and digest; missing auth → 401; POST → 405 + `Allow: GET`; reader/authorizer/clock not called on 401/405; directory listing and SHA-256 hashes unchanged (no writes).
- Minimal update only to w447 F1–F4 defect probes in `v7-p108-project-health-route-validation.test.js`: titles/assertions now expect 500 `invalid_reader_result` (F1/F2), 500 `invalid_configuration` (F3), 500 `unsafe_response` with recomputed digest or persisted label (F4). The other 15 validation tests are unchanged and still pass.

## 5. Verification

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p108-project-health-route-fixes.test.js apps/local-runtime/test/v7-p108-project-health-route-validation.test.js apps/local-runtime/test/v7-p108-project-health-route.test.js` | **40 tests · 40 pass · 0 fail · 0 skipped** |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p108-project-health-adapter.test.js packages/shall-product/test/projectHealth.test.js <owner route, validation, fixes>` | **78 tests · 78 pass · 0 fail · 0 skipped** |
| full suite `npm test` | **exit 1 — 4379 tests · 4304 pass · 5 fail · 70 skipped**; all 5 failures are pre-existing/environmental, none in project-health (§5.1) |
| `node scripts/secret-scan.mjs` | **passed: 1872 tracked text files · 0 findings** (exit 0) |
| `git diff --check` / scoped status | **clean**; only the four scoped files |

- Existing owner route tests remain unmodified and pass, including their path/credential safety-net expectations (see §3).

### 5.1 Full-suite failures (unrelated; none in project-health)

The only failing workspace was `apps/local-runtime` (2288 tests · 2215 pass · 5 fail · 68 skipped); the other 25 workspaces had 0 failures (2091 tests · 2089 pass · 2 skipped). All project-health tests, including the new fixes file and the updated validation file, passed inside the full run. The 5 failures:

1. `v10-r01-real-source-manifest.test.js:390` — committed evidence expects branch `main`, this branch is `swarm/v71-p108-project-health-route-fixes`. Standalone rerun confirms.
2. `v10-r03-synthetic-portfolio-rehearsal.test.js:2797` and `:2818` — two failures caused by a leftover `shall-v10-r03-sw352-*` temp dir matching the prefix while other agents' full suites ran in parallel; standalone rerun **20 tests / 20 pass**. Not caused by this change.
3. `v10-r05-additional-fault-evidence.test.js:1006` — recorded `runWatchdog.js` fingerprint bytes 44741 vs live 45018. Standalone rerun confirms (base `611c45e7` evidence drift).
4. `v10-r05-watchdog-quota-validation.test.js:689` — same `runWatchdog.js` fingerprint bytes 44741 vs 45018. Standalone rerun confirms.

The full run rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with `git checkout --` and is not committed.

### 5.2 Limits (explicit)

1. **F1/F2/F4 remain defense-in-depth**: the reader and authorizer are server-owned injected dependencies; these fixes harden the route against a buggy/mis-wired/compromised reader or a bad bundle, not a new request-reachable exploit.
2. **F1 verifies the digest, not semantics**: a reader that returns a semantically inconsistent report and recomputes its digest will pass. The route does not re-evaluate health.
3. **F4 is a pattern safety net, not a path resolver**: it adds the requested forms but does not enumerate every absolute-path syntax (e.g. other POSIX roots, UNC `\\server\share`, relative paths). The adapter/evaluator redaction remains the primary boundary.
4. **F3** changes only error classification; both before and after the route failed closed with no reader call.
5. **No app.js/auth-gate wiring** (G1 unchanged): handler-level and in-process tests only; no live session/IdP/cookie/CSRF/network test.
6. Temp SQLite fixtures are synthetic under `os.tmpdir()`; no real owner data, network or provider. Read-only proof is directory hash comparison plus a read-only DB handle, not a syscall audit.

## 6. Handoff

- Lead/integrator may merge this slice; it touches only the route source and tests (plus this record). The route stays unwired; w447 G1/G2/G3 remain open as recorded in the audit doc.
- No merge, rebase, push or edits outside this worktree were performed.
