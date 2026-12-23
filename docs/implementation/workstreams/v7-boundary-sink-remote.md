# V7.1 P0-03 / P0-11 — remote-control, share, device/token, workspace/project and schedule boundary sinks (SW-346)

**Status:** **BUILT · FIXTURE_TESTED** — opt-in behind the ONE existing facade flag (`SHALL_V7_BOUNDARY_FACADE=1` / `createApp({ v7BoundaryFacade: true })`); **DEFAULT OFF**, unchanged when OFF. Pending Lead integration; not MERGED.
**Branch:** `swarm/v7-p003-p011-boundary-sinks-remote` · **Base:** `2e3a1a3` · **Task ID:** SW-346 / P0-03 / P0-11 · **Timeline tree:** `tree-5b69afa374319480`
**Worktree:** `.worktrees/worker-346-boundary-sinks3` · **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0

**Directives read:** `v7-execution-boundary-facade.md`, `v7-boundary-sink-coverage.md` (w331), `v7-boundary-sink-remaining.md` (w339), `boundarySinks.js`, `v7RemoteRuntime.js`, and the `app.js` route bodies for every route in §3 (remote-control owner API, shares, devices, workspaces/projects, schedules, compute token). P0-03 = one policy decision at every execution boundary, fail closed, approval bound to the exact digest, immediately before the side effect; P0-11 = final outbound classification/destination, unknown quarantine, redacted ledger.

> **Evidence label:** FIXTURE_TESTED. Temp SQLite file through all 67 migrations, temp dataDir, fixed `v7Now` clock, legacy local-instance owner (the IdP/session path for the same gate is covered by w331), a second DB-seeded account for shares, a pure `MobileRemoteClient` attached to the real journaled service for submit_prompt commands. No live provider, network, owner data or secret. Not production-verified.

## 1. Scope files (only these)

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | **modified** — calls the existing `v7SinkGate(...)` (and one local `v7ScheduleSink(...)` thin wrapper around the same `v7SinkGate`) in 28 more handler gate sites covering **32 route registrations / 30 kinds** (§3), each guarded by `if (v7BoundaryFacadeOn)` exactly like w331/w339. No existing gate, route shape, response shape or default path changed. |
| `apps/local-runtime/test/v7-boundary-sink-remote.test.js` | **NEW** — 9 integration tests (§6). |
| `docs/implementation/workstreams/v7-boundary-sink-remote.md` | **NEW** — this handoff. |

`apps/local-runtime/src/boundarySinks.js` and `v7RemoteRuntime.js` are **unchanged**: the new routes reuse the existing `createBoundarySinkGate` (`gate`, `localDestination`, `boundarySinkBlockedResponse`, `boundarySinkBodySha256`) with no new policy engine, table, migration, dependency/lockfile, `v3-client`/UI or shared-file change. No new import was added to `app.js`.

