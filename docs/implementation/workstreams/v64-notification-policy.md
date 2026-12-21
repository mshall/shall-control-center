# V6.4 §9 — native notification preference + evaluation policy (pure module)

**Worker:** w64-notification-policy · **Branch:** `swarm/v64-notification-policy` · **Base:** `c9943629af64bf03bb45fec788311359042a9d31`
**Status:** BUILT + FIXTURE_TESTED (pure deterministic module + unit tests only). **Not merged or pushed. Not wired to the host, UI, HTTP routes or Swift.**
**Scope files (all new; no existing file was edited):**
- `packages/shall-product/src/notificationPolicy.js` — pure preference/evaluator policy
- `packages/shall-product/test/notificationPolicy.test.js` — 36 deterministic unit tests
- `docs/implementation/workstreams/v64-notification-policy.md` — this handoff

No `app.js`, `v3-client`, Swift/host code, migrations, existing docs or existing tests were touched. Wiring and U03 acceptance remain the lead's integration work.

## 1. What this delivers (requirement → evidence)

| Requirement | Implementation | Test evidence |
| --- | --- | --- |
| Event types: completed work, blocked, provider exhaustion, handoffs, review requests, failed builds, important remote events, recovery | `NOTIFICATION_EVENT_TYPES` (8) + `NOTIFICATION_EVENT_PROFILES`: default channels, max age, TTL, action TTL, dedupe/group windows, allowed actions, generic copy | `event-type catalogue…`, `every event type evaluates…` |
| Per-user / workspace / project / agent channels | `preferences.scopes[]` entries `{scope, scopeId, channels?, events?}`; `resolveNotificationPolicy` layers built-in → user → workspace → project → agent; within one entry `channels` then `events[type].channels`; missing project/agent scope skipped | `layered scopes resolve broadest-to-narrowest…`, `within one scope, event-specific channels…` |
| Quiet hours / time zone | `quietHours {enabled, start "HH:MM", end "HH:MM", timeZone (IANA), bypassEventTypes?}`; overnight windows; start inclusive / end exclusive; `Intl.DateTimeFormat` with explicit zone (DST-correct) | `overnight quiet hours…boundaries`, `quiet hours follow daylight-saving transitions…`, `quiet hours suppress immediate desktop delivery…` |
| Grouping | Fixed epoch-aligned `groupWindowMs` buckets keyed by account+epoch+type+group basis (`groupKey ?? resourceId ?? dedupeKey ?? event.id`); same-bucket event increments the existing notification `count`/`version`, emits no new alert; dismissed/expired/acted notifications are never regrouped | `same-window events…coalesce`, `groupKey is the fallback…buckets`, `a dismissed notification is never resurrected…` |
| Deduplication | Event `id` is an idempotency key forever; `dedupeKey` suppresses same type inside `dedupeWindowMs` against an active notification; differs by type; expires with window; dedupe checked before grouping | `idempotent replay…`, `dedupeKey suppresses repeats only inside…window` |
| Digest | Per-event `digest` channel (default off); `digest: true` supersedes immediate desktop for that type and queues a digest item with `dueAt = now + digest.windowMinutes`; `flushDigest` batches due items per workspace, rechecks authorization, drops expired/inactive/denied items, returns generic count-only summaries + removes them from the queue | `digest channel queues…flushes when due`, `digest aggregates counts…`, `digest flush re-checks authorization…` |
| Opt-in permission states / denial | `evaluatePermission({permission, optIn, now, lastRequestedAt?, cooldownMs?})` → `{desktopAllowed, shouldRequest, action, reason, nextRequestAllowedAt}`. States: `not_determined`, `authorized`, `denied`, `restricted`, `provisional`. Opt-in required before any OS prompt; denied → `open_system_settings` and never auto-re-asked; not-determined requests only outside a default 24 h cooldown | `permission gate: opt-in is required…`, `a not-determined permission is requested once per cooldown…`, `evaluator gates desktop by opt-in and permission…` |
| Permission / authorization recheck hooks | `authorize(context)` is required for delivery, digest flush and actions and is invoked at each decision; fail closed on missing / false / throw / unrecognised result. Hook receives only opaque ids, phase and action kind; context is frozen; thrown errors are not surfaced. Must be synchronous (Promise → `async_authorization_not_supported`) | `authorization recheck hook is mandatory, fails closed…`, `digest flush re-checks authorization…`, `action requests reject…`, `successful action is single-use…` |
| Opaque IDs | Every id is a bounded token (`[A-Za-z0-9][A-Za-z0-9._:-]*`, ≤128 chars; authEpoch ≤64); derived ids are SHA-256: `ntf_…`, `grp_…`, `act_…`, `dig_…`, `dgt_…`; whitespace/prose/oversized ids rejected | `event validation accepts only opaque identifiers…`, `lock-screen payload…opaque ids only…`, `accepted event records…` |
| Minimal lock-screen text | Desktop copy is **title-only generic per-type text, body `""`**; desktop payload has no resource ids, counts-as-text, names or free-form content; action descriptors are `{id, kind}` only. In-app copy is generic; resource refs live only in the in-app `resource` block | `lock-screen payload is title-only generic copy…`, `every event type evaluates…` |
| Stale notification / action rejection | Event older than per-type `maxAgeMs` → `stale_event`; future event → `event_in_future`; notification expiry → `notification_expired`; action expiry → `action_expired`; action bound to `notificationVersion` snapshot → `stale_notification` (e.g. after grouping/another action); replay → `action_already_used`; inactive → `notification_inactive` | `stale and future events…`, `action requests reject wrong account, epoch…`, `notification expiry and action expiry…`, `same-window events…` (stale snapshot), `dismiss…` |
| Account-switch clearing | `switchAccount(state,{accountId, authEpoch, now})` clears notifications, groups, digest queue and actions on account change **or** authEpoch rotation, sets `switchedAt`, returns cleared counts + all notification ids to withdraw; same account+epoch is a no-op. Old-account events/actions are then rejected (`account_mismatch` / `epoch_mismatch`) | `account switch clears every prior notification…` |
| No secrets / private content | Event schema is exact: `id,type,occurredAt,accountId,workspaceId` + optional `projectId,agentId,resourceId,dedupeKey,groupKey` (all opaque). `title/body/summary/path/url/...` are unknown fields → `invalid_event`. Output copy comes only from frozen generic constants. State records contain no copy/content fields | `event validation…`, `evaluator rejects content-bearing events…`, `lock-screen payload…state carries no content fields` |
| Serialization / validation | Strict `validatePreferences` / `validateNotificationState` (exact keys, bounds, enums, canonical UTC timestamps, derived-id + cross-reference checks) and canonical `serialize*` / `deserialize*` (byte-size limits 64 KiB prefs / 512 KiB state); state snapshot round-trips | `default preferences are canonical…`, `state round-trips…tampering is rejected`, `state is bounded…pruned` |
| Deterministic, no platform I/O | Only `node:crypto` imported; no fs/net/child_process/timers/fetch/Date.now/process.*. All `now` inputs are caller-supplied canonical ISO strings; ids are SHA-256; quiet hours use explicit `Intl` time zone + runtime tzdata. Inputs are never mutated (frozen-input test) | `evaluator rejects…accepts frozen inputs`, `the module is pure…`, `state is bounded…` (202-event loop) |

