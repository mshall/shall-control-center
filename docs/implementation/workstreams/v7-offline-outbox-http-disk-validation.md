# V7.1 P1-04 / SW-467 — independent validation of HTTP offline-outbox enqueue under SQLITE_FULL disk pressure (w461)

**Status:** **INDEPENDENT_FIXTURE_TESTED — PASS, no new defect found.** 5/5 new independent tests pass at base `1ca4b48a`; the w461 fix is confirmed. The owner-authenticated `POST /api/v1/outbox` awaits the bounded `enqueueWithDiskPressureRetry()` seam (default `[1000, 2000]` ms), a terminal `SQLITE_FULL` is a **507 `storage/full`** with the exact six-key safe retry facts and no raw SQLite/stack/path, no outbox row/event/attachment or other partial write survives, and after capacity is restored the same `commandId` creates once, replays as 200 `duplicate:true` and conflicts as 409.
**Task ID:** `SW-467/P1-04/R05` · **Branch:** `swarm/v7-offline-outbox-http-disk-validation` · **Base:** `1ca4b48a17e02ac8b48303b09160cea6cd20bc75` (`1ca4b48a`)
**Worktree:** `.worktrees/worker-467-outbox-http-audit` · **Timeline tree:** `tree-5b69afa374319480`, task `SW-467/P1-04/R05`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
**Evidence JSON:** `reports/evidence/v7-offline-outbox-http-disk-validation-2026-12-23.json`

> **Evidence label:** INDEPENDENT_FIXTURE_TESTED — PASS, no new defect found.
> Temp SQLite files only; storage pressure is simulated ONLY with
> `PRAGMA max_page_count = page_count` on the disposable temp DB. No host disk
> was filled, no partition touched. No provider, external network, browser, real
> owner data or secret was used (the only socket is the gated loopback test IdP
> during sign-in). No source file was edited.

## 1. Scope — exactly three NEW files, no source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-offline-outbox-http-disk-validation.test.js` | **NEW** — 5 independent `node:test` tests: real owner 507 under page cap, restore during the first wait, restore during the second wait, API/auth/error negative controls, static wiring + pure mapping |
| `docs/implementation/workstreams/v7-offline-outbox-http-disk-validation.md` | **NEW** — this independent handoff |
| `reports/evidence/v7-offline-outbox-http-disk-validation-2026-12-23.json` | **NEW** — this validation's machine-readable facts, timings, fingerprints and findings |

`git status` before commit shows only these three NEW files; `git diff 1ca4b48a` on tracked files is empty and `git diff --numstat 20ae087a..1ca4b48a -- apps/local-runtime/src/app.js` is `5 5` (the validated w461 change). No existing source, test, doc, migration, dependency or lockfile was modified by this validation. No merge, rebase, push or edit outside the worktree.

Read (never edited): w461's test, handoff and source, w452's independent validation test, `apps/local-runtime/src/app.js`'s `POST /api/v1/outbox` and `outboxRoute`, `apps/local-runtime/src/v7OutboxHttpWiring.js`, `packages/shall-product/src/offlineOutbox.js`, and the loopback IdP / account-migration helpers used by the tests.

## 2. Validated contract at base `1ca4b48a`

- `POST /api/v1/outbox` is wrapped by `outboxRoute(async (c) => ...)` and its one enqueue call is `await service.enqueueWithDiskPressureRetry({...})`. There is no remaining `service.enqueue({` in the route. `app.js` is **16276 lines** (`< 16277` gate, equal to its base line count).
- `OUTBOX_HTTP_STATUS` maps `'outbox/storage-full'` to **507**. `outboxRoute` selects the additive pure helper `outboxStorageFullHttpBody(error)` only for that code; every other `OutboxError` keeps the existing `{ error, code, details? }` mapping and status.
- Terminal 507 body (asserted by exact `deepEqual`):
  ```json
  {
    "error": "the local database is full; free disk space and retry this outbox write",
    "code": "storage/full",
    "retry": {
      "attempts": 3, "retries": 2, "delaysMs": [1000, 2000],
      "maxRetries": 2, "exhausted": true, "escalated": true
    }
  }
  ```
  `cache-control: no-store`; no `SQLITE`, `errcode`, `errorCode`, `ERR_SQLITE`, `stack`, `.js:<line>`, absolute path, data dir or DB filename in body or headers; no `console.error`/`console.warn` server log.
- Success responses stay `{ entry, duplicate }` (201 fresh, 200 replay). The internal `diskPressureRetry` field from the seam is not added to the HTTP success body.
- **There is no `synced` field or synchronous switch in this API.** The route's allowed top-level fields are only `commandId, kind, scopeType, scopeId, payload, attachments, maxAttempts`. A request carrying `synced:true` is rejected **400 `outbox/invalid-input`** (`unexpected field: synced`) before the service is called; it writes nothing. Every accepted HTTP enqueue goes through the awaited bounded seam.

