# V7.1 Architecture Reassessment — Modular Monolith Before Further Expansion

**Date:** 2026-12-23 (Asia/Dubai)  
**Baseline:** `bba100e10d0d9fa86712e82448f02d3567ebd39d` on `swarm/v7-rebaseline-architecture` (worktree `.worktrees/worker-285-architecture-review`)  
**Directive:** `Shall_V7.1_to_V8.0_Consolidated_DeepSeek_Prompt.md` (628 lines), compared with `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md`, `CURRENT_CHECKPOINT.md` CP-2026-12-23-319 and the w264–w281 workstreams.  
**Machine-readable baseline:** `reports/evidence/v7-1-rebaseline-baseline.json`.  
**Scope:** this NEW document and that NEW JSON only. No application, test, style, package, migration or script edits.

> **Decision:** stop adding horizontal V7.1 capability until the queue/Goals use-case extraction and one execution-boundary composition exist. The new pure cores are usable seams, but the running system still has the original monolith plus parallel, independently persisted authorities. Treat P0-2 as the gating architecture item for the next slices.

## 1. Verdict and key findings

1. **The monolith grew, and the extraction has not started.** `app.js` is **17,944 lines / 1,075,331 bytes** and `v3-client.js` is **23,565 lines / 2,021,219 bytes**. Together they are **41,509 lines = 52.2%** of the 79,452 lines in the 43 top-level runtime `src/*.js` files. Since the directive baseline `b8dd920`, `app.js` grew a net **+1,760 lines** (+1,782/−22) and `v3-client.js` **+1,142 net lines** (+1,143/−1) over 47 commits. Directive P0-02 is still **Pending**.
2. **Routes are still one file and one policy function.** `app.js` contains **875 literal `app.METHOD('path')` registrations** (GET 375, POST 451, PATCH 29, DELETE 15, PUT 5), plus three loop-generated static-asset route call sites; **199** of the literal routes are under `/api/v1/v7/*`. All are registered directly on the single Hono app (no `app.route(...)` mount). `authGateAuthorizeRequest` alone occupies **lines 2313–3695 = 1,383 lines** and has 103 textual `authzRequire(` call/definition sites. The client has **47 `VIEW_META` destinations**, **234 literal `/api/v1/...` path occurrences (189 unique, 56 unique v7 paths)** and imports only a handful of pure helpers; the rendering/state/fetch logic for those views is still in the monolith.
3. **The new V7.1 cores are layered, not duplicate algorithms, but they create more authorities.** The strongest parts are pure→runtime→UI compositions — `executionReadiness` → `readinessRuntime` → Settings UI, `qualificationRunner` → `qualificationRuntime` → Settings UI, `integrationQueue` → `lifecycleIntegration`, and `contextManager` → `contextPrompt`. However there are now **two budget ledgers with two states**, **three approval stores** (SQL `ApprovalService`, execution-policy approvals, egress approvals), **three classification paths** (`classifyContent`/`guardAiRequest`, execution-policy classification, egress effective classification), two overlapping state-changing policy gates (execution policy and egress) plus the old principal authorization and Night Shift controller gates. All can be active at once; none is the single effective-decision record.
4. **Every mandatory new protection is opt-in and default OFF.** Fourteen feature/protection switches are checked as `=== '1'` and default off (`SHALL_V7_HARDWARE_ENFORCEMENT`, `SHALL_V7_BUDGET_ENFORCEMENT`, `SHALL_V7_WATCHDOG_ADMISSION_BLOCK`, `SHALL_V7_HARDWARE_UNLOAD`, `SHALL_V7_UNIFIED_SPENDING`, `SHALL_V7_EGRESS_ENFORCEMENT`, `SHALL_V7_EXECUTION_POLICY`, `SHALL_V7_QUALIFICATION_TICK`, `SHALL_NIGHT_SHIFT_EXECUTOR`, `SHALL_SCHEDULE_EXECUTOR`, `SHALL_RESOURCE_AWARE`, `SHALL_RESOURCE_PROFILE_AWARE`, `SHALL_MODEL_RELEASE_ENABLED`, `SHALL_ENABLE_HEALTH_REPAIRS`). `executionPolicy` and `egress` may also be armed by an owner state write, but a fresh runtime protects nothing by default. This is a flag-dependent safety model, not a safe default.
5. **Boundary coverage is narrower than the claims and uneven across paths.** The execution-policy runtime is reached from the prompt route and scheduler worker (admission, claim, pre-dispatch and four inner-worker destinations), not from direct `/api/v1/execute/:workItemId`, generic plugin/tool calls, repairs, capture or non-prompt Night Shift actions. Night Shift materialises ask prompts with `nightShift` metadata but no `executionPolicy.unattended` marker or `boundary: 'night_shift'`; its claim/dispatch calls fall through as ordinary `agent` boundaries and rely on the older Night Shift controller gates. Unified spending is a prompt-worker branch only. Egress wraps `ExecutionService`, the provider-CLI runner and webhook fetch; its other channels have no real sink yet.
6. **Evidence claims must be reopened before this baseline is used to drive more work.** My run at `bba100e` measured **2,700 tests / 2,654 passed / 0 failed / 46 skipped** across 26 npm workspaces (local-runtime alone: **1,314 / 1,270 / 0 / 44**). CP-319 records `2687/2641/0/46` and w281 records `2693/2647/0/46`; those counts do not agree with each other or with this run. The 46 skipped tests are opt-in/optional live, packaged or live-probe gates. Default green is module evidence, not UI, installed-app, real-provider or wall-time qualification evidence.

### 1.1 What is holding up (preserve and reuse)

- The top-level runtime import graph has **no cycles** (static relative-import scan of the 43 files).
- The single `DurablePromptScheduler` is reused by lifecycle, schedules and Night Shift; no second scheduler was created.
- `integrationQueue.js` is genuinely reused by `lifecycleIntegration.js`; that is composition, not duplicate queue state.
- `executionReadiness` and `qualificationRunner` have a clean pure core plus thin runtime adapter and UI, and `contextPrompt` re-reads the Context Manager state instead of creating a second context store.
- `sidebarModel.js` / `experienceRoute.js` already provide pure IA/navigation building blocks. They are a good target for the UI extraction, not a reason to keep all view code in `v3-client.js`.

## 2. Measured baseline at `bba100e`

Environment: Node **v24.15.0**, npm **11.12.1**, Darwin arm64. The worktree has no `node_modules` of its own; Node resolves `@shall/*` through the parent checkout's `node_modules`, whose symlinked packages were confirmed at the same `bba100e` HEAD for this baseline. This is an environment fact, not a claim of a locally installed worktree dependency tree.

### 2.1 File size and ownership

| File | Lines | Bytes | Current role |
|---|---:|---:|---|
| `apps/local-runtime/src/app.js` | 17,944 | 1,075,331 | Hono composition, 875 route registrations, inline auth gate, prompt worker orchestration |
| `apps/local-runtime/src/v3-client.js` | 23,565 | 2,021,219 | Entire browser shell, 47 view renderers, state, fetch/actions |
| `apps/local-runtime/src/lifecycleRuntime.js` | 1,558 | 96,654 | P0-01 durable run/plan/review/correction state |
| `apps/local-runtime/src/lifecycleIntegration.js` | 1,198 | 74,351 | Local-git integration adapter; imports pure queue |
| `apps/local-runtime/src/lifecycleEvidence.js` | 347 | 15,693 | Artifact/command evidence helpers |
| `apps/local-runtime/src/executionPolicyRuntime.js` | 1,130 | 52,491 | P0-03 runtime grants/approvals/decisions, state |
| `apps/local-runtime/src/spendingRuntime.js` | 1,214 | 51,464 | P0-04 unified spending runtime, reservations/receipts |
| `apps/local-runtime/src/egressRuntime.js` | 865 | 40,531 | P0-11 egress classification/approvals/ledger |
| `apps/local-runtime/src/readinessRuntime.js` | 163 | 7,128 | P0-07 runtime adapter around pure evaluator |
| `apps/local-runtime/src/qualificationRuntime.js` | 797 | 32,882 | P0-12 durable runtime around pure runner |
| `apps/local-runtime/src/scheduleExecutor.js` | 496 | 23,424 | Schedules → ordinary prompts via scheduler |
| `apps/local-runtime/src/nightShiftExecutor.js` | 990 | 44,905 | Night Shift tasks → prompt rows; optional spending bridge |
| `apps/local-runtime/src/contextPrompt.js` | 331 | 14,817 | Claim-time read-only Context Manager injection |
| `apps/local-runtime/src/v7Runtime.js` | 2,091 | 98,011 | Legacy v7 budget ledger, watchdog, hardware state in one KV row |
| `apps/local-runtime/src/v7Orchestration.js` | 1,195 | 51,341 | Mission Control/Night Shift owner views |
| `apps/local-runtime/src/v7RoutingTeamRuntime.js` | 1,356 | 64,936 | Routing/team state and owner routes |
| `apps/local-runtime/src/v7RemoteRuntime.js` | 1,145 | 55,842 | Durable remote-control journal, seed, owner API |
| `apps/local-runtime/src/remoteMobile.js` | 770 | 35,846 | Paired-device HTTP transport/auth |
| `apps/local-runtime/src/remote-mobile/app.js` | 807 | 40,769 | Phone PWA shell |
| `packages/shall-product/src/executionPolicy.js` | 1,407 | 69,364 | Pure P0-03 decision matrix |
| `packages/shall-product/src/spendingAuthority.js` | 2,694 | 112,707 | Pure hierarchical spending authority; composes a `BudgetLedger` |
| `packages/shall-product/src/egressPolicy.js` | 1,219 | 52,314 | Pure egress classification/approval/ledger rules |
| `packages/shall-product/src/executionReadiness.js` | 1,491 | 71,257 | Pure P0-07 evaluator |
| `packages/shall-product/src/integrationQueue.js` | 2,023 | 84,302 | Pure queue/writer lease/resources/checks |
| `packages/shall-product/src/contextManager.js` | 1,484 | 69,190 | Authoritative Context Manager state machine |
| `packages/shall-product/src/contextQuality.js` | 1,968 | 77,120 | Pure quality monitor (unwired) |
| `packages/shall-product/src/qualificationRunner.js` | 1,386 | 65,044 | Pure P0-12 runner |
| `packages/shall-product/src/budgetLedger.js` | 1,933 | 85,660 | Legacy pure ledger, also embedded by `spendingAuthority` |
| `packages/shall-product/src/adaptiveRoutingScorecards.js` | 1,541 | 62,832 | Pure P1-07 scorecards (unwired) |