**Acceptance honesty:** this is a pure policy layer, not native notifications. U03 remains **not passed** until the host actually requests permission via `UNUserNotificationCenter` (or equivalent), presents/withdraws notifications, routes actions through `requestAction` and clears on account switch. Existing `proactiveOsNotify.js` (osascript) was left untouched.

## 2. Public API (`packages/shall-product/src/notificationPolicy.js`)

Constants:
`NotificationPolicyError` (`.code`), `NOTIFICATION_PREFERENCES_SCHEMA`, `NOTIFICATION_STATE_SCHEMA`, `NOTIFICATION_SCHEMA_VERSION`,
`NOTIFICATION_CHANNELS` = `['in_app','desktop','digest']`, `NOTIFICATION_EVENT_TYPES`, `NOTIFICATION_SCOPE_KINDS`,
`NOTIFICATION_PERMISSION_STATES`, `NOTIFICATION_ACTION_KINDS`, `NOTIFICATION_PERMISSION_MESSAGES`,
`NOTIFICATION_EVENT_PROFILES`, `NOTIFICATION_EVENT_COPY`, `NOTIFICATION_LOCK_SCREEN_COPY`, `NOTIFICATION_DIGEST_COPY`, `NOTIFICATION_LIMITS`.

| Function | Behaviour |
| --- | --- |
| `isOpaqueId(value, maxChars=128)` | token-grammar predicate |
| `createDefaultPreferences({updatedAt, revision=1})` | validated default document: immediate in-app + desktop, digest off, quiet hours off (22:00–07:00 UTC), no scopes |
| `validatePreferences(doc)` | strict validation; returns fresh canonical clone (scopes sorted user→workspace→project→agent then scopeId); throws `invalid_preferences` |
| `serializePreferences(doc)` / `deserializePreferences(text)` | canonical JSON, ≤64 KiB, validated on both sides |
| `resolveNotificationPolicy(prefs, {accountId, workspaceId, projectId?, agentId?})` | `{scopeIds, channelsByType, quietHours, digest, matchedScopes}` |
| `validateNotificationEvent(event)` | strict signal validation → normalized object with null optional fields |
| `localMinuteOfDay(now, timeZone)` / `isWithinQuietHours(now, quietHours)` | explicit-IANA-zone quiet-hours helpers (`invalid_now` / `invalid_quiet_hours` on bad input) |
| `evaluatePermission({permission, optIn=false, now, lastRequestedAt=null, cooldownMs?})` | see permission table below |
| `createNotificationState({accountId, authEpoch})` | empty state `{schema, schemaVersion, accountId, authEpoch, switchedAt: null, notifications: [], groups: [], digestItems: [], actions: []}` |
| `validateNotificationState(state)` | strict validation incl. bounds, derived action ids, cross-references; fresh canonical clone; throws `invalid_state` |
| `serializeNotificationState(state)` / `deserializeNotificationState(text)` | canonical JSON, ≤512 KiB |
| `evaluateNotification(state, {event, preferences, permission, optIn, now, authorize, lastRequestedAt?})` | one pure event decision; returns next state + deliveries/queue/suppression |
| `flushDigest(state, {now, authorize})` | returns due digest summaries, removes due items, runs per-item authorization recheck |
| `requestAction(state, {accountId, authEpoch, notificationId, actionId, notificationVersion, now, authorize})` | action gate + consume |
| `switchAccount(state, {accountId, authEpoch, now})` | account / epoch switch clearing |

