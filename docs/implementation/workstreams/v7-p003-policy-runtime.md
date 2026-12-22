# V7.1 P0-03 — unified execution policy RUNTIME WIRING (prompt admission / pre-dispatch / mobile inbox)

**Status:** **BUILT · FIXTURE_TESTED** — the merged pure `executionPolicy` core is wired into the real prompt admission and pre-dispatch/retry boundaries, with owner-authenticated persisted rules, grants and approvals. Pending Lead integration; not MERGED.
**Branch:** `swarm/v7-p003-policy-runtime` · **Base:** `82fafee` · **Timeline:** `tree-5b69afa374319480` · **Task:** `v71-p0-03`
**Worktree:** `.worktrees/worker-280-policy-runtime` · **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0

**Directive read:** P0-03 (one policy decision at every execution boundary: user/role/device/workspace/project/action/classification/destination/tool/cost/time/approval at admission and immediately before side effects; revoked grant invalidates queued work; fail closed for unknown facts) plus `docs/implementation/workstreams/v71-execution-policy.md` (pure core), `v7-mobile-commands.md` (owner command-inbox Execute), `v7-p011-egress-runtime.md` (final pre-side-effect wiring pattern), `v7-p004-spending-runtime.md` (prompt dispatch hooks).

> **Evidence label:** FIXTURE_TESTED. Temp SQLite through all 67 migrations + temp dataDir + gated loopback IdP owner/non-owner + fixed clock + fake local model (`codingModelCall`) + real scheduler. No real provider, network target, owner data or secret is used. Not a production guarantee — see §8 limits.

## 1. Scope files (only these four)

| File | Change |
|---|---|
| `apps/local-runtime/src/executionPolicyRuntime.js` | **NEW** — durable adapter around the merged pure `executionPolicy.js`: one `workforce_settings` row `v7.executionPolicy.state.v1` with sha256 integrity envelope, live fact derivation, owner config methods, prompt admission/dispatch evaluation, approval selection/consumption, grant expiry/revocation checks. |
| `apps/local-runtime/src/app.js` | additive — `v7ExecutionPolicy` option / `SHALL_V7_EXECUTION_POLICY=1`; instantiate runtime; admission gate in `POST /api/v1/prompts` (all prompt-creation paths, including `POST /api/v1/execute`-style flows that go through it); claim + pre-dispatch gates in `goalAwarePromptWorker`; final pre-side-effect gates before the conversational model call, provider CLI dispatch, local coding agent and lifecycle review command loop; `x-shall-execution-boundary: mobile` header on the command-inbox execute internal prompt create; owner `/api/v1/v7/policy/*` routes; `runtime.v7Policy` export. |
| `apps/local-runtime/test/v7-p003-policy-runtime.test.js` | **NEW** — 7 integration tests (see §7). |
| `docs/implementation/workstreams/v7-p003-policy-runtime.md` | **NEW** — this handoff. |

No migration (67 unchanged), no `v3-client`/UI change, no `packages/*` change, no package index change, no dependency change, no other shared file touched.

## 2. Activation and default (honest)

| Condition | State | Effect |
|---|---|---|
| Default: no `SHALL_V7_EXECUTION_POLICY=1`, no createApp option, no persisted `v7.executionPolicy.state.v1` row | **inactive**, transparent pass-through | Every existing flow is unchanged: no evaluation, no marker, no state row (tested). |
| `SHALL_V7_EXECUTION_POLICY=1` / `createApp({ v7ExecutionPolicy: true })`, no persisted state | **active**, default owner policy in memory | State is mounted to the **instance-owner account**; no rules/grants/approvals exist; the legitimate owner's own account/workspace/project membership passes (tested). Every foreign account/workspace/project is denied (`account_mismatch`, `membership_*`, `device_scope_violation`). |
| Any owner write through `/api/v1/v7/policy/*` | **active** even without the flag (persisted state row) | The persisted rules/grants/approvals apply; a write also activates enforcement for all later boundary evaluations. |
| Corrupt/tampered state row | **active corrupt, fail closed** | Owner routes return **503** (`execution_policy/state_corrupt`, `corrupt:true`); prompt admission returns 403 with the same code; dispatch/claim evaluations produce a deny decision. `POST /api/v1/v7/policy/reset {confirm:true}` is the explicit owner recovery. |

