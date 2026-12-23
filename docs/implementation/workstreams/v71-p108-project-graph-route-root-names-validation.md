# V7.1 P1-08 — independent validation of the SW-470 project graph route bare-root fix (w460-R1) (SW-476/P1-08/R05)

**Status:** **W460_R1_FIX_CONFIRMED_INDEPENDENTLY · FIXTURE_TESTED** — independent validation only, **NO source edits**. At base `84a4d5d8` (merge of the SW-470 fix `e2fc5c4c`), `/`, `/workspace`, `/Users`, `/tmp`, `/etc`, `/workspace/x` in node names, metadata keys/values and `testCommands` are withheld with the fixed 500 `project_graph_route/unsafe_response` and the value is absent. A persisted `projects.name='/workspace'` read through the real adapter is withheld and leaves the DB unchanged. No new finding was identified in the tested scope. The route remains **UNWIRED**.
**Task:** SW-476 / P1-08 / R05 · **Branch:** `swarm/v71-p108-project-graph-route-root-names-validation` · **Base:** `84a4d5d8c5f33813605493822fd4e486c8f0b5a8` (merge of fix commit `e2fc5c4cb09c7548e9ebde0966e8fc936dc37c30`) · **Worktree:** `.worktrees/worker-476-graph-root-audit`
**Timeline:** `tree-5b69afa374319480` · task `SW-476/P1-08/R05` · **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, darwin/arm64
**Under test:** `apps/local-runtime/src/projectGraphRoute.js`; real `projectGraphAdapter`; real 67-migration temp SQLite; the w460 R1 record in `docs/implementation/workstreams/v71-p108-project-graph-route-fixes-validation.md`; the w470 fix record `docs/implementation/workstreams/v71-p108-project-graph-route-root-names.md` and its regression test; prior owner tests.
**Evidence:** `reports/evidence/v71-p108-project-graph-route-root-names-validation-2026-12-23.json` (185 recorded evaluations, 185 passed, 0 failed) · **Test:** `apps/local-runtime/test/v7-p108-project-graph-route-root-names-validation.test.js` (NEW, 10 `node:test` tests)

> **Validation only:** no existing file was modified, no source/wiring/route/UI/scheduler/migration/package-export file was changed, and no self-certification, release-readiness or routing-readiness claim is made. The three files below are the only additions. The full-suite side effect on `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was reverted and is not committed.

## 1. Scope files (all NEW)

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p108-project-graph-route-root-names-validation.test.js` | NEW — independent w476 harness + 10 tests, 185 recorded evaluations |
| `docs/implementation/workstreams/v71-p108-project-graph-route-root-names-validation.md` | NEW — this validation record |
| `reports/evidence/v71-p108-project-graph-route-root-names-validation-2026-12-23.json` | NEW — machine-readable evaluations, observations, findings, limits, external verification |

No source/adapter/core/test/doc/evidence file outside these three was changed by this slice. The route/adapter/core SHA-256 digests recorded in the evidence match base `84a4d5d8` before and after the focused run, the route module is still imported by no runtime source, and `app.js`/`index.js` do not mention it (all asserted).

## 2. Method — independent of the w470 regression file