Growth from directive baseline `b8dd920` to `bba100e` (47 commits): `app.js` 16,184 → 17,944 lines, **+1,760**; `v3-client.js` 22,423 → 23,565, **+1,142**. `git diff --numstat` for those two: `app.js +1782/−22`, `v3-client.js +1143/−1`. The directive's inspected snapshot (~16,100 and ~22,400 lines) is now below reality; future estimates must use measured values.

### 2.2 Routes and module ownership

- 875 literal route registrations in `app.js`; 3 additional `app.get` call sites generate brand/game/asset routes in loops. No `app.route` mounts or separate route modules.
- Route families at the top: `game-studio` 39, `v7/team` 38, root-level API 25, `remote-control` 24, `v7/context` 23, `previews` 23, `goals` 22, `prompts` 21, `plugins` 20, `v7/lifecycle` 19, `v7/qualification` 17, `missions` 17, `compute` 17, `product-intelligence` 17, `v7/budget` 16, `v7/backups` 16, `flow` 16, `remote-mobile` 15, `v7/routing` 15, `knowledge` 15.
- `/api/v1/v7/*` has 199 literal routes: team 38, context 23, lifecycle 19, qualification 17, budget 16, backups 16, routing 15, spending 11, egress 10, policy 10, night-shift 10, watchdog 5, hardware 3, readiness 2, status 1, enforcement 1, mission-control 1, morning-report 1.

| Runtime route family (literal count) | Owning runtime/logic module(s) | Transport location |
|---|---|---|
| `v7/team` 38, `v7/routing` 15 | `v7RoutingTeamRuntime.js` | `app.js` inline |
| `v7/context` 23, `v7/backups` 16 | `v7ContextBackup.js` (Context Manager/backup wrapper), `contextPrompt.js` (read path) | `app.js` inline |
| `v7/lifecycle` 19 | `lifecycleRuntime.js`, `lifecycleIntegration.js`, `lifecycleEvidence.js` | `app.js` inline |
| `v7/qualification` 17 | `qualificationRuntime.js` → `qualificationRunner.js` | `app.js` inline |
| `v7/budget` 16 | `v7Runtime.js` → `budgetLedger.js` | `app.js` inline |
| `v7/spending` 11 | `spendingRuntime.js` → `spendingAuthority.js` | `app.js` inline |
| `v7/egress` 10 | `egressRuntime.js` → `egressPolicy.js` | `app.js` inline |
| `v7/policy` 10 | `executionPolicyRuntime.js` → `executionPolicy.js` | `app.js` inline |
| `v7/night-shift` 10 | `v7Orchestration.js`, `nightShiftExecutor.js`, `nightShift.js` | `app.js` inline |
| `v7/readiness` 2 | `readinessRuntime.js` → `executionReadiness.js` | `app.js` inline |
| `v7/watchdog` 5, `v7/hardware` 3, `v7/status` 1, `v7/enforcement` 1 | `v7Runtime.js` | `app.js` inline |
| `root /api/v1/remote-control` 24, `remote-mobile` 15 | `v7RemoteRuntime.js`, `remoteMobile.js`, `remote-mobile/app.js` | `app.js` inline |
| `game-studio` 39 | `GameStudioService` in `packages/shall-product/src/gameStudio.js`, imported eagerly via the package index | `app.js` inline |

The prompt/goal extraction target is concrete: 21 `/api/v1/prompts*` route registrations plus 22 `/api/v1/goals*` routes currently live in `app.js`, with a single 383-line `POST /api/v1/prompts` handler at lines 10510–10892. Client route usage is also inline: 47 `VIEW_META` destinations; 56 distinct literal v7 API paths referenced from `v3-client.js`; Readiness and Qualification appear only as on-demand sections inside the Settings `V7 Controls` card (`v3-client.js` lines ~11799–13100).

### 2.3 Persistence keys and flags

No new SQL migration was added for the V7.1 modules; the runtime uses **67 existing migrations** and `workforce_settings` KV rows. The v7 rows are:

`v7.runtime.state.v1` (legacy budget/watchdog/hardware), `v7.spending.state.v1`, `v7.egress.state.v1`, `v7.executionPolicy.state.v1`, `v7.qualification.state.v1`, `v7.routing.state.v1`, `v7.team.state.v1`, `v7.context.state.v1`, `v7.backup.state.v1`, `v7.nightshift.state.v1`, `v7.nightshift.execution-acks.v1`, `v7.remoteControl.state.v1`, `v7.remoteMobile.state.v1`, `v7.lifecycle.run.<runId>` (one row per run), `v7.lifecycle.integration.state`.

The remote-control journal also uses a **0600 replay-seed file** `v7-remote-control.replay-seed` under the data directory (raw credentials are not in the row). Each v7 state module has its own unkeyed SHA-256 envelope and its own restore path; there is no single transaction spanning policy, spending, egress and egress-ledger state. All runtime writes are single-process.

### 2.4 Test baseline (measured, not copied from CP-319)

| Suite | Command | Tests | Pass | Fail | Cancelled | Skipped | Exit |
|---|---|---:|---:|---:|---:|---:|---:|
| local-runtime core | `npm test --workspace @shall/local-runtime` | 1,314 | 1,270 | 0 | 0 | 44 | 0 |
| npm workspace aggregate | `npm test` | 2,700 | 2,654 | 0 | 0 | 46 | 0 |

- 26 workspace test blocks; per-workspace test counts sum to 2,700. The local-runtime core block reports duration 59,914.79 ms; the aggregate npm wall time was not captured.
- The 46 skips are opt-in/optional live, packaged or live-probe gates: 14 V7-named, 30 V6-named, one uninitialised vendor submodule and one optional Playwright probe. They include the V7 UI live E2Es such as `SHALL_V7_P007_READINESS_UI_E2E`, `SHALL_V7_P012_QUALIFICATION_UI_E2E`, `SHALL_V7_MOBILE_E2E` and `SHALL_V7_CONTROLS_UI_E2E`; they are not failures, but none of those paths ran in this default baseline.
- The suite rewrote the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a known test side effect. It was restored with `git checkout --` before this commit; no diff remains.
- **Count discrepancy:** CP-319 says `2687/2641/0/46`; `v71-context-quality.md` says `2693/2647/0/46`; this measured run says `2700/2654/0/46`. The differences (13 and 7 tests) are not explained by any code change here. Reopen the count evidence; do not cite any of those totals without the command/commit/log.

## 3. Duplicate, overlapping and missing authorities

### 3.1 Budget ledger versus spending authority/runtime

