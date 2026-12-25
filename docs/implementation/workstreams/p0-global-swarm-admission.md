# P0-GLOBAL-SWARM-ADMISSION — Global Vanthor swarm admission control (25 Dec 2026)

> **Status:** BUILT · FIXTURE_TESTED (30/30) · **UNWIRED** in `app.js` (exact hook below) · local branch only — no push / PR / merge / network
> **Tree:** `tree-5b69afa374319480` · **Task:** P0-GLOBAL-SWARM-ADMISSION · **Founder directive:** UNIFIED DISTRIBUTED INTELLIGENCE + GIT/CI ADDENDUM
> **Branch:** `swarm/p0-global-swarm-admission` · **Worktree:** `.worktrees/worker-782-global-swarm-admission` · **Base HEAD:** `b800ec80eea22e75787d773997adb7e9e7099a75`
> **Register coverage:** Cap 8 (Autonomous Agent Supervisor), Cap 9 (Distributed Compute Orchestrator), Cap 34 (Reliability & Distributed Execution Correctness); audits A / C.

This is an admission/lease **component**, not a distributed scheduler. It does not start, stop, migrate or schedule agents and it makes no cross-machine claim. It gives the scheduler / agent-dispatch seam one authoritative, durable, fenced Vanthor concurrency budget shared by every device.

## 1. Delivered files (all new; no existing file edited)

| File | What |
|---|---|
| `packages/shall-product/src/globalSwarmAdmission.js` | The module (only import: `node:crypto`). |
| `packages/shall-product/test/globalSwarmAdmission.test.js` | 30 pure/integration tests on real temp SQLite files; synthetic agents/devices only. |
| `docs/implementation/workstreams/p0-global-swarm-admission.md` | This workstream record and integration hook. |

No `app.js` / `v3-client.js`, policy, evidence, goal or CI-gate file was touched. No migration file and no `schema_migrations` row was added. No Kiorly setting was read or changed.

## 2. Public API

```js
import { createGlobalSwarmAdmission, withAdmittedSwarmLease }
  from '../../../packages/shall-product/src/globalSwarmAdmission.js';

const admission = createGlobalSwarmAdmission({ db, maxGlobal: 8 /* default */ });
```

`createGlobalSwarmAdmission(options)` validates configuration synchronously and returns an
immutable service object:

| Method | Purpose |
|---|---|
| `acquire(request)` | One admission decision + durable lease handle. Sweeps expired leases first, inside the same `BEGIN IMMEDIATE` transaction. |
| `renew({ leaseId, fencingToken, agentId?, ttlMs? })` | Extends an active lease (`expiresAt = now + ttl`), records heartbeat. Rejects expired / revoked / released / stale-fence / wrong-agent. |
| `release({ leaseId, fencingToken, agentId?, reason? })` | Completes/releases an active lease and its active descendants. Terminal leases cannot be released again. |
| `revoke(leaseIdOr {leaseId, reason?})` | Admin-only revocation; cascades to the whole active subtree; idempotent for an already-revoked lease. |
| `verifyLease({ leaseId, fencingToken, agentId? })` | Read-only fence check for use **immediately before a side effect / commit**. Never writes. |
| `sweepExpired()` | Explicit sweep; returns `{ count, expired: [...] }`. Also runs automatically at the top of every write. |
| `status()` | Read-only Mission Control view: active total, per-device, per-priority, per-role, capacity, active leases (no fencing tokens), audit counters. |
| `inventory({ states?, includeEnded?, limit? })` | Read-only bounded lease inventory with **effective** state. Default: active only. **Fencing tokens are never included.** |
| `getLease(leaseId)` | Read-only single lease view (effective state; no fencing token). |
| `listAuditEvents({ limit?, type? })` | Newest-first bounded audit feed. |
| `auditCounts()` | Retained-event counters: `acquire, reject, renew, release, expire, revoke, out-of-scope, total`. |
| `getPolicy()` | Frozen policy snapshot. |

