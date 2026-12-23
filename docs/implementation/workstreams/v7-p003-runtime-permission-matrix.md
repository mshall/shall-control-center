# V7.1 P0-03 runtime permission matrix — independent validation

**Status:** Independent **FIXTURE_TESTED** validation complete — **9 pass / 1 fail**. One open **High** defect
**W374-D1** (direct `/api/v1/execute` bypasses a global stop/pause barrier), two **Medium** gap findings
**W374-F2** (an execute-deny rule blocks permission-admin revoke/decide), **W374-O1** (egress approvals are not
consume-once) and two **Low** observations **W374-O2 / W374-O3**. **No source or product file was edited.**
**Task:** `SW-374 / P0-03 / R04` · **Branch:** `swarm/v7-p003-runtime-permission-matrix` · **Base:** `15de615`
**Worktree:** `.worktrees/worker-374-permission-matrix` · **Timeline:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0 · **Platform:** darwin arm64

**Governing text read:** `docs/implementation/workstreams/v7-p003-policy-runtime.md`,
`docs/implementation/workstreams/v7-p011-egress-runtime.md`,
`docs/implementation/workstreams/v7-execution-boundary-facade.md`,
`docs/implementation/workstreams/v7-boundary-independent-validation.md`,
`docs/implementation/workstreams/v7-p009-stop-runtime.md`,
`docs/implementation/workstreams/v7-p009-stop-independent-validation.md`, the current `app.js` route bodies
(permission / policy / egress / stop-control / direct execute), `packages/shall-product/src/permissions.js`,
`packages/shall-product/src/executionPolicy.js`, `packages/shall-product/src/egressPolicy.js`,
`apps/local-runtime/src/executionPolicyRuntime.js`, `egressRuntime.js`, `executionBoundaryFacade.js`,
`boundarySinks.js`, `stopControlRuntime.js` and the existing `v7-p003-policy-runtime`,
`v7-p011-egress-runtime`, `v7-execution-boundary-facade`, `v6-permissions` tests.

> **Verdict for the Lead:** on base `15de615` with the **ONE execution boundary facade ON**
> (`v7BoundaryFacade` → unified policy + spending + egress) the permission matrix holds for the
> happy paths and the negative controls: real manual proposals approve-once / reject / expire; an
> exact policy approval is digest/revision/expiry/revocation/consume-once bound; V6 Full Admin
> grants are required, revocable, expire, and `revoke-all` works; external remote dispatch needs
> both an exact policy approval and an exact egress approval, and wrong
> digest/classification/destination/channel/expiry/revocation/confidential/localOnly all deny with
> zero provider calls; the direct `/api/v1/execute` boundary blocks confidential, localOnly and
> execute-deny before any side effect; signed-out is 401 and the verified non-owner is 403/404 on
> the whole matrix; audit/ledger/state are content-free. **One High defect is independently
> reproduced: an active global stop/pause barrier does not block `POST /api/v1/execute/:workItemId`**
> — the provider runner is reached and the run completes while the barrier is active (W374-D1).
> Two Medium gaps and two Low observations are recorded below. **P0-03 / P0-09 should not be
> called complete while W374-D1 is open.** No source fix was made by this validation.

## 1. Scope (exactly three NEW files)

| File | Content |
|---|---|
| `apps/local-runtime/test/v7-p003-runtime-permission-matrix.test.js` | **NEW** — 10 independent black-box tests: 9 pass, 1 deliberately red contract test (W374-D1) |
| `docs/implementation/workstreams/v7-p003-runtime-permission-matrix.md` | **NEW** — this report |
| `reports/evidence/v7-p003-runtime-permission-matrix-2026-12-23.json` | **NEW** — machine-readable evidence (criteria, findings, commands, limits) |

No source, package, migration, UI, lockfile, shared evidence or app file was touched. The only edits
made by this validation are these three new files. No server, port, DB, temp directory or background
job is left running.

## 2. Harness (black-box against the current app)

Every test calls `createApp` against a **fresh runtime** in a temp directory:

