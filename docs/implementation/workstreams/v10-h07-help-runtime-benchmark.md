# V10 H07/H08 — independent loopback HTTP validation of the read-only help runtime (SW-341)

> **Status:** INDEPENDENT VERIFICATION ONLY · **H07 runtime HTTP benchmark PASSES** · UNREVIEWED · NOT_MERGED · **IN-PROCESS LOOPBACK HTTP ONLY — not packaged, not browser/UI, not a process cold start**
>
> **Scope:** new opt-in test, this handoff and new evidence JSON only. No source, help JSON, `helpCenter.js` or `helpRuntime.js` edit.
> **Worker:** `w341-help-api-benchmark` · **Branch:** `swarm/v10-h07-help-runtime-benchmark` · **Worktree:** `.worktrees/worker-341-help-api-benchmark` · **Base:** `7a6bd29aa311bf6c2bf0672453b65e35995673d1`
> **Timeline:** tree `tree-5b69afa374319480` · tasks `SW-341` / `H07` / `H08`
> **As of:** 2026-12-23 (Asia/Dubai) · **Evidence run:** 2026-12-23T00:09:14Z → 2026-12-23T00:09:30Z
> **Evidence:** `reports/evidence/v10-h07-help-runtime-benchmark-2026-12-23.json` · **44/44 gates pass**

**Read for this slice:** `docs/implementation/workstreams/v10-h01-help-runtime.md` (w324 runtime contract), `apps/local-runtime/src/helpRuntime.js`, `apps/local-runtime/test/v10-h01-help-runtime.test.js`, `docs/implementation/workstreams/v10-h07-independent-benchmark.md` (w308 in-process baseline), `docs/help/shall-help.v1.json` (v1.2.0).

---

## 1. Files added (exactly three; no existing file modified)

| File | Purpose |
|---|---|
| `apps/local-runtime/test/v10-h07-help-runtime-benchmark.test.js` | **NEW** opt-in independent benchmark: default skip; with `SHALL_V10_HELP_API_BENCHMARK=1` boots the real runtime on a loopback port, signs an owner in through the loopback IdP over HTTP, and times real HTTP `GET /api/v1/help/search` over the merged help source. |
| `docs/implementation/workstreams/v10-h07-help-runtime-benchmark.md` | **NEW** — this handoff. |
| `reports/evidence/v10-h07-help-runtime-benchmark-2026-12-23.json` | **NEW** — measured result, host/network conditions, per-evaluation detail. |

`SHALL_V10_HELP_API_BENCHMARK_EVIDENCE` may override the evidence path (used for the trial run; the committed evidence is the default-path official run).

**Unchanged:** `docs/help/shall-help.v1.json`, `packages/shall-product/src/helpCenter.js`, `helpBundle.js`, `apps/local-runtime/src/helpRuntime.js`, `app.js`, all UI (`v3-client.js`), tests, package manifests. No merge, push or main-checkout edit.

---

## 2. What is actually exercised

| Piece | Setup in the test |
|---|---|
| Runtime | real `createApp` with `dbPath` = temp SQLite file, `dataDir` = temp dir, `autoStartScheduler:false`, real auth config + loopback IdP |
| Listener | `@hono/node-server` `serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' })` on a reserved **ephemeral loopback port** (this run: `127.0.0.1:60096`) |
| Loopback IdP | `startLoopbackTestIdentityProvider` on `127.0.0.1:60103`, only under `SHALL_TEST_ONLY_IDP=1`, `SHALL_AUTH_TEST_IDP=1`, `SHALL_AUTH_TEST_DATA=1`; real Google never contacted |
| Owner session | real HTTP flow: `POST /api/v1/auth/google/start` → `GET` IdP authorization endpoint (302) → `GET /api/v1/auth/google/callback` with the `shall_auth_binding` cookie (302) → `shall_web_session` cookie. `/api/v1/auth/me` = `isInstanceOwner:true`, `principal.email` matches the synthetic owner, identity subject matches; IdP log `code_issued` + `token_issued` |
| Non-owner | synthetic DB user + membership + real `AccountMigrationService.ensureAccountForUser` / `createSessionForUser`; `/api/v1/auth/me` = `isInstanceOwner:false` |
| Client | **global `fetch` (Node undici 7.24.4)** against `http://127.0.0.1:<port>` — real TCP loopback HTTP, **not** `runtime.app.request` for any measured sample; `app.request` is used only for the separate throwing-fetch no-network check |

The `runtime.app.request` in-memory shortcut is not in the timed path. Requests go through the real Hono server listener, the real auth-gate middleware and the real help route.

---

## 3. Method and timing boundaries