### Event signal (no free-form content)

```json
{
  "id": "evt_…", "type": "failed_build", "occurredAt": "2026-12-21T18:00:00.000Z",
  "accountId": "acct_…", "workspaceId": "ws_…",
  "projectId": "proj_…", "agentId": "agent_…", "resourceId": "res_…",
  "dedupeKey": "dedupe_…", "groupKey": "group_…"
}
```
Only `id,type,occurredAt,accountId,workspaceId` are required; the rest default null. **Any other field (title/body/summary/path/url/name/…) throws `invalid_event`.**

### Preferences document

```json
{
  "schema": "shall-notification-preferences", "schemaVersion": 1, "revision": 1,
  "updatedAt": "2026-12-21T18:00:00.000Z",
  "quietHours": { "enabled": true, "start": "22:00", "end": "07:00", "timeZone": "Asia/Dubai", "bypassEventTypes": ["failed_build"] },
  "digest": { "windowMinutes": 60 },
  "scopes": [
    { "scope": "user", "scopeId": "acct_…", "channels": { "desktop": false } },
    { "scope": "workspace", "scopeId": "ws_…", "channels": { "desktop": true } },
    { "scope": "project", "scopeId": "proj_…", "events": { "failed_build": { "channels": { "desktop": true, "digest": true } } } },
    { "scope": "agent", "scopeId": "agent_…", "events": { "failed_build": { "channels": { "desktop": true } } } }
  ]
}
```

