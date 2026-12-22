# V7 D1 / V6.6 B1 — Mission Control, morning report, quiet-hours notifications

**Status:** BUILT · FIXTURE_TESTED — pure deterministic in-memory builder with fake-clock tests. **No app.js, `index.js` re-export, DB migration, scheduler, UI, native notification delivery or other wiring in this slice** (Lead follow-up wiring is required).
**Branch:** `swarm/v7-mission-control` · **Base:** `4d4ecc7` · **As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0
**Timeline:** tree-5b69afa374319480 · task `d1-mission-control`
**Brief:** V7.0 D1 “Mission Control” (master prompt lines 138–144) and B1 progress/morning-report rules (lines 71–73).

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `packages/shall-product/src/missionControl.js` | NEW — pure Mission Control row/summary builder, morning report builder, notification/dedupe/quiet-hours/digest planner, redaction helpers |
| `packages/shall-product/test/missionControl.test.js` | NEW — 26 fake-clock tests covering D1 + B1 requirements |
| `docs/implementation/workstreams/v7-mission-control.md` | This handoff |

No shared file was changed: `app.js`, migrations, `packages/shall-product/src/index.js`, the goal/progress/approvals/policy/cost services and the parallel w215/w217/w218 areas are untouched. There are no new dependencies.

> **Note:** Until the Lead adds a re-export, import directly:
> `import { buildMissionControl, buildMorningReport, buildNotificationPlan } from '@shall/shall-product/src/missionControl.js';`

The module is pure: no filesystem, network, timers, randomness or database reads/writes.
The only default wall-clock read is `() => Date.now()` when `options.now` is omitted; tests and
production callers should inject it. Every generated id is a SHA-256 hash of canonical input
(`missionControlStableStringify`) — no `randomUUID`. The module imports only Node's
`createHash` and the pure `redactSensitive` helper from `contextManager.js`.

---

## 2. What is implemented

### 2.1 Mission Control rows

One row per authorized goal. A row has:

- `id`/`goalId`, `workspaceId`, `workspaceName`, `projectId`, `projectName`, `goalTitle`,
  `goal: { id, title, state, stateLabel, priority, ownerId, createdAt, updatedAt, deadlineAt, completedAt }`.
- `state`, `status` (same value), `stateLabel`, `priority`.
  States: `draft | active | pausing | paused | waiting | blocked | needs_action | verifying | completed | cancelled | archived | failed`
  (aliases accepted: `in_progress`/`running`→`active`, `done`→`completed`, `error`→`failed`, `canceled`→`cancelled`; `deleted` goals are suppressed).
- `runningAgents[]` (only runs whose status is running/executing/in_progress/working) with
  `{ id, agentId, name, status:'running', currentTaskId, currentTask, startedAt, lastActivityAt, offline }`,
  plus `runningAgentCount`. A run with no goal is ignored; each run is authorized on its own.
- `currentTask`, `currentTaskId` — derived from explicit `goal.currentTask(Id)`, then the
  most-recently-active running agent's current step/task, then a running step, then an
  `in_progress` criterion. Never invented when no such record exists.
- `lastActivityAt` — the latest valid timestamp among the goal, its authorized criteria,
  steps, runs, events, evidence, pending decisions, costs and in-flight actions.
- `spend` — grouped by currency: `{ complete, unknownCount, recordCount, currencies[] }`.
  Each currency bucket has `measuredMinor`, `estimatedMinor`, `includedMinor`,
  `knownTotalMinor`, `unknownCount`, `unknownAmountMinor: null`, `recordCount`, `complete`.
  `unknown` cost is **never** counted as zero: it contributes only `unknownCount` and sets
  `complete:false` on the bucket and spend. Different currencies are never summed.
  Only cost records linked to an authorized visible goal are considered.
- `blocker`, `blockerStepId` and `nextAction`, `nextActionStepId` — from explicit goal fields,
  an authorized blocked step/criterion, `stateReason` for blocked/needs_action, a step's
  `nextAction`, or the first pending owner decision (`Owner decision: <title>`).