Also exported: `withAdmittedSwarmLease(admission, request, run)`, `readGlobalSwarmAdmissionPolicy(db)`,
`GlobalSwarmAdmissionError` (code prefix `global-swarm-admission/…`), `GLOBAL_SWARM_ADMISSION_SCHEMA`,
`GLOBAL_SWARM_ADMISSION_POLICY_KEY`, `GLOBAL_SWARM_ADMISSION_REASONS`,
`GLOBAL_SWARM_ADMISSION_LEASE_STATES`, `GLOBAL_SWARM_ADMISSION_PRIORITIES`, defaults.

### Request shape

```js
admission.acquire({
  agentId: 'agent-123',            // required, owned by the scheduler
  deviceId: 'device-a',            // required
  role: 'worker',                  // optional, default 'worker' (e.g. cloud/local/remote/specialist/reviewer/subagent/lead-orchestrator)
  priority: 'normal',              // optional: 'lead' | 'critical' | 'normal' (lead roles default to 'lead')
  product: 'vanthor',              // optional, default 'vanthor'
  parentLeaseId: null,             // optional: link a nested child to its parent's lease
  taskId: null,                    // optional
  idempotencyKey: null,            // optional; unique acquire key
  ttlMs: 120000,                   // optional; default defaultTtlMs, must be <= maxTtlMs
});
```

**Depth is server-derived** (`parent.depth + 1`, root `= 0`). A request carrying `depth` (or `parentId`,
which is a read-only lease field) is rejected as `invalid-input`. A child needs an **active parent lease**
AND its own capacity: parent + child + grandchild all count toward the same global budget.
Field aliases are accepted for convenience: `ownerId` → `agentId`, `device` → `deviceId`, `project` →
`product`; supplying both with different values is `invalid-input`. Lease views also expose `ownerId`
and `project` alongside the canonical `agentId` / `product`.

### Decisions and reason codes

An admitted `acquire` returns the **lease handle** including `fencingToken`:

```js
{ ok: true, decision: 'admitted', admitted: true, governed: true, reasonCode: 'admitted',
  replayed: false, at, lease: { leaseId, agentId, deviceId, role, priority, product,
  parentLeaseId, parentId, taskId, depth, state: 'active', fencingToken,
  createdAt, heartbeatAt, expiresAt, updatedAt, endedAt, endReason } }
```

A denial returns `{ ok:false, decision:'denied', admitted:false, governed:true, reasonCode, details, at, lease:null }`.

| reasonCode | When |
|---|---|
| `admitted` | lease created (or idempotent replay: `replayed: true`, same leaseId + fencingToken). |
| `out-of-scope` | ungoverned product (default `kiorly`): `decision: 'not-governed', admitted: true, governed: false, lease: null`. Never counted / throttled / revoked. |
| `capacity` | global Vanthor cap reached (active >= `maxGlobal`). |
| `priority-reserve` | only reserved seats remain and the requester is not reserve-eligible (`details: {activeCount, maxGlobal, leadReserve, reservedFor}`). |
| `device-limit` | per-device limit reached (`details: {deviceId, deviceActive, deviceLimit}`). |
| `duplicate` | agent already holds an active lease (`details.activeLeaseId`). One active lease per agentId (partial unique index). |
| `parent-invalid` | parent lease missing or no longer active (`details.parentState`: missing/expired/released/revoked). |
| `max-depth` | derived depth exceeds `maxDepth` (`details: {depth, maxDepth}`). |
| `expired` | lease TTL elapsed (detected logically, swept before counts). |
| `revoked` | operator-revoked lease. |
| `released` | lease completed already. |
| `stale-fencing-token` | wrong / older fencing token. |
| `forbidden` | agentId does not match the lease's owner, or priority `'lead'` requested by a role not in `leadRoles`. |
| `idempotency-conflict` | same idempotency key with a different request fingerprint. |
| `not-found` | unknown leaseId. |
| `renewed` / `released` / `revoked` / `active` | success / verify reason codes. |

Renew success returns `{ ok:true, decision:'renewed', renewed:true, reasonCode:'renewed', lease }`.
Release success returns `{ ok:true, decision:'released', released:true, reasonCode:'released', lease, cascaded: [...] }`.
Revoke returns `{ ok:true, decision:'revoked', revoked:true, idempotent, lease, cascaded: [...] }`.

