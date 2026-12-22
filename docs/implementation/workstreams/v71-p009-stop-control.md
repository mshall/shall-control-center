# V7.1 P0-09 — stop / pause / drain / cancel / emergency control (pure core)

**Status:** **BUILT · FIXTURE_TESTED — pure deterministic module and tests only. NOT WIRED.**
**Branch:** `swarm/v71-p009-stop-control` · **Base:** `64fea9e` · **Worktree:** `.worktrees/worker-294-stop-control`
**Task:** `SW-294/P0-09` · **Timeline tree:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0

**Directive anchors read:** `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` P0-09
(“Precise pause/drain/cancel/emergency stop separation; persist barrier before claims; revoke
future claims; supported cancellation; acknowledgments; reconcile writes; expose still-running
remote; never kill unrelated; never show Stopped while unresolved; timeout/crash/restart/mobile
loss/repeat clicks; safe resume preview”), `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md`
P0-09 / W1-7 evidence text, `docs/implementation/V7_1_ARCHITECTURE_REASSESSMENT.md` §8
(delivery and stop barrier), and the V7-C1-04 / V7-C1-05 rows of
`docs/implementation/V7_REQUIREMENTS_REGISTER.md` (Night Shift stop rules; global emergency stop
across surfaces with reconciliation). Current lifecycle/Night Shift/emergency behaviour read:
`docs/implementation/workstreams/v7-p001-lifecycle.md` §“Stop / revoke / recovery (P0-09 slice)”,
`packages/shall-product/src/nightShift.js` `stop()` / `#persistBeforeSignals`, and
`packages/shall-product/src/emergencyControl.js` header/controls.

> **Evidence label:** FIXTURE_TESTED (pure, in-memory, deterministic; injected clock/persist/
> signal hooks). No runtime wiring, no HTTP route, no UI, no scheduler/queue change, no DB
> migration, no sandbox or provider acknowledgement, no OS process kill. Not MERGED.

## 1. Scope — three NEW files only

| File | Change |
|---|---|
| `packages/shall-product/src/stopControl.js` | **NEW** — pure stop-control state machine/ledger: barrier kinds + scopes, claims/retry admission, cooperative cancel signals, acks, effects + reconciliation, timeout sweep, honest view, safe-resume preview + reauthorization, restart snapshot |
| `packages/shall-product/test/stopControl.test.js` | **NEW** — 18 focused `node:test` tests |
| `docs/implementation/workstreams/v71-p009-stop-control.md` | **NEW** — this handoff |

**No existing file was modified.** No `index.js` export, no `app.js`, no `v3-client.js`, no route,
no scheduler, no Night Shift executor, no `emergencyControl.js`, no `lifecycleRuntime.js`, no
migration or migration registry. Import directly today:

```js
import { createStopController } from '@shall/shall-product/src/stopControl.js';
```

The module imports **only** `node:crypto` (deterministic SHA-256 for the resume-token digest). No
`fs`, no network, no timer, no `process`, no `child_process`, no randomness, no wall clock.

## 2. The four stop levels are distinct

| `requestStop({kind})` | Admission in scope | Active work in scope | Signal | Reached `Stopped` when |
|---|---|---|---|---|
| `pause` | blocked, incl. retries | untouched — keeps running | none | **never** (display stays `paused`; preview may be allowed while tasks are still active) |
| `drain` | blocked, incl. retries | untouched — caller waits for natural completion | none | active tasks in scope = 0 **and** unresolved effects = 0 |
| `cancel` | blocked, incl. retries | one cooperative `cancel_requested` per active task/worker | after persist | active tasks = 0 **and** unresolved effects = 0 |
| `emergency` | blocked for **every** scope | every active task (global), all active barriers superseded | after persist | active tasks = 0 **and** unresolved effects = 0 |

- **Scopes:** `{ type: 'global' }` or `{ type: 'account' | 'workspace' | 'project' | 'agent' | 'task', id }`.
  A task declares `scope: { accountId?, workspaceId?, projectId?, agentId? }`; `task` scope matches
  `taskId`. A barrier applies to a claim when the claim's scope carries that id (only `global` is
  known to be broader than a scoped barrier). `emergency` ignores an input scope and is always global.
