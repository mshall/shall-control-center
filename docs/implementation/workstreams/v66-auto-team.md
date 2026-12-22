# V6.6 / V7 B3 — Auto Team: templates, planning, assignment, handoff and independent review

**Status:** BUILT · FIXTURE_TESTED — pure deterministic module + fake-time-free unit tests; **no app.js, `index.js`, migration, scheduler or UI change** (Lead follow-up wiring is required).
**Branch:** `swarm/v66-auto-team` · **Base:** `4e47830` · **As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0
**Timeline:** tree-5b69afa374319480 · task `b3-auto-team`

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `packages/shall-product/src/autoTeam.js` | NEW — deterministic Auto Team core (templates, plan, dependency graph, assignment, schedule, ownership/handoff, review) |
| `packages/shall-product/test/autoTeam.test.js` | NEW — 19 `node:test` tests covering all B3 scenarios below |
| `docs/implementation/workstreams/v66-auto-team.md` | This handoff |

> **Note:** `packages/shall-product/src/index.js` was not modified (read-only scope for this slice). Until the Lead adds the re-export, import the module directly:
> `import { buildTeamPlan, ... } from '@shall/shall-product/src/autoTeam.js'`.

---

## 2. What is implemented (B3)

- **Roles (canonical slugs):** `planner`, `implementer`, `researcher`, `qa` (label "QA"), `reviewer`, `challenger` (label "Challenger"), `integrator`. Each role implies one capability tag (`planning`, `implementation`, `research`, `testing`, `review`, `challenge`, `integration`) and a definition in `ROLE_DEFINITIONS`.
- **Manual + automatic templates per workspace:** `createWorkspaceTeamConfig({ workspaceId, manual, automatic, workflows })` returns two templates (each with its own allowed role list) and optional workflow refs. Workspaces are independent; `updateWorkspaceTeamConfig` returns a new config (workspaceId immutable). Manual templates require every task's role explicitly; automatic templates infer a missing role from `kind` (e.g. `research` → researcher, `test` → qa) and otherwise default to implementer. Tasks outside the template's role list are rejected.
- **Optional workflow refs:** `autonomous_cto`, `ai_council`, `night_shift` may be attached as opaque `{ id, ref, enabled }` references per workspace or per plan. Unknown/duplicate refs are rejected. The module never runs a workflow.
- **Task shape (validated):** `id`, `title`, `role`, `deliverable`, `allowedFiles`, `writeFiles` (subset of allowedFiles; defaults to allowedFiles), `allowedTools`, `estimatedCost` (finite ≥ 0), `deadline`, `test`, `owner` (null until assignment), `stopCondition`, `dependsOn`, `requiredCapabilities`, `consequential`, `delegationDepth`. A write tool requires a non-empty write scope; tools/cost/delegation must stay inside the approved envelope.
- **Dependency graph:** `validateDependencyGraph(tasks)` returns deterministic errors (`unknown-dependency`, `self-dependency`, `duplicate-id`, `cycle` with the cycle path), topological `levels` and `order`, plus informational `writeConflicts`; `topologicalLevels(tasks)` throws on an invalid graph.
- **Plan lifecycle:** `buildTeamPlan` → draft; `editPlan`/`updatePlanTask` before activation (revision bumps, new object, original untouched); `assignPlan` by capability; `activatePlan` (owner only, requires every task owned, freezes the plan). `validatePlan` is a non-throwing validator.
- **Assignment:** required capabilities are the task's role capability + `requiredCapabilities`. Eligibility also checks agent availability, optional `roles` list, declared `tools` cover, `costLimit`, and `maxDelegationDepth`. For `implementer` tasks an eligible DeepSeek-provider agent is preferred over all others; otherwise more capabilities win, then the agent id. Unassignable tasks stay `owner: null` and are reported in `unassigned` (activation then refuses). Assignment never changes a task's allowedTools/cost/depth.
- **Schedule (deterministic waves):** dependencies must be in an EARLIER wave. Within a wave: global `maxParallel`, `maxParallelPerRole` (number or role map), `maxParallelPerOwner` (number or owner map), and **exclusive write-path claims** (overlapping writeFiles — exact path or directory prefix, `./` normalised — are serialised; deferred entries record `shared_write`, blockers and paths). `complexity: 'simple'` forces an effective `maxParallel` of 1, so simple work avoids needless parallel calls. `deferred` names the cap reason (`max_parallel` / `role_cap` / `owner_cap` / `shared_write`).
- **Ownership + handoff:** ownership state has a monotonically increasing `epoch` and per-resource deterministic `token`. `issueHandoff` transfers write authority for the task's writeFiles from `from` to `to` in the same deterministic call: epoch advances, new token issued, `invalidated` lists the old owner/epoch/token, and the returned `ownership` state (the only authoritative one) no longer recognises the old token. `handoff` validates and carries goal + revision, base commit, changed files (inside the task's allowedFiles), accepted decisions, non-empty evidence, outstanding questions, resource ownership, exact next step, and `from`/`to`.
- **Handoff hygiene:** only allowlisted fields are copied; unknown input keys are dropped and listed by name in `omittedFields`; every copied text/object is passed through `redactSecrets` (secret-looking keys and token/password/private-key/Bearer/AWS/GitHub/Slack patterns replaced with `[REDACTED]`, paths listed in `redactedFields`). `validateHandoff` rejects any surviving secret (`handoff/secret-detected`), tampered ownership tokens and mismatched goal/revision.
- **Independent review:** `openReview` rejects self-review (`review/self-review-blocked`), holds consequential/privileged work when independence is unavailable (`held`, `holdReason: independence_unavailable` or `reviewer_unavailable`), and normalises acceptance criteria. `addFinding` requires a known acceptance criterion plus a reproducible reproduction (`steps`, `expected`, `actual`). Approval is blocked while any finding is open; only the assigned reviewer may decide; `decideReview` re-checks self-approval (`review/self-approval-forbidden`). `resolveFinding` needs evidence, `resubmitReview` bumps the change revision, and `request_changes` consumes a repair cycle; at the budget the review becomes `held` with `holdReason: repair_cycle_limit` instead of looping.

