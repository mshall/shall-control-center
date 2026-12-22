# V7.1 P0-03 — unified execution policy decision core (pure, no runtime wiring)

**Status:** **BUILT · FIXTURE_TESTED — pure decision core only, NOT WIRED.**
**Branch:** `swarm/v7-p003-execution-policy` · **Base:** `793421366c9a8e807c5470f0eef8001c0cb4a1bd`
**Worktree:** `.worktrees/worker-279-execution-policy` · **Task:** `v71-p0-03` · **Timeline tree:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0

**Directive anchors read:** P0-03 (“One policy decision at every execution boundary”: centralize effective user, role, device, workspace, project, action, data classification, destination, tool, cost, time and approval checks; apply at admission and immediately before side effects from UI, API, CLI, plugin, agent, Night Shift, retries and mobile; a revoked grant invalidates queued work; Full Admin Access never expands organization rights; bind decisions to immutable operation details; test stale approvals, account switching, conflicting policy, disabled plugins and unattended attempts; fail closed for unknown permissions) and the embedded **B2** (policy/entitlement first filter, owner-only model selection), **B3** (agents cannot increase their own permissions, spend limit or delegation depth), **B4** (validate ownership before writing; stale workers fail closed) and **C1** (approval bound to operation digest/revision/account, expiry, revocation, approve-once, default zero paid spend unattended, forbidden unattended actions) / **C3** (retrieved content cannot grant authority or rewrite policy) sections.

> **Evidence label:** FIXTURE_TESTED. In-memory deterministic decisions only. No network, filesystem, database, provider dispatch, UI, HTTP route, scheduler, migration or real agent was involved. This is not MERGED and not a live policy service.

## 1. Scope (three NEW files only)

| File | Change |
|---|---|
| `packages/shall-product/src/executionPolicy.js` | **NEW** — pure unified policy decision core, scoped grant / approval / account-switch state transitions, immutable operation digest |
| `packages/shall-product/test/executionPolicy.test.js` | **NEW** — 18 focused `node:test` tests |
| `docs/implementation/workstreams/v71-execution-policy.md` | **NEW** — this handoff |

**No existing file was modified.** No `index.js` export change, no `app.js` / `v3-client.js` change, no route, scheduler, Night Shift, plugin, mobile, retry or persistence wiring. Parallel w278 (v3-client/style) is untouched.

> **Import until the Lead adds a re-export:**
> `import { createExecutionPolicyState, evaluateExecution } from '@shall/shall-product/src/executionPolicy.js';`
>
> The module imports only `createHash` from `node:crypto`.

## 2. One decision function

```js
evaluateExecution(state, request) -> {
  schema: 'shall.executionPolicy.decision.v1',
  decision: 'allow' | 'requires_approval' | 'deny',
  allowed: boolean,                  // true only for allow
  code: string,                      // primary code
  reasons: [{ code, message, detail? }],
  obligations: [{ type, ... }],
  evaluatedAt, boundary, action, category,
  principalId, accountId, workspaceId, projectId,
  operationId, operationRevision, operationDigest,
  classification, destinationId, destinationLocality,
  costBasis, costAmountMinor, costCeilingMinor,
  unattended, grantId, grantExpiresAt, approvalId, approvalExpiresAt,
  schema: 'shall.executionPolicy.decision.v1', version: 1
}
```

- `decision` is derived from `reasons` only. No reasons → `allow`. Only approval-requirement codes
  (`approval_required`, `unattended_approval_required`, `cost_unpriced_requires_approval`,
  `policy_requires_approval`, `policy_conflict_requires_approval`) → `requires_approval`.
  Any other reason → `deny` (`deny` wins over `requires_approval`, which wins over `allow`).
- `code` is the first deny reason in fixed evaluation order, or the first approval requirement.
- `reasons` contains all deduplicated reasons found in one pass; `detail` is small structured data
  (rule ids, resource key, missing protection names). Operation `details` are never echoed.
- The returned object (and every nested reason/obligation) is deep-frozen.
- Missing/unknown **facts** never throw: they become deny reasons. Only a malformed state
  (`ExecutionPolicyError('invalid_state')`) or a non-object request throw.
- The same function is intended to be called at **admission** and again **immediately before the
  side effect** with fresh facts from the live source of truth. `boundary` is recorded, not trusted
  for authorization strength: all eight boundaries go through exactly the same checks.

### Obligations

