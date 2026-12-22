# V7.1 P0-09 — stop / pause / drain / cancel / emergency runtime wiring

**Status:** **BUILT · FIXTURE_TESTED — pure core now wired into the local runtime. NOT MERGED.**
**Branch:** `swarm/v71-p009-stop-runtime` · **Base:** `07797f9` · **Worktree:** `.worktrees/worker-312-stop-runtime`
**Task:** `SW-312/P0-09` · **Timeline tree:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0

**Governing text read:** `documents/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` P0-09
(“Precise pause/drain/cancel/emergency stop separation; persist barrier before claims; revoke
future claims; supported cancellation; acknowledgments; reconcile writes; expose still-running
remote; never kill unrelated; never show Stopped while unresolved; timeout/crash/restart/mobile
loss/repeat clicks; safe resume preview”), `V7_1_AUTHORITATIVE_CROSSWALK.md` P0-09 / W1-7,
`V7_1_ARCHITECTURE_REASSESSMENT.md` §8, `V7_REQUIREMENTS_REGISTER.md` V7-C1-04 / V7-C1-05, the
merged pure-core handoff `docs/implementation/workstreams/v71-p009-stop-control.md`, and the
current `app.js` emergency / lifecycle / Night Shift / scheduler paths plus the existing
`EmergencyControlService` freeze.

> **Evidence label:** FIXTURE_TESTED. Temp SQLite file through all 67 migrations, temp dataDir,
> gated loopback IdP (auth case), injected fixed clock, deterministic gated prompt worker. No real
> provider/model/network call, no OS process kill, no real remote effect. Existing emergency,
> lifecycle, Night Shift and queue/Goal suites re-run green.

## 1. Scope — four files only

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | **modified** — imports the runtime; creates `v7StopControl` after the scheduler; wraps the scheduler worker (outermost); wraps prompt-queue `createPrompt`/`retryPrompt` admission; registers the nine owner routes; links a stop-control `emergency` barrier to ONE existing `EmergencyControlService` stop; exports `v7StopControl` |
| `apps/local-runtime/src/stopControlRuntime.js` | **NEW** — durable SHA-256 tamper-evident state around the pure `StopControlController`; additive `stop_control_gates` projection + `prompt_runs` BEFORE INSERT/UPDATE claim triggers; cooperative `scheduler.cancel` transport; task registration / real outcome reporting; admission checks; owner operations |
| `apps/local-runtime/test/v7-p009-stop-runtime.test.js` | **NEW** — 8 focused runtime `node:test` tests (pause; emergency; persist-before-signal; ack/timeout; restart + stale preview/resume; tamper; legacy emergency admission; owner auth) |
| `docs/implementation/workstreams/v7-p009-stop-runtime.md` | **NEW** — this handoff |

**No migration, no `v3-client.js`, no change to the pure core, scheduler, lifecycle, Night Shift
executor or `EmergencyControlService`.** Durable state lives in the existing `workforce_settings`
KV table key **`v7.stopControl.state.v1`**.

No new opt-in feature flag: the routes are always mounted and only create a barrier when the owner
asks. With no active barrier the gate table is empty, the triggers never fire, admission is
`admitted:true`, and no existing flow changes. All existing flags are unchanged.

## 2. Persistence — one workforce_settings row, SHA-256 tamper-evident

```
workforce_settings.key   = 'v7.stopControl.state.v1'
value_json = {
  schema: 'shall.v7.stopControlRuntime.state.v1',
  version: 1,
  updatedAt: '<ISO clock from v7Now>',
  state: <StopControlController.snapshot() exactly>,
  integrity: 'sha256:<hex over canonical sorted-key JSON of the other four fields>>'
}
```

- Canonical (sorted-key) `stableStringify` digest; **no secret key** — it detects accidental or
  unsophisticated tampering, not an attacker who recomputes the SHA-256.
- A malformed / wrong-schema / bad-integrity / shape-invalid row is **corrupt**:
  every stop-control route answers **503** `stop_control/state_corrupt` (`corrupt:true`), admission
  answers 503, and a fail-closed global gate row is installed so the scheduler claim stays blocked.
- `expectHealthy()` re-reads the row on every operation: corrupt, missing, or a revision/doc that
  diverges from the live ledger all fail closed (state is never silently reset to empty).
