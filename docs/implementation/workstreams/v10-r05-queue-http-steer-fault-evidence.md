# V10 R05 — real queue/HTTP runtime + Stop/Steer fault evidence (SW-577)

**Status:** **BUILT · FIXTURE_TESTED — real HTTP runtime slice + owner-only Steer backend, NOT MERGED.**
**Branch:** `swarm/v10-r05-queue-http-steer-fault-evidence` · **Base:** `9eaffc95`
**Worktree:** `.worktrees/worker-577-r05-queue-steer-drive` · **Task:** `SW-577/R05/P0` · **Timeline tree:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0

**Governing text read:** `V7_1_TO_V8_REQUIREMENTS_REGISTER.md` P0-09 and P0-05; w561 limits
(`docs/implementation/workstreams/v10-r05-partial-backup-stop-evidence.md` G-W561-1/-2) and the
strict report limits W570-L3/L4; `v7-p009-stop-runtime.md`; the queue docs
(`v65-goals-queue-api.md`, `v7-p002-queue-goals-extraction.md`); and the current
`promptQueueOperations.js`, `promptQueueRoutes.js`, `promptQueueUseCases.js`,
`promptQueueRepository.js`, `stopControlRuntime.js`, `packages/shall-product/src/stopControl.js`,
`emergencyControl.js`, `scheduler.js`, `app.js` queue/stop routes and the existing queue/stop/auth
tests. **Read only — the only production file changed in this slice is
`apps/local-runtime/src/stopControlRuntime.js` (W577-F1 below).**

> **Evidence label:** FIXTURE_TESTED. Temp-file SQLite through all migrations, temp `dataDir`,
> real `createApp()` + Hono HTTP routes + central auth gate + gated loopback synthetic IdP
> (owner **and** signed-in non-owner), real `DurablePromptScheduler` claims/leases/finalize, real
> stop-control ledger + DB trigger gates, real queue operations. Injected fixed clock and a
> deterministic gated worker body (no model/provider/network call, no OS process kill).
> **No full `npm test`, no Keychain/SecureStore/credentials tests.**

---

## 1. What w561 left open, and what this slice drove

w561 (`G-W561-1`, `G-W561-2`) and W570-L3/L4 recorded two honest limits:

- **Steer was not shipped** (no button, route, command, keyword, worker hook; the help article
  says unavailable). Its arm of `concurrent_pause_cancel_steer_send_now` was never exercised.
- **The queue runtime (`promptQueueOperations`, send-now, revision-conflict) and its HTTP routes
  were not driven** — w561/w560/w417/w436 were module-level pure fixtures.

This slice drives those paths for real and adds the minimal missing Steer backend. It does **not**
claim an R05 pass or release GO; the strict 9-scenario report stays the integration owner's call.

### 1.1 Real HTTP facts observed (new test file, 6 tests)