`app.js` is **16,243 → 16,271 lines** (+28 net). New gates are written as single-line `if (v7BoundaryFacadeOn) { const gate = await v7SinkGate(...); if (!gate.allowed) return v7SinkBlocked(c, gate); }` blocks (same pattern as w339's `updates/*` / `plugins/*` gates) so the previous workers' frozen line gates still pass: `v7-p002-mission-extraction` requires `< 16,277` and `v7-p002-goal-worker-extraction` requires `<= 16,305`; both pass at 16,271.

No server/port/watcher left running. No migration (67 unchanged).

## 2. Activation / default (unchanged from w331/w339)

| Condition | State | Effect |
|---|---|---|
| Default (no `SHALL_V7_BOUNDARY_FACADE=1` / no `v7BoundaryFacade:true`) | **inactive** | Every new `if (v7BoundaryFacadeOn)` block is skipped; the handlers behave exactly as on base (tested: remote-control pairing/revoke/cancel, share create/revoke, device pairing/enroll/revoke, workspace lifecycle, project move/team/delete, schedule lifecycle, remote revoke-all and compute token rotation all still work; zero `v7.boundary.sink` audit rows; no policy/spending/egress state row). |
| `SHALL_V7_BOUNDARY_FACADE=1` / `v7BoundaryFacade: true` | **active** | All routes in §3 go through the SAME `boundarySinks.gate` / facade final gate used by w331/w339: one normalised immutable operation descriptor, `authorizePromptSideEffect` (policy `phase:'side_effect'`, exact-digest approval consumed once, one classification snapshot, claim, content-free `v7.boundary.sink` audit row). |
| Flag ON, default owner policy | **allowed** | All §3 routes perform their effect and write one allow audit row (tested for all 30 kinds). |
| Flag ON, owner `deny` rule on action `execute` | **403 policy_denied before effect** | Zero state change (tested per family, §6). |
| Flag ON, owner `requires_approval` rule | **403 policy_requires_approval** | Denial exposes `executionBoundary.operation`; the exact-digest approval unlocks ONE effect, is consumed exactly once, replay → `approval_consumed`, wrong-digest approval → still `policy_requires_approval` (tested on share create). |
| Flag ON, all new kinds | **local destinations only** | `local:remote-control`, `local:shares`, `local:devices`, `local:remote`, `local:compute`, `local:workspace`, `local:project`, `local:schedule`; no egress ledger entry, no new remote allow (§4). |

## 3. Newly covered routes (32 registrations / 30 kinds; all gate before the existing effect)

All gate calls pass `kind`, a deterministic `operationKey`, server-derived `authContext` (via `v7SinkGate`), `classification`, a local `destination`, and content-free `details` (route id + ids + sha256 of bodies/reasons/labels/proofs). The rest of the normalised operation contract is exactly w331's: `operationId = prompt-run:sink_<kind>_<sha256(kind\noperationKey)[0..24]>`, revision 1, `action:'execute'`, `category:'execute'`, cost `included` 0, the held `prompt-run:sink_...` claim, and one `v7.boundary.sink` audit row per decision (`audit_unavailable` converts an allow into a deny).

**Remote control (owner API) — destination `local:remote-control`**

| Route (mutation) | kind | classification |
|---|---|---|
| `POST /api/v1/remote-control/pairings` | `remote_control_pairing_begin` | internal |
| `POST /api/v1/remote-control/pairings/:pairingId/cancel` | `remote_control_pairing_cancel` | internal |
| `POST /api/v1/remote-control/pairings/:pairingId/claim` | `remote_control_pairing_claim` | confidential |
| `POST /api/v1/remote-control/pairings/:pairingId/confirm` | `remote_control_pairing_confirm` | confidential |
| `POST /api/v1/remote-control/devices/:deviceId/revoke` | `remote_control_device_revoke` | internal |
| `POST /api/v1/remote-control/credentials/:credentialId/revoke` | `remote_control_credential_revoke` | internal |
| `POST /api/v1/remote-control/commands/:clientCommandId/ack` | `remote_control_command_ack` | internal |
| `POST /api/v1/remote-control/command-inbox/:deviceId/:clientCommandId/reject` | `remote_control_command_reject` | internal |

**Account shares / devices / token operations**

| Route (mutation) | kind | classification | destination |
|---|---|---|---|
| `POST /api/v1/shares` | `share_create` | confidential | `local:shares` |
| `POST /api/v1/shares/:id/revoke` | `share_revoke` | internal | `local:shares` |
| `POST /api/v1/devices/pairing` | `device_pairing_token_create` | confidential | `local:devices` |
| `POST /api/v1/devices/enroll` | `device_enroll` | confidential | `local:devices` |
| `POST /api/v1/devices/:id/revoke` | `device_revoke` | internal | `local:devices` |
| `POST /api/v1/remote/revoke-all` | `remote_session_revoke_all` | internal | `local:remote` |
| `POST /api/v1/compute/nodes/:id/token` | `compute_node_token_rotate` | confidential | `local:compute` |

**Workspaces / projects — destination `local:workspace` / `local:project`**

| Route (mutation) | kind | classification |
|---|---|---|
| `POST /api/v1/workspaces` | `workspace_create` | internal |
| `PATCH /api/v1/workspaces/:id` | `workspace_update` | internal |
| `POST /api/v1/workspaces/:id/default` | `workspace_set_default` | internal |
| `POST /api/v1/workspaces/:id/archive` | `workspace_archive` | internal |
| `POST /api/v1/workspaces/:id/restore` | `workspace_restore` | internal |
| `DELETE /api/v1/workspaces/:id` | `workspace_delete` | confidential |
| `PATCH /api/v1/projects/:id/workspace` | `project_workspace_move` | internal |
| `POST /api/v1/projects/:id/team` | `project_team_apply` | internal |
| `DELETE /api/v1/projects/:id` | `project_delete` | confidential |

**Schedules — destination `local:schedule`**

| Route (mutation) | kind | classification |
|---|---|---|
| `POST /api/v1/schedules` | `schedule_create` | internal |
| `PATCH /api/v1/schedules/:id` + `POST /api/v1/schedules/:id/update` (same handler) | `schedule_update` | internal |
| `POST /api/v1/schedules/:id/pause` | `schedule_pause` | internal |
| `POST /api/v1/schedules/:id/resume` | `schedule_resume` | internal |
| `POST /api/v1/schedules/:id/skip` | `schedule_skip` | internal |
| `DELETE /api/v1/schedules/:id` + `POST /api/v1/schedules/:id/delete` (same handler) | `schedule_delete` | internal |

That is **32 registrations** (30 kinds; `schedule_update` and `schedule_delete` each have a POST alias that shares one handler/gate). The single `workspaceAction` gate covers the default/archive/restore three registrations.

Notes:
- The gate runs **after** body parsing, existing auth/ownership checks and cheap route-shape validation, and **before** the service/executor/journal call. With a denied gate the handler returns early — nothing is written and no helper is reached (tests assert state snapshots / row counts).
- Pairing **begin** classification is internal (it only writes a 5-minute single-use challenge); **claim** and **confirm** are confidential (identity binding / one-time credential issuance). Device/credential **revocation** is internal (no secret material is read or returned).
- Share create/revoke is confidential (grants access to another account); device pairing token / enroll is confidential (credential issuance); compute node token rotation is confidential (worker credential); destructive workspace/project delete is confidential.
- **No raw secrets in details:** pairing claim uses `proofKind` + `deviceSha256` only (never the QR payload or manual code); enroll uses `codeSha256`; pairings/confirm/ack/reject/share/workspace details are ids + sha256 of body/reason/label fields. The `v7.boundary.sink` audit row stores only `detailsSha256` / `operationKeySha256` / decision facts (tested content-free).
- **Schedules:** creation/update/pause/resume/skip/delete are the owner-visible definition mutations. A schedule **run** is not an HTTP route: the scheduler tick materializes a `prompt_run` and the existing facade claim/dispatch/side-effect gates apply to it through the normal prompt worker (`goalPromptWorker` calls `v7Boundary.claimPrompt` / `authorizePromptDispatch` / `authorizePromptSideEffect`). `POST /api/v1/schedules/preview` is pure computation and is not gated.
- **Mobile command-inbox execute is already facade-gated and is NOT re-gated here:** the route calls the owner `POST /api/v1/prompts` in-process with `x-shall-execution-boundary: mobile`; `createPrompt` runs `v7Boundary.admitPrompt` with the `mobile` boundary. Because the inbox forwards only `promptText`, `projectId`, `commandId`, the prompt gets the default mode `ask`, so the admission policy action is `read` (not `execute`). A deny rule on `read` blocks the execute with `promptCreated:false`, leaves the command pending and creates no prompt; after revocation the same request creates one prompt and records the receipt. `reject` and `ack` are sink-gated. The test also asserts no `remote_control_command_execute` sink-audit row exists (no duplicate gate).

## 4. Remote / egress classification

**None of the new kinds is a remote destination.** The `remote-control`/`remote-mobile` families are a local owner journal (SQLite) plus a phone bearer transport; this slice adds no outbound network call to them and the runtime mounts no relay/push/network transport. Every new gate declares a `locality:'local'` destination, so:

- policy/classification still runs through the facade's ONE snapshot (e.g. confidential share/credential operations vs internal schedule/workspace operations);
- the egress final gate (`boundary.attemptRemote`) is **not** invoked and the outbound egress ledger gets **no** new entries for these routes;
- the existing remote egress path is unchanged and remains covered by w331 (plugin OAuth begin/callback) and w339 (model-registry install).

The one place where "remote" implies a network destination is `POST /api/v1/models/install`, which is already gated by w339; this slice does not touch it.

## 5. Fail-closed properties (same gate, not a new policy engine)

- Unknown/missing/corrupt policy or egress state → existing adapters deny; no effect.
- Missing device/session facts → existing policy denial. No project resolvable in the workspace → `project_missing` deny.
- `requires_approval` binds the exact operation digest + revision; consumed once before the effect. An approval for another digest does not authorize.
- Each decision writes one content-free `v7.boundary.sink` audit row; raw request bodies, share reasons, labels, pairing proofs, credentials and tokens are never stored in it.
- If the `v7.boundary.sink` audit insert fails, an allow becomes a deny `execution_boundary/audit_unavailable`.
- Flag OFF performs **no** boundary read/write at all (gate returns skipped).

## 6. Tests (`apps/local-runtime/test/v7-boundary-sink-remote.test.js`, 9 tests)

Harness: temp SQLite **file** through all **67 migrations**, temp dataDir, fixed `v7Now`, `v7BoundaryFacade` option, `v7PromptCostEstimator` fixed 60 / `v7EgressRegion` (only when facade ON, same as w331), legacy local-instance owner, a second DB-seeded org/user/account for share targets (via `AccountMigrationService.ensureAccountForUser`), a pure `MobileRemoteClient` attached to `runtime.v7RemoteRuntime.service` for submit_prompt commands. No IdP, no network, no live provider.

1. **Flag OFF unchanged** — remote-control pairing begin→claim→confirm→device revoke + cancel, share create/revoke, legacy device pairing→enroll→revoke, workspace create/update/archive/restore/default/delete, project move/team/delete, schedule create/update/skip/pause/resume/delete, remote revoke-all and compute node token rotation all still work; no policy/spending/egress state row; zero `v7.boundary.sink` audit rows.
2. **Flag ON allowed (all 30 kinds)** — the same flow with facade ON performs every effect and writes at least one allow audit row per kind with `schema:'shall.executionBoundary.sink.v1'`, `decision:'allow'`, `action/category:'execute'`, `prompt-run:sink_...` operationId, `sha256:` operationDigest, local destination, cost `included` 0; explicit classification assertions (share_create / workspace_delete / project_delete / pairing_confirm / compute token = confidential; schedule_create / remote_session_revoke_all / command_reject = internal); the audit payload contains no raw label, workspace name, reason, prompt text, QR payload, manual code or credential.
3. **Remote-control deny zero effect** — deny rule: pairing begin, claim, cancel (pending challenge unchanged), confirm (no credential/device issued), device revoke and credential revoke all 403 `policy_denied` with the right kind/destination and unchanged journaled state; revoking the rule restores each step.
4. **Shares / devices / token deny zero effect** — deny blocks share create (no share row), share revoke (`revoked_at` null), pairing-token create (no token), enroll (no device, pairing code still unused), legacy device revoke (`revoked_at` null), compute token rotation (`worker_token_hash` unchanged) and remote revoke-all (`revoked_at` null); all are then allowed after revoke.
5. **Workspace / project deny zero effect** — deny blocks workspace create, update (name unchanged), archive/restore (status unchanged), set-default (default unchanged), delete (still present), project workspace move (`workspace_id` unchanged), team apply (`project_teams` count unchanged) and project delete (still present).
6. **Schedule deny zero effect** — deny blocks create/update/skip/pause/resume/delete; the full schedule view is byte-identical before/after the denied calls; delete works after revoke.
7. **requires_approval exact digest** — share create → 403 `policy_requires_approval` with `executionBoundary.operation`; a wrong-digest approval is accepted but does not authorize (still `policy_requires_approval`); the exact approval unlocks one create; the approval is consumed exactly once; replay → `approval_consumed`; a different actions body has a different digest and still needs approval.
8. **Mobile command-inbox execute is facade-prompt-gated; reject/ack sink-gated** — a deny rule on prompt action `read` blocks inbox execute 403 with `promptCreated:false`, zero prompt rows and the command still pending; allowed execute creates one prompt whose metadata contains the `mobile` boundary; the execute route produces no `remote_control_command_execute` sink-audit kind; deny holds reject (kind `remote_control_command_reject`) and ack (kind `remote_control_command_ack`) with the command still pending; revoke allows reject (status rejected, no prompt) and ack (status executed, receipt recorded).
9. **Deliberate exclusions stay available** — with a deny rule active: creating another policy rule (`POST /api/v1/v7/policy/rules`) still 201; `POST /api/v1/v7/stop-control/request` pause still 201; the device-authenticated `POST /api/v1/remote-mobile/emergency-stop` still 200; `POST /api/v1/emergency/stops` still 201 and writes an emergency stop row; none of these writes a `v7.boundary.sink` audit row.

> 9 tests / 9 pass / 0 fail.

## 7. Explicitly NOT wrapped (honest inventory)

**Deliberate exclusions (must stay available; never self-gated):**

| Family | Routes excluded | Why |
|---|---|---|
| Emergency stop | `POST /api/v1/emergency/stops`, `/:id/reconcile`, `/:id/confirm`, `/:id/acknowledge`, `/:id/resume`; device-authenticated `POST /api/v1/remote-mobile/emergency-stop` | safety incident control; must work even when policy/audit is broken (tested under a deny rule) |
| Stop-control | `POST /api/v1/v7/stop-control/request`, `ack`, `outcome`, `effect`, `reconcile`, `sweep`, `preview-resume`, `resume` | safety control; also the ledger/barrier that gates prompt admission itself (tested under a deny rule) |
| Policy / egress administration | `POST /api/v1/v7/policy/rules|grants|approvals|revoke|account/switch|reset`, all `/api/v1/v7/egress/*` writes | gating the approval/policy administration with its own policy gate is circular; creating the deny rule itself is tested under an active deny rule |
| Auth / identity / session control | all `/api/v1/auth/*` writes: google start, logout, lock, sessions/:id/revoke, migration preview/owner-proof/link/rollback | sign-in/out/lock/session-revoke and account-migration recovery are authentication/incident controls that must stay reachable; they stay under the existing central auth gate |
| Strong confirmation ticket | `POST /api/v1/remote-control/strong-confirmations` | it is an authentication-strength confirmation used by the approval flow; self-gating it would block the approval path |
| Mobile transport (phone bearer / one-time proof, not an owner session) | `/api/v1/remote-mobile/pairings/claim|collect`, `DELETE /pairings/session`, `POST/DELETE /session`, `POST /sync`, `POST /events/ack`, `POST /commands`, all GET status/snapshot/travel-readiness/commands | the route is public to the owner-session gate and authenticated only by its own device bearer credential / ephemeral claim token (not the owner session the facade's device/session facts come from). Owner-side pairing confirm/revoke/claim are gated; a phone's submit only enqueues a pending command that cannot run until the owner inbox execute (prompt-admission gated). Not in this slice. |
| Mobile command-inbox **execute** | `POST /api/v1/remote-control/command-inbox/:deviceId/:clientCommandId/execute` | **already** facade-gated through the in-process `POST /api/v1/prompts` admission boundary (header `x-shall-execution-boundary: mobile`); adding a second sink gate would double-evaluate and could consume two approvals. Default mode is `ask` → policy action `read`. Tested (test 8). |
| Read-only / pure | all GET routes; `POST /api/v1/schedules/preview` | no state change |

**Still unwrapped in the same families (clear follow-up candidates, not claimed):**

| Family | Examples still unwrapped | Note |
|---|---|---|
| Remote-control misc | `POST /api/v1/remote-control/events` (sequence publish), `POST /snapshot/refresh`, `POST /sweep` | epoch bookkeeping/cleanup; lower consequence, judged not high-risk for this slice |
| Legacy device telemetry | `POST /api/v1/devices/:id/heartbeat` | high-frequency telemetry, no authority change (documented exclusion) |
| Compute nodes | `POST /api/v1/compute/nodes` (register — returns a worker token), `/:id/heartbeat`, `/:id/status`, `POST /api/v1/compute/leases`, `/leases/recover-expired` | worker/lease transport auth; only token rotation is gated here |
| Workspace / project misc | **`POST /api/v1/projects`** (bootstrap exclusion, see below), `POST /api/v1/projects/:id/activate` (navigation state), `POST /api/v1/projects/:id/import-repo`, `POST /api/v1/projects/:projectId/worktrees`, `POST /api/v1/worktrees/:worktreeId/release` | project create is the bootstrap scope; the rest are lower-risk or product-surface writes untriaged here |
| Everything else from w339 §7 | knowledge writes, models/runtime, app-update check/preview, governance, lifecycle/team plans, Night Shift, missions/backlog/flow/artifacts/etc., data/workflow domains | unchanged by this slice; w339's inventory still applies |

> **Bootstrap limitation (project create):** `POST /api/v1/projects` is intentionally **not** gated. The policy adapter resolves the operation's project from the DB and `evaluatePromptOperation` returns `project_missing` when no project exists. Gating the first project create on a fresh instance would make the facade flag deadlock every install. A `workspace_create` gate (which is present) has the same fact scope: it is enforced once any project exists in the workspace/default workspace, and fails closed with `project_missing` on a brand-new DB with no project. Follow-up: add a project-less workspace bootstrap policy scope (or a designated instance project) so first-project/first-workspace creation can be gated too.
>
> **Post-gate validation is unchanged:** service-specific validation (share resource/account/action validation, workspace confirm name/protected-default checks, schedule recurrence/expected-revision checks, pairing proofs, device busy checks, expiry/state blockers) still runs *after* the boundary allow, as in w331/w339. A `requires_approval` approval can therefore be consumed by a request that then fails its business precondition — the precondition fails and no side effect occurs, but the approval is spent. Route-shape validation (bad JSON, missing required ids) remains before the gate where it existed on base.
>
> **Approval test coverage:** the exact-digest approval test uses `share_create`; the other 29 kinds share the same `boundarySinks.gate` contract (all allowed + all deny paths exercised). No new approval semantics were added; egress approvals remain the pure egress policy's non-consume-once approvals and are not involved here.
>
> **Line-budget tradeoff:** the new `if (v7BoundaryFacadeOn)` blocks are single-line for the existing P0-02 extraction line-count gates; they are semantically the same gate calls as the multi-line w331/w339 style. No existing gates were reformatted.
>
> **No new generic policy action bridge:** as w331/w339, every sink normalises to `action:'execute'`, `category:'execute'` with the sink in details. Policy rules target action/category/workspace/project. The mobile inbox prompt admission still uses the prompt's own mode-derived action (`read` for default `ask`) — see §3/§7.
>
> **Tests are FIXTURE_TESTED**, legacy local-instance owner path only for the new file; the IdP/session path for the same sink gate is covered by w331's suite. No live provider, network, real pairing credential, owner data or secret.

## 8. Verification (this worktree)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-boundary-sink-remote.test.js` | **9 tests / 9 pass / 0 fail** |
| `node --test apps/local-runtime/test/v7-boundary-sink-remote.test.js apps/local-runtime/test/v7-boundary-sink-coverage.test.js apps/local-runtime/test/v7-boundary-sink-remaining.test.js apps/local-runtime/test/v7-execution-boundary-facade.test.js apps/local-runtime/test/v7-boundary-d1-fix.test.js apps/local-runtime/test/v7-boundary-independent-validation.test.js` | **50 tests / 50 pass** |
| `node --test apps/local-runtime/test/v7-remote-wiring.test.js apps/local-runtime/test/v7-mobile-commands.test.js apps/local-runtime/test/v7-mobile-transport.test.js apps/local-runtime/test/v64-shares-api.test.js apps/local-runtime/test/devices.test.js apps/local-runtime/test/v62-workspace-api.test.js apps/local-runtime/test/v62-explicit-workspace.test.js apps/local-runtime/test/v66-schedules.test.js apps/local-runtime/test/v5-compute-network-api.test.js apps/local-runtime/test/v5-compute-token-expiry.test.js` | **50 tests / 50 pass** |
| `node --test apps/local-runtime/test/v7-p002-goal-worker-extraction.test.js apps/local-runtime/test/v7-p002-queue-goals-extraction.test.js apps/local-runtime/test/v7-p002-mission-extraction.test.js` | **25 tests / 25 pass** (line gates: app.js 16,271 < 16,277 / <= 16,305 / < 16,500) |
| `node --check apps/local-runtime/src/app.js apps/local-runtime/test/v7-boundary-sink-remote.test.js` | syntax OK |
| `npm test` (repo root, all workspaces) | **exit 0** — 26 workspace summaries, **3476 tests / 3424 pass / 0 fail / 52 skipped** (the pre-existing `v10-h03-help-reaudit` F-002 failure is fixed on base `2e3a1a3` by w337). The full-suite side effect `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was restored to base before commit. |
| `npm run secret-scan` | **passed** — 1567 tracked text files, 0 findings (current tree incl. the 2 new untracked scope files). |

## 9. Next integration steps (Lead)

1. Review/merge; only `app.js` is shared (28 new single-line gate statements); new test + doc are additive. No change to `boundarySinks.js` / `v7RemoteRuntime.js`.
2. Re-run the focused suites in §8 plus the full `npm test` and secret scan; keep `SHALL_V7_BOUNDARY_FACADE` default OFF.
3. Follow-ups: project-less bootstrap scope so `POST /api/v1/projects` (and first `POST /api/v1/workspaces`) can be gated; remaining remote-control events/snapshot/sweep, device heartbeat, compute node register/lease writes; then the w339 §7 families.
4. Do not claim P0-03/P0-11 complete: this slice extends coverage by 32 registrations / 30 kinds and lists the rest honestly in §7.
