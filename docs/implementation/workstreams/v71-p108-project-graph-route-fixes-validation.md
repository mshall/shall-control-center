# V7.1 P1-08 — independent validation of the SW-450 project graph route fixes (w440 F1–F4) (SW-460/P1-08/R05)

**Status:** **FIXES_CONFIRMED_WITH_RESIDUAL_LOW_R1 · FIXTURE_TESTED** — independent validation only. **NO source edits.** The w440 findings F1–F4 are independently confirmed fixed by the SW-450 slice; one **Low residual** safety-net observation (R1) remains open. The route is still **unwired** (no runtime source imports it).
**Task:** SW-460 / P1-08 / R05 · **Branch:** `swarm/v71-p108-project-graph-route-fixes-validation` · **Base / HEAD:** `64a4b69abcaae619f93d4c7bff7e53ac2e263c94` (merge of SW-450 fix commit `747d0227808630159980fc3eadf5728c276b697a`) · **Worktree:** `.worktrees/worker-460-graph-fix-audit`
**Timeline:** `tree-5b69afa374319480` · task `SW-460/P1-08/R05` · **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, darwin/arm64
**Under test:** `apps/local-runtime/src/projectGraphRoute.js`; `apps/local-runtime/src/projectGraphAdapter.js`; the w450 fix record `docs/implementation/workstreams/v71-p108-project-graph-route-fixes.md`; the w440 findings F1–F4 in `docs/implementation/workstreams/v71-p108-project-graph-route-validation.md`; existing owner tests (`v7-p108-project-graph-route.test.js`, `v7-p108-project-graph-adapter.test.js`, `v7-p108-project-graph-route-validation.test.js`, `v7-p108-project-graph-route-fixes.test.js`).
**Evidence:** `reports/evidence/v71-p108-project-graph-route-fixes-validation-2026-12-23.json` (40 recorded evaluations, 40 passed, 0 failed) · **Test:** `apps/local-runtime/test/v7-p108-project-graph-route-fixes-validation.test.js` (NEW, 15 `node:test` tests)

> **Validation only:** no existing file was modified, no source/wiring/route/UI/scheduler/migration/package-export file was changed, and no self-certification, release-readiness or routing-readiness claim is made. The three files below are the only new files; the full-suite side effect on `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was reverted and is not committed.

## 1. Scope files (all NEW)

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p108-project-graph-route-fixes-validation.test.js` | NEW — independent harness + 15 tests, 40 recorded evaluations |
| `docs/implementation/workstreams/v71-p108-project-graph-route-fixes-validation.md` | NEW — this validation record |
| `reports/evidence/v71-p108-project-graph-route-fixes-validation-2026-12-23.json` | NEW — machine-readable evaluations, observations, findings, limits, external verification |

No existing source/test/doc/evidence file is part of this slice (`git diff 64a4b69a -- <tracked>` is empty apart from the reverted full-suite side effect).

## 2. Method — independent of the w450 regression test

- A **new w460 fixture** (ids `tenant-w460`, `org-w460`, `ws-w460-main`/`-other`, `p-w460-main`/`-other`, `repo-w460-main`/`-other`) is created in a fresh temp SQLite file: all **67 real `shall-store` migrations** (`0001_init` → `0067_v66_schedules`), `PRAGMA journal_mode = WAL` before migration then DELETE for byte-exact snapshots. Synthetic tenant/org/2 workspace/2 project/2 repository rows and synthetic package+contract observations only. No owner database, real account, IdP, cookie, network, live server or real credential is touched; temp dirs are removed in `after()`.
- Auth is a fake verified-session `authContext` plus a fake `authorizeProject` decision shaped like `PrincipalAuthorizationService.check()`. The handler, adapter, SQLite read and Hono registration helper are the real modules.
- The test file is an **independent harness**: its own w460 fixture/sentinels, its own assertion helpers, malformed-content generators, cycle control bundle and residual probe; it does not reuse the w450 test's fixtures or helpers.
- Every tamper probe re-seals the unkeyed `graph.digest` (and `provenanceDigest` where a provenance mutation is involved) with the exported digest functions, so a rejection is the semantic validator, not a stale digest.
- Evidence is opt-in only: `SHALL_W460_PROJECT_GRAPH_ROUTE_FIXES_VALIDATION_EVIDENCE=<path>`; the default focused run writes nothing.

## 3. What the evidence establishes (independent confirmations)

