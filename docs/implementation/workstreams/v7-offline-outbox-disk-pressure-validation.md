# V7.1 P1-04 / SW-452 — independent validation of bounded SQLITE_FULL retry + atomic prompt create (w442)

**Status:** **INDEPENDENT_FIXTURE_TESTED — PASS WITH ONE OPEN GAP (F1).** 5/5 new independent tests pass at base `cf0175cd`; the w442 fix does what it claims for the owner-authenticated prompt-create HTTP route and for `OfflineOutboxService.enqueueWithDiskPressureRetry()`. The HTTP `POST /api/v1/outbox` route is **still synchronous**: under a real page-capped `SQLITE_FULL` it returns an unhandled **500** in ~1 ms, with no 507, no retry facts and no bounded wait (F1, open, not fixed here).
**Task ID:** `SW-452/P1-04/R05` · **Branch:** `swarm/v7-offline-outbox-disk-pressure-validation` · **Base:** `cf0175cda6b278f640dfd6b6b22a5f158ca3a92d` (`cf0175cd`)
**Worktree:** `.worktrees/worker-452-disk-validation` · **Timeline tree:** `tree-5b69afa374319480`, task `SW-452/P1-04/R05`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
**Evidence JSON:** `reports/evidence/v7-offline-outbox-disk-pressure-validation-2026-12-23.json`

> **Evidence label:** INDEPENDENT_FIXTURE_TESTED — PASS WITH ONE OPEN GAP.
> Temp SQLite files only; full disk is simulated ONLY with
> `PRAGMA max_page_count = page_count` on the disposable temp DB. No host disk
> was filled, no partition touched. No provider, external network, browser,
> real owner data or secret was used (the only socket is the gated loopback
> test IdP during owner sign-in). No source file was edited.

## 1. Scope — exactly three NEW files, no source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-offline-outbox-disk-pressure-validation.test.js` | **NEW** — 5 independent `node:test` tests: real owner loopback-IdP prompt HTTP route, outbox retry seam with real default timers, restore-during-wait, the HTTP outbox route gap, and boundary/negative checks |
| `docs/implementation/workstreams/v7-offline-outbox-disk-pressure-validation.md` | **NEW** — this independent handoff |
| `reports/evidence/v7-offline-outbox-disk-pressure-validation-2026-12-23.json` | **NEW** — this validation's machine-readable facts, timings, fingerprints and findings |

`git status` shows only these three NEW files; `git diff cf0175cd` (tracked files)
is empty. No existing source, test, doc, migration, dependency or lockfile was
modified. No merge, rebase, push or edit outside the worktree.

Read (never edited): w442's test, handoff and evidence JSON, and the live
sources `packages/shall-product/src/offlineOutbox.js`,
`apps/local-runtime/src/promptQueueOperations.js`,
`apps/local-runtime/src/promptQueueRoutes.js`, the `/api/v1/prompts` and
`/api/v1/outbox` routes in `apps/local-runtime/src/app.js`,
`packages/shall-product/src/authIdentity.js`,
`packages/shall-product/src/accountMigration.js`,
`packages/shall-product/src/faultLab.js`, and the unique-index migration
`packages/shall-store/migrations/0016_command_idempotency.sql`.

## 2. Method

- **Real runtime per prompt test.** `createApp({ dbPath: <temp sqlite FILE>,
  dataDir: <temp dir>, autoStartScheduler:false, authTestIdp: <loopback IdP>,
  v7WatchdogTickMs:0 })`; the temp SQLite file runs through all migrations.
  Temp dirs are removed in `t.after`.
- **Real owner via loopback IdP.** A synthetic owner is linked with
  `AccountMigrationService.issueOwnerProof/prepareLink/completeLink`, then signs
  in through the real `POST /api/v1/auth/google/start` → loopback authorize
  `302` → `GET /api/v1/auth/google/callback` → `shall_web_session` cookie. The
  test asserts `GET /api/v1/auth/me` is `signedIn:true`,
  `isInstanceOwner:true`, `principal.userId === bootstrap.owner.id`, and that
  an anonymous `POST /api/v1/prompts` is `401`.
- **Real prompt create request.** `POST /api/v1/prompts` with the owner cookie,
  `Idempotency-Key` header, a real `projectId` created via `POST /api/v1/projects`,
  and a ~1 MiB prompt; the route's own `createPrompt` transaction runs.
