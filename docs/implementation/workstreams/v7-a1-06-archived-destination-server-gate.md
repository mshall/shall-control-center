# V7-A1-06 / SW-595 — archived destination server-side gate (W591-G1 closure)

> **Status:** `FIXED` · `VERIFIED_TEST` (new targeted keychain-free tests 3/3 pass; targeted existing keychain-free regressions 96 pass / 1 opt-in skip; secret scan 2,199 tracked text files / 0 findings after staging the new files) · **0 app.js/v3-client edits** · **no full `npm test`** · **no Keychain / SecureStore / credentials tests**.

**Task:** `SW-595/V7-A1-06/P0 — archived gate` · **Worker:** `w595-archived-gate` (reports to Lead / Integrator)
**Branch:** `swarm/v7-a1-06-archived-destination-server-gate` · **Base:** `84d5079f`
**Worktree:** `.worktrees/worker-595-archived-gate`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

> **Headline:** W591-G1 is closed at the server boundary. Direct `POST /api/v1/prompts`, `send-now`, `retry`, the durable scheduler claim path, and the schedule executor now refuse/defer archived destinations. A real temp `createApp` HTTP suite proves archived project, ancestor folder, workspace (workspace lifecycle), and conversation destinations fail closed with zero `prompt_runs`/queue changes; unarchived and other-workspace work still runs; restore alone resumes nothing.

---

## 1. Fixes

| File | Change |
|---|---|
| `packages/shall-product/src/promptDestinationArchive.js` (**new**) | One shared DB reader `promptDestinationArchiveState(db, { projectId, conversationId, actorId })`. Reads all archive stores: canonical `projects.status` (`archived`/`deleted`/`revoked`), canonical `conversations.archived`, workspace lifecycle `workspace_lifecycle_v1.archived[workspaceId]`, and the initiating user's `workspace_tree_v1.owners[actor].scopes[workspace].archive` markers for the project/conversation and their overlay ancestor folders. Returns `{ archived, code:'queue/destination-archived', reason:'project'|'folder'|'conversation'|'workspace', key, destination }`. Also exports `promptInitiatingUserId(contextJson)` for the per-run actor. |
| `apps/local-runtime/src/promptQueueOperations.js` | `POST /api/v1/prompts` calls the gate immediately after required-field validation and **before idempotency replay / validation writes / admission bookkeeping** → 409 `{ error, code:'queue/destination-archived', archived:true, reason, destination }`, zero rows. `send-now` and `retry` run the same gate on the existing row (after status/tombstone checks, before any row mutation) and return the same 409 archived code without touching `prompt_runs`, leases, metadata, or command ledger. |
| `packages/shall-execute/src/scheduler.js` | Claim SQL additionally filters canonical archived project status (`p.status NOT IN ('archived','deleted','revoked')`) and `conversations.archived = 1`. The ordered candidate list is filtered through the shared reader, so workspace-lifecycle archives and owner-scoped archived ancestor folders are skipped too. Archived rows stay `queued` (no state/lease/attempt change); a lower eligible row in the same ordering is still claimed. |
| `apps/local-runtime/src/scheduleExecutor.js` | `#consumeQueued` checks the shared archive reader **before `beginRun` / `materializePrompt`** and returns without claim/materialization when archived. The schedule run and occurrence stay queued; no `prompt_runs` row appears and no worker runs. `tick()` summary gains `archivedDeferred`. |
| `apps/local-runtime/test/v7-a1-06-archived-destination-server-gate.test.js` (**new**) | 3 real temp `createApp` HTTP tests (temp SQLite file + temp dataDir) with a deterministic fake scheduler worker. See §2. |
| `reports/evidence/v7-a1-06-archived-destination-server-gate-2026-12-23.json` (**new**) | Machine-readable result, files, commands, counts, limits. |

**Not touched:** `app.js`, `v3-client.js`, `v3-shell.js`, `v3-style.css`, `workspaceTreeStore.js`, `workspaceTree.js`, any read/admin route, any existing test, any migration/schema, help content, manifests, lockfiles. No merge/rebase/push. No new dependency.

### Archive semantics preserved

