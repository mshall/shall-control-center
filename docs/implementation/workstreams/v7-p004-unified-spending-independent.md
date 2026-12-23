# V7.1 P0-04 unified spending authority — independent validation (SW-370 / P0-04 / R05)

**Status:** INDEPENDENT_FIXTURE_TESTED — 17/17 new independent tests pass; **1 High and 1 Low finding OPEN**; **no source edits**.
**Branch:** `swarm/v7-p004-unified-spending-validation` · **Base:** `acaca341a5b9b06f187c8771d35d1630e9427fa7`
**Worktree:** `.worktrees/worker-370-spending-validation`
**Task:** SW-370 / P0-04 / R05 · **Timeline:** task SW-370/P0-04/R05; tree `tree-5b69afa374319480` (session context)
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, macOS arm64 (27.0.0)
**Commit:** the commit that adds this file; SHA reported in the worker completion message.

## 1. Assignment and scope

Independent validation only: **no production source, existing test, UI, config,
migration or existing-doc edits**. Exactly three NEW files were added:

| File | What it is |
|---|---|
| `apps/local-runtime/test/v7-p004-unified-spending-independent.test.js` | NEW — 17 independent top-level tests (1742 lines), own helpers, temp runtime + SQLite through all 67 migrations + temp dataDir, real HTTP routes, real `DurablePromptScheduler`, loopback IdP for auth. |
| `docs/implementation/workstreams/v7-p004-unified-spending-independent.md` | NEW — this handoff (method, evidence, findings, limits). |
| `reports/evidence/v7-p004-unified-spending-independent-2026-12-23.json` | NEW — machine-readable evidence (checks, tests, findings, commands, limits). |

Read before writing (never modified): `docs/implementation/workstreams/v7-p004-spending-authority.md`,
`v7-p004-spending-runtime.md`, `v7-p004-single-authority.md`, `v7-budget-ledger.md`;
`apps/local-runtime/src/spendingRuntime.js`, `app.js` (spending/legacy budget routes +
`goalAwarePromptWorker` wiring), `goalPromptWorker.js`, `nightShiftExecutor.js`,
`executionBoundaryFacade.js`, `packages/shall-product/src/spendingAuthority.js`,
`budgetLedger.js`, `packages/shall-execute/src/index.js`; existing
`apps/local-runtime/test/v7-p004-spending-runtime.test.js`,
`v7-p004-single-authority.test.js`, `v7-execution-boundary-facade.test.js`,
`v7-runtime-enforcement.test.js`. `git diff` contains no changes to any of those paths.

## 2. Method

- **Temp-only runtime.** Every runtime is a fresh `mkdtemp` dataDir with a SQLite file through
  all 67 migrations; every test stops its scheduler, closes its DB and deletes its temp
  directory in `finally`. Only the auth test opens a socket: the loopback test IdP on
  `127.0.0.1`, closed in `finally`. No server/port is left running.
- **Deterministic clock + worker.** `v7Now`/scheduler `now` return a mutable fixed clock;
  the worker is an injected async function (deterministic, no model/provider/network call).
  `v7PromptCostEstimator` and `v7PromptCostActual` are injected server-side seams. No real
  provider, paid API or user data is touched.
- **Real routes.** Projects `POST /api/v1/projects`; prompts `POST /api/v1/prompts`,
  `POST /api/v1/prompts/:id/retry`, `POST /api/v1/prompts/:id/cancel`; unified spending
  `GET /api/v1/v7/spending/status|budgets|reservations|receipts|billing-permissions`,
  `POST /api/v1/v7/spending/budgets|quarantine|billing-permissions|billing-permissions/:id/revoke|unattended-profiles|unknown/:usageId/resolve`;
  legacy `GET /api/v1/v7/budget|budget/limits|budget/outstanding|budget/reservations/outstanding`,
  `POST /api/v1/v7/budget/limits`, `DELETE /api/v1/v7/budget/limits/:id`,
  `POST /api/v1/v7/budget/limits/:id/remove` and the nine legacy hold-model POST routes;
  `GET /api/v1/v7/status`; `POST /api/v1/initiatives` + `POST /api/v1/execute/:workItemId`.
- **Flag baseline.** `SHALL_V7_UNIFIED_SPENDING` is removed for the OFF run and set to `1`
  for the ON run of the same env-baseline test; all other flag env vars are cleared for
  the whole file and most runtimes pass explicit `createApp` option values. Fixed clock,
  fake facts `{}`, watchdog tick 0.