- A **new w476 fixture** (ids `tenant-w476`, `org-w476`, `ws-w476-main`/`-other`, `p-w476-main`/`-other`, `repo-w476-main`/`-other`, synthetic description/domain/path sentinels and `@w476/main` observations) is created in a fresh temp SQLite file: all **67 real `shall-store` migrations** (`0001_init` → `0067_v66_schedules`), `PRAGMA journal_mode = WAL` before migration then DELETE for byte-exact snapshots. Synthetic rows/observations only; no owner database, real account, IdP, cookie, network, live server or real credential is touched. Temp dirs are removed in `after()`.
- Auth is a fake verified-session `authContext` plus a fake `authorizeProject` decision shaped like `PrincipalAuthorizationService.check()`. The handler, adapter, SQLite read and the route's fail-closed validator are the real modules.
- This is an **independent harness**: own fixture ids/sentinels, own assertion helpers, malformed-content generators and evidence bookkeeping; it does not import or reuse the w470 test's fixtures or helpers.
- Every negative probe **re-seals the unkeyed `graph.digest`** with `digestProjectDependencyGraph` (and `provenanceDigest` with `digestProjectGraphProvenance` for provenance-note probes) and asserts the re-sealed digest differs from the original, so a 500 is the final content safety net (`unsafe_response`), not a stale-digest validity failure. A stale-digest control without re-seal must still return 500 `invalid_reader_result`.
- Root probes cover **6 roots** (`/`, `/workspace`, `/Users`, `/tmp`, `/etc`, `/workspace/x`) × **6 node kinds** (`project`, `workspace`, `repository`, `shared_package`, `api_spec`, `manifest`) for `name` (36 cases), and the same roots × kinds × 3 channels (`metadata` key, `metadata` value, `testCommands`) = 108 cases. Each case asserts exact fixed `{error, code}` body, `cache-control: no-store`, value absent and `read` called once.
- Value absence for the bare `/` is asserted **field-by-field** (no response string value or object key equals `/`) because the fixed error code itself contains one `/` separator (`project_graph_route/unsafe_response`); every other root is additionally asserted by raw substring absence. This matches the w470 regression file's special-case for `/`.
- Evidence is opt-in only: `SHALL_W476_PROJECT_GRAPH_ROUTE_ROOT_NAMES_VALIDATION_EVIDENCE=<path>`; the default focused run writes nothing.

## 3. What the evidence establishes (independent confirmations)

| Area | Result | Evidence anchor |
|---|---|---|
| Fixture / boundary | **PASS** — 67 migrations, 1/1/2/2/2 seeded rows, 169 tables; route still unwired; route imports only graph core + adapter | `schema` evaluations |
| Source integrity | **PASS** — route `bef78cf9…`, adapter `b72369ce…`, core `7940bd6f…` SHA-256 equal base `84a4d5d8` before and after the focused run | `source` evaluation |
| Root node names | **PASS** — all 6 roots × 6 node kinds (36 cases) -> 500 `project_graph_route/unsafe_response`, exact fixed body, value absent, digest re-sealed | `observed.roots.nameCases` |
| Root metadata keys / values / testCommands | **PASS** — all 6 roots × 6 node kinds × 3 channels (108 cases) -> 500 `unsafe_response`, value absent, digest re-sealed | `observed.roots.metadataTestCommandsCases` |
| Persisted `/workspace` | **PASS** — copied temp SQLite `projects.name='/workspace'` → real adapter → handler returns 500 `unsafe_response`, `/workspace` absent, DB bytes/rows/directory unchanged, row still `/workspace` (never rewritten) | `observed.persisted` |
| Prior 17 F4 forms | **PASS** — all 17 forms (`/workspace/...`, `/Users/...`, `/data/...`, `/usr/...`, `D:/...`, `D:\...`, `~/...`, `~\...`, `file:/...`, `file:///...`, `https://...`, UNC, GitHub/npm/Slack/AWS/Stripe-shaped tokens) still 500 `unsafe_response`, value absent, after re-seal | `observed.f4` |
| Benign controls | **PASS** — `@w460/main`, `acme/main`, ordinary names, and mid-string metadata (`acme/main package @w460/main`, `docs/workspace/plan`) stay 200 after digest re-seal; repository name `acme/main` included | `observed.benign` |
| Valid baseline | **PASS** — real SQLite → adapter → handler 200: exact v1 response shape, actor from verified session only, single project/workspace/repo scope, graph digest recomputed, `provenanceDigest` not echoed, 9 content sentinels/foreign scope absent, call order `authorize → expectedScope → now → read` once each, DB bytes/rows/dir unchanged | `observed.valid` |
| Gates / zero clock | **PASS** — 401 missing/invalid/revoked/mismatched auth with 0 authorize/clock/read; 400 malformed ids with 0 calls; 403 explicit deny, 404 non-member (authorize once, clock 0, read 0); POST/HEAD/PUT/DELETE/PATCH 405 `Allow: GET` with 0 authorize/clock/read; 401 before 405; valid GET 200 with exactly one clock read | `observed.gates` |
| Digest re-seal negative controls | **PASS** — `/workspace` name with original digest → 500 `invalid_reader_result`; same tamper re-sealed → 500 `unsafe_response`; safe re-sealed name → 200; re-sealed provenance note starting `/` → 500 `unsafe_response`; re-sealed safe provenance note → 200 (documented unkeyed-digest limit) | `observed.digest`, `evaluations` group `digest` |
| Recorded evaluations | **PASS** — 185 total, 185 passed, 0 failed; every `observed` group populated | `evaluationSummary`, `observed` |