- **Cold first help request**: the first successful help request is an owner `GET /api/v1/help/search?q=restore%20backup&locale=en&limit=5` after signed-out / invalid-session / non-owner requests (those are rejected in the auth gate before the help handler runs, so they cannot load the help index). This first request lazily runs `readFileSync → JSON.parse → buildHelpBundle → validateHelpBundle → buildHelpIndex` and returns 200.
- **Warm-up**: one unmeasured full 262-query HTTP pass, then **10 measured rounds × 262 queries = 2620** sequential warm HTTP requests.
- **Warm latency**: `performance.now()` immediately before `fetch()` to immediately after `await res.text()`; includes loopback TCP/HTTP, auth gate/session resolve, `searchHelp` on the cached index, JSON serialization and client body read; excludes `JSON.parse` and assertions; the URL is built outside the timer. Nearest-rank percentile (`ceil(p*n)-1`, same as `helpCenter.benchmarkHelp`).
- **Search quality**: top-1 = first HTTP result's `articleId` is in the query's `expected`; top-3 = any expected id in the first three HTTP results; critical = query rows with `critical:true`. Named required strings are the exact 9 from w308.
- **Parity**: every measured HTTP response's ordered `results[].articleId` list — and the full `results` array JSON — compared with `searchHelp(buildHelpIndex(source), query, { locale, limit: 5 })` on an independently built index (built **after** the cold request so it cannot warm the runtime's build path).
- **No external network**: every `fetch` (auth sign-in, all 2620+262 help calls, post-checks, health baseline) goes through a guard that records the target and throws on any non-loopback hostname; separately `globalThis.fetch` is replaced with a throwing stub and pure `searchHelp`, `runtime.helpRuntime.search` and an in-process app `GET /api/v1/help/search` must still succeed. The `helpRuntime.js` module text is scanned for network primitives.
- **No writes**: SHA-256 over sorted JSON rows of every `sqlite_master` table before the first help request and after all requests; only the pre-existing auth session liveness table is expected to change. The help source file sha256 is compared before/after. `POST/PUT/PATCH/DELETE` on `/api/v1/help/search` are attempted as the owner.
- **Evidence is written in `finally` before assertions**, so a missed target would still leave the full observed numbers (and fail the test).

---

## 4. Source and review honesty (measured)

| Field | Value | Result |
|---|---|---|
| Source | `docs/help/shall-help.v1.json`, `shall.help.source.v1`, **v1.2.0**, 404507 bytes | PASS |
| Raw source sha256 (before = after) | `9445b0b4f1947d8321d7e1945afa9c69970f8fcb840393a6e45cdac613b0a27a` | PASS (unchanged) |
| Articles / critical | 23 / 18 criticalSafety | PASS |
| Benchmark queries | 262: **en 130 / ar 132**, 30 critical (en 16 / ar 14), ids unique, expected ids exist, all critical queries target criticalSafety articles | PASS |
| Named required queries | all 9 exact strings present; all 13 matching query rows are top-1 | PASS |
| `status.sourceHash` | `1ad1c73c25cf625ae7d6f6f861017cbd89c447e03077d97caa3df1c118ed75d6` — equals independent `buildHelpBundle(source).manifest.sourceHash` | PASS |
| `status.generatedBundleHash` / bundle `exportDigest` | `4264c14c4acd8edb72af01bc7a179b884a644dbb5b407144d17c610d5dc608c0` — equals independent bundle manifest | PASS |
| Validation | `ok:true`, failures 0, warnings 20, coverageOk false, reviewReady false, releaseReady false | PASS |
| Review / coverage | `reviewed:false`, review status `unreviewed`, criticalTotal 18 / criticalVerified 0, coverageStatus `red`, 18 failures | PASS (honest red, unchanged) |
| Packaging boundary | `offlinePackaged:false`, `packaged:false`, `releaseReady:false` on every search meta and status | PASS |
| Meta read-only flags | `readOnly:true`, `noAction:true`, `writes:false`, `network:false`, `pendingReview:18`, `pendingReviewArticles:23` | PASS |
| Cache | `mode:in-memory-process`, `loadCount:1` after cold + 2620 warm, `ttlMs:null`, `sourceWatch:false`, loadedAt `2026-12-23T00:09:15.102Z` | PASS |
| Source path | `source.origin:module-relative-repo-file`, `relativePath:docs/help/shall-help.v1.json` | PASS |

The benchmark is **provisional/unreviewed**. `source.reviewed=false`, `benchmark.reviewed=false`; all 18 critical articles remain pending independent review; this run does **not** review content and sets no `verifiedAt`.

---

## 5. Search quality and pure-search parity (HTTP results)

