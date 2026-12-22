# V7.1 P0-01 — lifecycle coordinator first vertical slice (existing scheduler, no second queue)

**Status:** **BUILT · WIRED · FIXTURE_TESTED — PARTIAL (P0-01 first vertical slice, not full P0-01 and not delivery)**.
**Branch:** `swarm/v7-p001-lifecycle` · **Base:** `112a581` · **Task:** `v71-p0-01` · **Timeline tree:** `tree-5b69afa374319480`
**Worktree:** `.worktrees/worker-265-lifecycle` (work only there; no merge/rebase/push).
**Directive read:** `Shall_V7.1_to_V8.0_Consolidated_DeepSeek_Prompt.md` P0-01, P0-03, P0-08, P0-09, P0-11 and new `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md`.

> **Evidence label:** FIXTURE_TESTED only. The executing/reviewing worker in the tests is a
> deterministic local fixture (real temp files, real SHA-256, real `node test.mjs` child process)
> — **not** a real provider, not an LLM reviewer, not two authenticated external agents, and not
> the installed/packaged app. No claim of provider diversity, real qualification, or delivery.

## 1. Scope files (only these changed)

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | **modified** — import + runtime instantiation; scheduler worker claim/outcome hooks for lifecycle-linked prompts only; prompt-route metadata merge when `commandId` is present; owner-only `/api/v1/v7/lifecycle/*` routes; returns `v7Lifecycle`. No new scheduler/queue. |
| `apps/local-runtime/src/lifecycleRuntime.js` | **NEW** — durable coordinator + state machine + evidence verifier over existing `workforce_settings` KV rows (no migration). |
| `apps/local-runtime/test/v7-p001-lifecycle.test.js` | **NEW** — 3 tests: owner-auth full bounded correction flow + restart/idempotency/stale guards; declared-only evidence/self-review/scope/account/lease; stop/revoke/stopping/resume. Temp SQLite through all 67 migrations, temp dataDir, loopback IdP owner at auth test, real `DurablePromptScheduler` + deterministic local fixture worker. |
| `docs/implementation/workstreams/v7-p001-lifecycle.md` | **NEW** — this handoff. |

**No migration, no table, no second scheduler/queue, no UI/client change, no package index change,
no merge/branch/worktree creation, no integration merge, no provider call/spend.**

Durable state: one additive row per run in the existing `workforce_settings` KV table with key
`v7.lifecycle.run.<runId>` (schema `shall.v7Lifecycle.run.v1`, version 1). It stores the goal
revision snapshot + digest, plan revision + digest, tasks/acceptance criteria, authorization,
attempt/lease/claim/outcome, event sequence, receipts, evidence, findings, PR draft metadata.
`prompt_runs` rows are **read/written only through the existing owner prompt route + scheduler**;
the coordinator reads a few prompt columns for liveness/ack truth. No new DB table.

## 2. What the slice actually does

