# V7.1 P0-02 — ONE execution boundary facade (policy + spending + egress)

**Status:** **BUILT · FIXTURE_TESTED** — opt-in, DEFAULT OFF (`SHALL_V7_BOUNDARY_FACADE=1` / `v7BoundaryFacade`). Pending Lead integration; not MERGED.
**Branch:** `swarm/v7-execution-boundary-facade` · **Base:** `badff77` · **Timeline:** `tree-5b69afa374319480` · **Tasks:** `v71-p0-03` / `v71-rebase-fix` · **Worktree:** `.worktrees/worker-287-boundary-facade`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0

**Directives read:** P0-03 (one policy decision at every execution boundary: user/role/device/workspace/project/action/classification/destination/tool/cost/time/approval at admission and immediately before side effects; revoked grant invalidates queued work; fail closed), P0-04 (one spending authority across prompt/scheduler/retry/Night Shift; transactional max reservations; one hold per attempt), P0-11 (final outbound classification/destination enforcement, unknown quarantine, redacted ledger), `docs/implementation/V7_1_ARCHITECTURE_REASSESSMENT.md` §5.2 (boundary order), `v71-execution-policy.md`, `v7-p003-policy-runtime.md`, `v7-p004-spending-runtime.md`, `v7-p011-egress-runtime.md`.

> **Evidence label:** FIXTURE_TESTED. Temp SQLite through all 67 migrations + temp dataDir + gated loopback IdP owner + fixed clock + real `DurablePromptScheduler` + fake local model + injected executionRunner (counts calls). No real provider, network, owner data or secret.

## 1. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/src/executionBoundaryFacade.js` | **NEW** — thin composition facade over the three existing runtime adapters: one classification snapshot, ordered decision (policy → spending reservation → egress final), one combined decision object. |
| `apps/local-runtime/src/app.js` | **modified** — `v7BoundaryFacade` option / `SHALL_V7_BOUNDARY_FACADE=1`; activates + drives all three runtimes through the facade at prompt admission/claim/pre-dispatch/final side effect, mobile inbox execute (same admission route), direct `POST /api/v1/execute/:workItemId`, Night Shift prompt materialization, and routes the webhook fetch adapter through the facade; owner-only read-only `GET /api/v1/v7/boundary/status`; `runtime.v7Boundary` export. Existing per-layer gates are skipped when the facade is ON (no double hold/approval). |
| `apps/local-runtime/src/executionPolicyRuntime.js` | **minimal helper** — exports `resolvePromptExecutionClassification` / `normalizeExecutionClassification`; optional `classification` override on admission/dispatch evaluation; Night Shift materialized prompts derive boundary `night_shift` from their metadata; `resolvePromptClassification` returned. No pure-core rule changed. |
| `apps/local-runtime/src/egressRuntime.js` | **minimal helper** — `promptBoundaryClassification(row,{promptClassification})` (pure snapshot helper), `setBoundaryClassificationResolver(fn)` and consumption of that ONE classification in `evaluateProviderCli`. Existing behaviour unchanged when the resolver is unset (default). |
| `apps/local-runtime/test/v7-execution-boundary-facade.test.js` | **NEW** — 8 integration tests (see §7). |
| `docs/implementation/workstreams/v7-execution-boundary-facade.md` | **NEW** — this handoff. |

No migration (67 unchanged), no `packages/*` change, no dependency/lockfile change, no v3-client/UI change, no other shared file touched. No server/port left running.

## 2. Activation (default OFF)

| Condition | State | Effect |
|---|---|---|
| Default (no `SHALL_V7_BOUNDARY_FACADE=1`, no `v7BoundaryFacade` option) | **inactive** | `v7Boundary` is `null`; every existing flag/flow and every existing test path is unchanged; no state row is created by the facade. |
| `v7BoundaryFacade: true` / `SHALL_V7_BOUNDARY_FACADE=1` | **active** — all three composed runtimes activated | Policy enforcement, unified SpendingAuthority and egress enforcement are enabled together (`enabled: true`), driven through the facade; the old per-layer gates are skipped for the covered boundaries. |

- With the facade ON, **classification is one snapshot**: `resolvePromptClassification(promptRow)` =
  `max(execution-policy classification view (classifyContent + declared metadata), egress source view with that policy view substituted for the prompt's own source)`. Unknown/missing/corrupt → `unknown` (execution policy denies `classification_unknown`; remote egress quarantines). Both the policy request and the egress provider-CLI final gate consume this same value.