- **Auth.** `startLoopbackTestIdentityProvider` + real Google start/callback redirect and
  session cookie; owner linked through `AccountMigrationService`; a same-tenant second
  user account is created through the DB and a signed-in non-owner session is obtained
  with the test IdP (`test_user=1`). All other requests are in-process `app.request()`.
- **Independent evidence surfaces.** Assertions read HTTP response bodies, persisted
  `workforce_settings.value_json`, the SQLite rows (`prompt_runs.steps_json/metadata_json`,
  `audit_events`) and the public `runtime.v7Spending` adapter; the implementer's test
  helpers are not imported.

## 3. What was verified (17/17 pass)

| # | Independent test (short) | Observed result |
|---|---|---|
| 1 | `SHALL_V7_UNIFIED_SPENDING` env OFF baseline; =1 routes legacy limits into the unified authority | Env unset: `v7Spending.enabled=false`, legacy `POST /budget/limits` 201 with no `authority` marker, legacy `v7Runtime.budget.limits()` has 1 limit, unified budgets 0, **no** `v7.spending.state.v1` row, legacy `GET /budget/limits` unchanged. Env `=1`: default createApp option activates unified, same legacy POST 201 with `authority:'unified'`, `limit.authority:'unified'`, `budgetPath {accountId:owner}`, legacy ledger 0 limits, `GET /budget/limits` says `authority:'unified'`, `mode:'unified-spending'`. |
| 2 | Legacy budget routes project/write unified — hierarchy min, same-id update, invalid scopes 400, unified delete 409, legacy cap enforced/promoted | Account 1000 → workspace 50 → project request 2000: project requested kept 2000, effective/flat 50, clamped, `parentId`=workspace budget id; `GET /budget` snapshot 3 budgets; `/v7/status` budget block `authority:'unified'`, `limitCount:3`; same-id workspace update to 25 re-clamps child to 25 with 3 budgets (no 4th); `team`/`overnight_session` 400 and unknown/missing-metric 400 all with zero state mutation; DELETE + `/remove` of a unified id both 409 `v7/budget-legacy-remove-unsupported`; outstanding reads unified. A 60-estimate prompt at effective 25 is held `budget_exceeded` with 0 worker/0 authority calls; raising the same legacy workspace id to 100 clears the stale hold, promotes and completes the prompt once (1 worker, 1 authority call, estimated 60). |
| 3 | All nine legacy hold-model routes 409 | `preflight`, `reservations`, `reservations/:id/reconcile`, `reservations/:id/release`, `quarantine`, `unknown/:usageId/resolve`, `unattended-profiles`, `billing-permissions`, `billing-permissions/:id/revoke` → 409 `v7/budget-authority-unified`, `authority:'unified'`, route field, actionable `use` pointer (reservations has none) and "no legacy ledger state was changed" error. Persisted envelope byte-identical, revision unchanged, budgets 1, legacy ledger 0 limits, 0 billing permissions/profiles/reservations. |
| 4 | Pre-existing legacy cap fails closed when unified turns ON | Created with flag OFF (legacy ledger 1 limit) → reopen same DB ON: `GET /budget/limits` has `limits:[]` **plus** `unmigratedLegacyLimits[1]` (same id); `GET /budget` `unmigratedLegacyLimits.count=1, code:'legacy_budget_limit_unmigrated'`; unified budgets 0. Prompt held `v7SpendingHold.code='legacy_budget_limit_unmigrated'` with remediation message, attempts 1, worker 0, no reservation. `DELETE /budget/limits/<legacy id>` 200 `authority:'legacy'` → `v7SpendingMutated` promotion → prompt completes once; unified budgets stay 0; legacy limit gone. |
| 5 | Create budget via real route, validation, upsert, clamp, sha256 envelope | Invalid path (no accountId) 400 → no budget and no state row. Valid account 100/100 → 201; `GET /spending/budgets` 200 (`currency:'USD'`), envelope `shall.v7Spending.state.v1` + sha256 64-hex digest contains one budget; same path 70 → 201 same id, still 1 budget; project child request 500 → effective 70, clamped, `clampedMetrics` includes `dailyMinor`, `parentId`=account id; status enabled/flag/policy (`unknownNeverZero`, paidFallback disabled); `/v7/status` budget `authority:'unified'`, `limitCount:2`. |
| 6 | Reserve → settle measured / release failed through real routes | 40-estimate prompt reserves 40 then measured actual 25: reservation 40 settled, receipt `settlement:'reconcile', kind:'measured', amountMinor:25, released.amountMinor:15, capBreached:false`; budget window used 25 / remaining 75; reservations linked `promptRunId`. Failed prompt: reservation `released`, no receipt, budget remains 25/75 used, no invented usage; operations callCount 2, receiptCount 1, promptReservationCount 2. |
| 7 | Concurrent holds do not overspend; insufficient budget denied | Cap 100, estimate 40, concurrency 5, five prompts submitted before start: exactly 2 running + 3 waiting in the first tick; worker 2; authority callCount 2; `outstandingPromptReservationCount=2`; budget remaining 20 (80 held, never 120); all waiting holds `budget_exceeded` with 0 receipts. Releasing the gate → 2 completed, 3 still waiting, operations 2, receiptCount 2, estimated 80, used 80 / remaining 20, worker calls stay 2. A sixth prompt is held `budget_exceeded` with no new authority call. |
| 8 | Billing permission + unattended profile rules through owner routes | Paid (`usesPaidApi:true`) prompt without permission → waiting `paid_api_permission_required`, worker 0, callCount 0. Owner `POST /billing-permissions` (numeric `expiresAt`, spoofed body `grantedBy`) → 201, stored `grantedBy` not spoof, revoke null, 1 listed; grant promotes the held prompt → completed once, estimated 30. Revoke route → 200 `revokedAt` set; next paid prompt waiting `paid_api_permission_required`, no new call. Grant short-lived → before-expiry prompt completes (used 60); advance 10,001 ms → after-expiry prompt held `paid_api_permission_required` (used stays 60). Unattended prompt without profile → `unattended_additional_paid_disabled`; owner `POST /unattended-profiles {id:'default',additionalPaidLimitMinor:100}` → 201 → held prompt completes, estimated 90. |
| 9 | Pure `SpendingAuthority.reserve` idempotent replay/conflict | Same operationId+key+attempt+payload: first `allowed:true, duplicate:false, shouldDispatch:true`; second `allowed:true, duplicate:true, idempotentReplay:true, shouldDispatch:false`, same reservationId, callCount stays 1. Same identity + changed `estimatedMaxMinor` → `allowed:false, code:'idempotency_conflict'`, callCount still 1. After reconcile 5: replay still duplicate/`shouldDispatch:false`, same receipt id, callCount 1, receiptCount 1. |
| 10 | Same-attempt replay refused; real retry is a distinct attempt | First attempt fails → reservation released (callCount 1, entryCount 0, attempts 1). `reservePromptDispatch` for the released attempt 1 → `allowed:false, code:'spending_already_settled'`, no new call. `POST /prompts/:id/retry` → attempts 2, completed, worker 2; two distinct reservation ids, callCount 2, receipt 1, one receipt `attempt:2, category:'retry'`, estimated 60 once. Replaying the settled attempt 2 → `spending_already_settled`, counts stay 2/2. |
| 11 | Stale/expired reservation → quarantine unknown → blocked → owner resolve | Direct real-adapter reserve of a queued prompt (60, cap 200) → outstanding 1, `GET /budget/outstanding` projects the same reservation id, `expired:false`. Advance clock `7d+60s` → `outstandingCalls[0].expired:true`, age ≥ 7d, same id; `reservePromptDispatch` reuses the outstanding hold (`reused:true,idempotent:true`, same id, callCount 1). `POST /spending/quarantine {}` → quarantinedCount 1. Status: outstanding 0, `complete:false`, unresolvedCosts 1 `label:'unknown'`, `amountMinor:null`/`Unknown`, totals unknown amount null, operationId `prompt:<id>`. A new prompt's reserve is denied `unresolved_unknown_cost`, callCount still 1. Owner `POST /spending/unknown/:usageId/resolve {kind:'measured',amountMinor:12}` → 200; complete true, measured 12, unresolved 0. The new prompt then reserves (new reservation id), release succeeds. |
| 12 | Restart persistence + outstanding reservation reuse + second restart | Runtime A: budget 100 + direct reserve of queued prompt (60), state persisted. Runtime B same DB: budget/last outstanding hold reloaded, state bytes unchanged, reservation id same. `scheduler.start()` re-claims → completed, worker 1; callCount 1 (reused, no second reserve), receiptCount 1, promptReservationCount 1, status settled, estimated 60, budget used 60/remaining 40, attempts 1. Runtime C same DB: budget 1, estimated 60, 1 settled reservation with the same id, 1 receipt 60 via routes. |
| 13 | Tampered sha256 envelope fails closed everywhere | After a measured seed prompt completes, changed `state.ledger.usage[0].amountMinor` and kept the old digest. Reopen: all 8 GETs (`/spending/status|budgets|reservations|receipts|billing-permissions`, legacy `/budget|budget/limits|budget/outstanding`) → 503 `v7/spending-state-unreadable`; all 6 writes (spending budget/quarantine/billing-permission/unattended-profile/unknown resolve + legacy budget limit) → 503 same code; prompt held `v7SpendingHold.code='v7/spending-state-unreadable'`, worker 0; persisted row byte-identical (never rewritten). |
| 14 | **FINDING W370-F1 probe** — direct execute misses the unified reservation | Unified flag ON (facade OFF), account cap daily/monthly 1, estimator 60: normal prompt is held `budget_exceeded` with 0 worker and callCount 0. Then `POST /api/v1/execute/<workItemId>` (work item from `POST /initiatives`, seeded local git repo, codex provider authenticated, injected `executionRunner`) → **200 `status:'completed'`**, runner called 1, `audit_events.execution.dispatched=1`; but `operations.callCount=0`, `receiptCount=0`, `promptReservationCount=0`, budget used 0 / remaining 1, reservations [], receipt none. **Open High** (see §4). |
| 15 | Content-free audit surfaces | Canaries A (completed prompt) and B (held prompt) are absent from: persisted spending envelope, all `audit_events.payload_json`, all `prompt_runs.steps_json`, all `metadata_json`, and the JSON of `/spending/status|reservations|receipts|budgets` + `/budget|budget/limits`. Hold step carries only `budget_exceeded` + reason. |
| 16 | **FINDING W370-F2 probe** — legacy audit vs unified audit | Legacy flag OFF + `v7BudgetEnforcement:true`, legacy cap 50, estimate 60: prompt waiting `v7BudgetHold.code='budget_exceeded'`, ≥1 `v7.admission_blocked` row with payload.kind `budget`, payload contains no prompt canary. Unified ON cap 50, estimate 60: prompt waiting `v7SpendingHold.code='budget_exceeded'`, **0** `v7.admission_blocked` rows (all audit_events empty), no canary anywhere. **Open Low** (see §4). |
| 17 | Loopback IdP owner/non-owner on all spending + legacy budget routes | Signed-out: 12 GETs + 2 writes → 401 `auth/not-signed-in`. Owner: all 9 GETs 200, unified budget POST 201, legacy budget limit POST 201 (translated, 2 budgets total), billing permission POST 201 with `grantedBy` not the body spoof. Valid non-owner: all 9 GETs 403 `authz/route-not-wired`; 8 POSTs (budgets with owner/isOwner spoof, quarantine, billing grant, unattended profile, revoke, legacy limit with 999999, legacy remove, legacy quarantine) + DELETE legacy limit → 403 `authz/route-not-wired`; revision unchanged, still 2 budgets with original requests, still 1 un-revoked permission, no spoofed value stored. |