| Type | Emitted | Meaning for the caller |
|---|---|---|
| `revalidate_before_side_effect` | every `allow` and every `requires_approval` | re-run `evaluateExecution` with the same immutable operation immediately before the effect |
| `revalidate_grant` | allow that used a scoped Full Admin grant | re-read grant state (revocation/expiry) before the effect (`grantId`, `expiresAt`) |
| `bind_approval` | allow with a valid approval snapshot | bind the run to `approvalId` + operation digest + account + revision + expiry |
| `consume_approval` | allow with a valid approval snapshot | call `consumeApproval` (approve-once) so the same approval can never authorize a second execution |
| `revalidate_tool` | allow that referenced a tool/plugin | re-read the plugin enabled state / scope before the effect (`toolId`) |
| `reconcile_actual_cost` | allow with `measured` / `estimated` cost | reconcile the actual charge because spend should not exceed the ceiling (`basis`) |
| `record_unpriced_usage` | allow with approved `unpriced` cost | record that the usage has no price; never book unknown as zero |
| `obtain_approval` | `requires_approval` | present `approvalBinding` = `{ accountId, workspaceId, projectId, operationDigest, operationRevision }` to the approval UI; only an approval with exactly that binding (plus expiry) can satisfy it |

Deny decisions carry no obligations.

## 3. Request facts

Every fact is caller-supplied. The evaluator trusts these facts as authoritative inputs (it does
not read a session, DB or clock). All fields are required unless marked optional; any missing /
malformed / unknown fact is a deny reason.

```js
{
  now,                          // ISO-8601 string, Date or epoch ms — injected clock, never read inside
  boundary,                     // 'ui' | 'api' | 'cli' | 'plugin' | 'agent' | 'night_shift' | 'retry' | 'mobile'
  principal: {
    id, accountId,
    identityVerified: true,
    accountStatus: 'active',    // anything else -> account_inactive
    accountRoles: ['account_owner' | 'account_admin' | 'account_member'],  // `roles` alias accepted
  },
  workspaceId,
  projectId,                    // null allowed only for category 'govern'
  membership: {
    accountId, workspaceId, projectId,   // projectId may be null = workspace-wide membership
    role: 'owner' | 'editor' | 'viewer',
    status: 'active',           // 'revoked' or revokedAt -> membership_revoked; other -> membership_inactive
    revokedAt?, expiresAt?,
  },
  device: {
    id, accountId,
    status: 'active',
    trusted: true,
    workspaceIds: ['ws-1'],     // must include the request workspace
    projectIds?: ['proj-1'],    // optional stricter allowlist
    revokedAt?, expiresAt?,
  },
  action,                       // one of EXECUTION_ACTIONS (the action/category matrix)
  operation: {
    id,
    revision,                   // non-empty string or finite number
    details,                    // immutable JSON details; canonicalised into the digest, never echoed
    digest?,                    // optional sha256:<64 hex>; if present must equal the computed digest
  },
  dataClassification,           // 'public' | 'internal' | 'confidential' | 'highly_confidential' | 'unknown'
  destination: {
    id,
    locality: 'local' | 'remote',
    providerId?,                // required when locality is 'remote'
    accountId?, allowed?,
    maxClassification?, allowedClassifications?,
  },
  provider?: { id, enabled?, status?, accountId?, revokedAt? },
  allowedDestinationIds?: [...], // optional explicit allowlist
  allowedProviders?: [...],      // optional explicit allowlist
  tool?: {                      // tool/plugin descriptor (required for run_tool / run_plugin)
    id, kind?: 'tool' | 'plugin',
    enabled: true,
    status?: 'active',
    accountId?,
    workspaceIds: ['ws-1'],
    projectIds?,
    allowedActions: ['run_plugin'],
    revokedAt?, expiresAt?,
  },
  cost: {
    basis: 'measured' | 'estimated' | 'included' | 'unpriced' | 'unknown',
    amountMinor?,               // required for measured/estimated
    currency?,                  // required when amountMinor > 0
    ceilingMinor?,              // required for measured/estimated/unpriced (and category spend)
    paidPermission?,            // must be true for any positive measured/estimated amount
    unattendedPaidPermission?,  // additionally true for unattended paid amounts
  },
  resourceClaims?: {            // required for every state-changing action
    required: ['port:4000'],    // resource keys this operation will touch
    held: [{ resourceKey, operationId, accountId, workspaceId, expiresAt, revokedAt? }],
  },
  unattended,                   // explicit boolean (missing -> unattended_flag_missing)
  unattendedProtections?: {     // all must be explicitly true when unattended===true
    emergencyStop, budgetCeiling, approvalBinding,
    revocationCheck, toolAllowlist, executionReadiness,
  },
  approval?,                    // frozen approval snapshot OR approvalId string (approvalId alias accepted)
  policies?,                    // optional extra policy rules for this evaluation
}
```