- temp SQLite **file** through **all 67 migrations** (`schema_migrations.c = 67` asserted), temp `dataDir`;
- `autoStartScheduler: false` plus the **real** `DurablePromptScheduler` (start/stop per drain), an
  injected fixed clock (`v7Now`, base `2026-06-01T00:00:00.000Z`, advanced only for expiry/reauth),
  `v7HostResourceFacts: () => ({})`, `v7EgressRegion: 'test-region'`;
- **all three V7.1 layers ON through the ONE execution boundary facade** (`v7BoundaryFacade: true` →
  `v7ExecutionPolicy`, unified spending and `v7EgressEnforcement` active) with a fixed prompt cost
  estimate and an owner budget (`POST /api/v1/v7/spending/budgets`);
- the **gated loopback test IdP** (`startLoopbackTestIdentityProvider`) with a verified owner
  (`linkIdentity` + `signIn`) and a second verified **non-owner** account/workspace, plus a
  signed-out request path (401);
- **fake** local model (`codingModelCall`, counted), a fake local coding agent (`codingAgent` that
  returns a verified result, counted) and a **counted** provider runner (`executionRunner`, no real
  process/network); a temp git repository only where an execution directory is required;
- real routes only: `/api/v1/permission-proposals*`, `/api/v1/permissions/{status,grants,revoke-all,audit}`,
  `/api/v1/v7/policy/*`, `/api/v1/v7/egress/*`, `/api/v1/v7/stop-control/*`, `/api/v1/v7/spending/budgets`,
  `/api/v1/prompts*`, `/api/v1/execute/:workItemId`, `/api/v1/projects`. Only the shared final gate
  `v7Boundary.attemptRemote(...)` is called directly for the egress-approval **scope matrix** (same
  pattern as `v7-p011-egress-runtime.test.js`); its approvals/classifications/policy are all created
  through the real owner routes.
- no real provider, network, model, phone, OS kill, owner data or secret.

Run the independent file:

```bash
node --test --test-reporter=spec apps/local-runtime/test/v7-p003-runtime-permission-matrix.test.js
```

## 3. Criterion → test → result

| # | Criterion (lead assignment) | Test in the new file | Result |
|---|---|---|---|
| C01 | temp runtime + temp SQLite through 67 migrations + temp dataDir; loopback IdP owner + second non-owner; signed-out 401 / non-owner 403/404 on every matrix route; no state change | 1 — auth matrix | **PASS** |
| C02 | real permission proposals create/list/decide approve-once → exactly one local execution; consumed once; replay cannot re-run; reject cancels; decided replay idempotent; expired proposal cannot be approved and never runs | 2 — manual proposal lifecycle | **PASS** |
| C03 | approval digest binding: stale digest (real queue-edit route), wrong digest, revoked, expired, consumed all have zero effect; fresh exact approval runs once | 3 — policy approval digests | **PASS** |
| C04 | V6 Full Admin grants: required; V6 grant alone is not enough without the execution-policy grant; active both runs; revoke stops queued work; revoke is immediate at submission; expiry; `revoke-all`; audit events | 4 — permission grants | **PASS** |
| C05 | policy + egress approvals for an external remote: default localOnly, allowlist-only, policy approval only, combined exact approvals → one provider call; wrong digest/destination/classification/channel, expired, revoked, confidential and localOnly deny with zero sink calls; content-free ledger | 5 — external remote approval scopes | **PASS** |
| C06 | direct `/api/v1/execute`: confidential blocked before side effect; default localOnly blocked; allowlist then exact approval allows one provider run; action-scoped read vs execute rules | 6 — direct execute boundary | **PASS** |
| C07 | stop/pause barrier: new prompt + retry are 409 `stop/claim-revoked`; queued prompt stays queued; fresh digest-bound resume restores; **direct `/api/v1/execute` must not bypass the barrier** | 7 — **DEFECT W374-D1** (RED) | **FAIL** |
| C08 | audit content-free: prompt marker absent from permission audit, policy/egress state and ledger, stop state, spending state, `audit_events`; manual proposal payload is the documented owner-reviewed exception | 8 — content-free audit | **PASS** |
| G01 | characterization: an active execute-deny rule also blocks V6 permission grant revoke / revoke-all / proposal reject (shared `action=execute` sink gate) | 9 — **GAP W374-F2** | **PASS (observation)** |
| G02 | characterization: advancing injected `v7Now` by +1h does not expire a 60s V6 grant / 1h manual proposal (`PermissionService` uses its own wall clock) | 10 — **GAP W374-O3** | **PASS (observation)** |

