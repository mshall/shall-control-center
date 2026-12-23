# V7 / SW-442/P1-04/R05 — bounded SQLITE_FULL retry for the offline outbox and atomic prompt create

> **Status:** FIXTURE_TESTED — **G-W436-1 fixed; `disk_pressure` now passes 3/3 criteria with 11 negative controls detected; strict R05 faultLab verdict remains `fail`** (6 of 9 scenarios still blocked, 20/31 criteria missing). Not an R05 pass, not live qualification, not a GO.
> **Task:** `SW-442/P1-04/R05` · **Branch:** `swarm/v7-offline-outbox-disk-pressure-retry` · **Base:** `d714c5db00bfa194169b6d0b01b3887f3670be74`
> **Worktree:** `.worktrees/worker-442-disk-retry` · **Timeline:** tree `tree-5b69afa374319480`, task `SW-442/P1-04/R05`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64
>
> **Evidence label:** FIXTURE_TESTED (temp SQLite only, `PRAGMA max_page_count`). No host disk, partition, network, provider or worker was touched. No real disk was filled.

## 1. Gap closed

w436 finding **G-W436-1 (High)** (`docs/implementation/workstreams/v10-r05-remaining-fault-scenarios.md` §5) recorded:

- `OfflineOutboxService.enqueue()` surfaced `SQLITE_FULL` to the caller with no automatic bounded retry/backoff;
- `promptQueueOperations.createPrompt` only returned `507 storage/full` telling the user to free disk and retry;
- `disk_pressure/bounded_retry_backoff` had no observed delay/retry/exhaustion/escalation facts and was left **missing**, so `disk_pressure` stayed blocked at 2/3 criteria.

SW-442 adds bounded automatic retry/backoff at both safe write seams and maps the criterion with a real positive fixture plus real negative controls.

## 2. Scope — files changed

| File | Change |
|---|---|
| `packages/shall-product/src/offlineOutbox.js` | **additive fix** — `OUTBOX_DISK_PRESSURE_RETRY_DEFAULTS`, `isOutboxStorageFullError`, `diskPressureRetry` constructor option, async `enqueueWithDiskPressureRetry(input, { sleep? })` seam. Existing sync `enqueue()`/dispatch/state machine untouched. |
| `apps/local-runtime/src/promptQueueOperations.js` | **fix** — `createPrompt` is now async and retries its atomic `joinableTransaction` on `SQLITE_FULL` with the bounded schedule; reset of transaction-scoped mutable state per attempt; `507 storage/full` now carries factual `retry` metadata after exhaustion. Optional `env.diskPressureRetry` test seam. |
| `apps/local-runtime/test/v7-offline-outbox-disk-pressure-retry.test.js` | **NEW** — 5 `node:test` tests: retry/exhaustion/no-partial-row/checkpoint, space-restored-during-wait idempotency, 2 negative controls, schedule validation + caller-transaction boundary, promptQueue HTTP path under a page-capped temp DB. |
| `apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` | **minimal w436 mapping update** — `disk_pressure/bounded_retry_backoff` positive + negative control, counts/digest updated; 6 tests still. |
| `reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json` | **w436 evidence refresh** — new mapping, counts/digest, gaps/limits, refreshed fingerprints (offlineOutbox, w436 test/doc, current w417 JSON bytes after SW-434), `w442Refresh` block. |
| `docs/implementation/workstreams/v10-r05-remaining-fault-scenarios.md` | **w436 doc refresh** — amendment banner + affected counts/status/gap text. |
| `docs/implementation/workstreams/v7-offline-outbox-disk-pressure-retry.md` | **NEW** — this report. |
| `reports/evidence/v7-offline-outbox-disk-pressure-retry-2026-12-23.json` | **NEW** — machine-readable w442 facts, negative controls, fingerprints and verification. |

No edit to `app.js`, client/UI, routes, migrations, schema, faultLab, scheduler, lockfile or other product source. The outbox HTTP route in `app.js` (out of scope) still calls the synchronous `enqueue()`; see §8 limits.

## 3. Fix design

### 3.1 `OfflineOutboxService` — bounded retry on the enqueue seam

`enqueueWithDiskPressureRetry(input, { sleep } = {})` (async, additive):