- **Duplicate / covered stop is idempotent:** same-or-weaker request while a covering barrier is
  active returns `{ changed:false, idempotent:true }` — no new barrier, no new signal. A stronger
  request on the exact same scope supersedes the weaker barrier (e.g. pause → cancel) and only then
  emits the cancellation signals. `emergency` supersedes all active barriers.
- **Barrier strength:** `pause < drain < cancel < emergency`.

## 3. Public API

```js
import {
  STOP_CONTROL_SCHEMA,            // 'shall.stopControl.state.v1'
  STOP_CONTROL_VERSION,           // 1
  STOP_CONTROL_VIEW_SCHEMA,       // 'shall.stopControl.view.v1'
  STOP_CONTROL_PREVIEW_SCHEMA,    // 'shall.stopControl.resumePreview.v1'
  STOP_KINDS, STOP_KIND_STRENGTH, STOP_SCOPE_TYPES,
  STOP_ACK_STATES, STOP_ACK_INPUT_STATES,
  STOP_TASK_OUTCOMES, STOP_TASK_STATUSES,
  EFFECT_CLASSIFICATIONS, EFFECT_RECONCILIATION_OUTCOMES,
  STOP_DISPLAY_STATES, DEFAULT_ACK_TIMEOUT_MS,
  STOP_CONTROL_CAPABILITIES,      // frozen: killsProcesses:false, signalsOsProcesses:false, …
  StopControlError,               // .code, .message, .details
  StopControlController,
  createStopController,           // (options) => controller
  validateStopState,              // (snapshot) => deep copy (throws stop/invalid-state)
} from './packages/shall-product/src/stopControl.js';
```

### 3.1 `createStopController(options)` / `new StopControlController(options)`

| Option | Required | Meaning |
|---|---|---|
| `clock: () => number` | **yes** | The only time source (milliseconds). A missing/NaN clock throws `stopControl/clock-required` / `stopControl/invalid-clock`. No wall-clock fallback. |
| `persist: (snapshot) => void` | recommended | Synchronous durable barrier store. **Called BEFORE any signal is delivered** and again after emission. Must throw to reject. Snapshot is a deep-frozen JSON-safe copy. |
| `deliverSignal: (signal) => void` | optional | Synchronous cooperative signal transport (the only dispatch surface). Signal is deep-frozen. Without it, the returned signal objects are the dispatch surface (the barrier is still persisted first). |
| `state` | optional | A previously persisted snapshot to restore (restart while stopped / between persist and signal). Validated; restore itself neither persists nor signals. |
| `defaultAckTimeoutMs` | optional | Default 30 000 ms; per-request override via `requestStop({ deadlineMs })`. |

### 3.2 Methods

| Method | Returns (summary) |
|---|---|
| `registerTask({ taskId, workerId, scope, label? })` | Bookkeeping of an **already-active** attempt (`{created, task}`); idempotent for same worker. Does not authorize work. |
| `admitClaim({ scope, retry? })` | Pure decision: `{admitted:true, retry, code:null, barrierIds:[]}` or `{admitted:false, retry, code:'stop/claim-revoked', barrierIds, barrierKind, reason}`. Same result for new claims and retries. |
| `admitRetry({ scope })` | Alias of `admitClaim` with `retry:true`. |
| `requestStop({ kind, scope, actor, reason?, deadlineMs? })` | `{changed, idempotent, barrier, barrierId, signals, at, atMs}`. Persists the barrier **before** delivering any signal. |
| `deliverPendingSignals()` | Retries signals that were persisted but not emitted (crash between persist and send, or transport threw). Persists the barrier first; reuses the same `signalId`. |
| `recordAck({ taskId, workerId, state, signalId?, note? })` | Per task/worker ack; `state ∈ acknowledged / unsupported / still_running / unknown`. Late ack after timeout is accepted (`late:true`). Wrong worker → `stop/worker-mismatch`. No `signalId` = acknowledge all unresolved signals for that task. |
| `reportTaskOutcome({ taskId, outcome, workerId? })` | Terminal `completed / failed / cancelled`. Idempotent for the same outcome; earlier outcomes are immovable. |
| `recordEffect({ effectId, taskId, classification, workerId?, label? })` | Side-effect ledger: `none / completed / pending / unknown`. Completed = irreversible and resolved. Duplicate same payload is idempotent. |
| `reconcileEffect({ effectId, outcome, actor, evidence })` | Resolve `pending`/`unknown` to `applied / not_applied / compensated` with an explicit evidence string. Refuses `completed`/`none` (`stop/effect-not-reconcilable`) — completed effects are never reversed. |
| `sweepTimeouts()` | Call on an interval / tick. Pending signals with `deadlineAtMs <= now` become `timed_out` (view class **unknown**). Idempotent; no persist when nothing changed. |
| `getView()` | Derived, never-mutating view: `display`, `label`, `stopped`, per-task ack classes, effect classes, unresolved ids, `canResume`, `resumeBlockers`, totals, capabilities. |
| `previewResume({ barrierId? })` | Non-mutating safe-resume preview: `allowed`, `blockers`, `resumeToken`, `stateRevision`, `irreversibleEffectIds`, `reversesCompletedEffects:false`, `restartsCancelledWork:false`, required steps. |
| `resume({ confirm:true, reauthorization, barrierId? })` | Releases the active barrier(s); returns `{resumed, releasedBarrierIds, reauthorization, revision, restartsCancelledWork:false}`. |
| `snapshot()` / `persistenceEnvelope()` | JSON-safe deep copy of the durable state / `{at, atMs, state}` envelope for the caller's persistence layer. |

