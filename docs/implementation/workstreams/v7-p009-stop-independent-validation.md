# V7.1 P0-09 stop-control — independent validation

**Status:** Independent **FIXTURE_TESTED** validation complete — **16 pass / 4 fail**. Four open defects
**W356-D1** (High), **W356-D2** (High), **W356-D3** (High), **W356-D4** (Medium). **No source or product
file was edited.**
**Task:** `SW-356/P0-09/R05` · **Branch:** `swarm/v7-p009-stop-independent-validation` · **Base:** `ec6a599`
**Worktree:** `.worktrees/worker-356-stop-validation` · **Timeline:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0

**Governing text read:** `docs/implementation/workstreams/v7-p009-stop-runtime.md`,
`docs/implementation/workstreams/v71-p009-stop-control.md`,
`apps/local-runtime/src/stopControlRuntime.js`, `packages/shall-product/src/stopControl.js`,
`apps/local-runtime/test/v7-p009-stop-runtime.test.js`, and the v7.1 P0-09 wiring in
`apps/local-runtime/src/app.js` plus the unmodified `packages/shall-execute/src/scheduler.js`.

> **Verdict for the Lead:** the runtime wiring passes the core happy-path ledger controls on base
> `ec6a599` (real routes + real scheduler, temp SQLite through 67 migrations, gated loopback IdP
> owner/non-owner): global pause/drain/cancel/emergency, workspace/project/agent target-scope denial,
> persist-before-signal, honest pending/timeout/ack, effects blocking resume, digest/expiry/freshness
> reauth, restart restore, tamper 503 + post-detection fail-closed gate, legacy emergency admission
> blocking, and owner-only 401/403. It **fails four independently reproduced criteria**. In
> particular any scoped barrier can stall all unrelated queued work (W356-D1), a fresh legacy
> account-scoped barrier does not block the DB claim and loses the queued prompt (W356-D2), a task
> scope keyed by prompt-run id reports **Stopped and allows resume while the task is running**
> (W356-D3), and tamper detection is lazy so the first post-tamper claim is cancelled instead of
> blocked (W356-D4). **P0-09 should not be called complete while these are open.**

## 1. Scope (exactly three NEW files)

| File | Content |
|---|---|
| `apps/local-runtime/test/v7-p009-stop-independent-validation.test.js` | **NEW** — 20 independent black-box tests: 16 pass, 4 deliberately red contract tests (one per defect) |
| `docs/implementation/workstreams/v7-p009-stop-independent-validation.md` | **NEW** — this report |
| `reports/evidence/v7-p009-stop-independent-validation-2026-12-23.json` | **NEW** — machine-readable evidence (criteria, defects, commands, limits) |

No source, package, migration, UI, lockfile, shared evidence or app file was touched. The only edits
made by this validation are these three new files; probe scripts and raw logs lived in `/tmp` only.
No server, port, DB, temp directory or background job was left running.

## 2. Harness (black-box against the current app)

Every test calls `createApp` against a **fresh runtime** in a temp directory:

- temp SQLite **file** through **all 67 migrations** (`schema_migrations.c = 67` asserted), temp
  `dataDir`, `autoStartScheduler: false`;
- injected fixed `v7Now` clock (base `2026-12-23T08:00:00.000Z`; advanced only for deadline/expiry
  controls), `v7HostResourceFacts: () => ({})`;
- the **real** `DurablePromptScheduler` with a deterministic gated prompt worker (`concurrency: 1`
  by default); `start()`/`tick()` claims really run and the worker waits on the real abort signal;
- **real** stop-control routes (`/api/v1/v7/stop-control/*`), real prompt create/retry routes and
  real legacy emergency routes — no direct calls into the controller for the core assertions
  (`runtime.v7StopControl.snapshot()`/`taskIdForRun()` are read only for task-id/verification);
- the auth test starts the **gated loopback test IdP** (`startLoopbackTestIdentityProvider`) with a
  verified owner (`linkIdentity` + `signIn`) and a second verified **non-owner** account/workspace;