## 4. State, transitions and exported API

`createExecutionPolicyState({ accountId?, policies? })` returns a deeply frozen state:

```js
{
  schema: 'shall.executionPolicy.state.v1', version: 1,
  accountId: null | 'acc-1', accountGeneration: 0,
  grants: [], approvals: [], revokedApprovals: [], consumedApprovals: [],
  policies: [], switches: [],
}
```

All transitions are pure: they return a new frozen state and never mutate the previous one.
The evaluator re-reads the latest state on every call, so revocations take effect on the very next
queued/retry/mobile evaluation.

| Export | Purpose |
|---|---|
| `evaluateExecution(state, request)` | the one unified decision |
| `createExecutionPolicyState({ accountId?, policies? })` | new frozen state (optionally mounted to an account and seeded with scoped policy rules) |
| `addPolicyRule(state, rule)` | append a validated scoped policy rule |
| `grantFullAdmin(state, { grantId, accountId, workspaceId, projectId?, actions, issuedBy, issuedAt, expiresAt, reason? })` | issue a time-bound, workspace/project-scoped Full Admin grant; governance actions and foreign accounts are rejected (`grant_not_grantable`, `grant_account_mismatch`) |
| `revokeGrant(state, { grantId, revokedAt, reason? })` | mark the grant revoked; next evaluation denies `grant_revoked` |
| `createApprovalSnapshot({ approvalId, accountId, workspaceId, projectId?, operationDigest, operationRevision, issuedBy, issuedAt, expiresAt, basis? })` | frozen approval snapshot bound to the exact operation/account/revision/expiry |
| `issueApproval(state, input)` | store a snapshot (accepts raw input or a `createApprovalSnapshot` result) so it can be referenced by `approval: '<id>'` |
| `revokeApproval(state, { approvalId, revokedAt, reason? })` | revoke; even an old snapshot object with that id is denied `approval_revoked` |
| `consumeApproval(state, { approvalId, operationDigest?, operationRevision?, at })` | approve-once consumption bound to the digest + revision; later evaluations deny `approval_consumed` |
| `switchAccount(state, { toAccountId, at, fromAccountId?, actorId? })` | increments `accountGeneration`, clears `grants` and `approvals`, records the switch; stale state fails `account_mismatch` |
| `computeOperationDigest({ action, accountId, workspaceId, projectId, operationId, revision, details })` | deterministic `sha256:<64 hex>` digest over the immutable operation |
| `executionStableStringify(value)` | deterministic canonical JSON (sorted object keys) |
| `resolvePolicyEffect(effects)` | most restrictive combination: deny > requires_approval > allow; unknown effect → deny |
| `EXECUTION_REASON_MESSAGES`, `EXECUTION_APPROVAL_REQUIREMENT_CODES`, `ExecutionPolicyError` | code catalogue / helpers |

Policy rule shape (state policies and `request.policies`):
`{ policyId, effect: 'allow'|'requires_approval'|'deny', accountId?, workspaceId?, projectId?, action?, category?, expiresAt?, revokedAt? }`.
Applicable rules are combined by `resolvePolicyEffect`; `allow` never overrides another check, and a
conflict containing `deny` yields `policy_conflict_denied` with the sorted `policyIds` in `detail`.

## 5. The action/category matrix

| Action | Category | State-changing | Approval by default | Tool required | Governance scope |
|---|---|---|---|---|---|
| `read`, `preview`, `plan` | `observe` | no | no | no | — |
| `write`, `edit` | `author` | yes | no | no | — |
| `execute` | `execute` | yes | no | no | — |
| `run_tool`, `run_plugin` | `execute` | yes | no | **yes** | — |
| `send_message`, `publish`, `export_remote` | `external` | yes | **yes** | no | — |
| `deploy` | `deploy` | yes | **yes** | no | — |
| `delete` | `destroy` | yes | **yes** | no | — |
| `purchase` | `spend` | yes | **yes** | no | — |
| `manage_members`, `manage_workspace` | `govern` | yes | **yes** | no | workspace (membership `owner`) |
| `manage_billing`, `manage_account`, `manage_organization` | `govern` | yes | **yes** | no | account (`account_owner` account role) |

Capabilities by membership role — unknown role grants nothing:

| Role | Categories |
|---|---|
| `viewer` | `observe` |
| `editor` | `observe`, `author`, `execute`, `external` |
| `owner` | `observe`, `author`, `execute`, `external`, `deploy`, `destroy`, `spend`, `govern` |