- Env flag: `SHALL_V7_EXECUTION_POLICY=1`; createApp option: `v7ExecutionPolicy`; state key: `workforce_settings['v7.executionPolicy.state.v1']`.
- With the flag ON and **no rules at all** the default owner policy allows only the owner's own instance scope: it does **not** grant access to another account, workspace, project, org or tenant (these lack an active account membership and are denied by the pure core), and it does not bypass the pure core's account/governance/device/classification/cost/claim checks.
- **No migration**; state is a single KV row. No UI was added (the routes are the owner API; the Lead can wire a UI).

## 3. Where the decision runs (real runtime boundaries)

1. **Prompt admission — `POST /api/v1/prompts`** (after all request validation and before any prompt row is written):
   - `v7Policy.evaluatePromptAdmission(...)` with the prompt id that would be inserted, the real project/workspace, the verified session principal/session id, `mode`, `permission_mode`, submitted metadata and the admission boundary (`api`, or `mobile` when the mobile command inbox forwards a create with the server-set `x-shall-execution-boundary: mobile` header).
   - `decision === 'deny'` → HTTP **403** `{ code, error, executionPolicy, promptCreated: false }`, **no `prompt_runs` row**, no scheduler kick, no worker/model call (tested).
   - `decision === 'requires_approval'` → the prompt row IS created, but with status **`waiting`** (never queued), metadata records the server-derived `v7ExecutionPolicy` marker + operation digest/revision; the response carries `executionPolicy.approvalBinding`; a visible `Execution policy: approval required …` step is appended (tested).
   - `decision === 'allow'` → normal flow; a visible `Execution policy: allowed at admission …` step and response `executionPolicy { decision, code, action, operationId, operationRevision, operationDigest, classification }` are added.
   - All `POST /api/v1/prompts` callers go through this (owner desktop/API, schedules that materialize prompts, Night Shift prompts, and the **mobile command-inbox Execute**, which posts the owner-route payload to `/api/v1/prompts`). The mobile path is therefore denied **before any prompt is created**; the command stays `pending` with no receipt (tested).
2. **Claim admission — `goalAwarePromptWorker`** (after lifecycle/watchdog gates, before any spending reservation/goal round claim):
   - `evaluatePromptDispatch(restored, { phase: 'claim' })` with fresh DB facts; deny/requires_approval → worker returns `{status:'blocked'}`, visible `Execution policy` step, no model/provider call, no budget reservation.
3. **Immediately before dispatch — `goalAwarePromptWorker`** (after the spending reservation + goal claim, right before `innerWorker`):
   - `evaluatePromptDispatch(restored, { phase: 'dispatch' })` re-read on every claim (including retries and requeues). Deny → release the prompt spending/budget reservation and return `blocked`; the prompt is visibly blocked with the code.
4. **Final pre-side-effect gates inside `runPromptRun`** — with the destination actually resolved by routing and an approval consumed once immediately before the call:
   - conversational local model (`local:ollama`, locality local) before the candidate loop's `chatModelCall`;
   - provider CLI dispatch (`provider_cli:<kind>`, locality remote, providerId set) immediately before `executor.dispatch`;
   - local coding agent (`local:coding`, locality local) immediately before `agent.run`;
   - lifecycle review command loop (`local:review`, locality local) before executing declared checks.
   - On deny the run returns `blocked` and the work item is moved to blocked (where one exists); the provider/model/agent is never called.

> **Why two worker gates + final gates:** the pure core's approval snapshot is bound to the exact operation digest/revision and is consumed once. The claim/pre-dispatch gates therefore **do not consume** an approval — only the last gate immediately before the real call (`phase:'side_effect'`) calls `consumeApproval` and persists the state **before** the side effect. If persistence fails the decision becomes a deny.