## 4. Durable ordering (the core invariant)

Every mutation follows `persist(next) -> state = next -> dispatch -> persist(after)`:

1. **Build** the next state (barrier active, `signaledAt:null`, signal rows `emittedAt:null`).
2. **`persist(snapshot)`** — the barrier is durable on disk (caller store) *before* any worker is told anything.
3. **Only then** call `deliverSignal(signal)` (addressed `{taskId, workerId}`, never a pid).
4. **`persist(snapshot)` again** with `emittedAt`, and `barrier.signaledAt` when every signal of that barrier was emitted.

- If `persist` throws: **state is unchanged, no signal is delivered**; retry `requestStop` succeeds with the same deterministic ids.
- If `deliverSignal` throws: the signal stays `emittedAt:null` with `deliveryError`; `deliverPendingSignals()` persists first and retries the **same** `signalId` (workers must dedupe on id).
- After a crash between step 2 and 3, restore `state` and call `deliverPendingSignals()`; `getView()` is already `stopping`, admission is already blocked.

## 5. Honest view — `Stopped` is never shown while effects are unresolved

`display` is derived (not stored) from the active barriers + affected tasks/effects:

| Condition | `display` | `stopped` |
|---|---|---|
| no active barrier | `active` | false |
| only `pause` barrier(s) | `paused` | false |
| `drain`: active tasks in scope and/or unresolved effects | `draining` | false |
| `drain`: none active, no unresolved effects | `stopped` | **true** |
| `cancel` / `emergency`: any active task in scope | `stopping` | false |
| `cancel` / `emergency`: no active task, unresolved effect(s) | `reconciling` | false |
| `cancel` / `emergency`: no active task, no unresolved effect | `stopped` | **true** |

- **Unresolved effect** = `classification` `pending` or `unknown` **and** `reconciliation == null`.
  `none` and `completed` are resolved.
- A timeout (`sweepTimeouts`) sets `ackState:'timed_out'`; the view classifies that task's
  acknowledgement as **unknown**. Timeout never marks a task terminal and never yields `Stopped`.
- An acknowledged ack alone does not stop a task: `reportTaskOutcome` is still required. A
  `unsupported` or `still_running` ack keeps the task active, so the view stays `stopping`.
- `acknowledgments` counts per task by its latest signal: `pending`, `acknowledged`,
  `unsupported`, `stillRunning`, `unknown`. `unresolvedAckTaskIds` lists active tasks whose
  latest ack class is not `acknowledged`; `unresolvedWorkerIds` lists their workers.
- `effects` counts: `unresolved` = pending + unknown (un-reconciled), plus `completed`, `none`,
  `reconciled`. `unresolvedTaskIds` = active tasks in scope; `totals` covers the whole ledger.
- The view reports `capabilities` (`killsProcesses:false`, `signalsOsProcesses:false`, …).

## 6. Safe resume: preview → reconcile → explicit reauthorization