- The facade **activates the unified spending authority**. Paid/estimate facts still come from the existing `v7PromptCostEstimator` seam: without an estimator an execute prompt is `unpriced_charge_blocked` (fail closed) — as with `SHALL_V7_UNIFIED_SPENDING=1`. Tests supply the estimator and a budget.
- Env flag `SHALL_V7_BOUNDARY_FACADE`; createApp option `v7BoundaryFacade`; status route below. No UI.

## 3. Facade API (`apps/local-runtime/src/executionBoundaryFacade.js`)

`createExecutionBoundaryFacade({ db, policy, spending, egress, enabled, legacyBudgetGuard, now })` →

| Method | Phase | What it composes |
|---|---|---|
| `admitPrompt({prompt, actor, boundary})` | admission | ONE policy decision with the one classification snapshot; **no** reservation, **no** egress record. Preserves `marker`, `publicDecision`, `decision`, `allowed`, `code`, `reasons`, `obligations`, `operationDigest`. |
| `claimPrompt(promptRow)` | claim | fresh policy claim decision → if allow, ONE spending reservation (`spending.reservePromptDispatch` after `legacyBudgetGuard`). Policy deny never reserves. Spending deny returns `disposition:'waiting'`, code from the spending layer in the same decision object. |
| `authorizePromptDispatch(promptRow)` | pre-dispatch | fresh policy re-evaluation only (revocation/expiry/account switch); **no second reservation**. A deny is released exactly once by `releasePromptClaim`. |
| `authorizePromptSideEffect(promptRow, destination)` | final pre-side-effect | fresh policy at the real destination + consumes one exact approval once; registers the same classification for the egress final gate (via `classificationForEgress`). |
| `releasePromptClaim(idOrRow, {reason})` / `settlePrompt(idOrRow, outcome, opts)` | settle | delegate to the existing spending authority (no new ledger). |
| `authorizeDirectExecute({workItem, ctx, provider, body, userId, sessionId})` | final, direct execute | builds one synthetic immutable operation for the work item (`action execute`, revision 1, a held resource claim from the dispatch lease, the authenticated principal/session device facts), uses the one classification snapshot + provider-CLI destination, evaluates policy (consumes an exact approval if valid) **before** `executor.dispatch`; registers the classification for egress. |
| `attemptRemote(args, sink)` / `wrapWebhookFetch(baseFetch)` | remote egress | delegate to the existing final egress gate (webhook adapter routed through the facade module). |

Every returned combined decision carries: `schema:'shall.executionBoundary.facade.v1'`, `phase`, `boundary`,
`decision` (`allow` | `requires_approval` | `deny`), `allowed`, `code`, one `reasons[]`, one `obligations[]`,
`operationId`, `operationRevision`, one `operationDigest`, `action`, `category`, `classification`,
`destination`, `spending`, `disposition`, `envelope` (frozen normalised principal/account/workspace/
project/action/category/destination/classification/tools/cost/approval) and the policy `publicDecision`.

## 4. Boundary order and anti-double-hold wiring (`app.js`)

1. **Prompt admission** (`POST /api/v1/prompts`, all prompt-creation paths incl. mobile command-inbox
   Execute) → `v7Boundary.admitPrompt(...)` when ON; the previous `v7Policy.evaluatePromptAdmission`
   is not called. Deny → 403 with no prompt row; `requires_approval` → waiting row with binding;
   otherwise marker/step/response as before.
2. **Claim** in `goalAwarePromptWorker` → `v7Boundary.claimPrompt(restored)`; the previous policy claim
   block and the previous unified-spending reserve block are both skipped when the facade is ON
   (one policy decision + one reservation). Policy deny → blocked; spending deny → durable
   `v7SpendingHold` + waiting; allowed → clears a stale hold.
3. **Pre-dispatch** → `v7Boundary.authorizePromptDispatch(restored)`; no second reservation; deny
   releases the claim reservation once and returns blocked.
4. **Final pre-side-effect gates** (`v7PolicyFinalGate`, used for local review, local chat,
   provider CLI, local coding) → `v7Boundary.authorizePromptSideEffect(run, destination)`; the
   previous direct `evaluatePromptDispatch` call is skipped. This is the only place an approval is
   consumed (once). Egress's provider-CLI wrapper still records its one redacted ledger entry using
   the SAME classification snapshot (resolver registered by the facade) and the exact outgoing payload.
5. **Direct `POST /api/v1/execute/:workItemId`** → `v7Boundary.authorizeDirectExecute(...)` after
   `createExecutionContext` and before `executor.dispatch`; a deny/approval requirement returns 403
   `{code, executionBoundary, operationDigest, promptCreated:false}` and writes no context/checkpoint/
   provider call. The egress final gate sees the same registered classification.