## 3. Method

- **Real runtime per test.** `createApp({ dbPath: <temp sqlite FILE>, dataDir: <temp dir>, autoStartScheduler:false, authTestIdp: <loopback test IdP>, v7WatchdogTickMs:0 })`; the temp SQLite file runs through all migrations. Temp dirs are removed in the helper's `finally`.
- **Real owner via loopback IdP.** A synthetic owner is linked through `AccountMigrationService.issueOwnerProof/prepareLink/completeLink`, then signs in through the real `POST /api/v1/auth/google/start` → loopback authorize `302` → `GET /api/v1/auth/google/callback` → `shall_web_session` cookie. `/api/v1/auth/me` asserts `signedIn:true`, `isInstanceOwner:true`, `principal.userId === bootstrap.owner.id`.
- **Real nonowner.** A second synthetic identity is linked to a second active user placed in the **owning organization** (the identity-link flow requires legacy `org_owner`), then downgraded to the documented read-only `observer` role in `users`, `org_members` and `shall_account_membership_roles` before sign-in. `/api/v1/auth/me` asserts `signedIn:true`, `isInstanceOwner:false`, `principal.roles` includes `observer`, and a different `accountId`.
- **Real storage pressure, no host disk fill.** On the disposable temp DB: `PRAGMA max_page_count = <current page_count>`; a 16 KiB `prompt.create` payload then fails with real `ERR_SQLITE_ERROR`/`errcode 13`. Capacity is restored with `PRAGMA max_page_count = <original>` (recorded before the cap and restored in `finally`).
- **Real retry waits, no injected sleep.** T1–T3 pass no `sleep` option: the production `setTimeout` path runs. T2 restores capacity by a real timer at **400 ms** (inside the first 1000 ms wait); T3 restores at **2400 ms** (after the first retry really failed at ~1000 ms, during the second 2000 ms wait). Elapsed times use `performance.now()`.
- **No-partial-write check.** Whole-table SHA-256 snapshot of every non-`sqlite_%` table plus per-table row counts, taken before/after the failed attempts; only the documented auth-gate `shall_account_sessions.last_seen_at`/`idle_expires_at` heartbeat columns are excluded and the session rows are asserted equal without those columns. Also: all three outbox counts, `runtime.offlineOutbox.get(commandId) === null`, `PRAGMA integrity_check = ok`, `PRAGMA foreign_key_check` empty, `db.isTransaction === false`, and the page cap still in force after the 507. Mismatched payloads are asserted to change no count.
- **All three outbox tables are exercised.** T1's request carries one validated attachment descriptor, so a partial insert would show in `shall_offline_outbox_attachments`; the recovered create must expose exactly one pending attachment; the replay must not add another.

## 4. Verified behaviour (new test: 5/5 pass)

`node --test --test-reporter=spec apps/local-runtime/test/v7-offline-outbox-http-disk-validation.test.js` → **tests 5 · pass 5 · fail 0 · cancelled 0 · skipped 0 · todo 0 · duration_ms 9468.04 · exit 0**.

| # | Result | What it proves (real wall clock, no injected sleep) |
|---|---|---|
| T1 | **PASS** | Verified owner; page-capped temp DB; 16 KiB payload + one attachment: **507 in 3005 ms**; exact safe body; `no-store`; no console log; no raw SQLite/stack/path in body or headers; counts 0/0/0 unchanged; every table unchanged apart from the session heartbeat; `integrity_check ok`; `foreign_key_check` empty; no open transaction; cap still in force. Restore capacity: same `commandId` → **201** `duplicate:false`, one row, one `enqueued` event (`null → pending`), one pending attachment, `entry` has no `diskPressureRetry` field, `state pending`, `attempts 0`. Cap the DB again: same request → **200** `duplicate:true` in **1 ms**, byte-identical entry, counts unchanged; same `commandId` + different payload → **409** `outbox/command-id-conflict` in **1 ms**, counts unchanged. |
| T2 | **PASS** | Capacity restored by a real timer **400 ms** into the first retry wait: POST returns **201** after **1001 ms** (one real 1000 ms wait, no second 2000 ms wait; `restoreFiredAt` before response); +1 row/+1 event, no new attachment; replay **200** `duplicate:true`, byte-identical entry, counts unchanged. |
| T3 | **PASS** | Capacity restored by a real timer at **2400 ms**, after the first retry failed and during the second wait: POST returns **201** after **3049 ms** (the full real `1000 + 2000` schedule, then a successful third attempt); +1 row/+1 event; replay **200** `duplicate:true`, byte-identical entry, no extra row/event. |
| T4 | **PASS** | `synced:true` → **400 `outbox/invalid-input`** (`unexpected field: synced`), fast, no retry, no write. Under the active page cap: anonymous → **401 `auth/not-signed-in`**; signed-in observer (nonowner in the owning org) → **403 `authz/forbidden`** in **2 ms** with no `retry` key and no echoed commandId; owner validation/authz negatives all keep their status/code and stay fast: 400 `outbox/invalid-command-id`, 400 `outbox/unsupported-kind`, 400 `outbox/invalid-input` (unexpected field), 400 `outbox/invalid-scope`, 404 `outbox/not-found`, 400 `outbox/invalid-input` (invalid maxAttempts), 400 `outbox/secret-rejected` (value never echoed), 413 `outbox/payload-too-large`; each `no-store`, none carries `retry`, none waits. No outbox/table write, integrity ok, cap in force. After lifting the cap: normal **201**, replay **200**, conflict **409**, one row/one event. |
| T5 | **PASS** | `app.js` is **16276** lines (`< 16277`, equals its base count); exactly one awaited `service.enqueueWithDiskPressureRetry({` in app.js and in the POST route; no `service.enqueue({` in the route; `'outbox/storage-full': 507` map entry; import and `outboxRoute` safe branch present; allowed-field list has no `synced`; pure mapper on a poisoned terminal error yields exactly the safe body/retry facts and strips SQLite code/errcode/errorCode/message/stack/path/`terminal`/`maxDelayMs`; malformed details report `null`/`[]`/`false` (never invented); null/array details degrade safely. |