- `eta` — `{ basis:'measured', earliestAt, latestAt, confidence, sampleCount, measuredAt, method }`
  or `null` with `etaReason`. A range appears only from `goal.eta` with
  `basis:'measured'`, an integer `sampleCount >= 1`, valid ordered timestamps, a `measuredAt`
  no older than `etaMaxAgeMs` (default 24 h) and not in the future, and `latestAt >= now`.
  Confidence is capped by sample count: 1–4 `low`, 5–19 `medium`, 20+ `high`; a caller-supplied
  confidence can only lower that cap. Terminal goals return `etaReason:'goal_terminal'`.
  Other reasons: `no_measurement`, `not_measured`, `insufficient_samples`, `invalid_measurement`,
  `invalid_range`, `invalid_confidence`, `stale_measurement`, `eta_elapsed`.
  **Elapsed time, deadlines and caller-provided `progress.percent` never influence ETA or progress.**
- `needsAction` + `needsActionReasons[]` (`state`, `flag`, `owner_decision`, `blocked_on_owner`)
  and `pendingDecisionCount`.
- `offline`, `offlineSource` (`host` when `snapshot.connectivity.online === false`; `goal` when
  the goal is marked offline / online:false / connectivity:'offline'). Per-run `offline` is
  carried on `runningAgents`. Missing connectivity is `online:null`, not a claim of being online.
- `stale`, `staleReason` (`no_activity_recorded` or `activity_older_than_threshold`), `dataAgeMs`.
  Default threshold `staleAfterMs = 15 min`, overridable per call. A row with no activity
  timestamp is stale rather than treated as fresh.
- `timeline` (authorized events, sorted by time then id) and `evidence` (authorized evidence
  for this goal, sorted) for row drill-down; `link` is the canonical goal hash route.
- `criteria[]` — the authorized acceptance criteria, including excluded ones. Each has
  `{ id, text, weight, status, scopeState, included, verified, evidenceId, evidenceIds,
  verifiedAt, updatedAt, reason, blocker, nextAction }`.
- `steps[]` — authorized work steps: `{ id, goalId, criterionId, title, status, startedAt,
  finishedAt, updatedAt, reason, blocker, blockedOn, nextAction, evidenceIds }`.

#### Weighted verified progress

`row.progress` = `{ measuring, percent, verifiedWeight, totalWeight, verifiedCriteria,
criteriaTotal, inScopeCriteria, excludedCriteria, failedCriteria, skippedCriteria, scopeChanged }`.
`row.verifiedPercent` aliases `progress.percent`.

- `verifiedWeight = Σ weight` over authorized, included criteria with `status === 'verified'`.
- `totalWeight = Σ weight` over authorized, included criteria.
- `percent = round2(verifiedWeight / totalWeight * 100)` when `totalWeight > 0`, otherwise `null`
  with `measuring:false` (an empty or fully excluded scope is **not measurable**, not 0% or 100%).
- Included in the denominator even though not verified: `failed`, `skipped`, `blocked`,
  `in_progress`, `pending`, `unverified`, `rejected` — so a failed or skipped criterion
  reduces the percentage and stays visible in `criteria`.
- Excluded from the denominator but still visible: `status` in `waived | cancelled | removed | excluded`,
  `scopeState` `removed | excluded`, `approved:false` or `inScope:false`. A removed criterion
  that was previously verified is not counted.
- `scopeChanged` is true on any `added`/`removed` criterion or `goal.scopeChanged === true`.
- Unauthorized criteria are removed from **both** numerator and denominator (and from
  `criteria`, timeline and evidence); they cannot indirectly affect the visible percentage.
- A caller-supplied `goal.progress`, `elapsedMs`, `startedAt` or `percent` is ignored for progress.

Progress state uses the existing goals vocabulary (`verified` / `unverified` / rejected) and
progress-service vocabulary (`scopeState`, `failed` / `skipped` / `blocked` / `in_progress`).

### 2.2 Filters and ordering

`buildMissionControl(snapshot, { filters })` accepts:

