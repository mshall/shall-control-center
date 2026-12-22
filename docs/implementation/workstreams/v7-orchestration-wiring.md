# V7 D1 / C1 — Mission Control, morning report and Night Shift runtime wiring

**Status:** BUILT · TESTED — owner-authenticated runtime routes and durable
Night Shift controller state over the canonical SQLite store. **No executor,
no real dispatch, no process kill, no scheduler timer, no native notification
delivery and no Mission Control UI were wired in this slice.**
**Branch:** `swarm/v7-mission-nightshift-wiring` · **Base:** `6e61359`
**Worktree:** `.worktrees/worker-223-mission-wire`
**As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0
**Timeline:** tree-5b69afa374319480 · task `d1-mission-control` (D1) and
`c1-budgets-approvals` (C1)

## 1. Scope

| File | Change |
|---|---|
| `apps/local-runtime/src/v7Orchestration.js` | NEW — owner-scoped Mission Control/morning-report snapshot collector + durable Night Shift controller store |
| `apps/local-runtime/src/app.js` | `createV7Orchestration(...)`, 3 GET + 7 POST owner routes, `v7Orchestration` export, two additive createApp seams |
| `apps/local-runtime/test/v7-orchestration-wiring.test.js` | NEW — 4 tests: real-row Mission Control/morning report, loopback-IdP auth/isolation, Night Shift preview/start/approval/expiry, restart reconciliation/stop-before-signal/resume/tamper |
| `docs/implementation/workstreams/v7-orchestration-wiring.md` | This handoff |

No migration, package export, v3-client/style, pure module or test outside this
list was changed. No dependency was added. 67 migrations remain.

Two additive `createApp` options exist for tests/embedding:

- `v7NightShiftHostReadiness` — a synchronous function or object returning the
  pure controller's `hostReadiness` shape. When configured it always wins.
- `v7MissionTimezone` — default timezone for Mission Control (default `UTC`;
  a `?timezone=` query on the two GET routes overrides per call).

The owner routes rely on the **existing central auth gate** (the same
fallthrough as the V7 runtime/context/backup routes). With auth configured:
signed-out → `401 auth/not-signed-in`, signed-in non-owner → `403
authz/route-not-wired`, instance owner → handler. In unconfigured legacy mode
the runtime keeps its bootstrap-owner behaviour. No per-route auth branch or
new bypass was added. Handlers never trust a caller-supplied owner, actor,
tenant, viewer or grant.

## 2. HTTP routes (owner-only)

### 2.1 Mission Control

`GET /api/v1/v7/mission-control`