## 4. Findings

| ID | Severity | Status | Finding | Evidence |
|---|---|---|---|---|
| w460-R1 | Low | **FIXED_CONFIRMED_INDEPENDENTLY** | The bare single-segment POSIX root echo is closed by SW-470. `/`, `/workspace`, `/Users`, `/tmp`, `/etc`, `/workspace/x` are withheld with the fixed 500 `unsafe_response` in node names, metadata keys/values and `testCommands`; persisted `projects.name='/workspace'` is withheld and the DB is unchanged; all 17 prior F4 forms still reject; benign one-slash names and mid-string metadata stay 200. | `observed.roots`, `observed.persisted`, `observed.f4`, `observed.benign` |

**New findings:** none in the tested scope. This is independent validation evidence only — not a certification, release approval or routing-readiness claim.

## 5. Focused evidence run

```bash
SHALL_W476_PROJECT_GRAPH_ROUTE_ROOT_NAMES_VALIDATION_EVIDENCE=reports/evidence/v71-p108-project-graph-route-root-names-validation-2026-12-23.json \
  node --test apps/local-runtime/test/v7-p108-project-graph-route-root-names-validation.test.js
```

- **10 tests · 10 pass · 0 fail · 0 skipped** (≈3.2 s); **185 recorded evaluations · 185 passed · 0 failed**; `result.verdict: W460_R1_FIX_CONFIRMED_INDEPENDENTLY`.
- Seven-file focused graph suite (`adapter`, `route`, w440 `route-validation`, w450 `route-fixes`, w460 `route-fixes-validation`, w470 `root-names`, new w476 `root-names-validation`): **89 tests · 89 pass · 0 fail · 0 skipped** (≈24.4 s; 79 pre-existing + 10 new).
- The default focused run (no env var) writes nothing; the evidence path above is the only written file.

## 6. Full / package suites and secret scan

- **Full local-runtime package run** — `npm test --workspace @shall/local-runtime --if-present`: **exit 1 · 2,408 tests · 2,334 pass · 4 fail · 70 skipped** (≈204.6 s node duration). Failures:
  - `test/v10-r01-real-source-manifest.test.js:390` (assertion `:467`) — pre-existing branch guard: main-generated evidence must be checked on `main`; actual branch `swarm/v71-p108-project-graph-route-root-names-validation`.
  - `test/v7-p108-project-health-route-wired-validation.test.js:998` (assertion `:1051`) — stale W458 "F4 open" assertion expects `/workspace/w458-private/persisted-label` to be **200**; the project-health route (SW-455 hardening `00c08480`) now returns fixed **500** `project_health_route/unsafe_response`.
  - `test/v7-p108-project-health-route-wired-validation.test.js:1063` (assertion `:1075`) — stale W458 "F3 open" assertion expects an out-of-range finite health clock to be `internal_error`; the hardened route now returns `project_health_route/invalid_configuration`.
  - `test/v7-p108-project-health-route-wired-validation.test.js:1100` (assertion `:1146`) — stale W458 "F1/F2 open" assertion expects a tampered health bundle to be served 200; the hardened health route now rejects it with 500.
  - **All four are pre-existing at base 84a4d5d8 and unrelated to SW-476:** SW-455 health hardening `00c08480` is an ancestor of base; its merge `61eb5410` landed after the w458 wired validation merge `128443fa` and did not update that wired validation test (git log for the test lists only `0e917353`). Neither failing test file mentions `projectGraph`/`project_graph` (grep count 0), and both are unchanged by SW-470. Standalone reruns reproduce: health wired validation **16 tests · 13 pass · 3 fail**, r01 manifest **6 tests · 5 pass · 1 fail**.
  - The full run rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was **reverted** with `git checkout --` and is not committed.