- no real model, provider, network, phone, OS process or owner data. The OS-kill test additionally
  instruments `process.kill` during the request (throws on call; 0 calls) and statically scans
  `stopControlRuntime.js` for `child_process`, `process.kill`, `spawn`, `execFile`.

Run the independent file:

```bash
node --test --test-reporter=spec apps/local-runtime/test/v7-p009-stop-independent-validation.test.js
```

## 3. Criterion → test → result

| # | Criterion (lead assignment) | Test in the new file | Result |
|---|---|---|---|
| C01 | temp runtime / temp SQLite through 67 migrations / temp dataDir; baseline queued prompt is claimed and completes | 1 — baseline real scheduler claim | **PASS** |
| C02 | global **pause**: denies new admission + queued claim; active continues untouched; fresh resume re-admits | 2 — global pause | **PASS** |
| C03 | **workspace** pause scope denies new admission (incl. another project in same workspace) and queued claim; active continues | 3 — workspace scope | **PASS** |
| C04 | **project drain** scope denies admission/claim; no signal to active work; Stopped only after natural completion; fresh resume claims queued work | 4 — project drain | **PASS** |
| C05 | **agent** cancel scope targets/signals agent-A's active task only (ack), denies new agent-A admission, leaves agent-B admission/claim unaffected | 5 — agent scope | **PASS** |
| C06 | **persist-before-signal** evidence at the real `scheduler.cancel` boundary; no pid / no OS kill | 6 — ordering + kill instrumentation | **PASS** |
| C07 | **ack / unknown / timeout honest**: no live worker → pending; sweep at deadline → unknown (never Stopped); bogus ack rejected; late owner ack explicit; only owner outcome terminalises | 7 — ack/timeout | **PASS** |
| C08 | **unresolved effect blocks Stopped + resume**; completed effect irreversible; explicit evidence reconciles and unlocks fresh resume | 8 — effects | **PASS** |
| C09 | **stale preview digest / pre-stop / expired / future** reauth denied; fresh digest-bound reauth resumes; spoofed actor ignored | 9 — reauth | **PASS** |
| C10 | **emergency** global, signals/acks active task, creates exactly **ONE** linked existing emergency stop (deterministic key), repeat is idempotent (also after state change); legacy freeze cancels queue and blocks create+retry | 10 — emergency + link | **PASS** |
| C11 | **legacy-only emergency stop** (`POST /api/v1/emergency/stops`) blocks new admission + retry while ledger stays empty; legacy resume restores admission | 11 — legacy emergency | **PASS** |
| C12 | **restart** restores barrier, ledger tasks, acks, unresolved effect, gate projection and linked emergency stop without duplication; fresh post-restart resume works | 12 — restart | **PASS** |
| C13 | **tamper** → every one of the nine stop-control routes 503 `state_corrupt`, admission 503, fail-closed global gate blocks claims, also after restart | 13 — tamper + restart | **PASS** |
| C14 | valid **task-scope** convention (`taskId = prompt:<runId>:<attempt>`) targets the active task, ack, Stopped after worker cancels | 14 — taskId scope | **PASS** |
| C15 | a **scoped** barrier must not stall out-of-scope queued work (`project` drain on A, B still claims) | 15 — **DEFECT W356-D1** | **FAIL** |
| C16 | **account-scoped** barrier must block the claim in a fresh legacy runtime (same as after account normalization) | 16 — **DEFECT W356-D2** | **FAIL** |
| C17 | task scope by **prompt-run id** must not report Stopped / allow resume while a task is active | 17 — **DEFECT W356-D3** | **FAIL** |
| C18 | tamper must be **fail-closed at claim time**; first post-tamper queued prompt must not be cancelled | 18 — **DEFECT W356-D4** | **FAIL** |
| C19 | **owner auth**: signed-out 401 on all nine routes; signed-in non-owner 403 `authz/route-not-wired` on read+write; owner 200/201; actor/re-authorization actor server-derived | 20 — loopback IdP auth | **PASS** |
| C20 | no pid / OS kill | 6 — instrumented `process.kill` + source scan; capabilities false | **PASS** |
| O01 | idempotent create replay during an active pause (observation only) | 19 — OBSERVATION **W356-O1** (passes as a characterization) | **OBSERVATION** |