6. **Night Shift** → `materializeNightShiftPrompt` now stamps `metadata.executionPolicy.unattended = true`
   and `metadata.v7ExecutionBoundary = {boundary:'night_shift', source:'night_shift_materializer'}`.
   `evaluatePromptDispatch`/admission read those markers and evaluate boundary `night_shift` (unattended
   protections apply; fail closed until wired to runtime evidence).
7. **Webhook/egress** → the `ProactiveWebhookDeliverer` fetch adapter is lazy-routed through
   `v7Boundary.wrapWebhookFetch`, which delegates to the existing egress final gate on the exact body.
8. **Status** → `GET /api/v1/v7/boundary/status` (owner-only via the existing policy owner guard;
   signed-out 401 / non-owner 403 by the central gate as with `/v7/policy/*`), returns
   `{schema, enabled, flag, policy, spending, egress, pendingClassifications, flagEnabled}`.

Skipping the old gates when the facade is ON is what prevents **double holds, double approvals and
contradictory decisions**. With the facade OFF (default) the three existing gates run exactly as before.

## 5. Classification / destination single source

- The policy runtime's `resolveClassification` (classifyContent(prompt) + declared metadata) is exported;
  the egress runtime gains `promptBoundaryClassification(row, {promptClassification})` that rebuilds
  its prompt sources and REPLACES the operation's primary source classification with that policy view,
  so the effective classification is the max over all sources of one view (not the egress
  metadata-only `unknown` default). It is pure (no ledger write).
- `envelope.classification` and `envelope.destination` in the combined decision are the same values
  passed to policy and used/registered for the egress provider-CLI final gate.
- Missing/corrupt classification facts → `unknown` → `classification_unknown` deny (policy) /
  `quarantine_unknown_classification` for the shared remote gate.
- Destination at admission/claim/pre-dispatch is the existing local default (`local:ollama`); the
  destination-specific final gate uses the real route destination (`local:review`, `local:ollama`,
  `local:coding`, `provider_cli:<kind>`); the provider-CLI egress gate uses the same provider id via
  `providerCliDestination`.

## 6. Honest limits

- **Not a new persisted envelope/decision journal.** The facade owns the order/decision object; facts
  still come from the existing runtime adapters and prompt rows (no new table/migration).
- **Egress approvals are still the pure egress policy's store** (binding digest/class/destination/channel/
  expiry/revocation, not consume-once). "Consumed once" is the execution-policy approval consumed at the
  final gate; a single shared approval object across both stores was NOT implemented (design: one policy
  approval store is a follow-up). The combined decision exposes one operation digest for the boundary.
- **Egress final gate sees the exact provider prompt through the existing wrapper**; the facade
  supplies the same classification snapshot but does not move the digest computation.
- **Direct execute spending:** the direct work-item path is policy-gated (fixes the previous unwrapped
  boundary); it does NOT create a SpendingAuthority reservation for that work item (the existing direct
  path has no prompt estimator/attempt identity). Prompt/scheduler/retry/Night Shift reservations remain
  through `spendingRuntime`. This is an honest partial on P0-04 for direct execute.
- **Night Shift unattended protections are not wired to runtime evidence** (existing P0-03 limit): the
  marker makes the boundary/unattended rules apply and they currently fail closed
  (`unattended_protection_missing`) when the policy is enforced. No claim of working unattended runs.
- **Generic tool/plugin calls, repairs, capture, schedule non-prompt actions, and other remote
  channels** without an app.js call site are not claimed covered; only the egress webhook adapter and
  the shared gate are routed through the facade module. The pure core's tool/plugin descriptors remain
  not bridged.
- **Shared-principal / device / membership facts** remain the existing adapter's derivation; legacy
  auth-unconfigured uses the local-instance device and explicit owner.
- **Corrupt persisted state** fails closed: policy tamper → `execution_policy/state_corrupt` 403 at
  admission; egress tamper → classification snapshot becomes `unknown` → `classification_unknown` 403;
  the existing owner reset/egress-policy write recovers.
- **Facade activation implies all three runtimes** (policy, unified spending, egress). With an execute
  prompt and no `v7PromptCostEstimator`, spending denies `unpriced_charge_blocked` (fail closed).
- **Unkeyed SHA-256 state integrity; single-process SQLite** — same as the underlying runtimes.
- **Tests are FIXTURE_TESTED**, loopback IdP + fake local model + counted execution runner. No live
  provider, real model, browser UI or physical device evidence.

