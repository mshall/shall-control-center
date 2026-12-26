# W892 — Operations Center Wave 1/2 read-only backend: owner-only global overview read model API

> **Status:** IMPLEMENTED + TESTED on synthetic temp runtimes (new suite 5/5, related suites 120/120) · **Wave:** Operations Center Wave 1/2 read-only backend slice (not the full Operations Center, not a command/control plane)
> **Worker:** `w892-ops-overview-api` · **Tree:** `tree-5b69afa374319480`
> **Branch:** `swarm/operations-center-overview-api` · **Worktree:** `.worktrees/worker-892-ops-overview-api`
> **Base HEAD (verified):** `4293a9b652e4f52dad79441bde48b0eccb6968a0` (`feat(ops): W891 Operations Center Approvals Center read-only section…`; includes W875 crosswalk, W877 Ops Overview UI, W889 G2, W891 Approvals Center)
> **As of:** 2026-12-26 ~18:45–19:05 GST · Node v24.15.0 · darwin arm64
> **Local only:** no push/PR/fetch/origin/gh, no Kiorly, zero spend, no external network, no production data, no full L4, no pins/R01/allowlist edits, no changes to `v3-client.js` / `v3-style.css` / W891 Approvals endpoints or UI behaviour.
> **Evidence:** [summary.json](../../../reports/evidence/w892-operations-center-overview-api/summary.json) · [new-tests.txt](../../../reports/evidence/w892-operations-center-overview-api/new-tests.txt) · [related-tests.txt](../../../reports/evidence/w892-operations-center-overview-api/related-tests.txt) · [syntax-and-diff.txt](../../../reports/evidence/w892-operations-center-overview-api/syntax-and-diff.txt) · [secret-scan.txt](../../../reports/evidence/w892-operations-center-overview-api/secret-scan.txt)

## 1. Answer first

Added one new in-process, owner-only, read-only route:

```
GET /api/v1/v7/operations/overview
```

It returns schema **`shall.operationsCenter.overview.v1`** with **7 source-backed sections** (`systemHealth`, `computeNodes`, `storageAdmission`, `models`, `missionWork`, `governance`, `approvals`) plus an explicit **`tokenCost`** `not_included` section. Every section carries its own `source` (`path` / `authority` / `mechanism`), top-level `authority`, `scope`, `asOf`, `freshness` (`fresh` / `stale` / `unknown`) and either `data` or a bounded `reason { code, message }`. `overall.status` is `complete` / `partial` / `unavailable`, while the HTTP status stays **200** whenever auth/query/method guards pass — a failed or missing source is an honest section-local unavailable, never a fake zero and never a 500 for the whole response.

The route aggregates **in-process**: it never calls its own HTTP routes and never uses the network. It reuses the existing health identity, `ComputeNetworkService.listNodes` + stale-heartbeat projection, the **same** storage admission handler instance (and its process-memory scanner cache), a grouped SQL catalog-state read over `models`, the existing `v7Orchestration.missionControl({})` + Mission Control approval decoration, the existing governance diagnostics collectors/builder (extracted additively as `collectV7GovernanceDiagnostics`), and a new plain `SELECT` grouped status count on the approvals table through `missionControlRepository`. The approvals reader deliberately does **not** call `ApprovalService.list`, because that method sweeps expired-pending rows (a write); W892 never mutates approvals, audit rows or any other data row.

**UI not switched in this slice.** W877/W891 Operations Center still issues its six direct owner GETs (and W891 keeps its one separate `GET /api/v1/approvals`); nothing in `v3-client.js` / `v3-style.css` was touched. The UI read switch to this endpoint is the Lead's follow-up.

## 2. Files changed / added

