# V7.1 P0-04 — unified spending authority RUNTIME WIRING

**Status:** BUILT · FIXTURE_TESTED · VERIFIED_TEST — the pure `SpendingAuthority` is now the ONE
durable spend gate for real prompt dispatch (scheduler claims, retries) and the Night Shift
session budget. **Opt-in, DEFAULT OFF** (`SHALL_V7_UNIFIED_SPENDING=1` / createApp
`v7UnifiedSpending:true`); with the flag off nothing about default scheduling changes and no
new state row is written.
**Branch:** `swarm/v7-p004-spending-runtime` · **Base:** `1b32a62` · **Timeline:** tree
`tree-5b69afa374319480` · task `v71-p0-04`
**Worktree:** `.worktrees/worker-272-spending-runtime` · **As of:** 2026-12-23 (Asia/Dubai),
Node v24.15.0, macOS arm64

**Directive read:** `P0-04+P0-05/P0-09` (P0-04 unified spending authority + P0-09 revoke /
revocation semantics); `docs/implementation/workstreams/v7-p004-spending-authority.md`,
`v7-nightshift-execution.md`, `v7-budget-ledger.md`, `v7-runtime-enforcement.md`; existing
`app.js` budget admission / `goalAwarePromptWorker`, `nightShiftExecutor.js`,
`v7Runtime.js` budget methods and `packages/shall-product/src/spendingAuthority.js`.

## 1. Scope files (only these were touched)

| File | Change |
|---|---|
| `apps/local-runtime/src/spendingRuntime.js` | **NEW** — durable `createSpendingRuntime` adapter around the merged pure `SpendingAuthority`: one sha256 tamper-evident `workforce_settings` row, prompt-run → reservation mapping (atomic reserve / reuse / reconcile / release / sweep), Night Shift session budget sync, owner read/config methods |
| `apps/local-runtime/src/app.js` | additive wiring: `v7UnifiedSpending` option + `SHALL_V7_UNIFIED_SPENDING=1`; `createSpendingRuntime` created with the persisted state at boot; prompt gate branch in `goalAwarePromptWorker` (unified OR legacy, never both); spending-hold marker + preflight promotion on the scheduler tick; `v7SpendingMutated()` after mutations; Night Shift executor gets `spending` + authority-receipt actual bridge; owner routes under `/api/v1/v7/spending/*`; `runtime.v7Spending` exported |
| `apps/local-runtime/src/nightShiftExecutor.js` | additive `spending` option: each tick sweeps terminal prompt holds, upserts the session's `maxSpendMinor` as an `overnight_session` budget node + unattended profile, blocks dispatch when the session budget cannot be represented; `summary.spending` only when supplied |
| `apps/local-runtime/test/v7-p004-spending-runtime.test.js` | **NEW** — 15 deterministic runtime tests (see §8) |
| `docs/implementation/workstreams/v7-p004-spending-runtime.md` | this handoff (NEW) |

No migration (67 unchanged), no `packages/*` change, no dependency/lockfile change, no
v3-client/UI change, no server/port left running. The legacy `v7.runtime.state.v1` budget
ledger and its routes are unchanged.

## 2. Activation (conservative default)

| createApp option | Environment | Default | Effect |
|---|---|---|---|
| `v7UnifiedSpending` | `SHALL_V7_UNIFIED_SPENDING=1` | **false** | Use the one `SpendingAuthority` as the prompt spend gate + Night Shift session budget authority |

- **Flag OFF:** the prompt gate is exactly the pre-existing one (`v7Runtime.reservePromptBudget`
  when `SHALL_V7_BUDGET_ENFORCEMENT=1`; otherwise skipped). No `v7.spending.state.v1` row is
  created at boot or by reads. The new routes exist read/config-only and report
  `spending.enabled:false`.
- **Flag ON:** the unified gate replaces the legacy v7 budget-ledger prompt gate for prompt
  dispatch. `v7BudgetEnforcement` must NOT be relied on in that mode: even if it is also set,
  the legacy prompt gate is not called (`v7BudgetEnforcementOn = raw && !unified`), so a
  prompt attempt can never hold money in two ledgers. Hardware/watchdog gates are independent.
