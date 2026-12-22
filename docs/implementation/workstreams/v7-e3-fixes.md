# V7 E3 — follow-up fixes for w225 findings (w226)

**Status:** BUILT · VERIFIED_TEST — new regression file 4/4; local-runtime suite 1131 tests / 1097 pass / 0 fail / 34 skipped; root `npm test` 2331 tests / 2295 pass / 0 fail / 36 skipped; updated opt-in stress exercise 1/1.
**Branch:** `swarm/v7-e3-fixes` · **Base:** `2b6df23` · **Worktree:** `.worktrees/worker-226-e3-fixes`
**Timeline:** tree `tree-5b69afa374319480` · tasks `e3-release-gates` / `b4-reliability`
**As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0, macOS arm64
**Commit:** HEAD of this branch (the commit containing this handoff; SHA reported in the worker completion message)

This workstream fixes the three product findings plus the timer observation recorded by
w225 in `docs/implementation/workstreams/v7-stress-exercise.md` and
`reports/evidence/v7-stress-exercise-2026-12-22.json`. No new V7 target is claimed; the
14-day qualification and the E3-01/02 matrix remain pending exactly as w225 recorded.

## 1. Scope files (only these were touched)

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | `GET /api/v1/conversations/:id/messages` offset + keyset cursor pagination; `POST /api/v1/prompts` one atomic write transaction and safe 507 `storage/full` response |
| `apps/local-runtime/src/v7Runtime.js` | `V7_MAX_WATCHDOG_RUNS = 200`; bounded retention for inactive watchdog runs (active runs never pruned); escalation/ack cleanup |
| `packages/shall-execute/src/scheduler.js` | `stop()` keeps its settle-vs-timeout timer handle and always clears it |
| `apps/local-runtime/test/v7-e3-fixes.test.js` | **NEW** — 4 deterministic regression tests (deep pagination, SQLITE_FULL rollback, watchdog retention/restart, stop timer) |
| `apps/local-runtime/test/v7-stress-exercise.test.js` | optional: asserts the fixed pagination, 507 + no orphan conversation, timer/watchdog notes |
| `docs/implementation/workstreams/v7-e3-fixes.md` | **NEW** — this handoff |

No migration, UI/client/style (`v3-client.js`/CSS belongs to w227), dependency, lockfile,
package source or committed evidence JSON was changed. `node_modules` was installed
locally (`npm ci --ignore-scripts --no-audit --no-fund`, git-ignored). Nothing was merged,
pushed or rebased; no server/port was started.

---

## 2. Finding 1 — messages history was capped at the first 500 rows

**Before:** `GET /api/v1/conversations/:id/messages` passed only `limit` to
`ConversationService.messages()`, which clamped it to 500 and had no offset. A conversation
with 800+ rows (841 in the w225 fixture) could not be read past row 500.

**Fix (route-level, no service/package change):**

- `limit` — integer `1..500`, default **200** (unchanged default and cap).
- `offset` — non-negative safe integer, default **0**.
- `cursor` — optional opaque base64url JSON keyset anchor `{v:1, c:<created_at>, r:<rowid>}`.
  `cursor` and an explicit `offset` cannot be combined (400).
- Bad `limit`/`offset`/`cursor` values return **400** `{ error }`, matching the
  `/api/v1/prompts` list validation shape. `limit=501`, `limit=0`, `limit=1.5`,
  `limit=abc`, `offset=-1`, `offset=1.5`, `offset=abc` and malformed cursors were tested.
- Ordering is unchanged: `ORDER BY created_at ASC, rowid ASC` (oldest-first, deterministic
  tie-break).
- Message object shape is unchanged: all `prompt_runs` columns from the existing service
  path, `steps` parsed to the array, `output_html` (safe render), per-message `attachments`,
  and `toolSelection`. No `rowid`/cursor internals are returned in a message.
- Additive top-level page fields next to `conversation` and `messages`:
  `total, limit, offset, hasMore, nextOffset, nextCursor`. `offset` is the effective
  ordinal (also in cursor mode, computed as the count at/before the anchor);
  `nextOffset` is `null` on the last page; `nextCursor` is only present when `hasMore`.