- Legacy: `v7Runtime.js` embeds `BudgetLedger` (`budgetLedger.js`, 1,933 lines) in `v7.runtime.state.v1`; 16 `/api/v1/v7/budget/*` routes; gate in `goalAwarePromptWorker` only when `v7BudgetEnforcement` is on.
- New: `spendingAuthority.js` composes a **separate** `BudgetLedger` instance (`#ledger`) with hierarchy/reservations/reconciliation and stores it in `v7.spending.state.v1`; 11 `/api/v1/v7/spending/*` routes. `spendingRuntime.js` is wired only at `goalAwarePromptWorker`: when `v7UnifiedSpending` is on, it replaces the legacy prompt budget gate (`v7UnifiedSpendingOn && v7Spending`); when off, the legacy ledger is the prompt gate. Night Shift receives the unified runtime as `spending` when unified is on and syncs its session node, so it is the only Night Shift bridge.
- Limits in the code/docs: legacy ledger state is **not migrated or consulted** when unified is on; legacy budget routes remain live; no cross-process lock; no real provider pricing/metering — a server estimator seam or the local-free default is the only estimate; review/tool/media attribution exists only via estimator; no UI for unified spending; no manual release/reconcile HTTP or subscription route; prompt history/receipts unbounded; legacy enforcement status may still say enabled after unified is on.
- Consequence: an owner can configure a cap in `/v7/budget/limits` while unified is on and receive no protection from it. There is no one answer to "what is the effective cap and outstanding amount." `budgetLedger` is a shared implementation library, but the two **stateful authority roots** are distinct.

### 3.2 Execution policy versus egress policy versus existing authz and Night Shift gates

- Existing authorization is substantial: the **1,383-line inline auth gate** plus `PrincipalAuthorizationService`/session-derived principal, resource shares, `ApprovalService` in SQL, `PolicyEngine` defaults, `guardAiRequest`/`classifyContent` classification, and Night Shift's pure controller gates (window/stop/budget/parallelism/write scopes/forbidden categories/approvals).
- New execution policy: `executionPolicy.js` (1,407) owns a 19-action × 8-category matrix, its own roles, grant bindings, approval snapshots, revocation/account-switch invalidation, most-restrictive conflict resolution and unknown-fact denial. `executionPolicyRuntime.js` (1,130) adds persisted rules/grants/approvals, a private classification resolver and prompt-to-operation identity. Actual callsites in `app.js`: admission at the prompt route (line ~10759), claim (~7258), pre-dispatch (~7324), and final pre-side-effect gates for local review (~6293), local chat (~6363), provider CLI (~6514) and local coding (~6588). It is not called by `/api/v1/execute/:workItemId`, generic plugin/tool calls, repairs, capture or non-prompt Night Shift actions. **Night Shift's `materializeNightShiftPrompt` metadata has no `executionPolicy.unattended` marker and the claim call passes no `boundary:'night_shift'`, so its prompts are evaluated as ordinary `agent` attempts; the unattended protections are not applied to them by this runtime.**
- Existing classification still runs at the prompt inner worker (`guardAiRequest({channel:'local_model'})` at ~6253) in addition to the execution policy gate. The execution policy class resolver takes `classifyContent(prompt_text)` plus metadata, defaulting to `internal`; the egress runtime resolves from prompt/context/attachments/requirements/explicit declarations and defaults to **`unknown`**. Those two effective-classification decisions can disagree for the same prompt. Egress also maps `RESTRICTED` to `unknown` but execution policy maps source classifications differently. **One prompt can clear one gate and be quarantined by the other; no single effective-classification record exists.**
- Egress (`egressPolicy.js` 1,219 + `egressRuntime.js` 865) has its own owner approvals, classifications and redacted ledger in `v7.egress.state.v1`; 10 `/api/v1/v7/egress/*` routes. `wrapExecutor` covers `ExecutionService` (including direct execute), `wrapProviderCliRunner` covers provider CLI/retry, and `wrapWebhookFetch` covers proactive webhook telemetry. Other channels (`fallback`, `secondary_reviewer`, `file_preview`, `tool_call`, `log`) exist only via `attemptRemote` and have no real sink in this runtime. It is default-inactive unless env/owner state.
- Approval surfaces are not unified: DB `approvals` (`ApprovalService`, `/api/v1/approvals`) for the existing approval flow; `.state` approvals under `executionPolicyRuntime` (`/api/v1/v7/policy/approvals`); and egress approvals (`/api/v1/v7/egress/approvals`). They bind different digest shapes, have different expiry/consumption rules and do not reference one another.
- What this means: these are separate correctness layers, but they are not one policy authority. Audit/replay must reconstruct multiple decisions; tests must satisfy each layer independently; and a route not in the execution-policy call graph is still only as safe as its pre-existing gate and its flag defaults.

### 3.3 Integration queue pure core versus lifecycle integration adapter

- `integrationQueue.js` (2,023 lines, pure) owns target queues, writer leases/tokens, resource exclusivity, candidate validation, rebase/requeue and diagnostics. `lifecycleIntegration.js` (1,198) imports those functions and persists one `v7.lifecycle.integration.state` row; there is **no second queue implementation**. This is the correct composition pattern to copy.
- Real path is local only: no fetch/push/PR/CI; target repository must be an absolute local path and same history; target dirty worktree is refused; candidate built from the **verified attempt artifacts** and `collectCandidateBundle` checks every current workspace byte against recorded SHA-256 plus drift (untracked/changed files rejected). Target advance uses a disposable worktree + real allowed checks + CAS/ff-only only after combined checks pass.
- Remaining limits: synchronous checks hold a lease without a mid-check heartbeat, single process, no cross-process CAS beyond SQLite; no UI; no remote adapter; `lifecycleIntegration` is tightly coupled to lifecycle run shape and route wrappers live in `app.js`.

### 3.4 Context Manager, context prompt and context quality

- `contextManager.js` (1,484) is the authoritative state machine behind `v7ContextBackup` owner routes and `v7.context.state.v1` (23 routes; plus backup routes). `contextPrompt.js` (331) is the well-bounded read-only bridge: it re-reads the digest-checked persisted manager state, calls `ContextManager.restore().retrieve()`, and injects only approved/scoped/current entries at claim time; it writes no context state and stores no content in prompt metadata. This reuses the manager rather than duplicating storage.
- `contextQuality.js` (1,968, pure) is **not wired** to runtime/DB/HTTP/UI/prompt. It expects caller-supplied `contentHash`, `tokenEstimate`, retrieval token counts, trust and scope metadata; its trust vocabulary includes `low`, which `ContextManager` does not use (`untrusted/reviewed/trusted`). Its owner corrections are descriptors only (no apply helper, no approval/identity check), its report is in-memory and its digest is unkeyed. No runtime code computes the `contentHash`/`tokenEstimate` it would need, and no UI exists for it. It cannot tell what the runtime actually dispatched without new retrieval instrumentation.
- Result: two implemented surfaces plus one pure pending monitor, with no single `ContextFacade` that presents "entries → retrieval → injected content → quality issues → correction" as one authorized read model.

### 3.5 Readiness pure/runtime/UI

- Correct composition: `executionReadiness.js` owns 12 checks/statuses/remedies/recheck; `readinessRuntime.js` only wraps clock/collect/diff; `app.js` supplies live observations (effective createApp/env flags, hardware report, verified identity, leases/reservations, permissions, emergency-control state, backups/recovery rows). Routes are owner-only GET `/api/v1/v7/readiness` and POST `/recheck`; UI is an on-demand section inside Settings V7 Controls.
- Limits: the UI is not in composer/Mission Control/onboarding/Night Shift; recheck history is in-memory (one previous slot, lost on restart); effective flags are captured at boot; host/backup observations in live tests are fixtures; permissions are global `auto` unless a promptId is given; egress is optional in the pure policy; auth-unconfigured local mode leaves identity Blocked; no new enforcement action. It is a view, not an enforced gate.
- 7 flags are captured for readiness provenance (`SHALL_V7_HARDWARE_ENFORCEMENT`, `SHALL_V7_BUDGET_ENFORCEMENT`, `SHALL_V7_WATCHDOG_ADMISSION_BLOCK`, `SHALL_NIGHT_SHIFT_EXECUTOR`, `SHALL_V7_HARDWARE_UNLOAD`, `SHALL_V7_EGRESS_ENFORCEMENT`, `SHALL_V7_UNIFIED_SPENDING`); execution policy and qualification tick are not part of that provenance snapshot.

### 3.6 Qualification pure/runtime/UI

- Correct composition too: `qualificationRunner.js` owns six windows, ten cases, checkpoint/sleep/interruption accounting and build invalidation; `qualificationRuntime.js` owns durable `v7.qualification.state.v1` (outer + snapshot SHA-256), real-clock transitions, owner routes, explicit start and existing-timer tick; the UI is an on-demand Settings V7 Controls section. No second timer was added: auto-tick runs only inside the existing schedule tick when `SHALL_V7_QUALIFICATION_TICK=1` (default off). Persisted plans are owner-scoped synthetic/disposable; start recaptures readiness/flags; elapsed real days remain **0**.
- Limits: clocks are injected/trusted; build identity is owner-attested free text; **no runtime/qualification host sleep bridge** exists: `packaging/macos/native/ShallHost.swift` observes `NSWorkspace.willSleepNotification`/wake for the native quick-chat/recovery UI, but no code publishes those events to the runtime and `reportHostSleep`/`reportHostWake` have no production runtime callers. Qualification has only tick-silence gap analysis with `maxObservationGapMs`; a frozen clock or restart shorter than the gap can be counted as active; auto-tick default off; UI cannot toggle it; no plan delete/events; unkeyed SHA-256, single process; live E2E host/restore/auth are fixtures and a 30-minute fixture run equals 0.0208 days, not real qualification.