- **Owner configuration is required before paid work:** budgets are created with
  `POST /api/v1/v7/spending/budgets`; a paid-API estimate needs a billing permission via
  `POST /api/v1/v7/spending/billing-permissions`. There is no migration from the legacy
  `v7.runtime.state.v1` limits — they are simply not consulted while unified is ON.
- **No estimator → fail closed:** with the unified flag ON an unbounded prompt is denied
  (`unpriced_charge_blocked`) even if no budget node exists. Only proven-local Ollama/free
  inference gets the existing default estimate (`pricing:'fixed', estimatedMaxMinor:0`,
  `default:local-free`) and therefore a zero reservation. A `mode:'execute'/'autonomous'`
  prompt without an estimator is unpriced and denied. This intentionally differs from the
  legacy gate's "no configured limit → allow".

## 3. Prompt dispatch → ONE atomic reservation

All prompt dispatch flows through `goalAwarePromptWorker` (scheduler claim → goal gate →
`innerWorker`). The unified branch runs at the same pre-dispatch point as the legacy gate, i.e.
**after** the scheduler's existing claim and before any goal dispatch round is consumed or any
prompt/model/tool work starts:

1. `v7Spending.reservePromptDispatch(restoredRun)` → compute the trusted estimate + scope +
   call identity, then **one synchronous `SpendingAuthority.reserve(request)`** (max held
   before dispatch; no `await` between check and commit).
2. Denial → durable `metadata_json.v7SpendingHold = { at, code, message, source, metric }` +
   `Spending hold` step, worker returns `{status:'waiting'}`; the scheduler marks the row
   `waiting` and **no dispatch happens**. This is the same claim-time hold shape as the
   legacy gate (`v7BudgetHold`), with its own marker so the two never mix.
3. Allowed → clear a stale `v7SpendingHold` marker, consume the goal round, run
   `innerWorker`.
4. Outcome → `finalizePromptDispatch(runId, outcome, {aborted, shutdown})`:
   - `completed` → `reconcile(..., {allowOverrun:true})` (see §5);
   - `failed`/`blocked`/`cancelled`/aborted/thrown → `releaseReservation` (no invented usage);
   - scheduler graceful `shutdown` → hold kept, same `reservationId`, reused on the next claim.
   - Goal-gate block after a reservation → explicit release before returning `waiting`.
5. `v7SpendingMutated()` (promote held prompts through a pure `check` preflight) after every
   outcome/mutation and on every scheduler tick; the scheduler tick also calls
   `sweepPromptReservations()` (terminal prompt rows settle/release orphaned holds, e.g. after
   a crash before the worker finalised).

### 3.1 Call identity, retries, restart idempotency

```
operationId    = prompt:<prompt_runs.id>
idempotencyKey = prompt:<id>#attempt:<attempt>      (authority default)
attempt        = prompt_runs.attempts (>=1)         (scheduler increments on every claim)
channel        = night_shift | retry (attempt>1) | scheduler
category       = estimator.category (validated) | retry (attempt>1 / NS attempt>1) | prompt
note           = v7:prompt:<id>;  TTL = max(authority TTL, 7 days) unless the estimator sets ttlMs
```

- **Retries are counted separately:** after a failed attempt is released, the next claim has a
  greater `attempts` → new operation attempt → a new reservation, new usage entry, its own
  receipt (category `retry`, channel `retry`). Tested with the real
  `POST /api/v1/prompts/:id/retry` route + real scheduler claim (`attempts` 1 → 2, two
  reservation ids, `callCount` 2, one receipt for attempt 2).
- **Interrupted/reclaimed attempt is reused, not double-reserved:** a persisted mapping
  `promptReservations[runId]` whose ledger reservation is still `reserved` is returned
  (`allowed:true, reused:true, idempotent:true, same reservationId`) without calling
  `reserve()` again. This covers crash/lease recovery and graceful shutdown re-claims where
  `attempts` increments. Tested: one authority call total after restart, same reservation id,
  attempts 2.