| Concept | Accepted filter keys |
|---|---|
| workspace | `workspaceId`, `workspaceIds`, `workspace`, `workspaces` |
| project | `projectId`, `projectIds`, `project`, `projects` |
| agent | `agent`, `agentId`, `agentIds`, `agents` — case-insensitive match against a visible row's running agent `id`/`agentId`/`name` |
| time | `from`/`since`, `to`/`until`, or `time:{from,to}` — inclusive on `lastActivityAt`; rows without activity fail an active time filter |
| state | `state`, `states` (alias-normalised) |
| priority | `priority`, `priorities` (`low|normal|high|critical`, alias-normalised) |
| needs my action | `needsAction`, `needs_action`, `needsMyAction` (boolean) |

Unknown filter keys, unknown states/priorities, non-boolean needs-action and invalid times throw
`MissionControlError('missionControl/invalid-filter')`. Arrays for workspace/project/agent/state
are deduped and sorted in the echoed `filters`; a supplied empty array means no rows.

Row order (deterministic): needs-action first → priority `critical, high, normal, low` →
`lastActivityAt` descending (missing last) → `id` ascending.
The returned `summary` always describes the **filtered, authorized rows shown**, never the
unfiltered store.

### 2.3 Summary (verified records only)

`summary` has:

`rowCount`, `byState` (all 12 states, zero-filled), `byPriority` (zero-filled),
`runningAgentCount`, `rowsNeedingAction`, `pendingOwnerDecisions`, `staleRows`, `offlineRows`,
`measuringRows`, `unmeasuredRows`, `completedGoals`, `fullyVerifiedGoals`,
`criteriaTotal`, `criteriaVerified`, `inScopeCriteria`, `excludedCriteria`, `failedCriteria`,
`skippedCriteria`, `verifiedWeight`, `totalWeight`, `verifiedPercent` (weighted across rows,
`null` when no measurable weight), `spend` (merged currency buckets), `lastActivityAt`.

`verifiedWeight` and `verifiedPercent` come only from verified criteria weights;
`completedGoals` counts rows whose state is `completed`; `fullyVerifiedGoals` counts rows with
`measuring && percent === 100` (a completed state can still leave a goal open per B1).
Unauthorized rows and child records never contribute.

### 2.4 Morning report

`buildMorningReport(snapshot, options)` reads authorized records in the inclusive window
`[since, until]`. Defaults: `until = now`, `since = until - 24 h` (override with `since`/`until`,
`window`, or `windowMs`). It does not apply row filters; it always covers the authorized scope.
All eight answer sections plus `counts`, `summary` and `ownerDecisions` are always present
(empty arrays / zero cost when nothing was recorded):

| Section | Derivation |
|---|---|
| `finished[]` | authorized steps (or included criteria when the goal has no explicit steps) with status `done`/`verified` whose `finishedAt ?? updatedAt` (criterion: `verifiedAt ?? updatedAt`) is in-window; also a `type:'goal'` entry when `state === 'completed'` and `completedAt` is in-window |
| `evidence[]` | deduped authorized evidence linked to finished items by `evidenceIds`/`evidenceId`, stepId/criterionId or a goal-level `evidenceIds` list; evidence can be older than the window. Each finished item lists `evidenceIds[]` and `evidenceStatus: 'recorded' | 'not_recorded'` — **no proof is invented** |
| `changed[]` | authorized in-window events whose kind is in `CHANGED_EVENT_KINDS` (`changed`, `scope_changed`, `criterion_changed`, `weight_changed`, `scope_removed`, `scope_added`, `reweighted`, `updated`) |
| `failed[]` | in-window steps/criteria with `status:'failed'`, plus a failed goal (`state:'failed'`, at `updatedAt`); includes `reason` |
| `skipped[]` | in-window steps/criteria with `status:'skipped'`; includes `reason` |
| `cost` | same currency/kind aggregation as row `spend`, only costs linked to authorized goals and with `at` in-window; unknown remains `null` and `complete:false` |
| `inFlight[]` | authorized actions with status `submitted | dispatched | in_flight | unacknowledged | unknown | awaiting_receipt | reconciling | quarantined`, submitted no later than `until` (no lower window bound — an old uncertain operation is still important); `reconciliationRequired:true` for `unacknowledged | unknown | awaiting_receipt | reconciling | quarantined`. Not retried or marked done |
| `ownerDecisions` | currently pending, non-expired approvals assigned to this viewer with a resolvable exact step; grouped `byUrgency` in fixed order `critical, high, normal, low`, with `counts`, `total`, `expiredCount` |