Malformed inputs and invalid configuration throw `GlobalSwarmAdmissionError` with an explicit code
(`invalid-input`, `invalid-option`, `invalid-policy`, `invalid-db`, `invalid-clock`, `invalid-lease-id`,
`lease-id-collision`). They never create or mutate a lease.

## 3. Configuration (all optional; defaults shown)

| Option | Default | Notes |
|---|---:|---|
| `db` | — | existing `node:sqlite` `DatabaseSync` handle (required). |
| `maxGlobal` | 8 | active Vanthor agents including Lead Orchestrator. |
| `hardMaxGlobal` | 8 | founder ceiling; `maxGlobal > hardMaxGlobal` is rejected. Raise only deliberately. |
| `defaultTtlMs` | 120000 | TTL when the request omits `ttlMs`. |
| `maxTtlMs` | 1800000 | max TTL for a single acquire/renew. |
| `maxDepth` | 4 | max nesting depth (root = 0); `null` = no explicit limit. |
| `perDeviceLimits` | `{}` | e.g. `{ 'device-a': 4, 'device-b': 4 }`; unlisted devices only hit the global cap. |
| `leadReserve` | 0 | seats at the top of the cap usable only by reserve-eligible classes / lead roles. Default 0 so a bare cap of 8 admits 8 of any priority. Set e.g. 1 to reserve one seat for Lead/critical. |
| `reserveEligiblePriorities` | `['lead','critical']` | who may use reserved seats (set `['lead']` for a strict lead-only reserve). |
| `leadRoles` | lead, lead-orchestrator, lead_orchestrator, lead orchestrator, orchestrator, chief-orchestrator | roles allowed to use priority `'lead'`; a lead role defaults its priority to `'lead'`. |
| `ungovernedProducts` | `['kiorly']` | never governed by this module. Any unknown product stays governed (fail-closed against typo bypass). |
| `auditLimit` | 500 | retained ring rows in `global_swarm_admission_events` (1..100000). |
| `mirrorAuditEvents` | true | mirror one small row per event into existing `audit_events` (`action = 'swarm.admission.<type>'`). Skipped if the table is absent. |
| `useStoredPolicy` | true | read optional defaults from `workforce_settings` row `global_swarm_admission.policy.v1`; explicit options override it. Never written. |
| `now` | `() => Date.now()` | injected clock for deterministic tests. |
| `leaseIdGenerator` | `gsa_<uuid>` | id factory. |
| `busyTimeoutMs` | 5000 | `PRAGMA busy_timeout` for multi-connection contention. |

**Priority/reserve semantics.** `leadReserve = N` with `maxGlobal = M` means non-eligible agents are
rejected (`priority-reserve`) once `active >= M - N`; reserve-eligible priorities (or lead roles) may use
the remaining seats up to the hard global cap `M`. Normal agents never exceed `M - N`. Priority never
raises the cap; nothing is pre-empted. Priority `'lead'` from a non-lead role is `forbidden` (no
self-elevation). A caller-supplied `role` is still the scheduler's assertion — see trust boundary.

**Kiorly.** `product: 'kiorly'` → allowed without a lease, not counted, not in the lease table, no Kiorly
setting read/written. Only one `out-of-scope` audit event is recorded. It is not affected by the
Vanthor cap, per-device limits, reserve or revocation.

## 4. Persistence and audit (additive lazy tables; no migration)

Created in the caller's existing SQLite database with `CREATE TABLE IF NOT EXISTS` (same pattern as
`watchdogRecovery.js`):

| Table | Role |
|---|---|
| `global_swarm_admission_state` | single row: monotonic `last_fencing_token` counter (self-heals to max persisted token on reopen). |
| `global_swarm_admission_leases` | durable leases: lease_id, idempotency_key (UNIQUE), request_fingerprint, agent_id, device_id, role, priority, product, parent_lease_id, parent_agent_id, task_id, depth, state CHECK(active/released/expired/revoked), fencing_token (UNIQUE), created_at, heartbeat_at, expires_at, updated_at, ended_at, end_reason. |
| `global_swarm_admission_events` | bounded audit ring: seq, at, type, operation, lease_id, agent_id, device_id, role, priority, product, depth, task_id, reason_code, detail_json. |