| File | Change |
|---|---|
| `apps/local-runtime/src/operationsCenterOverview.js` | **New.** Route path/constants, section metadata, `createOperationsCenterOverviewReaders`, `createOperationsCenterOverviewHandler`, `registerOperationsCenterOverviewRoute`, pure `summarizeStorageAdmissionReport`. 803 lines. |
| `apps/local-runtime/src/app.js` | Import + one route registration (`registerOperationsCenterOverviewRoute`) after the existing storage admission route; captures the handler returned by `registerStorageAdmissionRoute` so the overview reuses the exact same handler/cache. **Line count unchanged at 14,979** (same-line additive edits). |
| `apps/local-runtime/src/governanceDiagnostics.js` | **Additive extraction:** exported `collectV7GovernanceDiagnostics({ db, v7Runtime, v7Spending, v7StopControl, now, limit })`; the existing route now calls the same function. Response shape, route behaviour, limit validation and `governance/clock-invalid` / `governance/unavailable` errors preserved. |
| `apps/local-runtime/src/missionControlRepository.js` | **Additive:** read-only `approvalStatusCounts()` (`SELECT status, COUNT(*) AS count FROM approvals GROUP BY status ORDER BY status ASC`). Existing methods untouched. |
| `apps/local-runtime/test/w892-operations-center-overview-api.test.js` | **New.** 5 tests (real `createApp` temp SQLite + loopback test IdP fixture, pure handler failure-isolation tests, pure storage summary tests, source contract test). |
| `docs/implementation/workstreams/w892-operations-center-overview-api.md` | This report. |
| `reports/evidence/w892-operations-center-overview-api/` | Evidence logs + `summary.json`. |

Not touched: `v3-client.js`, `v3-style.css`, `sidebarModel.js`, `experienceRoute.js`, `requestAuthGate.js`, `missionControlRoutes.js`, `missionControlUseCases.js`, `missionControlPresenter.js`, `storageAdmissionApi.js`, `computeNetwork.js`, `w875`/`w877`/`w891` docs/evidence/scripts/tests, pins/R01/allowlist files.

## 3. AuthZ, method and query discipline

| Aspect | Behaviour |
|---|---|
| Owner gate | Registered under `/api/v1/v7/*`, which uses the existing central request auth gate instance-owner fallthrough (`requestAuthGate.js`) — no gate edit, no new permission/role model, no bypass. |
| Signed-out | `401 { code: 'auth/not-signed-in' }`, no `sections`, no `data`, `cache-control: no-store`. (Matches sibling owner-only `/api/v1/v7/*` routes.) |
| Signed-in non-owner | `403 { code: 'authz/route-not-wired' }`, no `sections`, no `data`, `cache-control: no-store`. Non-owner non-GET is denied at the gate before any method branch. |
| Defence in depth | The handler rechecks the same `isOwner(authContext)` predicate and `authGateEnabled` flag; with the auth gate on and no context it answers 401; non-owner 403. With legacy auth off, no session is the implicit local owner (same as storage admission). |
| Methods | Only `app.get(path, handler)` is registered. **GET** returns the envelope; **HEAD** returns the same status/headers with an empty body (Hono GET-route HEAD behaviour, verified 200 `/` 401 `/` 403 `/` 400 with query). Owner POST/PUT/PATCH/DELETE/OPTIONS are not registered → router **404** (no overview payload). A direct framework-free handler call with another method answers **405** with `allow: GET, HEAD`. No write/mutation method exists. |
| Query | **No query parameters are accepted.** Any non-empty query string (`?workspaceId=…`, `?limit=1`, `?foo`, `?=x`, repeated keys, `?projectId=`) → **400** `{ code: 'operations_overview/invalid_query' }` with no `sections`/`data` and `no-store`. A bare trailing `?` carries no parameter and returns the same overview. There is no scope/owner/workspace/project/actor/time-range/filter parameter. |
| Path | Exact path only. Trailing slash, `/extra`, `%2Fextra`, `;x=1`, `%3Fx=1`, wrong case → router 404; the handler also rechecks `url.pathname === OPERATIONS_OVERVIEW_PATH`. |
| Headers | Every outcome from the handler/route (200, 400, 401/403 handler, 405, 500) carries `cache-control: no-store`. |
| No scope widening | Top-level `scope: { kind:'instance-owner', readOnly:true, crossWorkspace:false, ownerWide:true }`: only this runtime instance / the instance owner's own tenant is read; no other account, tenant or arbitrary workspace/project is queried by request data. Compute is explicitly filtered `ownerUserId: bootstrap.owner.id`; Mission Control is bound to the owner tenant; approvals counts are the instance approvals store (instance-wide, same caveat as W877). |
| No side effects | No audit write, no approval sweep, no lease expiry, no file write, no plan/apply/token/approval action, no child process, no model call, no network, no new timer/polling. `sideEffects:false`, `readOnly:true`, `actionsAvailable:false`, `automaticActions:[]`. |