## 7. Tests (`apps/local-runtime/test/v7-execution-boundary-facade.test.js`, 8 tests)

All harness tests: temp SQLite file through 67 migrations, temp dataDir, gated loopback IdP owner,
fixed `v7Now` clock, real `DurablePromptScheduler`, fake local model call (`codingModelCall`,
counted), counted injected `executionRunner`. Facade tests supply `v7PromptCostEstimator` (fixed 60)
and a budget.

1. **Default OFF unchanged** — no boundary facade, no new policy/spending/egress state rows, ordinary
   ask prompt completes with one local model call and no `executionPolicy` output.
2. **Facade ON one decision per phase** — admission allows, classification `internal` (same value as
   the egress prompt-source view), one model call; exactly ONE spending reservation for the attempt
   (no double hold), settled with one receipt; response carries the digest.
3. **Direct `/api/v1/execute/:workItemId` denied by policy before work** — explicit deny rule on
   action `execute` → 403 `policy_denied`, `promptCreated:false`, digest present, zero execution
   contexts/checkpoints/audit rows, zero provider runner calls.
4. **Classification** — confidential prompt is allowed at local admission but blocked at its final
   remote destination (`classification_remote_prohibited`), zero provider calls; `RESTRICTED`/
   unknown → 403 `classification_unknown` with no row; facade-routed egress quarantine of an
   unclassified shared-gate source (`quarantine_unknown_classification`, sink not called).
5. **requires_approval exact digest consumed once** — waiting prompt with one digest also bound in
   the approval store; approval unlock → one dispatch; consumed exactly once; replaying the same
   immutable operation digest → `approval_consumed`, zero additional dispatch.
6. **Spending final allocation only one** — budget exactly 60; two concurrent prompts → exactly one
   completes/dispatches, the other is held waiting (`v7SpendingHold.code='budget_exceeded'`); status
   has one reservation, one call, one receipt, cap exactly consumed.
7. **Revoked / expired queued work** — deny rule added after enqueue blocks at claim (zero calls);
   revoking + retry runs once; an approval that expires before the claim blocks the queued prompt
   (`approval_expired`, zero additional calls).
8. **Night Shift boundary + tamper fail closed** — the real NightShiftExecutor materializer's prompt
   carries `executionPolicy.unattended=true` + `v7ExecutionBoundary.boundary='night_shift'`;
   `evaluatePromptDispatch` returns `boundary:'night_shift'` and fails closed on
   `unattended_protection_missing`; tampered execution-policy state → 403
   `execution_policy/state_corrupt` (owner reset recovers); tampered egress state → the snapshot is
   `unknown` → 403 `classification_unknown`.

### Verification commands (from this worktree)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-execution-boundary-facade.test.js` | **8 tests / 8 pass / 0 fail** |
| `node --test apps/local-runtime/test/v7-p003-policy-runtime.test.js apps/local-runtime/test/v7-p004-spending-runtime.test.js apps/local-runtime/test/v7-p011-egress-runtime.test.js` | **27 tests / 27 pass / 0 fail** |
| `node --test apps/local-runtime/test/v7-nightshift-execution.test.js apps/local-runtime/test/v7-mobile-commands.test.js apps/local-runtime/test/v7-runtime-enforcement.test.js apps/local-runtime/test/v64-exec-isolation.test.js` | **30 tests / 30 pass / 0 fail** |
| `npm test` (repo root, all workspaces) | **2751 tests / 2704 pass / 0 fail / 47 skipped** (26 workspace summaries summed) |
| `npm run secret-scan` | see final commit report (3000+ tracked text files after staging) |

> The full-suite run rewrites the unrelated evidence file `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored to base before commit. The commit contains only the files in §1.

## 8. Next integration steps (Lead)

1. Review/merge after the parallel characterization-test worker (w288, tests only) so the appended
   test files do not conflict.
2. Re-run the P0-03/P0-04/P0-11 focused suites plus `v7-nightshift-execution`, `v7-mobile-*`,
   `v7-runtime-enforcement`, `v64-exec-isolation`; keep the facade flag default OFF until then.
3. Follow-up (not in this slice): one shared policy approval store / egress consume-once reference;
   bridge unified spending estimate/actual into the direct execute path; wire the six unattended
   protections to runtime evidence; add a decision journal if an audit record per phase is required.
4. Do not claim P0-02/03/04/11 complete: this slice closes the direct-execute/prompt/Night Shift
   composition gaps and the double-record risk, but leaves the limits in §6.