Resolution order is **built-in defaults → user → workspace → project → agent**. Each matching scope entry overrides the previous layer; inside one entry `channels` applies to all types first, then `events[type].channels` overrides that type. Scope `user` matches `accountId`; missing project/agent input simply skips those layers. Unknown fields, unknown channels/types, duplicate `scope:scopeId`, empty overrides, invalid clocks/zones, bad digest window and non-boolean values are rejected.

### Event-type defaults

| type | channels (in_app/desktop/digest) | maxAge | notification TTL | action TTL | dedupe window | group window | actions |
| --- | --- | --- | --- | --- | --- | --- | --- |
| completed_work | on/on/off | 30 m | 24 h | 2 h | 10 m | 15 m | open, dismiss |
| blocked | on/on/off | 60 m | 24 h | 2 h | 10 m | 15 m | open, dismiss, acknowledge |
| provider_exhaustion | on/on/off | 15 m | 4 h | 60 m | 5 m | 15 m | open, dismiss, retry |
| handoff | on/on/off | 60 m | 24 h | 4 h | 10 m | 15 m | open, dismiss, accept, decline |
| review_request | on/on/off | 120 m | 48 h | 24 h | 15 m | 30 m | open, dismiss, approve, request_changes |
| failed_build | on/on/off | 30 m | 24 h | 2 h | 10 m | 15 m | open, dismiss, retry |
| important_remote_event | on/on/off | 15 m | 4 h | 60 m | 5 m | 15 m | open, dismiss |
| recovery | on/on/off | 60 m | 4 h | 60 m | 10 m | 15 m | open, dismiss |

`expiresAt = occurredAt + ttl`; `action.expiresAt = min(now + actionTtl, expiresAt)`. Copy is per-type generic (`NOTIFICATION_EVENT_COPY`); lock-screen copy is `{title, body: ""}`. Digest copy is `"1 update ready"` / `"N updates ready"` + generic body.

### `evaluateNotification` result

On success (`ok:true`):

```json
{
  "ok": true, "code": "accepted", "state": { }, "notification": { },
  "actions": [ { "id": "act_…", "kind": "open", "expiresAt": "…" }, { "id": "act_…", "kind": "dismiss", "expiresAt": "…" } ],
  "deliveries": [ { "channel": "in_app", "notificationId": "ntf_…", "type": "completed_work", "version": 1, "count": 1,
      "createdAt": "…", "expiresAt": "…", "copy": { "title": "Work completed", "body": "Open Shall Control Center to view details." },
      "actions": [ { "id": "act_…", "kind": "open", "expiresAt": "…" } ],
      "resource": { "workspaceId": "ws_…", "projectId": null, "agentId": null, "resourceId": null } },
    { "channel": "desktop", "notificationId": "ntf_…", "type": "completed_work", "version": 1, "count": 1,
      "createdAt": "…", "expiresAt": "…", "copy": { "title": "Work completed", "body": "" },
      "actions": [ { "id": "act_…", "kind": "open" } ] } ],
  "digestQueued": null, "suppressed": [ { "channel": "digest", "reason": "muted" } ],
  "duplicateOf": null, "grouped": false, "groupId": "grp_…",
  "permission": { "permission": "authorized", "optIn": true, "desktopAllowed": true, "shouldRequest": false,
                  "action": "none", "reason": "authorized", "nextRequestAllowedAt": null },
  "authorization": { "allowed": true, "code": "allowed" }
}
```