## 4. Response contract (`shall.operationsCenter.overview.v1`)

```
{
  schema: 'shall.operationsCenter.overview.v1',
  version: 1,
  route: { method: 'GET', path: '/api/v1/v7/operations/overview' },
  readOnly: true, sideEffects: false, actionsAvailable: false, automaticActions: [],
  asOf: '<ISO>', generatedAt: '<ISO>',                 // same single injected clock read for the response
  scope: { kind: 'instance-owner', readOnly: true, crossWorkspace: false, ownerWide: true, description: '…' },
  overall: {
    status: 'complete' | 'partial' | 'unavailable',     // over the 7 source sections only
    availableSections: <0..7>, totalSections: 7,
    unavailableSections: ['<sectionKey>', …],
    notIncludedSections: ['tokenCost']
  },
  sections: {
    systemHealth | computeNodes | storageAdmission | models | missionWork | governance | approvals | tokenCost
  }
}
```

Every section (available or not) has:

| Field | Meaning |
|---|---|
| `available` | `true` only when the authoritative read succeeded and the shape validated. |
| `status` | `ok` · `unavailable` · `not_included`. |
| `source` | `{ path, authority, mechanism }` — existing route analogue, authoritative service/store, in-process mechanism. |
| `authority` | Same string as `source.authority` (explicit top-level authority). |
| `scope` | `{ kind, readOnly:true, crossWorkspace:false, … }` (section-specific kind; `ownerWide:true` for owner-wide compute/mission). |
| `asOf` | ISO timestamp of the section data/projection when available; `null` when unavailable/not included. |
| `freshness` | `{ state:'fresh'│'stale'│'unknown', evaluatedAt:<ISO>, ageMs:<number│null>, basis:'…' }`. |
| `data` | Bounded summary object when available; `null` when unavailable/not included. |
| `reason` | `null` when available; `{ code, message }` with bounded safe code/message otherwise. Raw exception messages, paths, SQL and stack are never emitted. |

### 4.1 Section field map and authority

| Section | Authority / reuse | `data` fields (all counts are real authoritative integers, zero-filled where stated) |
|---|---|---|
| `systemHealth` | `runtime-health-identity` (same closure used by `GET /api/v1/health`); supplied to the reader as `healthIdentity` | `status`, `app`, `version`, `dataProfileId` (only the safe profile id; raw `dataDir` is never emitted). Fresh at read time. Missing/invalid identity → `available:false` (`health/unavailable` / `health/invalid-shape`). |
| `computeNodes` | `ComputeNetworkService.listNodes({ ownerUserId: bootstrap.owner.id })` — canonical `compute_nodes` table + runtime stale-heartbeat projection; never the stored heartbeat assumed fresh | `total`, `enrolled`, `online`, `degraded`, `offline`, `unknown` (health buckets for **enrolled** nodes only), `paused`, `revoked` (never counted as online), `stale` (enrolled nodes whose projected heartbeat is stale/missing/invalid), `freshHeartbeats`, `missingHeartbeats`, `invalidHeartbeats` (enrolled), `lastHeartbeatAt` (latest valid ISO or null). A raw `online` with a missing/old/future-dated heartbeat is projected `offline` + `stale` by the existing service (tested). Freshness: `unknown` when zero nodes registered (`no-compute-nodes-registered`, real zero counts still returned), `fresh` when any node heartbeat is fresh, otherwise `stale`. No leases/receipts read (those helpers can expire leases). |
| `storageAdmission` | **Same existing storage admission handler instance** returned by `registerStorageAdmissionRoute` and captured in `app.js`; called in-process with the owner `authContext` and the canonical admission URL. Its process-memory scanner cache is reused; no second scanner/engine is created, no new scan config, no write. | `generatedAt`; `snapshot { capturedAt, source:'fs.statfs', totalBytes, freeBytes, usedBytes, usedRatio }`; `pressure { level, reasons (max 4) }`; `inventory { source, supplied, capturedAt, measuredCategories, categoryCount, complete, truncated, scannerFailed, usage { state:'known'│'unknown', reason } }`. Usage is `known` only when no scanner failure/truncation and `measuredCategories === categoryCount`; otherwise `state:'unknown'` with `reason` `scanner-unavailable` / `scanner-truncated` / `inventory-unmeasured` — no usage bytes are invented and no partial category sum is reported. Handler non-200 maps to the bounded `storage_admission/*` code (e.g. `storage_admission/snapshot_unavailable`); invalid report → `storage_admission/invalid-report`. |

