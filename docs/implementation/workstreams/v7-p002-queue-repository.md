# V7.1 P0-02 — Prompt queue repository / presenter / thin routes (worker-291)

**Status:** **second incremental extraction complete for the prompt queue boundary** — all prompt-queue SQL now lives in `promptQueueRepository.js` and all HTTP response shaping in `promptQueuePresenter.js`; `promptQueueUseCases.js` contains **0 SQL and 0 HTTP**; `promptQueueRoutes.js` is **thin transport with 0 SQL** and delegates every one of the 21 prompt registrations to a use-case operation. Characterization is **unchanged and green** (423 assertions); API/status/error behavior and auth-mode Goal restore 403 preserved. No schema/migration/client/package change.
**Branch:** `swarm/v8-p002-queue-repository`
**Base:** `9bdfd081828d58030bc40326bddb2f5360812ce0`
**Timeline:** tree-5b69afa374319480 · task v81-p002-extract
**Governing sources:** V7.1 reassessment §6 P0-1 exit gate (c) (static test: 0 `c.req`/`Hono`/`fetch`/SQL in use-case modules) and §4.1; `v7-p002-queue-goals-characterization.md`; `v7-p002-queue-goals-extraction.md` §7 (the remaining P0-1 work this slice closes); Agent Studio G0 / V9–V10 §0 feature freeze (continue current critical P0-02 only).
**Scope:** `apps/local-runtime/src/promptQueueUseCases.js`, `promptQueueRoutes.js`, new `promptQueueRepository.js`, new `promptQueuePresenter.js`, new `promptQueueOperations.js`, minimal `app.js` wiring, updated `test/v7-p002-queue-goals-extraction.test.js`, this document. `goalUseCases.js` / `goalRoutes.js` were already SQL/HTTP-free and are **unchanged**. No schema/migration/v3-client/packages.

## 1. What moved (final line counts)

| File | Lines | Before | Role |
|---|---:|---:|---|
| `apps/local-runtime/src/app.js` (modified) | **16,455** | 16,443 | Composition root only: imports the 3 new adapters; builds `createPromptQueueRepository({ db })`; passes `repository` into `createPromptQueueUseCases`; creates the presenter (with lazy `productError` / `authzErrorResponse` getters because both are defined later in `createApp`); creates `createPromptQueueOperations({...})` at the prompt-route block and calls `registerPromptQueueRoutes(app, { promptQueueOperations, presenter, scopedProject, explicitProject, ownerIdForRequest, bootstrap })`. Goal and schedule error mapping now call `promptQueuePresenter.queueErrorResponse` (same function as before). |
| `apps/local-runtime/src/promptQueueUseCases.js` (modified) | **677** | 735 | Queue guard/command helpers only (blockers, holds, ledger, groom/claim, positions, Goal attach/detach ports). `env.repository` injected. **0 SQL, 0 HTTP**: no `db.prepare`/`db.exec`, no Hono import, no `c.req`/`c.json`, no `fetch`, no route registration. `queueErrorResponse`/`queueReplayResponse` exports removed (presenter owns them now). |
| `apps/local-runtime/src/promptQueueRoutes.js` (modified) | **190** | 1,069 | All **21 prompt** registrations, exactly once. Thin transport only: parse JSON/path/query/header, resolve auth/scope (`scopedProject`, `explicitProject`, `ownerIdForRequest`), validate transport shape (incl. `queueCommandIdOf` header parse), call one `operations.*` function, respond through the presenter. **0 SQL**, no transaction/state-transition/policy logic, no queue helper calls. |
| `apps/local-runtime/src/promptQueueRepository.js` (new) | **253** | — | The **only** prompt-queue SQL: reads (`promptById`, list/counts, attachments, goal attachments, model/permission/dependency rows, command ledger), writes/transitions (insert prompt/fork, hold/release/groom/restore, tombstone/undo, queue edit, command ledger + prune), transactions (`immediateTransaction`, `joinableTransaction`). Statement text, WHERE clauses, literal seeds and parameter order are copied verbatim from the P0-01 modules. No HTTP. |
| `apps/local-runtime/src/promptQueuePresenter.js` (new) | **44** | — | Explicit HTTP response adapter: `queueErrorResponse` (QueueError / GoalError / authz error / productError fallback), `queueReplayResponse`, `presentQueueResult` (`{status, body}` / `{replay}`), `queueErrorResponseOrRethrow`. No SQL, no domain logic. |
| `apps/local-runtime/src/promptQueueOperations.js` (new) | **951** | — | Use-case/application layer for the 20 prompt operations that the 21 route registrations call: the old route handler bodies moved here, SQL → repository and `c.json` → `{ status, body }`. Covers create-prompt (policy admission, tool selection, execution context, atomic create transaction, Goal attach, manual approval, requirements/steps), list/get projections, cancel/edit/revisions/backlog/priority/release/pause/retry, queue edit/delete/restore, send-now (claim/next/parallel/replace), progress/criteria/events/requirements/traceability. **0 SQL, 0 HTTP**; returns `{ status, body }` or `{ replay }`, throws domain errors for the presenter. |
| `apps/local-runtime/src/goalUseCases.js` | 212 | 212 | unchanged (already SQL/HTTP-free). |
| `apps/local-runtime/src/goalRoutes.js` | 143 | 143 | unchanged (22 Goal registrations unchanged). |
| `apps/local-runtime/test/v7-p002-queue-goals-extraction.test.js` | **312** | 195 | Boundary tests updated/expanded to the new adapter split (see §3). |
| `apps/local-runtime/test/v7-p002-queue-goals-characterization.test.js` | 1,296 | 1,296 | **UNCHANGED** (`git diff` empty), 5 tests / 423 assertions. |