### Deliberate positive / negative controls inside the passing tests

- Manual approve-once: prompt goes `waiting → queued → completed`; exactly **1** fake-agent call;
  the proposal view becomes `consumed` with `consumedAt`; audit emits `manual_proposal_created`,
  `manual_proposal_approved`, `manual_proposal_consumed`; replaying the consumed proposal by
  resetting the row to queued is refused with `manual_approval_consumed` and **0** extra agent
  calls. Reject sets prompt `cancelled`; re-approval returns 400; the retry is refused
  (`queue/blocked` with `manual_approval_rejected`). Expired proposal: view `expired`, approval
  400, retry refused (`manual_approval_expired`), zero extra calls.
- Policy approvals: revoked → `approval_revoked`; expired (clock +2s) → `approval_expired`; amended
  prompt text via `PATCH /api/v1/prompts/:id/queue` → `policy_requires_approval`; explicit
  metadata approvalId referencing an approval for another digest → admission 403
  `approval_digest_mismatch` with **no prompt row**; fresh approval (revision 2) → completed once
  and `consumedAt` set; replay → `approval_consumed`, zero extra model calls.
- V6 grants: no grant → 400 permission/grant-required; V6 grant only → 403
  `full_admin_grant_required`; both grants → completed; revoked before claim → blocked
  "Full Admin Access grant is revoked" with zero model calls; revocation is immediate at
  submission (400); expired grant (persisted expiry aged) → 400 and not active; `revoke-all`
  revokes ≥2 active grants and leaves `activeGrants: []`; audit has `grant_created` /
  `grant_revoked` and no prompt text.
- Remote approvals: default localOnly ledger `deny_local_only_policy`, zero provider calls;
  allowlist-only → `deny_approval_required`, zero calls; add policy `requires_approval` (action
  execute) → prompt `waiting` with digest; policy approval + retry → policy consumed, egress
  denies (`deny_approval_required`/`deny_approval_digest_mismatch`), zero calls; then exact egress
  approval (server-derived `approvedBy`; a caller-supplied `approvedBy` is ignored) + fresh policy
  approval → exactly **1** `executionRunner` call with provider `codex`, cwd = real path of the repo
  (`realpath`), ledger `allow_remote_with_basis` on the `retry` channel with the egress approval id;
  row is honestly `blocked`/`unverified` when the runner produced no diff. Scope matrix: wrong
  digest → `deny_approval_digest_mismatch`, wrong destination → `deny_approval_destination_mismatch`,
  wrong classification → `deny_approval_classification_mismatch`, wrong channel →
  `deny_approval_channel_mismatch`, expired → `deny_approval_expired`, revoked →
  `deny_approval_revoked`, confidential (even approved) → `deny_classification_remote_prohibited`,
  localOnly → `deny_local_only_policy`; every one with 0 sink calls. Ledger entries only the
  whitelisted content-free keys; outbound marker absent from ledger/state.
- Direct execute: confidential work item → 403 `classification_remote_prohibited`, no context /
  checkpoint / dispatch audit, zero provider calls, egress ledger records the deny; internal under
  default localOnly → 403 `deny_local_only_policy`, zero provider calls; allowlist → 403 approval
  required; exact egress approval → 200 `completed`, `verified:false`, exactly **1** provider call,
  ledger allow with the approval id; add deny-execute rule → 403 `policy_denied`, zero new calls
  while a read (`ask`) prompt admission is 201 `action:'read'` `decision:'allow'`; revoke the rule
  and add deny-read → read prompt 403 `policy_denied`, direct execute (action `execute`) still
  200 with the **2nd** provider call.
- Pause: pause request 201, `changed:true`, actor = owner; prompt admission 409 `stop/claim-revoked`
  (no row added); retry 409 `stop/claim-revoked`; queued prompt stays queued, **0** local model
  calls; after a fresh preview digest reauthorization, resume 200 (`view.display:'active'`) and the
  queued prompt completes (1 local call); the direct execute route's baseline (before the pause)
  returns 200 and its post-resume call returns 200 — but under the pause it also returned 200
  (defect below).