Each decision has `id, urgency, urgencySource, title, operation, detail, requestedBy,
createdAt, expiresAt, goalId, goalTitle, stepId, stepTitle, stepHref, links:{goal,step}, cost`.
`stepHref = '#/mission-control/goals/<goalId>/steps/<stepId>'` and `links.step` is identical.
Decisions without an authorized exact step are dropped, not widened to a goal link.
`urgency` is the explicit value when present; otherwise derived from expiry:
≤2 h `critical`, ≤8 h `high`, ≤24 h `normal`, beyond `low`; no expiry → `normal`.
Expired approvals (before now) are excluded and counted in `expiredCount`. Approvals addressed
to another `decisionOwnerId` and already-decided approvals are excluded. Missing expiry is
not treated as consent.

`counts = { finished, evidence, changed, failed, skipped, costRecords, inFlight, ownerDecisions }`.
`summary` is the unfiltered authorized-rows summary from §2.3.

### 2.5 Notifications: dedupe, quiet hours, daily digest, locked screen

`buildNotificationPlan(snapshot, options)` takes authorized candidate events from
`snapshot.notificationEvents` and returns `notifications`, `suppressed`, `deferred`, `digest`,
`quietHours`, `state` (the next dedupe state) and `redaction`.

- Candidate shape: `{ id, type, urgency?, goalId?, stepId?, dedupeKey?, at?, title?, body? }`.
  It must link to a visible goal (directly or via a visible step) and passes the
  `notificationEvent` authorization check. Extra fields are not copied.
- **Dedupe**: an event id already accepted in `options.state` (or earlier in the same batch) is
  suppressed as `duplicate_event`. A candidate with the same dedupe key notified strictly
  less than `dedupeWindowMs` ago (default 10 min) is suppressed as `duplicate_semantic`.
  Fallback dedupe key (when `dedupeKey` is absent) is `type:goalId:stepId`; explicit keys are
  hashed (`dk-…`) in state and output. After the window a new event id with the same key is
  accepted again; the old event id stays idempotent while retained.
- **State**: pass the previous returned `state` as `options.state` (or `snapshot.notificationState`).
  Shape: `{ schema:'shall.missionControl.notificationState.v1', updatedAt, seen:[{ eventId, dedupeKey, notificationId, notifiedAt }] }`.
  The input is never mutated. Entries older than `notificationStateRetentionMs` (default 7 days)
  are pruned. State is per-viewer and must not be shared across viewers.
- **Quiet hours**: `{ enabled, start:'HH:MM', end:'HH:MM', timeZone?, bypassUrgencies? }`
  (24-hour clock; start inclusive/end exclusive; may cross midnight; DST handled by `Intl`).
  Defaults: disabled, 22:00–07:00, options timezone, bypass `['critical']`. During quiet hours
  non-bypassed notifications set `immediate:false`, `channels.desktop:false`,
  `quietHoursDeferred:true` and appear in `deferred` **and still in the digest**. In-app and
  digest channels remain true. Bypassed notifications have `bypassedQuietHours:true`.
  `quietHours.active` reports the state at `now`.
- **Daily digest**: `digest = { id, date:'YYYY-MM-DD' (local date in options.timezone),
  timeZone, generatedAt, count, notificationIds[], byType, byUrgency, quietHoursDeferredCount,
  items[], lockScreen }`. `items` are sanitized copies `{ id, notificationId, eventId, type,
  urgency, title, body, goalId, stepId, link, immediate }`. The digest covers this plan call's
  accepted notifications for that local date; it does not persist or accumulate across calls
  (the host must merge/persist notifications if it calls incrementally, and decides when to
  deliver).
- **Lock screen**: every notification and digest carries the constant
  `MISSION_CONTROL_LOCK_SCREEN_COPY = { title:'Shall Control Center', body:'Open Shall Control Center to review.' }`.
  A locked-screen renderer must use only `lockScreen`; it contains no event, goal, project,
  candidate title/body, counts or identifiers. There is no option to enrich it. `copy` on the
  in-app notification is the sanitized candidate title/body (fallback title is a humanised type).