- Cursor query: `(created_at > c OR (created_at = c AND rowid > r))`, so a row appended
  while paging cannot shift an ordinal and create a duplicate; offset remains the simple
  snapshot walk. `total` counts the same conversation+project rows.

**Tests (`v7-e3-fixes.test.js`):** seeds **1,207** messages in a temp SQLite DB with
created_at ties in groups of three (exercises the rowid tie-break); walks offset
500+500+207 and cursor 500+500+207, asserting all 1,207 ids appear exactly once in
expected order; checks the legacy default 200-message page, page metadata, every message
field, last partial page, past-end page, bounds errors, cursor+offset rejection, and
existing project scoping (other project → 404, missing projectId → 400).

**Limits:** a page is still at most 500 messages; a cursor is an opaque but unauthenticated
position anchor (not a signed token) and is validated to its shape only; each page is a
separate read (no multi-page SQLite snapshot), so a deleted/moved row between requests can
still be missing from a walk. The tests cover the static fixture and the keyset property,
not concurrent writers.

---

## 3. Finding 2 — SQLITE_FULL returned an unhandled 500 and could orphan a conversation

**Before:** `conversations.ensure()` wrote the conversation row before the prompt insert;
when the prompt insert failed with SQLite `SQLITE_FULL` the route returned plain
`500 Internal Server Error` and left the conversation behind.

**Fix:**

- The intended conversation is now resolved with **reads only** before validation:
  project exists, `conversationId` is text (empty string keeps the legacy “new
  conversation” behaviour), an existing id must belong to the same project, otherwise a
  new id is generated in the same `conv_<12 hex>` format as `ConversationService.create()`.
- All writes of prompt creation now happen inside **one `BEGIN IMMEDIATE … COMMIT`**
  transaction: `conversations.ensure` (insert if new), `INSERT INTO prompt_runs`,
  `persistExecutionContext`, `goals.attach` (+ blocker hold updates),
  `permissions.createProposal` (+ `manual_proposal_id`), attachment links,
  `conversations.markMessage`, `traceability.addRequirements`, and the initial
  `pushStep` rows. `scheduler.kick()` is called only after the commit.
- The product services that start their own transaction (`goals.attach`, etc.) already
  check `db.isTransaction`; node:sqlite exposes that as the real transaction getter, so
  they join the outer transaction instead of nesting `BEGIN`.
- Any error with `errcode === 13` or a `SQLITE_FULL` / `database or disk is full` message
  inside the transaction triggers `ROLLBACK` and returns
  **507** `{ "error": "the local database is full; free disk space and retry this prompt", "code": "storage/full" }`
  (a safe JSON error, no retry loop). Any partial conversation/prompt/context/goal/
  proposal/attachment/step rows are rolled back.
- A concurrent `commandId` UNIQUE conflict is still handled after rollback with the same
  200 idempotent-replay / 409 `queue/command-conflict` / 409 `tools/idempotency-conflict`
  responses as before (`v65`/`v3` idempotency tests stay green).

**Tests (`v7-e3-fixes.test.js`):** temp SQLite file + `createApp`, project created, then
`PRAGMA max_page_count = page_count` (no host disk filled). A ~1 MiB prompt POST returns
**507** with `code:'storage/full'` and JSON error; `prompt_runs` and `conversations` counts
are unchanged (0/0); `quick_check = ok`. After restoring `max_page_count`, the same route
returns **201** with a conversation. A second capped request into that existing
conversation returns 507 with the conversation row byte-identical (title/timestamp/message
link not mutated) and counts unchanged.

**Limits:** only `POST /api/v1/prompts` is wrapped; other write routes (queue edits,
backups, etc.) keep their prior error behaviour. `SQLITE_BUSY`/other SQLite errors are not
mapped to 507 here. The pressure fixture simulates `SQLITE_FULL` with `max_page_count`; it
is not an OS-level full-filesystem test. The transaction adds a synchronous write lock for
the duration of the route body and was not load-measured.