Query filters (the pure builder's filter vocabulary):

| Kind | Keys |
|---|---|
| workspace | `workspaceId`, `workspaceIds`, `workspace`, `workspaces` |
| project | `projectId`, `projectIds`, `project`, `projects` |
| agent | `agent`, `agentId`, `agentIds`, `agents` |
| state / priority | `state`, `states`, `priority`, `priorities` (aliases accepted by the builder) |
| needs action | `needsAction`, `needs_action`, `needsMyAction` — `true`/`false`/`1`/`0` |
| time | `from`/`since`, `to`/`until` (inclusive on `lastActivityAt`) |

List values may be comma-separated or repeated query values. `?timezone=IANA`
selects the zone. Unknown states/priorities, invalid times and non-boolean
needs-action fail with `400 missionControl/invalid-filter`.

Response is the pure `buildMissionControl` view spread at the top level
(`schema: shall.missionControl.v1`, `rows`, `summary`, `filters`, `redaction`,
…) **plus** an additive `runtime` object (§2.3). `viewerId` is the
DB-derived owner user id. Rows and `summary` describe only filtered,
authorized rows; `summary.spend` aggregates only rows shown.

### 2.2 Morning report

`GET /api/v1/v7/morning-report`

Query: `since`/`from`, `until`/`to`, `windowMs`, `timezone`. Defaults are the
builder's (24 h ending at `v7Now`). Response is the pure
`buildMorningReport` result spread at the top level (`schema:
shall.missionControl.morningReport.v1`): `counts`, `finished`, `evidence`,
`changed`, `failed`, `skipped`, `cost`, `inFlight`, `ownerDecisions`
(grouped urgency + exact step links), `summary`, `redaction`.

`ownerDecisions` are currently pending, non-expired approvals assigned to
the viewer **now** (they are deliberately not window-bound); the other
sections and `cost` use the inclusive window. `summary` always covers the
full authorized scope.

### 2.3 Mission Control `runtime` block

`runtime.schema = 'shall.v7Orchestration.runtime.v1'` and is redacted with the
builder's `redactMissionControlData` before it leaves the service.

| Field | Source |
|---|---|
| `owner.userId` / `owner.accountId` | bound owner + its account row (if any) |
| `budget` | `v7Runtime.budget.state(at)` — currency/timezone/revision/complete/totals/outstanding/limitCount/scopeCount, or `{available:false,code}` |
| `watchdog` | `v7Runtime.watchdogStatus({eventLimit:25})` — run/event counts, lastError, escalated run ids, trimmed run fields; or unavailable code |
| `emergency` | active (`requested`/`confirmed`) `emergency_stops` rows for the owner tenant (id/control/scope/status/freezeMode/resumable/timestamps/reason) |
| `nightShift` | persisted controller summary (started/status/shiftId/counts/window/stop/pendingReconciliation/pendingApprovals/dispatchOpen/blocked reason), or `{available:false,code}` when the stored state is tampered |
| `approvals` | readable pending rows from the legacy `approvals` inbox: `pendingCount`, `expiredCount`, `linkedCount`, `unlinkedCount`, and `items[]` with id/kind/scope/scopeId/status/requestedBy/expiresAt/expired/goalId/stepId/linked/operation/payloadHash |
| `sources` | record counts actually read in the owner tenant (workspaces, projects, goals, running runs, evidence, events, goal usage, budget usage entries, linked budget usage entries, approval rows) |

`emergency` active freeze scopes that match a goal's workspace, project or
goal-id task scope add `emergency_stop:<control>` to that row's blocker;
watchdog-escalated runs attached to a goal set `needsAction: true`, add
`watchdog_escalated:<condition>` as a blocker and a synthetic
`watchdog:<runId>` event (advisory only; no kill/reassign occurs). Budget
and watchdog blocks report `available:false` + code when their state is
unreadable instead of failing the whole Mission Control view.

`connectivity` is left absent, so the builder reports `online: null` — the
wiring does not claim an online state it does not know.

### 2.4 Night Shift

`GET /api/v1/v7/night-shift/status`

- No stored session: `{shared fields}` = `{started:false, at, status:'idle',
  stateKey:'v7.nightshift.state.v1', signals:[], auditTail:[]}`.
- Stored session: the pure `status()` object plus `stateKey`, `signals` (all
  durable checkpoint signals) and `auditTail` (last 50 audit records).
- A stored session whose integrity check or structure fails → `503
  nightshift/invalid-state` (never reset/rebased). A `nightshift/store-unreadable`
  503 is used if the KV row itself cannot be read.

`POST /api/v1/v7/night-shift/preview` · body `{ config, tasks }` (optionally
`hostReadiness` only when no server readiness seam/object is configured) →
the pure `preview` result (`ready`, `blockers`, `warnings`, `previewDigest`,
`window`, `hostReadiness`, `plan`). Preview never writes state.

`POST /api/v1/v7/night-shift/start` · body
`{ config, tasks, previewDigest, explicitStart:true }` → the started status
view (same additions as GET status). The `actor` is **always** the
server-derived `'owner'` sentinel; any body `actor` is ignored. Missing
digest → `400 nightshift/preview-digest-required`, missing/false explicit
opt-in → `400 nightshift/explicit-start-required`, wrong/stale digest →
`409 nightshift/preview-mismatch`, blockers/no runnable task →
`409 nightshift/not-ready`. A terminal (`expired`/`completed`) stored session
may be superseded by a new confirmed start; `active`/`stopped` sessions refuse
`409 nightshift/already-started`.

`POST /api/v1/v7/night-shift/tick` · body `{}` → the pure `tick` result
(`status`, `windowOpen`, `expired`, `statusChangedToExpired`, `signals`,
`counts`, `budget`, `revision`). **Tick never calls `dispatchNext`** — it only
materialises clock-driven expiry, dependency skips and completion. There is
deliberately no dispatch endpoint. Expiry is durable and emits the
checkpoint-expiry batch for in-flight work via the controller's persist
before-signal barrier.

`POST /api/v1/v7/night-shift/stop` · body `{ reason? }` → the pure `stop`
result (`changed`, `status`, `stop`, `signals`, `at`). The actor is the
server-derived `'owner'`. The pure controller writes the stopped state
through its synchronous persist hook **before** appending any
`checkpoint_requested` signal; the wiring's hook performs a single
`workforce_settings` UPSERT in that turn, and the route then writes the state
that now includes the emitted signals.

`POST /api/v1/v7/night-shift/resume` · body
`{ explicitReauthorize:true, reconciliation:[{taskId,outcome,actualCostMinor}] }`
→ pure `resume` result. Missing explicit flag → `400
nightshift/reauthorization-required`; missing/mismatched reconciliation →
`400 nightshift/reconciliation-*-required` / `invalid-reconciliation`. Resume
lifts the stop flag only after validation; an expired window resumes to
`expired`, never active.

`POST /api/v1/v7/night-shift/reconcile` · body
`{ outcomes:[{taskId,outcome,actualCostMinor}] }` → pure `reconcile` result.
After a restart, an active session with in-flight tasks reports
`pendingReconciliation: {reason:'restart', taskIds:[...], at}` and blocks
dispatch (`dispatchBlockedReason:'reconciliation_required'`). Calling
reconcile with nothing pending → `409 nightshift/reconciliation-not-required`.

`POST /api/v1/v7/night-shift/decide` · body
`{ taskId, decision:'approved'|'rejected', digest, expiresAt?, reason? }` →
`{ task, at }`. The digest must equal the exact task digest
(`409 nightshift/approval-digest-mismatch`); approval is single-use in the
controller. Decisions are written only to the Night Shift ledger and are not
inserted into the legacy approvals inbox.

All POST bodies must be JSON objects (`400 v7/invalid-body` otherwise).
Error mapping lives in `v7OrchestrationErrorStatus` in the module: validation
400; state/precondition conflicts 409; tamper/durability 503; owner/tenant
scope refusals from this wiring 403.

### 2.5 Config binding and host readiness

`v7Orchestration.js` re-authorises the owner-supplied planner config before
the pure controller sees it:

- `config.ownerId` must be the instance owner user id (the documented
  `'owner'` sentinel is accepted and normalised to the real id) — otherwise
  `403 nightshift/owner-mismatch`.
- `config.workspaceId` must exist in the owner tenant — otherwise `403
  nightshift/workspace-denied`.
- every `config.selectedProjects` entry must exist in the owner tenant and in
  that workspace — otherwise `403 nightshift/project-denied`.

Everything else (window/timezone, max spend/currency, retries, parallelism,
allowed tools, notification exceptions, stop rules, required checks, host
readiness age, seven always-forbidden action categories + additive
`forbiddenCategories`, `expiresAt`, dependency/cycle checks) is enforced by
the pure Night Shift module.

Host readiness is server-side by default: `v7NightShiftHostReadiness` seam →
otherwise an owner request's `hostReadiness` (the pure contract's observation;
validated/aged by the controller) → otherwise `v7Runtime.evaluateHardware()`
derived checks for `awake`/`power`/`disk`/`runtime` (fail-closed false when
facts are missing). A test can inject the seam name above.