- **New work blocked:** direct prompt creation to any archived destination is 409, including `mode:'ask'` and `mode:'execute'`, and including an idempotent `commandId` replay (the gate runs before replay).
- **Queued existing work does not silently run:** rows created before archive remain `queued`; scheduler ticks claim none of them (0 worker calls) while archived. Schedule executor ticks count them in `archivedDeferred`, claim 0 and create 0 prompts.
- **Running work keeps running:** archive `activeWork:{decision:'keep'}` behavior is unchanged; this slice does not stop/cancel running prompts.
- **Restore is not a resume button:** the real RESTORE response keeps `reactivated:false`, `resumedSchedules:0`, `resumedRuns:0`, `selectionChanged:false`. No scheduler/executor tick is triggered by restore; the tests wait and observe 0 worker calls / 0 new prompts after restore. The archive marker is cleared only, so on a subsequent explicit (or normal polling) tick the now-active destination's already-queued work is eligible again. No row is auto-marked running by restore.
- **False positives avoided:** an eligible project in the same workspace stays claimable while another project/folder/conversation is archived; a project in another active workspace stays creatable while a different workspace is archived. Read (`GET /api/v1/prompts?projectId=…`) and admin routes are unchanged.

---

## 2. New real-`createApp` HTTP tests (3/3 pass)

`node --test apps/local-runtime/test/v7-a1-06-archived-destination-server-gate.test.js`

| Test | Observed evidence |
|---|---|
| Direct create gate | Archived canonical project (ask + execute) → 409 `queue/destination-archived`, `reason:'project'`, `prompt_runs` count unchanged; archived ancestor folder (project status still `active`) → 409 `reason:'folder'`, zero change; archived workspace via `POST /api/v1/workspaces/:id/archive` (project status still `active`) → 409 `reason:'workspace'`; archived canonical conversation → 409 `reason:'conversation'` while same project with a fresh conversation is 201. Idempotent replay after archive → 409 and zero change. Restore lifts the gate (201). `GET /api/v1/prompts?projectId=archived` stays 200. Another active workspace's project → 201. |
| send-now / retry + scheduler tick | Queued rows for archived project, ancestor folder, conversation, and workspace; failed row for archived project. `scheduler.start(); scheduler.tick()` claims only the active project's prompt (1 worker call), completes it, then 30 ms later still no archived row claimed; all four archived rows stay `queued` with no lease. `send-now` on each archived category → 409 `queue/destination-archived`, status/lease unchanged, 0 worker calls. `retry` on archived project → 409 archived code, row stays `failed`, attempts 0. Restore project → flags as above; 50 ms later worker calls unchanged and queued row still `queued`. A later explicit `scheduler.tick()` claims only the restored project's prompt; still-archived folder/conversation/workspace rows remain unclaimed. |
| ScheduleExecutor | Active schedule created over HTTP/service, project archived via tree, `schedules.tick()` at due time queues 1 run (no prompt). `scheduleExecutor.tick()` → `archivedDeferred:1`, `claimed:0`, `promptCreated:0`, 0 `prompt_runs`, schedule run/occurrence stay `queued`; scheduler tick → 0 worker calls. Restore → flags above; 40 ms later still 0 prompts and 0 worker calls. Explicit `scheduleExecutor.tick()` → `claimed:1`, `promptCreated:1`; explicit `scheduler.tick()` executes that restored prompt exactly once (1 worker call). |

---

## 3. Verification commands actually run (all from the worktree)

