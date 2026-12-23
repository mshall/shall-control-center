# V7.1 P1-08 — project graph route root-name safety-net fix (w460-R1) (SW-470/P1-08)

**Status:** **FIXED · FIXTURE_TESTED** — `projectGraphRoute.js` now withholds response values/keys that begin with `/` (including `/`, `/workspace`, `/Users`, `/tmp`, `/etc` and `/workspace/x`); the known-root comment is accurate. Route remains **UNWIRED** (no `app.js`/index/package-export/UI/migration change).
**Task:** SW-470 / P1-08 · **Branch:** `swarm/v71-p108-project-graph-route-root-names` · **Base:** `25413db8c6b7c12309c0b7ef49a54181be4e720f` · **Worktree:** `.worktrees/worker-470-graph-root-fix`
**Timeline:** `tree-5b69afa374319480` (no per-task leaf ID supplied) · **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, darwin arm64
**Supersedes:** the **W460-R1 (Low)** residual in `docs/implementation/workstreams/v71-p108-project-graph-route-fixes-validation.md` and its evidence JSON. Those files are **not edited** (historical baseline still says OPEN_RESIDUAL); the w460 validation test's defect probe/bookkeeping was minimally updated for the fixed behavior (see §5). This document is the superseding record.
**Under test:** `apps/local-runtime/src/projectGraphRoute.js`; real `projectGraphAdapter`; real 67-migration temp SQLite; owner/regression tests.

## 1. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/src/projectGraphRoute.js` | Reject any response string/key starting with `/`; per-string scan; end boundary on known-root pattern; accurate comments |
| `apps/local-runtime/test/v7-p108-project-graph-route-root-names.test.js` | **NEW** — 9 tests covering R1 roots, leading-slash values/keys, preserved benign names, all earlier F4 probes, 200/405/auth gates, persisted-DB probe |
| `apps/local-runtime/test/v7-p108-project-graph-route-fixes-validation.test.js` | **minimal R1 defect-probe/bookkeeping update only** (former 200-acceptance probe now expects 500; finding status/verdict/limits/header note corrected) |
| `docs/implementation/workstreams/v71-p108-project-graph-route-root-names.md` | **NEW** — this handoff |

No `app.js`, adapter, graph core, UI, scheduler, migration, package manifest/export, evidence JSON or unrelated test was touched. No new dependency/lockfile.

## 2. Finding W460-R1 root cause

The final content safety net scanned `JSON.stringify(body)` against `UNSAFE_PATTERNS`:

- the generic POSIX absolute-path branch required **two or more** segments (`/a/b`), so it did not match `/workspace`;
- the known-root branch listed `Users|home|tmp|var|etc|...|workspace|...` but required a **trailing slash**, so it did not match a bare `/workspace`, `/Users`, `/tmp`, `/etc`;
- the bare root `/` matched nothing;
- the source comment claimed the known-root branch "also catches short single-segment forms" and the w450 doc said "including an explicit `/workspace` root" — both inaccurate for the bare root.

A reader bundle (or persisted `projects.name`) set exactly to a bare root with the unkeyed graph digest re-sealed returned **200** and echoed that root string. No deeper path, filename, secret or credential was exposed by the residual form.

## 3. Fix

- **`containsUnsafeString(text)`** (new, in the safety-net section): any string that **begins with `/`** is unsafe, then the existing `UNSAFE_PATTERNS` are applied. Every POSIX absolute path begins with `/`, so this covers `/`, `/workspace`, `/Users`, `/tmp`, `/etc`, `/workspace/x` and any other leading-slash form. It is scan-time behavior only; the adapter/route DTO/validators are unchanged.
- **`containsUnsafeValue(value)`** (new): walks the scanned response object recursively instead of one JSON string. It tests **string values, array entries and object keys** with `containsUnsafeString`, so a leading slash is judged per value (including arbitrary `metadata` keys/values, `testCommands`, node names, etc.) and the leading-slash rule cannot collide with JSON syntax. The fixed `route.path` (`/api/v1/v7/projects/:projectId/graph`) is still **not** part of the scanned object.
- **`UNSAFE_PATTERNS` known-root branch**: the trailing `\/` was replaced with `(?:$|[^A-Za-z0-9._~@+-])`, so a bare known root or one followed by punctuation is matched inside a string as well as at a value start. The generic multi-segment POSIX pattern, drive/UNC, tilde, file:/scheme:// URI, and credential-token branches are unchanged.
- **Comments corrected**: header and `UNSAFE_PATTERNS` comments now describe `startsWith('/')` coverage and the end-boundary known-root branch.