Storage note: because the overview calls the existing handler, an **uncached** first storage read keeps that handler's existing bounded, metadata-only, read-only on-demand scanner with its 15 s in-process cache (identical to calling `GET /api/v1/v7/storage/admission` today). Repeated reads inside the TTL reuse the cached measurement; the overview never bypasses or duplicates the scanner. In tests a supplied policy/snapshot/inventory is used so the real policy-root scanner is not invoked.

| Section | Authority / reuse | `data` fields |
|---|---|---|
| `models` | Canonical SQLite `models` table, grouped catalog-state aggregate (`SELECT source, lifecycle, COUNT(*) … GROUP BY source, lifecycle`); no live Ollama call/probe, no load test, no qualification claim | `total`, `ollamaCount`, `ollamaActive`, `ollamaQualified`, `ollamaDisabled`, `ollamaOther`, `localAdmitted` (`source='ollama'` and lifecycle `active` or `qualified`, same rule as the chat model picker), `localOther`, `otherSource`, `catalogStatesOnly:true`, `qualificationEvaluated:false`. Fresh at read time; catalog has no generated timestamp. |
| `missionWork` | Existing `v7Orchestration.missionControl({})` (no filters) + `missionControlUseCases.decorateV7MissionApprovals` in-process; owner tenant all workspaces (W875/W877 global owner projection). | `projection:'mission-control-owner-wide'`, `generatedAt`, `rowCount`, `byState` (sorted keys; all source states included, zero counts where reported), `runningPromptRuns` (integer or **null when the runtime source is absent**, never assumed zero), `runningPromptRunsAvailable` (boolean), `rowsNeedingAction`, `pendingOwnerDecisions`, `completedGoals` (nullable only when not reported by the source). Freshness from `generatedAt` (fresh ≤5 min, stale beyond, unknown if unreported). |