- `promptHistory[]` keeps the previous attempt records, so status/reservations show every
  attempt while `promptReservations[runId]` is the current one. `callCount`/receipts come from
  the authority.
- A same-identity re-reserve (`duplicate:true`) with an already-settled hold is refused
  (`spending_already_settled`) instead of dispatching again. A real retry always uses the
  next attempt (new identity).
- Reusing an attempt identity with a different request payload returns the authority's
  `idempotency_conflict` denial → prompt held, nothing dispatched.

### 3.2 Estimate, scope, pricing (trusted seams only)

- Same server-side seam as the legacy gate: `v7PromptCostEstimator(run, {now, db, ownerUserId})`
  → `{pricing: fixed|variable|unknown|unpriced, estimatedMaxMinor, ceilingMinor,
  estimatedMaxTokens, estimatedMaxTimeMs, category, usesPaidApi, unattended, profileId,
  billingPermissionId, ttlMs, scope, subscriptionId, fallback, currency, source}`. Unknown
  fields are dropped; malformed → `budget_estimate_invalid`; `unknown` normalises to the
  authority's `unpriced`. (Validated in `normalizeSpendingPromptEstimate`.)
- **Night Shift links** (§6) use the owner-confirmed `task.estimatedMaxMinor` (stored in
  `metadata.nightShift.estimatedMaxMinor`) when the estimator returns null/absent; the
  `task.category` (a Night Shift safe category, not a spending category) is dropped so the
  category falls back to `prompt`/`retry`.
- Scope is the strict contiguous hierarchy prefix built from the real rows:
  `{accountId: instance-owner user id, workspaceId: project row, projectId}`; the estimator may
  add deeper levels **only as a contiguous prefix** (e.g. a `providerId` requires `teamId`),
  otherwise the gate denies `spending_scope_invalid` (pure authority requires no gaps).
- Request fields forwarded: `pricing`, `estimatedMaxMinor`, `ceilingMinor`,
  `estimatedMaxTokens/TimeMs` (default 0), `usesPaidApi` (must be declared true for paid),
  `billingPermissionId`, `subscriptionId`, `fallback.allowPaid`, `unattended`, `profileId`,
  `ttlMs`, `note`, optional `currency` (a mismatch is denied `currency_mismatch`, no FX).
- No paid fallback: an unavailable subscription is denied `subscription_*` unless the caller
  sets both `fallback.allowPaid:true` **and** `usesPaidApi:true` (then the normal permission +
  ceiling + limits still apply). Tested: unknown subscription with no fallback → held
  `subscription_unknown`, never silently charged.
- A `usesPaidApi:true` **zero** estimate still needs an explicit scoped, unexpired, unrevoked
  billing permission (tested: held `paid_api_permission_required`, then admitted after owner
  grant). Unpriced paid without `ceilingMinor` → `unpriced_charge_blocked` regardless of
  permission; with an explicit ceiling (and permission) it is admitted.

## 4. Reconciliation / unknown (the five labels)

`finalizePromptDispatch` on `completed`:

| seam result | authority call | label |
|---|---|---|
| `{kind:'measured', amountMinor, tokens?, timeMs?}` | `reconcile(kind:'measured', allowOverrun:true)` | measured |
| `{kind:'estimated', ...}` | `reconcile(kind:'estimated')` | estimated |
| `{kind:'included', amountMinor:0}` | `reconcile(kind:'included')` | included (known, amount 0) |
| `{kind:'unpriced'}` (no amount) | `reconcile(kind:'unpriced')` | unpriced, `amountMinor:null` (never zero) |
| `{kind:'unknown'}` | `markInterrupted(...)` | unknown, `amountMinor:null`, receipt `settlement:'interrupted'` |
| no seam at all | `estimated` at the reserved maximum (existing conservative semantic) | estimated |
| request `pricing:'unpriced'` and no seam | `reconcile(kind:'unpriced')` | unpriced unknown |