`previewResume({ barrierId? })` never mutates state. It returns:

```js
{
  schema: 'shall.stopControl.resumePreview.v1', allowed, activeBarrierIds, barrierKinds,
  blockers: [{ code: 'unresolved_tasks', taskIds } | { code:'unresolved_effects', effectIds } | {code:'no_active_barrier'}],
  blockingTaskIds, blockingEffectIds, unresolvedTaskIds, unresolvedEffectIds,
  irreversibleEffectIds, reversesCompletedEffects: false, restartsCancelledWork: false,
  resumeToken,          // sha256 over active barrier ids + stateRevision + blocker codes
  stateRevision, requirements: [{code:'explicit_confirmation'}, {code:'fresh_reauthorization'}]
}
```

Blockers:

- `unresolved_tasks`: for `drain` / `cancel` / `emergency`, every active task in the barrier scope
  must be terminal first. **A `pause` does not block on active tasks** (a pause is an admission
  hold, not a drain), so its preview may be allowed while work is still running.
- `unresolved_effects`: for `drain` / `cancel` / `emergency`, every `pending` or `unknown` effect
  on a task in scope blocks. For `pause`, `unknown` effects always block, and a `pending` effect
  blocks once its task is terminal (in-flight effects of still-running tasks are expected).
- `resume` requires `{ confirm: true }` (strict boolean) **and** a
  `reauthorization: { id, actor, grantedAt, expiresAt?, digest }` record where:
  - `digest === preview.resumeToken` (the **current** preview — any state change bumps
    `revision` and invalidates older tokens: `stop/reauthorization-stale`);
  - `grantedAt >=` the latest stop request time (`stop/reauthorization-not-fresh`), `grantedAt <= now`,
    `expiresAt > grantedAt`, and `now < expiresAt` when supplied (`stop/reauthorization-expired`).
- On success barrier(s) become `released` (with `release` audit: actor, reauthorization id, digest).
  **Resume only lifts the barrier**: it never restarts cancelled work, never touches a completed
  effect, never re-signals, never clears task history.
- `resume` while blockers remain throws `stop/resume-blocked` with the blocker details, before any
  mutation. Missing confirm → `stop/confirmation-required`; missing record →
  `stop/reauthorization-required`.

> The reauthorization record is caller-attested evidence (id/actor/digest/times). This pure core
> binds it to the exact reconciled state; it does not authenticate the actor — the runtime that
> exposes it must derive the actor from its authenticated session and persist the record.

## 7. Error codes (all `StopControlError`)

`stop/invalid-input`, `stop/invalid-kind`, `stop/invalid-scope`, `stop/invalid-state`,
`stop/invalid-outcome`, `stop/invalid-ack-state`, `stop/invalid-effect`, `stop/invalid-reconciliation`,
`stop/task-exists`, `stop/task-not-found`, `stop/task-already-terminal`, `stop/worker-mismatch`,
`stop/signal-not-found`, `stop/signal-already-acknowledged`, `stop/no-pending-signal`,
`stop/effect-conflict`, `stop/effect-not-found`, `stop/effect-already-reconciled`,
`stop/effect-not-reconcilable`, `stop/confirmation-required`, `stop/resume-blocked`,
`stop/reauthorization-required`, `stop/reauthorization-stale`, `stop/reauthorization-not-fresh`,
`stop/reauthorization-invalid`, `stop/reauthorization-expired`, `stop/barrier-not-found`,
`stopControl/clock-required`, `stopControl/invalid-clock`, `stopControl/invalid-options`.

## 8. Tests (18, `node:test`, injected clock; no real time, fs or network)

```
pause blocks new admission/retries but leaves active work and its effects untouched
duplicate pause is idempotent; a stronger cancel supersedes the pause and signals once
drain blocks admission, sends no signal, and becomes Stopped only after active work ends
cancel signals only active tasks in its scope, rejected claims stay rejected
cancel only stops being "Stopped" after ack, outcome, and effect reconciliation
acknowledgement classification covers unsupported, still-running and unknown timeout
emergency is global: supersedes every barrier, signals every active task, blocks every scope
the barrier is persisted BEFORE any signal; snapshot already has active barrier + pending signal
a throwing persist aborts before any signal and leaves state unchanged; retry works
a throwing signal transport keeps the signal pending and deliverPendingSignals retries the same id after persisting
restart between barrier persist and signal delivery: state restores, only pending signal is delivered
completed (irreversible) effects are never reversed and do not block Stopped
resume requires confirm, a fresh reauthorization and the CURRENT preview digest
previewResume is side-effect free and deterministic
restart while stopped restores the barrier, blocks admission and still needs fresh reauth
no unrelated process is addressed: signals are worker-addressed only and have no pid
invalid input is rejected explicitly and an injected clock is mandatory
state/constants are stable and view stays inside the declared display set
```