```
Ask/Plan (owner, side-effect free)
  POST /runs  goal snapshot + goal.revision + tasks[] + acceptance criteria + review{role,identity}
  POST /runs/:id/plan  editable plan (optimistic expectedRevision; planRevision++, planDigest)
        │
        ▼  explicit owner-authenticated Run: POST /runs/:id/run {expectedRevision, confirm:true}
persist authorization(grantId,authorizedBy,planRevision,planDigest,goalDigest)
persist task intent + attempt=1 + lease{owner,attempt,acquiredAt,expiresAt} + event seq  (BEFORE side effect)
        │
        ▼  call the SAME in-process owner POST /api/v1/prompts route
one real prompt_runs row (mode execute, role=task.role, stable commandId, metadata.lifecycle link)
        │
        ▼  existing DurablePromptScheduler claims the prompt (no second scheduler/queue)
goalAwarePromptWorker -> lifecycle.admitPromptClaim(): re-check authorization/attempt/lease/deadline/
owner account+tenant+workspace, record attempt_claimed {workerOwner, schedulerAttempt}
        │
        ▼  actual worker result returned to the scheduler
goalAwarePromptWorker -> lifecycle.recordPromptOutcome(): validate claim owner+attempt+schedulerAttempt,
record receipt {promptId, attempt, workerOwner, outputDigest, evidence digest}; record actual
tests[]/artifacts[] evidence; independently evaluate every acceptance criterion
        │
        ▼  owner advance (idempotent commandId; no-op while a prompt is live, never duplicates)
review prompt (mode review, role/identity=review.role/identity, fresh conversation, no parent/
attachments; whitelisted prompt text: goal + criteria only; NO task.instructions / implementer
output / prior findings / secret notes)
        │
        ├─ reviewer verdict pass + reviewer's OWN evidence satisfies EVERY criterion + reviewer
        │  identity/role distinct from every implementer + owner account/workspace valid
        │       -> ready_for_integration + prDraft {status:'draft_metadata_only', integration:'not_performed'}
        │
        └─ defect: retain findings; fail → correction (bounded, default max 1; correctionsUsed++)
              correction prompt = same task attempt 2 -> owner advance -> re-review attempt 2
              (pass -> ready; defect again with corrections exhausted -> blocked)
```

Status values distinguish the semantics: `ask`, `plan`, `authorized`, `executing`, `review`,
`correction`, `re_review`, `stopping`, `cancelled`, `blocked`, `ready_for_integration`.
`semantics` on the authorization can be `execute` (default) or `autonomous`; prompt mode for
implementation is `execute`/`autonomous` and for review is `review`.

### Independent evidence / truthful progress (P0-08 slice)

- Acceptance criteria are declared **before** Run on each task:
  - `{type:'test', name, command?, expectExitCode}` → satisfied only by a test entry with the exact
    name and matching real `exitCode` from the worker result's `lifecycleResult.evidence.tests[]`.
  - `{type:'artifact_sha256', name, sha256}` → satisfied only by an artifact entry with the exact
    name and matching lowercase SHA-256 from `lifecycleResult.evidence.artifacts[]`.
- `output` text or `lifecycleResult.declared` flags are never evidence. A reviewer `pass` verdict
  without matching reviewer evidence becomes a derived `acceptance-evidence-not-verified` finding
  (test: declared-only → blocked, never ready). A favorable total cannot hide a failed criterion.
- Implementation and reviewer evidence are recorded separately (`source: implementation|correction|review`),
  with expected/observed values and per-criterion satisfied/reason in `run.evidence[]` and receipts.
  The reviewer's evidence is its own observations; the fixture computes them in a fresh temp review
  directory with its own process/hash/test exit.
- Editing the plan invalidates all prior evidence (`stale:true`, `staleReason:'plan-edited'`), clears
  authorization/prDraft/reviewState, resets task attempts/prompt ids and bumps planRevision. Late
  prompts from the old plan revision then fail `lifecycle/stale-attempt` at admission.
- `finding` is retained through correction; only a later independent pass (with all criteria
  satisfied by reviewer evidence) marks it `resolved`.

### Owner authorization / policy boundary (P0-03 slice)

- All `/api/v1/v7/lifecycle/*` routes sit on the existing central auth gate: with auth configured
  signed-out → 401 `auth/not-signed-in`; a signed-in non-owner → 403 `authz/route-not-wired`
  (tested via loopback IdP + a second account). Legacy auth-unconfigured mode keeps the existing
  bootstrap-owner behaviour (same as the rest of the app).
- Run is explicit: `confirm:true` required; authorization records server-derived `authorizedBy`
  (`authContext.principal.userId ?? bootstrap.owner.id`), plan/goal digests and revision.
- Re-derived from DB rows (never request fields) at Run / advance / claim:
  owner user exists + `status==='active'`, project still exists in the same owner tenant and the
  recorded workspace. Foreign-tenant project create → 403; project moved to another workspace
  before claim → admission `claim_rejected` + blocked, fixture worker never invoked; owner account
  suspended before advance → 403 `lifecycle/owner-account-inactive` (tested).