---

## 3. Public API (`packages/shall-product/src/autoTeam.js`)

```js
import {
  // roles / templates / workflows
  AUTO_TEAM_ROLES, ROLE_LABELS, ROLE_CAPABILITIES, ROLE_DEFINITIONS, TASK_KIND_ROLE,
  TEMPLATE_MODES, WORKFLOW_KINDS, COMPLEXITIES, WRITE_TOOLS, DEFAULT_TEAM_ENVELOPE,
  DEFAULT_MAX_REPAIR_CYCLES, AutoTeamError,
  createWorkspaceTeamConfig, updateWorkspaceTeamConfig, validateWorkspaceTeamConfig,
  // graph / plan
  validateDependencyGraph, topologicalLevels,
  buildTeamPlan, validatePlan, editPlan, updatePlanTask, assignPlan, activatePlan, schedulePlan,
  // secrets
  redactSecrets, findSecretPaths,
  // ownership / handoff
  HANDOFF_REQUIRED_FIELDS, HANDOFF_EXCLUDED_FIELDS,
  createOwnershipState, grantOwnership, revokeOwnership, transferOwnership,
  hasWriteAuthority, assertWriteAuthority, ownershipToken,
  issueHandoff, validateHandoff, assertValidHandoff,
  // review
  REVIEW_STATUSES, requiresIndependentReview,
  openReview, addFinding, resolveFinding, resubmitReview, decideReview,
  // misc
  normalizeClaimPath, summarizeErrors,
} from './autoTeam.js';
```

### 3.1 Typical deterministic flow