## 4. FINDINGS (open — not fixed by this validation)

### W374-D1 — active global stop/pause barrier does not block `POST /api/v1/execute/:workItemId` (High)

**Failed test:** `V7.1 P0-03 independent permission matrix DEFECT W374-D1: global pause blocks prompt
admission and retry; a fresh digest-bound resume releases; sibling direct /api/v1/execute cannot
bypass the stop barrier` (RED).

**Expected:** with an active global `pause` barrier (created through the real
`POST /api/v1/v7/stop-control/request`), a direct `POST /api/v1/execute/:workItemId` is refused
before any provider dispatch, writes no execution context / checkpoint / `execution.dispatched`
audit and never reaches the provider runner.

**Observed** (fresh harness, facade ON, provider `codex` authenticated, egress allowlist for
`provider_cli:codex` + exact egress approval so the sibling is normally allowed):

| Step | Request | Result |
|---|---|---|
| Baseline before barrier | `POST /api/v1/execute/wi_w374_pause {projectId}` | **200** `{status:'completed', verified:false, …}`; `executionRunner` calls = **1** |
| Create global pause | `POST /api/v1/v7/stop-control/request {kind:'pause',scope:{type:'global'}}` | **201** `changed:true`, display paused; (prompt admission 409, retry 409, queued prompt stays queued) |
| **Direct execute while paused** | same `POST /api/v1/execute/wi_w374_pause {projectId}` | **200** `{status:'completed', verified:false, …}`; `executionRunner` calls = **2** (`1 extra`); `executionCounts` before `{contexts:3, checkpoints:1, audits:2}` → after `{contexts:4, checkpoints:2, audits:3}` (context + checkpoint + dispatch audit written while paused) |
| Fresh digest-bound resume | preview-resume + `POST /api/v1/v7/stop-control/resume {confirm:true, reauthorization:{digest}}` | **200** resumed, `view.display:'active'`; the queued prompt completes (1 local call) and the same direct route returns 200 again (calls 3) |

**Exact reading / root cause:**

1. `apps/local-runtime/src/app.js:10471` is the `POST /api/v1/execute/:workItemId` handler. It builds
   an execution context, calls the facade `authorizeDirectExecute` (policy), then calls
   `executor.dispatch` at `app.js:10543` — there is **no stop-control admission check** and no
   task registration.
2. Stop-control enforcement is only: `stopControlRuntime.wrapPromptQueueOperations` wrapping
   `createPrompt` and `retryPrompt` (`stopControlRuntime.js:747-791`), `wrapPromptWorker` registering
   tasks for scheduler-claimed prompt runs (`stopControlRuntime.js:836-…`), and the SQLite triggers
   `trg_stop_control_prompt_insert_v1` / `trg_stop_control_prompt_claim_v1` which fire only on
   `prompt_runs` INSERT and queued→running UPDATE (`stopControlRuntime.js`). Direct execute creates
   `execution_contexts`, writes checkpoints and dispatches the provider without a `prompt_runs` row,
   so none of the three gates observe it.
3. `app.js` has exactly two `executor.dispatch(` call sites: the prompt worker (`app.js:6257`, guarded
   by the stop worker wrapper and the DB claim trigger) and the direct route (`app.js:10543`,
   **unguarded**). Source grep (`grep -n "executor.dispatch" app.js`) is the inventory evidence.

**Impact:** a global pause/emergency/drain/cancel barrier does not stop the direct work-item
execution path; the provider is called while the system reports paused. The route is instance-owner
authenticated and still passes the execution-policy + egress gates, so this is an owner-authorised
barrier bypass (not a cross-principal escalation). It breaks the P0-09 stop contract and the
"no bypass via sibling routes" acceptance criterion.

**Suggested remedy (not applied):** call the stop-control admission decision for the work item's
project/workspace/account (and agent when present) **before** the boundary evaluation and
`executor.dispatch`; register a stop-control task for the direct execution (so `scheduler.cancel`
/ emergency can observe it) and report its real outcome; also consult the legacy
`emergencyDispatchBlockers` path. Add a regression test for global/project/workspace/agent pause,
emergency and resume on the direct route.

### W374-F2 — an execute-deny rule also blocks permission administration (grant revoke / revoke-all / proposal reject) (Medium)

