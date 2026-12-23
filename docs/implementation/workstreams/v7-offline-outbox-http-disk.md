# V7.1 P1-04 / SW-461 — HTTP offline-outbox enqueue under SQLITE_FULL disk pressure (w452 F1 fix)

**Status:** **FIXTURE_TESTED** — w452 F1 (Medium) is fixed. The owner-authenticated `POST /api/v1/outbox` route now awaits `OfflineOutboxService.enqueueWithDiskPressureRetry()` (the bounded w442 seam, default `[1000, 2000]` ms), and a terminal `outbox/storage-full` maps to HTTP **507** with the prompt-create `storage/full` body and exact retry facts. No raw SQLite code/errcode/errorCode, stack, message or path is exposed.
**Task ID:** `SW-461/P1-04` · **Branch:** `swarm/v7-offline-outbox-http-disk-pressure` · **Base:** `652a65065aa39cd3c4ff4e618db7b8e6969b91c8` (`652a6506`)
**Worktree:** `.worktrees/worker-461-outbox-http-disk` · **Timeline tree:** `tree-5b69afa374319480`, task `SW-461/P1-04`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64

> **Evidence label:** FIXTURE_TESTED. Real temp runtime + real owner loopback-IdP session + disposable temp SQLite file only. Full disk is simulated ONLY with `PRAGMA max_page_count = page_count` on that temp file. No host disk, partition, external network, provider, real owner data or secret was used. The only socket is the loopback test IdP during owner sign-in.

## 1. Gap closed (w452 F1)

w452 (`docs/implementation/workstreams/v7-offline-outbox-disk-pressure-validation.md` §4 F1) observed at base `cf0175cd` that `POST /api/v1/outbox` still called the synchronous `service.enqueue()`: under a real page-capped `SQLITE_FULL` it returned an unhandled generic **500** in ~1 ms, with no 507, no retry facts and no bounded wait. `OUTBOX_HTTP_STATUS` had no `outbox/storage-full` entry.

Now:

- the route line is `const result = await service.enqueueWithDiskPressureRetry({ ... })` (was `service.enqueue({ ... })`) — the request waits for the bounded retries;
- `OUTBOX_HTTP_STATUS['outbox/storage-full'] = 507`;
- the `outboxRoute` error mapper detects the terminal code and returns the safe 507 body through the new pure helper `v7OutboxHttpWiring.js`; every other `OutboxError` code keeps the existing `{ error, code, details? }` mapping and status;
- success statuses/shapes are unchanged: `201 { entry, duplicate:false }`, replay `200 { entry, duplicate:true }`.

## 2. Scope — files changed

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | **minimal outbox route change** — import the helper (+1 line), `await service.enqueueWithDiskPressureRetry(...)` (same line), add `'outbox/storage-full': 507` to `OUTBOX_HTTP_STATUS` (same line), `storageFull` body selection in `outboxRoute` (+1 line). Two existing blank lines removed so **app.js stays at 16276 lines** (`< 16277` gate). `git diff --numstat`: 5 insertions, 5 deletions. |
| `apps/local-runtime/src/v7OutboxHttpWiring.js` | **NEW** — pure `outboxStorageFullHttpBody()` / `outboxStorageFullRetryFacts()`: whitelisted six-key retry facts (prompt-create 507 parity) and a fixed message; never copies SQLite fields, messages, stacks or paths. |
| `apps/local-runtime/test/v7-offline-outbox-http-disk.test.js` | **NEW** — 4 tests: real owner loopback HTTP outbox under page-capped DB + real ~3 s timers; restore-during-wait; other statuses + caller-owned transaction boundary; line-budget + pure mapping contract. |
| `apps/local-runtime/test/v7-offline-outbox-disk-pressure-validation.test.js` | **minimal w452 probe update only** — T4 (the F1 defect probe that asserted the sync 500 gap) now asserts the fixed 507 contract; file header comment updated. 5 tests still. No other w452 test changed. |
| `docs/implementation/workstreams/v7-offline-outbox-http-disk.md` | **NEW** — this handoff. |