Note: the test order in the file is 1–20 as listed in the file; the table's C numbering is
descriptive (test 19 is the observation, test 20 is auth).

### Deliberate negative / positive controls

Each of the verified paths includes a control that changes only the guard and observes the effect:

- pause/drain/emergency/workspace/project/agent target admission is denied (409 `stop/claim-revoked`
  with the right `barrierKind`), while the queued prompt row count does not increase; after a fresh
  resume the same queued row is claimed by the scheduler;
- active work has `cancel_requested=0` and the worker promise still pending for pause/drain; cancel
  and emergency flip `cancel_requested=1` and the real abort signal fires;
- tamper control: after all nine routes return 503 the gate table contains
  `__state_corrupt__/global`; the queued prompts stay queued and the base worker is called 0 times;
- restart control: before restart the same barrier/task/ack/effect exist in the persisted row; after
  restart they are returned by `GET status` and the gate row is rebuilt; after reconcile + fresh
  resume the linked legacy stop is `resumed` and `emergencyControl.checkDispatch` allows again;
- account defect control: after `AccountMigrationService.ensureAccountForUser(owner)` created the
  normalized account + membership, the identical barrier keeps the prompt queued and the scheduler
  logs `scheduler.tick_failed` (DB trigger blocks the claim). In the fresh legacy runtime with the
  same barrier, the prompt is `cancelled` and `tick_failed` is 0;
- D1 control: after the project barrier is released (fresh digest-bound resume) the same scheduler
  claims **both** project A and B prompts (concurrency 2), proving scheduling itself is not broken;
- reauth control: after swapping to the current preview digest (and after the second project drain
  changed the state revision) the fresh record resumes both barriers; wrong digest/pre-stop/expired/
  future/missing-confirm/missing-reauth all leave the barrier active and the queued prompt queued.

## 4. DEFECTS (open — not fixed by this validation)

### W356-D1 — a scoped barrier causes head-of-line starvation of unrelated queued work (High)

**Failed test:** `... DEFECT W356-D1: a project-scoped barrier must not stall an unrelated project
queued prompt (RED)`.

**Expected:** a `drain` barrier scoped to `{type:'project', id: projectA}` denies admission/claim for
project A only; a queued prompt in project B (same owner/workspace, out of scope) is still claimed
by the unmodified scheduler. Scope semantics explicitly say a barrier applies to a claim only when
the claim scope carries its id.

**Observed** (fresh harness, `scheduler.concurrency: 2`, project A prompt created before project B;
project A drain barrier active): after 400 ms both prompts are still `queued`; `gated.pending` is
empty; **21–38 `scheduler.tick_failed` audit events** with `{"error":"stop control barrier active"}`
accumulate (`~30 polls/s`), project B is never claimed. In the same test, after a fresh
digest-bound resume releases the barrier, the same scheduler claims **both** A and B. An earlier
probe with concurrency 1 showed the same outcome (only A claimed after resume, B still waiting on
the single slot) and `tick_failed=38`.

**Exact reading / root cause:**

1. `stop_control_gates` has the project gate; the prompt claim trigger
   `trg_stop_control_prompt_claim_v1` (in `apps/local-runtime/src/stopControlRuntime.js:137-149`)
   raises `ABORT` on the queued→running UPDATE of the **first** candidate.
2. `DurablePromptScheduler.#claimNext()` (`packages/shall-execute/src/scheduler.js:1104-1180`) picks
   the candidate with a query that does **not** know about `stop_control_gates`; the blocked
   project A row sorts first (same priority ⇒ project queue time `''` then earlier created_at).