| Area | Result | Evidence anchor |
|---|---|---|
| Fixture / boundary | **PASS** — 67 migrations, 1/1/2/2/2 seeded rows; no runtime source imports the route; `app.js`/`index.js` do not mention it; the route imports only the graph core + adapter | `evaluations` group `schema` |
| Valid handler | **PASS** — 200 from real SQLite via adapter, exact v1 response, actor derived from verified session only, scope = one project/workspace + its repositories, `graph.digest` recomputed, `provenanceDigest` not echoed; call order `authorize → expectedScope → now → read`; argument counts 2/2/0/2; one clock read; DELETE-mode DB bytes/directory entries/row counts unchanged; a read-only handle refuses INSERT and the DB stays unchanged | `observed.valid` |
| Content-free baseline | **PASS** — description/domain/local-path/URL sentinels, foreign workspace name/id and credential sentinels absent; one-slash names `@w460/main`, `acme/main` stay 200 | `observed.valid.sentinelsChecked` |
| Gates / order | **PASS** — 401 (missing/invalid/revoked/mismatch) before authorize; 401 before 405; 405 for POST/PUT/PATCH/DELETE/HEAD/OPTIONS/TRACE/lowercase `get` with `Allow: GET` and 0 authorize/clock/read; 400 malformed ids before authorize; 160-char id reaches authorize → 404; 403 denial, 404 foreign, malformed decision 500, throwing authorizer 500 without raw text, 0 clock/read; request extras ignored; invalid clock → 500 before read | group `gates` |
| **F1** corrupt SQLite | **PASS** — through the real adapter: garbage bytes, truncated 4096-byte and truncated 100-byte DB → 503 `project_graph_route/state_corrupt`; zero-byte, missing, directory, empty-schema SQLite DB → 503 `project_graph_route/state_unavailable`; fixed `{error, code}` only, no raw SQLite text/path; `ProjectGraphAdapterError` preserves `errcode` 26/14 and `cause`; route maps errcode 26/11, cause errcode, corrupt text → corrupt; errcode 5/plain typed read failure → unavailable | `observed.f1` |
| **F2** strict validator | **PASS** — after re-sealing graph digest: tampered scalar types, enums, confidence rank, name/array/metadata bounds, flags, negative staleAfterDays; duplicated node/edge ids; contradicted summary/visibility/staleness counts; dangling edge/stale/ownership refs; un-derived stale/inCycle/auto-unknown flags; fabricated cycles → fixed 500 `invalid_reader_result`. A fully re-derived **valid self-loop cycle** bundle is accepted 200 (recomputed by Kosaraju, not blanket-rejected) | `observed.f2Types`, `f2Invariants`, `controls.validSelfLoopCycle` |
| **F2** digest / provenance | **PASS** — `provenanceDigest` is present on adapter bundles, 64 lowercase hex, equals `digestProjectGraphProvenance(provenance)`; missing/uppercase/short/wrong digest, altered graph digest, content changed without re-seal, provenance note/counter changed without re-seal, extra bundle/graph/provenance/node keys → fixed 500 `invalid_reader_result`. With provenanceDigest **re-sealed**: negative/oversized/mismatched/semantic-inconsistent counters, 65 notes, 501-char note, non-safe-integer counters, non-array notes → 500 | `observed.f2Digest`, `f2Provenance` |
| **F3** structural scope | **PASS** — even with `expectedProjectScope` omitted: foreign workspace/repo in scope arrays, foreign node workspaceId/repoId, wrong workspace/repository/project nodes, null repoId on repository node, non-workspace null projectId, duplicate workspace/project nodes, missing repository node, wrong `authorizedProjectIds` → 500 `invalid_reader_result` | `observed.f3Structural` |
| **F3** trusted anchor | **PASS with wiring limit** — a real temp-SQLite `projects.workspace_id` tamper to the other workspace produces a structurally self-consistent foreign bundle; supplied `expectedProjectScope` → 500 fixed `invalid_reader_result`, body contains no foreign workspace name/id and no in-scope name. Anchor mismatch on a valid bundle (workspace/repository lists) → 500 fixed, no foreign id echo. Malformed anchor → 500 `invalid_configuration` before clock/read; throwing anchor → 500 without raw text; 403 never invokes the anchor | `observed.f3Anchor` |
| **F3** unanchored limit | **DOCUMENTED LIMIT (asserted)** — with no `expectedProjectScope` dependency the same source-row workspace tamper is accepted 200 and echoes the foreign workspace scope/name. This is the w450 documented limitation; wiring must inject a trusted server-derived resolver before claiming F3 production protection | `observed.f3Anchor.unanchoredSourceRowTamper` |
| **F4** paths / tokens | **PASS with R1** — re-sealed valid bundles (and a persisted `projects.name`) containing `/workspace/...`, `/Users/...`, `/data/...`, `/usr/...`, `D:/...`, `D:\...`, `~/...`, `~\...`, `file:/...`, `file:///...`, `https://...`, UNC path, GitHub/npm/Slack/AWS/Stripe-shaped tokens → 500 `project_graph_route/unsafe_response`, exact fixed body, value absent, no write; one-slash labels stay 200 | `observed.f4`, `observed.residual` |
| Negative controls | **PASS** — safe node/workspace name changes after re-seal stay 200 with matching digest; the w440 F2 pre-fix defect bundle (stale string + re-sealed digest) now → 500; unmodified bundle 200 and digest stable; re-sealed provenance note stays 200 (documented unkeyed-digest limit); valid self-loop cycle stays 200 | groups `controls`, `f2-*` |
| Hono helper | **PASS** — `registerProjectGraphRoute` with the anchor returns 200 on the encoded path and 405 + `Allow: GET`; anchor/authorize/read each called once | `observed.hono` |