| Metric | Result | Threshold / baseline | Verdict |
|---|---|---|---|
| Top-1 overall | **262 / 262** (100%) | matches w308 262/262 baseline | PASS |
| Top-3 overall | **262 / 262** (100%) | >= 95% | PASS |
| Top-1 en / ar | 130/130 / 132/132 | recorded | PASS |
| Top-3 en / ar | 130/130 / 132/132 | >= 95% each | PASS |
| Critical top-1 | **30 / 30** (100%); en 16/16, ar 14/14 | 100% | PASS |
| Misses | 0 | — | — |
| HTTP vs pure `searchHelp` | 2620/2620 measured responses exact ordered result-id sequence; 0 mismatches; 0 `results` JSON mismatches; warm-up pass 262/262 exact | exact parity | PASS |
| Response shape | 2620/2620 HTTP 200, `shall.help.search.v1`, requested locale, no fallback, `cache-control:no-store` | — | PASS |
| Meta honesty | 2620/2620 carry reviewed=false / pendingReview=18 / coverage red / offlinePackaged=false / readOnly / noAction / writes=false / network=false | — | PASS |

Exact named required queries in the HTTP results (all top-1, rank 1):

| Query | Matches (locales) |
|---|---|
| `ازاي أوقف الوكيل؟` | ar (critical) |
| `الفرق بين ستير وكيو` | ar |
| `أرجع التعديلات إزاي؟` | ar |
| `الموبايل ضاع` | ar (critical) |
| `ليه الموديل اتغير؟` | ar |
| `restore backup` | en + ar |
| `revoke device` | en + ar |
| `queue/revision-conflict` | en + ar |
| `workspace/default-protected` | en + ar |

---

## 6. Latency (one recorded run, loopback HTTP)

**Host/conditions (recorded in evidence):** Node **v24.15.0**, V8 13.6.233.17-node.48, undici 7.24.4, `darwin` 27.0.0, `arm64`, Apple **M5 Pro**, 18 logical CPUs, 64 GiB memory. **Shared host load was high during the run**: loadavg start `[24.6743, 29.5933, 41.3496]`, end `[24.9941, 29.3784, 41.0645]`. Runtime port `127.0.0.1:60096`; loopback IdP `127.0.0.1:60103`; server `@hono/node-server` HTTP/1.1 loopback; client global `fetch` (undici). Single run; not a controlled quiet machine.

### Cold first help request (lazy load + bundle validation + index build)

| Metric | Value |
|---|---|
| HTTP status | 200 |
| Time to response headers | 292.9287 ms |
| **Total (fetch + body read)** | **293.0418 ms** |
| Result | top-1 `backup-restore` — correct for `restore backup` (en) |
| Cache after | `loadCount:1` |

**Definition:** first help request in a fresh runtime object (temp SQLite + temp dataDir) inside one Node process. The lazy source read/parse, `buildHelpBundle`, `validateHelpBundle` and `buildHelpIndex` happen inside it. Node module/JIT warm-up, the OS page cache and the loopback TCP connection (already used for the auth flow) are warm; **this is not a packaged-app or process cold start**.

### Warm HTTP search — 262 queries × 10 rounds = 2620 samples

| Population | Samples | min ms | p50 ms | p95 ms | max ms | mean ms |
|---|---|---|---|---|---|---|
| **Overall** | **2620** | **1.0001** | **4.6235** | **7.4415** | **215.7701** | **4.9995** |
| en | 1300 | 1.1202 | 4.3007 | 7.0917 | 215.7701 | 4.8556 |
| ar | 1320 | 1.0001 | 4.9141 | 7.6296 | 59.0425 | 5.1412 |

- **Target warm HTTP p95 < 200 ms → PASS** (7.4415 ms < 200 ms).
- Two samples were > 100 ms and one was >= 200 ms (the 215.7701 ms max); the rest of the distribution is consistent with a fast loopback run. This is a shared, loaded host, so max is tail-sensitive; p50/p95 are the primary target.
- **Loopback baseline (context only):** public unauthenticated `GET /api/v1/health` × 100: p50 0.373 ms, p95 1.9994 ms, max 14.9928 ms. It does not include the auth session gate or help search work, so it is not a like-for-like sample.

---

## 7. Auth matrix (real HTTP, loopback session gate)

| Request | Result |
|---|---|
| signed-out `GET /api/v1/help/search` | **401** `auth/not-signed-in` |
| invalid `shall_web_session` cookie | **401** `session/invalid` |
| signed-in non-owner (DB-backed synthetic user) | **403** `authz/forbidden` |
| signed-in **instance owner** (loopback IdP flow) | **200** |
| owner `POST` / `PUT` / `PATCH` / `DELETE` `/api/v1/help/search` | **403** `authz/forbidden` each |
| post-benchmark re-check of signed-out / invalid / non-owner / owner | 401 / 401 / 403 / 200 |

The owner session is the real loopback-IdP sign-in result (`isInstanceOwner:true`, email/subject match); the non-owner is a synthetic fixture (`isInstanceOwner:false`). Signed-out / invalid / non-owner responses never reach the help handler (no help index load from them).