```js
const config = createWorkspaceTeamConfig({
  workspaceId: 'ws-1',
  workflows: [{ id: 'night_shift', ref: 'workflows/night-shift-v1', enabled: false }],
});
const draft = buildTeamPlan({
  planId: 'plan-1', workspaceId: 'ws-1', goal: 'Ship B3', template: 'automatic',
  workspaceConfig: config, at: '2026-12-22T10:00:00.000Z',
  envelope: { maxParallel: 3, maxEstimatedCost: 20, allowedTools: ['read', 'search', 'edit', 'test'], maxDelegationDepth: 1 },
  tasks: [{ id: 't1', kind: 'implementation', deliverable: 'Implement module',
    allowedFiles: ['src/x.js'], allowedTools: ['read', 'edit', 'test'], estimatedCost: 2,
    deadline: '2026-12-31', test: 'npm test', stopCondition: 'tests pass' }],
});
const edited = updatePlanTask(draft, 't1', { deliverable: 'Implement module + tests' },
  { actor: { id: 'planner-1', kind: 'agent' }, at: '…' });
const { plan: assigned } = assignPlan(edited, { agents: [
  { id: 'ds', provider: 'deepseek', capabilities: ['implementation'] },
] });
const active = activatePlan(assigned, { actor: { id: 'owner', kind: 'owner' }, at: '…' });
const waves = schedulePlan(active);
const own0 = createOwnershipState({ planId: active.id });
const owned = grantOwnership(own0, { owner: 'ds', resources: ['src/x.js'] }).state;
const { handoff, ownership } = issueHandoff({ plan: active, taskId: 't1', from: 'ds', to: 'other',
  ownership: owned, baseCommit: '4e47830…', changedFiles: ['src/x.js'], acceptedDecisions: [],
  evidence: [{ kind: 'test', result: 'pass' }], outstandingQuestions: [], nextStep: 'Finish the remaining branch in src/x.js' });
```

### 3.2 Plan / task / envelope shapes

- `plan`: `{ schema:'shall.autoteam.plan.v1', id, workspaceId, goal, revision, status:'draft'|'active', template:{ id, mode, roles }, workflows, complexity, envelope, tasks, createdAt, updatedAt, createdBy, history, updatedBy?, activation? }`.
- `envelope` (PLANNING ceiling only): `{ maxParallel, maxParallelPerRole, maxParallelPerOwner, maxEstimatedCost, allowedTools, maxDelegationDepth, maxRepairCycles }`.
  - Default (when omitted): `maxParallel: 2`, `maxEstimatedCost: 0`, `allowedTools: ['read','search']`, `maxDelegationDepth: 0`, `maxRepairCycles: 2` — read-only, zero-spend, no-delegation. **Write tasks therefore need an explicit owner-approved envelope** (`plan/tool-not-allowed` otherwise).