## 4. Facts — derived from live state at every evaluation (never trusted from the body)

| Fact | Source |
|---|---|
| principal | `users` row + `shall_accounts` row for the initiating/verified user (`id`, `accountId`); `identityVerified` requires a verified `shall_account_identities` row when auth is configured; in the legacy auth-unconfigured runtime the local instance owner is the implicit principal. `accountRoles` from `shall_account_membership_roles` (`org_owner` → account_owner, `org_admin`/`engineer` etc. → account_admin/account_member). |
| membership | active `shall_account_memberships` row for the account in the project's organization + its role (`org_owner`→owner, engineer/reviewer/etc.→editor, observer→viewer). Missing membership/role fails closed (`membership_inactive` / `role_unknown`). Legacy auth-unconfigured falls back to the owner's `org_members` row. |
| account mount | persisted pure state is mounted to the instance-owner account (`state.accountId`); another principal → `account_mismatch`; `switchAccount` clears grants/approvals and bumps the generation. |
| device | the verified first-party session that admitted the prompt (`shall_account_sessions` row, re-read fresh at each gate: revocation/expiry → `device_revoked`/`device_expired`), scope = workspaces of the account's active memberships; or `local-instance` for the legacy local owner. The device kind/session id is server-stamped into prompt metadata (`v7ExecutionPolicy.device`) at admission. Missing device facts deny. |
| action/category | `mode` in `execute|autonomous` → **execute** (category execute, state-changing, requires a held resource claim); all other prompt modes (`ask`, `plan`, `review`, …) → **read** (observe). Action is never caller-selected. |
| operation | `operationId = prompt-run:<promptId>`, `revision = attempt number` (admission and approval issuance use the next attempt; claim/dispatch/side-effect use the current `attempts` after the scheduler increment), `details = {promptId, projectId, mode, promptSha256, permissionMode}`. Digest = pure `computeOperationDigest` over action/account/workspace/project/id/revision/details. Changing prompt text or attempt changes the digest. |
| classification | max(classifyContent(prompt text), declared metadata `egress.classification` / `egressClassification` / `dataClass` / `executionPolicy.classification`); `RESTRICTED`/unknown → `unknown` (fail closed for evaluation). Never lowered by metadata. |
| destination | exact resolved destination at the final gates (`local:ollama`, `local:coding`, `local:review`, or remote `provider_cli:<kind>` with `providerId`). Admission/claim/pre-dispatch use the runtime's local default; the destination-specific final gate catches remote classification/destination constraints. |
| cost | default `{basis:'included', amountMinor:0}` for the local Ollama / existing subscription CLI paths (no marginal per-call price in this runtime); owner prompt metadata `executionPolicy.cost` may declare `{basis, amountMinor, currency, ceilingMinor, paidPermission, unattendedPaidPermission}` and is validated by the pure core (invalid/unknown ceilings deny). |
| resource claims | admission: `{required:[], held:[]}` (no lease yet, nothing state-changing is executed); claim/dispatch/side-effect for every state-changing action: `required:['prompt-run:<id>']` and `held` = the real scheduler lease (`lease_owner` + `lease_expires_at`) bound to that exact operation/account/workspace. Missing/expired → `resource_claim_*` deny. |
| approval | owner-issued snapshot in policy state. Explicit `metadata.executionPolicy.approvalId` is honoured (any mismatch → pure deny code); otherwise the runtime selects the approval bound to exact account/workspace/project/digest/revision, preferring a currently valid one, else the most recent matching one so the pure core reports the precise `approval_revoked`/`approval_expired`/`approval_consumed` code. No approval → the pure requirement code (`policy_requires_approval`, etc.). |
| unattended | `boundary === 'night_shift'` or metadata `executionPolicy.unattended === true`. Unattended state-changing work currently fails closed on the six `unattendedProtections` unless they are all explicitly supplied (no runtime wiring of those protections in this slice). |
| policy layers | persisted `state.policies` (owner rules) combined by the pure core (most restrictive wins; conflict with deny → `policy_conflict_denied`). |