Behavior (handler result):

| Value (as a node name or any scanned response string/key) | Result |
|---|---|
| `/`, `/workspace`, `/Users`, `/tmp`, `/etc` | **500 `project_graph_route/unsafe_response`**, fixed body, value absent |
| `/workspace/x`, `/workspace/`, `/Users/x/y`, `/home/w470/x`, `/a`, `/single-segment`, `/@scope/pkg`, `/-dash` | **500 `unsafe_response`** |
| `/workspace` / `/` as `metadata` value, `metadata` key `/etc`, `testCommands` entry `/tmp/x` | **500 `unsafe_response`** |
| `@w460/main`, `acme/main`, `W470 Ordinary Project Name` | **200** unchanged (one mid-string slash, not absolute-path boundary) |
| `https://w460.invalid/private/x` | **500 `unsafe_response`** unchanged (URI policy) |
| Earlier F4 forms: `/workspace/...`, `/Users/...`, `/data/...`, `/usr/...`, `D:/...`, `D:\...`, `~/...`, `~\...`, `file:/...`, `file:///...`, UNC, GitHub/npm/Slack/AWS/Stripe tokens | **500 `unsafe_response`** unchanged |
| Valid bundle / normal names / benign `acme/main` metadata | **200**, digest and read-only bytes unchanged |
| No auth / malformed auth / denied member / POST | **401 / 401 / 404 / 405 Allow: GET** unchanged (no clock/read on 405) |

A persisted `projects.name = '/workspace'` read through the real adapter → **500 `unsafe_response`**, value not echoed, DB bytes unchanged.

## 4. Tests

Focused command (from this worktree):

```bash
node --test apps/local-runtime/test/v7-p108-project-graph-adapter.test.js \
  apps/local-runtime/test/v7-p108-project-graph-route.test.js \
  apps/local-runtime/test/v7-p108-project-graph-route-validation.test.js \
  apps/local-runtime/test/v7-p108-project-graph-route-fixes.test.js \
  apps/local-runtime/test/v7-p108-project-graph-route-fixes-validation.test.js \
  apps/local-runtime/test/v7-p108-project-graph-route-root-names.test.js
```

Result: **79 tests · 79 pass · 0 fail · 0 skipped** (6 files, ≈2.3 s).

New test file `v7-p108-project-graph-route-root-names.test.js` — **9 tests**:

1. valid baseline 200: normal names, `@w470/main` package value, digest, DB bytes unchanged, authorize/clock/read once;
2. valid one-slash names `@w460/main`, `acme/main` and ordinary names stay 200 after re-seal;
3. benign mid-string-slash metadata (`acme/main package @w460/main`) and one-slash repository label stay 200;
4. W460-R1: `/workspace`, `/Users`, `/tmp`, `/etc`, `/` as `project.name`, `workspace.name`, `repository.name` → 500 unsafe_response, not echoed;
5. W460-R1: string values/keys beginning `/` (`metadata` value `/workspace` and `/`, `metadata` key `/etc`, `testCommands` `/tmp/x`) → 500;
6. leading-slash absolute POSIX paths including `/workspace/x`, `/workspace/`, `/Users/x/y`, `/home/w470/x`, `/a`, `/single-segment`, `/@scope/pkg`, `/-dash` → 500;
7. all earlier w460 F4 probes (17 forms: POSIX paths, drives, tilde, file:/https/UNC, credential tokens) still 500 and not echoed;
8. 405 and auth gates unchanged: missing auth 401, malformed auth 401, denied member 404, POST 405 `Allow: GET` with 0 clock/read, valid GET 200;
9. end-to-end: persisted `projects.name = '/workspace'` through real adapter → 500 unsafe_response, not echoed, DB unchanged.

w460 validation test (`v7-p108-project-graph-route-fixes-validation.test.js`) — **15 tests · 15 pass**. Only its R1 defect probe/bookkeeping was updated because R1 is fixed: the former "currently accepted 200" assertions now call `expectUnsafe` (500); `observed.residual.singleSegmentRoots` records `{status:500, code, withheld:[...]}`; F4 status → `FIXED_CONFIRMED_INDEPENDENTLY`, W460-R1 status → `FIXED_BY_SW-470`, verdict → `FIXES_CONFIRMED_WITH_R1_FIXED_BY_SW470`; R1 limit/observation/impact/note updated to the fix; the `OPEN_RESIDUAL` count assertion flipped to 0 with 1 fixed R1. No other assertions/evaluations were changed.