Indexes: partial unique active agent (`WHERE state='active'`), state+expiry, device+state, parent;
event type. No existing table is altered or dropped; no `schema_migrations` row is inserted.

- **Audit event types:** `acquire`, `reject`, `renew`, `release`, `expire`, `revoke`, `out-of-scope`.
- **Bounded:** only the latest `auditLimit` rows are retained (PRAGMA-safe `DELETE` of older seq); payload
  details are whitelisted primitives truncated to <=1000 chars. **No fencing tokens, no idempotency keys,
  no request fingerprints, no secret material.**
- **Mirror:** when existing `audit_events` exists, each event also inserts one row in the same transaction
  (`id = gsa_<seq>_<type>`, `action = 'swarm.admission.<type>'`, payload = safe metadata only). The global
  `audit_events` ledger keeps its own existing retention semantics (not managed here).
- **Optional policy store:** `workforce_settings` key `global_swarm_admission.policy.v1` (JSON object using
  the config keys above). Read-only; malformed JSON fails closed with `invalid-policy`.

## 5. Security / fencing model

- **Fencing token is the capability.** `acquire`/`renew` return `lease.fencingToken`; persistent views
  (`status`, `inventory`, `getLease`) never include it, and neither do audit rows.
- `renew`, `release`, `verifyLease` require `leaseId` + `fencingToken`. If `agentId` is supplied it must
  equal the lease owner (`forbidden`). A token from an earlier lease is `stale-fencing-token`; a stale
  holder cannot write, renew, release or verify.
- **Monotonic counter**: one persisted `last_fencing_token`; every new lease gets `max + 1`, never reused
  after release/expiry/revocation or reopen. (Lease ids come from randomUUID by default.)
- **Terminal states are final**: expired/revoked/released leases can never be renewed or released again.
  Expiry is effective logically (`expires_at <= now`) even before a sweep; every write sweeps first in the
  same transaction, so reclaim creates a fresh token and never a second active lease for the same agent.
- **Cascade**: releasing or revoking a parent invalidates its active descendants in the same transaction
  (released/revoked; expiry sweep marks orphans expired with `parent-expired`). A child is valid only while
  its whole parent chain is active. A child cannot bypass the cap or depth limit.
- **One active lease per agentId** enforced by a partial unique index plus an explicit duplicate check.
- **Revoke is an admin operation** (no fencing token needed — it removes authority). Do not expose it to
  agents / unprivileged routes.
- **Trust boundary:** this component does not authenticate callers. The scheduler must pass the role and
  product from its authoritative records; a caller that can lie about role could claim a lead role.
- **Idempotency**: `idempotencyKey` is UNIQUE for the lifetime of the row. Same key + same fingerprint →
  same lease handle (`replayed: true`), no extra capacity. Same key + different request →
  `idempotency-conflict`. Replay after release/expiry returns a denial carrying the old lease view
  (`replayed: true`) — never a new lease.
- **No network**: module imports only `node:crypto`; no `fetch`, sockets, child processes. No credentials,
  no Keychain, no provider calls. No secret material is read, stored or logged.

## 6. Concurrency model (and limits)

- Every write (`acquire`, `renew`, `release`, `revoke`, `sweepExpired`) runs in one SQLite transaction:
  `BEGIN IMMEDIATE` … `COMMIT`, rollback on error. If the caller already opened a transaction the module
  uses a `SAVEPOINT` instead. All count checks, sweep, token bump, insert and audit write happen inside
  that same transaction. `PRAGMA busy_timeout` (default 5000 ms) lets competing connections wait.
- Read-only paths (`status`, `inventory`, `getLease`, `verifyLease`, `listAuditEvents`, `auditCounts`,
  `getPolicy`) never write; they compute effective state from `state` + `expires_at` + parent chain.
- Tested: 24 `Promise.all` acquire attempts → exactly 8 admitted / 16 `capacity`; two connections to one
  file → 8 admitted; 3 worker-thread connections × 5 attempts → 8 admitted / 7 capacity, zero lock errors.
- **Limits / non-claims:** one SQLite database (same-DB, single-writer) — not a multi-region or cross-DB
  scheduler; no scheduling/placement/queueing/ordering is done here; no pre-emption or termination of
  running agents; no auto-renew/heartbeat timer (caller renews before `expiresAt`); fencing protects only
  participants that check `verifyLease`/renew; an external side effect cannot be undone. Kiorly is not
  governed. This does **not** complete distributed scheduling (Cap 9 remains partially implemented).