**Observed** (test 9, PASS as a characterization; facade ON):

| Step (workspace `deny` rule, `action:'execute'`) | Result |
|---|---|
| `POST /api/v1/permissions/grants/:id/revoke` | **403 `policy_denied`**; `permission_grants.revoked_at` stays NULL |
| `POST /api/v1/permissions/revoke-all` | **403 `policy_denied`**; no grants revoked |
| `POST /api/v1/permission-proposals/:id/decide {decision:'reject'}` | **403 `policy_denied`**; proposal stays `pending` |
| `POST /api/v1/v7/policy/revoke {kind:'rule', id}` (owner control) | **200**; then the same grant revoke returns **200** and revokes |

**Root cause:** with the facade ON, `v7SinkGate` wraps the permission admin routes
(`app.js:13249-13270`, `permission-proposal-decide`) and `boundarySinks.gate` evaluates every kind
with `action: 'execute'` (`boundarySinks.js` — `action: 'execute'`, `authorizePromptSideEffect`).
A workspace execute-deny rule therefore also denies the admin sinks.

**Impact:** while an owner has an execute-deny rule active, the owner cannot revoke a Full Admin
grant, cannot `revoke-all`, and cannot reject a pending manual proposal through the permission
routes — the safety/administrative actions share the execution action. Workaround exists: the
policy-rule revoke route itself is not sink-gated, so the rule can be revoked first. Fail-closed
(no unauthorised effect), but the permission matrix's "revoke" controls are unavailable under a
deny rule.

**Suggested remedy:** give these admin kinds their own action (e.g. a non-execute governance action
or a dedicated `permission_admin` action), or exempt revoke/revoke-all/reject from the execute
deny path so safety revocation is never blocked by an execution rule; keep approval for the
grant-creating/execute direction.

### W374-O1 — egress approvals are not consume-once (Medium, known gap)