## 3. Durable Night Shift state

One row in the existing `workforce_settings` KV table (no migration):

```
key       = 'v7.nightshift.state.v1'
value_json = NightShiftController.exportState() JSON (includes
             integrity: 'sha256:<canonical body hash>')
updated_at = ISO(v7Now)
```

The wiring restores a fresh `NightShiftController` from this row for every
operation (clock `v7Now`, `authorizedActors:['owner']`, synchronous persist
hook → the same row), runs the operation, and writes the serialized state
after a successful mutation. Restore adds the `pendingReconciliation` gate
for an active in-flight session and the GET status path persists that gate.
No controller state is held only in memory. Any tamper/corruption of the
stored JSON or its integrity envelope yields `503 nightshift/invalid-state`
on every Night Shift route and the row is left exactly as found. State does
not touch any scheduler, executor or OS process.

`serialize()` remains the canonical envelope; there is no second
content column or parallel Night Shift table.

## 4. Mission Control snapshot derivation (real rows only)

All reads are parameterised and scoped to the owner's `tenant_id`:

| Builder snapshot key | Wiring source / mapping |
|---|---|
| `workspaces`, `projects` | tenant workspaces/projects; names from rows |
| `goals` | tenant `goals` (deleted skipped); `state`, `priority`, `ownerId`, timestamps, `deadlineAt`; `stateReason`; `blocker` from active emergency scope / watchdog escalation / `dispatch_frozen`; criteria from the **current revision** `acceptanceCriteria` |
| `goals[].criteria` | `criterionHash(criterion)` from `goals.js` → latest matching `goal_verifications` row for the current criterion hash. `verified` → `verified`, `rejected` → `failed` (a failed verification; it stays in the denominator), none → `unverified`. `verifiedAt`/`updatedAt` = verdict `created_at`, `evidenceId` = verdict evidence, `evidenceIds` = `goal_evidence` rows for that criterion, `reason` = verdict note |
| `goals[].evidenceIds` | goal-level `goal_evidence` rows (`criterion_id` null) |
| `evidence[]` | every tenant `goal_evidence` row: id/goalId/criterionId/kind/title/summary/href=locator/at=created_at; `verified` true only when a verified verdict references it; a criterion id no longer in the current revision is cleared rather than inventing an index link |
| `events[]` | tenant `goal_events` rows; `revised` → `criterion_changed` when `changedFields` includes `acceptanceCriteria`/`scope`, else `updated`; lifecycle events → `updated`; other raw types; summary built from `reason`/`changeSummary`/`note`/`changedFields`/`fromState→toState`/criterionId/evidenceId/scope+decision only; stepId only when the detail's criterionId still matches a current criterion |
| `runs[]` | `prompt_runs.status='running'` rows in the tenant, attached to a visible goal via an active `goal_attachments` row (prompt_run_id, else conversation_id); id=run id, agent id/name from role/provider/model/lease, currentTask = title + latest `steps_json` label/detail, startedAt, lastActivityAt=heartbeat_at/updated_at/started_at. No prompt_text/output_text is copied |
| `inFlightActions[]` | one entry per running goal-attached prompt run: id `prompt-run:<id>`, status `in_flight`, operationId=run id, title/started/checked timestamps. It is a durable record of a real running prompt row, not a claim that wiring can start/complete it |
| `costs[]` — goal ledger | tenant `goal_usage` rows → `measured`, USD minor = round(amount_usd×100), at=created_at, source `goal_usage`. Goals with `budget_spent_usd > 0` and no usage rows get one `goal-budget:<id>` projection record (never both) |
| `costs[]` — v7 ledger | `v7Runtime.ledger.usageEntries()` linked to a visible goal through the reservation's `v7:prompt:<runId>` note → prompt run → goal attachment (prompt or conversation), or a task scope → work_item → prompt run → attachment. Unknown entries stay `kind:'unknown'`, `amountMinor:null`; a resolved unknown is replaced by its resolution entry only (never counted twice). Currencies stay separate; nothing is FX-converted |
| `approvals[]` | pending rows of the existing `approvals` inbox visible to the owner (requested_by/decided_by = owner, or scope target in the owner tenant). Only `scope:'step'|'criterion'` rows whose `scope_id` resolves to a current criterion become builder approvals, with `goalId` + exact `stepId` (criterion id) so the builder produces exact step links. `operation` = `kind`; `title` = humanised kind; `detail` = kind + exact step + payload hash prefix; `requestedBy`, `expiresAt` from the row. Project/goal/tenant/agent-scoped approvals stay in `runtime.approvals.items` with `linked:false` and are **never widened** to a goal/step link. The inbox stores only a payload SHA-256 hash (not the payload), so a diff/cost is not available and is not invented (`cost:null`) |
| `connectivity` | omitted (`online:null`); no online claim |
| ETA | never supplied: the builder returns a measured-only ETA reason (e.g. `no_measurement`); no elapsed/deadline/percent inference is added anywhere |