## 4. Findings (severity + remedy)

### W370-F1 — OPEN — **High** (budget enforcement gap) — direct `POST /api/v1/execute/:workItemId` bypasses the unified SpendingAuthority

**Where:** `apps/local-runtime/src/app.js` route at line 10471; with the boundary facade ON the only
new gate is `v7Boundary.authorizeDirectExecute(...)` at line 10527 before
`await executor.dispatch(...)` at line 10543. `authorizeDirectExecute`
(`executionBoundaryFacade.js:401-453`) has **no spending/reserve reference**; the executor's
own gate 3 (`packages/shall-execute/src/index.js:122-127`) calls the legacy
`PolicyEngine.checkExecution`, not `SpendingAuthority`. The unified gate
(`goalPromptWorker.js:134-155`) only runs for prompt-worker claims.

**Observed:** With `v7UnifiedSpending:true` / `SHALL_V7_UNIFIED_SPENDING=1` (facade OFF, the
normal unified-only configuration), account cap daily/monthly **1 minor** and estimator 60:
a normal prompt is held with `v7SpendingHold.code='budget_exceeded'`, 0 worker calls and
0 authority calls. `POST /api/v1/execute/<workItemId>` on the same runtime (a synthetic work
item seeded through `POST /api/v1/initiatives`, a local temp git repository and an
authenticated codex provider, injected counting `executionRunner`) returns **200
`status:'completed'`**, the runner is invoked **once**, and one `execution.dispatched`
audit row exists — while the unified authority reports `operations.callCount=0`,
`receiptCount=0`, `promptReservationCount=0`, budget window `used=0`, `remaining=1`,
`reservations=[]` and no receipt.

