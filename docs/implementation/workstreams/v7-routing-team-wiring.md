# V7 B2/B3 wiring — provider inventory/routing + Auto Team in the real runtime

**Status:** BUILT · WIRED · FIXTURE_TESTED — owner HTTP APIs + durable versioned JSON state in the existing `workforce_settings` KV table, bound to the owner tenant/workspace rows. Tests use a temp SQLite file through all 67 migrations, a temp dataDir and the loopback test IdP. **No migration, no `v3-client`/UI change, no package index change, no actual provider dispatch.**
**Branch:** `swarm/v7-routing-team-wiring` · **Base:** `f14749f`
**Worktree:** `.worktrees/worker-234-routing-team-wire` · **Timeline:** tree `tree-5b69afa374319480` · tasks `b2-provider-routing`, `b3-auto-team`
**Pure modules (merged, untouched):** `packages/shall-product/src/providerRouting.js`, `packages/shall-product/src/autoTeam.js`

## 1. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | **modified** — import, `createV7RoutingTeamRuntime` instantiation, 53 owner routes under `/api/v1/v7/routing/…` and `/api/v1/v7/team/…`, returned `v7RoutingTeam` |
| `apps/local-runtime/src/v7RoutingTeamRuntime.js` | **NEW** — durable state, revision/digest checks, owner-tenant workspace scope, validation adapters over the two pure modules |
| `apps/local-runtime/test/v7-routing-team-wiring.test.js` | **NEW** — 5 tests (routing lifecycle/persistence, Auto Team lifecycle, review independence, scope fail-closed, loopback-IdP auth) |
| `docs/implementation/workstreams/v7-routing-team-wiring.md` | **NEW** — this handoff |

No other file is part of the commit. (Full-suite runs can rewrite unrelated `reports/evidence/*` snapshots; those are reverted and never committed.)

---

## 2. Durable state seam (no migration)

Two additive rows in the existing `workforce_settings` KV table (`0009_workforce.sql`):

| key | value JSON |
|---|---|
| `v7.routing.state.v1` | `{ schema:'shall.v7Routing.state.v1', version:1, revision, savedAt, digest, content:{ inventory, runtime, policy } }` |
| `v7.team.state.v1` | `{ schema:'shall.v7Team.state.v1', version:1, revision, savedAt, digest, content:{ workspaces, plans, ownership, handoffs, reviews, reviewPlans, agents } }` |

- `digest` = unkeyed SHA-256 over canonical (sorted-key) JSON of `content`. It is **tamper-evidence, not a MAC**. Schema/version/revision/digest or structural mismatch fails closed: every route in that family returns **503** `v7/routing-state-unreadable` / `v7/team-state-unreadable`; it never silently resets state.
- Both rows are created at boot when absent (`revision: 1`). Every mutation increments the family `revision`, persists synchronously, then swaps the in-memory snapshot (no partial in-memory commit before the write succeeds).
- **Optimistic concurrency:** every mutating call requires `expectedRevision` (positive integer) and returns the new revision. Missing ⇒ 400 `v7/revision-required`; stale ⇒ 409 `v7/revision-conflict`. Plan mutations additionally require `planRevision`, which must equal `plan.revision` (400 `v7/plan-revision-required`, 409 `v7/plan-revision-conflict`).
- SQLite JSON is the only persistence; there is no cross-process lock and no migration path beyond the version check.
- Restart rehydrates both rows (inventory/runtime/policy and workspaces/plans/ownership/handoffs/reviews/agents) and keeps the same revisions.

---

## 3. Authentication / tenancy / scope

All routes are under `/api/v1/v7/` and therefore use the existing central auth gate (no per-route branch):