## 5. Owner API — strictly instance-owner-only

All routes are under `/api/v1/v7/policy/` and are covered by the existing owner-only fallthrough of the central auth gate (signed-out **401**, signed-in non-owner **403 `authz/route-not-wired`**) and re-check the instance owner in the handler. No body actor/account/issuedBy is trusted: `accountId`, `issuedBy`, timestamps, ids are server-derived. Every response `cache-control: no-store` (global middleware).

| Method + path | Body → result |
|---|---|
| `GET /api/v1/v7/policy/status` | `{schema, enabled, flagEnabled, enforcement, persisted, corrupt, state:{key, accountId, accountGeneration, seq, createdAt, updatedAt, counts}}`; **503** `execution_policy/state_corrupt` on tamper. |
| `GET /api/v1/v7/policy/rules` | `{total, rules}` |
| `POST /api/v1/v7/policy/rules` | `{policyId?, effect:'allow'|'requires_approval'|'deny', workspaceId?, projectId?, action?, category?, expiresAt?, revokedAt?}` → 201 `{rule,total,seq}`. accountId is forced to the owner account; a supplied foreign accountId is 403. Workspace/project must belong to the owner account (foreign → 403 `execution_policy/foreign_workspace`); project must belong to the workspace. |
| `GET /api/v1/v7/policy/grants` | `{total, grants}` |
| `POST /api/v1/v7/policy/grants` | `{grantId?, workspaceId, projectId?, actions[], expiresAt, reason?}` → 201 `{grant,total,seq}`. Time-bound, workspace/project-scoped `full_admin` grant issued by the server owner (`issuedAt=now`, `issuedBy=owner user`); governance actions rejected (`grant_not_grantable`); foreign scope 403. |
| `GET /api/v1/v7/policy/approvals` | `{total, approvals, revoked, consumed}` |
| `POST /api/v1/v7/policy/approvals` | `{promptId, expiresAt, basis?}` (server derives action/workspace/project/operationId/**current-or-next attempt revision**/details + digest from the real prompt row) **or** `{operation:{action,workspaceId,projectId?,operationId,revision,details}, expiresAt, basis?}` (server computes the digest) → 201 `{approval, operation, seq}`. `expiresAt` must be in the future. Account/issuedBy/timestamps are server-derived. |
| `POST /api/v1/v7/policy/revoke` | `{kind:'grant'|'approval'|'rule', id, reason?}` → `{revoked, seq}`. Grant → pure `revokeGrant`; approval → pure `revokeApproval`; rule → adds `revokedAt=now`. |
| `POST /api/v1/v7/policy/account/switch` | `{toAccountId}` → pure `switchAccount` (clears grants + approvals, bumps `accountGeneration`, records the switch). Target account must exist (or be the owner account); switching does **not** grant access to the target account. Used to invalidate queued work. |
| `POST /api/v1/v7/policy/reset` | `{confirm:true}` → fresh trusted owner state (only recovery path from tampered state). |

`runtime.v7Policy` is exported for integration tests/diagnostics (its `_readRaw` is not routed).

## 6. Persistence and integrity

- ONE row: `workforce_settings.key = 'v7.executionPolicy.state.v1'`, `value_json = {schema:'shall.v7.executionPolicyRuntime.state.v1', version:1, seq, createdAt, updatedAt, pure:{…pure executionPolicy state…}, integrity:'sha256:<64 hex>'}`.
- `integrity = sha256(executionStableStringify(bare without integrity))` — deterministic canonical (sorted-key) JSON. On read the schema/version, canonical integrity and state shape are validated; **any** mismatch (including a changed accountGeneration/rule/grant without updating integrity) is `corrupt`, evaluated as deny and owner routes answer 503.
- The state never stores prompt text: operation details contain only `promptSha256`, never the text; rules/grants/approvals are content-free metadata. Step details use codes/messages only.
- Single-process synchronous SQLite; no migration; no concurrency/lock beyond the synchronous read-modify-write of the one process. The integrity hash is unkeyed sha256 (tamper-evident, not a secret-keyed MAC) — an attacker able to rewrite the DB can recompute it; see limits.