- Notification ids are `ntf-<sha256-prefix>` from eventId+dedupeKey+at; digest ids
  `dig-<sha256-prefix>` from local date+timezone. `plan.id` is content-derived too.
- Notification `channels = { inApp:true, desktop:immediate, digest:true }`, plus `link`,
  `occurredAt`, `createdAt`, `quietHoursDeferred`, `bypassedQuietHours`, `lockScreen`.

### 2.6 Authorization and isolation (fail-closed)

Callers pass `viewer` and (optionally) `authorize`:

```js
{
  viewer: { id: 'mohamed', accountId: 'acct-1', workspaceIds: ['ws-1'], projectIds: ['p-1'] },
  authorize(request) { /* return exactly true to allow */ },
}
```

- `viewer.id` is required. `viewer.workspaceIds` / `viewer.projectIds` are optional allow-lists.
  `viewer.accountId`, when present, must match any accountId on the record, workspace or project.
- **If neither allow-list nor `authorize` is supplied the builder throws
  `missionControl/missing-authority`** — it never defaults to showing everything. An empty
  allow-list means no rows.
- Both mechanisms must allow: allow-lists are checked first, then `authorize(request)`. A
  non-`true` return, or a thrown exception, denies. Requests are synchronous and get
  `{ kind, record, viewer, workspace, project, goal, workspaceId, projectId }`.
- Every record kind is checked: `workspace`, `project`, `goal`, `criterion`, `step`, `run`,
  `evidence`, `event`, `approval`, `cost`, `inFlightAction`, `notificationEvent`.
  An authorized goal never grants unauthorized children: every child record is checked and
  linked visible goals only. Children with a step/criterion that is missing from the
  authorized step index are dropped; so are approvals with no resolvable authorized step.
- Workspace/project records missing from the arrays are synthesized minimally
  (`{ id, name:null, workspaceId? }`) so the gate can still decide; no project/workspace
  record means the goal is skipped unless the callback allows the synthetic record.
- Unauthorized rows, criteria weights, costs, evidence, events, in-flight actions and decisions
  are absent from rows, summary, counts, ids, digest and notification output. They do not
  contribute to percentages, totals or counts. There is no secondary count exposing them.
  `ownerDecisions.expiredCount` is computed only after authorization and owner/step checks.
- The callback must be pure and deterministic. Repeated calls for shared workspace/project
  context are expected.

### 2.7 Redaction and locked-screen privacy

- Every string emitted is passed through `redactMissionControlText`: reuses the Context
  Manager rules (private keys, AWS/GitHub/sk/JWT/Bearer secrets, labelled passwords/tokens,
  emails, phones, Emirates-ID/SSN, IBAN/card numbers, labelled patient identifiers) and also
  masks short `?token=`-style query values.
- Output is built from an explicit whitelist then deep-redacted. Values under sensitive field
  names (`password/passwd/passphrase`, `secret`, `token`, `apiKey`, `accessKey`, `privateKey`,
  `credential(s)`, `authorization`, `cookie`, `sessionId`, `mrn`, `diagnosis`, `dob`, `ssn`,
  `iban`, `patientName`, `patientId`, `email`, `phone`, `accountNumber`, `cardNumber`,
  `routingNumber`) become `[REDACTED:sensitive_field]` by `redactMissionControlData`.
  Extra input fields (e.g. `goal.apiKey`) are never copied at all — whitelist plus deep redaction.
- Results include `redaction: { redacted, count, kinds[] }` and never include raw input objects.
  `redactMissionControlData(value)` returns `{ value, redaction }`;
  `redactMissionControlText(text)` returns `{ text, redacted, count, kinds }`.
- A locked-screen renderer must use only the constant `lockScreen` copy in §2.5. It contains
  no content; the sanitized `copy` is for in-app display only.

### 2.8 Determinism

- All timestamps are canonical UTC ISO strings in output; `now` accepts Date, epoch ms or ISO.
- Inputs are not mutated; output is fresh arrays/objects.
- `missionControlStableStringify(value)` sorts object keys (arrays keep order; undefined → null
  in arrays, omitted in objects) and is used for deterministic ids.