- Self-review refused: reviewer role and identity must be distinct from every task role/identity
  at plan create/edit (400 `lifecycle/self-review-refused`); a review outcome that echoes an
  implementing identity is blocked `lifecycle/self-review-refused`, never ready.
- This is **not** the unified P0-03 policy engine for all 14 dimensions (device, tool, cost, time,
  approval, plugin etc.). No existing admission decisions were replaced.

### Stop / revoke / recovery (P0-09 slice)

- `POST /runs/:id/stop` persists a stop barrier (`stop.requestedAt/by/reason`) **before** calling
  `scheduler.cancel()` for each linked non-terminal prompt. `scheduler.cancel` aborts cooperative
  in-flight prompts and cancels queued ones.
- If a prompt is still running at stop request, run status is **`stopping`** (never `cancelled`)
  until the worker outcome is recorded; then `cancelled`. `stop.acks[promptId]` records the
  observed status/`cancelling`/resolved. Tests cover queued stop (worker never called), in-flight
  stop (`stopping` until release → `cancelled`), repeated stop idempotency.
- `POST /runs/:id/revoke` (alias `/authorization/revoke`) records `authorization.revokedAt` and uses
  the same barrier/cancel path; queued prompt is cancelled and never reaches the worker; advance
  returns 409 `lifecycle/stopped`.
- After stop/revoke, Run/advance/edit return 409 `lifecycle/stopped`.
  `POST /runs/:id/resume` has a non-mutating `{preview:true}` response; `confirm:true` is required
  to reset to `plan` (bumps planRevision, marks old evidence stale, clears authorization/attempts)
  so a **fresh explicit owner Run** is required. Resume is refused while any prompt is live.
- Limits: this is cooperative cancellation for prompts that honour the scheduler abort signal or
  complete; no process kill, no cross-host stop, no remote worker acknowledgement beyond the
  scheduler's prompt finalization, no cancellation journal for provider-side effects, no
  reconcile-writes beyond the existing scheduler. P0-09 full audit (pause/drain/cancel severity,
  provider timeouts, remote surface, host crash) is NOT delivered.

### Egress / privacy (P0-11 slice)

- The independent review prompt is built from a **whitelist**: goal statement, plan revision,
  task id/title/role, acceptance criteria (statement + verification spec), reviewer role/identity.
  It never includes `task.instructions`, implementer prompt text, implementer output, prior
  findings, conversation id, attachments, or `contextInjection`.
- Review prompt is created with a **fresh conversation** (no conversationId/parentPromptId/
  attachments forwarded), so it does not inherit the implementer conversation context.
- Lifecycle events/receipts/evidence store only ids, attempts, digests (output SHA-256), expected/
  observed hashes/exit codes — not prompt text or raw output. Test asserts a synthetic private
  marker in `task.instructions` never appears in review prompt/metadata, events, receipts or
  evidence.
- **Not delivered:** unified classification/egress policy at final outbound dispatch, quarantine of
  unknown-sensitive content, full redacted outbound ledger, fallback/telemetry/preview coverage,
  secondary-reviewer data-classification enforcement. The existing prompt route classification
  steps still run for real prompts; the lifecycle coordinator does not yet consult classifications.

## 3. Owner HTTP surface (all through the existing central auth gate)