The pure builder runs with
`viewer = { id: ownerUserId, workspaceIds: <owner tenant workspace ids> }`
and an `authorize(request)` callback that re-checks workspace/project
membership. No data from a foreign tenant is read into the snapshot; the
loopback auth test seeds a foreign-tenant goal and asserts it never appears.
No `progress`, `elapsedMs` or caller-provided percent is passed for goals.

Redaction is the builder's whitelist + deep redaction for the view/report and
`redactMissionControlData` for the additive runtime block. A test puts a
password/email in a goal title and a prompt body in `prompt_text`; neither
leaves the route, and `[REDACTED:…]` is present.

## 5. Tests and verification

Test file: `apps/local-runtime/test/v7-orchestration-wiring.test.js` (4 tests,
real temp SQLite file through 67 migrations + temp dataDir + injected
`v7Now` clock/host-readiness seam + loopback test IdP for auth cases):

1. **D1 real rows** — creates project/goals via the real HTTP API, activates,
   verifies one criterion, rejects another, adds evidence, completes a second
   goal, records real `goal_usage`, makes a real v7 budget reservation +
   measured reconciliation linked by its prompt note, sets a running
   goal-attached prompt row, creates a step-scoped and a project-scoped
   approval. Asserts weighted 66.67% / 75% summary, costs 25+1250=1275 minor,
   exact decision link `#/mission-control/goals/<id>/steps/crit_a`, unlinked
   approvals not widened, running agent/current task, inFlight, filters
   (`state`, `needsMyAction`, `projectId`, `workspaceId&priority`), invalid
   filter 400, redaction, runtime budget/watchdog/emergency/approvals/sources,
   morning report sections/cost/decisions, old-window report, invalid
   report inputs, and finally a real `pause_workspace` emergency stop that
   appears in `runtime.emergency` and as a row `emergency_stop:` blocker.