**`app.js` delta this slice: +12 net lines** (`16443 → 16455`; `31 insertions / 19 deletions`) — wiring only, no handler logic added. It remains under the P0-1 **< 16,500** threshold (45-line margin). `promptQueueRoutes.js` shrank by **−879 net lines** (`1069 → 190`). Largest new module is `promptQueueOperations.js` at **951 lines (< 1,200)**; all modules stay under the 1,200-line guardrail.

### 1.1 Route manifest — exactly 21 prompt + 22 Goal, once each

The route manifest is unchanged: the extraction test still asserts set equality with the characterization lists, **0** prompt/Goal literal registrations in `app.js`, and **43** unique registrations across `promptQueueRoutes.js` + `goalRoutes.js` (21 prompt + 22 Goal). The `DELETE /api/v1/prompts/:id/queue` and `POST /api/v1/prompts/:id/queue/delete` paths share one `queueDeleteHandler`, exactly as before.

The routes now call exactly these 20 operations (one per route, the delete alias reuses its handler):
`createPrompt, listPrompts, getPrompt, cancelPrompt, editPrompt, listPromptRevisions, movePromptToBacklog, setPromptPriority, releasePrompt, pausePrompt, retryPrompt, editQueuePrompt, deleteQueuePrompt, restoreQueuePrompt, sendNowPrompt, promptProgress, addPromptCriteria, promptEvents, addPromptRequirements, promptTraceability`.

### 1.2 Boundary guarantees now pinned by the extraction test