## 4. Findings

| ID | Severity | Status | Finding | Evidence |
|---|---|---|---|---|
| w440-F1 | Medium | **FIXED_CONFIRMED_INDEPENDENTLY** | Corrupt SQLite classification through the real adapter now matches the documented split (503 `state_corrupt` vs `state_unavailable`), typed errcode/cause preserved | `observed.f1` |
| w440-F2 | Medium | **FIXED_CONFIRMED_INDEPENDENTLY_WITH_LIMITS** | Strict types/enums/bounds/counts/duplicates/references/cycles + required digest-covered provenance bounds all reject with fixed 500 `invalid_reader_result`; unkeyed digests remain a documented limit | `observed.f2*`, `controls` |
| w440-F3 | Medium | **FIXED_CONFIRMED_INDEPENDENTLY_WITH_WIRING_LIMIT** | Structural binding + optional trusted `expectedProjectScope`; source-row tamper → 500 no foreign name echo **only when the resolver is supplied**; without it still 200 foreign scope (documented) | `observed.f3*` |
| w440-F4 | Medium | **FIXED_CONFIRMED_INDEPENDENTLY_WITH_RESIDUAL_R1** | Original path/URI/token forms withheld; one narrow single-segment root form remains (R1) | `observed.f4` |
| **W460-R1** | **Low** | **OPEN_RESIDUAL** | **Single-segment well-known POSIX root names are still echoed.** `"/workspace"`, `"/Users"`, `"/tmp"`, `"/etc"` and `"/"` set as a node name (graph digest re-sealed) return **200** and the exact bare root string is in the response. The route's known-root `UNSAFE_PATTERNS` branch requires a trailing slash and the generic POSIX branch requires ≥2 segments, while the source comment (~line 949) says the known-root branch "also catches short single-segment forms" and the w450 doc says "including an explicit /workspace root". `"/workspace/"` and `"/workspace/x"` are correctly withheld 500. Fix: allow an end-of-string boundary after the known roots or reject any name starting with `/`; add bare-root probes. No deeper path, filename, secret or credential is exposed by this residual form. | `observed.residual.singleSegmentRoots`; evaluation `residual R1` |

## 5. Focused evidence run

```bash
SHALL_W460_PROJECT_GRAPH_ROUTE_FIXES_VALIDATION_EVIDENCE=reports/evidence/v71-p108-project-graph-route-fixes-validation-2026-12-23.json \
  node --test apps/local-runtime/test/v7-p108-project-graph-route-fixes-validation.test.js
```

- **15 tests · 15 pass · 0 fail · 0 skipped** (≈6.9 s); **40 recorded evaluations · 40 passed · 0 failed**; `result.verdict: FIXES_CONFIRMED_WITH_RESIDUAL_LOW_R1`.
- Five-file focused graph suite (`adapter`, `route`, w440 `route-validation`, w450 `route-fixes`, new w460 `route-fixes-validation`): **70 tests · 70 pass · 0 fail · 0 skipped** (≈28 s; 55 pre-existing + 15 new).
- The default focused run (no env var) writes nothing; the evidence path above is the only written file.

## 6. Full / package suites and secret scan