| Scenario area (R05 criterion mapping) | Real HTTP drive | Observed fact |
|---|---|---|
| `emergency_stop_blocks_new_work` | T3: POST emergency → POST `/api/v1/prompts`, POST retry | emergency 201, `view.display='stopping'`, `stopped=false`; **create 409 `stop/claim-revoked`** (`barrierKind='emergency'`); queued prompt cancelled by the one linked legacy stop; **retry 409 `stop/claim-revoked`**; repeated emergency = 200 idempotent, same barrier + same linked stop, `signals:[]` |
| `in_flight_unrecoverable_reported` | T3: stubborn worker ignores abort; POST effect (unknown) | `tasks.active>=1`, `unresolvedTaskIds` includes the task; after effect `unresolvedEffectIds=['w577-eff-remote-1']`; **never `Stopped`** (`Stopping` then `Reconciling`), resume blocked with `unresolved_tasks` + `unresolved_effects`; stale digest → 409 `stop/reauthorization-stale`; blocked resume → 409 `stop/resume-blocked`; explicit reconcile → `Stopped`; fresh preview+reauth resume → `active` |
| `conflict_reporting` | T2: stale Steer revision; T3: stale digest; T4: 4 concurrent queue edits with one expectedRevision | 3× **409 `queue/revision-conflict`** (`currentRevision:2`), exactly one 200 rev2, **1 `prompt_revisions` snapshot**, no silent overwrite; Steer stale → **409 `steer/revision-conflict`** `currentRevision:3`; digest conflict reported not overwritten |
| `no_duplicate_side_effect` | T4: 4 concurrent same-commandId queue edits, duplicate create, send-now replay after claim **and after cancel**, 5× send-now/cancel race; T3 repeated effect/emergency; T6 concurrent Steer same-commandId | 4× queue-edit replays all 200 rev2, 3× they carry `idempotent:true`, still **1 revision**; duplicate create same commandId → same row (200 idempotent), different text → **409 `queue/command-conflict`**; send-now replay (even after the prompt is cancelled) **does not claim again**; send-now/cancel race → only `(send 200 claimed, cancel 202 cancelling)` or `(cancel 200 cancelled, send 409 invalid-state)`, at most one claim; same effectId/classification → `changed:false`, 1 effect; repeated reconcile → 409 `effect-already-reconciled`; concurrent same-commandId Steer → 4× rev2, 1 revision, 1 guidance |
| `safe_checkpoint` | T2: pause + queue edit + Steer, close process-level runtime, reopen the same SQLite/dataDir | barrier row + `activeBarrierIds` restored → still `paused`, no claim, create still 409; prompt rev3, steered prompt_text and 2 revision rows survive; after fresh digest-bound resume the **next real scheduler claim** runs prompt_text containing `[Owner steer guidance] rev 3` + the guidance |

Additional real HTTP facts (same tests):

- **Owner vs non-owner / signed-out:** signed-out → 401; signed-in non-owner → 403
  `authz/route-not-wired` on the stop-control family and 404 `authz/not-found` on project/prompt
  routes (central auth gate hides the project) — **all denied, zero state change**; owner →
  status 200 / pause 201; Steer backend non-owner auth context → **403 `steer/owner-only`**.
- **Durable Stop survives restart:** the restored pause barrier blocks new create + retry +
  send-now after the restart; the scheduler starts, ticks and never claims the queued prompt.
- **Send-now:** idle lane really claims the selected prompt ahead of older high-priority queued
  work (worker call evidence), 200 `action:'claimed'`; same-commandId replay after claim does not
  add a second claim; cancel of the claimed prompt → 202 `cancelling` then `cancelled`; send-now
  on a cancelled prompt → 409 `queue/invalid-state`.
- **Queued-edit/revision race:** the real HTTP `PATCH /api/v1/prompts/:id/queue` path still
  reports one winner and 3 conflicts under `Promise.all` (existing w159 evidence re-confirmed
  under the loopback IdP owner gate in this slice).
- **Safe Stop is preserved by Steer:** the Steer call while paused reports `dispatchBlocked:true`
  + `blockedReasons` with `stop/claim-revoked`, leaves status/version/lease/cancel flags, and
  **never calls `scheduler.kick()`**; DB trigger gates remain the enforcement floor. The steered
  instruction is only consumed by the next claim after a fresh resume.

### 1.2 W577-F1 — REAL defect found and fixed: send-now bypassed Stop acceptance

Before this slice, `createPrompt`/`retryPrompt` were wrapped by `v7StopControl.wrapPromptQueueOperations`,
but **`sendNowPrompt` was not**. With a pause barrier active and a busy lane:

```
POST /api/v1/prompts/pr_x/send-now { projectId, onBusy:'next' }
→ 202 {"action":"run_next_pending","accepted":true,...}
  and metadata_json.sendNowNext was persisted
```

even though the stop-control DB gate could never claim it — a false acceptance (an operator is
told "will be claimed next" while Stop blocks dispatch). `onBusy:'block'` returned a generic
`queue/lane-busy` with no Stop reason. The legacy `pause_workspace` freeze already blocked
send-now via `promptDispatchBlockers` (emergency), so stop-control pause was inconsistent.