### 3.7 Scheduler/executor and direct execution paths

- One `DurablePromptScheduler` exists; schedules (`scheduleExecutor.wrapWorker`), Night Shift (`nightShiftExecutor.wrapWorker`) and lifecycle prompts all flow through `goalAwarePromptWorker` (`app.js` 7219–7389) and the same prompt worker. That is a strength; do not add a second queue.
- The worker closure currently braids: goal blockers → lifecycle admission → watchdog admission → execution-policy claim → legacy-or-unified budget reserve → goal `claimDispatch` → execution-policy pre-dispatch → inner worker, then inside the inner worker the legacy classification guard and per-destination final execution-policy gate (plus egress behind the wrapped executor/provider). A normal attempt therefore passes many independently-coded gates; only budget uses an explicit either/or branch.
- A second execution path exists: direct `POST /api/v1/execute/:workItemId` calls `executor.dispatch` directly (not the prompt scheduler). It is egress-wrapped through `v7Egress.wrapExecutor`, but it does not call the execution-policy runtime or the spending runtime. Other direct action surfaces (plugins, repairs, capture) are not in that policy call graph. A target composition must enumerate and cover these paths or explicitly refuse the uncovered action.

### 3.8 Mobile transport and authentication

- `remoteMobile.js` (770) + `v7RemoteRuntime.js` (1,145) + phone PWA `remote-mobile/app.js` (807); `/api/v1/remote-control/*` (24 routes) for the owner desktop API and `/api/v1/remote-mobile/*` (15 routes) for the paired phone. Transport is same-origin HTTP over loopback/LAN (`same-origin-http-loopback-lan`); no TLS termination, relay, TURN, WebSocket/SSE stream, push provider or verified off-LAN path. The phone polls.
- Auth: the owner session cookie is never consulted on phone routes; a per-device bearer credential is resolved through the replayed credential map and validated by the pure remote service on every request; pairing uses a single-use challenge; the raw credential is delivered once through a short-lived claim-session token (only its SHA-256 is persisted); the in-memory delivery envelope is lost on restart (fail closed, re-pair). The deterministic replay seed is a 0600 file; raw credentials/tokens are not journaled. This is thoughtful but is a **second auth path** beside the central owner gate, and remote-control mode has no host sleep/wake presence model. Mobile execute coverage is only the prompt path that reaches the shared prompt admission code.

### 3.9 Plugin health

- 40 `CATALOG_ENTRIES`; 7 `LOCAL_IDS` in `packages/shall-plugins/src/adapters.js` (git, playwright, sqlite, docker, kubernetes, blender, ollama); the V7.1 register records only **5/40 live-verified**. Status is split across `/api/v1/plugins/catalog`, `/plugins/adapters/status`, `/plugins/connections/status`, installed `/plugins`, and `/plugins/:id/events`; there is no single Plugin Health read model or UI that joins account/scopes/last success/latest redacted failure/independent verification per integration. P1-06 remains Pending; the catalog/adapter split is a good input but is not the Health Center.

### 3.10 UI information architecture

- `sidebarModel.js` has 11 groups: brand, context, modes, quickActions, **work**, pinned, projects, recents, modeViews, **tools**, account. Work items are Goals, Queue, Backlog, Progress, Needs action; Tool items are Agents & Models, Plugins, Automations, Knowledge, Artifacts. It has no `My Work`, `Resources`, or `History` labels/groups from the directive, no sidebar Schedules/Completed/Trash/Library, and Mission Control is still a **Settings destination** (`v7-mission`). `VIEW_META` has 47 views, including the three modes and many legacy destinations.
- New V7.1 UI is mostly appended to Settings: V7 Controls currently has sections for runtime overview, budget, hardware, watchdog, enforcement, readiness and qualification; V7 Data, V7 Mission, Schedules, Remote Control and Routing are separate Settings destinations. Policy and egress have no UI. The directive's permanent task-oriented IA has not landed. `v3-client.js` remains the only place that renders these; pure `sidebarModel` and `experienceRoute` are underused seams.

### 3.11 Host sleep and release provenance

- **Host sleep:** the native host (`packaging/macos/native/ShallHost.swift`, around lines 2948–2972) does observe `NSWorkspace.willSleepNotification`/`NSWorkspace.didWakeNotification` for quick-chat and recovery UI, but there is no bridge from that observation to the local runtime: no `reportHostSleep`/`reportHostWake` callers in `apps/local-runtime/src`, no readiness host-sleep fact. Qualification has only after-the-fact gap observation. A suspended macOS host during a qualification window therefore records an interruption only if the gap exceeds the configured threshold, and a restart below the threshold can be misread as active time. This is a missing port (reusing the existing native observer is the cheapest path), not a UI polish item.
- **Release provenance:** `/api/v1/runtime/diagnostics` exists with version/database/identity diagnostics, but the v7 release claims (installed vs running vs available vs tested commit, build channel, artifact SHA-256, DB version, effective flags, signing state) are not a single owner-visible read model. Packaged artifacts/opt-in evidence are attributed to older commits (**`1efe84b`** final artifacts/sweep, **`4ff938aa`** final DMG report, plus older `v7-perf-targets` at `4ed7b055` and overnight exercise at `3e76ef5`); all predate the 47 commits to `bba100e`. The current tree has not been rebuilt into the packaged app. A green source test suite is not installed-app or release provenance proof.

## 4. Architectural risks (ranked)

| Rank | Risk | Evidence at `bba100e` | Why it matters |
|---|---|---|---|
| 1 | Monolith still owns all routes and browser views | `app.js` 17,944 lines / 875 routes; `v3-client.js` 23,565 lines; 52.2% of top-level runtime lines; 47 client views | Every new slice grows two conflict hotspots; no isolated ownership or per-domain test surface; review/diff risk and merge contention |
| 2 | Parallel budget authorities | two `BudgetLedger` roots in `v7.runtime.state.v1` vs `v7.spending.state.v1`; mutually exclusive prompt branch; legacy routes still live | Owner can set a cap that no one enforces; status/receipts cannot reconcile; double or missing holds possible across paths |
| 3 | Overlapping policy/egress/classification/approval gates | executionPolicy 2,537 lines (pure+runtime), egress 2,084, inline auth gate 1,383, `guardAiRequest`, Night Shift controller, `ApprovalService` + 2 KV approval stores | Hard to prove one effective decision; stale/revoked grant can be blocked by one layer and assumed by another; divergent classifications and approval expiry/consumption |
| 4 | Flag-only protections | 14 default-off switches; fresh runtime protects nothing | "Enabled" is an installed-setting fact, not a default; unattended safety can vanish without a test failing |
| 5 | Uncovered execution boundaries | direct `/api/v1/execute`, plugin/tool/repair/capture, Night Shift non-prompt, and Night Shift prompt unattended marker/boundary missing from execution policy; egress only 3 real sinks | A side effect can bypass the new policy or be treated as a supervised agent prompt; claims overstate coverage |
| 6 | Local-git-only integration | `lifecycleIntegration` only local path, sync checks, no remote/PR/CI, no mid-check heartbeat | Cannot deliver cross-repo/remote targets; no stale-writer detection during long checks; owner still does delivery manually |
| 7 | Fixture evidence mistaken for real-provider proof | lifecycle/real-evidence tests use deterministic fake local model/reviewer and temp SQLite; the 46 opt-in/optional probes are skipped by default; live E2E JSONs lack tested commit/artifact hash | Passing tests cannot certify P0-06 real agents or P0-12 elapsed/wall-time qualification; false confidence |
| 8 | Missing host sleep bridge and build provenance | native NSWorkspace sleep observer exists only for quick-chat/recovery; no runtime bridge to `reportHostSleep`/`reportHostWake`; qualification clocks injected; buildId owner-attested; artifacts at `1efe84b` not `bba100e` | Silent active-time overcount and no defensible answer to "what exact build ran?"; 14-day qualification cannot be trusted yet |
| 9 | Persistence fragmentation | 15 `v7.*` KV rows + seed file; unkeyed SHA-256 per module; single-process writes; no cross-module transaction | Inconsistent crash points/replay, no atomic operation+reservation+egress commit, key-owner confusion and growth |
| 10 | UI IA is not the target experience | Settings V7 cards; sidebar 11 legacy groups; no My Work/Resources/History; Mission Control in Settings | Owner journeys still require developer diagnostics; feature discoverability and a11y/localization remain unreviewed |
| 11 | Context Quality is not a live pipeline | `contextQuality` pure only; trust vocab mismatch; needs hashes/tokens/retrieval metadata not stored or computed | Wiring it naively would produce caller-trusted, incomplete reports; owner corrections have no mutation path |
| 12 | Plugin health is fragmented | 40 catalog / 7 local ids / 5 live verified; no unified read model | Cannot distinguish installed from verified or show a scoped last success/failure; P1-06 cannot be claimed |