- **Real disk pressure, no host disk fill.** On the disposable temp DB:
  `PRAGMA max_page_count = <current page_count>`. A 16 KiB outbox payload or
  ~1 MiB prompt then fails with real `ERR_SQLITE_ERROR`, `errcode 13`,
  `errstr 'database or disk is full'`. Capacity is restored with
  `PRAGMA max_page_count = 100000` (the prompt test restores the original value).
- **Real retry waits, no injected sleep.** T1/T2/T3 pass no `sleep` option:
  the production `setTimeout` path runs `[1000, 2000]` (T1/T2) or `[1000]` (T3).
  Wall clock is asserted (`>= 3000 ms` / `>= 1000 ms`) and reported as a test
  diagnostic.
- **No-partial-write proof.** Whole-table row digests (every column, sorted
  rows) before/after the failed 507 in T1. Every table must be identical except
  `shall_account_sessions`, whose only change is the documented auth-gate
  heartbeat (`last_seen_at`/`idle_expires_at`); row count and all other session
  columns are unchanged. Outbox T2/T3 count rows/events/attachments and
  `get(writeId) === null`.
- **Outbox seam.** `OfflineOutboxService` on a temp `openStore` file, a prior
  `pending` checkpoint row, a reopen before pressure, then
  `enqueueWithDiskPressureRetry`; after exhaustion: close/reopen, restore
  capacity, enqueue the SAME commandId once, dispatch/ack both entries, replay
  and prove dispatch stays idle.
- **Fault criterion.** T2 feeds the independently observed facts into
  `evaluateInvariant('bounded_retry_backoff', facts)` (faultLab) and asserts
  `ok === true`.

## 3. Results (5/5 new independent tests pass)

| # | Result | What the independent test proves |
|---|---|---|
| T1 | **PASS** | Verified owner `POST /api/v1/prompts` under the page cap: **507** `{code:'storage/full', error:'the local database is full; free disk space and retry this prompt', retry:{attempts:3, retries:2, delaysMs:[1000,2000], maxRetries:2, exhausted:true, escalated:true}}`; no `id`/`conversationId` in the 507. Wall clock **3018 ms** isolated (3020 ms in full suite) for the real 1000+2000 waits. `prompt_runs=0`, `conversations=0`; whole-table digest unchanged except the session heartbeat; `PRAGMA integrity_check=ok`; page cap still in force. After lifting the cap, the SAME Idempotency-Key + text → **201**, exactly **1** `prompt_runs` row (`position=1`) and **1** `conversations` row, one row with `json_extract(metadata_json,'$.commandId')=key`. Replay same key+text → **200**, `idempotent:true`, same `id`, still 1/1 rows. Same key + different text → **409** `queue/command-conflict`, still 1/1 rows. |
| T2 | **PASS** | Outbox `enqueueWithDiskPressureRetry` with the real default `[1000,2000]` timers and no injected sleep: wall clock **3004 ms** isolated (3005 ms full suite); terminal `OutboxError` `outbox/storage-full` with exact details `{exhausted:true, escalated:true, terminal:true, code:'SQLITE_FULL', errcode:13, errorCode:'ERR_SQLITE_ERROR', attempts:3, retries:2, maxRetries:2, delaysMs:[1000,2000], maxDelayMs:2000}`. `get(writeId)=null`; outbox rows/events unchanged (1 row, 1 event = the checkpoint); 0 attachments; checkpoint still `pending` with the same payload digest; `integrity_check=ok`. After close/reopen the checkpoint and digest survive; after restoring capacity the same commandId enqueues once (0 retries), the two pending actions ack **once each** (`effects=2`), replay returns `duplicate:true` with byte-identical entry and dispatch is idle — `effects` stays 2. |
| T3 | **PASS** | Capacity restored by a real timer 300 ms into the first retry wait: the call succeeds after the single real 1000 ms wait — **1022 ms** isolated (1024 ms full suite), `diskPressureRetry {retries:1, delaysMs:[1000]}`, one row added, two acks (checkpoint + write, one each), replay `duplicate:true`, no second effect. |
| T4 | **PASS (open gap F1)** | The HTTP `POST /api/v1/outbox` route still calls the **synchronous** `service.enqueue()` (static: `app.js` has no `enqueueWithDiskPressureRetry` reference). Under the real page-capped `SQLITE_FULL` the route returns **500** in **1–2 ms**, generic non-JSON body, server log shows `database or disk is full`; **no 507**, no retry facts, no 1000/2000 wait; outbox rows/events unchanged (0/0); `integrity_check=ok`. The seam exists on `runtime.offlineOutbox` but the route does not call it. |
| T5 | **PASS** | Exported default is `[1000,2000]`; invalid schedules (`[2000,1000]`, `[0]`, non-array) throw `outbox/invalid-options`; a caller-owned transaction (`db.isTransaction===true`) propagates raw `errcode 13` `ERR_SQLITE_ERROR` with **0 sleeps**, no row; an empty policy ends after **1** attempt (`retries 0`, `maxRetries 0`, `maxDelayMs 0`) with the terminal error; a non-storage validation error (`outbox/invalid-command-id`) is not retried/slept; a non-function `sleep` is rejected; with capacity restored the zero-retry service enqueues exactly once. |