**Impact:** A configured unified spending cap does not cover direct work-item execution.
A real provider CLI dispatch can consume subscription/provider capacity while the "one
effective spending authority" reports 0 spent/0 reserved. No auth/policy bypass is
claimed: execution's own policy/egress/provider/repository gates still apply (policy+egress
only with the facade ON). This probe used the facade OFF; source inspection shows
`authorizeDirectExecute` also has no spending step when the facade is ON. This is a
pre-existing unwrapped provider dispatch that the unified slice left outside its scope.

**Remedy:** In the unified path, before `executor.dispatch`, create a bounded cost
estimate for the direct work item (`usesPaidApi` declared by a trusted server-side
source, or fail closed with the existing `unpriced_charge_blocked` semantics), call
`SpendingAuthority.reserve` with a stable `execution:<executionId>` operation identity and
reconcile/release on the executor outcome; alternatively refuse direct execute while
unified spending is ON unless it is given a reservation path. Do the same inside
`authorizeDirectExecute` when the facade is ON. Add a regression test: cap 0/1 → direct
execute denied, 0 runner calls, 0 budget usage; after an explicit grant it reserves and
settles once.

**Source refs:** `apps/local-runtime/src/app.js#L10471-L10546`,
`apps/local-runtime/src/executionBoundaryFacade.js#L401-L453`,
`packages/shall-execute/src/index.js#L122-L127`,
`apps/local-runtime/src/goalPromptWorker.js#L133-L155`,
`docs/implementation/workstreams/v7-p004-spending-runtime.md` §2/§9.