Owner tests unchanged: adapter 17, route 13; w440 validation 16; w450 fixes 9 — all pass in the 79-test run.

## 5. Full / package suites and secret scan

- **Full local-runtime package run** — `npm test --workspace @shall/local-runtime --if-present`: **exit 1 · 2,372 tests · 2,299 pass · 3 fail · 70 skipped**. Failures:
  - `test/v10-r01-real-source-manifest.test.js:467` — branch guard: main-generated evidence must be checked on `main`; actual branch `swarm/v71-p108-project-graph-route-root-names` (pre-existing branch-dependent guard).
  - `test/v10-r05-additional-fault-evidence.test.js:1058` — fingerprint bytes mismatch for `packages/shall-execute/src/runWatchdog.js` (44741 !== 45352); reproducible standalone.
  - `test/v10-r05-watchdog-quota-validation.test.js:709` — the same `runWatchdog.js` fingerprint mismatch; reproducible standalone (the 2 files: 21 tests, 19 pass, 2 fail).
  - **Verified pre-existing at base:** with the working tree stashed at `25413db8`, the same three files ran 27 tests → 24 pass / 3 fail (the same three assertions). None of these files mentions `projectGraphRoute`, `projectGraphAdapter` or this slice (grep count 0). The full run rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was **reverted** with `git checkout --` and is not committed.
- **Repo-wide `npm test`** — **exit 1 · 26 workspace test scripts · 4,495 tests · 4,418 pass · 5 fail · 72 skipped**. All 5 failures are in the `@shall/local-runtime` block (2,372 tests, 2,297 pass, 5 fail, 70 skipped): the same three base failures plus two `v10-r03-synthetic-portfolio-rehearsal.test.js` assertions (`remainingSamePrefixEntries` / `tempRoot` cleanup) caused by a shared-`tmpdir()` collision with another concurrent process. That file **passes 20/20 when rerun alone** (no `shall-v10-r03-sw352-*` dir remained); environmental/concurrent, not caused by this slice. The v64 side effect was reverted again.
- **Secret scan** — `npm run secret-scan`: **passed — 1,911 tracked text files, 0 findings** (synthetic tokens assembled at runtime and never stored literally).
- `git diff --check` clean; no live server, port, watcher or background job left by this work. New test temp dirs are removed in `after()`.

## 6. Limits

1. **Response safety net only; route remains unwired.** `app.js` is untouched (per scope). No live HTTP/central auth gate/cookie/session IdP/real membership rows are exercised. Valid 200/405/auth here is the framework-free handler only.
2. **Conservative over-withholding by design.** Any response string value or object key beginning with `/` is withheld (whole response 500 `unsafe_response`), including legitimate-looking local path metadata. This is intentional for a content-free DTO: absolute path-shaped labels are not a supported response value. It checks the response, not the persisted store; the data may still exist in SQLite, it is simply never returned. The fixed `route.path` is excluded from the scan.
3. **Re-sealed probes.** Tamper probes re-seal the unkeyed `graph.digest` so the rejection comes from the content safety net (not a stale digest). Both digests remain unkeyed SHA-256; a reader that rewrites content and digests is still a documented limit and the strict semantic validator is the primary guard. F1–F3 protections and `expectedProjectScope` anchor behavior are unchanged from w450.
4. **w460 doc/evidence are historical and not edited** (scope): they still show W460-R1 as OPEN_RESIDUAL. This document and the updated w460 test bookkeeping are the superseding record. The w460 evidence JSON was not regenerated (no evidence JSON is added or modified in this slice).
5. Synthetic fixtures: fresh temp SQLite files with all 67 real migrations and synthetic rows/observations, fake verified-session auth + fake authorizer shaped like `PrincipalAuthorizationService.check()`; no owner database, real account, network or real credential touched. Temp dirs removed in `after()`.
6. Validator bounds, metadata-key limits and the structural/pinned-type rules are untouched by this fix.

## 7. Integration notes

- Diff is `projectGraphRoute.js` + the new test + the minimal w460 validation test update + this doc. `git diff --check` clean; stash used only to confirm the three base failures and was popped (worktree restored).
- The Lead can merge `swarm/v71-p108-project-graph-route-root-names` into the integration branch; commit SHA is reported in the worker handoff message (tip of the branch).
- If wiring later needs an explicit non-absolute path-like label, it must use a representation that does not begin with `/`; no validator/route contract change is proposed here.