## 5. Target modular monolith

Keep one deployable local process, one SQLite store, one Hono entry point, one `DurablePromptScheduler` and the current route URLs. Split by **use case and public contract**, not by copying files or creating a second store. The target is a dependency-inward monolith:

```
transport (Hono routes, phone PWA, CLI)
   -> use cases (queue, goals, lifecycle, mission, settings, integrations, studio)
        -> boundary facade (policy + spending + egress composition only)
             -> pure domain cores (executionPolicy, egressPolicy, spendingAuthority, readiness, queue, qualification)
        -> ports (PromptSchedulerPort, Repository/Store, Clock/HostSleepPort, ProviderPort, IntegrationPort)
             -> adapters (SQLite, DurablePromptScheduler, local git, Ollama/provider CLI, HTTP, filesystem)
```

### 5.1 Module contracts (normative shape)

All mutating boundaries accept an immutable `OperationEnvelope` and return a structured result; unknown/missing facts fail closed. Use JSDoc/type-shipping interfaces on the existing JavaScript stack plus runtime schema checks at transport boundaries (no new framework needed).

- **`core/contracts.js`** — shared typedefs/schema validators:
  - `OperationEnvelope`: `operationId`, `correlationId`, `attempt`, `principalId`, `accountId`, `workspaceId`, `projectId`, `deviceId?`, `action`, `dataClassification`, `destination:{id, locality, providerId?}`, `toolClaims[]`, `resourceClaims[]`, `cost:{basis, ceilingMinor?, currency?}`, `approvalRefs[]`, `unattended`, `deadline`, `operationDigest` (immutable; computed once).
  - `PolicyDecision`: `{decision:'allow'|'requires_approval'|'deny', code, reasons[], obligations[], operationId, operationDigest}`.
  - `Reservation`: `{reservationId, scopePath, ceilingMinor, currency, status:'reserved'|'settled'|'released'|'unknown'}`.
  - `EgressDecision`: `{decision:'allow'|'deny', classification, destination, channels[], approvalRef?, ledgerId, code?}`.
  - `UseCaseResult`: `{ok:true,data} | {ok:false,error:{code,message,retryable,details?}}`.
- **`modules/executionBoundary/index.js`** — the **only** runtime caller of policy, spending and egress cores. It composes existing pure cores; it does not reimplement any rule:
  - `admit(envelope) -> PolicyDecision` (state-changing authorization + role/workspace/action checks; no side effect, no reservation)
  - `claim(envelope) -> {decision, reservation?}` (fresh facts: revocation, account switch, expiry; then atomically reserve upper bound once)
  - `authorizeSideEffect(envelope, sink) -> {decision, egress?, approvalConsumed?}` (exact digest; same classification/destination/destination provider used by policy and egress; checks egress approval and consumes policy approval once)
  - `settle(envelope, receipt) -> {reconciled, reservationStatus, egressLedgerId?}` (measured/estimated/included/unpriced/unknown with unknown never zero)
  - It writes a content-free decision journal record (`operationId`, phase, digest, decision, code, at) and refuses to boot in an undefined order.
- **`modules/executionBoundary/classification.js`** — one `resolveEffectiveClassification(operation)` using existing `classifyContent` + declared source metadata/attachments/context/requirements/quarantine rules. Execution policy and egress receive the same value and destination from this one snapshot; unknown fails closed.
- **`modules/policy/index.js`** (facade over the existing `executionPolicyRuntime`/`executionPolicy`, plus adapter calls to `PrincipalAuthorizationService` where reads/ownership need it): `decide(envelope, phase)`, `createGrant/revoke/approve`, `status()`. Approval IDs live in **one policy approval store**; egress and spend reference `approvalRef`/`operationDigest` rather than inventing expiry/consumption.
- **`modules/spending/index.js`** (facade over `spendingAuthority`/`spendingRuntime`): `reserve(envelope, estimate)`, `reconcile(reservationId, receipt)`, `release(reservationId, reason)`, `list()`, `migrateLegacyBudget(preview)`. One authority root/one active state row; legacy routes become read-only or redirect after an explicit migration. Session/child scopes derive only through the authority's hierarchy.
- **`modules/egress/index.js`** (facade over `egressPolicy`/`egressRuntime`): `authorize(envelope, {channel,destination})`, `recordReceipt(ref, receipt)`, `approve/revoke`, `ledger()`. It never resolves its own classification independent of `executionBoundary/classification`.
- **`modules/queue/`** — pure-ish `QueueUseCase` contract: `submit(input, actor) -> {promptId, status}`, `list(query, actor)`, `get(id, actor)`, `edit(id, patch, actor)`, `cancel(id, reason, actor)`, `retry(id, actor)`, `sendNow(id, actor)`; repository port behind it. It owns the prompt lifecycle rows and their event/step projection; no Hono `Context`, no `fetch`, no direct access to Goals tables.
- **`modules/goals/`** — `GoalsUseCase`: `create`, `revise`, `plans`, `authorize`, `claimDispatch(goalId,promptRunId,kind)`, `recordOutcome`; owns goal criteria/rounds, calls Queue via an explicit port for prompt lookups. No cross-domain SQL writes.
- **`modules/lifecycle/index.js`** — `LifecycleOrchestrator`: `createRun`, `editPlan`, `authorize`, `admitClaim`, `beginAttempt`, `recordResult`, `beginReview`, `recordReview`, `readyForIntegration`, `stop`, `resumePreview`, `resume`; durable state machine and event append; calls `PromptSchedulerPort` (the existing scheduler), never creates one; calls the boundary facade for review/worker operations; hands off via `IntegrationPort`.
- **`modules/integration/index.js`** — `IntegrationPort`: `status(runId)`, `enqueue(runId, target, actor)`, `integrate(runId, actor)`, `heartbeat(candidate, token)`, `requeue`, `reject`. Local adapter wraps the existing pure `integrationQueue` + git; it owns all `spawnSync`/git/worktree code. Future remote adapters implement the same port; lifecycle has no git imports. Queue state remains the pure queue schema; async checks get heartbeats.
- **`modules/context/index.js`** — `ContextFacade`: `list/create/approve/edit/revoke` (delegates to `ContextManager`), `retrieveForPrompt(scope, destination, now)` (claim-time snapshot, approved-only rejection), `qualityReport(scope)` (projected from the same state, with actual content hashes/token estimates stored at write time and retrieval ids recorded), `applyCorrection(descriptor, actor)` (calls ContextManager only with owner authorization). One vocabulary adapter maps quality trust/status to ContextManager's vocabulary. No auto-apply from the monitor.
- **`modules/readiness/index.js`** — pure evaluator stays source of truth; runtime `ReadinessService` collects observations once, persists a short history/snapshot ring if needed, and exposes `current(query)` and `recheck()`. UI/other surfaces consume the same service; it never mutates or enforces.
- **`modules/qualification/index.js`** — pure runner stays source of truth; runtime owns durable plans/snapshots, tick and the new `HostSleepPort` observations; no trusted client clocks/build IDs; display elapsed as **observed real days**, never fixture arithmetic.
- **`modules/mobile/index.js`** — split `MobileAuthService` (bearer/claim verification), `MobileTransport` (same-origin LAN initially), `MobileCommandService` (calls QueueUseCase, not app route internals). Device scope checks build an `OperationEnvelope`, then use the same boundary facade. Transport capability (relay/TLS) is an adapter decision and remains explicitly not qualified until tested.
- **`modules/plugins/index.js`** — `PluginHealthProjector`: joins catalog (40), installed registry, adapter status, connection status and last redacted operation; returns one row per catalog id with `available/enabled/connected/verified/limited_access/authentication_expired/configuration_required/unavailable` plus account/scopes/lastSuccess/latestFailure/remedy. A provider-scoped read, not a new store. P1-06 UI consumes it.
- **UI domain modules** — `apps/local-runtime/src/ui/<domain>.js` export `mount(container, ctx)` / `unmount()` and use injected `api`, `state`, `i18n`; loaded with dynamic `import()` from a thin route registry. First modules: `ui/queue.js`, `ui/goals.js`, `ui/readiness.js`, `ui/qualification.js`, `ui/mission.js`; shared controls/design tokens move to `ui/designSystem/`. `v3-client.js` keeps boot, route parsing, shell and global error/toast policy only. Existing pure `sidebarModel`/`experienceRoute` remain the single navigation/IA source.
- **Game Studio lazy adapters** — `modules/gameStudio/adapters/` define `EngineAdapter` (`id`, `detect()`, `open(project)`, `build(project)`, `preview`, `dispose()`), `AssetAdapter`, `QaAdapter`, `BuildAdapter`. Register them through dynamic `import()` only when the Game Studio route is active; remove the eager `GameStudioService` import from the monolithic `app.js` import list and avoid loading game-specific code from the package index on Chat/Code boot. Adapter contracts are engine-neutral; no native parity claim until engine-specific evidence exists.