Evidence labels: **FIXTURE_TESTED** only — pure-core in-memory fixtures, injected clock/seams.

### Verification run (2026-12-23, Node v24.15.0, this worktree)

| Command | Result |
|---|---|
| `node --test packages/shall-product/test/stopControl.test.js` | **18 tests / 18 pass / 0 fail / 0 skipped** |
| `node --test packages/shall-product/test/*.test.js` (package suite) | **841 tests / 841 pass / 0 fail / 0 skipped** |
| `npm test` (root, 26 workspaces) | **exit 0 — 2808 tests / 2761 pass / 0 fail / 47 skipped** (opt-in live gates unchanged) |
| `npm run secret-scan` | **passed — 1430 tracked/untracked tree text files, 0 findings** (includes these 3 new files) |
| `node --check packages/shall-product/src/stopControl.js` | OK |

> Full-suite side effect (reverted): the existing `v64-app-bundle-updater` test rewrites the
> tracked `reports/evidence/v64-app-bundle-updater-2026-12-22.json` timestamps. That file was
> restored with `git checkout --` and is **not** part of this workstream's commit.

## 9. Limits (explicitly NOT delivered here)

- **Pure core only, NOT wired.** No runtime route, scheduler hook, prompt worker, Night Shift
  executor, emergency service, DB table/migration, UI or `index.js` export. Existing paths do not
  consult this ledger until a later runtime workstream persists its snapshots and calls it at
  admission/claim/cancel boundaries.
- **Persistence is a caller hook.** No file/DB write here; durability ordering is guaranteed only
  if the caller's `persist` is truly durable before returning. No tamper-evident seal or hash chain
  is added (caller's store concern); `validateStopState` checks shape, not authenticity.
- **Cooperative cancellation only.** No OS process kill, no signal to a pid, no sandbox escape,
  no forced termination. `unsupported` / `still_running` / timed-out workers leave work active and
  the view honestly not `Stopped`. `still_running`/`unsupported` are worker reports (or timeouts
  classified unknown), not independent probes.
- **No automatic timeout execution.** Callers must call `sweepTimeouts()`; there is no internal
  timer (clock is injected). Timeouts never auto-reconcile or auto-stop.
- **Reauthorization is caller-attested.** Digest binding, freshness and expiry are enforced; actor
  authentication belongs to the runtime. No cryptographic signature/passkey.
- **Effects are declared by callers/workers.** The core does not discover provider-side writes or
  reconcile them; `reconcileEffect` requires an explicit evidence string and outcome. It does not
  verify evidence. `pending` writes need an explicit outcome (`applied` / `not_applied` /
  `compensated`), never assumed zero.
- **Scope semantics:** only exact scope + `global` coverage are modelled. There is no real
  account→workspace→project hierarchy resolution; a task must carry matching scope ids. `task`
  scope matches `taskId` locally.
- **Ack model:** an acknowledged ack does not itself mark the task terminal; a separate
  `reportTaskOutcome` is required. Ack is one-shot per signal (`signal-already-acknowledged` on a
  duplicate for an already acknowledged signal without pending fallback).
- **Restart:** restores the ledger snapshot only; it does not re-query workers or provider
  receipts. Caller must persist `snapshot()`/`persistenceEnvelope()` through its own store and
  call `deliverPendingSignals()` after restore when a barrier was persisted but not signalled.
- **No real cross-process / cross-host coordination**, no mobile transport, no live UI rendering
  of `display`/`label`, no full P0-09 runtime acceptance. Directive P0-09 remains **Pending**
  until the runtime integrates this core and proves it on the real lifecycle, Night Shift and
  emergency paths.