- Same snapshot + same `now` + same options/state → deep-equal output and ids. Ids:
  `buildMissionControl` → `mc-<hash>`; morning report → `mcr-<hash>`; notification plan →
  `np-<hash>`; notifications → `ntf-<hash>`; digest → `dig-<hash>`.
- Output ordering is explicit: rows per §2.2; criteria/steps preserve input order; timeline and
  evidence by time then id; finished/failed/skipped/changed by at then id; decisions by
  expiry (missing last) then id within each urgency; currency codes alphabetical;
  `byType` keys sorted; state seen by notifiedAt then eventId.

---

## 3. Public API

```js
import {
  buildMissionControl,          // (snapshot, options) => Mission Control view
  buildMorningReport,           // (snapshot, options) => morning report
  buildNotificationPlan,        // (snapshot, options) => notification plan + next state
  redactMissionControlText,     // (string) => { text, redacted, count, kinds }
  redactMissionControlData,     // (value)  => { value, redaction }
  missionControlStableStringify,// canonical JSON
  missionControlGoalLink,       // (goalId) => '#/mission-control/goals/<id>'
  missionControlStepLink,       // (goalId, stepId) => '#/mission-control/goals/<id>/steps/<stepId>'
  MissionControlError,
  MISSION_CONTROL_SCHEMA, MORNING_REPORT_SCHEMA,
  MISSION_CONTROL_NOTIFICATION_SCHEMA, MISSION_CONTROL_NOTIFICATION_STATE_SCHEMA,
  MISSION_CONTROL_STATES, MISSION_CONTROL_STATE_LABELS, MISSION_CONTROL_PRIORITIES,
  DECISION_URGENCIES, STEP_STATUSES, IN_FLIGHT_ACTION_STATUSES, CHANGED_EVENT_KINDS,
  MISSION_CONTROL_DEFAULTS, MISSION_CONTROL_LOCK_SCREEN_COPY,
} from '@shall/shall-product/src/missionControl.js';
```

### 3.1 Common options

| Option | Meaning |
|---|---|
| `now` | `Date | epoch ms | ISO string`. Default `Date.now()` only when omitted. |
| `timezone` | IANA zone; default `UTC`. Used for digest local date and default quiet-hours zone. Invalid zone throws `missionControl/invalid-timezone`. |
| `viewer` | Required `{ id, accountId?, workspaceIds?, projectIds? }`. |
| `authorize` | Optional synchronous `(request) => exactly true`. Fail-closed. |
| `staleAfterMs` | Row stale threshold, default `900000` (15 min). |
| `etaMaxAgeMs` | Maximum ETA measurement age, default 24 h. |

### 3.2 `buildMissionControl(snapshot, options)` → view

Options: common + `filters`. Default `filters = {}`.

Result: `{ schema:'shall.missionControl.v1', id, generatedAt, timezone, viewerId, filters,
connectivity:{online,checkedAt,lastOnlineAt}, rows[], summary, redaction }`.

### 3.3 `buildMorningReport(snapshot, options)` → report

Options: common + `since`, `until`, `window:{since,until}`, `windowMs`
(default 24 h). If `until` is omitted it is `now`; if `until` is provided it can be in the
future for previews. `since > until` throws.

Result: `{ schema:'shall.missionControl.morningReport.v1', id, generatedAt, timezone, viewerId,
window:{since,until}, counts, finished[], evidence[], changed[], failed[], skipped[],
cost, inFlight[], ownerDecisions:{ total, expiredCount, counts, byUrgency:{critical,high,normal,low} },
summary, redaction }`.

### 3.4 `buildNotificationPlan(snapshot, options)` → plan

Options: common + `quietHours`, `dedupeWindowMs` (default 10 min),
`notificationStateRetentionMs` (default 7 days), `state` (previous returned state; otherwise
`snapshot.notificationState`).

Result: `{ schema:'shall.missionControl.notifications.v1', id, generatedAt, timezone, viewerId,
quietHours:{enabled,active,start,end,timeZone,bypassUrgencies}, notifications[],
suppressed[{eventId,reason,duplicateOf?}], deferred[{eventId,notificationId,reason}],
digest, state, redaction }`.