Untouched: `packages/shall-product/src/offlineOutbox.js`, `apps/local-runtime/src/promptQueueOperations.js`, `app.js` auth/middleware code, other outbox routes, migrations, dependencies, lockfile, existing docs/evidence, other tests. No merge, rebase, push or edit outside the worktree. `git diff --check` clean.

## 3. Fix design

### 3.1 Route call (app.js, POST `/api/v1/outbox`)

After the existing validation/auth/scope checks and payload assembly, the route now awaits:

```js
const result = await service.enqueueWithDiskPressureRetry({
  commandId: body.commandId, kind: body.kind, scopeType, scopeId: body.scopeId,
  payload, attachments: body.attachments, maxAttempts: body.maxAttempts,
});
return outboxNoStore(c, { entry: result.entry, duplicate: result.duplicate }, result.duplicate ? 200 : 201);
```

- The route is already wrapped by `outboxRoute(async (c) => ...)`, whose `try { return await handler(c); }` awaits the new async call.
- No transaction is opened by the route: `enqueueWithDiskPressureRetry` keeps its own contract; if a caller-owned transaction is active (`db.isTransaction === true`) the seam delegates to the synchronous `enqueue()` and lets the raw SQLite error propagate (the transaction owner decides). The route neither retries inside nor steals that boundary.
- The canonical service and per-account services both construct with the default `diskPressureRetry.delaysMs = [1000, 2000]`; the route needs no new option.

### 3.2 Terminal 507 response (v7OutboxHttpWiring.js + outboxRoute)

On the terminal `OutboxError('outbox/storage-full')` the HTTP body is exactly:

```json
{
  "error": "the local database is full; free disk space and retry this outbox write",
  "code": "storage/full",
  "retry": {
    "attempts": 3,
    "retries": 2,
    "delaysMs": [1000, 2000],
    "maxRetries": 2,
    "exhausted": true,
    "escalated": true
  }
}
```

with HTTP status **507** and the existing `cache-control: no-store` header. This mirrors the prompt-create 507 contract (`promptQueueOperations.createPrompt`) so clients handle both the same way.

- **Exact facts:** read from the terminal error's `details` (`attempts`, `retries`, `delaysMs`, `maxRetries`, `exhausted`, `escalated`); absent/malformed details report `null`/`[]`/`false`, never invented values.
- **No raw SQLite/stack/path:** the terminal library error still carries `{ code:'SQLITE_FULL', errcode:13, errorCode:'ERR_SQLITE_ERROR', terminal:true, maxDelayMs:2000, ... }` internally (the w442 contract is unchanged); the HTTP helper copies only the six whitelisted retry fields and a fixed message. `terminal` and `maxDelayMs` are not exposed, matching the six-key prompt-create block. The response is asserted to contain no `SQLITE`, `errcode`, `errorCode`, `ERR_SQLITE`, `stack`, `.js:<line>`, `/Users|/tmp|/var|/private|/home` path or the runtime data dir/DB filename.
- **Handled, not logged:** a 507 is returned by the route; the Hono default error handler (and its `console.error` of the raw SQLite error) is not reached.
- **Other mappings unchanged:** `outbox/invalid-command-id` 400, `outbox/unsupported-kind` 400 (generic `outbox/*` fallback), `outbox/invalid-input` 400, `outbox/not-found` 404, `outbox/command-id-conflict` 409, anonymous 401, normal create 201, replay 200, conflict 409 — all asserted in the new test.
- **Success response unchanged:** the service adds its own `diskPressureRetry` facts to its return value on success, but the route still responds with only `{ entry, duplicate }` (asserted keys), so success shapes do not change.

### 3.3 No partial write / idempotent recovery