- **Full local-runtime package run** — `npm test --workspace @shall/local-runtime --if-present`: **exit 1 · 2,324 tests · 2,253 pass · 3 fail · 68 skipped**. Failures:
  - `test/v10-r01-real-source-manifest.test.js:467` — branch guard: main-generated evidence must be checked on `main`; actual branch `swarm/v71-p108-project-graph-route-fixes-validation` (pre-existing branch-dependent guard).
  - `test/v10-r05-additional-fault-evidence.test.js:1058` — fingerprint bytes mismatch for `packages/shall-execute/src/runWatchdog.js` (44741 !== 45018); reproducible standalone.
  - `test/v10-r05-watchdog-quota-validation.test.js:709` — the same runWatchdog fingerprint mismatch; reproducible standalone (those 2 files: 21 tests, 19 pass, 2 fail).
  - None of these three test files mentions `projectGraphRoute`, `projectGraphAdapter` or this validation file (grep count 0), and tracked source is identical to base. The full run rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was **reverted** with `git checkout --` and is not committed.
- **Repo-wide `npm test`** — **exit 1 · 26 workspace test scripts · 4,424 tests · 4,349 pass · 5 fail · 70 skipped**; all 5 failures are in the `@shall/local-runtime` block (the local-runtime block in this run: 2,324 tests, 2,251 pass, 5 fail, 68 skipped). In addition to the three above, two `v10-r03-synthetic-portfolio-rehearsal.test.js` assertions failed because `remainingSamePrefixEntries` was 1: a shared-`tmpdir()` collision with another concurrent process. That file **passes 20/20 when rerun alone** and no `shall-v10-r03-sw352-*` dir remains; these two failures are environmental/concurrent, not caused by this slice. The v64 side effect was reverted again.
- **Secret scan** — `npm run secret-scan`: **passed — 0 findings** (1,884 tracked text files after adding the three new files; synthetic tokens are assembled at runtime and never stored literally).
- `git diff --check` clean; no tracked diff at base; no live server, port, watcher or background job left by this work.

## 7. Limits

1. **Validation only; route remains unwired.** No live HTTP route/central auth gate/cookie/session IdP/real membership rows are exercised. The Hono check is the thin registration helper only. `app.js`/`index.js` and package exports are unchanged and route-free.
2. **Synthetic fixtures / fake auth.** Fresh temp SQLite with 67 real migrations and synthetic rows/observations; fake verified-session auth + fake authorizer shaped like `PrincipalAuthorizationService.check()`. No owner database, real account, network or real credential.
3. **F3 needs wiring.** `expectedProjectScope` is optional and trusted; when omitted, a self-consistent `projects.workspace_id` tamper is accepted 200 with the foreign workspace (asserted, matches the w450 documented limit). Production protection requires injecting a trusted server-derived resolver; the anchor binds ids only, not node label content.
4. **Unkeyed digests.** Both `graph.digest` and `provenanceDigest` are unkeyed SHA-256. Asserted control: a reader that recomputes both digests after appending a bounded provenance note is accepted 200. The strict semantic validator is the primary guard; the hashes detect accidental/naive tampering only. Not request-reachable.
5. **F1 nuance.** Zero-byte, missing, directory, empty-schema and 1-byte effectively-empty files map `state_unavailable` (SQLite errcode 1 for the last); garbage/truncated stores map `state_corrupt` via errcode 26/11. The documented errcode-1 mapping is kept rather than treating a 1-byte file as corrupt.
6. **Fixed validator bounds/shape.** Exact-key v1 adapter DTO allowlist and generous fixed limits (10k nodes, 50k edges, 5k cycles, …); a future adapter/core shape change needs an intentional validator update. Only the documented v1 shape is exercised.
7. **R1 is a residual Low safety-net gap**, not a request-reachable exploit; a reader/persisted name exactly equal to a bare well-known root is echoed (200) instead of withheld.
8. **Full-suite failures/skips are pre-existing/environmental** (branch guard, runWatchdog fingerprint drift, shared-tmpdir concurrent v10-r03 collision; 68/70 pre-existing skips). They are reported, not fixed or suppressed.
9. **Evidence JSON** is written only with the env var; external verification numbers are attached to it after the focused run and recorded in §6 above.

## 8. Handoff / integration notes

- Independent validation slice only: the Lead may merge these three NEW files; they change no runtime behaviour.
- **F3 follow-up for wiring:** supply `expectedProjectScope(authContext, projectId)` from a trusted server-derived authorization snapshot (not the mutable `projects.workspace_id` row); until then do not claim source-row tamper protection.
- **Optional Low follow-up (R1):** add an end boundary after known POSIX roots (or reject names starting with `/`); regression probes: `/workspace`, `/Users`, `/tmp`, `/etc`, `/` → 500 `unsafe_response`; keep `@w460/main`, `acme/main` → 200.
- Base / validated fix commit: `64a4b69a` / `747d0227`. Validation commit SHA is reported in the worker handoff message (tip of `swarm/v71-p108-project-graph-route-fixes-validation`).