### 3.5 Errors

`MissionControlError` has `.code` and optional `.details`. Codes used:
`missionControl/invalid-input`, `invalid-snapshot`, `invalid-filter`, `invalid-state`,
`invalid-timezone`, `viewer-required`, `missing-authority`.
Authorization denials are not errors: they simply remove the record (fail-closed). A thrown
callback is treated as a denial. Invalid data on an unauthorized record is not validated.

---

## 4. Injected snapshot contract

Every array is optional (missing → empty). Unknown input fields are ignored and never copied.
The shapes accept existing camelCase view fields and the common snake_case DB aliases.

| Key | Item shape |
|---|---|
| `workspaces` | `{ id, name?, accountId? }` |
| `projects` | `{ id, workspaceId, name?, accountId? }` |
| `goals` | `{ id, workspaceId, projectId?, title, state, priority?, ownerId?, createdAt?, updatedAt?, lastActivityAt?, deadlineAt?, completedAt?, stateReason?, blocker?, blockerStepId?, nextAction?, nextActionStepId?, eta?, etaMeasurement?, needsAction?, offline?, currentTask?, currentTaskId?, scopeChanged?, evidenceIds?, criteria?|acceptanceCriteria?, steps? }` |
| `goals[].criteria[]` | `{ id, text|title, weight>0, status?, scopeState?, approved?, inScope?, verifiedAt?, updatedAt?, reason?, evidenceId?, evidenceIds?, blocker?, nextAction? }` |
| `goals[].steps[]` / `steps` | `{ id, goalId, criterionId?, title|text, status, startedAt?, finishedAt?|completedAt?, updatedAt?, reason?, blocker?, blockedOn?, nextAction?, evidenceIds? }` |
| `runs` (alias `agents`) | `{ id, goalId, agentId?, agentName?|name?, status, currentStepId?|currentTaskId?, currentTask?, startedAt?, lastActivityAt?|updatedAt?, offline? }`; only running states included |
| `evidence` / `evidenceItems` | `{ id, goalId?, stepId?, criterionId?, kind?, title?|summary?, href?|url?, at?, verified? }` |
| `events` | `{ id, goalId?|goal_id?, stepId?|criterionId?, kind?|type?, at, title?, summary?|detail? }` |
| `approvals` | `{ id, goalId?, stepId? (or scope:'step'+scopeId), status, title?|operation?|summary?, urgency?|priority?, expiresAt?, createdAt?, requestedBy?, operation?, detail?, decisionOwnerId?, costMinor?, currency? }` |
| `costs` / `costRecords` | `{ id, goalId?, stepId?, kind:'measured'|'estimated'|'included'|'unknown' (alias actual→measured), amountMinor?|amountCents?, currency, at, category?, source? }` — non-unknown needs integer amount ≥0; unknown amount is always `null` |
| `inFlightActions` | `{ id, goalId?, stepId?, title?, status, operationId?, submittedAt?, lastCheckedAt? }` |
| `connectivity` | `{ online?: boolean, checkedAt?, lastOnlineAt? }` |
| `notificationEvents` | `{ id, type, urgency?, goalId?|goal_id?, stepId?|step_id?, dedupeKey?, at?|createdAt?, title?|summary?, body?|message?|detail? }` |
| `notificationState` | Previous notification `state` (when `options.state` omitted) |

Only `goals` are required to make a row. A goal needs `id`, `workspaceId`, a supported `state`
(and `priority` defaults to `normal`); missing/malformed ids, weights, step status, cost kinds,
currency or timestamps throw `missionControl/invalid-snapshot` so wrong numbers never leak.
Strings are trimmed and length-bounded; all text is redacted at the edge.

Notes on existing models:

- Goal view (`goals.js`) supplies `state`, `acceptanceCriteria` (mapped as `criteria`),
  `priority`, `ownerId`, `updatedAt`, `completedAt`, `deadlineAt`, `progress`, `evidenceIds`.
  The builder **recomputes** progress from criteria and ignores `goal.progress.percent`.