```
# new gate tests — 3 pass, 0 fail
node --test apps/local-runtime/test/v7-a1-06-archived-destination-server-gate.test.js

# existing scheduler package tests — 24 pass, 0 fail
node --test packages/shall-execute/test/scheduler-v3.test.js \
  packages/shall-execute/test/recovery-concurrency.test.js \
  packages/shall-execute/test/scheduler-resource-aware.test.js

# existing schedule executor + prompt queue tests — 32 pass, 0 fail
node --test apps/local-runtime/test/v7-schedule-executor.test.js \
  apps/local-runtime/test/v62-prompt-queue.test.js \
  apps/local-runtime/test/v7-p002-queue-goals-characterization.test.js \
  apps/local-runtime/test/v7-p002-queue-goals-extraction.test.js

# existing workspace-tree + schedule regressions — 37 pass, 1 opt-in skip (live Chromium), 0 fail
node --test apps/local-runtime/test/v7-a1-06-workspace-tree-runtime-ui-validation.test.js \
  apps/local-runtime/test/v7-a1-06-workspace-tree-wiring.test.js \
  apps/local-runtime/test/v7-schedules-defect-fixes.test.js \
  apps/local-runtime/test/v7-schedules-executor-independent.test.js

# whitespace
git diff --check
# secret scan (after staging new files so the scan includes them)
node scripts/secret-scan.mjs
```

**Totals:** new 3/3 + existing targeted 93/93 pass + 1 opt-in Chromium skip = **96 pass, 1 skip, 0 fail** across the files above. `git diff --check` clean; secret scan PASS — 2,199 tracked text files (including staged new files), 0 findings.

> **Worktree test-resolution note:** `createApp` imports `@shall/shall-execute` / `@shall/shall-product` through workspace package links. In this worktree (which has no own `node_modules`) Node resolved those to the main checkout's packages, so the scheduler edit was initially not exercised. For the validation run only, two untracked gitignored links were created: `node_modules/@shall/shall-execute -> <worktree>/packages/shall-execute` and `node_modules/@shall/shall-product -> <worktree>/packages/shall-product`. They are not committed. After the branch is merged into the main checkout, the existing `node_modules/@shall/* -> ../../packages/*` links resolve to the merged source. Re-run the new test there (or recreate those links) when validating the integrated result.

---

## 4. Honest limits / out of scope

- **No full `npm test`** and **no Keychain / SecureStore / credentials tests** (explicit stop rule). Only the targeted keychain-free files above were run; live Chromium was not run for this slice (W591 already verified the `/v3` composer guard in real Chromium; this slice is the server boundary behind it).
- **Running work is not stopped/paused** while archived. The existing archive `keep` decision explicitly preserves in-flight work; this gate blocks new admission and unclaimed queued/scheduled dispatch only.
- **Queued work is deferred, not cancelled.** While archived, rows/schedule runs stay queued and are skipped. Restore only clears the archive marker; a subsequent normal tick can claim queued work again (the restore request itself triggers no tick and changes no run/schedule state).
- **Overlay folder archive checks are per initiating user** (the tree overlay is owner-scoped). Canonical project, canonical conversation and workspace lifecycle archives are global. Legacy/manual `prompt_runs` rows whose `context_json` has no `initiatingUserId` still get all canonical/global checks but not another user's overlay folder marker.
- **Schedule runs are not cancelled** when archived; they remain queued with the existing occurrence/attempt state. `archivedDeferred` is additive in the executor tick summary only.
- **No UI changes / no `app.js` or `v3-client.js` edits.** The v3 composer guard and any UI presentation remain w592's scope.
- No production/packaged/live-qualification claim; no merge or push.

---

## 5. Files in the branch diff

| File | Status |
|---|---|
| `packages/shall-product/src/promptDestinationArchive.js` | new |
| `packages/shall-execute/src/scheduler.js` | modified (claim filter + candidate loop) |
| `apps/local-runtime/src/promptQueueOperations.js` | modified (create/send-now/retry 409 archived gate) |
| `apps/local-runtime/src/scheduleExecutor.js` | modified (pre-claim archived defer + summary field) |
| `apps/local-runtime/test/v7-a1-06-archived-destination-server-gate.test.js` | new |
| `docs/implementation/workstreams/v7-a1-06-archived-destination-server-gate.md` | new |
| `reports/evidence/v7-a1-06-archived-destination-server-gate-2026-12-23.json` | new |

---

## 6. Resumable log

Branch `swarm/v7-a1-06-archived-destination-server-gate`, base `84d5079f`. Commit SHA = `git log -1 --format=%H` on this branch.
Next command after integration/merge:
```
node --test apps/local-runtime/test/v7-a1-06-archived-destination-server-gate.test.js
```