| Section | Authority / reuse | `data` fields |
|---|---|---|
| `governance` | Existing read-only collectors + `buildGovernanceDiagnostics` through the additive exported `collectV7GovernanceDiagnostics({ db, v7Runtime, v7Spending, v7StopControl, now: v7NowFn, limit: default 10 })`; stop-control read-only projection and SELECT-only snapshots (never `status()` fail-closed write path). | `status`, `findingCount`, `critical`, `warning`, `info`, `bySeverity { critical, warning, info }`, `pendingApprovals` (`pendingEffectiveApprovalCount`: stored pending minus overdue pending; null if that internal section is unavailable), `activeEmergencyStops` (`activeEmergencyStopCount`, nullable), `stopControlDisplay`, `stopped`, `effectiveAuthority`, `nightShiftStatus`, `unavailableSections`, `findings` (top 3 `{ severity, code }` only; no messages/actions), `asOf`. Freshness from report `asOf` (fresh ≤5 min, stale beyond, unknown if unreported). |
| `approvals` | `missionControlRepository.approvalStatusCounts()` — plain grouped SELECT over the canonical `approvals` table (new additive repository method). **Not** `ApprovalService.list` (which sweeps expiry). | `total`, `pending`, `approved`, `rejected`, `expired`, `invalidated`, `other`, nested `counts { pending, approved, rejected, expired, invalidated, other }` (all keys always present, real 0 when no rows), `statusBasis:'stored-read-only'`, `expirySweepPerformed:false`. No ids, kinds, payload hashes, requesters, decision details or per-row data. A pending row whose `expires_at` is already past stays stored `pending` and is counted as stored pending here (not swept); governance's effective-pending count legitimately excludes overdue rows. Query failure → `available:false` `approvals/unavailable` (never zero). |
| `tokenCost` | Always `not_collected` / `not_included`; no token accounting or budget forecast read. | `available:false`, `status:'not_included'`, `data:null`, `reason:{ code:'not_included', message:'Token and cost totals are project-scoped and are not aggregated in this global owner overview.' }`, `source.path:null`, `authority:'not-collected'`, scope kind `not-included`, freshness `unknown`. Never a numeric zero or an aggregate. |

### 4.2 Failure isolation and unknown vs zero

- Each of the seven source sections runs inside its own `try/catch`. A thrown error, rejected promise, missing dependency/reader or shape mismatch becomes that section's `{ available:false, status:'unavailable', data:null, asOf:null, freshness:{state:'unknown',…}, reason:{ code, message } }`; all other sections are still built and returned.
- Bounded safe codes: `health/unavailable`, `compute_nodes/unavailable`, `storage_admission/*` (`snapshot_unavailable`, `config_unavailable`, `internal_error`, `invalid-report`, `unavailable`), `models/unavailable`, `mission_work/unavailable`, `governance/unavailable`, `approvals/unavailable`, `section/not-configured`, plus `<prefix>/invalid-shape` when an authoritative source returns a malformed value. Messages come from a fixed dictionary; raw error text is never echoed (tests inject sentinel strings into thrown errors and assert absence).
- Overall stays **HTTP 200** with `overall.status: 'unavailable'` if all seven fail, `'partial'` if some fail, `'complete'` if all seven succeed. `tokenCost` is always `not_included`, independent of failures.
- **Unknown ≠ zero:** zero is returned only after a successful authoritative read that actually reports zero (empty compute node list, empty models table, zero goal rows, zero stored approvals, zero findings, zero node heartbeats). Unknown is `null` (e.g. `runningPromptRuns:null` when the runtime source is absent) or `inventory.usage.state:'unknown'` with a reason; a failed/unavailable section has `data:null`, never a zero/healthy placeholder. Verified at app level for storage unavailable and scanner/unmeasured usage, and at handler level for every section failing alone.

## 5. Read-only / performance posture

- **Bounded queries:** one grouped `models` aggregate; one grouped `approvals` aggregate; compute `listNodes` is the existing owner-scoped query (LIMIT 200 inside the service); Mission Control/Governance reuse the existing projections; storage reuses the existing handler/cache.
- **No HTTP self-fetch** (`fetch`/`app.request` absent; source contract test), no network, no child process, no model probe.
- **No writes / audit mutation:** zero `INSERT/UPDATE/DELETE/REPLACE` statements in the new module; approvals read avoids the expiry sweep; compute avoids `summary()` (which expires leases); storage handler is read-only; governance uses the read-only stop-control projection. Populated test captures a full row-level footprint of every data table before/after multiple GET/HEAD reads and asserts byte-identical data rows + unchanged audit count + overdue pending approval still `pending`.
- **No polling/timers:** no `setInterval`/`setTimeout` in the module.
- **Bounded payload:** populated synthetic runtime response < 20 KB (asserted) and contains only the fixed schema/summary fields; no raw rows, ids, names, titles, prompt text, model identifiers, hashes, paths or secrets.