1. Attempts `enqueue(input)` (one atomic transaction: row + attachments + event).
2. If SQLite reports `SQLITE_FULL` (`errcode === 13` or `/SQLITE_FULL|database or disk is full/`), waits the next delay in the policy and retries. Each failed `#tx` executes `ROLLBACK`, so **no partial row, attachment or event remains** and prior committed rows are untouched.
3. Default policy `diskPressureRetry.delaysMs = [1000, 2000]`; validation requires 0–10 non-decreasing positive integer ms values (max 3 600 000). The schedule is configurable per service (`new OfflineOutboxService(db, { diskPressureRetry: { delaysMs } })`).
4. After the last failed attempt (initial attempt + one retry per delay, default 3 attempts) it throws a terminal `OutboxError` (`code: 'outbox/storage-full'`) with:

   ```js
   { exhausted: true, escalated: true, terminal: true, code: 'SQLITE_FULL', errcode: 13,
     errorCode: 'ERR_SQLITE_ERROR', attempts: 3, retries: 2, maxRetries: 2,
     delaysMs: [1000, 2000], maxDelayMs: 2000 }
   ```

5. On success it returns the normal `enqueue` result plus `diskPressureRetry: { retries, delaysMs }` (observed waits). A same-`commandId` replay after success returns `duplicate: true` with the byte-identical entry.
6. Inside a caller-owned transaction (`db.isTransaction === true`) the raw SQLite error propagates immediately: the service does not sleep or retry inside someone else's transaction boundary. Non-storage errors propagate unchanged.
7. `sleep` is injectable per call for deterministic tests; production defaults to a real `setTimeout` promise.

`isOutboxStorageFullError(error)` is exported for reuse and asserted against a real `ERR_SQLITE_ERROR / errcode 13 / database or disk is full` from a page-capped temp DB.

### 3.2 `promptQueueOperations` — atomic prompt-create retry

`createPrompt` remains a single atomic `repository.joinableTransaction` (w226 E3 fix). Around it:

- catches `isStorageFull(error)`, waits `delaysMs[i]` (default `[1000, 2000]`), retries the whole transaction; the outer caller (route) already `await`s, so the async change is transport-neutral;
- `id`, `conversationId`, position and metadata are computed once before the transaction so retries reuse the same identity; `proposal` and the transaction-scoped `initialStatus` are reset per attempt (`transactionStatus` snapshot) so a rolled-back attempt cannot leak state;
- after exhaustion returns `507` with the existing message and `code: 'storage/full'` plus

  ```json
  "retry": { "attempts": 3, "retries": 2, "delaysMs": [1000, 2000],
             "maxRetries": 2, "exhausted": true, "escalated": true }
  ```

- an outer caller transaction (`db.isTransaction === true`) is not retried in place and the 507 omits exhausted facts when the transaction owner must decide;
- `env.diskPressureRetry` (`{ delaysMs?, sleep? }`) is an optional test seam; production uses the default bounded schedule with real timers.

## 4. Observed behaviour (temp page-capped SQLite only)

Mechanism: `PRAGMA max_page_count = page_count` on a disposable temp DB in the OS temp dir; a 16 KiB outbox payload or a ~1 MiB prompt then fails with the real SQLite error `ERR_SQLITE_ERROR`, `errcode 13`, `errstr 'database or disk is full'`. The DB is removed in `t.after`. **No host disk was filled and no real partition was touched.**

| Observation | Result |
|---|---|
| Outbox, space never restored | sleeps recorded `[1000, 2000]`; terminal `outbox/storage-full` details `exhausted/escalated/terminal true`, `attempts 3`, `retries 2`, `maxRetries 2`, `maxDelayMs 2000`; `get(writeId) === null`; outbox row/event counts unchanged; checkpoint row stays `pending` with the same payload digest; `PRAGMA integrity_check == 'ok'` before and after reopen |
| Outbox, space restored during the first retry sleep | sleeps `[1000]`; one row enqueued (`counts.total 2` incl. checkpoint); dispatch acks checkpoint then write once each (2 effects); replay with same `commandId` + payload → `duplicate: true`, byte-identical entry, `dispatchNext` idle (`dispatched:false, reason:'idle'`), effects stay 2 |
| Outbox, space restored after exhaustion | same `commandId` enqueues once (0 waits), dispatch acks both rows, replay duplicate + idle, one effect per action |
| Empty schedule (`delaysMs: []`) | one attempt then terminal error (`retries 0`, `maxRetries 0`, `attempts 1`, `maxDelayMs 0`, exhausted/escalated true) |
| Invalid schedule (`[2000,1000]`, `[0]`, non-array) | constructor `outbox/invalid-options` — non-decreasing positive integers enforced |
| Caller-owned transaction | raw SQLite error propagates, no sleep, no retry, caller rolls back |
| promptQueue, space never restored | HTTP `POST /api/v1/prompts` → `507 storage/full` with `retry` facts above; `prompt_runs` and `conversations` counts unchanged; `PRAGMA integrity_check ok` |
| promptQueue, space restored, same Idempotency-Key retried | `201`, exactly one new prompt + one conversation; replay same key/text → `200 idempotent:true` same id, still exactly one prompt row with that `commandId` |

## 5. Negative controls (executed broken fixtures, not product claims)