## 4. Findings / gaps (no source fix in this validation slice)

### F1 — Medium (open, known w442 §8 limit) — HTTP `POST /api/v1/outbox` still calls synchronous `enqueue()`; a real `SQLITE_FULL` is an unhandled 500, not 507 with retry facts

- **Observed (T4):** after `PRAGMA max_page_count = page_count` on the runtime
  temp DB, `POST /api/v1/outbox` with a 16 KiB prompt payload returns **500**,
  generic non-JSON body, in **1–2 ms**; the captured server log contains the
  real `SQLITE_FULL` / `database or disk is full` error. No outbox row or event
  is written (`0/0`, `integrity_check=ok`). There is no `retry` metadata and no
  1000+2000 ms bounded wait.
- **Cause:** `apps/local-runtime/src/app.js` `POST /api/v1/outbox` calls
  `service.enqueue({...})` synchronously (base `cf0175cd`); `app.js` contains no
  reference to `enqueueWithDiskPressureRetry`. `OUTBOX_HTTP_STATUS` has no
  `outbox/storage-full` entry, so even a wired `OutboxError` would map to the
  generic `outbox/*` 400 fallback unless a 507 is added.
- **Impact:** the bounded retry/backoff seam added by w442 has **no production
  caller** to the outbox HTTP route; a full-disk outbox enqueue from the route
  surfaces an opaque 500. The prompt-create route *does* use the new retry path
  (verified in T1). w442's handoff §8 ("`app.js` out of scope. The existing HTTP
  outbox route still calls synchronous `service.enqueue()` unchanged") already
  flagged this limitation; this validation confirms it dynamically at base
  `cf0175cd` and records it as the remaining gap.
- **Fix direction (outside this validation-only scope):** make the route
  `await service.enqueueWithDiskPressureRetry(...)` and map
  `outbox/storage-full` to **507** with the retry facts (a 507 entry in
  `OUTBOX_HTTP_STATUS` plus the existing `OutboxError` details passthrough),
  then add a page-capped HTTP route test. Not fixed here.

### F2 — Low / documented limitation — retry waits are in-request; no durable retry state

- The default `[1000,2000]` waits run **inside** the request (measured ~3.0 s
  wall clock, T1/T2). Exhaustion leaves no outbox row/event for the failed
  write by design (it never fit on disk); there is no background scheduler or
  cross-restart retry record. A successful prompt response does not report how
  many disk retries happened. These match w442 §8 and are not defects for this
  slice.

Independent confirmation, not a finding: w442's own two outbox cases inject a
`sleep` callback. T1/T2/T3 here inject **no** sleep and assert wall-clock time,
so the production timer path is confirmed (3018 ms / 3004 ms / 1022 ms isolated).

## 5. Commands and results