## 6. Verification evidence

| Check | Result | Evidence |
|---|---|---|
| `node --check` on new module, changed source files, new test | syntax OK | [syntax-and-diff.txt](../../../reports/evidence/w892-operations-center-overview-api/syntax-and-diff.txt) |
| `git diff --check` | clean | same |
| New W892 test suite | **5 tests / 5 pass / 0 fail** | [new-tests.txt](../../../reports/evidence/w892-operations-center-overview-api/new-tests.txt) |
| Related existing suites (w875 crosswalk, w877 Ops UI, w891 Approvals Center, C1 governance diagnostics, w845 storage admission API, w853 storage inventory API, v5 compute network API, w787 compute heartbeat HTTP, v7 approvals, v7 mission notification plan, v7 orchestration wiring, w869 storage runtime enforcement, w853 scanner, w857 adversarial audit, w889 G2) | **120 tests / 120 pass / 0 fail** (67 + 53) | [related-tests.txt](../../../reports/evidence/w892-operations-center-overview-api/related-tests.txt) |
| `node scripts/secret-scan.mjs` | see evidence file | [secret-scan.txt](../../../reports/evidence/w892-operations-center-overview-api/secret-scan.txt) |
| `scripts/branding/check-legacy-branding.mjs --json` | exit 1 — 2 pre-existing unallowed findings in W891 files (`w891-ops-approvals-center.test.js:230`, `reports/evidence/w891-ops-approvals-center/live-run.txt:3`), **0 in W892 files**; 4,330 other findings allowlisted | [branding-check.json](../../../reports/evidence/w892-operations-center-overview-api/branding-check.json) |

### New test coverage (real `createApp` temp SQLite + loopback test IdP)

1. **Auth/method/query/empty runtime:** signed-out 401, non-owner 403 (GET + HEAD, no sections/schema), non-owner POST 403; all query variants 400 with no data; owner POST/PUT/PATCH/DELETE/OPTIONS 404; path variants 404; owner GET empty temp runtime 200 — schema/version/route/scope/readOnly/actionsAvailable/asOf/generatedAt, all 7 source sections available with real zeros (compute 0 nodes freshness `unknown`; models all 0 catalog-only; mission rowCount 0/runningPromptRuns 0; governance nominal/0 findings/0 pending/0 emergency stops; approvals all status keys 0 incl. `other`; storage supplied fixture warn snapshot complete/known usage), tokenCost explicit `not_included` (no numeric zero), overall complete; HEAD 200 empty body with `no-store` + JSON content type; same-clock repeated GET byte-equal; no `dataDir`/`workerToken`/`payload_hash`/policy-note leakage.
2. **Populated runtime:** synthetic seed in temp runtime only (5 models across ollama active/qualified/disabled/discovered + other source; 5 compute nodes online/degraded/offline-explicit/stale-raw-online/paused; 2 goals via real owner Goals API one activated; 1 running prompt row with secret prompt/title; 6 approvals pending×2 incl. one overdue-pending, approved, rejected, expired, invalidated). Ground truth from the existing owner GETs (`/api/v1/health`, `/api/v1/compute/nodes`, `/api/v1/models`, `/api/v1/v7/mission-control`, `/api/v1/v7/governance/diagnostics`, `/api/v1/v7/storage/admission`): every overview section matches. Stale raw-online node is offline + stale (online 1, degraded 1, offline 2, stale 1, paused 1); models total 5/ollama 4/active 1/qualified 1/disabled 1/other local 1/admitted 2/other source 1; mission rowCount 2 (draft 1, active 1), runningPromptRuns 1, pendingOwnerDecisions matches; governance pendingApprovals = effective 1 (2 stored pending − 1 overdue) and matches existing diagnostics; approvals stored counts pending 2/approved 1/rejected 1/expired 1/invalidated 1/total 6 and overdue pending row still `pending`; full row-level footprint unchanged across GET/HEAD/repeated reads; no audit rows added; no secret/prompt/goal/node/model/approval/path sentinel in serialized response; payload < 20 KB.
3. **Storage unknown/unavailable:** app-level with scanner disabled + no inventory → storage section available with snapshot/pressure but `inventory.complete:false`, `usage:{state:'unknown',reason:'inventory-unmeasured'}`, measured 0 of 1, no fake usage/zero; pure summary tests for complete, `scanner-truncated`, `scanner-unavailable`, `inventory-unmeasured`, invalid report; separate app-level runtime with failing snapshot → storage section `available:false`, `reason.code:'storage_admission/snapshot_unavailable'`, data null, freshness unknown, overall `partial` 6 available, raw error/path not leaked, all other sections live, no `"freeBytes":0`.
4. **Handler failure isolation:** all-good readers complete; each of 7 source sections made to throw `PRIVATE_W892_ERROR_SENTINEL … token=abc` in turn → HTTP-equivalent status 200, overall `partial`, that section unavailable with its bounded code/message and no sentinel/raw error, other 6 still available with data; all 7 fail → status 200 overall `unavailable`, 0 available, all data null; missing reader → `section/not-configured`; auth 401/403; legacy gate-off implicit owner 200; POST 405+allow; bare `?` 200 vs `?=` 400; path extra 404; gate throw 500.
5. **Source contract:** no `fetch(`, `.request(`, `setInterval(`, `setTimeout(`, SQL write statements, scanner creation, or `ApprovalService.list`; only `app.get` registration; `no-store`; app wiring imports/registers the route, passes captured storage handler, and auth gate remains untouched (no explicit overview entry in `requestAuthGate.js`).