- auth configured / test mode: signed-out ⇒ **401** `auth/not-signed-in`; signed-in non-owner ⇒ **403** `authz/route-not-wired`; owner ⇒ admitted. Legacy unconfigured local mode keeps the bootstrap-owner behaviour.
- The service is bound to `bootstrap.owner.id` and its `users.tenant_id`. Every workspace named by a path/query/body is looked up through `workspaces → organizations` and must be in the owner tenant; foreign-tenant and unknown workspaces both return **404** `v7/team/workspace-not-found` (no existence oracle). A plan is additionally bound to its own `workspaceId`: `GET /team/plans/:id?workspaceId=<other own workspace>` and plan lists filtered by an unrelated workspace return **404**/empty.
- Unknown plan/review/handoff/inventory ids are **404**; workspace deletion is refused while a plan exists in it (409 `v7/team/workspace-in-use`).
- Body `owner`, `ownerId`, `actor`, `tenantId` are never authority. The only caller-supplied identity is the optional `editor` label on plan edits, which is always treated as `kind:'agent'` and can never change `envelope` or `workflows`.
- No route takes a filesystem path, provider credential, or a raw discovery result as authority.

---

## 4. B2 provider routing API (`/api/v1/v7/routing…`)

| Method + path | Behaviour |
|---|---|
| `GET /status` · `GET /state` | revision, savedAt, inventory count, policy, runtime copy (`/state` adds the full built inventory view) |
| `GET /inventory` | built inventory from stored observations: `entries` each with metadata, `entitlement`, `failure`, `metrics`, `status` booleans and `statuses[]` |
| `POST /inventory` | `{expectedRevision, entries}` — validate + replace all observations (`buildProviderInventory`); response is the normalised inventory view |
| `GET /inventory/:id` · `PUT /inventory/:id` | one entry view / full replace (`{expectedRevision, entry}` with `entry.id === :id`; creates when absent) |
| `POST /inventory/:id/state` | `{expectedRevision, status?, failure?, entitlement?, lastCheckAt?, metrics?}` — partial status/metrics merge; validates every flag/field; marks state explicitly (never infers) |
| `GET /runtime` · `PUT /runtime` | stored `{failures, attempts, spend}` / owner import of normalised runtime observations (validated + confirmed by the pure module) |
| `POST /outcomes` | `{expectedRevision, event}` → pure `recordRoutingOutcome` (success clears failure/attempts; failure increments attempts; measured `costMinor` accumulates spend). `event.at` defaults to the injected clock. |
| `GET /policy` · `PUT /policy` | stored owner policy / replace (whitelisted keys + pure validation: preference, enable/allow/block lists, billing routes, localOnly, minQuality, cooldownMs, maxRetries, spendCapMinor, providerSpendCapsMinor, taskBudgetMinor) |
| `POST /decide` | `{request, policy?, runtime?, now?}` — **read-only** pure `decideProviderRoute` over persisted inventory; returns `outcome`, `selected`, `reason`, `rejected[]`, `blockers[]`, `options[]`, `waitUntil`, `strict`, `handoff`, `counts`. Never writes state, never calls a provider. |
| `POST /checkpoints/validate` | `{checkpoint, now?}` → pure `validateReconciledCheckpoint` (`reconciled`, `blockers[]`, credential-stripped `checkpoint` summary) |
| `POST /handoff/plan` | `{checkpoint, fromCandidateId, request?, policy?, runtime?, now?}` → pure `planProviderHandoff`: unreconciled ⇒ 200 `allowed:false`, `handoff_checkpoint_unreconciled`, `route:null`, `options:[reconcile_checkpoint]`; reconciled ⇒ destination chosen with the same Auto/strict/local-only/cap rules and a secret-stripped checkpoint summary. Read-only. |

### 4.1 What is preserved from the pure module (and what the wiring adds)