- `persist(snapshot)` is the pure controller's persistence hook. It writes the state row AND
  rebuilds `stop_control_gates` in the **same `BEGIN IMMEDIATE` transaction**; a thrown write
  rejects the mutation before the controller changes its in-memory state or emits any signal
  (pure-core ordering). `deliverSignal` runs only after this commit.
- **Restart:** boot verifies the row, restores `state` through `validateStopState`, rebuilds
  `stop_control_gates` from the restored active barriers, and re-delivers any persisted-but-unsent
  signal (same signal id, persist first) via `deliverPendingSignals()`. A missing row with
  revision>0 is treated as corrupt (fail closed).
- Clock: only the injected `v7Now` (`now` option) — no wall-clock fallback.

## 3. DB claim gate — unmodified `DurablePromptScheduler`

Runtime-additive schema (idempotent, no migration, no existing table altered):

```sql
CREATE TABLE stop_control_gates (barrier_id PRIMARY KEY, kind, scope_type, scope_id);
CREATE TRIGGER trg_stop_control_prompt_insert_v1 BEFORE INSERT ON prompt_runs
  WHEN <a gate row covers NEW> BEGIN SELECT RAISE(ABORT,'stop control barrier active'); END;
CREATE TRIGGER trg_stop_control_prompt_claim_v1 BEFORE UPDATE OF status ON prompt_runs
  WHEN NEW.status='running' AND OLD.status<>'running' AND <covers NEW>
  BEGIN SELECT RAISE(ABORT,'stop control barrier active'); END;
```

- Gate rows are a projection of **active** barriers only (`global`, `account`, `workspace`,
  `project`, `agent`, `task`), matched against `NEW.project_id`, the project's workspace, prompt
  `id` / `work_item_id`, `context_json.agentId` / `metadata_json.agentId` (+ assigned agent), and
  account membership. Rebuilt on every persist, cleared when the barrier is released/superseded.
- A **new prompt row** cannot be inserted while a barrier covers it; a **queued → running claim**
  cannot happen either. This is DB-enforced, so an unmodified scheduler tick that throws is caught
  and retried on the next poll (`scheduler.tick_failed` audit), never crashing the process.
- Same pattern as the existing `EmergencyControlService` dispatch-gate triggers; the two sets are
  independent and compatible (see §5).

## 4. Tasks, signals, acks, outcomes, effects

- **Task identity**: `prompt:<promptRunId>:<attempt>`, `workerId = 'local-runtime'` (constant).
  Every claimed prompt is registered by the **outermost** scheduler worker wrapper before the
  real worker runs; its **real** outcome is reported after it returns.
  - `completed` → `completed`; `cancelled` / aborted (non-shutdown) → `cancelled`;
    `failed` / `blocked` → `failed`; `shutdown` / `lease-lost` → no terminal outcome (attempt is
    requeued, task stays active); `cancel_requested=1` on the row forces `cancelled` even if the
    worker returned a stale success (matches `scheduler.#finalize`).
  - `waiting` / `queued` / `paused` worker returns leave the task active for the next attempt.
- **Cooperative signal only**: `deliverSignal` calls
  `scheduler.cancel(promptRunId, 'stop-control:<signalKind>:<barrierId>')`. That sets the persisted
  `prompt_runs.cancel_requested` flag + reason and aborts the in-process worker's
  `AbortController`; there is **no pid, no `child_process`, no kill**. Lifecycle prompts and
  Night Shift prompts are ordinary `prompt_runs` claimed by the same scheduler, so the same signal
  reaches their worker chain (`lifecycleRuntime` prompt link; `NightShiftExecutor.wrapWorker`
  leaves a cancelled attempt `in_flight` for owner reconciliation — never a fake completion).
  A signal is addressed only by `taskId`/`workerId`.
- **No fake ack**: after a request the runtime calls `recordAck({state:'acknowledged'})` for a
  signal **only** when the live scheduler accepted `cancel` for a currently active in-process
  worker (`scheduler.active.has(promptRunId)`, `changed:true`). If no live worker observed it
  (e.g. after restart, or the entry is gone) the signal stays **pending** for the explicit owner
  `POST /ack` route; `unsupported`, `still_running`, `unknown`, and timeout are honest classes.
  `sweep` turns overdue pending signals into `timed_out` (view class `unknown`) — never Stopped.