## 7. Tests run

`node --test apps/local-runtime/test/v7-p003-policy-runtime.test.js` → **7 tests / 7 pass** (temp SQLite 67 migrations + temp dataDir + loopback IdP owner/non-owner + fixed v7 clock + real scheduler + fake local model):

1. **Flag OFF default** — no state row created, no policy marker/steps, owner prompt completes with one local model call, status `enabled:false`.
2. **Flag ON + loopback owner** — default owner policy allows the authenticated owner prompt (one model call); signed-out 401; signed-in non-owner 403 on status/rules/grants/approvals/rule-create/grant-create/revoke; explicit workspace+read deny rule returns 403 `policy_denied` at admission with `promptCreated:false`, no row, no model call; state tamper (`json_set` without integrity update) → status **503** `state_corrupt`, list/mutate 503, prompt admission 403 `state_corrupt`; owner reset recovers 200.
3. **Post-enqueue deny** — rule added after enqueue blocks at claim with visible `Execution policy` step + `blocked` row and zero model calls; revoking the rule then retry → completed (1 call); a new deny rule blocks the next admission with no new row.
4. **Foreign workspace** — existing context guard refuses the foreign project (no prompt row, no call, still a denial); the policy adapter's own evaluation of the same foreign facts denies with membership/role/device code; rules and grants scoped to the foreign workspace are 403 `foreign_workspace`; the owner's project still runs.
5. **full_admin** — `permissionMode:'full_admin'` prompt without an execution-policy grant is 403 `full_admin_grant_required`; with an active scoped grant it runs; revoking the grant blocks a queued prompt (`grant_revoked`, zero calls); advancing the clock past `expiresAt` blocks a queued prompt (`grant_expired`); a fresh grant + retry runs; an owner account switch blocks a queued prompt (`account_mismatch`) and switching back + retry runs.
6. **Approvals** — a `requires_approval` rule holds admission as `waiting` with an `approvalBinding` and digest; issuing an approval for the prompt's actual operation unlocks it; dispatch consumes it (persisted `consumedApprovals`); amending the prompt text changes the digest and the old approval no longer authorizes (blocked, zero call); re-approving the current operation (revision = next attempt) runs; forcing a replay of the same consumed digest is denied `approval_consumed` with zero further calls.
7. **Mobile command-inbox Execute** — a deny rule makes the owner `POST …/command-inbox/:deviceId/:clientCommandId/execute` return 403 `policy_denied` with `promptCreated:false`, **no `prompt_runs` row**, the command stays `pending`, zero model calls; after revoking the rule the same command executes, the prompt metadata records boundary `mobile`, the visible admission step records `mobile`, and it runs once.

| Command (cwd) | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-p003-policy-runtime.test.js` (repo root) | **7 tests / 7 pass / 0 fail** |
| `npm test` (repo root, all workspaces, after this change) | **2682 tests / 2636 pass / 0 fail / 46 skipped** (sum of the 26 workspace `node --test` summaries) |
| `node scripts/secret-scan.mjs` | **1391 tracked text files, 0 findings** |

> **Note:** the existing full-suite test `v64-app-bundle-updater` rewrites
> `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a side effect. That unrelated file was
> restored to base after the run. The commit contains only the four files listed in §1.

## 8. Limits (honest)