**Fix (`apps/local-runtime/src/stopControlRuntime.js`, +26 lines):** `wrapPromptQueueOperations`
now also wraps `sendNowPrompt` with the same `admitClaim({ scope: scopeForPromptRun(row) })`
check as retry (all onBusy modes, before any queue marker/lane mutation). It returns 409
`stop/claim-revoked` with `barrierIds`/`barrierKind`. No `sendNowNext` / `sendNowGroom` is
written, no command receipt is stored, no claim occurs. Regression test T5 covers all three
onBusy modes under pause and a positive control after fresh digest-bound resume (send-now next
202 accepted and the real scheduler claims it next). The fail-closed ordering is the same as the
existing create idempotency contract (W356-O1: replay while a barrier is active is refused, not
replayed); this is recorded, not silently changed.

## 2. Steer: inspection result and new owner-only backend

**Inspection at base `9eaffc95`:** no Steer route, UI, command, worker hook or metadata consumer
(`contextualHelp.js` explicitly says Steer is unavailable; `apps/local-runtime/src` contains no
Steer wiring). Therefore a Steer arm could not be driven in HTTP at this base.

**New backend module:** `packages/shall-product/src/promptSteer.js`
(also runs against the same runtime SQLite in the new test file; **not imported by app.js or
`v3.client` in this slice**, because w575 owns those concurrently). It is deliberately in
`packages/shall-product` so the owner-help availability statement "no Steer route in runtime src"
stays true until the next slice wires the route and updates the help article.

### 2.1 Semantics (minimal, real, fail-closed)

- **Owner-only, server-derived actor** (same shape as `v7StopActor`): the caller passes the live
  `authContext`; with auth configured an `isInstanceOwner(authContext)` predicate must return
  true, a non-owner is 403 `steer/owner-only`, missing owner identity fails closed 403. With
  auth unconfigured (`authContext:null`) the injected `ownerUserId` (`bootstrap.owner.id`) is
  the legacy local actor. Body actor fields are never read.
- **Explicit revision:** `expectedRevision` (positive int) must equal `prompt_runs.version`.
  Mismatch → **409 `steer/revision-conflict`** `{currentRevision, expectedRevision, promptStatus}`.
  The UPDATE is conditional on `version = expectedRevision AND status IN ('queued','waiting')
  AND lease_owner IS NULL AND cancel_requested = 0` inside `BEGIN IMMEDIATE`.