* No `db.prepare` / `db.exec` / `.prepare(` in `promptQueueUseCases.js`, `promptQueueRoutes.js`, `promptQueueOperations.js`, `promptQueuePresenter.js`, `goalUseCases.js`, `goalRoutes.js`; the repository is the only SQL-containing queue module and is itself HTTP-free.
* No `Hono` import / `new Hono` / `c.req` / `c.json` / `c.get(` / `fetch(` / route registration in `promptQueueUseCases.js`, `promptQueueOperations.js`, `promptQueueRepository.js`, `goalUseCases.js`.
* `promptQueueUseCases.js` no longer exports `queueErrorResponse` or `queueReplayResponse`; both are defined once in `promptQueuePresenter.js` (together with `presentQueueResult`, `queueErrorResponseOrRethrow`).
* All new modules still import **no local runtime module** (only `node:crypto` in use cases/operations); `app.js` is the composition root that imports every adapter — no cycle.
* The routes contain none of the moved domain helpers (`promptMeta(`, `queueCommandFingerprint`, `queueCommandReplay`, `queueCommandWrite`, `queueFail(`, `promptHoldBlockers(`, `promptDispatchBlockers(`, `queueCounts(`, `queueTombstonePresent(`, `promptQueuePositions(`, `immediateTransaction(`, `createAndClaimParallelFork(`, `attemptImmediateClaim(`, `scheduler.cancel(`).
* Explicit contracts pinned in the test: the use-case ports, the 20-operations surface, and presenter error/replay mapping (QueueError envelope, GoalError envelope, productError fallback, replay `idempotent:true`).

## 2. Behavior parity (unchanged)

No HTTP shape, status, error code/envelope, persisted key/table, transaction boundary, idempotency ledger or side effect was intentionally changed.

* Route bodies were moved into `promptQueueOperations.js` with the same ordering of validation checks and the same response messages. Only `c.req.*` → plain arguments, `c.json(body, status)` → `{ status, body }`, `db.prepare(...)` → repository method calls changed.
* Error mapping is now the presenter's exact copy of the old `queueErrorResponse` (QueueError extra spread/status; GoalError `code ?? 'goals/error'` + `details ?? {}` + integer status else 400; fallback `productError`).
* Create-prompt `principalAuthz.assertExecutionTarget` failures are marked `queueAuthzHandled` by the operation and mapped by the presenter through the existing `authzErrorResponse` (same `authz/...` body + `cache-control: no-store`). Other unexpected create errors still propagate (create route had rethrown non-queue/Goal errors); routes that historically had no `try/catch` use `routeRaw` (propagate); routes that historically mapped via `productError`/`queueErrorResponse` use the same presenter mapping.
* Create-prompt still uses ONE atomic transaction (`joinableTransaction` = old `isTransaction ? work() : BEGIN IMMEDIATE`), `scheduler.kick()` still only after a successful commit, UNIQUE commandId race recovery and storage-full 507 handling are preserved.
* `queueCommandWrite` still does the best-effort `v65q:` ledger pruning; its SQL moved to the repository.
* The SQL is verbatim: `queueCounts` visibility rule, `listPromptRuns` authz-eligible id filter in SQL before COUNT/LIMIT/OFFSET, `goal_attachments` ordering, hold/release version bumps and `WHERE status/lease_owner` guards, tombstone `expiresAt` single-clock derivation, command ledger upsert/prune, etc. `QUEUE_GROOM_TS` remains exported by the use cases; the repository grooms to the same literal sentinel.
* **Auth-mode Goal restore 403 is preserved:** the central auth gate is untouched and still returns `authz/resource-archived` before the Goal handler in auth mode; the characterization suite's recorded discrepancy was not changed. No owner decision was taken.
* Schema unchanged: **67 migrations**, head `0067_v66_schedules` (asserted by the characterization suite). No migration, table, flag or client change.

## 3. Verification (run 2026-12-23, branch worktree)