- **Only these boundaries are wired**: prompt admission (`POST /api/v1/prompts`), prompt claim, prompt pre-dispatch, the four final prompt side-effect gates (local chat, provider CLI dispatch, local coding agent, lifecycle review command loop) and mobile inbox Execute (through the admission route). Night Shift/schedule prompts that flow through prompt creation/dispatch are covered; the Night Shift controller's own non-prompt actions, direct `/api/v1/execute/:workItemId` work-item execution, generic tool/plugin invocation, outbound webhook (P0-11 egress has its own gate), repair/capture/emergency/backup and other API writes are **not** wrapped by this adapter.
- **Tool/plugin facts are not runtime-wired.** The prompt action is read/execute; `run_tool`/`run_plugin` are never produced by this adapter. The existing tool selection validation/enforcement in `runPromptRun` stays as-is; policy tool-descriptor facts (`enabled`, scope, allowedActions) are the pure core's contract but this slice does not build them from the plugin registry.
- **Destination is local at admission/claim/pre-dispatch**; the final gate resolves the real destination (`local:ollama`, `local:coding`, `local:review`, remote `provider_cli:<kind>`) so classification/destination constraints are enforced before remote provider dispatch. There is no per-project destination policy beyond rules.
- **Cost basis** defaults to `included` for local/subscription paths; paid/metered estimates from the unified spending runtime are not bridged. Metadata-declared cost is validated by the pure core. `spendingAuthority` remains the ledger authority (P0-04).
- **Classification** is deterministic `classifyContent` (secrets → RESTRICTED → unknown/deny) + declared metadata; it is not the full P0-11 egress source pipeline (that remains `egressRuntime`).
- **Device** is the first-party auth session (or the legacy local instance owner); there is no separate device registry integration. Session revocation/expiry after admission invalidates queued work (device facts re-read at every gate).
- **Unattended** (`night_shift` boundary or metadata flag) fails closed on the six unattended protections because they are not wired to runtime evidence here; no claim that unattended execution works.
- **full_admin grant requirement for `permissionMode:'full_admin'`** is an additive runtime rule on top of the pure core: the pure core uses grants only when the membership role lacks the capability (the owner role already has everything), so the adapter additionally requires an active scoped execution-policy `full_admin` grant for a prompt that asks for the `full_admin` permission mode. This is what the grant expiry/revocation tests exercise.
- **Account switch** is an owner-only explicit route over the pure state (clears grants/approvals); there is no UI. The single-owner instance never switches automatically.
- **Approvals** are one valid snapshot per exact operation (digest+revision+scope+expiry), consumed once at the final gate. The approval lookup auto-selects a matching snapshot when no `metadata.executionPolicy.approvalId` is given. Approval issuance for a prompt uses the **next** attempt revision when the prompt is not running and the current attempt when it is.
- **Shared-resource-share principals**: a non-owner whose access comes only from an explicit w58 resource share (no organization membership row) is denied by the policy (`membership_inactive`) when the flag is ON — fail closed; sharing is not bridged to policy memberships here.
- **Grants/approvals/rules are global to the one owner instance** (scoped by account/workspace/project where the pure core supports it). No per-tenant multi-account administration API exists.
- **Integrity is unkeyed sha256** (tamper-evident like the egress/spending state rows); a DB writer who recomputes the hash is trusted; no HMAC/secret key.
- **No concurrency primitive** beyond the synchronous single-process SQLite store; no UI; no HTTP pagination for lists; no pruning (state grows with owner writes).
- **`POST /api/v1/v7/policy/approvals`** accepts generic `operation` facts from the owner (owner is trusted to describe an operation) and does not verify that such an operation ever happens; only prompt-derived approvals are tied to a real prompt row.
- **Tests are FIXTURE_TESTED** — fake local model, loopback IdP, temp DB. No live provider/UI/live-owner evidence.

## 9. Next integration steps (Lead)

1. Review/merge this branch after parallel w281 (pure module only) does not touch `app.js`.
2. If desired, add a small owner UI for `/api/v1/v7/policy/*` (not in this scope; no `v3-client` change).
3. Wire the remaining execution boundaries listed in §8 (direct `/api/v1/execute`, generic tool/plugin calls, Night Shift non-prompt actions) through the same `evaluatePromptDispatch`/`evaluateExecution` adapter or a shared `attempt` seam.
4. Bridge the unified spending estimate/actual into the cost facts and the six unattended protections into runtime evidence before enabling unattended flows.