---

## 4. Finding 3 — `v7.runtime.state.v1` watchdog.runs grew ~2.6 KB per claim

**Before:** every observed prompt run stored the full `lastDecision` (diagnostics +
evidence) under `watchdog.runs`; only `watchdogEvents` was capped at 500. w225 measured
`watchdog.runs` 0 → 122 and state JSON 1,277 → 318,623 bytes after 122 claims.

**Fix (in `v7Runtime.js`):**

- New exported constant **`V7_MAX_WATCHDOG_RUNS = 200`** — the maximum number of retained
  *inactive* run records.
- **Active runs are never pruned:** a run whose durable `prompt_runs.status` is
  `queued`, `waiting` or `running`, or whose id is still in `scheduler.active`, is always
  kept regardless of age.
- All other runs (terminal prompt rows and synthetic run ids with no `prompt_runs` row)
  keep the 200 most recently observed records ordered by `lastAt` desc, then
  `createdAt` desc, then id; older records are deleted.
- Pruning runs inside `persist()` (called after every observation and on boot), so the
  bounded shape is what is written and rehydrated; restart cannot re-expand it.
- Evicting a run also deletes its `enforcement.watchdogEscalations[runId]` and
  `watchdogAcks[runId]` entries so those maps stay bounded too. `retryBudget`, provider
  circuits and `watchdogEvents` (existing 500 cap) are untouched.
- If the durable rows cannot be read/classified (missing table, query error), pruning does
  nothing: boundedness never overrides correctness.

**Tests (`v7-e3-fixes.test.js`):** three oldest `running` prompt rows are observed first,
then one oldest synthetic terminal run escalates (escalation map entry), then 320 terminal
observations. Assertions: all 3 active runs remain; retained run count ≤ 200 + 3 active;
the newest terminal `lastDecision` survives; the oldest terminal run and the escalated
run are evicted; its escalation entry is gone; `watchdogEvents` ≤ 500; persisted JSON is
< 2 MB and plateaus between 260 and 320 observations (≤ +40 KB, not ~2.6 KB × 60); after
closing and reopening the app on the same DB the bounded count and retained decisions are
identical and the state did not re-expand.

**Limits / retention policy:** evicted terminal run decisions are lost from
`watchdog.runs` (the last 500 events remain in `watchdogEvents` subject to their own cap,
so an old decision may have no event left either); replay/idempotency state for an evicted
run's seq is gone, and retrying an old evicted prompt starts fresh watchdog state. Run ids
with no `prompt_runs` row are treated as inactive for eviction. Provider circuit state and
the retry budget are not bounded by this change. No new UI was added; the existing
watchdog status/Controls views simply receive the bounded list.

---

## 5. Finding 4 — `scheduler.stop()` left its race timeout armed

**Before:** `stop({ timeoutMs })` raced `settle()` against `setTimeout(resolve(false), timeoutMs)`
with no retained handle. When work settled first, the losing timeout stayed referenced for
the rest of `timeoutMs` (w225: 1 residual `Timeout` ~1007 ms after stop).

**Fix (`scheduler.js`):** keep `timeoutTimer` and `clearTimeout` it in a `finally` after the
`Promise.race`, on both the settled and timeout-winning paths. Return shape
(`{ settled, active }`), abort sequence, `this.timer` clearing and timeout semantics are
unchanged.

**Test:** real `DurablePromptScheduler` with a stub db: an idle `stop({timeoutMs:500})`
returns `{settled:true,active:0}` and leaves the `process.getActiveResourcesInfo()` Timeout
count at its pre-call baseline immediately after return; a timeout-winning path with a
never-settling active entry returns `{settled:false,active:1}` after ~25 ms and also leaves
no residual Timeout 15 ms later. (The old implementation would have shown baseline+1
Timeout for the full timeout on the idle path.)

**Limit:** only the `Promise.race` timeout was fixed; `whenIdle()`'s polling timer and
other scheduler timers are unchanged.