### 5.2 Boundary order (single, normative)

1. **Transport auth only.** Central session/device/host/origin checks and `PrincipalAuthorizationService` establish the verified actor and resource read/write scope. Build an immutable `OperationEnvelope`; do not persist or dispatch yet. Unknown identity/permission/classification → deny.
2. **Admission.** `executionBoundary.admit(envelope)` → policy checks with fresh DB facts; return allow/requires-approval/deny with a stable reason and digest. Persist the durable intent (goal/queue/lifecycle record with correlationId, attempt, lease, deadline) only after admission; `requires_approval` persists a waiting record without reserving money or dispatching.
3. **Claim.** The existing `DurablePromptScheduler` claims the attempt. Immediately re-run policy claim checks (revoked grant, account switch, expiry), then reserve the bounded spend **once** through `spending` (a single authority) before consuming goal rounds or invoking a model. Denial returns to `waiting`/`blocked` with no side effect. A retry attempt gets a new envelope attempt but the same correlationId.
4. **Immediately before the side effect.** Re-check policy with fresh facts, resolve the single effective classification/destination snapshot, then call egress `authorize` for the exact outgoing digest/channel/destination. Consume one exact approval once; if any layer denies, write no provider/tool/file effect, mark the step blocked with reason, and release the reservation. The same order applies to local chat/coding, provider CLI/retry, review, direct `/execute`, Night Shift, mobile submissions and any future tool/plugin sink.
5. **Execute and receipt.** Adapter invocation (provider/tool/git/HTTP) returns an objective receipt: actual usage, artifacts with SHA-256, exit/status, redacted output. `executionBoundary.settle` reconciles actual vs reserved upper bound, records egress ledger by content-free reference and persists sequence/attempt/lease outcome. Unknown usage stays `unknown` and blocks paid/subscription reservations in overlapping scopes.
6. **Review and correction.** The lifecycle orchestrator creates a distinct review envelope with a reviewer identity distinct from the worker and a clean context, predeclared criteria and negative controls. Review is another boundary-checked operation; bounded corrections loop with attempt/limit; only verified evidence can mark criteria met.
7. **Integration.** Only after `ready_for_integration`, the lifecycle orchestrator calls `IntegrationPort.enqueue`; local adapter owns writer lease, exact candidate build, checks, CAS/ff-only target update and read-back `verifiedRefSha`. Base drift requeues; stale token/expired lease is refused; never touch dirty owner worktrees.
8. **Delivery and stop.** A delivered record is written only after read-back matches. Pause/drain/cancel/emergency stop is a separate barrier: revoke future claims first, request supported cancellations, collect acknowledgements, reconcile pending writes; do not show `Stopped` while effects are unresolved.

The order is intentionally policy → durable intent → claim → spend → side-effect policy+egress → receipt/reconcile → review → integration. It gives one place to audit why an effect happened and one place to stop it.

### 5.3 Dependency and contract enforcement (measurable)

- Use-case and domain modules never import `hono`/`Context`, never read `c.req` and never write another domain's table (test scans imports and SQL).
- Only `modules/executionBoundary` imports `executionPolicyRuntime`, `egressRuntime` or `spendingRuntime`. UI modules import only their API client and design system; they never import `app.js` or another UI module's internals.
- No package index re-export that makes Game Studio or other heavy engines execute during Chat/Code boot; lazy imports are traced in a test.
- Runtime schema validation at each public boundary; structured error codes (`{code,message,retryable,details}`) and stable response shapes; parity tests for each extraction.
- Every new or changed persisted record has an owner, version, restore path, tamper/reconciliation behavior and rollback note. Prefer one operation journal/transaction and derive module views from it rather than adding a new KV row per concern.
- Default safety is not a flag: a fresh install with no env variables must still enforce local-only egress for unknown classification, refuse unattended paid/unpriced work without required protections, and refuse remote operations without an explicit permit. Opt-in flags may enable experimental capabilities, not disable baseline protections. Any kill switch must fail closed.

## 6. Dependency-ordered corrective roadmap

Summary order (no step may claim done while a dependency is open):

| Step | Priority | Depends on | Scope | Primary exit gate | Rollback |
|---|---|---|---|---|---|
| P0-1 | P0 | P0-2 baseline | Characterization + **Queue/Goals use-case extraction first** | Parity + thin routes + line/structure reduction | Revert refactor commit; no schema change |
| P0-2 | P0 | P0-1 | **One execution boundary facade** over policy/spending/egress, safe defaults, full boundary coverage | One decision/reservation per phase; negative sink tests; all paths covered | Revert facade wiring; boot denies rather than falls back to legacy allow |
| P0-3 | P0 | P0-2 | **Lifecycle orchestrator over existing scheduler** | Crash/restart/idempotency/independent-review tests pass; only scheduler claims | Re-point routes to old runtime; keep `v7.lifecycle.run.*` schema |
| P0-4 | P0 | P0-3 | **IntegrationPort + local git adapter**; heartbeat/requeue | Stale token/base drift/joint-failure/workspace-drift tests pass; no git outside adapter | Revert adapter wrapper; queue state schema unchanged |
| P0-5 | P0 | P0-2/3/4 | Host sleep port + release provenance + evidence staleness metadata | Fake sleep/restart/clocks; packaged exact-SHA smoke; About/Diagnostics exact fields | Read-only provenance; fallback to Unknown/no active time |
| P1-1 | P1 | P0-1/2 | **UI domain modules + directive IA**; Mission Control out of Settings | 3 modes; 47 routes preserved; lazy-load/size/a11y snapshots | Revert per-view mapping; same deep links |
| P1-2 | P1 | P1-1, P0-2 | ContextFacade + Context Quality wiring/UI corrections | Real persisted entries/retrieval metadata; owner correction via ContextManager only | Descriptors read-only; revert UI; no auto-apply |
| P1-3 | P1 | P1-1 | Plugin Health Center, mobile daily companion, routing scorecards surface | 40 catalog rows; states from real adapters/connections; real phone/LAN evidence separate | Read-only projections / revert UI |
| P2-1 | P2 | P0/1 boundaries stable | **Game Studio lazy adapters** | Chat/Code boot imports zero game engine code; engine-specific playable proof only | Keep web/Godot path as default adapter; disable new adapter |
| P3-1 | P3 | P0–P2 evidence | Edition/organization/licensing/trust readiness matrix & capability gates | Every edition claim tested or marked unavailable; no paid infra enabled | Config/docs rollback; no production launch |

### P0-1 — Characterize, then extract Queue and Goals use cases first

- Capture current request/response/status/DB rows/events for the 21 prompt routes and 22 goal routes in temporary SQLite (existing harness style); add negative characterization for auth failures, waiting/blocked states and goal round consumption. Write the tests before moving code; record baseline line count and branch.
- Introduce `modules/queue` and `modules/goals` with the contracts above; route handlers become thin transport adapters that call them. Move SQL into repositories/ports; use explicit calls for queue↔goals reads; no shared-table writes.
- **Measurable exit:** (a) all existing queue/goal tests plus new characterization tests pass unchanged and on the moved code; (b) `app.js` is < 16,500 lines (at least 1,444 net lines removed from the current 17,944) and no new single module exceeds 1,200 lines; (c) a static test finds 0 `c.req`, `Hono`, `fetch` or SQL `db.prepare` calls inside the new use-case modules; (d) 0 imports of `app.js` and 0 cycles; (e) one commit per domain with a recorded before/after route manifest.
- **Rollback:** pure refactor with unchanged SQLite schema and HTTP contract; revert the commit(s). Do not keep dual code paths or a feature flag that can silently select the old implementation.

### P0-2 — One execution boundary facade (policy + spending + egress)