- Overrun: `allowOverrun:true` records the FULL actual (never clamped); receipt carries
  `overrun`, `capBreached`, `stopDispatch`; the ledger window goes `overrun` with negative
  remaining and further reservations are denied. Tested 60 reserved → actual 80 at a 105 cap
  (45 used first) → overrun 20, `capBreached:true`, next prompt held `budget_exceeded`.
- Unused hold is released per dimension (`receipt.released`). Tested 60 reserved / 45 actual →
  15 released.
- `unpriced`/`unknown` unresolved entries keep `amountMinor:null` (`amountDisplay` `Unpriced`/
  `Unknown`), make `complete:false`, appear in `unresolvedCosts`, and block further positive
  paid reservations in overlapping scopes (`unresolved_unknown_cost`) — a zero-cost local-free
  prompt is still allowed (pure ledger semantics). Resolving (`resolveUnknown`) appends a
  linked measured/estimated/included entry; the original immutable unknown stays null and
  `complete` returns true when nothing else is unresolved. Tested both `unpriced` and
  `unknown` paths and the owner route.
- Crash/quarantine: an expired outstanding hold is converted to unknown by the owner
  `POST /api/v1/v7/spending/quarantine` (pure `quarantineExpired`); the prompt mapping is
  synced. Tested: after 7-day TTL it reports `expired:true`, quarantine → unknown null,
  blocks a new prompt, resolve → appended measured truth → held prompt promoted, re-claimed
  and completed.

## 5. Night Shift session budget — narrows the shared parent, no second hold

`NightShiftExecutor` gets the spending runtime (`spending`) only when the flag is ON.