- **Owner routes** derive `workerId` from the registered task (never from the body); the
  authenticated owner actor is server-derived and is used for `request.actor`,
  `reconcile.actor` and `resume.reauthorization.actor`.
- **Effects**: callers/owners declare them (`POST /effect`: `none|completed|pending|unknown`);
  `POST /reconcile` resolves a `pending`/`unknown` effect with a non-empty explicit evidence
  string and `applied|not_applied|compensated`. The runtime never discovers or auto-reconciles a
  provider write; `completed` is irreversible and not reconcilable. `Stopped` (`view.stopped`) is
  true only when the pure controller's view says so: cancel/emergency with zero active tasks and
  zero unresolved (pending/unknown, un-reconciled) effects; drain only after active tasks = 0.
  Status returns the derived view verbatim — no runtime path synthesises `Stopped`.

## 5. Existing EmergencyControlService — ONE hold, no conflicting double hold

- `EmergencyControlService` remains the existing **stop flag** (its `emergency_stops` /
  `emergency_freeze_scopes` rows + dispatch-gate triggers). The stop-control ledger never replaces
  it and never duplicates it as a second independent emergency freeze.
- A stop-control **`emergency`** request additionally creates exactly **one linked legacy stop**:
  `control:'stop_all_managed_execution'`, `scope:{type:'account', id: principal.accountId}`,
  `idempotencyKey:'stop-control:<barrierId>'`. Repeated requests return the same linked stop
  (`legacyEmergency.stopId` / `idempotent:true`). This is the one hold: ledger barrier ↔ linked
  stop flag bound by the deterministic idempotency key.
- On a successful stop-control **resume** (the ledger has already enforced all task + unresolved
  effect blockers), each released barrier's linked emergency stop is resumed with
  `force:true` and the freeze is lifted. `legacyEmergency.resumed` lists the stop ids;
  `warnings` lists any release failure. If the legacy request fails the ledger barrier still
  blocks via its own gate (fail closed) and `legacyEmergency` carries the error object.
- **Admission also checks the existing freeze** (`EmergencyControlService.checkDispatch`) in
  `admitClaim`: a stop-control pause/drain/cancel/emergency barrier denies via the ledger; an
  active legacy **stop** control (e.g. `stop_all_managed_execution`, `stop_current_task`,
  `stop_agent`) also denies new prompt create / retry with 409 `emergency/dispatch-frozen`.
  Legacy **pause** controls (`pause_workspace`, `pause_all_authorized_jobs`) keep their documented
  semantics: queued prompts are preserved and new queued admission is still allowed; the claim
  trigger already blocks dispatch. This preserves the existing remote-wiring test
  (`pause_workspace` then create a queued prompt) while a stop-control emergency barrier blocks
  admission/retry/claim.
- Limits: a legacy emergency stop created directly via `/api/v1/emergency/stops` is not mirrored
  into the ledger (status stays `active`; admission still checks it). The legacy routes can be
  resumed directly — that lifts only the legacy freeze, not a stop-control ledger barrier.
  Only stop-control-created emergency holds are released by stop-control resume.

## 6. Owner routes (all instance-owner-only through the central auth gate)

Signed-out → **401** (central gate). Signed-in non-owner → **403** `authz/route-not-wired`.
Unconfigured legacy auth keeps the bootstrap-owner local contract. Handlers re-derive the owner
from the session; a body `actor` is ignored/overwritten. All routes answer **503**
`stop_control/state_corrupt` when persisted state fails integrity/shape.