- Progress rows (`index.js`) supply `criteria` with `scopeState` and `status`; `acceptanceCriteria`
  and `progress` are accepted as aliases. Their `status` values map to step statuses for the
  morning report when no explicit `steps` are given.
- Budget-ledger usage kinds (`measured`, `estimated`, `included`, `unknown`, integer `amountMinor`,
  `currency`) are supported directly; the legacy `actual` kind and `amountCents` alias are
  normalised to `measured`/minor units. No FX conversion — amounts are grouped by currency.
- Approval ledger rows (`id`, `scope`, `scope_id`, `status`) map when the scope identifies a
  step (or `goalId`+`stepId` are supplied). Only pending approvals with an authorized,
  resolvable step and (if set) `decisionOwnerId === viewer.id` enter the owner-decision groups.
- The goal/approval/cost services are not imported and no DB query happens here. The Lead
  wiring must read rows, enforce viewer/authz at the API edge and pass this snapshot.

---

## 5. Limits / deliberately not in this slice

- No app.js endpoints, `index.js` re-export, database tables, scheduler, UI/Mission Control
  screen, native notifications, OS permission check, digest delivery timer, lock-screen
  renderer, or action execution (pause/retry/reassign/resume/stop/compare checkpoints).
  The pure builder returns data + canonical links only.
- No SSE/websocket live updates; callers pass a fresh snapshot and clock. No elapsed-time ETA
  inference and no AI-generated narrative; every field is a direct derivation of authorized
  records.
- No prompt/raw-log bodies, diffs or deployment receipts are modeled as separate fields.
  They can be represented as `evidence` (any `kind`) / `events` and are redacted; a caller that
  injects raw logs in an extra field will not see them in output (whitelist).
- No cross-call digest accumulation (see §2.5); no OS delivery state or notification click
  actions. `suppressed`/`deferred` are planning decisions, not delivery receipts.
- No persistence/serialization contract: the caller persists notification `state`; all other
  data is read-only input.
- Timezone correctness relies on the runtime's `Intl` database (Node v24 in tests). There is
  no per-workspace or per-user timezone beyond `options.timezone`/`quietHours.timeZone`.
- The module is intentionally strict on malformed authorized records. A malformed record that
  fails authorization is skipped before validation; a malformed authorized record throws.

---

## 6. Verification (2026-12-22, Node v24.15.0)

All commands run from `.worktrees/worker-216-mission-control`:

```bash
node --check packages/shall-product/src/missionControl.js
node --test packages/shall-product/test/missionControl.test.js
npm test --workspace packages/shall-product --silent
npm test --silent
npm run secret-scan --silent
```

| Check | Result |
|---|---|
| new test file | **26 tests, 26 pass, 0 fail** (124 ms) |
| `shall-product` package | **591 tests, 591 pass, 0 fail** (565 prior + 26 new) |
| full `npm test` | **exit 0** — aggregate of 26 workspace test blocks: **2229 tests, 2197 pass, 32 skipped, 0 fail, 0 cancelled** (80.3 s) |
| secret scan | passed — no findings |

New tests cover: weighted verified percentages; failed/skipped/waived/removed criteria;
unmeasured goals and summary weighted totals; row fields/running agents/current task/activity/
blocker/next action; ETA measured-only/confidence cap/staleness; multi-currency spend with
unknown never zero; offline/stale; all filters; summary from verified authorized records;
allow-list + hook isolation and fail-closed missing authority; unauthorized criterion
weights/evidence/events/decisions excluded; morning report sections & exact step links;
empty report shape; 24 h window boundary; criteria fallback; decision scope; redaction of
secrets/patient data/sensitive fields; deterministic ids/no mutation; notification event-id
and semantic dedupe across calls/after window; quiet-hours deferral/critical bypass/timezone
digest date; generic lock-screen copy; notification scoping; malformed input errors.

Timeline: tree-5b69afa374319480 · task `d1-mission-control` (BUILT · FIXTURE_TESTED).
Next (Lead): review/merge, add `index.js` re-export if desired, then wire `app.js` routes and
UI from actual goal/progress/cost/approval records; no wiring was done here.