### W370-F2 — OPEN — **Low** (observability parity) — unified spending denial writes no `v7.admission_blocked` audit event

**Where:** the legacy budget gate calls `recordAdmissionBlock('budget', …)` at
`apps/local-runtime/src/v7Runtime.js:1706`; the unified branch
(`goalPromptWorker.js:133-155` → `app.js` `v7HoldPromptForSpending` at line 7192) only
writes `prompt_runs.metadata_json.v7SpendingHold` and a prompt step. No unified settlement/
reservation audit event exists either (the adapter has no audit insert).

**Observed:** Same 50 cap / 60 estimate scenario. With the legacy gate OFF/ON baseline
(`v7BudgetEnforcement:true`, unified OFF) the prompt waits with
`v7BudgetHold.code='budget_exceeded'` and SQLite has ≥1 `audit_events` row
`action='v7.admission_blocked'`, `payload_json.kind='budget'`; its payload is
content-free (no prompt canary). With unified ON the prompt waits with
`v7SpendingHold.code='budget_exceeded'` and SQLite has **0** `v7.admission_blocked` rows
(all `audit_events` rows 0 in that run). The prompt's durable `Spending hold` step does
carry the code (and is content-free), so the evidence is not completely lost.

**Impact:** audit dashboards/exports that read `audit_events` (the legacy admission block
is the existing pattern) do not see unified spend denials, reservations or settlements;
incident response must read prompt metadata instead. Not a security or budget bypass.
The content-free requirement itself passes for every inspected surface (§3 test 15/16).

**Remedy:** emit a content-free `v7.admission_blocked` (or new `v7.spending.*`) audit
row from `v7HoldPromptForSpending` and the settlement/finalize path, with
code/runId/projectId/reservationId/amountMinor/metric only (never prompt text); reuse
`v7Runtime.recordAdmissionBlock('spending', …)` or a small app-local insert. Add a parity
test asserting one row per unified denial and no canary in its payload.

**Source refs:** `apps/local-runtime/src/v7Runtime.js#L1700-L1710`,
`apps/local-runtime/src/goalPromptWorker.js#L133-L155`,
`apps/local-runtime/src/app.js#L7192-L7203`.

## 5. Observed semantics / non-finding notes

- **Expired-but-not-quarantined reservations are reused.** After the 7-day prompt TTL,
  `GET /spending/status` reports `expired:true`, but a re-claim through
  `reservePromptDispatch` still returns `allowed:true, reused:true, idempotent:true` with
  the same reservation id (the hold still counts against the cap). Only the owner
  `POST /spending/quarantine` turns it into immutable `unknown` (amount null). This matches
  the documented quarantine-based interruption recovery, so it is recorded as a semantic
  limit, not a finding.