3. `tick()` (`scheduler.js:509-531`) catches the throw, writes `scheduler.tick_failed`, and stops
   the whole claim loop for that poll. The next poll re-selects the same blocked row; B is never
   reached. (Project A's `queue_last_dispatched_at` is not advanced on a failed claim.)

**Impact:** pause/drain/cancel/emergency with a project/workspace/agent/account scope can silently
freeze claiming for **all** other projects/agents. It is fail-closed (no wrong execution), but the
scope contract and availability are broken; queued work in unaffected scopes can starve indefinitely
while the barrier exists. Suggested direction (not applied): make the claim query
gate-aware/skip blocked candidates (or catch the trigger per candidate and continue to the next
candidate), with a regression test where the blocked candidate sorts first.

### W356-D2 — account-scoped barrier in a fresh legacy runtime does not block the DB claim; the queued prompt is lost (High)

**Failed test:** `... DEFECT W356-D2: an account-scoped barrier must block the claim in a fresh
legacy runtime, as it does after account normalization (RED)`.

**Expected:** `pause` with `scope: {type:'account', id:'acc_<owner-user-id>'}` denies **both** new
admission and the `queued→running` claim; the queued prompt must stay `queued` while the barrier is
active (as it does after normalized account/membership exists).

**Observed:** fresh default (legacy, auth-unconfigured) runtime:
`shall_accounts` count **0**, `shall_account_memberships` count **0** (this is the normal
bootstrap state before an account-normalizing route runs). After the barrier:

- `POST /request` → 201, `scope.type='account'`, gate `{scope_type:'account', scope_id:'acc_<owner>'}`;
- new prompt admission → 409 `stop/claim-revoked` with `barrierKind:'pause'` (HTTP wrapper sees
  `resolveOwnerAccountId()`'s deterministic `acc_${ownerUserId}` fallback);
- `scheduler.start()` after 250 ms: queued prompt **`cancelled`**, `error:"stop control revoked this
  claim (stop/claim-revoked)"`, `cancel_requested=0`, base worker calls **0**, `tick_failed=0`.

So the trigger did **not** block the claim: the scheduler claimed the row and `wrapPromptWorker`'s
defense-in-depth admission check returned `{status:'cancelled'}`; `#finalize` persisted `cancelled`.
After `AccountMigrationService.ensureAccountForUser(owner)` (one account + one active membership),
the **same** barrier/test keeps the prompt **queued** and logs `tick_failed≈18` (control PASS).

**Exact reading / root cause:**

- `resolveOwnerAccountId()` (`stopControlRuntime.js:249-265`) falls back to `acc_${ownerUserId}`
  when no `shall_accounts` row exists in legacy mode, while `GATE_MATCH`'s account branch
  (`stopControlRuntime.js:120-125`) joins `shall_account_memberships` and requires an **active**
  membership; no row exists yet, so the trigger matches nothing.
- `wrapPromptWorker` (`stopControlRuntime.js:797-846`) denies the already-claimed row and returns
  `cancelled` instead of returning it to the queue; the scheduler finalizes it as cancelled.

**Impact:** in a fresh legacy/default owner runtime (the documented bootstrap-owner contract) an
account-scoped pause/drain/cancel barrier accepts admission denial but fires the DB gate too late:
the first queued prompt is claimed, then permanently cancelled with no work executed. A subsequent
resume cannot recover that prompt. It also contradicts the doc claim that the DB trigger is
"DB-enforced" for all scopes. Suggested direction (not applied): normalize the owner account/membership
(or make the account gate match the deterministic owner account) before accepting an account-scoped
barrier; alternatively resolve the owner account via the same migration path in `requestStop`.

### W356-D3 — task scope keyed by prompt-run id falsely reports Stopped and permits resume while the task is active (High)

**Failed test:** `... DEFECT W356-D3: a task scope keyed by the prompt-run id must not report
Stopped/resumable while the task is still active (RED)`.

**Expected:** either reject a `task` scope id that is not a ledger `taskId` (`prompt:<runId>:<attempt>`)
or model it correctly; in all cases `view.stopped` must be false and resume must be blocked while
the ledger has an active task.

**Observed:** active prompt `pr_…` (worker pending; ledger task `prompt:pr_…:1` active). `POST
/request {kind:'cancel', scope:{type:'task', id:'pr_…'}}` → **201**, changed=true,
`signals=[]` (no cancel signal), gate row `{scope_type:'task', scope_id:'pr_…'}`. Then:

- `GET status`: `display='stopped'`, `label='Stopped'`, **`stopped=true`**, `tasks.total=0`,
  `tasks.active=0`, `resumeBlockers=[]`, while `totals.activeTasks=1` and ledger task is `active`;
- `POST preview-resume`: `allowed=true`;
- `POST resume` with that fresh token → **200** while `prompt_runs.status='running'` and the worker
  promise is still pending; row stays `running`, `cancel_requested=0`.

**Exact reading / root cause:**

- The DB gate `GATE_MATCH` task branch (`stopControlRuntime.js:108-110`) matches
  `g.scope_id = NEW.id OR NEW.work_item_id` (i.e. it treats **prompt/work-item ids** as task scope).
- The pure core `barrierAppliesToTask` (`packages/shall-product/src/stopControl.js:193-197`) and the
  runtime's ledger tasks use `task.taskId = prompt:<runId>:<attempt>` (`taskIdForRun`,
  `stopControlRuntime.js:749-753`). `getView()`'s `_affected()` (`stopControl.js:804-811`) finds no
  task for `scope_id = pr_…`, so `stopped` is computed from zero affected tasks and resume is
  allowed even though `totals.activeTasks=1`.
- The valid convention (`taskId`) works — test 14 passes — but the runtime accepts both identifiers
  and the two layers disagree on what "task" means.

**Impact:** a caller who scopes a cancel to the prompt id (a very natural id from `POST /prompts` and
one the DB gate explicitly honours) is shown **Stopped** with a resumable preview while the worker
still runs. Resume releases the barrier without ever signalling the task. This is a direct
"never show Stopped while unresolved" violation. Suggested direction (not applied): validate the
scope id to the ledger task-id namespace for `task` (or translate prompt id↔latest attempt), and
align the DB gate match.

### W356-D4 — tamper detection is lazy; the first post-tamper claim is claimed+cancelled instead of blocked (Medium)

**Failed test:** `... DEFECT W356-D4: a tampered ledger must be fail-closed at claim time (the first
post-tamper queued prompt must not be cancelled) (RED)`.

**Expected:** with a tampered durable ledger, the DB claim gate is fail-closed before/at claim time;
the first queued prompt stays `queued` (as it does after detection / after restart).

**Observed** (fresh harness; pause requested then fresh resume; durable state exists with
revision>0 and **no active barriers ⇒ empty gate table**; mutate `state.revision += 1` without
recomputing the SHA-256; **do not call any stop-control route/admission**; start the scheduler):
after 300 ms:

- first queued prompt → **`cancelled`**, error `"stop control state failed integrity validation;
  claim was not executed"`, `cancel_requested=0`, base worker **0 calls**;
- gate table now contains `{barrier_id:'__state_corrupt__', scope_type:'global'}`;
- second queued prompt → still `queued`; `GET status` now 503 `stop_control/state_corrupt`.

After an earlier route/admission call the fail-closed gate is installed and the first prompt would
stay queued (test 13 passes; it had an active barrier before tamper). The defect reproduces when no
barrier was active at tamper time and no detection call precedes the scheduler tick.

**Exact reading / root cause:**

- `failClosedGate` is installed only during boot when the row is already corrupt
  (`stopControlRuntime.js:411-413`) or lazily inside `expectHealthy()`
  (`stopControlRuntime.js:430-455`); `persistSnapshot` clears it (`:333`).
- No stop-control route/admission had run after the tamper, so the projection was empty when
  `#claimNext()` claimed row1; `wrapPromptWorker` then called `expectHealthy()`, detected the
  integrity failure, wrote the fail-closed global gate and returned `cancelled` (the row is
  finalized as cancelled, not requeued).

**Impact:** after a tampered ledger the runtime does not execute work (base worker 0 calls — honest
fail-closed on execution), but it loses the first queued prompt as cancelled and does not block the
claim at the DB gate as the workstream claims. It is an availability/integrity-reporting gap; the
suggested direction (not applied) is to verify the persisted ledger before the claim transaction (or
make the scheduler treat a wrapper-revoked claim as requeue/retry, or install a fail-closed sentinel
whenever the projection would be empty).

### W356-O1 — idempotent create replay returns 409 while a pause is active (Low, observation only)

**Test:** `... OBSERVATION W356-O1 ...` (passes as a characterization; not counted as a failed core
criterion).

`POST /api/v1/prompts` with `{commandId:'w356-idem-1'}` first returns 201; replaying the identical
body before any barrier returns **200 `{idempotent:true, id:<same>}`**; after a global pause
barrier, the same replay returns **409 `stop/claim-revoked`** even though no new row is created
(`prompt_runs` count stays 1). The admission wrapper (`wrapPromptQueueOperations`,
`stopControlRuntime.js:708-745`) runs **before** the normal operation's commandId/idempotency
lookup. No new admission occurred, so this does not violate the "deny new admission" rule, but an
idempotent client retry during a pause now receives an error rather than its original result.
Triage only; suggested direction: let the idempotent replay through when the existing row matches.

## 5. What the passing tests actually prove

- **Global pause / workspace pause / project drain** block HTTP admission with 409
  `stop/claim-revoked` (correct `barrierIds`/`barrierKind`) and never insert a prompt row; the
  queued prompt stays `queued` after the active run finishes, worker pending map/calls show no
  claim; the active row has `cancel_requested=0`. A fresh digest-bound resume lets the scheduler
  claim and complete the queued prompt. Pause display stays `paused` and `stopped=false` even after
  active tasks reach 0; drain becomes `stopped=true` only after the active run completes naturally.
- **Agent-scope cancel** signals only the matching active task (`taskId = prompt:<runId>:1`), the
  live worker's ack is auto-recorded (`acknowledged=1`), new agent-A admission is denied while a
  new agent-B prompt is admitted and claimed, and agent-B's task is outside the view scope.
- **Persist-before-signal**: at the real `scheduler.cancel` call (instrumented once) the persisted
  doc already contains the active cancel barrier and the signal row with `emittedAt=null`,
  `emittedAtMs=null`, `ackState='pending'`, and `stop_control_gates` already holds the global gate.
  After the response the same signal has `emittedAt`, `deliveryAttempts=1`, `ackState='acknowledged'`,
  and no duplicate signal. `process.kill` was called 0 times during the request; no
  `child_process`/`process.kill`/`spawn`/`execFile` code exists in `stopControlRuntime.js`.
- **Ack/timeout honesty**: with no live scheduler entry but a running row, the signal stays
  `pending` (`acknowledged=[]`, `pending=1`), at deadline−1 the sweep changes nothing, at deadline
  the sweep sets `timed_out` → view `acknowledgments.unknown=1` and still `stopping`, never
  `Stopped`. An invalid ack state is 400 `stop/invalid-ack-state`; a late owner ack `unsupported`
  returns `late:true` and view `unsupported=1`, still `stopping`; preview is blocked by
  `unresolved_tasks`; only `POST /outcome {outcome:'cancelled'}` makes display `stopped`.
- **Effects**: pending + unknown effects make display `reconciling` and block preview
  (`unresolved_effects`, both `blockingEffectIds`) and resume (409 `stop/resume-blocked`); a
  `completed` effect is listed as irreversible and cannot be reconciled (409
  `stop/effect-not-reconcilable`); reconcile with whitespace evidence is 400 `stop/invalid-input`
  and leaves both unresolved; reconciling one leaves the other blocking; reconciling the second
  restores `stopped=true` and unlocks fresh resume with actor = owner.
- **Reauth**: preview token is 64 hex; missing confirm → 400 `stop/confirmation-required`; missing
  reauth → 400 `stop/reauthorization-required`; all-zeros digest → 409 `stop/reauthorization-stale`;
  grant before stop request → 409 `stop/reauthorization-not-fresh`; expired (clock advanced) → 409
  `stop/reauthorization-expired`; future grant → 409 `stop/reauthorization-invalid`; after a second
  project drain barrier changes state the previous digest → 409 stale; fresh digest resumes both
  active barriers and the spoofed `actor:'spoofed-actor'` is replaced by `bootstrap.owner.id`.
- **Emergency**: 201 changed, global scope, one signal (`ackState=acknowledged`), view `stopping`,
  capabilities false; exactly one `emergency_stops` row (`control=stop_all_managed_execution`,
  scope account/owner, `idempotency_key='stop-control:<barrierId>'`); repeat → 200 idempotent with
  same barrier + same stopId and still one row; the legacy freeze cancels the queued follow-up;
  new admission and retry both 409 `stop/claim-revoked` barrierKind emergency; after the active
  task is cancelled and the pending effect is reconciled, the fresh resume releases the barrier and
  the linked legacy stop (`status='resumed'`, `checkDispatch.allowed=true`), and admission works.
- **Legacy-only emergency**: direct `/api/v1/emergency/stops` blocks new prompt admission and retry
  with 409 `emergency/dispatch-frozen` and blockers; the stop-control ledger has zero active
  barriers (no ledger row created); legacy resume restores admission. This is the one-hold/no-double-
  hold path for an existing EmergencyControlService stop.
- **Restart**: both runtime boots report 67 migrations; restored `GET status` has
  `display='reconciling'`, `stopped=false`, same barrier id, `barrierKinds=['emergency']`, unresolved
  effect `eff-w356-restart`, `tasks.total=1`, `tasks.active=0`, `tasks.cancelled=1`,
  `acknowledgments.acknowledged=1`; snapshot has one task (cancelled), the acknowledged signal and
  the pending effect; admission still 409; gate `global` rebuilt; repeat emergency returns the same
  barrier and same linked stopId with no second `emergency_stops` row; preview blocked by the
  effect; after reconcile `stopped=true`; fresh resume returns `legacyEmergency.resumed` with the
  stopId, DB status `resumed`, `checkDispatch.allowed=true`, admission 201.
- **Tamper after an active barrier**: all nine routes return 503 `stop_control/state_corrupt`
  `corrupt:true`; prompt admission 503 and prompt row count unchanged; gate is only
  `__state_corrupt__/global`; scheduler starts but both queued prompts stay `queued`, base worker
  calls 0 and `scheduler.tick_failed` exists. Reopening the same DB boots fail-closed again: status
  503, gate `__state_corrupt__/global`, scheduler cannot claim, worker calls 0.
- **Auth**: 9/9 routes 401 for signed-out; 9/9 routes 403 `authz/route-not-wired` for the verified
  non-owner (owner-state unchanged); owner status 200, owner pause 201 with barrier actor
  `bootstrap.owner.id` despite a spoofed body actor; non-owner resume 403 and state still paused;
  owner fresh resume 200 with reauthorization actor the owner (spoofed actor overwritten).

## 6. Limits / honesty of this validation

- **FIXTURE_TESTED only.** No live provider/model/network/phone/real IdP; the IdP is the gated
  loopback helper; the scheduler worker is synthetic/gated; the clock is injected; no real OS
  process or pid is used. Missing evidence is not a pass.
- **Defects were not fixed** (no source edits permitted). The four red tests are intentionally in
  the committed file so the failures are machine-visible; the focused run exits 1. Do not report
  this file as all green.
- **Defect scope caveats:** D1 reproduces with the blocked project's candidate selected first
  (same priority/created earlier; the natural order). If project B's candidate would sort before
  A, B could claim first, but the scheduler would still repeatedly fail once B is done; I did not
  claim the reverse ordering. D2 is specific to a fresh legacy runtime before the owner account +
  memberships are normalized; the normalized-account control passes. D3 is an identifier-semantics
  mismatch between the DB `task` gate (prompt id/work_item) and the pure ledger taskId; the valid
  `prompt:<runId>:<attempt>` path passes (test 14). D4 appears when no barrier is active at
  tamper time and the scheduler ticks before any stop-control route/admission detects the tamper.
- **Tamper model**: SHA-256 is unkeyed and tamper-**evident**, not tamper-proof; this validation
  only breaks state without recomputing the digest. Tampering the `stop_control_gates` table
  directly is outside the state envelope and was not tested.
- The tamper test's 503 path confirms the integrity gate; it does not claim an attacker who edits
  the DB and recomputes the SHA-256 is stopped.
- **Scope coverage:** global, workspace, project, agent and task scopes were exercised through the
  real routes and the real DB trigger. Account scope was exercised only in the legacy/new and
  normalized-account scenarios above; a fully auth-configured owner account scope was not separately
  run here. A `task` scope by prompt id is the D3 finding; `work_item_id`, account membership
  hierarchy breadth and cross-host concurrency are not covered.
- **Observations:** O1 is a triage observation, not counted as a failed criterion. The stop-control
  runtime's deliberate `registered=false` fail-open on non-integrity registration bookkeeping faults
  was not exercised (DB persist faults are hard to inject cleanly); only the corrupt-state path
  (which returns cancelled and does not execute) was measured.
- **Full-suite side effect:** the pre-existing `v64-app-bundle-updater` test rewrites the tracked
  `reports/evidence/v64-app-bundle-updater-2026-12-22.json` timestamps; after the runs it was
  restored with `git checkout --` and is not part of this commit.

## 7. Verification (exact commands, from this worktree)

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p009-stop-independent-validation.test.js` | **20 tests · 16 pass · 4 fail · 0 skipped · exit 1** — the 4 fails are exactly W356-D1..D4 |
| `node --test test/v7-p009-stop-runtime.test.js` (cwd `apps/local-runtime`) | **8 tests · 8 pass · 0 fail · exit 0** |
| `node --test test/*.test.js` (cwd `apps/local-runtime`) | **1582 tests · 1525 pass · 4 fail · 53 skipped · exit 1** — only the 4 new red tests fail; side-effect file reverted |
| `npm test` (root, all workspaces) | **3568 tests · 3509 pass · 4 fail · 55 skipped · exit 1** — all 26 workspace summary blocks aggregated; only the 4 new red tests fail; side-effect file reverted |
| `node --check apps/local-runtime/test/v7-p009-stop-independent-validation.test.js` | OK |
| `node scripts/secret-scan.mjs` (after staging the three new files) | **passed — 1598 tracked text files, 0 findings, exit 0** |

**Commit:** scoped to the three new files on this branch (base `ec6a599`); the branch-head SHA is
reported to the Lead in the completion message and is visible in `git log`.

Failure messages (trimmed; full text is in the test file and evidence JSON):

```
W356-D1: before release B status=queued, A status=queued, tick_failed=21, baseCalls=[];
         both claim after release — blocked project A is selected first and #claimNext throws.
W356-D2: account scope id=acc_u_… in fresh legacy runtime: prompt status=cancelled,
         error="stop control revoked this claim (stop/claim-revoked)", tick_failed=0;
         after ensureAccountForUser the control prompt stays queued (tick_failed≈18–20).
W356-D3: task scope id=pr_… accepted; view display=stopped, stopped=true, affectedTasks=0,
         totals.activeTasks=1, preview.allowed=true, resume.status=200, prompt row status=running.
W356-D4: tampered ledger + empty gate table: first prompt status=cancelled (integrity error),
         baseCalls=0, second prompt queued, gates=[__state_corrupt__/global], status route 503.
```

**Bottom line:** the stop-control runtime is substantially implemented and its core ledger
semantics are independently confirmed, but the four open defects above are real failing criteria —
especially W356-D1 (scoped barrier stalls unrelated work), W356-D2 (account scope loses queued
work in a fresh legacy runtime), and W356-D3 (false Stopped + resumable while a task is active).
The Lead should triage/fix these before treating P0-09 as complete.
