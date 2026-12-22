# V6.5 concurrency stress — real auth-gated runtime, temp-file SQLite, loopback IdP, real scheduler

**Status:** BUILT + VERIFIED_TEST (16/16 node tests green; full local suite green; root `npm test` green).
**Branch:** `swarm/v65-concurrency-stress` · **Base:** `aedab6bfb05c0f4862ec6af088168e45c95f4678` · **Worktree:** `.worktrees/worker-159-concurrency-stress`
**As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0, macOS 27.0.1 arm64
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-concurrency-stress`
**Commit:** HEAD of this branch (the commit containing this handoff; SHA reported in the worker completion message)

**Scope files (only these were touched):**

| File | Change |
|---|---|
| `apps/local-runtime/test/v65-concurrency-stress.test.js` | NEW — 16 tests, the Promise.all concurrency race matrix |
| `reports/evidence/v65-concurrency-stress-2026-12-22.json` | NEW — machine-readable evidence (matrix, counts, commands, limits, observations) |
| `docs/implementation/workstreams/v65-concurrency-stress.md` | This handoff |

No product code, migration, `v3-client`, packaging, other tests, or other docs were edited. Nothing was merged, pushed, or rebased. `node_modules` was installed **locally only** in the git-ignored worktree (`npm ci --ignore-scripts --no-audit --no-fund`, 65 packages).

---

## 1. Executive summary

- New file `apps/local-runtime/test/v65-concurrency-stress.test.js` exercises the Goals/queue, share, outbox and emergency HTTP surfaces with **Promise.all concurrent API requests against a real auth-gated `createApp`**.
- Runtime seams are real: **temp-file SQLite** (all migrations through `0065_v64_ownership_columns`), the **real Hono routes and auth gate**, a **loopback test IdP owner session** (`startLoopbackTestIdentityProvider` → real start/callback cookie flow via `AccountMigrationService` link + `signIn`), the **real `DurablePromptScheduler`** (concurrency 2, perProjectConcurrency 1, pollMs 60 000, leaseMs 30 000, monitorMs 10) and the real Goal-aware worker wrapper, Goal service, share service, outbox service and emergency service/DB triggers.
- The only fake is the **model worker body**: a deterministic Promise gate per run (resolves `completed` on release; resolves `cancelled` on the scheduler abort signal). No model, provider, tool, network or paid call is executed.
- **Verdict:** no lock/revision/lost-update/double-claim/duplicate-row/inflight-stuck/no-5xx/SQLITE_BUSY failures were found. Three informational/low observations are recorded in §6 (no product edit; two are already documented limits).
- Repeatable: **3 consecutive default runs 16/16**, plus one **`SHALL_V65_CONCURRENCY_ITERATIONS=15`** run 16/16.

---

## 2. How the test is wired (all real, no mocks except the worker body)

`withAuthRuntime()` (test helper):

1. `startLoopbackTestIdentityProvider({ clientId, redirectUri, clientSecret, users: [OWNER_USER, SECOND_USER], issuer: 'https://accounts.google.com' })` with `SHALL_TEST_ONLY_IDP=1` set only around the call.
2. Env for the runtime: `SHALL_GOOGLE_CLIENT_ID/SECRET/REDIRECT_URI`, `SHALL_AUTH_TEST_IDP=1`, `SHALL_AUTH_TEST_DATA=1` (the `withAuthEnv` helper saves/restores every touched env var).
3. `createApp({ dbPath: <temp>/stress.sqlite, dataDir: <temp>, autoStartScheduler: false, authTestIdp: provider, queueUndoWindowMs: 120000, scheduler: { concurrency: 2, perProjectConcurrency: 1, pollMs: 60000, leaseMs: 30000, heartbeatMs: 5000, monitorMs: 10, worker: control.worker }, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0 })`.
   - `assert.equal(migrations.at(-1), '0065_v64_ownership_columns')` at boot.
   - `dbPath` is a real file under `os.tmpdir()`; cleanup removes it in `finally`.
4. Owner link: `new AccountMigrationService(runtime.db, { verifyIdentity: <test double> })` → `issueOwnerProof` → `prepareLink` → `completeLink` for `OWNER_USER.sub`.
5. Real sign-in: `POST /api/v1/auth/google/start` → 200 `authorizationUrl` → `fetch(url, { redirect: 'manual' })` against the loopback IdP → 302 callback → `app.request('http://localhost' + callbackPath, { headers: { cookie: shall_auth_binding=… } })` → 302 with `shall_web_session` cookie. Tests use that cookie header for every request.
6. The makeClient helper records every response and **fails the test on any status ≥ 500 or any response text matching `SQLITE_BUSY` / `database is locked`**.
7. Cleanup: `scheduler.stop({ timeoutMs: 300 })`, `db.close()`, `temp.cleanup()`, `provider.close()` in `finally`; per-scenario `pauseScheduler`/`drainScheduler` clears timers and drains `scheduler.active` before the next iteration.
8. `requestDelayed()` (used only in the emergency race even iterations) sends a real in-flight POST whose JSON body is a ReadableStream that closes after a fixed delay, so the handler awaits the body while another request commits. No product change; RequestInit `duplex:'half'`.

Second account (shares only): a second legacy user/org/workspace/project is inserted via SQL, linked to the second loopback IdP user and signed in with `test_user=1`; `/auth/me` supplies its real session account id as the share grantee.

Iterations: `SHALL_V65_CONCURRENCY_ITERATIONS` (integer 1..40, default **6**) controls the main loops; larger scenario loops use `SMALL = min(ITERATIONS, 4)`. Request order inside each race is a **seeded shuffle** (FNV-1a seed per scenario, deterministic), so runs are reproducible while order varies across iterations. Batches are bounded to **2–6 in-process requests** (never more than 8).

---

## 3. Race matrix (16 tests)

Default iterations = 6, larger loops = 4.

| # | Test (file: `apps/local-runtime/test/v65-concurrency-stress.test.js`) | Concurrent batch | Expected outcomes / invariants asserted |
|---|---|---|---|
| 1 | **boot**: real auth-gated `createApp` on a temp SQLite file with a loopback IdP owner session | — | temp file exists; head migration 0065; 7 signed-out routes → **401** `auth/not-signed-in`; `/auth/me` `isInstanceOwner` and account = bootstrap owner; project+prompt created via real routes; scheduler has `tick`/`cancel`/`active`, `started=false` |
| 2 | **double-click send-now same commandId** | 4 identical POST `/prompts/:id/send-now` | all **200**: 1 original + 3 `idempotent:true`; **1 worker start**, 1 active entry; lease owner = `scheduler.ownerId`; a reuse with `onBusy:'next'` → **409** `queue/command-conflict`; then completes, lease cleared, counts/list consistent |
| 3 | **parallel send-now on an idle lane** | 4 distinct prompts / commandIds | **1×200 claimed** + **3×409 `queue/lane-busy`**; each loser has `project_lane_busy` with `runningPromptIds=[winner]`, `options=['next','parallel','replace']`; only winner worker; DB has one running row; losers untouched queued; counts/list consistent; no `sendNowGroom` residue |
| 4 | **busy-lane block + concurrent parallel forks** | 4 block requests; then 4 `onBusy:'parallel'` | block: **4×409 `queue/lane-busy`** naming A; parallel: **1×200 `parallel_fork`** + **3×409** `global_lane_busy`; exactly 1 fork row (`parent_prompt_id NULL`, deps `[]`, independent `executionId`, running lease); originals stay queued; counts consistent |
| 5 | **run-next markers on busy lane** | 4 next requests = 2 prompts × 2 commandIds | all **4×202 `run_next_pending`** waitingFor `[A]`; after releasing A exactly one of B/C runs at a time; the other claims when the lane frees; both complete; worker seq `[A, first, second]`; markers cleared; **max 1 running per project** |
| 6 | **concurrent `replace`** | 2 `onBusy:'replace'` (B, C) | **1×200 `replaced_and_claimed`** + **1×409 `queue/lane-busy`** with `cancel_acknowledged` + `project_lane_busy`; old A cancelled once (`cancel_requested=1`); winner running/lease, loser queued; counts consistent; no groom residue. See **OBS-1** on `cancel_reason` text |
| 7 | **concurrent edits, one `expectedRevision`** | 4 PATCH distinct texts; 4 same-commandId same-payload; 4 same-commandId different-payload | rev 1: **1×200** (v2) + **3×409 `queue/revision-conflict`** (`currentRevision:2`); exactly **1 `prompt_revisions`** snapshot (old text, v1); final text = winner only; same commandId same payload: all 200, 1 original; same commandId diff payload: 1×200 + 3×409 `queue/command-conflict`; no duplicate `(prompt_id,version)` |
| 8 | **delete vs edit** | 4 = 2 delete + 2 edit | **exactly 1×200**. Delete win → all losers **409 `queue/deleted`**, cancelled v2, tombstone, base text, 0 revisions. Edit win → all losers **409 `queue/revision-conflict`**, queued v2, winning text, 1 revision; no partial overwrite |
| 9 | **delete vs send-now** | 4 = 2 delete + 2 send-now | **exactly 1×200**. send-now win → losers **409 `queue/claimed`**, running/owner lease, 1 worker, then completes and lease cleared. Delete win → losers **409 `queue/deleted`**, cancelled v2 tombstone, base text, no worker start; XOR winner |
| 10 | **delete + restore Undo races** | 2 delete+restore; 4 distinct restores; 4 same-commandId restores; 4 expired restores | delete 200 always; restore = **200** only if delete committed first (queued v3, one restore step) else **409 `queue/not-tombstoned`** (tombstone v2 intact); 4 distinct restores → 1×200 + 3×409; same commandId → all 200 (1 original, version stays 3); expired window (runtime `queueUndoWindowMs:40`, sleep 120ms) → **4×410 `queue/undo-expired`**, tombstone unchanged v2 |
| 11 | **duplicate prompt create same commandId** | 6 identical; 6 mixed texts; 4 dup after sequential create | identical → **1×201 + 5×200 idempotent** same id; mixed → 1×201, same-text peers 200 idempotent, other text **409** (error text, no code — OBS-3); sequential duplicates all 200, no extra conversation; **16 commandIds → 16 rows**, no duplicate commandId group; winner text stored |
| 12 | **Goal pause vs send-now dispatch** | 4 = 2 pause + 2 send-now | all pauses 200, goal paused (revision stays 1); either **one send-now 200 claimed** (held total 0, `roundGuard.roundsUsed=1`, worker once, completes after pause, goal stays paused) or **both 409 `queue/blocked`** naming `goal_paused`/`goal_not_active`/`dispatch_frozen` (held total 1, prompt waiting v2 with `goalHold`, roundsUsed 0); tick while held cannot claim; repeat send-now stays blocked; one goal event paused |
| 13 | **Goal revise vs pause + parallel revise** | 4 = 2 revise + 2 pause; then 4 revise | exactly **1 revise 200** at revision 2, other **409 `goals/conflict`**; pauses 200; final paused + winning title; `goal_revisions` versions exactly `[1,2]`, no duplicates; one paused + one revised event; 4 parallel revise → 1×200 + 3×409 `goals/conflict` |
| 14 | **share duplicate create / revoke race** | 4 duplicate creates; 4 revokes; 4 = 2 create + 2 revoke | create: **1×201 + 3×409 `shares/already-exists`** naming winner; revokes: all **200**, same `revokedAt`, **one `share_revoked` audit**; create-vs-revoke: both revokes 200, ≤1 create 201, active rows iff create won; never two active grants; audit created once per share, revoked iff revoked; list matches DB |
| 15 | **outbox duplicate enqueue + concurrent flush** | 4 same payload; 6 mixed payload; 6 = 4 flush + duplicate enqueue + conflict enqueue | enqueue: **1×201 + 3×200 `duplicate:true`**; mixed: 1×201, same-text duplicate, other text **409 `outbox/command-id-conflict`**; flush: all 200, **sum processed = 16**, one flusher drained all, every command **acked**, attempts 1, **no lease_token/lease_expires_at**, **16 prompt rows = 16 commandIds**, one claim+ack event each, outbox list counts acked 16 |
| 16 | **emergency pause_workspace freeze vs send-now** | 4 = 1 stop + 3 same-commandId send-now; even iterations delay stop body 30 ms (claim-first), odd immediate bodies | claim-first: sends 200 (1 original + 2 replays), stop **201 `requested`** with pending target, scheduler abort-finalizes run **cancelled** (`emergency:pause_workspace`), reconcile confirms; freeze-first: stop **201 `confirmed`**, all sends **409 `queue/claim-not-acquired`** (`claim_not_acquired` — OBS-2), prompt queued v1, attempts 0, priority/created_at restored, no `sendNowGroom`, **0 worker starts**; resume 200, no active stop; both outcomes observed **3/3** at default 6 iterations |

Cross-cutting assertions in every test: every request status < 500 and no SQLITE_BUSY text (makeClient); `dbQueueCounts` == prompt list totals (default and `includeDeleted=1`) at checkpoints and after winners; `queueCounts` in winner responses == DB; no prompt id started twice; running rows have `lease_owner = scheduler.ownerId`; completion clears lease; `scheduler.active` drains to 0; no `sendNowGroom` metadata left; list/DB counts consistent.

---

## 4. Verification evidence (final code in this worktree)

| Command | Result |
|---|---|
| `node --check apps/local-runtime/test/v65-concurrency-stress.test.js` | pass |
| `node --test apps/local-runtime/test/v65-concurrency-stress.test.js` ×3 consecutive | **16 tests · 16 pass · 0 fail · 0 skipped** each; durations 4 224 / 4 286 / 6 027 ms |
| `SHALL_V65_CONCURRENCY_ITERATIONS=15 node --test apps/local-runtime/test/v65-concurrency-stress.test.js` | **16 tests · 16 pass · 0 fail · 0 skipped** · 5 962 ms |
| `cd apps/local-runtime && node --test test/*.test.js` | **945 tests · 922 pass · 0 fail · 23 skipped · 49 879 ms** (23 skips = pre-existing opt-in Chromium/live E2E gates; the new file has 0 skips) |
| root `npm test` | **exit 0 · 26 workspace summaries · 1 898 tests · 1 873 pass · 0 fail · 25 skipped** |

Machine-readable evidence: `reports/evidence/v65-concurrency-stress-2026-12-22.json` (matrix, counts, observations, limits).
The full local suite rewrites `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a pre-existing test side effect; that unrelated modification was reverted with `git checkout --` after each run so the commit contains only the three scoped files.

---

## 5. What the tests prove (and how)

- **Real SQLite concurrency/atomicity under overlapping requests.** All handlers are entered via `Promise.all`; the handler's own awaits (body parse, replace acknowledgement wait, outbox executor prompt route, run-next watchers, delayed emergency body) define real interleavings. Results show check-then-mutate blocks in queue edit/delete/restore/send-now, Goal revise/pause, share create/revoke, outbox enqueue/flush, and the emergency trigger are atomic and produce the documented 200/409/410 outcomes.
- **No duplicate effects / no lost updates / no stuck records** as listed in §3 (single revision owner, one claim/worker per prompt, one prompt row per commandId, one active share, one audit pair, outbox all acked with no lease token, no leftover transient metadata).
- **Auth gate really is on**: signed-out requests to every raced surface return 401 (`auth/not-signed-in`); the owner session came from the loopback IdP cookie flow; the share grantee's account id came from a second linked session.
- **Deterministic and repeatable**: seeded shuffle, fixed order alternation for the emergency race, default 6 iterations/4 for larger loops, bounded batches; repeated green runs (including 15 iterations).

---

## 6. Defects / observations (no product edit)

**New blocking defect: none.** The race matrix found no invariant violation. Three informational/low observations were reproduced and are left unmodified because product code is out of scope:

| ID | Severity | Finding | Exact reproduction | Effect |
|---|---|---|---|---|
| **OBS-1** | Low / informational (audit text only) | **Concurrent `onBusy:'replace'`: `cancel_reason` can name the losing contender (last-writer-wins).** Both handlers call `scheduler.cancel(A, 'replaced by send-now of <id>')` synchronously before awaiting the same A promise; the second write overwrites `cancel_reason` before A's worker is aborted. | Hold the project lane with running A (`POST /prompts/A/send-now` 200). Then `Promise.all([POST /prompts/B/send-now {projectId,onBusy:'replace'}, POST /prompts/C/send-now {projectId,onBusy:'replace'}])`. T6 observed the losing contender named in **4/4** seeded iterations while exactly one response was 200 `replaced_and_claimed` and the other 409 `queue/lane-busy` (`cancel_acknowledged`). | Cancellation, single winner and state are correct; only the audit `cancel_reason` text can attribute the replace to the loser. The test accepts either real contender. |
| **OBS-2** | Informational (documented in `v64-emergency-api.md` §5) | **send-now during an emergency `pause_workspace` freeze reports generic 409 `queue/claim-not-acquired`, not a named `dispatch_frozen` blocker.** The freeze is enforced by the emergency DB trigger; `promptDispatchBlockers` has no emergency check (no scheduler pre-check hook was added by that slice). | Create a `pause_workspace` stop for the workspace, then `POST /prompts/:id/send-now {projectId}`. T16 asserts 409 `queue/claim-not-acquired` with `reasons:[{code:'claim_not_acquired', status:'queued'}]`. | No correctness issue: no claim/worker, priority/created_at/version/attempts restored, no `sendNowGroom`; `emergencyControl.checkDispatch()` gives the precise reason for callers that want it. |
| **OBS-3** | Informational (legacy envelope) | **Prompt-create commandId text conflict 409 has only `{error}` (no `code`).** | `POST /api/v1/prompts` with an already-used `commandId` and different `promptText` → 409 `{error:'idempotency key was already used with a different prompt'}`. T11 asserts status 409 + message. | No duplicate row is created; existing legacy dedupe behavior. |

---

## 7. Limits / honest non-claims

- **Worker body is a gate**, not a model: claims/leases/finalize/Goal wrapper/rounds/routes/auth/SQLite are real; no model inference, provider, tool, filesystem or paid call happens.
- **Single-process, in-process `app.request` only**: interleavings are handler await points on one Node event loop against one temp-file SQLite store with synchronous better-sqlite3 transactions. This proves atomicity under overlapping Promise.all requests, not multi-process / multi-instance / socket-level contention. No SQLITE_BUSY was seen in any run; no WAL/busy-timeout tuning is asserted.
- **Batch sizes are 2–6** (max 6 ≤ 8). Multi-contender races use 4–6; the inherently two-party `replace` race and the initial delete+restore race use the two competing requests (their surrounding scenarios include 4-way batches: 4 restores, 4 edits, etc.). The emergency race is widened to 4 (stop + 3 same-commandId send-now double-clicks) with a 30 ms delayed stop body on even iterations to force the claim-first overlap.
- **Iterations**: default 6 and 4 for larger loops; env override 1..40 (15 also green). Seeded order is deterministic and repeatable.
- **Auth scope**: only the instance-owner session (IdP-linked bootstrap owner, `org_owner`) drives the races. Shares additionally use a second linked account as grantee. No role/tenant negative matrix, cookie expiry/lock, CSRF or cross-tenant race here (covered by v64 auth/shares tests).
- **Undo expiry** uses `queueUndoWindowMs:40` + 120 ms sleep on real `Date.now` (passed every run; could be sensitive to a large clock jump). Other timestamps are real wall-clock; no clock injection for queue/goal.
- **Not exercised**: Goal completion/archive/approval/full lifecycle (only activate/pause/resume/revise/get), queue priority/cancel/legacy PATCH/retry/release, attachments/outbox retry-conflict resolution, emergency controls other than `pause_workspace`, UI.
- **Dependencies**: `npm ci --ignore-scripts` in the worktree only; `node_modules` untracked/git-ignored. Temp dirs, IdP servers and scheduler are torn down in `finally`; no servers/watchers left running.
- Full local suite side-effect on `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was reverted; final `git status` shows only the three scoped files.

---

## 8. Integration notes for the Lead

- Keep the new test standalone; it needs no env vars to run in the default local-runtime suite (loopback IdP is started per test with `SHALL_TEST_ONLY_IDP=1` only around start; all touched env is saved/restored in `withAuthEnv`).
- It does not import or rely on any test-only hooks other than the existing `createApp` seams (`dbPath`, `dataDir`, `authTestIdp`, `scheduler.worker`, `queueUndoWindowMs`, `autoStartScheduler`) and existing packages (`AccountMigrationService`, `startLoopbackTestIdentityProvider`).
- The test pins the current **contract details** worth preserving when merging: 1 worker start per prompt claim, `queueCounts` shape, `includeDeleted` totals, Goal `roundGuard.roundsUsed`, `goal_revisions` versions `[1,2]`, `goal_events` types, share audit `share_created`/`share_revoked`, outbox `acked` state and event `to_state`s, and emergency trigger-enforced reversion of a blocked send-now claim (priority/created_at/version/attempts and no `sendNowGroom`).
- Suggested follow-ups (not in scope): multi-process/parallel SQLite contention stress, emergency precise blocker pre-check in send-now (OBS-2), conditional `cancel_reason` attribution on replace (OBS-1).