2. **Auth / isolation** — loopback IdP: all 3 GETs + 7 POSTs 401 signed out;
   non-owner 403 `authz/route-not-wired` (forged body owner/actor/tenant
   ignored, no state created); owner admitted on every family; owner Mission
   Control contains only its own goal and no foreign-tenant goal; Night Shift
   preview with a foreign workspace/project or another ownerId is refused
   403 (`workspace-denied`/`project-denied`/`owner-mismatch`).
3. **Night Shift happy/expiry path** — preview not-ready on
   `expiry_before_window_start` → start 409 `not-ready`, no state; ready
   preview digest; missing digest 400; missing `explicitStart` 400; start
   with body `actor:'attacker'` succeeds and the durable state records
   `startedBy:'owner'` + integrity envelope; active re-start 409; status has
   pending approval with digest/cost/tools; wrong digest 409; approval with
   correct digest → pending; advancing the injected clock and tick → expired
   durable state, dispatchOpen false, no in-flight/no dispatch.
4. **Restart / reconciliation / stop / resume / tamper** — after a persisted
   in-flight attempt (pure controller restore + dispatchNext ledger decision,
   no external call) close and reopen the same SQLite file: status shows
   `pendingReconciliation {reason:'restart',taskIds:['t1']}`, tick keeps
   inFlight=1/reserved=50 and never dispatches; incomplete reconcile 400,
   complete requeue reconcile 200; re-arm in-flight; **instrument the DB
   prepare to capture stop writes** and assert the first write is a stopped
   state with zero signals and the last write carries the single
   `checkpoint_requested`/`t1` signal; resume without explicit reauthorize
   400, without reconciliation 400, with both succeeds (spentMinor 5); then
   tamper value_json → GET status/tick/stop all 503 `invalid-state`, the
   tampered row is byte-identical (never reset), Mission Control reports
   `runtime.nightShift.available:false`; corrupt non-JSON is 503 too.

Commands / observed results (this worktree, 2026-12-22, Node v24.15.0):

```bash
node --check apps/local-runtime/src/v7Orchestration.js
node --check apps/local-runtime/src/app.js
node --test apps/local-runtime/test/v7-orchestration-wiring.test.js
# 4 tests, 4 pass, 0 fail

node --test apps/local-runtime/test/v7-runtime-wiring.test.js \
  apps/local-runtime/test/v7-context-backup-wiring.test.js \
  apps/local-runtime/test/v65-goals-lifecycle.test.js
# 21 tests, 21 pass, 0 fail

npm test   # see the recorded summary below
npm run secret-scan
```