| Broken fixture | What the broken harness did | Observed facts | Invariant |
|---|---|---|---|
| Disk retry-budget reset | after the terminal `outbox/storage-full`, ignored the budget, waited another 1000 ms and retried `enqueue()` once more (still SQLITE_FULL) | `retries 3`, `maxRetries 2`, `delaysMs [1000,2000,1000]`, `maxDelayMs 2000`, `exhausted false`, `escalated false` | `evaluateInvariant('bounded_retry_backoff', facts).ok === false` (`exceeds maxRetries`) |
| Pre-fix no-retry 507 | one `enqueue()` attempt throws the raw SQLITE_FULL; caller reports exhausted but has no escalation | `retries 0`, `delaysMs []`, `exhausted true`, `escalated false` | fails (`exhausted without escalation`) |
| Product fixture (control) | the real `enqueueWithDiskPressureRetry` path | `retries 2`, `delaysMs [1000,2000]`, `exhausted true`, `escalated true` | passes |

The w436 mapping adds the positive observation and the first broken control (with `deliberatelyBroken: true`) to the strict faultLab report; the other broken control is asserted in the new w442 test.

## 6. w436 mapping / evidence refresh (honest flip)

| Fact | Before SW-442 | After SW-442 |
|---|---|---|
| `disk_pressure` status | blocked 2/3 | **pass 3/3** (missing 0) |
| mappings / observations / negative controls | 10 / 10 / 10 (10 detected) | **11 / 11 / 11 (11 detected)** |
| criteria passed / missing | 10 / 21 | **11 / 20** |
| scenarios passed / blocked | 2 / 7 | **3 / 6** |
| blocking blockers / retest paths | 42 | **40** |
| report digest | `sha256:3163f1420eaf313e2a22741ce14c1120e996ffc8f7ae8db224312a3bbab6b4b5` | **`sha256:8f663e2b206df9caf6a899b8ab2341b6690ff2edf0852860e4499d0a37df8455`** |
| plan digest | `sha256:4613ef25aefe13debc8d32cce644bc962bfd55fd319ba1b7d78edf721e082011` | unchanged |
| strict verdict | `fail` | **`fail`** (still 20 missing criteria / 6 blocked scenarios) |

`mappings[10] = disk-bounded-retry-backoff` (scenario `disk_pressure`, criterion `bounded_retry_backoff`):

- observation facts `{retries:2,maxRetries:2,delaysMs:[1000,2000],maxDelayMs:2000,exhausted:true,escalated:true}` — gate passed;
- negative-control facts `{retries:3,maxRetries:2,delaysMs:[1000,2000,1000],maxDelayMs:2000,exhausted:false,escalated:false}` — gate fails as required;
- `evidenceRef`/`negativeEvidenceRef` are the existing `#W436_ANCHOR disk_pressure positive|negative` anchors in the w436 test;
- `escalated` for disk pressure is the local definition: terminal `outbox/storage-full` OutboxError with `details.exhausted/escalated/terminal === true` after the bounded retries. There is no durable `failed` row for a write that never fit on disk; `no_silent_loss` therefore still counts acknowledged enqueues only.

### 6.1 Fingerprint refresh