- **No double hold with both spending flags.** The legacy gate is composed off while
  unified is ON by source (`v7BudgetEnforcementOn = raw && !unified`); this file did not
  separately re-run a both-flags-ON assertion (the implementer's single-authority suite
  covers it and passed in the full run).
- **Budget currency is USD** in these temp runtimes (default `SHALL_V7_BUDGET_CURRENCY`);
  currency-mismatch handling was not re-exercised here.

## 6. Verification evidence

```bash
cd .worktrees/worker-370-spending-validation
node --test apps/local-runtime/test/v7-p004-unified-spending-independent.test.js
# 17 tests · 17 pass · 0 fail · 0 skipped · exit 0 (observed ~19 s)
npm test
# 26 workspace test blocks · tests 3718 · pass 3656 · fail 4 · skipped 58 · cancelled 0 · todo 0 · exit 1
npm run secret-scan
# secret scan passed: 1635 tracked text files, 0 findings (current tree only)
```

Baseline before writing the new file: the implementer's two relevant suites
(`v7-p004-single-authority.test.js` + `v7-p004-spending-runtime.test.js`) ran 28/28 pass.
Full-suite log path outside the repo: `/tmp/w370-full-suite.log`.

### Full-suite failures are pre-existing and outside this scope

All 17 new W370 tests passed **inside** the full `npm test` run (log lines 3752–3768).
The only 4 failures are in `apps/local-runtime/test/v7-boundary-independent-validation.test.js`
(SW-353, unrelated sink-boundary validation):

| Failing SW-353 test | Failure (base state) |
|---|---|
| flag ON allows permission/capture/repair/plugin/backup with content-free allow audits | audit payload whitelist now includes an extra `scope` field (actual has 19 keys incl. `scope`, expected 18) |
| signed-out 401 / non-owner denied on every gated sink route | "no gated route reached the boundary gate for a non-owner" |
| DEFECT W353-D1 — curated `/settings/models/install` bypasses deny/egress | now returns 403 `policy_denied` with a boundary decision (the old defect is blocked — stale defect-probe expectation) |
| UNWRAPPED knowledge write/delete family succeeds under deny rule | now returns 403 `policy_denied` with a boundary decision (stale defect-probe expectation) |

Re-running `node --test apps/local-runtime/test/v7-boundary-independent-validation.test.js`
alone on the same unchanged source reproduces the identical result: **20 tests · 16 pass ·
4 fail · 0 skipped** (`/tmp/w370-boundary-alone.log`). The three new W370 files do not touch
the boundary source/tests. This is a base-state test-drift issue outside the assigned scope,
not a regression from this validation and not fixed here (no source edits).

## 7. Limits / honestly not done

- Fixture-level independent validation only — **not a release qualification** and not a
  real provider/pricing/money test. No network, model or paid API was invoked; worker and
  execution runner are injected deterministic fakes.
- Single-process, single SQLite connection only; **no cross-process concurrency/lock
  stress**. The implementation itself documents no cross-process lock.
- The direct-execute probe was run with unified spending ON and the boundary facade OFF.
  The facade-ON direct-execute path was source-inspected (`authorizeDirectExecute` has no
  spending reference) but not executed.
- Night Shift session-budget sharing, scheduler/retry categories beyond the retry route,
  subscriptions and UI were not re-exercised independently here (they are existing
  implementation-test coverage, included in `npm test`).
- No fixes made; both findings are OPEN. `sourceEditsByValidation = 0`.
- Full-suite result and staging secret-scan are recorded below after they finish; if the
  full suite is affected by unrelated generated evidence files, the committed scope is
  still only the three new files.

## 8. Evidence labels

- **INDEPENDENT_FIXTURE_TESTED:** 17/17 new independent tests pass (temp SQLite through 67
  migrations, temp dataDir, real HTTP routes, real DurablePromptScheduler, loopback IdP
  owner/non-owner, injected fixed clock/estimator/actual/worker/executionRunner).
- **VERIFIED_TEST:** flag OFF/ON baseline, unified legacy-route projection, legacy hold
  route 409s, unmigrated legacy fail-closed, budget create/upsert/clamp, reserve →
  measured settle/release, concurrent cap/no overspend, billing permissions/unattended,
  idempotent replay/conflict, retry new attempt, expired quarantine/resolve, restart
  persistence/reuse, tamper 503, content-free audit surfaces, loopback IdP auth.
- **FINDINGS_OPEN:** W370-F1 High (direct execute bypass), W370-F2 Low (no unified audit
  event). No source edits.