Full-suite run of the same file also passed all 5 W467 tests; timings under the busy suite were T1 507 3017 ms, capped replay 3 ms, capped conflict 1 ms, T2 1007 ms, T3 3011 ms, observer-403 105 ms.

### 4.1 Independent coverage added beyond w461's own test

- **Restore during the second retry wait**, which proves the first retry really failed and the whole `[1000, 2000]` schedule elapsed before the successful third attempt (w461 only restored in the first wait or after exhaustion).
- An **attachment** in the failed request, so the no-partial assertion spans all three outbox tables and the recovered entry must expose it.
- After a successful restore, the page cap is re-applied and **idempotent replay (200)** plus **commandId conflict (409)** are asserted to be read-only and fast — semantics preserved even when storage is full.
- The **`synced:true` negative control** (see §2): the API has no such field and no sync path.
- A **signed-in nonowner** observer in the owning organization gets 403 `authz/forbidden` (not 507, not a wait) under the active cap; anonymous still 401; a broad matrix of other outbox errors keeps its original status/code/shape while the cap is active and writes nothing.
- The 507 body/header/console-log sanitisation, whole-table snapshot, FK check, open-transaction check and `no-store` are all asserted independently; pure mapping is also checked with malformed/partial details (poisoned terminal error content is removed, never partially copied).

## 5. Verification commands and results