| Route | Body | Result |
|---|---|---|
| `GET /api/v1/v7/stop-control/status` | — | derived view (top-level fields, and `.view`): `display`, `label`, `stopped`, active barriers, tasks, acknowledgments, effects, unresolved ids, canResume, resumeBlockers, capabilities, totals + `stateKey`/`stateSchema`/`statusSchema`/`workerId`/`integrity` |
| `POST /api/v1/v7/stop-control/request` | `{kind:'pause'|'drain'|'cancel'|'emergency', scope?, reason?, deadlineMs?}` | 201 changed / 200 idempotent: `{changed,idempotent,barrier,barrierId,signals,acknowledged,at,atMs,view,legacyEmergency?}` |
| `POST /api/v1/v7/stop-control/ack` | `{taskId, state:'acknowledged'|'unsupported'|'still_running'|'unknown', signalId?, note?}` | ack result + view (`late` when after a timeout) |
| `POST /api/v1/v7/stop-control/outcome` | `{taskId, outcome:'completed'|'failed'|'cancelled'}` | outcome result + view |
| `POST /api/v1/v7/stop-control/effect` | `{effectId, taskId, classification:'none'|'completed'|'pending'|'unknown', label?}` | effect result + view |
| `POST /api/v1/v7/stop-control/reconcile` | `{effectId, outcome:'applied'|'not_applied'|'compensated', evidence}` | reconciled effect (actor = owner) + view |
| `POST /api/v1/v7/stop-control/sweep` | `{}` | `{changed,timedOutSignalIds,deliveredSignals,acknowledged,view}` (also retries pending signals, persisting first) |
| `POST /api/v1/v7/stop-control/preview-resume` | `{barrierId?}` | non-mutating preview: `allowed`, `blockers`, `resumeToken` (SHA-256), `stateRevision`, irreversible/blocking ids, requirements |
| `POST /api/v1/v7/stop-control/resume` | `{confirm:true, barrierId?, reauthorization:{id, grantedAt, expiresAt?, digest}, previewDigest?, reason?}` | released barrier(s) + `reauthorization` + `view` + `legacyEmergency:{resumed,warnings}` |

- `resume` requires `confirm === true`, a reauthorization record whose `digest` equals the
  **current** preview `resumeToken`, `grantedAt >= latest barrier requestedAtMs`, `grantedAt <=
  now`, `expiresAt > grantedAt` and `now < expiresAt`. Old digest after any state change →
  409 `stop/reauthorization-stale`; pre-stop grant → 409 `stop/reauthorization-not-fresh`;
  expired → 409 `stop/reauthorization-expired`; blockers → 409 `stop/resume-blocked`; missing
  record → 400 `stop/reauthorization-required`; missing confirm → 400
  `stop/confirmation-required`. `actor` is the server-derived owner; `grantedAt`/`expiresAt` accept
  epoch ms or ISO strings (normalised to ms). Resume never restarts the cancelled work nor
  reverses completed effects.
- Error status mapping is `v7StopControlErrorStatus`: 404 for *-not-found; 409 for stale/blocked/
  already-terminal/conflict; 400 for invalid input / missing confirmation; 503 for corrupt state.
- Unknown fields in `request`/`resume` bodies are rejected with 400 (`stop/invalid-input`) to keep
  the contract strict; `request` accepts only kind/scope/reason/deadlineMs.

## 7. Tests (8, `node:test`, injected clock, temp SQLite through 67 migrations)

```
pause blocks new admission and claims while the active run keeps going; fresh digest-bound resume releases
emergency blocks admission and retry, cancels through the real scheduler, tracks acks, links ONE existing
  emergency stop, and never shows Stopped while an effect is unresolved
the durable barrier is written BEFORE scheduler.cancel delivers any cooperative signal
an undelivered-to-live-worker signal stays pending; timeout is unknown and owner ack is explicit
restart restores the durable ledger; stale preview/resume is denied; fresh digest-bound reauth resumes
  and releases the linked emergency stop
a tampered durable state answers 503 on every route and fails prompt admission closed
admission consults the existing EmergencyControlService freeze (no second hold) and a legacy emergency
  stop blocks admission + retry
stop-control routes are instance-owner-only (401 signed-out, 403 signed-in non-owner, owner 200/201)
```

These prove: request pause blocks a new claim while the active run finishes untouched; emergency
rejects admission + retry and sets `cancel_requested`/aborts via `scheduler.cancel` without a kill;
ack tracking (auto ack only for a live worker; timeout → unknown; late owner ack; explicit outcome);
persist-before-signal at the real `scheduler.cancel` boundary; restart with rebuilt gate + restored
tasks/acks/unresolved effect; unresolved effect blocks `Stopped`/resume until `reconcile`; stale
preview/resume denied; tamper 503; owner auth.