| Method & path | Purpose |
|---|---|
| `GET /api/v1/v7/lifecycle/status` | schema, run count, byStatus |
| `GET /api/v1/v7/lifecycle/runs` | run summaries |
| `POST /api/v1/v7/lifecycle/runs` | create Ask/Plan draft (goal snapshot, tasks, acceptance criteria, review, maxCorrections, execution, correlationId) — side-effect free |
| `GET /api/v1/v7/lifecycle/runs/:runId` | full durable view (events, receipts, evidence, findings, lease/attempt) |
| `POST|PATCH /api/v1/v7/lifecycle/runs/:runId/plan` | edit plan (expectedRevision; invalidates stale evidence/auth) |
| `POST .../:runId/run` (alias `.../authorize`) | explicit owner-authorized Run (`expectedRevision`, `confirm:true`, optional `commandId`, `mode`) |
| `POST .../:runId/advance` | idempotent next transition (dispatch next task / review / correction / re-review; reconcile pending intent) |
| `POST .../:runId/stop` | persist barrier, cancel linked prompts, block future transitions |
| `POST .../:runId/revoke` (alias `.../authorization/revoke`) | revoke authorization grant + stop barrier |
| `POST .../:runId/resume` | `{preview:true}` preview or `{confirm:true, expectedRevision}` reset to plan |

**Idempotency:** body `commandId` (or per-run state) stored with a canonical fingerprint:
same commandId+payload → read-only replay (`idempotent:true`); same commandId+different payload →
409 `lifecycle/command-conflict`. A second Run in authorized/executing/review/correction/re_review/
ready returns the current view with `idempotent:true` and creates nothing. Advance while a prompt
is live is a no-op `{waiting:true}`. Every prompt has a stable route `commandId`
(`v7lc:<runId>:<task|review>:<attempt>:<planRevision>:<phase>`) so the existing prompt route's own
commandId uniqueness is the last-resort duplicate barrier across restarts. Persisted intent +
`dispatch_intent_reconciled` completes an interrupted creation with the same commandId.
Rejected late/stale deliveries append an `outcome_rejected` event and bump revision (audit) but
never mutate the current attempt or evidence.

## 4. Scheduler reuse (no second scheduler or queue)

- `DurablePromptScheduler` is unchanged (`packages/shall-execute/src/scheduler.js` untouched).
  `app.js` keeps one scheduler instance; lifecycle dispatch calls the in-process
  `POST /api/v1/prompts` handler through `app.request(...)`, forwarding the owner's first-party
  credentials only (no self-asserted identity headers), with `metadata.lifecycle` + `commandId`.
- Small additive route change: when `commandId` is supplied the prompt route now persists caller
  `metadata` alongside the `commandId` marker (previously it dropped all metadata). Existing
  `contextInjection` stripping and tool-selection handling remain; existing queue/auth/restart/
  schedule/night-shift tests were re-run.
- `goalAwarePromptWorker` gets two lifecycle-only hooks: admission before any worker side effect
  (after existing goal/blocker checks) and outcome recording after the worker returns/the existing
  budget/watchdog bookkeeping. Prompts without `metadata.lifecycle.runId` are untouched
  (`linked:false`); a lifecycle state fault at admission fails closed (`blocked`), not silent run.
- Admission validates: correlation/planRevision, task/attempt/promptId match, authorization
  present + not revoked + digests match, lease holder+attempt + deadline, owner account active,
  tenant/workspace unchanged, no earlier settled outcome, no duplicate scheduler claim (a genuine
  scheduler re-queue with attempts+1 may reclaim). Outcome validates claim owner +
  schedulerAttempt + attempt + promptId before recording. Tests: wrong owner mid-flight →
  `lifecycle/stale-lease`; old prompt after edit/attempt → `lifecycle/stale-attempt`; duplicate
  delivery after ready → `lifecycle/duplicate-delivery`; expired lease after clock advance →
  `lifecycle/lease-expired` + blocked + worker never called.
- Fixture worker returns `outcome.lifecycleResult` structured evidence; receipt records
  `workerOwner` = scheduler ownerId, `schedulerAttempts`, `promptId`, `attempt`, `outputDigest`.

## 5. Honest limits / what this is NOT (remaining P0-01 work)

1. **Not complete P0-01.** No integration queue, one-writer branch ownership, disposable merge
   workspace, merged-state verification on the integration commit, actual local PR draft creation
   or delivery. `ready_for_integration` carries `prDraft` metadata only (`integration:
   'not_performed'`, `mergeRequested:false`); no branch/commit/push/PR was created.