**Full Admin Access** (`grantFullAdmin`) is an explicit scoped grant that can only name
`FULL_ADMIN_GRANTABLE_ACTIONS` (14 non-govern actions). It is rechecked on every evaluation for
the same account, workspace and (when project-scoped) project; it is valid only between
`issuedAt` and `expiresAt`; it requires a live membership in that workspace/project. It never
turns account-level governance into a workspace grant, never crosses to another workspace/project
or account, and does not bypass approval, cost, classification, tool, claim or unattended checks.
A base role capability (e.g. owner on deploy) does not need a grant.

**Unattended** (`unattended === true`) additionally requires all six
`UNATTENDED_PROTECTIONS`; forbids the `deploy`, `destroy`, `spend`, `govern` categories and the
external actions `send_message`, `publish`, `export_remote` (`unattended_forbidden_action`); requires
an approval snapshot for every state-changing action; rejects `unpriced` cost; and requires
`unattendedPaidPermission === true` in addition to `paidPermission` for paid amounts.

## 6. Evaluation semantics (fail closed)

Fixed check order (one pass; all applicable reasons are collected):
clock → boundary → principal/account (+ mounted-account match) → action/category → scope →
immutable operation + digest → membership + role/grant capability → device scope →
classification → destination/provider → tool/plugin → resource claims → cost →
policy layers → unattended → approval.

- **Identity & account:** `identityVerified === true`, `accountStatus === 'active'`, known
  account roles; `state.accountId` (if mounted) must equal `principal.accountId`; `switchAccount`
  clears grants + approvals and bumps `accountGeneration`.
- **Membership:** must belong to the same account/workspace/project; `status === 'active'`, not
  revoked, not expired; role must be known.
- **Device:** same account, `status === 'active'`, `trusted === true`, not revoked/expired, and
  `workspaceIds` (and optional `projectIds`) must cover the request scope.
- **Data classification:** missing/unknown denies. `confidential` / `highly_confidential` may not
  go to a `remote` destination (`classification_remote_prohibited`). Destination
  `maxClassification` / `allowedClassifications` / allowlists further restrict; a remote
  destination needs an explicit `providerId`; disabled/inactive/mismatched providers deny.
- **Tool/plugin:** required for `run_tool` / `run_plugin`; if present at all it must be
  `enabled === true`, active, not revoked/expired, same account, and its `workspaceIds` / optional
  `projectIds` / `allowedActions` must cover the request. A disabled plugin/tool blocks queued
  retries (`tool_disabled`).
- **Resource claims:** every state-changing action must supply `{required, held}`; each required
  key must be held by this exact operation+account+workspace, not revoked and unexpired.
- **Cost:** missing/unknown basis denies; `measured`/`estimated` need `amountMinor`, `currency`
  when positive, and a numeric `ceilingMinor >= amountMinor`; positive amounts need
  `paidPermission === true` (and `unattendedPaidPermission === true` when unattended);
  `unpriced` needs a numeric ceiling, is denied when unattended, and otherwise returns
  `requires_approval`; `included` is zero marginal cost and must not carry a positive amount;
  `purchase` (category spend) additionally always needs paid permission + ceiling.
- **Policy layers:** matching state + request rules combine by most restrictive effect; malformed
  rules / unknown effects are `policy_invalid`; `expiresAt`/`revokedAt` rules are inactive.
- **Approval binding:** a snapshot must be `status: 'approved'`, not revoked/consumed, same
  `accountId`, `workspaceId`/`projectId`, `operationRevision`, and `operationDigest` (calculated
  from action + account + workspace + project + operation id + revision + canonical details),
  with `issuedAt <= now < expiresAt`. Any supplied approval that fails (or an unknown id) is a
  deny — a stale approval is never ignored. Validity is required for default-approval actions,
  unattended state changes, unpriced cost and policy-required approvals; one valid approval
  satisfies all requirement sources for that exact operation. Use `consumeApproval` (the
  `consume_approval` obligation) for approve-once semantics.
- **Primary `code`:** first deny reason in the fixed check order; if no deny reasons, first
  approval-requirement code. `decision` is `allow` only when `reasons` is empty.

## 7. Tests run (2026-12-23)

| Command (cwd) | Result |
|---|---|
| `node --test test/executionPolicy.test.js` (`packages/shall-product`) | **18 tests / 18 pass / 0 fail** |
| `npm test` (`packages/shall-product`) | **782 tests / 782 pass / 0 fail / 0 skipped** |
| `npm test` (repo root, all workspaces) | **2669 tests / 2624 pass / 0 fail / 45 skipped** (aggregated self-reported sums) |
| `node scripts/secret-scan.mjs` | **1384 tracked text files, 0 findings** |