**Observed** (test 5, scope-matrix segment): after one exact egress approval for
`operationId/content/destination/channel`, the same `v7Boundary.attemptRemote(...)` call was allowed
**twice** with the **same** egress `approvalId`; the counted sink was reached 2 times; the same
approval is not consumed (`egress/approvals` has no consumed field). This matches the documented
pure-egress semantics ("egress approvals remain non-consume-once; the policy approval is
consume-once"). **Impact:** a replayed identical outbound payload can be sent again under one
approval until it expires or is revoked. **Remedy:** consume the egress approval by id+digest at
allow time, or require the consume-once policy approval for the same sink so the approval pair is
single-use. Observation only; no source edit.

### W374-O2 — the policy approval is consumed before the egress gate decides (Low, honest limit)

**Observed** (test 5): a `requires_approval` execute prompt with only the policy approval consumes
it at the policy side-effect gate, then the egress gate denies because no egress approval exists
(`policy/approvals.consumed` contains the id; zero provider calls). After the egress approval is
added, a **fresh** policy approval for the next revision is required. No unauthorised effect; the
approval is spent on a denied attempt. **Remedy:** evaluate the egress gate before consuming the
policy approval, or make the final decision composite (consume only when all gates allow). This is
the same limitation recorded in `v7-boundary-independent-validation.md` §5.

### W374-O3 — `PermissionService` uses its own wall clock, not the injected `v7Now` (Low)

**Observed** (test 10): `app.js:973` constructs `new PermissionService(db)` with no `now` option
(`PermissionService` otherwise accepts `{ now }`). After advancing the fixed runtime clock by
**+3,601,000 ms**, a 60s V6 Full Admin grant was still `active` and a 1h manual proposal was still
`pending`; the 60s/1h TTLs did not follow `v7Now`. To exercise expiry, the test had to set
`expires_at` / `expires_at` to a past date (`2000-01-01…`) in SQLite. Policy and egress approvals
(their runtimes receive `now: v7Now`) do follow the injected clock. **Impact:** the permission
layer's expiry is on a different clock than the policy/egress layers; around the boundary and in
fixed-clock tests, a V6 grant/proposal can be active/pending after policy thinks time has passed.
**Remedy:** pass `now: () => new Date(v7Now())` when constructing `PermissionService`.

## 5. "Hidden routes" / unwrapped-sibling inventory (honest)

- The direct `/api/v1/execute/:workItemId` route (W374-D1) is the **only other** `executor.dispatch`
  call site in `app.js` besides the prompt worker. It is the confirmed stop-barrier bypass.
- Source inventory at this base: `app.js` has **16,273 lines**, **474** mutating route registrations
  (`app.post/put/patch/delete(`) and **366** GET registrations, and **64** explicit `v7SinkGate(`
  call sites. Most routes are not sink-gated — this was already recorded by w333/w339/w346/w353.
- **Not runtime-exercised in this round** (do not claim as covered): `POST /api/v1/v7/night-shift/execute`
  and its task materialisation (a `prompt_runs` INSERT, so the stop-control DB insert trigger is the
  expected (source-read, not executed) blocker), the schedule executor prompt materialisation,
  the mobile command-inbox Execute path, `POST /api/v1/autopilot/runs/:id/execute`, lifecycle
  prompts, autopilot/flow/goal activation, and the broad data/workflow route families.
- **Inherited known gaps (not re-run here):** `POST /api/v1/runtime/ollama/load|unload` remain
  unwrapped on the execute-deny path (W353-R1, `v7-boundary-independent-validation.md` §5);
  `POST /api/v1/models/discover` performs a direct remote fetch without a sink/egress gate (source
  note in the same doc); model-evolution routes have no `v7SinkGate`.
- Non-owner paths were validated (401/403/404); shared-principal / per-role permission shares were
  **not** exercised in this round.
- The egress `attemptRemote` scope matrix drives the shared final gate directly (no public HTTP
  route exists for these generic remote channels); the policy+egress approval path for the real
  remote provider CLI **is** exercised through real prompt routes.

## 6. Verification

| Command (run in this worktree) | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p003-runtime-permission-matrix.test.js` | **tests 10 · pass 9 · fail 1 · cancelled 0 · skipped 0 · todo 0** — exit 1 (the 1 fail is the deliberate W374-D1 red test); ~33 s |
| `node --check apps/local-runtime/test/v7-p003-runtime-permission-matrix.test.js` | syntax OK |
| `TMPDIR=<fresh empty dir> npm test` (repo root, all workspaces) | **exit 1 — 26 workspace summaries: 3733 tests / 3672 pass / 2 fail / 59 skipped**. Failures: (1) the deliberate **W374-D1** red test in `@shall/local-runtime` (1711 tests / 1653 pass / 1 fail / 57 skipped); (2) the pre-existing unrelated **Godot 4.8 headless** load-flaky test in `@shall/shall-product` (passes standalone 1/1, 7.7 s, after the full run; not from this round). The full suite rewrote the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json`, restored with `git checkout --`; only the three new files are in the change. |
| `npm run secret-scan` (after staging the new files) | **passed — tracked text files, 0 findings** (see evidence `verification.secretScan`) |
| `git diff --stat` vs base | exactly the three NEW scope files; no modified tracked file |

## 7. Limits

- **FIXTURE_TESTED only**: temp SQLite through all 67 migrations, temp dataDir, gated loopback IdP
  (owner + second verified non-owner), fixed clock, fake local model / fake coding agent / counted
  provider runner, temp git repo. No network, no real model/provider, no owner data or secret.
- The 1 failing test is **deliberate** (it asserts the required stop-barrier behaviour for the
  direct execute sibling and records W374-D1). The `npm test` exit code therefore reflects that
  open finding, not a broken harness.
- V6 grant/proposal expiry was exercised by aging the persisted `expires_at` to the past because
  `PermissionService` ignores the injected clock (W374-O3); policy/egress approval expiry does use
  the injected `v7Now` (+1s/+2s clock moves).
- `v7Boundary.attemptRemote` (the shared final gate for generic remote channels) is called directly
  for the egress scope matrix — no public HTTP route exists for those channels; all approvals,
  classifications and policy are created through owner routes.
- `createApp` runs with `v7BoundaryFacade: true` (the strictest composition). The legacy
  flag-only combinations (facade OFF) were re-validated by the existing suites and are not
  duplicated here.
- Only single-process synchronous SQLite; no production/HA guarantee is claimed. No source
  changes, no migrations, no UI; all V7.1 flags remain default OFF in the shipped app.