2. **Structured evidence is a fixture seam only.** The existing `LocalCodingAgent` / provider CLI
   prompt worker does not return `lifecycleResult` yet. In real operation, implementation runs can
   be claimed and completed but will produce no matching evidence and cannot reach ready. Mapping
   real changed-file hashes + actual verification command receipts (checkpoints/work_items) into
   `lifecycleResult` is the next slice.
3. **Fixture worker is not a real agent/provider.** No real provider/model/account alias evidence,
   no two independent real agents, no external reviewer. P0-06 tiers are not met.
4. **No planning UI / Mission Control / replay / mobile surface.** Chat/Code/Game Studio untouched;
   no `v3-client` change. All routes are owner-only API.
5. **Policy is partial.** Only owner-auth gate + owner/tenant/workspace/account + stop/revoke +
   attempt/lease/deadline checks described above. No unified policy decision across UI/CLI/plugin/
   agent/Night Shift/mobile/tools/cost/time/approval; no full budget-ledger reservation (P0-04).
6. **Stop is cooperative only** and the lifecycle record's `stopping` is driven by scheduler prompt
   finalization; no kill, no remote-worker ack channel beyond the local worker result, no
   provider-timeout/crash/mobile-loss replay.
7. **Egress is a clean-review whitelist, not the P0-11 classifier/ledger.** No data-classification
   propagation, unknown-content quarantine, fallback/telemetry/preview coverage.
8. **Single-process/single SQLite connection serialization only.** No cross-process lock; the
   existing prompt route `commandId` uniqueness is the final duplicate guard. State rows have no
   unkeyed digest/MAC tamper evidence (unlike v7RoutingTeam); structural/shape corruption fails
   closed 503 on load, but coordinated DB writes are trusted (owner-local DB).
9. **No migration / DB table added** — state is additive `workforce_settings` KV only. Old runs
   remain inert if wiring is rolled back.

## 6. Tests / evidence

Run in `apps/local-runtime`:

```bash
node --test test/v7-p001-lifecycle.test.js
```

Observed (this worktree, branch `swarm/v7-p001-lifecycle`, base `112a581`):
- `tests 3`, `pass 3`, `fail 0` (temp SQLite, 67 migrations, temp dataDir; loopback test IdP owner
  + second non-owner account in the auth test; real scheduler; deterministic local fixture worker).
- Flow asserted: plan create → two plan edits (planRevision 1→3) → non-owner 403 / signed-out 401
  → Run confirm required → authorized Run → one `prompt_runs` row via existing owner prompt route
  → duplicate Run/advance no-ops → live claim + wrong-owner outcome rejected (`stale-lease`) →
  real scheduler completes the implementation prompt → objective evidence recorded (seeded defect:
  criterion false) → DB restart over same temp path (state/promptId survives; duplicate Run no
  new prompt) → advance dispatches independent `mode:'review'` prompt with distinct role
  `reviewer`, fresh conversation, clean text (no private marker), stable metadata attempts →
  reviewer finds defect (findings retained, criteria evidence false) → advance dispatches bounded
  correction attempt 2 (run.correctionsUsed=1) → correction succeeds → advance dispatches
  re-review attempt 2 (fresh conversation again) → pass with reviewer's own evidence → status
  `ready_for_integration`, `prDraft` draft metadata only, findings resolved, event seq strictly
  increasing with correlationId, receipts recorded → duplicate advance no-op → late delivery
  rejected (`duplicate-delivery`, `stale-attempt`) → plan edit invalidates evidence/prDraft/auth
  and old revision claim rejected.
- Declared-only test: worker output + reviewer pass claim with no/insufficient evidence →
  `reviewState.lastResult.verdict='defect'`, `criteriaSatisfied=false`, status `blocked`,
  `prDraft=null`, findings all `acceptance-evidence-not-verified`, no `ready_for_integration`.
- Self-review test: same reviewer identity/role rejected at create; review outcome echoing
  implementer identity → blocked `lifecycle/self-review-refused`, no prDraft.