- **Durable prompt revision/guidance recorded before the next dispatch:** in ONE transaction it
  inserts a `prompt_revisions` snapshot of the pre-steer text (same convention as queue edit),
  appends the guidance to `prompt_text` as `[Owner steer guidance] rev N … [/Owner steer guidance]`
  (so the next claim's worker receives it), bumps `version`, and stores the structured record
  in `metadata_json.steer` (`schema:'shall.promptSteer.guidance.v1'`, guidance id `stg_…`, actor,
  recordedAt, fromRevision, toRevision, commandId; last 100 records kept). **No new migration**
  (existing `prompt_revisions` / `version` / `metadata_json` / `workforce_settings`).
- **Conflict checks preserve Stop:** Steer never changes `status`, `cancel_requested`,
  `lease_owner` or project scheduler fields, and never calls `scheduler.kick()` / `claim`. An
  optional read-only `dispatchBlockers(row)` probe reports blockers
  (`dispatchBlocked`, `blockedReasons`); the real DB gate + next-claim admission remain the
  enforcement. This slice also proves a blocked steer is recorded and only consumed by the next
  claim after a fresh resume.
- **Idempotency:** optional `commandId` (route: body `commandId` or `Idempotency-Key`) stores a
  fingerprint (stable SHA-256 over kind/promptId/projectId/expectedRevision/guidance) + receipt
  in `workforce_settings` under `v7steer:<commandId>`. Same key + same payload replays the stored
  result with `idempotent:true` (checked first inside the transaction, no new revision); same key
  different payload → **409 `steer/command-conflict`**; no receipt for failed/denied calls.
- **Refusals (no row/revision change):** `steer/invalid-input` 400 (missing/bad revision, empty/
  >20000-char guidance, bad commandId); `steer/not-found` 404; tombstone → `steer/deleted` 409;
  running/lease → `steer/claimed` 409; completed/failed/cancelled → `steer/invalid-state` 409;
  `cancel_requested` → `steer/cancelled` 409. Only `queued`/`waiting` prompts are steerable.
- **Read helper:** `guidanceHistory({promptId, projectId})` reads the durable metadata record
  (route auth still required; it is not an HTTP route here).
- Response 200: `{steered:true, promptId, projectId, version, expectedRevision, status,
  dispatchBlocked, blockedReasons, guidance:{id,text,actor,recordedAt,fromRevision,toRevision,
  commandId}, prompt:{id,projectId,promptText,title,status,version,updatedAt}}`.

### 2.2 Exact next-slice route wiring contract (not edited here)

`r05-queue-http-steer` scope forbids this slice from touching `app.js` / `v3-client` (w575).
The next slice must do **both** edits (no other file is required, no migration):

1. `apps/local-runtime/src/app.js` — after `const v7StopControl = createV7StopControlRuntime(...)`
   and the queue operations/presenter are constructed, add:

```js
import { createPromptSteerService, PromptSteerError } from '../../../packages/shall-product/src/promptSteer.js';

const v7PromptSteer = createPromptSteerService({
  db,
  ownerUserId: bootstrap.owner.id,
  isInstanceOwner: authIsInstanceOwner,
  now: () => new Date(v7Now()).toISOString(),
  recordStep: pushStep,
  dispatchBlockers: (row) => {
    const decision = v7StopControl.admitClaim({ scope: v7StopControl.scopeForPromptRun(row) });
    return decision.admitted ? [] : [{ code: decision.code ?? 'stop/claim-revoked',
      message: decision.reason ?? 'dispatch is blocked', barrierIds: decision.barrierIds ?? [],
      barrierKind: decision.barrierKind ?? null }];
  },
});
```

   Pass `v7PromptSteer` (and `PromptSteerError`) to `registerPromptQueueRoutes(app, {...})`
   deps (or construct/import the error in the route module) and export it on the runtime for tests.

2. `apps/local-runtime/src/promptQueueRoutes.js` — register **one** route after the existing
   `PATCH /api/v1/prompts/:id/queue` family, with the same thin-transport shape:

```js
app.post('/api/v1/prompts/:id/steer', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);                 // body/query projectId must agree
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const raw = body.commandId ?? c.req.header('idempotency-key') ?? null;
    if (raw != null && (typeof raw !== 'string' || !raw.trim() || raw.length > 160)) {
      return c.json({ error: 'commandId/Idempotency-Key must be a non-empty string of at most 160 characters' }, 400);
    }
    const result = v7PromptSteer.steer({
      authContext: c.get('authContext') ?? null,          // server-derived principal, NEVER body
      promptId: c.req.param('id'), projectId: scope.projectId,
      expectedRevision: body.expectedRevision, guidance: body.guidance, commandId: raw,
    });
    return c.json(result, 200);                            // replay already has idempotent:true
  } catch (error) {
    if (error instanceof PromptSteerError) {
      return c.json({ error: error.message, code: error.code, ...error.details }, error.status);
    }
    throw error;                                          // existing presenter/productError mapping
  }
});
```

   The route must stay **instance-owner-only**: the service re-checks `isInstanceOwner(authContext)`
   even if the prompt-level authz gate would allow a shared non-owner write grant. The UI/help
   wiring (`v3-client.js` + the help article) is w575's slice: the UI action/help copy is **not
   shipped here** and the help availability text must be updated in the same change that exposes
   the route.

## 3. Files

| File | Change |
|---|---|
| `apps/local-runtime/src/stopControlRuntime.js` | **modified** (+26): `wrapPromptQueueOperations` now also wraps `sendNowPrompt` with the same stop-control admission (W577-F1) |
| `packages/shall-product/src/promptSteer.js` | **NEW** — owner-only durable Steer backend (no wiring) |
| `apps/local-runtime/test/v10-r05-queue-http-steer-fault-evidence.test.js` | **NEW** — 6 tests (real HTTP + temp SQLite/dataDir + loopback IdP owner/nonowner + real scheduler + real Stop ledger; module-level Steer on the same DB) |
| `docs/implementation/workstreams/v10-r05-queue-http-steer-fault-evidence.md` | **NEW** — this handoff |
| `reports/evidence/v10-r05-queue-http-steer-fault-evidence-2026-12-23.json` | **NEW** — recorded observed facts / test anchors |

**Explicitly NOT edited:** `app.js`, `v3-client.js`, `v7Runtime.js`, backup/restore, account,
`v7-p009` stop pure core, emergency module, migrations, package files. No UI/help change.

## 4. Verification (targeted, keychain-free; Node v24.15.0)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-r05-queue-http-steer-fault-evidence.test.js` | **6 tests / 6 pass / 0 fail** |
| `node --test apps/local-runtime/test/v7-p009-stop-runtime.test.js apps/local-runtime/test/v7-p009-stop-fixes.test.js apps/local-runtime/test/v7-p009-stop-independent-validation.test.js` | **32 / 32 pass** |
| `node --test apps/local-runtime/test/v65-goals-queue-api.test.js apps/local-runtime/test/v65-concurrency-stress.test.js apps/local-runtime/test/v65-queue-recovery.test.js apps/local-runtime/test/v65-concurrency-fixes.test.js` | **31 / 31 pass** |
| `node --test apps/local-runtime/test/v7-p002-queue-goals-extraction.test.js apps/local-runtime/test/v7-p002-queue-goals-characterization.test.js apps/local-runtime/test/v10-h03-help-reaudit.test.js` | **31 / 31 pass** (help availability still says Steer unavailable; runtime src still has no Steer) |
| `node --test apps/local-runtime/test/v10-h03-help-reaudit.test.js` | 20 / 20 pass |
| `node --check apps/local-runtime/src/stopControlRuntime.js packages/shall-product/src/promptSteer.js apps/local-runtime/test/v10-r05-queue-http-steer-fault-evidence.test.js` | OK |
| `npm run secret-scan` | **passed — 2138 tracked text files, 0 findings** |

## 5. Limits and gaps (honest)

- **Steer has NO HTTP route / UI / worker mid-run hook in this slice.** It is a backend module
  tested directly against the same real runtime DB. The only verified effect on dispatch is that
  a *queued/waiting* prompt's next real claim receives the steered `prompt_text` (T2). A **running**
  prompt is refused `steer/claimed`; there is no mid-turn guidance incorporation (submission vs
  delivery vs incorporation is still not exposed).
- **Route/UI wiring contract is documented, not implemented** (app.js/v3-client owned by w575).
  The help article still says Steer unavailable until that slice updates it.
- **HTTP evidence is synthetic/temp-fixture FIXTURE_TESTED:** gated deterministic worker, fixed
  clock, loopback IdP; no live provider/model/network, no OS process kill, no physical
  device/restart. No cross-host/multi-writer SQLite claim.
- **Not the strict R05 pass:** this slice only closes the w561 G-W561-1/-2 blind spots for real
  HTTP Stop/queue/Steer; w561 G-W561-3/-4 backup limits and the unified-report integration stay
  with their owners.
- **send-now under Stop now fails closed** (W577-F1) before any marker mutation; replay of an
  accepted send-now commandId under an active barrier is refused (same fail-closed ordering as
  the existing create idempotency W356-O1). Other queue management (`release`/`restoreQueuePrompt`)
  is not additionally wrapped by the stop-control admission wrapper in this slice; the DB claim
  gate still blocks claims, and that is not claimed as HTTP-evidence coverage here.
- **Steer guidance history capped at 100**; the prompt text grows by the appended guidance block
  per steer (no compaction). Steer idempotency fingerprint is unkeyed SHA-256 in a local KV row;
  it is a duplicate-request guard, not an authentication boundary.
- **No full `npm test`** (critical Keychain stop) and no Keychain/SecureStore/credentials tests;
  targeted keychain-free suites only.