### Verification

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-p009-stop-runtime.test.js` | **8 tests / 8 pass / 0 fail / 0 skipped** |
| local-runtime full `node --test test/*.test.js` | **1394 tests / 1348 pass / 0 fail / 46 skipped** |
| root `npm test` (26 workspaces, Node v24.15.0) | **exit 0 — 2984 tests / 2936 pass / 0 fail / 48 skipped** |
| `npm run secret-scan` | **passed — 1474 tracked text files, 0 findings** |
| `node --check apps/local-runtime/src/app.js apps/local-runtime/src/stopControlRuntime.js` | OK |

> Full-suite side effect (reverted, not committed): the existing
> `v64-app-bundle-updater` test rewrites the tracked
> `reports/evidence/v64-app-bundle-updater-2026-12-22.json` timestamps; it was restored with
> `git checkout --` and is not part of this workstream's commit.

## 8. Flags

- **No new env flag / createApp option.** The runtime is always mounted and inert while no barrier
  exists. All existing flags (`SHALL_V7_EXECUTION_POLICY`, `SHALL_V7_UNIFIED_SPENDING`,
  `SHALL_V7_EGRESS_ENFORCEMENT`, `SHALL_NIGHT_SHIFT_EXECUTOR`, …) are untouched and independent.
- `runtime.v7StopControl` is exported from `createApp` (like `v7Policy`/`v7Egress`) for tests and
  diagnostics only.

## 9. Limits (explicitly NOT delivered here)

- **No UI / mobile surface**; no native menu; no browser rendering of `display`/`label`. Only the
  owner HTTP API + durable ledger.
- **Cooperative only**: no OS process kill, no pid, no signal to a pid, no sandbox escape, no
  forced termination. `unsupported`/`still_running`/timeout leave the task active and the view not
  `Stopped`. Cancellation reaches lifecycle/Night Shift prompts because they are ordinary
  `prompt_runs` through the same scheduler worker chain; there is no separate Night Shift
  session-level stop call from a stop-control barrier (the Night Shift controller leaves a
  cancelled attempt in_flight for explicit owner reconciliation).
- **No background timer**: callers must call `POST .../sweep` (or an operation) to promote overdue
  pending signals to timed_out; nothing auto-reconciles or auto-stops.
- **Single-process SQLite**: one ledger row, one writer, no cross-host/remote coordination; no
  locking protocol beyond SQLite transactions. A second runtime process sharing the DB is not a
  supported concurrent writer.
- **Reauthorization is owner-attested**, not a password/passkey re-auth: the runtime binds the
  digest/freshness/expiry and derives the actor from the owner session; there is no cryptographic
  signature nor a separate re-authentication ceremony.
- **SHA-256 integrity is unkeyed** (tamper-evident, not tamper-proof): anyone who can rewrite the
  DB row and recompute the digest is not stopped. Tamper of the gate table itself is outside the
  state-integrity envelope (DB file access is already fully trusted in this local runtime).
- **Effects are caller-declared**: provider writes are never discovered automatically; the
  runtime cannot prove a `not_applied` claim and only stores the owner's evidence string.
- **No ledger pruning**: every claimed prompt attempt is registered as a task (needed so a
  later barrier knows what is active), so the durable state row grows with prompt history;
  there is no retention/compaction yet and no separate index/query surface beyond the view.
- **Scope hierarchy is exact-scope + global only** (pure-core contract): account/workspace/project/
  agent/task ids must match the derived task scope; no transitive org hierarchy resolution.
- A stop-control `emergency` request creates an account-wide existing emergency stop; creating it
  can fail (no manageable workspace) — the ledger barrier and its DB gate still block. A legacy
  emergency stop created directly via `/api/v1/emergency/stops` is not mirrored in the ledger; a
  stop-control barrier is not released by a direct legacy resume.
- Existing legacy pause controls still allow creating queued prompts (dispatch is blocked); only
  stop-type legacy controls block new prompt admission/retry.
- No real external provider/host/phone/live-IdP proof; evidence is FIXTURE_TESTED with temp SQLite,
  gated loopback IdP, injected clock and deterministic worker.

**Directive P0-09 remains Partial** until the integration is merged and the broader acceptance
(real provider/lifecycle/Night Shift/emergency integration, UI/mobile surfaces, live proof) is
completed.