- **Independent status dimensions** (`installed/running/authenticated/compatible/healthy/offline/rate_limited/exhausted/unknown`) are stored separately; a state patch merges only the supplied flags. Validation rejects non-boolean/unknown flags and unknown body fields.
- **No automatic entitlement inference.** A remote comparison entry with omitted entitlement stays `entitlement.status: 'unknown'`; a local billing route defaults to `entitled` (the pure module's documented rule). An API-billed candidate with `basis:'chat_subscription'` is rejected by the decision as `entitlement_unverified` even if the observer wrote `entitled`. The wiring never derives entitlement from billingRoute/subscription.
- **Strict selection never substitutes**: strict requires `modelId` (400 `provider_routing/missing_explicit_model`); missing model ⇒ `blocked` with `strict_model_not_found`; a blocked/cooldown explicit candidate ⇒ `wait`/`blocked`, `selected:null`, other candidates reported `strict_model_fixed`, owner-only `switch_to_auto` option present but never applied.
- **Failure classes, cooldown, retry limit, spend caps** are exactly the merged pure logic. `POST /outcomes` is the only way runtime attempts/spend/failures change.
- **Local-only** (`request.localOnly`, `policy.localOnly`, sensitivity `confidential|highly_confidential|restricted`) remains binding: waiting local beats any remote and remote rejections stay `local_only`.
- **Body-whitelist validation** for decide: unknown `request`/`policy`/control fields ⇒ 400 (`provider_routing/invalid_request|invalid_policy`, `v7/invalid-body-field`). `inventory` cannot be supplied in a decide body — inventory is persisted state only. Runtime overrides (if supplied) are canonicalised/validated.
- **Handoff checkpoint redaction** is the pure module's allow/deny sanitizer: credential-looking keys/values are omitted (`omittedFields` reports paths) and never returned.

---

## 5. B3 Auto Team API (`/api/v1/v7/team…`)

| Method + path | Behaviour |
|---|---|
| `GET /status` | revision, savedAt, counts, role list, workflow kinds, complexities, default envelope, role definitions |
| `GET /workspaces` · `POST /workspaces` | list owner-tenant configs / create `{expectedRevision, workspaceId, manual?, automatic?, workflows?, templates?}` → pure `createWorkspaceTeamConfig` (409 exists) |
| `GET/PATCH/DELETE /workspaces/:workspaceId` · `POST /workspaces/:workspaceId/delete` | get / owner patch `{expectedRevision, patch:{manual?,automatic?,workflows?}}` (unknown patch fields 400; workflow refs validated) / delete when no plans exist (DELETE takes `{expectedRevision}` body) |
| `GET /agents` · `PUT /agents` | owner-supplied planning/workforce registry (`{expectedRevision, agents}`) used for capability assignment and review independence derivation; validated (roles/capabilities/tools/cost/depth/available; unknown fields 400) |
| `GET /plans?workspaceId=` · `POST /plans` | list (owner tenant; workspace filter validated) / create `{expectedRevision, workspaceId, planId?, goal, template?, complexity?, workflows?, envelope?, tasks}` → pure `buildTeamPlan` using the stored workspace config (config required; cycle ⇒ 400 `dependency/cycle`; duplicate id ⇒ 409). A zero-epoch ownership state is created with the plan. |
| `GET /plans/:planId` (optional `?workspaceId=`) | plan + ownership + handoffs + reviews (scope mismatch ⇒ 404) |
| `PATCH /plans/:planId` · `POST /plans/:planId/edit` | body `{expectedRevision, planRevision, patch:{goal?,complexity?,tasks?,workflows?,envelope?}, editor?}` → pure `editPlan`; `editor` is always treated as agent-kind, so `envelope`/`workflows` edits ⇒ 403 `plan/permission-escalation`; owner edits cannot exceed the envelope (tools/cost/delegation rejected by the pure validator) |
| `PATCH /plans/:planId/tasks/:taskId` | `{expectedRevision, planRevision, task, editor?}` → pure `updatePlanTask` |
| `POST /plans/:planId/assign` | `{expectedRevision, planRevision, agents?, at?}` → pure `assignPlan` (stored registry unless `agents` supplied); capability-based assignment + DeepSeek preference for implementer tasks; never executes/expands tools/cost/depth |
| `POST /plans/:planId/activate` | `{expectedRevision, planRevision, at?}` → pure `activatePlan` as the server-derived owner actor; requires every task owned, freezes the plan (`plan/not-draft` ⇒ 409 afterwards) |
| `GET/POST /plans/:planId/schedule` | pure `schedulePlan`: dependency waves, global/per-role/per-owner caps, exclusive write-path claims, `deferred[].reason` incl. `shared_write`, simple ⇒ maxParallel 1. Optional `planRevision` must match. |
| `GET/POST /plans/:planId/validate` | pure `validatePlan` (`ok`, `errors`, dependency `graph.levels/order/writeConflicts`; optional `requireOwners`) |
| `GET /plans/:planId/ownership` | stored ownership state (epoch, grants with tokens, history) |
| `POST /plans/:planId/ownership/grant` | `{expectedRevision, owner, resources, at?}` → pure `grantOwnership`; resources must be inside the plan tasks' `writeFiles` (400 `ownership/resource-outside-plan-write-scope`) |
| `POST /plans/:planId/ownership/transfer` · `/revoke` | pure transfer (from must hold every resource; epoch+token advance, old token invalidated) / revoke |
| `POST /plans/:planId/ownership/check` | `{owner, resource, token, epoch?}` → `{allowed:boolean}` against the latest stored state only (fail-closed; never trusts a worker-cached snapshot) |
| `POST /plans/:planId/handoffs` | `{expectedRevision, taskId, from, to, baseCommit, changedFiles, acceptedDecisions, evidence, outstandingQuestions, nextStep, resources?, handoffId?, planRevision?, …}` → pure `issueHandoff`: validates scope/base/evidence, **redacts secret-looking values** (`redactedFields`), lists names of dropped unknown fields (`omittedFields`), advances ownership epoch and returns `invalidated` old tokens; previous owner loses authority atomically. Unknown body keys are never copied into the handoff. |
| `GET /plans/:planId/handoffs` · `GET/POST /team/handoffs/:handoffId/validate` | list / re-validate a stored handoff against its plan (`ok`, `errors`) |
| `GET /team/reviews?planId=` · `GET /team/reviews/:reviewId` · `POST/GET /team/plans/:planId/reviews` | list / get / open review (also bound to a real owner plan) |
| `POST /team/reviews/:reviewId/findings` | `{expectedRevision, finding|criterionId/summary/reproduction/severity/findingId}` → pure `addFinding` (known criterion + reproducible steps/expected/actual required) |
| `POST /team/reviews/:reviewId/findings/:findingId/resolve` | `{expectedRevision, evidence}` → pure `resolveFinding` |
| `POST /team/reviews/:reviewId/resubmit` | `{expectedRevision, changeRevision?}` → pure `resubmitReview` (no open findings, revision must increase) |
| `POST /team/reviews/:reviewId/decision` | `{expectedRevision, decision:'approve'|'request_changes', reviewer, rationale?}` → pure `decideReview` (assigned reviewer only, open findings block approval, self-approval forbidden, repair cycles bounded ⇒ `held` `repair_cycle_limit`) |

### 5.1 Wiring-specific safety rules

- **Workspace config is required before planning** (`404 v7/team/workspace-config-required`) so plans always come from an explicit per-workspace template; workflow refs (Autonomous CTO / AI Council / Night Shift) are validated/carried opaquely and never run.
- **Review independence is derived server-side** from the owner-supplied planning registry: the reviewer must exist, be available, and have the `reviewer` role (or `review` capability). Caller-supplied `independent`/`available` fields on `reviewer` are ignored; unknown reviewer ⇒ held `reviewer_unavailable`, non-reviewer role ⇒ held `independence_unavailable`. Same id as `change.author` ⇒ 403 `review/self-review-blocked`. This keeps the pure module's "independence is metadata-driven" contract from becoming a caller assertion.
- **Assignment/handoff are planning/ownership records only.** No route creates a prompt, schedule, execution, provider call, spend or delegation. The tests assert `prompt_runs` is unchanged across assign/activate/schedule/ownership/handoff.
- **Agent-registry fields are planning metadata**: tools/cost/delegation are used only to filter assignment eligibility and never grant runtime permissions.
- `getPlan` / list results never include other tenants' workspace configs (workspace lookups are filtered by tenant). Persisted state is instance-owner-only.

### 5.2 Error mapping

- `V7RoutingTeamError` carries `.code` + `.status`.
- `ProviderRoutingError` → 400 with its code (e.g. `provider_routing/invalid_request`, `provider_routing/missing_explicit_model`).
- `AutoTeamError` → 404 for `*/not-found`; 409 for `plan/not-draft`; 403 for `plan/permission-escalation`, `plan/activation-requires-owner`, `review/self-review-blocked`, `review/self-approval-forbidden`, `review/not-assigned-reviewer`, `ownership/not-owner`, `ownership/stale-token`; everything else 400. Response shape `{ error, code }`.
- 503 only for unreadable/tampered state.

---

## 6. Tests / verification

`apps/local-runtime/test/v7-routing-team-wiring.test.js` — 5 tests, temp SQLite through **67 migrations**, temp dataDir, injected clock, loopback IdP for auth:

1. **B2 routing lifecycle**: boot state/digest/revision; revision-required/stale 409; invalid inventory 400; remote entitlement omitted ⇒ unknown; local ⇒ entitled; partial status merge; policy validation; decide body whitelist; auto decision with reasons/rejected/blockers/options; decision leaves stored state byte-identical; strict select + strict missing-model blocked + strict blocked candidate ⇒ wait/no substitution/owner-only `switch_to_auto`; recorded quota exhaustion (`attempts` 1) ⇒ auto picks another, strict waits; local-only selected local, then local failure ⇒ wait never remote; localOnly flag; runtime import attempts/spend; outcome success clears failures; spend cap blocks even zero-cost after overrun; checkpoint validate/reconcile + secret stripping; handoff plan unreconciled blocked, reconciled allowed; restart persistence; tampered digest ⇒ 503.
2. **B3 Auto Team lifecycle**: 67 migrations; workspace template create/get/patch/conflict/unknown workflow; agent registry validation; plan dependency cycle refused; plan create (draft rev 1, ownership epoch 0); validate graph; stale plan revision; agent-attributed envelope edit 403 `plan/permission-escalation`; task tool/cost/delegation escalation refused; unknown patch field refused; owner edits bump plan revision; unowned activation refused; capability assignment (DeepSeek preference); owner activation; post-activation edit/assign 409; schedule waves `[['t1'],['t2','t3']]`, `shared_write` deferred `t3`; stale schedule planRevision; grant scope validation; grant epoch/token; authority check; handoff wrong changed file refused; handoff redacts secrets, omits `credentials`, advances epoch/invalidates old token, old worker check false, new true, previous owner handoff 403; second handoff; validate stored handoff ok; explicit transfer (non-owner 403, epoch 4) and revoke (epoch 5, grants empty, token false); `prompt_runs` unchanged; restart persistence (ownership epoch 5); team state tamper ⇒ 503.
3. **Review wiring**: self-review 403; unknown reviewer held (`reviewer_unavailable`) despite caller `independent:true`; non-reviewer role held (`independence_unavailable`); unavailable reviewer held; registered independent reviewer `in_review`; finding requires known criterion + reproduction; non-assigned reviewer 403; approval blocked by open finding; `request_changes` consumes cycle; resolve with evidence; resubmit rejects non-increasing revision and open findings; second finding hits `repair_cycle_limit` ⇒ `held`; approve held fails; stale state revision 409; reviews listed per plan/global and included in plan detail; restart persistence.
4. **Scope fail-closed**: foreign-tenant workspace 404 on create/get/list filter (no state bump, not listed); own-other-workspace filter cannot read a plan; unknown workspace/plan/review 404; ownership/review on unknown plan 404; foreign workspace plan create 404; in-use workspace delete 409; unused delete works.
5. **Auth via loopback IdP**: signed-out 401 `/auth/not-signed-in` on GET families and representative POSTs; owner GET 200 and owner create plan/workspace/decide; second signed-in account 403 `/authz/route-not-wired` on every GET family and forged POST/PUT/PATCH paths with ownerId; forged calls persist nothing (revision unchanged, no inventory/workspace/plan created).

Commands run (worktree, Node v24.15.0):

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-routing-team-wiring.test.js` | **5 tests, 5 pass, 0 fail** |
| `npm test --workspace @shall/local-runtime` | **1188 tests, 1150 pass, 0 fail, 38 skipped** (opt-in live E2E skipped) |
| `npm test --workspaces --if-present` (repo root) | **exit 0 — 26 workspace suites, 2388 tests, 2348 pass, 0 fail, 40 skipped** |
| `node scripts/secret-scan.mjs` | **passed — 0 findings** |

> **Node modules worktree note:** this worktree has no committed `node_modules`; a temporary untracked `node_modules` (ignored by git) with `@shall/*` links to THIS worktree's packages plus external deps was used to run tests. It was never committed.

---

## 7. Limits / honest boundaries

1. **No dispatch.** Nothing calls providers, tools, workers, agents, schedulers, budgets or payments. Route decisions are advisory records; Auto Team plans/assignments/ownership/handoffs are planning records. A future executor must still authorize actual work through the existing policy/permission/spend gates.
2. **No discovery/probing.** Inventory, status flags, entitlement, metrics, failures, attempts and spend are owner-supplied observations. The wiring does not run provider checks, credential validation or pricing; garbage-in observations are treated as supplied. Entitlement is never inferred (the pure module's local-default remains).
3. **Ownership is still cooperative.** `ownership/check` is advisory against the latest stored state; actual writers must call it on every write and must not trust a cached snapshot. There is no lease token enforcement in a worker process here.
4. **Review independence is registry metadata.** It is derived from the owner-supplied planning registry (id + reviewer role/capability + availability); there is no cryptographic identity/provider-boundary verification. `change.author` is supplied metadata; self-review is blocked by id equality only.
5. **No plan diff hash.** Review `changeRevision` binding remains cooperative (resubmit bumps it); approvals are not cryptographically tied to diff content.
6. **Single-process only.** Revisions are optimistic concurrency for one SQLite connection; no cross-process lock. SQLite write failures leave the previous in-memory state.
7. **State growth.** Handoff/review history arrays grow without bound (pure module defines no retention cap). Routing history is not stored at all (decisions are read-only, not audited in state).
8. **Secrets.** Handoff redaction is the pure module's key/value-pattern sanitizer (`[REDACTED]`), not DLP; review findings/evidence and inventory messages are not secret-scanned. Owner-supplied `message` fields could contain secrets; callers should not put secrets in observations.
9. **Workspace deletion** is refused while any plan references the workspace; there is no plan delete endpoint in this slice (drafts/active plans persist).
10. **Agent registry** is a planning snapshot owned by the owner, not the live workforce database; capabilities are declared, not measured. DeepSeek preference is string-based (provider name contains "deepseek").
11. **No UI.** No `v3-client` / `v3-style` change; no React settings panel or timeline UI was added.
12. **No migration.** Only the two additive `workforce_settings` rows.

---

## 8. Suggested Lead follow-up

- Add a Settings UI for inventory/observe state, routing preference and Auto Team plan approval if desired (out of scope here).
- Consider a plan delete/archive endpoint and retention cap for handoffs/reviews if the state grows.
- If execution is wired later, enforce ownership checks in the executor and record measured outcomes through `POST /routing/outcomes` only.