From the worktree root, Node v24.15.0:

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-offline-outbox-disk-pressure-validation.test.js` | **tests 5 · pass 5 · fail 0 · exit 0** · duration 15184 ms · diagnostics: prompt-route 507 elapsedMs=3018, outbox terminal elapsedMs=3004, restored-during-wait elapsedMs=1022, HTTP outbox status=500 elapsedMs=1 |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-offline-outbox-disk-pressure-retry.test.js` | **5/5 pass** (w442's own test) · 5.95 s |
| `node --test --test-reporter=spec apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` | **6/6 pass** (w436 mapping; report digest `sha256:8f663e2b…`, disk_pressure 3/3, strict verdict `fail`) |
| `node --test --test-reporter=spec packages/shall-product/test/offlineOutbox.test.js` | **29/29 pass** |
| `node --test --test-name-pattern='SQLITE_FULL' --test-reporter=spec apps/local-runtime/test/v7-e3-fixes.test.js` | **1/1 pass** (~7.0 s) |
| `TMPDIR=$(mktemp -d /tmp/shall-w452-suite.XXXXXX) npm test` | **exit 1 · 26 workspace summaries · tests 4342 · pass 4270 · fail 3 · cancelled 0 · skipped 69 · todo 0** (~333 s summed workspace duration). All 5 W452 tests passed inside this run (T1 6145 ms / T2 4865 ms / T3 1110 ms / T4 1786 ms / T5 191 ms; diagnostics 3020 / 3005 / 1024 ms and HTTP 500 2 ms). |
| baseline reproduction (new test file stashed out, same base `cf0175cd`): `node --test --test-reporter=spec apps/local-runtime/test/v10-r01-real-source-manifest.test.js apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | **tests 27 · pass 24 · fail 3 · exit 1** — the same 3 failures occur WITHOUT this validation's new file |
| `npm run secret-scan` | see §6 below |

### Full-suite status — 3 pre-existing failures at base `cf0175cd`, none waived

`npm test` exited 1: **26 workspace summary blocks · tests 4342 · pass 4270 · fail 3 · cancelled 0 · skipped 69 · todo 0** (~333 s summed; local-runtime block 2256 tests / 2186 pass / 3 fail / 67 skipped). All **5 W452** tests and all **5 w442** tests passed inside the run.

| # | Failing test | Cause |
|---|---|---|
| 1 | `apps/local-runtime/test/v10-r01-real-source-manifest.test.js:467` | asserts committed evidence was generated on branch `main`; current branch is `swarm/v7-offline-outbox-disk-pressure-validation` (`actual 'swarm/…' !== 'main'`). Reproduces with the new test stashed. |
| 2 | `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js:1058` | stale `app.js` fingerprint in w436 evidence: expected bytes `996449`, actual `996764` (`actual 996764`, `expected 996449`). Caused by the already-merged w438 route wiring on this base, not by w442/this validation (this validation edits no source). Reproduces with the new test stashed. |
| 3 | `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js:710` | same stale `app.js` fingerprint: expected bytes `996449`, actual `996764`. Reproduces with the new test stashed. |

The full suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`
(timestamp churn); it was restored with `git checkout --` before the scoped
commit and is not part of this change. No failures are waived.

## 6. Secret scan

`npm run secret-scan` after all three NEW files existed: **passed — 1862
tracked text files scanned (includes the new test, this doc and the evidence
JSON), 0 findings (current tree only), exit 0** (exact command/output in the
evidence JSON `verification.secretScanResult`). The scan enumerates
`git ls-files --cached --others --exclude-standard`, so the untracked new files
were included before the scoped commit.

## 7. Limits (honest)

- **Synthetic temp SQLite only.** Full disk = `PRAGMA max_page_count = page_count`
  on a disposable temp DB removed in `t.after`. No real host disk, partition,
  file system, OS-level ENOSPC, power loss, WAL corruption or fsync failure was
  exercised; one host (macOS arm64), Node v24.15.0.
- **No source edit / no fix.** F1 (HTTP outbox route still sync) is open and
  unfixed here. This validation adds only a test, this doc and the evidence JSON.
- **Validation-only verdict.** PASS WITH ONE OPEN GAP means the w442-claimed
  behaviours for the prompt-create route and the outbox seam are independently
  confirmed on temp state. It is **not** an R05 pass, not live qualification,
  not a GO. Strict R05 remains `fail` (w436: 3/9 scenarios pass, 6/9 blocked,
  20/31 criteria missing).
- **Base-scoped.** Only base `cf0175cd` was validated; newer `main` commits
  (e.g. the w448 watchdog merge) are not part of this worktree.
- **Sequential idempotency.** T1 covers failure → restore → same-key retry →
  200 replay → 409 text conflict sequentially. The concurrent same-key race
  (protected by the existing unique expression index on
  `(project_id, json_extract(metadata_json,'$.commandId'))`) was read but not
  re-exercised under pressure.
- **Real timers only for the default schedule.** `[1000,2000]` (and the first
  `1000` wait) are wall-clock asserted with no injected sleep; arbitrary custom
  schedules were only checked for validation/boundary behaviour, not long-run
  timing.
- **Negative-control broken fixtures not re-run independently.** w442's two
  deliberately broken faultLab controls passed in its own test inside the full
  suite; this validation feeds the observed positive outbox facts to
  `evaluateInvariant('bounded_retry_backoff', facts)` and asserts `ok === true`,
  but does not rebuild w442's broken fixtures.
- **Whole-table digest** excludes only the documented auth-gate session
  heartbeat columns (`shall_account_sessions.last_seen_at`/`idle_expires_at`);
  those are asserted equal modulo those two columns, with row count unchanged.