## 7. Integration hook (app.js NOT edited — for w777 / app.js owner)

Exact seams at base HEAD `b800ec80`:

| Seam | Location |
|---|---|
| runtime goal-aware worker wrapper | `apps/local-runtime/src/app.js:6622` (`const goalAwarePromptWorker = async (run, ctx, innerWorker) => …`) |
| scheduler construction with that worker | `apps/local-runtime/src/app.js:6632-6636` (`new DurablePromptScheduler({ db, worker: (run, ctx) => goalAwarePromptWorker(run, ctx, promptWorker), … })`) |
| worker factory signature | `apps/local-runtime/src/goalPromptWorker.js:80` (`return async function goalAwarePromptWorker(run, ctx, innerWorker)`) |
| **acquire before spawn** | immediately before `apps/local-runtime/src/goalPromptWorker.js:384` (`outcome = await innerWorker({ ...restored }, ctx);`) — after the existing pause/stop/lifecycle/policy/watchdog gates |
| **release on completion** | in a `finally`-equivalent path covering both normal outcome and thrown worker; existing throw handler at ~`:385-400` must still run after release |

```js
// app.js (w777): construct ONCE beside the scheduler, sharing the same db handle.
import { createGlobalSwarmAdmission, withAdmittedSwarmLease }
  from '../../../packages/shall-product/src/globalSwarmAdmission.js';
const swarmAdmission = createGlobalSwarmAdmission({ db, maxGlobal: 8 }); // e.g. leadReserve: 1

// goalPromptWorker.js — inside goalAwarePromptWorker, replacing the bare innerWorker call at :384:
const admitted = await withAdmittedSwarmLease(swarmAdmission, {
  agentId: `prompt-run:${restored.id}`,
  deviceId: hostDeviceId,                       // scheduler's authoritative device id
  role: dispatchRole ?? 'worker',               // lead-orchestrator for the Lead Orchestrator
  taskId: restored.task_id ?? null,
  priority: dispatchLead ? 'lead' : 'normal',
  idempotencyKey: `prompt-dispatch:${restored.id}:${Number(restored.attempts ?? 0) || 0}`,
  // parentLeaseId: parentLeaseIdFor(restored), // only when this run is a nested spawn
}, async () => innerWorker({ ...restored }, ctx));
if (!admitted.admitted) {
  return { status: 'blocked', code: 'swarm_admission', error: `swarm admission denied: ${admitted.decision.reasonCode}` };
}
outcome = admitted.result; // withAdmittedSwarmLease re-throws the worker error after releasing the lease
```

- `withAdmittedSwarmLease` acquires first, does **not** call `run` on denial, releases in all paths
  (success or throw), passes the lease handle to `run`, and returns `{ decision, release, result }`.
  Ungoverned products get `lease: null` and run without a lease.
- For a long agent step: call `admission.renew({ leaseId, fencingToken, agentId })` on a timer shorter than
  `ttlMs` (e.g. TTL/3, default TTL 120 s; `maxTtlMs` 30 min per call). If renew is denied (`expired`,
  `revoked`, `stale-fencing-token`) stop the agent and do not commit. Call
  `admission.verifyLease({ leaseId, fencingToken, agentId }).valid` immediately before irreversible side
  effects/commit.
- A **nested spawn** (parent agent spawning a child agent/worker) calls `acquire` with the parent's lease
  handle's `leaseId` as `parentLeaseId` **before** spawning; pass the returned child lease handle with the
  child context; release child then parent. Never let a child acquire without the parent lease; never trust
  a child-supplied depth.
- For runtime agent dispatch (cloud/local/remote/specialist/reviewer/subagent) use the same `agentId`,
  `deviceId`, `role`, `taskId`, `parentLeaseId` fields at the spawn site; the status route for Mission
  Control can return `swarmAdmission.status()` as-is (it is read-only and token-free).