- Add `modules/executionBoundary` with the single envelope/decision/reservation contracts; fold the prompt worker's inline chain and per-destination final gates into its `admit` → `claim` → `authorizeSideEffect` → `settle` calls. Route direct `/api/v1/execute`, Night Shift prompts/non-prompt actions, mobile submissions, plugin/tool state changes and any existing webhook/repair/capture effect through the same calls or explicitly refuse those routes until covered.
- Resolve one effective classification/destination snapshot; execution policy and egress consume it. Use one approval lookup/consumption per operation (legacy `ApprovalService` may remain the UI/request store but the boundary must hold the single authoritative `approvalRef`). Pick one budget authority: best is to make `spendingAuthority` the active root, redirect/disable legacy `/v7/budget` mutations after an explicit migration preview, and ensure Night Shift, retries, reviews and tools share it. Mark Night Shift prompts `unattended:true` and `boundary:'night_shift'`.
- Make the protection defaults safe: with no env flags and a fresh DB, unknown-classification remote egress is blocked, unattended paid/unpriced work is blocked unless required protections and explicit permission are present; do not rely on a new default-off flag.
- **Measurable exit tests:** (a) a single synthetic attempt produces exactly one decision per phase, one reservation, one egress record, one receipt; (b) deny at admit, claim, side-effect recheck and egress respectively leaves the controlled sink untouched and no provider invocation; (c) 20 synthetic classification cases yield identical effective class in execution policy and egress; (d) revoked queued grant/account switch blocks the next claim; approval is consumed once and exact-digest stale approvals fail; (e) concurrent final-allocation test allows one dispatch and never double-reserves; (f) Night Shift ask prompt and direct `/execute` are evaluated in the matrix; (g) static boundary test shows only `modules/executionBoundary` imports the three runtime modules; (h) old budget routes cannot create a second cap; (i) fresh-install safety test passes without `SHALL_V7_*` flags. Re-run all `v7-p003`, `v7-p004`, `v7-p011`, `v7-runtime-enforcement`, `v7-mobile-*`, `v7-nightshift-execution` tests.
- **Rollback:** facade is a thin composition over existing cores; revert wiring to previous commit. If facade initialization fails, boot should fail closed, not dispatch through the old permissive path. No data migration until the single-ledger migration has its own preview/rollback.

### P0-3 — Lifecycle orchestrator over the existing scheduler

- Split `lifecycleRuntime.js` into a pure-ish state machine/orchestrator (`modules/lifecycle/*`) with explicit commands, events and a `PromptSchedulerPort`; keep `DurablePromptScheduler` as the only queue. Make lifecycle attempts create `OperationEnvelope`s that use P0-2 for worker and review operations. Persist correlationId, attempt, lease owner, event sequence and deadline per transition; add stop/resume barrier states (P0-09).
- **Measurable exit:** current `v7-p001-lifecycle`, `v7-p001-real-evidence` and `v7-p001-integration` tests pass; new fault-injection test restarts after every persistent transition and observes exactly one dispatch (0 duplicates); stale lease/second Run is rejected; review uses a distinct identity and clean context and cannot be satisfied by the worker's own claims; every emitted event carries sequence + correlation; no lifecycle code directly inserts prompt rows or imports scheduler internals.
- **Rollback:** keep `v7.lifecycle.run.*` document version compatible; re-point route handlers to the previous runtime; no data rewrite. Review/phase changes are additive.

### P0-4 — Integration queue local adapter

- Keep the pure integration queue. Formalize `IntegrationPort` and move all git/worktree/check/subprocess code into `modules/integration/localGitAdapter.js`; lifecycle only calls the port. Add an async check worker or at minimum periodic heartbeat and lease extension during checks; record candidate source hashes/missing artifact checks before enqueue; preserve current workspace-drift rejection.
- **Measurable exit:** existing `v7-p001-integration`, pure `integrationQueue`, and `v7-p001-lifecycle` tests pass; add concurrent enqueue (one writer), stale token, base moved during checks (requeue), exact combined-check failure (both individually green cannot advance), dirty target, crash-mid-check/resume, and read-back target SHA equal to candidate SHA; static test shows no `spawn`/`git` in lifecycle/use-case modules. Integration must remain local-path only and say so.
- **Rollback:** port wrapper can delegate to today's `lifecycleIntegration` implementation; queue state key/schema unchanged; ref updates are CAS/ff-only so revert does not rewrite target history.

### P0-5 — Host sleep bridge, release provenance and evidence invalidation

- Add a small `HostSleepPort` to the runtime composition: reuse the existing macOS `NSWorkspace.willSleepNotification`/`didWakeNotification` observer in `packaging/macos/native/ShallHost.swift` (currently quick-chat/recovery only) via an authenticated local event or host helper that feeds `qualificationRuntime` and readiness; add mono time plus wall-difference cross-check. If the bridge is absent, qualification must mark sleep/active accounting **Unknown** or interrupt/checkpoint it rather than assume active.
- Add a release read model/build manifest: commit, build channel, artifact SHA-256, signing/notarization state, DB migration level, effective flags and installed-vs-running-vs-tested version; surface it in About/Diagnostics. Rebuild the packaged app at the integrated SHA; current source at `bba100e` is not in the old `1efe84b` artifact.
- **Measurable exit:** fake host-sleep event and restart tests prove sleep time is not active and a frozen/rolled-back clock is detected; qualification still reports 0 real days honestly; `v64-package*`/packaged smoke on the exact built artifact reports the same commit/hash the source manifest declares; About/Diagnostics shows a mismatch instead of a green check when installed ≠ tested; opt-in sweep writes `testedCommit`/`artifactSha256` into every result.
- **Rollback:** provenance is read-only; if host bridge fails, fall back to explicit Unknown/interrupted state and no active-time credit. Reverting the observer leaves the conservative gap behavior.

### P1-1 — UI domain modules and the directive IA

- Use `sidebarModel.js`/`experienceRoute.js` as the navigation source, remap groups to **Brand, Context, Modes, Quick actions, My Work, Resources, History, Footer** with exactly three primary modes/tabs; preserve every existing view id/deep link via a route alias manifest. Move Mission Control, Queue, Goals, Readiness, Qualification, Schedules first into `ui/*` modules mounted lazily by route; then remaining Settings/sections. Shared design tokens and controls live in `ui/designSystem`.
- **Measurable exit:** all 47 existing `VIEW_META` destinations have a reachable mapped destination (test fails on orphans); Chat/Code/Game Studio remain the only three primary tabs; domain modules load only for their route (module-load trace); `v3-client.js` < 21,000 lines after first 3 modules and < 12,000 at P1 exit, with every module < 1,000 lines and no cycles; existing `v7-*-ui.test.js` pass; screenshots light/dark, en/ar, 390/720/1200; keyboard/focus/a11y matrix passes. Settings contains preferences only; Readiness links from composer/Mission/onboarding/Night Shift.
- **Rollback:** keep the current renderer reachable through the route adapter for only the migration window; no duplicate state stores, then delete the old path at the final commit. Revert per-domain module with the same URLs.

### P1-2 — ContextFacade and Context Quality wiring

- Project persisted `v7.context.state.v1` entries into the quality monitor; compute/store `contentHash`/`tokenEstimate` at write time and record retrieval ids/scopes/token counts; normalize trust/status vocabulary; expose owner UI in the Context/Library surface; map correction descriptors through existing Context Manager methods with owner authorization (no auto-apply). Add a content-free audit record.
- **Measurable exit:** a synthetic set of current/expired/revoked/stale/contradictory/duplicate entries yields the expected issues; deleted/revoked entries never re-enter retrieval; applying a correction changes the real Context Manager state and audit; prompt injection never includes non-approved scope; no content copied into a quality audit; UI shows source, freshness, scope and remedy. Tests cover `contextManager`, `contextQuality`, `v7-context-prompt`, `v7-context-backup-*` and new adapter tests.
- **Rollback:** monitor and correction UI read-only until apply path is enabled; revert route/UI; user context state untouched.

### P1-3 — Plugin Health Center, mobile companion, routing scorecards

- Plugin Health: one projection over the 40-entry catalog + adapter/connection/event data, all eight directive states, per-integration account/scopes/last success/latest redacted failure/remedy, independent/live verification columns. Priority live proof waves as in P1-06; never green from a fixture. Exit: all 40 rows account for state; five local verified ones have real scoped action receipts; non-live entries show config/expired/unavailable honestly; rollback is a read-only view.
- Mobile: move phone routes onto `MobileCommandService` → QueueUseCase and boundary facade; Home/Chat/Activity/Approvals/Account plus emergency stop; show queued/received/waiting/executed/uncertain and last sync; same identity/scope rules as policy. Exit: real device, same-LAN and off-LAN tests per platform; revoked device and stale confirmations fail; host sleep shows Unknown/reconnect; no new transport claims until measured. Rollback adapter to existing local-only transport; device revocation remains immediate.
- Routing scorecards: wire only after lifecycle evidence has real verified outcomes; observation mode first, manual override/rollback, never on sensitive/production work without authorization. Exit: held-out synthetic workload comparison with independently verified outcomes, sample/freshness/cost-per-verified-outcome, regression rollback. Rollback to existing deterministic routing policy.

### P2-1 — Game Studio lazy adapters

- Remove game-specific imports/service construction from Chat/Code boot; load per-engine adapters via dynamic `import()` only when Game Studio is active; define engine, asset, QA and build ports; keep current Godot/web path as the built-in adapter; record toolchain/version/license provenance.
- **Measurable exit:** module-load trace for a Chat or Code server session imports zero `gameStudio`/engine adapter modules and starts no engine process; selecting Game Studio lazily imports only the requested adapter and disposing releases its resources; adapter contract tests run per engine; Godot/Unity/Unreal parity is claimed only after independent engine-specific playable evidence (not from web wrappers). Existing game tests pass unchanged.
- **Rollback:** current web/Godot path stays as fallback adapter; disable new adapter from the registry; no user data migration.