- Scope test: foreign-tenant project create 403; project moved to foreign workspace before claim →
  claim rejected, run blocked, fixture worker never invoked, prompt blocked; owner account
  suspended → advance 403 `lifecycle/owner-account-inactive`.
- Lease deadline test with injected `v7Now` clock: lease expires → claim rejected with
  `lifecycle/lease-expired`, status blocked, worker never invoked.
- Ask state test: `intent:'ask'`, no tasks → Run 409 `lifecycle/not-planned`; plan edit converts
  to `plan` (planRevision 2).
- Stop test: queued stop → barrier first, prompt cancelled, worker never called, all future
  transitions 409 stopped, stop idempotent; revoke queued → revokedAt + cancelled prompt + stopped;
  in-flight stop → `stopping` (ack unresolved) → release → worker outcome after stop → `cancelled`;
  resume preview non-mutating; resume without confirm 400; confirmed resume → plan with stale
  evidence/auth null/attempts reset; new explicit Run creates one new queued prompt.

Regression runs (observed on this worktree):
- `v7-routing-team-wiring.test.js`, `v7-nightshift-execution.test.js`,
  `v7-schedule-executor.test.js`, `v7-context-prompt.test.js`: 36 pass / 0 fail.
- `v65-tool-restrictions.test.js`, `v64-restart-recovery.test.js`,
  `v64-auth-route-gate.test.js`, `v64-auth-runtime.test.js`, `v64-outbox-runtime.test.js`:
  32 pass / 0 fail / 1 skipped (opt-in E2E env-gated).
- Root full `npm test`: **exit 0**; aggregate **2478 tests, 2434 pass, 0 fail, 44 skipped**
  (26 workspace summaries; includes the 3 new lifecycle tests). The unrelated
  `reports/evidence/v64-app-bundle-updater-2026-12-22.json` snapshot the suite rewrote was
  reverted and is not part of this commit. Counts are test-run facts, not product completion.

### Progress ledger (post-commit)

- **P0-01** remains **PARTIAL**: first vertical slice built/wired/fixture-tested; no delivery.
- **P0-03 / P0-08 / P0-09 / P0-11** each have only the narrow guardrails listed above; each remains
  **PARTIAL**; the register's P0 rows are not marked complete by this work.
- No changes to counts/denominators of V7_REQUIREMENTS_REGISTER (225 rows) — this slice does not
  claim closure of any umbrella requirement.

## 7. Rollback

Remove: the lifecycle import/option/`let v7Lifecycle`/instantiation/return field, the two
`scheduler worker` hook blocks, the prompt-route metadata merge (restore `{ commandId }` when
commandId present), the `/api/v1/v7/lifecycle/*` route block, delete
`apps/local-runtime/src/lifecycleRuntime.js`, its test and this doc. Existing `workforce_settings`
`v7.lifecycle.run.*` rows are inert orphan KV data and can be left or deleted; no schema/table to
undo. Prompt_runs created by old runs are normal prompt rows with harmless `metadata.lifecycle`.

## 8. Next slice (do not mistake for done)

1. Have the real local coding agent / provider worker emit structured acceptance evidence
   (changed-file hashes, actual verification command exit codes, artifact receipts) from
   checkpoints — remove the fixture-only `lifecycleResult` dependency.
2. Add the server-side integration queue (P0-05): one writer/branch ownership token, disposable
   merge workspace, exact-candidate tests, merged-state verification before any delivery; then a
   local PR draft (no external PR push in qualification).
3. Reserve budget via the shared budget authority for lifecycle prompts/corrections/reviews;
   reconcile actual usage (P0-04).
4. Promote the guardrails into the unified policy engine (P0-03) and egress classification ledger
   (P0-11); propagate classification into review handoff; prove markers cannot leave local scope.
5. Surface the lifecycle run (plan/evidence/review/correction/stop) in owner Mission Control/UI.