- `suppressed` lists every channel that produced no delivery/queue with its reason, sorted `in_app, desktop, digest`.
- `actions` is the current action-descriptor list for the affected notification (`{id,kind,expiresAt}`; `[]` on rejection). It is returned for `accepted` and for `grouped` (where the notification's version was bumped and the host should re-render with this snapshot).
- `deliveries` is `in_app` then `desktop`. `digest` is queued (not delivered); `digestQueued` is the queue item `{id,notificationId,eventId,type,workspaceId,projectId,agentId,queuedAt,dueAt}`.
- Channel policy: digest enabled → desktop suppressed `digest` and digest queued (in-app remains immediate); else quiet hours (unless type in `bypassEventTypes`) → desktop suppressed `quiet_hours`; else desktop requires opt-in + `authorized`/`provisional` permission, otherwise suppressed with the permission reason (`opt_in_required`, `permission_not_determined`, `permission_request_cooldown`, `permission_denied`, `permission_restricted`); else desktop delivered.
- `permission` is returned on every evaluation so the host knows whether to show an opt-in, request the OS prompt, open System Settings, wait, or do nothing.
- Rejection codes (all with state equal to the validated input clone, no new record): `duplicate` (+`duplicateOf`), `grouped` is `ok:true` though; `muted`, `stale_event`, `event_in_future`, `account_mismatch`, `authorization_denied`/`authorization_error`/hook custom code.

**Grouping:** `ok:true, code:"grouped", grouped:true, deliveries:[]`; the single existing `notification` gets `count+1`, `version+1`, updatedAt, extended expiry, `eventIds` appended (bounded to last 20), and `actions` carries the refreshed descriptors bound to the new version. `suppressed` = enabled channels with reason `grouped`. No new digest item (flush uses the notification's `count`). Because version bumps, actions bound to the earlier snapshot are stale (`stale_notification`).

### Permission evaluation

`evaluatePermission` returns `{permission, optIn, desktopAllowed, shouldRequest, action, reason, nextRequestAllowedAt}`:

| condition | desktopAllowed | shouldRequest | action | reason |
| --- | --- | --- | --- | --- |
| `optIn:false` (any OS state) | false | false | `enable_opt_in` | `opt_in_required` |
| authorized / provisional | true | false | `none` | `authorized` / `provisional` |
| denied | false | false | `open_system_settings` | `permission_denied` |
| restricted | false | false | `none` | `permission_restricted` |
| not_determined, no request in cooldown | false | true | `request_permission` | `permission_not_determined` |
| not_determined, inside cooldown | false | false | `wait` | `permission_request_cooldown` (+ `nextRequestAllowedAt`) |

### Authorization hook contract

`authorize(context)` must be a **synchronous** function and is called once per evaluated delivery, per due digest item and per action request. Allowed results: `true` or `{allowed:true, code?}`; anything else is a denial (custom lowercase hook codes are preserved). Throws → `authorization_error`; missing hook → `authorization_required` (throws); thenable → `async_authorization_not_supported` (throws). Context (frozen, opaque only):

- delivery: `{phase:'delivery', accountId, authEpoch, eventId, eventType, workspaceId, projectId, agentId, resourceId, occurredAt}`
- digest: `{phase:'digest', accountId, authEpoch, notificationId, eventId, eventType, workspaceId, projectId, agentId, resourceId, notificationVersion}`
- action: `{phase:'action', accountId, authEpoch, notificationId, eventId, eventType, workspaceId, projectId, agentId, resourceId, notificationVersion, actionId, actionKind}`

The host must re-check its live principal/session/membership/role state here; the module never decides authorization from ids alone and fails closed.

### Digest flush

`flushDigest(state, {now, authorize})` → `{state, digests[], suppressed[]}`. Only items with `dueAt <= now` are processed; each is re-authorized (`phase:'digest'`). Dropped items append `{digestItemId, notificationId, reason}` with `notification_inactive`, `notification_expired`, `notification_not_found`, `authorization_denied`, `authorization_error` or a custom hook code. Digests are grouped per workspace, sorted by workspaceId:

```json
{ "id": "dgt_…", "accountId": "acct_…", "authEpoch": "epoch_…", "workspaceId": "ws_…",
  "count": 3, "countsByType": { "completed_work": 2, "failed_build": 1 },
  "notificationIds": ["ntf_…", "ntf_…"], "itemIds": ["dig_…"], "createdAt": "…",
  "copy": { "title": "3 updates ready", "body": "Open Shall Control Center to review." } }
```

Counts sum `notification.count`, so grouped events count correctly. **Digest flush deliberately performs authorization recheck only, not OS permission gating** — if a host surfaces a digest as a desktop notification it must still call `evaluatePermission` (opt-in + authorized/provisional) before doing so. Digest output contains only counts + opaque ids + generic copy.

### Action requests

`requestAction(state, {accountId, authEpoch, notificationId, actionId, notificationVersion, now, authorize})`:
- Denial codes (in order): `account_mismatch`, `epoch_mismatch`, `notification_not_found`, `action_not_found`, `action_already_used`, `stale_notification` (version mismatch or `now < createdAt`), `notification_expired`, `action_expired`, `notification_inactive`, then authorization failures. Denials never consume the action and return an unchanged validated state clone.
- Success: `{ok:true, code:'action_allowed', effect:'acted'|'dismissed', notification:{status, version: previous+1, updatedAt}, action:{id, kind}, authorization}`; the action's `consumedAt` is set. `dismiss` sets status `dismissed`; all other kinds set `acted`. Version bump invalidates every older snapshot/other pending action for that notification; replaying the consumed id gives `action_already_used`.
- The host performs the actual effect only after this recheck; `open` is a user-visible action only, no external effect occurs here.

### Account switch

`switchAccount(state, {accountId, authEpoch, now})` → `{state, changed, cleared}`:
- Different account **or** different `authEpoch` → new empty state bound to the new pair with `switchedAt = now`; `cleared = {notifications, groups, digestItems, actions, notificationIds}` (`notificationIds` = all prior notifications to withdraw from the OS center). Nothing from the old account remains in state.
- Same account + same epoch → `changed:false`, zero counts, unchanged content.
- Subsequent old-account event → `account_mismatch`; old action with new account → `account_mismatch`; new account with old epoch → `epoch_mismatch`.

### State document

`{schema:"shall-notification-state", schemaVersion:1, accountId, authEpoch, switchedAt, notifications[], groups[], digestItems[], actions[]}`.
Notification record fields: `id,eventId,type,workspaceId,projectId,agentId,resourceId,dedupeKey,groupId,version,count,status,createdAt,updatedAt,occurredAt,expiresAt,eventIds` — no copy/content fields. Status: `active|dismissed|acted`. State is strict-validated on every entry point; tampering (unknown fields, altered/derived action ids, dangling references, non-canonical timestamps, over-limit arrays) throws `invalid_state`. Bounds enforced during evaluation: drop oldest notifications and their groups/digest items/actions.

### Limits (`NOTIFICATION_LIMITS`)

| limit | value |
| --- | --- |
| opaque id chars / authEpoch chars | 128 / 64 |
| serialized preferences / state | 64 KiB / 512 KiB |
| scopes per prefs document | 100 |
| notifications / groups / actions / digest items | 200 / 200 / 1000 / 500 |
| eventIds kept per notification | 20 |
| digest window | 1–1440 minutes |
| permission re-ask cooldown | 24 h (overridable per call, non-negative integer) |

Error codes from validation: `invalid_preferences`, `invalid_event`, `invalid_state`, `invalid_action_request`, `invalid_argument`, `invalid_now`, `invalid_permission_state`, `invalid_quiet_hours`, `payload_too_large`, `authorization_required`, `async_authorization_not_supported`.

## 3. Host usage sketch (wiring is the lead's call)

```js
import {
  createDefaultPreferences, createNotificationState, evaluateNotification,
  evaluatePermission, flushDigest, requestAction, switchAccount,
} from '@shall/shall-product/src/notificationPolicy.js';

let state = createNotificationState({ accountId, authEpoch });       // per signed-in session, persisted by host
const preferences = createDefaultPreferences({ updatedAt: nowIso });  // user-edited copies bump revision/updatedAt

// OS permission snapshot is read by the host; Shall opt-in is separate.
const permission = evaluatePermission({ permission: osStatus, optIn, now: nowIso, lastRequestedAt });
// permission.action: enable_opt_in | request_permission | wait | open_system_settings | none

const decision = evaluateNotification(state, {
  event, preferences, permission: osStatus, optIn, now: nowIso,
  authorize: (ctx) => hostRecheck(ctx),   // synchronous, live principal/membership check
});
state = decision.state;
for (const delivery of decision.deliveries) hostPresent(delivery);  // delivery.copy is generic
if (decision.digestQueued) hostScheduleFlush(decision.digestQueued.dueAt);

// later, when due:
const flushed = flushDigest(state, { now: nowIso, authorize: (ctx) => hostRecheck(ctx) });
state = flushed.state;
for (const digest of flushed.digests) hostPresentDigest(digest);

// native action click:
const result = requestAction(state, {
  accountId, authEpoch, notificationId, actionId,
  notificationVersion: shownVersion, now: nowIso,
  authorize: (ctx) => hostRecheck(ctx),
});
if (result.ok) { state = result.state; hostApply(result.action.kind); }

// account switch / re-auth:
const switched = switchAccount(state, { accountId: nextAccountId, authEpoch: nextEpoch, now: nowIso });
withdrawFromOsCenter(switched.cleared.notificationIds);
state = switched.state;
```

Add a host timer only for digest flush (or call flushDigest on foreground/reconnect); this module has no timers.

## 4. Verification (run in the worktree)

```bash
cd packages/shall-product
node --test test/notificationPolicy.test.js
# ℹ tests 36  ℹ pass 36  ℹ fail 0  (duration ~0.5s)
node --test test/*.test.js
# ℹ tests 340 ℹ pass 340 ℹ fail 0
```

All fixtures use fixed UTC timestamps and injected `authorize` hooks; no network, filesystem or platform permission APIs are exercised. The only I/O in the test file is reading the source for the static boundary assertion.

## 5. Limits / not claimed (integration notes)

- **Not wired** to `app.js`, runtime routes, `v3-client`, Swift `UNUserNotificationCenter`/`NSUserNotification`, DB, scheduler or settings UI. No actual OS prompt/refusal/presentation/action was exercised; U03 remains pending integration.
- **No platform I/O by design:** the host must read the OS permission state, do opt-in UX, actually request permission, present/withdraw notifications, and call `flushDigest` when due. The module only decides policy and returns JSON.
- **Identifier opacity is a caller contract** — token shape blocks whitespace/prose/oversize, but cannot detect a name hidden inside a valid token. Producers must mint random/prefixed opaque ids and never put names/paths/text/secrets in ids.
- **Authorization hook is the authority boundary** — the module only enforces that a synchronous hook is called and fails closed. A host that always returns `true` has not authenticated anything. Hook context contains opaque ids only.
- **Digest permission** is not checked inside `flushDigest`; hosts must gate desktop digest presentation through `evaluatePermission`. Digest items themselves are not permission-gated.
- **Time zone** evaluation relies on the runtime's ICU tzdata (`Intl.DateTimeFormat`); deterministic for fixed inputs in a given runtime (tests cover a DST transition). All other time is caller-supplied.
- **Serialization is validated, not authenticated** (no signing); persisted state should live in the host's trusted per-account store. Do not persist one account's state into another's.
- **Grouping buckets are fixed epoch-aligned windows**, not sliding; a boundary creates a new group. Grouped events do not re-deliver desktop; they bump the version (earlier action snapshots become stale).
- **Scope precedence is fixed** built-in → user → workspace → project → agent; there is no workspace "locked/mandatory" override in v1.
- **No new channel types** (no email/SMS/push/webhook), no snooze UI, no action-effect execution, no notification history browser beyond the bounded state records.

## 6. Scope check

`git diff --name-status c994362..HEAD` (plus this commit) must list exactly:
`A packages/shall-product/src/notificationPolicy.js`, `A packages/shall-product/test/notificationPolicy.test.js`, `A docs/implementation/workstreams/v64-notification-policy.md`.
No merge, rebase, push or edits outside the assigned worktree.