## 7. Residual / explicitly not in this slice

- **UI not switched.** W877/W891 still use six direct GETs on overview open/refresh plus the separate approvals GET; no client/style file changed and no UI regression surface added. Wiring the overlay to this single read model (and mapping the new envelope back to the existing cards) is the Lead's follow-up; until then this route is additive backend API.
- **Not a command/control plane.** No approve/reject/retry/stop/resume/cleanup/apply actions, no SSE/event transport, no notification persistence, no alerting, no incident/history. `actionsAvailable:false`, no mutation method registered.
- **No filters/time range/pagination/scope parameters.** Strictly one global instance-owner snapshot; any query string is rejected. Project/workspace-scoped views remain their existing routes.
- **Approvals are stored-status counts, not an expiry-swept inbox view.** Read-only forbids the existing sweep; a stored pending row past `expires_at` is counted pending here while governance's effective-pending excludes it (both reported honestly; no write). Approval decision details/rows are never included.
- **Storage first read may use existing bounded scanner.** If the shared existing storage handler has no fresh cached scan and no trusted inventory is supplied, the overview's storage reader inherits that handler's existing metadata-only scan + 15 s cache (identical to the existing storage admission GET); no new scanner/loop is added. With scanner truncated/failed/unmeasured the summary reports usage `unknown`, never fake.
- **No global token/cost.** Explicit `not_included` section; project-scoped token accounting/budget forecast are not called or summed.
- **Mission/running prompt runs depend on existing projection fields.** `runningPromptRuns` is `null`/`runningPromptRunsAvailable:false` when the runtime source omits it; row summary fields are nullable when the existing projection does not report them. Mission Control projection is the existing read-only builder (no new SQL duplication).
- **Evidence scope:** synthetic temp SQLite file + loopback test IdP + supplied storage fixtures; no live Dev runtime probe, no Chromium/UI run, no full L4, no production data. Token/cost/emergency-stop non-zero scenarios beyond seeded approvals/goals/nodes/models/prompt-run were not separately seeded (governance zero/actions covered by existing C1 suite and matching existing diagnostics summary on seeded data).
- **Pins:** no pins/R01/allowlist edits. `app.js` line count kept unchanged at 14,979 (already above historical 14,962 line pins at base HEAD; those historical pins are pre-existing stale and were not edited). No push/PR/fetch/gh.