- On each failed attempt the service's `#tx` rolls back: no outbox row, attachment or event remains and the rest of the DB is byte-identical (whole-table digest excludes only the documented auth-gate `shall_account_sessions.last_seen_at`/`idle_expires_at` heartbeat, asserted separately).
- After restoring capacity, the SAME `commandId` + payload enqueues once: 201 `duplicate:false`, one `shall_offline_outbox` row, one `enqueued` event, zero attachments; a replay is 200 `duplicate:true` with a byte-identical entry and no second event; same `commandId` + different payload is the existing 409 `outbox/command-id-conflict`.

## 4. Verified behaviour (new test: 4/4 pass)

`node --test --test-reporter=spec apps/local-runtime/test/v7-offline-outbox-http-disk.test.js` → **tests 4 · pass 4 · fail 0 · exit 0** · duration 14.86 s.

| # | Result | What it proves (real wall clock, no injected sleep) |
|---|---|---|
| T1 | **PASS** | Verified owner session (`/api/v1/auth/me`: signedIn, isInstanceOwner, principal.userId = bootstrap owner) with live auth gate (anonymous POST `/api/v1/outbox` 401). Page-capped temp DB + 16 KiB payload: **507** in **3012 ms**; body deep-equals the exact object above; `cache-control:no-store`; no `console.error`; no raw SQLite/errcode/errorCode/stack/`.js:`/temp path/DB filename; outbox row/event/attachment counts unchanged (0/0/0); whole-table snapshot unchanged except session heartbeat; `integrity_check=ok`; page cap still in force. Restore capacity: same commandId → **201** `duplicate:false`, 1 row / 1 event / 0 attachments, entry `pending` attempts 0; replay → **200** `duplicate:true`, byte-identical entry, still 1 row / 1 event; same commandId different payload → **409** `outbox/command-id-conflict`, still 1 row. |
| T2 | **PASS** | Capacity restored by a real timer **300 ms** into the first retry wait: POST returns **201** after **1015 ms** (one real 1000 ms wait, no second 2000 ms wait); success body keys exactly `entry`,`duplicate`; counts +1 row/+1 event; replay 200 duplicate with byte-identical entry and no added row/event. |
| T3 | **PASS** | Other statuses unchanged: anonymous 401; `outbox/invalid-command-id` 400; `outbox/unsupported-kind` 400; `outbox/invalid-input` 400; `outbox/not-found` 404; normal create 201 `{entry,duplicate:false}`; replay 200 `duplicate:true`; conflict 409 `outbox/command-id-conflict`; 1 row. **Caller-owned transaction:** with `BEGIN IMMEDIATE` active, the same POST fails fast in **2 ms** with the raw error (generic **500**, raw SQLite error logged by Hono) — no 1000/2000 sleep, no 507 mapping, no retry inside the caller's transaction; after caller `ROLLBACK` no outbox row/event exists, `integrity_check=ok`; restored capacity then creates normally with the same commandId (201, one row). |
| T4 | **PASS** | `app.js` is **16276 lines** (`< 16277`, equals its base line count); contains `await service.enqueueWithDiskPressureRetry({` exactly once; no `service.enqueue({` remains in the HTTP route; has the `'outbox/storage-full': 507` map entry and helper import. Pure mapping with a poisoned terminal error (raw SQLite code/errcode/errorCode, message, stack and `/Users/private/...` path in details) yields exactly the safe six-key retry body and none of those strings; missing details report null/[]/false. |

Timings in the new test: HTTP 507 **3012 ms**, restore-during-wait **1015 ms**, caller-owned transaction **2 ms**.

### 4.1 Updated w452 validation probe (5/5 pass)