Full `npm test` (all workspaces): **exit 0**, 26 test blocks, **2316 tests ·
2282 pass · 34 skipped · 0 fail · 0 cancelled · 0 todo**. The
`@shall/local-runtime` block reported 1116 tests / 1084 pass / 32 skipped /
0 fail (includes the 4 new tests above). Log: `/tmp/w223-full-suite.log`
(outside the repository). `npm run secret-scan` after staging the new files:
run and recorded below before the commit.

## 6. Limits / deliberately not done

- **No executor, dispatch, retry, reclaim, provider call, tool call, process
  spawn or process kill.** There is no `/night-shift/dispatch` or claim route.
  `tick` only materialises expiry/skips/completion from existing state and
  returns any durable checkpoint signals. In production this slice cannot
  create an `in_flight` task (only a restored ledger produced by a future
  executor can); `reconcile`/`resume` are ready for that executor but are
  exercised in tests via the pure controller.
- **No scheduler/timer.** Expiry happens when the owner calls `tick`/status
  after the clock passes `expiryAt`; nothing runs in the background. No
  recurring-night loop/catch-up (each night is one explicit preview+start).
- **No UI.** `v3-client.js`/`v3-style.css` were not touched (parallel w224
  owned only context/backup UI). Mission Control, morning report, Night Shift
  preview/decision UI, sidebar routes and deep-link rendering remain unwired.
  The HTTP contract above is the interface for a follow-up UI slice.
- **No notifications/digest/quiet hours/lock-screen delivery.**
  `buildNotificationPlan` is not called and no native/digest channel is
  wired; no push/email/telegram. `ownerDecisions` are returned only on the
  two GET responses.
- **No approval write path through this slice.** Existing approvals inbox
  reads are integrated for decisions; `ApprovalService` still stores only
  kind/scope/scopeId/payload hash/expiry/requested_by. There is no persisted
  payload, diff or cost to display, so those stay absent (`cost:null`) and no
  approval is auto-decided. Night Shift task approvals live only in the
  controller state (`/night-shift/decide`, digest bound, single use).
- **Two independent cost ledgers are both surfaced, not netted.** Goal usage
  (USD major → minor) and v7 budget-ledger usage (minor) use different scope,
  granularity and authority; a prompt that is recorded in both would count in
  both. Unlinked v7 ledger usage (project/workspace/account scope without a
  goal link) and legacy `cost_records` are not attributed to a goal row; they
  remain in the runtime budget summary/ledger only. No FX conversion.
- **Mission Control is read-only.** No pause/resume/retry/reassign/compare
  actions were added; those remain on their existing product routes.
  Notification planning/quiet hours/dedupe remain the pure module and an
  unwired follow-up.
- **Owner-only.** Non-owner workspace shares do not get Mission Control or
  Night Shift routes; the existing instance-owner fallthrough returns 403.
  No multi-user tenant/filter model is introduced here.
- **No persistence for Mission Control output**; every GET recomputes from
  the canonical store with the injected clock. No caching. The snapshot
  queries the tenant's current goals/evidence/events/running prompt rows and
  both cost ledgers; large histories may be expensive without pagination.
- **Night Shift state is single-row/single-session, one writer assumption.**
  There is no lease/lock for multiple processes writing the same SQLite file;
  the existing single-owner local runtime is the assumed writer. Starting a
  new night after `expired`/`completed` replaces that one row (the old
  session's audit is not archived).
- **Host readiness** defaults to `v7Runtime.evaluateHardware()` facts
  (fail-closed when missing). An owner request may supply its own readiness
  when no server seam is configured; that observation is validated/aged by
  the controller, not independently attested. Use
  `v7NightShiftHostReadiness` in embedding/tests if server-side readiness is
  required.
- **No changes to pure modules or package index exports.** Import directly
  from the source paths as the existing V7 wiring does.

## 7. Evidence labels

- **BUILT**: `v7Orchestration.js`, app.js routes, test file, this doc.
- **TESTED (new suite)**: 4/4 fixture+runtime tests with temp SQLite, loopback
  IdP, injected clock/host seam.
- **MERGE_PENDING**: branch not merged; only the Lead integrates. No timeline
  state was mutated by this subagent (no timeline tool available); Lead owns
  task status updates for `d1-mission-control` / `c1-budgets-approvals`.
- **UNWIRED** (honest): executor/dispatch, UI, scheduler timer, notification
  delivery, approval diff/cost payload persistence, multi-process lock.