The 18 focused tests cover: action/category matrix + frozen constants; all eight boundaries;
owner/editor/viewer capability matrix + account-role distinction; scoped/time-bound Full Admin
elevation, exact project/workspace bounds, foreign account/workspace denial and non-grantable
governance; grant revocation invalidating queued retry work; approval binding + expiry + revision
+ digest + account/scope mismatch + unknown id; approval lookup/revocation with old snapshots;
approve-once consumption; account switching clearing grants/approvals; conflicting policy
(allow+deny → deny, allow+requires_approval, unknown effect, request rules, expired/revoked
rules, scoped rules, allow not overriding role denial); disabled tool/plugin + scope/expiry;
cost ceiling/paid/per-unpriced/unknown; unattended protections + approval + forbidden
categories/actions + unattended paid permission; classification/destination/provider rules;
resource claims; missing/unknown facts deny with specific reasons; operation digest determinism/
immutability/no detail leak; and a purity scan (no `Date.now`, `new Date()`, `Math.random`,
timers, `fetch`, FS/net imports, `require`; imports only `node:crypto`), deep-frozen outputs and
no input mutation.

> **Note:** the existing full-suite test `v64-app-bundle-updater` rewrites
> `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a side effect. That unrelated file
> was restored to base after the run. The commit contains only the three NEW files above.

## 8. Limits (honest)

- **Pure core only — not wired.** No `app.js` middleware/route, scheduler, ExecutionService,
  Night Shift, provider dispatch, CLI, plugin, retry, mobile, UI or persistence integration.
  A passing unit test is not runtime enforcement; P0-03 remains Pending until every boundary
  calls this (or a shared adapter) with fresh facts at admission and pre-side-effect.
- **Caller-trusted facts.** Identity/session/membership/device resolution and freshness are out of
  scope. The state is an in-memory frozen value; the caller must persist it. There is no DB, MAC,
  signature, encryption, concurrency primitive or restore/reconciliation here.
- **Grant issuance authorization is the caller's.** `grantFullAdmin` validates scope binding,
  expiry, non-governance actions and the mounted account, but does not itself evaluate the
  issuing principal's authority (the Lead/integrator must authorize the issuer in the runtime).
- **Role catalogue is a minimal baseline** (`owner`/`editor`/`viewer`; account roles
  `account_owner`/`account_admin`/`account_member`). It is not a replacement for the product's
  full authorization model; an integrator can pass a role only if it is in `EXECUTION_ROLES`.
- **Classification is coarse.** Confidential/highly-confidential + remote is denied; the full
  egress pipeline (sources, derived summaries, allowlisted destinations, egress ledger) stays in
  `egressPolicy.js`. This module does not call or duplicate it.
- **Approval usability.** One valid snapshot satisfies all approval-requirement sources for that
  exact operation; approvals are not per-requirement, and multi-step approval chains are not
  modelled. `consumeApproval` is an explicit caller obligation after the first use.
- **Cost is integer minor-unit comparison only** — no currency conversion, pricing estimates,
  reservations or reconciliation; `spendingAuthority.js` remains the ledger authority. Unknown
  cost is never treated as zero.
- **Resource claims only compare required keys with held claims.** Lease acquisition, ownership
  tokens, fencing, heartbeats and release remain in `integrationQueue.js`.
- **One decision object, one primary code.** Reasons are deduplicated by code; fixed check order
  determines the primary code. No human-readable i18n beyond the static English messages.
- **No exhaustive proof of every code path**; 18 tests cover the listed requirement matrix, not all
  106 reason messages. No real provider, device, account switch UI, database, runtime clock, or
  installed-app evidence exists here.

## 9. Next integration steps (Lead)

1. Re-export from `packages/shall-product/src/index.js` if desired (not changed here).
2. Build a thin runtime adapter that supplies fresh authoritative facts from session/account
   store, device registry, membership rows, plugin registry, budget authority, resource-claim
   state and approval store.
3. Call `evaluateExecution` at admission AND immediately before each side effect for UI/API/CLI/
   plugin/agent/Night Shift/retry/mobile; apply obligations (revalidate, consume approval,
   reconcile cost, revalidate tool/grant).
4. Persist `accountGeneration`; call `switchAccount` on account switch and `revokeGrant` /
   `revokeApproval` on revoke. Re-evaluate queued work on revocation.
5. Evidence labels: BUILT · FIXTURE_TESTED only. P0-03 stays Pending/Partial until wired and
   verified end-to-end.