From `apps/local-runtime`:
```bash
node --test test/v7-p002-queue-goals-characterization.test.js
# 5 tests / 5 pass / 0 fail — UNCHANGED file, 423 assertions (grep -c 'assert.' = 423)
node --test test/v7-p002-queue-goals-extraction.test.js
# 6 tests / 6 pass / 0 fail (was 5 tests; new P0-02 boundary test added)
node --test test/v62-prompt-queue.test.js test/v65-goals-lifecycle.test.js \
  test/v65-goals-queue-api.test.js test/v65-goals-lifecycle-e2e.test.js \
  test/v65-queue-recovery.test.js test/v65-queue-goals-ui.test.js \
  test/v65-concurrency-stress.test.js test/v65-concurrency-fixes.test.js \
  test/v64-restart-recovery.test.js
# 61 tests / 59 pass / 2 skipped (opt-in browser E2E) / 0 fail
npm test --workspace @shall/local-runtime
# 1,353 tests / 1,308 pass / 45 skipped / 0 fail, exit 0
```
From worktree root:
```bash
npm test
# 26 workspaces; 2,790 tests / 2,743 pass / 47 skipped / 0 fail, exit 0
npm run secret-scan
# secret scan passed: 1425 tracked text files, 0 findings (current tree only)
```

### 3.1 Full workspace suite

**26 workspaces, 2,790 tests — 2,743 pass, 47 skipped, 0 fail, exit 0.** local-runtime: 1,353 tests — 1,308 pass, 45 skipped, 0 fail. One generated evidence side effect (`reports/evidence/v64-app-bundle-updater-2026-12-22.json`) was restored from HEAD after the run and is not part of this commit (same pre-existing test side effect the P0-01 slice recorded). Baseline difference vs the prior handoff: +1 extraction test (5 → 6) plus the G0 contract tests already on the base.

## 4. Files changed (single feature commit)

```
M  apps/local-runtime/src/app.js
M  apps/local-runtime/src/promptQueueRoutes.js
M  apps/local-runtime/src/promptQueueUseCases.js
A  apps/local-runtime/src/promptQueueRepository.js
A  apps/local-runtime/src/promptQueuePresenter.js
A  apps/local-runtime/src/promptQueueOperations.js
M  apps/local-runtime/test/v7-p002-queue-goals-extraction.test.js
A  docs/implementation/workstreams/v7-p002-queue-repository.md
```

Characterization file untouched (`git diff` empty). No `goalUseCases.js`, `goalRoutes.js`, schema/migration, `v3-client.js`, package, or unrelated route edits. **Commit:** single commit on `swarm/v8-p002-queue-repository` on base `9bdfd08`; rollback is `git revert <sha>` of this commit (no schema/data/flag involved).

## 5. Evidence table

| Fact | Value |
|---|---|
| Branch / base | `swarm/v8-p002-queue-repository` @ `9bdfd08` |
| app.js before → after | 16,443 → **16,455** lines (+12 net; +31/−19) |
| promptQueueUseCases.js | 735 → **677**; **0 SQL / 0 HTTP** |
| promptQueueRoutes.js | 1,069 → **190**; **0 SQL**; 21 registrations, thin transport |
| promptQueueRepository.js | **253** new — only prompt-queue SQL |
| promptQueuePresenter.js | **44** new — HTTP error/replay/result mapping |
| promptQueueOperations.js | **951** new — 20 use-case operations, SQL/HTTP-free |
| goalUseCases / goalRoutes | 212 / 143 unchanged |
| Route manifest | **21 prompt + 22 Goal** exactly once; 0 in app.js |
| Max new module | 951 (`promptQueueOperations.js`) < 1,200 |
| Characterization | 5 tests / 5 pass / 0 fail, **file unchanged**, 423 assertions |
| Extraction boundary test | 6 tests / 6 pass / 0 fail |
| Related queue/Goal/restart/concurrency suites | 61 tests / 59 pass / 2 skipped / 0 fail |
| local-runtime full | 1,353 tests / 1,308 pass / 45 skipped / 0 fail, exit 0 |
| Full workspace suite | 26 workspaces / 2,790 tests / 2,743 pass / 47 skipped / 0 fail, exit 0 |
| Secret scan | passed — 1425 tracked text files, 0 findings (current tree only) |
| Schema | unchanged: 67 migrations, head `0067_v66_schedules` |
| Auth-mode Goal restore | unchanged 403 `authz/resource-archived` under auth; no-auth suite still 200 paused |

## 6. Honest limits / remaining gaps