---

## 6. Stress-exercise test update / evidence stance

`apps/local-runtime/test/v7-stress-exercise.test.js` (opt-in `SHALL_V7_STRESS_E2=1`) was
updated to assert the fixed behaviour:

- first + second `limit=500` message pages are disjoint and cursor vs offset return the
  same second page;
- the capped-page SQLITE_FULL POST is `503/507` with `code:'storage/full'` and the
  conversation count is unchanged;
- stop-race note and watchdog note reflect the new retained-timer / capped-runs behaviour.

Run used for verification (targeted, not committed evidence):
`SHALL_V7_STRESS_E2=1 SHALL_V7_STRESS_E2_EVIDENCE=/tmp/w226-stress.json node --expose-gc --test --test-reporter=spec apps/local-runtime/test/v7-stress-exercise.test.js`
→ **1 pass, 0 fail** (4.77 s). The temp result recorded `apiCreateUnderPressureStatus: 507`,
`conversationsBefore/AfterFailedCreate: 0/0`, `residualTimeoutCountRightAfterStop: 0`,
`clearedAfterMs: 0`, and the same fixture counts (1,000 queued / 10,000 history / 61
conversations).

**The committed `reports/evidence/v7-stress-exercise-2026-12-22.json` was intentionally left
unchanged** — it is the w225 pre-fix snapshot and must not be read as post-fix evidence.
The w225 workstream doc still contains the original findings/observations; this file
records the fixes. Re-running the opt-in test writes a fresh evidence JSON at the default
path if the Lead wants to refresh it.

---

## 7. Verification

```bash
# new regression file — 4 pass, 0 fail (~1.5 s)
node --test --test-reporter=spec apps/local-runtime/test/v7-e3-fixes.test.js

# targeted scheduler / queue / goal / v7 suites — all pass (dot reporter, exit 0)
node --test --test-reporter=dot \
  packages/shall-execute/test/scheduler-v3.test.js \
  packages/shall-execute/test/scheduler-resource-aware.test.js \
  packages/shall-execute/test/recovery-concurrency.test.js \
  apps/local-runtime/test/v65-queue-recovery.test.js \
  apps/local-runtime/test/v65-concurrency-fixes.test.js \
  apps/local-runtime/test/v65-goals-lifecycle.test.js \
  apps/local-runtime/test/v7-runtime-enforcement.test.js \
  apps/local-runtime/test/v7-orchestration-wiring.test.js

# full local-runtime suite
node --test --test-reporter=spec apps/local-runtime/test/*.test.js
# tests 1131 · pass 1097 · fail 0 · cancelled 0 · skipped 34 · ~55.8 s

# full workspace suite (root)
npm test
# exit 0 — 26 workspace test blocks; tests 2331 · pass 2295 · fail 0 · skipped 36
```

> **Side effect:** the full suite modifies the unrelated
> `reports/evidence/v64-app-bundle-updater-2026-12-22.json` through an existing updater
> test. It was restored with `git checkout --` before this commit and is **not** in the
> change (same note as w225).

Additional targeted runs (all exit 0): `v7-runtime-wiring`, `v3-product-api`,
`v65-queue-recovery`, `v65-concurrency-fixes`, `v65-goals-lifecycle`,
`v7-runtime-enforcement`, `v7-orchestration-wiring`, `scheduler-v3`,
`scheduler-resource-aware`, `recovery-concurrency`.

## 8. Limits / remaining

- No V7 E3 target is claimed; this only fixes four w225 findings. E3-01/02
  (baseline vs candidate, UI/CPU/battery/streaming), E3-04 (14-day qualification, 0 days)
  and the external prerequisites remain pending as in the w225 doc.
- Committed w225 evidence JSON is the pre-fix snapshot (see §6); no new evidence JSON was
  added.
- Pagination is a stateless per-page read, the write transaction is not load-measured, and
  the watchdog retention cap intentionally discards very old terminal run decisions —
  see the limits under each section.