- Each tick loads the controller session and calls
  `spending.syncNightShiftSession(session)` (inside the same `BEGIN IMMEDIATE` transaction,
  persisted in the same SQLite connection):
  - for every `selectedProjects` project it upserts a budget node with the strict path
    `{accountId: session.ownerId, workspaceId, projectId, teamId:'night-shift',
    providerId:'night-shift', taskId:'night-shift-session',
    overnightSessionId: session.id}` and `dailyMinor = monthlyMinor = session.config.maxSpendMinor`;
    the pure hierarchy computes the effective cap as `min(session, ancestor)` — a child can
    never widen the parent (tested: parent 80 + session 100 → effective 80, clampedMetrics;
    raising parent to 200 restores the session's 100);
  - upserts the lifetime unattended profile `nightshift:<sessionId>` with
    `additionalPaidLimitMinor = maxSpendMinor` (does not reset at midnight), and Night Shift
    prompt requests are `unattended:true` with that `profileId`. This is the shared
    cross-project/cross-day lifetime session cap;
  - the prompt request scope also contains the structural levels above, so the session node
    and every parent node (account/workspace/project) apply to the same reservation.
  - currency mismatch / invalid maxSpendMinor / missing project → `{ok:false}`; the executor
    records `summary.errors`, sets `dispatchBlockedReason` and **skips the dispatch loop**
    (fail closed).
- **One hold per Night Shift prompt attempt:** the executor does NOT reserve in the authority
  when materialising a prompt; the ordinary claim-time `goalAwarePromptWorker` gate does it
  (channel `night_shift`, category `retry` when the NS task attempt > 1, attempt = scheduler
  attempts). Tested: exactly 1 reservation / 1 authority call for the NS prompt attempt
  (reservationId, channel, nightShiftSessionId asserted), not a second one.
- The pure `NightShiftController` still tracks its own `budget.reservedMinor/spentMinor` as a
  planning mirror. It does not create an authority hold. When unified is ON the controller's
  actual cost comes from the **same authority receipt** via `v7Spending.settledPromptCost`
  (used by the existing `actualCostMinor` seam; a caller-supplied `v7NightShiftActualCost`
  still takes precedence when it returns a value). `nightShiftExecutor.tick` sweeps terminal
  prompt holds before reconciling so the controller never reads an unsettled amount.
  Tested: controller `budget.spentMinor = 50` equals authority usage 50 and `reservedMinor 0`.
- Shared cap tested with a normal prompt: account cap 80 → NS reserves 50 → normal prompt
  estimate 60 is held `budget_exceeded` (`50+60>80`), never dispatched; raising the account
  cap to 200 promotes and completes it (50+60=110). The session node re-broadens to 100.

## 6. Persistence — tamper-evident, reloaded at boot, no migration

`workforce_settings` key **`v7.spending.state.v1`** (one KV row; written lazily on the first
mutation, never at boot when the flag is off):

```
{
  schema: 'shall.v7Spending.state.v1', version: 1, savedAt: ISO,
  digest: { algorithm: 'sha256', hex: sha256(budgetStableStringify(payload)) },
  payload: {
    schema: 'shall.v7Spending.payload.v1',
    authority: '<SpendingAuthority.serialize() canonical state string>',
    prompts: { [runId]: { runId, operationId, attempt, promptAttempt, channel, category,
                          reservationId, scope, pricing, billing, usesPaidApi, source,
                          estimate, reserved, createdAt, status, nightShiftSessionId,
                          finalizedAt?, outcome?, kind?, receiptId?, usageId?, ... } },
    promptHistory: [ ...previous attempt records... ],
    nightShiftSessions: { [sessionId]: { sessionId, workspaceId, ownerId, projectIds,
                                         maxSpendMinor, currency, profileId, updatedAt } }
  }
}
```

- Boot: `createSpendingRuntime` reads the row, checks schema/version, recomputes the sha256
  over the entire payload (authority state + prompt mappings + history + sessions), verifies
  every prompt record references a real ledger reservation, then
  `SpendingAuthority.restore(authorityString, {clock})`. Outstanding holds, idempotency,
  receipts, usage and the hierarchy are all retained (tested reload + restart reuse).
- Tamper (any byte changed without a matching digest) or malformed envelope/mapping →
  `stateError`; every spending route returns **503 `v7/spending-state-unreadable`** and the
  prompt gate returns/records the same code and holds the prompt instead of dispatching. The
  row is left exactly as found (never silently rewritten). Tested: mutate a usage amount,
  keep old digest → 503 on status, prompt held, stored digest unchanged.
- Persistence is synchronous on one SQLite connection in one Node process: the reserve +
  prompt-mapping write happen in the same JS turn (no await). **No cross-process lock**;
  a second process sharing the DB is not serialized by this adapter.
- `promptHistory` is unbounded (like the authority's ledger/receipt history); no retention
  job was added.

## 7. Owner HTTP routes (new; existing routes/shapes untouched)

All sit behind the existing central auth gate exactly like the other V7 routes: configured
auth → signed-out **401 `auth/not-signed-in`**, signed-in non-owner **403
`authz/route-not-wired`**, instance owner → handler; no body `ownerId`/`actor`/`grantedBy` is
trusted (billing `grantedBy` is server-derived). Tampered state → 503
`v7/spending-state-unreadable`. Bodies must be JSON objects (`400 v7/invalid-body`).

| Method + path | Body / query | Result |
|---|---|---|
| `GET /api/v1/v7/spending/status` | — | full status: `schema:'shall.v7Spending.status.v1'`, `enabled`, `flag`, `currency`, `timezone`, `revision`, `complete`, `totals` (`byLabel` measured/estimated/included/unpriced/unknown with unknown/unpriced amount `null`), `outstanding`, `budgets` (requested/effective/clamped + `windows`), `subscriptions`, `outstandingCalls`, `unresolvedCosts` (usageId, label, `amountMinor:null`, amountDisplay), `operations`, `snapshot`, `promptReservations`, `nightShiftSessions`, `policy` |
| `GET /api/v1/v7/spending/budgets` | — | `{budgets: authority.listBudgets(), currency, timezone}` |
| `POST /api/v1/v7/spending/budgets` | `SpendingAuthority.setBudget` input: `{path, dailyMinor?, monthlyMinor?, dailyTokens?, … , label?, maxChargeMinor?, resetTimezone?, softWarnRatio?}` | `201 {budget}`; upsert by path; promotes held prompts; 400/409 on invalid path/scope conflict |
| `GET /api/v1/v7/spending/reservations` | — | `{at, atIso, reservations (ledger rows + promptRunId), outstandingCalls, promptReservations}` |
| `GET /api/v1/v7/spending/receipts` | `?operationId=&reservationId=` | `{receipts}` (settlement, kind, amountMinor null-safe, released, overrun, capBreached, attempt, category, …) |
| `POST /api/v1/v7/spending/unknown/:usageId/resolve` | `{kind?: measured\|estimated\|included, amountMinor?, at?, note?, receipt?}` only | `{resolution}`; appends linked truth, promotes held prompts |
| `POST /api/v1/v7/spending/quarantine` | `{maxAgeMs?, at?}` (empty body allowed) | `{quarantine}` (pure `quarantineExpired` result: `quarantinedCount`, `quarantined[]`); syncs prompt records; promotes |
| `GET /api/v1/v7/spending/billing-permissions` | — | `{billingPermissions}` |
| `POST /api/v1/v7/spending/billing-permissions` | `{scope, expiresAt, note?, id?}` | `201 {billingPermission}`; `scope` must be a contiguous prefix; `expiresAt` must be future; `grantedBy` server-derived; promotes |
| `POST /api/v1/v7/spending/billing-permissions/:id/revoke` | — | `{billingPermission}`; immediate; promotes (held prompts re-check and stay held) |
| `POST /api/v1/v7/spending/unattended-profiles` | `{id, additionalPaidLimitMinor?}` | `201 {profile}` (new profiles default 0) |

Promotion semantics: after any spending mutation and on every scheduler tick, waiting prompts
carrying `metadata.v7SpendingHold` are re-checked with a pure `SpendingAuthority.check()`
(no hold) plus the existing `promptDispatchBlockers`; when allowed the marker is removed and
the row is set `queued` (scheduler `kick()`), the next claim reserves atomically. A revoked
billing permission therefore invalidates **queued** work: stop scheduler → submit paid prompt
(queued) → revoke → start → claim is denied `paid_api_permission_required`, prompt waiting,
zero dispatch (tested).

There is no owner manual release/reconcile HTTP route (worker completion, tick sweep,
quarantine + resolve cover the lifecycle). Subscriptions have no HTTP configuration route in
this slice; an estimator may pass `subscriptionId`/`fallback` and the operator can seed
subscriptions through `v7Spending.setSubscription` if needed.

## 8. Tests and verification (Node v24.15.0, 2026-12-23)

```bash
node --test apps/local-runtime/test/v7-p004-spending-runtime.test.js
# tests 15 · pass 15 · fail 0 · skipped 0  (~2.2 s)

node --test apps/local-runtime/test/v7-nightshift-execution.test.js
# tests 12 · pass 12 · fail 0  (existing behavior unchanged)

node --test apps/local-runtime/test/v7-runtime-enforcement.test.js
# tests 10 · pass 10 · fail 0  (legacy gate unchanged)

npm test
# 26 workspace test blocks · tests 2563 · pass 2519 · fail 0 · skipped 44 ·
# cancelled 0 · todo 0 · exit 0

npm run secret-scan   # after staging: tracked text files, 0 findings
```

Every runtime uses a **temp SQLite FILE through all 67 migrations** (asserted in test 1), a
temp dataDir, a fake clock, the real `DurablePromptScheduler` with an injected deterministic
"local model" worker, and the loopback test IdP for the auth test. No provider/network/paid
call.

| # | Test | Proves |
|---|---|---|
| 1 | two concurrently claimed prompts compete for the final allocation | 2 prompts claimed in the SAME scheduler tick with concurrency 2 and a 60 cap: exactly ONE worker dispatch, ONE authority call, ONE 60 reservation, the loser waiting with `v7SpendingHold.code='budget_exceeded'`, window remaining 0, receipt kind estimated 60 |
| 2 | measured actual, unused release, overrun recorded+blocked | reserved 60 → measured 45 released 15; next 60 fits 105 exactly → actual 80 → overrun 20, `capBreached:true`, window `overrun` with negative remaining; next prompt held; full actual never clamped |
| 3 | retry separately reserved/receipted | attempt 1 fails → hold released, zero usage; real retry route → attempts 2 → new reservation id, callCount 2, one receipt attempt 2 category retry, usage only 60 |
| 4 | reload on boot + restart reuse no double | crash with outstanding hold → restart re-claims attempts 2 → same reservationId, one authority call total, settled 60, budget hierarchy reloaded |
| 5 | Night Shift limit narrows shared parent + shares cap | NS task bound 50 reserves once via channel night_shift (1 call/1 receipt); session node requested 100 clamped to parent 80; controller spentMinor 50 = authority usage; normal prompt 60 held at 80 cap, promoted+completed after parent 200; session node re-broadens to 100 |
| 6 | expired hold → quarantine unknown → blocks → resolve clears | 7-day TTL → `expired:true`; owner quarantine → unknown `amountMinor:null`/`Unknown`, totals unknownAmountMinor null, complete false; new prompt held `unresolved_unknown_cost`; resolve measured 25 → complete true, prompt promoted and completed |
| 7 | unpriced completion → unpriced null → blocks → resolve | actual seam `kind:'unpriced'` → receipt kind unpriced amount null; totals/byLabel unpriced null; next prompt blocked; resolve → completes |
| 7b | explicit unknown actual → interrupted unknown → blocks → resolve | seam `kind:'unknown'` → receipt settlement interrupted, kind unknown, amount null; blocks; resolve 7 → next completes measured 10 → totals measured 17 |
| 7c | included and estimated actuals keep their labels | included amount 0 is known (`complete:true`), estimated 42 recorded as estimated, distinct receipts |
| 8 | zero paid / revoke / ceiling / no silent fallback | fixed 0 `usesPaidApi` denied without permission, admitted after owner grant; queued prompt denied after revoke (`paid_api_permission_required`); unpriced paid with permission but no ceiling held `unpriced_charge_blocked`; unknown subscription with no fallback held `subscription_unknown` |
| 8b | explicit ceiling + permission admits unpriced paid | reserved 40, completion unpriced null; next blocked until resolve 30; then estimated 40 at reserved ceiling |
| 9 | tamper-evident state | sha256 digest present; reload retains usage+budgets; editing a usage amount without digest → status 503 `v7/spending-state-unreadable`, prompt held with same code, row untouched |
| 10 | flag OFF default + ON local-free/unbounded | no `v7.spending.state.v1` row when flag off (and reads don't create it), legacy path completes; ON ask-mode default local-free fixed 0 reserved/completed; ON execute-mode no estimate held `unpriced_charge_blocked` |
| 11 | loopback IdP owner-only routes | signed-out 401 `auth/not-signed-in` on all GETs + POST budget; owner 200 (status schema), budgets GET/POST 201; valid non-owner 403 `authz/route-not-wired` incl. spoofed body; denied calls mutate nothing (still 1 budget, 50/50) |
| 12 | pure adapter validation | `unknown`→`unpriced`, unknown fields dropped, invalid pricing/category/fallback rejected, `SpendingRuntimeError.status`, sentinel/state-key constants |

Regression evidence: the existing night-shift execution suite (12/12) and runtime enforcement
suite (10/10) pass unchanged; full workspace suite exit 0 with 0 failures. The pre-existing
generated `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was reverted (not part of
this change). Full-suite log: `/tmp/w272-full-suite.log` (outside the repo).

## 9. Limits / honestly not done

- **No cross-process lock.** In-process atomicity only (single SQLite connection, synchronous
  reserve+persist in one JS turn). Two runtime processes sharing the DB are not serialized.
- **No provider pricing/billing source.** The trusted server-side estimator seam (or the
  Night Shift task bound, or the proven-local-free default) is the only estimate. No model
  token/time metering was added; a completed prompt without `v7PromptCostActual` reconciles
  `estimated` at the reserved maximum; an unpriced request becomes unpriced unknown (null).
  `usesPaidApi` remains the caller's declaration; this slice does not gate any provider call
  outside the prompt worker (the runtime has no separate metered provider path).
- **Gate sits at the worker/claim boundary**, after the scheduler claims the row
  (`attempts` increments for a budget-denied claim, as with the legacy gate). A free slot /
  headroom promotes a waiting prompt through pure preflight then the next claim reserves.
- **Legacy ledger is not migrated.** `v7.runtime.state.v1` limits/permissions/outstanding
  holds are separate and ignored while unified is ON; the old `/api/v1/v7/budget/*` routes
  still operate on that legacy ledger. Owner must recreate caps via `/spending/budgets`.
- **Scope extras must be contiguous.** An estimator adding e.g. `providerId` without `teamId`
  is denied `spending_scope_invalid` (pure hierarchy requires no gaps). Base scope is
  account→workspace→project; `taskId` only applies when the whole prefix is supplied.
- **Night Shift structural levels are sentinels** (`teamId/providerId = 'night-shift'`,
  `taskId = 'night-shift-session'`). A session budget node is created per selected project
  (not per real task), so per-task budget scoping is not available for NS prompts; the shared
  cross-project lifetime cap is the `nightshift:<sessionId>` unattended profile. The
  `dailyMinor/monthlyMinor` session node still resets at local calendar boundaries; the
  lifetime profile is what stops a session overrun across a reset (while the session runs).
  Existing `nightShiftExecutor` restart/reconciliation semantics are unchanged.
- **Night Shift controller budget is a planning mirror** (`spentMinor` receives the authority
  receipt amount via the actual seam; `reservedMinor` is its own in-flight marker). It is
  never consulted by the authority and never creates a second hold.
- **Categories:** retries use `retry` (attempt>1); the Night Shift task's safe category is not
  a spending category and falls back to prompt/retry; review/tool/media attribution is only
  via a valid estimator `category` (there are no separate review/tool/provider charge call
  sites in this runtime to wire). All prompt work (including tool-using/review prompts) uses
  the same one reservation; cost remains the prompt estimate.
- **Unknown blocking is the pure ledger rule:** unresolved unpriced/unknown usage blocks
  positive paid/subscription reservations in overlapping scopes; a zero-amount paid request
  or a fixed-0 local-free prompt is not blocked by the ledger (documented pure-core
  limitation). `included` is a known label (amount 0), not unknown.
- **No manual owner release/reconcile HTTP route, no subscription HTTP route, no UI, no
  migration, no retention/pruning** of `promptHistory`/ledger history (both grow like the
  legacy ledger). `promptHistory` and authority receipts/revision are unbounded.
- **Tolerates only the flag-off legacy path unchanged.** With the flag ON, the legacy
  `v7BudgetEnforcement` prompt gate is bypassed even if both flags are set; the old ledger's
  `enforcementStatus` may still say budget enabled. This is intentional (one hold per attempt).
- **Not merged / pushed.** Lead owns integration, final full-suite + timeline status.

## 10. Evidence labels

- **BUILT:** `spendingRuntime.js`, app.js wiring/routes, nightShiftExecutor `spending` option,
  test file, this doc.
- **FIXTURE_TESTED / VERIFIED_TEST:** 15/15 new tests (temp SQLite through 67 migrations,
  fake clock, real DurablePromptScheduler + injected local-model worker, loopback IdP).
- **REGRESSION_TESTED:** existing night-shift-execution 12/12; runtime-enforcement 10/10;
  full `npm test` 2563 tests / 2519 pass / 0 fail / 44 skipped / exit 0.
- **MERGE_PENDING:** branch `swarm/v7-p004-spending-runtime` not merged. Lead owns timeline.