The w436 evidence recorded `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` at 43388 bytes / `sha256:c626fd7a939595c371c5dadc08ce55331d78b84f7207b87293467108cd45600b`. SW-434 (w417 watchdog validation, merged after w436) changed that file to **45698 bytes / `sha256:2961f4792a6f5466166c0db2ba5666a23da20ce2f55e160a0406c009bf53a3cb`** (w417's report digest/counts unchanged). w436's fingerprint is refreshed to the current bytes.

Re-pinned after this change:

| File | Before | After |
|---|---|---|
| `packages/shall-product/src/offlineOutbox.js` | 70326 B / `7c6d781b…` | 74979 B / `38cefd51…` |
| `apps/local-runtime/src/promptQueueOperations.js` | 62532 B / `144a02a9…` | 64723 B / `709c0404…` |
| `apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` | 74300 B / `de9914b0…` | 80334 B / `a4230f39…` |
| `docs/implementation/workstreams/v10-r05-remaining-fault-scenarios.md` | 21456 B / `46b4fdd9…` | updated (see evidence) |
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` | 43388 B / `c626fd7a…` | 45698 B / `2961f479…` |

New fingerprints are also recorded for the w442 test, this doc and the w442 evidence; the w442 evidence JSON ends with a `w442FingerprintChain` block giving exact full hashes. The w436 test asserts every recorded fingerprint byte-for-byte.

## 7. Verification

```bash
node --test --test-reporter=spec apps/local-runtime/test/v7-offline-outbox-disk-pressure-retry.test.js
node --test --test-reporter=spec apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js
node --test packages/shall-product/test/offlineOutbox.test.js
node --test --test-name-pattern='SQLITE_FULL' apps/local-runtime/test/v7-e3-fixes.test.js
TMPDIR=$(mktemp -d /tmp/shall-w442-suite.XXXXXX) npm test
npm run secret-scan
```

| Check | Result |
|---|---|
| New w442 test | **tests 5 · pass 5 · fail 0 · exit 0** |
| w436 refreshed test | **tests 6 · pass 6 · fail 0 · exit 0** (plan digest unchanged; new report digest above; all 11 mappings/negative controls live; all fingerprints recompute) |
| Existing offline outbox tests | 29/29 pass |
| Existing prompt SQLITE_FULL test | 1/1 pass (now includes the default `[1000,2000]` waits before the 507) |
| Full workspace suite | `TMPDIR=$(mktemp -d /tmp/shall-w442-suite.XXXXXX) npm test` → **26 workspace summary blocks · tests 4268 · pass 4195 · fail 5 · cancelled 0 · skipped 68 · todo 0 · exit 1** — see below |
| Baseline reproduction | with the w442 changes stashed, `node --test apps/local-runtime/test/v7-p106-plugin-health-route.test.js` → **tests 14 · pass 11 · fail 3 · exit 1** (same failures) |
| Secret scan | `npm run secret-scan` → **passed — 1837 tracked text files (includes untracked new files), 0 findings** (current tree only) |

**Honest suite status:** the final full-suite run exited 1 with 5 failures:
4 stable pre-existing failures at base `d714c5db` (untouched by this change)
plus 1 transient unrelated failure (below). The same tree was run twice; the
earlier run had 4196 pass / 4 fail (the transient test passed there).

1. `apps/local-runtime/test/v10-r01-real-source-manifest.test.js:467` — expects
   branch `main`, this worktree is `swarm/v7-offline-outbox-disk-pressure-retry`.
2-4. `apps/local-runtime/test/v7-p106-plugin-health-route.test.js` lines
   358/694/893 (three SW-432 owner plugin-health route tests) — `available !==
   verified` (line 400/704/913). The baseline stash run reproduces exactly these
   3 failures without any w442 change.
5. `apps/local-runtime/test/v64-owner-migration.test.js:492` — final run failed
   with `TypeError: fetch failed` / `ECONNRESET` from its loopback test identity
   provider HTTP request. An isolated rerun passes (**1/1, 8.8 s**); the earlier
   full-suite run of the same code passed this test. It is a transient,
   unrelated loopback-IdP failure.

The full suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`;
it was restored with `git checkout --` before the secret scan and is not part
of this change. No failures are waived.

## 8. Limits (honest)

- **Synthetic, temp-only.** Full disk is `PRAGMA max_page_count` on a disposable temp SQLite file; no real host disk, partition, file system or power loss was exercised. One host (macOS arm64), Node v24.15.0.
- **`app.js` out of scope.** The existing HTTP outbox route still calls synchronous `service.enqueue()` unchanged, so it does not use `enqueueWithDiskPressureRetry` yet. The new seam is available to callers/tests now; wiring the route would need a separate allowed edit. The prompt-create HTTP route does use the new retry path (route awaits the operation).
- **In-request wait.** The default retry sleeps 1000 + 2000 ms inside the request; exhausting storage-full takes ~3 s before the terminal 507/error. No background scheduler, no cross-restart retry state (a write that never fit has no row to persist; that is the point of "no partial row").
- **Local escalation definition.** Disk-pressure escalation is the terminal `outbox/storage-full` error / 507 retry metadata, not a durable failed outbox row (impossible to persist when SQLite is full). The faultLab gate is pure; passing it is synthetic evidence, not live qualification.
- **Strict R05 verdict still `fail`**: 3/9 scenarios pass, 6/9 blocked, 20/31 criteria missing (worker_timeout, model_exhaustion, duplicate_events, stalled_tool, partial_backup, concurrent_pause_cancel_steer_send_now). This fix does not resolve R05, R01/R02/R06/R07 or any qualification; no GO.
- **faultLab remains pure/unwired** (`runtimeWired:false`, `persistence:false`, `evaluatesInjectedEvidenceOnly:true`); no product route reads its report.

## 9. Next safe steps (outside this scope)

- To make the outbox HTTP route benefit, add a separately scoped edit in `app.js` that awaits `service.enqueueWithDiskPressureRetry(...)` and maps `outbox/storage-full` to a safe 507 with `retry` metadata; re-run the outbox route tests with a page-capped temp DB.
- Keep the w417 evidence fingerprint in mind: any later change to the w417 JSON/test/app.js should add another provenance refresh rather than silently editing counts.
- Do not merge this as an R05 pass; do not label a subset as live qualification.