- `task`: see §2. `owner` is the assigned agent id (null before `assignPlan`); `assignment` carries `{ agentId, provider, role, requiredCapabilities, matchedCapabilities, reason }`.
- `editPlan(plan, patch, { actor, at })` patch keys: `goal`, `complexity`, `tasks`, `workflows`, `envelope`. Actors: `{ id, kind: 'owner' | 'agent' }` (a bare `'owner'` string means owner). Any non-owner may edit `goal`/`complexity`/`tasks`; **only the owner** may change `envelope` or `workflows` (agents get `plan/permission-escalation`). All edits are re-validated against the envelope (cost, tools, delegation, caps), so an agent cannot enlarge its permissions/spend/delegation. `updatePlanTask(plan, taskId, partialTask, meta)` is a convenience wrapper.
- `activatePlan` requires all tasks owned and `actor.kind === 'owner'`; bumps revision, records `activation`; afterwards `editPlan`/`assignPlan` throw `plan/not-draft`.
- `validatePlan(plan, { requireOwners })` → `{ ok, errors, graph }`; every code is `plan/...` or `dependency/...`. `AutoTeamError.code` holds the first error code and `.details.errors` the full list.
- `schedulePlan(plan, { tasks? })` → `{ schema:'shall.autoteam.schedule.v1', planId, planRevision, complexity, maxParallel, configuredMaxParallel, simple, waves:[{ index, tasks:[id], claims:[{ taskId, paths }] }], order, deferred:[{ taskId, wave, reason, blockedBy, paths }] }`.
  - `allowedFiles`/`writeFiles` are plain POSIX-ish paths or directory prefixes; **globs are not expanded** (a `**` is treated literally). Matching is case-sensitive after `./` and `\` normalisation.
  - `simple` plans keep `maxParallel: 1` even if the envelope allows more.

### 3.3 Ownership / handoff shapes

- `ownership`: `{ schema:'shall.autoteam.ownership.v1', planId, epoch, grants: { [path]: { resource, owner, epoch, token } }, history }`.
- `grantOwnership(state, { owner, resources, at })` → `{ state, grants, displaced }`; `transferOwnership(state, { from, to, resources, at })` → `{ state, grants, invalidated }` (throws `ownership/not-owner` unless `from` owns every resource; `ownership/same-owner` for `from === to`); `revokeOwnership(state, { resources?, at })` → `{ state, revoked }`.
- `assertWriteAuthority(latestState, { owner, resource, token, epoch? })` throws `ownership/stale-token`; `hasWriteAuthority(...)` is the boolean form. `ownershipToken(planId, resource, epoch, owner)` is deterministic (`ot_` + sha256 prefix).
- `issueHandoff({ plan, taskId, from, to, ownership, baseCommit, changedFiles, acceptedDecisions, evidence, outstandingQuestions, nextStep, resources?, goal?, goalRevision?, handoffId?, at? })` → `{ handoff, ownership }`.
  - `goal` must equal the plan goal (or be omitted); `goalRevision` must equal `plan.revision` (or be omitted); both are always present in the result. `goalDigest` lets a redacted goal still validate against the plan.
  - `evidence` must be non-empty; `changedFiles` must be inside the task's `allowedFiles`; default `resources` = the task's `writeFiles`.
  - `handoff`: `{ schema:'shall.autoteam.handoff.v1', id, planId, taskId, workspaceId, from, to, goal, goalRevision, goalDigest, baseCommit, changedFiles, acceptedDecisions, evidence, outstandingQuestions, nextStep, resourceOwnership:[{ resource, owner, epoch, token }], ownershipEpoch, invalidated:[{ resource, owner, epoch, token }], redactedFields, omittedFields, createdAt }`.
  - Unknown input keys are never copied; their **names** appear in `omittedFields`. `HANDOFF_EXCLUDED_FIELDS` lists the expected ones (`credentials`, `secrets`, `rawTranscript`, `messages`, `environment`, `permissions`, `allowedTools`, `envelope`, …).
  - `validateHandoff(handoff, { plan? })` → `{ ok, errors }`; `assertValidHandoff` throws. With `{ plan }` it checks goal/revision/digest, planId, task scope and ownership-token consistency. Always: required fields, non-empty evidence, ownership epoch equal to `ownershipEpoch`, deterministic token match, and no unredacted secrets (`handoff/secret-detected`).
- `redactSecrets(value)` → `{ value, redactedFields }` (pure, idempotent); `findSecretPaths(value)` → paths only.

### 3.4 Review shapes

- `openReview({ change, reviewer, at?, reviewId?, maxRepairCycles? })` → review.
  - `change`: `{ id, revision?, title?, author, consequential? (default true), privileged? (default false), acceptanceCriteria: [{ id, statement? } | string], maxRepairCycles? }`.
  - `reviewer`: id string, `{ id, independent?, available?, provider? }`, or `null`. Being the author is always rejected (`review/self-review-blocked`). `consequential !== false` or `privileged === true` requires independence; reviewer `null`/`independent:false` ⇒ `status:'held', holdReason:'independence_unavailable'`; unavailable ⇒ `held`, `reviewer_unavailable`. No throw for unavailable independence — it is reported and held.
  - `review`: `{ schema:'shall.autoteam.review.v1', id, changeId, changeRevision, changeTitle, author, reviewer, reviewerMeta, consequential, privileged, independenceRequired, status, holdReason, acceptanceCriteria, findings:[{ id, criterionId, criterionStatement, summary, reproduction, severity, status:'open'|'resolved', recordedAt, resolution }], nextFindingSeq, repairCycles, maxRepairCycles, decisions, events, approvedBy, approvedAt, createdAt, updatedAt }`.
- `addFinding(review, { criterionId, summary, reproduction:{ steps, expected, actual, command? }, severity? }, { at? })` — only `in_review`; criterion must exist; reproduction is mandatory (`review/reproduction-required`); severity `blocker|major|minor` (default `major`).
- `resolveFinding(review, findingId, { evidence, at? })` — evidence required; allowed in `in_review` or `changes_requested`.
- `resubmitReview(review, { at?, changeRevision? })` — from `changes_requested` only, all findings must be resolved, `changeRevision` must increase (default +1), status → `in_review`.
- `decideReview(review, { decision:'approve'|'request_changes', reviewer, rationale?, at? })` — only the assigned reviewer; approval blocked by any open finding (`review/open-findings`); approve from a held review throws (`review/held` / `review/independence-unavailable`); `request_changes` needs ≥1 open finding and consumes a repair cycle; when `repairCycles >= maxRepairCycles` it sets `status:'held', holdReason:'repair_cycle_limit'` instead of allowing another cycle. A forged review whose reviewer is the author is rejected (`review/self-approval-forbidden`).

---

## 4. Immutability / determinism invariants

- No `Date.now()`, no `Math.random()`, no `randomUUID`, no DB, fs, network or environment access. `at` is copied from the caller (may be `null`). Every id is caller-supplied or a sha256 prefix of the inputs.
- Every exported transition returns a new JSON-serialisable object; inputs are not mutated (tests snapshot the draft and repeat calls for deep equality).
- Ownership tokens are derived from plan + resource + epoch + owner; old tokens cannot equal new ones at a higher epoch.
- Nested `Object.freeze` arrays/constants (`AUTO_TEAM_ROLES`, `DEFAULT_TEAM_ENVELOPE`, `WRITE_TOOLS`, …) are exported frozen.

---

## 5. Tests

Command: `node --test packages/shall-product/test/autoTeam.test.js` — **19 tests, 19 pass, 0 fail** (Node v24.15.0).
Full suite: see §6.

Coverage map (all required scenarios):

| Area | Tests |
|---|---|
| Role templates + workspace isolation + workflow refs | `workspace templates…`, `manual vs automatic templates…` |
| Task fields + envelope safety | `every task carries…`, `default envelope is read-only…` |
| Planner edit before activation, no self-escalation | `planner can edit a draft…`, `no agent can raise its own permissions…` |
| Dependency conflicts / cycles / topological levels | `dependency graph: topological levels…` |
| Shared-write serialisation + exclusive claims | `independent tasks run in parallel…` |
| Caps (global / role / owner), dependencies not early | `parallelism caps…` |
| Simple plans avoid parallel calls | `simple plans avoid unnecessary parallel calls…` |
| Capability assignment + DeepSeek preference | `assignment is capability-based…`, `assignment refuses agents…` |
| Ownership epoch/token invalidation | `ownership epoch/token…` |
| Handoff validation, goal/revision, fields | `handoff object validates…` |
| Secret stripping/exclusion, omitted fields | `handoff excludes secrets…` |
| Self-review blocked, self-approval rejected, independence unavailable holds | `review: self-review is blocked…` |
| Reproducible findings against criteria | `review: reproducible findings…` |
| Repair-cycle cap → hold | `review: repair cycles are bounded…` |
| Determinism / purity | `pure deterministic core…` |

---

## 6. Verification evidence (BUILT · FIXTURE_TESTED)

| Command | Result |
|---|---|
| `node --test packages/shall-product/test/autoTeam.test.js` | 19 tests, 19 pass, 0 fail |
| `npm test --workspace @shall/shall-product` | 454 tests, 454 pass, 0 fail (435 baseline + 19 new) |
| `npm test --workspaces --if-present` | exit 0 — 26 workspace suites, 2056 tests, 2024 pass, 32 skipped, 0 fail |
| `node scripts/secret-scan.mjs` | passed, 0 findings |
| `git show --stat HEAD` | only the three NEW files in §1 |

> **Verification environment note:** this worktree has no `node_modules` of its own, so Node's upward resolution originally loaded `@shall/shall-store` from the parent checkout. During this slice the parent checkout gained the parallel `0067_v66_schedules` migration, which made 5 pre-existing "latest migration" assertions fail (not related to Auto Team). I verified with a temporary `node_modules` in the worktree whose `@shall/*` links point at THIS worktree's packages (other packages linked from the parent); temp links were removed and never committed. Lead should integrate this branch together with the schedules migration so the shared base's latest-migration assertion matches.

---

## 7. Limits / Lead follow-up (not done in this slice)

1. **No wiring.** `apps/.../app.js`, `packages/shall-product/src/index.js`, DB/migrations, HTTP routes, and UI were intentionally not touched. Lead must add the re-export + routes + persistence. There is no REST API here; everything is a pure function on plain objects.
2. **Envelope is a planning ceiling, not execution authority.** Nothing here spends money, grants tools, or dispatches an agent/provider. The existing permission/spend gates still have to authorize actual execution; `maxEstimatedCost` only rejects plans/tasks inside this module.
3. **Ownership authority lives with the coordinator.** Because the module is pure, `hasWriteAuthority` only works against the state you pass it. The coordinator MUST keep the latest state and pass it to `assertWriteAuthority` on every write; a worker holding an old snapshot could still verify locally against that stale snapshot. The test asserts the old token fails against the *latest* state. Wiring must never trust a worker's cached state.
4. **Independence is metadata-driven.** `openReview` trusts `reviewer.independent/available` and separate agent ids supplied by the caller; it cannot verify a provider-level independence boundary. Wiring must derive those facts from the workforce registry (reviewer role) and a distinct reviewer identity, not from the implementer's request.
5. **Review revision binding is cooperative.** `review.changeRevision` is bumped by `resubmitReview`; a caller must open/resubmit reviews for the actual new change revision and not reuse an approval for changed content. The module does not hash a diff.
6. **Secrets detection is best-effort regex + key redaction**, not a replacement for the repo secret scan or a real DLP. `[REDACTED]` placeholders are not re-flagged. `HANDOFF_EXCLUDED_FIELDS` documents expected omissions; only allowlisted handoff keys are copied.
7. **Path claims are literal paths/directory prefixes**, not glob engines; normalisation is `./`, `\\`, trailing `/` and `posix.normalize`. Case-sensitive. A task that writes outside its allowedFiles fails validation; a task whose allowedFiles has a glob `**` is treated literally.
8. **Deadlines are validated as non-empty strings/finite timestamps but are not compared to a clock** (no clock access); a scheduler/wiring layer must enforce lateness.
9. **No cost estimator / no benchmark model.** `estimatedCost` is caller-supplied; `assignPlan` ranks only by provider preference + capability count + id. "Demonstrated capabilities" can be fed in as capability names or richer agents by the caller; measured success history is not read here.
10. **Simple plans are serial by design** (`complexity:'simple'` ⇒ effective maxParallel 1). A caller that wants parallelism must classify the work standard/complex; there is no automatic classifier.
11. **Workflow refs are opaque.** Autonomous CTO / AI Council / Night Shift are validated and carried; none of their behaviour is implemented or invoked.
12. **Test coverage is fixture-level only** — no app route/UI/DB integration test exists yet; add once wired.