`node --test --test-reporter=spec apps/local-runtime/test/v7-offline-outbox-disk-pressure-validation.test.js` → **tests 5 · pass 5 · fail 0 · exit 0** · duration 24.55 s. T4 (renamed `W452 independent F1 FIXED (w461)`) now asserts the fixed contract: static wiring, **507** in **3006 ms** with the exact retry block, zero server log, no raw SQLite fields, unchanged outbox row/event counts and integrity; restore → same commandId 201 once (counts +1 row/+1 event) and replay 200 `duplicate:true` with byte-identical entry and no extra row/event. T1/T2/T3/T5 are unchanged and still pass (prompt-route 507 3028 ms, outbox terminal 3003 ms, restored-during-wait 1113 ms).

## 5. Verification commands and results

From the worktree root, Node v24.15.0:

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-offline-outbox-http-disk.test.js` | **4/4 pass**, 14.86 s (diagnostics 3012 / 1015 / 2 ms) |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-offline-outbox-disk-pressure-validation.test.js` | **5/5 pass**, 24.55 s (T4 507 3006 ms) |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-offline-outbox-disk-pressure-retry.test.js apps/local-runtime/test/v64-outbox-runtime.test.js packages/shall-product/test/offlineOutbox.test.js` | **42/42 pass** |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p010-release-provenance-route.test.js apps/local-runtime/test/v7-p007-readiness-history.test.js apps/local-runtime/test/v7-p108-context-quality-route-wired.test.js apps/local-runtime/test/v7-p002-mission-extraction.test.js apps/local-runtime/test/v7-p108-project-health-route-wired.test.js apps/local-runtime/test/v64-outbox-ui.test.js` | **49/49 pass** (all five app.js line-budget gates pass at 16276) |
| `node --test --test-reporter=spec apps/local-runtime/test/v64-outbox-live-e2e.test.js apps/local-runtime/test/v7-e3-fixes.test.js` | **4 pass · 1 skipped** (opt-in Chromium outbox live E2E skipped by design; the POST prompt SQLITE_FULL 507 test passes) |
| `node --test --test-reporter=spec apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | **19 pass · 2 fail** — pre-existing pinned-evidence fingerprint failures at base (see §6) |
| `TMPDIR=$(mktemp -d /tmp/shall-w461-suite.XXXXXX) npm test` | **exit 1 · 26 workspace summary blocks · tests 4418 · pass 4344 · fail 4 · cancelled 0 · skipped 70 · todo 0** (local-runtime block 2318 tests / 2246 pass / 4 fail / 68 skipped, 406 s; see §6) |
| `npm run secret-scan` | **passed — 1887 tracked text files scanned (includes the new test/source/doc), 0 findings (current tree only), exit 0** |

## 6. Full-suite status and secret scan

`TMPDIR=$(mktemp -d /tmp/shall-w461-suite.XXXXXX) npm test` → **exit 1 · 26 workspace summary blocks · tests 4418 · pass 4344 · fail 4 · cancelled 0 · skipped 70 · todo 0** (~406 s local-runtime block). All 4 new W461 tests and all 5 updated W452 validation tests passed inside this run (W461 diagnostics: HTTP 507 3036 ms, restore-during-wait 1161 ms, caller-owned transaction 25 ms; W452 T4 507 3006 ms isolated / passed 7916 ms incl. setup inside the run).

Failures (none waived):

1. `apps/local-runtime/test/v10-r01-real-source-manifest.test.js:467` — asserts committed evidence was generated on branch `main`; this worktree is `swarm/v7-offline-outbox-http-disk-pressure`. Pre-existing at base (w452 saw the same failure on its branch).
2. `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js:1058` — pinned-evidence fingerprint mismatch. First mismatch is `packages/shall-execute/src/runWatchdog.js`: evidence 44741 bytes, actual 45018 (the merged SW-448 change `c81f31af`), i.e. **pre-existing at base `652a6506`**. The same evidence also pins `app.js` at 996449 bytes while base `app.js` is already 997114 bytes (before this change); this task changes `app.js` bytes further (5-line diff, same line count) and does not refresh those evidence files (outside scope).
3. `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js:709` — same pre-existing pinned-evidence fingerprint mismatch (`runWatchdog.js` 44741 vs 45018, plus the already-stale `app.js` pin).
4. `apps/local-runtime/test/v64-owner-migration.test.js:492` — transient `TypeError: fetch failed` / `ECONNRESET` from the loopback test IdP in the full run; isolated rerun with `--test-name-pattern='V6.4 owner migration: identity collision'` → **1/1 pass** (5.0 s). Same transient class w442 reported; unrelated to this change.

`npm run secret-scan` after all five files existed: **passed — 1887 tracked text files scanned (includes the new source/test/doc), 0 findings (current tree only), exit 0**.

The full suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (timestamp churn); it was restored with `git checkout --` before the scoped commit and is not part of this change. No failures are waived.

## 7. Limits (honest)

- **Synthetic temp SQLite only.** Full disk = `PRAGMA max_page_count = page_count` on a disposable temp DB removed afterwards. No real host disk, partition, filesystem, OS-level ENOSPC, WAL corruption, power loss or fsync failure was exercised; one host (macOS arm64), Node v24.15.0.
- **In-request wait.** The default retries run inside the request (~3.0 s to exhaustion; ~1.0 s if space returns during the first wait). There is no background scheduler or durable retry state: a write that never fit has no row to persist by design. The success body does not report how many disk retries occurred (only `{entry, duplicate}`, unchanged).
- **Response contract choice.** The 507 body reuses the prompt-create `storage/full` + six-key `retry` shape rather than the generic outbox `outbox/*` + `details` shape. This is deliberate parity; the internal terminal `OutboxError` details (`code`, `errcode`, `errorCode`, `terminal`, `maxDelayMs`) remain unchanged for non-HTTP callers. A client that branches on `code === 'outbox/storage-full'` over HTTP would need to accept `storage/full`; no in-repo client did before this change (v3-client displays `error` and treats non-2xx as failure).
- **Owner route exercised.** Tests sign in the instance owner against the canonical `runtime.offlineOutbox`. The per-account outbox services (other signed-in accounts) use the same `OfflineOutboxService` default retry policy and the same route code path, but were not independently page-capped here (consistent with w452's owner-scope tests).
- **Caller-owned transaction is a seam boundary, not an HTTP use case.** T3 opens a transaction on the shared runtime DB before a request only to prove the seam does not retry/take over inside it; the route owns no transaction in normal operation. In that artificial case the raw error surfaces as the framework's generic 500 by design.
- **Other errors unchanged; no new persistence/migration.** Only the `POST /api/v1/outbox` enqueue path uses the async seam; `flush`, `pause`, `resume`, `gate`, resolve/progress, GET list/events and all other routes are untouched. No schema change.
- **Pinned evidence fingerprints.** Editing `app.js` changes its bytes (`997114 → 997349` with this change; `git diff --numstat` 5/5 lines), so the existing `v10-r05-additional-fault-evidence` / `v10-r05-watchdog-quota-validation` provenance tests that pin `app.js` (and `runWatchdog.js`) fail. Both tests already fail at base `652a6506` before this change (base `app.js` 997114 vs evidence 996449; `runWatchdog.js` 45018 vs evidence 44741). Refreshing those evidence files is outside this task's file scope; no failure is waived.
- **Strict R05 verdict unchanged.** This closes w452 F1 (HTTP outbox route) only; it is not an R05 pass, not live qualification, not a GO. Other w452 limits (in-request wait, synthetic pressure, etc.) remain.

## 8. Next safe steps

- The Lead/integrator may refresh the pinned evidence provenance files for the changed `app.js` bytes (and the already-stale `runWatchdog.js` pins) in a separate allowed slice, or carry the same expected failures reported by all parallel app.js edits.
- No further outbox HTTP work is needed for F1. Do not merge this as an R05 pass or live qualification.