- Do **not** confuse this with `DurablePromptScheduler` concurrency or `v7` lifecycle caps: those stay
  unchanged and are not a substitute for this global Vanthor agent budget. Wiring the hook (and any HTTP
  status route/UI + auto-renew scheduler) is **remaining work owned by the app.js / Mission Control owners**.

## 8. Verification (executed, local only)

```
cd .worktrees/worker-782-global-swarm-admission
node --test packages/shall-product/test/globalSwarmAdmission.test.js
# tests 30 · pass 30 · fail 0 · cancelled 0 · skipped 0 · duration ~6.5 s (Node v24.15.0)
```

Covered by the 30 tests (all on real temp SQLite files, full 70-migration schema unless noted):

- max 8 incl. Lead Orchestrator, 9th denied `capacity`, unique monotonic fencing tokens;
- release admits next; released lease cannot renew / release again; same agent may re-acquire after release;
- `Promise.all` 24 attempts → 8; concurrent release+acquire stays at 8; 2 connections; 3 worker-thread
  connections × 5 attempts (true concurrent SQLite writers) → 8 admitted, 7 capacity, no lock errors;
- nested child requires active parent lease; depth derived (spoof rejected); max-depth; child counts
  toward cap; parent release cascades; expired parent cascade;
- idempotent acquire (same handle, no extra row), conflicting reuse rejected, replay after release denied;
- per-device limits A/B/C independently and global cap;
- TTL renew before expiry, status effective-state expiry, sweep once/idempotent, stale holder denied,
  reclaim with fresh token, same-agent reclaim inside next acquire without double-active;
- stale fencing token rejected (renew/release/verify), wrong-agent forbidden, lease unmodified;
- revocation + cascade + idempotent repeat + capacity freed; revoked holder cannot renew/release/verify;
- lead/critical priority reserve; lead-only reserve policy; non-lead priority escalation forbidden;
- Kiorly admitted while full and on a zero-limit device, not counted, no lease rows, no reject count;
  unknown product remains governed fail-closed;
- persistence/reopen: active count, fencing counter, idempotency replay and expiry survive restart;
- audit ring bounded (auditLimit=5), counters sum, newest-first, no tokens/idempotency keys in local
  events or mirrored `audit_events`; read-only views redact fencing tokens;
- malformed inputs/config throw explicit codes; fresh DB without migrated tables works (mirror skipped);
- optional `workforce_settings` policy read-only + explicit override + malformed JSON fail-closed;
- `withAdmittedSwarmLease` acquires before, releases on success and throw, does not call `run` on denial;
- module imports only `node:crypto` (no network/child process) and adds no schema migration row;
- field aliases `ownerId` / `device` / `project` resolve to the canonical fields and a disagreement is rejected.

Additional checks in this worktree at delivery: `git diff --cached --check` clean; `node scripts/secret-scan.mjs`
→ `secret scan passed: 2648 tracked text files, 0 findings (current tree only)` (exit 0); module syntax check
`node --check` clean; no network, credentials, Keychain, provider, Kiorly or full-L4 run.
Label: **FIXTURE_TESTED** (unit/integration, synthetic data). Not installed-runtime verified, not deployed,
not merged. No claim that distributed scheduling is complete.

## 9. Remaining hooks / limits (not done here)

1. **app.js / goalPromptWorker wiring** (owner w777): instantiate the service on the runtime DB and place
   `acquire` before `innerWorker` at `goalPromptWorker.js:384` with release in all outcomes (hook above).
2. **Auto-renew heartbeat** for agents running longer than `defaultTtlMs`; currently caller-driven `renew`.
3. **HTTP routes / Mission Control panel** (`GET` read-only status/inventory; owner-only revoke). Module
   exposes the read-only views; no route is registered by this task.
4. **Real dispatch adapters** for cloud/local/remote/subagent spawn sites (the repo has prompt dispatch
   seams, not an agent-level spawn loop); reuse `withAdmittedSwarmLease`.
5. **Distributed scheduling** (Cap 9) remains out of scope: same SQLite DB coordinator only; no node
   placement, no cross-machine transport, no worker daemon.
6. Lead reserve defaults to 0 — callers wanting a protected seat must configure `leadReserve: 1` (or
   stricter `reserveEligiblePriorities: ['lead']`); `hardMaxGlobal` is 8 unless deliberately raised.