1. **Prompt-queue boundary is now fully split**: `promptQueueUseCases.js` has **0 SQL and 0 HTTP**; `promptQueueRoutes.js` has **0 SQL** and no domain transitions; `promptQueueOperations.js` is SQL/HTTP-free; SQL exists only in `promptQueueRepository.js`, HTTP response shaping only in `promptQueuePresenter.js`. Goal use cases were already clean and are unchanged.
2. **`db` handle still forwarded to injected execution-context helpers.** `promptQueueUseCases.js` and `promptQueueOperations.js` receive `repository.db` / `db` only to call the pre-existing injected `createExecutionContext(db, …)` and `persistExecutionContext(db, …)` helpers. They contain no SQL and never call `db.prepare`/`db.exec`; wrapping those two helpers behind an adapter is a later slice. The repository exposes `.db` for this compatibility reason.
3. **Product services still own their own SQL.** Prompt creation calls injected services that write their own tables (`conversations.ensure/markMessage`, `permissions.createProposal`, `goals.attach`, `traceability.addRequirements`) inside the same transaction; only the prompt-queue boundary's own statements moved to `promptQueueRepository.js`. Likewise `scheduler.cancel/tick` and `promptRevisions.edit` remain service calls, not repository SQL.
4. **`app.js` is 16,455 lines — +12 vs the P0-01 slice**, still below the 16,500 exit threshold (45-line margin) but no further monolith reduction was achieved here; this slice moved SQL/HTTP boundaries and handler logic between modules, not lines out of app.js. Its remaining queue worker (`goalAwarePromptWorker`), scheduler, auth gate and other route families are out of scope. The prior handoff's `<16,500` threshold is still met; future slices should avoid adding routes to `app.js`.
5. **Validation is now in `promptQueueOperations.js`** (request-shaped validation was part of the moved handler bodies), while `promptQueueRoutes.js` keeps only transport parsing, `scopedProject`/`explicitProject` scope checks, `queueCommandIdOf` header validation and response signaling. Both modules are HTTP-context-free; only the routes module touches Hono `c`.
6. **No Goal file changes.** `goalUseCases.js` (212) / `goalRoutes.js` (143) are unchanged because they were already SQL/HTTP-free; 22 Goal routes remain exactly once and auth-mode restore 403 is untouched. Goal composition helpers (`getProject`/`getWorkspace` lookups) remain injected from app.js as before.
7. **No schema/migration/v3-client/packages** change; no feature/flag expansion (V9–V10 §0 freeze respected). `promptQueueOperations.js` at 951 lines is the largest new module and should be split before adding more prompt operations.
8. **No behavior fix for the recorded auth-mode Goal restore discrepancy** (`authz/resource-archived` 403 under auth); preserved deliberately.

## 7. Verification notes for integrator

* Reproduce boundaries quickly:
  ```bash
  cd apps/local-runtime/src
  grep -nE '\bdb\.(prepare|exec)\s*\(|\.prepare\s*\(' promptQueueUseCases.js promptQueueRoutes.js promptQueueOperations.js promptQueuePresenter.js goalUseCases.js goalRoutes.js   # expect no output
  grep -nE "from\s+['\"]hono['\"]|new Hono|c\.json|c\.req|c\.get\(|\.req\.|\bfetch\s*\(|app\.(get|post|patch|delete)\(" promptQueueUseCases.js promptQueueOperations.js promptQueueRepository.js   # expect no output
  ```
* Route manifest can be re-derived from the three files with the regex in the extraction test (literal `app.METHOD('/api/v1/prompts…|/api/v1/goals…')`).
* If the full suite touches generated evidence files (it rewrites `reports/evidence/v64-app-bundle-updater-2026-12-22.json`), restore only those unrelated test side effects before committing; they are not part of this change.
* Re-run the two new/characterization suites plus the queue/Goal/restart/concurrency suites above; run full suite and secret scan before integration.