### P3-1 — Product readiness and editions

- Build the edition/organization/licensing/entitlement/diagnostics/portability gap matrix on top of the now-explicit workspace/account boundaries; add tests for any reusable capability gates (role/account isolation, export/delete, diagnostics provenance). No paid infrastructure, paywall or commercial launch without a separate owner decision. Exit: every matrix row has code/test/evidence or an explicit unavailable/owner-gated label; rollback docs/config only.

## 7. Reopened or stale evidence and tests to rerun on the integrated build

### 7.1 Reopen now

| Evidence/claim | Problem | Required action |
|---|---|---|
| CP-319 baseline counts vs w281 counts vs measured run | `2687/2641/0/46` vs `2693/2647/0/46` vs **2700/2654/0/46** at `bba100e` | Treat old totals as stale; rerun both commands on the integrated build, publish command/commit/log/duration; explain any test-count change |
| `reports/evidence/v7-final-optin-sweep-1efe-2026-12-22.json`, `v7-final-artifacts-1efe-2026-12-22.json`, `v7-final-dmg-2026-12-22.json`, `v7-final-windows-2026-12-22.json`, `v7-exact-tip-*` | built/observed at older commits (`1efe84b` sweep/artifacts, `4ff938aa` for the final DMG report, older perf/overnight at `4ed7b055`/`3e76ef5`), before the 47 commits to `bba100e`; current source not in installed artifact | Rebuild at the integrated SHA; repeat packaged-app launch/provenance/opt-in gates; do not cite as current installed-app proof |
| Live UI evidence: `v7-controls-ui-live-e2e.json`, `v7-p007-readiness-live-e2e.json`, `v7-p012-qualification-ui-live-e2e.json`, `v7-mobile-transport-live-e2e.json`, `v7-mobile-commands-live-e2e.json` and the other `v7-*-live-e2e.json` files | JSON records have timestamps/browser/runtime fixtures but no tested commit or artifact hash; generated before current merges; the default suite skips the 46 opt-in/optional probes (including these live suites) | Rerun with their env flags from the integrated commit with `testedCommit`/`artifactSha256` recorded; attach screenshots/log |
| `v7-p001-*` lifecycle/evidence documents and their fixture tests | deterministic fake local model/reviewer, temp SQLite and deterministic commands; no real external provider/independent LLM | Rerun on integrated build, then keep P0-06 Partial until real provider/identity receipts exist; never describe fixtures as real agents |
| `v7-p012-qualification-*` / UI evidence | clocks injected (`v7Now`) or fake; 0 real wall days; no host sleep bridge; buildId owner-attested | Reopen only after real host-sleep bridge; report real wall/active/sleep/intervention days honestly; fixture 30m = 0.0208 days is not qualification |
| `v7-optin-sweep-2026-12-22.json`, `v7-stress-*`, `v7-overnight-exercise-2026-12-22.json`, `v7-perf-targets-2026-12-22.json` | older commits and/or synthetic/opt-in; not run by default `npm test` | Re-run only after the integration/architecture steps; tag each receipt with commit/build and tier |
| Status of P0-02 in register | still Pending while new modules added; counts/claims not updated with this assessment | Set P0-02 to in-progress only when P0-1 begins; require measured exit gates before any Done |

### 7.2 Tests to rerun on the integrated build

- **Baseline commands:** `npm test --workspace @shall/local-runtime` and `npm test` (record whole numbers and per-workspace counts; note the `v64-app-bundle-updater` report side effect and restore it).
- **Pure cores:** `packages/shall-product/test/`: `executionPolicy.test.js`, `spendingAuthority.test.js`, `budgetLedger.test.js`, `egressPolicy.test.js`, `executionReadiness.test.js`, `integrationQueue.test.js`, `contextManager.test.js`, `contextQuality.test.js`, `qualificationRunner.test.js`, `adaptiveRoutingScorecards.test.js`.
- **Runtime/integration module tests (local-runtime):** `v7-context-prompt.test.js`, `v7-p001-lifecycle.test.js`, `v7-p001-real-evidence.test.js`, `v7-p001-integration.test.js`, `v7-p003-policy-runtime.test.js`, `v7-p004-spending-runtime.test.js`, `v7-p007-readiness-runtime.test.js`, `v7-p011-egress-runtime.test.js`, `v7-p012-qualification-runtime.test.js`, `v7-runtime-enforcement.test.js`, `v7-runtime-wiring.test.js`, `v7-nightshift-execution.test.js`, `v7-schedule-executor.test.js`, `v7-context-backup-wiring.test.js`, `v7-mobile-transport.test.js`, `v7-mobile-commands.test.js`, `v7-controls-ui.test.js`, `v7-p012-qualification-ui.test.js`, `v7-schedules-ui.test.js`, `v7-routing-ui.test.js`, `v7-remote-ui.test.js`, `v7-mission-ui.test.js`, `v7-approvals-ui.test.js`.
- **Opt-in E2E (all currently skipped; run with env, not part of default):** `v7-controls-live-e2e.test.js` (`SHALL_V7_CONTROLS_UI_E2E=1`), `v7-p007-readiness-live-e2e.test.js` (`SHALL_V7_P007_READINESS_UI_E2E=1`), `v7-p012-qualification-ui-live-e2e.test.js` (`SHALL_V7_P012_QUALIFICATION_UI_E2E=1`), `v7-mobile-transport-live-e2e.test.js` (`SHALL_V7_MOBILE_E2E=1`), `v7-mobile-commands-live-e2e.test.js` (`SHALL_V7_MOBILE_COMMANDS_E2E=1`), `v7-mission-ui-live-e2e.test.js`, `v7-approvals-ui-live-e2e.test.js`, `v7-context-backup-ui-live-e2e.test.js`, `v7-schedules-ui-live-e2e.test.js`, `v7-routing-ui-live-e2e.test.js`, `v7-remote-ui-live-e2e.test.js`, `v7-perf-targets.test.js`, `v7-stress-exercise.test.js`, `v7-overnight-exercise.test.js`.
- **Packaged/release:** `v64-package.test.js`, `v64-stable-package-cold.test.js`, `v64-windows-package.test.js` (Windows host only), `v64-app-bundle-updater.test.js`/`v64-app-bundle-update-e2e.test.js` (opt-in), and an exact-artifact smoke of the new build. A directory/ZIP check does not certify a running packaged app.
- **After P0-1 extraction specifically:** rerun queue/goal suites, `v7-p001-*`, `v7-p003-*`, `v7-p004-*`, `v7-mobile-commands.test.js`, `v7-schedule-executor.test.js`, `v7-nightshift-execution.test.js`, plus new characterization tests. After P0-2 rerun policy/egress/spend/readiness-related suites and all scheduler wrappers. After P0-3/P0-4 rerun lifecycle/integration and pure `integrationQueue`. After UI extraction rerun all `v7-*-ui.test.js` and their opt-in live E2Es.

## 8. Decisions and next actions

1. **Adopt P0-1 immediately:** write queue/Goals characterization tests, then extract the 43 route registrations (21 prompts + 22 goals) and their helpers into `modules/queue` and `modules/goals`; do not add another feature path until this lands.
2. **Make P0-2 the next mandatory architecture gate:** do not add a 16th protective flag. One `OperationEnvelope` + one `executionBoundary` composition, one effective classification, one active budget authority, one approval reference per operation; close uncovered paths before calling P0-03/P0-04/P0-11 runtime complete.
3. **Stop counting additive pure modules as architecture progress.** Update the V7.1 register with measured lines/routes/authority map and the discrepancy notes. P0-02 stays Pending/in-progress until the exit gates in §6 pass on an integrated build.
4. **Fix evidence provenance before the next qualification claim:** CP counts are inconsistent; live E2E JSON lacks commit/build; packaged evidence is from `1efe84b`; qualification has no host sleep bridge. Rebuild and re-run at the integrated SHA, store commit + artifact hash + command in every receipt.
5. **No timeline tool was available in this worker session** (the assigned IDs are `tree-5b69afa374319480` / `v71-architecture-reassessment`; parent owns timeline updates). The lead should record this task done with commit + key findings + roadmap and attach this file/evidence.

---

### Reproduction summary

```bash
# from .worktrees/worker-285-architecture-review at bba100e, Node v24.15.0
npm test --workspace @shall/local-runtime   # tests 1314 / pass 1270 / fail 0 / skipped 44 (exit 0)
npm test                                     # 26 workspaces; tests 2700 / pass 2654 / fail 0 / skipped 46 (exit 0)
git status --porcelain                       # restored v64-app-bundle-updater report side effect; only the 2 deliverable files added
```

The full structured measurements, per-workspace counts, flags, keys, routes, overlap map, risk register and roadmap are in `reports/evidence/v7-1-rebaseline-baseline.json`.