Node v24.15.0, from the worktree root.

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-offline-outbox-http-disk-validation.test.js` | **5/5 pass**, exit 0, `duration_ms 9468.04` (T1 507 3005 ms; T1 replay 1 ms; T1 conflict 1 ms; T2 1001 ms; T3 3049 ms; observer-403 2 ms) |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-offline-outbox-http-disk.test.js apps/local-runtime/test/v7-offline-outbox-disk-pressure-validation.test.js apps/local-runtime/test/v7-offline-outbox-disk-pressure-retry.test.js apps/local-runtime/test/v64-outbox-runtime.test.js packages/shall-product/test/offlineOutbox.test.js` | **51/51 pass**, exit 0, `duration_ms 11379.85` (w461's 4 HTTP tests, w452's 5 independent tests, w442 retry test, v64 outbox runtime and the offlineOutbox package test) |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p010-release-provenance-route.test.js apps/local-runtime/test/v7-p007-readiness-history.test.js apps/local-runtime/test/v7-p108-context-quality-route-wired.test.js apps/local-runtime/test/v7-p002-mission-extraction.test.js apps/local-runtime/test/v7-p108-project-health-route-wired.test.js apps/local-runtime/test/v7-offline-outbox-http-disk.test.js` | **48/48 pass**, exit 0, `duration_ms 32807.21` (all five other app.js 16277-line gate tests + w461's 4 wiring/HTTP tests) |
| `TMPDIR=$(mktemp -d /tmp/shall-w467-suite.XXXXXX) npm test` | **exit 1 · 26 workspace summaries · tests 4465 · pass 4389 · fail 5 · cancelled 0 · skipped 71 · todo 0 · duration_ms sum 368767.49** — local-runtime block: tests 2342 · pass 2268 · fail 5 · skipped 69 · `duration_ms 317773.71`. All 5 W467 tests passed inside this run. |
| `npm run secret-scan` | **passed — 0 findings** in the tracked/untracked tree including all three new files (final scanned-file count and exit code are in the evidence JSON) |

### 5.1 Full-suite failures (none waived; none caused by this slice)

| Test | Failure | Classification |
|---|---|---|
| `apps/local-runtime/test/v10-r01-real-source-manifest.test.js:467` | asserts the evidence was generated on branch `main`; actual branch is `swarm/v7-offline-outbox-http-disk-validation` | branch-pinned committed evidence; same class reported by w461/w452 on their validation branches |
| `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js:1058` | fingerprint bytes mismatch: `packages/shall-execute/src/runWatchdog.js` pinned **44741**, live **45352** (the same evidence also pins `app.js` at **996449**, live **997349**) | pre-existing stale pins at base `1ca4b48a`: both files are unmodified by this slice (`git diff 1ca4b48a` empty) |
| `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js:709` | same stale `runWatchdog.js` (44741 vs 45352) and `app.js` (996449 vs 997349) pins | same pre-existing stale pins |
| `apps/local-runtime/test/v63-runtime-profile.test.js:458` | duplicate start momentarily saw another local-runtime process (`[77335]`) during the full parallel run | transient under full-suite load; isolated rerun with `--test-name-pattern='profile lifecycle: SHALL_PORT beats CLI default'` → **1/1 pass**, 12.27 s |
| `apps/local-runtime/test/v7-p007-readiness-independent.test.js:961` | `TypeError: fetch failed` / `ECONNRESET` from the loopback fixture | transient under full-suite load; isolated rerun with `--test-name-pattern='SW-373 independent: with healthy fixture evidence'` → **1/1 pass**, 11.73 s |

The full suite also rewrote the tracked `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (timestamp and bundle-plan payload/digest churn from the run); it was restored with `git checkout --` and is not part of this change. `git status` afterwards shows only the three NEW validation files.

## 6. Findings

- **w452 F1 (Medium, open in w452): FIXED by w461 and independently confirmed fixed here.** Real page-capped HTTP enqueue now waits the bounded real schedule, returns the safe 507 with exact retry facts, leaves nothing partial, and recovers idempotently with the same `commandId`.
- **No new defect found** in the validated scope. Open findings from this validation: **none**.
- Observations (not defects): the API has no `synced` option (`synced:true` is rejected 400); the 507 body deliberately uses the prompt-create `code:"storage/full"` + six-key `retry` shape, not the generic `outbox/*` code in the body (`outbox/storage-full` remains the internal error code); success body is unchanged and does not report how many disk retries occurred; an observer nonowner gets 403 `authz/forbidden` for the owner project under the cap and never enters the retry wait.

## 7. Limits (honest)

- **Synthetic temp SQLite only.** Full disk = `PRAGMA max_page_count = page_count` on a disposable temp DB. No real host disk, partition, filesystem-level ENOSPC, WAL corruption, power loss or fsync failure was exercised; one host (macOS arm64), Node v24.15.0.
- **In-request waits.** The default retry sleeps run inside the HTTP request (~3 s to exhaustion; ~1 s if capacity returns during the first wait; ~3 s if it returns during the second). There is no background scheduler or durable retry state; a write that never fits has no row to persist by design. The success response does not report the disk retry count.
- **Owner canonical outbox path plus the observer auth gate.** The owner (canonical runtime outbox) path is page-capped and fully exercised. The signed-in nonowner observer is verified blocked 403 in the owning organization under the cap; the per-account outbox service used by other accounts with write access is the same route/service code but was not itself page-capped here.
- **Sequential idempotency only.** Exhaustion → restore → same commandId create → replay → conflict; and restore during first/second waits. A concurrent same-commandId race under pressure was not exercised.
- **Response contract choice.** 507 uses `code:"storage/full"` and the six-key `retry` block matching prompt-create parity; a client branching on the internal `outbox/storage-full` code over HTTP would see `storage/full`. This is the w461 design and was validated as-is.
- **Pinned evidence provenance.** As w461 noted, editing `app.js` (and earlier merged `runWatchdog.js` changes) makes two pre-existing pinned-fingerprint tests fail at base (`v10-r05-additional-fault-evidence`, `v10-r05-watchdog-quota-validation`); they are not refreshed or waived here. The full-suite branch/manifest failure is likewise pre-existing on a validation branch.
- **Not an R05 pass, not live qualification, not a GO.** This closes/validates the w461 HTTP outbox F1 slice only.

## 8. Next safe steps

- The Lead/integrator may merge these three NEW files; no source change is needed for the validated w461 fix.
- Any refresh of the stale `app.js`/`runWatchdog.js` evidence fingerprints is a separate allowed slice; do not treat the pre-existing failures above as regressions from this validation.