---

## 8. No external network / no writes (measured)

| Check | Result |
|---|---|
| Guarded `fetch` calls | **3001**, all **loopback**: `127.0.0.1:60096` ×2999 (runtime) + `127.0.0.1:60103` ×2 (IdP authorize + token) |
| Non-loopback fetch attempts | **0** |
| `helpRuntime.js` network-primitive scan (`fetch(`, `node:http`, `node:https`, `node:net`, `XMLHttpRequest`) | **0 hits** |
| Measured responses claiming `network:true` | 0 / 2620 |
| Throwing-`fetch` pass | pure `searchHelp`, `runtime.helpRuntime.search`, and in-process app `GET /api/v1/help/search` all succeed with `globalThis.fetch` replaced by a thrower |
| SQLite content snapshot | 178 tables before/after; **only `shall_account_sessions`** changed (2 rows before/after); 0 unexpected table changes |
| Help source file | raw sha256 unchanged before/after |
| Write methods | all 4 rejected 403; responses declare `readOnly:true`, `noAction:true`, `writes:false` |

**Note:** the existing session gate updates `shall_account_sessions.last_seen_at` / `idle_expires_at` on each authenticated request (2 session rows; same row count). That is auth-session liveness, not help data; no help payload is stored in SQLite. `helpRuntime` reads `docs/help/shall-help.v1.json` read-only. This is a logical DB-content/snapshot check plus an HTTP write-rejection check, not an OS-level firewall proof.

---

## 9. Verification actually run

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-h07-help-runtime-benchmark.test.js` (default) | **1 test, 0 pass, 0 fail, 1 skipped, exit 0** |
| `SHALL_V10_HELP_API_BENCHMARK=1 node --test --test-reporter=spec apps/local-runtime/test/v10-h07-help-runtime-benchmark.test.js` | **1 test, 1 pass, 0 fail, 0 skipped, exit 0**; **44/44 evaluations** pass (groups source 8, httpQuality 7, httpParity 3, latency 4, auth 6, integrity 5, honesty 3, network 5, writes 3); evidence written |
| `SHALL_V10_HELP_API_BENCHMARK=1 SHALL_V10_HELP_API_BENCHMARK_EVIDENCE=/tmp/...` trial | previous pass, used only to de-risk the test; committed evidence is the default-path run above |
| `node --test apps/local-runtime/test/v10-h01-help-runtime.test.js apps/local-runtime/test/v10-help-ui-wire.test.js apps/local-runtime/test/v10-h07-help-benchmark.test.js` | **16 tests, 14 pass, 0 fail, 2 skipped, exit 0** — w330 UI static/registry/VM checks and w324 runtime tests still pass; browser live tests skipped without their opt-in |
| `node scripts/secret-scan.mjs` (after staging the three new files) | **passed: 1554 tracked text files, 0 findings** (exit 0) |

No test in this slice writes the repo help source, starts a watcher or leaves a server/process running: the listener, loopback IdP, temp SQLite and temp dataDir are closed/removed in `finally`, and `SHALL_*` env values are restored.

---

## 10. Limits / what this does NOT claim

- **In-process loopback HTTP only.** Both the runtime listener and loopback test IdP run in the same Node process on `127.0.0.1`; not packaged, no installer/upgrade, no OS network isolation claim, no external provider.
- **Not a packaged app, not a browser/UI measurement, not a process cold start.** The "cold" number is the lazy help load inside a fresh runtime object with warm module/JIT/page cache and warm loopback connection.
- **One recorded run** on a shared, loaded host (loadavg ~25–41 on 18 logical CPUs). Latency varies with host load; the max contains shared-host outliers. Not a statistical confidence interval or a UI search-latency claim.
- **No independent content review.** `source.reviewed=false`, all 18 criticalSafety articles pending review, coverage red; benchmark is provisional/unreviewed. Green correctness/latency results are not qualification.
- **Auth fixture is test-only**: gated loopback test IdP + synthetic owner/non-owner; no real Google, no real account/data/credential.
- **No OS-level firewall / packet capture proof**: no-external-network evidence is the guarded global fetch log + module text scan + throwing-fetch in-process pass.
- **No writes**: the only observed DB mutation is the pre-existing auth session `last_seen_at`/`idle_expires_at` liveness columns. No help payload exists in SQLite.

## 11. Remaining work (not done here)

- Independent content review of the 18 critical help articles (coverage remains red) — owner: content reviewer, not this lane.
- Packaging/installed-build qualification: include the help source in the packaged artifact and measure a real packaged cold start; this slice explicitly reports `offlinePackaged:false`.
- Browser/UI search latency and interaction measurement remain w330/w334 UI evidence, not this HTTP benchmark.
- A controlled-host repeat would be needed for tighter latency figures; this run's conditions are recorded for reproducibility.