- **Repo-wide `npm test`** — **exit 1 · 26 workspace test scripts · 4,531 tests · 4,455 pass · 4 fail · 72 skipped**; all 4 failures are in the `@shall/local-runtime` block (2,408 tests, 2,334 pass, 4 fail, 70 skipped) and are exactly the four above; no other workspace test script failed. The full run rewrote the v64 evidence file again; it was reverted again.
- **Secret scan** — `npm run secret-scan`: **passed — 1925 tracked text files, 0 findings** (run after staging the three new files; synthetic credential-shaped values are assembled at runtime and never stored literally).
- `git diff --check` clean; no failing/untracked file outside the three new scope files; no live server, port, watcher or background job left by this work. New test temp dirs are removed in `after()`.

## 7. Limits

1. **Validation only.** Three NEW w476 files; no source/test/doc outside scope; route remains **UNWIRED** (`app.js`/`index.js` untouched and asserted to not mention the route; route imported by no runtime source). No live HTTP/central auth gate/cookie/session IdP/real membership rows are exercised; valid 200/405/auth are the framework-free handler contract.
2. **Synthetic fixtures only.** Fresh temp SQLite with all 67 real migrations, synthetic rows and observations; fake verified-session context plus fake `authorizeProject` decision shaped like `PrincipalAuthorizationService.check()`. No owner DB, real account, IdP, network or real credential was touched; temp dirs are removed in `after()`.
3. **Response safety net only.** The persisted SQLite row may still contain a leading-slash name (asserted: `projects.name` stays `/workspace` after the withheld read); it is simply never returned. Leading-slash response strings are conservatively withheld by design, including legitimate-looking absolute-path metadata. The fixed `route.path` (`/api/v1/v7/projects/:projectId/graph`) is the one excluded trusted leading-slash value; any new trusted leading-slash field would be withheld unless intentionally excluded the same way.
4. **Unkeyed digests.** `graph.digest` and `provenanceDigest` are unkeyed SHA-256: they detect changed content, not a reader that recomputes both. Negative probes re-seal the relevant digest(s) so rejection comes from the content safety net; a re-sealed safe provenance note stays 200 (documented limit). The strict semantic validator is the primary guard; this is not request-reachable input in the tested handler contract.
5. **Bare `/` absence nuance.** The fixed error code contains one `/`, so bare-root absence is asserted field-by-field (no string value/key equals `/`), while all other roots are also checked by raw substring absence. No root value is echoed in any probe.
6. **Mid-string-relative semantics.** Text such as `docs/workspace/plan` is treated as safe because it neither starts with `/` nor has a path boundary before the inner `/workspace/`; this is the documented boundary semantics, not a claim about absolute paths. The task's benign forms `@w460/main`, `acme/main` and mid-string metadata are covered.
7. **Full-suite failures are pre-existing.** The four failures above are recorded as they occurred, not fixed or suppressed; they are branch-dependent (`main` guard) or stale w458 "open finding" assertions in the project-health route after SW-455 hardening, and none touches project graph route code. Evidence JSON is written only when `SHALL_W476_PROJECT_GRAPH_ROUTE_ROOT_NAMES_VALIDATION_EVIDENCE` is set; external suite/scan results are attached in `externalVerification` after the focused evidence run.

## 8. Integration notes

- Diff is three NEW files only (test + this doc + evidence JSON); `git diff --check` clean. The full-suite v64 evidence side effect was reverted and is not part of the commit.
- The Lead can merge `swarm/v71-p108-project-graph-route-root-names-validation` into the integration branch; the worker handoff reports the branch commit SHA.
- No validator/DTO/route contract change is proposed; no residual w460-R1 defect was found.
