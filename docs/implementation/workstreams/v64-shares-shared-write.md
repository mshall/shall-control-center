# V6.4 A06 — shared-account write / execute permission boundaries — handoff

**Worker:** w98-shared-write · **Branch:** `swarm/v64-shared-write` · **Worktree:** `.worktrees/worker-98-shared-write`
**Base:** `659d33d` · **Date:** 2026-12-22 (Asia/Dubai)
**Status:** BUILT + FIXTURE_TESTED (real auth-gated `createApp` + loopback test IdP + temp SQLite through migration 0064). Not merged, not pushed.
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-shared-write`.

## 1. Outcome

A shared account **B** (own org owner in the same tenant) can be granted a workspace share and:

| Share actions (canonical `AUTHZ_ACTIONS`) | B may do through real HTTP routes | B may NOT do |
|---|---|---|
| `['read']` | read the shared workspace, its projects, project context, prompts, conversations/messages, goals | every write, prompt edit, send-now, conversation create/edit/archive, goal create/revise, delete, workspace manage, share management |
| `['read','write']` | **create + edit** prompts (create, PATCH text, PATCH priority), **create/edit/archive** conversations, **create/revise** goals inside the shared project; also pass the w58 gate checks | execute (`send-now` + `assertExecutionTarget`), delete, manage, share; unshared/unrelated resources |
| `['read','write','execute']` | everything above **plus** a real scheduler `send-now` claim and `assertExecutionTarget` for the shared workspace/project | delete, manage, share; mismatched workspace/project; unshared targets |

Writes/execute were then re-tested after **revoke** and after **clock expiry** — the very next request is denied. Cross-tenant account C gets `404 authz/not-found` on every read/write/execute attempt. Body actor/role fields grant nothing. `share` alone does not imply `write`/`execute` and a delegate cannot use the share API to mint actions it does not hold.

**Action mapping note:** there is no `edit` action in `AUTHZ_ACTIONS`/`RESOURCE_SHARE_ACTIONS`. "edit" in the task maps to **`write`** (create + edit). `execute` is a separate action. Share actions were changed by **revoke + create** (the service has no in-place edit; the old row remains as inactive history, and an expired row is superseded audited).

## 2. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | (a) wire **conversation** routes into `authGateAuthorizeRequest` (they previously hit the instance-owner-only fallthrough, so a shared project with write/execute could never create/edit chats); (b) harden the authenticated `authorizeShare` hook so a `create` grant may only list actions the session principal itself holds on that resource |
| `packages/shall-product/src/resourceShares.js` | pass the canonical requested `actions` to the `authorizeShare` hook for `create` (plus hook contract comment) — additive field; all other operations unchanged |
| `apps/local-runtime/test/v64-shares-shared-write.test.js` | NEW — 5 real-route tests (matrix below) |
| `docs/implementation/workstreams/v64-shares-shared-write.md` | this handoff |

**Not changed:** `packages/shall-product/src/principalAuthorization.js` (no defect found; its existing `assertExecutionTarget`/share closure was correct), migrations, every other route/service, `v3-client`, `v3-style.css`, package indexes, lockfile. No new dependency (`npm ci --ignore-scripts` only installed existing deps).

## 3. Gate fixes (real gaps found by the new tests)

### 3.1 Conversations were never wired by the data-route gate

`authGateAuthorizeRequest` handled workspaces/projects/prompts/goals and the share routes; `/api/v1/conversations*` fell to the instance-owner-only fallthrough. w58 already authorizes `conversation` through its project parent chain (and share grants cover the conversation subtree of a shared workspace/project), so a signed-in non-owner with a write share got `403 authz/route-not-wired` when creating a conversation. The new test expected the same write grant to cover conversations (the read-only test also failed to read messages).

Added branch (before prompts) in `apps/local-runtime/src/app.js`:

- `GET /api/v1/conversations?projectId=…` → `project:read`; `POST /api/v1/conversations` → `project:write` from `body.projectId` (missing projectId still gets the handler's 400; it grants nothing).
- `GET /api/v1/conversations/:id[/messages]` → `conversation:read`.
- `PATCH /api/v1/conversations/:id` and `POST /api/v1/conversations/:id/{pin,unpin,archive,unarchive,read}` → `conversation:write`.
- `POST /api/v1/conversations/:id/delete` → `conversation:delete` (write does **not** imply delete).
- Handlers still enforce that the conversation belongs to the explicit `projectId` they receive; the gate is the parent-chain check. Instance-owner behaviour is unchanged (owner passes through its org role).

### 3.2 `share` was a privilege-escalation path

The authenticated `authorizeShare` hook only checked `action:'share'`. A delegate with a `['read','share']` grant could call `POST /api/v1/shares` and create a new grant for another account on the same resource naming **`write`/`execute`/`delete`** it does not hold (and revoke/recreate as needed). That contradicts "no escalation by share action".

- `ResourceShareService` now includes the normalized `actions` array in the hook request for `operation:'create'` only (additive; `list`/`revoke` requests unchanged).
- `app.js`'s authenticated hook (after the existing `share` check) requires every requested action to pass `principalAuthz.check(context, {type, id: resourceId, action})` for the same resource. Empty/missing actions fail closed.
- `org_owner`s already hold every action → unchanged. Legacy unconfigured mode (no hook) is unchanged. A delegate with `['read','share']` can still use `share` on resources where it holds `share`, and can still grant `read` (held via its grant) — verified.
- w58's documented delegation semantics ("an explicit `share` action in a grant allows re-sharing") still hold; only the granted action set is now bounded by the delegate's own actions.

## 4. Tests (`apps/local-runtime/test/v64-shares-shared-write.test.js`)

Real `createApp` with `SHALL_AUTH_TEST_IDP=1`, `SHALL_AUTH_TEST_DATA=1`, loopback test IdP (`startLoopbackTestIdentityProvider`), two signed-in accounts (A = instance owner, B = second org owner, same tenant, different organization) plus a third account C in a **different tenant** for test 4. Every test uses its own temp SQLite DB, asserts applied head migration `0064_v64_resource_shares` and the two share tables present, and closes DB/temp files. Test 3 injects an auth clock and a controlled fake scheduler worker (real `DurablePromptScheduler` claim, no model call).

| # | Test | Assertions |
|---|---|---|
| 1 | read-only share → reads shared subtree; all writes denied | owner creates `workspace w1 ['read']` share; B reads `GET /workspaces/w1`, `GET /projects?workspaceId=w1` (p1,p2 only), `GET /projects/p1/context`, `GET /prompts?projectId=p1`, `GET /prompts/:id`, `GET /conversations?projectId=p1`, `GET /conversations/:id/messages?projectId=p1`, `GET /goals?projectId=p1`, `GET /goals/:id`. Unshared workspace w2 / p3 / its prompt / conversation list+messages denied `authz/*` 403/404. Denied: POST prompts, PATCH prompt, send-now, POST conversations, PATCH conversation, POST archive, DELETE conversation, POST goals, revise goal, DELETE project, PATCH workspace (manage), POST shares (`shares/forbidden` 403 no-store). No prompt/conversation/goal rows created, prompt/goal/workspace text unchanged, no share row created. |
| 2 | recreate with `write` → allowed prompt/conversation/goal writes; unallowed action/resource/parent denied; body actors ignored | revoke+create `['read','write']` (new share id; canonical actions). B POST prompt (201), PATCH prompt text (`changed:true`), PATCH priority; POST conversation (201), PATCH title, POST archive; POST goal (201) + revise (200, revision 2). Prompt execution context `initiatingUserId` = server-bound owner, **not** body-supplied `actorId/ownerUserId/actorAccountId/createdBy`; goal `ownerUserId` = server-bound owner (never body input). Denied: prompt/conversation/goal in p3, goal in p1 with `workspaceId:w2`, prompt with `goalId` of unshared goal, PATCH unshared prompt/conversation, DELETE project, PATCH workspace (manage), POST share by B (`shares/forbidden`, no row); no rows changed. Cross-project `parentPromptId`/`conversationId` → 400. `POST /conversations/:id/delete` denied (write ≠ delete). No ownership escalation: POST `/projects` into shared workspace refused by owner-scoped lifecycle service (403/404), cross-org project move refused (no workspace move), target-unshared move `authz`-denied; project still in w1. B's own project stays readable and its own conversation write works. |
| 3 | execute share + real claim; mismatch/unshared denied; revoke/expiry immediate | scheduler config `concurrency:1, perProjectConcurrency:1, worker: controlled`. With `['read','write']`: `assertExecutionTarget(ctxB,{w1,p1})` → `authz/not-found` 404; send-now denied at gate; prompt stays `queued`. After revoke+create `['read','write','execute']`: `assertExecutionTarget` allowed for (w1,p1) and (w1,p1,prompt1,conversation1); `w1,p3` → 409 `authz/project-workspace-mismatch`; `w2,p1` → 409 mismatch; `w2,p3` → 404 `authz/not-found`; `w1,p1,prompt2` → 409 `authz/execution-target-mismatch`; `w1,p1,conversation2` → 409 mismatch; `w1,p1,prompt2,conversation1` → 409 mismatch; B's own workspace/project allowed (membership intact). HTTP: send-now prompt1 with `projectId:p2` → 404 handler (not claimed); send-now unshared prompt3 → `authz` denied; send-now prompt1 `projectId:p1` → **200 `action:'claimed'`, `sent:true`, row `status='running'`, lease owner set**; second send-now → 409 `queue/claimed`. Owner revoke → next prompt create, send-now, project read and `assertExecutionTarget` all denied; no row created. Create `execute` share with `expiresAt` (+60s): works before expiry; advance injected clock 65s → create/send-now/read/target check denied; no row; expired row still `revoked_at:null` (query-time expiry). |
| 4 | cross-tenant C; `share` alone is not write/execute; no escalation via share or body actor | C (own tenant `t_w98_third_tenant`, linked + signed in as test IdP user 2) gets 404 `authz/not-found` for project context/workspace/prompt/messages and for prompt/conversation/goal create + send-now; C's `assertExecutionTarget` → 404; no row. Owner sharing to C's account → 403 `shares/cross-tenant` no-store, no share row. B (with `read,write,execute`, no `share`) POST share with spoofed actor fields → 403 `shares/forbidden`, no row. Revoke+create share with `['read','share']`: B can list shares on w1, but prompt/conversation/goal create + send-now + `assertExecutionTarget` still denied. **Escalation refused:** B's attempts to create project shares with `['write']`, `['execute']`, or `['read','write']` → 403 `shares/forbidden`, no rows; unrelated workspace w2 share → 403; creating a project share with `['read']` (an action B holds) succeeds and `createdBy` is the session account (body `actorAccountId/createdBy` ignored). Share-only prompt create with body actor/role fields is `authz`-denied (no row); sending self-asserted identity headers (`x-shall-user-id`, `x-shall-account-id`, `x-shall-role`) → 400 `principal/self-asserted-identity` (no row). |
| 5 | legacy unconfigured runtime unaffected | no auth env: `GET /projects`, `POST /projects` (201), POST prompt/conversation/goal all work with no cookie; no-cookie share create (201) / list (200) / revoke (200) still use the built-in owner check; 0 sessions created. |

## 5. Verification evidence (this worktree, base `659d33d`)

- `node --check apps/local-runtime/src/app.js`, `node --check packages/shall-product/src/resourceShares.js`, `node --check apps/local-runtime/test/v64-shares-shared-write.test.js` → pass.
- `node --test --test-concurrency=1 apps/local-runtime/test/v64-shares-shared-write.test.js` → **5 tests · 5 pass · 0 fail · 0 skipped**.
- `node --test --test-concurrency=1 apps/local-runtime/test/{v64-shares-shared-write,v64-shares-api}.test.js packages/shall-product/test/resourceShares.test.js` → **18 tests · 18 pass · 0 fail**.
- Earlier related/auth set (`v64-shares-shared-write`, `v64-shares-api`, `v64-auth-route-gate`, `v64-shares-ui`, `v62-workspace-api`, `v3-product-api`) before the share-hardening edit → 34 tests · 34 pass; the share-hardening edit re-ran the 18 tests above (green) and the full suites below.
- `cd apps/local-runtime && npm test` → **685 tests · 677 pass · 0 fail · 8 skipped** (pre-existing opt-in skips) — log `/tmp/w98-local-runtime-test-2.log`.
- `npm test` (root, all workspaces, final post-fix run) → **1573 tests · 1563 pass · 0 fail · 10 skipped · exit 0** (log `/tmp/w98-root-test-2.log`). Pre-hardening run was also green (1573 · 1563 · 0 · 10).
- 10 skipped are the pre-existing optional skips (same as the merged baseline).
- Commit SHA: `git log -1 --format=%H` on `swarm/v64-shared-write` (included in the lead completion message). No merge/push.

## 6. Allowed / denied matrix (quick reference)

| Operation (HTTP unless noted) | read | read+write | read+write+execute | read+share |
|---|---|---|---|---|
| GET workspace / project context / prompts / conversation messages / goals | ✅ | ✅ | ✅ | ✅ |
| POST prompt, PATCH prompt text/priority | 403/404 `authz` | ✅ | ✅ | 403/404 `authz` |
| POST/PATCH/archive conversation | 403/404 `authz` | ✅ | ✅ | 403/404 `authz` |
| POST goal, POST goal revise | 403/404 `authz` | ✅ | ✅ | 403/404 `authz` |
| POST prompt `send-now` (real claim) | 403/404 `authz` | 403/404 `authz` | ✅ 200 `claimed` | 403/404 `authz` |
| `assertExecutionTarget(ctxB,{w1,p1})` (service, real session ctx) | throws 404 | throws 404 | ✅ | throws 404 |
| DELETE project, conversation delete, PATCH workspace (manage) | denied | denied | denied | denied |
| POST share (no `share` action) | 403 `shares/forbidden` | 403 `shares/forbidden` | 403 `shares/forbidden` | creates only within own held actions |
| create share granting an action B does not hold | — | — | — | 403 `shares/forbidden` |
| cross-tenant C on any of the shared routes | 404 `authz/not-found` | 404 | 404 | 404 |

Status nuance: w58's anti-oracle rule returns **404 `authz/not-found`** when the caller has no membership in the resource's organization (our B/C setup) and **403 `authz/forbidden`** for an active same-org role denial; share management denials use **403 `shares/forbidden`**. Tests accept 403/404 for `authz/*` and assert the code prefix, never a success.

## 7. Limits / honest non-claims

- **`assertExecutionTarget` has no HTTP route.** It was exercised as a service call on a real DB-derived session context (`runtime.principalAuthz.resolveSession(cookieToken)`) with the real DB share provider — same session cookie, same clock, same SQLite. HTTP dispatch coverage uses `POST /api/v1/prompts/:id/send-now` (real prompt scheduler claim with a controlled fake worker). No model/provider was called.
- **`POST /api/v1/execute/:workItemId` remains instance-owner-only** (owner fallthrough; not wired in this slice). It was not changed and is not claimed as shared-account execute coverage.
- **Legacy handler attribution.** Prompt creation still builds its execution context with `ownerId: bootstrap.owner.id`; goals still use `GOAL_ACTOR = bootstrap.owner.id`. Inside the shared project this succeeds because the instance owner is a member of that org — the created prompt's `initiatingUserId` and the created goal's `ownerUserId` are the instance owner, **not B**. Body actor fields are ignored. This is pre-existing legacy behaviour (not a gate bug) and is asserted in test 2. Two pre-existing non-owner limitations remain and were not changed: `POST /prompts` in B's **own** org project fails `400 context/initiator-invalid` (bootstrap owner is not a member of B's org), and goal creation in B's own org is owner-scoped.
- **Workspace-owner-scoped lifecycle mutations** (workspace rename/archive, project create/move in an org where B is not owner) remain refused by the legacy `WorkspaceLifecycleService` owner check even with a `write` share; no implicit membership/ownership escalation. Tested as denials, not fixed.
- **Share actions cannot be edited in place**: revoke + create (expired rows are superseded/audited). Expiry is query-time (no sweeper); the expired row's `revoked_at` stays null. Revoke is immediate on the next request.
- **Delegation limit:** a `share` action is delegation authority for that resource; a delegate can only include actions it itself holds (added here), and self-share is rejected by the service. A delegate with `share` can still revoke/manage shares on that resource and list its audit. No admin override was added for shares.
- **Pagination/lists:** conversation list is gated at the project level via the explicit `projectId`; there is no per-conversation list filtering in this slice (a narrower conversation-only share cannot list the project's conversations; it can still read its conversation/messages by id).
- **Not changed:** no UI/v3-client/v3-style change, no new migration, no API shape change beyond the additive `actions` field passed to the internal `authorizeShare` hook. Loopback test IdP only (no live Google sign-in or production data). No merge/push.

## 8. Integration notes for the Lead

- Keep the conversation gate branch and the `authorizeShare` action-subset hook together with the `resourceShares.js` `actions` pass-through: without the pass-through the hook sees `actions:[]` and **fails closed on every authenticated share create** (owner included). `v64-shares-api` test 3 and the new tests cover this.
- If `authGateAuthorizeRequest` is reordered/reworked, preserve: conversations use the conversation parent chain; `delete` conversation needs `delete` (not write); `/send-now` is `execute`.
- The `ResourceShareService` hook contract now includes `actions` for `create` only; existing hook consumers that ignore it are unaffected (resourceShares unit tests still pass).
